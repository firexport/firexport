import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOCALES } from '../utils/i18n/locale'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'

// This is a regression test. It asserts as the correct behavior that the nine language tables have **the same shape**
// (2026-09-27, see the header comment of utils/i18n/messages/index.ts). The type (`Messages`) catches keys and function
// arguments, but it cannot catch a value that is an empty string, an array of a different length, a lost placeholder
// where a component goes in the middle of a sentence (`{column}`, `{target}`, `{limit}`), or a function that throws or
// returns an empty string. Those are caught here.

type Node = string | number | boolean | Node[] | { [key: string]: Node } | ((...args: any[]) => unknown)

/**
 * Walks a table and calls `visit` for every leaf (text, function, array). A path looks like `notice.noun.timestamp`.
 */
function walk(node: Node, path: string, visit: (path: string, value: Node) => void): void {
  if (Array.isArray(node)) {
    visit(path, node)

    node.forEach((item, index) => {
      walk(item as Node, `${path}[${index}]`, visit)
    })

    return
  }

  if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      walk(value as Node, path === '' ? key : `${path}.${key}`, visit)
    }

    return
  }

  visit(path, node)
}

/** The kind of a leaf: the same place must hold the same kind. */
function kindOf(value: Node): string {
  if (Array.isArray(value)) {
    return `array:${value.length}`
  }

  if (typeof value === 'function') {
    return `function:${value.length}`
  }

  return typeof value
}

function leaves(table: Node): Map<string, Node> {
  const found = new Map<string, Node>()

  walk(table, '', (path, value) => {
    found.set(path, value)
  })

  return found
}

/** The placeholders in an English text. */
function placeholdersOf(text: string): string[] {
  return (text.match(/\{[a-z]+\}/g) ?? []).sort()
}

/**
 * Calls a function with plausible arguments: for numbers both 1 and 12,345 (singular and plural, digit grouping), for
 * text a single marker.
 */
function callSamples(fn: (...args: any[]) => unknown, path: string): string[] {
  const samples: string[] = []

  for (const count of [1, 12_345]) {
    const args = Array.from({ length: fn.length }, (_, index) => {
      if (path.startsWith('notice.what')) {
        return { count, noun: 'NOUN', others: 'OTHERS', predicate: 'PREDICATE' }
      }

      if (path === 'notice.noun' || path.startsWith('notice.noun.') || path.startsWith('notice.predicate.')) {
        return count === 1
      }

      if (path === 'export.poweredBy') {
        return count === 1
      }

      // Tells text arguments (`clock`, `path`, `unit`, `hint`, `shortcut`, `zone`, `label`, `fn`, `value`, `tier`,
      // `day`) from number arguments. When text is given where a number is expected, `n()` does not throw but returns
      // 'NaN', so this is caught by checking that no result contains NaN.
      const stringArgs: { [path: string]: number[] } = {
        'panelGoTo.loadedCount': [0],
        'panelGoTo.loadedOf': [1],
        'meter.moreCollections': [2],
        'meter.noteCount': [1],
        'meter.watching': [1],
        'meter.dayValue': [0, 2],
        'meter.dailyChart': [0],
        // Import in the console (2026-10-12): field names, column names, document IDs, reasons, and Google's text.
        'importDialog.fileErrors.csvHeaderDuplicate': [0],
        'importDialog.rowLine': [1, 2],
        'importDialog.runErrors.other': [0],
        'firestoreImport.typeOf': [0],
        'firestoreImport.problems.valueInvalid': [0, 1],
        'firestoreImport.problems.nestedArray': [0],
        // The wrong account warning of the import dialog (2026-10-13): the console's account and the chosen account
        // (emails).
        'importDialog.consoleMismatch': [0, 1],
        // Saving a whole-document edit with the Google account (2026-10-20): the console's account (email).
        'docEdit.google.connectHint': [0],
        // Document ID change (2026-10-23): the console's account (email).
        'docRename.connectRequired': [0],
        // Document history (2026-10-23): the account (email) and the time text the dialog makes with `t.intl`.
        'docHistory.connectRequired': [0],
        'docHistory.created': [0],
        'docHistory.jumped': [0],
        'docHistory.deletedBetween': [0, 1],
        'docHistory.confirmDocument': [0],
        'docHistory.confirmFields': [1],
        'docHistory.confirmRecreate': [0],
        // Edit user (2026-10-26; from 2026-10-24 to 10-26 it was `authClaims.*` of the claims dialog): the account that
        // writes (email), the provider ID, and the user (email …).
        'authEditUser.connectRequired': [0],
        'authEditUser.unlink': [0],
        'authEditUser.keepLinked': [0],
        'authEditUser.doneToast': [0],
        // Authentication import (2026-10-12): column names of the file, key names of the fields, and reserved claim
        // names.
        'authImport.fieldOf': [0],
        'authImport.problems.valueInvalid': [0],
        'authImport.problems.claimsReserved': [0],
        // Quick queries (2026-10-27): the names of quick queries in other places (joined with `listJoiner`).
        'quickQuery.elsewhere': [0],
        // The query result chart (2026-12-15): the time of the run (`14:03`) and field names.
        'resultChart.basis': [1],
        'resultChart.aggOf.sum': [0],
        'resultChart.aggOf.avg': [0],
        'resultChart.aggOf.count': [0],
        'resultChart.aggOf.countDistinct': [0],
        'resultChart.aggOf.min': [0],
        'resultChart.aggOf.max': [0],
        'resultChart.byColumn': [0],
        'resultChart.histogramOf': [0],
        'resultChart.titleOf': [0, 1],
        'resultChart.prompt.collection': [0],
        'resultChart.prompt.query': [0],
        'resultChart.dropped.x': [0],
        'resultChart.dropped.y': [0],
        'resultChart.dropped.series': [0],
        // Script (2026-12-16): names that cannot be used (`onSnapshot`, `require('fs')`).
        'jsQuery.errors.unavailable': [0],
      }
      const knownString =
        stringArgs[path]?.includes(index) ||
        /(clock|label|hint|shortcut|zone|fn|value|tier|day|path|collectionId|target)$/.test(path) ||
        [
          'meter.trimmed',
          'meter.since',
          'meter.tabClosed',
          'meter.tabOtherDatabase',
          'builder.fixToSee',
          'builder.undoHint',
          'builder.localTime',
          'builder.ofField',
          'builder.removeValue',
          'panelGoTo.button',
          'firestoreImport.button',
          'popup.advancedTier',
          // The version button in the popup's header (2026-11-19): a version like `v1.4.18`.
          'popup.upToDate',
          'popup.updating',
        ].includes(path)

      return knownString ? 'X' : count
    })

    samples.push(String(fn(...args)))
  }

  return samples
}

