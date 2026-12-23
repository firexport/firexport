import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  FEATURE_KEYS,
  FEATURE_SWITCHES_KEY,
  followOffFeatures,
  readOffFeatures,
  setFeatureOn,
  turnOnAllFeatures,
} from '../utils/featureSwitches'
import type { OffFeatures } from '../utils/featureSwitches'
import {
  isFeatureOn,
  resetFeatureSwitchesForTest,
  startFeatureSwitches,
  subscribeFeatureSwitches,
} from '../utils/featureSwitchStore'

// **This is a regression test.** Storing the switch of each feature (2026-12-20, utils/featureSwitches.ts,
// featureSwitchStore.ts): a setting that turns every single feature off and on. It pins that only what is off is
// written (with nothing off there is no key, so features added later arrive turned on); that unknown values and read
// failures mean on; that write failures throw; that names this build does not know are kept when writing; that Console
// usage is the hide setting that existed before; and that before the first read everything is on, with a notification
// on changes.
//
// The popup's switches are covered by popup.features.test.tsx, and removal from the console by
// featureSwitches.console.test.tsx.

const all = () => fakeBrowser.storage.local.get(null)

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  resetFeatureSwitchesForTest()
})

describe('storage', () => {
  it('the names are a contract: the key and the twenty-six names', () => {
    expect(FEATURE_SWITCHES_KEY).toBe('featureSwitches')
    expect(FEATURE_KEYS).toMatchInlineSnapshot(`
      [
        "firestore/query/export",
        "firestore/query/explain-gemini",
        "firestore/query/result-chart",
        "firestore/query/query-explain",
        "firestore/query/quick-query",
        "firestore/query/editor-builder",
        "firestore/view-switch/script",
        "firestore/collection/query-in-words",
        "firestore/collection/list-fields",
        "firestore/collection/go-to",
        "firestore/collection/quick-query",
        "firestore/collection/collection-rename",
        "firestore/collection/import",
        "firestore/tabs/read-meter",
        "firestore/document/copy",
        "firestore/document/doc-rename",
        "firestore/document/edit",
        "firestore/document/history",
        "firestore/rules-indexes/export",
        "auth/user/user-details",
        "auth/user/edit-user",
        "auth/users/auth-columns",
        "auth/users/auth-expand",
        "auth/users/export",
        "auth/users/add-user-advanced",
        "auth/users/add-user-bulk",
      ]
    `)
  })

  it('writes only what is off, and removes the key when everything is on', async () => {
    expect((await readOffFeatures()).size).toBe(0)

    await setFeatureOn('firestore/document/edit', false)
    await setFeatureOn('auth/users/export', false)
    expect(await all()).toEqual({ featureSwitches: { off: ['firestore/document/edit', 'auth/users/export'] } })
    expect([...(await readOffFeatures())]).toEqual(['firestore/document/edit', 'auth/users/export'])

    // Turning it off twice counts once.
    await setFeatureOn('auth/users/export', false)
    expect(await all()).toEqual({ featureSwitches: { off: ['firestore/document/edit', 'auth/users/export'] } })

    await setFeatureOn('firestore/document/edit', true)
    await setFeatureOn('auth/users/export', true)
    expect(await all()).toEqual({})
  })

  it('turning off several in a row does not overwrite one another', async () => {
    await Promise.all(FEATURE_KEYS.map((key) => setFeatureOn(key, false)))

    expect((await readOffFeatures()).size).toBe(FEATURE_KEYS.length)
  })

  it('Console usage is the hide setting that existed before: hidden from anywhere it is off, and turning it on brings the tab back', async () => {
    await setFeatureOn('firestore/tabs/read-meter', false)
    expect(await all()).toEqual({ readMeterTabHidden: true })
    expect([...(await readOffFeatures())]).toEqual(['firestore/tabs/read-meter'])

    await setFeatureOn('firestore/tabs/read-meter', true)
    expect(await all()).toEqual({})
  })

  it('an unknown shape means on, and unknown names are dropped when reading and kept when writing', async () => {
    for (const broken of [null, 'x', 3, [], { off: 'firestore/document/edit' }, { off: [1, null] }]) {
      await fakeBrowser.storage.local.set({ featureSwitches: broken })
      expect((await readOffFeatures()).size).toBe(0)
    }

    await fakeBrowser.storage.local.set({ featureSwitches: { off: ['firestore/later/one'] } })
    expect((await readOffFeatures()).size).toBe(0)

    await setFeatureOn('firestore/document/edit', false)
    await setFeatureOn('firestore/document/edit', true)
    expect(await all()).toEqual({ featureSwitches: { off: ['firestore/later/one'] } })
  })

  it('when reading fails everything is on, and when writing fails it throws', async () => {
    await setFeatureOn('firestore/document/edit', false)

    const get = vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValue(new Error('read'))
    expect((await readOffFeatures()).size).toBe(0)
    get.mockRestore()

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('write'))
    await expect(setFeatureOn('firestore/document/copy', false)).rejects.toThrow('write')
  })

  it('turning all on removes both keys, unknown names included', async () => {
    await fakeBrowser.storage.local.set({ featureSwitches: { off: ['firestore/later/one'] }, exportOptions: {} })
    await setFeatureOn('firestore/query/export', false)
    await setFeatureOn('firestore/tabs/read-meter', false)

    await turnOnAllFeatures()

    expect(await all()).toEqual({ exportOptions: {} })
  })
})

describe('following', () => {
  it('gives the first value and again when either key changes, and nothing after it stops listening', async () => {
    await setFeatureOn('firestore/query/export', false)

    const seen: string[][] = []
    await followOffFeatures((off: OffFeatures) => {
      seen.push([...off])
    })

    await setFeatureOn('firestore/tabs/read-meter', false)
    await turnOnAllFeatures()

    expect(seen[0]).toEqual(['firestore/query/export'])
    expect(seen).toContainEqual(['firestore/query/export', 'firestore/tabs/read-meter'])
    expect(seen.at(-1)).toEqual([])
  })

  it('is on before the first read, and calls the listeners after the read and after a change', async () => {
    await setFeatureOn('firestore/query/export', false)

    const listener = vi.fn()
    const stop = subscribeFeatureSwitches(listener)

    expect(isFeatureOn('firestore/query/export')).toBe(true)

    await startFeatureSwitches()
    expect(isFeatureOn('firestore/query/export')).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)

    await setFeatureOn('firestore/query/export', true)
    expect(isFeatureOn('firestore/query/export')).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)

    stop()
    await setFeatureOn('firestore/query/export', false)
    expect(isFeatureOn('firestore/query/export')).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
