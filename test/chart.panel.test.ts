import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import type { ChartInput } from '../entrypoints/app.content/firestore/chart/aggregate'
import { chartTitle } from '../entrypoints/app.content/firestore/chart/describe'
import { panelModel, patchOfChoice } from '../entrypoints/app.content/firestore/chart/panel'
import type { PanelModel, PanelRow, PanelRowKey } from '../entrypoints/app.content/firestore/chart/panel'
import { columnChoices, recommendCharts, resolveSpec } from '../entrypoints/app.content/firestore/chart/recommend'
import {
  AGGS,
  CHART_TYPES,
  LEGEND_POSITIONS,
  MAX_TITLE_LENGTH,
  ORIENTATIONS,
  SORT_ORDERS,
  STACK_MODES,
  TIME_UNITS,
} from '../entrypoints/app.content/firestore/chart/spec'
import type { ChartSpec, ChartType, SpecPatch } from '../entrypoints/app.content/firestore/chart/spec'
import { ID_COLUMN } from '../entrypoints/app.content/firestore/chart/table'
import { MESSAGES } from '../utils/i18n/messages'
import { en } from '../utils/i18n/messages/en'
import { ko } from '../utils/i18n/messages/ko'
import { at, chartInput, documentRows, inputOf } from './helpers/chartRows'

// **This is a regression test.** The rows of the settings panel (2026-12-15, firestore/chart/panel.ts: what can be
// chosen for the chart drawn now, and chosen value → patch of a layer). What it protects:
//  - The rows and their order are those of the chosen design: Chart type · X axis · Time unit · Value · Aggregation ·
//    Split · Sort · Show · Stacking + [Axis] Direction · Log scale · Start at 0 + [Display] Value labels · Legend ·
//    Title · Axis names. **Rows that a type does not have are left out**: a number has no X, and a histogram has the
//    number of bins instead of an aggregation.
//  - Rows whose value is fixed are shown disabled: the sort of a time axis (X order), and the stacking of lines and of
//    charts with a single series (None).
//  - The options come from `columnChoices`: long text and unused columns (arrays) cannot be chosen. If the current
//    value is not among the options (a value set by Gemini), it is added at the end.
//  - "None" for X is an option only in a chart drawn without X (bars with the value columns as categories). With
//    several values, the group appears as one option that is the current value.
//  - What "Show" refers to: the number of slices for a donut, the number of categories for bars with a categorical X
//    (`limit`), and the number of split series for a time X and for scatters (`series.topN`).
//  - Chosen value → patch of a layer (`patchOfChoice`): "Auto" releases the item from the user layer (`clear`), and
//    "None" for the split turns it off (writes null). An unknown value changes nothing (null).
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

/** The option for several values (`MULTI` in panel.ts). */
const MULTI = '\u0000multi'

const day = (date: number, hour = 0) =>
  at(`2026-12-${String(date).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`)

/** Orders: document ID, time, category, identifier, two numbers, long text, an array. */
const orders = chartInput(
  documentRows([
    { createdAt: day(1), status: 'paid', storeId: 's1', amount: 10, qty: 1, body: 'x'.repeat(60), tags: ['a'] },
    { createdAt: day(1, 5), status: 'open', storeId: 's2', amount: 20, qty: 2, body: 'y'.repeat(60), tags: ['b'] },
    { createdAt: day(2), status: 'paid', storeId: 's1', amount: 30, qty: 3, body: 'z'.repeat(60), tags: ['c'] },
    { createdAt: day(4), status: 'open', storeId: 's2', amount: 40, qty: 4, body: 'w'.repeat(60), tags: ['d'] },
  ]),
)

const LINE = spec({ type: 'line', x: { column: 'createdAt' }, y: [{ column: 'amount', agg: 'sum' }] })
const SPLIT_LINE = spec({ ...LINE, series: { column: 'status', topN: 8 } })
const BAR = spec({
  type: 'bar',
  x: { column: 'status' },
  y: [{ column: 'amount', agg: 'sum' }],
  sort: 'y_desc',
  limit: { topN: 20, groupRest: true },
})
const WIDE_BAR = spec({
  type: 'bar',
  y: [
    { column: 'amount', agg: 'sum' },
    { column: 'qty', agg: 'sum' },
  ],
})
const DONUT = spec({ type: 'donut', x: { column: 'status' }, y: [{ column: 'amount', agg: 'sum' }] })
const SCATTER = spec({ type: 'scatter', x: { column: 'qty' }, y: [{ column: 'amount', agg: 'none' }] })
const KPI = spec({ type: 'kpi', y: [{ column: 'amount', agg: 'sum' }] })
const HISTOGRAM = spec({ type: 'histogram', y: [{ column: 'amount', agg: 'none' }] })

function modelOf(chart: ChartSpec, input: ChartInput = orders, messages = en): PanelModel {
  const data = aggregateChart(chart, input)

  return panelModel(messages, chart, data, input, chartTitle(messages, chart, data))
}

const keysOf = (rows: readonly PanelRow[]): PanelRowKey[] => rows.map((row) => row.key)

function rowOf(model: PanelModel, key: PanelRowKey): PanelRow {
  const row = [...model.main, ...model.axis, ...model.display].find((item) => item.key === key)

  if (row === undefined) {
    throw new Error(`no ${key} row`)
  }

  return row
}

