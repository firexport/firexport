import { describe, expect, it } from 'vitest'
import { createRowMerger } from '../entrypoints/app.content/firestore/merge'
import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import { restDocument, restDocumentMapKey, typedJsonErrorText } from '../entrypoints/app.content/firestore/typedJson'
import { JsonMapKeyError, createEntityFileWriter, jsonMapText } from '../entrypoints/app.content/firestore/util'
import type { FileSink } from '../entrypoints/app.content/firestore/util'
import {
  DEFAULT_EXPORT_OPTIONS,
  appliedJsonTypes,
  isDefaultExportOptions,
  isSameExportOptions,
  toExportOptions,
} from '../utils/exportOptions'
import { wireDocument } from './helpers/cache'

// **regression test.** The pure pieces of type-preserving JSON (2026-10-14, `jsonTypes` in the settings): the rules
// that make a row (REST Document), the keys of the map, the text of the list of documents that could not be fully
// included, reading the setting and 'whether it applies to this file', `mergeTyped` of the merger going through the
// same counters as `merge`, and streaming a map whose keys come from a function.
// The hook level (a whole file from a real capture) is in useApp.typedJson.test.ts.

const PREFIX = 'projects/demo/databases/(default)'
const key = (path: string) => `${PREFIX}/documents/${path}`

function fakeSink() {
  const chunks: string[] = []

  const sink: FileSink = {
    write: async (chunk) => {
      chunks.push(chunk)
    },
    close: async () => {},
    abort: async () => {},
  }

  return { sink, text: () => chunks.join('') }
}

describe('restDocument: one row', () => {
  it('the key order is name, fields, createTime, updateTime (the order REST returns), and fields are Value JSON as is', () => {
    const document = wireDocument(
      { b: { doubleValue: 1 }, a: { integerValue: '1' } },
      { createTime: '2026-08-24T04:31:15.068852Z', updateTime: '2026-08-25T00:00:00Z' },
    )

    const row = restDocument(key('users/u1'), document)

    expect(row).toEqual({
      name: key('users/u1'),
      fields: { b: { doubleValue: 1 }, a: { integerValue: '1' } },
      createTime: '2026-08-24T04:31:15.068852Z',
      updateTime: '2026-08-25T00:00:00Z',
    })
    expect(Object.keys(row)).toEqual(['name', 'fields', 'createTime', 'updateTime'])
    // Fields are in name order: the real Listen sent the fields in a different order each time the same document was
    // opened.
    expect(Object.keys(row.fields)).toEqual(['a', 'b'])
    // The integer 1 and the double 1 differ in the file. That is the reason for this feature.
    expect(JSON.stringify(row.fields)).toBe('{"a":{"integerValue":"1"},"b":{"doubleValue":1}}')
  })

  it('an unknown name or time has no key (aggregation results), while fields is always there, as {} even for an empty document', () => {
    expect(restDocument(null, { fields: {} })).toEqual({ fields: {} })
    expect(Object.keys(restDocument(null, wireDocument({ n: { integerValue: '3' } })))).toEqual(['fields'])
    expect(restDocument(key('ghost/g1'), wireDocument({}))).toEqual({ name: key('ghost/g1'), fields: {} })
  })

  it('leaves out of fields what the user turned off, without changing the received document', () => {
    const document = wireDocument({ a: { stringValue: 'A' }, secret: { stringValue: 'S' }, z: { nullValue: null } })

    const row = restDocument(key('users/u1'), document, new Set(['secret']))

    expect(row.fields).toEqual({ a: { stringValue: 'A' }, z: { nullValue: null } })
    expect(Object.keys(document.fields)).toEqual(['a', 'secret', 'z'])
    expect(restDocument(key('users/u1'), document, new Set(['nope'])).fields).toEqual(document.fields)
  })

  it('gives the same text even when the received order differs: name order inside maps and in maps inside arrays, with the received document unchanged', () => {
    const one = wireDocument({
      z: { mapValue: { fields: { y: { integerValue: '1' }, x: { stringValue: 'a' } } } },
      a: { arrayValue: { values: [{ mapValue: { fields: { q: { nullValue: null }, p: { booleanValue: true } } } }] } },
    })
    const other = wireDocument({
      a: { arrayValue: { values: [{ mapValue: { fields: { p: { booleanValue: true }, q: { nullValue: null } } } }] } },
      z: { mapValue: { fields: { x: { stringValue: 'a' }, y: { integerValue: '1' } } } },
    })

    const text = JSON.stringify(restDocument(key('users/u1'), one))

    expect(JSON.stringify(restDocument(key('users/u1'), other))).toBe(text)
    expect(text).toBe(
      `{"name":"${key('users/u1')}","fields":{"a":{"arrayValue":{"values":[{"mapValue":{"fields":{"p":{"booleanValue":true},` +
        '"q":{"nullValue":null}}}}]}},"z":{"mapValue":{"fields":{"x":{"stringValue":"a"},"y":{"integerValue":"1"}}}}}}',
    )
    // The received document (the cache) keeps the order it was received in.
    expect(Object.keys(one.fields)).toEqual(['z', 'a'])
    expect(Object.keys(one.fields.z?.mapValue?.fields ?? {})).toEqual(['y', 'x'])
    // Keys that proto3 left out are not made up.
    expect(restDocument(null, wireDocument({ e: { arrayValue: {} }, m: { mapValue: {} } })).fields).toEqual({
      e: { arrayValue: {} },
      m: { mapValue: {} },
    })
  })
})

