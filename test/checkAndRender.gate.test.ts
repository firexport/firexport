/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// This is a characterization test. checkAndRenderFirestoreApp is the mount gate called on every SPA navigation. The
// test pins, exactly as it behaves now, at which URLs it attaches the exporter UI (host + path segments + the view
// parameter) and when it cleans up on leaving. An export exists only when the UI is mounted, so if this gate breaks
// silently, every export dies. The actual mount is done by WXT's createShadowRootUi, so only that function is faked,
// and the test looks at when the gate gets as far as calling it. The fake does not create a real
// <firexport-firestore-app> element in the DOM, so passing here does not mean the UI attaches in the real console. See
// the header comment of util.csv.test.ts.
//
// prevShadow and isRenderingFirestoreApp at the top of the module leak between cases, so each case gets a fresh module
// with vi.resetModules() + dynamic import (the pattern of saveData.chunks.test.ts). vi.mock is hoisted and applies to
// dynamic imports as well.
//
// Note that the mock target is not '#imports'. The unimport transform of WxtVitest rewrites `from '#imports'` to the
// real source path at the transform stage, so vi.mock('#imports', ...) intercepts nothing (measured: the real
// createShadowRootUi was called and blew up at ctx.onInvalidated). The only real source of createShadowRootUi is
// 'wxt/utils/content-script-ui/shadow-root', as .wxt/types/imports-module.d.ts tells, so that whole module is replaced.
//
// The polling for h2.title is a 100ms setInterval, so the tests run with fake timers.
//
// Cases that mount move happy-dom's location as well as the URL argument, because the gate decides once more with the
// current location **after** waiting for the anchor (see 'checks the URL again right before mounting' below).

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

/** The fake shadows returned by createShadowRootUi, in the order of the calls. */
let shadows: { mount: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }[]

function shadowAt(index: number) {
  const shadow = shadows[index]

  if (!shadow) {
    throw new Error(`no shadow at ${index}`)
  }

  return shadow
}

// The gate does not look into ctx, it only passes it on to createShadowRootUi.
const ctx = { fake: 'content-script-context' } as any

const TITLE_HTML = '<h2 class="title">Panel</h2>'

const QUERY_BUILDER =
  'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/query?view=query-view'
const PANEL_VIEW =
  'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/query?view=panel-view'
const RULES_TAB = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/rules'

function url(href: string) {
  return new URL(href)
}

/** Moves happy-dom's location. The gate's second decision right before mounting reads location.href. */
function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const { checkAndRenderFirestoreApp } = await import('../entrypoints/app.content/firestore/checkAndRender')

  return { checkAndRenderFirestoreApp }
}

/**
 * Advances generously by a few polling ticks and waits for the promise to finish. When the title is already there, it
 * ends on the first tick (100ms).
 */
async function runToSettled(promise: Promise<void>) {
  await vi.advanceTimersByTimeAsync(300)
  await promise
}

