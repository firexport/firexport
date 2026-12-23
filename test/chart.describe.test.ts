import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import type { ChartData, ChartInput, ChartNotes } from '../entrypoints/app.content/firestore/chart/aggregate'
import { basisTags, chartChip, chartTitle, legendItems } from '../entrypoints/app.content/firestore/chart/describe'
import { formatPercent, legendText, shorten } from '../entrypoints/app.content/firestore/chart/labels'
import { seriesColor } from '../entrypoints/app.content/firestore/chart/palette'
import type { ChartSpec, ChartType } from '../entrypoints/app.content/firestore/chart/spec'
import { CREATE_TIME_COLUMN, ID_COLUMN, UPDATE_TIME_COLUMN } from '../entrypoints/app.content/firestore/chart/table'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'
import { ko } from '../utils/i18n/messages/ko'
import { at, documentRows, chartInput, inputOf } from './helpers/chartRows'

// **This is a regression test.** The words next to a chart (2026-12-15, firestore/chart/describe.ts: title, tags on the
// basis line, legend). What it protects:
//  - The title is the user's if they wrote one, otherwise it is built from value and basis ("Sum of amount, by day").
//    With a split it names only the first value (the series are the categories of the split).
//  - Aggregation tag: "By count" if rows were counted because there is no number field, and with the number of bins for
//    a histogram. Scatters and results with nothing to draw have none.
//  - Order and color of the tags: limit reached (warn) → aggregation (agg) → top N (agg: grouped or left out) → reduced
//    points (agg) → values of another type and negatives (warn) → missing fields (warn).
//  - There is a legend only with two or more series (slices). Hidden series stay in the legend (that is where they are
//    turned back on).
//  - The legend of a donut gives name (`name`) and percentage (`detail`) separately, so that a long name does not push
//    the percentage out. Percentages are computed from **the sum of the visible slices**, and a hidden slice has none.
//
// **What this does not prove:** the end bucket cut off by limit (`notes.partialIndex`) is not a tag; the picture draws
// it faded (render/XYChart.tsx). Here we only check that it adds no tag.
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

const NO_NOTES: ChartNotes = {
  tops: [],
  downsampledTo: null,
  sampledTo: null,
  excluded: 0,
  negatives: 0,
  partialIndex: null,
}

const day = (date: number, hour = 0) =>
  at(`2026-12-${String(date).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`)

/** Five orders: a time, a category (including an empty string and an empty value), two numbers. */
const orders = inputOf([
  { createdAt: day(1), status: 'paid', amount: 10, qty: 1 },
  { createdAt: day(1, 5), status: 'open', amount: 20, qty: 2 },
  { createdAt: day(2), status: 'paid', amount: 30, qty: 3 },
  { createdAt: day(4), status: '', amount: 40, qty: 4 },
  { createdAt: day(4), status: null, amount: 50, qty: 5 },
])

/** A result without any number field. */
const visits = inputOf([
  { status: 'paid', city: 'seoul' },
  { status: 'open', city: 'seoul' },
  { status: 'paid', city: 'busan' },
])

const LINE = spec({ type: 'line', x: { column: 'createdAt', timeUnit: 'day' }, y: [{ column: 'amount', agg: 'sum' }] })
const SPLIT_LINE = spec({ ...LINE, series: { column: 'status', topN: 8 } })
const TWO_LINES = spec({
  ...LINE,
  y: [
    { column: 'amount', agg: 'sum' },
    { column: 'qty', agg: 'avg' },
  ],
})
const BAR = spec({ type: 'bar', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }], sort: 'y_desc' })
const WIDE_BAR = spec({
  type: 'bar',
  y: [
    { column: 'amount', agg: 'sum' },
    { column: 'qty', agg: 'sum' },
  ],
})
const DONUT = spec({ type: 'donut', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }] })
const SCATTER = spec({ type: 'scatter', x: { column: 'qty' }, y: [{ column: 'amount', agg: 'none' }] })
const KPI = spec({
  type: 'kpi',
  y: [
    { column: 'amount', agg: 'sum' },
    { column: null, agg: 'count' },
  ],
})
const HISTOGRAM = spec({ type: 'histogram', y: [{ column: 'amount', agg: 'none' }] })

