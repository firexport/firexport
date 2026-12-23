/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// **This is a regression test.** The gate that attaches the tab of the read meter (checkAndRenderFirestoreReadMeterTab,
// 2026-09-26, the eighth). It has the same shape as the editor builder gate (checkAndRenderEditorBuilder.gate.test.ts):
// while the URL is a Firestore database page, it looks at the place every 500ms and attaches if nothing is there.
//
// What is specific to this gate (measured 2026-09-26, Chrome 153, Korean, dark, `firexport-test`):
//  - The place is the **end** of the tab list of the Firestore tab bar,
//    `fire-feature-bar-tabs nav.mat-mdc-tab-nav-bar .mat-mdc-tab-links` (after "Query insights"). Subpages such as
//    rules, indexes and usage have the same bar (on Enterprise, "Rules" is "Security").
//  - **Authentication pages use the same `fire-feature-bar-tabs`**, so the gate is the URL, not the selector. The tests
//    put down the same bar DOM and change only the URL.
//  - The bar (nav) stays the same when the tab changes, so once attached it is not attached again.
//
// The fake createShadowRootUi is copied from the editor builder gate test (WXT's `mountUi`: `append: 'last'` is
// `anchor.append(root)`, and `remove` is `shadowHost.remove()` after onRemove). It does not call onMount: what gets
// rendered is checked by readMeterTab.render.test.tsx (here, only that onMount renders ReadMeterTab is checked, with
// the React root replaced by a fake).
//
// **What this does not prove:** that it attaches there in the real console and looks like a tab (height, font, color);
// that the console keeps the bar in exactly this shape; whether the bar is redrawn when leaving Firestore and coming
// back or when switching databases (could not be measured; all we see here is that it attaches even after a redraw);
// how the console's tab pagination treats our tab when the tab row overflows. The DOM here is a model reduced from what
// was measured.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

type FakeShadow = {
  name: string
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

const TAB = 'firexport-firestore-read-meter-tab'

let shadows: FakeShadow[]

function lastShadow(): FakeShadow {
  const shadow = shadows.at(-1)

  if (!shadow) {
    throw new Error(`no shadow named ${TAB}`)
  }

  return shadow
}

function calls(): any[] {
  return mocks.createShadowRootUi.mock.calls.map((call) => call[1]).filter((options) => options.name === TAB)
}

/** Like the real one, creates a host with the tag `name` and, on mount, inserts it at the **end** of the anchor. */
function fakeShadow(options: any): FakeShadow {
  const shadowHost = document.createElement(options.name)

  const shadow: FakeShadow = {
    name: options.name,
    shadowHost,
    mount: vi.fn(() => {
      const anchor = options.anchor instanceof Element ? options.anchor : null

      if (anchor === null) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append !== 'last') {
        throw new Error(`this fake only imitates append: 'last' (received: ${String(options.append)})`)
      }

      anchor.append(shadowHost)
    }),
    remove: vi.fn(() => {
      shadowHost.remove()
    }),
  }

  shadows.push(shadow)

  return shadow
}

let ctx: any

const PROJECT = 'https://console.firebase.google.com/project/firexport-test'
const DATA = `${PROJECT}/firestore/databases/-default-/data`
const DATA_DEEP = `${PROJECT}/firestore/databases/-default-/data/~2Ffx_types~2Ft01_string`
const QUERY_VIEW = `${PROJECT}/firestore/databases/-default-/data/~2Fbigcoll?view=query-view&scopeType=collection&scopeName=%2Fbigcoll`
const RULES = `${PROJECT}/firestore/databases/-default-/rules`
const ENTERPRISE_SECURITY = `${PROJECT}/firestore/databases/enerprise-mode/security/rules`
const INDEXES = `${PROJECT}/firestore/databases/-default-/indexes`
const USAGE = `${PROJECT}/firestore/databases/-default-/usage`
const OTHER_DATABASE = `${PROJECT}/firestore/databases/enter-mongo/data`
const MULTI_ACCOUNT =
  'https://console.firebase.google.com/u/1/project/firexport-test/firestore/databases/-default-/data'
const AUTH_USERS = `${PROJECT}/authentication/users`
const AUTH_PROVIDERS = `${PROJECT}/authentication/providers`
const DATABASE_LIST = `${PROJECT}/firestore/databases`
const FIRESTORE_ROOT = `${PROJECT}/firestore`
const OVERVIEW = `${PROJECT}/overview`

