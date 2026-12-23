import { describe, expect, it } from 'vitest'

import { addSources, MAX_SOURCES, sourcesOf } from '../entrypoints/app.content/firestore/jsQuery/sources'

// **This is a regression test.** Where a script run read from and how many (2026-12-17, fixing from the code;
// firestore/jsQuery/sources.ts). It is the spec of a new feature.
// It protects: a place is the shape of a path (no document IDs are kept), a missing document counts as 0, an
// aggregation counts the number of calls, and failed requests and writes are not counted. Reads with conditions and
// reads of another database are kept apart.
// **What this does not prove:** the shape of real Firestore responses (the requests and responses are handwritten, the
// same as in the counts test). This is checked in the dev browser.

const NAME = 'projects/p/databases/(default)/documents'
const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/%28default%29/documents'

function read(
  path: string,
  { method = 'POST', body = null as unknown, status = 200, response = null as unknown } = {},
) {
  const request = { url: `${BASE}${path}`, method, headers: {}, body: body === null ? undefined : JSON.stringify(body) }
  const answer = { status, headers: {}, body: JSON.stringify(response) }

  return sourcesOf(request, answer, { databaseId: '(default)' })
}

const query = (collectionId: string, rest: object = {}) => ({
  structuredQuery: { from: [{ collectionId, ...rest }] },
})