beforeEach(() => {
  vi.useFakeTimers()

  shadows = []
  // The restoreMocks setting only restores vi.spyOn spies. The call records of the shared vi.fn mocks accumulate across
  // cases, so they are reset by hand.
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async () => {
    const shadow = { mount: vi.fn(), remove: vi.fn() }
    shadows.push(shadow)
    return shadow
  })
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('checkAndRenderFirestoreApp', () => {
  describe('mounts at a query builder URL', () => {
    it('creates the shadow UI with h2.title as the anchor and mounts it when the host, segments and view all match', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = TITLE_HTML

      await runToSettled(checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx))

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(mocks.createShadowRootUi).toHaveBeenCalledWith(
        ctx,
        expect.objectContaining({
          name: 'firexport-firestore-app',
          position: 'inline',
          anchor: 'h2.title',
          append: 'after',
        }),
      )
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
    })

    it('attaches to the query builder of a database whose ID is data (2026-10-06)', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      document.body.innerHTML = TITLE_HTML

      const named =
        'https://console.firebase.google.com/project/demo/firestore/databases/data/data/~2Fusers?view=query-view'
      setUrl(named)
      await runToSettled(checkAndRenderFirestoreApp(null, url(named), ctx))

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })
  })

  describe('looks at path parts by position and not by name (regression, 2026-10-06)', () => {
    // Until 2026-10-06 the check was `pathSegments.includes(...)`, so it passed whenever the four words (project,
    // firestore, databases, data) were anywhere in the path. A known-bug test here pinned that: the order of the path
    // segments is not checked, so it mounts on a shuffled path too. What it really hits is not a shuffled URL but **a
    // database named `data`** (4 to 63 characters, starting with a lowercase letter: a valid ID). The Rules and Indexes
    // tabs of that database have all four words too. dataRouteIndex in util.ts looks at the exact position in
    // `/project/{p}/firestore/databases/{db}/data`.
    it.each([
      [
        'on a shuffled path',
        'https://console.firebase.google.com/data/-default-/databases/firestore/demo/project?view=query-view',
      ],
      [
        'on the Rules tab of a database named data',
        'https://console.firebase.google.com/project/demo/firestore/databases/data/rules?view=query-view',
      ],
      [
        'on the Indexes tab of a database named data',
        'https://console.firebase.google.com/project/demo/firestore/databases/data/indexes?view=query-view',
      ],
    ])('does not mount %s', async (_label, href) => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      document.body.innerHTML = TITLE_HTML

      setUrl(href)
      await runToSettled(checkAndRenderFirestoreApp(null, url(href), ctx))

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })
  })

  describe('the gate stops URLs that do not match', () => {
    // The title is planted in every case. If nothing mounts even so, it was the gate that filtered it out.
    it.each([
      [
        'without the view parameter',
        'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/query',
      ],
      ['when view is not query-view', PANEL_VIEW],
      [
        'when the host is console.cloud.google.com',
        'https://console.cloud.google.com/project/demo/firestore/databases/-default-/data/query?view=query-view',
      ],
      [
        'without the project segment',
        'https://console.firebase.google.com/demo/firestore/databases/-default-/data?view=query-view',
      ],
      [
        'without the firestore segment',
        'https://console.firebase.google.com/project/demo/databases/-default-/data?view=query-view',
      ],
      [
        'without the databases segment',
        'https://console.firebase.google.com/project/demo/firestore/data?view=query-view',
      ],
      [
        'without the data segment',
        'https://console.firebase.google.com/project/demo/firestore/databases/-default-?view=query-view',
      ],
    ])('does not mount %s', async (_label, href) => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      document.body.innerHTML = TITLE_HTML

      const promise = checkAndRenderFirestoreApp(null, url(href), ctx)
      // Advancing the time also confirms that not even the polling was started.
      await runToSettled(promise)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(shadows).toHaveLength(0)
    })

    it('does nothing at a URL that does not match when nothing was ever mounted', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      document.body.innerHTML = TITLE_HTML

      // There is no prevShadow, so there is nothing to remove and it ends quietly.
      await expect(checkAndRenderFirestoreApp(null, url(PANEL_VIEW), ctx)).resolves.toBeUndefined()

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(shadows).toHaveLength(0)
    })
  })

  describe('cleans up when an SPA navigation leaves', () => {
    it('calls remove on the previous shadow when it is called while mounted with a URL that does not match', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = TITLE_HTML

      await runToSettled(checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx))
      expect(shadows).toHaveLength(1)
      expect(shadowAt(0).remove).not.toHaveBeenCalled()

      setUrl(PANEL_VIEW)
      await checkAndRenderFirestoreApp(url(QUERY_BUILDER), url(PANEL_VIEW), ctx)

      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })

    it('calls remove again at every URL that does not match, because prevShadow is not cleared', async () => {
      // No code sets prevShadow back to undefined after remove. This pins the current behavior.
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = TITLE_HTML

      await runToSettled(checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx))

      setUrl(PANEL_VIEW)
      await checkAndRenderFirestoreApp(url(QUERY_BUILDER), url(PANEL_VIEW), ctx)
      await checkAndRenderFirestoreApp(url(PANEL_VIEW), url(PANEL_VIEW), ctx)

      expect(shadowAt(0).remove).toHaveBeenCalledTimes(2)
    })
  })

  describe('checks the URL again right before mounting (regression)', () => {
    // This is a regression test. The polling in waitForAnchor (up to 60 seconds) does not look at the URL, so an
    // in-flight run that was left behind by an SPA navigation after entering the gate must not mount even if it finds
    // the anchor later. If it did, the export UI would appear in Panel view, which has no table to scrape.
    //
    // The removal branch of the run that navigated away cannot prevent this: prevShadow is assigned **only after** the
    // mount is finished, so it is still undefined while the mount is in flight.
    it('does not mount when h2.title appears after leaving for Panel view during the polling', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = ''

      const inFlight = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(250)

      setUrl(PANEL_VIEW)
      await checkAndRenderFirestoreApp(url(QUERY_BUILDER), url(PANEL_VIEW), ctx)

      document.body.innerHTML = TITLE_HTML
      await runToSettled(inFlight)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

      // The gate is not dead: it mounts normally on coming back to the query builder.
      setUrl(QUERY_BUILDER)
      await runToSettled(checkAndRenderFirestoreApp(url(PANEL_VIEW), url(QUERY_BUILDER), ctx))
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
    })

    it('does not mount after leaving the Data tab either', async () => {
      // The second decision looks at the host and path again, not only at the view parameter.
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = ''

      const inFlight = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(250)

      setUrl(RULES_TAB)
      document.body.innerHTML = TITLE_HTML
      await runToSettled(inFlight)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })

    it('removes the created shadow instead of mounting it when the user left while createShadowRootUi was awaited', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = TITLE_HTML

      let releaseShadow!: () => void
      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseShadow = resolve
        })
        const shadow = { mount: vi.fn(), remove: vi.fn() }
        shadows.push(shadow)
        return shadow
      })

      const inFlight = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(100)
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

      setUrl(PANEL_VIEW)
      releaseShadow()
      await inFlight

      expect(shadows).toHaveLength(1)
      expect(shadowAt(0).mount).not.toHaveBeenCalled()
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
    })

    it('a shadow that was not mounted does not stay as prevShadow', async () => {
      // If it stayed, the next navigation that does not match would remove a shadow that was already removed.
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = TITLE_HTML

      let releaseShadow!: () => void
      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseShadow = resolve
        })
        const shadow = { mount: vi.fn(), remove: vi.fn() }
        shadows.push(shadow)
        return shadow
      })

      const inFlight = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(100)
      await vi.advanceTimersByTimeAsync(0)

      setUrl(PANEL_VIEW)
      releaseShadow()
      await inFlight
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)

      await checkAndRenderFirestoreApp(url(QUERY_BUILDER), url(PANEL_VIEW), ctx)

      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
    })

    // 2026-09-24: the query editor of the Enterprise edition (`f7e-single-panel-data-explorer`). When switching from
    // the Standard query builder to an Enterprise database, the console **carries along**
    // `?view=query-view&scopeName=…&query=…` (measured on `firexport-test`, Chrome 153, Korean console). The editor on
    // that screen has an `h2.title` too ("Query results"), so going by the URL alone, the app for the query builder
    // attaches to the editor (it really did). That is why the second decision checks, in addition to the URL, that no
    // editor is on the screen.
    const STALE_QUERY_VIEW =
      'https://console.firebase.google.com/project/demo/firestore/databases/enerprise-mode/data/~2Fbigcoll' +
      '?view=query-view&scopeType=collection&scopeName=%2Fbigcoll&query=1%7CLIM%7C3%2F100'
    const EDITOR_HTML =
      '<f7e-single-panel-data-explorer><div class="fire-canvas-bar-container"><h2 class="title">쿼리 결과</h2>' +
      '<span fire-canvas-bar-right=""></span></div></f7e-single-panel-data-explorer>'

    it('does not mount at a query-view URL when the Enterprise editor is on the screen (2026-09-24)', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(STALE_QUERY_VIEW)
      document.body.innerHTML = EDITOR_HTML

      await runToSettled(checkAndRenderFirestoreApp(null, url(STALE_QUERY_VIEW), ctx))

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })

    it('does not mount when the screen became the editor during the polling, with the URL still query-view (2026-09-24)', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = ''

      const inFlight = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(250)

      setUrl(STALE_QUERY_VIEW)
      document.body.innerHTML = EDITOR_HTML
      await runToSettled(inFlight)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

      // The gate is not dead: it mounts normally on coming back to the Standard query builder.
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = `<f7e-query-view>${TITLE_HTML}</f7e-query-view>`
      await runToSettled(checkAndRenderFirestoreApp(url(STALE_QUERY_VIEW), url(QUERY_BUILDER), ctx))
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
    })

    it('removes instead of mounting when the editor was drawn while createShadowRootUi was awaited (2026-09-24)', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = `<f7e-query-view>${TITLE_HTML}</f7e-query-view>`

      let releaseShadow!: () => void
      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          releaseShadow = resolve
        })
        const shadow = { mount: vi.fn(), remove: vi.fn() }
        shadows.push(shadow)
        return shadow
      })

      const inFlight = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(100)
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

      // The URL is still query-view, only the screen is the editor.
      setUrl(STALE_QUERY_VIEW)
      document.body.innerHTML = EDITOR_HTML
      releaseShadow()
      await inFlight

      expect(shadowAt(0).mount).not.toHaveBeenCalled()
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
    })
  })

  describe('guard against mounting twice', () => {
    it('does not mount again when <firexport-firestore-app> is already in the DOM', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = `<firexport-firestore-app></firexport-firestore-app>${TITLE_HTML}`

      // This check comes before the polling, so it ends without advancing the fake timers.
      await expect(checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)).resolves.toBeUndefined()

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })

    it('a second call during the polling does nothing', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      setUrl(QUERY_BUILDER)
      // There is no title yet, so the first call is polling.
      document.body.innerHTML = ''

      const first = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(250)

      // The isRenderingFirestoreApp guard. It ends without advancing the time, which means it did not start another
      // polling.
      await expect(checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)).resolves.toBeUndefined()

      document.body.innerHTML = TITLE_HTML
      await runToSettled(first)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
    })
  })

  describe('polling for h2.title', () => {
    it('gives up without throwing when the title never appears, swallowing the error with console.log', async () => {
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      document.body.innerHTML = ''

      const promise = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)

      // The failCount > 600 check comes before the increment, so it holds out until the 601st tick (60.1s).
      await vi.advanceTimersByTimeAsync(60_100)
      expect(log).not.toHaveBeenCalled()

      // On the 602nd tick it rejects, and the catch swallows it, so the caller sees a normal resolve.
      await vi.advanceTimersByTimeAsync(100)
      await expect(promise).resolves.toBeUndefined()

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      const swallowed = log.mock.calls.at(0)?.[0]
      expect(swallowed).toBeInstanceOf(Error)
      expect((swallowed as Error).message).toBe('timeout for finding anchor: h2.title')
    })

    it('can try again on the next navigation after giving up on the timeout', async () => {
      // The finally releases isRenderingFirestoreApp. This pins that a console that loads slowly does not kill the
      // exporter for good.
      const { checkAndRenderFirestoreApp } = await loadIsolated()
      vi.spyOn(console, 'log').mockImplementation(() => {})
      setUrl(QUERY_BUILDER)
      document.body.innerHTML = ''

      const first = checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx)
      await vi.advanceTimersByTimeAsync(60_300)
      await first
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

      document.body.innerHTML = TITLE_HTML
      await runToSettled(checkAndRenderFirestoreApp(null, url(QUERY_BUILDER), ctx))

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
    })
  })
})

