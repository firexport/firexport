/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  firestoreFetchInterceptor,
  firestoreXhrInterceptor,
  isDatastoreKindQueryReq,
  isListCollectionIdsReq,
} from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// **This is a regression test.** What the read meter (2026-09-26) added to the interceptor: reporting **only the
// counts** of two requests that are billed but have no value worth caching, and carrying the stream's database in the
// Listen chunk messages.
//
// Measured 2026-09-26 (`firexport-test`, Chrome 153, Korean console, dark):
//  - `POST /v1/projects/{p}/databases/{db}/documents:listCollectionIds?pageSize=300` (top level) and, per document,
//    `POST …/documents/{document path}:listCollectionIds`. XHR. The query builder calls it **per row** of the result
//    (60 rows of bigcoll → 60 times).
//  - `POST https://datastore.clients6.google.com/v1/projects/{p}:runQuery?alt=json&key=…`, with which the query builder
//    fills its collection list, with the body `{"databaseId":"","query":{"kind":[{"name":"__kind__"}]}}`. XHR.
//  - The Listen URL has `database=projects%2F{p}%2Fdatabases%2F(default)`.
//
// This bridge goes out over `'*'` without an origin check. So **what is not sent** is guarded here: headers
// (`Authorization`), the query string (the API key) and the raw response. What is not proven here: that the console
// keeps calling in this shape.
//
// 2026-12-16 (stage 4 of the script, the structure): the same two requests send one more message, the **collection ID
// message** (`postCollectionIds`, `postKindIds`). The meter message still carries only counts. The new message has just
// four things: the IDs, the database, the path shape of the parent collection (document IDs are `{id}`), and whether
// everything was received. Document IDs, headers and the query string are not sent.

const FIRESTORE = 'firestore.clients6.google.com'
const DATASTORE = 'datastore.clients6.google.com'
const DB_PATH = '/v1/projects/firexport-test/databases/(default)'
const DB = 'projects/firexport-test/databases/(default)'
const SECRET_SEARCH = '?pageSize=300&alt=json&key=AIzaSECRETKEY'
const SECRET_HEADERS = { Authorization: 'SAPISIDHASH secret-token', 'X-Goog-AuthUser': '1' }
const KIND_BODY = JSON.stringify({ databaseId: '', query: { kind: [{ name: '__kind__' }] } })

function req(over: Partial<CommonReq> = {}): CommonReq {
  return {
    host: FIRESTORE,
    path: `${DB_PATH}/documents:listCollectionIds`,
    search: SECRET_SEARCH,
    method: 'POST',
    headers: SECRET_HEADERS,
    ...over,
  }
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { ...req(), body: JSON.stringify({ pageSize: 300 }), ...over }
}

function kindReq(over: Partial<XhrReq> = {}): XhrReq {
  return xhrReq({ host: DATASTORE, path: '/v1/projects/firexport-test:runQuery', body: KIND_BODY, ...over })
}

function xhrRes(over: Partial<XhrRes> = {}): XhrRes {
  const responseText = JSON.stringify({ collectionIds: ['secret_collection', 'orders'] })

  return { response: responseText, responseText, responseType: '', status: 200, statusText: 'OK', ...over }
}

let posted: Array<{ data: any; targetOrigin: unknown }>

