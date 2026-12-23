/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The mount gate of checkAndRenderFirestorePanelGoTo. The structure follows checkAndRenderPanelDoc.gate.test.ts,
// because this gate is a twin of that one.
//
// **This is a regression test.** It checks that two traps already hit once with the document controls are not hit here
// either.
//  1. 'Already attached' is remembered by **path**, not by the DOM. When moving, the console draws the panels anew as a
//     whole, but the URL changes first, so asking the DOM would find the old host still alive and skip.
//  2. **When the label on screen and the URL disagree, nothing is attached there.** Taking the user to the wrong
//     collection is a silent data error.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

let shadows: { mount: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }[]

const ctx = { fake: 'content-script-context' } as any

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'

const COLLECTION_ONLY = `${BASE}/~2Fusers`
const DOC_A = `${BASE}/~2Fusers~2Fu1`
const DEEP = `${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`
const QUERY_BUILDER = `${BASE}/~2Fusers?view=query-view`
const RULES_TAB = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/rules'

function collectionPanel(name: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">${name}</span></div>
      <div class="right-container" data-collection="${name}"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header><div class="cdk-virtual-scrollable"></div></f7e-panel>`
}

function documentPanels(documentId: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label">${documentId}</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel><f7e-panel><div class="scroll-container"></div></f7e-panel>`
}

/** The database list panel has an empty header icon in the real console, so it is not taken for a collection. */
const DATABASE_PANEL = `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon></mat-icon><span class="label">(default)</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel>`

const ONE_COLLECTION = DATABASE_PANEL + collectionPanel('users') + documentPanels('u1')
const TWO_COLLECTIONS =
  DATABASE_PANEL +
  collectionPanel('fx_parent') +
  documentPanels('pa') +
  collectionPanel('fx_group') +
  documentPanels('pa_g1')

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const { checkAndRenderFirestorePanelGoTo } = await import('../entrypoints/app.content/firestore/checkAndRender')

  return checkAndRenderFirestorePanelGoTo
}

async function visit(gate: (o: URL | null, n: URL, c: any) => Promise<void>, href: string) {
  setUrl(href)

  const promise = gate(null, new URL(href), ctx)

  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(300)
  await promise
}

function optionsAt(index: number) {
  return mocks.createShadowRootUi.mock.calls.at(index)?.[1] as any
}

