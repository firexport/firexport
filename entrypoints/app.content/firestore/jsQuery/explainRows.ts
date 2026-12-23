import { readPipelineExplain } from '../pipelineExplain'
import { readQueryExplain } from '../queryExplain'
import type { JsQueryCounts } from './counts'
import type { JsQueryHttpRequest, JsQueryHttpResponse } from './protocol'
import { answerOf, arrayOf, bodyOf, isOk, pipelineResultsOf, pipelineStagesOf, placeOfRequest } from './wire'
import type { PipelineStage, RequestPlace } from './wire'

// The rows drawn by the "Query explain" tab of a script result (2026-12-19, stage 1). One read request sent by a run is
// one execution, and executions of the same shape are grouped into one row. The kind, path and conditions of the row
// are read from the request, the numbers and the explain from the response. The functions are pure and do not throw
// (`explainEntryOf` returns null if it cannot read).
//
// ## Requests that become rows
//
// Every request whose reads are counted is a row: queries (`runQuery`), counts and aggregations
// (`runAggregationQuery`), pipelines (`executePipeline`, including those that write), documents (`batchGet` and the GET
// of a document; the SDK's `doc.get()`, `getAll()` and document reads in a transaction are all `batchGet`), document
// lists (GET of a collection, `listDocuments()`) and collection lists (`listCollectionIds`). Commits, document writes
// and the start and rollback of transactions are not rows.
//
// ## Grouping
//
// Requests of the same kind whose paths differ only in the document ID positions and whose conditions differ only in
// values and cursors are one row. The grouping key is the text with those positions written as `*`
// (`specialties/*/workers`, `orderId == *`). A row with a single request shows the real path and values (the screen
// chooses, by `times`). Rows are in **the order first sent**: responses do not arrive in the order sent, so they are
// placed by the send number (`seq`).
//
// ## Limits
//
// - Up to `MAX_EXPLAIN_ROWS` rows. Requests beyond that are only added to the numbers of `omitted` (they are included
//   in the total).
// - One row holds up to `MAX_EXPLAIN_RUNS` executions, the first ones in the order sent. The numbers of the row
//   (`times`, sums) are those of all executions.
// - Raw explains are held up to `MAX_EXPLAIN_RAW` characters per run. Beyond that, later ones are not held: an
//   execution without the raw text keeps only its numbers.
//
// ## Numbers
//
// - `returned`: `resultsReturned` of the explain, or else what was counted in the response. null for an explain that
//   only looked at the plan (`explain()`).
// - `reads`, `readUnits`: exactly the numbers the run counted for that request (counts.ts, the same numbers as in the
//   toolbar). For a response without read units, `readUnits` is null (the Enterprise screen draws `—` in that column).
// - `ms`: the time reported by the server. On Standard `executionDuration`, for a pipeline the `latency` of the root of
//   the execution tree. null without an explain.
// - `scanned`: index entries scanned (`debugStats` of Standard), or rows scanned for a pipeline. Written in the
//   execution lines of a grouped row.
// For a failed request all numbers are null, and `error` holds Google's status and text.

export type JsQueryExplainKind =
  | 'query'
  | 'count'
  | 'aggregate'
  | 'pipeline'
  | 'document'
  | 'documentList'
  | 'collectionList'

/** One request. */
export type JsQueryExplainRun = Readonly<{
  /** The order sent within the run (from 1). */
  seq: number
  /** Written with the real path and values. */
  path: string
  cond: string
  returned: number | null
  reads: number | null
  readUnits: number | null
  ms: number | null
  scanned: number | null
  /**
   * The raw explain: for Standard the JSON of `explainMetrics` (without whitespace), for a pipeline the text of
   * `explainStats`. null if there is none or it is not held.
   */
  raw: string | null
  /** `status · text` for a failed request. */
  error: string | null
}>

