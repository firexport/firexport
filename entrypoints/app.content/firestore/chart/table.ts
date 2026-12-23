import type { PipelineResult, PipelineRun } from '../pipeline'
import { UNSENT_VALUE_KEY } from '../pipelineCells'
import type { QueryRun } from '../queryRun'
import type { ValueObj } from '../value'

// Run record → **table model** (2026-12-15, result chart). Results of the query builder (queryRun.ts) and of the query
// editor (pipeline.ts) take the same shape.
//
// A row is a document (or an aggregation result row). There are four kinds of column: the document ID, top-level
// fields, subfields of maps (`a.b`, down to `a.b.c`), and the document's create and update times. Firestore documents
// each have different fields, so the columns cannot be known in advance: one pass over the result counts how often each
// field is filled, and values are extracted only for the `MAX_FIELD_COLUMNS` most filled ones (so that a result with
// thousands of columns does not take rows × columns of memory).
//
// Values are read **by their Firestore value type**. There is no driver that hands numbers over as strings, so nothing
// is guessed from what a value looks like. By type:
//
//   integer, double                 → number. An integer above 2^53 is approximate only when drawn;
//                                     its original text is kept separately (`exact`)
//   timestamp                       → time (milliseconds)
//   string                          → text (profile.ts decides: time, category, identifier or long text)
//   boolean                         → boolean
//   reference                       → reference (the document path as text)
//   null, missing field             → empty value (the two are not told apart)
//   map                             → expanded into subfields. The cell itself is `CELL_MAP`
//   array, geopoint, bytes, vector  → not used (`CELL_OTHER`)
//
// A result from the editor may hold values rebuilt from the console's display cells (`PipelineRun.isFromCells`,
// pipelineCells.ts). Top-level fields come with their type, while timestamps inside maps and arrays are strings of ISO
// text. The string rule in profile.ts (90% or more are ISO dates) sees those as times. The marker left where the
// console did not send a map or an array (`{"__unknown__": …}`) is not expanded.
//
// MongoDB-compatible results carry BSON types as maps with a single reserved key (the header comment of mongo.ts):
// `__int__` and `__decimal128__` are numbers, and `__oid__` is an identifier, like a reference. The document's `_id`
// arrives as the field `__id__`, and that column is the document ID column (the last segment of the document name is
// text that wraps that value, so it is not used).
//
// This file knows nothing of the DOM or storage. It does not throw: a value of an unexpected shape is `CELL_OTHER`.

/** The name of the document ID column, which is Firestore's own reserved name. */
export const ID_COLUMN = '__name__'
/** The document create time column. */
export const CREATE_TIME_COLUMN = '__create_time__'
/** The document update time column. */
export const UPDATE_TIME_COLUMN = '__update_time__'

/** The field that carries the document's `_id` in MongoDB-compatible results (the header comment of mongo.ts). */
export const MONGO_ID_FIELD = '__id__'

/**
 * The maximum number of field columns whose values are extracted (most filled first). The document ID and the two times
 * do not count toward it.
 */
export const MAX_FIELD_COLUMNS = 60

/**
 * The maximum number of segments in a dotted path: `v`, `v.a`, `v.a.b` (the same depth as the field options of the
 * editor builder, pipelineFields.ts).
 */
const MAX_PATH_DEPTH = 3

/**
 * The maximum number of field paths whose filled count is tracked, so that a map with different keys in every document
 * (a map keyed by ID) does not grow the paths without end. Beyond it, new paths are not counted.
 */
const MAX_COUNTED_PATHS = 4000

export const CELL_EMPTY = 0
export const CELL_NUMBER = 1
export const CELL_TIME = 2
export const CELL_STRING = 3
export const CELL_BOOLEAN = 4
export const CELL_REFERENCE = 5
export const CELL_MAP = 6
export const CELL_OTHER = 7

export type CellType =
  | typeof CELL_EMPTY
  | typeof CELL_NUMBER
  | typeof CELL_TIME
  | typeof CELL_STRING
  | typeof CELL_BOOLEAN
  | typeof CELL_REFERENCE
  | typeof CELL_MAP
  | typeof CELL_OTHER

export type ColumnRole = 'id' | 'field' | 'createTime' | 'updateTime'

export type CellValue = number | string | boolean | null

