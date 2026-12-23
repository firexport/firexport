// The messages and value shapes exchanged by the three places of the script runner (2026-12-16, stage 1). The places
// are:
//  - The content script of the console tab (runner.ts): creates runs, passes Firestore requests to the background's
//    `firestoreFetch` and holds the state.
//  - The hidden sandbox page (scripts/jsquery/sandbox.ts, `jsquery/jsquery.html`): talks to the content script only
//    through one `MessageChannel` port and creates a blob Worker for each run. Scripts of the console page do not see
//    this conversation.
//  - The Worker (scripts/jsquery/worker.ts, the `jsquery/firestore.js` bundle): runs the user's code on
//    `@google-cloud/firestore`. All HTTP of the SDK goes out as `request` and comes back as `response`. **None of the
//    three has the token**: the background attaches it.
//
// This file has only types and pure functions, because both the sandbox and Worker bundles (esbuild) and the content
// bundle (WXT) import it.

import type { FirestoreTarget } from '../../../../utils/googleApi'
import type { JsQueryCodeShape } from './codeShape'

/**
 * One HTTP request that goes out from the Worker → (sandbox → content), exactly as the SDK made it (gax REST fallback).
 */
export type JsQueryHttpRequest = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

/** Its response. Whatever the HTTP status, it goes to the SDK as is, and the SDK parses Google's error JSON. */
export type JsQueryHttpResponse = { status: number; headers: Record<string, string>; body: string }

/**
 * The value returned by the Worker, converted so that it can pass through structured cloning. Values that can be
 * written as JSON stay as they are, and Firestore values and special JS values are objects with a `$fx` tag (the other
 * keys of a tagged object are fixed for each kind). The screen (stage 2) draws them as a table or JSON.
 */
export type JsValue = null | boolean | number | string | JsValue[] | { [key: string]: JsValue } | JsTagged

export type JsTagged =
  | { $fx: 'undefined' }
  | { $fx: 'bigint'; value: string }
  | { $fx: 'function'; name: string }
  | { $fx: 'symbol'; description: string }
  | { $fx: 'date'; iso: string | null }
  | { $fx: 'error'; name: string; message: string }
  | { $fx: 'timestamp'; seconds: number; nanoseconds: number; iso: string }
  | { $fx: 'geoPoint'; latitude: number; longitude: number }
  /**
   * `database` only when it differs from the database of the run: `projects/{p}/databases/{db}`. The names in exports
   * come from it.
   */
  | { $fx: 'documentReference'; path: string; database?: string }
  | { $fx: 'collectionReference'; path: string; database?: string }
  | { $fx: 'bytes'; base64: string }
  | { $fx: 'vector'; values: number[] }
  | {
      $fx: 'document'
      id: string
      path: string
      exists: boolean
      data: JsValue
      /**
       * The two times of a document, as RFC 3339 wire text (`wireTimestamp`). null for a missing document or when
       * unknown. Added in stage 3 (2026-12-16), used by the document time columns of exports and by charts.
       */
      createTime?: string | null
      updateTime?: string | null
      /** Only when it differs from the database of the run: `projects/{p}/databases/{db}`. */
      database?: string
    }
  | { $fx: 'querySnapshot'; size: number; docs: JsValue[] }
  | { $fx: 'aggregate'; data: JsValue }
  | { $fx: 'writeResult'; writeTime: JsValue }
  | { $fx: 'pipelineSnapshot'; results: JsValue[] }
  /**
   * A class instance: its fields. A user object with a key called `$fx` (document data too) is also wrapped in this
   * (className `Object`), so that a user's value is not read as our tag. That is why `value` is not a tag: readers go
   * over the keys of `value.value` as they are, without checking it with `isTagged` again.
   */
  | { $fx: 'object'; className: string; value: { [key: string]: JsValue } }
  /**
   * `Map`, in insertion order. Keys are the text to show on the screen (strings as they are, references as paths, times
   * as ISO 8601, the rest as their text), so the same text can appear more than once.
   */
  | { $fx: 'map'; entries: [string, JsValue][] }
  /**
   * The label of something that is not data: a query that was not called `Query(users)`, `WriteBatch`,
   * `FieldValue.serverTimestamp()`, the text of a regular expression …
   */
  | { $fx: 'label'; text: string }
  | { $fx: 'circular' }
  | { $fx: 'truncated' }

