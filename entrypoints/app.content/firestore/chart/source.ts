import { parseQuery } from '../../../../utils/consoleQuery'
import { latestPipelineRun, pipelineRunStamp } from '../pipeline'
import type { PipelineRun } from '../pipeline'
import { collectionIdOfQueryUrl } from '../queryExplain'
import { queryRunOf } from '../queryRun'
import type { QueryRun } from '../queryRun'
import { realtimeRunOf } from '../realtimeRun'
import type { RealtimeRun } from '../realtimeRun'
import { readDatabasePrefix, readQueryResultCount } from '../util'
import { NO_QUERY_SHAPE } from './aggregate'
import type { ChartInput } from './aggregate'
import { chartResultsOf } from './originals'
import { profileTable } from './profile'
import { queryShapeOfBuilder, queryShapeOfStages } from './query'
import { recommendCharts } from './recommend'
import type { Candidate } from './recommend'
import { buildChartTable, rowsOfPipelineRun, rowsOfQueryRun } from './table'
import type { SourceRow } from './table'

// The result on screen → **the one run the chart draws** (2026-12-15, result charts). The gate (gate.tsx), the button
// and the chart area read "what can be drawn now" through this file.
//
// The chart is drawn only from responses the console has already received (0 extra reads): for the query builder the
// last run in queryRun.ts ('Results only') and the run in realtimeRun.ts ('Real-time results'), and for the query
// editor the last run in pipeline.ts. A run is returned **only when that record is the same as the run on screen**.
// Otherwise it is null and there is no button:
//
//   Query builder   The run key of the current URL equals the key of the record (header comment of queryRun.ts) + the result count of the table equals that of the record.
//                   A count (COUNT) and a failed run have no record.
//   Real-time       If the screen shows a 'Real-time results' run (the gate tells by the screen: `looksRealtime` in gate.tsx), the last version of the Listen target last
//                   added under this URL key (`readRealtimeChartSource`). The result count is compared **only the first time**: later versions can be a little behind the
//                   console's table (at most one version per second). It is compared because a result taken over can be wrong (realtimeRun.ts "If the same query is run again").
//   Editor          The last run of that database succeeded and its results were read + the result count of the table matches (the same test as `isOnScreen` of export; useApp.tsx).
//
// The result count is read from the text of the console's paginator. If it cannot be read, the record is trusted: there
// is one result area and it always draws the last run (the same place in useApp.tsx).
//
// For a **script** (2026-12-16, stage 3; `jsQueryChartSource`) the run is set not by the gate but by its screen
// (jsQuery/JsQueryScreen.tsx): it is the whole table result the code returned (the table on screen shows only the first
// 1,000 rows, but the chart draws all of them; 0 extra reads, because the result has already been received).
//
// A 'Real-time results' run is **a new version of the same run** every time the result changes (`version`). The run key
// stays the same, so aligning the settings, Gemini and analytics happen once per run, and only the chart is redrawn
// with the new version.
//
// ## Scope
//
// The unit for which the view and the settings are remembered (state.ts). For the query builder it is database +
// collection (group): changing the query and running it again keeps the same scope. For the editor it is the database
// (the collection cannot be read reliably from the editor's text; in MongoDB compatibility the whole text is one
// stage). For a script it is the database too (for the same reason).
//
// ## The table model once per run
//
// The table model, the profile and the candidates are tied to the run object and computed only once (`model()`; tens of
// ms for thousands of rows). The gate calls it in advance when the pointer enters the button or when a result arrives
// in a scope in the chart view, so at the moment of the click only the drawing is left.
//
// The functions in this file do not throw, except `model()` (the caller wraps it).

export type ChartSurface = 'query-builder' | 'pipeline' | 'script'

/**
 * The console's result cards: the two screens the gate (gate.tsx) attaches to. For a script, its screen sets the run
 * (`jsQueryChartSource`).
 */
export type ConsoleChartSurface = Exclude<ChartSurface, 'script'>

/**
 * The skeleton of the query, included in the question of the Gemini suggestion (gemini.ts). **It has no values**: for
 * the query builder only the fields and operators of the conditions, the ordering and the limit, and for the editor
 * only the names of the stages.
 */
