import { useSyncExternalStore } from 'react'

// The module store of the document history dialog (2026-10-23). It links the clock icon in the document header
// (PanelDocHistory.tsx) and the dialog (the host at the end of `<body>`, dialogHost.tsx). It has the same shape as the
// store for changing a document ID (rename/dialogStore.ts): **one at a time**, and **it does not close while reading or
// writing.** It holds one thing more, the request for the pricing dialog: when a connected free user clicks 'See
// plans', the dialog closes and the same host opens the pricing dialog (the same kind of flag as `upgradePending` of
// quick queries). Once activated, the host opens the dialog again with the same request (`upgradeRequest`).

/**
 * The request that opens the dialog: **a value frozen from the console URL at the moment the icon was clicked**. It is
 * the only place that is read and written.
 */
export type DocHistoryRequest = {
  /** The document path below the database, such as `fx_basic/b1`. */
  path: string
  /** `projects/{p}/databases/{db}`. */
  databasePrefix: string
}

export type DocHistoryDialogState = {
  request: DocHistoryRequest | null
  /** Whether it is reading or writing. While true, the dialog does not close. */
  isRunning: boolean
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
  /**
   * The pricing dialog was requested and has not been opened yet. The host opens it and clears this
   * (`takeDocHistoryUpgrade`).
   */
  upgradePending: boolean
  /** The request from which the pricing dialog was opened. Once activated, the dialog opens again with it. */
  upgradeRequest: DocHistoryRequest | null
}

let state: DocHistoryDialogState = {
  request: null,
  isRunning: false,
  serial: 0,
  upgradePending: false,
  upgradeRequest: null,
}

/** The element that gets the focus back after closing: the clock icon that opened the dialog. */
let returnFocus: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: DocHistoryDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getDocHistoryDialogState(): DocHistoryDialogState {
  return state
}

export function subscribeDocHistoryDialog(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useDocHistoryDialog(): DocHistoryDialogState {
  return useSyncExternalStore(subscribeDocHistoryDialog, getDocHistoryDialogState)
}

/** Shows the request. false if the dialog is already open. */
export function showDocHistoryRequest(request: DocHistoryRequest, opener: HTMLElement | null = null): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = opener
  setState({ ...state, request, isRunning: false, serial: state.serial + 1 })

  return true
}

/** Closes the dialog. While reading or writing it refuses and returns false. */
export function closeDocHistoryDialog(): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null })
  }

  return true
}

/**
 * Closes the dialog and requests the pricing dialog: 'See plans' on the locked screen. false while reading or writing.
 */
export function requestDocHistoryUpgrade(): boolean {
  if (state.isRunning || state.request === null) {
    return false
  }

  setState({ ...state, request: null, upgradePending: true, upgradeRequest: state.request })

  return true
}

/** The request was received: clears the flag. true if there was a request. */
export function takeDocHistoryUpgrade(): boolean {
  if (!state.upgradePending) {
    return false
  }

  setState({ ...state, upgradePending: false })

  return true
}

/** Takes out the request from which the pricing dialog was opened (only once). */
export function takeDocHistoryUpgradeRequest(): DocHistoryRequest | null {
  const request = state.upgradeRequest

  if (request !== null) {
    setState({ ...state, upgradeRequest: null })
  }

  return request
}

/**
 * Closes even while writing, only when the dialog can no longer be on the screen (the extension was updated, or the
 * page detached the host, dialogHost.tsx).
 */
export function dropDocHistoryDialog(): void {
  returnFocus = null
  setState({ ...state, request: null, isRunning: false })
}

export function setDocHistoryRunning(isRunning: boolean): void {
  if (state.request === null || state.isRunning === isRunning) {
    return
  }

  setState({ ...state, isRunning })
}

/**
 * Takes out the element that gets the focus back after closing (only once). null if it is already detached from the
 * document.
 */
export function takeDocHistoryReturnFocus(): HTMLElement | null {
  const element = returnFocus

  returnFocus = null

  return element?.isConnected ? element : null
}

/** @internal For tests only. */
export function resetDocHistoryDialog(): void {
  returnFocus = null
  setState({ request: null, isRunning: false, serial: 0, upgradePending: false, upgradeRequest: null })
}
