import { compareCodeUnits, formatListTimestamp } from '../listFields/format'
import { exactInteger, isRawNumber } from '../value'
import type { JsQueryLog, JsTagged, JsValue } from './protocol'

// The shapes the script result card draws (2026-12-16, stage 2). Pure functions only.
//
//   QuerySnapshot, array of document snapshots, pipeline results → table. First column `Document ID`, the rest are fields (alphabetical)
//   One document snapshot                                        → table with one row
//   Array of objects (also pipeline results that are not docs)   → table. Columns are keys (in order of first appearance).
//                                                                  Class instances and Maps are objects too
//   Number, string, boolean, null, label                         → one value
//   Any other object                                             → JSON
//   None (`undefined`)                                           → no return value
//
// The shapes of values are the same as in the console's table (the rules of listFields/format.ts: text with its quotes,
// map keys in alphabetical order, times in the console's date format, GeoPoint as `[37.5° N, 127° E]`). References are
// paths. In JSON times are ISO 8601 and documents are `{ id, path, data }` (so that they do not clash with a field
// named `id`).
// Table and JSON draw up to the first 1,000 rows (`MAX_TABLE_ROWS`, fewer when there are very many columns), and the
// header row says `1,000 / 52,310 rows`. Columns are collected from **all rows**, so a field that exists only after row
// 1,000 goes into exports too.
// Does not throw, because the screen must not go blank over one value. A value that cannot be drawn is the JSON as it
// was received.

export const MAX_TABLE_ROWS = 1_000
/**
 * The number of cells the table draws. A result with thousands of columns (documents that use values as field names)
 * gets fewer rows, and the number in the header row goes down with it.
 */
const MAX_TABLE_CELLS = 200_000

export type JsResultTable = {
  /** Whether the first column is `Document ID`. The screen gives that column its name (translated). */
  hasIdColumn: boolean
  columns: string[]
  /**
   * The first `MAX_TABLE_ROWS` rows. Cells are in column order, with the `Document ID` cell first if there is one. A
   * field or key the row does not have is undefined (an empty cell, unlike a null value).
   */
  rows: (JsValue | undefined)[][]
  /** The row numbers of missing documents (`exists: false`). Absent when there are none. */
  missing?: number[]
  /** The total number of rows. */
  total: number
}

export type JsResult =
  | { kind: 'none' }
  | { kind: 'value'; value: JsValue }
  | { kind: 'table'; table: JsResultTable; json: unknown }
  | { kind: 'json'; json: unknown }

export type DocumentValue = Extract<JsTagged, { $fx: 'document' }>

/**
 * **All** the rows to draw as a table: document rows (QuerySnapshot, one document, an array of documents, pipeline
 * results of only documents) or object rows (an array of objects, pipeline results that are not documents). The table
 * on the screen (the first 1,000 rows) and export and chart of stage 3 (2026-12-16; all rows, rows.ts) read the same
 * rows. A null row is an empty row (a `null` mixed into the array, as in `users.map((u) => byId.get(u.id) ?? null)`).
 */
export type JsTableSource =
  | { kind: 'documents'; documents: (DocumentValue | null)[]; names: DocumentNames }
  | { kind: 'objects'; objects: (JsValue | null)[] }

/** What to call the documents: the ID when they are of one collection, otherwise the path. */
export type DocumentNames = {
  /** The path of the collection when there is only one. null for several collections. */
  collection: string | null
  /** Whether documents of several databases are mixed. */
  isMixed: boolean
  of: (document: DocumentValue) => string
}

export function isTagged(value: JsValue | undefined): value is JsTagged {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { $fx?: unknown }).$fx === 'string'
  )
}

function isDocument(value: JsValue | undefined): value is DocumentValue {
  return isTagged(value) && value.$fx === 'document'
}

export function isPlainObject(value: JsValue): value is { [key: string]: JsValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isTagged(value)
}

