import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  flushSchema,
  forgetSchema,
  loadSchema,
  minuteOf,
  noteSchemaChildren,
  noteSchemaCollectionIds,
  noteSchemaDocuments,
  noteSchemaEmpty,
  noteSchemaGroups,
  noteSchemaScan,
  resetSchemaStoreForTest,
  SCHEMA_FIELD_LIMIT,
  SCHEMA_FIELD_RETENTION_MINUTES,
  SCHEMA_INDEX_KEY,
  SCHEMA_KEY_PREFIX,
  schemaSignalOf,
  toSchema,
} from '../entrypoints/app.content/firestore/schema/store'

// **This is a regression test.** Script stage 4 (2026-12-16): the store of the database structure
// (firestore/schema/store.ts): saving, rewriting, limits, and the scan dot.
// What it protects:
//  - One `storage.local` key per database. It is grouped by path shape, with the types and the minute last seen for
//    each field. **Values and document IDs are not kept.**
//  - A write merges with what is stored (nothing from another tab is lost). Changes not written yet can be read too.
//  - When the whole top-level list was received, top-level collections missing from it are removed with everything
//    below them. A field not seen for over 30 days, although documents are being seen, is removed. A document with only
//    some of its fields does not move that reference point. 300 fields per collection.
//  - The dot: shown when there is a collection or group first seen after the last Scan. None if there has never been a
//    scan.
//  - For MongoDB compatibility nothing is collected and what is there is deleted. A stored value of the wrong shape is
//    discarded.

const DB = 'projects/demo/databases/(default)'
const KEY = SCHEMA_KEY_PREFIX + DB

const doc = (path: string, fields: object) => ({ name: `${DB}/documents/${path}`, fields })

beforeEach(() => {
  resetSchemaStoreForTest()
})

afterEach(() => {
  vi.useRealTimers()
})

async function stored(): Promise<any> {
  return (await fakeBrowser.storage.local.get(KEY))[KEY]
}

describe('collecting and writing', () => {
  it('documents → path shapes, ancestors, field types; what is written has no values or document IDs', async () => {
    noteSchemaDocuments(
      [
        doc('users/u-secret/orders/o1', { total: { doubleValue: 9.5 }, note: { stringValue: 'Seoul-secret' } }),
        doc('users/u-secret/orders/o2', { total: { integerValue: '3' } }),
      ],
      { now: 100 },
    )
    await flushSchema()

    const schema = await stored()

    expect(Object.keys(schema.c).sort()).toEqual(['users', 'users/{id}/orders'])
    expect(schema.c['users/{id}/orders']).toMatchObject({
      s: 100,
      a: 100,
      d: 100,
      w: 100,
      f: { total: ['id', 100], note: ['s?', 100] },
    })
    expect(schema.c.users).toEqual({ s: 100, a: 100 })
    expect(JSON.stringify(schema)).not.toContain('secret')
    expect((await fakeBrowser.storage.local.get(SCHEMA_INDEX_KEY))[SCHEMA_INDEX_KEY][DB]?.[0]).toBe(100)
  })

  it('changes can be read before they are written, and a write merges with what another tab wrote', async () => {
    await fakeBrowser.storage.local.set({
      [KEY]: { v: 1, u: 50, c: { logs: { s: 50, a: 50, d: 50, f: { level: ['s', 50] } } } },
    })

    noteSchemaDocuments([doc('users/u1', { name: { stringValue: 'a' } })], { now: 100 })

    expect(Object.keys((await loadSchema(DB)).c).sort()).toEqual(['logs', 'users'])

    await flushSchema()
    expect(Object.keys((await stored()).c).sort()).toEqual(['logs', 'users'])
  })

  it('a document with only some of the fields (mask) adds its fields but does not move the reference point of the 30-day rule', async () => {
    noteSchemaDocuments([doc('users/u1', { name: { stringValue: 'a' } })], { now: 100, partial: true })

    expect((await loadSchema(DB)).c.users).toEqual({ s: 100, a: 100, f: { name: ['s', 100] } })
  })

  it('removes a field not seen for over 30 days from a collection that is being seen, and keeps the fields of a collection that is not', async () => {
    const old = 1_000
    const later = old + SCHEMA_FIELD_RETENTION_MINUTES + 10

    noteSchemaDocuments(
      [doc('users/u1', { gone: { stringValue: 'x' } }), doc('logs/l1', { level: { stringValue: 'x' } })],
      {
        now: old,
      },
    )
    noteSchemaDocuments([doc('users/u2', { kept: { stringValue: 'x' } })], { now: later })

    const schema = await loadSchema(DB)

    expect(Object.keys(schema.c.users?.f ?? {})).toEqual(['kept'])
    expect(Object.keys(schema.c.logs?.f ?? {})).toEqual(['level'])
  })

  it('removes top-level collections missing from a complete top-level list with everything below them, and changes nothing when the list is not complete', async () => {
    noteSchemaDocuments([doc('old/o1/sub/s1', { a: { stringValue: 'x' } }), doc('users/u1', {})], { now: 100 })
    noteSchemaCollectionIds(DB, '', ['users', 'fresh'], { complete: false, now: 200 })

    expect(Object.keys((await loadSchema(DB)).c).sort()).toEqual(['fresh', 'old', 'old/{id}/sub', 'users'])

    noteSchemaCollectionIds(DB, '', ['users', 'fresh'], { complete: true, now: 300 })

    expect(Object.keys((await loadSchema(DB)).c).sort()).toEqual(['fresh', 'users'])
  })

  it('a list of collections under a document goes below the shape of its parent, without the IDs that are not accepted', async () => {
    noteSchemaChildren(DB, 'users/u1', ['orders', '__x__', 'a/b'], { now: 100 })

    expect(Object.keys((await loadSchema(DB)).c).sort()).toEqual(['users', 'users/{id}/orders'])
  })

  it('300 fields per collection, and above that those not seen for longest are removed first', async () => {
    const fields: { [key: string]: { stringValue: string } } = {}

    for (let index = 0; index < SCHEMA_FIELD_LIMIT; index += 1) {
      fields[`f${index}`] = { stringValue: 'x' }
    }

    noteSchemaDocuments([doc('wide/w1', fields)], { now: 100, partial: true })
    noteSchemaDocuments([doc('wide/w2', { newest: { stringValue: 'x' } })], { now: 200, partial: true })

    const kept = Object.keys((await loadSchema(DB)).c.wide?.f ?? {})

    expect(kept).toHaveLength(SCHEMA_FIELD_LIMIT)
    expect(kept).toContain('newest')
  })
})

