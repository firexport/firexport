// V8 stack → editor positions. The runner wraps the user's code in a function and runs it in a blob Worker, so a raw
// stack mixes in positions of the blob URL and the SDK bundle. We keep only the lines the user wrote.

import { runState, scope } from './state'

export type Frame = {
  /** The text before the position (`at main (` …) and after it (`)`). */
  before: string
  after: string
  line: number
  column: number
}

const FRAME = /^\s*at /
/**
 * The position of a nameless function. What comes in front is the class of the object it was called on
 * (`at Qn.<anonymous> (`), and for the SDK's it is a name shortened by the bundle.
 */
const UNNAMED = /^(at (?:async )?)\S+\.<anonymous> \($/
/**
 * The bundle's function that calls `run()` on the code's behalf at the end (worker.ts). Everything outside it is
 * wrapping.
 */
const TAIL = /^\s*at (?:[\w$]+\.)*tail\b/

/** The columns of that line are shifted by the inserted text (codeShape.ts). */
const RETURN_LENGTH = 'return ('.length

/**
 * The positions of the user's code in the stack, innermost first. What follows `Caused by:` in an SDK error (where the
 * request was made) is read on as well.
 */
export function editorFrames(stack: unknown): Frame[] {
  if (typeof stack !== 'string') {
    return []
  }

  const blob = scope.location.href
  const out: Frame[] = []
  let isOutside = false

  for (const row of stack.split('\n')) {
    if (!FRAME.test(row)) {
      isOutside = false
      continue
    }

    const at = row.indexOf(blob)
    const match = at === -1 ? null : /^:(\d+):(\d+)/.exec(row.slice(at + blob.length))

    if (match === null) {
      isOutside ||= TAIL.test(row)
      continue
    }

    const line = Number(match[1]) - runState.lineOffset

    // Once the first wrapping lines appear, everything outside them is the runner (the `})()` after the user's code has
    // a line number too).
    isOutside ||= line < 1

    if (!isOutside) {
      const before = row.slice(0, at).trim()
      const isUnnamed = UNNAMED.test(before)
      const column = Number(match[2])
      const { returnAt } = runState
      const isShifted = returnAt !== null && line === returnAt[0] && column > returnAt[1]

      out.push({
        before: isUnnamed ? before.replace(UNNAMED, '$1').trim() : before,
        after: isUnnamed ? '' : row.slice(at + blob.length + match[0].length).trim(),
        line,
        column: isShifted ? column - RETURN_LENGTH : column,
      })
    }
  }

  return out
}

/** The number of positions shown, the same as Node's default. */
const SHOWN_FRAMES = 10

/**
 * The text of the positions. `prefix` goes in front of each position: `code:` for the run's error, which the screen
 * reads as editor lines (`stack` in protocol.ts), and nothing for logs.
 */
export function framesText(frames: Frame[], prefix = ''): string {
  return frames
    .slice(0, SHOWN_FRAMES)
    .map(({ before, after, line, column }) => `\n    ${before} ${prefix}${line}:${column}${after}`.replace('( ', '('))
    .join('')
}

/**
 * Removes the runner's positions from a stack the user printed as text (`console.error(e.stack)`). Text without a stack
 * stays as it is.
 */
export function cleanStackText(text: string): string {
  // The bundle's address is set by the first line of workerSource.ts.
  const urls = [scope.location.href, scope.__fxBundleUrl]

  if (!urls.some((url) => typeof url === 'string' && text.includes(`${url}:`))) {
    return text
  }

  // INFO: `Caused by: Error` in an SDK error is just a line that appends where the request was made, not a cause.
  return text
    .split(/((?:(?:^|\n)[ \t]*at [^\n]*(?:\nCaused by: Error(?=\n))?)+)/)
    .map((part, index) => (index % 2 === 1 ? framesText(editorFrames(part)) : part))
    .join('')
}
