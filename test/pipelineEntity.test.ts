import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import { mongoValue } from '../entrypoints/app.content/firestore/mongo'
import { parsePipelineResponse } from '../entrypoints/app.content/firestore/pipeline'
import type { PipelineResult } from '../entrypoints/app.content/firestore/pipeline'
import { pipelineColumns, pipelineEntity, withAllColumns } from '../entrypoints/app.content/firestore/pipelineEntity'
import { documentPathOfKey } from '../entrypoints/app.content/firestore/util'
import { valueObjToValue } from '../entrypoints/app.content/firestore/value'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// This is a regression test (2026-09-24, the query editor of Firestore Enterprise), not a characterization test. It
// asserts the rules by which one editor result becomes a row of the file (see the header comment of pipelineEntity.ts):
//  - The first column says which result it is. For a Native document it is `Document ID` (the full path with a leading
//    slash, as the console draws it), for Mongo it is `_id` (from `__id__` of the result, which does not remain as a
//    field), and results without a name, such as aggregation results, have none.
//  - After it come the fields in name order, as the console table draws them (measured: `f_array … f_ts, v` for
//    `fx_types`, `__id, arr, b, …` for Mongo).
//  - Values go through valueObjToValue for Native, **the same** as advanced in the query builder, and through
//    mongoValue (ejson | plain) for Mongo.
//  - If converting a cell throws, **only that cell** stays in its wire shape. Dropping the row would put the row count
//    of the file out of step with the number of results the console showed.
//  - `createTime` and `updateTime` are not included: they are not in the table, and Mongo results do not have them at
//    all.
//
// The input is **real data**: the response bodies of the `documents:executePipeline` calls made by the console's query
// editor on 2026-09-24, on the Native database `enerprise-mode` and the MongoDB-compatible database `enter-mongo` of
// `firexport-test`, captured as they were (Chrome 153, Korean console; test/fixtures/execute-pipeline/). They are
// turned into results by parsePipelineResponse, the same as at run time.
//
// An int64 over 2^53 keeps its original digits, as in the query builder. Until 2026-10-09 its loss of precision was the
// only 'known bug' here, inherited with the same value as in the query builder.

type FixtureName = 'native-fx-types' | 'native-fx-paging-two-chunks' | 'native-aggregate' | 'mongo-fx-bson'

function readFixture(name: FixtureName): string {
  return readFileSync(new URL(`./fixtures/execute-pipeline/${name}.response.json`, import.meta.url), 'utf8')
}

/** Gets the results the same way as the runtime (parsePipelineResponse). */
function loadResults(name: FixtureName): PipelineResult[] {
  const parsed = parsePipelineResponse(readFixture(name))

  if (parsed === null) {
    throw new Error(`could not read ${name}.response.json`)
  }

  return parsed.results
}

function resultNamed(results: PipelineResult[], id: string): PipelineResult {
  const result = results.find((each) => each.name?.endsWith(`/${id}`))

  if (!result) {
    throw new Error(`the results have no ${id}`)
  }

  return result
}

const NATIVE = { isMongo: false, mongoMode: 'plain' } as const

const TYPES = loadResults('native-fx-types')
const AGGREGATE = loadResults('native-aggregate')
const BSON = loadResults('mongo-fx-bson')

/**
 * The fields of the Mongo result in name order (without `__id__`). The same as `__id, arr, b, bin, …` in the console
 * table.
 */
const MONGO_FIELDS = [
  'arr',
  'b',
  'bin',
  'd',
  'dbl',
  'dec',
  'i32',
  'i64',
  'm',
  'mn',
  'mx',
  'nul',
  'oid',
  're',
  's',
  'ts',
  'uuid',
]

const TYPES_FIELDS = [
  'f_array',
  'f_bool',
  'f_bytes',
  'f_double',
  'f_geo',
  'f_int',
  'f_map',
  'f_null',
  'f_ref',
  'f_string',
  'f_ts',
]

