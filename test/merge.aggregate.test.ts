import { describe, expect, it } from 'vitest'
import { createRowMerger } from '../entrypoints/app.content/firestore/merge'
import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import { cachedDocument } from './helpers/cache'

// **This is a regression test** (2026-10-22). The console draws the result of a COUNT aggregation as a table without a
// `Document ID` column. The earlier merge looked that row up in the cache under the key `.../undefined` and counted it
// as a miss, and the verdict became cache_miss (`no_id`). If the query is a COUNT (`aggregate`), the row is not matched
// and is counted only in `aggregateCount`. A row without the column when the query is not an aggregation is a miss as
// before (known bug).

const PREFIX = 'projects/demo/databases/(default)'
const key = (path: string) => `${PREFIX}/documents/${path}`

function merger(cache: { [name: string]: CachedDocument }, aggregate: boolean) {
  return createRowMerger({
    cache,
    databasePrefix: PREFIX,
    scopeType: 'collection',
    collectionPath: '/users',
    aggregate,
  })
}

describe('aggregate of createRowMerger', () => {
  it('a row without a Document ID is not a miss: it is returned as received and counted in aggregateCount', () => {
    const rows = merger({}, true)
    const row = { Count: 5 }

    expect(rows.merge([row])).toEqual([row])
    expect(rows.count).toBe(1)
    expect(rows.aggregateCount).toBe(1)
    expect(rows.noCacheIds).toEqual([])
    expect(rows.misses).toEqual([])
    expect(rows.partialIds).toEqual([])
  })

  it('a row with a Document ID is matched as before: the cached value on a hit, a miss otherwise', () => {
    const rows = merger({ [key('users/u1')]: cachedDocument({ name: 'cached' }) }, true)

    expect(
      rows.merge([
        { 'Document ID': 'u1', name: 'dom' },
        { 'Document ID': 'u2', name: 'dom' },
      ]),
    ).toEqual([
      { 'Document ID': 'u1', name: 'cached' },
      { 'Document ID': 'u2', name: 'dom' },
    ])
    expect(rows.aggregateCount).toBe(0)
    expect(rows.noCacheIds).toEqual(['/users/u2'])
  })

  it('without aggregate, a row without a Document ID is a miss as before (known bug: `/users/undefined`)', () => {
    const rows = merger({}, false)

    rows.merge([{ Count: 5 }])

    expect(rows.aggregateCount).toBe(0)
    expect(rows.noCacheIds).toEqual(['/users/undefined'])
    expect(rows.misses).toEqual([{ index: 0, row: { Count: 5 } }])
  })

  it('row numbers count aggregation rows too, so the miss index of later rows does not shift', () => {
    const rows = merger({}, true)

    rows.merge([{ Count: 5 }, { 'Document ID': 'u9', name: 'dom' }])

    expect(rows.count).toBe(2)
    expect(rows.misses).toEqual([{ index: 1, row: { 'Document ID': 'u9', name: 'dom' } }])
  })

  it('in type-preserving JSON (mergeTyped) an aggregation row is left out because it is not a document, and is not counted as a miss', () => {
    const rows = merger({}, true)

    expect(rows.mergeTyped([{ Count: 5 }])).toEqual([])
    expect(rows.aggregateCount).toBe(1)
    expect(rows.noCacheIds).toEqual([])
  })
})
