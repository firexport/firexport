import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { PipelineResult, PipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { parsePipelineResponse } from '../entrypoints/app.content/firestore/pipeline'
import {
  collectionsOfRun,
  fieldsBySource,
  fieldsOfRun,
  valueTypeOf,
} from '../entrypoints/app.content/firestore/pipelineFields'
import type { FieldInfo } from '../entrypoints/app.content/firestore/pipelineFields'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// **This is a regression test.** It covers the field options and type guesses of the query editor builder, and the
// collection paths seen in the results (firestore/pipelineFields.ts, 2026-09-25). It is the specification of new
// behavior.
//
// The expectations come from real responses: `test/fixtures/execute-pipeline/` (2026-09-24, the seed data of
// `firexport-test`: `fx_types`, `fx_paging` and one aggregation on Native `enerprise-mode`, `fx_bson` on Mongo
// `enter-mongo`). They are turned into results by `parsePipelineResponse`, the same as at run time. Of what was
// measured that day, this file relies on:
//  - The `name` of a result is `projects/{p}/databases/{db}/documents/{path}`, and aggregation results have none.
//  - The name of a Mongo result is `…/documents/fx_bson/__oid66f2…__`, `_id` comes as the field `__id__`, and BSON
//    types come as maps with a single reserved key (`__oid__`, `__int__`, `__decimal128__` …).
//  - The 120 results of `fx_paging` came as two partial responses (112 + 8), and fields are collected from both chunks.
//
// **What this does not prove:** whether the console keeps responding in this shape (Google's contract), and the result
// names of subcollections and collection groups. There are no real fixtures for those, so those cases are synthetic.

type Capture = 'native-fx-types' | 'native-fx-paging-two-chunks' | 'mongo-fx-bson' | 'native-aggregate'

function captured(name: Capture, isMongo: boolean): PipelineRun {
  const text = readFileSync(new URL(`./fixtures/execute-pipeline/${name}.response.json`, import.meta.url), 'utf8')
  const parsed = parsePipelineResponse(text)

  if (parsed === null) {
    throw new Error(`unreadable fixture: ${name}`)
  }

  return {
    database: `projects/firexport-test/databases/${isMongo ? 'enter-mongo' : 'enerprise-mode'}`,
    ok: true,
    isMongo,
    stages: [isMongo ? 'iql' : 'collection'],
    results: parsed.results,
    chunkSizes: parsed.chunkSizes,
  }
}

function syntheticRun(results: PipelineResult[], isMongo = false): PipelineRun {
  return {
    database: 'projects/p/databases/d',
    ok: true,
    isMongo,
    stages: [isMongo ? 'iql' : 'collection'],
    results,
    chunkSizes: [results.length],
  }
}

function doc(path: string, fields: { [key: string]: ValueObj }): PipelineResult {
  return { name: `projects/p/databases/d/documents/${path}`, fields }
}

function names(fields: FieldInfo[]): string[] {
  return fields.map((field) => field.name)
}

describe('fieldsOfRun: real Native data (fx_types)', () => {
  const run = captured('native-fx-types', false)

  // INFO: in fx_types the type of `v` differs per document (t01~t22), so `v` is null. `v.a` is a string in t20 and a
  // map in t22, so null. `v.a.b.c` (t22) is over three segments and is left out. `v` of t19 is an array of maps, so it
  // is not expanded.
  const expected: FieldInfo[] = [
    { name: 'f_array', type: null },
    { name: 'f_bool', type: 'boolean' },
    { name: 'f_bytes', type: null },
    { name: 'f_double', type: 'number' },
    { name: 'f_geo', type: null },
    { name: 'f_int', type: 'number' },
    { name: 'f_map', type: null },
    { name: 'f_map.k', type: 'string' },
    { name: 'f_null', type: 'null' },
    { name: 'f_ref', type: null },
    { name: 'f_string', type: 'string' },
    { name: 'f_ts', type: 'timestamp' },
    { name: 'v', type: null },
    { name: 'v.a', type: null },
    { name: 'v.a.b', type: null },
    { name: 'v.b', type: 'number' },
  ]

  it('collection source: top-level keys and paths inside maps (up to three segments), in name order, with a type only when it is the same in every result', () => {
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_types' }, 'native')).toEqual(expected)
  })

  it('a path as typed in the form (slashes at the ends, spaces) is the same source', () => {
    expect(fieldsOfRun(run, { kind: 'collection', path: ' /fx_types/ ' }, 'native')).toEqual(expected)
  })

  it('a collection group and the whole database get the same result too', () => {
    expect(fieldsOfRun(run, { kind: 'collection_group', path: 'fx_types' }, 'native')).toEqual(expected)
    expect(fieldsOfRun(run, { kind: 'database', path: '' }, 'native')).toEqual(expected)
  })

  it('gives nothing for the source of another collection: does not suggest fields of another collection', () => {
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_basic' }, 'native')).toEqual([])
    expect(fieldsOfRun(run, { kind: 'collection', path: '' }, 'native')).toEqual([])
    expect(fieldsOfRun(run, { kind: 'collection_group', path: 'fx_basic' }, 'native')).toEqual([])
  })
})

describe('fieldsOfRun: real Native data (split response, aggregation)', () => {
  it('looks at the results of both partial responses (112 + 8)', () => {
    const run = captured('native-fx-paging-two-chunks', false)

    expect(run.chunkSizes).toEqual([112, 8])
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_paging' }, 'native')).toEqual([
      { name: 'label', type: 'string' },
      { name: 'n', type: 'number' },
      { name: 'page', type: 'number' },
    ])
  })

  it('aggregation results (without a name) belong to no source: their columns are aliases of the summary', () => {
    const run = captured('native-aggregate', false)

    expect(run.results?.every((result) => result.name === null)).toBe(true)
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_basic' }, 'native')).toEqual([])
    expect(fieldsOfRun(run, { kind: 'database', path: '' }, 'native')).toEqual([])
  })
})

