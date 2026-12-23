import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostToSandbox, SandboxToHost } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { GoogleApiError } from '../utils/googleApi'

// The spec of stage 1 of scripts (2026-12-16): run management in the content script
// (app.content/firestore/jsQuery/runner.ts). The sandbox and the background are fake.
// It checks: whether the read-only flag is attached per run, the numbers read and written, the chunks of large
// responses, whether the run ends on the spot and the Worker is stopped when the background refuses, whether a network
// failure is returned to the Worker, one run per database, and stopping.
// Stage 3 (the same day): whether the numbers counted per response are recorded in Console usage (also for those that
// come after a stop), whether writes are the sum of written and deleted, and one `script_run` per finished run.

const sandbox = vi.hoisted(() => ({
  sent: [] as HostToSandbox[],
  listeners: new Set<(message: SandboxToHost) => void>(),
  fail: null as Error | null,
  /** A dead sandbox does not answer `ping`. */
  isAlive: true,
  dropped: 0,
}))
const api = vi.hoisted(() => ({
  calls: [] as { type: string; data: any }[],
  answer: (async () => ({})) as (type: string, data: any) => Promise<any>,
  /** Calls that ask for the edition (getDatabase of `firestoreRead`), collected apart from `calls`. */
  editionCalls: [] as any[],
  edition: (async () => ({})) as (data: any) => Promise<any>,
}))
const usage = vi.hoisted(() => ({ notes: [] as unknown[][], tracked: [] as unknown[][] }))

vi.mock('../entrypoints/app.content/firestore/readMeter', () => ({
  noteJsQueryRequest: (...args: unknown[]) => usage.notes.push(args),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackConsoleTool: (...args: unknown[]) => usage.tracked.push(args),
}))

vi.mock('../entrypoints/app.content/firestore/jsQuery/sandboxHost', () => ({
  connectSandbox: async () => {
    if (sandbox.fail) {
      throw sandbox.fail
    }

    return {
      send: (message: HostToSandbox) => {
        // INFO: Asking whether it is alive is looked at separately, in 'when the sandbox dies' below.
        if (message.type !== 'ping') {
          sandbox.sent.push(message)
        } else if (sandbox.isAlive) {
          queueMicrotask(() => emit({ type: 'pong' }))
        }
      },
      listen: (listener: (message: SandboxToHost) => void) => {
        sandbox.listeners.add(listener)
        return () => sandbox.listeners.delete(listener)
      },
    }
  },
  dropSandbox: () => {
    sandbox.dropped += 1
    sandbox.isAlive = true
  },
}))

vi.mock('../utils/googleApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/googleApi')>()),
  requestGoogleApi: (type: string, data: any) => {
    if (type === 'firestoreRead') {
      api.editionCalls.push(data)
      return api.edition(data)
    }

    api.calls.push({ type, data })
    return api.answer(type, data)
  },
}))

type Runner = typeof import('../entrypoints/app.content/firestore/jsQuery/runner')

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const BASE = 'https://firestore.googleapis.com/v1/projects/firexport-test/databases/%28default%29/documents'
const RUN_QUERY = { url: `${BASE}:runQuery`, method: 'POST', headers: {}, body: '{}' }
const COMMIT = { url: `${BASE}:commit`, method: 'POST', headers: {}, body: '{"writes":[{}]}' }

let runner: Runner

function emit(message: SandboxToHost) {
  for (const listener of sandbox.listeners) {
    listener(message)
  }
}

const flush = () => new Promise((wake) => setTimeout(wake, 0))

async function start(options: Partial<Parameters<Runner['startJsQueryRun']>[0]> = {}) {
  const run = runner.startJsQueryRun({ code: 'return 1', target: TARGET, readOnly: true, ...options })

  await flush()

  return run
}

beforeEach(async () => {
  sandbox.sent = []
  sandbox.listeners = new Set()
  sandbox.fail = null
  sandbox.isAlive = true
  sandbox.dropped = 0
  api.calls = []
  api.answer = async () => ({ account: 'me@example.com', status: 200, headers: {}, body: '[]', parts: 1 })
  api.editionCalls = []
  api.edition = async () => ({ account: 'me@example.com', result: { databaseEdition: 'STANDARD' } })
  usage.notes = []
  usage.tracked = []
  vi.resetModules()
  runner = await import('../entrypoints/app.content/firestore/jsQuery/runner')
})

