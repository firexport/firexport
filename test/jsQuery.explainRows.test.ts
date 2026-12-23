import { describe, expect, it, vi } from 'vitest'
import {
  MAX_EXPLAIN_RAW,
  MAX_EXPLAIN_ROWS,
  MAX_EXPLAIN_RUNS,
  NO_EXPLAINS,
  addExplainEntry,
  explainEntryOf,
} from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryExplainEntry, JsQueryExplains } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'

// The spec of stage 1 of the script's query explain (2026-12-19): the rows of the `Query explain` tab (explainRows.ts).
// It reads the kind, path and conditions of a row from the request, and the numbers and the explanation from the
// response, and groups requests of the same shape into one row. The request bodies have the shape the SDK really sends
// (captured with the harness the same day: enums are numbers, int64 is a string).

const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/%28default%29/documents'
const ROOT = 'projects/p/databases/(default)/documents'

const post = (path: string, body: unknown) => ({
  url: `${BASE}${path}?$alt=json%3Benum-encoding=int`,
  method: 'POST',
  headers: {},
  body: JSON.stringify(body),
})
const get = (path: string) => ({ url: `${BASE}${path}?$alt=json%3Benum-encoding=int`, method: 'GET', headers: {} })
const answer = (body: unknown, status = 200) => ({ status, headers: {}, body: JSON.stringify(body) })

/** Request and response → what is added to the rows. The numbers are exactly those the run counts (counts.ts). */
function entry(request: Parameters<typeof explainEntryOf>[1], response = answer([]), seq = 1) {
  return explainEntryOf(seq, request, response, countsOf(request, response))
}

const field = (path: string, op: number, value: unknown) => ({
  fieldFilter: { field: { fieldPath: path }, op, value },
})
const query = (structuredQuery: object, parent = '') => post(`${parent}:runQuery`, { structuredQuery })

