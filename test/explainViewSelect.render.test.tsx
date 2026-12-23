/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { ExplainViewSelect } from '../entrypoints/app.content/firestore/ExplainViewSelect'
import type { ExplainScreen } from '../entrypoints/app.content/firestore/ExplainViewSelect'
import { chooseExplainView, currentExplainView } from '../entrypoints/app.content/firestore/explainView'
import { resetLocale, setLocale } from '../utils/i18n/current'

// **This is a regression test.** The view button of query explain (2026-10-23, firestore/ExplainViewSelect.tsx; it
// follows Notion's Mermaid block).
//  - The button is the icon of the current view and its name is "View: Raw". A click opens a box with three icons (Raw,
//    Split, Visual) in this order, with the current one pressed. Choosing one closes the box and returns the focus to
//    the button. A click outside or Escape closes it.
//  - Choosing changes the value of this tab and writes it to the device. Choosing the same one does nothing.
//  - Analytics: one `ui_view` `query_explain` (`screen`, `view`) on mount, and `console_tool` `query_explain_view`
//    (`screen`, `view`: the chosen one) on a choice.
//
// It is drawn inside a shadow root as in the real console (the outside click check looks at the host). **What this does
// not prove:** whether it appears in the same shape to the left of the console's copy button. That is style.scss, and
// it was measured in the real console.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))

let root: Root
let host: HTMLElement
let shadow: ShadowRoot
let container: HTMLDivElement

async function render(screen: ExplainScreen = 'firestore') {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  await act(async () => {
    root.render(<ExplainViewSelect screen={screen} />)
  })
}

function trigger() {
  const button = shadow.querySelector<HTMLButtonElement>('.explain-view-trigger')

  if (!button) {
    throw new Error('no trigger')
  }

  return button
}

function menu() {
  return shadow.querySelector<HTMLElement>('.explain-view-menu')
}

/** [view, name, pressed, tooltip] for each button of the box. */
function options() {
  return [...shadow.querySelectorAll<HTMLButtonElement>('.explain-view-option')].map((option) => [
    option.classList[1],
    option.getAttribute('aria-label'),
    option.getAttribute('aria-pressed'),
    option.title,
  ])
}

function option(view: string) {
  const button = shadow.querySelector<HTMLButtonElement>(`.explain-view-option.${view}`)

  if (!button) {
    throw new Error(`no option ${view}`)
  }

  return button
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
  })
}

async function press(element: HTMLElement, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }))
  })
}

async function pointerDown(element: EventTarget) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }))
  })
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.trackUiView.mockReset()
  mocks.trackConsoleTool.mockReset()
  // The value held by the tab lives in the module, so every case starts from Raw.
  await chooseExplainView('raw')

  host = document.createElement('firexport-firestore-query-explain-view')
  document.body.append(host)
  shadow = host.attachShadow({ mode: 'open' })
  container = document.createElement('div')
  shadow.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  resetLocale()
})

describe('button and box', () => {
  it('is closed at first, and the name of the button is the current view', async () => {
    await render()

    expect(trigger().getAttribute('aria-label')).toBe('View: Raw')
    expect(trigger().title).toBe('View: Raw')
    expect(trigger().getAttribute('aria-haspopup')).toBe('true')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(menu()).toBeNull()
  })

  it('a click opens Raw, Split and Visual in this order with only the current one pressed, and another click closes it', async () => {
    await render()

    await click(trigger())

    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(menu()?.id).toBe(trigger().getAttribute('aria-controls'))
    expect(menu()?.getAttribute('aria-label')).toBe('View')
    expect(options()).toEqual([
      ['raw', 'Raw', 'true', 'Raw — See the console’s output as is'],
      ['split', 'Split', 'false', 'Split — See the summary card above the raw output'],
      ['visual', 'Visual', 'false', 'Visual — See only the summary card'],
    ])

    await click(trigger())
    expect(menu()).toBeNull()
  })

  it('choosing closes the box, changes the value of this tab and the device, updates the button and returns the focus to it', async () => {
    await render()
    await click(trigger())

    await click(option('visual'))

    expect(menu()).toBeNull()
    expect(currentExplainView()).toBe('visual')
    await expect(fakeBrowser.storage.local.get('queryExplainView')).resolves.toEqual({ queryExplainView: 'visual' })
    expect(trigger().getAttribute('aria-label')).toBe('View: Visual')
    expect(shadow.activeElement).toBe(trigger())

    await click(trigger())
    expect(options().map((row) => row[2])).toEqual(['false', 'false', 'true'])
  })

  it('also draws a value changed from outside (the gate, another tab)', async () => {
    await render()

    await act(async () => {
      await chooseExplainView('split')
    })

    expect(trigger().getAttribute('aria-label')).toBe('View: Split')
  })

  it('choosing the current one only closes the box, without a write or analytics', async () => {
    await render()
    await click(trigger())

    await click(option('raw'))

    expect(menu()).toBeNull()
    expect(currentExplainView()).toBe('raw')
    await expect(fakeBrowser.storage.local.get(null)).resolves.toEqual({})
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })
})

describe('closing', () => {
  it('Escape closes it and returns the focus to the button', async () => {
    await render()
    await click(trigger())

    await press(option('split'), 'Escape')

    expect(menu()).toBeNull()
    expect(shadow.activeElement).toBe(trigger())
    expect(currentExplainView()).toBe('raw')
  })

  it('a click outside closes it, and a click inside the box does not', async () => {
    await render()
    await click(trigger())

    await pointerDown(option('split'))
    expect(menu()).not.toBeNull()

    await pointerDown(document.body)
    expect(menu()).toBeNull()
  })

  it('stops listening for outside clicks once closed', async () => {
    const removeEventListener = vi.spyOn(document, 'removeEventListener')
    await render()
    await click(trigger())

    await click(trigger())

    expect(removeEventListener).toHaveBeenCalledWith('pointerdown', expect.any(Function), true)
  })
})

describe('language and analytics', () => {
  it('is in Korean when the console is in Korean', async () => {
    setLocale('ko')
    await render()
    await click(trigger())

    expect(trigger().getAttribute('aria-label')).toBe('보기 방식: 원문')
    expect(options().map((row) => row[1])).toEqual(['원문', '분할', '시각화'])
  })

  it('sends one ui_view on mount with the screen and the current view, and no more on a redraw or a change of view', async () => {
    await chooseExplainView('split')
    await render('firestore_editor')
    await render('firestore_editor')
    await click(trigger())
    await click(option('visual'))

    expect(mocks.trackUiView.mock.calls).toEqual([['query_explain', { screen: 'firestore_editor', view: 'split' }]])
  })

  it('sends one console_tool on a choice, with the screen and the chosen view', async () => {
    await render('firestore_mongo')
    await click(trigger())

    await click(option('split'))

    expect(mocks.trackConsoleTool.mock.calls).toEqual([
      ['query_explain_view', { screen: 'firestore_mongo', view: 'split' }],
    ])
  })
})