/** Requests of the same shape: one row on the screen. */
export type JsQueryExplainRow = Readonly<{
  /** The grouping key. */
  key: string
  kind: JsQueryExplainKind
  /** The path and conditions with document ID positions and value positions written as `*`. */
  path: string
  cond: string
  /** The number of requests in this row. */
  times: number
  /** The sum over all executions. null if no execution has a known number. */
  returned: number | null
  reads: number | null
  readUnits: number | null
  ms: number | null
  /** The executions held: the first `MAX_EXPLAIN_RUNS` in the order sent. */
  runs: readonly JsQueryExplainRun[]
}>

export type JsQueryExplains = Readonly<{
  rows: readonly JsQueryExplainRow[]
  /** Requests that did not become rows (beyond `MAX_EXPLAIN_ROWS`). null if there are none. */
  omitted: Readonly<{ times: number; returned: number; reads: number; readUnits: number }> | null
  /** The number of requests, counting both those that became rows and those that did not. */
  requests: number
  /** The number of characters of raw explain being held. */
  rawSize: number
}>

/** What one request adds to the rows. */
export type JsQueryExplainEntry = {
  key: string
  kind: JsQueryExplainKind
  path: string
  cond: string
  run: JsQueryExplainRun
}

export const MAX_EXPLAIN_ROWS = 200
export const MAX_EXPLAIN_RUNS = 50
export const MAX_EXPLAIN_RAW = 4 * 1024 * 1024

export const NO_EXPLAINS: JsQueryExplains = { rows: [], omitted: null, requests: 0, rawSize: 0 }

/**
 * The path and conditions to write in the row. `*` marks a position that differs per execution. If all executions have
 * the same path (or conditions), the real one is written: that is so for a request made only once, and for a row that
 * repeats the same request. If some executions are not held (beyond the limit of execution lines), there is no knowing
 * whether they are the same, so `*` stays. The row in the query explain tab and the question of ✦ use the same text.
 */
export function shownPlaceOf(row: JsQueryExplainRow): { path: string; cond: string } {
  const first = row.runs[0]
  const isHeld = first !== undefined && row.runs.length === row.times

  return {
    path: isHeld && row.runs.every((run) => run.path === first.path) ? first.path : row.path,
    cond: isHeld && row.runs.every((run) => run.cond === first.cond) ? first.cond : row.cond,
  }
}

/** Limit on the characters of one conditions line. Beyond it, the line is cut off with `…`. */
const MAX_COND = 400
const MAX_TEXT = 40
const MAX_LIST = 5

// ---------------------------------------------------------------- Request and response → one execution

/**
 * What a request and its response (**the one before the explain is cut out**) add to the rows. null for a request that
 * is not a row. `counts` is what the run counted for that response (counts.ts) and `seq` is the order sent.
 */
export function explainEntryOf(
  seq: number,
  request: JsQueryHttpRequest,
  response: JsQueryHttpResponse,
  counts: JsQueryCounts,
): JsQueryExplainEntry | null {
  try {
    const place = placeOfRequest(request)
    const shape = place === null ? null : shapeOf(request, place)

    if (place === null || shape === null) {
      return null
    }

    return {
      key: `${shape.kind}\n${place.databaseId}\n${shape.starred.path}\n${shape.starred.cond}`,
      kind: shape.kind,
      path: shape.starred.path,
      cond: shape.starred.cond,
      run: {
        seq,
        path: shape.real.path,
        cond: shape.real.cond,
        ...numbersOf(shape.kind, place, response, counts),
      },
    }
  } catch (e) {
    console.log(e)

    return null
  }
}

type Numbers = Omit<JsQueryExplainRun, 'seq' | 'path' | 'cond'>

const NO_NUMBERS: Numbers = {
  returned: null,
  reads: null,
  readUnits: null,
  ms: null,
  scanned: null,
  raw: null,
  error: null,
}

