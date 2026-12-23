import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  collectionIdOfQueryUrl,
  isExplainOnScreen,
  kindOfExplainIndex,
  noteQueryExplain,
  parseIndexProperties,
  readDurationMs,
  readLatestQueryExplain,
  readQueryExplain,
} from '../entrypoints/app.content/firestore/queryExplain'

// **This is a regression test.** It covers the explanation of one query builder run (2026-10-22,
// firestore/queryExplain.ts; stage 1 of docs/query-explain-visualization.md). It checks:
//  - If any of the three fields that do not change (`resultsReturned`, `readOperations`, `executionDuration`) cannot be
//    read, there is no explanation. When there are no results, the `resultsReturned` field is missing altogether
//    (proto3 JSON), and then it is 0.
//  - If a field that may change (`debugStats`, `indexesUsed`) cannot be read, only that part is null.
//  - The formula of the billing details (`documents + ⌈index entries ÷ 1000⌉ + minimum + small_ops`) matches the
//    server's `readOperations` in the four measured runs, and it is not claimed to match when it does not or when there
//    is an unknown field.
//  - Whether it is the same run as the JSON on screen is decided by the text of `executionDuration` (quotes included).
//
// There are two fixtures: `run-query/bigcoll.json` (2026-10-20, the raw response as is) and `run-query/explain.json`
// (2026-10-22, only `explainMetrics` of the last element of the response, without documents).
//
// **What this does not prove:** whether the console really draws this text in that tab (only visible in the real one;
// §2.1 of the design), document queries that are billed for index entries, such as two range fields, `!=` or OR (never
// seen), `query_scope` of a collection group, and field names wrapped in backticks (never seen; the case below is made
// by hand).

type ExplainFixture = { runs: { [name: string]: { explainMetrics: unknown } } }

const EXPLAIN = JSON.parse(
  readFileSync(join(process.cwd(), 'test/fixtures/run-query/explain.json'), 'utf8'),
) as ExplainFixture

const BIGCOLL = JSON.parse(readFileSync(join(process.cwd(), 'test/fixtures/run-query/bigcoll.json'), 'utf8')) as {
  runQuery: { text: string }[]
}

/** An array like the measured responses: document elements, then a last element with `explainMetrics`. */
function response(name: keyof ExplainFixture['runs'] | string) {
  const run = EXPLAIN.runs[name]

  if (!run) {
    throw new Error(`no run ${name}`)
  }

  return [{ readTime: '2026-10-22T05:00:00.000000Z', ...run }]
}

function explainOf(name: string) {
  const explain = readQueryExplain(response(name))

  if (explain === null) {
    throw new Error(`no explain for ${name}`)
  }

  return explain
}

