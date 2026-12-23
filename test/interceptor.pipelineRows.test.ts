/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  firestoreFetchInterceptor,
  firestoreXhrInterceptor,
  isExecutePipelineReq,
  isPipelineRowsReq,
} from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// The side that intercepts the **new run request** (`StreamPipelineRows`) of the Enterprise query editor. **This is a
// regression test**: it asserts the "correct behavior" instead of pinning the current one.
//
// Measured 2026-12-14 (the Native mode database `enerprise-mode` and the MongoDB-compatible `enter-mongo` of
// `firexport-test`, Chrome 159, Korean console): the editor's Run button no longer calls `documents:executePipeline`;
// it calls
// `POST https://cloudconsole-pa.clients6.google.com/v3/entityServices/FirestoreEntityService/schemas/FIRESTORE_GRAPHQL:batchGraphql`
// by **fetch**. The body is `{query, operationName: "StreamPipelineRows", variables}`. A failed run comes as 200 too
// (the error is inside the body), and sometimes the console aborts that request (if it is aborted before the body is
// fully read, `text()` throws; both branches were seen that same day).
//
// What is protected here:
// - The check: the host, POST, and a path that is **exactly** that address, and the **operation name in the request
//   body** is `StreamPipelineRows`. Another operation can come to the same address; taking its response as the editor's
//   result would make the export silently wrong. The response of another operation is **not even read**.
// - The message shape: **exactly five** keys (database, status, pipeline text, raw response,
//   `firestorePipelineRows: true`). The headers, the query string, the GraphQL text (`query`, which contains a
//   signature) and the other variables are not included. This message goes out to `'*'`.
// - Failed runs are reported too: for anything but 2xx only the status, and 0 when the request was dropped and the body
//   could not be read. An error that came as 200 is passed as raw text (the receiver reads `errors`).
// - The branch of the old request (`executePipeline`) is unchanged (interceptor.pipeline.test.ts).
//
// The fixtures are bodies captured on the same day (test/fixtures/stream-pipeline-rows/). Only the `@Signature` value
// of the request and the `responseContext.eti` value of the response were removed. The interceptor passes the raw
// response on without interpreting it, so it must be equal byte for byte; that is why it is read as a string.

const HOST = 'cloudconsole-pa.clients6.google.com'
const PATH = '/v3/entityServices/FirestoreEntityService/schemas/FIRESTORE_GRAPHQL:batchGraphql'
const PROJECT = 'firexport-test'
const NATIVE_DB = 'enerprise-mode'
const MONGO_DB = 'enter-mongo'

// The values of the query string and the headers are planted fakes; they must not appear anywhere in the message.
const SEARCH = '?alt=json&key=AIzaSyPlanted-not-a-real-key_000'
const SECRET_HEADERS = {
  Authorization: 'SAPISIDHASH 1797240000_planted-secret-hash',
  'X-Goog-AuthUser': 'planted-authuser-7',
}
const SECRET_VALUES = ['AIza', ...Object.values(SECRET_HEADERS)]

const ROWS_KEYS = [
  'firestorePipelineDatabase',
  'firestorePipelineRequest',
  'firestorePipelineRows',
  'firestorePipelineStatus',
  'firestorePipelineText',
]

