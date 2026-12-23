import { scaleLinear, scaleSymlog, scaleTime } from 'd3-scale'

import type { Messages } from '../../../../../utils/i18n/messages/en'
import { niceStep } from '../aggregate'
import type { ChartCategory } from '../aggregate'
import { categoryName, formatPercent, formatTick, shorten, textWidth, tickName } from '../labels'
import type { TickLevel } from '../labels'
import type { TimeUnit } from '../spec'

// Axes: ticks and positions of the value axis, tick labels of category and time axes (2026-12-15, result charts). All
// seven chart types use the same functions.
//
// These cases are drawn too:
// negative values (below the 0 line), axes that do not start at 0 ("Start at 0" turned off for lines and scatters), log
// scale, and thinning out ticks whose labels overlap.
//
// This file is pure functions that know nothing of the DOM.

/** Drops the floating-point tail (0.30000000000000004). */
export function clean(value: number): number {
  return Number(value.toPrecision(12))
}

/**
 * Ticks of the value axis: values at a nice step (1, 2, 2.5, 5 or 10 × 10^n) that cover `lo` to `hi`. `count` is the
 * desired number of steps (the result may exceed it).
 */
export function linearTicks(lo: number, hi: number, count: number): number[] {
  let from = Number.isFinite(lo) ? lo : 0
  let to = Number.isFinite(hi) ? hi : 0

  if (!(to > from)) {
    // There is only one value (or none): 0–1 if it is 0, otherwise spread a little above and below the value.
    if (to === 0) {
      return [0, 1]
    }

    const pad = Math.abs(to) * 0.1

    from = to - pad
    to += pad
  }

  const step = niceStep((to - from) / Math.max(1, count))
  const first = Math.floor(from / step + 1e-9)
  const last = Math.ceil(to / step - 1e-9)
  const ticks: number[] = []

  for (let index = first; index <= last; index += 1) {
    ticks.push(clean(index * step))
  }

  return ticks
}

export type ValueAxis = {
  ticks: number[]
  /** Value → 0 (bottom or left end of the axis) to 1 (top or right end). */
  position: (value: number) => number
  label: (value: number) => string
}

export type ValueAxisOptions = {
  /** Min and max of the drawn values. Both 0 if there are no values. */
  min: number
  max: number
  /** Whether the axis includes 0. Always so for bars and areas (a cut-off bar exaggerates differences). */
  includeZero: boolean
  log: boolean
  /** A percentage axis from 0 to 100. */
  percent: boolean
  /** The desired number of steps. */
  count: number
  intl: string
}

/** The value axis: its ticks, and a function that turns a value into a position on the axis (0–1). */
export function valueAxis(options: ValueAxisOptions): ValueAxis {
  const { intl } = options

  if (options.percent) {
    return {
      ticks: [0, 25, 50, 75, 100],
      position: (value) => value / 100,
      label: (value) => formatPercent(intl, value),
    }
  }

  const min = options.includeZero ? Math.min(0, options.min) : options.min
  const max = options.includeZero ? Math.max(0, options.max) : options.max

  if (options.log) {
    return logAxis(min, max, intl)
  }

  const ticks = linearTicks(min, max, options.count)
  const scale = scaleLinear()
    .domain([ticks[0] as number, ticks[ticks.length - 1] as number])
    .range([0, 1])

  return { ticks, position: (value) => scale(value), label: (value) => formatTick(intl, value) }
}

/**
 * Log axis. It is a symmetric log (`sign(v) · log(1 + |v| / c)`), so that 0 and negative values can be drawn too: an
 * empty bucket of a count is 0. `c` is the first tick step (a power of 10 that fits the size of the values). The ticks
 * are 0 and ±c·10^k.
 */
function logAxis(min: number, max: number, intl: string): ValueAxis {
  const reach = Math.max(Math.abs(min), Math.abs(max))

  if (!(reach > 0)) {
    return { ticks: [0, 1], position: (value) => value, label: (value) => formatTick(intl, value) }
  }

  // Spreads over up to four digits (a factor of 10,000). Smaller values gather near 0.
  const constant = 10 ** Math.max(Math.floor(Math.log10(reach)) - 4, -6)
  const ticks: number[] = [0]

  for (let tick = constant; ; tick *= 10) {
    const value = clean(tick)

    if (max > 0) {
      ticks.push(value)
    }

    if (min < 0) {
      ticks.unshift(-value)
    }

    if (value >= reach) {
      break
    }
  }

  const scale = scaleSymlog()
    .constant(constant)
    .domain([ticks[0] as number, ticks[ticks.length - 1] as number])
    .range([0, 1])

  return { ticks, position: (value) => scale(value), label: (value) => formatTick(intl, value) }
}

// ---------------------------------------------------------------------------
// Tick labels of category and time axes
// ---------------------------------------------------------------------------

export type BandTick = {
  /** The position of the category. */
  index: number
  label: string
}

/** Gap between tick labels (pixels). */
const TICK_GAP = 10

