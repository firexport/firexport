/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recommendCharts } from '../entrypoints/app.content/firestore/chart/recommend'
import {
  pipelineRunKey,
  readChartSource,
  readExpectedChartScope,
  readRealtimeChartSource,
  renewChartModel,
  resetShownChartSource,
  showChartSource,
  shownChartSource,
  subscribeShownChartSource,
} from '../entrypoints/app.content/firestore/chart/source'
import type { ChartSource, ConsoleChartSurface } from '../entrypoints/app.content/firestore/chart/source'
import { columnOf } from '../entrypoints/app.content/firestore/chart/table'
import {
  latestPipelineRun,
  pipelineRunStamp,
  resetPipelineRuns,
  saveFirestorePipelineRun,
} from '../entrypoints/app.content/firestore/pipeline'
import type { PipelineResult, PipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { discardQueryRun, noteQueryRun, queryRunOf, resetQueryRun } from '../entrypoints/app.content/firestore/queryRun'
import { REDRAW_MS, noteRealtimeFrames, resetRealtimeRuns } from '../entrypoints/app.content/firestore/realtimeRun'

// **This is a regression test.** The result on screen → the one run the chart draws (2026-12-15,
// firestore/chart/source.ts: the gate, the button and the chart area use this file to read what can be drawn now). What
// it protects:
//  - A run is returned **only if the run record is the same as the run on screen**. For the query builder that is the
//    run of the current URL (none for another query, a count, or a discarded record). For the query editor it is when
//    the last run of the database succeeded and its results could be read. In both cases the number of results in the
//    table must match the record; if it cannot be read, the record is trusted. For the query editor, the count of a
//    table that drew only the last part is also a match.
//  - The chart is drawn from **all** results of the response, not from the 50 the table shows.
//  - 2026-12-15: a "Real-time results" run (`readRealtimeChartSource`) is the latest version of the Listen target last
//    added under this URL's key. Its scope is the same as for a "Results only" run, but its run key is separate
//    (`#live`). The number of results is checked only once per run, at the start (later versions may lag behind the
//    table). When the results change, it is a new version (`version`) of the same run key, and the run on screen is set
//    anew. There is one table model per version.
//  - The scope (the unit for remembering view and settings) is database + collection (group) for the query builder and
//    the database for the query editor. Editing the query and running it again keeps the scope and changes only the run
//    key. The scope is known from the URL alone, even without a run record (`readExpectedChartScope`), and equals the
//    scope of the run that arrives.
//  - The key of a query editor run is exactly the name given by `pipelineRunKey` (database + order of arrival).
//    Requests of "Query in plain words" (asked.ts) find their run by that name.
//  - The skeleton of a query has **no values**: for the query builder the fields and operators of the conditions,
//    ordering and limit; for the query editor the names of the stages; for MongoDB-compatible databases nothing.
//  - The table model is built when called for, and only once per run. For the query editor it is built from the results
//    the chart holds for that run (a copy with cut values restored: `chartResultsOf`).
//  - The run on screen: for the same run, the object is not replaced and nobody is notified. `renewChartModel` discards
//    the remembered table model and notifies with a new object only if that run is the one on screen. If the run on
//    screen has changed in the meantime, it does nothing.
//  - It does not throw: an unreadable URL is null, and if one listener throws, the others are still called.
//
// The number of results is read from the text of the console's paginator, hence the fake DOM. The query editor runs are
// bodies captured on 2026-12-14 (test/fixtures/stream-pipeline-rows/, and test/fixtures/execute-pipeline/ for the old
// request).
//
// **What this does not prove:** whether the record is the same as the run on screen in the real console (telling
// "Real-time results" runs apart is up to gate.tsx), when the gate reads this, and asking about cut values and
// restoring them (test/chart.originals.test.ts).

type OriginalsModule = typeof import('../entrypoints/app.content/firestore/chart/originals')

const mocks = vi.hoisted(() => ({
  chartResultsOf: vi.fn<OriginalsModule['chartResultsOf']>(),
}))

vi.mock('../entrypoints/app.content/firestore/chart/originals', async (importOriginal) => ({
  ...(await importOriginal<OriginalsModule>()),
  chartResultsOf: mocks.chartResultsOf,
}))

const CONSOLE = 'https://console.firebase.google.com/u/0/project/firexport-test/firestore/databases'
const NATIVE_DB = 'projects/firexport-test/databases/enerprise-mode'
const MONGO_DB = 'projects/firexport-test/databases/enter-mongo'
const DOCUMENTS = 'projects/firexport-test/databases/(default)/documents/orders'

/** Filter by `status == "secret"`, 100 rows by descending amount. */
const QUERY = '3|WH|1|6/status|EQ|STR|6/secret|ORD|6/amount|DESC|LIM|3/100'
/** An edited query on the same collection. */
const EDITED_QUERY = '1|LIM|2/50'
const COUNT_QUERY = '1|COU'
/** When the response arrived. */
const ARRIVED = Date.UTC(2026, 11, 15, 5, 3)

type BuilderUrl = { query?: string | null; scopeName?: string; scopeType?: string; database?: string }

function builderUrl({
  query = QUERY,
  scopeName = '/orders',
  scopeType = 'collection',
  database = '-default-',
}: BuilderUrl = {}): URL {
  const url = new URL(`${CONSOLE}/${database}/data/~2Forders`)

  url.searchParams.set('view', 'query-view')
  url.searchParams.set('scopeType', scopeType)
  url.searchParams.set('scopeName', scopeName)

  if (query !== null) {
    url.searchParams.set('query', query)
  }

  return url
}

function editorUrl(database = 'enerprise-mode'): URL {
  return new URL(`${CONSOLE}/${database}/data/~2Ffx_types?view=editor-view`)
}

/** A URL whose database part cannot be decoded: `decodeURIComponent` throws. */
function brokenUrl(): URL {
  return new URL(`${CONSOLE}/%E0%A4%A/data/~2Forders?view=query-view&scopeType=collection&scopeName=%2Forders&query=x`)
}

/** The elements of a `:runQuery` response: `count` documents. */
function documentsOf(count: number): unknown[] {
  return Array.from({ length: count }, (_, index) => ({
    document: {
      name: `${DOCUMENTS}/d${index}`,
      fields: { status: { stringValue: 'secret' }, amount: { integerValue: String(1000 - index) } },
      createTime: '2026-12-01T00:00:00Z',
      updateTime: '2026-12-02T00:00:00Z',
    },
  }))
}

// In happy-dom, import.meta.url is not a file path, so it is read relative to process.cwd() (as in
// useApp.pipelineRows.test.ts).
function fixtureText(path: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/${path}`), 'utf8')
}

/** One run of the new request (`StreamPipelineRows`), exactly the message that the interceptor sends. */
function seedRows(
  name: string,
  database = NATIVE_DB,
  over: { status?: number; text?: string | null; request?: string } = {},
): void {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: over.status ?? 200,
      firestorePipelineRequest: JSON.parse(fixtureText(`stream-pipeline-rows/${over.request ?? name}.request.json`))
        .variables.structuredPipeline,
      firestorePipelineText: 'text' in over ? over.text : fixtureText(`stream-pipeline-rows/${name}.response.json`),
      firestorePipelineRows: true,
    },
    {} as never,
  )
}

/** One run of the old request (`executePipeline`). */
function seedOld(name: string, database = NATIVE_DB): void {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: fixtureText(`execute-pipeline/${name}.request.json`),
      firestorePipelineText: fixtureText(`execute-pipeline/${name}.response.json`),
    },
    {} as never,
  )
}

/** The paginator of the console's result table. The last number of the range label is the total number of results. */
function renderPaginator(label: string): void {
  document.body.innerHTML = `<mat-paginator><div class="mat-mdc-paginator-range-label">${label}</div></mat-paginator>`
}

function setPageUrl(url: URL): void {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(url.href)
}

function need<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing value')
  }

  return value
}

function builderSource(url: URL = builderUrl()): ChartSource {
  return need(readChartSource('query-builder', url))
}

function editorSource(url: URL = editorUrl()): ChartSource {
  return need(readChartSource('pipeline', url))
}

function liveSource(url: URL = builderUrl()): ChartSource {
  return need(readRealtimeChartSource(url))
}

/** The database of `builderUrl()`, which is that of the Listen stream. */
const DEFAULT_DB = 'projects/firexport-test/databases/(default)'

/** One Listen response frame was received on that page (realtimeRun.ts; the elements are `[number, [payload]]`). */
function receiveListen(url: URL, ...payloads: unknown[]): void {
  noteRealtimeFrames([payloads.map((payload, index) => [index + 1, [payload]])], DEFAULT_DB, url)
}

function targetChange(type: 'ADD' | 'REMOVE', targetId: number): unknown {
  return { targetChange: { targetChangeType: type, targetIds: [targetId] } }
}

/**
 * Receives the target's results again from the start, `count` documents, up to a point where all targets are
 * consistent: RESET · documents · CURRENT · snapshot time (the order observed in the real console, 2026-12-15).
 */
function resultsOf(targetId: number, count: number): unknown[] {
  return [
    { targetChange: { targetChangeType: 'RESET', targetIds: [targetId] } },
    ...documentsOf(count).map((element) => ({
      documentChange: { document: (element as { document: unknown }).document, targetIds: [targetId] },
    })),
    { targetChange: { targetChangeType: 'CURRENT', targetIds: [targetId], readTime: '2026-12-15T05:03:00Z' } },
    { targetChange: { readTime: '2026-12-15T05:03:00Z' } },
  ]
}

/** Ran with "Real-time results": added the target and received `count` results. */
function runLive(url: URL, targetId: number, count: number): void {
  receiveListen(url, targetChange('ADD', targetId), ...resultsOf(targetId, count))
}

/**
 * A copy in which the one result with a truncated `a` (the thirteenth) is restored to the document's original. This is
 * what originals.ts holds next to the run.
 */
function restoredOf(run: PipelineRun): PipelineResult[] {
  return need(run.results).map((result, index) =>
    index === 12 ? { name: result.name, fields: { ...result.fields, a: { stringValue: 'a'.repeat(600) } } } : result,
  )
}

beforeEach(() => {
  resetShownChartSource()
  resetPipelineRuns()
  resetQueryRun()
  resetRealtimeRuns()
  // A run with nothing restored: the results of the run as they are.
  mocks.chartResultsOf.mockReset().mockImplementation((run) => run.results)
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('readChartSource — query builder', () => {
  it('is the last run of this URL', () => {
    noteQueryRun(documentsOf(3), builderUrl(), ARRIVED)
    renderPaginator('1 - 3 of 3')

    const source = builderSource()

    expect(source).toMatchObject({
      surface: 'query-builder',
      screen: 'firestore',
      version: 0,
      isRealtime: false,
      arrivedAt: ARRIVED,
      rowCount: 3,
      pipelineRun: null,
    })
    expect(source.model().input.table.rowCount).toBe(3)
  })

  it('draws every document of the response, not the page the table shows', () => {
    const elements = JSON.parse(
      (JSON.parse(fixtureText('run-query/bigcoll.json')) as { runQuery: { text: string }[] }).runQuery[0]?.text ?? '[]',
    ) as { document?: unknown }[]
    const count = elements.filter((element) => element.document !== undefined).length

    noteQueryRun(elements, builderUrl({ query: '1|LIM|3/100', scopeName: '/bigcoll' }))
    renderPaginator(`1 - 50 of ${count}`)

    const source = builderSource(builderUrl({ query: '1|LIM|3/100', scopeName: '/bigcoll' }))

    expect(count).toBeGreaterThan(50)
    expect(source.rowCount).toBe(count)
    expect(source.model().input.table.rowCount).toBe(count)
  })

  it('reads the URL of the page when none is given', () => {
    noteQueryRun(documentsOf(3), builderUrl())
    setPageUrl(builderUrl())

    expect(readChartSource('query-builder')?.runKey).toBe(builderSource().runKey)

    setPageUrl(builderUrl({ query: EDITED_QUERY }))

    expect(readChartSource('query-builder')).toBeNull()
  })

  it('is null before any run, and for a URL that is not a query', () => {
    expect(readChartSource('query-builder', builderUrl())).toBeNull()

    noteQueryRun(documentsOf(3), builderUrl())

    expect(readChartSource('query-builder', builderUrl({ query: null }))).toBeNull()
  })

  it('is null when the run on record belongs to another query, collection or database', () => {
    noteQueryRun(documentsOf(3), builderUrl())

    expect(readChartSource('query-builder', builderUrl())).not.toBeNull()
    expect(readChartSource('query-builder', builderUrl({ query: EDITED_QUERY }))).toBeNull()
    expect(readChartSource('query-builder', builderUrl({ scopeName: '/users' }))).toBeNull()
    expect(readChartSource('query-builder', builderUrl({ scopeType: 'collection_group' }))).toBeNull()
    expect(readChartSource('query-builder', builderUrl({ database: 'second' }))).toBeNull()
  })

  it('is null for a count — that run leaves no record', () => {
    noteQueryRun(documentsOf(3), builderUrl())

    // A count was run on the same collection. The record of the earlier run may remain, but it does not belong to this
    // screen.
    expect(readChartSource('query-builder', builderUrl({ query: COUNT_QUERY }))).toBeNull()
    expect(readChartSource('query-builder', builderUrl({ query: '2|WH|1|6/status|EQ|STR|6/secret|COU' }))).toBeNull()
  })

  it('is null once the record is discarded', () => {
    noteQueryRun(documentsOf(3), builderUrl())
    // Ran with "Real-time results": no new record arrives (gate.tsx discards it).
    discardQueryRun()

    expect(readChartSource('query-builder', builderUrl())).toBeNull()
  })

  it('is null when the table shows another number of results', () => {
    noteQueryRun(documentsOf(3), builderUrl())

    renderPaginator('1 - 7 of 7')
    expect(readChartSource('query-builder', builderUrl())).toBeNull()

    renderPaginator('1 - 3 of 3')
    expect(readChartSource('query-builder', builderUrl())).not.toBeNull()
  })

  it('trusts the record when the number of results cannot be read', () => {
    noteQueryRun(documentsOf(3), builderUrl())

    // There is no paginator.
    expect(readChartSource('query-builder', builderUrl())).not.toBeNull()

    // A label without a total.
    renderPaginator('1 - 50')
    expect(readChartSource('query-builder', builderUrl())).not.toBeNull()
  })

  it('is a run with no rows when the query found nothing', () => {
    noteQueryRun([{ readTime: '2026-12-15T00:00:00Z' }], builderUrl(), ARRIVED)
    renderPaginator('0 - 0 of 0')

    const source = builderSource()

    expect(source.rowCount).toBe(0)
    expect(source.model().candidates).toEqual([])
  })

  it('is null, without throwing, when the database cannot be read from the URL', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const elsewhere = new URL('https://console.firebase.google.com/project/firexport-test/overview?query=x')

    // The record belongs to this URL, but the URL has no database.
    noteQueryRun(documentsOf(3), elsewhere)

    expect(queryRunOf(elsewhere)).not.toBeNull()
    expect(readChartSource('query-builder', elsewhere)).toBeNull()
    expect(log).not.toHaveBeenCalled()

    // Decoding the database part throws.
    noteQueryRun(documentsOf(3), brokenUrl())

    expect(queryRunOf(brokenUrl())).not.toBeNull()
    expect(() => readChartSource('query-builder', brokenUrl())).not.toThrow()
    expect(readChartSource('query-builder', brokenUrl())).toBeNull()
    expect(log).toHaveBeenCalled()
  })

  it('keeps the scope when the query is edited and run again, and changes the run key', () => {
    noteQueryRun(documentsOf(3), builderUrl())

    const first = builderSource()

    // The same query was run again.
    noteQueryRun(documentsOf(3), builderUrl())

    const rerun = builderSource()

    // The query was edited and run.
    noteQueryRun(documentsOf(2), builderUrl({ query: EDITED_QUERY }))

    const edited = builderSource(builderUrl({ query: EDITED_QUERY }))

    expect(rerun.scope).toBe(first.scope)
    expect(edited.scope).toBe(first.scope)
    expect(new Set([first.runKey, rerun.runKey, edited.runKey]).size).toBe(3)
  })

  it('has a scope of its own for each collection, collection group and database', () => {
    const scopeOf = (url: URL): string => {
      noteQueryRun(documentsOf(1), url)

      return builderSource(url).scope
    }
    const scopes = [
      scopeOf(builderUrl()),
      scopeOf(builderUrl({ scopeName: '/users' })),
      scopeOf(builderUrl({ scopeName: '/users/u1/orders' })),
      scopeOf(builderUrl({ scopeName: 'orders', scopeType: 'collection_group' })),
      // A collection and a collection group are different things even with the same name.
      scopeOf(builderUrl({ scopeName: 'users', scopeType: 'collection' })),
      scopeOf(builderUrl({ scopeName: 'users', scopeType: 'collection_group' })),
      scopeOf(builderUrl({ database: 'second' })),
    ]

    expect(new Set(scopes).size).toBe(scopes.length)
  })

  it('carries the sort and the limit of the query, and an outline without its values', () => {
    noteQueryRun(documentsOf(3), builderUrl())

    const model = builderSource().model()

    expect(model.input.query).toEqual({
      orderBy: { field: 'amount', direction: 'desc' },
      limit: 100,
      isAggregated: false,
    })
    expect(model.outline).toEqual({
      collection: 'orders',
      clauses: ['where status EQ', 'orderBy amount desc', 'limit 100'],
    })
    // The value of the condition (`secret`) may be in the results but is not in the skeleton, which goes into the
    // question sent to Gemini.
    expect(JSON.stringify(model.outline)).not.toContain('secret')
    expect(model.candidates).toEqual(recommendCharts(model.input))
    expect(model.candidates.length).toBeGreaterThan(0)
  })

  it('names the collection group, or the last collection of a path', () => {
    const group = builderUrl({ scopeName: 'orders', scopeType: 'collection_group', query: EDITED_QUERY })
    const nested = builderUrl({ scopeName: '/users/u1/orders', query: EDITED_QUERY })

    noteQueryRun(documentsOf(1), group)
    expect(builderSource(group).model().outline).toEqual({ collection: 'orders', clauses: ['limit 50'] })

    noteQueryRun(documentsOf(1), nested)
    expect(builderSource(nested).model().outline).toEqual({ collection: 'orders', clauses: ['limit 50'] })
  })
})

describe('readChartSource — query editor', () => {
  it('is the last run of the database in the URL', () => {
    vi.spyOn(Date, 'now').mockReturnValue(ARRIVED)
    seedRows('native-fx-types')
    renderPaginator('1 - 23 of 23')

    const source = editorSource()

    expect(source).toMatchObject({
      surface: 'pipeline',
      screen: 'firestore_editor',
      arrivedAt: ARRIVED,
      rowCount: 23,
    })
    expect(source.pipelineRun).toBe(latestPipelineRun(NATIVE_DB))
    expect(source.model().input.table.rowCount).toBe(23)
    expect(source.model().outline).toEqual({ collection: null, clauses: ['collection'] })
  })

  it('reads the URL of the page when none is given', () => {
    seedRows('native-fx-types')
    setPageUrl(editorUrl())

    expect(readChartSource('pipeline')?.runKey).toBe(editorSource().runKey)

    setPageUrl(editorUrl('enter-mongo'))

    expect(readChartSource('pipeline')).toBeNull()
  })

  it('is a MongoDB-compatible run with nothing in its outline', () => {
    seedRows('mongo-fx-bson', MONGO_DB)

    const source = editorSource(editorUrl('enter-mongo'))

    expect(source.screen).toBe('firestore_mongo')
    expect(source.pipelineRun?.stages).toEqual(['iql'])
    // The whole editor text is a single stage, so there is nothing to include as a skeleton.
    expect(source.model().outline).toEqual({ collection: null, clauses: [] })
    expect(source.model().candidates.map((candidate) => candidate.id)).toEqual(['bar', 'kpi'])
    // BSON values (maps with a single reserved key such as `$numberDecimal`) are read as numbers: the table model was
    // built as a MongoDB-compatible result.
    expect(need(source.model().candidates[0]).spec.y.map((value) => value.column)).toEqual(['dbl', 'dec', 'i32'])
  })

  it('outlines a native run by the names of its stages, and knows an aggregated result', () => {
    seedRows('native-aggregate')

    const source = editorSource()
    const model = source.model()

    expect(model.outline).toEqual({ collection: null, clauses: ['collection', 'aggregate'] })
    expect(model.input.query.isAggregated).toBe(true)
    expect(model.candidates.map((candidate) => candidate.id)).toEqual(['kpi'])
    // It does not hand out the array of the run record.
    expect(model.outline.clauses).not.toBe(source.pipelineRun?.stages)
  })

  it('is null before any run in that database', () => {
    expect(readChartSource('pipeline', editorUrl())).toBeNull()

    seedRows('mongo-fx-bson', MONGO_DB)

    expect(readChartSource('pipeline', editorUrl())).toBeNull()
    expect(readChartSource('pipeline', editorUrl('enter-mongo'))).not.toBeNull()
  })

  it('is null for a run that failed', () => {
    seedRows('native-fx-types', NATIVE_DB, { status: 400, text: null })

    expect(latestPipelineRun(NATIVE_DB)?.ok).toBe(false)
    expect(readChartSource('pipeline', editorUrl())).toBeNull()

    // The status was 2xx, but there was an error inside the response.
    seedRows('native-failed', NATIVE_DB, { request: 'native-fx-types' })

    expect(latestPipelineRun(NATIVE_DB)?.ok).toBe(false)
    expect(readChartSource('pipeline', editorUrl())).toBeNull()
  })

  it('is null for a run whose response could not be read', () => {
    seedRows('native-fx-types', NATIVE_DB, { text: 'not json' })

    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    expect(latestPipelineRun(NATIVE_DB)).toMatchObject({ ok: true, results: null })
    expect(readChartSource('pipeline', editorUrl())).toBeNull()
    // An unreadable run is common. It is simply absent, not something thrown and caught.
    expect(log).not.toHaveBeenCalled()
  })

  it('goes away when the run after it fails', () => {
    seedRows('native-fx-types')

    expect(readChartSource('pipeline', editorUrl())).not.toBeNull()

    seedRows('native-fx-types', NATIVE_DB, { status: 400, text: null })

    expect(readChartSource('pipeline', editorUrl())).toBeNull()
  })

  it('is null when the table shows another number of results, and trusts the record when it cannot tell', () => {
    seedRows('native-fx-types')

    // There is no paginator.
    expect(readChartSource('pipeline', editorUrl())).not.toBeNull()

    renderPaginator('1 - 50 of 99')
    expect(readChartSource('pipeline', editorUrl())).toBeNull()

    renderPaginator('1 - 23 of 23')
    expect(readChartSource('pipeline', editorUrl())).not.toBeNull()
  })

  it('accepts a table that drew only the last part of the response', () => {
    // The 120 rows of the old request arrived as 112 + 8. The table sometimes draws `1~8/8` and sometimes all of them
    // (header comment of pipeline.ts).
    seedOld('native-fx-paging-two-chunks')

    expect(latestPipelineRun(NATIVE_DB)?.chunkSizes).toEqual([112, 8])

    renderPaginator('1 - 8 of 8')
    expect(readChartSource('pipeline', editorUrl())?.rowCount).toBe(120)

    renderPaginator('1 - 50 of 120')
    expect(readChartSource('pipeline', editorUrl())?.rowCount).toBe(120)

    // The count of the first part is not one the screen can show.
    renderPaginator('1 - 50 of 112')
    expect(readChartSource('pipeline', editorUrl())).toBeNull()
  })

  it('is a run with no rows when the query found nothing', () => {
    seedRows('native-empty', NATIVE_DB, { request: 'native-fx-types' })
    renderPaginator('0 - 0 of 0')

    const source = editorSource()

    expect(source.rowCount).toBe(0)
    expect(source.model().candidates).toEqual([])
  })

  it('is null, without throwing, when the database cannot be read from the URL', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    seedRows('native-fx-types')

    expect(readChartSource('pipeline', new URL('https://console.firebase.google.com/project/p/overview'))).toBeNull()
    expect(() => readChartSource('pipeline', brokenUrl())).not.toThrow()
    expect(readChartSource('pipeline', brokenUrl())).toBeNull()
    expect(log).toHaveBeenCalled()
  })

  it('keeps one scope per database, and changes the run key on every run', () => {
    seedRows('native-fx-types')

    const first = editorSource()

    seedRows('native-aggregate')

    const second = editorSource()

    seedRows('mongo-fx-bson', MONGO_DB)

    const mongo = editorSource(editorUrl('enter-mongo'))

    expect(second.scope).toBe(first.scope)
    expect(second.runKey).not.toBe(first.runKey)
    expect(mongo.scope).not.toBe(first.scope)
    expect(mongo.runKey).not.toBe(second.runKey)
    // A run arriving for another database leaves this database's run unchanged.
    expect(editorSource().runKey).toBe(second.runKey)
  })

  it('names a run by its database and the order it arrived in — `pipelineRunKey` gives the same name', () => {
    seedRows('native-fx-types')

    const first = need(pipelineRunStamp(NATIVE_DB))

    expect(editorSource().runKey).toBe(pipelineRunKey(NATIVE_DB, first.id))

    seedRows('mongo-fx-bson', MONGO_DB)
    seedRows('native-fx-types')

    const second = need(pipelineRunStamp(NATIVE_DB))
    const mongo = need(pipelineRunStamp(MONGO_DB))

    expect(second.id).not.toBe(first.id)
    expect(editorSource().runKey).toBe(pipelineRunKey(NATIVE_DB, second.id))
    expect(editorSource().runKey).not.toBe(pipelineRunKey(NATIVE_DB, first.id))
    expect(editorSource(editorUrl('enter-mongo')).runKey).toBe(pipelineRunKey(MONGO_DB, mongo.id))
    // Even with the same order of arrival, a different database means a different run.
    expect(pipelineRunKey(MONGO_DB, second.id)).not.toBe(pipelineRunKey(NATIVE_DB, second.id))
  })

  it('does not share a scope with the query builder of the same database', () => {
    const url = builderUrl({ database: 'enerprise-mode' })

    noteQueryRun(documentsOf(1), url)
    seedRows('native-fx-types')

    expect(builderSource(url).scope).not.toBe(editorSource().scope)
    expect(builderSource(url).runKey).not.toBe(editorSource().runKey)
  })
})

describe('readRealtimeChartSource — a realtime run of the query builder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(ARRIVED)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('is the last version of the realtime run of this URL', () => {
    runLive(builderUrl(), 1004, 3)
    renderPaginator('1 - 3 of 3')

    const source = liveSource()
    const scope = readExpectedChartScope('query-builder', builderUrl())

    expect(source).toMatchObject({
      surface: 'query-builder',
      screen: 'firestore',
      scope,
      runKey: `${scope}#live1`,
      version: 1,
      isRealtime: true,
      arrivedAt: ARRIVED,
      rowCount: 3,
      pipelineRun: null,
    })
    expect(source.model().input.table.rowCount).toBe(3)
    expect(source.model().outline).toEqual({
      collection: 'orders',
      clauses: ['where status EQ', 'orderBy amount desc', 'limit 100'],
    })
    // There is no record of a "Results only" run, so nothing is read that way.
    expect(readChartSource('query-builder', builderUrl())).toBeNull()
  })

  it('shares the scope of the results-only runs of the query, but not their run keys', () => {
    noteQueryRun(documentsOf(3), builderUrl())
    runLive(builderUrl(), 1004, 3)

    const results = builderSource()
    const live = liveSource()

    expect(live.scope).toBe(results.scope)
    expect(results.runKey).toBe(`${results.scope}#1`)
    expect(live.runKey).toBe(`${results.scope}#live1`)
  })

  it('reads the URL of the page when none is given', () => {
    runLive(builderUrl(), 1004, 3)
    setPageUrl(builderUrl())

    expect(readRealtimeChartSource()).toMatchObject({ runKey: liveSource().runKey })
  })

  it('is null before any realtime run, and for another query, another collection or a URL that is not a query', () => {
    expect(readRealtimeChartSource(builderUrl())).toBeNull()

    runLive(builderUrl(), 1004, 3)

    expect(readRealtimeChartSource(builderUrl({ query: EDITED_QUERY }))).toBeNull()
    expect(readRealtimeChartSource(builderUrl({ scopeName: '/users' }))).toBeNull()
    expect(readRealtimeChartSource(builderUrl({ query: null }))).toBeNull()
    expect(readRealtimeChartSource(builderUrl({ database: 'enerprise-mode' }))).toBeNull()
  })

  it('checks the number of results against the table for the first version of a run only', () => {
    runLive(builderUrl(), 1004, 3)
    renderPaginator('1 - 2 of 2')

    expect(readRealtimeChartSource(builderUrl())).toBeNull()

    renderPaginator('1 - 3 of 3')
    expect(liveSource()).toMatchObject({ version: 1, rowCount: 3 })

    // The results grew. The console table changes first, while versions come at most once per second. It is the same
    // run, so the count is not checked again.
    renderPaginator('1 - 4 of 4')
    expect(liveSource()).toMatchObject({ version: 1, rowCount: 3 })

    vi.advanceTimersByTime(REDRAW_MS)
    receiveListen(builderUrl(), ...resultsOf(1004, 4))

    expect(liveSource()).toMatchObject({ version: 2, rowCount: 4, arrivedAt: ARRIVED + REDRAW_MS })
  })

  it('checks again for the next run, and shows the run before until the next one has a result', () => {
    runLive(builderUrl(), 1004, 3)
    renderPaginator('1 - 3 of 3')

    const first = liveSource()

    receiveListen(builderUrl(), targetChange('REMOVE', 1004), targetChange('ADD', 1006))
    expect(liveSource().runKey).toBe(first.runKey)

    // The number of results of the new run differs from the table: what was carried over may be wrong.
    receiveListen(builderUrl(), ...resultsOf(1006, 5))
    expect(readRealtimeChartSource(builderUrl())).toBeNull()

    renderPaginator('1 - 5 of 5')
    expect(liveSource()).toMatchObject({ runKey: `${first.scope}#live2`, version: 1, rowCount: 5 })
  })

  it('forgets which runs it checked when the shown run is reset', () => {
    runLive(builderUrl(), 1004, 3)
    renderPaginator('1 - 3 of 3')
    liveSource()
    renderPaginator('1 - 9 of 9')

    expect(readRealtimeChartSource(builderUrl())).not.toBeNull()

    resetShownChartSource()

    expect(readRealtimeChartSource(builderUrl())).toBeNull()
  })

  it('builds the table model once per version', () => {
    runLive(builderUrl(), 1004, 3)

    const model = liveSource().model()

    expect(liveSource().model()).toBe(model)

    vi.advanceTimersByTime(REDRAW_MS)
    receiveListen(builderUrl(), ...resultsOf(1004, 4))

    const next = liveSource().model()

    expect(next).not.toBe(model)
    expect(next.input.table.rowCount).toBe(4)
    expect(liveSource().model()).toBe(next)
  })

  it('is shown again for each new version, under the same run key', () => {
    const listener = vi.fn()

    runLive(builderUrl(), 1004, 3)
    subscribeShownChartSource(listener)

    const first = liveSource()

    expect(showChartSource(first)).toBe(true)
    expect(showChartSource(liveSource())).toBe(false)
    expect(shownChartSource()).toBe(first)

    vi.advanceTimersByTime(REDRAW_MS)
    receiveListen(builderUrl(), ...resultsOf(1004, 4))

    const next = liveSource()

    expect(next.runKey).toBe(first.runKey)
    expect(showChartSource(next)).toBe(true)
    expect(shownChartSource()).toBe(next)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('is null, without throwing, when the database cannot be read from the URL', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const elsewhere = new URL(`https://console.firebase.google.com/project/firexport-test/overview?query=${QUERY}`)

    runLive(builderUrl(), 1004, 3)

    expect(readRealtimeChartSource(elsewhere)).toBeNull()
    expect(log).not.toHaveBeenCalled()
    expect(() => readRealtimeChartSource(brokenUrl())).not.toThrow()
    expect(readRealtimeChartSource(brokenUrl())).toBeNull()
    expect(log).toHaveBeenCalled()
  })
})

