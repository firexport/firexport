import type { CachedDocument, DocumentTimes, Value } from '../../entrypoints/app.content/firestore/store'
import { plainDocument } from '../../entrypoints/app.content/firestore/value'
import type { ValueObj } from '../../entrypoints/app.content/firestore/value'

// The document cache (`documentById` in store.ts) holds documents as on the wire: the fields are Value JSON and the two
// times are strings (2026-10-14, `CachedDocument` in store.ts). Most values that tests plant and read are plain JS
// values, so they are converted here in both directions.
//
// The cache has no class instances (values that carry a type are created when read), so a store obtained through
// `vi.resetModules()` can be read with this file's value.ts.

/**
 * One plain value as Value JSON. A number is `integerValue` (text) if it is an integer, otherwise `doubleValue`. An
 * object is `mapValue`. For what cannot be told from a plain value (timestamp, reference, geopoint, bytes), give the
 * Value JSON directly to `wireDocument`.
 */
export function toValueObj(value: unknown): ValueObj {
  if (value === null) {
    return { nullValue: null }
  }

  if (typeof value === 'string') {
    return { stringValue: value }
  }

  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  }

  if (typeof value === 'boolean') {
    return { booleanValue: value }
  }

  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toValueObj) } }
  }

  if (typeof value === 'object') {
    const fields: { [key: string]: ValueObj } = {}

    for (const [key, item] of Object.entries(value)) {
      fields[key] = toValueObj(item)
    }

    return { mapValue: { fields } }
  }

  throw new Error(`no Value JSON for ${String(value)}`)
}

/** One cached document from Value JSON fields. The times are null when not given. */
export function wireDocument(fields: { [key: string]: ValueObj }, times: Partial<DocumentTimes> = {}): CachedDocument {
  return { fields, createTime: times.createTime ?? null, updateTime: times.updateTime ?? null }
}

/** One cached document from plain fields (`toValueObj`). */
export function cachedDocument(fields: { [key: string]: unknown }, times: Partial<DocumentTimes> = {}): CachedDocument {
  const wire: { [key: string]: ValueObj } = {}

  for (const [key, value] of Object.entries(fields)) {
    wire[key] = toValueObj(value)
  }

  return wireDocument(wire, times)
}

/** Turns name → plain fields into name → cached document: `extendDocumentById(cachedDocuments({ … }))`. */
export function cachedDocuments(
  documents: { [name: string]: { [key: string]: unknown } },
  times: Partial<DocumentTimes> = {},
): { [name: string]: CachedDocument } {
  const byName: { [name: string]: CachedDocument } = {}

  for (const [name, fields] of Object.entries(documents)) {
    byName[name] = cachedDocument(fields, times)
  }

  return byName
}

/** The whole cache as name → plain fields (`plainDocument` in value.ts), to see what it holds in the earlier shape. */
export function plainCache(cache: { [name: string]: CachedDocument }): { [name: string]: { [key: string]: Value } } {
  const byName: { [name: string]: { [key: string]: Value } } = {}

  for (const [name, document] of Object.entries(cache)) {
    byName[name] = plainDocument(document)
  }

  return byName
}
