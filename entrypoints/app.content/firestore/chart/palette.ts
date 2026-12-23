// The colors of the series (2026-12-15, result charts), one set each for the console's light theme and dark theme. The
// dark set is not the light one inverted; its values were chosen separately on that background (#212121).
//
// Both sets were checked for telling neighbors apart with color vision deficiency (ΔE) and for the lightness band
// (2026-12-14 and 12-15). In the light set, four slots have low contrast on a white background, so color is never the
// only cue: with two or more series there is a legend, the tooltip gives the name together with the value, and the user
// can go back to the table view.
//
// Rules:
//
// - A color **follows its series**: the aggregation decides the slot (`color` in aggregate.ts: ranked by largest
//   value). The chart type, the sort and hiding in the legend do not change colors.
// - There are eight and no more. A ninth is not made: the aggregation groups it into 'Other' or cuts it off. 'Other' is
//   gray (slot -1).
// - Text does not take the series color. Only marks (bars, lines, points, legend dots) take color.

export type ChartTheme = 'light' | 'dark'

const SERIES: { [theme in ChartTheme]: readonly string[] } = {
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
}

/** The color of 'Other' and of a series without a slot. */
const OTHER: { [theme in ChartTheme]: string } = {
  dark: '#8d9199',
  light: '#80868b',
}

/**
 * The color of a series. `index` is the slot given by the aggregation (0 to 7), and 'Other' is -1. If the slot is
 * outside the palette, it is the color of 'Other' (colors are not reused in a cycle).
 */
export function seriesColor(theme: ChartTheme, index: number): string {
  return SERIES[theme][index] ?? OTHER[theme]
}

/**
 * The background and text colors used by the exported picture (SVG, PNG). The chart on screen uses the console's theme
 * variables, but a file does not know those variables. The values were measured in the console's two themes
 * (2026-12-15: background, text 1 and 2).
 */
export const SURFACE: { [theme in ChartTheme]: { background: string; ink: string; inkSoft: string; grid: string } } = {
  dark: {
    background: '#212121',
    ink: 'rgba(255, 255, 255, 0.9)',
    inkSoft: 'rgba(255, 255, 255, 0.6)',
    grid: 'rgba(255, 255, 255, 0.12)',
  },
  light: {
    background: '#ffffff',
    ink: 'rgba(0, 0, 0, 0.9)',
    inkSoft: 'rgba(0, 0, 0, 0.6)',
    grid: 'rgba(0, 0, 0, 0.12)',
  },
}
