import { describe, expect, it } from 'vitest'

import { escapeRegex, isFindShape, mongoCode } from '../entrypoints/app.content/firestore/editorMongo'
import { STAGE_KINDS, completeQuery, newItemId, opsFor } from '../entrypoints/app.content/firestore/editorQuery'
import type {
  BuilderStage,
  CompleteFilter,
  CompleteStage,
  FilterOp,
  Scalar,
  StageKind,
} from '../entrypoints/app.content/firestore/editorQuery'
import { hasInvisibleCharacter, query, randomQuery, seededRng } from './helpers/editorQueries'

// **This is a regression test** (2026-09-25, the MongoDB-compatible mode of the query editor builder; moved to a stage
// list in the fifth version, 2026-09-26). It is not a characterization test: editorMongo.ts is new code, and this file
// is its specification.
//
// Of the expected text fragments, the `find` forms and `$match`/`$group` are **text that was actually run** in the
// console on 2026-09-25 (Chrome 153, Korean console, the Mongo database `enter-mongo` of `firexport-test`):
// `db.fx_bson.find({...}, {"s": 1})`, followed by `.sort`, `.skip`, `.limit` (also when split over lines),
// `db["fx_bson"]`, `$regex`, `$or`·`$and`·`$in`·`$nin`·`$ne`·`$gt/$gte/$lt/$lte`·`$all`·`$exists: true|false`, `null`,
// `ISODate("…Z")`, `ObjectId("24hex")`, and an aggregate of `$match`+`$group`. What the console **rejected**:
// `new Date(…)` (400) and `db.getCollection("x")` (400), so the generated text has neither.
//
// The other aggregate stages were run in the console on 2026-09-26 as well (`enter-mongo`, collection `fx_bson`; the
// request is a single `iql` holding the text as is, all 200; see the header comment of editorMongo): `$match` → `$sort`
// → `$skip` → `$limit`, `$match` after `$limit`, `$match` and `$sort` on the aliases after `$group`,
// `{ "$project": { "s": 1, "i32": 1 } }` (`_id` stays in the result), `{ "$unset": ["s", "i32"] }` and
// `{ "$unset": "s" }`, `{ "$sample": { "size": 1 } }`, `{ "$unwind": "$arr" }` (the element replaces the array field)
// and `{ "$unwind": { "path": "$arr", "includeArrayIndex": "idx" } }` (adds `idx`), and a `$group` with only the
// group-by (Distinct: `{ "_id": "$s" }` and `{ "_id": { "s": "$s", "i32": "$i32" } }`, whose result is `_id` only).
//
// What this does not prove: whether the server's parser accepts **combinations** that were not measured (two operators
// on the same field in one object, accumulator names other than `$avg`, and so on), or whether the results are right.

const str = (value: string): Scalar => ({ type: 'string', value })
const num = (raw: string): Scalar => ({ type: 'number', raw })
const ts = (iso: string): Scalar => ({ type: 'timestamp', iso })
const oid = (hex: string): Scalar => ({ type: 'object_id', hex })
const filter = (field: string, op: FilterOp, values: Scalar[]): CompleteFilter => ({ field, op, values })
const where = (...filters: CompleteFilter[]): CompleteStage => ({ kind: 'where', match: 'all', filters })

/** The find argument of a query with only a condition. */
function filterText(...filters: CompleteFilter[]): string {
  const code = mongoCode(query([where(...filters)]))
  return code.slice('db.fx_basic.find('.length, -1)
}

/** When a query with only one card is an aggregate, its single element (the `  { … }` line). */
function pipelineStageText(...stages: CompleteStage[]): string[] {
  const lines = mongoCode(query(stages)).split('\n')

  expect(lines[0]).toBe('db.fx_basic.aggregate([')
  expect(lines[lines.length - 1]).toBe('])')

  return lines.slice(1, -1).map((line) => line.replace(/,$/, ''))
}

