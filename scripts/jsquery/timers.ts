// The Worker's timers: counts live timers for the end of the run (`drain` in worker.ts). Between requests there is
// always a timer: the user's `sleep`, the SDK's retry waits and BulkWriter's rate limit, gax's 0 ms. If we looked only
// at requests in flight, a `main()` that was not awaited would be cut off in between, and a run that stopped midway
// through its writes would look complete.
//
// **worker.ts imports this first of all.** The SDK (backoff.js) holds on to the `setTimeout` it finds when it loads, so
// it must be replaced before that.
//
// What is returned is an object, as in Node, so `setTimeout(…).unref()` in a pasted script works as it is.
// `clearTimeout` accepts both this object and its number.

import { clearAlarm, setAlarm, startClock } from './clock'
import { isRehearsal, runState, scope } from './state'

/** The runner's own timers. They are not counted: the log batches and `drain` must not wait for themselves. */
export const rawSetTimeout: (run: () => void, ms?: number) => unknown = scope.setTimeout.bind(scope)
export const rawClearTimeout: (handle: unknown) => void = scope.clearTimeout.bind(scope)
export const rawSetInterval: (run: () => void, ms?: number) => unknown = scope.setInterval.bind(scope)
export const rawClearInterval: (handle: unknown) => void = scope.clearInterval.bind(scope)

if (isRehearsal) {
  startClock(scope as unknown as { Date: DateConstructor })
}

let sequence = 0
const live = new Map<number, Timeout>()

class Timeout {
  // INFO: Everything is private, so that the insides do not show up in logs or results.
  readonly #id = ++sequence
  readonly #run: () => void
  readonly #delay: number | undefined
  readonly #repeats: boolean
  #isRef = true
  #handle: unknown

  constructor(run: () => void, delay: number | undefined, repeats: boolean) {
    this.#run = run
    this.#delay = delay
    this.#repeats = repeats
    this.#start()
  }

  #start() {
    runState.activity += 1
    live.set(this.#id, this)
    this.#handle = isRehearsal
      ? setAlarm(() => this.#fire(), this.#delay)
      : this.#repeats
        ? rawSetInterval(() => this.#fire(), this.#delay)
        : rawSetTimeout(() => this.#fire(), this.#delay)
  }

  #fire() {
    // INFO: Repeating timers are not counted: otherwise code that has returned a value would be held up by a
    // setInterval it forgot. Work started inside one is counted on its own.
    if (!this.#repeats) {
      live.delete(this.#id)
      runState.activity += 1
    } else if (isRehearsal) {
      this.#handle = setAlarm(() => this.#fire(), this.#delay)
    }

    this.#run()
  }

  close(): this {
    live.delete(this.#id)

    if (isRehearsal) {
      clearAlarm(this.#handle as Parameters<typeof clearAlarm>[0])
    } else if (this.#repeats) {
      rawClearInterval(this.#handle)
    } else {
      rawClearTimeout(this.#handle)
    }

    return this
  }

  refresh(): this {
    this.close()
    this.#start()

    return this
  }

  ref(): this {
    this.#isRef = true

    return this
  }

  unref(): this {
    this.#isRef = false

    return this
  }

  hasRef(): boolean {
    return this.#isRef
  }

  /** Used by the counting side. As in Node, a timer with `unref` does not hold the run. */
  static count(repeats: boolean): number {
    let count = 0

    for (const timer of live.values()) {
      if (timer.#isRef && timer.#repeats === repeats) {
        count += 1
      }
    }

    return count
  }

  [Symbol.toPrimitive](): number {
    return this.#id
  }
}

function start(repeats: boolean) {
  return (run: unknown, delay?: number, ...args: unknown[]): Timeout => {
    // INFO: A browser turns anything that is not a function into text and runs it as code, so `setTimeout(work(), 100)`
    // silently does nothing. Node throws.
    if (typeof run !== 'function') {
      throw new TypeError('The "callback" argument must be of type function.')
    }

    return new Timeout(() => run(...args), delay, repeats)
  }
}

function clear(timer: unknown) {
  const found = timer instanceof Timeout ? timer : live.get(Number(timer))

  found?.close()
}

scope.setTimeout = start(false)
scope.setInterval = start(true)
scope.clearTimeout = clear
scope.clearInterval = clear

/** `setTimeout`s that have not fired yet (the SDK's too). */
export function liveTimeouts(): number {
  return Timeout.count(false)
}

/** `setInterval`s that have not been cleared. */
export function liveIntervals(): number {
  return Timeout.count(true)
}