export type QueryOutline = {
  /** The collection (group) ID of the query builder. The editor does not know it (null). */
  collection: string | null
  clauses: string[]
}

export type ChartModel = {
  input: ChartInput
  /** The first is the default chart, the rest are the alternative chips. An empty array if there is nothing to draw. */
  candidates: Candidate[]
  outline: QueryOutline
}

export type ChartSource = {
  surface: ChartSurface
  /**
   * The screen value in analytics, the same text as in the export events (`firestore` · `firestore_editor` ·
   * `firestore_mongo` · `firestore_script` for scripts).
   */
  screen: 'firestore' | 'firestore_editor' | 'firestore_mongo' | 'firestore_script'
  scope: string
  /** The name of one run. Tells reruns in the same scope apart. */
  runKey: string
  /**
   * The version within the same run: for a 'Real-time results' run it goes up every time the result changes (from 1).
   * For other runs it is always 0.
   */
  version: number
  /** Whether it is a 'Real-time results' run. The basis line then shows the update time instead of the run time. */
  isRealtime: boolean
  /**
   * When the response arrived: the 'ran at 14:03' of the basis line. For a 'Real-time results' run, when this version
   * was made ('updated at 14:05').
   */
  arrivedAt: number
  /** The result count. The button is disabled if it is 0. */
  rowCount: number
  /**
   * The editor's run record, used to read the originals of cut values (originals.ts). null for the query builder (it
   * has no cut values).
   */
  pipelineRun: PipelineRun | null
  model: () => ChartModel
}

const models = new WeakMap<object, ChartModel>()

function modelOf(run: object, build: () => ChartModel): ChartModel {
  let model = models.get(run)

  if (model === undefined) {
    model = build()
    models.set(run, model)
  }

  return model
}

function modelOfInput(input: Omit<ChartInput, 'profile'>, outline: QueryOutline): ChartModel {
  const full: ChartInput = { ...input, profile: profileTable(input.table) }

  return { input: full, candidates: recommendCharts(full), outline }
}

/**
 * The `query` text of the query builder's URL → the fields and operators of the conditions, the ordering, the limit.
 * Values are not included.
 */
function outlineOfBuilder(query: string | null): string[] {
  const clauses = query === null || query === '' ? null : parseQuery(query)

  return (clauses ?? []).map((clause) => {
    switch (clause.kind) {
      case 'where':
        return `where ${clause.field} ${clause.op}`
      case 'orderBy':
        return `orderBy ${clause.field} ${clause.direction.toLowerCase()}`
      case 'limit':
        return `limit ${clause.value}`
      default:
        return clause.kind
    }
  })
}

/**
 * Whether the result count of the table matches the record. If it cannot be read, the record is trusted. `also` is the
 * count for when the editor's table drew only the last chunk.
 */
function isCountOnScreen(count: number, also?: number): boolean {
  const expected = readQueryResultCount()

  return expected === null || expected === count || (also !== undefined && expected === also)
}

/** The scope of the query builder: database + collection (group). */
function builderScope(database: string, url: URL): string {
  return `qb|${database}|${url.searchParams.get('scopeType') ?? ''}|${url.searchParams.get('scopeName') ?? ''}`
}

/** The scope of the editor: the database. */
function editorScope(database: string): string {
  return `ed|${database}`
}

/**
 * The name of one editor run: told apart by the order of arrival in that database (`PipelineRunStamp.id` in
 * pipeline.ts).
 */
export function pipelineRunKey(database: string, stampId: number): string {
  return `${editorScope(database)}#${stampId}`
}

/**
 * The scope of that screen, known **even without a run record** (it looks only at the URL). The gate reads it while
 * waiting for the response, to see whether the view of that scope is the chart. null for a count in the query builder
 * (the `COU` clause), because no record arrives for that run. Also null if the database cannot be read.
 */
export function readExpectedChartScope(surface: ConsoleChartSurface, url: URL = new URL(location.href)): string | null {
  try {
    const database = readDatabasePrefix(url)

    if (database === null) {
      return null
    }

    if (surface === 'pipeline') {
      return editorScope(database)
    }

    const query = url.searchParams.get('query')

    if (!query || (parseQuery(query) ?? []).some((clause) => clause.kind === 'count')) {
      return null
    }

    return builderScope(database, url)
  } catch (e) {
    console.log(e)

    return null
  }
}