describe('run', () => {
  it('sends the code and the database to the sandbox on start, and is running', async () => {
    const run = await start()

    expect(sandbox.sent).toEqual([
      {
        type: 'start',
        run: {
          runId: run.id,
          code: 'return 1',
          plain: 'return 1',
          callsRun: false,
          usesDb: false,
          ownsDb: false,
          opensApp: false,
          rehearses: false,
          idle: [],
          assigned: [],
          target: TARGET,
        },
      },
    ])
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'running', readOnly: true, reads: 0, writes: 0 })
  })

  it('sends a request to the background with the read-only flag of the run and the account, passes the response to the Worker and counts the reads', async () => {
    const run = await start({ account: 'me@example.com' })

    api.answer = async () => ({
      account: 'me@example.com',
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([{ document: {} }, { document: {} }, { readTime: 'x' }]),
      parts: 1,
    })
    emit({ type: 'request', runId: run.id, callId: 3, request: RUN_QUERY })
    await flush()

    expect(api.calls).toEqual([
      { type: 'firestoreFetch', data: { account: 'me@example.com', readOnly: true, request: RUN_QUERY } },
    ])
    expect(sandbox.sent.at(-1)).toMatchObject({ type: 'response', runId: run.id, callId: 3, response: { status: 200 } })
    expect(runner.jsQueryRunOf(TARGET)?.reads).toBe(2)
  })

  it('holds the code that ran and the places read: an empty query is 0, and the same place adds up', async () => {
    const run = await start({ code: 'return 2' })
    const request = { ...RUN_QUERY, body: '{"structuredQuery":{"from":[{"collectionId":"orders"}]}}' }

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ code: 'return 2', sources: [] })

    emit({ type: 'request', runId: run.id, callId: 1, request })
    await flush()
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({
      reads: 1,
      sources: [{ path: 'orders', kind: 'documents', count: 0 }],
    })

    api.answer = async () => ({ account: 'a', status: 200, headers: {}, body: '[{"document":{}}]', parts: 1 })
    emit({ type: 'request', runId: run.id, callId: 2, request })
    await flush()
    expect(runner.jsQueryRunOf(TARGET)?.sources).toEqual([{ path: 'orders', kind: 'documents', count: 1 }])
  })

  it('joins the remaining chunks of a large response before passing it on', async () => {
    const run = await start()

    api.answer = async (type, data) =>
      type === 'firestoreFetch'
        ? { account: 'a', status: 200, headers: {}, body: '[{"docu', parts: 3, partsKey: 'k' }
        : { body: data.index === 2 ? 'ment":{}}' : ']' }
    emit({ type: 'request', runId: run.id, callId: 1, request: RUN_QUERY })
    await flush()
    await flush()

    expect(api.calls.map((call) => [call.type, call.data.index ?? null])).toEqual([
      ['firestoreFetch', null],
      ['firestoreFetchPart', 2],
      ['firestoreFetchPart', 3],
    ])
    expect(sandbox.sent.at(-1)).toMatchObject({ type: 'response', response: { body: '[{"document":{}}]' } })
    expect(runner.jsQueryRunOf(TARGET)?.reads).toBe(1)
  })

  it('when the background refuses a write, the run ends with a readOnly error and the Worker is stopped, without a response being sent', async () => {
    const run = await start()

    api.answer = async () => {
      throw new GoogleApiError('google_api_read_only', 'commit')
    }
    emit({ type: 'request', runId: run.id, callId: 1, request: COMMIT })
    await flush()

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'error', error: { kind: 'readOnly' } })
    expect(sandbox.sent.slice(1)).toEqual([{ type: 'stop', runId: run.id }])
  })

  it('failures such as permission or active project end the run too (google)', async () => {
    const run = await start()

    api.answer = async () => {
      throw new GoogleApiError('google_api_project_unclaimed', 'firexport-test')
    }
    emit({ type: 'request', runId: run.id, callId: 1, request: RUN_QUERY })
    await flush()

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({
      status: 'error',
      error: { kind: 'google', code: 'google_api_project_unclaimed', detail: 'firexport-test' },
    })
  })

  it('returns a network failure to the Worker as a fetch failure, and the run continues', async () => {
    const run = await start()

    api.answer = async () => {
      throw new GoogleApiError('NETWORK_ERROR')
    }
    emit({ type: 'request', runId: run.id, callId: 9, request: RUN_QUERY })
    await flush()

    expect(sandbox.sent.at(-1)).toEqual({ type: 'responseError', runId: run.id, callId: 9, message: 'NETWORK_ERROR' })
    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('running')
  })

  it('counts the writes', async () => {
    const run = await start({ readOnly: false })

    api.answer = async () => ({ account: 'a', status: 200, headers: {}, body: '{"writeResults":[{},{}]}', parts: 1 })
    emit({ type: 'request', runId: run.id, callId: 1, request: COMMIT })
    await flush()

    expect(api.calls[0]?.data.readOnly).toBe(false)
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 0, readUnits: 0, writes: 2 })
  })

  it.each([
    ['fails', async () => ({ account: 'a', status: 400, headers: {}, body: '[{"error":{"code":400}}]', parts: 1 })],
    [
      'gets its answer cut off',
      async () => {
        throw new GoogleApiError('NETWORK_ERROR')
      },
    ],
  ])('records that it is unknown how much was written when a directly writing pipeline %s', async (_, answer) => {
    const run = await start({ readOnly: false })
    const stages = [
      { name: 'collection', args: [{ referenceValue: '/orders' }] },
      { name: 'update', args: [] },
    ]

    api.answer = answer
    emit({
      type: 'request',
      runId: run.id,
      callId: 1,
      request: {
        ...RUN_QUERY,
        url: RUN_QUERY.url.replace(':runQuery', ':executePipeline'),
        body: JSON.stringify({ structuredPipeline: { pipeline: { stages } } }),
      },
    })
    await flush()

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ writes: 0, hasUnknownWrites: true })
  })

  it('a withdrawn request leaves the queue, so a retried write does not happen twice', async () => {
    const run = await start({ readOnly: false })
    const releases: (() => void)[] = []

    api.answer = async () => {
      await new Promise<void>((release) => releases.push(release))

      return { account: 'a', status: 200, headers: {}, body: '{"writeResults":[{}]}', parts: 1 }
    }

    // Exceeds the number sent side by side, so the last one waits in the queue.
    for (let callId = 1; callId <= 210; callId += 1) {
      emit({ type: 'request', runId: run.id, callId, request: COMMIT })
    }

    await flush()

    expect(api.calls).toHaveLength(200)
    emit({ type: 'cancel', runId: run.id, callId: 210 })

    while (releases.length > 0) {
      for (const release of releases.splice(0)) {
        release()
      }

      await flush()
    }

    expect(api.calls).toHaveLength(209)
  })

  it('ends with the value or error of end', async () => {
    const run = await start()

    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 42 } })

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'done', value: 42, error: null })
    expect(runner.jsQueryRunOf(TARGET)?.endedAt).not.toBeNull()

    const second = await start()

    emit({ type: 'end', runId: second.id, outcome: { ok: false, error: { kind: 'exit', code: 2 } } })

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'error', error: { kind: 'exit', code: 2 } })
  })

  it('collects logs, and beyond the limit counts only how many were dropped', async () => {
    const run = await start()
    const line = (text: string) => ({ level: 'log' as const, at: 0, text })

    emit({ type: 'logs', runId: run.id, logs: [line('a'), line('b')], dropped: 0 })
    emit({ type: 'logs', runId: run.id, logs: Array.from({ length: 5000 }, (_, i) => line(String(i))), dropped: 3 })

    const state = runner.jsQueryRunOf(TARGET)

    expect(state?.logs).toHaveLength(5000)
    expect(state?.logs[0]?.text).toBe('a')
    expect(state?.droppedLogs).toBe(5)
  })

  it('one run per database: the same database does not start while one is running, but another database does', async () => {
    await start()

    expect(() => runner.startJsQueryRun({ code: '', target: TARGET, readOnly: true })).toThrow('already running')
    expect(() =>
      runner.startJsQueryRun({ code: '', target: { ...TARGET, databaseId: 'other' }, readOnly: true }),
    ).not.toThrow()
  })

  it('stopping stops the Worker and gives stopped, and whatever comes afterwards is ignored', async () => {
    const run = await start()

    runner.stopJsQueryRun(TARGET)

    expect(sandbox.sent.at(-1)).toEqual({ type: 'stop', runId: run.id })
    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('stopped')

    emit({ type: 'request', runId: run.id, callId: 1, request: RUN_QUERY })
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })
    await flush()

    expect(api.calls).toEqual([])
    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('stopped')
  })

  it('does not send the Worker a response that arrives late after a stop', async () => {
    const run = await start()
    let release: (value: unknown) => void = () => {}

    api.answer = () => new Promise((resolve) => (release = resolve))
    emit({ type: 'request', runId: run.id, callId: 1, request: RUN_QUERY })
    runner.stopJsQueryRun(TARGET)
    release({ account: 'a', status: 200, headers: {}, body: '[]', parts: 1 })
    await flush()

    expect(sandbox.sent.map((message) => message.type)).toEqual(['start', 'stop'])
  })

  it('ends as crashed when the sandbox does not come up', async () => {
    sandbox.fail = new Error('jsquery sandbox did not answer')

    await start()

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({
      status: 'error',
      error: { kind: 'crashed', message: 'Error: jsquery sandbox did not answer' },
    })
  })

  it('a sandbox that failed to come up does not block the next run', async () => {
    sandbox.fail = new Error('jsquery sandbox did not answer')
    await start()
    sandbox.fail = null

    const run = await start()

    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'done', value: 1 })
  })

  it('sends the prepared text of the editor, while the code held by the run stays exactly that of the editor', async () => {
    const code = `import { getFirestore } from 'firebase-admin/firestore'\ndb.doc('a/b').get()`
    const imported = `const { getFirestore } = require('firebase-admin/firestore');`
    const run = await start({ code })

    expect(sandbox.sent).toEqual([
      {
        type: 'start',
        run: {
          runId: run.id,
          code: `${imported}\nreturn (db.doc('a/b').get())`,
          plain: `${imported}\ndb.doc('a/b').get()`,
          callsRun: false,
          usesDb: true,
          ownsDb: false,
          opensApp: false,
          rehearses: false,
          idle: ["require('firebase-admin/firestore')"],
          assigned: [],
          target: TARGET,
        },
      },
    ])
    expect(runner.jsQueryRunOf(TARGET)?.code).toBe(code)
  })

  it.each([
    ['as is', 'const = 1', 1, 7, { message: 'SyntaxError: x', line: 1, column: 7 }],
    [
      'an unmatched } gives its own position, while V8 points after it',
      'const a = 1\n  }\nreturn a',
      3,
      1,
      { message: "SyntaxError: Unexpected token '}'", line: 2, column: 3 },
    ],
    [
      'another error before an unmatched } is the one reported',
      'const = 1\n}',
      1,
      7,
      { message: 'SyntaxError: x', line: 1, column: 7 },
    ],
    [
      'the column is unknown on a line where text was inserted',
      `import a from 'a'; const = 1`,
      1,
      60,
      { message: 'SyntaxError: x', line: 1, column: null },
    ],
    [
      'the line of the last expression is known, because syntax is checked on the text without the inserted `return`',
      'const a = 1\na + new.target',
      2,
      5,
      { message: 'SyntaxError: x', line: 2, column: 5 },
    ],
    [
      'for an error after an unmatched }, uses the position from V8 if it is before the }',
      'const a = [1 2]\n}',
      1,
      14,
      { message: 'SyntaxError: x', line: 1, column: 14 },
    ],
  ])('position of a syntax error: %s', async (_, code, line, column, expected) => {
    const run = await start({ code })

    emit({
      type: 'end',
      runId: run.id,
      outcome: { ok: false, error: { kind: 'syntax', message: 'SyntaxError: x', line, column } },
    })

    expect(runner.jsQueryRunOf(TARGET)?.error).toEqual({ kind: 'syntax', ...expected })
  })

  it('notifies on every change, with a new state object', async () => {
    const seen: unknown[] = []
    const unsubscribe = runner.subscribeJsQueryRuns(() => seen.push(runner.jsQueryRunOf(TARGET)))
    const run = await start()

    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: null } })
    unsubscribe()

    expect(seen).toHaveLength(2)
    expect(seen[0]).not.toBe(seen[1])
  })
})

