import { useSyncExternalStore } from 'react'

import type { ImportDestination } from '../firestore/import/plan'

// The module store of the import dialog (2026-10-12). What opens the dialog (the icon on collections in Panel view,
// firestore/import/PanelImport.tsx, and "Several at once" of the "Add user" split button in Authentication > Users,
// auth/addUser/AddUserButton.tsx) and the dialog live in different React roots and in different closed shadow roots;
// this module links the two. They are in the same isolated world (content script), so the page cannot touch it.
// Creating the host is the job of dialogHost.tsx (this module knows nothing of the DOM; it is separate so that
// RunSection and ImportDialog can read it without a cycle).
//
// **One at a time.** While it is open no other request is accepted (the dialog makes the page inert, so neither can be
// clicked again anyway). **It does not close while writing**: `closeImportDialog` refuses Esc, the close button and a
// click on the backdrop. The user has to click stop first (RunSection).
//
// **When everything is written without a failure, the dialog closes by itself** (2026-10-20). RunSection closes it with
// `finishImportDialog` and leaves the notice text (`done`), and the dialog's host (ImportDialog) shows that text above
// the console for a moment, so that the outcome is visible after closing too.

/**
 * The request that opens the dialog. The destination is **a value decided and frozen at the moment the icon was
 * clicked** (2026-10-12). The dialog sends only to this destination: it does not read it again from the bridge cache or
 * from text in the console's DOM.
 *
 * - `firestore`: project, database and collection (`destinationOfConsoleUrl` in firestore/import/target.ts). It cannot
 *   be edited in the dialog (2026-10-23; before that the collection could be picked again).
 * - `auth`: the project (the single user list of Authentication; 'Several at once' of the 'Add user' split button,
 *   `usersPageProject` in auth/usersProject.ts).
 */
export type ImportDialogRequest =
  | { kind: 'firestore'; destination: ImportDestination }
  | { kind: 'auth'; projectId: string }

export type ImportDialogState = {
  /** The open request; null while closed. */
  request: ImportDialogRequest | null
  /** Whether it is sending (RunSection reports it). While true, the dialog does not close. */
  isRunning: boolean
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
  /**
   * The last import that **wrote everything and closed by itself**: its kind, the notice text, and the `serial` at that
   * time. null if there is none. It stays on the next opening (ImportDialog takes the notice down on its own timer).
   * The onboarding demo, removed on 2026-11-23, used it to know why the dialog closed (success).
   */
  done: { kind: ImportDialogRequest['kind']; text: string; serial: number } | null
}

let state: ImportDialogState = { request: null, isRunning: false, serial: 0, done: null }

/**
 * The element that gets the focus back after closing: the icon that opened the dialog. It is in another shadow root, so
 * the element itself is held.
 */
let returnFocus: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: ImportDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getImportDialogState(): ImportDialogState {
  return state
}

export function subscribeImportDialog(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** The hook that reads the state of the dialog, shared by the icon, the dialog and the run section. */
export function useImportDialog(): ImportDialogState {
  return useSyncExternalStore(subscribeImportDialog, getImportDialogState)
}

/**
 * Shows the request. false if the dialog is already open. Creating the host is up to the caller (`openImportDialog` in
 * dialogHost.tsx), and that is what the icon calls. `opener` is the element that gets the focus back after closing.
 */
export function showImportRequest(request: ImportDialogRequest, opener: HTMLElement | null = null): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = opener
  setState({ ...state, request, isRunning: false, serial: state.serial + 1 })

  return true
}

/** Closes the dialog. While writing it refuses and returns false. */
export function closeImportDialog(): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null })
  }

  return true
}

/**
 * Everything is written: closes and leaves the notice text (`text`). While writing (RunSection has not turned off
 * 'sending' yet) it refuses and returns false. If the dialog is closed it does nothing.
 */
export function finishImportDialog(text: string): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null, done: { kind: state.request.kind, text, serial: state.serial } })
  }

  return true
}

/**
 * Closes even while writing, only when the dialog can no longer be on the screen (the extension was updated and
 * `ctx.isInvalid`, or the page detached the host, dialogHost.tsx). The React root is unmounted at that point too, and
 * RunSection stops sending (it aborts on unmount).
 */
export function dropImportDialog(): void {
  returnFocus = null
  setState({ ...state, request: null, isRunning: false })
}

/**
 * RunSection reports when it starts and stops sending. If the dialog is closed it does nothing (a report that came
 * late, after closing).
 */
export function setImportDialogRunning(isRunning: boolean): void {
  if (state.request === null || state.isRunning === isRunning) {
    return
  }

  setState({ ...state, isRunning })
}

/**
 * Takes out the element that gets the focus back after closing (only once). null if it is already detached from the
 * document.
 */
export function takeReturnFocus(): HTMLElement | null {
  const element = returnFocus

  returnFocus = null

  return element?.isConnected ? element : null
}
