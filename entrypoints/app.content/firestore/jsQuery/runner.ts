import { GOOGLE_API_ERRORS, GoogleApiError, requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreTarget } from '../../../../utils/googleApi'
import { noteJsQueryRequest } from '../readMeter'
import { noteScriptResponse } from '../schema/collect'
import { shapeJsQueryCode, strayBraceOf } from './codeShape'
import { countsOf, isPartlyWritten, isPipelineWrite } from './counts'
import type { JsQueryCounts, TransactionDeletes } from './counts'
import { jsQueryEditionOf, knownJsQueryEdition } from './edition'
import { NO_EXPLAINS, addExplainEntry, explainEntryOf } from './explainRows'
import type { JsQueryExplains } from './explainRows'
import { exchangeWithExplain, newExplainLoading } from './explainExchange'
import type { ExplainLoading } from './explainExchange'
import type {
  JsQueryError,
  JsQueryHttpRequest,
  JsQueryHttpResponse,
  JsQueryLog,
  JsQueryOutcome,
  JsValue,
  SandboxToHost,
} from './protocol'
import { MAX_LOG_LINES } from './protocol'
import { jsQueryTargetKey } from './route'
import { connectSandbox, dropSandbox } from './sandboxHost'
import type { SandboxConnection } from './sandboxHost'
import { addSources, sourcesOf } from './sources'
import type { JsQuerySource } from './sources'
import { trackJsQueryRun } from './track'
import { placeOfRequest, retriedCodeOf } from './wire'
import type { RequestPlace } from './wire'

// Run management for scripts (2026-12-16, stage 1; the screen is stage 2). It lives in the content script of the
// console tab: a run continues while the user goes to another screen within the console, and its state is there when
// they return to the Script screen. Closing or reloading the tab stops it.
//
//  - One run per database. While that database has a run in progress, no new one starts (the screen shows `Stop` in
//    place of `Run`).
//  - The sandbox creates a new Worker for each run, so no variables remain from the previous run. `Stop` is
//    `terminate()` on the Worker. Writes that already went out are not undone.
//  - The Worker's HTTP requests go one by one to `firestoreFetch` in the background. **The read-only mark is attached
//    here, for each run**; the sandbox and the Worker cannot change it. When the background refuses a write
//    (`google_api_read_only`), the run ends on the spot with a `readOnly` error. A try/catch in user code cannot
//    swallow it.
//  - Failures outside the run, such as missing permission or the active project (things the background could not send),
//    also end the run (`google`). A network failure is handed back to the SDK as a failed fetch, and the SDK retries by
//    its own rules. An HTTP error answered by Google (403, 400 …) goes to the SDK as a response and becomes an
//    exception in user code. The reason is kept in `retrying` during retries, because the SDK retries silently for up
//    to 10 minutes.
//  - **A run belongs to this one project.** If a request is addressed to another project, it is not sent and the run
//    ends; user code could get around a check inside the Worker. Other databases of the same project are allowed
//    (`getFirestore('other')`).
//  - The numbers of documents read and written are counted here for each response (counts.ts). `Writes` is the sum of
//    writes and deletes. The same numbers are recorded under `Script` in `Console usage` (stage 3: noteJsQueryRequest
//    in readMeter.ts, with writes and deletes separate).
//  - How many documents were read from which collection is collected from the same responses (`sources`: sources.ts,
//    2026-12-17). It is used below an empty result and in the question of the Gemini box.
//  - While a run is in progress, the sandbox is asked whether it is alive (`watchSandbox`). If user code uses up all
//    the memory, the process dies silently and the end never arrives. The run then ends as `crashed` and the sandbox is
//    discarded, so that the next run gets a new one.
//  - When a run ends (done, error or stopped), one `script_run` is sent (stage 3: track.ts), even if the user has left
//    the screen.
//
// ## Query explain (2026-12-19)
//
// Read requests sent by the code carry Google's explain option, and the explanation is taken out of the response before
// the SDK gets it. The query runs only once. **What the code receives must be the same as if the option had not been
// attached.** When to attach it, and what to do when that fails or the stripped response cannot be trusted, is in
// explainExchange.ts. This file supplies those rules with the way to send (the background) and the state of the run.
//  - The edition is asked for when a run starts (edition.ts) and is **not waited for**. While it is unknown, all three
//    kinds carry the option (a classic query on Enterprise is refused once and then stops carrying it). A database that
//    is not the run's own (`getFirestore('other')`) is asked about separately when first sent to.
//  - Places that refused the explanation (`refusedLoads`) are remembered until the page is loaded again. Failures of
//    requests that carried the option, and network failures, are counted per run (`loadings`).
//  - **Counting uses the response from before the explanation is stripped**, because that is where Google's billed
//    reads and read units are (counts.ts). Read units are counted separately from reads (`readUnits`).
//  - Each request leaves a row (`explains`: explainRows.ts). The `Query explain` tab of the result card draws and
//    copies them.
//
// The screen listens with `subscribeJsQueryRuns` and reads with `jsQueryRunOf`. The state object is new on every change
// (it goes straight into React's useSyncExternalStore).

