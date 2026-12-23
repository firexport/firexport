/** @vitest-environment happy-dom */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import type { ChartData, ChartInput } from '../entrypoints/app.content/firestore/chart/aggregate'
import {
  chartFilename,
  chartRows,
  chartTsv,
  pictureSvg,
  standaloneChart,
} from '../entrypoints/app.content/firestore/chart/exportChart'
import type { ChartPicture } from '../entrypoints/app.content/firestore/chart/exportChart'
import { fitText, textWidth } from '../entrypoints/app.content/firestore/chart/labels'
import { SURFACE } from '../entrypoints/app.content/firestore/chart/palette'
import { TIME_UNITS } from '../entrypoints/app.content/firestore/chart/spec'
import type { ChartSpec, ChartType } from '../entrypoints/app.content/firestore/chart/spec'
import { ID_COLUMN } from '../entrypoints/app.content/firestore/chart/table'
import { en } from '../utils/i18n/messages/en'
import { ko } from '../utils/i18n/messages/ko'
import { at, chartInput, documentRows, inputOf, wire } from './helpers/chartRows'

// **This is a regression test.** Chart export (2026-12-15, firestore/chart/exportChart.ts: copying the data and the
// picture of the save menu). What it protects:
//  - The data is **the values the chart drew** (not the result documents). The first line is the header, followed by
//    one line per category (bucket). "(no value)", `""` and "Other" get a line each too.
//  - Numbers are written plainly, without digit grouping (so that the place they are pasted into reads them as
//    numbers). A cell that shows an integer beyond 2^53 as is has the original text. A cell without a value is blank.
//  - Time buckets are text that sorts: `2026-12-14 09:00` · `2026-12-14` · `2026-12` · `2026-Q4` · `2026`. A week is
//    its first day (Monday).
//  - In tab-separated text, tabs and line breaks inside a name become a single space (they do not break the cells).
//  - Picture: title → basis line → legend → chart are stacked in this order, and the background and text have the
//    colors of the theme. In the legend the name is first shortened to the width, then the percentage (`detail`) is
//    appended.
//  - The chart in the picture is a copy of the one on screen: values painted by the style sheet are written as
//    attributes and classes are removed. What hovering left behind (crosshair, selected points) is left out. The
//    picture on screen is not touched. The picture has no external resources (a tainted canvas could not make a PNG).
//
// **What this does not prove:** `pngOfSvg`, `copyPng` and `saveBlob` need a real canvas, clipboard and download, so
// they are not called here (they are measured in the real console). happy-dom's `getComputedStyle` only gives values
// set by the style sheet, so what it looks like when the browser's defaults (such as `fill: rgb(0, 0, 0)`) are written
// as attributes cannot be seen here. Whether a browser draws the SVG is not checked either.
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

const rowsOf = (chart: ChartSpec, input: ChartInput = orders, messages = en) =>
  chartRows(messages, aggregateChart(chart, input))

const tsvOf = (chart: ChartSpec, input: ChartInput = orders, messages = en) =>
  chartTsv(messages, aggregateChart(chart, input))

