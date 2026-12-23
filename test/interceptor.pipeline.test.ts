/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  firestoreFetchInterceptor,
  firestoreXhrInterceptor,
  isExecutePipelineReq,
} from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// The side that intercepts runs of the Enterprise query editor (`documents:executePipeline`). **This is a regression
// test**: it asserts the "correct behavior" and is not a characterization that pins the current one.
//
// Measured 2026-09-24 (the Native mode database `enerprise-mode` and the MongoDB-compatible `enter-mongo` of
// `firexport-test`, Chrome 153, Korean console): the editor's Run button calls
// `POST /v1/projects/{p}/databases/{db}/documents:executePipeline?alt=json&key=…` once by **XHR**
// (`responseType: 'text'`), and the request headers carry `Authorization`. Both modes send the same request. The
// response is a JSON array of partial responses, and when a run fails (400) the console empties the table (`0~0/0`).
//
// Four things are protected here.
// - The check: the host, POST, and a path that is **exactly** that verb. If it gets loose, the body of another request
//   such as `:runQuery` is taken as the editor's result and the export is silently wrong.
// - The message shape: **exactly four** keys (database, status, raw request, raw response). Headers and the query
//   string are not included: `Authorization` and the API key (`AIza…`) are there, and this message goes out to `'*'`.
// - Failed runs are reported too: for anything but 2xx (including 0 for a dropped connection), only the status, without
//   the raw response. The receiver uses it to discard the previous result.
// - The existing branches (the Listen stream, the document ID list) do not change because of this branch: the new
//   branch comes **before** the 2xx check.
//
// The fixtures are bodies captured from seed data on the same day (test/fixtures/execute-pipeline/). The interceptor
// passes the raw text on without interpreting it, so it must be equal byte for byte; that is why it is read as a string
// without parsing.

const HOST = 'firestore.clients6.google.com'
const PROJECT = 'firexport-test'
const NATIVE_DB = 'enerprise-mode'
const MONGO_DB = 'enter-mongo'

// The shape of the query string of the measured URL. The key value is a planted fake: `AIza` must not appear anywhere
// in a message.
const SEARCH = '?alt=json&key=AIzaSyPlanted-not-a-real-key_000'
// Planted header values. In the measurement the request headers had `Authorization`.
const SECRET_HEADERS = {
  Authorization: 'SAPISIDHASH 1727136000_planted-secret-hash',
  'X-Goog-AuthUser': 'planted-authuser-7',
}
const SECRET_VALUES = ['AIza', ...Object.values(SECRET_HEADERS)]

const PIPELINE_KEYS = [
  'firestorePipelineDatabase',
  'firestorePipelineRequest',
  'firestorePipelineStatus',
  'firestorePipelineText',
]

function pipelinePath(database: string): string {
  return `/v1/projects/${PROJECT}/databases/${database}/documents:executePipeline`
}

function databaseName(database: string): string {
  return `projects/${PROJECT}/databases/${database}`
}

const NATIVE_PATH = pipelinePath(NATIVE_DB)
const MONGO_PATH = pipelinePath(MONGO_DB)

