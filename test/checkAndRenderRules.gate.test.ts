/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { actionBarHtml, rulesActionBar, rulesCardHtml } from './helpers/rulesPage'

// **This is a regression test.** The gate that attaches Export to Firestore > Rules (checkAndRenderFirestoreRulesApp,
// 2026-09-30, the tenth). It has the same shape as the Authentication gate (checkAndRenderAuthUsers.gate.test.ts):
// while the URL is the rules page, it looks at the place every 500ms and attaches our host if it is not there. This is
// the spec of a new behavior, so all of it is regression.
//
// What is specific to this gate (measured 2026-09-30, Chrome 154, `firexport-test`, English and Korean consoles):
//  - The place is the **last child** (`append: 'last'`) of the action row in the header of the right side (the editor
//    side) of the rules card (`fire-rules-card fire-card-action-bar > .fire-card-action-bar`). With the latest version
//    the row holds only the back button for narrow screens; with unpublished edits we come after Publish and Discard;
//    with an old version selected we come, in DOM order, after the console's `version-options`. What pushes it to the
//    right is `margin-left: auto` in style.scss.
//  - **The `version-options` of an old version is out of flow (absolute, right 0), so on screen it is in the same place
//    as ours** (they overlapped in the real console the same day: Export lay under "Compare to latest", and our More
//    button covered the delete icon). On every tick the gate measures that box and sets `margin-right` on the `#root`
//    inside the shadow (the describe 'steps aside for the version-options of an old version'; its layout imitates the
//    measured boxes).
//  - **With unpublished edits the row gets a color theme** (`.is-active`). In the real console (dark), that background
//    was the same color as the fill of our button, so the shape of the button disappeared. On the same tick the gate
//    looks at that row and adds or removes `data-bar-active` on the `#root` inside the shadow; the stylesheet sees it
//    and draws the button with only an outline (the describe 'draws only an outline in the row of unpublished edits';
//    the look itself is checked by exportHosts.style.test.ts in the compiled stylesheet).
//  - The URL is `…/databases/{db}/security/rules`, and `…/databases/{db}/rules`, which the meter tab gate test used, is
//    accepted too.
//  - **The read meter tab is attached on the same page too** (the eighth gate, at the end of the tab row). The two
//    gates are put on one registry to see that neither attaches to the other's place and that each attaches exactly one
//    in its own place (the describe 'attaches only in its own place on the same page as the read meter tab gate').
//
// The fake createShadowRootUi is copied from the Authentication gate test (WXT's `mountUi`: `append: 'last'` is
// `anchor.append(root)`, and `remove` is `shadowHost.remove()` after onRemove). `react-dom/client` is replaced with a
// fake root, so only what gets rendered and whether the old root was unmounted are checked.
//
// **What this does not prove:** that it looks like a button at the right end of that row in the real console (height,
// spacing); that the `margin-right` of `#root` moves the button by that much in a real layout (happy-dom does no
// layout; the furthest this went is measuring the same calculation put by hand into the shadow in the real console);
// whether the console redraws the row when the version or the database changes (all we see here is that it attaches
// even after a redraw). The DOM here is a model reduced from what was measured (helpers/rulesPage.ts).

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  roots: [] as { element: any; render: ReturnType<typeof vi.fn>; unmount: ReturnType<typeof vi.fn> }[],
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('react-dom/client', async () => {
  const { vi: hoistedVi } = await import('vitest')

  return {
    createRoot: () => {
      const root = {
        element: undefined as any,
        render: hoistedVi.fn((element: unknown) => {
          root.element = element
        }),
        unmount: hoistedVi.fn(),
      }

      mocks.roots.push(root)

      return root
    },
  }
})

type FakeShadow = {
  name: string
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  mounted: () => { root: (typeof mocks.roots)[number] } | undefined
}

const HOST = 'firexport-firestore-rules-app'
const METER_TAB = 'firexport-firestore-read-meter-tab'

let shadows: FakeShadow[]

function shadowsNamed(name: string): FakeShadow[] {
  return shadows.filter((shadow) => shadow.name === name)
}

function lastShadow(name = HOST): FakeShadow {
  const shadow = shadowsNamed(name).at(-1)

  if (!shadow) {
    throw new Error(`no shadow named ${name}`)
  }

  return shadow
}

