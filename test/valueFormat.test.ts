import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_EXPORT_OPTIONS,
  DEFAULT_VALUE_FORMATS,
  NO_VALUE_FORMAT_PROPS,
  appliedValueFormats,
  hasAppliedValueFormats,
  isDefaultValueFormats,
  isSameExportOptions,
  toExportOptions,
  valueFormatProps,
} from '../utils/exportOptions'
import type { ExportOptions, ValueFormats } from '../utils/exportOptions'
import { createRowMerger } from '../entrypoints/app.content/firestore/merge'
import {
  FirestoreReference,
  FirestoreTimestamp,
  formatReference,
  formatTimestamp,
  formatValue,
  plainDocument,
  valueObjToCached,
  valueObjToValue,
} from '../entrypoints/app.content/firestore/value'
import { wireDocument } from './helpers/cache'

// **This is a regression test** for the value formats (2026-10-10): the settings in utils/exportOptions.ts and
// `formatValue` in firestore/value.ts. The behavior is new, so it pins the correct behavior, not "what it does now".
// What was decided:
//
// - The plans follow the rule: the timestamp and reference formats are advanced only (both are values the console draws
//   in its own polished form). MongoDB-compatible results get nothing.
// - **Every choice needs a reason on our side**: the three timestamp formats are ISO, local time for spreadsheets and
//   epoch milliseconds, and the reference path has the same shape as our `Document Path` column. The number of decimal
//   places, geopoint keys, local ISO, Unix seconds and slash path of the first version were removed because they had no
//   reason on our side or overlapped.
//
// Local time is in the time zone of this browser, so this file sets `process.env.TZ` before measuring (Node rereads the
// time zone the moment it changes).

let previousTz: string | undefined

beforeAll(() => {
  previousTz = process.env.TZ
  process.env.TZ = 'Asia/Seoul'
})

afterAll(() => {
  if (previousTz === undefined) {
    delete process.env.TZ
  } else {
    process.env.TZ = previousTz
  }
})

function withTz<T>(tz: string, run: () => T): T {
  const before = process.env.TZ
  process.env.TZ = tz

  try {
    return run()
  } finally {
    process.env.TZ = before
  }
}

const formats = (overrides: Partial<ValueFormats>): ValueFormats => ({ ...DEFAULT_VALUE_FORMATS, ...overrides })

describe('settings: reading stored values', () => {
  it('reads a value stored by a version without the value format fields (before 2026-10-10) as the defaults, so the file is the same as before', () => {
    expect(toExportOptions({ flattenCsv: true, documentPath: false, jsonLayout: 'lines' })).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: true,
      jsonLayout: 'lines',
    })
  })

  it('keeps known values and turns unknown ones (including the removed values of the first version) into the defaults', () => {
    expect(toExportOptions({ timestampFormat: 'spreadsheet', referenceFormat: 'path' })).toMatchObject({
      timestampFormat: 'spreadsheet',
      referenceFormat: 'path',
    })
    expect(toExportOptions({ timestampFormat: 'isoLocal', referenceFormat: 'slashPath' })).toMatchObject({
      timestampFormat: 'iso',
      referenceFormat: 'name',
    })
    // Fields that only the first version had are not read, and disappear on the next save.
    expect(toExportOptions({ numberDecimals: 2, geopointFormat: 'latLon' })).toEqual(DEFAULT_EXPORT_OPTIONS)
  })

  it('enables Save when only a value format changes (isSameExportOptions)', () => {
    expect(isSameExportOptions(DEFAULT_EXPORT_OPTIONS, { ...DEFAULT_EXPORT_OPTIONS })).toBe(true)
    expect(
      isSameExportOptions(DEFAULT_EXPORT_OPTIONS, { ...DEFAULT_EXPORT_OPTIONS, timestampFormat: 'unixMillis' }),
    ).toBe(false)
    expect(isSameExportOptions(DEFAULT_EXPORT_OPTIONS, { ...DEFAULT_EXPORT_OPTIONS, referenceFormat: 'path' })).toBe(
      false,
    )
  })
})