describe('readQueryExplain: measured responses', () => {
  it('raw bigcoll response of 2026-10-20: reads the explanation in the last element after 66 documents', () => {
    const elements = JSON.parse(BIGCOLL.runQuery[0]?.text ?? '[]') as unknown[]

    expect(elements).toHaveLength(66)
    expect(readQueryExplain(elements)).toEqual({
      resultsReturned: 66,
      readOperations: 66,
      executionDuration: '0.008441s',
      durationMs: expect.closeTo(8.441, 6),
      indexes: [{ scope: 'Collection', properties: '(__name__ ASC)', fields: [{ path: '__name__', mode: 'ASC' }] }],
      scanned: { indexEntries: 66, documents: 66 },
      billing: {
        items: [
          { key: 'documents_billable', value: 66 },
          { key: 'index_entries_billable', value: 0 },
          { key: 'min_query_cost', value: 0 },
          { key: 'small_ops', value: 0 },
        ],
        isBalanced: true,
      },
    })
  })

  it('a query that used two indexes together: reads both, and the scan count is as in the response (3)', () => {
    const explain = explainOf('merge')

    expect(explain.indexes?.map((index) => index.fields)).toEqual([
      [
        { path: 'bucket', mode: 'ASC' },
        { path: '__name__', mode: 'ASC' },
      ],
      [
        { path: 'n', mode: 'ASC' },
        { path: '__name__', mode: 'ASC' },
      ],
    ])
    expect(explain.scanned).toEqual({ indexEntries: 3, documents: 1 })
    expect(explain.resultsReturned).toBe(1)
  })

  it('without results there is no resultsReturned field: it is read as 0, and the minimum charge of 1 makes the formula add up', () => {
    const explain = explainOf('empty')

    expect(explain.resultsReturned).toBe(0)
    expect(explain.readOperations).toBe(1)
    expect(explain.billing?.isBalanced).toBe(true)
    expect(explain.billing?.items.find((item) => item.key === 'min_query_cost')?.value).toBe(1)
  })

  it('a COUNT response has the same shape: 1,000 index entries match 1 read (the card of stage 1 does not receive this response)', () => {
    const explain = explainOf('count')

    expect(explain.readOperations).toBe(1)
    expect(explain.scanned).toEqual({ indexEntries: 1000, documents: 0 })
    expect(explain.billing).toEqual({
      items: [
        { key: 'documents_billable', value: 0 },
        { key: 'index_entries_billable', value: 1000 },
        { key: 'min_query_cost', value: 0 },
        { key: 'small_ops', value: 0 },
      ],
      isBalanced: true,
    })
  })

  it.each(['bigcoll', 'merge', 'empty', 'count'])(
    'the billing formula of the measured %s matches readOperations',
    (name) => {
      expect(explainOf(name).billing?.isBalanced).toBe(true)
    },
  )
})

describe('readQueryExplain: when the shape differs', () => {
  const stats = (executionStats: object, rest: object = {}) => [{ explainMetrics: { executionStats, ...rest } }]

  it('null for a response without an explanation (a day when the console leaves out analyze) and for elements that are not objects', () => {
    expect(readQueryExplain([])).toBeNull()
    expect(readQueryExplain([{ document: { name: 'x' }, readTime: 't' }])).toBeNull()
    expect(readQueryExplain([null, 42, 'explainMetrics'])).toBeNull()
  })

  it('null when any of the three fields that do not change cannot be read', () => {
    expect(readQueryExplain(stats({ resultsReturned: '1', executionDuration: '0.1s' }))).toBeNull()
    expect(readQueryExplain(stats({ readOperations: '1', resultsReturned: '1' }))).toBeNull()
    expect(readQueryExplain(stats({ readOperations: '-1', executionDuration: '0.1s' }))).toBeNull()
    expect(readQueryExplain(stats({ readOperations: '1', resultsReturned: 'x', executionDuration: '0.1s' }))).toBeNull()
    expect(readQueryExplain(stats({ readOperations: '1', executionDuration: '100ms' }))).toBeNull()
  })

  it('only that part is null without debugStats or indexesUsed', () => {
    expect(readQueryExplain(stats({ readOperations: '2', resultsReturned: '2', executionDuration: '0.002s' }))).toEqual(
      {
        resultsReturned: 2,
        readOperations: 2,
        executionDuration: '0.002s',
        durationMs: 2,
        indexes: null,
        scanned: null,
        billing: null,
      },
    )
  })

  it('draws no bars (null) when one of the two scan counts is missing', () => {
    const explain = readQueryExplain(
      stats({ readOperations: '1', executionDuration: '0.1s', debugStats: { index_entries_scanned: '3' } }),
    )

    expect(explain?.scanned).toBeNull()
  })

  it('accepts an int64 that can be read as a number, whether it is a string or a number', () => {
    const explain = readQueryExplain(stats({ readOperations: 3, resultsReturned: 3, executionDuration: '1.5s' }))

    expect(explain).toMatchObject({ readOperations: 3, resultsReturned: 3, durationMs: 1500 })
  })

  it('takes the last one when there are several explainMetrics', () => {
    const first = { explainMetrics: { executionStats: { readOperations: '1', executionDuration: '0.1s' } } }
    const last = { explainMetrics: { executionStats: { readOperations: '7', executionDuration: '0.2s' } } }

    expect(readQueryExplain([first, last])?.readOperations).toBe(7)
  })

  it('looks only at the field of the element even when a document has a field called explainMetrics', () => {
    const document = { document: { fields: { explainMetrics: { mapValue: {} } } } }

    expect(readQueryExplain([document])).toBeNull()
  })
})