beforeEach(() => {
  vi.useFakeTimers()

  shadows = []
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

describe('checkAndRenderFirestorePanelGoTo', () => {
  it('mounts inline in the **first place** of the control box in the collection header', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        name: 'firexport-firestore-panel-goto',
        position: 'inline',
        append: 'first',
      }),
    )
    // The same box that already holds the console's own document filter and ⋮.
    expect(optionsAt(0)?.anchor()?.dataset.collection).toBe('users')
    expect(shadows.at(0)?.mount).toHaveBeenCalledTimes(1)
  })

  it('attaches on a URL with only a collection selected too: going to a document must work without one selected', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, COLLECTION_ONLY)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
  })

  it('attaches once per collection when the path is deep', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = TWO_COLLECTIONS

    await visit(gate, DEEP)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
    expect(optionsAt(0)?.anchor()?.dataset.collection).toBe('fx_parent')
    expect(optionsAt(1)?.anchor()?.dataset.collection).toBe('fx_group')
  })

  it.each([
    ['the query builder', QUERY_BUILDER],
    ['a tab other than Data', RULES_TAB],
    ['a URL without a collection', BASE],
  ])('does not attach on %s', async (_label, href) => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, href)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('skips the place when the label on screen disagrees with the URL: taking the user to the wrong collection is a silent data error', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = DATABASE_PANEL + collectionPanel('other') + documentPanels('u1')

    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('does not attach to a subcollection of the same name under another ancestor: the URL is pa/fx_group, the screen pb/fx_group (regression, 2026-10-06)', async () => {
    // Going back in the Panel view changes only the URL and leaves the screen as it is (the console's own behavior).
    // The old gate compared only the label (the collection ID), so it attached to the `fx_group` panel of `pb` a go-to
    // control **that held the path of `pa`**: its preview showed documents of `pa`, and typing in it moved the whole
    // screen to `pa` (seen in the real console). `fx_parent` at the root has the same path, so it is still attached.
    const gate = await loadIsolated()
    document.body.innerHTML =
      DATABASE_PANEL +
      collectionPanel('fx_parent') +
      documentPanels('pb') +
      collectionPanel('fx_group') +
      documentPanels('pb_g2')

    await visit(gate, DEEP)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(optionsAt(0)?.anchor()?.dataset.collection).toBe('fx_parent')
  })

  it('removes it and attaches again when the database changes, even for the same path (regression, 2026-10-06)', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)
    await visit(gate, DOC_A.replace('/databases/-default-/', '/databases/staging/'))

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
  })

  it('removes it and attaches again after moving to another collection (regression)', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

    // The console changes the URL first and discards the panels later. Asking the DOM 'is it already attached' at that
    // moment finds the old host still alive and skips.
    document.body.innerHTML = DATABASE_PANEL + collectionPanel('orders') + documentPanels('o1')
    await visit(gate, `${BASE}/~2Forders~2Fo1`)

    expect(shadows.at(0)?.remove).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
    expect(optionsAt(1)?.anchor()?.dataset.collection).toBe('orders')
  })

  it('does not attach twice when the same screen is visited again', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)
    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
  })

  it('removes it when leaving the collection', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)
    await visit(gate, RULES_TAB)

    expect(shadows.at(0)?.remove).toHaveBeenCalledTimes(1)
  })

  describe('the same screen after the console detached the host (regression, 2026-09-24)', () => {
    // The same rule as for the document controls (the describe of the same name in
    // checkAndRenderPanelDoc.gate.test.ts). The query editor of the Enterprise edition (`?view=editor-view`) keeps the
    // path and removes the panels as a whole (measured, `firexport-test`, Chrome 153, Korean console). When coming
    // back, panel → editor → panel, the hosts are attached again even though the key is the same, if **all** the
    // attached hosts are gone.
    //
    // The fake makes a host with the `name` tag like the real createShadowRootUi and puts it in the first place of the
    // anchor on mount (the `anchor.prepend(root)` that WXT's mountUi does for `append: 'first'`).
    const DOC_A_EDITOR = `${DOC_A}?view=editor-view`
    const EDITOR_HTML =
      '<f7e-single-panel-data-explorer><div class="fire-canvas-bar-container"><h2 class="title">쿼리 결과</h2>' +
      '</div></f7e-single-panel-data-explorer>'

    function withRealHosts() {
      const hosts: HTMLElement[] = []

      mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: any) => {
        const shadowHost = document.createElement(options.name)
        const shadow = {
          shadowHost,
          mount: vi.fn(() => {
            const anchor = typeof options.anchor === 'function' ? options.anchor() : options.anchor

            if (!(anchor instanceof Element)) {
              throw new Error('Failed to mount content script UI: could not find anchor element')
            }

            anchor.prepend(shadowHost)
          }),
          remove: vi.fn(() => {
            shadowHost.remove()
          }),
        }

        shadows.push(shadow)
        hosts.push(shadowHost)

        return shadow
      })

      return hosts
    }

    it('attaches again after panel → editor → panel even though the key is the same', async () => {
      const gate = await loadIsolated()
      const hosts = withRealHosts()
      document.body.innerHTML = ONE_COLLECTION

      await visit(gate, DOC_A)
      expect(hosts[0]?.isConnected).toBe(true)

      // The URL notification comes first (the hosts are still attached, so it is the same screen), then the console
      // removes the panels.
      await visit(gate, DOC_A_EDITOR)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      document.body.innerHTML = EDITOR_HTML
      expect(hosts[0]?.isConnected).toBe(false)

      document.body.innerHTML = ONE_COLLECTION
      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadows.at(0)?.remove).toHaveBeenCalledTimes(1)
      expect(shadows.at(1)?.mount).toHaveBeenCalledTimes(1)
      expect(document.querySelector('[data-collection="users"]')?.firstElementChild).toBe(hosts[1])
      expect(document.querySelectorAll('firexport-firestore-panel-goto')).toHaveLength(1)
    })

    it('does nothing when the key is the same and the hosts are attached', async () => {
      const gate = await loadIsolated()
      const hosts = withRealHosts()
      document.body.innerHTML = ONE_COLLECTION

      await visit(gate, DOC_A)
      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadows.at(0)?.remove).not.toHaveBeenCalled()
      expect(hosts[0]?.isConnected).toBe(true)
    })

    it('treats it as the same screen when only some hosts are gone, and attaches again only when all are gone', async () => {
      const gate = await loadIsolated()
      const hosts = withRealHosts()
      document.body.innerHTML = TWO_COLLECTIONS

      await visit(gate, DEEP)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)

      hosts[0]?.remove()
      await visit(gate, DEEP)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadows.at(0)?.remove).not.toHaveBeenCalled()
      expect(shadows.at(1)?.remove).not.toHaveBeenCalled()
    })
  })

  it('checks the URL again right before mounting (regression)', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    setUrl(DOC_A)

    const promise = gate(null, new URL(DOC_A), ctx)

    // The user left for the query builder while the anchor was being polled. Mounting anyway would attach it to the
    // opposite screen.
    mocks.createShadowRootUi.mockImplementationOnce(async () => {
      setUrl(QUERY_BUILDER)

      const shadow = { mount: vi.fn(), remove: vi.fn() }
      shadows.push(shadow)
      return shadow
    })

    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(300)
    await promise

    expect(shadows.at(0)?.mount).not.toHaveBeenCalled()
    expect(shadows.at(0)?.remove).toHaveBeenCalledTimes(1)
  })
})