describe('settings: filtering by plan and database', () => {
  const chosen: ExportOptions = { ...DEFAULT_EXPORT_OPTIONS, timestampFormat: 'spreadsheet', referenceFormat: 'path' }

  it('applies both on advanced', () => {
    expect(appliedValueFormats(chosen, { plan: 'advanced' })).toEqual({ timestamp: 'spreadsheet', reference: 'path' })
    expect(valueFormatProps(chosen, { plan: 'advanced' })).toEqual({
      timestamp_format: 'spreadsheet',
      reference_format: 'path',
    })
  })

  it('applies nothing on basic, and both event properties are null', () => {
    expect(appliedValueFormats(chosen, { plan: 'basic' })).toEqual(DEFAULT_VALUE_FORMATS)
    expect(valueFormatProps(chosen, { plan: 'basic' })).toEqual(NO_VALUE_FORMAT_PROPS)
  })

  it('applies nothing to MongoDB-compatible results, whatever the plan', () => {
    expect(appliedValueFormats(chosen, { plan: 'advanced', isMongo: true })).toEqual(DEFAULT_VALUE_FORMATS)
    expect(valueFormatProps(chosen, { plan: 'advanced', isMongo: true })).toEqual(NO_VALUE_FORMAT_PROPS)
  })

  it('shows the Formats tag in the menu only on advanced with a chosen format', () => {
    expect(hasAppliedValueFormats(DEFAULT_EXPORT_OPTIONS, 'advanced')).toBe(false)
    expect(hasAppliedValueFormats(chosen, 'advanced')).toBe(true)
    // basic does not apply the formats, so the file is unchanged and showing the tag would be a lie.
    expect(hasAppliedValueFormats(chosen, 'basic')).toBe(false)
  })

  it('recognizes the default formats with isDefaultValueFormats', () => {
    expect(isDefaultValueFormats(DEFAULT_VALUE_FORMATS)).toBe(true)
    expect(isDefaultValueFormats(formats({ reference: 'path' }))).toBe(false)
  })
})

describe('timestamp', () => {
  const WIRE = '2026-08-24T04:16:09.123456Z'
  const MILLIS = Date.UTC(2026, 7, 24, 4, 16, 9, 123)

  it('keeps the wire text as is for ISO UTC (the default)', () => {
    expect(formatTimestamp(WIRE, 'iso')).toBe(WIRE)
  })

  it('gives the date and time in the time zone of this browser for spreadsheets, dropping fractional seconds', () => {
    expect(formatTimestamp(WIRE, 'spreadsheet')).toBe('2026-08-24 13:16:09')
    expect(formatTimestamp('2026-08-24T04:16:09.999999Z', 'spreadsheet')).toBe('2026-08-24 13:16:09')
    expect(formatTimestamp('2026-08-24T04:16:09Z', 'spreadsheet')).toBe('2026-08-24 13:16:09')
  })

  it('gives local time for spreadsheets on both sides of daylight saving time, in UTC and at a 30-minute offset', () => {
    expect(withTz('America/Los_Angeles', () => formatTimestamp(WIRE, 'spreadsheet'))).toBe('2026-08-23 21:16:09')
    expect(withTz('America/Los_Angeles', () => formatTimestamp('2026-01-02T03:04:05Z', 'spreadsheet'))).toBe(
      '2026-01-01 19:04:05',
    )
    expect(withTz('UTC', () => formatTimestamp(WIRE, 'spreadsheet'))).toBe('2026-08-24 04:16:09')
    expect(withTz('Asia/Kolkata', () => formatTimestamp(WIRE, 'spreadsheet'))).toBe('2026-08-24 09:46:09')
  })

  it('gives Unix milliseconds as a number, rounding smaller digits down', () => {
    expect(formatTimestamp(WIRE, 'unixMillis')).toBe(MILLIS)
    expect(formatTimestamp('2026-08-24T04:16:09.123999999Z', 'unixMillis')).toBe(MILLIS)
    // Before 1970, rounding down goes to the earlier side, not toward 0.
    expect(formatTimestamp('1969-12-31T23:59:59.500Z', 'unixMillis')).toBe(-500)
  })

  it('keeps year 0001 as that year instead of reading it as 1901 the way Date.UTC does', () => {
    expect(formatTimestamp('0001-01-01T00:00:00Z', 'unixMillis')).toBe(-62135596800000)
    expect(withTz('UTC', () => formatTimestamp('0001-01-01T00:00:00Z', 'spreadsheet'))).toBe('0001-01-01 00:00:00')
  })

  it('returns the text as received when it is not in the wire shape or is out of range, never a different moment', () => {
    for (const format of ['spreadsheet', 'unixMillis'] as const) {
      expect(formatTimestamp('2026-08-24 04:16:09', format)).toBe('2026-08-24 04:16:09')
      expect(formatTimestamp('2026-13-45T99:99:99Z', format)).toBe('2026-13-45T99:99:99Z')
    }
  })
})

describe('reference', () => {
  const NAME = 'projects/p/databases/(default)/documents/users/u1/orders/o9'

  it('gives the full name (default) or the document path', () => {
    expect(formatReference(NAME, 'name')).toBe(NAME)
    expect(formatReference(NAME, 'path')).toBe('users/u1/orders/o9')
    // The same goes for a named database.
    expect(formatReference('projects/p/databases/enerprise-mode/documents/fx_basic/b1', 'path')).toBe('fx_basic/b1')
    // Text that does not have the shape of a document name stays as is.
    expect(formatReference('users/u1', 'path')).toBe('users/u1')
  })
})