describe('the table model', () => {
  it('is built once per run, whichever source object asks', () => {
    noteQueryRun(documentsOf(3), builderUrl())
    seedRows('native-fx-types')

    for (const read of [() => builderSource(), () => editorSource()]) {
      const first = read()
      const again = read()

      expect(again).not.toBe(first)
      expect(first.model()).toBe(first.model())
      expect(again.model()).toBe(first.model())
    }

    expect(mocks.chartResultsOf).toHaveBeenCalledTimes(1)
  })

  it('is built again for the next run', () => {
    noteQueryRun(documentsOf(3), builderUrl())
    seedRows('native-fx-types')

    const builder = builderSource().model()
    const editor = editorSource().model()

    noteQueryRun(documentsOf(3), builderUrl())
    seedRows('native-fx-types')

    expect(builderSource().model()).not.toBe(builder)
    expect(editorSource().model()).not.toBe(editor)
    expect(editorSource().model()).toEqual(editor)
  })

  it('is not built until it is asked for', () => {
    seedRows('native-fx-types')

    const source = editorSource()

    showChartSource(source)

    expect(mocks.chartResultsOf).not.toHaveBeenCalled()

    source.model()

    expect(mocks.chartResultsOf).toHaveBeenCalledTimes(1)
    expect(mocks.chartResultsOf).toHaveBeenCalledWith(source.pipelineRun)
  })

  it('draws an editor run from the results the chart holds for it, not from the record', () => {
    seedRows('native-cut-more')

    const run = need(latestPipelineRun(NATIVE_DB))
    const cut = need(run.results?.[12]?.fields.a).stringValue

    expect(cut).toHaveLength(503)

    // A run whose cut values used by the chart have already been restored.
    mocks.chartResultsOf.mockImplementation((given) => restoredOf(given))

    const source = editorSource()
    const { table } = source.model().input

    expect(columnOf(table, 'a')?.cutRows).toBeNull()
    expect(columnOf(table, 'v.long')?.cutRows).toEqual([6])
    expect(source.rowCount).toBe(15)
    expect(table.rowCount).toBe(15)
    // The run record is unchanged.
    expect(run.results?.[12]?.fields.a).toEqual({ stringValue: cut })
  })
})

