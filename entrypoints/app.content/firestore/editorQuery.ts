// The **builder** of the Enterprise query editor (2026-09-25): the shape of the query the form holds, and the checks it
// goes through before it is turned into editor text.
//
// The builder is a code generator that **only makes** editor text (fourth version, the same day). The editor text is
// the original of the query, and the builder does not read it. The text made by the form goes into the editor only when
// the user clicks `Insert into editor`, and running it is up to the console's own Run button.
//
// **A query is a source plus a list of stages** (fifth version, 2026-09-26). Until the fourth version the sections were
// fixed (filter → sort → offset → limit → fields, or filter → summary when there was a summary). Now one card is one
// stage (`BuilderStage`), and the order of the cards is the order of the text. The console accepted the stages in any
// order and any number of times (measured the same day: `where` after `limit`, two `where`s, `sort` → `offset` →
// `limit` → `sort`, and `where`, `sort` and `limit` after `aggregate`). Stages that need expressions (addFields, select
// with aliases, union, findNearest …) are not in the form; such queries are written in Code (since the fourth version:
// no halfway support).
//
// There are two shapes:
//
// - `BuilderQuery`: exactly what the form holds. Every field holds the **text** the user typed (including partly typed
//   rows and wrong numbers). The form draws this.
// - `CompleteQuery`: only what can be turned into text (`completeQuery`). Cards that cannot become text are dropped,
//   and values carry a type. The side that generates text (editorNative, editorMongo) accepts only this.
//
// What connects the two is the check of each card (`checkStage`): the shape of the text the card will become
// (`complete`, null if it cannot) and its **problems** (`issues`: the reason why the form turns the card red, and why
// Insert goes to the first control instead of inserting). A card that cannot become text always has at least one
// problem.
//
// Both dialects use the same shape. Native mode is the pipeline syntax
// (`db.pipeline().collection(…).where(field(…).equal(…))`), and MongoDB-compatible mode is `db.<collection>.find({…})`
// or `aggregate([…])` (`isFindShape` of editorMongo). The available operators, value types and sample units differ by
// dialect (`opsFor`, `valueTypesFor`, `sampleUnitsFor`).

import type { Messages } from '../../../utils/i18n/messages/en'

/**
 * The editor's dialect: the pipeline syntax of Native mode, or the shell syntax of MongoDB-compatible mode. One per
 * database (`detectEditorDialect` of consoleEditor).
 */
export type EditorDialect = 'native' | 'mongo'

/** Where to read from. Mongo has only a single collection (no collection group, no whole database). */
export type SourceKind = 'collection' | 'collection_group' | 'database'

/**
 * The source. `path` is exactly the text the user typed (including leading and trailing slashes and spaces;
 * `normalizeSourcePath` strips them on the way to the text).
 */
export type BuilderSource = { kind: SourceKind; path: string }

export type FilterOp =
  | 'eq'
  | 'ne'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'in'
  | 'not_in'
  | 'array_contains'
  | 'array_contains_any'
  | 'array_contains_all'
  | 'exists'
  | 'not_exists'
  | 'starts_with'
  | 'ends_with'
  | 'contains'
  | 'regex'

/**
 * The value type. `object_id` exists only in Mongo (`ObjectId("…")`). `timestamp` is `new Date("…")` in Native and
 * `ISODate("…")` in Mongo.
 */
export type ValueType = 'string' | 'number' | 'boolean' | 'null' | 'timestamp' | 'object_id'

export type SortDirection = 'asc' | 'desc'

export type AggregateFn = 'count' | 'sum' | 'avg' | 'min' | 'max'

/**
 * The kind of a stage (card). All of them were run in the console on 2026-09-26 (Native `enerprise-mode`). The stage
 * names in the request were `where`, `sort`, `offset`, `limit`, `select`, `remove_fields`, `aggregate`, `distinct`,
 * `sample` and `unnest`. For Mongo's text, see the header comment of editorMongo.
 */
export type StageKind =
  | 'where'
  | 'sort'
  | 'offset'
  | 'limit'
  | 'select'
  | 'remove'
  | 'summarize'
  | 'distinct'
  | 'sample'
  | 'unnest'

/**
 * The unit of a sample. `percent` exists only in Native (`.sample({ percentage: p })`; Mongo's `$sample` takes only a
 * count).
 */
export type SampleUnit = 'documents' | 'percent'

export type BuilderFilter = {
  id: string
  /** A dotted field path. Native's document ID is `DOCUMENT_ID_FIELD`; Mongo's `_id` is an ordinary field. */
  field: string
  op: FilterOp
  type: ValueType
  /**
   * Exactly the text the user typed. For list operators (`in` and so on) it is comma-separated text (`splitList`).
   * boolean is `'true'` or `'false'`, null ignores it. timestamp is ISO 8601 text (the form shows this value in local
   * time).
   */
  value: string
}

/** One sort row of a Sort card. */
export type BuilderSort = { id: string; field: string; direction: SortDirection }

/** `count` has no field (`field` is ignored). */
export type BuilderAggregate = { id: string; fn: AggregateFn; field: string }

/**
 * One card. `id` is the key that tells cards apart (React's `key`, moving, removing, focus); it does not go into the
 * text. Every field is the text the user typed, and the rows inside a card (conditions, sorts, summaries) have their
 * own `id` too.
 *
 * - `where`: combines the condition rows with AND (`all`) or OR (`any`).
 * - `sort`: sort rows (`orderings`); earlier ones take precedence.
 * - `offset`, `limit`: one number (`value`, the typed text).
 * - `select`, `remove`, `distinct`: field names (pills).
 * - `summarize`: summary rows and the group-by fields (pills).
 * - `sample`: one number and a unit.
 * - `unnest`: the array field, the alias of the element (Native only; in Mongo the element replaces the array field),
 *   and the field for the element index (none when empty).
 */