function calls(name = HOST): any[] {
  return mocks.createShadowRootUi.mock.calls.map((call) => call[1]).filter((options) => options.name === name)
}

/**
 * Creates a host with the `name` tag like the real one. On mount it is inserted by WXT's placement rules and then
 * onMount is called; on remove, onRemove is called.
 */
function fakeShadow(options: any): FakeShadow {
  const shadowHost = document.createElement(options.name)
  let mounted: any

  const shadow: FakeShadow = {
    name: options.name,
    shadowHost,
    mount: vi.fn(() => {
      const anchor = options.anchor instanceof Element ? options.anchor : null

      if (anchor === null) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append === 'last') {
        anchor.append(shadowHost)
      } else if (options.append === 'before') {
        anchor.parentElement?.insertBefore(shadowHost, anchor)
      } else {
        throw new Error(`this fake only imitates append: 'last' | 'before' (received: ${String(options.append)})`)
      }

      const container = document.createElement('div')
      shadowHost.append(container)
      mounted = options.onMount(container, null, shadowHost)
    }),
    remove: vi.fn(() => {
      options.onRemove?.(mounted)
      shadowHost.remove()
    }),
    mounted: () => mounted,
  }

  shadows.push(shadow)

  return shadow
}

let ctx: any

const PROJECT = 'https://console.firebase.google.com/project/firexport-test'
const RULES = `${PROJECT}/firestore/databases/-default-/security/rules`
const RULES_HL = `${RULES}?hl=en`
const RULES_MULTI_ACCOUNT =
  'https://console.firebase.google.com/u/1/project/firexport-test/firestore/databases/-default-/security/rules'
const RULES_NAMED = `${PROJECT}/firestore/databases/enerprise-mode/security/rules`
const RULES_SHORT = `${PROJECT}/firestore/databases/-default-/rules`
const DATA = `${PROJECT}/firestore/databases/-default-/data`
const INDEXES = `${PROJECT}/firestore/databases/-default-/indexes`
const DATABASES = `${PROJECT}/firestore/databases`
const AUTH_USERS = `${PROJECT}/authentication/users`
const OVERVIEW = `${PROJECT}/overview`

/** The tab bar of the meter tab gate test. The rules page has the same bar (measured). */
function barHtml(labels = ['Data', 'Rules', 'Indexes', 'Disaster Recovery', 'Usage', 'Query insights']): string {
  return (
    '<fire-feature-bar><h2 class="fire-feature-bar-title">Cloud Firestore</h2><fire-feature-bar-tabs><div>' +
    '<nav class="mat-mdc-tab-nav-bar" role="tablist"><div class="mat-mdc-tab-link-container"><div class="mat-mdc-tab-list">' +
    '<div class="mat-mdc-tab-links">' +
    labels.map((label) => `<a class="mat-mdc-tab-link">${label}</a>`).join('') +
    '</div></div></div></nav></div></fire-feature-bar-tabs></fire-feature-bar>'
  )
}

function hostCount(name = HOST): number {
  return document.querySelectorAll(name).length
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

  const module = await import('../entrypoints/app.content/rules/checkAndRender')

  return module.checkAndRenderFirestoreRulesApp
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

/** Holds the next createShadowRootUi: it returns the fake shadow only once the returned function is called. */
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

beforeEach(() => {
  vi.useFakeTimers()

  ctx = { isInvalid: false }
  shadows = []
  mocks.roots.length = 0
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeShadow(options))
})