/**
 * Firestore Timestamp → RFC 3339 text of the wire (REST). By the rules of proto3 JSON there are 0, 3, 6 or 9 decimal
 * places (`…:03Z`, `…:03.120Z`, `…:03.123456Z`). It is the same shape as the document times the console receives, so
 * value formats (`formatTimestamp` in value.ts) read it as is. Used by both the Worker and the content script.
 */
export function wireTimestamp(seconds: number, nanoseconds: number): string {
  const base = new Date(seconds * 1000).toISOString().slice(0, 19)
  const nanos = Math.max(0, Math.min(999_999_999, Math.trunc(nanoseconds)))

  if (nanos === 0) {
    return `${base}Z`
  }

  const digits = String(nanos).padStart(9, '0')

  return `${base}.${nanos % 1_000_000 === 0 ? digits.slice(0, 3) : nanos % 1_000 === 0 ? digits.slice(0, 6) : digits}Z`
}

/** One log line. `at` is in milliseconds from the start of the run. */
export type JsQueryLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'
export type JsQueryLog = { level: JsQueryLogLevel; at: number; text: string }

/**
 * Why a run ended with an error. The screen (stage 2) picks the text by its table of states and errors. There is no
 * text here.
 *  - `syntax`: the user's code has invalid syntax. `line` is the line in the editor (from 1), and `column` is the
 *    column in that line (from 1, absent when unknown).
 *  - `exception`: the user's code threw (Google errors of the SDK are here too). `code` is the status name of the
 *    Google error (`PERMISSION_DENIED` …), and `indexUrl` is the create-index link that Google writes when an index is
 *    missing.
 *  - `unavailable`: something this runner does not have was called. `name` is its name (`onSnapshot`, `fetch`,
 *    `require('fs')` …).
 *  - `readOnly`: a read-only run tried to send a write. The background did not send it.
 *  - `google`: the background could not send the request (`code` is one of `GOOGLE_API_ERRORS` in utils/googleApi.ts or
 *    `UNAUTHENTICATED`). It is about something outside the run, such as allowing access or the active project.
 *  - `exit`: the user's code called `process.exit(code)` with a value other than 0.
 *  - `unsettled`: nothing is left that could settle the Promise the code is waiting for (`await bulkWriter.set()`
 *    without a flush …). Node ends silently.
 *  - `crashed`: the Worker or the sandbox died outside the user's code (the bundle could not be loaded, the sandbox did
 *    not start …).
 */
export type JsQueryError =
  | { kind: 'syntax'; message: string; line: number | null; column?: number | null }
  | {
      kind: 'exception'
      name: string
      message: string
      code: string | null
      line: number | null
      stack: string
      indexUrl: string | null
    }
  | { kind: 'unavailable'; name: string; line: number | null }
  | { kind: 'readOnly' }
  | { kind: 'google'; code: string; detail: string }
  | { kind: 'exit'; code: number }
  | { kind: 'unsettled' }
  | { kind: 'crashed'; message: string }

/** The end of the Worker: either a value (what was returned, or `{ $fx: 'undefined' }` if nothing was) or an error. */
export type JsQueryOutcome = { ok: true; value: JsValue } | { ok: false; error: JsQueryError }

/**
 * What is passed to the sandbox when a run starts. Everything except `runId` and `target` is the text of the editor as
 * prepared by codeShape.ts. The number of lines and the line numbers are the same as in the editor.
 */
export type JsQueryStart = { runId: number; target: FirestoreTarget } & JsQueryCodeShape