// **This is a regression test.** For the view of the Data tab, the screen comes before the URL (2026-10-27). The
// console carries `view` along when the database changes: coming from the Enterprise editor to Standard, Panel view
// opens with `view=editor-view` still there (seen in a screen recording: the quick query row did not appear in the
// filter card of that Panel view), and going from the Standard query builder to Enterprise, Panel view opens with
// `view=query-view` still there. At `navigatesuccess`, when the gates run, the element of the new view is already there
// (measured the same day).
describe('readDataTabGate: the screen comes before the URL', () => {
  const DATA = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers'

  async function gate(href: string) {
    vi.resetModules()
    const { readDataTabGate } = await import('../entrypoints/app.content/firestore/checkAndRender')

    return readDataTabGate(url(href))
  }

  it('is Panel view when Panel view is on the screen, whatever view was carried along', async () => {
    document.body.innerHTML = '<f7e-multiple-panel-data-viewer></f7e-multiple-panel-data-viewer>'

    for (const view of ['editor-view', 'query-view', 'panel-view']) {
      expect(await gate(`${DATA}?view=${view}`), view).toEqual({
        isDataTab: true,
        isQueryView: false,
        isEditorView: false,
      })
    }
  })

  it('is the query view or the editor when that is on the screen: the MongoDB-compatible editor is the editor even without view in the URL', async () => {
    document.body.innerHTML = '<f7e-query-view></f7e-query-view>'
    expect(await gate(DATA)).toMatchObject({ isQueryView: true, isEditorView: false })

    document.body.innerHTML = '<f7e-single-panel-data-explorer></f7e-single-panel-data-explorer>'
    expect(await gate(DATA)).toMatchObject({ isQueryView: false, isEditorView: true })
    expect(await gate(`${DATA}?view=query-view`)).toMatchObject({ isQueryView: false, isEditorView: true })
  })

  it('goes by the view in the URL while no view is on the screen yet (first load)', async () => {
    document.body.innerHTML = ''

    expect(await gate(`${DATA}?view=query-view`)).toMatchObject({ isQueryView: true, isEditorView: false })
    expect(await gate(`${DATA}?view=editor-view`)).toMatchObject({ isQueryView: false, isEditorView: true })
    expect(await gate(DATA)).toMatchObject({ isQueryView: false, isEditorView: false })
  })
})
