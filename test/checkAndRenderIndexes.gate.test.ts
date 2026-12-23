/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_EXEMPTION_ROWS, DEFAULT_INDEX_ROWS, featureBarHtml, indexesPageHtml } from './helpers/indexesPage'

// **This is a regression test.** The gate that attaches Export to Firestore > Indexes
// (checkAndRenderFirestoreIndexesApp, 2026-09-30, the eleventh). It has the same shape as the rules gate
// (checkAndRenderRules.gate.test.ts): while the URL is the indexes page, it looks at the place every 500ms and attaches
// our host if it is not there. This is the spec of a new behavior, so all of it is regression.
//
// What is specific to this gate (measured 2026-09-30, Chrome 154, `firexport-test`, English and Korean consoles):
//  - The place is the **last child** of the action row of **the card of the table on screen** (`append: 'last'`). For
//    manual it is `composite-container fire-card-action-bar > .fire-card-action-bar` (after "Add index"), for automatic
//    it is `f7e-exemptions-list fire-card-action-bar .table-actions` (after "Add exemption"). **The first version
//    attached to the row of the manual/automatic toggle.** Enterprise databases (Native and MongoDB compatible) have
//    neither that toggle nor that row, so Export did not appear at all (seen in the real console the same day). It
//    attaches neither to the toggle row nor to the title row of the exemptions card (`fire-canvas-bar.card-level`).
//  - **The host lives inside the card.** When manual ↔ automatic is switched, the console throws the card away and the
//    host is detached with it. The tick takes the detached host down, including its React root, and attaches a new one
//    to the other card. There is always exactly one host.
//  - **The empty state has no Export.** The card of the empty state has no action row (that table has nothing to
//    export). Once an index is created and the table is drawn, the next tick attaches it.
//  - The URL is `…/databases/{db}/indexes` (manual) and what is below it (`/indexes/automatic`, automatic).
//  - **The read meter tab is attached on the same page too** (the eighth gate, at the end of the tab row). The two
//    gates are put on one registry to see that neither attaches to the other's place and that each attaches exactly one
//    in its own place (the last describe).
//
// The fake createShadowRootUi is copied from the rules gate test (WXT's `mountUi`: `append: 'last'` is
// `anchor.append(root)`).
//
// **What this does not prove:** that it looks like a button next to the console's buttons in that row of the real
// console (height, spacing, pill shape); that the console really throws the card away on manual ↔ automatic (if it only
// hid it, the old host would stay attached; for that case too, all we see here is that there is one host); whether the
// action row is redrawn when the table's page is turned.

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

const HOST = 'firexport-firestore-indexes-app'
const METER_TAB = 'firexport-firestore-read-meter-tab'

let shadows: FakeShadow[]

function lastShadow(name = HOST): FakeShadow {
  const shadow = shadows.filter((candidate) => candidate.name === name).at(-1)

  if (!shadow) {
    throw new Error(`no shadow named ${name}`)
  }

  return shadow
}

function calls(name = HOST): any[] {
  return mocks.createShadowRootUi.mock.calls.map((call) => call[1]).filter((options) => options.name === name)
}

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
const INDEXES = `${PROJECT}/firestore/databases/-default-/indexes`
const INDEXES_HL = `${INDEXES}?hl=ko`
const AUTOMATIC = `${INDEXES}/automatic?selectedTab=automatic`
const INDEXES_MULTI_ACCOUNT =
  'https://console.firebase.google.com/u/1/project/firexport-test/firestore/databases/-default-/indexes'
const INDEXES_NAMED = `${PROJECT}/firestore/databases/enerprise-mode/indexes`
const RULES = `${PROJECT}/firestore/databases/-default-/security/rules`
const DATA = `${PROJECT}/firestore/databases/-default-/data`
const DATABASES = `${PROJECT}/firestore/databases`
const AUTH_USERS = `${PROJECT}/authentication/users`
const OVERVIEW = `${PROJECT}/overview`

function hostCount(name = HOST): number {
  return document.querySelectorAll(name).length
}