// In the happy-dom environment import.meta.url is not a file path. Read relative to process.cwd().
function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/execute-pipeline/${name}`), 'utf8')
}

const NATIVE_REQUEST = fixture('native-fx-types.request.json')
const NATIVE_RESPONSE = fixture('native-fx-types.response.json')
const MONGO_REQUEST = fixture('mongo-fx-bson.request.json')
const MONGO_RESPONSE = fixture('mongo-fx-bson.response.json')
const PAGING_REQUEST = fixture('native-fx-paging-two-chunks.request.json')
const PAGING_RESPONSE = fixture('native-fx-paging-two-chunks.response.json')

// The response body of a failed run. The message (`Unsupported regex syntax.`) is measured; the shape around it is
// handmade after the usual error shape of Google APIs, because no failed response body was captured. This body must not
// reach the receiver.
const ERROR_TEXT = '{"error":{"code":400,"message":"Unsupported regex syntax.","status":"INVALID_ARGUMENT"}}'

function req(over: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: NATIVE_PATH, search: SEARCH, method: 'POST', headers: { ...SECRET_HEADERS }, ...over }
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { ...req(), body: NATIVE_REQUEST, ...over }
}

function xhrRes(over: Partial<XhrRes> = {}): XhrRes {
  return {
    response: NATIVE_RESPONSE,
    responseText: NATIVE_RESPONSE,
    responseType: 'text',
    status: 200,
    statusText: 'OK',
    ...over,
  }
}

function fetchReq(over: Partial<FetchReq> = {}): FetchReq {
  return { ...req(), body: NATIVE_REQUEST, ...over }
}

// A stub with only what the interceptor looks at in a Response (the same approach as interceptor.stream.test.ts). text
// and getReader are spies so that "it was not read" can be asserted.
function fetchRes(status: number, text: string) {
  const textSpy = vi.fn(async () => text)
  const getReader = vi.fn()
  const res = {
    status,
    ok: status >= 200 && status < 300,
    text: textSpy,
    body: { getReader },
  } as unknown as Response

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

/**
 * The full shape of one message. It is compared with toStrictEqual, so an extra key whose value is undefined is caught
 * too.
 */
function pipelineMessage(database: string, status: number, request: string | null, text: string | null) {
  return {
    firestorePipelineDatabase: databaseName(database),
    firestorePipelineStatus: status,
    firestorePipelineRequest: request,
    firestorePipelineText: text,
  }
}

function expectNoSecrets() {
  const serialized = JSON.stringify(posted)

  for (const secret of SECRET_VALUES) {
    expect(serialized).not.toContain(secret)
  }
  expect(serialized).not.toContain('key=')
}

describe('isExecutePipelineReq', () => {
  it.each([
    ['Native mode', NATIVE_DB],
    ['MongoDB-compatible mode', MONGO_DB],
  ])('is true for an editor run of the measured %s database (%s)', (_label, database) => {
    expect(isExecutePipelineReq(req({ path: pipelinePath(database) }))).toBe(true)
  })

  it.each([
    ['(default) as is', '(default)'],
    ['percent-encoded (default)', '%28default%29'],
  ])('is true for %s too', (_label, database) => {
    expect(isExecutePipelineReq(req({ path: pipelinePath(database) }))).toBe(true)
  })

  it('ignores the case of the method: the known bug of isFirestoreReq was not carried over', () => {
    expect(isExecutePipelineReq(req({ method: 'post' }))).toBe(true)
  })

  it('the query string and the headers are not used for the match', () => {
    expect(isExecutePipelineReq(req({ search: '', headers: {} }))).toBe(true)
  })

  it.each([
    ['GET', { method: 'GET' }],
    ['PUT', { method: 'PUT' }],
    ['another host (firestore.googleapis.com)', { host: 'firestore.googleapis.com' }],
    ['console.firebase.google.com', { host: 'console.firebase.google.com' }],
    ['another verb (:runQuery)', { path: `/v1/projects/${PROJECT}/databases/${NATIVE_DB}/documents:runQuery` }],
    ['a verb with a suffix (:executePipelineX)', { path: `${NATIVE_PATH}X` }],
    ['a path with a trailing /', { path: `${NATIVE_PATH}/` }],
    [
      'a path with more segments after documents',
      { path: `/v1/projects/${PROJECT}/databases/${NATIVE_DB}/documents/fx_basic:executePipeline` },
    ],
    [
      'a path with more segments before projects',
      { path: `/v1/x/projects/${PROJECT}/databases/${NATIVE_DB}/documents:executePipeline` },
    ],
    [
      'a version other than v1',
      { path: `/v1beta1/projects/${PROJECT}/databases/${NATIVE_DB}/documents:executePipeline` },
    ],
    ['a path with an empty database segment', { path: `/v1/projects/${PROJECT}/databases//documents:executePipeline` }],
    ['a path with broken percent encoding', { path: pipelinePath('%E0%A4%A') }],
    ['the Listen channel', { path: '/google.firestore.v1.Firestore/Listen/channel', method: 'GET', search: '' }],
    [
      'the document ID list (GET, mask.fieldPaths=_none_)',
      {
        path: `/v1/projects/${PROJECT}/databases/(default)/documents/users`,
        method: 'GET',
        search: '?mask.fieldPaths=_none_&pageSize=300&showMissing=true',
      },
    ],
  ])('filters out %s', (_label, over) => {
    expect(isExecutePipelineReq(req(over))).toBe(false)
  })
})