describe('fields missing in some documents (?)', () => {
  // 2026-12-18: if `deleted` is in only a few documents, `where('deleted', '==', false)` counts only those few. When
  // two or more documents with all their fields have been seen, missing fields get `?`.
  const fieldsOf = async (shape: string) => (await loadSchema(DB)).c[shape]?.f ?? {}

  it('marks with ? a known field that is not in a document with all its fields, and a field that first appears after a complete document was seen; once added, the mark stays', async () => {
    noteSchemaDocuments([doc('members/m1', { name: { stringValue: 'a' }, deleted: { booleanValue: false } })], {
      now: 10,
    })
    expect(await fieldsOf('members')).toEqual({ name: ['s', 10], deleted: ['b', 10] })

    noteSchemaDocuments([doc('members/m2', { name: { stringValue: 'b' }, age: { integerValue: '3' } })], { now: 11 })
    expect(await fieldsOf('members')).toEqual({ name: ['s', 11], deleted: ['b?', 10], age: ['i?', 11] })

    noteSchemaDocuments([doc('members/m3', { name: { stringValue: 'c' }, deleted: { booleanValue: true } })], {
      now: 12,
    })
    expect((await fieldsOf('members')).deleted).toEqual(['b?', 12])
  })

  it('counts a field inside a map as missing only in documents that have the map, and does not mark fields of array elements', async () => {
    noteSchemaDocuments(
      [
        doc('stores/s1', {
          staff: { mapValue: { fields: { seoul: { integerValue: '1' } } } },
          items: { arrayValue: { values: [{ mapValue: { fields: { sku: { stringValue: 'x' } } } }] } },
        }),
        doc('stores/s2', { items: { arrayValue: { values: [{ mapValue: { fields: {} } }] } } }),
        doc('stores/s3', { staff: { mapValue: { fields: { busan: { integerValue: '2' } } } } }),
      ],
      { now: 20 },
    )

    const fields = await fieldsOf('stores')

    expect(fields.staff?.[0]).toBe('m?')
    expect(fields['staff.seoul']?.[0]).toBe('i?')
    expect(fields['staff.busan']?.[0]).toBe('i?')
    expect(fields.items?.[0]).toBe('a?')
    expect(fields['items[]']?.[0]).toBe('m')
    expect(fields['items[].sku']?.[0]).toBe('s')
  })

  it('does not count fields as missing for a document with only some of its fields or one seen only at the top level', async () => {
    noteSchemaDocuments([doc('logs/l1', { level: { stringValue: 'x' }, at: { integerValue: '1' } })], { now: 30 })
    noteSchemaDocuments([doc('logs/l2', { level: { stringValue: 'y' } })], { now: 31, partial: true })
    noteSchemaDocuments([doc('logs/l3', { level: { stringValue: 'z' } })], { now: 32, nested: false })

    expect(await fieldsOf('logs')).toEqual({ level: ['s', 32], at: ['i', 30] })
  })

  it('merges types across documents: number, string, null', async () => {
    noteSchemaDocuments(
      [
        doc('products/p1', { price: { integerValue: '1000' } }),
        doc('products/p2', { price: { stringValue: '35000' } }),
        doc('products/p3', { price: { nullValue: null } }),
      ],
      { now: 40 },
    )

    const [codes] = (await fieldsOf('products')).price ?? ['']

    expect(new Set(codes)).toEqual(new Set(['i', 's', 'n']))
  })
})