describe('fieldsOfRun: real Mongo data (fx_bson)', () => {
  const run = captured('mongo-fx-bson', true)

  it('reads `__id__` as `_id`, and a map with a single reserved key as one BSON value that is not expanded', () => {
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_bson' }, 'mongo')).toEqual([
      { name: '_id', type: 'object_id' },
      { name: 'arr', type: null },
      { name: 'b', type: 'boolean' },
      { name: 'bin', type: null },
      { name: 'd', type: 'timestamp' },
      { name: 'dbl', type: 'number' },
      { name: 'dec', type: 'number' },
      { name: 'i32', type: 'number' },
      { name: 'i64', type: 'number' },
      { name: 'm', type: null },
      { name: 'm.x', type: null },
      { name: 'm.x.y', type: 'number' },
      { name: 'mn', type: null },
      { name: 'mx', type: null },
      { name: 'nul', type: 'null' },
      { name: 'oid', type: 'object_id' },
      { name: 're', type: null },
      { name: 's', type: 'string' },
      { name: 'ts', type: null },
      { name: 'uuid', type: null },
    ])
  })

  it('[] for another collection: the collection is the segment of the name after `documents/`', () => {
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_other' }, 'mongo')).toEqual([])
    expect(fieldsOfRun(run, { kind: 'collection', path: '__oid66f2a1b2c3d4e5f607182930__' }, 'mongo')).toEqual([])
  })

  it('the same results read as Native have reserved keys as ordinary maps: the dialect decides the rule', () => {
    const fields = fieldsOfRun(run, { kind: 'collection', path: 'fx_bson' }, 'native')

    expect(names(fields)).toContain('__id__')
    expect(names(fields)).toContain('oid.__oid__')
    expect(fields.find((field) => field.name === 'oid')?.type).toBeNull()
  })
})

