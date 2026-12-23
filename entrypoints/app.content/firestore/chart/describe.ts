import type { Messages } from '../../../../utils/i18n/messages/en'
import type { ChartData, ChartInput } from './aggregate'
import { byName, categoryName, columnName, formatPercent, seriesName, valueName } from './labels'
import { seriesColor } from './palette'
import type { ChartTheme } from './palette'
import { isMeasure } from './profile'
import type { LegendItem } from './render/Legend'
import type { ChartSpec, DroppedItem, SpecValue } from './spec'

// The words written next to the chart (2026-12-15, result charts): the title, the tags of the basis line, the legend.
// They are gathered in one place so that the picture (render/) and the screen (ChartView) use the same words.
//
// The basis line says what this chart was drawn from:
//
//   1,000 results · ran at 14:03  [limit 1,000 reached]  [Sum of amount · by day]  [Top 8 · 12 more in Other]  [3 values of another type left out]
//
// The tags come in two colors: how it was drawn (`agg`: aggregation, top N, reduced points) and that the result is not
// fully covered (`warn`: limit, values left out, fields that are gone).

/** The names of the values: "Sum of amount". Several are joined with commas. */
function valueNames(t: Messages, values: readonly SpecValue[]): string {
  return values.map((value) => valueName(t, value)).join(', ')
}

/**
 * The values an XY chart draws: with a split, only the first value (the series are the categories of the split);
 * without one, each value is a series.
 */
function drawnValues(spec: ChartSpec, isSplit: boolean): SpecValue[] {
  return isSplit ? spec.y.slice(0, 1) : spec.y
}

/** Joins two pieces with a middle dot. If one side is empty, only the other. */
function dotted(left: string, right: string): string {
  return left === '' ? right : right === '' ? left : `${left} · ${right}`
}

/**
 * The aggregation tag of the basis line: "Sum of amount · by day". A scatter chart and a result with nothing to draw
 * have none (a scatter chart plots the documents as they are).
 *
 * If the result has no numeric field and rows were counted instead, it is "By count".
 */
export function chartChip(t: Messages, spec: ChartSpec, data: ChartData, input: ChartInput): string | null {
  if (data.kind === 'empty' || data.kind === 'scatter') {
    return null
  }

  if (data.kind === 'histogram') {
    return dotted(t.resultChart.histogramOf(columnName(data.column)), t.resultChart.bins(data.counts.length))
  }

  const isCountOnly = spec.y.every((value) => value.column === null) && !input.profile.columns.some(isMeasure)

  if (isCountOnly) {
    return t.resultChart.countBasis
  }

  if (data.kind === 'kpi') {
    return valueNames(
      t,
      data.items.map((item) => item.value),
    )
  }

  if (data.kind === 'donut') {
    return dotted(valueName(t, data.value), data.field === null ? '' : t.resultChart.byColumn(columnName(data.field)))
  }

  return dotted(valueNames(t, drawnValues(spec, data.splitBy !== null)), byName(t, data.x))
}

/**
 * The title of the chart: what the user wrote, or else one built from the values and what they are grouped by ("Sum of
 * amount, by month"). Used by the header of the saved picture and by screen readers.
 */
export function chartTitle(t: Messages, spec: ChartSpec, data: ChartData): string {
  if (spec.title !== undefined && spec.title.trim() !== '') {
    return spec.title
  }

  const joined = (values: string, by: string): string =>
    values === '' ? by : by === '' ? values : t.resultChart.titleOf(values, by)

  switch (data.kind) {
    case 'xy':
      return joined(valueNames(t, drawnValues(spec, data.splitBy !== null)), byName(t, data.x))
    case 'donut':
      return joined(valueName(t, data.value), data.field === null ? '' : t.resultChart.byColumn(columnName(data.field)))
    case 'scatter':
      return joined(columnName(data.y.column), t.resultChart.byColumn(columnName(data.x.column)))
    case 'kpi':
      return valueNames(
        t,
        data.items.map((item) => item.value),
      )
    case 'histogram':
      return t.resultChart.histogramOf(columnName(data.column))
    default:
      return ''
  }
}

