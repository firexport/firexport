/** @vitest-environment happy-dom */
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// **This is a regression test.** The Firexport logo inside the console (2026-11-20,
// entrypoints/app.content/ui/FirexportLogo.tsx) follows `hideLogo` of the display settings (utils/displayOptions.ts).
// Hiding the logo removes the name too. What it pins: it is visible by default; when hiding is on, the logo and the
// name next to it (`Firexport`) go away together (with their box, while the title stays); the copy notice says
// 'Copied'; saving in the popup is followed without a reload; and the menu item inserted into the console's light DOM
// (ui/consoleMenu.ts) follows it too. The value is read once and kept in the module, so the module is loaded anew for
// each test.
//
// What cannot be seen here: the spacing of rows without the logo in the real console (happy-dom does no layout), and
// each of the more than twenty places one by one (they use the same component, so only one is checked here).

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.resetModules()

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

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
    }
  })
}

async function renderBrand() {
  const { FirexportLogo } = await import('../entrypoints/app.content/ui/FirexportLogo')

  act(() => {
    root.render(
      <div className="brand">
        <FirexportLogo size={14} />
        <span className="name">Firexport</span>
      </div>,
    )
  })
  await flush()
}

describe('FirexportLogo', () => {
  it('is visible by default, as the logo from the extension assets and as decoration', async () => {
    await renderBrand()

    const logo = container.querySelector<HTMLImageElement>('.brand img.logo')

    expect(logo?.getAttribute('src')).toBe(fakeBrowser.runtime.getURL('/icon/128.png'))
    expect(logo?.getAttribute('width')).toBe('14')
    expect(logo?.getAttribute('alt')).toBe('')
    expect(logo?.getAttribute('aria-hidden')).toBe('true')
  })

  it('does not draw the logo when hiding is on (and leaves no empty space)', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'device', hideLogo: true } })

    await renderBrand()

    expect(container.querySelector('img')).toBeNull()
  })

  it('follows a save in the popup without a reload', async () => {
    await renderBrand()

    expect(container.querySelector('img.logo')).not.toBeNull()

    await act(async () => {
      await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: true } })
    })
    await flush()

    expect(container.querySelector('img.logo')).toBeNull()

    await act(async () => {
      await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: false, popupTheme: 'dark' } })
    })
    await flush()

    expect(container.querySelector('img.logo')).not.toBeNull()
  })

  it('is visible when the setting cannot be read (the default)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValue(new Error('gone'))

    await renderBrand()

    expect(container.querySelector('img.logo')).not.toBeNull()
  })
})

describe('FirexportBrand: the logo and the name', () => {
  async function render(
    element: (module: typeof import('../entrypoints/app.content/ui/FirexportLogo')) => ReactElement,
  ) {
    const module = await import('../entrypoints/app.content/ui/FirexportLogo')

    act(() => {
      root.render(element(module))
    })
    await flush()
  }

  it('is the logo and the name `Firexport` by default, wrapped in a span of the given class when a box is given', async () => {
    await render(({ FirexportBrand }) => (
      <div className="head">
        <h2>Edit document</h2>
        <FirexportBrand size={14} className="doc-edit-brand" />
      </div>
    ))

    const brand = container.querySelector('span.doc-edit-brand')

    expect(brand?.querySelector('img.logo')).not.toBeNull()
    expect(brand?.querySelector('.name')?.textContent).toBe('Firexport')
  })

  it('also drops the name when hiding is on: the whole box is gone and the title in the same row stays', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: true } })

    await render(({ FirexportBrand }) => (
      <>
        <div className="head">
          <h2>Edit document</h2>
          <FirexportBrand size={14} className="doc-edit-brand" />
        </div>
        <div className="brand">
          <FirexportBrand size={14} />
          <span className="title">Go to document</span>
        </div>
      </>
    ))

    expect(container.querySelector('.doc-edit-brand')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).not.toContain('Firexport')
    expect(container.querySelector('.brand')?.textContent).toBe('Go to document')
  })

  it('the done notice (ui/DoneToast.tsx) keeps only its text, without the separator dot', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: true } })
    const { DoneToast } = await import('../entrypoints/app.content/ui/DoneToast')

    act(() => {
      root.render(<DoneToast text="Imported 3 documents" />)
    })
    await flush()

    expect(container.querySelector('.copied-toast')?.textContent).toBe('Imported 3 documents')
  })

  it('the copy notice of the Panel view is "Copied", without the logo and name after "Copied by"', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: true } })
    const { PanelDocCopy } = await import('../entrypoints/app.content/firestore/PanelDocCopy')

    act(() => {
      root.render(<PanelDocCopy target={{ path: 'users/u1', documentId: 'u1' }} />)
    })
    await flush()

    const toast = container.querySelector('.copied-toast')

    expect(toast?.textContent).toBe('Copied')
    expect(toast?.querySelector('img')).toBeNull()
  })

  it('when not hidden, the copy notice is "Copied by" + logo + name as before', async () => {
    const { PanelDocCopy } = await import('../entrypoints/app.content/firestore/PanelDocCopy')

    act(() => {
      root.render(<PanelDocCopy target={{ path: 'users/u1', documentId: 'u1' }} />)
    })
    await flush()

    const toast = container.querySelector('.copied-toast')

    expect(toast?.textContent).toBe('Copied byFirexport')
    expect(toast?.querySelector('img.logo')).not.toBeNull()
  })
})

describe('item inserted into a console menu (ui/consoleMenu.ts)', () => {
  async function prepend() {
    const { startLogoPreference } = await import('../entrypoints/app.content/ui/FirexportLogo')
    const { prependConsoleMenuItem } = await import('../entrypoints/app.content/ui/consoleMenu')

    // INFO: The content script begins reading when it starts (index.ts). The menu is created when the user presses ⋮,
    // so by then the value has been read.
    startLogoPreference()
    await flush()

    const content = document.createElement('div')

    container.append(content)

    return prependConsoleMenuItem(content, 'doc-rename', 'Change document ID', () => {})
  }

  it('has the logo after the text by default', async () => {
    const item = await prepend()

    expect(item.textContent).toBe('Change document ID')
    expect(item.querySelector('img')?.getAttribute('src')).toBe(fakeBrowser.runtime.getURL('/icon/128.png'))
  })

  it('has only the text when hiding is on', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: true } })

    const item = await prepend()

    expect(item.textContent).toBe('Change document ID')
    expect(item.querySelector('img')).toBeNull()
  })
})