describe('chartRows — bar, line and area', () => {
  it('heads the table with the X column and one column per series', () => {
    const chart = spec({ type: 'bar', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }], sort: 'y_desc' })

    expect(rowsOf(chart)).toEqual([
      ['status', 'Sum of amount'],
      ['(no value)', 50],
      ['""', 40],
      ['paid', 40],
      ['open', 20],
    ])
  })

  it('writes a row for every bucket of a time X, the empty ones too', () => {
    const chart = spec({
      type: 'line',
      x: { column: 'createdAt', timeUnit: 'day' },
      y: [
        { column: 'amount', agg: 'sum' },
        { column: 'qty', agg: 'avg' },
      ],
    })

    // There is no document on December 3: the sum is 0 and the average has no value.
    expect(rowsOf(chart)).toEqual([
      ['createdAt', 'Sum of amount', 'Average of qty'],
      ['2026-12-01', 30, 1.5],
      ['2026-12-02', 30, 3],
      ['2026-12-03', 0, null],
      ['2026-12-04', 90, 4.5],
    ])
  })

  it('writes one column per series of a split, named as the legend names them', () => {
    const chart = spec({
      type: 'area',
      x: { column: 'createdAt', timeUnit: 'day' },
      y: [{ column: 'amount', agg: 'sum' }],
      series: { column: 'status', topN: 8 },
      stack: 'stacked',
    })

    expect(rowsOf(chart)).toEqual([
      ['createdAt', '(no value)', '""', 'paid', 'open'],
      ['2026-12-01', 0, 0, 10, 20],
      ['2026-12-02', 0, 0, 30, 0],
      ['2026-12-03', 0, 0, 0, 0],
      ['2026-12-04', 50, 40, 0, 0],
    ])
  })

  it('writes the values, not the shares, of a 100% stack', () => {
    const input = inputOf([
      { k: 'a', s: 'x', v: 1 },
      { k: 'a', s: 'y', v: 3 },
      { k: 'b', s: 'x', v: 2 },
      { k: 'b', s: 'y', v: 2 },
    ])
    const chart = spec({
      type: 'bar',
      x: { column: 'k' },
      y: [{ column: 'v', agg: 'sum' }],
      series: { column: 's', topN: 8 },
      stack: 'percent',
    })

    expect(rowsOf(chart, input)).toEqual([
      ['k', 'y', 'x'],
      ['a', 3, 1],
      ['b', 2, 2],
    ])
  })

  it('writes the rest as "Other", last', () => {
    const cities = inputOf(
      Array.from({ length: 50 }, (_, index) => ({
        city: `city${String(index % 25).padStart(2, '0')}`,
        amount: 100 - (index % 25),
      })),
    )
    const chart = spec({
      type: 'bar',
      x: { column: 'city' },
      y: [{ column: 'amount', agg: 'sum' }],
      sort: 'y_desc',
      limit: { topN: 20, groupRest: true },
    })
    const rows = rowsOf(chart, cities)

    expect(rows).toHaveLength(22)
    expect(rows[1]).toEqual(['city00', 200])
    expect(rows[20]).toEqual(['city19', 162])
    expect(rows[21]).toEqual(['Other', 780])
    expect(rowsOf(chart, cities, ko)[21]).toEqual(['기타', 780])
  })

  it('writes "Other" as a series column of a split', () => {
    const users = inputOf(
      Array.from({ length: 40 }, (_, index) => ({
        createdAt: day(1 + (index % 4)),
        who: `u${index % 10}`,
        amount: index + 1,
      })),
    )
    const chart = spec({
      type: 'line',
      x: { column: 'createdAt', timeUnit: 'day' },
      y: [{ column: 'amount', agg: 'sum' }],
      series: { column: 'who', topN: 3 },
    })

    expect(rowsOf(chart, users)).toEqual([
      ['createdAt', 'u9', 'u8', 'u7', 'Other'],
      ['2026-12-01', 0, 38, 0, 152],
      ['2026-12-02', 40, 0, 56, 104],
      ['2026-12-03', 0, 58, 0, 152],
      ['2026-12-04', 60, 0, 36, 124],
    ])
  })

  it('names a bar without X by its values, under an unnamed first column', () => {
    const chart = spec({
      type: 'bar',
      y: [
        { column: 'amount', agg: 'sum' },
        { column: 'qty', agg: 'sum' },
      ],
    })

    expect(rowsOf(chart)).toEqual([
      ['', 'Value'],
      ['Sum of amount', 150],
      ['Sum of qty', 15],
    ])
    expect(rowsOf(chart, orders, ko)[0]).toEqual(['', ko.resultChart.panel.value])
  })

  it('uses the header name of the document ID', () => {
    const input = chartInput(documentRows([{ v: 1 }, { v: 2 }]))
    const chart = spec({ type: 'bar', x: { column: ID_COLUMN }, y: [{ column: 'v', agg: 'none' }] })

    expect(rowsOf(chart, input)).toEqual([
      ['Document ID', 'v'],
      ['d0', 1],
      ['d1', 2],
    ])
  })

  it('speaks the language of the messages', () => {
    const chart = spec({ type: 'bar', x: { column: 'status' }, sort: 'y_desc' })
    const rows = rowsOf(chart, orders, ko)

    expect(rows[0]).toEqual(['status', '건수'])
    expect(rows.map((row) => row[0])).toContain('(값 없음)')
    expect(rows.map((row) => row[0])).toContain('""')
  })

  describe('time buckets', () => {
    const months = inputOf([
      { createdAt: at('2026-01-15T00:00:00Z'), amount: 1 },
      { createdAt: at('2026-02-15T10:00:00Z'), amount: 2 },
      { createdAt: at('2026-04-15T00:00:00Z'), amount: 3 },
    ])
    const firstTwo = (unit: (typeof TIME_UNITS)[number]) =>
      rowsOf(
        spec({ type: 'bar', x: { column: 'createdAt', timeUnit: unit }, y: [{ column: 'amount', agg: 'sum' }] }),
        months,
      ).slice(1, 3)

    it('are written as text that sorts, by unit', () => {
      expect(firstTwo('hour')).toEqual([
        ['2026-01-15 00:00', 1],
        ['2026-01-15 01:00', 0],
      ])
      expect(firstTwo('day')).toEqual([
        ['2026-01-15', 1],
        ['2026-01-16', 0],
      ])
      // 2026-01-15 is a Thursday. Its week starts on Monday the 12th.
      expect(firstTwo('week')).toEqual([
        ['2026-01-12', 1],
        ['2026-01-19', 0],
      ])
      expect(firstTwo('month')).toEqual([
        ['2026-01', 1],
        ['2026-02', 2],
      ])
      expect(firstTwo('quarter')).toEqual([
        ['2026-Q1', 3],
        ['2026-Q2', 3],
      ])
      expect(firstTwo('year')).toEqual([['2026', 6]])
    })

    it('sort as text in the order of time, in every unit', () => {
      for (const unit of TIME_UNITS) {
        const names = rowsOf(
          spec({ type: 'bar', x: { column: 'createdAt', timeUnit: unit }, y: [{ column: 'amount', agg: 'sum' }] }),
          months,
        )
          .slice(1)
          .map((row) => String(row[0]))

        expect([...names].sort(), unit).toEqual(names)
        expect(new Set(names).size, unit).toBe(names.length)
      }
    })

    it('are the same text in every language', () => {
      const chart = spec({
        type: 'bar',
        x: { column: 'createdAt', timeUnit: 'month' },
        y: [{ column: 'amount', agg: 'sum' }],
      })

      expect(rowsOf(chart, months, ko).slice(1)).toEqual(rowsOf(chart, months, en).slice(1))
    })
  })

  describe('numbers', () => {
    it('are written as numbers, without separators or rounding', () => {
      const input = inputOf([
        { k: 'a', v: 1234567.891 },
        { k: 'b', v: -5.5 },
        { k: 'c', v: 0 },
      ])
      const chart = spec({ type: 'bar', x: { column: 'k' }, y: [{ column: 'v', agg: 'sum' }] })

      expect(rowsOf(chart, input).slice(1)).toEqual([
        ['a', 1234567.891],
        ['b', -5.5],
        ['c', 0],
      ])
      expect(tsvOf(chart, input)).toBe('k\tSum of v\na\t1234567.891\nb\t-5.5\nc\t0')
    })

    it('are the original text for an integer beyond 2^53 that stands as it is', () => {
      const input = inputOf([
        { name: 'a', total: wire({ integerValue: '9007199254740993' }) },
        { name: 'b', total: 12 },
      ])
      const chart = spec({ type: 'bar', x: { column: 'name' }, y: [{ column: 'total', agg: 'none' }] })

      expect(rowsOf(chart, input)).toEqual([
        ['name', 'total'],
        ['a', '9007199254740993'],
        ['b', 12],
      ])
      expect(tsvOf(chart, input)).toBe('name\ttotal\na\t9007199254740993\nb\t12')
    })
  })
})

