/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isConsoleHref, isPassingThrough, resetUrlFor, routeConsole } from '../entrypoints/app.content/consoleRouter'

// **This is a regression test.** It asserts SPA navigation inside the console (app.content/consoleRouter.ts,
// 2026-09-24): it changes the URL with `history.pushState` and fires `popstate` once (the console's Angular router
// listens to it, as measured). On arrival the outcome is `spa`, and when the router does not take it, it falls back to
// `location.href` with `navigate`. There is no router here. The test only looks at whether pushState and popstate went
// out, and whether the arrival check and the fallback are right. Whether the console really swaps the screen shows only
// in the real console.

const QUERY_A =
  'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers&query=1%7CLIM%7C3%2F100'
const QUERY_B =
  'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Forders?view=query-view&scopeType=collection&scopeName=%2Forders&query=1%7CLIM%7C2%2F50'
/** Differs from QUERY_A only in the limit. It is passed through when the same URL is drawn again (run.ts). */
const QUERY_A_VIA = QUERY_A.replace('1%7CLIM%7C3%2F100', '1%7CLIM%7C1%2F1')
const PANEL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Forders'
const DATABASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-'
const GROUP = `${DATABASE}/data?view=query-view&scopeType=collection_group&scopeName=items&query=1%7CLIM%7C2%2F25`

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

/**
 * A stub that observes the assignment `location.href = …` in happy-dom (the same method as in test/panelList.test.ts).
 * Reading returns `href`.
 */
function stubLocation(href: string) {
  const assign = vi.fn()

  vi.spyOn(window, 'location', 'get').mockReturnValue({
    get href() {
      return href
    },
    set href(next: string) {
      assign(next)
    },
  } as any)

  return assign
}

beforeEach(() => {
  vi.useFakeTimers()
  setUrl(QUERY_A)
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
})

describe('isConsoleHref', () => {
  it('is true only for the console origin', () => {
    expect(isConsoleHref(QUERY_A)).toBe(true)
    expect(isConsoleHref('https://console.cloud.google.com/firestore')).toBe(false)
    expect(isConsoleHref('not a url')).toBe(false)
  })
})

