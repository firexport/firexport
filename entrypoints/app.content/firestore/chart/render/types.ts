import type { Messages } from '../../../../../utils/i18n/messages/en'
import type { ChartTheme } from '../palette'
import type { ChartSpec } from '../spec'

/**
 * What a component that draws one chart receives: the values produced by aggregation (`data`), their settings, and the
 * size of the area to draw in.
 */
export type PlotProps<Data> = {
  data: Data
  spec: ChartSpec
  /** The size of the drawing (pixels). It is drawn at exactly this size, never stretched or shrunk. */
  width: number
  height: number
  theme: ChartTheme
  /** The keys of the series (slices) hidden in the legend. */
  hidden: readonly string[]
  /** The name of the drawing (the chart's title), read by screen readers. */
  label: string
  t: Messages
}

/**
 * The outer margin of the plot area: the tick text of the value axis goes on the left and that of the category axis at
 * the bottom.
 */
export type Margin = { l: number; r: number; t: number; b: number }

/** The margins of the chosen mockup. The left one grows when the tick text is long. */
export const MARGIN: Margin = { l: 48, r: 10, t: 8, b: 24 }

/** The height of one axis name line. Turning on "Axis names" adds this much to the margin. */
export const AXIS_NAME = 18
