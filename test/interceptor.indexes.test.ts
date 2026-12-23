/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { authFetchInterceptor, authXhrInterceptor } from '../entrypoints/interceptor/auth.interceptor'
import { firestoreFetchInterceptor, firestoreXhrInterceptor } from '../entrypoints/interceptor/firestore.interceptor'
import {
  firestoreIndexesTargetOf,
  indexesFetchInterceptor,
  indexesXhrInterceptor,
} from '../entrypoints/interceptor/indexes.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'
import { readFirestoreFieldList, readFirestoreIndexList } from '../utils/firestoreIndexes'

// **This is a regression test.** What the advanced export of Firestore > Indexes (2026-09-30) added to the interceptor:
// the bridge that **filters** the responses of
// `GET https://firestore.clients6.google.com/v1/projects/{p}/databases/{db}/collectionGroups/-/indexes` and
// `…/collectionGroups/-/fields?filter=indexConfig.usesAncestorConfig:false`, which the console receives to draw the
// indexes page, and passes them on to the content script. This is the spec of a new behavior, so it asserts it as the
// correct behavior.
//
// Widening this bridge was approved explicitly (2026-09-30), and the conditions are guarded here.
// - Matching: the host, **GET** and a path that is **exactly** one of the two (with `-` as the collection group
//   segment); the field list when its `filter` is exactly the console's, and the index list when there is no `filter`.
//   Documents, Listen, editor runs and the database list on the same host, the googleapis host, the CLI's filter and
//   OPTIONS (measured: the CORS preflight in a Korean console) send nothing.
// - Message shape: **exactly six** keys (`firestoreIndexes{Project,Database,Kind,Items,More,Append}`). The URL, the
//   query string (the `key=` API key), headers, the status code and unknown fields (`usesAncestorConfig`,
//   `ancestorField`, planted fields) are not sent.
// - For a failed request, a response that could not be read and a response that does not have the shape of the list,
//   **nothing** is sent, and the message of a parse error (it quotes the input) is not logged either.
//
// And the wiring: the fetch wrapper in index.ts gives **the same clone** to the Firestore and Authentication
// interceptors and to this one. If the premise that only one of them reads it breaks, one of them dies silently with
// `body used already`. The last describe feeds the messages that were sent, as they are, to the receiving side
// (capture.ts).
//
// The responses are the real ones in test/fixtures/firestore-indexes/ (2026-09-30, the same shape received through
// googleapis; see the header comment of firestoreIndexes.test.ts). **What is not proven here**: that the console keeps
// calling with this host, path and filter, and the shape of the fetch branch (never seen in the real console).

const HOST = 'firestore.clients6.google.com'
const PROJECT = 'firexport-test'
const INDEXES_PATH = `/v1/projects/${PROJECT}/databases/(default)/collectionGroups/-/indexes`
const FIELDS_PATH = `/v1/projects/${PROJECT}/databases/(default)/collectionGroups/-/fields`

// The shape of the query string of the measured URL. The key value is a planted fake: `AIza` must not appear anywhere
// in a message.
const KEY = 'AIzaSyPlanted-not-a-real-key_000'
const INDEXES_SEARCH = `?alt=json&key=${KEY}`
const FIELDS_SEARCH = `?filter=indexConfig.usesAncestorConfig:false&alt=json&key=${KEY}`
const SECRET_HEADERS = {
  Authorization: 'SAPISIDHASH 1727136000_planted-secret-hash',
  'X-Goog-AuthUser': 'planted-authuser-7',
}

