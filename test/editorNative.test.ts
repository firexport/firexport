import { describe, expect, it } from 'vitest'

import { nativeCode } from '../entrypoints/app.content/firestore/editorNative'
import { completeQuery, defaultQuery, newItemId, opsFor } from '../entrypoints/app.content/firestore/editorQuery'
import type {
  BuilderStage,
  CompleteFilter,
  CompleteStage,
  FilterOp,
  Scalar,
} from '../entrypoints/app.content/firestore/editorQuery'
import { hasInvisibleCharacter, query, randomQuery, seededRng } from './helpers/editorQueries'

// **This is a regression test** (2026-09-25, the Native mode of the query editor builder; moved to a stage list in the
// fifth version, 2026-09-26). It is not a characterization test: editorNative.ts is new code, and this file is its
// specification.
//
// The expected text fragments are **text that was actually run** in the console (Chrome 153, Korean console, the Native
// database `enerprise-mode` of `firexport-test`). 2026-09-25: `db.pipeline().collection("a/b/c")`,
// `.collectionGroup("id")`, `.database()`, `.where(field("qty").greaterThan(10))`, `or`, `not(field("x").exists())`,
// the sixteen condition methods, `documentId(field("__name__")).equal("b4")`,
// `.sort(field("qty").descending(), field("__name__").ascending())`, `.offset`, `.limit`, `.select("__name__", "qty")`,
// both forms of `.aggregate(…)`, and the value `new Date("…Z")`. 2026-09-26: `.removeFields("price", "qty")`,
// `.distinct("active")`, `.distinct("active", "qty")`, `.sample(2)`, `.sample({ percentage: 0.5 })`,
// `.unnest(field("f_array").as("item"))`, `.unnest(field("f_array").as("item"), "idx")`, and chaining stages in any
// order any number of times (`where` after `limit`, two `where`s, `sort` → `offset` → `limit` → `sort`, and `where`,
// `sort` and `limit` after `aggregate`). Below we check verbatim that we write only with those fragments. The builder
// only generates text (the side that read text was removed in the fourth version).
//
// What this does not prove: whether the console accepts **combinations** that were not measured (an `or` of three or
// more, `documentId` inside `not`, the same field twice in one `sort`, `distinct` or `removeFields` on dotted paths,
// and so on), or whether the results are right. How the console runs the text is outside this file (putting it into the
// editor is consoleEditor's part).

const str = (value: string): Scalar => ({ type: 'string', value })
const num = (raw: string): Scalar => ({ type: 'number', raw })
const ts = (iso: string): Scalar => ({ type: 'timestamp', iso })
const filter = (field: string, op: FilterOp, values: Scalar[]): CompleteFilter => ({ field, op, values })
const where = (...filters: CompleteFilter[]): CompleteStage => ({ kind: 'where', match: 'all', filters })
// Do not write backslash-u escapes directly in the test source; assemble them with `B` (a single backslash). A tool
// once turned those characters in the source into the actual character (the same reason as for jsString in
// editorQuery.test.ts).
const B = '\\'

/** From the third line on (after the source) of a query with only the given cards. */
function stageText(...stages: CompleteStage[]): string {
  return nativeCode(query(stages)).split('\n').slice(2).join('\n')
}

/** The where line of a query with only one condition. */
function whereOf(item: CompleteFilter): string {
  return stageText(where(item))
}

describe('nativeCode: source and line shape', () => {
  it('one stage per line, indented by two from the second line on; without cards only the source', () => {
    expect(nativeCode(query())).toBe('db.pipeline()\n  .collection("fx_basic")')
    expect(
      nativeCode(
        query([
          where(filter('qty', 'gt', [num('10')]), filter('__name__', 'in', [str('b1'), str('b2')])),
          {
            kind: 'sort',
            orderings: [
              { field: 'qty', direction: 'desc' },
              { field: '__name__', direction: 'asc' },
            ],
          },
          { kind: 'offset', count: 20 },
          { kind: 'limit', count: 100 },
          { kind: 'select', fields: ['name', 'qty'] },
        ]),
      ),
    ).toBe(
      [
        'db.pipeline()',
        '  .collection("fx_basic")',
        '  .where(field("qty").greaterThan(10))',
        '  .where(documentId(field("__name__")).equalAny(["b1", "b2"]))',
        '  .sort(field("qty").descending(), field("__name__").ascending())',
        '  .offset(20)',
        '  .limit(100)',
        '  .select("__name__", "name", "qty")',
      ].join('\n'),
    )
  })

  it('the three sources: the path is written verbatim (JSON), and the whole database is .database()', () => {
    expect(nativeCode(query([], { kind: 'collection', path: 'a/b/c' }))).toBe('db.pipeline()\n  .collection("a/b/c")')
    expect(nativeCode(query([], { kind: 'collection_group', path: 'id' }))).toBe(
      'db.pipeline()\n  .collectionGroup("id")',
    )
    expect(nativeCode(query([{ kind: 'limit', count: 100 }], { kind: 'database', path: '' }))).toBe(
      'db.pipeline()\n  .database()\n  .limit(100)',
    )
    expect(nativeCode(query([], { kind: 'collection', path: 'say "hi"' }))).toBe(
      'db.pipeline()\n  .collection("say \\"hi\\"")',
    )
  })
})