describe('restDocumentMapKey: the same key as the map without types', () => {
  it('the bare ID for a collection, the path with a leading slash for a collection group or the editor', () => {
    expect(restDocumentMapKey({ name: key('users/u1') }, 'collection')).toBe('u1')
    expect(restDocumentMapKey({ name: key('users/u1/orders/o9') }, 'collection')).toBe('o9')
    expect(restDocumentMapKey({ name: key('users/u1/orders/o9') }, 'collection_group')).toBe('/users/u1/orders/o9')
  })

  it('null when there is no name or it does not look like a document name, so the map stops because of the missing key', () => {
    expect(restDocumentMapKey({}, 'collection')).toBeNull()
    expect(restDocumentMapKey({ name: 'users/u1' }, 'collection')).toBeNull()
    expect(restDocumentMapKey({ name: 7 }, 'collection_group')).toBeNull()
  })

  it('cuts by position even when an id is documents', () => {
    expect(restDocumentMapKey({ name: key('documents/documents') }, 'collection')).toBe('documents')
    expect(restDocumentMapKey({ name: key('documents/documents') }, 'collection_group')).toBe('/documents/documents')
  })
})

describe('typedJsonErrorText: the list of documents that could not be fully included', () => {
  it('writes missing documents and documents that may lack fields in separate sections, and leaves out empty sections', () => {
    const both = typedJsonErrorText({ missing: ['/users/u2', '/users/u3'], partial: ['/users/u9'] })

    expect(both).toContain('These documents are NOT in the JSON file.')
    expect(both).toContain('/users/u2\n/users/u3')
    expect(both).toContain('may be missing from the file')
    expect(both.indexOf('/users/u9')).toBeGreaterThan(both.indexOf('/users/u3'))

    expect(typedJsonErrorText({ missing: ['/users/u2'], partial: [] })).not.toContain('may be missing')
    expect(typedJsonErrorText({ missing: [], partial: ['/users/u9'] })).not.toContain('NOT in the JSON file')
  })
})

describe('the jsonTypes setting', () => {
  it('off by default, and on only for the boolean true, so a value saved by a version without this field (before 2026-10-14) also reads as off', () => {
    expect(DEFAULT_EXPORT_OPTIONS.jsonTypes).toBe(false)
    expect(toExportOptions({ jsonTypes: true }).jsonTypes).toBe(true)
    expect(toExportOptions({ jsonTypes: 'yes' }).jsonTypes).toBe(false)
    expect(toExportOptions({ jsonTypes: 1 }).jsonTypes).toBe(false)
    expect(toExportOptions({ flattenCsv: true, jsonLayout: 'lines' }).jsonTypes).toBe(false)
  })

  it('the Save and Reset to defaults buttons look at this field too', () => {
    const on = { ...DEFAULT_EXPORT_OPTIONS, jsonTypes: true }

    expect(isSameExportOptions(DEFAULT_EXPORT_OPTIONS, on)).toBe(false)
    expect(isDefaultExportOptions(on)).toBe(false)
  })

  it('whether it applies to this file: only if it is JSON, turned on, advanced and not Mongo (the same filter as value formats, by design)', () => {
    const on = { ...DEFAULT_EXPORT_OPTIONS, jsonTypes: true }

    expect(appliedJsonTypes('json', on, { plan: 'advanced' })).toBe(true)
    expect(appliedJsonTypes('json', on, { plan: 'advanced', isMongo: false })).toBe(true)
    expect(appliedJsonTypes('json', on, { plan: 'basic' })).toBe(false)
    expect(appliedJsonTypes('csv', on, { plan: 'advanced' })).toBe(false)
    expect(appliedJsonTypes('json', on, { plan: 'advanced', isMongo: true })).toBe(false)
    expect(appliedJsonTypes('json', DEFAULT_EXPORT_OPTIONS, { plan: 'advanced' })).toBe(false)
  })
})

