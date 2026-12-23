import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  aggregateChart,
  autoTimeUnit,
  bucketSpan,
  bucketStart,
  hasDuplicateCells,
  lttbIndexes,
  nextBucket,
  niceStep,
  safeTimeUnit,
} from '../entrypoints/app.content/firestore/chart/aggregate'
import type {
  ChartData,
  ChartInput,
  DonutData,
  HistogramData,
  KpiData,
  ScatterData,
  XYData,
} from '../entrypoints/app.content/firestore/chart/aggregate'
import type { ColumnProfile } from '../entrypoints/app.content/firestore/chart/profile'
import type { ChartSpec, ChartType } from '../entrypoints/app.content/firestore/chart/spec'
import { at, inputOf, wire } from './helpers/chartRows'

// **This is a regression test.** The aggregation step (2026-12-15, firestore/chart/aggregate.ts: table model and
// ChartSpec → the values the renderer draws). What it protects:
//  - Time units are truncated in the browser's time zone, and weeks start on Monday. Buckets run without gaps: the sum
//    and count of an empty bucket are 0, the others have no value.
//  - The automatic unit is the smallest one with at most 500 buckets of which at least half have a value (or the
//    largest unit if there is none).
//  - Outside the top N, only sum, count, min and max are grouped into "Other" (always last). Averages are not grouped;
//    only the number cut is reported.
//  - The rank of a series (= its color) is decided by its value. Ordinal categories (weekday, month) keep their own
//    order instead of being sorted by value.
//  - An empty X is the "(no value)" category. Values of another type are not drawn, only counted.
//  - Many points are reduced: lines with LTTB (5,000 per series), scatters to a sample of 5,000.
//  - If limit was reached and X is the ordering field, the end bucket on the cut-off side is reported.
//
// The time zone is fixed to UTC.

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

function spec(patch: Partial<ChartSpec> & { type: ChartType }): ChartSpec {
  return {
    version: 1,
    y: [{ column: null, agg: 'count' }],
    sort: 'x_asc',
    stack: 'none',
    orientation: 'vertical',
    logScale: false,
    zeroBase: true,
    showValues: false,
    legend: 'top',
    axisNames: false,
    ...patch,
  }
}

function xy(data: ChartData): XYData {
  if (data.kind !== 'xy') {
    throw new Error(`expected xy, got ${data.kind}`)
  }

  return data
}

function as<T extends ChartData>(data: ChartData, kind: T['kind']): T {
  if (data.kind !== kind) {
    throw new Error(`expected ${kind}, got ${data.kind}`)
  }

  return data as T
}

function timeProfile(times: readonly string[]): ColumnProfile {
  const profile = inputOf(times.map((time) => ({ t: at(time) }))).profile.byKey.get('t')

  if (profile === undefined) {
    throw new Error('no time column')
  }

  return profile
}

const day = (date: number, hour = 0) =>
  `2026-12-${String(date).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`

/** Category names in short form: ISO dates for times, strings as they are. */
function labels(data: XYData): string[] {
  return data.categories.map((category) =>
    category.label.kind === 'time'
      ? new Date(category.label.time).toISOString().slice(0, 13)
      : category.label.kind === 'text'
        ? category.label.text
        : category.label.kind,
  )
}