describe('nativeCode: the text of each card kind (the contract of the fifth version)', () => {
  it.each<[string, CompleteStage, string]>([
    ['one where', where(filter('qty', 'gt', [num('10')])), '.where(field("qty").greaterThan(10))'],
    [
      'sort',
      {
        kind: 'sort',
        orderings: [
          { field: 'a', direction: 'asc' },
          { field: 'b', direction: 'desc' },
        ],
      },
      '.sort(field("a").ascending(), field("b").descending())',
    ],
    ['offset', { kind: 'offset', count: 20 }, '.offset(20)'],
    ['offset 0', { kind: 'offset', count: 0 }, '.offset(0)'],
    ['limit', { kind: 'limit', count: 100 }, '.limit(100)'],
    ['select', { kind: 'select', fields: ['a', 'b'] }, '.select("__name__", "a", "b")'],
    ['remove', { kind: 'remove', fields: ['price', 'qty'] }, '.removeFields("price", "qty")'],
    ['one remove', { kind: 'remove', fields: ['price'] }, '.removeFields("price")'],
    ['one distinct', { kind: 'distinct', fields: ['active'] }, '.distinct("active")'],
    ['two distincts', { kind: 'distinct', fields: ['active', 'qty'] }, '.distinct("active", "qty")'],
    ['sample by count', { kind: 'sample', unit: 'documents', count: 2 }, '.sample(2)'],
    ['sample by ratio', { kind: 'sample', unit: 'percent', fraction: '0.5' }, '.sample({ percentage: 0.5 })'],
    ['sample 100%', { kind: 'sample', unit: 'percent', fraction: '1' }, '.sample({ percentage: 1 })'],
    [
      'unnest',
      { kind: 'unnest', field: 'f_array', alias: 'item', indexField: null },
      '.unnest(field("f_array").as("item"))',
    ],
    [
      'unnest with an element index',
      { kind: 'unnest', field: 'f_array', alias: 'item', indexField: 'idx' },
      '.unnest(field("f_array").as("item"), "idx")',
    ],
    [
      'summarize',
      { kind: 'summarize', aggregates: [{ fn: 'count', field: '' }], groupBy: [] },
      '.aggregate(countAll().as("count"))',
    ],
  ])('%s', (_name, stage, expected) => {
    expect(stageText(stage)).toBe(`  ${expected}`)
  })

  it('names are string literals: even quotes and invisible characters are escaped', () => {
    expect(stageText({ kind: 'remove', fields: ['a"b', `x${String.fromCharCode(0x2028)}y`] })).toBe(
      `  .removeFields("a\\"b", "x${B}u2028y")`,
    )
    expect(stageText({ kind: 'unnest', field: 'a"b', alias: '원소', indexField: 'i"x' })).toBe(
      '  .unnest(field("a\\"b").as("원소"), "i\\"x")',
    )
  })

  it('select puts "__name__" first, or keeps its place when the user added it', () => {
    expect(stageText({ kind: 'select', fields: ['qty'] })).toBe('  .select("__name__", "qty")')
    expect(stageText({ kind: 'select', fields: ['qty', '__name__'] })).toBe('  .select("qty", "__name__")')
    expect(stageText({ kind: 'select', fields: ['__name__'] })).toBe('  .select("__name__")')
  })

  it('summary: as arguments without a group-by, as { accumulators, groups } with one', () => {
    expect(
      stageText({
        kind: 'summarize',
        aggregates: [
          { fn: 'count', field: '' },
          { fn: 'sum', field: 'qty' },
          { fn: 'avg', field: 'price' },
        ],
        groupBy: [],
      }),
    ).toBe(
      '  .aggregate(countAll().as("count"), sum(field("qty")).as("sum_qty"), average(field("price")).as("avg_price"))',
    )

    expect(
      stageText({
        kind: 'summarize',
        aggregates: [
          { fn: 'count', field: '' },
          { fn: 'min', field: 'price' },
          { fn: 'max', field: 'updated' },
        ],
        groupBy: ['active'],
      }),
    ).toBe(
      '  .aggregate({ accumulators: [countAll().as("count"), minimum(field("price")).as("min_price"), maximum(field("updated")).as("max_updated")], groups: ["active"] })',
    )
  })

  it('numbers colliding summary column names (aggregateAliases), also against the group-by fields', () => {
    expect(
      stageText({
        kind: 'summarize',
        aggregates: [
          { fn: 'count', field: '' },
          { fn: 'count', field: '' },
          { fn: 'sum', field: 'a.b' },
        ],
        groupBy: [],
      }),
    ).toBe('  .aggregate(countAll().as("count"), countAll().as("count_2"), sum(field("a.b")).as("sum_a_b"))')
    expect(stageText({ kind: 'summarize', aggregates: [{ fn: 'count', field: '' }], groupBy: ['count'] })).toBe(
      '  .aggregate({ accumulators: [countAll().as("count_2")], groups: ["count"] })',
    )
  })

  it('match all (all) writes one .where per condition, match any (any) a single .where(or(…)); with one condition the two are the same', () => {
    const filters = [filter('a', 'eq', [num('1')]), filter('b', 'gt', [num('2')])]

    expect(stageText({ kind: 'where', match: 'all', filters })).toBe(
      '  .where(field("a").equal(1))\n  .where(field("b").greaterThan(2))',
    )
    expect(stageText({ kind: 'where', match: 'any', filters })).toBe(
      '  .where(or(field("a").equal(1), field("b").greaterThan(2)))',
    )
    expect(stageText({ kind: 'where', match: 'any', filters: filters.slice(0, 1) })).toBe(
      stageText({ kind: 'where', match: 'all', filters: filters.slice(0, 1) }),
    )
  })
})