beforeEach(() => {
  posted = []
  vi.spyOn(window, 'postMessage').mockImplementation((data: any, targetOrigin?: any) => {
    posted.push({ data, targetOrigin })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isListCollectionIdsReq', () => {
  it.each([
    ['top level', `${DB_PATH}/documents:listCollectionIds`],
    ['below a document', `${DB_PATH}/documents/bigcoll/n001:listCollectionIds`],
    ['below a document of a subcollection', `${DB_PATH}/documents/a/b/c/d:listCollectionIds`],
    ['named database', '/v1/projects/firexport-test/databases/enerprise-mode/documents:listCollectionIds'],
    ['a document with a colon in its ID', `${DB_PATH}/documents/users/a:b:listCollectionIds`],
  ])('%s', (_label, path) => {
    expect(isListCollectionIdsReq(req({ path }))).toBe(true)
  })

  it('the method is case-insensitive', () => {
    expect(isListCollectionIdsReq(req({ method: 'post' }))).toBe(true)
  })

  it.each([
    ['GET', { method: 'GET' }],
    ['another host', { host: 'firestore.googleapis.com' }],
    [
      'below a collection (an odd number of segments), a shape the console does not call',
      { path: `${DB_PATH}/documents/bigcoll:listCollectionIds` },
    ],
    ['an empty segment', { path: `${DB_PATH}/documents/bigcoll//n001:listCollectionIds` }],
    ['another verb', { path: `${DB_PATH}/documents:runQuery` }],
    ['document ID list (GET, no verb)', { method: 'GET', path: `${DB_PATH}/documents/bigcoll` }],
    ['executePipeline', { path: `${DB_PATH}/documents:executePipeline` }],
  ])('is false for %s', (_label, over) => {
    expect(isListCollectionIdsReq(req(over))).toBe(false)
  })
})

describe('isDatastoreKindQueryReq', () => {
  it('is true for the very body the console sent', () => {
    expect(isDatastoreKindQueryReq(kindReq())).toBe(true)
  })

  it.each([
    [
      'an entity query: not counted, since its billing rules differ',
      JSON.stringify({ query: { kind: [{ name: 'users' }] } }),
    ],
    ['a GQL query', JSON.stringify({ gqlQuery: { queryString: 'select * from __kind__' } })],
    ['not JSON', 'not json'],
    ['kind is not an array', JSON.stringify({ query: { kind: { name: '__kind__' } } })],
    ['a / in databaseId', JSON.stringify({ databaseId: 'a/b', query: { kind: [{ name: '__kind__' }] } })],
    ['databaseId is not a string', JSON.stringify({ databaseId: 1, query: { kind: [{ name: '__kind__' }] } })],
    ['null', 'null'],
  ])('is false for the body: %s', (_label, body) => {
    expect(isDatastoreKindQueryReq(kindReq({ body }))).toBe(false)
  })

  it.each([
    ['the body is not a string', { body: null }],
    ['another host', { host: FIRESTORE }],
    ['GET', { method: 'GET' }],
    ['another path', { path: '/v1/projects/firexport-test:lookup' }],
  ])('%s: is not it', (_label, over) => {
    expect(isDatastoreKindQueryReq(kindReq(over))).toBe(false)
  })
})

describe('firestoreXhrInterceptor: the meter message', () => {
  it.each([
    ['top level → no collection', `${DB_PATH}/documents:listCollectionIds`, ''],
    ['bigcoll/n001 → bigcoll', `${DB_PATH}/documents/bigcoll/n001:listCollectionIds`, 'bigcoll'],
    ['a/b/c/d → a/b/c', `${DB_PATH}/documents/a/b/c/d:listCollectionIds`, 'a/b/c'],
    ['decodes percent-encoding', `${DB_PATH}/documents/my%20coll/doc%201:listCollectionIds`, 'my coll'],
  ])('listCollectionIds %s', async (_label, path, collection) => {
    await firestoreXhrInterceptor(xhrReq({ path }), xhrRes())

    expect(posted.at(0)).toEqual({
      data: {
        firestoreMeterRead: 'collection_list',
        firestoreMeterDatabase: DB,
        firestoreMeterCollection: collection,
      },
      targetOrigin: '*',
    })
  })

  it('decodes the database name too', async () => {
    await firestoreXhrInterceptor(
      xhrReq({ path: '/v1/projects/firexport-test/databases/named%2Ddb/documents:listCollectionIds' }),
      xhrRes(),
    )

    expect(posted.at(0)?.data.firestoreMeterDatabase).toBe('projects/firexport-test/databases/named-db')
  })

  it('Datastore __kind__ query: an empty databaseId is (default)', async () => {
    await firestoreXhrInterceptor(kindReq(), xhrRes())

    expect(posted.at(0)).toEqual({
      data: { firestoreMeterRead: 'kind_query', firestoreMeterDatabase: DB, firestoreMeterCollection: '' },
      targetOrigin: '*',
    })
  })

  it('Datastore __kind__ query: a named database', async () => {
    const body = JSON.stringify({ databaseId: 'enerprise-mode', query: { kind: [{ name: '__kind__' }] } })

    await firestoreXhrInterceptor(kindReq({ body }), xhrRes())

    expect(posted.at(0)?.data.firestoreMeterDatabase).toBe('projects/firexport-test/databases/enerprise-mode')
  })

  it('an entity runQuery sends nothing', async () => {
    await firestoreXhrInterceptor(kindReq({ body: JSON.stringify({ query: { kind: [{ name: 'users' }] } }) }), xhrRes())

    expect(posted).toEqual([])
  })

  it.each([[0], [400], [403], [500]])('status %i: is not counted', async (status) => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status }))
    await firestoreXhrInterceptor(kindReq(), xhrRes({ status }))

    expect(posted).toEqual([])
  })

  it('does not send headers, the query string, the request body or the raw response: only counts in the meter message and only IDs in the collection ID message', async () => {
    await firestoreXhrInterceptor(xhrReq({ path: `${DB_PATH}/documents/bigcoll/n001:listCollectionIds` }), xhrRes())
    await firestoreXhrInterceptor(kindReq(), xhrRes())

    const meter = posted.filter(({ data }) => 'firestoreMeterRead' in data)
    const ids = posted.filter(({ data }) => !('firestoreMeterRead' in data))

    expect(meter).toHaveLength(2)
    for (const { data } of meter) {
      expect(Object.keys(data).sort()).toEqual([
        'firestoreMeterCollection',
        'firestoreMeterDatabase',
        'firestoreMeterRead',
      ])
      expect(JSON.stringify(data)).not.toContain('secret_collection')
    }
    // A `__kind__` query whose response does not have the Datastore shape sends no ID message.
    expect(ids.map(({ data }) => Object.keys(data).sort())).toEqual([
      [
        'firestoreCollectionIds',
        'firestoreCollectionIdsComplete',
        'firestoreCollectionIdsDatabase',
        'firestoreCollectionIdsParent',
      ],
    ])

    const wire = JSON.stringify(posted)

    expect(wire).not.toContain('AIzaSECRETKEY')
    expect(wire).not.toContain('secret-token')
    expect(wire).not.toContain('n001')
    expect(wire).not.toContain('__kind__')
  })

  it('a request that took the meter branch makes no Listen or list message', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted.some(({ data }) => 'firestoreStreamId' in data || 'firestoreListCollection' in data)).toBe(false)
  })
})