describe('firestoreXhrInterceptor: editor runs', () => {
  it('Native run: carries only four keys and passes the raw request and response byte for byte, with targetOrigin *', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted).toHaveLength(1)
    expect(posted.at(0)).toStrictEqual(pipelineMessage(NATIVE_DB, 200, NATIVE_REQUEST, NATIVE_RESPONSE))
    expect(Object.keys(posted.at(0)).sort()).toEqual(PIPELINE_KEYS)
    expect(targets).toEqual(['*'])
  })

  it('a Mongo run has the same shape: the raw request with the iql stage goes through as is (the receiver tells Mongo by it)', async () => {
    await firestoreXhrInterceptor(
      xhrReq({ path: MONGO_PATH, body: MONGO_REQUEST }),
      xhrRes({ response: MONGO_RESPONSE, responseText: MONGO_RESPONSE }),
    )

    expect(posted).toStrictEqual([pipelineMessage(MONGO_DB, 200, MONGO_REQUEST, MONGO_RESPONSE)])
    expect(posted.at(0)?.firestorePipelineRequest).toContain('"name":"iql"')
  })

  it('passes a response split into two parts (112 + 8) as is, without interpreting it', async () => {
    await firestoreXhrInterceptor(
      xhrReq({ body: PAGING_REQUEST }),
      xhrRes({ response: PAGING_RESPONSE, responseText: PAGING_RESPONSE }),
    )

    expect(posted).toHaveLength(1)
    expect(posted.at(0)?.firestorePipelineText).toBe(PAGING_RESPONSE)
  })

  it('sends a percent-encoded (default) decoded, in the same form as the name the receiver builds from the URL', async () => {
    await firestoreXhrInterceptor(xhrReq({ path: pipelinePath('%28default%29') }), xhrRes())

    expect(posted.at(0)?.firestorePipelineDatabase).toBe(databaseName('(default)'))
  })

  it("also sends when the method is lowercase 'post'", async () => {
    await firestoreXhrInterceptor(xhrReq({ method: 'post' }), xhrRes())

    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, NATIVE_REQUEST, NATIVE_RESPONSE)])
  })

  it.each<[string, () => XhrReq['body']]>([
    ['Blob', () => new Blob([NATIVE_REQUEST], { type: 'application/json' })],
    ['FormData', () => new FormData()],
    ['URLSearchParams', () => new URLSearchParams('a=1')],
    ['ArrayBuffer', () => new TextEncoder().encode(NATIVE_REQUEST).buffer],
    ['Document', () => document],
    ['null', () => null],
    ['undefined', () => undefined],
  ])(
    'when the request body is %s, the raw request is null: it is sent only when it is a string',
    async (_label, makeBody) => {
      await firestoreXhrInterceptor(xhrReq({ body: makeBody() }), xhrRes())

      expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, null, NATIVE_RESPONSE)])
    },
  )

  it.each<[number, boolean]>([
    [199, false],
    [200, true],
    [204, true],
    [299, true],
    [300, false],
    [400, false],
    [403, false],
    [500, false],
    [0, false],
  ])('status %i: sends the raw response for 2xx, otherwise only the status (%s)', async (status, ok) => {
    const responseText = ok ? NATIVE_RESPONSE : ERROR_TEXT

    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status, response: responseText, responseText }))

    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, status, NATIVE_REQUEST, ok ? NATIVE_RESPONSE : null)])
  })

  it('the response body of a failed run (400) is not sent anywhere', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 400, response: ERROR_TEXT, responseText: ERROR_TEXT }))

    expect(JSON.stringify(posted)).not.toContain('Unsupported regex syntax')
  })

  it.each([
    [200, NATIVE_RESPONSE],
    [400, ERROR_TEXT],
    [0, ''],
  ])(
    'at status %i too, the API key and the request header values are not in the message',
    async (status, responseText) => {
      await firestoreXhrInterceptor(xhrReq(), xhrRes({ status, response: responseText, responseText }))

      expect(posted).toHaveLength(1)
      expectNoSecrets()
    },
  )

  it('an editor run makes no Listen stream or document ID list message, even when the query contains the marker of the list', async () => {
    await firestoreXhrInterceptor(xhrReq({ search: `${SEARCH}&mask.fieldPaths=_none_&pageToken=t` }), xhrRes())
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 400, responseText: ERROR_TEXT }))

    expect(posted).toHaveLength(2)
    for (const message of posted) {
      expect(Object.keys(message).sort()).toEqual(PIPELINE_KEYS)
      expect(Object.keys(message).some((key) => key.startsWith('firestoreStream'))).toBe(false)
      expect(Object.keys(message).some((key) => key.startsWith('firestoreList'))).toBe(false)
    }
  })
})

