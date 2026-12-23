/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { ReadMeterTab } from '../entrypoints/app.content/firestore/ReadMeterTab'
import { en } from '../utils/i18n/messages/en'

/** The name of the tab, from the language table (2026-09-27). The tests set no language, so it is English. */
const READ_METER_TAB_LABEL = en.readMeterTab.label
import { flushAsync } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// The **tab** of the read meter (firestore/ReadMeterTab.tsx). Where it attaches is covered by
// checkAndRenderReadMeterTab.gate.test.ts, and the opening side by background.openReadMeter.test.ts. This file covers
// the order of things on a click.
//
// **This is a regression test.** It guards four things.
//  - It opens **after** writing. In the other order, the opened page would not see the last counts of this tab.
//  - Two clicks open it once. A click while it is opening is ignored (two meter tabs must not open).
//  - `console_tool` (`read_meter`, `outcome: 'open'`) is sent only when it opened, without user data.
//  - It does not ask for the license. The tab is shown to everyone, and the opened page makes any distinction.
//
// The counting side (`./readMeter`) is a fake: only what was called and when is checked here. The counting rules belong
// to its own tests.

const mocks = vi.hoisted(() => ({
  flushReadMeter: vi.fn(),
  currentReadMeterSessionId: vi.fn(),
}))

vi.mock('../entrypoints/app.content/firestore/readMeter', () => ({
  flushReadMeter: mocks.flushReadMeter,
  currentReadMeterSessionId: mocks.currentReadMeterSessionId,
}))

const SESSION = 'b3c1c2de-0f5e-4a8d-9a57-2b1f5e0c9d11'

type Step = { step: 'flush' } | { step: 'message'; type: string; data: any }

let steps: Step[]
let root: Root
let container: HTMLDivElement
/** The envelope that the background returns for `openReadMeter`. */
let openResponse: () => unknown

function stubBackground() {
  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    steps.push({ step: 'message', type: message?.type, data: message?.data })

    if (message?.type === 'openReadMeter') {
      sendResponse(openResponse())
      return true
    }

    sendResponse({ data: null })
    return true
  })
}

function messages(type: string) {
  return steps.filter(
    (step): step is Extract<Step, { step: 'message' }> => step.step === 'message' && step.type === type,
  )
}

function button() {
  const element = container.querySelector<HTMLButtonElement>('button.read-meter-tab')

  if (!element) {
    throw new Error('no read meter tab')
  }

  return element
}

async function render() {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  await act(async () => {
    root.render(<ReadMeterTab />)
  })
}

async function click() {
  await act(async () => {
    button().click()
  })
}

beforeEach(() => {
  steps = []
  openResponse = () => ({ data: { opened: true }, error: null })

  mocks.flushReadMeter.mockReset()
  mocks.flushReadMeter.mockImplementation(async () => {
    steps.push({ step: 'flush' })
  })
  mocks.currentReadMeterSessionId.mockReset()
  mocks.currentReadMeterSessionId.mockReturnValue(SESSION)

  stubBackground()
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

describe('ReadMeterTab: appearance', () => {
  it('is one button with the logo, the name and the new-tab icon. Its name says that it opens in a new tab', async () => {
    await render()

    expect(container.querySelectorAll('button')).toHaveLength(1)
    expect(button().type).toBe('button')
    expect(button().textContent).toBe('Console usage')
    expect(button().getAttribute('aria-label')).toBe(READ_METER_TAB_LABEL)
    expect(button().title).toBe(READ_METER_TAB_LABEL)
    // The visible text is the beginning of the name (label in name).
    expect(READ_METER_TAB_LABEL.startsWith('Console usage')).toBe(true)
    expect(READ_METER_TAB_LABEL).toContain('opens in a new tab')

    const logo = button().querySelector('img.logo')
    expect(logo?.getAttribute('src')).toBe(fakeBrowser.runtime.getURL('/icon/128.png'))
    // Decoration: the button carries the name.
    expect(logo?.getAttribute('alt')).toBe('')
    expect(button().querySelector('.icon svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('is not a console tab: it has no active state (aria-selected, role=tab)', async () => {
    await render()

    expect(button().getAttribute('role')).toBeNull()
    expect(button().getAttribute('aria-selected')).toBeNull()
    expect(button().className).toBe('read-meter-tab')
  })

  it('sends nothing just by rendering, and does not ask for the license either', async () => {
    await render()
    await flushAsync()

    expect(steps).toEqual([])
    expect(mocks.flushReadMeter).not.toHaveBeenCalled()
  })
})

describe('ReadMeterTab: on click', () => {
  it('writes the counts of this tab first, then opens the meter with this session', async () => {
    await render()
    await click()
    await flushAsync()

    const firstTwo = steps.slice(0, 2)
    expect(firstTwo).toEqual([
      { step: 'flush' },
      { step: 'message', type: 'openReadMeter', data: { session: SESSION } },
    ])
    expect(mocks.flushReadMeter).toHaveBeenCalledTimes(1)
  })

  it('sends one console_tool when it opened: read_meter/open, and carries nothing else', async () => {
    await render()
    await click()
    await flushAsync()

    const tracks = messages('track').map((step) => step.data)

    expect(tracks).toHaveLength(1)
    expect(tracks[0].event).toBe('console_tool')
    expect(tracks[0].props).toEqual({ tool: 'read_meter', outcome: 'open', ...LANG })
    // Sent after opening.
    expect(steps.findIndex((step) => step.step === 'message' && step.type === 'track')).toBeGreaterThan(
      steps.findIndex((step) => step.step === 'message' && step.type === 'openReadMeter'),
    )
  })

  it('two clicks open it once: a second click before the write is done is ignored', async () => {
    let release!: () => void
    mocks.flushReadMeter.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            steps.push({ step: 'flush' })
            resolve()
          }
        }),
    )

    await render()
    await act(async () => {
      button().click()
      button().click()
    })
    await click()

    release()
    await flushAsync()

    expect(mocks.flushReadMeter).toHaveBeenCalledTimes(1)
    expect(messages('openReadMeter')).toHaveLength(1)
    expect(messages('track')).toHaveLength(1)
  })

  it('a click after it has opened opens it again: only clicks during opening are blocked', async () => {
    await render()
    await click()
    await flushAsync()
    await click()
    await flushAsync()

    expect(mocks.flushReadMeter).toHaveBeenCalledTimes(2)
    expect(messages('openReadMeter')).toHaveLength(2)
    expect(messages('track')).toHaveLength(2)
  })
})

describe('ReadMeterTab: failure', () => {
  it('opens even when the write throws: the page shows the counts written so far', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    mocks.flushReadMeter.mockImplementationOnce(async () => {
      throw new Error('quota')
    })

    await render()
    await click()
    await flushAsync()

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'quota' }))
    expect(messages('openReadMeter')).toHaveLength(1)
    expect(messages('track')).toHaveLength(1)
  })

  it('sends no console_tool when the background could not open it, and the next click tries again', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    openResponse = () => ({ data: null, error: { name: 'Error', message: 'no tab' } })

    await render()
    await click()
    await flushAsync()

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'no tab' }))
    expect(messages('openReadMeter')).toHaveLength(1)
    expect(messages('track')).toHaveLength(0)

    openResponse = () => ({ data: { opened: true }, error: null })
    await click()
    await flushAsync()

    expect(messages('openReadMeter')).toHaveLength(2)
    expect(messages('track')).toHaveLength(1)
  })
})
