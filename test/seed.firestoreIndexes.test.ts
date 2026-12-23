// Pins the boundary and the shapes of the `firestore-indexes` seed. **These are regression tests, not characterization
// tests**: the assertions here say "it must be this way", not "this is how it happens to be now".
//
// This is the only service whose `--drop` reads a list (the server decides the IDs of composite indexes; see 'one
// exception' in seed-registry.mjs). So on top of the four in seed.registry.test.ts, two more things are protected.
//   1. Only indexes whose shape matches a plan item **exactly one to one** are deleted (`ownedIndexes`). The whole list
//      (`collectionGroups/-`) is not read.
//   2. The canonical form of a shape (`indexKey`) recognizes the shape the server returns. If it did not, apply would
//      try to create what already exists and stop with a 409, and drop would delete nothing. Neither goes wrong
//      silently, but the harness would be useless.
//
// LIVE_* below are responses read from the three databases of the test project on 2026-09-30 (only the project name is
// changed). No network is used; apply and drop run on a fake fetch.

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  fieldMatches,
  firestoreIndexes,
  indexKey,
  ownedIndexes,
  revertRequest,
  shapeOfDatabase,
  writeRequest,
} from '../scripts/seed-firestore-indexes.mjs'
import { serviceByName } from '../scripts/seed-registry.mjs'
import type { SeedItem } from '../scripts/seed-registry.mjs'

const PROJECT = 'unit-test-project'
const DATABASES = ['(default)', 'enerprise-mode', 'enter-mongo'] as const
type Database = (typeof DATABASES)[number]
const EDITION = { '(default)': 'STANDARD', 'enerprise-mode': 'ENTERPRISE', 'enter-mongo': 'ENTERPRISE' } as const

type Field = {
  fieldPath: string
  order?: string
  arrayConfig?: string
  vectorConfig?: { dimension: number; flat: object }
}
type Spec = { queryScope: string; fields: Field[]; [k: string]: unknown }
type Listed = Spec & { name: string }

const asc = (fieldPath: string): Field => ({ fieldPath, order: 'ASCENDING' })
const desc = (fieldPath: string): Field => ({ fieldPath, order: 'DESCENDING' })
const contains = (fieldPath: string): Field => ({ fieldPath, arrayConfig: 'CONTAINS' })
const vector = (fieldPath: string, dimension: number): Field => ({ fieldPath, vectorConfig: { dimension, flat: {} } })

function listed(database: Database, cg: string, id: string, spec: Spec): Listed {
  return { name: `projects/${PROJECT}/databases/${database}/collectionGroups/${cg}/indexes/${id}`, ...spec }
}

const READY = { state: 'READY' }
const STANDARD = { ...READY, density: 'SPARSE_ALL' }

