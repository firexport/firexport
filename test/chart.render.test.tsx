/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import type {
  ChartInput,
  DonutData,
  HistogramData,
  KpiData,
  ScatterData,
  XYData,
} from '../entrypoints/app.content/firestore/chart/aggregate'
import { seriesColor } from '../entrypoints/app.content/firestore/chart/palette'
import { DonutChart } from '../entrypoints/app.content/firestore/chart/render/DonutChart'
import { HistogramChart } from '../entrypoints/app.content/firestore/chart/render/HistogramChart'
import { KpiChart } from '../entrypoints/app.content/firestore/chart/render/KpiChart'
import { Legend } from '../entrypoints/app.content/firestore/chart/render/Legend'
import type { LegendItem } from '../entrypoints/app.content/firestore/chart/render/Legend'
import { Plot } from '../entrypoints/app.content/firestore/chart/render/Plot'
import { ScatterChart } from '../entrypoints/app.content/firestore/chart/render/ScatterChart'
import { XYChart } from '../entrypoints/app.content/firestore/chart/render/XYChart'
import type { ChartSpec } from '../entrypoints/app.content/firestore/chart/spec'
import { getMessages } from '../utils/i18n/current'
import { chartSpec, click, mountChart, moveMouse, stubClientWidth, unmountCharts } from './helpers/chartDom'
import { at, inputOf, wire } from './helpers/chartRows'

// **This is a regression test.** The pictures of the result charts (2026-12-15, firestore/chart/render/: XYChart,
// Legend, Plot, DonutChart, KpiChart, HistogramChart, ScatterChart). Real values from the aggregation (aggregate.ts)
// are drawn in happy-dom, and the coordinates and text of the SVG are read. What it protects:
//  - On a time axis, "(no value)" is not connected to the line or area (stacked ones too) but drawn as a separate dot.
//    On a category axis it is connected as before (fixed 2026-12-15: the line shot up from the last day to "(no
//    value)", which read as if the value had jumped after that day).
//  - The gap between categories of grouped bars: a fifth of the band when it is 20px or more, 4px for 8–20px, and 0
//    below that, so with 6 categories × 5 series a group does not touch the next one (same day).
//  - Lines are not stacked. Stacking and 100% stacking of bars and areas, horizontal bars, value labels (per bar when
//    grouped, the total when stacked, and only where they fit), log scale (lines only) and "Start at 0" (only lines can
//    turn it off).
//  - Hidden series are not drawn, and the remaining series keep their colors. The end bucket cut off by limit is faded.
//    Hovering shows the crosshair and the values of the bucket.
//  - Legend: a click calls `onToggle(key)`; a hidden item has `off` and `aria-pressed=false`; a long name is shortened
//    to 28 characters with the percentage (`detail`) kept after it, and `title` has the full text.
//  - Layout (Plot): nothing is drawn before the width is measured, the three legend positions (top, right, hidden), and
//    the picture for each type.
//  - Donut (a single slice without a field is named after its value, 2px between slices), number (formatted number and
//    name), histogram (a bar per bin, tick labels at the boundaries), scatter (a point per document, up to 5,000, and
//    the nearest point on hover).
//
// **What this does not prove:** appearance (style.scss: colors, fonts, the strikethrough of a hidden legend item), real
// layout (happy-dom does not measure widths, so the test supplies them), the position of the tooltip, the exported
// picture (exportChart.ts). Coordinates are rounded to one decimal, so up to 0.3px is tolerated. The time zone is fixed
// to UTC.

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

afterEach(async () => {
  await unmountCharts()
})

const t = getMessages()
const WIDTH = 700
const HEIGHT = 300
/** Coordinates are rounded to one decimal. This is that error. */
const SLACK = 0.3

/** The timestamp of `2026-12-DD 09:00Z`. */
const day = (date: number) => at(`2026-12-${String(date).padStart(2, '0')}T09:00:00Z`)
/** `offset` days after 2026-01-01, for results with many buckets. */
const dayFrom = (offset: number) => at(new Date(Date.UTC(2026, 0, 1 + offset, 9)).toISOString())
const sumOf = (column: string) => [{ column, agg: 'sum' as const }]

function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`missing ${what}`)
  }

  return value
}

function near(actual: number, expected: number, slack = SLACK): void {
  expect(actual).toBeGreaterThanOrEqual(expected - slack)
  expect(actual).toBeLessThanOrEqual(expected + slack)
}

function nearAll(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length)
  expected.forEach((value, index) => {
    near(actual[index] as number, value)
  })
}

const num = (element: Element | null | undefined, name: string): number =>
  Number(must(element, `element with ${name}`).getAttribute(name))
const texts = (elements: Iterable<Element>): string[] => [...elements].map((element) => element.textContent ?? '')

async function drawXY(spec: ChartSpec, input: ChartInput, hidden: readonly string[] = []) {
  const data = aggregateChart(spec, input) as XYData

  expect(data.kind).toBe('xy')

  const mounted = await mountChart(
    <XYChart data={data} spec={spec} width={WIDTH} height={HEIGHT} theme="light" hidden={hidden} label="chart" t={t} />,
  )

  return { data, svg: must(mounted.container.querySelector('svg'), 'svg'), container: mounted.container }
}

// ---------------------------------------------------------------------------
// Reading the SVG
// ---------------------------------------------------------------------------

type ValueTick = { label: string; at: number; isAxis: boolean }

/**
 * Ticks of the value axis: the label and the position of its line (height in a vertical chart, horizontal position for
 * horizontal bars). Starting from the bottom (left) end of the axis.
 */
function valueTicks(svg: Element): ValueTick[] {
  return [...svg.querySelectorAll('line.ax, line.gr')].map((line) => ({
    label: line.parentElement?.querySelector('text')?.textContent ?? '',
    at: line.getAttribute('y1') === line.getAttribute('y2') ? num(line, 'y1') : num(line, 'x1'),
    isAxis: line.getAttribute('class') === 'ax',
  }))
}

const tickLabels = (svg: Element): string[] => valueTicks(svg).map((tick) => tick.label)

/** Value → position on the value axis (linear), interpolated between the bottom and top ticks. */
function scaleOf(svg: Element): (value: number) => number {
  const ticks = valueTicks(svg).map((tick) => ({ value: Number.parseFloat(tick.label.replace(/,/g, '')), at: tick.at }))
  const low = must(ticks[0], 'lowest tick')
  const high = must(ticks[ticks.length - 1], 'highest tick')

  return (value) => low.at + ((value - low.value) / (high.value - low.value)) * (high.at - low.at)
}

/**
 * The category bands of a vertical chart. The plot area is the span covered by the horizontal lines of the value axis.
 */
function bandsOf(svg: Element, count: number) {
  const line = svg.querySelector('line.ax, line.gr')
  const left = num(line, 'x1')
  const right = num(line, 'x2')
  const band = (right - left) / count

  return { left, right, band, center: (index: number) => left + (index + 0.5) * band }
}

type Point = { x: number; y: number }

/** The points on the path (`d`) of a line or area: the coordinates of `M` and `L`. */
function pointsOf(path: Element | null | undefined): Point[] {
  const d = must(path, 'path').getAttribute('d') ?? ''

  return [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }))
}

type Bar = { left: number; right: number; top: number; bottom: number }

const N = '(-?[\\d.]+)'
/** The path of one upright bar (`barPath` in render/axis.ts). Only the two corners at the value end are rounded. */
const UP_BAR = new RegExp(`M${N},${N}V${N}Q${N},${N} ${N},${N}H${N}Q${N},${N} ${N},${N}V${N}Z`, 'g')
/** The path of one bar pointing right. */
const RIGHT_BAR = new RegExp(`M${N},${N}H${N}Q${N},${N} ${N},${N}V${N}Q${N},${N} ${N},${N}H${N}Z`, 'g')

function barsOf(path: Element): Bar[] {
  return [...(path.getAttribute('d') ?? '').matchAll(UP_BAR)].map((match) => ({
    left: Number(match[1]),
    bottom: Number(match[2]),
    top: Number(match[5]),
    right: Number(match[9]),
  }))
}

