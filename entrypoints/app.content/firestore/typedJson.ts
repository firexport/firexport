import type { CachedDocument } from './store'
import { documentPathOfKey } from './util'
import type { ValueObj } from './value'

// Type-preserving JSON (2026-10-14, `jsonTypes` in the settings).
//
// **One row is a Document of Firestore REST**: `{ name, fields, createTime, updateTime }`, with the fields as Value
// JSON (`{ integerValue: '1' }`) unchanged (by design: the wire form as is, not a marker such as the `__time__` of
// other tools). It uses what the console received as is, so there are no conversion rules. That is why integers and
// doubles, bytes and text, geopoints and maps, and NaN or ±Infinity and strings with the same text all differ in the
// file. For the query builder it is made from the Listen cache (`CachedDocument` in store.ts, which has held the wire
// document as is since 2026-10-14), and for the Enterprise Native editor from the results of the run response
// (pipeline.ts). It is not used for MongoDB-compatible results.
//
// **Choices about the shape (open to change).**
//
// - The key order is `name`, `fields`, `createTime`, `updateTime`, the order in which Firestore REST returns a
//   document. **Fields are in name order (the default `sort()`), and so are the insides of maps.** When the same
//   document was opened twice in the real console that day, Listen sent the fields in a different order (the values
//   were the same). Written in the received order, two exports of the same data would have different bytes, and a diff
//   would always be noisy. A map in Value JSON has no order, so nothing is lost by sorting. (Names that look like
//   integers, `'10'` and `'9'`, are pulled to the front by JS objects and come out in numeric order. The order is still
//   always the same.)
// - **`fields` is always there**: a document without fields (a phantom document that only has subcollections) also has
//   `{}`. The wire (proto3 JSON) leaves that key out, but every row needs the same keys so that a script reading
//   `doc.fields.x` does not die on that one row. The value read is the same (an empty map).
// - If the name or a time is unknown, that key is absent: aggregation results have neither `name` nor times (REST
//   returns them that way).
// - Fields turned off in the console's column picker are left out of `fields`. It is the same user choice as for the
//   other formats. A document with fields left out is still a REST Document (the same shape as a document read with a
//   field mask).

/** One row of type-preserving JSON: a Document of Firestore REST. */
export type RestDocument = {
  name?: string
  fields: { [key: string]: ValueObj }
  createTime?: string
  updateTime?: string
}

const NO_FIELDS: ReadonlySet<string> = new Set()

/**
 * One document → one row (see the header comment). `name` is the document name on the wire
 * (`projects/{p}/databases/{db}/documents/{path}`; the cache key in the query builder, `name` of the result in the
 * editor), and null if unknown. `excludedFields` are left out of `fields`. The fields are created anew in name order
 * without changing the received object (the cached document must stay as is for the next export to give the same
 * values).
 */
export function restDocument(
  name: string | null,
  document: Pick<CachedDocument, 'fields'> & Partial<Pick<CachedDocument, 'createTime' | 'updateTime'>>,
  excludedFields: ReadonlySet<string> = NO_FIELDS,
): RestDocument {
  const fields = sortedFields(document.fields, excludedFields)
  const row: RestDocument = name === null ? { fields } : { name, fields }

  if (typeof document.createTime === 'string') {
    row.createTime = document.createTime
  }

  if (typeof document.updateTime === 'string') {
    row.updateTime = document.updateTime
  }

  return row
}

/**
 * Fields in name order, including the insides of map values and maps inside arrays (see the header comment).
 * `excludedFields` are left out only at the top level (the column picker only turns off top-level fields).
 */
function sortedFields(
  fields: { [key: string]: ValueObj },
  excludedFields: ReadonlySet<string> = NO_FIELDS,
): { [key: string]: ValueObj } {
  const sorted: { [key: string]: ValueObj } = {}

  for (const key of Object.keys(fields).sort()) {
    if (!excludedFields.has(key)) {
      sorted[key] = sortedValue(fields[key] as ValueObj)
    }
  }

  return sorted
}

/**
 * One Value: for a map the inner fields in name order, for an array each element. Everything else stays as received
 * (other keys of the wire are not touched). The equality check of document history also uses it (history/diff.ts).
 */
export function sortedValue(value: ValueObj): ValueObj {
  if (value.mapValue?.fields !== undefined) {
    return { ...value, mapValue: { ...value.mapValue, fields: sortedFields(value.mapValue.fields) } }
  }

  if (value.arrayValue?.values !== undefined) {
    return { ...value, arrayValue: { ...value.arrayValue, values: value.arrayValue.values.map(sortedValue) } }
  }

  return value
}

/**
 * The key of the JSON map (`jsonLayout: 'map'`), **the same key** as in a map of the same documents without types: the
 * text the console renders in the `Document ID` cell of that row. For a collection in the query builder it is the last
 * segment (`u1`); for a collection group and the Enterprise editor it is the path with a leading slash
 * (`/users/u1/orders/o9`, the reverse of `documentKeyFor` in util.ts). Without a name (aggregation results) it is null,
 * and the map throws that there is no key (the same as the map without types).
 */
export function restDocumentMapKey(row: { name?: unknown }, scopeType: string): string | null {
  const path = typeof row.name === 'string' ? documentPathOfKey(row.name) : null

  if (path === null) {
    return null
  }

  return scopeType === 'collection_group' ? `/${path}` : (path.split('/').at(-1) ?? null)
}

/**
 * The text of the file (`firexport_error_*.txt`) that lists the documents type-preserving JSON could not fully include.
 * It is file content, so it is not translated (the alert next to it says the same in the console's language). Empty
 * sections are not written.
 *
 * - `missing`: documents that are **not in the file** because they were not in the cache. Values of unknown type are
 *   not made up (by design: make as much of the file as possible, and say so).
 * - `partial`: documents that are in the file, but had fields drawn in the console table that were not in the cached
 *   document. The document went out as the cache holds it.
 */
export function typedJsonErrorText({ missing, partial }: { missing: string[]; partial: string[] }): string {
  const sections: string[] = []

  if (missing.length > 0) {
    sections.push(
      'These documents are NOT in the JSON file. Firexport keeps Firestore types only for documents whose data the console ' +
        'sent to this tab, and it had none for these.\n' +
        'Reload the page, run the query again, then export again to include them.\n\n' +
        missing.join('\n'),
    )
  }

  if (partial.length > 0) {
    sections.push(
      'These documents are in the JSON file, but the console table showed fields that were not in the data this tab ' +
        'received, so they may be missing from the file.\n' +
        'Reload the page, run the query again, then export again to be sure.\n\n' +
        partial.join('\n'),
    )
  }

  return sections.join('\n\n\n')
}
