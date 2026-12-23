import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { queryCode } from '../entrypoints/app.content/firestore/editorCode'
import { completeQuery } from '../entrypoints/app.content/firestore/editorQuery'
import {
  builderQueryString,
  builderUrlWith,
  editorQueryOf,
} from '../entrypoints/app.content/firestore/quickQuery/encode'
import { panelPlanOf } from '../entrypoints/app.content/firestore/quickQuery/panelFilter'
import {
  blockOf,
  checkDraft,
  describeQuick,
  isListOp,
  quickPlaceLabel,
  quickTitle,
  resolveFilters,
} from '../entrypoints/app.content/firestore/quickQuery/support'
import { quickQueryDatabaseOf } from '../entrypoints/app.content/firestore/quickQuery/useQuickQueries'
import { parseQuery } from '../utils/consoleQuery'
import {
  FREE_QUICK_QUERY_LIMIT,
  QUICK_QUERIES_KEY,
  QuickQueryGoneError,
  addQuickQuery,
  canCreateQuickQuery,
  mergeQuickQueries,
  quickCollectionOf,
  quickQueriesElsewhere,
  quickQueriesOf,
  readQuickQueries,
  removeQuickQuery,
  toQuickQueries,
  updateQuickQuery,
  watchQuickQueries,
} from '../utils/quickQuery'
import type { QuickFilter, QuickQuery } from '../utils/quickQuery'

// **regression test.** Quick queries (2026-10-23), written as the spec of the new behavior. The goal: run frequently
// used sorts and filters with just [Filter → "Newest first"] or [Filter → "Name search" → type the name], in the Panel
// view, the query builder and the query editor alike, without the SDK. There can be several per project and database,
// and 1 per install is free (2026-11-17; before that, 3). Each place supports different things, so some quick queries
// are off in the panel filter.
//
// What this pins:
// - Storage (utils/quickQuery.ts): the key name and the shape are a contract. Unknown entries are hidden when reading
//   and left as they are when writing. Create, edit and delete throw, including for the read inside them, while a
//   failed read for the screen is an empty list. Writes run inside a lock between tabs (Web Locks) (2026-10-27 QA). The
//   free number counts all projects together, and only creating is blocked.
// - Where it works (support.ts): the measured rules of the panel's filter card (one field, no null, no sort with an
//   equality, list or array condition, 10 values, no document ID; it has no limit field, so since 2026-11-17 the panel
//   drops the limit and runs), the array operators and `$` fields of MongoDB compatibility, and the Standard list
//   limits of the query builder (2026-10-27 QA).
// - Text put into the console (encode.ts): `query` in the query builder URL is the grammar the console writes (our
//   parser reads it back, decoding `%` one more time as the console does). The editor text is made by the code
//   generator of the editor builder.
//
// Not covered here: whether the real console accepts and runs that URL or text (`NIN`, `ACA` and two sorts were seen in
// the console on 2026-10-23), and whether the length prefix agrees with the console's count for Korean values too.

const PLACE = { project: 'demo', database: '(default)', collection: 'users' }

function quick(overrides: Partial<QuickQuery> = {}): QuickQuery {
  return {
    id: 'q1',
    project: 'demo',
    database: '(default)',
    name: 'Newest first',
    filters: [],
    sorts: [{ field: 'createdAt', direction: 'desc' }],
    createdAt: 1_700_000_000_000,
    ...overrides,
  }
}

function filter(overrides: Partial<QuickFilter> = {}): QuickFilter {
  return { field: 'name', op: 'eq', type: 'string', value: 'Ann', ...overrides }
}

/** What is in storage as it is, including unknown entries. */
async function storedItems(): Promise<unknown> {
  return (await fakeBrowser.storage.local.get(QUICK_QUERIES_KEY))[QUICK_QUERIES_KEY]
}

/**
 * Fake Web Locks that run one at a time in the order of arrival (one name). Node 22 in CI has no `navigator.locks`, and
 * in happy-dom it is null.
 */