export type BuilderStage =
  | { id: string; kind: 'where'; match: 'all' | 'any'; filters: BuilderFilter[] }
  | { id: string; kind: 'sort'; orderings: BuilderSort[] }
  | { id: string; kind: 'offset'; value: string }
  | { id: string; kind: 'limit'; value: string }
  | { id: string; kind: 'select'; fields: string[] }
  | { id: string; kind: 'remove'; fields: string[] }
  | { id: string; kind: 'summarize'; aggregates: BuilderAggregate[]; groupBy: string[] }
  | { id: string; kind: 'distinct'; fields: string[] }
  | { id: string; kind: 'sample'; value: string; unit: SampleUnit }
  | { id: string; kind: 'unnest'; field: string; alias: string; indexField: string }

/** A card of that kind. */
export type BuilderStageOf<K extends StageKind> = Extract<BuilderStage, { kind: K }>

/**
 * The form's query: the source and the card list. The per-database session (editorBuilderStore.ts) keeps it in memory.
 * It is not put in storage, because the query is user data.
 */
export type BuilderQuery = { source: BuilderSource; stages: BuilderStage[] }

/**
 * One value that leaves the form. It carries a type and is ready to be turned into text. `number` holds the text the
 * user typed: `1.0` is not changed to `1` (in Mongo that is the difference between Double and Int32).
 */
export type Scalar =
  | { type: 'string'; value: string }
  | { type: 'number'; raw: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'null' }
  | { type: 'timestamp'; iso: string }
  | { type: 'object_id'; hex: string }

/** One condition that will become text (`completeFilter`). The field has its surrounding whitespace stripped. */
export type CompleteFilter = {
  field: string
  op: FilterOp
  /**
   * `[]` for operators without an argument (`exists`, `not_exists`), `[v]` for a single value, one or more for list
   * operators.
   */
  values: Scalar[]
}

/** One summary. The `field` of `count` is `''`. */
export type CompleteAggregate = { fn: AggregateFn; field: string }

/**
 * One card that will become text (`checkStage`). Names have their surrounding whitespace stripped, empty ones and those
 * the dialect cannot use (Mongo's `$…`) are removed, and there are no duplicates. Lists always have at least one item
 * (an empty one keeps the card from becoming text).
 *
 * - The `percent` of `sample` is `fraction`: the text of a number above 0 and up to 1 (`'0.5'`, `'1'`). It is the typed
 *   percent divided by 100, without floating-point error (`percentFraction`).
 * - The `alias` of `unnest` is `''` in Mongo (unused). `indexField` is null when there is none.
 */
export type CompleteStage =
  | { kind: 'where'; match: 'all' | 'any'; filters: CompleteFilter[] }
  | { kind: 'sort'; orderings: { field: string; direction: SortDirection }[] }
  | { kind: 'offset'; count: number }
  | { kind: 'limit'; count: number }
  | { kind: 'select'; fields: string[] }
  | { kind: 'remove'; fields: string[] }
  | { kind: 'summarize'; aggregates: CompleteAggregate[]; groupBy: string[] }
  | { kind: 'distinct'; fields: string[] }
  | { kind: 'sample'; unit: 'documents'; count: number }
  | { kind: 'sample'; unit: 'percent'; fraction: string }
  | { kind: 'unnest'; field: string; alias: string; indexField: string | null }

/** A card of that kind that will become text. */
export type CompleteStageOf<K extends StageKind> = Extract<CompleteStage, { kind: K }>

/** A query that will become text (`completeQuery`): what editorNative and editorMongo accept. */
export type CompleteQuery = {
  /** `path` has its leading and trailing slashes stripped. `''` for `database`. */
  source: BuilderSource
  /**
   * Only the cards that become text, in the order of the form. It may be empty (a query that only reads the source).
   */
  stages: CompleteStage[]
}

/**
 * Native's document ID. It becomes `documentId(field("__name__"))` in conditions and `field("__name__")` in sorts
 * (measured).
 */
export const DOCUMENT_ID_FIELD = '__name__'

/** The ID field of a Mongo document. Treated like an ordinary field. */
export const MONGO_ID_FIELD = '_id'

/**
 * The default text of the console's editor is `.limit(100)` (Native). A new form starts with a Limit card of the same
 * limit. Quick queries (quickQuery/encode.ts) add this too when they have no limit (2026-10-23).
 */
export const DEFAULT_LIMIT = '100'

type OpInfo = {
  /**
   * Whether it takes no value (`none`), one value (`single`) or a list (`list`). The text shown in the form's choices
   * is `builder.op` of the language table (utils/i18n).
   */
  arity: 'none' | 'single' | 'list'
  /** A string operator, so the value is always a string. */
  stringOnly: boolean
}

export const FILTER_OPS: { [op in FilterOp]: OpInfo } = {
  eq: { arity: 'single', stringOnly: false },
  ne: { arity: 'single', stringOnly: false },
  lt: { arity: 'single', stringOnly: false },
  lte: { arity: 'single', stringOnly: false },
  gt: { arity: 'single', stringOnly: false },
  gte: { arity: 'single', stringOnly: false },
  in: { arity: 'list', stringOnly: false },
  not_in: { arity: 'list', stringOnly: false },
  array_contains: { arity: 'single', stringOnly: false },
  array_contains_any: { arity: 'list', stringOnly: false },
  array_contains_all: { arity: 'list', stringOnly: false },
  exists: { arity: 'none', stringOnly: false },
  not_exists: { arity: 'none', stringOnly: false },
  starts_with: { arity: 'single', stringOnly: true },
  ends_with: { arity: 'single', stringOnly: true },
  contains: { arity: 'single', stringOnly: true },
  regex: { arity: 'single', stringOnly: true },
}

const NATIVE_OPS: FilterOp[] = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'not_in',
  'array_contains',
  'array_contains_any',
  'array_contains_all',
  'exists',
  'not_exists',
  'starts_with',
  'ends_with',
  'contains',
  'regex',
]

/**
 * Mongo has no `array_contains` or `array_contains_any`. In Mongo, `{f: v}` on an array means 'one of the elements is
 * v', so `==` already does this, and `$in` works on arrays the same way. As separate operators, they would be two more
 * that generate exactly the same text as `==` and `in`.
 */
const MONGO_OPS: FilterOp[] = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'not_in',
  'array_contains_all',
  'exists',
  'not_exists',
  'starts_with',
  'ends_with',
  'contains',
  'regex',
]