describe('readExpectedChartScope', () => {
  it.each([
    ['query-builder', builderUrl()],
    ['query-builder', builderUrl({ scopeName: 'orders', scopeType: 'collection_group', query: EDITED_QUERY })],
    ['pipeline', editorUrl()],
  ] as [ConsoleChartSurface, URL][])('knows the scope of a %s URL before its run arrives', (surface, url) => {
    const expected = readExpectedChartScope(surface, url)

    expect(expected).not.toBeNull()
    expect(readChartSource(surface, url)).toBeNull()

    if (surface === 'pipeline') {
      seedRows('native-fx-types')
    } else {
      noteQueryRun(documentsOf(3), url)
    }

    expect(need(readChartSource(surface, url)).scope).toBe(expected)
    // The answer is the same when there is a record.
    expect(readExpectedChartScope(surface, url)).toBe(expected)
  })

  it('reads the URL of the page when none is given', () => {
    setPageUrl(builderUrl())
    expect(readExpectedChartScope('query-builder')).toBe(readExpectedChartScope('query-builder', builderUrl()))

    setPageUrl(editorUrl())
    expect(readExpectedChartScope('pipeline')).toBe(readExpectedChartScope('pipeline', editorUrl()))
  })

  it('is null for a query builder URL without a query, and for a count', () => {
    expect(readExpectedChartScope('query-builder', builderUrl({ query: null }))).toBeNull()
    expect(readExpectedChartScope('query-builder', builderUrl({ query: '' }))).toBeNull()
    // A count is a run for which no record arrives, so there is nothing to wait for.
    expect(readExpectedChartScope('query-builder', builderUrl({ query: COUNT_QUERY }))).toBeNull()
    expect(
      readExpectedChartScope('query-builder', builderUrl({ query: '2|WH|1|6/status|EQ|STR|6/secret|COU' })),
    ).toBeNull()
  })

  it('does not need a query in the editor', () => {
    expect(readExpectedChartScope('pipeline', editorUrl())).not.toBeNull()
    expect(readExpectedChartScope('pipeline', editorUrl('enter-mongo'))).not.toBe(
      readExpectedChartScope('pipeline', editorUrl()),
    )
  })

  it('is null, without throwing, when the database cannot be read', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const elsewhere = new URL(`https://console.firebase.google.com/project/firexport-test/overview?query=${QUERY}`)

    expect(readExpectedChartScope('query-builder', elsewhere)).toBeNull()
    expect(readExpectedChartScope('pipeline', elsewhere)).toBeNull()
    expect(() => readExpectedChartScope('query-builder', brokenUrl())).not.toThrow()
    expect(readExpectedChartScope('query-builder', brokenUrl())).toBeNull()
    expect(readExpectedChartScope('pipeline', brokenUrl())).toBeNull()
    expect(log).toHaveBeenCalled()
  })
})

