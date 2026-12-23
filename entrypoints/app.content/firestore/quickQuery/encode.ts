import { QueryCursor } from '../../../../utils/consoleQuery'
import type { QuickFilter, QuickOp, QuickQuery, QuickSort, QuickValueType } from '../../../../utils/quickQuery'
import { DEFAULT_LIMIT, FILTER_OPS, newItemId } from '../editorQuery'
import type { BuilderQuery, BuilderStage, CompleteFilter, FilterOp, Scalar } from '../editorQuery'

// Turns a quick query into **text that the console accepts** (2026-10-23). There are two kinds:
//
// - Query builder: `query` in the URL, in exactly the grammar the console writes (the header comment of
//   utils/consoleQuery.ts, derived on 2026-09-24 by observing the URLs the console makes). This file is the side that
//   **writes** that grammar: the clauses go in the order the console uses (`LIM` → `WH` → `ORD`), and values are
//   `TYPE|length/text`. On 2026-10-23, URLs with `NIN`, `ACA` and two sorts were opened in the console, and they were
//   restored with that meaning and ran (the header comment of support.ts).
// - Query editor: the form query of the editor builder (`BuilderQuery`). The text is made by that builder's code
//   generator (`queryCode` in editorCode.ts), so the builder and quick queries never write different text in the same
//   database.

/**
 * The operator codes of the URL. For `NIN` and `ACA`, the console was seen restoring them with that meaning on
 * 2026-10-23.
 */
const OP_CODES: { [op in FilterOp]?: string } = {
  eq: 'EQ',
  ne: 'NEQ',
  lt: 'LT',
  lte: 'LTE',
  gt: 'GT',
  gte: 'GTE',
  in: 'IN',
  not_in: 'NIN',
  array_contains: 'AC',
  array_contains_any: 'ACA',
}

/**
 * Text with a length prefix: `length/text`. The length is that of the JS string (counted the same way as in
 * `parseQuery`, which reads the console's grammar).
 */
function lengthPrefixed(text: string): string {
  return `${text.length}/${text}`
}

function scalarCode(value: Scalar): string | null {
  switch (value.type) {
    case 'string':
      return `STR|${lengthPrefixed(value.value)}`
    case 'number':
      return `NUM|${lengthPrefixed(value.raw)}`
    case 'boolean':
      return `BL|${lengthPrefixed(String(value.value))}`
    case 'null':
      return 'NULL|0/'
    default:
      // Timestamp and ObjectId are not value types of quick queries (`QUICK_VALUE_TYPES` in utils/quickQuery.ts).
      return null
  }
}

function whereCode(filter: CompleteFilter, isList: boolean): string | null {
  const op = OP_CODES[filter.op]

  if (op === undefined) {
    return null
  }

  const values: string[] = []

  for (const value of filter.values) {
    const code = scalarCode(value)

    if (code === null) {
      return null
    }

    values.push(code)
  }

  const value = isList ? `ARR|${values.length}${values.map((code) => `|${code}`).join('')}` : values[0]

  return value === undefined ? null : `WH|1|${lengthPrefixed(filter.field)}|${op}|${value}`
}

/**
 * The `query` text of the query builder URL. `limit` is the text of the limit field (run.ts always passes it: 100 if
 * the quick query has none). With null the clause is left out and the console adds its own default (100). Null if there
 * is a value that cannot be written.
 * `isList` tells whether the value of an operator is a list (`isListOp` in support.ts; even a single value is then
 * written as `ARR|1|…`).
 */
export function builderQueryString(
  filters: CompleteFilter[],
  sorts: QuickSort[],
  limit: string | null,
  isList: (op: FilterOp) => boolean,
): string | null {
  const clauses: string[] = []

  if (limit !== null) {
    clauses.push(`LIM|${lengthPrefixed(limit)}`)
  }

  for (const filter of filters) {
    const code = whereCode(filter, isList(filter.op))

    if (code === null) {
      return null
    }

    clauses.push(code)
  }

  for (const sort of sorts) {
    clauses.push(`ORD|${lengthPrefixed(sort.field)}|${sort.direction === 'desc' ? 'DESC' : 'ASC'}`)
  }

  return [String(clauses.length), ...clauses].join('|')
}

/**
 * One value: its type and text (a number stays as it was written). `quickFilterOf` turns it into the value text of a
 * quick query.
 */
export type QuickScalar = { type: QuickValueType; text: string }

/**
 * The type codes of the URL, only those a quick query can hold. Document ID (`KEY`) and time (`TS`) are not value types
 * of quick queries (`QUICK_VALUE_TYPES` in utils/quickQuery.ts).
 */
const URL_TYPES: { [code: string]: QuickValueType } = {
  STR: 'string',
  NUM: 'number',
  BL: 'boolean',
  NULL: 'null',
}

/**
 * Turns the `query` text of the query builder URL into the shape of a quick query, for "Save current filter"
 * (currentFilter.ts). It is the reverse of `builderQueryString` (the same grammar, in the header comment of
 * utils/consoleQuery.ts). Null if it has something a quick query cannot hold (counting the results, a document ID or
 * time value, an unknown operator) or if it has neither a condition nor a sort (only a limit).
 * A limit equal to the console's default (100) is left out: a quick query without a limit runs with that number
 * (run.ts).
 */
