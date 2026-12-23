import { beforeAll, describe, expect, it, vi } from 'vitest'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'
import type { JsQueryCounts } from '../entrypoints/app.content/firestore/jsQuery/counts'
import type { JsQueryHttpRequest, JsQueryHttpResponse } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { addSources, sourcesOf } from '../entrypoints/app.content/firestore/jsQuery/sources'
import type { JsQuerySource } from '../entrypoints/app.content/firestore/jsQuery/sources'
import {
  assertReadOnly,
  parseFirestoreFetch,
  refusedAnswer,
  sendFirestoreFetch,
} from '../entrypoints/background/google/firestoreFetch'
import { json, NETWORK_ERROR, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// **This is a regression test.** Puts requests made by the real SDK through the wall (google/firestoreFetch.ts), the
// counting (counts.ts) and the places read (sources.ts) (2026-12-17). These are requests the bundle produced, not
// handwritten ones, so if upgrading the SDK changes their shape, it is caught here. The answers imitate shapes seen
// from the real server.
// It protects: a request refused by the wall becomes an error the user's code can catch, a response that failed midway
// does not end with only the documents before the failure, and a reference in a written value is not caught by the
// wall.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'
const FOREIGN = 'projects/other/databases/(default)'
const NOW = '2026-12-17T00:00:00.000000Z'

const doc = (path: string) => ({ name: `${ROOT}/${path}`, fields: {}, createTime: NOW, updateTime: NOW })
const found = (path: string) => ({ document: doc(path), readTime: NOW })

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 60_000)

/** Runs the code and counts what went back and forth the way the runner does. */
async function run(code: string, answer: JsQueryAnswer) {
  const total: JsQueryCounts = { reads: 0, readUnits: 0, writes: 0, deletes: 0 }
  const deletes = new Map<string, number>()
  let sources: readonly JsQuerySource[] = []
  const result = await runJsQuery({
    code,
    target: TARGET,
    answer: async (request, parsed) => {
      const response = await answer(request, parsed)

      if (response !== NETWORK_ERROR) {
        const counts = countsOf(request, response, deletes)

        total.reads += counts.reads
        total.readUnits += counts.readUnits
        total.writes += counts.writes
        total.deletes += counts.deletes
        sources = addSources(sources, sourcesOf(request, response, TARGET))
      }

      return response
    },
  })

  return { ...result, counts: total, sources }
}

/**
 * The answer the background gives to that request, going through the refusals of the wall and responses that failed
 * midway.
 */
async function throughBackground(
  request: JsQueryHttpRequest,
  status: number,
  body: string,
): Promise<JsQueryHttpResponse> {
  vi.stubGlobal('fetch', async () => new Response(body, { status }))

  try {
    const { headers, ...rest } = await sendFirestoreFetch(parseFirestoreFetch(request), 'token')

    return { status: rest.status, headers, body: rest.body }
  } finally {
    vi.unstubAllGlobals()
  }
}

describe('the wall and the SDK', () => {
  it('the answer to a refusal is an INVALID_ARGUMENT that code can catch', async () => {
    const refused = (() => {
      try {
        parseFirestoreFetch({
          url: `https://firestore.googleapis.com/v1/${ROOT}:commit`,
          method: 'POST',
          headers: {},
          body: JSON.stringify({ writes: [{ delete: `${FOREIGN}/documents/c/d` }] }),
        })
      } catch (e) {
        return refusedAnswer(e)
      }
    })()
    const { outcome } = await run(
      `try {
  await db.doc('users/a').set({ a: 1 })
} catch (e) {
  return { code: e.code, message: e.message }
}`,
      () => refused ?? NETWORK_ERROR,
    )

    expect(outcome).toMatchObject({
      ok: true,
      value: { code: 3, message: expect.stringContaining(`The request names another database: ${FOREIGN}`) },
    })
  })

  it('a write that copies a reference to another database is not caught by the wall', async () => {
    const commits: JsQueryHttpRequest[] = []
    const { outcome, wallErrors, counts } = await run(
      `const other = new Firestore({ databaseId: 'staging' })
await db.doc('users/a').set({ owner: other.doc('users/kim'), log: '//firestore.googleapis.com/${FOREIGN}/documents/x/y' })
await db.doc('users/a').update({ owners: FieldValue.arrayUnion(other.doc('users/lee')) })
return 'ok'`,
      (request, parsed) => {
        if (parsed.rpc === 'commit') {
          commits.push(request)
        }

        return json({ writeResults: [{ updateTime: NOW }], commitTime: NOW })
      },
    )

    expect({ outcome, wallErrors }).toEqual({ outcome: { ok: true, value: 'ok' }, wallErrors: [] })
    expect(commits.map(({ body }) => /databases\/staging\/documents\/users\/(kim|lee)/.exec(body ?? '')?.[1])).toEqual([
      'kim',
      'lee',
    ])
    expect(counts).toEqual({ reads: 0, readUnits: 0, writes: 2, deletes: 0 })
  })

  it('a query that failed midway is read again and does not end with only the documents before the failure', async () => {
    let calls = 0
    const { outcome } = await run(`return (await db.collection('users').get()).size`, (request) => {
      calls += 1

      return throughBackground(
        request,
        200,
        JSON.stringify(
          calls === 1
            ? [found('users/a'), { error: { code: 503, message: 'unavailable', status: 'UNAVAILABLE' } }]
            : [found('users/a'), found('users/b')],
        ),
      )
    })

    expect(outcome).toEqual({ ok: true, value: 2 })
    expect(calls).toBe(2)
  })

  it('a reading pipeline from the SDK passes read-only, even when it selects a field called `stages`', async () => {
    const { outcome, requests } = await run(
      `const rows = await db.pipeline().collection('jobs').addFields(map({ stages: [1, 2] }).as('plan')).limit(5).execute()
return rows.results.length`,
      () => json([{ results: [{ name: `${ROOT}/jobs/a`, fields: {} }], executionTime: NOW }]),
    )

    expect(outcome).toEqual({ ok: true, value: 1 })
    expect(requests.length).toBeGreaterThan(0)

    for (const request of requests) {
      expect(() => assertReadOnly(parseFirestoreFetch(request))).not.toThrow()
    }
  })
})