/** A card where only the kind matters (for the check tests; the text is not looked at). */
function stageOf(kind: StageKind): CompleteStage {
  switch (kind) {
    case 'where':
      return where(filter('a', 'eq', [num('1')]))
    case 'sort':
      return { kind, orderings: [{ field: 'a', direction: 'asc' }] }
    case 'offset':
    case 'limit':
      return { kind, count: 1 }
    case 'select':
    case 'remove':
    case 'distinct':
      return { kind, fields: ['a'] }
    case 'summarize':
      return { kind, aggregates: [{ fn: 'count', field: '' }], groupBy: [] }
    case 'sample':
      return { kind, unit: 'documents', count: 1 }
    case 'unnest':
      return { kind, field: 'a', alias: '', indexField: null }
  }
}

const shape = (...kinds: StageKind[]) => isFindShape(kinds.map(stageOf))

describe('isFindShape: find or aggregate (fifth version, 2026-09-26)', () => {
  it('is a find when the cards are a subsequence of Where, Sort, Offset, Limit, Select fields in this order; any of them may be missing, and there may be no cards', () => {
    expect(shape()).toBe(true)
    expect(shape('where', 'sort', 'offset', 'limit', 'select')).toBe(true)
    expect(shape('where')).toBe(true)
    expect(shape('select')).toBe(true)
    expect(shape('sort', 'limit')).toBe(true)
    expect(shape('where', 'offset', 'select')).toBe(true)
    expect(shape('limit', 'select')).toBe(true)
  })

  it('is an aggregate when the order differs: whatever order find is chained in, it runs filter → sort → skip → limit → projection', () => {
    expect(shape('limit', 'offset')).toBe(false)
    expect(shape('sort', 'where')).toBe(false)
    expect(shape('select', 'sort')).toBe(false)
    expect(shape('limit', 'where')).toBe(false)
    expect(shape('select', 'where')).toBe(false)
  })

  it('is an aggregate when a kind occurs twice', () => {
    expect(shape('where', 'where')).toBe(false)
    expect(shape('sort', 'offset', 'limit', 'sort')).toBe(false)
    expect(shape('limit', 'limit')).toBe(false)
    expect(shape('select', 'select')).toBe(false)
  })

  it('is an aggregate when any kind that find does not have is present', () => {
    for (const kind of STAGE_KINDS.filter((item) => !['where', 'sort', 'offset', 'limit', 'select'].includes(item))) {
      expect({ kind, alone: shape(kind), withWhere: shape('where', kind) }).toEqual({
        kind,
        alone: false,
        withWhere: false,
      })
    }
  })
})