function selectOf(model: PanelModel, key: PanelRowKey): Extract<PanelRow, { control: 'select' }> {
  const row = rowOf(model, key)

  if (row.control !== 'select') {
    throw new Error(`${key} is not a select`)
  }

  return row
}

const valuesOf = (model: PanelModel, key: PanelRowKey): string[] =>
  selectOf(model, key).options.map((option) => option.value)

const labelsOf = (model: PanelModel, key: PanelRowKey): string[] =>
  selectOf(model, key).options.map((option) => option.label)

describe('which rows a chart has', () => {
  it('a line over time — everything of the mockup, with the time unit', () => {
    const model = modelOf(SPLIT_LINE)

    expect(keysOf(model.main)).toEqual(['type', 'x', 'timeUnit', 'y', 'agg', 'series', 'sort', 'top', 'stack'])
    expect(keysOf(model.axis)).toEqual(['logScale', 'zeroBase'])
    expect(keysOf(model.display)).toEqual(['showValues', 'legend', 'title', 'axisNames'])
  })

  it('a line over time without a split has no "show" row', () => {
    expect(keysOf(modelOf(LINE).main)).toEqual(['type', 'x', 'timeUnit', 'y', 'agg', 'series', 'sort', 'stack'])
  })

  it('a bar over categories — no time unit, and the direction instead of log and zero', () => {
    const model = modelOf(BAR)

    expect(keysOf(model.main)).toEqual(['type', 'x', 'y', 'agg', 'series', 'sort', 'top', 'stack'])
    expect(keysOf(model.axis)).toEqual(['orientation'])
    expect(keysOf(model.display)).toEqual(['showValues', 'legend', 'title', 'axisNames'])
  })

  it('an area has no axis rows — it always stands on zero', () => {
    const model = modelOf({ ...LINE, type: 'area' })

    expect(keysOf(model.main)).toEqual(['type', 'x', 'timeUnit', 'y', 'agg', 'series', 'sort', 'stack'])
    expect(keysOf(model.axis)).toEqual([])
  })

  it('a bar without X (the value columns are the categories) has no split and no "show" row', () => {
    const model = modelOf(WIDE_BAR)

    expect(keysOf(model.main)).toEqual(['type', 'x', 'y', 'agg', 'sort', 'stack'])
    expect(keysOf(model.axis)).toEqual(['orientation'])
  })

  it('a donut — no sort, no stacking, no axis rows, no axis names', () => {
    const model = modelOf(DONUT)

    expect(keysOf(model.main)).toEqual(['type', 'x', 'y', 'agg', 'series', 'top'])
    expect(keysOf(model.axis)).toEqual([])
    expect(keysOf(model.display)).toEqual(['showValues', 'legend', 'title'])
  })

  it('a scatter — no aggregation, no sort, no stacking, no value labels', () => {
    const model = modelOf(SCATTER)

    expect(keysOf(model.main)).toEqual(['type', 'x', 'y', 'series'])
    expect(keysOf(model.axis)).toEqual(['logScale', 'zeroBase'])
    expect(keysOf(model.display)).toEqual(['legend', 'title', 'axisNames'])
    expect(keysOf(modelOf({ ...SCATTER, series: { column: 'status', topN: 8 } }).main)).toEqual([
      'type',
      'x',
      'y',
      'series',
      'top',
    ])
  })

  it('a number — the value, its aggregation and the title only', () => {
    const model = modelOf(KPI)

    expect(keysOf(model.main)).toEqual(['type', 'y', 'agg'])
    expect(keysOf(model.axis)).toEqual([])
    expect(keysOf(model.display)).toEqual(['title'])
  })

  it('a histogram — the bins instead of the aggregation', () => {
    const model = modelOf(HISTOGRAM)

    expect(keysOf(model.main)).toEqual(['type', 'y', 'bins'])
    expect(keysOf(model.axis)).toEqual([])
    expect(keysOf(model.display)).toEqual(['showValues', 'title', 'axisNames'])
  })

  it('a row count has no aggregation row', () => {
    expect(keysOf(modelOf(spec({ type: 'kpi' })).main)).toEqual(['type', 'y'])
    expect(keysOf(modelOf(spec({ type: 'bar', x: { column: 'status' } })).main)).toEqual([
      'type',
      'x',
      'y',
      'series',
      'sort',
      'stack',
    ])
  })

  it('names the setting each row locks', () => {
    const paths = new Map<PanelRowKey, string>()

    for (const chart of [SPLIT_LINE, BAR, DONUT, SCATTER, KPI, HISTOGRAM]) {
      const model = modelOf(chart)

      for (const row of [...model.main, ...model.axis, ...model.display]) {
        if (row.key !== 'top') {
          paths.set(row.key, row.path)
        }
      }
    }

    expect(Object.fromEntries(paths)).toEqual({
      type: 'type',
      x: 'x.column',
      timeUnit: 'x.timeUnit',
      y: 'y',
      agg: 'y.agg',
      series: 'series.column',
      sort: 'sort',
      stack: 'stack',
      bins: 'bins',
      orientation: 'orientation',
      logScale: 'logScale',
      zeroBase: 'zeroBase',
      showValues: 'showValues',
      legend: 'legend',
      title: 'title',
      axisNames: 'axisNames',
    })
  })

  it('labels every row in every language', () => {
    for (const messages of Object.values(MESSAGES)) {
      for (const chart of [SPLIT_LINE, BAR, DONUT, SCATTER, KPI, HISTOGRAM]) {
        const model = modelOf(chart, orders, messages)

        for (const row of [...model.main, ...model.axis, ...model.display]) {
          expect(row.label.trim(), `${messages.intl} ${chart.type} ${row.key}`).not.toBe('')

          if (row.control === 'select') {
            for (const option of row.options) {
              expect(option.label.trim(), `${messages.intl} ${chart.type} ${row.key} ${option.value}`).not.toBe('')
            }
          }
        }
      }
    }
  })

  it('labels the rows as the mockup does', () => {
    const model = modelOf(SPLIT_LINE)

    expect([...model.main, ...model.axis, ...model.display].map((row) => row.label)).toEqual([
      'Chart type',
      'X axis',
      'Time unit',
      'Value',
      'Aggregation',
      'Split',
      'Sort',
      'Show',
      'Stacking',
      'Log scale',
      'Start at 0',
      'Value labels',
      'Legend',
      'Title',
      'Axis names',
    ])
    expect(rowOf(modelOf(BAR), 'orientation').label).toBe('Direction')
    expect(rowOf(modelOf(HISTOGRAM), 'bins').label).toBe('Bins')
    expect(rowOf(modelOf(SPLIT_LINE, orders, ko), 'series').label).toBe(ko.resultChart.panel.series)
  })
})

