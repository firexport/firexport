import type { KpiData } from '../aggregate'
import { fitText, formatValue, valueName } from '../labels'
import { round } from './axis'
import type { PlotProps } from './types'

// Number (2026-12-15, result charts): one value in large text with its name below (`drawNumber` of the chosen design).
// Several values (up to four; guard.ts) are placed side by side. If there is not enough room, the text shrinks.
//
// There is no hover layer: the picture is the value itself.

/** The font size of the big number (from the design) and the floor when it shrinks. */
const BIG = 52
const SMALLEST = 22

/** Estimated width of the big number: a digit is 0.58 times the font size, a comma or period 0.28 times. */
function bigWidth(text: string, size: number): number {
  let width = 0

  for (const char of text) {
    width +=
      (char === ',' || char === '.' || char === ' ' ? 0.28 : (char.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.58) * size
  }

  return width
}

export function KpiChart({ data, width, height, label, t }: PlotProps<KpiData>) {
  const count = Math.max(1, data.items.length)
  const column = width / count
  const texts = data.items.map((item) => formatValue(t.intl, item.number, item.exact))
  // All at the same size: the one at which the longest fits.
  const widest = texts.reduce((max, text) => Math.max(max, bigWidth(text, BIG)), 0)
  const size = widest > column - 32 ? Math.max(SMALLEST, Math.floor((BIG * (column - 32)) / widest)) : BIG

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
    >
      {data.items.map((item, index) => {
        const x = round(column * (index + 0.5))

        return (
          <g key={`${item.value.column ?? ''}:${item.value.agg}:${index}`}>
            <text
              className="big"
              x={x}
              y={round(height / 2 + 6)}
              textAnchor="middle"
              style={size === BIG ? undefined : { fontSize: size }}
            >
              {texts[index]}
            </text>
            <text className="sub" x={x} y={round(height / 2 + 36)} textAnchor="middle">
              {/* `fitText` estimates with 11px text, and the name is 13px. */}
              {fitText(valueName(t, item.value), (column - 16) * 0.85)}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
