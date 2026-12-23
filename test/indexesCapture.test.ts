import { beforeEach, describe, expect, it } from 'vitest'

import {
  FIRESTORE_INDEXES_DATABASE_LIMIT,
  capturedFirestoreIndexes,
  resetCapturedFirestoreIndexes,
  saveFirestoreIndexes,
} from '../entrypoints/app.content/indexes/capture'
import {
  FIRESTORE_FIELDS_PER_MESSAGE_LIMIT,
  FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT,
  FIRESTORE_INDEXES_PER_MESSAGE_LIMIT,
} from '../utils/firestoreIndexes'

// **This is a regression test.** The receiving side of the bridge of Firestore > Indexes (indexes/capture.ts,
// 2026-09-30). This is the spec of a new behavior, so it asserts it as the correct behavior.
//
// This listener has no origin check (app.content/index.ts): anyone in the same window can post messages with `'*'`. So
// the receiving side does not trust the sender: it filters again (the same allowlist), checks the shape of the project
// and database IDs, and bounds the counts (the items of one message and the sum of index fields of the list of field
// settings, the joined list, and 20 databases; a message over the limit makes that list a broken one). Then there is
// the rule for "fully received": advanced uses the lists only when both are there, no next page is being waited for,
// and neither was broken by a next page whose first page was not seen. The key names themselves are checked by 'the key
// contract with the receiving side' in interceptor.indexes.test.ts, with the messages of the real interceptor.

const PROJECT = 'firexport-test'
const DATABASE = '(default)'
const PREFIX = `projects/${PROJECT}/databases/${DATABASE}/collectionGroups`

function index(id: string, cg = 'users') {
  return {
    name: `${PREFIX}/${cg}/indexes/${id}`,
    queryScope: 'COLLECTION',
    fields: [{ fieldPath: 'status', order: 'ASCENDING' }],
    state: 'READY',
    density: 'SPARSE_ALL',
  }
}

function field(path: string, cg = 'users') {
  return { name: `${PREFIX}/${cg}/fields/${path}`, indexConfig: { indexes: [] } }
}

/**
 * A field setting of 100 indexes × 100 fields: the upper end of the limits per field, where the objects inside are all
 * the same one (the shape of the forgery). The sum of index fields is 10,000.
 */
function heavyField(path = 'heavy') {
  const one = { queryScope: 'COLLECTION', fields: Array(100).fill({ fieldPath: 'x', order: 'ASCENDING' }) }

  return { name: `${PREFIX}/users/fields/${path}`, indexConfig: { indexes: Array(100).fill(one) } }
}

function message(
  kind: 'indexes' | 'fields',
  items: unknown,
  over: { project?: unknown; database?: unknown; more?: unknown; append?: unknown } = {},
) {
  return {
    firestoreIndexesProject: 'project' in over ? over.project : PROJECT,
    firestoreIndexesDatabase: 'database' in over ? over.database : DATABASE,
    firestoreIndexesKind: kind,
    firestoreIndexesItems: items,
    firestoreIndexesMore: 'more' in over ? over.more : false,
    firestoreIndexesAppend: 'append' in over ? over.append : false,
  }
}

function save(data: unknown) {
  saveFirestoreIndexes(data as any, {} as any)
}

beforeEach(() => {
  resetCapturedFirestoreIndexes()
})

