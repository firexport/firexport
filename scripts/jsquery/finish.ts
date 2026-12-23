// Sends the end of a run exactly once.

import type { JsQueryError, JsQueryOutcome } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { flushLogs } from './logs'
import { isRehearsal, runState, scope } from './state'

/**
 * `refusal` means the run stopped because the code named another project (refuse.ts). A rehearsal reports only that:
 * any other ending may be caused by the empty answers, so only a real run can tell.
 */
export function finish(outcome: JsQueryOutcome, refusal: JsQueryError | null = null) {
  if (runState.finished) {
    return
  }

  flushLogs()
  runState.finished = true

  if (isRehearsal) {
    scope.postMessage({ type: 'rehearsed', refusal })
    return
  }

  try {
    scope.postMessage({ type: 'end', outcome })
  } catch (error) {
    // INFO: If a value cannot be cloned (too large, or of a kind we do not know), the end is never sent and the run
    // goes on forever. End it, even without the value.
    scope.postMessage({ type: 'end', outcome: { ok: false, error: { kind: 'crashed', message: String(error) } } })
  }
}
