import { autoTimeUnit, bucketSpan, hasDuplicateCells } from './aggregate'
import type { ChartInput } from './aggregate'
import {
  BAR_ALTERNATIVE_POINTS,
  HORIZONTAL_BAR_CATEGORIES,
  HORIZONTAL_BAR_LABEL_LENGTH,
  MAX_BAR_CATEGORIES,
  MAX_DONUT_SLICES,
  MAX_KPI_VALUES,
  MAX_SERIES,
  isSameScale,
} from './guard'
import { isCategory, isIdItself, isMeasure } from './profile'
import type { ColumnProfile } from './profile'
import { MAX_VALUES, aggAt, hasPath } from './spec'
import type { Agg, ChartSpec, ChartType, Orientation, SpecPatch, SpecValue, StackMode } from './spec'

// Rule suggestions (2026-12-15, result charts).
//
// Reads the shape of the result from the semantic types of the columns (profile.ts) (`analyzeShape`) and makes
// candidate charts from the shape (`recommendCharts`). The first is the default chart and the second and third are the
// alternative chips; these three also go to the Gemini suggestion as a starting point. Filling in the rest on top of
// the items set by the user or Gemini also happens here (`resolveSpec`: the defaults that depend on the chosen X and
// type (aggregation, sort, number shown, direction) are computed again to follow the choice).
//
// ## Shape of the result → candidates (T time columns, C category columns, M measure columns)
//
//    1  1 row, M=1                          number
//    2  1 row, M=2~4                        group of numbers       · bar (column names as categories)
//    3  T=1, M=1                            line                   · bar (at most 12 points), area
//    4  T=1, M≥2, scales within 10×         multiple lines         · stacked area
//    5  T=1, M≥2, scales 10× apart or more  line of the leftmost measure · line of another measure
//    6  T=1, C=1, M=1                       line + split by C      · stacked area, stacked bar
//    7  T=0, C=1, M=1                       bar (value descending) · donut (at most 6 categories, no negatives)
//    8  T=0, C=1, M≥2, C differs per row    grouped bar            · a bar chart per measure
//    9  T=0, C=2, M=1                       stacked bar (the one with fewer distinct values is the split) · grouped bar
//   10  T=0, M=2, no C or C repeats         scatter (colored by C if there is one)
//   11  T=0, C=0, M=1, several rows         histogram
//   12  T=0, C≥1, M=0                       bar of counts          · donut
//   13  T=1, M=0                            line of counts         · bar
//
// A combination not in the table is reduced to the nearest row: the measures to the single leftmost one, and the
// categories to the single one with the fewest distinct values. Measures are reduced first (several categories are
// common in Firestore documents, and keeping the categories gives a chart that is easier to read).
//
// ## What was adapted to Firestore
//
// - **Leftmost** means the column order of the table model (table.ts keeps the column order of the console's result
//   table).
// - With **several time columns**, one is chosen in this order: the ordering field of the query → the time field that
//   is filled in most → the document create time. The update time is never chosen on its own (it can be chosen in the
//   settings panel).
// - **The query is the intent signal.** A descending order together with a limit, where the ordering field is a
//   measure, means the query is after a ranking. Then a bar chart goes first (the value is the ordering field, one bar
//   per document, no aggregation). The question ("Query in plain words") is not read.
// - **A column with one distinct value is left out of the axis and the split** (a field with an equality filter).
//   Measures are left out too: there is nothing to draw in a number whose values are all the same. A time column is
//   left out if cutting it by the automatic unit gives a single bucket (the create times of documents added all at
//   once).
// - **A category whose value differs in every row** (columns such as a name or a title) does not count as a category:
//   used as a split, each series has one point, and counted, every count is 1. It goes on X only when there is a
//   measure and no other category (one bar per document: the "C differs per row" case in rows 7 and 8 of the table).
//   The table above assumes that the values of a category column repeat, but in Firestore document results string
//   fields that do not repeat are common.
// - **The editor's aggregation stage** (`query.isAggregated`) is not used to choose the aggregation, because the rule
//   that nothing is aggregated when (X, split) has no duplicates reaches the same conclusion. It is used in one place:
//   whether, in a bar chart that draws values as they are (no aggregation), what is outside the top N is grouped into
//   'Other'. An aggregated result is grouped (the rest of the totals by region), and plain documents are not (the sum
//   of the remaining documents would dwarf the bars).
//
// This file is pure functions that know nothing about the DOM or storage.

