import {
  MAX_BAR_CATEGORIES,
  MAX_DONUT_SLICES,
  MAX_HISTOGRAM_BINS,
  MAX_SCATTER_POINTS,
  MAX_SERIES,
  MAX_SERIES_POINTS,
  MAX_TIME_BUCKETS,
  MAX_TIME_POINTS,
  canGroupRest,
} from './guard'
import type { ColumnProfile, TableProfile } from './profile'
import { TIME_UNITS } from './spec'
import type { Agg, ChartSpec, SpecValue, StackMode, TimeUnit } from './spec'
import { CELL_BOOLEAN, CELL_EMPTY, CELL_NUMBER, CELL_REFERENCE, CELL_STRING, columnOf } from './table'
import type { ChartTable, TableColumn } from './table'

// The aggregation step (2026-12-15, result charts): the table model and a ChartSpec → the values the renderer draws.
//
// Truncating to time units, grouping by (X, split), top N and "Other", histogram bins and point reduction (LTTB) all
// happen here. The renderer only draws the values it receives. ChartSpec is the intermediate representation, so the
// renderer can be replaced later.
//
// Rules:
//
// - **Time zone.** Time units are truncated in the browser's time zone. Weeks start on Monday.
// - **A time X is always in time order**, whatever the query's ordering. Buckets run from first to last without gaps.
//   The sum and count of an empty bucket are 0, and other aggregations have no value (the line breaks).
// - **Empty values.** An empty X goes into the "(no value)" category. An empty Y is not counted. If a cell has no value
//   at all, the line breaks and there is no bar.
// - **Values of another type** (not the majority type of the column) are not drawn, only counted (`notes.excluded`).
// - **Top N.** With many categories, only the N largest by value are kept. Sum, count, min and max group the rest into
//   "Other" (always last). Average, distinct count and no aggregation do not group it and only report how many were cut
//   (an average of averages and a sum of distinct counts would be wrong).
// - **The color of a series follows its value.** Series are ranked by the sum of the first value column (or by the row
//   count if there is none), and the rank stays the same when the chart type, time unit or sort changes.
// - Integers beyond 2^53 are approximate only for drawing. When a cell is exactly one original value (no aggregation),
//   the original text goes along with it (`exact`).
//
// This file is pure functions that know nothing of the DOM or storage. It does not produce text (translated category
// names, date formats). The display side makes it from `CategoryLabel` and `SeriesLabel`.

// ---------------------------------------------------------------------------
// Time units
// ---------------------------------------------------------------------------

/** Start of the bucket that contains this time (browser time zone). Weeks start on Monday. */
export function bucketStart(time: number, unit: TimeUnit): number {
  const date = new Date(time)
  const year = date.getFullYear()
  const month = date.getMonth()

  switch (unit) {
    case 'hour':
      return new Date(year, month, date.getDate(), date.getHours()).getTime()
    case 'day':
      return new Date(year, month, date.getDate()).getTime()
    case 'week':
      return new Date(year, month, date.getDate() - ((date.getDay() + 6) % 7)).getTime()
    case 'month':
      return new Date(year, month, 1).getTime()
    case 'quarter':
      return new Date(year, Math.floor(month / 3) * 3, 1).getTime()
    default:
      return new Date(year, 0, 1).getTime()
  }
}

/** Start of a bucket → start of the next bucket. */
export function nextBucket(start: number, unit: TimeUnit): number {
  const date = new Date(start)
  const year = date.getFullYear()
  const month = date.getMonth()
  const day = date.getDate()

  switch (unit) {
    case 'hour':
      // Moves forward even on the day when daylight saving time sets the clock back: it adds an hour to the instant,
      // not to the wall clock, and aligns to the start of that bucket.
      return Math.max(start + 1, bucketStart(start + 3_600_000, 'hour'))
    case 'day':
      return new Date(year, month, day + 1).getTime()
    case 'week':
      return new Date(year, month, day + 7).getTime()
    case 'month':
      return new Date(year, month + 1, 1).getTime()
    case 'quarter':
      return new Date(year, month + 3, 1).getTime()
    default:
      return new Date(year + 1, 0, 1).getTime()
  }
}

/**
 * Number of buckets between two times (both ends included). An estimate for choosing the unit (it ignores the hour of
 * daylight saving time).
 */
export function bucketSpan(min: number, max: number, unit: TimeUnit): number {
  if (!(max >= min)) {
    return 0
  }

  const from = new Date(bucketStart(min, unit))
  const to = new Date(bucketStart(max, unit))
  const months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth())

  switch (unit) {
    case 'hour':
      return Math.round((to.getTime() - from.getTime()) / 3_600_000) + 1
    case 'day':
      return Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1
    case 'week':
      return Math.round((to.getTime() - from.getTime()) / (7 * 86_400_000)) + 1
    case 'month':
      return months + 1
    case 'quarter':
      return Math.round(months / 3) + 1
    default:
      return to.getFullYear() - from.getFullYear() + 1
  }
}

/**
 * The filled ratio an automatic unit needs: of the buckets from first to last, at least this share must contain a
 * value.
 */
const MIN_FILLED_BUCKETS = 0.5

/**
 * The automatic unit of a time column: the **smallest unit** that meets both of these.
 *
 * 1. **Number of points.** There are at most 500 continuous buckets from first to last.
 * 2. **Density.** At least half of those buckets have a value. With rule 1 alone, every result shorter than about
 *    twenty days would get the hour unit: 24 rows over six days were scattered among 126 empty buckets, and the line of
 *    sums dropped to 0 after every point (observed in the real console, 2026-12-15). An aggregated result with one
 *    point per month gets the month unit for the same reason (with days, twelve points would sit among 365 empty
 *    buckets). Whether times are aligned to unit boundaries is not checked (the start of a month truncated in UTC by
 *    Firestore is not 00:00 on the 1st in this browser's time zone).
 *
 * If no unit meets both (a sparse result over several years), it is the largest unit, which has the fewest empty
 * buckets.
 *
 * Even with few distinct times, some unit is always used: the time unit setting has no "None", and rule 2 avoids units
 * that leave mostly empty buckets in a result with few points.
 */
export function autoTimeUnit(profile: ColumnProfile): TimeUnit {
  const cached = autoUnits.get(profile)

  if (cached !== undefined) {
    return cached
  }

  const unit = computeAutoTimeUnit(profile)

  autoUnits.set(profile, unit)

  return unit
}

/** Chosen only once per column, because checking the density scans the values. */
const autoUnits = new WeakMap<ColumnProfile, TimeUnit>()