describe('time units', () => {
  it('finds the start of each unit — weeks start on Monday', () => {
    // 2026-12-16 is a Wednesday.
    const time = Date.UTC(2026, 11, 16, 13, 45)

    expect(bucketStart(time, 'hour')).toBe(Date.UTC(2026, 11, 16, 13))
    expect(bucketStart(time, 'day')).toBe(Date.UTC(2026, 11, 16))
    expect(bucketStart(time, 'week')).toBe(Date.UTC(2026, 11, 14))
    expect(bucketStart(Date.UTC(2026, 11, 20, 23), 'week')).toBe(Date.UTC(2026, 11, 14))
    expect(bucketStart(time, 'month')).toBe(Date.UTC(2026, 11, 1))
    expect(bucketStart(time, 'quarter')).toBe(Date.UTC(2026, 9, 1))
    expect(bucketStart(time, 'year')).toBe(Date.UTC(2026, 0, 1))
  })

  it('steps to the next unit across month and year ends', () => {
    expect(nextBucket(Date.UTC(2026, 11, 31, 23), 'hour')).toBe(Date.UTC(2027, 0, 1))
    expect(nextBucket(Date.UTC(2026, 11, 31), 'day')).toBe(Date.UTC(2027, 0, 1))
    expect(nextBucket(Date.UTC(2026, 11, 28), 'week')).toBe(Date.UTC(2027, 0, 4))
    expect(nextBucket(Date.UTC(2026, 11, 1), 'month')).toBe(Date.UTC(2027, 0, 1))
    expect(nextBucket(Date.UTC(2026, 9, 1), 'quarter')).toBe(Date.UTC(2027, 0, 1))
    expect(nextBucket(Date.UTC(2026, 0, 1), 'year')).toBe(Date.UTC(2027, 0, 1))
  })

  it('counts the units between two times, both ends included', () => {
    const from = Date.UTC(2026, 0, 31, 22)
    const to = Date.UTC(2026, 3, 1, 1)

    expect(bucketSpan(from, to, 'hour')).toBe(24 * 59 + 4)
    expect(bucketSpan(from, to, 'day')).toBe(61)
    expect(bucketSpan(from, to, 'week')).toBe(10)
    expect(bucketSpan(from, to, 'month')).toBe(4)
    expect(bucketSpan(from, to, 'quarter')).toBe(2)
    expect(bucketSpan(from, to, 'year')).toBe(1)
    expect(bucketSpan(to, from, 'day')).toBe(0)
  })

  it('picks the smallest unit that keeps the buckets under 500', () => {
    // Documents over 30 days, several per day. Hours would make 720 buckets, so the unit is day.
    const times = Array.from({ length: 60 }, (_, index) => day(1 + (index % 30), index % 24))

    expect(autoTimeUnit(timeProfile(times))).toBe('day')
    // Documents within the same hour have no unit that separates them, so it is the smallest unit.
    expect(autoTimeUnit(timeProfile(['2026-12-01T10:00:01Z', '2026-12-01T10:20:00Z', '2026-12-01T10:40:00Z']))).toBe(
      'hour',
    )
  })

  it('skips a unit that would leave most of its buckets empty', () => {
    // 24 rows over six days (18 distinct times). With hours most buckets would be empty and the line would drop to 0
    // after every point. The unit is day.
    const sparse = Array.from({ length: 24 }, (_, index) => day(1 + (index % 6), index % 9))

    expect(autoTimeUnit(timeProfile(sparse))).toBe('day')

    // One row every hour for ten days: the hour unit is filled.
    const dense = Array.from({ length: 240 }, (_, index) => day(1 + Math.floor(index / 24), index % 24))

    expect(autoTimeUnit(timeProfile(dense))).toBe('hour')
    // If the result is sparse in every unit, it is the largest unit, which has the fewest empty buckets.
    expect(autoTimeUnit(timeProfile(['2016-03-01T00:00:00Z', '2026-03-01T00:00:00Z']))).toBe('year')
  })

  it('keeps points that come one a month, or one a year, in that unit', () => {
    // An aggregated result with one point per month. With days, the twelve points would be scattered among empty
    // buckets.
    const monthly = Array.from({ length: 12 }, (_, index) => `2026-${String(index + 1).padStart(2, '0')}-01T00:00:00Z`)

    expect(autoTimeUnit(timeProfile(monthly))).toBe('month')
    // They do not have to be the start of a month (month starts truncated in another time zone).
    expect(autoTimeUnit(timeProfile(monthly.map((time) => time.replace('-01T00', '-01T09'))))).toBe('month')
    expect(autoTimeUnit(timeProfile(['2024-05-01T00:00:00Z', '2025-05-01T00:00:00Z', '2026-05-01T00:00:00Z']))).toBe(
      'year',
    )
  })

  it('raises a chosen unit that would make too many buckets', () => {
    const decade = timeProfile(['2016-01-01T00:00:00Z', '2026-01-01T00:00:00Z'])

    expect(safeTimeUnit(decade, 'hour')).toBe('day')
    expect(safeTimeUnit(decade, 'month')).toBe('month')
  })
})

