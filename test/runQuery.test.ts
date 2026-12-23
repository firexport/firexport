import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { isOlderWireTime } from '../entrypoints/app.content/firestore/runQuery'
import { plainCache } from './helpers/cache'

// The side that puts the query builder's `:runQuery` response into the document cache (firestore/runQuery.ts). **This
// is a regression test.**
//
// Measured 2026-10-20: the query builder receives the same query with limit 50 on `Listen/channel` and with its own
// limit through `:runQuery`. While the cache watched only Listen, every row from the 51st on was `not_cached`. The
// fixture is a capture of both paths in the same load, taken that day on `bigcoll` (66 documents)
// (test/fixtures/run-query/bigcoll.json).

const FIXTURE = JSON.parse(readFileSync(resolve(process.cwd(), 'test/fixtures/run-query/bigcoll.json'), 'utf8'))
const LISTEN_CHUNKS: string[] = FIXTURE.listenChunks
const RUN_QUERY_TEXT: string = FIXTURE.runQuery[0].text

const ROOT = 'projects/firexport-test/databases/(default)/documents'

function name(id: string) {
  return `${ROOT}/bigcoll/${id}`
}

// saveData and store hold module state, so every case gets fresh modules (the same reason as in
// saveData.realCapture.test.ts).
async function load() {
  vi.resetModules()

  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
  const { saveFirestoreRunQuery } = await import('../entrypoints/app.content/firestore/runQuery')
  const store = await import('../entrypoints/app.content/firestore/store')

  const listen = (chunks: string[]) => {
    for (const chunk of chunks) {
      saveFirestoreData({ firestoreStreamId: 'stream-1', firestoreChunkedText: chunk }, null as any)
    }
  }
  const runQuery = (text: unknown) => saveFirestoreRunQuery({ firestoreRunQueryText: text }, null as any)

  return { listen, runQuery, store, saveFirestoreRunQuery }
}

/**
 * One runQuery response: each element is `{ document, readTime }`, and the document has the same REST Document shape as
 * in Listen.
 */
function response(documents: Array<{ id: string; n: number; updateTime?: string }>) {
  return JSON.stringify(
    documents.map(({ id, n, updateTime }) => ({
      document: {
        name: name(id),
        fields: { n: { integerValue: String(n) } },
        createTime: '2026-10-20T00:00:00.000000Z',
        updateTime: updateTime ?? '2026-10-20T00:00:00.000000Z',
      },
      readTime: '2026-10-20T01:00:00.000000Z',
    })),
  )
}