describe('explainEntryOf: kind, path and conditions from the request', () => {
  it('query: where, orderBy, cursors, offset and limit, with values both real and as `*`', () => {
    const found = entry(
      query(
        {
          from: [{ collectionId: 'workers' }],
          orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 2 }],
          where: {
            compositeFilter: {
              op: 1,
              filters: [
                field('status', 5, { stringValue: 'paid' }),
                {
                  compositeFilter: {
                    op: 2,
                    filters: [
                      field('a', 1, { integerValue: '1' }),
                      field('b', 8, { arrayValue: { values: [{ integerValue: '1' }, { stringValue: 'x' }] } }),
                    ],
                  },
                },
              ],
            },
          },
          startAt: { values: [{ timestampValue: '1970-01-01T00:00:00.000Z' }] },
          offset: 2,
          limit: 50,
        },
        '/specialties/%EA%B8%88%EC%86%8D',
      ),
    )

    expect(found).toMatchObject({
      kind: 'query',
      path: 'specialties/*/workers',
      cond: 'status == * · (a < * || b in *) · orderBy createdAt desc · startAfter * · offset 2 · limit 50',
      run: {
        path: 'specialties/금속/workers',
        cond: "status == 'paid' · (a < 1 || b in [1, 'x']) · orderBy createdAt desc · startAfter 1970-01-01T00:00:00.000Z · offset 2 · limit 50",
      },
    })
  })

  it('query: a single condition, unary conditions and the four kinds of cursor', () => {
    expect(
      entry(query({ from: [{ collectionId: 'users' }], where: field('plan', 5, { stringValue: 'pro' }) })),
    ).toMatchObject({
      path: 'users',
      run: { path: 'users', cond: "plan == 'pro'" },
    })
    expect(
      entry(
        query({
          from: [{ collectionId: 'users' }],
          where: {
            compositeFilter: {
              op: 1,
              filters: [
                { unaryFilter: { op: 3, field: { fieldPath: 'x' } } },
                { unaryFilter: { op: 4, field: { fieldPath: 'y' } } },
              ],
            },
          },
        }),
      )?.run.cond,
    ).toBe('x == null · y != NaN')
    expect(
      entry(
        query({
          from: [{ collectionId: 'users' }],
          orderBy: [{ field: { fieldPath: 'n' }, direction: 1 }],
          startAt: { values: [{ integerValue: '1' }], before: true },
          endAt: { values: [{ integerValue: '9' }], before: true },
        }),
      )?.run.cond,
    ).toBe('orderBy n · startAt 1 · endBefore 9')
    expect(
      entry(
        query({
          from: [{ collectionId: 'users' }],
          orderBy: [{ field: { fieldPath: 'n' }, direction: 1 }],
          startAt: { values: [{ integerValue: '1' }] },
          endAt: { values: [{ integerValue: '9' }] },
        }),
      )?.run.cond,
    ).toBe('orderBy n · startAfter 1 · endAt 9')
  })

  it('query: `…/id` for a collection group, vector search, and empty text without conditions', () => {
    expect(entry(query({ from: [{ collectionId: 'workers', allDescendants: true }] }))).toMatchObject({
      path: '…/workers',
      cond: '',
      run: { path: '…/workers', cond: '' },
    })
    expect(entry(query({ from: [{ collectionId: 'workers', allDescendants: true }] }, '/a/b'))?.path).toBe(
      'a/*/…/workers',
    )
    expect(
      entry(
        query({
          from: [{ collectionId: 'fx_vectors' }],
          where: field('category', 5, { stringValue: 'a' }),
          findNearest: {
            vectorField: { fieldPath: 'embedding' },
            queryVector: {
              mapValue: {
                fields: { __type__: { stringValue: '__vector__' }, value: { arrayValue: { values: [{}, {}, {}] } } },
              },
            },
            distanceMeasure: 1,
            limit: 3,
          },
        }),
      )?.run.cond,
    ).toBe("category == 'a' · findNearest embedding limit 3")
  })

  it('value shapes: strings are quoted and long strings are cut', () => {
    const values: [unknown, string][] = [
      [{ stringValue: '가'.repeat(60) }, `'${'가'.repeat(40)}…'`],
      [{ integerValue: '9007199254740993' }, '9007199254740993'],
      [{ doubleValue: 1.5 }, '1.5'],
      [{ booleanValue: false }, 'false'],
      [{ nullValue: null }, 'null'],
      [{ referenceValue: `${ROOT}/a/b` }, 'a/b'],
      [{ geoPointValue: { latitude: 1, longitude: 2 } }, '(1, 2)'],
      [{ bytesValue: 'YWI=' }, 'bytes'],
      [{ mapValue: { fields: { a: { integerValue: '1' } } } }, '{…}'],
      [
        { arrayValue: { values: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ integerValue: String(n) })) } },
        '[1, 2, 3, 4, 5, …]',
      ],
    ]

    for (const [value, text] of values) {
      expect(entry(query({ from: [{ collectionId: 'c' }], where: field('v', 5, value) }))?.run.cond).toBe(
        `v == ${text}`,
      )
    }
  })

  it('count and aggregation: Count when there is only count, otherwise Aggregation', () => {
    const aggregation = (aggregations: object[], where?: object) =>
      post(':runAggregationQuery', {
        structuredAggregationQuery: { aggregations, structuredQuery: { from: [{ collectionId: 'orders' }], where } },
      })

    expect(entry(aggregation([{ alias: 'n', count: {} }]))).toMatchObject({
      kind: 'count',
      path: 'orders',
      cond: 'count()',
    })
    expect(
      entry(
        aggregation(
          [
            { sum: { field: { fieldPath: 'amount' } }, alias: 'aggregate_0' },
            { avg: { field: { fieldPath: 'price' } }, alias: 'aggregate_1' },
            { count: {}, alias: 'aggregate_2' },
          ],
          field('userId', 5, { stringValue: 'u_1042' }),
        ),
      ),
    ).toMatchObject({
      kind: 'aggregate',
      cond: 'userId == * · sum(amount) · avg(price) · count()',
      run: { cond: "userId == 'u_1042' · sum(amount) · avg(price) · count()" },
    })
  })

  it('pipeline: the first stage is the path and the remaining stages are the conditions', () => {
    const fn = (name: string, ...args: unknown[]) => ({ functionValue: { name, args, options: {} } })
    const ref = (name: string) => ({ fieldReferenceValue: name })
    const pipeline = (...stages: object[]) =>
      post(':executePipeline', { structuredPipeline: { options: {}, pipeline: { stages } } })

    expect(
      entry(
        pipeline(
          { name: 'collection', args: [{ referenceValue: '/orders' }], options: {} },
          { name: 'where', args: [fn('equal', ref('status'), { stringValue: 'paid' })], options: {} },
          {
            name: 'aggregate',
            args: [
              { mapValue: { fields: { total: fn('sum', ref('amount')) } } },
              { mapValue: { fields: { customer: ref('customer') } } },
            ],
            options: {},
          },
          {
            name: 'sort',
            args: [{ mapValue: { fields: { direction: { stringValue: 'descending' }, expression: ref('total') } } }],
            options: {},
          },
          { name: 'limit', args: [{ integerValue: '5' }], options: {} },
        ),
      ),
    ).toMatchObject({
      kind: 'pipeline',
      path: 'orders',
      cond: 'where status == * · aggregate sum(amount) by customer · sort total desc · limit 5',
      run: { cond: "where status == 'paid' · aggregate sum(amount) by customer · sort total desc · limit 5" },
    })

    expect(
      entry(
        pipeline(
          { name: 'collection_group', args: [{ referenceValue: '' }, { stringValue: 'workers' }], options: {} },
          {
            name: 'where',
            args: [
              fn(
                'and',
                fn('greater_than', ref('a'), { integerValue: '1' }),
                fn('or', fn('exists', ref('b')), fn('equal_any', ref('c'), { arrayValue: { values: [] } })),
              ),
            ],
          },
          {
            name: 'select',
            args: [{ mapValue: { fields: { name: ref('name'), double: fn('multiply', ref('price'), {}) } } }],
          },
          { name: 'offset', args: [{ integerValue: '3' }] },
          { name: 'distinct', args: [{ mapValue: { fields: { page: ref('page') } } }] },
          { name: 'unnest', args: [ref('tags'), ref('tag')] },
          {
            name: 'find_nearest',
            args: [ref('embedding'), {}, { stringValue: 'euclidean' }],
            options: { limit: { integerValue: '3' } },
          },
          { name: 'delete' },
        ),
      )?.run,
    ).toMatchObject({
      path: '…/workers',
      cond: 'where a > 1 && (exists(b) || equal_any(c, [])) · select name, double · offset 3 · distinct page · unnest tags as tag · find_nearest embedding limit 3 · delete',
    })

    expect(
      entry(pipeline({ name: 'database', options: {} }, { name: 'limit', args: [{ integerValue: '7' }] })),
    ).toMatchObject({
      path: '',
      cond: 'limit 7',
    })
    expect(
      entry(pipeline({ name: 'documents', args: [{ referenceValue: '/users/u1' }, { referenceValue: '/users/u2' }] })),
    ).toMatchObject({ path: 'users/*', run: { path: 'users/*' } })
    expect(entry(pipeline({ name: 'literals', args: [] }))).toMatchObject({ path: '', cond: 'literals' })
  })

  it('documents: the path for a single one, the path shape for several (getAll)', () => {
    expect(entry(post(':batchGet', { documents: [`${ROOT}/users/u_1042`] }))).toMatchObject({
      kind: 'document',
      path: 'users/*',
      cond: '',
      run: { path: 'users/u_1042' },
    })
    expect(
      entry(post(':batchGet', { documents: [`${ROOT}/users/u1`, `${ROOT}/users/u2`, `${ROOT}/a/b/c/d`] })),
    ).toMatchObject({ path: 'users/*, a/*/c/*', run: { path: 'users/*, a/*/c/*' } })
    expect(entry(get('/users/u1'))).toMatchObject({ kind: 'document', path: 'users/*', run: { path: 'users/u1' } })
  })

  it('document list and collection list: the root collection list has an empty path', () => {
    expect(entry(get('/specialties'), answer({ documents: [] }))).toMatchObject({
      kind: 'documentList',
      path: 'specialties',
    })
    expect(entry(get('/a/b/c'), answer({}))).toMatchObject({
      kind: 'documentList',
      path: 'a/*/c',
      run: { path: 'a/b/c' },
    })
    expect(entry(post('/users/u1:listCollectionIds', {}), answer({}))).toMatchObject({
      kind: 'collectionList',
      path: 'users/*',
      run: { path: 'users/u1' },
    })
    expect(entry(post(':listCollectionIds', {}), answer({}))).toMatchObject({ kind: 'collectionList', path: '' })
  })

  it('requests that are not rows: writes and transactions', () => {
    expect(entry(post(':commit', { writes: [{}] }), answer({}))).toBeNull()
    expect(entry(post(':batchWrite', { writes: [{}] }), answer({}))).toBeNull()
    expect(entry(post(':beginTransaction', {}), answer({}))).toBeNull()
    expect(entry(post(':rollback', {}), answer({}))).toBeNull()
    expect(entry({ ...get('/users/u1'), method: 'PATCH' }, answer({}))).toBeNull()
    expect(entry({ ...get('/users/u1'), method: 'DELETE' }, answer({}))).toBeNull()
    expect(entry(post('/users', {}), answer({}))).toBeNull()
    expect(entry({ url: 'https://example.com/x', method: 'GET', headers: {} })).toBeNull()
  })

  it('grouping key: kind, database, path shape and condition shape', () => {
    const a = entry(query({ from: [{ collectionId: 'workers' }], where: field('n', 5, { integerValue: '1' }) }, '/s/a'))
    const b = entry(query({ from: [{ collectionId: 'workers' }], where: field('n', 5, { integerValue: '2' }) }, '/s/b'))
    const other = entry(
      query({ from: [{ collectionId: 'workers' }], where: field('n', 3, { integerValue: '2' }) }, '/s/b'),
    )
    const elsewhere = entry({
      ...query({ from: [{ collectionId: 'workers' }], where: field('n', 5, { integerValue: '1' }) }, '/s/a'),
      url: `https://firestore.googleapis.com/v1/projects/p/databases/other/documents/s/a:runQuery`,
    })

    expect(a?.key).toBe(b?.key)
    expect(a?.key).not.toBe(other?.key)
    expect(a?.key).not.toBe(elsewhere?.key)
  })
})