describe('line and bar over time', () => {
  const input = inputOf([
    { createdAt: at(day(1, 3)), amount: 10 },
    { createdAt: at(day(1, 9)), amount: 5 },
    { createdAt: at(day(3, 1)), amount: 7 },
  ])
  const x = { column: 'createdAt', timeUnit: 'day' as const }

  it('makes contiguous buckets — an empty bucket sums to 0', () => {
    const data = xy(aggregateChart(spec({ type: 'line', x, y: [{ column: 'amount', agg: 'sum' }] }), input))

    expect(data.x).toEqual({ column: 'createdAt', isTime: true, unit: 'day' })
    expect(labels(data)).toEqual(['2026-12-01T00', '2026-12-02T00', '2026-12-03T00'])
    expect(data.series).toHaveLength(1)
    expect(data.series[0]?.values).toEqual([15, 0, 7])
    expect(data.series[0]?.label).toEqual({ kind: 'value', value: { column: 'amount', agg: 'sum' } })
  })

  it('has no value in an empty bucket for the other aggregations', () => {
    const values = (agg: 'avg' | 'min' | 'max' | 'count' | 'count_distinct') =>
      xy(aggregateChart(spec({ type: 'line', x, y: [{ column: 'amount', agg }] }), input)).series[0]?.values

    expect(values('avg')).toEqual([7.5, null, 7])
    expect(values('min')).toEqual([5, null, 7])
    expect(values('max')).toEqual([10, null, 7])
    expect(values('count')).toEqual([2, 0, 1])
    expect(values('count_distinct')).toEqual([2, 0, 1])
  })

  it('counts rows when the value has no column', () => {
    const data = xy(aggregateChart(spec({ type: 'bar', x }), input))

    expect(data.series[0]?.values).toEqual([2, 0, 1])
  })

  it('always runs in time order, whatever the sort', () => {
    const data = xy(
      aggregateChart(spec({ type: 'line', x, sort: 'y_desc', y: [{ column: 'amount', agg: 'sum' }] }), input),
    )

    expect(labels(data)).toEqual(['2026-12-01T00', '2026-12-02T00', '2026-12-03T00'])
  })

  it('uses the automatic unit when none is chosen', () => {
    const data = xy(aggregateChart(spec({ type: 'line', x: { column: 'createdAt' } }), input))

    // Three documents over three days. With hours, 47 buckets would hold three values. The unit is day (two of the
    // three days have a value).
    expect(data.x.unit).toBe('day')
    expect(data.categories).toHaveLength(3)
  })

  it('puts rows with no X into a "(no value)" category at the end', () => {
    const withEmpty = inputOf([
      { createdAt: null, amount: 1 },
      { createdAt: at(day(1)), amount: 2 },
      { createdAt: at(day(2)), amount: 4 },
      { amount: 8 },
    ])
    const data = xy(aggregateChart(spec({ type: 'bar', x, y: [{ column: 'amount', agg: 'sum' }] }), withEmpty))

    expect(labels(data)).toEqual(['2026-12-01T00', '2026-12-02T00', 'empty'])
    expect(data.series[0]?.values).toEqual([2, 4, 9])
  })

  it('does not draw values of another type, and counts them', () => {
    const mixed = inputOf([
      ...Array.from({ length: 9 }, (_, index) => ({ createdAt: at(day(1 + index)), amount: 1 })),
      { createdAt: at(day(10)), amount: 'n/a' },
    ])
    const data = xy(aggregateChart(spec({ type: 'line', x, y: [{ column: 'amount', agg: 'sum' }] }), mixed))

    expect(data.notes.excluded).toBe(1)
    expect(data.series[0]?.values.at(-1)).toBe(0)
  })

  it('reduces a long line to 5,000 points', () => {
    // 6,001 buckets in hours.
    const long = inputOf([
      { createdAt: at('2026-01-01T00:00:00Z'), amount: 1 },
      { createdAt: at('2026-09-08T00:00:00Z'), amount: 2 },
    ])
    const data = xy(
      aggregateChart(
        spec({ type: 'line', x: { column: 'createdAt', timeUnit: 'hour' }, y: [{ column: 'amount', agg: 'sum' }] }),
        long,
      ),
    )

    expect(data.categories).toHaveLength(5000)
    expect(data.series[0]?.values).toHaveLength(5000)
    expect(data.notes.downsampledTo).toBe(5000)
    // Both ends are kept.
    expect(data.series[0]?.values[0]).toBe(1)
    expect(data.series[0]?.values.at(-1)).toBe(2)
  })

  it('marks the cut end bucket when the limit was reached and X is the sort field', () => {
    const run = (direction: 'asc' | 'desc', limit: number | null, field = 'createdAt') =>
      xy(
        aggregateChart(
          spec({ type: 'line', x }),
          inputOf([{ createdAt: at(day(1)) }, { createdAt: at(day(2)) }, { createdAt: at(day(3)) }], {
            orderBy: { field, direction },
            limit,
          }),
        ),
      ).notes.partialIndex

    expect(run('desc', 3)).toBe(0)
    expect(run('asc', 3)).toBe(2)
    // If limit was not reached, or the ordering field is not X, no bucket is cut off.
    expect(run('desc', 10)).toBeNull()
    expect(run('desc', null)).toBeNull()
    expect(run('desc', 3, 'amount')).toBeNull()
  })
})