/** The place for manual: the action row of the composite indexes card (the row that holds "Add index"). */
function compositeBar(): Element {
  const found = document.querySelector('composite-container fire-card-action-bar > .fire-card-action-bar')

  if (!found) {
    throw new Error('no composite action bar')
  }

  return found
}

/** The place for automatic: the `.table-actions` of the exemptions card (the box that holds "Add exemption"). */
function exemptionActions(): Element {
  const found = document.querySelector('f7e-exemptions-list fire-card-action-bar .table-actions')

  if (!found) {
    throw new Error('no exemption table actions')
  }

  return found
}

/**
 * The row of the manual/automatic toggle, which was the place in the first version. Now it is somewhere we do not
 * attach.
 */
function toggleBar(): Element | null {
  return (
    document.querySelector('indexes mat-button-toggle.single-field-toggle')?.closest('.fire-canvas-bar-container') ??
    null
  )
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

  const module = await import('../entrypoints/app.content/indexes/checkAndRender')

  return module.checkAndRenderFirestoreIndexesApp
}

type Gate = Awaited<ReturnType<typeof loadIsolated>>

async function visit(gate: Gate, href: string, from: string | null = null) {
  setUrl(href)
  await gate(from === null ? null : url(from), url(href), ctx)
  await vi.advanceTimersByTimeAsync(0)
}

async function tick(times = 1) {
  await vi.advanceTimersByTimeAsync(500 * times)
}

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

