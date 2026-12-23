// The text of logs: joins the values `console` received the way Node does, draws Firestore values as short labels, and
// draws errors with their editor position and causes. The insides of SDK objects are not shown.

import { wireTimestamp } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { classNameOf, inspect } from './inspect'
import type { InspectOptions } from './inspect'
import { FS } from './sdk'
import { cleanStackText, editorFrames, framesText } from './stack'

declare const require: (name: string) => any

const { Serializer } = require('FS_DIR/serializer.js')
const { QueryOptions } = require('FS_DIR/reference/query-options.js')
const { QueryUtil } = require('FS_DIR/reference/query-util.js')
const { ClientPool } = require('FS_DIR/pool.js')

/** The names of google.rpc.Code (the SDK's `GoogleError.code` is a number). */
export const STATUS_NAMES = [
  'OK',
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
]

/** One value in the shape drawn in the log. */
export function textOf(value: unknown, options: InspectOptions = {}): string {
  return inspect(value, { ...options, describe: (item) => describe(item, '') })
}

function describe(value: object, prefix: string): { text: string } | { as: unknown } | undefined {
  if (isErrorLike(value)) {
    return { text: errorText(value, prefix) }
  }

  const label = firestoreLabel(value)

  if (label !== null) {
    return { text: label }
  }

  if (value instanceof URL) {
    return { text: String(value) }
  }

  // A `query.stream()` without its `await` or `for await`. The inside of a stream is dozens of lines, and the documents
  // are not in it.
  if (typeof (value as any).pipe === 'function' && typeof (value as any).on === 'function') {
    return { text: 'Stream' }
  }

  if (value instanceof FS.DocumentSnapshot) {
    const { id, ref } = value as any

    return { as: { id, path: ref.path, data: (value as any).data() } }
  }

  if (value instanceof FS.DocumentChange) {
    const { type, doc, oldIndex, newIndex } = value as any

    return { as: { type, doc, oldIndex, newIndex } }
  }

  const { PipelineResult } = FS.Pipelines ?? {}

  if (PipelineResult && value instanceof PipelineResult) {
    const { id, ref } = value as any
    const data = (value as any).data()

    return { as: ref === undefined ? data : { id, path: ref.path, data } }
  }

  // The answers of `count().get()` and `findNearest().get()`. Their classes are not exported, so we go by name.
  const name = classNameOf(value)

  if (name === 'AggregateQuerySnapshot' && typeof (value as any).data === 'function') {
    return { as: (value as any).data() }
  }

  if (name === 'VectorQuerySnapshot') {
    return { text: `${name}(size=${(value as any).size})` }
  }

  return undefined
}

/** The label of a Firestore value whose data is not expanded. null for any other value. */
export function firestoreLabel(value: object): string | null {
  const v = value as any
  const name = classNameOf(value)

  if (value instanceof FS.Timestamp) {
    return `Timestamp(${wireTimestamp(v.seconds, v.nanoseconds)})`
  }

  if (value instanceof FS.GeoPoint) {
    return `GeoPoint(${v.latitude}, ${v.longitude})`
  }

  if (value instanceof FS.DocumentReference || value instanceof FS.CollectionReference) {
    return `${name}(${v.path})`
  }

  if (value instanceof FS.CollectionGroup || value instanceof FS.Query) {
    return `${name}(${queryPath(v)})`
  }

  if (value instanceof FS.DocumentSnapshot) {
    return v.exists ? null : `DocumentSnapshot(${v.ref.path}, missing)`
  }

  if (value instanceof FS.QuerySnapshot) {
    return `QuerySnapshot(size=${v.size})`
  }

  if (value instanceof FS.WriteResult) {
    return `WriteResult(${wireTimestamp(v.writeTime.seconds, v.writeTime.nanoseconds)})`
  }

  if (value instanceof FS.VectorValue) {
    return `VectorValue(${inspect(v.toArray(), { maxArrayLength: 6, breakLength: Number.POSITIVE_INFINITY })})`
  }

  if (value instanceof FS.FieldPath) {
    return `FieldPath(${v.toString()})`
  }

  if (value instanceof FS.FieldValue) {
    const given = v.elements ?? (v.operand === undefined ? [] : [v.operand])

    return `${v.methodName ?? 'FieldValue'}(${given.map((item: unknown) => textOf(item, { depth: 0 })).join(', ')})`
  }

  // The classes are not exported, so we go by name.
  if ((name === 'AggregateQuery' || name === 'VectorQuery') && v.query instanceof FS.Query) {
    return `${name}(${queryPath(v.query)})`
  }

  if (value instanceof FS.Filter) {
    return 'Filter'
  }

  return pipelineLabel(value, name) ?? (NAMED.some((type) => type && value instanceof type) ? name : null)
}

