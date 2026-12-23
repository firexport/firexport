import { useMemo, useState } from 'react'
import type { MouseEvent } from 'react'

import type { Messages } from '../../../../../utils/i18n/messages/en'
import type { ScatterData } from '../aggregate'
import { categoryName, columnName, fitText, formatTime, formatValue, seriesName, textWidth } from '../labels'
import { seriesColor } from '../palette'
import type { ChartSpec } from '../spec'
import { categoryTicks, continuousTimeTicks, round, valueAxis } from './axis'
import type { ValueAxis } from './axis'
import { Tip } from './Tip'
import { AXIS_NAME, MARGIN } from './types'
import type { Margin, PlotProps } from './types'

// Scatter chart (2026-12-15, result charts): one point per document. X is a number, a time or a category (the
// aggregation decides). It is exactly `drawScatter` of the chosen design: point radius 2.6, opacity 0.78, and with a
// category X or a numeric X with only a few values, the points are spread sideways a little (so that overlapping points
// do not look like one; the offset is set by the order of the points, so it is always the same).
//
// The design had no hover layer. Here the value of the nearest point is shown, because points are plotted so that their
// values can be read.

/** Points to the nearest point within this distance (in pixels) of the pointer. */
const PICK_RADIUS = 12

/**
 * Points are spread when a numeric X has at most this many different values. With more, the spread positions would
 * misrepresent the values.
 */
const JITTER_DISTINCT = 20

function yAxisOf(data: ScatterData, spec: ChartSpec, intl: string): ValueAxis {
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  for (const value of data.ys) {
    min = Math.min(min, value)
    max = Math.max(max, value)
  }

  return valueAxis({
    min: Number.isFinite(min) ? min : 0,
    max: Number.isFinite(max) ? max : 0,
    includeZero: spec.zeroBase,
    log: spec.logScale,
    percent: false,
    count: 4,
    intl,
  })
}

function marginOf(axis: ValueAxis, hasNames: boolean): Margin {
  const widest = axis.ticks.reduce((max, tick) => Math.max(max, textWidth(axis.label(tick))), 0)

  return {
    l: Math.max(MARGIN.l, Math.ceil(widest) + 14) + (hasNames ? AXIS_NAME : 0),
    r: MARGIN.r,
    t: MARGIN.t,
    b: MARGIN.b + (hasNames ? AXIS_NAME : 0),
  }
}

/** The left end of the plot area. A legend on top lines up with it. */
export function scatterInset(data: ScatterData, spec: ChartSpec, t: Messages): number {
  return marginOf(yAxisOf(data, spec, t.intl), spec.axisNames).l
}

