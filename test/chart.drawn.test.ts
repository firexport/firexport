import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import { drawChart } from '../entrypoints/app.content/firestore/chart/drawn'
import type { DrawnChart } from '../entrypoints/app.content/firestore/chart/drawn'
import { recommendCharts, resolveSpec } from '../entrypoints/app.content/firestore/chart/recommend'
import type { ChartModel } from '../entrypoints/app.content/firestore/chart/source'
import { CHART_TYPES, FIELD_PATHS, mergeLayers } from '../entrypoints/app.content/firestore/chart/spec'
import type { ChartSpec, FieldPath, SpecPatch } from '../entrypoints/app.content/firestore/chart/spec'
import { at, inputOf } from './helpers/chartRows'

// **This is a regression test.** One run + layers of settings → what to draw (2026-12-15, firestore/chart/drawn.ts,
// shared by the chart area and by the button's precomputation). What it protects:
//  - For each setting, the layers go user > Gemini > rules. With empty layers it is the rules' default chart as is, and
//    a result with nothing to draw (no candidates) is null.
//  - **Drawing from what is remembered with the display settings laid on top equals resolving all layers and
//    aggregating afresh.** Settings and aggregation are remembered only by the value part of the layers, and the
//    display part (direction, log, start at 0, value labels, legend, axis names, title, axis labels) is laid on top.
//  - Changing only the display does not aggregate again (it is the same aggregation object, so typing a title does not
//    recount thousands of rows per character). Settings that change the values drawn (type, X, time unit, value,
//    aggregation, split, number of split series, sort, number shown, number of bins, stacking) do aggregate again.
//    Every setting is one of the two.
//  - Memory is separate per run (table model). When cut values are restored to the originals and a new table model is
//    made, that result is aggregated again.
//  - Memory has a limit. It holds everything needed for clicking back and forth between chart types, and beyond that
//    drops the least recently used.
//  - Display settings apply to that call only (they do not leak into the next one). The layers passed in are not
//    modified.
//
// The time zone is fixed to UTC.
//
// **What this does not prove:** what the rules choose and how they fill in the rest on top of the layers
// (test/chart.recommend.test.ts), whether the aggregated values are right (test/chart.aggregate.test.ts), what is drawn
// (test/chart.render.test.tsx).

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

const day = (date: number) => at(`2026-12-${String(date).padStart(2, '0')}T00:00:00Z`)

function modelOf(fields: readonly { [key: string]: unknown }[]): ChartModel {
  const input = inputOf(fields)

  return { input, candidates: recommendCharts(input), outline: { collection: 'orders', clauses: [] } }
}

/**
 * Six days with two rows each (paid, open). The rules' default chart is a line of the amount by date, split by status.
 * Every call is a new run (a new table model).
 */
function orders(scale = 1): ChartModel {
  return modelOf(
    Array.from({ length: 12 }, (_, index) => ({
      createdAt: day(1 + Math.floor(index / 2)),
      status: index % 2 === 0 ? 'paid' : 'open',
      region: ['KR', 'US', 'JP'][index % 3],
      amount: (10 + index) * scale,
      price: 2.5 + index,
    })),
  )
}

function ruleOf(model: ChartModel): ChartSpec {
  const rule = model.candidates[0]?.spec

  if (rule === undefined) {
    throw new Error('nothing to draw')
  }

  return rule
}

function draw(model: ChartModel, ai: SpecPatch | null, user: SpecPatch): DrawnChart {
  const drawn = drawChart(model, ai, user)

  if (drawn === null) {
    throw new Error('nothing to draw')
  }

  return drawn
}

/** Settings that change only the display, one at a time. */
const DISPLAY: { [path in FieldPath]?: SpecPatch } = {
  orientation: { orientation: 'horizontal' },
  logScale: { logScale: true },
  zeroBase: { zeroBase: false },
  showValues: { showValues: true },
  legend: { legend: 'hidden' },
  axisNames: { axisNames: true },
  title: { title: 'Orders' },
  labels: { labels: { x: 'Day', y: 'Amount' } },
}