describe('createRowMerger.mergeTyped: the same decisions as merge, only the rows of the file differ', () => {
  const cache: { [name: string]: CachedDocument } = {
    [key('users/u1')]: wireDocument(
      { age: { integerValue: '30' }, at: { timestampValue: '2026-08-24T04:16:09Z' } },
      { createTime: '2026-08-24T00:00:00Z', updateTime: '2026-08-24T00:00:01Z' },
    ),
    [key('users/u3')]: wireDocument({ age: { integerValue: '5' } }),
  }
  // u1 is normal (one empty cell: absentField), u2 is a cache miss, u3 has a column that exists only on the screen
  // (partial).
  const rows = [
    { 'Document ID': 'u1', age: 30, at: '2026년 8월 24일 오후 1시 16분 9초 UTC+9', nick: '' },
    { 'Document ID': 'u2', age: 1 },
    { 'Document ID': 'u3', age: 5, extra: 'only on screen' },
  ]
  const options = { cache, databasePrefix: PREFIX, scopeType: 'collection', collectionPath: '/users' }

  it('returns a REST Document only for rows with a cache entry, and the counters and advanced_diff match merge', () => {
    const plain = createRowMerger(options)
    const typed = createRowMerger(options)

    plain.merge(rows)
    const documents = typed.mergeTyped(rows)

    expect(documents).toEqual([
      {
        name: key('users/u1'),
        fields: { age: { integerValue: '30' }, at: { timestampValue: '2026-08-24T04:16:09Z' } },
        createTime: '2026-08-24T00:00:00Z',
        updateTime: '2026-08-24T00:00:01Z',
      },
      { name: key('users/u3'), fields: { age: { integerValue: '5' } } },
    ])

    expect(typed.count).toBe(3)
    expect(typed.noCacheIds).toEqual(['/users/u2'])
    expect(typed.partialIds).toEqual(['/users/u3'])
    expect(typed.absentFieldIds).toEqual(['/users/u1'])
    expect(typed.misses.map((miss) => miss.index)).toEqual([1])
    expect(typed.partials.map((partial) => [partial.index, partial.keys])).toEqual([[2, ['extra']]])
    expect([...typed.matchedKeys]).toEqual([key('users/u1'), key('users/u3')])
    expect(typed.advancedDiff.toProps()).toEqual(plain.advancedDiff.toProps())
    expect(typed.hiddenFields).toEqual(plain.hiddenFields)
  })

  it('ignores formats and time columns even when given them, since the document already has the wire text and both times, and leaves out fields the user turned off', () => {
    const typed = createRowMerger({
      ...options,
      formats: { timestamp: 'unixMillis', reference: 'path' },
      hasDocumentTimes: true,
      excludedFields: new Set(['at']),
    })

    expect(typed.mergeTyped(rows.slice(0, 1))).toEqual([
      {
        name: key('users/u1'),
        fields: { age: { integerValue: '30' } },
        createTime: '2026-08-24T00:00:00Z',
        updateTime: '2026-08-24T00:00:01Z',
      },
    ])
  })

  it('row numbers continue over several calls, which is the path of streaming that calls once per page', () => {
    const typed = createRowMerger(options)

    typed.mergeTyped(rows.slice(0, 2))
    typed.mergeTyped(rows.slice(2))

    expect(typed.count).toBe(3)
    expect(typed.partials.map((partial) => partial.index)).toEqual([2])
  })
})

describe('a JSON map with keys from a function: the streamed file and the file made at once have the same bytes', () => {
  const rows = [
    restDocument(key('users/u1'), wireDocument({ n: { integerValue: '1' } })),
    restDocument(key('users/u2'), wireDocument({ n: { integerValue: '2' } })),
  ]
  const mapKey = (entity: { [key: string]: any }) => restDocumentMapKey(entity, 'collection')

  it('the text is the same, and the keys are the ones the function chose', async () => {
    const { sink, text } = fakeSink()
    const writer = createEntityFileWriter(sink, 'json-map', { flatten: false, mapKey })

    await writer.writePage(rows.slice(0, 1))
    await writer.writePage(rows.slice(1))
    await writer.finish()

    expect(text()).toBe(jsonMapText(rows, mapKey))
    expect(Object.keys(JSON.parse(text()))).toEqual(['u1', 'u2'])
  })

  it('there is no key when the function gives null, and it throws a duplicate error when the same key appears twice', async () => {
    expect(() => jsonMapText([{ fields: {} }], mapKey)).toThrow(JsonMapKeyError)

    const duplicated = [rows[0], restDocument(key('teams/u1'), wireDocument({}))] as Array<{ [key: string]: any }>

    expect(() => jsonMapText(duplicated, mapKey)).toThrow(
      expect.objectContaining({ name: 'JsonMapKeyError', reason: 'duplicate' }),
    )
  })
})