describe('routeConsole', () => {
  it('changes the URL with pushState and fires popstate: with a result panel it is spa', async () => {
    document.body.innerHTML = '<h2 class="title">쿼리 결과</h2>'
    const pushState = vi.spyOn(window.history, 'pushState')
    const popstate = vi.fn()
    window.addEventListener('popstate', popstate)

    const outcome = routeConsole(QUERY_B, { timeoutMs: 2_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(0)

    expect(pushState).toHaveBeenCalledWith(null, '', QUERY_B)
    expect(popstate).toHaveBeenCalledTimes(1)
    expect(location.href).toBe(QUERY_B)
    await expect(outcome).resolves.toBe('spa')

    window.removeEventListener('popstate', popstate)
  })

  it('waits until the result panel is drawn when it is not there yet', async () => {
    const outcome = routeConsole(QUERY_B, { timeoutMs: 2_000, intervalMs: 100 })

    await vi.advanceTimersByTimeAsync(350)
    document.body.innerHTML = '<h2 class="title">쿼리 결과</h2>'
    await vi.advanceTimersByTimeAsync(150)

    await expect(outcome).resolves.toBe('spa')
  })

  it('falls back to location.href when it does not arrive in time: navigate', async () => {
    // The router did not take it: the URL has changed, but the result panel is never drawn.
    const assign = stubLocation(QUERY_B)

    const outcome = routeConsole(QUERY_B, { timeoutMs: 1_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(1_200)

    await expect(outcome).resolves.toBe('navigate')
    expect(assign).toHaveBeenCalledWith(QUERY_B)
  })

  it('goes through the data of that database first when the scope type changes, and jumps to the target after the query view is gone', async () => {
    // Measured (2026-09-24): when going between a collection and a collection group in one step, the console's scope
    // picker overwrites the URL with the old scope it remembers.
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    const pushState = vi.spyOn(window.history, 'pushState')

    const outcome = routeConsole(GROUP, { timeoutMs: 3_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(0)

    // The first jump: Panel view. It has not gone to the target yet.
    expect(pushState).toHaveBeenCalledTimes(1)
    expect(pushState).toHaveBeenLastCalledWith(null, '', `${DATABASE}/data`)

    // It waits until the query view is gone.
    await vi.advanceTimersByTimeAsync(350)
    expect(pushState).toHaveBeenCalledTimes(1)

    document.body.innerHTML = ''
    await vi.advanceTimersByTimeAsync(150)
    expect(pushState).toHaveBeenCalledTimes(2)
    expect(pushState).toHaveBeenLastCalledWith(null, '', GROUP)

    // It has arrived when the new query view is drawn.
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    await vi.advanceTimersByTimeAsync(150)

    await expect(outcome).resolves.toBe('spa')
  })

  it('jumps to the target after 3 seconds even when the query view does not go away', async () => {
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    const pushState = vi.spyOn(window.history, 'pushState')

    const outcome = routeConsole(GROUP, { timeoutMs: 3_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(3_200)

    expect(pushState).toHaveBeenCalledTimes(2)
    expect(pushState).toHaveBeenLastCalledWith(null, '', GROUP)
    await expect(outcome).resolves.toBe('spa')
  })

  it('goes in one step between scopes of the same type', async () => {
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    const pushState = vi.spyOn(window.history, 'pushState')

    const outcome = routeConsole(QUERY_B, { timeoutMs: 2_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(0)

    expect(pushState).toHaveBeenCalledTimes(1)
    await expect(outcome).resolves.toBe('spa')
  })

  // 2026-12-20: on leaving a Script screen that is turned off (firestore/jsQuery/gate.tsx).
  it('replace: swaps the entry of the current URL, so no entry is added for going back', async () => {
    const pushState = vi.spyOn(window.history, 'pushState')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const popstate = vi.fn()
    window.addEventListener('popstate', popstate, { once: true })

    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    const outcome = routeConsole(QUERY_B, { timeoutMs: 2_000, intervalMs: 100, replace: true })
    await vi.advanceTimersByTimeAsync(0)

    expect(pushState).not.toHaveBeenCalled()
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenLastCalledWith(null, '', QUERY_B)
    expect(popstate).toHaveBeenCalledTimes(1)
    await expect(outcome).resolves.toBe('spa')
  })

  it('redrawVia: draws even the same URL again, going to the query it passes through and coming back once the router has taken it, both with replaceState', async () => {
    // Measured 2026-10-27: the router ignores the same URL, so the edited fields of the query builder and the stale
    // result stayed. After going through the same query with only a different limit and coming back, the form was drawn
    // again according to the URL, and history.length stayed the same. The router rewrites the URL it receives with the
    // state `{navigationId}` (measured the same day, about 30ms).
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    const pushState = vi.spyOn(window.history, 'pushState')
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const popstate = vi.fn()
    window.addEventListener('popstate', popstate)

    const outcome = routeConsole(QUERY_A, { timeoutMs: 3_000, intervalMs: 100, redrawVia: QUERY_A_VIA })
    await vi.advanceTimersByTimeAsync(0)

    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenLastCalledWith(null, '', QUERY_A_VIA)
    expect(popstate).toHaveBeenCalledTimes(1)

    // It waits until the router has taken it. The query view does not go away.
    await vi.advanceTimersByTimeAsync(200)
    expect(replaceState).toHaveBeenCalledTimes(1)

    history.replaceState({ navigationId: 2 }, '', QUERY_A_VIA)
    await vi.advanceTimersByTimeAsync(20)

    expect(replaceState).toHaveBeenCalledTimes(3)
    expect(replaceState).toHaveBeenLastCalledWith(null, '', QUERY_A)
    expect(popstate).toHaveBeenCalledTimes(2)

    await expect(outcome).resolves.toBe('spa')
    expect(pushState).not.toHaveBeenCalled()
    expect(location.href).toBe(QUERY_A)

    window.removeEventListener('popstate', popstate)
  })

  it('redrawVia: with the Navigation API it watches the current entry change, even when history.state of this world is a stale null (measured 2026-10-27)', async () => {
    // Measured: when the main world reads history.state first, the isolated world keeps reading our null instead of the
    // state the router wrote, and waited the full 1 second (a per-world cache in Blink). The router's replaceState
    // creates the current entry anew.
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    let entry = { id: 'e1' }
    let minted = 1
    const navigation = {
      get currentEntry() {
        return entry
      },
    }
    Object.defineProperty(window, 'navigation', { configurable: true, value: navigation })
    // As in the real Navigation API, every replaceState makes a new entry, including our own jump. The signal has to be
    // based on the entry **after** our jump (taken before it, our own jump would release it right away and it would
    // return before the router has taken it).
    const replace = window.history.replaceState.bind(window.history)
    vi.spyOn(window.history, 'replaceState').mockImplementation((...args: Parameters<History['replaceState']>) => {
      replace(...args)
      minted += 1
      entry = { id: `e${minted}` }
    })

    try {
      const outcome = routeConsole(QUERY_A, { timeoutMs: 3_000, intervalMs: 100, redrawVia: QUERY_A_VIA })
      await vi.advanceTimersByTimeAsync(0)

      expect(location.href).toBe(QUERY_A_VIA)

      await vi.advanceTimersByTimeAsync(200)
      expect(location.href).toBe(QUERY_A_VIA)

      // The router took it: it rewrites the same URL with its own state. history.state of this world is assumed to be a
      // stale null.
      replace(null, '', QUERY_A_VIA)
      minted += 1
      entry = { id: `e${minted}` }
      await vi.advanceTimersByTimeAsync(20)

      expect(history.state).toBeNull()
      expect(location.href).toBe(QUERY_A)
      await expect(outcome).resolves.toBe('spa')
    } finally {
      delete (window as { navigation?: unknown }).navigation
    }
  })

  it('redrawVia: comes back even when the router does not take it within 1 second', async () => {
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'

    const outcome = routeConsole(QUERY_A, { timeoutMs: 3_000, intervalMs: 100, redrawVia: QUERY_A_VIA })
    await vi.advanceTimersByTimeAsync(0)

    expect(location.href).toBe(QUERY_A_VIA)

    await vi.advanceTimersByTimeAsync(1_050)

    expect(location.href).toBe(QUERY_A)
    await expect(outcome).resolves.toBe('spa')
  })

  it('isPassingThrough only while at the URL that is passed through: the entry point skips the page_view of that URL (2026-10-27)', async () => {
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'

    expect(isPassingThrough()).toBe(false)

    const redraw = routeConsole(QUERY_A, { timeoutMs: 3_000, intervalMs: 100, redrawVia: QUERY_A_VIA })
    await vi.advanceTimersByTimeAsync(0)

    expect(location.href).toBe(QUERY_A_VIA)
    expect(isPassingThrough()).toBe(true)

    history.replaceState({ navigationId: 2 }, '', QUERY_A_VIA)
    await vi.advanceTimersByTimeAsync(20)

    // It jumped to the target: the place it returned to is the screen the user sees.
    expect(location.href).toBe(QUERY_A)
    expect(isPassingThrough()).toBe(false)
    await expect(redraw).resolves.toBe('spa')

    // A navigation in one step passes through nothing. A navigation that changes the scope type passes through the data
    // of that database.
    const direct = routeConsole(QUERY_B, { timeoutMs: 2_000, intervalMs: 100 })

    expect(isPassingThrough()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    await expect(direct).resolves.toBe('spa')

    const group = routeConsole(GROUP, { timeoutMs: 3_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(0)

    expect(location.href).toBe(`${DATABASE}/data`)
    expect(isPassingThrough()).toBe(true)

    await vi.advanceTimersByTimeAsync(3_200)
    await expect(group).resolves.toBe('spa')

    expect(isPassingThrough()).toBe(false)
  })

  it('returns as soon as the query view in data is gone when the scope type changes, before Panel view pushes the collection it remembers (2026-10-27)', async () => {
    // Measured 2026-10-27: Panel view at data pushes the last collection it remembers after 80–245ms. When this looked
    // every 250ms, that push arrived first and added an entry for going back. The query view is gone after about 50ms.
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'

    const outcome = routeConsole(GROUP, { timeoutMs: 3_000, intervalMs: 250 })
    await vi.advanceTimersByTimeAsync(0)

    expect(location.href).toBe(`${DATABASE}/data`)

    await vi.advanceTimersByTimeAsync(40)
    document.body.innerHTML = ''
    await vi.advanceTimersByTimeAsync(20)

    expect(location.href).toBe(GROUP)

    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    await vi.advanceTimersByTimeAsync(250)
    await expect(outcome).resolves.toBe('spa')
  })

  it('without redrawVia, a navigation within the same scope type is still a single pushState', async () => {
    document.body.innerHTML = '<f7e-query-view><h2 class="title">쿼리 결과</h2></f7e-query-view>'
    const replaceState = vi.spyOn(window.history, 'replaceState')

    const outcome = routeConsole(QUERY_B, { timeoutMs: 2_000, intervalMs: 100, redrawVia: undefined })
    await vi.advanceTimersByTimeAsync(0)

    await expect(outcome).resolves.toBe('spa')
    expect(replaceState).not.toHaveBeenCalled()
  })

  it('resetUrlFor: the data of that database, only between query views with a different scopeType', () => {
    expect(resetUrlFor(new URL(GROUP), QUERY_A)?.href).toBe(`${DATABASE}/data`)
    expect(resetUrlFor(new URL(QUERY_A), GROUP)?.href).toBe(`${DATABASE}/data`)
    expect(resetUrlFor(new URL(QUERY_B), QUERY_A)).toBeNull()
    // Coming from Panel view or another page of the console takes one step (measured: overview → query builder, Panel
    // view → group query).
    expect(resetUrlFor(new URL(GROUP), PANEL)).toBeNull()
    expect(resetUrlFor(new URL(PANEL), QUERY_A)).toBeNull()
    expect(resetUrlFor(new URL(GROUP), 'not a url')).toBeNull()
  })

  it('resetUrlFor: goes to the data of that database even when the database ID is data (regression, 2026-10-06)', () => {
    // It used to take the database segment with `indexOf('data')` and keep only up to `…/databases/data`, which is the
    // root of the database and not the Data tab.
    const db = 'https://console.firebase.google.com/project/demo/firestore/databases/data'
    const group = `${db}/data?view=query-view&scopeType=collection_group&scopeName=items&query=1%7CLIM%7C2%2F25`
    const collection = `${db}/data/~2Forders?view=query-view&scopeType=collection&scopeName=%2Forders&query=1%7CLIM%7C3%2F100`

    expect(resetUrlFor(new URL(group), collection)?.href).toBe(`${db}/data`)
  })

  it('a console URL that is not the query builder has arrived when the pathname is the same', async () => {
    const outcome = routeConsole(PANEL, { timeoutMs: 2_000, intervalMs: 100 })
    await vi.advanceTimersByTimeAsync(0)

    await expect(outcome).resolves.toBe('spa')
    expect(location.pathname).toBe(new URL(PANEL).pathname)
  })

  it('a URL outside the console goes straight to location.href without the router', async () => {
    const assign = stubLocation(QUERY_A)
    const pushState = vi.spyOn(window.history, 'pushState')

    await expect(routeConsole('https://example.com/')).resolves.toBe('navigate')

    expect(assign).toHaveBeenCalledWith('https://example.com/')
    expect(pushState).not.toHaveBeenCalled()
  })
})