describe('chart type', () => {
  it('offers the seven kinds, the current one selected', () => {
    const row = selectOf(modelOf(DONUT), 'type')

    expect(row.value).toBe('donut')
    expect(row.disabled).toBe(false)
    expect(row.options).toEqual([
      { value: 'bar', label: 'Bar' },
      { value: 'line', label: 'Line' },
      { value: 'area', label: 'Area' },
      { value: 'donut', label: 'Donut' },
      { value: 'scatter', label: 'Scatter' },
      { value: 'kpi', label: 'Number' },
      { value: 'histogram', label: 'Histogram' },
    ])
    expect(row.options.map((option) => option.value)).toEqual([...CHART_TYPES])
  })
})

describe('columns', () => {
  it('offers what columnChoices offers — not the long text, not the array', () => {
    const choices = columnChoices(orders)
    const model = modelOf(SPLIT_LINE)

    expect(choices.x).not.toContain('body')
    expect(choices.x).not.toContain('tags')
    expect(valuesOf(model, 'x')).toEqual(choices.x)
    expect(valuesOf(model, 'x')).toEqual([ID_COLUMN, 'amount', 'createdAt', 'qty', 'status', 'storeId'])
    expect(valuesOf(model, 'y')).toEqual(['', ...choices.y])
    expect(valuesOf(model, 'y')).toEqual(['', 'amount', 'qty'])
    expect(valuesOf(model, 'series')).toEqual(['', ...choices.series])
    expect(valuesOf(model, 'series')).toEqual(['', 'status', 'storeId'])
  })

  it('labels a column by its header name', () => {
    const model = modelOf(SPLIT_LINE)

    expect(selectOf(model, 'x').options[0]).toEqual({ value: ID_COLUMN, label: 'Document ID' })
    expect(labelsOf(model, 'y')).toEqual(['Count', 'amount', 'qty'])
    expect(labelsOf(model, 'series')).toEqual(['None', 'status', 'storeId'])
  })

  describe('X', () => {
    it('shows the X column, with no "None" to pick', () => {
      const row = selectOf(modelOf(BAR), 'x')

      expect(row.value).toBe('status')
      expect(row.options.map((option) => option.value)).not.toContain('')
    })

    it('shows "None" as the current value of a bar without X', () => {
      const row = selectOf(modelOf(WIDE_BAR), 'x')

      expect(row.value).toBe('')
      expect(row.options[0]).toEqual({ value: '', label: 'None' })
      expect(row.options.slice(1).map((option) => option.value)).toEqual(columnChoices(orders).x)
    })

    it('shows "None" for a donut with one slice too', () => {
      const row = selectOf(modelOf(spec({ type: 'donut', y: [{ column: 'amount', agg: 'sum' }] })), 'x')

      expect(row.value).toBe('')
      expect(row.options[0]).toEqual({ value: '', label: 'None' })
    })

    it('adds a column that is not offered when it is the current one (Gemini chose it)', () => {
      const row = selectOf(modelOf(spec({ ...BAR, x: { column: 'body' } })), 'x')

      expect(row.value).toBe('body')
      expect(row.options.at(-1)).toEqual({ value: 'body', label: 'body' })
      expect(row.options.slice(0, -1).map((option) => option.value)).toEqual(columnChoices(orders).x)
    })
  })

  describe('value', () => {
    it('shows the first value column', () => {
      expect(selectOf(modelOf(BAR), 'y').value).toBe('amount')
    })

    it('shows the row count as the empty choice, named "Count"', () => {
      const row = selectOf(modelOf(spec({ type: 'bar', x: { column: 'status' } })), 'y')

      expect(row.value).toBe('')
      expect(row.options[0]).toEqual({ value: '', label: 'Count' })
    })

    it('does not offer the row count to a scatter or a histogram — they need a number field', () => {
      expect(valuesOf(modelOf(SCATTER), 'y')).toEqual(['amount', 'qty'])
      expect(valuesOf(modelOf(HISTOGRAM), 'y')).toEqual(['amount', 'qty'])
    })

    // Fixed 2026-12-15: choosing a histogram for a result without number fields left a single option without text in
    // the value box.
    it('is switched off with "None" when a scatter or a histogram has no number field to offer', () => {
      const words = chartInput(documentRows([{ status: 'paid' }, { status: 'open' }, { status: 'paid' }]))

      for (const type of ['histogram', 'scatter'] as const) {
        const row = selectOf(modelOf(spec({ type }), words), 'y')

        expect(row.options).toEqual([{ value: '', label: 'None' }])
        expect(row.value).toBe('')
        expect(row.disabled).toBe(true)
      }

      // Enabled when there is a value to choose.
      expect(selectOf(modelOf(HISTOGRAM), 'y').disabled).toBe(false)
    })

    it('shows several values as one choice that names them all', () => {
      const row = selectOf(modelOf(WIDE_BAR), 'y')

      expect(row.value).toBe(MULTI)
      expect(row.options).toEqual([
        { value: '', label: 'Count' },
        { value: 'amount', label: 'amount' },
        { value: 'qty', label: 'qty' },
        { value: MULTI, label: 'amount, qty' },
      ])
    })

    it('names the row count among several values', () => {
      const chart = spec({
        type: 'kpi',
        y: [
          { column: 'amount', agg: 'sum' },
          { column: null, agg: 'count' },
        ],
      })

      expect(selectOf(modelOf(chart), 'y').options.at(-1)).toEqual({ value: MULTI, label: 'amount, Count' })
    })

    it('has no several-values choice for one value', () => {
      expect(valuesOf(modelOf(BAR), 'y')).not.toContain(MULTI)
    })

    it('adds a counted column that is not a number when it is the current one', () => {
      const chart = spec({ type: 'bar', x: { column: 'storeId' }, y: [{ column: 'status', agg: 'count_distinct' }] })
      const row = selectOf(modelOf(chart), 'y')

      expect(row.value).toBe('status')
      expect(row.options.at(-1)).toEqual({ value: 'status', label: 'status' })
    })
  })

  describe('aggregation', () => {
    it('offers every aggregation, the one of the first value selected', () => {
      const row = selectOf(modelOf(BAR), 'agg')

      expect(row.value).toBe('sum')
      expect(row.options).toEqual([
        { value: 'none', label: 'None' },
        { value: 'sum', label: 'Sum' },
        { value: 'avg', label: 'Average' },
        { value: 'count', label: 'Count' },
        { value: 'count_distinct', label: 'Distinct count' },
        { value: 'min', label: 'Min' },
        { value: 'max', label: 'Max' },
      ])
      expect(row.options.map((option) => option.value)).toEqual([...AGGS])
    })
  })

  describe('split', () => {
    it('shows the split column, or "None"', () => {
      expect(selectOf(modelOf(SPLIT_LINE), 'series').value).toBe('status')
      expect(selectOf(modelOf(LINE), 'series').value).toBe('')
    })

    it('does not offer the X column', () => {
      expect(valuesOf(modelOf(BAR), 'series')).toEqual(['', 'storeId'])
      expect(valuesOf(modelOf({ ...BAR, x: { column: 'storeId' } }), 'series')).toEqual(['', 'status'])
    })
  })
})

