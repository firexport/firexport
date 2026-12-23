// The script Worker runtime, the entry point of the `jsquery/firestore.js` bundle (scripts/jsquery-build.mjs bundles it
// with `@google-cloud/firestore`). The sandbox creates a new blob Worker for every run, and that Worker loads this
// bundle with `importScripts` (workerSource.ts). The bundle exposes only `self.__fxJsQuery`: it makes the names in
// front of the user's code (`db`, `admin`, `FieldValue` …), and when the user's code ends, it converts the value and
// passes it to the sandbox.
//
// The end: as in Node, when there is no work left, that is, no request in flight and no live timer (`drain`). If the
// code is waiting but no work is left, the run ends as `unsettled` (`endIfUnsettled`); otherwise it would never end.
//
// The path: the SDK has `preferRest: true`, so it uses google-gax's REST fallback, which sends all HTTP through
// `auth.fetch(url, init)` (gax fallbackServiceStub.js). So the single `ProxyAuth` is both the auth object and the fetch
// path: it adds no headers and sends requests through sandbox → content script → background `firestoreFetch`. The token
// never comes to this Worker. An experiment on 2026-12-15 ran this structure on real data in firexport-test.
//
// Modules: timers (timers, first of all) · state (globals and run state) · sdk (the SDK and what is blocked) ·
// transport (requests) · env (names for the user) · logs (console) · encode (values) · errors (errors) · finish (the
// end).

import { liveIntervals, liveTimeouts, rawClearInterval, rawSetInterval, rawSetTimeout } from './timers'
import './anything'
import { isClockOver } from './clock'
import { encodeResult } from './encode'
import { makeEnv } from './env'
import { classifyError } from './errors'
import { finish } from './finish'
import { ExitSignal, FS } from './sdk'
import { isRehearsal, runState, scope } from './state'
import type { ReturnAt } from './state'
import { pendingRequests } from './transport'

// INFO: The SDK's errors append the stack of where the request was made with `Caused by:` (Firestore's wrapError). With
// the default limit (10 lines), only positions inside the SDK remain and the user's lines are cut off, so the editor
// line number cannot be found.
;(Error as unknown as { stackTraceLimit: number }).stackTraceLimit = 64

/**
 * How much longer to keep watching after all work has run out (in milliseconds). Chrome delivers `unhandledrejection`
 * in a separate task after the response is decoded, so ending right away would miss it.
 */
const QUIET_MS = 20
/**
 * While the code is waiting, we check at this interval and end the run after this many checks in a row with no work. It
 * counts checks rather than time, so a long synchronous loop does not trigger it.
 */
const UNSETTLED_CHECK_MS = isRehearsal ? 20 : 250
const UNSETTLED_CHECKS = 8

/**
 * If code that used `Promise.race` has returned a value, the run ends once only timers have been left for this long. In
 * a time limit (`Promise.race([read, timeout(30_000)])`) the losing timer is not work, but the counting side does not
 * know that, and waiting for all of it would delay the result by 30 seconds.
 */
const RACE_QUIET_MS = 1000
let hasRaced = false
const { race } = Promise

// The bundle does not use `Promise.race`; only the user's code calls it.
Promise.race = function (this: PromiseConstructor, ...args: [any]) {
  hasRaced = true

  return race.apply(this, args)
} as typeof race

const sleep = (ms: number) => new Promise<void>((wake) => rawSetTimeout(wake, ms))

/** `intervals`: whether `setInterval`s that were not cleared count as work too. */
function isIdle(intervals: boolean): boolean {
  return pendingRequests() === 0 && liveTimeouts() === 0 && !(intervals && liveIntervals() > 0)
}

/**
 * Waits for the remaining work to finish even after the function has ended, so a Node script that does not await
 * `main()` also runs to the end (Node lives until its event loop is empty). A `setInterval` that was not cleared does
 * not hold up code that used `return` (`isReturned`), or the result would never come out. The value of the last
 * expression is not the user saying it is over: that interval may still be writing.
 */
async function drain(hasValue: boolean, isReturned: boolean) {
  let seen = runState.activity
  let quiet = 0

  for (;;) {
    const isDone = isIdle(!isReturned)

    await sleep(QUIET_MS)

    const isQuiet = runState.activity === seen

    seen = runState.activity
    quiet = isQuiet && pendingRequests() === 0 ? quiet + QUIET_MS : 0

    if (
      (isDone && isQuiet && isIdle(!isReturned)) ||
      (hasValue && hasRaced && quiet >= RACE_QUIET_MS) ||
      isClockOver()
    ) {
      return
    }
  }
}

/**
 * Watches until `work` finishes, and if nothing is left that could finish it (about 2 seconds with neither requests nor
 * timers), ends the run as `unsettled`. The common reason is `await bulkWriter.set(…)` without a flush. Node ends
 * silently in this case.
 */
async function endIfUnsettled<T>(work: Promise<T>): Promise<T> {
  let checks = 0
  let seen = runState.activity
  const timer = rawSetInterval(() => {
    checks = isIdle(true) && runState.activity === seen ? checks + 1 : 0
    seen = runState.activity

    if (checks >= UNSETTLED_CHECKS || isClockOver()) {
      finish({ ok: false, error: { kind: 'unsettled' } })
    }
  }, UNSETTLED_CHECK_MS)

  try {
    return await work
  } finally {
    rawClearInterval(timer)
  }
}

/**
 * `close()` in the user's code would only close the Worker without reporting the end. We end the run as
 * `process.exit(0)` does.
 */
scope.close = () => {
  finish({ ok: true, value: { $fx: 'undefined' } })

  throw new ExitSignal()
}

const NO_RESULT = Symbol('no result')

/**
 * Whether this is the value of a series of writes (`await Promise.all(docs.map((d) => d.ref.update(…)))`), which has
 * nothing to look at.
 */
function isWritesOnly(value: unknown): boolean {
  return (
    value instanceof FS.WriteResult ||
    (Array.isArray(value) && value.length > 0 && value.every((item) => item === undefined || isWritesOnly(item)))
  )
}

scope.addEventListener('unhandledrejection', (event) => {
  event.preventDefault?.()

  if (!(event.reason instanceof ExitSignal)) {
    finish({ ok: false, error: classifyError(event.reason) })
  }
})

scope.addEventListener('error', (event) => {
  event.preventDefault?.()

  if (!(event.error instanceof ExitSignal)) {
    finish({ ok: false, error: classifyError(event.error ?? event.message) })
  }
})

scope.__fxJsQuery = {
  env: makeEnv,

  /**
   * The end of the user's code. If the code only declares `run` (`callsRun` in codeShape.ts), calls it and gives its
   * value.
   */
  tail(run: unknown, callsRun: boolean) {
    return callsRun && typeof run === 'function' ? run() : NO_RESULT
  },

  /** With `returnAt`, the value is that of the last expression, not of the user's `return`. */
  async main(body: () => Promise<unknown>, returnAt: ReturnAt | null) {
    runState.returnAt = returnAt

    try {
      const value = await endIfUnsettled(body())
      const hasValue = value !== NO_RESULT && value !== undefined && !(returnAt !== null && isWritesOnly(value))

      await drain(hasValue, hasValue && returnAt === null)
      finish({
        ok: true,
        value: hasValue && !isRehearsal ? await endIfUnsettled(encodeResult(value)) : { $fx: 'undefined' },
      })
    } catch (error) {
      if (!(error instanceof ExitSignal)) {
        finish({ ok: false, error: classifyError(error) })
      }
    }
  },
}