/** What the name of an alternative chip is made from. The display side makes the text. */
export type CandidateName =
  /** The name of the chart type. `stacked` gives "Stacked area" and "Stacked bar", `grouped` gives "Grouped bar". */
  | { kind: 'type'; type: ChartType; variant: 'plain' | 'stacked' | 'grouped' }
  /** The chart of a single measure: its name is the name of the column (the icon tells the type). */
  | { kind: 'column'; type: ChartType; column: string }

export type Candidate = {
  id: string
  name: CandidateName
  spec: ChartSpec
}

export type ResultShape = {
  rowCount: number
  /** The chosen time column (first choice for X). null if there is none. */
  time: ColumnProfile | null
  /**
   * The category columns (in table order), only those whose values repeat. If there is no category, identifiers (except
   * those whose name is id itself) take their place.
   */
  categories: ColumnProfile[]
  /**
   * The category columns whose value differs in every row (in table order): the X of a chart with one bar per document.
   */
  labels: ColumnProfile[]
  /** The measure columns (in table order; the first is the "leftmost"). */
  measures: ColumnProfile[]
}

/** The number of candidates: one default chart and two alternative chips. */
const MAX_CANDIDATES = 3

const shapes = new WeakMap<ChartInput, ResultShape>()

/** Whether the column can go on the time axis: cutting it by the automatic unit gives at least two buckets. */
function isTimeAxis(profile: ColumnProfile): boolean {
  return (
    profile.times !== null &&
    profile.min !== null &&
    profile.max !== null &&
    profile.distinct >= 2 &&
    bucketSpan(profile.min, profile.max, autoTimeUnit(profile)) >= 2
  )
}

/**
 * Whether the values of the column repeat: there are at least two distinct values, and some value appears twice or
 * more.
 */
function isRepeating(profile: ColumnProfile): boolean {
  return profile.distinct >= 2 && profile.distinct < profile.count
}

/** Whether the value differs in every row: no empty values and no values of another type. */
function isUniquePerRow(profile: ColumnProfile, rowCount: number): boolean {
  return rowCount >= 2 && profile.distinct === rowCount && profile.empty === 0 && profile.excluded === 0
}

/** The shape of the result: one time column, the category columns, the measure columns. */
export function analyzeShape(input: ChartInput): ResultShape {
  const cached = shapes.get(input)

  if (cached !== undefined) {
    return cached
  }

  const { profile, query } = input
  const { columns, rowCount } = profile
  const times = columns.filter(isTimeAxis)
  const sorted = query.orderBy === null ? undefined : times.find((column) => column.key === query.orderBy?.field)
  // Time fields go from the most filled in (in table order when equal; sort is stable).
  const fields = times.filter((column) => column.role === 'field').sort((a, b) => b.count - a.count)
  const time = sorted ?? fields[0] ?? times.find((column) => column.role === 'createTime') ?? null
  const named = columns.filter(isCategory)
  let categories = named.filter(isRepeating)

  // Identifiers count as categories only when there is no other category, except those whose name is id itself
  // (document ID, `id`). Examples: `storeId`, references.
  if (categories.length === 0) {
    categories = columns.filter(
      (column) => column.semantic === 'identifier' && !isIdItself(column) && isRepeating(column),
    )
  }

  const shape: ResultShape = {
    rowCount,
    time,
    categories,
    labels: named.filter((column) => isUniquePerRow(column, rowCount)),
    measures: columns.filter(
      (column) => isMeasure(column) && (rowCount === 1 ? column.count > 0 : column.distinct >= 2),
    ),
  }

  shapes.set(input, shape)

  return shape
}

// ---------------------------------------------------------------------------
// What was chosen → complete settings
// ---------------------------------------------------------------------------

/** What determines one chart. The remaining items (aggregation, sort, number shown, direction …) are computed here. */
type Choice = {
  type: ChartType
  x: string | null
  y: (string | null)[]
  series: string | null
  stack: StackMode
}

function choiceOf(spec: ChartSpec): Choice {
  return {
    type: spec.type,
    x: spec.x?.column ?? null,
    y: spec.y.map((value) => value.column),
    series: spec.series?.column ?? null,
    stack: spec.stack,
  }
}

