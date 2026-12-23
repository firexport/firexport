import { area as areaShape, line as lineShape } from 'd3-shape'
import { useId, useMemo, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'

import type { Messages } from '../../../../../utils/i18n/messages/en'
import type { ChartSeries, XYData } from '../aggregate'
import {
  categoryName,
  columnName,
  fitText,
  formatTick,
  formatValue,
  needsYear,
  seriesName,
  textWidth,
  valueName,
} from '../labels'
import { seriesColor } from '../palette'
import type { ChartSpec, StackMode } from '../spec'
import { barPath, categoryTicks, round, timeTicks, valueAxis } from './axis'
import type { ValueAxis } from './axis'
import { Tip } from './Tip'
import type { TipContent } from './Tip'
import { AXIS_NAME, MARGIN } from './types'
import type { Margin, PlotProps } from './types'

// Bar, line and area (2026-12-15, result chart): the three types that use one category (or time bucket) axis and one
// value axis.
//
// The drawing of the chosen mockup is carried over as it was: margins, bar thickness and gaps, rounded ends, line
// width, area opacity, the crosshair, and the fading of the cut-off bucket. What the mockup did not draw are the "Axis"
// and "Display" entries of the settings panel and the cases that come from the data:
//
//   Horizontal bars   categories are lined up beside the value axis (the default when names are long or there are
//                     more than ten categories: `autoOrientation` in recommend.ts)
//   Negatives         drawn below the 0 line. Stacks pile up positives and negatives separately
//   Start at 0        can be turned off for lines only; bars and areas always include 0
//                     (a cut-off bar exaggerates differences)
//   Log scale         lines only (when not stacked)
//   Value labels      written only as far as there is room, not a number on every point
//   Axis names        one line each, below the category axis and beside the value axis
//
// Bars are drawn as one path (`<path>`) per series, so even with thousands of time buckets there are only as many
// elements as series. Hover is resolved by band, not by element (as in the mockup).
//
// The hover state lives only inside this component. The drawing (ticks, marks) is memoized, and only the crosshair and
// the tooltip are redrawn.

/** With this many points or fewer, dots are drawn on the line. */
const MAX_MARKED_POINTS = 31

/** The maximum width that category names take in horizontal bars. */
const MAX_ROW_LABEL = 168

type Stacking = {
  vis: ChartSeries[]
  mode: StackMode
  /** The value of that cell. In a 100% stack it is the share within the category (0~100). Null if there is no value. */
  value: (series: ChartSeries, index: number) => number | null
  min: number
  max: number
}

function stackingOf(data: XYData, hidden: readonly string[]): Stacking {
  const vis = data.series.filter((series) => !hidden.includes(series.key))
  const mode: StackMode = vis.length > 1 ? data.stack : 'none'
  const count = data.categories.length
  // Shares are divided among positives only: a 100% that mixes in negatives means nothing.
  const totals =
    mode === 'percent'
      ? Array.from({ length: count }, (_, index) =>
          vis.reduce((sum, series) => sum + Math.max(0, series.values[index] ?? 0), 0),
        )
      : []
  const value = (series: ChartSeries, index: number): number | null => {
    const raw = series.values[index]

    if (raw === null || raw === undefined) {
      return null
    }

    if (mode !== 'percent') {
      return raw
    }

    const total = totals[index] as number

    return raw > 0 && total > 0 ? (raw / total) * 100 : 0
  }
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  if (mode === 'stacked') {
    for (let index = 0; index < count; index += 1) {
      let up = 0
      let down = 0

      for (const series of vis) {
        const raw = series.values[index] ?? 0

        if (raw > 0) {
          up += raw
        } else if (data.type === 'bar') {
          // Areas do not stack negatives (they are treated as 0).
          down += raw
        }
      }

      max = Math.max(max, up)
      min = Math.min(min, down)
    }
  } else if (mode === 'none') {
    for (const series of vis) {
      for (const raw of series.values) {
        if (raw !== null) {
          min = Math.min(min, raw)
          max = Math.max(max, raw)
        }
      }
    }
  }

  return Number.isFinite(min) ? { vis, mode, value, min, max } : { vis, mode, value, min: 0, max: 0 }
}

/**
 * The width left empty between categories in grouped bars. The chosen mockup's formula was `band - 4`, but with few
 * categories and several series (6 categories × 5 series) a group filled its whole band and looked joined to the bars
 * of the next category: the gap inside a group (2px) and the gap between groups (4px) cannot be told apart (observed in
 * the real console, 2026-12-15). When the band is wide enough, a fifth of it is left empty. Narrow bands stay as in the
 * mockup.
 */
function groupAir(band: number): number {
  return band >= 20 ? band * 0.2 : band >= 8 ? 4 : 0
}

function isHorizontal(data: XYData, spec: ChartSpec): boolean {
  return data.type === 'bar' && spec.orientation === 'horizontal'
}

/**
 * The axis names. Both are null when "Axis names" is off. With several value columns (and no split) the value axis has
 * no name (the legend tells it).
 */
function axisNamesOf(data: XYData, spec: ChartSpec, t: Messages): { category: string | null; value: string | null } {
  if (!spec.axisNames) {
    return { category: null, value: null }
  }

  const first = spec.y[0]
  const category = spec.labels?.x ?? (data.x.column === null ? '' : columnName(data.x.column))
  const value =
    spec.labels?.y ??
    (first !== undefined && (data.splitBy !== null || data.series.length === 1) ? valueName(t, first) : '')

  return { category: category === '' ? null : category, value: value === '' ? null : value }
}

type Frame = {
  stacking: Stacking
  axis: ValueAxis
  margin: Margin
  names: { category: string | null; value: string | null }
  /** The full names of the categories, used as the tooltip's title. */
  titles: string[]
}

function axisOf(data: XYData, spec: ChartSpec, stacking: Stacking, count: number, intl: string): ValueAxis {
  return valueAxis({
    min: stacking.min,
    max: stacking.max,
    includeZero: data.type !== 'line' || spec.zeroBase,
    log: spec.logScale && data.type === 'line' && stacking.mode === 'none',
    percent: stacking.mode === 'percent',
    count,
    intl,
  })
}

function frameOf(data: XYData, spec: ChartSpec, hidden: readonly string[], t: Messages, width: number): Frame {
  const stacking = stackingOf(data, hidden)
  const names = axisNamesOf(data, spec, t)
  const times = data.categories.flatMap((category) => (category.label.kind === 'time' ? [category.label.time] : []))
  const withYear = needsYear(times)
  const titles = data.categories.map((category) => categoryName(t, category.label, data.x.unit, withYear))

  if (isHorizontal(data, spec)) {
    const column = Math.min(MAX_ROW_LABEL, Math.ceil(titles.reduce((max, title) => Math.max(max, textWidth(title)), 0)))
    const margin: Margin = {
      l: column + 12 + (names.category === null ? 0 : AXIS_NAME),
      r: spec.showValues ? 56 : 16,
      t: MARGIN.t,
      b: MARGIN.b + (names.value === null ? 0 : AXIS_NAME),
    }
    const plotWidth = Math.max(1, width - margin.l - margin.r)

    return {
      stacking,
      axis: axisOf(data, spec, stacking, Math.max(2, Math.min(6, Math.floor(plotWidth / 90))), t.intl),
      margin,
      names,
      titles,
    }
  }

  const axis = axisOf(data, spec, stacking, 4, t.intl)
  const widest = axis.ticks.reduce((max, tick) => Math.max(max, textWidth(axis.label(tick))), 0)

  return {
    stacking,
    axis,
    margin: {
      l: Math.max(MARGIN.l, Math.ceil(widest) + 14) + (names.value === null ? 0 : AXIS_NAME),
      r: MARGIN.r,
      // Room for a value label above the tallest bar.
      t: spec.showValues ? MARGIN.t + 12 : MARGIN.t,
      b: MARGIN.b + (names.category === null ? 0 : AXIS_NAME),
    },
    names,
    titles,
  }
}

/** The left end of the plot area. A legend on top lines up with it. */
export function xyInset(data: XYData, spec: ChartSpec, hidden: readonly string[], t: Messages, width: number): number {
  return frameOf(data, spec, hidden, t, width).margin.l
}

/**
 * The tooltip: the value of each series in one band. The total is written only when the sum of the split series means
 * something (sum, count, no aggregation).
 */
function tipOf(
  data: XYData,
  spec: ChartSpec,
  frame: Frame,
  index: number,
  t: Messages,
  color: (series: ChartSeries) => string,
): TipContent {
  const { vis } = frame.stacking
  const first = spec.y[0]
  const isSummable =
    data.splitBy !== null &&
    (first === undefined ||
      first.column === null ||
      first.agg === 'sum' ||
      first.agg === 'count' ||
      first.agg === 'none')

  return {
    title: frame.titles[index] ?? '',
    rows: vis.map((series) => ({
      key: series.key,
      color: color(series),
      name: seriesName(t, series.label),
      value: formatValue(t.intl, series.values[index], series.exact?.[index] ?? null),
    })),
    total:
      vis.length > 1 && isSummable
        ? {
            name: t.resultChart.total,
            value: formatValue(
              t.intl,
              vis.reduce((sum, series) => sum + (series.values[index] ?? 0), 0),
            ),
          }
        : null,
  }
}

/** What it takes to build the drawing. The name (`label`) is not part of it. */
type Plot = Omit<PlotProps<XYData>, 'label'>

type Scene = {
  margin: Margin
  /** The width (vertical) or height (horizontal) of one category. */
  band: number
  count: number
  /** Ticks and axis names, laid under the marks. */
  grid: ReactNode
  /** The marks (bars, lines, areas) and the value labels. */
  marks: ReactNode
  tip: (index: number) => TipContent
}

type Box = { x: number; y: number; width: number; height: number }

/**
 * How much opacity the marks of the cut-off bucket keep. The mockup covered that bucket with the background color at
 * 0.62.
 */
const CUT_OPACITY = 0.38

/**
 * Fades the cut-off bucket (`notes.partialIndex`) by drawing the marks twice and making only that bucket (`cut`)
 * lighter. `rest` is the remaining area. It is not covered with the background color because the exported image (SVG,
 * PNG) must look the same, and the image does not know the console's background color.
 */
function withPartial(marks: ReactNode, clipId: string, cut: Box | null, rest: readonly Box[]): ReactNode {
  if (cut === null) {
    return marks
  }

  return (
    <>
      <defs>
        <clipPath id={`${clipId}-rest`}>
          {rest.map((box) => (
            <rect
              key={`${box.x}:${box.y}`}
              x={box.x}
              y={box.y}
              width={Math.max(0, box.width)}
              height={Math.max(0, box.height)}
            />
          ))}
        </clipPath>
        <clipPath id={`${clipId}-cut`}>
          <rect x={cut.x} y={cut.y} width={cut.width} height={cut.height} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId}-rest)`}>{marks}</g>
      <g clipPath={`url(#${clipId}-cut)`} opacity={CUT_OPACITY}>
        {marks}
      </g>
    </>
  )
}

