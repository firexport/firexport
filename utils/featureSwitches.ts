// Turning features on and off (2026-12-20). Whether each button added to the console is on is kept in this device's
// `storage.local`. It is changed with the switches in the buttons view of the toolbar popup (popup/FeaturesView.tsx)
// and saved the moment a switch is clicked (there is no Save). Open console tabs listen to it, so they remove and
// restore the buttons without a reload.
//
// - **Only what is off is written** (`{ off: [name, …] }`). With nothing off there is no key, so new installs and
//   features added later arrive turned on.
// - **A name is a place in the popup's list**: `screen/place/button` (the three ids of popup/consoleFeatures.tsx). One
//   row of the list is one switch: quick queries have separate ones for the query builder and editor and for the
//   collection's filter card.
// - **The `Console usage` tab is the hide setting that existed before** (`readMeterTabHidden` in utils/readMeter.ts,
//   used by the tab's ⋮ and by the meter page). It is not written here a second time; that value is read and written as
//   it is. Wherever it is hidden, the switch turns off, and turning the switch on brings the tab back.
// - It is not included in cloud save (like the Gemini and cut value settings, it belongs to this device). When a free
//   user changes the active project, everything turns on again, along with the other popup settings
//   (background/google/projectSwitch.ts).
//
// **The key name (`featureSwitches`), `off` and the names below are a contract from the moment they ship**: changing
// one turns features back on that were turned off. Even if a feature moves in the list, its name stays. Read failures
// and unknown values mean on, and write failures throw (for the same reason as displayOptions.ts). Names this build
// does not know are kept when writing.

import { readReadMeterTabHidden, setReadMeterTabHidden, watchReadMeterTabHidden } from './readMeter'

export const FEATURE_SWITCHES_KEY = 'featureSwitches'

/**
 * Everything that can be turned off and on, in the order of the popup's list. `test/popup.features.test.tsx` pins that
 * it matches the list.
 */
export const FEATURE_KEYS = [
  'firestore/query/export',
  'firestore/query/explain-gemini',
  'firestore/query/result-chart',
  'firestore/query/query-explain',
  'firestore/query/quick-query',
  'firestore/query/editor-builder',
  'firestore/view-switch/script',
  'firestore/collection/query-in-words',
  'firestore/collection/list-fields',
  'firestore/collection/go-to',
  'firestore/collection/quick-query',
  'firestore/collection/collection-rename',
  'firestore/collection/import',
  'firestore/tabs/read-meter',
  'firestore/document/copy',
  'firestore/document/doc-rename',
  'firestore/document/edit',
  'firestore/document/history',
  'firestore/rules-indexes/export',
  'auth/user/user-details',
  'auth/user/edit-user',
  'auth/users/auth-columns',
  'auth/users/auth-expand',
  'auth/users/export',
  'auth/users/add-user-advanced',
  'auth/users/add-user-bulk',
] as const

export type FeatureKey = (typeof FEATURE_KEYS)[number]

/** What is off. Anything not in here is on. */
export type OffFeatures = ReadonlySet<FeatureKey>

export const NO_OFF_FEATURES: OffFeatures = new Set()

/** The one whose switch is the hide setting that existed before (see the header comment). */
const READ_METER: FeatureKey = 'firestore/tabs/read-meter'

/**
 * The names turned off in the stored value, including unknown ones as they are (the basis for writing). An empty array
 * for an unknown shape.
 */
function storedOff(stored: unknown): string[] {
  const off = typeof stored === 'object' && stored !== null ? (stored as { off?: unknown }).off : undefined

  return Array.isArray(off) ? off.filter((key): key is string => typeof key === 'string') : []
}

function toOffFeatures(stored: unknown, isReadMeterTabHidden: boolean): OffFeatures {
  const off = new Set(storedOff(stored))

  return new Set(FEATURE_KEYS.filter((key) => (key === READ_METER ? isReadMeterTabHidden : off.has(key))))
}

/** What is off. If reading fails, everything is on: a failed read does not remove buttons from the console. */
export async function readOffFeatures(): Promise<OffFeatures> {
  const [stored, isHidden] = await Promise.all([readStored().catch(logged), readReadMeterTabHidden()])

  return toOffFeatures(stored, isHidden)
}

/** Turns one on or off. **Throws on failure.** */
export async function setFeatureOn(key: FeatureKey, isOn: boolean): Promise<void> {
  if (key === READ_METER) {
    await setReadMeterTabHidden(!isOn)
    return
  }

  await withWriteLock(async () => {
    const off = new Set(storedOff(await readStored()))

    if (isOn) {
      off.delete(key)
    } else {
      off.add(key)
    }

    if (off.size === 0) {
      await browser.storage.local.remove(FEATURE_SWITCHES_KEY)
    } else {
      await browser.storage.local.set({ [FEATURE_SWITCHES_KEY]: { off: [...off] } })
    }
  })
}

/** Turns everything on, including names this build does not know. **Throws on failure.** */
export async function turnOnAllFeatures(): Promise<void> {
  await withWriteLock(() => browser.storage.local.remove(FEATURE_SWITCHES_KEY))
  await setReadMeterTabHidden(false)
}

/**
 * Reads and reports the current value, then reports again on every change (popup → open console tabs, the tab's ⋮ →
 * popup). It resolves after reporting the first value; the popup waits for it before drawing. It does not throw. In an
 * environment without `storage.onChanged` (such as the onboarding demo, removed on 2026-11-23) it reports only the
 * first value.
 */
export async function followOffFeatures(listener: (off: OffFeatures) => void): Promise<void> {
  // If a value changed while reading, the changed one is the new value. Of the two values, only the one that changed
  // wins over the first read.
  let changed: { stored: unknown } | null = null
  let changedHidden: boolean | null = null
  let stored: unknown
  let isHidden = false

  const emit = () => {
    listener(toOffFeatures(changed === null ? stored : changed.stored, changedHidden ?? isHidden))
  }

  try {
    browser.storage?.onChanged?.addListener((changes, areaName) => {
      const change = areaName === 'local' ? changes[FEATURE_SWITCHES_KEY] : undefined

      if (change !== undefined) {
        changed = { stored: change.newValue }
        emit()
      }
    })
    watchReadMeterTabHidden((next) => {
      changedHidden = next
      emit()
    })
  } catch (e) {
    console.log(e)
  }

  ;[stored, isHidden] = await Promise.all([readStored().catch(logged), readReadMeterTabHidden()])
  emit()
}

async function readStored(): Promise<unknown> {
  return (await browser.storage.local.get(FEATURE_SWITCHES_KEY))?.[FEATURE_SWITCHES_KEY]
}

function logged(e: unknown): undefined {
  console.log(e)

  return undefined
}

/**
 * Runs one read-modify-write inside a lock shared between screens: if two popups (one per window) overlap, what one of
 * them turned off would be lost. Without Web Locks (tests) it just runs.
 */
async function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks

  return locks ? locks.request('firexport:featureSwitches', task) : task()
}
