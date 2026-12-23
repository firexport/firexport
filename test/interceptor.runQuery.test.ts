/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  firestoreFetchInterceptor,
  firestoreXhrInterceptor,
  isRunQueryReq,
} from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// The side that intercepts the query builder's full results (`documents:runQuery`). **This is a regression test**: it
// is not a characterization that pins the current behavior but asserts the correct behavior.
//
// Measured 2026-10-20 (`firexport-test`, Korean console): whether the query builder is entered by URL or "Run query" is
// pressed, it calls `POST …/documents:runQuery` by **XHR**, and the body is the query's `structuredQuery` (with its own
// limit) plus `explainOptions: { analyze: true }`. The same query goes on `Listen/channel` with a limit of 50. While
// this was not looked at, the cache held only the first 50.
//
// Four things are protected here.
// - The check: host, POST and path are **exactly** that verb. `:runAggregationQuery` (no values), Datastore's
//   `runQuery` (a different host, belongs to the read meter) and the editor's `:executePipeline` do not match.
// - The shape of the message: **exactly one** key (the response text). The request headers (`Authorization`), the query
//   string (API key) and the request body (the user's query) are not sent, because this message goes out to `'*'`
//   (approved 2026-10-20).
// - Nothing is sent unless it is 2xx. If the request has a field mask (`structuredQuery.select`), the response is not
//   sent, because partial documents would overwrite complete cached documents. For that query **only the count** goes
//   to the meter (2026-12-12, `panel_filter`; the filter card of the Panel view sends it. See the measured fixture
//   below).
// - A runQuery that comes as fetch is not looked at (never observed in the real console), and its body is not read
//   either.

const HOST = 'firestore.clients6.google.com'
const PROJECT = 'firexport-test'
const PATH = `/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`

// The shape of the query string of the measured URL. The key value is a planted fake: `AIza` must not appear anywhere
// in a message.
const SEARCH = '?alt=json&key=AIzaSyPlanted-not-a-real-key_000'
const SECRET_HEADERS = {
  Authorization: 'SAPISIDHASH 1792460892_planted-secret-hash',
  'X-Goog-AuthUser': 'planted-authuser-7',
}

// The exact shape of the measured body (only the collection was changed). This text must not be carried in the message.
const REQUEST_BODY = JSON.stringify({
  structuredQuery: {
    from: [{ collectionId: 'bigcoll' }],
    orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit: 100,
  },
  parent: `projects/${PROJECT}/databases/(default)/documents`,
  explainOptions: { analyze: true },
})

// In the happy-dom environment import.meta.url is not a file path. Read relative to process.cwd().
const FIXTURE = JSON.parse(readFileSync(resolve(process.cwd(), 'test/fixtures/run-query/bigcoll.json'), 'utf8'))
const RESPONSE_TEXT: string = FIXTURE.runQuery[0].text

function req(over: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: PATH, search: SEARCH, method: 'POST', headers: { ...SECRET_HEADERS }, ...over }
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { ...req(), body: REQUEST_BODY, ...over }
}

function xhrRes(over: Partial<XhrRes> = {}): XhrRes {
  return {
    response: RESPONSE_TEXT,
    responseText: RESPONSE_TEXT,
    responseType: '',
    status: 200,
    statusText: 'OK',
    ...over,
  }
}

let posted: any[]
let targets: unknown[]

