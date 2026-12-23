/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  QUERY_INSIGHTS_DATABASE_LIMIT,
  capturedQueryInsights,
  resetCapturedQueryInsights,
  saveQueryInsights,
} from '../entrypoints/app.content/queryInsights/capture'
import {
  queryInsightsFetchInterceptor,
  queryInsightsTargetOf,
  queryInsightsXhrInterceptor,
} from '../entrypoints/interceptor/queryInsights.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'
import { QUERY_INSIGHTS_PER_MESSAGE_LIMIT } from '../utils/queryInsights'
import { fixture } from './helpers/queryInsightsPage'

// **This is a regression test.** What the advanced export of Firestore > Query insights (2026-11-09) added to the
// interceptor: the bridge that **filters** the response of
// `POST https://firestore.clients6.google.com/v1/projects/{p}/databases/{db}:queryTopAggregatedInsightsData`, which the
// console receives to draw the table of that screen, and passes it on to the content script, together with the
// receiving side (queryInsights/capture.ts). This is the spec of a new behavior, so it asserts it as the correct
// behavior.
//
// Widening this bridge was approved explicitly (2026-11-09, with `queryJson` included), and the conditions are guarded
// here.
// - Matching: the host, **POST** and the path are **exactly** those, the request body is a string, its `type` is
//   `DATA_TYPE_QUERY` and the period is UTC times. The time series of the charts (`:queryTopTimeseriesInsightsData`),
//   GET, OPTIONS (measured: the preflight) and other hosts send nothing.
// - Message shape: **exactly five** keys (`firestoreInsights{Project,Database,Start,End,Queries}`). The URL, the query
//   string (the `key=` API key), headers, the status code and unknown fields are not sent.
// - For a failed request, a response that could not be read and a response that does not have the right shape,
//   **nothing** is sent.
//
// **What is not proven here**: that the console keeps calling with this host, path and body, and the shape of the fetch
// branch (never seen in the real console).

const HOST = 'firestore.clients6.google.com'
const PROJECT = 'firexport-test'
const PATH = `/v1/projects/${PROJECT}/databases/(default):queryTopAggregatedInsightsData`
const KEY = 'AIzaSyPlanted-not-a-real-key_000'
const SEARCH = `?alt=json&key=${KEY}`
const SECRET_HEADERS = { Authorization: 'SAPISIDHASH 1727136000_planted-secret-hash' }
const BODY = fixture('default.aggregated.request.json')
const RESPONSE = fixture('default.aggregated.response.json')

function req(patch: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: PATH, search: SEARCH, method: 'POST', headers: SECRET_HEADERS, ...patch }
}

function xhrRes(patch: Partial<XhrRes> = {}): XhrRes {
  return { response: RESPONSE, responseText: RESPONSE, responseType: '', status: 200, statusText: 'OK', ...patch }
}

let posted: unknown[]

beforeEach(() => {
  posted = []
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message)
  })
  resetCapturedQueryInsights()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('queryInsightsTargetOf: which request it is', () => {
  it('the real request: project, database and period', () => {
    expect(queryInsightsTargetOf(req(), BODY)).toEqual({
      project: PROJECT,
      database: '(default)',
      interval: { start: '2026-11-08T08:00:00.000Z', end: '2026-11-09T08:00:00.000Z' },
    })
  })

  it('decodes an encoded database (`%28default%29`) and a named database, and the method is case-insensitive', () => {
    expect(
      queryInsightsTargetOf(req({ path: PATH.replace('(default)', '%28default%29'), method: 'post' }), BODY)?.database,
    ).toBe('(default)')
    expect(queryInsightsTargetOf(req({ path: PATH.replace('(default)', 'enter-mongo') }), BODY)?.database).toBe(
      'enter-mongo',
    )
  })

  it.each([
    ['GET', req({ method: 'GET' })],
    ['OPTIONS (preflight)', req({ method: 'OPTIONS' })],
    ['the time series of the charts', req({ path: PATH.replace('Aggregated', 'Timeseries') })],
    ['another host', req({ host: 'firestore.googleapis.com' })],
    ['more after the path', req({ path: `${PATH}/x` })],
    ['below a document', req({ path: PATH.replace('(default):', '(default)/documents:') })],
  ])('returns null for %s', (_name, request) => {
    expect(queryInsightsTargetOf(request, BODY)).toBeNull()
  })

  it('is not it when the body is not a string or the period cannot be read', () => {
    expect(queryInsightsTargetOf(req(), null)).toBeNull()
    expect(queryInsightsTargetOf(req(), new Blob([BODY]))).toBeNull()
    expect(queryInsightsTargetOf(req(), BODY.replace('DATA_TYPE_QUERY', 'DATA_TYPE_OTHER'))).toBeNull()
    expect(queryInsightsTargetOf(req({ path: PATH.replace('(default)', '%E0%A4%A') }), BODY)).toBeNull()
  })
})