function computeAutoTimeUnit(profile: ColumnProfile): TimeUnit {
  const { times, min, max } = profile

  if (times === null || min === null || max === null) {
    return 'day'
  }

  // Each time is looked at only once. Distinct times are enough to count buckets.
  let distinct: number[] | null = null

  for (const unit of TIME_UNITS) {
    const span = bucketSpan(min, max, unit)

    if (span > MAX_TIME_POINTS) {
      continue
    }

    // Filled buckets cannot outnumber distinct times, so this falls short without scanning.
    if (profile.distinct < span * MIN_FILLED_BUCKETS) {
      continue
    }

    if (distinct === null) {
      const seen = new Set<number>()

      for (let row = 0; row < times.length; row += 1) {
        const time = times[row] as number

        if (!Number.isNaN(time)) {
          seen.add(time)
        }
      }

      distinct = [...seen]
    }

    const buckets = new Set<number>()

    for (const time of distinct) {
      buckets.add(bucketStart(time, unit))
    }

    if (buckets.size >= span * MIN_FILLED_BUCKETS) {
      return unit
    }
  }

  return TIME_UNITS[TIME_UNITS.length - 1] as TimeUnit
}

/** Moves up to a larger unit when this unit would make too many buckets (`MAX_TIME_BUCKETS`). */
export function safeTimeUnit(profile: ColumnProfile, unit: TimeUnit): TimeUnit {
  const { min, max } = profile

  if (min === null || max === null) {
    return unit
  }

  let index = TIME_UNITS.indexOf(unit)

  while (index < TIME_UNITS.length - 1 && bucketSpan(min, max, TIME_UNITS[index] as TimeUnit) > MAX_TIME_BUCKETS) {
    index += 1
  }

  return TIME_UNITS[index] as TimeUnit
}

// ---------------------------------------------------------------------------
// Reading columns
// ---------------------------------------------------------------------------

/**
 * One category value: a string is that category, null is an empty value ("(no value)"), and undefined means another
 * type, so the row is left out.
 */
type CategoryReader = (row: number) => string | null | undefined

function categoryReader(column: TableColumn, profile: ColumnProfile): CategoryReader {
  const { types, values, exact } = column
  const wanted =
    profile.kind === 'number'
      ? CELL_NUMBER
      : profile.kind === 'boolean'
        ? CELL_BOOLEAN
        : profile.kind === 'reference'
          ? CELL_REFERENCE
          : CELL_STRING

  return (row) => {
    const type = types[row]

    if (type === CELL_EMPTY) {
      return null
    }

    if (type !== wanted) {
      return undefined
    }

    if (type === CELL_NUMBER) {
      return exact?.get(row) ?? String(values[row])
    }

    return String(values[row])
  }
}

/** One time value: milliseconds, null for an empty value, undefined for another type. */
type TimeReader = (row: number) => number | null | undefined

function timeReader(column: TableColumn, profile: ColumnProfile): TimeReader {
  const times = profile.times as Float64Array
  const { types } = column

  return (row) => {
    const time = times[row] as number

    if (!Number.isNaN(time)) {
      return time
    }

    return types[row] === CELL_EMPTY ? null : undefined
  }
}

/** One number. NaN if it is not a number (an empty value or another type). */
type NumberReader = (row: number) => number

function numberReader(column: TableColumn | null): NumberReader {
  if (column === null) {
    return () => Number.NaN
  }

  const { types, values } = column

  return (row) => (types[row] === CELL_NUMBER ? (values[row] as number) : Number.NaN)
}

// ---------------------------------------------------------------------------
// Accumulators
// ---------------------------------------------------------------------------

/** The aggregation of one cell: collects one value (Y) with its aggregation. */
type Accumulator = {
  /** Adds one row. */
  add(row: number): void
  /** The aggregated value of the cell. null if no number was added (a sum or a count is then 0). */
  value(): number | null
  /** The original text when the cell is exactly one original value (an integer beyond 2^53). Otherwise null. */
  exact(): string | null
}

/** Reads one value (Y) and creates its accumulators. */
type ValueSource = {
  spec: SpecValue
  create(): Accumulator
}

function valueSource(table: ChartTable, value: SpecValue): ValueSource {
  const column = value.column === null ? null : columnOf(table, value.column)
  const read = numberReader(column)
  const { agg } = value

  // Row count: a value without a column (`column: null`) counts rows, whatever they are grouped by.
  if (column === null) {
    return {
      spec: value,
      create: () => {
        let count = 0

        return {
          add: () => {
            count += 1
          },
          value: () => count,
          exact: () => null,
        }
      },
    }
  }

  if (agg === 'count') {
    return {
      spec: value,
      create: () => {
        let count = 0

        return {
          add: (row) => {
            if (column.types[row] !== CELL_EMPTY) {
              count += 1
            }
          },
          value: () => count,
          exact: () => null,
        }
      },
    }
  }

  if (agg === 'count_distinct') {
    return {
      spec: value,
      create: () => {
        const seen = new Set<unknown>()

        return {
          add: (row) => {
            if (column.types[row] !== CELL_EMPTY) {
              seen.add(column.exact?.get(row) ?? column.values[row])
            }
          },
          value: () => seen.size,
          exact: () => null,
        }
      },
    }
  }

  return {
    spec: value,
    create: () => {
      let count = 0
      let sum = 0
      let min = Number.POSITIVE_INFINITY
      let max = Number.NEGATIVE_INFINITY
      let first = Number.NaN
      let firstRow = -1

      return {
        add: (row) => {
          const number = read(row)

          if (Number.isNaN(number)) {
            return
          }

          if (count === 0) {
            first = number
            firstRow = row
          }

          count += 1
          sum += number

          if (number < min) {
            min = number
          }

          if (number > max) {
            max = number
          }
        },
        value: () => {
          if (count === 0) {
            // The sum of an empty cell is 0 (nothing fell into that bucket). Other aggregations have no value.
            return agg === 'sum' ? 0 : null
          }

          switch (agg) {
            case 'avg':
              return sum / count
            case 'min':
              return min
            case 'max':
              return max
            case 'none':
              // No aggregation: assumes one value per cell. If there are several, they are added up (without grouping
              // they could not be drawn).
              return count === 1 ? first : sum
            default:
              return sum
          }
        },
        exact: () => (count === 1 && agg !== 'avg' ? (column.exact?.get(firstRow) ?? null) : null),
      }
    },
  }
}