/**
 * The tab bar, reduced from what was measured. Every call gives new elements, so it serves as "a bar the console
 * redrew".
 */
function barHtml(labels = ['데이터', '규칙', '색인', '재해 복구', '사용량', '쿼리 통계']) {
  return (
    '<fire-feature-bar><h2 class="fire-feature-bar-title">Cloud Firestore</h2><fire-feature-bar-tabs><div>' +
    '<nav class="mat-mdc-tab-nav-bar" role="tablist"><div class="mat-mdc-tab-link-container"><div class="mat-mdc-tab-list">' +
    '<div class="mat-mdc-tab-links">' +
    labels.map((label) => `<a class="mat-mdc-tab-link">${label}</a>`).join('') +
    '</div></div></div></nav></div></fire-feature-bar-tabs></fire-feature-bar>'
  )
}

function tabLinks(): Element {
  const element = document.querySelector('fire-feature-bar-tabs nav.mat-mdc-tab-nav-bar .mat-mdc-tab-links')

  if (!element) {
    throw new Error('no tab links')
  }

  return element
}

function hostCount() {
  return document.querySelectorAll(TAB).length
}

function url(href: string) {
  return new URL(href)
}

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const module = await import('../entrypoints/app.content/firestore/checkAndRender')

  return module.checkAndRenderFirestoreReadMeterTab
}

type Gate = Awaited<ReturnType<typeof loadIsolated>>

/**
 * Moves the URL and calls the gate. The gate does not wait for the loop, so this lets the first tick (including
 * createShadowRootUi) run.
 */
async function visit(gate: Gate, href: string, from: string | null = null) {
  setUrl(href)
  await gate(from === null ? null : url(from), url(href), ctx)
  await vi.advanceTimersByTimeAsync(0)
}

async function tick(times = 1) {
  await vi.advanceTimersByTimeAsync(500 * times)
}

beforeEach(() => {
  vi.useFakeTimers()

  ctx = { isInvalid: false }
  shadows = []
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeShadow(options))
})

