import { describe, expect, it } from 'vitest'

import { buildWrite } from '../entrypoints/background/google/firestore'
import { inferFieldType } from '../entrypoints/app.content/firestore/import/fields'
import type { FieldType } from '../entrypoints/app.content/firestore/import/fields'
import { parseImportFile } from '../entrypoints/app.content/import/parse'
import { autoDocumentId, leafFieldPaths, planImport } from '../entrypoints/app.content/firestore/import/plan'
import type { ImportMapping } from '../entrypoints/app.content/firestore/import/plan'

// **This is a regression test.** The plan of the import (entrypoints/app.content/firestore/import/plan.ts, 2026-10-12;
// only the path changed when it moved into the console dialog on 2026-10-12): rows into Firestore `Write` JSON. It pins
// the shapes of the three ways of writing (create only, overwrite, merge), the three ways of getting the document ID
// (new ID, key of the JSON object, column), and the rows that are not sent with their reasons. It also checks **that
// the built writes pass `buildWrite` of the background**, the last place that rejects "a write outside the target
// database" (google/firestore.ts).

const DESTINATION = { projectId: 'p1', databaseId: '(default)', collectionPath: 'users' }
const PREFIX = 'projects/p1/databases/(default)/documents/users'

/** The field names of a write. */
function fieldNames(write: { write: { [key: string]: unknown } } | undefined): string[] {
  return Object.keys((write?.write.update as { fields?: object } | undefined)?.fields ?? {})
}

function mapping(overrides: Partial<ImportMapping> = {}): ImportMapping {
  return {
    idSource: { kind: 'column', column: 'Document ID' },
    types: new Map<string, FieldType>([['Document ID', 'skip']]),
    mode: 'create',
    ...overrides,
  }
}

describe('ways of writing', () => {
  const file = parseImportFile('[{"Document ID":"u1","name":"Kim","address":{"city":"Seoul","zip":"04524"}}]', 'x.json')

  it('create: only when it does not exist (exists: false). The ID column is not written as a field', () => {
    const { writes, problems } = planImport(file, mapping(), DESTINATION)

    expect(problems).toEqual([])
    expect(writes).toEqual([
      {
        row: 1,
        id: 'u1',
        write: {
          update: {
            name: `${PREFIX}/u1`,
            fields: {
              name: { stringValue: 'Kim' },
              address: { mapValue: { fields: { city: { stringValue: 'Seoul' }, zip: { stringValue: '04524' } } } },
            },
          },
          currentDocument: { exists: false },
        },
      },
    ])
  })

  it('overwrite: neither a mask nor a condition', () => {
    const { writes } = planImport(file, mapping({ mode: 'overwrite' }), DESTINATION)

    expect(Object.keys(writes[0]?.write ?? {})).toEqual(['update'])
  })

  it('merge: the paths of the leaf fields are the mask (it merges down into maps)', () => {
    const { writes } = planImport(file, mapping({ mode: 'merge' }), DESTINATION)

    expect(writes[0]?.write.updateMask).toEqual({ fieldPaths: ['name', 'address.city', 'address.zip'] })
  })

  it('with new IDs it is create, whatever the way', () => {
    let next = 0
    const { writes } = planImport(
      file,
      mapping({ idSource: { kind: 'auto' }, mode: 'overwrite' }),
      DESTINATION,
      () => `auto${++next}`,
    )

    expect(writes[0]?.id).toBe('auto1')
    expect(writes[0]?.write.currentDocument).toEqual({ exists: false })
    // INFO: The ID column is skip, so it is not written as a field either. The user changes its type to keep the
    // column.
    expect(fieldNames(writes[0])).toEqual(['name', 'address'])
  })

  it('the built writes pass buildWrite of the background as they are', () => {
    const { writes } = planImport(file, mapping({ mode: 'merge' }), DESTINATION)
    const call = buildWrite(DESTINATION, { op: 'batchWrite', writes: writes.map((item) => item.write) })

    expect(call.path).toBe('projects/p1/databases/(default)/documents:batchWrite')
  })
})

describe('leafFieldPaths', () => {
  it('backticks when a name is not shaped like an identifier: backticks and backslashes inside are escaped', () => {
    expect(
      leafFieldPaths({
        plain_1: { stringValue: 'a' },
        'a.b': { stringValue: 'a' },
        'tick`back\\': { stringValue: 'a' },
        '1st': { stringValue: 'a' },
        empty: { mapValue: { fields: {} } },
        m: { mapValue: { fields: { 'x y': { nullValue: null } } } },
      }),
    ).toEqual(['plain_1', '`a.b`', '`tick\\`back\\\\`', '`1st`', 'empty', 'm.`x y`'])
  })
})

