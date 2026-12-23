// Error → the shape from which the screen picks its message (`JsQueryError` in protocol.ts).

import type { JsQueryError } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { errorText, isDomException, isErrorLike, messageOf, nameOf, STATUS_NAMES, textOf } from './logText'
import { UnavailableError } from './sdk'
import { editorFrames } from './stack'

/**
 * An error and its causes. When looking for the line and the index URL in an error that was wrapped and rethrown
 * (`new Error('…', { cause })`, `Promise.any`), we look from the outside in.
 */
function chainOf(error: unknown): object[] {
  const out: object[] = []
  const queue = [error]

  while (queue.length > 0 && out.length < 20) {
    const next = queue.shift()

    if (isErrorLike(next) && !out.includes(next)) {
      const { cause, errors } = next as { cause?: unknown; errors?: unknown }

      out.push(next)
      queue.push(cause, ...(Array.isArray(errors) ? errors.slice(0, 5) : []))
    }
  }

  return out
}

/**
 * The console URL that Google writes into an index error. It is also found in an error that was rethrown with only the
 * text copied (`new Error(e.message)`).
 */
function indexUrlIn(error: object): string | null {
  const message = messageOf(error)

  return codeOf(error) === 'FAILED_PRECONDITION' || /\brequires an? (?:\w+ )?index\b/.test(message)
    ? (/https:\/\/console\.firebase\.google\.com\/[^\s"'<>]+/.exec(message)?.[0] ?? null)
    : null
}

function codeOf(error: object): string | null {
  const { code } = error as { code?: unknown }

  if (typeof code === 'string') {
    return code
  }

  // INFO: A DOMException's `code` is a legacy DOM number, not a google.rpc.Code.
  return typeof code === 'number' && !isDomException(error) ? (STATUS_NAMES[code] ?? String(code)) : null
}

function first<T>(items: object[], pick: (item: object) => T | null): T | null {
  for (const item of items) {
    const found = pick(item)

    if (found !== null) {
      return found
    }
  }

  return null
}

function plainException(message: string): Extract<JsQueryError, { kind: 'exception' }> {
  return { kind: 'exception', name: 'Error', message, code: null, line: null, stack: '', indexUrl: null }
}

/**
 * The one line on screen omits `5 NOT_FOUND: `: the status is in `code`, and the log tab shows the message unchanged.
 */
function withoutStatus(message: string, error: object): string {
  const { code } = error as { code?: unknown }
  const prefix = typeof code === 'number' ? `${code} ${STATUS_NAMES[code]}: ` : ''

  return message.startsWith(prefix) ? message.slice(prefix.length) : message
}

const lineOf = (error: object) => editorFrames((error as { stack?: unknown }).stack)[0]?.line ?? null

export function classifyError(error: unknown): JsQueryError {
  try {
    return classify(error)
  } catch {
    // INFO: Even an error whose `message` is a getter that throws must end the run.
    return plainException(textOf(error))
  }
}

function classify(error: unknown): JsQueryError {
  if (error instanceof UnavailableError) {
    return { kind: 'unavailable', name: error.fxName, line: lineOf(error) }
  }

  if (isErrorLike(error)) {
    const chain = chainOf(error)

    return {
      kind: 'exception',
      name: nameOf(error),
      message: withoutStatus(messageOf(error), error),
      code: codeOf(error),
      line: first(chain, lineOf),
      stack: errorText(error, 'code:'),
      indexUrl: first(chain, indexUrlIn),
    }
  }

  // Something other than an error was thrown. Its content is the message (not `[object Object]`).
  const text = typeof error === 'string' ? error : textOf(error)

  if (typeof error !== 'object' || error === null) {
    return plainException(text)
  }

  return {
    ...plainException(typeof (error as { message?: unknown }).message === 'string' ? messageOf(error) : text),
    name: nameOf(error),
    code: codeOf(error),
    // Unlike the one line on screen, which has only the message, the log tab shows everything that was thrown.
    stack: text,
  }
}
