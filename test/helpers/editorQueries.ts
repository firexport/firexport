// The query generators shared by the text generation tests of the query editor builder (editorNative, editorMongo,
// editorQuery, editorCode, pipelineShape). They check that generating text from random queries neither throws nor
// leaves characters that the editor draws as placeholders. The same seed gives the same query, so the failing seed is
// included in the expected value.
//
// There are two generators (fifth version, 2026-09-26: a query became a source plus a list of stages):
// - `randomQuery`: a query that will become text (`CompleteQuery`). Only shapes that `checkStage` can put out; this
//   specifies the text-generating side.
// - `randomBuilderQuery`: a query exactly as the form holds it (`BuilderQuery`). Any text in the fields (wrong numbers,
//   blanks, Mongo's `$` names, operators and units the dialect does not have), going from the check (`checkStage`) to
//   the text in one pass.
//
// The sample values were chosen among those the generating side easily gets wrong: quotes, backslashes, line breaks,
// U+2028, invisible characters, regular expression metacharacters, commas in list fields, surrounding whitespace,
// Korean and emoji, and pieces that mean something only inside JavaScript text, such as `${`, `*/` and `//`. Numbers
// come only in the shape `parseScalar` normalizes to (JSON numbers), because a CompleteQuery from the form always has
// that shape.

import {
  AGGREGATE_FNS,
  FILTER_OPS,
  STAGE_KINDS,
  newItemId,
  opsFor,
  sourceKindsFor,
  valueTypesFor,
} from '../../entrypoints/app.content/firestore/editorQuery'
import type {
  AggregateFn,
  BuilderQuery,
  BuilderStage,
  CompleteFilter,
  CompleteQuery,
  CompleteStage,
  EditorDialect,
  FilterOp,
  Scalar,
  SourceKind,
  ValueType,
} from '../../entrypoints/app.content/firestore/editorQuery'

export type Rng = () => number

/** mulberry32: a small, deterministic PRNG. */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function pick<T>(rng: Rng, items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)]

  if (item === undefined) {
    throw new Error('pick from an empty list')
  }

  return item
}

function count(rng: Rng, max: number): number {
  return Math.floor(rng() * (max + 1))
}

/** Up to `length` items without duplicates (fewer if the samples run out). */
function distinctPicks(rng: Rng, items: readonly string[], length: number): string[] {
  const picked: string[] = []

  for (let i = 0; i < length; i++) {
    const item = pick(rng, items)

    if (!picked.includes(item)) {
      picked.push(item)
    }
  }

  return picked
}

const LINE_SEPARATOR = String.fromCharCode(0x2028)

export const STRING_SAMPLES: readonly string[] = [
  '',
  'item 4',
  ' padded ',
  'quote"s',
  "single'q",
  'back\\slash',
  'new\nline',
  'tab\there',
  '한글 값',
  'emoji 😀',
  'regex .*+?^$()[]{}|/',
  `${String.fromCharCode(36, 123)}x}`,
  'end */ comment',
  '// not a comment',
  `line${LINE_SEPARATOR}separator`,
  'a, b',
  '"quoted"',
  `NUL${String.fromCharCode(0)}`,
  // The characters the editor draws as placeholders (jsString of editorQuery): DEL, NEL, soft hyphen, zero-width space,
  // BOM.
  `hidden${String.fromCharCode(0x7f, 0x85, 0xad, 0x200b, 0xfeff)}chars`,
]

export const NUMBER_SAMPLES: readonly string[] = [
  '0',
  '-1',
  '10',
  '1.5',
  '1.0',
  '-2.5',
  '1e3',
  '-2.5e-3',
  '0.5',
  '12345678901234567890',
]

export const TIMESTAMP_SAMPLES: readonly string[] = [
  '2026-08-25T00:00:00.000Z',
  '2026-08-25T12:34:56.789Z',
  '1970-01-01T00:00:00.000Z',
  '1969-12-31T23:59:59.999Z',
]

export const OBJECT_ID_SAMPLES: readonly string[] = ['66f2a1b2c3d4e5f607182930', '000000000000000000000000']

/** Values for the regular expression operator: patterns with metacharacters (unlike the string operators). */
export const REGEX_SAMPLES: readonly string[] = ['^a.*b$', '\\d+', '(x|y)', 'st[0-9]', '^$']

export function scalarOf(rng: Rng, type: ValueType): Scalar {
  switch (type) {
    case 'string':
      return { type, value: pick(rng, STRING_SAMPLES) }
    case 'number':
      return { type, raw: pick(rng, NUMBER_SAMPLES) }
    case 'boolean':
      return { type, value: rng() < 0.5 }
    case 'null':
      return { type }
    case 'timestamp':
      return { type, iso: pick(rng, TIMESTAMP_SAMPLES) }
    case 'object_id':
      return { type, hex: pick(rng, OBJECT_ID_SAMPLES) }
  }
}

