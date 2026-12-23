import { describe, expect, it, vi } from 'vitest'

import { wireTimestamp } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import type { JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import {
  chartTableOf,
  jsColumns,
  jsEntity,
  jsResultRows,
  valueObjOf,
} from '../entrypoints/app.content/firestore/jsQuery/rows'
import { MAX_TABLE_ROWS } from '../entrypoints/app.content/firestore/jsQuery/present'
import { DEFAULT_VALUE_FORMATS } from '../utils/exportOptions'

// Script results → rows of a file and of a chart (2026-12-16, stage 3; app.content/firestore/jsQuery/rows.ts). It
// protects:
//  - Only a table result (document rows, object rows) becomes rows. A single value, any other object and no return
//    value are null (export and chart do not appear).
//  - The table on the screen goes up to 1,000 rows, but the rows here are **all** of them.
//  - Columns of document rows are the fields in alphabetical order, and columns of object rows are in the order the
//    keys first appear (the same as the table on the screen).
//  - If all documents are in one collection, `Document ID` is the ID, otherwise the full path with a leading slash.
//  - Rows of class instances (from a converter) and Maps give their fields too. A null mixed into an array is an empty
//    row (the same number of rows as the table on the screen).
//  - The ID of a document is kept even when a field is called `Document ID`.
//  - Values become Firestore Value JSON: an integer is integerValue, any other number is doubleValue, and a Timestamp
//    is the wire text (0, 3, 6 or 9 decimal places).

const DB = 'projects/firexport-test/databases/(default)'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing value')
  }

  return value
}

function doc(
  path: string,
  data: { [key: string]: JsValue } | null,
  times: { create?: string; update?: string } = {},
): JsValue {
  return {
    $fx: 'document',
    id: path.slice(path.lastIndexOf('/') + 1),
    path,
    exists: data !== null,
    data,
    createTime: times.create ?? null,
    updateTime: times.update ?? null,
  }
}