function buildVertical(props: Plot, clipId: string): Scene {
  const { data, spec, width, height, theme, hidden, t } = props
  const frame = frameOf(data, spec, hidden, t, width)
  const { stacking, axis, margin, names } = frame
  const { vis, mode, value } = stacking
  const count = data.categories.length
  const plotWidth = Math.max(1, width - margin.l - margin.r)
  const plotHeight = Math.max(1, height - margin.t - margin.b)
  const band = plotWidth / Math.max(1, count)
  const y = (amount: number): number => round(margin.t + plotHeight - axis.position(amount) * plotHeight)
  const xc = (index: number): number => round(margin.l + (index + 0.5) * band)
  const color = (series: ChartSeries): string => seriesColor(theme, series.color)
  const hasZero = axis.ticks.includes(0)
  const indexes = Array.from({ length: count }, (_, index) => index)
  // "(no value)" at the end of a time axis is not a time bucket. Lines and areas do not continue to it; it gets a
  // separate dot (observed in the real console, 2026-12-15: the line shot up from the last day to "(no value)" and read
  // as if the value had jumped after that day). On a category axis it is a place like any other category, so it is
  // joined as usual.
  const apart = data.x.isTime ? indexes.filter((index) => data.categories[index]?.label.kind === 'empty') : []
  const joined = apart.length === 0 ? indexes : indexes.filter((index) => !apart.includes(index))

  // Ticks: the horizontal lines and text of the value axis, and the text of the category axis.
  const ticks =
    data.x.isTime && data.x.unit !== null
      ? timeTicks(t, data.categories, data.x.unit, band)
      : categoryTicks(t, data.categories, band)
  const tickY = height - 7 - (names.category === null ? 0 : AXIS_NAME)
  const grid = (
    <>
      {axis.ticks.map((tick, at) => (
        <g key={tick}>
          <line
            className={tick === 0 || (!hasZero && at === 0) ? 'ax' : 'gr'}
            x1={margin.l}
            x2={width - margin.r}
            y1={y(tick)}
            y2={y(tick)}
          />
          <text className="tk" x={margin.l - 8} y={y(tick) + 4} textAnchor="end">
            {axis.label(tick)}
          </text>
        </g>
      ))}
      {ticks.map((tick) => (
        <text key={tick.index} className="tk" x={xc(tick.index)} y={tickY} textAnchor="middle">
          {tick.label}
        </text>
      ))}
      {names.category === null ? null : (
        <text className="tk" x={round(margin.l + plotWidth / 2)} y={height - 5} textAnchor="middle">
          {fitText(names.category, plotWidth)}
        </text>
      )}
      {names.value === null ? null : (
        <text
          className="tk"
          transform={`translate(11 ${round(margin.t + plotHeight / 2)}) rotate(-90)`}
          textAnchor="middle"
        >
          {fitText(names.value, plotHeight)}
        </text>
      )}
    </>
  )

  const marks: ReactNode[] = []
  /** Value labels: position (x of the center, y of the text baseline) and text. */
  const labels: { key: string; x: number; y: number; text: string; anchor: 'middle' | 'end' }[] = []
  const isStacked = mode !== 'none'

  if (data.type === 'bar' && isStacked) {
    const barWidth = Math.max(1, Math.min(24, band - (band >= 8 ? 2 : band >= 4 ? 1 : 0)))
    const gap = barWidth >= 6 ? 2 : 0
    const paths = vis.map(() => '')

    for (const index of indexes) {
      const left = round(xc(index) - barWidth / 2)
      let up = 0
      let down = 0
      let lastUp = -1
      let lastDown = -1

      vis.forEach((series, at) => {
        const amount = value(series, index)

        if (amount !== null && amount > 0) {
          lastUp = at
        } else if (amount !== null && amount < 0) {
          lastDown = at
        }
      })

      vis.forEach((series, at) => {
        const amount = value(series, index)

        if (amount === null || amount === 0) {
          return
        }

        if (amount > 0) {
          const top = y(up + amount)
          const barHeight = Math.max(0.6, y(up) - top - (up > 0 ? gap : 0))

          paths[at] += barPath(left, top, round(barWidth), round(barHeight), at === lastUp ? 4 : 0, 'up')
          up += amount
        } else if (mode === 'stacked') {
          const top = y(down) + (down < 0 ? gap : 0)
          const barHeight = Math.max(0.6, y(down + amount) - top)

          paths[at] += barPath(left, round(top), round(barWidth), round(barHeight), at === lastDown ? 4 : 0, 'down')
          down += amount
        }
      })

      if (spec.showValues && mode === 'stacked' && up > 0) {
        labels.push({
          key: `total:${index}`,
          x: xc(index),
          y: y(up) - 5,
          text: formatTick(t.intl, up),
          anchor: 'middle',
        })
      }
    }

    vis.forEach((series, at) => {
      marks.push(<path key={series.key} d={paths[at]} fill={color(series)} />)
    })
  } else if (data.type === 'bar') {
    const slots = Math.max(1, vis.length)
    const groupWidth = Math.min(band - groupAir(band), slots * 26)
    const slot = groupWidth / slots
    const barWidth = Math.max(1, Math.min(24, slot - (slot >= 6 ? 2 : 0)))
    const zero = y(0)

    vis.forEach((series, at) => {
      let path = ''

      for (const index of indexes) {
        const amount = value(series, index)

        if (amount === null || amount === 0) {
          continue
        }

        const left = round(xc(index) - groupWidth / 2 + at * slot + (slot - barWidth) / 2)

        path +=
          amount > 0
            ? barPath(left, y(amount), round(barWidth), round(zero - y(amount)), 4, 'up')
            : barPath(left, zero, round(barWidth), round(y(amount) - zero), 4, 'down')

        if (spec.showValues) {
          labels.push({
            key: `${series.key}:${index}`,
            x: round(left + barWidth / 2),
            y: amount > 0 ? y(amount) - 5 : y(amount) + 13,
            text: formatTick(t.intl, amount),
            anchor: 'middle',
          })
        }
      }

      marks.push(<path key={series.key} d={path} fill={color(series)} />)
    })
  } else if (isStacked) {
    // Stacked area: for each series, fills between the top line of the series below and its own top line. Only the
    // joined places (`joined`) are filled; the other place ("(no value)") gets a dot.
    let base = indexes.map(() => 0)

    for (const series of vis) {
      const floor = base
      const top = indexes.map((index) => (floor[index] as number) + Math.max(0, value(series, index) ?? 0))
      const fill = areaShape<number>()
        .x((index) => xc(index))
        .y0((index) => y(floor[index] as number))
        .y1((index) => y(top[index] as number))
      const edge = lineShape<number>()
        .x((index) => xc(index))
        .y((index) => y(top[index] as number))

      marks.push(
        <g key={series.key}>
          <path d={fill(joined) ?? ''} fill={color(series)} fillOpacity={0.32} />
          <path
            d={edge(joined) ?? ''}
            fill="none"
            stroke={color(series)}
            strokeWidth={1.75}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {apart.map((index) =>
            (value(series, index) ?? 0) > 0 ? (
              <circle
                key={index}
                className="dot"
                cx={xc(index)}
                cy={y(top[index] as number)}
                r={4}
                fill={color(series)}
              />
            ) : null,
          )}
        </g>,
      )
      base = top
    }
  } else {
    for (const series of vis) {
      const isDefined = (index: number): boolean => value(series, index) !== null
      /** Whether this place is joined by the line: it has a value and is not the separate place ("(no value)"). */
      const isJoined = (index: number): boolean => isDefined(index) && !apart.includes(index)
      const stroke = lineShape<number>()
        .defined(isJoined)
        .x((index) => xc(index))
        .y((index) => y(value(series, index) ?? 0))
      const fill =
        data.type === 'area'
          ? areaShape<number>()
              .defined(isJoined)
              .x((index) => xc(index))
              .y0(y(0))
              .y1((index) => y(value(series, index) ?? 0))
          : null
      // Dots: all of them when there are few points; with many, only isolated points with nothing on either side (a
      // line would not show them). The separate place is always a dot.
      const dots = indexes.filter(
        (index) =>
          isDefined(index) &&
          (count <= MAX_MARKED_POINTS || !isJoined(index) || (!isJoined(index - 1) && !isJoined(index + 1))),
      )

      marks.push(
        <g key={series.key}>
          {fill === null ? null : <path d={fill(indexes) ?? ''} fill={color(series)} fillOpacity={0.1} />}
          <path
            d={stroke(indexes) ?? ''}
            fill="none"
            stroke={color(series)}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {dots.map((index) => (
            <circle
              key={index}
              className="dot"
              cx={xc(index)}
              cy={y(value(series, index) ?? 0)}
              r={4}
              fill={color(series)}
            />
          ))}
        </g>,
      )

      if (spec.showValues) {
        let last = -1

        for (const index of indexes) {
          if (isDefined(index)) {
            last = index
          }
        }

        // With one series, every point (as far as there is room); with several, only the last point.
        for (const index of vis.length === 1 ? indexes : last >= 0 ? [last] : []) {
          const amount = value(series, index)

          if (amount !== null) {
            labels.push({
              key: `${series.key}:${index}`,
              x: xc(index),
              y: y(amount) - 8,
              text: formatTick(t.intl, amount),
              anchor: vis.length === 1 ? 'middle' : 'end',
            })
          }
        }
      }
    }
  }

  // Value labels are written only as far as there is room, not a number on every point.
  //   One per category (stack total, single series)     when the text is wider than the category, some are skipped
  //   Grouped bars (one per series in each category)    written only when every label fits in the space of one bar
  //   Several series of lines or areas                  only the last point of each series, so written as is
  const widest = labels.reduce((max, label) => Math.max(max, textWidth(label.text)), 0)
  const isGrouped = data.type === 'bar' && !isStacked && vis.length > 1
  const isEndOnly = data.type !== 'bar' && vis.length > 1
  let shown = labels

  if (isGrouped) {
    shown = band / vis.length >= widest + 2 ? labels : []
  } else if (!isEndOnly && band < widest + 2) {
    const every = Math.max(1, Math.ceil((widest + 4) / Math.max(band, 0.01)))

    shown = labels.filter((_, at) => at % every === 0)
  }

  const partialIndex = data.notes.partialIndex
  const cutLeft = partialIndex === null ? 0 : round(margin.l + partialIndex * band)
  const body = withPartial(
    marks,
    clipId,
    partialIndex === null ? null : { x: cutLeft, y: 0, width: round(band), height },
    [
      { x: 0, y: 0, width: cutLeft, height },
      { x: cutLeft + round(band), y: 0, width: width - cutLeft - round(band), height },
    ],
  )

  return {
    margin,
    band,
    count,
    grid,
    marks: (
      <>
        {body}
        {shown.map((label) => (
          <text key={label.key} className="tk" x={label.x} y={label.y} textAnchor={label.anchor}>
            {label.text}
          </text>
        ))}
      </>
    ),
    tip: (index) => tipOf(data, spec, frame, index, t, color),
  }
}

