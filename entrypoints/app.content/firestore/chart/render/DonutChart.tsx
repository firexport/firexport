import { arc as arcShape } from 'd3-shape'
import { useMemo, useState } from 'react'
import type { MouseEvent } from 'react'

import type { DonutData } from '../aggregate'
import { categoryName, formatCompact, formatPercent, formatValue, valueName } from '../labels'
import { seriesColor } from '../palette'
import { round } from './axis'
import { Tip } from './Tip'
import type { PlotProps } from './types'

// Donut (2026-12-15, result charts): up to six slices plus 'Other' (the aggregation decides). It is exactly `drawDonut`
// of the chosen design: the outer radius is 18px less than half the shorter side of the picture, the thickness is 0.3
// times that, the gap between slices is 2px, and the total and its name are in the center.
//
// The design gave the value of a slice with `<title>` (the browser's default tooltip). Here it is given with the same
// tooltip as in the other charts, because the default tooltip appears after a long delay.
//
// A hidden slice is not drawn and is left out of the total too (same as the design).

type Slice = { key: string; name: string; color: string; value: number; start: number; end: number }

/**
 * The minimum angle (in radians) of a slice that gets a value label. The text of a thinner slice overlaps its
 * neighbors.
 */
const MIN_LABEL_ANGLE = 0.25

export function DonutChart({ data, spec, width, height, theme, hidden, label, t }: PlotProps<DonutData>) {
  const [hover, setHover] = useState<string | null>(null)
  const scene = useMemo(() => {
    const parts = data.parts.filter((part) => !hidden.includes(part.key))
    const total = parts.reduce((sum, part) => sum + part.value, 0)
    const cx = round(width / 2)
    const cy = round(height / 2)
    // Room for the value labels outside the ring.
    const outer = Math.max(8, Math.min(width, height) / 2 - 18 - (spec.showValues ? 14 : 0))
    const thick = outer * 0.3
    const middle = outer - thick / 2
    let from = 0
    const slices: Slice[] = parts.map((part) => {
      const start = from
      const end = start + (total > 0 ? (part.value / total) * Math.PI * 2 : 0)

      from = end

      return {
        key: part.key,
        name: data.field === null ? valueName(t, data.value) : categoryName(t, part.label, null, false),
        color: seriesColor(theme, part.color),
        value: part.value,
        start,
        end,
      }
    })
    const shape = arcShape<Slice>()
      .innerRadius(outer - thick)
      .outerRadius(outer)
      .startAngle((slice) => slice.start)
      .endAngle((slice) => slice.end)
      // 2px between slices (measured at the middle of the ring). With one slice there is no gap.
      .padAngle(slices.length > 1 ? 2 / middle : 0)
      .padRadius(middle)

    return { total, cx, cy, outer, inner: outer - thick, slices, shape }
  }, [data, spec.showValues, width, height, theme, hidden, t])
  const { total, cx, cy, outer, inner, slices, shape } = scene

  // When the pointer is over the ring, it points to the slice at that angle, measured clockwise from 12 o'clock (the
  // same direction the slices are drawn).
  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const dx = event.clientX - box.left - cx
    const dy = event.clientY - box.top - cy
    const distance = Math.hypot(dx, dy)

    if (distance < inner || distance > outer) {
      setHover(null)

      return
    }

    const angle = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2)

    setHover(slices.find((slice) => angle >= slice.start && angle < slice.end)?.key ?? null)
  }

  const hovered = hover === null ? undefined : slices.find((slice) => slice.key === hover)
  const centroid = hovered === undefined ? null : shape.centroid(hovered)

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
        <g transform={`translate(${cx} ${cy})`}>
          {slices.map((slice) =>
            slice.end > slice.start ? <path key={slice.key} d={shape(slice) ?? ''} fill={slice.color} /> : null,
          )}
          {spec.showValues
            ? slices.map((slice) => {
                if (slice.end - slice.start < MIN_LABEL_ANGLE) {
                  return null
                }

                const angle = (slice.start + slice.end) / 2 - Math.PI / 2
                const x = Math.cos(angle) * (outer + 8)
                const y = Math.sin(angle) * (outer + 8)

                return (
                  <text
                    key={slice.key}
                    className="tk"
                    x={round(x)}
                    y={round(y + 4)}
                    textAnchor={Math.abs(x) < 8 ? 'middle' : x > 0 ? 'start' : 'end'}
                  >
                    {formatCompact(t.intl, slice.value)}
                  </text>
                )
              })
            : null}
        </g>
        <text className="mid" x={cx} y={cy + 2} textAnchor="middle">
          {formatCompact(t.intl, total)}
        </text>
        <text className="sub" x={cx} y={cy + 24} textAnchor="middle">
          {valueName(t, data.value)}
        </text>
      </svg>
      {hovered === undefined || centroid === null ? null : (
        <Tip
          content={{
            title: hovered.name,
            rows: [
              {
                key: hovered.key,
                color: hovered.color,
                name: total > 0 ? formatPercent(t.intl, (hovered.value / total) * 100) : '',
                value: formatValue(t.intl, hovered.value),
              },
            ],
            total: null,
          }}
          x={cx + centroid[0]}
          y={cy + centroid[1] - 20}
          boundX={width}
          boundY={height}
        />
      )}
    </>
  )
}