export type BasisTag = { key: string; tone: 'agg' | 'warn'; text: string }

/**
 * The tags of the basis line, in the same order as the design: limit reached, aggregation, top N, reduced points,
 * values left out, fields that are gone.
 *
 * `dropped` holds the user settings cleared because they are missing from the rerun result (`alignChartScope` in
 * state.ts).
 */
export function basisTags(
  t: Messages,
  spec: ChartSpec,
  data: ChartData,
  input: ChartInput,
  dropped: readonly DroppedItem[],
): BasisTag[] {
  const tags: BasisTag[] = []
  const { limit } = input.query

  // If as many results as the limit arrived, there may be more. The chart draws only what arrived.
  if (limit !== null && limit > 0 && input.table.rowCount >= limit) {
    tags.push({ key: 'limit', tone: 'warn', text: t.resultChart.limitReached(limit) })
  }

  const chip = chartChip(t, spec, data, input)

  if (chip !== null && chip !== '') {
    tags.push({ key: 'chip', tone: 'agg', text: chip })
  }

  for (const top of data.notes.tops) {
    tags.push({
      key: `top:${top.of}`,
      tone: 'agg',
      text: top.grouped ? t.resultChart.topGrouped(top.shown, top.rest) : t.resultChart.topCut(top.shown, top.rest),
    })
  }

  if (data.notes.downsampledTo !== null) {
    tags.push({ key: 'downsampled', tone: 'agg', text: t.resultChart.downsampled(data.notes.downsampledTo) })
  }

  if (data.notes.sampledTo !== null) {
    tags.push({ key: 'sampled', tone: 'agg', text: t.resultChart.sampled(data.notes.sampledTo) })
  }

  if (data.notes.excluded > 0) {
    tags.push({ key: 'excluded', tone: 'warn', text: t.resultChart.excluded(data.notes.excluded) })
  }

  if (data.notes.negatives > 0) {
    tags.push({ key: 'negatives', tone: 'warn', text: t.resultChart.negatives(data.notes.negatives) })
  }

  for (const item of dropped) {
    const name = columnName(item.column)

    tags.push({
      key: `dropped:${item.path}:${item.column}`,
      tone: 'warn',
      text:
        item.path === 'x.column'
          ? t.resultChart.dropped.x(name)
          : item.path === 'y'
            ? t.resultChart.dropped.y(name)
            : t.resultChart.dropped.series(name),
    })
  }

  return tags
}

/**
 * The legend: only when there are two or more series (slices), because with one the basis line already says its name. A
 * donut writes the percentage next to the name (of the sum of the visible slices).
 */
export function legendItems(t: Messages, data: ChartData, theme: ChartTheme, hidden: readonly string[]): LegendItem[] {
  if (data.kind === 'xy' || data.kind === 'scatter') {
    if (data.series.length < 2) {
      return []
    }

    return data.series.map((series) => ({
      key: series.key,
      name: seriesName(t, series.label),
      color: seriesColor(theme, series.color),
      hidden: hidden.includes(series.key),
    }))
  }

  if (data.kind === 'donut') {
    if (data.parts.length < 2) {
      return []
    }

    const total = data.parts.reduce((sum, part) => (hidden.includes(part.key) ? sum : sum + part.value), 0)

    return data.parts.map((part) => {
      const isHidden = hidden.includes(part.key)
      const name = categoryName(t, part.label, null, false)

      return {
        key: part.key,
        name,
        ...(isHidden || total <= 0 ? {} : { detail: formatPercent(t.intl, (part.value / total) * 100) }),
        color: seriesColor(theme, part.color),
        hidden: isHidden,
      }
    })
  }

  return []
}