describe('the dot and Scan', () => {
  it('no dot without a scan, and a dot when a collection or group was first seen after the scan', async () => {
    const at = Date.UTC(2026, 11, 16, 5, 2)
    const scanned = minuteOf(at)

    noteSchemaDocuments([doc('users/u1', {})], { now: scanned - 5 })
    expect(schemaSignalOf(DB)).toEqual({ dot: false, scan: null })

    noteSchemaScan(DB, { at, n: 24 })
    expect(schemaSignalOf(DB)).toEqual({ dot: false, scan: { at, n: 24 } })

    noteSchemaDocuments([doc('users/u2', {})], { now: scanned + 3 })
    expect(schemaSignalOf(DB).dot).toBe(false)

    noteSchemaGroups(DB, ['events'], scanned + 3)
    expect(schemaSignalOf(DB).dot).toBe(true)

    noteSchemaScan(DB, { at: at + 10 * 60_000, n: 25 })
    expect(schemaSignalOf(DB).dot).toBe(false)

    noteSchemaEmpty(DB, 'logs', minuteOf(at) + 20)
    expect(schemaSignalOf(DB).dot).toBe(true)
  })

  it('does not record the ID of a known path as a group, and if the group was seen first, that is when the collection was first seen', async () => {
    noteSchemaDocuments([doc('users/u1', {})], { now: 100 })
    noteSchemaGroups(DB, ['users', 'orders'], 110)
    noteSchemaChildren(DB, 'users/u1', ['orders'], { now: 120 })

    const schema = await loadSchema(DB)

    expect(schema.g).toEqual({ orders: 110 })
    expect(schema.c['users/{id}/orders']?.a).toBe(110)
  })
})

describe('deleting and reading', () => {
  it('deletes it and collects no more for MongoDB compatibility', async () => {
    noteSchemaDocuments([doc('users/u1', {})], { now: 100 })
    await flushSchema()
    expect(await stored()).toBeDefined()

    forgetSchema(DB)
    noteSchemaDocuments([doc('users/u2', {})], { now: 110 })
    await flushSchema()

    expect(await stored()).toBeUndefined()
    expect((await loadSchema(DB)).c).toEqual({})
  })

  it('discards a stored value of the wrong shape', () => {
    expect(toSchema(null)).toEqual({ v: 1, u: 0, c: {} })
    expect(
      toSchema({
        u: 5,
        c: {
          users: { s: 1, a: 1, f: { name: ['s', 1], bad: ['?', 1], tick: ['s', 'x'], 'a`b': ['s', 1] } },
          'users/u1': { s: 1, a: 1 },
          broken: { s: 'x' },
        },
        g: { events: 3, __x__: 1, bad: 'x' },
        scan: { at: 'x', n: 1 },
      }),
    ).toEqual({ v: 1, u: 5, c: { users: { s: 1, a: 1, f: { name: ['s', 1] } } }, g: { events: 3 } })
  })
})