function fakeLocks() {
  const names: string[] = []
  let tail: Promise<unknown> = Promise.resolve()

  return {
    names,
    request(name: string, task: () => Promise<unknown>) {
      names.push(name)

      const run = tail.then(() => task())
      tail = run.catch(() => {})

      return run
    },
  }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('storage: utils/quickQuery.ts', () => {
  it('the key name is quickQueries (a contract)', () => {
    expect(QUICK_QUERIES_KEY).toBe('quickQueries')
    expect(FREE_QUICK_QUERY_LIMIT).toBe(1)
  })

  it('drops only entries of an unknown shape, and keeps only the first of those with the same id', () => {
    const good = quick()
    const stored = [
      good,
      { ...good, name: 'duplicate' },
      { ...quick({ id: 'q2' }), filters: [{ field: 'a', op: 'like', type: 'string', value: '' }] },
      { ...quick({ id: 'q3' }), limit: 0 },
      'nope',
      { ...quick({ id: 'q4' }), filters: [filter({ ask: 'yes' as unknown as true })] },
    ]

    const queries = toQuickQueries(stored)

    expect(queries.map((query) => query.id)).toEqual(['q1', 'q4'])
    expect(queries[0]?.name).toBe('Newest first')
    // A value that is not a boolean is not read as 'on'.
    expect(queries[1]?.filters[0]).toEqual(filter())
  })

  it('is an empty list when it is not an array, and when the read fails', async () => {
    expect(toQuickQueries({})).toEqual([])
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'))
    await expect(readQuickQueries()).resolves.toEqual([])
  })

  it('creating adds it at the end with its place, id and creation time, and trims the text', async () => {
    await addQuickQuery(PLACE, { name: ' A ', filters: [], sorts: [{ field: ' createdAt ', direction: 'desc' }] }, 1)
    await addQuickQuery(
      { project: 'other', database: 'named', collection: 'orders' },
      { name: 'B', filters: [filter({ value: ' keep spaces ', ask: true })], sorts: [], limit: 50 },
      2,
    )

    const queries = await readQuickQueries()

    expect(queries.map((query) => [query.name, query.project, query.database, query.createdAt])).toEqual([
      ['A', 'demo', '(default)', 1],
      ['B', 'other', 'named', 2],
    ])
    expect(queries[0]?.sorts).toEqual([{ field: 'createdAt', direction: 'desc' }])
    // An asked value is emptied.
    expect(queries[1]?.filters[0]).toEqual({ field: 'name', op: 'eq', type: 'string', value: '', ask: true })
    expect(queries[1]?.limit).toBe(50)
    expect(new Set(queries.map((query) => query.id)).size).toBe(2)
  })

  it('editing keeps the place, id and creation time and can remove the limit, and deleting removes only that one', async () => {
    const first = await addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [], limit: 10 }, 1)
    const second = await addQuickQuery(PLACE, { name: 'B', filters: [], sorts: [], limit: 20 }, 2)

    await updateQuickQuery(first.id, { name: 'A2', filters: [filter()], sorts: [] })

    let queries = await readQuickQueries()

    expect(queries[0]).toEqual({ ...first, name: 'A2', filters: [filter()], sorts: [], limit: undefined })
    expect('limit' in (queries[0] ?? {})).toBe(false)

    await removeQuickQuery(first.id)
    queries = await readQuickQueries()

    expect(queries).toEqual([second])
    await expect(updateQuickQuery('gone', { name: 'x', filters: [], sorts: [] })).rejects.toThrow(QuickQueryGoneError)
  })

  it('a failed write throws', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await expect(addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [] })).rejects.toThrow('quota')
  })

  it('throws without writing when the read inside a write fails: it does not start from an empty list and delete everything', async () => {
    const first = await addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [] }, 1)
    await addQuickQuery(PLACE, { name: 'B', filters: [], sorts: [] }, 2)
    const before = await storedItems()
    const get = vi.spyOn(fakeBrowser.storage.local, 'get')

    get.mockRejectedValueOnce(new Error('boom'))
    await expect(addQuickQuery(PLACE, { name: 'C', filters: [], sorts: [] })).rejects.toThrow('boom')
    get.mockRejectedValueOnce(new Error('boom'))
    await expect(removeQuickQuery(first.id)).rejects.toThrow('boom')
    get.mockRejectedValueOnce(new Error('boom'))
    await expect(updateQuickQuery(first.id, { name: 'A2', filters: [], sorts: [] })).rejects.toThrow('boom')

    expect(await storedItems()).toEqual(before)
  })

  it('leaves unknown entries and fields as they are when writing: they are hidden only when reading', async () => {
    // Another build uses the same storage (a development profile, a rolled-back release): these are operators and
    // fields of that build.
    const a = { ...quick({ id: 'a', name: 'A', limit: 5 }), color: 'red' }
    const unknown = {
      ...quick({ id: 'u' }),
      filters: [{ field: 'name', op: 'starts_with', type: 'string', value: 'x' }],
    }
    const b = { ...quick({ id: 'b', name: 'B' }), pinned: true }

    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [a, unknown, b] })

    const c = await addQuickQuery(PLACE, { name: 'C', filters: [], sorts: [] }, 3)
    await updateQuickQuery('a', { name: 'A2', filters: [filter()], sorts: [] })

    const { limit: _limit, ...aWithoutLimit } = a
    const a2 = { ...aWithoutLimit, name: 'A2', filters: [filter()], sorts: [] }

    // The edited entry keeps its unknown fields, and a limit missing from the draft is removed.
    expect(await storedItems()).toEqual([a2, unknown, b, c])

    await removeQuickQuery('b')

    expect(await storedItems()).toEqual([a2, unknown, c])
    expect((await readQuickQueries()).map((query) => query.id)).toEqual(['a', c.id])
  })

  it('throws QuickQueryGoneError when there is nothing to edit (deleted in another tab), and writes nothing', async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [quick({ id: 'kept' })] })

    await expect(updateQuickQuery('gone', { name: 'x', filters: [], sorts: [] })).rejects.toBeInstanceOf(
      QuickQueryGoneError,
    )
    expect(await storedItems()).toEqual([quick({ id: 'kept' })])
  })

  describe('the write lock between tabs: Web Locks', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('keeps both when creating in two tabs overlaps', async () => {
      const locks = fakeLocks()
      vi.stubGlobal('navigator', { locks })

      await Promise.all([
        addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [] }, 1),
        addQuickQuery(PLACE, { name: 'B', filters: [], sorts: [] }, 2),
      ])

      expect((await readQuickQueries()).map((query) => query.name)).toEqual(['A', 'B'])
      expect(locks.names).toEqual(['firexport:quickQueries', 'firexport:quickQueries'])
    })

    it('does not bring back what was deleted when a delete and a create overlap', async () => {
      vi.stubGlobal('navigator', { locks: fakeLocks() })
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [quick({ id: 'x' })] })

      await Promise.all([removeQuickQuery('x'), addQuickQuery(PLACE, { name: 'C', filters: [], sorts: [] }, 3)])

      expect((await readQuickQueries()).map((query) => query.name)).toEqual(['C'])
    })

    it('runs the next write even after a throw inside the lock', async () => {
      vi.stubGlobal('navigator', { locks: fakeLocks() })
      vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'))

      const [failed, added] = await Promise.allSettled([
        addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [] }, 1),
        addQuickQuery(PLACE, { name: 'B', filters: [], sorts: [] }, 2),
      ])

      expect(failed.status).toBe('rejected')
      expect(added.status).toBe('fulfilled')
      expect((await readQuickQueries()).map((query) => query.name)).toEqual(['B'])
    })

    it('adds the entries loaded from the cloud save inside the lock: skips an id that already exists and entries without an id, and keeps unknown fields (2026-11-03)', async () => {
      const locks = fakeLocks()
      vi.stubGlobal('navigator', { locks })
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [quick({ id: 'q1' })] })

      const added = await mergeQuickQueries([
        quick({ id: 'q1', name: 'remote copy' }),
        { ...quick({ id: 'q2' }), futureField: 1 },
        { name: 'no id' },
        quick({ id: 'q2', name: 'dup' }),
      ])

      expect(added).toBe(1)
      expect(await storedItems()).toEqual([quick({ id: 'q1' }), { ...quick({ id: 'q2' }), futureField: 1 }])
      expect(await mergeQuickQueries([quick({ id: 'q1' })])).toBe(0)
      expect(locks.names).toEqual(['firexport:quickQueries', 'firexport:quickQueries'])
    })

    it('writes without a lock when there are no Web Locks (Node 22 in CI)', async () => {
      vi.stubGlobal('navigator', {})

      const first = await addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [] }, 1)
      await updateQuickQuery(first.id, { name: 'A2', filters: [], sorts: [] })
      await addQuickQuery(PLACE, { name: 'B', filters: [], sorts: [] }, 2)
      await removeQuickQuery(first.id)

      expect((await readQuickQueries()).map((query) => query.name)).toEqual(['B'])
    })
  })

  it('listens to writes from other tabs', async () => {
    const seen: string[][] = []
    const stop = watchQuickQueries((queries) => seen.push(queries.map((query) => query.name)))

    await addQuickQuery(PLACE, { name: 'A', filters: [], sorts: [] })
    stop()
    await addQuickQuery(PLACE, { name: 'B', filters: [], sorts: [] })

    expect(seen).toEqual([['A']])
  })

  it('only those of that database', () => {
    const queries = [quick(), quick({ id: 'q2', database: 'named' }), quick({ id: 'q3', project: 'other' })]

    expect(quickQueriesOf(queries, PLACE).map((query) => query.id)).toEqual(['q1'])
    expect(quickQueriesOf(queries, null)).toEqual([])
  })

  it('those outside that database: other databases and other projects, or all when the place is not known (2026-10-27)', () => {
    const queries = [quick(), quick({ id: 'q2', database: 'named' }), quick({ id: 'q3', project: 'other' })]

    expect(quickQueriesElsewhere(queries, PLACE).map((query) => query.id)).toEqual(['q2', 'q3'])
    expect(quickQueriesElsewhere(queries, null).map((query) => query.id)).toEqual(['q1', 'q2', 'q3'])
  })

  it('1 per install is free (2026-11-17; before that, 3), and with a license always', () => {
    expect(canCreateQuickQuery(0, false)).toBe(true)
    expect(canCreateQuickQuery(1, false)).toBe(false)
    // The two or three made when 3 were free count too: they stay, but no more can be made.
    expect(canCreateQuickQuery(2, false)).toBe(false)
    expect(canCreateQuickQuery(3, false)).toBe(false)
    expect(canCreateQuickQuery(30, true)).toBe(true)
  })

  it('the place of a console URL: -default- is (default)', () => {
    expect(
      quickQueryDatabaseOf(
        new URL('https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/data/~2Fusers'),
      ),
    ).toEqual({ project: 'demo', database: '(default)' })
    expect(
      quickQueryDatabaseOf(new URL('https://console.firebase.google.com/project/demo/firestore/databases/named/data')),
    ).toEqual({ project: 'demo', database: 'named' })
    expect(quickQueryDatabaseOf(new URL('https://console.firebase.google.com/project/demo/overview'))).toBeNull()
  })
})