export type TableColumn = {
  /**
   * The Firestore field path as text (`a.b`) or a reserved name (`ID_COLUMN` and so on). `column` in ChartSpec is this
   * text.
   */
  key: string
  role: ColumnRole
  /** The value type of each row (`CELL_*`). */
  types: Uint8Array
  /**
   * The value of each row: number for numbers and times (milliseconds), string for strings and references, boolean for
   * booleans. Null for empty values, maps and unused values.
   */
  values: CellValue[]
  /**
   * The original text of integers above 2^53 (row number → text). Null if there are none. The tooltip and copying use
   * this text.
   */
  exact: Map<number, string> | null
  /**
   * Rows holding a string that the console sent cut off (the editor's display cells: the first 500 characters + `...`).
   * Null if there are none.
   */
  cutRows: number[] | null
}

/** One result to build a table model from: the common shape of the two run records. */
export type SourceRow = {
  /** The document name. Null if the row is not a document, such as an aggregation result. */
  name: string | null
  fields: { [key: string]: ValueObj }
  createTime: string | null
  updateTime: string | null
  /**
   * The number of values in this result that the console did not send in full (the editor's display cells). 0 if there
   * are none.
   */
  cut: number
}

export type ChartTable = {
  rowCount: number
  /**
   * Document ID (if any) → fields (in the column order of the console's table, then columns missing from the table by
   * name) → create and update times (if any).
   */
  columns: TableColumn[]
  /** The number of field columns whose values were not extracted because they are rarely filled. */
  droppedColumns: number
}

export type TableOptions = {
  /**
   * Whether this is a MongoDB-compatible result, in which maps with a single reserved key are read as BSON values. If
   * unknown (null: a run whose request could not be read), it is read as not being one.
   */
  isMongo?: boolean | null
  /**
   * The column names of the console's result table, from the left (top-level field names). They decide which column is
   * "leftmost". Omit if unknown; the order is then by name.
   */
  columnOrder?: readonly string[] | null
}

/**
 * Run record of the query builder (queryRun.ts for "Results only" runs, realtimeRun.ts for "Real-time results" runs) →
 * result rows.
 */
export function rowsOfQueryRun(run: Pick<QueryRun, 'documents'>): SourceRow[] {
  return run.documents.map((document) => ({
    name: document.name,
    fields: document.fields,
    createTime: document.createTime,
    updateTime: document.updateTime,
    cut: 0,
  }))
}

/**
 * Run record of the editor → result rows. Null if the run failed or could not be read. `results` is used in place of
 * the run's own results: a copy in which cut values are restored to the originals (originals.ts). Its order and count
 * match the run's results.
 */
export function rowsOfPipelineRun(
  run: PipelineRun,
  results: readonly PipelineResult[] | null = run.results,
): SourceRow[] | null {
  if (!run.ok || results === null) {
    return null
  }

  return results.map((result) => ({
    name: result.name,
    fields: result.fields,
    createTime: result.times?.createTime ?? null,
    updateTime: result.times?.updateTime ?? null,
    cut: result.cut ?? 0,
  }))
}