/** content script → sandbox. */
export type HostToSandbox =
  | { type: 'start'; run: JsQueryStart }
  | { type: 'stop'; runId: number }
  | { type: 'response'; runId: number; callId: number; response: JsQueryHttpResponse }
  /**
   * The request did not reach Google (network). The SDK receives it as a fetch failure and retries by its own rules.
   */
  | { type: 'responseError'; runId: number; callId: number; message: string }
  /**
   * Is it alive? The sandbox answers with `pong`. When the user's code uses up the memory and the process of the
   * sandbox dies, there is no answer (runner.ts).
   */
  | { type: 'ping' }

/** sandbox → content script. `ready` comes once, after the port is received. */
export type SandboxToHost =
  | { type: 'ready' }
  | { type: 'pong' }
  | { type: 'request'; runId: number; callId: number; request: JsQueryHttpRequest }
  | { type: 'cancel'; runId: number; callId: number }
  | { type: 'logs'; runId: number; logs: JsQueryLog[]; dropped: number }
  | { type: 'end'; runId: number; outcome: JsQueryOutcome }

/**
 * Worker → sandbox. The sandbox adds `runId` and passes it on as is (only `end` is also created by the sandbox, from
 * the Worker's `onerror`).
 */
export type WorkerToSandbox =
  | { type: 'request'; callId: number; request: JsQueryHttpRequest }
  /** The SDK gave up on that request (60 seconds passed). If it has not been sent yet, it is not sent. */
  | { type: 'cancel'; callId: number }
  | { type: 'logs'; logs: JsQueryLog[]; dropped: number }
  | { type: 'end'; outcome: JsQueryOutcome }
  /**
   * The end of the rehearsal (scripts/jsquery/rehearsal.ts). If there is a `refusal`, the code opens another project
   * and is not run. The sandbox checks this.
   */
  | { type: 'rehearsed'; refusal: JsQueryError | null }

/** sandbox → Worker. */
export type SandboxToWorker =
  | { type: 'response'; callId: number; response: JsQueryHttpResponse }
  | { type: 'responseError'; callId: number; message: string }

/**
 * The window message with which the content script passes the port to the sandbox. `nonce` must equal the part after
 * `#` in the iframe URL (sandbox.ts).
 */
export const SANDBOX_CONNECT = 'firexport-jsquery-connect'

/**
 * The name called in place of `import(…)` in the user's code (codeShape.ts replaces it and env.ts provides it). It is
 * as long as `import`, so columns do not shift.
 */
export const DYNAMIC_IMPORT = '__fxim'

/**
 * The names of calls that only get a service or a module. Used both by the side that finds the unused ones
 * (codeIdle.ts) and by the side that puts something empty in their place (env.ts).
 */
export const SERVICE_GETTER =
  /^(?:get(?:AppCheck|Auth|Database|DataConnect|Eventarc|Extensions|Functions|Installations|MachineLearning|Messaging|ProjectManagement|RemoteConfig|SecurityRules|Storage)|appCheck|auth|bucket|database|messaging|remoteConfig|storage|config|loadEnvConfig)$/

/**
 * The number of log lines a run collects. Beyond that they are dropped and only their number is counted (`dropped`).
 */
export const MAX_LOG_LINES = 5000

/**
 * The names of pipeline stages that only read (pipelines/stage.js of SDK 9.4.1). Names not in this list (the writing
 * stages delete, update, insert and upsert, anything sent with `rawStage`, new stages) count as writes, so a mistake
 * errs on the side of blocking. Used by the read-only wall (background/google/firestoreFetch.ts) and the Worker
 * (whether it may send again, whether it may call a returned pipeline). When upgrading the SDK, check the `name`s in
 * stage.js again.
 */
export const READ_STAGES: ReadonlySet<string> = new Set([
  'collection',
  'collection_group',
  'database',
  'documents',
  'subcollection',
  'literals',
  'where',
  'find_nearest',
  'search',
  'sample',
  'union',
  'unnest',
  'limit',
  'offset',
  'replace_with',
  'select',
  'add_fields',
  'remove_fields',
  'aggregate',
  'distinct',
  'sort',
  'let',
])
