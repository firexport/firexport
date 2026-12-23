/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { firestoreXhrInterceptor, isDocumentListReq } from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// The side that intercepts the document ID list of Panel view. **This is a regression test.**
//
// Measured 2026-09-23: this request comes over **XHR**, not `fetch`. Before that, based on a measurement of 2026-08-24,
// we held that "the XHR patch only touches other people's requests", but that was right only about `Listen/channel`:
// this list is Firestore data and still goes over XHR.
//
// The decision depends on three parts: the host, `mask.fieldPaths=_none_`, and the path being a **collection**. If any
// one of the three is loosened, other requests that fetch document values leak in here too, and then the document count
// is wrong.

const HOST = 'firestore.clients6.google.com'
const PATH = '/v1/projects/demo/databases/(default)/documents/users'
const SEARCH = '?mask.fieldPaths=_none_&pageSize=300&showMissing=true&alt=json&key=AIza'

function req(over: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: PATH, search: SEARCH, method: 'GET', headers: {}, ...over }
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { ...req(), body: null, ...over }
}

function xhrRes(over: Partial<XhrRes> = {}): XhrRes {
  const responseText = JSON.stringify({ documents: [{ name: 'projects/demo/databases/(default)/documents/users/u1' }] })

  return { response: responseText, responseText, responseType: '', status: 200, statusText: 'OK', ...over }
}

let posted: any[]

beforeEach(() => {
  posted = []
  vi.spyOn(window, 'postMessage').mockImplementation((data: any) => {
    posted.push(data)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isDocumentListReq', () => {
  it('true for the very request the console makes when a collection is opened', () => {
    expect(isDocumentListReq(req())).toBe(true)
  })

  it('a subcollection path (three segments) is a collection too', () => {
    expect(isDocumentListReq(req({ path: '/v1/projects/demo/databases/(default)/documents/p/pa/sub' }))).toBe(true)
  })

  it.each([
    ['a document path (two segments)', { path: '/v1/projects/demo/databases/(default)/documents/users/u1' }],
    ['a path with a verb, such as listCollectionIds', { path: `${PATH}/u1:listCollectionIds` }],
    ['nothing after documents', { path: '/v1/projects/demo/databases/(default)/documents' }],
    ['no mask, which is another request that fetches values', { search: '?pageSize=300' }],
    ['a mask that is not _none_', { search: '?mask.fieldPaths=name' }],
    ['another host', { host: 'firestore.googleapis.com' }],
    ['a method other than GET', { method: 'POST' }],
  ])('filters out %s', (_label, over) => {
    expect(isDocumentListReq(req(over))).toBe(false)
  })
})

describe('firestoreXhrInterceptor: the list branch', () => {
  it('passes on the wire name of the collection and the body as they are; the content script reads their meaning', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted).toHaveLength(1)
    expect(posted.at(0)).toEqual({
      firestoreListCollection: 'projects/demo/databases/(default)/documents/users',
      firestoreListText: xhrRes().responseText,
      firestoreListAppend: false,
    })
  })

  it('marks a request with a pageToken as append', async () => {
    await firestoreXhrInterceptor(xhrReq({ search: `${SEARCH}&pageToken=AFTOeJw` }), xhrRes())

    expect(posted.at(0)?.firestoreListAppend).toBe(true)
  })

  it('sends nothing unless the status is 2xx', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 403 }))

    expect(posted).toHaveLength(0)
  })

  it('a request that takes the list branch makes no Listen stream message', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted.some((message) => 'firestoreStreamId' in message)).toBe(false)
  })
})
