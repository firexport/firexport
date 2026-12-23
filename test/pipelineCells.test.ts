import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { mongoValue } from '../entrypoints/app.content/firestore/mongo'
import { parsePipelineResponse } from '../entrypoints/app.content/firestore/pipeline'
import type { PipelineResult } from '../entrypoints/app.content/firestore/pipeline'
import { PIPELINE_ROWS_FAILED, readPipelineRows } from '../entrypoints/app.content/firestore/pipelineCells'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// **This is a regression test.** It covers the code that reads **the new run response** of the Enterprise query editor
// (`StreamPipelineRows`; firestore/pipelineCells.ts, 2026-12-14). It does not freeze current behavior: it asserts that
// the responses measured in the real console that day are read correctly.
//
// Measured 2026-12-14 (`firexport-test`, Native DB `enerprise-mode`, MongoDB-compatible DB `enter-mongo`, Chrome 159,
// Korean console):
//  - The console moved editor runs from `executePipeline` to GraphQL on `cloudconsole-pa` (`StreamPipelineRows`).
//  - The response is an array of elements, and `path: ["streamPipelineRows", n]` is the n-th chunk. Chunks are joined
//    **in order of n**: within one element, 1 arrives before 0 (120 results of `fx_paging`). The console table draws
//    every chunk.
//  - The values are not typed Value JSON but **the cells the console table draws** (`rowCells`). The type name is the
//    `tooltip` of the cell.
//  - Long values **arrive truncated**: strings at 500 characters, blobs at 500 bytes, and large arrays are left out
//    entirely. The `metadata` of the result carries `isTruncated` for each such value.
//  - A failed run is a 200 too, with `errors` in the body.
//
// The fixtures (test/fixtures/stream-pipeline-rows/) are the response bodies captured that day. Only the
// `responseContext.eti` value in the head of the response was removed. `native-cells` is 20 documents made for this
// measurement (`zz_cell_probe`), with one cell per type and per length.
//
// What this does not prove: **that the console will keep sending this shape.** All of it is Google's contract.

type Capture =
  | 'native-fx-types'
  | 'native-fx-paging-out-of-order'
  | 'native-cells'
  | 'native-aggregate'
  | 'native-empty'
  | 'native-failed'
  | 'mongo-fx-bson'
  | 'mongo-aggregate'
  | 'mongo-projection'
  | 'mongo-cells'
  | 'mongo-insert'

const NATIVE_DB = 'projects/firexport-test/databases/enerprise-mode'
const MONGO_DB = 'projects/firexport-test/databases/enter-mongo'

function capture(name: Capture): string {
  return readFileSync(new URL(`./fixtures/stream-pipeline-rows/${name}.response.json`, import.meta.url), 'utf8')
}

function read(name: Capture, database = name.startsWith('mongo') ? MONGO_DB : NATIVE_DB) {
  const rows = readPipelineRows(capture(name), database)

  if (rows === null || rows === PIPELINE_ROWS_FAILED) {
    throw new Error(`${name}: ${String(rows)}`)
  }

  return rows
}

/** Document ID → the fields of that result. */
function fieldsById(results: PipelineResult[]): { [id: string]: { [key: string]: ValueObj } } {
  return Object.fromEntries(results.map((result) => [result.name?.split('/').at(-1) ?? '', result.fields]))
}

/**
 * A synthetic response: one document whose cells are put in by hand. `cells` is the JSON **text** that goes into
 * `rowCells` (to preserve the form of the number tokens).
 */
function rowsText(cells: string, document: object = {}): string {
  return JSON.stringify([
    { results: [{ data: { streamPipelineRows: [] }, path: [] }] },
    {
      results: [
        {
          data: {
            documents: [
              {
                name: `${NATIVE_DB}/documents/c/d`,
                createTime: '2026-12-14T09:36:08.123456Z',
                updateTime: '2026-12-14T09:36:08.123456Z',
                columnNames: [],
                rowCells: cells,
                metadata: [],
                ...document,
              },
            ],
            explainStats: null,
          },
          path: ['streamPipelineRows', 0],
        },
      ],
    },
  ])
}

function cell(cells: string, key = 'v', database = NATIVE_DB): ValueObj | undefined {
  const rows = readPipelineRows(rowsText(cells), database)

  if (rows === null || rows === PIPELINE_ROWS_FAILED) {
    throw new Error(String(rows))
  }

  return rows.results[0]?.fields[key]
}

