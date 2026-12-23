// The user code's `console`: draws values as text (logText.ts) and sends them to the sandbox in batches.

import type { JsQueryLog, JsQueryLogLevel } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { MAX_LOG_LINES } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { formatArgs, tableText, textOf } from './logText'
import { editorFrames, framesText } from './stack'
import { isRehearsal, runState, scope } from './state'
import { rawClearTimeout, rawSetTimeout } from './timers'

/** The interval between batches, and the number of lines in one batch. */
const FLUSH_MS = 100
const BATCH = 50
/**
 * The number of lines that are sent right away, without waiting for the interval. What is used comes back at one per
 * `FLUSH_MS`.
 */
const BURST = 300

const started = performance.now()
let logBuffer: JsQueryLog[] = []
let logCount = 0
let dropped = 0
let flushTimer: unknown = null
let credit = BURST
let creditAt = started

/**
 * One log line. **It is sent right away whenever possible**: a timer sends the batches, and if long synchronous code
 * right after the log (a `while` that never ends) blocks the timer, those lines are never sent. They are the very logs
 * needed to find where it got stuck. Lines are batched only when they pour in, so that the screen is not redrawn for
 * every line.
 */
function writeLog(level: JsQueryLogLevel, text: string) {
  if (runState.finished || isRehearsal) {
    return
  }

  if (logCount >= MAX_LOG_LINES) {
    dropped += 1
    flushTimer ??= rawSetTimeout(flushLogs, FLUSH_MS)
    return
  }

  const now = performance.now()

  credit = Math.min(BURST, credit + (now - creditAt) / FLUSH_MS)
  creditAt = now
  logCount += 1
  logBuffer.push({ level, at: Math.round(now - started), text })

  if (credit >= 1) {
    credit -= 1
    flushLogs()
  } else if (logBuffer.length >= BATCH) {
    flushLogs()
  } else {
    flushTimer ??= rawSetTimeout(flushLogs, FLUSH_MS)
  }
}

export function flushLogs() {
  if (flushTimer !== null) {
    rawClearTimeout(flushTimer)
    flushTimer = null
  }

  if (logBuffer.length === 0 && dropped === 0) {
    return
  }

  scope.postMessage({ type: 'logs', logs: logBuffer, dropped })
  logBuffer = []
  dropped = 0
}

/**
 * Provides every `console` name of Node and the browser: a script must not stop because of one log line. Those with
 * nothing to draw on screen do nothing.
 */
export function makeConsole() {
  const counters = new Map<string, number>()
  const timers = new Map<string, number>()
  let depth = 0

  const write = (level: JsQueryLogLevel, text: () => string) => {
    if (logCount >= MAX_LOG_LINES) {
      writeLog(level, '')
      return
    }

    let shown: string

    try {
      shown = text()
    } catch {
      shown = '[…]'
    }

    // Lines inside a group are indented by two spaces, as in Node.
    const indent = '  '.repeat(depth)

    writeLog(level, depth === 0 ? shown : indent + shown.replace(/\n/g, `\n${indent}`))
  }
  const print =
    (level: JsQueryLogLevel) =>
    (...args: unknown[]) =>
      write(level, () => formatArgs(args))
  const log = print('log')
  const group = (...args: unknown[]) => {
    if (args.length > 0) {
      log(...args)
    }

    depth += 1
  }
  const elapsed = (label: string, args: unknown[]) => {
    const start = timers.get(label)

    if (start !== undefined) {
      const took = `${label}: ${(performance.now() - start).toFixed(1)}ms`

      write('log', () => [took, ...(args.length === 0 ? [] : [formatArgs(args)])].join(' '))
    }
  }
  const nothing = () => {}

  return {
    log,
    info: print('info'),
    warn: print('warn'),
    error: print('error'),
    debug: print('debug'),
    dirxml: log,
    dir: (value: unknown, options?: unknown) => write('log', () => textOf(value, { ...Object(options) })),
    table: (value: unknown, columns?: unknown) => write('log', () => tableText(value, columns) ?? formatArgs([value])),
    trace: (...args: unknown[]) => {
      const frames = framesText(editorFrames(new Error().stack))

      write('log', () => `Trace${args.length === 0 ? '' : `: ${formatArgs(args)}`}${frames}`)
    },
    assert: (condition?: unknown, ...args: unknown[]) => {
      if (!condition) {
        write('error', () => `Assertion failed${args.length === 0 ? '' : `: ${formatArgs(args)}`}`)
      }
    },
    count: (name: unknown = 'default') => {
      const label = String(name)
      const count = (counters.get(label) ?? 0) + 1

      counters.set(label, count)
      write('log', () => `${label}: ${count}`)
    },
    countReset: (name: unknown = 'default') => {
      counters.delete(String(name))
    },
    time: (name: unknown = 'default') => {
      timers.set(String(name), performance.now())
    },
    timeLog: (name: unknown = 'default', ...args: unknown[]) => elapsed(String(name), args),
    timeEnd: (name: unknown = 'default') => {
      elapsed(String(name), [])
      timers.delete(String(name))
    },
    group,
    groupCollapsed: group,
    groupEnd: () => {
      depth = Math.max(0, depth - 1)
    },
    clear: nothing,
    timeStamp: nothing,
    profile: nothing,
    profileEnd: nothing,
  }
}