function queryBuilderSource(url: URL): ChartSource | null {
  const run: QueryRun | null = queryRunOf(url)
  const database = readDatabasePrefix(url)

  if (run === null || database === null || !isCountOnScreen(run.documents.length)) {
    return null
  }

  const scope = builderScope(database, url)

  return {
    surface: 'query-builder',
    screen: 'firestore',
    scope,
    runKey: `${scope}#${run.id}`,
    version: 0,
    isRealtime: false,
    arrivedAt: run.arrivedAt,
    rowCount: run.documents.length,
    pipelineRun: null,
    model: () => modelOf(run, () => builderModel(run, url)),
  }
}

/** The result of the query builder (the shape shared by the two run records) → the table model. */
function builderModel(run: Pick<QueryRun, 'documents'>, url: URL): ChartModel {
  const query = url.searchParams.get('query')

  return modelOfInput(
    { table: buildChartTable(rowsOfQueryRun(run)), query: queryShapeOfBuilder(query) },
    { collection: collectionIdOfQueryUrl(url), clauses: outlineOfBuilder(query) },
  )
}

/**
 * 'Real-time results' runs (`RealtimeRun.id`) whose result count was compared with the console's table. The comparison
 * is done once per run, the first time (header comment).
 */
const confirmedRealtimeRuns = new Set<number>()

function realtimeSource(url: URL): ChartSource | null {
  const run: RealtimeRun | null = realtimeRunOf(url)
  const database = readDatabasePrefix(url)

  if (run === null || database === null) {
    return null
  }

  if (!confirmedRealtimeRuns.has(run.id)) {
    if (!isCountOnScreen(run.documents.length)) {
      return null
    }

    confirmedRealtimeRuns.add(run.id)
  }

  const scope = builderScope(database, url)

  return {
    surface: 'query-builder',
    screen: 'firestore',
    scope,
    // Named separately so that it does not collide with the numbers of 'Results only' runs: the two records count
    // separately.
    runKey: `${scope}#live${run.id}`,
    version: run.version,
    isRealtime: true,
    arrivedAt: run.updatedAt,
    rowCount: run.documents.length,
    pipelineRun: null,
    // Every version is a new object, so the table model is built once per version too.
    model: () => modelOf(run, () => builderModel(run, url)),
  }
}

/**
 * The run the chart draws when the query builder's screen shows a 'Real-time results' run (called after the gate has
 * told by the screen). null if there is none, and then there is no button. Does not throw.
 */
export function readRealtimeChartSource(url: URL = new URL(location.href)): ChartSource | null {
  try {
    return realtimeSource(url)
  } catch (e) {
    console.log(e)

    return null
  }
}

function pipelineSource(url: URL): ChartSource | null {
  const database = readDatabasePrefix(url)

  if (database === null) {
    return null
  }

  const run: PipelineRun | undefined = latestPipelineRun(database)
  const stamp = pipelineRunStamp(database)

  if (run === undefined || stamp === undefined || !run.ok || run.results === null) {
    return null
  }

  if (!isCountOnScreen(run.results.length, run.chunkSizes.at(-1))) {
    return null
  }

  return {
    surface: 'pipeline',
    screen: run.isMongo ? 'firestore_mongo' : 'firestore_editor',
    scope: editorScope(database),
    runKey: pipelineRunKey(database, stamp.id),
    version: 0,
    isRealtime: false,
    arrivedAt: stamp.arrivedAt,
    rowCount: run.results.length,
    pipelineRun: run,
    model: () =>
      modelOf(run, () =>
        modelOfInput(
          {
            // If cut values were restored to the originals, it is built from those results (originals.ts; the run
            // record stays as it is).
            table: buildChartTable(rowsOfPipelineRun(run, chartResultsOf(run)) ?? [], { isMongo: run.isMongo }),
            query: queryShapeOfStages(run.stages),
          },
          // Only the names of the stages. The arguments (fields, values) are not read. A MongoDB compatibility run is
          // one block of text, so it has no skeleton.
          { collection: null, clauses: run.isMongo ? [] : [...run.stages] },
        ),
      ),
  }
}

/** The scope of a script: the database (`projects/{p}/databases/{db}`). */
export function jsQueryChartScope(database: string): string {
  return `js|${database}`
}