describe('per collection: a quick query made in A/B/C does not show in the A/B/D collection (2026-11-02)', () => {
  const HERE = { project: 'A', database: 'B', collection: 'C' }
  const IN_C = quick({ id: 'in-c', project: 'A', database: 'B', collection: 'C' })
  const IN_D = quick({ id: 'in-d', project: 'A', database: 'B', collection: 'D' })
  const OTHER_DB = quick({ id: 'other-db', project: 'A', database: 'Z', collection: 'C' })
  const OTHER_PROJECT = quick({ id: 'other-project', project: 'Z', database: 'B', collection: 'C' })
  /** An entry made before that: it has no collection. */
  const OLD = quick({ id: 'old', project: 'A', database: 'B' })
  const ALL = [IN_C, IN_D, OTHER_DB, OTHER_PROJECT, OLD]
  const ids = (queries: QuickQuery[]) => queries.map((query) => query.id)

  it('one made in C does not show in D, nor in another project or database, and an old entry shows in both', () => {
    expect(ids(quickQueriesOf(ALL, HERE))).toEqual(['in-c', 'old'])
    expect(ids(quickQueriesOf(ALL, { ...HERE, collection: 'D' }))).toEqual(['in-d', 'old'])
    expect(ids(quickQueriesOf(ALL, { ...HERE, collection: 'E' }))).toEqual(['old'])
  })

  it('only old entries when the collection is not known', () => {
    expect(ids(quickQueriesOf(ALL, { ...HERE, collection: null }))).toEqual(['old'])
  })

  it('other places are everything else that is not shown, including other collections (the free number counts those too)', () => {
    expect(ids(quickQueriesElsewhere(ALL, HERE))).toEqual(['in-d', 'other-db', 'other-project'])
    expect(ids(quickQueriesElsewhere(ALL, { ...HERE, collection: null }))).toEqual([
      'in-c',
      'in-d',
      'other-db',
      'other-project',
    ])
    expect(ids(quickQueriesElsewhere(ALL, null))).toEqual(ids(ALL))
  })

  it('tells collections apart by case, as Firestore IDs do', () => {
    expect(ids(quickQueriesOf([IN_C], { ...HERE, collection: 'c' }))).toEqual([])
  })

  it('creating stores the collection, and editing keeps it', async () => {
    fakeBrowser.reset()

    const made = await addQuickQuery(HERE, { name: 'A', filters: [], sorts: [] }, 1)

    expect(made.collection).toBe('C')
    await expect(readQuickQueries()).resolves.toEqual([made])

    await updateQuickQuery(made.id, { name: 'B', filters: [], sorts: [] })

    const [updated] = await readQuickQueries()

    expect(updated?.name).toBe('B')
    expect(updated?.collection).toBe('C')
  })

  it('an old entry gets no collection when edited, so that it does not disappear from the other collections where it was used', async () => {
    fakeBrowser.reset()
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [OLD] })

    await updateQuickQuery('old', { name: 'B', filters: [], sorts: [] })

    expect(await storedItems()).toEqual([{ ...OLD, name: 'B', filters: [], sorts: [] }])
    expect(ids(quickQueriesOf(await readQuickQueries(), { ...HERE, collection: 'D' }))).toEqual(['old'])
  })

  it('reading: without a collection it is an old entry, and with one that is not a string or is empty it is an unknown entry', () => {
    expect(toQuickQueries([IN_C])).toEqual([IN_C])
    expect(toQuickQueries([OLD])).toEqual([OLD])
    expect('collection' in (toQuickQueries([OLD])[0] as QuickQuery)).toBe(false)
    expect(toQuickQueries([{ ...OLD, collection: 7 }])).toEqual([])
    expect(toQuickQueries([{ ...OLD, collection: '' }])).toEqual([])
  })

  it('the collection ID is the last segment of the path: the scope of the query builder, the field of the editor and a collection group give the same value', () => {
    expect(quickCollectionOf('/users')).toBe('users')
    expect(quickCollectionOf('users')).toBe('users')
    expect(quickCollectionOf('/users/u1/posts')).toBe('posts')
    expect(quickCollectionOf('users/u1/posts/')).toBe('posts')
    expect(quickCollectionOf('  posts  ')).toBe('posts')
    expect(quickCollectionOf('')).toBeNull()
    expect(quickCollectionOf(' / ')).toBeNull()
  })

  it('the text for where it lives: down to the collection, and for an old entry the first two', () => {
    expect(quickPlaceLabel(IN_D)).toBe('A · B · D')
    expect(quickPlaceLabel(OLD)).toBe('A · B')
  })
})