/** Whether this aggregation is 0 in an empty cell (sum, count). Otherwise it has no value. */
function emptyValue(value: SpecValue): number | null {
  return value.column === null || value.agg === 'count' || value.agg === 'count_distinct' || value.agg === 'sum'
    ? 0
    : null
}

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

/** The name of a category. The display side produces the text. */
export type CategoryLabel =
  | { kind: 'text'; text: string }
  | { kind: 'time'; time: number }
  /** One value column is the category (bars without X, with the column names as categories). */
  | { kind: 'value'; value: SpecValue }
  /** The rows whose X is empty: "(no value)". */
  | { kind: 'empty' }
  /** Everything outside the top N, grouped: "Other". */
  | { kind: 'other' }

/** The name of a series. */
export type SeriesLabel =
  /** One value column (without a split): "Sum of amount", or "Count" for a row count. */
  | { kind: 'value'; value: SpecValue }
  | { kind: 'text'; text: string }
  | { kind: 'empty' }
  | { kind: 'other' }
  /** A single series without a name (bars without X). */
  | { kind: 'none' }

export type TopNote = {
  /** What was reduced: categories (X) or series (split). */
  of: 'category' | 'series'
  shown: number
  rest: number
  /** Whether the rest was grouped into "Other". If not, it was left out. */
  grouped: boolean
}

export type ChartNotes = {
  tops: TopNote[]
  /** Reduced to this many points per series (LTTB). null if not reduced. */
  downsampledTo: number | null
  /** Sampled down to this many points (scatter). null if not sampled. */
  sampledTo: number | null
  /** Number of values not drawn because they are of another type. */
  excluded: number
  /** Number of negative slices left out of a donut. */
  negatives: number
  /**
   * Position (in `categories`) of the end bucket that is only partly filled because limit cut it off. null if there is
   * none.
   */
  partialIndex: number | null
}

export type ChartCategory = { key: string; label: CategoryLabel }

export type ChartSeries = {
  key: string
  label: SeriesLabel
  /** The series color slot (0–7). "Other" is -1. */
  color: number
  /** The value for each category. null if there is no value. */
  values: (number | null)[]
  /** The original text for each category (cells that show an integer beyond 2^53 as is). null if there are none. */
  exact: (string | null)[] | null
}

export type XYData = {
  kind: 'xy'
  type: 'bar' | 'line' | 'area'
  /** If `column` is null, these are bars without X, and the categories are the value columns. */
  x: { column: string | null; isTime: boolean; unit: TimeUnit | null }
  categories: ChartCategory[]
  series: ChartSeries[]
  /** The split column. null if there is none (the series are then the value columns). */
  splitBy: string | null
  stack: StackMode
  notes: ChartNotes
}

export type DonutData = {
  kind: 'donut'
  /** The column that divides the slices. null if there is none (a single slice). */
  field: string | null
  value: SpecValue
  parts: { key: string; label: CategoryLabel; color: number; value: number }[]
  total: number
  notes: ChartNotes
}

export type ScatterData = {
  kind: 'scatter'
  x: { column: string; type: 'number' | 'time' | 'category'; categories: ChartCategory[] }
  y: { column: string }
  /** For each point: X (a number, milliseconds or a category position), Y, and the series position. */
  xs: Float64Array
  ys: Float64Array
  groups: Uint16Array
  series: { key: string; label: SeriesLabel; color: number }[]
  splitBy: string | null
  notes: ChartNotes
}

export type KpiData = {
  kind: 'kpi'
  items: { value: SpecValue; number: number | null; exact: string | null }[]
  notes: ChartNotes
}

export type HistogramData = {
  kind: 'histogram'
  column: string
  /** Start of the first bin, and the bin width. */
  start: number
  step: number
  counts: number[]
  notes: ChartNotes
}

/** Nothing to draw: "No fields to chart". */
export type EmptyData = { kind: 'empty'; notes: ChartNotes }

export type ChartData = XYData | DonutData | ScatterData | KpiData | HistogramData | EmptyData

/**
 * What the query tells us: limit and ordering (the query builder has the query in the URL; for the query editor it is
 * unknown).
 */
export type QueryShape = {
  /** The first ordering field and its direction. null if there is none. */
  orderBy: { field: string; direction: 'asc' | 'desc' } | null
  /** The query's limit. null if there is none. */
  limit: number | null
  /** The result is already aggregated (an aggregation stage in the query editor). */
  isAggregated: boolean
}

export const NO_QUERY_SHAPE: QueryShape = { orderBy: null, limit: null, isAggregated: false }

export type ChartInput = {
  table: ChartTable
  profile: TableProfile
  query: QueryShape
}

function emptyNotes(): ChartNotes {
  return { tops: [], downsampledTo: null, sampledTo: null, excluded: 0, negatives: 0, partialIndex: null }
}

const OTHER_KEY = '\u0000other'
const EMPTY_KEY = '\u0000empty'
const SINGLE_KEY = '\u0000one'

function labelOfKey(key: string): CategoryLabel {
  return key === OTHER_KEY ? { kind: 'other' } : key === EMPTY_KEY ? { kind: 'empty' } : { kind: 'text', text: key }
}

function seriesLabelOfKey(key: string): SeriesLabel {
  return key === OTHER_KEY ? { kind: 'other' } : key === EMPTY_KEY ? { kind: 'empty' } : { kind: 'text', text: key }
}

/** Whether the column of this value is a ratio measure. Adding ratios up in a group gives a wrong value. */
function isRatioValue(profile: TableProfile, value: SpecValue): boolean {
  return value.column !== null && profile.byKey.get(value.column)?.semantic === 'ratio'
}

/** Adds up the number of "values of another type" in the columns used. */
function excludedOf(profile: TableProfile, columns: (string | null | undefined)[]): number {
  let total = 0

  for (const key of new Set(columns)) {
    if (typeof key === 'string') {
      total += profile.byKey.get(key)?.excluded ?? 0
    }
  }

  return total
}

// ---------------------------------------------------------------------------
// Are there duplicates in (X, split)? Choosing the aggregation automatically
// ---------------------------------------------------------------------------

/**
 * Whether any (X, split) combination occurs more than once. If none does, the result is taken as already aggregated and
 * is not grouped. A time X is compared by its bucket in the given unit.
 * Returns at the first duplicate. For document results that are not aggregated, that is usually within the first few
 * rows.
 */