/** The condition operators of the dialect (in the order of the form's choices). */
export function opsFor(dialect: EditorDialect): FilterOp[] {
  return dialect === 'mongo' ? MONGO_OPS : NATIVE_OPS
}

export const VALUE_TYPE_LABELS: { [type in ValueType]: string } = {
  string: 'string',
  number: 'number',
  boolean: 'boolean',
  null: 'null',
  timestamp: 'timestamp',
  object_id: 'ObjectId',
}

/** The value types of the dialect; ObjectId only in Mongo. */
export function valueTypesFor(dialect: EditorDialect): ValueType[] {
  return dialect === 'mongo'
    ? ['string', 'number', 'boolean', 'null', 'timestamp', 'object_id']
    : ['string', 'number', 'boolean', 'null', 'timestamp']
}

/** The source kinds of the dialect; Mongo has only the collection. */
export function sourceKindsFor(dialect: EditorDialect): SourceKind[] {
  return dialect === 'mongo' ? ['collection'] : ['collection', 'collection_group', 'database']
}

export const AGGREGATE_FNS: AggregateFn[] = ['count', 'sum', 'avg', 'min', 'max']

/**
 * The order of the `+ Add stage` menu. It is the same in both dialects: Mongo has text for all ten kinds too (see the
 * header comment of editorMongo). What differs is the fields inside the cards (in Mongo a sample takes only a count,
 * and array unnesting has no alias).
 */
export const STAGE_KINDS: StageKind[] = [
  'where',
  'sort',
  'offset',
  'limit',
  'select',
  'remove',
  'summarize',
  'distinct',
  'sample',
  'unnest',
]

/**
 * The one-line description in the `+ Add stage` menu. The text is in the language table (`builder.stageDescription` of
 * utils/i18n), and for the two kinds whose card differs by dialect (sample, array unnesting) the wording differs too.
 * The card's name (card header and menu) is `builder.stage`, the source kind `builder.sourceKind`, the summary
 * `builder.aggregate`, and the sample unit `builder.unit` (2026-09-27: it follows the console's language).
 */
export function stageDescription(kind: StageKind, dialect: EditorDialect, t: Messages): string {
  if (kind === 'sample' && dialect === 'mongo') {
    return t.builder.stageDescription.sampleMongo
  }

  if (kind === 'unnest' && dialect === 'mongo') {
    return t.builder.stageDescription.unnestMongo
  }

  return t.builder.stageDescription[kind]
}

/**
 * The sample units of the dialect; percent only in Native (`SampleUnit`). The control's text is `builder.unit` of the
 * language table.
 */
export function sampleUnitsFor(dialect: EditorDialect): SampleUnit[] {
  return dialect === 'mongo' ? ['documents'] : ['documents', 'percent']
}

let nextItemId = 0

/**
 * A key that tells one card or row of the form apart. Used only as React's `key` and as a focus target; it does not go
 * into the text. At run time it is reached through `newStage`, `newFilter` and the like. Quick queries
 * (quickQuery/encode.ts) also use it when making cards from their own conditions (2026-10-23).
 */
export function newItemId(): string {
  nextItemId += 1
  return `q${nextItemId}`
}

/** A new condition row, empty (`checkStage` treats a row with neither field nor value as an empty row). */
export function newFilter(): BuilderFilter {
  return { id: newItemId(), field: '', op: 'eq', type: 'string', value: '' }
}

/** A new sort row: the field is empty and the direction ascending. */
export function newOrdering(): BuilderSort {
  return { id: newItemId(), field: '', direction: 'asc' }
}

/**
 * A new summary row: Count (it needs no field, so it becomes text as is; the same row the fourth version's `Summarize`
 * added).
 */
export function newAggregate(): BuilderAggregate {
  return { id: newItemId(), fn: 'count', field: '' }
}

/**
 * A new card added with `+ Add stage`. A card with rows (Where, Sort, Summarize) starts with one row, because focus
 * goes to the first control of a new card. Number fields (Offset, Limit, Sample) are empty (placeholder). An empty
 * field cannot become text, so a new card usually has a problem; when to start painting it red is up to the form.
 */
export function newStage(kind: StageKind): BuilderStage {
  const id = newItemId()

  switch (kind) {
    case 'where':
      return { id, kind, match: 'all', filters: [newFilter()] }
    case 'sort':
      return { id, kind, orderings: [newOrdering()] }
    case 'offset':
    case 'limit':
      return { id, kind, value: '' }
    case 'select':
    case 'remove':
    case 'distinct':
      return { id, kind, fields: [] }
    case 'summarize':
      return { id, kind, aggregates: [newAggregate()], groupBy: [] }
    case 'sample':
      return { id, kind, value: '', unit: 'documents' }
    case 'unnest':
      return { id, kind, field: '', alias: '', indexField: '' }
  }
}

/**
 * A new form: the source (the caller passes the collection the explorer points at; only a suggestion, since the editor
 * stays as it is until an insert) and one `Limit` 100 card. A new object on every call.
 */
export function defaultQuery(sourcePath = ''): BuilderQuery {
  return {
    source: { kind: 'collection', path: sourcePath },
    stages: [{ id: newItemId(), kind: 'limit', value: DEFAULT_LIMIT }],
  }
}

/**
 * Where a card added with `+ Add stage` goes: the end of the list, but **before** the last card if that is a Limit (at
 * the end if the added card is a Limit). A new form starts with one `Limit` 100 card, so when cards were appended at
 * the end, a newly added Where, Sort or Summarize applied only to an arbitrary cut of 100 documents (2026-09-26 review:
 * `.limit(100).where(…)`, and in Mongo it could not be a `find` and went to `aggregate`). The limit stays at the end,
 * where it cuts the result. To put a card after the limit, move it (up and down buttons, or dragging).
 */
export function insertStage(stages: BuilderStage[], stage: BuilderStage): BuilderStage[] {
  const last = stages[stages.length - 1]

  if (last === undefined || last.kind !== 'limit' || stage.kind === 'limit') {
    return [...stages, stage]
  }

  return [...stages.slice(0, -1), stage, last]
}