describe('chartRows — donut', () => {
  it('heads the table with the slice column and the value', () => {
    const chart = spec({ type: 'donut', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }] })

    expect(rowsOf(chart)).toEqual([
      ['status', 'Sum of amount'],
      ['(no value)', 50],
      ['""', 40],
      ['paid', 40],
      ['open', 20],
    ])
  })

  it('writes the rest as "Other", and the values rather than the shares', () => {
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

    expect(rowsOf(chart, input)).toEqual([
      ['k', 'Sum of v'],
      ['a', 50],
      ['b', 30],
      ['c', 20],
      ['d', 10],
      ['e', 8],
      ['f', 6],
      ['Other', 6],
    ])
  })

  it('names the one slice of a donut without a slice column by its value', () => {
    expect(rowsOf(spec({ type: 'donut', y: [{ column: 'amount', agg: 'sum' }] }))).toEqual([
      ['', 'Sum of amount'],
      ['Sum of amount', 150],
    ])
  })

  it('counts rows under "Count"', () => {
    expect(rowsOf(spec({ type: 'donut', x: { column: 'status' } }))[0]).toEqual(['status', 'Count'])
  })
})

describe('chartRows — scatter', () => {
  it('writes one row per point — X and Y as numbers', () => {
    const chart = spec({ type: 'scatter', x: { column: 'qty' }, y: [{ column: 'amount', agg: 'none' }] })

    expect(rowsOf(chart)).toEqual([
      ['qty', 'amount'],
      [1, 10],
      [2, 20],
      [3, 30],
      [4, 40],
      [5, 50],
    ])
  })

  it('writes a time X to the second, and the series of a split in a third column', () => {
    const input = inputOf([
      { seenAt: at('2026-12-01T05:06:07Z'), status: 'paid', amount: 10 },
      { seenAt: at('2026-12-02T00:00:00Z'), status: 'open', amount: 20 },
      { seenAt: at('2026-12-04T23:59:59Z'), status: '', amount: 40 },
      { seenAt: at('2026-12-04T00:00:00Z'), status: null, amount: 50 },
      { seenAt: at('2026-12-05T00:00:00Z'), status: 'paid', amount: 60 },
    ])
    const chart = spec({
      type: 'scatter',
      x: { column: 'seenAt' },
      y: [{ column: 'amount', agg: 'none' }],
      series: { column: 'status', topN: 8 },
    })

    expect(rowsOf(chart, input)).toEqual([
      ['seenAt', 'amount', 'status'],
      ['2026-12-01 05:06:07', 10, 'paid'],
      ['2026-12-02 00:00:00', 20, 'open'],
      ['2026-12-04 23:59:59', 40, '""'],
      ['2026-12-04 00:00:00', 50, '(no value)'],
      ['2026-12-05 00:00:00', 60, 'paid'],
    ])
  })

  it('writes a category X by its name', () => {
    const chart = spec({ type: 'scatter', x: { column: 'status' }, y: [{ column: 'amount', agg: 'none' }] })

    expect(rowsOf(chart)).toEqual([
      ['status', 'amount'],
      ['paid', 10],
      ['open', 20],
      ['paid', 30],
      ['""', 40],
      ['(no value)', 50],
    ])
  })

  it('has no series column without a split', () => {
    const chart = spec({ type: 'scatter', x: { column: 'qty' }, y: [{ column: 'amount', agg: 'none' }] })

    for (const row of rowsOf(chart)) {
      expect(row).toHaveLength(2)
    }
  })
})