describe('pipelineEntity: Native results (native-fx-types, enerprise-mode)', () => {
  it('Document ID comes first, as the full path with a leading slash, followed by the fields in name order', () => {
    const entity = pipelineEntity(resultNamed(TYPES, 't23_all_in_one'), NATIVE)

    expect(Object.keys(entity)).toEqual(['Document ID', ...TYPES_FIELDS])
    expect(entity['Document ID']).toBe('/fx_types/t23_all_in_one')
  })

  it('pins the one document t23_all_in_one literally', () => {
    expect(pipelineEntity(resultNamed(TYPES, 't23_all_in_one'), NATIVE)).toEqual({
      'Document ID': '/fx_types/t23_all_in_one',
      f_array: [1, 2],
      f_bool: false,
      f_bytes: 'AAEC',
      f_double: 1.5,
      // The real wire sends the origin as `{}`. It is filled in with 0, as advanced in the query builder does.
      f_geo: { latitude: 0, longitude: 0 },
      f_int: 1,
      f_map: { k: 'v' },
      f_null: null,
      f_ref: 'projects/firexport-test/databases/enerprise-mode/documents/fx_basic/b2',
      f_string: 'all',
      f_ts: '2026-01-02T03:04:05Z',
    })
  })

  it('all 23: the values are valueObjToValue, the same as advanced in the query builder', () => {
    // With two copies, fixing only one of them would export the same document with different values from the query
    // builder and the editor (see the header comment of value.ts).
    expect(TYPES).toHaveLength(23)

    for (const result of TYPES) {
      const expected: { [key: string]: unknown } = { 'Document ID': `/fx_types/${result.name?.split('/').pop()}` }

      for (const key of Object.keys(result.fields).sort()) {
        expected[key] = valueObjToValue(result.fields[key] as ValueObj)
      }

      const entity = pipelineEntity(result, NATIVE)

      expect(entity).toEqual(expected)
      expect(Object.keys(entity)).toEqual(Object.keys(expected))
    }
  })

  it('an int64 over 2^53 keeps its original digits, as in the query builder (9007199254740993)', () => {
    // Before 2026-10-09 this was pinned to 9007199254740992 as a known bug. That it is **the same** function as in the
    // query builder (valueObjToValue) stays pinned.
    const result = resultNamed(TYPES, 't07_int_big')

    expect(result.fields.v).toEqual({ integerValue: '9007199254740993' })
    expect(JSON.stringify(pipelineEntity(result, NATIVE))).toBe(
      '{"Document ID":"/fx_types/t07_int_big","v":9007199254740993}',
    )
  })

  it('mongoMode means nothing for Native: passing ejson gives the same row', () => {
    for (const result of TYPES) {
      expect(pipelineEntity(result, { isMongo: false, mongoMode: 'ejson' })).toEqual(pipelineEntity(result, NATIVE))
    }
  })

  it('the keys of a row are in one order, by name, even when the wire orders the fields differently per result (native-fx-paging-two-chunks)', () => {
    // In the real data p056 came as n, page, label and p044 as page, n, label.
    const paging = loadResults('native-fx-paging-two-chunks')

    expect(paging).toHaveLength(120)

    for (const result of paging) {
      expect(Object.keys(pipelineEntity(result, NATIVE))).toEqual(['Document ID', 'label', 'n', 'page'])
    }
  })
})

describe('pipelineEntity: aggregation results (native-aggregate)', () => {
  it('a result without a name has no Document ID, only the fields in name order', () => {
    expect(AGGREGATE.map((result) => result.name)).toEqual([null, null])
    expect(AGGREGATE.map((result) => pipelineEntity(result, NATIVE))).toEqual([
      { active: true, n: 3, total: 36 },
      { active: false, n: 3, total: 27 },
    ])

    for (const result of AGGREGATE) {
      expect(Object.keys(pipelineEntity(result, NATIVE))).toEqual(['active', 'n', 'total'])
    }
  })
})

