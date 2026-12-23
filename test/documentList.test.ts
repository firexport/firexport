/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from 'vitest'

import {
  listingByCollection,
  parseDocumentList,
  resetListingByCollection,
  saveFirestoreDocumentList,
} from '../entrypoints/app.content/firestore/documentList'

// The document ID list of Panel view. **This is a regression test**: it does not just freeze today's behavior, but
// asserts that the response shape measured in the real console on 2026-09-23 is read correctly.
//
// What was measured that day (the header comment of documentList.ts):
//  - When a collection is opened, the console calls `documents/{collection}?mask.fieldPaths=_none_&pageSize=300`.
//  - The response is `{ documents: [{ name, createTime, updateTime }], nextPageToken? }`, with no fields.
//  - For a collection of 1000 documents, 300 documents + nextPageToken came back.
//  - When the user scrolls, the same path is called again with a `pageToken`.
//
// What this does not prove: **that the console keeps calling in this shape.** All of it is Google's contract.

const COLLECTION = 'projects/demo/databases/(default)/documents/users'

function body(ids: string[], nextPageToken?: string) {
  return JSON.stringify({
    documents: ids.map((id) => ({
      name: `${COLLECTION}/${id}`,
      createTime: '2026-09-01T03:41:11.817711Z',
      updateTime: '2026-09-01T03:41:11.817711Z',
    })),
    ...(nextPageToken ? { nextPageToken } : {}),
  })
}

function message(ids: string[], over: { append?: boolean; nextPageToken?: string } = {}) {
  return {
    firestoreListCollection: COLLECTION,
    firestoreListText: body(ids, over.nextPageToken),
    firestoreListAppend: over.append === true,
  }
}

afterEach(() => {
  resetListingByCollection()
})

describe('parseDocumentList', () => {
  it('uses only the last segment of the document name as the ID', () => {
    expect(parseDocumentList(body(['u1', 'u2']))).toEqual({ ids: ['u1', 'u2'], hasMore: false })
  })

  it('nextPageToken means hasMore: the count is then a lower bound, shown on screen as `300+`', () => {
    expect(parseDocumentList(body(['u1'], 'AFTOeJw...'))).toEqual({ ids: ['u1'], hasMore: true })
  })

  it('the `{}` of a collection without documents means 0, not a failure', () => {
    // For an empty collection the console sends no documents key at all. Backing off to null would mean "could not
    // read", and the control would not draw the count at all, where drawing 0 is right.
    expect(parseDocumentList('{}')).toEqual({ ids: [], hasMore: false })
  })

  it.each([
    ['not JSON', 'not json'],
    ['not an object', '[]'],
    ['documents is not an array', '{"documents":"nope"}'],
  ])('%s: null', (_label, text) => {
    expect(parseDocumentList(text)).toBeNull()
  })

  it('skips an entry that does not look like a name, so one odd entry does not lose the rest', () => {
    const text = JSON.stringify({ documents: [{ name: 'garbage' }, { nope: 1 }, { name: `${COLLECTION}/u9` }] })

    expect(parseDocumentList(text)).toEqual({ ids: ['u9'], hasMore: false })
  })
})

describe('saveFirestoreDocumentList', () => {
  it('the first page overwrites', () => {
    saveFirestoreDocumentList(message(['u1', 'u2']), {} as any)
    saveFirestoreDocumentList(message(['u3']), {} as any)

    expect(listingByCollection[COLLECTION]).toEqual({ ids: ['u3'], hasMore: false })
  })

  it('appends the next page, which has a pageToken; without this the count stays at 300', () => {
    saveFirestoreDocumentList(message(['u1', 'u2'], { nextPageToken: 't' }), {} as any)
    saveFirestoreDocumentList(message(['u3', 'u4'], { append: true }), {} as any)

    expect(listingByCollection[COLLECTION]).toEqual({ ids: ['u1', 'u2', 'u3', 'u4'], hasMore: false })
  })

  it('does not inflate the count when the same page comes twice', () => {
    saveFirestoreDocumentList(message(['u1', 'u2'], { nextPageToken: 't' }), {} as any)
    saveFirestoreDocumentList(message(['u2', 'u3'], { append: true }), {} as any)

    expect(listingByCollection[COLLECTION]?.ids).toEqual(['u1', 'u2', 'u3'])
  })

  it.each([
    ['no collection name', { firestoreListCollection: null, firestoreListText: body(['u1']) }],
    ['no body', { firestoreListCollection: COLLECTION, firestoreListText: '' }],
    ['a broken body', { firestoreListCollection: COLLECTION, firestoreListText: '{' }],
    ['not our message', { firestoreStreamId: 's1', firestoreChunkedText: '1\n[]' }],
  ])(
    '%s: returns quietly, since throwing would also stop the cache collection on the same listener',
    (_label, data) => {
      expect(() => saveFirestoreDocumentList(data as any, {} as any)).not.toThrow()
      expect(listingByCollection).toEqual({})
    },
  )

  it('does not throw even when data is null', () => {
    expect(() => saveFirestoreDocumentList(null as any, {} as any)).not.toThrow()
  })
})