export function hasDuplicateCells(
  input: ChartInput,
  x: { column: string; timeUnit?: TimeUnit } | null,
  seriesColumn: string | null,
): boolean {
  const { table, profile } = input
  const xColumn = x === null ? null : columnOf(table, x.column)
  const xProfile = x === null ? null : (profile.byKey.get(x.column) ?? null)
  const sColumn = seriesColumn === null ? null : columnOf(table, seriesColumn)
  const sProfile = seriesColumn === null ? null : (profile.byKey.get(seriesColumn) ?? null)

  if (xColumn === null || xProfile === null) {
    // Without X, all rows are one cell.
    return table.rowCount > 1
  }

  const isTime = xProfile.times !== null
  const unit = isTime ? safeTimeUnit(xProfile, x?.timeUnit ?? autoTimeUnit(xProfile)) : null
  const readTime = isTime ? timeReader(xColumn, xProfile) : null
  const readCategory = isTime ? null : categoryReader(xColumn, xProfile)
  const readSeries = sColumn !== null && sProfile !== null ? categoryReader(sColumn, sProfile) : null
  const seen = new Set<string>()

  for (let row = 0; row < table.rowCount; row += 1) {
    let key: string

    if (readTime !== null && unit !== null) {
      const time = readTime(row)

      if (time === undefined) {
        continue
      }

      key = time === null ? EMPTY_KEY : String(bucketStart(time, unit))
    } else {
      const category = (readCategory as CategoryReader)(row)

      if (category === undefined) {
        continue
      }

      key = category ?? EMPTY_KEY
    }

    if (readSeries !== null) {
      const series = readSeries(row)

      if (series === undefined) {
        continue
      }

      key = `${key}\u0001${series ?? EMPTY_KEY}`
    }

    if (seen.has(key)) {
      return true
    }

    seen.add(key)
  }

  return false
}

// ---------------------------------------------------------------------------
// Series ranking: the color follows the value
// ---------------------------------------------------------------------------

/**
 * The values of the split column, largest first, compared by the sum of the first value column (or by the row count if
 * there is no value column). An empty value is `EMPTY_KEY`. The order does not depend on chart type, unit or sort, so
 * the series keep their colors.
 */
function rankSeries(input: ChartInput, seriesColumn: string, valueColumn: string | null): string[] {
  const { table, profile } = input
  const column = columnOf(table, seriesColumn)
  const columnProfile = profile.byKey.get(seriesColumn)

  if (column === null || columnProfile === undefined) {
    return []
  }

  const read = categoryReader(column, columnProfile)
  const readValue = numberReader(valueColumn === null ? null : columnOf(table, valueColumn))
  const totals = new Map<string, number>()

  for (let row = 0; row < table.rowCount; row += 1) {
    const category = read(row)

    if (category === undefined) {
      continue
    }

    const key = category ?? EMPTY_KEY
    const value = valueColumn === null ? 1 : readValue(row)

    totals.set(key, (totals.get(key) ?? 0) + (Number.isNaN(value) ? 0 : Math.abs(value)))
  }

  return [...totals.entries()].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0])).map(([key]) => key)
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true })
}

// ---------------------------------------------------------------------------
// Bars, lines and areas
// ---------------------------------------------------------------------------

/**
 * Bars without X: one bar per value column, with the column names as categories (compares a group of numbers in a
 * single-row result).
 */
function aggregateValueBars(spec: ChartSpec, input: ChartInput): ChartData {
  const { table, profile } = input
  const notes = emptyNotes()

  if (spec.y.length === 0) {
    return { kind: 'empty', notes }
  }

  notes.excluded = excludedOf(
    profile,
    spec.y.map((value) => value.column),
  )

  const bars = spec.y.map((value, index) => {
    const cell = valueSource(table, value).create()

    for (let row = 0; row < table.rowCount; row += 1) {
      cell.add(row)
    }

    return { index, value, number: cell.value(), exact: cell.exact() }
  })
  const byValue = (a: (typeof bars)[number], b: (typeof bars)[number]): number =>
    (a.number ?? Number.NEGATIVE_INFINITY) - (b.number ?? Number.NEGATIVE_INFINITY) || a.index - b.index

  // X order is the order of the columns.
  if (spec.sort === 'x_desc') {
    bars.reverse()
  } else if (spec.sort === 'y_asc') {
    bars.sort(byValue)
  } else if (spec.sort === 'y_desc') {
    bars.sort((a, b) => byValue(b, a))
  }

  const exact = bars.map((bar) => bar.exact)

  return {
    kind: 'xy',
    type: 'bar',
    x: { column: null, isTime: false, unit: null },
    categories: bars.map((bar) => ({ key: `${SINGLE_KEY}${bar.index}`, label: { kind: 'value', value: bar.value } })),
    series: [
      {
        key: SINGLE_KEY,
        label: { kind: 'none' },
        color: 0,
        values: bars.map((bar) => bar.number),
        exact: exact.some((text) => text !== null) ? exact : null,
      },
    ],
    splitBy: null,
    stack: 'none',
    notes,
  }
}