describe('pipelineEntity: Mongo results (mongo-fx-bson, enter-mongo)', () => {
  const [bson] = BSON as [PipelineResult]

  it('_id comes first (from __id__) and __id__ does not remain as a field, followed by the fields in name order', () => {
    for (const mongoMode of ['ejson', 'plain'] as const) {
      const entity = pipelineEntity(bson, { isMongo: true, mongoMode })

      expect(Object.keys(entity)).toEqual(['_id', ...MONGO_FIELDS])
      expect(entity).not.toHaveProperty('__id__')
    }
  })

  it('makes no Document ID even when the result has a name', () => {
    // The real name is `…/documents/fx_bson/__oid66f2a1b2c3d4e5f607182930__`. The only identifying column for Mongo is
    // `_id`.
    expect(bson.name).toBe(
      'projects/firexport-test/databases/enter-mongo/documents/fx_bson/__oid66f2a1b2c3d4e5f607182930__',
    )
    expect(pipelineEntity(bson, { isMongo: true, mongoMode: 'plain' })).not.toHaveProperty('Document ID')
  })

  it('ejson: _id is {$oid} and every cell is mongoValue(ejson)', () => {
    const entity = pipelineEntity(bson, { isMongo: true, mongoMode: 'ejson' })

    expect(entity._id).toEqual({ $oid: '66f2a1b2c3d4e5f607182930' })

    for (const key of MONGO_FIELDS) {
      expect(entity[key]).toEqual(mongoValue(bson.fields[key] as ValueObj, 'ejson'))
    }

    expect(entity.oid).toEqual({ $oid: '66f2a1b2c3d4e5f607182931' })
    expect(entity.d).toEqual({ $date: '2026-09-24T01:02:03.456Z' })
    expect(entity.i32).toBe(7)
  })

  it('plain: _id is the hex and every cell is mongoValue(plain)', () => {
    const entity = pipelineEntity(bson, { isMongo: true, mongoMode: 'plain' })

    expect(entity._id).toBe('66f2a1b2c3d4e5f607182930')

    for (const key of MONGO_FIELDS) {
      expect(entity[key]).toEqual(mongoValue(bson.fields[key] as ValueObj, 'plain'))
    }

    expect(entity.uuid).toBe('3b241101-e2bb-4255-8caf-4136c566a962')
    expect(entity.ts).toBe('Timestamp(1727139723, 5)')
  })

  it('an _id that is not an ObjectId is that value as is', () => {
    const result: PipelineResult = { name: null, fields: { __id__: { stringValue: 'abc' }, a: { booleanValue: true } } }

    expect(pipelineEntity(result, { isMongo: true, mongoMode: 'ejson' })).toEqual({ _id: 'abc', a: true })
  })

  it('a result without __id__ (for example left out by a projection) has no _id', () => {
    const result: PipelineResult = { name: null, fields: { b: { stringValue: 'x' }, a: { integerValue: '1' } } }
    const entity = pipelineEntity(result, { isMongo: true, mongoMode: 'plain' })

    expect(entity).toEqual({ a: 1, b: 'x' })
    expect(Object.keys(entity)).toEqual(['a', 'b'])
  })

  it('`__id__` of a Native result is an ordinary field: only Mongo removes it', () => {
    const result: PipelineResult = {
      name: 'projects/p/databases/enerprise-mode/documents/c/d',
      fields: { __id__: { stringValue: 'mine' } },
    }

    expect(pipelineEntity(result, NATIVE)).toEqual({ 'Document ID': '/c/d', __id__: 'mine' })
  })
})

describe('pipelineEntity: cells that throw while being converted', () => {
  // Only that cell stays in its wire shape and the row is not dropped (convertField in pipelineEntity.ts).
  it('Native: a cell of unknown shape stays as its original Value JSON, and the other cells and Document ID are unaffected', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const weird = { fooValue: 1 } as unknown as ValueObj
    const result: PipelineResult = {
      name: 'projects/p/databases/enerprise-mode/documents/c/d',
      fields: { a: { stringValue: 'x' }, bad: weird, c: { integerValue: '2' } },
    }

    expect(pipelineEntity(result, NATIVE)).toEqual({ 'Document ID': '/c/d', a: 'x', bad: { fooValue: 1 }, c: 2 })
  })

  it('Mongo: when there is an unknown shape deep inside, the whole field stays in its wire shape', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const bad = { arrayValue: { values: [{ stringValue: 'a' }, { fooValue: 1 }] } } as unknown as ValueObj
    const result: PipelineResult = {
      name: null,
      fields: {
        __id__: { mapValue: { fields: { __oid__: { stringValue: '66f2a1b2c3d4e5f607182930' } } } },
        bad,
        ok: { mapValue: { fields: { __int__: { integerValue: '7' } } } },
      },
    }

    for (const mongoMode of ['ejson', 'plain'] as const) {
      const entity = pipelineEntity(result, { isMongo: true, mongoMode })

      expect(Object.keys(entity)).toEqual(['_id', 'bad', 'ok'])
      expect(entity.bad).toEqual(bad)
      expect(entity.ok).toBe(7)
    }
  })

  it('Mongo: when __id__ throws, _id stays in its wire shape', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const weird = { fooValue: 1 } as unknown as ValueObj
    const result: PipelineResult = { name: null, fields: { __id__: weird, a: { stringValue: 'x' } } }

    expect(pipelineEntity(result, { isMongo: true, mongoMode: 'ejson' })).toEqual({ _id: { fooValue: 1 }, a: 'x' })
  })
})

