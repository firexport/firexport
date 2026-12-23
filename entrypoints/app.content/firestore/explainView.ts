import { useSyncExternalStore } from 'react'

import {
  DEFAULT_QUERY_EXPLAIN_VIEW,
  readQueryExplainView,
  setQueryExplainView,
  watchQueryExplainView,
} from '../../../utils/queryExplainView'
import type { QueryExplainView } from '../../../utils/queryExplainView'

// The query explain view this tab holds (2026-10-23, utils/queryExplainView.ts). The gate (syncQueryExplain in
// checkAndRender.tsx) uses this value to attach and remove the summary card and to hide the original text, and the
// picker (ExplainViewSelect.tsx) draws and changes it.
//
// It is read once and listened to after that, so a choice made in another tab is followed without a reload. **Listening
// starts first**: a value that changes before the first read finishes is the newer one, so a first read that ends late
// does not overwrite it (same as hiding the read meter tab in checkAndRender.tsx). Before the read it is the default
// (the original text).

let current: QueryExplainView = DEFAULT_QUERY_EXPLAIN_VIEW
let started: Promise<void> | null = null
const listeners = new Set<() => void>()

/**
 * Starts the first read and the listening. Only once: however many times it is called, it is the same promise. Does not
 * throw (if the read fails, it is the default).
 */
export function startExplainView(): Promise<void> {
  if (started) {
    return started
  }

  let hasChanged = false

  watchQueryExplainView((view) => {
    hasChanged = true
    setCurrent(view)
  })

  started = readQueryExplainView().then((view) => {
    if (!hasChanged) {
      setCurrent(view)
    }
  })

  return started
}

export function currentExplainView(): QueryExplainView {
  return current
}

/** The shape that React's `useSyncExternalStore` takes as is. */
export function subscribeExplainView(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useExplainView(): QueryExplainView {
  return useSyncExternalStore(subscribeExplainView, currentExplainView, currentExplainView)
}

/**
 * Chooses a view. Changes this tab's screen **first** (so that the user who pressed it does not wait) and then writes
 * to the device. If the write fails, goes back to the previous value: it must not look changed now when a different
 * screen will appear the next time the console is opened.
 */
export async function chooseExplainView(view: QueryExplainView): Promise<void> {
  const previous = current

  setCurrent(view)

  try {
    await setQueryExplainView(view)
  } catch (e) {
    console.log(e)
    setCurrent(previous)
  }
}

function setCurrent(view: QueryExplainView): void {
  if (view === current) {
    return
  }

  current = view

  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      // Even if one subscriber throws, the rest must still be called (same as documentList.ts).
      console.log(e)
    }
  }
}