const COMPOSITE_PAGE = () => indexesPageHtml({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
const AUTOMATIC_PAGE = () => indexesPageHtml({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })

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

describe('isFirestoreIndexesPage', () => {
  it.each([INDEXES, INDEXES_HL, AUTOMATIC, INDEXES_MULTI_ACCOUNT, INDEXES_NAMED, `${INDEXES}/`])(
    'is the Firestore indexes page: %s',
    async (href) => {
      const { isFirestoreIndexesPage } = await import('../entrypoints/app.content/indexes/checkAndRender')

      expect(isFirestoreIndexesPage(url(href))).toBe(true)
    },
  )

  it.each([
    DATA,
    `${DATA}/~2Findexes`,
    RULES,
    DATABASES,
    AUTH_USERS,
    OVERVIEW,
    `${PROJECT}/firestore/databases/-default-/indexesX`,
    `${PROJECT}/firestore/databases//indexes`,
    `${PROJECT}/firestore/indexes`,
    `${PROJECT}/datastore/databases/-default-/indexes`,
    'https://console.firebase.google.com/project//firestore/databases/-default-/indexes',
    'https://console.firebase.google.com/firestore/databases/-default-/indexes',
    'https://example.com/project/p/firestore/databases/-default-/indexes',
    'https://console.cloud.google.com/project/p/firestore/databases/-default-/indexes',
  ])('is not: %s', async (href) => {
    const { isFirestoreIndexesPage } = await import('../entrypoints/app.content/indexes/checkAndRender')

    expect(isFirestoreIndexesPage(url(href))).toBe(false)
  })
})

describe('checkAndRenderFirestoreIndexesApp', () => {
  describe('attaches at the end of the action row of the card of the table on screen, on the indexes page', () => {
    it("manual: one after 'Add index' of the composite indexes card, and none in the toggle row", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)

      expect(calls()).toHaveLength(1)
      expect(calls()[0]).toMatchObject({ name: HOST, position: 'inline', append: 'last' })
      // The anchor is not a selector but **the element of that moment**.
      expect(calls()[0].anchor).toBe(compositeBar())

      const host = lastShadow().shadowHost

      expect(host.parentElement).toBe(compositeBar())
      expect(compositeBar().lastElementChild).toBe(host)
      expect(host.previousElementSibling?.textContent).toBe('Add index')
      expect(toggleBar()?.querySelector(HOST)).toBeNull()
      expect(hostCount()).toBe(1)
    })

    it("automatic: after 'Add exemption' inside the `.table-actions` of the exemptions card, and neither in the card's title row nor in the toggle row", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = AUTOMATIC_PAGE()

      await visit(gate, AUTOMATIC)

      const host = lastShadow().shadowHost

      expect(calls()[0].anchor).toBe(exemptionActions())
      expect(exemptionActions().lastElementChild).toBe(host)
      expect(host.previousElementSibling?.textContent).toBe('Add exemption')
      expect(document.querySelector('f7e-exemptions-list fire-canvas-bar.card-level')?.querySelector(HOST)).toBeNull()
      expect(toggleBar()?.querySelector(HOST)).toBeNull()
      expect(hostCount()).toBe(1)
    })

    // Seen in the real console 2026-09-30: the indexes page of an Enterprise database has neither the manual/automatic
    // toggle nor `fire-canvas-bar`. The anchor of the first version was missing there, so Export did not appear at all.
    it.each([
      ['Enterprise Native', { enterprise: true }, INDEXES_NAMED],
      ['MongoDB compatible', { mongo: true }, `${PROJECT}/firestore/databases/enter-mongo/indexes`],
    ] as const)('%s: attaches on a page without the toggle row too', async (_label, database, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = indexesPageHtml({
        view: 'composite',
        ...database,
        rows: [{ collectionGroup: 'fx_bson', fields: [['sku', 'asc']], id: 'E1' }],
      })

      expect(document.querySelector('mat-button-toggle')).toBeNull()
      expect(document.querySelector('fire-canvas-bar')).toBeNull()

      await visit(gate, href)

      expect(calls()).toHaveLength(1)
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it.each([
      ['language parameter (?hl=ko)', INDEXES_HL],
      ['multi-account prefix (/u/1/)', INDEXES_MULTI_ACCOUNT],
      ['named database', INDEXES_NAMED],
    ])('%s is the indexes page too', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, href)

      expect(calls()).toHaveLength(1)
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)
    })

    it('attaches on the next tick when the page is drawn after the gate was called', async () => {
      const gate = await loadIsolated()

      await visit(gate, INDEXES)
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(1)

      document.body.innerHTML = COMPOSITE_PAGE()
      await tick()

      expect(hostCount()).toBe(1)
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)
    })

    it('onMount renders FirestoreIndexesApp, and onRemove unmounts that root', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)

      expect(mocks.roots).toHaveLength(1)
      // When everything is turned off in the popup, the whole host is hidden (2026-12-20, ui/Feature.tsx).
      expect(mocks.roots[0]?.element.type.name).toBe('FeatureHost')
      expect(mocks.roots[0]?.element.props.features).toEqual(['firestore/rules-indexes/export'])
      expect(mocks.roots[0]?.element.props.children.type.name).toBe('FirestoreIndexesApp')
      expect(lastShadow().shadowHost.querySelector('#root')).not.toBeNull()

      await visit(gate, RULES, INDEXES)

      expect(mocks.roots[0]?.unmount).toHaveBeenCalledTimes(1)
    })
  })

  describe('does not attach when the place is missing', () => {
    it.each([
      [
        'empty state of manual (no composite indexes, so no action row)',
        () => indexesPageHtml({ view: 'composite', rows: [] }),
      ],
      ['empty state of automatic (no exemptions)', () => indexesPageHtml({ view: 'field_overrides', rows: [] })],
      [
        'only the toggle row is there and the card is not drawn yet',
        () =>
          '<indexes><fire-canvas-bar><div class="fire-canvas-bar-container"><mat-button-toggle class="single-field-toggle"></mat-button-toggle></div></fire-canvas-bar></indexes>',
      ],
      [
        'the exemptions card has only its title row',
        () =>
          '<indexes><f7e-exemptions-list><fire-canvas-bar class="card-level"><div class="fire-canvas-bar-container">Exemptions</div></fire-canvas-bar></f7e-exemptions-list></indexes>',
      ],
      [
        'the only action row is outside the index cards (a card of another screen is left over)',
        () =>
          '<fire-rules-card><fire-card-action-bar><div class="fire-card-action-bar"></div></fire-card-action-bar></fire-rules-card>',
      ],
      [
        'the action row of the exemptions card has no `.table-actions`',
        () =>
          '<indexes><f7e-exemptions-list><fire-card-action-bar><div class="fire-card-action-bar"></div></fire-card-action-bar></f7e-exemptions-list></indexes>',
      ],
    ])('%s', async (_label, html) => {
      const gate = await loadIsolated()
      document.body.innerHTML = html()

      await visit(gate, INDEXES)
      await tick(3)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount()).toBe(0)
      // The loop keeps running: it attaches once the place appears.
      expect(vi.getTimerCount()).toBe(1)
    })

    it('attaches on the next tick when the state was empty and an index is created and the table drawn', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = indexesPageHtml({ view: 'composite', rows: [] })

      await visit(gate, INDEXES)
      await tick(2)
      expect(hostCount()).toBe(0)

      document.body.innerHTML = COMPOSITE_PAGE()
      await tick()

      expect(hostCount()).toBe(1)
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)
    })

    it('removes the detached host and does not attach again when the table becomes the empty state (the last index was deleted)', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      const old = lastShadow()

      document.body.innerHTML = indexesPageHtml({ view: 'composite', rows: [] })
      await tick(2)

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(1)
      expect(hostCount()).toBe(0)
    })
  })

  describe('does not attach again once attached', () => {
    it('there is one host, still the first one, after more ticks and after a change of only the URL (?hl=) with the same card', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      await tick(4)
      await visit(gate, INDEXES_HL, INDEXES)
      await tick(4)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(lastShadow().remove).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('keeps the host when the table turns its page and the rows change (same card, same action row)', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)

      const tbody = document.querySelector('composite-container table.indexes-table tbody') as Element
      tbody.innerHTML = '<tr class="data-row"><td class="cdk-column-collectionId"> next page </td></tr>'
      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(lastShadow().remove).not.toHaveBeenCalled()
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)
    })

    it('runs one loop and does not attach twice when the gate is called repeatedly', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      setUrl(INDEXES)
      await gate(null, url(INDEXES), ctx)
      await gate(url(INDEXES), url(INDEXES), ctx)
      await gate(url(INDEXES), url(INDEXES), ctx)
      await vi.advanceTimersByTimeAsync(0)
      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('the gate does not wait for the loop', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()
      setUrl(INDEXES)

      let settled = false
      const promise = gate(null, url(INDEXES), ctx).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)

      await promise
    })
  })

  // The host lives inside the card. When manual ↔ automatic is switched, the console throws that card away (the toggle
  // row stays) and the host is detached with it.
  describe('attaches again to the other card when manual ↔ automatic is switched', () => {
    /** What the console does: it leaves the toggle row and replaces only the card. */
    function switchCard(html: string) {
      const next = document.createElement('div')
      next.innerHTML = html

      const current = document.querySelector('indexes > div.indexes') as Element
      const cards = next.querySelector('indexes > div.indexes > div:last-child') as Element

      current.lastElementChild?.replaceWith(cards)
    }

    it('manual → automatic: takes the detached old host down, including its React root, and attaches a new one at the end of the `.table-actions` of the exemptions card', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      const old = lastShadow()
      const bar = toggleBar()

      switchCard(AUTOMATIC_PAGE())
      expect(old.shadowHost.isConnected).toBe(false)
      // The toggle row is the same: only the card changed.
      expect(toggleBar()).toBe(bar)

      await visit(gate, AUTOMATIC, INDEXES)
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(exemptionActions())
      expect(exemptionActions().lastElementChild).toBe(lastShadow().shadowHost)
      expect(mocks.roots).toHaveLength(2)
      expect(mocks.roots[1]?.unmount).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
    })

    it('automatic → manual → automatic: every switch unmounts the old root and attaches one to that card', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = AUTOMATIC_PAGE()

      await visit(gate, AUTOMATIC)
      expect(exemptionActions().lastElementChild).toBe(lastShadow().shadowHost)

      switchCard(COMPOSITE_PAGE())
      await visit(gate, INDEXES, AUTOMATIC)
      await tick()
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)

      switchCard(AUTOMATIC_PAGE())
      await visit(gate, AUTOMATIC, INDEXES)
      await tick()
      expect(exemptionActions().lastElementChild).toBe(lastShadow().shadowHost)

      expect(calls()).toHaveLength(3)
      expect(mocks.roots.map((root) => root.unmount.mock.calls.length)).toEqual([1, 1, 0])
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('the tick follows when only the card changes without a URL notification (the console changed the screen first)', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)

      switchCard(AUTOMATIC_PAGE())
      await tick()

      expect(exemptionActions().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('manual → the empty state of automatic: removes the old host and does not attach, since there are no exemptions', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      const old = lastShadow()

      switchCard(indexesPageHtml({ view: 'field_overrides', rows: [] }))
      await visit(gate, AUTOMATIC, INDEXES)
      await tick(2)

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('moves to the side the toggle selects when the console keeps the old card and shows both cards (in the middle of a switch), with one host', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      const old = lastShadow()

      // The exemptions card is drawn next to the composite indexes card, and the toggle points at automatic.
      const next = document.createElement('div')
      next.innerHTML = AUTOMATIC_PAGE()
      document.querySelector('indexes > div.indexes')?.append(next.querySelector('f7e-exemptions-list') as Element)
      document.querySelector('.single-field-toggle')?.classList.add('mat-button-toggle-checked')
      expect(old.shadowHost.isConnected).toBe(true)

      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(exemptionActions().lastElementChild).toBe(lastShadow().shadowHost)
      expect(compositeBar().querySelector(HOST)).toBeNull()
      expect(hostCount()).toBe(1)
    })
  })

  describe('attaches again to the new row when the console redraws the card', () => {
    it('removes the old one (including its React root) and attaches at the end of the new row when the same screen is redrawn as a whole', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      const old = lastShadow()

      document.body.innerHTML = COMPOSITE_PAGE()
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(compositeBar())
      expect(compositeBar().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('asks the anchor whether it is already attached: attaches to the new row even with an old host left next to the new card, and there is one host', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      const old = lastShadow()

      document.body.insertAdjacentHTML('afterbegin', COMPOSITE_PAGE())
      expect(old.shadowHost.isConnected).toBe(true)
      await tick()

      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(compositeBar())
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })
  })

  describe('removes it and stops after leaving the indexes page', () => {
    it('removes it at once when the gate is called with the URL being navigated to, and the loop exits on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)
      await visit(gate, DATA, INDEXES)

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
      expect(calls()).toHaveLength(1)
    })

    it('the loop removes it and stops by itself when only the URL changes before the gate is called', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)

      setUrl(RULES)
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop stops and removes it when the content script context is invalidated', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()

      await visit(gate, INDEXES)

      ctx.isInvalid = true
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('the check again right before mounting', () => {
    it('calls remove without mounting when the indexes page was left while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()
      const release = holdNextShadow()

      await visit(gate, INDEXES)

      setUrl(DATA)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(lastShadow().mount).not.toHaveBeenCalled()
      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
    })

    it('does not mount when that card was thrown away while waiting for createShadowRootUi (manual → automatic), and attaches to the new card on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()
      const release = holdNextShadow()

      await visit(gate, INDEXES)

      document.body.innerHTML = AUTOMATIC_PAGE()
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)

      await tick()

      expect(exemptionActions().lastElementChild).toBe(lastShadow().shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('does not mount when a host appeared in that row while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = COMPOSITE_PAGE()
      const release = holdNextShadow()

      await visit(gate, INDEXES)

      compositeBar().append(document.createElement(HOST))
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })
  })

  it('the gate does not throw when createShadowRootUi throws, and it attaches on the next URL change', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const gate = await loadIsolated()
    document.body.innerHTML = COMPOSITE_PAGE()

    mocks.createShadowRootUi.mockImplementationOnce(async () => {
      throw new Error('boom')
    })

    setUrl(INDEXES)
    await expect(gate(null, url(INDEXES), ctx)).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(0)

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
    expect(hostCount()).toBe(0)

    await visit(gate, INDEXES_HL, INDEXES)
    await tick()

    expect(hostCount()).toBe(1)
  })
})