function rightBarsOf(path: Element): Bar[] {
  return [...(path.getAttribute('d') ?? '').matchAll(RIGHT_BAR)].map((match) => ({
    left: Number(match[1]),
    top: Number(match[2]),
    right: Number(match[4]),
    bottom: Number(match[10]),
  }))
}

/** The bar paths (one per series), in drawing order. */
const barPaths = (svg: Element): Element[] => [...svg.querySelectorAll('path')]
/** The paths of the lines (the top line of an area), one per series. */
const strokes = (svg: Element): Element[] => [...svg.querySelectorAll('path[fill="none"]')]
const fills = (elements: Iterable<Element>): (string | null)[] =>
  [...elements].map((element) => element.getAttribute('fill'))

type Group = { left: number; right: number; bars: Bar[] }

/** For each category of grouped bars: its bars, and the left and right ends of the group. */
function groupsOf(svg: Element, count: number): Group[] {
  const { band, center } = bandsOf(svg, count)
  const bars = barPaths(svg).flatMap(barsOf)

  return Array.from({ length: count }, (_, index) => {
    const own = bars
      .filter((bar) => Math.abs((bar.left + bar.right) / 2 - center(index)) < band / 2)
      .sort((a, b) => a.left - b.left)

    return {
      left: Math.min(...own.map((bar) => bar.left)),
      right: Math.max(...own.map((bar) => bar.right)),
      bars: own,
    }
  })
}

type Label = { text: string; x: number; y: number; anchor: string | null }

/**
 * The value labels written in the picture: all text except the axis tick labels (values on the left, categories at the
 * bottom).
 */
function valueLabels(svg: Element): Label[] {
  const { left } = bandsOf(svg, 1)

  return [...svg.querySelectorAll('text.tk')]
    .map((text) => ({
      text: text.textContent ?? '',
      x: num(text, 'x'),
      y: num(text, 'y'),
      anchor: text.getAttribute('text-anchor'),
    }))
    .filter((label) => label.x > left && label.y < HEIGHT - 24)
}

// ---------------------------------------------------------------------------
// Bars, lines and areas
// ---------------------------------------------------------------------------

describe('XYChart on a time axis — the no-value category', () => {
  const rows = [
    { createdAt: day(1), amount: 10 },
    { createdAt: day(2), amount: 20 },
    { createdAt: day(3), amount: 30 },
    { createdAt: day(4), amount: 20 },
    { createdAt: day(5), amount: 40 },
    // Two documents without a time. The sum of the "(no value)" category is 80.
    { amount: 50 },
    { amount: 30 },
  ]
  const line = chartSpec({ type: 'line', x: { column: 'createdAt', timeUnit: 'day' }, y: sumOf('amount') })

  it('ends the line at the last time bucket and draws the no-value category as a dot of its own', async () => {
    const { data, svg } = await drawXY(line, inputOf(rows))
    const { center } = bandsOf(svg, 6)
    const y = scaleOf(svg)

    expect(data.x.isTime).toBe(true)
    expect(data.categories.map((category) => category.label.kind)).toEqual([
      'time',
      'time',
      'time',
      'time',
      'time',
      'empty',
    ])
    expect(data.series[0]?.values).toEqual([10, 20, 30, 20, 40, 80])

    const stroke = pointsOf(strokes(svg)[0])

    // The line connects the five days and ends there.
    nearAll(
      stroke.map((point) => point.x),
      [0, 1, 2, 3, 4].map(center),
    )
    near(must(stroke[4]).y, y(40))

    const lone = [...svg.querySelectorAll('circle.dot')].filter((dot) => Math.abs(num(dot, 'cx') - center(5)) <= SLACK)

    expect(lone).toHaveLength(1)
    near(num(lone[0], 'cy'), y(80))
  })

  it('keeps that dot when the buckets are too many to mark every point', async () => {
    const many = [
      ...Array.from({ length: 40 }, (_, index) => ({ createdAt: dayFrom(index), amount: 10 + (index % 7) })),
      { amount: 25 },
    ]
    const { data, svg } = await drawXY(line, inputOf(many))
    const { center } = bandsOf(svg, 41)

    expect(data.categories).toHaveLength(41)

    const stroke = pointsOf(strokes(svg)[0])
    const dots = [...svg.querySelectorAll('circle.dot')]

    expect(stroke).toHaveLength(40)
    near(Math.max(...stroke.map((point) => point.x)), center(39))
    // With more than thirty-one points, no dots are drawn on the line. Only the separate "(no value)" remains.
    expect(dots).toHaveLength(1)
    near(num(dots[0], 'cx'), center(40))
  })

  it('does not reach it with a plain area either', async () => {
    const { svg } = await drawXY({ ...line, type: 'area' }, inputOf(rows))
    const { center } = bandsOf(svg, 6)
    const fill = pointsOf(svg.querySelector('path[fill-opacity]'))
    const stroke = pointsOf(strokes(svg)[0])

    expect(fill.length).toBeGreaterThan(0)
    near(Math.max(...fill.map((point) => point.x)), center(4))
    near(Math.max(...stroke.map((point) => point.x)), center(4))
    expect([...svg.querySelectorAll('circle.dot')].some((dot) => Math.abs(num(dot, 'cx') - center(5)) <= SLACK)).toBe(
      true,
    )
  })

  it('ends a stacked area there too, with a dot only for the series that has a value', async () => {
    const split = [
      ...[1, 2, 3, 4].flatMap((date) => [
        { createdAt: day(date), plan: 'pro', amount: 20 },
        { createdAt: day(date), plan: 'free', amount: 10 },
      ]),
      { plan: 'pro', amount: 30 },
    ]
    const { data, svg } = await drawXY(
      chartSpec({
        type: 'area',
        x: { column: 'createdAt', timeUnit: 'day' },
        y: sumOf('amount'),
        series: { column: 'plan', topN: 8 },
        stack: 'stacked',
      }),
      inputOf(split),
    )
    const { center } = bandsOf(svg, 5)
    const y = scaleOf(svg)

    expect(data.stack).toBe('stacked')
    expect(data.series.map((series) => series.key)).toEqual(['pro', 'free'])
    expect(data.categories[4]?.label.kind).toBe('empty')

    const areas = [...svg.querySelectorAll('path[fill-opacity]')]
    const edges = strokes(svg)

    expect(areas).toHaveLength(2)
    expect(edges).toHaveLength(2)

    for (const area of areas) {
      near(Math.max(...pointsOf(area).map((point) => point.x)), center(3))
    }

    for (const edge of edges) {
      nearAll(
        pointsOf(edge).map((point) => point.x),
        [0, 1, 2, 3].map(center),
      )
    }

    // free is stacked on top of pro.
    near(must(pointsOf(edges[0])[0]).y, y(20))
    near(must(pointsOf(edges[1])[0]).y, y(30))

    const dots = [...svg.querySelectorAll('circle.dot')]

    expect(dots).toHaveLength(1)
    near(num(dots[0], 'cx'), center(4))
    near(num(dots[0], 'cy'), y(30))
    expect(dots[0]?.getAttribute('fill')).toBe(seriesColor('light', 0))
  })

  it('joins the no-value category on a category axis as before', async () => {
    const byStatus = [
      { status: 'open', amount: 10 },
      { status: 'paid', amount: 30 },
      { status: 'void', amount: 20 },
      { amount: 40 },
    ]
    const { data, svg } = await drawXY(
      chartSpec({ type: 'line', x: { column: 'status' }, y: sumOf('amount') }),
      inputOf(byStatus),
    )
    const { center } = bandsOf(svg, 4)
    const y = scaleOf(svg)

    expect(data.x.isTime).toBe(false)
    expect(data.categories.map((category) => category.label.kind)).toEqual(['text', 'text', 'text', 'empty'])

    const stroke = pointsOf(strokes(svg)[0])

    nearAll(
      stroke.map((point) => point.x),
      [0, 1, 2, 3].map(center),
    )
    near(must(stroke[3]).y, y(40))
  })
})