describe('saveFirestoreIndexes: shape checks', () => {
  it('gives the lists as those of that database once both have come, and not yet with only one', () => {
    save(message('indexes', [index('A')]))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('fields', [field('email')]))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toStrictEqual({
      indexes: [index('A')],
      fields: [field('email')],
    })
  })

  it('empty lists are fully received too (a database without indexes)', () => {
    save(message('indexes', []))
    save(message('fields', []))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toStrictEqual({ indexes: [], fields: [] })
  })

  it('the receiving side filters through the allowlist again: drops unknown fields and leaves out malformed items', () => {
    save(
      message('indexes', [
        { ...index('A'), plantedKey: 'PLANTED', fields: [{ fieldPath: 'status', order: 'ASCENDING', x: 1 }] },
        { name: 'not a name', fields: [] },
        null,
        'x',
      ]),
    )
    save(message('fields', [{ ...field('email'), indexConfig: { indexes: [], usesAncestorConfig: false } }]))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toStrictEqual({
      indexes: [index('A')],
      fields: [field('email')],
    })
    expect(JSON.stringify(capturedFirestoreIndexes(PROJECT, DATABASE))).not.toMatch(/PLANTED|usesAncestorConfig/)
  })

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'x'],
    ['another shape', { someOther: 'shape' }],
    ['the project is a number', message('indexes', [], { project: 1 })],
    ['a / in the project', message('indexes', [], { project: 'a/b' })],
    ['a NUL in the project', message('indexes', [], { project: 'a\u0000b' })],
    ['the project is an empty string', message('indexes', [], { project: '' })],
    ['the project has 129 characters', message('indexes', [], { project: `p${'a'.repeat(128)}` })],
    ['the database is uppercase', message('indexes', [], { database: 'Orders' })],
    ['the database starts with a digit', message('indexes', [], { database: '1orders' })],
    ['the database is -default- (the segment of the console URL)', message('indexes', [], { database: '-default-' })],
    ['the database has 64 characters', message('indexes', [], { database: `a${'b'.repeat(63)}` })],
    ['a NUL in the database', message('indexes', [], { database: 'a\u0000b' })],
    ['a different kind', { ...message('indexes', []), firestoreIndexesKind: 'ttl' }],
    ['the items are not an array', message('indexes', { 0: index('A') })],
    ['More is a string', message('indexes', [], { more: 'false' })],
    ['no Append', message('indexes', [], { append: undefined })],
  ])('%s: lets nothing in', (_label, data) => {
    save(data)
    save(message('fields', []))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()
  })

  it('__proto__ does not have the shape of a project (starts with an underscore), and constructor is only its own key: it does not leak into other projects', () => {
    for (const project of ['__proto__', 'constructor']) {
      save(message('indexes', [], { project }))
      save(message('fields', [], { project }))
    }

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()
    expect(capturedFirestoreIndexes('__proto__', DATABASE)).toBeNull()
    expect(capturedFirestoreIndexes('constructor', DATABASE)).toStrictEqual({ indexes: [], fields: [] })
  })

  it('a named database has its own lists: they do not mix with those of (default)', () => {
    save(message('indexes', [index('A')], { database: 'enter-mongo' }))
    save(message('fields', [], { database: 'enter-mongo' }))

    expect(capturedFirestoreIndexes(PROJECT, 'enter-mongo')?.indexes).toHaveLength(1)
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()
  })

  it('drops the whole message when it is over the limit of one message (does not cut it)', () => {
    save(message('indexes', Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT + 1).fill(index('A'))))
    save(message('fields', Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT + 1).fill(field('x'))))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('indexes', Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT).fill(index('A'))))
    save(message('fields', Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT).fill(field('x'))))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)?.indexes).toHaveLength(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT)
  })

  // Review of 2026-09-30: messages over the limit were dropped silently, so the list received earlier stayed "fully
  // received". If that list came again and could not be read, what we hold is no longer the current list. It is treated
  // as broken, as when a joined list goes over the limit.
  it.each([
    ['indexes', () => Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT + 1).fill(index('A'))],
    ['fields', () => Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT + 1).fill(field('x'))],
    ['fields', () => Array(3).fill(heavyField())],
  ] as const)(
    'a %s message over the limit that comes after everything was received makes that list no longer fully received',
    (kind, overLimit) => {
      save(message('indexes', [index('A')]))
      save(message('fields', [field('email')]))
      expect(capturedFirestoreIndexes(PROJECT, DATABASE)).not.toBeNull()

      save(message(kind, overLimit()))
      expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

      // A next page does not revive it: a new first page within the limits has to come.
      save(message(kind, [], { append: true }))
      expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

      save(message(kind, kind === 'indexes' ? [index('B')] : [field('name')]))
      expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toStrictEqual(
        kind === 'indexes'
          ? { indexes: [index('B')], fields: [field('email')] }
          : { indexes: [index('A')], fields: [field('name')] },
      )
    },
  )

  it('a message over the limit for another database does not touch the lists of this database', () => {
    save(message('indexes', [index('A')]))
    save(message('fields', [field('email')]))
    save(message('fields', Array(3).fill(heavyField()), { database: 'other' }))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).not.toBeNull()
    expect(capturedFirestoreIndexes(PROJECT, 'other')).toBeNull()
  })

  // Review of 2026-09-30: the limits per field multiplied (2,000 × 100 × 100), so one forged message of a few KB made
  // this tab take 1.7GB.
  it('does not let in a forged field setting message that refers to the same object over and over: it goes over the sum of index fields', () => {
    save(message('indexes', []))
    save(structuredClone(message('fields', Array(FIRESTORE_FIELDS_PER_MESSAGE_LIMIT).fill(heavyField()))))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    // A message whose sum is exactly the limit is let in (two times 100 indexes × 100 fields).
    save(message('fields', [heavyField(), heavyField()]))

    const fields = capturedFirestoreIndexes(PROJECT, DATABASE)?.fields ?? []
    let total = 0

    for (const record of fields) {
      for (const one of record.indexConfig.indexes ?? []) {
        total += one.fields.length
      }
    }

    expect(total).toBe(FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT)
  })
})