afterEach(async () => {
  setUrl(OVERVIEW)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('isFirestoreRulesPage', () => {
  it.each([RULES, RULES_HL, RULES_MULTI_ACCOUNT, RULES_NAMED, RULES_SHORT])(
    'is the Firestore rules page: %s',
    async (href) => {
      const { isFirestoreRulesPage } = await import('../entrypoints/app.content/rules/checkAndRender')

      expect(isFirestoreRulesPage(url(href))).toBe(true)
    },
  )

  it.each([
    DATA,
    `${DATA}/~2Frules`,
    INDEXES,
    DATABASES,
    AUTH_USERS,
    OVERVIEW,
    `${PROJECT}/firestore/databases/-default-/security`,
    `${PROJECT}/firestore/databases/-default-/security/rulesX`,
    `${PROJECT}/firestore/databases/-default-/rulesX`,
    `${PROJECT}/firestore/databases//security/rules`,
    `${PROJECT}/firestore/rules`,
    `${PROJECT}/storage/-default-/rules`,
    'https://console.firebase.google.com/project//firestore/databases/-default-/security/rules',
    'https://console.firebase.google.com/firestore/databases/-default-/security/rules',
    'https://example.com/project/p/firestore/databases/-default-/security/rules',
    'https://console.cloud.google.com/project/p/firestore/databases/-default-/security/rules',
  ])('is not: %s', async (href) => {
    const { isFirestoreRulesPage } = await import('../entrypoints/app.content/rules/checkAndRender')

    expect(isFirestoreRulesPage(url(href))).toBe(false)
  })
})

describe('checkAndRenderFirestoreRulesApp', () => {
  describe('attaches as the last child of the action row on the rules page', () => {
    it('latest version: one at the end of the row (after the back button for narrow screens)', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)

      expect(calls()).toHaveLength(1)
      expect(calls()[0]).toMatchObject({ name: HOST, position: 'inline', append: 'last' })
      // The anchor is not a selector but **the element of that moment**.
      expect(calls()[0].anchor).toBe(rulesActionBar())

      const host = lastShadow().shadowHost

      expect(host.parentElement).toBe(rulesActionBar())
      expect(rulesActionBar().lastElementChild).toBe(host)
      expect(host.previousElementSibling?.classList.contains('fire-narrow-only')).toBe(true)
      expect(host.closest('fire-rules-card .minor-container')).not.toBeNull()
      expect(hostCount()).toBe(1)
    })

    it("unpublished edits: after the console's Publish and Discard", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml({ state: 'draft' })

      await visit(gate, RULES)

      const host = lastShadow().shadowHost

      expect(rulesActionBar().lastElementChild).toBe(host)
      expect(host.previousElementSibling?.classList.contains('discard-button')).toBe(true)
      expect(hostCount()).toBe(1)
    })

    it("an old version is selected: after the console's version-options (Compare to latest and delete)", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml({ state: 'older', editor: { doc: 'x', readOnly: true } })

      await visit(gate, RULES)

      const host = lastShadow().shadowHost

      expect(rulesActionBar().lastElementChild).toBe(host)
      expect(host.previousElementSibling?.classList.contains('version-options')).toBe(true)
    })

    it.each([
      ['language parameter (?hl=en)', RULES_HL],
      ['multi-account prefix (/u/1/)', RULES_MULTI_ACCOUNT],
      ['named database', RULES_NAMED],
      ['short path (/rules)', RULES_SHORT],
    ])('%s is the rules page too', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, href)

      expect(calls()).toHaveLength(1)
      expect(rulesActionBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('attaches on the next tick when the card is drawn after the gate was called', async () => {
      const gate = await loadIsolated()

      await visit(gate, RULES)
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      // The loop is running.
      expect(vi.getTimerCount()).toBe(1)

      document.body.innerHTML = rulesCardHtml()
      await tick()

      expect(hostCount()).toBe(1)
      expect(rulesActionBar().lastElementChild).toBe(lastShadow().shadowHost)
    })

    it('onMount renders FirestoreRulesApp, and onRemove unmounts that root', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)

      expect(mocks.roots).toHaveLength(1)
      // When everything is turned off in the popup, the whole host is hidden (2026-12-20, ui/Feature.tsx).
      expect(mocks.roots[0]?.element.type.name).toBe('FeatureHost')
      expect(mocks.roots[0]?.element.props.features).toEqual(['firestore/rules-indexes/export'])
      expect(mocks.roots[0]?.element.props.children.type.name).toBe('FirestoreRulesApp')
      expect(mocks.roots[0]?.render).toHaveBeenCalledTimes(1)
      expect(lastShadow().shadowHost.querySelector('#root')).not.toBeNull()

      await visit(gate, INDEXES, RULES)

      expect(mocks.roots[0]?.unmount).toHaveBeenCalledTimes(1)
    })
  })

  describe('does not attach when the place is missing', () => {
    it.each([
      [
        'no rules card (only an action row)',
        '<fire-card-action-bar><div class="fire-card-action-bar"></div></fire-card-action-bar>',
      ],
      ['the rules card has no action row', '<fire-rules-card><div class="code-container"></div></fire-rules-card>'],
      [
        'only the outer element of the row is there, without a .fire-card-action-bar directly below it',
        '<fire-rules-card><fire-card-action-bar><div><div class="fire-card-action-bar"></div></div></fire-card-action-bar></fire-rules-card>',
      ],
    ])('%s', async (_label, html) => {
      const gate = await loadIsolated()
      document.body.innerHTML = html

      await visit(gate, RULES)
      await tick(3)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount()).toBe(0)
      // The loop keeps running, waiting for the place.
      expect(vi.getTimerCount()).toBe(1)
    })
  })

  describe('does not attach again once attached', () => {
    it('there is one host, still the first one, after more ticks and after URL changes inside the rules page', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      await tick(4)
      await visit(gate, RULES_HL, RULES)
      await tick(4)
      await visit(gate, RULES, RULES_HL)
      await tick(4)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(lastShadow().remove).not.toHaveBeenCalled()
      expect(mocks.roots[0]?.unmount).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('runs one loop and does not attach twice when the gate is called repeatedly', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      setUrl(RULES)
      await gate(null, url(RULES), ctx)
      await gate(url(RULES), url(RULES), ctx)
      await gate(url(RULES), url(RULES), ctx)
      await vi.advanceTimersByTimeAsync(0)
      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it("our host stays the same single one when the version changes and the console's children of the row change (latest → old version)", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      const host = lastShadow().shadowHost

      // The console puts version-options inside the same row element, before our host.
      host.insertAdjacentHTML('beforebegin', '<div class="version-options"><button>Compare to latest</button></div>')
      await tick(2)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
      expect(host.isConnected).toBe(true)
    })

    it('the gate does not wait for the loop', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()
      setUrl(RULES)

      let settled = false
      const promise = gate(null, url(RULES), ctx).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)

      await promise
    })
  })

  describe('attaches again to the new row when the console redraws the card', () => {
    it('removes the old one (including its React root) and attaches at the end of the new row when the whole card is redrawn', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      const old = lastShadow()

      document.body.innerHTML = rulesCardHtml({ state: 'draft' })
      expect(old.shadowHost.isConnected).toBe(false)

      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(rulesActionBar())
      expect(rulesActionBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(lastShadow().mounted()?.root.unmount).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
    })

    it('asks the anchor whether it is already attached: attaches to the new row even with an old host left next to the new card, and there is one host', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      const old = lastShadow()

      // The console drew the new card in front and has not removed the old one yet: the old host is still in the
      // document.
      document.body.insertAdjacentHTML('afterbegin', rulesCardHtml())
      expect(old.shadowHost.isConnected).toBe(true)
      await tick()

      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(rulesActionBar())
      expect(rulesActionBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })

    it('removes the host when the row is gone and the host is detached, even before a new row comes, and the loop keeps running', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      const old = lastShadow()

      document.body.innerHTML = ''
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      document.body.innerHTML = rulesCardHtml()
      await tick()

      expect(calls()).toHaveLength(2)
      expect(hostCount()).toBe(1)
    })
  })

  describe('removes it and stops after leaving the rules page', () => {
    it('removes it at once when the gate is called with the URL being navigated to, and the loop exits on the next tick, even if the card is still there', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      await visit(gate, DATA, RULES)

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
      expect(hostCount()).toBe(0)
      expect(calls()).toHaveLength(1)
    })

    it('the loop removes it and stops by itself when only the URL changes before the gate is called', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)

      setUrl(INDEXES)
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop stops and removes it when the content script context is invalidated', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)

      ctx.isInvalid = true
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop starts again and attaches after leaving and coming back', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      await visit(gate, RULES)
      await visit(gate, DATA, RULES)
      await tick()

      await visit(gate, RULES, DATA)

      expect(calls()).toHaveLength(2)
      expect(hostCount()).toBe(1)
      expect(rulesActionBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(vi.getTimerCount()).toBe(1)
    })
  })

  describe('the check again right before mounting', () => {
    it('calls remove without mounting when the rules page was left while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()
      const release = holdNextShadow()

      await visit(gate, RULES)

      setUrl(DATA)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(lastShadow().mount).not.toHaveBeenCalled()
      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
      expect(hostCount()).toBe(0)
    })

    it('does not mount when that row was thrown away while waiting for createShadowRootUi, and attaches to the new row on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()
      const release = holdNextShadow()

      await visit(gate, RULES)

      document.body.innerHTML = rulesCardHtml()
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)

      await tick()

      expect(rulesActionBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('does not mount when a host appeared in that row while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()
      const release = holdNextShadow()

      await visit(gate, RULES)

      rulesActionBar().append(document.createElement(HOST))
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })
  })

  describe('failure', () => {
    it('the gate does not throw when createShadowRootUi throws, and it attaches on the next URL change', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const gate = await loadIsolated()
      document.body.innerHTML = rulesCardHtml()

      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        throw new Error('boom')
      })

      setUrl(RULES)
      await expect(gate(null, url(RULES), ctx)).resolves.toBeUndefined()
      await vi.advanceTimersByTimeAsync(0)

      expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
      expect(hostCount()).toBe(0)

      await visit(gate, RULES_HL, RULES)
      await tick()

      expect(hostCount()).toBe(1)
    })
  })
})

