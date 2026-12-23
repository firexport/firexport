import { getLocale, setLocale } from '../../utils/i18n/current'
import { resolveLocale } from '../../utils/i18n/locale'
import { CONSOLE_LANG_KEY } from '../../utils/i18n/uiLanguage'

// The language of the text the extension draws in the console: it **follows the language the console chose** (decided
// 2026-09-24, docs/i18n-language-selection.md, "Requirements"). The reference is the console's `<html lang>`
// (`document.documentElement.lang`). It holds the result the console chose after taking `hl`, the account language,
// supported languages and fallbacks into account, so we read only the result and do not implement those rules again.
// `browser.i18n` (the browser UI language) and `hl` in the URL are not the reference inside the console: with a Korean
// account in an English Chrome, the console is Korean.
//
// An empty value or an unknown language means English (utils/i18n/locale.ts). When the value changes (the account
// language was changed), a single `MutationObserver` follows it. Whether it ever changes without a page reload has not
// been measured ("Unknowns" in the same document). If it does, we follow it then; if not, the observer simply stays
// idle.
//
// **The last value seen is written to `storage.local`**, and the toolbar popup uses it (the popup is outside the
// console and has no console DOM, utils/i18n/uiLanguage.ts). It is only the console's language value, not user data.

/** The console's raw `<html lang>`. An empty string if there is none. */
export function readConsoleLang(): string {
  return typeof document === 'undefined' ? '' : (document.documentElement?.lang ?? '')
}

/**
 * Reads the console's language, sets it as the current language, and follows its changes. Calling the returned function
 * stops watching. It does not throw: even if the language cannot be determined, the text is drawn in English.
 */
export function startConsoleLocale(): () => void {
  const apply = () => {
    const lang = readConsoleLang()

    setLocale(resolveLocale(lang))
    rememberConsoleLang(lang)
  }

  apply()

  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.documentElement) {
    return () => {}
  }

  const observer = new MutationObserver(apply)

  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })

  return () => {
    observer.disconnect()
  }
}

let remembered: string | null = null

/** Does not write the same value again. A failure is only logged: the popup just falls back to the browser rule. */
function rememberConsoleLang(lang: string): void {
  if (lang === remembered) {
    return
  }

  remembered = lang

  try {
    browser.storage.local.set({ [CONSOLE_LANG_KEY]: lang }).catch((e) => console.log(e))
  } catch (e) {
    console.log(e)
  }
}

/** @internal For tests to undo 'does not write the same value again'. */
export function resetRememberedConsoleLang(): void {
  remembered = null
}

/**
 * The two languages included in console events: `console_lang` is the console's raw `<html lang>` (an empty string
 * means it could not be read), and `ui_lang` is the language we actually drew with that value
 * (docs/i18n-language-selection.md, "Which languages are translated": so that the numbers that decide the order of
 * translation and the basis for choosing a translation are the same value). Neither is user data.
 */
export function langProps(): { console_lang: string; ui_lang: string } {
  return { console_lang: readConsoleLang(), ui_lang: getLocale() }
}
