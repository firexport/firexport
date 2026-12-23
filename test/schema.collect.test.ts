import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  noteScriptResponse,
  notePipelineRunSchema,
  saveSchemaCollections,
  SCRIPT_BODY_LIMIT,
} from '../entrypoints/app.content/firestore/schema/collect'
import { isSchemaIgnored, loadSchema, resetSchemaStoreForTest } from '../entrypoints/app.content/firestore/schema/store'
import type { PipelineRun } from '../entrypoints/app.content/firestore/pipeline'

// **This is a regression test.** Script stage 4 (2026-12-16): the moments when the structure is collected
// (firestore/schema/collect.ts).
// What it protects:
//  - Bridge messages (`firestoreCollectionIds*`, `firestoreKindIds*`) are checked strictly for shape; anything else is
//    skipped silently (there is no origin check).
//  - Enterprise editor runs: only runs that keep the shape of their source; for a run rebuilt from display cells only
//    the top level, without the values that were not sent; nothing is collected for MongoDB compatibility.
//  - Script responses: runQuery, batchGet, document GET, collection GET, listCollectionIds, executePipeline. With a
//    mask they are some of the fields. Only for a 2xx within the size limit. Paths percent-encoded by the SDK are read
//    too.
//
// What this does not prove: whether the console and the SDK really send these shapes. The interceptor test
// (test/interceptor.readMeter.test.ts) and the dev browser check that.

const DB = 'projects/demo/databases/(default)'
const BASE = 'https://firestore.googleapis.com/v1/projects/demo/databases/(default)/documents'
const ENCODED = 'https://firestore.googleapis.com/v1/projects/demo/databases/%28default%29/documents'

