import type { QuickQuery } from '../../../../utils/quickQuery'
import { consoleHref } from '../../consoleLocation'
import { routeConsole } from '../../consoleRouter'
import { trackConsoleTool } from '../../views'
import { clickEditorRun, writeEditorText } from '../consoleEditor'
import { queryCode } from '../editorCode'
import { DEFAULT_LIMIT, checkStages, completeQuery, normalizeSourcePath, sourceIssue } from '../editorQuery'
import type { EditorDialect } from '../editorQuery'
import { readDatabasePrefix } from '../util'
import { filledFilters, rememberEditorWrite } from './currentFilter'
import { builderQueryString, builderUrlWith, editorQueryOf } from './encode'
import { applyToFilterCard, panelPlanOf } from './panelFilter'
import type { PanelStep } from './panelFilter'
import { blockOf, builderValueBlock, editorSurfaceOf, isListOp, PANEL_LIST_LIMIT, resolveFilters } from './support'

// **Runs** one quick query (2026-10-23). The way the console takes a query differs by place:
//
// - Panel view: fills in the console's filter card for the user and presses 'Apply' (panelFilter.ts). Only while the
//   card is open (our row is inside that card).
// - Query builder: leaves the scope as it is, replaces only `query` in the URL and goes there with the console's router
//   (consoleRouter.ts: the SPA navigation that query history used, no reload). The query builder swaps in the
//   conditions, sorts and limit and **runs them** (measured 2026-09-24). It is redrawn even when that is already the
//   URL: the console writes the URL only on a run, so fields edited but not run and stale results stayed as they were
//   (measured 2026-10-27; pressing the console's Run instead would run those edited fields). It goes through the same
//   query with only a different limit and comes back (`redrawVia` in consoleRouter.ts). The console runs that
//   in-between query too, so its limit is 1 (2 if it is already 1) to read as little as possible.
// - Query editor: makes the text with the code generator of the editor builder, writes it into the editor and presses
//   the console's `Run` (`clickEditorRun` in consoleEditor.ts). If Run is disabled, it looks once more after 100ms: a
//   console that enables it after taking the paste would have it enabled by then (whether it does was not measured).
//
// In all three, **the console reads Firestore**: the same reads as if the user had run that query by hand. We do not
// call Firestore.
//
// There is one event, `quick_query` of `console_tool`: the screen (`screen`), how it went (`outcome`), whether any
// value was asked for (`asked`), and for a failure, where (`failure_reason`). Names, fields and values are not sent as
// properties, because they are user data. For the query builder the event is sent **after** the URL is replaced, so its
// `$current_url` is the URL that holds the `query` we wrote and its scope (`scopeName`), with the values masked
// (`maskQueryInUrl` in utils/consoleQuery.ts): the same shape as the `page_view` of a run made by hand.

/** Where to run. For the panel it is that card; for the editor, the dialect and the collection field of the box. */
export type QuickRunTarget =
  | { surface: 'panel'; card: Element }
  | { surface: 'builder' }
  | { surface: 'editor'; dialect: EditorDialect; collection: string }

/**
 * Why it could not run. `value`: one of the ask fields could not be read (`askedIndex`; `tooMany` when there are too
 * many values for the panel card). For the rest the screen says one sentence (`quickQuery.failed` and others,
 * `failureText` in AskForm.tsx). `document_path` and `empty_segment` are about the collection field of the editor box
 * (`sourceIssue` of editorQuery). `run_button` means the Run button was not found, and `run_disabled` that it was found
 * but disabled both times.
 */
export type QuickRunFailure =
  | 'blocked'
  | 'no_scope'
  | 'no_collection'
  | 'document_path'
  | 'empty_segment'
  | 'panel_values'
  | 'builder_values'
  | 'editor_write'
  | 'run_button'
  | 'run_disabled'
  | `panel_${PanelStep}`

export type QuickRunResult =
  | { ok: true }
  | { ok: false; reason: 'value'; askedIndex: number; tooMany?: true }
  | { ok: false; reason: QuickRunFailure }

/** Wait before looking at a disabled Run button again. */
const RUN_RETRY_MS = 100

/**
 * The screen value for analytics: the same text as in the export events (for the panel, `firestore_panel` of document
 * editing).
 */
function screenOf(target: QuickRunTarget): string {
  if (target.surface === 'panel') {
    return 'firestore_panel'
  }

  if (target.surface === 'builder') {
    return 'firestore'
  }

  return target.dialect === 'mongo' ? 'firestore_mongo' : 'firestore_editor'
}

export async function runQuickQuery(
  query: QuickQuery,
  asked: string[],
  target: QuickRunTarget,
): Promise<QuickRunResult> {
  const result = await run(query, asked, target)
  const hasAsked = query.filters.some((filter) => filter.ask === true)

  // INFO: An ask field that could not be read (`value`) is not sent: the user fixes the field and clicks again. Only
  // what ran or stopped on the console's side is counted.
  if (result.ok || result.reason !== 'value') {
    trackConsoleTool('quick_query', {
      screen: screenOf(target),
      outcome: result.ok ? 'run' : 'failed',
      asked: hasAsked,
      ...(result.ok ? {} : { failure_reason: result.reason }),
    })
  }

  return result
}

/**
 * Runs without an event, for when the natural language field runs Gemini's answer (questionStore.ts). Its only event is
 * `quick_query_gemini`, so it is not mixed into `quick_query` (the number of saved quick queries run).
 */
