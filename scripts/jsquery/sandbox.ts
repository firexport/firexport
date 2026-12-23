// The script of the sandbox page for scripts (2026-12-16, stage 1): `jsquery/sandbox.js`, loaded by
// `jsquery/jsquery.html`. It is listed in `sandbox.pages` in the manifest, so it runs in an opaque origin and has no
// extension APIs. The content script (app.content/firestore/jsQuery/sandboxHost.ts) opens it in a hidden iframe and
// passes one `MessageChannel` port; from then on they talk only through that port.
//
// What it does: for every run it creates a new blob Worker (workerSource.ts), passes the Worker's requests, logs and
// end to the port, and returns the responses to the Worker. "Stop" is `terminate()`. It does not change or filter
// requests: the filtering is done by the background (`firestoreFetch`), and the read-only mark is added by the content
// script.
//
// This page turns the bundle into a blob URL and gives it to the Worker. If the Worker loaded it directly from the
// extension's URL, it would be another origin's script to the opaque origin, and Chrome would hide errors raised inside
// the bundle: the rejection of a write that was not awaited would not be reported, and a stream error would be just
// "Script error.". The text cannot be read with fetch (`connect-src 'none'`), so the bundle is exposed as a function
// (jsquery-build.mjs) and we use the text of that function.
//
// The port is accepted only once. When it arrives, what follows `#` in the iframe's URL (a nonce made by the content
// script) must equal the one in the message: scripts of the console page can also postMessage to this window, but they
// cannot read the URL of an iframe inside a closed shadow root. Even if one got in first, its port would not reach
// Firestore (requests go to whoever holds the port, and the token is added by the background behind the content
// script's port).

import type {
  HostToSandbox,
  JsQueryError,
  JsQueryOutcome,
  JsQueryStart,
  SandboxToHost,
  WorkerToSandbox,
} from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { SANDBOX_CONNECT } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { REHEARSAL_MS, rehearsalsOf } from './rehearsal'
import type { Rehearsal } from './rehearsal'
import { runnableCode, syntaxErrorAt, syntaxErrorOf, syntaxProbeSource } from './syntax'
import { workerSource } from './workerSource'

/** Filled in by the build (`define` in jsquery-build.mjs): the names of the pipeline functions the bundle exposes. */
declare const __JSQUERY_PIPELINE_NAMES__: string[]

const BUNDLE_URL = blobUrl(`(${String((globalThis as any).__fxBundle)})()`)
;(globalThis as any).__fxBundle = undefined

let port: MessagePort | null = null
const workers = new Map<number, Worker>()
/** The Workers of runs that are rehearsing. The ones running for real are in `workers`. */
const rehearsing = new Map<number, Worker[]>()

function post(message: SandboxToHost) {
  port?.postMessage(message)
}

window.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown; nonce?: unknown } | null

  if (
    port !== null ||
    data?.type !== SANDBOX_CONNECT ||
    typeof data.nonce !== 'string' ||
    data.nonce.length < 16 ||
    data.nonce !== location.hash.slice(1) ||
    event.ports[0] === undefined
  ) {
    return
  }

  port = event.ports[0]
  port.onmessage = (message) => onHost(message.data as HostToSandbox)
  post({ type: 'ready' })
})

function onHost(message: HostToSandbox) {
  switch (message.type) {
    case 'start':
      try {
        start(message.run)
      } catch (error) {
        stop(message.run.runId)
        post({
          type: 'end',
          runId: message.run.runId,
          outcome: { ok: false, error: { kind: 'crashed', message: String(error) } },
        })
      }
      return

    case 'stop':
      stop(message.runId)
      return

    case 'ping':
      post({ type: 'pong' })
      return

    case 'response':
      workers.get(message.runId)?.postMessage({ type: 'response', callId: message.callId, response: message.response })
      return

    case 'responseError':
      workers
        .get(message.runId)
        ?.postMessage({ type: 'responseError', callId: message.callId, message: message.message })
      return
  }
}

function blobUrl(source: string): string {
  return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
}