/** Values whose insides all belong to the SDK. Only the class name is shown. */
const NAMED = [
  FS.Firestore,
  FS.WriteBatch,
  FS.BulkWriter,
  FS.Transaction,
  FS.QueryPartition,
  FS.Aggregate,
  FS.AggregateField,
  FS.Pipelines?.PipelineSource,
  FS.Pipelines?.Expression,
  FS.Pipelines?.AggregateFunction,
  FS.Pipelines?.AliasedAggregate,
  FS.Pipelines?.AliasedExpression,
  FS.Pipelines?.Ordering,
  // What comes along when a query or a document is spread (`{ id, ...doc }`).
  Serializer,
  QueryOptions,
  QueryUtil,
  ClientPool,
]

function pipelineLabel(value: object, name: string | null): string | null {
  const v = value as any
  const { Pipeline, PipelineSnapshot, Field } = FS.Pipelines ?? {}

  if (Pipeline && value instanceof Pipeline) {
    return `Pipeline(${(v.stages ?? []).map((stage: { name?: unknown }) => String(stage.name)).join(' → ')})`
  }

  if (PipelineSnapshot && value instanceof PipelineSnapshot) {
    return `PipelineSnapshot(results=${v.results.length})`
  }

  if (Field && value instanceof Field) {
    return `Field(${v.fieldName})`
  }

  return name === 'ExplainStats' && typeof v.text === 'string' ? v.text : null
}

/** The path of the collection the query reads. For a collection group, its name. */
function queryPath(query: any): string {
  const options = query?._queryOptions

  return [...(options?.parentPath?.segments ?? []), options?.collectionId ?? ''].filter((part) => part !== '').join('/')
}

const CAUSE_LIMIT = 5
/** What is already in the error's text. Only the other fields are appended. */
const SHOWN_FIELDS = new Set(['name', 'message', 'stack', 'cause', 'errors'])

export function isDomException(value: object): boolean {
  return Object.prototype.toString.call(value) === '[object DOMException]'
}

/** Whether it is an error. Errors from another realm and DOMExceptions count too. */
export function isErrorLike(value: unknown): value is Error {
  try {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value instanceof Error || Object.prototype.toString.call(value) === '[object Error]' || isDomException(value))
    )
  } catch {
    return false
  }
}

/**
 * The text of an error: `name: message`, the editor positions, any extra fields, then the cause (`cause`) and the
 * errors inside (`AggregateError.errors`). Google's errors have the status in front, as in Node
 * (`Error: 5 NOT_FOUND: …`). `prefix` goes in front of each position (`framesText` in stack.ts).
 */
export function errorText(error: object, prefix = '', above: object[] = []): string {
  const { errors, cause, stack } = error as { errors?: unknown; cause?: unknown; stack?: unknown }
  const inner = (value: unknown) => {
    const text = isErrorLike(value) ? errorText(value, prefix, [...above, error]) : textOf(value)

    return text.replace(/\n/g, '\n  ')
  }
  const isNew = (value: unknown) => above.length < CAUSE_LIMIT && value !== error && !above.includes(value as object)
  const rows = [headOf(error) + framesText(editorFrames(stack), prefix) + extraFields(error)]

  if (cause !== undefined && !isGoogleError(error) && isNew(cause)) {
    rows.push(`Caused by: ${inner(cause)}`)
  }

  if (Array.isArray(errors)) {
    rows.push(...errors.slice(0, CAUSE_LIMIT).map((item, index) => `  [${index}] ${isNew(item) ? inner(item) : '…'}`))

    if (errors.length > CAUSE_LIMIT) {
      rows.push(`  ... ${errors.length - CAUSE_LIMIT} more`)
    }
  }

  return rows.join('\n')
}

/**
 * The message of an error. When the SDK runs out of retries, it joins in all of the earlier attempts; only the last one
 * is kept.
 */
