import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// **This is a regression test.** It covers the view setting of Query explain (since 2026-10-23; see the header comment
// of utils/queryExplainView.ts) and the value a tab holds (firestore/explainView.ts).
//  - It is `queryExplainView` in `storage.local` of this device. The default (Raw) has no key. Unknown and unreadable
//    values are Raw, the choice that does not change the console screen.
//  - A tab reads it once and listens from then on. A changed value that arrives before the first read finishes is not
//    overwritten by that late first read.
//  - On choosing, the screen changes first, and if the write fails it goes back to the previous value.
//
// Attaching the card and hiding the raw output by this value is covered by checkAndRenderQueryExplain.gate.test.ts, the
// button by explainViewSelect.render.test.tsx.

async function loadIsolated() {
  vi.resetModules()

  const settings = await import('../utils/queryExplainView')
  const store = await import('../entrypoints/app.content/firestore/explainView')

  return { ...settings, ...store }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('the value stored on the device', () => {
  it('there are three, the key name is queryExplainView and the default is raw: a contract from the moment it ships', async () => {
    const { DEFAULT_QUERY_EXPLAIN_VIEW, QUERY_EXPLAIN_VIEWS, QUERY_EXPLAIN_VIEW_KEY } = await loadIsolated()

    expect([...QUERY_EXPLAIN_VIEWS]).toEqual(['raw', 'split', 'visual'])
    expect(QUERY_EXPLAIN_VIEW_KEY).toBe('queryExplainView')
    expect(DEFAULT_QUERY_EXPLAIN_VIEW).toBe('raw')
  })

  it('raw when there is nothing, otherwise that value', async () => {
    const { readQueryExplainView } = await loadIsolated()

    await expect(readQueryExplainView()).resolves.toBe('raw')

    await fakeBrowser.storage.local.set({ queryExplainView: 'visual' })
    await expect(readQueryExplainView()).resolves.toBe('visual')
  })

  it.each([['code'], [true], [1], [null], [{ view: 'split' }]])('an unknown value (%j) is raw', async (value) => {
    const { readQueryExplainView } = await loadIsolated()

    await fakeBrowser.storage.local.set({ queryExplainView: value })

    await expect(readQueryExplainView()).resolves.toBe('raw')
  })

  it('raw when storage throws', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValue(new Error('storage unavailable'))
    const { readQueryExplainView } = await loadIsolated()

    await expect(readQueryExplainView()).resolves.toBe('raw')
  })

  it('choosing raw removes the key: having no key is the default', async () => {
    const { setQueryExplainView } = await loadIsolated()

    await setQueryExplainView('split')
    await expect(fakeBrowser.storage.local.get('queryExplainView')).resolves.toEqual({ queryExplainView: 'split' })

    await setQueryExplainView('raw')
    await expect(fakeBrowser.storage.local.get(null)).resolves.toEqual({})
  })

  it('throws when the write fails, and the caller puts the screen back', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('quota'))
    const { setQueryExplainView } = await loadIsolated()

    await expect(setQueryExplainView('visual')).rejects.toThrow('quota')
  })

  it('notifies on change: raw when removed, ignores other keys and other areas, and does not notify after unsubscribing', async () => {
    const { watchQueryExplainView } = await loadIsolated()
    const listener = vi.fn()
    const stop = watchQueryExplainView(listener)

    await fakeBrowser.storage.local.set({ queryExplainView: 'split' })
    await fakeBrowser.storage.local.remove('queryExplainView')
    await fakeBrowser.storage.local.set({ somethingElse: 1 })
    await fakeBrowser.storage.sync.set({ queryExplainView: 'visual' })

    expect(listener.mock.calls).toEqual([['split'], ['raw']])

    stop()
    await fakeBrowser.storage.local.set({ queryExplainView: 'visual' })
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('the value a tab holds', () => {
  it('raw before the read, the stored value after it, and subscribers are told', async () => {
    await fakeBrowser.storage.local.set({ queryExplainView: 'visual' })
    const { currentExplainView, startExplainView, subscribeExplainView } = await loadIsolated()
    const listener = vi.fn()
    subscribeExplainView(listener)

    expect(currentExplainView()).toBe('raw')

    await startExplainView()

    expect(currentExplainView()).toBe('visual')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('starts only once however often it is called: the same promise and one listener', async () => {
    const { startExplainView, subscribeExplainView } = await loadIsolated()
    const listener = vi.fn()
    subscribeExplainView(listener)

    const first = startExplainView()
    expect(startExplainView()).toBe(first)
    await first

    await fakeBrowser.storage.local.set({ queryExplainView: 'split' })

    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('follows a choice made in another tab', async () => {
    const { currentExplainView, startExplainView } = await loadIsolated()
    await startExplainView()

    await fakeBrowser.storage.local.set({ queryExplainView: 'split' })
    expect(currentExplainView()).toBe('split')

    await fakeBrowser.storage.local.remove('queryExplainView')
    expect(currentExplainView()).toBe('raw')
  })

  it('a changed value that arrives before the first read finishes stays: the late first read does not overwrite it', async () => {
    await fakeBrowser.storage.local.set({ queryExplainView: 'visual' })
    let finishRead: (value: { [key: string]: unknown }) => void = () => {}
    vi.spyOn(fakeBrowser.storage.local, 'get').mockReturnValueOnce(
      new Promise((resolve) => {
        finishRead = resolve
      }) as never,
    )
    const { currentExplainView, startExplainView } = await loadIsolated()

    const started = startExplainView()
    await fakeBrowser.storage.local.set({ queryExplainView: 'split' })
    finishRead({ queryExplainView: 'visual' })
    await started

    expect(currentExplainView()).toBe('split')
  })

  it('on choosing, changes the screen first and then writes to the device', async () => {
    const { chooseExplainView, currentExplainView, startExplainView } = await loadIsolated()
    await startExplainView()

    const chosen = chooseExplainView('visual')
    expect(currentExplainView()).toBe('visual')
    await chosen

    await expect(fakeBrowser.storage.local.get('queryExplainView')).resolves.toEqual({ queryExplainView: 'visual' })
  })

  it('goes back to the previous value when the write fails', async () => {
    const { chooseExplainView, currentExplainView, startExplainView, subscribeExplainView } = await loadIsolated()
    await startExplainView()
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValue(new Error('quota'))
    const seen: string[] = []
    subscribeExplainView(() => seen.push(currentExplainView()))

    await chooseExplainView('split')

    expect(currentExplainView()).toBe('raw')
    expect(seen).toEqual(['split', 'raw'])
  })

  it('the other subscribers are told even when one throws, and an unsubscribed one is not', async () => {
    const { chooseExplainView, startExplainView, subscribeExplainView } = await loadIsolated()
    await startExplainView()
    const broken = vi.fn(() => {
      throw new Error('boom')
    })
    const listener = vi.fn()
    subscribeExplainView(broken)
    const stop = subscribeExplainView(listener)

    await chooseExplainView('split')
    expect(listener).toHaveBeenCalledTimes(1)

    stop()
    await chooseExplainView('visual')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(broken).toHaveBeenCalledTimes(2)
  })

  it('does not notify when the value is the same', async () => {
    const { chooseExplainView, startExplainView, subscribeExplainView } = await loadIsolated()
    await startExplainView()
    const listener = vi.fn()
    subscribeExplainView(listener)

    await chooseExplainView('raw')

    expect(listener).not.toHaveBeenCalled()
  })
})
