import { isDocumentIdSegment } from './target'
import { isRawNumber, parseJsonExact } from '../value'
import { isPlainObject } from '../../import/parse'

// Turns one value of the file into a Value JSON of the Firestore REST API (`{ stringValue }`, `{ timestampValue }` and
// so on) (2026-10-12). This is the encoder that the base in the background (google/firestore.ts) **deliberately leaves
// out**: as its header comment says, whether `1` is an integer or a double is for this feature to decide.
//
// **Why the user picks per field (by design: a guess per field, corrected in the preview).** Our export files lose
// types: a timestamp is ISO text (advanced) or the text the console drew (basic), a reference is the text of a path, a
// geopoint is a `{ latitude, longitude }` map, and in a CSV everything is text. Converting by guessing from the shape
// would silently change real strings (the same reason as in the header comment of `valueObjToCached` in
// firestore/value.ts). So a type is suggested **only when every value of the field has the same shape**
// (`inferFieldType`), and the user changes it with that suggestion on the screen. Only top-level fields are converted.
// Values inside maps and arrays keep their JSON types (`auto`).

export type FieldType =
  | 'auto'
  | 'string'
  | 'integer'
  | 'double'
  | 'boolean'
  | 'timestamp'
  | 'reference'
  | 'geopoint'
  | 'bytes'
  | 'skip'

/** The order of the dropdown. */
export const FIELD_TYPES: FieldType[] = [
  'auto',
  'string',
  'integer',
  'double',
  'boolean',
  'timestamp',
  'reference',
  'geopoint',
  'bytes',
  'skip',
]

/** One Value JSON of the Firestore REST API. */
export type RestValue = { [kind: string]: unknown }

/**
 * Why a value could not be converted. `nested_array` is an array directly inside an array, which Firestore does not
 * accept.
 */
export type ConvertFailure = { failure: 'invalid' | 'nested_array' }

export function isConvertFailure(value: RestValue | ConvertFailure): value is ConvertFailure {
  return Object.hasOwn(value, 'failure')
}

/** The database that references are made for. */
export type ReferenceDatabase = { projectId: string; databaseId: string }

/**
 * The columns our export adds to a row that are **not fields of the document** (`'Document ID'`,
 * `DOCUMENT_PATH_COLUMN`, `CREATE_TIME_COLUMN` and `UPDATE_TIME_COLUMN` in firestore/util.ts). The screen starts them
 * as "Don’t import". The user can change that, because a real field may have the same name. **If the names change
 * there, change them here too.** That file is a large module that reads the console DOM, so the text is copied instead
 * of imported.
 */
export const EXPORT_DOCUMENT_ID_COLUMN = 'Document ID'
export const EXPORT_METADATA_COLUMNS: readonly string[] = [
  EXPORT_DOCUMENT_ID_COLUMN,
  'Document Path',
  'Create Time',
  'Update Time',
]

/** Whether Firestore accepts this field name. It does not accept an empty string, `__…__`, or more than 1,500 bytes. */
export function isFieldName(name: string): boolean {
  return name !== '' && !/^__.*__$/s.test(name) && new TextEncoder().encode(name).length <= 1500
}

/** A JSON number literal (no leading `+`, no leading zeros). Decides whether a CSV cell is read as a number. */
const NUMBER_TEXT = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$/

/**
 * RFC 3339: the shape Firestore uses (`2026-08-24T04:16:09.123456Z`) and the shape with a time zone (`…+09:00`). The
 * `iso` format (the default) of our export is the former. Fractional seconds go up to 9 digits (Firestore's
 * nanoseconds).
 */
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/

/**
 * The `spreadsheet` format of our export (`2026-08-24 13:16:09` in this browser's time zone, utils/exportOptions.ts).
 * Up to 3 digits of fractional seconds are accepted.
 */
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?$/

/** The range of a Firestore timestamp (0001-01-01T00:00:00Z to 9999-12-31T23:59:59.999Z, in ms). */
const MIN_TIMESTAMP_MS = -62135596800000
const MAX_TIMESTAMP_MS = 253402300799999