describe('fieldsOfRun: telling sources apart (synthetic: subcollections)', () => {
  const run = syntheticRun([
    doc('fx_parent/pa/fx_group/pa_g1', { g: { integerValue: '1' } }),
    doc('fx_other/ob/fx_group/ob_g1', { h: { stringValue: 'x' } }),
    doc('fx_group/top', { top: { booleanValue: true } }),
    doc('fx_parent/pa', { p: { stringValue: 'parent' } }),
  ])

  it('collection requires the full path of the parent collection to be the same', () => {
    expect(names(fieldsOfRun(run, { kind: 'collection', path: 'fx_parent/pa/fx_group' }, 'native'))).toEqual(['g'])
    expect(names(fieldsOfRun(run, { kind: 'collection', path: 'fx_group' }, 'native'))).toEqual(['top'])
    expect(names(fieldsOfRun(run, { kind: 'collection', path: 'fx_parent' }, 'native'))).toEqual(['p'])
  })

  it('collection_group looks only at the last ID of the parent collection', () => {
    expect(names(fieldsOfRun(run, { kind: 'collection_group', path: 'fx_group' }, 'native'))).toEqual(['g', 'h', 'top'])
    expect(fieldsOfRun(run, { kind: 'collection_group', path: 'fx_parent/pa/fx_group' }, 'native')).toEqual([])
  })

  it('database takes everything that is a document', () => {
    expect(names(fieldsOfRun(run, { kind: 'database', path: 'ignored' }, 'native'))).toEqual(['g', 'h', 'p', 'top'])
  })
})

describe('fieldsOfRun: merging types, and keys to leave out', () => {
  it('null when the type differs between results, otherwise that type (integer and double are both number)', () => {
    const run = syntheticRun([
      doc('c/1', { mixed: { integerValue: '1' }, num: { integerValue: '1' }, sometimes: { stringValue: 'a' } }),
      doc('c/2', { mixed: { stringValue: '1' }, num: { doubleValue: 2.5 } }),
      doc('c/3', { mixed: { integerValue: '3' }, num: { integerValue: '-7' } }),
    ])

    expect(fieldsOfRun(run, { kind: 'collection', path: 'c' }, 'native')).toEqual([
      { name: 'mixed', type: null },
      { name: 'num', type: 'number' },
      { name: 'sometimes', type: 'string' },
    ])
  })

  it('a null value among the others also means the type differs: no guess is made', () => {
    const run = syntheticRun([doc('c/1', { x: { stringValue: 'a' } }), doc('c/2', { x: { nullValue: null } })])

    expect(fieldsOfRun(run, { kind: 'collection', path: 'c' }, 'native')).toEqual([{ name: 'x', type: null }])
  })

  it('leaves out keys with a dot in the name and empty keys: they would be read as a nested path and filter another field', () => {
    const run = syntheticRun([
      doc('c/1', {
        'a.b': { stringValue: 'literal dot' },
        '': { stringValue: 'empty' },
        m: { mapValue: { fields: { 'x.y': { stringValue: 'z' }, ok: { stringValue: 'k' } } } },
      }),
    ])

    expect(names(fieldsOfRun(run, { kind: 'collection', path: 'c' }, 'native'))).toEqual(['m', 'm.ok'])
  })

  it('does not expand arrays, and an empty map is just that one field', () => {
    const run = syntheticRun([
      doc('c/1', {
        arr: { arrayValue: { values: [{ mapValue: { fields: { k: { stringValue: 'v' } } } }] } },
        empty: { mapValue: {} },
      }),
    ])

    expect(fieldsOfRun(run, { kind: 'collection', path: 'c' }, 'native')).toEqual([
      { name: 'arr', type: null },
      { name: 'empty', type: null },
    ])
  })

  it('skips a value that is not an object, so that the builder does not crash while drawing', () => {
    const run = syntheticRun([doc('c/1', { bad: null as unknown as ValueObj, ok: { booleanValue: false } })])

    expect(fieldsOfRun(run, { kind: 'collection', path: 'c' }, 'native')).toEqual([{ name: 'ok', type: 'boolean' }])
  })

  it('[] for a run whose results could not be read (null) and for 0 results', () => {
    expect(
      fieldsOfRun({ ...syntheticRun([]), ok: false, results: null }, { kind: 'database', path: '' }, 'native'),
    ).toEqual([])
    expect(fieldsOfRun(syntheticRun([]), { kind: 'database', path: '' }, 'native')).toEqual([])
  })

  it('`__id__` of Mongo is `_id` only at the top level', () => {
    const run = syntheticRun(
      [
        doc('c/abc', {
          __id__: { stringValue: 'abc' },
          nested: { mapValue: { fields: { __id__: { stringValue: 'inner' } } } },
        }),
      ],
      true,
    )

    expect(fieldsOfRun(run, { kind: 'collection', path: 'c' }, 'mongo')).toEqual([
      { name: '_id', type: 'string' },
      { name: 'nested', type: null },
      { name: 'nested.__id__', type: 'string' },
    ])
  })
})