// When user code uses up the memory, the sandbox process dies silently: neither an end nor word that the port was
// closed arrives.
describe('when the sandbox dies', () => {
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  beforeEach(() => {
    vi.useFakeTimers()

    return () => vi.useRealTimers()
  })

  async function startNow(options: Partial<Parameters<Runner['startJsQueryRun']>[0]> = {}) {
    const run = runner.startJsQueryRun({ code: 'return 1', target: TARGET, readOnly: true, ...options })

    await tick(0)

    return run
  }

  it('does not end a run that answers, however long it runs', async () => {
    await startNow()
    await tick(10 * 60_000)

    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('running')
    expect(sandbox.dropped).toBe(0)
  })

  it('ends the run as crashed and discards the sandbox after several missing answers in a row, and the next run works', async () => {
    const other = { ...TARGET, databaseId: 'other' }

    await startNow()
    await startNow({ target: other })
    sandbox.isAlive = false
    await tick(10_000)

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'error', error: { kind: 'crashed', message: '' } })
    expect(runner.jsQueryRunOf(other)).toMatchObject({ status: 'error', error: { kind: 'crashed', message: '' } })
    expect(sandbox.dropped).toBe(1)

    const next = await startNow()

    emit({ type: 'end', runId: next.id, outcome: { ok: true, value: 1 } })
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'done', value: 1 })
  })

  it('tolerates one or two late answers', async () => {
    await startNow()
    sandbox.isAlive = false
    await tick(4_500)
    sandbox.isAlive = true
    await tick(60_000)

    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('running')
  })

  it('is alive while other messages arrive, even if the pong is late', async () => {
    const run = await startNow()

    sandbox.isAlive = false

    for (let second = 0; second < 60; second += 1) {
      emit({ type: 'logs', runId: run.id, logs: [], dropped: 1 })
      await tick(1_000)
    }

    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('running')
  })

  it('discards the sandbox when stopped while dead', async () => {
    await startNow()
    sandbox.isAlive = false
    await tick(2_500)
    runner.stopJsQueryRun(TARGET)

    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('stopped')
    expect(sandbox.dropped).toBe(1)
  })

  it('even when stopped before asking, the next run does not start in a dead sandbox', async () => {
    await startNow()
    sandbox.isAlive = false
    runner.stopJsQueryRun(TARGET)
    await tick(100)
    expect(sandbox.dropped).toBe(0)

    await startNow()

    expect(sandbox.dropped).toBe(1)
    expect(sandbox.sent.at(-1)?.type).toBe('start')
  })

  it('stopping while a run of another database is running does not discard the sandbox', async () => {
    const other = { ...TARGET, databaseId: 'other' }

    await startNow()
    await startNow({ target: other })
    sandbox.isAlive = false
    await tick(2_500)
    runner.stopJsQueryRun(TARGET)
    expect(sandbox.dropped).toBe(0)

    sandbox.isAlive = true
    await tick(60_000)
    expect(runner.jsQueryRunOf(other)?.status).toBe('running')
  })
})