const INT64_MIN = -(2n ** 63n)
const INT64_MAX = 2n ** 63n - 1n

/**
 * One CSV cell read the way JSON would be. Used by `auto` and by the guess. It walks the cell rules of our CSV
 * (cellText in firestore/csv.ts) backwards: `null` → null, `true` and `false` → boolean, a number literal → number (an
 * integer above 2^53 stays as text, see `parseJsonExact`), text that starts with `{` or `[` and parses as JSON → map or
 * array, and the rest → text. `007`, `1,5` and `+1` are not number literals but text.
 */
export function looseCsvValue(text: string): unknown {
  if (text === 'null') {
    return null
  }

  if (text === 'true' || text === 'false') {
    return text === 'true'
  }

  if (NUMBER_TEXT.test(text)) {
    return parseJsonExact(text)
  }

  if (text[0] === '{' || text[0] === '[') {
    try {
      return parseJsonExact(text)
    } catch {
      return text
    }
  }

  return text
}

/**
 * The suggestion for one field. It looks at every value (the value for JSON, the cell text for CSV; empty cells are
 * already left out). null does not count (it is written as null under any type).
 *
 * - All booleans → `boolean`. All numbers → `double` if at least one is not an integer, otherwise `integer` (our JSON
 *   writes `1.0` as `1`; a `1.5` in the same field says that the field is a double).
 * - All text → `timestamp` if all look like times, `reference` if all are document names, otherwise `string`.
 * - All `{ latitude, longitude }` → `geopoint`.
 * - Mixed: JSON gives `auto` (each value keeps its own type), and CSV gives `string` if there is any text (so a postal
 *   code column that mixes `02134` and `12345` is not turned into numbers).
 * - No values → `auto`.
 */
export function inferFieldType(values: Iterable<unknown>, source: 'json' | 'csv'): FieldType {
  let count = 0
  let booleans = 0
  let numbers = 0
  let fractions = 0
  let strings = 0
  let times = 0
  let names = 0
  let points = 0

  for (const raw of values) {
    const value = source === 'csv' && typeof raw === 'string' ? looseCsvValue(raw) : raw

    if (value === null || value === undefined) {
      continue
    }

    count += 1

    if (typeof value === 'boolean') {
      booleans += 1
    } else if (typeof value === 'number' || isRawNumber(value)) {
      numbers += 1

      if (typeof value === 'number' && !Number.isInteger(value)) {
        fractions += 1
      }
    } else if (typeof value === 'string') {
      strings += 1

      if (timestampText(value) !== null && !/^-?\d+$/.test(value)) {
        times += 1
      }

      if (documentPathAfterName(value)) {
        names += 1
      }
    } else if (geoPointOf(value) !== null) {
      points += 1
    }
  }

  if (count === 0) {
    return 'auto'
  }

  if (booleans === count) {
    return 'boolean'
  }

  if (numbers === count) {
    return fractions > 0 ? 'double' : 'integer'
  }

  if (strings === count) {
    return times === count ? 'timestamp' : names === count ? 'reference' : 'string'
  }

  if (points === count) {
    return 'geopoint'
  }

  return source === 'csv' && strings > 0 ? 'string' : 'auto'
}

/**
 * One value as a Value JSON of the chosen type. `raw` is the value for JSON, and the non-empty cell text for CSV. null
 * (a `null` cell in CSV) is null under any type: our CSV writes null as `null` (which cannot be told apart from a real
 * string with that text).
 */
export function convertValue(
  raw: unknown,
  type: Exclude<FieldType, 'skip'>,
  source: 'json' | 'csv',
  database: ReferenceDatabase,
): RestValue | ConvertFailure {
  if (raw === null || (source === 'csv' && raw === 'null')) {
    return { nullValue: null }
  }

  if (source === 'csv' && type === 'string') {
    return typeof raw === 'string' ? { stringValue: raw } : INVALID
  }

  const value = source === 'csv' && typeof raw === 'string' ? looseCsvValue(raw) : raw

  switch (type) {
    case 'auto':
      return autoValue(value, false)
    case 'string':
      return stringOf(value)
    case 'integer':
      return integerOf(value)
    case 'double':
      return doubleOf(value)
    case 'boolean':
      return booleanOf(value)
    case 'timestamp': {
      const text = timestampOf(value)
      return text === null ? INVALID : { timestampValue: text }
    }
    case 'reference': {
      const path = typeof value === 'string' ? referencePath(value) : null
      return path === null
        ? INVALID
        : { referenceValue: `projects/${database.projectId}/databases/${database.databaseId}/documents/${path}` }
    }
    case 'geopoint': {
      const point = geoPointOf(value)
      return point === null ? INVALID : { geoPointValue: point }
    }
    case 'bytes':
      return typeof value === 'string' && isBase64(value) ? { bytesValue: value } : INVALID
  }
}