describe('mongoCode: the find form (same text as the fourth version)', () => {
  it('matches the text that was run: .sort, .skip and .limit follow the find line, indented by two', () => {
    expect(
      mongoCode(
        query([
          where(filter('qty', 'gt', [num('10')]), filter('name', 'eq', [str('item 4')])),
          {
            kind: 'sort',
            orderings: [
              { field: 'qty', direction: 'desc' },
              { field: '_id', direction: 'asc' },
            ],
          },
          { kind: 'offset', count: 20 },
          { kind: 'limit', count: 100 },
          { kind: 'select', fields: ['name', 'qty'] },
        ]),
      ),
    ).toBe(
      [
        'db.fx_basic.find({ "qty": { "$gt": 10 }, "name": "item 4" }, { "name": 1, "qty": 1 })',
        '  .sort({ "qty": -1, "_id": 1 })',
        '  .skip(20)',
        '  .limit(100)',
      ].join('\n'),
    )
  })

  it('writes find({}) without conditions, and only the follow-up lines that exist', () => {
    expect(mongoCode(query())).toBe('db.fx_basic.find({})')
    expect(mongoCode(query([{ kind: 'limit', count: 10 }]))).toBe('db.fx_basic.find({})\n  .limit(10)')
    expect(mongoCode(query([{ kind: 'select', fields: ['a'] }]))).toBe('db.fx_basic.find({}, { "a": 1 })')
    expect(mongoCode(query([{ kind: 'offset', count: 0 }]))).toBe('db.fx_basic.find({})\n  .skip(0)')
    expect(mongoCode(query([{ kind: 'sort', orderings: [{ field: 'a', direction: 'desc' }] }]))).toBe(
      'db.fx_basic.find({})\n  .sort({ "a": -1 })',
    )
  })

  it.each([
    ['fx_basic', 'db.fx_basic'],
    ['_private', 'db._private'],
    ['$weird', 'db.$weird'],
    ['a1', 'db.a1'],
    ['1a', 'db["1a"]'],
    ['my-coll', 'db["my-coll"]'],
    ['a.b', 'db["a.b"]'],
    ['with space', 'db["with space"]'],
    ['컬렉션', 'db["컬렉션"]'],
    ['a/b', 'db["a/b"]'],
    ['say"hi', 'db["say\\"hi"]'],
    ['find', 'db["find"]'],
    ['aggregate', 'db["aggregate"]'],
    ['getCollection', 'db["getCollection"]'],
    ['getName', 'db["getName"]'],
    ['getSiblingDB', 'db["getSiblingDB"]'],
    ['runCommand', 'db["runCommand"]'],
    ['stats', 'db["stats"]'],
    ['version', 'db["version"]'],
    ['createCollection', 'db["createCollection"]'],
    ['dropDatabase', 'db["dropDatabase"]'],
  ])('collection %s → %s (both forms)', (name, accessor) => {
    expect(mongoCode(query([], { kind: 'collection', path: name }))).toBe(`${accessor}.find({})`)
    expect(
      mongoCode(query([{ kind: 'sample', unit: 'documents', count: 1 }], { kind: 'collection', path: name })),
    ).toBe(`${accessor}.aggregate([\n  { "$sample": { "size": 1 } }\n])`)
  })

  it('keeps only the first of two sorts on the same field, because the object keys would collide', () => {
    expect(
      mongoCode(
        query([
          {
            kind: 'sort',
            orderings: [
              { field: 'a', direction: 'asc' },
              { field: 'b', direction: 'desc' },
              { field: 'a', direction: 'desc' },
            ],
          },
        ]),
      ),
    ).toBe('db.fx_basic.find({})\n  .sort({ "a": 1, "b": -1 })')
  })
})

