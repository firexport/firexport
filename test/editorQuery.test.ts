import { describe, expect, it } from 'vitest'

import { en } from '../utils/i18n/messages/en'
import {
  DEFAULT_LIMIT,
  FILTER_OPS,
  STAGE_KINDS,
  VALUE_TYPE_LABELS,
  aggregateAliases,
  checkStage,
  checkStages,
  completeFilter,
  completeQuery,
  defaultQuery,
  filterIssue,
  insertStage,
  joinList,
  jsString,
  mongoGroupKeys,
  moveStage,
  newAggregate,
  newFilter,
  newItemId,
  newOrdering,
  newStage,
  normalizeSourcePath,
  opsFor,
  parseScalar,
  percentFraction,
  sampleUnitsFor,
  sourceIssue,
  sourceKindsFor,
  splitList,
  stageDescription,
  valueTypesFor,
} from '../entrypoints/app.content/firestore/editorQuery'
import type {
  BuilderFilter,
  BuilderQuery,
  BuilderStage,
  EditorDialect,
  FilterOp,
  StageIssue,
} from '../entrypoints/app.content/firestore/editorQuery'
import { STRING_SAMPLES, pick, randomBuilderQuery, seededRng } from './helpers/editorQueries'

// **This is a regression test** (2026-09-25, the query editor builder; moved to a stage list in the fifth version,
// 2026-09-26). It is not a characterization test: editorQuery.ts (the shape of the form's query, and the checks before
// it is turned into text) is new code, and this file is its specification. It covers the rules that read field text as
// values (`parseScalar`, `splitList`, `percentFraction`), the check of each card (`checkStage`: the shape that will
// become text, the problems, and the rule that drops partly typed rows), the handling of the card list (`newStage`,
// `moveStage`, `defaultQuery`), summary column names and Mongo's group keys, and string literals (`jsString`).
//
// Some behavior was **fixed** while this was being built (2026-09-25; INFO comments in editorQuery.ts):
// - Number text is normalized to the shape of a JSON number: if a typed `010` went into the text as is, it would be
//   octal 8 in sloppy JavaScript and a syntax error in strict mode, and it is unknown whether the Mongo server's parser
//   accepts `.5` and `5.`. See the 'parseScalar — number' describe.
// - The number added to a summary column name could collide with another name (two `sum_x_2`). See the
//   'aggregateAliases' describe.
// - Fixed by the review of the same day: a null row with an old value left in the value control was dropped from the
//   text entirely; Mongo's `$` names went out unchanged in sorts, fields, summaries and group-bys; the limit 0 in
//   Mongo; a document path used as a collection (`sourceIssue`).
//
// Changed in the fifth version: a query is a list of cards, not fixed sections. Rows that the fourth version dropped
// silently (a sort or summary with an empty field) and an empty offset or limit are now **problems** of the card: a
// card that cannot become text always has a problem and blocks Insert (the fourth version's 'if anything is dropped, do
// not insert', now per card). A limit is 1 or more (Native's `.limit(0)` is now a problem too).
//
// What this does not prove: whether the form paints the cards and moves focus according to these checks (that is
// test/editorBuilder.render.test.tsx), or whether the console accepts the text.

function builderFilter(overrides: Partial<BuilderFilter>): BuilderFilter {
  return { id: 'f1', field: 'qty', op: 'eq', type: 'number', value: '1', ...overrides }
}

function builder(overrides: Partial<BuilderQuery>): BuilderQuery {
  return { source: { kind: 'collection', path: 'fx_basic' }, stages: [], ...overrides }
}

/** A Where card with only the given condition rows. */
function whereStage(filters: BuilderFilter[], match: 'all' | 'any' = 'all'): BuilderStage {
  return { id: 'w', kind: 'where', match, filters }
}

const check = (stage: BuilderStage, dialect: EditorDialect = 'native') => checkStage(stage, dialect)

describe('choices per dialect', () => {
  it('Native has seventeen operators; Mongo lacks the two array-contains ones', () => {
    const all = Object.keys(FILTER_OPS) as FilterOp[]

    expect(opsFor('native')).toEqual(all)
    expect(opsFor('mongo')).toEqual(all.filter((op) => op !== 'array_contains' && op !== 'array_contains_any'))
  })

  it('value types: ObjectId only in Mongo', () => {
    expect(valueTypesFor('native')).toEqual(['string', 'number', 'boolean', 'null', 'timestamp'])
    expect(valueTypesFor('mongo')).toEqual(['string', 'number', 'boolean', 'null', 'timestamp', 'object_id'])
    expect(Object.keys(VALUE_TYPE_LABELS)).toEqual(valueTypesFor('mongo'))
  })

  it('sources: Mongo has only a single collection', () => {
    expect(sourceKindsFor('native')).toEqual(['collection', 'collection_group', 'database'])
    expect(sourceKindsFor('mongo')).toEqual(['collection'])
    // The text of the source kinds is in the language table (`builder.sourceKind` of utils/i18n, 2026-09-27); only
    // check that its keys equal the full set of kinds.
    expect(Object.keys(en.builder.sourceKind)).toEqual(sourceKindsFor('native'))
  })

  it('operator arity and the string operators', () => {
    const arity = (op: FilterOp) => FILTER_OPS[op].arity

    expect(
      Object.entries(FILTER_OPS)
        .filter(([, info]) => info.arity === 'none')
        .map(([op]) => op),
    ).toEqual(['exists', 'not_exists'])
    expect(
      Object.entries(FILTER_OPS)
        .filter(([, info]) => info.arity === 'list')
        .map(([op]) => op),
    ).toEqual(['in', 'not_in', 'array_contains_any', 'array_contains_all'])
    expect(
      Object.entries(FILTER_OPS)
        .filter(([, info]) => info.stringOnly)
        .map(([op]) => op),
    ).toEqual(['starts_with', 'ends_with', 'contains', 'regex'])
    expect(arity('array_contains')).toBe('single')
  })
})