export function executeQuickQuery(
  query: Pick<QuickQuery, 'filters' | 'sorts' | 'limit'>,
  target: QuickRunTarget,
): Promise<QuickRunResult> {
  return run(query, [], target)
}

async function run(
  query: Pick<QuickQuery, 'filters' | 'sorts' | 'limit'>,
  asked: string[],
  target: QuickRunTarget,
): Promise<QuickRunResult> {
  const surface =
    target.surface === 'panel' ? 'panel' : target.surface === 'builder' ? 'builder' : editorSurfaceOf(target.dialect)

  if (blockOf(query, surface) !== null) {
    return { ok: false, reason: 'blocked' }
  }

  const resolved = resolveFilters(query, asked)

  if (!resolved.ok) {
    return resolved.askedIndex >= 0
      ? { ok: false, reason: 'value', askedIndex: resolved.askedIndex }
      : { ok: false, reason: 'blocked' }
  }

  if (target.surface === 'panel') {
    const plan = panelPlanOf(query, resolved.filters)

    if (plan === null) {
      return { ok: false, reason: 'blocked' }
    }

    // `blockOf` stops saved lists earlier, so what gets here is a value typed in an ask field (the panel has a single
    // condition). It is a matter of that field, not a failure on the console's side.
    if (plan.filter !== null && plan.filter.values.length > PANEL_LIST_LIMIT) {
      return query.filters[0]?.ask === true
        ? { ok: false, reason: 'value', askedIndex: 0, tooMany: true }
        : { ok: false, reason: 'panel_values' }
    }

    const outcome = await applyToFilterCard(target.card, plan)

    return outcome.ok ? { ok: true } : { ok: false, reason: `panel_${outcome.step}` }
  }

  if (target.surface === 'builder') {
    // Checked again with the asked values filled in: over the limit, the console draws an empty failure screen that
    // looks as if there were no data (see the header comment of support.ts).
    if (builderValueBlock(resolved.filters) !== null) {
      return { ok: false, reason: 'builder_values' }
    }

    const here = new URL(consoleHref())
    // INFO: A quick query without a limit runs with the console's default limit (100). It does not inherit the limit of
    // the previous query (measured 2026-10-23: another quick query run after a `limit 2` one showed only 2 results, so
    // the same quick query would give different results depending on what ran before it). The same number as in the
    // editor.
    const limit = String(query.limit ?? DEFAULT_LIMIT)
    const text = builderQueryString(resolved.filters, query.sorts, limit, isListOp)
    const url = text === null ? null : builderUrlWith(here, text)

    if (url === null) {
      return { ok: false, reason: text === null ? 'blocked' : 'no_scope' }
    }

    // The router ignores a URL that is already the current one, so it is redrawn by going through the same query with
    // only a different limit (see the header comment, `redrawVia` in consoleRouter.ts).
    const viaText = sameQuery(here, url)
      ? builderQueryString(resolved.filters, query.sorts, limit === '1' ? '2' : '1', isListOp)
      : null
    const via = viaText === null ? null : builderUrlWith(here, viaText)

    await routeConsole(url.href, { redrawVia: via?.href })

    return { ok: true }
  }

  const collection = target.collection.trim()
  // INFO: Tells apart a document path and an empty segment, which used to be reported as empty too (2026-10-27 QA). The
  // editor builder uses the same wording for the same field. For Mongo only the name is checked.
  const issue = sourceIssue({ kind: 'collection', path: collection }, target.dialect)

  if (issue !== null) {
    return { ok: false, reason: issue === 'document_path' || issue === 'empty_segment' ? issue : 'no_collection' }
  }

  const builderQuery = editorQueryOf(query, collection, asked)

  // INFO: The code generator **leaves out** cards and rows that cannot become text (`completeQuery` of editorQuery).
  // Running with one condition missing would read more than meant, so if even one is caught, nothing runs (such as a
  // field starting with `$` in Mongo; since 2026-10-27 `blockOf` dims it first).
  if (
    checkStages(builderQuery.stages, target.dialect).some((check) => check.complete === null || check.issues.length > 0)
  ) {
    return { ok: false, reason: 'blocked' }
  }

  const complete = completeQuery(builderQuery, target.dialect)

  if (complete === null) {
    return { ok: false, reason: 'no_collection' }
  }

  const code = queryCode(complete, target.dialect)

  if (writeEditorText(code) === 'failed') {
    return { ok: false, reason: 'editor_write' }
  }

  // "Save current filter" recognizes this text (currentFilter.ts). Asked fields are in it with the values that were
  // typed.
  rememberEditorWrite(readDatabasePrefix(new URL(consoleHref())) ?? '', {
    text: code,
    filter: { filters: filledFilters(query.filters, asked), sorts: query.sorts, limit: query.limit },
    collection: normalizeSourcePath(collection),
    dialect: target.dialect,
  })

  let click = clickEditorRun()

  if (click === 'disabled') {
    await new Promise((resolve) => setTimeout(resolve, RUN_RETRY_MS))
    click = clickEditorRun()
  }

  if (click === 'clicked') {
    return { ok: true }
  }

  return { ok: false, reason: click === 'disabled' ? 'run_disabled' : 'run_button' }
}

function sameQuery(here: URL, there: URL): boolean {
  return (
    here.pathname === there.pathname &&
    ['view', 'scopeType', 'scopeName', 'query'].every(
      (key) => here.searchParams.get(key) === there.searchParams.get(key),
    )
  )
}