describe('passing requests on', () => {
  const FOREIGN = BASE.replace('firexport-test', 'other-project')
  const send = async (runId: number, request: object, callId = 1) => {
    emit({ type: 'request', runId, callId, request: { ...RUN_QUERY, ...request } })
    await flush()
  }

  it('ends the run without sending a request for another project, even when the URL and the body agree with each other', async () => {
    const run = await start({ readOnly: false })

    await send(run.id, {
      url: `${FOREIGN}:runQuery`,
      body: '{"database":"projects/other-project/databases/(default)"}',
    })

    expect(api.calls).toEqual([])
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({
      status: 'error',
      error: { kind: 'unavailable', name: "projectId 'other-project'", line: null },
    })
    expect(sandbox.sent.at(-1)).toEqual({ type: 'stop', runId: run.id })
    expect(usage.notes).toEqual([])
  })

  it('neither a project name hidden by encoding nor an unreadable URL goes out', async () => {
    const run = await start()

    await send(run.id, { url: `${FOREIGN.replace('other-project', '%6fther-project')}:runQuery` })
    expect(runner.jsQueryRunOf(TARGET)?.error).toMatchObject({ name: "projectId 'other-project'" })

    for (const url of [
      'nope',
      'https://firestore.googleapis.com/v1/projects/firexport-test/databases/x',
      `${BASE}/%`,
    ]) {
      await send((await start()).id, { url })
      expect(runner.jsQueryRunOf(TARGET)).toMatchObject({
        status: 'error',
        error: { kind: 'google', code: 'google_api_invalid_request' },
      })
    }

    expect(api.calls).toEqual([])
  })

  it('sends requests for another database of the same project, recording Console usage in that database and its ID in the places too', async () => {
    const run = await start()

    api.answer = async () => ({ account: 'a', status: 200, headers: {}, body: '[{"document":{}}]', parts: 1 })
    await send(run.id, {
      url: `${BASE.replace('%28default%29', 'staging')}:runQuery`,
      body: '{"structuredQuery":{"from":[{"collectionId":"users"}]}}',
    })

    expect(usage.notes).toEqual([
      [
        { projectId: 'firexport-test', databaseId: 'staging' },
        { reads: 1, readUnits: 0, writes: 0, deletes: 0 },
      ],
    ])
    expect(runner.jsQueryRunOf(TARGET)?.sources).toEqual([
      { path: 'users', kind: 'documents', count: 1, database: 'staging' },
    ])
  })

  it('holds the reason while retrying and clears it on success', async () => {
    const run = await start()
    const retrying = () => runner.jsQueryRunOf(TARGET)?.retrying
    const fail = (status: number, body: string) => async () => ({ account: 'a', status, headers: {}, body, parts: 1 })

    expect(retrying()).toBeNull()

    api.answer = fail(429, '{"error":{"code":429,"message":"Quota exceeded.","status":"RESOURCE_EXHAUSTED"}}')
    await send(run.id, {})
    expect(retrying()).toBe('RESOURCE_EXHAUSTED')

    api.answer = fail(503, '[{"error":{"code":503,"message":"x","status":"UNAVAILABLE"}}]')
    await send(run.id, {})
    expect(retrying()).toBe('UNAVAILABLE')

    api.answer = fail(502, '<html>Bad Gateway</html>')
    await send(run.id, {})
    expect(retrying()).toBe('UNAVAILABLE')

    api.answer = async () => {
      throw new GoogleApiError('NETWORK_ERROR')
    }
    await send(run.id, {})
    expect(retrying()).toBe('NETWORK_ERROR')

    // A failure that is not retried (a missing document, an invalid request) is not a retry in progress.
    api.answer = fail(400, '{"error":{"code":400,"message":"x","status":"INVALID_ARGUMENT"}}')
    await send(run.id, {})
    expect(retrying()).toBeNull()

    api.answer = fail(429, '{}')
    await send(run.id, {})
    expect(retrying()).toBe('RESOURCE_EXHAUSTED')

    api.answer = fail(200, '[]')
    await send(run.id, {})
    expect(retrying()).toBeNull()
  })

  it('requests sent all at once wait in a queue, and those still in it do not go out after a stop', async () => {
    const run = await start()
    const answers: (() => void)[] = []

    api.answer = () =>
      new Promise((wake) => {
        answers.push(() => wake({ account: 'me@example.com', status: 200, headers: {}, body: '[]', parts: 1 }))
      })

    for (let callId = 1; callId <= 500; callId += 1) {
      emit({ type: 'request', runId: run.id, callId, request: RUN_QUERY })
    }

    await flush()
    expect(api.calls).toHaveLength(200)

    answers[0]?.()
    await flush()
    expect(api.calls).toHaveLength(201)

    runner.stopJsQueryRun(TARGET)

    for (const answer of answers) {
      answer()
    }

    await flush()
    expect(api.calls).toHaveLength(201)
  })

  it('it is a network failure when the background has forgotten the chunks of a large response, so the SDK reads again', async () => {
    const run = await start()

    api.answer = async (type) => {
      if (type === 'firestoreFetchPart') {
        throw new GoogleApiError('google_api_invalid_request', 'no such part')
      }

      return { account: 'a', status: 200, headers: {}, body: '[', parts: 2, partsKey: 'k' }
    }
    await send(run.id, {}, 7)
    await flush()

    expect(sandbox.sent.at(-1)).toEqual({ type: 'responseError', runId: run.id, callId: 7, message: 'NETWORK_ERROR' })
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'running', retrying: 'NETWORK_ERROR' })
  })

  it('documents deleted by a pipeline inside a transaction are counted once at the commit, as deletes', async () => {
    const run = await start({ readOnly: false })
    const answer = (body: unknown) => async () => ({
      account: 'a',
      status: 200,
      headers: {},
      body: JSON.stringify(body),
      parts: 1,
    })

    api.answer = answer([{ transaction: 'dHg=', results: [{ fields: { documents_modified: { integerValue: '2' } } }] }])
    await send(run.id, {
      url: `${BASE}:executePipeline`,
      body: JSON.stringify({
        newTransaction: { readWrite: {} },
        structuredPipeline: { pipeline: { stages: [{ name: 'collection' }, { name: 'delete' }] } },
      }),
    })
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 2, readUnits: 0, writes: 0 })

    api.answer = answer({ writeResults: [{}, {}], commitTime: 'x' })
    await send(run.id, { url: `${BASE}:commit`, body: '{"transaction":"dHg="}' })
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 2, readUnits: 0, writes: 2 })
    expect(usage.notes.at(-1)?.[1]).toEqual({ reads: 0, readUnits: 0, writes: 0, deletes: 2 })
  })
})