function numbersOf(
  kind: JsQueryExplainKind,
  place: RequestPlace,
  response: JsQueryHttpResponse,
  counts: JsQueryCounts,
): Numbers {
  const isMissingDocument = kind === 'document' && place.rpc === null && response.status === 404

  if (!isOk(response) && !isMissingDocument) {
    return { ...NO_NUMBERS, error: errorTextOf(response) }
  }

  const answer = answerOf(response)
  const base: Numbers = { ...NO_NUMBERS, reads: counts.reads, readUnits: null }

  switch (kind) {
    case 'query':
    case 'count':
    case 'aggregate': {
      if (place.rpc === 'partitionQuery') {
        return { ...base, returned: arrayOf(answer?.partitions).length }
      }

      const elements = arrayOf(answer)
      const metrics = elements.findLast((element) => isRecord(element) && isRecord(element.explainMetrics)) as
        | { explainMetrics: unknown }
        | undefined
      const explain = readQueryExplain(elements)
      const counted =
        kind === 'query'
          ? elements.filter((element) => isRecord(element) && 'document' in element).length
          : elements.filter((element) => isRecord(element) && 'result' in element).length

      return {
        ...base,
        // INFO: An explain that only looked at the plan did not run. It is not that nothing was returned; the number is
        // unknown.
        returned: explain?.resultsReturned ?? (metrics === undefined ? counted : null),
        ms: explain?.durationMs ?? null,
        scanned: explain?.scanned?.indexEntries ?? null,
        raw: metrics === undefined ? null : JSON.stringify(metrics.explainMetrics),
      }
    }

    case 'pipeline': {
      const elements = arrayOf(answer)
      const texts = elements.flatMap((element) => {
        const text = (element as { explainStats?: { data?: { value?: unknown } } } | null)?.explainStats?.data?.value

        return typeof text === 'string' ? [text] : []
      })
      const raw = texts.length === 0 ? null : texts.join('\n\n')
      const explain = readPipelineExplain(texts.at(-1))

      return {
        ...base,
        // INFO: A response whose read units could not be read was counted in documents (counts.ts), so it has no units.
        reads: raw !== null && explain?.readUnits != null ? null : counts.reads,
        readUnits: raw !== null && explain?.readUnits != null ? counts.readUnits : null,
        returned: explain?.resultsReturned ?? pipelineResultsOf(elements).length,
        ms: explain?.root?.stats.latencyMs ?? null,
        scanned: explain?.rowsScanned ?? null,
        raw,
      }
    }

    case 'document':
      return {
        ...base,
        returned:
          place.rpc === null
            ? isMissingDocument
              ? 0
              : 1
            : arrayOf(answer).filter((element) => isRecord(element) && 'found' in element).length,
      }

    case 'documentList':
      return { ...base, returned: arrayOf(answer?.documents).length }

    case 'collectionList':
      return { ...base, returned: arrayOf(answer?.collectionIds).length }
  }
}

/**
 * `status · text` of a failed response. The text goes up to the first sentence (long tails such as the link to create
 * an index are left out).
 */
function errorTextOf(response: JsQueryHttpResponse): string {
  const answer = answerOf(response)
  const error = (Array.isArray(answer) ? answer[0] : answer)?.error as
    | { status?: unknown; message?: unknown }
    | undefined
  const status = typeof error?.status === 'string' ? error.status : String(response.status)
  const message = typeof error?.message === 'string' ? error.message : ''
  const head = message.split(/\s+(?=You can create it here|https?:\/\/)|\n/)[0]?.trim() ?? ''

  return head === '' ? status : `${status} · ${clip(head, 200)}`
}

// ---------------------------------------------------------------- Request → kind, path, conditions

type Words = { path: string; cond: string }
type Shape = { kind: JsQueryExplainKind; real: Words; starred: Words }

/** How a value is written: the real value or `*`. */
type Mode = 'real' | 'starred'

const MODES: readonly Mode[] = ['real', 'starred']

