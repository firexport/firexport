// The Worker's HTTP: sends the SDK's requests through sandbox → content script → background `firestoreFetch` and
// returns the answers. The end of the run (`drain` in worker.ts) looks at the requests in flight (`pendingRequests`).

import type {
  JsQueryHttpRequest,
  JsQueryHttpResponse,
  SandboxToWorker,
} from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { finish } from './finish'
import { flushLogs } from './logs'
import { rehearsalAnswer } from './rehearsal'
import { sendOnce } from './sdk'
import { rehearsal, runState, scope } from './state'

declare const require: (name: string) => any

const { Readable } = require('stream')
const { Buffer } = require('buffer')

let callSeq = 0
const pending = new Map<number, { resolve: (r: JsQueryHttpResponse) => void; reject: (e: Error) => void }>()

scope.addEventListener('message', (event) => {
  const message = event.data as SandboxToWorker | undefined

  if (message?.type !== 'response' && message?.type !== 'responseError') {
    return
  }

  const waiter = pending.get(message.callId)

  if (waiter === undefined) {
    return
  }

  pending.delete(message.callId)
  runState.activity += 1

  if (message.type === 'response') {
    waiter.resolve(message.response)
  } else {
    // INFO: A network failure is thrown like a fetch failure, and gax handles it by its own rules (retry on
    // UNAVAILABLE).
    waiter.reject(new TypeError(`Failed to fetch (${message.message})`))
  }
})

function send(request: JsQueryHttpRequest, signal?: AbortSignal): Promise<JsQueryHttpResponse> {
  if (rehearsal !== null) {
    runState.activity += 1

    const answer = rehearsalAnswer(request)

    if (answer === null) {
      finish({ ok: false, error: { kind: 'unsettled' } })
    }

    return answer === null ? new Promise(() => {}) : Promise.resolve(answer)
  }

  return new Promise((resolve, reject) => {
    const callId = ++callSeq
    const abort = () => {
      // If a rejected request went out later from the queue, a write that was retried would happen twice.
      if (pending.delete(callId)) {
        scope.postMessage({ type: 'cancel', callId })
      }

      runState.activity += 1
      const error = new Error('The operation was aborted')
      error.name = 'AbortError'
      reject(error)
    }

    if (signal?.aborted) {
      abort()
      return
    }

    signal?.addEventListener('abort', abort, { once: true })
    runState.activity += 1
    pending.set(callId, {
      resolve: (response) => {
        signal?.removeEventListener('abort', abort)
        resolve(response)
      },
      reject: (error) => {
        signal?.removeEventListener('abort', abort)
        reject(error)
      },
    })
    // INFO: Logs from before the request are sent first: if the run ends at this request (a read-only refusal …), the
    // Worker stops and the batched logs are lost.
    flushLogs()
    scope.postMessage({ type: 'request', callId, request })
  })
}

function headersOf(init: unknown): Record<string, string> {
  const out: Record<string, string> = {}

  new Headers((init ?? {}) as HeadersInit).forEach((value, key) => {
    out[key] = value
  })

  return out
}

function bodyText(body: unknown): string | undefined {
  if (body === undefined || body === null) {
    return undefined
  }

  return typeof body === 'string' ? body : new TextDecoder().decode(body as ArrayBuffer)
}

/**
 * The auth object gax receives as `options.auth`. It has `getRequestHeaders`, so gax uses it directly as an AuthClient
 * (createStub in fallback.js). `GoogleAuth` in the auth library's substitute (shims/google-auth-library.cjs) passes
 * this along too.
 */
class ProxyAuth {
  universeDomain = 'googleapis.com'
  projectId: string | undefined

  async getRequestHeaders() {
    return new Headers()
  }

  async getUniverseDomain() {
    return 'googleapis.com'
  }

  // gax calls this in the gaxios style: `responseType: 'stream'`, a `validateStatus` that rejects 401 and 403,
  // `signal`. Getting a new token is the background's job, so a 401 or 403 here is final. We must reject as gaxios
  // does, because gax decodes Google's error JSON from the rejection.
  async fetch(url: string, init: any = {}) {
    const headers = headersOf(init.headers)
    const response = await sendOnce(headers, () =>
      send(
        {
          url: String(url),
          method: String(init.method ?? 'GET').toUpperCase(),
          headers,
          body: bodyText(init.body),
        },
        init.signal,
      ),
    )
    const buffer = Buffer.from(response.body ?? '', 'utf8')

    if (response.status === 401 || response.status === 403) {
      const error: any = new Error(response.body || `Request failed with status code ${response.status}`)
      error.status = response.status
      error.response = { status: response.status, data: response.body }
      throw error
    }

    return {
      status: response.status,
      statusText: '',
      ok: response.status >= 200 && response.status < 300,
      headers: new Headers(response.headers ?? {}),
      // INFO: Server-streaming RPCs (runQuery, batchGet, runAggregationQuery) feed this body to gax's StreamArrayParser
      // with `stream.pipeline`.
      body: new Readable({
        read(this: any) {
          this.push(buffer)
          this.push(null)
        },
      }),
      arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
      text: async () => response.body ?? '',
      json: async () => JSON.parse(response.body || 'null'),
    }
  }
}

export const proxyAuth = new ProxyAuth()
;(globalThis as any).__fxProxyAuth = proxyAuth

/** The number of requests in flight. */
export function pendingRequests(): number {
  return pending.size
}
