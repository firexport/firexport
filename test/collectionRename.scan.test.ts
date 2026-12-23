import { describe, expect, it, vi } from 'vitest'

import { RENAME_MAX_DOCUMENTS, buildRoundWrites } from '../entrypoints/app.content/firestore/rename/plan'
import { hasAnyDocument, scanCollectionForRename } from '../entrypoints/app.content/firestore/rename/scan'
import { GoogleApiError } from '../utils/googleApi'
import { FAKE_PREFIX, createFakeFirestore } from './helpers/fakeFirestoreTree'

// **This is a regression test.** How changing a collection ID reads what it has to move (`scanCollectionForRename` and
// `hasAnyDocument` in firestore/rename/scan.ts, 2026-11-09): the specification of new behavior.
//
// What it pins: it collects all documents of the collection and the documents at every depth under it, shallowest
// first. It does not move a 'missing document' and only goes down below it. It does not touch a sibling collection
// whose name starts with that ID. It counts reads by the billing rules. When it stops at the limit it reads no more and
// **returns what it has read so far** (this becomes one round of a batched move); repeating 'move that leading part and
// read again' moves everything. It requests document lists only up to the remaining limit (every document received is
// billed). Whether the collection at the new ID is empty (a missing document counts as being there).

const doc = (updateTime: string) => ({ fields: { v: { stringValue: updateTime } }, updateTime })

describe('reading the collection', () => {
  it('collects every depth, shallowest first, leaving out missing documents but going below them, without touching the sibling collection', async () => {
    const firestore = createFakeFirestore({
      'users/u1': doc('t1'),
      'users/u2': doc('t2'),
      'users/u1/orders/o1': doc('t3'),
      'users/ghost/more/m1': doc('t4'),
      'users_archive/a1': doc('t5'),
    })

    const result = await scanCollectionForRename({
      databasePrefix: FAKE_PREFIX,
      collectionPath: 'users',
      read: firestore.read,
      maxDocuments: RENAME_MAX_DOCUMENTS,
      maxBytes: 1_000_000,
    })

    expect(result.outcome).toBe('ok')
    expect(result.documents.map((document) => document.path)).toEqual([
      'users/u1',
      'users/u2',
      'users/ghost/more/m1',
      'users/u1/orders/o1',
    ])
    expect(result.documents[0]).toEqual({ path: 'users/u1', fields: { v: { stringValue: 't1' } }, updateTime: 't1' })
    expect(result.collections).toBe(2)
    // Three document lists (users 3, including the missing document; orders 1; more 1) + five subcollection lists (u1,
    // u2, ghost, m1, o1).
    expect(result.reads).toBe(3 + 1 + 1 + 5)
    expect(firestore.calls.some((call) => JSON.stringify(call).includes('users_archive'))).toBe(false)
  })

  it('when it stops at the limit it reads no more and returns what it has read so far, requesting document lists only for what remains', async () => {
    const tree = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`c/d${String(i).padStart(2, '0')}`, doc(`t${i}`)]),
    )
    const firestore = createFakeFirestore(tree)

    const result = await scanCollectionForRename({
      databasePrefix: FAKE_PREFIX,
      collectionPath: 'c',
      read: firestore.read,
      maxDocuments: 10,
      maxBytes: 1_000_000,
    })

    expect(result.outcome).toBe('too_many')
    expect(result.documents).toHaveLength(11)
    expect(firestore.calls).toEqual([{ op: 'listDocuments', collection: 'c', pageSize: 11, showMissing: true }])
  })

  it('moving the leading part and reading again, repeatedly, moves everything including subcollections', async () => {
    const tree: { [path: string]: ReturnType<typeof doc> } = {}

    for (let i = 0; i < 12; i += 1) {
      tree[`c/d${i}`] = doc(`t${i}`)
      tree[`c/d${i}/sub/s1`] = doc(`s${i}`)
    }

    const before = Object.keys(tree).length
    const firestore = createFakeFirestore(tree)
    let rounds = 0

    for (;;) {
      const scanned = await scanCollectionForRename({
        databasePrefix: FAKE_PREFIX,
        collectionPath: 'c',
        read: firestore.read,
        maxDocuments: 5,
        maxBytes: 1_000_000,
      })

      if (scanned.documents.length === 0) {
        break
      }

      const round = buildRoundWrites({
        databasePrefix: FAKE_PREFIX,
        fromRoot: 'c',
        toRoot: 'renamed',
        documents: scanned.documents,
        maxDocuments: 5,
        maxBytes: 1_000_000,
      })

      firestore.commit(round.writes)
      rounds += 1
      expect(rounds).toBeLessThan(20)
    }

    const paths = Object.keys(firestore.tree).sort()

    expect(paths.filter((path) => path.startsWith('c/'))).toEqual([])
    expect(paths).toHaveLength(before)
    expect(paths).toContain('renamed/d3/sub/s1')
    expect(firestore.tree['renamed/d3/sub/s1']?.fields).toEqual({ v: { stringValue: 's3' } })
    expect(rounds).toBe(Math.ceil(before / 5))
  })

  it('throws errors as they are', async () => {
    const read = vi.fn(async () => {
      throw new GoogleApiError('PERMISSION_DENIED', 'nope')
    })

    await expect(
      scanCollectionForRename({
        databasePrefix: FAKE_PREFIX,
        collectionPath: 'c',
        read,
        maxDocuments: 10,
        maxBytes: 1_000_000,
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  })
})

describe('whether the collection at the new ID is empty', () => {
  it('true with a document, true with a missing document (subcollections only), false when empty, requesting just one per page', async () => {
    const firestore = createFakeFirestore({ 'a/x': doc('t1'), 'b/ghost/sub/s': doc('t2') })

    expect(await hasAnyDocument(firestore.read, 'a')).toBe(true)
    expect(await hasAnyDocument(firestore.read, 'b')).toBe(true)
    expect(await hasAnyDocument(firestore.read, 'c')).toBe(false)
    expect(firestore.calls[0]).toEqual({ op: 'listDocuments', collection: 'a', pageSize: 1, showMissing: true })
  })
})
