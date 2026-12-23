import { isRawNumber, parseJsonExact } from '../firestore/value'

// One import file to rows (2026-10-12). **The first criterion is to accept exactly the shapes our own export
// produces**: a JSON array (`jsonLayout: 'array'`), a JSON object keyed by document ID (`'map'`), JSON Lines
// (`'lines'`), and CSV (comma or semicolon, every cell in double quotes, BOM). YAML (`'yaml'`) is not accepted: reading
// it would take one more parser (our export writes it without a library, yamlEntityText in firestore/util.ts).
//
// The values are not Firestore values yet. JSON gives the JS values as read (integers beyond 2^53 are preserved as text
// by `parseJsonExact`), CSV gives the text of the cell. The user picks for each field which type to write (fields.ts).

export type ImportFormat = 'json' | 'json-map' | 'jsonl' | 'csv'

/**
 * One row. `key` is the key of the JSON object (`json-map`) and null in the other formats. `fields` maps field name →
 * value. It is a `Map` rather than an object because field names are user data (`__proto__` or `constructor` can come
 * in without touching anything). **Empty CSV cells are left out**: our CSV writes a field that the document does not
 * have as an empty cell (firestore/csv.ts).
 */
export type ImportRow = { key: string | null; fields: Map<string, unknown> }

export type ParsedFile = {
  format: ImportFormat
  /** JS values for JSON, text for CSV. fields.ts tells the two apart. */
  source: 'json' | 'csv'
  rows: ImportRow[]
  /** The field names of all rows, in order of first appearance. */
  columns: string[]
}

/**
 * Why the file could not be read. The UI turns it into text in each language (`at` is a row, line or column counted
 * from 1).
 */
export type ImportParseProblem =
  | { code: 'empty' }
  | { code: 'too_large' }
  | { code: 'json' }
  | { code: 'json_shape' }
  | { code: 'json_row'; at: number }
  | { code: 'jsonl_line'; at: number }
  | { code: 'csv_unterminated' }
  | { code: 'csv_header_empty'; at: number }
  | { code: 'csv_header_duplicate'; column: string }
  | { code: 'csv_row_width'; at: number }

export class ImportParseError extends Error {
  readonly problem: ImportParseProblem

  constructor(problem: ImportParseProblem) {
    super(problem.code)
    this.name = 'ImportParseError'
    this.problem = problem
  }
}

/**
 * The size of file that can be read. One character takes two bytes in the tab's memory, and JSON holds the values on
 * top of that, so a 100MB file uses close to 1GB in one tab. Above the limit the user is told to split the import. This
 * is an estimate, not a measurement.
 */
export const MAX_IMPORT_FILE_BYTES = 100 * 1024 * 1024

/** Parsing rules that differ by surface. */
export type ImportParseOptions = {
  /**
   * If the JSON object has **only this key and its value is an array**, that array is read as the rows (`'users'` for
   * the Authentication import: the JSON of firebase-tools `auth:export`, and a handmade `{ "users": [ … ] }`). Without
   * it, such an object is read as one keyed by document ID and reported as having the wrong shape.
   */
  arrayKey?: string
}

/**
 * The text of a file to rows. The extension decides the format first (`.csv`, `.tsv` → CSV; `.jsonl`, `.ndjson` → JSON
 * Lines); otherwise the content does: if the first character is `[` it is a JSON array, if it is `{` a single JSON
 * object is tried first and then JSON Lines, and anything else is CSV.
 */
export function parseImportFile(text: string, fileName = '', options: ImportParseOptions = {}): ParsedFile {
  // INFO: our CSV starts with a BOM (exportToCsv in firestore/util.ts, because of Windows Excel). JSON has none, but
  // another tool may add one.
  const body = text.startsWith('﻿') ? text.slice(1) : text
  const first = body.trimStart()[0]

  if (first === undefined) {
    throw new ImportParseError({ code: 'empty' })
  }

  const extension = /\.([A-Za-z0-9]+)$/.exec(fileName)?.[1]?.toLowerCase()

  if (extension === 'csv' || extension === 'tsv') {
    return parseCsv(body)
  }

  if (extension === 'jsonl' || extension === 'ndjson') {
    return parseJsonLines(body)
  }

  if (first === '[') {
    return fromJsonValue(parseJsonOrThrow(body))
  }

  if (first === '{') {
    let value: unknown

    try {
      value = parseJsonExact(body)
    } catch {
      // INFO: if it does not read as a single object, it is one object per line. If it is not that either, say that the
      // JSON is wrong. JSON Lines broken on the second line points at that line.
      return parseJsonLines(body)
    }

    return fromJsonValue(unwrapArray(value, options.arrayKey), body)
  }

  if (extension === 'json') {
    throw new ImportParseError({ code: 'json' })
  }

  return parseCsv(body)
}

function parseJsonOrThrow(text: string): unknown {
  try {
    return parseJsonExact(text)
  } catch {
    throw new ImportParseError({ code: 'json' })
  }
}