beforeEach(() => {
  posted = []
  targets = []
  vi.spyOn(window, 'postMessage').mockImplementation((data: any, target?: any) => {
    posted.push(data)
    targets.push(target)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('fixture', () => {
  it('the measured response was an XHR POST with 66 documents and explainMetrics, the premise of the assertions below', () => {
    const parsed = JSON.parse(RESPONSE_TEXT)

    expect(FIXTURE.runQuery[0].transport).toBe('XHR')
    expect(FIXTURE.runQuery[0].method).toBe('POST')
    expect(parsed.filter((element: any) => element.document)).toHaveLength(66)
    expect(parsed.at(-1)).toHaveProperty('explainMetrics')
  })
})

describe('isRunQueryReq', () => {
  it('is true for the measured request of the query builder', () => {
    expect(isRunQueryReq(req())).toBe(true)
  })

  it.each([
    [
      'the parent of a subcollection query (below a document)',
      `/v1/projects/${PROJECT}/databases/(default)/documents/users/u1:runQuery`,
    ],
    [
      'below a document whose ID contains :',
      `/v1/projects/${PROJECT}/databases/(default)/documents/users/a:b:runQuery`,
    ],
    ['percent-encoded (default)', `/v1/projects/${PROJECT}/databases/%28default%29/documents:runQuery`],
    ['a named database', `/v1/projects/${PROJECT}/databases/enerprise-mode/documents:runQuery`],
  ])('is true for %s too', (_label, path) => {
    expect(isRunQueryReq(req({ path }))).toBe(true)
  })

  it('the method is case-insensitive, and the query string and headers are not used for the check', () => {
    expect(isRunQueryReq(req({ method: 'post', search: '', headers: {} }))).toBe(true)
  })

  it.each([
    ['GET', { method: 'GET' }],
    [
      'another host (firestore.googleapis.com: the REST calls of the extension itself go out from the background)',
      { host: 'firestore.googleapis.com' },
    ],
    [
      'runQuery of Datastore (the __kind__ query of the read meter)',
      { host: 'datastore.clients6.google.com', path: `/v1/projects/${PROJECT}:runQuery` },
    ],
    [
      'an aggregation (:runAggregationQuery)',
      { path: `/v1/projects/${PROJECT}/databases/(default)/documents:runAggregationQuery` },
    ],
    [
      'an editor run (:executePipeline)',
      { path: `/v1/projects/${PROJECT}/databases/(default)/documents:executePipeline` },
    ],
    ['a verb with a suffix (:runQueryX)', { path: `${PATH}X` }],
    ['a path with a trailing /', { path: `${PATH}/` }],
    ['a version other than v1', { path: `/v1beta1/projects/${PROJECT}/databases/(default)/documents:runQuery` }],
    [
      'a path with an extra segment before projects',
      { path: `/v1/x/projects/${PROJECT}/databases/(default)/documents:runQuery` },
    ],
    ['a path without documents', { path: `/v1/projects/${PROJECT}/databases/(default):runQuery` }],
    ['the Listen channel', { path: '/google.firestore.v1.Firestore/Listen/channel' }],
    [
      'the document ID list (GET, mask.fieldPaths=_none_)',
      {
        method: 'GET',
        path: `/v1/projects/${PROJECT}/databases/(default)/documents/users`,
        search: '?mask.fieldPaths=_none_',
      },
    ],
  ])('filters out %s', (_label, over) => {
    expect(isRunQueryReq(req(over))).toBe(false)
  })
})

describe('firestoreXhrInterceptor: runQuery of the query builder', () => {
  it('sends only the response text, exact to the byte, with targetOrigin *', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted).toStrictEqual([{ firestoreRunQueryText: RESPONSE_TEXT }])
    expect(targets).toEqual(['*'])
  })

  it('has the headers, query string and request body nowhere in the message', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    const serialized = JSON.stringify(posted)

    for (const secret of ['AIza', 'key=', ...Object.values(SECRET_HEADERS)]) {
      expect(serialized).not.toContain(secret)
    }
    // Text that is only in the request body: the response has no explainOptions.
    expect(serialized).not.toContain('explainOptions')
  })

  it('sends a subcollection query in the same shape too', async () => {
    await firestoreXhrInterceptor(
      xhrReq({ path: `/v1/projects/${PROJECT}/databases/(default)/documents/users/u1:runQuery` }),
      xhrRes(),
    )

    expect(posted).toStrictEqual([{ firestoreRunQueryText: RESPONSE_TEXT }])
  })

  it.each([400, 403, 500, 0])(
    'sends nothing when the status is %s, since there is nothing to put in the cache',
    async (status) => {
      await firestoreXhrInterceptor(xhrReq(), xhrRes({ status }))

      expect(posted).toHaveLength(0)
    },
  )

  it('does not send the response of a query with a field mask (structuredQuery.select), whose partial documents would overwrite complete cached ones, and sends only the count', async () => {
    const masked = JSON.stringify({
      structuredQuery: { select: { fields: [{ fieldPath: 'n' }] }, from: [{ collectionId: 'bigcoll' }] },
      parent: `projects/${PROJECT}/databases/(default)/documents`,
    })

    await firestoreXhrInterceptor(xhrReq({ body: masked }), xhrRes())

    // If the response has explainMetrics (readOperations is 66 in this fixture), it is exactly that number.
    expect(posted).toStrictEqual([
      {
        firestoreMeterRead: 'panel_filter',
        firestoreMeterDatabase: `projects/${PROJECT}/databases/(default)`,
        firestoreMeterCollection: 'bigcoll',
        firestoreMeterCount: 66,
      },
    ])
    expect(posted.some((message) => 'firestoreRunQueryText' in message)).toBe(false)
  })

  it.each<[string, () => XhrReq['body']]>([
    ['unreadable text', () => '{not json'],
    ['Blob', () => new Blob([REQUEST_BODY], { type: 'application/json' })],
    ['null', () => null],
    ['undefined', () => undefined],
  ])(
    'when the request body is %s the mask is unknown, so it is sent as is and the result is not thrown away because of an unknown shape',
    async (_label, makeBody) => {
      await firestoreXhrInterceptor(xhrReq({ body: makeBody() }), xhrRes())

      expect(posted).toStrictEqual([{ firestoreRunQueryText: RESPONSE_TEXT }])
    },
  )

  it('makes no Listen stream message, so the receiving side does not mix the two', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted.some((message) => 'firestoreStreamId' in message || 'firestoreChunkedText' in message)).toBe(false)
  })

  it('does not send a response whose text could not be read because responseType is json (an empty string), since there is nothing to send', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ responseText: '', responseType: 'json' }))

    expect(posted).toHaveLength(0)
  })
})