export function messageOf(error: object): string {
  const { message } = error as { message?: unknown }
  const text = typeof message === 'string' ? message : message === undefined ? '' : textOf(message)

  return text.replace(/[\s:]*Previous errors : \[[\s\S]*$/, '').trimEnd()
}

/** The name of an error. */
export function nameOf(error: object): string {
  const { name } = error as { name?: unknown }

  return typeof name === 'string' && name !== '' ? name : 'Error'
}

function isGoogleError(error: object): boolean {
  const name = classNameOf(error)

  return name === 'GoogleError' || name === 'BulkWriterError'
}

function headOf(error: object): string {
  const { code } = error as { code?: unknown }
  const message = messageOf(error)
  const status = isGoogleError(error) && typeof code === 'number' ? STATUS_NAMES[code] : undefined
  const body = status === undefined || message.startsWith(`${code} `) ? message : `${code} ${status}: ${message}`

  return body === '' ? nameOf(error) : `${nameOf(error)}: ${body}`
}

/**
 * Extra fields on an error (`userId` …). Those of a Google error are omitted because they are the insides of the
 * request; those of BulkWriter (which document it was) are shown.
 */
function extraFields(error: object): string {
  const name = classNameOf(error)
  const isShown = (key: string) =>
    !SHOWN_FIELDS.has(key) && !(name === 'BulkWriterError' && key === 'code') && name !== 'GoogleError'
  const entries = Object.entries(error).filter(([key, value]) => isShown(key) && value !== undefined)

  return entries.length === 0 ? '' : ` ${textOf(Object.fromEntries(entries))}`
}

/**
 * The text of `console.log(...)`: fills the `%` places in the first string and joins the rest with spaces. Strings are
 * used as they are, other values go through `textOf`.
 */
export function formatArgs(args: readonly unknown[]): string {
  const [first] = args
  let used = 0
  let text = ''

  if (typeof first === 'string' && args.length > 1) {
    used = 1
    text = cleanStackText(first).replace(/%([%sdifjoOc])/g, (slot, kind: string) => {
      if (kind === '%') {
        return '%'
      }

      if (used >= args.length) {
        return slot
      }

      return slotText(kind, args[used++])
    })
  }

  const rest = args.slice(used).map((arg) => (typeof arg === 'string' ? cleanStackText(arg) : textOf(arg)))

  return (used > 0 ? [text, ...rest] : rest).join(' ')
}

function slotText(kind: string, value: unknown): string {
  try {
    switch (kind) {
      case 's':
        return typeof value === 'string' ? cleanStackText(value) : textOf(value, { depth: 0 })
      case 'd':
        return typeof value === 'bigint' ? `${value}n` : typeof value === 'symbol' ? 'NaN' : textOf(Number(value))
      case 'i':
        return typeof value === 'bigint' ? `${value}n` : String(Number.parseInt(String(value), 10))
      case 'f':
        return String(Number.parseFloat(String(value)))
      case 'j':
        return String(JSON.stringify(value))
      case 'c':
        return ''
      default:
        return textOf(value, { depth: 4 })
    }
  } catch {
    return textOf(value)
  }
}

const CELL_LIMIT = 80

/**
 * `console.table`: text with aligned columns. null if there is nothing to draw as a table. `only` is the names of the
 * columns to show.
 */
export function tableText(value: unknown, only?: unknown): string | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }

  const { PipelineSnapshot } = FS.Pipelines ?? {}
  const source =
    value instanceof FS.QuerySnapshot
      ? (value as any).docs
      : PipelineSnapshot && value instanceof PipelineSnapshot
        ? (value as any).results
        : value
  const isMap = source instanceof Map
  const rows: [string, unknown][] = isMap
    ? [...source].map(([key, item]) => [textOf(key, { depth: 0 }), item])
    : Array.isArray(source) || source instanceof Set
      ? [...source].map((item, index) => [(isDocument(item) && item.id) || String(index), item])
      : Object.entries(source)
  const cells = rows.map(([index, item]) => ({ index, fields: rowFields(item) }))
  const names = Array.isArray(only)
    ? only.map(String)
    : [...new Set(cells.flatMap(({ fields }) => (fields instanceof Map ? [...fields.keys()] : [])))]
  const hasValues = cells.some(({ fields }) => !(fields instanceof Map))
  const table = [
    ['(index)', ...names, ...(hasValues ? ['Values'] : [])],
    ...cells.map(({ index, fields }) => [
      index,
      ...names.map((name) => (fields instanceof Map && fields.has(name) ? cellOf(fields.get(name)) : '')),
      ...(hasValues ? [fields instanceof Map ? '' : fields] : []),
    ]),
  ]
  const widths = table[0]?.map((_, column) => table.reduce((max, row) => Math.max(max, widthOf(row[column] ?? '')), 0))

  return table
    .map((row) =>
      row
        .map((cell, column) => cell + ' '.repeat((widths?.[column] ?? 0) - widthOf(cell)))
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
}

/**
 * Whether it is a document or one result of a pipeline. In a table the ID is the row's name and the data are the
 * columns. Aggregated results have no ID.
 */
function isDocument(item: unknown): item is { id?: string; data(): unknown } {
  const { PipelineResult } = FS.Pipelines ?? {}

  return item instanceof FS.DocumentSnapshot || (PipelineResult !== undefined && item instanceof PipelineResult)
}

/** The cells of one table row. For a value with nothing to expand (a number, timestamp …), its text. */
function rowFields(item: unknown): Map<string, unknown> | string {
  if (typeof item !== 'object' || item === null) {
    return cellOf(item)
  }

  const described = describe(item, '')

  if (described !== undefined && 'text' in described) {
    return cellOf(item)
  }

  const data = isDocument(item) ? item.data() : described === undefined ? item : described.as

  return new Map(Object.entries(data ?? {}))
}

function cellOf(value: unknown): string {
  const text = textOf(value, { depth: 0, breakLength: Number.POSITIVE_INFINITY }).replace(/\s*\n\s*/g, ' ')

  return text.length > CELL_LIMIT ? `${text.slice(0, CELL_LIMIT - 1)}…` : text
}

/** The width in a monospaced font. Hangul, Chinese characters and emoji take two columns. */
function widthOf(text: string): number {
  let width = 0

  for (const char of text) {
    width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]|\p{Extended_Pictographic}/u.test(char) ? 2 : 1
  }

  return width
}
