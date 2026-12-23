import type { Locale } from '../locale'
import { de } from './de.ts'
import { en } from './en.ts'
import type { Messages } from './en.ts'
import { es } from './es.ts'
import { fr } from './fr.ts'
import { ja } from './ja.ts'
import { ko } from './ko.ts'
import { pt } from './pt.ts'
import { zh } from './zh.ts'
import { zhTW } from './zh-TW.ts'

// The table of texts for each language. English (`en.ts`) is the source and the others follow its shape (`Messages`)
// exactly: `pnpm compile` catches a missing key or different function arguments, and test/i18n.messages.test.ts catches
// empty values and lost placeholders (`{column}` and so on).
//
// **The files in this directory must be pure**: only text and functions, without `browser`, DOM or `#imports`. The Tier
// 2 harness (scripts/console-export-verify.mjs) imports these files as they are in Node to recognize alert texts in any
// language.

export const MESSAGES: { [locale in Locale]: Messages } = {
  en,
  es,
  pt,
  ja,
  ko,
  fr,
  de,
  zh,
  'zh-TW': zhTW,
}

export function messagesFor(locale: Locale): Messages {
  return MESSAGES[locale]
}

export type { Messages }