afterEach(async () => {
  setUrl(OVERVIEW)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('isFirestoreDatabasePage', () => {
  it.each([DATA, DATA_DEEP, QUERY_VIEW, RULES, ENTERPRISE_SECURITY, INDEXES, USAGE, OTHER_DATABASE, MULTI_ACCOUNT])(
    'is a subpage of a Firestore database: %s',
    async (href) => {
      const { isFirestoreDatabasePage } = await import('../entrypoints/app.content/firestore/checkAndRender')

      expect(isFirestoreDatabasePage(url(href))).toBe(true)
    },
  )

  it.each([
    AUTH_USERS,
    AUTH_PROVIDERS,
    DATABASE_LIST,
    `${DATABASE_LIST}/`,
    FIRESTORE_ROOT,
    OVERVIEW,
    'https://example.com/project/p/firestore/databases/-default-/data',
    'https://console.firebase.google.com/project//firestore/databases/-default-/data',
  ])('is not: %s', async (href) => {
    const { isFirestoreDatabasePage } = await import('../entrypoints/app.content/firestore/checkAndRender')

    expect(isFirestoreDatabasePage(url(href))).toBe(false)
  })
})

describe('checkAndRenderFirestoreReadMeterTab', () => {
  describe('attaches at the end of the tab bar on a Firestore database page', () => {
    it.each([
      ['Data tab (Panel view)', DATA],
      ['query builder', QUERY_VIEW],
      ['Rules tab', RULES],
      ['Security tab of Enterprise', ENTERPRISE_SECURITY],
      ['Indexes tab', INDEXES],
      ['Usage tab', USAGE],
    ])('%s', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, href)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(calls()[0]).toMatchObject({ name: TAB, position: 'inline', append: 'last' })
      // The anchor is not a selector but **the element of that moment**.
      expect(calls()[0].anchor).toBe(tabLinks())

      // After "Query insights", as the last child of the tab list.
      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
      expect(lastShadow().shadowHost.previousElementSibling?.textContent).toBe('쿼리 통계')
      expect(hostCount()).toBe(1)
    })

    it('attaches on the next tick when the bar is drawn after the gate was called', async () => {
      const gate = await loadIsolated()

      await visit(gate, DATA)
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

      document.body.innerHTML = barHtml()
      await tick()

      expect(hostCount()).toBe(1)
      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
    })

    // Review of 2026-09-26. The Material tab bar measures whether it overflows only when its own tabs are added, when
    // the size or text of the nav changes, or when the window size changes. Our host is none of the three, so at a
    // width where the nav could not grow any further, the tab was cut off without arrows. After attaching, we fire one
    // window resize event. Whether the arrows really appear is not proven here (there is no Material): only that the
    // event goes out once on attaching.
    it('fires one window resize event after attaching, and no more on later ticks', async () => {
      const gate = await loadIsolated()
      const onResize = vi.fn()
      window.addEventListener('resize', onResize)

      try {
        document.body.innerHTML = barHtml()

        await visit(gate, DATA)
        expect(onResize).toHaveBeenCalledTimes(1)
        expect(hostCount()).toBe(1)

        await tick(4)
        expect(onResize).toHaveBeenCalledTimes(1)
      } finally {
        window.removeEventListener('resize', onResize)
      }
    })

    it('onMount renders ReadMeterTab', async () => {
      const created: { render: ReturnType<typeof vi.fn>; unmount: ReturnType<typeof vi.fn> }[] = []

      vi.doMock('react-dom/client', () => ({
        createRoot: () => {
          const root = { render: vi.fn(), unmount: vi.fn() }
          created.push(root)
          return root
        },
      }))

      try {
        const gate = await loadIsolated()
        document.body.innerHTML = barHtml()

        await visit(gate, DATA)

        const mounted = calls()[0].onMount(document.createElement('div'))
        const element = created[0]?.render.mock.calls[0]?.[0]

        expect(created).toHaveLength(1)
        expect(element.type.name).toBe('ReadMeterTab')

        calls()[0].onRemove(mounted)
        expect(created[0]?.unmount).toHaveBeenCalledTimes(1)
      } finally {
        vi.doUnmock('react-dom/client')
      }
    })
  })

  describe('does not attach outside a Firestore database page, even with the same bar DOM', () => {
    it.each([
      ['Authentication users', AUTH_USERS],
      ['Authentication sign-in method', AUTH_PROVIDERS],
      ['Firestore database list', DATABASE_LIST],
      ['project overview', OVERVIEW],
    ])('%s', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml(['사용자', '로그인 방법', '템플릿', '사용량', '설정'])

      await visit(gate, href)
      await tick(2)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount()).toBe(0)
      // It does not start a loop either.
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('does not attach again once attached: the bar stays the same when the tab changes (measured)', () => {
    it('there is one host, still the first one, after more ticks and after URL changes inside Firestore', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      await tick(4)
      await visit(gate, DATA_DEEP, DATA)
      await visit(gate, RULES, DATA_DEEP)
      await tick(4)
      await visit(gate, INDEXES, RULES)
      await tick(4)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(lastShadow().remove).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('runs one loop and does not attach twice when the gate is called repeatedly', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      setUrl(DATA)
      await gate(null, url(DATA), ctx)
      await gate(url(DATA), url(DATA), ctx)
      await gate(url(DATA), url(DATA), ctx)
      await vi.advanceTimersByTimeAsync(0)
      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('the gate does not wait for the loop', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()
      setUrl(DATA)

      let settled = false
      const promise = gate(null, url(DATA), ctx).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)

      await promise
    })
  })

  describe('attaches again to the new bar when the console redraws the bar', () => {
    it('removes the old one (including its React root) and attaches at the end of the new bar when the whole bar is redrawn', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      const old = lastShadow()

      document.body.innerHTML = barHtml()
      expect(old.shadowHost.isConnected).toBe(false)

      setUrl(OTHER_DATABASE)
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(tabLinks())
      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('asks the anchor whether it is already attached: attaches to the new bar even with an old host left next to it, and there is one tab', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      const old = lastShadow()

      // The console drew the new bar in front and has not removed the old one yet, so the old host is still connected
      // to the document.
      document.body.insertAdjacentHTML('afterbegin', barHtml())
      expect(old.shadowHost.isConnected).toBe(true)
      await tick()

      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(tabLinks())
      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })

    it('removes the host when the bar is gone and the host is detached, even before a new bar comes, and the loop keeps running', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      const old = lastShadow()

      document.body.innerHTML = ''
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      document.body.innerHTML = barHtml()
      await tick()

      expect(calls()).toHaveLength(2)
      expect(hostCount()).toBe(1)
    })
  })

  describe('removes it and stops after leaving Firestore', () => {
    it('removes it at once when the gate is called with the URL being navigated to, and the loop exits on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      // Authentication uses the same bar: the tab is removed even if the bar stays as it is.
      await visit(gate, AUTH_USERS, DATA)

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
      expect(hostCount()).toBe(0)
    })

    it('the loop removes it and stops by itself when only the URL changes before the gate is called', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)

      setUrl(AUTH_USERS)
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop stops and removes it when the content script context is invalidated', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)

      ctx.isInvalid = true
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop starts again and attaches after leaving and coming back', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      await visit(gate, AUTH_USERS, DATA)
      await tick()

      await visit(gate, RULES, AUTH_USERS)

      expect(calls()).toHaveLength(2)
      expect(hostCount()).toBe(1)
      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
    })
  })

  describe('the check again right before mounting (regression)', () => {
    function holdNextShadow() {
      let release!: () => void

      mocks.createShadowRootUi.mockImplementationOnce(async (_ctx: unknown, options: unknown) => {
        await new Promise<void>((resolve) => {
          release = resolve
        })

        return fakeShadow(options)
      })

      return () => release()
    }

    it('calls remove without mounting when Firestore was left while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()
      const release = holdNextShadow()

      await visit(gate, DATA)

      setUrl(AUTH_USERS)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(lastShadow().mount).not.toHaveBeenCalled()
      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
    })

    it('does not mount when that bar was thrown away while waiting for createShadowRootUi, and attaches to the new bar on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()
      const release = holdNextShadow()

      await visit(gate, DATA)

      document.body.innerHTML = barHtml()
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)

      await tick()

      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })
  })

  // Decided 2026-09-27: the tab can be hidden with the button in the header of the meter page
  // (READ_METER_TAB_HIDDEN_KEY in utils/readMeter.ts). It is there to keep the console less cluttered, not to close off
  // the way in: the meter button in the toolbar popup is always there (popup.render.test.tsx).
  describe('does not attach when the user has hidden it (regression)', () => {
    it('never attaches on any tick when the console is opened with the tab hidden, so it does not flash and disappear', async () => {
      await browser.storage.local.set({ readMeterTabHidden: true })
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      await tick(3)

      expect(calls()).toHaveLength(0)
      expect(hostCount()).toBe(0)
    })

    it('an attached tab is removed on the next tick after hiding, and attaches again without a reload after undoing that', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)
      expect(hostCount()).toBe(1)

      await browser.storage.local.set({ readMeterTabHidden: true })
      await tick()

      expect(hostCount()).toBe(0)
      expect(shadows[0]?.remove).toHaveBeenCalled()

      await browser.storage.local.remove('readMeterTabHidden')
      await tick()

      expect(hostCount()).toBe(1)
      expect(tabLinks().lastElementChild).toBe(lastShadow().shadowHost)
    })

    it('a value other than true is not hidden: a value that could not be read does not count as hidden', async () => {
      await browser.storage.local.set({ readMeterTabHidden: 'yes' })
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      await visit(gate, DATA)

      expect(hostCount()).toBe(1)
    })

    it('does not mount when it was hidden while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      let release: () => void = () => {}
      mocks.createShadowRootUi.mockImplementationOnce(async (_ctx: unknown, options: unknown) => {
        await new Promise<void>((resolve) => {
          release = resolve
        })

        return fakeShadow(options)
      })

      setUrl(DATA)
      await gate(null, url(DATA), ctx)
      await vi.advanceTimersByTimeAsync(0)

      await browser.storage.local.set({ readMeterTabHidden: true })
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(lastShadow().mount).not.toHaveBeenCalled()
      expect(lastShadow().remove).toHaveBeenCalled()
      expect(hostCount()).toBe(0)
    })
  })

  describe('failure', () => {
    it('the gate does not throw when createShadowRootUi throws, and it attaches on the next URL change', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const gate = await loadIsolated()
      document.body.innerHTML = barHtml()

      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        throw new Error('boom')
      })

      setUrl(DATA)
      await expect(gate(null, url(DATA), ctx)).resolves.toBeUndefined()
      await vi.advanceTimersByTimeAsync(0)

      expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))

      await visit(gate, RULES, DATA)
      await tick()

      expect(hostCount()).toBe(1)
    })
  })
})
