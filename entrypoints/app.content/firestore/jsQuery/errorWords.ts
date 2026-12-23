import { GOOGLE_API_ERRORS } from '../../../../utils/googleApi'
import type { Messages } from '../../../../utils/i18n/messages/en'
import type { JsQueryError } from './protocol'

// Script error → wording a person can read (2026-12-17). The status line and the logs of the screen (JsQueryScreen.tsx)
// and the last run in the Gemini question (lastRun.ts) use the same words.

type JsQueryMessages = Messages['jsQuery']
type ExceptionError = Extract<JsQueryError, { kind: 'exception' }>

const CONSENT_CODES = new Set<string>([
  GOOGLE_API_ERRORS.consentRequired,
  GOOGLE_API_ERRORS.accountRequired,
  'UNAUTHENTICATED',
])
const PROJECT_CODES = new Set<string>([GOOGLE_API_ERRORS.projectLimit, GOOGLE_API_ERRORS.projectUnclaimed])
const UNREACHABLE_CODES = new Set<string>([GOOGLE_API_ERRORS.unreachable, 'NETWORK_ERROR'])

/** Whether it is because this is not the active project of the Free plan. */
export function isInactiveProject(code: string): boolean {
  return PROJECT_CODES.has(code)
}

/**
 * Whether the index is being built rather than missing. Only Google's text tells (the code is the same). If the error
 * was wrapped and rethrown, that text is in `Caused by:` of the stack.
 */
export function isIndexBuilding(error: ExceptionError): boolean {
  return /\bcurrently building\b/.test(`${error.message}\n${error.stack}`)
}

export function exceptionText(error: ExceptionError, t: JsQueryMessages): string {
  // When the SDK gives up retrying, the text of the network failure we gave it comes through as is (transport.ts).
  if (/\(NETWORK_ERROR\b/.test(error.message)) {
    return t.errors.unreachable
  }

  return error.message === '' ? error.name : `${error.name}: ${error.message}`
}

/** The wording for a code given by the background. null for a code without wording: the code is shown as is. */
export function googleErrorText(code: string, t: JsQueryMessages): string | null {
  if (CONSENT_CODES.has(code)) {
    return t.errors.permission
  }

  if (isInactiveProject(code)) {
    return t.errors.inactiveProject
  }

  return UNREACHABLE_CODES.has(code) ? t.errors.unreachable : null
}

/** The wording for why the runner died outside the user's code. null for unknown text. */
export function crashText(message: string, t: JsQueryMessages): string | null {
  // Once the extension is updated, the content script of a tab that was already open cannot talk to the background.
  // Reloading is the only way.
  if (/Extension context invalidated/i.test(message)) {
    return t.errors.outdated
  }

  // The background (service worker) stopped during the request.
  return message === '' || /message (?:channel|port) closed|Receiving end does not exist/i.test(message)
    ? t.errors.crashed
    : null
}
