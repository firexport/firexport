/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// **This is a regression test.** The clock icon in the document header (firestore/history/PanelDocHistory.tsx,
// 2026-10-23). What it pins: it opens the dialog only on real user input and only while the document panel of that path
// is on the screen, and what is read and written is that path in the database of the **URL** at the moment of the
// click. The click does not bubble to the console's header. The plan and the connection are not checked here (the
// dialog does that).

const mocks = vi.hoisted(() => ({
  open: vi.fn(async () => true),
  panel: { value: true },
  trusted: { value: true },
  href: { value: 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers~2Fu1' },
}))

vi.mock('../entrypoints/app.content/firestore/history/dialogHost', () => ({ openDocHistoryDialog: mocks.open }))
vi.mock('../entrypoints/app.content/firestore/panelDoc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/panelDoc')>()),
  findPanelShowing: () => (mocks.panel.value ? document.createElement('f7e-panel') : null),
}))
vi.mock('../entrypoints/app.content/consoleLocation', () => ({ consoleHref: () => mocks.href.value }))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({ isUserGesture: () => mocks.trusted.value }))

const { PanelDocHistory } = await import('../entrypoints/app.content/firestore/history/PanelDocHistory')

let root: Root
let container: HTMLDivElement
let headerClicks: number

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  mocks.open.mockClear()
  mocks.panel.value = true
  mocks.trusted.value = true
  headerClicks = 0
  // The console's header: an ancestor of our React root (the host).
  const header = document.createElement('div')
  header.addEventListener('click', () => {
    headerClicks += 1
  })
  container = document.createElement('div')
  header.append(container)
  document.body.append(header)
  root = createRoot(container)
  act(() => {
    root.render(<PanelDocHistory target={{ path: 'users/u1', documentId: 'u1' }} />)
  })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.parentElement?.remove()
})

function button(): HTMLButtonElement {
  return container.querySelector('button.panel-doc-history') as HTMLButtonElement
}

describe('the history icon', () => {
  it('a click opens the dialog with the database of the URL and that path, without bubbling to the console header', () => {
    // Since 2026-11-17 free users can use the one most recent version too, so the tooltip does not mention a plan.
    expect(button().getAttribute('aria-label')).toBe('Document history — view and restore past versions')

    act(() => {
      button().click()
    })

    expect(mocks.open).toHaveBeenCalledWith(
      { path: 'users/u1', databasePrefix: 'projects/demo/databases/(default)' },
      button(),
    )
    expect(headerClicks).toBe(0)
  })

  it('does not open when the input is not from the user', () => {
    mocks.trusted.value = false

    act(() => {
      button().click()
    })

    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('does not open when the panel of that path is not on the screen', () => {
    mocks.panel.value = false

    act(() => {
      button().click()
    })

    expect(mocks.open).not.toHaveBeenCalled()
  })
})
