import type { PipelineResult } from './pipeline'
import type { ValueObj } from './value'

// Reads **the new run response** (`StreamPipelineRows`) of the Enterprise query editor (2026-12-14).
//
// The console moved editor runs from `documents:executePipeline` to GraphQL on `cloudconsole-pa` (`batchGraphql`,
// operation `StreamPipelineRows`; `isPipelineRowsReq` in interceptor/firestore.interceptor.ts). The old response held
// typed Value JSON for each result. The new one holds **the cells the console table draws**: one result is
// `{name, createTime, updateTime, columnNames, rowCells, metadata}`, and `rowCells` is
// `{field: {type, value, tooltip, metadata}}` wrapped as JSON text. This file rebuilds those cells into **the same
// Value JSON as before**, so that everything that uses the run record (export, query explain, the fields of the editor
// builder, quick queries) keeps working unchanged.
//
// Measured 2026-12-14 (`firexport-test`, Native `enerprise-mode` and MongoDB-compatible `enter-mongo`, Chrome 159,
// Korean console; the fixtures are in test/fixtures/stream-pipeline-rows/):
//
// **The skeleton of the response.** It is a JSON array of elements, and each element has `results: [{data, path}]`. The
// first element is the head (`path: []`, `data: {streamPipelineRows: []}`). After it, `path: ["streamPipelineRows", n]`
// is the n-th chunk, and its `data` has `documents` (an array or null) and `explainStats` (an object or null). Chunks
// are **joined in order of n**: within one element, 1 has arrived before 0 (120 results of `fx_paging`: 1 held only the
// explanation, 0 all the documents). The console table draws **every** chunk (it used to draw only the last one; see
// the header comment of pipeline.ts). A failed run is a 200 too, and comes with
// `{data: null, errors: [{message, …}], path: ["streamPipelineRows"]}`.
//
// **The shape of a cell** (`tooltip` is the type name):
//
//   (string)     "\"text\""                     only **wrapped in quotes, not escaped**: strip one character at each end
//   (int64)      number token                   integers over 2^53 come as their token too: read the original digits
//   (double)     number token (`5.0`, `1.0E20`) NaN, Infinity and -Infinity come as strings. `-0` is `0.0`
//   (boolean)    true / false
//   (null)       no `value` key
//   (timestamp)  "2026-01-02T03:04:05.123456Z"  kept down to the microsecond
//   (reference)  ".../fx_basic/b1"              **no database part**: the same shape even when it points to another
//                                               database or project
//   (geopoint)   "[37.5665° N, 126.978° E]"     the numbers are Java double text (`1.0E-7`)
//   (blob)       {displayValue, base64Data}
//   (map)(array) pretty-printed JSON text       the values inside **have no type**: timestamps, references and
//                                               geopoints become strings in the text forms above
//   (vector)     "vector<3>"                    the value does not come
//
// MongoDB compatibility: (objectId) `ObjectId('…')`, (int32) a number, (decimal128) `12.345`, (regex) `/ab+c/i`,
// (binary) `UUID('…')` or `{displayValue: "Binary.createFromBase64('AAEC', 5)", base64Data, copyValue}`, (BSON
// timestamp) `Timestamp({t: 1727139723, i: 5})`, (minKey) `MinKey()`, (maxKey) `MaxKey()`. Inside maps and arrays these
// too are strings with that text.
//
// **The console does not send every value in full** (the limits were measured again the same day). A string is cut at
// 500 UTF-16 units and comes as `"…first 500 characters..."` (`MAX_STRING_LENGTH_ERROR`; 300 Korean characters come
// intact, so it is not bytes. If the cut falls inside the surrogate pair of an emoji, the remaining half is `?`). A
// blob is cut at 500 bytes. An array or map with more than 2,000 values (counting the values inside; 1,999 come intact)
// comes as `{"__unknown__": "Array is too large to display"}` (`Map is …` for a map; `MAX_PATHS_FOR_EDITING_ERROR`).
// The `metadata` of the result carries `isTruncated: true` for each such value, including values inside maps and arrays
// (`m.s`, `a[0]`. Names are joined with dots without quoting, so a name with a dot, `a.b`, and `b` inside the map `a`
// have the same text, and it cannot be used as a path). Vectors have no mark: at the top level only the type name
// tells, and inside maps and arrays only the text `vector<3>` does (`nestedVectorMarks`). Here the values are **left
// exactly as the console sent them, and counted** (`cutValues` of the run, `cut` of each result). Nothing is made up.
// The original is nowhere in the response. Export reads those documents again to restore the originals
// (pipelineOriginals.ts) and reports how many it could not restore.
//
// So these values are **not** "the response as is" of the past. Top-level cells are rebuilt correctly, type included
// (except cut values, the database of references, and vectors). But timestamps, references, geopoints and BSON types
// inside maps and arrays cannot be told from strings, so they stay strings: **the type is not guessed from the form**.
// `isFromCells` in the run record states this fact (pipeline.ts), and type-preserving JSON is not produced from these
// values.

