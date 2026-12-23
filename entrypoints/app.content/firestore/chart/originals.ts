import { readCutValueOptions, writeCutValueOptions } from '../../../../utils/cutValueOptions'
import type { CutAnswer, CutPrompt } from '../CutValuesDialog'
import type { PipelineResult, PipelineRun } from '../pipeline'
import { cutDocumentCount, cutRestoreAccess, restoreCutValues } from '../pipelineOriginals'
import type { ChartInput } from './aggregate'
import type { ChartSpec } from './spec'
import { columnOf } from './table'

// The **originals of cut values** a chart uses (2026-12-15, result charts). When a charted field has cut values, the
// chart follows the same setting as export.
//
// Enterprise query editor results are rebuilt from the console's display cells, so strings over 500 characters arrive
// truncated (pipelineCells.ts). Among the values a chart uses, this matters only **where values are grouped by their
// text as it is**: X as a category, the split, and values whose distinct count is taken. Numbers, times and booleans
// are not truncated, and long text, arrays, bytes and vectors are not used by charts. Two values with the same first
// 500 characters are grouped into one category until the originals are read.
//
// The rules are the same as for export (header comment of pipelineOriginals.ts, `decideCutRestore` in useApp.tsx;
// decided 2026-12-14):
//
// - **Only when the value is really used, and only the documents that contain it.** It reads only the documents of
//   results that have a cut value in a column the drawn settings use as text. Documents where only other fields are
//   truncated are not read (export reads every document that has a cut value). It costs 1 read per document, which is
//   billed (the "Firexport" row of "Console usage").
// - **It follows the same setting** (`originals` in utils/cutValueOptions.ts). With `never` it draws the cut values
//   without asking. With `always` and access allowed it reads without asking. Otherwise the same dialog
//   (CutValuesDialog.tsx) is shown and the user chooses; only the button text says "chart". 'Don’t show again' writes
//   the chosen side to the setting. **The setting is read from storage at the very moment of deciding**: the screen
//   state (useCutOriginals.ts) briefly holds the default (`ask`) right after mount, and that is exactly when the chart
//   draws. When that value was used, someone who had set `never` got the dialog on every rerun (seen in the real
//   console, 2026-12-15). Export uses the screen state because it cannot read storage at the moment of the click (the
//   save dialog has to open right after the click), and the chart has no such constraint.
// - **It does not ask about results that cannot be restored**: a run mixed with computed fields, MongoDB compatibility
//   (`cutDocumentCount` is 0), or a tab with no way to get them. The cut values are drawn.
// - If the dialog is closed or [Chart as is] is chosen, **it does not ask again for that run**, so that the dialog does
//   not appear at every change of a setting. Running again makes a new run.
// - Documents already read are not read again. Values that could not be restored (documents changed or deleted after
//   the run) stay truncated and are not asked about again.
//
// The restored results **do not change the run record** and are kept separately per run (`chartResultsOf`: the run
// record is "what was read from the response", and export reads again by its own rules when its turn comes). The table
// model is rebuilt from those results (`renewChartModel` in source.ts).
//
// This file does not show the dialog: asking is done by the `ask` that the chart area passes in (ChartView.tsx).
// `restoreCutValues` is the only thing that calls Google.

/**
 * The cut values used by the settings drawn now: how many for each result position (row). An empty map if there are
 * none.
 */
export type CutUse = Map<number, number>

/**
 * The rows that have a truncated string in **a column those settings use as text** (X as a category, the split, values
 * whose distinct count is taken).
 *
 * **A string column read as time is left out when it is X**: X groups that column by date (`times` in aggregate.ts),
 * and truncated text is not a date, so it is dropped as a 'value of another type'. Even with the original, text over
 * 500 characters is not a date, so the chart stays the same (and only the read is billed). When the same column is in
 * the **split or distinct count** slot, it is used as text (the truncated text becomes its own series or value), so
 * there it counts. The `kind` of the column is `'string'` even when it is read as time; what differs is `times`
 * (profile.ts).
 */
export function cutUseOf(spec: ChartSpec, input: ChartInput): CutUse {
  const keys = new Set<string>()

  if (spec.x !== undefined && input.profile.byKey.get(spec.x.column)?.times === null) {
    keys.add(spec.x.column)
  }

  if (spec.series !== undefined) {
    keys.add(spec.series.column)
  }

  for (const value of spec.y) {
    if (value.column !== null && value.agg === 'count_distinct') {
      keys.add(value.column)
    }
  }

  const use: CutUse = new Map()

  for (const key of keys) {
    if (input.profile.byKey.get(key)?.kind !== 'string') {
      continue
    }

    for (const row of columnOf(input.table, key)?.cutRows ?? []) {
      use.set(row, (use.get(row) ?? 0) + 1)
    }
  }

  return use
}