describe('jsResultRows', () => {
  it('documents of a QuerySnapshot carry their name, fields and two times, and know the path when there is one collection', () => {
    const rows = jsResultRows(
      {
        $fx: 'querySnapshot',
        size: 2,
        docs: [
          doc(
            'orders/o2',
            { total: 5, status: 'paid' },
            { create: '2026-12-15T00:00:00Z', update: '2026-12-15T01:00:00.5Z' },
          ),
          doc('orders/o1', { amount: 1.5 }),
        ],
      },
      DB,
    )

    expect(rows).toEqual({
      isDocuments: true,
      collection: 'orders',
      columns: ['amount', 'status', 'total'],
      results: [
        {
          name: `${DB}/documents/orders/o2`,
          fields: { total: { integerValue: '5' }, status: { stringValue: 'paid' } },
          times: { createTime: '2026-12-15T00:00:00Z', updateTime: '2026-12-15T01:00:00.5Z' },
        },
        { name: `${DB}/documents/orders/o1`, fields: { amount: { doubleValue: 1.5 } } },
      ],
    })
  })

  it('the collection is null for documents of several collections (collection group, subcollections)', () => {
    const rows = jsResultRows([doc('users/u1/orders/o1', { n: 1 }), doc('users/u2/orders/o2', { n: 2 })], DB)

    expect(rows?.collection).toBeNull()
    expect(rows?.isDocuments).toBe(true)
  })

  it('gives the path when there is a single subcollection', () => {
    expect(jsResultRows([doc('users/u1/orders/o1', { n: 1 }), doc('users/u1/orders/o2', {})], DB)?.collection).toBe(
      'users/u1/orders',
    )
  })

  it('an array of objects is in the order the keys first appear and has no names, and keys that are undefined are left out', () => {
    const rows = jsResultRows(
      [
        { customer: 'kim', total: 1284000 },
        { total: 962500, customer: 'lee', note: { $fx: 'undefined' } },
        { customer: 'park', tier: 'gold' },
      ],
      DB,
    )

    expect(rows).toEqual({
      isDocuments: false,
      collection: null,
      columns: ['customer', 'total', 'note', 'tier'],
      results: [
        { name: null, fields: { customer: { stringValue: 'kim' }, total: { integerValue: '1284000' } } },
        { name: null, fields: { total: { integerValue: '962500' }, customer: { stringValue: 'lee' } } },
        { name: null, fields: { customer: { stringValue: 'park' }, tier: { stringValue: 'gold' } } },
      ],
    })
  })

  it('a pipeline result that is not documents is object rows', () => {
    const rows = jsResultRows({ $fx: 'pipelineSnapshot', results: [{ status: 'paid', count: 3 }] }, DB)

    expect(rows?.isDocuments).toBe(false)
    expect(rows?.results).toEqual([
      { name: null, fields: { status: { stringValue: 'paid' }, count: { integerValue: '3' } } },
    ])
  })

  it('null when it is not a table result: a single value, any other object, no return value, an empty array', () => {
    expect(jsResultRows(1284, DB)).toBeNull()
    expect(jsResultRows({ id: 'kim', tags: ['vip'] }, DB)).toBeNull()
    expect(jsResultRows({ $fx: 'undefined' }, DB)).toBeNull()
    expect(jsResultRows([], DB)).toBeNull()
    expect(jsResultRows(null, DB)).toBeNull()
  })

  it('the table on the screen goes up to 1,000 rows, but the rows are all of them', () => {
    const docs = Array.from({ length: MAX_TABLE_ROWS + 5 }, (_, index) => doc(`fx/d${index}`, { n: index }))
    const rows = jsResultRows({ $fx: 'querySnapshot', size: docs.length, docs }, DB)

    expect(rows?.results).toHaveLength(MAX_TABLE_ROWS + 5)
  })

  it('a row of a missing document has `exists` false, so it does not become the same row in the file as a document without fields', () => {
    expect(jsResultRows([doc('users/gone', null), doc('users/empty', {})], DB)).toMatchObject({
      columns: ['exists'],
      results: [
        { name: `${DB}/documents/users/gone`, fields: { exists: { booleanValue: false } } },
        { name: `${DB}/documents/users/empty`, fields: {} },
      ],
    })
    expect(jsResultRows([doc('users/empty', {})], DB)?.columns).toEqual([])
    // It does not overwrite a field of the same name.
    expect(jsResultRows([doc('users/gone', null), doc('users/a', { exists: 1 })], DB)?.columns).toEqual([
      'exists',
      'exists (2)',
    ])
  })

  it('documents turned into class instances (converter) give their fields too, or a single `data` when not an object', () => {
    const user = { $fx: 'object', className: 'User', value: { name: 'kim' } } as unknown as { [key: string]: JsValue }
    const text = 'KIM' as unknown as { [key: string]: JsValue }

    expect(jsResultRows([doc('users/u1', user), doc('users/u2', text)], DB)).toMatchObject({
      columns: ['data', 'name'],
      results: [{ fields: { name: { stringValue: 'kim' } } }, { fields: { data: { stringValue: 'KIM' } } }],
    })
  })

  it('an array of class instances or Maps is object rows too', () => {
    const rows = jsResultRows(
      [
        { $fx: 'object', className: 'User', value: { name: 'kim' } },
        { $fx: 'map', entries: [['age', 3]] },
      ],
      DB,
    )

    expect(rows?.columns).toEqual(['name', 'age'])
    expect(rows?.results.map((result) => result.fields)).toEqual([
      { name: { stringValue: 'kim' } },
      { age: { integerValue: '3' } },
    ])
  })

  it('a null mixed into an array is an empty row, between documents too', () => {
    expect(jsResultRows([null, { a: 1 }], DB)?.results).toEqual([
      { name: null, fields: {} },
      { name: null, fields: { a: { integerValue: '1' } } },
    ])
    expect(jsResultRows([doc('users/u1', {}), { $fx: 'undefined' }], DB)?.results[1]).toEqual({
      name: null,
      fields: {},
    })
  })

  it('documents and references of another database carry the name of that database', () => {
    const other = 'projects/firexport-test/databases/other'
    const reference: JsValue = { $fx: 'documentReference', path: 'users/x', database: other }
    const rows = jsResultRows({ ...(doc('users/u1', { reference }) as object), database: other } as JsValue, DB)

    expect(rows?.results[0]).toMatchObject({
      name: `${other}/documents/users/u1`,
      fields: { reference: { referenceValue: `${other}/documents/users/x` } },
    })
  })

  it('gives null for an unknown shape without throwing', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    expect(jsResultRows({ $fx: 'querySnapshot' } as unknown as JsValue, DB)).toBeNull()
    log.mockRestore()
  })
})

