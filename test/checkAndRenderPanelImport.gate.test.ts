/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { fakeShadowRootUi } from './helpers/importDialog'
import type { FakeShadow } from './helpers/importDialog'
import { DATABASE_PANEL, collectionPanel, documentPanels, setUrl } from './helpers/panelView'

// **This is a regression test.** The gate that attaches the import icon to collections in Panel view
// (checkAndRenderFirestorePanelImport, 2026-10-12, the twelfth gate): the specification of new behavior. It is the same
// 500ms loop as the read meter tab and editor builder gates, and it follows the rules of the panel control gate (copy,
// go to).
//
// What it pins:
//  - In a build whose manifest has no `identity` it does nothing (`hasGoogleApiPermission`).
//  - The options: `mode: 'closed'`, `position: 'inline'`, the anchor is **the 'Add document' host of that collection
//    panel** (`f7e-panel-add-data-button[data-test-id="add-document-button"]`, not the 'Start collection' or 'Add
//    field' row of another panel), `append: 'after'` (the sibling after that host, not **inside** the host that has the
//    console's click and auxclick listeners).
//  - With a deep path, one for each ancestor collection panel.
//  - **It does not attach if the screen does not show that exact path** (going back changes only the URL). Once the
//    screen matches, it attaches on the next tick.
//  - If the console redraws the row and the icon is detached, it attaches again. On the same screen it is not created
//    again.
//  - It removes the icon of a path that is no longer in the URL's list. On leaving the data tab (Panel view) it removes
//    all of them and stops the loop. **It does not remove the dialog.**
//  - It checks again after waiting for `createShadowRootUi`.
//  - It mirrors the hover of the console's row in `data-row-hover` on our host (2026-10-13): mouseenter and mouseleave
//    of the anchor, detached on removal and when the anchor changes (even when only the row is replaced in place and
//    the host is still right after it; then the host stays and only the listeners move).
//
// The fake createShadowRootUi is the one in test/helpers/importDialog.tsx (WXT's `mountUi`: `append: 'after'` is
// `anchor.after(host)`). onMount is not called: panelImport.render.test.tsx covers what is drawn (here the React root
// is replaced with a fake, and only what is passed to it is checked).
//
// **What this does not prove:** whether a host of height 0 leaves the layout alone in the real console, whether the
// button sits at the right end of the 'Add document' row, when that row is redrawn (we could not measure it), and
// whether the closed shadow root is really invisible to the page. The DOM here is a reduced model of what was observed
// (test/helpers/panelView.ts).

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

const NAME = 'firexport-firestore-panel-import'
const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'
const USERS_DOC = `${BASE}/~2Fusers~2Fu1`
const DEEP = `${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`
const QUERY_VIEW = `${BASE}/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers`
const RULES = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/rules'
const OVERVIEW = 'https://console.firebase.google.com/project/demo/overview'

const USERS = DATABASE_PANEL + collectionPanel('users') + documentPanels('u1')
const DEEP_HTML =
  DATABASE_PANEL +
  collectionPanel('fx_parent') +
  documentPanels('pa') +
  collectionPanel('fx_group') +
  documentPanels('pa_g1')

let shadows: FakeShadow[]
let ctx: { isInvalid: boolean }

async function loadIsolated() {
  vi.resetModules()

  const module = await import('../entrypoints/app.content/firestore/checkAndRender')

  return module.checkAndRenderFirestorePanelImport
}

type Gate = Awaited<ReturnType<typeof loadIsolated>>

/**
 * Moves the URL and calls the gate. The gate does not wait for the loop, so this lets the first tick (including
 * createShadowRootUi) run through.
 */
async function visit(gate: Gate, href: string) {
  setUrl(href)
  await gate(null, new URL(href), ctx as any)
  await vi.advanceTimersByTimeAsync(0)
}

async function tick(times = 1) {
  await vi.advanceTimersByTimeAsync(500 * times)
}

function withIdentity(permissions: string[] = ['storage', 'identity']) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '1.4.12', permissions } as any)
}