function buildHorizontal(props: Plot, clipId: string): Scene {
  const { data, spec, width, height, theme, hidden, t } = props
  const frame = frameOf(data, spec, hidden, t, width)
  const { stacking, axis, margin, names, titles } = frame
  const { vis, mode, value } = stacking
  const count = data.categories.length
  const plotWidth = Math.max(1, width - margin.l - margin.r)
  const plotHeight = Math.max(1, height - margin.t - margin.b)
  const band = plotHeight / Math.max(1, count)
  const x = (amount: number): number => round(margin.l + axis.position(amount) * plotWidth)
  const yc = (index: number): number => round(margin.t + (index + 0.5) * band)
  const color = (series: ChartSeries): string => seriesColor(theme, series.color)
  const hasZero = axis.ticks.includes(0)
  const indexes = Array.from({ length: count }, (_, index) => index)
  const labelWidth = margin.l - 12 - (names.category === null ? 0 : AXIS_NAME)
  // Names are written only as far as the line height (13px) allows.
  const everyName = Math.max(1, Math.ceil(13 / Math.max(band, 0.01)))
  const tickY = height - 7 - (names.value === null ? 0 : AXIS_NAME)
  const grid = (
    <>
      {axis.ticks.map((tick, at) => (
        <g key={tick}>
          <line
            className={tick === 0 || (!hasZero && at === 0) ? 'ax' : 'gr'}
            x1={x(tick)}
            x2={x(tick)}
            y1={margin.t}
            y2={margin.t + plotHeight}
          />
          <text className="tk" x={x(tick)} y={tickY} textAnchor="middle">
            {axis.label(tick)}
          </text>
        </g>
      ))}
      {indexes.map((index) =>
        index % everyName === 0 ? (
          <text key={index} className="tk" x={margin.l - 8} y={yc(index) + 4} textAnchor="end">
            {fitText(titles[index] ?? '', labelWidth)}
          </text>
        ) : null,
      )}
      {names.value === null ? null : (
        <text className="tk" x={round(margin.l + plotWidth / 2)} y={height - 5} textAnchor="middle">
          {fitText(names.value, plotWidth)}
        </text>
      )}
      {names.category === null ? null : (
        <text
          className="tk"
          transform={`translate(11 ${round(margin.t + plotHeight / 2)}) rotate(-90)`}
          textAnchor="middle"
        >
          {fitText(names.category, plotHeight)}
        </text>
      )}
    </>
  )

  const marks: ReactNode[] = []
  const labels: { key: string; x: number; y: number; text: string; index: number }[] = []
  const isStacked = mode !== 'none'

  if (isStacked) {
    const barHeight = Math.max(1, Math.min(24, band - (band >= 8 ? 2 : band >= 4 ? 1 : 0)))
    const gap = barHeight >= 6 ? 2 : 0
    const paths = vis.map(() => '')

    for (const index of indexes) {
      const top = round(yc(index) - barHeight / 2)
      let up = 0
      let down = 0
      let lastUp = -1
      let lastDown = -1

      vis.forEach((series, at) => {
        const amount = value(series, index)

        if (amount !== null && amount > 0) {
          lastUp = at
        } else if (amount !== null && amount < 0) {
          lastDown = at
        }
      })

      vis.forEach((series, at) => {
        const amount = value(series, index)

        if (amount === null || amount === 0) {
          return
        }

        if (amount > 0) {
          const left = x(up) + (up > 0 ? gap : 0)
          const barWidth = Math.max(0.6, x(up + amount) - left)

          paths[at] += barPath(round(left), top, round(barWidth), round(barHeight), at === lastUp ? 4 : 0, 'right')
          up += amount
        } else if (mode === 'stacked') {
          const left = x(down + amount)
          const barWidth = Math.max(0.6, x(down) - left - (down < 0 ? gap : 0))

          paths[at] += barPath(left, top, round(barWidth), round(barHeight), at === lastDown ? 4 : 0, 'left')
          down += amount
        }
      })

      if (spec.showValues && mode === 'stacked' && up > 0) {
        labels.push({ key: `total:${index}`, x: x(up) + 6, y: yc(index) + 4, text: formatTick(t.intl, up), index })
      }
    }

    vis.forEach((series, at) => {
      marks.push(<path key={series.key} d={paths[at]} fill={color(series)} />)
    })
  } else {
    const slots = Math.max(1, vis.length)
    const groupHeight = Math.min(band - groupAir(band), slots * 26)
    const slot = groupHeight / slots
    const barHeight = Math.max(1, Math.min(24, slot - (slot >= 6 ? 2 : 0)))
    const zero = x(0)

    vis.forEach((series, at) => {
      let path = ''

      for (const index of indexes) {
        const amount = value(series, index)

        if (amount === null || amount === 0) {
          continue
        }

        const top = round(yc(index) - groupHeight / 2 + at * slot + (slot - barHeight) / 2)

        path +=
          amount > 0
            ? barPath(zero, top, round(x(amount) - zero), round(barHeight), 4, 'right')
            : barPath(x(amount), top, round(zero - x(amount)), round(barHeight), 4, 'left')

        if (spec.showValues && amount > 0) {
          labels.push({
            key: `${series.key}:${index}`,
            x: x(amount) + 6,
            y: round(top + barHeight / 2 + 4),
            text: formatTick(t.intl, amount),
            index,
          })
        }
      }

      marks.push(<path key={series.key} d={path} fill={color(series)} />)
    })
  }

  // Value labels: only when the space of one bar is at least the text height (12px).
  const perCategory = isStacked ? 1 : Math.max(1, vis.length)
  const shown = band / perCategory >= 12 ? labels : []
  const partialIndex = data.notes.partialIndex
  const cutTop = partialIndex === null ? 0 : round(margin.t + partialIndex * band)
  const body = withPartial(
    marks,
    clipId,
    partialIndex === null ? null : { x: 0, y: cutTop, width, height: round(band) },
    [
      { x: 0, y: 0, width, height: cutTop },
      { x: 0, y: cutTop + round(band), width, height: height - cutTop - round(band) },
    ],
  )

  return {
    margin,
    band,
    count,
    grid,
    marks: (
      <>
        {body}
        {shown.map((label) => (
          <text key={label.key} className="tk" x={label.x} y={label.y} textAnchor="start">
            {label.text}
          </text>
        ))}
      </>
    ),
    tip: (index) => tipOf(data, spec, frame, index, t, color),
  }
}