function shapeOf(request: JsQueryHttpRequest, place: RequestPlace): Shape | null {
  const method = request.method.toUpperCase()
  const both = (kind: JsQueryExplainKind, words: (mode: Mode) => Words): Shape => {
    const [real, starred] = MODES.map((mode) => {
      const { path, cond } = words(mode)

      return { path, cond: clip(cond, MAX_COND) }
    }) as [Words, Words]

    return { kind, real, starred }
  }

  if (place.rpc === null) {
    if (method !== 'GET' || place.segments.length === 0) {
      return null
    }

    return both(place.segments.length % 2 === 0 ? 'document' : 'documentList', (mode) => ({
      path: pathOf(place.segments, mode),
      cond: '',
    }))
  }

  if (method !== 'POST') {
    return null
  }

  const body = bodyOf(request)

  switch (place.rpc) {
    case 'runQuery':
    case 'partitionQuery': {
      const query = body?.structuredQuery

      return both('query', (mode) => ({
        path: fromPathOf(place.segments, query, mode),
        cond: [...queryClauses(query, mode), ...(place.rpc === 'partitionQuery' ? ['getPartitions'] : [])].join(' · '),
      }))
    }

    case 'runAggregationQuery': {
      const aggregation = body?.structuredAggregationQuery
      const aggregates = arrayOf(aggregation?.aggregations)
      const isCount =
        aggregates.length > 0 && aggregates.every((aggregate) => isRecord(aggregate) && 'count' in aggregate)

      return both(isCount ? 'count' : 'aggregate', (mode) => ({
        path: fromPathOf(place.segments, aggregation?.structuredQuery, mode),
        cond: [...queryClauses(aggregation?.structuredQuery, mode), ...aggregates.map(aggregateText)].join(' · '),
      }))
    }

    case 'executePipeline': {
      const stages = pipelineStagesOf(body)
      const source = stages[0]

      return both('pipeline', (mode) => {
        const path = source === undefined ? null : sourcePathOf(source, mode)

        return {
          path: path ?? '',
          cond: (path === null ? stages : stages.slice(1)).map((stage) => stageText(stage, mode)).join(' · '),
        }
      })
    }

    case 'batchGet': {
      const paths = arrayOf(body?.documents).flatMap((name) => {
        const path = typeof name === 'string' ? relativePathOf(name) : null

        return path === null ? [] : [path.split('/')]
      })

      if (paths.length === 0) {
        return null
      }

      // INFO: If only one document is read, its path; if several (`getAll`), the shape of the path, since one request
      // can hold hundreds of documents.
      return both('document', (mode) => ({
        path:
          paths.length === 1 && mode === 'real'
            ? (paths[0] ?? []).join('/')
            : listed([...new Set(paths.map((segments) => pathOf(segments, 'starred')))]),
        cond: '',
      }))
    }

    case 'listCollectionIds':
      return both('collectionList', (mode) => ({ path: pathOf(place.segments, mode), cond: '' }))

    default:
      return null
  }
}

/** Segments → path. With `starred`, document ID positions (second, fourth, …) become `*`. */
function pathOf(segments: readonly string[], mode: Mode): string {
  return segments.map((segment, index) => (mode === 'starred' && index % 2 === 1 ? '*' : segment)).join('/')
}

/** `projects/…/databases/…/documents/a/b` → `a/b`. null if it does not have that shape. */
function relativePathOf(name: string): string | null {
  const at = name.indexOf('/documents/')

  return at === -1 ? null : name.slice(at + '/documents/'.length)
}

/** `from` of a query → path. A collection group is `…/workers` (`parent/…/workers` if it has a parent). */
function fromPathOf(parent: readonly string[], query: unknown, mode: Mode): string {
  const from = arrayOf((query as { from?: unknown } | null)?.from)[0] as
    | { collectionId?: unknown; allDescendants?: unknown }
    | undefined
  const id = typeof from?.collectionId === 'string' ? from.collectionId : ''
  const base = pathOf(parent, mode)

  if (from?.allDescendants === true) {
    return [base, '…', id].filter((part) => part !== '').join('/')
  }

  return [base, id].filter((part) => part !== '').join('/')
}