describe('nativeCode: the order of the cards is the order of the text (measured 2026-09-26: any order, any number of times)', () => {
  it('where after limit, two wheres, sort → offset → limit → sort', () => {
    expect(
      nativeCode(
        query([
          { kind: 'limit', count: 3 },
          where(filter('active', 'eq', [{ type: 'boolean', value: true }])),
          where(filter('qty', 'gt', [num('1')])),
          { kind: 'sort', orderings: [{ field: 'qty', direction: 'asc' }] },
          { kind: 'offset', count: 1 },
          { kind: 'limit', count: 2 },
          { kind: 'sort', orderings: [{ field: 'price', direction: 'desc' }] },
        ]),
      ),
    ).toBe(
      [
        'db.pipeline()',
        '  .collection("fx_basic")',
        '  .limit(3)',
        '  .where(field("active").equal(true))',
        '  .where(field("qty").greaterThan(1))',
        '  .sort(field("qty").ascending())',
        '  .offset(1)',
        '  .limit(2)',
        '  .sort(field("price").descending())',
      ].join('\n'),
    )
  })

  it('where (HAVING), sort and limit after aggregate', () => {
    expect(
      nativeCode(
        query([
          { kind: 'summarize', aggregates: [{ fn: 'sum', field: 'qty' }], groupBy: ['active'] },
          where(filter('sum_qty', 'gt', [num('10')])),
          { kind: 'sort', orderings: [{ field: 'sum_qty', direction: 'desc' }] },
          { kind: 'limit', count: 5 },
        ]),
      ),
    ).toBe(
      [
        'db.pipeline()',
        '  .collection("fx_basic")',
        '  .aggregate({ accumulators: [sum(field("qty")).as("sum_qty")], groups: ["active"] })',
        '  .where(field("sum_qty").greaterThan(10))',
        '  .sort(field("sum_qty").descending())',
        '  .limit(5)',
      ].join('\n'),
    )
  })

  it('all ten card kinds in one query', () => {
    expect(
      nativeCode(
        query([
          where(filter('qty', 'gte', [num('1')])),
          { kind: 'unnest', field: 'tags', alias: 'tag', indexField: 'i' },
          { kind: 'remove', fields: ['secret'] },
          { kind: 'sample', unit: 'percent', fraction: '0.25' },
          { kind: 'select', fields: ['tag', 'qty'] },
          { kind: 'distinct', fields: ['tag'] },
          { kind: 'sort', orderings: [{ field: 'tag', direction: 'asc' }] },
          { kind: 'offset', count: 0 },
          { kind: 'limit', count: 10 },
          { kind: 'summarize', aggregates: [{ fn: 'count', field: '' }], groupBy: [] },
        ]),
      ),
    ).toBe(
      [
        'db.pipeline()',
        '  .collection("fx_basic")',
        '  .where(field("qty").greaterThanOrEqual(1))',
        '  .unnest(field("tags").as("tag"), "i")',
        '  .removeFields("secret")',
        '  .sample({ percentage: 0.25 })',
        '  .select("__name__", "tag", "qty")',
        '  .distinct("tag")',
        '  .sort(field("tag").ascending())',
        '  .offset(0)',
        '  .limit(10)',
        '  .aggregate(countAll().as("count"))',
      ].join('\n'),
    )
  })
})