describe('mongoCode: the aggregate form, one element per card (the contract of the fifth version)', () => {
  it.each<[string, CompleteStage, string]>([
    ['where', where(filter('qty', 'gt', [num('10')])), '{ "$match": { "qty": { "$gt": 10 } } }'],
    [
      'sort',
      {
        kind: 'sort',
        orderings: [
          { field: 'a', direction: 'asc' },
          { field: 'b', direction: 'desc' },
        ],
      },
      '{ "$sort": { "a": 1, "b": -1 } }',
    ],
    ['offset', { kind: 'offset', count: 20 }, '{ "$skip": 20 }'],
    ['limit', { kind: 'limit', count: 100 }, '{ "$limit": 100 }'],
    ['select', { kind: 'select', fields: ['a', 'b'] }, '{ "$project": { "a": 1, "b": 1 } }'],
    ['remove', { kind: 'remove', fields: ['a', 'b'] }, '{ "$unset": ["a", "b"] }'],
    ['one remove, still in array form', { kind: 'remove', fields: ['a'] }, '{ "$unset": ["a"] }'],
    [
      'summarize',
      {
        kind: 'summarize',
        aggregates: [
          { fn: 'count', field: '' },
          { fn: 'sum', field: 'qty' },
        ],
        groupBy: [],
      },
      '{ "$group": { "_id": null, "count": { "$sum": 1 }, "sum_qty": { "$sum": "$qty" } } }',
    ],
    ['one distinct', { kind: 'distinct', fields: ['a'] }, '{ "$group": { "_id": "$a" } }'],
    ['two distincts', { kind: 'distinct', fields: ['a', 'b'] }, '{ "$group": { "_id": { "a": "$a", "b": "$b" } } }'],
    [
      'distinct on dotted paths: keys use underscores, numbered on collision',
      { kind: 'distinct', fields: ['b.c', 'b_c'] },
      '{ "$group": { "_id": { "b_c": "$b.c", "b_c_2": "$b_c" } } }',
    ],
    ['sample', { kind: 'sample', unit: 'documents', count: 5 }, '{ "$sample": { "size": 5 } }'],
    ['unnest', { kind: 'unnest', field: 'tags', alias: '', indexField: null }, '{ "$unwind": "$tags" }'],
    [
      'unnest with an element index',
      { kind: 'unnest', field: 'tags', alias: '', indexField: 'idx' },
      '{ "$unwind": { "path": "$tags", "includeArrayIndex": "idx" } }',
    ],
  ])('%s', (_name, stage, expected) => {
    // A kind that does not become an aggregate as a single card gets a Sample in front to make it one.
    const lead: CompleteStage = { kind: 'sample', unit: 'documents', count: 9 }
    const texts = isFindShape([stage]) ? pipelineStageText(lead, stage).slice(1) : pipelineStageText(stage)

    expect(texts).toEqual([`  ${expected}`])
  })

  it('a percent sample never gets here; if it did, the text is one the server rejects, not a silent conversion to a count', () => {
    expect(pipelineStageText({ kind: 'sample', unit: 'percent', fraction: '0.5' })).toEqual([
      '  { "$sample": { "percentage": 0.5 } }',
    ])
  })

  it('summary: group by 0, 1 or 2 fields, five accumulators, dotted group keys with underscores (numbered on collision)', () => {
    const aggregates: CompleteStage & { kind: 'summarize' } = {
      kind: 'summarize',
      aggregates: [
        { fn: 'count', field: '' },
        { fn: 'sum', field: 'x' },
        { fn: 'avg', field: 'x' },
        { fn: 'min', field: 'x' },
        { fn: 'max', field: 'x' },
      ],
      groupBy: ['active'],
    }
    const accumulators =
      '"count": { "$sum": 1 }, "sum_x": { "$sum": "$x" }, "avg_x": { "$avg": "$x" }, "min_x": { "$min": "$x" }, "max_x": { "$max": "$x" }'

    expect(mongoCode(query([aggregates]))).toBe(
      `db.fx_basic.aggregate([\n  { "$group": { "_id": "$active", ${accumulators} } }\n])`,
    )
    expect(
      mongoCode(query([{ kind: 'summarize', aggregates: [{ fn: 'count', field: '' }], groupBy: ['a', 'b.c', 'b_c'] }])),
    ).toBe(
      'db.fx_basic.aggregate([\n  { "$group": { "_id": { "a": "$a", "b_c": "$b.c", "b_c_2": "$b_c" }, "count": { "$sum": 1 } } }\n])',
    )
  })

  it('matches the $match + $group that was run', () => {
    expect(
      mongoCode(
        query([
          where(filter('qty', 'gt', [num('10')])),
          {
            kind: 'summarize',
            aggregates: [
              { fn: 'count', field: '' },
              { fn: 'sum', field: 'qty' },
            ],
            groupBy: [],
          },
        ]),
      ),
    ).toBe(
      [
        'db.fx_basic.aggregate([',
        '  { "$match": { "qty": { "$gt": 10 } } },',
        '  { "$group": { "_id": null, "count": { "$sum": 1 }, "sum_qty": { "$sum": "$qty" } } }',
        '])',
      ].join('\n'),
    )
  })

  it('when find cannot express the order, the cards become elements in their own order', () => {
    expect(
      mongoCode(
        query([
          { kind: 'limit', count: 10 },
          { kind: 'offset', count: 5 },
          where(filter('a', 'eq', [num('1')]), filter('b', 'eq', [num('2')])),
          { kind: 'select', fields: ['a'] },
          { kind: 'sort', orderings: [{ field: 'a', direction: 'desc' }] },
        ]),
      ),
    ).toBe(
      [
        'db.fx_basic.aggregate([',
        '  { "$limit": 10 },',
        '  { "$skip": 5 },',
        '  { "$match": { "a": 1, "b": 2 } },',
        '  { "$project": { "a": 1 } },',
        '  { "$sort": { "a": -1 } }',
        '])',
      ].join('\n'),
    )
  })

  it('all ten card kinds in one query: the $match of match-any (any) is an $or', () => {
    expect(
      mongoCode(
        query([
          { kind: 'where', match: 'any', filters: [filter('a', 'eq', [num('1')]), filter('b', 'exists', [])] },
          { kind: 'unnest', field: 'tags', alias: '', indexField: 'i' },
          { kind: 'remove', fields: ['secret'] },
          { kind: 'sample', unit: 'documents', count: 50 },
          { kind: 'select', fields: ['tags', 'qty'] },
          { kind: 'distinct', fields: ['tags'] },
          { kind: 'sort', orderings: [{ field: '_id', direction: 'asc' }] },
          { kind: 'offset', count: 0 },
          { kind: 'limit', count: 10 },
          { kind: 'summarize', aggregates: [{ fn: 'count', field: '' }], groupBy: [] },
        ]),
      ),
    ).toBe(
      [
        'db.fx_basic.aggregate([',
        '  { "$match": { "$or": [{ "a": 1 }, { "b": { "$exists": true } }] } },',
        '  { "$unwind": { "path": "$tags", "includeArrayIndex": "i" } },',
        '  { "$unset": ["secret"] },',
        '  { "$sample": { "size": 50 } },',
        '  { "$project": { "tags": 1, "qty": 1 } },',
        '  { "$group": { "_id": "$tags" } },',
        '  { "$sort": { "_id": 1 } },',
        '  { "$skip": 0 },',
        '  { "$limit": 10 },',
        '  { "$group": { "_id": null, "count": { "$sum": 1 } } }',
        '])',
      ].join('\n'),
    )
  })
})