describe('the checks of the form: checkDraft', () => {
  it('needs a name and at least one of a condition, a sort and a limit', () => {
    expect(checkDraft({ name: 'A', filters: [], sorts: [] })).toMatchObject({ ok: false, empty: true })
    expect(checkDraft({ name: '', filters: [], sorts: [], limit: 5 })).toMatchObject({ ok: false, name: true })
    expect(checkDraft({ name: 'A', filters: [], sorts: [], limit: 5 }).ok).toBe(true)
  })

  it('marks the row when the field is empty or the value does not read as its type', () => {
    const check = checkDraft({
      name: 'A',
      filters: [
        filter({ field: ' ' }),
        filter({ type: 'number', value: 'abc' }),
        filter({ type: 'number', value: 'abc', ask: true }),
        filter({ type: 'boolean', value: 'true' }),
        filter({ op: 'in', value: '' }),
      ],
      sorts: [{ field: '', direction: 'asc' }],
    })

    // An asked value is not checked on saving.
    expect(check.filters).toEqual(['field', 'value', null, null, 'value'])
    expect(check.sorts).toEqual([true])
    expect(check.ok).toBe(false)
  })
})

describe('where it works: blockOf', () => {
  it('everything works in the query builder and the Native editor', () => {
    const many = quick({
      filters: [filter(), filter({ field: 'age', op: 'gt', type: 'number', value: '3' })],
      limit: 5,
    })

    expect(blockOf(many, 'builder')).toBeNull()
    expect(blockOf(many, 'editor_native')).toBeNull()
  })

  it('MongoDB compatibility has no array operators', () => {
    expect(blockOf(quick({ filters: [filter({ op: 'array_contains' })] }), 'editor_mongo')).toBe('mongo_array')
    expect(blockOf(quick({ filters: [filter({ op: 'array_contains_any' })] }), 'editor_mongo')).toBe('mongo_array')
    expect(blockOf(quick({ filters: [filter({ op: 'in', value: 'a, b' })] }), 'editor_mongo')).toBeNull()
  })

  it('dims a field that starts with $ in MongoDB compatibility up front: before, it was blocked only when run (2026-10-27 QA)', () => {
    const dollarFilter = quick({ sorts: [], filters: [filter({ field: '$where' })] })
    const dollarSort = quick({ sorts: [{ field: '$type', direction: 'asc' }] })
    // The form's draft is not trimmed yet: leading spaces are stripped before the check.
    const draft = { name: 'x', filters: [filter({ field: ' $x', value: '', ask: true as const })], sorts: [] }

    for (const query of [dollarFilter, dollarSort, draft]) {
      expect(blockOf(query, 'editor_mongo')).toBe('mongo_dollar')
      expect(blockOf(query, 'editor_native')).toBeNull()
    }
  })

  it('query builder: the list limits of Standard (10 for not-in, 30 disjunctions for in and array-contains-any), which do not apply to the editor', () => {
    const values = (count: number) => Array.from({ length: count }, (_, i) => `v${i}`).join(', ')
    const inOf = (count: number) => quick({ sorts: [], filters: [filter({ op: 'in', value: values(count) })] })

    expect(blockOf(inOf(31), 'builder')).toBe('builder_values')
    expect(blockOf(inOf(30), 'builder')).toBeNull()
    expect(blockOf(quick({ filters: [filter({ op: 'not_in', value: values(11) })] }), 'builder')).toBe('builder_values')
    expect(blockOf(quick({ filters: [filter({ op: 'not_in', value: values(10) })] }), 'builder')).toBeNull()
    // Disjunctions multiply: 6 × 6 = 36. array-contains-any counts together with them.
    const twoLists = quick({
      filters: [filter({ op: 'in', value: values(6) }), filter({ field: 'tags', op: 'in', value: values(6) })],
    })
    const withAny = (count: number) =>
      quick({
        filters: [
          filter({ op: 'in', value: values(6) }),
          filter({ field: 'tags', op: 'array_contains_any', value: values(count) }),
        ],
      })

    expect(blockOf(twoLists, 'builder')).toBe('builder_values')
    expect(blockOf(withAny(6), 'builder')).toBe('builder_values')
    expect(blockOf(withAny(5), 'builder')).toBeNull()
    // An asked value is not known yet: it is checked at run time (run.ts).
    expect(blockOf(quick({ filters: [filter({ op: 'in', value: '', ask: true })] }), 'builder')).toBeNull()

    for (const query of [inOf(31), twoLists]) {
      expect(blockOf(query, 'editor_native')).toBeNull()
      expect(blockOf(query, 'editor_mongo')).toBeNull()
    }
  })

  it('query builder: blocks only the five operator pairs that the console rejects (measured 2026-10-27), counting asked conditions, and not in the editor', () => {
    const of = (...ops: QuickFilter['op'][]) =>
      quick({ sorts: [], filters: ops.map((op, i) => filter({ field: `f${i}`, op, value: 'a' })) })

    // Those the console did not run, with 'Invalid query. …'.
    for (const ops of [
      ['not_in', 'not_in'],
      ['ne', 'ne'],
      ['not_in', 'in'],
      ['not_in', 'array_contains_any'],
      ['not_in', 'ne'],
    ] as QuickFilter['op'][][]) {
      expect(blockOf(of(...ops), 'builder'), ops.join('+')).toBe('builder_combo')
      expect(blockOf(of(...ops), 'editor_native'), ops.join('+')).toBeNull()
    }

    // Ruled out by the documentation but run by the console: not blocked.
    for (const ops of [
      ['array_contains', 'array_contains'],
      ['array_contains', 'array_contains_any'],
      ['array_contains_any', 'array_contains_any'],
      ['in', 'array_contains_any'],
      ['in', 'in'],
      ['not_in', 'array_contains'],
      ['ne', 'in'],
      ['ne', 'array_contains_any'],
      ['ne', 'array_contains'],
      ['not_in', 'eq'],
      ['not_in', 'gt'],
    ] as QuickFilter['op'][][]) {
      expect(blockOf(of(...ops), 'builder'), ops.join('+')).toBeNull()
    }

    // The operator is known even for a condition that asks for its value.
    const asked = quick({
      sorts: [],
      filters: [
        filter({ op: 'not_in', value: '', ask: true }),
        filter({ field: 'tags', op: 'in', value: '', ask: true }),
      ],
    })

    expect(blockOf(asked, 'builder')).toBe('builder_combo')
  })

  it('panel: for a document ID (__name__) condition the card does not enable Apply (measured 2026-10-06), but it works in the query builder and editor', () => {
    const byId = quick({ sorts: [], filters: [filter({ field: '__name__', value: 'abc' })] })

    expect(blockOf(byId, 'panel')).toBe('panel_document_id')
    expect(blockOf(quick({ sorts: [], filters: [filter({ field: ' __name__ ', value: 'abc' })] }), 'panel')).toBe(
      'panel_document_id',
    )
    expect(blockOf(byId, 'builder')).toBeNull()
    expect(blockOf(byId, 'editor_native')).toBeNull()
  })

  it('panel: one sort (newest first) and one condition (name search) work', () => {
    expect(blockOf(quick(), 'panel')).toBeNull()
    expect(blockOf(quick({ sorts: [], filters: [filter({ value: '', ask: true })] }), 'panel')).toBeNull()
    // A range condition can be sorted by its field (measured: ascending order is added and can be changed to
    // descending).
    expect(
      blockOf(quick({ filters: [filter({ field: 'createdAt', op: 'gte', type: 'number', value: '1' })] }), 'panel'),
    ).toBeNull()
  })

  it('panel: runs without the limit (2026-11-17: the card has no limit field and the list is loaded in pages), but a limit alone still cannot run', () => {
    expect(blockOf(quick({ limit: 20 }), 'panel')).toBeNull()
    expect(blockOf(quick({ sorts: [], filters: [filter()], limit: 5 }), 'panel')).toBeNull()
    expect(blockOf(quick({ sorts: [], limit: 10 }), 'panel')).toBe('panel_no_field')
    // A limit does not hide another reason: what the card cannot do still gives that reason.
    expect(blockOf(quick({ sorts: [], filters: [filter({ type: 'null' })], limit: 5 }), 'panel')).toBe('panel_null')
  })

  it('panel: what the measured card cannot do', () => {
    expect(blockOf(quick({ sorts: [], limit: 10 }), 'panel')).toBe('panel_no_field')
    expect(blockOf(quick({ filters: [filter()] }), 'panel')).toBe('panel_many')
    expect(blockOf(quick({ sorts: [], filters: [filter(), filter({ value: 'Bo' })] }), 'panel')).toBe('panel_many')
    expect(
      blockOf(
        quick({
          sorts: [
            { field: 'createdAt', direction: 'desc' },
            { field: 'createdAt', direction: 'asc' },
          ],
        }),
        'panel',
      ),
    ).toBe('panel_many')
    expect(blockOf(quick({ sorts: [], filters: [filter({ type: 'null' })] }), 'panel')).toBe('panel_null')
    expect(blockOf(quick({ sorts: [{ field: 'name', direction: 'asc' }], filters: [filter()] }), 'panel')).toBe(
      'panel_sort',
    )
    expect(
      blockOf(
        quick({
          sorts: [],
          filters: [filter({ op: 'in', value: Array.from({ length: 11 }, (_, i) => `v${i}`).join(', ') })],
        }),
        'panel',
      ),
    ).toBe('panel_values')
  })
})