function addDocumentRow(collection: string): Element | null {
  return document.querySelector(
    `f7e-panel[data-collection="${collection}"] > f7e-panel-add-data-button[data-test-id="add-document-button"]`,
  )
}

function hosts(): Element[] {
  return [...document.querySelectorAll(NAME)]
}

function mounted(): FakeShadow[] {
  return shadows.filter((shadow) => shadow.mount.mock.calls.length > 0 && shadow.shadowHost.isConnected)
}

beforeEach(() => {
  vi.useFakeTimers()

  ctx = { isInvalid: false }
  mocks.createShadowRootUi.mockReset()
  shadows = fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
  withIdentity()
})

afterEach(async () => {
  setUrl(OVERVIEW)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('checkAndRenderFirestorePanelImport', () => {
  it('does nothing in a build whose manifest has no identity', async () => {
    withIdentity(['storage'])
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)
    await tick(3)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('stays hidden when getManifest throws', async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockImplementation(() => {
      throw new Error('no manifest')
    })
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('attaches with a closed shadow root as the sibling after the Add document host of that collection panel', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ name: NAME, mode: 'closed', position: 'inline', append: 'after' }),
    )

    const row = addDocumentRow('users')

    expect(shadows[0]?.options.anchor).toBe(row)
    expect(shadows[0]?.mount).toHaveBeenCalledTimes(1)
    // Right after the host that has the console's listeners, not **inside** it. The 'Start collection' and 'Add field'
    // rows of other panels have none.
    expect(row?.nextElementSibling?.localName).toBe(NAME)
    expect(row?.querySelector(NAME)).toBeNull()
    expect(hosts()).toHaveLength(1)
  })

  it('does not create it again on later ticks while the screen stays the same', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)
    await tick(4)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(hosts()).toHaveLength(1)
  })

  it('attaches one per ancestor collection panel for a deep path, each in its own panel', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = DEEP_HTML

    await visit(gate, DEEP)

    expect(shadows.map((shadow) => shadow.options.anchor)).toEqual([
      addDocumentRow('fx_parent'),
      addDocumentRow('fx_group'),
    ])
    expect(mounted()).toHaveLength(2)
  })

  it('does not attach while the screen does not show that exact path, and attaches on the next tick once it does', async () => {
    const gate = await loadIsolated()
    // Going back: the URL is users/u1, the screen is profiles/u1.
    document.body.innerHTML = DATABASE_PANEL + collectionPanel('profiles') + documentPanels('u1')

    await visit(gate, USERS_DOC)
    await tick(2)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

    document.body.innerHTML = USERS
    await tick()

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(shadows[0]?.options.anchor).toBe(addDocumentRow('users'))
  })

  it('removes it when the screen shows another path after it was attached', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    const row = addDocumentRow('users')
    const label = document.querySelector('f7e-panel[data-collection="users"] span.label')

    if (label) {
      label.textContent = ' profiles '
    }

    await tick()

    expect(shadows[0]?.remove).toHaveBeenCalled()
    expect(row?.nextElementSibling?.localName).not.toBe(NAME)
  })

  it('attaches to the new row and unmounts the old one when the console redraws the row and detaches it', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)
    document.body.innerHTML = USERS
    await tick()

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
    expect(shadows[0]?.remove).toHaveBeenCalled()
    expect(shadows[1]?.options.anchor).toBe(addDocumentRow('users'))
    expect(hosts()).toHaveLength(1)
  })

  it('removes the one whose path is no longer in the URL list', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = DEEP_HTML

    await visit(gate, DEEP)
    setUrl(`${BASE}/~2Ffx_parent~2Fpa`)
    await tick()

    expect(shadows[1]?.remove).toHaveBeenCalled()
    expect(shadows[0]?.remove).not.toHaveBeenCalled()
    expect(hosts()).toHaveLength(1)
  })

  it.each([
    ['query builder', QUERY_VIEW],
    ['rules tab', RULES],
    ['another page', OVERVIEW],
  ])(
    'removes all of them and stops the loop on leaving the data tab in Panel view (%s), but not the dialog',
    async (_label, href) => {
      const gate = await loadIsolated()
      const store = await import('../entrypoints/app.content/import/dialogStore')
      document.body.innerHTML = DEEP_HTML

      await visit(gate, DEEP)
      store.showImportRequest({
        kind: 'firestore',
        destination: { projectId: 'demo', databaseId: '(default)', collectionPath: 'fx_parent' },
      })

      await visit(gate, href)
      await tick(3)

      expect(hosts()).toHaveLength(0)
      expect(shadows.every((shadow) => shadow.remove.mock.calls.length > 0)).toBe(true)
      expect(store.getImportDialogState().request).not.toBeNull()

      // The loop has stopped: nothing more is attached even though the same DOM is still there.
      const created = mocks.createShadowRootUi.mock.calls.length
      await tick(3)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(created)
    },
  )

  it('does not attach when Panel view was left while waiting for createShadowRootUi', async () => {
    const gate = await loadIsolated()
    const fake = mocks.createShadowRootUi.getMockImplementation()

    mocks.createShadowRootUi.mockImplementationOnce(async (...args: unknown[]) => {
      setUrl(QUERY_VIEW)
      return fake?.(...args)
    })
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    expect(shadows[0]?.mount).not.toHaveBeenCalled()
    expect(shadows[0]?.remove).toHaveBeenCalled()
    expect(hosts()).toHaveLength(0)
  })

  it('removes them and stops when the context is invalidated', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)
    ctx.isInvalid = true
    await tick(2)

    expect(hosts()).toHaveLength(0)
  })

  // Measured 2026-10-13: on hover of the 'Add document' row the console lays a 6% primary background over the button,
  // and our circle and the cover of the overflowing label (card background) stood out as a block. The gate turns
  // `data-row-hover` on and off **on our host** from the mouseenter and mouseleave of that row (the anchor), and
  // style.scss lays down the same layer. The console's elements are only read. The listeners are detached on removal
  // and when the anchor changes: left in place, they would hold on to the detached old host and pile up on every tick.
  it('mirrors the hover of the console row in data-row-hover on our host without changing any console element', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    const row = addDocumentRow('users')
    const host = shadows[0]?.shadowHost
    const consoleRow = row?.outerHTML

    expect(host?.hasAttribute('data-row-hover')).toBe(false)

    row?.dispatchEvent(new MouseEvent('mouseenter'))
    expect(host?.hasAttribute('data-row-hover')).toBe(true)

    row?.dispatchEvent(new MouseEvent('mouseleave'))
    expect(host?.hasAttribute('data-row-hover')).toBe(false)

    // The listeners are not added twice as the loop runs (on the same screen it does not attach again).
    await tick(3)
    row?.dispatchEvent(new MouseEvent('mouseenter'))
    expect(host?.hasAttribute('data-row-hover')).toBe(true)
    expect(row?.outerHTML).toBe(consoleRow)
  })

  it('detaches the listeners and clears the attribute when the host is removed on leaving Panel view', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    const row = addDocumentRow('users')
    const host = shadows[0]?.shadowHost

    if (!row || !host) {
      throw new Error('not mounted')
    }

    const added = vi.spyOn(row, 'addEventListener')
    const removed = vi.spyOn(row, 'removeEventListener')

    row.dispatchEvent(new MouseEvent('mouseenter'))
    await visit(gate, QUERY_VIEW)

    expect(hosts()).toHaveLength(0)
    expect(host.hasAttribute('data-row-hover')).toBe(false)
    expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(['mouseenter', 'mouseleave'])
    expect(added).not.toHaveBeenCalled()

    // They are detached, so hovering the old row again does not turn on the detached host.
    row.dispatchEvent(new MouseEvent('mouseenter'))
    expect(host.hasAttribute('data-row-hover')).toBe(false)
  })

  it('detaches the listeners from the old row and adds them to the new one when the console redraws the row', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    const oldRow = addDocumentRow('users')
    const oldHost = shadows[0]?.shadowHost

    oldRow?.dispatchEvent(new MouseEvent('mouseenter'))
    document.body.innerHTML = USERS
    await tick()

    const newRow = addDocumentRow('users')
    const newHost = shadows[1]?.shadowHost

    expect(newRow).not.toBe(oldRow)
    expect(oldHost?.hasAttribute('data-row-hover')).toBe(false)

    oldRow?.dispatchEvent(new MouseEvent('mouseenter'))
    expect(oldHost?.hasAttribute('data-row-hover')).toBe(false)
    expect(newHost?.hasAttribute('data-row-hover')).toBe(false)

    newRow?.dispatchEvent(new MouseEvent('mouseenter'))
    expect(newHost?.hasAttribute('data-row-hover')).toBe(true)
  })

  // Found by the second review: when the console redraws **only** the 'Add document' row in place and our host stays
  // right after the new row, the 'already attached?' check asked only about the position, so the listeners stayed on
  // the detached old row. If the mouse was over the row, `data-row-hover` stayed on; if not, the hover of the new row
  // was not mirrored. Whether the real console redraws it that way could not be measured (WXT's `append: 'after'`
  // inserts after the comment nodes that follow the row; inserting a row again before those comments gives this shape).
  it('moves the listeners to the new row when the console redraws only that row in place and our host is still right after it, without creating the host again', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = USERS

    await visit(gate, USERS_DOC)

    const oldRow = addDocumentRow('users')
    const host = shadows[0]?.shadowHost

    if (!oldRow || !host) {
      throw new Error('not mounted')
    }

    // The console replaces the row while the mouse is over it: the old row gets no mouseleave, and the mouse is over
    // the new row.
    oldRow.dispatchEvent(new MouseEvent('mouseenter'))
    const newRow = oldRow.cloneNode(true) as Element
    const matches = newRow.matches.bind(newRow)
    vi.spyOn(newRow, 'matches').mockImplementation((selector: string) => selector === ':hover' || matches(selector))
    oldRow.before(newRow)
    oldRow.remove()
    expect(newRow.nextElementSibling).toBe(host)

    await tick()

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(shadows[0]?.remove).not.toHaveBeenCalled()
    expect(hosts()).toHaveLength(1)
    expect(host.hasAttribute('data-row-hover')).toBe(true)

    // When the mouse leaves the new row it turns off (before the fix it stayed on).
    newRow.dispatchEvent(new MouseEvent('mouseleave'))
    expect(host.hasAttribute('data-row-hover')).toBe(false)

    newRow.dispatchEvent(new MouseEvent('mouseenter'))
    expect(host.hasAttribute('data-row-hover')).toBe(true)
    newRow.dispatchEvent(new MouseEvent('mouseleave'))

    // The old row no longer turns our host on.
    oldRow.dispatchEvent(new MouseEvent('mouseenter'))
    expect(host.hasAttribute('data-row-hover')).toBe(false)

    // Further ticks neither move the listeners again nor add them twice.
    const added = vi.spyOn(newRow, 'addEventListener')
    await tick(3)
    expect(added).not.toHaveBeenCalled()
  })

  it('onMount draws PanelImport with the path and collection ID of that panel', async () => {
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
      document.body.innerHTML = DEEP_HTML

      await visit(gate, DEEP)

      const options = shadows[1]?.options
      const mountedRoot = options.onMount(document.createElement('div'))
      const host = created[0]?.render.mock.calls[0]?.[0]
      const element = host.props.children

      // When turned off in the popup, it is hidden together with its host (2026-12-20, ui/Feature.tsx).
      expect(host.type.name).toBe('FeatureHost')
      expect(host.props.features).toEqual(['firestore/collection/import'])
      expect(element.type.name).toBe('PanelImport')
      expect(element.props).toEqual({ collectionPath: 'fx_parent/pa/fx_group', collectionId: 'fx_group' })

      options.onRemove(mountedRoot)
      expect(created[0]?.unmount).toHaveBeenCalledTimes(1)
    } finally {
      vi.doUnmock('react-dom/client')
    }
  })
})