const doc = (path: string, fields: object) => ({ name: `${DB}/documents/${path}`, fields })
const ok = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) })
const post = (url: string, body?: unknown) => ({
  url,
  method: 'POST',
  headers: {},
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const get = (url: string) => ({ url, method: 'GET', headers: {} })

beforeEach(() => {
  resetSchemaStoreForTest()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

async function shapes(): Promise<string[]> {
  return Object.keys((await loadSchema(DB)).c).sort()
}

describe('saveSchemaCollections: bridge messages', () => {
  it('collection IDs at the top level and under a document, and kind IDs', async () => {
    saveSchemaCollections(
      {
        firestoreCollectionIds: ['users', 'logs'],
        firestoreCollectionIdsDatabase: DB,
        firestoreCollectionIdsParent: '',
        firestoreCollectionIdsComplete: true,
      },
      {} as never,
    )
    saveSchemaCollections(
      {
        firestoreCollectionIds: ['orders'],
        firestoreCollectionIdsDatabase: DB,
        firestoreCollectionIdsParent: 'users',
        firestoreCollectionIdsComplete: false,
      },
      {} as never,
    )
    saveSchemaCollections({ firestoreKindIds: ['events', 'users'], firestoreKindIdsDatabase: DB }, {} as never)

    const schema = await loadSchema(DB)

    expect(Object.keys(schema.c).sort()).toEqual(['logs', 'users', 'users/{id}/orders'])
    expect(schema.t).toBeDefined()
    expect(schema.g).toEqual({ events: expect.any(Number) })
  })

  it.each([
    [
      'it is not a database',
      { firestoreCollectionIds: ['a'], firestoreCollectionIdsDatabase: 'x', firestoreCollectionIdsParent: '' },
    ],
    [
      'the parent is not a path shape (it has the document ID as it is)',
      {
        firestoreCollectionIds: ['a'],
        firestoreCollectionIdsDatabase: DB,
        firestoreCollectionIdsParent: 'users/u1/orders',
      },
    ],
    ['there is no parent', { firestoreCollectionIds: ['a'], firestoreCollectionIdsDatabase: DB }],
    [
      'the IDs are not an array',
      { firestoreCollectionIds: 'a', firestoreCollectionIdsDatabase: DB, firestoreCollectionIdsParent: '' },
    ],
    ['null', null],
  ])('skips it when %s', async (_label, data) => {
    expect(() => saveSchemaCollections(data, {} as never)).not.toThrow()
    expect(await shapes()).toEqual([])
  })
})

describe('notePipelineRunSchema: Enterprise editor runs', () => {
  const run = (over: Partial<PipelineRun>): PipelineRun =>
    ({
      database: DB,
      ok: true,
      isMongo: false,
      stages: ['collection', 'where', 'limit'],
      results: [],
      chunkSizes: [],
      explainText: null,
      ...over,
    }) as PipelineRun

  it('document results of a run that keeps the shape of its source', async () => {
    notePipelineRunSchema(
      run({
        results: [
          doc('users/u1', { age: { integerValue: '3' } }),
          { name: null, fields: { n: { integerValue: '1' } } },
        ] as never,
      }),
    )

    expect((await loadSchema(DB)).c.users?.f).toEqual({ age: ['i', expect.any(Number)] })
  })

  it('collects nothing for a stage that changes the shape (select), a failed run or an unknown kind of database', async () => {
    const results = [doc('users/u1', { age: { integerValue: '3' } })] as never

    notePipelineRunSchema(run({ stages: ['collection', 'select'], results }))
    notePipelineRunSchema(run({ ok: false, results }))
    notePipelineRunSchema(run({ isMongo: null, results }))

    expect(await shapes()).toEqual([])
  })

  it('a run rebuilt from display cells: only the top level, without the values that were not sent', async () => {
    notePipelineRunSchema(
      run({
        isFromCells: true,
        results: [
          doc('users/u1', {
            address: { mapValue: { fields: { city: { stringValue: 'x' } } } },
            cut: { mapValue: { fields: { __unknown__: { booleanValue: true } } } },
          }),
        ] as never,
      } as Partial<PipelineRun>),
    )

    expect(Object.keys((await loadSchema(DB)).c.users?.f ?? {})).toEqual(['address'])
  })

  it('does not collect the database when it is MongoDB compatibility', async () => {
    notePipelineRunSchema(run({ isMongo: true }))

    expect(isSchemaIgnored(DB)).toBe(true)
  })
})

describe('noteScriptResponse: requests and responses of a script', () => {
  it('documents of runQuery: some of the fields when there is a select', async () => {
    noteScriptResponse(
      post(`${BASE}/users/u1:runQuery`, { structuredQuery: { from: [{ collectionId: 'orders' }] } }),
      ok([{ document: doc('users/u1/orders/o1', { total: { doubleValue: 1 } }) }, { readTime: 'x' }]),
    )
    noteScriptResponse(
      post(`${BASE}:runQuery`, { structuredQuery: { select: { fields: [] }, from: [{ collectionId: 'logs' }] } }),
      ok([{ document: doc('logs/l1', { level: { stringValue: 'x' } }) }]),
    )

    const schema = await loadSchema(DB)

    expect(schema.c['users/{id}/orders']?.d).toBeDefined()
    expect(schema.c.logs?.d).toBeUndefined()
    expect(schema.c.logs?.f).toEqual({ level: ['s', expect.any(Number)] })
  })

  it('percent-encoded paths, batchGet, document GET, collection GET (always some of the fields)', async () => {
    noteScriptResponse(
      post(`${ENCODED}:batchGet`, { documents: [] }),
      ok([{ found: doc('a/1', { x: { stringValue: 'x' } }) }, { missing: 'y' }]),
    )
    noteScriptResponse(get(`${ENCODED}/b/1`), ok(doc('b/1', { y: { integerValue: '1' } })))
    noteScriptResponse(get(`${ENCODED}/c?pageSize=10&showMissing=true`), ok({ documents: [doc('c/1', {})] }))

    const schema = await loadSchema(DB)

    expect(Object.keys(schema.c).sort()).toEqual(['a', 'b', 'c'])
    expect(schema.c.a?.d).toBeDefined()
    expect(schema.c.b?.d).toBeDefined()
    expect(schema.c.c?.d).toBeUndefined()
  })

  it('listCollectionIds: the top level is complete when received in one page, and IDs under a document go below its shape', async () => {
    noteScriptResponse(post(`${BASE}:listCollectionIds`, {}), ok({ collectionIds: ['users', 'logs'] }))
    noteScriptResponse(post(`${BASE}/users/u1:listCollectionIds`, {}), ok({ collectionIds: ['orders'] }))

    const schema = await loadSchema(DB)

    expect(Object.keys(schema.c).sort()).toEqual(['logs', 'users', 'users/{id}/orders'])
    expect(schema.t).toBeDefined()
  })

  it('reads the position correctly even when an ID contains `:` or the database starts with documents', async () => {
    const other = 'projects/demo/databases/documents-prod'
    const name = (path: string) => ({ name: `${other}/documents/${path}`, fields: { a: { integerValue: '1' } } })
    const base = `https://firestore.googleapis.com/v1/${other}/documents`

    noteScriptResponse(get(`${ENCODED}/co%3Alon`), ok({ documents: [doc('co:lon/1', { a: { integerValue: '1' } })] }))
    expect(await shapes()).toEqual(['co:lon'])

    noteScriptResponse(get(`${base}/users/a%3Ab`), ok(name('users/a:b')))
    noteScriptResponse(post(`${base}/users/a%3Ab:listCollectionIds`, {}), ok({ collectionIds: ['orders'] }))
    expect(Object.keys((await loadSchema(other)).c).sort()).toEqual(['users', 'users/{id}/orders'])
  })

  it('is not complete when there is a next page or when it is a continued page', async () => {
    noteScriptResponse(post(`${BASE}:listCollectionIds`, {}), ok({ collectionIds: ['a'], nextPageToken: 'n' }))
    noteScriptResponse(post(`${BASE}:listCollectionIds`, { pageToken: 'n' }), ok({ collectionIds: ['b'] }))

    expect((await loadSchema(DB)).t).toBeUndefined()
  })

  it('executePipeline: only stages that keep the shape of the source', async () => {
    const pipeline = (names: string[]) => ({
      structuredPipeline: { pipeline: { stages: names.map((name) => ({ name })) } },
    })
    const response = ok([{ results: [doc('users/u1', { a: { stringValue: 'x' } })] }])

    noteScriptResponse(post(`${BASE}:executePipeline`, pipeline(['collection', 'select'])), response)
    expect(await shapes()).toEqual([])

    noteScriptResponse(post(`${BASE}:executePipeline`, pipeline(['collection', 'limit'])), response)
    expect(await shapes()).toEqual(['users'])
  })

  it('does not look at it when it is not a 2xx, is too large or is a write', async () => {
    const response = ok([{ document: doc('users/u1', {}) }])

    noteScriptResponse(post(`${BASE}:runQuery`, {}), { ...response, status: 403 })
    noteScriptResponse(post(`${BASE}:runQuery`, {}), { ...response, body: ' '.repeat(SCRIPT_BODY_LIMIT + 1) })
    noteScriptResponse({ url: `${BASE}/users/u1`, method: 'PATCH', headers: {} }, ok(doc('users/u1', {})))
    noteScriptResponse(post(`${BASE}:commit`, {}), ok({ writeResults: [] }))
    noteScriptResponse(post('https://example.com/x', {}), response)

    expect(await shapes()).toEqual([])
  })
})
