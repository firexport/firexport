import { formatTimestamp } from '../value'
import type { ValueObj } from '../value'

// One field value drawn in a row of the Panel view list. **It is the same text the console draws in that row when a
// filter is set** (2026-12-10). When a filter is set in a collection with no chosen fields, the console's line stands
// in the same place (rows.ts), so the text must be the same for the two to be read as the same thing.
//
// Read from the console bundle (2026-12-10, Korean console): two functions make the `filterValue` of a list item
// (`f7e-panel-list-item`).
//  - With a filter or sort set, the list comes again over REST (`orderBy=<f>&mask.fieldPaths=<f>`). `THk` draws the
//    values of those documents. **This is the one we follow.**
//  - Rows that change in real time after that are drawn by `SHk` from SDK values. Only references (`/path`), bytes (cut
//    at 25 characters), empty maps (`{}`) and integers over 2^53 (JS numbers) differ.
// Measured (2026-12-10, `fx_types` of `(default)` in `firexport-test`, 22 value shapes in 23 documents): the rows drawn
// by the console's sort and the text of this function are the same for all 22.
//
// It is `THk` rewritten as is on top of the wire Value JSON.
//  - Strings are `"…"` (with the quotes), integers the wire text as is, doubles and booleans the `toString` of JS, null
//    is `null`.
//  - A timestamp is Closure's `DateTimeFormat(9)` (LONG_DATETIME, in this browser's time zone). It differs from
//    long/long of `Intl` only in the time zone name (`GMT+9` ↔ `UTC+9`), so only that name is changed to the console's.
//  - A geopoint is `[37.5° N, 127° E]`, a reference the **full name** (`projects/…/documents/…`), bytes the base64
//    **without cutting**, a vector `vector<N>`.
//  - An array `[a, b]` or a map `{k: v}` joins its contents with `, `, **cuts that text at 25 characters** and adds
//    `...`. The values inside use the same function.
//  - **Map keys are listed in character order, the one thing that differs from the console on purpose.** The console
//    keeps the order received, but that order differs from response to response (measured: the console drew the same
//    map of the same document as `{b: 2, a: "x"}` and `{a: "x", b: 2}` in two loads). Our cache also has the order
//    Listen sent, so the row would keep changing.
//  - **An empty map is empty text**: an empty map on the wire has no `fields`, and `THk` draws a map only if there is
//    `fields` (otherwise it falls through to the empty text at the end).

/** The length at which the inner text of an array or map is cut, the same as the console. */
const CUT = 25

/** When the document does not have the field. String values have their quotes, so they cannot be confused with this. */
export const MISSING_VALUE = '—'

/**
 * Turns one value into the text of the console's filter value. `locale` is the language for drawing a timestamp, which
 * is the console's `<html lang>` (the console draws with the bundle of that language). If empty, it is the browser's
 * default. It does not throw: an unknown shape gives empty text (as the console does).
 */
export function formatListValue(value: ValueObj | undefined, locale: string): string {
  if (!value || typeof value !== 'object') {
    return ''
  }

  if (value.nullValue !== undefined) {
    return 'null'
  }

  if (value.stringValue !== undefined) {
    return `"${value.stringValue}"`
  }

  if (value.integerValue !== undefined) {
    return String(value.integerValue)
  }

  if (value.doubleValue !== undefined) {
    // INFO: proto3 JSON sends NaN and Infinity as strings (`"NaN"`). For both numbers and strings, `String` gives the
    // same text as the console (`toString`).
    return String(value.doubleValue)
  }

  if (value.booleanValue !== undefined) {
    return String(value.booleanValue)
  }

  if (value.timestampValue !== undefined) {
    return formatListTimestamp(value.timestampValue, locale)
  }

  if (value.geoPointValue !== undefined) {
    // INFO: A coordinate of 0 does not come on the wire (see the header comment of ValueObj in value.ts). The console
    // also treats a missing coordinate as 0.
    const latitude = value.geoPointValue.latitude ?? 0
    const longitude = value.geoPointValue.longitude ?? 0

    return `[${Math.abs(latitude)}° ${latitude >= 0 ? 'N' : 'S'}, ${Math.abs(longitude)}° ${longitude >= 0 ? 'E' : 'W'}]`
  }

  if (value.bytesValue !== undefined) {
    return value.bytesValue
  }

  if (value.referenceValue !== undefined) {
    return value.referenceValue
  }

  if (value.arrayValue !== undefined) {
    const inner = (value.arrayValue.values ?? []).map((item) => formatListValue(item, locale)).join(', ')

    return `[${cut(inner)}]`
  }

  const fields = value.mapValue?.fields

  if (fields && typeof fields === 'object') {
    if (fields.__type__?.stringValue === '__vector__') {
      return `vector<${fields.value?.arrayValue?.values?.length ?? 0}>`
    }

    const inner = Object.keys(fields)
      .sort(compareCodeUnits)
      .map((key) => `${key}: ${formatListValue(fields[key], locale)}`)
      .join(', ')

    return `{${cut(inner)}}`
  }

  return ''
}

/**
 * Character order (by code unit), for map keys and the field names to choose from. It does not change with the
 * language.
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function cut(text: string): string {
  return text.length <= CUT ? text : `${text.slice(0, CUT)}...`
}

/** Created once per language, since this is called for every row of the list. */
const timestampFormats = new Map<string, Intl.DateTimeFormat>()

/**
 * Draws one timestamp as the console does: a long date and time in this browser's time zone, with the zone in the form
 * `UTC+9`. If the wire text cannot be read, that text is returned as is (the same rule as `formatTimestamp` of
 * value.ts).
 */
export function formatListTimestamp(text: string, locale: string): string {
  const millis = formatTimestamp(text, 'unixMillis')

  if (typeof millis !== 'number') {
    return text
  }

  const date = new Date(millis)

  try {
    let format = timestampFormats.get(locale)

    if (!format) {
      format = new Intl.DateTimeFormat(locale || undefined, { dateStyle: 'long', timeStyle: 'long' })
      timestampFormats.set(locale, format)
    }

    return format
      .formatToParts(date)
      .map((part) => (part.type === 'timeZoneName' ? part.value.replace(/^GMT(?=$|[+-])/, 'UTC') : part.value))
      .join('')
  } catch {
    // INFO: The same fallback as the console: if the language tag is odd and `Intl` throws, draw with the browser's
    // default.
    return date.toLocaleString(undefined, { timeZoneName: 'shortOffset' })
  }
}