export function quickShapeOfBuilderText(
  text: string,
): { filters: QuickFilter[]; sorts: QuickSort[]; limit?: number } | null {
  const cursor = new QueryCursor(text)
  const count = cursor.token()

  if (count === null || !/^\d+$/.test(count)) {
    return null
  }

  const filters: QuickFilter[] = []
  const sorts: QuickSort[] = []
  let limit: number | undefined
  let clauses = 0

  while (!cursor.done) {
    const clause = cursor.token()

    clauses += 1

    if (clause === 'LIM') {
      const value = Number(cursor.lengthPrefixed() ?? '')

      if (!Number.isSafeInteger(value) || value < 1) {
        return null
      }

      limit = String(value) === DEFAULT_LIMIT ? undefined : value
    } else if (clause === 'WH') {
      const one = cursor.token()
      const field = cursor.lengthPrefixed()
      const op = URL_OPS[cursor.token() ?? '']
      const values = readUrlValues(cursor)
      const filter =
        one === null || field === null || op === undefined || values === null ? null : quickFilterOf(field, op, values)

      if (filter === null) {
        return null
      }

      filters.push(filter)
    } else if (clause === 'ORD') {
      const field = cursor.lengthPrefixed()
      const direction = cursor.token()

      if (field === null || (direction !== 'ASC' && direction !== 'DESC')) {
        return null
      }

      sorts.push({ field, direction: direction === 'DESC' ? 'desc' : 'asc' })
    } else {
      // Counting the results (`COU`) and unknown clauses.
      return null
    }
  }

  if (clauses !== Number(count) || (filters.length === 0 && sorts.length === 0)) {
    return null
  }

  return limit === undefined ? { filters, sorts } : { filters, sorts, limit }
}

/** The operator codes of the URL, reversed (`OP_CODES`). */
const URL_OPS: { [code: string]: QuickOp } = Object.fromEntries(
  Object.entries(OP_CODES).map(([op, code]) => [code, op as QuickOp]),
)

/** One value, or the elements of `ARR|n|…`. Null for a type that a quick query cannot hold. */
function readUrlValues(cursor: QueryCursor): QuickScalar[] | null {
  const type = cursor.token()

  if (type === 'ARR') {
    const size = Number(cursor.token() ?? '')

    if (!Number.isSafeInteger(size) || size < 1) {
      return null
    }

    const items: QuickScalar[] = []

    for (let i = 0; i < size; i += 1) {
      const item = readUrlValues(cursor)

      if (item === null || item.length !== 1 || item[0] === undefined) {
        return null
      }

      items.push(item[0])
    }

    return items
  }

  const quickType = URL_TYPES[type ?? '']
  const text = cursor.lengthPrefixed()

  return quickType === undefined || text === null ? null : [{ type: quickType, text }]
}

/**
 * Makes one quick query condition from the values. The value text has the shape the form saves (`QuickFilter.value` in
 * utils/quickQuery.ts). A single value is its text as it is (null is an empty string). A list joins its elements with
 * commas, and strings are wrapped in double quotes to keep commas and spaces (`splitList` in editorQuery). The elements
 * of a list must all have one type, and an operator that is not a list operator must have exactly one value. Otherwise
 * null.
 */
export function quickFilterOf(field: string, op: QuickOp, values: QuickScalar[]): QuickFilter | null {
  const first = values[0]

  if (field === '' || first === undefined || !values.every((value) => value.type === first.type)) {
    return null
  }

  if (FILTER_OPS[op].arity !== 'list') {
    return values.length === 1 ? { field, op, type: first.type, value: first.type === 'null' ? '' : first.text } : null
  }

  return { field, op, type: first.type, value: values.map(listItemText).join(', ') }
}

function listItemText({ type, text }: QuickScalar): string {
  if (type === 'string') {
    return `"${text.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`
  }

  return type === 'null' ? 'null' : text
}

/**
 * The current query builder URL with its scope unchanged and only `query` replaced. Null without a scope (`scopeName`):
 * with such a URL the query builder leaves the scope empty and runs nothing (measured 2026-09-24). Spaces are written
 * as `%20` (it is not known whether the console's router reads the `+` of `URLSearchParams` as a space).
 *
 * `%` is escaped once more as `%25`: the console decodes `query` one more time and counts the lengths in that text
 * (measured 2026-10-27: `100%` threw while decoding and the console kept the previous query; the escaped text restored
 * `100%`, `d%25e`, the field `a%b` and `50% off` exactly). The length prefixes are counted on the text before escaping.
 */
export function builderUrlWith(here: URL, query: string): URL | null {
  if (!here.searchParams.get('scopeName')) {
    return null
  }

  const next = new URL(here.href)

  next.searchParams.set('view', 'query-view')
  next.searchParams.set('query', query.replace(/%/g, '%25'))
  next.search = next.searchParams.toString().replace(/\+/g, '%20')

  return next
}

/**
 * Turns a quick query into the form query of the editor builder: the source is one collection, and the cards are in the
 * order Where (AND) · Sort · Limit. Without a limit it adds 100, the same as the default text of the console's editor:
 * without a limit a pipeline reads the whole collection (reads are billed). `asked` holds the values of the asked
 * conditions (in order).
 */
export function editorQueryOf(
  query: Pick<QuickQuery, 'filters' | 'sorts' | 'limit'>,
  collection: string,
  asked: string[],
): BuilderQuery {
  const stages: BuilderStage[] = []
  let askedIndex = 0

  if (query.filters.length > 0) {
    stages.push({
      id: newItemId(),
      kind: 'where',
      match: 'all',
      filters: query.filters.map((filter) => {
        const value = filter.ask === true ? (asked[askedIndex++] ?? '') : filter.value

        return { id: newItemId(), field: filter.field, op: filter.op, type: filter.type, value }
      }),
    })
  }

  if (query.sorts.length > 0) {
    stages.push({
      id: newItemId(),
      kind: 'sort',
      orderings: query.sorts.map((sort) => ({ id: newItemId(), field: sort.field, direction: sort.direction })),
    })
  }

  stages.push({ id: newItemId(), kind: 'limit', value: String(query.limit ?? DEFAULT_LIMIT) })

  return { source: { kind: 'collection', path: collection }, stages }
}
