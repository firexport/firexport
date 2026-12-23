/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  jsQueryChartScope,
  jsQueryChartSource,
  resetShownChartSource,
  showChartSource,
  shownChartSource,
} from '../entrypoints/app.content/firestore/chart/source'
import type { ChartSource } from '../entrypoints/app.content/firestore/chart/source'
import { readChartScope, resetChartState, setChartView } from '../entrypoints/app.content/firestore/chart/state'
import {
  clearJsQueryChart,
  resetJsQueryChart,
  watchJsQueryChart,
} from '../entrypoints/app.content/firestore/jsQuery/chart'
import type { JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { chartTableOf, jsResultRows } from '../entrypoints/app.content/firestore/jsQuery/rows'

// The chart of a script result (2026-12-16, stage 3: `jsQueryChartSource` in chart/source.ts, jsQuery/chart.ts). What
// it protects:
//  - The scope is the database (`js|…`), the run key is the run number, and the screen in analytics is
//    `firestore_script`.
//  - Rows are first converted when the table model is built, once per run. The column order of the table model is that
//    of the table on the screen.
//  - If they are not document rows (objects made by the code, an aggregation stage of a pipeline), the result is
//    already aggregated. The skeleton holds only the collection ID (none of the code's text).
//  - A run put up by the screen is kept by the screen: switching to the chart view aligns the settings to that run.
//    Clearing removes only what belongs to its own scope.
//
// Why happy-dom: the plan check (plan/projectPlan.ts) reads the console address. If it is not a console address,
// nothing is blocked.

const DB = 'projects/firexport-test/databases/(default)'

function sourceOf(value: JsValue, runId = 1, onTable: () => void = () => {}): ChartSource {
  const rows = jsResultRows(value, DB)

  return jsQueryChartSource({
    database: DB,
    runId,
    arrivedAt: 1_000,
    rowCount: rows?.results.length ?? 0,
    table: () => {
      onTable()

      return chartTableOf(rows)
    },
  })
}

const OBJECTS: JsValue = [
  { status: 'paid', total: 3 },
  { status: 'refunded', total: 1 },
]

beforeEach(() => {
  resetShownChartSource()
  resetChartState()
  resetJsQueryChart()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('jsQueryChartSource', () => {
  it('the scope is the database and the run key is the run number', () => {
    const source = sourceOf(OBJECTS, 7)

    expect(source).toMatchObject({
      surface: 'script',
      screen: 'firestore_script',
      scope: `js|${DB}`,
      runKey: `js|${DB}#7`,
      version: 0,
      isRealtime: false,
      arrivedAt: 1_000,
      rowCount: 2,
      pipelineRun: null,
    })
    expect(jsQueryChartScope(DB)).toBe(source.scope)
  })

  it('reads the rows first when the table model is built, once per run', () => {
    const onTable = vi.fn()
    const source = sourceOf(OBJECTS, 1, onTable)

    expect(onTable).not.toHaveBeenCalled()

    const model = source.model()

    expect(source.model()).toBe(model)
    expect(onTable).toHaveBeenCalledTimes(1)
  })

  it('object rows are an already aggregated result with the columns in screen order, and the skeleton is empty', () => {
    const model = sourceOf([{ total: 3, status: 'paid' }]).model()

    expect(model.input.query.isAggregated).toBe(true)
    expect(model.input.table.columns.map((column) => column.key)).toEqual(['total', 'status'])
    expect(model.outline).toEqual({ collection: null, clauses: [] })
  })

  it('draws with the remaining numbers when empty rows, non-numbers and labels are mixed in', () => {
    const { table } = sourceOf([
      { month: 'a', total: 3 },
      null,
      { month: 'b', total: Number.NaN },
      { month: { $fx: 'label', text: 'Query(users)' }, total: 5 },
    ]).model().input

    expect(table.rowCount).toBe(4)
    expect(table.columns.map((column) => column.key)).toEqual(['month', 'total'])
    expect(table.columns[1]?.values).toEqual([3, null, null, 5])
  })

  it('document rows are a result that is not aggregated, and the skeleton holds only the ID if there is one collection', () => {
    const doc = (path: string, data: { [key: string]: JsValue }): JsValue => ({
      $fx: 'document',
      id: path.slice(path.lastIndexOf('/') + 1),
      path,
      exists: true,
      data,
    })
    const model = sourceOf([doc('users/u1/orders/o1', { total: 3 }), doc('users/u1/orders/o2', { total: 5 })]).model()

    expect(model.input.query.isAggregated).toBe(false)
    expect(model.input.table.rowCount).toBe(2)
    expect(model.outline).toEqual({ collection: 'orders', clauses: [] })
  })
})

describe('watchJsQueryChart · clearJsQueryChart', () => {
  it('puts up the run of the screen, and the run stays after it stops being kept', () => {
    const source = sourceOf(OBJECTS)
    const stop = watchJsQueryChart(source)

    expect(shownChartSource()).toBe(source)

    stop()

    expect(shownChartSource()).toBe(source)
  })

  it('switching to the chart view aligns the settings to that run, and to a new run that arrives', () => {
    const first = sourceOf(OBJECTS, 1)
    const stopFirst = watchJsQueryChart(first)

    setChartView(first.scope, 'chart')

    expect(readChartScope(first.scope).runKey).toBe(first.runKey)

    stopFirst()

    const second = sourceOf(OBJECTS, 2)

    watchJsQueryChart(second)

    expect(shownChartSource()).toBe(second)
    expect(readChartScope(second.scope).runKey).toBe(second.runKey)
  })

  it('does not build the table model in the table view', () => {
    const onTable = vi.fn()

    watchJsQueryChart(sourceOf(OBJECTS, 1, onTable))

    expect(onTable).not.toHaveBeenCalled()
  })

  it('clears only what belongs to its own scope', () => {
    const source = sourceOf(OBJECTS)
    const other = jsQueryChartSource({
      database: 'projects/firexport-test/databases/enerprise-mode',
      runId: 1,
      arrivedAt: 0,
      rowCount: 0,
      table: () => chartTableOf(null),
    })

    showChartSource(other)
    clearJsQueryChart(source.scope)

    expect(shownChartSource()).toBe(other)

    clearJsQueryChart(other.scope)

    expect(shownChartSource()).toBeNull()
  })
})