describe('firestoreXhrInterceptor: the collection ID message (the structure for scripts)', () => {
  const idsOf = () => posted.filter(({ data }) => 'firestoreCollectionIds' in data || 'firestoreKindIds' in data)

  it.each([
    ['top level: everything received in one page', `${DB_PATH}/documents:listCollectionIds`, '', true],
    [
      'below a document: the shape of the parent collection',
      `${DB_PATH}/documents/bigcoll/n001:listCollectionIds`,
      'bigcoll',
      false,
    ],
    [
      'below a document of a subcollection: the document ID is {id}',
      `${DB_PATH}/documents/a/b/c/d:listCollectionIds`,
      'a/{id}/c',
      false,
    ],
    ['decodes percent-encoding', `${DB_PATH}/documents/my%20coll/doc%201:listCollectionIds`, 'my coll', false],
  ])('%s', async (_label, path, parent, complete) => {
    await firestoreXhrInterceptor(xhrReq({ path }), xhrRes())

    expect(idsOf()).toEqual([
      {
        data: {
          firestoreCollectionIds: ['secret_collection', 'orders'],
          firestoreCollectionIdsDatabase: DB,
          firestoreCollectionIdsParent: parent,
          firestoreCollectionIdsComplete: complete,
        },
        targetOrigin: '*',
      },
    ])
  })

  it.each([
    ['there is a next page', {}, { nextPageToken: 'next' }],
    ['a continued page (query string)', { search: `${SECRET_SEARCH}&pageToken=abc` }, {}],
    ['a continued page (body)', { body: JSON.stringify({ pageSize: 300, pageToken: 'abc' }) }, {}],
  ])('even at the top level, %s: not everything was received', async (_label, over, extra) => {
    const responseText = JSON.stringify({ collectionIds: ['a'], ...extra })

    await firestoreXhrInterceptor(xhrReq(over), xhrRes({ responseText }))

    expect(idsOf().at(0)?.data.firestoreCollectionIdsComplete).toBe(false)
  })

  it('leaves out IDs that are not accepted (an empty string, /, __.*__, a non-string), and sends nothing when the response is not a list', async () => {
    const responseText = JSON.stringify({ collectionIds: ['ok', '', 'a/b', '__stats__', 7, null] })

    await firestoreXhrInterceptor(xhrReq(), xhrRes({ responseText }))
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ responseText: '{"collectionIds":"x"}' }))
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ responseText: 'not json' }))

    expect(idsOf().map(({ data }) => data.firestoreCollectionIds)).toEqual([['ok']])
  })

  it('Datastore __kind__ query: sends the kind names (the last name of the path), without the statistics kinds', async () => {
    const responseText = JSON.stringify({
      batch: {
        entityResults: [
          { entity: { key: { path: [{ kind: '__kind__', name: 'users' }] } } },
          { entity: { key: { path: [{ kind: '__kind__', name: 'orders' }] } } },
          { entity: { key: { path: [{ kind: '__kind__', name: '__Stat_Total__' }] } } },
          { entity: { key: { path: [] } } },
          null,
        ],
      },
    })

    await firestoreXhrInterceptor(kindReq(), xhrRes({ responseText }))

    expect(idsOf()).toEqual([
      { data: { firestoreKindIds: ['users', 'orders'], firestoreKindIdsDatabase: DB }, targetOrigin: '*' },
    ])
  })

  it('sends nothing when it is not 2xx', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 403 }))

    expect(idsOf()).toEqual([])
  })
})

