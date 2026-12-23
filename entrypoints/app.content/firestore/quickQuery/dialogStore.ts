import { useSyncExternalStore } from 'react'

import type { QuickQuery } from '../../../../utils/quickQuery'
import type { CurrentFilter } from './currentFilter'
import type { QuickSurface } from './support'
import type { QuickQueryPlace } from './useQuickQueries'

// The module store of the quick query form (create and edit) (2026-10-23). It connects the openers (the row inside the
// panel's filter card, the box in the query builder and editor) with the dialog (the host at the end of `<body>`,
// dialogHost.tsx). It has the same shape as the store of changing a document ID (rename/dialogStore.ts): **one at a
// time.**
//
// The same host also shows the pricing dialog (`upgradePending`): when a user who has used up the free number presses
// `+`, it opens instead of the form. The Panel view has no other surface that could show the pricing dialog. It is not
// a number but a flag that is lowered on receipt: it opens exactly once, even if the request comes while the host is
// first being made, or if the host is made again. The pricing dialog is a manual popover, so it neither takes nor
// returns focus. When it closes, focus is returned to the `+` that opened it (`takeQuickQueryUpgradeOpener`).

/**
 * The host of the form and the pricing dialog (dialogHost.tsx). The box and the panel's row read it too: while the
 * pricing dialog is up, presses and Escape belong to that dialog.
 */
export const QUICK_QUERY_HOST_NAME = 'firexport-firestore-quick-query-dialog'

/**
 * `surfaces` is the 'Works in' line: the places that exist in that database (Panel view and query builder from the
 * query builder's box, only that editor from the editor's box, since the Panel view of Enterprise has no filter card).
 * When missing (panel), it is Panel view and query builder: only Standard has the filter card (`DEFAULT_SURFACES` in
 * QuickQueryDialog.tsx).
 */
export type QuickQueryDialogRequest =
  | {
      mode: 'create'
      place: QuickQueryPlace
      fieldHints: string[]
      surfaces?: QuickSurface[]
      /**
       * "Save current filter": opens the form filled with the conditions, sort and limit applied in that place right
       * now (currentFilter.ts). Without it the form is empty.
       */
      draft?: CurrentFilter
    }
  | { mode: 'edit'; query: QuickQuery; fieldHints: string[]; surfaces?: QuickSurface[] }

export type QuickQueryDialogState = {
  request: QuickQueryDialogRequest | null
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
  /**
   * The pricing dialog was requested and is not open yet. The host opens it and lowers this (`takeQuickQueryUpgrade`).
   */
  upgradePending: boolean
  /**
   * The last time the pricing dialog was requested because the free number was used up: the button that requested it
   * (`+`, or the button that opened the form if it came from the form) and a number that goes up each time. The row or
   * box of that button says that the free number is used up and where the quick queries of other places are
   * (QuickQueryBar, QuickQueryButton; a request from `+` and a request from the recount on saving take the same path).
   * The button is held weakly: a button detached because its card closed (and the console elements above it) is not
   * kept alive until the next request. Activating a license raises the number without a button
   * (`clearQuickQueryFreeFull`).
   */
  freeFull: { opener: WeakRef<HTMLElement> | null; serial: number }
  /**
   * The form has moved next to Gemini (2026-12-11, `leaveModal` in QuickQueryDialog.tsx): it is no longer modal, so the
   * console can be pressed. The query builder box that opened the form sees this and closes (QuickQueryButton.tsx; that
   * box is in the top layer too and could cover the Gemini panel). It is lowered when the form closes.
   */
  besideGemini: boolean
}

const INITIAL_STATE: QuickQueryDialogState = {
  request: null,
  serial: 0,
  upgradePending: false,
  freeFull: { opener: null, serial: 0 },
  besideGemini: false,
}

let state: QuickQueryDialogState = INITIAL_STATE

/**
 * The elements to return focus to after closing: the button that opened it, and if that is gone, the one that takes it
 * instead (for a pencil, the `+` of that row). Deleting removes the row that opened the form, but which React root
 * renders first is not defined, so `isConnected` at the time of closing cannot tell them apart. That is why deleting
 * forgets the opener (`forgetQuickQueryOpener`).
 */
let returnFocus: { opener: HTMLElement | null; fallback: HTMLElement | null } = { opener: null, fallback: null }

/**
 * The element to return focus to after the pricing dialog closes: the `+` that opened it (or the button that opened the
 * form if it came from the form). If the focus on the close button fell to `<body>`, the next Escape in the panel card
 * would go to the cdk overlay and kill the filter icon (`closeFilterCard` in panelFilter.ts).
 */
