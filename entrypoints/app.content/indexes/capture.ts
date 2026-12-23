import type { SaveData } from '../type'
import {
  FIRESTORE_INDEXES_PER_MESSAGE_LIMIT,
  isFirestoreFieldListWithinLimits,
  readFirestoreFieldList,
  readFirestoreIndexList,
} from '../../../utils/firestoreIndexes'
import type { FirestoreFieldRecord, FirestoreIndexRecord } from '../../../utils/firestoreIndexes'

// The two lists used by the advanced export of Firestore > Indexes (2026-09-30). The interceptor
// (indexes.interceptor.ts) filters the console's `…/collectionGroups/-/indexes` and `…/collectionGroups/-/fields`
// responses and sends them; they are held here **by project, database and kind of list**, and the export makes the
// `firestore.indexes.json` of that database from them (useApp.tsx).
//
// **A list is replaced as a whole.** The console fetches both lists again when the page opens and every time manual and
// automatic are switched (measured), so the most recent response is the current list. If a response is split into pages
// (`nextPageToken`, never seen when measuring), later pages (requests with a `pageToken`) are appended to the earlier
// ones, and until the last page arrives the list is "not fully received" (`complete: false`). A later page that comes
// without its first page having been seen makes the list **broken**: until a new first page arrives, it does not count
// as fully received (so that an incomplete file does not go out as "everything").
//
// **This is a listener without an origin check** (app.content/index.ts). The shape is filtered again here
// (utils/firestoreIndexes.ts, the same allowlist as the sending side), and the numbers are bounded: the items of one
// message and the sum of index fields in the field settings list (the same limits as the sending side), one list
// (including appended pages; over the limit it is broken), and 20 databases (the one seen longest ago is dropped
// first). So the most this tab holds is, per database, 100,000 fields of composite indexes and 20,000 index fields of
// field settings. What a forged message can do is **swap the advanced file of that database**. The export compares with
// the screen (the count of the table on screen and the index IDs of that page), so a different count is blocked, but a
// forgery made to match with the same count and the same IDs, and **the list that is not on screen** (the field
// settings when exporting from manual), cannot be blocked.
//
// **A message over the limit makes that list broken** (review of 2026-09-30). Dropped silently, the list received
// earlier would stay "fully received". If that list of that database came again and could not be read, what is held is
// no longer the current list. It is the same rule as when an appended list goes over the limit, and the items held are
// released too.
//
// **There is one kind of staleness this file cannot prevent.** For a failed request (not 2xx, or a response that could
// not be read) the sending side **sends nothing** (a condition under which the bridge was approved; see the header
// comment of indexes.interceptor.ts). So when the console fetches the two lists again and **only one fails**, that one
// keeps the list received earlier as "fully received". If the indexes were changed outside the tab in the meantime and
// that list is **the one not on screen** (the comparison in useApp looks only at the table on screen), a stale list
// goes out in `firestore.indexes.json`. To prevent it, failed requests would also have to report "that list is unknown
// now", but that widens the bridge and has not been decided.
//
// It is only in the memory of this device. It is not written to storage and disappears when the tab is closed.

/**
 * The limit on the number of databases held. Over it, the one seen longest ago is dropped first. It is not a measured
 * value but one chosen to bound memory.
 */
export const FIRESTORE_INDEXES_DATABASE_LIMIT = 20

/**
 * The shape of a project ID, the same as in auth/capture.ts (the key separator NUL, spaces and `/` cannot be in it).
 */
const PROJECT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,127}$/

/**
 * The shape of a database ID: `(default)` or a named database (the same rule as `databaseIdOfConsoleUrl` of
 * firestore/util.ts).
 */
const DATABASE_PATTERN = /^\(default\)$|^[a-z][a-z0-9-]{0,62}$/

type Entry<T> = {
  items: T[]
  /** The last response said there is a later page: waiting for the next `append`. */
  expectingMore: boolean
  /**
   * A later page came without its first page having been seen, or the limit was exceeded: until a new first page
   * arrives, it does not count as fully received.
   */
  broken: boolean
}

/**
 * What a message over the limit leaves behind: a broken, empty list. Only a new first page within the limit makes it
 * "fully received" again.
 */
const BROKEN: Entry<never> = { items: [], expectingMore: false, broken: true }