describe('categories', () => {
  const regions = Array.from({ length: 25 }, (_, index) => ({
    region: `r${String(index).padStart(2, '0')}`,
    amount: index + 1,
  }))

  it('sorts by value and groups the rest into "other" at the end', () => {
    const data = xy(
      aggregateChart(
        spec({
          type: 'bar',
          x: { column: 'region' },
          y: [{ column: 'amount', agg: 'sum' }],
          sort: 'y_desc',
          limit: { topN: 20, groupRest: true },
        }),
        inputOf(regions),
      ),
    )

    expect(data.categories).toHaveLength(21)
    expect(labels(data).slice(0, 3)).toEqual(['r24', 'r23', 'r22'])
    expect(data.categories.at(-1)?.label).toEqual({ kind: 'other' })
    // The five smallest (1+2+3+4+5).
    expect(data.series[0]?.values.at(-1)).toBe(15)
    expect(data.notes.tops).toEqual([{ of: 'category', shown: 20, rest: 5, grouped: true }])
  })

  it('keeps "other" last under every sort', () => {
    for (const sort of ['x_asc', 'x_desc', 'y_asc', 'y_desc'] as const) {
      const data = xy(
        aggregateChart(
          spec({
            type: 'bar',
            x: { column: 'region' },
            y: [{ column: 'amount', agg: 'sum' }],
            sort,
            limit: { topN: 3, groupRest: true },
          }),
          inputOf(regions),
        ),
      )

      expect(data.categories.at(-1)?.label, sort).toEqual({ kind: 'other' })
      expect(data.categories).toHaveLength(4)
    }
  })

  it('cuts instead of grouping when the aggregation cannot be added up', () => {
    const run = (agg: 'avg' | 'count_distinct' | 'min' | 'max', groupRest = true) =>
      xy(
        aggregateChart(
          spec({
            type: 'bar',
            x: { column: 'region' },
            y: [{ column: 'amount', agg }],
            sort: 'y_desc',
            limit: { topN: 20, groupRest },
          }),
          inputOf(regions),
        ),
      )

    expect(run('avg').categories).toHaveLength(20)
    expect(run('avg').notes.tops).toEqual([{ of: 'category', shown: 20, rest: 5, grouped: false }])
    expect(run('count_distinct').categories).toHaveLength(20)
    // "Other" for min and max is the min and max of what was grouped.
    expect(run('min').series[0]?.values.at(-1)).toBe(1)
    expect(run('max').series[0]?.values.at(-1)).toBe(5)
    // Does not group when told not to.
    expect(run('max', false).categories).toHaveLength(20)
  })

  it('shows 20 bars when no limit is given', () => {
    const data = xy(aggregateChart(spec({ type: 'bar', x: { column: 'region' }, sort: 'y_desc' }), inputOf(regions)))

    expect(data.categories).toHaveLength(21)
  })

  it('keeps the order of weekdays instead of sorting by value', () => {
    const data = xy(
      aggregateChart(
        spec({ type: 'bar', x: { column: 'weekday' }, y: [{ column: 'amount', agg: 'sum' }], sort: 'y_desc' }),
        inputOf([
          { weekday: 'Sun', amount: 50 },
          { weekday: 'Wed', amount: 9 },
          { weekday: 'Mon', amount: 1 },
        ]),
      ),
    )

    expect(labels(data)).toEqual(['Mon', 'Wed', 'Sun'])
  })

  it('sorts names with numbers in them by number', () => {
    const data = xy(
      aggregateChart(
        spec({ type: 'bar', x: { column: 'step' } }),
        inputOf([{ step: 'step 10' }, { step: 'step 2' }, { step: 'step 1' }, { step: null }]),
      ),
    )

    expect(labels(data)).toEqual(['step 1', 'step 2', 'step 10', 'empty'])
  })

  it('reads numbers and booleans as category names', () => {
    const data = xy(
      aggregateChart(
        spec({ type: 'bar', x: { column: 'isPaid' }, sort: 'y_desc' }),
        inputOf([{ isPaid: true }, { isPaid: false }, { isPaid: true }]),
      ),
    )

    expect(labels(data)).toEqual(['true', 'false'])
    expect(data.series[0]?.values).toEqual([2, 1])
  })
})

