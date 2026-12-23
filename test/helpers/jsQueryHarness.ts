import { runInNewContext } from 'node:vm'
import { Worker } from 'node:worker_threads'
import type {
  JsQueryError,
  JsQueryHttpRequest,
  JsQueryHttpResponse,
  JsQueryLog,
  JsQueryOutcome,
  JsQueryStart,
} from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { shapeJsQueryCode } from '../../entrypoints/app.content/firestore/jsQuery/codeShape'
import { parseFirestoreFetch, refusedAnswer } from '../../entrypoints/background/google/firestoreFetch'
import type { ParsedFirestoreFetch } from '../../entrypoints/background/google/firestoreFetch'
import type { FirestoreTarget } from '../../utils/googleApi'
import { buildJsQuery, pipelineNames } from '../../scripts/jsquery-build.mjs'
import { REHEARSAL_MS, rehearsalsOf } from '../../scripts/jsquery/rehearsal'
import type { Rehearsal } from '../../scripts/jsquery/rehearsal'
import { runnableCode, syntaxErrorAt, syntaxErrorOf, syntaxProbeSource } from '../../scripts/jsquery/syntax'
import { workerSource } from '../../scripts/jsquery/workerSource'

// The harness that runs the script Worker bundle (`jsquery/firestore.js`) in Node (2026-12-16, stage 1). It is a
// helper, not a test file.
//
// Instead of the blob Worker of the browser, it creates a vm context in one worker_threads thread and puts in only what
// a Worker has (`self`, `postMessage`, `addEventListener`, `importScripts`, `location` …). There is no `process` or
// `require`, so that the bundle does not take it for Node. The thread is separate so that uncaught rejections of user
// code can be received as the `unhandledRejection` of that thread and passed on as the `unhandledrejection` of the
// Worker (without mixing with those of vitest).
//
// What the sandbox page (scripts/jsquery/sandbox.ts) does is done here too: it checks the syntax first, takes the
// functions out of the bundle as text and pretends they are blob URLs. **What differs from the browser**: masked errors
// ("Script error.") and when `unhandledrejection` arrives. Those two are checked in real Chrome.
//
// `answer` receives the requests the Worker sends out. Every request first passes the background's wall
// (`parseFirestoreFetch`), and goes to `wallErrors` if it does not pass. A refusal that the user's code can fix is
// answered with 400 like in the background (`refusedAnswer`).

export const BLOB_URL = 'blob:chrome-extension://test-extension-id/0b5e3c1a-run'
export const BUNDLE_URL = 'blob:chrome-extension://test-extension-id/7d1f9a42-bundle'
export const NETWORK_ERROR = Symbol('network error')

export type JsQueryAnswer = (
  request: JsQueryHttpRequest,
  parsed: ParsedFirestoreFetch,
) => JsQueryHttpResponse | typeof NETWORK_ERROR | Promise<JsQueryHttpResponse | typeof NETWORK_ERROR>

export type JsQueryHarnessResult = {
  outcome: JsQueryOutcome
  requests: JsQueryHttpRequest[]
  logs: JsQueryLog[]
  dropped: number
  wallErrors: string[]
  /** The number of requests that came after `end` (within `settleMs`). */
  lateRequests: number
}

let bundlePath: string | null = null

/** Builds the bundle (uses the one in `.wxt/jsquery` when the inputs are the same). Called in `beforeAll`. */
export async function prepareJsQueryBundle(): Promise<void> {
  const { files } = await buildJsQuery()

  bundlePath = files.find((file) => file.endsWith('firestore.js')) ?? null
}

export async function runJsQuery(options: {
  code: string
  target: FirestoreTarget
  answer: JsQueryAnswer
  timeoutMs?: number
  /** How long to wait after `end`. Requests that come in that time are counted. */
  settleMs?: number
  /** Each time a batch of logs arrives (to see its order relative to requests). */
  onLogs?: (logs: JsQueryLog[]) => void
}): Promise<JsQueryHarnessResult> {
  if (bundlePath === null) {
    throw new Error('prepareJsQueryBundle() first')
  }

  const shape = shapeJsQueryCode(options.code)
  const start = { runId: 1, ...shape, code: runnableCode(shape), target: options.target }
  const syntaxError = syntaxErrorOf(start.plain)

  if (syntaxError !== null) {
    return stopped(syntaxErrorAt(start.plain, syntaxError, uncaughtErrorOf(start.plain)))
  }

  const rehearsals = start.rehearses ? rehearsalsOf(start) : []
  const refusals = await Promise.all(rehearsals.map((rehearsal) => rehearse(start, rehearsal)))
  const refusal = refusals.find((error) => error !== null)

  if (refusal !== undefined) {
    return stopped(refusal)
  }

  const worker = open(start)
  const requests: JsQueryHttpRequest[] = []
  const logs: JsQueryLog[] = []
  const wallErrors: string[] = []
  let dropped = 0
  let outcome: JsQueryOutcome | null = null
  let lateRequests = 0

  try {
    outcome = await new Promise<JsQueryOutcome>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('jsquery harness: timed out')), options.timeoutMs ?? 15_000)

      worker.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      worker.on('message', async (message) => {
        switch (message?.type) {
          case 'request': {
            if (outcome !== null) {
              lateRequests += 1
            }

            requests.push(message.request)

            let parsed: ParsedFirestoreFetch

            try {
              parsed = parseFirestoreFetch(message.request)
            } catch (e) {
              const refused = refusedAnswer(e)

              wallErrors.push(String(e))
              worker.postMessage(
                refused === null
                  ? { type: 'responseError', callId: message.callId, message: 'wall' }
                  : { type: 'response', callId: message.callId, response: refused },
              )
              return
            }

            const response = await options.answer(message.request, parsed)

            worker.postMessage(
              response === NETWORK_ERROR
                ? { type: 'responseError', callId: message.callId, message: 'offline' }
                : { type: 'response', callId: message.callId, response },
            )
            return
          }

          case 'logs':
            options.onLogs?.(message.logs)
            logs.push(...message.logs)
            dropped += message.dropped
            return

          case 'end':
            clearTimeout(timer)
            outcome = message.outcome
            resolve(message.outcome)
            return
        }
      })
    })

    if (options.settleMs) {
      await new Promise((wake) => setTimeout(wake, options.settleMs))
    }
  } finally {
    await worker.terminate()
  }

  return { outcome, requests, logs, dropped, wallErrors, lateRequests }
}

