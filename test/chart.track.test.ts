import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChartSource } from '../entrypoints/app.content/firestore/chart/source'
import { CHART_TYPES } from '../entrypoints/app.content/firestore/chart/spec'
import {
  forgetChartShown,
  resetChartTrack,
  trackChartEdit,
  trackChartExport,
  trackChartShown,
} from '../entrypoints/app.content/firestore/chart/track'
import type { ChartEditSetting, ChartExportFormat } from '../entrypoints/app.content/firestore/chart/track'

// **This is a regression test.** The analytics events of charts (2026-12-15, firestore/chart/track.ts; the meaning of
// the values is in the `result_chart*` comments of background/analytics/views.ts). What it protects:
//  - `result_chart` of `ui_view` is sent **once per run**: mounting the chart of the same run again (after a visit to
//    the "Query explain" tab) does not count, and a new run is another one. Going back to the table
//    (`forgetChartShown`) and opening the same run again is another one too.
//  - `result_chart_edit` (`setting`) and `result_chart_export` (`format`) of `console_tool` are sent once per call.
//  - Only the screen (`screen`) and words from closed lists (`chart_type`, `setting`, `format`) are sent. Scope and run
//    key (they contain project and collection path), field names and values are not. The table model is not read
//    either.
//
// **What this does not prove:** that the events really go out (`requestTrack` in views.ts and the queue in the
// background: analytics.views.test.ts), and when the screen calls these functions (ChartView · ChartButton).

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn((_ui: string, _props?: { [key: string]: string }) => {}),
  trackConsoleTool: vi.fn((_tool: string, _props?: { [key: string]: string | boolean | number }) => {}),
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))

const SCOPE = 'qb|projects/secret-project/databases/(default)|collection|/secret_orders'

function sourceOf(patch: Partial<ChartSource> = {}): ChartSource & { model: ReturnType<typeof vi.fn> } {
  return {
    surface: 'query-builder',
    screen: 'firestore',
    scope: SCOPE,
    runKey: `${SCOPE}#1`,
    version: 0,
    isRealtime: false,
    arrivedAt: 1_765_800_000_000,
    rowCount: 3,
    pipelineRun: null,
    model: vi.fn(() => {
      throw new Error('the table model is not read for analytics')
    }),
    ...patch,
  } as ChartSource & { model: ReturnType<typeof vi.fn> }
}