export function ScatterChart({ data, spec, width, height, theme, hidden, label, t }: PlotProps<ScatterData>) {
  const [hover, setHover] = useState<number | null>(null)
  const scene = useMemo(() => {
    const yAxis = yAxisOf(data, spec, t.intl)
    const margin = marginOf(yAxis, spec.axisNames)
    const plotWidth = Math.max(1, width - margin.l - margin.r)
    const plotHeight = Math.max(1, height - margin.t - margin.b)
    const count = data.xs.length
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY

    for (const value of data.xs) {
      lo = Math.min(lo, value)
      hi = Math.max(hi, value)
    }

    if (!Number.isFinite(lo)) {
      lo = 0
      hi = 0
    }

    /** X ticks: position (in pixels) and text. */
    let ticks: { x: number; label: string }[]
    let xOf: (value: number, at: number) => number

    if (data.x.type === 'time') {
      const span = hi > lo ? hi - lo : 1

      xOf = (value) => margin.l + ((value - lo) / span) * plotWidth
      ticks = continuousTimeTicks(t, lo, hi, Math.floor(plotWidth / 90)).map((tick) => ({
        x: xOf(tick.time, 0),
        label: tick.label,
      }))
    } else if (data.x.type === 'number') {
      const xAxis = valueAxis({
        min: lo,
        max: hi,
        includeZero: spec.zeroBase,
        log: false,
        percent: false,
        count: Math.max(2, Math.min(5, Math.floor(plotWidth / 90))),
        intl: t.intl,
      })
      const isFew = new Set(data.xs).size <= JITTER_DISTINCT

      xOf = (value, at) => margin.l + xAxis.position(value) * plotWidth + (isFew ? (((at * 37) % 21) - 10) * 0.8 : 0)
      ticks = xAxis.ticks.map((tick) => ({ x: margin.l + xAxis.position(tick) * plotWidth, label: xAxis.label(tick) }))
    } else {
      const band = plotWidth / Math.max(1, data.x.categories.length)

      xOf = (value, at) => margin.l + (value + 0.5) * band + (((at * 37) % 41) - 20) * (band / 70)
      ticks = categoryTicks(t, data.x.categories, band).map((tick) => ({
        x: margin.l + (tick.index + 0.5) * band,
        label: tick.label,
      }))
    }

    const y = (value: number): number => round(margin.t + plotHeight - yAxis.position(value) * plotHeight)
    const shown = data.series.map((series) => !hidden.includes(series.key))
    /** The visible points: their position and the index of the original point. */
    const points: { at: number; x: number; y: number; group: number }[] = []

    for (let at = 0; at < count; at += 1) {
      const group = data.groups[at] ?? 0

      if (shown[group] === true) {
        points.push({ at, x: round(xOf(data.xs[at] as number, at)), y: y(data.ys[at] as number), group })
      }
    }

    return { yAxis, margin, plotWidth, plotHeight, ticks, y, points }
  }, [data, spec, width, height, hidden, t])
  const { yAxis, margin, plotWidth, plotHeight, ticks, y, points } = scene
  const tickY = height - 7 - (spec.axisNames ? AXIS_NAME : 0)
  const hasZero = yAxis.ticks.includes(0)

  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - box.left
    const py = event.clientY - box.top
    let best: number | null = null
    let bestDistance = PICK_RADIUS * PICK_RADIUS

    points.forEach((point, index) => {
      const distance = (point.x - px) ** 2 + (point.y - py) ** 2

      if (distance <= bestDistance) {
        best = index
        bestDistance = distance
      }
    })

    setHover(best)
  }

  const picked = hover === null ? undefined : points[hover]
  const pickedSeries = picked === undefined ? undefined : data.series[picked.group]
  const xValue = picked === undefined ? 0 : (data.xs[picked.at] as number)
  const xText =
    data.x.type === 'time'
      ? formatTime(t.intl, xValue)
      : data.x.type === 'number'
        ? formatValue(t.intl, xValue)
        : categoryName(t, data.x.categories[xValue]?.label ?? { kind: 'empty' }, null, false)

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
        {yAxis.ticks.map((tick, at) => (
          <g key={tick}>
            <line
              className={tick === 0 || (!hasZero && at === 0) ? 'ax' : 'gr'}
              x1={margin.l}
              x2={width - margin.r}
              y1={y(tick)}
              y2={y(tick)}
            />
            <text className="tk" x={margin.l - 8} y={y(tick) + 4} textAnchor="end">
              {yAxis.label(tick)}
            </text>
          </g>
        ))}
        {ticks.map((tick) => (
          <text key={`${tick.x}:${tick.label}`} className="tk" x={round(tick.x)} y={tickY} textAnchor="middle">
            {tick.label}
          </text>
        ))}
        {spec.axisNames ? (
          <>
            <text className="tk" x={round(margin.l + plotWidth / 2)} y={height - 5} textAnchor="middle">
              {fitText(spec.labels?.x ?? columnName(data.x.column), plotWidth)}
            </text>
            <text
              className="tk"
              transform={`translate(11 ${round(margin.t + plotHeight / 2)}) rotate(-90)`}
              textAnchor="middle"
            >
              {fitText(spec.labels?.y ?? columnName(data.y.column), plotHeight)}
            </text>
          </>
        ) : null}
        {data.series.map((series, group) => (
          <g key={series.key} fill={seriesColor(theme, series.color)} fillOpacity={0.78}>
            {points.map((point) =>
              point.group === group ? <circle key={point.at} cx={point.x} cy={point.y} r={2.6} /> : null,
            )}
          </g>
        ))}
        {picked === undefined ? null : <circle className="pick" cx={picked.x} cy={picked.y} r={5} />}
      </svg>
      {picked === undefined || pickedSeries === undefined ? null : (
        <Tip
          content={{
            title: data.splitBy === null ? xText : seriesName(t, pickedSeries.label),
            rows: [
              ...(data.splitBy === null
                ? []
                : [{ key: 'x', color: null, name: columnName(data.x.column), value: xText }]),
              {
                key: 'y',
                color: seriesColor(theme, pickedSeries.color),
                name: columnName(data.y.column),
                value: formatValue(t.intl, data.ys[picked.at]),
              },
            ],
            total: null,
          }}
          x={picked.x}
          y={picked.y - 20}
          boundX={width}
          boundY={height}
        />
      )}
    </>
  )
}
