import type { TypedValue, ValueObj } from './value'

export type Value =
  | string
  | number
  | RawNumber
  | boolean
  | null
  | { latitude: number; longitude: number }
  | Value[]
  | { [key: string]: Value }

/**
 * A number made by `JSON.rawJSON`: it carries an integer beyond 2^53 as its original text (`exactInteger` in value.ts).
 * `JSON.stringify` writes that text as it is, as a number literal, but through `Object.keys` it looks like a map with
 * the single key `rawJSON`, so code that walks over values filters it out first with `isRawNumber`.
 */
export type RawNumber = { readonly rawJSON: string }

/**
 * A value read from a cached document: the same as `Value`, except that timestamp and reference are values that carry
 * their type (`TypedValue` in value.ts) (2026-10-10: the value format follows the setting at the moment export is
 * clicked, and the type must be known at that point. The reason is at `valueObjToCached` in value.ts). The cache itself
 * holds the Value JSON of the wire (`CachedDocument`), and the place that reads it makes these values with
 * `cachedFields` in value.ts. Before it is used in a file, an event or on the screen, `formatValue` turns it into a
 * plain `Value`.
 */
export type CachedValue =
  | string
  | number
  | RawNumber
  | boolean
  | null
  | TypedValue
  | CachedValue[]
  | { [key: string]: CachedValue }

/**
 * The two times Firestore records on a document (2026-10-10, the document time columns). They are the `createTime` and
 * `updateTime` text of the wire, unchanged (RFC 3339 UTC). null if the response does not have them.
 */
export type DocumentTimes = { createTime: string | null; updateTime: string | null }

/**
 * One document of the cache: **everything in the wire document except its name** (the name is the key, 2026-10-14). The
 * fields are Value JSON, unchanged (`{ integerValue: '1' }`), and the place that reads them converts them with
 * `cachedFields` in value.ts.
 *
 * Before 2026-10-14 they were converted to JS values on arrival, and that is where the type was lost. Integers and
 * doubles (`integerValue: '1'` and `doubleValue: 1` were both `1`), bytes and text (base64 text), and geopoints and
 * maps with the keys `latitude` and `longitude` were the same value inside the cache (only timestamp and reference
 * carried their type, from 10-10 on). The two times were held separately too (`documentTimesById`). The cache now holds
 * what the console received as it is, and the place that uses it (the value formats of the file, copying in the Panel
 * view) decides what to turn it into. For a document with no fields at all, `fields` is `{}`.
 *
 * **A document with a value that cannot be converted is not held**: before storing it, saveData.tsx converts it once
 * with `valueObjToCached` and drops the whole document if that throws (the same as before). So `cachedFields` does not
 * throw where the cache is read.
 */
export type CachedDocument = DocumentTimes & { fields: { [key: string]: ValueObj } }

/**
 * The advanced cache. The key is the wire's `document.name`, **unchanged**:
 * `projects/{p}/databases/{db}/documents/{path}`.
 *
 * Before 2026-09-08 the key was `/{path}`, with the root cut off. The same path in another project/database then landed
 * in the same entry, so saveData **cleared the whole cache every time the page URL changed.** That clearing was the
 * main cause of `cache_miss`: the console does not send a document again once it has received it, so after the clearing
 * there was no way to bring it back.
 *
 * The key itself now contains the project/database, so a collision is structurally impossible, and the cache does not
 * clear itself. The only place that drops entries is `pruneDocumentById`, at export time.
 */
export const documentById: { [name: string]: CachedDocument } = {}

/**
 * Where to report that the cache has changed (2026-12-10: the field values in the Panel view list, listFields/rows.ts).
 * The cache is a plain object modified in place, so there is no way to ask it whether it has changed. The values of the
 * list rows come **later**, in Listen frames (the list is drawn first from the IDs of REST alone), and values that
 * change in real time come the same way. It is called for every frame, so subscribers batch their work to once per
 * animation frame.
 */
const documentListeners = new Set<() => void>()

/**
 * Goes up by one on every change: React's `useSyncExternalStore` sees the change by this number (the cache object is
 * always the same object).
 */
let documentsVersion = 0

/** The shape that React's `useSyncExternalStore` takes directly. Call the returned function to stop listening. */
export function subscribeToDocuments(listener: () => void): () => void {
  documentListeners.add(listener)

  return () => {
    documentListeners.delete(listener)
  }
}

export function readDocumentsVersion(): number {
  return documentsVersion
}

function notifyDocuments() {
  documentsVersion += 1

  for (const listener of documentListeners) {
    try {
      listener()
    } catch (e) {
      // If one subscriber throws, the others must still be called, and the path that fills the cache (saveData) must
      // not stop.
      console.log(e)
    }
  }
}

export function extendDocumentById(newDocumentById: { [name: string]: CachedDocument }) {
  // INFO: This assigns in place. The earlier `{ ...documentById, ...newDocumentById }` copied the whole cache on every
  // frame, so for a collection of 100,000 documents the work was the number of frames × the number of documents. Every
  // key starts with 'projects/', so it cannot collide with a name of Object.prototype.
  Object.assign(documentById, newDocumentById)
  notifyDocuments()
}

/**
 * Drops entries that are not under `databasePrefix` (`projects/{p}/databases/{db}`).
 *
 * The cache no longer clears itself, so this is its only limit. Collections accumulating within the same database are
 * left alone: the console itself holds those documents in memory too, so the scale is the same. It is called at export
 * time because only then does the URL say for certain what is being viewed. Clearing while the stream is flowing is
 * exactly the bug that was fixed.
 */
export function pruneDocumentById(databasePrefix: string) {
  const keep = `${databasePrefix}/documents/`
  let isPruned = false

  for (const name of Object.keys(documentById)) {
    if (!name.startsWith(keep)) {
      delete documentById[name]
      isPruned = true
    }
  }

  if (isPruned) {
    notifyDocuments()
  }
}

/** @internal Tests only. Not called at run time: clearing the whole cache is the very bug that was fixed. */
export function resetDocumentById() {
  for (const name of Object.keys(documentById)) {
    delete documentById[name]
  }
}