describe('nativeCode: conditions', () => {
  it.each<[FilterOp, Scalar[], string]>([
    ['eq', [str('a')], 'field("f").equal("a")'],
    ['ne', [num('1')], 'field("f").notEqual(1)'],
    ['lt', [num('1')], 'field("f").lessThan(1)'],
    ['lte', [num('1')], 'field("f").lessThanOrEqual(1)'],
    ['gt', [num('10')], 'field("f").greaterThan(10)'],
    ['gte', [num('1')], 'field("f").greaterThanOrEqual(1)'],
    ['in', [num('1'), num('2')], 'field("f").equalAny([1, 2])'],
    ['not_in', [str('a'), str('b')], 'field("f").notEqualAny(["a", "b"])'],
    ['array_contains', [str('x')], 'field("f").arrayContains("x")'],
    ['array_contains_any', [str('x'), str('y')], 'field("f").arrayContainsAny(["x", "y"])'],
    ['array_contains_all', [str('x'), str('y')], 'field("f").arrayContainsAll(["x", "y"])'],
    ['exists', [], 'field("f").exists()'],
    ['not_exists', [], 'not(field("f").exists())'],
    ['starts_with', [str('st')], 'field("f").startsWith("st")'],
    ['ends_with', [str('st')], 'field("f").endsWith("st")'],
    ['contains', [str('st')], 'field("f").stringContains("st")'],
    ['regex', [str('^st.*$')], 'field("f").regexContains("^st.*$")'],
  ])('operator %s', (op, values, expected) => {
    expect(whereOf(filter('f', op, values))).toBe(`  .where(${expected})`)
  })

  it.each<[Scalar, string]>([
    [str('item 4'), '"item 4"'],
    [str('say "hi" \\ bye\nnext'), '"say \\"hi\\" \\\\ bye\\nnext"'],
    [str(''), '""'],
    [num('10'), '10'],
    [num('1.5'), '1.5'],
    [num('1.0'), '1.0'],
    [num('-2.5e-3'), '-2.5e-3'],
    [{ type: 'boolean', value: true }, 'true'],
    [{ type: 'boolean', value: false }, 'false'],
    [{ type: 'null' }, 'null'],
    [ts('2026-08-25T00:00:00.000Z'), 'new Date("2026-08-25T00:00:00Z")'],
    [ts('2026-08-25T12:34:56.789Z'), 'new Date("2026-08-25T12:34:56.789Z")'],
  ])('value %j', (value, expected) => {
    expect(whereOf(filter('f', 'eq', [value]))).toBe(`  .where(field("f").equal(${expected}))`)
  })

  it('document ID: conditions use documentId(field("__name__")), sorts use field("__name__")', () => {
    expect(whereOf(filter('__name__', 'eq', [str('b4')]))).toBe('  .where(documentId(field("__name__")).equal("b4"))')
    expect(whereOf(filter('__name__', 'not_exists', []))).toBe('  .where(not(documentId(field("__name__")).exists()))')
    expect(stageText({ kind: 'sort', orderings: [{ field: '__name__', direction: 'asc' }] })).toBe(
      '  .sort(field("__name__").ascending())',
    )
  })

  it('a dotted path field stays field("f_map.k")', () => {
    expect(whereOf(filter('f_map.k', 'eq', [str('v')]))).toBe('  .where(field("f_map.k").equal("v"))')
  })
})