describe('the shown run', () => {
  it('starts with none, and showing none changes nothing', () => {
    const listener = vi.fn()

    subscribeShownChartSource(listener)

    expect(shownChartSource()).toBeNull()
    expect(showChartSource(null)).toBe(false)
    expect(listener).not.toHaveBeenCalled()
  })

  it('shows a run and tells listeners', () => {
    const listener = vi.fn()

    noteQueryRun(documentsOf(3), builderUrl())
    subscribeShownChartSource(listener)

    const source = builderSource()

    expect(showChartSource(source)).toBe(true)
    expect(shownChartSource()).toBe(source)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('keeps the object and stays quiet when the same run is shown again', () => {
    const listener = vi.fn()

    noteQueryRun(documentsOf(3), builderUrl())

    const source = builderSource()

    showChartSource(source)
    subscribeShownChartSource(listener)

    // The gate reads afresh whenever the screen changes, and every read gives a new object.
    const again = builderSource()

    expect(again).not.toBe(source)
    expect(showChartSource(again)).toBe(false)
    expect(shownChartSource()).toBe(source)
    expect(listener).not.toHaveBeenCalled()
  })

  it('replaces the run on a rerun, and clears it with null', () => {
    const listener = vi.fn()

    noteQueryRun(documentsOf(3), builderUrl())
    showChartSource(builderSource())
    subscribeShownChartSource(listener)
    noteQueryRun(documentsOf(3), builderUrl())

    const rerun = builderSource()

    expect(showChartSource(rerun)).toBe(true)
    expect(shownChartSource()).toBe(rerun)
    expect(listener).toHaveBeenCalledTimes(1)

    expect(showChartSource(null)).toBe(true)
    expect(shownChartSource()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(2)

    expect(showChartSource(null)).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('stops telling a listener that stopped listening', () => {
    const first = vi.fn()
    const second = vi.fn()

    noteQueryRun(documentsOf(3), builderUrl())

    const stop = subscribeShownChartSource(first)

    subscribeShownChartSource(second)
    showChartSource(builderSource())
    stop()
    showChartSource(null)

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('keeps going when a listener throws', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error('boom')
    const second = vi.fn()

    seedRows('native-fx-types')
    subscribeShownChartSource(() => {
      throw failure
    })
    subscribeShownChartSource(second)

    const source = editorSource()

    expect(showChartSource(source)).toBe(true)
    expect(shownChartSource()).toBe(source)
    expect(() => renewChartModel(source.runKey)).not.toThrow()
    expect(second).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith(failure)
  })

  it('is forgotten on reset, with its listeners', () => {
    const listener = vi.fn()

    noteQueryRun(documentsOf(3), builderUrl())
    showChartSource(builderSource())
    subscribeShownChartSource(listener)
    resetShownChartSource()

    expect(shownChartSource()).toBeNull()

    showChartSource(builderSource())

    expect(listener).not.toHaveBeenCalled()
  })
})

describe('renewChartModel', () => {
  it('builds the model of the shown editor run again, from the results the chart holds now', () => {
    const listener = vi.fn()

    seedRows('native-cut-more')

    const source = editorSource()
    const before = source.model()

    showChartSource(source)
    subscribeShownChartSource(listener)

    expect(columnOf(before.input.table, 'a')?.cutRows).toEqual([12])

    // The cut values used by the chart were restored to the originals (originals.ts).
    mocks.chartResultsOf.mockImplementation((run) => restoredOf(run))
    renewChartModel(source.runKey)

    const shown = need(shownChartSource())

    // The run is the same and only the object is new, so listeners read again.
    expect(listener).toHaveBeenCalledTimes(1)
    expect(shown).not.toBe(source)
    expect(shown).toStrictEqual({ ...source })
    expect(shown.pipelineRun).toBe(source.pipelineRun)

    const after = shown.model()

    expect(after).not.toBe(before)
    expect(columnOf(after.input.table, 'a')?.cutRows).toBeNull()
    expect(after.input.table.rowCount).toBe(before.input.table.rowCount)
    // The new model is remembered again: asking through the object read earlier gives the same one.
    expect(shown.model()).toBe(after)
    expect(source.model()).toBe(after)
    expect(editorSource().model()).toBe(after)
    // The earlier model has not changed.
    expect(columnOf(before.input.table, 'a')?.cutRows).toEqual([12])
  })

  it('still counts as the same run afterwards', () => {
    const listener = vi.fn()

    seedRows('native-cut-more')
    showChartSource(editorSource())
    renewChartModel(editorSource().runKey)

    const renewed = shownChartSource()

    subscribeShownChartSource(listener)

    expect(showChartSource(editorSource())).toBe(false)
    expect(shownChartSource()).toBe(renewed)
    expect(listener).not.toHaveBeenCalled()
  })

  it('does nothing for a run that is not the one shown', () => {
    const listener = vi.fn()

    seedRows('native-cut-more')

    const first = editorSource()
    const firstModel = first.model()

    showChartSource(first)
    // The query was run again while the originals were being read.
    seedRows('native-cut-more')

    const second = editorSource()
    const secondModel = second.model()

    showChartSource(second)
    subscribeShownChartSource(listener)
    mocks.chartResultsOf.mockClear()

    renewChartModel(first.runKey)

    expect(shownChartSource()).toBe(second)
    expect(listener).not.toHaveBeenCalled()
    expect(second.model()).toBe(secondModel)
    expect(first.model()).toBe(firstModel)
    expect(mocks.chartResultsOf).not.toHaveBeenCalled()
  })

  it('does nothing when no run is shown', () => {
    const listener = vi.fn()

    seedRows('native-cut-more')

    const source = editorSource()
    const model = source.model()

    subscribeShownChartSource(listener)

    expect(() => renewChartModel(source.runKey)).not.toThrow()
    expect(shownChartSource()).toBeNull()
    expect(listener).not.toHaveBeenCalled()
    expect(source.model()).toBe(model)
  })
})
