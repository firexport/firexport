import { useLayoutEffect, useRef } from 'react'

// The chart's tooltip (2026-12-15, result chart). It tells the values of the band (bar, point, slice) under the
// pointer. It follows `.rc-tip` of the chosen mockup: a title line, one line per series with a color dot, name and
// value, and a total line (when the sum of the split series means something).
//
// Its position is set from its own width, measured after rendering. It sits to the right of the anchor point and flips
// to the left when it would overflow (the mockup's `left = cx + 14 + w > W ? cx - 14 - w : cx + 14`). That is why a
// layout effect writes `left` and `top` instead of React (if both wrote the same value, one would erase the other).

export type TipRow = {
  key: string
  /** The color of the series. Without one, no color dot is drawn. */
  color: string | null
  name: string
  value: string
}

export type TipContent = {
  title: string
  rows: TipRow[]
  /** The total line: name and value. Null if there is none. */
  total: { name: string; value: string } | null
}

type Props = {
  content: TipContent
  /** The anchor point (pixels within the chart area). */
  x: number
  y: number
  /** The width and height of the chart area. The tooltip does not leave it. */
  boundX: number
  boundY: number
}

/** The gap between the anchor point and the tooltip. */
const OFFSET = 14

export function Tip({ content, x, y, boundX, boundY }: Props) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = ref.current

    if (element === null) {
      return
    }

    const width = element.offsetWidth
    const height = element.offsetHeight
    const left = x + OFFSET + width > boundX ? Math.max(0, x - OFFSET - width) : x + OFFSET
    const top = Math.max(0, Math.min(y, boundY - height))

    element.style.left = `${left}px`
    element.style.top = `${top}px`
  })

  return (
    <div ref={ref} className="rc-tip" role="presentation">
      <b>{content.title}</b>
      {content.rows.map((row) => (
        <div key={row.key}>
          {row.color === null ? null : <i style={{ color: row.color }} />}
          <span>{row.name}</span>
          <span>{row.value}</span>
        </div>
      ))}
      {content.total === null ? null : (
        <div className="sum">
          <span>{content.total.name}</span>
          <span>{content.total.value}</span>
        </div>
      )}
    </div>
  )
}