describe('time unit', () => {
  it('is there only on a time X', () => {
    expect(keysOf(modelOf(LINE).main)).toContain('timeUnit')
    expect(keysOf(modelOf(BAR).main)).not.toContain('timeUnit')
    expect(keysOf(modelOf(SCATTER).main)).not.toContain('timeUnit')
    expect(keysOf(modelOf({ ...SCATTER, x: { column: 'createdAt' } }).main)).not.toContain('timeUnit')
  })

  it('shows the unit the chart was drawn with — the automatic one too', () => {
    const auto = aggregateChart(LINE, orders)
    const drawn = auto.kind === 'xy' ? auto.x.unit : null

    expect(drawn).not.toBeNull()
    expect(selectOf(modelOf(LINE), 'timeUnit').value).toBe(drawn)
    expect(selectOf(modelOf({ ...LINE, x: { column: 'createdAt', timeUnit: 'month' } }), 'timeUnit').value).toBe(
      'month',
    )
  })

  it('offers "Auto" and the six units', () => {
    const row = selectOf(modelOf(LINE), 'timeUnit')

    expect(row.options).toEqual([
      { value: '', label: 'Auto' },
      { value: 'hour', label: 'Hour' },
      { value: 'day', label: 'Day' },
      { value: 'week', label: 'Week' },
      { value: 'month', label: 'Month' },
      { value: 'quarter', label: 'Quarter' },
      { value: 'year', label: 'Year' },
    ])
    expect(row.options.slice(1).map((option) => option.value)).toEqual([...TIME_UNITS])
  })
})

