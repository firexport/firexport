import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildRead,
  buildWrite,
  FIRESTORE_WRITES_PER_REQUEST,
  googleError,
  sendFirestore,
} from '../entrypoints/background/google/firestore'
import type { FirestoreCall } from '../entrypoints/background/google/firestore'
import { GoogleApiError } from '../utils/googleApi'
import type { FirestoreReadRequest, FirestoreWriteRequest } from '../utils/googleApi'

// This is a regression test. It asserts the Firestore REST side of the Google API base (2026-10-12) as the correct
// behavior: paths are encoded segment by segment, a request with the wrong shape or a write outside the target throws
// before it is sent, and Google's error status is carried over as the code. The shape of the requests was confirmed on
// 2026-10-12 by sending the same requests to the emulator (firebase-tools, `demo-firexport`).

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'

afterEach(() => {
  vi.unstubAllGlobals()
})

function read(request: FirestoreReadRequest, target = TARGET): FirestoreCall {
  return buildRead(target, request)
}

function code(run: () => unknown): string {
  try {
    run()
  } catch (e) {
    return e instanceof GoogleApiError ? `${e.code}: ${e.detail}` : `not GoogleApiError: ${e}`
  }

  return 'no throw'
}

describe('buildRead', () => {
  it('list of collection IDs: at the root and under a document', () => {
    expect(read({ op: 'listCollectionIds', parent: '' })).toEqual({
      method: 'POST',
      path: `${ROOT}:listCollectionIds`,
      query: new URLSearchParams(),
      body: {},
    })
    expect(read({ op: 'listCollectionIds', parent: 'users/u1', pageSize: 50, pageToken: 'p2' })).toMatchObject({
      path: `${ROOT}/users/u1:listCollectionIds`,
      body: { pageSize: 50, pageToken: 'p2' },
    })
  })

  it('one document and a mask', () => {
    const call = read({ op: 'getDocument', path: 'users/u1', mask: ['name', 'a.b'] })

    expect(call.method).toBe('GET')
    expect(call.path).toBe(`${ROOT}/users/u1`)
    expect(call.query.getAll('mask.fieldPaths')).toEqual(['name', 'a.b'])
  })

  // Document history (2026-10-23): PITR reads. Aligning the time is the caller's job (history/time.ts); here only the
  // RFC 3339 `Z` form is checked.
  it('a document at a past time: readTime goes into the query string', () => {
    const call = read({ op: 'getDocument', path: 'users/u1', readTime: '2026-10-23T03:47:09.609101Z' })

    expect(call.path).toBe(`${ROOT}/users/u1`)
    expect(call.query.get('readTime')).toBe('2026-10-23T03:47:09.609101Z')
    expect(read({ op: 'getDocument', path: 'users/u1' }).query.has('readTime')).toBe(false)
  })

  it('the database itself: the admin API path outside documents', () => {
    expect(read({ op: 'getDatabase' })).toEqual({
      method: 'GET',
      path: 'projects/firexport-test/databases/(default)',
      query: new URLSearchParams(),
    })
  })

  it('list of documents: page, order, mask and showMissing go into the query string', () => {
    const call = read({
      op: 'listDocuments',
      collection: 'users/u1/orders',
      pageSize: 300,
      pageToken: 'tok',
      orderBy: '__name__',
      mask: ['total'],
      showMissing: true,
    })

    expect(call.path).toBe(`${ROOT}/users/u1/orders`)
    expect(call.query.toString()).toBe(
      'pageSize=300&pageToken=tok&mask.fieldPaths=total&orderBy=__name__&showMissing=true',
    )
  })

  it('query and aggregation: the body is the JSON as received', () => {
    const structuredQuery = { from: [{ collectionId: 'users' }], limit: 10 }
    const structuredAggregationQuery = { structuredQuery, aggregations: [{ alias: 'n', count: {} }] }

    expect(read({ op: 'runQuery', parent: '', structuredQuery })).toEqual({
      method: 'POST',
      path: `${ROOT}:runQuery`,
      query: new URLSearchParams(),
      body: { structuredQuery },
    })
    expect(read({ op: 'runAggregationQuery', parent: 'users/u1', structuredAggregationQuery })).toMatchObject({
      path: `${ROOT}/users/u1:runAggregationQuery`,
      body: { structuredAggregationQuery },
    })
  })

  it('encodes IDs segment by segment: `?`, `#`, `%`, a space and `:` do not split the path', () => {
    expect(read({ op: 'getDocument', path: 'a b/x?y#z%:w' }).path).toBe(`${ROOT}/a%20b/x%3Fy%23z%25%3Aw`)
  })

  it('a named database and a domain-scoped project', () => {
    expect(
      read({ op: 'getDocument', path: 'c/d' }, { projectId: 'example.com:proj', databaseId: 'enter-mongo' }).path,
    ).toBe('projects/example.com:proj/databases/enter-mongo/documents/c/d')
  })

  it.each([
    ['project', { op: 'getDocument', path: 'c/d' }, { projectId: 'a/b', databaseId: '(default)' }, 'bad project id'],
    ['database', { op: 'getDocument', path: 'c/d' }, { projectId: 'p', databaseId: '../x' }, 'bad database id'],
    ['a collection where a document belongs', { op: 'getDocument', path: 'c' }, TARGET, 'not a document path'],
    [
      'a document where a collection belongs',
      { op: 'listDocuments', collection: 'c/d' },
      TARGET,
      'not a collection path',
    ],
    ['the parent is a collection', { op: 'runQuery', parent: 'c', structuredQuery: {} }, TARGET, 'not a document path'],
    ['an empty segment', { op: 'getDocument', path: 'c//d' }, TARGET, 'bad document path'],
    ['a `..` segment', { op: 'getDocument', path: 'c/..' }, TARGET, 'bad document path'],
    ['page size 0', { op: 'listDocuments', collection: 'c', pageSize: 0 }, TARGET, 'bad page size'],
    ['a fractional page size', { op: 'listDocuments', collection: 'c', pageSize: 1.5 }, TARGET, 'bad page size'],
    ['the mask is a string', { op: 'getDocument', path: 'c/d', mask: 'name' }, TARGET, 'bad mask'],
    [
      'readTime does not end in Z',
      { op: 'getDocument', path: 'c/d', readTime: '2026-10-23T12:00:00+09:00' },
      TARGET,
      'bad read time',
    ],
    ['readTime is a number', { op: 'getDocument', path: 'c/d', readTime: 1 }, TARGET, 'bad read time'],
    [
      'the database metadata checks the target too',
      { op: 'getDatabase' },
      { projectId: 'p', databaseId: '../x' },
      'bad database id',
    ],
    ['the query is an array', { op: 'runQuery', parent: '', structuredQuery: [] }, TARGET, 'expected an object'],
    ['an unknown op', { op: 'deleteEverything' }, TARGET, 'unknown read op'],
  ])('rejects before sending: %s', (_name, request, target, detail) => {
    expect(code(() => buildRead(target as any, request as any))).toBe(`google_api_invalid_request: ${detail}`)
  })
})

