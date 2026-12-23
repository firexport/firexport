/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { FirestoreApp } from '../entrypoints/app.content/firestore/App'
import {
  langProps,
  readConsoleLang,
  resetRememberedConsoleLang,
  startConsoleLocale,
} from '../entrypoints/app.content/i18n'
import { trackPageView, trackUiView } from '../entrypoints/app.content/views'
import { getLocale, getMessages, resetLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { CONSOLE_LANG_KEY } from '../utils/i18n/uiLanguage'
import { flushAsync, stubBackground } from './helpers/firestoreApp'

// This is a regression test. It asserts as the correct behavior that the text the extension draws in the console
// **follows the console's `<html lang>`** (decided 2026-09-24, docs/i18n-language-selection.md): Korean in a Korean
// console, following the value when it changes, English for an unknown or empty value, the last value seen written to
// `storage.local` for the popup, and `console_lang` and `ui_lang` included in console events. Even when the label text
// changes, the `data-item` that Tier 2 looks for stays the same.

let root: Root
let container: HTMLDivElement
let stop: (() => void) | null = null

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())

  document.documentElement.lang = ''
  resetLocale()
  resetRememberedConsoleLang()

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  stop?.()
  stop = null

  await act(async () => {
    root.unmount()
  })

  container.remove()
  document.documentElement.lang = ''
  resetLocale()
  vi.unstubAllGlobals()
})

async function renderApp() {
  await act(async () => {
    root.render(<FirestoreApp />)
  })

  await flushAsync()
}

function menuItems() {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary')).map((button) => ({
    item: button.dataset.item,
    label: button.textContent,
  }))
}

/** Changes `<html lang>` and gives the MutationObserver time to run. */
async function setConsoleLang(lang: string) {
  await act(async () => {
    document.documentElement.lang = lang
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  })
}

describe('follows the <html lang> of the console', () => {
  it('draws the Export control in Korean in a Korean console, with the data-item of the menu unchanged (the Tier 2 contract)', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    stubBackground({ license: null })

    await renderApp()

    expect(getLocale()).toBe('ko')
    expect(container.querySelector('button.primary.export .text')?.textContent).toBe(MESSAGES.ko.export.label)
    expect(container.querySelector('.wrapper')?.getAttribute('title')).toBe(MESSAGES.ko.export.poweredBy(false))
    expect(menuItems()).toEqual([
      { item: 'export-csv', label: MESSAGES.ko.export.toCsv },
      { item: 'export-json', label: MESSAGES.ko.export.toJson },
      { item: 'settings', label: MESSAGES.ko.export.settings },
      { item: 'upgrade', label: MESSAGES.ko.export.upgrade },
    ])
    expect(container.querySelector('.dropdown button.secondary[data-item="export-json"]')).not.toBeNull()
  })

  it('redraws when the value changes: English → Japanese → a value the console does not know (English)', async () => {
    stop = startConsoleLocale()
    stubBackground({ license: null })

    await renderApp()

    expect(container.querySelector('button.primary.export .text')?.textContent).toBe('Export')

    await setConsoleLang('ja')

    expect(getLocale()).toBe('ja')
    expect(container.querySelector('button.primary.export .text')?.textContent).toBe(MESSAGES.ja.export.label)
    expect(menuItems()[1]).toEqual({ item: 'export-json', label: MESSAGES.ja.export.toJson })

    await setConsoleLang('id')

    expect(getLocale()).toBe('en')
    expect(container.querySelector('button.primary.export .text')?.textContent).toBe('Export')
  })

  it('maps a console value without a region (pt) to Brazilian Portuguese, and Traditional Chinese tags to zh-TW', async () => {
    document.documentElement.lang = 'pt'
    stop = startConsoleLocale()

    expect(getLocale()).toBe('pt')

    await setConsoleLang('zh-TW')

    expect(getLocale()).toBe('zh-TW')
  })

  it('writes the last value seen to storage.local for the popup to use, and does not write the same value again', async () => {
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()

    await setConsoleLang('ko')
    await setConsoleLang('de')

    expect(set.mock.calls.map(([items]) => items)).toEqual([{ [CONSOLE_LANG_KEY]: 'ko' }, { [CONSOLE_LANG_KEY]: 'de' }])
    expect(await fakeBrowser.storage.local.get(CONSOLE_LANG_KEY)).toEqual({ [CONSOLE_LANG_KEY]: 'de' })
  })

  it('includes console_lang (as is) and ui_lang (the language drawn) in console events', async () => {
    const trackCalls = stubBackground({ license: null })

    document.documentElement.lang = 'zh-CN'
    stop = startConsoleLocale()

    expect(readConsoleLang()).toBe('zh-CN')
    expect(langProps()).toEqual({ console_lang: 'zh-CN', ui_lang: 'zh' })

    trackPageView()
    trackUiView('export_button')
    await flushAsync()

    expect(trackCalls.map((call) => [call.event, call.props])).toEqual([
      ['page_view', { console_lang: 'zh-CN', ui_lang: 'zh' }],
      ['ui_view', { ui: 'export_button', console_lang: 'zh-CN', ui_lang: 'zh' }],
    ])
  })

  it('alert texts are in the language of that moment too', () => {
    document.documentElement.lang = 'es'
    stop = startConsoleLocale()

    expect(getMessages().alert.noData).toBe(MESSAGES.es.alert.noData)
    expect(getMessages().alert.rowWarning(3, 10)).toBe(MESSAGES.es.alert.rowWarning(3, 10))
  })

  it('is English when no language is set (tests)', async () => {
    stubBackground({ license: null })

    await renderApp()

    expect(getLocale()).toBe('en')
    expect(menuItems().map((entry) => entry.label)).toEqual([
      'Export to CSV',
      'Export to JSON',
      'Settings',
      '🚀 Upgrade',
    ])
  })
})
