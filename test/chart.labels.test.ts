import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  bucketName,
  byName,
  categoryName,
  clockOf,
  columnName,
  fitText,
  formatCompact,
  formatPercent,
  formatRange,
  formatTick,
  formatTime,
  formatValue,
  legendText,
  needsYear,
  quarterOf,
  seriesName,
  shorten,
  textWidth,
  tickName,
  valueName,
} from '../entrypoints/app.content/firestore/chart/labels'
import type { TickLevel } from '../entrypoints/app.content/firestore/chart/labels'
import { AGGS, TIME_UNITS } from '../entrypoints/app.content/firestore/chart/spec'
import type { TimeUnit } from '../entrypoints/app.content/firestore/chart/spec'
import {
  CREATE_TIME_COLUMN,
  ID_COLUMN,
  MONGO_ID_FIELD,
  UPDATE_TIME_COLUMN,
} from '../entrypoints/app.content/firestore/chart/table'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'
import { ko } from '../utils/i18n/messages/ko'

// **This is a regression test.** The text shown in a chart (2026-12-15, firestore/chart/labels.ts, shared by the screen
// and the export). What it protects:
//  - The column names of the document ID and the two timestamps are the header names of the console table and the
//    export file (not translated). The document ID of a MongoDB-compatible result is `_id`.
//  - Value names: a row count is "Count", with an aggregation it is "Sum of amount", without one it is the column name
//    itself.
//  - A category or series that is an empty string is written `""`, not "(no value)" (the field contains an empty
//    string). A single unnamed series is an empty string.
//  - Names of time buckets: hours, days and weeks get the year only when asked for (`needsYear`: the range spans
//    several years or is not this year). Months, quarters and years always have it.
//  - One value: `–` if there is none, and the original text for an integer beyond 2^53 (`exact`).
//  - Shortening: `shorten` goes by the number of characters (code points), `fitText` by estimated width (11 for Hangul,
//    Han characters and kana, 6.4 for the rest). A legend item receives name and percentage separately and joins them
//    (`legendText`): the name has to be shortened before the percentage is appended, so that a long name does not push
//    it out.
//
// The time zone is fixed to UTC. The text of dates and numbers is decided by `Intl` (ICU), so dates are not compared as
// a whole; only the parts that must be in them are checked.

let previousTz: string | undefined

beforeAll(() => {
  previousTz = process.env.TZ
  process.env.TZ = 'UTC'
})

afterAll(() => {
  if (previousTz === undefined) {
    delete process.env.TZ
  } else {
    process.env.TZ = previousTz
  }
})

/** 2026-12-03 14:05 (Thursday, fourth quarter). */
const TIME = Date.UTC(2026, 11, 3, 14, 5)

describe('columnName', () => {
  it('names the document ID and the two times as the console table and the export files do', () => {
    expect(columnName(ID_COLUMN)).toBe('Document ID')
    expect(columnName(CREATE_TIME_COLUMN)).toBe('Create Time')
    expect(columnName(UPDATE_TIME_COLUMN)).toBe('Update Time')
  })

  it('names the document ID of a MongoDB compatible result _id', () => {
    expect(columnName(MONGO_ID_FIELD)).toBe('_id')
  })

  it('leaves a field as its path', () => {
    expect(columnName('amount')).toBe('amount')
    expect(columnName('address.city')).toBe('address.city')
    expect(columnName('')).toBe('')
  })
})

describe('valueName', () => {
  it('calls the row count "Count" whatever the aggregation says', () => {
    for (const agg of AGGS) {
      expect(valueName(en, { column: null, agg })).toBe('Count')
    }

    expect(valueName(ko, { column: null, agg: 'count' })).toBe('건수')
  })

  it('names an aggregated column by its aggregation, and a plain one by the column alone', () => {
    expect(AGGS.map((agg) => valueName(en, { column: 'amount', agg }))).toEqual([
      'amount',
      'Sum of amount',
      'Average of amount',
      'Count of amount',
      'Distinct count of amount',
      'Min of amount',
      'Max of amount',
    ])
    expect(valueName(ko, { column: 'amount', agg: 'sum' })).toBe('amount 합계')
  })

  it('uses the column name of the document ID and the times', () => {
    expect(valueName(en, { column: ID_COLUMN, agg: 'count_distinct' })).toBe('Distinct count of Document ID')
    expect(valueName(en, { column: UPDATE_TIME_COLUMN, agg: 'none' })).toBe('Update Time')
  })
})

