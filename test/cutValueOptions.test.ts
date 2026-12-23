import { describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  CUT_ORIGINALS,
  CUT_VALUE_OPTIONS_KEY,
  DEFAULT_CUT_VALUE_OPTIONS,
  isSameCutValueOptions,
  readCutValueOptions,
  toCutOriginals,
  toCutValueOptions,
  watchCutValueOptions,
  writeCutValueOptions,
} from '../utils/cutValueOptions'

// The contract of the cut values setting (2026-12-14: whether to load the originals of the cut values in a query editor
// result, utils/cutValueOptions.ts). The key name, field name and values are a contract once shipped. The popup's
// section and Save are in test/popup.render.test.tsx, and what the console's dialog writes and the export follows is in
// test/useApp.pipelineRows.test.ts.

describe('storage contract', () => {
  it('the key is cutValueOptions and the default is to ask every time: there are three values and the first is the default', () => {
    expect(CUT_VALUE_OPTIONS_KEY).toBe('cutValueOptions')
    expect(DEFAULT_CUT_VALUE_OPTIONS).toEqual({ originals: 'ask' })
    expect(CUT_ORIGINALS).toEqual(['ask', 'always', 'never'])
  })

  it('reads an unknown value as the default, so it never errs toward reading without asking', () => {
    expect(toCutValueOptions(undefined)).toEqual(DEFAULT_CUT_VALUE_OPTIONS)
    expect(toCutValueOptions([])).toEqual(DEFAULT_CUT_VALUE_OPTIONS)
    expect(toCutValueOptions({ originals: true })).toEqual(DEFAULT_CUT_VALUE_OPTIONS)
    expect(toCutValueOptions({ originals: 'ALWAYS' })).toEqual(DEFAULT_CUT_VALUE_OPTIONS)
    expect(toCutValueOptions({ originals: 'always' })).toEqual({ originals: 'always' })
    expect(toCutValueOptions({ originals: 'never' })).toEqual({ originals: 'never' })
    expect(toCutOriginals('nope')).toBe('ask')
  })

  it('compares settings by that one field', () => {
    expect(isSameCutValueOptions({ originals: 'ask' }, { originals: 'ask' })).toBe(true)
    expect(isSameCutValueOptions({ originals: 'ask' }, { originals: 'never' })).toBe(false)
  })

  it('a failed read gives the default and a failed write throws', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await fakeBrowser.storage.local.set({ [CUT_VALUE_OPTIONS_KEY]: { originals: 'never' } })
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('gone'))

    await expect(readCutValueOptions()).resolves.toEqual(DEFAULT_CUT_VALUE_OPTIONS)
    await expect(readCutValueOptions()).resolves.toEqual({ originals: 'never' })

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await expect(writeCutValueOptions({ originals: 'always' })).rejects.toThrow('quota')
    await expect(readCutValueOptions()).resolves.toEqual({ originals: 'never' })
  })

  it('keeps fields unknown to this build when writing', async () => {
    await fakeBrowser.storage.local.set({ [CUT_VALUE_OPTIONS_KEY]: { originals: 'ask', later: 1 } })

    await writeCutValueOptions({ originals: 'always' })

    expect((await fakeBrowser.storage.local.get(CUT_VALUE_OPTIONS_KEY))[CUT_VALUE_OPTIONS_KEY]).toEqual({
      originals: 'always',
      later: 1,
    })
  })
})

describe('listens to what another screen saves', () => {
  it('reports the new setting when that key changes, ignores other keys and other storage areas, and stops reporting after unsubscribing', async () => {
    const heard: unknown[] = []
    const unwatch = watchCutValueOptions((options) => heard.push(options))

    await fakeBrowser.storage.local.set({ exportOptions: { flatten: true } })
    await fakeBrowser.storage.sync.set({ [CUT_VALUE_OPTIONS_KEY]: { originals: 'never' } })
    expect(heard).toEqual([])

    await writeCutValueOptions({ originals: 'never' })
    expect(heard).toEqual([{ originals: 'never' }])

    // When it is removed, it is the default.
    await fakeBrowser.storage.local.remove(CUT_VALUE_OPTIONS_KEY)
    expect(heard).toEqual([{ originals: 'never' }, { originals: 'ask' }])

    unwatch()
    await writeCutValueOptions({ originals: 'always' })
    expect(heard).toHaveLength(2)
  })
})