describe('chartRows — number', () => {
  it('writes a name and a value for each number, with no header row', () => {
    const chart = spec({
      type: 'kpi',
      y: [
        { column: 'amount', agg: 'sum' },
        { column: null, agg: 'count' },
      ],
    })

    expect(rowsOf(chart)).toEqual([
      ['Sum of amount', 150],
      ['Count', 5],
    ])
    expect(tsvOf(chart)).toBe('Sum of amount\t150\nCount\t5')
  })

  it('writes the original text of an integer beyond 2^53', () => {
    const input = inputOf([{ total: wire({ integerValue: '9007199254740993' }) }])

    expect(rowsOf(spec({ type: 'kpi', y: [{ column: 'total', agg: 'none' }] }), input)).toEqual([
      ['total', '9007199254740993'],
    ])
  })
})

describe('chartRows — histogram', () => {
  it('writes the two ends of each bin and its count', () => {
    expect(rowsOf(spec({ type: 'histogram', y: [{ column: 'amount', agg: 'none' }] }))).toEqual([
      ['amount', '', 'Count'],
      [0, 20, 1],
      [20, 40, 2],
      [40, 60, 2],
    ])
    expect(rowsOf(spec({ type: 'histogram', y: [{ column: 'amount', agg: 'none' }] }), orders, ko)[0]).toEqual([
      'amount',
      '',
      '건수',
    ])
  })

  it('drops the tail a multiplication leaves on a bin end', () => {
    const input = inputOf([{ v: 0.1 }, { v: 0.2 }, { v: 0.3 }, { v: 0.35 }, { v: 0.7 }, { v: 0.9 }])
    const rows = rowsOf(spec({ type: 'histogram', y: [{ column: 'v', agg: 'none' }] }), input)

    // 0.2 * 3 is 0.6000000000000001.
    expect(rows).toEqual([
      ['v', '', 'Count'],
      [0, 0.2, 1],
      [0.2, 0.4, 3],
      [0.4, 0.6, 0],
      [0.6, 0.8, 1],
      [0.8, 1, 1],
    ])
  })

  it('makes each bin start where the one before ended', () => {
    const input = inputOf([{ v: 0.1 }, { v: 0.2 }, { v: 0.3 }, { v: 0.35 }, { v: 0.7 }, { v: 0.9 }])
    const rows = rowsOf(spec({ type: 'histogram', y: [{ column: 'v', agg: 'none' }], bins: 3 }), input).slice(1)

    expect(rows).toHaveLength(3)

    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index]?.[0]).toBe(rows[index - 1]?.[1])
    }
  })
})

describe('chartRows — nothing to draw', () => {
  it('is an empty table', () => {
    const empty: ChartData = {
      kind: 'empty',
      notes: { tops: [], downsampledTo: null, sampledTo: null, excluded: 0, negatives: 0, partialIndex: null },
    }

    expect(chartRows(en, empty)).toEqual([])
    expect(chartTsv(en, empty)).toBe('')
    expect(rowsOf(spec({ type: 'bar', x: { column: 'status' } }), inputOf([]))).toEqual([])
  })
})

describe('chartTsv', () => {
  it('separates cells with tabs and rows with line breaks', () => {
    const chart = spec({ type: 'bar', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }], sort: 'y_desc' })

    expect(tsvOf(chart)).toBe('status\tSum of amount\n(no value)\t50\n""\t40\npaid\t40\nopen\t20')
  })

  it('leaves the cell of a missing value empty', () => {
    const chart = spec({
      type: 'line',
      x: { column: 'createdAt', timeUnit: 'day' },
      y: [{ column: 'qty', agg: 'avg' }],
    })

    expect(tsvOf(chart)).toBe(
      'createdAt\tAverage of qty\n2026-12-01\t1.5\n2026-12-02\t3\n2026-12-03\t\n2026-12-04\t4.5',
    )
  })

  it('turns tabs and line breaks inside a name into one space — they would break the cells', () => {
    const input = inputOf([
      { name: 'tab\there', total: 3 },
      { name: 'line\nbreak\r\nagain', total: 4 },
      { name: 'plain', total: 5 },
    ])
    const chart = spec({ type: 'bar', x: { column: 'name' }, y: [{ column: 'total', agg: 'none' }] })
    const text = tsvOf(chart, input)
    const lines = text.split('\n')

    expect(lines).toHaveLength(4)
    expect(lines).toContain('tab here\t3')
    expect(lines).toContain('line break again\t4')

    for (const line of lines) {
      expect(line.split('\t')).toHaveLength(2)
    }
  })

  it('has as many cells in every row as the header', () => {
    const chart = spec({
      type: 'line',
      x: { column: 'createdAt', timeUnit: 'day' },
      y: [{ column: 'amount', agg: 'sum' }],
      series: { column: 'status', topN: 8 },
    })
    const lines = tsvOf(chart).split('\n')

    expect(lines).toHaveLength(5)

    for (const line of lines) {
      expect(line.split('\t')).toHaveLength(5)
    }
  })
})