function isUndefined(value: JsValue | undefined): boolean {
  return value === undefined || (isTagged(value) && value.$fx === 'undefined')
}

/**
 * The entries of a value with keys (an object, a class instance or a Map), in order. Otherwise null. When keys of a Map
 * have the same text (`1` and `'1'`), the later one gets a number.
 */
export function entriesOf(value: JsValue | undefined): [string, JsValue][] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }

  if (!isTagged(value)) {
    return Object.entries(value)
  }

  if (value.$fx === 'object') {
    return Object.entries(value.value)
  }

  if (value.$fx !== 'map') {
    return null
  }

  const seen = new Set<string>()
  const counts = new Map<string, number>()

  return value.entries.map(([key, item]) => {
    let name = key

    for (let count = counts.get(key) ?? 2; seen.has(name); count += 1) {
      name = `${key} (${count})`
      counts.set(key, count + 1)
    }

    seen.add(name)

    return [name, item]
  })
}

/** A name not in `used`. If it is taken, `name (2)`. */
export function freeName(name: string, used: ReadonlySet<string>): string {
  let free = name

  for (let count = 2; used.has(free); count += 1) {
    free = `${name} (${count})`
  }

  return free
}

const results = new WeakMap<object, JsResult>()

/**
 * Turns the returned value into the shape of the result card. The same value gives the same result, because several
 * places on one screen ask for it.
 */
export function presentJsResult(value: JsValue | null): JsResult {
  if (typeof value !== 'object' || value === null) {
    return { kind: 'value', value }
  }

  let result = results.get(value)

  if (result === undefined) {
    result = safely(
      () => present(value),
      () => ({ kind: 'json', json: value }),
    )
    results.set(value, result)
  }

  return result
}

function safely<T>(run: () => T, fallback: () => T): T {
  try {
    return run()
  } catch (e) {
    console.log(e)

    return fallback()
  }
}

/** Tags drawn as one value, because that text is better than JSON. */
const VALUE_TAGS = new Set(['bigint', 'collectionReference', 'label'])

function present(value: JsValue & object): JsResult {
  if (isTagged(value)) {
    if (value.$fx === 'undefined') {
      return { kind: 'none' }
    }

    if (VALUE_TAGS.has(value.$fx)) {
      return { kind: 'value', value }
    }
  }

  const source = tableSourceOf(value)

  if (source === null) {
    return { kind: 'json', json: toJson(value) }
  }

  const rows = source.kind === 'documents' ? source.documents : source.objects
  const table = source.kind === 'documents' ? documentTable(source) : objectTable(source.objects)

  return {
    kind: 'table',
    table,
    json: rows.slice(0, table.rows.length).map((row) => (row === null ? null : toJson(row))),
  }
}

/**
 * The rows of the returned value (`JsTableSource`) when it is a table result. Otherwise (one value, JSON, none) null.
 */
export function tableSourceOf(value: JsValue | null): JsTableSource | null {
  return value === null
    ? null
    : safely(
        () => sourceOf(value),
        () => null,
      )
}

function sourceOf(value: JsValue): JsTableSource | null {
  const documents = documentsOf(value)

  if (documents !== null) {
    return { kind: 'documents', documents, names: documentNames(documents) }
  }

  // Array of objects. Results that are not documents, as from an aggregation stage of a pipeline, are object rows too.
  const items = isTagged(value) && value.$fx === 'pipelineSnapshot' ? value.results : value

  if (!Array.isArray(items)) {
    return null
  }

  const objects = items.map(emptyAsNull)

  // A table without a single column (`[{}, {}]`) is nothing but empty cells, so JSON is better.
  return objects.every((item) => item === null || isRow(item)) && objects.some((item) => item !== null && hasKeys(item))
    ? { kind: 'objects', objects }
    : null
}

/** What to leave as an empty row (`null`, `undefined`) → null. */
function emptyAsNull(item: JsValue | undefined): JsValue | null {
  return item === undefined || isUndefined(item) ? null : item
}