function fewestDistinct(columns: readonly ColumnProfile[]): ColumnProfile | null {
  let best: ColumnProfile | null = null

  for (const column of columns) {
    if (best === null || column.distinct < best.distinct) {
      best = column
    }
  }

  return best
}

/** The number of categories of X. Empty values are one "(no value)" category. */
function categoryCount(profile: ColumnProfile): number {
  return profile.distinct + (profile.empty > 0 ? 1 : 0)
}

function autoOrientation(type: ChartType, x: ColumnProfile | null, top: number | null): Orientation {
  if (type !== 'bar' || x === null || x.times !== null) {
    return 'vertical'
  }

  const categories = categoryCount(x)
  const shown = top !== null && categories > top ? top + 1 : categories

  // Horizontal bars when there are more than 10 categories or the names are long.
  return shown > HORIZONTAL_BAR_CATEGORIES || (x.avgLength ?? 0) > HORIZONTAL_BAR_LABEL_LENGTH
    ? 'horizontal'
    : 'vertical'
}

/**
 * Combines the choice with the layers (items set by the user or Gemini) into complete settings. Items not in a layer
 * are filled in by the rules, and those that depend on the chosen type, X and split (aggregation, sort, number shown,
 * direction) are computed again from **what is chosen now** (changing the type to donut makes the number shown 6).
 *
 * If a column a layer points to is not in the result, that item goes back to the one of the rules (removing it is done
 * by `pruneState` in spec.ts; this only protects the drawing).
 */