describe('valueObjOf', () => {
  it('turns JS values into Value JSON', () => {
    const cases: [JsValue, unknown][] = [
      [null, { nullValue: null }],
      [true, { booleanValue: true }],
      [42, { integerValue: '42' }],
      [-0.5, { doubleValue: -0.5 }],
      [2 ** 60, { doubleValue: 2 ** 60 }],
      ['x', { stringValue: 'x' }],
      [[1, { $fx: 'undefined' }], { arrayValue: { values: [{ integerValue: '1' }, { nullValue: null }] } }],
      [{ a: { b: 'c' } }, { mapValue: { fields: { a: { mapValue: { fields: { b: { stringValue: 'c' } } } } } } }],
      [{ $fx: 'bigint', value: '12345678901234567890' }, { integerValue: '12345678901234567890' }],
      [
        { $fx: 'timestamp', seconds: 1765756800, nanoseconds: 120_000_000, iso: '' },
        { timestampValue: '2025-12-15T00:00:00.120Z' },
      ],
      [{ $fx: 'date', iso: '2026-12-15T00:00:00.000Z' }, { timestampValue: '2026-12-15T00:00:00.000Z' }],
      [{ $fx: 'date', iso: null }, { nullValue: null }],
      [{ $fx: 'geoPoint', latitude: 37.5, longitude: 127 }, { geoPointValue: { latitude: 37.5, longitude: 127 } }],
      [{ $fx: 'documentReference', path: 'users/u1' }, { referenceValue: `${DB}/documents/users/u1` }],
      [{ $fx: 'collectionReference', path: 'users' }, { stringValue: 'users' }],
      [{ $fx: 'bytes', base64: 'AQID' }, { bytesValue: 'AQID' }],
      [
        { $fx: 'vector', values: [0.5, 1] },
        {
          mapValue: {
            fields: {
              __type__: { stringValue: '__vector__' },
              value: { arrayValue: { values: [{ doubleValue: 0.5 }, { doubleValue: 1 }] } },
            },
          },
        },
      ],
      [{ $fx: 'function', name: 'run' }, { stringValue: '[Function run]' }],
      [{ $fx: 'symbol', description: 'k' }, { stringValue: 'Symbol(k)' }],
      [{ $fx: 'circular' }, { stringValue: '[Circular]' }],
      [
        { $fx: 'object', className: 'Money', value: { amount: 3 } },
        { mapValue: { fields: { amount: { integerValue: '3' } } } },
      ],
      // Numbers that JSON does not have are text, as on the wire. Kept as numbers they would become null in the file.
      [Number.NaN, { doubleValue: 'NaN' }],
      [Number.NEGATIVE_INFINITY, { doubleValue: '-Infinity' }],
      [{ $fx: 'label', text: 'Query(users)' }, { stringValue: 'Query(users)' }],
      [
        {
          $fx: 'map',
          entries: [
            ['1', 'a'],
            ['1', 'b'],
          ],
        },
        { mapValue: { fields: { 1: { stringValue: 'a' }, '1 (2)': { stringValue: 'b' } } } },
      ],
      [{ $fx: 'aggregate', data: { count: 7 } }, { mapValue: { fields: { count: { integerValue: '7' } } } }],
    ]

    for (const [value, expected] of cases) {
      expect(valueObjOf(value, DB)).toEqual(expected)
    }
  })
})