describe('series', () => {
  const rows = [
    { createdAt: at(day(1)), status: 'open', amount: 10 },
    { createdAt: at(day(1)), status: 'paid', amount: 40 },
    { createdAt: at(day(2)), status: 'paid', amount: 60 },
    { createdAt: at(day(2)), status: 'void', amount: 1 },
    { createdAt: at(day(2)), status: null, amount: 5 },
  ]
  const base = {
    type: 'line' as const,
    x: { column: 'createdAt', timeUnit: 'day' as const },
    y: [{ column: 'amount', agg: 'sum' as const }],
  }

  it('splits by a column — the largest series comes first and gets the first color', () => {
    const data = xy(aggregateChart(spec({ ...base, series: { column: 'status', topN: 8 } }), inputOf(rows)))

    expect(data.splitBy).toBe('status')
    expect(data.series.map((series) => [series.label, series.color, series.values])).toEqual([
      [{ kind: 'text', text: 'paid' }, 0, [40, 60]],
      [{ kind: 'text', text: 'open' }, 1, [10, 0]],
      [{ kind: 'empty' }, 2, [0, 5]],
      [{ kind: 'text', text: 'void' }, 3, [0, 1]],
    ])
  })

  it('keeps the top N series and groups the rest', () => {
    const data = xy(aggregateChart(spec({ ...base, series: { column: 'status', topN: 2 } }), inputOf(rows)))

    expect(data.series.map((series) => [series.label.kind, series.color, series.values])).toEqual([
      ['text', 0, [40, 60]],
      ['text', 1, [10, 0]],
      ['other', -1, [0, 6]],
    ])
    expect(data.notes.tops).toEqual([{ of: 'series', shown: 2, rest: 2, grouped: true }])
  })

  it('drops the rest when the aggregation cannot be added up', () => {
    const data = xy(
      aggregateChart(
        spec({ ...base, y: [{ column: 'amount', agg: 'avg' }], series: { column: 'status', topN: 2 } }),
        inputOf(rows),
      ),
    )

    expect(data.series).toHaveLength(2)
    expect(data.notes.tops).toEqual([{ of: 'series', shown: 2, rest: 2, grouped: false }])
  })

  it('makes one series per value column when there is no split', () => {
    const data = xy(
      aggregateChart(
        spec({
          ...base,
          type: 'bar',
          y: [
            { column: 'amount', agg: 'sum' },
            { column: null, agg: 'count' },
          ],
          stack: 'stacked',
        }),
        inputOf(rows),
      ),
    )

    expect(data.splitBy).toBeNull()
    expect(data.stack).toBe('stacked')
    expect(data.series.map((series) => [series.label, series.color, series.values])).toEqual([
      [{ kind: 'value', value: { column: 'amount', agg: 'sum' } }, 0, [50, 66]],
      [{ kind: 'value', value: { column: null, agg: 'count' } }, 1, [2, 3]],
    ])
  })

  it('does not stack a single series', () => {
    const data = xy(aggregateChart(spec({ ...base, stack: 'stacked' }), inputOf(rows)))

    expect(data.stack).toBe('none')
  })

  it('does not stack lines', () => {
    const y = [
      { column: 'amount', agg: 'sum' as const },
      { column: null, agg: 'count' as const },
    ]

    expect(xy(aggregateChart(spec({ ...base, type: 'line', y, stack: 'stacked' }), inputOf(rows))).stack).toBe('none')
    expect(xy(aggregateChart(spec({ ...base, type: 'area', y, stack: 'percent' }), inputOf(rows))).stack).toBe(
      'percent',
    )
  })
})

