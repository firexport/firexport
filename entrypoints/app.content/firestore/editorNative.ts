// The **Native mode** text of the query editor builder (2026-09-25): the pipeline syntax.
//
// `nativeCode` turns the form's query (`CompleteQuery`) into editor text. The builder only generates text and never
// reads it (see the header comment of editorQuery.ts; the reading side was removed in the fourth version).
//
// Every fragment of the generated text **was run in the console** (Chrome 153, Korean console, the Native database
// `enerprise-mode` of `firexport-test`). 2026-09-25: `db.pipeline().collection("a/b/c")`, `.collectionGroup("id")`,
// `.database()`, chaining several `.where(…)`, `or(a, b)`, `and(a, b)`, `not(field("x").exists())`, `.equal`,
// `.notEqual`, `.lessThan`, `.lessThanOrEqual`, `.greaterThan`, `.greaterThanOrEqual`, `.equalAny([…])`,
// `.notEqualAny([…])`, `.arrayContains`, `.arrayContainsAny([…])`, `.arrayContainsAll([…])`, `.startsWith`,
// `.endsWith`, `.stringContains`, `.regexContains`, the document ID condition
// `documentId(field("__name__")).equal("b4")`, `.sort(field("qty").descending(), field("__name__").ascending())`,
// `.offset(n)`, `.limit(n)`, `.select("__name__", "qty")`,
// `.aggregate(countAll().as("count"), sum(field("qty")).as(…))` and the `{ accumulators: […], groups: ["active"] }`
// form, and the value `new Date("…Z")`. 2026-09-26 (the stage list of the fifth version): `.removeFields("a", "b")`
// (the request's stage is `remove_fields`), `.distinct("a", "b")`, `.sample(2)` (stage `sample [2, "documents"]`),
// `.sample({ percentage: 0.5 })` (`[0.5, "percent"]`), `.unnest(field("f_array").as("item"))`,
// `.unnest(field("f_array").as("item"), "idx")` (option `index_field`), and chaining stages **in any order any number
// of times** (`where` after `limit`, two `where`s, `sort` → `offset` → `limit` → `sort`, and `where`, `sort` and
// `limit` after `aggregate`). What the console **did not accept**: `db.doc(…)`, `db.collection(…).doc(…)` and
// `documentId()` without an argument, which is why the document ID is always written `documentId(field("__name__"))`.
//
// One card is one method. Only a match-all (all) Where becomes one `.where(…)` line per condition (as in the fourth
// version; chained `.where` means AND). The order of the stages is the order of the form's cards. `.select` starts with
// `"__name__"`: without it, the document name (ID) column disappears from the result table (measured 2026-09-25). If
// the user added `__name__` as a pill, its place is kept.

import { DOCUMENT_ID_FIELD, FILTER_OPS, aggregateAliases, jsString } from './editorQuery'
import type {
  AggregateFn,
  CompleteFilter,
  CompleteQuery,
  CompleteStage,
  CompleteStageOf,
  FilterOp,
  Scalar,
} from './editorQuery'

/** Operator → condition method. `not_exists` is not here because it is `not(… .exists())`. */
const OP_METHODS: { [op in Exclude<FilterOp, 'not_exists'>]: string } = {
  eq: 'equal',
  ne: 'notEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  in: 'equalAny',
  not_in: 'notEqualAny',
  array_contains: 'arrayContains',
  array_contains_any: 'arrayContainsAny',
  array_contains_all: 'arrayContainsAll',
  exists: 'exists',
  starts_with: 'startsWith',
  ends_with: 'endsWith',
  contains: 'stringContains',
  regex: 'regexContains',
}

/** Summary function → pipeline function (`count` is `countAll()`). */
const AGGREGATE_FUNCTIONS: { [fn in Exclude<AggregateFn, 'count'>]: string } = {
  sum: 'sum',
  avg: 'average',
  min: 'minimum',
  max: 'maximum',
}

const quote = jsString

/**
 * The form's query → editor text. One stage per line, indented by two from the second line on. There is no `;` and no
 * line break at the end.
 */
export function nativeCode(query: CompleteQuery): string {
  const lines = ['db.pipeline()', `  ${sourceCode(query.source)}`]

  for (const stage of query.stages) {
    for (const call of stageCalls(stage)) {
      lines.push(`  ${call}`)
    }
  }

  return lines.join('\n')
}

function sourceCode(source: CompleteQuery['source']): string {
  switch (source.kind) {
    case 'collection':
      return `.collection(${quote(source.path)})`
    case 'collection_group':
      return `.collectionGroup(${quote(source.path)})`
    case 'database':
      return '.database()'
  }
}

/**
 * The method calls of one card. Only a match-all Where has several. Each card kind has its own function, so if the
 * console rejects one, only that function needs fixing.
 */
