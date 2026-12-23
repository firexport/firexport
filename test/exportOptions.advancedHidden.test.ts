import { describe, expect, it } from 'vitest'

import {
  ADVANCED_SETTING_NAMES,
  COLUMN_SETTING_NAMES,
  DEFAULT_EXPORT_OPTIONS,
  FILE_SETTING_NAMES,
  VALUE_FORMAT_NAMES,
  appliedDocumentTimes,
  appliedJsonTypes,
  appliedValueFormats,
  resetExportOptions,
  shownSettingNames,
} from '../utils/exportOptions'
import type { ExportOptions } from '../utils/exportOptions'
import { settingsSectionsFor } from '../entrypoints/app.content/ui/ValueFormatSettings'
import { MESSAGES } from '../utils/i18n/messages'

// **This is a regression test.** Since the evening of 2026-10-14 the free plan is not shown the advanced settings. This
// covers the four that do not appear in basic's settings screen, and the draft made by basic's "Reset to defaults". The
// screen (the console's settings dialog) is in test/firestoreApp.render.test.tsx, under 'basic has no advanced
// settings'. The popup's settings view has shown every row on both plans since 2026-12-13: see 'settings do not depend
// on the plan' in test/popup.render.test.tsx.

/** All eight set to something other than the default. */
const ALL_CHANGED: ExportOptions = {
  flattenCsv: true,
  csvDelimiter: 'semicolon',
  documentPath: true,
  documentTimes: true,
  jsonLayout: 'yaml',
  timestampFormat: 'unixMillis',
  referenceFormat: 'path',
  jsonTypes: true,
}

describe('the four that do not appear in basic', () => {
  it('are type-preserving JSON, document times and the two value formats', () => {
    expect([...ADVANCED_SETTING_NAMES]).toEqual(['jsonTypes', 'documentTimes', 'timestampFormat', 'referenceFormat'])
  })

  it('are all settings that do not apply to basic files, so hiding them leaves basic files the same', () => {
    const basic = { plan: 'basic' as const }

    expect(appliedJsonTypes('json', ALL_CHANGED, basic)).toBe(false)
    expect(appliedDocumentTimes(ALL_CHANGED, basic)).toBe(false)
    expect(appliedValueFormats(ALL_CHANGED, basic)).toEqual({ timestamp: 'iso', reference: 'name' })
  })

  it('basic has three file rows, one column row and no value rows, advanced has all of them, and the order does not change', () => {
    expect(shownSettingNames(FILE_SETTING_NAMES, 'basic')).toEqual(['flattenCsv', 'csvDelimiter', 'jsonLayout'])
    expect(shownSettingNames(COLUMN_SETTING_NAMES, 'basic')).toEqual(['documentPath'])
    expect(shownSettingNames(VALUE_FORMAT_NAMES, 'basic')).toEqual([])

    expect(shownSettingNames(FILE_SETTING_NAMES, 'advanced')).toEqual(FILE_SETTING_NAMES)
    expect(shownSettingNames(COLUMN_SETTING_NAMES, 'advanced')).toEqual(COLUMN_SETTING_NAMES)
    expect(shownSettingNames(VALUE_FORMAT_NAMES, 'advanced')).toEqual(VALUE_FORMAT_NAMES)
  })

  it('groups: file and columns for basic, all three for advanced, and the same array for the same plan (the hook uses that array to tell which group is active)', () => {
    expect(settingsSectionsFor('basic')).toEqual(['file', 'columns'])
    expect(settingsSectionsFor('advanced')).toEqual(['file', 'columns', 'values'])
    expect(settingsSectionsFor('basic')).toBe(settingsSectionsFor('basic'))
  })
})

describe('wording: the rows that appear only for advanced do not mention the plan', () => {
  // The wording was removed the same day too. Before that, three of them had a sentence like 'With Advanced only'. All
  // nine languages use the plan name as is (it is not translated; `Pro` since 2026-11-23, `Advanced` before that), so
  // if that text is absent, the plan is not mentioned.
  it.each(Object.entries(MESSAGES))('%s', (_locale, t) => {
    expect(t.exportOptions.documentTimes.description).not.toMatch(/Advanced|\bPro\b/)
    expect(t.exportOptions.jsonTypes.description).not.toMatch(/Advanced|\bPro\b/)
    expect(t.exportOptions.valueFormats.description).not.toMatch(/Advanced|\bPro\b/)
  })
})

describe("the draft of 'Reset to defaults'", () => {
  it('advanced gets the default for all eight', () => {
    expect(resetExportOptions(ALL_CHANGED, 'advanced')).toEqual(DEFAULT_EXPORT_OPTIONS)
  })

  it('basic gets the default only for the four visible ones, and the four hidden ones stay as in the draft', () => {
    expect(resetExportOptions(ALL_CHANGED, 'basic')).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      jsonTypes: true,
      documentTimes: true,
      timestampFormat: 'unixMillis',
      referenceFormat: 'path',
    })
  })

  it('the result for basic takes only the four ADVANCED_SETTING_NAMES from the draft, so the list and the function do not drift apart', () => {
    const reset = resetExportOptions(ALL_CHANGED, 'basic')
    const kept = (Object.keys(reset) as Array<keyof ExportOptions>).filter(
      (name) => reset[name] !== DEFAULT_EXPORT_OPTIONS[name],
    )

    expect(kept.sort()).toEqual([...ADVANCED_SETTING_NAMES].sort())
  })
})
