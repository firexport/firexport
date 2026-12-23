import { useSyncExternalStore } from 'react'

// State of the code that Gemini changed (2026-12-17, fixing from the code). Two things are held per database, in this
// tab's memory. Nothing is stored.
//
// - **A change that has not been run yet** (`JsCodeChange`): this is `2 lines changed · Undo` in the toolbar and the
//   line marks in the editor. It goes away on a run, on an undo, or when another question brings a new answer. Small
//   edits by hand do not clear it (undo goes back to the code from before Gemini changed it).
// - **The requests that made the code** (`asksOf`): found only while the text of the code is unchanged. Once edited by
//   hand, it is no longer the code of that request. A follow-up change is added to the earlier requests, and new code
//   starts over. They go into the question as `Earlier request` (lastRun.ts), so that the user does not have to repeat
//   what they already said.

export type JsCodeChange = {
  /** The code before the change. */
  before: string
  /** Number of changed lines (changes.ts). */
  count: number
  /** Whether so much changed that it counts as new code. Lines are not marked then. */
  isNew: boolean
  /**
   * Whether the answer was for selected lines or for fixing an error. Redrawing the marks compares with the same
   * yardstick.
   */
  isFix: boolean
}

/** How many earlier requests go into the question: the first one and the last ones. */
export const MAX_ASKS = 4
/**
 * How many versions of the code are remembered per database, so that the requests are still found after Undo or ⌘Z
 * returns to earlier code.
 */
const MAX_REMEMBERED = 20

const changes = new Map<string, JsCodeChange>()
const asked = new Map<string, { code: string; asks: readonly string[] }[]>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function readJsCodeChange(key: string): JsCodeChange | null {
  return changes.get(key) ?? null
}

export function useJsCodeChange(key: string): JsCodeChange | null {
  const read = () => readJsCodeChange(key)

  return useSyncExternalStore(subscribe, read, read)
}

export function setJsCodeChange(key: string, change: JsCodeChange | null): void {
  if (change === null) {
    if (changes.delete(key)) {
      notify()
    }

    return
  }

  changes.set(key, change)
  notify()
}

/** The requests that made this code, first one first. An empty array for unknown code. */
export function asksOf(key: string, code: string): readonly string[] {
  return asked.get(key)?.find((entry) => entry.code === code)?.asks ?? []
}

/**
 * Records the request that made `code`. `previous` holds the earlier requests it followed up on (an empty array for new
 * code).
 */
export function rememberAsk(key: string, code: string, ask: string, previous: readonly string[]): void {
  const all = [...previous, ask]
  const asks = all.length <= MAX_ASKS ? all : [all[0] ?? '', ...all.slice(1 - MAX_ASKS)]
  const entries = (asked.get(key) ?? []).filter((entry) => entry.code !== code)

  asked.set(key, [{ code, asks }, ...entries].slice(0, MAX_REMEMBERED))
}

/**
 * A free user changed the active project, which deleted the scripts (reset.ts). What is held here is that same code.
 */
export function resetJsCodeReview(): void {
  changes.clear()
  asked.clear()
  notify()
}
