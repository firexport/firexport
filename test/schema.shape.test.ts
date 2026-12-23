import { describe, expect, it } from 'vitest'

import {
  childShapeOf,
  collectionShapeOf,
  DOCUMENT_FIELD_WALK_LIMIT,
  fieldsOfDocument,
  isCollectionId,
  cleanTypeCodes,
  locateDocument,
  mergeTypeCodes,
  parentFieldPath,
  typeCodesOf,
  typesOfCodes,
} from '../entrypoints/app.content/firestore/schema/shape'

// **This is a regression test.** Script stage 4 (2026-12-16): the vocabulary of the database structure
// (firestore/schema/shape.ts).
// What it protects: path shapes (the document ID becomes `{id}`, and no document ID is kept), types exactly as in the
// wire's Value JSON (integers and doubles are told apart, and so are bytes and strings), field paths (`a.b`, `a[]`,
// `a[].b`), the path shape of the collection a reference points to, names with separator characters written as JSON
// strings, and names with a backtick left out.

const DB = 'projects/demo/databases/(default)'

describe('path shapes', () => {
  it.each([
    ['users', 'users'],
    ['users/u1/orders', 'users/{id}/orders'],
    ['a/b/c/d/e', 'a/{id}/c/{id}/e'],
  ])('%s → %s', (path, shape) => {
    expect(collectionShapeOf(path)).toBe(shape)
  })

  it.each([['users/u1'], [''], ['users//orders'], ['__stats__'], ['a/b/__x__']])(
    '%s is not a collection path',
    (path) => {
      expect(collectionShapeOf(path)).toBeNull()
    },
  )

  it('accepted IDs: not an empty string, /, __.*__, one that is too long, or a non-string', () => {
    expect(isCollectionId('users')).toBe(true)
    expect(isCollectionId('사용자')).toBe(true)
    expect(isCollectionId('')).toBe(false)
    expect(isCollectionId('a/b')).toBe(false)
    expect(isCollectionId('__Stat_Total__')).toBe(false)
    expect(isCollectionId('x'.repeat(1501))).toBe(false)
    expect(isCollectionId(3)).toBe(false)
  })

  it('document name → database, collection path, document path', () => {
    expect(locateDocument(`${DB}/documents/users/u1/orders/o1`)).toEqual({
      database: DB,
      collectionPath: 'users/u1/orders',
      documentPath: 'users/u1/orders/o1',
    })
    expect(locateDocument(`${DB}/documents/users`)).toBeNull()
    expect(locateDocument('users/u1')).toBeNull()
    expect(locateDocument(null)).toBeNull()
  })

  it('the shape of a collection under a document: the top level is an empty document path', () => {
    expect(childShapeOf('users/u1', 'orders')).toBe('users/{id}/orders')
    expect(childShapeOf('', 'users')).toBe('users')
    expect(childShapeOf('users/u1', '__x__')).toBeNull()
  })
})

describe('type codes', () => {
  it('in a fixed order without duplicates', () => {
    expect(typeCodesOf(['double', 'integer', 'double'])).toBe('id')
    expect(typesOfCodes('di?')).toEqual(['integer', 'double'])
    expect(mergeTypeCodes('s', 'ni')).toBe('sin')
  })
})

describe('missing in some documents (?)', () => {
  it('merging gives the union of the types, and ? stays at the end if either side has it', () => {
    expect(mergeTypeCodes('s?', 'i')).toBe(`${typeCodesOf(['string', 'integer'])}?`)
    expect(mergeTypeCodes('s', 's')).toBe('s')
    expect(mergeTypeCodes('i', 's')).toBe(typeCodesOf(['string', 'integer']))
  })

  it('reading stored codes again drops unknown characters and puts ? at the end, and gives an empty string without a type', () => {
    expect(cleanTypeCodes('?sZ')).toBe('s?')
    expect(cleanTypeCodes('?')).toBe('')
  })

  it.each<[string, string | null]>([
    ['name', ''],
    ['address.city', 'address'],
    ['a.b.c', 'a.b'],
    ['"a.b".c', '"a.b"'],
    ['m."x \\"y\\""', 'm'],
    ['items[]', null],
    ['items[].sku', null],
    ['m.items[]', null],
  ])('the parent of %s → %s', (path, parent) => {
    expect(parentFieldPath(path)).toBe(parent)
  })
})

