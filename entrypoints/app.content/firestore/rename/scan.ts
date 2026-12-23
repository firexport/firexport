import { GoogleApiError } from '../../../../utils/googleApi'
import type { FirestoreReadRequest } from '../../../../utils/googleApi'
import type { ValueObj } from '../value'
import type { ScannedDocument } from './plan'

// Reads what a document ID change will move (2026-10-23): the document and **every document of every subcollection
// below it** (subcollections move along with it). The background does the reading with the user's Google account
// (`firestoreRead`, passed in by the caller as `read`; tests pass a fake).
//
// - The document takes a `getDocument` (1 read), each document a `listCollectionIds` (1 read), each subcollection a
//   `listDocuments` (one read per document; an empty page is 1 too). **These are billed reads.** It counts them and
//   returns the number (`reads`, an estimate that follows the billing rules). Since 2026-12-11 Console usage counts
//   them on the "Firexport" row of that console tab (the background does the reading, but the request passes through
//   this tab's requestGoogleApi, see noteGoogleApiCall in app.content/firestore/readMeter.ts).
// - `listDocuments` uses `showMissing`: places with no fields and only subcollections ("missing documents") have to
//   come too, so that we can go below them. Such places are not added to the documents to move (header comment of
//   plan.ts).
// - **It stops when it reaches a limit**: once there are more than `maxDocuments` documents or the fields exceed
//   `maxBytes`, it reads no further (they do not fit in one commit, so more reads would be billed for nothing).
// - If the document does not exist (`NOT_FOUND`, or a response without a version), the result is `missing`. Other
//   errors are thrown as they are (the caller shows them as Google errors).

/** One `firestoreRead`: returns `result` of the response (the REST JSON as is). */
export type RenameRead = (request: FirestoreReadRequest) => Promise<any>

export type ScanResult =
  | {
      outcome: 'ok'
      /** The documents to move: the document itself first, then the ones below it, shallowest first. */
      documents: ScannedDocument[]
      /** The number of subcollections visited (including empty ones and those below "missing documents"). */
      collections: number
      reads: number
    }
  | { outcome: 'missing'; reads: number }
  | { outcome: 'too_many'; reads: number }
  | { outcome: 'too_large'; reads: number }

/** One page of a subcollection list or document list. Same size as the console's document list (documentList.ts). */
const PAGE_SIZE = 300
/** How many documents are asked for their subcollections at a time. */
const CONCURRENCY = 6

type WalkOptions = {
  /** `projects/{p}/databases/{db}`. Used to turn the document names in responses into paths. */
  databasePrefix: string
  read: RenameRead
  maxDocuments: number
  maxBytes: number
  /** Called whenever the number of documents read changes. */
  onProgress?: (documents: number) => void
}

export async function scanForRename({
  rootPath,
  ...options
}: WalkOptions & {
  /** The path of the document below the database (`fx_basic/b1`). */
  rootPath: string
}): Promise<ScanResult> {
  const walk = createWalk(options)
  let root: unknown

  walk.reads += 1

  try {
    root = await options.read({ op: 'getDocument', path: rootPath })
  } catch (e) {
    if (e instanceof GoogleApiError && e.code === 'NOT_FOUND') {
      return { outcome: 'missing', reads: walk.reads }
    }

    throw e
  }

  const rootDocument = scannedOf(root, walk.documentsPrefix)

  if (rootDocument === null || rootDocument.path !== rootPath) {
    return { outcome: 'missing', reads: walk.reads }
  }

  walk.add(rootDocument)
  options.onProgress?.(walk.documents.length)

  if (walk.stopped === 'too_large') {
    return { outcome: 'too_large', reads: walk.reads }
  }

  await walk.descend([rootPath])

  if (walk.stopped !== null) {
    return { outcome: walk.stopped, reads: walk.reads }
  }

  return { outcome: 'ok', documents: walk.documents, collections: walk.collections, reads: walk.reads }
}

/**
 * Reads what a collection ID change (2026-11-09) will move: every document of the collection and every document of
 * every subcollection below it. How it reads, counts and stops is the same as for a document ID change; it just starts
 * from a collection's document list instead of a document.
 *
 * **Even when it hits a limit it returns what it has read** (`documents`, in reading order, shallowest first). When
 * moving in several parts, the leading part becomes one `commit`. Any part can be moved (moved documents disappear from
 * the old place, so the next read finds only what is left). `collections` is the number of subcollections visited (the
 * collection itself is not counted).
 */
export async function scanCollectionForRename({
  collectionPath,
  ...options
}: WalkOptions & {
  /** The path of the collection below the database (`fx_parent/pa/fx_group`). */
  collectionPath: string
}): Promise<CollectionScanResult> {
  const walk = createWalk(options)

  await walk.descend(await walk.listCollection(collectionPath))

  return {
    outcome: walk.stopped ?? 'ok',
    documents: walk.documents,
    collections: walk.collections,
    reads: walk.reads,
  }
}

export type CollectionScanResult = {
  /** `ok` means everything was read. Otherwise it stopped at a limit, and `documents` is what was read up to there. */
  outcome: 'ok' | 'too_many' | 'too_large'
  documents: ScannedDocument[]
  collections: number
  reads: number
}

/**
 * Whether the collection has any document at all. A place with no fields and only subcollections (a "missing document")
 * counts as well, since there are documents below it. Takes 1 read (an empty page is 1 too). A collection ID change
 * checks this before writing, so as not to mix documents into an existing collection with the new ID.
 */