describe('document ID', () => {
  it('the key of the JSON object', () => {
    const file = parseImportFile('{"u1":{"a":1},"u2":{"a":2}}', 'x.json')
    const { writes } = planImport(file, mapping({ idSource: { kind: 'key' }, types: new Map() }), DESTINATION)

    expect(writes.map((item) => item.id)).toEqual(['u1', 'u2'])
  })

  it('the last segment when it looks like a path: `/users/u1/orders/o9` from our collection group export', () => {
    const file = parseImportFile('[{"Document ID":"/users/u1/orders/o9","a":1}]', 'x.json')

    expect(planImport(file, mapping(), DESTINATION).writes[0]?.id).toBe('o9')
  })

  it('a numeric ID is its text', () => {
    const file = parseImportFile('id,a\n7,x\n', 'x.csv')

    expect(planImport(file, mapping({ idSource: { kind: 'column', column: 'id' } }), DESTINATION).writes[0]?.id).toBe(
      '7',
    )
  })

  it('does not send when it is missing, not accepted by Firestore, or the same as in an earlier row', () => {
    const file = parseImportFile(
      JSON.stringify([
        { 'Document ID': 'u1', a: 1 },
        { a: 2 },
        { 'Document ID': '__x__', a: 3 },
        { 'Document ID': '..', a: 4 },
        { 'Document ID': 'u1', a: 5 },
        { 'Document ID': true, a: 6 },
        { 'Document ID': '/', a: 7 },
      ]),
      'x.json',
    )
    const { writes, problems, skippedRows } = planImport(file, mapping(), DESTINATION)

    expect(writes.map((item) => item.row)).toEqual([1])
    expect(problems).toEqual([
      { row: 2, id: null, code: 'id_missing' },
      { row: 3, id: null, code: 'id_invalid' },
      { row: 4, id: null, code: 'id_invalid' },
      { row: 5, id: 'u1', code: 'id_duplicate' },
      { row: 6, id: null, code: 'id_invalid' },
      { row: 7, id: null, code: 'id_missing' },
    ])
    expect(skippedRows).toBe(6)
  })

  it('autoDocumentId: 20 letters and digits', () => {
    const ids = new Set(Array.from({ length: 200 }, () => autoDocumentId()))

    expect(ids.size).toBe(200)

    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9]{20}$/)
    }
  })
})

describe('values', () => {
  it('does not send a row with even one value that could not be converted: a reason per field', () => {
    const file = parseImportFile('Document ID,when,n\nu1,2026-01-01T00:00:00Z,1\nu2,soon,x\n', 'x.csv')
    const { writes, problems } = planImport(
      file,
      mapping({
        types: new Map<string, FieldType>([
          ['Document ID', 'skip'],
          ['when', 'timestamp'],
          ['n', 'integer'],
        ]),
      }),
      DESTINATION,
    )

    expect(writes.map((item) => item.id)).toEqual(['u1'])
    expect(writes[0]?.write.update).toEqual({
      name: `${PREFIX}/u1`,
      fields: { when: { timestampValue: '2026-01-01T00:00:00Z' }, n: { integerValue: '1' } },
    })
    expect(problems).toEqual([
      { row: 2, id: 'u2', code: 'value_invalid', field: 'when', type: 'timestamp' },
      { row: 2, id: 'u2', code: 'value_invalid', field: 'n', type: 'integer' },
    ])
  })

  it('an array inside an array', () => {
    const file = parseImportFile('[{"Document ID":"u1","m":[[1]]}]', 'x.json')

    expect(planImport(file, mapping(), DESTINATION).problems).toEqual([
      { row: 1, id: 'u1', code: 'nested_array', field: 'm', type: 'auto' },
    ])
  })

  it('does not write a field name that Firestore does not accept', () => {
    const file = parseImportFile('[{"Document ID":"u1","__name__":1,"ok":2}]', 'x.json')

    expect(fieldNames(planImport(file, mapping(), DESTINATION).writes[0])).toEqual(['ok'])
  })
})

describe('importing our export back gives the same Firestore values', () => {
  it('advanced JSON (iso, name): with the suggested types as they are', () => {
    const exported = [
      {
        'Document ID': 'u1',
        'Document Path': 'users/u1',
        'Create Time': '2026-01-01T00:00:00.000001Z',
        name: 'Kim',
        age: 30,
        score: 1.5,
        active: true,
        joined: '2026-08-24T04:16:09.123456Z',
        friend: 'projects/src/databases/(default)/documents/users/u2',
        home: { latitude: 37.5, longitude: 127 },
        tags: ['a'],
        none: null,
      },
      {
        'Document ID': 'u2',
        'Document Path': 'users/u2',
        'Create Time': '2026-01-01T00:00:00.000002Z',
        name: 'Lee',
        age: 41,
        score: 2,
        active: false,
        joined: '2026-01-01T00:00:00Z',
        friend: 'projects/src/databases/(default)/documents/users/u1',
        home: { latitude: 0, longitude: 0 },
        tags: [],
        none: null,
      },
    ]
    const file = parseImportFile(JSON.stringify(exported, null, 2), 'firexport_1.json')
    const types = new Map<string, FieldType>()

    for (const column of file.columns) {
      types.set(
        column,
        ['Document ID', 'Document Path', 'Create Time'].includes(column)
          ? 'skip'
          : inferFieldType(
              file.rows.map((row) => row.fields.get(column)).filter((value) => value !== undefined),
              file.source,
            ),
      )
    }

    expect(Object.fromEntries(types)).toMatchObject({
      name: 'string',
      age: 'integer',
      score: 'double',
      active: 'boolean',
      joined: 'timestamp',
      friend: 'reference',
      home: 'geopoint',
      tags: 'auto',
      none: 'auto',
    })

    const { writes } = planImport(file, mapping({ types }), DESTINATION)

    expect(writes[1]?.write.update).toEqual({
      name: `${PREFIX}/u2`,
      fields: {
        name: { stringValue: 'Lee' },
        age: { integerValue: '41' },
        score: { doubleValue: 2 },
        active: { booleanValue: false },
        joined: { timestampValue: '2026-01-01T00:00:00Z' },
        friend: { referenceValue: `${PREFIX}/u1` },
        home: { geoPointValue: { latitude: 0, longitude: 0 } },
        tags: { arrayValue: { values: [] } },
        none: { nullValue: null },
      },
    })
  })
})