const INVALID: ConvertFailure = { failure: 'invalid' }
const NESTED_ARRAY: ConvertFailure = { failure: 'nested_array' }

/**
 * The JSON type as is. A number is an integer if it is a safe integer, otherwise a double (the text of an integer above
 * 2^53 is an integer if it is within int64). Maps are walked key by key and arrays element by element. An array
 * directly inside an array fails, because Firestore does not accept it (with a map in between it is fine).
 */
function autoValue(value: unknown, isInArray: boolean): RestValue | ConvertFailure {
  if (value === null) {
    return { nullValue: null }
  }

  if (typeof value === 'boolean') {
    return { booleanValue: value }
  }

  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? { integerValue: String(value) } : doubleValue(value)
  }

  if (isRawNumber(value)) {
    const integer = int64Of(value.rawJSON)
    return integer === null ? doubleValue(Number(value.rawJSON)) : { integerValue: integer }
  }

  if (typeof value === 'string') {
    return { stringValue: value }
  }

  if (Array.isArray(value)) {
    if (isInArray) {
      return NESTED_ARRAY
    }

    const values: RestValue[] = []

    for (const item of value) {
      const converted = autoValue(item, true)

      if (isConvertFailure(converted)) {
        return converted
      }

      values.push(converted)
    }

    return { arrayValue: { values } }
  }

  if (isPlainObject(value)) {
    // INFO: Field names are user data, so they are written to an object without a prototype: even `__proto__` becomes a
    // field and not the prototype.
    const fields: { [name: string]: RestValue } = Object.create(null)

    for (const [name, item] of Object.entries(value)) {
      const converted = autoValue(item, false)

      if (isConvertFailure(converted)) {
        return converted
      }

      fields[name] = converted
    }

    return { mapValue: { fields } }
  }

  return INVALID
}

function stringOf(value: unknown): RestValue | ConvertFailure {
  if (typeof value === 'string') {
    return { stringValue: value }
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return { stringValue: String(value) }
  }

  if (isRawNumber(value)) {
    return { stringValue: value.rawJSON }
  }

  // INFO: Maps and arrays become JSON text, the same shape our CSV writes into one cell.
  return typeof value === 'object' && value !== null ? { stringValue: JSON.stringify(value) } : INVALID
}

function integerOf(value: unknown): RestValue | ConvertFailure {
  let text: string | null = null

  if (typeof value === 'number') {
    text = Number.isInteger(value) ? BigInt(value).toString() : null
  } else if (isRawNumber(value)) {
    text = value.rawJSON
  } else if (typeof value === 'string' && /^[-+]?\d+$/.test(value.trim())) {
    text = value.trim()
  }

  const integer = text === null ? null : int64Of(text)

  return integer === null ? INVALID : { integerValue: integer }
}

/** Normalizes integer text within int64 (`+7` and `007` → `7`). null when out of range. */
function int64Of(text: string): string | null {
  let value: bigint

  try {
    value = BigInt(text)
  } catch {
    return null
  }

  return value < INT64_MIN || value > INT64_MAX ? null : value.toString()
}

function doubleOf(value: unknown): RestValue | ConvertFailure {
  if (typeof value === 'number') {
    return doubleValue(value)
  }

  if (isRawNumber(value)) {
    return doubleValue(Number(value.rawJSON))
  }

  if (typeof value === 'string') {
    const text = value.trim()

    if (text === 'NaN' || text === 'Infinity' || text === '-Infinity') {
      return { doubleValue: text }
    }

    if (NUMBER_TEXT.test(text) || /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) {
      return doubleValue(Number(text))
    }
  }

  return INVALID
}