export async function hasAnyDocument(read: RenameRead, collectionPath: string): Promise<boolean> {
  const page = await read({ op: 'listDocuments', collection: collectionPath, pageSize: 1, showMissing: true })

  return Array.isArray(page?.documents) && page.documents.length > 0
}

/** The state of one scan: documents collected, subcollections visited, read count, and why it stopped. */
function createWalk({ databasePrefix, read, maxDocuments, maxBytes, onProgress }: WalkOptions) {
  const documentsPrefix = `${databasePrefix}/documents/`
  const documents: ScannedDocument[] = []
  let bytes = 0

  const walk = {
    documentsPrefix,
    documents,
    collections: 0,
    reads: 0,
    stopped: null as 'too_many' | 'too_large' | null,
    add,
    listCollection,
    descend,
  }

  function add(document: ScannedDocument): void {
    documents.push(document)
    bytes += bytesOf(document.fields)

    if (documents.length > maxDocuments) {
      walk.stopped = 'too_many'
    } else if (bytes > maxBytes) {
      walk.stopped = 'too_large'
    }
  }

  /**
   * Reads all documents of one collection, page by page. Returns the paths of those documents (and of "missing
   * documents"), which are the next level.
   */
  async function listCollection(collectionPath: string): Promise<string[]> {
    const next: string[] = []
    let pageToken: string | undefined

    do {
      if (walk.stopped !== null) {
        return next
      }

      const page = await read({
        op: 'listDocuments',
        collection: collectionPath,
        // INFO: every document received is billed, so ask only for what is left until the limit (+1, to know whether it
        // is exceeded).
        pageSize: Math.min(PAGE_SIZE, Math.max(1, maxDocuments + 1 - documents.length)),
        showMissing: true,
        ...(pageToken === undefined ? {} : { pageToken }),
      })
      const listed: unknown[] = Array.isArray(page?.documents) ? page.documents : []

      walk.reads += Math.max(1, listed.length)

      for (const item of listed) {
        const path = pathOf(item, documentsPrefix)

        if (path === null) {
          continue
        }

        next.push(path)

        const document = scannedOf(item, documentsPrefix)

        if (document === null) {
          // A place with no fields and only subcollections: it is not moved, we only go below it.
          continue
        }

        add(document)
      }

      onProgress?.(documents.length)
      pageToken = typeof page?.nextPageToken === 'string' && page.nextPageToken !== '' ? page.nextPageToken : undefined
    } while (pageToken !== undefined)

    return next
  }

  async function listCollectionIds(parent: string): Promise<string[]> {
    const ids: string[] = []
    let pageToken: string | undefined

    do {
      if (walk.stopped !== null) {
        return ids
      }

      const page = await read({
        op: 'listCollectionIds',
        parent,
        pageSize: PAGE_SIZE,
        ...(pageToken === undefined ? {} : { pageToken }),
      })

      walk.reads += 1

      for (const id of Array.isArray(page?.collectionIds) ? page.collectionIds : []) {
        if (typeof id === 'string' && id !== '') {
          ids.push(id)
        }
      }

      pageToken = typeof page?.nextPageToken === 'string' && page.nextPageToken !== '' ? page.nextPageToken : undefined
    } while (pageToken !== undefined)

    return ids
  }

  /**
   * Reads all subcollections of one document (or "missing document"). Returns the paths of the documents below it (the
   * next level).
   */
  async function scanChildren(parent: string): Promise<string[]> {
    const next: string[] = []

    for (const collectionId of await listCollectionIds(parent)) {
      walk.collections += 1
      next.push(...(await listCollection(`${parent}/${collectionId}`)))

      if (walk.stopped !== null) {
        return next
      }
    }

    return next
  }

  /** Goes down below those documents level by level, shallowest first, `CONCURRENCY` documents at a time. */
  async function descend(first: string[]): Promise<void> {
    let level = first

    while (level.length > 0 && walk.stopped === null) {
      const next: string[] = []

      for (let start = 0; start < level.length && walk.stopped === null; start += CONCURRENCY) {
        const found = await Promise.all(level.slice(start, start + CONCURRENCY).map(scanChildren))

        for (const paths of found) {
          next.push(...paths)
        }
      }

      level = next
    }
  }

  return walk
}

/** One document of a response → its path below the database. null if the name is not in this database. */
function pathOf(item: unknown, documentsPrefix: string): string | null {
  const name = (item as { name?: unknown } | null)?.name

  return typeof name === 'string' && name.startsWith(documentsPrefix) && name.length > documentsPrefix.length
    ? name.slice(documentsPrefix.length)
    : null
}

/**
 * One document of a response → a document to move. Without a version (`updateTime`) it is not an existing document (a
 * "missing document"), so null.
 */
function scannedOf(item: unknown, documentsPrefix: string): ScannedDocument | null {
  const path = pathOf(item, documentsPrefix)
  const { fields, updateTime } = (item ?? {}) as { fields?: unknown; updateTime?: unknown }

  if (path === null || typeof updateTime !== 'string' || updateTime === '') {
    return null
  }

  const plain = fields !== null && typeof fields === 'object' && !Array.isArray(fields)

  return { path, fields: plain ? (fields as { [name: string]: ValueObj }) : {}, updateTime }
}

function bytesOf(fields: { [name: string]: ValueObj }): number {
  return new TextEncoder().encode(JSON.stringify(fields)).length
}