describe('collectionsOfRun: the options of the source field', () => {
  it('real Native data: the one root collection of the result documents (duplicates become one), and no IDs because there are no subcollections', () => {
    expect(collectionsOfRun(captured('native-fx-types', false), 'native')).toEqual({ paths: ['fx_types'], ids: [] })
    expect(collectionsOfRun(captured('native-fx-paging-two-chunks', false), 'native')).toEqual({
      paths: ['fx_paging'],
      ids: [],
    })
  })

  it('real Mongo data: the collection name (the segment after `documents/`), while the document ID segment is not a collection', () => {
    expect(collectionsOfRun(captured('mongo-fx-bson', true), 'mongo')).toEqual({ paths: ['fx_bson'], ids: [] })
  })

  it('empty for aggregation results (without a name) and runs that could not be read: a summary alias is not a collection', () => {
    expect(collectionsOfRun(captured('native-aggregate', false), 'native')).toEqual({ paths: [], ids: [] })
    expect(collectionsOfRun({ ...syntheticRun([]), ok: false, results: null }, 'native')).toEqual({
      paths: [],
      ids: [],
    })
  })

  it('synthetic: a subcollection gives its root collection and its own ID, not its full path, in result order, and skips what is not a document name', () => {
    const run = syntheticRun([
      doc('fx_parent/pa/fx_group/pa_g1', {}),
      doc('fx_group/top', {}),
      doc('fx_parent/pa/fx_group/pa_g2', {}),
      doc('fx_parent/pa', {}),
      { name: 'projects/p/databases/d', fields: {} },
      { name: 'projects/p/databases/d/documents/lonely', fields: {} },
    ])

    expect(collectionsOfRun(run, 'native')).toEqual({ paths: ['fx_parent', 'fx_group'], ids: ['fx_group'] })
    expect(collectionsOfRun(run, 'mongo')).toEqual({ paths: ['fx_parent', 'fx_group'], ids: [] })
  })

  it('synthetic: 100 collection group results (a different path per parent document) do not swell the options to 100', () => {
    const run = syntheticRun(Array.from({ length: 100 }, (_, index) => doc(`users/u${index}/orders/o${index}`, {})))

    expect(collectionsOfRun(run, 'native')).toEqual({ paths: ['users'], ids: ['orders'] })
  })
})

