/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { App } from '../entrypoints/popup/App'
import { resetLocale, setLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { CONSOLE_LANG_KEY, readBrowserUiLanguage, resolveUiLocale } from '../utils/i18n/uiLanguage'
import { flushAsync } from './helpers/firestoreApp'

// This is a regression test. It asserts as the correct behavior the order in which pages **outside** the console (the
// toolbar popup, the meter) pick their language (decided 2026-09-24, docs/i18n-language-selection.md, "How the language
// is chosen", item 2): the `<html lang>` of the console last seen → the browser UI language
// (`browser.i18n.getUILanguage()`) → English. It also checks that the popup is really drawn in the chosen language.

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  resetLocale()

  fakeBrowser.runtime.onMessage.addListener((_message: any, _sender, sendResponse) => {
    sendResponse({ data: null })
    return true
  })

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  resetLocale()
  delete (fakeBrowser as any).i18n
})

function stubUiLanguage(lang: string | undefined) {
  ;(fakeBrowser as any).i18n = lang === undefined ? undefined : { getUILanguage: () => lang }
}

describe('the language outside the console: resolveUiLocale', () => {
  it('the language of the console last seen comes first: Korean if the console was Korean, even in an English browser', async () => {
    await fakeBrowser.storage.local.set({ [CONSOLE_LANG_KEY]: 'ko' })
    stubUiLanguage('en-US')

    expect(await resolveUiLocale()).toBe('ko')
  })

  it('uses the browser UI language if the console was never seen, in the order Chrome picks from _locales (pt-BR → pt)', async () => {
    stubUiLanguage('pt-BR')

    expect(await resolveUiLocale()).toBe('pt')
  })

  it('does not fall back to the browser even if the console language is one we do not know (or an empty value was written): that just means English', async () => {
    // The content script writes the console's raw lang. A console shown in `id` means the console knows that language;
    // we have no translation for it, so it is English. Going by the browser language (Korean) would make us differ from
    // the console.
    await fakeBrowser.storage.local.set({ [CONSOLE_LANG_KEY]: 'id' })
    stubUiLanguage('ko')

    expect(await resolveUiLocale()).toBe('en')
  })

  it('is English without either: the fake browser of the tests has no i18n', async () => {
    stubUiLanguage(undefined)

    expect(readBrowserUiLanguage()).toBe('')
    expect(await resolveUiLocale()).toBe('en')
  })

  it('falls back to English even when reading storage throws', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    stubUiLanguage(undefined)

    expect(await resolveUiLocale()).toBe('en')
  })
})

describe('toolbar popup: draws in the chosen language', () => {
  it('draws the console button rows, the plan and the footer links in Korean for Korean', async () => {
    setLocale('ko')

    await act(async () => {
      root.render(<App />)
    })
    await flushAsync()

    expect(container.querySelector('.section-title')?.textContent).toBe(MESSAGES.ko.popup.features.title)
    expect(container.querySelector('a.primary')?.textContent).toContain(MESSAGES.ko.popup.openConsole)
    expect(container.querySelector('footer .row a')?.textContent?.trim()).toBe(MESSAGES.ko.popup.changelog)
    // Since 2026-10-06 the last item of the footer is the button that opens the feedback view (before that it was a
    // line with the email address, which moved to the feedback view). Since 2026-12-13 the button that opens the news
    // view comes first (popup/NewsView.tsx).
    expect([...container.querySelectorAll('footer .row button')].map((button) => button.textContent)).toEqual([
      MESSAGES.ko.news.title,
      MESSAGES.ko.popup.feedback,
    ])
    // The two buttons in the header: the read meter (2026-09-27) and settings (the clock for recent queries was removed
    // on 2026-10-23).
    expect(
      [...container.querySelectorAll('.header-button')].map((button) => button.getAttribute('aria-label')),
    ).toEqual([MESSAGES.ko.popup.readMeter, MESSAGES.ko.popup.settings])
  })

  // From 2026-10-06 to 11-23 the second line of the Basic card on the first screen opened the landing site's roadmap in
  // the popup's language (the nine URLs were pinned here as text). It was removed when the landing site dropped every
  // line saying that more features are coming. The card now has the plan name (Free, not translated) and one line in
  // that language.
  it.each(['en', 'es', 'pt', 'ja', 'ko', 'fr', 'de', 'zh', 'zh-TW'] as const)(
    '%s: the Free card on the first screen has the name and one line in that language, and no roadmap link',
    async (locale) => {
      setLocale(locale)

      await act(async () => {
        root.render(<App />)
      })
      await flushAsync()

      const card = container.querySelector('.plan-badge')?.closest('.card')

      expect(card?.querySelector('.plan-badge')?.textContent).toBe('Free')
      expect([...(card?.querySelectorAll('.blurb') ?? [])].map((el) => el.textContent)).toEqual([
        MESSAGES[locale].popup.basicBlurb,
      ])
      expect(container.querySelector('a[href*="/roadmap/"]')).toBeNull()
    },
  )

  it('is English when no language is set', async () => {
    await act(async () => {
      root.render(<App />)
    })
    await flushAsync()

    expect(container.querySelector('.section-title')?.textContent).toBe('Added to the Firebase console')
  })
})
