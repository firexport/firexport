import { useMemo, useState } from 'react'
import type { MouseEvent } from 'react'

import type { HistogramData } from '../aggregate'
import { columnName, fitText, formatRange, formatTick, formatValue, textWidth } from '../labels'
import { seriesColor } from '../palette'
import { barPath, clean, round, valueAxis } from './axis'
import { Tip } from './Tip'
import { AXIS_NAME, MARGIN } from './types'
import type { Margin, PlotProps } from './types'

// Histogram (2026-12-15, result charts): the distribution of one number. Each bin (the aggregation decides them) has
// one bar with its count. It is exactly `drawHist` of the chosen design: a bar fills the whole width of its bin (1px
// gap), and about six tick labels are placed at the **boundaries** of the bins.

/** Left margin: grows when the tick labels of the value axis are long. The same rule as for XY charts. */
function marginOf(labels: readonly string[], hasNames: boolean): Margin {
  const widest = labels.reduce((max, label) => Math.max(max, textWidth(label)), 0)

  return {
    l: Math.max(MARGIN.l, Math.ceil(widest) + 14) + (hasNames ? AXIS_NAME : 0),
    r: MARGIN.r,
    t: MARGIN.t,
    b: MARGIN.b + (hasNames ? AXIS_NAME : 0),
  }
}

export function HistogramChart({ data, spec, width, height, theme, label, t }: PlotProps<HistogramData>) {
  const [hover, setHover] = useState<number | null>(null)
  const scene = useMemo(() => {
    const bins = data.counts.length
    const axis = valueAxis({
      min: 0,
      max: data.counts.reduce((max, count) => Math.max(max, count), 0),
      includeZero: true,
      log: false,
      percent: false,
      count: 4,
      intl: t.intl,
    })
    const margin = marginOf(axis.ticks.map(axis.label), spec.axisNames)

    if (spec.showValues) {
      margin.t += 12
    }

    const plotWidth = Math.max(1, width - margin.l - margin.r)
    const plotHeight = Math.max(1, height - margin.t - margin.b)
    const band = plotWidth / Math.max(1, bins)
    const y = (amount: number): number => round(margin.t + plotHeight - axis.position(amount) * plotHeight)
    const edge = (index: number): number => clean(data.start + index * data.step)
    const every = Math.max(1, Math.ceil(bins / 6))
    const edges: number[] = []

    for (let index = 0; index <= bins; index += every) {
      edges.push(index)
    }

    let path = ''

    data.counts.forEach((count, index) => {
      if (count > 0) {
        path += barPath(
          round(margin.l + index * band + 0.5),
          y(count),
          round(Math.max(1, band - 1)),
          round(y(0) - y(count)),
          band > 6 ? 2 : 0,
        )
      }
    })

    // Value labels only when they fit the width of a bin.
    const widest = data.counts.reduce((max, count) => Math.max(max, textWidth(formatTick(t.intl, count))), 0)

    return {
      bins,
      axis,
      margin,
      plotWidth,
      plotHeight,
      band,
      y,
      edge,
      edges,
      path,
      hasLabels: spec.showValues && band >= widest + 2,
    }
  }, [data, spec.axisNames, spec.showValues, width, height, t])
  const { bins, axis, margin, plotWidth, plotHeight, band, y, edge, edges, path, hasLabels } = scene
  const tickY = height - 7 - (spec.axisNames ? AXIS_NAME : 0)

  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - box.left
    const py = event.clientY - box.top
    const index = Math.floor((px - margin.l) / band)

    setHover(py >= margin.t && py <= height - margin.b && index >= 0 && index < bins ? index : null)
  }

  const center = hover === null ? 0 : round(margin.l + (hover + 0.5) * band)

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
        {axis.ticks.map((tick) => (
          <g key={tick}>
            <line className={tick === 0 ? 'ax' : 'gr'} x1={margin.l} x2={width - margin.r} y1={y(tick)} y2={y(tick)} />
            <text className="tk" x={margin.l - 8} y={y(tick) + 4} textAnchor="end">
              {axis.label(tick)}
            </text>
          </g>
        ))}
        {edges.map((index) => (
          <text key={index} className="tk" x={round(margin.l + index * band)} y={tickY} textAnchor="middle">
            {formatTick(t.intl, edge(index))}
          </text>
        ))}
        {spec.axisNames ? (
          <>
            <text className="tk" x={round(margin.l + plotWidth / 2)} y={height - 5} textAnchor="middle">
              {fitText(spec.labels?.x ?? columnName(data.column), plotWidth)}
            </text>
            <text
              className="tk"
              transform={`translate(11 ${round(margin.t + plotHeight / 2)}) rotate(-90)`}
              textAnchor="middle"
            >
              {fitText(spec.labels?.y ?? t.resultChart.rowCount, plotHeight)}
            </text>
          </>
        ) : null}
        {hover === null ? null : (
          <line className="cross" x1={center} x2={center} y1={margin.t} y2={height - margin.b} />
        )}
        <path d={path} fill={seriesColor(theme, 0)} />
        {hasLabels
          ? data.counts.map((count, index) =>
              count > 0 ? (
                <text
                  key={index}
                  className="tk"
                  x={round(margin.l + (index + 0.5) * band)}
                  y={y(count) - 5}
                  textAnchor="middle"
                >
                  {formatTick(t.intl, count)}
                </text>
              ) : null,
            )
          : null}
      </svg>
      {hover === null ? null : (
        <Tip
          content={{
            title: formatRange(t.intl, edge(hover), edge(hover + 1)),
            rows: [
              {
                key: 'count',
                color: seriesColor(theme, 0),
                name: t.resultChart.rowCount,
                value: formatValue(t.intl, data.counts[hover] ?? 0),
              },
            ],
            total: null,
          }}
          x={center}
          y={margin.t + 6}
          boundX={width}
          boundY={height}
        />
      )}
    </>
  )
}