describe('sort', () => {
  it('offers the X order and the two value orders', () => {
    const row = selectOf(modelOf(BAR), 'sort')

    expect(row.value).toBe('y_desc')
    expect(row.disabled).toBe(false)
    expect(row.options).toEqual([
      { value: 'x_asc', label: 'X order' },
      { value: 'y_asc', label: 'Value ascending' },
      { value: 'y_desc', label: 'Value descending' },
    ])
  })

  it('is fixed to the X order and disabled on a time X — whatever the spec says', () => {
    const row = selectOf(modelOf({ ...LINE, sort: 'y_desc' }), 'sort')

    expect(row.value).toBe('x_asc')
    expect(row.disabled).toBe(true)
  })

  it('offers the reversed X order only when it is the current one', () => {
    const row = selectOf(modelOf({ ...BAR, sort: 'x_desc' }), 'sort')

    expect(row.value).toBe('x_desc')
    expect(row.options.map((option) => option.value)).toEqual(['x_asc', 'x_desc', 'y_asc', 'y_desc'])
    expect(row.options[1]).toEqual({ value: 'x_desc', label: 'X order, reversed' })
    expect(valuesOf(modelOf(BAR), 'sort')).not.toContain('x_desc')
  })

  it('is enabled on a bar without X', () => {
    expect(selectOf(modelOf(WIDE_BAR), 'sort').disabled).toBe(false)
  })
})

describe('"show" — what the top N points at', () => {
  it('the slices of a donut', () => {
    const row = selectOf(modelOf({ ...DONUT, limit: { topN: 4, groupRest: true } }), 'top')

    expect(row.path).toBe('limit')
    expect(row.value).toBe('4')
    expect(row.options).toEqual([
      { value: '3', label: 'Top 3' },
      { value: '4', label: 'Top 4' },
      { value: '5', label: 'Top 5' },
      { value: '6', label: 'Top 6' },
    ])
  })

  it('six slices when the donut has no limit of its own', () => {
    expect(selectOf(modelOf(DONUT), 'top').value).toBe('6')
  })

  it('the categories of a bar over categories', () => {
    const row = selectOf(modelOf(BAR), 'top')

    expect(row.path).toBe('limit')
    expect(row.value).toBe('20')
    expect(row.options.map((option) => option.value)).toEqual(['5', '10', '20'])
  })

  it('the categories still, when that bar is split', () => {
    const row = selectOf(modelOf({ ...BAR, series: { column: 'storeId', topN: 8 } }), 'top')

    expect(row.path).toBe('limit')
    expect(row.value).toBe('20')
  })

  it('the series of a split over time', () => {
    const row = selectOf(modelOf({ ...SPLIT_LINE, series: { column: 'status', topN: 5 } }), 'top')

    expect(row.path).toBe('series.topN')
    expect(row.value).toBe('5')
    expect(row.options).toEqual([
      { value: '3', label: 'Top 3' },
      { value: '5', label: 'Top 5' },
      { value: '8', label: 'Top 8' },
    ])
  })

  it('the series of a split scatter', () => {
    const row = selectOf(modelOf({ ...SCATTER, series: { column: 'status', topN: 8 } }), 'top')

    expect(row.path).toBe('series.topN')
    expect(row.value).toBe('8')
  })

  it('the series of a split over categories that has no limit', () => {
    const chart = spec({
      type: 'line',
      x: { column: 'status' },
      y: [{ column: 'amount', agg: 'sum' }],
      series: { column: 'storeId', topN: 8 },
    })

    expect(selectOf(modelOf(chart), 'top').path).toBe('series.topN')
  })

  it('nothing without a split over time, on a bar without X, on a number or a histogram', () => {
    for (const chart of [LINE, WIDE_BAR, KPI, HISTOGRAM, SCATTER]) {
      expect(keysOf(modelOf(chart).main), chart.type).not.toContain('top')
    }
  })

  it('keeps a count that is not one of the choices, in order', () => {
    expect(valuesOf(modelOf({ ...BAR, limit: { topN: 7, groupRest: true } }), 'top')).toEqual(['5', '7', '10', '20'])
    expect(valuesOf(modelOf({ ...DONUT, limit: { topN: 12, groupRest: true } }), 'top')).toEqual([
      '3',
      '4',
      '5',
      '6',
      '12',
    ])
    expect(valuesOf(modelOf({ ...SPLIT_LINE, series: { column: 'status', topN: 2 } }), 'top')).toEqual([
      '2',
      '3',
      '5',
      '8',
    ])
    expect(labelsOf(modelOf({ ...BAR, limit: { topN: 7, groupRest: true } }), 'top')).toContain('Top 7')
  })
})

describe('stacking', () => {
  it('offers none, stacked and 100%', () => {
    const row = selectOf(modelOf({ ...BAR, series: { column: 'storeId', topN: 8 }, stack: 'stacked' }), 'stack')

    expect(row.value).toBe('stacked')
    expect(row.disabled).toBe(false)
    expect(row.options).toEqual([
      { value: 'none', label: 'None' },
      { value: 'stacked', label: 'Stacked' },
      { value: 'percent', label: '100% stacked' },
    ])
    expect(row.options.map((option) => option.value)).toEqual([...STACK_MODES])
  })

  it('is disabled without a second series to stack', () => {
    expect(selectOf(modelOf(BAR), 'stack').disabled).toBe(true)
    expect(selectOf(modelOf({ ...LINE, type: 'area' }), 'stack').disabled).toBe(true)
    expect(selectOf(modelOf(WIDE_BAR), 'stack').disabled).toBe(true)
  })

  it('is enabled with a split, or with two values', () => {
    expect(selectOf(modelOf({ ...SPLIT_LINE, type: 'area' }), 'stack').disabled).toBe(false)
    expect(selectOf(modelOf({ ...BAR, series: { column: 'storeId', topN: 8 } }), 'stack').disabled).toBe(false)

    const twoValues = spec({
      type: 'area',
      x: { column: 'createdAt' },
      y: [
        { column: 'amount', agg: 'sum' },
        { column: 'qty', agg: 'sum' },
      ],
    })

    expect(selectOf(modelOf(twoValues), 'stack').disabled).toBe(false)
  })

  it('is fixed to none and disabled on a line — whatever the spec says', () => {
    const row = selectOf(modelOf({ ...SPLIT_LINE, stack: 'stacked' }), 'stack')

    expect(row.value).toBe('none')
    expect(row.disabled).toBe(true)
  })
})

