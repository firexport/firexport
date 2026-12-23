/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The mount gate of checkAndRenderFirestorePanelListFields (2026-12-10, the fields shown in the list). It is a twin of
// the go-to gate (checkAndRenderPanelGoTo.gate.test.ts), so only the rules this gate must keep on its own are covered:
// it attaches once per collection path, skips a place where the screen differs from the URL, and stands **right after
// the go-to control** (whichever of the two attaches first).

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

let shadows: { mount: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }[]

const ctx = { fake: 'content-script-context' } as any

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'
const DOC_A = `${BASE}/~2Fusers~2Fu1`
const DEEP = `${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`
const QUERY_BUILDER = `${BASE}/~2Fusers?view=query-view`
const RULES_TAB = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/rules'

function collectionPanel(name: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">${name}</span></div>
      <div class="right-container" data-collection="${name}"><button class="filter"></button><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header><div class="cdk-virtual-scrollable"></div></f7e-panel>`
}

function documentPanels(documentId: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label">${documentId}</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel><f7e-panel><div class="scroll-container"></div></f7e-panel>`
}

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

  const { checkAndRenderFirestorePanelListFields } = await import('../entrypoints/app.content/firestore/checkAndRender')

  return checkAndRenderFirestorePanelListFields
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

describe('checkAndRenderFirestorePanelListFields', () => {
  it('mounts inline in the control box of the collection header', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ name: 'firexport-firestore-panel-list-fields', position: 'inline' }),
    )
    expect(optionsAt(0)?.anchor()?.dataset.collection).toBe('users')
    expect(shadows.at(0)?.mount).toHaveBeenCalledTimes(1)
  })

  it('stands right after the go-to control: at the very front when there is no go-to control yet, and a go-to control attached later goes before it', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)

    const append = optionsAt(0)?.append as (anchor: Element, ui: Element) => void
    const anchor = document.querySelector('[data-collection="users"]') as HTMLElement
    const order = () =>
      [...anchor.children].map((child) => child.localName + (child.className ? `.${child.className}` : ''))

    // Ours first: at the very front. The go-to control always attaches at the very front (`append: 'first'`), so ours
    // ends up after it.
    const ours = document.createElement('firexport-firestore-panel-list-fields')
    append(anchor, ours)
    anchor.prepend(document.createElement('firexport-firestore-panel-goto'))
    expect(order()).toEqual([
      'firexport-firestore-panel-goto',
      'firexport-firestore-panel-list-fields',
      'button.filter',
      'button.panel-actions-button',
    ])

    // The go-to control first: right after it.
    ours.remove()
    append(anchor, ours)
    expect(order()).toEqual([
      'firexport-firestore-panel-goto',
      'firexport-firestore-panel-list-fields',
      'button.filter',
      'button.panel-actions-button',
    ])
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

  it('skips a place where the label on screen differs from the URL, since drawing values in the list of another collection is a silent data error', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = DATABASE_PANEL + collectionPanel('other') + documentPanels('u1')

    await visit(gate, DOC_A)

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('does not attach twice for the same screen, and removes and attaches again when moving to another collection', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)
    await visit(gate, `${BASE}/~2Fusers~2Fu2`)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

    document.body.innerHTML = DATABASE_PANEL + collectionPanel('orders') + documentPanels('o1')
    await visit(gate, `${BASE}/~2Forders~2Fo1`)

    expect(shadows.at(0)?.remove).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
    expect(optionsAt(1)?.anchor()?.dataset.collection).toBe('orders')
  })

  it('removes it when leaving the collection', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = ONE_COLLECTION

    await visit(gate, DOC_A)
    await visit(gate, RULES_TAB)

    expect(shadows.at(0)?.remove).toHaveBeenCalledTimes(1)
  })
})