/** Measured 2026-09-30: `GET …/collectionGroups/-/indexes`. Standard has the implicit `__name__` and no apiScope. */
const LIVE_INDEXES: Record<Database, Listed[]> = {
  '(default)': [
    listed('(default)', 'fx_group', 'CICAgOjXh4EJ', {
      queryScope: 'COLLECTION_GROUP',
      ...STANDARD,
      fields: [asc('kind'), desc('n'), desc('__name__')],
    }),
    listed('(default)', 'fx_idshapes', 'CICAgJj7z4EJ', {
      queryScope: 'COLLECTION_GROUP',
      ...STANDARD,
      fields: [asc('k'), asc('v'), asc('__name__')],
    }),
    listed('(default)', 'fx_paging', 'CICAgJiUpoMJ', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [desc('n'), asc('createdAt'), asc('__name__')],
    }),
    listed('(default)', 'fx_basic', 'CICAgJim14AK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('status'), desc('__name__')],
    }),
    listed('(default)', 'fx_basic', 'CICAgOjXh4EK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('status'), desc('total'), desc('__name__')],
    }),
    listed('(default)', 'fx_pagecols', 'CICAgNiroIEK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('a'), asc('b'), asc('__name__')],
    }),
    listed('(default)', 'fx_fieldnames', 'CICAgJj7z4EK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('`a b`'), desc('meta.score'), desc('__name__')],
    }),
    listed('(default)', 'fx_paging', 'CICAgNjpgYIK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('n'), desc('createdAt'), desc('__name__')],
    }),
    listed('(default)', 'fx_vectors', 'CICAgJjF9oIK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('category'), asc('__name__'), vector('embedding', 3)],
    }),
    listed('(default)', 'fx_types', 'CICAgJiUpoMK', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [contains('tags'), desc('createdAt'), desc('__name__')],
    }),
    listed('(default)', 'fx_sparse', 'CICAgOjXh4EL', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('x'), desc('y'), desc('__name__')],
    }),
    listed('(default)', 'fx_types', 'CICAgJj7z4EL', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('flag'), desc('n'), desc('__name__')],
    }),
  ],
  'enerprise-mode': [
    listed('enerprise-mode', 'fx_basic', 'CICAgOjXh4EK', {
      queryScope: 'COLLECTION_GROUP',
      ...READY,
      density: 'SPARSE_ANY',
      fields: [asc('status'), desc('total')],
    }),
  ],
  'enter-mongo': [
    listed('enter-mongo', 'fx_bson', 'CICAgOjXh4EK', {
      queryScope: 'COLLECTION_GROUP',
      ...READY,
      apiScope: 'MONGODB_COMPATIBLE_API',
      density: 'DENSE',
      multikey: true,
      fields: [asc('status'), desc('total')],
    }),
    listed('enter-mongo', 'fx_bson', 'CICAgJiUpoMK', {
      queryScope: 'COLLECTION_GROUP',
      ...READY,
      apiScope: 'MONGODB_COMPATIBLE_API',
      density: 'SPARSE_ANY',
      unique: true,
      fields: [asc('sku')],
    }),
  ],
}

const ANCESTOR = `projects/${PROJECT}/databases/(default)/collectionGroups/__default__/fields/*`
const singleField = (fieldPath: string) => [
  { queryScope: 'COLLECTION', fields: [asc(fieldPath)], state: 'READY' },
  { queryScope: 'COLLECTION', fields: [desc(fieldPath)], state: 'READY' },
  { queryScope: 'COLLECTION', fields: [contains(fieldPath)], state: 'READY' },
]

/**
 * Measured 2026-09-30: `GET …/collectionGroups/{cg}/fields/{f}` (name is left out). **An exempted field has neither
 * `indexes` nor `usesAncestorConfig`**: empty arrays and false disappear from the wire.
 */
const LIVE_FIELDS: Record<string, unknown> = {
  'fx_basic/note': { indexConfig: { ancestorField: ANCESTOR } },
  'fx_group/kind': {
    indexConfig: {
      indexes: [
        { queryScope: 'COLLECTION', fields: [asc('kind')], state: 'READY' },
        { queryScope: 'COLLECTION', fields: [desc('kind')], state: 'READY' },
        { queryScope: 'COLLECTION', fields: [contains('kind')], state: 'READY' },
        { queryScope: 'COLLECTION_GROUP', fields: [asc('kind')], state: 'READY' },
      ],
      ancestorField: ANCESTOR,
    },
  },
  'fx_ttl/expireAt': { indexConfig: { ancestorField: ANCESTOR }, ttlConfig: { state: 'ACTIVE' } },
  'fx_ttl_only/deleteAt': {
    indexConfig: { indexes: singleField('deleteAt'), usesAncestorConfig: true, ancestorField: ANCESTOR },
    ttlConfig: { state: 'ACTIVE' },
  },
}

/** The GET of a field that was never configured (measured). The ancestor's settings show through as they are. */
const untouchedField = (fieldPath: string) => ({
  indexConfig: { indexes: singleField(fieldPath), usesAncestorConfig: true, ancestorField: ANCESTOR },
})

/** Measured 2026-09-30: the two fields of `GET projects/{p}/databases/{db}`. */
const LIVE_DATABASE: Record<Database, Record<string, string>> = {
  '(default)': { databaseEdition: 'STANDARD' },
  'enerprise-mode': { databaseEdition: 'ENTERPRISE', mongodbCompatibleDataAccessMode: 'DATA_ACCESS_MODE_DISABLED' },
  'enter-mongo': { databaseEdition: 'ENTERPRISE', mongodbCompatibleDataAccessMode: 'DATA_ACCESS_MODE_ENABLED' },
}

