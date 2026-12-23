import { trackConsoleTool, trackUiView } from '../../views'
import type { ScanResult } from '../schema/scan'
import type { ExplainLoading } from './explainExchange'
import type { JsQueryExplainKind, JsQueryExplainRow } from './explainRows'
import type { JsQueryRun } from './runner'

// Analytics for scripts (2026-12-16, stage 3). What the values mean is in the comment of `ConsoleTool` in
// background/analytics/views.ts. Once sent, they are a contract.
// Code, logs, return values, error texts and paths are not sent.

/** The bucket for the number of documents read. The exact number is not sent. */
export function readsBucket(reads: number): string {
  if (!(reads > 0)) {
    return '0'
  }

  if (reads <= 10) {
    return '1-10'
  }

  if (reads <= 100) {
    return '11-100'
  }

  if (reads <= 1_000) {
    return '101-1000'
  }

  if (reads <= 10_000) {
    return '1001-10000'
  }

  return '10001+'
}

/**
 * One ended run (`script_run`). A run in progress is not reported. `explainStopped` is why the run stopped attaching
 * query explain (`ExplainLoading.stopped` in explainExchange.ts; null if it was attached to the end).
 */
export function trackJsQueryRun(run: JsQueryRun, explainStopped: ExplainLoading['stopped'] = null): void {
  if (run.status === 'running') {
    return
  }

  trackConsoleTool('script_run', {
    outcome: run.status,
    wrote: run.writes > 0 || run.hasUnknownWrites,
    // INFO: The bucket for reads plus read units (Enterprise pipelines). Either one is the size of "Read this much".
    reads: readsBucket(run.reads + run.readUnits),
    read_only: run.readOnly,
    explain_stopped: explainStopped ?? 'none',
  })
}

// The Query explain tab (2026-12-19, stage 3: JsQueryExplain.tsx). Only the edition, the kind of row and whether it is
// grouped are sent. Paths, conditions, numbers and the raw explanation are not.

/** The words sent for the kinds of row. Renaming them in the code does not change the values sent. */
const EXPLAIN_KINDS: { [kind in JsQueryExplainKind]: string } = {
  query: 'query',
  count: 'count',
  aggregate: 'aggregate',
  pipeline: 'pipeline',
  document: 'document',
  documentList: 'document_list',
  collectionList: 'collection_list',
}

/** The runs seen in the `Query explain` tab (their `id`). */
const shownExplains = new Set<number>()

/**
 * The `Query explain` tab showed this run (`script_explain` of `ui_view`), sent **once per run**. It is not sent again
 * when the user switches tabs or rows are added during the run.
 */
export function trackExplainShown(run: JsQueryRun): void {
  if (shownExplains.has(run.id)) {
    return
  }

  shownExplains.add(run.id)
  trackUiView('script_explain', {
    edition: run.isEnterprise === null ? 'unknown' : run.isEnterprise ? 'enterprise' : 'standard',
  })
}

/** A row was expanded (`script_explain_expand`). Collapsing is not sent. */
export function trackExplainExpand(row: JsQueryExplainRow): void {
  trackConsoleTool('script_explain_expand', { kind: EXPLAIN_KINDS[row.kind], grouped: row.times > 1 })
}

/** The raw explanation of a row was copied (`script_explain_copy`). Sent only when the copy succeeded. */
export function trackExplainCopy(row: JsQueryExplainRow): void {
  trackConsoleTool('script_explain_copy', { kind: EXPLAIN_KINDS[row.kind], grouped: row.times > 1 })
}

export function resetExplainTrackForTest(): void {
  shownExplains.clear()
}

/**
 * One finished Scan (`script_scan`): the outcome, and buckets for the number of collections found and the number of
 * reads. Collection names and paths are not sent.
 */
export function trackSchemaScan(result: ScanResult): void {
  trackConsoleTool('script_scan', {
    outcome: result.outcome,
    collections: readsBucket(result.found),
    reads: readsBucket(result.reads),
  })
}
