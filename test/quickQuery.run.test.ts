/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runQuickQuery } from '../entrypoints/app.content/firestore/quickQuery/run'
import { parseQuery } from '../utils/consoleQuery'
import type { QuickFilter, QuickQuery } from '../utils/quickQuery'

// **regression test.** The side that runs quick queries (firestore/quickQuery/run.ts, 2026-10-23; first covered by the
// 2026-10-27 QA), written as the spec of the new behavior. It pins the three ways of putting a query into the console
// (the panel's card, the query builder URL, the editor text) and the event at the end of each. The console side (the
// current URL, the router, the filter card, the editor) and the events are fakes.
//
// What this pins: the query builder uses 100 without a limit (it does not inherit the limit of the previous URL,
// measured 2026-10-23); asked values go in order; without a scope it is `no_scope`; even when the URL is already that
// one, it is drawn again by way of the same query with only another limit (`redrawVia`, measured 2026-10-27); the list
// limits of Standard (`builder_values`); more than 10 values typed in the panel are a matter of that field (`value`); a
// document path or an empty segment in the editor's collection field is reported as such and nothing is written; a
// disabled Run button is pressed once more, and if it is still disabled, `run_disabled`. The event is a single
// `quick_query` of `console_tool`, and an asked field that could not be read (`value`) sends none. Names, fields and
// values are in no property.
//
// Not covered here: whether the console really runs with that URL or text, and how much the console reads for the query
// passed through (limit 1; measured in consoleRouter.ts).

const mocks = vi.hoisted(() => ({
  href: '',
  routeConsole: vi.fn(async (_href: string, _options?: { redrawVia?: string }) => 'spa' as const),
  trackConsoleTool: vi.fn(),
  writeEditorText: vi.fn((_text: string) => 'written' as 'written' | 'unverified' | 'failed'),
  clickEditorRun: vi.fn(() => 'clicked' as 'clicked' | 'missing' | 'disabled'),
  applyToFilterCard: vi.fn(async () => ({ ok: true }) as { ok: true } | { ok: false; step: string }),
}))

vi.mock('../entrypoints/app.content/consoleLocation', () => ({
  consoleHref: () => mocks.href,
}))

vi.mock('../entrypoints/app.content/consoleRouter', () => ({
  routeConsole: mocks.routeConsole,
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackConsoleTool: mocks.trackConsoleTool,
}))

vi.mock('../entrypoints/app.content/firestore/consoleEditor', () => ({
  writeEditorText: mocks.writeEditorText,
  clickEditorRun: mocks.clickEditorRun,
}))

vi.mock('../entrypoints/app.content/firestore/quickQuery/panelFilter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/quickQuery/panelFilter')>()),
  applyToFilterCard: mocks.applyToFilterCard,
}))

const COLLECTION = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers'
const BUILDER = (query: string) =>
  `${COLLECTION}?view=query-view&scopeType=collection&scopeName=%2Fusers&query=${encodeURIComponent(query)}`

function quick(overrides: Partial<QuickQuery> = {}): QuickQuery {
  return {
    id: 'q1',
    project: 'demo',
    database: '(default)',
    name: 'Secret name',
    filters: [],
    sorts: [{ field: 'createdAt', direction: 'desc' }],
    createdAt: 1,
    ...overrides,
  }
}

function filter(overrides: Partial<QuickFilter> = {}): QuickFilter {
  return { field: 'name', op: 'eq', type: 'string', value: 'Ann', ...overrides }
}

const ASK_NAME = quick({ sorts: [], filters: [filter({ value: '', ask: true })] })

/** Reads `query` in the URL passed to the router the way the console does (decoding it one more time, encode.ts). */
function routedClauses(call = 0) {
  const href = mocks.routeConsole.mock.calls[call]?.[0]

  if (href === undefined) {
    throw new Error('the router was not called')
  }

  const clauses = parseQuery(decodeURIComponent(new URL(href).searchParams.get('query') ?? ''))

  if (clauses === null) {
    throw new Error('the console cannot read this query')
  }

  return clauses
}

function tracked() {
  return mocks.trackConsoleTool.mock.calls.map(([tool, props]) => ({ tool, props }))
}