/** Whether it is an object row: an object, a class instance or a Map. */
function isRow(value: JsValue): boolean {
  return isPlainObject(value) || (isTagged(value) && (value.$fx === 'object' || value.$fx === 'map'))
}

function keysOf(value: JsValue): string[] {
  return isPlainObject(value) ? Object.keys(value) : (entriesOf(value) ?? []).map(([key]) => key)
}

function hasKeys(value: JsValue): boolean {
  return keysOf(value).length > 0
}

/**
 * The rows to draw as documents: QuerySnapshot, one document, an array of documents, pipeline results of only
 * documents. Otherwise null.
 */
function documentsOf(value: JsValue): (DocumentValue | null)[] | null {
  if (isTagged(value)) {
    switch (value.$fx) {
      case 'querySnapshot':
        return value.docs.filter(isDocument)
      case 'document':
        return [value]
      case 'pipelineSnapshot':
        return value.results.every(isDocument) ? (value.results as DocumentValue[]) : null
      default:
        return null
    }
  }

  if (!Array.isArray(value)) {
    return null
  }

  const items = value.map(emptyAsNull)

  return items.every((item) => item === null || isDocument(item)) && items.some((item) => item !== null)
    ? (items as (DocumentValue | null)[])
    : null
}

/**
 * Documents are called by ID when they are all of one collection, otherwise (collection group, several collections) by
 * the path with a leading slash: `orders/o1` exists under every user, so the ID does not tell the rows apart.
 * `Document ID` in files is the same. When documents of another database are mixed in, those are called by their full
 * name, because even the path can be the same.
 */
function documentNames(documents: readonly (DocumentValue | null)[]): DocumentNames {
  const parents = new Set<string>()
  const databases = new Set<string | undefined>()

  for (const document of documents) {
    if (document !== null) {
      parents.add(parentOf(document.path))
      databases.add(document.database)
    }
  }

  const [parent = null] = parents
  const isMixed = databases.size > 1
  const collection = parents.size === 1 && !isMixed ? parent : null

  return {
    collection,
    isMixed,
    of: ({ id, path, database }) =>
      collection !== null ? id : isMixed && database !== undefined ? `${database}/documents/${path}` : `/${path}`,
  }
}

function parentOf(path: string): string {
  const at = path.lastIndexOf('/')

  return at === -1 ? '' : path.slice(0, at)
}

/**
 * The fields of a document. When a converter returned something that is not an object, that value is the only one,
 * `data` (the name in the JSON).
 */
export function documentFields(document: DocumentValue): [string, JsValue][] {
  return !document.exists || document.data === null ? [] : (entriesOf(document.data) ?? [['data', document.data]])
}

/** The columns of a document table: the fields of all rows, in alphabetical order. */
export function documentColumns(documents: readonly (DocumentValue | null)[]): string[] {
  const names = new Set<string>()

  for (const document of documents) {
    // With tens of thousands of rows even turning entries into arrays is heavy, so for the common shape only the keys
    // are looked at.
    const keys =
      document === null
        ? []
        : document.exists && document.data !== null && isPlainObject(document.data)
          ? Object.keys(document.data)
          : documentFields(document).map(([key]) => key)

    for (const key of keys) {
      names.add(key)
    }
  }

  return [...names].sort(compareCodeUnits)
}

/** The columns of an object table: the keys of all rows, in order of first appearance. */
export function objectColumns(objects: readonly (JsValue | null)[]): string[] {
  const names = new Set<string>()

  for (const object of objects) {
    for (const key of object === null ? [] : keysOf(object)) {
      names.add(key)
    }
  }

  return [...names]
}

