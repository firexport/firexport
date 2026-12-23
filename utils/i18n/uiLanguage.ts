import { resolveLocale } from './locale'
import type { Locale } from './locale'

// The language of the pages the extension draws **outside** the console (the toolbar popup, the read meter page), see
// docs/i18n-language-selection.md "How the language is chosen", item 2.
//
// 1. **The last seen `<html lang>` of the console**, which the content script writes to `storage.local`
//    (entrypoints/app.content/i18n.ts). This way the pages open in the same language as inside the console (decided
//    2026-09-24).
// 2. If it has never been seen (right after install), **the browser's rule**: `browser.i18n.getUILanguage()`. Chrome
//    uses this value to pick the extension name from `_locales`, so the language is the same as that of the name seen
//    in the store. The order in which a translation is looked up is the same too (utils/i18n/locale.ts).
// 3. When neither exists, English.
//
// It never throws: the fake `browser` of the tests has no `i18n`, and reading the storage can fail.

/**
 * The `storage.local` key where the content script keeps the last seen `<html lang>` of the console. It holds only that
 * one language value.
 */
export const CONSOLE_LANG_KEY = 'consoleLang'

/** The browser UI language (`browser.i18n.getUILanguage()`). An empty string if there is none. */
export function readBrowserUiLanguage(): string {
  try {
    const lang = browser.i18n?.getUILanguage?.()

    return typeof lang === 'string' ? lang : ''
  } catch (e) {
    console.log(e)
    return ''
  }
}

/** The last seen `<html lang>` of the console. An empty string if there is none or it cannot be read. */
export async function readLastConsoleLang(): Promise<string> {
  try {
    const stored = await browser.storage.local.get(CONSOLE_LANG_KEY)
    const lang = stored?.[CONSOLE_LANG_KEY]

    return typeof lang === 'string' ? lang : ''
  } catch (e) {
    console.log(e)
    return ''
  }
}

/** The language that a page outside the console draws in, in the order above. */
export async function resolveUiLocale(): Promise<Locale> {
  const consoleLang = await readLastConsoleLang()

  return resolveLocale(consoleLang !== '' ? consoleLang : readBrowserUiLanguage())
}
