/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { GOOGLE_FREE_PROJECT_KEY } from '../utils/googleProject'
import { cachedDocuments } from './helpers/cache'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderFirestoreHook,
  setConsoleUrl,
} from './helpers/firestoreApp'

// **This is a regression test.** The free plan now has a single limit, 1 active project (2026-12-13, see the header
// comment of utils/googleProject.ts and plan/projectPlan.ts): this is the specification of the new behavior. Every
// feature is limited to 1 active project. Features that do not use OAuth are blocked outside the active project too:
// the feature is visible, and clicking to use it opens the plan dialog. Setting the active project for the first time
// uses the information received from the console and asks for confirmation before setting it.
//
// What is pinned:
// - The verdict: Pro works anywhere (`licensed`), the free plan has every feature in the active project (`free`), it is
//   `locked` when another project is active, and `unclaimed` when there is none yet (it is not set by itself). When it
//   is unknown (being read, or could not be read), nothing is blocked, but nothing of Pro is given either. Outside a
//   project (the console home) nothing is blocked. It follows the URL, storage (changed in the popup) and the end of a
//   pass.
// - The gatekeeper (`allowInProject`): when blocked, it passes `{ feature, access }` to what opens the pricing dialog
//   and returns false.
// - Setting it for the first time (`claimProject`): a single `googleFreeProjectClaim`, and its answer changes the
//   verdict right there. It is false if another project became active meanwhile.
// - The pricing dialog: when `locked`, the top has the 1-project limit line that names the active project; when
//   `unclaimed`, it has the limit line and [Activate this project ({ID})] on the Free card (user input only; a click
//   sets it and closes, and the `console_tool` project_claim carries where it was opened). The `ui_view` pricing_modal
//   carries `feature` and `access`.
// - A representative entry point: the Firestore export saves no file in a blocked project and opens the pricing dialog,
//   and in the active project it has original values (advanced) without a license.
// - The confirmation dialog (2026-12-15: without an active project the price list is not shown, only the question
//   whether to activate): when the request of a blocked feature is `unclaimed`, it is the confirmation dialog instead
//   of the pricing dialog, and when `locked`, the pricing dialog. [Activate] (user input only) sets it and closes; if
//   another project became active meanwhile, it is the pricing dialog (`locked`).
//
// What cannot be seen here: the real background (the gate on the receiving side, google.message.test.ts), the closed
// shadow root and top layer of PlanDialogHost, and each of the eighteen other entry points (they call the same
// gatekeeper synchronously; the places are `ProjectFeature` in projectPlan.ts).

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  trusted: { value: true },
}))

// happy-dom's click always has `isTrusted: false`, so the test decides whether it is user input (see the header comment
// of ui/userGesture.ts).
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))

const {
  allowInProject,
  claimProject,
  currentProjectPlan,
  hasAllFeatures,
  isProjectBlocked,
  resetProjectPlanForTest,
  setPlanDialogOpener,
  startProjectPlan,
  subscribeProjectPlan,
  syncProjectPlanLocation,
} = await import('../entrypoints/app.content/plan/projectPlan')
const { PlanDialogs, pushPlanDialogRequestForTest } = await import('../entrypoints/app.content/plan/PlanDialogHost')
const { UpgradeDialogs } = await import('../entrypoints/app.content/ui/UpgradeDialogs')
const { useUpgrade } = await import('../entrypoints/app.content/ui/useUpgrade')

type License = { licenseKey: string; instanceId: string; licenseKeyId: number | null; endsAt?: number }
type Sent = { type: string; data: any }

const LICENSE: License = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0)

/**
 * Stands in for the background. `getLicense` gives `license` (an error envelope with `licenseError`, no answer with
 * `holdLicense`), and `googleFreeProjectClaim` sets it **only when there is none**, like the receiving side (it writes
 * to storage; if `claim` is given, that is the answer). Anything else gets an empty success envelope.
 */