describe('parseScalar — number', () => {
  it.each([
    ['1', '1'],
    [' 5 ', '5'],
    ['+5', '5'],
    ['-2.5', '-2.5'],
    ['1.0', '1.0'],
    ['1e3', '1e3'],
    ['1E-3', '1E-3'],
    ['-0', '-0'],
    ['0', '0'],
    ['0e5', '0e5'],
    ['12345678901234567890', '12345678901234567890'],
    // Normalized (fixed 2026-09-25; see the header comment).
    ['.5', '0.5'],
    ['-.5', '-0.5'],
    ['5.', '5.0'],
    ['1.e5', '1.0e5'],
    ['007', '7'],
    ['-007', '-7'],
    ['00.5', '0.5'],
    ['000', '0'],
    ['+0012.50', '12.50'],
  ])('%j → %j', (text, raw) => {
    expect(parseScalar('number', text)).toEqual({ type: 'number', raw })
  })

  it.each([
    [''],
    [' '],
    ['abc'],
    ['1_000'],
    ['0x10'],
    ['1e400'],
    ['Infinity'],
    ['NaN'],
    ['1 2'],
    ['--1'],
    ['1e'],
    ['.'],
  ])('%j is not a number', (text) => {
    expect(parseScalar('number', text)).toBeNull()
  })
})

describe('parseScalar: types other than number', () => {
  it('string is not normalized: surrounding whitespace and the empty string are values too', () => {
    expect(parseScalar('string', '  a  ')).toEqual({ type: 'string', value: '  a  ' })
    expect(parseScalar('string', '')).toEqual({ type: 'string', value: '' })
  })

  it('boolean accepts only the text true or false (surrounding whitespace is stripped)', () => {
    expect(parseScalar('boolean', 'true')).toEqual({ type: 'boolean', value: true })
    expect(parseScalar('boolean', ' false ')).toEqual({ type: 'boolean', value: false })
    expect(parseScalar('boolean', 'True')).toBeNull()
    expect(parseScalar('boolean', '1')).toBeNull()
  })

  it('null accepts only the empty string or `null`: it is called per list element, so accepting any text would turn `a, b` into [null, null]', () => {
    expect(parseScalar('null', '')).toEqual({ type: 'null' })
    expect(parseScalar('null', ' null ')).toEqual({ type: 'null' })
    expect(parseScalar('null', 'anything')).toBeNull()
  })

  it('timestamp is always toISOString in UTC: a date-time without a time zone is local time, a date alone is UTC', () => {
    expect(parseScalar('timestamp', '2026-08-25T00:00:00Z')).toEqual({
      type: 'timestamp',
      iso: '2026-08-25T00:00:00.000Z',
    })
    expect(parseScalar('timestamp', '2026-08-25T09:00:00+09:00')).toEqual({
      type: 'timestamp',
      iso: '2026-08-25T00:00:00.000Z',
    })
    expect(parseScalar('timestamp', '2026-08-25')).toEqual({ type: 'timestamp', iso: '2026-08-25T00:00:00.000Z' })
    expect(parseScalar('timestamp', '2026-08-25T10:00')).toEqual({
      type: 'timestamp',
      iso: new Date(2026, 7, 25, 10, 0).toISOString(),
    })
    expect(parseScalar('timestamp', '')).toBeNull()
    expect(parseScalar('timestamp', '  ')).toBeNull()
    expect(parseScalar('timestamp', 'not a date')).toBeNull()
  })

  it('object_id is 24 hex digits, lowercased', () => {
    expect(parseScalar('object_id', ' 66F2A1B2C3D4E5F607182930 ')).toEqual({
      type: 'object_id',
      hex: '66f2a1b2c3d4e5f607182930',
    })
    expect(parseScalar('object_id', '66f2a1b2c3d4e5f60718293')).toBeNull()
    expect(parseScalar('object_id', '66f2a1b2c3d4e5f60718293g')).toBeNull()
    expect(parseScalar('object_id', '')).toBeNull()
  })
})

describe('splitList and joinList: the list field', () => {
  it.each<[string, string[] | null]>([
    ['', []],
    ['   ', []],
    ['a', ['a']],
    ['a, b', ['a', 'b']],
    [' a ,b ', ['a', 'b']],
    ['"a, b", c', ['a, b', 'c']],
    ['" a ", b', [' a ', 'b']],
    ['"a\\"b", "c\\\\d"', ['a"b', 'c\\d']],
    ['a"b', ['a"b']],
    ['""', ['']],
    // INFO: An unquoted empty element at the end is dropped (so that `""` is not written to the editor right after a
    // comma is typed). One in the middle, and `""`, stay.
    ['a,', ['a']],
    ['a, b, ', ['a', 'b']],
    [',', ['']],
    ['a,,b', ['a', '', 'b']],
    ['a, ""', ['a', '']],
    ['"a" , "b"', ['a', 'b']],
    ['"unclosed', null],
    ['"a" x', null],
    ['"a"b', null],
  ])('splitList(%j) → %j', (text, items) => {
    expect(splitList(text)).toEqual(items)
  })

  it.each<[string[], string]>([
    [['a', 'b'], 'a, b'],
    [['a, b'], '"a, b"'],
    [[''], '""'],
    [[' x'], '" x"'],
    [['q"'], '"q\\""'],
    [['\\'], '"\\\\"'],
    [['한글', '😀'], '한글, 😀'],
    [[], ''],
  ])('joinList(%j) → %j', (items, text) => {
    expect(joinList(items)).toBe(text)
  })

  it('round trip: splitList(joinList(items)) = items for any elements', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const rng = seededRng(seed)
      const items = Array.from({ length: 1 + Math.floor(rng() * 4) }, () => pick(rng, STRING_SAMPLES))

      expect({ seed, items: splitList(joinList(items)) }).toEqual({ seed, items })
    }
  })
})