describe('saveFirestoreIndexes: replacing and joining', () => {
  it('a new first page replaces the whole list: what the console received again is the current list', () => {
    save(message('indexes', [index('A'), index('B')]))
    save(message('fields', []))
    save(message('indexes', [index('C')]))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)?.indexes).toStrictEqual([index('C')])
  })

  it('when the first page says there is more (More), it is not fully received until the next page (Append) comes', () => {
    save(message('fields', []))
    save(message('indexes', [index('A')], { more: true }))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('indexes', [index('B')], { more: true, append: true }))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('indexes', [index('C')], { append: true }))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)?.indexes).toStrictEqual([index('A'), index('B'), index('C')])
  })

  it('a next page whose first page was not seen breaks the list: it is not called fully received until a new first page comes', () => {
    save(message('fields', []))
    save(message('indexes', [index('B')], { append: true }))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('indexes', [index('C')], { append: true }))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('indexes', [index('A')]))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)?.indexes).toStrictEqual([index('A')])
  })

  it('a next page that comes to a fully received list breaks it too (the first page in between was not seen)', () => {
    save(message('fields', []))
    save(message('indexes', [index('A')]))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).not.toBeNull()

    save(message('indexes', [index('B')], { append: true }))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()
  })

  it('a joined list over the limit is broken: an incomplete list is not given as everything', () => {
    const half = Array(FIRESTORE_INDEXES_PER_MESSAGE_LIMIT / 2 + 1).fill(index('A'))

    save(message('fields', []))
    save(message('indexes', half, { more: true }))
    save(message('indexes', half, { append: true }))

    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()
  })

  it('measures the sum of index fields of a joined list of field settings by the same limit: each message can be within it and still go over when joined', () => {
    save(message('indexes', []))
    save(message('fields', [heavyField('a'), heavyField('b')], { more: true }))
    save(message('fields', [field('c')], { more: true, append: true }))
    // Still waiting (the sum is exactly the limit; `c` has no indexes).
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('fields', [heavyField('d')], { append: true }))
    // The last page came, but the sum went over: it is broken.
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)).toBeNull()

    save(message('fields', [heavyField('a'), heavyField('b')], { more: true }))
    save(message('fields', [field('c')], { append: true }))
    expect(capturedFirestoreIndexes(PROJECT, DATABASE)?.fields).toHaveLength(3)
  })
})

describe('saveFirestoreIndexes: the limit on the number of databases', () => {
  function saveDatabase(database: string) {
    save(message('indexes', [], { database }))
    save(message('fields', [], { database }))
  }

  it(`over ${FIRESTORE_INDEXES_DATABASE_LIMIT}, drops the ones seen longest ago first, and one seen again counts as new`, () => {
    for (let i = 0; i < FIRESTORE_INDEXES_DATABASE_LIMIT; i += 1) {
      saveDatabase(`db-${i}`)
    }

    // db-0 is seen again: now it is the newest.
    saveDatabase('db-0')
    saveDatabase('db-new')

    expect(capturedFirestoreIndexes(PROJECT, 'db-0')).not.toBeNull()
    expect(capturedFirestoreIndexes(PROJECT, 'db-1')).toBeNull()
    expect(capturedFirestoreIndexes(PROJECT, 'db-2')).not.toBeNull()
    expect(capturedFirestoreIndexes(PROJECT, 'db-new')).not.toBeNull()
  })
})