describe('sourcesOf', () => {
  it('query: the number of documents returned, and 0 for an empty query (whose read count is 1)', () => {
    expect(read(':runQuery', { body: query('specialties'), response: [{ readTime: 'x' }] })).toEqual([
      { path: 'specialties', kind: 'documents', count: 0 },
    ])
    expect(
      read('/specialties/s1:runQuery', {
        body: query('workers'),
        response: [{ document: {} }, { document: {} }, { document: {} }],
      }),
    ).toEqual([{ path: 'specialties/{id}/workers', kind: 'documents', count: 3 }])
  })

  it('a collection group does not know its parent', () => {
    expect(
      read(':runQuery', { body: query('workers', { allDescendants: true }), response: [{ document: {} }] }),
    ).toEqual([{ path: '…/workers', kind: 'documents', count: 1 }])
  })

  it('a single document: 1 when found, otherwise 0 for its collection', () => {
    expect(read('/users/kim%40a.com', { method: 'GET', response: { name: 'x' } })).toEqual([
      { path: 'users', kind: 'documents', count: 1 },
    ])
    expect(read('/users/none', { method: 'GET', status: 404 })).toEqual([
      { path: 'users', kind: 'documents', count: 0 },
    ])
    expect(read('/users/none', { method: 'GET', status: 403 })).toEqual([])
  })

  it('list (listDocuments): the number of IDs returned', () => {
    expect(
      read('/specialties?showMissing=true', {
        method: 'GET',
        // A parent that only has subcollections (no `createTime`) is not a document.
        response: { documents: [{ name: 'a', createTime: 'x' }, { name: 'ghost' }, { name: 'b', createTime: 'x' }] },
      }),
    ).toEqual([{ path: 'specialties', kind: 'documents', count: 2 }])
    expect(read('/specialties', { method: 'GET', response: {} })).toEqual([
      { path: 'specialties', kind: 'documents', count: 0 },
    ])
  })

  it('getAll (batchGet): counts missing ones as 0', () => {
    const documents = [`${NAME}/users/a`, `${NAME}/users/b`, `${NAME}/users/a/orders/1`]
    const sources = read(':batchGet', {
      body: { documents },
      response: [{ found: { name: documents[0] } }, { missing: documents[1] }, { missing: documents[2] }],
    })

    expect(addSources([], sources)).toEqual([
      { path: 'users', kind: 'documents', count: 1 },
      { path: 'users/{id}/orders', kind: 'documents', count: 0 },
    ])
  })

  it('aggregation: the number of calls, not of documents', () => {
    const count = () =>
      read('/specialties/s1:runAggregationQuery', {
        body: { structuredAggregationQuery: query('workers') },
        response: [{ result: {} }],
      })

    expect(addSources(addSources([], count()), count())).toEqual([
      { path: 'specialties/{id}/workers', kind: 'aggregates', count: 2 },
    ])
  })

  it('pipeline: the number of documents when it returns documents, an aggregate when grouped', () => {
    const pipeline = (stages: object[]) => ({ structuredPipeline: { pipeline: { stages } } })
    const source = { name: 'collection', args: [{ referenceValue: '/orders' }] }

    expect(
      read(':executePipeline', {
        body: pipeline([source, { name: 'limit', args: [] }]),
        response: [{ results: [{}, {}] }],
      }),
    ).toEqual([{ path: 'orders', kind: 'documents', count: 2 }])
    expect(
      read(':executePipeline', {
        body: pipeline([source, { name: 'aggregate', args: [] }]),
        response: [{ results: [{}] }],
      }),
    ).toEqual([{ path: 'orders', kind: 'aggregates', count: 1 }])
  })

  it('nothing for a failed query, a write, listCollections or an unreadable URL', () => {
    expect(read(':runQuery', { body: query('a'), status: 400 })).toEqual([])
    expect(read(':commit', { body: { writes: [] }, response: { writeResults: [{}] } })).toEqual([])
    expect(read('/users/a:listCollectionIds', { body: {}, response: { collectionIds: ['x'] } })).toEqual([])

    const request = { url: 'nope', method: 'GET', headers: {} }

    expect(sourcesOf(request, { status: 200, headers: {}, body: '' })).toEqual([])
  })

  it('an explain() that only looks at the plan is not a place, and analyze is the number of documents returned', () => {
    const plan = [{ explainMetrics: { planSummary: {} } }]
    const ran = [{ document: {} }, { explainMetrics: { executionStats: { readOperations: '41' } } }]
    const body = query('orders')

    expect(read(':runQuery', { body: { ...body, explainOptions: {} }, response: plan })).toEqual([])
    expect(
      read(':runAggregationQuery', {
        body: { structuredAggregationQuery: body, explainOptions: {} },
        response: plan,
      }),
    ).toEqual([])
    expect(read(':runQuery', { body: { ...body, explainOptions: { analyze: true } }, response: ran })).toEqual([
      { path: 'orders', kind: 'documents', count: 1 },
    ])
  })

  it('a collection with `:` in its name is a place read too', () => {
    expect(read('/co%3Alon/d1/zz%3Ab', { method: 'GET', response: {} })).toEqual([
      { path: 'co:lon/{id}/zz:b', kind: 'documents', count: 0 },
    ])
    expect(read('/co%3Alon/a%3Ab', { method: 'GET', status: 404 })).toEqual([
      { path: 'co:lon', kind: 'documents', count: 0 },
    ])
  })

  it('a place in another database carries its ID', () => {
    const request = {
      url: 'https://firestore.googleapis.com/v1/projects/p/databases/documents-prod/documents/users/a',
      method: 'GET',
      headers: {},
    }
    const answer = { status: 200, headers: {}, body: '{}' }

    expect(sourcesOf(request, answer, { databaseId: '(default)' })).toEqual([
      { path: 'users', kind: 'documents', count: 1, database: 'documents-prod' },
    ])
    expect(sourcesOf(request, answer, { databaseId: 'documents-prod' })).toEqual([
      { path: 'users', kind: 'documents', count: 1 },
    ])
  })

  it.each([
    ['a condition', { where: { fieldFilter: {} } }, true],
    ['a cursor', { startAt: { values: [] } }, true],
    ['an offset', { offset: 10 }, true],
    ['a vector search', { findNearest: {} }, true],
    [
      'a sort by a field (documents without that field are left out)',
      { orderBy: [{ field: { fieldPath: 'name' } }] },
      true,
    ],
    ['a sort by name', { orderBy: [{ field: { fieldPath: '__name__' } }] }, undefined],
    ['a limit', { limit: 5 }, undefined],
  ])(
    'whether 0 documents from a query with %s can mean something other than an empty collection',
    (_, rest, filtered) => {
      const body = { structuredQuery: { from: [{ collectionId: 'orders' }], ...rest } }

      expect(read(':runQuery', { body, response: [] })[0]?.filtered).toBe(filtered)
    },
  )
})