// ---------------------------------------------------------------- Conditions of a classic query

/** The SDK sends enums as numbers (`$alt=json;enum-encoding=int`). Names are read too. */
const FIELD_OPS: { readonly [op: string]: string } = {
  1: '<',
  2: '<=',
  3: '>',
  4: '>=',
  5: '==',
  6: '!=',
  7: 'array-contains',
  8: 'in',
  9: 'array-contains-any',
  10: 'not-in',
  LESS_THAN: '<',
  LESS_THAN_OR_EQUAL: '<=',
  GREATER_THAN: '>',
  GREATER_THAN_OR_EQUAL: '>=',
  EQUAL: '==',
  NOT_EQUAL: '!=',
  ARRAY_CONTAINS: 'array-contains',
  IN: 'in',
  ARRAY_CONTAINS_ANY: 'array-contains-any',
  NOT_IN: 'not-in',
}

const UNARY_OPS: { readonly [op: string]: string } = {
  2: '== NaN',
  3: '== null',
  4: '!= NaN',
  5: '!= null',
  IS_NAN: '== NaN',
  IS_NULL: '== null',
  IS_NOT_NAN: '!= NaN',
  IS_NOT_NULL: '!= null',
}

const isOr = (op: unknown) => op === 2 || op === 'OR'
const isDescending = (direction: unknown) => direction === 2 || direction === 'DESCENDING'

/** The conditions of a query: where, orderBy, cursors, offset, limit, findNearest, as written in the request. */
function queryClauses(query: unknown, mode: Mode): string[] {
  if (!isRecord(query)) {
    return []
  }

  const clauses: string[] = []
  const where = query.where

  if (isRecord(where)) {
    const composite = where.compositeFilter as { op?: unknown; filters?: unknown } | undefined

    // INFO: A top-level AND is spread out into one phrase per condition.
    if (isRecord(composite) && !isOr(composite.op)) {
      clauses.push(...arrayOf(composite.filters).map((filter) => filterText(filter, mode)))
    } else {
      clauses.push(filterText(where, mode))
    }
  }

  for (const order of arrayOf(query.orderBy)) {
    const { field, direction } = (order ?? {}) as { field?: { fieldPath?: unknown }; direction?: unknown }

    clauses.push(`orderBy ${String(field?.fieldPath ?? '')}${isDescending(direction) ? ' desc' : ''}`)
  }

  const cursor = (name: string, value: unknown) => {
    const values = arrayOf((value as { values?: unknown } | null)?.values)

    if (values.length > 0) {
      clauses.push(`${name} ${mode === 'starred' ? '*' : values.map((item) => valueText(item, mode)).join(', ')}`)
    }
  }

  cursor((query.startAt as { before?: unknown } | null)?.before === true ? 'startAt' : 'startAfter', query.startAt)
  cursor((query.endAt as { before?: unknown } | null)?.before === true ? 'endBefore' : 'endAt', query.endAt)

  const offset = numberIn(query.offset)
  const limit = numberIn(query.limit)
  const nearest = query.findNearest as { vectorField?: { fieldPath?: unknown }; limit?: unknown } | undefined

  if (offset !== null && offset > 0) {
    clauses.push(`offset ${offset}`)
  }

  if (limit !== null) {
    clauses.push(`limit ${limit}`)
  }

  if (isRecord(nearest)) {
    const nearestLimit = numberIn(nearest.limit)

    clauses.push(
      `findNearest ${String(nearest.vectorField?.fieldPath ?? '')}${nearestLimit === null ? '' : ` limit ${nearestLimit}`}`,
    )
  }

  return clauses
}