describe('readPipelineRows: the skeleton', () => {
  it('joins chunks in order of their number (real data: within one element, 1 (explanation only) comes before 0 (120 documents))', () => {
    const wire = JSON.parse(capture('native-fx-paging-out-of-order'))
    const paths = wire.flatMap((element: any) => element.results.map((result: any) => result.path))

    expect(paths).toEqual([[], ['streamPipelineRows', 1], ['streamPipelineRows', 0]])

    const { results, explainStats } = read('native-fx-paging-out-of-order')

    expect(results).toHaveLength(120)
    expect(explainStats).toHaveLength(1)
  })

  it('joins three chunks (1 + 6 + 13) in the order they came, which is the order the console table draws', () => {
    const { results } = read('native-cells')

    expect(results).toHaveLength(20)
    expect(results.slice(0, 3).map((result) => result.name?.split('/').at(-1))).toEqual([
      'c07_string_500k',
      'c14_big_containers',
      'c17_nested_deep',
    ])
    expect(results.at(-1)?.name).toBe(`${NATIVE_DB}/documents/zz_cell_probe/c10_geo_precision`)
  })

  it('puts chunks with swapped numbers in number order (synthetic)', () => {
    const piece = (index: number, id: string) => ({
      data: {
        documents: [{ name: `${NATIVE_DB}/documents/c/${id}`, rowCells: '{}', metadata: [] }],
        explainStats: null,
      },
      path: ['streamPipelineRows', index],
    })
    const text = JSON.stringify([
      { results: [{ data: { streamPipelineRows: [] }, path: [] }] },
      { results: [piece(2, 'third'), piece(0, 'first')] },
      { results: [piece(1, 'second')] },
    ])
    const rows = readPipelineRows(text, NATIVE_DB)

    expect(rows).not.toBeNull()
    expect((rows as { results: PipelineResult[] }).results.map((result) => result.name?.split('/').at(-1))).toEqual([
      'first',
      'second',
      'third',
    ])
  })

  it('carries the name and the times verbatim', () => {
    const { results } = read('native-fx-types')
    const result = results.find((item) => item.name?.endsWith('/t04_int'))

    expect(result?.name).toBe(`${NATIVE_DB}/documents/fx_types/t04_int`)
    expect(result?.times).toEqual({
      createTime: '2026-09-24T13:37:24.719366Z',
      updateTime: '2026-09-24T13:37:24.719366Z',
    })
  })

  it('a result that is not a document (aggregation) has a null name and no `times` key: in real data the name is an empty string and the times are 1970', () => {
    const wire = JSON.parse(capture('native-aggregate'))
    const document = wire[1].results[0].data.documents[0]

    expect(document.name).toBe('')
    expect(document.createTime).toBe('1970-01-01T00:00:00Z')

    const { results } = read('native-aggregate')

    expect(results).toEqual([{ name: null, fields: { n: { integerValue: '6' } } }])
    expect(Object.hasOwn(results[0] as object, 'times')).toBe(false)
  })

  it('0 results is an empty result, not null (could not be read), and the explanation still comes', () => {
    const rows = read('native-empty')

    expect(rows.results).toEqual([])
    expect(rows.cutValues).toBe(0)
    expect(rows.explainStats).toHaveLength(1)
  })

  it('an empty document is a result without fields', () => {
    const { results } = read('native-cells')

    expect(fieldsById(results).c20_empty_doc).toEqual({})
  })

  it('an error inside the response makes it a failed run (real data: a 200 that carries `errors`)', () => {
    const wire = JSON.parse(capture('native-failed'))

    expect(wire.at(-1).results.at(-1).errors[0].message).toBe('Unsupported regex syntax.')
    expect(readPipelineRows(capture('native-failed'), NATIVE_DB)).toBe(PIPELINE_ROWS_FAILED)
  })

  it('an `error` on an element makes it a failed run too (synthetic: the common error shape of Google APIs)', () => {
    const text = JSON.stringify([{ error: { code: 400, message: 'x', status: 'INVALID_ARGUMENT' } }])

    expect(readPipelineRows(text, NATIVE_DB)).toBe(PIPELINE_ROWS_FAILED)
  })

  it.each([
    ['not JSON', 'not json'],
    ['an empty string', ''],
    ['not that stream', '[{"results":[{"data":{"other":[]},"path":[]}]}]'],
    ['an empty array', '[]'],
    ['an element is not an object', '[1]'],
    ['results is not an array', '[{"results":{}}]'],
    [
      'the shape of the old response (executePipeline)',
      '[{"results":[{"name":"x","fields":{}}],"executionTime":"2026-09-24T13:42:05Z"}]',
    ],
  ])('a response that cannot be read is null: %s', (_label, text) => {
    expect(readPipelineRows(text, NATIVE_DB)).toBeNull()
  })

  it.each([
    ['rowCells is not a string', { rowCells: {} }],
    ['rowCells is not JSON', { rowCells: '{' }],
    ['rowCells is not an object', { rowCells: '[]' }],
  ])(
    'one unreadable row makes the whole response null: %s (skipping it would put the row count out of step with the console table)',
    (_label, document) => {
      expect(readPipelineRows(rowsText('{}', document), NATIVE_DB)).toBeNull()
    },
  )

  it('null when there is a chunk whose documents is not an array', () => {
    const text = JSON.stringify([
      { results: [{ data: { documents: {}, explainStats: null }, path: ['streamPipelineRows', 0] }] },
    ])

    expect(readPipelineRows(text, NATIVE_DB)).toBeNull()
  })

  it('a field called `__proto__` becomes a key of its own name too and does not touch the prototype', () => {
    const rows = readPipelineRows(
      rowsText('{"__proto__": {"type": "number", "value": 1, "tooltip": "(int64)"}}'),
      NATIVE_DB,
    )
    const fields = (rows as { results: PipelineResult[] }).results[0]?.fields as object

    expect(Object.hasOwn(fields, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(fields)).toBe(Object.prototype)
  })
})

describe('readPipelineRows: Native cells (real fx_types)', () => {
  const fields = fieldsById(read('native-fx-types').results)

  it.each([
    ['t01_string', { stringValue: '보통 문자열' }],
    ['t02_string_empty', { stringValue: '' }],
    ['t04_int', { integerValue: '42' }],
    ['t05_int_zero', { integerValue: '0' }],
    ['t06_int_negative', { integerValue: '-7' }],
    ['t07_int_big', { integerValue: '9007199254740993' }],
    // The seed value is 3.14159. Written as a literal, the linter says to replace it with Math.PI.
    ['t08_double', { doubleValue: Number('3.14159') }],
    ['t09_double_zero', { doubleValue: 0 }],
    ['t10_bool_true', { booleanValue: true }],
    ['t11_bool_false', { booleanValue: false }],
    ['t12_null', { nullValue: null }],
    ['t13_timestamp', { timestampValue: '2026-08-24T04:16:09Z' }],
    ['t14_geopoint', { geoPointValue: { latitude: 37.5665, longitude: 126.978 } }],
    ['t15_reference', { referenceValue: `${NATIVE_DB}/documents/fx_basic/b1` }],
    ['t16_bytes', { bytesValue: 'ZmlyZXhwb3J0' }],
    [
      't17_array_flat',
      { arrayValue: { values: [{ stringValue: 'a' }, { integerValue: '1' }, { booleanValue: true }] } },
    ],
    ['t18_array_empty', { arrayValue: { values: [] } }],
    ['t20_map', { mapValue: { fields: { a: { stringValue: 'x' }, b: { integerValue: '2' } } } }],
    ['t21_map_empty', { mapValue: { fields: {} } }],
  ])('%s', (id, expected) => {
    expect(fields[id]?.v).toEqual(expected)
  })

  it('a long string (up to 500 characters) comes whole', () => {
    expect(fields.t03_string_long?.v?.stringValue).toBe('가'.repeat(300))
  })

  it('unpacks maps and arrays all the way down', () => {
    expect(fields.t22_map_deep?.v).toEqual({
      mapValue: {
        fields: { a: { mapValue: { fields: { b: { mapValue: { fields: { c: { stringValue: 'deep' } } } } } } } },
      },
    })
    expect(fields.t19_array_of_maps?.v).toEqual({
      arrayValue: {
        values: [
          {
            mapValue: {
              fields: {
                k: { stringValue: 'nested' },
                n: { arrayValue: { values: [{ integerValue: '1' }, { integerValue: '2' }] } },
              },
            },
          },
        ],
      },
    })
  })

  it('gives the same Value JSON as the old response (executePipeline), for every document unchanged since then', () => {
    const before = parsePipelineResponse(
      readFileSync(new URL('./fixtures/execute-pipeline/native-fx-types.response.json', import.meta.url), 'utf8'),
    )
    const old = fieldsById(before?.results ?? [])
    // A document whose seed values were changed by hand after 2026-09-24. The other 22 are as they were.
    const edited = ['t23_all_in_one']
    // For an empty map or an empty array the wire omits `fields` or `values`. It is the same value.
    const normalize = (value: ValueObj | undefined) =>
      JSON.stringify(value)
        .replace('{"mapValue":{}}', '{"mapValue":{"fields":{}}}')
        .replace('{"arrayValue":{}}', '{"arrayValue":{"values":[]}}')
    const sorted = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(sorted)
        : value !== null && typeof value === 'object'
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, sorted((value as { [key: string]: unknown })[key])]),
            )
          : value

    const ids = Object.keys(old).filter((id) => !edited.includes(id))

    expect(ids).toHaveLength(22)

    for (const id of ids) {
      expect(sorted(JSON.parse(normalize(fields[id]?.v))), id).toEqual(sorted(JSON.parse(normalize(old[id]?.v))))
    }
  })
})