describe('real capture: Listen and runQuery of the same load', () => {
  it('Listen alone gives the first 50 documents, as in the cache before the fix', async () => {
    const { listen, store } = await load()

    listen(LISTEN_CHUNKS)

    expect(FIXTURE.listenAddTargetLimit).toBe(50)
    expect(FIXTURE.paginator).toBe('1~50/66')
    expect(Object.keys(store.documentById)).toHaveLength(50)
    expect(store.documentById[name('n051')]).toBeUndefined()
  })

  it('adding runQuery gives all 66: the 51st on arrive only this way', async () => {
    const { listen, runQuery, store } = await load()

    listen(LISTEN_CHUNKS)
    runQuery(RUN_QUERY_TEXT)

    const cache = plainCache(store.documentById)

    expect(Object.keys(cache)).toHaveLength(66)
    // Some documents differ from the seed (n001 had no `n` and had `abc` that day); these are the values as captured.
    expect(cache[name('n001')]).toEqual({ label: 'row 1', abc: 'abc' })
    expect(cache[name('n051')]).toEqual({ n: 51, label: 'row 51' })
    expect(cache[name('n066')]).toEqual({ n: 66, label: 'row 66' })
  })

  it('runQuery alone gives 66 too, including the document of the last element, which has explainMetrics', async () => {
    const { runQuery, store } = await load()

    runQuery(RUN_QUERY_TEXT)

    expect(Object.keys(store.documentById)).toHaveLength(66)
    expect(store.documentById[name('n066')]?.createTime).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('the first 50 are the same documents on both paths: the cache is the same in either order', async () => {
    const a = await load()
    a.listen(LISTEN_CHUNKS)
    a.runQuery(RUN_QUERY_TEXT)
    const listenFirst = plainCache(a.store.documentById)

    const b = await load()
    b.runQuery(RUN_QUERY_TEXT)
    b.listen(LISTEN_CHUNKS)

    expect(plainCache(b.store.documentById)).toEqual(listenFirst)
  })
})

describe('does not overwrite a newer version', () => {
  it('leaves a cached document alone when its updateTime is later', async () => {
    const { runQuery, store } = await load()

    runQuery(response([{ id: 'a', n: 2, updateTime: '2026-10-20T00:00:05.000000Z' }]))
    runQuery(
      response([
        { id: 'a', n: 1, updateTime: '2026-10-20T00:00:01.000000Z' },
        { id: 'b', n: 1 },
      ]),
    )

    expect(plainCache(store.documentById)).toEqual({ [name('a')]: { n: 2 }, [name('b')]: { n: 1 } })
  })

  it('overwrites with the same version or a newer one', async () => {
    const { runQuery, store } = await load()

    runQuery(response([{ id: 'a', n: 1, updateTime: '2026-10-20T00:00:01.000000Z' }]))
    runQuery(response([{ id: 'a', n: 2, updateTime: '2026-10-20T00:00:01.000000Z' }]))
    expect(plainCache(store.documentById)[name('a')]).toEqual({ n: 2 })

    runQuery(response([{ id: 'a', n: 3, updateTime: '2026-10-20T00:00:02Z' }]))
    expect(plainCache(store.documentById)[name('a')]).toEqual({ n: 3 })
  })

  it('the incoming document wins when a time cannot be read, as with Listen', async () => {
    const { runQuery, store } = await load()

    runQuery(response([{ id: 'a', n: 2, updateTime: '2026-10-20T00:00:05.000000Z' }]))
    runQuery(response([{ id: 'a', n: 1, updateTime: 'yesterday' }]))

    expect(plainCache(store.documentById)[name('a')]).toEqual({ n: 1 })
  })
})

describe('what is not accepted', () => {
  it.each<[string, unknown]>([
    ['a value that is not text', 42],
    ['empty text', ''],
    ['unreadable JSON', '[{"document":'],
    ['JSON that is not an array', '{"document":{}}'],
    ['only elements without a document (a query with no results)', '[{"readTime":"2026-10-20T00:00:00Z"}]'],
    ['null and text elements', '[null,"x",1]'],
  ])('does not touch the cache: %s', async (_label, text) => {
    const { runQuery, store } = await load()

    expect(() => runQuery(text)).not.toThrow()
    expect(store.documentById).toEqual({})
  })

  it('does not throw on a null message: the known bug of saveData was not inherited', async () => {
    const { saveFirestoreRunQuery } = await load()

    expect(() => saveFirestoreRunQuery(null as any, null as any)).not.toThrow()
  })

  it('leaves out a document whose name is not a document name and stores the rest, by the same decision as Listen (cachedDocumentsOf)', async () => {
    const { runQuery, store } = await load()

    runQuery(
      JSON.stringify([
        { document: { name: 'projects/p/databases/(default)', fields: {} } },
        { document: { name: name('ok'), fields: { n: { integerValue: '1' } } } },
        { document: { name: name('bad'), fields: { n: { unknownValue: 1 } } } },
      ]),
    )

    expect(Object.keys(store.documentById)).toEqual([name('ok')])
  })
})

describe('isOlderWireTime', () => {
  it.each<[string | null, string | null, boolean]>([
    ['2026-10-20T00:00:01Z', '2026-10-20T00:00:02Z', true],
    ['2026-10-20T00:00:02Z', '2026-10-20T00:00:01Z', false],
    ['2026-10-20T00:00:01Z', '2026-10-20T00:00:01Z', false],
    // The same instant even with a different number of fraction digits. Comparing text would rely on the coincidence
    // that '.5Z' is "greater" than '.123456Z'.
    ['2026-10-20T00:00:01Z', '2026-10-20T00:00:01.000000Z', false],
    ['2026-10-20T00:00:01.5Z', '2026-10-20T00:00:01.123456Z', false],
    ['2026-10-20T00:00:01.123456Z', '2026-10-20T00:00:01.5Z', true],
    ['2026-10-20T00:00:01.123456789Z', '2026-10-20T00:00:01.12345679Z', true],
    ['2026-10-19T23:59:59.999999Z', '2026-10-20T00:00:00Z', true],
    [null, '2026-10-20T00:00:00Z', false],
    ['2026-10-20T00:00:00Z', null, false],
    ['2026-10-20 00:00:00Z', '2026-10-21T00:00:00Z', false],
    ['2026-10-20T00:00:00+09:00', '2026-10-21T00:00:00Z', false],
  ])('%s is earlier than %s → %s', (a, b, expected) => {
    expect(isOlderWireTime(a, b)).toBe(expected)
  })
})
