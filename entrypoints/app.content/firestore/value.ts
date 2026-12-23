import { DEFAULT_VALUE_FORMATS } from '../../../utils/exportOptions'
import type { ReferenceFormat, TimestampFormat, ValueFormats } from '../../../utils/exportOptions'
import type { CachedDocument, CachedValue, RawNumber, Value } from './store'

// Turns the Value JSON of Firestore REST/Listen into JS values. **Moved as a whole from saveData.tsx** (2026-09-24),
// for one reason: the results of the Enterprise query editor (`documents:executePipeline`, firestore/pipeline.ts) come
// as the same Value JSON, and exporting those results as advanced must use **the same conversion**. With two copies,
// fixing only one of them would make the same document come out with different values from the query builder and from
// the editor.
//
// It used to be `@internal` (tests only). Now it is an ordinary function that is called at runtime from two places
// (pipelineEntity.ts and jsQuery/rows.ts).
//
// **Integers beyond 2^53 are carried as their original text** (2026-10-09). Before that, int64 was read with
// `parseInt`, so `9007199254740993` came out as `9007199254740992`. Five places lost the value in the same way: here,
// `mongoValue` in mongo.ts, the int64 field in panelDoc.ts, and the number cells and the map/array cells of `parse` in
// util.ts. All five now decide with the single `exactInteger` below. If even one of them differed, the same document
// would come out with different values depending on the path.

/**
 * An integer literal, the same as the integer part of the JSON number grammar. `JSON.rawJSON` accepts only this shape
 * (it throws on a leading 0 or `+`).
 */
const INTEGER_LITERAL = /^-?(?:0|[1-9][0-9]*)$/

// INFO: These are two ES2026 functions (Chrome 114, Firefox 135; the minimum version of the Firefox build is 140). The
// lib of TypeScript 7.0 does not have them yet, so they are typed only here. In browsers without them (Chrome 113 and
// below) both are undefined, and integers are then read as numbers, as before.
const json = JSON as JSON & {
  rawJSON?: (text: string) => RawNumber
  isRawJSON?: (value: unknown) => boolean
}

/**
 * The value read from the text of an integer. If `parsed`, the result of the conversion the caller already did
 * (`parseInt` or `Number`), is not a safe integer and `text` is an integer literal, this returns **a `JSON.rawJSON`
 * holding that text** instead of a number. Everything else is `parsed` as is: small integers, non-integers and `NaN`
 * are the same as before.
 *
 * Integers beyond 2^53 that can be represented exactly (`9007199254740994`) are held as text too. The text written to
 * the file is the same, so there is no reason to tell them apart. Even when a double arrives in the shape of an integer
 * (basic cannot tell int64 from double: the console draws `1e20` as `100000000000000000000`), the text equals the
 * `JSON.stringify` of that double, so the file does not differ from before by a single character.
 */
export function exactInteger(text: string, parsed: number): number | RawNumber {
  if (Number.isSafeInteger(parsed) || !INTEGER_LITERAL.test(text) || json.rawJSON === undefined) {
    return parsed
  }

  return json.rawJSON(text)
}

/**
 * Whether this is a number held as text, made by `exactInteger`. Code that walks values with `Object.keys` (CSV
 * flattening, YAML, the basic/advanced comparison) uses it to tell such a number from a map.
 */
export function isRawNumber(value: unknown): value is RawNumber {
  return json.isRawJSON?.(value) === true
}

/**
 * `JSON.parse`, but integer literals beyond 2^53 are preserved with `exactInteger`. The third argument of the reviver
 * (`context.source`) is the original text of the number. It belongs to the same proposal as `JSON.rawJSON`, so the same
 * browsers have it. Without it, this is plain `JSON.parse`.
 */
export function parseJsonExact(text: string): any {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source !== undefined ? exactInteger(context.source, value) : value,
  )
}

export type ValueObj = {
  stringValue?: string
  integerValue?: string
  doubleValue?: number
  booleanValue?: boolean
  nullValue?: null
  timestampValue?: string
  referenceValue?: string
  // INFO: Both coordinates are **optional**. The wire format is proto3 JSON, which does not send fields that have their
  // default value at all. Latitude and longitude are not oneof members but plain doubles of a nested message
  // (google.type.LatLng), so that omission rule applies to them. A coordinate of 0 does not arrive: a point on the
  // equator comes as `{"longitude":127}`, and the origin as `{}` (measured 2026-09-16 by seeding firexport-test and
  // reading it over REST).
  // arrayValue.values and mapValue.fields are optional for the same reason. **These three are all of them**: every
  // other key is a oneof member and is sent even with its default value (confirmed for `""`, `"0"`, `0`, `false`,
  // `null`).
  geoPointValue?: {
    latitude?: number
    longitude?: number
  }
  arrayValue?: {
    values?: ValueObj[]
  }
  mapValue?: {
    fields?: {
      [key: string]: ValueObj
    }
  }
  bytesValue?: string
}