export type JsQueryRunStatus = 'running' | 'done' | 'error' | 'stopped'

export type JsQueryRun = Readonly<{
  id: number
  target: FirestoreTarget
  /**
   * The code that was run, exactly as it was in the editor. Compared with the current editor text (if edited since,
   * this run does not belong to that code).
   */
  code: string
  readOnly: boolean
  status: JsQueryRunStatus
  /** Milliseconds from `Date.now()`. */
  startedAt: number
  endedAt: number | null
  reads: number
  /** Read units on Enterprise: the value Google puts in pipeline responses. Not added to document reads (`reads`). */
  readUnits: number
  writes: number
  /** A request failed while writing, so more than `writes` may have been written (`isPartlyWritten` in counts.ts). */
  hasUnknownWrites: boolean
  /** Where documents were read from, in the order first read. */
  sources: readonly JsQuerySource[]
  /** The read requests that were sent: the rows of the `Query explain` tab. */
  explains: JsQueryExplains
  /** Whether the database is Enterprise. null while unknown. */
  isEnterprise: boolean | null
  /**
   * If the last request failed and the SDK is retrying, the name of the failure (`RESOURCE_EXHAUSTED` …, or
   * `NETWORK_ERROR` for a network failure). null once any request succeeds.
   */
  retrying: string | null
  logs: readonly JsQueryLog[]
  /** Number of log lines dropped beyond `MAX_LOG_LINES`. */
  droppedLogs: number
  /** The returned value when `done` (`{ $fx: 'undefined' }` if there was none). */
  value: JsValue | null
  /** The reason when `error`. */
  error: JsQueryError | null
}>

export type JsQueryStartOptions = {
  code: string
  target: FirestoreTarget
  readOnly: boolean
  /**
   * The Google account to use: the one signed in to the console (the screen picks it). Without it, the background uses
   * the only connection there is.
   */
  account?: string
}

const runs = new Map<string, JsQueryRun>()
const listeners = new Set<() => void>()
let runSeq = 0
let sandbox: SandboxConnection | null = null
let unlistenSandbox = () => {}
/**
 * Pings go out at this interval, and this many unanswered pings mean the sandbox is dead. It counts pings rather than
 * time, so that sleep and the slow timers of a background tab do not end a healthy run.
 */
const PING_MS = 2_000
const MAX_UNANSWERED_PINGS = 3
let unansweredPings = 0
let pinger: ReturnType<typeof setInterval> | null = null
/** The account to use for each run. Deleted when the run ends. */
const accounts = new Map<number, string | undefined>()
/**
 * Per run (keyed by its `target` object): how many documents pipelines inside a transaction deleted. The commit uses it
 * to tell writes from deletes (counts.ts).
 */
const transactionDeletes = new WeakMap<FirestoreTarget, TransactionDeletes>()

/**
 * How many requests are handed to the background at a time. What has been handed over goes out even if the run is
 * stopped, so if ten thousand un-awaited deletes were handed over at once, `Stop` could not prevent any of them. This
 * is more than Chrome sends to one server in parallel (about 100 over HTTP/2), so it does not slow anything down.
 */
const MAX_IN_FLIGHT = 200
type RequestQueue = { waiting: Map<number, JsQueryHttpRequest>; active: number }
/** Per run (keyed by its `target` object): the requests not handed over yet and the number in flight. */
const queues = new WeakMap<FirestoreTarget, RequestQueue>()

/**
 * Query explain for one run: the number of the request sent, the attaching state (failure counts and why it stopped),
 * and the databases whose edition was asked for.
 */