/** The response contained an error: a failed run (the same meaning as `PIPELINE_FAILED` in pipeline.ts). */
export const PIPELINE_ROWS_FAILED = 'failed' as const

/**
 * **The key of the marker the console puts in place of a map or array it did not send** (see the header comment:
 * `{"__unknown__": "Array is too large to display"}`). A map with only this key is not the user's map; it says "there
 * was a value here". The value is left as is (export writes that marker as is). It has a name so that its inside is
 * **not read as fields** (pipelineFields.ts: the builder does not suggest `a.__unknown__` as a field).
 */
export const UNSENT_VALUE_KEY = '__unknown__'

export type PipelineRowsRead = {
  /** All results, in order of chunk number and within a chunk in response order (the order the console table draws). */
  results: PipelineResult[]
  /** The number of values the console did not send in full (see the header comment). */
  cutValues: number
  /**
   * The `explainStats` of each chunk, in chunk order. Chunks without one are left out. Reading them is up to the
   * receiver (pipeline.ts: read units and query explain).
   */
  explainStats: unknown[]
}

const STREAM_FIELD = 'streamPipelineRows'
const DOCUMENT_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+\/documents\/.+$/s

/**
 * The mark for "no time". Results that are not documents (aggregation, `select`) and MongoDB-compatible results come
 * with this value for both times (measured). It cannot be the time of a Firestore document, so it is read as "none".
 */
const NO_TIME = '1970-01-01T00:00:00Z'

/**
 * An integer literal: the integer part of the JSON number grammar (the same as the constant of the same name in
 * value.ts).
 */
const INTEGER_LITERAL = /^-?(?:0|[1-9][0-9]*)$/

/**
 * One JSON number token: its value and **its original text**. The text is needed to tell `2` from `2.0` (integer and
 * double) and to keep integers over 2^53. The original text comes from the third argument of the reviver
 * (`context.source`, Chrome 114, Firefox 135). In browsers without it, it is null and the value decides.
 */
class NumberToken {
  constructor(
    readonly value: number,
    readonly source: string | null,
  ) {}
}

function parseWithNumberTokens(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' ? new NumberToken(value, context?.source ?? null) : value,
  )
}

/**
 * Raw response text → results. `database` is the database of that run (`projects/{p}/databases/{db}`), used to fill in
 * the missing first part of reference values.
 *
 * null if it cannot be read (the console changed the shape), which is different from 0 results. `PIPELINE_ROWS_FAILED`
 * if the response contains an error. A pure function.
 */
export function readPipelineRows(
  text: string,
  database: string,
): PipelineRowsRead | typeof PIPELINE_ROWS_FAILED | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  const pieces: { index: number; documents: unknown; explainStats: unknown }[] = []
  let isStream = false

  for (const element of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isObject(element)) {
      return null
    }

    if (hasErrors(element)) {
      return PIPELINE_ROWS_FAILED
    }

    const { results } = element

    if (results === undefined) {
      continue
    }

    if (!Array.isArray(results)) {
      return null
    }

    for (const result of results) {
      if (!isObject(result)) {
        return null
      }

      if (hasErrors(result)) {
        return PIPELINE_ROWS_FAILED
      }

      const { path, data } = result

      if (!Array.isArray(path)) {
        continue
      }

      // The head: it only says that this response is that stream.
      if (path.length === 0) {
        if (isObject(data) && STREAM_FIELD in data) {
          isStream = true
        }

        continue
      }

      const index: unknown = path[1]

      if (path[0] !== STREAM_FIELD || typeof index !== 'number' || !isObject(data)) {
        continue
      }

      isStream = true
      pieces.push({ index, documents: data.documents, explainStats: data.explainStats })
    }
  }

  if (!isStream) {
    return null
  }

  // In order of chunk number. Chunks with the same number keep the order they came in (sort is stable).
  pieces.sort((a, b) => a.index - b.index)

  const read: PipelineRowsRead = { results: [], cutValues: 0, explainStats: [] }

  for (const piece of pieces) {
    if (isObject(piece.explainStats)) {
      read.explainStats.push(piece.explainStats)
    }

    // In a chunk without documents, `documents` is null (an empty result, or a chunk that carries only the
    // explanation).
    if (piece.documents === null || piece.documents === undefined) {
      continue
    }

    if (!Array.isArray(piece.documents)) {
      return null
    }

    for (const document of piece.documents) {
      const row = readRow(document, database)

      // INFO: a row that cannot be read is not skipped; the whole response counts as unreadable. Skipping it would
      // silently put the row count of the file out of step with the console table.
      if (row === null) {
        return null
      }

      read.results.push(row.result)
      read.cutValues += row.cutValues
    }
  }

  return read
}

