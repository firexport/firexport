import { isMeasure } from './profile'
import type { TableProfile } from './profile'
import { aggAt } from './spec'
import type { Agg, ChartType, SpecPatch } from './spec'

// Readability guardrails (2026-12-15, result charts). The limits are still the values set at first.
//
// They are used in two places: the rule suggestions and the aggregation (recommend.ts · aggregate.ts) draw within these
// limits, and Gemini's answer is checked with `guardPatch` (if caught, the chart is not changed and only a "Gemini
// suggestion" chip is shown).

/** Number of bar categories. Above it, top N + Other. */
export const MAX_BAR_CATEGORIES = 20
/** Number of series of a split (color). */
export const MAX_SERIES = 8
/** Number of donut slices. */
export const MAX_DONUT_SLICES = 6
/** Number of points when the time unit is chosen automatically: the smallest unit that gives at most this many. */
export const MAX_TIME_POINTS = 500
/** Number of points per series. Above it, they are reduced (LTTB). */
export const MAX_SERIES_POINTS = 5000
/** Number of points in a scatter chart. Above it, a sample is taken (5,000 instead of 10,000 because it is SVG). */
export const MAX_SCATTER_POINTS = 5000
/** Measures whose scales differ by this factor or more are not drawn together on one axis. */
export const SCALE_RATIO = 10
/** Number of values shown together in a number (KPI) chart. Above it, it becomes a bar chart. */
export const MAX_KPI_VALUES = 4
/** Bars are horizontal when there are more categories than this or the names are long. */
export const HORIZONTAL_BAR_CATEGORIES = 10
/** Average length of category names that turns the bars horizontal. */
export const HORIZONTAL_BAR_LABEL_LENGTH = 12
/** Upper limit of histogram bins. */
export const MAX_HISTOGRAM_BINS = 50
/** Number of points up to which a bar chart is offered as an alternative to a line. */
export const BAR_ALTERNATIVE_POINTS = 12
/**
 * Upper limit when making time buckets. Above it, a larger unit is used (so that years 1 to 9999 are not cut into
 * hours).
 */
export const MAX_TIME_BUCKETS = 50_000

/**
 * Whether the aggregation stays correct when the rest is grouped into 'Other': sum, count, min, max. An average of
 * averages and a sum of distinct counts are wrong values.
 *
 * No aggregation (the values of an already aggregated result as they are) is grouped by adding, but if the value is a
 * ratio (average, unit price, rate), the sum would be wrong, so it is not grouped.
 */
export function canGroupRest(agg: Agg, isRatio = false): boolean {
  return agg === 'sum' || agg === 'count' || agg === 'min' || agg === 'max' || (agg === 'none' && !isRatio)
}

/**
 * The default number shown for the type: bar 20, donut 6. None for the others (with a time X, the number of buckets
 * decides).
 */
export function defaultTopN(type: ChartType): number | null {
  return type === 'donut' ? MAX_DONUT_SLICES : type === 'bar' ? MAX_BAR_CATEGORIES : null
}

export type GuardIssue = 'donut_slices' | 'donut_negative' | 'ratio_sum' | 'series_count' | 'scale'

/**
 * Checks a layer from Gemini against the guardrails and returns the list of what was caught. Empty means it passed.
 *
 * - Donut slices: the distinct values of the column that makes the slices exceed the limit (if a top N is set, that
 *   number does).
 * - Negatives in a donut: the value column has negative numbers.
 * - Sum of a ratio column: a column such as a rate, average or unit price is aggregated with a sum.
 * - Series: the number of splits exceeds the limit.
 * - Scale: there are two or more values and their scales differ by a factor of 10 or more.
 */
export function guardPatch(patch: SpecPatch, profile: TableProfile): GuardIssue[] {
  const issues: GuardIssue[] = []
  const values = (patch.y ?? []).map((column, index) => ({
    column: column === null ? null : (profile.byKey.get(column) ?? null),
    agg: aggAt(patch['y.agg'], index),
  }))

  if (patch.type === 'donut') {
    const sliceColumn = typeof patch['series.column'] === 'string' ? patch['series.column'] : patch['x.column']
    const slices = sliceColumn === undefined ? null : (profile.byKey.get(sliceColumn) ?? null)
    const top = patch.limit?.topN ?? patch['series.topN'] ?? null

    if (
      (top !== null && top > MAX_DONUT_SLICES) ||
      (top === null && slices !== null && slices.distinct > MAX_DONUT_SLICES)
    ) {
      issues.push('donut_slices')
    }

    if (values.some((value) => value.column?.hasNegative === true)) {
      issues.push('donut_negative')
    }
  }

  if (values.some((value) => value.column?.semantic === 'ratio' && value.agg === 'sum')) {
    issues.push('ratio_sum')
  }

  if ((patch['series.topN'] ?? 0) > MAX_SERIES) {
    issues.push('series_count')
  }

  const measures = values.flatMap((value) =>
    value.column !== null && isMeasure(value.column) && value.agg !== 'count' && value.agg !== 'count_distinct'
      ? [value.column]
      : [],
  )

  if (measures.length >= 2 && !isSameScale(measures.map((measure) => measure.meanAbs ?? 0))) {
    issues.push('scale')
  }

  return issues
}

/** Whether the scales are within a factor of 10. 0 is not compared. */
export function isSameScale(scales: readonly number[]): boolean {
  const positive = scales.filter((scale) => scale > 0)

  if (positive.length < 2) {
    return true
  }

  return Math.max(...positive) / Math.min(...positive) < SCALE_RATIO
}