function documentTable({ documents, names }: Extract<JsTableSource, { kind: 'documents' }>): JsResultTable {
  const columns = documentColumns(documents)
  const shown = shownRows(documents, columns)
  const missing = shown.flatMap((document, index) => (document !== null && !document.exists ? [index] : []))

  return {
    hasIdColumn: true,
    columns,
    rows: shown.map((document) =>
      document === null
        ? [undefined, ...columns.map(() => undefined)]
        : [names.of(document), ...cellsOf(documentFields(document), columns)],
    ),
    ...(missing.length === 0 ? {} : { missing }),
    total: documents.length,
  }
}

function objectTable(objects: readonly (JsValue | null)[]): JsResultTable {
  const columns = objectColumns(objects)

  return {
    hasIdColumn: false,
    columns,
    rows: shownRows(objects, columns).map((object) => cellsOf(entriesOf(object ?? undefined) ?? [], columns)),
    total: objects.length,
  }
}

function shownRows<T>(rows: readonly T[], columns: readonly string[]): T[] {
  return rows.slice(0, Math.min(MAX_TABLE_ROWS, Math.max(1, Math.floor(MAX_TABLE_CELLS / (columns.length + 1)))))
}

function cellsOf(entries: [string, JsValue][], columns: string[]): (JsValue | undefined)[] {
  const cells = new Map(entries)

  return columns.map((column) => cells.get(column))
}

/**
 * The text when drawn as one value. A collection reference gets its name, because the path alone cannot be told apart
 * from a string. A long string is the text as it is, without quotes.
 */
export function valueText(value: JsValue, locale: string): string {
  if (typeof value === 'string' && isLongText(value)) {
    return value
  }

  return isTagged(value) && value.$fx === 'collectionReference'
    ? `CollectionReference(${referenceText(value)})`
    : safeCellText(value, locale)
}

/** Text too long to draw in large letters. Several lines count as long even when short. */
export function isLongText(text: string): boolean {
  return text.length > 60 || text.includes('\n')
}

/**
 * The limit on the characters one table cell draws. A cell is one line and the text that overflows is not visible
 * anyway. All of it is in the JSON.
 */
const MAX_CELL_LENGTH = 2_000

/**
 * A cell of the table on the screen. Leaving cells with hundreds of thousands of characters as they are would slow down
 * the whole table.
 */
export function shownCellText(value: JsValue | undefined, locale: string): string {
  const text = safeCellText(value, locale)

  return text.length > MAX_CELL_LENGTH ? `${text.slice(0, MAX_CELL_LENGTH)}…` : text
}

/** Called while drawing. For an unknown shape it is the text as it was received. */
function safeCellText(value: JsValue | undefined, locale: string): string {
  return safely(
    () => cellText(value, locale),
    () => JSON.stringify(value) ?? '',
  )
}

/**
 * The text of a table cell, in the shape of the console's table. `locale` is the language for times (the console's
 * `<html lang>`).
 */