describe('typed values of the cache and formatValue', () => {
  const WIRE = {
    mapValue: {
      fields: {
        at: { timestampValue: '2026-08-24T04:16:09.123456Z' },
        ref: { referenceValue: 'projects/p/databases/(default)/documents/users/u1' },
        loc: { geoPointValue: { latitude: 37.5665 } },
        list: { arrayValue: { values: [{ timestampValue: '2026-01-02T03:04:05Z' }, { doubleValue: 0.123456 }] } },
        text: { stringValue: '2026-08-24T04:16:09Z' },
        big: { integerValue: '9007199254740993' },
      },
    },
  }

  it('keeps only timestamps and references as typed values in valueObjToCached', () => {
    const cached = valueObjToCached(WIRE) as { [key: string]: any }

    expect(cached.at).toBeInstanceOf(FirestoreTimestamp)
    expect(cached.ref).toBeInstanceOf(FirestoreReference)
    expect(cached.list[0]).toBeInstanceOf(FirestoreTimestamp)
    // A geopoint has no format to choose, so it is a plain object as before (a missing coordinate is filled with 0).
    expect(cached.loc).toStrictEqual({ latitude: 37.5665, longitude: 0 })
    // A **string field** in the shape of a timestamp is a string, so no format is applied.
    expect(cached.text).toBe('2026-08-24T04:16:09Z')
  })

  it('gives the same values as the earlier valueObjToValue with the default formats, and the same text when typed values are written to JSON unconverted', () => {
    const plain = {
      at: '2026-08-24T04:16:09.123456Z',
      ref: 'projects/p/databases/(default)/documents/users/u1',
      loc: { latitude: 37.5665, longitude: 0 },
      list: ['2026-01-02T03:04:05Z', 0.123456],
      text: '2026-08-24T04:16:09Z',
    }

    expect(valueObjToValue(WIRE)).toMatchObject(plain)
    expect(plainDocument(wireDocument(WIRE.mapValue.fields))).toMatchObject(plain)
    expect(JSON.stringify(valueObjToCached(WIRE))).toBe(JSON.stringify(valueObjToValue(WIRE)))
    expect(JSON.stringify(valueObjToValue(WIRE))).toContain('"big":9007199254740993')
  })

  it('applies the chosen formats deep inside maps and arrays, and leaves string fields, geopoints and numbers alone', () => {
    const value = valueObjToValue(WIRE, formats({ timestamp: 'unixMillis', reference: 'path' }))

    expect(value).toMatchObject({
      at: Date.UTC(2026, 7, 24, 4, 16, 9, 123),
      ref: 'users/u1',
      loc: { latitude: 37.5665, longitude: 0 },
      list: [Date.UTC(2026, 0, 2, 3, 4, 5), 0.123456],
      text: '2026-08-24T04:16:09Z',
    })
  })

  it('returns the object it received when nothing changed, so scraped rows create no new objects', () => {
    const row = { 'Document ID': 'u1', n: 1.5, tags: ['a'], meta: { k: 'v' } }

    expect(formatValue(row, DEFAULT_VALUE_FORMATS)).toBe(row)
    expect(formatValue(row, formats({ timestamp: 'unixMillis', reference: 'path' }))).toBe(row)
  })
})

describe('merge (createRowMerger): formats applied to the rows of the file, counts as before', () => {
  const KEY = 'projects/demo/databases/(default)/documents/users/u1'
  const cache = {
    [KEY]: wireDocument({
      at: { timestampValue: '2026-08-24T04:16:09Z' },
      ref: { referenceValue: 'projects/demo/databases/(default)/documents/users/u2' },
      score: { doubleValue: 4.56789 },
    }),
  }
  const scraped = {
    'Document ID': 'u1',
    at: '2026년 8월 24일 오후 1시 16분 9초 UTC+9',
    ref: '.../users/u2',
    score: 4.56789,
  }
  const merge = (formats?: ValueFormats) =>
    createRowMerger({
      cache,
      databasePrefix: 'projects/demo/databases/(default)',
      scopeType: 'collection',
      collectionPath: 'users',
      formats,
    })

  it('gives the same rows as before with the default formats', () => {
    expect(merge().merge([scraped])).toEqual([
      {
        'Document ID': 'u1',
        at: '2026-08-24T04:16:09Z',
        ref: 'projects/demo/databases/(default)/documents/users/u2',
        score: 4.56789,
      },
    ])
  })

  it('applies the chosen formats, while advanced_diff counts the same cells whatever the format', () => {
    const plain = merge()
    plain.merge([scraped])

    const formatted = merge(formats({ timestamp: 'spreadsheet', reference: 'path' }))

    expect(formatted.merge([scraped])).toEqual([
      { 'Document ID': 'u1', at: '2026-08-24 13:16:09', ref: 'users/u2', score: 4.56789 },
    ])
    expect(formatted.advancedDiff.toProps()).toEqual(plain.advancedDiff.toProps())
    expect(formatted.advancedDiff.toProps()).toMatchObject({
      advanced_diff_cells: 2,
      advanced_diff_kinds: ['reference', 'timestamp'],
    })
  })

  it('keeps the console text of a row that has no cache, since there is no typed value to format', () => {
    const row = { 'Document ID': 'u9', at: '2026년 …', n: 2.5 }
    const merger = merge(formats({ timestamp: 'unixMillis' }))

    expect(merger.merge([row])[0]).toBe(row)
    expect(merger.noCacheIds).toEqual(['users/u9'])
  })
})