describe('XYChart grouped bars — the air between groups', () => {
  const split = { y: sumOf('amount'), series: { column: 'plan', topN: 8 } }

  it('keeps six groups of five bars from touching: a fifth of the band stays empty', async () => {
    const regions = ['Busan', 'Daegu', 'Incheon', 'Jeju', 'Seoul', 'Ulsan']
    const plans = ['basic', 'free', 'max', 'pro', 'team']
    const rows = regions.flatMap((region, r) => plans.map((plan, p) => ({ region, plan, amount: 10 + r * 3 + p * 5 })))
    const { data, svg } = await drawXY(chartSpec({ type: 'bar', x: { column: 'region' }, ...split }), inputOf(rows))
    const { band } = bandsOf(svg, 6)
    const groups = groupsOf(svg, 6)

    expect(data.categories).toHaveLength(6)
    expect(data.series).toHaveLength(5)
    expect(data.stack).toBe('none')
    expect(band).toBeGreaterThanOrEqual(20)

    for (const group of groups) {
      expect(group.bars).toHaveLength(5)
      expect(group.right - group.left).toBeLessThanOrEqual(band * 0.8 + SLACK)

      // Bars within a group are 2px apart.
      for (let index = 1; index < group.bars.length; index += 1) {
        near(must(group.bars[index]).left - must(group.bars[index - 1]).right, 2, 2 * SLACK)
      }
    }

    for (let index = 1; index < groups.length; index += 1) {
      const air = must(groups[index]).left - must(groups[index - 1]).right

      // The gap between groups can be told from the gap within a group: it is at least a fifth of the band.
      expect(air).toBeGreaterThanOrEqual(band * 0.2 - SLACK)
    }
  })

  it.each([
    // The gap measured between groups is the gap of the rule plus the 2px left between bars when a bar's slot is 6px or
    // more.
    { days: 6, rule: 'a fifth of the band', from: 20, to: Number.POSITIVE_INFINITY, air: 0.2, fixed: 0, seam: 2 },
    { days: 40, rule: '4px', from: 8, to: 20, air: 0, fixed: 4, seam: 0 },
    { days: 100, rule: 'nothing', from: 0, to: 8, air: 0, fixed: 0, seam: 0 },
  ])('leaves $rule between groups over $days time buckets', async ({ days, from, to, air, fixed, seam }) => {
    const plans = ['basic', 'free', 'max', 'pro', 'team']
    const rows = Array.from({ length: days }).flatMap((_, index) =>
      plans.map((plan, p) => ({ createdAt: dayFrom(index), plan, amount: 10 + p * 5 + (index % 4) })),
    )
    const { svg } = await drawXY(
      chartSpec({ type: 'bar', x: { column: 'createdAt', timeUnit: 'day' }, ...split }),
      inputOf(rows),
    )
    const { band } = bandsOf(svg, days)
    const groups = groupsOf(svg, days)

    expect(band).toBeGreaterThanOrEqual(from)
    expect(band).toBeLessThan(to)
    expect(groups).toHaveLength(days)

    for (const group of groups) {
      expect(group.bars).toHaveLength(5)
      near(band - (group.right - group.left), band * air + fixed + seam, 2 * SLACK)
    }
  })
})

describe('XYChart stacking', () => {
  const rows = [
    { region: 'KR', plan: 'pro', amount: 30 },
    { region: 'KR', plan: 'free', amount: 10 },
    { region: 'US', plan: 'pro', amount: 40 },
    { region: 'US', plan: 'free', amount: 20 },
  ]
  const split = { x: { column: 'region' }, y: sumOf('amount'), series: { column: 'plan', topN: 8 } }

  it('never stacks lines, even when the spec asks for it', async () => {
    const { data, svg } = await drawXY(chartSpec({ type: 'line', ...split, stack: 'stacked' }), inputOf(rows))
    const y = scaleOf(svg)
    const [pro, free] = strokes(svg).map(pointsOf)

    expect(data.stack).toBe('none')
    expect(data.series.map((series) => series.key)).toEqual(['pro', 'free'])
    // Each series is at the height of its own value. free does not sit on top of pro.
    nearAll(
      must(pro).map((point) => point.y),
      [y(30), y(40)],
    )
    nearAll(
      must(free).map((point) => point.y),
      [y(10), y(20)],
    )
    expect(svg.querySelectorAll('path[fill-opacity]')).toHaveLength(0)
  })

  it('stacks bars on one another with a 2px seam', async () => {
    const { data, svg } = await drawXY(chartSpec({ type: 'bar', ...split, stack: 'stacked' }), inputOf(rows))
    const y = scaleOf(svg)
    const [pro, free] = barPaths(svg).map(barsOf)

    expect(data.stack).toBe('stacked')
    expect(pro).toHaveLength(2)
    expect(free).toHaveLength(2)

    for (const [index, base, total] of [
      [0, 30, 40],
      [1, 40, 60],
    ] as const) {
      const below = must(pro?.[index])
      const above = must(free?.[index])

      // They are in the same position (not side by side).
      near(above.left, below.left)
      near(above.right, below.right)
      near(below.bottom, y(0))
      near(below.top, y(base))
      near(above.bottom, y(base) - 2)
      near(above.top, y(total))
    }
  })

  it('draws percent bars up to 100% in every category', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'bar', ...split, stack: 'percent' }), inputOf(rows))
    const y = scaleOf(svg)
    const [pro, free] = barPaths(svg).map(barsOf)

    expect(tickLabels(svg)).toEqual(['0%', '25%', '50%', '75%', '100%'])
    near(must(pro?.[0]).top, y(75))
    near(must(pro?.[1]).top, y((40 / 60) * 100))
    near(must(free?.[0]).top, y(100))
    near(must(free?.[1]).top, y(100))
  })

  it('stacks areas: each edge sits on the one below', async () => {
    const { data, svg } = await drawXY(chartSpec({ type: 'area', ...split, stack: 'stacked' }), inputOf(rows))
    const y = scaleOf(svg)
    const [pro, free] = strokes(svg).map(pointsOf)

    expect(data.stack).toBe('stacked')
    expect(svg.querySelectorAll('path[fill-opacity]')).toHaveLength(2)
    nearAll(
      must(pro).map((point) => point.y),
      [y(30), y(40)],
    )
    nearAll(
      must(free).map((point) => point.y),
      [y(40), y(60)],
    )
  })

  it('fills percent areas to 100%', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'area', ...split, stack: 'percent' }), inputOf(rows))
    const y = scaleOf(svg)
    const [pro, free] = strokes(svg).map(pointsOf)

    expect(tickLabels(svg)).toEqual(['0%', '25%', '50%', '75%', '100%'])
    nearAll(
      must(pro).map((point) => point.y),
      [y(75), y((40 / 60) * 100)],
    )
    nearAll(
      must(free).map((point) => point.y),
      [y(100), y(100)],
    )
  })
})

describe('XYChart horizontal bars', () => {
  const rows = [
    { region: 'KR', amount: 30 },
    { region: 'US', amount: 60 },
    { region: 'JP', amount: 15 },
  ]

  it('lays the bars out from the value axis with the category names beside them', async () => {
    const { svg } = await drawXY(
      chartSpec({ type: 'bar', x: { column: 'region' }, y: sumOf('amount'), orientation: 'horizontal' }),
      inputOf(rows),
    )
    const x = scaleOf(svg)
    const bars = rightBarsOf(must(barPaths(svg)[0]))

    // The value axis lies horizontally, so its tick lines are vertical.
    for (const line of svg.querySelectorAll('line.ax, line.gr')) {
      expect(line.getAttribute('x1')).toBe(line.getAttribute('x2'))
    }

    expect(texts(svg.querySelectorAll('text.tk[text-anchor="end"]'))).toEqual(['JP', 'KR', 'US'])
    expect(bars).toHaveLength(3)

    for (const [index, amount] of [15, 30, 60].entries()) {
      const bar = must(bars[index])

      near(bar.left, x(0))
      near(bar.right, x(amount))
    }

    // The categories run from top to bottom.
    expect(must(bars[0]).bottom).toBeLessThan(must(bars[1]).top)
    expect(must(bars[1]).bottom).toBeLessThan(must(bars[2]).top)
    // There are no vertical bar paths.
    expect(barsOf(must(barPaths(svg)[0]))).toHaveLength(0)
  })

  it('turns bars only — a line keeps its value axis upright', async () => {
    const { svg } = await drawXY(
      chartSpec({ type: 'line', x: { column: 'region' }, y: sumOf('amount'), orientation: 'horizontal' }),
      inputOf(rows),
    )

    for (const line of svg.querySelectorAll('line.ax, line.gr')) {
      expect(line.getAttribute('y1')).toBe(line.getAttribute('y2'))
    }

    expect(texts(svg.querySelectorAll('text.tk[text-anchor="middle"]'))).toEqual(['JP', 'KR', 'US'])
  })
})