describe('completeFilter and filterIssue: one condition row', () => {
  it('strips surrounding whitespace from the field; when empty, field is what is missing', () => {
    expect(completeFilter(builderFilter({ field: ' qty ' }), 'native')).toEqual({
      field: 'qty',
      op: 'eq',
      values: [{ type: 'number', raw: '1' }],
    })
    expect(completeFilter(builderFilter({ field: '  ' }), 'native')).toBeNull()
    expect(filterIssue(builderFilter({ field: '' }), 'native')).toBe('field')
  })

  it('value is what is missing when the value cannot be read as that type', () => {
    expect(completeFilter(builderFilter({ value: 'abc' }), 'native')).toBeNull()
    expect(filterIssue(builderFilter({ value: 'abc' }), 'native')).toBe('value')
    expect(filterIssue(builderFilter({}), 'native')).toBeNull()
  })

  it('exists and not_exists look at neither the value nor the type', () => {
    expect(completeFilter(builderFilter({ op: 'exists', value: 'garbage' }), 'native')).toEqual({
      field: 'qty',
      op: 'exists',
      values: [],
    })
    expect(completeFilter(builderFilter({ op: 'not_exists', type: 'object_id', value: '' }), 'native')).toEqual({
      field: 'qty',
      op: 'not_exists',
      values: [],
    })
  })

  it('list operators split with splitList and read each element as the type; one wrong element or an empty list makes it unusable', () => {
    expect(completeFilter(builderFilter({ op: 'in', value: '1, 2.5' }), 'native')?.values).toEqual([
      { type: 'number', raw: '1' },
      { type: 'number', raw: '2.5' },
    ])
    expect(completeFilter(builderFilter({ op: 'in', type: 'string', value: '"a, b", c' }), 'native')?.values).toEqual([
      { type: 'string', value: 'a, b' },
      { type: 'string', value: 'c' },
    ])
    expect(completeFilter(builderFilter({ op: 'in', value: '1, x' }), 'native')).toBeNull()
    expect(completeFilter(builderFilter({ op: 'in', value: '' }), 'native')).toBeNull()
    expect(completeFilter(builderFilter({ op: 'in', type: 'string', value: '"open' }), 'native')).toBeNull()
  })

  it('string operators ignore the type and read the value as a string', () => {
    expect(completeFilter(builderFilter({ op: 'starts_with', type: 'number', value: 'st' }), 'native')).toEqual({
      field: 'qty',
      op: 'starts_with',
      values: [{ type: 'string', value: 'st' }],
    })
  })

  it('a single-value null row ignores the value control: it is `== null` even when a value from before the type change remains (2026-09-25 review)', () => {
    // The form hides the value control of a null row and shows only `null`. If the leftover `abc` in the control made
    // the whole row drop out, the form and the editor would hold different queries.
    for (const value of ['abc', 'a', '', 'null']) {
      const filter = builderFilter({ field: 'status', type: 'null', value })

      expect(completeFilter(filter, 'native')).toEqual({ field: 'status', op: 'eq', values: [{ type: 'null' }] })
      expect(completeFilter(filter, 'mongo')).toEqual({ field: 'status', op: 'eq', values: [{ type: 'null' }] })
      expect(filterIssue(filter, 'native')).toBeNull()
    }

    // A list field is visible, and it is read element by element, so `a, b` is still unusable.
    expect(completeFilter(builderFilter({ op: 'in', type: 'null', value: 'a, b' }), 'native')).toBeNull()
  })

  it('an operator or type the dialect does not have is unusable', () => {
    const objectId = builderFilter({ type: 'object_id', value: '66f2a1b2c3d4e5f607182930' })

    expect(completeFilter(objectId, 'native')).toBeNull()
    expect(completeFilter(objectId, 'mongo')?.values).toEqual([{ type: 'object_id', hex: '66f2a1b2c3d4e5f607182930' }])
    expect(completeFilter(builderFilter({ op: 'array_contains' }), 'mongo')).toBeNull()
    expect(completeFilter(builderFilter({ op: 'array_contains_any' }), 'mongo')).toBeNull()
    expect(filterIssue(builderFilter({ op: 'array_contains' }), 'mongo')).toBe('value')
  })
})

describe("filterIssue: Mongo's `$` fields", () => {
  it('in Mongo a field that starts with `$` is an operator, so the field control is wrong; Native accepts it', () => {
    const filter = { id: 'f', field: '$x', op: 'eq' as const, type: 'number' as const, value: '1' }

    expect(filterIssue(filter, 'mongo')).toBe('field')
    expect(completeFilter(filter, 'mongo')).toBeNull()
    expect(filterIssue(filter, 'native')).toBeNull()
  })
})

describe('sourceIssue: what is wrong with the source control', () => {
  it.each([
    ['collection', 'fx_basic', null],
    ['collection', 'fx_parent/pa/fx_group', null],
    ['collection', '/fx_basic/', null],
    ['collection', '', 'empty'],
    ['collection', ' / ', 'empty'],
    // An even number of segments is a document path; the console rejects `.collection("fx_basic/b1")`.
    ['collection', 'fx_basic/b1', 'document_path'],
    ['collection', 'a//b', 'empty_segment'],
    ['collection_group', 'fx_group', null],
    ['collection_group', 'a/b', 'collection_id'],
    ['collection_group', '', 'empty'],
    ['database', '', null],
    ['database', 'left/over', null],
  ] as const)('Native %s %j → %s', (kind, path, issue) => {
    expect(sourceIssue({ kind, path }, 'native')).toBe(issue)
  })

  it('Mongo looks only at the name: a name containing `/` stays as is (rejecting it is up to the server)', () => {
    expect(sourceIssue({ kind: 'collection', path: 'a/b' }, 'mongo')).toBeNull()
    expect(sourceIssue({ kind: 'collection', path: '' }, 'mongo')).toBe('empty')
    expect(sourceIssue({ kind: 'database', path: '' }, 'mongo')).toBe('empty')
  })

  it('completeQuery is null for an unusable source: nothing is written to the editor', () => {
    expect(completeQuery(builder({ source: { kind: 'collection', path: 'fx_basic/b1' } }), 'native')).toBeNull()
    expect(completeQuery(builder({ source: { kind: 'collection_group', path: 'a/b' } }), 'native')).toBeNull()
    expect(completeQuery(builder({ source: { kind: 'collection', path: 'a/b' } }), 'mongo')?.source).toEqual({
      kind: 'collection',
      path: 'a/b',
    })
  })
})

describe('normalizeSourcePath', () => {
  it.each([
    [' /a/b/ ', 'a/b'],
    ['//a//', 'a'],
    ['/', ''],
    ['a', 'a'],
    ['a / b', 'a / b'],
  ])('normalizeSourcePath(%j) → %j', (path, normalized) => {
    expect(normalizeSourcePath(path)).toBe(normalized)
  })
})