function titleOf(chart: ChartSpec, input: ChartInput = orders): string {
  return chartTitle(en, chart, aggregateChart(chart, input))
}

function chipOf(chart: ChartSpec, input: ChartInput = orders): string | null {
  return chartChip(en, chart, aggregateChart(chart, input), input)
}

/**
 * The key of the series or slice for the empty value ("(no value)") or for the rest ("Other"). The aggregation decides
 * those keys.
 */
function keyOf(data: ChartData, kind: 'empty' | 'other'): string {
  const items = data.kind === 'donut' ? data.parts : data.kind === 'xy' || data.kind === 'scatter' ? data.series : []
  const found = items.find((item) => item.label.kind === kind)

  if (found === undefined) {
    throw new Error(`no ${kind} item`)
  }

  return found.key
}

describe('chartTitle', () => {
  it('is what the user wrote', () => {
    expect(titleOf({ ...LINE, title: 'Revenue this week' })).toBe('Revenue this week')
  })

  it('is built from the chart when the user wrote nothing or only blanks', () => {
    expect(titleOf(LINE)).toBe('Sum of amount, by day')
    expect(titleOf({ ...LINE, title: '   ' })).toBe('Sum of amount, by day')
    expect(titleOf({ ...LINE, title: '' })).toBe('Sum of amount, by day')
  })

  it('names the value and the X of a bar, line or area', () => {
    expect(titleOf(BAR)).toBe('Sum of amount, by status')
    expect(titleOf({ ...LINE, type: 'area' })).toBe('Sum of amount, by day')
    expect(titleOf(spec({ type: 'bar', x: { column: 'status' } }))).toBe('Count, by status')
    expect(titleOf({ ...LINE, x: { column: 'createdAt', timeUnit: 'month' } })).toBe('Sum of amount, by month')
  })

  it('names every value when the series are the values', () => {
    expect(titleOf(TWO_LINES)).toBe('Sum of amount, Average of qty, by day')
  })

  it('names only the first value when the series are the split', () => {
    expect(titleOf({ ...TWO_LINES, series: { column: 'status', topN: 8 } })).toBe('Sum of amount, by day')
  })

  it('names the values alone for a bar without X', () => {
    expect(titleOf(WIDE_BAR)).toBe('Sum of amount, Sum of qty')
  })

  it('names the value and the slices of a donut', () => {
    expect(titleOf(DONUT)).toBe('Sum of amount, by status')
    // Without a column to divide the slices, it is only the value.
    expect(titleOf(spec({ type: 'donut', y: [{ column: 'amount', agg: 'sum' }] }))).toBe('Sum of amount')
  })

  it('names Y by X for a scatter', () => {
    expect(titleOf(SCATTER)).toBe('amount, by qty')
  })

  it('names the values of a number chart', () => {
    expect(titleOf(KPI)).toBe('Sum of amount, Count')
  })

  it('names the column of a histogram', () => {
    expect(titleOf(HISTOGRAM)).toBe('Count by amount')
  })

  it('is empty when there is nothing to draw', () => {
    expect(chartTitle(en, BAR, { kind: 'empty', notes: NO_NOTES })).toBe('')
    expect(titleOf(BAR, inputOf([]))).toBe('')
  })

  it('uses the header names of the document ID and the times', () => {
    const input = chartInput(documentRows([{ amount: 1 }, { amount: 2 }]))
    const chart = spec({ type: 'bar', x: { column: ID_COLUMN }, y: [{ column: 'amount', agg: 'sum' }] })

    expect(titleOf(chart, input)).toBe('Sum of amount, by Document ID')
  })

  it('speaks the language of the messages', () => {
    expect(chartTitle(ko, LINE, aggregateChart(LINE, orders))).toBe('amount 합계, 일별')
    expect(chartTitle(ko, HISTOGRAM, aggregateChart(HISTOGRAM, orders))).toBe('amount 건수')
  })
})