/** Field names that can be used in the text. Mongo has no names that start with `$` (`checkStage` drops them). */
const FIELDS: { [dialect in EditorDialect]: readonly string[] } = {
  native: ['qty', 'name', 'f_map.k', '__name__', '이름', 'a"b', 'price', `x${LINE_SEPARATOR}y`],
  mongo: ['qty', 'name', '_id', 'a.b', '이름', 'a"b', 'price', `x${String.fromCharCode(0x200b)}y`],
}

const SOURCES: { [dialect in EditorDialect]: readonly string[] } = {
  native: ['fx_basic', 'fx_parent/pa/fx_group', 'with"quote', '한글/문서/하위', 'x.y'],
  mongo: ['fx_basic', 'find', 'my-coll', 'a.b', '컬렉션', 'with space', '$weird', 'aggregate'],
}

/**
 * A collection group is a single collection ID, not a path (`sourceIssue` of editorQuery: the form does not write a
 * group containing `/`).
 */
const COLLECTION_IDS: readonly string[] = ['fx_group', 'with"quote', 'x.y', '하위']

/** Alias and element index names: they go into string literals, so names that are easy to get wrong are mixed in. */
const ALIASES: readonly string[] = ['item', 'idx', '원소', 'a"b', `hidden${String.fromCharCode(0xad)}`]

/** The values of one operator, in the types the dialect accepts. */
export function filterOf(rng: Rng, dialect: EditorDialect, field: string, op: FilterOp): CompleteFilter {
  const info = FILTER_OPS[op]

  if (info.arity === 'none') {
    return { field, op, values: [] }
  }

  if (op === 'regex') {
    return { field, op, values: [{ type: 'string', value: pick(rng, REGEX_SAMPLES) }] }
  }

  const type: ValueType = info.stringOnly ? 'string' : pick(rng, valueTypesFor(dialect))

  if (info.arity === 'single') {
    return { field, op, values: [scalarOf(rng, type)] }
  }

  const values: Scalar[] = []
  const length = 1 + count(rng, 2)

  for (let i = 0; i < length; i++) {
    values.push(scalarOf(rng, type))
  }

  return { field, op, values }
}

/** One card that will become text (a shape `checkStage` can put out). */
function randomStage(rng: Rng, dialect: EditorDialect): CompleteStage {
  const fields = FIELDS[dialect]
  const names = (min: number) => distinctPicks(rng, fields, min + count(rng, 2))

  switch (pick(rng, STAGE_KINDS)) {
    case 'where': {
      const filters: CompleteFilter[] = []
      const length = 1 + count(rng, 3)

      for (let i = 0; i < length; i++) {
        filters.push(filterOf(rng, dialect, pick(rng, fields), pick(rng, opsFor(dialect))))
      }

      return { kind: 'where', match: rng() < 0.5 ? 'all' : 'any', filters }
    }
    case 'sort':
      return {
        kind: 'sort',
        orderings: Array.from({ length: 1 + count(rng, 2) }, () => ({
          field: pick(rng, fields),
          direction: rng() < 0.5 ? ('asc' as const) : ('desc' as const),
        })),
      }
    case 'offset':
      return { kind: 'offset', count: pick(rng, [0, 1, 20, 9007199254740991]) }
    case 'limit':
      return { kind: 'limit', count: pick(rng, [1, 10, 100, 9007199254740991]) }
    case 'select':
      return { kind: 'select', fields: names(1) }
    case 'remove':
      return { kind: 'remove', fields: names(1) }
    case 'distinct':
      return { kind: 'distinct', fields: names(1) }
    case 'summarize': {
      const aggregates = Array.from({ length: 1 + count(rng, 2) }, () => {
        const fn: AggregateFn = pick(rng, AGGREGATE_FNS)
        return { fn, field: fn === 'count' ? '' : pick(rng, fields) }
      })

      return { kind: 'summarize', aggregates, groupBy: names(0) }
    }
    case 'sample':
      return dialect === 'native' && rng() < 0.5
        ? { kind: 'sample', unit: 'percent', fraction: pick(rng, ['0.5', '1', '0.001', '0.33333']) }
        : { kind: 'sample', unit: 'documents', count: pick(rng, [1, 2, 100]) }
    case 'unnest':
      return {
        kind: 'unnest',
        field: pick(rng, fields),
        alias: dialect === 'mongo' ? '' : pick(rng, ALIASES),
        indexField: rng() < 0.5 ? null : pick(rng, ALIASES),
      }
  }
}

function randomSource(rng: Rng, dialect: EditorDialect): { kind: SourceKind; path: string } {
  const kind = pick(rng, sourceKindsFor(dialect))
  const path = kind === 'database' ? '' : pick(rng, kind === 'collection_group' ? COLLECTION_IDS : SOURCES[dialect])

  return { kind, path }
}

/** One query that will become text: 0 to 6 cards, any kinds in any order (the same kind may repeat). */
export function randomQuery(rng: Rng, dialect: EditorDialect): CompleteQuery {
  const stages = Array.from({ length: count(rng, 6) }, () => randomStage(rng, dialect))

  return { source: randomSource(rng, dialect), stages }
}

