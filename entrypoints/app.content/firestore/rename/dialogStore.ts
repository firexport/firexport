import { useSyncExternalStore } from 'react'

// The module store of the dialog that changes a document ID (2026-10-23). It links the menu item (inside the console's
// list menu, menu.ts) and the dialog (the host at the end of `<body>`, dialogHost.tsx). It has the same shape as the
// edit dialog's store (edit/dialogStore.ts): **one at a time**, and **it does not close while reading or writing.**
//
// **Since 2026-11-09 changing a collection ID uses the same store, host and shell** (collectionMenu.ts,
// CollectionRenameDialog.tsx); its request has `kind: 'collection'`. The two are never open together (so that while one
// is writing the other does not move the same data).

/**
 * The request that opens the dialog: **a value decided and frozen at the moment the menu item was clicked**. It is the
 * only place that is written (the document of the row that opened the menu).
 */
export type DocRenameRequest = {
  /** The document path below the database, such as `fx_basic/b1`. */
  path: string
  /** The collection path of that document (`fx_basic`). */
  collectionPath: string
  /** The current ID (`b1`): exactly the text of the console's list label. */
  documentId: string
  /** `projects/{p}/databases/{db}`. */
  databasePrefix: string
  kind?: 'document'
}

/**
 * The request that opens changing a collection ID: a value decided and frozen at the moment the menu item was clicked
 * (collectionMenu.ts).
 */
export type CollectionRenameRequest = {
  kind: 'collection'
  /** The collection path below the database, such as `fx_parent/pa/fx_group`. */
  path: string
  /** The current ID of that collection (`fx_group`): exactly the text of the console's list label or of the URL. */
  collectionId: string
  /** `projects/{p}/databases/{db}`. */
  databasePrefix: string
}

export type RenameRequest = DocRenameRequest | CollectionRenameRequest

export type DocRenameDialogState = {
  request: RenameRequest | null
  /** Whether it is reading or writing. While true, the dialog does not close. */
  isRunning: boolean
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
}

let state: DocRenameDialogState = { request: null, isRunning: false, serial: 0 }

/** The element that gets the focus back after closing: the console's ⋮ that opened the menu. */
let returnFocus: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: DocRenameDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getDocRenameDialogState(): DocRenameDialogState {
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useDocRenameDialog(): DocRenameDialogState {
  return useSyncExternalStore(subscribe, getDocRenameDialogState)
}

/** Shows the request. false if the dialog is already open. */
export function showDocRenameRequest(request: RenameRequest, opener: HTMLElement | null = null): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = opener
  setState({ request, isRunning: false, serial: state.serial + 1 })

  return true
}

/** Closes the dialog. While reading or writing it refuses and returns false. */
export function closeDocRenameDialog(): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null })
  }

  return true
}

/**
 * Closes even while writing, only when the dialog can no longer be on the screen (the extension was updated, or the
 * page detached the host, dialogHost.tsx).
 */
export function dropDocRenameDialog(): void {
  returnFocus = null
  setState({ ...state, request: null, isRunning: false })
}

export function setDocRenameRunning(isRunning: boolean): void {
  if (state.request === null || state.isRunning === isRunning) {
    return
  }

  setState({ ...state, isRunning })
}

/**
 * Takes out the element that gets the focus back after closing (only once). null if it is already detached from the
 * document.
 */
export function takeDocRenameReturnFocus(): HTMLElement | null {
  const element = returnFocus

  returnFocus = null

  return element?.isConnected ? element : null
}

/** @internal For tests only. */
export function resetDocRenameDialog(): void {
  returnFocus = null
  setState({ request: null, isRunning: false, serial: 0 })
}