export function XYChart({ data, spec, width, height, theme, hidden, label, t }: PlotProps<XYData>) {
  const horizontal = isHorizontal(data, spec)
  const clipId = `fx-chart-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  /** The position of the category under the pointer, and the position of the pointer. */
  const [hover, setHover] = useState<{ index: number; x: number; y: number } | null>(null)
  const scene = useMemo(() => {
    const plot = { data, spec, width, height, theme, hidden, t }

    return horizontal ? buildHorizontal(plot, clipId) : buildVertical(plot, clipId)
  }, [data, spec, width, height, theme, hidden, t, horizontal, clipId])
  const { margin, band, count } = scene

  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - box.left
    const py = event.clientY - box.top
    const index = Math.floor((horizontal ? py - margin.t : px - margin.l) / band)
    const isInside = horizontal ? px >= 0 && px <= width : py >= margin.t && py <= height - margin.b

    setHover(isInside && index >= 0 && index < count ? { index, x: px, y: py } : null)
  }

  const center = hover === null ? 0 : round((horizontal ? margin.t : margin.l) + (hover.index + 0.5) * band)

  return (
    <>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        onMouseMove={onMove}
        onMouseLeave={() => {
          setHover(null)
        }}
      >
        {scene.grid}
        {hover === null ? null : horizontal ? (
          <line className="cross" x1={margin.l} x2={width - margin.r} y1={center} y2={center} />
        ) : (
          <line className="cross" x1={center} x2={center} y1={margin.t} y2={height - margin.b} />
        )}
        {scene.marks}
      </svg>
      {hover === null ? null : (
        <Tip
          content={scene.tip(hover.index)}
          x={horizontal ? hover.x : center}
          y={horizontal ? center - 20 : margin.t + 6}
          boundX={width}
          boundY={height}
        />
      )}
    </>
  )
}