describe('byName', () => {
  it('names a time axis by its unit', () => {
    expect(TIME_UNITS.map((unit) => byName(en, { column: 'createdAt', isTime: true, unit }))).toEqual([
      'by hour',
      'by day',
      'by week',
      'by month',
      'by quarter',
      'by year',
    ])
    expect(byName(ko, { column: 'createdAt', isTime: true, unit: 'day' })).toBe('일별')
  })

  it('names any other axis by its column', () => {
    expect(byName(en, { column: 'status', isTime: false, unit: null })).toBe('by status')
    expect(byName(en, { column: ID_COLUMN, isTime: false, unit: null })).toBe('by Document ID')
    expect(byName(ko, { column: 'status', isTime: false, unit: null })).toBe('status별')
    // A time axis with an unknown unit is described by the column name.
    expect(byName(en, { column: 'createdAt', isTime: true, unit: null })).toBe('by createdAt')
  })

  it('is empty without an X column', () => {
    expect(byName(en, { column: null, isTime: false, unit: null })).toBe('')
  })
})

describe('categoryName', () => {
  it('shows a text label as it is', () => {
    expect(categoryName(en, { kind: 'text', text: 'paid' }, null, false)).toBe('paid')
    expect(categoryName(en, { kind: 'text', text: ' ' }, null, false)).toBe(' ')
  })

  it('shows an empty string as "" — not as the missing value', () => {
    expect(categoryName(en, { kind: 'text', text: '' }, null, false)).toBe('""')
    expect(categoryName(ko, { kind: 'text', text: '' }, null, false)).toBe('""')
    expect(categoryName(en, { kind: 'text', text: '' }, null, false)).not.toBe(en.resultChart.emptyValue)
  })

  it('names the missing value and the rest in the language', () => {
    expect(categoryName(en, { kind: 'empty' }, null, false)).toBe('(no value)')
    expect(categoryName(en, { kind: 'other' }, null, false)).toBe('Other')
    expect(categoryName(ko, { kind: 'empty' }, null, false)).toBe('(값 없음)')
    expect(categoryName(ko, { kind: 'other' }, null, false)).toBe('기타')
  })

  it('names a value column (the categories of a bar without X) as the value', () => {
    expect(categoryName(en, { kind: 'value', value: { column: 'amount', agg: 'sum' } }, null, false)).toBe(
      'Sum of amount',
    )
    expect(categoryName(en, { kind: 'value', value: { column: null, agg: 'count' } }, null, false)).toBe('Count')
  })

  it('names a time bucket by the unit — a day when the unit is not known', () => {
    for (const unit of TIME_UNITS) {
      for (const withYear of [false, true]) {
        expect(categoryName(en, { kind: 'time', time: TIME }, unit, withYear)).toBe(
          bucketName(en, TIME, unit, withYear),
        )
      }
    }

    expect(categoryName(en, { kind: 'time', time: TIME }, null, true)).toBe(bucketName(en, TIME, 'day', true))
  })
})

describe('seriesName', () => {
  it('names each kind of series', () => {
    expect(seriesName(en, { kind: 'value', value: { column: 'amount', agg: 'avg' } })).toBe('Average of amount')
    expect(seriesName(en, { kind: 'value', value: { column: null, agg: 'count' } })).toBe('Count')
    expect(seriesName(en, { kind: 'text', text: 'paid' })).toBe('paid')
    expect(seriesName(en, { kind: 'empty' })).toBe('(no value)')
    expect(seriesName(en, { kind: 'other' })).toBe('Other')
    expect(seriesName(ko, { kind: 'empty' })).toBe('(값 없음)')
    expect(seriesName(ko, { kind: 'other' })).toBe('기타')
  })

  it('shows an empty string as "" — the legend would have a nameless entry otherwise', () => {
    expect(seriesName(en, { kind: 'text', text: '' })).toBe('""')
  })

  it('is empty for the one nameless series of a bar without X', () => {
    expect(seriesName(en, { kind: 'none' })).toBe('')
  })
})

describe('quarterOf', () => {
  it('numbers the quarter of each month 1 to 4', () => {
    const quarters = Array.from({ length: 12 }, (_, month) => quarterOf(Date.UTC(2026, month, 15)))

    expect(quarters).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4])
  })
})

