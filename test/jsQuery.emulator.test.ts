import { beforeAll, describe, expect, it } from 'vitest'
import type { JsQueryHttpResponse } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { EMULATOR_PROJECT, EMULATOR_TOKEN } from '../scripts/seed-http.mjs'
import { prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The emulator smoke test of script stage 1 (2026-12-16): runs the real bundle like a Worker
// (test/helpers/jsQueryHarness.ts) and sends the requests to a local Firestore emulator. It checks that Firestore
// itself, not fake responses, accepts the SDK's REST requests (numeric enum encoding, transactions, BulkWriter, …).
// Every request goes through the background's wall first.
//
// **Run it with `pnpm jsquery:smoke`**, which starts the emulator (Java 21 or later, scripts/emulator-java.mjs), runs
// only this file and shuts it down. A plain `pnpm test:run` skips it (there is no `FIRESTORE_EMULATOR_HOST`). A change
// that upgrades the SDK or gax version is merged only if this passes.

const HOST = process.env.FIRESTORE_EMULATOR_HOST
const TARGET = { projectId: EMULATOR_PROJECT, databaseId: '(default)' }
const PREFIX = `jsq_${Date.now().toString(36)}`

/**
 * Sends a request that passed the wall to the emulator. The headers are only those the wall passes on, plus the admin
 * token.
 */
const emulator: JsQueryAnswer = async (_, parsed) => {
  const url = new URL(parsed.url)
  const response = await fetch(`http://${HOST}${url.pathname}${url.search}`, {
    method: parsed.method,
    headers: { ...parsed.headers, Authorization: `Bearer ${EMULATOR_TOKEN}` },
    body: parsed.method === 'GET' || parsed.method === 'DELETE' ? undefined : parsed.body,
  })
  const result: JsQueryHttpResponse = { status: response.status, headers: {}, body: await response.text() }
  const type = response.headers.get('content-type')

  if (type !== null) {
    result.headers['content-type'] = type
  }

  return result
}

async function run(code: string) {
  const result = await runJsQuery({ code, target: TARGET, answer: emulator, timeoutMs: 30_000 })

  expect(result.wallErrors).toEqual([])

  return result
}

describe.skipIf(!HOST)('emulator smoke test', () => {
  beforeAll(async () => {
    await prepareJsQueryBundle()
  }, 120_000)

  it('writes and reads: batch, field values, query, aggregation, transaction, getAll, listCollections', async () => {
    const result = await run(`
const col = db.collection('${PREFIX}_items')
const batch = db.batch()
batch.set(col.doc('a'), { n: 1, tags: ['x'], at: Timestamp.fromMillis(0), where: new GeoPoint(37.5, 127), nested: { deep: true } })
batch.set(col.doc('b'), { n: 2, tags: [] })
batch.set(col.doc('c'), { n: 3, tags: ['y'] })
await batch.commit()

await col.doc('a').update({ n: FieldValue.increment(10), tags: FieldValue.arrayUnion('z'), t: FieldValue.serverTimestamp() })

const top = await col.where('n', '>=', 2).orderBy('n', 'desc').limit(2).get()
const count = await col.count().get()
const sum = await col.aggregate({ total: AggregateField.sum('n') }).get()

await db.runTransaction(async (tx) => {
  const b = await tx.get(col.doc('b'))
  tx.update(col.doc('b'), { n: b.get('n') * 100 })
})

const [a, b, missing] = await db.getAll(col.doc('a'), col.doc('b'), col.doc('nope'))
const collections = (await db.listCollections()).map((c) => c.id)
const sub = await col.doc('a').collection('sub').add({ k: 1 })
const group = await db.collectionGroup('sub').where('k', '==', 1).get()

return {
  top: top.docs.map((d) => d.id),
  count: count.data().count,
  sum: sum.data().total,
  a: a.data(),
  b: b.get('n'),
  missing: missing.exists,
  listed: collections.includes('${PREFIX}_items'),
  sub: sub.path.startsWith('${PREFIX}_items/a/sub/'),
  group: group.size >= 1,
}
`)

    expect(result.outcome).toMatchObject({
      ok: true,
      value: {
        top: ['a', 'c'],
        count: 3,
        sum: 16,
        a: {
          n: 11,
          tags: ['x', 'z'],
          at: { $fx: 'timestamp', seconds: 0, nanoseconds: 0 },
          where: { $fx: 'geoPoint', latitude: 37.5, longitude: 127 },
          nested: { deep: true },
          t: { $fx: 'timestamp' },
        },
        b: 200,
        missing: false,
        listed: true,
        sub: true,
        group: true,
      },
    })
  })

  it('BulkWriter and recursiveDelete delete with batchWrite', async () => {
    const result = await run(`
const col = db.collection('${PREFIX}_bulk')
const writer = db.bulkWriter()
for (let i = 0; i < 30; i += 1) writer.set(col.doc('d' + i), { i })
await writer.close()
const before = (await col.count().get()).data().count
await db.recursiveDelete(col)
const after = (await col.count().get()).data().count
return { before, after }
`)

    expect(result.outcome).toEqual({ ok: true, value: { before: 30, after: 0 } })
  })

  it('a Firestore error, not a rules or permission error, becomes an SDK exception: updating a missing document is NOT_FOUND', async () => {
    const result = await run(`\nawait db.doc('${PREFIX}_items/never').update({ a: 1 })`)

    expect(result.outcome).toMatchObject({ ok: false, error: { kind: 'exception', code: 'NOT_FOUND', line: 2 } })
  })

  it('cleans up', async () => {
    const result = await run(`await db.recursiveDelete(db.collection('${PREFIX}_items'))\nreturn 'ok'`)

    expect(result.outcome).toEqual({ ok: true, value: 'ok' })
  })
})