describe('values as they are', () => {
  it('keeps the original text of a big integer when a cell is one value', () => {
    const data = xy(
      aggregateChart(
        spec({ type: 'bar', x: { column: 'name' }, y: [{ column: 'views', agg: 'none' }] }),
        inputOf([
          { name: 'a', views: wire({ integerValue: '9007199254740993' }) },
          { name: 'b', views: 3 },
        ]),
      ),
    )

    expect(data.series[0]?.values).toEqual([9007199254740992, 3])
    expect(data.series[0]?.exact).toEqual(['9007199254740993', null])
  })

  it('draws one bar per value column when a bar has no X', () => {
    const input = inputOf([{ a: 3, b: 5, c: 1 }])
    const y = ['a', 'b', 'c'].map((column) => ({ column, agg: 'none' as const }))
    const data = xy(aggregateChart(spec({ type: 'bar', y }), input))

    expect(data.x.column).toBeNull()
    expect(data.categories.map((category) => category.label)).toEqual(y.map((value) => ({ kind: 'value', value })))
    expect(data.series).toHaveLength(1)
    expect(data.series[0]?.label).toEqual({ kind: 'none' })
    expect(data.series[0]?.values).toEqual([3, 5, 1])
    expect(xy(aggregateChart(spec({ type: 'bar', y, sort: 'y_desc' }), input)).series[0]?.values).toEqual([5, 3, 1])
    expect(xy(aggregateChart(spec({ type: 'bar', y, sort: 'x_desc' }), input)).series[0]?.values).toEqual([1, 5, 3])
  })
})

describe('donut', () => {
  it('makes slices by the X column, largest first', () => {
    const data = as<DonutData>(
      aggregateChart(
        spec({ type: 'donut', x: { column: 'region' }, y: [{ column: 'amount', agg: 'sum' }] }),
        inputOf([
          { region: 'KR', amount: 10 },
          { region: 'US', amount: 30 },
          { region: 'KR', amount: 5 },
        ]),
      ),
      'donut',
    )

    expect(data.field).toBe('region')
    expect(data.parts.map((part) => [part.label, part.value, part.color])).toEqual([
      [{ kind: 'text', text: 'US' }, 30, 0],
      [{ kind: 'text', text: 'KR' }, 15, 1],
    ])
    expect(data.total).toBe(45)
  })

  it('keeps six slices and groups the rest', () => {
    const data = as<DonutData>(
      aggregateChart(
        spec({ type: 'donut', x: { column: 'region' }, y: [{ column: 'amount', agg: 'sum' }] }),
        inputOf(Array.from({ length: 9 }, (_, index) => ({ region: `r${index}`, amount: index + 1 }))),
      ),
      'donut',
    )

    expect(data.parts).toHaveLength(7)
    expect(data.parts.at(-1)).toEqual({ key: expect.any(String), label: { kind: 'other' }, color: -1, value: 6 })
    expect(data.notes.tops).toEqual([{ of: 'category', shown: 6, rest: 3, grouped: true }])
    expect(data.total).toBe(45)
  })

  it('drops negative slices and says how many', () => {
    const data = as<DonutData>(
      aggregateChart(
        spec({ type: 'donut', x: { column: 'region' }, y: [{ column: 'amount', agg: 'sum' }] }),
        inputOf([
          { region: 'KR', amount: 10 },
          { region: 'US', amount: -30 },
        ]),
      ),
      'donut',
    )

    expect(data.parts).toHaveLength(1)
    expect(data.notes.negatives).toBe(1)
    expect(data.total).toBe(10)
  })

  it('splits by the series column before the X column, and never by time', () => {
    const rows = [
      { createdAt: at(day(1)), status: 'paid' },
      { createdAt: at(day(2)), status: 'open' },
      { createdAt: at(day(3)), status: 'paid' },
    ]
    const bySeries = as<DonutData>(
      aggregateChart(
        spec({ type: 'donut', x: { column: 'createdAt' }, series: { column: 'status', topN: 8 } }),
        inputOf(rows),
      ),
      'donut',
    )
    const byTime = as<DonutData>(
      aggregateChart(spec({ type: 'donut', x: { column: 'createdAt' } }), inputOf(rows)),
      'donut',
    )

    expect(bySeries.field).toBe('status')
    expect(bySeries.parts.map((part) => part.value)).toEqual([2, 1])
    expect(byTime.field).toBeNull()
    expect(byTime.parts.map((part) => part.value)).toEqual([3])
  })
})

