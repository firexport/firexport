import { FIRESTORE_DATABASE_PATTERN, GOOGLE_PROJECT_PATTERN } from '../../../../utils/googleApi'
import type { ImportDestination } from './plan'

// Where the Firestore import writes: project, database, collection (2026-10-12). Only the shape checks and the reading
// of the console URL were carried over from the old version (the extension page). The two that put it in the extension
// page's query and read it back (`importPageUrl`, `readImportTarget`) were dropped, because the dialog is now inside
// the console.
//
// **The destination is decided and frozen at the moment the dialog opens** (2026-10-12, writing UI inside the console).
// The project and database are the console URL at that moment (`destinationOfConsoleUrl`), the collection is the path
// of the panel that holds the icon. Nothing is read from the bridge cache or from text in the console DOM. Even so, the
// page can change the URL with `pushState`: ~~the user types the project ID once more before writing~~ (removed
// 2026-10-20). Since 2026-10-23 there is no collection picker either: this frozen value is the only destination, and it
// is shown as a confirmation line in the run section (import/AccountNotice.tsx).

/**
 * Three fields. An unknown one is an empty string, except the database, which is filled in with `(default)` (the most
 * common).
 */
export type ImportTarget = { projectId: string; databaseId: string; collectionPath: string }

export const EMPTY_IMPORT_TARGET: ImportTarget = { projectId: '', databaseId: '(default)', collectionPath: '' }

/**
 * Whether a collection path has a usable shape: an odd number of segments (`users`, `users/u1/orders`), no empty
 * segment, `.`, `..` or `__…__`, and at most 1,500 bytes per segment. These are Firestore's ID rules (the same as for
 * document IDs).
 */
export function isCollectionPath(path: string): boolean {
  const segments = path.split('/')

  return segments.length % 2 === 1 && segments.every(isDocumentIdSegment)
}

/**
 * One document or collection ID. Firestore does not accept an empty string, `/`, `.`, `..`, `__…__`, or anything over
 * 1,500 bytes.
 */
export function isDocumentIdSegment(segment: string): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.includes('/') &&
    !/^__.*__$/s.test(segment) &&
    new TextEncoder().encode(segment).length <= 1500
  )
}

/**
 * The place a console URL points at. The project and database come from `/project/{p}/firestore/databases/{db}/…`
 * (including the multi-account prefix `/u/1/`; `-default-` is `(default)`), and the collection from one of two:
 *
 * - Query builder (`?view=query-view`): `scopeName` (`/users`). If `scopeType` is `collection_group` it is not a single
 *   collection, so it is left empty.
 * - Panel view: the path after `data/` (`~2Fusers~2Fu1` is the document `users/u1`, so its collection `users`). The
 *   separator is the literal text `~2F` (the same rule as readPanelDocumentPaths in firestore/panelDoc.ts: split first,
 *   then decode each segment).
 *
 * If it is not a Firestore data screen (rules, indexes, another product), only what is known is filled in. If it is not
 * a console URL, the fields are empty.
 */
export function importTargetOfConsoleUrl(href: string | undefined): ImportTarget {
  let url: URL

  try {
    url = new URL(href ?? '')
  } catch {
    return EMPTY_IMPORT_TARGET
  }

  if (url.origin !== 'https://console.firebase.google.com') {
    return EMPTY_IMPORT_TARGET
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')
  const projectId = project === -1 ? '' : safeDecode(segments[project + 1] ?? '')

  if (!GOOGLE_PROJECT_PATTERN.test(projectId)) {
    return EMPTY_IMPORT_TARGET
  }

  if (segments[project + 2] !== 'firestore' || segments[project + 3] !== 'databases') {
    return { ...EMPTY_IMPORT_TARGET, projectId }
  }

  const database = safeDecode(segments[project + 4] ?? '')
  const databaseId = database === '-default-' ? '(default)' : database

  if (!FIRESTORE_DATABASE_PATTERN.test(databaseId)) {
    return { ...EMPTY_IMPORT_TARGET, projectId }
  }

  return { projectId, databaseId, collectionPath: collectionOf(url, segments[project + 5], segments[project + 6]) }
}

/**
 * The destination at the moment the import icon of a panel is pressed (2026-10-12). The project and database are the
 * console URL at that moment, the collection is **the path of the panel that holds the icon**, not the deepest
 * collection in the URL (on a deep path every ancestor collection panel has an icon). If any of the three is malformed,
 * or the URL is not a screen of a Firestore database, the result is null and the dialog does not open
 * (`importTargetOfConsoleUrl` fills in `(default)` for an unknown database; this does not).
 */
export function destinationOfConsoleUrl(href: string, collectionPath: string): ImportDestination | null {
  const target = importTargetOfConsoleUrl(href)
  let url: URL

  try {
    url = new URL(href)
  } catch {
    return null
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')
  const isDatabasePage =
    project !== -1 &&
    segments[project + 2] === 'firestore' &&
    segments[project + 3] === 'databases' &&
    (segments[project + 4] ?? '') !== ''

  if (target.projectId === '' || !isDatabasePage || !isCollectionPath(collectionPath)) {
    return null
  }

  // `importTargetOfConsoleUrl` leaves `(default)` when it cannot accept the shape of the database segment, so only
  // trust `(default)` when the segment itself says so.
  const database = safeDecode(segments[project + 4] ?? '')

  if ((database === '-default-' ? '(default)' : database) !== target.databaseId) {
    return null
  }

  return { projectId: target.projectId, databaseId: target.databaseId, collectionPath }
}

/** The collection of the data tab. An empty string if unknown or malformed. */
function collectionOf(url: URL, route: string | undefined, encoded: string | undefined): string {
  if (route !== 'data') {
    return ''
  }

  if (url.searchParams.get('view') === 'query-view') {
    if ((url.searchParams.get('scopeType') ?? 'collection') !== 'collection') {
      return ''
    }

    const scope = (url.searchParams.get('scopeName') ?? '').replace(/^\/+|\/+$/g, '')

    return isCollectionPath(scope) ? scope : ''
  }

  const parts = (encoded ?? '')
    .split('~2F')
    .filter((part) => part !== '')
    .map(safeDecode)

  // INFO: an even number of segments means a document is open, so take that document's collection.
  const collection = parts.slice(0, parts.length % 2 === 0 ? parts.length - 1 : parts.length).join('/')

  return collection !== '' && isCollectionPath(collection) ? collection : ''
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