function stageCalls(stage: CompleteStage): string[] {
  switch (stage.kind) {
    case 'where':
      return whereCalls(stage)
    case 'sort':
      return [sortCall(stage)]
    case 'offset':
      return [`.offset(${stage.count})`]
    case 'limit':
      return [`.limit(${stage.count})`]
    case 'select':
      return [selectCall(stage)]
    case 'remove':
      return [`.removeFields(${stage.fields.map(quote).join(', ')})`]
    case 'summarize':
      return [`.aggregate(${aggregateArguments(stage)})`]
    case 'distinct':
      return [`.distinct(${stage.fields.map(quote).join(', ')})`]
    case 'sample':
      return [sampleCall(stage)]
    case 'unnest':
      return [unnestCall(stage)]
  }
}

/**
 * Match all (all) is `.where(c)` per condition; match any (any) is a single `.where(or(a, b))` when there are two or
 * more conditions. With one condition the two are the same.
 */
function whereCalls(stage: CompleteStageOf<'where'>): string[] {
  const conditions = stage.filters.map(conditionCode)

  if (stage.match === 'any' && conditions.length >= 2) {
    return [`.where(or(${conditions.join(', ')}))`]
  }

  return conditions.map((condition) => `.where(${condition})`)
}

function sortCall(stage: CompleteStageOf<'sort'>): string {
  const orderings = stage.orderings.map(
    (item) => `field(${quote(item.field)}).${item.direction === 'asc' ? 'ascending' : 'descending'}()`,
  )

  return `.sort(${orderings.join(', ')})`
}

function selectCall(stage: CompleteStageOf<'select'>): string {
  const fields = stage.fields.includes(DOCUMENT_ID_FIELD) ? stage.fields : [DOCUMENT_ID_FIELD, ...stage.fields]

  return `.select(${fields.map(quote).join(', ')})`
}

/**
 * A count is `.sample(n)`, a ratio `.sample({ percentage: p })`; both are shapes that were run (see the header
 * comment).
 */
function sampleCall(stage: CompleteStageOf<'sample'>): string {
  return stage.unit === 'percent' ? `.sample({ percentage: ${stage.fraction} })` : `.sample(${stage.count})`
}

/**
 * `.unnest(field("arr").as("item"))`, with `"idx"` as the second argument when there is an element index. The result
 * keeps the document name and the original array field as they are (measured).
 *
 * INFO: A card made in Mongo (alias `''`) never gets here: Native's `checkStage` drops the card when the alias is
 * empty.
 */
function unnestCall(stage: CompleteStageOf<'unnest'>): string {
  const selectable = `field(${quote(stage.field)}).as(${quote(stage.alias)})`

  return stage.indexField === null ? `.unnest(${selectable})` : `.unnest(${selectable}, ${quote(stage.indexField)})`
}

function conditionCode(filter: CompleteFilter): string {
  const subject =
    filter.field === DOCUMENT_ID_FIELD
      ? `documentId(field(${quote(DOCUMENT_ID_FIELD)}))`
      : `field(${quote(filter.field)})`

  if (filter.op === 'not_exists') {
    return `not(${subject}.exists())`
  }

  const method = OP_METHODS[filter.op]

  switch (FILTER_OPS[filter.op].arity) {
    case 'none':
      return `${subject}.${method}()`
    case 'single':
      return `${subject}.${method}(${scalarCode(filter.values[0] ?? { type: 'null' })})`
    case 'list':
      return `${subject}.${method}([${filter.values.map(scalarCode).join(', ')}])`
  }
}

function scalarCode(scalar: Scalar): string {
  switch (scalar.type) {
    case 'string':
      return quote(scalar.value)
    case 'number':
      return scalar.raw
    case 'boolean':
      return scalar.value ? 'true' : 'false'
    case 'null':
      return 'null'
    case 'timestamp':
      return `new Date(${quote(isoText(scalar.iso))})`
    case 'object_id':
      // INFO: Native has no ObjectId. `completeFilter` filters this type out for Native, so it never gets here. If it
      // did, we would not silently change it to another value but write text the console rejects (a visible error is
      // better than quietly widening the result).
      return `ObjectId(${quote(scalar.hex)})`
  }
}

/**
 * `2026-08-25T00:00:00.000Z` → `2026-08-25T00:00:00Z`. This is the shape that was run in the console, and it reads as
 * the same time.
 */
function isoText(iso: string): string {
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso
}

/**
 * Without group-by fields the summaries are listed as arguments; with them, `{ accumulators: […], groups: […] }` (both
 * shapes were run).
 */
function aggregateArguments(stage: CompleteStageOf<'summarize'>): string {
  const aliases = aggregateAliases(stage.aggregates, stage.groupBy)
  const accumulators = stage.aggregates.map((aggregate, index) => {
    const expression =
      aggregate.fn === 'count' ? 'countAll()' : `${AGGREGATE_FUNCTIONS[aggregate.fn]}(field(${quote(aggregate.field)}))`

    return `${expression}.as(${quote(aliases[index] ?? aggregate.fn)})`
  })

  if (stage.groupBy.length === 0) {
    return accumulators.join(', ')
  }

  return `{ accumulators: [${accumulators.join(', ')}], groups: [${stage.groupBy.map(quote).join(', ')}] }`
}
