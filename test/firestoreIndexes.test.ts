import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  FIRESTORE_FIELDS_PER_MESSAGE_LIMIT,
  FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT,
  FIRESTORE_INDEXES_PER_MESSAGE_LIMIT,
  firestoreIndexesFileOf,
  hasNextPage,
  indexIdOf,
  isFirestoreFieldListWithinLimits,
  readFirestoreFieldList,
  readFirestoreFieldRecord,
  readFirestoreIndexList,
  readFirestoreIndexRecord,
} from '../utils/firestoreIndexes'

// **This is a regression test.** The pure functions behind the advanced export of Firestore > Indexes (2026-09-30): the
// allowlist of the bridge (utils/firestoreIndexes.ts) and the making of `firestore.indexes.json`. This is the spec of a
// new behavior, so it pins "the correct behavior".
//
// **The expected output is firebase-tools itself.** The `*.response.json` files in test/fixtures/firestore-indexes/ are
// responses received on 2026-09-30 with read-only GETs from three databases of `firexport-test` ((default), Enterprise
// Native `enerprise-mode`, Enterprise MongoDB compatible `enter-mongo`), with both the console's filter and the CLI's
// filter (URLs and keys are not included). The `*.firebase-tools*.json` files are those responses **fed as they are to
// `FirestoreApi#makeIndexSpec` of firebase-tools 15.12.0** and printed the way the CLI does (including the
// `__default__` filtering of `listFieldOverrides`; done with a scratch script that is not committed). Our result must
// equal that text **down to the byte**. `synthetic.*` is a hand-made response that goes through every branch of the
// sorting, with its expected output made the same way (`localeCompare` of collection groups, where `Upper` comes after
// `lower10`; scope, apiScope, density, multikey, unique, vector dimension, TTL). The expected outputs were made in the
// default locale en-US: like the CLI, we use `localeCompare` of the default locale (in a shell with the POSIX locale,
// `synthetic` may differ).
//
// **There is one difference from the CLI.** The CLI asks for the field list with
// `usesAncestorConfig=false OR ttlConfig:*`, and the console only with `usesAncestorConfig:false`. The seed's
// `fx_ttl_only/deleteAt` (a field with only a TTL) is in the CLI's output and not in ours (the console's response).
// That difference is pinned here.
//
// **What this does not prove**: that the console's (`clients6`) response has the same shape as this googleapis response
// goes only as far as the measurement of 2026-09-30 (a network dump). If firebase-tools changes (sorting, fields),
// these expected outputs become outdated, and then they have to be made again with a scratch script.

const DATABASES = ['default', 'enerprise-mode', 'enter-mongo'] as const