type RunExplain = { seq: number; loading: ExplainLoading; asked: Set<string> }
/** Per run (keyed by its `target` object). */
const loadings = new WeakMap<FirestoreTarget, RunExplain>()
/**
 * Places that refuse requests carrying the explain option, or whose stripped response cannot be trusted
 * (`explainRefusalKey` in explainExchange.ts). Kept until the page is loaded again.
 */
const refusedLoads = new Set<string>()

export function jsQueryRunOf(target: FirestoreTarget): JsQueryRun | null {
  return runs.get(jsQueryTargetKey(target)) ?? null
}

export function subscribeJsQueryRuns(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notify() {
  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }
}

/** Updates the run if it is the one in progress. Does nothing if it has ended or is a different run. */
function update(target: FirestoreTarget, id: number, change: (run: JsQueryRun) => Partial<JsQueryRun>): boolean {
  return jsQueryRunOf(target)?.status === 'running' && updateAny(target, id, change)
}

/** Updates ended runs too. */
function updateAny(target: FirestoreTarget, id: number, change: (run: JsQueryRun) => Partial<JsQueryRun>): boolean {
  const key = jsQueryTargetKey(target)
  const run = runs.get(key)

  if (run === undefined || run.id !== id) {
    return false
  }

  runs.set(key, { ...run, ...change(run) })
  notify()

  return true
}

export function startJsQueryRun(options: JsQueryStartOptions): JsQueryRun {
  const target = { projectId: options.target.projectId, databaseId: options.target.databaseId }

  if (jsQueryRunOf(target)?.status === 'running') {
    throw new Error('jsquery: a run is already running on this database')
  }

  const run: JsQueryRun = {
    id: ++runSeq,
    target,
    code: options.code,
    readOnly: options.readOnly,
    status: 'running',
    startedAt: Date.now(),
    endedAt: null,
    reads: 0,
    readUnits: 0,
    writes: 0,
    hasUnknownWrites: false,
    sources: [],
    explains: NO_EXPLAINS,
    isEnterprise: knownJsQueryEdition(jsQueryTargetKey(target)),
    retrying: null,
    logs: [],
    droppedLogs: 0,
    value: null,
    error: null,
  }

  // INFO: A ping sent when the previous run was stopped is still unanswered. If this run were sent to a dead sandbox,
  // it would never end either.
  if (unansweredPings > 0 && runningRuns().length === 0) {
    loseSandbox()
  }

  runs.set(jsQueryTargetKey(target), run)
  accounts.set(run.id, options.account)
  notify()
  askEdition(run, target)

  connectSandbox()
    .then((connection) => {
      attach(connection)

      if (isRunning(run)) {
        connection.send({
          type: 'start',
          run: { runId: run.id, ...shapeJsQueryCode(options.code), target },
        })
        watchSandbox()
      }
    })
    .catch((e) => end(target, run.id, { ok: false, error: { kind: 'crashed', message: String(e) } }))

  return run
}

/** Stops the run of this database. Does nothing if no run is in progress. */
export function stopJsQueryRun(target: FirestoreTarget): void {
  const run = jsQueryRunOf(target)

  if (run?.status !== 'running') {
    return
  }

  sandbox?.send({ type: 'stop', runId: run.id })
  accounts.delete(run.id)

  if (update(target, run.id, () => ({ status: 'stopped', endedAt: Date.now() }))) {
    trackEnded(target)
  }

  // INFO: If a run of another database is in progress in the same sandbox, `watchSandbox` keeps watching it.
  if (runningRuns().length === 0) {
    if (unansweredPings > 0) {
      loseSandbox()
    } else {
      ping()
    }
  }
}

function attach(connection: SandboxConnection) {
  if (sandbox === connection) {
    return
  }

  unlistenSandbox()
  sandbox = connection
  unansweredPings = 0
  unlistenSandbox = connection.listen(onSandbox)
}

function runningRuns(): JsQueryRun[] {
  return [...runs.values()].filter((run) => run.status === 'running')
}

function ping() {
  if (sandbox !== null) {
    unansweredPings += 1
    sandbox.send({ type: 'ping' })
  }
}

/**
 * Pings while there is a run in progress. The sandbox page answers even while user code (the Worker) is in a long loop,
 * so no answer means the process is dead.
 */