beforeEach(() => {
  mocks.href = BUILDER('1|LIM|1/2')
  mocks.routeConsole.mockClear()
  mocks.trackConsoleTool.mockClear()
  mocks.writeEditorText.mockReset().mockReturnValue('written')
  mocks.clickEditorRun.mockReset().mockReturnValue('clicked')
  mocks.applyToFilterCard.mockReset().mockResolvedValue({ ok: true })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('query builder: replaces only query in the URL and passes it to the router', () => {
  it('uses 100 without a limit and does not inherit the limit of the current URL (2)', async () => {
    await expect(runQuickQuery(quick(), [], { surface: 'builder' })).resolves.toEqual({ ok: true })

    expect(routedClauses()).toEqual([
      { kind: 'limit', value: '100' },
      { kind: 'orderBy', field: 'createdAt', direction: 'DESC' },
    ])
    expect(new URL(mocks.routeConsole.mock.calls[0]?.[0] ?? '').searchParams.get('scopeName')).toBe('/users')
  })

  it('uses the limit when there is one', async () => {
    await runQuickQuery(quick({ limit: 5 }), [], { surface: 'builder' })

    expect(routedClauses()[0]).toEqual({ kind: 'limit', value: '5' })
  })

  it('puts asked values in the order of the asked conditions, with saved values in their place', async () => {
    const query = quick({
      sorts: [],
      filters: [
        filter({ value: '', ask: true }),
        filter({ field: 'age', op: 'gte', type: 'number', value: '20' }),
        filter({ field: 'tags', op: 'in', value: '', ask: true }),
      ],
    })

    await runQuickQuery(query, ['Bo', 'x, y'], { surface: 'builder' })

    expect(routedClauses()).toEqual([
      { kind: 'limit', value: '100' },
      { kind: 'where', field: 'name', op: 'EQ', value: '"Bo"' },
      { kind: 'where', field: 'age', op: 'GTE', value: '20' },
      { kind: 'where', field: 'tags', op: 'IN', value: '["x", "y"]' },
    ])
  })

  it('goes straight to a different URL', async () => {
    await runQuickQuery(quick(), [], { surface: 'builder' })

    expect(mocks.routeConsole).toHaveBeenCalledWith(expect.any(String), { redrawVia: undefined })
  })

  it('draws again even when the URL is already that one, by way of the same query with a limit of 1, so that edited fields and stale results do not stay (measured 2026-10-27)', async () => {
    mocks.href = BUILDER('2|LIM|3/100|ORD|9/createdAt|DESC')

    await expect(runQuickQuery(quick(), [], { surface: 'builder' })).resolves.toEqual({ ok: true })

    expect(mocks.routeConsole).toHaveBeenCalledTimes(1)
    expect(mocks.routeConsole).toHaveBeenCalledWith(mocks.href, {
      redrawVia: BUILDER('2|LIM|1/1|ORD|9/createdAt|DESC'),
    })
    expect(tracked()).toEqual([{ tool: 'quick_query', props: { screen: 'firestore', outcome: 'run', asked: false } }])
  })

  it('goes by way of 2 when the limit is already 1: the router ignores a query passed through that equals the target', async () => {
    mocks.href = BUILDER('2|LIM|1/1|ORD|9/createdAt|DESC')

    await runQuickQuery(quick({ limit: 1 }), [], { surface: 'builder' })

    expect(mocks.routeConsole).toHaveBeenCalledWith(mocks.href, {
      redrawVia: BUILDER('2|LIM|1/2|ORD|9/createdAt|DESC'),
    })
  })

  it('the same with asked values: asking and running the same value again passes through with that value', async () => {
    mocks.href = BUILDER('2|LIM|3/100|WH|1|4/name|EQ|STR|3/Ann')

    await runQuickQuery(ASK_NAME, ['Ann'], { surface: 'builder' })

    expect(mocks.routeConsole).toHaveBeenCalledWith(mocks.href, {
      redrawVia: BUILDER('2|LIM|1/1|WH|1|4/name|EQ|STR|3/Ann'),
    })
  })

  it('is no_scope without a scope: does not call the router and counts as a failure', async () => {
    mocks.href = `${COLLECTION.replace('/~2Fusers', '')}?view=query-view`

    await expect(runQuickQuery(quick(), [], { surface: 'builder' })).resolves.toEqual({ ok: false, reason: 'no_scope' })

    expect(mocks.routeConsole).not.toHaveBeenCalled()
    expect(tracked()).toEqual([
      {
        tool: 'quick_query',
        props: { screen: 'firestore', outcome: 'failed', asked: false, failure_reason: 'no_scope' },
      },
    ])
  })

  it('is value when an asked number cannot be read, with the index of that field, and without the router or an event', async () => {
    const query = quick({ sorts: [], filters: [filter({ field: 'age', type: 'number', value: '', ask: true })] })

    await expect(runQuickQuery(query, ['x'], { surface: 'builder' })).resolves.toEqual({
      ok: false,
      reason: 'value',
      askedIndex: 0,
    })

    expect(mocks.routeConsole).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })

  it('is builder_values when asked values exceed the list limits of Standard: does not run (the empty result looked like there was no data)', async () => {
    const query = quick({ sorts: [], filters: [filter({ op: 'in', value: '', ask: true })] })
    const values = Array.from({ length: 31 }, (_, i) => `v${i}`).join(', ')

    await expect(runQuickQuery(query, [values], { surface: 'builder' })).resolves.toEqual({
      ok: false,
      reason: 'builder_values',
    })

    expect(mocks.routeConsole).not.toHaveBeenCalled()
    expect(tracked()[0]?.props).toMatchObject({ outcome: 'failed', asked: true, failure_reason: 'builder_values' })
  })

  it('a value with % also goes as text that the console can read', async () => {
    await runQuickQuery(ASK_NAME, ['100%'], { surface: 'builder' })

    expect(routedClauses()).toContainEqual({ kind: 'where', field: 'name', op: 'EQ', value: '"100%"' })
  })
})

describe('panel: the filter card of the console', () => {
  const card = {} as Element

  it('is run when the card was filled in and applied', async () => {
    await expect(runQuickQuery(quick(), [], { surface: 'panel', card })).resolves.toEqual({ ok: true })

    expect(mocks.applyToFilterCard).toHaveBeenCalledWith(card, { field: 'createdAt', filter: null, sort: 'desc' })
    expect(tracked()).toEqual([
      { tool: 'quick_query', props: { screen: 'firestore_panel', outcome: 'run', asked: false } },
    ])
  })

  it('says at which step of the card it stopped, with names, fields and values in no property', async () => {
    mocks.applyToFilterCard.mockResolvedValueOnce({ ok: false, step: 'operator' })

    await expect(runQuickQuery(ASK_NAME, ['Zelda'], { surface: 'panel', card })).resolves.toEqual({
      ok: false,
      reason: 'panel_operator',
    })

    const [event] = tracked()

    expect(event).toEqual({
      tool: 'quick_query',
      props: { screen: 'firestore_panel', outcome: 'failed', asked: true, failure_reason: 'panel_operator' },
    })
    expect(JSON.stringify(event)).not.toMatch(/Secret name|"name"|Zelda/)
  })

  it('more than 10 values typed into an asked list are a matter of that field: they are not put into the card and do not count as a failure (2026-10-27 QA)', async () => {
    const query = quick({ sorts: [], filters: [filter({ field: 'status', op: 'in', value: '', ask: true })] })
    const values = Array.from({ length: 11 }, (_, i) => `s${i}`).join(', ')

    await expect(runQuickQuery(query, [values], { surface: 'panel', card })).resolves.toEqual({
      ok: false,
      reason: 'value',
      askedIndex: 0,
      tooMany: true,
    })

    expect(mocks.applyToFilterCard).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool).not.toHaveBeenCalled()
  })

  it('for a document ID condition the card does not enable Apply: not put into the card, and blocked', async () => {
    const query = quick({ sorts: [], filters: [filter({ field: '__name__', value: 'abc' })] })

    await expect(runQuickQuery(query, [], { surface: 'panel', card })).resolves.toEqual({
      ok: false,
      reason: 'blocked',
    })
    expect(mocks.applyToFilterCard).not.toHaveBeenCalled()
  })
})

describe('editor: writes the text and presses Run', () => {
  const native = (collection: string) => ({ surface: 'editor' as const, dialect: 'native' as const, collection })
  const mongo = (collection: string) => ({ surface: 'editor' as const, dialect: 'mongo' as const, collection })

  it('Native: 100 without a limit, writes and presses', async () => {
    await expect(runQuickQuery(quick(), [], native(' users '))).resolves.toEqual({ ok: true })

    expect(mocks.writeEditorText).toHaveBeenCalledWith(
      'db.pipeline()\n  .collection("users")\n  .sort(field("createdAt").descending())\n  .limit(100)',
    )
    expect(mocks.clickEditorRun).toHaveBeenCalledTimes(1)
    expect(tracked()).toEqual([
      { tool: 'quick_query', props: { screen: 'firestore_editor', outcome: 'run', asked: false } },
    ])
  })

  it('is no_collection when the collection field is empty', async () => {
    await expect(runQuickQuery(quick(), [], native('  '))).resolves.toEqual({ ok: false, reason: 'no_collection' })
    expect(mocks.writeEditorText).not.toHaveBeenCalled()
  })

  it('says so for a document path or an empty segment in Native: does not ask for a collection and does not write (2026-10-27 QA)', async () => {
    await expect(runQuickQuery(quick(), [], native('users/abc'))).resolves.toEqual({
      ok: false,
      reason: 'document_path',
    })
    await expect(runQuickQuery(quick(), [], native('a//b'))).resolves.toEqual({ ok: false, reason: 'empty_segment' })

    expect(mocks.writeEditorText).not.toHaveBeenCalled()
    expect(tracked().map((event) => event.props.failure_reason)).toEqual(['document_path', 'empty_segment'])
  })

  it('runs with a subcollection path, and Mongo looks only at the name', async () => {
    await expect(runQuickQuery(quick(), [], native('users/abc/orders'))).resolves.toEqual({ ok: true })
    expect(mocks.writeEditorText.mock.calls[0]?.[0]).toContain('.collection("users/abc/orders")')

    await expect(runQuickQuery(quick(), [], mongo('users/abc'))).resolves.toEqual({ ok: true })
    expect(mocks.writeEditorText).toHaveBeenCalledTimes(2)
  })

  it('is editor_write when the editor could not be written to: does not press', async () => {
    mocks.writeEditorText.mockReturnValueOnce('failed')

    await expect(runQuickQuery(quick(), [], native('users'))).resolves.toEqual({ ok: false, reason: 'editor_write' })
    expect(mocks.clickEditorRun).not.toHaveBeenCalled()
  })

  it('Mongo: run_button when there is no Run button, without pressing again', async () => {
    mocks.clickEditorRun.mockReturnValue('missing')

    await expect(runQuickQuery(quick(), [], mongo('users'))).resolves.toEqual({ ok: false, reason: 'run_button' })

    expect(mocks.clickEditorRun).toHaveBeenCalledTimes(1)
    expect(tracked()).toEqual([
      {
        tool: 'quick_query',
        props: { screen: 'firestore_mongo', outcome: 'failed', asked: false, failure_reason: 'run_button' },
      },
    ])
  })

  it('presses once more after 100ms when the Run button is disabled, and runs if it has been enabled in the meantime', async () => {
    vi.useFakeTimers()
    mocks.clickEditorRun.mockReturnValueOnce('disabled').mockReturnValueOnce('clicked')

    const result = runQuickQuery(quick(), [], native('users'))

    await vi.advanceTimersByTimeAsync(99)
    expect(mocks.clickEditorRun).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toEqual({ ok: true })
    expect(mocks.clickEditorRun).toHaveBeenCalledTimes(2)
  })

  it('is run_disabled when it is disabled both times, told apart from not found', async () => {
    vi.useFakeTimers()
    mocks.clickEditorRun.mockReturnValue('disabled')

    const result = runQuickQuery(quick(), [], native('users'))

    await vi.advanceTimersByTimeAsync(100)

    await expect(result).resolves.toEqual({ ok: false, reason: 'run_disabled' })
    expect(mocks.clickEditorRun).toHaveBeenCalledTimes(2)
    expect(tracked()[0]?.props.failure_reason).toBe('run_disabled')
  })

  it('a $ field in Mongo is blocked: does not write', async () => {
    const query = quick({ sorts: [{ field: '$type', direction: 'asc' }] })

    await expect(runQuickQuery(query, [], mongo('users'))).resolves.toEqual({ ok: false, reason: 'blocked' })
    expect(mocks.writeEditorText).not.toHaveBeenCalled()
  })
})