describe('attaches only in its own place on the same page as the read meter tab gate and the rules gate', () => {
  async function loadAll() {
    vi.resetModules()

    const indexes = await import('../entrypoints/app.content/indexes/checkAndRender')
    const rules = await import('../entrypoints/app.content/rules/checkAndRender')
    const firestore = await import('../entrypoints/app.content/firestore/checkAndRender')

    return {
      indexesGate: indexes.checkAndRenderFirestoreIndexesApp,
      rulesGate: rules.checkAndRenderFirestoreRulesApp,
      meterGate: firestore.checkAndRenderFirestoreReadMeterTab,
    }
  }

  async function visitAll(gates: Awaited<ReturnType<typeof loadAll>>, href: string, from: string | null = null) {
    setUrl(href)
    const oldUrl = from === null ? null : url(from)
    await Promise.all([
      gates.meterGate(oldUrl, url(href), ctx),
      gates.rulesGate(oldUrl, url(href), ctx),
      gates.indexesGate(oldUrl, url(href), ctx),
    ])
    await vi.advanceTimersByTimeAsync(0)
  }

  it('indexes page: one meter tab at the end of the tab row and one Export at the end of the action row of the composite indexes card, with two loops (the rules gate does not run)', async () => {
    const gates = await loadAll()
    document.body.innerHTML = featureBarHtml() + COMPOSITE_PAGE()

    await visitAll(gates, INDEXES)
    await tick(2)

    expect(calls(METER_TAB)).toHaveLength(1)
    expect(calls(HOST)).toHaveLength(1)
    expect(calls('firexport-firestore-rules-app')).toHaveLength(0)
    expect(hostCount(METER_TAB)).toBe(1)
    expect(hostCount(HOST)).toBe(1)
    expect(document.querySelector(METER_TAB)?.closest('fire-feature-bar-tabs')).not.toBeNull()
    expect(document.querySelector(HOST)?.parentElement).toBe(compositeBar())
    expect(compositeBar().querySelector(METER_TAB)).toBeNull()
    expect(document.querySelector('fire-feature-bar')?.querySelector(HOST)).toBeNull()
    expect(vi.getTimerCount()).toBe(2)
  })

  it('data page: no Export even with the indexes DOM left over, only the meter tab', async () => {
    const gates = await loadAll()
    document.body.innerHTML = featureBarHtml() + COMPOSITE_PAGE()

    await visitAll(gates, DATA)
    await tick(2)

    expect(calls(HOST)).toHaveLength(0)
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(1)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('indexes → rules → indexes: the meter tab stays the same single one, and there is one Export only on indexes', async () => {
    const gates = await loadAll()
    document.body.innerHTML = featureBarHtml() + COMPOSITE_PAGE()

    await visitAll(gates, INDEXES)
    expect(hostCount(HOST)).toBe(1)

    await visitAll(gates, RULES, INDEXES)
    await tick()
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(1)

    // The console redraws the indexes page.
    document.body.querySelector('indexes')?.remove()
    document.body.insertAdjacentHTML('beforeend', COMPOSITE_PAGE())

    await visitAll(gates, INDEXES, RULES)
    await tick()
    expect(hostCount(HOST)).toBe(1)
    expect(hostCount(METER_TAB)).toBe(1)
    expect(calls(METER_TAB)).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(2)
  })

  it('Authentication page: neither attaches and there is no loop, even with the indexes DOM and the tab bar DOM left over', async () => {
    const gates = await loadAll()
    document.body.innerHTML = featureBarHtml(['Users', 'Sign-in method']) + COMPOSITE_PAGE()

    await visitAll(gates, AUTH_USERS)
    await tick(2)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