describe('readPipelineRows: by type and by length (real zz_cell_probe)', () => {
  const rows = read('native-cells')
  const fields = fieldsById(rows.results)

  it('strips only the surrounding quotes from strings, because the console does not escape', () => {
    expect(fields.c15_string_looks).toEqual({
      json_like: { stringValue: '{"a": 1}' },
      ref_like: { stringValue: '.../fx_basic/b2' },
      geo_like: { stringValue: '[45.45° N, 45.45° E]' },
      null_like: { stringValue: 'null' },
      ts_like: { stringValue: '2026-05-06T08:05:06Z' },
      oid_like: { stringValue: "ObjectId('66f2a1b2c3d4e5f607182930')" },
      quoted: { stringValue: 'he said "hi"\nnew\tline \\ back' },
      bool_like: { stringValue: 'true' },
      num_like: { stringValue: '123' },
      empty: { stringValue: '' },
      spaces: { stringValue: '  two  spaces  ' },
      unicode: { stringValue: '한글 😀 é' },
    })
  })

  it('integers keep their original digits, up to the ends of int64', () => {
    expect(fields.c18_int_bounds).toEqual({
      max: { integerValue: '9223372036854775807' },
      safe_max: { integerValue: '9007199254740991' },
      neg_big: { integerValue: '-9007199254740993' },
      min: { integerValue: '-9223372036854775808' },
    })
  })

  it('a double is a double even when it looks like an integer, and NaN and Infinity are strings as on the wire', () => {
    expect(fields.c08_double_special).toEqual({
      int_like: { doubleValue: 1e20 },
      nzero: { doubleValue: 0 },
      ninf: { doubleValue: '-Infinity' },
      inf: { doubleValue: 'Infinity' },
      max: { doubleValue: 1.7976931348623157e308 },
      whole: { doubleValue: 5 },
      small: { doubleValue: 1e-7 },
      nan: { doubleValue: 'NaN' },
      sum: { doubleValue: 0.30000000000000004 },
      big: { doubleValue: 1e21 },
    })
  })

  it('timestamps are kept verbatim down to the microsecond', () => {
    expect(fields.c09_ts_precision).toEqual({
      tenth: { timestampValue: '2026-01-02T03:04:05.100Z' },
      max: { timestampValue: '9999-12-31T23:59:59.999999Z' },
      milli: { timestampValue: '2026-01-02T03:04:05.123Z' },
      min: { timestampValue: '0001-01-01T00:00:00Z' },
      micro: { timestampValue: '2026-01-02T03:04:05.123456Z' },
      sec: { timestampValue: '2026-01-02T03:04:05Z' },
    })
  })

  it('south latitudes and west longitudes of geopoints are negative', () => {
    expect(fields.c10_geo_precision).toEqual({
      origin: { geoPointValue: { latitude: 0, longitude: 0 } },
      precise: { geoPointValue: { latitude: 37.123456789012344, longitude: -126.98765432109876 } },
      tiny: { geoPointValue: { latitude: 1e-7, longitude: -1e-7 } },
      pole_sw: { geoPointValue: { latitude: -90, longitude: -180 } },
      pole_ne: { geoPointValue: { latitude: 90, longitude: 180 } },
      equator: { geoPointValue: { latitude: 0, longitude: 127 } },
      south_west: { geoPointValue: { latitude: -33.8688, longitude: -70.6693 } },
    })
  })

  // **Known limitation.** The console shortens the database part at the start of a reference to `...`. References to
  // another database (`other_db`) or another project (`other_project`) have the same shape, so they cannot be told
  // apart. The database of this run is filled in.
  it('fills references with the database of this run, including references that point to another database (known limitation)', () => {
    expect(fields.c11_ref_shapes).toEqual({
      missing: { referenceValue: `${NATIVE_DB}/documents/no_such_collection/no_such_doc` },
      other_db: { referenceValue: `${NATIVE_DB}/documents/fx_basic/b1` },
      deep: { referenceValue: `${NATIVE_DB}/documents/fx_parent/p1/sub/s1` },
      odd_id: { referenceValue: `${NATIVE_DB}/documents/fx_idshapes/a b` },
      other_project: { referenceValue: `${NATIVE_DB}/documents/x/y` },
    })
  })

  it('blobs are their base64 as is, including the empty one', () => {
    expect(fields.c12_bytes?.small).toEqual({ bytesValue: 'AAEC' })
    expect(fields.c12_bytes?.empty).toEqual({ bytesValue: '' })
  })

  // **Known limitation.** Values inside maps and arrays have no type name: timestamps, references and geopoints are
  // strings in their text form. The type is not guessed from the form (the strings of `c15_string_looks` have the same
  // form).
  it('tells values inside a map apart only by their JSON form, so timestamps, references and geopoints stay strings (known limitation)', () => {
    expect(fields.c01_nested_map?.m).toEqual({
      mapValue: {
        fields: {
          arr: {
            arrayValue: {
              values: [
                { stringValue: '2026-01-02T03:04:05Z' },
                { stringValue: '.../fx_basic/b2' },
                { integerValue: '1' },
                { doubleValue: 1 },
                { mapValue: { fields: { k: { stringValue: '2026-01-02T03:04:05Z' } } } },
              ],
            },
          },
          b: { booleanValue: true },
          big: { integerValue: '9007199254740993' },
          bytes: { bytesValue: 'AAEC' },
          d: { doubleValue: 1.5 },
          d_int: { doubleValue: 2 },
          ea: { arrayValue: { values: [] } },
          em: { mapValue: { fields: {} } },
          geo: { stringValue: '[37.5665° N, 126.978° E]' },
          i: { integerValue: '2' },
          n: { nullValue: null },
          nan: { stringValue: 'NaN' },
          ref: { stringValue: '.../fx_basic/b1' },
          s: { stringValue: 'str' },
          ts: { stringValue: '2026-01-02T03:04:05.123456Z' },
        },
      },
    })
  })

  it('the same goes for values inside an array', () => {
    expect(fields.c02_array_typed?.a).toEqual({
      arrayValue: {
        values: [
          { stringValue: '2026-01-02T03:04:05.500Z' },
          { stringValue: '.../fx_basic/b1' },
          { stringValue: '[33.8688° S, 70.6693° W]' },
          { bytesValue: 'ZmlyZXhwb3J0' },
          { integerValue: '9007199254740993' },
          { doubleValue: 2 },
          { nullValue: null },
          { stringValue: 's' },
          { mapValue: { fields: { x: { stringValue: '[1.5° N, 2.5° E]' } } } },
          { booleanValue: false },
        ],
      },
    })
  })

  it('all fields of a document with 150 fields arrive, though the console table draws only 50', () => {
    const many = fields.c16_many_fields ?? {}

    expect(Object.keys(many)).toHaveLength(150)
    expect(many.f000).toEqual({ integerValue: '0' })
    expect(many.f149).toEqual({ integerValue: '149' })
  })

  describe('values the console did not send in full', () => {
    it('a string over 500 characters is its first 500 characters plus the `...` of the console, whether it had 1,000 or 500,000', () => {
      for (const [id, letter] of [
        ['c03_string_1k', 'a'],
        ['c04_string_5k', 'b'],
        ['c05_string_20k', 'c'],
        ['c06_string_100k', 'd'],
        ['c07_string_500k', 'e'],
      ] as const) {
        expect(fields[id]?.s, id).toEqual({ stringValue: `${letter.repeat(500)}...` })
      }
    })

    it('a blob over 500 bytes is its first 500 bytes', () => {
      const bytes = atob(fields.c12_bytes?.k10?.bytesValue ?? '')

      expect(bytes).toHaveLength(500)
      // The seed is 10,000 bytes in which the k-th byte is `k % 251`.
      expect([...bytes].every((char, index) => char.charCodeAt(0) === index % 251)).toBe(true)
    })

    it('an array that is too large is the marker the console sent, and no value is made up', () => {
      expect(fields.c14_big_containers?.a).toEqual({
        mapValue: { fields: { __unknown__: { stringValue: 'Array is too large to display' } } },
      })
      // A map with 300 keys comes whole.
      expect(Object.keys(fields.c14_big_containers?.m?.mapValue?.fields ?? {})).toHaveLength(300)
    })

    it('the value of a vector does not come: it is the text of the console as is', () => {
      expect(fields.c13_vector?.v).toEqual({ stringValue: 'vector<3>' })
    })

    it('long strings inside maps and arrays arrive truncated too', () => {
      expect(fields.c19_nested_long_string?.m).toEqual({
        mapValue: { fields: { s: { stringValue: `${'f'.repeat(500)}...` } } },
      })
      expect(fields.c19_nested_long_string?.a).toEqual({
        arrayValue: { values: [{ stringValue: `${'g'.repeat(500)}...` }] },
      })
    })

    it('counts them: 5 truncated strings, 1 truncated blob, 1 large array, 2 strings inside maps and arrays, 1 vector', () => {
      expect(rows.cutValues).toBe(10)
    })

    it('does not count the `isTruncated: false` attached to references', () => {
      const wire = JSON.parse(capture('native-cells'))
      const documents = wire.flatMap((element: any) =>
        element.results.flatMap((result: any) => result.data?.documents ?? []),
      )
      const notCut = documents.flatMap((document: any) =>
        document.metadata.filter((item: any) => item.isTruncated === false),
      )

      // The 5 references of c11, the 2 references inside the map of c01, and the 1 reference inside the array of c02.
      expect(notCut).toHaveLength(8)
      expect(read('native-fx-types').cutValues).toBe(0)
    })
  })
})

