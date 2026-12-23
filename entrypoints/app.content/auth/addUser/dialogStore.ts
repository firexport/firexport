import { useSyncExternalStore } from 'react'

// The module store of the advanced "Add user" dialog (2026-10-26). It connects the "Add user" split button
// (AddUserButton.tsx) and the dialog (the host at the end of `<body>`, dialogHost.tsx). It took the shape of the store
// of the custom claims dialog of 2026-10-24 to 10-26, which is now the store of the "Edit user" dialog
// (auth/editUser/dialogStore.ts): **one at a time**, and **it does not close while sending.** One thing was added: the
// notice text after it created a user and closed by itself (`done`, the same meaning as in import/dialogStore.ts of the
// import dialog), because once the dialog is gone there is no sign of what happened.

/**
 * The request that opens the dialog: **the project frozen from the console URL at the moment "Advanced" was pressed**
 * (auth/usersProject.ts). It is the only place that is written to.
 */
export type AddUserRequest = { projectId: string }

export type AddUserDialogState = {
  request: AddUserRequest | null
  /** Whether it is sending. While true, the dialog does not close. */
  isRunning: boolean
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
  /**
   * The last one that created a user and closed by itself: the notice text and the `serial` of that time. Null when
   * there is none.
   */
  done: { text: string; serial: number } | null
}

let state: AddUserDialogState = { request: null, isRunning: false, serial: 0, done: null }

/** The element that gets focus back after closing: the left half of the split button. */
let returnFocus: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: AddUserDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getAddUserDialogState(): AddUserDialogState {
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useAddUserDialog(): AddUserDialogState {
  return useSyncExternalStore(subscribe, getAddUserDialogState)
}

/** Shows the request. false if the dialog is already open. */
export function showAddUserRequest(request: AddUserRequest, opener: HTMLElement | null = null): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = opener
  setState({ ...state, request, isRunning: false, serial: state.serial + 1 })

  return true
}

/** Closes the dialog. While sending, refuses and returns false. */
export function closeAddUserDialog(): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null })
  }

  return true
}

/** A user was created: closes the dialog and leaves the notice text. While sending, refuses and returns false. */
export function finishAddUserDialog(text: string): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null, done: { text, serial: state.serial } })
  }

  return true
}

/**
 * Closes even while sending, only when the dialog can no longer be on screen (the extension was updated, or the page
 * detached the host; see dialogHost.tsx).
 */
export function dropAddUserDialog(): void {
  returnFocus = null
  setState({ ...state, request: null, isRunning: false })
}

export function setAddUserRunning(isRunning: boolean): void {
  if (state.request === null || state.isRunning === isRunning) {
    return
  }

  setState({ ...state, isRunning })
}

/**
 * Takes out the element that gets the focus back after closing (only once). null if it is already detached from the
 * document.
 */
export function takeAddUserReturnFocus(): HTMLElement | null {
  const element = returnFocus

  returnFocus = null

  return element?.isConnected ? element : null
}

/** @internal For tests only. */
export function resetAddUserDialog(): void {
  returnFocus = null
  setState({ request: null, isRunning: false, serial: 0, done: null })
}
