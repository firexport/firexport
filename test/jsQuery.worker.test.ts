import { beforeAll, describe, expect, it } from 'vitest'
import type { JsQueryHttpRequest } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { assertReadOnly, parseFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import type { ParsedFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import { googleError, json, NETWORK_ERROR, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The spec of stage 1 of scripts (2026-12-16). Runs the real bundle (`jsquery/firestore.js`, @google-cloud/firestore +
// scripts/jsquery/worker.ts) the way the Worker does and answers with fake Firestore REST responses
// (test/helpers/jsQueryHarness.ts). It checks:
//  - Whether the requests the SDK makes have a shape that passes the background's wall (`parseFirestoreFetch`) and come
//    out without an auth header.
//  - Whether results, errors and logs arrive in the shape that goes to the screen (`JsValue`, `JsQueryError` and
//    `JsQueryLog` in protocol.ts), with editor line numbers.
//  - Whether code written like a Node script (`require('firebase-admin')`, `run()`, a Promise that is not awaited,
//    `process.exit`) runs as is.
//  - Whether what is blocked (onSnapshot, `require('fs')`, `fetch`) is an error that names it.
// The round trip with the real Firestore is in test/jsQuery.emulator.test.ts.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'
const NOW = '2026-12-16T00:00:00.000000Z'

function doc(path: string, fields: Record<string, unknown>) {
  return { name: `${ROOT}/${path}`, fields, createTime: NOW, updateTime: NOW }
}

/** Default answers per rpc. Tests override them. */
function fake(overrides: Partial<Record<string, JsQueryAnswer>> = {}): JsQueryAnswer {
  return (request: JsQueryHttpRequest, parsed: ParsedFirestoreFetch) => {
    const custom = overrides[parsed.rpc ?? parsed.method]

    if (custom) {
      return custom(request, parsed)
    }

    switch (parsed.rpc) {
      case 'runQuery':
        return json([{ readTime: NOW, document: doc('fx_basic/a', { n: { integerValue: '1' } }) }, { readTime: NOW }])
      case 'batchGet':
        return json([
          { found: doc('fx_basic/a', { n: { integerValue: '1' }, s: { stringValue: 'x' } }), readTime: NOW },
        ])
      case 'runAggregationQuery':
        return json([{ result: { aggregateFields: { aggregate_0: { integerValue: '7' } } }, readTime: NOW }])
      case 'commit':
        return json({ writeResults: [{ updateTime: NOW }], commitTime: NOW })
      case 'listCollectionIds':
        return json({ collectionIds: ['fx_basic'] })
      case 'executePipeline':
        return json([
          {
            results: [{ name: `${ROOT}/fx_basic/a`, fields: { n: { integerValue: '1' } } }],
            executionTime: NOW,
          },
        ])
    }

    return googleError(404, 'NOT_FOUND', 'no fake for this request')
  }
}

function run(code: string, answer: JsQueryAnswer = fake(), settleMs?: number) {
  return runJsQuery({ code, target: TARGET, answer, settleMs })
}

/** The path (the SDK sends `(default)` as `%28default%29`, and the wall decodes it). */
function pathOf(request: JsQueryHttpRequest | undefined): string {
  return decodeURIComponent(new URL(request?.url ?? '').pathname)
}

function bodyOf(request: JsQueryHttpRequest | undefined): any {
  return JSON.parse(request?.body ?? 'null')
}

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 120_000)

describe('request shape', () => {
  it('a query is one runQuery that passes the wall and has no auth header', async () => {
    const result = await run(`
const snap = await db.collection('fx_basic').where('n', '>=', 1).orderBy('n', 'desc').limit(2).get()
return snap
`)

    expect(result.wallErrors).toEqual([])
    expect(result.requests).toHaveLength(1)

    const [request] = result.requests

    expect(request?.method).toBe('POST')
    expect(pathOf(request)).toBe(`/v1/${ROOT}:runQuery`)
    expect(Object.keys(request?.headers ?? {}).map((name) => name.toLowerCase())).not.toContain('authorization')
    // INFO: The REST transport of gax sends `$alt=json;enum-encoding=int`, so enums are numbers (GREATER_THAN_OR_EQUAL
    // = 4, DESCENDING = 2). Firestore accepts this (tried out).
    expect(new URL(request?.url ?? '').searchParams.get('$alt')).toBe('json;enum-encoding=int')
    expect(bodyOf(request).structuredQuery).toMatchObject({
      from: [{ collectionId: 'fx_basic' }],
      where: { fieldFilter: { field: { fieldPath: 'n' }, op: 4, value: { integerValue: '1' } } },
      orderBy: [{ field: { fieldPath: 'n' }, direction: 2 }],
      limit: 2,
    })
    expect(result.outcome).toEqual({
      ok: true,
      value: {
        $fx: 'querySnapshot',
        size: 1,
        docs: [
          {
            $fx: 'document',
            id: 'a',
            path: 'fx_basic/a',
            exists: true,
            data: { n: 1 },
            // INFO: Stage 3 (2026-12-16): the two times of a document are carried as wire text (decimal places follow
            // the rules of proto3 JSON: none when 0).
            createTime: '2026-12-16T00:00:00Z',
            updateTime: '2026-12-16T00:00:00Z',
          },
        ],
      },
    })
  })

  it('document reads are batchGet and writes are commit, both with only the name of this database', async () => {
    const result = await run(`
await db.doc('fx_basic/a').get()
await db.collection('fx_basic').doc('b').set({ n: FieldValue.increment(1) }, { merge: true })
`)

    expect(result.wallErrors).toEqual([])
    expect(result.requests.map(pathOf)).toEqual([`/v1/${ROOT}:batchGet`, `/v1/${ROOT}:commit`])
    expect(bodyOf(result.requests[1]).writes[0]).toMatchObject({
      update: { name: `${ROOT}/fx_basic/b` },
      updateTransforms: [{ fieldPath: 'n', increment: { integerValue: '1' } }],
    })
    expect(result.outcome).toEqual({ ok: true, value: { $fx: 'undefined' } })
  })

  it('getFirestore("another DB") goes to that database of the same project', async () => {
    const result = await run(`await getFirestore('other-db').collection('c').count().get()`)

    expect(result.wallErrors).toEqual([])
    expect(pathOf(result.requests[0])).toBe(
      '/v1/projects/firexport-test/databases/other-db/documents:runAggregationQuery',
    )
  })

  it('does not open another project', async () => {
    const result = await run(`new Firestore({ projectId: 'someone-else' })`)

    expect(result.outcome).toMatchObject({
      ok: false,
      error: { kind: 'unavailable', name: "projectId 'someone-else'" },
    })
    expect(result.requests).toEqual([])
  })
})

describe('like a Node script', () => {
  it('require("firebase-admin") works in the namespaced style', async () => {
    const result = await run(`
const admin = require('firebase-admin')
admin.initializeApp({ credential: admin.credential.applicationDefault() })
const store = admin.firestore()
const counted = await store.collection('fx_basic').count().get()
return counted.data().count
`)

    expect(result.outcome).toEqual({ ok: true, value: 7 })
  })

  it('require("firebase-admin/firestore") works in the modular style too', async () => {
    const result = await run(`
const { getFirestore, FieldValue } = require('firebase-admin/firestore')
const store = getFirestore()
await store.doc('fx_basic/a').update({ t: FieldValue.serverTimestamp() })
return 'ok'
`)

    expect(result.outcome).toEqual({ ok: true, value: 'ok' })
    expect(bodyOf(result.requests[0]).writes[0].updateTransforms).toEqual([{ fieldPath: 't', setToServerValue: 1 }])
  })

  it('code with only function run() has it called once at the end, and its value is the result', async () => {
    const result = await run(
      `
async function run() {
  const snap = await db.doc('fx_basic/a').get()
  return snap.data()
}
`,
      fake(),
      100,
    )

    expect(result.outcome).toEqual({ ok: true, value: { n: 1, s: 'x' } })
    expect(result.requests).toHaveLength(1)
  })

  it('does not call run() again when the code calls it itself, for a function declaration and for a const', async () => {
    for (const code of [
      `async function run() { await db.doc('fx_basic/a').get() }\nawait run()`,
      `async function run() { await db.doc('fx_basic/a').get() }\nrun().then(() => console.log('done'))`,
      `const run = async () => { await db.doc('fx_basic/a').get() }\nrun()`,
    ]) {
      const result = await run(code, fake(), 100)

      expect(result.requests, code).toHaveLength(1)
      expect(result.lateRequests, code).toBe(0)
      expect(result.outcome.ok, code).toBe(true)
    }
  })

  it('a Promise that is not awaited runs to the end too, and the run ends after all requests sent have finished', async () => {
    const slow: JsQueryAnswer = async (request, parsed) => {
      await new Promise((wake) => setTimeout(wake, 50))
      return fake()(request, parsed)
    }
    const result = await run(
      `
db.collection('fx_basic').doc('d').set({ a: 1 }).then(() => console.log('written'))
console.log('body done')
`,
      slow,
    )

    expect(result.outcome).toEqual({ ok: true, value: { $fx: 'undefined' } })
    expect(result.logs.map((log) => log.text)).toEqual(['body done', 'written'])
  })

  it('process.exit(0) is a normal end and another number is an exit error, and the lines after it do not run', async () => {
    const zero = await run(`process.exit()\nawait db.doc('fx_basic/a').get()`)
    const two = await run(`process.exit(2)\nawait db.doc('fx_basic/a').get()`)

    expect(zero.outcome).toEqual({ ok: true, value: { $fx: 'undefined' } })
    expect(two.outcome).toEqual({ ok: false, error: { kind: 'exit', code: 2 } })
    expect([...zero.requests, ...two.requests]).toEqual([])
  })

  it('process.env is empty', async () => {
    expect((await run(`return Object.keys(process.env).length`)).outcome).toEqual({ ok: true, value: 0 })
    // The check of a script meant to run only in an emulator must not pass.
    expect(
      (await run(`return ['FIRESTORE_EMULATOR_HOST' in process.env, Object.hasOwn(process.env, 'GCLOUD_PROJECT')]`))
        .outcome,
    ).toEqual({ ok: true, value: [false, false] })
  })

  it('what is put into process.env becomes a string', async () => {
    expect(
      (await run(`process.env.DRY = false\nreturn [process.env.DRY, Object.keys(process.env), process.env.NONE]`))
        .outcome,
    ).toEqual({ ok: true, value: ['false', ['DRY'], { $fx: 'undefined' }] })
  })
})

describe('what is blocked', () => {
  it.each([
    ['onSnapshot', `db.collection('fx_basic').onSnapshot(() => {})`, 'onSnapshot'],
    ['onSnapshot of a document', `db.doc('fx_basic/a').onSnapshot(() => {})`, 'onSnapshot'],
    ['require("fs")', `require('fs').readFileSync('a')`, "require('fs')"],
    ['fetch', `await fetch('https://example.com')`, 'fetch'],
    ['self.fetch', `await self.fetch('https://example.com')`, 'fetch'],
    ['XMLHttpRequest', `new XMLHttpRequest()`, 'XMLHttpRequest'],
    ['importScripts', `importScripts('https://example.com/x.js')`, 'importScripts'],
  ])('%s is unavailable with its name and points to the line', async (_, line, name) => {
    const result = await run(`const a = 1\n\n${line}`)

    expect(result.outcome).toEqual({ ok: false, error: { kind: 'unavailable', name, line: 3 } })
    expect(result.requests).toEqual([])
  })
})

describe('errors', () => {
  it('a thrown exception has its name, message and editor line, and no bundle position in the stack', async () => {
    const result = await run(`const x = 1\n\nthrow new TypeError('boom')`)

    expect(result.outcome).toMatchObject({
      ok: false,
      error: { kind: 'exception', name: 'TypeError', message: 'boom', code: null, line: 3, indexUrl: null },
    })

    const stack = result.outcome.ok ? '' : (result.outcome.error as { stack: string }).stack

    expect(stack).toContain('code:3:')
    expect(stack).not.toContain('firestore.js')
    expect(stack).not.toContain('blob:')
  })

  it('PERMISSION_DENIED gives the status name as code', async () => {
    const result = await run(
      `\nawait db.collection('secret').get()`,
      fake({ runQuery: () => googleError(403, 'PERMISSION_DENIED', 'Missing or insufficient permissions.') }),
    )

    expect(result.outcome).toMatchObject({
      ok: false,
      error: { kind: 'exception', code: 'PERMISSION_DENIED', line: 2 },
    })
  })

  it('takes out the create-index URL when an index is missing', async () => {
    const url =
      'https://console.firebase.google.com/v1/r/project/firexport-test/firestore/indexes?create_composite=Ck1wcm9q'
    const result = await run(
      `await db.collection('fx_basic').where('a', '==', 1).orderBy('b').get()`,
      fake({
        runQuery: () =>
          googleError(400, 'FAILED_PRECONDITION', `The query requires an index. You can create it here: ${url}`),
      }),
    )

    expect(result.outcome).toMatchObject({
      ok: false,
      error: { kind: 'exception', code: 'FAILED_PRECONDITION', indexUrl: url },
    })
  })

  it('an uncaught rejection ends the run', async () => {
    const result = await run(
      `Promise.reject(new RangeError('later'))\nawait new Promise((wake) => setTimeout(wake, 50))`,
    )

    expect(result.outcome).toMatchObject({
      ok: false,
      error: { kind: 'exception', name: 'RangeError', message: 'later' },
    })
  })

  it('a network failure becomes an error of the SDK and does not hang', async () => {
    const result = await run(`await db.doc('fx_basic/a').get()`, () => NETWORK_ERROR)

    expect(result.outcome.ok).toBe(false)
  }, 60_000)

  it('a syntax error is syntax', async () => {
    const result = await run(`const = 1`)

    expect(result.outcome).toMatchObject({ ok: false, error: { kind: 'syntax' } })
  })
})

describe('logs', () => {
  it('a log before a request goes out before that request, and remains even when the run ends at that request', async () => {
    const order: string[] = []
    const result = await runJsQuery({
      code: `console.log('before')\nawait db.doc('fx_basic/a').get()`,
      target: TARGET,
      answer: (request, parsed) => {
        order.push(`request:${parsed.rpc}`)
        return fake()(request, parsed)
      },
      onLogs: (logs) => order.push(...logs.map((log) => `log:${log.text}`)),
    })

    expect(result.outcome.ok).toBe(true)
    expect(order).toEqual(['log:before', 'request:batchGet'])
  })

  it('levels and text of console, with objects shown as values', async () => {
    const result = await run(`
console.log('n =', 1, { a: [1, 2] })
console.warn('careful')
console.error(new Error('bad'))
console.table([{ a: 1 }])
const snap = await db.doc('fx_basic/a').get()
console.log(snap.data())
`)

    expect(result.logs.map(({ level, text }) => ({ level, text }))).toMatchObject([
      { level: 'log', text: 'n = 1 { a: [ 1, 2 ] }' },
      { level: 'warn', text: 'careful' },
      { level: 'error', text: expect.stringContaining('bad') },
      { level: 'log', text: expect.stringContaining('a') },
      { level: 'log', text: "{ n: 1, s: 'x' }" },
    ])
  })
})

describe('pipelines', () => {
  it("db.pipeline() is one executePipeline, and the names of the console's editor (field …) are available as is", async () => {
    const result = await run(`
return await db.pipeline().collection('fx_basic').where(field('n').equal(1)).limit(5).execute()
`)

    expect(result.wallErrors).toEqual([])
    expect(pathOf(result.requests[0])).toBe(`/v1/${ROOT}:executePipeline`)
    expect(bodyOf(result.requests[0]).structuredPipeline.pipeline.stages.map((stage: any) => stage.name)).toEqual([
      'collection',
      'where',
      'limit',
    ])
    expect(result.outcome).toMatchObject({
      ok: true,
      value: { $fx: 'pipelineSnapshot', results: [{ $fx: 'document', path: 'fx_basic/a', data: { n: 1 } }] },
    })
  })

  it('the read-only wall blocks writing stages (delete, update, insert, upsert, rawStage) in the very body the SDK built', async () => {
    const result = await run(`
await db.pipeline().collection('fx_basic').where(field('n').equal(1)).delete().execute()
await db.pipeline().collection('fx_basic').update().execute()
await db.pipeline().collection('fx_basic').insert({ collection: 'fx_copy' }).execute()
await db.pipeline().collection('fx_basic').upsert({ collection: 'fx_copy' }).execute()
await db.pipeline().collection('fx_basic').rawStage('delete', []).execute()
await db.pipeline().collection('fx_basic').where(field('n').equal(1)).sort(field('n').ascending()).limit(1).execute()
`)
    const readOnly = result.requests.map((request) => {
      try {
        assertReadOnly(parseFirestoreFetch(request))
        return 'ok'
      } catch (e) {
        return String((e as Error).message)
      }
    })

    expect(result.wallErrors).toEqual([])
    expect(result.outcome.ok).toBe(true)
    expect(readOnly).toEqual([...Array(5).fill('google_api_read_only: executePipeline'), 'ok'])
  })

  it('sends execution options through protos reflection', async () => {
    const result = await run(`
await db.pipeline().collection('fx_basic').execute({ indexMode: 'recommended' })
`)

    expect(result.outcome.ok).toBe(true)
    expect(bodyOf(result.requests[0]).structuredPipeline.options).toEqual({
      index_mode: { stringValue: 'recommended' },
    })
  })
})
