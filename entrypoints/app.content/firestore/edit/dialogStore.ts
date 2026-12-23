import { useSyncExternalStore } from 'react'

import type { CachedDocument } from '../store'

// The module store of the dialog that edits a whole document at once (2026-10-14). The icon (inside the host in the
// document header, PanelDocEdit.tsx) and the dialog (the host at the end of `<body>`, dialogHost.tsx) live in different
// React roots, and this module links the two. It has the same shape as the import dialog's store
// (import/dialogStore.ts).
//
// **One at a time.** While it is open no other request is accepted (the dialog makes the page inert, so the icon cannot
// be clicked again anyway). **It does not close while saving**: if the dialog disappeared while we are clicking through
// the console, there would be no place to say how far the writing got.

/**
 * The request that opens the dialog: **a value decided and frozen at the moment the icon was clicked**. The editor is
 * built from this document (the cache is not read again). Whether the document changed while the dialog was open is
 * checked on saving, by the `updateTime` in the cache (run.ts).
 */
export type DocEditRequest = {
  /** The document path below the database, such as `fx_edit_probe/p1`. */
  path: string
  /** `projects/{p}/databases/{db}`. */
  databasePrefix: string
  /** The cache key (`documentKeyOf`). */
  key: string
  /**
   * The cached document at the moment of the click. null if there is none: the screen was opened before the extension
   * could receive that document (a refresh brings it).
   */
  document: CachedDocument | null
}

export type DocEditDialogState = {
  request: DocEditRequest | null
  /** Whether we are clicking through the console. While true, the dialog does not close. */
  isRunning: boolean
  /** Goes up by one on every opening. It is the `key` of the body (reopening starts from scratch). */
  serial: number
}

let state: DocEditDialogState = { request: null, isRunning: false, serial: 0 }

/** The element that gets the focus back after closing: the icon that opened the dialog. */
let returnFocus: HTMLElement | null = null

const listeners = new Set<() => void>()

function setState(next: DocEditDialogState): void {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getDocEditDialogState(): DocEditDialogState {
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useDocEditDialog(): DocEditDialogState {
  return useSyncExternalStore(subscribe, getDocEditDialogState)
}

/** Shows the request. false if the dialog is already open. */
export function showDocEditRequest(request: DocEditRequest, opener: HTMLElement | null = null): boolean {
  if (state.request !== null) {
    return false
  }

  returnFocus = opener
  setState({ request, isRunning: false, serial: state.serial + 1 })

  return true
}

/** Closes the dialog. While we are clicking through the console it refuses and returns false. */
export function closeDocEditDialog(): boolean {
  if (state.isRunning) {
    return false
  }

  if (state.request !== null) {
    setState({ ...state, request: null })
  }

  return true
}

/**
 * Closes even while we are clicking through the console, only when the dialog can no longer be on the screen (the
 * extension was updated, or the page detached the host, dialogHost.tsx).
 */
export function dropDocEditDialog(): void {
  returnFocus = null
  setState({ ...state, request: null, isRunning: false })
}

export function setDocEditRunning(isRunning: boolean): void {
  if (state.request === null || state.isRunning === isRunning) {
    return
  }

  setState({ ...state, isRunning })
}

/**
 * Takes out the element that gets the focus back after closing (only once). null if it is already detached from the
 * document.
 */
export function takeDocEditReturnFocus(): HTMLElement | null {
  const element = returnFocus

  returnFocus = null

  return element?.isConnected ? element : null
}

/** @internal For tests only. */
export function resetDocEditDialog(): void {
  returnFocus = null
  setState({ request: null, isRunning: false, serial: 0 })
}