describe('XYChart value labels', () => {
  const rows = [
    { region: 'KR', plan: 'pro', amount: 30 },
    { region: 'KR', plan: 'free', amount: 10 },
    { region: 'US', plan: 'pro', amount: 40 },
    { region: 'US', plan: 'free', amount: 20 },
  ]
  const split = { x: { column: 'region' }, y: sumOf('amount'), series: { column: 'plan', topN: 8 }, showValues: true }

  it('writes nothing in the plot while the option is off', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'bar', ...split, showValues: false }), inputOf(rows))

    expect(valueLabels(svg)).toEqual([])
  })

  it('writes one label above every bar of a grouped chart', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'bar', ...split }), inputOf(rows))
    const y = scaleOf(svg)
    const labels = valueLabels(svg)
    const bars = barPaths(svg).flatMap(barsOf)

    expect(labels.map((label) => label.text).sort()).toEqual(['10', '20', '30', '40'])
    expect(bars).toHaveLength(4)

    for (const label of labels) {
      const bar = must(
        bars.find((item) => Math.abs((item.left + item.right) / 2 - label.x) <= SLACK),
        `bar under ${label.text}`,
      )

      near(bar.top, y(Number(label.text)))
      near(label.y, bar.top - 5)
    }
  })

  it('writes one total per category on a stacked chart', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'bar', ...split, stack: 'stacked' }), inputOf(rows))
    const { center } = bandsOf(svg, 2)
    const y = scaleOf(svg)
    const labels = valueLabels(svg)

    expect(labels.map((label) => label.text)).toEqual(['40', '60'])
    nearAll(
      labels.map((label) => label.x),
      [center(0), center(1)],
    )
    nearAll(
      labels.map((label) => label.y),
      [y(40) - 5, y(60) - 5],
    )
  })

  it('writes no totals on a percent chart — every column is 100%', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'bar', ...split, stack: 'percent' }), inputOf(rows))

    expect(valueLabels(svg)).toEqual([])
  })

  it('drops the labels of a grouped chart when a bar is narrower than its number', async () => {
    const regions = ['Busan', 'Daegu', 'Incheon', 'Jeju', 'Seoul', 'Ulsan']
    const plans = ['basic', 'free', 'max', 'pro', 'team']
    const wide = regions.flatMap((region, r) => plans.map((plan, p) => ({ region, plan, amount: 1000 + r * 30 + p })))
    const { svg } = await drawXY(chartSpec({ type: 'bar', ...split }), inputOf(wide))

    expect(barPaths(svg).flatMap(barsOf)).toHaveLength(30)
    expect(valueLabels(svg)).toEqual([])
  })

  it('labels every point of a single line, and only the end of each line when there are several', async () => {
    const single = await drawXY(
      chartSpec({ type: 'line', x: { column: 'region' }, y: sumOf('amount'), showValues: true }),
      inputOf(rows),
    )

    expect(valueLabels(single.svg).map((label) => [label.text, label.anchor])).toEqual([
      ['40', 'middle'],
      ['60', 'middle'],
    ])

    const several = await drawXY(chartSpec({ type: 'line', ...split }), inputOf(rows))
    const { center } = bandsOf(several.svg, 2)
    const labels = valueLabels(several.svg)

    expect(labels.map((label) => [label.text, label.anchor])).toEqual([
      ['40', 'end'],
      ['20', 'end'],
    ])

    for (const label of labels) {
      near(label.x, center(1))
    }
  })
})

describe('XYChart axis options', () => {
  const steady = [
    { createdAt: day(1), amount: 100 },
    { createdAt: day(2), amount: 110 },
    { createdAt: day(3), amount: 120 },
  ]
  const spread = [1, 10, 100, 1000, 10_000].map((amount, index) => ({ createdAt: day(index + 1), amount }))
  const daily = { x: { column: 'createdAt', timeUnit: 'day' as const }, y: sumOf('amount') }

  it('starts a line at zero unless that is turned off', async () => {
    const based = await drawXY(chartSpec({ type: 'line', ...daily }), inputOf(steady))
    const free = await drawXY(chartSpec({ type: 'line', ...daily, zeroBase: false }), inputOf(steady))

    expect(tickLabels(based.svg)[0]).toBe('0')

    const ticks = valueTicks(free.svg)

    expect(ticks.map((tick) => tick.label)).not.toContain('0')
    expect(Number(ticks[0]?.label)).toBeGreaterThanOrEqual(90)
    expect(Number(ticks[0]?.label)).toBeLessThanOrEqual(100)
    // On an axis without 0, the lowest tick is the axis line.
    expect(ticks.map((tick) => tick.isAxis)).toEqual(ticks.map((_, index) => index === 0))
  })

  it.each(['bar', 'area'] as const)('always keeps zero on the axis of a %s chart', async (type) => {
    const { svg } = await drawXY(chartSpec({ type, ...daily, zeroBase: false }), inputOf(steady))

    expect(tickLabels(svg)[0]).toBe('0')
  })

  it('puts a line on a log scale: one tick per power of ten', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'line', ...daily, logScale: true }), inputOf(spread))
    const ticks = valueTicks(svg)
    const stroke = pointsOf(strokes(svg)[0])

    expect(ticks.map((tick) => tick.label)).toEqual(['0', '1', '10', '100', '1,000', '10K'])

    const tickAt = (label: string): number => must(ticks.find((tick) => tick.label === label)).at

    // Every factor of ten has the same spacing (on a linear axis 1,000→10,000 would be ten times 100→1,000).
    near(tickAt('1,000') - tickAt('10K'), tickAt('100') - tickAt('1,000'), 1)
    // The dots sit on those ticks too.
    nearAll(
      stroke.map((point) => point.y),
      ['1', '10', '100', '1,000', '10K'].map(tickAt),
    )
  })

  it.each([
    { name: 'a bar chart', patch: { type: 'bar' as const } },
    {
      name: 'a stacked area',
      patch: { type: 'area' as const, series: { column: 'plan', topN: 8 }, stack: 'stacked' as const },
    },
  ])('ignores the log scale on $name', async ({ patch }) => {
    const rows = spread.flatMap((row) => [
      { ...row, plan: 'pro' },
      { ...row, plan: 'free' },
    ])
    const { svg } = await drawXY(chartSpec({ ...daily, ...patch, logScale: true }), inputOf(rows))
    const ticks = valueTicks(svg)
    const steps = ticks.slice(1).map((tick, index) => must(ticks[index]).at - tick.at)

    expect(ticks.length).toBeGreaterThan(2)
    // The ticks are evenly spaced, so the axis is linear.
    for (const step of steps) {
      near(step, must(steps[0]), 2 * SLACK)
    }

    expect(ticks.map((tick) => tick.label)).not.toContain('100')
  })

  it('keeps the log scale for several lines', async () => {
    const rows = spread.flatMap((row) => [
      { ...row, plan: 'pro' },
      { ...row, plan: 'free', amount: row.amount / 2 },
    ])
    const { svg } = await drawXY(
      chartSpec({ type: 'line', ...daily, series: { column: 'plan', topN: 8 }, logScale: true }),
      inputOf(rows),
    )

    expect(tickLabels(svg)).toEqual(['0', '1', '10', '100', '1,000', '10K'])
  })

  it('names the axes when asked', async () => {
    const plain = await drawXY(chartSpec({ type: 'bar', ...daily }), inputOf(steady))
    const named = await drawXY(chartSpec({ type: 'bar', ...daily, axisNames: true }), inputOf(steady))
    const names = ['createdAt', 'Sum of amount']

    expect(texts(plain.svg.querySelectorAll('text.tk')).filter((text) => names.includes(text))).toEqual([])
    expect(texts(named.svg.querySelectorAll('text.tk')).filter((text) => names.includes(text))).toEqual(names)
    // The plot area shifts to make room for the name of the value axis.
    expect(bandsOf(named.svg, 1).left).toBeGreaterThan(bandsOf(plain.svg, 1).left)
  })
})

