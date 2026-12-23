import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  isCategory,
  isIdItself,
  isMeasure,
  parseIsoDate,
  profileTable,
  wordsOf,
} from '../entrypoints/app.content/firestore/chart/profile'
import type { ColumnProfile } from '../entrypoints/app.content/firestore/chart/profile'
import { buildChartTable } from '../entrypoints/app.content/firestore/chart/table'
import { at, chartRow, documentRows, ref } from './helpers/chartRows'

// **This is a regression test.** The semantic type of a column (2026-12-15, firestore/chart/profile.ts: the first match
// from the top). What it protects:
//  - The type comes from the Firestore value type (the majority type is at least 90%). Below that, the name and the
//    values decide the meaning.
//  - With an identifier name (`id`, `…Id`, `…Key`), even a number is not a measure. An integer with a year name
//    (1900–2100) is a time.
//  - A ratio name (`rate`, `price`, `평균` (average) …) is a measure grouped by average, unless the name also says total
//    (`total…`).
//  - Strings: identifier → ISO date (at least 90%) → code → ordinal (weekday, month, quarter) → category (40 characters
//    or fewer on average) → long text.
//
// The time zone is fixed to UTC, because an ISO date without a time zone is read in the browser's time zone.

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

/** Puts the values into one column and reads the profile of that column. */
function profileOf(name: string, values: readonly unknown[]): ColumnProfile {
  const table = buildChartTable(values.map((value) => chartRow({ [name]: value })))
  const profile = profileTable(table).byKey.get(name)

  if (profile === undefined) {
    throw new Error(`no column ${name}`)
  }

  return profile
}

function semanticOf(name: string, values: readonly unknown[]): string {
  return profileOf(name, values).semantic
}

describe('numbers', () => {
  it('is a measure by default, with its range and scale', () => {
    const profile = profileOf('amount', [10, -30, 20, null])

    expect(profile).toMatchObject({
      kind: 'number',
      semantic: 'measure',
      count: 3,
      empty: 1,
      excluded: 0,
      distinct: 3,
      min: -30,
      max: 20,
      meanAbs: 20,
      hasNegative: true,
    })
    expect(isMeasure(profile)).toBe(true)
  })

  it('is an identifier when the name says so', () => {
    for (const name of ['id', '_id', 'uid', 'userId', 'user_id', 'orderID', 'apiKey']) {
      expect(semanticOf(name, [1, 2, 3]), name).toBe('identifier')
    }

    // The name of a map's subfield is its last segment.
    const nested = profileTable(buildChartTable([chartRow({ a: { storeId: 1 } }), chartRow({ a: { storeId: 2 } })]))

    expect(nested.byKey.get('a.storeId')?.semantic).toBe('identifier')

    for (const name of ['paid', 'valid', 'width', 'idle']) {
      expect(semanticOf(name, [1, 2, 3]), name).toBe('measure')
    }
  })

  it('reads whole years under a year name as time', () => {
    const profile = profileOf('fiscalYear', [2024, 2025, 2026])

    expect(profile.semantic).toBe('time')
    expect(profile.min).toBe(new Date(2024, 0, 1).getTime())
    expect([...(profile.times ?? [])]).toEqual([2024, 2025, 2026].map((year) => new Date(year, 0, 1).getTime()))
    expect(isMeasure(profile)).toBe(false)

    // Out of range or not an integer: just a number.
    expect(semanticOf('year', [1, 2, 3])).toBe('measure')
    expect(semanticOf('year', [2024.5, 2025])).toBe('measure')
    expect(semanticOf('연도', [2024, 2025])).toBe('time')
  })

  it('is a code under a code name', () => {
    for (const name of ['statusCode', 'type', 'zip', 'http_status']) {
      expect(semanticOf(name, [200, 404]), name).toBe('code')
    }
  })

  it('is a ratio under a ratio name, unless the name is a total', () => {
    for (const name of ['rate', 'conversionRate', 'unitPrice', 'avgScore', 'percentage', 'pct', '전환율', '평균금액']) {
      expect(semanticOf(name, [1.5, 2.5]), name).toBe('ratio')
    }

    for (const name of ['totalPrice', 'priceSum', 'total_score', '총평균', '합계단가', 'amount']) {
      expect(semanticOf(name, [1.5, 2.5]), name).toBe('measure')
    }
  })
})

