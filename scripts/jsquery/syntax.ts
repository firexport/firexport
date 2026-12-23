// Syntax errors in the user's code: the message and the editor position. sandbox.ts looks at this before starting a
// run: it parses only the user's code as a function body, and does not run it if that fails. Parsing the whole blob
// text (workerSource.ts) would give messages about characters of our wrapper (`Unexpected token ')'`), and code that
// closes the wrapper early (`}); …`) would simply run.
//
// V8 does not write the line on the error object; it is only in the event of an uncaught error. So the line comes from
// a Worker loaded with the same code (`syntaxProbeSource`).

import type { JsQueryError } from '../../entrypoints/app.content/firestore/jsQuery/protocol'

const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown

/**
 * Parses only the user's code as the body of an async function (without running it). null if it is valid, otherwise
 * V8's message.
 */
export function syntaxErrorOf(code: string): string | null {
  try {
    new AsyncFunction(code)

    return null
  } catch (error) {
    return error instanceof SyntaxError ? error.message : null
  }
}

/**
 * The code to run. If the text with `return (` inserted does not parse (the syntax tree joined lines differently from
 * V8), it is the one without the insertion.
 */
export function runnableCode({ code, plain }: { code: string; plain: string }): string {
  return syntaxErrorOf(code) === null ? code : plain
}

/**
 * The `throw` on the first line comes first, so not a single line runs even if the code parses. The user's code starts
 * at the second line.
 */
export function syntaxProbeSource(code: string): string {
  return `throw 0;async function code() {\n${code}\n}`
}

/**
 * `at` is the uncaught error of that text. If it is outside the user's code (the text ended midway), points to the last
 * line that has text; the column is unknown.
 */
export function syntaxErrorAt(
  code: string,
  message: string,
  at: { message: string; lineno: number; colno: number },
): JsQueryError {
  const found = /SyntaxError: (.*)/s.exec(at.message)?.[1] ?? message
  const lines = code.split('\n')
  const line = at.lineno - 1

  if (line >= 1 && line <= lines.length) {
    return { kind: 'syntax', message: `SyntaxError: ${found}`, line, column: at.colno > 0 ? at.colno : null }
  }

  const last = lines.findLastIndex((text) => text.trim() !== '')

  return { kind: 'syntax', message: `SyntaxError: ${found}`, line: last === -1 ? null : last + 1, column: null }
}
