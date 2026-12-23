/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The mount gate of checkAndRenderFirestorePanelDoc. The structure follows checkAndRender.gate.test.ts (see the header
// comment of that file).
//
// **Two things are different in this gate alone.**
//  1. **It must attach again every time the document changes.** The app gate attaches and detaches only when the screen
//     (query builder / Panel view) changes. Measured 2026-09-23: when the document changes, the console redraws that
//     panel as a whole (the element identity changes) and our host disappears with it. The URL changes first and the
//     panel is discarded later, so asking the DOM "is it already attached" would find the old host still alive and
//     skip. That is why the gate remembers the **paths**.
//  2. **Several attach on one screen.** If the path has two documents, there are two document panels and two icons.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

let shadows: { mount: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }[]

function shadowAt(index: number) {
  const shadow = shadows[index]

  if (!shadow) {
    throw new Error(`no shadow at ${index}`)
  }

  return shadow
}

const ctx = { fake: 'content-script-context' } as any

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'

const DOC_A = `${BASE}/~2Fusers~2Fu1`
const DOC_B = `${BASE}/~2Fusers~2Fu2`
const DEEP = `${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`
const COLLECTION_ONLY = `${BASE}/~2Fusers`
const QUERY_BUILDER = `${BASE}/~2Fusers?view=query-view`
const RULES_TAB = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/rules'

function collectionPanel(name: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">${name}</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel>`
}

/** The two panels that one document makes: a header panel, and after it a field panel without a header. */
function documentPanels(documentId: string) {
  return (
    `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label">${documentId}</span></div>
      <div class="right-container" data-doc="${documentId}"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel>` + '<f7e-panel><div class="scroll-container"></div></f7e-panel>'
  )
}

/**
 * The database panel at the very front. In the real console its header icon is empty: it is neither a collection nor a
 * document (findCollectionPanels of panelDoc.ts).
 */
const DATABASE_PANEL = `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon></mat-icon><span class="label">(default)</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel>`

const ONE_DOC = DATABASE_PANEL + collectionPanel('users') + documentPanels('u1')
const TWO_DOCS =
  DATABASE_PANEL +
  collectionPanel('fx_parent') +
  documentPanels('pa') +
  collectionPanel('fx_group') +
  documentPanels('pa_g1')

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

  const { checkAndRenderFirestorePanelDoc } = await import('../entrypoints/app.content/firestore/checkAndRender')

  return checkAndRenderFirestorePanelDoc
}

async function runToSettled(promise: Promise<void>) {
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(300)
  await promise
}