/**
 * A new list with one card moved to position `to`. `to` is the position **after the move** (0 is the very front); past
 * the end means the end. For an unknown card or no movement, the given list is returned as is (for the up and down
 * buttons `to` is the current position ±1, for drag and drop the place where it was dropped).
 */
export function moveStage(stages: BuilderStage[], id: string, to: number): BuilderStage[] {
  const from = stages.findIndex((stage) => stage.id === id)
  const target = Math.max(0, Math.min(to, stages.length - 1))
  const moved = stages[from]

  if (moved === undefined || target === from) {
    return stages
  }

  const next = stages.filter((stage) => stage.id !== id)
  next.splice(target, 0, moved)

  return next
}

const NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/
const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/
const COUNT_PATTERN = /^\d+$/
const DECIMAL_PATTERN = /^(\d+(\.\d*)?|\.\d+)$/

/**
 * Turns one piece of text into a value of the type. null when it cannot be converted; that row does not go into the
 * text.
 *
 * - string is **not normalized**: surrounding whitespace is part of the value.
 * - number must have the shape of a JS number literal (`1`, `-2.5`, `1e3`, `.5`). The text is normalized to the shape
 *   of a JSON number (`canonicalNumber`: strips `+` and leading zeros, and `.5` becomes `0.5`). `1.0` is not changed to
 *   `1`.
 * - timestamp can be any text `Date` reads. A date-time without a time zone is read as **local time** (the rule of
 *   `Date`). `iso` is always `toISOString()` in UTC.
 */
export function parseScalar(type: ValueType, text: string): Scalar | null {
  switch (type) {
    case 'string':
      return { type, value: text }
    case 'number': {
      const trimmed = text.trim()

      if (!NUMBER_PATTERN.test(trimmed) || !Number.isFinite(Number(trimmed))) {
        return null
      }

      return { type, raw: canonicalNumber(trimmed) }
    }
    case 'boolean': {
      const trimmed = text.trim()

      if (trimmed === 'true' || trimmed === 'false') {
        return { type, value: trimmed === 'true' }
      }

      return null
    }
    case 'null': {
      // INFO: This is called for each element of a list (`in` and so on). If any text were accepted as null, `a, b`
      // would become `[null, null]`, so only an empty element or `null` is accepted. A single-value null row does not
      // come through here (`completeFilter`: that row's value control is hidden and still holds the old value).
      const trimmed = text.trim()
      return trimmed === '' || trimmed === 'null' ? { type } : null
    }
    case 'timestamp': {
      const trimmed = text.trim()

      if (trimmed === '') {
        return null
      }

      const time = Date.parse(trimmed)

      return Number.isFinite(time) ? { type, iso: new Date(time).toISOString() } : null
    }
    case 'object_id': {
      const trimmed = text.trim()

      return OBJECT_ID_PATTERN.test(trimmed) ? { type, hex: trimmed.toLowerCase() } : null
    }
  }
}

/**
 * Turns text that matches `NUMBER_PATTERN` into the shape of a JSON number: strips a leading `+` and the integer part's
 * leading zeros (`007` → `7`), and fills an empty integer or fraction part with `0` (`.5` → `0.5`, `5.` → `5.0`). A
 * number that had a decimal point keeps it (`1.0` stays: a Double in Mongo).
 *
 * INFO: Leading zeros change the value. The editor text `equal(010)` is octal 8 in sloppy JavaScript and a syntax error
 * in strict mode (2026-09-25, fixed while building this). JavaScript accepts `.5` and `5.` but JSON does not, so we
 * avoid shapes that the Mongo server's parser may not accept.
 */
function canonicalNumber(text: string): string {
  const sign = text.startsWith('-') ? '-' : ''
  const unsigned = text.startsWith('-') || text.startsWith('+') ? text.slice(1) : text
  const exponentAt = unsigned.search(/[eE]/)
  const mantissa = exponentAt === -1 ? unsigned : unsigned.slice(0, exponentAt)
  const exponent = exponentAt === -1 ? '' : unsigned.slice(exponentAt)
  const pointAt = mantissa.indexOf('.')
  const integer = (pointAt === -1 ? mantissa : mantissa.slice(0, pointAt)).replace(/^0+/, '') || '0'
  const fraction = pointAt === -1 ? null : mantissa.slice(pointAt + 1) || '0'

  return `${sign}${integer}${fraction === null ? '' : `.${fraction}`}${exponent}`
}

/**
 * Splits the text of a list field into elements: split at commas, with surrounding whitespace stripped from each
 * element. To put a comma or surrounding whitespace into a value, wrap it in double quotes (`"a, b", c` →
 * `['a, b', 'c']`; inside quotes `\"` and `\\` stand for those characters). null when a quote is not closed or more
 * text follows the closing quote. Empty text is `[]`.
 */
export function splitList(text: string): string[] | null {
  const items: string[] = []
  let i = 0

  const skipSpaces = () => {
    while (i < text.length && /\s/.test(text.charAt(i))) {
      i++
    }
  }

  skipSpaces()

  if (i >= text.length) {
    return []
  }

  for (;;) {
    skipSpaces()

    if (text[i] === '"') {
      i++
      let item = ''
      let closed = false

      while (i < text.length) {
        const ch = text[i]

        if (ch === '\\' && i + 1 < text.length) {
          item += text[i + 1]
          i += 2
          continue
        }

        if (ch === '"') {
          closed = true
          i++
          break
        }

        item += ch
        i++
      }

      if (!closed) {
        return null
      }

      items.push(item)
      skipSpaces()

      if (i < text.length && text[i] !== ',') {
        return null
      }
    } else {
      const start = i

      while (i < text.length && text[i] !== ',') {
        i++
      }

      const item = text.slice(start, i).trim()

      // INFO: An unquoted empty element at the end (`a, b,`) is dropped. This prevents `equalAny(["a", "b", ""])` from
      // being written to the editor between typing the comma and typing the next value. To include an empty string as
      // an element, write `""`. An empty element in the middle (`a,,b`) stays.
      if (!(item === '' && i >= text.length && items.length > 0)) {
        items.push(item)
      }
    }

    if (i >= text.length) {
      return items
    }

    // INFO: Here text[i] is a comma.
    i++
  }
}