type Entry = {
  /**
   * The results the chart uses: a copy of the run's results with only the restored positions changed. If nothing was
   * restored, it is the run's own results array.
   */
  results: PipelineResult[]
  /** Rows already handled (read, or impossible to read). They are neither read nor asked about again. */
  settled: Set<number>
  /** For this run it was decided to draw the cut values (chosen in the dialog, or the dialog was closed). */
  isDeclined: boolean
  /** Asking or reading is in progress. A second call in the meantime does nothing. */
  isBusy: boolean
}

const entries = new WeakMap<PipelineRun, Entry>()

function entryOf(run: PipelineRun, results: PipelineResult[]): Entry {
  let entry = entries.get(run)

  if (entry === undefined) {
    entry = { results, settled: new Set(), isDeclined: false, isBusy: false }
    entries.set(run, entry)
  }

  return entry
}

/**
 * The results the chart uses for that run: the copy if something was restored, otherwise the run's results as they are.
 * null for a run that failed or could not be read.
 */
export function chartResultsOf(run: PipelineRun): PipelineResult[] | null {
  return entries.get(run)?.results ?? run.results
}

/**
 * Shows the cut values dialog and waits for the answer (ChartView.tsx). null means it could not be shown (the chart
 * area was removed), so nothing was decided.
 */
export type AskChartCut = (ask: Pick<CutPrompt, 'values' | 'documents' | 'access'>) => Promise<CutAnswer | null>

/**
 * Fills in the cut values used by the chart drawn now with the originals: asks and reads by the rules in the header
 * comment. **true if the results changed** (the caller rebuilds the table model). Does not throw.
 */
export async function fillChartOriginals({
  run,
  use,
  ask,
}: {
  run: PipelineRun
  use: CutUse
  ask: AskChartCut
}): Promise<boolean> {
  const current = chartResultsOf(run)

  if (!run.ok || current === null || use.size === 0) {
    return false
  }

  const entry = entryOf(run, current)

  if (entry.isBusy || entry.isDeclined) {
    return false
  }

  const rows = [...use.keys()].filter((row) => !entry.settled.has(row) && entry.results[row] !== undefined)

  if (rows.length === 0) {
    return false
  }

  const settle = () => {
    for (const row of rows) {
      entry.settled.add(row)
    }
  }
  const subset = rows.map((row) => entry.results[row] as PipelineResult)
  const documents = cutDocumentCount(run, subset)

  // A result that cannot be restored (computed fields, MongoDB compatibility, a result that is not a document): it does
  // not ask.
  if (documents === 0) {
    settle()

    return false
  }

  // Set before the first await, so that a second call that comes while the setting is being read does not open one more
  // dialog.
  entry.isBusy = true

  try {
    const { originals } = await readCutValueOptions()

    // The setting is 'never': draws the cut values without asking. This does not count as handled, so if the setting
    // changes, it asks then.
    if (originals === 'never') {
      return false
    }

    const access = await cutRestoreAccess()

    if (access === 'unavailable') {
      settle()

      return false
    }

    if (!(access === 'ready' && originals === 'always')) {
      const values = rows.reduce((sum, row) => sum + (use.get(row) ?? 0), 0)
      const answer = await ask({ values, documents, access })

      if (answer === null) {
        return false
      }

      if (answer.remember && answer.choice !== 'cancel') {
        // Not awaited: even if the write fails, this answer stands (same as export).
        writeCutValueOptions({ originals: answer.choice === 'originals' ? 'always' : 'never' }).catch((e) =>
          console.log(e),
        )
      }

      if (answer.choice !== 'originals') {
        entry.isDeclined = true

        return false
      }
    }

    const restore = await restoreCutValues(run, subset)

    // Whether they were read or not, these rows are done: a refused read (permission, active project) is not repeated
    // on every draw.
    settle()

    if (restore.restored === 0) {
      return false
    }

    const next = [...entry.results]

    rows.forEach((row, at) => {
      const restored = restore.results[at]

      if (restored !== undefined) {
        next[row] = restored
      }
    })

    entry.results = next

    return true
  } catch (e) {
    console.log(e)
    settle()

    return false
  } finally {
    entry.isBusy = false
  }
}
