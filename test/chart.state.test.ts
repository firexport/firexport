import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { TableProfile } from '../entrypoints/app.content/firestore/chart/profile'
import { FIELD_PATHS } from '../entrypoints/app.content/firestore/chart/spec'
import type { AiLayer, FieldPath, SpecPatch } from '../entrypoints/app.content/firestore/chart/spec'
import {
  alignChartScope,
  isChartPanelOpen,
  openChartSections,
  patchChartUser,
  readChartScope,
  resetChartState,
  resetChartUser,
  setChartAi,
  setChartPanelOpen,
  setChartView,
  subscribeChartState,
  toggleChartSection,
  toggleChartSeries,
} from '../entrypoints/app.content/firestore/chart/state'
import type { ChartScope } from '../entrypoints/app.content/firestore/chart/state'
import { inputOf } from './helpers/chartRows'

// **This is a regression test.** View and chart settings per scope (2026-12-15, firestore/chart/state.ts). What it
// protects:
//  - Each scope has its own: the view (table or chart), two layers (Gemini and user), and hidden series. It starts with
//    the table view and empty layers.
//  - The returned object is the snapshot: a change makes a new object and notifies listeners. With the same value the
//    object stays the same and nobody is notified (same view, same Gemini layer, same panel state, reset of an empty
//    layer). Objects already returned are not modified.
//  - Items changed by the user collect in the user layer, and `clear` removes them from it. [Reset] empties only the
//    user layer; the Gemini layer stays.
//  - Hidden series are shown again when an item that changes what the series are (type, X, value, aggregation, split,
//    number of split series) is changed or cleared, when the Gemini layer changes, and on reset. Other items leave them
//    hidden.
//  - Running again (`alignChartScope`): only the user items that pointed to a missing column are removed, and their
//    list is reported (`dropped`). The Gemini layer stays only if **all** the columns it refers to are still there. For
//    the same run nothing happens, and if the layers are unchanged, only the run key is recorded without notifying.
//    `dropped` goes away on the next run or the user's next change.
//  - Whether the settings panel is open, and which groups are expanded, belong to the tab, not to the scope.
//  - If one listener throws, the others are still called.
//
// **What this does not prove:** that React redraws with this snapshot (hooks.ts), when the gate calls `alignChartScope`
// (gate.tsx), and which columns are "usable" (test/chart.profile.test.ts, and `pruneState` in test/chart.spec.test.ts).

const ORDERS = 'qb|projects/p/databases/(default)|collection|/orders'
const USERS = 'qb|projects/p/databases/(default)|collection|/users'
const EDITOR = 'ed|projects/p/databases/enterprise'

const START: ChartScope = { view: 'table', ai: null, user: {}, hidden: [], dropped: [], runKey: null }

const VALUES: { [key: string]: (index: number) => unknown } = {
  status: (index) => (index % 2 === 0 ? 'paid' : 'open'),
  region: (index) => ['KR', 'US', 'JP'][index % 3],
  amount: (index) => 10 + index,
  price: (index) => 2.5 + index,
  // An array is a column that charts do not use.
  tags: (index) => [`t${index}`],
}

/** The profile of a result (six rows) with only those fields: a result whose fields changed after running again. */
function profileOf(...keys: string[]): TableProfile {
  return inputOf(
    Array.from({ length: 6 }, (_, index) => Object.fromEntries(keys.map((key) => [key, VALUES[key]?.(index)]))),
  ).profile
}

const ALL = profileOf('status', 'region', 'amount', 'price')

/** For each item, a change to that item alone. These are all the units that can be locked. */
const CHANGES: { [path in FieldPath]: SpecPatch } = {
  type: { type: 'line' },
  'x.column': { 'x.column': 'region' },
  'x.timeUnit': { 'x.timeUnit': 'month' },
  y: { y: ['amount'] },
  'y.agg': { 'y.agg': 'avg' },
  'series.column': { 'series.column': null },
  'series.topN': { 'series.topN': 3 },
  sort: { sort: 'x_desc' },
  limit: { limit: { topN: 5, groupRest: true } },
  bins: { bins: 10 },
  stack: { stack: 'stacked' },
  orientation: { orientation: 'horizontal' },
  logScale: { logScale: true },
  zeroBase: { zeroBase: false },
  showValues: { showValues: true },
  legend: { legend: 'right' },
  axisNames: { axisNames: true },
  title: { title: 'Orders' },
  labels: { labels: { x: 'Day' } },
}