describe('stage kinds: menu order, names and descriptions', () => {
  it('ten kinds, in the order of the `+ Add stage` menu; the name is the text in the card header', () => {
    expect(STAGE_KINDS).toEqual([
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
    ])
    // The card names are in the language table (`builder.stage` of utils/i18n, 2026-09-27). Check the keys and text of
    // the English table.
    expect(Object.keys(en.builder.stage)).toEqual(STAGE_KINDS)
    expect(Object.values(en.builder.stage)).toEqual([
      'Where',
      'Sort',
      'Offset',
      'Limit',
      'Select fields',
      'Remove fields',
      'Summarize',
      'Distinct',
      'Sample',
      'Unnest array',
    ])
  })

  it('one line of description per kind; the wording differs only for the two whose card differs by dialect (sample and array unnesting)', () => {
    for (const kind of STAGE_KINDS) {
      const native = stageDescription(kind, 'native', en)
      const mongo = stageDescription(kind, 'mongo', en)

      expect({ kind, native: native.length > 0 && !native.includes('\n'), same: native === mongo }).toEqual({
        kind,
        native: true,
        same: kind !== 'sample' && kind !== 'unnest',
      })
    }
  })

  it('sample units: percent only in Native', () => {
    expect(sampleUnitsFor('native')).toEqual(['documents', 'percent'])
    expect(sampleUnitsFor('mongo')).toEqual(['documents'])
  })
})