function complete(base: Choice, patch: SpecPatch, input: ChartInput): ChartSpec {
  const { profile, query } = input
  const shape = analyzeShape(input)
  const usable = (key: string | null | undefined): ColumnProfile | null => {
    const found = typeof key === 'string' ? profile.byKey.get(key) : undefined

    return found !== undefined && found.kind !== 'unused' ? found : null
  }
  const type = patch.type ?? base.type
  const hasX = type !== 'kpi' && type !== 'histogram'

  // Values (Y): what the layer set, otherwise those of the rules. Missing columns are left out.
  const isCounting = (index: number): boolean => {
    const agg = aggAt(patch['y.agg'], index)

    return agg === 'count' || agg === 'count_distinct'
  }
  const pickValues = (columns: readonly (string | null)[], isFromPatch: boolean): (string | null)[] =>
    columns.filter((column, index) => {
      if (column === null) {
        return true
      }

      const found = usable(column)

      // A column that is not numeric becomes a value only with a counting aggregation (count, distinct count).
      return found !== null && (found.kind === 'number' || (isFromPatch && isCounting(index)))
    })
  const patched = patch.y === undefined ? [] : pickValues(patch.y, true)
  const isYFromPatch = patched.length > 0
  let y = isYFromPatch ? patched : pickValues(base.y, false)

  // X: layer → rules → default of the type (time > category > category that differs per row).
  const isXFixed = usable(patch['x.column']) !== null
  let x = hasX ? (usable(patch['x.column']) ?? usable(base.x)) : null

  if (hasX && x === null && type !== 'donut') {
    if (type === 'scatter') {
      // For the X of a scatter chart, another measure that is not a value comes first.
      x = shape.measures.find((measure) => !y.includes(measure.key)) ?? shape.time ?? shape.categories[0] ?? null
    } else if (!(type === 'bar' && y.filter((column) => column !== null).length >= 2)) {
      // Bars with several values have no X (the column names are the categories).
      x = shape.time ?? shape.categories[0] ?? shape.labels[0] ?? null
    }
  }

  // Split: none if the layer turned it off (null).
  let series = hasPath(patch, 'series.column') ? usable(patch['series.column']) : usable(base.series)

  if (!hasX || (series !== null && series.key === x?.key)) {
    series = null
  }

  // A donut needs a column to make slices from. If there is no split and X is time (slices are not made from time), it
  // picks a category.
  if (type === 'donut' && series === null && (x === null || x.times !== null) && !isXFixed) {
    x = fewestDistinct(shape.categories) ?? x
  }

  // Scatter and histogram need a numeric column.
  if (type === 'scatter' || type === 'histogram') {
    const numeric = y.find((column): column is string => column !== null && usable(column)?.kind === 'number')
    const fallback = shape.measures.find((measure) => measure.key !== x?.key) ?? shape.measures[0]

    y = [numeric ?? fallback?.key ?? null]
  } else if (type === 'donut') {
    y = y.slice(0, 1)
  }

  if (y.length === 0) {
    y = [null]
  }

  y = y.slice(0, MAX_VALUES)

  const isTimeX = x !== null && x.times !== null
  const timeUnit = isTimeX ? patch['x.timeUnit'] : undefined

  // Aggregation: what the layer set. Otherwise the values as they are when (X, split) has no duplicates, and when it
  // does, the average for ratio measures and the sum for the rest. A value without a column is a count.
  let hasDuplicates: boolean | null = null
  const duplicates = (): boolean => {
    if (hasDuplicates === null) {
      const cell = type === 'donut' ? (series ?? (isTimeX ? null : x)) : x

      hasDuplicates = hasDuplicateCells(
        input,
        cell === null ? null : { column: cell.key, ...(timeUnit === undefined ? {} : { timeUnit }) },
        type === 'donut' ? null : (series?.key ?? null),
      )
    }

    return hasDuplicates
  }
  const values: SpecValue[] = y.map((column, index) => {
    if (column === null) {
      return { column, agg: 'count' }
    }

    // The layer's aggregation is used when the layer also set the values (the slots match) or did not set any (it goes
    // on top of the values of the rules).
    const fixed = aggAt(patch['y.agg'], index)
    let agg: Agg

    if (fixed !== undefined && (isYFromPatch || patch.y === undefined)) {
      agg = fixed
    } else if (type === 'scatter' || type === 'histogram' || !duplicates()) {
      agg = 'none'
    } else {
      agg = usable(column)?.semantic === 'ratio' ? 'avg' : 'sum'
    }

    return { column, agg }
  })

  const top = type === 'donut' ? MAX_DONUT_SLICES : type === 'bar' && !isTimeX ? MAX_BAR_CATEGORIES : null
  // A document result whose values are drawn as they are (no aggregation) does not group what is outside the top N: the
  // sum of the remaining documents would dwarf the bars.
  const groupRest = values[0]?.agg !== 'none' || query.isAggregated
  const limit = patch.limit ?? (top === null ? undefined : { topN: top, groupRest })
  const spec: ChartSpec = {
    version: 1,
    type,
    y: values,
    // A time or ordinal X is in X order, anything else by value descending. Bars without an X (the column names are the
    // categories) keep the order of the columns.
    sort: patch.sort ?? (isTimeX || x === null || x.ordinal !== null ? 'x_asc' : 'y_desc'),
    stack: patch.stack ?? base.stack,
    orientation: patch.orientation ?? autoOrientation(type, x, limit?.topN ?? null),
    logScale: patch.logScale ?? false,
    zeroBase: patch.zeroBase ?? true,
    showValues: patch.showValues ?? false,
    legend: patch.legend ?? 'top',
    axisNames: patch.axisNames ?? false,
  }

  if (x !== null) {
    spec.x = timeUnit === undefined ? { column: x.key } : { column: x.key, timeUnit }
  }

  if (series !== null) {
    spec.series = { column: series.key, topN: patch['series.topN'] ?? MAX_SERIES }
  }

  if (limit !== undefined) {
    spec.limit = limit
  }

  if (patch.bins !== undefined) {
    spec.bins = patch.bins
  }

  if (patch.title !== undefined) {
    spec.title = patch.title
  }

  if (patch.labels !== undefined) {
    spec.labels = patch.labels
  }

  return spec
}

/**
 * The settings to draw on screen: puts the items set by Gemini and the user (`mergeLayers` in spec.ts) on top of the
 * default chart of the rules and fills in the rest again.
 */
export function resolveSpec(rule: ChartSpec, patch: SpecPatch, input: ChartInput): ChartSpec {
  return complete(choiceOf(rule), patch, input)
}

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

type Draft = { name: CandidateName; choice: Choice }

const plain = (type: ChartType): CandidateName => ({ kind: 'type', type, variant: 'plain' })
const stacked = (type: ChartType): CandidateName => ({ kind: 'type', type, variant: 'stacked' })
const grouped = (type: ChartType): CandidateName => ({ kind: 'type', type, variant: 'grouped' })
const ofColumn = (type: ChartType, column: string): CandidateName => ({ kind: 'column', type, column })