describe('billing formula: claims a match only when it matches', () => {
  function billing(details: object, readOperations: string) {
    return readQueryExplain([
      {
        explainMetrics: {
          executionStats: { readOperations, executionDuration: '0.1s', debugStats: { billing_details: details } },
        },
      },
    ])?.billing
  }

  const known = { documents_billable: '0', index_entries_billable: '0', min_query_cost: '0', small_ops: '0' }

  it('rounds index entries up to one per 1,000: 1,500 is 2', () => {
    expect(billing({ ...known, index_entries_billable: '1500' }, '2')?.isBalanced).toBe(true)
    expect(billing({ ...known, index_entries_billable: '1500' }, '1')?.isBalanced).toBe(false)
  })

  it('no match when the sum differs', () => {
    expect(billing({ ...known, documents_billable: '5' }, '6')?.isBalanced).toBe(false)
  })

  it('no match when a known field is missing', () => {
    expect(billing({ documents_billable: '5' }, '5')?.isBalanced).toBe(false)
  })

  it('no match when an unknown field is not 0 or not a number, and that field stays at the end of the list', () => {
    const vector = billing({ ...known, documents_billable: '5', knn_vector_index_entries_billable: '150' }, '5')

    expect(vector?.isBalanced).toBe(false)
    expect(vector?.items.at(-1)).toEqual({ key: 'knn_vector_index_entries_billable', value: 150 })
    expect(
      billing({ ...known, documents_billable: '5', knn_vector_index_entries_billable: '0' }, '5')?.isBalanced,
    ).toBe(true)
    expect(billing({ ...known, documents_billable: '5', extra: { nested: true } }, '5')?.isBalanced).toBe(false)
  })

  it('null when no field is a number', () => {
    expect(billing({ a: 'x' }, '1')).toBeNull()
    expect(billing([], '1')).toBeNull()
  })
})

describe('parseIndexProperties', () => {
  it.each([
    ['(__name__ ASC)', [{ path: '__name__', mode: 'ASC' }]],
    [
      '(bucket ASC, __name__ ASC)',
      [
        { path: 'bucket', mode: 'ASC' },
        { path: '__name__', mode: 'ASC' },
      ],
    ],
    [
      '(f_ts DESC, __name__ DESC)',
      [
        { path: 'f_ts', mode: 'DESC' },
        { path: '__name__', mode: 'DESC' },
      ],
    ],
    // A shape made by hand: it does not split at a comma inside backticks. Never observed in practice.
    [
      '(`a, b` ASC, __name__ ASC)',
      [
        { path: '`a, b`', mode: 'ASC' },
        { path: '__name__', mode: 'ASC' },
      ],
    ],
    // If the last word is not in capitals, the whole text is the field, without a direction.
    ['(tags)', [{ path: 'tags', mode: null }]],
  ])('%s', (properties, fields) => {
    expect(parseIndexProperties(properties)).toEqual(fields)
  })

  it.each(['bucket ASC', '()', '(a ASC, , b ASC)', ''])('null for another shape: %s', (properties) => {
    expect(parseIndexProperties(properties)).toBeNull()
  })
})

describe('readDurationMs', () => {
  it.each([
    ['0.007278s', 7.278],
    ['0.5s', 500],
    ['2s', 2000],
    ['1.000000001s', 1000.000001],
  ])('%s → %f ms', (duration, ms) => {
    expect(readDurationMs(duration)).toBeCloseTo(ms, 6)
  })

  it.each(['7ms', '-1s', '0.1', 's', '1.1234567890s'])('null for another shape: %s', (duration) => {
    expect(readDurationMs(duration)).toBeNull()
  })
})