/** For an object with nothing but `{ [arrayKey]: [ … ] }`, that array; otherwise the value as received. */
function unwrapArray(value: unknown, arrayKey: string | undefined): unknown {
  if (arrayKey === undefined || !isPlainObject(value)) {
    return value
  }

  const keys = Object.keys(value)

  return keys.length === 1 && keys[0] === arrayKey && Array.isArray(value[arrayKey]) ? value[arrayKey] : value
}

/**
 * For an array, one row per element; for an object, one row per value (the key is the document ID). An object whose
 * values are not all objects is not treated as a single document: it is reported as having the wrong shape. `text` is
 * the text the object was read from. The rows follow the key order of that text (`topLevelKeys`).
 */
function fromJsonValue(value: unknown, text?: string): ParsedFile {
  const columns = createColumns()
  const rows: ImportRow[] = []

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (!isPlainObject(item)) {
        throw new ImportParseError({ code: 'json_row', at: index + 1 })
      }

      rows.push({ key: null, fields: columns.add(item) })
    })

    return { format: 'json', source: 'json', rows, columns: columns.list }
  }

  if (!isPlainObject(value)) {
    throw new ImportParseError({ code: 'json_shape' })
  }

  const entries = entriesInTextOrder(value, text)

  if (entries.length > 0 && !entries.every(([, item]) => isPlainObject(item))) {
    throw new ImportParseError({ code: 'json_shape' })
  }

  for (const [key, item] of entries) {
    rows.push({ key, fields: columns.add(item as object) })
  }

  return { format: 'json-map', source: 'json', rows, columns: columns.list }
}

/**
 * The entries of an object, **in the key order written in the file.** A JS object moves integer-like keys (`'10'`,
 * `'9'`) to the front in ascending order. The map of our Auth export is keyed by UID, so such keys are common (which is
 * why jsonMapText in firestore/util.ts writes it by hand). Reading it with `Object.entries` would make the row numbers
 * (problem rows, report, preview titles) differ from the file and change which one is "the earlier row" for duplicates
 * within the file. If the keys of the text and of the object do not match (which should not happen), the object order
 * is used.
 */
function entriesInTextOrder(value: { [key: string]: unknown }, text: string | undefined): [string, unknown][] {
  const entries = Object.entries(value)

  // INFO: only keys shaped like an array index (integer text from 0 to 2^32 − 2) change the order. Without any, the
  // object order is the text order, so the text is not scanned.
  if (text === undefined || !entries.some(([key]) => isArrayIndexKey(key))) {
    return entries
  }

  const byKey = new Map(entries)
  const keys = [...new Set(topLevelKeys(text))]

  if (keys.length !== byKey.size || !keys.every((key) => byKey.has(key))) {
    return entries
  }

  return keys.map((key) => [key, byKey.get(key)])
}

/**
 * Whether a JS object moves this key to the front in ascending order: an array index (integer text without a leading 0,
 * below 2^32 − 1).
 */
function isArrayIndexKey(key: string): boolean {
  return /^(?:0|[1-9]\d{0,9})$/.test(key) && Number(key) < 2 ** 32 - 1
}

/**
 * The top-level keys of a JSON object's text, in written order (duplicate keys stay duplicated). Only used on text that
 * `JSON.parse` has already read (it is valid JSON, so following strings and brackets is enough). A key's quoted text is
 * decoded with `JSON.parse`, so it is the same string as the object's key.
 */
function topLevelKeys(text: string): string[] {
  const keys: string[] = []
  let depth = 0
  let isKeyNext = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]

    if (char === '"') {
      let end = index + 1

      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1
      }

      if (depth === 1 && isKeyNext) {
        keys.push(JSON.parse(text.slice(index, end + 1)) as string)
        isKeyNext = false
      }

      index = end
    } else if (char === '{' || char === '[') {
      depth += 1
      isKeyNext = depth === 1 && char === '{'
    } else if (char === '}' || char === ']') {
      depth -= 1
    } else if (char === ',' && depth === 1) {
      isKeyNext = true
    }
  }

  return keys
}

/** One object per line. Blank lines are skipped. */
function parseJsonLines(text: string): ParsedFile {
  const columns = createColumns()
  const rows: ImportRow[] = []
  const lines = text.split(/\r\n|\n|\r/)

  lines.forEach((line, index) => {
    if (line.trim() === '') {
      return
    }

    let value: unknown

    try {
      value = parseJsonExact(line)
    } catch {
      throw new ImportParseError({ code: 'jsonl_line', at: index + 1 })
    }

    if (!isPlainObject(value)) {
      throw new ImportParseError({ code: 'jsonl_line', at: index + 1 })
    }

    rows.push({ key: null, fields: columns.add(value) })
  })

  return { format: 'jsonl', source: 'json', rows, columns: columns.list }
}

/**
 * CSV. RFC 4180, accepting three line breaks (`\r\n`, `\n`, `\r`). The first line holds the column names. The delimiter
 * is whichever of `,`, `;` and tab occurs most outside quotes in the first line (comma on a tie): the two of our export
 * (`csvDelimiter` in utils/exportOptions.ts) plus tab. Blank lines are skipped.
 *
 * A column with an empty name is dropped only when all its cells are empty (a trailing delimiter is common). If it has
 * cells, we cannot tell which field they belong to, so the file is not read.
 */