describe('buildWrite', () => {
  const update = (name: string) => ({ update: { name, fields: { n: { integerValue: '1' } } } })

  it('commit and batchWrite: attached to the documents of the database', () => {
    const writes = [update(`${ROOT}/users/u1`), { delete: `${ROOT}/users/u2` }]

    expect(buildWrite(TARGET, { op: 'commit', writes })).toEqual({
      method: 'POST',
      path: `${ROOT}:commit`,
      query: new URLSearchParams(),
      body: { writes },
    })
    expect(buildWrite(TARGET, { op: 'batchWrite', writes }).path).toBe(`${ROOT}:batchWrite`)
  })

  it.each([
    ['another project', update('projects/other/databases/(default)/documents/users/u1')],
    ['another database', update('projects/firexport-test/databases/named/documents/users/u1')],
    ['a name that only shares the prefix', update(`${ROOT}x/users/u1`)],
    ['documents itself', update(`${ROOT}/`)],
    ['the delete is outside', { delete: 'projects/other/databases/(default)/documents/users/u1' }],
    ['the transform is outside', { transform: { document: 'projects/other/databases/(default)/documents/a/b' } }],
    ['no name', { update: { fields: {} } }],
    ['not a write', 'users/u1'],
  ])('does not send a write outside the target: %s', (_name, write) => {
    expect(code(() => buildWrite(TARGET, { op: 'commit', writes: [update(`${ROOT}/ok/1`), write as any] }))).toBe(
      'google_api_invalid_request: write outside target database',
    )
  })

  it(`takes 1..${FIRESTORE_WRITES_PER_REQUEST} writes: splitting a larger number is the caller's job`, () => {
    const many = Array.from({ length: FIRESTORE_WRITES_PER_REQUEST + 1 }, (_, i) => update(`${ROOT}/c/${i}`))

    expect(code(() => buildWrite(TARGET, { op: 'commit', writes: [] }))).toBe(
      'google_api_invalid_request: writes must be 1..500',
    )
    expect(code(() => buildWrite(TARGET, { op: 'batchWrite', writes: many }))).toBe(
      'google_api_invalid_request: writes must be 1..500',
    )
    expect(buildWrite(TARGET, { op: 'batchWrite', writes: many.slice(1) }).body).toEqual({ writes: many.slice(1) })
  })

  it('rejects an unknown op', () => {
    expect(code(() => buildWrite(TARGET, { op: 'rollback', writes: [] } as unknown as FirestoreWriteRequest))).toBe(
      'google_api_invalid_request: unknown write op',
    )
  })
})