/** Settings that change the values drawn, one at a time. */
const VALUES: { [path in FieldPath]?: SpecPatch } = {
  type: { type: 'bar' },
  'x.column': { 'x.column': 'region' },
  'x.timeUnit': { 'x.timeUnit': 'month' },
  y: { y: ['price'] },
  'y.agg': { 'y.agg': 'max' },
  'series.column': { 'series.column': null },
  'series.topN': { 'series.topN': 1 },
  sort: { sort: 'x_desc' },
  limit: { limit: { topN: 2, groupRest: false } },
  bins: { bins: 3 },
  stack: { stack: 'stacked' },
}

const EVERY_DISPLAY: SpecPatch = Object.assign({}, ...Object.values(DISPLAY))

describe('drawChart', () => {
  it('is null when the result has nothing to draw, whatever the layers say', () => {
    const empty = modelOf([])
    const texts = modelOf([{ name: 'a' }, { name: 'b' }])

    expect(texts.candidates).toEqual([])
    expect(drawChart(empty, null, {})).toBeNull()
    expect(drawChart(texts, null, {})).toBeNull()
    expect(drawChart(texts, { type: 'bar', 'x.column': 'name', y: [null] }, { title: 'Names' })).toBeNull()
  })

  it('draws the default chart of the rule when both layers are empty', () => {
    const model = orders()
    const rule = ruleOf(model)
    const drawn = draw(model, null, {})

    expect(rule).toMatchObject({ type: 'line', x: { column: 'createdAt' }, series: { column: 'status' } })
    expect(drawn.rule).toBe(rule)
    expect(drawn.spec).toStrictEqual(rule)
    expect(drawn.data).toEqual(aggregateChart(rule, model.input))
    expect(drawn.data.kind).not.toBe('empty')
    // An empty Gemini layer is the same as none.
    expect(draw(model, {}, {}).data).toBe(drawn.data)
  })

  it('lets the user beat Gemini and Gemini beat the rule, item by item', () => {
    const model = orders()
    const rule = ruleOf(model)
    const ai: SpecPatch = {
      type: 'bar',
      'x.column': 'region',
      'series.column': null,
      legend: 'right',
      title: 'By region',
    }

    expect(rule).toMatchObject({ type: 'line', legend: 'top' })

    // Settings made by Gemini override the rules.
    const suggested = draw(model, ai, {})

    expect(suggested.spec).toMatchObject({ type: 'bar', x: { column: 'region' }, legend: 'right', title: 'By region' })
    expect(suggested.spec.series).toBeUndefined()

    // Only the settings made by the user override Gemini. The rest stay Gemini's.
    const edited = draw(model, ai, { type: 'donut', legend: 'hidden' })

    expect(edited.spec).toMatchObject({ type: 'donut', x: { column: 'region' }, legend: 'hidden', title: 'By region' })
    expect(edited.data.kind).toBe('donut')

    // Without Gemini, the user's settings go on top of the rules.
    expect(draw(model, null, { legend: 'hidden' }).spec).toStrictEqual({ ...rule, legend: 'hidden' })

    // Whatever is laid on top, `rule` is the chart drawn when the layers are empty.
    expect(suggested.rule).toBe(rule)
    expect(edited.rule).toBe(rule)
  })

  it('does not change the layers it is given', () => {
    const model = orders()
    const ai: SpecPatch = { type: 'bar', legend: 'right', labels: { x: 'Day' } }
    const user: SpecPatch = { 'series.column': null, title: 'Orders', y: ['amount'] }

    // Frozen, so that an attempt to change them throws. The layers are the very snapshot objects of state.ts.
    for (const frozen of [ai, ai.labels, user, user.y]) {
      Object.freeze(frozen)
    }

    expect(() => draw(model, ai, user)).not.toThrow()
    expect(() => draw(model, ai, user)).not.toThrow()
    expect(ai).toStrictEqual({ type: 'bar', legend: 'right', labels: { x: 'Day' } })
    expect(user).toStrictEqual({ 'series.column': null, title: 'Orders', y: ['amount'] })
  })
})

