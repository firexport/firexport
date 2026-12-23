import { describe, expect, it } from 'vitest'
import { isFirestoreReq } from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq } from '../entrypoints/interceptor/type.interceptor'

// This is a characterization test. If these conditions drift, the cache of the advanced plan is entirely empty, and
// neither compile nor build tells you so.

const HOST = 'firestore.clients6.google.com'
const PATH = '/google.firestore.v1.Firestore/Listen/channel'

function req(over: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: PATH, search: '', method: 'GET', headers: {}, ...over }
}

describe('isFirestoreReq', () => {
  it('passes when host + path + method all match', () => {
    expect(isFirestoreReq(req())).toBe(true)
  })

  it('does not use headers for the check', () => {
    expect(isFirestoreReq(req({ headers: { 'x-anything': '1' } }))).toBe(true)
  })

  it.each([
    ['a similar but different host', { host: 'firestore.googleapis.com' }],
    ['the Write stream, not Listen', { path: '/google.firestore.v1.Firestore/Write/channel' }],
    ['a POST request', { method: 'POST' }],
  ])('filters out %s', (_label, over) => {
    expect(isFirestoreReq(req(over))).toBe(false)
  })

  it('known bug: the method comparison is case-sensitive', () => {
    // interceptor/index.ts passes on the method of fetch(url, { method }) as is. By the fetch spec 'get' is equivalent
    // to 'GET', but it is missed here. (The path that comes as a Request object is not affected, because the
    // constructor normalizes it to upper case.)
    expect(isFirestoreReq(req({ method: 'get' }))).toBe(false)
  })

  it('known bug: the path is compared for an exact match, so it is missed when it comes with a query string', () => {
    // The current caller passes URL.pathname, so it is safe. This is here to say that it silently breaks the moment the
    // passed value is changed to href or to one that includes search.
    expect(isFirestoreReq(req({ path: `${PATH}?VER=8&database=x` }))).toBe(false)
  })
})