describe('sourcesOf: pipelines', () => {
  const collection = (path: string) => ({ name: 'collection', args: [{ referenceValue: `/${path}` }] })
  const stage = (name: string, ...args: object[]) => ({ name, args })
  const nested = (...stages: object[]) => ({ pipelineValue: { stages } })
  const row = (path: string) => ({ name: `${NAME}/${path}`, fields: {} })
  const run = (stages: object[], results: object[], options?: object) =>
    read(':executePipeline', {
      body: { structuredPipeline: { pipeline: { stages }, ...(options === undefined ? {} : { options }) } },
      response: [{ results }],
    })

  it('rows without a name because fields were selected or added are documents too, and only grouped rows are aggregates', () => {
    expect(run([collection('orders'), stage('select')], [{ fields: {} }, { fields: {} }])).toEqual([
      { path: 'orders', kind: 'documents', count: 2 },
    ])
    expect(run([collection('orders'), stage('distinct')], [{ fields: {} }])).toEqual([
      { path: 'orders', kind: 'aggregates', count: 1 },
    ])
  })

  it('grouping without a single row gives 0 documents, because there was nothing to group', () => {
    expect(run([collection('orders'), stage('aggregate')], [])).toEqual([
      { path: 'orders', kind: 'documents', count: 0 },
    ])
  })

  it('splits a union by name, and without names does not know where rows came from', () => {
    const union = [collection('a'), stage('union', nested(collection('b')))]

    expect(run(union, [row('a/1'), row('b/1'), row('b/2')])).toEqual([
      { path: 'a', kind: 'documents', count: 1 },
      { path: 'b', kind: 'documents', count: 2 },
    ])
    expect(run(union, [row('a/1')])).toContainEqual({ path: 'b', kind: 'documents', count: 0 })
    expect(run([...union, stage('select')], [{ fields: {} }, { fields: {} }])).toEqual([])
    expect(run([collection('a'), stage('select')], [{ fields: {} }, { fields: {} }])).toEqual([
      { path: 'a', kind: 'documents', count: 2 },
    ])
  })

  it('documents([...]) is the collections of those documents', () => {
    const documents = stage(
      'documents',
      { referenceValue: '/a/1' },
      { referenceValue: '/a/2' },
      { referenceValue: '/b/1' },
    )

    expect(run([documents], [row('a/1')])).toEqual([
      { path: 'a', kind: 'documents', count: 1 },
      { path: 'b', kind: 'documents', count: 0 },
    ])
  })

  it('collectionGroup does not know the parent, and database() gives the places of the documents that came', () => {
    const group = stage('collection_group', { referenceValue: '' }, { stringValue: 'workers' })

    expect(run([group], [row('s/1/workers/w'), row('workers/w')])).toEqual([
      { path: '…/workers', kind: 'documents', count: 2 },
    ])
    expect(run([stage('database')], [row('a/1'), row('a/2'), row('a/1/b/1')])).toEqual([
      { path: 'a', kind: 'documents', count: 2 },
      { path: 'a/{id}/b', kind: 'documents', count: 1 },
    ])
  })

  it('a subpipeline inside an expression is a place read too, with an unknown number', () => {
    const join = stage('add_fields', {
      mapValue: { fields: { books: { functionValue: { args: [nested(collection('books'), stage('where'))] } } } },
    } as object)

    expect(run([collection('authors'), join], [row('authors/1')])).toEqual([
      { path: 'authors', kind: 'documents', count: 1 },
      { path: 'books', kind: 'aggregates', count: 1 },
    ])
  })

  it('with a filtering stage the number is of those matching the condition', () => {
    expect(run([collection('orders'), stage('where')], [])).toEqual([
      { path: 'orders', kind: 'documents', count: 0, filtered: true },
    ])
    expect(run([collection('orders'), stage('sample')], [])).toEqual([
      { path: 'orders', kind: 'documents', count: 0, filtered: true },
    ])
    expect(run([collection('orders'), stage('sort')], [])).toEqual([{ path: 'orders', kind: 'documents', count: 0 }])
  })

  it('an explain that only looks at the plan and a writing pipeline are not places', () => {
    const mode = (value: string) => ({
      explain_options: { mapValue: { fields: { mode: { stringValue: value } } } },
    })

    expect(run([collection('orders')], [], mode('explain'))).toEqual([])
    // An ordinary run that only names the mode.
    expect(run([collection('orders')], [row('orders/a')], mode('execute'))).toEqual([
      { path: 'orders', kind: 'documents', count: 1 },
    ])
    expect(run([collection('orders')], [row('orders/1')], mode('analyze'))).toHaveLength(1)
    expect(run([collection('orders'), stage('delete')], [{ fields: {} }])).toEqual([])
  })
})

describe('addSources', () => {
  it('adds up those with conditions and those of another database separately', () => {
    const users = { path: 'users', kind: 'documents' as const, count: 1 }
    const filtered = { ...users, filtered: true }
    const other = { ...users, database: 'staging' }

    expect(addSources([], [users, filtered, other, users, filtered])).toEqual([
      { ...users, count: 2 },
      { ...filtered, count: 2 },
      other,
    ])
  })

  it('the same array when there is nothing to add, and places up to the limit', () => {
    const none = addSources([], [])
    const many = Array.from({ length: MAX_SOURCES + 5 }, (_, i) => ({
      path: `c${i}`,
      kind: 'documents' as const,
      count: 1,
    }))

    expect(addSources(none, [])).toBe(none)
    expect(addSources([], many)).toHaveLength(MAX_SOURCES)
  })
})