describe('mongoCode: conditions', () => {
  it.each<[FilterOp, Scalar[], string]>([
    ['eq', [str('a')], '{ "f": "a" }'],
    ['ne', [num('1')], '{ "f": { "$ne": 1 } }'],
    ['lt', [num('1')], '{ "f": { "$lt": 1 } }'],
    ['lte', [num('1')], '{ "f": { "$lte": 1 } }'],
    ['gt', [num('10')], '{ "f": { "$gt": 10 } }'],
    ['gte', [num('1')], '{ "f": { "$gte": 1 } }'],
    ['in', [num('1'), num('2')], '{ "f": { "$in": [1, 2] } }'],
    ['not_in', [str('a'), str('b')], '{ "f": { "$nin": ["a", "b"] } }'],
    ['array_contains_all', [str('x'), str('y')], '{ "f": { "$all": ["x", "y"] } }'],
    ['exists', [], '{ "f": { "$exists": true } }'],
    ['not_exists', [], '{ "f": { "$exists": false } }'],
    ['starts_with', [str('st')], '{ "f": { "$regex": "^st" } }'],
    ['ends_with', [str('st')], '{ "f": { "$regex": "st$" } }'],
    ['contains', [str('st')], '{ "f": { "$regex": "st" } }'],
    ['regex', [str('^st.*$')], '{ "f": { "$regex": "^st.*$" } }'],
    // Two that the Mongo form does not have. If they come, they become text with the same meaning (clauseOf of
    // editorMongo).
    ['array_contains', [str('x')], '{ "f": "x" }'],
    ['array_contains_any', [str('x'), str('y')], '{ "f": { "$in": ["x", "y"] } }'],
  ])('operator %s', (op, values, expected) => {
    expect(filterText(filter('f', op, values))).toBe(expected)
  })

  it('the operator table covers every Mongo operator', () => {
    expect(opsFor('mongo')).toEqual([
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
    ])
  })

  it('escapes the value of a string operator as regular expression text', () => {
    expect(filterText(filter('f', 'starts_with', [str('a.b(c)')]))).toBe('{ "f": { "$regex": "^a\\\\.b\\\\(c\\\\)" } }')
    expect(filterText(filter('f', 'contains', [str('1+1=2?')]))).toBe('{ "f": { "$regex": "1\\\\+1=2\\\\?" } }')
    expect(filterText(filter('f', 'ends_with', [str('$5')]))).toBe('{ "f": { "$regex": "\\\\$5$" } }')
  })

  it.each<[Scalar, string]>([
    [str('item 4'), '"item 4"'],
    [str('say "hi" \\ bye\nnext'), '"say \\"hi\\" \\\\ bye\\nnext"'],
    [num('10'), '10'],
    [num('1.0'), '1.0'],
    [num('-2.5e-3'), '-2.5e-3'],
    [{ type: 'boolean', value: true }, 'true'],
    [{ type: 'null' }, 'null'],
    [ts('2026-08-25T00:00:00.000Z'), 'ISODate("2026-08-25T00:00:00Z")'],
    [ts('2026-08-25T12:34:56.789Z'), 'ISODate("2026-08-25T12:34:56.789Z")'],
    [oid('66f2a1b2c3d4e5f607182930'), 'ObjectId("66f2a1b2c3d4e5f607182930")'],
  ])('value %j', (value, expected) => {
    expect(filterText(filter('f', 'eq', [value]))).toBe(`{ "f": ${expected} }`)
  })

  it('match all (all): conditions on the same field are merged into one operator object (where the field first appeared)', () => {
    expect(
      filterText(
        filter('qty', 'gt', [num('1')]),
        filter('name', 'eq', [str('a')]),
        filter('qty', 'lt', [num('5')]),
        filter('tags', 'exists', []),
        filter('tags', 'array_contains_all', [str('x')]),
      ),
    ).toBe('{ "qty": { "$gt": 1, "$lt": 5 }, "name": "a", "tags": { "$exists": true, "$all": ["x"] } }')
  })

  it('match all (all): == plus another condition, the same operator twice, or two $regex on one field turn the whole into $and', () => {
    expect(filterText(filter('qty', 'eq', [num('1')]), filter('qty', 'ne', [num('2')]))).toBe(
      '{ "$and": [{ "qty": 1 }, { "qty": { "$ne": 2 } }] }',
    )
    expect(
      filterText(filter('a', 'eq', [num('0')]), filter('qty', 'gt', [num('1')]), filter('qty', 'gt', [num('2')])),
    ).toBe('{ "$and": [{ "a": 0 }, { "qty": { "$gt": 1 } }, { "qty": { "$gt": 2 } }] }')
    expect(filterText(filter('s', 'starts_with', [str('a')]), filter('s', 'ends_with', [str('z')]))).toBe(
      '{ "$and": [{ "s": { "$regex": "^a" } }, { "s": { "$regex": "z$" } }] }',
    )
    expect(filterText(filter('s', 'eq', [str('a')]), filter('s', 'eq', [str('b')]))).toBe(
      '{ "$and": [{ "s": "a" }, { "s": "b" }] }',
    )
    expect(filterText(filter('s', 'exists', []), filter('s', 'not_exists', []))).toBe(
      '{ "$and": [{ "s": { "$exists": true } }, { "s": { "$exists": false } }] }',
    )
  })

  it('match any (any): $or for two or more conditions; a single one is the same as all', () => {
    const filters = [filter('a', 'eq', [num('1')]), filter('a', 'gt', [num('5')])]

    expect(mongoCode(query([{ kind: 'where', match: 'any', filters }]))).toBe(
      'db.fx_basic.find({ "$or": [{ "a": 1 }, { "a": { "$gt": 5 } }] })',
    )
    expect(mongoCode(query([{ kind: 'where', match: 'any', filters: filters.slice(0, 1) }]))).toBe(
      'db.fx_basic.find({ "a": 1 })',
    )
  })
})