describe('defaultQuery · newStage · newItemId', () => {
  it("a new form is the source (the caller passes the explorer's suggestion) and one Limit 100 card; a new object with new keys on every call", () => {
    const a = defaultQuery()
    const b = defaultQuery('fx_basic')

    expect(a).toEqual({
      source: { kind: 'collection', path: '' },
      stages: [{ id: a.stages[0]?.id, kind: 'limit', value: DEFAULT_LIMIT }],
    })
    expect(DEFAULT_LIMIT).toBe('100')
    expect(b.source).toEqual({ kind: 'collection', path: 'fx_basic' })
    expect(b.stages[0]?.id).not.toBe(a.stages[0]?.id)

    a.stages.push(newStage('where'))
    expect(defaultQuery().stages).toHaveLength(1)
  })

  it('new card: a card with rows starts with one row (focus goes to its first control), number fields are empty; Summarize starts with Count, so it becomes text as is', () => {
    expect(newStage('where')).toMatchObject({
      kind: 'where',
      match: 'all',
      filters: [{ field: '', op: 'eq', type: 'string', value: '' }],
    })
    expect(newStage('sort')).toMatchObject({ kind: 'sort', orderings: [{ field: '', direction: 'asc' }] })
    expect(newStage('offset')).toMatchObject({ kind: 'offset', value: '' })
    expect(newStage('limit')).toMatchObject({ kind: 'limit', value: '' })
    expect(newStage('select')).toMatchObject({ kind: 'select', fields: [] })
    expect(newStage('remove')).toMatchObject({ kind: 'remove', fields: [] })
    expect(newStage('distinct')).toMatchObject({ kind: 'distinct', fields: [] })
    expect(newStage('summarize')).toMatchObject({
      kind: 'summarize',
      aggregates: [{ fn: 'count', field: '' }],
      groupBy: [],
    })
    expect(newStage('sample')).toMatchObject({ kind: 'sample', value: '', unit: 'documents' })
    expect(newStage('unnest')).toMatchObject({ kind: 'unnest', field: '', alias: '', indexField: '' })

    for (const kind of STAGE_KINDS) {
      expect({ kind, isComplete: check(newStage(kind)).complete !== null }).toEqual({
        kind,
        isComplete: kind === 'summarize',
      })
    }
  })

  it('newFilter, newOrdering, newAggregate: empty rows with unique keys', () => {
    expect(newFilter()).toMatchObject({ field: '', op: 'eq', type: 'string', value: '' })
    expect(newOrdering()).toMatchObject({ field: '', direction: 'asc' })
    expect(newAggregate()).toMatchObject({ fn: 'count', field: '' })

    const ids = [
      ...Array.from({ length: 50 }, () => newItemId()),
      ...STAGE_KINDS.map((kind) => newStage(kind).id),
      newFilter().id,
      newOrdering().id,
      newAggregate().id,
    ]

    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('moveStage: moving a card (buttons and drag and drop)', () => {
  const stages: BuilderStage[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'limit', value: '1' }))
  const ids = (list: BuilderStage[]) => list.map((stage) => stage.id)

  it('`to` is the position after the move: up, down, to the very front, to the very end', () => {
    expect(ids(moveStage(stages, 'c', 1))).toEqual(['a', 'c', 'b', 'd'])
    expect(ids(moveStage(stages, 'b', 2))).toEqual(['a', 'c', 'b', 'd'])
    expect(ids(moveStage(stages, 'd', 0))).toEqual(['d', 'a', 'b', 'c'])
    expect(ids(moveStage(stages, 'a', 3))).toEqual(['b', 'c', 'd', 'a'])
  })

  it('past the end means the end, past the front means the very front; the given list is left unchanged', () => {
    expect(ids(moveStage(stages, 'a', 99))).toEqual(['b', 'c', 'd', 'a'])
    expect(ids(moveStage(stages, 'c', -5))).toEqual(['c', 'a', 'b', 'd'])
    expect(ids(stages)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('returns the given list (the same object) for an unknown card or no movement', () => {
    expect(moveStage(stages, 'x', 0)).toBe(stages)
    expect(moveStage(stages, 'b', 1)).toBe(stages)
    expect(moveStage([], 'a', 0)).toEqual([])
  })
})

describe('insertStage: where `+ Add stage` adds a card', () => {
  const ids = (list: BuilderStage[]) => list.map((stage) => stage.id)
  const card = (id: string, kind: 'where' | 'limit' | 'sort'): BuilderStage =>
    kind === 'where'
      ? { id, kind, match: 'all', filters: [] }
      : kind === 'sort'
        ? { id, kind, orderings: [] }
        : { id, kind, value: '100' }

  it('before the last card if that is a Limit, so that a Where or Sort added to a new form (a single Limit 100) does not filter only 100 documents (2026-09-26 review)', () => {
    const fresh = defaultQuery('fx').stages
    const [limit] = fresh

    expect(ids(insertStage(fresh, card('w', 'where')))).toEqual(['w', limit?.id])
    expect(ids(insertStage([card('w', 'where'), card('l', 'limit')], card('s', 'sort')))).toEqual(['w', 's', 'l'])
  })

  it('otherwise at the end: the list is empty, the last card is not a Limit, or the added card is a Limit; the given list is left unchanged', () => {
    const stages = [card('l', 'limit'), card('w', 'where')]

    expect(ids(insertStage([], card('w', 'where')))).toEqual(['w'])
    expect(ids(insertStage(stages, card('s', 'sort')))).toEqual(['l', 'w', 's'])
    expect(ids(insertStage([card('l', 'limit')], card('m', 'limit')))).toEqual(['l', 'm'])
    expect(ids(stages)).toEqual(['l', 'w'])
  })
})

describe('percentFraction: sample percent → text of a ratio above 0 and up to 1', () => {
  it.each<[string, string | null]>([
    ['50', '0.5'],
    [' 50 ', '0.5'],
    ['100', '1'],
    ['100.0', '1'],
    ['0100', '1'],
    ['12.5', '0.125'],
    ['12.3', '0.123'],
    ['5', '0.05'],
    ['5.', '0.05'],
    ['0.5', '0.005'],
    ['.5', '0.005'],
    ['33.333', '0.33333'],
    ['0.0001', '0.000001'],
    ['99.99', '0.9999'],
    ['0', null],
    ['0.000', null],
    ['100.5', null],
    ['101', null],
    ['1000', null],
    ['-5', null],
    ['+5', null],
    ['1e1', null],
    ['50%', null],
    ['', null],
    ['abc', null],
    ['.', null],
  ])('%j → %j', (text, fraction) => {
    expect(percentFraction(text)).toBe(fraction)
  })
})

describe('checkStage — Where', () => {
  it('completeFilter for each condition row; all/any is kept as is', () => {
    expect(check(whereStage([builderFilter({ id: 'a' }), builderFilter({ id: 'b', field: 'price' })], 'any'))).toEqual({
      complete: {
        kind: 'where',
        match: 'any',
        filters: [
          { field: 'qty', op: 'eq', values: [{ type: 'number', raw: '1' }] },
          { field: 'price', op: 'eq', values: [{ type: 'number', raw: '1' }] },
        ],
      },
      issues: [],
    })
  })

  it('an empty row (neither field nor value) is ignored when another row becomes text', () => {
    expect(check(whereStage([builderFilter({ id: 'a' }), builderFilter({ id: 'b', field: '', value: ' ' })]))).toEqual({
      complete: {
        kind: 'where',
        match: 'all',
        filters: [{ field: 'qty', op: 'eq', values: [{ type: 'number', raw: '1' }] }],
      },
      issues: [],
    })
  })

  it('with only empty rows the card is dropped and the problem is the field control of the first row; without rows it is the add row button', () => {
    expect(
      check(
        whereStage([
          builderFilter({ id: 'a', field: '', value: '' }),
          builderFilter({ id: 'b', field: '', value: '' }),
        ]),
      ),
    ).toEqual({
      complete: null,
      issues: [{ control: 'filter_field', rowId: 'a', reason: 'missing' }],
    })
    expect(check(whereStage([]))).toEqual({ complete: null, issues: [{ control: 'add_row', reason: 'missing' }] })
  })

  it('a row where something was typed but is wrong is a problem: if another row becomes text the card stays (only the wrong row is dropped), otherwise the card is dropped', () => {
    const rows = [
      builderFilter({ id: 'ok' }),
      builderFilter({ id: 'badValue', value: 'abc' }),
      builderFilter({ id: 'noField', field: '', value: '3' }),
    ]

    expect(check(whereStage(rows))).toEqual({
      complete: {
        kind: 'where',
        match: 'all',
        filters: [{ field: 'qty', op: 'eq', values: [{ type: 'number', raw: '1' }] }],
      },
      issues: [
        { control: 'filter_value', rowId: 'badValue', reason: 'invalid' },
        { control: 'filter_field', rowId: 'noField', reason: 'missing' },
      ],
    })
    expect(check(whereStage(rows.slice(1))).complete).toBeNull()
    expect(check(whereStage(rows.slice(1))).issues).toHaveLength(2)
  })

  it('a picked field with an empty value control is missing on the value control, so that a row just started does not look wrong (2026-09-26 review)', () => {
    const empty = (overrides: Partial<BuilderFilter>, dialect: EditorDialect = 'native') =>
      check(whereStage([builderFilter({ value: '', ...overrides })]), dialect)

    expect(empty({ type: 'number' })).toEqual({
      complete: null,
      issues: [{ control: 'filter_value', rowId: 'f1', reason: 'missing' }],
    })
    expect(empty({ field: 'name', op: 'in', type: 'string', value: ' ' }).issues).toEqual([
      { control: 'filter_value', rowId: 'f1', reason: 'missing' },
    ])
    expect(empty({ field: 'u', type: 'timestamp' }).issues).toEqual([
      { control: 'filter_value', rowId: 'f1', reason: 'missing' },
    ])
    expect(empty({ field: '_id', type: 'object_id' }, 'mongo').issues).toEqual([
      { control: 'filter_value', rowId: 'f1', reason: 'missing' },
    ])
    // If what was typed cannot be read, or the dialect does not have the operator or type, it stays invalid even when
    // empty.
    expect(empty({ type: 'number', value: 'abc' }).issues).toEqual([
      { control: 'filter_value', rowId: 'f1', reason: 'invalid' },
    ])
    expect(empty({ op: 'array_contains_any' }, 'mongo').issues).toEqual([
      { control: 'filter_value', rowId: 'f1', reason: 'invalid' },
    ])
    expect(empty({ type: 'object_id' }).issues).toEqual([{ control: 'filter_value', rowId: 'f1', reason: 'invalid' }])
    // An empty string equals the empty string (`equal("")`), so it is not a problem.
    expect(empty({ field: 'name', type: 'string' }).issues).toEqual([])
  })

  it("Mongo's `$` field is dollar_name; an operator or type the dialect does not have is invalid on the value control", () => {
    expect(check(whereStage([builderFilter({ id: 'a', field: '$x' })]), 'mongo').issues).toEqual([
      { control: 'filter_field', rowId: 'a', reason: 'dollar_name' },
    ])
    expect(check(whereStage([builderFilter({ id: 'a', op: 'array_contains' })]), 'mongo').issues).toEqual([
      { control: 'filter_value', rowId: 'a', reason: 'invalid' },
    ])
    expect(
      check(whereStage([builderFilter({ id: 'a', type: 'object_id', value: '66f2a1b2c3d4e5f607182930' })]), 'native')
        .issues,
    ).toEqual([{ control: 'filter_value', rowId: 'a', reason: 'invalid' }])
  })
})

describe('checkStage — Sort', () => {
  const sort = (fields: string[]): BuilderStage => ({
    id: 's',
    kind: 'sort',
    orderings: fields.map((field, index) => ({ id: `o${index}`, field, direction: index % 2 === 0 ? 'asc' : 'desc' })),
  })

  it('strips surrounding whitespace from the field; a row with an empty field is ignored when there is another row', () => {
    expect(check(sort([' qty ', '', 'name']))).toEqual({
      complete: {
        kind: 'sort',
        orderings: [
          { field: 'qty', direction: 'asc' },
          { field: 'name', direction: 'asc' },
        ],
      },
      issues: [],
    })
  })

  it('dropped when no row becomes text: the field control of the first row, or add row when there are no rows', () => {
    expect(check(sort(['', ' ']))).toEqual({
      complete: null,
      issues: [{ control: 'sort_field', rowId: 'o0', reason: 'missing' }],
    })
    expect(check(sort([]))).toEqual({ complete: null, issues: [{ control: 'add_row', reason: 'missing' }] })
  })

  it("Mongo's `$` name makes that row a problem and drops it; Native accepts it", () => {
    expect(check(sort(['$x', 'qty']), 'mongo')).toEqual({
      complete: { kind: 'sort', orderings: [{ field: 'qty', direction: 'desc' }] },
      issues: [{ control: 'sort_field', rowId: 'o0', reason: 'dollar_name' }],
    })
    expect(check(sort(['$x']), 'mongo').complete).toBeNull()
    expect(check(sort(['$x']), 'native').issues).toEqual([])
  })
})

describe('checkStage: the number of Offset, Limit and Sample', () => {
  const offset = (value: string): BuilderStage => ({ id: 'n', kind: 'offset', value })
  const limit = (value: string): BuilderStage => ({ id: 'n', kind: 'limit', value })
  const sample = (value: string, unit: 'documents' | 'percent' = 'documents'): BuilderStage => ({
    id: 'n',
    kind: 'sample',
    value,
    unit,
  })

  it.each<[string, number | null, 'missing' | 'invalid' | null]>([
    ['0', 0, null],
    [' 20 ', 20, null],
    ['007', 7, null],
    ['9007199254740991', 9007199254740991, null],
    ['', null, 'missing'],
    ['  ', null, 'missing'],
    ['-1', null, 'invalid'],
    ['1.5', null, 'invalid'],
    ['1e3', null, 'invalid'],
    ['abc', null, 'invalid'],
    // Beyond the safe integers it does not go into the text.
    ['9007199254740992', null, 'invalid'],
  ])('Offset %j → %j', (text, count, reason) => {
    expect(check(offset(text))).toEqual(
      count === null
        ? { complete: null, issues: [{ control: 'value', reason }] }
        : { complete: { kind: 'offset', count }, issues: [] },
    )
  })

  it("Limit is 1 or more: 0 is a wrong field in both dialects (Mongo's .limit(0) means no limit, $limit: 0 is an error)", () => {
    for (const dialect of ['native', 'mongo'] as const) {
      expect(check(limit('0'), dialect)).toEqual({ complete: null, issues: [{ control: 'value', reason: 'invalid' }] })
      expect(check(limit(' 00 '), dialect).complete).toBeNull()
      expect(check(limit(''), dialect).issues).toEqual([{ control: 'value', reason: 'missing' }])
      expect(check(limit('1'), dialect).complete).toEqual({ kind: 'limit', count: 1 })
      expect(check(limit('100'), dialect).complete).toEqual({ kind: 'limit', count: 100 })
    }
  })

  it('the Sample count is an integer of 1 or more', () => {
    expect(check(sample('2')).complete).toEqual({ kind: 'sample', unit: 'documents', count: 2 })
    expect(check(sample('0')).issues).toEqual([{ control: 'value', reason: 'invalid' }])
    expect(check(sample('1.5')).issues).toEqual([{ control: 'value', reason: 'invalid' }])
    expect(check(sample('')).issues).toEqual([{ control: 'value', reason: 'missing' }])
    expect(check(sample('2'), 'mongo').complete).toEqual({ kind: 'sample', unit: 'documents', count: 2 })
  })

  it('the Sample percent is above 0 and up to 100 in Native (percentFraction); Mongo has none, so the unit control is the problem', () => {
    expect(check(sample('50', 'percent')).complete).toEqual({ kind: 'sample', unit: 'percent', fraction: '0.5' })
    expect(check(sample('150', 'percent')).issues).toEqual([{ control: 'value', reason: 'invalid' }])
    expect(check(sample('', 'percent')).issues).toEqual([{ control: 'value', reason: 'missing' }])
    expect(check(sample('50', 'percent'), 'mongo')).toEqual({
      complete: null,
      issues: [{ control: 'sample_unit', reason: 'unsupported' }],
    })
    expect(check(sample('abc', 'percent'), 'mongo').issues).toEqual([
      { control: 'value', reason: 'invalid' },
      { control: 'sample_unit', reason: 'unsupported' },
    ])
  })
})

describe('checkStage: the pills of Select, Remove and Distinct', () => {
  it('strips surrounding whitespace and removes empty and duplicate pills', () => {
    for (const kind of ['select', 'remove', 'distinct'] as const) {
      expect(check({ id: 'x', kind, fields: [' a ', '', 'b', 'a'] })).toEqual({
        complete: { kind, fields: ['a', 'b'] },
        issues: [],
      })
    }
  })

  it('dropped when there are no pills (missing)', () => {
    expect(check({ id: 'x', kind: 'select', fields: [] })).toEqual({
      complete: null,
      issues: [{ control: 'fields', reason: 'missing' }],
    })
    expect(check({ id: 'x', kind: 'distinct', fields: [' '] }).complete).toBeNull()
  })

  it("Mongo's `$` pill is a problem and only that pill is dropped; the card is dropped when none remain", () => {
    expect(check({ id: 'x', kind: 'remove', fields: ['$a', 'b'] }, 'mongo')).toEqual({
      complete: { kind: 'remove', fields: ['b'] },
      issues: [{ control: 'fields', reason: 'dollar_name' }],
    })
    expect(check({ id: 'x', kind: 'select', fields: ['$a'] }, 'mongo')).toEqual({
      complete: null,
      issues: [{ control: 'fields', reason: 'dollar_name' }],
    })
    expect(check({ id: 'x', kind: 'select', fields: ['$a'] }, 'native').complete).toEqual({
      kind: 'select',
      fields: ['$a'],
    })
  })
})

describe('checkStage — Summarize', () => {
  const summarize = (
    aggregates: { id: string; fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field: string }[],
    groupBy: string[] = [],
  ): BuilderStage => ({ id: 'g', kind: 'summarize', aggregates, groupBy })

  it('Count ignores the field; other summaries need one, and without it the row is a problem and is dropped', () => {
    expect(
      check(
        summarize(
          [
            { id: 'a1', fn: 'count', field: 'ignored' },
            { id: 'a2', fn: 'sum', field: ' qty ' },
            { id: 'a3', fn: 'avg', field: '' },
          ],
          [' active ', '', 'active'],
        ),
      ),
    ).toEqual({
      complete: {
        kind: 'summarize',
        aggregates: [
          { fn: 'count', field: '' },
          { fn: 'sum', field: 'qty' },
        ],
        groupBy: ['active'],
      },
      issues: [{ control: 'aggregate_field', rowId: 'a3', reason: 'missing' }],
    })
  })

  it('dropped when no summary works; without rows it is add row, and a group-by alone cannot become text', () => {
    expect(check(summarize([{ id: 'a', fn: 'max', field: '' }], ['g']))).toEqual({
      complete: null,
      issues: [{ control: 'aggregate_field', rowId: 'a', reason: 'missing' }],
    })
    expect(check(summarize([], ['g']))).toEqual({ complete: null, issues: [{ control: 'add_row', reason: 'missing' }] })
  })

  it("Mongo's `$` summary fields and group-by fields are problems and are dropped; Native accepts them", () => {
    const stage = summarize(
      [
        { id: 'a1', fn: 'sum', field: '$price' },
        { id: 'a2', fn: 'count', field: '' },
      ],
      ['$category', 'region'],
    )

    expect(check(stage, 'mongo')).toEqual({
      complete: { kind: 'summarize', aggregates: [{ fn: 'count', field: '' }], groupBy: ['region'] },
      issues: [
        { control: 'aggregate_field', rowId: 'a1', reason: 'dollar_name' },
        { control: 'group_by', reason: 'dollar_name' },
      ],
    })
    expect(check(stage, 'native')).toEqual({
      complete: {
        kind: 'summarize',
        aggregates: [
          { fn: 'sum', field: '$price' },
          { fn: 'count', field: '' },
        ],
        groupBy: ['$category', 'region'],
      },
      issues: [],
    })
  })
})

describe('checkStage — Unnest', () => {
  const unnest = (field: string, alias: string, indexField: string): BuilderStage => ({
    id: 'u',
    kind: 'unnest',
    field,
    alias,
    indexField,
  })

  it('Native needs an array field and an alias; an empty element index means there is none', () => {
    expect(check(unnest(' tags ', ' tag ', ''))).toEqual({
      complete: { kind: 'unnest', field: 'tags', alias: 'tag', indexField: null },
      issues: [],
    })
    expect(check(unnest('tags', 'tag', ' i ')).complete).toEqual({
      kind: 'unnest',
      field: 'tags',
      alias: 'tag',
      indexField: 'i',
    })
    expect(check(unnest('', '', ''))).toEqual({
      complete: null,
      issues: [
        { control: 'unnest_field', reason: 'missing' },
        { control: 'unnest_alias', reason: 'missing' },
      ],
    })
  })

  it('Mongo ignores the alias (`""`); a `$` name is a problem in both the field and the element index, and the whole card is dropped', () => {
    expect(check(unnest('tags', 'ignored', ''), 'mongo')).toEqual({
      complete: { kind: 'unnest', field: 'tags', alias: '', indexField: null },
      issues: [],
    })
    expect(check(unnest('tags', '', ''), 'mongo').complete).not.toBeNull()
    expect(check(unnest('$tags', '', '$i'), 'mongo')).toEqual({
      complete: null,
      issues: [
        { control: 'unnest_field', reason: 'dollar_name' },
        { control: 'unnest_index', reason: 'dollar_name' },
      ],
    })
  })
})

describe('completeQuery: form → a query that can be turned into text', () => {
  it('null when the source is unusable: nothing is written to the editor', () => {
    expect(completeQuery(builder({ source: { kind: 'collection', path: ' / ' } }), 'native')).toBeNull()
    expect(completeQuery(builder({ source: { kind: 'collection_group', path: '' } }), 'native')).toBeNull()
  })

  it('the whole database (database) ignores the path; a source Mongo does not have is read as a collection', () => {
    expect(completeQuery(builder({ source: { kind: 'database', path: 'left over' } }), 'native')?.source).toEqual({
      kind: 'database',
      path: '',
    })
    expect(completeQuery(builder({ source: { kind: 'collection_group', path: 'g' } }), 'mongo')?.source).toEqual({
      kind: 'collection',
      path: 'g',
    })
    expect(completeQuery(builder({ source: { kind: 'database', path: '' } }), 'mongo')).toBeNull()
  })

  it('drops the cards that cannot become text and keeps the rest in the order of the form, even with several of the same kind', () => {
    expect(
      completeQuery(
        builder({
          source: { kind: 'collection', path: '/fx_basic/' },
          stages: [
            { id: '1', kind: 'limit', value: '10' },
            whereStage([builderFilter({ id: 'a' })]),
            { id: '2', kind: 'offset', value: 'x' },
            { id: '3', kind: 'select', fields: [] },
            whereStage([builderFilter({ id: 'b', field: 'price', op: 'gt' })]),
            { id: '4', kind: 'limit', value: '5' },
          ],
        }),
        'native',
      ),
    ).toEqual({
      source: { kind: 'collection', path: 'fx_basic' },
      stages: [
        { kind: 'limit', count: 10 },
        { kind: 'where', match: 'all', filters: [{ field: 'qty', op: 'eq', values: [{ type: 'number', raw: '1' }] }] },
        {
          kind: 'where',
          match: 'all',
          filters: [{ field: 'price', op: 'gt', values: [{ type: 'number', raw: '1' }] }],
        },
        { kind: 'limit', count: 5 },
      ],
    })
  })

  it('checkStages: the key and the check of each card in list order', () => {
    const stages: BuilderStage[] = [
      { id: 'l', kind: 'limit', value: '' },
      { id: 's', kind: 'select', fields: ['a'] },
    ]

    expect(checkStages(stages, 'native')).toEqual([
      { id: 'l', complete: null, issues: [{ control: 'value', reason: 'missing' }] },
      { id: 's', complete: { kind: 'select', fields: ['a'] }, issues: [] },
    ])
  })
})

describe('checkStage: invariants over 3000 random forms', () => {
  /** The keys of the rows inside the card, to see that a row key points to an existing row. */
  function rowIdsOf(stage: BuilderStage): string[] {
    switch (stage.kind) {
      case 'where':
        return stage.filters.map((filter) => filter.id)
      case 'sort':
        return stage.orderings.map((item) => item.id)
      case 'summarize':
        return stage.aggregates.map((aggregate) => aggregate.id)
      default:
        return []
    }
  }

  const CONTROLS: { [kind in BuilderStage['kind']]: StageIssue['control'][] } = {
    where: ['filter_field', 'filter_value', 'add_row'],
    sort: ['sort_field', 'add_row'],
    offset: ['value'],
    limit: ['value'],
    select: ['fields'],
    remove: ['fields'],
    distinct: ['fields'],
    summarize: ['aggregate_field', 'add_row', 'group_by'],
    sample: ['value', 'sample_unit'],
    unnest: ['unnest_field', 'unnest_alias', 'unnest_index'],
  }

  it('does not throw, a card that cannot become text always has a problem, and the control with the problem belongs to that card', () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const rng = seededRng(seed)
      const query = randomBuilderQuery(rng)

      for (const dialect of ['native', 'mongo'] as const) {
        for (const stage of query.stages) {
          const { complete, issues } = checkStage(stage, dialect)
          const rows = rowIdsOf(stage)
          const strayRows = issues.filter((issue) => 'rowId' in issue && !rows.includes(issue.rowId))
          const strayControls = issues.filter((issue) => !CONTROLS[stage.kind].includes(issue.control))

          expect({
            seed,
            dialect,
            kind: stage.kind,
            silentlyLeftOut: complete === null && issues.length === 0,
            kindKept: complete === null || complete.kind === stage.kind,
            strayRows: strayRows.length,
            strayControls: strayControls.length,
          }).toEqual({
            seed,
            dialect,
            kind: stage.kind,
            silentlyLeftOut: false,
            kindKept: true,
            strayRows: 0,
            strayControls: 0,
          })
        }
      }
    }
  })
})

describe('mongoGroupKeys: the keys of the _id object of $group', () => {
  it('dots become underscores, and collisions get _2, _3', () => {
    expect(mongoGroupKeys(['a', 'b.c', 'b_c', 'b.c'])).toEqual(['a', 'b_c', 'b_c_2', 'b_c_3'])
    expect(mongoGroupKeys([])).toEqual([])
  })
})

describe('aggregateAliases: summary column names', () => {
  it('count, fn_field; anything but letters (Unicode included), digits and underscores becomes an underscore', () => {
    expect(
      aggregateAliases([
        { fn: 'count', field: '' },
        { fn: 'sum', field: 'qty' },
        { fn: 'avg', field: 'a.b' },
        { fn: 'min', field: '가격' },
        { fn: 'max', field: 'x-y z' },
      ]),
    ).toEqual(['count', 'sum_qty', 'avg_a_b', 'min_가격', 'max_x_y_z'])
  })

  it("avoids names that appear alongside in the result (group-by fields, Mongo's _id)", () => {
    expect(aggregateAliases([{ fn: 'count', field: '' }], ['count'])).toEqual(['count_2'])
    expect(aggregateAliases([{ fn: 'sum', field: 'id' }], ['_id'])).toEqual(['sum_id'])
  })

  it('collisions get _2, _3', () => {
    expect(
      aggregateAliases([
        { fn: 'count', field: '' },
        { fn: 'count', field: '' },
        { fn: 'count', field: '' },
        { fn: 'sum', field: 'a.b' },
        { fn: 'sum', field: 'a_b' },
      ]),
    ).toEqual(['count', 'count_2', 'count_3', 'sum_a_b', 'sum_a_b_2'])
  })

  it('an added number does not collide with another name (fixed 2026-09-25; see the header comment)', () => {
    const cases: [string[], string[]][] = [
      [
        ['x', 'x', 'x_2'],
        ['sum_x', 'sum_x_2', 'sum_x_2_2'],
      ],
      [
        ['x_2', 'x', 'x'],
        ['sum_x_2', 'sum_x', 'sum_x_3'],
      ],
    ]

    for (const [fields, aliases] of cases) {
      const result = aggregateAliases(fields.map((field) => ({ fn: 'sum' as const, field })))

      expect(result).toEqual(aliases)
      expect(new Set(result).size).toBe(result.length)
    }
  })

  it('the names are always distinct for random lists too', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rng = seededRng(seed)
      const aggregates = Array.from({ length: 1 + Math.floor(rng() * 8) }, () => ({
        fn: pick(rng, ['count', 'sum', 'avg'] as const),
        field: pick(rng, ['x', 'x_2', 'x.2', 'x_2_2', '가', '나']),
      }))
      const aliases = aggregateAliases(aggregates)

      expect({ seed, unique: new Set(aliases).size }).toEqual({ seed, unique: aliases.length })
    }
  })
})

describe('jsString: the string literal written into the editor', () => {
  // Do not write backslash-u escapes directly in the test source; assemble them with `B` (a single backslash). A tool
  // once turned those characters in the source into the actual character.
  const B = '\\'

  it('ordinary text is the same as JSON.stringify', () => {
    for (const sample of ['', 'plain', 'quote " \\ back', 'new\nline', '한글 😀', String.fromCharCode(0, 31)]) {
      expect(jsString(sample)).toBe(JSON.stringify(sample))
    }
  })

  it('writes the characters the editor draws as placeholders as backslash-u escapes, which JSON can read too', () => {
    const hidden = String.fromCharCode(0x7f, 0x85, 0xad, 0x61c, 0x200b, 0x2028, 0x2029, 0x2066, 0xfeff, 0xfffc)
    const literal = jsString(`a${hidden}b`)

    expect(literal).toBe(
      `"a${['007f', '0085', '00ad', '061c', '200b', '2028', '2029', '2066', 'feff', 'fffc'].map((hex) => `${B}u${hex}`).join('')}b"`,
    )
    expect(JSON.parse(literal)).toBe(`a${hidden}b`)
  })

  it('every code unit: reads back to itself, and no such character remains in the text', () => {
    let all = ''

    for (let code = 0; code < 0x10000; code += 1) {
      all += String.fromCharCode(code)
    }

    const literal = jsString(all)

    expect(JSON.parse(literal)).toBe(all)
    expect([...literal].some((ch) => ch === String.fromCharCode(0x2028) || ch === String.fromCharCode(0xad))).toBe(
      false,
    )
  })
})