describe('the values to run with: resolveFilters', () => {
  it('fills in the asked values in order', () => {
    const query = quick({
      filters: [
        filter({ ask: true, value: '' }),
        filter({ field: 'age', op: 'gte', type: 'number', value: '20' }),
        filter({ field: 'tags', op: 'in', value: '', ask: true }),
      ],
    })

    expect(resolveFilters(query, ['Ann', 'a, "b, c"'])).toEqual({
      ok: true,
      filters: [
        { field: 'name', op: 'eq', values: [{ type: 'string', value: 'Ann' }] },
        { field: 'age', op: 'gte', values: [{ type: 'number', raw: '20' }] },
        {
          field: 'tags',
          op: 'in',
          values: [
            { type: 'string', value: 'a' },
            { type: 'string', value: 'b, c' },
          ],
        },
      ],
    })
  })

  it('gives the index of an asked field that cannot be read', () => {
    const query = quick({
      filters: [filter({ ask: true, value: '' }), filter({ field: 'age', type: 'number', ask: true, value: '' })],
    })

    expect(resolveFilters(query, ['Ann', 'x'])).toEqual({ ok: false, askedIndex: 1 })
  })
})

describe('the short text: describeQuick', () => {
  it('? for an asked value, brackets for a list, and the sort and limit', () => {
    expect(
      describeQuick(
        quick({
          filters: [filter({ ask: true, value: '' }), filter({ field: 'tags', op: 'in', value: 'a, b' })],
          limit: 50,
        }),
      ),
    ).toEqual(['name == ?', 'tags in ["a", "b"]', 'order by createdAt desc', 'limit 50'])
  })
})