describe('firestoreFetchInterceptor: editor runs (a branch never seen in the real console)', () => {
  it('for 2xx, reads the raw response with text() and sends it in the same shape as XHR, without touching the body stream', async () => {
    const { res, textSpy, getReader } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, NATIVE_REQUEST, NATIVE_RESPONSE)])
    expect(targets).toEqual(['*'])
    expect(textSpy).toHaveBeenCalledTimes(1)
    expect(getReader).not.toHaveBeenCalled()
  })

  it('a Mongo run has the same shape', async () => {
    const { res } = fetchRes(200, MONGO_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ path: MONGO_PATH, body: MONGO_REQUEST }), res)

    expect(posted).toStrictEqual([pipelineMessage(MONGO_DB, 200, MONGO_REQUEST, MONGO_RESPONSE)])
  })

  it.each([[199], [300], [400], [500], [0]])(
    'status %i: sends only the status without reading the body',
    async (status) => {
      const { res, textSpy, getReader } = fetchRes(status, ERROR_TEXT)

      await firestoreFetchInterceptor(fetchReq(), res)

      expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, status, NATIVE_REQUEST, null)])
      expect(textSpy).not.toHaveBeenCalled()
      expect(getReader).not.toHaveBeenCalled()
    },
  )

  it.each([[200], [299]])('the boundary status %i is 2xx', async (status) => {
    const { res } = fetchRes(status, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted.at(0)?.firestorePipelineText).toBe(NATIVE_RESPONSE)
  })

  it.each<[string, () => FetchReq['body']]>([
    ['Blob', () => new Blob([NATIVE_REQUEST])],
    ['FormData', () => new FormData()],
    ['URLSearchParams', () => new URLSearchParams('a=1')],
    ['ReadableStream (a body that came as a Request)', () => new ReadableStream()],
    ['null', () => null],
    ['undefined', () => undefined],
  ])('when the request body is %s, the raw request is null', async (_label, makeBody) => {
    const { res } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ body: makeBody() }), res)

    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, null, NATIVE_RESPONSE)])
  })

  it.each([
    [200, NATIVE_RESPONSE],
    [400, ERROR_TEXT],
  ])('at status %i too, the API key and the request header values are not in the message', async (status, text) => {
    const { res } = fetchRes(status, text)

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted).toHaveLength(1)
    expectNoSecrets()
  })
})