function filterText(filter: unknown, mode: Mode): string {
  if (!isRecord(filter)) {
    return ''
  }

  const field = filter.fieldFilter as { field?: { fieldPath?: unknown }; op?: unknown; value?: unknown } | undefined
  const unary = filter.unaryFilter as { field?: { fieldPath?: unknown }; op?: unknown } | undefined
  const composite = filter.compositeFilter as { op?: unknown; filters?: unknown } | undefined

  if (isRecord(field)) {
    return `${String(field.field?.fieldPath ?? '')} ${FIELD_OPS[String(field.op)] ?? '?'} ${valueText(field.value, mode)}`
  }

  if (isRecord(unary)) {
    return `${String(unary.field?.fieldPath ?? '')} ${UNARY_OPS[String(unary.op)] ?? '?'}`
  }

  if (isRecord(composite)) {
    return `(${arrayOf(composite.filters)
      .map((inner) => filterText(inner, mode))
      .join(isOr(composite.op) ? ' || ' : ' && ')})`
  }

  return ''
}

/** One aggregation: `count()`, `sum(amount)`, `avg(price)`. */
function aggregateText(aggregate: unknown): string {
  for (const name of ['count', 'sum', 'avg']) {
    const inner = (aggregate as { [name: string]: { field?: { fieldPath?: unknown } } } | null)?.[name]

    if (isRecord(inner)) {
      return `${name}(${typeof inner.field?.fieldPath === 'string' ? inner.field.fieldPath : ''})`
    }
  }

  return ''
}

// ---------------------------------------------------------------- Pipelines

/**
 * The first stage, which says where to read → path. null if the stage does not say where to read (`literals` …); such a
 * stage is written in the conditions too.
 */