describe('firestoreStreamDatabase of the Listen chunk messages', () => {
  const LISTEN_PATH = '/google.firestore.v1.Firestore/Listen/channel'
  const LISTEN_SEARCH = '?VER=8&database=projects%2Ffirexport-test%2Fdatabases%2F(default)&RID=rpc&SID=secret-sid'

  function listenXhr(search = LISTEN_SEARCH): XhrReq {
    return { host: FIRESTORE, path: LISTEN_PATH, search, method: 'GET', headers: {}, body: null }
  }

  function listenFetch(search = LISTEN_SEARCH): FetchReq {
    return { host: FIRESTORE, path: LISTEN_PATH, search, method: 'GET', headers: {}, body: null }
  }

  function fetchRes(chunks: string[]): Response {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk))
        }
        controller.close()
      },
    })

    return { ok: true, body } as unknown as Response
  }

  it('XHR: sends the decoded database of the URL with the chunks, and not with the end signal', async () => {
    await firestoreXhrInterceptor(listenXhr(), xhrRes({ responseText: 'chunk' }))

    expect(posted.map(({ data }) => data)).toEqual([
      { firestoreStreamId: expect.any(String), firestoreChunkedText: 'chunk', firestoreStreamDatabase: DB },
      { firestoreStreamId: expect.any(String), firestoreStreamEnd: true },
    ])
  })

  it('fetch: sends it with every chunk', async () => {
    await firestoreFetchInterceptor(listenFetch(), fetchRes(['a', 'b']))

    expect(posted.map(({ data }) => data)).toEqual([
      { firestoreStreamId: expect.any(String), firestoreChunkedText: 'a', firestoreStreamDatabase: DB },
      { firestoreStreamId: expect.any(String), firestoreChunkedText: 'b', firestoreStreamDatabase: DB },
      { firestoreStreamId: expect.any(String), firestoreStreamEnd: true },
    ])
  })

  it('null when there is no database, and the rest of the query string (session ID and so on) is not sent', async () => {
    await firestoreXhrInterceptor(listenXhr('?VER=8&SID=secret-sid'), xhrRes({ responseText: 'chunk' }))

    expect(posted.at(0)?.data.firestoreStreamDatabase).toBeNull()
    expect(JSON.stringify(posted)).not.toContain('secret-sid')
  })
})