beforeEach(() => {
  resetChartTrack()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('trackChartShown', () => {
  it('sends ui_view result_chart with the screen and the chart type', () => {
    trackChartShown(sourceOf(), 'line')

    expect(mocks.trackUiView.mock.calls).toEqual([['result_chart', { screen: 'firestore', chart_type: 'line' }]])
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })

  it('sends the chart type "none" for a result with nothing to draw', () => {
    trackChartShown(sourceOf(), null)

    expect(mocks.trackUiView.mock.calls).toEqual([['result_chart', { screen: 'firestore', chart_type: 'none' }]])
  })

  it('sends once for a run — the chart of the same run mounting again is not counted', () => {
    trackChartShown(sourceOf(), 'line')
    trackChartShown(sourceOf(), 'line')
    // For the same run it is one event, even with a different object or another type (`result_chart_edit` counts
    // changes of settings).
    trackChartShown(sourceOf({ arrivedAt: 2 }), 'bar')
    trackChartShown(sourceOf(), null)

    expect(mocks.trackUiView).toHaveBeenCalledTimes(1)
  })

  it('sends again for a new run', () => {
    trackChartShown(sourceOf({ runKey: `${SCOPE}#1` }), 'line')
    trackChartShown(sourceOf({ runKey: `${SCOPE}#2` }), 'bar')
    trackChartShown(sourceOf({ runKey: `${SCOPE}#2` }), 'bar')

    expect(mocks.trackUiView.mock.calls.map((call) => call[1])).toEqual([
      { screen: 'firestore', chart_type: 'line' },
      { screen: 'firestore', chart_type: 'bar' },
    ])
  })

  it('sends again for the same run after going back to the table', () => {
    trackChartShown(sourceOf(), 'line')
    forgetChartShown()
    trackChartShown(sourceOf(), 'line')
    trackChartShown(sourceOf(), 'line')

    expect(mocks.trackUiView).toHaveBeenCalledTimes(2)
  })

  it('forgets nothing it did not show', () => {
    forgetChartShown()
    trackChartShown(sourceOf(), 'kpi')

    expect(mocks.trackUiView).toHaveBeenCalledTimes(1)
  })

  it('names the screen of each surface', () => {
    trackChartShown(sourceOf({ screen: 'firestore', runKey: 'a#1' }), 'bar')
    trackChartShown(sourceOf({ surface: 'pipeline', screen: 'firestore_editor', runKey: 'b#1' }), 'bar')
    trackChartShown(sourceOf({ surface: 'pipeline', screen: 'firestore_mongo', runKey: 'c#1' }), 'bar')

    expect(mocks.trackUiView.mock.calls.map((call) => call[1]?.screen)).toEqual([
      'firestore',
      'firestore_editor',
      'firestore_mongo',
    ])
  })

  it('names every chart type', () => {
    CHART_TYPES.forEach((type, index) => {
      trackChartShown(sourceOf({ runKey: `run#${index}` }), type)
    })

    expect(mocks.trackUiView.mock.calls.map((call) => call[1]?.chart_type)).toEqual([...CHART_TYPES])
  })

  it('starts over after the test reset', () => {
    trackChartShown(sourceOf(), 'line')
    resetChartTrack()
    trackChartShown(sourceOf(), 'line')

    expect(mocks.trackUiView).toHaveBeenCalledTimes(2)
  })
})

describe('trackChartEdit', () => {
  it('sends console_tool result_chart_edit with the screen, the setting and the chart type', () => {
    trackChartEdit(sourceOf(), 'timeUnit', 'line')

    expect(mocks.trackConsoleTool.mock.calls).toEqual([
      ['result_chart_edit', { screen: 'firestore', setting: 'timeUnit', chart_type: 'line' }],
    ])
    expect(mocks.trackUiView).not.toHaveBeenCalled()
  })

  it('sends one for every change — the same setting twice is two', () => {
    trackChartEdit(sourceOf(), 'type', 'bar')
    trackChartEdit(sourceOf(), 'type', 'bar')
    trackChartEdit(sourceOf({ screen: 'firestore_editor' }), 'reset', 'line')

    expect(mocks.trackConsoleTool.mock.calls.map((call) => call[1])).toEqual([
      { screen: 'firestore', setting: 'type', chart_type: 'bar' },
      { screen: 'firestore', setting: 'type', chart_type: 'bar' },
      { screen: 'firestore_editor', setting: 'reset', chart_type: 'line' },
    ])
  })

  it('passes each setting word through as it is', () => {
    const settings: ChartEditSetting[] = [
      'type',
      'x',
      'timeUnit',
      'y',
      'agg',
      'series',
      'sort',
      'top',
      'stack',
      'bins',
      'orientation',
      'logScale',
      'zeroBase',
      'showValues',
      'legend',
      'title',
      'axisNames',
      'candidate',
      'reset',
    ]

    for (const setting of settings) {
      trackChartEdit(sourceOf(), setting, 'bar')
    }

    expect(mocks.trackConsoleTool.mock.calls.map((call) => call[1]?.setting)).toEqual(settings)
    expect(new Set(mocks.trackConsoleTool.mock.calls.map((call) => call[0]))).toEqual(new Set(['result_chart_edit']))
  })

  it('does not count as the chart being shown', () => {
    trackChartEdit(sourceOf(), 'type', 'bar')
    trackChartShown(sourceOf(), 'bar')

    expect(mocks.trackUiView).toHaveBeenCalledTimes(1)
  })
})

describe('trackChartExport', () => {
  it('sends console_tool result_chart_export with the screen, the format and the chart type', () => {
    trackChartExport(sourceOf({ screen: 'firestore_mongo' }), 'png_copy', 'donut')

    expect(mocks.trackConsoleTool.mock.calls).toEqual([
      ['result_chart_export', { screen: 'firestore_mongo', format: 'png_copy', chart_type: 'donut' }],
    ])
    expect(mocks.trackUiView).not.toHaveBeenCalled()
  })

  it('sends one for every export, in each format', () => {
    const formats: ChartExportFormat[] = ['png_copy', 'png_save', 'svg_save', 'data_copy']

    for (const format of formats) {
      trackChartExport(sourceOf(), format, 'line')
    }

    trackChartExport(sourceOf(), 'data_copy', 'line')

    expect(mocks.trackConsoleTool.mock.calls.map((call) => call[1]?.format)).toEqual([...formats, 'data_copy'])
  })
})

describe('nothing identifying', () => {
  it('carries only the screen and closed words — no scope, run key, path or field', () => {
    const source = sourceOf({
      scope: SCOPE,
      runKey: `${SCOPE}#7`,
      arrivedAt: 1_765_800_123_456,
      rowCount: 4321,
    })

    trackChartShown(source, 'scatter')
    trackChartEdit(source, 'x', 'scatter')
    trackChartExport(source, 'svg_save', 'scatter')

    expect(mocks.trackUiView.mock.calls.map((call) => Object.keys(call[1] ?? {}).sort())).toEqual([
      ['chart_type', 'screen'],
    ])
    expect(mocks.trackConsoleTool.mock.calls.map((call) => Object.keys(call[1] ?? {}).sort())).toEqual([
      ['chart_type', 'screen', 'setting'],
      ['chart_type', 'format', 'screen'],
    ])

    const sent = JSON.stringify([mocks.trackUiView.mock.calls, mocks.trackConsoleTool.mock.calls])

    for (const secret of ['secret', 'projects/', 'databases', 'collection', '#7', '4321', '1765800123456', 'qb|']) {
      expect(sent, secret).not.toContain(secret)
    }
  })

  it('never reads the table model', () => {
    const source = sourceOf()

    trackChartShown(source, 'line')
    trackChartEdit(source, 'y', 'line')
    trackChartExport(source, 'data_copy', 'line')

    expect(source.model).not.toHaveBeenCalled()
  })
})