describe('readPipelineRows: MongoDB compatibility', () => {
  it('rebuilds BSON types as the same reserved-key maps as the old response, for every top-level cell of the real fx_bson', () => {
    const [result] = read('mongo-fx-bson').results
    const before = parsePipelineResponse(
      readFileSync(new URL('./fixtures/execute-pipeline/mongo-fx-bson.response.json', import.meta.url), 'utf8'),
    )
    const old = before?.results[0]

    expect(result?.name).toBe(old?.name)
    expect(Object.hasOwn(result as object, 'times')).toBe(false)
    expect(Object.keys(result?.fields ?? {}).sort()).toEqual(Object.keys(old?.fields ?? {}).sort())

    // An Int32 inside a map or an array comes as a bare number without the reserved key (see the test below). Apart
    // from those two, everything matches to the character.
    for (const key of Object.keys(old?.fields ?? {}).filter((name) => name !== 'm' && name !== 'arr')) {
      expect(result?.fields[key], key).toEqual(old?.fields[key])
    }
  })

  it('the values written to files (Extended JSON, CSV) are all the same as with the old response, maps and arrays included', () => {
    const [result] = read('mongo-fx-bson').results
    const before = parsePipelineResponse(
      readFileSync(new URL('./fixtures/execute-pipeline/mongo-fx-bson.response.json', import.meta.url), 'utf8'),
    )
    const old = before?.results[0]

    for (const mode of ['ejson', 'plain'] as const) {
      for (const key of Object.keys(old?.fields ?? {})) {
        expect(mongoValue(result?.fields[key] as ValueObj, mode), `${mode} ${key}`).toEqual(
          mongoValue(old?.fields[key] as ValueObj, mode),
        )
      }
    }
  })

  it('cell by cell', () => {
    const [result] = read('mongo-fx-bson').results

    expect(result?.fields).toMatchObject({
      __id__: { mapValue: { fields: { __oid__: { stringValue: '66f2a1b2c3d4e5f607182930' } } } },
      i32: { mapValue: { fields: { __int__: { integerValue: '7' } } } },
      i64: { integerValue: '9007199254740993' },
      dbl: { doubleValue: 1.5 },
      dec: { mapValue: { fields: { __decimal128__: { stringValue: '12.345' } } } },
      d: { timestampValue: '2026-09-24T01:02:03.456Z' },
      bin: { bytesValue: 'AAEC' },
      re: {
        mapValue: {
          fields: {
            __regex__: { mapValue: { fields: { pattern: { stringValue: 'ab+c' }, options: { stringValue: 'i' } } } },
          },
        },
      },
      ts: {
        mapValue: {
          fields: {
            __request_timestamp__: {
              mapValue: { fields: { seconds: { integerValue: '1727139723' }, increment: { integerValue: '5' } } },
            },
          },
        },
      },
      mn: { mapValue: { fields: { __min__: { nullValue: null } } } },
      mx: { mapValue: { fields: { __max__: { nullValue: null } } } },
      nul: { nullValue: null },
      s: { stringValue: 'str' },
      b: { booleanValue: true },
    })

    // For a UUID the first byte is subtype 04 (see the header comment of mongo.ts).
    const uuid = atob(result?.fields.uuid?.mapValue?.fields?.__binary__?.bytesValue ?? '')

    expect(uuid).toHaveLength(17)
    expect(uuid.charCodeAt(0)).toBe(4)
    expect([...uuid.slice(1)].map((char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('')).toBe(
      '3b241101e2bb42558caf4136c566a962',
    )
  })

  // **Known limitation.** BSON values inside maps and arrays are the text the console displays: an ObjectId, a
  // Decimal128 or a regular expression cannot be told from a string.
  it('BSON values inside maps and arrays are strings with the text of the console (known limitation), and an Int32 is a bare number', () => {
    const [result] = read('mongo-fx-bson').results

    expect(result?.fields.m).toEqual({
      mapValue: { fields: { x: { mapValue: { fields: { y: { integerValue: '1' } } } } } },
    })

    const nested = read('mongo-cells').results[0]?.fields
    const strings = JSON.stringify(nested)

    expect(strings).toContain(`{"stringValue":"ObjectId('66f2a1b2c3d4e5f607182931')"}`)
    expect(strings).toContain('{"stringValue":"MinKey()"}')
    expect(strings).not.toContain('__oid__":{"stringValue":"66f2a1b2c3d4e5f607182931"')
  })

  it('the `_id` of an aggregation result is null and its name is what the console sent', () => {
    const [result] = read('mongo-aggregate').results

    expect(result?.name).toBe(`${MONGO_DB}/documents/fx_bson/__null__`)
    expect(result?.fields).toEqual({
      __id__: { nullValue: null },
      n: { mapValue: { fields: { __int__: { integerValue: '1' } } } },
    })
  })

  it('a projection without `_id` has no `__id__` field', () => {
    const [result] = read('mongo-projection').results

    expect(result?.fields).toEqual({ s: { stringValue: 'str' } })
  })

  it('the result of a write (insertOne) is one row without a name', () => {
    const { results } = read('mongo-insert')

    expect(results).toEqual([
      { name: null, fields: { acknowledged: { booleanValue: true }, insertedId: { stringValue: 'probe1' } } },
    ])
  })
})

describe('readPipelineRows: when a cell does not have the expected shape (synthetic)', () => {
  it.each([
    ['(string) without quotes', '{"v": {"value": "bare", "tooltip": "(string)"}}', { stringValue: 'bare' }],
    [
      '(string) with only a single quote character',
      '{"v": {"value": "\\"", "tooltip": "(string)"}}',
      { stringValue: '"' },
    ],
    ['(int64) that is a string', '{"v": {"value": "12", "tooltip": "(int64)"}}', { stringValue: '12' }],
    ['(int32) that is not an integer', '{"v": {"value": 1.5, "tooltip": "(int32)"}}', { doubleValue: 1.5 }],
    ['(boolean) that is a string', '{"v": {"value": "true", "tooltip": "(boolean)"}}', { stringValue: 'true' }],
    [
      'not the shape of a (geopoint)',
      '{"v": {"value": "somewhere", "tooltip": "(geopoint)"}}',
      { stringValue: 'somewhere' },
    ],
    [
      'the numbers of a (geopoint) are not numbers',
      '{"v": {"value": "[x° N, y° E]", "tooltip": "(geopoint)"}}',
      { stringValue: '[x° N, y° E]' },
    ],
    [
      'a (reference) that is not in the shortened form',
      '{"v": {"value": "fx_basic/b1", "tooltip": "(reference)"}}',
      { stringValue: 'fx_basic/b1' },
    ],
    ['(blob) that is a string', '{"v": {"value": "AAEC", "tooltip": "(blob)"}}', { stringValue: 'AAEC' }],
    ['the text of a (map) is not JSON', '{"v": {"value": "{oops", "tooltip": "(map)"}}', { stringValue: '{oops' }],
    [
      'not the shape of an (objectId)',
      '{"v": {"value": "ObjectId(12)", "tooltip": "(objectId)"}}',
      { stringValue: 'ObjectId(12)' },
    ],
    ['a (regex) with only one slash', '{"v": {"value": "/", "tooltip": "(regex)"}}', { stringValue: '/' }],
    ['not the shape of a (binary)', '{"v": {"value": "Blob(1)", "tooltip": "(binary)"}}', { stringValue: 'Blob(1)' }],
    [
      'not the shape of a (BSON timestamp)',
      '{"v": {"value": "Timestamp(1, 2)", "tooltip": "(BSON timestamp)"}}',
      { stringValue: 'Timestamp(1, 2)' },
    ],
    ['an unknown type name', '{"v": {"value": "whatever", "tooltip": "(future)"}}', { stringValue: 'whatever' }],
    ['no type name', '{"v": {"value": 3}}', { integerValue: '3' }],
    ['the cell is not an object', '{"v": "loose"}', { stringValue: 'loose' }],
    ['the cell is null', '{"v": null}', { nullValue: null }],
  ])('%s: keeps the value in the shape it has and does not throw', (_label, cells, expected) => {
    expect(cell(cells)).toEqual(expected)
  })

  it('unpacks a cell printed as JSON even when its type is unknown', () => {
    expect(cell('{"v": {"value": "{\\"a\\": 1}", "tooltip": "(future)", "subtype": "JSON"}}')).toEqual({
      mapValue: { fields: { a: { integerValue: '1' } } },
    })
  })

  it('leaves a reference that came with its full name as is', () => {
    const name = 'projects/other/databases/(default)/documents/c/d'

    expect(cell(`{"v": {"value": "${name}", "tooltip": "(reference)"}}`)).toEqual({ referenceValue: name })
  })

  it('splits a regular expression at the last slash even when the pattern contains slashes', () => {
    expect(cell('{"v": {"value": "/a/b/gi", "tooltip": "(regex)"}}')).toEqual({
      mapValue: {
        fields: {
          __regex__: { mapValue: { fields: { pattern: { stringValue: 'a/b' }, options: { stringValue: 'gi' } } } },
        },
      },
    })
  })

  it('the first byte of a Binary with a subtype is the subtype, and subtype 00 is plain bytes', () => {
    const binary = (subType: number) =>
      cell(
        `{"v": {"value": {"displayValue": "Binary.createFromBase64('AAEC', ${subType})", "base64Data": "AAEC", "copyValue": "x"}, "tooltip": "(binary)"}}`,
      )
    const bytes = atob(binary(5)?.mapValue?.fields?.__binary__?.bytesValue ?? '')

    expect([...bytes].map((char) => char.charCodeAt(0))).toEqual([5, 0, 1, 2])
    expect(binary(0)).toEqual({ bytesValue: 'AAEC' })
  })

  it('`{displayValue, base64Data}` inside a map is a blob, only when the keys are exactly those two', () => {
    expect(
      cell(
        '{"v": {"value": "{\\"b\\": {\\"displayValue\\": \\"AAEC\\", \\"base64Data\\": \\"AAEC\\"}}", "tooltip": "(map)"}}',
      ),
    ).toEqual({
      mapValue: { fields: { b: { bytesValue: 'AAEC' } } },
    })
    expect(
      cell(
        '{"v": {"value": "{\\"b\\": {\\"displayValue\\": \\"x\\", \\"base64Data\\": \\"AAEC\\", \\"more\\": 1}}", "tooltip": "(map)"}}',
      ),
    ).toEqual({
      mapValue: {
        fields: {
          b: {
            mapValue: {
              fields: {
                displayValue: { stringValue: 'x' },
                base64Data: { stringValue: 'AAEC' },
                more: { integerValue: '1' },
              },
            },
          },
        },
      },
    })
  })

  it('tells numbers inside a map apart by their text: `2` is an integer, `2.0` is a double', () => {
    expect(cell('{"v": {"value": "[2, 2.0, 1.0E20, 9007199254740993, -0]", "tooltip": "(array)"}}')).toEqual({
      arrayValue: {
        values: [
          { integerValue: '2' },
          { doubleValue: 2 },
          { doubleValue: 1e20 },
          { integerValue: '9007199254740993' },
          { integerValue: '-0' },
        ],
      },
    })
  })

  it('carries just the one time when only one is present: an empty string or 1970 means absent', () => {
    const rows = readPipelineRows(
      rowsText('{}', { createTime: '2026-12-14T09:36:08.123456Z', updateTime: '1970-01-01T00:00:00Z' }),
      NATIVE_DB,
    )

    expect((rows as { results: PipelineResult[] }).results[0]?.times).toEqual({
      createTime: '2026-12-14T09:36:08.123456Z',
      updateTime: null,
    })
  })

  it('a name that does not have the shape of a document name is null', () => {
    const rows = readPipelineRows(rowsText('{}', { name: 'not/a/document/name' }), NATIVE_DB)

    expect((rows as { results: PipelineResult[] }).results[0]?.name).toBeNull()
  })
})
