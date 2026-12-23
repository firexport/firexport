// The language of the text the extension draws (2026-09-27, docs/i18n-language-selection.md).
//
// **The language value comes from outside**: inside the console it is the console's `<html lang>`
// (entrypoints/app.content/i18n.ts); outside it (the toolbar popup, the meter page) it is the `lang` of the console
// last seen, and without that the browser UI language (utils/i18n/uiLanguage.ts). This file has only the **rule that
// maps** that value to one of the translations we have, in the same order in which Chrome picks from `_locales`: the
// full tag (`pt-BR`) first, then its first part (`pt`), and English if neither exists.
//
// The languages with a translation are ones the console is shown in ("Which languages are translated" in the same
// document). The console is not shown in languages it does not know (Indonesian, Turkish, Arabic …), so we do not have
// them either and fall back to English.

/** The languages with a translation. The values are the file names in `utils/i18n/messages/`. */
export const LOCALES = ['en', 'es', 'pt', 'ja', 'ko', 'fr', 'de', 'zh', 'zh-TW'] as const

export type Locale = (typeof LOCALES)[number]

export const DEFAULT_LOCALE: Locale = 'en'

/**
 * The cases where the full tag goes to a different translation than its first part. Lowercase tag → locale.
 *
 * - Chinese has two, Simplified (`zh`) and Traditional (`zh-TW`). Traditional comes as the tags for Taiwan, Hong Kong
 *   and Macau, and as the `Hant` script tag. If the console gives only `zh` as `<html lang>` (the 2026-09-06
 *   measurement has only `hl=zh-CN` → `zh`), it is Simplified: we cannot tell apart what the console does not.
 * - Portuguese has only the Brazilian one, as in the console (`hl=pt-BR` → `pt`). `pt-PT` goes there too.
 */
const FULL_TAGS: { [tag: string]: Locale } = {
  'zh-tw': 'zh-TW',
  'zh-hk': 'zh-TW',
  'zh-mo': 'zh-TW',
  'zh-hant': 'zh-TW',
  'zh-hant-tw': 'zh-TW',
  'zh-hant-hk': 'zh-TW',
  'zh-cn': 'zh',
  'zh-sg': 'zh',
  'zh-hans': 'zh',
  'zh-hans-cn': 'zh',
}

/**
 * Maps one language tag to a translation we have. `pt-BR`, `pt_BR` → `pt`, `zh-TW` → `zh-TW`, `ES-419` → `es`, unknown
 * or empty value → English. Both `-` and `_` are accepted as separators (Chrome's `_locales` uses `_`, HTML's `lang`
 * uses `-`).
 */
export function resolveLocale(tag: string | null | undefined): Locale {
  if (typeof tag !== 'string') {
    return DEFAULT_LOCALE
  }

  const normalized = tag.trim().toLowerCase().replaceAll('_', '-')

  if (normalized === '') {
    return DEFAULT_LOCALE
  }

  const full = FULL_TAGS[normalized]

  if (full !== undefined) {
    return full
  }

  const base = normalized.split('-')[0] ?? ''

  for (const locale of LOCALES) {
    if (locale.toLowerCase() === normalized || locale.toLowerCase() === base) {
      return locale
    }
  }

  return DEFAULT_LOCALE
}

/** Whether this value is exactly one of our locale names (when reading back a stored value). */
export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

/**
 * The landing site's privacy policy (2026-11-06, the link at the end of the popup's Google account screen). The list of
 * cloud save facts that was removed from the screen (what is stored where, who can read it, and when it is deleted) is
 * there. No language prefix is added: whether that page exists in nine languages has not been measured.
 */
export const PRIVACY_URL = 'https://firexport.dev/privacy/'