describe('the existing branches are unchanged: the new branch comes before the 2xx check', () => {
  const LISTEN = { path: '/google.firestore.v1.Firestore/Listen/channel', method: 'GET', search: '?VER=8', body: null }
  const LIST = {
    path: '/v1/projects/demo/databases/(default)/documents/users',
    method: 'GET',
    search: '?mask.fieldPaths=_none_&pageSize=300&showMissing=true',
    body: null,
  }

  it('a Listen XHR (200) still sends the stream chunks and the end signal', async () => {
    await firestoreXhrInterceptor(
      xhrReq(LISTEN),
      xhrRes({ responseType: '', responseText: 'chunk', response: 'chunk' }),
    )

    expect(posted).toEqual([
      { firestoreStreamId: expect.any(String), firestoreChunkedText: 'chunk', firestoreStreamDatabase: null },
      { firestoreStreamId: expect.any(String), firestoreStreamEnd: true },
    ])
  })

  it.each([[0], [400], [500]])('a Listen XHR with status %i still sends nothing', async (status) => {
    await firestoreXhrInterceptor(xhrReq(LISTEN), xhrRes({ status, responseText: 'chunk' }))

    expect(posted).toEqual([])
  })

  it('a document ID list request that is not 2xx still sends nothing', async () => {
    await firestoreXhrInterceptor(xhrReq(LIST), xhrRes({ status: 403, responseText: '{}' }))

    expect(posted).toEqual([])
  })

  it('the document ID list (200) still sends the list message', async () => {
    await firestoreXhrInterceptor(xhrReq(LIST), xhrRes({ responseText: '{}' }))

    expect(posted).toEqual([
      {
        firestoreListCollection: 'projects/demo/databases/(default)/documents/users',
        firestoreListText: '{}',
        firestoreListAppend: false,
      },
    ])
  })

  it.each([
    [
      'another verb (:runQuery) 400',
      { path: `/v1/projects/${PROJECT}/databases/${NATIVE_DB}/documents:runQuery` },
      400,
    ],
    ['executePipeline of another host 400', { host: 'firestore.googleapis.com' }, 400],
    ['GET executePipeline 400', { method: 'GET' }, 400],
    // INFO: Until 2026-10-20 this row was `:runQuery` 200. Since that day `:runQuery` has its own branch as the query
    // builder's result (interceptor.runQuery.test.ts), so it no longer sends nothing; another verb, one we take nothing
    // from, protects the same thing. Until 2026-12-11 that verb was `:runAggregationQuery`, but since that day it goes
    // into "Console usage" as the query builder's COUNT (interceptor.readMeter.test.ts), so it was replaced with
    // `:beginTransaction`, which the console does not use.
    [
      'another verb (:beginTransaction) 200',
      { path: `/v1/projects/${PROJECT}/databases/${NATIVE_DB}/documents:beginTransaction` },
      200,
    ],
  ])(
    '%s, which is not an editor run, sends nothing: the new branch does not let it skip the 2xx check',
    async (_label, over, status) => {
      await firestoreXhrInterceptor(xhrReq(over), xhrRes({ status, responseText: ERROR_TEXT }))

      expect(posted).toEqual([])
    },
  )

  it('a Listen fetch is still read as a stream: text() is not called', async () => {
    const encoded = new TextEncoder().encode('chunk')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded)
        controller.close()
      },
    })
    const text = vi.fn(async () => 'chunk')
    const res = { status: 200, ok: true, body, text } as unknown as Response

    await firestoreFetchInterceptor(fetchReq(LISTEN), res)

    expect(text).not.toHaveBeenCalled()
    expect(posted).toEqual([
      { firestoreStreamId: expect.any(String), firestoreChunkedText: 'chunk', firestoreStreamDatabase: null },
      { firestoreStreamId: expect.any(String), firestoreStreamEnd: true },
    ])
  })
})

