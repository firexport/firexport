import { subscribeScriptReset } from '../../../../utils/scriptStorage'
import { resetSchemaScans } from '../schema/scan'
import { resetSchemaMemory } from '../schema/store'
import { resetJsQueryCodeMemory } from './codeStore'
import { resetJsCodeReview } from './review'
import { resetJsQueryCodeState } from './screenState'

// What this tab does when a free user changed the active project and the last code and structure of scripts were
// deleted (2026-12-16, utils/scriptStorage.ts). It hears the notification the background writes while deleting, and
// drops what is in memory: collected code edits, collected structure, a scan in progress, preloaded code. An open
// Script screen is rebuilt and its editor returns to the initial contents. The code edits are dropped first, so that
// the last write when the screen unmounts does not write the old code again.

let isStarted = false

/** Once when the content script starts. Calling it twice counts as once. Does not throw. */
export function startScriptReset(): void {
  if (isStarted) {
    return
  }

  isStarted = true

  try {
    subscribeScriptReset(resetScriptMemory)
  } catch (e) {
    console.log(e)
  }
}

/** Heard the notification of the deletion. Does not throw. */
export function resetScriptMemory(): void {
  try {
    void resetJsQueryCodeMemory()
    void resetSchemaMemory()
    resetSchemaScans()
    resetJsCodeReview()
    resetJsQueryCodeState()
  } catch (e) {
    console.log(e)
  }
}