function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/firestore-indexes/${name}`), 'utf8')
}

const INDEXES_RESPONSE = fixture('default.indexes.response.json')
const FIELDS_RESPONSE = fixture('default.fields-console.response.json')

// A response with planted fields that must be filtered out. Every value starts with `PLANTED_`, so if that text is not
// in the serialized message, all of them were left out.
const PLANTED_INDEXES = JSON.stringify({
  indexes: [
    {
      name: `projects/${PROJECT}/databases/(default)/collectionGroups/users/indexes/CICAgOjXh4EK`,
      queryScope: 'COLLECTION',
      fields: [{ fieldPath: 'status', order: 'ASCENDING', plantedFieldKey: 'PLANTED_FIELD' }],
      state: 'READY',
      density: 'SPARSE_ALL',
      plantedIndexKey: 'PLANTED_INDEX',
    },
  ],
  plantedTopKey: 'PLANTED_TOP',
})

const PLANTED_INDEX = {
  name: `projects/${PROJECT}/databases/(default)/collectionGroups/users/indexes/CICAgOjXh4EK`,
  queryScope: 'COLLECTION',
  fields: [{ fieldPath: 'status', order: 'ASCENDING' }],
  state: 'READY',
  density: 'SPARSE_ALL',
}

const FORBIDDEN = [
  'PLANTED_',
  'plantedFieldKey',
  'plantedIndexKey',
  'plantedTopKey',
  'usesAncestorConfig',
  'ancestorField',
  'key=',
  'AIza',
  'alt=json',
  'filter',
  'SAPISIDHASH',
  'clients6',
  ...Object.values(SECRET_HEADERS),
]

// The body of a failed response. Hand-made in the usual error shape of Google APIs.
const ERROR_TEXT = '{"error":{"code":403,"message":"PLANTED_ERROR_MESSAGE","status":"PERMISSION_DENIED"}}'
// A response that cannot be read. The parse error message quotes this text, so it must not appear in the log either.
const MALFORMED_TEXT = '{"indexes":[{"name":"PLANTED_MALFORMED_NAME"'

// The two others that go through the same fetch wrapper, to check that the clone is shared.
const PIPELINE_PATH = `/v1/projects/${PROJECT}/databases/enerprise-mode/documents:executePipeline`
const AUTH_HOST = 'identitytoolkit.clients6.google.com'
const AUTH_PATH = `/v1/projects/${PROJECT}/accounts:query`
const AUTH_RESPONSE = JSON.stringify({ userInfo: [{ localId: 'uid-a', email: 'a@fx-seed.invalid' }] })

function req(over: Partial<CommonReq> = {}): CommonReq {
  return {
    host: HOST,
    path: INDEXES_PATH,
    search: INDEXES_SEARCH,
    method: 'GET',
    headers: { ...SECRET_HEADERS },
    ...over,
  }
}

function fieldsReq(over: Partial<CommonReq> = {}): CommonReq {
  return req({ path: FIELDS_PATH, search: FIELDS_SEARCH, ...over })
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { ...req(), body: null, ...over }
}

function xhrRes(text: string, over: Partial<XhrRes> = {}): XhrRes {
  return { response: text, responseText: text, responseType: 'text', status: 200, statusText: 'OK', ...over }
}

function fetchReq(over: Partial<FetchReq> = {}): FetchReq {
  return { ...req(), body: null, ...over }
}

// A stub with only what the interceptors look at in a Response. text and getReader are spies, so that "it was not read"
// can be asserted.
function fetchRes(status: number, text: string) {
  const textSpy = vi.fn(async () => text)
  const getReader = vi.fn()
  const res = { status, ok: status >= 200 && status < 300, text: textSpy, body: { getReader } } as unknown as Response

  return { res, textSpy, getReader }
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

function indexesMessage(
  items: unknown,
  over: { kind?: 'indexes' | 'fields'; database?: string; more?: boolean; append?: boolean } = {},
) {
  return {
    firestoreIndexesProject: PROJECT,
    firestoreIndexesDatabase: over.database ?? '(default)',
    firestoreIndexesKind: over.kind ?? 'indexes',
    firestoreIndexesItems: items,
    firestoreIndexesMore: over.more ?? false,
    firestoreIndexesAppend: over.append ?? false,
  }
}

function expectNothingForbidden() {
  const serialized = JSON.stringify(posted)

  for (const forbidden of FORBIDDEN) {
    expect(serialized, forbidden).not.toContain(forbidden)
  }
}

// A negative assertion ("is not sent") cannot use waitFor, so this waits for one macrotask.
async function flushAsync() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('firestoreIndexesTargetOf', () => {
  it("the two measured requests (GET, clients6, collectionGroups/-/indexes and fields + the console's filter) give their target", () => {
    expect(firestoreIndexesTargetOf(req())).toEqual({
      project: PROJECT,
      database: '(default)',
      kind: 'indexes',
      append: false,
    })
    expect(firestoreIndexesTargetOf(fieldsReq())).toEqual({
      project: PROJECT,
      database: '(default)',
      kind: 'fields',
      append: false,
    })
  })

  it.each([['GET'], ['get'], ['Get']])('matches method %s too: case-insensitive', (method) => {
    expect(firestoreIndexesTargetOf(req({ method }))?.kind).toBe('indexes')
  })

  it.each([
    ['(default)', '(default)'],
    ['%28default%29', '(default)'],
    ['enerprise-mode', 'enerprise-mode'],
    ['enter-mongo', 'enter-mongo'],
  ])('gives the database %s decoded (%s)', (raw, database) => {
    const path = `/v1/projects/${PROJECT}/databases/${raw}/collectionGroups/-/indexes`

    expect(firestoreIndexesTargetOf(req({ path }))?.database).toBe(database)
    expect(firestoreIndexesTargetOf(fieldsReq({ path: path.replace(/indexes$/, 'fields') }))?.database).toBe(database)
  })

  it('gives the project decoded too', () => {
    expect(
      firestoreIndexesTargetOf(
        req({ path: '/v1/projects/my%2Dproject/databases/(default)/collectionGroups/-/indexes' }),
      )?.project,
    ).toBe('my-project')
  })

  it.each([
    ['filter=indexConfig.usesAncestorConfig%3Afalse', true],
    ['filter=indexConfig.usesAncestorConfig:false&alt=json', true],
    ['alt=json&filter=indexConfig.usesAncestorConfig:false', true],
  ])('looks at the filter of the field list decoded: ?%s', (query, ok) => {
    expect(firestoreIndexesTargetOf(fieldsReq({ search: `?${query}` })) !== null).toBe(ok)
  })

  it('a pageToken means a next page (append), and an empty pageToken does not', () => {
    expect(firestoreIndexesTargetOf(req({ search: `${INDEXES_SEARCH}&pageToken=abc` }))?.append).toBe(true)
    expect(firestoreIndexesTargetOf(fieldsReq({ search: `${FIELDS_SEARCH}&pageToken=abc` }))?.append).toBe(true)
    expect(firestoreIndexesTargetOf(req({ search: `${INDEXES_SEARCH}&pageToken=` }))?.append).toBe(false)
  })

  it('the key in the query and the headers are not used for matching', () => {
    expect(firestoreIndexesTargetOf(req({ search: '', headers: {} }))?.kind).toBe('indexes')
  })

  it.each<[string, Partial<CommonReq>]>([
    ['POST', { method: 'POST' }],
    ['OPTIONS (CORS preflight, measured)', { method: 'OPTIONS' }],
    ['DELETE', { method: 'DELETE' }],
    ['googleapis host (the CLI and the seed harness)', { host: 'firestore.googleapis.com' }],
    ['console.firebase.google.com', { host: 'console.firebase.google.com' }],
    ['identitytoolkit', { host: AUTH_HOST }],
    [
      'the indexes of a single collection group',
      { path: `/v1/projects/${PROJECT}/databases/(default)/collectionGroups/users/indexes` },
    ],
    ['a single index', { path: `/v1/projects/${PROJECT}/databases/(default)/collectionGroups/-/indexes/CICAgOjXh4EK` }],
    ['a path with a trailing /', { path: `${INDEXES_PATH}/` }],
    ['v1beta1', { path: INDEXES_PATH.replace('/v1/', '/v1beta1/') }],
    ['v1beta2', { path: INDEXES_PATH.replace('/v1/', '/v1beta2/') }],
    ['an extra segment in front', { path: `/x${INDEXES_PATH}` }],
    [
      'a path with an empty database segment',
      { path: `/v1/projects/${PROJECT}/databases//collectionGroups/-/indexes` },
    ],
    ['document list', { path: `/v1/projects/${PROJECT}/databases/(default)/documents/fx_basic` }],
    ['Listen', { path: '/google.firestore.v1.Firestore/Listen/channel' }],
    ['editor run', { path: PIPELINE_PATH }],
    ['database list ($rpc)', { path: '/$rpc/google.firestore.admin.v1.FirestoreAdmin/ListDatabases' }],
    [
      'the index list has a filter (a filtered list)',
      { search: `?filter=queryScope%3DCOLLECTION${INDEXES_SEARCH.replace('?', '&')}` },
    ],
  ])('indexes: %s is null', (_label, over) => {
    expect(firestoreIndexesTargetOf(req(over))).toBeNull()
  })

  it.each<[string, string]>([
    ['no filter', `?alt=json&key=${KEY}`],
    [
      "the CLI's filter",
      `?filter=${encodeURIComponent('indexConfig.usesAncestorConfig=false OR ttlConfig:*')}&alt=json`,
    ],
    ['a filter with true', '?filter=indexConfig.usesAncestorConfig:true'],
    ['two filters', '?filter=indexConfig.usesAncestorConfig:false&filter=ttlConfig:*'],
    ['a filter with text after it', '?filter=indexConfig.usesAncestorConfig:false%20OR%20ttlConfig:*'],
  ])('fields: %s is null', (_label, search) => {
    expect(firestoreIndexesTargetOf(fieldsReq({ search }))).toBeNull()
  })

  it.each([['%E0%A4%A'], ['%'], ['%ZZ']])(
    'a segment with broken percent-encoding (%s) gives null without throwing',
    (encoded) => {
      const bad = req({ path: `/v1/projects/${PROJECT}/databases/${encoded}/collectionGroups/-/indexes` })

      expect(() => firestoreIndexesTargetOf(bad)).not.toThrow()
      expect(firestoreIndexesTargetOf(bad)).toBeNull()
    },
  )
})

