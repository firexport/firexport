import { describe, expect, it, vi } from 'vitest'

import { GoogleApiError } from '../utils/googleApi'
import type { FirestoreReadRequest } from '../utils/googleApi'
import { scanForRename } from '../entrypoints/app.content/firestore/rename/scan'

// **This is a regression test.** How changing a document ID reads what it has to move (firestore/rename/scan.ts,
// 2026-10-23): the specification of new behavior. The subcollections move too.
//
// The fake Firestore is a table of document path → `{ fields, updateTime }` (a 'missing document' has none). The
// subcollection lists and document lists are built from that table, and paging (`nextPageToken`) uses the size the test
// picks.
//
// What it pins: it collects the document and the documents at every depth under it, shallowest first. It does not move
// a 'missing document' and only goes down below it. It follows the paging to the end. It counts reads by the billing
// rules. `missing` if the document does not exist. Beyond the limit it stops there and reads no more. Any other error
// is thrown as it is.

const PREFIX = 'projects/demo/databases/(default)'

type Tree = { [path: string]: { fields: object; updateTime: string } | 'missing' }

/**
 * A fake `firestoreRead` built from the table. With `pageSize` it pages by that size (it takes precedence over the
 * pageSize of the request).
 */
function fakeFirestore(tree: Tree, { pageSize }: { pageSize?: number } = {}) {
  const calls: FirestoreReadRequest[] = []
  const nameOf = (path: string) => `${PREFIX}/documents/${path}`
  const paths = Object.keys(tree)
  const page = <T>(items: T[], token: string | undefined, size: number) => {
    const start = token === undefined ? 0 : Number(token)
    const end = start + size

    return { items: items.slice(start, end), next: end < items.length ? String(end) : undefined }
  }

  const read = vi.fn(async (request: FirestoreReadRequest) => {
    calls.push(request)

    switch (request.op) {
      case 'getDocument': {
        const document = tree[request.path]

        if (document === undefined || document === 'missing') {
          throw new GoogleApiError('NOT_FOUND', `Document "${nameOf(request.path)}" not found.`)
        }

        return { name: nameOf(request.path), ...document, createTime: 'c' }
      }

      case 'listCollectionIds': {
        const depth = request.parent.split('/').length
        const ids = [
          ...new Set(
            paths
              .filter((path) => path.startsWith(`${request.parent}/`) && path.split('/').length >= depth + 2)
              .map((path) => path.split('/')[depth] as string),
          ),
        ].sort()
        const { items, next } = page(ids, request.pageToken, pageSize ?? request.pageSize ?? 1000)

        return next === undefined ? { collectionIds: items } : { collectionIds: items, nextPageToken: next }
      }

      case 'listDocuments': {
        const depth = request.collection.split('/').length
        const ids = [
          ...new Set(
            paths
              .filter((path) => path.startsWith(`${request.collection}/`))
              .map((path) =>
                path
                  .split('/')
                  .slice(0, depth + 1)
                  .join('/'),
              ),
          ),
        ].sort()
        const { items, next } = page(ids, request.pageToken, pageSize ?? request.pageSize ?? 1000)
        const documents = items.map((path) => {
          const document = tree[path]

          return document === undefined || document === 'missing'
            ? { name: nameOf(path) }
            : { name: nameOf(path), ...document, createTime: 'c' }
        })

        return next === undefined ? { documents } : { documents, nextPageToken: next }
      }

      default:
        throw new Error(`unexpected ${request.op}`)
    }
  })

  return { read, calls }
}

const doc = (updateTime: string, fields: object = { v: { stringValue: updateTime } }) => ({ fields, updateTime })