/**
 * Tick labels of a category axis. Long names are shortened (eight characters + `…`), and overlapping labels are thinned
 * out by skipping. The interval comes from the width of the longest label, so one-character names are not reduced to
 * one in four.
 */
export function categoryTicks(
  t: Messages,
  categories: readonly ChartCategory[],
  band: number,
  maxChars = 9,
): BandTick[] {
  const labels = categories.map((category) => shorten(categoryName(t, category.label, null, false), maxChars))
  const widest = labels.reduce((max, label) => Math.max(max, textWidth(label)), 0)
  const every = Math.max(1, Math.ceil((widest + TICK_GAP) / Math.max(band, 0.01)))

  return labels.flatMap((label, index) => (index % every === 0 ? [{ index, label }] : []))
}

const LEVELS: { [unit in TimeUnit]: readonly TickLevel[] } = {
  hour: ['hour', 'day', 'month', 'year'],
  day: ['day', 'month', 'year'],
  // The tick of a week is the day on which the week starts.
  week: ['day', 'month', 'year'],
  month: ['month', 'year'],
  quarter: ['quarter', 'year'],
  year: ['year'],
}

/** The steps for skipping within the hour unit. They align with midnight. */
const HOUR_STEPS = [1, 2, 3, 4, 6, 12]

function levelKey(time: number, level: TickLevel): number {
  const date = new Date(time)

  switch (level) {
    case 'hour':
      return time
    case 'day':
      return date.getFullYear() * 10_000 + date.getMonth() * 100 + date.getDate()
    case 'month':
      return date.getFullYear() * 100 + date.getMonth()
    case 'quarter':
      return date.getFullYear() * 10 + Math.floor(date.getMonth() / 3)
    default:
      return date.getFullYear()
  }
}

/**
 * If a tick is the start of a larger unit, it shows the label of the larger unit: midnight shows the date, and January
 * or Q1 (across several years) shows the year.
 */
function tickLabel(t: Messages, time: number, level: TickLevel, spansYears: boolean): string {
  const date = new Date(time)

  if (level === 'hour' && date.getHours() === 0) {
    return tickName(t, time, 'day')
  }

  if (spansYears && ((level === 'month' && date.getMonth() === 0) || (level === 'quarter' && date.getMonth() < 3))) {
    return tickName(t, time, 'year')
  }

  return tickName(t, time, level)
}

/**
 * Tick labels of a time axis. If hour, day and week units were labeled only where the month changes, a result with few
 * buckets (ten days in day units) would be left with a single label. So the finest level whose labels do not overlap is
 * chosen:
 *
 * 1. Going from the unit's own level to larger ones (day → month → year), use the first level at which a label at every
 *    change of that level does not overlap.
 * 2. If that level gives fewer than three labels and there is a finer level, label the finer level, skipping some.
 * 3. If no level fits, label the largest level, skipping some.
 *
 * The first bucket may not be the start of a level (the "Jun" of a result that starts on June 28). It is left out if it
 * overlaps the next label.
 */
