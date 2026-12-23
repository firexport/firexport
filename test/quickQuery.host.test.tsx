/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import type { QuickSurface } from '../entrypoints/app.content/firestore/quickQuery/support'
import { QUICK_QUERIES_KEY } from '../utils/quickQuery'
import type { QuickQuery } from '../utils/quickQuery'
import { flushAsync, stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'
import { fakeShadowRootUi } from './helpers/importDialog'

// **regression test.** The host of the quick query form and its pricing dialog (firestore/quickQuery/dialogHost.tsx,
// 2026-10-23; first covered by the 2026-10-27 QA), written as the spec of the new behavior. `+` asks the background for
// the license and counts the quick queries on this device (of all projects). If the free number (1 since 2026-11-17) is
// used up, it opens the pricing dialog (`from: quick_query`) instead of the form. If the license cannot be asked for,
// it counts as none, and within the free number a quick query can still be made. Editing does not look at the number.
// There is one host, at the end of `<body>`. Added by the 2026-10-27 QA: keydown in the host does not go up to `<body>`
// (`isolateEvents`; if the console's cdk overlay removes the panel filter card, the icon dies), and after closing,
// focus goes to the button that opened it, or if that is gone or forgotten (deleted), to the one that takes it instead.
// The 'Works in' places (`surfaces`) given by the opener are passed to the form as they are. The pricing dialog is also
// given the `+` that opened it, and focus goes there when it closes (review of the same day).
//
// Not covered here: the real shadow root (WXT's `createShadowRootUi` is a fake, and only the options it receives are
// checked), the top layer, the background's decision about the license.

const mocks = vi.hoisted(() => ({ createShadowRootUi: vi.fn() }))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

const { QUICK_QUERY_HOST_NAME, setQuickQueryContext, startCreateQuickQuery, startEditQuickQuery } = await import(
  '../entrypoints/app.content/firestore/quickQuery/dialogHost'
)
const {
  closeQuickQueryDialog,
  forgetQuickQueryOpener,
  getQuickQueryDialogState,
  resetQuickQueryDialogStore,
  takeQuickQueryReturnFocus,
  takeQuickQueryUpgradeOpener,
} = await import('../entrypoints/app.content/firestore/quickQuery/dialogStore')

const PLACE = { project: 'demo', database: '(default)', collection: 'users' }
const LICENSE = { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 }

function stored(count: number, project = 'demo'): QuickQuery[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${project}-${i}`,
    project,
    database: '(default)',
    name: `Quick ${i}`,
    filters: [],
    sorts: [{ field: 'createdAt', direction: 'desc' as const }],
    createdAt: i,
  }))
}

async function create(fieldHints: string[] = [], surfaces?: QuickSurface[]) {
  await act(async () => {
    await startCreateQuickQuery(PLACE, fieldHints, null, surfaces)
  })
  await flushAsync()
}

let trackCalls: TrackCall[] = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  // Only the 500ms loop that watches the host while open is faked. The rest (messages, storage, React) runs in real
  // time.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  resetQuickQueryDialogStore()
  setQuickQueryContext({ isInvalid: false } as any)
})

afterEach(async () => {
  act(() => {
    closeQuickQueryDialog()
  })
  vi.advanceTimersByTime(500)
  vi.useRealTimers()
  resetQuickQueryDialogStore()
  document.body.replaceChildren()
  mocks.createShadowRootUi.mockReset()
})

describe('startCreateQuickQuery: the 1 free quick query of the + button', () => {
  it('requests the pricing dialog instead of the form without a license when 1 is used, counting all projects together (this project has none)', async () => {
    const shadows = fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground()
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: stored(1, 'other') })

    await create()

    expect(getQuickQueryDialogState()).toMatchObject({ request: null, upgradePending: true })
    expect(shadows).toHaveLength(1)
    expect(shadows[0]?.options).toMatchObject({ name: QUICK_QUERY_HOST_NAME, anchor: 'body', append: 'last' })
    // If the keys of the form and the pricing dialog went up to `<body>`, the console's cdk overlay would give them to
    // the panel filter card behind (2026-10-27 QA).
    expect(shadows[0]?.options.isolateEvents).toEqual(['keydown'])
    expect(document.body.lastElementChild?.tagName.toLowerCase()).toBe(QUICK_QUERY_HOST_NAME)
  })

  it('passes on the + that opened the pricing dialog: focus goes there when it closes, or nowhere if it is detached (2026-10-27 review)', async () => {
    fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground()
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: stored(3) })
    const add = document.createElement('button')
    document.body.append(add)

    await act(async () => {
      await startCreateQuickQuery(PLACE, [], add)
    })

    expect(getQuickQueryDialogState().upgradePending).toBe(true)
    expect(takeQuickQueryUpgradeOpener()).toBe(add)
    expect(takeQuickQueryUpgradeOpener()).toBeNull()

    await act(async () => {
      await startCreateQuickQuery(PLACE, [], add)
    })
    add.remove()

    expect(takeQuickQueryUpgradeOpener()).toBeNull()
  })

  it('opens the form for the second one too with a license', async () => {
    fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground({ license: LICENSE })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: stored(1) })

    await create(['name'], ['panel', 'builder'])

    expect(getQuickQueryDialogState()).toMatchObject({
      request: { mode: 'create', place: PLACE, fieldHints: ['name'], surfaces: ['panel', 'builder'] },
      upgradePending: false,
    })
  })

  it('counts as no license when it cannot be asked for, and still opens the form within the free number (0 used)', async () => {
    fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground({ licenseError: 'background is gone' })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: stored(0) })

    await create()

    expect(getQuickQueryDialogState().request).toMatchObject({ mode: 'create' })
    expect(getQuickQueryDialogState().upgradePending).toBe(false)
  })

  it('opens the pricing dialog with from quick_query', async () => {
    fakeShadowRootUi(mocks.createShadowRootUi)
    trackCalls = stubBackground()
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: stored(3) })

    await create()

    expect(getQuickQueryDialogState().upgradePending).toBe(false)
    expect(trackCalls.filter((call) => call.event === 'ui_view').map((call) => call.props)).toEqual([
      expect.objectContaining({ ui: 'pricing_modal', from: 'quick_query' }),
    ])
  })

  it('opens nothing when the context is invalid (the extension was updated)', async () => {
    const shadows = fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground()
    setQuickQueryContext({ isInvalid: true } as any)

    await create()

    expect(shadows).toHaveLength(0)
    expect(getQuickQueryDialogState()).toMatchObject({ request: null, upgradePending: false })
  })
})

describe('startEditQuickQuery: the pencil', () => {
  it('does not look at the free number: what was made can be edited even if the plan changes', async () => {
    fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground()
    const all = stored(5)
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: all })

    await act(async () => {
      await startEditQuickQuery(all[4] as QuickQuery, [], null, null, ['editor_mongo'])
    })

    expect(getQuickQueryDialogState()).toMatchObject({
      request: { mode: 'edit', query: all[4], surfaces: ['editor_mongo'] },
      upgradePending: false,
    })
  })
})

describe('focus after closing: the button that opened it, otherwise the one that takes it instead (2026-10-27 QA)', () => {
  async function edit(opener: HTMLElement | null, fallback: HTMLElement | null) {
    fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    stubBackground()

    await act(async () => {
      await startEditQuickQuery(stored(1)[0] as QuickQuery, [], opener, fallback)
    })
    act(() => {
      closeQuickQueryDialog()
    })
  }

  function buttons() {
    const opener = document.createElement('button')
    const fallback = document.createElement('button')
    document.body.append(opener, fallback)
    return { opener, fallback }
  }

  it('is the button that opened it if there is one, and is taken out only once', async () => {
    const { opener, fallback } = buttons()

    await edit(opener, fallback)

    expect(takeQuickQueryReturnFocus()).toBe(opener)
    expect(takeQuickQueryReturnFocus()).toBeNull()
  })

  it('is the one that takes it instead when the button that opened it is detached from the document', async () => {
    const { opener, fallback } = buttons()

    await edit(opener, fallback)
    opener.remove()

    expect(takeQuickQueryReturnFocus()).toBe(fallback)
  })

  it('is the one that takes it instead after a delete, even if the button that opened it is still there: which React root renders first is not known', async () => {
    const { opener, fallback } = buttons()

    await edit(opener, fallback)
    forgetQuickQueryOpener()

    expect(takeQuickQueryReturnFocus()).toBe(fallback)
  })

  it('is null when both are detached: the card closed', async () => {
    const { opener, fallback } = buttons()

    await edit(opener, fallback)
    opener.remove()
    fallback.remove()

    expect(takeQuickQueryReturnFocus()).toBeNull()
  })
})
