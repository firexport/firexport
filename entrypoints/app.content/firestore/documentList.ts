import { shapeOfText } from '../../../utils/consoleMiss'
import { reportConsoleMiss } from '../consoleMiss'
import type { SaveData } from '../type'
import { noteDocumentList } from './readMeter'

// Remembers the **list of document IDs** that the console fetches when a collection is opened in Panel view.
//
// Written after measuring the real console on 2026-09-23 (`firexport-test`, Chrome 153.0.8010.53, Korean). The console
// calls this every time a collection is opened:
//
//   GET /v1/projects/{p}/databases/{db}/documents/{collection}
//       ?mask.fieldPaths=_none_&pageSize=300&showMissing=true
//
// The response is `{ documents: [{ name, createTime, updateTime }], nextPageToken? }` and **has no fields.** So all we
// get here is the IDs and their count; an export, which needs values, still uses only `Listen/channel`.
//
// ## Why this file is separate from saveData.tsx
//
// It arrives through the same `window` message listener, but its nature is the opposite. Listen is a stream, so chunks
// have to be joined and frames counted (half of that file is about this), while this is **one piece of JSON that
// arrives at once**. In one file, a path without a buffer would sit next to the stream buffer logic and both would be
// harder to read.
//
// ## What 300 means: this count is not "the number of documents in the collection"
//
// Because of `pageSize=300`, when there are more documents the response has a `nextPageToken` and only 300 come
// (measured: `fx_bulk_1k` with 1000 → 300 documents + nextPageToken). When the user scrolls the list, the console calls
// the next page at the same path, this time with a `pageToken` in the query. So the interceptor sends that mark along,
// and here it decides **whether to overwrite or append**. Without the mark, page 2 would overwrite page 1 and the count
// would stay at 300 forever.
//
// **So while `hasMore` is true, this list is not the whole collection.** That is why the consumer (PanelGoTo.tsx) does
// not call its preview "search results": a document that is not here can still be reached with Enter. To give the exact
// number of documents we would have to call an aggregation query ourselves, which this extension does not do.

export type CollectionListing = {
  /**
   * The document IDs the console has fetched so far, in wire order (= the order the console draws them), not DOM order.
   */
  ids: string[]
  /** Whether there are more documents not fetched yet. If true, `ids.length` is a lower bound. */
  hasMore: boolean
}

/**
 * Wire name of the collection (`projects/{p}/databases/{db}/documents/{collection path}`) → its list.
 *
 * The key has the same form as in the document cache of `store.ts`, so the reading side builds it the same way as
 * `documentKeyOf` does (`collectionKeyOf` of util.ts). **Do not make a second version of it**: building cache keys
 * separately in two places is already a known point of failure in this repository.
 */
export const listingByCollection: { [name: string]: CollectionListing } = {}

/**
 * Who to tell when a new list arrives. **Without this the count almost never shows**: that state was seen in the real
 * console on 2026-09-23.
 *
 * The control is mounted as soon as the console draws the panel header, and that header is drawn **before** the list
 * response arrives. If the list were read only once at mount, the cache would be empty at that point and the count
 * would stay null forever (measured: it stayed empty even after moving between collections, while the interceptor was
 * sending its messages properly).
 *
 * The count having to grow when the user scrolls the list and the next 300 arrive depends on this for the same reason.
 */
const listeners = new Set<() => void>()

/** The shape that React's `useSyncExternalStore` takes as is. */
export function subscribeToListings(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notifyListings() {
  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      // Even if one subscriber throws, the others must be told. This path only updates the screen, so the error is
      // passed over quietly.
      console.log(e)
    }
  }
}

/**
 * The pattern that cuts what follows `documents/` on the wire as the document ID. Of the same family as
 * DOCUMENT_NAME_PATTERN in saveData.
 */
const DOCUMENT_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+\/documents\/(.+)$/s

/**
 * Remembers one list response sent by the interceptor.
 *
 * This listener has no origin check. So if the shape is wrong it **returns quietly**: throwing would also stop the
 * cache collection on the same listener.
 */
export const saveFirestoreDocumentList: SaveData = (data, _ctx) => {
  const { firestoreListCollection, firestoreListText, firestoreListAppend } = data ?? {}

  if (typeof firestoreListCollection !== 'string' || !firestoreListCollection) {
    return
  }

  if (typeof firestoreListText !== 'string' || !firestoreListText) {
    return
  }

  const parsed = parseDocumentList(firestoreListText)

  // INFO: It could not be read (not the same as "0"; see parseDocumentList), which means the console changed the shape
  // of the list response. The document count and the lookup are empty then.
  if (parsed === null) {
    reportConsoleMiss('doclist_unparsed', { shape: shapeOfText(firestoreListText) })
    return
  }

  const previous = firestoreListAppend === true ? listingByCollection[firestoreListCollection] : undefined

  // INFO: **Always put in a new object.** Subscribers use `useSyncExternalStore` to look at the identity of this value
  // and decide whether to draw again, so with an in-place change the count would not update.
  listingByCollection[firestoreListCollection] = {
    ids: previous ? mergeIds(previous.ids, parsed.ids) : parsed.ids,
    hasMore: parsed.hasMore,
  }

  notifyListings()

  // INFO: Read meter: this list is billed too (1 per document returned; measured, see the header comment of
  // readMeter.ts). The next page (pageToken) is counted separately too.
  noteDocumentList(firestoreListCollection, parsed.ids.length)
}

/**
 * @internal Exported for tests only.
 *
 * Turns one response body into a list of IDs. null if it is not JSON or `documents` is not an array. **This must be
 * told apart from an empty collection.** The response for a collection without documents is `{}`, with no `documents`
 * key at all, and that means "0", not "could not read". So a missing key is accepted as an empty array, and only a
 * value that is **not** an array backs off to null.
 */
export function parseDocumentList(text: string): CollectionListing | null {
  let body: unknown

  try {
    body = JSON.parse(text)
  } catch {
    return null
  }

  // INFO: An array is also `typeof 'object'`, so it is blocked separately. Otherwise `[]` would go the same way as an
  // object without `documents` and **be read as "0"**. Saying 0 for something that could not be read is the worst
  // failure of this feature.
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null
  }

  const { documents, nextPageToken } = body as { documents?: unknown; nextPageToken?: unknown }

  if (documents !== undefined && !Array.isArray(documents)) {
    return null
  }

  const ids: string[] = []

  for (const entry of documents ?? []) {
    const name = (entry as { name?: unknown } | null)?.name

    if (typeof name !== 'string') {
      continue
    }

    const id = DOCUMENT_NAME_PATTERN.exec(name)?.[1]

    if (id === undefined) {
      continue
    }

    // INFO: Only the last segment is used. Documents of subcollections do not come in this response (it is the list of
    // one collection), but the name itself is the full path, so without cutting it would not match the label on screen.
    ids.push(id.slice(id.lastIndexOf('/') + 1))
  }

  return { ids, hasMore: typeof nextPageToken === 'string' && nextPageToken !== '' }
}

/** Appends while keeping the order. The count is not inflated even when the same page comes twice (a refresh). */
function mergeIds(previous: string[], next: string[]): string[] {
  const seen = new Set(previous)
  const merged = previous.slice()

  for (const id of next) {
    if (!seen.has(id)) {
      seen.add(id)
      merged.push(id)
    }
  }

  return merged
}

/** @internal For tests only. Not called at runtime. */
export function resetListingByCollection() {
  for (const name of Object.keys(listingByCollection)) {
    delete listingByCollection[name]
  }
}