function stubBackground({
  license = null,
  licenseError = false,
  holdLicense = false,
  claim,
}: {
  license?: License | null
  licenseError?: boolean
  holdLicense?: boolean
  claim?: (projectId: string) => { error: string } | { data: { access: string; freeProject: string | null } }
} = {}): Sent[] {
  const sent: Sent[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    sent.push({ type: message?.type, data: message?.data })

    if (message?.type === 'getLicense') {
      if (licenseError) {
        sendResponse({ error: 'boom' })
      } else if (!holdLicense) {
        sendResponse({ data: license })
      }
      return true
    }

    if (message?.type === 'googleFreeProjectClaim') {
      const { projectId } = message.data

      if (claim) {
        sendResponse(claim(projectId))
        return true
      }

      fakeBrowser.storage.local.get(GOOGLE_FREE_PROJECT_KEY).then(async (stored) => {
        const existing = stored[GOOGLE_FREE_PROJECT_KEY] ?? null

        if (existing === null) {
          await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: projectId })
          sendResponse({ data: { access: 'free', freeProject: projectId } })
        } else {
          sendResponse({ data: { access: existing === projectId ? 'free' : 'locked', freeProject: existing } })
        }
      })
      return true
    }

    sendResponse({ data: null })
    return true
  })

  return sent
}

/** The console URL. `null` means outside a project (the console home). */
function setUrl(project: string | null) {
  const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM

  happyDOM.setURL(
    project === null
      ? 'https://console.firebase.google.com/u/0/'
      : `https://console.firebase.google.com/u/0/project/${project}/firestore/databases/-default-/data`,
  )
}

/** The stored active project → background → URL → start of the verdict. What opens the pricing dialog is a spy. */
async function start({
  freeProject = null,
  project = 'demo',
  ...background
}: { freeProject?: string | null; project?: string | null } & Parameters<typeof stubBackground>[0] = {}) {
  if (freeProject !== null) {
    await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: freeProject })
  }

  const sent = stubBackground(background)
  const opener = vi.fn()

  setUrl(project)
  setPlanDialogOpener(opener)
  startProjectPlan()
  await flushAsync()

  return { sent, opener }
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  mocks.trusted.value = true
  mocks.trackUiView.mockClear()
  mocks.trackConsoleTool.mockClear()
})

afterEach(() => {
  resetProjectPlanForTest()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('active project verdict (2026-12-13)', () => {
  it('Pro has every feature in any project, even when another project is active', async () => {
    const { opener } = await start({ license: LICENSE, freeProject: 'other' })

    expect(currentProjectPlan()).toEqual({ projectId: 'demo', access: 'licensed', freeProject: 'other' })
    expect(hasAllFeatures()).toBe(true)
    expect(allowInProject('export')).toBe(true)
    expect(opener).not.toHaveBeenCalled()
  })

  it('the free plan has every feature in the active project', async () => {
    const { opener } = await start({ freeProject: 'demo' })

    expect(currentProjectPlan()).toEqual({ projectId: 'demo', access: 'free', freeProject: 'demo' })
    expect(hasAllFeatures()).toBe(true)
    expect(allowInProject('quick_query')).toBe(true)
    expect(opener).not.toHaveBeenCalled()
  })

  it('locked when another project is active: a click opens the pricing dialog and returns false', async () => {
    const { opener } = await start({ freeProject: 'other' })

    expect(currentProjectPlan()).toEqual({ projectId: 'demo', access: 'locked', freeProject: 'other' })
    expect(isProjectBlocked(currentProjectPlan())).toBe(true)
    expect(hasAllFeatures()).toBe(false)
    expect(allowInProject('doc_copy')).toBe(false)
    expect(opener).toHaveBeenCalledExactlyOnceWith({ feature: 'doc_copy', access: 'locked' })
  })

  it('unclaimed when there is no active project yet: blocks, and does not set it by itself', async () => {
    const { opener, sent } = await start()

    expect(currentProjectPlan()).toEqual({ projectId: 'demo', access: 'unclaimed', freeProject: null })
    expect(allowInProject('export')).toBe(false)
    expect(opener).toHaveBeenCalledExactlyOnceWith({ feature: 'export', access: 'unclaimed' })
    expect(sent.map((message) => message.type)).not.toContain('googleFreeProjectClaim')
    await expect(fakeBrowser.storage.local.get(GOOGLE_FREE_PROJECT_KEY)).resolves.toEqual({})
  })

  it('while the license is being read it does not block, but does not give anything of Pro either', async () => {
    const { opener } = await start({ freeProject: 'other', holdLicense: true })

    expect(currentProjectPlan().access).toBeNull()
    expect(allowInProject('export')).toBe(true)
    expect(hasAllFeatures()).toBe(false)
    expect(opener).not.toHaveBeenCalled()
  })

  it('unknown when the license cannot be read: does not block, but does not give anything of Pro either', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { opener } = await start({ freeProject: 'other', licenseError: true })

    expect(currentProjectPlan().access).toBe('unknown')
    expect(allowInProject('export')).toBe(true)
    expect(hasAllFeatures()).toBe(false)
    expect(opener).not.toHaveBeenCalled()
  })

  it('does not block outside a project (the console home)', async () => {
    const { opener } = await start({ freeProject: 'other', project: null })

    expect(currentProjectPlan()).toEqual({ projectId: null, access: null, freeProject: 'other' })
    expect(allowInProject('export')).toBe(true)
    expect(opener).not.toHaveBeenCalled()
  })

  it('when the URL changes to another project it judges by that project and calls the listeners', async () => {
    await start({ freeProject: 'demo' })
    const listener = vi.fn()
    subscribeProjectPlan(listener)

    setUrl('other')
    syncProjectPlanLocation()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(currentProjectPlan()).toEqual({ projectId: 'other', access: 'locked', freeProject: 'demo' })

    // Does not call them when the verdict is the same.
    syncProjectPlanLocation()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('follows right away when the active project is changed in the popup (storage.local)', async () => {
    await start({ freeProject: 'other' })
    const listener = vi.fn()
    subscribeProjectPlan(listener)

    await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: 'demo' })
    await flushAsync()

    expect(currentProjectPlan().access).toBe('free')
    expect(listener).toHaveBeenCalled()
  })

  it('once a pass ends the verdict is free from the very next click, without waiting for a timer', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const { opener } = await start({ license: { ...LICENSE, endsAt: NOW + 60_000 }, freeProject: 'other' })

    expect(allowInProject('export')).toBe(true)

    now.mockReturnValue(NOW + 60_000)

    expect(currentProjectPlan().access).toBe('locked')
    expect(allowInProject('export')).toBe(false)
    expect(opener).toHaveBeenCalledExactlyOnceWith({ feature: 'export', access: 'locked' })
  })
})