// Measured 2026-12-11 (panel-filter.json): when the filter card of the Panel view was applied, the console sent a
// `:runQuery` with `select`, `offset 300` and `limit 1`, and the response had only the number of skipped documents
// (`skippedResults`). That number was billed as is (for one query of the same shape, 68 skipped → `read_ops_count` 68).
// Before that, this request was thrown away entirely and the meter counted 0.
describe('firestoreXhrInterceptor: the masked query of the Panel view filter card', () => {
  const PANEL_FILTER = JSON.parse(
    readFileSync(resolve(process.cwd(), 'test/fixtures/run-query/panel-filter.json'), 'utf8'),
  )
  const DB = `projects/${PROJECT}/databases/(default)`

  function meterMessage(collection: string, count?: number) {
    return {
      firestoreMeterRead: 'panel_filter',
      firestoreMeterDatabase: DB,
      firestoreMeterCollection: collection,
      ...(count === undefined ? {} : { firestoreMeterCount: count }),
    }
  }

  function panelFilterReq(over: Partial<XhrReq> = {}): XhrReq {
    return xhrReq({ path: PANEL_FILTER.path, body: PANEL_FILTER.requestBody, ...over })
  }

  it('the measured request and response: sends the 102 skipped as panel_filter of that collection, with targetOrigin *', async () => {
    await firestoreXhrInterceptor(panelFilterReq(), xhrRes({ responseText: PANEL_FILTER.responseText }))

    expect(JSON.parse(PANEL_FILTER.requestBody).structuredQuery).toMatchObject({ offset: 300, limit: 1 })
    expect(posted).toStrictEqual([meterMessage('fx_leave_probe', 102)])
    expect(targets).toEqual(['*'])
  })

  it('the count message has only four keys, without field names, values, response text, headers or the query string', async () => {
    await firestoreXhrInterceptor(panelFilterReq(), xhrRes({ responseText: PANEL_FILTER.responseText }))

    const serialized = JSON.stringify(posted)

    expect(Object.keys(posted[0]).sort()).toEqual([
      'firestoreMeterCollection',
      'firestoreMeterCount',
      'firestoreMeterDatabase',
      'firestoreMeterRead',
    ])
    for (const secret of [
      '"state"',
      'stringValue',
      'skippedResults',
      'readTime',
      'AIza',
      'key=',
      ...Object.values(SECRET_HEADERS),
    ]) {
      expect(serialized).not.toContain(secret)
    }
  })

  it.each<[string, unknown[], number | undefined]>([
    [
      'with more than 301 matches, 300 skipped + 1 returned',
      [{ document: { name: `${DB}/documents/fx_leave_probe/m301` }, skippedResults: 300 }],
      301,
    ],
    ['adds up the skips of each element', [{ skippedResults: 2 }, { skippedResults: 3 }], 5],
    ['at least 1 when no document matches', [{ readTime: 't' }], undefined],
    [
      'the number in explainMetrics when present',
      [{ skippedResults: 102 }, { explainMetrics: { executionStats: { readOperations: '7' } } }],
      7,
    ],
    [
      'drops a skip count of the wrong shape',
      [{ skippedResults: -4 }, { skippedResults: 1.5 }, { skippedResults: null }],
      undefined,
    ],
  ])('count: %s', async (_label, response, count) => {
    await firestoreXhrInterceptor(panelFilterReq(), xhrRes({ responseText: JSON.stringify(response) }))

    expect(posted).toStrictEqual([meterMessage('fx_leave_probe', count)])
  })

  it('a response whose text could not be read (an empty string) is also the minimum of 1 for one query, since a response came and it was billed', async () => {
    await firestoreXhrInterceptor(panelFilterReq(), xhrRes({ responseText: '', responseType: 'json' }))

    expect(posted).toStrictEqual([meterMessage('fx_leave_probe')])
  })

  it.each([
    [
      'subcollection: parent document path + from',
      `/v1/projects/${PROJECT}/databases/(default)/documents/users/u%201:runQuery`,
      { collectionId: 'orders' },
      'users/u 1/orders',
    ],
    [
      'a collection group goes to the database level',
      PANEL_FILTER.path,
      { collectionId: 'orders', allDescendants: true },
      '',
    ],
  ])('collection: %s', async (_label, path, from, collection) => {
    const body = JSON.stringify({
      structuredQuery: { select: { fields: [{ fieldPath: 'n' }] }, from: [from], offset: 300, limit: 1 },
    })

    await firestoreXhrInterceptor(panelFilterReq({ path, body }), xhrRes({ responseText: '[{"skippedResults":4}]' }))

    expect(posted).toStrictEqual([meterMessage(collection, 4)])
  })

  it.each([400, 403, 500, 0])('does not count when the status is %s', async (status) => {
    await firestoreXhrInterceptor(panelFilterReq(), xhrRes({ status, responseText: PANEL_FILTER.responseText }))

    expect(posted).toHaveLength(0)
  })
})

describe('firestoreFetchInterceptor: a runQuery that came as fetch', () => {
  it('is not looked at and its body is not read (a branch never observed in the real console)', async () => {
    const text = vi.fn(async () => RESPONSE_TEXT)
    const getReader = vi.fn()
    const res = { status: 200, ok: true, text, body: { getReader } } as unknown as Response
    const fetchReq: FetchReq = { ...req(), body: REQUEST_BODY }

    await firestoreFetchInterceptor(fetchReq, res)

    expect(posted).toHaveLength(0)
    expect(text).not.toHaveBeenCalled()
    expect(getReader).not.toHaveBeenCalled()
  })
})