type DatabaseCapture = {
  indexes?: Entry<FirestoreIndexRecord>
  fields?: Entry<FirestoreFieldRecord>
}

/**
 * `${project}\u0000${database}` → the two lists. The insertion order is the order they were seen (when seen again, it
 * is deleted and inserted again).
 */
const captures = new Map<string, DatabaseCapture>()

export const saveFirestoreIndexes: SaveData = (data) => {
  const {
    firestoreIndexesProject: project,
    firestoreIndexesDatabase: database,
    firestoreIndexesKind: kind,
    firestoreIndexesItems: items,
    firestoreIndexesMore: more,
    firestoreIndexesAppend: append,
  } = data ?? {}

  if (
    typeof project !== 'string' ||
    !PROJECT_PATTERN.test(project) ||
    typeof database !== 'string' ||
    !DATABASE_PATTERN.test(database) ||
    (kind !== 'indexes' && kind !== 'fields') ||
    !Array.isArray(items) ||
    typeof more !== 'boolean' ||
    typeof append !== 'boolean'
  ) {
    return
  }

  const key = keyOf(project, database)
  const capture: DatabaseCapture = captures.get(key) ?? {}

  // INFO: Filtered again with the same function and the same limits as the sending side; this listener does not trust
  // the sender. A message over the limit (`null`) is not stored, and the list is marked broken (the header comment:
  // dropped silently, the earlier list would stay "fully received"). The real sender does not send a list over the
  // limit.
  if (kind === 'indexes') {
    const read = readFirestoreIndexList({ indexes: items })

    capture.indexes =
      read === null
        ? BROKEN
        : nextEntry(
            capture.indexes,
            read,
            more,
            append,
            (joined) => joined.length <= FIRESTORE_INDEXES_PER_MESSAGE_LIMIT,
          )
  } else {
    const read = readFirestoreFieldList({ fields: items })

    capture.fields =
      read === null ? BROKEN : nextEntry(capture.fields, read, more, append, isFirestoreFieldListWithinLimits)
  }

  captures.delete(key)
  captures.set(key, capture)

  while (captures.size > FIRESTORE_INDEXES_DATABASE_LIMIT) {
    const oldest = captures.keys().next().value

    if (oldest === undefined) {
      break
    }

    captures.delete(oldest)
  }
}

function nextEntry<T>(
  previous: Entry<T> | undefined,
  items: T[],
  more: boolean,
  append: boolean,
  /**
   * Whether the appended list is within the limit, the same limit as for one message (the number of items, and for
   * field settings the sum of index fields too).
   */
  fits: (joined: T[]) => boolean,
): Entry<T> {
  if (!append) {
    return { items, expectingMore: more, broken: false }
  }

  // INFO: Appends only to a list that was waiting for a later page. A later page that comes to a list that was not
  // waiting (fully received, or its first page not seen) makes it broken.
  const joined = [...(previous?.items ?? []), ...items]

  if (previous === undefined || !previous.expectingMore || previous.broken || !fits(joined)) {
    return { items: previous?.items ?? [], expectingMore: more, broken: true }
  }

  return { items: joined, expectingMore: more, broken: false }
}

/**
 * The two lists of that database, **only when both were received to the end**. Otherwise null (advanced stops with
 * `no_capture`). `__default__` is still in the field settings (it is left out when the file is made;
 * firestoreIndexesFileOf of utils/firestoreIndexes.ts).
 */
export function capturedFirestoreIndexes(
  project: string,
  database: string,
): { indexes: FirestoreIndexRecord[]; fields: FirestoreFieldRecord[] } | null {
  const capture = captures.get(keyOf(project, database))
  const { indexes, fields } = capture ?? {}

  if (!indexes || !fields || !isComplete(indexes) || !isComplete(fields)) {
    return null
  }

  return { indexes: indexes.items, fields: fields.items }
}

function isComplete(entry: Entry<unknown>): boolean {
  return !entry.expectingMore && !entry.broken
}

/** Clears what is held. Only the tests call it. The extension does not call it at runtime. */
export function resetCapturedFirestoreIndexes(): void {
  captures.clear()
}

function keyOf(project: string, database: string): string {
  return `${project}\u0000${database}`
}