/**
 * A double. A value that is not finite is the text of proto3 JSON (`NaN`, `Infinity`, `-Infinity`), because JSON cannot
 * carry it as a number.
 */
function doubleValue(value: number): RestValue {
  return Number.isFinite(value) ? { doubleValue: value } : { doubleValue: String(value) }
}

function booleanOf(value: unknown): RestValue | ConvertFailure {
  if (typeof value === 'boolean') {
    return { booleanValue: value }
  }

  if (typeof value === 'string' && /^(?:true|false)$/i.test(value.trim())) {
    return { booleanValue: value.trim().toLowerCase() === 'true' }
  }

  return INVALID
}

/**
 * The RFC 3339 UTC text (`…Z`) of a value read as a timestamp. It accepts the three timestamp formats of our export
 * (utils/exportOptions.ts):
 * - `iso`: RFC 3339. With a time zone it is moved to UTC. Fractional seconds keep the digits they came with (down to
 *   nanoseconds).
 * - `spreadsheet`: `2026-08-24 13:16:09` in this browser's time zone.
 * - `unixMillis`: milliseconds (a number, or integer text in a CSV).
 *
 * null when it is outside the range (years 0001 to 9999) or the date does not exist (month 13, February 30).
 */
export function timestampOf(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? millisText(Math.trunc(value)) : null
  }

  if (typeof value === 'string') {
    return timestampText(value.trim())
  }

  return null
}

function timestampText(text: string): string | null {
  if (/^-?\d+$/.test(text)) {
    const millis = Number(text)
    return Number.isSafeInteger(millis) ? millisText(millis) : null
  }

  const iso = RFC3339.exec(text)

  if (iso) {
    const [, year, month, day, hour, minute, second, fraction = '', sign, offsetHour, offsetMinute] = iso

    if (Number(offsetHour ?? 0) > 23 || Number(offsetMinute ?? 0) > 59) {
      return null
    }

    const date = new Date(0)
    // INFO: `Date.UTC` reads years 0 to 99 as years of the 1900s; setUTCFullYear does not (the same as formatTimestamp
    // in value.ts).
    date.setUTCFullYear(Number(year), Number(month) - 1, Number(day))
    date.setUTCHours(Number(hour), Number(minute), Number(second), 0)

    if (!sameFields(date, year, month, day, hour, minute, second, 'utc')) {
      return null
    }

    const offset = sign === undefined ? 0 : (sign === '-' ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute))
    const millis = date.getTime() - offset * 60_000
    const whole = millisText(millis)

    // INFO: A time zone is in whole minutes, so the fractional seconds stay the same. `.000Z` is replaced with the
    // digits that came in.
    return whole === null ? null : `${whole.slice(0, -5)}${fraction}Z`
  }

  const local = LOCAL_TIME.exec(text)

  if (local) {
    const [, year, month, day, hour, minute, second, fraction = ''] = local
    const date = new Date(0)
    date.setFullYear(Number(year), Number(month) - 1, Number(day))
    date.setHours(Number(hour), Number(minute), Number(second), Number(fraction.slice(1).padEnd(3, '0')))

    // INFO: Date moves a time skipped by daylight saving time (one that does not exist) by an hour. If the result
    // differs from the fields that were read, it is not accepted.
    return sameFields(date, year, month, day, hour, minute, second, 'local') ? millisText(date.getTime()) : null
  }

  return null
}

/**
 * Whether the fields that were read (the groups of the regular expression, always present because the shape matched)
 * equal the fields that Date produced. A field that overflows (month 13, hour 25) is carried by Date into the next one,
 * so the result differs.
 */