describe('setting it for the first time: claimProject (2026-12-13)', () => {
  it('sets it only when there is none: a single googleFreeProjectClaim, and the answer makes it free right there', async () => {
    const { sent } = await start()
    const listener = vi.fn()
    subscribeProjectPlan(listener)

    await expect(claimProject('demo')).resolves.toBe(true)

    expect(sent.filter((message) => message.type === 'googleFreeProjectClaim').map((message) => message.data)).toEqual([
      { projectId: 'demo' },
    ])
    expect(currentProjectPlan()).toEqual({ projectId: 'demo', access: 'free', freeProject: 'demo' })
    expect(listener).toHaveBeenCalled()
  })

  it('false when another project became active meanwhile: the verdict is locked and names that project', async () => {
    await start({ claim: () => ({ data: { access: 'locked', freeProject: 'other' } }) })

    await expect(claimProject('demo')).resolves.toBe(false)

    expect(currentProjectPlan()).toEqual({ projectId: 'demo', access: 'locked', freeProject: 'other' })
  })

  it('throws on failure, and the verdict is unchanged', async () => {
    await start({ claim: () => ({ error: 'boom' }) })

    await expect(claimProject('demo')).rejects.toThrow()

    expect(currentProjectPlan().access).toBe('unclaimed')
  })
})