describe('bins', () => {
  it('shows "Auto" until a count is set', () => {
    const row = selectOf(modelOf(HISTOGRAM), 'bins')

    expect(row.value).toBe('')
    expect(row.options).toEqual([
      { value: '', label: 'Auto' },
      { value: '5', label: '5' },
      { value: '10', label: '10' },
      { value: '20', label: '20' },
      { value: '30', label: '30' },
      { value: '50', label: '50' },
    ])
  })

  it('shows the count that was set, keeping one that is not a choice in order', () => {
    expect(selectOf(modelOf({ ...HISTOGRAM, bins: 20 }), 'bins').value).toBe('20')
    expect(valuesOf(modelOf({ ...HISTOGRAM, bins: 20 }), 'bins')).toEqual(['', '5', '10', '20', '30', '50'])

    const custom = selectOf(modelOf({ ...HISTOGRAM, bins: 12 }), 'bins')

    expect(custom.value).toBe('12')
    expect(custom.options.map((option) => option.value)).toEqual(['', '5', '10', '12', '20', '30', '50'])
  })
})

describe('axis and display', () => {
  it('offers the two directions of a bar', () => {
    const row = selectOf(modelOf({ ...BAR, orientation: 'horizontal' }), 'orientation')

    expect(row.value).toBe('horizontal')
    expect(row.options).toEqual([
      { value: 'vertical', label: 'Vertical' },
      { value: 'horizontal', label: 'Horizontal' },
    ])
    expect(row.options.map((option) => option.value)).toEqual([...ORIENTATIONS])
  })

  it('shows the switches as they are set', () => {
    const model = modelOf({ ...SPLIT_LINE, logScale: true, zeroBase: false, showValues: true, axisNames: true })

    expect(rowOf(model, 'logScale')).toEqual({
      key: 'logScale',
      path: 'logScale',
      label: 'Log scale',
      control: 'switch',
      value: true,
    })
    expect(rowOf(model, 'zeroBase')).toMatchObject({ control: 'switch', value: false })
    expect(rowOf(model, 'showValues')).toMatchObject({ control: 'switch', value: true })
    expect(rowOf(model, 'axisNames')).toMatchObject({ control: 'switch', value: true })
  })

  it('offers the three places of the legend', () => {
    const row = selectOf(modelOf({ ...SPLIT_LINE, legend: 'right' }), 'legend')

    expect(row.value).toBe('right')
    expect(row.options).toEqual([
      { value: 'top', label: 'Top' },
      { value: 'right', label: 'Right' },
      { value: 'hidden', label: 'Hidden' },
    ])
    expect(row.options.map((option) => option.value)).toEqual([...LEGEND_POSITIONS])
  })

  it('shows the title on the screen — the automatic one when the user wrote none', () => {
    expect(rowOf(modelOf(LINE), 'title')).toEqual({
      key: 'title',
      path: 'title',
      label: 'Title',
      control: 'text',
      value: chartTitle(en, LINE, aggregateChart(LINE, orders)),
      maxLength: MAX_TITLE_LENGTH,
    })
    expect(rowOf(modelOf({ ...LINE, title: 'Revenue' }), 'title')).toMatchObject({ value: 'Revenue', maxLength: 80 })
  })
})

