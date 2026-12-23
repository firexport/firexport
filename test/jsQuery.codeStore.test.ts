/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// The content of the script editor and the read-only flag (2026-12-16, stage 2,
// app.content/firestore/jsQuery/codeStore.ts). What it protects:
//  - One last content per database is kept in `scriptCode` of `storage.local`. It is not written on every edit but
//    collected briefly and written once.
//  - When the tab is closed or hidden, the collected edits are written right away, without reading again what is stored
//    (the document is gone before the read is answered). What another tab wrote is not deleted.
//  - Edits not written yet can be read too. Above 100 databases, the oldest are deleted first. A stored value of the
//    wrong shape is treated as missing.
//  - Read-only is on at first, and turning it off affects only that database in that tab (it is not saved).
//
// **What this does not prove:** whether the real Chrome accepts a write at the moment the tab is closed. That was
// measured in Chrome on 2026-12-17 (it survives closing, refreshing and navigating).

type Store = typeof import('../entrypoints/app.content/firestore/jsQuery/codeStore')

let store: Store

beforeEach(async () => {
  vi.resetModules()
  store = await import('../entrypoints/app.content/firestore/jsQuery/codeStore')
})

afterEach(() => {
  vi.useRealTimers()
})

async function stored(): Promise<any> {
  return (await fakeBrowser.storage.local.get('scriptCode')).scriptCode
}

describe('code', () => {
  it('collects edits and writes the last one after a pause', async () => {
    vi.useFakeTimers()

    store.saveJsQueryCode('p/(default)', 'a')
    store.saveJsQueryCode('p/(default)', 'ab')
    expect(await store.loadJsQueryCode('p/(default)')).toBe('ab')
    expect(await stored()).toBeUndefined()

    await vi.advanceTimersByTimeAsync(600)
    await store.flushJsQueryCode()

    expect((await stored())['p/(default)'].code).toBe('ab')
  })

  it('writes at once on flush and reads it back per database', async () => {
    store.saveJsQueryCode('p/(default)', 'one')
    store.saveJsQueryCode('p/shop', 'two')
    await store.flushJsQueryCode()

    expect(await store.loadJsQueryCode('p/(default)')).toBe('one')
    expect(await store.loadJsQueryCode('p/shop')).toBe('two')
    expect(await store.loadJsQueryCode('p/other')).toBeNull()
  })

  it('keeps the 100 most recent databases', async () => {
    const old = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`p/db${index}`, { code: 'x', at: index + 1 }]),
    )

    await fakeBrowser.storage.local.set({ scriptCode: old })
    store.saveJsQueryCode('p/new', 'y')
    await store.flushJsQueryCode()

    const kept = await stored()

    expect(Object.keys(kept)).toHaveLength(100)
    expect(kept['p/new'].code).toBe('y')
    expect(kept['p/db0']).toBeUndefined()
    expect(kept['p/db1'].code).toBe('x')
  })

  it('ignores stored values of the wrong shape', async () => {
    await fakeBrowser.storage.local.set({
      scriptCode: { 'p/a': { code: 1, at: 1 }, 'p/b': 'text', 'p/c': { code: 'ok', at: 2 } },
    })

    expect(await store.loadJsQueryCode('p/a')).toBeNull()
    expect(await store.loadJsQueryCode('p/b')).toBeNull()
    expect(await store.loadJsQueryCode('p/c')).toBe('ok')
  })
})

describe('leaving the tab', () => {
  function hide() {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it.each([
    ['when the tab is hidden,', hide],
    ['when the document goes away,', () => window.dispatchEvent(new Event('pagehide'))],
  ])('%s the collected edits go out on the spot without reading again what is stored', async (_what, leave) => {
    vi.useFakeTimers()
    await fakeBrowser.storage.local.set({ scriptCode: { 'p/shop': { code: 'kept', at: 1 } } })
    await store.loadJsQueryCode('p/(default)')
    store.saveJsQueryCode('p/(default)', 'last edit')

    const get = vi.spyOn(fakeBrowser.storage.local, 'get')
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    leave()

    expect(set).toHaveBeenCalledTimes(1)
    expect(set.mock.calls[0]?.[0]).toMatchObject({
      scriptCode: { 'p/(default)': { code: 'last edit' }, 'p/shop': { code: 'kept' } },
    })
    expect(get).not.toHaveBeenCalled()

    // What was written is not written again.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('does not write if nothing was edited', async () => {
    await store.loadJsQueryCode('p/(default)')

    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    hide()
    expect(set).not.toHaveBeenCalled()
  })

  it('leaves a database written by another tab in the meantime as it is', async () => {
    await store.loadJsQueryCode('p/(default)')
    await fakeBrowser.storage.local.set({ scriptCode: { 'p/shop': { code: 'from another tab', at: 5 } } })
    store.saveJsQueryCode('p/(default)', 'mine')
    hide()
    await store.flushJsQueryCode()

    expect((await stored())['p/shop'].code).toBe('from another tab')
    expect((await stored())['p/(default)'].code).toBe('mine')
  })

  it('keeps the last edit when more is edited during a write (while reading what is stored) and the tab is left', async () => {
    await store.loadJsQueryCode('p/(default)')
    store.saveJsQueryCode('p/(default)', 'a')

    const get = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local)
    let release: () => void = () => {}
    const parked = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (keys?: any) => {
      const value = await get(keys)

      await parked

      return value
    })

    const writing = store.flushJsQueryCode()

    store.saveJsQueryCode('p/(default)', 'ab')
    hide()
    release()
    await writing
    await store.flushJsQueryCode()

    expect((await stored())['p/(default)'].code).toBe('ab')
  })
})

describe('read-only', () => {
  it('starts on and turns off for one database only', () => {
    const listener = vi.fn()
    const stop = store.subscribeJsQueryReadOnly(listener)

    expect(store.isJsQueryReadOnly('p/(default)')).toBe(true)

    store.setJsQueryReadOnly('p/(default)', false)
    store.setJsQueryReadOnly('p/(default)', false)

    expect(store.isJsQueryReadOnly('p/(default)')).toBe(false)
    expect(store.isJsQueryReadOnly('p/shop')).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    store.setJsQueryReadOnly('p/(default)', true)
    stop()
    store.setJsQueryReadOnly('p/(default)', false)

    expect(listener).toHaveBeenCalledTimes(2)
  })
})