function open(source: string): Worker {
  const url = blobUrl(source)
  const worker = new Worker(url)

  // INFO: Once the Worker is created, the blob URL is no longer needed. The address in stacks is held by the Worker's
  // `location`.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)

  return worker
}

function start(run: JsQueryStart) {
  const { runId } = run

  stop(runId)

  const syntaxError = syntaxErrorOf(run.plain)

  if (syntaxError !== null) {
    const probe = open(syntaxProbeSource(run.plain))

    workers.set(runId, probe)

    probe.onerror = (event) => {
      event.preventDefault()
      end(runId, probe, { ok: false, error: syntaxErrorAt(run.plain, syntaxError, event) })
    }
    return
  }

  if (run.rehearses) {
    void rehearse(run)
  } else {
    begin(run)
  }
}

function sourceOf(run: JsQueryStart, rehearsal?: Rehearsal): string {
  return workerSource({
    bundleUrl: BUNDLE_URL,
    start: { ...run, code: runnableCode(run) },
    pipelineNames: __JSQUERY_PIPELINE_NAMES__,
    rehearsal,
  })
}

/**
 * Runs the code without requests first (rehearsal.ts). If it opens another project, the run ends with that error; if
 * not, even when the rehearsal did not finish, the code runs for real.
 */
async function rehearse(run: JsQueryStart) {
  const { runId } = run
  const actors = rehearsalsOf(run).map((rehearsal) => open(sourceOf(run, rehearsal)))

  rehearsing.set(runId, actors)

  const refusal = (await Promise.all(actors.map(refusalOf))).find((error) => error !== null)

  // "Stop" was pressed in the meantime.
  if (rehearsing.get(runId) !== actors) {
    return
  }

  stop(runId)

  if (refusal === undefined) {
    begin(run)
  } else {
    post({ type: 'end', runId, outcome: { ok: false, error: refusal } })
  }
}

/**
 * The error from one rehearsal that should block the run. null if there is nothing to block or it did not finish in
 * time.
 */
function refusalOf(actor: Worker): Promise<JsQueryError | null> {
  return new Promise((resolve) => {
    actor.onmessage = (event) => {
      const message = event.data as WorkerToSandbox

      if (message.type === 'rehearsed') {
        actor.terminate()
        resolve(message.refusal)
      }
    }
    actor.onerror = (event) => {
      event.preventDefault()
      resolve(null)
    }
    setTimeout(() => resolve(null), REHEARSAL_MS)
  })
}

function begin(run: JsQueryStart) {
  const { runId } = run
  const worker = open(sourceOf(run))

  workers.set(runId, worker)

  worker.onmessage = (event) => {
    const message = event.data as WorkerToSandbox

    if (workers.get(runId) !== worker) {
      return
    }

    switch (message.type) {
      case 'request':
        post({ type: 'request', runId, callId: message.callId, request: message.request })
        return

      case 'cancel':
        post({ type: 'cancel', runId, callId: message.callId })
        return

      case 'logs':
        post({ type: 'logs', runId, logs: message.logs, dropped: message.dropped })
        return

      case 'end':
        end(runId, worker, message.outcome)
        return
    }
  }

  // INFO: Errors not caught during the run are sent first as `end` by the `error` listener inside the Worker
  // (worker.ts). What arrives here means the bundle failed to load.
  worker.onerror = (event) => {
    event.preventDefault()
    end(runId, worker, { ok: false, error: { kind: 'crashed', message: String(event.message ?? 'Worker error') } })
  }
}

/** If that Worker still belongs to that run, stops it and reports the end. */
function end(runId: number, worker: Worker, outcome: JsQueryOutcome) {
  if (workers.get(runId) === worker) {
    stop(runId)
    post({ type: 'end', runId, outcome })
  }
}

function stop(runId: number) {
  for (const worker of [workers.get(runId), ...(rehearsing.get(runId) ?? [])]) {
    worker?.terminate()
  }

  workers.delete(runId)
  rehearsing.delete(runId)
}