describe('pricing dialog: blocked project (2026-12-13)', () => {
  let root: Root
  let container: HTMLDivElement
  let latest: ReturnType<typeof useUpgrade> | null = null

  function Probe() {
    const upgrade = useUpgrade({ onActivated: () => {} })

    latest = upgrade

    return <UpgradeDialogs {...upgrade} />
  }

  beforeEach(() => {
    vi.stubGlobal('alert', vi.fn())
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  function openFrom(feature: string, access: string) {
    act(() => {
      root.render(<Probe />)
    })
    act(() => {
      latest?.open('project_limit', { feature, access })
    })
  }

  const projectLine = () => container.querySelector('.overlay .project-limit')?.textContent ?? null
  const isOpen = () => container.querySelector('.overlay')?.classList.contains('active') ?? false
  const buttonWithText = (text: string) =>
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === text) ?? null

  function click(target: Element | null) {
    if (!target) {
      throw new Error('no target')
    }

    act(() => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  it('when another project is active the top has the 1-project limit line that names it, and the Free card is the current plan without an activate button', async () => {
    await start({ freeProject: 'other' })
    openFrom('doc_copy', 'locked')

    expect(projectLine()).toBe('The free plan works only in the active project (other).')
    expect(buttonWithText('Activate this project (demo)')).toBeNull()
    expect(container.querySelector('.overlay .current')?.textContent).toBe('Current Plan')
    expect(mocks.trackUiView).toHaveBeenCalledWith('pricing_modal', {
      feature: 'doc_copy',
      access: 'locked',
      from: 'project_limit',
    })
  })

  it('when there is no active project yet it has the limit line and [Activate this project (demo)] on the Free card: a click sets it and closes', async () => {
    const { sent } = await start()
    openFrom('export', 'unclaimed')

    expect(projectLine()).toBe('The free plan can activate only one project.')

    click(buttonWithText('Activate this project (demo)'))
    await flushAsync()

    expect(sent.filter((message) => message.type === 'googleFreeProjectClaim').map((message) => message.data)).toEqual([
      { projectId: 'demo' },
    ])
    expect(currentProjectPlan().access).toBe('free')
    expect(isOpen()).toBe(false)
    expect(mocks.trackConsoleTool).toHaveBeenCalledExactlyOnceWith('project_claim', {
      feature: 'export',
      access: 'unclaimed',
      from: 'project_limit',
    })
  })

  it('does not set it when it is not user input (a click by a page script)', async () => {
    const { sent } = await start()
    openFrom('export', 'unclaimed')
    mocks.trusted.value = false

    click(buttonWithText('Activate this project (demo)'))
    await flushAsync()

    expect(sent.map((message) => message.type)).not.toContain('googleFreeProjectClaim')
    expect(isOpen()).toBe(true)
  })

  it('when it cannot be set the dialog stays open with an error line', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await start({ claim: () => ({ error: 'boom' }) })
    openFrom('export', 'unclaimed')

    click(buttonWithText('Activate this project (demo)'))
    await flushAsync()

    expect(isOpen()).toBe(true)
    expect(container.querySelector('.overlay .project-limit .error-text')?.textContent).toBe(
      'Couldn’t activate. Try again.',
    )
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })

  it('in the active project and on Pro (opened with the upgrade in the Export menu) there is no top line', async () => {
    await start({ freeProject: 'demo' })
    act(() => {
      root.render(<Probe />)
    })
    act(() => {
      latest?.open('export_menu')
    })

    expect(projectLine()).toBeNull()
    expect(mocks.trackUiView).toHaveBeenCalledWith('pricing_modal', { from: 'export_menu' })
  })
})

describe('the dialog of a blocked feature: the confirmation dialog when there is no active project (2026-12-15)', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('alert', vi.fn())
    pushPlanDialogRequestForTest(null)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() => {
      root.render(<PlanDialogs />)
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    pushPlanDialogRequestForTest(null)
  })

  function request(feature: string, access: 'unclaimed' | 'locked') {
    act(() => {
      pushPlanDialogRequestForTest({ feature: feature as never, access })
    })
  }

  const claimDialog = () => container.querySelector<HTMLDialogElement>('dialog.project-claim')
  const isClaimOpen = () => claimDialog()?.open ?? false
  const isPricingOpen = () => container.querySelector('.overlay')?.classList.contains('active') ?? false
  const claimButton = (text: string) =>
    Array.from(claimDialog()?.querySelectorAll('button') ?? []).find((button) => button.textContent?.trim() === text) ??
    null

  function click(target: Element | null) {
    if (!target) {
      throw new Error('no target')
    }

    act(() => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  it('without an active project it is the confirmation dialog instead of the pricing dialog: the question, the limit line, [Cancel] and [Activate]', async () => {
    await start()
    request('export', 'unclaimed')

    expect(isClaimOpen()).toBe(true)
    expect(isPricingOpen()).toBe(false)
    expect(claimDialog()?.querySelector('.doc-edit-title')?.textContent).toBe('Activate project')
    expect(claimDialog()?.querySelector('.project-claim-text')?.textContent).toBe(
      'Activate this project (demo)? The free plan can activate only one project.',
    )
    expect(claimButton('Cancel')).not.toBeNull()
    expect(claimButton('Activate')).not.toBeNull()
    expect(mocks.trackUiView).toHaveBeenCalledExactlyOnceWith('project_claim_dialog', { feature: 'export' })
  })

  it('when another project is active it is still the pricing dialog', async () => {
    await start({ freeProject: 'other' })
    request('doc_copy', 'locked')

    expect(isPricingOpen()).toBe(true)
    expect(isClaimOpen()).toBe(false)
    expect(mocks.trackUiView).toHaveBeenCalledExactlyOnceWith('pricing_modal', {
      feature: 'doc_copy',
      access: 'locked',
      from: 'project_limit',
    })
  })

  it('[Activate] sets it and closes, and the console_tool project_claim has the same shape as from the pricing dialog', async () => {
    const { sent } = await start()
    request('export', 'unclaimed')

    click(claimButton('Activate'))
    await act(async () => {
      await flushAsync()
    })

    expect(sent.filter((message) => message.type === 'googleFreeProjectClaim').map((message) => message.data)).toEqual([
      { projectId: 'demo' },
    ])
    expect(currentProjectPlan().access).toBe('free')
    expect(isClaimOpen()).toBe(false)
    expect(isPricingOpen()).toBe(false)
    expect(mocks.trackConsoleTool).toHaveBeenCalledExactlyOnceWith('project_claim', {
      feature: 'export',
      access: 'unclaimed',
      from: 'project_limit',
    })
  })

  it('[Cancel] closes without setting it', async () => {
    const { sent } = await start()
    request('export', 'unclaimed')

    click(claimButton('Cancel'))
    await act(async () => {
      await flushAsync()
    })

    expect(isClaimOpen()).toBe(false)
    expect(sent.map((message) => message.type)).not.toContain('googleFreeProjectClaim')
    expect(currentProjectPlan().access).toBe('unclaimed')
  })

  it('does not set it when it is not user input (a click by a page script)', async () => {
    const { sent } = await start()
    request('export', 'unclaimed')
    mocks.trusted.value = false

    click(claimButton('Activate'))
    await act(async () => {
      await flushAsync()
    })

    expect(sent.map((message) => message.type)).not.toContain('googleFreeProjectClaim')
    expect(isClaimOpen()).toBe(true)
  })

  it('when it cannot be set the dialog stays open with an error line', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await start({ claim: () => ({ error: 'boom' }) })
    request('export', 'unclaimed')

    click(claimButton('Activate'))
    await act(async () => {
      await flushAsync()
    })

    expect(isClaimOpen()).toBe(true)
    expect(claimDialog()?.querySelector('.project-claim-error')?.textContent).toBe('Couldn’t activate. Try again.')
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })

  it('when another project became active meanwhile it closes the confirmation dialog and opens the pricing dialog (locked)', async () => {
    await start({ claim: () => ({ data: { access: 'locked', freeProject: 'other' } }) })
    request('export', 'unclaimed')

    click(claimButton('Activate'))
    await act(async () => {
      await flushAsync()
    })

    expect(isClaimOpen()).toBe(false)
    expect(isPricingOpen()).toBe(true)
    expect(container.querySelector('.overlay .project-limit')?.textContent).toBe(
      'The free plan works only in the active project (other).',
    )
    expect(mocks.trackUiView).toHaveBeenLastCalledWith('pricing_modal', {
      feature: 'export',
      access: 'locked',
      from: 'project_limit',
    })
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })
})

describe('a representative entry point: Firestore export (2026-12-13)', () => {
  beforeEach(() => {
    resetDocumentById()
    document.body.innerHTML = ''
    vi.stubGlobal('alert', vi.fn())
  })

  async function exportIn(freeProject: string | null) {
    const { sent, opener } = await start({ freeProject })
    // Original values: the console draws cut text, and the cache (Firestore's responses) has the full values.
    extendDocumentById(cachedDocuments({ 'projects/demo/databases/(default)/documents/users/u1': { name: 'kim jr.' } }))
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    syncProjectPlanLocation()
    renderConsolePage({
      headers: ['Document ID', 'name'],
      rows: [['u1', '"kim"']],
      totalLabel: '1 - 1 / 1',
    })

    const downloads = captureDownloads()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    return { sent, opener, downloads }
  }

  it('when another project is active it saves no file and opens the pricing dialog (feature export)', async () => {
    const { downloads, opener, sent } = await exportIn('other')

    expect(downloads).toEqual([])
    expect(opener).toHaveBeenCalledExactlyOnceWith({ feature: 'export', access: 'locked' })
    expect(sent.filter((message) => message.type === 'track')).toEqual([])
  })

  it('in the active project it has original values (advanced) without a license', async () => {
    const { downloads, opener, sent } = await exportIn('demo')

    expect(opener).not.toHaveBeenCalled()
    expect(downloads.map((download) => download.filename)).toEqual([expect.stringMatching(/^firexport_\d+\.csv$/)])
    expect(await downloads[0]?.blob.text()).toContain('"kim jr."')
    expect(sent.find((message) => message.type === 'track')?.data.props).toMatchObject({
      plan: 'advanced',
      // The active project of a Free user: every feature, but no license.
      licensed: false,
      license_id: null,
    })
  })
})