function readRow(document: unknown, database: string): { result: PipelineResult; cutValues: number } | null {
  if (!isObject(document) || typeof document.rowCells !== 'string') {
    return null
  }

  let cells: unknown

  try {
    cells = parseWithNumberTokens(document.rowCells)
  } catch {
    return null
  }

  if (!isObject(cells)) {
    return null
  }

  const { name, metadata } = document
  let cutValues = Array.isArray(metadata)
    ? metadata.filter((item) => isObject(item) && item.isTruncated === true).length
    : 0
  const fields: [string, ValueObj][] = []

  for (const [key, cell] of Object.entries(cells)) {
    const value = cellValue(cell, database)

    // For a top-level vector the type name tells; for a vector inside a map or array only the text (`vector<3>`) comes,
    // without a mark in `metadata`.
    cutValues += isObject(cell) && cell.tooltip === '(vector)' ? 1 : nestedVectorMarks(value, false)
    fields.push([key, value])
  }

  const times = { createTime: rowTime(document.createTime), updateTime: rowTime(document.updateTime) }

  return {
    result: {
      name: typeof name === 'string' && DOCUMENT_NAME_PATTERN.test(name) ? name : null,
      // With `fromEntries`, a field called `__proto__` becomes a key of its own name too.
      fields: Object.fromEntries(fields),
      ...(times.createTime === null && times.updateTime === null ? {} : { times }),
      // Only results with cut values carry their number. Export fetches the originals of just those documents
      // (pipelineOriginals.ts).
      ...(cutValues > 0 ? { cut: cutValues } : {}),
    },
    cutValues,
  }
}

/**
 * The text the console sends in place of a vector. It holds only the number of dimensions (the value does not come).
 */
const VECTOR_MARK = /^vector<\d+>$/

/**
 * The number of vectors **inside** maps and arrays. The console sends only the text `vector<3>` there and does not mark
 * it in `metadata` (measured 2026-12-14), so they are counted by the form of the text. A string in which the user
 * stored that same text cannot be told apart, so it is counted too; reading the original document settles it (`cleared`
 * in pipelineOriginals.ts). Top-level strings are not counted (for a top-level vector the type name `(vector)` tells).
 */
function nestedVectorMarks(value: ValueObj, isNested: boolean): number {
  if (value.arrayValue !== undefined) {
    return (value.arrayValue.values ?? []).reduce((sum, item) => sum + nestedVectorMarks(item, true), 0)
  }

  if (value.mapValue !== undefined) {
    return Object.values(value.mapValue.fields ?? {}).reduce((sum, item) => sum + nestedVectorMarks(item, true), 0)
  }

  return isNested && typeof value.stringValue === 'string' && VECTOR_MARK.test(value.stringValue) ? 1 : 0
}

function rowTime(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value !== NO_TIME ? value : null
}

/**
 * One cell → Value JSON. `tooltip` decides the type. If the value does not have the shape of that type (the console
 * changed the shape, or the type is unknown), it is kept according to its JSON form (`plainValue`); nothing is thrown.
 * Numbers in `value` are `NumberToken` (`parseWithNumberTokens`).
 */