describe('the title of a pill or row: quickTitle', () => {
  it('the name, the short text and the reason it cannot work, one per line (2026-10-27 QA)', () => {
    expect(quickTitle('Top 10', ['order by createdAt desc', 'limit 10'], 'The panel filter has no limit.')).toBe(
      'Top 10\norder by createdAt desc\nlimit 10\nThe panel filter has no limit.',
    )
    expect(quickTitle('Newest first', ['order by createdAt desc'], null)).toBe('Newest first\norder by createdAt desc')
  })
})

describe('the query builder URL: builderQueryString and builderUrlWith', () => {
  const resolved = (query: QuickQuery, asked: string[] = []) => {
    const result = resolveFilters(query, asked)

    if (!result.ok) {
      throw new Error('bad test query')
    }

    return result.filters
  }

  it('newest first: in the grammar of the console, and our parser reads it back', () => {
    const text = builderQueryString([], [{ field: 'createdAt', direction: 'desc' }], '100', isListOp)

    expect(text).toBe('2|LIM|3/100|ORD|9/createdAt|DESC')
    expect(parseQuery(text ?? '')).toEqual([
      { kind: 'limit', value: '100' },
      { kind: 'orderBy', field: 'createdAt', direction: 'DESC' },
    ])
  })

  it('a value of each type, ARR for a list, and the length protects | and / inside a value', () => {
    const query = quick({
      sorts: [{ field: 'n', direction: 'asc' }],
      filters: [
        filter({ field: 's', value: 'a|b/c' }),
        filter({ field: 'n', op: 'gte', type: 'number', value: '007' }),
        filter({ field: 'b', type: 'boolean', value: 'false' }),
        filter({ field: 'z', type: 'null', value: '' }),
        filter({ field: 'tags', op: 'not_in', value: 'x, y' }),
        filter({ field: 'tags', op: 'array_contains_any', value: 'x' }),
      ],
    })
    const text = builderQueryString(resolved(query), query.sorts, null, isListOp)

    expect(text).toBe(
      '7|WH|1|1/s|EQ|STR|5/a|b/c|WH|1|1/n|GTE|NUM|1/7|WH|1|1/b|EQ|BL|5/false|WH|1|1/z|EQ|NULL|0/' +
        '|WH|1|4/tags|NIN|ARR|2|STR|1/x|STR|1/y|WH|1|4/tags|ACA|ARR|1|STR|1/x|ORD|1/n|ASC',
    )
    expect(parseQuery(text ?? '')).toHaveLength(7)
  })

  it('keeps the scope and changes only query: a space is %20, and null without a scope', () => {
    const here = new URL(
      'https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers&query=1%7CLIM%7C2%2F25',
    )
    const url = builderUrlWith(here, '1|WH|1|4/name|EQ|STR|7/Ann Lee')

    expect(url?.pathname).toBe(here.pathname)
    expect(url?.searchParams.get('scopeName')).toBe('/users')
    expect(url?.searchParams.get('query')).toBe('1|WH|1|4/name|EQ|STR|7/Ann Lee')
    expect(url?.search).toContain('Ann%20Lee')
    expect(url?.search).not.toContain('+')
    expect(
      builderUrlWith(
        new URL('https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=query-view'),
        '1|LIM|3/100',
      ),
    ).toBeNull()
  })

  it('a document ID condition stays STR: the queries of the console itself had this shape too', () => {
    // The console writes `__name__|EQ|STR|…` too, and the result of that query was 1 row (2026-10-27 QA).
    const query = quick({ sorts: [], filters: [filter({ field: '__name__', value: 'abc' })] })

    expect(builderQueryString(resolved(query), [], null, isListOp)).toBe('1|WH|1|8/__name__|EQ|STR|3/abc')
  })

  it('escapes % once more: the console decodes query one more time and counts the lengths in that text (measured 2026-10-27)', () => {
    const here = new URL(
      'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers&query=1%7CLIM%7C2%2F25',
    )
    const cases = [
      quick({ sorts: [{ field: 'n', direction: 'asc' }], filters: [filter({ value: '100%' })] }),
      quick({ sorts: [], filters: [filter({ field: 'a%b', value: 'd%25e' })] }),
      quick({ sorts: [], filters: [filter({ field: 'tags', op: 'in', value: '50% off, x' })] }),
    ]

    for (const query of cases) {
      const text = builderQueryString(resolved(query), query.sorts, '100', isListOp) ?? ''
      const url = builderUrlWith(here, text)

      // What the console does: it decodes `query` of the URL one more time and reads that.
      expect(parseQuery(decodeURIComponent(url?.searchParams.get('query') ?? ''))).toEqual(parseQuery(text))
    }

    // Without % the text is the same as before.
    const plain = '2|LIM|3/100|WH|1|4/name|EQ|STR|7/Ann Lee'

    expect(builderUrlWith(here, plain)?.href).toBe(
      'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers&query=2%7CLIM%7C3%2F100%7CWH%7C1%7C4%2Fname%7CEQ%7CSTR%7C7%2FAnn%20Lee',
    )
  })
})