function aggregateXY(spec: ChartSpec, input: ChartInput, type: 'bar' | 'line' | 'area'): ChartData {
  const { table, profile, query } = input
  const notes = emptyNotes()
  const xSpec = spec.x

  if (xSpec === undefined && type === 'bar') {
    return aggregateValueBars(spec, input)
  }

  const xColumn = xSpec === undefined ? null : columnOf(table, xSpec.column)
  const xProfile = xSpec === undefined ? null : (profile.byKey.get(xSpec.column) ?? null)

  if (
    xSpec === undefined ||
    xColumn === null ||
    xProfile === null ||
    xProfile.kind === 'unused' ||
    spec.y.length === 0
  ) {
    return { kind: 'empty', notes }
  }

  const isTime = xProfile.times !== null
  const unit = isTime ? safeTimeUnit(xProfile, xSpec.timeUnit ?? autoTimeUnit(xProfile)) : null
  const seriesProfile = spec.series === undefined ? null : (profile.byKey.get(spec.series.column) ?? null)
  const seriesColumn = spec.series === undefined ? null : columnOf(table, spec.series.column)
  const isSplit =
    spec.series !== undefined &&
    seriesColumn !== null &&
    seriesProfile !== null &&
    seriesProfile.kind !== 'unused' &&
    spec.series.column !== xSpec.column
  // With a split, there is only the first value column (the series are the values of the split). Without one, each
  // value column is a series.
  const values = isSplit ? spec.y.slice(0, 1) : spec.y
  const sources = values.map((value) => valueSource(table, value))
  const first = values[0] as SpecValue

  notes.excluded = excludedOf(profile, [
    xSpec.column,
    isSplit ? spec.series?.column : null,
    ...values.map((value) => value.column),
  ])

  // Series: with a split, the top N by rank, with the rest grouped into "Other" (when the aggregation can be grouped)
  // or dropped.
  const seriesKeys: string[] = []
  const seriesIndex = new Map<string, number>()
  let otherSeries = -1
  let readSeries: CategoryReader | null = null

  if (isSplit && spec.series !== undefined && seriesColumn !== null && seriesProfile !== null) {
    const ranked = rankSeries(input, spec.series.column, first.column)
    const top = Math.max(1, Math.min(spec.series.topN, ranked.length))

    readSeries = categoryReader(seriesColumn, seriesProfile)
    ranked.slice(0, top).forEach((key) => {
      seriesIndex.set(key, seriesKeys.length)
      seriesKeys.push(key)
    })

    if (ranked.length > top) {
      const grouped = canGroupRest(first.column === null ? 'count' : first.agg, isRatioValue(profile, first))

      notes.tops.push({ of: 'series', shown: top, rest: ranked.length - top, grouped })

      if (grouped) {
        otherSeries = seriesKeys.length
        seriesKeys.push(OTHER_KEY)
      }
    }
  } else {
    values.forEach((_, index) => {
      seriesKeys.push(values.length === 1 ? SINGLE_KEY : `${SINGLE_KEY}${index}`)
    })
  }

  const seriesOf = (row: number): number => {
    if (readSeries === null) {
      return 0
    }

    const category = readSeries(row)

    if (category === undefined) {
      return -1
    }

    return seriesIndex.get(category ?? EMPTY_KEY) ?? otherSeries
  }

  // Categories: continuous buckets for time, otherwise the values.
  const categories: ChartCategory[] = []
  let categoryOf: (row: number) => number

  if (isTime && unit !== null) {
    const readTime = timeReader(xColumn, xProfile)
    const index = new Map<number, number>()
    let emptyIndex = -1

    if (xProfile.min !== null && xProfile.max !== null) {
      const last = bucketStart(xProfile.max, unit)

      for (let start = bucketStart(xProfile.min, unit); start <= last; start = nextBucket(start, unit)) {
        index.set(start, categories.length)
        categories.push({ key: String(start), label: { kind: 'time', time: start } })
      }
    }

    categoryOf = (row) => {
      const time = readTime(row)

      if (time === undefined) {
        return -1
      }

      if (time === null) {
        if (emptyIndex < 0) {
          emptyIndex = categories.length
          categories.push({ key: EMPTY_KEY, label: { kind: 'empty' } })
        }

        return emptyIndex
      }

      return index.get(bucketStart(time, unit)) ?? -1
    }
  } else {
    const readCategory = categoryReader(xColumn, xProfile)
    const index = new Map<string, number>()

    categoryOf = (row) => {
      const category = readCategory(row)

      if (category === undefined) {
        return -1
      }

      const key = category ?? EMPTY_KEY
      let at = index.get(key)

      if (at === undefined) {
        at = categories.length
        index.set(key, at)
        categories.push({ key, label: labelOfKey(key) })
      }

      return at
    }
  }

  // One pass collects every cell. With several value columns (no split), the series are the value columns.
  const cells: (Accumulator | undefined)[][] = []
  const cellOf = (category: number, series: number): Accumulator => {
    let row = cells[category]

    if (row === undefined) {
      row = []
      cells[category] = row
    }

    let cell = row[series]

    if (cell === undefined) {
      cell = (sources[isSplit ? 0 : series] as ValueSource).create()
      row[series] = cell
    }

    return cell
  }

  for (let row = 0; row < table.rowCount; row += 1) {
    const category = categoryOf(row)

    if (category < 0) {
      continue
    }

    if (isSplit) {
      const series = seriesOf(row)

      if (series >= 0) {
        cellOf(category, series).add(row)
      }
    } else {
      for (let series = 0; series < sources.length; series += 1) {
        cellOf(category, series).add(row)
      }
    }
  }

  const valueAt = (category: number, series: number): number | null => {
    const cell = cells[category]?.[series]

    return cell === undefined ? emptyValue(isSplit ? first : (values[series] as SpecValue)) : cell.value()
  }

  // Category order and top N. Time is always in time order and is not reduced.
  let order = categories.map((_, index) => index)

  if (!isTime) {
    const weight = (category: number): number => {
      let total = 0
      let hasValue = false

      for (let series = 0; series < seriesKeys.length; series += 1) {
        const value = valueAt(category, series)

        if (value !== null) {
          total += value
          hasValue = true
        }
      }

      return hasValue ? total : Number.NEGATIVE_INFINITY
    }
    const weights = order.map(weight)
    const top = spec.limit?.topN ?? (type === 'bar' ? MAX_BAR_CATEGORIES : null)
    let otherOf: number[] = []

    if (top !== null && order.length > top) {
      const byWeight = [...order].sort((a, b) => (weights[b] as number) - (weights[a] as number))
      const kept = new Set(byWeight.slice(0, top))
      // With several value columns, nothing is grouped if even one of them cannot be.
      const grouped =
        (spec.limit?.groupRest ?? true) &&
        values.every((value) => canGroupRest(value.column === null ? 'count' : value.agg, isRatioValue(profile, value)))

      notes.tops.push({ of: 'category', shown: top, rest: order.length - top, grouped })
      otherOf = grouped ? order.filter((category) => !kept.has(category)) : []
      order = order.filter((category) => kept.has(category))
    }

    const ordinal = xProfile.ordinal
    const byLabel = (a: number, b: number): number => {
      const left = categories[a] as ChartCategory
      const right = categories[b] as ChartCategory

      // In name order, the empty value comes last.
      if (left.key === EMPTY_KEY || right.key === EMPTY_KEY) {
        return left.key === right.key ? 0 : left.key === EMPTY_KEY ? 1 : -1
      }

      if (ordinal !== null) {
        return (ordinal.get(left.key) ?? 0) - (ordinal.get(right.key) ?? 0)
      }

      return compareText(left.key, right.key)
    }
    // Ordinal categories (weekday, month, quarter) keep their own order instead of being sorted by value.
    const sort = ordinal !== null && (spec.sort === 'y_asc' || spec.sort === 'y_desc') ? 'x_asc' : spec.sort

    order.sort(
      sort === 'x_asc'
        ? byLabel
        : sort === 'x_desc'
          ? (a, b) => byLabel(b, a)
          : sort === 'y_asc'
            ? (a, b) => (weights[a] as number) - (weights[b] as number) || byLabel(a, b)
            : (a, b) => (weights[b] as number) - (weights[a] as number) || byLabel(a, b),
    )

    // "Other" is always last. The cells of the grouped categories are merged (sums and counts are added, min and max
    // are the min and max among them).
    if (otherOf.length > 0) {
      const at = categories.length
      const agg = first.column === null ? 'count' : first.agg

      categories.push({ key: OTHER_KEY, label: { kind: 'other' } })
      cells[at] = []

      for (let series = 0; series < seriesKeys.length; series += 1) {
        const seriesAgg = isSplit
          ? agg
          : (values[series] as SpecValue).column === null
            ? 'count'
            : (values[series] as SpecValue).agg
        let merged: number | null = null

        for (const category of otherOf) {
          const value = valueAt(category, series)

          if (value === null) {
            continue
          }

          merged =
            merged === null
              ? value
              : seriesAgg === 'min'
                ? Math.min(merged, value)
                : seriesAgg === 'max'
                  ? Math.max(merged, value)
                  : merged + value
        }

        const constant = merged
        const row = cells[at] as (Accumulator | undefined)[]

        row[series] = { add: () => {}, value: () => constant, exact: () => null }
      }

      order.push(at)
    }
  }

  let orderedCategories = order.map((index) => categories[index] as ChartCategory)
  let series: ChartSeries[] = seriesKeys.map((key, at) => {
    const seriesValues = order.map((category) => valueAt(category, at))
    const exact = order.map((category) => cells[category]?.[at]?.exact() ?? null)

    return {
      key,
      label: isSplit ? seriesLabelOfKey(key) : { kind: 'value', value: values[at] as SpecValue },
      color: key === OTHER_KEY ? -1 : at,
      values: seriesValues,
      exact: exact.some((text) => text !== null) ? exact : null,
    }
  })

  // If a line or area has more points than the limit per series, it is reduced. Points are chosen by the shape of the
  // total (the sum of all series' values), so that every series keeps the same positions.
  if (type !== 'bar' && orderedCategories.length > MAX_SERIES_POINTS) {
    const totals = orderedCategories.map((_, index) => series.reduce((sum, item) => sum + (item.values[index] ?? 0), 0))
    const keep = lttbIndexes(totals, MAX_SERIES_POINTS)

    orderedCategories = keep.map((index) => orderedCategories[index] as ChartCategory)
    series = series.map((item) => ({
      ...item,
      values: keep.map((index) => item.values[index] ?? null),
      exact: item.exact === null ? null : keep.map((index) => item.exact?.[index] ?? null),
    }))
    notes.downsampledTo = MAX_SERIES_POINTS
  }

  // If limit was reached and X is the ordering field, the end bucket on the cut-off side holds only part of its values.
  if (
    isTime &&
    query.limit !== null &&
    table.rowCount >= query.limit &&
    query.orderBy !== null &&
    query.orderBy.field === xSpec.column
  ) {
    // The cut-off side is the earliest bucket for descending order and the latest for ascending. The "(no value)"
    // category is not a time bucket.
    const buckets = orderedCategories.filter((category) => category.label.kind === 'time').length

    if (buckets > 1) {
      notes.partialIndex = query.orderBy.direction === 'desc' ? 0 : buckets - 1
    }
  }

  return {
    kind: 'xy',
    type,
    x: { column: xSpec.column, isTime, unit },
    categories: orderedCategories,
    series,
    splitBy: isSplit ? (spec.series?.column ?? null) : null,
    // A single series has nothing to stack. Lines are not stacked: a stacked line would be read as its own value (for
    // stacking, use an area).
    stack: series.length > 1 && type !== 'line' ? spec.stack : 'none',
    notes,
  }
}

