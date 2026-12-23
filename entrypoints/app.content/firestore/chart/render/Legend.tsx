import { legendText, shorten } from '../labels'

// Legend (2026-12-15, result charts): shown when there are two or more series (series are not told apart by color
// alone). A click hides a series and another click shows it. A hidden series is struck through and its color dot keeps
// only an outline (`.rc-leg.off` of the chosen design).
//
// Only the dot (`<i>`) takes the color; the name keeps the text color. The dot's color is given as inline `color` and
// the style paints it with `currentColor` (style.scss declares no new CSS variables; the contract in
// test/console.probe.test.ts).

export type LegendItem = {
  key: string
  name: string
  /** A short value after the name (the percentage of a donut). It stays even when a long name is shortened. */
  detail?: string
  color: string
  hidden: boolean
}

type Props = {
  items: readonly LegendItem[]
  onToggle: (key: string) => void
  /**
   * The left margin of the picture when the legend is on top, so that it lines up with the left end of the plot area.
   * null when it is at the side.
   */
  inset: number | null
}

/**
 * The maximum number of characters of a name in the legend. A longer one is shortened, and the full name is in `title`.
 */
const MAX_NAME = 28

export function Legend({ items, onToggle, inset }: Props) {
  return (
    <div
      className={inset === null ? 'rc-legend side' : 'rc-legend'}
      style={inset === null ? undefined : { marginLeft: inset }}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className={item.hidden ? 'rc-leg off' : 'rc-leg'}
          aria-pressed={!item.hidden}
          title={legendText(item.name, item.detail)}
          onClick={() => {
            onToggle(item.key)
          }}
        >
          <i style={{ color: item.color }} />
          {legendText(shorten(item.name, MAX_NAME), item.detail)}
        </button>
      ))}
    </div>
  )
}