describe('indexesXhrInterceptor', () => {
  it('index list 200: sends only the six keys, with the filtered indexes and targetOrigin *', async () => {
    await indexesXhrInterceptor(xhrReq(), xhrRes(INDEXES_RESPONSE))

    expect(posted).toStrictEqual([indexesMessage(readFirestoreIndexList(JSON.parse(INDEXES_RESPONSE)))])
    expect(Object.keys(posted.at(0)).sort()).toEqual([
      'firestoreIndexesAppend',
      'firestoreIndexesDatabase',
      'firestoreIndexesItems',
      'firestoreIndexesKind',
      'firestoreIndexesMore',
      'firestoreIndexesProject',
    ])
    expect(posted.at(0).firestoreIndexesItems).toHaveLength(12)
    expect(targets).toEqual(['*'])
    expectNothingForbidden()
  })

  it('field list 200: the same keys with kind fields, including __default__ (the receiving side leaves it out when it makes the file) and without ancestorField', async () => {
    await indexesXhrInterceptor(xhrReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), xhrRes(FIELDS_RESPONSE))

    expect(posted).toStrictEqual([
      indexesMessage(readFirestoreFieldList(JSON.parse(FIELDS_RESPONSE)), { kind: 'fields' }),
    ])
    expect(posted.at(0).firestoreIndexesItems.map((field: any) => field.name.split('/').slice(-3).join('/'))).toEqual([
      '__default__/fields/*',
      'fx_basic/fields/note',
      'fx_group/fields/kind',
      'fx_ttl/fields/expireAt',
    ])
    expectNothingForbidden()
  })

  it('does not send unknown fields at any level', async () => {
    await indexesXhrInterceptor(xhrReq(), xhrRes(PLANTED_INDEXES))

    expect(posted).toStrictEqual([indexesMessage([PLANTED_INDEX])])
    expectNothingForbidden()
  })

  it('a database without indexes ({}) sends an empty list, so the receiving side knows "fully received, there are none"', async () => {
    await indexesXhrInterceptor(
      xhrReq({ path: '/v1/projects/firexport-test/databases/enter-mongo/collectionGroups/-/indexes' }),
      xhrRes('{}'),
    )

    expect(posted).toStrictEqual([indexesMessage([], { database: 'enter-mongo' })])
  })

  it('More when there is a nextPageToken, Append when the request has a pageToken, and the token text is not sent', async () => {
    const paged = JSON.stringify({ ...JSON.parse(PLANTED_INDEXES), nextPageToken: 'PLANTED_NEXT_TOKEN' })

    await indexesXhrInterceptor(xhrReq(), xhrRes(paged))
    await indexesXhrInterceptor(xhrReq({ search: `${INDEXES_SEARCH}&pageToken=PLANTED_PAGE_TOKEN` }), xhrRes(paged))

    expect(posted).toStrictEqual([
      indexesMessage([PLANTED_INDEX], { more: true }),
      indexesMessage([PLANTED_INDEX], { more: true, append: true }),
    ])
    expectNothingForbidden()
  })

  it("uses the parsed response when responseType is 'json'", async () => {
    await indexesXhrInterceptor(
      xhrReq(),
      xhrRes('', { responseType: 'json', response: JSON.parse(INDEXES_RESPONSE), responseText: '' }),
    )

    expect(posted.at(0)?.firestoreIndexesItems).toHaveLength(12)
  })

  it.each<[number, boolean]>([
    [199, false],
    [200, true],
    [204, true],
    [299, true],
    [300, false],
    [304, false],
    [403, false],
    [500, false],
    [0, false],
  ])('status %i: sends when it is 2xx and sends nothing otherwise (%s)', async (status, ok) => {
    await indexesXhrInterceptor(xhrReq(), xhrRes(PLANTED_INDEXES, { status }))

    expect(posted).toStrictEqual(ok ? [indexesMessage([PLANTED_INDEX])] : [])
  })

  it('sends neither the response body nor the status of a failed request (403)', async () => {
    await indexesXhrInterceptor(xhrReq(), xhrRes(ERROR_TEXT, { status: 403 }))

    expect(posted).toEqual([])
  })

  it('sends nothing for a response that could not be read, and does not log the parse error (which quotes the input)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(indexesXhrInterceptor(xhrReq(), xhrRes(MALFORMED_TEXT))).resolves.toBeUndefined()

    expect(posted).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  it.each([
    ['error shape (200 but with error)', ERROR_TEXT, { indexes: [] as unknown[] }],
    ['the list is not an array', '{"indexes":{"a":1}}', null],
    ['a JSON array', '[]', null],
    ['JSON null', 'null', null],
    ['an empty string', '', null],
  ])('%s: is not sent when it does not have the shape of the list', async (_label, text, expected) => {
    await indexesXhrInterceptor(xhrReq(), xhrRes(text))

    // INFO: `{"error":…}` is an object without an `indexes` field, so it has the same shape as "there are no indexes".
    // That is no problem as long as it does not come with a 2xx (it does not). Only that case is an empty list.
    expect(posted).toStrictEqual(expected === null ? [] : [indexesMessage(expected.indexes)])
  })

  it("sends nothing when responseType is 'json' but response is null (JSON the browser could not read)", async () => {
    await indexesXhrInterceptor(xhrReq(), xhrRes('', { responseType: 'json', response: null }))

    expect(posted).toEqual([])
  })

  it("sends nothing for the same response from the CLI's filter, googleapis or POST", async () => {
    await indexesXhrInterceptor(
      xhrReq({
        path: FIELDS_PATH,
        search: `?filter=${encodeURIComponent('indexConfig.usesAncestorConfig=false OR ttlConfig:*')}`,
      }),
      xhrRes(FIELDS_RESPONSE),
    )
    await indexesXhrInterceptor(xhrReq({ host: 'firestore.googleapis.com' }), xhrRes(INDEXES_RESPONSE))
    await indexesXhrInterceptor(xhrReq({ method: 'POST' }), xhrRes(INDEXES_RESPONSE))

    expect(posted).toEqual([])
  })
})