const NO_STACK: StackMode = 'none'
const COUNT: (string | null)[] = [null]

function keysOf(columns: readonly ColumnProfile[]): string[] {
  return columns.map((column) => column.key)
}

/** The measures whose scale is within a factor of 10 of the leftmost measure (from the left, at most 4). */
function sameScaleGroup(measures: readonly ColumnProfile[]): ColumnProfile[] {
  const [first, ...rest] = measures

  if (first === undefined) {
    return []
  }

  const group = [first]

  for (const measure of rest) {
    if (group.length >= MAX_KPI_VALUES) {
      break
    }

    if (isSameScale([...group, measure].map((item) => item.meanAbs ?? 0))) {
      group.push(measure)
    }
  }

  return group
}

/**
 * The label of a ranking chart: a category whose value differs in every row → an identifier field → the document ID.
 */
function labelColumn(input: ChartInput, valueKey: string): ColumnProfile | null {
  const { profile } = input
  const unique = profile.columns.filter(
    (column) => column.key !== valueKey && column.kind !== 'unused' && isUniquePerRow(column, profile.rowCount),
  )

  return (
    unique.find((column) => isCategory(column)) ??
    unique.find((column) => column.semantic === 'identifier' && column.role === 'field' && !isIdItself(column)) ??
    unique.find((column) => column.role === 'id') ??
    null
  )
}

/** 1, 2: the result has one row. */
function oneRowDrafts(measures: readonly ColumnProfile[]): Draft[] {
  if (measures.length === 0) {
    return []
  }

  // Bars share one axis, so only measures of similar scale go together.
  const group = sameScaleGroup(measures)
  const bars: Draft = {
    name: plain('bar'),
    choice: { type: 'bar', x: null, y: keysOf(group), series: null, stack: NO_STACK },
  }
  const numbers = (columns: readonly ColumnProfile[]): Draft => ({
    name: plain('kpi'),
    choice: { type: 'kpi', x: null, y: keysOf(columns), series: null, stack: NO_STACK },
  })

  if (measures.length <= MAX_KPI_VALUES) {
    return group.length >= 2 ? [numbers(measures), bars] : [numbers(measures)]
  }

  // Five or more numbers become bars. If the scales are all different, the first four are shown as numbers.
  return group.length >= 2 ? [bars, numbers(group)] : [numbers(measures.slice(0, MAX_KPI_VALUES))]
}

/** Results with a time column: 3, 4, 5, 6, 13. */
function timeDrafts(shape: ResultShape, time: ColumnProfile): Draft[] {
  const { categories, measures } = shape
  const x = time.key
  const first = measures[0]
  const drafts: Draft[] = []

  if (first === undefined) {
    // 13: counts per period.
    return [
      { name: plain('line'), choice: { type: 'line', x, y: COUNT, series: null, stack: NO_STACK } },
      { name: plain('bar'), choice: { type: 'bar', x, y: COUNT, series: null, stack: NO_STACK } },
    ]
  }

  const category = fewestDistinct(categories)

  if (category !== null) {
    // 6: line + split by a category (with several categories the one with the fewest distinct values, with several
    // measures the leftmost).
    const series = category.key
    const y = [first.key]

    drafts.push({ name: plain('line'), choice: { type: 'line', x, y, series, stack: NO_STACK } })

    if (!first.hasNegative) {
      drafts.push({ name: stacked('area'), choice: { type: 'area', x, y, series, stack: 'stacked' } })
    }

    drafts.push({ name: stacked('bar'), choice: { type: 'bar', x, y, series, stack: 'stacked' } })

    return drafts
  }

  if (measures.length === 1) {
    // 3: line. With few points, bars too.
    const y = [first.key]
    const points = time.min === null || time.max === null ? 0 : bucketSpan(time.min, time.max, autoTimeUnit(time))

    drafts.push({ name: plain('line'), choice: { type: 'line', x, y, series: null, stack: NO_STACK } })

    if (points <= BAR_ALTERNATIVE_POINTS) {
      drafts.push({ name: plain('bar'), choice: { type: 'bar', x, y, series: null, stack: NO_STACK } })
    }

    drafts.push({ name: plain('area'), choice: { type: 'area', x, y, series: null, stack: NO_STACK } })

    return drafts
  }

  const group = sameScaleGroup(measures)

  if (group.length >= 2) {
    // 4: multiple lines of measures of similar scale.
    drafts.push({ name: plain('line'), choice: { type: 'line', x, y: keysOf(group), series: null, stack: NO_STACK } })

    if (!group.some((measure) => measure.hasNegative)) {
      drafts.push({
        name: stacked('area'),
        choice: { type: 'area', x, y: keysOf(group), series: null, stack: 'stacked' },
      })
    }
  } else {
    // 5: the scales differ, so only the leftmost one.
    drafts.push({ name: plain('line'), choice: { type: 'line', x, y: [first.key], series: null, stack: NO_STACK } })
  }

  for (const other of measures.filter((measure) => !group.includes(measure))) {
    drafts.push({
      name: ofColumn('line', other.key),
      choice: { type: 'line', x, y: [other.key], series: null, stack: NO_STACK },
    })
  }

  return drafts
}