describe('the editor text: editorQueryOf', () => {
  it('Native: Where · Sort · Limit (100 when there is none)', () => {
    const query = quick({ filters: [filter({ ask: true, value: '' })] })
    const complete = completeQuery(editorQueryOf(query, 'users', ['Ann']), 'native')

    if (complete === null) {
      throw new Error('it did not become text')
    }

    expect(queryCode(complete, 'native')).toBe(
      'db.pipeline()\n  .collection("users")\n  .where(field("name").equal("Ann"))\n  .sort(field("createdAt").descending())\n  .limit(100)',
    )
  })

  it('Mongo — find', () => {
    const complete = completeQuery(editorQueryOf(quick({ limit: 5 }), 'users', []), 'mongo')

    if (complete === null) {
      throw new Error('it did not become text')
    }

    expect(queryCode(complete, 'mongo')).toContain('db.users.find(')
    expect(queryCode(complete, 'mongo')).toContain('.limit(5)')
  })

  it('a list operator with null, which the form saved as a single null value (2026-10-27 QA), is [null] in all three places', () => {
    const query = quick({ sorts: [], filters: [filter({ field: 'deletedAt', op: 'in', type: 'null', value: 'null' })] })
    const resolved = resolveFilters(query, [])

    expect(resolved).toEqual({ ok: true, filters: [{ field: 'deletedAt', op: 'in', values: [{ type: 'null' }] }] })
    expect(builderQueryString(resolved.ok ? resolved.filters : [], [], null, isListOp)).toBe(
      '1|WH|1|9/deletedAt|IN|ARR|1|NULL|0/',
    )

    const native = completeQuery(editorQueryOf(query, 'users', []), 'native')
    const mongo = completeQuery(editorQueryOf(query, 'users', []), 'mongo')

    if (native === null || mongo === null) {
      throw new Error('it did not become text')
    }

    expect(queryCode(native, 'native')).toContain('.where(field("deletedAt").equalAny([null]))')
    expect(queryCode(mongo, 'mongo')).toContain('{ "deletedAt": { "$in": [null] } }')
  })
})

describe('what to put into the panel card: panelPlanOf', () => {
  it('a sort alone gives its field and direction', () => {
    expect(panelPlanOf(quick(), [])).toEqual({ field: 'createdAt', filter: null, sort: 'desc' })
  })

  it('writes ascending for a range condition without a sort, and an equality has no sort', () => {
    const range = { field: 'age', op: 'gt' as const, values: [{ type: 'number' as const, raw: '3' }] }
    const equal = { field: 'name', op: 'eq' as const, values: [{ type: 'string' as const, value: 'Ann' }] }

    expect(panelPlanOf(quick({ sorts: [] }), [range])).toEqual({ field: 'age', filter: range, sort: 'asc' })
    expect(panelPlanOf(quick({ sorts: [] }), [equal])).toEqual({ field: 'name', filter: equal, sort: null })
    expect(panelPlanOf(quick({ sorts: [] }), [])).toBeNull()
  })
})