/** The items that change what the series are. The keys of hidden series would then point to something else. */
const RESHAPING: readonly FieldPath[] = ['type', 'x.column', 'y', 'y.agg', 'series.column', 'series.topN']
const OTHERS = FIELD_PATHS.filter((path) => !RESHAPING.includes(path))

function aiOf(patch: SpecPatch, rationale = 'because'): AiLayer {
  return { patch, rationale }
}

/** Attaches one listener. */
function listen() {
  const listener = vi.fn()

  subscribeChartState(listener)

  return listener
}

beforeEach(() => {
  resetChartState()
})

describe('a scope', () => {
  it('starts as the table view with empty layers, and reads the same object until something changes', () => {
    const first = readChartScope(ORDERS)

    expect(first).toStrictEqual(START)
    expect(readChartScope(ORDERS)).toBe(first)

    setChartView(ORDERS, 'chart')

    expect(readChartScope(ORDERS)).not.toBe(first)
    expect(readChartScope(ORDERS)).toBe(readChartScope(ORDERS))
  })

  it('is kept apart from the other scopes', () => {
    const ai = aiOf({ type: 'bar' })

    setChartView(ORDERS, 'chart')
    setChartAi(ORDERS, ai)
    patchChartUser(ORDERS, { legend: 'right' })
    toggleChartSeries(ORDERS, 'paid')
    alignChartScope(ORDERS, 'run-1', ALL)

    expect(readChartScope(ORDERS)).toStrictEqual({
      view: 'chart',
      ai,
      user: { legend: 'right' },
      hidden: ['paid'],
      dropped: [],
      runKey: 'run-1',
    })
    // Other collections and the query editor are as they were at the start.
    expect(readChartScope(USERS)).toStrictEqual(START)
    expect(readChartScope(EDITOR)).toStrictEqual(START)

    setChartView(EDITOR, 'chart')

    expect(readChartScope(ORDERS).view).toBe('chart')
    expect(readChartScope(USERS).view).toBe('table')
  })

  it('never changes a snapshot it already handed out', () => {
    const start = readChartScope(ORDERS)

    patchChartUser(ORDERS, { type: 'bar' })
    toggleChartSeries(ORDERS, 'paid')

    const middle = readChartScope(ORDERS)

    patchChartUser(ORDERS, { sort: 'x_asc' }, ['type'])
    toggleChartSeries(ORDERS, 'open')
    setChartView(ORDERS, 'chart')
    alignChartScope(ORDERS, 'run-1', ALL)

    expect(start).toStrictEqual(START)
    expect(middle).toStrictEqual({ ...START, user: { type: 'bar' }, hidden: ['paid'] })
    expect(readChartScope(ORDERS)).toStrictEqual({
      view: 'chart',
      ai: null,
      user: { sort: 'x_asc' },
      hidden: ['open'],
      dropped: [],
      runKey: 'run-1',
    })
  })
})