// This goes through the real patch (entrypoints/interceptor/index.ts). The FakeXhr approach of
// interceptor.patch.test.ts is kept separately in this file: the patch changes XMLHttpRequest.prototype in place, so
// each test puts a throwaway fake class into the global and restores the original global at the end. What is checked
// here is the **wiring**, not the check function: the body does not change while the editor's XHR goes through open,
// setRequestHeader and send, and the headers and the query string do not leak into the message.
describe('through the real patch: interceptor/index.ts', () => {
  const PIPELINE_URL = `https://${HOST}${NATIVE_PATH}${SEARCH}`
  const MONGO_URL = `https://${HOST}${MONGO_PATH}${SEARCH}`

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

    const originals = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send }

    return { FakeXhr, originals }
  }

  async function loadPatched(fetchImpl: (...args: any[]) => Promise<Response> = async () => new Response('')) {
    const fetchMock = vi.fn(fetchImpl)
    window.fetch = fetchMock as unknown as typeof window.fetch

    const { FakeXhr, originals } = makeFakeXhr()
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest

    vi.resetModules()
    const script = (await import('../entrypoints/interceptor/index')).default
    script.main()

    return { fetchMock, FakeXhr, originals }
  }

  // In the order the console does it: open → headers → send. The response is filled in right before loadend.
  function runXhr(FakeXhr: new () => any, url: string | URL, body: unknown, method = 'POST') {
    const xhr = new FakeXhr()
    xhr.open(method, url)
    for (const [name, value] of Object.entries(SECRET_HEADERS)) {
      xhr.setRequestHeader(name, value)
    }
    xhr.responseType = 'text'
    xhr.send(body)

    return xhr
  }

  function respond(xhr: any, status: number, text: string) {
    xhr.status = status
    xhr.statusText = status === 200 ? 'OK' : ''
    xhr.response = text
    xhr.responseText = text
    xhr.fireLoadend()
  }

  it('open, setRequestHeader and send are delegated to the originals unchanged: send gets the same body string', async () => {
    const { FakeXhr, originals } = await loadPatched()

    runXhr(FakeXhr, PIPELINE_URL, NATIVE_REQUEST)

    expect(originals.open).toHaveBeenCalledWith('POST', PIPELINE_URL, true, undefined, undefined)
    expect(originals.setRequestHeader).toHaveBeenCalledWith('Authorization', SECRET_HEADERS.Authorization)
    expect(originals.send).toHaveBeenCalledTimes(1)
    expect(originals.send.mock.calls.at(0)?.[0]).toBe(NATIVE_REQUEST)
    // Nothing goes out before loadend.
    expect(posted).toEqual([])
  })

  it('loadend 200: one message, four keys, raw text as is, without the key in the query string or the request headers', async () => {
    const { FakeXhr } = await loadPatched()

    const xhr = runXhr(FakeXhr, PIPELINE_URL, NATIVE_REQUEST)
    respond(xhr, 200, NATIVE_RESPONSE)

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, NATIVE_REQUEST, NATIVE_RESPONSE)])
    expect(targets).toEqual(['*'])
    expectNoSecrets()
  })

  it('loadend 400: sends only the status, not the response body', async () => {
    const { FakeXhr } = await loadPatched()

    const xhr = runXhr(FakeXhr, PIPELINE_URL, NATIVE_REQUEST)
    respond(xhr, 400, ERROR_TEXT)

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 400, NATIVE_REQUEST, null)])
    expectNoSecrets()
  })

  it('a dropped request (status 0) sends only the status too', async () => {
    const { FakeXhr } = await loadPatched()

    const xhr = runXhr(FakeXhr, PIPELINE_URL, NATIVE_REQUEST)
    respond(xhr, 0, '')

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 0, NATIVE_REQUEST, null)])
  })

  it("a Mongo run opened with a URL instance and method 'post' has the same shape", async () => {
    const { FakeXhr, originals } = await loadPatched()

    const xhr = runXhr(FakeXhr, new URL(MONGO_URL), MONGO_REQUEST, 'post')
    respond(xhr, 200, MONGO_RESPONSE)

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(originals.send.mock.calls.at(0)?.[0]).toBe(MONGO_REQUEST)
    expect(posted).toStrictEqual([pipelineMessage(MONGO_DB, 200, MONGO_REQUEST, MONGO_RESPONSE)])
  })

  it('a run that comes by fetch (a branch never seen in the real console) has the same shape, and the caller still reads the original response', async () => {
    const response = new Response(NATIVE_RESPONSE, { status: 200 })
    await loadPatched(async () => response)

    const result = await window.fetch(PIPELINE_URL, { method: 'POST', body: NATIVE_REQUEST, headers: SECRET_HEADERS })

    expect(result).toBe(response)
    await expect(result.text()).resolves.toBe(NATIVE_RESPONSE)
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, NATIVE_REQUEST, NATIVE_RESPONSE)])
    expectNoSecrets()
  })

  it('fetch 400 sends only the status', async () => {
    await loadPatched(async () => new Response(ERROR_TEXT, { status: 400 }))

    await window.fetch(PIPELINE_URL, { method: 'POST', body: NATIVE_REQUEST, headers: SECRET_HEADERS })

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 400, NATIVE_REQUEST, null)])
  })

  it('for a fetch that comes as a Request instance the body is a stream, so the raw request is null, as the source comment says', async () => {
    await loadPatched(async () => new Response(NATIVE_RESPONSE, { status: 200 }))

    await window.fetch(new Request(PIPELINE_URL, { method: 'POST', body: NATIVE_REQUEST, headers: SECRET_HEADERS }))

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([pipelineMessage(NATIVE_DB, 200, null, NATIVE_RESPONSE)])
    expectNoSecrets()
  })
})