function cellValue(cell: unknown, database: string): ValueObj {
  if (!isObject(cell)) {
    return plainValue(cell)
  }

  const { value, tooltip } = cell

  switch (tooltip) {
    case '(string)': {
      return typeof value === 'string' ? { stringValue: unquote(value) } : plainValue(value)
    }

    case '(int64)': {
      return value instanceof NumberToken ? numberValue(value) : plainValue(value)
    }

    case '(int32)': {
      const number = value instanceof NumberToken ? numberValue(value) : null

      return number?.integerValue === undefined ? plainValue(value) : reserved('__int__', number)
    }

    case '(double)': {
      if (value instanceof NumberToken) {
        return { doubleValue: value.value }
      }

      // NaN, Infinity and -Infinity come as strings. That is the same shape as the proto3 JSON of the wire, so they are
      // left as is (mongo.ts knows those strings).
      return typeof value === 'string' ? { doubleValue: value as unknown as number } : plainValue(value)
    }

    case '(boolean)': {
      return typeof value === 'boolean' ? { booleanValue: value } : plainValue(value)
    }

    case '(null)': {
      return { nullValue: null }
    }

    case '(timestamp)': {
      return typeof value === 'string' ? { timestampValue: value } : plainValue(value)
    }

    case '(reference)': {
      return typeof value === 'string' ? referenceValue(value, database) : plainValue(value)
    }

    case '(geopoint)': {
      return (typeof value === 'string' ? geoPointValue(value) : null) ?? plainValue(value)
    }

    case '(blob)': {
      return downloadValue(value) ?? plainValue(value)
    }

    case '(map)':
    case '(array)': {
      return typeof value === 'string' ? jsonValue(value) : plainValue(value)
    }

    case '(objectId)': {
      const hex = typeof value === 'string' ? /^ObjectId\('([0-9a-fA-F]{24})'\)$/.exec(value)?.[1] : undefined

      return hex === undefined ? plainValue(value) : reserved('__oid__', { stringValue: hex })
    }

    case '(decimal128)': {
      return typeof value === 'string' ? reserved('__decimal128__', { stringValue: value }) : plainValue(value)
    }

    case '(regex)': {
      const end = typeof value === 'string' && value.startsWith('/') ? value.lastIndexOf('/') : 0

      if (typeof value !== 'string' || end <= 0) {
        return plainValue(value)
      }

      return reserved('__regex__', {
        mapValue: {
          fields: { pattern: { stringValue: value.slice(1, end) }, options: { stringValue: value.slice(end + 1) } },
        },
      })
    }

    case '(binary)': {
      return binaryValue(value) ?? plainValue(value)
    }

    case '(BSON timestamp)': {
      const matched = typeof value === 'string' ? /^Timestamp\(\{t: (\d+), i: (\d+)\}\)$/.exec(value) : null

      if (!matched?.[1] || !matched[2]) {
        return plainValue(value)
      }

      return reserved('__request_timestamp__', {
        mapValue: { fields: { seconds: { integerValue: matched[1] }, increment: { integerValue: matched[2] } } },
      })
    }

    case '(minKey)': {
      return reserved('__min__', { nullValue: null })
    }

    case '(maxKey)': {
      return reserved('__max__', { nullValue: null })
    }

    default: {
      // An unknown type name (the vector `vector<3>` ends up here too). A cell printed as JSON (`subtype: "JSON"`) is
      // unpacked; anything else is kept in the shape of its value.
      return cell.subtype === 'JSON' && typeof value === 'string' ? jsonValue(value) : plainValue(value)
    }
  }
}

/**
 * The "map with a single reserved key" of MongoDB compatibility (see the header comment of mongo.ts): how the old
 * response carried types that exist only in BSON.
 */
function reserved(key: string, inner: ValueObj): ValueObj {
  return { mapValue: { fields: { [key]: inner } } }
}

/**
 * Strips the quotes around a text. The console does not escape; it only puts `"` at both ends (a truncated text has
 * `...` before the closing quote).
 */
function unquote(text: string): string {
  return text.length >= 2 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text
}

/**
 * One number token. If its text is an integer literal it is an integer (with exactly that text), otherwise a double.
 */
function numberValue(token: NumberToken): ValueObj {
  const source = token.source ?? (Number.isInteger(token.value) ? String(token.value) : null)

  return source !== null && INTEGER_LITERAL.test(source) ? { integerValue: source } : { doubleValue: token.value }
}

/**
 * `.../collection/document` → reference name. The console shortens the database part to `...`, so it is **filled in
 * with the database of this run.** References to another database or project come in the same shape and cannot be told
 * apart (measured), so those go out with the wrong database. If the text does not have this shape, it stays a string.
 */
function referenceValue(text: string, database: string): ValueObj {
  if (text.startsWith('.../') && text.length > 4) {
    return { referenceValue: `${database}/documents/${text.slice(4)}` }
  }

  return DOCUMENT_NAME_PATTERN.test(text) ? { referenceValue: text } : { stringValue: text }
}