describe('XYChart hidden series', () => {
  const rows = ['KR', 'US'].flatMap((region, r) => [
    { region, plan: 'pro', amount: 50 + r * 10 },
    { region, plan: 'team', amount: 30 + r * 10 },
    { region, plan: 'free', amount: 10 + r * 10 },
  ])
  const split = { x: { column: 'region' }, y: sumOf('amount'), series: { column: 'plan', topN: 8 } }
  const colours = [0, 1, 2].map((index) => seriesColor('light', index))

  it('does not draw a hidden series and leaves the colours of the others alone', async () => {
    const spec = chartSpec({ type: 'bar', ...split })
    const all = await drawXY(spec, inputOf(rows))
    const some = await drawXY(spec, inputOf(rows), ['pro'])

    expect(all.data.series.map((series) => series.key)).toEqual(['pro', 'team', 'free'])
    expect(fills(barPaths(all.svg))).toEqual(colours)
    // With the first series hidden, the other two keep their own colors. They do not move up.
    expect(fills(barPaths(some.svg))).toEqual(colours.slice(1))
    expect(barPaths(some.svg).flatMap(barsOf)).toHaveLength(4)
  })

  it('does the same for lines', async () => {
    const { svg } = await drawXY(chartSpec({ type: 'line', ...split }), inputOf(rows), ['team'])

    expect(strokes(svg).map((path) => path.getAttribute('stroke'))).toEqual([colours[0], colours[2]])
    expect(fills(svg.querySelectorAll('circle.dot'))).toEqual([colours[0], colours[0], colours[2], colours[2]])
  })

  it('refits the stack to what is left: one visible series is a plain bar', async () => {
    const spec = chartSpec({ type: 'bar', ...split, stack: 'stacked' })
    const stacked = await drawXY(spec, inputOf(rows))
    const alone = await drawXY(spec, inputOf(rows), ['pro', 'team'])
    const y = scaleOf(alone.svg)
    const bars = barPaths(alone.svg).flatMap(barsOf)

    // With three stacked, the axis goes up to the total (120).
    expect(Number(tickLabels(stacked.svg).at(-1))).toBeGreaterThanOrEqual(120)
    expect(Number(tickLabels(alone.svg).at(-1))).toBeLessThan(60)
    expect(fills(barPaths(alone.svg))).toEqual([colours[2]])
    nearAll(
      bars.map((bar) => bar.top),
      [y(10), y(20)],
    )
  })
})

