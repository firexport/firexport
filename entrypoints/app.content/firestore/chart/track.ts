import { trackConsoleTool, trackUiView } from '../../views'
import type { ChartSource } from './source'
import type { ChartType } from './spec'

// The chart's analytics events (2026-12-15, result chart; the meaning of the values is in the `result_chart*` comments
// of background/analytics/views.ts). They carry only the screen (`screen`) and words from closed sets. Field names,
// values, paths, queries and titles are not sent.

/**
 * The `setting` of `result_chart_edit`: the settings panel's entries (the words among `PanelRowKey` in panel.ts that
 * are sent), the alternative chips, and reset.
 */
export type ChartEditSetting =
  | 'type'
  | 'x'
  | 'timeUnit'
  | 'y'
  | 'agg'
  | 'series'
  | 'sort'
  | 'top'
  | 'stack'
  | 'bins'
  | 'orientation'
  | 'logScale'
  | 'zeroBase'
  | 'showValues'
  | 'legend'
  | 'title'
  | 'axisNames'
  | 'candidate'
  | 'reset'

export type ChartExportFormat = 'png_copy' | 'png_save' | 'svg_save' | 'data_copy'

/**
 * The last run that sent `ui_view`. The chart of the same run mounting again (after a visit to the "Query explain" tab)
 * is not counted.
 */
let shownRunKey: string | null = null

/**
 * A chart was drawn: one event when it is first drawn after the button is pressed, and one when a new result is drawn
 * while the chart view is on. A null `type` means the result has no field to draw.
 */
export function trackChartShown(source: ChartSource, type: ChartType | null): void {
  if (shownRunKey === source.runKey) {
    return
  }

  shownRunKey = source.runKey
  trackUiView('result_chart', { screen: source.screen, chart_type: type ?? 'none' })
}

/** Went back to the table. Opening the chart again for the same run counts as one more. */
export function forgetChartShown(): void {
  shownRunKey = null
}

export function trackChartEdit(source: ChartSource, setting: ChartEditSetting, type: ChartType): void {
  trackConsoleTool('result_chart_edit', { screen: source.screen, setting, chart_type: type })
}

export function trackChartExport(source: ChartSource, format: ChartExportFormat, type: ChartType): void {
  trackConsoleTool('result_chart_export', { screen: source.screen, format, chart_type: type })
}

/** @internal For tests only. */
export function resetChartTrack(): void {
  shownRunKey = null
}