const EN = leaves(en as unknown as Node)

describe('language tables: shape', () => {
  it('has all nine languages, keyed by their locale names', () => {
    expect(Object.keys(MESSAGES).sort()).toEqual([...LOCALES].sort())
  })

  it.each(LOCALES)(
    '%s has exactly the same leaf paths and kinds as English (text, number of function arguments, array length)',
    (locale) => {
      const table = leaves(MESSAGES[locale] as unknown as Node)

      expect([...table.keys()].sort()).toEqual([...EN.keys()].sort())

      for (const [path, value] of EN) {
        expect({ path, kind: kindOf(table.get(path) as Node) }).toEqual({ path, kind: kindOf(value) })
      }
    },
  )

  it.each(LOCALES)(
    '%s has no empty text and keeps the placeholders of English ({column}, {target}, {limit})',
    (locale) => {
      const table = leaves(MESSAGES[locale] as unknown as Node)

      for (const [path, value] of EN) {
        if (typeof value !== 'string') {
          continue
        }

        const translated = table.get(path)

        expect({ path, empty: typeof translated === 'string' && translated.trim() === '' }).toEqual({
          path,
          empty: false,
        })
        expect({ path, placeholders: placeholdersOf(String(translated)) }).toEqual({
          path,
          placeholders: placeholdersOf(value),
        })
      }
    },
  )

  it.each(LOCALES)('%s has functions that do not throw and return neither an empty string nor NaN', (locale) => {
    const table = leaves(MESSAGES[locale] as unknown as Node)

    for (const [path, value] of table) {
      if (typeof value !== 'function') {
        continue
      }

      const samples = callSamples(value, path)

      for (const sample of samples) {
        expect({
          path,
          sample,
          ok: sample.trim() !== '' && !sample.includes('NaN') && !sample.includes('undefined'),
        }).toEqual({
          path,
          sample,
          ok: true,
        })
      }
    }
  })

  it.each(LOCALES)('%s has an intl tag that Intl knows and that groups digits as in that language', (locale) => {
    const { intl } = MESSAGES[locale]

    expect(Intl.NumberFormat.supportedLocalesOf([intl])).toEqual([intl])
    // Until 2026-10-23 this was checked with the row count of the query history (`history.rows`). That table was
    // removed, so another number that uses the same `n()` is checked.
    expect(MESSAGES[locale].export.hiddenColumnsTag(12_345)).toContain((12_345).toLocaleString(intl))
  })

  it('the English table is the old hard-coded text as is: the text that the Tier 2 harness and the characterization tests look at', () => {
    expect(en.export.toJson).toBe('Export to JSON')
    expect(en.alert.noData).toBe('No data to export')
    expect(en.alert.failed).toBe('fail to export')
    expect(en.alert.rowWarning(128, 130)).toBe(
      'Exported 128 of 130 rows. Some pages may have been skipped — please try exporting again.',
    )
    expect(en.export.noResults).toBe('No results to export')
  })

  // Decided 2026-09-28: the read meter is open to everyone. For the two days before that, the pricing dialog
  // (`upgrade.advancedFeatures`) and the popup's pricing view (`popup.planFeatures` at the time) had a meter line.
  // Something that is free to use must not go back on the paid list. It is searched for by the meter's name in each
  // language. Since 2026-11-20 the popup's pricing view also draws `upgrade.advancedFeatures` (utils/planFeatures.ts).
  it.each(LOCALES)('%s does not list the read meter as a paid feature: it is free for everyone', (locale) => {
    const { meter, upgrade } = MESSAGES[locale]

    expect(upgrade.advancedFeatures.join(' | ')).not.toContain(meter.crumb)
  })

  // 2026-09-29: features that do not depend on the plan are listed on the Basic card of the pricing dialog, and the
  // Advanced card takes them in with its first line ('Everything in Basic'). The meter is now in the Basic list, and
  // the two cards do not list the same line twice (before that, Advanced repeated three lines of Basic).
  it.each(LOCALES)('%s lists free features only under Basic in the pricing dialog', (locale) => {
    const { meter, upgrade } = MESSAGES[locale]

    expect(upgrade.basicFeatures.join(' | ')).toContain(meter.crumb)
    expect(upgrade.advancedFeatures.filter((line) => upgrade.basicFeatures.includes(line))).toEqual([])
  })

  // Decided 2026-12-13: the free plan has a single limit, 1 active project (see the header comment of
  // utils/googleProject.ts). The first line of the Free list is that limit, and the rest are feature names without
  // numbers. Pro has only two lines, `Everything in Free` and `All projects`, so the rules and indexes file lines are
  // both in Free (before that, from 2026-09-30 to 12-13, `firestore.indexes.json` was only in the paid list, and the
  // indexes line of Free was JSON copied from the on-screen table). The indexes line comes right after the rules line
  // and does not mention CSV: the only Free line that mentions CSV is the Firestore and Auth export line (after the
  // limit). The import line (`importFeature`) also mentions CSV, but it is kept outside the list, and the pricing
  // dialog inserts it only in builds that show the import icon (test/ui.upgrade.test.tsx). File names, CSV and JSON are
  // not translated (see the header comment of en.ts), so the same text is searched for in all nine languages.
  it.each(LOCALES)(
    '%s plan texts: Free starts with the limit line and has both the rules and indexes files, and Pro has only two lines',
    (locale) => {
      const { upgrade, googleProject } = MESSAGES[locale]
      const having = (lines: string[], text: string) => lines.filter((line) => line.includes(text))

      expect(upgrade.basicFeatures[0]).toContain('1')
      expect(upgrade.advancedFeatures).toEqual([upgrade.advancedFeatures[0], googleProject.allProjects])

      expect(having(upgrade.basicFeatures, 'firestore.rules')).toHaveLength(1)
      expect(having(upgrade.basicFeatures, 'firestore.indexes.json')).toHaveLength(1)

      const rulesAt = upgrade.basicFeatures.findIndex((line) => line.includes('firestore.rules'))
      const indexLine = upgrade.basicFeatures[rulesAt + 1]

      expect(rulesAt).toBe(2)
      expect(indexLine).toContain('firestore.indexes.json')
      expect(indexLine).not.toContain('CSV')
      expect(having(upgrade.basicFeatures, 'CSV')).toEqual([upgrade.basicFeatures[1]])
      expect(upgrade.importFeature).toContain('CSV')
      expect(upgrade.importFeature).toContain('JSON')
    },
  )

  // Decided 2026-10-06: the 7-day refund is for the lifetime license only (the 3-day pass and 5-pass pack have none).
  // The Advanced list is always drawn whatever the term is, so it must not contain a refund line. The pricing dialog
  // shows `upgrade.refundPolicy` separately, only when the toggle is on lifetime, and the popup's pricing view, which
  // has no toggle, shows it under the lifetime row of the price list (2026-11-20, test/popup.render.test.tsx).
  it.each(LOCALES)('%s attaches the refund line only to the lifetime license', (locale) => {
    const { upgrade } = MESSAGES[locale]

    expect(upgrade.advancedFeatures).not.toContain(upgrade.refundPolicy)
    expect(upgrade.refundPolicy).toContain('7')
  })

  // 2026-10-08: the text of the two links says where they go. It is the name the buyer saw in the receipt email, so it
  // is not translated (a brand, see the header comment of en.ts).
  it.each(LOCALES)('%s keeps the name Lemon Squeezy in the links to the page for buyers', (locale) => {
    const { orders } = MESSAGES[locale]

    expect(orders.manage).toContain('Lemon Squeezy')
    expect(orders.findKey).toContain('Lemon Squeezy')
  })
})