describe('reading what has to be moved', () => {
  it('without subcollections it is that one document and two reads (getDocument, listCollectionIds)', async () => {
    const { read, calls } = fakeFirestore({ 'fx_basic/b1': doc('t1'), 'fx_basic/b2': doc('t2') })

    const result = await scanForRename({
      databasePrefix: PREFIX,
      rootPath: 'fx_basic/b1',
      read,
      maxDocuments: 250,
      maxBytes: 1_000_000,
    })

    expect(result).toEqual({
      outcome: 'ok',
      documents: [{ path: 'fx_basic/b1', fields: { v: { stringValue: 't1' } }, updateTime: 't1' }],
      collections: 0,
      reads: 2,
    })
    expect(calls).toEqual([
      { op: 'getDocument', path: 'fx_basic/b1' },
      { op: 'listCollectionIds', parent: 'fx_basic/b1', pageSize: 300 },
    ])
  })

  it('collects the subdocuments at every depth, shallowest first, and goes below missing documents without moving them', async () => {
    const { read, calls } = fakeFirestore({
      'c/a': doc('ta'),
      'c/a/orders/o1': doc('to1'),
      'c/a/orders/o1/lines/l1': doc('tl1'),
      // A place with only subcollections and no fields: the 'missing document' the console draws in italics.
      'c/a/orders/ghost': 'missing',
      'c/a/orders/ghost/deep/d1': doc('td1'),
      'c/a/tags/t1': doc('tt1', {}),
      // A sibling: not moved even though its name starts with that ID.
      'c/ab': doc('tab'),
      'c/ab/x/y': doc('txy'),
    })

    const result = await scanForRename({
      databasePrefix: PREFIX,
      rootPath: 'c/a',
      read,
      maxDocuments: 250,
      maxBytes: 1_000_000,
    })

    expect(result.outcome).toBe('ok')
    expect(result.outcome === 'ok' && result.documents.map((document) => document.path)).toEqual([
      'c/a',
      'c/a/orders/o1',
      'c/a/tags/t1',
      // Within one level it is the order of the list (the fake sorts by name, so ghost comes before o1).
      'c/a/orders/ghost/deep/d1',
      'c/a/orders/o1/lines/l1',
    ])
    expect(result.outcome === 'ok' && result.documents[2]).toEqual({
      path: 'c/a/tags/t1',
      fields: {},
      updateTime: 'tt1',
    })
    // orders·tags·lines·deep
    expect(result.outcome === 'ok' && result.collections).toBe(4)
    expect(calls.some((call) => call.op === 'listDocuments' && call.collection.startsWith('c/ab'))).toBe(false)
    // The subcollections of the missing document were asked for too.
    expect(calls).toContainEqual({ op: 'listCollectionIds', parent: 'c/a/orders/ghost', pageSize: 300 })
    // The document lists always include missing documents.
    expect(calls.filter((call) => call.op === 'listDocuments').every((call) => call.showMissing === true)).toBe(true)
  })

  it('follows the paging to the end and counts reads by the billing rules (a list is the number of documents received, and an empty page is 1)', async () => {
    const tree: Tree = { 'c/a': doc('ta') }

    for (let i = 0; i < 5; i += 1) {
      tree[`c/a/s${i}/d`] = doc(`t${i}`)
    }

    const { read, calls } = fakeFirestore(tree, { pageSize: 2 })

    const result = await scanForRename({
      databasePrefix: PREFIX,
      rootPath: 'c/a',
      read,
      maxDocuments: 250,
      maxBytes: 1_000_000,
    })

    expect(result.outcome === 'ok' && result.documents).toHaveLength(6)
    expect(result.outcome === 'ok' && result.collections).toBe(5)
    // getDocument 1 + 3 pages of the collection list of c/a + 5 document lists (one document each) + 5 collection lists
    // for those five documents
    expect(calls.filter((call) => call.op === 'listCollectionIds' && call.parent === 'c/a')).toHaveLength(3)
    expect(result.reads).toBe(1 + 3 + 5 + 5)
  })

  it('is missing and reads no more when the document does not exist', async () => {
    const { read, calls } = fakeFirestore({ 'c/ghost': 'missing', 'c/ghost/sub/x': doc('tx') })

    const result = await scanForRename({
      databasePrefix: PREFIX,
      rootPath: 'c/ghost',
      read,
      maxDocuments: 250,
      maxBytes: 1_000_000,
    })

    expect(result).toEqual({ outcome: 'missing', reads: 1 })
    expect(calls).toHaveLength(1)
  })

  it('is too_many and reads no more when the documents exceed the limit', async () => {
    const tree: Tree = { 'c/a': doc('ta') }

    for (let i = 0; i < 10; i += 1) {
      tree[`c/a/s/d${i}`] = doc(`t${i}`)
      tree[`c/a/s/d${i}/deeper/x`] = doc(`x${i}`)
    }

    const { read, calls } = fakeFirestore(tree, { pageSize: 3 })

    const result = await scanForRename({
      databasePrefix: PREFIX,
      rootPath: 'c/a',
      read,
      maxDocuments: 4,
      maxBytes: 1_000_000,
    })

    expect(result.outcome).toBe('too_many')
    // After the page that went over, neither the list nor the deeper levels were asked for.
    expect(calls.filter((call) => call.op === 'listDocuments')).toHaveLength(2)
    expect(calls.some((call) => call.op === 'listCollectionIds' && call.parent.startsWith('c/a/s/'))).toBe(false)
  })

  it('is too_large when the size of the fields exceeds the limit', async () => {
    const big = { s: { stringValue: 'x'.repeat(100) } }
    const { read } = fakeFirestore({ 'c/a': doc('ta', big), 'c/a/s/d1': doc('t1', big) })

    expect(
      (await scanForRename({ databasePrefix: PREFIX, rootPath: 'c/a', read, maxDocuments: 250, maxBytes: 150 }))
        .outcome,
    ).toBe('too_large')
    expect(
      (await scanForRename({ databasePrefix: PREFIX, rootPath: 'c/a', read, maxDocuments: 250, maxBytes: 50 })).outcome,
    ).toBe('too_large')
    expect(
      (await scanForRename({ databasePrefix: PREFIX, rootPath: 'c/a', read, maxDocuments: 250, maxBytes: 1000 }))
        .outcome,
    ).toBe('ok')
  })

  it('reports the number of documents read', async () => {
    const { read } = fakeFirestore({ 'c/a': doc('ta'), 'c/a/s/d1': doc('t1'), 'c/a/s/d2': doc('t2') })
    const progress: number[] = []

    await scanForRename({
      databasePrefix: PREFIX,
      rootPath: 'c/a',
      read,
      maxDocuments: 250,
      maxBytes: 1_000_000,
      onProgress: (count) => progress.push(count),
    })

    expect(progress[0]).toBe(1)
    expect(progress.at(-1)).toBe(3)
  })

  it('throws any other error as it is', async () => {
    const read = vi.fn(async (request: FirestoreReadRequest) => {
      if (request.op === 'getDocument') {
        return { name: `${PREFIX}/documents/c/a`, fields: {}, updateTime: 't' }
      }

      throw new GoogleApiError('PERMISSION_DENIED', 'Missing or insufficient permissions.')
    })

    await expect(
      scanForRename({ databasePrefix: PREFIX, rootPath: 'c/a', read, maxDocuments: 250, maxBytes: 1_000_000 }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  })

  it('does not move a response that carries the name of another database', async () => {
    const read = vi.fn(async (request: FirestoreReadRequest) =>
      request.op === 'getDocument' ? { name: 'projects/other/databases/(default)/documents/c/a', updateTime: 't' } : {},
    )

    expect(
      await scanForRename({ databasePrefix: PREFIX, rootPath: 'c/a', read, maxDocuments: 250, maxBytes: 1_000_000 }),
    ).toEqual({ outcome: 'missing', reads: 1 })
  })
})