/**
 * `[37.5665° N, 126.978° E]` → geopoint. South latitudes and west longitudes are negative. null if the text does not
 * have this shape.
 */
function geoPointValue(text: string): ValueObj | null {
  const matched = /^\[(\S+)° ([NS]), (\S+)° ([EW])\]$/.exec(text)

  if (!matched) {
    return null
  }

  const latitude = Number(matched[1])
  const longitude = Number(matched[3])

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null
  }

  return {
    geoPointValue: {
      latitude: matched[2] === 'S' ? -latitude : latitude,
      longitude: matched[4] === 'W' ? -longitude : longitude,
    },
  }
}

/**
 * The value of a blob cell, `{displayValue, base64Data}`. Only when the keys are **exactly those two** and both are
 * strings. Otherwise null.
 */
function downloadValue(value: unknown): ValueObj | null {
  if (!isObject(value) || Object.keys(value).length !== 2) {
    return null
  }

  return typeof value.displayValue === 'string' && typeof value.base64Data === 'string'
    ? { bytesValue: value.base64Data }
    : null
}

/**
 * A Binary of MongoDB compatibility (with a subtype other than 00). In `__binary__` of the old response, the first byte
 * was the subtype and the rest was the data (mongo.ts). A UUID comes as `UUID('3b241101-…')` (subtype 04), and the
 * others as `{displayValue: "Binary.createFromBase64('AAEC', 5)", base64Data, …}`.
 */
function binaryValue(value: unknown): ValueObj | null {
  if (typeof value === 'string') {
    const hex = /^UUID\('([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'\)$/
      .exec(value)?.[1]
      ?.replace(/-/g, '')

    if (hex === undefined) {
      return null
    }

    const bytes = [0x04]

    for (let i = 0; i < hex.length; i += 2) {
      bytes.push(Number.parseInt(hex.slice(i, i + 2), 16))
    }

    return reserved('__binary__', { bytesValue: btoa(String.fromCharCode(...bytes)) })
  }

  if (!isObject(value) || typeof value.displayValue !== 'string' || typeof value.base64Data !== 'string') {
    return null
  }

  const subType = /^Binary\.createFromBase64\('.*', (\d+)\)$/s.exec(value.displayValue)?.[1]

  if (subType === undefined || Number(subType) > 0xff) {
    return null
  }

  // In the old response too, subtype 00 was a plain `bytesValue` (see the header comment of mongo.ts). In the
  // measurements that value comes as a (blob) cell; if it does get here, it is given the same shape.
  if (Number(subType) === 0) {
    return { bytesValue: value.base64Data }
  }

  try {
    return reserved('__binary__', {
      bytesValue: btoa(String.fromCharCode(Number(subType)) + atob(value.base64Data)),
    })
  } catch {
    return null
  }
}

/** The JSON text of a map or array cell → Value JSON. If it cannot be read, it stays a string with that text. */
function jsonValue(text: string): ValueObj {
  try {
    return plainValue(parseWithNumberTokens(text))
  } catch {
    return { stringValue: text }
  }
}

/**
 * A value without a type name (inside a map or array) → Value JSON. It is told apart **only by its JSON form**: a
 * string is a string (even if it has the text form of a timestamp, reference, geopoint or ObjectId, nothing is guessed;
 * see the header comment). There is one exception: an object whose keys are exactly `displayValue` and `base64Data` is
 * a blob (that is how the console prints a blob inside a map; measured).
 */
function plainValue(value: unknown): ValueObj {
  if (value === null || value === undefined) {
    return { nullValue: null }
  }

  if (typeof value === 'string') {
    return { stringValue: value }
  }

  if (typeof value === 'boolean') {
    return { booleanValue: value }
  }

  if (value instanceof NumberToken) {
    return numberValue(value)
  }

  if (typeof value === 'number') {
    return numberValue(new NumberToken(value, null))
  }

  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(plainValue) } }
  }

  if (isObject(value)) {
    return (
      downloadValue(value) ?? {
        mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainValue(item)])) },
      }
    )
  }

  return { stringValue: String(value) }
}

function hasErrors(value: { [key: string]: unknown }): boolean {
  const { error, errors } = value

  return (error !== undefined && error !== null) || (Array.isArray(errors) && errors.length > 0)
}

function isObject(value: unknown): value is { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