describe('the remembered chart with display items laid over it', () => {
  const CASES: [string, SpecPatch | null, SpecPatch][] = [
    ['no layer', null, {}],
    ['every display item over the rule', null, EVERY_DISPLAY],
    ['a time unit under every display item', { 'x.timeUnit': 'month' }, EVERY_DISPLAY],
    [
      'bars by region laid on their side',
      { type: 'bar', 'x.column': 'region', 'series.column': null, title: 'By region' },
      { orientation: 'horizontal', showValues: true, sort: 'x_asc', limit: { topN: 2, groupRest: true } },
    ],
    [
      'stacked bars in percent',
      { type: 'bar', stack: 'percent' },
      { legend: 'right', axisNames: true, labels: { y: 'Share' } },
    ],
    [
      'a donut',
      { type: 'donut', 'x.column': 'region', 'series.column': null },
      { legend: 'right', showValues: true, title: 'Share' },
    ],
    ['a scatter on a log scale', { type: 'scatter', 'x.column': 'price', y: ['amount'] }, { logScale: true }],
    ['a histogram', null, { type: 'histogram', y: ['price'], bins: 4, zeroBase: false, axisNames: true }],
    [
      'numbers',
      { type: 'kpi', y: ['amount', 'price', null], 'y.agg': ['sum', 'avg', 'count'] },
      { title: 'Totals', showValues: true },
    ],
    [
      'a stacked area that does not start at zero',
      { type: 'area', stack: 'stacked' },
      { logScale: true, zeroBase: false, orientation: 'horizontal' },
    ],
  ]

  it.each(CASES)('is the chart of the merged layers resolved and aggregated at once — %s', (_name, ai, user) => {
    const model = orders()
    const spec = resolveSpec(ruleOf(model), mergeLayers(ai, user), model.input)
    const data = aggregateChart(spec, model.input)

    expect(data.kind).not.toBe('empty')

    // Both the first time (not in memory) and the next (taken from memory).
    for (const drawn of [draw(model, ai, user), draw(model, ai, user)]) {
      expect(drawn.spec).toEqual(spec)
      expect(drawn.data).toEqual(data)
    }
  })

  it.each(CASES)('is the same after the chart was first drawn without its display items — %s', (_name, ai, user) => {
    const model = orders()
    const merged = mergeLayers(ai, user)
    const bare: SpecPatch = { ...merged }

    for (const path of Object.keys(DISPLAY) as FieldPath[]) {
      delete bare[path]
    }

    const first = draw(model, null, bare)
    const drawn = draw(model, ai, user)
    const spec = resolveSpec(ruleOf(model), merged, model.input)

    expect(drawn.data).toBe(first.data)
    expect(drawn.spec).toEqual(spec)
    expect(drawn.data).toEqual(aggregateChart(spec, model.input))
  })
})