describe('nativeCode: every operator × value type, verbatim', () => {
  // The condition methods are names that were run in the console (see the header comment). The table is written by
  // hand, so it does not reuse the generating side's table (OP_METHODS of editorNative).
  const METHODS: { [op in FilterOp]: string } = {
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
    not_exists: 'exists',
    starts_with: 'startsWith',
    ends_with: 'endsWith',
    contains: 'stringContains',
    regex: 'regexContains',
  }
  const LIST_OPS: FilterOp[] = ['in', 'not_in', 'array_contains_any', 'array_contains_all']
  const STRING_OPS: FilterOp[] = ['starts_with', 'ends_with', 'contains', 'regex']
  const VALUES: [Scalar, string][] = [
    [str('a "b" \\ c'), String.raw`"a \"b\" \\ c"`],
    [num('-2.5e-3'), '-2.5e-3'],
    [{ type: 'boolean', value: false }, 'false'],
    [{ type: 'null' }, 'null'],
    [ts('2026-08-25T12:34:56.789Z'), 'new Date("2026-08-25T12:34:56.789Z")'],
  ]
  const SUBJECTS: [string, string][] = [
    ['f', 'field("f")'],
    ['__name__', 'documentId(field("__name__"))'],
  ]

  it('every Native operator is in the table', () => {
    expect(opsFor('native').filter((op) => METHODS[op] === undefined)).toEqual([])
  })

  for (const op of opsFor('native')) {
    for (const [value, literal] of VALUES) {
      if (STRING_OPS.includes(op) && value.type !== 'string') {
        continue
      }

      for (const [field, subject] of SUBJECTS) {
        it(`${field} ${op} ${value.type}`, () => {
          const isNone = op === 'exists' || op === 'not_exists'
          const isList = LIST_OPS.includes(op)
          const values = isNone ? [] : isList ? [value, value] : [value]
          const call = `${subject}.${METHODS[op]}(${isNone ? '' : isList ? `[${literal}, ${literal}]` : literal})`

          expect(whereOf(filter(field, op, values))).toBe(`  .where(${op === 'not_exists' ? `not(${call})` : call})`)
        })
      }
    }
  }
})

describe('nativeCode: input from the form (through completeQuery)', () => {
  const code = (stages: BuilderStage[]) => {
    const complete = completeQuery({ source: { kind: 'collection', path: 'fx' }, stages }, 'native')
    return complete === null ? null : nativeCode(complete)
  }

  it("a new form is the source plus Limit 100, the same limit as the console's default text", () => {
    const complete = completeQuery(defaultQuery('fx_basic'), 'native')

    expect(complete === null ? null : nativeCode(complete)).toBe(
      'db.pipeline()\n  .collection("fx_basic")\n  .limit(100)',
    )
  })

  it('a null row is equal(null) even when an old value remains in the value control; the row is not dropped (2026-09-25 review)', () => {
    expect(
      code([
        {
          id: newItemId(),
          kind: 'where',
          match: 'all',
          filters: [{ id: newItemId(), field: 'status', op: 'eq', type: 'null', value: 'abc' }],
        },
        { id: newItemId(), kind: 'limit', value: '100' },
      ]),
    ).toBe('db.pipeline()\n  .collection("fx")\n  .where(field("status").equal(null))\n  .limit(100)')
  })

  it('drops the cards that cannot become text and keeps the rest in the order of the form', () => {
    expect(
      code([
        { id: newItemId(), kind: 'select', fields: [] },
        { id: newItemId(), kind: 'sample', value: '50', unit: 'percent' },
        { id: newItemId(), kind: 'limit', value: '0' },
        { id: newItemId(), kind: 'unnest', field: 'tags', alias: '', indexField: '' },
        { id: newItemId(), kind: 'distinct', fields: [' a ', 'a', 'b'] },
      ]),
    ).toBe('db.pipeline()\n  .collection("fx")\n  .sample({ percentage: 0.5 })\n  .distinct("a", "b")')
  })
})

describe('nativeCode: random queries', () => {
  const SEEDS = Array.from({ length: 3000 }, (_, index) => index + 1)

  it(`${SEEDS.length} queries: does not throw, and leaves no character in the text that the editor draws as a placeholder (all escaped, except line breaks)`, () => {
    for (const seed of SEEDS) {
      const q = randomQuery(seededRng(seed), 'native')
      const code = nativeCode(q)
      const lines = code.split('\n')

      expect({
        seed,
        invisible: hasInvisibleCharacter(code),
        starts: code.startsWith('db.pipeline()\n  .'),
        // One card is one line; only a match-all Where has one line per condition.
        lines: lines.length,
      }).toEqual({
        seed,
        invisible: false,
        starts: true,
        lines:
          2 +
          q.stages.reduce(
            (sum, stage) =>
              sum +
              (stage.kind === 'where' && !(stage.match === 'any' && stage.filters.length >= 2)
                ? stage.filters.length
                : 1),
            0,
          ),
      })
    }
  })
})