describe('indexesFetchInterceptor (a branch never seen in the real console)', () => {
  it('reads a 2xx once with text() and sends the same shape as XHR, without touching the body stream', async () => {
    const { res, textSpy, getReader } = fetchRes(200, PLANTED_INDEXES)

    await indexesFetchInterceptor(fetchReq(), res)

    expect(posted).toStrictEqual([indexesMessage([PLANTED_INDEX])])
    expect(targets).toEqual(['*'])
    expect(textSpy).toHaveBeenCalledTimes(1)
    expect(getReader).not.toHaveBeenCalled()
    expectNothingForbidden()
  })

  it.each([[199], [300], [403], [500], [0]])('status %i: does not read the body and sends nothing', async (status) => {
    const { res, textSpy } = fetchRes(status, ERROR_TEXT)

    await indexesFetchInterceptor(fetchReq(), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<FetchReq>]>([
    ['Firestore editor run', { method: 'POST', path: PIPELINE_PATH }],
    ['Listen', { path: '/google.firestore.v1.Firestore/Listen/channel' }],
    ['user lookup', { method: 'POST', host: AUTH_HOST, path: AUTH_PATH }],
    ["the CLI's filter", { path: FIELDS_PATH, search: '?filter=ttlConfig:*' }],
  ])('%s: does not read the body, since the same clone is shared with the other interceptors', async (_label, over) => {
    const { res, textSpy, getReader } = fetchRes(200, INDEXES_RESPONSE)

    await indexesFetchInterceptor(fetchReq(over), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
    expect(getReader).not.toHaveBeenCalled()
  })

  it('sends nothing and logs nothing for a response that could not be read', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await indexesFetchInterceptor(fetchReq(), fetchRes(200, MALFORMED_TEXT).res)

    expect(posted).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })
})

describe('the other interceptors send no message for the index lists, and this interceptor sends none for their requests', () => {
  it('the Firestore and Authentication interceptors send nothing for the two lists (XHR and fetch) and do not read the body either', async () => {
    for (const request of [req(), fieldsReq()]) {
      await firestoreXhrInterceptor({ ...request, body: null }, xhrRes(INDEXES_RESPONSE))
      await authXhrInterceptor({ ...request, body: null }, xhrRes(INDEXES_RESPONSE))

      const { res, textSpy, getReader } = fetchRes(200, INDEXES_RESPONSE)
      await firestoreFetchInterceptor({ ...request, body: null }, res)
      await authFetchInterceptor({ ...request, body: null }, res)

      expect(textSpy).not.toHaveBeenCalled()
      expect(getReader).not.toHaveBeenCalled()
    }

    expect(posted).toEqual([])
  })

  it('this interceptor sends nothing for a user lookup or an editor run, even if the response has indexes', async () => {
    const lookalike = JSON.stringify({ indexes: JSON.parse(PLANTED_INDEXES).indexes, userInfo: [] })

    await indexesXhrInterceptor(xhrReq({ method: 'POST', host: AUTH_HOST, path: AUTH_PATH }), xhrRes(lookalike))
    await indexesXhrInterceptor(xhrReq({ method: 'POST', path: PIPELINE_PATH }), xhrRes(lookalike))

    expect(posted).toEqual([])
  })
})

// Goes through the real patch (entrypoints/interceptor/index.ts), with the same FakeXhr and fake fetch as
// interceptor.auth.test.ts. What is checked here is the **wiring**: that loadend and the fetch wrapper call this
// interceptor, that headers and the query string do not leak into messages, and that all interceptors survive sharing
// the same clone.
describe('through the real patch: interceptor/index.ts', () => {
  const INDEXES_URL = `https://${HOST}${INDEXES_PATH}${INDEXES_SEARCH}`
  const FIELDS_URL = `https://${HOST}${FIELDS_PATH}${FIELDS_SEARCH}`
  const AUTH_URL = `https://${AUTH_HOST}${AUTH_PATH}${INDEXES_SEARCH}`

  let realFetch: typeof window.fetch
  let RealXMLHttpRequest: typeof XMLHttpRequest

  beforeEach(() => {
    realFetch = window.fetch
    RealXMLHttpRequest = globalThis.XMLHttpRequest
  })

  afterEach(() => {
    window.fetch = realFetch
    globalThis.XMLHttpRequest = RealXMLHttpRequest
  })

  function makeFakeXhr() {
    class FakeXhr {
      response: unknown = null
      responseText = ''
      responseType: XMLHttpRequestResponseType = ''
      status = 0
      statusText = ''
      loadendListeners: Array<() => void> = []

      fireLoadend() {
        for (const listener of this.loadendListeners) {
          listener()
        }
      }
    }

    const proto = FakeXhr.prototype as any
    proto.open = vi.fn()
    proto.setRequestHeader = vi.fn()
    proto.send = vi.fn()
    proto.addEventListener = function (this: FakeXhr, type: string, listener: () => void) {
      if (type === 'loadend') {
        this.loadendListeners.push(listener)
      }
    }

    return { FakeXhr }
  }

  async function loadPatched(fetchImpl: (...args: any[]) => Promise<Response> = async () => new Response('')) {
    window.fetch = vi.fn(fetchImpl) as unknown as typeof window.fetch

    const { FakeXhr } = makeFakeXhr()
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest

    vi.resetModules()
    const script = (await import('../entrypoints/interceptor/index')).default
    script.main()

    return { FakeXhr }
  }

  // In the order the console does it: open → headers → send. The response is filled in right before loadend.
  function runXhr(FakeXhr: new () => any, url: string, method = 'GET') {
    const xhr = new FakeXhr()
    xhr.open(method, url)
    for (const [name, value] of Object.entries(SECRET_HEADERS)) {
      xhr.setRequestHeader(name, value)
    }
    xhr.responseType = 'text'
    xhr.send(null)

    return xhr
  }

  function respond(xhr: any, status: number, text: string) {
    xhr.status = status
    xhr.statusText = status === 200 ? 'OK' : ''
    xhr.response = text
    xhr.responseText = text
    xhr.fireLoadend()
  }

  it('XHR loadend 200: one message for each of the two lists, without headers, API key or filter', async () => {
    const { FakeXhr } = await loadPatched()

    respond(runXhr(FakeXhr, FIELDS_URL), 200, FIELDS_RESPONSE)
    respond(runXhr(FakeXhr, INDEXES_URL), 200, INDEXES_RESPONSE)

    await vi.waitFor(() => expect(posted).toHaveLength(2))
    expect(posted.map((message) => [message.firestoreIndexesKind, message.firestoreIndexesItems.length])).toEqual([
      ['fields', 4],
      ['indexes', 12],
    ])
    expect(targets).toEqual(['*', '*'])
    expectNothingForbidden()
  })

  it.each([
    ['403', 403, ERROR_TEXT],
    ['a dropped request (status 0)', 0, ''],
    ['a response that could not be read', 200, MALFORMED_TEXT],
  ])('XHR %s: sends nothing and leaves none of the input in the log', async (_label, status, text) => {
    const { FakeXhr } = await loadPatched()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    respond(runXhr(FakeXhr, INDEXES_URL), status, text)

    await flushAsync()
    expect(posted).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  it("XHR OPTIONS (preflight) and the CLI's filter send nothing", async () => {
    const { FakeXhr } = await loadPatched()

    respond(runXhr(FakeXhr, INDEXES_URL, 'OPTIONS'), 200, INDEXES_RESPONSE)
    respond(
      runXhr(
        FakeXhr,
        `https://${HOST}${FIELDS_PATH}?filter=${encodeURIComponent('indexConfig.usesAncestorConfig=false OR ttlConfig:*')}`,
      ),
      200,
      FIELDS_RESPONSE,
    )

    await flushAsync()
    expect(posted).toEqual([])
  })

  it('fetch 200 (string URL): the same shape, and the caller reads the original response untouched', async () => {
    const response = new Response(PLANTED_INDEXES, { status: 200 })
    await loadPatched(async () => response)

    const result = await window.fetch(INDEXES_URL, { headers: SECRET_HEADERS })

    expect(result).toBe(response)
    await expect(result.text()).resolves.toBe(PLANTED_INDEXES)
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([indexesMessage([PLANTED_INDEX])])
    expectNothingForbidden()
  })

  it('fetch: a user lookup and an index list in one test: both send their own message even though they share the same clone', async () => {
    await loadPatched(async (resource: RequestInfo | URL) => {
      const url = resource instanceof Request ? resource.url : String(resource)

      return new URL(url).host === AUTH_HOST
        ? new Response(AUTH_RESPONSE, { status: 200 })
        : new Response(PLANTED_INDEXES, { status: 200 })
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const [authResult, indexesResult] = await Promise.all([
      window.fetch(AUTH_URL, { method: 'POST', body: '{}', headers: SECRET_HEADERS }),
      window.fetch(new Request(INDEXES_URL, { headers: SECRET_HEADERS })),
    ])

    await vi.waitFor(() => expect(posted).toHaveLength(2))
    expect(posted.filter((message) => 'firestoreIndexesItems' in message)).toStrictEqual([
      indexesMessage([PLANTED_INDEX]),
    ])
    expect(posted.filter((message) => 'authUsers' in message)).toHaveLength(1)
    // If one side had read the clone first and the other had died with 'body used', there would be a log here.
    expect(log).not.toHaveBeenCalled()
    await expect(authResult.text()).resolves.toBe(AUTH_RESPONSE)
    await expect(indexesResult.text()).resolves.toBe(PLANTED_INDEXES)
  })
})

// The interceptor and the receiving side (app.content/indexes/capture.ts) do not import each other and are connected
// only by the names of the message keys. If the keys change on only one side, the unit tests of both sides stay green
// while the advanced export is blocked with "the lists were not received yet". So the messages the interceptor **really
// sent** are fed to the receiving side as they are.
describe('the key contract with the receiving side: indexes/capture.ts', () => {
  async function loadCapture() {
    vi.resetModules()

    const capture = await import('../entrypoints/app.content/indexes/capture')
    capture.resetCapturedFirestoreIndexes()

    return capture
  }

  it('the two real responses: saving the two sent messages gives exactly the two lists of that database', async () => {
    const { saveFirestoreIndexes, capturedFirestoreIndexes } = await loadCapture()

    await indexesXhrInterceptor(xhrReq(), xhrRes(INDEXES_RESPONSE))
    await indexesXhrInterceptor(xhrReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), xhrRes(FIELDS_RESPONSE))

    // Not yet, when only one was received.
    saveFirestoreIndexes(posted.at(0), {} as any)
    expect(capturedFirestoreIndexes(PROJECT, '(default)')).toBeNull()

    saveFirestoreIndexes(posted.at(1), {} as any)

    const captured = capturedFirestoreIndexes(PROJECT, '(default)')
    expect(captured?.indexes).toStrictEqual(readFirestoreIndexList(JSON.parse(INDEXES_RESPONSE)))
    expect(captured?.fields).toStrictEqual(readFirestoreFieldList(JSON.parse(FIELDS_RESPONSE)))
    expect(capturedFirestoreIndexes(PROJECT, 'enter-mongo')).toBeNull()
    expect(capturedFirestoreIndexes('other-project', '(default)')).toBeNull()
  })

  it('a request that came with an encoded (default) (%28default%29) is taken as the same database', async () => {
    const { saveFirestoreIndexes, capturedFirestoreIndexes } = await loadCapture()

    await indexesXhrInterceptor(
      xhrReq({ path: INDEXES_PATH.replace('(default)', '%28default%29') }),
      xhrRes(INDEXES_RESPONSE),
    )
    await indexesXhrInterceptor(xhrReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), xhrRes(FIELDS_RESPONSE))

    for (const message of posted) {
      saveFirestoreIndexes(message, {} as any)
    }

    expect(capturedFirestoreIndexes(PROJECT, '(default)')?.indexes).toHaveLength(12)
  })

  it('next pages (More, Append) are joined, and it is fully received only once the last page comes', async () => {
    const { saveFirestoreIndexes, capturedFirestoreIndexes } = await loadCapture()
    const all = JSON.parse(INDEXES_RESPONSE).indexes
    const first = JSON.stringify({ indexes: all.slice(0, 10), nextPageToken: 'next' })
    const last = JSON.stringify({ indexes: all.slice(10) })

    await indexesXhrInterceptor(xhrReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), xhrRes(FIELDS_RESPONSE))
    await indexesXhrInterceptor(xhrReq(), xhrRes(first))
    for (const message of posted) {
      saveFirestoreIndexes(message, {} as any)
    }

    expect(capturedFirestoreIndexes(PROJECT, '(default)')).toBeNull()

    posted.length = 0
    await indexesXhrInterceptor(xhrReq({ search: `${INDEXES_SEARCH}&pageToken=next` }), xhrRes(last))
    saveFirestoreIndexes(posted.at(0), {} as any)

    expect(capturedFirestoreIndexes(PROJECT, '(default)')?.indexes).toStrictEqual(
      readFirestoreIndexList({ indexes: all }),
    )
  })

  // **characterization: this is a known limitation** (review of 2026-09-30). The sending side sends nothing for a
  // failed request (a condition of the approved bridge: only 2xx, and the status is not sent). So when the console
  // receives the two lists again and only one of them fails, the receiving side does not know that this one was
  // requested again and keeps the list received earlier as "fully received". If an index was deleted outside the tab in
  // the meantime, and that list is the one not on screen, the deleted index goes into the file. Fixing this would mean
  // reporting failures too, and that widens the bridge, which needs a decision of its own. If that changes, change this
  // expected value with it.
  it('when only one of the lists fails (503) on a refetch, the list received earlier stays fully received: the bridge does not report failures', async () => {
    const { saveFirestoreIndexes, capturedFirestoreIndexes } = await loadCapture()
    const all = JSON.parse(INDEXES_RESPONSE).indexes

    // Opening the page: both lists are 200.
    await indexesXhrInterceptor(xhrReq(), xhrRes(INDEXES_RESPONSE))
    await indexesXhrInterceptor(xhrReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), xhrRes(FIELDS_RESPONSE))

    for (const message of posted) {
      saveFirestoreIndexes(message, {} as any)
    }

    // Manual/automatic was switched. In the meantime one index was deleted outside; the field list is 200 and the index
    // list is 503.
    posted.length = 0
    await indexesXhrInterceptor(xhrReq(), xhrRes(ERROR_TEXT, { status: 503 }))
    await indexesXhrInterceptor(xhrReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), xhrRes('{}'))

    expect(posted).toHaveLength(1)
    expect(posted[0].firestoreIndexesKind).toBe('fields')

    for (const message of posted) {
      saveFirestoreIndexes(message, {} as any)
    }

    const captured = capturedFirestoreIndexes(PROJECT, '(default)')

    // The one that was received again was replaced, and the one that failed is still the old list, "fully received".
    expect(captured?.fields).toEqual([])
    expect(captured?.indexes).toStrictEqual(readFirestoreIndexList({ indexes: all }))
  })

  it('a message sent by the fetch branch is received under the same keys too', async () => {
    const { saveFirestoreIndexes, capturedFirestoreIndexes } = await loadCapture()

    await indexesFetchInterceptor(fetchReq(), fetchRes(200, PLANTED_INDEXES).res)
    await indexesFetchInterceptor(fetchReq({ path: FIELDS_PATH, search: FIELDS_SEARCH }), fetchRes(200, '{}').res)

    for (const message of posted) {
      saveFirestoreIndexes(message, {} as any)
    }

    expect(capturedFirestoreIndexes(PROJECT, '(default)')).toStrictEqual({ indexes: [PLANTED_INDEX], fields: [] })
  })
})