/**
 * LTTB (Largest-Triangle-Three-Buckets): chooses `threshold` positions while keeping the shape of the line. Returns the
 * positions in ascending order.
 *
 * @internal Exported for tests only.
 */
export function lttbIndexes(values: readonly number[], threshold: number): number[] {
  const length = values.length

  if (threshold >= length || threshold < 3) {
    return values.map((_, index) => index)
  }

  const picked: number[] = [0]
  const every = (length - 2) / (threshold - 2)
  let previous = 0

  for (let bucket = 0; bucket < threshold - 2; bucket += 1) {
    const rangeStart = Math.floor(bucket * every) + 1
    const rangeEnd = Math.min(Math.floor((bucket + 1) * every) + 1, length - 1)
    const nextStart = rangeEnd
    const nextEnd = Math.min(Math.floor((bucket + 2) * every) + 1, length)
    let averageX = 0
    let averageY = 0

    for (let index = nextStart; index < nextEnd; index += 1) {
      averageX += index
      averageY += values[index] as number
    }

    const nextCount = Math.max(1, nextEnd - nextStart)

    averageX /= nextCount
    averageY /= nextCount

    let best = rangeStart
    let bestArea = -1
    const previousY = values[previous] as number

    for (let index = rangeStart; index < rangeEnd; index += 1) {
      const area = Math.abs(
        (previous - averageX) * ((values[index] as number) - previousY) - (previous - index) * (averageY - previousY),
      )

      if (area > bestArea) {
        bestArea = area
        best = index
      }
    }

    picked.push(best)
    previous = best
  }

  picked.push(length - 1)

  return picked
}

// ---------------------------------------------------------------------------
// Donut
// ---------------------------------------------------------------------------