/** Results without a time column: 7, 8, 9, 10, 11, 12. */
function plainDrafts(shape: ResultShape): Draft[] {
  const { categories, labels, measures } = shape
  const first = measures[0]
  const drafts: Draft[] = []
  const bar = (x: ColumnProfile, y: (string | null)[], name: CandidateName = plain('bar')): void => {
    drafts.push({ name, choice: { type: 'bar', x: x.key, y, series: null, stack: NO_STACK } })
  }
  const donut = (x: ColumnProfile, y: (string | null)[], measure: ColumnProfile | null): void => {
    if (categoryCount(x) <= MAX_DONUT_SLICES && measure?.hasNegative !== true) {
      drafts.push({ name: plain('donut'), choice: { type: 'donut', x: x.key, y, series: null, stack: NO_STACK } })
    }
  }
  const category = fewestDistinct(categories)

  if (category === null) {
    const label = labels[0]

    if (first === undefined) {
      return drafts
    }

    if (label !== undefined) {
      if (measures.length === 1) {
        // 7: one bar per document.
        bar(label, [first.key])
        donut(label, [first.key], first)

        return drafts
      }

      // 8: grouped bars (measures of similar scale), and a bar chart per measure.
      const group = sameScaleGroup(measures)

      bar(label, keysOf(group), group.length >= 2 ? grouped('bar') : plain('bar'))

      for (const single of group.length >= 2 ? measures : measures.slice(1)) {
        bar(label, [single.key], ofColumn('bar', single.key))
      }

      return drafts
    }

    if (measures.length === 2) {
      // 10: the relation of two numbers.
      const second = measures[1] as ColumnProfile

      drafts.push({
        name: plain('scatter'),
        choice: { type: 'scatter', x: first.key, y: [second.key], series: null, stack: NO_STACK },
      })

      return drafts
    }

    // 11: the distribution of one number (with three or more measures, the leftmost).
    drafts.push({
      name: plain('histogram'),
      choice: { type: 'histogram', x: null, y: [first.key], series: null, stack: NO_STACK },
    })

    return drafts
  }

  if (first === undefined) {
    // 12: counts per category.
    bar(category, COUNT)
    donut(category, COUNT, null)

    return drafts
  }

  if (categories.length === 1 && measures.length === 2) {
    // 10: scatter, with the category as color.
    const second = measures[1] as ColumnProfile

    drafts.push({
      name: plain('scatter'),
      choice: { type: 'scatter', x: first.key, y: [second.key], series: category.key, stack: NO_STACK },
    })

    return drafts
  }

  if (categories.length === 2) {
    // 9: stacked bars. The one with fewer distinct values is the split.
    const x = (categories.find((column) => column !== category) as ColumnProfile).key
    const y = [first.key]

    if (!first.hasNegative) {
      drafts.push({ name: stacked('bar'), choice: { type: 'bar', x, y, series: category.key, stack: 'stacked' } })
    }

    drafts.push({ name: grouped('bar'), choice: { type: 'bar', x, y, series: category.key, stack: NO_STACK } })

    return drafts
  }

  // 7: bars (value descending).
  bar(category, [first.key])
  donut(category, [first.key], first)

  return drafts
}

