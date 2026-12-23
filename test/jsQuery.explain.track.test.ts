import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { JsQueryExplainKind, JsQueryExplainRow } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryRun } from '../entrypoints/app.content/firestore/jsQuery/runner'
import {
  resetExplainTrackForTest,
  trackExplainCopy,
  trackExplainExpand,
  trackExplainShown,
  trackJsQueryRun,
} from '../entrypoints/app.content/firestore/jsQuery/track'

// **This is a regression test.** The analytics events of the Query explain tab (2026-12-19, stage 3;
// firestore/jsQuery/track.ts. For what the values mean, see the `script_explain*` comments in
// background/analytics/views.ts). It protects:
//  - `script_explain` of `ui_view` is sent **once per run**. Showing the same run again (switching tabs, rows added
//    while running) does not count, and a new run counts as another one. It carries only `edition`.
//  - `script_explain_expand` and `script_explain_copy` of `console_tool` are sent once per call and carry only the kind
//    of the row (`kind`) and whether it is grouped (`grouped`).
//  - `script_run` always carries the reason that run stopped attaching explanations (`explain_stopped`).
//  - Paths, conditions, numbers, the original explain and code are never sent with any of them.
//
// **What this does not prove:** that the events really go out (`requestTrack` in views.ts and the queue in the
// background; analytics.views.test.ts), when the screen calls these functions (test/jsQuery.explain.render.test.tsx,
// test/jsQuery.screen.render.test.tsx), and that the runner passes on the reason it stopped
// (test/jsQuery.runner.test.ts).

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn((_ui: string, _props?: { [key: string]: string }) => {}),
  trackConsoleTool: vi.fn((_tool: string, _props?: { [key: string]: string | boolean | number }) => {}),
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))

const SECRET = 'secret_orders'

function runOf(patch: Partial<JsQueryRun> = {}): JsQueryRun {
  return {
    id: 1,
    target: { projectId: 'secret-project', databaseId: '(default)' },
    code: `return db.collection('${SECRET}').get()`,
    readOnly: true,
    status: 'done',
    isEnterprise: false,
    reads: 3,
    readUnits: 0,
    writes: 0,
    hasUnknownWrites: false,
    ...patch,
  } as JsQueryRun
}

function rowOf(kind: JsQueryExplainKind, times = 1): JsQueryExplainRow {
  return {
    key: `${kind}|${SECRET}`,
    kind,
    path: SECRET,
    cond: `owner == ${SECRET}`,
    times,
    returned: 50,
    reads: 50,
    readUnits: null,
    ms: 18,
    runs: [],
  }
}

beforeEach(() => {
  resetExplainTrackForTest()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('ui_view — script_explain', () => {
  it('once per run: showing the same run again does not count', () => {
    trackExplainShown(runOf({ id: 1, status: 'running' }))
    trackExplainShown(runOf({ id: 1, status: 'running' }))
    trackExplainShown(runOf({ id: 1, status: 'done' }))

    expect(mocks.trackUiView.mock.calls).toEqual([['script_explain', { edition: 'standard' }]])
  })

  it('a new run counts as another one, and going back to the earlier run does not count again', () => {
    trackExplainShown(runOf({ id: 1 }))
    trackExplainShown(runOf({ id: 2 }))
    trackExplainShown(runOf({ id: 1 }))

    expect(mocks.trackUiView).toHaveBeenCalledTimes(2)
  })

  it('edition: standard, enterprise, or unknown while it is not known yet', () => {
    trackExplainShown(runOf({ id: 1, isEnterprise: false }))
    trackExplainShown(runOf({ id: 2, isEnterprise: true }))
    trackExplainShown(runOf({ id: 3, isEnterprise: null }))

    expect(mocks.trackUiView.mock.calls.map(([, props]) => props)).toEqual([
      { edition: 'standard' },
      { edition: 'enterprise' },
      { edition: 'unknown' },
    ])
  })
})

describe('console_tool — script_explain_expand · script_explain_copy', () => {
  it('one per call, with only the kind of the row and whether it is grouped', () => {
    trackExplainExpand(rowOf('query'))
    trackExplainExpand(rowOf('count', 8))
    trackExplainCopy(rowOf('pipeline'))
    trackExplainCopy(rowOf('query', 60))

    expect(mocks.trackConsoleTool.mock.calls).toEqual([
      ['script_explain_expand', { kind: 'query', grouped: false }],
      ['script_explain_expand', { kind: 'count', grouped: true }],
      ['script_explain_copy', { kind: 'pipeline', grouped: false }],
      ['script_explain_copy', { kind: 'query', grouped: true }],
    ])
  })

  it('the words for the kind are a closed set (a contract from the moment they are sent)', () => {
    const kinds: JsQueryExplainKind[] = [
      'query',
      'count',
      'aggregate',
      'pipeline',
      'document',
      'documentList',
      'collectionList',
    ]

    for (const kind of kinds) {
      trackExplainExpand(rowOf(kind))
    }

    expect(mocks.trackConsoleTool.mock.calls.map(([, props]) => props?.kind)).toEqual([
      'query',
      'count',
      'aggregate',
      'pipeline',
      'document',
      'document_list',
      'collection_list',
    ])
  })
})

describe('script_run — explain_stopped', () => {
  it('none when explanations were attached to the end, otherwise the reason it stopped', () => {
    trackJsQueryRun(runOf())
    trackJsQueryRun(runOf(), null)
    trackJsQueryRun(runOf(), 'failures')
    trackJsQueryRun(runOf(), 'network')

    expect(mocks.trackConsoleTool.mock.calls.map(([, props]) => props?.explain_stopped)).toEqual([
      'none',
      'none',
      'failures',
      'network',
    ])
  })
})

describe('user data', () => {
  it('paths, conditions, code and the project are not sent with any event', () => {
    trackExplainShown(runOf())
    trackExplainExpand(rowOf('query', 3))
    trackExplainCopy(rowOf('pipeline'))
    trackJsQueryRun(runOf(), 'failures')

    const sent = JSON.stringify([mocks.trackUiView.mock.calls, mocks.trackConsoleTool.mock.calls])

    expect(sent).not.toContain('secret')
  })
})