describe('XYChart partial bucket and tooltip', () => {
  it('fades the bucket the query limit cut short', async () => {
    const rows = [4, 3, 2, 1].map((date) => ({ createdAt: day(date), amount: date * 10 }))
    const spec = chartSpec({ type: 'bar', x: { column: 'createdAt', timeUnit: 'day' }, y: sumOf('amount') })
    const whole = await drawXY(spec, inputOf(rows))
    const cut = await drawXY(spec, inputOf(rows, { limit: 4, orderBy: { field: 'createdAt', direction: 'desc' } }))
    const { left, band } = bandsOf(cut.svg, 4)

    expect(whole.data.notes.partialIndex).toBeNull()
    expect(whole.svg.querySelector('clipPath')).toBeNull()
    // limit was reached in descending order, so the earliest day is the bucket that is only partly filled.
    expect(cut.data.notes.partialIndex).toBe(0)

    const faded = must(cut.svg.querySelector('g[opacity]'), 'faded copy')
    const clip = must(/url\(#(.+)\)/.exec(faded.getAttribute('clip-path') ?? '')?.[1], 'clip id')
    const box = must(
      [...cut.svg.querySelectorAll('clipPath')].find((item) => item.getAttribute('id') === clip),
      'clip path',
    ).querySelector('rect')

    expect(Number(faded.getAttribute('opacity'))).toBeLessThan(1)
    near(num(box, 'x'), left)
    near(num(box, 'width'), band)
    // The marks are drawn twice: that bucket alone, faded, and then the rest.
    expect(barPaths(cut.svg)).toHaveLength(2)
  })

  it('shows the crosshair and the values of the category under the pointer', async () => {
    const rows = [
      { region: 'KR', plan: 'pro', amount: 30 },
      { region: 'KR', plan: 'free', amount: 10 },
      { region: 'US', plan: 'pro', amount: 40 },
      { region: 'US', plan: 'free', amount: 20 },
    ]
    const { svg, container } = await drawXY(
      chartSpec({ type: 'bar', x: { column: 'region' }, y: sumOf('amount'), series: { column: 'plan', topN: 8 } }),
      inputOf(rows),
      [],
    )
    const { center } = bandsOf(svg, 2)

    expect(container.querySelector('.rc-tip')).toBeNull()
    expect(svg.querySelector('line.cross')).toBeNull()

    await moveMouse(svg, center(1) + 20, 120)

    const tip = must(container.querySelector('.rc-tip'), 'tooltip')

    near(num(svg.querySelector('line.cross'), 'x1'), center(1))
    expect(tip.querySelector('b')?.textContent).toBe('US')
    expect([...tip.querySelectorAll('div:not(.sum)')].map((row) => texts(row.querySelectorAll('span')))).toEqual([
      ['pro', '40'],
      ['free', '20'],
    ])
    // These series divide a sum, so their total is meaningful.
    expect(texts(must(tip.querySelector('.sum')).querySelectorAll('span'))).toEqual(['Total', '60'])

    await act(async () => {
      svg.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })

    expect(container.querySelector('.rc-tip')).toBeNull()
    expect(svg.querySelector('line.cross')).toBeNull()
  })

  it('titles the tooltip of the no-value category and leaves hidden series out of it', async () => {
    const rows = [
      { createdAt: day(1), plan: 'pro', amount: 30 },
      { createdAt: day(1), plan: 'free', amount: 10 },
      { createdAt: day(2), plan: 'pro', amount: 40 },
      { plan: 'pro', amount: 7 },
    ]
    const { svg, container } = await drawXY(
      chartSpec({
        type: 'line',
        x: { column: 'createdAt', timeUnit: 'day' },
        y: sumOf('amount'),
        series: { column: 'plan', topN: 8 },
      }),
      inputOf(rows),
      ['free'],
    )
    const { center } = bandsOf(svg, 3)

    await moveMouse(svg, center(2), 120)

    const tip = must(container.querySelector('.rc-tip'), 'tooltip')

    expect(tip.querySelector('b')?.textContent).toBe('(no value)')
    expect([...tip.querySelectorAll('div')].map((row) => texts(row.querySelectorAll('span')))).toEqual([['pro', '7']])
  })
})

// ---------------------------------------------------------------------------
// Legend and layout
// ---------------------------------------------------------------------------

describe('Legend', () => {
  const items: LegendItem[] = [
    { key: 'pro', name: 'pro', color: '#257de0', hidden: false },
    { key: 'free', name: 'free', color: '#f47230', hidden: true },
  ]

  it('toggles the item that was clicked, by its key', async () => {
    const onToggle = vi.fn()
    const { container } = await mountChart(<Legend items={items} onToggle={onToggle} inset={48} />)
    const [pro, free] = container.querySelectorAll('button')

    await click(must(free))
    await click(must(pro))

    expect(onToggle.mock.calls).toEqual([['free'], ['pro']])
  })

  it('marks a hidden item as off and not pressed, and keeps the colour on the dot only', async () => {
    const { container } = await mountChart(<Legend items={items} onToggle={() => {}} inset={48} />)
    const [pro, free] = container.querySelectorAll('button')

    expect(must(pro).className).toBe('rc-leg')
    expect(must(pro).getAttribute('aria-pressed')).toBe('true')
    expect(must(free).className).toBe('rc-leg off')
    expect(must(free).getAttribute('aria-pressed')).toBe('false')
    expect([...container.querySelectorAll('button > i')].map((dot) => (dot as HTMLElement).style.color)).toEqual([
      '#257de0',
      '#f47230',
    ])
    expect(must(pro).style.color).toBe('')
  })

  it('shortens a long name to 28 characters, keeps the detail after it and the whole text in the title', async () => {
    const long = 'customer-success-enterprise-annual-plan'
    const exact = 'twenty-eight-characters-long'
    const { container } = await mountChart(
      <Legend
        items={[
          { key: 'long', name: long, detail: '34%', color: '#257de0', hidden: false },
          { key: 'exact', name: exact, detail: '6%', color: '#f47230', hidden: false },
          { key: 'bare', name: long, color: '#00b894', hidden: false },
        ]}
        onToggle={() => {}}
        inset={48}
      />,
    )
    const [first, second, third] = container.querySelectorAll('button')

    expect(long.length).toBeGreaterThan(28)
    expect(exact).toHaveLength(28)
    expect(must(first).textContent).toBe(`${long.slice(0, 27)}… 34%`)
    expect(must(first).getAttribute('title')).toBe(`${long} 34%`)
    // 28 characters stay as they are.
    expect(must(second).textContent).toBe(`${exact} 6%`)
    expect(must(third).textContent).toBe(`${long.slice(0, 27)}…`)
    expect(must(third).getAttribute('title')).toBe(long)
  })

  it('lines up with the plot when it stands above, and stands aside without an inset', async () => {
    const above = await mountChart(<Legend items={items} onToggle={() => {}} inset={64} />)
    const aside = await mountChart(<Legend items={items} onToggle={() => {}} inset={null} />)

    expect(must(above.container.querySelector('.rc-legend')).className).toBe('rc-legend')
    expect(must(above.container.querySelector<HTMLElement>('.rc-legend')).style.marginLeft).toBe('64px')
    expect(must(aside.container.querySelector('.rc-legend')).className).toBe('rc-legend side')
    expect(must(aside.container.querySelector<HTMLElement>('.rc-legend')).style.marginLeft).toBe('')
  })
})

describe('Plot', () => {
  const rows = [
    { region: 'KR', plan: 'pro', amount: 30, qty: 3 },
    { region: 'KR', plan: 'free', amount: 10, qty: 1 },
    { region: 'US', plan: 'pro', amount: 40, qty: 4 },
    { region: 'US', plan: 'free', amount: 20, qty: 2 },
  ]
  const bars = chartSpec({
    type: 'bar',
    x: { column: 'region' },
    y: sumOf('amount'),
    series: { column: 'plan', topN: 8 },
  })

  async function plot(spec: ChartSpec, hidden: readonly string[] = [], onToggle: (key: string) => void = () => {}) {
    const data = aggregateChart(spec, inputOf(rows))

    if (data.kind === 'empty') {
      throw new Error('nothing to draw')
    }

    const mounted = await mountChart(
      <Plot
        data={data}
        spec={spec}
        height={320}
        theme="light"
        hidden={hidden}
        label="Sum of amount by region"
        t={t}
        onToggle={onToggle}
      />,
    )

    return { data, root: must(mounted.container.firstElementChild, 'plot') }
  }

  it('draws nothing until it has measured its width', async () => {
    const { root } = await plot(bars)

    expect(root.className).toBe('rc-plot')
    expect(root.querySelector('svg')).toBeNull()
    // The space for legend and picture is already there: the height does not change after measuring.
    expect(root.querySelectorAll('.rc-legend button')).toHaveLength(2)
    expect(must(root.querySelector<HTMLElement>('.rc-svg')).style.height).toBe('320px')
  })

  it('draws at the measured width, with the legend above lined up with the plot area', async () => {
    stubClientWidth(640)

    const { root } = await plot(bars)
    const svg = must(root.querySelector('svg'), 'svg')

    expect(svg.getAttribute('width')).toBe('640')
    expect(svg.getAttribute('height')).toBe('320')
    expect(svg.getAttribute('viewBox')).toBe('0 0 640 320')
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.getAttribute('aria-label')).toBe('Sum of amount by region')
    expect([...root.children].map((child) => child.className)).toEqual(['rc-legend', 'rc-svg'])
    expect(must(root.querySelector<HTMLElement>('.rc-legend')).style.marginLeft).toBe(`${bandsOf(svg, 1).left}px`)
    expect(texts(root.querySelectorAll('.rc-legend button'))).toEqual(['pro', 'free'])
  })

  it('passes the legend toggle on and draws without the hidden series', async () => {
    stubClientWidth(640)

    const onToggle = vi.fn()
    const { root } = await plot(bars, ['free'], onToggle)
    const [pro, free] = root.querySelectorAll('.rc-legend button')

    expect(must(free).className).toBe('rc-leg off')
    expect(fills(root.querySelectorAll('svg path'))).toEqual([seriesColor('light', 0)])

    await click(must(pro))

    expect(onToggle).toHaveBeenCalledExactlyOnceWith('pro')
  })

  it('stands the legend beside the chart when it is set to the right', async () => {
    stubClientWidth(640)

    const { root } = await plot({ ...bars, legend: 'right' })

    expect(root.className).toBe('rc-plot side')
    expect([...root.children].map((child) => child.className)).toEqual(['rc-svg', 'rc-legend side'])
    expect(root.querySelectorAll('.rc-legend button')).toHaveLength(2)
  })

  it('keeps the room above the chart when the legend is hidden or has nothing to say', async () => {
    stubClientWidth(640)

    const hidden = await plot({ ...bars, legend: 'hidden' })
    const single = await plot({ ...bars, series: undefined, legend: 'right' })

    for (const { root } of [hidden, single]) {
      expect(root.className).toBe('rc-plot')
      expect([...root.children].map((child) => child.className)).toEqual(['rc-legend', 'rc-svg'])
      expect(root.querySelectorAll('.rc-legend button')).toHaveLength(0)
      expect(root.querySelector('svg')).not.toBeNull()
    }
  })

  it.each([
    { type: 'line' as const, patch: { x: { column: 'region' } }, mark: 'path[stroke]' },
    { type: 'donut' as const, patch: { x: { column: 'region' } }, mark: 'text.mid' },
    {
      type: 'scatter' as const,
      patch: { x: { column: 'qty' }, y: [{ column: 'amount', agg: 'none' as const }] },
      mark: 'circle',
    },
    { type: 'kpi' as const, patch: {}, mark: 'text.big' },
    { type: 'histogram' as const, patch: { y: [{ column: 'amount', agg: 'none' as const }] }, mark: 'path' },
  ])('draws a $type chart with its own marks', async ({ type, patch, mark }) => {
    stubClientWidth(640)

    const { data, root } = await plot(chartSpec({ type, y: sumOf('amount'), ...patch }))

    expect(data.kind).toBe(type === 'line' ? 'xy' : type)
    expect(root.querySelectorAll('svg[role="img"]')).toHaveLength(1)
    expect(root.querySelector(`svg ${mark}`)).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Donut, number, histogram and scatter
// ---------------------------------------------------------------------------

describe('DonutChart', () => {
  async function drawDonut(spec: ChartSpec, input: ChartInput, hidden: readonly string[] = []) {
    const data = aggregateChart(spec, input) as DonutData

    expect(data.kind).toBe('donut')

    const { container } = await mountChart(
      <DonutChart
        data={data}
        spec={spec}
        width={WIDTH}
        height={HEIGHT}
        theme="light"
        hidden={hidden}
        label="chart"
        t={t}
      />,
    )

    return { data, container, svg: must(container.querySelector('svg'), 'svg') }
  }

  /** The path of a slice: the start and end points of the outer arc (the center is the origin). */
  function outerArc(path: Element): { start: Point; end: Point } {
    const match = must(
      /^M(-?[\d.]+),(-?[\d.]+)A[\d.]+,[\d.]+,0,[01],[01],(-?[\d.]+),(-?[\d.]+)/.exec(path.getAttribute('d') ?? ''),
      'arc',
    )

    return {
      start: { x: Number(match[1]), y: Number(match[2]) },
      end: { x: Number(match[3]), y: Number(match[4]) },
    }
  }

  const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)
  const byRegion = [
    { region: 'KR', amount: 60 },
    { region: 'US', amount: 30 },
    { region: 'JP', amount: 10 },
  ]
  const regions = chartSpec({ type: 'donut', x: { column: 'region' }, y: sumOf('amount') })

  it('names the one part by its value when no field splits it', async () => {
    const { data, container, svg } = await drawDonut(
      chartSpec({ type: 'donut', y: [{ column: null, agg: 'count' }] }),
      inputOf([{ note: 'a' }, { note: 'b' }, { note: 'c' }]),
    )
    const ring = svg.querySelectorAll('path')

    expect(data.field).toBeNull()
    expect(data.parts).toHaveLength(1)
    expect(ring).toHaveLength(1)
    expect(svg.querySelector('text.mid')?.textContent).toBe('3')
    expect(svg.querySelector('text.sub')?.textContent).toBe('Count')
    // A single slice has no gap. It starts at 12 o'clock and goes all the way around (no cut edge).
    expect(outerArc(must(ring[0])).start).toEqual({ x: 0, y: -132 })
    expect(must(ring[0]).getAttribute('d')).not.toContain('L')

    // Hover over the ring (right next to 12 o'clock). The slice is named after its value, not an empty string.
    await moveMouse(svg, WIDTH / 2 + 1, HEIGHT / 2 - 112)

    const tip = must(container.querySelector('.rc-tip'), 'tooltip')

    expect(tip.querySelector('b')?.textContent).toBe('Count')
    expect(texts(tip.querySelectorAll('span'))).toEqual(['100%', '3'])
  })

  it('leaves 2px between slices', async () => {
    const { data, svg } = await drawDonut(regions, inputOf(byRegion))
    const arcs = [...svg.querySelectorAll('path')].map(outerArc)

    expect(data.parts.map((part) => part.key)).toEqual(['KR', 'US', 'JP'])
    expect(arcs).toHaveLength(3)
    expect(fills(svg.querySelectorAll('path'))).toEqual([0, 1, 2].map((index) => seriesColor('light', index)))

    // There are 2px between the end of a slice and the start of its neighbor, also between the last and the first.
    arcs.forEach((arc, index) => {
      near(distance(arc.end, must(arcs[(index + 1) % arcs.length]).start), 2, 0.05)
    })
    // The first slice starts half of that gap away from 12 o'clock.
    near(must(arcs[0]).start.x, 1, 0.05)
    expect(svg.querySelector('text.mid')?.textContent).toBe('100')
    expect(svg.querySelector('text.sub')?.textContent).toBe('Sum of amount')
  })

  it('drops a hidden slice from the ring and from the total', async () => {
    const { svg } = await drawDonut(regions, inputOf(byRegion), ['KR'])

    expect(fills(svg.querySelectorAll('path'))).toEqual([1, 2].map((index) => seriesColor('light', index)))
    expect(svg.querySelector('text.mid')?.textContent).toBe('40')
  })

  it('writes the values outside the ring when asked', async () => {
    const plain = await drawDonut(regions, inputOf(byRegion))
    const labelled = await drawDonut({ ...regions, showValues: true }, inputOf(byRegion))

    expect(plain.svg.querySelectorAll('text.tk')).toHaveLength(0)
    expect(texts(labelled.svg.querySelectorAll('text.tk'))).toEqual(['60', '30', '10'])
  })

  it('tells the slice under the pointer: its name, share and value', async () => {
    const { container, svg } = await drawDonut(regions, inputOf(byRegion))

    // 3 o'clock: the slice of KR (0–60%).
    await moveMouse(svg, WIDTH / 2 + 112, HEIGHT / 2)

    const tip = must(container.querySelector('.rc-tip'), 'tooltip')

    expect(tip.querySelector('b')?.textContent).toBe('KR')
    expect(texts(tip.querySelectorAll('span'))).toEqual(['60%', '60'])

    // The hole inside the ring belongs to no slice.
    await moveMouse(svg, WIDTH / 2, HEIGHT / 2)

    expect(container.querySelector('.rc-tip')).toBeNull()
  })
})

describe('KpiChart', () => {
  async function drawKpi(spec: ChartSpec, input: ChartInput, width = WIDTH) {
    const data = aggregateChart(spec, input) as KpiData

    expect(data.kind).toBe('kpi')

    const { container } = await mountChart(
      <KpiChart data={data} spec={spec} width={width} height={HEIGHT} theme="light" hidden={[]} label="chart" t={t} />,
    )

    return { data, svg: must(container.querySelector('svg'), 'svg') }
  }

  const rows = [
    { total: 1000.5, fee: 12 },
    { total: 234.256, fee: 8 },
  ]

  it('writes the formatted number over the name of its value', async () => {
    const { svg } = await drawKpi(chartSpec({ type: 'kpi', y: sumOf('total') }), inputOf(rows))

    expect(texts(svg.querySelectorAll('text.big'))).toEqual(['1,234.76'])
    expect(texts(svg.querySelectorAll('text.sub'))).toEqual(['Sum of total'])
    near(num(svg.querySelector('text.big'), 'x'), WIDTH / 2)
    expect(must(svg.querySelector<SVGTextElement>('text.big')).style.fontSize).toBe('')
  })

  it('sets several values side by side, in the order of the spec', async () => {
    const { svg } = await drawKpi(
      chartSpec({
        type: 'kpi',
        y: [
          { column: 'fee', agg: 'avg' },
          { column: null, agg: 'count' },
        ],
      }),
      inputOf(rows),
    )

    expect(texts(svg.querySelectorAll('text.big'))).toEqual(['10', '2'])
    expect(texts(svg.querySelectorAll('text.sub'))).toEqual(['Average of fee', 'Count'])
    nearAll(
      [...svg.querySelectorAll('text.big')].map((text) => num(text, 'x')),
      [WIDTH / 4, (WIDTH * 3) / 4],
    )
  })

  it('writes an integer past 2^53 as it was stored, and a dash for no value', async () => {
    const { data, svg } = await drawKpi(
      chartSpec({
        type: 'kpi',
        y: [
          { column: 'serial', agg: 'none' },
          { column: 'word', agg: 'avg' },
        ],
      }),
      inputOf([{ serial: wire({ integerValue: '9007199254740993' }), word: 'n/a' }]),
    )

    // Converted to a number, the last digit would be wrong (…992), so the original text is written.
    expect(String(data.items[0]?.number)).toBe('9007199254740992')
    expect(texts(svg.querySelectorAll('text.big'))).toEqual(['9007199254740993', '–'])
  })

  it('shrinks the numbers, all to one size, when the room is short', async () => {
    const { svg } = await drawKpi(
      chartSpec({
        type: 'kpi',
        y: [
          { column: 'total', agg: 'sum' },
          { column: 'fee', agg: 'sum' },
        ],
      }),
      inputOf(rows),
      240,
    )
    const sizes = [...svg.querySelectorAll<SVGTextElement>('text.big')].map((text) =>
      Number.parseFloat(text.style.fontSize),
    )

    expect(sizes).toHaveLength(2)
    expect(sizes[0]).toBeGreaterThan(0)
    expect(sizes[0]).toBeLessThan(52)
    expect(sizes[1]).toBe(sizes[0])
  })
})

describe('HistogramChart', () => {
  async function drawHistogram(spec: ChartSpec, input: ChartInput) {
    const data = aggregateChart(spec, input) as HistogramData

    expect(data.kind).toBe('histogram')

    const { container } = await mountChart(
      <HistogramChart
        data={data}
        spec={spec}
        width={WIDTH}
        height={HEIGHT}
        theme="light"
        hidden={[]}
        label="chart"
        t={t}
      />,
    )

    return { data, container, svg: must(container.querySelector('svg'), 'svg') }
  }

  const ages = inputOf([0, 5, 10, 25, 30, 45, 50, 100].map((age) => ({ age })))
  const spec = chartSpec({ type: 'histogram', y: [{ column: 'age', agg: 'none' }], bins: 5 })

  it('draws a bar for every bin that has rows, as tall as its count', async () => {
    const { data, svg } = await drawHistogram(spec, ages)
    const { left, band } = bandsOf(svg, 5)
    const y = scaleOf(svg)
    const bars = barsOf(must(svg.querySelector('path')))

    expect(data.counts).toEqual([3, 2, 2, 0, 1])
    expect(svg.querySelectorAll('path')).toHaveLength(1)
    // The empty bin (60–80) has no bar.
    expect(bars).toHaveLength(4)

    for (const [at, index] of [0, 1, 2, 4].entries()) {
      const bar = must(bars[at])

      // A bar uses the full width of its bin (1px gap).
      near(bar.left, left + index * band + 0.5)
      near(bar.right - bar.left, band - 1)
      near(bar.bottom, y(0))
      near(bar.top, y(must(data.counts[index])))
    }
  })

  // Fixed 2026-12-15: sums of coordinates already rounded to one decimal were written as they were, leaving tails like
  // `H430.70000000000005` (which went straight into the saved SVG).
  it('writes every coordinate of a bar with one decimal at most', async () => {
    const { svg } = await drawHistogram(spec, ages)
    const numbers = (must(svg.querySelector('path')).getAttribute('d') ?? '').match(/-?\d+(\.\d+)?/g) ?? []

    expect(numbers.length).toBeGreaterThan(0)
    expect(numbers.filter((number) => (number.split('.')[1] ?? '').length > 1)).toEqual([])
  })

  it('writes the tick labels on the bin edges', async () => {
    const { svg } = await drawHistogram(spec, ages)
    const { left, band } = bandsOf(svg, 5)
    const edges = [...svg.querySelectorAll('text.tk[text-anchor="middle"]')]

    expect(texts(edges)).toEqual(['0', '20', '40', '60', '80', '100'])
    nearAll(
      edges.map((edge) => num(edge, 'x')),
      [0, 1, 2, 3, 4, 5].map((index) => left + index * band),
    )
  })

  it('thins the edge labels to about six when the bins are many', async () => {
    const { data, svg } = await drawHistogram(
      { ...spec, bins: 20 },
      inputOf(Array.from({ length: 101 }, (_, age) => ({ age }))),
    )

    expect(data.counts).toHaveLength(20)
    expect(texts(svg.querySelectorAll('text.tk[text-anchor="middle"]'))).toEqual(['0', '20', '40', '60', '80', '100'])
  })

  it('labels the counts and names the bin under the pointer', async () => {
    const { container, svg } = await drawHistogram({ ...spec, showValues: true }, ages)
    const { left, band } = bandsOf(svg, 5)

    expect(valueLabels(svg).map((label) => label.text)).toEqual(['3', '2', '2', '1'])

    await moveMouse(svg, left + band * 1.5, 150)

    const tip = must(container.querySelector('.rc-tip'), 'tooltip')

    near(num(svg.querySelector('line.cross'), 'x1'), left + band * 1.5)
    expect(tip.querySelector('b')?.textContent).toMatch(/^20\D+40$/)
    expect(texts(tip.querySelectorAll('span'))).toEqual(['Count', '2'])
  })
})

describe('ScatterChart', () => {
  async function drawScatter(spec: ChartSpec, input: ChartInput, hidden: readonly string[] = []) {
    const data = aggregateChart(spec, input) as ScatterData

    expect(data.kind).toBe('scatter')

    const { container } = await mountChart(
      <ScatterChart
        data={data}
        spec={spec}
        width={WIDTH}
        height={HEIGHT}
        theme="light"
        hidden={hidden}
        label="chart"
        t={t}
      />,
    )

    return { data, container, svg: must(container.querySelector('svg'), 'svg') }
  }

  const spec = chartSpec({ type: 'scatter', x: { column: 'price' }, y: [{ column: 'qty', agg: 'none' }] })
  const rows = Array.from({ length: 30 }, (_, index) => ({
    price: index * 3.5,
    qty: (index * 7) % 13,
    plan: index % 3 === 0 ? 'pro' : 'free',
  }))
  const dots = (svg: Element): Element[] => [...svg.querySelectorAll('circle:not(.pick)')]

  it('draws a dot for every document that has both values', async () => {
    const { svg } = await drawScatter(spec, inputOf([...rows, { price: 5 }, { qty: 3 }, { price: 'n/a', qty: 2 }]))
    const y = scaleOf(svg)

    expect(dots(svg)).toHaveLength(30)
    expect(new Set(dots(svg).map((dot) => dot.getAttribute('r')))).toEqual(new Set(['2.6']))
    // The height of a dot is the value of its document (0 for the first, 7 for the second).
    near(num(dots(svg)[0], 'cy'), y(0))
    near(num(dots(svg)[1], 'cy'), y(7))
  })

  it('draws at most the sampled 5,000 dots', async () => {
    const many = Array.from({ length: 6000 }, (_, index) => ({ price: index * 1.5, qty: (index * 7) % 113 }))
    const { data, svg } = await drawScatter(spec, inputOf(many))

    expect(data.notes.sampledTo).toBe(5000)
    expect(dots(svg)).toHaveLength(5000)
  })

  it('colours the dots by series and does not draw a hidden one', async () => {
    const split = { ...spec, series: { column: 'plan', topN: 8 } }
    const all = await drawScatter(split, inputOf(rows))
    const some = await drawScatter(split, inputOf(rows), ['free'])
    const groups = (svg: Element): Element[] => [...svg.querySelectorAll('g[fill]')]

    expect(all.data.series.map((series) => series.key)).toEqual(['free', 'pro'])
    expect(fills(groups(all.svg))).toEqual([0, 1].map((index) => seriesColor('light', index)))
    expect(groups(all.svg).map((group) => group.querySelectorAll('circle').length)).toEqual([20, 10])
    // A hidden series keeps its slot (the colors do not shift). Only its dots are missing.
    expect(fills(groups(some.svg))).toEqual([0, 1].map((index) => seriesColor('light', index)))
    expect(groups(some.svg).map((group) => group.querySelectorAll('circle').length)).toEqual([0, 10])
  })

  it('picks the nearest dot under the pointer and tells its values', async () => {
    const { container, svg } = await drawScatter(spec, inputOf(rows))
    const target = must(dots(svg)[5], 'dot')

    expect(svg.querySelector('circle.pick')).toBeNull()

    await moveMouse(svg, num(target, 'cx') + 3, num(target, 'cy') - 3)

    const pick = must(svg.querySelector('circle.pick'), 'picked dot')
    const tip = must(container.querySelector('.rc-tip'), 'tooltip')

    expect(pick.getAttribute('cx')).toBe(target.getAttribute('cx'))
    expect(pick.getAttribute('cy')).toBe(target.getAttribute('cy'))
    expect(pick.getAttribute('r')).toBe('5')
    // The sixth document: price 17.5, qty 9.
    expect(tip.querySelector('b')?.textContent).toBe('17.5')
    expect(texts(tip.querySelectorAll('span'))).toEqual(['qty', '9'])

    // A place far from every dot.
    await moveMouse(svg, num(target, 'cx') + 3, num(target, 'cy') - 40)

    expect(svg.querySelector('circle.pick')).toBeNull()
    expect(container.querySelector('.rc-tip')).toBeNull()
  })
})