// Measured 2026-09-30 (1440px, Korean, the screen with an old version selected): the action row is [578,262,780,57]
// (`position: relative`, padding `0 8px 0 16px`), the console's `div.version-options` is
// `position: absolute; right: 0; top: 8px`, so [1178,270,180,40], and our host, with `margin-left: auto`, was at
// [1174,272,176,36], so they overlapped almost completely. By `elementFromPoint`, the center of Export was the
// console's "Compare to latest", and the center of the console's delete icon was our More button. After the fix,
// `#root` gets a `margin-right` that reaches the left edge of that box + 8px.
describe('steps aside for the version-options of an old version', () => {
  /** The right edge of the row's padding box, which `version-options` with `right: 0` touches. */
  const BAR_RIGHT = 1358
  /**
   * The right edge of the row's content box (8px padding), which the host with `margin-left: auto` touches. The right
   * edge stays here even when the host gets wider.
   */
  const HOST_RIGHT = 1350
  /** The width of our buttons (Export + More). */
  const CONTROL_WIDTH = 176

  let layout: { optionsWidth: number; inFlow: boolean }
  let boxes: { mockRestore: () => void } | undefined

  function rootOf(host: Element): HTMLElement {
    const root = host.querySelector<HTMLElement>('#root')

    if (!root) {
      throw new Error('no #root in the host')
    }

    return root
  }

  beforeEach(() => {
    layout = { optionsWidth: 180, inFlow: false }

    // happy-dom does no layout (everything is 0×0), so this imitates only the measured boxes. The width of the host is
    // the buttons + the margin-right of `#root`, and its right edge is always the end of the row (so the measured value
    // does not shift because of our own margin).
    boxes = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.localName === HOST) {
        const margin = Number.parseFloat(this.querySelector<HTMLElement>('#root')?.style.marginRight || '0')
        const width = CONTROL_WIDTH + margin

        return new DOMRect(HOST_RIGHT - width, 272, width, 36)
      }

      if (this.classList.contains('version-options')) {
        // The empty box of the compare screen is 0×0 (measured: a point at the right edge).
        if (this.childElementCount === 0) {
          return new DOMRect(BAR_RIGHT, 270, 0, 0)
        }

        return layout.inFlow
          ? new DOMRect(594, 270, layout.optionsWidth, 40)
          : new DOMRect(BAR_RIGHT - layout.optionsWidth, 270, layout.optionsWidth, 40)
      }

      return new DOMRect(0, 0, 0, 0)
    })
  })

  afterEach(() => {
    boxes?.mockRestore()
    boxes = undefined
  })

  function versionOptions(): HTMLElement {
    const holder = document.createElement('div')
    holder.innerHTML = actionBarHtml('older')

    return holder.querySelector('.version-options') as HTMLElement
  }

  it.each([
    ['Korean (180px)', 180, '180px'],
    ['English (205px)', 205, '205px'],
  ])(
    'old version, %s: gives #root a right margin that clears the left edge of that box by 8px on the very tick that attaches it',
    async (_label, width, expected) => {
      const gate = await loadIsolated()
      layout.optionsWidth = width
      document.body.innerHTML = rulesCardHtml({ state: 'older', editor: { doc: 'x', readOnly: true } })

      await visit(gate, RULES)

      const host = lastShadow().shadowHost
      const options = rulesActionBar().querySelector('.version-options') as Element

      expect(rootOf(host).style.marginRight).toBe(expected)
      // The right edge of the button (the right edge of the host − the margin) is 8px to the left of the left edge of
      // that box, so they do not overlap.
      expect(HOST_RIGHT - Number.parseFloat(expected)).toBe(options.getBoundingClientRect().left - 8)
      // The host's box cannot be changed from outside (`all: initial !important` in the shadow stylesheet), so it is
      // given no inline style.
      expect(host.getAttribute('style')).toBeNull()

      // The value is the same on the next ticks (our margin does not shift the measured value).
      await tick(2)
      expect(rootOf(host).style.marginRight).toBe(expected)
      expect(hostCount()).toBe(1)
    },
  )

  it.each([['latest'], ['draft']] as const)('%s: adds no margin when that box is missing', async (state) => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state })

    await visit(gate, RULES)
    await tick()

    expect(rootOf(lastShadow().shadowHost).style.marginRight).toBe('')
  })

  it('compare screen: adds no margin because that box is 0×0', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state: 'compare' })

    await visit(gate, RULES)
    await tick()

    expect(rulesActionBar().querySelector('.version-options')).not.toBeNull()
    expect(rootOf(lastShadow().shadowHost).style.marginRight).toBe('')
  })

  it('latest → old version → compare → latest: adds and removes the margin on the next tick as the console adds and removes that box', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml()

    await visit(gate, RULES)

    const host = lastShadow().shadowHost
    expect(rootOf(host).style.marginRight).toBe('')

    // An old version was selected: the console puts that box before our host (the row stays the same).
    const options = versionOptions()
    rulesActionBar().insertBefore(options, host)
    await tick()
    expect(rootOf(host).style.marginRight).toBe('180px')

    // Compare screen: the box becomes empty and 0×0.
    options.innerHTML = ''
    await tick()
    expect(rootOf(host).style.marginRight).toBe('')

    options.remove()
    await tick()
    expect(rootOf(host).style.marginRight).toBe('')
    // Nothing was attached again in the meantime.
    expect(calls()).toHaveLength(1)
    expect(hostCount()).toBe(1)
  })

  it('adds no margin when that box is in flow and does not reach our right edge (the day the console changes its layout)', async () => {
    const gate = await loadIsolated()
    layout.inFlow = true
    document.body.innerHTML = rulesCardHtml({ state: 'older', editor: { doc: 'x', readOnly: true } })

    await visit(gate, RULES)
    await tick()

    expect(rootOf(lastShadow().shadowHost).style.marginRight).toBe('')
  })

  it('moves the #root of the new host when the console redraws the row and it attaches again', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state: 'older', editor: { doc: 'x', readOnly: true } })

    await visit(gate, RULES)
    const first = lastShadow().shadowHost

    document.body.innerHTML = rulesCardHtml({ state: 'older', editor: { doc: 'x', readOnly: true } })
    await tick()

    const second = lastShadow().shadowHost

    expect(second).not.toBe(first)
    expect(second.isConnected).toBe(true)
    expect(rootOf(second).style.marginRight).toBe('180px')
    expect(hostCount()).toBe(1)
  })
})

