import { currentProjectPlan, isProjectBlocked, subscribeProjectPlan } from '../../plan/projectPlan'
import { renewChartGemini } from '../chart/gemini'
import type { TableProfile } from '../chart/profile'
import { showChartSource, shownChartSource } from '../chart/source'
import type { ChartSource } from '../chart/source'
import { alignChartScope, readChartScope, subscribeChartState } from '../chart/state'

// The chart of a script result (2026-12-16, stage 3; the header row `[Export ⋮] [Chart]`). The button and the chart
// area are those of the console result's chart (chart/), used as they are. On the console's own screens the gate
// (chart/gate.tsx) decides the run of the screen, but here **the screen decides**: the console empties the data area,
// so that gate cannot find the result card (the gate does not clear the run of this screen).
//
// The decisions are the same as the gate's: when a new run arrives in a scope that is in the chart view, settings that
// pointed to columns that are gone are released before drawing, and Gemini's pending question and failure line about
// the previous result are cleared. It also decides again when the view (the button was pressed) or the plan changes.

let greetedRunKey: string | null = null

/**
 * Puts this screen's run on the chart and keeps it there while the result changes. The returned function stops keeping
 * it (it does not clear the run: see `clearJsQueryChart`).
 */
export function watchJsQueryChart(source: ChartSource): () => void {
  const sync = () => {
    try {
      showJsQueryChart(source)
    } catch (e) {
      console.log(e)
    }
  }

  sync()

  const offState = subscribeChartState(sync)
  const offPlan = subscribeProjectPlan(sync)

  return () => {
    offState()
    offPlan()
  }
}

function showJsQueryChart(source: ChartSource): void {
  const scope = readChartScope(source.scope)
  // In a blocked project the chart does not appear by itself: it is the table (same as the gate).
  const isChart = scope.view === 'chart' && source.rowCount > 0 && !isProjectBlocked(currentProjectPlan())

  if (isChart && scope.runKey !== source.runKey) {
    try {
      alignChartScope(source.scope, source.runKey, source.model().input.profile)
    } catch (e) {
      console.log(e)
    }
  }

  showChartSource(source)

  const shown = shownChartSource() ?? source

  if (isChart && greetedRunKey !== shown.runKey) {
    if (greetedRunKey !== null) {
      renewChartGemini(shown.scope, shown.runKey, profileOf(shown))
    }

    greetedRunKey = shown.runKey
  }
}

/**
 * Clears the run of that scope if it is the one shown: the result is no longer a table, or the screen was unmounted.
 * Runs of other screens are not touched.
 */
export function clearJsQueryChart(scope: string): void {
  if (shownChartSource()?.scope === scope) {
    showChartSource(null)
  }
}

function profileOf(source: ChartSource): TableProfile | null {
  try {
    return source.model().input.profile
  } catch (e) {
    console.log(e)

    return null
  }
}

/** @internal For tests only. */
export function resetJsQueryChart(): void {
  greetedRunKey = null
}