describe('strings', () => {
  it('is an identifier by name or when the values are UUIDs', () => {
    expect(semanticOf('orderId', ['a', 'b'])).toBe('identifier')
    expect(semanticOf('token', ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', '3F2504E0-4F89-41D3-9A0C-0305E82C3302'])).toBe(
      'identifier',
    )
  })

  it('is time when at least 90% read as ISO dates', () => {
    const dates = Array.from({ length: 9 }, (_, index) => `2026-12-0${index + 1}`)
    const profile = profileOf('day', [...dates, 'unknown'])

    expect(profile).toMatchObject({ kind: 'string', semantic: 'time', count: 9, excluded: 1, distinct: 9 })
    expect(profile.min).toBe(Date.UTC(2026, 11, 1))
    expect(profile.times?.[0]).toBe(Date.UTC(2026, 11, 1))
    expect(Number.isNaN(profile.times?.[9])).toBe(true)

    // At 80% it is not a time.
    expect(semanticOf('day', [...dates.slice(0, 8), 'x', 'y'])).toBe('category')
  })

  it('is a code under a code name', () => {
    expect(semanticOf('status', ['paid', 'open'])).toBe('code')
    expect(isCategory(profileOf('status', ['paid', 'open']))).toBe(true)
  })

  it('is ordinal for weekdays, months and quarters, in several languages', () => {
    const weekdays = profileOf('weekday', ['Wed', 'Mon', 'sun'])

    expect(weekdays.semantic).toBe('ordinal')
    expect(weekdays.ordinal).toEqual(
      new Map([
        ['Wed', 2],
        ['Mon', 0],
        ['sun', 6],
      ]),
    )
    expect(profileOf('m', ['March', 'January']).ordinal?.get('March')).toBe(2)
    expect(profileOf('요일', ['화요일', '월요일']).ordinal?.get('화요일')).toBe(1)
    expect(profileOf('q', ['Q3', 'Q1']).ordinal?.get('Q3')).toBe(2)
    expect(profileOf('분기', ['2분기', '1분기']).ordinal?.get('2분기')).toBe(1)

    // If even one value is outside the dictionary, it is not ordinal.
    expect(semanticOf('weekday', ['Mon', 'Someday'])).toBe('category')
  })

  it('splits category from long text at an average of 40 characters', () => {
    expect(semanticOf('region', ['Seoul', 'Busan'])).toBe('category')
    expect(semanticOf('body', ['x'.repeat(41), 'y'.repeat(41)])).toBe('text')
    expect(profileOf('region', ['Seoul', 'Busan']).avgLength).toBe(5)
  })
})

describe('other types', () => {
  it('reads timestamps as time', () => {
    const profile = profileOf('createdAt', [at('2026-12-01T00:00:00Z'), at('2026-12-03T00:00:00Z'), null])

    expect(profile).toMatchObject({ kind: 'time', semantic: 'time', count: 2, empty: 1, distinct: 2 })
    expect(profile.max).toBe(Date.UTC(2026, 11, 3))
  })

  it('reads booleans as a category and references as an identifier', () => {
    expect(profileOf('isPaid', [true, false, true])).toMatchObject({ semantic: 'category', distinct: 2 })
    expect(profileOf('owner', [ref('users/a'), ref('users/b')])).toMatchObject({
      kind: 'reference',
      semantic: 'identifier',
      distinct: 2,
      avgLength: 7,
    })
  })

  it('does not use maps, arrays or a column with no dominant type', () => {
    expect(semanticOf('tags', [['a'], ['b']])).toBe('unused')
    // 8 numbers, 2 strings: the majority type falls short of 90%.
    expect(semanticOf('mixed', [1, 2, 3, 4, 5, 6, 7, 8, 'a', 'b'])).toBe('unused')
    // 9 numbers, 1 string: a number column, with the one string left out.
    expect(profileOf('mostly', [1, 2, 3, 4, 5, 6, 7, 8, 9, 'a'])).toMatchObject({
      semantic: 'measure',
      count: 9,
      excluded: 1,
    })
  })

  it('reads the document ID as the ID itself', () => {
    const profile = profileTable(buildChartTable(documentRows([{ storeId: 's1' }, { storeId: 's2' }])))
    const id = profile.byKey.get('__name__')
    const store = profile.byKey.get('storeId')

    expect(id?.semantic).toBe('identifier')
    expect(id !== undefined && isIdItself(id)).toBe(true)
    expect(store?.semantic).toBe('identifier')
    expect(store !== undefined && isIdItself(store)).toBe(false)
  })
})

describe('small readers', () => {
  it('splits a name into words', () => {
    expect(wordsOf('unitPrice')).toEqual(['unit', 'price'])
    expect(wordsOf('userID')).toEqual(['user', 'id'])
    expect(wordsOf('HTTPCode')).toEqual(['http', 'code'])
    expect(wordsOf('total_amount-v2')).toEqual(['total', 'amount', 'v', '2'])
    expect(wordsOf('_id')).toEqual(['id'])
  })

  it('reads ISO dates, in the local zone when none is given', () => {
    expect(parseIsoDate('2026-12-15')).toBe(new Date(2026, 11, 15).getTime())
    expect(parseIsoDate('2026-12-15T09:30')).toBe(new Date(2026, 11, 15, 9, 30).getTime())
    expect(parseIsoDate('2026-12-15 09:30:15.25')).toBe(new Date(2026, 11, 15, 9, 30, 15, 250).getTime())
    expect(parseIsoDate('2026-12-15T09:30:00Z')).toBe(Date.UTC(2026, 11, 15, 9, 30))
    expect(parseIsoDate('2026-12-15T09:30:00+09:00')).toBe(Date.UTC(2026, 11, 15, 0, 30))
    expect(parseIsoDate('2026-12-15T09:30:00-0130')).toBe(Date.UTC(2026, 11, 15, 11, 0))
  })

  it('rejects text that is not a real date', () => {
    for (const text of ['2026-02-30', '2026-13-01', '2026-12-15T25:00', '20261215', 'December 15', '2026-12-1']) {
      expect(parseIsoDate(text), text).toBeNull()
    }
  })
})