describe('patchOfChoice', () => {
  const pick = (chart: ChartSpec, key: PanelRowKey, value: string | boolean, input: ChartInput = orders) =>
    patchOfChoice(rowOf(modelOf(chart, input), key), value, chart)

  it('chart type', () => {
    expect(pick(BAR, 'type', 'donut')).toEqual({ patch: { type: 'donut' }, clear: [] })
    expect(pick(BAR, 'type', 'pie')).toBeNull()
    expect(pick(BAR, 'type', '')).toBeNull()
  })

  it('X — a column sets it, "None" unlocks it', () => {
    expect(pick(BAR, 'x', 'storeId')).toEqual({ patch: { 'x.column': 'storeId' }, clear: [] })
    expect(pick(WIDE_BAR, 'x', '')).toEqual({ patch: {}, clear: ['x.column'] })
  })

  it('time unit — a unit sets it, "Auto" unlocks it', () => {
    expect(pick(LINE, 'timeUnit', 'month')).toEqual({ patch: { 'x.timeUnit': 'month' }, clear: [] })
    expect(pick(LINE, 'timeUnit', '')).toEqual({ patch: {}, clear: ['x.timeUnit'] })
    expect(pick(LINE, 'timeUnit', 'decade')).toBeNull()
  })

  it('value — a column, or the row count; the several-values choice changes nothing', () => {
    expect(pick(BAR, 'y', 'qty')).toEqual({ patch: { y: ['qty'] }, clear: [] })
    expect(pick(BAR, 'y', '')).toEqual({ patch: { y: [null] }, clear: [] })
    expect(pick(WIDE_BAR, 'y', MULTI)).toBeNull()
    // From several to one: only that one remains.
    expect(pick(WIDE_BAR, 'y', 'qty')).toEqual({ patch: { y: ['qty'] }, clear: [] })
  })

  it('aggregation', () => {
    expect(pick(BAR, 'agg', 'avg')).toEqual({ patch: { 'y.agg': 'avg' }, clear: [] })
    expect(pick(BAR, 'agg', 'none')).toEqual({ patch: { 'y.agg': 'none' }, clear: [] })
    expect(pick(BAR, 'agg', 'median')).toBeNull()
  })

  it('split — a column sets it, "None" turns it off (it does not unlock it)', () => {
    expect(pick(LINE, 'series', 'status')).toEqual({ patch: { 'series.column': 'status' }, clear: [] })
    expect(pick(SPLIT_LINE, 'series', '')).toEqual({ patch: { 'series.column': null }, clear: [] })
  })

  it('sort', () => {
    for (const sort of SORT_ORDERS) {
      expect(pick(BAR, 'sort', sort)).toEqual({ patch: { sort }, clear: [] })
    }

    expect(pick(BAR, 'sort', 'random')).toBeNull()
  })

  it('"show" on categories and slices — the count, keeping whether the rest is grouped', () => {
    expect(pick(BAR, 'top', '10')).toEqual({ patch: { limit: { topN: 10, groupRest: true } }, clear: [] })
    expect(pick({ ...BAR, limit: { topN: 20, groupRest: false } }, 'top', '5')).toEqual({
      patch: { limit: { topN: 5, groupRest: false } },
      clear: [],
    })
    // If the donut had no limit, the rest is grouped.
    expect(pick(DONUT, 'top', '3')).toEqual({ patch: { limit: { topN: 3, groupRest: true } }, clear: [] })
  })

  it('"show" on a split — the number of series', () => {
    expect(pick(SPLIT_LINE, 'top', '3')).toEqual({ patch: { 'series.topN': 3 }, clear: [] })
    expect(pick({ ...SCATTER, series: { column: 'status', topN: 8 } }, 'top', '5')).toEqual({
      patch: { 'series.topN': 5 },
      clear: [],
    })
  })

  it('"show" refuses what is not a count', () => {
    for (const value of ['0', '-1', '2.5', 'abc', '']) {
      expect(pick(BAR, 'top', value), value).toBeNull()
      expect(pick(SPLIT_LINE, 'top', value), value).toBeNull()
    }
  })

  it('stacking', () => {
    const split = { ...BAR, series: { column: 'storeId', topN: 8 } }

    for (const stack of STACK_MODES) {
      expect(pick(split, 'stack', stack)).toEqual({ patch: { stack }, clear: [] })
    }

    expect(pick(split, 'stack', 'overlay')).toBeNull()
  })

  it('bins — a count sets it, "Auto" unlocks it', () => {
    expect(pick(HISTOGRAM, 'bins', '30')).toEqual({ patch: { bins: 30 }, clear: [] })
    expect(pick({ ...HISTOGRAM, bins: 30 }, 'bins', '')).toEqual({ patch: {}, clear: ['bins'] })

    for (const value of ['0', '-5', '2.5', 'many']) {
      expect(pick(HISTOGRAM, 'bins', value), value).toBeNull()
    }
  })

  it('direction and legend', () => {
    expect(pick(BAR, 'orientation', 'horizontal')).toEqual({ patch: { orientation: 'horizontal' }, clear: [] })
    expect(pick(BAR, 'orientation', 'diagonal')).toBeNull()
    expect(pick(BAR, 'legend', 'hidden')).toEqual({ patch: { legend: 'hidden' }, clear: [] })
    expect(pick(BAR, 'legend', 'bottom')).toBeNull()
  })

  it('title — the text as typed, cut to its limit; blank goes back to the automatic one', () => {
    expect(pick(BAR, 'title', 'Revenue by status')).toEqual({ patch: { title: 'Revenue by status' }, clear: [] })
    // A trailing space is kept while typing.
    expect(pick(BAR, 'title', 'Revenue ')).toEqual({ patch: { title: 'Revenue ' }, clear: [] })
    expect(pick(BAR, 'title', 'x'.repeat(200))).toEqual({ patch: { title: 'x'.repeat(MAX_TITLE_LENGTH) }, clear: [] })
    expect(pick({ ...BAR, title: 'Revenue' }, 'title', '')).toEqual({ patch: {}, clear: ['title'] })
    expect(pick({ ...BAR, title: 'Revenue' }, 'title', '   ')).toEqual({ patch: {}, clear: ['title'] })
  })

  it('switches', () => {
    expect(pick(LINE, 'logScale', true)).toEqual({ patch: { logScale: true }, clear: [] })
    expect(pick(LINE, 'zeroBase', false)).toEqual({ patch: { zeroBase: false }, clear: [] })
    expect(pick(LINE, 'showValues', true)).toEqual({ patch: { showValues: true }, clear: [] })
    expect(pick(LINE, 'axisNames', true)).toEqual({ patch: { axisNames: true }, clear: [] })
  })

  it('refuses a value of the wrong kind for the row', () => {
    expect(pick(LINE, 'type', true)).toBeNull()
    expect(pick(LINE, 'legend', false)).toBeNull()
    expect(pick(LINE, 'logScale', 'true')).toBeNull()
    expect(pick(LINE, 'axisNames', '')).toBeNull()
  })

  it('accepts every choice the panel offers — only the several-values choice changes nothing', () => {
    const charts = [
      SPLIT_LINE,
      { ...LINE, type: 'area' as const },
      BAR,
      { ...BAR, sort: 'x_desc' as const, series: { column: 'storeId', topN: 8 } },
      WIDE_BAR,
      DONUT,
      SCATTER,
      { ...SCATTER, series: { column: 'status', topN: 8 } },
      KPI,
      HISTOGRAM,
      { ...HISTOGRAM, bins: 12 },
    ]

    for (const chart of charts) {
      const model = modelOf(chart)

      for (const row of [...model.main, ...model.axis, ...model.display]) {
        if (row.control === 'select') {
          for (const option of row.options) {
            const choice = patchOfChoice(row, option.value, chart)

            if (option.value === MULTI) {
              expect(choice, `${chart.type} ${row.key}`).toBeNull()
            } else {
              expect(choice, `${chart.type} ${row.key} ${option.value}`).not.toBeNull()
            }
          }
        } else if (row.control === 'switch') {
          expect(patchOfChoice(row, !row.value, chart), `${chart.type} ${row.key}`).not.toBeNull()
        } else {
          expect(patchOfChoice(row, 'A title', chart), `${chart.type} ${row.key}`).not.toBeNull()
        }
      }
    }
  })
})