/**
 * The reverse of `splitList`. Wraps an element in double quotes when it contains a comma, a quote or a backslash, has
 * surrounding whitespace, or is empty.
 */
export function joinList(items: string[]): string {
  return items.map((item) => (needsQuotes(item) ? quoteItem(item) : item)).join(', ')
}

function needsQuotes(item: string): boolean {
  return item === '' || item.trim() !== item || item.includes(',') || item.includes('"') || item.includes('\\')
}

function quoteItem(item: string): string {
  let quoted = '"'

  for (const ch of item) {
    quoted += ch === '"' || ch === '\\' ? `\\${ch}` : ch
  }

  return `${quoted}"`
}

/**
 * Turns one condition row into values. null for an unusable row: the field is empty, the value cannot be read as that
 * type, the list is empty, or the dialect does not have the operator or type. String operators (`starts_with` and so
 * on) ignore the type and read the value as a string.
 *
 * @internal Exported for tests only (at run time it is reached through `checkStage` and `filterIssue`).
 */
export function completeFilter(filter: BuilderFilter, dialect: EditorDialect): CompleteFilter | null {
  const field = filter.field.trim()

  if (field === '' || !opsFor(dialect).includes(filter.op) || !isFieldNameFor(field, dialect)) {
    return null
  }

  const info = FILTER_OPS[filter.op]

  if (info.arity === 'none') {
    return { field, op: filter.op, values: [] }
  }

  const type: ValueType = info.stringOnly ? 'string' : filter.type

  if (!valueTypesFor(dialect).includes(type)) {
    return null
  }

  if (info.arity === 'single') {
    // INFO: In a single-value null row the value control is hidden and only `null` is shown. But the control still
    // holds the value from before the type change (`retype` deliberately does not clear it, so that switching back
    // restores it). Trying to read that text as null dropped the whole row for `abc`: the form showed `status == null`
    // while the editor had no condition (2026-09-25 review). So the value control is ignored.
    const value = type === 'null' ? ({ type: 'null' } as const) : parseScalar(type, filter.value)
    return value === null ? null : { field, op: filter.op, values: [value] }
  }

  const items = splitList(filter.value)

  if (items === null || items.length === 0) {
    return null
  }

  const values: Scalar[] = []

  for (const item of items) {
    const value = parseScalar(type, item)

    if (value === null) {
      return null
    }

    values.push(value)
  }

  return { field, op: filter.op, values }
}

/**
 * Whether this can be used as a field name in the dialect. In Mongo a key that starts with `$` is an operator, not a
 * field: the console rejects `{ "$x": 1 }` or gives it a different meaning, and `"$" + field` in `$group` becomes
 * `"$$x"` (a variable). The form marks controls by this rule.
 */
export function isFieldNameFor(field: string, dialect: EditorDialect): boolean {
  return !(dialect === 'mongo' && field.startsWith('$'))
}

/** Which part of a condition row is missing. The form marks that control. null when the row is complete. */
export function filterIssue(filter: BuilderFilter, dialect: EditorDialect): 'field' | 'value' | null {
  const field = filter.field.trim()

  if (field === '' || !isFieldNameFor(field, dialect)) {
    return 'field'
  }

  return completeFilter(filter, dialect) === null ? 'value' : null
}

/**
 * A safe integer of 0 or more. A number beyond the safe integers does not go into the text, and in the form it is a
 * wrong field too.
 */
function readCount(text: string): number | null {
  const trimmed = text.trim()

  if (!COUNT_PATTERN.test(trimmed)) {
    return null
  }

  const value = Number(trimmed)

  return Number.isSafeInteger(value) ? value : null
}

/**
 * The text of the sample percent field → the text of a ratio above 0 and up to 1 (`'50'` → `'0.5'`, `'100'` → `'1'`,
 * `'12.5'` → `'0.125'`). null when unusable: not a decimal number (exponents and signs are not accepted), 0 or less, or
 * above 100.
 *
 * Instead of dividing as numbers, the decimal point is moved by two places, because `12.3 / 100` is
 * `0.12300000000000001`. The docs say the ratio is 0.0–1.0 (firebase.google.com/docs/firestore/pipelines/stages/sample,
 * 2026-09-26). The value that was run in the console is `0.5`.
 *
 * @internal Exported for tests only (at run time it is reached through `checkStage`).
 */
export function percentFraction(text: string): string | null {
  const trimmed = text.trim()

  if (!DECIMAL_PATTERN.test(trimmed)) {
    return null
  }

  const pointAt = trimmed.indexOf('.')
  const integer = (pointAt === -1 ? trimmed : trimmed.slice(0, pointAt)).replace(/^0+/, '').padStart(2, '0')
  const decimals = pointAt === -1 ? '' : trimmed.slice(pointAt + 1)
  const whole = integer.slice(0, -2).replace(/^0+/, '')
  const fraction = `${integer.slice(-2)}${decimals}`.replace(/0+$/, '')

  if (whole === '' && fraction === '') {
    return null
  }

  if (whole !== '' && (whole !== '1' || fraction !== '')) {
    return null
  }

  return fraction === '' ? whole : `0.${fraction}`
}

/** Turns a source path into the shape `a/b/c`: strips leading and trailing slashes and whitespace. */
export function normalizeSourcePath(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '')
}

/**
 * What is wrong with the source control. null when it is usable.
 *
 * - `empty`: there is no collection name.
 * - `empty_segment`: the path has an empty segment (`a//b`).
 * - `document_path`: a Native collection path has an even number of segments. That is a document path, and the console
 *   rejects it (`.collection("fx_basic/b1")`).
 * - `collection_id`: a Native collection group contains `/`. A group is a single collection ID, not a path.
 *
 * Mongo looks only at the name: a name containing `/` is written as is, and rejecting it is up to the server
 * (`collectionCode` of editorMongo).
 */
