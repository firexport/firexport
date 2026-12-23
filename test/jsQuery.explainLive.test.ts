import { isDeepStrictEqual } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exchangeWithExplain, newExplainLoading } from '../entrypoints/app.content/firestore/jsQuery/explainExchange'
import { explainRpcOf, ownExplainOf } from '../entrypoints/app.content/firestore/jsQuery/explainWire'
import type { ExplainRpc } from '../entrypoints/app.content/firestore/jsQuery/explainWire'
import type { JsQueryHttpRequest, JsQueryHttpResponse } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { bodyOf } from '../entrypoints/app.content/firestore/jsQuery/wire'
import { parseFirestoreFetch, readFetchPart, sendFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import type { ParsedFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import { prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer, JsQueryHarnessResult } from './helpers/jsQueryHarness'

// Compares the script's query explain (2026-12-19) against the real server by running the same code twice with the real
// bundle. One run sends the requests as they are. The other attaches the explanation and strips it by exactly the rules
// the runner uses (`exchangeWithExplain` in explainExchange.ts). **What the code receives must be the same**: the
// returned value, the logs and the order of the requests the SDK sent. A response with the explanation stripped **must
// equal the response without an explanation at the same read time** (for requests outside a transaction, the original
// request is sent once more with `readTime` written in). On Standard they are equal to the character. For Enterprise
// pipelines the server writes the field order of documents differently in every response (unrelated to the explanation:
// sending the same request twice also differs), so the read values are compared. In a pipeline without a sort the row
// order also differs per response, so the rows are put in name order before comparing.
//
// The requests pass the background's wall (`parseFirestoreFetch` → `sendFirestoreFetch`) and go to the real Firestore.
// For a failed request or a response caught by validation, the original request is sent again as the rules say, and
// that answer is given. One piece of code is one run: the memory of places that refused (`refused`) and the failure
// count start fresh for each.
//
// **Run it with `pnpm jsquery:explain`** (scripts/jsquery-explain-compare.mjs, which gets the token from gcloud). A
// plain `pnpm test:run` skips it. It needs a test project with the seed (`pnpm seed`): the Standard `(default)` and one
// Enterprise (native) database. The four documents for vector search are seeded here and deleted at the end
// (`fx_vectors/xq*`; the seed creates the index).
//
// Requests with explain options are reads too and are billed only once. One run costs about 10,000 reads.

const TOKEN = process.env.FIREXPORT_EXPLAIN_TOKEN ?? ''
const PROJECT = process.env.FIREXPORT_EXPLAIN_PROJECT ?? ''
const STANDARD = { projectId: PROJECT, databaseId: '(default)' }
const ENTERPRISE = { projectId: PROJECT, databaseId: process.env.FIREXPORT_EXPLAIN_ENTERPRISE ?? 'enerprise-mode' }

type Target = typeof STANDARD

/** How one request sent with an explanation ended. */
type Sent = {
  rpc: ExplainRpc
  /**
   * `cut` stripped · `none` succeeded but had no explanation · `resent` failed, so the original request was sent again
   * · `unsound` caught by validation, so it was sent again.
   */
  how: 'cut' | 'none' | 'resent' | 'unsound'
  status: number
  /**
   * Comparison with the response without an explanation at the same read time: `bytes` equal to the character · `value`
   * the read values are equal (only the field order differs) · `rows` even the row order differs but the rows are the
   * same (a pipeline without a sort) · `differs` different. null if it could not be compared (inside a transaction).
   */
  pinned: 'bytes' | 'value' | 'rows' | 'differs' | null
}

type Row = { db: string; shape: string; requests: number; loaded: string; bytes: string; same: boolean }

const table: Row[] = []
const PINNED_MARK = { bytes: '=', value: '≈', rows: '~', differs: '≠', none: '·' }

/**
 * Sends a request that passed the wall to Google and joins the chunks of a large response (the job of the runner's
 * `forward`).
 */
async function send(parsed: ParsedFirestoreFetch): Promise<JsQueryHttpResponse> {
  const answer = await sendFirestoreFetch(parsed, TOKEN)
  let body = answer.body

  for (let index = 2; index <= answer.parts; index += 1) {
    body += readFetchPart(answer.partsKey, index)
  }

  return { status: answer.status, headers: answer.headers, body }
}

const plain: JsQueryAnswer = (_, parsed) => send(parsed)

/**
 * Exchanges by exactly the runner's rules: attaches the explanation, strips it, and sends the original request again
 * when the result cannot be trusted. `isEnterprise` null means the edition is unknown.
 */
function loading(isEnterprise: boolean | null, sent: Sent[]): JsQueryAnswer {
  const state = newExplainLoading()
  const refused = new Set<string>()

  return async (request) => {
    const statuses: number[] = []
    const { result, how } = await exchangeWithExplain(request, {
      send: async (one) => {
        const answer = await send(parseFirestoreFetch(one))

        statuses.push(answer.status)

        return answer
      },
      isEnterprise,
      loading: state,
      refused,
    })
    const rpc = explainRpcOf(request)

    if (how === 'plain' || rpc === null) {
      return result
    }

    const pinned = how === 'cut' ? pinnedAt(request, readTimeOf(result.body)) : null

    sent.push({
      rpc,
      how,
      // The answer to the request that carried the explanation, which is the one sent first.
      status: statuses[0] ?? 0,
      pinned: pinned === null ? null : samenessOf(result.body, (await send(parseFirestoreFetch(pinned))).body),
    })

    return result
  }
}

function samenessOf(cut: string, plainBody: string): Sent['pinned'] {
  if (cut === plainBody) {
    return 'bytes'
  }

  const [mine, theirs] = [JSON.parse(cut), JSON.parse(plainBody)]

  if (isDeepStrictEqual(mine, theirs)) {
    return 'value'
  }

  return isDeepStrictEqual(byName(mine), byName(theirs)) ? 'rows' : 'differs'
}

/**
 * The rows of a pipeline response regardless of how they are split into chunks and in what order: the rows sorted by
 * name, and the remaining members of each chunk.
 */
function byName(chunks: unknown): unknown {
  const list = Array.isArray(chunks) ? (chunks as Record<string, unknown>[]) : []
  const rows = list.flatMap((chunk) => (Array.isArray(chunk.results) ? (chunk.results as { name?: string }[]) : []))

  return {
    rows: [...rows].sort((a, b) => String(a.name).localeCompare(String(b.name))),
    rest: list.map(({ results: _, ...rest }) => rest),
  }
}

/**
 * The time the response was read at: `readTime` of an element for queries and aggregations, `executionTime` for
 * pipelines.
 */
function readTimeOf(body: string): string | null {
  const elements: unknown = JSON.parse(body)
  const last = Array.isArray(elements) ? (elements.at(-1) as Record<string, unknown> | undefined) : undefined
  const time = last?.readTime ?? last?.executionTime

  return typeof time === 'string' ? time : null
}

/**
 * The original request with that read time written in. null for a request inside a transaction or one that already has
 * a time.
 */
function pinnedAt(request: JsQueryHttpRequest, readTime: string | null): JsQueryHttpRequest | null {
  const body = bodyOf(request) as Record<string, unknown> | null

  if (readTime === null || body === null || 'transaction' in body || 'newTransaction' in body || 'readTime' in body) {
    return null
  }

  return { ...request, body: JSON.stringify({ ...body, readTime }) }
}

const placesOf = (result: JsQueryHarnessResult) =>
  result.requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)
const logsOf = (result: JsQueryHarnessResult) => result.logs.map((log) => `${log.level} ${log.text}`)

/**
 * Runs the same code once as is and once with explanations attached, and compares. `hows` is how the requests with an
 * explanation ended (in the order sent; requests sent at the same time are sorted before comparing).
 */
async function compare(options: {
  shape: string
  target: Target
  isEnterprise: boolean | null
  code: string
  hows: Sent['how'][]
}): Promise<{ plain: JsQueryHarnessResult; loaded: JsQueryHarnessResult; sent: Sent[] }> {
  const sent: Sent[] = []
  const first = await runJsQuery({ code: options.code, target: options.target, answer: plain, timeoutMs: 60_000 })
  const second = await runJsQuery({
    code: options.code,
    target: options.target,
    answer: loading(options.isEnterprise, sent),
    timeoutMs: 60_000,
  })
  const same =
    JSON.stringify(second.outcome) === JSON.stringify(first.outcome) &&
    JSON.stringify(logsOf(second)) === JSON.stringify(logsOf(first))

  table.push({
    db: options.target.databaseId,
    shape: options.shape,
    requests: first.requests.length,
    loaded: sent.map((one) => one.how).join(' ') || '—',
    bytes:
      sent
        .filter((one) => one.how === 'cut')
        .map((one) => PINNED_MARK[one.pinned ?? 'none'])
        .join('') || '—',
    same,
  })

  expect(first.wallErrors).toEqual([])
  expect(second.wallErrors).toEqual([])
  expect(second.outcome).toEqual(first.outcome)
  expect(logsOf(second)).toEqual(logsOf(first))
  expect(placesOf(second)).toEqual(placesOf(first))
  expect(second.lateRequests).toBe(first.lateRequests)
  expect(sent.map((one) => one.how).sort()).toEqual([...options.hows].sort())
  expect(sent.filter((one) => one.pinned === 'differs')).toEqual([])
  // On Standard they are equal to the character.
  expect(sent.filter((one) => one.rpc !== 'executePipeline' && one.pinned !== 'bytes' && one.pinned !== null)).toEqual(
    [],
  )

  return { plain: first, loaded: second, sent }
}

/** Documents as [id, data]. Things that differ per run, such as the read time, are not returned. */
const DOCS = '(snap) => snap.docs.map((d) => [d.ref.path, d.data(), d.createTime, d.updateTime])'
const ROWS =
  '(snap) => snap.results.map((r) => [r.ref?.path ?? null, r.data(), r.createTime ?? null, r.updateTime ?? null])'

/** One-line query shapes: calls `get()` on one expression and returns the documents. */
const got = (query: string) => `const docs = ${DOCS}\nreturn docs(await ${query}.get())`
const ran = (pipeline: string) => `const rows = ${ROWS}\nreturn rows(await ${pipeline}.execute())`

describe.skipIf(TOKEN === '' || PROJECT === '')('query explain: comparison with the real server', () => {
  beforeAll(async () => {
    await prepareJsQueryBundle()

    for (const target of [STANDARD, ENTERPRISE]) {
      const seeded = await runJsQuery({
        target,
        answer: plain,
        timeoutMs: 60_000,
        code: `
const col = db.collection('fx_vectors')
const batch = db.batch()
batch.set(col.doc('xq1'), { category: 'a', embedding: FieldValue.vector([1, 0, 0]), label: '가' })
batch.set(col.doc('xq2'), { category: 'a', embedding: FieldValue.vector([0.9, 0.1, 0]), label: '나' })
batch.set(col.doc('xq3'), { category: 'a', embedding: FieldValue.vector([0, 1, 0]), label: '다' })
batch.set(col.doc('xq4'), { category: 'b', embedding: FieldValue.vector([0, 0, 1]), label: '라' })
await batch.commit()
return 'seeded'`,
      })

      expect(seeded.outcome).toEqual({ ok: true, value: 'seeded' })
    }
  }, 180_000)

  afterAll(async () => {
    for (const target of [STANDARD, ENTERPRISE]) {
      await runJsQuery({
        target,
        answer: plain,
        timeoutMs: 60_000,
        code: `
const batch = db.batch()
for (const id of ['xq1', 'xq2', 'xq3', 'xq4']) batch.delete(db.doc('fx_vectors/' + id))
await batch.commit()`,
      })
    }

    console.table(table)
  }, 120_000)

  describe('Standard: attaches to queries and aggregations', () => {
    const standard = (shape: string, code: string, hows: Sent['how'][] = ['cut']) =>
      it(shape, () => compare({ shape, target: STANDARD, isEnterprise: false, code, hows }), 120_000)

    standard('where ==', got(`db.collection('fx_basic').where('active', '==', true)`))
    standard('where in', got(`db.collection('fx_basic').where('name', 'in', ['item 1', 'item 3', 'no such name'])`))
    standard('where not-in', got(`db.collection('fx_basic').where('name', 'not-in', ['item 1', 'item 3'])`))
    standard('where array-contains', got(`db.collection('fx_types').where('v', 'array-contains', 'a')`))
    standard(
      'where array-contains-any',
      got(`db.collection('fx_types').where('v', 'array-contains-any', ['a', 2, true])`),
    )
    standard('where !=', got(`db.collection('fx_basic').where('price', '!=', 2001)`))
    standard('two ranges', got(`db.collection('fx_basic').where('price', '>', 1000.5).where('price', '<=', 5002.5)`))
    standard(
      'or',
      got(
        `db.collection('fx_basic').where(Filter.or(Filter.where('name', '==', 'item 1'), Filter.where('active', '==', true)))`,
      ),
    )
    standard('cursor: value', got(`db.collection('fx_paging').orderBy('n').startAfter(10).endAt(20)`))
    standard(
      'cursor: document',
      `
const docs = ${DOCS}
const col = db.collection('fx_paging')
const first = await col.orderBy('n', 'desc').limit(3).get()
const next = await col.orderBy('n', 'desc').startAfter(first.docs[2]).limit(3).get()
return [docs(first), docs(next)]`,
      ['cut', 'cut'],
    )
    standard('limitToLast', got(`db.collection('fx_paging').orderBy('n').limitToLast(5)`))
    standard('offset', got(`db.collection('fx_paging').orderBy('n').offset(5).limit(3)`))
    standard('collection group', got(`db.collectionGroup('fx_group')`))
    standard(
      'collection group: composite index',
      got(`db.collectionGroup('fx_group').where('kind', '==', 'x').orderBy('n', 'desc')`),
    )
    standard('field selection', got(`db.collection('fx_basic').select('name', 'price')`))
    standard('subcollection', got(`db.collection('fx_parent/pa/fx_group').orderBy('n', 'desc')`))
    standard('empty result: condition', got(`db.collection('fx_basic').where('name', '==', 'no such name')`))
    standard('empty result: missing collection', got(`db.collection('fx_explain_none')`))
    standard('value shapes', got(`db.collection('fx_types')`))
    standard('large integers', got(`db.collection('fx_int64')`))
    standard('sparse fields', got(`db.collection('fx_sparse').orderBy('a')`))
    standard('1,000 documents', got(`db.collection('fx_bulk_1k')`))
    standard(
      'stream()',
      `
const ids = []
for await (const doc of db.collection('fx_paging').orderBy('n').limit(30).stream()) ids.push([doc.id, doc.data()])
console.log('documents received', ids.length)
return ids`,
    )
    standard(
      'aggregation: count',
      `return (await db.collection('fx_basic').where('active', '==', true).count().get()).data()`,
    )
    standard(
      'aggregation: sum, average, count',
      `
const snap = await db.collection('fx_basic').aggregate({
  total: AggregateField.sum('price'),
  mean: AggregateField.average('price'),
  rows: AggregateField.count(),
}).get()
return snap.data()`,
    )
    standard('aggregation: collection group', `return (await db.collectionGroup('fx_group').count().get()).data()`)
    standard(
      'aggregation: empty collection',
      `
const snap = await db.collection('fx_explain_none').aggregate({
  total: AggregateField.sum('price'),
  mean: AggregateField.average('price'),
  rows: AggregateField.count(),
}).get()
return snap.data()`,
    )
    standard(
      'vector search',
      got(
        `db.collection('fx_vectors').where('category', '==', 'a').findNearest({ vectorField: 'embedding', queryVector: [1, 0, 0], limit: 3, distanceMeasure: 'EUCLIDEAN', distanceResultField: 'distance' })`,
      ),
    )
    standard(
      'loop: several requests',
      `
const out = {}
for (const parent of ['pa', 'pb']) {
  const col = db.collection('fx_parent/' + parent + '/fx_group')
  out[parent] = [(await col.count().get()).data().count, (await col.where('n', '>=', 2).get()).size]
  console.log(parent, out[parent])
}
return out`,
      ['cut', 'cut', 'cut', 'cut'],
    )
    standard(
      'several at the same time',
      `
const docs = ${DOCS}
const snaps = await Promise.all([1, 2, 3, 4, 5].map((page) => db.collection('fx_paging').where('page', '==', page).get()))
return snaps.map(docs)`,
      ['cut', 'cut', 'cut', 'cut', 'cut'],
    )

    it('a query without its index: the request with an explanation fails with the same error, and the code receives the answer to the original request', async () => {
      const { plain: first } = await compare({
        shape: 'query without its index',
        target: STANDARD,
        isEnterprise: false,
        code: got(`db.collection('fx_basic').where('active', '==', true).orderBy('price')`),
        hows: ['resent'],
      })

      expect(first.outcome).toMatchObject({ ok: false, error: { kind: 'exception', code: 'FAILED_PRECONDITION' } })
    }, 120_000)

    it('reads inside a transaction keep the transaction of the first response', async () => {
      const { sent } = await compare({
        shape: 'transaction (read and write)',
        target: STANDARD,
        isEnterprise: false,
        hows: ['cut', 'cut', 'cut'],
        code: `
const docs = ${DOCS}
return db.runTransaction(async (tx) => {
  const active = await tx.get(db.collection('fx_basic').where('active', '==', true))
  const count = await tx.get(db.collection('fx_basic').count())
  const one = await tx.get(db.doc('fx_basic/b1'))
  const paged = await tx.get(db.collection('fx_paging').orderBy('n').limit(2))
  return [docs(active), count.data(), one.data(), docs(paged)]
})`,
      })

      expect(sent.every((one) => one.pinned === null)).toBe(true)
    }, 120_000)

    standard(
      'transaction (read-only)',
      `
const docs = ${DOCS}
return db.runTransaction(async (tx) => {
  const active = await tx.get(db.collection('fx_basic').where('active', '==', false))
  const sum = await tx.get(db.collection('fx_basic').aggregate({ total: AggregateField.sum('qty') }))
  return [docs(active), sum.data()]
}, { readOnly: true })`,
      ['cut', 'cut'],
    )

    standard(
      'requests without an explanation: documents, getAll, lists',
      `
const one = await db.doc('fx_basic/b1').get()
const many = await db.getAll(db.doc('fx_basic/b2'), db.doc('fx_basic/missing'))
const listed = await db.collection('fx_parent').listDocuments()
const roots = await db.listCollections()
const subs = await db.doc('fx_parent/pa').listCollections()
return [one.data(), many.map((d) => d.exists), listed.map((d) => d.path), roots.length > 0, subs.map((c) => c.id)]`,
      [],
    )

    it('an explain set by the code itself is neither attached nor stripped', async () => {
      const code = `
const analyzed = await db.collection('fx_basic').where('active', '==', true).explain({ analyze: true })
const planned = await db.collection('fx_basic').where('active', '==', true).explain()
const counted = await db.collection('fx_basic').count().explain({ analyze: true })
return {
  docs: analyzed.snapshot.docs.map((d) => [d.id, d.data()]),
  returned: analyzed.metrics.executionStats.resultsReturned,
  indexes: analyzed.metrics.planSummary.indexesUsed,
  planned: [planned.snapshot, planned.metrics.executionStats, planned.metrics.planSummary.indexesUsed],
  counted: [counted.snapshot.data(), counted.metrics.executionStats.resultsReturned],
}`
      const { loaded } = await compare({
        shape: 'explain set by the code',
        target: STANDARD,
        isEnterprise: false,
        code,
        hows: [],
      })

      expect(loaded.requests.map(ownExplainOf)).toEqual(['analyze', 'plan', 'analyze'])
      expect(loaded.outcome).toMatchObject({
        ok: true,
        value: { returned: 3, planned: [null, null, expect.anything()] },
      })
    }, 120_000)
  })

  describe('Enterprise: attaches to pipelines only', () => {
    const enterprise = (shape: string, code: string, hows: Sent['how'][] = ['cut']) =>
      it(shape, () => compare({ shape, target: ENTERPRISE, isEnterprise: true, code, hows }), 120_000)

    enterprise('sort and limit', ran(`db.pipeline().collection('fx_paging').sort(field('n').ascending()).limit(10)`))
    enterprise(
      'all documents (no sort)',
      `
const rows = ${ROWS}
const all = rows(await db.pipeline().collection('fx_paging').execute())
return all.sort((a, b) => (a[0] < b[0] ? -1 : 1))`,
    )
    enterprise(
      'where·aggregate',
      ran(
        `db.pipeline().collection('fx_basic').where(field('active').equal(true)).aggregate(countAll().as('rows'), field('price').sum().as('total'), field('price').average().as('mean'))`,
      ),
    )
    enterprise(
      'select·addFields',
      ran(
        `db.pipeline().collection('fx_basic').sort(field('price').descending()).select('name', field('price').multiply(2).as('double')).addFields(field('double').add(1).as('more'))`,
      ),
    )
    enterprise('no results', ran(`db.pipeline().collection('fx_basic').where(field('name').equal('no such name'))`))
    enterprise('missing collection', ran(`db.pipeline().collection('fx_explain_none')`))
    enterprise(
      'offset·limit',
      ran(`db.pipeline().collection('fx_paging').sort(field('n').descending()).offset(5).limit(3)`),
    )
    enterprise(
      'distinct',
      ran(`db.pipeline().collection('fx_paging').distinct('page').sort(field('page').ascending())`),
    )
    enterprise('collection group', ran(`db.pipeline().collectionGroup('fx_group').sort(field('__name__').ascending())`))
    enterprise('database()', ran(`db.pipeline().database().sort(field('__name__').ascending()).limit(7)`))
    enterprise('value shapes', ran(`db.pipeline().collection('fx_types').sort(field('__name__').ascending())`))
    enterprise('large integers', ran(`db.pipeline().collection('fx_int64').sort(field('__name__').ascending())`))
    enterprise(
      'vector search',
      ran(
        `db.pipeline().collection('fx_vectors').findNearest({ field: 'embedding', vectorValue: [1, 0, 0], distanceMeasure: 'euclidean', limit: 3, distanceField: 'distance' })`,
      ),
    )
    enterprise(
      'loop: several requests',
      `
const out = {}
for (const page of [1, 2, 3]) {
  const snap = await db.pipeline().collection('fx_paging').where(field('page').equal(page)).aggregate(countAll().as('rows')).execute()
  out[page] = snap.results[0].data()
  console.log(page, out[page])
}
return out`,
      ['cut', 'cut', 'cut'],
    )
    enterprise(
      'pipeline inside a transaction',
      `
const rows = ${ROWS}
return db.runTransaction(async (tx) => {
  const first = await tx.execute(db.pipeline().collection('fx_basic').sort(field('price').ascending()).limit(2))
  const second = await tx.execute(db.pipeline().collection('fx_basic').aggregate(countAll().as('rows')))
  return [rows(first), rows(second)]
})`,
      ['cut', 'cut'],
    )
    enterprise(
      'classic queries and aggregations: nothing attached when the edition is known',
      `
const docs = ${DOCS}
const snap = await db.collection('fx_basic').where('active', '==', true).get()
const count = await db.collection('fx_basic').count().get()
return [docs(snap).sort((a, b) => (a[0] < b[0] ? -1 : 1)), count.data()]`,
      [],
    )

    it('classic queries and aggregations: when the edition is unknown, the request with an explanation is refused and the code receives the answer to the original request', async () => {
      const { sent } = await compare({
        shape: 'classic query (edition unknown)',
        target: ENTERPRISE,
        isEnterprise: null,
        hows: ['resent', 'resent', 'cut'],
        code: `
const docs = ${DOCS}
const rows = ${ROWS}
const snap = await db.collection('fx_basic').where('active', '==', true).get()
const count = await db.collection('fx_basic').count().get()
const piped = await db.pipeline().collection('fx_basic').sort(field('price').ascending()).limit(1).execute()
return [docs(snap).sort((a, b) => (a[0] < b[0] ? -1 : 1)), count.data(), rows(piped)]`,
      })

      expect(sent.filter((one) => one.how === 'resent').map((one) => one.status)).toEqual([400, 400])
    }, 120_000)

    it('an explain set by the code itself is neither attached nor stripped', async () => {
      const code = `
const snap = await db.pipeline().collection('fx_basic').sort(field('price').ascending()).limit(2).execute({ explainOptions: { mode: 'analyze' } })
return { rows: snap.results.map((r) => [r.id, r.data()]), stats: typeof snap.explainStats?.text }`
      const { loaded } = await compare({
        shape: 'explain set by the code',
        target: ENTERPRISE,
        isEnterprise: true,
        code,
        hows: [],
      })

      expect(loaded.requests.map(ownExplainOf)).toEqual(['analyze'])
      expect(loaded.outcome).toMatchObject({ ok: true, value: { stats: 'string' } })
    }, 120_000)
  })

  describe('Standard: edition unknown', () => {
    it(
      'attaches to queries and aggregations',
      () =>
        compare({
          shape: 'query and aggregation (edition unknown)',
          target: STANDARD,
          isEnterprise: null,
          hows: ['cut', 'cut'],
          code: `
const docs = ${DOCS}
const snap = await db.collection('fx_basic').where('active', '==', true).get()
const count = await db.collection('fx_basic').count().get()
return [docs(snap), count.data()]`,
        }),
      120_000,
    )
  })
})