// 2026-12-11, Console usage (the read meter counts writes and deletes too). Measured (`firexport-test`, Chrome 159,
// Korean console): adding a field is `:batchGet` → `:commit` (verify) → `PATCH …?updateMask.fieldPaths=…`; adding a
// document is the same two checks (for a document that does not exist) → `PATCH` (no mask); deleting a field is an
// `update` on the Write stream (with a field mask); deleting a document is `GET …?recursive=true` (going through the
// documents below it) → a `delete` on the Write stream. COUNT in the query builder is `:runAggregationQuery` (explain).
// For all of them **only counts** are sent: document values, field names, queries, headers, the query string and the
// auth headers of the request that opens the Write stream do not cross the bridge.
describe("Console usage: the console's writes and deletes, and the checks before a write", () => {
  const DOCS = `${DB}/documents`
  const WRITE_PATH = '/google.firestore.v1.Firestore/Write/channel'
  const WRITE_SEARCH =
    '?VER=8&database=projects%2Ffirexport-test%2Fdatabases%2F(default)&RID=rpc&SID=secret-sid&AID=0&zx=x&t=1'
  const SECRET_FIELDS = { secret_field: { stringValue: 'secret value' } }

  function usage(source: string, collection: string, count?: number) {
    return {
      data: {
        firestoreMeterRead: source,
        firestoreMeterDatabase: DB,
        firestoreMeterCollection: collection,
        ...(count === undefined ? {} : { firestoreMeterCount: count }),
      },
      targetOrigin: '*',
    }
  }

  function channelBody(data: object, extra: Record<string, string> = {}): string {
    return new URLSearchParams({ count: '1', ofs: '1', ...extra, req0___data__: JSON.stringify(data) }).toString()
  }

  function writeChannel(body: FetchReq['body'], over: Partial<FetchReq> = {}): FetchReq {
    return {
      host: FIRESTORE,
      path: WRITE_PATH,
      search: WRITE_SEARCH,
      method: 'POST',
      headers: SECRET_HEADERS,
      body,
      ...over,
    }
  }

  function streamOf(text: string): ReadableStream<Uint8Array> {
    const encoded = new TextEncoder().encode(text)

    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded)
        controller.close()
      },
    })
  }

  function okRes(status = 200): Response {
    return { ok: status >= 200 && status < 300, status, body: null } as unknown as Response
  }

  it('batchGet: 1 per requested document (missing ones too), one message per collection', async () => {
    const responseText = JSON.stringify([
      { found: { name: `${DOCS}/fx_edit_probe/a`, fields: SECRET_FIELDS }, readTime: 't' },
      { missing: `${DOCS}/fx_edit_probe/b`, readTime: 't' },
      { missing: `${DOCS}/users/u1/orders/o1`, readTime: 't' },
    ])

    await firestoreXhrInterceptor(
      xhrReq({
        path: `${DB_PATH}/documents:batchGet`,
        body: JSON.stringify({ documents: [`${DOCS}/fx_edit_probe/a`] }),
      }),
      xhrRes({ responseText }),
    )

    expect(posted).toEqual([usage('write_check', 'fx_edit_probe', 2), usage('write_check', 'users/u1/orders')])
  })

  it('commit: verify is a check (a read), update is a write, delete is a delete', async () => {
    const body = JSON.stringify({
      writes: [
        { verify: `${DOCS}/fx_edit_probe/a`, currentDocument: { updateTime: 't' } },
        { update: { name: `${DOCS}/fx_edit_probe/a`, fields: SECRET_FIELDS } },
        { delete: `${DOCS}/fx_edit_probe/c` },
        { update: { name: 'projects/firexport-test/databases/other/documents/x/y', fields: {} } },
      ],
    })

    await firestoreXhrInterceptor(xhrReq({ path: `${DB_PATH}/documents:commit`, body }), xhrRes({ responseText: '{}' }))

    expect(posted).toEqual([
      usage('write_check', 'fx_edit_probe'),
      usage('write', 'fx_edit_probe'),
      usage('delete', 'fx_edit_probe'),
    ])
  })

  it.each([
    ['editing a field (mask)', '?updateMask.fieldPaths=fx_usage_probe&alt=json&key=AIzaSECRETKEY'],
    ['saving a document (no mask)', '?alt=json&key=AIzaSECRETKEY'],
  ])('PATCH of a document: %s is 1 write', async (_label, search) => {
    await firestoreXhrInterceptor(
      xhrReq({
        method: 'PATCH',
        path: `${DB_PATH}/documents/fx_edit_probe/a`,
        search,
        body: JSON.stringify({ fields: SECRET_FIELDS }),
      }),
      xhrRes({ responseText: JSON.stringify({ name: `${DOCS}/fx_edit_probe/a`, fields: SECRET_FIELDS }) }),
    )

    expect(posted).toEqual([usage('write', 'fx_edit_probe')])
  })

  it('DELETE of a document is 1 delete: a document of a subcollection goes to that path, and percent-encoding is decoded', async () => {
    await firestoreXhrInterceptor(
      xhrReq({ method: 'DELETE', path: `${DB_PATH}/documents/my%20coll/d1/sub/d2`, body: null }),
      xhrRes({ responseText: '{}' }),
    )

    expect(posted).toEqual([usage('delete', 'my coll/d1/sub')])
  })

  it.each([
    ['1 when there are no documents below it', '{}', undefined],
    [
      '1 per returned document below it',
      JSON.stringify({ documents: [{ name: 'x' }, { name: 'y' }, { name: 'z' }] }),
      3,
    ],
  ])('going through the documents before a delete (GET recursive=true): %s', async (_label, responseText, count) => {
    await firestoreXhrInterceptor(
      xhrReq({
        method: 'GET',
        path: `${DB_PATH}/documents/fx_edit_probe/a`,
        search: '?pageSize=300&recursive=true&alt=json&key=AIzaSECRETKEY',
        body: null,
      }),
      xhrRes({ responseText }),
    )

    expect(posted).toEqual([usage('write_check', 'fx_edit_probe', count)])
  })

  it('does not count a document GET that is not recursive', async () => {
    await firestoreXhrInterceptor(
      xhrReq({ method: 'GET', path: `${DB_PATH}/documents/fx_edit_probe/a`, search: '?alt=json', body: null }),
      xhrRes({ responseText: '{}' }),
    )

    expect(posted).toEqual([])
  })

  it.each([
    [
      'top-level collection',
      `${DB_PATH}/documents:runAggregationQuery`,
      { from: [{ collectionId: 'users' }] },
      '3',
      'users',
      3,
    ],
    [
      'subcollection',
      `${DB_PATH}/documents/users/u1:runAggregationQuery`,
      { from: [{ collectionId: 'orders' }] },
      2,
      'users/u1/orders',
      2,
    ],
    [
      'a collection group goes to the database level',
      `${DB_PATH}/documents:runAggregationQuery`,
      { from: [{ collectionId: 'orders', allDescendants: true }] },
      1,
      '',
      undefined,
    ],
  ])(
    'COUNT in the query builder: %s, with the count from readOperations of explainMetrics',
    async (_label, path, structuredQuery, readOperations, collection, count) => {
      const body = JSON.stringify({
        structuredAggregationQuery: { structuredQuery, aggregations: [{ alias: 'field_1', count: {} }] },
        explainOptions: { analyze: true },
      })
      const responseText = JSON.stringify([
        { result: { aggregateFields: { field_1: { integerValue: '12' } } }, readTime: 't' },
        { explainMetrics: { executionStats: { readOperations } } },
      ])

      await firestoreXhrInterceptor(xhrReq({ path, body }), xhrRes({ responseText }))

      expect(posted).toEqual([usage('run_query', collection, count)])
    },
  )

  it.each([[400], [403], [500]])('does not count writes and checks with status %i', async (status) => {
    await firestoreXhrInterceptor(
      xhrReq({ method: 'PATCH', path: `${DB_PATH}/documents/fx_edit_probe/a`, body: '{}' }),
      xhrRes({ status, responseText: '{}' }),
    )
    await firestoreXhrInterceptor(
      xhrReq({ path: `${DB_PATH}/documents:commit`, body: JSON.stringify({ writes: [{ delete: `${DOCS}/a/b` }] }) }),
      xhrRes({ status, responseText: '{}' }),
    )

    expect(posted).toEqual([])
  })

  it('Write stream (fetch): counts writes and deletes even when the body is the stream of a Request, as in the console', async () => {
    await firestoreFetchInterceptor(
      writeChannel(
        streamOf(
          channelBody({
            streamToken: 'secret-stream-token',
            writes: [
              {
                update: { name: `${DOCS}/fx_edit_probe/a`, fields: SECRET_FIELDS },
                updateMask: { fieldPaths: ['secret_field'] },
              },
            ],
          }),
        ),
      ),
      okRes(),
    )
    await firestoreFetchInterceptor(
      writeChannel(
        channelBody({
          streamToken: 'secret-stream-token',
          writes: [{ delete: `${DOCS}/fx_edit_probe/a` }, { delete: `${DOCS}/fx_edit_probe/a/sub/b` }],
        }),
      ),
      okRes(),
    )

    expect(posted).toEqual([
      usage('write', 'fx_edit_probe'),
      usage('delete', 'fx_edit_probe'),
      usage('delete', 'fx_edit_probe/a/sub'),
    ])
  })

  it('sends nothing for the request that opens the Write stream (its body holds the auth headers) or for a response that is not 2xx', async () => {
    const handshake = channelBody(
      { database: DB },
      { headers: 'X-Goog-Api-Key:AIzaSECRETKEY\r\nAuthorization:SAPISIDHASH secret-token\r\n' },
    )

    await firestoreFetchInterceptor(writeChannel(handshake), okRes())
    await firestoreFetchInterceptor(writeChannel(streamOf(handshake)), okRes())
    await firestoreFetchInterceptor(
      writeChannel(channelBody({ streamToken: 't', writes: [{ delete: `${DOCS}/fx_edit_probe/a` }] })),
      okRes(400),
    )
    await firestoreFetchInterceptor(writeChannel('{', { method: 'GET' }), okRes())

    expect(posted).toEqual([])
  })

  it('does not send headers, the query string, document values, field names or stream tokens: a count message has just four keys', async () => {
    await firestoreXhrInterceptor(
      xhrReq({
        method: 'PATCH',
        path: `${DB_PATH}/documents/fx_edit_probe/a`,
        search: '?updateMask.fieldPaths=secret_field&key=AIzaSECRETKEY',
        body: JSON.stringify({ fields: SECRET_FIELDS }),
      }),
      xhrRes({ responseText: JSON.stringify({ fields: SECRET_FIELDS }) }),
    )
    await firestoreXhrInterceptor(
      xhrReq({ path: `${DB_PATH}/documents:batchGet` }),
      xhrRes({
        responseText: JSON.stringify([
          { found: { name: `${DOCS}/fx_edit_probe/a`, fields: SECRET_FIELDS } },
          { missing: `${DOCS}/fx_edit_probe/b` },
        ]),
      }),
    )
    await firestoreFetchInterceptor(
      writeChannel(
        streamOf(
          // The body of the console's write stream carries the auth headers too: only the counts are taken inside the
          // page and the rest is thrown away (not passed on).
          channelBody(
            {
              streamToken: 'secret-stream-token',
              writes: [
                {
                  update: { name: `${DOCS}/fx_edit_probe/a`, fields: SECRET_FIELDS },
                  updateMask: { fieldPaths: ['secret_field'] },
                },
              ],
            },
            { $httpHeaders: 'Authorization:SAPISIDHASH secret-token\r\nX-Goog-AuthUser:1\r\n' },
          ),
        ),
      ),
      okRes(),
    )

    const wire = JSON.stringify(posted)

    expect(posted).toHaveLength(3)
    for (const { data } of posted) {
      expect(Object.keys(data).every((key) => key.startsWith('firestoreMeter'))).toBe(true)
    }
    expect(wire).not.toContain('AIzaSECRETKEY')
    expect(wire).not.toContain('secret-token')
    expect(wire).not.toContain('secret-sid')
    expect(wire).not.toContain('secret_field')
    expect(wire).not.toContain('secret value')
    expect(wire).not.toContain('secret-stream-token')
  })
})