// 2026-10-12: texts corrected in the review of the import dialog. The shape tests (above) cannot catch these: they are
// about meaning and grammar.
describe('import texts corrected in review', () => {
  // Claims in a flattened CSV are read from the cell text with looseCsvValue: a 2 that was a number comes back as 2,
  // and "2" and "true" that were strings become a number and a boolean. The notice said it the wrong way round ("2
  // becomes “2”"). The new example uses `true` in all nine languages.
  it.each(LOCALES)('%s says in the flattened claims notice that strings become numbers and booleans', (locale) => {
    expect(MESSAGES[locale].authImport.notices.flattenedClaims).toContain('true')
  })

  it('the English flattened claims notice and CSV cell count error', () => {
    expect(en.authImport.notices.flattenedClaims).toBe(
      'Custom claims from a flattened CSV can lose their types (“2” becomes 2, “true” becomes true). Export as JSON to keep them.',
    )
    // Row numbers are counted from the row after the header (`csv_row_width` in parse.ts), so the row it is compared
    // with is called the header row, not the 'first row'.
    expect(en.importDialog.fileErrors.csvRowWidth(1)).toBe('Row 1 has more cells than the header row.')
  })

  // Japanese and both Chinese texts read as 'row 1 has more cells than row 1'.
  it.each(['ja', 'zh', 'zh-TW'] as const)(
    '%s does not call the header the first row in the CSV cell count error',
    (locale) => {
      expect(MESSAGES[locale].importDialog.fileErrors.csvRowWidth(1)).not.toMatch(/1 行目より|第一/)
    },
  )

  it('German Authentication texts use a singular verb for one user', () => {
    const { authImport } = MESSAGES.de

    expect(authImport.cancelled(1)).toBe('Import gestoppt. 1 Nutzer wurde nicht angelegt.')
    expect(authImport.stopped(1)).toBe('Import pausiert. 1 Nutzer wurde nicht angelegt.')
    expect(authImport.stopped(3)).toBe('Import pausiert. 3 Nutzer wurden nicht angelegt.')
  })

  it('the French count of quick queries in other places is singular for 1 (2026-10-27 review)', () => {
    expect(MESSAGES.fr.quickQuery.elsewhere('A', 1)).toBe('Ailleurs : A et 1 autre.')
    expect(MESSAGES.fr.quickQuery.elsewhere('A', 2)).toBe('Ailleurs : A et 2 autres.')
  })

  // Since 2026-12-13 the Free line in the pricing dialog says quick queries without a number, because there is no limit
  // in the active project (before that '1', and '3' before 2026-11-17).
  it('the free quick query count is singular for 1, and the Free line of the pricing dialog has no number (2026-12-13)', () => {
    expect(MESSAGES.en.quickQuery.freeFull(1)).toBe('Your 1 free quick query is in use.')
    expect(MESSAGES.en.quickQuery.freeFull(3)).toBe('All 3 free quick queries are in use.')
    expect(MESSAGES.fr.quickQuery.freeUsed(0, 1)).toBe('0 sur 1 gratuite')
    expect(MESSAGES.fr.quickQuery.freeUsed(2, 3)).toBe('2 sur 3 gratuites')
    expect(MESSAGES.en.upgrade.basicFeatures).toContain('Quick queries')
    expect(MESSAGES.ko.upgrade.basicFeatures).toContain('퀵쿼리')
    expect(MESSAGES.en.upgrade.basicFeatures[0]).toBe('1 active project')
    expect(MESSAGES.ko.upgrade.basicFeatures[0]).toBe('활성 프로젝트 1개')
  })

  // Script (2026-12-16): the Korean topic particle after a name that cannot be used follows the final sound of that
  // name (`onSnapshot은`, `require는`).
  it('picks the Korean topic particle 은 or 는 by the final sound of the unavailable script name', () => {
    const { unavailable } = MESSAGES.ko.jsQuery.errors

    expect(
      ['onSnapshot', 'WebSocket', 'XMLHttpRequest', 'fetch', 'importScripts', "require('fs')", "require('net')"].map(
        unavailable,
      ),
    ).toEqual([
      'onSnapshot은 쓸 수 없습니다',
      'WebSocket은 쓸 수 없습니다',
      'XMLHttpRequest는 쓸 수 없습니다',
      'fetch는 쓸 수 없습니다',
      'importScripts는 쓸 수 없습니다',
      "require('fs')는 쓸 수 없습니다",
      "require('net')은 쓸 수 없습니다",
    ])
  })

  // The shared progress and resume texts are also drawn by the Authentication dialog (RunSection), so users must not be
  // counted with 份, the measure word for documents.
  it('the shared progress texts in Traditional Chinese do not use the measure word for documents', () => {
    const { importDialog } = MESSAGES['zh-TW']

    expect([importDialog.written(2), importDialog.failed(1), importDialog.resume(1)].join(' ')).not.toContain('份')
  })
})