/** A run that ended without a single request. */
function stopped(error: JsQueryError): JsQueryHarnessResult {
  return { outcome: { ok: false, error }, requests: [], logs: [], dropped: 0, wallErrors: [], lateRequests: 0 }
}

function open(start: JsQueryStart, rehearsal?: Rehearsal): Worker {
  const source = workerSource({ bundleUrl: BUNDLE_URL, start, pipelineNames: pipelineNames(), rehearsal })

  return new Worker(THREAD, {
    eval: true,
    workerData: { source, bundlePath, bundleUrl: BUNDLE_URL, blobUrl: BLOB_URL },
  })
}

/**
 * Runs it first without requests, like the sandbox (scripts/jsquery/rehearsal.ts). null if there is no error that would
 * stop the run.
 */
async function rehearse(start: JsQueryStart, rehearsal: Rehearsal): Promise<JsQueryError | null> {
  const worker = open(start, rehearsal)

  try {
    return await new Promise((resolve) => {
      // The product gives up after 1 second and just runs it. This waits longer, so that on a slow CI the answer of the
      // rehearsal does not depend on the speed of the machine.
      setTimeout(() => resolve(null), REHEARSAL_MS * 5)
      worker.on('error', () => resolve(null))
      worker.on('message', (message) => {
        if (message?.type === 'rehearsed') {
          resolve(message.refusal)
        }
      })
    })
  } finally {
    await worker.terminate()
  }
}

/**
 * The `error` event of the Worker that checks the syntax (`syntaxProbeSource`). vm writes `file:line` on the first line
 * of the stack and marks the column below it with `^`.
 */
function uncaughtErrorOf(code: string): { message: string; lineno: number; colno: number } {
  try {
    runInNewContext(syntaxProbeSource(code), {}, { filename: 'probe' })
  } catch (error) {
    const stack = String((error as Error)?.stack)

    return {
      message: `Uncaught ${String(error)}`,
      lineno: Number(/^probe:(\d+)/.exec(stack)?.[1] ?? 0),
      colno: (/^( *)\^/m.exec(stack)?.[1]?.length ?? -1) + 1,
    }
  }

  return { message: '', lineno: 0, colno: 0 }
}

/** One Firestore REST response (JSON). */
export function json(body: unknown, status = 200): JsQueryHttpResponse {
  return { status, headers: { 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) }
}

/** Google error JSON. */
export function googleError(status: number, code: string, message: string): JsQueryHttpResponse {
  return json({ error: { code: status, message, status: code } }, status)
}

// INFO: The thread side is plain JS (`eval: true`). The globals of the vm context are only those of a Worker.
const THREAD = `
const { parentPort, workerData } = require('node:worker_threads')
const vm = require('node:vm')
const fs = require('node:fs')

const page = {}
vm.runInNewContext(fs.readFileSync(workerData.bundlePath, 'utf8'), { self: page })
const bundle = '(' + page.__fxBundle + ')()'

const listeners = new Map()
const on = (type) => listeners.get(type) ?? []
const ctx = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone, atob, btoa,
  Headers, Request, Response, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, AbortSignal, Blob,
  Event, EventTarget, MessageChannel, performance, crypto: globalThis.crypto,
  location: { href: workerData.blobUrl },
  navigator: { userAgent: 'jsquery-harness' },
  addEventListener(type, listener) { listeners.set(type, [...on(type), listener]) },
  removeEventListener(type, listener) { listeners.set(type, on(type).filter((l) => l !== listener)) },
  postMessage(message) { parentPort.postMessage(message) },
  importScripts(url) {
    if (url !== workerData.bundleUrl) throw new Error('unexpected importScripts ' + url)
    vm.runInContext(bundle, ctx, { filename: workerData.bundleUrl })
  },
}
ctx.self = ctx
vm.createContext(ctx)

parentPort.on('message', (data) => { for (const listener of on('message')) listener({ data }) })
process.on('unhandledRejection', (reason) => {
  for (const listener of on('unhandledrejection')) listener({ reason, preventDefault() {} })
})
process.on('uncaughtException', (error) => {
  for (const listener of on('error')) listener({ error, message: String(error && error.message), preventDefault() {} })
})

vm.runInContext(workerData.source, ctx, { filename: workerData.blobUrl })
`