function aggregateDonut(spec: ChartSpec, input: ChartInput): ChartData {
  const { table, profile } = input
  const notes = emptyNotes()
  const value = spec.y[0]

  if (value === undefined) {
    return { kind: 'empty', notes }
  }

  const xProfile = spec.x === undefined ? null : (profile.byKey.get(spec.x.column) ?? null)
  // Slices are divided by the split column. Without a split, by X (when it is not time).
  const field =
    spec.series !== undefined &&
    profile.byKey.get(spec.series.column)?.kind !== 'unused' &&
    columnOf(table, spec.series.column) !== null
      ? spec.series.column
      : spec.x !== undefined && xProfile !== null && xProfile.times === null && xProfile.kind !== 'unused'
        ? spec.x.column
        : null
  const source = valueSource(table, value)

  notes.excluded = excludedOf(profile, [field, value.column])

  if (field === null) {
    const all = source.create()

    for (let row = 0; row < table.rowCount; row += 1) {
      all.add(row)
    }

    const total = all.value() ?? 0

    return {
      kind: 'donut',
      field: null,
      value,
      // A single slice, named after its value ("Count", "Sum of amount"). It is not left as an empty string, because an
      // empty string is a value (labels.ts writes it as `""`).
      parts: total > 0 ? [{ key: SINGLE_KEY, label: { kind: 'value', value }, color: 0, value: total }] : [],
      total: Math.max(0, total),
      notes,
    }
  }

  const column = columnOf(table, field) as TableColumn
  const read = categoryReader(column, profile.byKey.get(field) as ColumnProfile)
  const groups = new Map<string, Accumulator>()

  for (let row = 0; row < table.rowCount; row += 1) {
    const category = read(row)

    if (category === undefined) {
      continue
    }

    const key = category ?? EMPTY_KEY
    let group = groups.get(key)

    if (group === undefined) {
      group = source.create()
      groups.set(key, group)
    }

    group.add(row)
  }

  // The color follows the value: the same ranking as the series of bars and lines.
  const rank = new Map(rankSeries(input, field, value.column).map((key, index) => [key, index]))
  let parts = [...groups.entries()]
    .map(([key, group]) => ({ key, label: labelOfKey(key), color: rank.get(key) ?? 0, value: group.value() ?? 0 }))
    .sort((a, b) => b.value - a.value || compareText(a.key, b.key))

  // Negative slices cannot be drawn.
  const negatives = parts.filter((part) => part.value < 0).length

  if (negatives > 0) {
    notes.negatives = negatives
    parts = parts.filter((part) => part.value >= 0)
  }

  const top = spec.limit?.topN ?? MAX_DONUT_SLICES

  if (parts.length > top) {
    const rest = parts.slice(top)
    const grouped =
      (spec.limit?.groupRest ?? true) &&
      canGroupRest(value.column === null ? 'count' : value.agg, isRatioValue(profile, value))

    notes.tops.push({ of: 'category', shown: top, rest: rest.length, grouped })
    parts = parts.slice(0, top)

    if (grouped) {
      const agg = value.column === null ? 'count' : value.agg
      const merged = rest.reduce(
        (total, part) =>
          agg === 'min'
            ? Math.min(total, part.value)
            : agg === 'max'
              ? Math.max(total, part.value)
              : total + part.value,
        agg === 'min' ? Number.POSITIVE_INFINITY : agg === 'max' ? Number.NEGATIVE_INFINITY : 0,
      )

      parts.push({ key: OTHER_KEY, label: { kind: 'other' }, color: -1, value: merged })
    }
  }

  // There are only 8 color slots. A rank beyond them gets the color of "Other".
  parts = parts.map((part) => ({ ...part, color: part.color >= 0 && part.color < MAX_SERIES ? part.color : -1 }))

  return { kind: 'donut', field, value, parts, total: parts.reduce((sum, part) => sum + part.value, 0), notes }
}

// ---------------------------------------------------------------------------
// Scatter
// ---------------------------------------------------------------------------

/** How many categories a scatter with a categorical X shows. Points in categories beyond that are not drawn. */
const SCATTER_CATEGORIES = 12

function aggregateScatter(spec: ChartSpec, input: ChartInput): ChartData {
  const { table, profile } = input
  const notes = emptyNotes()
  const yKey = spec.y[0]?.column ?? null
  const yColumn = yKey === null ? null : columnOf(table, yKey)
  const xProfile = spec.x === undefined ? null : (profile.byKey.get(spec.x.column) ?? null)
  const xColumn = spec.x === undefined ? null : columnOf(table, spec.x.column)

  if (
    spec.x === undefined ||
    xColumn === null ||
    xProfile === null ||
    xProfile.kind === 'unused' ||
    yKey === null ||
    yColumn === null
  ) {
    return { kind: 'empty', notes }
  }

  const xType: 'number' | 'time' | 'category' =
    xProfile.times !== null
      ? 'time'
      : xProfile.kind === 'number' && xProfile.semantic !== 'code'
        ? 'number'
        : 'category'
  const readY = numberReader(yColumn)
  const readNumber = xType === 'number' ? numberReader(xColumn) : null
  const readTime = xType === 'time' ? timeReader(xColumn, xProfile) : null
  const readCategory = xType === 'category' ? categoryReader(xColumn, xProfile) : null
  const categories: ChartCategory[] = []
  const categoryIndex = new Map<string, number>()

  if (readCategory !== null) {
    // Categories with the most points first.
    const counts = new Map<string, number>()

    for (let row = 0; row < table.rowCount; row += 1) {
      const category = readCategory(row)

      if (category !== undefined && !Number.isNaN(readY(row))) {
        const key = category ?? EMPTY_KEY

        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }

    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))

    ranked.slice(0, SCATTER_CATEGORIES).forEach(([key]) => {
      categoryIndex.set(key, categories.length)
      categories.push({ key, label: labelOfKey(key) })
    })

    if (ranked.length > SCATTER_CATEGORIES) {
      notes.tops.push({
        of: 'category',
        shown: SCATTER_CATEGORIES,
        rest: ranked.length - SCATTER_CATEGORIES,
        grouped: false,
      })
    }
  }

  const seriesProfile = spec.series === undefined ? null : (profile.byKey.get(spec.series.column) ?? null)
  const seriesColumn = spec.series === undefined ? null : columnOf(table, spec.series.column)
  const isSplit =
    spec.series !== undefined && seriesColumn !== null && seriesProfile !== null && seriesProfile.kind !== 'unused'
  const series: ScatterData['series'] = []
  const seriesIndex = new Map<string, number>()
  let otherSeries = -1
  let readSeries: CategoryReader | null = null

  if (isSplit && spec.series !== undefined && seriesColumn !== null && seriesProfile !== null) {
    const ranked = rankSeries(input, spec.series.column, yKey)
    const top = Math.max(1, Math.min(spec.series.topN, ranked.length))

    readSeries = categoryReader(seriesColumn, seriesProfile)
    ranked.slice(0, top).forEach((key, index) => {
      seriesIndex.set(key, index)
      series.push({ key, label: seriesLabelOfKey(key), color: index })
    })

    if (ranked.length > top) {
      otherSeries = series.length
      series.push({ key: OTHER_KEY, label: { kind: 'other' }, color: -1 })
      notes.tops.push({ of: 'series', shown: top, rest: ranked.length - top, grouped: true })
    }
  } else {
    series.push({ key: SINGLE_KEY, label: { kind: 'value', value: { column: yKey, agg: 'none' } }, color: 0 })
  }

  notes.excluded = excludedOf(profile, [spec.x.column, yKey, isSplit ? spec.series?.column : null])

  const rows: number[] = []
  const xs: number[] = []
  const groups: number[] = []

  for (let row = 0; row < table.rowCount; row += 1) {
    if (Number.isNaN(readY(row))) {
      continue
    }

    let x: number

    if (readNumber !== null) {
      x = readNumber(row)
    } else if (readTime !== null) {
      const time = readTime(row)

      x = typeof time === 'number' ? time : Number.NaN
    } else {
      const category = (readCategory as CategoryReader)(row)

      x = category === undefined ? Number.NaN : (categoryIndex.get(category ?? EMPTY_KEY) ?? Number.NaN)
    }

    if (Number.isNaN(x)) {
      continue
    }

    let group = 0

    if (readSeries !== null) {
      const category = readSeries(row)

      if (category === undefined) {
        continue
      }

      group = seriesIndex.get(category ?? EMPTY_KEY) ?? otherSeries
    }

    if (group < 0) {
      continue
    }

    rows.push(row)
    xs.push(x)
    groups.push(group)
  }

  // With many points, sample them evenly. The same result always gives the same points.
  let picked = rows.map((_, index) => index)

  if (picked.length > MAX_SCATTER_POINTS) {
    const every = picked.length / MAX_SCATTER_POINTS

    picked = Array.from({ length: MAX_SCATTER_POINTS }, (_, index) => Math.floor(index * every))
    notes.sampledTo = MAX_SCATTER_POINTS
  }

  return {
    kind: 'scatter',
    x: { column: spec.x.column, type: xType, categories },
    y: { column: yKey },
    xs: Float64Array.from(picked, (index) => xs[index] as number),
    ys: Float64Array.from(picked, (index) => readY(rows[index] as number)),
    groups: Uint16Array.from(picked, (index) => groups[index] as number),
    series,
    splitBy: isSplit ? (spec.series?.column ?? null) : null,
    notes,
  }
}