describe('fieldsBySource: per source the run read (for learning from runs made while the builder was closed)', () => {
  const run = syntheticRun([
    doc('fx_parent/pa/fx_group/pa_g1', { g: { integerValue: '1' } }),
    doc('fx_group/top', { top: { booleanValue: true } }),
    doc('fx_parent/pa', { p: { stringValue: 'parent' } }),
    { name: null, fields: { count: { integerValue: '3' } } },
  ])

  function bySource(target: PipelineRun, dialect: 'native' | 'mongo') {
    return fieldsBySource(target, dialect).map(({ source, fields }) => [`${source.kind}:${source.path}`, names(fields)])
  }

  it('Native: the root collection, the ID of the parent collection (collection group) and the whole database, without the full path of a subcollection, in order of first appearance', () => {
    expect(bySource(run, 'native')).toEqual([
      ['collection_group:fx_group', ['g', 'top']],
      ['database:', ['g', 'p', 'top']],
      ['collection:fx_group', ['top']],
      ['collection:fx_parent', ['p']],
      ['collection_group:fx_parent', ['p']],
    ])
  })

  it('the same as fieldsOfRun for each source', () => {
    for (const { source, fields } of fieldsBySource(run, 'native')) {
      expect(fields).toEqual(fieldsOfRun(run, source, 'native'))
    }
  })

  it('Mongo: only the collection (the segment after `documents/`), and the real fx_bson is the same as fieldsOfRun', () => {
    const bson = captured('mongo-fx-bson', true)
    const [only, ...rest] = fieldsBySource(bson, 'mongo')

    expect(rest).toEqual([])
    expect(only?.source).toEqual({ kind: 'collection', path: 'fx_bson' })
    expect(only?.fields).toEqual(fieldsOfRun(bson, { kind: 'collection', path: 'fx_bson' }, 'mongo'))
  })

  it('aggregation results (without a name), runs that could not be read and 0 results have no source', () => {
    expect(fieldsBySource(captured('native-aggregate', false), 'native')).toEqual([])
    expect(fieldsBySource({ ...syntheticRun([]), ok: false, results: null }, 'native')).toEqual([])
    expect(fieldsBySource(syntheticRun([]), 'native')).toEqual([])
  })

  it('100 collection group results (a different path per parent document) do not swell the sources to 100', () => {
    const many = syntheticRun(
      Array.from({ length: 100 }, (_, index) => doc(`users/u${index}/orders/o${index}`, { n: { integerValue: '1' } })),
    )

    expect(bySource(many, 'native')).toEqual([
      ['collection_group:orders', ['n']],
      ['database:', ['n']],
    ])
  })
})

describe('valueTypeOf', () => {
  it.each([
    [{ stringValue: '' }, 'string'],
    [{ integerValue: '0' }, 'number'],
    [{ integerValue: '9007199254740993' }, 'number'],
    [{ doubleValue: 0 }, 'number'],
    [{ booleanValue: false }, 'boolean'],
    [{ nullValue: null }, 'null'],
    [{ timestampValue: '2026-01-02T03:04:05Z' }, 'timestamp'],
    [{ referenceValue: 'projects/p/databases/d/documents/a/b' }, null],
    [{ geoPointValue: {} }, null],
    [{ bytesValue: 'AAEC' }, null],
    [{ arrayValue: { values: [{ integerValue: '1' }] } }, null],
    [{ mapValue: { fields: { k: { stringValue: 'v' } } } }, null],
    [{ mapValue: { fields: { __oid__: { stringValue: '66f2a1b2c3d4e5f607182931' } } } }, null],
    [{}, null],
  ] as [ValueObj, string | null][])('Native %j → %s', (value, expected) => {
    expect(valueTypeOf(value, false)).toBe(expected)
  })

  it.each([
    [{ stringValue: 'str' }, 'string'],
    [{ integerValue: '9007199254740993' }, 'number'],
    [{ doubleValue: 1.5 }, 'number'],
    [{ timestampValue: '2026-09-24T01:02:03.456Z' }, 'timestamp'],
    [{ mapValue: { fields: { __oid__: { stringValue: '66f2a1b2c3d4e5f607182931' } } } }, 'object_id'],
    [{ mapValue: { fields: { __int__: { integerValue: '7' } } } }, 'number'],
    [{ mapValue: { fields: { __decimal128__: { stringValue: '12.345' } } } }, 'number'],
    [{ mapValue: { fields: { __binary__: { bytesValue: 'BDskEQHiu0JVjK9BNsVmqWI=' } } } }, null],
    [{ mapValue: { fields: { __min__: { nullValue: null } } } }, null],
    [{ bytesValue: 'AAEC' }, null],
    // INFO: it is not a BSON value if the inner shape does not match (the same rule as specialValue in mongo.ts).
    [{ mapValue: { fields: { __oid__: { integerValue: '1' } } } }, null],
    [{ mapValue: { fields: { __int__: { stringValue: '7' } } } }, null],
    // INFO: with two keys it is an ordinary map. It may be a subdocument in which the user has a field called
    // `__oid__`.
    [{ mapValue: { fields: { __oid__: { stringValue: 'x' }, other: { stringValue: 'y' } } } }, null],
  ] as [ValueObj, string | null][])('Mongo %j → %s', (value, expected) => {
    expect(valueTypeOf(value, true)).toBe(expected)
  })
})