export function sourceIssue(
  source: BuilderSource,
  dialect: EditorDialect,
): 'empty' | 'empty_segment' | 'document_path' | 'collection_id' | null {
  const kind = sourceKindOf(source.kind, dialect)

  if (kind === 'database') {
    return null
  }

  const path = normalizeSourcePath(source.path)

  if (path === '') {
    return 'empty'
  }

  if (dialect === 'mongo') {
    return null
  }

  if (kind === 'collection_group') {
    return path.includes('/') ? 'collection_id' : null
  }

  const segments = path.split('/')

  if (segments.includes('')) {
    return 'empty_segment'
  }

  return segments.length % 2 === 0 ? 'document_path' : null
}

/** A source kind the dialect does not have is read as a collection. */
function sourceKindOf(kind: SourceKind, dialect: EditorDialect): SourceKind {
  return sourceKindsFor(dialect).includes(kind) ? kind : 'collection'
}

// ── The check of each card ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The reason for a problem. The form uses it to choose the short note inside the card.
 *
 * - `missing`: the control is empty (no field picked, no number typed, no pills, no rows).
 * - `invalid`: something was typed but cannot be read (the value is not of that type, the number is out of range, the
 *   dialect does not have the operator or type).
 * - `dollar_name`: in Mongo, a name that starts with `$` (`isFieldNameFor`).
 * - `unsupported`: something the dialect does not have (a percent sample in Mongo).
 */
export type IssueReason = 'missing' | 'invalid' | 'dollar_name' | 'unsupported'

/**
 * One problem of a card: which control (`control`) and why. For a control in a row of a card with rows, it carries that
 * row's `rowId`. When there are problems, Insert does not insert but focuses the control of the first problem in list
 * order (the fourth version's rule as is: if anything is left out of the text, do not insert).
 *
 * - `filter_field`, `filter_value`: a condition row of Where.
 * - `sort_field`: a sort row of Sort.
 * - `aggregate_field`: a summary row of Summarize (summaries other than Count need a field).
 * - `add_row`: a Where, Sort or Summarize with no rows; the control is that card's add row button.
 * - `group_by`: the group-by fields of Summarize (pills). `fields`: the pills of Select, Remove and Distinct.
 * - `value`: the number of Offset, Limit and Sample. `sample_unit`: the unit of Sample.
 * - `unnest_field`, `unnest_alias`, `unnest_index`: the three controls of Unnest.
 */
export type StageIssue =
  | {
      control: 'filter_field' | 'filter_value' | 'sort_field' | 'aggregate_field'
      rowId: string
      reason: IssueReason
    }
  | {
      control:
        | 'add_row'
        | 'group_by'
        | 'fields'
        | 'value'
        | 'sample_unit'
        | 'unnest_field'
        | 'unnest_alias'
        | 'unnest_index'
      reason: IssueReason
    }

/** The check of one card (`checkStage`). */
export type StageCheck = { complete: CompleteStage | null; issues: StageIssue[] }

/**
 * The check of one card. `complete` is the shape of the text the card will become, or null if it cannot; such a card is
 * **dropped** from the preview and the inserted text (`completeQuery`). `issues` is in the order of the controls inside
 * the card (row order, and within a row field → value). When `complete` is null there is always at least one problem.
 * The reverse does not hold: a card with only some wrong rows becomes text from the remaining rows (as in the fourth
 * version, only the wrong rows are dropped) and has problems too.
 *
 * Rules per card (fifth version: 'cards that cannot become text'):
 *
 * - Where: `completeFilter` for each condition row. An **empty row** (neither field nor value: a row just added) is
 *   ignored when another row becomes text. A row where something was typed but is wrong is a problem. The card is
 *   dropped when no row becomes text.
 * - Sort: a row with an empty field is like an empty row of Where. Mongo's `$` names are problems. Dropped when no row
 *   becomes text.
 * - Summarize: Count always works. Other summaries need a field (without one, that row is a problem). Dropped when no
 *   summary works. A `$` name among the group-by fields is a problem, and only that pill is dropped.
 * - Select, Remove, Distinct: dropped when there are no pills. A pill with a `$` name is a problem, and only that pill
 *   is dropped.
 * - Offset: an integer of 0 or more. Limit: an integer of 1 or more (Mongo's `.limit(0)` means 'no limit' and
 *   `$limit: 0` is an error, so neither means the form's 'at most 0'. In Native 0 has no use either, so it is blocked
 *   too). Sample: the count is an integer of 1 or more, the percent is above 0 and up to 100 (Native only). Dropped
 *   when empty or wrong.
 * - Unnest: needs an array field, and in Native an alias too. An empty element index field means there is none. If any
 *   one of them is wrong, the whole card is dropped (it has no separate rows, so there is no partial text).
 */
export function checkStage(stage: BuilderStage, dialect: EditorDialect): StageCheck {
  switch (stage.kind) {
    case 'where':
      return checkWhere(stage, dialect)
    case 'sort':
      return checkSort(stage, dialect)
    case 'offset':
    case 'limit': {
      const count = countAtLeast(stage.value, stage.kind === 'limit' ? 1 : 0)

      return typeof count === 'number'
        ? { complete: { kind: stage.kind, count }, issues: [] }
        : { complete: null, issues: [{ control: 'value', reason: count }] }
    }
    case 'select':
    case 'remove':
    case 'distinct':
      return checkNames(stage, dialect)
    case 'summarize':
      return checkSummarize(stage, dialect)
    case 'sample':
      return checkSample(stage, dialect)
    case 'unnest':
      return checkUnnest(stage, dialect)
  }
}

/**
 * The check of each card in list order (`checkStage`). The form uses it to paint the cards and count the dropped ones,
 * and Insert uses it to go to the first problem.
 */
export function checkStages(stages: BuilderStage[], dialect: EditorDialect): ({ id: string } & StageCheck)[] {
  return stages.map((stage) => ({ id: stage.id, ...checkStage(stage, dialect) }))
}

/**
 * The form → a query that can be turned into text. null when the source is unusable (`sourceIssue`: there is no
 * collection name, or it is a document path); then the preview has no text and `Insert into editor` cannot be clicked.
 * Cards that cannot become text (`complete` of `checkStage` is null) are dropped, and the rest keep the order of the
 * form.
 */