describe('bucketName', () => {
  it('writes the year of an hour, a day and a week only when asked', () => {
    // Call it first without the year and then with it: the key that remembers formatters tells the two apart.
    for (const unit of ['hour', 'day', 'week'] as const) {
      const without = bucketName(en, TIME, unit, false)
      const withYear = bucketName(en, TIME, unit, true)

      expect(without, unit).toContain('December')
      expect(without, unit).not.toContain('2026')
      expect(withYear, unit).toContain('December')
      expect(withYear, unit).toContain('2026')
      // Calling it again gives the same.
      expect(bucketName(en, TIME, unit, false), unit).toBe(without)
    }
  })

  it('always writes the year of a month, a quarter and a year', () => {
    for (const unit of ['month', 'quarter', 'year'] as const) {
      expect(bucketName(en, TIME, unit, false), unit).toContain('2026')
      expect(bucketName(en, TIME, unit, false), unit).toBe(bucketName(en, TIME, unit, true))
    }

    expect(bucketName(en, TIME, 'month', false)).toContain('December')
    expect(bucketName(en, TIME, 'quarter', false)).toBe('Q4 2026')
    expect(bucketName(ko, TIME, 'quarter', false)).toBe('2026년 4분기')
    expect(bucketName(en, TIME, 'year', false)).toBe('2026')
  })

  it('writes the hour on a 24-hour clock', () => {
    expect(bucketName(en, TIME, 'hour', false)).toContain('14:05')
    expect(bucketName(en, TIME, 'hour', false)).not.toMatch(/PM/i)
    expect(bucketName(en, Date.UTC(2026, 11, 3, 0, 0), 'hour', false)).toContain('00:00')
  })

  it('writes the weekday of a day', () => {
    expect(bucketName(en, TIME, 'day', false)).toContain('Thu')
    expect(bucketName(en, TIME, 'day', false)).toMatch(/\b3\b/)
    expect(bucketName(ko, TIME, 'day', false)).toContain('목')
    expect(bucketName(ko, TIME, 'day', false)).toContain('12월 3일')
  })

  it('writes a week as the range from its first day to six days later', () => {
    // 2026-11-30 is a Monday. Its week ends on December 6.
    const week = bucketName(en, Date.UTC(2026, 10, 30), 'week', false)

    expect(week).toContain('November 30')
    expect(week).toContain('December 6')
    expect(week).not.toContain('2026')

    const sameMonth = bucketName(en, Date.UTC(2026, 11, 7), 'week', true)

    expect(sameMonth).toMatch(/December 7\D+13/)
    expect(sameMonth).toContain('2026')
  })

  it('speaks the language of the messages', () => {
    for (const unit of TIME_UNITS) {
      for (const messages of Object.values(MESSAGES)) {
        expect(bucketName(messages, TIME, unit, true), `${messages.intl} ${unit}`).toMatch(/2026/)
      }
    }

    expect(bucketName(ko, TIME, 'month', false)).toBe('2026년 12월')
  })
})

describe('needsYear', () => {
  const now = Date.UTC(2026, 11, 15)

  it('does not for buckets inside this year', () => {
    expect(needsYear([Date.UTC(2026, 0, 1), Date.UTC(2026, 11, 31)], now)).toBe(false)
    expect(needsYear([Date.UTC(2026, 5, 1)], now)).toBe(false)
  })

  it('does when the buckets span years', () => {
    expect(needsYear([Date.UTC(2025, 11, 31), Date.UTC(2026, 0, 1)], now)).toBe(true)
    expect(needsYear([Date.UTC(2026, 11, 31), Date.UTC(2027, 0, 1)], now)).toBe(true)
  })

  it('does when they are all in another year', () => {
    expect(needsYear([Date.UTC(2025, 3, 1), Date.UTC(2025, 4, 1)], now)).toBe(true)
    expect(needsYear([Date.UTC(2027, 3, 1)], now)).toBe(true)
  })

  it('does not without buckets', () => {
    expect(needsYear([], now)).toBe(false)
  })

  it('reads this year from the clock by default', () => {
    const thisYear = new Date().getFullYear()

    expect(needsYear([new Date(thisYear, 5, 1).getTime()])).toBe(false)
    expect(needsYear([new Date(thisYear - 1, 5, 1).getTime()])).toBe(true)
  })
})

