import { useSyncExternalStore } from 'react'

// The module store of the "Edit user" dialog (2026-10-26; from 2026-10-24 to 10-26 it belonged to a dialog that edited
// only claims, auth/claims/dialogStore.ts). It connects "Edit user" in the row menu (menu.ts) and the dialog (the host
// at the end of `<body>`, dialogHost.tsx). It has the same shape as the store of the dialog that changes a document ID
// (firestore/rename/dialogStore.ts): **one at a time**, and **it does not close while reading or writing.** Like the
// store of the advanced "Add user" dialog (auth/addUser/dialogStore.ts), it holds the notice text (`done`) shown after
// it saved and closed by itself.

/**
 * The request that opens the dialog: **values fixed and frozen at the moment "Edit user" was pressed**. This is the
 * only place that is written to. The project comes from the console URL at that moment, and the UID from the UID cell
 * of that row. The dialog reads the values to edit **from the server** with this UID; it does not use the values the
 * card was showing (the record received over the bridge).
 */
export type EditUserRequest = {
  projectId: string
  uid: string
  /**
   * The text of the identifier cell of that row (email, phone number, anonymous …). Used only in the header until the
   * server has been read.
   */
  identifier: string
}

export type EditUserDialogState = {
  request: EditUserRequest | null
  /** Whether it is reading or writing. While true, the dialog does not close. */
  isRunning: boolean
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
  /**
   * The last one that saved and closed by itself: the notice text and the `serial` of that time. Null when there is
   * none.
   */
  done: { text: string; serial: number } | null
}

let state: EditUserDialogState = { request: null, isRunning: false, serial: 0, done: null }

/** The element that gets focus back after closing: the ⋮ of that row (the console's menu trigger). */
let returnFocus: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: EditUserDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getEditUserDialogState(): EditUserDialogState {
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useEditUserDialog(): EditUserDialogState {
  return useSyncExternalStore(subscribe, getEditUserDialogState)
}

/** Shows the request. false if the dialog is already open. */
export function showEditUserRequest(request: EditUserRequest, opener: HTMLElement | null = null): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = opener
  setState({ ...state, request, isRunning: false, serial: state.serial + 1 })

  return true
}

/** Closes the dialog. While reading or writing it refuses and returns false. */
export function closeEditUserDialog(): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null })
  }

  return true
}

/** Saved: closes the dialog and leaves the notice text. While writing, refuses and returns false. */
export function finishEditUserDialog(text: string): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null, done: { text, serial: state.serial } })
  }

  return true
}

/**
 * Closes even while writing, only when the dialog can no longer be on the screen (the extension was updated, or the
 * page detached the host, dialogHost.tsx).
 */
export function dropEditUserDialog(): void {
  returnFocus = null
  setState({ ...state, request: null, isRunning: false })
}

export function setEditUserRunning(isRunning: boolean): void {
  if (state.request === null || state.isRunning === isRunning) {
    return
  }

  setState({ ...state, isRunning })
}

/**
 * Takes out the element that gets the focus back after closing (only once). null if it is already detached from the
 * document.
 */
export function takeEditUserReturnFocus(): HTMLElement | null {
  const element = returnFocus

  returnFocus = null

  return element?.isConnected ? element : null
}

/** @internal For tests only. */
export function resetEditUserDialog(): void {
  returnFocus = null
  setState({ request: null, isRunning: false, serial: 0, done: null })
}
