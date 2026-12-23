// Where screens read the state of the news (2026-12-13, utils/news.ts), shared by the console tab and the popup. Each
// screen reads the value once, keeps it in the module, and follows it with `storage.onChanged` (the same way as the
// logo setting in app.content/ui/FirexportLogo.tsx: the marks appear in several places, so it is not read on every
// mount). **Before the first read it is the empty state**: `baseline` is `null`, so nothing is unseen (the quiet side
// while we do not know).
//
// Only this file pulls in React; the background calls only utils/news.ts.

import { useSyncExternalStore } from 'react'

import { EMPTY_NEWS_STATE, readNewsState, watchNewsState } from './news'
import type { NewsState } from './news'

let state: NewsState = EMPTY_NEWS_STATE
let isStarted = false
const listeners = new Set<() => void>()

function setState(next: NewsState) {
  state = next

  for (const listener of listeners) {
    listener()
  }
}

/**
 * Reads the stored value and follows changes to it. However many times it is called, it does so only once. Does not
 * throw.
 */
export function startNewsState(): void {
  if (isStarted) {
    return
  }

  isStarted = true

  let isChanged = false

  try {
    watchNewsState((next) => {
      isChanged = true
      setState(next)
    })
  } catch (e) {
    console.log(e)
  }

  readNewsState()
    .then((next) => {
      // INFO: If it changed while reading, that value is the newer one.
      if (!isChanged) {
        setState(next)
      }
    })
    .catch((e) => console.log(e))
}

/** The state known now. This is asked from outside React (the moment of deciding whether to show a toast). */
export function currentNewsState(): NewsState {
  startNewsState()

  return state
}

function subscribe(listener: () => void) {
  startNewsState()
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function snapshot() {
  return state
}

/** The state known now. Redraws when it changes. */
export function useNewsState(): NewsState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** @internal Lets tests reset the module's state. */
export function resetNewsStateForTest(): void {
  state = EMPTY_NEWS_STATE
  isStarted = false
  listeners.clear()
}