function watchSandbox() {
  pinger ??= setInterval(() => {
    const running = runningRuns()

    if (running.length === 0) {
      stopWatching()
      return
    }

    if (unansweredPings < MAX_UNANSWERED_PINGS) {
      ping()
      return
    }

    loseSandbox()

    for (const run of running) {
      end(run.target, run.id, { ok: false, error: { kind: 'crashed', message: '' } })
    }
  }, PING_MS)
}

function stopWatching() {
  if (pinger !== null) {
    clearInterval(pinger)
    pinger = null
  }
}

function loseSandbox() {
  stopWatching()
  unlistenSandbox()
  unlistenSandbox = () => {}
  unansweredPings = 0
  sandbox = null
  dropSandbox()
}

function runById(runId: number): JsQueryRun | null {
  for (const run of runs.values()) {
    if (run.id === runId) {
      return run
    }
  }

  return null
}

function onSandbox(message: SandboxToHost) {
  // INFO: Any message means it is alive. With code that sends tens of thousands of un-awaited writes, the `pong` queues
  // up behind those requests.
  unansweredPings = 0

  if (message.type === 'ready' || message.type === 'pong') {
    return
  }

  const run = runById(message.runId)

  if (run === null || run.status !== 'running') {
    return
  }

  switch (message.type) {
    case 'request':
      enqueue(run, message.callId, message.request)
      return

    case 'cancel':
      queues.get(run.target)?.waiting.delete(message.callId)
      return

    case 'logs':
      update(run.target, run.id, (current) => {
        const room = Math.max(0, MAX_LOG_LINES - current.logs.length)

        return {
          logs: room === 0 ? current.logs : [...current.logs, ...message.logs.slice(0, room)],
          droppedLogs: current.droppedLogs + message.dropped + Math.max(0, message.logs.length - room),
        }
      })
      return

    case 'end':
      end(run.target, run.id, placeSyntaxError(run.code, message.outcome))
      return
  }
}

/**
 * Maps the position of a syntax error to the editor text. What V8 saw is the text reshaped by codeShape.ts, and that
 * text is the body of a function.
 */
function placeSyntaxError(code: string, outcome: JsQueryOutcome): JsQueryOutcome {
  if (outcome.ok || outcome.error.kind !== 'syntax') {
    return outcome
  }

  const { error } = outcome
  const brace = strayBraceOf(code)

  // INFO: For an object with a missing comma (`{ a: 1 b: 2 }`), the parser also considers the perfectly good `}`
  // unmatched. If V8 stopped before it, V8 is right.
  if (
    brace !== null &&
    (error.line === null ||
      brace.line < error.line ||
      (brace.line === error.line && (error.column == null || brace.column <= error.column)))
  ) {
    return { ok: false, error: { kind: 'syntax', message: "SyntaxError: Unexpected token '}'", ...brace } }
  }

  // INFO: On a line where text such as `return (` was inserted, the columns are shifted, so only the line is reported.
  const isShaped =
    error.line !== null && code.split('\n')[error.line - 1] !== shapeJsQueryCode(code).plain.split('\n')[error.line - 1]

  return isShaped ? { ok: false, error: { ...error, column: null } } : outcome
}

function isRunning(run: JsQueryRun): boolean {
  const current = jsQueryRunOf(run.target)

  return current?.id === run.id && current.status === 'running'
}

/** Queues a request. What remains in the queue of a stopped or ended run is discarded. */
function enqueue(run: JsQueryRun, callId: number, request: JsQueryHttpRequest) {
  const queue = queues.get(run.target) ?? { waiting: new Map(), active: 0 }

  queues.set(run.target, queue)
  queue.waiting.set(callId, request)
  pump(run, queue)
}

function pump(run: JsQueryRun, queue: RequestQueue) {
  if (!isRunning(run)) {
    queue.waiting.clear()
    return
  }

  for (const [callId, request] of queue.waiting) {
    if (queue.active >= MAX_IN_FLIGHT) {
      return
    }

    queue.waiting.delete(callId)
    queue.active += 1
    forward(run, callId, request).finally(() => {
      queue.active -= 1
      pump(run, queue)
    })
  }
}