describe('chartFilename', () => {
  it('stamps the local date and minute', () => {
    expect(chartFilename('png', new Date(2026, 11, 15, 14, 3))).toBe('firexport_chart_20261215_1403.png')
    expect(chartFilename('svg', new Date(2026, 11, 15, 14, 3))).toBe('firexport_chart_20261215_1403.svg')
  })

  it('pads every part to two digits', () => {
    expect(chartFilename('png', new Date(2026, 0, 5, 4, 7, 59))).toBe('firexport_chart_20260105_0407.png')
    expect(chartFilename('png', new Date(2026, 0, 1, 0, 0))).toBe('firexport_chart_20260101_0000.png')
  })

  it('stamps now by default', () => {
    expect(chartFilename('svg')).toMatch(/^firexport_chart_\d{8}_\d{4}\.svg$/)
  })
})

// ---------------------------------------------------------------------------
// Picture
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * What the console's style sheet paints (`.rc-svg` in style.scss). The colors were chosen so that the test can
 * recognize them.
 */
const SHEET = `
  .rc-svg .gr { stroke: rgb(1, 2, 3); stroke-width: 1px; shape-rendering: crispEdges; }
  .rc-svg .tk { fill: rgb(4, 5, 6); font-size: 11px; }
  .rc-svg .big { fill: rgb(7, 8, 9); font-size: 52px; font-weight: 600; font-family: Roboto, sans-serif; }
  .rc-svg .dot { stroke: rgb(10, 11, 12); stroke-width: 2px; opacity: 1; shape-rendering: auto; }
  .rc-svg .cross { stroke: rgb(13, 14, 15); }
  .rc-svg .pick { fill: none; stroke: rgb(16, 17, 18); }
`

/**
 * Something like the chart picture on screen: grid and ticks (classes), marks painted by their own attributes, the
 * clipping of the cut-off bucket, and the crosshair and selected point left by hovering.
 */
const CHART = [
  `<svg xmlns="${SVG_NS}" width="600" height="300" viewBox="0 0 600 300" role="img" aria-label="Sum of amount, by day" style="cursor: crosshair">`,
  '<line class="gr" x1="40" x2="590" y1="250" y2="250"/>',
  '<text class="tk" x="32" y="254" text-anchor="end">0</text>',
  '<defs><clipPath id="clip-rest"><rect x="0" y="0" width="500" height="300"/></clipPath></defs>',
  '<g clip-path="url(#clip-rest)"><rect x="60" y="100" width="40" height="150" fill="#257de0"/></g>',
  '<path d="M60 100L300 60" fill="none" stroke="#f47230" stroke-width="2"/>',
  '<circle class="dot" cx="60" cy="100" r="4" fill="#f47230"/>',
  '<line class="cross" x1="80" x2="80" y1="10" y2="250"/>',
  '<circle class="pick" cx="60" cy="100" r="5"/>',
  '<text class="big" x="300" y="150" text-anchor="middle">150</text>',
  '</svg>',
].join('')

function mountChart(markup: string = CHART): SVGSVGElement {
  const style = document.createElement('style')

  style.textContent = SHEET
  document.head.append(style)

  const frame = document.createElement('div')

  frame.className = 'rc-svg'
  frame.innerHTML = markup
  document.body.append(frame)

  const svg = frame.querySelector('svg')

  if (svg === null) {
    throw new Error('no chart')
  }

  return svg as unknown as SVGSVGElement
}

function pictureOf(patch: Partial<ChartPicture> = {}): ChartPicture {
  return {
    svg: patch.svg ?? mountChart(),
    title: 'Sum of amount, by day',
    basis: '5 results · run at 14:03 · Sum of amount · by day',
    legend: [
      { name: 'paid', color: '#257de0' },
      { name: 'open', color: '#f47230' },
    ],
    theme: 'light',
    ...patch,
  }
}

/** Reads the finished picture back: the outer `<svg>` and its children. */
function parse(text: string): { root: Element; children: Element[] } {
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement

  return { root, children: Array.from(root.children) }
}

afterEach(() => {
  document.head.replaceChildren()
  document.body.replaceChildren()
})