/** Runs the gate once: moves the URL, then calls the gate with that URL. */
async function visit(gate: (o: URL | null, n: URL, c: any) => Promise<void>, href: string) {
  setUrl(href)
  await runToSettled(gate(null, url(href), ctx))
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

describe('checkAndRenderFirestorePanelDoc', () => {
  it('mounts inline **before** the ⋮ box of the document header', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_DOC

    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        name: 'firexport-firestore-panel-doc',
        // It is UI that **takes up space** in the console's row of controls, so it is inline.
        position: 'inline',
        append: 'first',
      }),
    )
    expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
  })

  it("the anchor is a function, not a selector, because it first has to choose which panel's header", async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_DOC

    await visit(gate, DOC_A)

    const anchor = optionsAt(0).anchor

    expect(typeof anchor).toBe('function')
    expect(anchor()).toBe(document.querySelector('[data-doc="u1"]'))
  })

  it('two documents in the path give two icons, each attached to its own header', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = TWO_DOCS

    await visit(gate, DEEP)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
    expect(optionsAt(0).anchor()).toBe(document.querySelector('[data-doc="pa"]'))
    expect(optionsAt(1).anchor()).toBe(document.querySelector('[data-doc="pa_g1"]'))
  })

  it('does not attach where the label on screen differs from the URL (regression)', async () => {
    // **Copying the wrong document is a silent data error.** While the screen and the URL disagree, it is better not to
    // draw the icon at all.
    const gate = await loadIsolated()
    document.body.innerHTML = DATABASE_PANEL + collectionPanel('users') + documentPanels('somethingElse')

    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  describe('attaches only when the screen shows exactly that path (regression, 2026-10-06)', () => {
    // In Panel view, the browser's Back **changes only the URL and leaves the screen as it is**, even in a tab without
    // the extension (a property of the console itself). The old gate compared only the label of the panel in that
    // position (the document ID), so when the **same ID** in another collection was on screen it attached the icon, and
    // pressing it copied the cache of the document in the URL.

    it('does not attach to the same ID in another collection: the URL is users/u1, the screen is profiles/u1', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = DATABASE_PANEL + collectionPanel('profiles') + documentPanels('u1')

      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })

    it("does not trim the label: when the screen says ' u1', it does not attach for u1 of the URL", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = DATABASE_PANEL + collectionPanel('users') + documentPanels(' u1')

      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })

    it("strips only that one pair of spaces from the label the console draws as ' ' + ID + ' ' before comparing", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = DATABASE_PANEL + collectionPanel(' users ') + documentPanels(' u1 ')

      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })

    it('finds the place by the panel that shows the path, so a panel with no control box in its header in between does not send the icon to another header', async () => {
      // Comparing by path but finding the place by "the nth document panel (only those with a ⋮ box)" makes the two
      // counts disagree: when the header of pa had no box, the icon for pa was attached to the header of pa_g1 (the
      // review of 2026-10-06 reproduced this in that intermediate version).
      const gate = await loadIsolated()
      const paWithoutActions = `<f7e-panel><f7e-panel-header><div class="panel-header">
        <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label">pa</span></div>
      </div></f7e-panel-header></f7e-panel><f7e-panel><div class="scroll-container"></div></f7e-panel>`
      document.body.innerHTML =
        DATABASE_PANEL +
        collectionPanel('fx_parent') +
        paWithoutActions +
        collectionPanel('fx_group') +
        documentPanels('pa_g1')

      await visit(gate, `${BASE}/~2Ffx_parent~2Fpa`)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })

    it('attaches even when the database ID is data: the data segment of the URL is found by position', async () => {
      // `indexOf('data')` used to pick the database segment, so no copy icon was attached at all in that database.
      const gate = await loadIsolated()
      document.body.innerHTML = ONE_DOC

      await visit(gate, DOC_A.replace('/databases/-default-/', '/databases/data/'))

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })

    it('removes and attaches again when the database changes, even with the same path', async () => {
      // When the key was only the path, going between users/u1 of two databases left the old icon as it was. Pressing
      // it before the console removed the old panel copied the cache of the other database (a copy takes the database
      // from the URL at the time of the press), and after the panel was removed there was no icon until the next URL
      // change.
      const gate = await loadIsolated()
      document.body.innerHTML = ONE_DOC

      await visit(gate, DOC_A)
      await visit(gate, DOC_A.replace('/databases/-default-/', '/databases/staging/'))

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
    })

    it('attaches to the document of the URL even when the screen is deeper than the URL, as long as it shows that document at that path', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = TWO_DOCS

      await visit(gate, `${BASE}/~2Ffx_parent~2Fpa`)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(optionsAt(0).anchor()).toBe(document.querySelector('[data-doc="pa"]'))
    })
  })

  describe('screens where it does not attach', () => {
    it.each([
      ['the query builder', QUERY_BUILDER],
      ['Panel view with only a collection selected', COLLECTION_ONLY],
      ['a screen that is not the Data tab', RULES_TAB],
      ['a first arrival with no document path at all', BASE],
    ])('does not mount on %s', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = ONE_DOC

      await visit(gate, href)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    })
  })

  it('does not attach twice when the gate runs again for the same screen', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_DOC

    await visit(gate, DOC_A)
    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(shadowAt(0).remove).not.toHaveBeenCalled()
  })

  it('removes first and attaches again when moving to another document (regression)', async () => {
    // **This is the core of this suite.** The URL changes before the console discards the old panel, so without
    // removing first, the old host would still be alive when one more icon is attached.
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_DOC

    await visit(gate, DOC_A)

    document.body.innerHTML = DATABASE_PANEL + collectionPanel('users') + documentPanels('u2')
    await visit(gate, DOC_B)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
    expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
    expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
  })

  it('removes everything when leaving Panel view', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = TWO_DOCS

    await visit(gate, DEEP)
    await visit(gate, QUERY_BUILDER)

    expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
    expect(shadowAt(1).remove).toHaveBeenCalledTimes(1)

    // Coming back attaches them again, because leaving also clears what the gate remembers.
    await visit(gate, DEEP)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(4)
  })

  it('checks the URL again right before mounting (regression): does not attach if the user moved to another document while it waited for the anchor', async () => {
    // The anchor polling does not look at the URL and waits up to 60 seconds. The same hole as in the two gates before,
    // with the same fix.
    const gate = await loadIsolated()
    setUrl(DOC_A)

    const pending = gate(null, url(DOC_A), ctx)

    await vi.advanceTimersByTimeAsync(300)
    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

    setUrl(DOC_B)
    document.body.innerHTML = DATABASE_PANEL + collectionPanel('users') + documentPanels('u2')

    await vi.advanceTimersByTimeAsync(300)
    await pending

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  describe('the same screen after the console detached the host (regression, 2026-09-24)', () => {
    // The query editor of the Enterprise edition (`?view=editor-view`) **leaves the path as it is** and removes the
    // panels as a whole (measured, `firexport-test`, Chrome 153, Korean console). Going panel → editor → panel, the key
    // was the same, so it was read as "already drawn" and the icon was never attached again. So even with the same key
    // it attaches again if **all** attached hosts have been detached from the document (areAllDetached of
    // checkAndRender.tsx).
    //
    // The fake of the cases above creates no host (without a shadowHost it counts as "cannot be sure it was detached").
    // Here, like the real createShadowRootUi, it creates a host with the `name` tag and on mount inserts it in the
    // **first place** of the anchor, exactly the `anchor.prepend(root)` that WXT's mountUi does for `append: 'first'`
    // (node_modules/wxt/dist/utils/content-script-ui/shared.mjs).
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
      document.body.innerHTML = ONE_DOC

      await visit(gate, DOC_A)
      expect(hosts[0]?.isConnected).toBe(true)

      // Go to the editor. The URL notification comes first (the host is still attached, so it is the same screen), and
      // then the console removes the panels.
      await visit(gate, DOC_A_EDITOR)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      document.body.innerHTML = EDITOR_HTML
      expect(hosts[0]?.isConnected).toBe(false)

      // Back to the panel: the path is the same, so the key is the same too.
      document.body.innerHTML = ONE_DOC
      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
      expect(document.querySelector('[data-doc="u1"]')?.firstElementChild).toBe(hosts[1])
      expect(document.querySelectorAll('firexport-firestore-panel-doc')).toHaveLength(1)
    })

    it('attaches only once when the URL notification is late and comes after the detach: it waits in the editor until the panel comes back', async () => {
      const gate = await loadIsolated()
      const hosts = withRealHosts()
      document.body.innerHTML = ONE_DOC

      await visit(gate, DOC_A)

      // The console removed the panel first. This notification removes the old one, and since the editor has no
      // document panel, it waits for the anchor.
      document.body.innerHTML = EDITOR_HTML
      setUrl(DOC_A_EDITOR)
      const waiting = gate(null, url(DOC_A_EDITOR), ctx)
      await vi.advanceTimersByTimeAsync(300)
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

      // Back to the panel. This notification is skipped as "already drawing", and the run that was waiting attaches the
      // icon.
      document.body.innerHTML = ONE_DOC
      await visit(gate, DOC_A)
      await waiting

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
      expect(hosts[1]?.isConnected).toBe(true)
      expect(document.querySelectorAll('firexport-firestore-panel-doc')).toHaveLength(1)
    })

    it('does nothing when the key is the same and the hosts are attached', async () => {
      const gate = await loadIsolated()
      const hosts = withRealHosts()
      document.body.innerHTML = ONE_DOC

      await visit(gate, DOC_A)
      await visit(gate, DOC_A)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadowAt(0).remove).not.toHaveBeenCalled()
      expect(hosts[0]?.isConnected).toBe(true)
    })

    it('treats it as the same screen when only some hosts are gone, and attaches again only when all are gone', async () => {
      // The "all" of areAllDetached. If even one is still attached, the console has not removed the screen.
      const gate = await loadIsolated()
      const hosts = withRealHosts()
      document.body.innerHTML = TWO_DOCS

      await visit(gate, DEEP)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)

      hosts[1]?.remove()
      await visit(gate, DEEP)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(0).remove).not.toHaveBeenCalled()
      expect(shadowAt(1).remove).not.toHaveBeenCalled()
    })
  })

  it('gives up quietly when the anchor never appears, and tries again on the next visit', async () => {
    const gate = await loadIsolated()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    setUrl(DOC_A)

    const pending = gate(null, url(DOC_A), ctx)

    // The polling limit is 100ms × 600.
    await vi.advanceTimersByTimeAsync(61_000)
    await pending

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalled()

    document.body.innerHTML = ONE_DOC
    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
  })
})