async function forward(run: JsQueryRun, callId: number, request: JsQueryHttpRequest) {
  const reply = (message: Parameters<SandboxConnection['send']>[0]) => {
    if (isRunning(run)) {
      sandbox?.send(message)
    }
  }

  const place = placeOfRequest(request)

  // INFO: The wall only checks that address and body agree with each other. Which project it must be is known here.
  if (place?.projectId !== run.target.projectId) {
    sandbox?.send({ type: 'stop', runId: run.id })
    end(run.target, run.id, {
      ok: false,
      error:
        place === null
          ? { kind: 'google', code: GOOGLE_API_ERRORS.invalidRequest, detail: 'firestoreFetch: bad path' }
          : { kind: 'unavailable', name: `projectId '${place.projectId}'`, line: null },
    })
    return
  }

  const seq = nextSeq(run)

  try {
    const { result, counted, wasted } = await exchange(run, place, request)
    const counts = countsOf(request, counted, deletesOf(run.target))
    const isUnknown = isPartlyWritten(request, result)

    // INFO: Recorded under the database that was read, which may not be the run's own.
    noteJsQueryRequest({ projectId: place.projectId, databaseId: place.databaseId }, counts)

    if (wasted !== null) {
      noteJsQueryRequest({ projectId: place.projectId, databaseId: place.databaseId }, wasted)
    }

    // INFO: All readers look at the response from before stripping. It is already parsed (`answerOf` in wire.ts). They
    // do not read the explain field.
    const sources = sourcesOf(request, counted, run.target)
    const entry = explainEntryOf(seq, request, counted, counts)

    noteRetrying(run, retriedCodeOf(result))

    // INFO: Responses that arrive after the run ended are counted too: the requests had already gone out, were written
    // and were billed. If a run that ended because one of several parallel writes failed left the rest out, the user
    // would misjudge whether it is safe to run again.
    if (
      counts.reads > 0 ||
      counts.readUnits > 0 ||
      counts.writes > 0 ||
      counts.deletes > 0 ||
      sources.length > 0 ||
      isUnknown ||
      entry !== null ||
      wasted !== null
    ) {
      updateAny(run.target, run.id, (current) => ({
        reads: current.reads + counts.reads + (wasted?.reads ?? 0),
        readUnits: current.readUnits + counts.readUnits + (wasted?.readUnits ?? 0),
        writes: current.writes + counts.writes + counts.deletes,
        hasUnknownWrites: current.hasUnknownWrites || isUnknown,
        sources: addSources(current.sources, sources),
        explains: entry === null ? current.explains : addExplainEntry(current.explains, entry),
      }))
    }

    reply({ type: 'response', runId: run.id, callId, response: result })

    // INFO: The structure that the Gemini box sends (stage 4, schema/collect.ts): path shapes, fields and types from
    // the documents and collection lists the code received. This runs after the response has been passed on, so the
    // code does not wait for it. It does not throw, but has its own try anyway.
    try {
      noteScriptResponse(request, counted)
    } catch (e) {
      console.log(e)
    }
  } catch (e) {
    if (e instanceof GoogleApiError && e.code === 'NETWORK_ERROR') {
      noteRetrying(run, e.code)

      // The connection may have broken while the answer was being received, in which case the server has already
      // written.
      if (isPipelineWrite(request)) {
        updateAny(run.target, run.id, () => ({ hasUnknownWrites: true }))
      }

      reply({ type: 'responseError', runId: run.id, callId, message: e.message })
      return
    }

    const error: JsQueryError =
      e instanceof GoogleApiError
        ? e.code === GOOGLE_API_ERRORS.readOnly
          ? { kind: 'readOnly' }
          : { kind: 'google', code: e.code, detail: e.detail }
        : { kind: 'crashed', message: String(e) }

    sandbox?.send({ type: 'stop', runId: run.id })
    end(run.target, run.id, { ok: false, error })
  }
}

/** Sends one request to the background and gets the response, joining the parts of a large one. */
async function send(run: JsQueryRun, request: JsQueryHttpRequest): Promise<JsQueryHttpResponse> {
  const response = await requestGoogleApi('firestoreFetch', {
    account: accounts.get(run.id),
    readOnly: run.readOnly,
    request,
  })
  let body = response.body

  for (let index = 2; index <= response.parts; index += 1) {
    body += await partOf(response.partsKey, index)
  }

  return { status: response.status, headers: response.headers, body }
}