describe('chartChip', () => {
  it('says the value and the X', () => {
    expect(chipOf(LINE)).toBe('Sum of amount · by day')
    expect(chipOf(BAR)).toBe('Sum of amount · by status')
    expect(chipOf(TWO_LINES)).toBe('Sum of amount, Average of qty · by day')
    expect(chipOf(SPLIT_LINE)).toBe('Sum of amount · by day')
    expect(chartChip(ko, LINE, aggregateChart(LINE, orders), orders)).toBe('amount 합계 · 일별')
  })

  it('says the values alone when there is no X', () => {
    expect(chipOf(WIDE_BAR)).toBe('Sum of amount, Sum of qty')
    expect(chipOf(KPI)).toBe('Sum of amount, Count')
    expect(chipOf(spec({ type: 'donut', y: [{ column: 'amount', agg: 'sum' }] }))).toBe('Sum of amount')
  })

  it('says the value and the slices of a donut', () => {
    expect(chipOf(DONUT)).toBe('Sum of amount · by status')
  })

  it('says the column and the number of bins of a histogram', () => {
    expect(chipOf(HISTOGRAM)).toBe('Count by amount · 3 bins')
    expect(chipOf({ ...HISTOGRAM, bins: 4 })).toBe('Count by amount · 4 bins')
    expect(chartChip(ko, HISTOGRAM, aggregateChart(HISTOGRAM, orders), orders)).toBe('amount 건수 · 구간 3개')
  })

  it('says "By count" when the result has no number field at all', () => {
    const counted = spec({ type: 'bar', x: { column: 'status' } })

    expect(chipOf(counted, visits)).toBe('By count')
    expect(chipOf(spec({ type: 'donut', x: { column: 'status' } }), visits)).toBe('By count')
    expect(chipOf(spec({ type: 'kpi' }), visits)).toBe('By count')
    expect(chartChip(ko, counted, aggregateChart(counted, visits), visits)).toBe('건수 기준')
  })

  it('says the count like any value when the result has a number field', () => {
    expect(chipOf(spec({ type: 'bar', x: { column: 'status' } }))).toBe('Count · by status')
  })

  it('has nothing to say for a scatter or an empty result', () => {
    expect(chipOf(SCATTER)).toBeNull()
    expect(chartChip(en, BAR, { kind: 'empty', notes: NO_NOTES }, orders)).toBeNull()
  })
})