// Seen in the real console 2026-09-30 (dark): with unpublished edits the action row becomes `.is-active` and its
// background is `rgb(124, 172, 248)`, the same color as the fill of our button, so the shape of the button disappeared.
// To draw it like the console's Discard button (transparent + an inner 1px outline), the gate looks at that row and
// marks the `#root` inside the shadow. The outline itself is the stylesheet's job (exportHosts.style.test.ts).
describe('draws only an outline in the row of unpublished edits', () => {
  const ATTRIBUTE = 'data-bar-active'

  function rootOf(host: Element): HTMLElement {
    const root = host.querySelector<HTMLElement>('#root')

    if (!root) {
      throw new Error('no #root in the host')
    }

    return root
  }

  /**
   * What the console does: when the editor is edited, it turns the row into `.is-active` and adds Publish and Discard.
   * Publishing or discarding undoes that. The row (our anchor) stays the same.
   */
  function setDraft(on: boolean) {
    const bar = rulesActionBar()

    bar.parentElement?.classList.toggle('is-active', on)
    bar.classList.toggle('colorful-theme-container', on)
    bar.classList.toggle('on-grey-theme-container', !on)
  }

  it('marks #root on the very tick that attaches it, on a screen with unpublished edits', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state: 'draft' })

    // Checks that the model has the measured nesting: `.is-active` is on the `fire-card-action-bar` element (the
    // grandparent of the host).
    expect(rulesActionBar().parentElement?.matches('fire-card-action-bar.is-active')).toBe(true)

    await visit(gate, RULES)

    const host = lastShadow().shadowHost

    expect(host.parentElement?.parentElement?.matches('fire-card-action-bar.is-active')).toBe(true)
    expect(rootOf(host).hasAttribute(ATTRIBUTE)).toBe(true)
    // The host's box cannot be changed from outside (`all: initial !important` in the shadow stylesheet), so nothing is
    // set on the host.
    expect(host.getAttributeNames()).toEqual([])
  })

  it('does the same when `.is-active` is on the inner div (our anchor)', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = `<fire-rules-card>${actionBarHtml('draft', { activeOn: 'inner' })}</fire-rules-card>`

    expect(rulesActionBar().classList.contains('is-active')).toBe(true)
    expect(rulesActionBar().parentElement?.classList.contains('is-active')).toBe(false)

    await visit(gate, RULES)

    expect(rootOf(lastShadow().shadowHost).hasAttribute(ATTRIBUTE)).toBe(true)
  })

  it.each([
    ['latest', {}],
    ['older', { editor: { doc: 'x', readOnly: true } }],
    ['compare', {}],
  ] as const)('%s: no mark in a row without the color theme (the button stays filled)', async (state, options) => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state, ...options })

    await visit(gate, RULES)
    await tick()

    expect(rootOf(lastShadow().shadowHost).hasAttribute(ATTRIBUTE)).toBe(false)
  })

  it('latest → edited → published: adds and removes the mark on the next tick as the console changes the row, without attaching again', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml()

    await visit(gate, RULES)

    const host = lastShadow().shadowHost
    expect(rootOf(host).hasAttribute(ATTRIBUTE)).toBe(false)

    setDraft(true)
    // Nothing changes before the tick runs, so it is up to half a second late.
    expect(rootOf(host).hasAttribute(ATTRIBUTE)).toBe(false)
    await tick()
    expect(rootOf(host).hasAttribute(ATTRIBUTE)).toBe(true)

    await tick(2)
    expect(rootOf(host).hasAttribute(ATTRIBUTE)).toBe(true)

    setDraft(false)
    await tick()
    expect(rootOf(host).hasAttribute(ATTRIBUTE)).toBe(false)

    expect(calls()).toHaveLength(1)
    expect(hostCount()).toBe(1)
    expect(lastShadow().shadowHost).toBe(host)
  })

  it('does not look at an `.is-active` outside the rules card (another row)', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = `<fire-card-action-bar class="is-active"><div class="fire-card-action-bar"></div></fire-card-action-bar>${rulesCardHtml()}`

    await visit(gate, RULES)
    await tick()

    expect(rootOf(lastShadow().shadowHost).hasAttribute(ATTRIBUTE)).toBe(false)
  })

  it('marks the #root of the new host when the console redraws the row and it attaches again', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state: 'draft' })

    await visit(gate, RULES)
    const first = lastShadow().shadowHost

    document.body.innerHTML = rulesCardHtml({ state: 'draft' })
    await tick()

    const second = lastShadow().shadowHost

    expect(second).not.toBe(first)
    expect(rootOf(second).hasAttribute(ATTRIBUTE)).toBe(true)
    expect(hostCount()).toBe(1)
  })

  it("lives together with the margin that steps aside for an old version: neither clears the other's", async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = rulesCardHtml({ state: 'draft' })

    await visit(gate, RULES)

    const root = rootOf(lastShadow().shadowHost)

    expect(root.hasAttribute(ATTRIBUTE)).toBe(true)
    // The row of unpublished edits has no `version-options`, so there is no margin.
    expect(root.style.marginRight).toBe('')

    await tick(2)

    expect(root.hasAttribute(ATTRIBUTE)).toBe(true)
    expect(root.style.marginRight).toBe('')
  })
})