describe('standaloneChart', () => {
  it('writes what the style sheet painted as attributes, and drops the classes', () => {
    const copy = standaloneChart(mountChart())
    const grid = copy.querySelector('line')
    const tick = copy.querySelector('text')

    expect(grid?.getAttribute('stroke')).toBe('rgb(1, 2, 3)')
    expect(grid?.getAttribute('stroke-width')).toBe('1px')
    expect(grid?.getAttribute('shape-rendering')).toBe('crispEdges')
    expect(tick?.getAttribute('fill')).toBe('rgb(4, 5, 6)')
    expect(tick?.getAttribute('font-size')).toBe('11px')
    expect(copy.querySelectorAll('[class]')).toHaveLength(0)
  })

  it('writes the font of a text element only on text elements', () => {
    const copy = standaloneChart(mountChart())
    const big = Array.from(copy.querySelectorAll('text')).at(-1)

    expect(big?.textContent).toBe('150')
    expect(big?.getAttribute('fill')).toBe('rgb(7, 8, 9)')
    expect(big?.getAttribute('font-size')).toBe('52px')
    expect(big?.getAttribute('font-weight')).toBe('600')
    expect(big?.getAttribute('font-family')).toBe('Roboto, sans-serif')
    expect(copy.querySelector('line')?.hasAttribute('font-size')).toBe(false)
  })

  it('does not write the defaults — full opacity, automatic rendering', () => {
    const dot = standaloneChart(mountChart()).querySelector('circle')

    expect(dot?.getAttribute('stroke')).toBe('rgb(10, 11, 12)')
    expect(dot?.getAttribute('stroke-width')).toBe('2px')
    expect(dot?.hasAttribute('opacity')).toBe(false)
    expect(dot?.hasAttribute('shape-rendering')).toBe(false)
    // What its own attributes set stays as it is.
    expect(dot?.getAttribute('fill')).toBe('#f47230')
  })

  it('leaves what the elements painted with their own attributes', () => {
    const copy = standaloneChart(mountChart())
    const path = copy.querySelector('path')

    expect(path?.getAttribute('stroke')).toBe('#f47230')
    expect(path?.getAttribute('stroke-width')).toBe('2')
    expect(path?.getAttribute('fill')).toBe('none')
    expect(copy.querySelector('g rect')?.getAttribute('fill')).toBe('#257de0')
    expect(copy.querySelector('g')?.getAttribute('clip-path')).toBe('url(#clip-rest)')
    expect(copy.querySelector('clipPath')?.getAttribute('id')).toBe('clip-rest')
  })

  it('leaves out what the hover left — the cross line and the picked point', () => {
    const svg = mountChart()
    const copy = standaloneChart(svg)

    expect(svg.querySelectorAll('line')).toHaveLength(2)
    expect(svg.querySelectorAll('circle')).toHaveLength(2)
    expect(copy.querySelectorAll('line')).toHaveLength(1)
    expect(copy.querySelectorAll('circle')).toHaveLength(1)
    expect(new XMLSerializer().serializeToString(copy)).not.toContain('rgb(13, 14, 15)')
    expect(new XMLSerializer().serializeToString(copy)).not.toContain('rgb(16, 17, 18)')
  })

  it('drops what only the screen needs from the root — the role, the label, the inline style', () => {
    const copy = standaloneChart(mountChart())

    expect(copy.hasAttribute('role')).toBe(false)
    expect(copy.hasAttribute('aria-label')).toBe(false)
    expect(copy.hasAttribute('style')).toBe(false)
    expect(copy.getAttribute('width')).toBe('600')
    expect(copy.getAttribute('height')).toBe('300')
    expect(copy.getAttribute('viewBox')).toBe('0 0 600 300')
  })

  it('does not touch the chart on the screen', () => {
    const svg = mountChart()
    const before = svg.outerHTML

    standaloneChart(svg)
    pictureSvg(pictureOf({ svg }))

    expect(svg.outerHTML).toBe(before)
    expect(svg.isConnected).toBe(true)
    expect(svg.querySelectorAll('[class]')).toHaveLength(6)
  })
})