export function cellText(value: JsValue | null | undefined, locale: string): string {
  if (value === undefined) {
    return ''
  }

  if (value === null) {
    return 'null'
  }

  if (typeof value === 'string') {
    return `"${value}"`
  }

  if (typeof value === 'number') {
    return numberText(value)
  }

  if (typeof value === 'boolean') {
    return String(value)
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => cellText(item, locale)).join(', ')}]`
  }

  if (!isTagged(value)) {
    return sortedMapText(value, locale)
  }

  switch (value.$fx) {
    case 'undefined':
      return ''
    case 'bigint':
      return value.value
    case 'function':
      return functionText(value.name)
    case 'symbol':
      return `Symbol(${value.description})`
    case 'date':
      return value.iso === null ? 'Invalid Date' : formatListTimestamp(value.iso, locale)
    case 'error':
      return `${value.name}: ${value.message}`
    case 'timestamp':
      return formatListTimestamp(value.iso, locale)
    case 'geoPoint':
      return `[${Math.abs(value.latitude)}° ${value.latitude >= 0 ? 'N' : 'S'}, ${Math.abs(value.longitude)}° ${value.longitude >= 0 ? 'E' : 'W'}]`
    case 'documentReference':
    case 'collectionReference':
      return referenceText(value)
    case 'bytes':
      return value.base64
    case 'vector':
      return `vector<${value.values.length}>`
    case 'document':
      return referenceText(value)
    case 'querySnapshot':
      return `QuerySnapshot(${value.size})`
    case 'aggregate':
      return cellText(value.data, locale)
    case 'writeResult':
      return cellText(value.writeTime, locale)
    case 'pipelineSnapshot':
      return `PipelineSnapshot(${value.results.length})`
    case 'object': {
      const text = sortedMapText(value.value, locale)

      return value.className === 'Object' ? text : `${value.className} ${text}`
    }
    case 'map':
      return mapText(value.entries, locale)
    case 'label':
      return value.text
    case 'circular':
      return '[Circular]'
    case 'truncated':
      return '…'
  }
}

function mapText(entries: [string, JsValue][], locale: string): string {
  return `{${entries.map(([key, item]) => `${key}: ${cellText(item, locale)}`).join(', ')}}`
}

/** In key order, like the console's table. */
function sortedMapText(object: { [key: string]: JsValue }, locale: string): string {
  return mapText(
    Object.entries(object).sort(([a], [b]) => compareCodeUnits(a, b)),
    locale,
  )
}

export function functionText(name: string): string {
  return name === '' ? '[Function]' : `[Function ${name}]`
}

/** The text of a number. `String(-0)` is `0`. */
function numberText(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value)
}

/** The path. The full name when it belongs to another database. */
export function referenceText({ path, database }: { path: string; database?: string }): string {
  return database === undefined ? path : `${database}/documents/${path}`
}

/**
 * An object that keeps its order in JSON. A JS object moves integer-like keys (`'10'`) to the front, which changes the
 * order of a `new Map`. `jsonTokens` writes in this order, and `JSON.stringify` elsewhere gives an ordinary object.
 */
class OrderedJson {
  constructor(readonly entries: [string, unknown][]) {}

  toJSON(): { [key: string]: unknown } {
    return Object.fromEntries(this.entries)
  }
}

/**
 * The value to write as JSON: times are ISO 8601, references are paths, documents are `{ id, path, data }`. `undefined`
 * is left out of objects and is null in arrays. Numbers JSON does not have are the text of proto3 JSON (`"NaN"`,
 * `"Infinity"`), because left as they are they would become null. Integers beyond 2^53 are numbers with exactly those
 * digits (`exactInteger` in value.ts).
 */
export function toJson(value: JsValue): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'number' && !Number.isFinite(value) ? String(value) : value
  }

  if (Array.isArray(value)) {
    return value.map((item) => (isUndefined(item) ? null : toJson(item)))
  }

  if (!isTagged(value)) {
    return jsonObject(Object.entries(value))
  }

  switch (value.$fx) {
    case 'undefined':
      return null
    case 'bigint':
      return exactInteger(value.value, Number(value.value))
    case 'function':
      return functionText(value.name)
    case 'symbol':
      return `Symbol(${value.description})`
    case 'date':
      return value.iso
    case 'error':
      return { name: value.name, message: value.message }
    case 'timestamp':
      return value.iso
    case 'geoPoint':
      return { latitude: value.latitude, longitude: value.longitude }
    case 'documentReference':
    case 'collectionReference':
      return referenceText(value)
    case 'bytes':
      return value.base64
    case 'vector':
      return value.values.map(toJson)
    case 'document': {
      const path = referenceText(value)

      return value.exists ? { id: value.id, path, data: toJson(value.data) } : { id: value.id, path, exists: false }
    }
    case 'querySnapshot':
      return value.docs.map(toJson)
    case 'aggregate':
      return toJson(value.data)
    case 'writeResult':
      return { writeTime: toJson(value.writeTime) }
    case 'pipelineSnapshot':
      return value.results.map(toJson)
    case 'object':
      return jsonObject(Object.entries(value.value))
    case 'map':
      return new OrderedJson(
        (entriesOf(value) ?? []).flatMap(([key, item]): [string, unknown][] =>
          isUndefined(item) ? [] : [[key, toJson(item)]],
        ),
      )
    case 'label':
      return value.text
    case 'circular':
      return '[Circular]'
    case 'truncated':
      return '…'
  }
}

function jsonObject(entries: [string, JsValue][]): { [key: string]: unknown } {
  return Object.fromEntries(entries.filter(([, item]) => !isUndefined(item)).map(([key, item]) => [key, toJson(item)]))
}

export type JsonToken = { kind: 'key' | 'string' | 'number' | 'literal' | 'plain'; text: string }

/**
 * The limit on the number of colored pieces. Beyond it the text is drawn in one block without colors: each piece is one
 * DOM element, so hundreds of thousands would freeze the tab.
 */
export const MAX_JSON_TOKENS = 50_000

/**
 * Turns JSON text (indented by 2 spaces) into pieces to color. Joined together they equal
 * `JSON.stringify(json, null, 2)`, with two differences: an array of only numbers (a vector) is on one line, and `-0`
 * is `-0`.
 */
export function jsonTokens(json: unknown): JsonToken[] {
  const tokens: JsonToken[] = []
  let colored = 0
  let rest = ''

  const push = (kind: JsonToken['kind'], text: string) => {
    if (colored > MAX_JSON_TOKENS) {
      rest += text
      return
    }

    const last = tokens.at(-1)

    if (kind === 'plain' && last?.kind === 'plain') {
      last.text += text
      return
    }

    colored += kind === 'plain' ? 0 : 1
    tokens.push({ kind, text })
  }

  const block = (open: string, close: string, count: number, pad: string, write: (index: number) => void) => {
    if (count === 0) {
      push('plain', `${open}${close}`)
      return
    }

    for (let index = 0; index < count; index += 1) {
      push('plain', `${index === 0 ? open : ','}\n${pad}  `)
      write(index)
    }

    push('plain', `\n${pad}${close}`)
  }

  const write = (value: unknown, pad: string) => {
    if (typeof value === 'string') {
      push('string', JSON.stringify(value))
    } else if (typeof value === 'number' || isRawNumber(value)) {
      push('number', jsonNumber(value))
    } else if (typeof value === 'boolean' || value === null || typeof value !== 'object') {
      push('literal', String(value ?? null))
    } else if (Array.isArray(value)) {
      if (value.length > 0 && value.every((item) => typeof item === 'number' || isRawNumber(item))) {
        push('plain', '[')
        push('number', value.map(jsonNumber).join(', '))
        push('plain', ']')
      } else {
        block('[', ']', value.length, pad, (index) => write(value[index], `${pad}  `))
      }
    } else {
      const entries = (value instanceof OrderedJson ? value.entries : Object.entries(value)).filter(
        ([, item]) => item !== undefined,
      )

      block('{', '}', entries.length, pad, (index) => {
        const [key, item] = entries[index] as [string, unknown]

        push('key', JSON.stringify(key))
        push('plain', ': ')
        write(item, `${pad}  `)
      })
    }
  }

  write(json, '')

  return colored <= MAX_JSON_TOKENS
    ? tokens
    : [{ kind: 'plain', text: tokens.map((token) => token.text).join('') + rest }]
}

function jsonNumber(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? numberText(value) : JSON.stringify(value)
}

/**
 * The time of a log line, `HH:MM:SS.mmm`: the wall clock at the start of the run plus `at`, in the time of this
 * browser.
 */
export function logClock(startedAt: number, log: Pick<JsQueryLog, 'at'>): string {
  const date = new Date(startedAt + log.at)
  const two = (value: number) => String(value).padStart(2, '0')

  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

/** A position in the stack `code:L:C` (`stack` in protocol.ts) → the editor position `L:C`. */
export function editorStack(stack: string): string {
  return stack.replace(/\bcode:(\d+:\d+)/g, '$1')
}