describe('attaches only in its own place on the same page as the read meter tab gate', () => {
  async function loadBoth() {
    vi.resetModules()

    const rules = await import('../entrypoints/app.content/rules/checkAndRender')
    const firestore = await import('../entrypoints/app.content/firestore/checkAndRender')

    return {
      rulesGate: rules.checkAndRenderFirestoreRulesApp,
      meterGate: firestore.checkAndRenderFirestoreReadMeterTab,
    }
  }

  async function visitBoth(gates: Awaited<ReturnType<typeof loadBoth>>, href: string, from: string | null = null) {
    setUrl(href)
    const oldUrl = from === null ? null : url(from)
    await Promise.all([gates.meterGate(oldUrl, url(href), ctx), gates.rulesGate(oldUrl, url(href), ctx)])
    await vi.advanceTimersByTimeAsync(0)
  }

  it('rules page: one meter tab at the end of the tab row and one Export at the end of the action row of the rules card, with two loops', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml() + rulesCardHtml()

    await visitBoth(gates, RULES)
    await tick(2)

    expect(calls(METER_TAB)).toHaveLength(1)
    expect(calls(HOST)).toHaveLength(1)
    expect(hostCount(METER_TAB)).toBe(1)
    expect(hostCount(HOST)).toBe(1)
    expect(document.querySelector(METER_TAB)?.closest('fire-feature-bar-tabs')).not.toBeNull()
    expect(document.querySelector(HOST)?.parentElement).toBe(rulesActionBar())
    expect(rulesActionBar().querySelector(METER_TAB)).toBeNull()
    expect(vi.getTimerCount()).toBe(2)
  })

  it('data page: no Export even with the rules card DOM left over, only the meter tab', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml() + rulesCardHtml()

    await visitBoth(gates, DATA)
    await tick(2)

    expect(calls(HOST)).toHaveLength(0)
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(1)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('rules → indexes → rules: the meter tab stays the same single one, and there is one Export only on rules', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml() + rulesCardHtml()

    await visitBoth(gates, RULES)
    expect(hostCount(HOST)).toBe(1)
    expect(hostCount(METER_TAB)).toBe(1)

    await visitBoth(gates, INDEXES, RULES)
    await tick()
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(1)

    // The console redraws the rules card (the card is a new one after switching tabs).
    document.body.querySelector('fire-rules-card')?.remove()
    document.body.insertAdjacentHTML('beforeend', rulesCardHtml())

    await visitBoth(gates, RULES, INDEXES)
    await tick()
    expect(hostCount(HOST)).toBe(1)
    expect(hostCount(METER_TAB)).toBe(1)
    expect(calls(METER_TAB)).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(2)
  })

  it('Authentication page: neither attaches and there is no loop, even with the rules card and the tab bar DOM left over', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml(['Users', 'Sign-in method']) + rulesCardHtml()

    await visitBoth(gates, AUTH_USERS)
    await tick(2)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

// Checks the shape of the row that the helper draws: whether the model the gate tests rely on has the same nesting as
// what was measured.
describe('the model: three states of the action row', () => {
  it.each(['latest', 'draft', 'older'] as const)(
    '%s is `fire-card-action-bar > div.fire-card-action-bar` too',
    (state) => {
      document.body.innerHTML = `<fire-rules-card>${actionBarHtml(state)}</fire-rules-card>`

      expect(rulesActionBar().tagName.toLowerCase()).toBe('div')
    },
  )

  it('draft: Publish and Discard are direct children of that row, and `.is-active` is on the row element (the parent of that div)', () => {
    document.body.innerHTML = `<fire-rules-card>${actionBarHtml('draft')}</fire-rules-card>`

    expect(rulesActionBar().querySelector(':scope > .publish-button')).not.toBeNull()
    expect(rulesActionBar().querySelector(':scope > .discard-button')).not.toBeNull()
    expect(rulesActionBar().classList.contains('colorful-theme-container')).toBe(true)
    expect(rulesActionBar().parentElement?.classList.contains('is-active')).toBe(true)
  })
})