describe('basisTags', () => {
  /** Tags in short form: [key, color, text]. */
  function tagsOf(
    chart: ChartSpec,
    input: ChartInput,
    notes: Partial<ChartNotes> = {},
    dropped: Parameters<typeof basisTags>[4] = [],
  ): string[][] {
    const data = aggregateChart(chart, input)

    return basisTags(en, chart, { ...data, notes: { ...data.notes, ...notes } }, input, dropped).map((tag) => [
      tag.key,
      tag.tone,
      tag.text,
    ])
  }

  it('is the aggregation alone for a plain chart', () => {
    expect(tagsOf(LINE, orders)).toEqual([['chip', 'agg', 'Sum of amount · by day']])
  })

  it('keeps the order — limit, aggregation, top N, reduced points, left-out values, dropped fields', () => {
    const limited = { ...orders, query: { ...orders.query, limit: 5 } }
    const tags = tagsOf(
      LINE,
      limited,
      {
        tops: [
          { of: 'category', shown: 8, rest: 12, grouped: true },
          { of: 'series', shown: 3, rest: 7, grouped: false },
        ],
        downsampledTo: 5000,
        sampledTo: 4000,
        excluded: 3,
        negatives: 1,
      },
      [
        { path: 'x.column', column: 'region' },
        { path: 'y', column: 'price' },
        { path: 'series.column', column: 'channel' },
      ],
    )

    expect(tags).toEqual([
      ['limit', 'warn', 'limit 5 reached'],
      ['chip', 'agg', 'Sum of amount · by day'],
      ['top:category', 'agg', 'Top 8 · 12 more in Other'],
      ['top:series', 'agg', 'Top 3 · 7 more left out'],
      ['downsampled', 'agg', 'Reduced to 5,000 points per series'],
      ['sampled', 'agg', 'Reduced to 4,000 points'],
      ['excluded', 'warn', '3 values of another type left out'],
      ['negatives', 'warn', '1 negative value left out'],
      ['dropped:x.column:region', 'warn', 'No region field — X axis cleared'],
      ['dropped:y:price', 'warn', 'No price field — value cleared'],
      ['dropped:series.column:channel', 'warn', 'No channel field — split cleared'],
    ])
  })

  it('gives every tag its own key', () => {
    const tags = tagsOf(
      LINE,
      { ...orders, query: { ...orders.query, limit: 5 } },
      {
        tops: [
          { of: 'category', shown: 8, rest: 12, grouped: true },
          { of: 'series', shown: 3, rest: 7, grouped: true },
        ],
        downsampledTo: 5000,
        sampledTo: 5000,
        excluded: 1,
        negatives: 1,
      },
      [
        { path: 'x.column', column: 'a' },
        { path: 'y', column: 'a' },
        { path: 'series.column', column: 'a' },
      ],
    )
    const keys = tags.map((tag) => tag[0])

    expect(new Set(keys).size).toBe(keys.length)
  })

  describe('limit', () => {
    const withLimit = (limit: number | null): ChartInput => ({ ...orders, query: { ...orders.query, limit } })

    it('warns when the result is as long as the limit — there may be more', () => {
      expect(tagsOf(LINE, withLimit(5))[0]).toEqual(['limit', 'warn', 'limit 5 reached'])
      // A result cannot have more rows than limit, but if it does, that is reported too.
      expect(tagsOf(LINE, withLimit(3))[0]).toEqual(['limit', 'warn', 'limit 3 reached'])
    })

    it('does not when the result is shorter, or the query has no limit', () => {
      expect(tagsOf(LINE, withLimit(6)).map((tag) => tag[0])).toEqual(['chip'])
      expect(tagsOf(LINE, withLimit(null)).map((tag) => tag[0])).toEqual(['chip'])
      expect(tagsOf(LINE, withLimit(0)).map((tag) => tag[0])).toEqual(['chip'])
    })

    it('writes the limit with separators', () => {
      const rows = Array.from({ length: 1000 }, (_, index) => ({ status: index % 2 === 0 ? 'paid' : 'open' }))
      const input = inputOf(rows, { limit: 1000 })
      const chart = spec({ type: 'bar', x: { column: 'status' } })

      expect(tagsOf(chart, input)[0]).toEqual(['limit', 'warn', 'limit 1,000 reached'])
      expect(basisTags(ko, chart, aggregateChart(chart, input), input, [])[0]?.text).toBe('limit 1,000 도달')
    })

    it('adds no tag of its own for the bucket cut by the limit', () => {
      expect(tagsOf(LINE, orders, { partialIndex: 3 })).toEqual([['chip', 'agg', 'Sum of amount · by day']])
    })
  })

  describe('top N', () => {
    const cities = inputOf(
      Array.from({ length: 50 }, (_, index) => ({
        city: `city${String(index % 25).padStart(2, '0')}`,
        amount: 100 - (index % 25),
      })),
    )
    const byCity = (patch: Partial<ChartSpec>): ChartSpec =>
      spec({
        type: 'bar',
        x: { column: 'city' },
        y: [{ column: 'amount', agg: 'sum' }],
        sort: 'y_desc',
        limit: { topN: 20, groupRest: true },
        ...patch,
      })

    it('says how many are shown and how many went into Other', () => {
      expect(tagsOf(byCity({}), cities)).toEqual([
        ['chip', 'agg', 'Sum of amount · by city'],
        ['top:category', 'agg', 'Top 20 · 5 more in Other'],
      ])
    })

    it('says how many were left out when the rest cannot be grouped (an average)', () => {
      expect(tagsOf(byCity({ y: [{ column: 'amount', agg: 'avg' }] }), cities)[1]).toEqual([
        'top:category',
        'agg',
        'Top 20 · 5 more left out',
      ])
    })

    it('says how many were left out when the user chose not to group', () => {
      expect(tagsOf(byCity({ limit: { topN: 5, groupRest: false } }), cities)[1]).toEqual([
        'top:category',
        'agg',
        'Top 5 · 20 more left out',
      ])
    })

    it('says the same of the series of a split', () => {
      const users = inputOf(
        Array.from({ length: 40 }, (_, index) => ({
          createdAt: day(1 + (index % 4)),
          who: `u${index % 10}`,
          amount: index + 1,
        })),
      )

      expect(tagsOf({ ...LINE, series: { column: 'who', topN: 3 } }, users)).toEqual([
        ['chip', 'agg', 'Sum of amount · by day'],
        ['top:series', 'agg', 'Top 3 · 7 more in Other'],
      ])
    })

    it('speaks the language of the messages', () => {
      const chart = byCity({})

      expect(basisTags(ko, chart, aggregateChart(chart, cities), cities, [])[1]?.text).toBe(
        '상위 20개 · 나머지 5개 기타',
      )
    })
  })

  describe('left-out values', () => {
    const mixed = inputOf([
      { k: 'a', v: 50 },
      { k: 'b', v: 30 },
      { k: 'c', v: 20 },
      { k: 'd', v: 10 },
      { k: 'e', v: 8 },
      { k: 'f', v: 6 },
      { k: 'g', v: 4 },
      { k: 'h', v: 2 },
      { k: 'neg', v: -5 },
      { k: 'a', v: 'text' },
    ])

    it('warns about values of another type and negative slices, after the top N', () => {
      const donut = spec({
        type: 'donut',
        x: { column: 'k' },
        y: [{ column: 'v', agg: 'sum' }],
        limit: { topN: 6, groupRest: true },
      })

      expect(tagsOf(donut, mixed)).toEqual([
        ['chip', 'agg', 'Sum of v · by k'],
        ['top:category', 'agg', 'Top 6 · 2 more in Other'],
        ['excluded', 'warn', '1 value of another type left out'],
        ['negatives', 'warn', '1 negative value left out'],
      ])
    })

    it('counts in the plural', () => {
      const tags = tagsOf(LINE, orders, { excluded: 1234, negatives: 2 })

      expect(tags.slice(1)).toEqual([
        ['excluded', 'warn', '1,234 values of another type left out'],
        ['negatives', 'warn', '2 negative values left out'],
      ])
    })

    it('says nothing when none were left out', () => {
      expect(tagsOf(LINE, orders, { excluded: 0, negatives: 0 }).map((tag) => tag[0])).toEqual(['chip'])
    })
  })

  describe('dropped fields', () => {
    it('warns what was cleared for each kind of setting', () => {
      const tags = tagsOf(LINE, orders, {}, [
        { path: 'x.column', column: 'status' },
        { path: 'y', column: 'amount' },
        { path: 'series.column', column: 'status' },
      ])

      expect(tags.slice(1)).toEqual([
        ['dropped:x.column:status', 'warn', 'No status field — X axis cleared'],
        ['dropped:y:amount', 'warn', 'No amount field — value cleared'],
        ['dropped:series.column:status', 'warn', 'No status field — split cleared'],
      ])
    })

    it('uses the header names of the document ID and the times', () => {
      const tags = tagsOf(LINE, orders, {}, [
        { path: 'x.column', column: CREATE_TIME_COLUMN },
        { path: 'x.column', column: UPDATE_TIME_COLUMN },
        { path: 'series.column', column: ID_COLUMN },
      ])

      expect(tags.slice(1).map((tag) => tag[2])).toEqual([
        'No Create Time field — X axis cleared',
        'No Update Time field — X axis cleared',
        'No Document ID field — split cleared',
      ])
    })

    it('speaks the language of the messages', () => {
      const data = aggregateChart(LINE, orders)

      expect(basisTags(ko, LINE, data, orders, [{ path: 'series.column', column: 'status' }]).at(-1)?.text).toBe(
        'status 필드가 없어 분할 해제',
      )
    })
  })

  it('has no aggregation tag for a scatter, and nothing at all for an empty result', () => {
    expect(tagsOf(SCATTER, orders)).toEqual([])
    expect(tagsOf(SCATTER, orders, { sampledTo: 5000 })).toEqual([['sampled', 'agg', 'Reduced to 5,000 points']])
    expect(basisTags(en, BAR, { kind: 'empty', notes: NO_NOTES }, inputOf([]), [])).toEqual([])
  })

  it('has a text in every language for every tag', () => {
    const data = aggregateChart(LINE, orders)
    const full: ChartData = {
      ...data,
      notes: {
        tops: [
          { of: 'category', shown: 8, rest: 12, grouped: true },
          { of: 'series', shown: 3, rest: 7, grouped: false },
        ],
        downsampledTo: 5000,
        sampledTo: 5000,
        excluded: 3,
        negatives: 1,
        partialIndex: null,
      },
    }
    const limited = { ...orders, query: { ...orders.query, limit: 5 } }

    for (const messages of Object.values(MESSAGES)) {
      const tags = basisTags(messages, LINE, full, limited, [
        { path: 'x.column', column: 'region' },
        { path: 'y', column: 'price' },
        { path: 'series.column', column: 'channel' },
      ])

      expect(tags, messages.intl).toHaveLength(11)

      for (const tag of tags) {
        expect(tag.text.trim(), `${messages.intl} ${tag.key}`).not.toBe('')
      }
    }
  })
})