function parseCsv(text: string): ParsedFile {
  const records = csvRecords(text, csvDelimiterOf(text))
  const header = records.shift()

  if (header === undefined) {
    throw new ImportParseError({ code: 'empty' })
  }

  const seen = new Set<string>()

  header.forEach((name, index) => {
    if (name === '') {
      if (records.some((record) => (record[index] ?? '') !== '')) {
        throw new ImportParseError({ code: 'csv_header_empty', at: index + 1 })
      }

      return
    }

    if (seen.has(name)) {
      throw new ImportParseError({ code: 'csv_header_duplicate', column: name })
    }

    seen.add(name)
  })

  const columns = createColumns()
  const rows: ImportRow[] = []

  records.forEach((record, index) => {
    if (record.length > header.length && record.slice(header.length).some((cell) => cell !== '')) {
      throw new ImportParseError({ code: 'csv_row_width', at: index + 1 })
    }

    const fields = new Map<string, unknown>()

    header.forEach((name, column) => {
      const cell = record[column] ?? ''

      if (name !== '' && cell !== '') {
        fields.set(name, cell)
      }
    })

    columns.addNames(fields.keys())
    rows.push({ key: null, fields })
  })

  // INFO: a column whose cells are all empty is still a column. The UI shows it and the user decides (nothing gets
  // written).
  columns.addNames(header.filter((name) => name !== ''))

  return { format: 'csv', source: 'csv', rows, columns: columns.list }
}

/** Counts the delimiter candidates outside quotes in the first record (line breaks inside quotes are passed over). */
function csvDelimiterOf(text: string): string {
  const counts = new Map<string, number>([
    [',', 0],
    [';', 0],
    ['\t', 0],
  ])
  let isQuoted = false

  for (const char of text) {
    if (char === '"') {
      isQuoted = !isQuoted
      continue
    }

    if (!isQuoted && (char === '\n' || char === '\r')) {
      break
    }

    if (!isQuoted && counts.has(char)) {
      counts.set(char, (counts.get(char) ?? 0) + 1)
    }
  }

  let best = ','

  for (const [delimiter, count] of counts) {
    if (count > (counts.get(best) ?? 0)) {
      best = delimiter
    }
  }

  return best
}

/**
 * The records. A quote opens only at the start of a cell (`""` is one quote). If there is text between a closing quote
 * and the delimiter, it is appended to the cell too, which is closer to how Excel reads it than a strict refusal.
 * Throws if a quote never ends.
 */
function csvRecords(text: string, delimiter: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let cell = ''
  let isQuoted = false
  let isCellStart = true
  let index = 0

  const endCell = () => {
    record.push(cell)
    cell = ''
    isCellStart = true
  }

  const endRecord = () => {
    endCell()

    // INFO: a blank line, that is, a record with a single empty cell, is not a row.
    if (!(record.length === 1 && record[0] === '')) {
      records.push(record)
    }

    record = []
  }

  while (index < text.length) {
    const char = text[index]

    if (isQuoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 2
          continue
        }

        isQuoted = false
        index += 1
        continue
      }

      cell += char
      index += 1
      continue
    }

    if (char === '"' && isCellStart) {
      isQuoted = true
      isCellStart = false
      index += 1
      continue
    }

    if (char === delimiter) {
      endCell()
      index += 1
      continue
    }

    if (char === '\r' || char === '\n') {
      endRecord()
      index += char === '\r' && text[index + 1] === '\n' ? 2 : 1
      continue
    }

    cell += char
    isCellStart = false
    index += 1
  }

  if (isQuoted) {
    throw new ImportParseError({ code: 'csv_unterminated' })
  }

  if (cell !== '' || record.length > 0) {
    endRecord()
  }

  return records
}

/** The union of column names, in order of first appearance. */
function createColumns() {
  const list: string[] = []
  const known = new Set<string>()

  const addNames = (names: Iterable<string>) => {
    for (const name of names) {
      if (!known.has(name)) {
        known.add(name)
        list.push(name)
      }
    }
  }

  return {
    list,
    addNames,
    /**
     * One JSON object to the Map of a row. Own enumerable keys only (`Object.entries`; JSON.parse makes `__proto__` an
     * own key as well).
     */
    add(value: object): Map<string, unknown> {
      const fields = new Map(Object.entries(value))
      addNames(fields.keys())
      return fields
    },
  }
}

/** An object that is not an array or null, and not an integer beyond 2^53 (`JSON.rawJSON`) either. */
export function isPlainObject(value: unknown): value is { [key: string]: unknown } {
  // INFO: a value made by `JSON.rawJSON` is a frozen object with a null prototype. Going by the prototype alone, it
  // would be read as a map.
  if (typeof value !== 'object' || value === null || Array.isArray(value) || isRawNumber(value)) {
    return false
  }

  const prototype = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}