describe('tickName', () => {
  it('is a short name for each level', () => {
    expect(tickName(en, TIME, 'hour')).toBe('14:05')
    expect(tickName(en, TIME, 'day')).toMatch(/^Dec\D*3$/)
    expect(tickName(en, TIME, 'month')).toBe('Dec')
    expect(tickName(en, TIME, 'quarter')).toBe('Q4')
    expect(tickName(en, TIME, 'year')).toBe('2026')
  })

  it('speaks the language of the messages', () => {
    expect(tickName(ko, TIME, 'quarter')).toBe('4분기')
    expect(tickName(ko, TIME, 'month')).toBe('12월')
    expect(tickName(ko, TIME, 'day')).toBe('12월 3일')
  })

  it('never writes the year below the year level', () => {
    for (const level of ['hour', 'day', 'month', 'quarter'] as TickLevel[]) {
      expect(tickName(en, TIME, level), level).not.toContain('2026')
    }
  })
})

describe('formatTime and clockOf', () => {
  it('writes one moment with its date and minute', () => {
    const text = formatTime('en-US', TIME)

    expect(text).toContain('Dec 3')
    expect(text).toContain('2026')
    expect(text).toContain('2:05')
  })

  it('writes the run time on a 24-hour clock', () => {
    expect(clockOf('en-US', TIME)).toBe('14:05')
    expect(clockOf('ko-KR', TIME)).toBe('14:05')
    expect(clockOf('en-US', Date.UTC(2026, 11, 3, 0, 7))).toBe('00:07')
  })
})

describe('formatValue', () => {
  it('writes a number with separators and at most two decimals', () => {
    expect(formatValue('en-US', 1234567.891)).toBe('1,234,567.89')
    expect(formatValue('en-US', 0.005)).toBe('0.01')
    expect(formatValue('en-US', 0)).toBe('0')
    expect(formatValue('en-US', -0.5)).toBe('-0.5')
    expect(formatValue('de-DE', 1234567.891)).toBe('1.234.567,89')
  })

  it('writes a dash for no value', () => {
    expect(formatValue('en-US', null)).toBe('–')
    expect(formatValue('en-US', undefined)).toBe('–')
    expect(formatValue('en-US', Number.NaN)).toBe('–')
    expect(formatValue('en-US', Number.POSITIVE_INFINITY)).toBe('–')
  })

  it('writes the original text of an integer beyond 2^53', () => {
    expect(formatValue('en-US', 9007199254740992, '9007199254740993')).toBe('9007199254740993')
    // If there is an original text, that text is used even without a number.
    expect(formatValue('en-US', null, '9007199254740993')).toBe('9007199254740993')
    expect(formatValue('en-US', 5, null)).toBe('5')
  })
})

describe('formatPercent', () => {
  it('writes a share of 0–100 without decimals', () => {
    expect(formatPercent('en-US', 25)).toBe('25%')
    expect(formatPercent('en-US', 33.4)).toBe('33%')
    expect(formatPercent('en-US', 66.6)).toBe('67%')
    expect(formatPercent('en-US', 0)).toBe('0%')
    expect(formatPercent('en-US', 100)).toBe('100%')
    expect(formatPercent('ko-KR', 12.5)).toMatch(/^1[23]%$/)
  })
})

describe('formatRange', () => {
  it('joins both ends with the separator of the language', () => {
    expect(formatRange('en-US', 1000, 2000)).toMatch(/^1,000\s?[–-]\s?2,000$/)
    expect(formatRange('ko-KR', 1000, 2000)).toMatch(/^1,000\s?[~–-]\s?2,000$/)
    expect(formatRange('en-US', 0, 0.5)).toMatch(/^0\s?[–-]\s?0\.5$/)
  })

  it('keeps up to six decimals', () => {
    expect(formatRange('en-US', 0.1234567, 0.2)).toContain('0.123457')
  })

  it('writes both ends even when the end is below the start', () => {
    const text = formatRange('en-US', 2000, 1000)

    expect(text).toContain('2,000')
    expect(text).toContain('1,000')
    expect(text.indexOf('2,000')).toBeLessThan(text.indexOf('1,000'))
  })
})