describe('sendFirestore', () => {
  type Seen = { url: string; init: RequestInit }

  function stub(response: () => Response | Promise<Response>): Seen[] {
    const seen: Seen[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: RequestInit = {}) => {
        seen.push({ url: String(url), init })
        return response()
      }),
    )

    return seen
  }

  it('sends the Bearer token, and declares JSON only when there is a body', async () => {
    const seen = stub(() => Response.json({ documents: [] }))

    expect(
      await sendFirestore(buildRead(TARGET, { op: 'listDocuments', collection: 'c', pageSize: 2 }), 'tok'),
    ).toEqual({ documents: [] })
    await sendFirestore(buildRead(TARGET, { op: 'runQuery', parent: '', structuredQuery: {} }), 'tok')

    expect(seen[0]?.url).toBe(`https://firestore.googleapis.com/v1/${ROOT}/c?pageSize=2`)
    expect(seen[0]?.init).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer tok' }, body: undefined })
    expect(seen[1]?.url).toBe(`https://firestore.googleapis.com/v1/${ROOT}:runQuery`)
    expect(seen[1]?.init).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: '{"structuredQuery":{}}',
    })
  })

  it('can send to the emulator by changing root', async () => {
    const seen = stub(() => Response.json({}))

    await sendFirestore(buildRead(TARGET, { op: 'getDocument', path: 'c/d' }), 'owner', 'http://127.0.0.1:8080/v1/')

    expect(seen[0]?.url).toBe(`http://127.0.0.1:8080/v1/${ROOT}/c/d`)
  })

  it('the error status of Google becomes the code, and its text the detail', async () => {
    stub(() =>
      Response.json(
        { error: { code: 403, message: 'Missing or insufficient permissions.', status: 'PERMISSION_DENIED' } },
        { status: 403 },
      ),
    )

    const error = await sendFirestore(buildRead(TARGET, { op: 'getDocument', path: 'c/d' }), 'tok').catch((e) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect(error.code).toBe('PERMISSION_DENIED')
    expect(error.detail).toBe('Missing or insufficient permissions.')
  })

  it('guesses from the HTTP status when there is no status, and throws even when it is not JSON', async () => {
    expect(googleError(401, null).code).toBe('UNAUTHENTICATED')
    expect(googleError(429, { error: {} }).code).toBe('RESOURCE_EXHAUSTED')
    expect(googleError(418, 'teapot').code).toBe('HTTP_418')

    stub(() => new Response('<html>bad gateway</html>', { status: 502 }))
    expect((await sendFirestore(buildRead(TARGET, { op: 'getDocument', path: 'c/d' }), 't').catch((e) => e)).code).toBe(
      'HTTP_502',
    )
  })

  it('a network or CORS failure is NETWORK_ERROR, and a 2xx that is not JSON throws too', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    expect((await sendFirestore(buildRead(TARGET, { op: 'getDocument', path: 'c/d' }), 't').catch((e) => e)).code).toBe(
      'NETWORK_ERROR',
    )

    stub(() => new Response('not json', { status: 200 }))
    expect((await sendFirestore(buildRead(TARGET, { op: 'getDocument', path: 'c/d' }), 't').catch((e) => e)).code).toBe(
      'HTTP_200',
    )
  })
})
