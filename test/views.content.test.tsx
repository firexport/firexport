/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { ExportButton } from '../entrypoints/app.content/ui/ExportButton'
import { trackPageView, trackUiView } from '../entrypoints/app.content/views'
import { flushAsync } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// This is a regression test. It asserts **when and how many times** view events fire inside the console (2026-09-17,
// docs/analytics.md). The two dialogs (pricing_modal, license_modal) are covered by test/ui.upgrade.test.tsx, where
// page_view fires (URL changes) by test/appContent.entry.test.ts, and the cap and sending by
// test/analytics.views.test.ts. Here a single fakeBrowser listener stands in for the background.

type Track = { event: string; props: Record<string, any>; accountEmail: string | null }

function stubTrack(): Track[] {
  const tracks: Track[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'track') {
      tracks.push(message.data)
    }

    sendResponse({ data: null })
    return true
  })

  return tracks
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  document.head.querySelectorAll('meta[name="fbc-profile-acct"]').forEach((meta) => {
    meta.remove()
  })
})

const noop = () => {}

function renderExportButton(label = 'Export') {
  act(() => {
    root.render(
      <ExportButton
        label={label}
        onClick={noop}
        menu={[{ key: 'export-csv', label: 'Export to CSV', onClick: noop }]}
      />,
    )
  })
}

function hover(type: 'mouseover' | 'mouseout') {
  const more = container.querySelector('.more')

  if (!more) {
    throw new Error('no .more')
  }

  // React synthesizes onMouseEnter/Leave from mouseover/mouseout.
  act(() => {
    more.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }))
  })
}

describe('trackPageView / trackUiView', () => {
  it('sends the console account email along, as the same account_email that export uses', async () => {
    const tracks = stubTrack()
    const meta = document.createElement('meta')
    meta.name = 'fbc-profile-acct'
    meta.content = 'User@Example.com'
    document.head.append(meta)

    trackPageView()
    trackUiView('export_button')
    await flushAsync()

    expect(tracks).toEqual([
      { event: 'page_view', props: LANG, accountEmail: 'user@example.com' },
      { event: 'ui_view', props: { ui: 'export_button', ...LANG }, accountEmail: 'user@example.com' },
    ])
  })

  it('does not throw when the background does not answer: tracking does not block the screen', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    expect(() => {
      trackPageView()
      trackUiView('export_button')
    }).not.toThrow()
    await flushAsync()

    expect(log).toHaveBeenCalled()
  })
})

describe('ExportButton — export_button · export_menu', () => {
  it('fires export_button once when rendered, and not again on a re-render (even with a new label)', async () => {
    const tracks = stubTrack()

    renderExportButton('Export')
    renderExportButton('Exportieren')
    await flushAsync()

    expect(tracks.map((track) => track.props.ui)).toEqual(['export_button'])
  })

  it('fires export_menu only the first time the menu opens per mount, however many times it is hovered', async () => {
    const tracks = stubTrack()

    renderExportButton()
    hover('mouseover')
    hover('mouseout')
    hover('mouseover')
    hover('mouseout')
    await flushAsync()

    expect(tracks.map((track) => track.props.ui)).toEqual(['export_button', 'export_menu'])
  })

  it('fires no export_menu when the menu is not opened', async () => {
    const tracks = stubTrack()

    renderExportButton()
    await flushAsync()

    expect(tracks.map((track) => track.props.ui)).toEqual(['export_button'])
  })

  it('fires both again after a remount (when the console, an SPA, comes back to the query builder)', async () => {
    const tracks = stubTrack()

    renderExportButton()
    hover('mouseover')

    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)

    renderExportButton()
    hover('mouseover')
    await flushAsync()

    expect(tracks.map((track) => track.props.ui)).toEqual([
      'export_button',
      'export_menu',
      'export_button',
      'export_menu',
    ])
  })
})