describe('fieldsOfDocument', () => {
  it('types as on the wire, down into maps and arrays, with the shape of the collection a reference points to', () => {
    const fields = fieldsOfDocument({
      name: { stringValue: 'a' },
      age: { integerValue: '3' },
      score: { doubleValue: 1.5 },
      ok: { booleanValue: true },
      none: { nullValue: null },
      at: { timestampValue: '2026-12-16T00:00:00Z' },
      owner: { referenceValue: `${DB}/documents/users/u1` },
      pet: { referenceValue: `${DB}/documents/users/u1/pets/p1` },
      spot: { geoPointValue: { latitude: 1, longitude: 2 } },
      raw: { bytesValue: 'AA==' },
      embedding: { mapValue: { fields: { __type__: { stringValue: '__vector__' }, value: { arrayValue: {} } } } },
      address: { mapValue: { fields: { city: { stringValue: 'Seoul' } } } },
      items: {
        arrayValue: {
          values: [
            { mapValue: { fields: { sku: { stringValue: 'x' } } } },
            { mapValue: { fields: { qty: { integerValue: '1' } } } },
          ],
        },
      },
    })

    expect(fields).toEqual([
      { path: 'name', type: 'string' },
      { path: 'age', type: 'integer' },
      { path: 'score', type: 'double' },
      { path: 'ok', type: 'boolean' },
      { path: 'none', type: 'null' },
      { path: 'at', type: 'timestamp' },
      { path: 'owner', type: 'reference', ref: 'users' },
      { path: 'pet', type: 'reference', ref: 'users/{id}/pets' },
      { path: 'spot', type: 'geopoint' },
      { path: 'raw', type: 'bytes' },
      { path: 'embedding', type: 'vector' },
      { path: 'address', type: 'map' },
      { path: 'address.city', type: 'string' },
      { path: 'items', type: 'array' },
      { path: 'items[]', type: 'map' },
      { path: 'items[].sku', type: 'string' },
      { path: 'items[].qty', type: 'integer' },
    ])
  })

  it('writes names with separator characters as JSON strings, leaves out names with a backtick, and lists the same path and type once', () => {
    const fields = fieldsOfDocument({
      'first name': { stringValue: 'a' },
      'a.b': { mapValue: { fields: { c: { integerValue: '1' } } } },
      'has`tick': { stringValue: 'x' },
      tags: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }, { integerValue: '1' }] } },
    })

    expect(fields).toEqual([
      { path: '"first name"', type: 'string' },
      { path: '"a.b"', type: 'map' },
      { path: '"a.b".c', type: 'integer' },
      { path: 'tags', type: 'array' },
      { path: 'tags[]', type: 'string' },
      { path: 'tags[]', type: 'integer' },
    ])
  })

  it('only the top level (nested false), without the values to skip (skip)', () => {
    const fields = fieldsOfDocument(
      {
        a: { mapValue: { fields: { b: { stringValue: 'x' } } } },
        cut: { mapValue: { fields: { __unknown__: { booleanValue: true } } } },
      },
      { nested: false, skip: (value) => value.mapValue?.fields?.__unknown__ !== undefined },
    )

    expect(fields).toEqual([{ path: 'a', type: 'map' }])
  })

  it('walks only to depth 4, with a limit on the number of paths walked in one document', () => {
    const deep = fieldsOfDocument({
      a: {
        mapValue: {
          fields: {
            b: {
              mapValue: {
                fields: { c: { mapValue: { fields: { d: { mapValue: { fields: { e: { stringValue: 'x' } } } } } } } },
              },
            },
          },
        },
      },
    })

    expect(deep.map((field) => field.path)).toEqual(['a', 'a.b', 'a.b.c', 'a.b.c.d'])

    const wide: { [key: string]: { stringValue: string } } = {}

    for (let index = 0; index < DOCUMENT_FIELD_WALK_LIMIT + 50; index += 1) {
      wide[`f${index}`] = { stringValue: 'x' }
    }

    expect(fieldsOfDocument(wide)).toHaveLength(DOCUMENT_FIELD_WALK_LIMIT)
  })
})