/** Result rows → table model. */
export function buildChartTable(rows: readonly SourceRow[], options: TableOptions = {}): ChartTable {
  const isMongo = options.isMongo === true
  const rowCount = rows.length

  // 1. Count how often each field path is filled.
  const filled = new Map<string, number>()

  for (const row of rows) {
    countFields(filled, row.fields, '', 1, isMongo)
  }

  // 2. Pick the most filled ones. Ties go by name, so that the same columns remain from run to run.
  const ranked = [...filled.entries()].sort((a, b) => b[1] - a[1] || compareNames(a[0], b[0]))
  const kept = ranked.slice(0, MAX_FIELD_COLUMNS).map(([path]) => path)
  const order = orderOf(options.columnOrder ?? null)

  kept.sort((a, b) => order(a) - order(b) || compareNames(a, b))

  const fieldColumns = new Map<string, TableColumn>()

  for (const path of kept) {
    fieldColumns.set(path, newColumn(path, isMongo && path === MONGO_ID_FIELD ? 'id' : 'field', rowCount))
  }

  // 3. Extract the values of the picked columns.
  const hasNames = !isMongo && rows.some((row) => row.name !== null)
  const hasCreateTimes = rows.some((row) => row.createTime !== null)
  const hasUpdateTimes = rows.some((row) => row.updateTime !== null)
  const idColumn = hasNames ? newColumn(ID_COLUMN, 'id', rowCount) : null
  const createColumn = hasCreateTimes ? newColumn(CREATE_TIME_COLUMN, 'createTime', rowCount) : null
  const updateColumn = hasUpdateTimes ? newColumn(UPDATE_TIME_COLUMN, 'updateTime', rowCount) : null

  rows.forEach((row, index) => {
    if (idColumn !== null && row.name !== null) {
      setCell(idColumn, index, CELL_REFERENCE, documentIdOf(row.name))
    }

    if (createColumn !== null && row.createTime !== null) {
      setTime(createColumn, index, row.createTime)
    }

    if (updateColumn !== null && row.updateTime !== null) {
      setTime(updateColumn, index, row.updateTime)
    }

    extractFields(fieldColumns, row.fields, '', 1, index, isMongo, row.cut > 0)
  })

  const columns: TableColumn[] = []

  if (idColumn !== null) {
    columns.push(idColumn)
  }

  columns.push(...fieldColumns.values())

  if (createColumn !== null) {
    columns.push(createColumn)
  }

  if (updateColumn !== null) {
    columns.push(updateColumn)
  }

  return { rowCount, columns, droppedColumns: Math.max(0, ranked.length - kept.length) }
}

/**
 * The name of a column: the last segment of its path (`a.b` → `b`). The naming rules (profile.ts) look at this segment.
 */
export function leafNameOf(key: string): string {
  const dot = key.lastIndexOf('.')

  return dot < 0 ? key : key.slice(dot + 1)
}

/** Finds a column by name. Null if there is none. */
export function columnOf(table: ChartTable, key: string): TableColumn | null {
  return table.columns.find((column) => column.key === key) ?? null
}

function newColumn(key: string, role: ColumnRole, rowCount: number): TableColumn {
  return {
    key,
    role,
    types: new Uint8Array(rowCount),
    values: new Array<CellValue>(rowCount).fill(null),
    exact: null,
    cutRows: null,
  }
}

function setCell(column: TableColumn, row: number, type: CellType, value: CellValue): void {
  column.types[row] = type
  column.values[row] = value
}

function setTime(column: TableColumn, row: number, text: string): void {
  const millis = parseWireTime(text)

  if (millis === null) {
    setCell(column, row, CELL_OTHER, null)
  } else {
    setCell(column, row, CELL_TIME, millis)
  }
}

/**
 * Keys with a dot in the name and empty keys are left out: the text `a.b` would become the same column as `b` inside
 * the map `a` (the same rule as pipelineFields.ts).
 */
function isPlainKey(key: string): boolean {
  return key !== '' && !key.includes('.')
}