describe('explainEntryOf: numbers and explanation from the response', () => {
  const METRICS = {
    planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
    executionStats: {
      resultsReturned: '50',
      executionDuration: '0.018s',
      readOperations: '50',
      debugStats: { index_entries_scanned: '61', documents_scanned: '50' },
    },
  }
  const QUERY = query({ from: [{ collectionId: 'orders' }] })
  const run = (request: Parameters<typeof explainEntryOf>[1], response: ReturnType<typeof answer>) =>
    entry(request, response)?.run

  it('query: the numbers Google reported when there is an explanation, otherwise those counted from the response', () => {
    expect(run(QUERY, answer([{ document: {} }, { document: {}, explainMetrics: METRICS }]))).toEqual({
      seq: 1,
      path: 'orders',
      cond: '',
      returned: 50,
      reads: 50,
      readUnits: null,
      ms: 18,
      scanned: 61,
      raw: JSON.stringify(METRICS),
      error: null,
    })
    expect(run(QUERY, answer([{ document: {} }, { document: {} }, { readTime: 't' }]))).toMatchObject({
      returned: 2,
      reads: 2,
      ms: null,
      scanned: null,
      raw: null,
    })
    expect(run(QUERY, answer([{ readTime: 't' }]))).toMatchObject({ returned: 0, reads: 1 })
  })

  it('an explain with only the plan: returned and time are unknown, and reads is 1', () => {
    const plan = { planSummary: METRICS.planSummary }

    expect(run(QUERY, answer([{ explainMetrics: plan }]))).toMatchObject({
      returned: null,
      reads: 1,
      ms: null,
      raw: JSON.stringify(plan),
    })
  })

  it('aggregation: returned is the number of result rows', () => {
    const count = post(':runAggregationQuery', {
      structuredAggregationQuery: {
        aggregations: [{ alias: 'n', count: {} }],
        structuredQuery: { from: [{ collectionId: 'c' }] },
      },
    })

    expect(
      run(count, answer([{ result: { aggregateFields: { n: { integerValue: '2500' } } }, readTime: 't' }])),
    ).toMatchObject({
      returned: 1,
      reads: 3,
      raw: null,
    })
  })

  it('pipeline: read units when present, otherwise the number counted from documents', () => {
    const pipeline = post(':executePipeline', {
      structuredPipeline: { pipeline: { stages: [{ name: 'collection', args: [{ referenceValue: '/orders' }] }] } },
    })
    const stats =
      'Execution:\n results returned: 5\n entity row scanned: 1,204\n\nBilling:\n read units: 41\n\nTree:\n• Compute\n|  Execution:\n|   records returned: 5\n|   latency: 14.21 ms (local <1 ms)\n'

    expect(
      run(
        pipeline,
        answer([{ results: [{}, {}, {}, {}, {}], executionTime: 't', explainStats: { data: { value: stats } } }]),
      ),
    ).toMatchObject({ returned: 5, reads: null, readUnits: 41, ms: 14.21, scanned: 1204, raw: stats })
    expect(run(pipeline, answer([{ results: [{}, {}] }, { results: [{}], executionTime: 't' }]))).toMatchObject({
      returned: 3,
      reads: 3,
      readUnits: null,
      ms: null,
      raw: null,
    })
  })

  it('documents and lists: the number found, and reads by the billing rules', () => {
    expect(
      run(
        post(':batchGet', { documents: [`${ROOT}/users/a`, `${ROOT}/users/b`] }),
        answer([{ found: {} }, { missing: 'x' }]),
      ),
    ).toMatchObject({ returned: 1, reads: 2, ms: null })
    expect(run(get('/users/a'), answer({ error: {} }, 404))).toMatchObject({ returned: 0, reads: 1, error: null })
    expect(run(get('/users'), answer({ documents: [{}, {}, {}] }))).toMatchObject({ returned: 3, reads: 3 })
    expect(run(post(':listCollectionIds', {}), answer({ collectionIds: ['a', 'b'] }))).toMatchObject({
      returned: 2,
      reads: 1,
    })
  })

  it('failed request: no numbers, and the status and the first sentence of the text are kept', () => {
    const failure = answer(
      [
        {
          error: {
            code: 400,
            message: 'The query requires an index. You can create it here: https://console.firebase.google.com/x',
            status: 'FAILED_PRECONDITION',
          },
        },
      ],
      400,
    )

    expect(run(QUERY, failure)).toEqual({
      seq: 1,
      path: 'orders',
      cond: '',
      returned: null,
      reads: null,
      readUnits: null,
      ms: null,
      scanned: null,
      raw: null,
      error: 'FAILED_PRECONDITION · The query requires an index.',
    })
    expect(run(QUERY, { status: 502, headers: {}, body: '<html>' })?.error).toBe('502')
  })

  it('does not throw on a body of the wrong shape', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    expect(entry(post(':runQuery', 'x'))).toMatchObject({ kind: 'query', path: '', cond: '' })
    expect(entry({ ...post(':runQuery', {}), body: '{' })).toMatchObject({ kind: 'query', path: '' })
    expect(entry(post(':executePipeline', { structuredPipeline: 3 }))).toMatchObject({ kind: 'pipeline', path: '' })
    expect(entry(post(':batchGet', { documents: [3, 'x'] }))).toBeNull()
  })
})