function sourcePathOf(stage: PipelineStage, mode: Mode): string | null {
  const reference = (index: number) => {
    const value = stage.args[index]?.referenceValue

    return typeof value === 'string' ? value.replace(/^\//, '') : ''
  }

  switch (stage.name) {
    case 'collection':
      return pathOf(reference(0).split('/'), mode)
    case 'collection_group': {
      const id = stage.args[1]?.stringValue

      return [pathOf(reference(0) === '' ? [] : reference(0).split('/'), mode), '…', typeof id === 'string' ? id : '']
        .filter((part) => part !== '')
        .join('/')
    }
    case 'database':
      return ''
    case 'documents': {
      const paths = stage.args.map((_, index) => reference(index).split('/'))

      return paths.length === 1 && mode === 'real'
        ? (paths[0] ?? []).join('/')
        : listed([...new Set(paths.map((segments) => pathOf(segments, 'starred')))])
    }
    default:
      return null
  }
}

/** The functions of expressions that are written between their operands. */
const INFIX: { readonly [name: string]: string } = {
  equal: '==',
  not_equal: '!=',
  greater_than: '>',
  greater_than_or_equal: '>=',
  less_than: '<',
  less_than_or_equal: '<=',
  add: '+',
  subtract: '-',
  multiply: '*',
  divide: '/',
}

/**
 * One stage as one phrase: `where status == 'paid'`, `aggregate sum(amount) by customer`, `sort total desc`, `limit 5`.
 */
function stageText(stage: PipelineStage, mode: Mode): string {
  const args = stage.args as unknown[]
  const fieldsOf = (value: unknown): [string, unknown][] => {
    const fields = (value as { mapValue?: { fields?: unknown } } | null)?.mapValue?.fields

    return isRecord(fields) ? Object.entries(fields) : []
  }
  const names = (value: unknown) => fieldsOf(value).map(([alias]) => alias)

  switch (stage.name) {
    case 'where':
      return `where ${args.map((arg) => expressionText(arg, mode, true)).join(' && ')}`

    case 'aggregate': {
      const accumulators = fieldsOf(args[0]).map(([, value]) => expressionText(value, mode))
      const groups = names(args[1])

      return `aggregate ${accumulators.join(', ')}${groups.length > 0 ? ` by ${groups.join(', ')}` : ''}`
    }

    case 'sort':
      return `sort ${args
        .map((arg) => {
          const order = Object.fromEntries(fieldsOf(arg))
          const direction = (order.direction as { stringValue?: unknown } | undefined)?.stringValue

          return `${expressionText(order.expression, mode)}${direction === 'descending' ? ' desc' : ''}`
        })
        .join(', ')}`

    case 'limit':
    case 'offset':
    case 'sample':
      return `${stage.name} ${valueText(args[0], 'real')}`

    case 'select':
    case 'add_fields':
    case 'distinct':
      return `${stage.name} ${names(args[0]).join(', ')}`

    case 'remove_fields':
      return `${stage.name} ${args.map((arg) => expressionText(arg, mode)).join(', ')}`

    case 'unnest':
      return `unnest ${expressionText(args[0], mode)}${args[1] === undefined ? '' : ` as ${expressionText(args[1], mode)}`}`

    case 'find_nearest': {
      const limit = (stage.options as { limit?: unknown } | null)?.limit

      return `find_nearest ${expressionText(args[0], mode)}${limit === undefined ? '' : ` limit ${valueText(limit, 'real')}`}`
    }

    default:
      return stage.name
  }
}

function expressionText(value: unknown, mode: Mode, isTop = false): string {
  if (!isRecord(value)) {
    return ''
  }

  if (typeof value.fieldReferenceValue === 'string') {
    return value.fieldReferenceValue
  }

  const call = value.functionValue as { name?: unknown; args?: unknown } | undefined

  if (isRecord(call) && typeof call.name === 'string') {
    const args = arrayOf(call.args).map((arg) => expressionText(arg, mode))
    const infix = INFIX[call.name]

    if (infix !== undefined && args.length === 2) {
      return `${args[0]} ${infix} ${args[1]}`
    }

    if (call.name === 'and' || call.name === 'or') {
      const joined = args.join(call.name === 'and' ? ' && ' : ' || ')

      return isTop && call.name === 'and' ? joined : `(${joined})`
    }

    return `${call.name}(${args.join(', ')})`
  }

  if (isRecord(value.pipelineValue)) {
    return 'pipeline(…)'
  }

  return valueText(value, mode)
}

// ---------------------------------------------------------------- Values

/** One Firestore value, in short form. `*` with `starred`. */
function valueText(value: unknown, mode: Mode): string {
  if (mode === 'starred') {
    return '*'
  }

  if (!isRecord(value)) {
    return '?'
  }

  if (typeof value.stringValue === 'string') {
    return `'${clip(value.stringValue, MAX_TEXT)}'`
  }

  for (const key of ['integerValue', 'doubleValue', 'booleanValue', 'timestampValue']) {
    if (key in value) {
      return String(value[key])
    }
  }

  if ('nullValue' in value) {
    return 'null'
  }

  if (typeof value.referenceValue === 'string') {
    return relativePathOf(value.referenceValue) ?? value.referenceValue
  }

  if (isRecord(value.geoPointValue)) {
    return `(${String(value.geoPointValue.latitude ?? 0)}, ${String(value.geoPointValue.longitude ?? 0)})`
  }

  if ('bytesValue' in value) {
    return 'bytes'
  }

  if (isRecord(value.arrayValue)) {
    return `[${listed(arrayOf(value.arrayValue.values).map((item) => valueText(item, mode)))}]`
  }

  if (isRecord(value.mapValue)) {
    const fields = value.mapValue.fields as { __type__?: { stringValue?: unknown }; value?: unknown } | undefined
    const isVector = fields?.__type__?.stringValue === '__vector__'

    return isVector
      ? `vector(${arrayOf((fields?.value as { arrayValue?: { values?: unknown } } | undefined)?.arrayValue?.values).length})`
      : '{…}'
  }

  return '?'
}

/** Only the first few; the rest is `…`. */
function listed(items: readonly string[]): string {
  return items.length <= MAX_LIST ? items.join(', ') : `${items.slice(0, MAX_LIST).join(', ')}, …`
}

function clip(text: string, max: number): string {
  const letters = Array.from(text)

  return letters.length <= max ? text : `${letters.slice(0, max).join('')}…`
}

/**
 * A number on the wire (a number or a string, sometimes wrapped as `{ value }`). null if it is not an integer of 0 or
 * more.
 */
function numberIn(value: unknown): number | null {
  const inner = isRecord(value) ? value.value : value
  const count = typeof inner === 'string' && /^\d+$/.test(inner) ? Number(inner) : inner

  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// ---------------------------------------------------------------- Adding to the rows

/**
 * The rows with one execution added: to the row with the same key if there is one, otherwise as a new row (at its place
 * in the order sent).
 */
export function addExplainEntry(current: JsQueryExplains, entry: JsQueryExplainEntry): JsQueryExplains {
  const at = current.rows.findIndex((row) => row.key === entry.key)
  const found = current.rows[at]
  const requests = current.requests + 1

  if (found === undefined && current.rows.length >= MAX_EXPLAIN_ROWS) {
    const omitted = current.omitted ?? { times: 0, returned: 0, reads: 0, readUnits: 0 }

    return {
      ...current,
      requests,
      omitted: {
        times: omitted.times + 1,
        returned: omitted.returned + (entry.run.returned ?? 0),
        reads: omitted.reads + (entry.run.reads ?? 0),
        readUnits: omitted.readUnits + (entry.run.readUnits ?? 0),
      },
    }
  }

  const base: JsQueryExplainRow = found ?? {
    key: entry.key,
    kind: entry.kind,
    path: entry.path,
    cond: entry.cond,
    times: 0,
    returned: null,
    reads: null,
    readUnits: null,
    ms: null,
    runs: [],
  }
  const kept = keepRun(base.runs, entry.run, current.rawSize)
  const row: JsQueryExplainRow = {
    ...base,
    times: base.times + 1,
    returned: plus(base.returned, entry.run.returned),
    reads: plus(base.reads, entry.run.reads),
    readUnits: plus(base.readUnits, entry.run.readUnits),
    ms: plus(base.ms, entry.run.ms),
    runs: kept.runs,
  }
  const rows =
    found === undefined ? [...current.rows, row] : current.rows.map((item, index) => (index === at ? row : item))

  return {
    ...current,
    requests,
    rawSize: kept.rawSize,
    // INFO: The place of a row is the order in which its first request was sent, so a response that came back late can
    // become an earlier row.
    rows: rows.toSorted((a, b) => firstSeq(a) - firstSeq(b)),
  }
}

function firstSeq(row: JsQueryExplainRow): number {
  return row.runs[0]?.seq ?? Number.POSITIVE_INFINITY
}

function plus(sum: number | null, value: number | null): number | null {
  return value === null ? sum : (sum ?? 0) + value
}

/**
 * The executions to hold: put in the order sent, the first `MAX_EXPLAIN_RUNS`. Raw text is held only within the limit
 * of the run.
 */
function keepRun(
  runs: readonly JsQueryExplainRun[],
  run: JsQueryExplainRun,
  rawSize: number,
): { runs: readonly JsQueryExplainRun[]; rawSize: number } {
  const fits = run.raw === null || rawSize + run.raw.length <= MAX_EXPLAIN_RAW
  const added = fits ? run : { ...run, raw: null }
  const sorted = [...runs, added].sort((a, b) => a.seq - b.seq)
  const dropped = sorted.slice(MAX_EXPLAIN_RUNS)

  return {
    runs: sorted.slice(0, MAX_EXPLAIN_RUNS),
    rawSize: rawSize + (added.raw?.length ?? 0) - dropped.reduce((sum, item) => sum + (item.raw?.length ?? 0), 0),
  }
}