export function completeQuery(query: BuilderQuery, dialect: EditorDialect): CompleteQuery | null {
  if (sourceIssue(query.source, dialect) !== null) {
    return null
  }

  const kind = sourceKindOf(query.source.kind, dialect)
  const path = kind === 'database' ? '' : normalizeSourcePath(query.source.path)
  const stages: CompleteStage[] = []

  for (const stage of query.stages) {
    const { complete } = checkStage(stage, dialect)

    if (complete !== null) {
      stages.push(complete)
    }
  }

  return { source: { kind, path }, stages }
}

/**
 * A condition row with neither field nor value: a row just added. It is plainly an empty row, so it does not block
 * anything when another row becomes text (as in the fourth version).
 */
function isBlankFilter(filter: BuilderFilter): boolean {
  return filter.field.trim() === '' && filter.value.trim() === ''
}

function checkWhere(stage: BuilderStageOf<'where'>, dialect: EditorDialect): StageCheck {
  const filters: CompleteFilter[] = []
  const issues: StageIssue[] = []

  for (const filter of stage.filters) {
    const complete = completeFilter(filter, dialect)

    if (complete !== null) {
      filters.push(complete)
    } else if (!isBlankFilter(filter)) {
      issues.push(
        filterIssue(filter, dialect) === 'field'
          ? { control: 'filter_field', rowId: filter.id, reason: nameReason(filter.field) }
          : { control: 'filter_value', rowId: filter.id, reason: valueReason(filter, dialect) },
      )
    }
  }

  if (filters.length > 0) {
    return { complete: { kind: 'where', match: stage.match, filters }, issues }
  }

  if (issues.length === 0) {
    const [first] = stage.filters

    issues.push(
      first === undefined
        ? { control: 'add_row', reason: 'missing' }
        : { control: 'filter_field', rowId: first.id, reason: 'missing' },
    )
  }

  return { complete: null, issues }
}

function checkSort(stage: BuilderStageOf<'sort'>, dialect: EditorDialect): StageCheck {
  const orderings: CompleteStageOf<'sort'>['orderings'] = []
  const issues: StageIssue[] = []

  for (const item of stage.orderings) {
    const field = item.field.trim()

    if (field === '') {
      continue
    }

    if (isFieldNameFor(field, dialect)) {
      orderings.push({ field, direction: item.direction })
    } else {
      issues.push({ control: 'sort_field', rowId: item.id, reason: 'dollar_name' })
    }
  }

  if (orderings.length > 0) {
    return { complete: { kind: 'sort', orderings }, issues }
  }

  if (issues.length === 0) {
    const [first] = stage.orderings

    issues.push(
      first === undefined
        ? { control: 'add_row', reason: 'missing' }
        : { control: 'sort_field', rowId: first.id, reason: 'missing' },
    )
  }

  return { complete: null, issues }
}

function checkSummarize(stage: BuilderStageOf<'summarize'>, dialect: EditorDialect): StageCheck {
  const aggregates: CompleteAggregate[] = []
  const issues: StageIssue[] = []

  for (const aggregate of stage.aggregates) {
    const field = aggregate.field.trim()

    if (aggregate.fn === 'count') {
      aggregates.push({ fn: 'count', field: '' })
    } else if (field !== '' && isFieldNameFor(field, dialect)) {
      aggregates.push({ fn: aggregate.fn, field })
    } else {
      issues.push({ control: 'aggregate_field', rowId: aggregate.id, reason: nameReason(field) })
    }
  }

  if (stage.aggregates.length === 0) {
    issues.push({ control: 'add_row', reason: 'missing' })
  }

  const groups = usableNames(stage.groupBy, dialect)

  if (groups.hasBad) {
    issues.push({ control: 'group_by', reason: 'dollar_name' })
  }

  return {
    complete: aggregates.length === 0 ? null : { kind: 'summarize', aggregates, groupBy: groups.names },
    issues,
  }
}

function checkNames(stage: BuilderStageOf<'select' | 'remove' | 'distinct'>, dialect: EditorDialect): StageCheck {
  const { names, hasBad } = usableNames(stage.fields, dialect)
  const issues: StageIssue[] =
    names.length === 0 || hasBad ? [{ control: 'fields', reason: hasBad ? 'dollar_name' : 'missing' }] : []

  return { complete: names.length === 0 ? null : { kind: stage.kind, fields: names }, issues }
}

function checkSample(stage: BuilderStageOf<'sample'>, dialect: EditorDialect): StageCheck {
  const isEmpty = stage.value.trim() === ''

  if (stage.unit === 'percent') {
    const fraction = percentFraction(stage.value)
    const issues: StageIssue[] = []

    if (fraction === null) {
      issues.push({ control: 'value', reason: isEmpty ? 'missing' : 'invalid' })
    }

    // INFO: Mongo's `$sample` takes only a count. A percent card made while the dialect was taken as Native can end up
    // in a form drawn as Mongo (the first run tells the dialect), and silently reading it as a count would turn 50%
    // into 50 documents. So make it a problem and point to the unit control.
    if (dialect === 'mongo') {
      issues.push({ control: 'sample_unit', reason: 'unsupported' })
    }

    return issues.length === 0 && fraction !== null
      ? { complete: { kind: 'sample', unit: 'percent', fraction }, issues }
      : { complete: null, issues }
  }

  const count = countAtLeast(stage.value, 1)

  return typeof count === 'number'
    ? { complete: { kind: 'sample', unit: 'documents', count }, issues: [] }
    : { complete: null, issues: [{ control: 'value', reason: count }] }
}

function checkUnnest(stage: BuilderStageOf<'unnest'>, dialect: EditorDialect): StageCheck {
  const field = stage.field.trim()
  const alias = stage.alias.trim()
  const indexField = stage.indexField.trim()
  const issues: StageIssue[] = []

  if (field === '' || !isFieldNameFor(field, dialect)) {
    issues.push({ control: 'unnest_field', reason: nameReason(field) })
  }

  if (dialect === 'native' && alias === '') {
    issues.push({ control: 'unnest_alias', reason: 'missing' })
  }

  // INFO: The name in Mongo's `includeArrayIndex` is a field name too; if it starts with `$`, the server rejects it (a
  // MongoDB rule).
  if (indexField !== '' && !isFieldNameFor(indexField, dialect)) {
    issues.push({ control: 'unnest_index', reason: 'dollar_name' })
  }

  if (issues.length > 0) {
    return { complete: null, issues }
  }

  return {
    complete: {
      kind: 'unnest',
      field,
      alias: dialect === 'mongo' ? '' : alias,
      indexField: indexField === '' ? null : indexField,
    },
    issues,
  }
}