describe('the view', () => {
  it('switches between the table and the chart, and tells listeners only when it changed', () => {
    const listener = listen()

    setChartView(ORDERS, 'chart')

    const chart = readChartScope(ORDERS)

    expect(chart.view).toBe('chart')
    expect(listener).toHaveBeenCalledTimes(1)

    setChartView(ORDERS, 'chart')

    expect(readChartScope(ORDERS)).toBe(chart)
    expect(listener).toHaveBeenCalledTimes(1)

    setChartView(ORDERS, 'table')

    expect(readChartScope(ORDERS).view).toBe('table')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('does not tell listeners when a new scope is set to the table it already shows', () => {
    const listener = listen()

    setChartView(ORDERS, 'table')

    expect(listener).not.toHaveBeenCalled()
    expect(readChartScope(ORDERS)).toStrictEqual(START)
  })

  it('keeps the layers and the hidden series when the view changes', () => {
    const ai = aiOf({ type: 'bar' })

    setChartAi(ORDERS, ai)
    patchChartUser(ORDERS, { legend: 'right' })
    toggleChartSeries(ORDERS, 'paid')
    setChartView(ORDERS, 'chart')
    setChartView(ORDERS, 'table')
    setChartView(ORDERS, 'chart')

    expect(readChartScope(ORDERS)).toStrictEqual({
      ...START,
      view: 'chart',
      ai,
      user: { legend: 'right' },
      hidden: ['paid'],
    })
  })
})

describe('the user layer', () => {
  it('collects the items the user changed, the latest value of each', () => {
    const listener = listen()

    patchChartUser(ORDERS, { type: 'bar', 'x.column': 'region' })
    patchChartUser(ORDERS, { legend: 'right' })
    patchChartUser(ORDERS, { type: 'line', y: ['amount', null], 'y.agg': ['sum', 'count'] })

    expect(readChartScope(ORDERS).user).toStrictEqual({
      type: 'line',
      'x.column': 'region',
      legend: 'right',
      y: ['amount', null],
      'y.agg': ['sum', 'count'],
    })
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('removes the cleared items from the layer', () => {
    patchChartUser(ORDERS, { 'x.column': 'createdAt', 'x.timeUnit': 'month', legend: 'right' })
    // X was changed, so the old time unit lost its meaning.
    patchChartUser(ORDERS, { 'x.column': 'region' }, ['x.timeUnit'])

    expect(readChartScope(ORDERS).user).toStrictEqual({ 'x.column': 'region', legend: 'right' })

    // One item was set back to "Auto": nothing is changed, only cleared.
    patchChartUser(ORDERS, {}, ['legend'])

    expect(readChartScope(ORDERS).user).toStrictEqual({ 'x.column': 'region' })
    expect(Object.hasOwn(readChartScope(ORDERS).user, 'legend')).toBe(false)
  })

  it('does not touch the Gemini layer or the view', () => {
    const ai = aiOf({ type: 'bar', legend: 'top' })

    setChartView(ORDERS, 'chart')
    setChartAi(ORDERS, ai)
    patchChartUser(ORDERS, { type: 'line', legend: 'hidden' })
    patchChartUser(ORDERS, {}, ['type'])

    expect(readChartScope(ORDERS)).toMatchObject({ view: 'chart', user: { legend: 'hidden' } })
    expect(readChartScope(ORDERS).ai).toBe(ai)
    expect(ai).toStrictEqual(aiOf({ type: 'bar', legend: 'top' }))
  })

  it('reset empties the user layer and keeps the Gemini layer', () => {
    const ai = aiOf({ type: 'bar' })

    setChartView(ORDERS, 'chart')
    setChartAi(ORDERS, ai)
    patchChartUser(ORDERS, { type: 'line', legend: 'right' })

    const listener = listen()

    resetChartUser(ORDERS)

    expect(readChartScope(ORDERS)).toStrictEqual({ ...START, view: 'chart', ai })
    expect(readChartScope(ORDERS).ai).toBe(ai)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('reset does nothing when the user layer is already empty', () => {
    setChartAi(ORDERS, aiOf({ type: 'bar' }))

    const before = readChartScope(ORDERS)
    const listener = listen()

    resetChartUser(ORDERS)
    resetChartUser(USERS)

    expect(readChartScope(ORDERS)).toBe(before)
    expect(readChartScope(USERS)).toStrictEqual(START)
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('the Gemini layer', () => {
  it('is replaced as a whole — applied, then undone with the layer before it or with none', () => {
    const first = aiOf({ type: 'bar', 'x.column': 'region' }, 'first')
    const second = aiOf({ type: 'line' }, 'second')
    const listener = listen()

    setChartAi(ORDERS, first)
    setChartAi(ORDERS, second)

    expect(readChartScope(ORDERS).ai).toBe(second)

    setChartAi(ORDERS, first)

    expect(readChartScope(ORDERS).ai).toBe(first)

    setChartAi(ORDERS, null)

    expect(readChartScope(ORDERS).ai).toBeNull()
    expect(listener).toHaveBeenCalledTimes(4)
  })

  it('leaves the user layer alone', () => {
    patchChartUser(ORDERS, { type: 'line', legend: 'right' })

    const { user } = readChartScope(ORDERS)

    setChartAi(ORDERS, aiOf({ type: 'bar', legend: 'hidden' }))
    setChartAi(ORDERS, null)

    expect(readChartScope(ORDERS).user).toBe(user)
    expect(user).toStrictEqual({ type: 'line', legend: 'right' })
  })

  it('does nothing when it is the layer already there', () => {
    const ai = aiOf({ type: 'bar' })

    setChartAi(ORDERS, ai)
    toggleChartSeries(ORDERS, 'paid')

    const before = readChartScope(ORDERS)
    const listener = listen()

    setChartAi(ORDERS, ai)
    // Removes a layer that does not exist yet.
    setChartAi(USERS, null)

    expect(readChartScope(ORDERS)).toBe(before)
    expect(before.hidden).toEqual(['paid'])
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('hidden series', () => {
  it('are hidden and shown again by key, in the order they were hidden', () => {
    const listener = listen()

    toggleChartSeries(ORDERS, 'paid')
    toggleChartSeries(ORDERS, 'open')
    toggleChartSeries(ORDERS, 'refunded')

    expect(readChartScope(ORDERS).hidden).toEqual(['paid', 'open', 'refunded'])

    toggleChartSeries(ORDERS, 'open')

    expect(readChartScope(ORDERS).hidden).toEqual(['paid', 'refunded'])

    toggleChartSeries(ORDERS, 'open')

    expect(readChartScope(ORDERS).hidden).toEqual(['paid', 'refunded', 'open'])
    expect(listener).toHaveBeenCalledTimes(5)
    expect(readChartScope(USERS).hidden).toEqual([])
  })

  it.each(RESHAPING)('are shown again when the user changes %s', (path) => {
    toggleChartSeries(ORDERS, 'paid')
    patchChartUser(ORDERS, CHANGES[path])

    expect(readChartScope(ORDERS).hidden).toEqual([])
  })

  it.each(RESHAPING)('are shown again when the user clears %s', (path) => {
    patchChartUser(ORDERS, CHANGES[path])
    toggleChartSeries(ORDERS, 'paid')
    patchChartUser(ORDERS, {}, [path])

    expect(readChartScope(ORDERS).hidden).toEqual([])
  })

  it.each(OTHERS)('stay hidden when the user changes or clears %s', (path) => {
    toggleChartSeries(ORDERS, 'paid')
    patchChartUser(ORDERS, CHANGES[path])

    expect(readChartScope(ORDERS).hidden).toEqual(['paid'])

    patchChartUser(ORDERS, {}, [path])

    expect(readChartScope(ORDERS).hidden).toEqual(['paid'])
    expect(readChartScope(ORDERS).user).toStrictEqual({})
  })

  it('are shown again when one of several changed items reshapes the series', () => {
    toggleChartSeries(ORDERS, 'paid')
    patchChartUser(ORDERS, { legend: 'right', title: 'Orders', 'series.topN': 3 })

    expect(readChartScope(ORDERS).hidden).toEqual([])

    toggleChartSeries(ORDERS, 'paid')
    // Only the display is changed, but what is cleared along with it is the split.
    patchChartUser(ORDERS, { legend: 'top' }, ['series.topN'])

    expect(readChartScope(ORDERS).hidden).toEqual([])
  })

  it('are shown again when the Gemini layer is applied or undone', () => {
    toggleChartSeries(ORDERS, 'paid')
    setChartAi(ORDERS, aiOf({ type: 'bar' }))

    expect(readChartScope(ORDERS).hidden).toEqual([])

    toggleChartSeries(ORDERS, 'paid')
    setChartAi(ORDERS, null)

    expect(readChartScope(ORDERS).hidden).toEqual([])
  })

  it('are shown again on reset', () => {
    patchChartUser(ORDERS, { legend: 'right' })
    toggleChartSeries(ORDERS, 'paid')
    resetChartUser(ORDERS)

    expect(readChartScope(ORDERS).hidden).toEqual([])
  })
})

describe('after a rerun', () => {
  it('drops only the user items that pointed at a vanished column, and reports them', () => {
    patchChartUser(ORDERS, {
      type: 'bar',
      'x.column': 'region',
      y: ['amount', 'price'],
      'y.agg': ['sum', 'avg'],
      'series.column': 'status',
      'series.topN': 4,
      sort: 'x_asc',
      legend: 'right',
    })
    alignChartScope(ORDERS, 'run-1', ALL)

    const listener = listen()

    // The result of the edited query has no `status` and no `price`.
    alignChartScope(ORDERS, 'run-2', profileOf('region', 'amount'))

    expect(readChartScope(ORDERS)).toStrictEqual({
      view: 'table',
      ai: null,
      // Items that depend on a column are released too: the aggregation if the value is gone, and the number of split
      // series if the split is gone.
      user: { type: 'bar', 'x.column': 'region', sort: 'x_asc', legend: 'right' },
      hidden: [],
      dropped: [
        { path: 'y', column: 'price' },
        { path: 'series.column', column: 'status' },
      ],
      runKey: 'run-2',
    })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('treats a column the chart can no longer use as vanished', () => {
    const unusable = profileOf('region', 'amount', 'tags')

    expect(unusable.byKey.get('tags')?.kind).toBe('unused')

    patchChartUser(ORDERS, { 'x.column': 'tags', 'x.timeUnit': 'day', y: ['amount'] })
    alignChartScope(ORDERS, 'run-1', unusable)

    expect(readChartScope(ORDERS)).toMatchObject({
      user: { y: ['amount'] },
      dropped: [{ path: 'x.column', column: 'tags' }],
    })
    expect(readChartScope(ORDERS).user).toStrictEqual({ y: ['amount'] })
  })

  it('writes only the run key, without telling anyone, when the layers still fit', () => {
    const ai = aiOf({ type: 'bar', 'x.column': 'region', y: ['amount'] })

    setChartView(ORDERS, 'chart')
    setChartAi(ORDERS, ai)
    patchChartUser(ORDERS, { 'series.column': 'status', legend: 'right' })
    toggleChartSeries(ORDERS, 'paid')

    const before = readChartScope(ORDERS)
    const listener = listen()

    alignChartScope(ORDERS, 'run-1', ALL)

    const after = readChartScope(ORDERS)

    expect(listener).not.toHaveBeenCalled()
    expect(after).toStrictEqual({ ...before, runKey: 'run-1' })
    expect(after.ai).toBe(ai)
    expect(after.user).toBe(before.user)
    expect(after.hidden).toBe(before.hidden)

    // It stays the same after running again, even for a result with more fields.
    alignChartScope(ORDERS, 'run-2', profileOf('status', 'region', 'amount', 'price', 'tags'))

    expect(listener).not.toHaveBeenCalled()
    expect(readChartScope(ORDERS)).toStrictEqual({ ...before, runKey: 'run-2' })
  })

  it('gives a scope nobody touched its run key and nothing else', () => {
    const listener = listen()

    alignChartScope(ORDERS, 'run-1', ALL)

    expect(readChartScope(ORDERS)).toStrictEqual({ ...START, runKey: 'run-1' })
    expect(readChartScope(USERS)).toStrictEqual(START)
    expect(listener).not.toHaveBeenCalled()
  })

  it('does nothing for the run it is already aligned to', () => {
    patchChartUser(ORDERS, { 'series.column': 'status' })
    alignChartScope(ORDERS, 'run-1', ALL)

    const before = readChartScope(ORDERS)
    const listener = listen()

    // Called on every draw of the same run. It does not look again, whatever the profile is.
    alignChartScope(ORDERS, 'run-1', ALL)
    alignChartScope(ORDERS, 'run-1', profileOf('amount'))

    expect(readChartScope(ORDERS)).toBe(before)
    expect(listener).not.toHaveBeenCalled()
  })

  it('keeps the Gemini layer only when every column it uses is still there', () => {
    const ai = aiOf({
      type: 'bar',
      'x.column': 'region',
      y: ['amount', null],
      'series.column': 'status',
      title: 'Sales',
    })

    setChartAi(ORDERS, ai)
    alignChartScope(ORDERS, 'run-1', ALL)
    alignChartScope(ORDERS, 'run-2', profileOf('status', 'region', 'amount'))

    expect(readChartScope(ORDERS).ai).toBe(ai)

    const listener = listen()

    // Only `status` is missing: the whole layer is discarded (no half is kept).
    alignChartScope(ORDERS, 'run-3', profileOf('region', 'amount'))

    expect(readChartScope(ORDERS)).toStrictEqual({ ...START, runKey: 'run-3' })
    expect(listener).toHaveBeenCalledTimes(1)
    // The discarded layer itself is not modified, because undo may be holding on to it.
    expect(ai.patch).toStrictEqual({
      type: 'bar',
      'x.column': 'region',
      y: ['amount', null],
      'series.column': 'status',
      title: 'Sales',
    })
  })

  it('reports only what the user layer lost, and keeps what the user set over a dropped Gemini layer', () => {
    setChartAi(ORDERS, aiOf({ type: 'bar', 'x.column': 'status' }))
    patchChartUser(ORDERS, { y: ['amount'], legend: 'right' })
    alignChartScope(ORDERS, 'run-1', profileOf('region', 'amount'))

    expect(readChartScope(ORDERS)).toStrictEqual({
      ...START,
      user: { y: ['amount'], legend: 'right' },
      dropped: [],
      runKey: 'run-1',
    })
  })

  it('keeps a Gemini layer and user items that name no column', () => {
    const ai = aiOf({ type: 'kpi', y: [null], 'series.column': null })

    setChartAi(ORDERS, ai)
    patchChartUser(ORDERS, { type: 'bar', 'series.column': null, y: [null], stack: 'stacked' })

    const { user } = readChartScope(ORDERS)

    alignChartScope(ORDERS, 'run-1', profileOf('amount'))

    expect(readChartScope(ORDERS).ai).toBe(ai)
    expect(readChartScope(ORDERS).user).toBe(user)
    expect(readChartScope(ORDERS).dropped).toEqual([])
  })

  it('shows the hidden series again when a user item was dropped or the Gemini layer went away', () => {
    patchChartUser(ORDERS, { 'series.column': 'status' })
    toggleChartSeries(ORDERS, 'paid')
    alignChartScope(ORDERS, 'run-1', profileOf('region', 'amount'))

    expect(readChartScope(ORDERS).hidden).toEqual([])

    setChartAi(USERS, aiOf({ 'series.column': 'status' }))
    toggleChartSeries(USERS, 'paid')
    alignChartScope(USERS, 'run-1', profileOf('region', 'amount'))

    expect(readChartScope(USERS).ai).toBeNull()
    expect(readChartScope(USERS).hidden).toEqual([])
  })

  it('clears the dropped list on the next run, and keeps the hidden series when nothing more is lost', () => {
    patchChartUser(ORDERS, { 'series.column': 'status', legend: 'right' })
    alignChartScope(ORDERS, 'run-1', profileOf('region', 'amount'))
    toggleChartSeries(ORDERS, 'KR')

    expect(readChartScope(ORDERS).dropped).toEqual([{ path: 'series.column', column: 'status' }])

    const listener = listen()

    alignChartScope(ORDERS, 'run-2', profileOf('region', 'amount'))

    // The notice on the basis line has to go away, so this time it does notify.
    expect(listener).toHaveBeenCalledTimes(1)
    expect(readChartScope(ORDERS)).toStrictEqual({
      ...START,
      user: { legend: 'right' },
      hidden: ['KR'],
      dropped: [],
      runKey: 'run-2',
    })
  })

  it('clears the dropped list on the next change by the user', () => {
    patchChartUser(ORDERS, { 'series.column': 'status', legend: 'right' })
    alignChartScope(ORDERS, 'run-1', profileOf('region', 'amount'))
    patchChartUser(ORDERS, { showValues: true })

    expect(readChartScope(ORDERS).dropped).toEqual([])

    patchChartUser(USERS, { 'series.column': 'status', legend: 'right' })
    alignChartScope(USERS, 'run-1', profileOf('region', 'amount'))
    resetChartUser(USERS)

    expect(readChartScope(USERS).dropped).toEqual([])
  })

  it('keeps the view', () => {
    setChartView(ORDERS, 'chart')
    patchChartUser(ORDERS, { 'series.column': 'status' })
    alignChartScope(ORDERS, 'run-1', profileOf('amount'))
    alignChartScope(ORDERS, 'run-2', ALL)

    expect(readChartScope(ORDERS).view).toBe('chart')
  })

  it('aligns each scope to its own run', () => {
    patchChartUser(ORDERS, { 'series.column': 'status' })
    patchChartUser(USERS, { 'series.column': 'status' })
    alignChartScope(ORDERS, 'run-1', profileOf('amount'))

    expect(readChartScope(ORDERS).user).toStrictEqual({})
    expect(readChartScope(USERS)).toStrictEqual({ ...START, user: { 'series.column': 'status' } })
  })
})

describe('the settings panel', () => {
  it('starts open, and tells listeners only when it opens or closes', () => {
    const listener = listen()

    expect(isChartPanelOpen()).toBe(true)

    setChartPanelOpen(true)

    expect(listener).not.toHaveBeenCalled()

    setChartPanelOpen(false)
    setChartPanelOpen(false)

    expect(isChartPanelOpen()).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)

    setChartPanelOpen(true)

    expect(isChartPanelOpen()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('starts with both sections folded, and opens and folds them one by one', () => {
    const listener = listen()
    const start = openChartSections()

    expect(start).toEqual([])
    expect(openChartSections()).toBe(start)

    toggleChartSection('display')

    const one = openChartSections()

    expect(one).toEqual(['display'])
    expect(openChartSections()).toBe(one)

    toggleChartSection('axis')

    expect(openChartSections()).toEqual(['display', 'axis'])

    toggleChartSection('display')

    expect(openChartSections()).toEqual(['axis'])
    expect(listener).toHaveBeenCalledTimes(3)
    // The array already returned is unchanged.
    expect(start).toEqual([])
    expect(one).toEqual(['display'])
  })

  it('belongs to the tab, not to a scope', () => {
    setChartPanelOpen(false)
    toggleChartSection('axis')
    setChartView(ORDERS, 'chart')
    patchChartUser(USERS, { type: 'bar' })
    resetChartUser(USERS)
    alignChartScope(EDITOR, 'run-1', ALL)

    expect(isChartPanelOpen()).toBe(false)
    expect(openChartSections()).toEqual(['axis'])
    expect(readChartScope(ORDERS)).toStrictEqual({ ...START, view: 'chart' })
  })
})

describe('subscribeChartState', () => {
  it('stops telling a listener that stopped listening', () => {
    const first = vi.fn()
    const second = vi.fn()
    const stop = subscribeChartState(first)

    subscribeChartState(second)
    setChartView(ORDERS, 'chart')
    stop()
    setChartView(ORDERS, 'table')
    toggleChartSeries(ORDERS, 'paid')

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(3)
  })

  it('keeps going when a listener throws', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error('boom')
    const second = vi.fn()

    subscribeChartState(() => {
      throw failure
    })
    subscribeChartState(second)

    expect(() => setChartView(ORDERS, 'chart')).not.toThrow()
    expect(() => setChartPanelOpen(false)).not.toThrow()
    expect(readChartScope(ORDERS).view).toBe('chart')
    expect(isChartPanelOpen()).toBe(false)
    expect(second).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith(failure)
  })
})

describe('a tab that has just loaded', () => {
  it('shows the table in every scope, with the settings panel open and both sections folded', async () => {
    // The other tests in this file see the value after `resetChartState`. Here the module is loaded afresh to see the
    // initial value.
    vi.resetModules()

    const fresh = await import('../entrypoints/app.content/firestore/chart/state')

    expect(fresh.readChartScope(ORDERS)).toStrictEqual(START)
    expect(fresh.isChartPanelOpen()).toBe(true)
    expect(fresh.openChartSections()).toEqual([])
  })
})

describe('resetChartState', () => {
  it('forgets the scopes, the listeners and the panel', () => {
    const listener = listen()

    setChartView(ORDERS, 'chart')
    patchChartUser(ORDERS, { type: 'bar' })
    setChartPanelOpen(false)
    toggleChartSection('axis')
    listener.mockClear()

    resetChartState()

    expect(readChartScope(ORDERS)).toStrictEqual(START)
    expect(isChartPanelOpen()).toBe(true)
    expect(openChartSections()).toEqual([])

    setChartView(ORDERS, 'chart')

    expect(listener).not.toHaveBeenCalled()
  })
})