describe('pipelineEntity — createTime·updateTime', () => {
  it('the createTime and updateTime that come with real results are not included in the row', () => {
    // The real result objects are put in without parsing. Even with the two times at the top level of the result, the
    // row looks only at name and fields.
    const raw = JSON.parse(readFixture('native-fx-types')) as Array<{
      results: Array<PipelineResult & { createTime: string; updateTime: string }>
    }>
    const results = raw[0]?.results ?? []

    expect(results).toHaveLength(23)

    for (const result of results) {
      expect(result.createTime).toBe('2026-09-24T13:37:24.719366Z')

      const entity = pipelineEntity(result, NATIVE)

      expect(entity).not.toHaveProperty('createTime')
      expect(entity).not.toHaveProperty('updateTime')
    }

    expect(pipelineColumns(results, false)).not.toContain('createTime')
  })

  it('a user field called createTime is a field', () => {
    const result: PipelineResult = {
      name: 'projects/p/databases/enerprise-mode/documents/c/d',
      fields: { createTime: { stringValue: 'mine' } },
    }

    expect(pipelineEntity(result, NATIVE)).toEqual({ 'Document ID': '/c/d', createTime: 'mine' })
  })
})

describe('pipelineColumns', () => {
  it('Native: Document ID first, then the union of the fields of all results in name order', () => {
    expect(pipelineColumns(TYPES, false)).toEqual(['Document ID', ...TYPES_FIELDS, 'v'])
  })

  it('the columns are the same when the results are reversed', () => {
    expect(pipelineColumns([...TYPES].reverse(), false)).toEqual(pipelineColumns(TYPES, false))
  })

  it('a response that came in two chunks gives the columns of all results too (native-fx-paging-two-chunks, 112 + 8)', () => {
    expect(pipelineColumns(loadResults('native-fx-paging-two-chunks'), false)).toEqual([
      'Document ID',
      'label',
      'n',
      'page',
    ])
  })

  it('no identifying column when there are only aggregation results', () => {
    expect(pipelineColumns(AGGREGATE, false)).toEqual(['active', 'n', 'total'])
  })

  it('has a Document ID column when at least one result has a name', () => {
    const named: PipelineResult = {
      name: 'projects/p/databases/enerprise-mode/documents/c/d',
      fields: { z: { stringValue: 'z' } },
    }

    expect(pipelineColumns([...AGGREGATE, named], false)).toEqual(['Document ID', 'active', 'n', 'total', 'z'])
  })

  it('Mongo: _id comes first and __id__ is not a column', () => {
    expect(pipelineColumns(BSON, true)).toEqual(['_id', ...MONGO_FIELDS])
  })

  it('Mongo: no _id column when no result has __id__', () => {
    const result: PipelineResult = { name: null, fields: { b: { stringValue: 'x' }, a: { integerValue: '1' } } }

    expect(pipelineColumns([result], true)).toEqual(['a', 'b'])
  })

  it('no columns when there are no results', () => {
    expect(pipelineColumns([], false)).toEqual([])
    expect(pipelineColumns([], true)).toEqual([])
  })
})