describe('scatter', () => {
  it('draws one point per row with both values', () => {
    const data = as<ScatterData>(
      aggregateChart(
        spec({ type: 'scatter', x: { column: 'price' }, y: [{ column: 'qty', agg: 'none' }] }),
        inputOf([
          { price: 1.5, qty: 10 },
          { price: 2.5, qty: null },
          { price: null, qty: 7 },
          { price: 3.5, qty: 30 },
        ]),
      ),
      'scatter',
    )

    expect(data.x.type).toBe('number')
    expect([...data.xs]).toEqual([1.5, 3.5])
    expect([...data.ys]).toEqual([10, 30])
    expect([...data.groups]).toEqual([0, 0])
    expect(data.series).toHaveLength(1)
  })

  it('colors the points by a category', () => {
    const data = as<ScatterData>(
      aggregateChart(
        spec({
          type: 'scatter',
          x: { column: 'price' },
          y: [{ column: 'qty', agg: 'none' }],
          series: { column: 'region', topN: 8 },
        }),
        inputOf([
          { price: 1, qty: 1, region: 'KR' },
          { price: 2, qty: 50, region: 'US' },
          { price: 3, qty: 2, region: 'KR' },
        ]),
      ),
      'scatter',
    )

    expect(data.splitBy).toBe('region')
    expect(data.series.map((series) => series.label)).toEqual([
      { kind: 'text', text: 'US' },
      { kind: 'text', text: 'KR' },
    ])
    expect([...data.groups]).toEqual([1, 0, 1])
  })

  it('places a category X by its position', () => {
    const data = as<ScatterData>(
      aggregateChart(
        spec({ type: 'scatter', x: { column: 'region' }, y: [{ column: 'qty', agg: 'none' }] }),
        inputOf([
          { region: 'US', qty: 1 },
          { region: 'KR', qty: 2 },
          { region: 'KR', qty: 3 },
        ]),
      ),
      'scatter',
    )

    expect(data.x.type).toBe('category')
    expect(data.x.categories.map((category) => category.key)).toEqual(['KR', 'US'])
    expect([...data.xs]).toEqual([1, 0, 0])
  })

  it('samples 5,000 points out of more', () => {
    const data = as<ScatterData>(
      aggregateChart(
        spec({ type: 'scatter', x: { column: 'a' }, y: [{ column: 'b', agg: 'none' }] }),
        inputOf(Array.from({ length: 6000 }, (_, index) => ({ a: index, b: index * 2 }))),
      ),
      'scatter',
    )

    expect(data.xs).toHaveLength(5000)
    expect(data.notes.sampledTo).toBe(5000)
    expect(data.xs[0]).toBe(0)
    expect(data.ys[1]).toBe(data.xs[1] === undefined ? Number.NaN : data.xs[1] * 2)
  })
})

describe('number and histogram', () => {
  it('reads one number per value', () => {
    const one = as<KpiData>(
      aggregateChart(spec({ type: 'kpi', y: [{ column: 'n', agg: 'none' }] }), inputOf([{ n: 6 }])),
      'kpi',
    )
    const many = as<KpiData>(
      aggregateChart(
        spec({
          type: 'kpi',
          y: [
            { column: 'n', agg: 'sum' },
            { column: 'n', agg: 'avg' },
            { column: null, agg: 'count' },
          ],
        }),
        inputOf([{ n: 6 }, { n: 2 }, { n: null }]),
      ),
      'kpi',
    )

    expect(one.items).toEqual([{ value: { column: 'n', agg: 'none' }, number: 6, exact: null }])
    expect(many.items.map((item) => item.number)).toEqual([8, 4, 3])
  })

  it('picks bins with round edges', () => {
    const data = as<HistogramData>(
      aggregateChart(
        spec({ type: 'histogram', y: [{ column: 'v', agg: 'none' }] }),
        inputOf(Array.from({ length: 100 }, (_, index) => ({ v: index + 1 }))),
      ),
      'histogram',
    )

    expect(data).toMatchObject({ column: 'v', start: 0, step: 20, counts: [19, 20, 20, 20, 20, 1] })
  })

  it('uses exactly the chosen number of bins', () => {
    const data = as<HistogramData>(
      aggregateChart(
        spec({ type: 'histogram', y: [{ column: 'v', agg: 'none' }], bins: 4 }),
        inputOf(Array.from({ length: 100 }, (_, index) => ({ v: index + 1 }))),
      ),
      'histogram',
    )

    expect(data).toMatchObject({ start: 1, step: 24.75, counts: [25, 25, 25, 25] })
  })

  it('makes one bin when every value is the same, and never more than 50', () => {
    const same = as<HistogramData>(
      aggregateChart(spec({ type: 'histogram', y: [{ column: 'v', agg: 'none' }] }), inputOf([{ v: 3 }, { v: 3 }])),
      'histogram',
    )
    // Values crowded on one side and one far away: the width is narrow, so the number of bins tends to grow.
    const skewed = as<HistogramData>(
      aggregateChart(
        spec({ type: 'histogram', y: [{ column: 'v', agg: 'none' }] }),
        inputOf([...Array.from({ length: 500 }, (_, index) => ({ v: index % 7 })), { v: 100000 }]),
      ),
      'histogram',
    )

    expect(same.counts).toEqual([2])
    expect(skewed.counts.length).toBeLessThanOrEqual(50)
    expect(skewed.counts.reduce((sum, count) => sum + count, 0)).toBe(501)
  })

  it('rounds a step up to 1, 2, 2.5, 5 or 10 times a power of ten', () => {
    expect([0.3, 1.2, 2.2, 2.6, 7, 19.8, 250].map(niceStep)).toEqual([0.5, 2, 2.5, 5, 10, 20, 250])
    expect(niceStep(0)).toBe(1)
  })
})