describe('addExplainEntry: adding to the rows', () => {
  const made = (key: string, seq: number, rest: Partial<JsQueryExplainEntry['run']> = {}): JsQueryExplainEntry => ({
    key,
    kind: 'query',
    path: `${key}/*`,
    cond: 'n == *',
    run: {
      seq,
      path: `${key}/${seq}`,
      cond: `n == ${seq}`,
      returned: 1,
      reads: 2,
      readUnits: null,
      ms: 3,
      scanned: 4,
      raw: null,
      error: null,
      ...rest,
    },
  })
  const add = (entries: JsQueryExplainEntry[], from: JsQueryExplains = NO_EXPLAINS) =>
    entries.reduce(addExplainEntry, from)

  it('the same key is one row: numbers are added up and runs are held in the order sent', () => {
    const explains = add([
      made('a', 2),
      made('b', 3),
      made('a', 1, { returned: null, reads: null, ms: null, error: 'X' }),
    ])

    expect(explains).toMatchObject({
      requests: 3,
      omitted: null,
      rows: [
        { key: 'a', path: 'a/*', cond: 'n == *', times: 2, returned: 1, reads: 2, readUnits: null, ms: 3 },
        { key: 'b', times: 1 },
      ],
    })
    expect(explains.rows[0]?.runs.map((run) => run.seq)).toEqual([1, 2])
  })

  it('the place of a row follows the order in which its first request was sent', () => {
    expect(add([made('late', 5), made('early', 2), made('late', 1)]).rows.map((row) => row.key)).toEqual([
      'late',
      'early',
    ])
    expect(add([made('late', 5), made('early', 2)]).rows.map((row) => row.key)).toEqual(['early', 'late'])
  })

  it('adds up read units separately from reads', () => {
    const explains = add([
      made('p', 1, { reads: null, readUnits: 41 }),
      made('p', 2, { reads: null, readUnits: 1 }),
      made('p', 3, { reads: 5, readUnits: null }),
    ])

    expect(explains.rows[0]).toMatchObject({ times: 3, reads: 5, readUnits: 42 })
  })

  it(`one row holds up to ${MAX_EXPLAIN_RUNS} runs: the first ones in the order sent, while the numbers are the sum of all`, () => {
    const seqs = Array.from({ length: MAX_EXPLAIN_RUNS + 10 }, (_, index) => index + 2)
    const explains = add([
      ...seqs.map((seq) => made('a', seq, { raw: 'r'.repeat(10) })),
      made('a', 1, { raw: 'first' }),
    ])
    const row = explains.rows[0]

    expect(row?.times).toBe(MAX_EXPLAIN_RUNS + 11)
    expect(row?.returned).toBe(MAX_EXPLAIN_RUNS + 11)
    expect(row?.runs).toHaveLength(MAX_EXPLAIN_RUNS)
    expect(row?.runs[0]).toMatchObject({ seq: 1, raw: 'first' })
    expect(row?.runs.at(-1)?.seq).toBe(MAX_EXPLAIN_RUNS)
    // The original text of a dropped run is not counted.
    expect(explains.rawSize).toBe('first'.length + (MAX_EXPLAIN_RUNS - 1) * 10)
  })

  it(`up to ${MAX_EXPLAIN_ROWS} rows: only the numbers of requests beyond that are kept, and they count in the total`, () => {
    const full = add(Array.from({ length: MAX_EXPLAIN_ROWS }, (_, index) => made(`k${index}`, index + 1)))
    const explains = add(
      [
        made('more', 900, { returned: 7, reads: 8 }),
        made('other', 901, { reads: null, readUnits: 9 }),
        made('k0', 902),
      ],
      full,
    )

    expect(explains.rows).toHaveLength(MAX_EXPLAIN_ROWS)
    expect(explains.requests).toBe(MAX_EXPLAIN_ROWS + 3)
    expect(explains.omitted).toEqual({ times: 2, returned: 8, reads: 8, readUnits: 9 })
    // Requests are still added to a row that already exists.
    expect(explains.rows[0]).toMatchObject({ key: 'k0', times: 2 })
  })

  it('holds original explanations only up to the limit of the run, and keeps only the numbers of later runs', () => {
    const big = 'x'.repeat(MAX_EXPLAIN_RAW - 5)
    const explains = add([made('a', 1, { raw: big }), made('b', 2, { raw: 'toolong' }), made('c', 3, { raw: 'fits' })])

    expect(explains.rows.map((row) => row.runs[0]?.raw?.length ?? null)).toEqual([big.length, null, 4])
    expect(explains.rows[1]).toMatchObject({ returned: 1, reads: 2 })
    expect(explains.rawSize).toBe(big.length + 4)
  })
})