describe('legendItems', () => {
  describe('series', () => {
    it('has none for one series — the basis line already names it', () => {
      expect(legendItems(en, aggregateChart(LINE, orders), 'light', [])).toEqual([])
      expect(legendItems(en, aggregateChart(BAR, orders), 'light', [])).toEqual([])
      expect(legendItems(en, aggregateChart(WIDE_BAR, orders), 'light', [])).toEqual([])
      expect(legendItems(en, aggregateChart(SCATTER, orders), 'light', [])).toEqual([])
    })

    it('names every series of a split, in the colour of its rank', () => {
      const data = aggregateChart(SPLIT_LINE, orders)

      expect(legendItems(en, data, 'light', [])).toEqual([
        { key: keyOf(data, 'empty'), name: '(no value)', color: seriesColor('light', 0), hidden: false },
        { key: '', name: '""', color: seriesColor('light', 1), hidden: false },
        { key: 'paid', name: 'paid', color: seriesColor('light', 2), hidden: false },
        { key: 'open', name: 'open', color: seriesColor('light', 3), hidden: false },
      ])
    })

    it('names every value when the series are the values', () => {
      const items = legendItems(en, aggregateChart(TWO_LINES, orders), 'dark', [])

      expect(items.map((item) => [item.name, item.color])).toEqual([
        ['Sum of amount', seriesColor('dark', 0)],
        ['Average of qty', seriesColor('dark', 1)],
      ])
    })

    it('keeps a hidden series in the legend, marked hidden', () => {
      const items = legendItems(en, aggregateChart(SPLIT_LINE, orders), 'light', ['paid', 'gone'])

      expect(items.map((item) => [item.name, item.hidden])).toEqual([
        ['(no value)', false],
        ['""', false],
        ['paid', true],
        ['open', false],
      ])
    })

    it('never carries a detail', () => {
      for (const item of legendItems(en, aggregateChart(SPLIT_LINE, orders), 'light', ['paid'])) {
        expect(item).not.toHaveProperty('detail')
      }
    })

    it('names the series of a split scatter', () => {
      const chart = spec({ ...SCATTER, series: { column: 'status', topN: 8 } })
      const items = legendItems(en, aggregateChart(chart, orders), 'light', [])

      expect(items.map((item) => item.name)).toEqual(['(no value)', '""', 'paid', 'open'])
    })

    it('paints the rest in the grey of Other', () => {
      const users = inputOf(
        Array.from({ length: 40 }, (_, index) => ({
          createdAt: day(1 + (index % 4)),
          who: `u${index % 10}`,
          amount: index + 1,
        })),
      )
      const data = aggregateChart({ ...LINE, series: { column: 'who', topN: 3 } }, users)
      const items = legendItems(en, data, 'light', [])

      expect(items).toHaveLength(4)
      expect(items.at(-1)).toEqual({
        key: keyOf(data, 'other'),
        name: 'Other',
        color: seriesColor('light', -1),
        hidden: false,
      })
    })
  })

  describe('donut', () => {
    const donut = aggregateChart(DONUT, orders)
    const emptyKey = keyOf(donut, 'empty')

    it('gives the name and the share apart', () => {
      // 50 + 40 + 40 + 20 = 150
      expect(legendItems(en, donut, 'light', [])).toEqual([
        { key: emptyKey, name: '(no value)', detail: '33%', color: seriesColor('light', 0), hidden: false },
        { key: '', name: '""', detail: '27%', color: seriesColor('light', 1), hidden: false },
        { key: 'paid', name: 'paid', detail: '27%', color: seriesColor('light', 2), hidden: false },
        { key: 'open', name: 'open', detail: '13%', color: seriesColor('light', 3), hidden: false },
      ])
    })

    it('never puts the share in the name — a long name is shortened without losing it', () => {
      const long = 'a very long category name that does not fit in a legend'
      const input = inputOf([
        { k: long, v: 3 },
        { k: 'b', v: 1 },
      ])
      const chart = spec({ type: 'donut', x: { column: 'k' }, y: [{ column: 'v', agg: 'sum' }] })
      const [first] = legendItems(en, aggregateChart(chart, input), 'light', [])

      expect(first?.name).toBe(long)
      expect(first?.detail).toBe('75%')
      // How the legend on screen and the saved picture join them (render/Legend.tsx, exportChart.ts).
      expect(legendText(shorten(first?.name ?? '', 28), first?.detail)).toBe(`${long.slice(0, 27)}… 75%`)
    })

    it('computes the share over the visible slices only', () => {
      // Hiding (no value) 50 leaves 40 + 40 + 20 = 100
      const items = legendItems(en, donut, 'light', [emptyKey])

      expect(items.map((item) => [item.name, item.detail, item.hidden])).toEqual([
        ['(no value)', undefined, true],
        ['""', '40%', false],
        ['paid', '40%', false],
        ['open', '20%', false],
      ])
    })

    it('gives a hidden slice no detail at all', () => {
      const [hidden] = legendItems(en, donut, 'light', [emptyKey])

      expect(hidden).toEqual({ key: emptyKey, name: '(no value)', color: seriesColor('light', 0), hidden: true })
      expect(hidden).not.toHaveProperty('detail')
    })

    it('gives no detail when every slice is hidden', () => {
      const items = legendItems(en, donut, 'light', [emptyKey, '', 'paid', 'open'])

      expect(items.map((item) => item.hidden)).toEqual([true, true, true, true])

      for (const item of items) {
        expect(item).not.toHaveProperty('detail')
      }
    })

    it('has none for one slice', () => {
      const single = aggregateChart(spec({ type: 'donut', y: [{ column: 'amount', agg: 'sum' }] }), orders)

      expect(legendItems(en, single, 'light', [])).toEqual([])
    })

    it('names the rest Other, in grey, with its share', () => {
      const input = inputOf([
        { k: 'a', v: 50 },
        { k: 'b', v: 30 },
        { k: 'c', v: 20 },
        { k: 'd', v: 10 },
        { k: 'e', v: 8 },
        { k: 'f', v: 6 },
        { k: 'g', v: 4 },
        { k: 'h', v: 2 },
      ])
      const chart = spec({
        type: 'donut',
        x: { column: 'k' },
        y: [{ column: 'v', agg: 'sum' }],
        limit: { topN: 6, groupRest: true },
      })
      const data = aggregateChart(chart, input)
      const items = legendItems(en, data, 'dark', [])

      expect(items).toHaveLength(7)
      expect(items.at(-1)).toEqual({
        key: keyOf(data, 'other'),
        name: 'Other',
        detail: formatPercent('en-US', (6 / 130) * 100),
        color: seriesColor('dark', -1),
        hidden: false,
      })
    })

    it('writes the share in the language of the messages', () => {
      expect(legendItems(ko, donut, 'light', []).map((item) => [item.name, item.detail])).toEqual([
        ['(값 없음)', '33%'],
        ['""', '27%'],
        ['paid', '27%'],
        ['open', '13%'],
      ])
    })
  })

  it('has none for a number chart, a histogram or an empty result', () => {
    expect(legendItems(en, aggregateChart(KPI, orders), 'light', [])).toEqual([])
    expect(legendItems(en, aggregateChart(HISTOGRAM, orders), 'light', [])).toEqual([])
    expect(legendItems(en, { kind: 'empty', notes: NO_NOTES }, 'light', [])).toEqual([])
  })
})