const planOf = (database?: Database) => firestoreIndexes.plan({ projectId: PROJECT, database })
const itemsOf = (database?: Database) => planOf(database).items
const indexItems = (database?: Database) => itemsOf(database).filter((i) => i.kind === 'index')
const indexOf = (item: SeedItem) => item.index as Record<string, unknown>

function itemById(database: Database, id: string): SeedItem {
  const found = itemsOf(database).find((i) => i.id === id)
  if (!found) throw new Error(`${id} is not in the plan`)
  return found
}

describe('plan: what is seeded', () => {
  it('(default) has more composite indexes than one console page (10), the path where basic pages through the table', () => {
    expect(indexItems().length).toBeGreaterThan(10)
  })

  it('keeps exactly what was made on 2026-09-30, since changing any one shape orphans an existing index', () => {
    // drop recognizes indexes by shape, so if a shape changes here, that real index is never deleted. To change one,
    // run --drop first.
    expect(itemsOf().map((i) => i.id)).toEqual([
      'fx_basic/indexes/COLLECTION:status+,total-',
      'fx_group/indexes/COLLECTION_GROUP:kind+,n-',
      'fx_types/indexes/COLLECTION:tags[],createdAt-',
      'fx_basic/indexes/COLLECTION:status+,__name__-',
      'fx_vectors/indexes/COLLECTION:category+,embedding~3',
      'fx_fieldnames/indexes/COLLECTION:`a b`+,meta.score-',
      'fx_paging/indexes/COLLECTION:n+,createdAt-',
      'fx_paging/indexes/COLLECTION:n-,createdAt+',
      'fx_pagecols/indexes/COLLECTION:a+,b+',
      'fx_sparse/indexes/COLLECTION:x+,y-',
      'fx_idshapes/indexes/COLLECTION_GROUP:k+,v+',
      'fx_types/indexes/COLLECTION:flag+,n-',
      'fx_basic/fields/note',
      'fx_group/fields/kind',
      'fx_ttl/fields/expireAt',
      'fx_ttl_only/fields/deleteAt',
    ])
    expect(itemsOf('enerprise-mode').map((i) => i.id)).toEqual([
      'fx_basic/indexes/COLLECTION_GROUP:status+,total-|SPARSE_ANY',
    ])
    expect(itemsOf('enter-mongo').map((i) => i.id)).toEqual([
      'fx_bson/indexes/COLLECTION_GROUP:status+,total-|MONGODB_COMPATIBLE_API|DENSE|multikey',
      'fx_bson/indexes/COLLECTION_GROUP:sku+|MONGODB_COMPATIBLE_API|SPARSE_ANY|unique',
    ])
  })

  it.each(DATABASES)('%s: shapes are unique, since the server rejects two of the same shape with a 409', (database) => {
    const keys = indexItems(database).map((i) => indexKey(indexOf(i), EDITION[database]))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('Native Enterprise has no multikey, since that database rejects it (2026-09-30)', () => {
    // "Multikey field is not supported for index of this ApiScope". One such item makes apply end with 3.
    expect(indexItems('enerprise-mode').every((i) => !indexOf(i).multikey)).toBe(true)
    expect(indexItems('enerprise-mode').every((i) => !indexOf(i).apiScope)).toBe(true)
  })

  it('every item of enter-mongo has the MongoDB-compatible API scope', () => {
    expect(indexItems('enter-mongo').every((i) => indexOf(i).apiScope === 'MONGODB_COMPATIBLE_API')).toBe(true)
  })

  it('plan throws for an unknown database, since each edition accepts different shapes and nothing is guessed', () => {
    expect(() => firestoreIndexes.plan({ projectId: PROJECT, database: 'other-db' })).toThrow(/Unknown database/)
  })

  it('does not use the slot for document fields (`fields`); the field list of an index is `index.fields`', () => {
    for (const database of DATABASES) {
      expect(itemsOf(database).filter((i) => i.fields !== undefined)).toEqual([])
    }
  })

  it('seeds no documents in the TTL and vector collection groups, since TTL is an engine that deletes', () => {
    const firestore = serviceByName('firestore')
    if (!firestore) throw new Error('the registry has no firestore service')
    const ids = firestore.plan({ projectId: PROJECT }).items.map((i) => String(i.id))
    expect(ids.filter((id) => /^(fx_ttl|fx_ttl_only|fx_vectors)\//.test(id))).toEqual([])
  })

  it('the console address is the indexes tab of that database', () => {
    expect(firestoreIndexes.consoleUrl(PROJECT)).toBe(
      `https://console.firebase.google.com/project/${PROJECT}/firestore/databases/-default-/indexes`,
    )
    expect(firestoreIndexes.consoleUrl(PROJECT, 'enter-mongo')).toBe(
      `https://console.firebase.google.com/project/${PROJECT}/firestore/databases/enter-mongo/indexes`,
    )
  })
})

describe('indexKey: recognizes the shape the server returns', () => {
  it.each(DATABASES)('%s: the indexes of the real list pair up one to one with the plan items', (database) => {
    const edition = EDITION[database]
    const planned = indexItems(database).map((i) => indexKey(indexOf(i), edition))
    const live = LIVE_INDEXES[database].map((ix) => indexKey(ix, edition))
    expect([...live].sort()).toEqual([...planned].sort())
  })

  it('Standard adds the implicit __name__ in the direction of the last order field, before the vector field if there is one', () => {
    const key = (fields: Field[]) => indexKey({ queryScope: 'COLLECTION', fields }, 'STANDARD')
    expect(key([asc('status'), desc('total')])).toBe(key([asc('status'), desc('total'), desc('__name__')]))
    expect(key([asc('status'), desc('total')])).not.toBe(key([asc('status'), desc('total'), asc('__name__')]))
    expect(key([contains('tags')])).toBe(key([contains('tags'), asc('__name__')]))
    expect(key([asc('category'), vector('embedding', 3)])).toBe(
      key([asc('category'), asc('__name__'), vector('embedding', 3)]),
    )
  })

  it('an explicit __name__ survives; stripping the tail would make it collide with [status]', () => {
    const key = (fields: Field[]) => indexKey({ queryScope: 'COLLECTION', fields }, 'STANDARD')
    expect(key([asc('status'), desc('__name__')])).not.toBe(key([asc('status')]))
    expect(key([asc('status'), desc('__name__')])).not.toBe(key([asc('status'), asc('__name__')]))
  })

  it('Enterprise has no implicit __name__, so an index that has one is a different index', () => {
    const key = (fields: Field[]) =>
      indexKey({ queryScope: 'COLLECTION_GROUP', density: 'SPARSE_ANY', fields }, 'ENTERPRISE')
    expect(key([asc('status'), desc('total')])).not.toBe(key([asc('status'), desc('total'), desc('__name__')]))
  })

  it('fills in the defaults the wire omits before comparing: apiScope ANY_API, Standard density SPARSE_ALL, multikey and unique false', () => {
    const planned = { queryScope: 'COLLECTION', fields: [asc('a')] }
    expect(indexKey(planned, 'STANDARD')).toBe(
      indexKey({ ...planned, apiScope: 'ANY_API', density: 'SPARSE_ALL', multikey: false, unique: false }, 'STANDARD'),
    )
    expect(indexKey(planned, 'STANDARD')).not.toBe(indexKey({ ...planned, density: 'SPARSE_ANY' }, 'STANDARD'))
    expect(indexKey(planned, 'STANDARD')).not.toBe(indexKey({ ...planned, unique: true }, 'STANDARD'))
  })

  it('an index still being created (state) is the same index', () => {
    const [first] = LIVE_INDEXES['(default)']
    if (!first) throw new Error('the real list is empty')
    expect(indexKey({ ...first, state: 'CREATING' }, 'STANDARD')).toBe(indexKey(first, 'STANDARD'))
  })
})

describe('ownedIndexes: the boundary of drop', () => {
  const items = itemsOf()
  const basic = (id: string, fields: Field[], queryScope = 'COLLECTION') =>
    listed('(default)', 'fx_basic', id, { queryScope, ...STANDARD, fields })

  it('picks only those with exactly the same shape', () => {
    const exact = basic('EXACT', [asc('status'), desc('total'), desc('__name__')])
    const others: Listed[] = [
      basic('SCOPE', [asc('status'), desc('total'), desc('__name__')], 'COLLECTION_GROUP'), // only the scope differs
      basic('EXTRA', [asc('status'), desc('total'), asc('qty'), asc('__name__')]), // one more field
      basic('NAME_ASC', [asc('status'), asc('__name__')]), // the explicit __name__ has the opposite direction
      { ...basic('DENSITY', [asc('status'), desc('total'), desc('__name__')]), density: 'SPARSE_ANY' }, // density differs
      // The same shape, but in a group that is not in the plan: outside our namespace, or a group we did not seed.
      listed('(default)', 'users', 'FOREIGN', { queryScope: 'COLLECTION', ...STANDARD, fields: exact.fields }),
      listed('(default)', 'fx_elsewhere', 'UNPLANNED', { queryScope: 'COLLECTION', ...STANDARD, fields: exact.fields }),
      // Not the form of an index name.
      { ...exact, name: `projects/${PROJECT}/databases/(default)/collectionGroups/fx_basic/fields/status` },
    ]

    const { owned } = ownedIndexes([exact, ...others], items, 'STANDARD')
    expect(owned.map((ix) => ix.name)).toEqual([exact.name])
  })

  it('picks every plan item once from the real list, with none left over and none missing', () => {
    for (const database of DATABASES) {
      const result = ownedIndexes(LIVE_INDEXES[database], itemsOf(database), EDITION[database])
      expect(result.owned.length, database).toBe(indexItems(database).length)
      expect(result.ambiguous, database).toEqual([])
      expect(result.missing, database).toEqual([])
    }
  })

  it('picks neither when two indexes match one item, so nothing is deleted by guessing', () => {
    const twin = (id: string) => basic(id, [asc('status'), desc('total'), desc('__name__')])
    const result = ownedIndexes([twin('ONE'), twin('TWO')], items, 'STANDARD')
    expect(result.owned).toEqual([])
    expect(result.ambiguous).toEqual(['fx_basic/indexes/COLLECTION:status+,total-'])
  })

  it('a Standard shape (implicit __name__) does not match an Enterprise item', () => {
    const standardShaped = listed('enerprise-mode', 'fx_basic', 'X', {
      queryScope: 'COLLECTION_GROUP',
      ...READY,
      density: 'SPARSE_ANY',
      fields: [asc('status'), desc('total'), desc('__name__')],
    })
    expect(ownedIndexes([standardShaped], itemsOf('enerprise-mode'), 'ENTERPRISE').owned).toEqual([])
  })
})

describe('field overrides: we decide the name, and they are reverted only when the shape is the same', () => {
  const fieldItems = itemsOf().filter((i) => i.kind === 'field')

  it('the real fields match the seeded shapes; a field without the usesAncestorConfig key is still exempt (false is not on the wire)', () => {
    for (const item of fieldItems) {
      expect(fieldMatches(LIVE_FIELDS[`${item.collectionGroup}/${item.fieldPath}`], item), item.id).toBe(true)
    }
  })

  it('a different shape does not match', () => {
    const note = itemById('(default)', 'fx_basic/fields/note')
    const ttl = itemById('(default)', 'fx_ttl/fields/expireAt')
    const ttlOnly = itemById('(default)', 'fx_ttl_only/fields/deleteAt')
    const kind = itemById('(default)', 'fx_group/fields/kind')

    // An untouched field is not an exemption.
    expect(fieldMatches(untouchedField('note'), note)).toBe(false)
    // An exemption without TTL is not the shape of fx_ttl.
    expect(fieldMatches(LIVE_FIELDS['fx_basic/note'], ttl)).toBe(false)
    // If an item that only sets TTL also had an exemption, the console would load that field, and the gap this item
    // pins would be gone.
    expect(fieldMatches(LIVE_FIELDS['fx_ttl/expireAt'], ttlOnly)).toBe(false)
    // One of the four settings is missing.
    expect(
      fieldMatches(
        {
          indexConfig: {
            indexes: [
              { queryScope: 'COLLECTION', fields: [asc('kind')] },
              { queryScope: 'COLLECTION', fields: [desc('kind')] },
              { queryScope: 'COLLECTION', fields: [contains('kind')] },
            ],
          },
        },
        kind,
      ),
    ).toBe(false)
  })

  it('the reverting body is empty with the names only in the mask; `{ indexConfig: {} }` would set the exemption again', () => {
    expect(revertRequest(itemById('(default)', 'fx_ttl/fields/expireAt'))).toEqual({
      mask: 'indexConfig,ttlConfig',
      body: {},
    })
    expect(revertRequest(itemById('(default)', 'fx_basic/fields/note'))).toEqual({ mask: 'indexConfig', body: {} })
    // An item that only sets TTL does not touch the index settings, neither when seeding nor when reverting.
    expect(revertRequest(itemById('(default)', 'fx_ttl_only/fields/deleteAt'))).toEqual({ mask: 'ttlConfig', body: {} })
    expect(writeRequest(itemById('(default)', 'fx_ttl_only/fields/deleteAt'))).toEqual({
      mask: 'ttlConfig',
      body: { ttlConfig: {} },
    })
    expect(writeRequest(itemById('(default)', 'fx_basic/fields/note'))).toEqual({
      mask: 'indexConfig',
      body: { indexConfig: { indexes: [] } },
    })
  })

  it('reads the edition of a database from databaseEdition and MongoDB compatibility from the data access mode', () => {
    expect(shapeOfDatabase(LIVE_DATABASE['(default)'])).toEqual({ edition: 'STANDARD', mongo: false })
    expect(shapeOfDatabase(LIVE_DATABASE['enerprise-mode'])).toEqual({ edition: 'ENTERPRISE', mongo: false })
    expect(shapeOfDatabase(LIVE_DATABASE['enter-mongo'])).toEqual({ edition: 'ENTERPRISE', mongo: true })
    // An old database without an edition is Standard (the same as firebase-tools).
    expect(shapeOfDatabase({})).toEqual({ edition: 'STANDARD', mongo: false })
  })
})

// A fake Firestore admin API. It records every request and answers 500 for an unknown address, which breaks the test.
type Call = { method: string; path: string; query: string; body?: unknown }

function fakeServer(
  database: Database,
  { indexes = LIVE_INDEXES[database], fields = LIVE_FIELDS, edition = LIVE_DATABASE[database], postStatus = 200 } = {},
) {
  const calls: Call[] = []
  const prefix = `projects/${PROJECT}/databases/${database}`
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

  const fetchMock = vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = decodeURIComponent(url.pathname.replace(/^\/v1\//, ''))
    calls.push({ method, path, query: url.search, body: init?.body ? JSON.parse(init.body) : undefined })

    if (path === prefix && method === 'GET') return json(edition)

    const group = new RegExp(
      `^${prefix.replace(/[()]/g, '\\$&')}/collectionGroups/([^/]+)/(indexes|fields)(?:/(.+))?$`,
    ).exec(path)
    if (!group) return json({ error: `unknown address: ${method} ${path}` }, 500)
    const [, cg, kind, rest] = group

    if (kind === 'indexes' && !rest && method === 'GET') {
      return json({ indexes: indexes.filter((ix) => ix.name.includes(`/collectionGroups/${cg}/indexes/`)) })
    }
    if (kind === 'indexes' && !rest && method === 'POST') {
      return postStatus === 200
        ? json({ name: 'operations/x' })
        : json({ error: { status: 'ALREADY_EXISTS' } }, postStatus)
    }
    if (kind === 'indexes' && rest && method === 'DELETE') return json({})
    if (kind === 'fields' && rest && method === 'GET')
      return json(fields[`${cg}/${rest}`] ?? untouchedField(String(rest)))
    if (kind === 'fields' && rest && method === 'PATCH') return json({ name: 'operations/y' })
    return json({ error: `unknown request: ${method} ${path}` }, 500)
  })

  vi.stubGlobal('fetch', fetchMock)
  return calls
}

const ctxOf = (database: Database) => ({ projectId: PROJECT, database, token: 'unit-test-token', log: () => {} })
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET')

describe('apply and drop on a fake server', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each(DATABASES)(
    '%s: apply writes nothing when everything is as in the real project (the state of 2026-09-30)',
    async (database) => {
      const calls = fakeServer(database)
      const { created } = await firestoreIndexes.apply(ctxOf(database), itemsOf(database))

      expect(created).toBe(0)
      expect(writes(calls)).toEqual([])
      // Only the lists of our groups are read. `collectionGroups/-` is not read.
      expect(calls.filter((c) => c.path.includes('/collectionGroups/-/'))).toEqual([])
    },
  )

  it('creates only what is missing, with the shape of the plan item as the body', async () => {
    const withoutFirst = LIVE_INDEXES['(default)'].filter((ix) => !ix.name.endsWith('/CICAgOjXh4EK'))
    const calls = fakeServer('(default)', { indexes: withoutFirst })
    const { created } = await firestoreIndexes.apply(ctxOf('(default)'), itemsOf())

    expect(created).toBe(1)
    expect(writes(calls)).toEqual([
      {
        method: 'POST',
        path: `projects/${PROJECT}/databases/(default)/collectionGroups/fx_basic/indexes`,
        query: '',
        body: { queryScope: 'COLLECTION', fields: [asc('status'), desc('total')] },
      },
    ])
  })

  it('stops as a failure on a 409 for an index not in the list, because indexKey failed to recognize the server shape', async () => {
    const withoutFirst = LIVE_INDEXES['(default)'].filter((ix) => !ix.name.endsWith('/CICAgOjXh4EK'))
    fakeServer('(default)', { indexes: withoutFirst, postStatus: 409 })

    await expect(firestoreIndexes.apply(ctxOf('(default)'), itemsOf())).rejects.toMatchObject({
      code: 'API_ERROR',
      message: expect.stringMatching(/indexKey/),
    })
  })

  it('writes nothing and stops with 2 when the database does not have the edition in the table', async () => {
    const calls = fakeServer('(default)', { indexes: [], edition: LIVE_DATABASE['enter-mongo'] })

    await expect(firestoreIndexes.apply(ctxOf('(default)'), itemsOf())).rejects.toMatchObject({
      code: 'NOT_PROVISIONED',
    })
    expect(calls.map((c) => c.method)).toEqual(['GET'])
  })

  it('drop deletes only indexes with the same shape as the plan and reverts fields with an empty body', async () => {
    const foreign = listed('(default)', 'fx_basic', 'HANDMADE', {
      queryScope: 'COLLECTION',
      ...STANDARD,
      fields: [asc('qty'), asc('__name__')],
    })
    const calls = fakeServer('(default)', { indexes: [...LIVE_INDEXES['(default)'], foreign] })
    const { deleted } = await firestoreIndexes.drop(ctxOf('(default)'), itemsOf())

    const deletes = writes(calls).filter((c) => c.method === 'DELETE')
    expect(deletes.map((c) => c.path).sort()).toEqual(LIVE_INDEXES['(default)'].map((ix) => ix.name).sort())
    expect(deletes.some((c) => c.path.endsWith('/HANDMADE'))).toBe(false)

    const patches = writes(calls).filter((c) => c.method === 'PATCH')
    expect(patches.map((c) => [c.path.split('/collectionGroups/')[1], c.query, c.body])).toEqual([
      ['fx_basic/fields/note', '?updateMask=indexConfig', {}],
      ['fx_group/fields/kind', '?updateMask=indexConfig', {}],
      ['fx_ttl/fields/expireAt', '?updateMask=indexConfig,ttlConfig', {}],
      ['fx_ttl_only/fields/deleteAt', '?updateMask=ttlConfig', {}],
    ])
    expect(deleted).toBe(12 + 4)
    expect(calls.filter((c) => c.path.includes('/collectionGroups/-/'))).toEqual([])
  })

  it('drop does not touch fields that differ from the seeded shape', async () => {
    const calls = fakeServer('(default)', {
      indexes: [],
      fields: {
        // Someone changed the settings: this is not the shape we seeded.
        'fx_group/kind': { indexConfig: { indexes: [{ queryScope: 'COLLECTION', fields: [asc('kind')] }] } },
        // Already reverted.
        'fx_basic/note': untouchedField('note'),
      },
    })
    const { deleted } = await firestoreIndexes.drop(ctxOf('(default)'), itemsOf())

    expect(deleted).toBe(0)
    expect(writes(calls)).toEqual([])
  })
})