/** A number field: the number if it is a safe integer of `min` or more, `missing` if empty, otherwise `invalid`. */
function countAtLeast(text: string, min: number): number | IssueReason {
  if (text.trim() === '') {
    return 'missing'
  }

  const count = readCount(text)

  return count === null || count < min ? 'invalid' : count
}

/**
 * The reason a condition row with a good field cannot become text (`filterIssue` is `value`). If the dialect has the
 * operator and type and the value control is empty, it is `missing`: a row whose field was just picked and whose value
 * is not typed yet (number, list, time and ObjectId fields). The form turns an empty control red only after it has been
 * left (2026-09-26 review: with `invalid`, the card turned red the moment a field was picked). If something was typed
 * but cannot be read, or the dialect does not have the operator or type (the dialect changed), it is `invalid`.
 */
function valueReason(filter: BuilderFilter, dialect: EditorDialect): IssueReason {
  const info = FILTER_OPS[filter.op]
  const isSupported =
    opsFor(dialect).includes(filter.op) && (info.stringOnly || valueTypesFor(dialect).includes(filter.type))

  return isSupported && filter.value.trim() === '' ? 'missing' : 'invalid'
}

/**
 * The reason for a wrong name control: `missing` when empty, otherwise (rejected by `isFieldNameFor`) `dollar_name`.
 */
function nameReason(name: string): IssueReason {
  return name.trim() === '' ? 'missing' : 'dollar_name'
}

/**
 * A pill list → the names used in the text. Strips surrounding whitespace, drops empty ones, and keeps only the first
 * of duplicates. Names the dialect cannot use (Mongo's `$…`) are left out and reported with `hasBad`; those pills are
 * red in the form.
 */
function usableNames(items: string[], dialect: EditorDialect): { names: string[]; hasBad: boolean } {
  const names: string[] = []
  let hasBad = false

  for (const item of items) {
    const name = item.trim()

    if (name === '') {
      continue
    }

    if (!isFieldNameFor(name, dialect)) {
      hasBad = true
    } else if (!names.includes(name)) {
      names.push(name)
    }
  }

  return { names, hasBad }
}

// ── Names of the result columns, shared by editorNative, editorMongo and pipelineShape ─────────────────────────

/**
 * The names of the summary columns, in the form `count`, `sum_qty`, `avg_price`. In the field name, anything other than
 * letters, digits and underscores becomes an underscore. When the same name comes again, `_2`, `_3` is added.
 *
 * INFO: The name with the number can collide too: with two sums of `x` and one of `x_2`, the second and third were both
 * `sum_x_2` (the console rejects two columns of the same name). So collect the names already used and count up to a
 * free number (2026-09-25, fixed while building this).
 */
export function aggregateAliases(aggregates: CompleteAggregate[], reserved: string[] = []): string[] {
  // INFO: `reserved` holds the other column names that appear alongside in the result: the group-by fields in Native
  // (the group columns become fields of the result), and `_id` in Mongo. A summary of the same name avoids them with a
  // number (grouping by `count`, plus Count).
  const used = new Set<string>(reserved)
  const aliases: string[] = []

  for (const aggregate of aggregates) {
    // INFO: Unicode letters and digits are kept. Before this, the sum of a field with a two-syllable Korean name became
    // `sum___` (2026-09-25 review).
    const base =
      aggregate.fn === 'count' ? 'count' : `${aggregate.fn}_${aggregate.field.replace(/[^\p{L}\p{N}_]/gu, '_')}`
    let alias = base

    for (let n = 2; used.has(alias); n++) {
      alias = `${base}_${n}`
    }

    used.add(alias)
    aliases.push(alias)
  }

  return aliases
}

/**
 * The keys of the `_id` object of Mongo's `$group`, used when there are two or more group-by fields
 * (`{ "_id": { "a": "$a", "b_c": "$b.c" } }`). The keys of that object cannot contain dots, so dots become underscores,
 * and on a collision `_2`, `_3` is added. The field in the result is `_id.<key>` (pipelineShape uses the same keys).
 */
export function mongoGroupKeys(fields: string[]): string[] {
  const used = new Set<string>()
  const keys: string[] = []

  for (const field of fields) {
    const base = field.replaceAll('.', '_')
    let key = base

    for (let n = 2; used.has(key); n++) {
      key = `${base}_${n}`
    }

    used.add(key)
    keys.push(key)
  }

  return keys
}

// ── Writing string literals, shared by editorNative and editorMongo ────────────────────────────────────────────

/**
 * Characters that are invisible in the editor or drawn as something else. CodeMirror's special character display
 * (`highlightSpecialChars`) draws them as a placeholder (a single dot), so the text the user sees in the editor would
 * differ from the text of the query, and the read-back after writing (`writeEditorText` of consoleEditor) could not
 * recover the original text either. JSON.stringify escapes only C0 control characters and lone surrogates, so the rest
 * are written here as `\uXXXX`, which both JavaScript and JSON read with the same meaning.
 */
const INVISIBLE_RANGES: [from: number, to: number][] = [
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffc],
]

function isInvisible(code: number): boolean {
  return INVISIBLE_RANGES.some(([from, to]) => code >= from && code <= to)
}

/**
 * Text → a double-quoted string literal. It is `JSON.stringify` plus escapes for invisible characters, so it is valid
 * JSON too (in Mongo mode the server's parser reads the text; see the header comment of editorMongo).
 */
export function jsString(text: string): string {
  let literal = ''

  for (const ch of JSON.stringify(text)) {
    const code = ch.codePointAt(0) ?? 0
    literal += isInvisible(code) ? `\\u${code.toString(16).padStart(4, '0')}` : ch
  }

  return literal
}
