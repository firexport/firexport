import { useMessages } from '../../../../utils/i18n/current'
import { allowInProject, isProjectBlocked, useProjectPlan } from '../../plan/projectPlan'
import { BarChartIcon } from '../../ui/icons'
import { NewsDot, useNewsSpot } from '../../ui/NewsMark'
import { drawChart } from './drawn'
import { useChartScope, useShownChartSource } from './hooks'
import type { ChartSource } from './source'
import { readChartScope, setChartView } from './state'
import { forgetChartShown } from './track'

// The **chart button** in the result header (2026-12-15, result charts; `.rc-toggle` of the chosen design). An icon
// button right next to Export: a click shows the chart in place of the table, and another click brings the table back.
// It looks pressed while the chart is in view (`aria-pressed`).
//
// The gate attaches and removes it (gate.tsx), and only when there is a run record that is the same as the run on
// screen. With 0 results it is disabled like Export.
//
// So that the first click does not have to wait, what to draw is computed in advance when the pointer enters (table
// model, profile, suggestions, aggregation: CPU only, with 0 network requests and 0 reads). The results are remembered
// per run (source.ts · drawn.ts), so the click only draws.
//
// In a project blocked by the plan, a click opens the pricing window and no chart is shown (`allowInProject` in
// plan/projectPlan.ts).
//
// While the feature is new, the button has a news dot (ui/NewsMark.tsx; `result-chart` in utils/news.ts). It goes away
// on a click.

/** Computes the chart of the run in advance. Does not throw. */
export function warmChart(source: ChartSource): void {
  try {
    const scope = readChartScope(source.scope)

    drawChart(source.model(), scope.ai?.patch ?? null, scope.user)
  } catch (e) {
    console.log(e)
  }
}

export function ChartButton() {
  const t = useMessages()
  const source = useShownChartSource()
  const scope = useChartScope(source?.scope ?? '')
  const plan = useProjectPlan()
  const newsSpot = useNewsSpot('result-chart')

  if (source === null) {
    return null
  }

  // In a blocked project no chart is shown (the gate), so the button does not look pressed either.
  const isChart = scope.view === 'chart' && !isProjectBlocked(plan)

  return (
    <button
      type="button"
      className="rc-toggle"
      aria-pressed={isChart}
      aria-label={t.resultChart.button}
      title={t.resultChart.button}
      disabled={source.rowCount === 0}
      onPointerEnter={() => {
        if (!isChart && source.rowCount > 0) {
          // Does not block the frame in which the pointer entered.
          setTimeout(() => {
            warmChart(source)
          }, 0)
        }
      }}
      onClick={(event) => {
        // The result header belongs to the console, so clicks are kept from leaking to it.
        event.stopPropagation()
        newsSpot.open()

        if (isChart) {
          forgetChartShown()
          setChartView(source.scope, 'table')
          return
        }

        if (allowInProject('result_chart')) {
          newsSpot.use()
          setChartView(source.scope, 'chart')
        }
      }}
    >
      <span className="icon">
        <BarChartIcon />
      </span>
      {newsSpot.hasDot ? <NewsDot /> : null}
    </button>
  )
}