let upgradeOpener: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: QuickQueryDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getQuickQueryDialogState(): QuickQueryDialogState {
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useQuickQueryDialog(): QuickQueryDialogState {
  return useSyncExternalStore(subscribe, getQuickQueryDialogState)
}

/** Shows the form. False if it is already open. */
export function showQuickQueryRequest(
  request: QuickQueryDialogRequest,
  opener: HTMLElement | null = null,
  fallback: HTMLElement | null = null,
): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = { opener, fallback }
  setState({ ...state, request, serial: state.serial + 1 })

  return true
}

/** Requests the pricing dialog. `opener` gets the focus after it closes. */
export function showQuickQueryUpgrade(opener: HTMLElement | null = null): void {
  upgradeOpener = opener
  setState({
    ...state,
    upgradePending: true,
    freeFull: { opener: opener === null ? null : new WeakRef(opener), serial: state.freeFull.serial + 1 },
  })
}

/**
 * Takes back the message that the free number is used up: a license was activated in this host's pricing dialog
 * (`onActivated` in QuickQueryDialog.tsx). The box asks for the free number again.
 */
export function clearQuickQueryFreeFull(): void {
  setState({ ...state, freeFull: { opener: null, serial: state.freeFull.serial + 1 } })
}

/** Whether this is the button that requested the pricing dialog because the free number was used up (`freeFull`). */
export function isFreeFullOpener(freeFull: QuickQueryDialogState['freeFull'], button: HTMLElement | null): boolean {
  return button !== null && freeFull.opener?.deref() === button
}

/**
 * The pricing dialog closed: takes out the element to return focus to (once only). Null if it is detached from the
 * document.
 */
export function takeQuickQueryUpgradeOpener(): HTMLElement | null {
  const opener = upgradeOpener
  upgradeOpener = null

  return opener?.isConnected === true ? opener : null
}

/**
 * Whether this host's pricing or license dialog is up. That dialog is a popover and does not take the focus, so Escape
 * comes from the `+` that opened it. The box and the panel's row use this, not the event path, to tell whether a key or
 * press belongs to the dialog (before, it closed the box or card under the dialog; 2026-10-27 QA and review).
 */
export function isQuickQueryUpgradeOpen(): boolean {
  return (
    (document.querySelector(QUICK_QUERY_HOST_NAME)?.shadowRoot?.querySelector('.overlay.active, .dimmed.active') ??
      null) !== null
  )
}

/** The request was received: clears the flag. true if there was a request. */
export function takeQuickQueryUpgrade(): boolean {
  if (!state.upgradePending) {
    return false
  }

  setState({ ...state, upgradePending: false })

  return true
}

/** Closes the form. */
export function closeQuickQueryDialog(): void {
  if (state.request !== null) {
    setState({ ...state, request: null, besideGemini: false })
  }
}

/** The form has moved next to Gemini (`besideGemini`). Does nothing if no form is open. */
export function markQuickQueryBesideGemini(): void {
  if (state.request !== null && !state.besideGemini) {
    setState({ ...state, besideGemini: true })
  }
}

/**
 * The element to return focus to after closing, without taking it out (it is also passed to the pricing dialog when
 * that opens instead of the form).
 */
export function peekQuickQueryReturnFocus(): HTMLElement | null {
  const { opener, fallback } = returnFocus

  return [opener, fallback].find((element) => element?.isConnected === true) ?? null
}

/**
 * Takes out the element to return focus to after closing (once only): the button that opened the form, or the one that
 * takes it instead. Null if both are detached from the document, which means the card closed.
 */
export function takeQuickQueryReturnFocus(): HTMLElement | null {
  const target = peekQuickQueryReturnFocus()
  returnFocus = { opener: null, fallback: null }

  return target
}

/**
 * Forgets the button that opened the form: that quick query was deleted. On closing, focus goes to the one that takes
 * it instead.
 */
export function forgetQuickQueryOpener(): void {
  returnFocus = { ...returnFocus, opener: null }
}

/** For when the host was detached: takes the form down without returning focus. */
export function dropQuickQueryDialog(): void {
  returnFocus = { opener: null, fallback: null }

  if (state.request !== null) {
    setState({ ...state, request: null, besideGemini: false })
  }
}

/** @internal For tests only. */
export function resetQuickQueryDialogStore(): void {
  returnFocus = { opener: null, fallback: null }
  upgradeOpener = null
  state = INITIAL_STATE
}