function isObject(value: unknown): value is { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The fields of a map that is to be expanded. Null for maps that are not expanded (MongoDB's BSON values, the marker
 * where the console sent nothing) and for values that are not maps.
 */
function expandableFields(value: ValueObj, isMongo: boolean): { [key: string]: ValueObj } | null {
  if (value.mapValue === undefined || !isObject(value.mapValue)) {
    return null
  }

  const fields: unknown = value.mapValue.fields

  if (!isObject(fields)) {
    // An empty map has no `fields` key (proto3 JSON).
    return {}
  }

  const keys = Object.keys(fields)

  if (keys.length === 1) {
    const [key] = keys

    if (key === UNSENT_VALUE_KEY || (isMongo && key !== undefined && MONGO_VALUE_KEYS.has(key))) {
      return null
    }
  }

  return fields as { [key: string]: ValueObj }
}

/**
 * MongoDB's reserved keys (the measured list in the header comment of mongo.ts). A map with only one of these keys is a
 * single BSON value.
 */
const MONGO_VALUE_KEYS = new Set([
  '__oid__',
  '__int__',
  '__decimal128__',
  '__binary__',
  '__regex__',
  '__request_timestamp__',
  '__min__',
  '__max__',
])

function countFields(
  filled: Map<string, number>,
  fields: { [key: string]: ValueObj },
  prefix: string,
  depth: number,
  isMongo: boolean,
): void {
  if (!isObject(fields)) {
    return
  }

  for (const key of Object.keys(fields)) {
    const value = fields[key]

    if (!isPlainKey(key) || !isObject(value)) {
      continue
    }

    const path = prefix === '' ? key : `${prefix}.${key}`
    const inner = depth < MAX_PATH_DEPTH ? expandableFields(value as ValueObj, isMongo) : null

    // Null is an empty value and is not counted as filled. The cell of an expanded map is not counted either (its
    // subfields are the columns).
    if (inner === null && (value as ValueObj).nullValue === undefined) {
      const count = filled.get(path)

      if (count !== undefined) {
        filled.set(path, count + 1)
      } else if (filled.size < MAX_COUNTED_PATHS) {
        filled.set(path, 1)
      }
    }

    if (inner !== null) {
      countFields(filled, inner, path, depth + 1, isMongo)
    }
  }
}

function extractFields(
  columns: Map<string, TableColumn>,
  fields: { [key: string]: ValueObj },
  prefix: string,
  depth: number,
  row: number,
  isMongo: boolean,
  hasCut: boolean,
): void {
  if (!isObject(fields)) {
    return
  }

  for (const key of Object.keys(fields)) {
    const value = fields[key]

    if (!isPlainKey(key) || !isObject(value)) {
      continue
    }

    const path = prefix === '' ? key : `${prefix}.${key}`
    const inner = depth < MAX_PATH_DEPTH ? expandableFields(value as ValueObj, isMongo) : null
    const column = columns.get(path)

    if (column !== undefined) {
      if (inner !== null) {
        // The same field is a map in some documents and a value in others. The cells that are maps count as "another
        // type" in that column.
        setCell(column, row, CELL_MAP, null)
      } else {
        readCell(column, row, value as ValueObj, isMongo, hasCut)
      }
    }

    if (inner !== null) {
      extractFields(columns, inner, path, depth + 1, row, isMongo, hasCut)
    }
  }
}

/**
 * The shape of a string that the console sent cut off: the first 500 characters (UTF-16 units) + `...` (the header
 * comment of pipelineCells.ts).
 */
const CUT_STRING_LENGTH = 503

function readCell(column: TableColumn, row: number, value: ValueObj, isMongo: boolean, hasCut: boolean): void {
  if (value.stringValue !== undefined) {
    if (typeof value.stringValue !== 'string') {
      setCell(column, row, CELL_OTHER, null)
      return
    }

    setCell(column, row, CELL_STRING, value.stringValue)

    if (hasCut && value.stringValue.length === CUT_STRING_LENGTH && value.stringValue.endsWith('...')) {
      column.cutRows ??= []
      column.cutRows.push(row)
    }
  } else if (value.integerValue !== undefined) {
    readInteger(column, row, value.integerValue)
  } else if (value.doubleValue !== undefined) {
    // Proto3 JSON carries NaN and Infinity as text. They cannot be drawn, so they are "another type".
    if (typeof value.doubleValue === 'number' && Number.isFinite(value.doubleValue)) {
      setCell(column, row, CELL_NUMBER, value.doubleValue)
    } else {
      setCell(column, row, CELL_OTHER, null)
    }
  } else if (value.booleanValue !== undefined) {
    if (typeof value.booleanValue === 'boolean') {
      setCell(column, row, CELL_BOOLEAN, value.booleanValue)
    } else {
      setCell(column, row, CELL_OTHER, null)
    }
  } else if (value.nullValue !== undefined) {
    // An empty value: it is CELL_EMPTY from the start.
  } else if (value.timestampValue !== undefined) {
    if (typeof value.timestampValue === 'string') {
      setTime(column, row, value.timestampValue)
    } else {
      setCell(column, row, CELL_OTHER, null)
    }
  } else if (value.referenceValue !== undefined) {
    if (typeof value.referenceValue === 'string') {
      setCell(column, row, CELL_REFERENCE, referencePathOf(value.referenceValue))
    } else {
      setCell(column, row, CELL_OTHER, null)
    }
  } else if (isMongo && value.mapValue !== undefined) {
    readMongoValue(column, row, value)
  } else {
    // Arrays, geopoints, bytes, vectors, maps beyond the depth limit, the marker where the console sent nothing, and
    // unknown shapes.
    setCell(column, row, CELL_OTHER, null)
  }
}

const INTEGER_LITERAL = /^-?(?:0|[1-9][0-9]*)$/

function readInteger(column: TableColumn, row: number, text: unknown): void {
  // An int64 in proto3 JSON arrives as text. One that arrives as a number is accepted too (never seen so far).
  const literal = typeof text === 'number' ? String(text) : text

  if (typeof literal !== 'string' || !INTEGER_LITERAL.test(literal)) {
    setCell(column, row, CELL_OTHER, null)
    return
  }

  const parsed = Number(literal)

  setCell(column, row, CELL_NUMBER, parsed)

  if (!Number.isSafeInteger(parsed)) {
    column.exact ??= new Map()
    column.exact.set(row, literal)
  }
}

/**
 * MongoDB's BSON values (maps with a single reserved key): Int32 and Decimal128 are numbers, ObjectId is an identifier,
 * and the rest is not used.
 */
function readMongoValue(column: TableColumn, row: number, value: ValueObj): void {
  const fields: unknown = value.mapValue?.fields
  const keys = isObject(fields) ? Object.keys(fields) : []
  const [key] = keys
  const inner = keys.length === 1 && key !== undefined && isObject(fields) ? (fields[key] as ValueObj | null) : null

  if (key === '__int__' && isObject(inner) && inner.integerValue !== undefined) {
    readInteger(column, row, inner.integerValue)
  } else if (key === '__decimal128__' && isObject(inner) && typeof inner.stringValue === 'string') {
    const parsed = Number(inner.stringValue)

    if (inner.stringValue.trim() !== '' && Number.isFinite(parsed)) {
      setCell(column, row, CELL_NUMBER, parsed)

      // Converting to a number may lose digits, so the original text is kept.
      if (String(parsed) !== inner.stringValue) {
        column.exact ??= new Map()
        column.exact.set(row, inner.stringValue)
      }
    } else {
      setCell(column, row, CELL_OTHER, null)
    }
  } else if (key === '__oid__' && isObject(inner) && typeof inner.stringValue === 'string') {
    setCell(column, row, CELL_REFERENCE, inner.stringValue)
  } else {
    setCell(column, row, CELL_OTHER, null)
  }
}

const DOCUMENTS_MARKER = '/documents/'

/** Document name → document ID (the last segment). */
function documentIdOf(name: string): string {
  const slash = name.lastIndexOf('/')

  return slash < 0 ? name : name.slice(slash + 1)
}

/**
 * The name in a reference → document path (`users/u1`). If it does not have the shape of a document name, the text is
 * returned as received.
 */
function referencePathOf(name: string): string {
  const at = name.indexOf(DOCUMENTS_MARKER)

  return at < 0 ? name : name.slice(at + DOCUMENTS_MARKER.length)
}

/** A time on the wire (RFC 3339 UTC, 0 to 9 fractional digits). */
const WIRE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/

/**
 * The text of a time on the wire → milliseconds. Null if it cannot be read.
 *
 * `Date.UTC` reads years 0 to 99 as the 1900s (the same trap as in `formatTimestamp` of value.ts), so the year is set
 * with `setUTCFullYear`.
 */
export function parseWireTime(text: string): number | null {
  const match = WIRE_TIME.exec(text)

  if (match === null) {
    return null
  }

  const [, year, month, day, hour, minute, second, fraction = ''] = match
  const date = new Date(0)

  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day))
  date.setUTCHours(Number(hour), Number(minute), Number(second), Number(fraction.slice(0, 3).padEnd(3, '0')))

  const millis = date.getTime()

  return Number.isNaN(millis) ? null : millis
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Ranks paths by the column order of the console's table. A subfield takes the place of its top-level field. Columns
 * missing from the table go last (among those, the caller keeps the order by name).
 */
function orderOf(columnOrder: readonly string[] | null): (path: string) => number {
  if (columnOrder === null || columnOrder.length === 0) {
    return () => 0
  }

  const positions = new Map<string, number>()

  columnOrder.forEach((name, index) => {
    if (!positions.has(name)) {
      positions.set(name, index)
    }
  })

  return (path) => {
    const dot = path.indexOf('.')
    const top = dot < 0 ? path : path.slice(0, dot)

    return positions.get(top) ?? columnOrder.length
  }
}
