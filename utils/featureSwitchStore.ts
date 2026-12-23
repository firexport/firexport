// Where screens read the state of the switchable features (2026-12-20, utils/featureSwitches.ts), shared by the console
// tab and the popup. Each screen reads the value once, keeps it in the module, and follows it with `storage.onChanged`
// (the same way as utils/newsStore.ts). **Before the first read everything is on**: buttons are not removed while the
// state is unknown. The console tab starts reading as soon as it starts (app.content/index.ts), and the popup draws
// after reading (popup/main.tsx).
//
// Only this file pulls in React; the background calls only utils/featureSwitches.ts.

import { useSyncExternalStore } from 'react'

import { NO_OFF_FEATURES, followOffFeatures } from './featureSwitches'
import type { FeatureKey, OffFeatures } from './featureSwitches'

let off: OffFeatures = NO_OFF_FEATURES
let started: Promise<void> | null = null
const listeners = new Set<() => void>()

/**
 * Reads the stored value and follows its changes. It does so once, however often it is called. It resolves once the
 * first value is known. It does not throw.
 */
export function startFeatureSwitches(): Promise<void> {
  started ??= followOffFeatures((next) => {
    if (isSame(off, next)) {
      return
    }

    off = next

    for (const listener of [...listeners]) {
      listener()
    }
  }).catch((e) => console.log(e))

  return started
}

/**
 * Whether it is on. This is asked from outside React (a gate's loop, the moment an item is inserted into a console
 * menu).
 */
export function isFeatureOn(key: FeatureKey): boolean {
  startFeatureSwitches()

  return !off.has(key)
}

/**
 * Calls the listener when a switch changes, so the console's gates adjust right away. Calling the returned function
 * stops listening.
 */
export function subscribeFeatureSwitches(listener: () => void): () => void {
  startFeatureSwitches()
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function snapshot(): OffFeatures {
  return off
}

/** What is off now. Redraws when it changes. */
export function useOffFeatures(): OffFeatures {
  return useSyncExternalStore(subscribeFeatureSwitches, snapshot, snapshot)
}

/** Whether that feature is on. Redraws when it changes. */
export function useFeatureOn(key: FeatureKey): boolean {
  return !useOffFeatures().has(key)
}

function isSame(a: OffFeatures, b: OffFeatures): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

/** @internal Lets tests reset the module's state. */
export function resetFeatureSwitchesForTest(): void {
  off = NO_OFF_FEATURES
  started = null
  listeners.clear()
}