describe('mongoCode: input from the form (through completeQuery)', () => {
  const code = (stages: BuilderStage[]) => {
    const complete = completeQuery({ source: { kind: 'collection', path: 'fx' }, stages }, 'mongo')
    return complete === null ? null : mongoCode(complete)
  }
  const id = () => newItemId()

  it('a null row is { "f": null } even when an old value remains in the value control; the row is not dropped (2026-09-25 review)', () => {
    expect(
      code([
        {
          id: id(),
          kind: 'where',
          match: 'all',
          filters: [{ id: id(), field: 'status', op: 'eq', type: 'null', value: 'abc' }],
        },
      ]),
    ).toBe('db.fx.find({ "status": null })')
  })

  it('group-by and summary fields that start with `$` are not in the text: never writes `"$$category"` (a variable)', () => {
    const text = code([
      {
        id: id(),
        kind: 'summarize',
        aggregates: [
          { id: id(), fn: 'sum', field: '$price' },
          { id: id(), fn: 'count', field: '' },
        ],
        groupBy: ['$category'],
      },
    ])

    expect(text).toBe('db.fx.aggregate([\n  { "$group": { "_id": null, "count": { "$sum": 1 } } }\n])')
    expect(text).not.toContain('$$')
  })

  it('sort, projection, Remove, Distinct and Unnest names that start with `$` are dropped too: never writes a key that reads as an operator', () => {
    expect(
      code([
        { id: id(), kind: 'sort', orderings: [{ id: id(), field: '$x', direction: 'asc' }] },
        { id: id(), kind: 'select', fields: ['$y', 'name'] },
      ]),
    ).toBe('db.fx.find({}, { "name": 1 })')
    expect(
      code([
        { id: id(), kind: 'remove', fields: ['$a', 'b'] },
        { id: id(), kind: 'distinct', fields: ['$c'] },
        { id: id(), kind: 'unnest', field: '$tags', alias: '', indexField: '' },
        { id: id(), kind: 'unnest', field: 'tags', alias: '', indexField: '$i' },
      ]),
    ).toBe('db.fx.aggregate([\n  { "$unset": ["b"] }\n])')
  })

  it("never writes a limit of 0: Mongo's .limit(0) means no limit, and $limit: 0 is an error", () => {
    expect(code([{ id: id(), kind: 'limit', value: '0' }])).toBe('db.fx.find({})')
    expect(code([{ id: id(), kind: 'limit', value: '5' }])).toBe('db.fx.find({})\n  .limit(5)')
  })

  it('a percent sample is dropped in Mongo (the unit control is the problem); it is not read as a count', () => {
    expect(code([{ id: id(), kind: 'sample', value: '50', unit: 'percent' }])).toBe('db.fx.find({})')
    expect(code([{ id: id(), kind: 'sample', value: '50', unit: 'documents' }])).toBe(
      'db.fx.aggregate([\n  { "$sample": { "size": 50 } }\n])',
    )
  })

  it('Unnest ignores the alias: in Mongo the element replaces the array field', () => {
    expect(code([{ id: id(), kind: 'unnest', field: 'tags', alias: 'ignored', indexField: '' }])).toBe(
      'db.fx.aggregate([\n  { "$unwind": "$tags" }\n])',
    )
  })

  it('decides whether it is a find by what remains after cards are dropped: a dropped Sample does not make an aggregate', () => {
    expect(
      code([
        { id: id(), kind: 'sample', value: '', unit: 'documents' },
        { id: id(), kind: 'limit', value: '3' },
      ]),
    ).toBe('db.fx.find({})\n  .limit(3)')
  })
})