describe('stage 3: Console usage and script_run', () => {
  const DELETE_COMMIT = {
    url: `${BASE}:commit`,
    method: 'POST',
    headers: {},
    body: JSON.stringify({ writes: [{ delete: 'x' }, { update: {} }] }),
  }

  it('records the numbers counted per response in Console usage, with writes and deletes apart, while the writes of the run are their sum', async () => {
    const run = await start({ readOnly: false })

    api.answer = async () => ({ account: 'a', status: 200, headers: {}, body: '{"writeResults":[{},{}]}', parts: 1 })
    emit({ type: 'request', runId: run.id, callId: 1, request: DELETE_COMMIT })
    await flush()

    expect(usage.notes).toEqual([[TARGET, { reads: 0, readUnits: 0, writes: 1, deletes: 1 }]])
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 0, readUnits: 0, writes: 2 })
  })

  it('a response that returns after a stop also counts in Console usage and in the numbers of the run, because it already went out and was billed', async () => {
    const run = await start()
    let release: (value: unknown) => void = () => {}

    api.answer = () => new Promise((resolve) => (release = resolve))
    emit({ type: 'request', runId: run.id, callId: 1, request: RUN_QUERY })
    runner.stopJsQueryRun(TARGET)
    release({ account: 'a', status: 200, headers: {}, body: '[{"document":{}}]', parts: 1 })
    await flush()

    expect(usage.notes).toEqual([[TARGET, { reads: 1, readUnits: 0, writes: 0, deletes: 0 }]])
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'stopped', reads: 1 })
  })

  it('a write that returns after the run ended in failure also counts in the numbers of that run, but not in those of a new run', async () => {
    const run = await start({ readOnly: false })
    const releases: (() => void)[] = []
    const written = { account: 'a', status: 200, headers: {}, body: '{"writeResults":[{},{}]}', parts: 1 }

    api.answer = () => new Promise((resolve) => releases.push(() => resolve(written)))
    emit({ type: 'request', runId: run.id, callId: 1, request: DELETE_COMMIT })
    emit({ type: 'request', runId: run.id, callId: 2, request: DELETE_COMMIT })
    emit({ type: 'end', runId: run.id, outcome: { ok: false, error: { kind: 'exit', code: 1 } } })
    releases[0]?.()
    await flush()

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'error', writes: 2 })

    await start({ readOnly: false })
    releases[1]?.()
    await flush()

    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ status: 'running', writes: 0 })
  })

  it('one script_run per finished run: result, whether anything was written, range of the number read, read-only', async () => {
    const run = await start()

    api.answer = async () => ({
      account: 'a',
      status: 200,
      headers: {},
      body: JSON.stringify(Array.from({ length: 12 }, () => ({ document: {} }))),
      parts: 1,
    })
    emit({ type: 'request', runId: run.id, callId: 1, request: RUN_QUERY })
    await flush()
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })
    // INFO: An end that arrives after the run ended does not send another event.
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })

    expect(usage.tracked).toEqual([
      ['script_run', { outcome: 'done', wrote: false, reads: '11-100', read_only: true, explain_stopped: 'none' }],
    ])
  })

  it('sends it for errors and stops too, without the code, values or error text', async () => {
    const first = await start({ readOnly: false })

    api.answer = async () => ({ account: 'a', status: 200, headers: {}, body: '{"writeResults":[{}]}', parts: 1 })
    emit({ type: 'request', runId: first.id, callId: 1, request: COMMIT })
    await flush()
    emit({
      type: 'end',
      runId: first.id,
      outcome: {
        ok: false,
        error: { kind: 'exception', name: 'Error', message: 'secret', code: null, line: 1, stack: '', indexUrl: null },
      },
    })

    await start()
    runner.stopJsQueryRun(TARGET)
    runner.stopJsQueryRun(TARGET)

    expect(usage.tracked).toEqual([
      ['script_run', { outcome: 'error', wrote: true, reads: '0', read_only: false, explain_stopped: 'none' }],
      ['script_run', { outcome: 'stopped', wrote: false, reads: '0', read_only: true, explain_stopped: 'none' }],
    ])
  })

  it('sends it for a run ended by a refusal of the background too', async () => {
    const run = await start()

    api.answer = async () => {
      throw new GoogleApiError('google_api_read_only', 'commit')
    }
    emit({ type: 'request', runId: run.id, callId: 1, request: COMMIT })
    await flush()

    expect(usage.tracked).toEqual([
      ['script_run', { outcome: 'error', wrote: false, reads: '0', read_only: true, explain_stopped: 'none' }],
    ])
  })
})