describe('nothing to draw', () => {
  const input = inputOf([{ region: 'KR', amount: 1 }])

  it('is empty for a result with no rows', () => {
    expect(aggregateChart(spec({ type: 'bar', x: { column: 'region' } }), inputOf([])).kind).toBe('empty')
  })

  it('is empty when the columns are missing', () => {
    expect(aggregateChart(spec({ type: 'bar', x: { column: 'gone' } }), input).kind).toBe('empty')
    expect(aggregateChart(spec({ type: 'line' }), input).kind).toBe('empty')
    expect(aggregateChart(spec({ type: 'scatter', x: { column: 'amount' } }), input).kind).toBe('empty')
    expect(aggregateChart(spec({ type: 'histogram' }), input).kind).toBe('empty')
    expect(aggregateChart(spec({ type: 'kpi', y: [] }), input).kind).toBe('empty')
  })
})

describe('hasDuplicateCells', () => {
  const input: ChartInput = inputOf([
    { region: 'KR', status: 'paid', createdAt: at(day(1, 1)) },
    { region: 'KR', status: 'open', createdAt: at(day(1, 5)) },
    { region: 'US', status: 'paid', createdAt: at(day(2, 1)) },
  ])

  it('tells whether an (X, series) pair repeats', () => {
    expect(hasDuplicateCells(input, { column: 'region' }, null)).toBe(true)
    expect(hasDuplicateCells(input, { column: 'region' }, 'status')).toBe(false)
    expect(hasDuplicateCells(input, { column: 'status' }, null)).toBe(true)
  })

  it('compares time by its bucket', () => {
    expect(hasDuplicateCells(input, { column: 'createdAt', timeUnit: 'hour' }, null)).toBe(false)
    expect(hasDuplicateCells(input, { column: 'createdAt', timeUnit: 'day' }, null)).toBe(true)
  })

  it('treats every row as one cell when there is no X', () => {
    expect(hasDuplicateCells(input, null, null)).toBe(true)
    expect(hasDuplicateCells(inputOf([{ n: 1 }]), null, null)).toBe(false)
  })
})

describe('lttbIndexes', () => {
  it('keeps both ends and the spike', () => {
    const values = Array.from({ length: 100 }, (_, index) => (index === 50 ? 100 : 0))
    const picked = lttbIndexes(values, 10)

    expect(picked).toHaveLength(10)
    expect(picked[0]).toBe(0)
    expect(picked.at(-1)).toBe(99)
    expect(picked).toContain(50)
    expect([...picked].sort((a, b) => a - b)).toEqual(picked)
  })

  it('returns every index when there is nothing to reduce', () => {
    expect(lttbIndexes([1, 2, 3], 10)).toEqual([0, 1, 2])
    expect(lttbIndexes([1, 2, 3, 4], 2)).toEqual([0, 1, 2, 3])
  })
})