/**
 * Turns one Value JSON into a JS value. Throws on an unknown shape; the caller catches it per document (Listen) or per
 * cell (pipeline).
 *
 * If `formats` is given, those value formats (timestamp, reference) are applied. If not, the value is exactly as it was
 * before formats existed. It goes through the same path as `valueObjToCached`, which makes the values for the cache, so
 * the Listen cache (query builder) and the editor results (pipeline) give the same values for the same document.
 */
export function valueObjToValue(valueObj: ValueObj, formats: ValueFormats = DEFAULT_VALUE_FORMATS): Value {
  return formatValue(valueObjToCached(valueObj), formats)
}

/**
 * Turns one Value JSON into **a value read from a cached document** (2026-10-10). It is the same as `valueObjToValue`
 * except for two types: a timestamp and a reference become values that know their type (`FirestoreTimestamp`,
 * `FirestoreReference`) instead of plain text.
 *
 * **Why the type is kept.** Value formats follow the settings at the moment export is clicked. If the values were
 * turned into plain text before that, then at export time nothing would tell whether `2026-08-24T04:16:09Z` is a
 * timestamp or a string field of that shape, and converting by guessing from the shape would silently change real
 * strings. So the two travel with their type up to the merge, and the places that read the cache (the merge in
 * merge.ts, the Panel view copy) turn them into plain values with `formatValue`. A geopoint has no format to choose, so
 * it is a plain object as before. On 2026-10-10 the cache held these values; since 10-14 the cache
 * holds the Value JSON itself (`CachedDocument` in store.ts), and `cachedFields` calls this function when reading.
 * saveData.tsx converts each document once with this function before storing it, so a document that throws does not
 * enter the cache.
 *
 * The `toJSON` of both gives exactly the earlier text, so even if they flow unconverted into `JSON.stringify`, the text
 * in files and events is the same as before. Do not rely on that, though (a CSV cell is not `JSON.stringify`): the type
 * of a value that was read is `CachedValue`, so the type check catches it if it is put where a `Value` belongs without
 * conversion.
 */
export function valueObjToCached(valueObj: ValueObj): CachedValue {
  if (valueObj.stringValue !== undefined) {
    return valueObj.stringValue
  } else if (valueObj.integerValue !== undefined) {
    return exactInteger(valueObj.integerValue, parseInt(valueObj.integerValue, 10))
  } else if (valueObj.doubleValue !== undefined) {
    return valueObj.doubleValue
  } else if (valueObj.booleanValue !== undefined) {
    return valueObj.booleanValue
  } else if (valueObj.nullValue !== undefined) {
    return valueObj.nullValue
  } else if (valueObj.timestampValue !== undefined) {
    return new FirestoreTimestamp(valueObj.timestampValue)
  } else if (valueObj.referenceValue !== undefined) {
    return new FirestoreReference(valueObj.referenceValue)
  } else if (valueObj.geoPointValue !== undefined) {
    // INFO: Fill in 0. Returned as is, the origin would become `{}` and be indistinguishable from "no coordinates", and
    // a point with only one coordinate at 0 would lose that coordinate **without even looking wrong**, as in
    // `{"longitude":127}`. Firestore has no geopoint without coordinates (both are required), so 0 is right for a
    // missing one. See the comment on ValueObj.geoPointValue. It is the same thing that arrayValue / mapValue do below
    // with `?? []` and `?? {}`.
    const { latitude, longitude } = valueObj.geoPointValue
    return { latitude: latitude ?? 0, longitude: longitude ?? 0 }
  } else if (valueObj.arrayValue !== undefined) {
    const values = valueObj.arrayValue.values ?? []
    return values.map<CachedValue>((_valueObj) => valueObjToCached(_valueObj))
  } else if (valueObj.mapValue !== undefined) {
    const fields = valueObj.mapValue.fields ?? {}
    const map: { [key: string]: CachedValue } = {}

    for (const [key, _valueObj] of Object.entries(fields)) {
      map[key] = valueObjToCached(_valueObj)
    }

    return map
  } else if (valueObj.bytesValue !== undefined) {
    return valueObj.bytesValue
  } else {
    throw new Error(`unknown valueObj: ${JSON.stringify(valueObj)}`)
  }
}

/**
 * Turns the fields of a cached document (`CachedDocument` in store.ts) into the values to read, with `valueObjToCached`
 * for each field. It does not throw: saveData.tsx puts only documents that it has already converted with the same
 * function into the cache.
 */
export function cachedFields(document: CachedDocument): { [key: string]: CachedValue } {
  const fields: { [key: string]: CachedValue } = {}

  for (const [key, valueObj] of Object.entries(document.fields)) {
    fields[key] = valueObjToCached(valueObj)
  }

  return fields
}

/** A timestamp read from the cache. Holds the RFC 3339 text of the wire (`2026-08-24T04:16:09.123456Z`) as is. */
export class FirestoreTimestamp {
  constructor(readonly text: string) {}

  toJSON(): string {
    return this.text
  }
}

/**
 * A reference read from the cache. Holds the full name of the wire
 * (`projects/p/databases/(default)/documents/users/u1`) as is.
 */
export class FirestoreReference {
  constructor(readonly name: string) {}

  toJSON(): string {
    return this.name
  }
}

/** The two values that carry their type when read from the cache. */
export type TypedValue = FirestoreTimestamp | FirestoreReference