// 2026-12-19 query explain. Read requests are sent with the explain option, and only the explanation is stripped from
// the response. What the SDK receives is either the answer to its own request or a successful response with only the
// explanation member removed. Attaching and stripping themselves are covered by test/jsQuery.explainWire.test.ts, and
// the comparison with the real server by `pnpm jsquery:explain`.
describe('query explain: attaching and stripping', () => {
  const QUERY = {
    url: `${BASE}:runQuery`,
    method: 'POST',
    headers: {},
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'orders' }], limit: 2 } }),
  }
  const COUNT = {
    url: `${BASE}:runAggregationQuery`,
    method: 'POST',
    headers: {},
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery: { from: [{ collectionId: 'orders' }] },
        aggregations: [{ alias: 'n', count: {} }],
      },
    }),
  }
  const PIPELINE = {
    url: `${BASE}:executePipeline`,
    method: 'POST',
    headers: {},
    body: JSON.stringify({
      structuredPipeline: {
        options: {},
        pipeline: { stages: [{ name: 'collection', args: [{ referenceValue: '/orders' }], options: {} }] },
      },
    }),
  }
  const METRICS = {
    planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(__name__ ASC)' }] },
    executionStats: {
      resultsReturned: '2',
      executionDuration: '0.018s',
      readOperations: '7',
      debugStats: { index_entries_scanned: '40', documents_scanned: '2' },
    },
  }
  const STATS =
    'Execution:\n results returned: 1\n\nBilling:\n read units: 41\n\nTree:\n• Compute\n|  Execution:\n|   latency: 14.21 ms\n'
  /** The shape the server writes: the explanation is the last member of the last element. */
  const PLAIN_BODY =
    '[{\n  "document": {"name": "a"},\n  "readTime": "t"\n}\n,\r\n{\n  "document": {"name": "b"},\n  "readTime": "t"\n}\n]'
  const EXPLAINED_BODY = PLAIN_BODY.replace(/\n}\n]$/, `,\n  "explainMetrics": ${JSON.stringify(METRICS)}\n}\n]`)
  const ok = (body: string) => ({ account: 'a', status: 200, headers: {}, body, parts: 1 })
  const failure = (status: number, code: string, message = 'no') => ({
    account: 'a',
    status,
    headers: {},
    body: JSON.stringify([{ error: { code: status, message, status: code } }]),
    parts: 1,
  })
  const hasExplain = (request: { body?: string }) => /explain/i.test(request.body ?? '')
  /** `explained` for a request with an explanation, otherwise `plain`. */
  const serve = (explained: () => unknown, plain: () => unknown = () => ok(PLAIN_BODY)) => {
    api.answer = async (_type, data) => (hasExplain(data.request) ? explained() : plain())
  }
  const sentBodies = () => api.calls.map((call) => JSON.parse(call.data.request.body))
  const responses = () => sandbox.sent.flatMap((message) => (message.type === 'response' ? [message.response] : []))
  const request = async (run: { id: number }, callId: number, sent: object) => {
    emit({ type: 'request', runId: run.id, callId, request: sent as any })
    await flush()
    await flush()
  }

  it('Standard: attaches to a query, gives the SDK the response without the explanation, and counts with the numbers Google reported', async () => {
    const run = await start({ account: 'me@example.com' })

    serve(() => ok(EXPLAINED_BODY))
    await request(run, 1, QUERY)

    expect(sentBodies()).toEqual([{ ...JSON.parse(QUERY.body), explainOptions: { analyze: true } }])
    expect(responses()).toEqual([{ status: 200, headers: {}, body: PLAIN_BODY }])
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 7, readUnits: 0, isEnterprise: false })
    expect(usage.notes).toEqual([[TARGET, { reads: 7, readUnits: 0, writes: 0, deletes: 0 }]])
    expect(runner.jsQueryRunOf(TARGET)?.explains).toMatchObject({
      requests: 1,
      rows: [
        {
          kind: 'query',
          path: 'orders',
          cond: 'limit 2',
          times: 1,
          returned: 2,
          reads: 7,
          readUnits: null,
          ms: 18,
          runs: [{ seq: 1, scanned: 40, raw: JSON.stringify(METRICS), error: null }],
        },
      ],
    })
  })

  it('Standard: also attaches to an aggregation, but not to a pipeline', async () => {
    const run = await start({ account: 'me@example.com' })

    serve(
      () => ok('[]'),
      () => ok('[]'),
    )
    await request(run, 1, COUNT)
    await request(run, 2, PIPELINE)

    expect(sentBodies().map((body) => [Object.keys(body)[0], hasExplain({ body: JSON.stringify(body) })])).toEqual([
      ['structuredAggregationQuery', true],
      ['structuredPipeline', false],
    ])
  })

  it('Enterprise: attaches to a pipeline only, and counts read units apart from reads', async () => {
    api.edition = async () => ({ account: 'a', result: { databaseEdition: 'ENTERPRISE' } })

    const run = await start({ account: 'me@example.com' })
    const plain = '[{\n  "results": [{"fields": {}}],\n  "executionTime": "t"\n}\n]'
    const explained = plain.replace(
      /\n}\n]$/,
      `,\n  "explainStats": ${JSON.stringify({ data: { '@type': 'type.googleapis.com/google.protobuf.StringValue', value: STATS } })}\n}\n]`,
    )

    serve(
      () => ok(explained),
      () => ok(PLAIN_BODY),
    )
    await request(run, 1, PIPELINE)
    await request(run, 2, QUERY)

    expect(sentBodies()).toEqual([
      {
        structuredPipeline: {
          ...JSON.parse(PIPELINE.body).structuredPipeline,
          options: { explain_options: { mapValue: { fields: { mode: { stringValue: 'analyze' } } } } },
        },
      },
      JSON.parse(QUERY.body),
    ])
    expect(responses().map((response) => response.body)).toEqual([plain, PLAIN_BODY])
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 2, readUnits: 41, isEnterprise: true })
    expect(usage.notes).toEqual([
      [TARGET, { reads: 0, readUnits: 41, writes: 0, deletes: 0 }],
      [TARGET, { reads: 2, readUnits: 0, writes: 0, deletes: 0 }],
    ])
    expect(runner.jsQueryRunOf(TARGET)?.explains.rows).toMatchObject([
      { kind: 'pipeline', path: 'orders', returned: 1, reads: null, readUnits: 41, ms: 14.21, runs: [{ raw: STATS }] },
      { kind: 'query', path: 'orders', returned: 2, reads: 2, readUnits: null, ms: null, runs: [{ raw: null }] },
    ])

    // The range of the number read in `script_run` is reads plus read units (2 + 41).
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })
    expect(usage.tracked).toEqual([
      ['script_run', { outcome: 'done', wrote: false, reads: '11-100', read_only: true, explain_stopped: 'none' }],
    ])
  })

  it('attaches to all three while the edition is unknown, without waiting for the answer to that question', async () => {
    api.edition = () => new Promise(() => {})

    const run = await start({ account: 'me@example.com' })

    serve(
      () => ok('[]'),
      () => ok('[]'),
    )
    await request(run, 1, QUERY)
    await request(run, 2, COUNT)
    await request(run, 3, PIPELINE)

    expect(api.editionCalls).toEqual([{ account: 'me@example.com', target: TARGET, request: { op: 'getDatabase' } }])
    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([true, true, true])
    expect(runner.jsQueryRunOf(TARGET)?.isEnterprise).toBeNull()
  })

  it('when a request is refused with the option and succeeds without it, gives the answer to the original request and no longer attaches to that kind of request', async () => {
    api.edition = () => new Promise(() => {})

    const run = await start({ account: 'me@example.com' })

    serve(() => failure(400, 'INVALID_ARGUMENT', 'explain is not supported'))
    await request(run, 1, QUERY)
    await request(run, 2, QUERY)

    serve(
      () => ok('[]'),
      () => ok('[]'),
    )
    await request(run, 3, COUNT)

    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([
      // The request with the option was refused, so the original request was sent once more.
      true,
      false,
      // No longer attached to the same kind.
      false,
      // Still attached to another kind.
      true,
    ])
    expect(responses().map((response) => [response.status, response.body])).toEqual([
      [200, PLAIN_BODY],
      [200, PLAIN_BODY],
      [200, '[]'],
    ])
    // The refused request is a single row, that of the successful answer.
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 5, explains: { requests: 3 } })
    expect(runner.jsQueryRunOf(TARGET)?.explains.rows[0]).toMatchObject({ times: 2, returned: 4, runs: [{}, {}] })

    // This lasts until the page is reloaded: the next run does not attach either.
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })
    api.calls = []

    const next = await start({ account: 'me@example.com' })

    await request(next, 1, QUERY)
    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([false])
  })

  it('when the original request fails too (a query without its index), gives that answer without settling on it, and stops attaching in a run after three times in that run', async () => {
    const run = await start({ account: 'me@example.com' })
    const missing = () =>
      failure(400, 'FAILED_PRECONDITION', 'The query requires an index. You can create it here: https://x')

    serve(missing, missing)

    for (const callId of [1, 2, 3, 4]) {
      await request(run, callId, QUERY)
    }

    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      // Nothing is attached from the fourth on.
      false,
    ])
    expect(responses().map((response) => response.status)).toEqual([400, 400, 400, 400])
    expect(runner.jsQueryRunOf(TARGET)?.explains.rows).toMatchObject([
      {
        kind: 'query',
        times: 4,
        returned: null,
        reads: null,
        runs: [{ error: 'FAILED_PRECONDITION · The query requires an index.' }, {}, {}, {}],
      },
    ])

    // The next run attaches again.
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })
    api.calls = []
    serve(() => ok(EXPLAINED_BODY))

    const next = await start({ account: 'me@example.com' })

    await request(next, 1, QUERY)
    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([true])
  })

  it('does not settle on a momentary failure (the SDK retries by itself)', async () => {
    const run = await start({ account: 'me@example.com' })

    serve(() => failure(503, 'UNAVAILABLE'))
    await request(run, 1, QUERY)
    serve(() => ok(EXPLAINED_BODY))
    await request(run, 2, QUERY)

    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([true, false, true])
    expect(responses().map((response) => response.body)).toEqual([PLAIN_BODY, PLAIN_BODY])
  })

  it('reports a network failure to the SDK as is and stops attaching in that run', async () => {
    const run = await start({ account: 'me@example.com' })

    api.answer = async () => {
      throw new GoogleApiError('NETWORK_ERROR')
    }
    await request(run, 1, QUERY)

    expect(sandbox.sent.at(-1)).toMatchObject({ type: 'responseError', callId: 1 })
    expect(api.calls).toHaveLength(1)

    serve(() => ok(EXPLAINED_BODY))
    await request(run, 2, QUERY)

    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([true, false])
    expect(runner.jsQueryRunOf(TARGET)?.status).toBe('running')
  })

  // Stage 3 (2026-12-19): `script_run` carries the reason that run stopped attaching (`explain_stopped`).
  it('a run that stopped attaching carries the reason in script_run: network failure', async () => {
    const run = await start({ account: 'me@example.com' })

    api.answer = async () => {
      throw new GoogleApiError('NETWORK_ERROR')
    }
    await request(run, 1, QUERY)
    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })

    expect(usage.tracked).toEqual([
      ['script_run', { outcome: 'done', wrote: false, reads: '0', read_only: true, explain_stopped: 'network' }],
    ])
  })

  it('a run that stopped attaching carries the reason in script_run: requests with the option failed three times', async () => {
    const run = await start({ account: 'me@example.com' })
    const missing = () => failure(400, 'FAILED_PRECONDITION', 'The query requires an index.')

    serve(missing, missing)

    for (const callId of [1, 2, 3]) {
      await request(run, callId, QUERY)
    }

    emit({ type: 'end', runId: run.id, outcome: { ok: true, value: 1 } })

    expect(usage.tracked).toEqual([
      ['script_run', { outcome: 'done', wrote: false, reads: '0', read_only: true, explain_stopped: 'failures' }],
    ])
  })

  it('a run that attached to the end and the next run give none, because stopping concerns only the run it happened in', async () => {
    const first = await start({ account: 'me@example.com' })

    api.answer = async () => {
      throw new GoogleApiError('NETWORK_ERROR')
    }
    await request(first, 1, QUERY)
    emit({ type: 'end', runId: first.id, outcome: { ok: true, value: 1 } })

    const second = await start({ account: 'me@example.com' })

    serve(() => ok(EXPLAINED_BODY))
    await request(second, 1, QUERY)
    emit({ type: 'end', runId: second.id, outcome: { ok: true, value: 1 } })

    expect(usage.tracked.map(([, props]) => (props as { explain_stopped: string }).explain_stopped)).toEqual([
      'network',
      'none',
    ])
  })

  it('when what was stripped cannot be trusted, sends the original request again, gives its answer and no longer attaches to that kind, and also counts the reads of the discarded response', async () => {
    const run = await start({ account: 'me@example.com' })
    // A shape never seen: the explanation is alone in its own element.
    const alone = `[{\n  "document": {"name": "a"},\n  "readTime": "t"\n}\n,\r\n{\n  "explainMetrics": ${JSON.stringify(METRICS)}\n}\n]`

    serve(() => ok(alone))
    await request(run, 1, QUERY)
    await request(run, 2, QUERY)

    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([true, false, false])
    expect(responses().map((response) => response.body)).toEqual([PLAIN_BODY, PLAIN_BODY])
    // The discarded response 7 (the number Google reported) + 2 received again + 2 for the second request.
    expect(runner.jsQueryRunOf(TARGET)).toMatchObject({ reads: 11, explains: { requests: 2 } })
  })

  it('rolls back the transaction when a response that cannot be trusted opened one', async () => {
    const run = await start({ account: 'me@example.com' })
    const opening = { ...QUERY, body: JSON.stringify({ ...JSON.parse(QUERY.body), newTransaction: { readWrite: {} } }) }
    const alone = `[{\n  "transaction": "dHgx"\n}\n,\r\n{\n  "explainMetrics": ${JSON.stringify(METRICS)}\n}\n]`

    serve(() => ok(alone))
    await request(run, 1, opening)

    expect(
      api.calls.map((call) => [new URL(call.data.request.url).pathname.split(':')[1], call.data.request.body]),
    ).toEqual([
      ['runQuery', JSON.stringify({ ...JSON.parse(opening.body), explainOptions: { analyze: true } })],
      ['rollback', '{"transaction":"dHgx"}'],
      ['runQuery', opening.body],
    ])
  })

  it('gives a successful response without an explanation as is', async () => {
    const run = await start({ account: 'me@example.com' })

    serve(() => ok(PLAIN_BODY))
    await request(run, 1, QUERY)
    await request(run, 2, QUERY)

    expect(sentBodies().map((body) => hasExplain({ body: JSON.stringify(body) }))).toEqual([true, true])
    expect(responses().map((response) => response.body)).toEqual([PLAIN_BODY, PLAIN_BODY])
    expect(runner.jsQueryRunOf(TARGET)?.explains.rows).toMatchObject([{ times: 2, returned: 4, reads: 4, ms: null }])
  })

  it('neither attaches to nor strips an explain set by the code itself, and fills the row from the explanation in that response', async () => {
    const run = await start({ account: 'me@example.com' })
    const own = { ...QUERY, body: JSON.stringify({ ...JSON.parse(QUERY.body), explainOptions: { analyze: true } }) }
    const planned = { ...QUERY, body: JSON.stringify({ ...JSON.parse(QUERY.body), explainOptions: {} }) }
    const planBody = `[{\n  "explainMetrics": ${JSON.stringify({ planSummary: METRICS.planSummary })}\n}\n]`

    api.answer = async (_type, data) => ok(data.request.body === own.body ? EXPLAINED_BODY : planBody)
    await request(run, 1, own)
    await request(run, 2, planned)

    expect(api.calls.map((call) => call.data.request.body)).toEqual([own.body, planned.body])
    expect(responses().map((response) => response.body)).toEqual([EXPLAINED_BODY, planBody])
    expect(runner.jsQueryRunOf(TARGET)?.explains.rows).toMatchObject([
      {
        times: 2,
        // One that only looked at the plan has unknown returned and time, and its reads is 1.
        returned: 2,
        reads: 8,
        ms: 18,
        runs: [
          { returned: 2, reads: 7, ms: 18, raw: JSON.stringify(METRICS) },
          { returned: null, reads: 1, ms: null, raw: JSON.stringify({ planSummary: METRICS.planSummary }) },
        ],
      },
    ])
  })

  it('does not attach to writes, document reads or a writing pipeline', async () => {
    api.edition = () => new Promise(() => {})

    const run = await start({ account: 'me@example.com', readOnly: false })
    const writing = {
      ...PIPELINE,
      body: JSON.stringify({
        structuredPipeline: {
          pipeline: { stages: [{ name: 'collection', args: [{ referenceValue: '/orders' }] }, { name: 'delete' }] },
        },
      }),
    }
    const batchGet = { url: `${BASE}:batchGet`, method: 'POST', headers: {}, body: '{"documents":[]}' }

    api.answer = async () => ok('[]')
    await request(run, 1, COMMIT)
    await request(run, 2, writing)
    await request(run, 3, batchGet)

    expect(api.calls.map((call) => call.data.request.body)).toEqual([COMMIT.body, writing.body, batchGet.body])
  })

  it('rows are in the order first sent, even when a response comes late', async () => {
    const run = await start({ account: 'me@example.com' })
    const waiting: (() => void)[] = []

    api.answer = (_type, data) =>
      new Promise((resolve) => {
        const answer = () => resolve(ok(data.request.body.includes('Aggregation') ? '[{"result":{}}]' : EXPLAINED_BODY))

        // Holds back the answer to the query (the one sent first).
        if (data.request.body.includes('Aggregation')) {
          answer()
        } else {
          waiting.push(answer)
        }
      })
    emit({ type: 'request', runId: run.id, callId: 1, request: QUERY })
    emit({ type: 'request', runId: run.id, callId: 2, request: COUNT })
    await flush()

    expect(runner.jsQueryRunOf(TARGET)?.explains.rows.map((row) => row.kind)).toEqual(['count'])

    for (const answer of waiting) {
      answer()
    }

    await flush()
    await flush()

    expect(runner.jsQueryRunOf(TARGET)?.explains.rows.map((row) => [row.kind, row.runs[0]?.seq])).toEqual([
      ['query', 1],
      ['count', 2],
    ])
  })
})

describe('readsBucket', () => {
  it.each([
    [0, '0'],
    [1, '1-10'],
    [10, '1-10'],
    [11, '11-100'],
    [100, '11-100'],
    [101, '101-1000'],
    [1000, '101-1000'],
    [1001, '1001-10000'],
    [10000, '1001-10000'],
    [10001, '10001+'],
  ])('%d → %s', async (reads, bucket) => {
    const { readsBucket } = await import('../entrypoints/app.content/firestore/jsQuery/track')

    expect(readsBucket(reads)).toBe(bucket)
  })
})
