import { describe, expect, it } from 'vitest'

import {
  RENAME_MAX_DOCUMENTS,
  buildRenameWrites,
  buildRoundWrites,
  movedPath,
  renamedRoot,
  requestBytesOf,
} from '../entrypoints/app.content/firestore/rename/plan'
import type { ScannedDocument } from '../entrypoints/app.content/firestore/rename/plan'

// **This is a regression test.** The pure functions for changing a collection ID (firestore/rename/plan.ts,
// 2026-11-09): the specification of new behavior. A large collection that exceeds what fits in one commit is moved in
// batches.
//
// What it pins: the new ID of a collection path (root and subcollection) and the new paths of the documents under it. A
// sibling collection whose name starts with that ID is not under it. One round of a batched move picks **the leading
// part** of the documents read, within both the count (250) and the body size, and puts the create and the delete of
// each document **in the same commit**. The computed size equals the size of the body that is sent. If not even one
// document fits, 0.

const PREFIX = 'projects/demo/databases/(default)'

function documentOf(path: string, value = 'v'): ScannedDocument {
  return { path, fields: { name: { stringValue: value } }, updateTime: `t-${path}` }
}

describe('the new path of the collection', () => {
  it('changes only the last segment of a root collection and of a subcollection', () => {
    expect(renamedRoot('users', 'people')).toBe('people')
    expect(renamedRoot('users/u1/orders', 'purchases')).toBe('users/u1/purchases')
  })

  it('keeps the documents under it in the same place, down to those of subcollections', () => {
    expect(movedPath('users/u1', 'users', 'people')).toBe('people/u1')
    expect(movedPath('users/u1/orders/o1', 'users', 'people')).toBe('people/u1/orders/o1')
  })

  it('a sibling collection whose name starts with that ID is not under it', () => {
    expect(() => movedPath('users_archive/a', 'users', 'people')).toThrow()
  })
})

describe('one round of a batched move', () => {
  it('takes up to the first 250, with the create at the new place (must not exist) and the delete at the old place (the version read) of each document in the same commit', () => {
    const documents = Array.from({ length: RENAME_MAX_DOCUMENTS + 7 }, (_, i) => documentOf(`users/u${i}`))
    const round = buildRoundWrites({
      databasePrefix: PREFIX,
      fromRoot: 'users',
      toRoot: 'people',
      documents,
      maxDocuments: RENAME_MAX_DOCUMENTS,
      maxBytes: 9 * 1024 * 1024,
    })

    expect(round.count).toBe(RENAME_MAX_DOCUMENTS)
    expect(round.writes).toHaveLength(RENAME_MAX_DOCUMENTS * 2)
    expect(round.writes[0]).toEqual({
      update: { name: `${PREFIX}/documents/people/u0`, fields: { name: { stringValue: 'v' } } },
      currentDocument: { exists: false },
    })
    expect(round.writes[RENAME_MAX_DOCUMENTS]).toEqual({
      delete: `${PREFIX}/documents/users/u0`,
      currentDocument: { updateTime: 't-users/u0' },
    })
    expect(round.writes).toEqual(
      buildRenameWrites({
        databasePrefix: PREFIX,
        fromRoot: 'users',
        toRoot: 'people',
        documents: documents.slice(0, RENAME_MAX_DOCUMENTS),
      }),
    )
  })

  it('stays within the body size: the computed size equals that of the body sent, and one more document would exceed it', () => {
    const big = 'x'.repeat(1000)
    const documents = Array.from({ length: 20 }, (_, i) => documentOf(`users/u${i}`, big))
    const all = buildRenameWrites({ databasePrefix: PREFIX, fromRoot: 'users', toRoot: 'people', documents })
    const maxBytes = Math.floor(requestBytesOf(all) / 2)

    const round = buildRoundWrites({
      databasePrefix: PREFIX,
      fromRoot: 'users',
      toRoot: 'people',
      documents,
      maxDocuments: RENAME_MAX_DOCUMENTS,
      maxBytes,
    })
    const oneMore = buildRenameWrites({
      databasePrefix: PREFIX,
      fromRoot: 'users',
      toRoot: 'people',
      documents: documents.slice(0, round.count + 1),
    })

    expect(round.count).toBeGreaterThan(0)
    expect(round.count).toBeLessThan(20)
    expect(requestBytesOf(round.writes)).toBeLessThanOrEqual(maxBytes)
    expect(requestBytesOf(oneMore)).toBeGreaterThan(maxBytes)
  })

  it('takes everything when it all fits, and 0 when not even the first document fits', () => {
    const documents = [documentOf('users/a'), documentOf('users/a/orders/o1')]

    expect(
      buildRoundWrites({
        databasePrefix: PREFIX,
        fromRoot: 'users',
        toRoot: 'people',
        documents,
        maxDocuments: RENAME_MAX_DOCUMENTS,
        maxBytes: 9 * 1024 * 1024,
      }).count,
    ).toBe(2)
    expect(
      buildRoundWrites({
        databasePrefix: PREFIX,
        fromRoot: 'users',
        toRoot: 'people',
        documents,
        maxDocuments: RENAME_MAX_DOCUMENTS,
        maxBytes: 20,
      }),
    ).toEqual({ writes: [], count: 0 })
  })
})