// The interceptor and the receiver (firestore/pipeline.ts) do not import each other; only the names of the message keys
// connect them. If a key changes on one side only, the unit tests of both sides stay green while the editor's export is
// blocked entirely with "run it again". So the message the interceptor **really sent** is fed to the receiver as is.
describe('key contract with the receiver: firestore/pipeline.ts', () => {
  async function loadPipeline() {
    vi.resetModules()

    return await import('../entrypoints/app.content/firestore/pipeline')
  }

  it('a Native run with a two-part response is kept as one run (112 + 8)', async () => {
    const { saveFirestorePipelineRun, latestPipelineRun } = await loadPipeline()

    await firestoreXhrInterceptor(
      xhrReq({ body: PAGING_REQUEST }),
      xhrRes({ response: PAGING_RESPONSE, responseText: PAGING_RESPONSE }),
    )
    saveFirestorePipelineRun(posted.at(0), {} as any)

    const run = latestPipelineRun(databaseName(NATIVE_DB))
    expect(run).toMatchObject({ database: databaseName(NATIVE_DB), ok: true, isMongo: false, chunkSizes: [112, 8] })
    expect(run?.results).toHaveLength(120)
  })

  it('a Mongo run is kept as Mongo thanks to the raw request', async () => {
    const { saveFirestorePipelineRun, latestPipelineRun } = await loadPipeline()

    await firestoreXhrInterceptor(
      xhrReq({ path: MONGO_PATH, body: MONGO_REQUEST }),
      xhrRes({ response: MONGO_RESPONSE, responseText: MONGO_RESPONSE }),
    )
    saveFirestorePipelineRun(posted.at(0), {} as any)

    expect(latestPipelineRun(databaseName(MONGO_DB))).toMatchObject({ ok: true, isMongo: true })
  })

  it('a failed run (400) overwrites the previous success and is kept as having no result', async () => {
    const { saveFirestorePipelineRun, latestPipelineRun } = await loadPipeline()

    await firestoreXhrInterceptor(xhrReq(), xhrRes())
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 400, response: ERROR_TEXT, responseText: ERROR_TEXT }))
    for (const message of posted) {
      saveFirestorePipelineRun(message, {} as any)
    }

    expect(latestPipelineRun(databaseName(NATIVE_DB))).toMatchObject({ ok: false, results: null, chunkSizes: [] })
  })
})