describe('a choice, applied', () => {
  /** The user layer on top of the rules' default chart, the way ChartView draws it. */
  function applied(user: SpecPatch, input: ChartInput = orders): { chart: ChartSpec; model: PanelModel } {
    const rule = recommendCharts(input)[0]?.spec

    if (rule === undefined) {
      throw new Error('no rule chart')
    }

    const chart = resolveSpec(rule, user, input)

    return { chart, model: modelOf(chart, input) }
  }

  /** The user layer after choosing one item, which is what `patchChartUser` in state.ts does. */
  function choose(user: SpecPatch, model: PanelModel, chart: ChartSpec, key: PanelRowKey, value: string): SpecPatch {
    const choice = patchOfChoice(rowOf(model, key), value, chart)

    if (choice === null) {
      throw new Error(`${key} refused ${value}`)
    }

    const next: SpecPatch = { ...user, ...choice.patch }

    for (const path of choice.clear) {
      delete next[path]
    }

    return next
  }

  it('shows what was picked', () => {
    let user: SpecPatch = {}
    let { chart, model } = applied(user)

    expect(chart.type).toBe('line')

    user = choose(user, model, chart, 'type', 'bar')
    ;({ chart, model } = applied(user))
    expect(selectOf(model, 'type').value).toBe('bar')

    user = choose(user, model, chart, 'x', 'status')
    ;({ chart, model } = applied(user))
    expect(selectOf(model, 'x').value).toBe('status')
    expect(keysOf(model.main)).not.toContain('timeUnit')

    user = choose(user, model, chart, 'agg', 'avg')
    ;({ chart, model } = applied(user))
    expect(selectOf(model, 'agg').value).toBe('avg')

    user = choose(user, model, chart, 'top', '5')
    ;({ chart, model } = applied(user))
    expect(selectOf(model, 'top').value).toBe('5')
    expect(chart.limit?.topN).toBe(5)
  })

  it('goes back to the automatic time unit when "Auto" is picked', () => {
    const first = applied({})
    const autoUnit = selectOf(first.model, 'timeUnit').value

    expect(autoUnit).not.toBe('')

    const fixed = choose({}, first.model, first.chart, 'timeUnit', 'year')
    const second = applied(fixed)

    expect(fixed).toEqual({ 'x.timeUnit': 'year' })
    expect(selectOf(second.model, 'timeUnit').value).toBe('year')

    const unlocked = choose(fixed, second.model, second.chart, 'timeUnit', '')
    const third = applied(unlocked)

    expect(unlocked).toEqual({})
    expect(selectOf(third.model, 'timeUnit').value).toBe(autoUnit)
  })

  it('turns the split off with "None" — the rule does not bring it back', () => {
    const input = inputOf([
      { createdAt: day(1), status: 'paid', amount: 10 },
      { createdAt: day(1), status: 'open', amount: 20 },
      { createdAt: day(2), status: 'paid', amount: 30 },
      { createdAt: day(2), status: 'open', amount: 40 },
    ])
    const first = applied({}, input)

    expect(selectOf(first.model, 'series').value).toBe('status')

    const off = choose({}, first.model, first.chart, 'series', '')
    const second = applied(off, input)

    expect(off).toEqual({ 'series.column': null })
    expect(second.chart.series).toBeUndefined()
    expect(selectOf(second.model, 'series').value).toBe('')
  })
})