export function timeTicks(t: Messages, categories: readonly ChartCategory[], unit: TimeUnit, band: number): BandTick[] {
  const times: number[] = []

  for (const category of categories) {
    if (category.label.kind === 'time') {
      times.push(category.label.time)
    }
  }

  if (times.length === 0) {
    return categoryTicks(t, categories, band)
  }

  const first = new Date(times[0] as number).getFullYear()
  const last = new Date(times[times.length - 1] as number).getFullYear()
  const spansYears = first !== last
  const levels = LEVELS[unit]

  const marksOf = (level: TickLevel): number[] => {
    const marks: number[] = []
    let previous = Number.NaN

    times.forEach((time, index) => {
      const key = levelKey(time, level)

      if (key !== previous) {
        marks.push(index)
        previous = key
      }
    })

    return marks
  }
  const labelsOf = (marks: readonly number[], level: TickLevel): BandTick[] =>
    marks.map((index) => ({ index, label: tickLabel(t, times[index] as number, level, spansYears) }))
  const widthOf = (ticks: readonly BandTick[]): number =>
    ticks.reduce((max, tick) => Math.max(max, textWidth(tick.label)), 0) + TICK_GAP
  /** Whether the labels, apart from the first one, do not overlap each other. */
  const fits = (ticks: readonly BandTick[]): boolean => {
    const width = widthOf(ticks)

    for (let at = 2; at < ticks.length; at += 1) {
      if (((ticks[at] as BandTick).index - (ticks[at - 1] as BandTick).index) * band < width) {
        return false
      }
    }

    return true
  }
  /** Labels a fine level, skipping some. */
  const thinned = (level: TickLevel): BandTick[] => {
    const all = labelsOf(marksOf(level), level)
    const need = Math.max(1, Math.ceil(widthOf(all) / Math.max(band, 0.01)))

    if (level === 'hour' && unit === 'hour') {
      const step = HOUR_STEPS.find((candidate) => candidate >= need)

      // If even twelve hours do not fit, only dates are shown.
      return step === undefined
        ? thinned('day')
        : all.filter((tick) => new Date(times[tick.index] as number).getHours() % step === 0)
    }

    // The gaps between level changes are uneven (months differ in their number of days). The narrowest gap decides how
    // many to skip.
    let gap = Number.POSITIVE_INFINITY

    for (let at = 2; at < all.length; at += 1) {
      gap = Math.min(gap, (all[at] as BandTick).index - (all[at - 1] as BandTick).index)
    }

    const every = Number.isFinite(gap) ? Math.max(1, Math.ceil(widthOf(all) / (gap * Math.max(band, 0.01)))) : 1

    return all.filter((_, at) => at % every === 0)
  }

  let chosen: BandTick[] | null = null

  for (let at = 0; at < levels.length; at += 1) {
    const level = levels[at] as TickLevel
    const ticks = labelsOf(marksOf(level), level)

    if (fits(ticks)) {
      // With fewer than three labels, labeling one level finer with skips is easier to read.
      chosen = ticks.length < 3 && at > 0 ? thinned(levels[at - 1] as TickLevel) : ticks
      break
    }
  }

  const ticks = chosen ?? thinned(levels[levels.length - 1] as TickLevel)
  const width = widthOf(ticks)

  // The first label is left out if it overlaps the next one.
  if (ticks.length > 1 && ((ticks[1] as BandTick).index - (ticks[0] as BandTick).index) * band < width) {
    ticks.shift()
  }

  // The "(no value)" category comes after the time buckets. It is labeled if it does not overlap the previous label.
  const emptyAt = categories.findIndex((category) => category.label.kind === 'empty')

  if (emptyAt >= 0) {
    const label = shorten(t.resultChart.emptyValue, 9)
    const previous = ticks[ticks.length - 1]

    if (
      previous === undefined ||
      (emptyAt - previous.index) * band >= (textWidth(label) + textWidth(previous.label)) / 2 + TICK_GAP
    ) {
      ticks.push({ index: emptyAt, label })
    }
  }

  return ticks
}

export type TimeTick = { time: number; label: string }

/**
 * Ticks of a continuous time axis (scatter: times that are not truncated into buckets). The positions are d3's time
 * ticks (nice intervals in the browser's time zone), and the labels use the level that fits the interval (`tickLabel`:
 * midnight is the date, January across several years is the year).
 */
export function continuousTimeTicks(t: Messages, lo: number, hi: number, count: number): TimeTick[] {
  if (!(hi > lo)) {
    return Number.isFinite(lo) ? [{ time: lo, label: tickName(t, lo, 'day') }] : []
  }

  const times = scaleTime()
    .domain([lo, hi])
    .ticks(Math.max(2, count))
    .map((date) => date.getTime())
  const step = times.length > 1 ? (times[1] as number) - (times[0] as number) : hi - lo
  const day = 86_400_000
  const level: TickLevel = step < day ? 'hour' : step < 28 * day ? 'day' : step < 365 * day ? 'month' : 'year'
  const spansYears = new Date(lo).getFullYear() !== new Date(hi).getFullYear()

  return times.map((time) => ({ time, label: tickLabel(t, time, level, spansYears) }))
}

// ---------------------------------------------------------------------------
// Bar shapes
// ---------------------------------------------------------------------------

export type BarEnd = 'up' | 'down' | 'right' | 'left'

/**
 * The path of one bar. Only the two corners at the value end are rounded (the base sits on the axis). `end` is the
 * direction in which the value end points.
 */
export function barPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  end: BarEnd = 'up',
): string {
  const across = end === 'up' || end === 'down' ? width : height
  const along = end === 'up' || end === 'down' ? height : width
  const r = Math.max(0, Math.min(radius, across / 2, along))
  // Sums and differences are rounded to one decimal too. Even adding one-decimal numbers leaves a tail like
  // `430.70000000000005`, which would be written as is into the saved SVG.
  const right = round(x + width)
  const bottom = round(y + height)
  const x1 = round(x + r)
  const x2 = round(right - r)
  const y1 = round(y + r)
  const y2 = round(bottom - r)

  switch (end) {
    case 'up':
      return `M${x},${bottom}V${y1}Q${x},${y} ${x1},${y}H${x2}Q${right},${y} ${right},${y1}V${bottom}Z`
    case 'down':
      return `M${x},${y}V${y2}Q${x},${bottom} ${x1},${bottom}H${x2}Q${right},${bottom} ${right},${y2}V${y}Z`
    case 'right':
      return `M${x},${y}H${x2}Q${right},${y} ${right},${y1}V${y2}Q${right},${bottom} ${x2},${bottom}H${x}Z`
    default:
      return `M${right},${y}H${x1}Q${x},${y} ${x},${y1}V${y2}Q${x},${bottom} ${x1},${bottom}H${right}Z`
  }
}

/** Rounds to one decimal, to keep SVG coordinates short. */
export function round(value: number): number {
  return Math.round(value * 10) / 10
}