function sameFields(
  date: Date,
  year: string | undefined,
  month: string | undefined,
  day: string | undefined,
  hour: string | undefined,
  minute: string | undefined,
  second: string | undefined,
  zone: 'utc' | 'local',
): boolean {
  const fields =
    zone === 'utc'
      ? [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes()]
      : [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()]
  const seconds = zone === 'utc' ? date.getUTCSeconds() : date.getSeconds()

  return (
    !Number.isNaN(date.getTime()) &&
    fields.join(',') === [year, month, day, hour, minute].map(Number).join(',') &&
    seconds === Number(second)
  )
}

/** Milliseconds as `…T…Z` (3 fractional digits). null when out of range. */
function millisText(millis: number): string | null {
  return millis < MIN_TIMESTAMP_MS || millis > MAX_TIMESTAMP_MS ? null : new Date(millis).toISOString()
}

/**
 * The part after `documents/` in a document name (`projects/{p}/databases/{d}/documents/…`, the reference `name` format
 * of our export, utils/exportOptions.ts). null when the text does not have that shape. The part can be an empty string
 * (`…/documents/`), and the caller decides whether an empty string counts as a name. preview.ts uses it too.
 *
 * It is not written as a regular expression: a `/` inside a character class (the "not a slash" characters of the
 * project and database segments) broke the smoke test of the onboarding demo (fixed on 2026-10-13, when the import went
 * into the demo; the demo was removed on 2026-11-23). The meaning is the same as that regular expression: the first
 * five segments are `projects`, something non-empty, `databases`, something non-empty and `documents`, and the rest is
 * all the text after the fifth `/` (line breaks included). test/import.regexFree.test.ts compares it with the old
 * regular expression.
 */
export function documentPathAfterName(text: string): string | null {
  const parts = text.split('/')

  if (
    parts.length < 6 ||
    parts[0] !== 'projects' ||
    parts[1] === '' ||
    parts[2] !== 'databases' ||
    parts[3] === '' ||
    parts[4] !== 'documents'
  ) {
    return null
  }

  return parts.slice(5).join('/')
}

/**
 * The document path of a reference. It accepts a document name (`projects/p/databases/d/documents/users/u1`, the `name`
 * format of our export) or a path (`users/u1` or `/users/u1`, the `path` format). **Whichever project the name belongs
 * to, only the path is used**, so that it points to the database chosen on the screen (taking a file from another
 * project and moving it over is a common use). The path must have an even number of segments (a document).
 */
function referencePath(text: string): string | null {
  const path = (documentPathAfterName(text) || text).replace(/^\/+/, '')
  const segments = path.split('/')

  return segments.length % 2 === 0 && segments.every(isDocumentIdSegment) ? path : null
}

/**
 * A map that has only `{ latitude, longitude }`, both of them numbers within range (the shape in which our advanced
 * export writes a geopoint).
 */
function geoPointOf(value: unknown): { latitude: number; longitude: number } | null {
  if (!isPlainObject(value)) {
    return null
  }

  const keys = Object.keys(value)
  const { latitude, longitude } = value

  if (
    keys.length !== 2 ||
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !(latitude >= -90 && latitude <= 90) ||
    !(longitude >= -180 && longitude <= 180)
  ) {
    return null
  }

  return { latitude, longitude }
}

/** base64: both standard and URL-safe, with or without the trailing `=` (proto3 JSON accepts both). */
function isBase64(text: string): boolean {
  const body = text.replace(/={1,2}$/, '')

  return (isBase64Body(body, '+', '/') || isBase64Body(body, '_', '-')) && body.length % 4 !== 1
}

/**
 * Whether the text has only alphanumerics and the two given characters (`+` and `/`, or `_` and `-`). An empty string
 * is also true. It is not written as a regular expression (`[A-Za-z0-9+/]`): a `/` inside a character class broke the
 * smoke test of the onboarding demo (fixed on 2026-10-13, when this module went into the demo, which was removed on
 * 2026-11-23; the same reason as `isBase64Alphabet` in utils/consoleQuery.ts). It iterates over code points and not
 * UTF-16 units. Any character that is not alphanumeric gives false either way, so the meaning is the same.
 */
function isBase64Body(body: string, first: string, second: string): boolean {
  for (const char of body) {
    const isAlphanumeric = (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')

    if (!isAlphanumeric && char !== first && char !== second) {
      return false
    }
  }

  return true
}