// 2026-10-10: **on-screen text and the store listing do not use the names of other products.** This checks every text
// and function result in the nine languages, and `public/_locales`.
describe('names of other products are not used', () => {
  // SHA-256 of the lowercase names, so that this file does not use them either.
  const OTHER_PRODUCTS = new Set([
    '114e26ff8bf367fef65eb5f3220f52747437cf56449bf4505a756413cff0d898',
    '96c37c40afc57439b3a60c752d4efb03f44eab5059bc8128814ee1aed9e46b69',
  ])
  const namesOtherProduct = (text: string) =>
    (text.toLowerCase().match(/[a-z]+/g) ?? []).some((word) =>
      OTHER_PRODUCTS.has(createHash('sha256').update(word).digest('hex')),
    )

  it.each(LOCALES)('%s on-screen text', (locale) => {
    const found: string[] = []

    walk(MESSAGES[locale] as unknown as Node, '', (path, value) => {
      const texts =
        typeof value === 'function' ? callSamples(value as (...args: any[]) => unknown, path) : [String(value)]

      for (const text of texts) {
        if (namesOtherProduct(text)) {
          found.push(`${path}: ${text}`)
        }
      }
    })

    expect(found).toEqual([])
  })

  it('store listing (public/_locales)', () => {
    const root = resolve(process.cwd(), 'public/_locales')
    const found = readdirSync(root).filter((locale) =>
      namesOtherProduct(readFileSync(resolve(root, locale, 'messages.json'), 'utf8')),
    )

    expect(found).toEqual([])
  })
})

// 2026-11-24: the name and summary of the store listing ship in the manifest (`__MSG_*` in `wxt.config.ts`). If they
// are too long, the Chrome Web Store (name 75, summary 132) or AMO (Firefox name `extNameShort`, 45) rejects the
// upload, and `web-ext lint` does not catch it because it does not resolve `__MSG_`. The source of the text is in the
// landing site.
describe('text lengths of the store listing (public/_locales)', () => {
  const root = resolve(process.cwd(), 'public/_locales')
  const LIMITS = { extName: 75, extNameShort: 45, extDescription: 132 } as const

  it.each(readdirSync(root))('%s', (locale) => {
    const messages = JSON.parse(readFileSync(resolve(root, locale, 'messages.json'), 'utf8')) as Record<
      string,
      { message: string }
    >

    expect(Object.keys(messages).sort()).toEqual(Object.keys(LIMITS).sort())
    for (const [key, limit] of Object.entries(LIMITS)) {
      expect([...(messages[key]?.message ?? '')].length, key).toBeLessThanOrEqual(limit)
    }
  })
})