/**
 * The bar chart for a query that is after a ranking: descending order + limit, with a measure as the ordering field.
 * Otherwise null.
 */
function rankingDraft(input: ChartInput): Draft | null {
  const { profile, query } = input

  if (query.orderBy === null || query.orderBy.direction !== 'desc' || query.limit === null || profile.rowCount < 2) {
    return null
  }

  const value = profile.byKey.get(query.orderBy.field)

  if (value === undefined || !isMeasure(value)) {
    return null
  }

  const label = labelColumn(input, value.key)

  if (label === null) {
    return null
  }

  return {
    name: plain('bar'),
    choice: { type: 'bar', x: label.key, y: [value.key], series: null, stack: NO_STACK },
  }
}

function draftsOf(input: ChartInput): Draft[] {
  const shape = analyzeShape(input)

  if (shape.rowCount === 0) {
    return []
  }

  if (shape.rowCount === 1) {
    return oneRowDrafts(shape.measures)
  }

  const drafts = shape.time === null ? plainDrafts(shape) : timeDrafts(shape, shape.time)
  const ranking = rankingDraft(input)

  return ranking === null ? drafts : [ranking, ...drafts]
}

function signatureOf(choice: Choice): string {
  const isStackable = choice.type === 'bar' || choice.type === 'area'

  return JSON.stringify([choice.type, choice.x, choice.y, choice.series, isStackable ? choice.stack : 'none'])
}

/**
 * Whether two settings are the same chart: type, X, values, split and stacking are the same. Used to leave the one
 * drawn now out of the alternative chips.
 */
export function isSameChart(a: ChartSpec, b: ChartSpec): boolean {
  return signatureOf(choiceOf(a)) === signatureOf(choiceOf(b))
}

/**
 * Makes the candidate charts from the result: the first is the default chart and the rest are the alternative chips (at
 * most three in total). An empty array if there is nothing to draw.
 */
export function recommendCharts(input: ChartInput): Candidate[] {
  const seen = new Set<string>()
  const ids = new Map<string, number>()
  const candidates: Candidate[] = []

  for (const draft of draftsOf(input)) {
    const spec = complete(draft.choice, {}, input)
    // Compared after completion: different choices can turn into the same chart once filled in.
    const signature = signatureOf(choiceOf(spec))

    if (seen.has(signature)) {
      continue
    }

    seen.add(signature)

    const base =
      spec.stack !== 'none' && (spec.type === 'bar' || spec.type === 'area') ? `${spec.type}-${spec.stack}` : spec.type
    const used = ids.get(base) ?? 0

    ids.set(base, used + 1)
    candidates.push({ id: used === 0 ? base : `${base}-${used + 1}`, name: draft.name, spec })

    if (candidates.length >= MAX_CANDIDATES) {
      break
    }
  }

  return candidates
}

/**
 * What to put on a layer: choosing a candidate sets the items that determine that chart (type, X, values, split,
 * stacking).
 */
export function patchOfCandidate(candidate: Candidate): SpecPatch {
  const { spec } = candidate
  const patch: SpecPatch = {
    type: spec.type,
    y: spec.y.map((value) => value.column),
    'series.column': spec.series?.column ?? null,
    stack: spec.stack,
  }

  if (spec.x !== undefined) {
    patch['x.column'] = spec.x.column
  }

  return patch
}

// ---------------------------------------------------------------------------
// Options of the settings panel
// ---------------------------------------------------------------------------

export type ColumnChoices = {
  /** Columns that can be chosen for the X axis: all except long text and unused columns. */
  x: string[]
  /** Columns that can be chosen as the value: measures. (The count is not a column.) */
  y: string[]
  /** Columns that can be chosen as the split: categories, and identifiers whose name is not id itself. */
  series: string[]
}

/** The X, value and split options of the settings panel (in table order). */
export function columnChoices(input: ChartInput): ColumnChoices {
  const columns = input.profile.columns.filter((column) => column.kind !== 'unused' && column.semantic !== 'text')

  return {
    x: columns.map((column) => column.key),
    y: columns.filter(isMeasure).map((column) => column.key),
    series: columns
      .filter((column) => isCategory(column) || (column.semantic === 'identifier' && !isIdItself(column)))
      .map((column) => column.key),
  }
}