describe('the XHR branch: the measured route', () => {
  it('sends one message with exactly five keys: no API key, headers, URL or status code', async () => {
    await queryInsightsXhrInterceptor({ ...req(), body: BODY } as XhrReq, xhrRes())

    expect(posted).toHaveLength(1)

    const [message] = posted as Array<{ [key: string]: any }>

    expect(Object.keys(message ?? {}).sort()).toEqual([
      'firestoreInsightsDatabase',
      'firestoreInsightsEnd',
      'firestoreInsightsProject',
      'firestoreInsightsQueries',
      'firestoreInsightsStart',
    ])
    expect(message?.firestoreInsightsQueries).toHaveLength(12)

    const sent = JSON.stringify(posted)

    for (const secret of ['AIza', 'SAPISIDHASH', 'clients6', '?alt=json']) {
      expect(sent.includes(secret), secret).toBe(false)
    }
  })

  it('filters out unknown fields before sending', async () => {
    const planted = JSON.stringify({
      topQueries: { queries: [{ id: '1', text: 'COLLECTION /a', plantedKey: 'PLANTED_X' }], plantedTop: 'PLANTED_Y' },
    })

    await queryInsightsXhrInterceptor({ ...req(), body: BODY } as XhrReq, xhrRes({ responseText: planted }))

    expect(JSON.stringify(posted).includes('PLANTED_')).toBe(false)
  })

  it('sends nothing when it is not 2xx, not JSON or not the right shape', async () => {
    await queryInsightsXhrInterceptor({ ...req(), body: BODY } as XhrReq, xhrRes({ status: 403 }))
    await queryInsightsXhrInterceptor({ ...req(), body: BODY } as XhrReq, xhrRes({ responseText: '{broken' }))
    await queryInsightsXhrInterceptor({ ...req(), body: BODY } as XhrReq, xhrRes({ responseText: '[]' }))

    expect(posted).toEqual([])
  })

  it('uses the parsed response when responseType is json', async () => {
    await queryInsightsXhrInterceptor(
      { ...req(), body: BODY } as XhrReq,
      xhrRes({ responseType: 'json', responseText: '', response: JSON.parse(RESPONSE) }),
    )

    expect(posted).toHaveLength(1)
  })
})

describe('the fetch branch: never seen in the real console', () => {
  it('sends the same message for a string body, and does not read the response of another request', async () => {
    const response = new Response(RESPONSE, { status: 200 })

    await queryInsightsFetchInterceptor({ ...req(), body: BODY } as FetchReq, response)
    expect(posted).toHaveLength(1)

    const other = new Response(RESPONSE, { status: 200 })

    await queryInsightsFetchInterceptor({ ...req({ method: 'GET' }), body: BODY } as FetchReq, other)
    expect(other.bodyUsed).toBe(false)
    expect(posted).toHaveLength(1)
  })
})

describe('the key contract with the receiving side (capture.ts)', () => {
  it('feeding the sent message as it is gives the list and the period of that database', async () => {
    await queryInsightsXhrInterceptor({ ...req(), body: BODY } as XhrReq, xhrRes())

    saveQueryInsights(posted[0], {} as any)

    const captured = capturedQueryInsights(PROJECT, '(default)')

    expect(captured?.queries).toHaveLength(12)
    expect(captured?.interval).toEqual({ start: '2026-11-08T08:00:00.000Z', end: '2026-11-09T08:00:00.000Z' })
    expect(capturedQueryInsights(PROJECT, 'enter-mongo')).toBeNull()
  })

  function message(patch: { [key: string]: unknown } = {}) {
    return {
      firestoreInsightsProject: PROJECT,
      firestoreInsightsDatabase: '(default)',
      firestoreInsightsStart: '2026-11-08T08:00:00.000Z',
      firestoreInsightsEnd: '2026-11-09T08:00:00.000Z',
      firestoreInsightsQueries: [{ id: '1', text: 'COLLECTION /a', plantedKey: 'PLANTED' }],
      ...patch,
    }
  }

  it('does not trust the sender: drops malformed messages and filters unknown fields again', () => {
    for (const bad of [
      message({ firestoreInsightsProject: 'a/b' }),
      message({ firestoreInsightsDatabase: 'Bad_DB' }),
      message({ firestoreInsightsStart: 'yesterday' }),
      message({ firestoreInsightsQueries: 'nope' }),
      null,
      'string',
    ]) {
      saveQueryInsights(bad, {} as any)
    }

    expect(capturedQueryInsights(PROJECT, '(default)')).toBeNull()

    saveQueryInsights(message(), {} as any)

    expect(capturedQueryInsights(PROJECT, '(default)')?.queries).toEqual([{ id: '1', text: 'COLLECTION /a' }])
  })

  it('the latest message replaces the whole list (the console fetches again when the period changes)', () => {
    saveQueryInsights(message(), {} as any)
    saveQueryInsights(
      message({
        firestoreInsightsStart: '2026-11-02T08:00:00.000Z',
        firestoreInsightsQueries: [{ id: '2', text: 'B' }],
      }),
      {} as any,
    )

    expect(capturedQueryInsights(PROJECT, '(default)')).toEqual({
      queries: [{ id: '2', text: 'B' }],
      interval: { start: '2026-11-02T08:00:00.000Z', end: '2026-11-09T08:00:00.000Z' },
    })
  })

  it('a message over the limit drops the list being held too, so that the earlier list does not stay as the current one', () => {
    saveQueryInsights(message(), {} as any)
    saveQueryInsights(
      message({
        firestoreInsightsQueries: Array.from({ length: QUERY_INSIGHTS_PER_MESSAGE_LIMIT + 1 }, (_, i) => ({
          id: String(i),
          text: `q${i}`,
        })),
      }),
      {} as any,
    )

    expect(capturedQueryInsights(PROJECT, '(default)')).toBeNull()
  })

  it(`up to ${QUERY_INSIGHTS_DATABASE_LIMIT} databases: over that, drops the ones seen longest ago first`, () => {
    for (let i = 0; i <= QUERY_INSIGHTS_DATABASE_LIMIT; i += 1) {
      saveQueryInsights(message({ firestoreInsightsDatabase: `db-${i}` }), {} as any)
    }

    expect(capturedQueryInsights(PROJECT, 'db-0')).toBeNull()
    expect(capturedQueryInsights(PROJECT, 'db-1')).not.toBeNull()
    expect(capturedQueryInsights(PROJECT, `db-${QUERY_INSIGHTS_DATABASE_LIMIT}`)).not.toBeNull()
  })
})
