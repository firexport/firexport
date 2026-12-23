/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { Feature, FeatureHost } from '../entrypoints/app.content/ui/Feature'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'

// **This is a regression test.** How features turned off in the popup are removed from the console (2026-12-20): the
// two boxes that wrap a host's content (ui/Feature.tsx) and the script slot of the view switcher
// (firestore/jsQuery/gate.tsx). It pins that turning off removes a feature without a reload and turning on brings it
// back; that when all features of a host are off, the **whole host** is hidden (in a closed shadow too); and that
// turning off the script removes its slot and its screen, and on a script URL goes to Panel view at the same path
// (without adding a back-button entry).
//
// The other gates and menus are covered at the end of their own tests, under "Features turned off".
//
// What cannot be seen here: whether the `:host([data-firexport-off])` rule removes the margin too in a row of the real
// console, and whether the console's router really draws Panel view.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  routeConsole: vi.fn(async (_href: string, _options?: object) => 'spa' as const),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({ createShadowRootUi: mocks.createShadowRootUi }))
vi.mock('../entrypoints/app.content/consoleRouter', () => ({ routeConsole: mocks.routeConsole }))
vi.mock('../entrypoints/app.content/firestore/jsQuery/JsQueryScreen', () => ({
  JsQueryScreen: () => <div className="screen" />,
}))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  resetFeatureSwitchesForTest()
})

describe('Feature · FeatureHost', () => {
  let root: Root | undefined

  afterEach(() => {
    act(() => root?.unmount())
    document.body.innerHTML = ''
  })

  it.each(['open', 'closed'] as const)(
    '%s shadow: turning one off hides only that one, turning all off hides the whole host, and turning on brings it back',
    async (mode) => {
      const host = document.createElement('firexport-test-host')
      const shadow = host.attachShadow({ mode })
      const container = document.createElement('div')

      shadow.append(container)
      document.body.append(host)
      root = createRoot(container)
      await startFeatureSwitches()

      act(() => {
        root?.render(
          <FeatureHost features={['firestore/document/copy', 'firestore/document/edit']}>
            <Feature id="firestore/document/copy">
              <i>copy</i>
            </Feature>
            <Feature id="firestore/document/edit">
              <i>edit</i>
            </Feature>
          </FeatureHost>,
        )
      })

      const texts = () => [...container.querySelectorAll('i')].map((el) => el.textContent)
      const turn = (key: 'firestore/document/copy' | 'firestore/document/edit', isOn: boolean) =>
        act(async () => {
          await setFeatureOn(key, isOn)
        })

      expect(texts()).toEqual(['copy', 'edit'])

      await turn('firestore/document/copy', false)
      expect(texts()).toEqual(['edit'])
      expect(host.hasAttribute('data-firexport-off')).toBe(false)

      await turn('firestore/document/edit', false)
      expect(texts()).toEqual([])
      expect(host.hasAttribute('data-firexport-off')).toBe(true)

      await turn('firestore/document/copy', true)
      expect(texts()).toEqual(['copy'])
      expect(host.hasAttribute('data-firexport-off')).toBe(false)
    },
  )
})

describe('the script in the view switcher', () => {
  const DATA = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers'
  const SEGMENT = '[data-firexport-js-query]'
  const ctx = { isInvalid: false }

  const setUrl = (href: string) => {
    ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(href)
  }

  async function open(href: string) {
    vi.resetModules()
    const { checkAndRenderFirestoreJsQuery } = await import('../entrypoints/app.content/firestore/jsQuery/gate')

    document.body.innerHTML =
      '<main><fire-canvas-bar><mat-button-toggle-group><mat-button-toggle class="mat-button-toggle"></mat-button-toggle>' +
      '</mat-button-toggle-group></fire-canvas-bar></main>'
    setUrl(href)
    await checkAndRenderFirestoreJsQuery(null, new URL(href), ctx as never)
    await vi.advanceTimersByTimeAsync(500)
  }

  const setOff = async (...off: string[]) => {
    await fakeBrowser.storage.local.set({ featureSwitches: { off } })
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    // The script slot is shown only in builds with Google sign-in.
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ permissions: ['storage', 'identity'] } as any)
    ctx.isInvalid = false
    mocks.routeConsole.mockClear()
    mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: any) => {
      const shadowHost = document.createElement(options.name)
      let mounted: unknown

      return {
        shadowHost,
        mount: () => {
          options.anchor().after(shadowHost)
          mounted = options.onMount(shadowHost)
        },
        remove: () => {
          options.onRemove(mounted)
          shadowHost.replaceChildren()
          shadowHost.remove()
        },
      }
    })
  })

  afterEach(async () => {
    ctx.isInvalid = true
    await vi.advanceTimersByTimeAsync(500)
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('turning it off removes the slot and turning it on brings it back, without navigating anywhere from another view', async () => {
    await open(`${DATA}?view=panel-view`)
    expect(document.querySelectorAll(SEGMENT)).toHaveLength(1)

    await setOff('firestore/view-switch/script')
    expect(document.querySelector(SEGMENT)).toBeNull()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(document.querySelector(SEGMENT)).toBeNull()
    expect(mocks.routeConsole).not.toHaveBeenCalled()

    await setOff()
    expect(document.querySelectorAll(SEGMENT)).toHaveLength(1)
  })

  it('shows neither the slot nor the screen in a build without `identity` in the manifest', async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ permissions: ['storage'] } as any)

    await open(`${DATA}?view=panel-view`)
    expect(document.querySelector(SEGMENT)).toBeNull()

    await open(`${DATA}?view=script`)
    expect(document.querySelector('.screen')).toBeNull()
  })

  it('turning it off on the Script screen removes the screen too and replaces it with Panel view at the same path', async () => {
    await open(`${DATA}?view=script`)
    expect(document.querySelector('.screen')).not.toBeNull()

    await setOff('firestore/view-switch/script')

    expect(document.querySelector('.screen')).toBeNull()
    expect(document.querySelector(SEGMENT)).toBeNull()
    expect(mocks.routeConsole).toHaveBeenCalledWith(`${DATA}?view=panel-view`, { replace: true })
  })
})
