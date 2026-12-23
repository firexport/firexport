/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// **regression test.** The gate of the quick query button in the query builder (quickQuery/gate.tsx, 2026-10-23),
// written as the spec of the new behavior. In the query builder and the query editor, quick queries take the place of
// recent queries. In the query builder that is the end of the box with the Run and Clear buttons
// (`.query-form-actions`), where recent queries used to be. This gate does not attach the button of the Enterprise
// editor: the host of the editor builder draws it together with its own (checkAndRenderEditorBuilder.gate.test.ts).
// While on the Data tab it watches, attaches again when the console draws the place anew, and removes the button on
// leaving.
//
// createShadowRootUi is a fake: mount puts the host in place and remove takes it away (like the real one). The button
// itself is covered by quickQuery.render.test.tsx.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

type FakeUi = {
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  anchor: Element
}

let uis: FakeUi[]

const ctx = { isInvalid: false } as any

const BUILDER_HTML =
  '<f7e-query-builder><div class="action-bar"><div class="query-form-actions"><button>실행</button><button>삭제</button></div></div></f7e-query-builder>'
const EDITOR_HTML =
  '<f7e-single-panel-data-explorer><fire-explorer-card-left-actions><button>저장</button></fire-explorer-card-left-actions></f7e-single-panel-data-explorer>'

const BUILDER_URL =
  'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers'
const PANEL_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers'
const EDITOR_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/named/data?view=editor-view'
const RULES_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/rules'

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const { checkAndRenderFirestoreQuickQuery } = await import('../entrypoints/app.content/firestore/quickQuery/gate')

  return checkAndRenderFirestoreQuickQuery
}

async function tick(ms = 600) {
  await vi.advanceTimersByTimeAsync(ms)
}

function hostsIn(selector: string): Element[] {
  return Array.from(document.querySelector(selector)?.children ?? []).filter(
    (child) => child.tagName.toLowerCase() === 'firexport-firestore-quick-query',
  )
}

beforeEach(() => {
  vi.useFakeTimers()

  uis = []
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: { anchor: Element; append: string }) => {
    const shadowHost = document.createElement('firexport-firestore-quick-query')
    const ui: FakeUi = {
      shadowHost,
      anchor: options.anchor,
      mount: vi.fn(() => {
        options.anchor.append(shadowHost)
      }),
      remove: vi.fn(() => {
        shadowHost.remove()
      }),
    }
    uis.push(ui)
    return ui
  })
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('checkAndRenderFirestoreQuickQuery', () => {
  it('attaches one at the end of the box with the Run and Clear buttons in the query builder', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = BUILDER_HTML
    setUrl(BUILDER_URL)

    await gate(null, new URL(BUILDER_URL), ctx)
    await tick()
    await tick()

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi.mock.calls[0]?.[1]).toMatchObject({
      name: 'firexport-firestore-quick-query',
      position: 'inline',
      append: 'last',
    })
    expect(hostsIn('.query-form-actions')).toHaveLength(1)
    expect(document.querySelector('.query-form-actions')?.lastElementChild?.tagName.toLowerCase()).toBe(
      'firexport-firestore-quick-query',
    )
  })

  it('does not attach in the Panel view (panelBar.tsx adds the row in the filter card)', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = BUILDER_HTML
    setUrl(PANEL_URL)

    await gate(null, new URL(PANEL_URL), ctx)
    await tick()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('does not attach in the editor: the host of the editor builder draws it together with its own', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = EDITOR_HTML
    setUrl(EDITOR_URL)

    await gate(null, new URL(EDITOR_URL), ctx)
    await tick()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('does not attach when the screen is the editor, even if the URL is the query builder', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = `${BUILDER_HTML}${EDITOR_HTML}`
    setUrl(BUILDER_URL)

    await gate(null, new URL(BUILDER_URL), ctx)
    await tick()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it('attaches again to the new box when the console draws the box anew', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = BUILDER_HTML
    setUrl(BUILDER_URL)

    await gate(null, new URL(BUILDER_URL), ctx)
    await tick()

    document.body.innerHTML = BUILDER_HTML
    await tick()

    expect(uis[0]?.remove).toHaveBeenCalled()
    expect(hostsIn('.query-form-actions')).toHaveLength(1)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
  })

  it('removes it when leaving the Data tab', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = BUILDER_HTML
    setUrl(BUILDER_URL)

    await gate(null, new URL(BUILDER_URL), ctx)
    await tick()

    setUrl(RULES_URL)
    await gate(new URL(BUILDER_URL), new URL(RULES_URL), ctx)
    await tick()

    expect(uis[0]?.remove).toHaveBeenCalled()
    expect(hostsIn('.query-form-actions')).toHaveLength(0)
  })
})
