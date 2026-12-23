import { FIRESTORE_WRITES_PER_REQUEST } from '../../../../utils/googleApi'
import type { ValueObj } from '../value'

// Pure functions for changing a document ID (2026-10-23). Firestore has no operation that changes a document ID, so we
// **create it under the new ID and delete the old document.** Subcollections move too. So that document and every
// document below it are read first (scan.ts), and the writes that create each one at the new path and delete it at the
// old path go into **a single `commit`**, which is atomic (all of it happens or none of it).
//
// - **Creates use `currentDocument.exists: false`**: if a document already exists at the new path, Firestore rejects
//   the request and writes nothing (no overwriting).
// - **Deletes use `currentDocument.updateTime` of the version we read**: if someone changed the document after it was
//   read, the request is rejected and nothing is written. It never happens that old content is written to the new path
//   while newer content is deleted.
// - Values are the wire values exactly as read (`fields` in the getDocument and listDocuments responses). They do not
//   go through an editor, so no value changes. What does change is `createTime` and `updateTime` (it is a newly created
//   document), and what does not follow is reference values in other documents that pointed at this one (they keep
//   pointing at the old path).
// - **A place with no fields and only subcollections** (the "missing document" that the console draws in italics) is
//   not written: moving the documents below it makes the same place appear at the new path by itself, and the old one
//   disappears by itself.

/**
 * The number of documents that fit in one `commit`: each document takes two writes (create and delete), and the
 * background sends up to 500 writes per request.
 */
export const RENAME_MAX_DOCUMENTS = Math.floor(FIRESTORE_WRITES_PER_REQUEST / 2)

/**
 * The size limit of one request in bytes. Firestore's API request limit is 10 MiB (docs/firestore/quotas, "Maximum API
 * request size"). What we count is the UTF-8 length of the body JSON, so some room is left for headers and encoding.
 */
export const RENAME_MAX_REQUEST_BYTES = 9 * 1024 * 1024

/**
 * Why a new ID cannot be used: Firestore's rules for document IDs (docs/firestore/quotas, "Collections, documents, and
 * fields"), or the same ID as now.
 */
export type IdProblem = 'empty' | 'same' | 'slash' | 'dots' | 'reserved' | 'too_long'

/** The UTF-8 limit of a document ID. */
const MAX_ID_BYTES = 1500

/**
 * Checks a new ID, exactly as typed. Leading and trailing spaces are not trimmed (a space is part of an ID, which is
 * why the console's list label is `' ' + ID + ' '`). null if it is fine.
 */
export function idProblemOf(id: string, current: string): IdProblem | null {
  if (id === '') {
    return 'empty'
  }

  if (id === current) {
    return 'same'
  }

  if (id.includes('/')) {
    return 'slash'
  }

  if (id === '.' || id === '..') {
    return 'dots'
  }

  if (/^__.*__$/.test(id)) {
    return 'reserved'
  }

  if (new TextEncoder().encode(id).length > MAX_ID_BYTES) {
    return 'too_long'
  }

  return null
}

/** One document that was read: its path below the database, its fields (wire values as is), and the version read. */
export type ScannedDocument = { path: string; fields: { [name: string]: ValueObj }; updateTime: string }

/** The path with the last segment of `fx_basic/b1` replaced: a new ID in the same collection. */
export function renamedRoot(path: string, newId: string): string {
  const slash = path.lastIndexOf('/')

  return `${path.slice(0, slash + 1)}${newId}`
}

/**
 * The new path of a subdocument: the leading `fromRoot` becomes `toRoot`. Throws if the path is not below it (whoever
 * picked the documents to move is wrong).
 */
export function movedPath(path: string, fromRoot: string, toRoot: string): string {
  if (path === fromRoot) {
    return toRoot
  }

  if (!path.startsWith(`${fromRoot}/`)) {
    throw new Error('not under the renamed document')
  }

  return `${toRoot}${path.slice(fromRoot.length)}`
}

/** A `Write` of Firestore REST: a create or a delete, with its precondition. */
export type RenameWrite =
  | { update: { name: string; fields: { [name: string]: ValueObj } }; currentDocument: { exists: false } }
  | { delete: string; currentDocument: { updateTime: string } }

/**
 * Documents to move → the writes of the `commit`. Creates come first, deletes after (in one commit the order does not
 * matter; it is for the reader). Names are exactly as REST uses them (unencoded text); `buildWrite` in the background
 * checks that they are below that database.
 */
export function buildRenameWrites({
  databasePrefix,
  fromRoot,
  toRoot,
  documents,
}: {
  databasePrefix: string
  fromRoot: string
  toRoot: string
  documents: ScannedDocument[]
}): RenameWrite[] {
  const nameOf = (path: string) => `${databasePrefix}/documents/${path}`
  const writes: RenameWrite[] = []

  for (const document of documents) {
    writes.push({
      update: { name: nameOf(movedPath(document.path, fromRoot, toRoot)), fields: document.fields },
      currentDocument: { exists: false },
    })
  }

  for (const document of documents) {
    writes.push({ delete: nameOf(document.path), currentDocument: { updateTime: document.updateTime } })
  }

  return writes
}

/**
 * The UTF-8 length of the `commit` body holding those writes. Counted in the same shape as the body the background
 * sends (`{ writes }`).
 */
export function requestBytesOf(writes: RenameWrite[]): number {
  return new TextEncoder().encode(JSON.stringify({ writes })).length
}

/**
 * One round of a move in several parts (2026-11-09, collection ID change). It picks **the leading part** of the
 * documents read, as many as fit in one `commit` (up to `maxDocuments` documents and `maxBytes` bytes of body), and
 * returns their writes. The create and the delete of each document go into the same commit, so **if that commit
 * succeeds those documents have moved, and if it fails none of them has**: at no time is a document in both places or
 * in neither. The rest is read again in the next round. If `count` is 0, not even one document fits (a single document
 * is over the limit, which does not happen in practice because a Firestore document is at most 1 MiB).
 */
export function buildRoundWrites({
  databasePrefix,
  fromRoot,
  toRoot,
  documents,
  maxDocuments,
  maxBytes,
}: {
  databasePrefix: string
  fromRoot: string
  toRoot: string
  documents: ScannedDocument[]
  maxDocuments: number
  maxBytes: number
}): { writes: RenameWrite[]; count: number } {
  const encoder = new TextEncoder()
  // INFO: `{"writes":[` and `]}`. The commas between writes are counted below. Same shape as requestBytesOf.
  let bytes = encoder.encode('{"writes":[]}').length
  let count = 0

  for (const document of documents.slice(0, maxDocuments)) {
    const [create, remove] = buildRenameWrites({ databasePrefix, fromRoot, toRoot, documents: [document] }) as [
      RenameWrite,
      RenameWrite,
    ]
    const added =
      encoder.encode(JSON.stringify(create)).length +
      encoder.encode(JSON.stringify(remove)).length +
      (count === 0 ? 1 : 2)

    if (bytes + added > maxBytes) {
      break
    }

    bytes += added
    count += 1
  }

  return {
    writes: buildRenameWrites({ databasePrefix, fromRoot, toRoot, documents: documents.slice(0, count) }),
    count,
  }
}