export function isTypedValue(value: unknown): value is TypedValue {
  return value instanceof FirestoreTimestamp || value instanceof FirestoreReference
}

/**
 * Applies the value formats to one value and gives a plain value. Accepts values from the cache (`CachedValue`, which
 * can contain the two typed values) as well as values scraped from the console's table.
 *
 * - The two typed values are converted to the chosen shape (`formatTimestamp`, `formatReference`). With
 *   `DEFAULT_VALUE_FORMATS` it is exactly the earlier text.
 * - Integers beyond 2^53 (`isRawNumber`) stay as they are.
 * - Maps and arrays are walked all the way in (a map can hold a timestamp too). **If nothing changed, the object that
 *   was passed in is returned as is**: passing a scraped row through creates no new object, so the same object flows on
 *   as in the earlier path.
 *
 * A map is rebuilt with the same assignments as the earlier `valueObjToValue`, so the key order is preserved.
 */
export function formatValue(value: unknown, formats: ValueFormats): any {
  if (value instanceof FirestoreTimestamp) {
    return formatTimestamp(value.text, formats.timestamp)
  }

  if (value instanceof FirestoreReference) {
    return formatReference(value.name, formats.reference)
  }

  if (Array.isArray(value)) {
    let isChanged = false

    const formatted = value.map((item) => {
      const next = formatValue(item, formats)

      if (!Object.is(next, item)) {
        isChanged = true
      }

      return next
    })

    return isChanged ? formatted : value
  }

  if (typeof value === 'object' && value !== null && !isRawNumber(value)) {
    let isChanged = false
    const formatted: { [key: string]: unknown } = {}

    for (const [key, item] of Object.entries(value)) {
      const next = formatValue(item, formats)

      if (!Object.is(next, item)) {
        isChanged = true
      }

      formatted[key] = next
    }

    return isChanged ? formatted : value
  }

  return value
}

/**
 * Applies the value formats to one row (field → value). If no cell changed, the row that was passed in is returned as
 * is (`formatValue`).
 */
export function formatRow<T extends { [key: string]: unknown }>(row: T, formats: ValueFormats): { [key: string]: any } {
  return formatValue(row, formats)
}

/**
 * Turns the fields of one cached document into plain values exactly as before. Used where value formats are not applied
 * (the Panel view copy). Typed values do become the same text through `toJSON`, but nothing guarantees that that place
 * passes them on only as JSON (messages in Firefox are structured clones).
 */
export function plainDocument(document: CachedDocument): { [key: string]: Value } {
  return formatValue(cachedFields(document), DEFAULT_VALUE_FORMATS)
}

/**
 * The timestamp text of the wire. It is the RFC 3339 UTC that Firestore sends, with 0, 3, 6 or 9 fractional digits
 * (measured on `f_ts` of `fx_types`: `2026-08-24T04:16:09.123456Z`). The year is 0001 to 9999.
 */
const WIRE_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/

/**
 * Turns one timestamp into the chosen shape. Text that cannot be read is returned **exactly as received**: the original
 * is better than turning an unknown shape into a different moment. The local time of `spreadsheet` is in the time zone
 * of this browser (the same time zone the console draws in its table).
 */
export function formatTimestamp(text: string, format: TimestampFormat): string | number {
  if (format === 'iso') {
    return text
  }

  const match = WIRE_TIMESTAMP.exec(text)

  if (!match) {
    return text
  }

  const [, year, month, day, hour, minute, second, fraction = ''] = match
  const date = new Date(0)

  // INFO: `Date.UTC` reads the years 0 to 99 as 1900s, so a value such as year 0001 would become 1901. setUTCFullYear
  // does not do that.
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day))
  date.setUTCHours(Number(hour), Number(minute), Number(second), Number(fraction.slice(1, 4).padEnd(3, '0')))

  const millis = date.getTime()

  // INFO: Out-of-range parts (month 13, day 45, hour 99) make Date roll over to the next month or day and produce **a
  // different moment**, so check that the result matches the parts that were read.
  if (
    Number.isNaN(millis) ||
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    return text
  }

  if (format === 'unixMillis') {
    return millis
  }

  const local = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`
  const clock = `${pad(date.getHours(), 2)}:${pad(date.getMinutes(), 2)}:${pad(date.getSeconds(), 2)}`

  return `${local} ${clock}`
}

function pad(value: number, width: number): string {
  return value < 0 ? `-${String(-value).padStart(width, '0')}` : String(value).padStart(width, '0')
}

/**
 * Extracts the document path from a document name of the wire (the same shape as `documentPathOfKey` in util.ts; it is
 * kept separately because that file imports this one).
 */
const REFERENCE_NAME = /^projects\/[^/]+\/databases\/[^/]+\/documents\/(.+)$/s

/**
 * Turns one reference into the chosen shape. If the name does not have the shape of a document name, the text is
 * returned exactly as received.
 */
export function formatReference(name: string, format: ReferenceFormat): string {
  if (format === 'name') {
    return name
  }

  const path = REFERENCE_NAME.exec(name)?.[1]

  if (path === undefined) {
    return name
  }

  return path
}