// Fixtures are read through process.cwd() even without happy-dom (the same shape as the other suites).
function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/firestore-indexes/${name}`), 'utf8')
}

function json(name: string): any {
  return JSON.parse(fixture(name))
}

function ourFile(database: string, fields: 'console' | 'cli' = 'console'): string {
  const indexes = readFirestoreIndexList(json(`${database}.indexes.response.json`))
  const fieldList = readFirestoreFieldList(json(`${database}.fields-${fields}.response.json`))

  if (indexes === null || fieldList === null) {
    throw new Error('fixture is not a list response')
  }

  return firestoreIndexesFileOf(indexes, fieldList).text
}

describe('firestore.indexes.json: identical to firebase-tools down to the byte', () => {
  it.each(DATABASES)(
    "%s: the text made from the console's two responses equals the output of the CLI's makeIndexSpec",
    (database) => {
      expect(ourFile(database)).toBe(fixture(`${database}.firebase-tools.json`))
    },
  )

  it.each(DATABASES)('%s: what crossed the bridge (filtered twice) is the same too', (database) => {
    const once = readFirestoreIndexList(json(`${database}.indexes.response.json`)) ?? []
    const fields = readFirestoreFieldList(json(`${database}.fields-console.response.json`)) ?? []
    const twice = readFirestoreIndexList({ indexes: JSON.parse(JSON.stringify(once)) }) ?? []
    const fieldsTwice = readFirestoreFieldList({ fields: JSON.parse(JSON.stringify(fields)) }) ?? []

    expect(twice).toStrictEqual(once)
    expect(fieldsTwice).toStrictEqual(fields)
    expect(firestoreIndexesFileOf(twice, fieldsTwice).text).toBe(fixture(`${database}.firebase-tools.json`))
  })

  it("every branch of the sorting (hand-made response) equals the CLI's output", () => {
    const indexes = readFirestoreIndexList(json('synthetic.indexes.response.json')) ?? []
    const fields = readFirestoreFieldList(json('synthetic.fields.response.json')) ?? []

    expect(indexes).toHaveLength(21)
    expect(fields).toHaveLength(7)
    expect(firestoreIndexesFileOf(indexes, fields).text).toBe(fixture('synthetic.firebase-tools.json'))
  })

  it('one line break at the end, no BOM, two-space indent: exactly the text the CLI prints', () => {
    const text = ourFile('default')

    expect(text.endsWith('}\n')).toBe(true)
    expect(text.endsWith('\n\n')).toBe(false)
    expect(text.charCodeAt(0)).toBe('{'.charCodeAt(0))
    expect(text.split('\n')[1]).toBe('  "indexes": [')
  })

  it('does not change the input lists: exporting the received lists twice gives the same result', () => {
    const indexes = readFirestoreIndexList(json('synthetic.indexes.response.json')) ?? []
    const fields = readFirestoreFieldList(json('synthetic.fields.response.json')) ?? []
    const before = JSON.stringify({ indexes, fields })

    const first = firestoreIndexesFileOf(indexes, fields).text
    const second = firestoreIndexesFileOf(indexes, fields).text

    expect(second).toBe(first)
    expect(JSON.stringify({ indexes, fields })).toBe(before)
  })
})

describe('difference from the CLI: a field with only a TTL (fx_ttl_only/deleteAt)', () => {
  it("is in the CLI's output made from the response to the CLI's filter", () => {
    const cli = fixture('default.firebase-tools.cli-filter.json')

    expect(cli).toContain('"collectionGroup": "fx_ttl_only"')
    expect(cli).toContain('"fieldPath": "deleteAt"')
  })

  it("is not in the console's response, and not in our file either", () => {
    expect(fixture('default.fields-console.response.json')).not.toContain('fx_ttl_only')
    expect(ourFile('default')).not.toContain('fx_ttl_only')
    expect(ourFile('default')).not.toContain('deleteAt')
  })

  it("differs only in the input: the same builder given the CLI's response equals the CLI's output down to the byte", () => {
    expect(ourFile('default', 'cli')).toBe(fixture('default.firebase-tools.cli-filter.json'))
    expect(ourFile('default', 'cli')).not.toBe(ourFile('default'))
  })

  it('the console also receives a field with both an index exemption and a TTL (fx_ttl/expireAt): ttl: true', () => {
    const { spec } = firestoreIndexesFileOf(
      [],
      readFirestoreFieldList(json('default.fields-console.response.json')) ?? [],
    )

    expect(spec.fieldOverrides.find((field) => field.collectionGroup === 'fx_ttl')).toEqual({
      collectionGroup: 'fx_ttl',
      fieldPath: 'expireAt',
      ttl: true,
      indexes: [],
    })
  })
})

describe('the shapes of the three real databases', () => {
  it('(default): 12 composite (vector, array, __name__ in both directions, backtick path, collection group), 3 field settings (__default__ is left out)', () => {
    const { spec } = firestoreIndexesFileOf(
      readFirestoreIndexList(json('default.indexes.response.json')) ?? [],
      readFirestoreFieldList(json('default.fields-console.response.json')) ?? [],
    )

    expect(spec.indexes).toHaveLength(12)
    expect(spec.fieldOverrides.map((field) => `${field.collectionGroup}/${field.fieldPath}`)).toEqual([
      'fx_basic/note',
      'fx_group/kind',
      'fx_ttl/expireAt',
    ])
    expect(spec.indexes.find((index) => index.collectionGroup === 'fx_vectors')?.fields.at(-1)).toEqual({
      fieldPath: 'embedding',
      vectorConfig: { dimension: 3, flat: {} },
    })
    expect(spec.indexes.find((index) => index.collectionGroup === 'fx_group')?.queryScope).toBe('COLLECTION_GROUP')
  })

  it('Enterprise Native: density SPARSE_ANY, no __name__', () => {
    const { spec } = firestoreIndexesFileOf(
      readFirestoreIndexList(json('enerprise-mode.indexes.response.json')) ?? [],
      readFirestoreFieldList(json('enerprise-mode.fields-console.response.json')) ?? [],
    )

    expect(spec.indexes).toHaveLength(1)
    expect(spec.indexes[0]?.density).toBe('SPARSE_ANY')
    expect(JSON.stringify(spec)).not.toContain('__name__')
    expect(spec.fieldOverrides).toEqual([])
  })

  it('Enterprise MongoDB compatible: apiScope MONGODB_COMPATIBLE_API, DENSE + multikey, unique', () => {
    const { spec } = firestoreIndexesFileOf(
      readFirestoreIndexList(json('enter-mongo.indexes.response.json')) ?? [],
      readFirestoreFieldList(json('enter-mongo.fields-console.response.json')) ?? [],
    )

    expect(spec.indexes.map((index) => [index.apiScope, index.density, index.multikey, index.unique])).toEqual([
      ['MONGODB_COMPATIBLE_API', 'SPARSE_ANY', undefined, true],
      ['MONGODB_COMPATIBLE_API', 'DENSE', true, undefined],
    ])
  })
})

describe('the allowlist: readFirestoreIndexRecord, readFirestoreFieldRecord', () => {
  const NAME = 'projects/p/databases/(default)/collectionGroups/users/indexes/CICAgOjXh4EK'
  const FIELD_NAME = 'projects/p/databases/(default)/collectionGroups/users/fields/email'

  it('index: carries only the definition and drops unknown fields at every level', () => {
    const record = readFirestoreIndexRecord({
      name: NAME,
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING', plantedFieldKey: 'PLANTED' },
        { fieldPath: 'v', vectorConfig: { dimension: 3, flat: { plantedInner: 'PLANTED' }, plantedVector: 1 } },
      ],
      state: 'READY',
      density: 'SPARSE_ALL',
      apiScope: 'ANY_API',
      multikey: false,
      unique: true,
      plantedTopKey: 'PLANTED',
      etag: 'PLANTED_ETAG',
    })

    expect(record).toStrictEqual({
      name: NAME,
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'v', vectorConfig: { dimension: 3, flat: {} } },
      ],
      state: 'READY',
      apiScope: 'ANY_API',
      density: 'SPARSE_ALL',
      multikey: false,
      unique: true,
    })
    expect(JSON.stringify(record)).not.toContain('PLANTED')
  })

  it('field setting: does not carry usesAncestorConfig, ancestorField or reverting, and carries only the state of the TTL', () => {
    const record = readFirestoreFieldRecord({
      name: FIELD_NAME,
      indexConfig: {
        indexes: [{ queryScope: 'COLLECTION', fields: [{ fieldPath: 'email', order: 'ASCENDING' }], state: 'READY' }],
        usesAncestorConfig: false,
        ancestorField: 'projects/p/databases/(default)/collectionGroups/__default__/fields/*',
        reverting: false,
      },
      ttlConfig: { state: 'ACTIVE', plantedTtl: 'PLANTED' },
    })

    expect(record).toStrictEqual({
      name: FIELD_NAME,
      indexConfig: {
        indexes: [{ fields: [{ fieldPath: 'email', order: 'ASCENDING' }], queryScope: 'COLLECTION', state: 'READY' }],
      },
      ttlConfig: { state: 'ACTIVE' },
    })
    expect(JSON.stringify(record)).not.toMatch(/ancestor|reverting|PLANTED/)
  })

  it('TTL: an object means present (even without a state), null and strings mean absent', () => {
    expect(readFirestoreFieldRecord({ name: FIELD_NAME, indexConfig: {}, ttlConfig: {} })?.ttlConfig).toEqual({})
    expect(readFirestoreFieldRecord({ name: FIELD_NAME, indexConfig: {}, ttlConfig: null })).toStrictEqual({
      name: FIELD_NAME,
      indexConfig: {},
    })
    expect(readFirestoreFieldRecord({ name: FIELD_NAME, indexConfig: {}, ttlConfig: 'on' })?.ttlConfig).toBeUndefined()
  })

  it("a missing indexConfig is an empty one (the CLI's `indexes || []`)", () => {
    expect(readFirestoreFieldRecord({ name: FIELD_NAME })).toStrictEqual({ name: FIELD_NAME, indexConfig: {} })
  })

  it.each<[string, unknown]>([
    ['no name', { fields: [] }],
    ['the name does not have the shape of an index (fields)', { name: FIELD_NAME, fields: [] }],
    ['the name has an extra segment', { name: `${NAME}/more`, fields: [] }],
    ['the name has no collectionGroups', { name: 'projects/p/databases/d/indexes/X', fields: [] }],
    ['fields is not an array', { name: NAME, fields: { a: 1 } }],
    ['no fields', { name: NAME }],
    ['the field path is an empty string', { name: NAME, fields: [{ fieldPath: '', order: 'ASCENDING' }] }],
    [
      'the field path has 1,501 characters',
      { name: NAME, fields: [{ fieldPath: 'a'.repeat(1_501), order: 'ASCENDING' }] },
    ],
    [
      '101 fields',
      { name: NAME, fields: Array.from({ length: 101 }, (_, i) => ({ fieldPath: `f${i}`, order: 'ASCENDING' })) },
    ],
    ['order is lowercase', { name: NAME, fields: [{ fieldPath: 'a', order: 'ascending' }] }],
    ['order has 41 characters', { name: NAME, fields: [{ fieldPath: 'a', order: 'A'.repeat(41) }] }],
    ['arrayConfig is a number', { name: NAME, fields: [{ fieldPath: 'a', arrayConfig: 1 }] }],
    ['vector dimension 0', { name: NAME, fields: [{ fieldPath: 'v', vectorConfig: { dimension: 0, flat: {} } }] }],
    [
      'vector dimension 4,097',
      { name: NAME, fields: [{ fieldPath: 'v', vectorConfig: { dimension: 4_097, flat: {} } }] },
    ],
    ['vector dimension 1.5', { name: NAME, fields: [{ fieldPath: 'v', vectorConfig: { dimension: 1.5, flat: {} } }] }],
    [
      'vector flat is a string',
      { name: NAME, fields: [{ fieldPath: 'v', vectorConfig: { dimension: 3, flat: 'x' } }] },
    ],
    ['a space in queryScope', { name: NAME, queryScope: 'COLLECTION GROUP', fields: [] }],
    ['density is a number', { name: NAME, density: 2, fields: [] }],
    ['multikey is a string', { name: NAME, multikey: 'true', fields: [] }],
    ['unique is null', { name: NAME, unique: null, fields: [] }],
    [
      'the collection group in the name has 1,501 characters',
      { name: NAME.replace('users', 'u'.repeat(1_501)), fields: [] },
    ],
  ])('index: %s: drops the item (not just that one field)', (_label, raw) => {
    expect(readFirestoreIndexRecord(raw)).toBeNull()
  })

  it('carries vector dimensions 1, 4,096 and 2,048', () => {
    for (const dimension of [1, 2_048, 4_096]) {
      expect(
        readFirestoreIndexRecord({ name: NAME, fields: [{ fieldPath: 'v', vectorConfig: { dimension, flat: {} } }] })
          ?.fields[0]?.vectorConfig,
      ).toEqual({ dimension, flat: {} })
    }
  })

  it.each<[string, unknown]>([
    ['the name has the shape of an index', { name: NAME, indexConfig: {} }],
    ['indexConfig is an array', { name: FIELD_NAME, indexConfig: [] }],
    ['indexes is an object', { name: FIELD_NAME, indexConfig: { indexes: {} } }],
    [
      'an index has no fields (the CLI reads the first field)',
      { name: FIELD_NAME, indexConfig: { indexes: [{ queryScope: 'COLLECTION', fields: [] }] } },
    ],
    [
      '101 indexes',
      {
        name: FIELD_NAME,
        indexConfig: {
          indexes: Array.from({ length: 101 }, () => ({ fields: [{ fieldPath: 'email', order: 'ASCENDING' }] })),
        },
      },
    ],
    ['the TTL state is lowercase', { name: FIELD_NAME, indexConfig: {}, ttlConfig: { state: 'active' } }],
  ])('field setting: %s: drops the item', (_label, raw) => {
    expect(readFirestoreFieldRecord(raw)).toBeNull()
  })

  it('filtering twice gives the same result, which is what the receiving side does', () => {
    const index = readFirestoreIndexRecord(json('synthetic.indexes.response.json').indexes[10])
    const field = readFirestoreFieldRecord(json('synthetic.fields.response.json').fields[3])

    expect(readFirestoreIndexRecord(index)).toStrictEqual(index)
    expect(readFirestoreFieldRecord(field)).toStrictEqual(field)
  })
})

describe('lists: readFirestoreIndexList, readFirestoreFieldList, hasNextPage', () => {
  it('the API gives {} when there are no indexes: that is an empty list', () => {
    expect(readFirestoreIndexList({})).toEqual([])
    expect(readFirestoreFieldList({})).toEqual([])
  })

  it.each<[string, unknown]>([
    ['null', null],
    ['array', []],
    ['string', 'x'],
    ['the list is not an array', { indexes: { a: 1 } }],
  ])('gives null when it does not have the shape of a response (%s), so it is not sent', (_label, payload) => {
    expect(readFirestoreIndexList(payload)).toBeNull()
    expect(readFirestoreFieldList(payload === null || Array.isArray(payload) ? payload : { fields: 'x' })).toBeNull()
  })

  it('drops only the malformed items and keeps the rest in order', () => {
    const good = json('default.indexes.response.json').indexes.slice(0, 2)
    const list = readFirestoreIndexList({ indexes: [good[0], { name: 'bad' }, null, 'x', good[1]] })

    expect(list?.map(indexIdOf)).toEqual(['CICAgOjXh4EJ', 'CICAgJj7z4EJ'])
  })

  it('a list over the limit is null as a whole: a cut list is not sent as if it were everything', () => {
    const one = json('default.indexes.response.json').indexes[0]
    const field = json('default.fields-console.response.json').fields[1]

    expect(readFirestoreIndexList({ indexes: Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT).fill(one) })).toHaveLength(
      FIRESTORE_INDEXES_PER_MESSAGE_LIMIT,
    )
    expect(readFirestoreIndexList({ indexes: Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT + 1).fill(one) })).toBeNull()
    expect(readFirestoreFieldList({ fields: Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT).fill(field) })).toHaveLength(
      FIRESTORE_FIELDS_PER_MESSAGE_LIMIT,
    )
    expect(readFirestoreFieldList({ fields: Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT + 1).fill(field) })).toBeNull()
  })

  // Review of 2026-09-30: there were only limits per field, so they multiplied: 2,000 field settings × 100 indexes per
  // setting × 100 fields per index. A forged message that refers to the same object over and over crosses structured
  // clone in a few KB, but the filter creates a new object for each position, so it grew to 20 million objects
  // (measured: 1.7GB).
  describe('the sum of index fields that a list of field settings carries', () => {
    const FIELD_NAME = 'projects/p/databases/(default)/collectionGroups/users/fields/email'

    /**
     * One field setting with `indexes` indexes of `fields` fields each. The objects inside are all **the same one**
     * (the shape of the forgery).
     */
    function shared(indexes: number, fields: number) {
      const field = { fieldPath: 'x', order: 'ASCENDING' }
      const index = { queryScope: 'COLLECTION', fields: Array(fields).fill(field) }

      return { name: FIELD_NAME, indexConfig: { indexes: Array(indexes).fill(index) } }
    }

    it('carries the upper end of a real list (2,000 field settings × 6 indexes × 1 field) unchanged', () => {
      const list = readFirestoreFieldList({ fields: Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT).fill(shared(6, 1)) })

      expect(list).toHaveLength(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT)
      expect(list?.at(-1)?.indexConfig.indexes).toHaveLength(6)
    })

    it('carries a sum equal to the limit, and drops the whole message when it is one over (not just the item)', () => {
      // Two times 100 indexes × 100 fields = 10,000 is exactly the limit.
      expect(FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT).toBe(20_000)

      const atLimit = readFirestoreFieldList({ fields: [shared(100, 100), shared(100, 100)] })

      expect(atLimit).toHaveLength(2)
      expect(isFirestoreFieldListWithinLimits(atLimit ?? [])).toBe(true)
      expect(readFirestoreFieldList({ fields: [shared(100, 100), shared(100, 100), shared(1, 1)] })).toBeNull()
      // It is null even if what went over is toward the front of the list, and even if a sound item follows.
      expect(
        readFirestoreFieldList({ fields: [shared(100, 100), shared(100, 100), shared(1, 1), shared(0, 0)] }),
      ).toBeNull()
    })

    it('drops a forged message that refers to the same object over and over (2,000 × 100 × 100) before it grows', () => {
      const payload = { fields: Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT).fill(shared(100, 100)) }

      // Structured clone preserves sharing, so this message crosses in a few KB.
      const cloned = structuredClone(payload)
      expect(cloned.fields[0]).toBe(cloned.fields.at(-1))

      const started = performance.now()

      expect(readFirestoreFieldList(cloned)).toBeNull()
      // Before the fix, creating 20 million objects took several seconds (and 1.7GB). Now it stops at the 20 thousand
      // within the limit.
      expect(performance.now() - started).toBeLessThan(1_000)
    })

    it('counts the fields of items that will be dropped as malformed too: what is bounded is the amount of filtering work', () => {
      const bad = { ...shared(100, 100), ttlConfig: { state: 'not an enum' } }

      expect(readFirestoreFieldList({ fields: [bad] })).toEqual([])
      expect(readFirestoreFieldList({ fields: [bad, bad, shared(1, 1)] })).toBeNull()
    })

    it('for the list of composite indexes, 1,000 × 100 is itself the limit of the sum: carries it even when completely full', () => {
      const field = { fieldPath: 'x', order: 'ASCENDING' }
      const index = {
        name: 'projects/p/databases/(default)/collectionGroups/users/indexes/A',
        fields: Array(100).fill(field),
      }
      const list = readFirestoreIndexList({ indexes: Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT).fill(index) })

      expect(list).toHaveLength(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT)
    })

    it('reading a single one (readFirestoreFieldRecord) is bounded only by the limits per field', () => {
      expect(readFirestoreFieldRecord(shared(100, 100))?.indexConfig.indexes).toHaveLength(100)
      expect(readFirestoreFieldRecord(shared(101, 1))).toBeNull()
    })

    it('isFirestoreFieldListWithinLimits: looks at both the number of items and the sum of index fields', () => {
      const small = readFirestoreFieldRecord(shared(1, 1))
      const big = readFirestoreFieldRecord(shared(100, 100))

      if (small === null || big === null) {
        throw new Error('fixture')
      }

      expect(isFirestoreFieldListWithinLimits([])).toBe(true)
      expect(isFirestoreFieldListWithinLimits([big, big])).toBe(true)
      expect(isFirestoreFieldListWithinLimits([big, big, small])).toBe(false)
      expect(isFirestoreFieldListWithinLimits(Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT).fill(small))).toBe(true)
      expect(isFirestoreFieldListWithinLimits(Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT + 1).fill(small))).toBe(false)
    })
  })

  it.each<[unknown, boolean]>([
    [{ indexes: [], nextPageToken: 'abc' }, true],
    [{ indexes: [], nextPageToken: '' }, false],
    [{ indexes: [] }, false],
    [{ nextPageToken: 1 }, false],
    [null, false],
  ])('hasNextPage(%j) = %s', (payload, expected) => {
    expect(hasNextPage(payload)).toBe(expected)
  })
})
