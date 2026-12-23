import { describe, expect, it } from 'vitest'
import { countsOf, isPartlyWritten } from '../entrypoints/app.content/firestore/jsQuery/counts'

// The spec of script stage 1 (2026-12-16): counts the documents read and written by a run from one request and its
// response (the rules in the header comment of counts.ts).
// Since stage 3 (same day) deleted documents are counted separately, because the "Script" entry of Console usage
// separates writes from deletes.

const BASE = 'https://firestore.googleapis.com/v1/projects/p/databases/%28default%29/documents'
const NOW = '2026-12-16T00:00:00Z'
const DOC = { name: 'projects/p/databases/(default)/documents/c/a', fields: {} }

function counts(method: string, path: string, status: number, body: unknown, requestBody?: unknown) {
  return countsOf(
    {
      url: `${BASE}${path}?$alt=json%3Benum-encoding=int`,
      method,
      headers: {},
      ...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
    },
    { status, headers: {}, body: typeof body === 'string' ? body : JSON.stringify(body) },
  )
}

describe('countsOf', () => {
  it.each([
    ['document GET', 'GET', '/c/a', 200, DOC, 1, 0, 0],
    ['GET of a missing document is 1 too', 'GET', '/c/a', 404, { error: {} }, 1, 0, 0],
    ['document GET without permission is 0', 'GET', '/c/a', 403, { error: {} }, 0, 0, 0],
    ['collection GET is the number of documents', 'GET', '/c', 200, { documents: [DOC, DOC, DOC] }, 3, 0, 0],
    ['GET of an empty collection is 1 too', 'GET', '/c', 200, {}, 1, 0, 0],
    [
      'runQuery is the number of documents',
      'POST',
      ':runQuery',
      200,
      [{ document: DOC }, { document: DOC }, { readTime: NOW }],
      2,
      0,
      0,
    ],
    ['runQuery without results is 1 too', 'POST', ':runQuery', 200, [{ readTime: NOW }], 1, 0, 0],
    [
      'uses the billed read count of explain if there is one',
      'POST',
      ':runQuery',
      200,
      [{ document: DOC }, { explainMetrics: { executionStats: { readOperations: '41' } } }],
      41,
      0,
      0,
    ],
    ['runAggregationQuery is 1', 'POST', ':runAggregationQuery', 200, [{ result: {} }], 1, 0, 0],
    ['a list of a collection with `:` is not a verb', 'GET', '/co%3Alon', 200, { documents: [DOC, DOC] }, 2, 0, 0],
    [
      'a query under a document with `:`',
      'POST',
      '/c/a%3Ab:runQuery',
      200,
      [{ document: DOC }, { document: DOC }],
      2,
      0,
      0,
    ],
    ['creating a document with `:` in the ID', 'POST', '/co%3ArunQuery', 200, DOC, 0, 1, 0],
    [
      'batchGet is found plus missing',
      'POST',
      ':batchGet',
      200,
      [{ found: DOC }, { missing: 'x' }, { readTime: NOW }],
      2,
      0,
      0,
    ],
    ['listCollectionIds is 1', 'POST', '/c/a:listCollectionIds', 200, { collectionIds: [] }, 1, 0, 0],
    [
      'executePipeline is the number of results',
      'POST',
      ':executePipeline',
      200,
      [{ results: [{}, {}] }, { results: [{}] }],
      3,
      0,
      0,
    ],
    ['executePipeline without results is 1 too', 'POST', ':executePipeline', 200, [{ results: [] }], 1, 0, 0],
    ['commit is the number written', 'POST', ':commit', 200, { writeResults: [{}, {}], commitTime: NOW }, 0, 2, 0],
    ['commit of a transaction that only read is 0', 'POST', ':commit', 200, { commitTime: NOW }, 0, 0, 0],
    [
      'batchWrite counts only what succeeded',
      'POST',
      ':batchWrite',
      200,
      { status: [{}, { code: 7 }, { code: 0 }] },
      0,
      2,
      0,
    ],
    ['POST that creates a document', 'POST', '/c', 200, DOC, 0, 1, 0],
    ['PATCH', 'PATCH', '/c/a', 200, DOC, 0, 1, 0],
    ['DELETE is a delete', 'DELETE', '/c/a', 200, {}, 0, 0, 1],
    ['a failed runQuery is 0', 'POST', ':runQuery', 400, { error: {} }, 0, 0, 0],
    ['a failed commit is 0', 'POST', ':commit', 409, { error: {} }, 0, 0, 0],
    ['a failed DELETE is 0', 'DELETE', '/c/a', 404, { error: {} }, 0, 0, 0],
    ['beginTransaction is 0', 'POST', ':beginTransaction', 200, { transaction: 'dHg=' }, 0, 0, 0],
    ['runQuery with an unreadable body is 1 too', 'POST', ':runQuery', 200, 'not json', 1, 0, 0],
  ])('%s', (_, method, path, status, body, reads, writes, deletes) => {
    expect(counts(method, path, status, body)).toEqual({ reads, readUnits: 0, writes, deletes })
  })

  it('commit and batchWrite tell writes from deletes by the writes of the request', () => {
    const writes = [{ update: DOC }, { delete: DOC.name }, { delete: DOC.name }, { transform: {} }]

    expect(counts('POST', ':commit', 200, { writeResults: [{}, {}, {}, {}], commitTime: NOW }, { writes })).toEqual({
      reads: 0,
      readUnits: 0,
      writes: 2,
      deletes: 2,
    })
    expect(counts('POST', ':batchWrite', 200, { status: [{}, { code: 7 }, {}, {}] }, { writes })).toEqual({
      reads: 0,
      readUnits: 0,
      writes: 2,
      deletes: 1,
    })
    // INFO: If the request and the response have different counts (it could not be read), everything that succeeded is
    // counted as writes.
    expect(counts('POST', ':commit', 200, { writeResults: [{}, {}] }, { writes })).toEqual({
      reads: 0,
      readUnits: 0,
      writes: 2,
      deletes: 0,
    })
  })

  it('executePipeline with a writing stage counts documents_modified as reads and writes (the shape measured on Enterprise, 2026-12-16)', () => {
    const answer = (modified: string) => ({
      status: 200,
      headers: {},
      body: JSON.stringify([
        { results: [{ fields: { documents_modified: { integerValue: modified } } }], executionTime: NOW },
      ]),
    })
    const pipeline = (names: string[]) => ({
      url: `${BASE}:executePipeline?$alt=json%3Benum-encoding=int`,
      method: 'POST',
      headers: {},
      body: JSON.stringify({ structuredPipeline: { pipeline: { stages: names.map((name) => ({ name, args: [] })) } } }),
    })

    expect(countsOf(pipeline(['collection', 'where', 'delete']), answer('2'))).toEqual({
      reads: 2,
      readUnits: 0,
      writes: 0,
      deletes: 2,
    })
    expect(countsOf(pipeline(['collection', 'update']), answer('5'))).toEqual({
      reads: 5,
      readUnits: 0,
      writes: 5,
      deletes: 0,
    })
    expect(countsOf(pipeline(['collection', 'delete']), answer('0'))).toEqual({
      reads: 1,
      readUnits: 0,
      writes: 0,
      deletes: 0,
    })
    // INFO: A reading pipeline that outputs a field of the same name is not a write: the stages of the request tell
    // them apart.
    expect(countsOf(pipeline(['collection', 'select']), answer('2'))).toEqual({
      reads: 1,
      readUnits: 0,
      writes: 0,
      deletes: 0,
    })
  })

  it('a failed pipeline that writes directly leaves the number written unknown, but nothing was written if it never started or was in a transaction', () => {
    const isUnknown = (names: string[], status: number, message = '', body: object = {}) =>
      isPartlyWritten(
        {
          url: `${BASE}:executePipeline?$alt=json%3Benum-encoding=int`,
          method: 'POST',
          headers: {},
          body: JSON.stringify({
            structuredPipeline: { pipeline: { stages: names.map((name) => ({ name, args: [] })) } },
            ...body,
          }),
        },
        { status, headers: {}, body: JSON.stringify([{ error: { code: status, message } }]) },
      )

    expect(isUnknown(['collection', 'update'], 400)).toBe(true)
    expect(isUnknown(['collection', 'delete'], 503)).toBe(true)
    expect(isUnknown(['collection', 'select'], 400)).toBe(false)
    expect(isUnknown(['collection', 'update'], 200)).toBe(false)
    expect(isUnknown(['collection', 'update'], 403)).toBe(false)
    expect(isUnknown(['collection', 'update'], 400, '', { transaction: 'dHg=' })).toBe(false)
    expect(
      isUnknown(['collection', 'update'], 400, 'ExecutePipeline requires the Database Edition to be `enterprise`.'),
    ).toBe(false)
  })

  it.each(['documents', 'documents-prod'])('reads the path correctly for a database named %s too', (databaseId) => {
    const url = `https://firestore.googleapis.com/v1/projects/p/databases/${databaseId}/documents`
    const list = { status: 200, headers: {}, body: JSON.stringify({ documents: [DOC, DOC, DOC] }) }
    const rows = { status: 200, headers: {}, body: JSON.stringify([{ document: DOC }, { document: DOC }]) }

    expect(countsOf({ url: `${url}/users`, method: 'GET', headers: {} }, list).reads).toBe(3)
    expect(countsOf({ url: `${url}:runQuery`, method: 'POST', headers: {}, body: '{}' }, rows).reads).toBe(2)
  })

  describe('offset', () => {
    const offsetOf = (elements: object[], offset = 10) =>
      counts('POST', ':runQuery', 200, elements, { structuredQuery: { offset } }).reads
    const five = Array.from({ length: 5 }, () => ({ document: DOC }))

    it('skipped documents are billed too: adds the skipped number given by the server (the shape measured on Standard)', () => {
      expect(offsetOf([{ readTime: NOW, skippedResults: 10 }, ...five])).toBe(15)
      // An offset past the end: all 30 existing documents were skipped.
      expect(offsetOf([{ readTime: NOW, skippedResults: 30 }], 100)).toBe(30)
    })

    it('adds the number only once even if every element repeats it, as the emulator does', () => {
      expect(offsetOf(five.map((element) => ({ ...element, skippedResults: 10 })))).toBe(15)
    })

    it('without a skipped number, uses the offset of the request only if documents came back, since for an empty result the number skipped is unknown', () => {
      expect(offsetOf(five)).toBe(15)
      expect(offsetOf([{ readTime: NOW }], 100)).toBe(1)
    })
  })

  describe('aggregation', () => {
    const aggregate = (aggregations: object[], fields: object) =>
      counts('POST', ':runAggregationQuery', 200, [{ result: { aggregateFields: fields } }], {
        structuredAggregationQuery: { aggregations },
      }).reads

    it('1 for every 1,000 entries counted, the same rule as Console usage', () => {
      expect(aggregate([{ alias: 'a0', count: {} }], { a0: { integerValue: '2500' } })).toBe(3)
      expect(aggregate([{ alias: 'a0', count: {} }], { a0: { integerValue: '1000' } })).toBe(1)
      expect(aggregate([{ alias: 'a0', count: {} }], { a0: { integerValue: '0' } })).toBe(1)
    })

    it('entries skipped by offset are read too (measured), but unknown if nothing was counted', () => {
      const counted = (value: string) =>
        counts('POST', ':runAggregationQuery', 200, [{ result: { aggregateFields: { n: { integerValue: value } } } }], {
          structuredAggregationQuery: {
            structuredQuery: { offset: 2500 },
            aggregations: [{ alias: 'n', count: {} }],
          },
        }).reads

      expect(counted('100')).toBe(3)
      expect(counted('0')).toBe(1)
    })

    it('a sum of integers is not a count', () => {
      const sum = { alias: 'total', sum: { field: { fieldPath: 'price' } } }

      expect(aggregate([sum], { total: { integerValue: '9000000' } })).toBe(1)
      expect(
        aggregate([sum, { alias: 'n', count: {} }], {
          total: { integerValue: '9000000' },
          n: { integerValue: '1200' },
        }),
      ).toBe(2)
    })
  })

  describe('pipeline', () => {
    const SOURCE = { name: 'collection', args: [{ referenceValue: '/c' }] }
    const rows = [{ results: [{}, {}] }]
    const run = (stages: object[], body: unknown = rows) =>
      counts('POST', ':executePipeline', 200, body, { structuredPipeline: { pipeline: { stages } } })

    it('0 reads with only values written in the code (literals), but not with a subpipeline', () => {
      const nested = {
        name: 'add_fields',
        args: [{ functionValue: { args: [{ pipelineValue: { stages: [SOURCE] } }] } }],
      }

      expect(run([{ name: 'literals', args: [] }]).reads).toBe(0)
      expect(run([{ name: 'literals', args: [] }, nested]).reads).toBe(2)
      expect(run([SOURCE]).reads).toBe(2)
    })

    it('read units in the response are the read units (the billing unit of Enterprise) and are not added to document reads', () => {
      const stats = { explainStats: { data: { value: 'Billing:\n  read units: 1,076\n' } } }

      expect(run([SOURCE], [{ results: [{}] }, stats])).toEqual({ reads: 0, readUnits: 1076, writes: 0, deletes: 0 })
      expect(run([SOURCE], [{ results: [{}, {}], explainStats: stats.explainStats }])).toMatchObject({
        reads: 0,
        readUnits: 1076,
      })
      // Without an explain, the number of results is counted as documents.
      expect(run([SOURCE], [{ results: [{}, {}, {}] }])).toEqual({ reads: 3, readUnits: 0, writes: 0, deletes: 0 })
    })
  })

  describe('pipeline writes inside a transaction', () => {
    const answer = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) })
    const post = (rpc: string, body: object) => ({
      url: `${BASE}:${rpc}`,
      method: 'POST',
      headers: {},
      body: JSON.stringify(body),
    })
    const pipeline = (stage: string, rest: object) =>
      post('executePipeline', {
        structuredPipeline: {
          pipeline: {
            stages: [
              { name: 'collection', args: [] },
              { name: stage, args: [] },
            ],
          },
        },
        ...rest,
      })
    const modified = (count: number, rest: object = {}) =>
      answer([{ results: [{ fields: { documents_modified: { integerValue: String(count) } } }], ...rest }])

    it('counts them only once, at the commit, with deleted ones as deletes', () => {
      const deletes = new Map<string, number>()

      expect(
        countsOf(
          pipeline('delete', { newTransaction: { readWrite: {} } }),
          modified(2, { transaction: 'dHg=' }),
          deletes,
        ),
      ).toEqual({ reads: 2, readUnits: 0, writes: 0, deletes: 0 })
      expect(countsOf(pipeline('update', { transaction: 'dHg=' }), modified(1), deletes)).toEqual({
        reads: 1,
        readUnits: 0,
        writes: 0,
        deletes: 0,
      })
      // One set of the transaction on top of the three written by the pipelines.
      expect(
        countsOf(
          post('commit', { transaction: 'dHg=', writes: [{ update: DOC }] }),
          answer({ writeResults: [{}, {}, {}, {}], commitTime: NOW }),
          deletes,
        ),
      ).toEqual({ reads: 0, readUnits: 0, writes: 2, deletes: 2 })
    })

    it('does not mix in deletes of a rolled back transaction or of another transaction', () => {
      const deletes = new Map<string, number>()

      countsOf(pipeline('delete', { transaction: 'old' }), modified(5), deletes)
      expect(countsOf(post('rollback', { transaction: 'old' }), answer({}), deletes)).toEqual({
        reads: 0,
        readUnits: 0,
        writes: 0,
        deletes: 0,
      })
      expect(
        countsOf(post('commit', { transaction: 'new' }), answer({ writeResults: [{}], commitTime: NOW }), deletes),
      ).toEqual({ reads: 0, readUnits: 0, writes: 1, deletes: 0 })
    })

    it('counts a pipeline outside a transaction, or one that writes directly, on the spot', () => {
      expect(countsOf(pipeline('delete', {}), modified(2))).toEqual({ reads: 2, readUnits: 0, writes: 0, deletes: 2 })
      expect(countsOf(pipeline('delete', { newTransaction: {}, autoCommitTransaction: true }), modified(2))).toEqual({
        reads: 2,
        readUnits: 0,
        writes: 0,
        deletes: 2,
      })
    })
  })

  it('is 0 if it is not a URL', () => {
    expect(countsOf({ url: 'x', method: 'GET', headers: {} }, { status: 200, headers: {}, body: '' })).toEqual({
      reads: 0,
      readUnits: 0,
      writes: 0,
      deletes: 0,
    })
  })
})