// ---------------------------------------------------------------------------
// Number (KPI)
// ---------------------------------------------------------------------------

function aggregateKpi(spec: ChartSpec, input: ChartInput): ChartData {
  const { table, profile } = input
  const notes = emptyNotes()

  if (spec.y.length === 0) {
    return { kind: 'empty', notes }
  }

  notes.excluded = excludedOf(
    profile,
    spec.y.map((value) => value.column),
  )

  return {
    kind: 'kpi',
    items: spec.y.map((value) => {
      const cell = valueSource(table, value).create()

      for (let row = 0; row < table.rowCount; row += 1) {
        cell.add(row)
      }

      return { value, number: cell.value(), exact: cell.exact() }
    }),
    notes,
  }
}

// ---------------------------------------------------------------------------
// Histogram
// ---------------------------------------------------------------------------

/** A nice step: 1, 2, 2.5, 5 or 10 × 10^n. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) {
    return 1
  }

  const power = 10 ** Math.floor(Math.log10(raw))
  const scaled = raw / power

  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10) * power
}

function aggregateHistogram(spec: ChartSpec, input: ChartInput): ChartData {
  const { table, profile } = input
  const notes = emptyNotes()
  const key = spec.y[0]?.column ?? null
  const column = key === null ? null : columnOf(table, key)

  if (key === null || column === null) {
    return { kind: 'empty', notes }
  }

  const read = numberReader(column)
  const sorted: number[] = []

  for (let row = 0; row < table.rowCount; row += 1) {
    const value = read(row)

    if (!Number.isNaN(value)) {
      sorted.push(value)
    }
  }

  if (sorted.length === 0) {
    return { kind: 'empty', notes }
  }

  sorted.sort((a, b) => a - b)
  notes.excluded = excludedOf(profile, [key])

  const count = sorted.length
  const quantile = (ratio: number): number => sorted[Math.floor(ratio * (count - 1))] as number
  const low = sorted[0] as number
  const high = sorted[count - 1] as number
  let start: number
  let step: number
  let bins: number

  if (!(high > low)) {
    start = low
    step = 1
    bins = 1
  } else if (spec.bins !== undefined) {
    // If the number of bins was set, exactly that many of equal width.
    bins = Math.max(1, Math.min(MAX_HISTOGRAM_BINS, spec.bins))
    start = low
    step = (high - low) / bins
  } else {
    // Freedman–Diaconis: width = 2 × IQR ÷ ∛n. At most 50 bins, with boundaries aligned to nice numbers.
    const width = (2 * (quantile(0.75) - quantile(0.25))) / Math.cbrt(count)
    const wanted = Math.max(1, Math.min(MAX_HISTOGRAM_BINS, Math.ceil((high - low) / (width > 0 ? width : high - low))))

    step = niceStep((high - low) / wanted)
    start = Math.floor(low / step) * step
    bins = Math.max(1, Math.floor((high - start) / step) + 1)

    // If aligning to nice numbers goes over the limit, widen by one step.
    while (bins > MAX_HISTOGRAM_BINS) {
      step = niceStep(step * 1.01)
      start = Math.floor(low / step) * step
      bins = Math.max(1, Math.floor((high - start) / step) + 1)
    }
  }

  const counts = new Array<number>(bins).fill(0)

  for (const value of sorted) {
    const at = Math.min(bins - 1, Math.max(0, Math.floor((value - start) / step)))

    counts[at] = (counts[at] ?? 0) + 1
  }

  return { kind: 'histogram', column: key, start, step, counts, notes }
}

// ---------------------------------------------------------------------------

/**
 * Table model and settings → the values the renderer draws. `empty` if the settings cannot be drawn. Does not throw.
 */
export function aggregateChart(spec: ChartSpec, input: ChartInput): ChartData {
  if (input.table.rowCount === 0) {
    return { kind: 'empty', notes: emptyNotes() }
  }

  switch (spec.type) {
    case 'donut':
      return aggregateDonut(spec, input)
    case 'scatter':
      return aggregateScatter(spec, input)
    case 'kpi':
      return aggregateKpi(spec, input)
    case 'histogram':
      return aggregateHistogram(spec, input)
    default:
      return aggregateXY(spec, input, spec.type)
  }
}

/**
 * Whether an aggregation **changes** values: with a sum, average, count and so on, the value is a grouped one, not the
 * original (the aggregation chip is shown).
 */
export function isAggregating(agg: Agg): boolean {
  return agg !== 'none'
}