describe('formatTick and formatCompact', () => {
  it('shortens a tick from ten thousand up', () => {
    expect(formatTick('en-US', 400_000)).toBe('400K')
    expect(formatTick('en-US', 12_345)).toBe('12.3K')
    expect(formatTick('en-US', -400_000)).toBe('-400K')
    expect(formatTick('ko-KR', 400_000)).toBe('40만')
  })

  it('writes a smaller tick in full, with at most three decimals', () => {
    expect(formatTick('en-US', 9999)).toBe('9,999')
    expect(formatTick('en-US', 0.12345)).toBe('0.123')
    expect(formatTick('en-US', 0)).toBe('0')
  })

  it('shortens one big number whatever its size', () => {
    expect(formatCompact('en-US', 400_000)).toBe('400K')
    expect(formatCompact('en-US', 1234)).toBe('1.2K')
    expect(formatCompact('en-US', 12)).toBe('12')
  })
})

describe('shorten', () => {
  it('cuts a name longer than the limit and ends it with an ellipsis', () => {
    expect(shorten('abcdefghij', 5)).toBe('abcd…')
    expect(Array.from(shorten('abcdefghij', 5))).toHaveLength(5)
  })

  it('leaves a name within the limit', () => {
    expect(shorten('abcde', 5)).toBe('abcde')
    expect(shorten('', 5)).toBe('')
  })

  it('counts characters, not UTF-16 units', () => {
    expect(shorten('한글이름입니다', 4)).toBe('한글이…')
    expect(shorten('😀😀😀😀😀', 3)).toBe('😀😀…')
    expect(shorten('😀😀😀', 3)).toBe('😀😀😀')
  })
})

describe('legendText', () => {
  it('is the name alone without a detail', () => {
    expect(legendText('paid', undefined)).toBe('paid')
  })

  it('puts the detail after the name', () => {
    expect(legendText('paid', '45%')).toBe('paid 45%')
  })

  it('keeps the detail when the name is shortened first — a long name does not push the share out', () => {
    const long = 'a very long category name that does not fit in a legend'
    const text = legendText(shorten(long, 28), '45%')

    expect(text.endsWith(' 45%')).toBe(true)
    expect(text).toBe(`${long.slice(0, 27)}… 45%`)
  })
})

describe('textWidth', () => {
  it('estimates a Latin character at 6.4 and a Hangul, Han or Kana one at 11', () => {
    expect(textWidth('')).toBe(0)
    expect(textWidth('a')).toBeCloseTo(6.4)
    expect(textWidth('abc')).toBeCloseTo(19.2)
    expect(textWidth('한글')).toBe(22)
    expect(textWidth('漢字')).toBe(22)
    expect(textWidth('かな')).toBe(22)
    expect(textWidth('a한')).toBeCloseTo(17.4)
    expect(textWidth('…')).toBeCloseTo(6.4)
  })
})

describe('fitText', () => {
  it('leaves a name that fits', () => {
    expect(fitText('abc', 100)).toBe('abc')
    expect(fitText('abc', textWidth('abc'))).toBe('abc')
    expect(fitText('', 0)).toBe('')
  })

  it('cuts a longer name to the width and ends it with an ellipsis', () => {
    expect(fitText('abcdefghij', 30)).toBe('abc…')
    expect(fitText('한글이름입니다', 40)).toBe('한글이…')
  })

  it('never returns a name wider than asked, down to the ellipsis alone', () => {
    const names = ['abcdefghijklmnopqrstuvwxyz', '한글이름입니다 mixed with Latin', '😀😀😀😀😀😀😀😀']

    for (const name of names) {
      for (let width = 7; width < 120; width += 9) {
        const fitted = fitText(name, width)

        expect(textWidth(fitted), `${name} @ ${width}`).toBeLessThanOrEqual(width)
        expect(fitted.endsWith('…') || fitted === name, `${name} @ ${width}`).toBe(true)
      }
    }

    expect(fitText('abcdefghij', 5)).toBe('…')
  })
})

describe('units and levels', () => {
  it('has a name for every time unit in every language', () => {
    for (const messages of Object.values(MESSAGES)) {
      for (const unit of TIME_UNITS as readonly TimeUnit[]) {
        expect(byName(messages, { column: 'createdAt', isTime: true, unit }), `${messages.intl} ${unit}`).not.toBe('')
        expect(bucketName(messages, TIME, unit, false), `${messages.intl} ${unit}`).not.toBe('')
      }
    }
  })
})