type Exchange = {
  /**
   * The response for the SDK: the answer to its own request, or a successful response with only the explain field
   * removed.
   */
  result: JsQueryHttpResponse
  /** The response to count and read: the one before the explain is cut out. */
  counted: JsQueryHttpResponse
  /**
   * The counts billed for a discarded response: the request with the option succeeded, but the stripped response could
   * not be trusted, so the request was sent again. null if there was none.
   */
  wasted: JsQueryCounts | null
}

/**
 * One request and its response. If the explain option can be attached, it is attached and then stripped; if the result
 * cannot be trusted, the answer to the original request is given (explainExchange.ts).
 */
async function exchange(run: JsQueryRun, place: RequestPlace, request: JsQueryHttpRequest): Promise<Exchange> {
  const database = { projectId: place.projectId, databaseId: place.databaseId }

  // INFO: The edition of a database that is not the run's own is asked for separately, without waiting for the answer.
  askEdition(run, database)

  const { result, counted, discarded } = await exchangeWithExplain(request, {
    send: (sent) => send(run, sent),
    isEnterprise: knownJsQueryEdition(jsQueryTargetKey(database)),
    loading: loadingOf(run.target).loading,
    refused: refusedLoads,
  })

  return { result, counted, wasted: discarded === null ? null : countsOf(request, discarded) }
}

function loadingOf(target: FirestoreTarget): RunExplain {
  const loading = loadings.get(target) ?? { seq: 0, loading: newExplainLoading(), asked: new Set<string>() }

  loadings.set(target, loading)

  return loading
}

/** The position in which this request was sent (from 1). The rows of `Query explain` are in this order. */
function nextSeq(run: JsQueryRun): number {
  const loading = loadingOf(run.target)

  loading.seq += 1

  return loading.seq
}

/**
 * Asks for the edition of a database (once per run and database). The answer is not waited for; it applies to requests
 * sent after it arrives.
 */
function askEdition(run: JsQueryRun, database: FirestoreTarget) {
  const key = jsQueryTargetKey(database)
  const { asked } = loadingOf(run.target)

  if (asked.has(key)) {
    return
  }

  asked.add(key)
  jsQueryEditionOf(
    key,
    { projectId: database.projectId, databaseId: database.databaseId },
    accounts.get(run.id) ?? null,
  )
    .then((isEnterprise) => {
      if (isEnterprise !== null && key === jsQueryTargetKey(run.target)) {
        updateAny(run.target, run.id, () => ({ isEnterprise }))
      }
    })
    .catch((e) => console.log(e))
}

/** For tests: forgets the places that refused the explanation. */
export function resetJsQueryExplainForTest(): void {
  refusedLoads.clear()
}

/**
 * A later part of a large response. If the background has forgotten it (1 minute has passed, or the service worker
 * restarted), it is the same as a connection that broke while receiving: the SDK reads again.
 */
async function partOf(partsKey: string | undefined, index: number): Promise<string> {
  try {
    return (await requestGoogleApi('firestoreFetchPart', { partsKey: partsKey ?? '', index })).body
  } catch (e) {
    throw e instanceof GoogleApiError && e.code === GOOGLE_API_ERRORS.invalidRequest
      ? new GoogleApiError('NETWORK_ERROR')
      : e
  }
}

function deletesOf(target: FirestoreTarget): TransactionDeletes {
  const known = transactionDeletes.get(target) ?? new Map<string, number>()

  transactionDeletes.set(target, known)

  return known
}

function noteRetrying(run: JsQueryRun, retrying: string | null) {
  if (jsQueryRunOf(run.target)?.retrying !== retrying) {
    update(run.target, run.id, () => ({ retrying }))
  }
}

function end(target: FirestoreTarget, id: number, outcome: JsQueryOutcome) {
  accounts.delete(id)

  const ended = update(target, id, () =>
    outcome.ok
      ? { status: 'done', endedAt: Date.now(), value: outcome.value }
      : { status: 'error', endedAt: Date.now(), error: outcome.error },
  )

  if (ended) {
    trackEnded(target)
  }
}

/**
 * Reports the run that just ended. Called only when `update` moved it from running to an end state, so it happens once
 * per run.
 */
function trackEnded(target: FirestoreTarget) {
  const run = jsQueryRunOf(target)

  if (run !== null) {
    trackJsQueryRun(run, loadings.get(run.target)?.loading.stopped ?? null)
  }
}