describe('numbers and places counted from the requests of the SDK', () => {
  it('offset, sort and conditions', async () => {
    const { counts, sources } = await run(
      `await db.collection('orders').where('total', '>', 3).offset(10).limit(2).get()
await db.collection('orders').limit(2).get()
return null`,
      (request) =>
        json(
          request.body?.includes('"offset"')
            ? [{ readTime: NOW, skippedResults: 10 }, found('orders/a'), found('orders/b')]
            : [found('orders/a')],
        ),
    )

    expect(counts).toEqual({ reads: 13, readUnits: 0, writes: 0, deletes: 0 })
    expect(sources).toEqual([
      { path: 'orders', kind: 'documents', count: 2, filtered: true },
      { path: 'orders', kind: 'documents', count: 1 },
    ])
  })

  it('aliases of count() and sum()', async () => {
    const aggregate =
      (fields: object): JsQueryAnswer =>
      () =>
        json([{ result: { aggregateFields: fields }, readTime: NOW }])
    const counted = await run(
      `return (await db.collection('orders').count().get()).data().count`,
      (request, parsed) => {
        const alias = (parsed.json as any).structuredAggregationQuery.aggregations[0].alias

        return aggregate({ [alias]: { integerValue: '2500' } })(request, parsed)
      },
    )
    const summed = await run(
      `return (await db.collection('orders').aggregate({ n: AggregateField.sum('total') }).get()).data().n`,
      (request, parsed) => {
        const alias = (parsed.json as any).structuredAggregationQuery.aggregations[0].alias

        return aggregate({ [alias]: { integerValue: '9000000' } })(request, parsed)
      },
    )

    expect(counted.outcome).toEqual({ ok: true, value: 2500 })
    expect(counted.counts.reads).toBe(3)
    expect(summed.outcome).toEqual({ ok: true, value: 9000000 })
    expect(summed.counts.reads).toBe(1)
  })

  it('union, documents and subpipelines of a pipeline', async () => {
    const pipeline = async (code: string, results: object[]) =>
      (await run(`return (await ${code}.execute()).results.length`, () => json([{ results, executionTime: NOW }])))
        .sources

    expect(
      await pipeline(`db.pipeline().collection('a').union(db.pipeline().collection('b'))`, [doc('a/1'), doc('b/1')]),
    ).toEqual([
      { path: 'a', kind: 'documents', count: 1 },
      { path: 'b', kind: 'documents', count: 1 },
    ])
    expect(await pipeline(`db.pipeline().documents([db.doc('a/1'), db.doc('b/1')])`, [doc('a/1')])).toEqual([
      { path: 'a', kind: 'documents', count: 1 },
      { path: 'b', kind: 'documents', count: 0 },
    ])
    expect(
      await pipeline(`db.pipeline().collection('a').where(field('x').equal(1)).select('x')`, [{ fields: {} }]),
    ).toEqual([{ path: 'a', kind: 'documents', count: 1, filtered: true }])
  })

  it('explain() adds no place read, while analyze does', async () => {
    const { outcome, sources } = await run(
      `await db.collection('orders').explain()
await db.collection('orders').limit(1).explain({ analyze: true })
return 'ok'`,
      (request) =>
        json(
          request.body?.includes('"analyze"')
            ? [
                found('orders/a'),
                {
                  explainMetrics: {
                    planSummary: { indexesUsed: [] },
                    executionStats: { resultsReturned: '1', readOperations: '1', executionDuration: '0.01s' },
                  },
                  readTime: NOW,
                },
              ]
            : [{ explainMetrics: { planSummary: { indexesUsed: [] } } }],
        ),
    )

    expect(outcome).toEqual({ ok: true, value: 'ok' })
    expect(sources).toEqual([{ path: 'orders', kind: 'documents', count: 1 }])
  })
})
