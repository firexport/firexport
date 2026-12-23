import type { FirestoreTarget } from '../../../../utils/googleApi'
import { loadJsQueryCode } from './codeStore'
import { jsQueryTargetKey } from './route'

// The database that the Script screen draws, and the initial content of its editor (2026-12-16, stage 2). The gate
// (gate.tsx) writes it by following the URL, and the screen (JsQueryScreen.tsx) reads it.
//
// **The editor content is read in advance** (by design: load before the click). When the gate reads the stored content
// of the database while the user is on the data tab, the editor appears with that content the moment `Script` is
// clicked (no flash of an empty editor while waiting for storage). The only thing read is this device's
// `storage.local`.

export type JsQueryScreenTarget = { target: FirestoreTarget; key: string } | null

let current: JsQueryScreenTarget = null
const listeners = new Set<() => void>()
/**
 * Content read in advance for each database (null if there is none). While it is being read, the promise is in
 * `loading`.
 */
const preloaded = new Map<string, string | null>()
const loading = new Map<string, Promise<string | null>>()
/**
 * How many times the stored code was deleted (`resetJsQueryCodeState`). A screen that listens to it sets the editor
 * back to its initial content.
 */
let codeReset = 0
const codeResetListeners = new Set<() => void>()
/**
 * The collection in view at the moment `Script` was clicked. The two lines of an editor opened for the first time use
 * it (the query builder's scope does not remain in the Script URL).
 */
let enteredFrom: { key: string; collectionPath: string } | null = null

export function readJsQueryScreenTarget(): JsQueryScreenTarget {
  return current
}

export function subscribeJsQueryScreenTarget(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** The gate records the database of the current URL. Does nothing if it is the same. */
export function setJsQueryScreenTarget(target: FirestoreTarget | null): void {
  const key = target === null ? null : jsQueryTargetKey(target)

  if ((current?.key ?? null) === key) {
    return
  }

  current = target === null || key === null ? null : { target, key }

  for (const listener of listeners) {
    listener()
  }
}

/**
 * Reads the stored content of the database in advance. Does nothing more if it has been read or is being read. Does not
 * throw.
 */
export function preloadJsQueryCode(key: string): Promise<string | null> {
  if (preloaded.has(key)) {
    return Promise.resolve(preloaded.get(key) ?? null)
  }

  let promise = loading.get(key)

  if (promise === undefined) {
    const at = codeReset

    promise = loadJsQueryCode(key).then((code) => {
      // If the code was deleted while it was being read (the active project changed), the earlier code is not kept.
      if (at !== codeReset) {
        return null
      }

      preloaded.set(key, code)
      loading.delete(key)

      return code
    })
    loading.set(key, promise)
  }

  return promise
}

/** The content read in advance. undefined while unknown, null if nothing is stored. */
export function preloadedJsQueryCode(key: string): string | null | undefined {
  return preloaded.has(key) ? (preloaded.get(key) ?? null) : undefined
}

/**
 * Also records edited content from the screen in the preloaded value, so that it is still there after a visit to
 * another view.
 */
export function rememberJsQueryCode(key: string, code: string): void {
  preloaded.set(key, code)
}

/**
 * The active project changed and the stored code was deleted (utils/scriptStorage.ts). Discards what was read in
 * advance and notifies an open screen, which sets the editor back to its initial content (the two lines of an empty
 * database). What was edited on that screen is deleted code too.
 */
export function resetJsQueryCodeState(): void {
  codeReset += 1
  preloaded.clear()
  loading.clear()

  for (const listener of codeResetListeners) {
    listener()
  }
}

export function readJsQueryCodeReset(): number {
  return codeReset
}

export function subscribeJsQueryCodeReset(listener: () => void): () => void {
  codeResetListeners.add(listener)

  return () => {
    codeResetListeners.delete(listener)
  }
}

export function setJsQueryEnteredFrom(key: string, collectionPath: string): void {
  enteredFrom = { key, collectionPath }
}

/** The collection in view when the user entered the Script screen of this database. null if it was another database. */
export function jsQueryEnteredFrom(key: string): string | null {
  return enteredFrom?.key === key ? enteredFrom.collectionPath : null
}