describe('isExplainOnScreen: whether it is the same run as the JSON on screen', () => {
  const explain = explainOf('bigcoll')

  it('it is the same run when the text the console drew has executionDuration of that run, quotes included', () => {
    const text = `{
  "executionStats": {
    "resultsReturned": "67",
    "executionDuration": "0.007278s",
    "readOperations": "67"
  }
}content_copy`

    expect(isExplainOnScreen(text, explain)).toBe(true)
  })

  it('not for the text of another run (even with the same leading digits) or of a COUNT run', () => {
    expect(isExplainOnScreen('"executionDuration": "0.0072781s"', explain)).toBe(false)
    expect(isExplainOnScreen(JSON.stringify(EXPLAIN.runs.count), explain)).toBe(false)
    expect(isExplainOnScreen('', explain)).toBe(false)
  })
})

describe('the last run: one per tab', () => {
  it('keeps the explanation of a response that has one, and clears it when a response without one arrives', () => {
    noteQueryExplain(response('merge'))
    expect(readLatestQueryExplain()?.executionDuration).toBe('0.026981s')

    noteQueryExplain([{ document: { name: 'x' } }])
    expect(readLatestQueryExplain()).toBeNull()
  })
})

describe('kindOfExplainIndex: automatic and composite indexes (told apart by shape)', () => {
  // 2026-10-22. Index IDs are not shown, by design, so this is not matched against the console's list and looks only at
  // the shape. Measured: `(bucket ASC, __name__ ASC)` is an automatic index, and
  // `(status ASC, total DESC, __name__ DESC)` was the same as the `fx_basic` composite index in the console's Indexes
  // tab. That "a composite index of that shape cannot be created" has not been tested.
  const index = (properties: string) => ({ scope: 'Collection', properties, fields: parseIndexProperties(properties) })

  it.each([
    ['(__name__ ASC)', 'automatic'],
    ['(__name__ DESC)', 'automatic'],
    ['(bucket ASC, __name__ ASC)', 'automatic'],
    ['(n DESC, __name__ DESC)', 'automatic'],
    // If `__name__` has a different direction from the field, it is a composite index (`fx_basic` [status↑ __name__↓]
    // of the seed).
    ['(status ASC, __name__ DESC)', 'composite'],
    ['(status ASC, total DESC, __name__ DESC)', 'composite'],
    ['(a ASC, b ASC, __name__ ASC)', 'composite'],
    ['(tags CONTAINS, __name__ ASC)', 'unknown'],
    ['(bucket)', 'unknown'],
    ['(bucket ASC)', 'unknown'],
    ['vector(embedding)', 'unknown'],
  ])('%s → %s', (properties, kind) => {
    expect(kindOfExplainIndex(index(properties))).toBe(kind)
  })
})

describe('collectionIdOfQueryUrl: the Collection ID of the console index table', () => {
  const base =
    'https://console.firebase.google.com/project/firexport-test/firestore/databases/-default-/data?view=query-view'

  it.each([
    [`${base}&scopeType=collection&scopeName=%2Fbigcoll`, 'bigcoll'],
    [`${base}&scopeType=collection&scopeName=%2Fbigcoll%2Fn001%2Fsub`, 'sub'],
    [`${base}&scopeName=/fx_bulk_10k&query=1|LIM|3/100`, 'fx_bulk_10k'],
    [`${base}&scopeType=collection_group&scopeName=fx_group`, 'fx_group'],
    [`${base}&scopeType=collection&scopeName=%2F`, null],
    [base, null],
  ])('%s → %s', (href, collectionId) => {
    expect(collectionIdOfQueryUrl(new URL(href))).toBe(collectionId)
  })
})