describe('wireTimestamp', () => {
  it('decimal places are 0, 3, 6 or 9, following the rules of proto3 JSON', () => {
    expect(wireTimestamp(1765756800, 0)).toBe('2025-12-15T00:00:00Z')
    expect(wireTimestamp(1765756800, 120_000_000)).toBe('2025-12-15T00:00:00.120Z')
    expect(wireTimestamp(1765756800, 123_456_000)).toBe('2025-12-15T00:00:00.123456Z')
    expect(wireTimestamp(1765756800, 123_456_789)).toBe('2025-12-15T00:00:00.123456789Z')
    expect(wireTimestamp(-1, 500_000_000)).toBe('1969-12-31T23:59:59.500Z')
  })
})

describe('jsEntity', () => {
  it('for documents of one collection `Document ID` is the ID and fields are alphabetical, with value formats applied', () => {
    const rows = jsResultRows(
      [doc('orders/o1', { z: 1, a: { $fx: 'timestamp', seconds: 1765756800, nanoseconds: 0, iso: '' } })],
      DB,
    )

    expect(rows).not.toBeNull()

    const entity = jsEntity(must(rows?.results[0]), must(rows), { ...DEFAULT_VALUE_FORMATS, timestamp: 'unixMillis' })

    expect(Object.keys(entity)).toEqual(['Document ID', 'a', 'z'])
    expect(entity).toEqual({ 'Document ID': 'o1', a: 1765756800000, z: 1 })
  })

  it('for several collections `Document ID` is the full path with a leading slash', () => {
    const rows = jsResultRows([doc('a/1/b/x', {}), doc('c/2/b/y', {})], DB)

    expect(rows?.results.map((result) => jsEntity(result, rows))).toEqual([
      { 'Document ID': '/a/1/b/x' },
      { 'Document ID': '/c/2/b/y' },
    ])
  })

  it('a field called `Document ID` does not overwrite the ID of the document', () => {
    const rows = must(jsResultRows([doc('c/real1', { 'Document ID': 'clash', 'Document ID (2)': 'two', n: 1 })], DB))

    expect(jsColumns(rows)).toEqual(['Document ID', 'Document ID (3)', 'Document ID (2)', 'n'])
    expect(jsEntity(must(rows.results[0]), rows)).toEqual({
      'Document ID': 'real1',
      'Document ID (3)': 'clash',
      'Document ID (2)': 'two',
      n: 1,
    })
  })

  it('a document of another database has its full name when databases are mixed, as in the table on the screen', () => {
    const other = 'projects/firexport-test/databases/other'
    const rows = must(
      jsResultRows([doc('users/u1', {}), { ...(doc('users/u1', {}) as object), database: other } as JsValue], DB),
    )

    expect(rows.results.map((result) => jsEntity(result, rows)['Document ID'])).toEqual([
      '/users/u1',
      `${other}/documents/users/u1`,
    ])
  })

  it('object rows have no `Document ID` and keep the order of the keys', () => {
    const rows = jsResultRows([{ total: 3, customer: 'kim' }], DB)

    expect(Object.keys(jsEntity(must(rows?.results[0]), must(rows)))).toEqual(['total', 'customer'])
  })
})

describe('jsColumns · chartTableOf', () => {
  it('CSV columns are `Document ID` and the fields for documents, and the keys for objects', () => {
    expect(jsColumns({ isDocuments: true, columns: ['a', 'b'] })).toEqual(['Document ID', 'a', 'b'])
    expect(jsColumns({ isDocuments: false, columns: ['customer', 'total'] })).toEqual(['customer', 'total'])
  })

  it('chart rows are the name, fields and two times, with no value cut off', () => {
    const rows = jsResultRows([doc('orders/o1', { n: 1 }, { create: '2026-12-15T00:00:00Z' })], DB)

    expect(chartTableOf(rows)).toEqual({
      rows: [
        {
          name: `${DB}/documents/orders/o1`,
          fields: { n: { integerValue: '1' } },
          createTime: '2026-12-15T00:00:00Z',
          updateTime: null,
          cut: 0,
        },
      ],
      columns: ['n'],
      isDocuments: true,
      collection: 'orders',
    })
    expect(chartTableOf(null)).toEqual({ rows: [], columns: [], isDocuments: false, collection: null })
  })
})