describe('withAllColumns', () => {
  // Used only for CSV: it gives every row every column in the same order even when the fields differ per result
  // (measured: without filling, `v` of `fx_types` slipped in right after `Document ID`).
  const columns = pipelineColumns(TYPES, false)
  const rows = TYPES.map((result) => withAllColumns(pipelineEntity(result, NATIVE), columns))

  it('every row has all columns in column order', () => {
    for (const row of rows) {
      expect(Object.keys(row)).toEqual(columns)
    }
  })

  it('a column the result does not have is an empty string', () => {
    const allInOne = rows.find((row) => row['Document ID'] === '/fx_types/t23_all_in_one')
    const bigInt = rows.find((row) => row['Document ID'] === '/fx_types/t07_int_big')

    expect(allInOne?.v).toBe('')
    expect(bigInt).toEqual({
      'Document ID': '/fx_types/t07_int_big',
      ...Object.fromEntries(TYPES_FIELDS.map((field) => [field, ''])),
      // An int64 over 2^53 keeps its original digits (see 'an int64 over 2^53 keeps its original digits' above).
      // toEqual treats it as equal to an object holding just that text.
      v: { rawJSON: '9007199254740993' },
    })
  })

  it('does not turn a null value into an empty string: a null that is there differs from a missing cell', () => {
    const nullRow = rows.find((row) => row['Document ID'] === '/fx_types/t12_null')
    const allInOne = rows.find((row) => row['Document ID'] === '/fx_types/t23_all_in_one')

    expect(nullRow?.v).toBeNull()
    expect(nullRow?.f_null).toBe('')
    expect(allInOne?.f_null).toBeNull()
  })

  it('keeps falsy values (false, 0, an empty string field) as they are', () => {
    const byId = (id: string) => rows.find((row) => row['Document ID'] === `/fx_types/${id}`)

    expect(byId('t11_bool_false')?.v).toBe(false)
    expect(byId('t05_int_zero')?.v).toBe(0)
    expect(byId('t09_double_zero')?.v).toBe(0)
    expect(byId('t02_string_empty')?.v).toBe('')
  })

  it('aggregation results are filled without an identifying column', () => {
    const aggregateColumns = pipelineColumns(AGGREGATE, false)
    const aggregateRows = AGGREGATE.map((result) => withAllColumns(pipelineEntity(result, NATIVE), aggregateColumns))

    expect(aggregateRows).toEqual([
      { active: true, n: 3, total: 36 },
      { active: false, n: 3, total: 27 },
    ])
  })

  it('Mongo (plain): _id comes first', () => {
    const mongoColumns = pipelineColumns(BSON, true)
    const [row] = BSON.map((result) =>
      withAllColumns(pipelineEntity(result, { isMongo: true, mongoMode: 'plain' }), mongoColumns),
    )

    expect(Object.keys(row ?? {})).toEqual(['_id', ...MONGO_FIELDS])
    expect(row?._id).toBe('66f2a1b2c3d4e5f607182930')
  })

  it('does not change the row passed in', () => {
    const entity = pipelineEntity(resultNamed(TYPES, 't07_int_big'), NATIVE)
    const before = { ...entity }

    withAllColumns(entity, columns)

    expect(entity).toEqual(before)
  })
})

describe('documentPathOfKey', () => {
  it('takes the document path, without a leading slash, out of a document name of the wire', () => {
    expect(documentPathOfKey('projects/p/databases/enerprise-mode/documents/aaa/abc')).toBe('aaa/abc')
    expect(documentPathOfKey('projects/p/databases/(default)/documents/users/u1')).toBe('users/u1')
  })

  it('all names of the real results, Native and Mongo', () => {
    for (const result of TYPES) {
      expect(documentPathOfKey(result.name as string)).toBe(`fx_types/${result.name?.split('/').pop()}`)
    }

    expect(documentPathOfKey(BSON[0]?.name as string)).toBe('fx_bson/__oid66f2a1b2c3d4e5f607182930__')
  })

  it('a `/documents/` inside the path stays part of the path', () => {
    // The first `/documents/` is the end of the root. A collection or document called `documents` after it does not cut
    // the path.
    expect(documentPathOfKey('projects/p/databases/d/documents/a/documents/b')).toBe('a/documents/b')
    expect(documentPathOfKey('projects/p/databases/d/documents/documents/x')).toBe('documents/x')
  })

  it('a document ID with a line break is kept as is', () => {
    expect(documentPathOfKey('projects/p/databases/d/documents/c/a\nb')).toBe('c/a\nb')
  })

  it.each([
    ['does not start with projects/', 'foo/projects/p/databases/d/documents/a'],
    ['has a leading slash', '/projects/p/databases/d/documents/a'],
    ['has no documents segment', 'projects/p/databases/d'],
    ['no slash after documents', 'projects/p/databases/d/documents'],
    ['the path is empty', 'projects/p/databases/d/documents/'],
    ['an empty string', ''],
  ])('%s → null', (_label, key) => {
    expect(documentPathOfKey(key)).toBeNull()
  })

  it('cuts the root by position even when the database or project id is exactly `documents`', () => {
    // Found and fixed on 2026-09-24 while writing this suite: the earlier implementation took the first `/documents/`
    // as the end of the root and returned `documents/a/b`. An id cannot contain `/`, but the id itself can be
    // `documents` (a valid name under the database id rules).
    expect(documentPathOfKey('projects/p/databases/documents/documents/a/b')).toBe('a/b')
    expect(documentPathOfKey('projects/documents/databases/d/documents/a/b')).toBe('a/b')
  })
})