describe('escapeRegex', () => {
  it('escapes the characters \\ ^ $ . | ? * + ( ) [ ] { } /', () => {
    expect(escapeRegex('\\^$.|?*+()[]{}/')).toBe('\\\\\\^\\$\\.\\|\\?\\*\\+\\(\\)\\[\\]\\{\\}\\/')
    expect(escapeRegex('plain-text #1 한글 😀')).toBe('plain-text #1 한글 😀')
  })
})

describe('mongoCode: every operator × value type, verbatim', () => {
  // The operator keys are names that were run in the console (see the header comment). The table is written by hand, so
  // it does not reuse the generating side (clauseOf of editorMongo).
  const OPERATORS: { [op in FilterOp]?: string } = {
    ne: '$ne',
    lt: '$lt',
    lte: '$lte',
    gt: '$gt',
    gte: '$gte',
    in: '$in',
    not_in: '$nin',
    array_contains_all: '$all',
  }
  const LIST_OPS: FilterOp[] = ['in', 'not_in', 'array_contains_all']
  const STRING = 'a "b" \\ c.*'
  // The `$regex` of the string operators: the value is escaped as a regular expression, then written as a string
  // literal. One backslash in the value is two in the regular expression and four in the literal.
  const PATTERNS: { [op in FilterOp]?: string } = {
    starts_with: String.raw`"^a \"b\" \\\\ c\\.\\*"`,
    ends_with: String.raw`"a \"b\" \\\\ c\\.\\*$"`,
    contains: String.raw`"a \"b\" \\\\ c\\.\\*"`,
    regex: String.raw`"a \"b\" \\ c.*"`,
  }
  const VALUES: [Scalar, string][] = [
    [str(STRING), String.raw`"a \"b\" \\ c.*"`],
    [num('-2.5e-3'), '-2.5e-3'],
    [{ type: 'boolean', value: false }, 'false'],
    [{ type: 'null' }, 'null'],
    [ts('2026-08-25T12:34:56.789Z'), 'ISODate("2026-08-25T12:34:56.789Z")'],
    [oid('66f2a1b2c3d4e5f607182930'), 'ObjectId("66f2a1b2c3d4e5f607182930")'],
  ]

  it('every Mongo operator is in the table', () => {
    const covered = ['eq', 'exists', 'not_exists', ...Object.keys(OPERATORS), ...Object.keys(PATTERNS)]

    expect(opsFor('mongo').filter((op) => !covered.includes(op))).toEqual([])
  })

  for (const op of opsFor('mongo')) {
    for (const [value, literal] of VALUES) {
      const pattern = PATTERNS[op]

      if (pattern !== undefined && value.type !== 'string') {
        continue
      }

      it(`${op} ${value.type}`, () => {
        const isList = LIST_OPS.includes(op)
        const values = op === 'exists' || op === 'not_exists' ? [] : isList ? [value, value] : [value]
        const operator = OPERATORS[op]
        const expected =
          op === 'eq'
            ? `{ "f": ${literal} }`
            : op === 'exists' || op === 'not_exists'
              ? `{ "f": { "$exists": ${op === 'exists'} } }`
              : pattern !== undefined
                ? `{ "f": { "$regex": ${pattern} } }`
                : `{ "f": { "${operator}": ${isList ? `[${literal}, ${literal}]` : literal} } }`

        expect(filterText(filter('f', op, values))).toBe(expected)
      })
    }
  }
})

describe('mongoCode: random queries', () => {
  const SEEDS = Array.from({ length: 3000 }, (_, index) => index + 1)

  it(`${SEEDS.length} queries: does not throw, and leaves no character in the text that the editor draws as a placeholder (all escaped, except line breaks)`, () => {
    for (const seed of SEEDS) {
      const q = randomQuery(seededRng(seed), 'mongo')
      const code = mongoCode(q)
      const isFind = isFindShape(q.stages)

      expect({
        seed,
        invisible: hasInvisibleCharacter(code),
        // The first line tells the form. Text values contain no line breaks (they are escaped).
        aggregate: code.split('\n')[0]?.endsWith('.aggregate(['),
        // In the aggregate form, each card is one element on one line.
        lines: code.split('\n').length,
      }).toEqual({
        seed,
        invisible: false,
        aggregate: !isFind,
        lines: isFind ? code.split('\n').length : q.stages.length + 2,
      })
    }
  })
})