/**
 * The table of a script result: all rows the chart draws, and the order of the table on screen (made by
 * jsQuery/rows.ts).
 */
export type JsQueryChartTable = {
  rows: SourceRow[]
  /** The columns of the table on screen (top-level fields), from the left. */
  columns: string[]
  isDocuments: boolean
  /** The path of the collection if all documents are in one. */
  collection: string | null
}

/**
 * The chart run of a script result (2026-12-16, stage 3). It draws from the whole table result of one run (`runId`, the
 * run number of runner.ts). The rows are first read when the table model is built (`table`; with tens of thousands of
 * rows converting the values is heavy, so it is not done if the chart is never opened). If the rows are not documents
 * (objects made by the code, an aggregation stage of a pipeline), the result counts as already aggregated: a bar chart
 * that draws the values as they are groups the rest into 'Other' (the same as for the editor's aggregation stage). The
 * skeleton holds only the collection ID (when the documents are in one collection). The text of the code is not
 * included in the question of the Gemini suggestion.
 */
export function jsQueryChartSource(run: {
  database: string
  runId: number
  arrivedAt: number
  rowCount: number
  table: () => JsQueryChartTable
}): ChartSource {
  const scope = jsQueryChartScope(run.database)

  return {
    surface: 'script',
    screen: 'firestore_script',
    scope,
    runKey: `${scope}#${run.runId}`,
    version: 0,
    isRealtime: false,
    arrivedAt: run.arrivedAt,
    rowCount: run.rowCount,
    pipelineRun: null,
    model: () =>
      modelOf(run, () => {
        const table = run.table()

        return modelOfInput(
          {
            table: buildChartTable(table.rows, { columnOrder: table.columns }),
            query: { ...NO_QUERY_SHAPE, isAggregated: !table.isDocuments },
          },
          { collection: table.collection === null ? null : (table.collection.split('/').at(-1) ?? null), clauses: [] },
        )
      }),
  }
}

/**
 * The run the chart can draw now on that screen (query builder or editor). null if there is none, and then there is no
 * button.
 */
export function readChartSource(surface: ConsoleChartSurface, url: URL = new URL(location.href)): ChartSource | null {
  try {
    return surface === 'query-builder' ? queryBuilderSource(url) : pipelineSource(url)
  } catch (e) {
    console.log(e)

    return null
  }
}

// ---------------------------------------------------------------------------
// The run on screen: set by the gate, read by the button and the chart area
// ---------------------------------------------------------------------------

let shown: ChartSource | null = null
const shownListeners = new Set<() => void>()

/**
 * The run on screen now (the last one set by the gate). null if there is none. It is the snapshot of
 * `useSyncExternalStore`: the same run gives the same object.
 */
export function shownChartSource(): ChartSource | null {
  return shown
}

/**
 * Sets the run on screen (gate.tsx). For the same version of the same run (`runKey` · `version`) the object is not
 * replaced, because `readChartSource` makes a new object at every call. true if it changed.
 */
export function showChartSource(next: ChartSource | null): boolean {
  if ((next?.runKey ?? null) === (shown?.runKey ?? null) && (next?.version ?? 0) === (shown?.version ?? 0)) {
    return false
  }

  shown = next

  for (const listener of shownListeners) {
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }

  return true
}

/**
 * Rebuilds the table model of the run on screen after cut values were restored to the originals (originals.ts). The run
 * stays the same (the same `runKey`): the remembered model is dropped and the run on screen is replaced with a new
 * object, so that the subscriber (the chart area) reads it again. Does nothing if the run on screen changed in the
 * meantime.
 */
export function renewChartModel(runKey: string): void {
  if (shown === null || shown.runKey !== runKey) {
    return
  }

  if (shown.pipelineRun !== null) {
    models.delete(shown.pipelineRun)
  }

  shown = { ...shown }

  for (const listener of shownListeners) {
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }
}

export function subscribeShownChartSource(listener: () => void): () => void {
  shownListeners.add(listener)

  return () => {
    shownListeners.delete(listener)
  }
}

/** @internal For tests only. */
export function resetShownChartSource(): void {
  shown = null
  shownListeners.clear()
  confirmedRealtimeRuns.clear()
}