describe('pictureSvg', () => {
  it('stacks the title, the basis line, the legend and the chart', () => {
    const picture = pictureSvg(pictureOf())
    const { root, children } = parse(picture.text)

    // Margin 20 + title 26 + basis line 22 + one legend row 20 + gap 6 = 94, and below that the chart 300 and margin
    // 20.
    expect(picture).toMatchObject({ width: 640, height: 414 })
    expect(root.localName).toBe('svg')
    expect(root.getAttribute('xmlns')).toBe(SVG_NS)
    expect(root.getAttribute('width')).toBe('640')
    expect(root.getAttribute('height')).toBe('414')
    expect(root.getAttribute('viewBox')).toBe('0 0 640 414')
    expect(children.map((child) => child.localName)).toEqual([
      'rect',
      'text',
      'text',
      'rect',
      'text',
      'rect',
      'text',
      'svg',
    ])

    const [background, title, basis, swatch, name, , , chart] = children

    expect(background?.getAttribute('width')).toBe('640')
    expect(background?.getAttribute('height')).toBe('414')
    expect(title?.textContent).toBe('Sum of amount, by day')
    expect(title?.getAttribute('x')).toBe('20')
    expect(title?.getAttribute('y')).toBe('36')
    expect(title?.getAttribute('font-size')).toBe('16')
    expect(title?.getAttribute('font-weight')).toBe('600')
    expect(basis?.textContent).toBe('5 results · run at 14:03 · Sum of amount · by day')
    expect(basis?.getAttribute('y')).toBe('58')
    expect(basis?.getAttribute('font-size')).toBe('12')
    expect(swatch?.getAttribute('x')).toBe('20')
    expect(swatch?.getAttribute('y')).toBe('71')
    expect(swatch?.getAttribute('fill')).toBe('#257de0')
    expect(name?.textContent).toBe('paid')
    expect(name?.getAttribute('x')).toBe('36')
    expect(name?.getAttribute('y')).toBe('80')
    expect(chart?.getAttribute('x')).toBe('20')
    expect(chart?.getAttribute('y')).toBe('94')
    expect(chart?.getAttribute('width')).toBe('600')
    expect(chart?.getAttribute('height')).toBe('300')
  })

  it('paints the background and the text in the colours of the theme', () => {
    for (const theme of ['light', 'dark'] as const) {
      const { children } = parse(pictureSvg(pictureOf({ theme })).text)
      const [background, title, basis, , name] = children

      expect(background?.getAttribute('fill'), theme).toBe(SURFACE[theme].background)
      expect(title?.getAttribute('fill'), theme).toBe(SURFACE[theme].ink)
      expect(basis?.getAttribute('fill'), theme).toBe(SURFACE[theme].inkSoft)
      expect(name?.getAttribute('fill'), theme).toBe(SURFACE[theme].ink)
    }

    expect(SURFACE.dark.background).not.toBe(SURFACE.light.background)
  })

  it('names a font on the root — the chart text without a class inherits it', () => {
    const { root } = parse(pictureSvg(pictureOf()).text)

    expect(root.getAttribute('font-family')).toContain('Roboto')
    expect(root.getAttribute('font-family')).toContain('sans-serif')
  })

  it('leaves out the head lines that are blank', () => {
    const picture = pictureSvg(pictureOf({ title: '  ', basis: '', legend: [] }))
    const { children } = parse(picture.text)

    // Margin 20 + gap 6 = 26.
    expect(children.map((child) => child.localName)).toEqual(['rect', 'svg'])
    expect(children[1]?.getAttribute('y')).toBe('26')
    expect(picture).toMatchObject({ width: 640, height: 346 })
  })

  it('moves the rest up when a line is left out', () => {
    const noTitle = parse(pictureSvg(pictureOf({ title: '' })).text).children
    const noLegend = parse(pictureSvg(pictureOf({ legend: [] })).text).children

    expect(noTitle[1]?.textContent).toBe('5 results · run at 14:03 · Sum of amount · by day')
    expect(noTitle[1]?.getAttribute('y')).toBe('32')
    expect(noTitle.at(-1)?.getAttribute('y')).toBe('68')
    expect(noLegend.map((child) => child.localName)).toEqual(['rect', 'text', 'text', 'svg'])
    expect(noLegend.at(-1)?.getAttribute('y')).toBe('74')
  })

  it('escapes the text', () => {
    const picture = pictureSvg(
      pictureOf({
        title: 'A <b> & "C"',
        basis: 'x < y & y > z',
        legend: [{ name: '<script>alert("1")</script>', detail: '50%', color: '#257de0' }],
      }),
    )
    const { children } = parse(picture.text)

    expect(picture.text).toContain('A &lt;b&gt; &amp; &quot;C&quot;')
    expect(picture.text).toContain('x &lt; y &amp; y &gt; z')
    expect(picture.text).not.toContain('<script')
    expect(picture.text).not.toContain('<b>')
    expect(children[1]?.textContent).toBe('A <b> & "C"')
    expect(children[2]?.textContent).toBe('x < y & y > z')
    expect(children[4]?.textContent).toBe('<script>alert("1")</script> 50%')
  })

  it('cuts a title wider than the picture', () => {
    const long = 'A title that goes on and on, far past the right edge of a chart this narrow '.repeat(3)
    const { children } = parse(pictureSvg(pictureOf({ title: long })).text)
    const title = children[1]?.textContent ?? ''

    expect(title.endsWith('…')).toBe(true)
    expect(long.startsWith(title.slice(0, -1))).toBe(true)
    // The estimated width of 16px text does not exceed the inner width (600).
    expect((textWidth(title) * 16) / 11).toBeLessThanOrEqual(600)
  })

  describe('legend', () => {
    it('puts a swatch of the series colour before each name', () => {
      const { children } = parse(pictureSvg(pictureOf()).text)
      const swatches = children.filter((child) => child.localName === 'rect').slice(1)
      const names = children.filter((child) => child.localName === 'text').slice(2)

      expect(swatches.map((swatch) => swatch.getAttribute('fill'))).toEqual(['#257de0', '#f47230'])
      expect(names.map((name) => name.textContent)).toEqual(['paid', 'open'])

      for (const swatch of swatches) {
        expect(swatch.getAttribute('width')).toBe('10')
        expect(swatch.getAttribute('height')).toBe('10')
      }

      // A name is 16 to the right of its color swatch.
      swatches.forEach((swatch, index) => {
        expect(Number(names[index]?.getAttribute('x'))).toBeCloseTo(Number(swatch.getAttribute('x')) + 16)
      })
      expect(Number(swatches[1]?.getAttribute('x'))).toBeGreaterThan(Number(names[0]?.getAttribute('x')))
    })

    it('puts the detail after the name', () => {
      const { children } = parse(
        pictureSvg(
          pictureOf({
            legend: [
              { name: 'paid', detail: '67%', color: '#257de0' },
              { name: 'open', detail: '33%', color: '#f47230' },
            ],
          }),
        ).text,
      )

      expect(
        children
          .filter((child) => child.localName === 'text')
          .slice(2)
          .map((name) => name.textContent),
      ).toEqual(['paid 67%', 'open 33%'])
    })

    it('fits the name first, then adds the detail — a long name does not push the share out', () => {
      const long = 'a very long category name that does not fit in a legend at all, really'
      const { children } = parse(
        pictureSvg(pictureOf({ legend: [{ name: long, detail: '45%', color: '#f47230' }] })).text,
      )
      const text = children[4]?.textContent ?? ''
      const name = text.slice(0, -' 45%'.length)

      expect(text.endsWith('… 45%')).toBe(true)
      expect(long.startsWith(name.slice(0, -1))).toBe(true)
      // A name does not exceed 240 (estimated width of 12px text).
      expect((textWidth(name) * 12) / 11).toBeLessThanOrEqual(240)
      expect(name.length).toBeGreaterThan(20)
    })

    it('fits a long name without a detail too', () => {
      const long = 'a very long category name that does not fit in a legend at all, really'
      const { children } = parse(pictureSvg(pictureOf({ legend: [{ name: long, color: '#f47230' }] })).text)

      expect(children[4]?.textContent?.endsWith('…')).toBe(true)
      expect((textWidth(children[4]?.textContent ?? '') * 12) / 11).toBeLessThanOrEqual(240)
    })

    it('wraps to a new row when the next name does not fit, and makes the picture taller', () => {
      const legend = Array.from({ length: 12 }, (_, index) => ({
        name: `series number ${index + 1}`,
        color: '#257de0',
      }))
      const picture = pictureSvg(pictureOf({ legend }))
      const { children } = parse(picture.text)
      const swatches = children.filter((child) => child.localName === 'rect').slice(1)
      const rows = [...new Set(swatches.map((swatch) => Number(swatch.getAttribute('y'))))]

      expect(swatches).toHaveLength(12)
      expect(rows.length).toBeGreaterThan(1)
      // Each row is 20 below the last, and the first item of a row starts at the left margin.
      rows.forEach((y, index) => {
        expect(y).toBe(71 + index * 20)
        expect(
          Math.min(
            ...swatches
              .filter((swatch) => Number(swatch.getAttribute('y')) === y)
              .map((s) => Number(s.getAttribute('x'))),
          ),
        ).toBe(20)
      })
      // No name goes past the right margin.
      children
        .filter((child) => child.localName === 'text')
        .slice(2)
        .forEach((name) => {
          expect(Number(name.getAttribute('x')) + (textWidth(name.textContent ?? '') * 12) / 11).toBeLessThanOrEqual(
            620,
          )
        })
      expect(picture.height).toBe(414 + (rows.length - 1) * 20)
      expect(children.at(-1)?.getAttribute('y')).toBe(String(94 + (rows.length - 1) * 20))
    })
  })

  describe('the chart', () => {
    it('is the copy without classes and hover marks', () => {
      const picture = pictureSvg(pictureOf())
      const chart = parse(picture.text).children.at(-1)

      expect(picture.text).not.toContain('class=')
      expect(chart?.querySelectorAll('line')).toHaveLength(1)
      expect(chart?.querySelectorAll('circle')).toHaveLength(1)
      expect(chart?.querySelector('line')?.getAttribute('stroke')).toBe('rgb(1, 2, 3)')
      expect(chart?.querySelector('text')?.getAttribute('fill')).toBe('rgb(4, 5, 6)')
      expect(chart?.getAttribute('viewBox')).toBe('0 0 600 300')
      expect(chart?.hasAttribute('role')).toBe(false)
      expect(chart?.hasAttribute('style')).toBe(false)
    })

    it('is sized by the screen when the chart has no size attributes', () => {
      const svg = mountChart(CHART.replace(' width="600" height="300"', ''))

      Object.defineProperty(svg, 'clientWidth', { value: 480 })
      Object.defineProperty(svg, 'clientHeight', { value: 240 })

      const picture = pictureSvg(pictureOf({ svg, title: '', basis: '', legend: [] }))
      const chart = parse(picture.text).children.at(-1)

      expect(picture).toMatchObject({ width: 520, height: 286 })
      expect(chart?.getAttribute('width')).toBe('480')
      expect(chart?.getAttribute('height')).toBe('240')
    })
  })

  it('refers to nothing outside the picture', () => {
    const { text } = pictureSvg(
      pictureOf({
        legend: [
          { name: 'paid', detail: '67%', color: '#257de0' },
          { name: 'open', detail: '33%', color: '#f47230' },
        ],
      }),
    )

    // There are no addresses apart from the namespace declarations.
    expect(text.replaceAll(`xmlns="${SVG_NS}"`, '')).not.toMatch(/https?:|\/\/|data:|blob:/)
    expect(text).not.toMatch(/<(image|use|script|style|link|foreignObject|iframe)\b/i)
    expect(text).not.toMatch(/\bhref\s*=/i)
    expect(text).not.toMatch(/@import|@font-face/i)
    expect(text).not.toMatch(/\son[a-z]+\s*=/i)
    // `url()` only points to things inside the picture (the clipping of the cut-off bucket).
    expect(text.match(/url\([^)]*\)/g)).toEqual(['url(#clip-rest)'])
    expect(text).toContain('<clipPath id="clip-rest">')
  })

  it('is one svg element from start to end', () => {
    const { text } = pictureSvg(pictureOf())

    expect(text.startsWith(`<svg xmlns="${SVG_NS}" `)).toBe(true)
    expect(text.endsWith('</svg>')).toBe(true)
    expect(text).not.toContain('\n')
    expect(text.match(/<svg\b/g)).toHaveLength(2)
    expect(text.match(/<\/svg>/g)).toHaveLength(2)
  })

  it('fits the legend with the same estimate the axis labels use', () => {
    // The estimate for 11px text scaled up to 12px: 240 is 220 at 11px.
    const long = 'x'.repeat(200)
    const { children } = parse(pictureSvg(pictureOf({ legend: [{ name: long, color: '#257de0' }] })).text)

    expect(children[4]?.textContent).toBe(fitText(long, 220))
  })
})
