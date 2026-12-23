import { describe, expect, it } from 'vitest'
import { DEFAULT_LOCALE, LOCALES, isLocale, resolveLocale } from '../utils/i18n/locale'

// This is a regression test. It asserts as the correct behavior the rule that maps a language tag to one of the
// translations we have (2026-09-27, docs/i18n-language-selection.md, "How the language is chosen"): the full tag first,
// then its first part, and English if neither exists. This is the same order in which Chrome picks from `_locales`.

describe('resolveLocale', () => {
  it('maps every <html lang> value measured in the console (2026-09-06), with region-less pt and zh as Brazilian Portuguese and Simplified Chinese', () => {
    expect(resolveLocale('ko')).toBe('ko')
    expect(resolveLocale('ja')).toBe('ja')
    expect(resolveLocale('en')).toBe('en')
    expect(resolveLocale('es')).toBe('es')
    expect(resolveLocale('pt')).toBe('pt')
    expect(resolveLocale('de')).toBe('de')
    expect(resolveLocale('fr')).toBe('fr')
    expect(resolveLocale('zh')).toBe('zh')
  })

  it('tries the full tag first: Traditional Chinese comes as zh-TW, zh-HK or zh-Hant', () => {
    expect(resolveLocale('zh-TW')).toBe('zh-TW')
    expect(resolveLocale('zh-HK')).toBe('zh-TW')
    expect(resolveLocale('zh-Hant')).toBe('zh-TW')
    expect(resolveLocale('zh-Hant-TW')).toBe('zh-TW')
    expect(resolveLocale('zh-CN')).toBe('zh')
    expect(resolveLocale('zh-Hans')).toBe('zh')
  })

  it('falls back to the first part: region tags of the browser UI language (getUILanguage) and the underscore of Chrome _locales', () => {
    expect(resolveLocale('pt-BR')).toBe('pt')
    expect(resolveLocale('pt_BR')).toBe('pt')
    expect(resolveLocale('pt-PT')).toBe('pt')
    expect(resolveLocale('es-419')).toBe('es')
    expect(resolveLocale('es-ES')).toBe('es')
    expect(resolveLocale('en-US')).toBe('en')
    expect(resolveLocale('en-GB')).toBe('en')
    expect(resolveLocale('fr-CA')).toBe('fr')
    expect(resolveLocale('de-AT')).toBe('de')
    expect(resolveLocale('ja-JP')).toBe('ja')
    expect(resolveLocale('ko-KR')).toBe('ko')
  })

  it('ignores case and surrounding whitespace', () => {
    expect(resolveLocale('KO')).toBe('ko')
    expect(resolveLocale(' Pt-br ')).toBe('pt')
    expect(resolveLocale('ZH-tw')).toBe('zh-TW')
  })

  it('maps languages the console does not know (hl values where the console fell back to the account language), empty and missing values to English', () => {
    for (const tag of ['id', 'th', 'tr', 'ar', 'ru', 'hi', 'vi', 'nl', 'it', 'pl', '', '   ', 'x', '-']) {
      expect(resolveLocale(tag)).toBe('en')
    }

    expect(resolveLocale(null)).toBe('en')
    expect(resolveLocale(undefined)).toBe('en')
    expect(DEFAULT_LOCALE).toBe('en')
  })

  it('maps every translation we have to its own name', () => {
    for (const locale of LOCALES) {
      expect(resolveLocale(locale)).toBe(locale)
      expect(isLocale(locale)).toBe(true)
    }

    expect(isLocale('zh-tw')).toBe(false)
    expect(isLocale(3)).toBe(false)
  })
})