// In the happy-dom environment import.meta.url is not a file path. Read relative to process.cwd() (the same as
// interceptor.pipeline.test.ts).
function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/stream-pipeline-rows/${name}`), 'utf8')
}

const NATIVE_REQUEST = fixture('native-fx-types.request.json')
const NATIVE_RESPONSE = fixture('native-fx-types.response.json')
const MONGO_REQUEST = fixture('mongo-fx-bson.request.json')
const MONGO_RESPONSE = fixture('mongo-fx-bson.response.json')
const FAILED_RESPONSE = fixture('native-failed.response.json')

/** `variables.structuredPipeline` of the request body: the request text the message carries. */
function pipelineOf(request: string): string {
  return JSON.parse(request).variables.structuredPipeline
}

function databaseName(database: string): string {
  return `projects/${PROJECT}/databases/${database}`
}

/** The real request body with only some parts changed. */
function requestWith(change: (body: any) => void): string {
  const body = JSON.parse(NATIVE_REQUEST)

  change(body)

  return JSON.stringify(body)
}

function req(over: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: PATH, search: SEARCH, method: 'POST', headers: { ...SECRET_HEADERS }, ...over }
}

function fetchReq(over: Partial<FetchReq> = {}): FetchReq {
  return { ...req(), body: NATIVE_REQUEST, ...over }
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

// A stub with only what the interceptor looks at in a Response (the same approach as interceptor.pipeline.test.ts).
// text and getReader are spies so that "it was not read" can be asserted.
function fetchRes(status: number, text: string | Error) {
  const textSpy = vi.fn(async () => {
    if (text instanceof Error) {
      throw text
    }

    return text
  })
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
function rowsMessage(database: string, status: number, request: string | null, text: string | null) {
  return {
    firestorePipelineDatabase: databaseName(database),
    firestorePipelineStatus: status,
    firestorePipelineRequest: request,
    firestorePipelineText: text,
    firestorePipelineRows: true,
  }
}

function expectNoSecrets() {
  const serialized = JSON.stringify(posted)

  for (const secret of SECRET_VALUES) {
    expect(serialized).not.toContain(secret)
  }

  expect(serialized).not.toContain('key=')
  // The GraphQL text and its signature, and the other variables.
  expect(serialized).not.toContain('@Signature')
  expect(serialized).not.toContain('query StreamPipelineRows')
  expect(serialized).not.toContain('newTransactionReadWrite')
  expect(serialized).not.toContain('autoCommitTransaction')
}

describe('isPipelineRowsReq', () => {
  it('is a POST to that address', () => {
    expect(isPipelineRowsReq(req())).toBe(true)
  })

  it('the method is case-insensitive', () => {
    expect(isPipelineRowsReq(req({ method: 'post' }))).toBe(true)
  })

  it('does not use the query string for the check', () => {
    expect(isPipelineRowsReq(req({ search: '' }))).toBe(true)
  })

  it.each([
    ['another host', { host: 'firestore.clients6.google.com' }],
    ['another host of the same service', { host: 'cloudconsole-pa.googleapis.com' }],
    ['GET', { method: 'GET' }],
    ['another schema', { path: '/v3/entityServices/FirestoreEntityService/schemas/OTHER_GRAPHQL:batchGraphql' }],
    ['another service', { path: '/v3/entityServices/BillingEntityService/schemas/FIRESTORE_GRAPHQL:batchGraphql' }],
    ['another verb', { path: '/v3/entityServices/FirestoreEntityService/schemas/FIRESTORE_GRAPHQL:graphql' }],
    ['a path with more at the end', { path: `${PATH}/more` }],
    ['a path with more at the start', { path: `/proxy${PATH}` }],
  ])('is false for %s', (_label, over) => {
    expect(isPipelineRowsReq(req(over))).toBe(false)
  })

  it('does not overlap with the old request (executePipeline) in either direction', () => {
    const old = req({
      host: 'firestore.clients6.google.com',
      path: `/v1/projects/${PROJECT}/databases/${NATIVE_DB}/documents:executePipeline`,
    })

    expect(isExecutePipelineReq(old)).toBe(true)
    expect(isPipelineRowsReq(old)).toBe(false)
    expect(isExecutePipelineReq(req())).toBe(false)
  })
})

describe('fetch: the branch measured in the console', () => {
  it('reports the real request and response as one message with exactly five keys', async () => {
    const { res, textSpy } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted).toHaveLength(1)
    expect(Object.keys(posted[0]).sort()).toEqual(ROWS_KEYS)
    expect(posted[0]).toStrictEqual(rowsMessage(NATIVE_DB, 200, pipelineOf(NATIVE_REQUEST), NATIVE_RESPONSE))
    expect(targets).toEqual(['*'])
    expect(textSpy).toHaveBeenCalledTimes(1)
  })

  it('the request text is `variables.structuredPipeline` as is: it is not serialized again', async () => {
    const { res } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted[0].firestorePipelineRequest).toBe(pipelineOf(NATIVE_REQUEST))
    expect(JSON.parse(posted[0].firestorePipelineRequest).pipeline.stages[0].name).toBe('collection')
  })

  it('the headers, the query string, the GraphQL text and the other variables are not in the message', async () => {
    const { res } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq(), res)

    expectNoSecrets()
  })

  it('a MongoDB-compatible database sends the same request', async () => {
    const { res } = fetchRes(200, MONGO_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ body: MONGO_REQUEST }), res)

    expect(posted).toStrictEqual([rowsMessage(MONGO_DB, 200, pipelineOf(MONGO_REQUEST), MONGO_RESPONSE)])
    expect(JSON.parse(posted[0].firestorePipelineRequest).pipeline.stages[0].name).toBe('iql')
    expectNoSecrets()
  })

  it.each([
    ['Blob', () => new Blob([NATIVE_REQUEST])],
    ['ArrayBuffer', () => new TextEncoder().encode(NATIVE_REQUEST).buffer],
    ['ReadableStream (the body of a Request)', () => new Blob([NATIVE_REQUEST]).stream()],
  ])('reads the request body even when it is %s', async (_label, body) => {
    const { res } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ body: body() as BodyInit }), res)

    expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, 200, pipelineOf(NATIVE_REQUEST), NATIVE_RESPONSE)])
  })

  it('passes an error that came as 200 (real capture) as raw text: the receiver reads `errors` inside the body', async () => {
    const { res } = fetchRes(200, FAILED_RESPONSE)

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, 200, pipelineOf(NATIVE_REQUEST), FAILED_RESPONSE)])
  })

  it('when reading the body is cut off (the console aborts the request of a failed run), reports a dropped request with 0 instead of passing over it silently', async () => {
    const { res, textSpy } = fetchRes(200, new DOMException('The user aborted a request.', 'AbortError'))

    await firestoreFetchInterceptor(fetchReq(), res)

    expect(textSpy).toHaveBeenCalledTimes(1)
    expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, 0, pipelineOf(NATIVE_REQUEST), null)])
  })

  it.each([400, 401, 403, 429, 500, 503, 0])(
    '%i reports only the status without reading the response',
    async (status) => {
      const { res, textSpy } = fetchRes(status, '{"error":{"code":400,"message":"nope"}}')

      await firestoreFetchInterceptor(fetchReq(), res)

      expect(textSpy).not.toHaveBeenCalled()
      expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, status, pipelineOf(NATIVE_REQUEST), null)])
    },
  )

  it('when `structuredPipeline` is not a string, the request is null but the run is still reported', async () => {
    const { res } = fetchRes(200, NATIVE_RESPONSE)
    const body = requestWith((request) => {
      request.variables.structuredPipeline = { pipeline: {} }
    })

    await firestoreFetchInterceptor(fetchReq({ body }), res)

    expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, 200, null, NATIVE_RESPONSE)])
  })
})

describe('fetch: a request that is not that run is neither read nor reported', () => {
  it.each([
    [
      'another operation at the same address',
      requestWith((request) => {
        request.operationName = 'ListDatabases'
      }),
    ],
    [
      'no operation name',
      requestWith((request) => {
        delete request.operationName
      }),
    ],
    [
      'an operation name that differs only in case',
      requestWith((request) => {
        request.operationName = 'streamPipelineRows'
      }),
    ],
    [
      'no variables',
      requestWith((request) => {
        delete request.variables
      }),
    ],
    [
      'variables is null',
      requestWith((request) => {
        request.variables = null
      }),
    ],
    [
      'no projectId',
      requestWith((request) => {
        delete request.variables.projectId
      }),
    ],
    [
      'projectId is an empty string',
      requestWith((request) => {
        request.variables.projectId = ''
      }),
    ],
    [
      'databaseId is not a string',
      requestWith((request) => {
        request.variables.databaseId = 7
      }),
    ],
    ['the body is not JSON', 'query=StreamPipelineRows'],
    ['the body is an array', `[${NATIVE_REQUEST}]`],
    ['no body', null],
    ['the body is undefined', undefined],
  ])('%s', async (_label, body) => {
    const { res, textSpy, getReader } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ body }), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
    expect(getReader).not.toHaveBeenCalled()
  })

  it('a request to that address does not flow into another branch (reading the Listen stream)', async () => {
    const { res, getReader } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ body: '{"operationName":"Other"}' }), res)

    expect(getReader).not.toHaveBeenCalled()
  })

  it('the same path on another host is not this branch', async () => {
    const { res, textSpy } = fetchRes(200, NATIVE_RESPONSE)

    await firestoreFetchInterceptor(fetchReq({ host: 'example.clients6.google.com' }), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
  })
})

describe('XHR: the message is the same even if the console moves to XHR (never seen in the real console)', () => {
  it('reports the real request and response as the same message', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())

    expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, 200, pipelineOf(NATIVE_REQUEST), NATIVE_RESPONSE)])
    expect(targets).toEqual(['*'])
    expectNoSecrets()
  })

  it.each([400, 500, 0])(
    '%i reports only the status: a body is not included even when there is one',
    async (status) => {
      await firestoreXhrInterceptor(
        xhrReq(),
        xhrRes({ status, responseText: '{"error":{}}', response: '{"error":{}}' }),
      )

      expect(posted).toStrictEqual([rowsMessage(NATIVE_DB, status, pipelineOf(NATIVE_REQUEST), null)])
    },
  )

  it('does not report another operation', async () => {
    await firestoreXhrInterceptor(xhrReq({ body: '{"operationName":"Other","variables":{}}' }), xhrRes())

    expect(posted).toEqual([])
  })

  it('does not report when the body is not a string (a document, for example)', async () => {
    await firestoreXhrInterceptor(xhrReq({ body: null }), xhrRes())

    expect(posted).toEqual([])
  })
})