describe('what is aggregated again', () => {
  it('splits every setting into a value item or a display item', () => {
    expect([...Object.keys(VALUES), ...Object.keys(DISPLAY)].sort()).toEqual([...FIELD_PATHS].sort())
  })

  it.each(Object.entries(DISPLAY))('reuses the aggregated data when only %s changes', (_path, patch) => {
    const model = orders()
    const base = draw(model, null, { type: 'bar' })
    const next = draw(model, null, { type: 'bar', ...patch })

    expect(next.data).toBe(base.data)
    expect(next.spec).toMatchObject(patch)
    expect(next.spec).toEqual({ ...base.spec, ...patch })
    // The same goes for display settings in the Gemini layer.
    expect(draw(model, patch, { type: 'bar' }).data).toBe(base.data)
  })

  it.each(Object.entries(VALUES))('aggregates again when %s changes', (_path, patch) => {
    const model = orders()
    const base = draw(model, null, {})
    const next = draw(model, null, patch)

    expect(next.data).not.toBe(base.data)
    expect(next.data).toEqual(aggregateChart(next.spec, model.input))
    // Drawing again with the same value settings then comes from memory.
    expect(draw(model, null, patch).data).toBe(next.data)
    expect(draw(model, null, {}).data).toBe(base.data)
  })

  it('reuses the data for the same value items whichever layer set them', () => {
    const model = orders()
    const byUser = draw(model, null, { type: 'bar', legend: 'right' })
    const byGemini = draw(model, { type: 'bar' }, { title: 'Orders' })
    // The user locked in the same value as Gemini.
    const byBoth = draw(model, { type: 'bar', title: 'Suggested' }, { type: 'bar' })

    expect(byGemini.data).toBe(byUser.data)
    expect(byBoth.data).toBe(byUser.data)
    expect(byUser.spec.legend).toBe('right')
    expect(byGemini.spec).toMatchObject({ legend: 'top', title: 'Orders' })
    expect(byBoth.spec.title).toBe('Suggested')
  })

  it('lays display items over that draw only', () => {
    const model = orders()
    const rule = ruleOf(model)
    const styled = draw(model, null, EVERY_DISPLAY)
    const plain = draw(model, null, {})

    expect(styled.spec).toMatchObject(EVERY_DISPLAY)
    expect(plain.data).toBe(styled.data)
    expect(plain.spec).toStrictEqual(rule)
    expect(Object.hasOwn(plain.spec, 'title')).toBe(false)
    expect(Object.hasOwn(plain.spec, 'labels')).toBe(false)
    // The rules' default chart is unchanged too.
    expect(rule).toMatchObject({ orientation: 'vertical', logScale: false, zeroBase: true, legend: 'top' })
  })
})

describe('what is remembered', () => {
  it('is kept per run — a table model built again is aggregated again, from its own rows', () => {
    const before = orders()
    // The same query ran again, or cut values were restored to the originals and a new table model was made.
    const same = orders()
    const changed = orders(3)
    const patch: SpecPatch = { type: 'bar', 'x.column': 'region', 'series.column': null }
    const drawn = draw(before, null, patch)

    expect(draw(before, null, patch).data).toBe(drawn.data)
    expect(draw(same, null, patch).data).not.toBe(drawn.data)
    expect(draw(same, null, patch).data).toEqual(drawn.data)

    const redrawn = draw(changed, null, patch)

    expect(redrawn.data).toEqual(aggregateChart(redrawn.spec, changed.input))
    expect(redrawn.data).not.toEqual(drawn.data)
    // The memory of the earlier run is unchanged.
    expect(draw(before, null, patch).data).toBe(drawn.data)
  })

  it('holds the default chart and every chart type at once', () => {
    const model = orders()
    const layers: SpecPatch[] = [{}, ...CHART_TYPES.map((type) => ({ type }))]
    const first = layers.map((user) => draw(model, null, user).data)

    // Click back and forth between chart types: none of them aggregates again.
    for (const order of [layers, [...layers].reverse(), layers]) {
      for (const user of order) {
        expect(draw(model, null, user).data).toBe(first[layers.indexOf(user)])
      }
    }
  })

  it('forgets the settings it has not used for the longest, never the ones just used', () => {
    const model = orders()
    const old = draw(model, null, { 'series.topN': 1 }).data
    const kept = draw(model, null, { 'series.topN': 2 }).data

    // While drawing lots of other settings, keep using only the second one in between.
    for (let topN = 3; topN <= 20; topN += 1) {
      draw(model, null, { 'series.topN': topN })

      expect(draw(model, null, { 'series.topN': 2 }).data).toBe(kept)
    }

    const again = draw(model, null, { 'series.topN': 1 }).data

    expect(again).not.toBe(old)
    expect(again).toEqual(old)
  })
})