/**
 * Text someone might type into the form, for name fields. Blanks, surrounding whitespace, Mongo's `$` names and
 * duplicate names are mixed in.
 */
const TYPED_NAMES: readonly string[] = ['', ' ', 'qty', ' qty ', 'name', '$x', '__name__', '_id', 'a.b', '이름', 'a"b']

/** Text someone might type into number fields: blanks, wrong numbers, out of range, percent. */
const TYPED_NUMBERS: readonly string[] = [
  '',
  ' ',
  '0',
  '1',
  ' 20 ',
  '007',
  '-1',
  '1.5',
  'abc',
  '50',
  '100',
  '100.5',
  '.5',
  '1e3',
  '99999999999999999999',
]

/** Text someone might type into value fields. */
const TYPED_VALUES: readonly string[] = [
  ...STRING_SAMPLES,
  ...NUMBER_SAMPLES,
  'true',
  'null',
  '1, 2',
  '"a, b", c',
  '"open',
]

const ALL_OPS = Object.keys(FILTER_OPS) as FilterOp[]
const ALL_TYPES: ValueType[] = ['string', 'number', 'boolean', 'null', 'timestamp', 'object_id']

/** One card exactly as the form holds it: any text in every field. */
function randomBuilderStage(rng: Rng): BuilderStage {
  const id = newItemId()
  const typed = () => pick(rng, TYPED_NAMES)
  const chips = () => Array.from({ length: count(rng, 3) }, typed)

  switch (pick(rng, STAGE_KINDS)) {
    case 'where':
      return {
        id,
        kind: 'where',
        match: rng() < 0.5 ? 'all' : 'any',
        filters: Array.from({ length: count(rng, 3) }, () => ({
          id: newItemId(),
          field: typed(),
          op: pick(rng, ALL_OPS),
          type: pick(rng, ALL_TYPES),
          value: rng() < 0.2 ? pick(rng, TIMESTAMP_SAMPLES) : pick(rng, TYPED_VALUES),
        })),
      }
    case 'sort':
      return {
        id,
        kind: 'sort',
        orderings: Array.from({ length: count(rng, 2) }, () => ({
          id: newItemId(),
          field: typed(),
          direction: rng() < 0.5 ? ('asc' as const) : ('desc' as const),
        })),
      }
    case 'offset':
      return { id, kind: 'offset', value: pick(rng, TYPED_NUMBERS) }
    case 'limit':
      return { id, kind: 'limit', value: pick(rng, TYPED_NUMBERS) }
    case 'select':
      return { id, kind: 'select', fields: chips() }
    case 'remove':
      return { id, kind: 'remove', fields: chips() }
    case 'distinct':
      return { id, kind: 'distinct', fields: chips() }
    case 'summarize':
      return {
        id,
        kind: 'summarize',
        aggregates: Array.from({ length: count(rng, 2) }, () => ({
          id: newItemId(),
          fn: pick(rng, AGGREGATE_FNS),
          field: typed(),
        })),
        groupBy: chips(),
      }
    case 'sample':
      return { id, kind: 'sample', value: pick(rng, TYPED_NUMBERS), unit: rng() < 0.5 ? 'documents' : 'percent' }
    case 'unnest':
      return { id, kind: 'unnest', field: typed(), alias: pick(rng, ['', ...ALIASES]), indexField: typed() }
  }
}

/**
 * One query exactly as the form holds it. The source can be wrong too (an empty name, a document path, a kind the
 * dialect does not have).
 */
export function randomBuilderQuery(rng: Rng): BuilderQuery {
  const kind = pick(rng, ['collection', 'collection_group', 'database'] as const)
  const path = pick(rng, [
    '',
    ' / ',
    'fx_basic',
    '/fx_basic/',
    'fx_basic/b1',
    'a//b',
    'fx_parent/pa/fx_group',
    'with"quote',
  ])

  return { source: { kind, path }, stages: Array.from({ length: count(rng, 6) }, () => randomBuilderStage(rng)) }
}

/**
 * Whether a character the editor draws as a placeholder remains in the text (jsString of editorQuery must escape it).
 */
export function hasInvisibleCharacter(code: string): boolean {
  for (const ch of code) {
    const point = ch.codePointAt(0) ?? 0

    if (
      (point < 0x20 && ch !== '\n') ||
      (point >= 0x7f && point <= 0x9f) ||
      point === 0xad ||
      (point >= 0x2028 && point <= 0x202e) ||
      (point >= 0x200b && point <= 0x200f) ||
      point === 0xfeff
    ) {
      return true
    }
  }

  return false
}

const SOURCE: CompleteQuery['source'] = { kind: 'collection', path: 'fx_basic' }

/**
 * The skeleton of a query that will become text, with the `fx_basic` collection as its source. Hand-written cases pass
 * only the cards.
 */
export function query(stages: CompleteStage[] = [], source: CompleteQuery['source'] = SOURCE): CompleteQuery {
  return { source, stages }
}
