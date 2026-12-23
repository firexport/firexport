import type { CommonReq, FetchInterceptor, XhrInterceptor } from './type.interceptor'
import { readQueryInsightsInterval, readQueryInsightsList } from '../../utils/queryInsights'
import type { QueryInsightsInterval } from '../../utils/queryInsights'

// The advanced export of Firestore > Query insights (2026-11-09): passes on to the content script the response of the
// list of top queries that the console receives to draw the table of that screen.
//
// **Widening this bridge was approved explicitly** (2026-11-09: Free gets the table and paid gets the response, with
// `queryJson` included). The conditions have the same shape as those of the indexes bridge:
// - Only requests with host `firestore.clients6.google.com`, **POST**, and a path that is **exactly**
//   `/v1/projects/{p}/databases/{db}:queryTopAggregatedInsightsData` are let through. **The request body** is read only
//   after that match, and the response is sent only if the `type` in it is `DATA_TYPE_QUERY` and both ends of
//   `interval` are UTC times (a list without a known period cannot be compared with the screen). Only 2xx.
// - Carries **only query insights, through an allowlist** (utils/queryInsights.ts: the query ID, the normalized query
//   text, api, six numbers, and `queryJson`, a sample of the actual query). The URL, the query string (it holds the
//   `key=` API key), headers, the status code and unknown fields are not sent. **`queryJson` can hold end-user data**:
//   real document paths (measured: `fx_crename_parent/p1`) and filter values. It was included knowingly (it is of the
//   same nature as the Listen bridge, which carries document values).
// - For a failed request, a response that could not be read, a response that does not have the right shape and a
//   request whose period is unknown, **nothing** is sent, and the message of a parse error (it quotes the input) is not
//   logged either. The receiving side therefore does not know about "fetched again and failed", and the list received
//   earlier stays. The receiving side catches most of those cases by comparing with the number on screen and the query
//   texts of this page (`stale_capture` in useApp).
//
// Five keys are sent: `firestoreInsightsProject` and `firestoreInsightsDatabase` (decoded from the path),
// `firestoreInsightsStart` and `firestoreInsightsEnd` (the period of the request body), and `firestoreInsightsQueries`
// (the filtered items). The receiving side is app.content/queryInsights/capture.ts. **The two sides do not import each
// other and are connected only by these key names**, which 'the key contract with the receiving side' in
// test/interceptor.queryInsights.test.ts pins.
//
// Measured (2026-11-09, Chrome 156, `firexport-test`): the console sends this request by **XHR** when it opens the
// screen and every time the period changes (`?alt=json&key=…`, with a string body). `…:queryTopTimeseriesInsightsData`
// (the time series of the charts) goes out at the same time, and that one is not carried. In the Korean console an
// OPTIONS preflight was seen too. The fetch branch was never seen in the real console. If Google changes it: when the
// host, path or body shape changes, nothing is sent, silently, and advanced stops with `no_capture` (alert). It does
// not send anything wrong. When the field names of the response change, the items are dropped (`id`, `text`) and the
// comparison with the screen catches it, or, for a number field, it goes out as 0 (a field the allowlist does not
// know).

/** Measured: the console calls `clients6`. */
const INSIGHTS_HOST = 'firestore.clients6.google.com'

/** The list of top queries of the table. Not the time series of the charts (`:queryTopTimeseriesInsightsData`). */
const AGGREGATED_PATH = /^\/v1\/projects\/([^/]+)\/databases\/([^/:]+):queryTopAggregatedInsightsData$/

/** What the request points at: which period of which project and database. */
export type QueryInsightsTarget = {
  project: string
  database: string
  interval: QueryInsightsInterval
}

export const queryInsightsFetchInterceptor: FetchInterceptor = async (req, res) => {
  // INFO: This request was an XHR when measured. The same message is posted for fetch, so that this does not die
  // silently if the console moves to it. **This branch was never seen in the real console.** The body is read only when
  // it is a string (the stream body of a Request has already been sent and cannot be read). `res` is **the same clone**
  // that index.ts made, so it is read only when the request matches (the other interceptors do not match this path).
  const target = queryInsightsTargetOf(req, req.body)

  if (target === null || !isOk(res.status)) {
    return
  }

  postQueryInsights(target, parseJson(await res.text()))
}

export const queryInsightsXhrInterceptor: XhrInterceptor = async (req, res) => {
  const target = queryInsightsTargetOf(req, req.body)

  if (target === null || !isOk(res.status)) {
    return
  }

  // INFO: The measured responseType was text. If the console receives it as JSON, the parsed `response` is used (as in
  // the indexes interceptor).
  postQueryInsights(target, res.responseType === 'json' ? res.response : parseJson(res.responseText))
}

/**
 * @internal Exported only for tests.
 *
 * The target if this is the request of the query insights table, otherwise null. The method is case-insensitive. The
 * project and database are decoded (null if the encoding is broken). **The body is looked at only after the path
 * matches**: null if it is not a string or the period cannot be read. Checking the shape (the characters of the
 * database ID) is the job of the receiving side.
 */
export function queryInsightsTargetOf(req: CommonReq, body: unknown): QueryInsightsTarget | null {
  if (req.host !== INSIGHTS_HOST || req.method.toUpperCase() !== 'POST') {
    return null
  }

  const [, rawProject, rawDatabase] = AGGREGATED_PATH.exec(req.path) ?? []

  if (!rawProject || !rawDatabase) {
    return null
  }

  let project: string
  let database: string

  try {
    project = decodeURIComponent(rawProject)
    database = decodeURIComponent(rawDatabase)
  } catch {
    return null
  }

  if (typeof body !== 'string') {
    return null
  }

  const interval = readQueryInsightsInterval(body)

  return interval === null ? null : { project, database, interval }
}

/**
 * Tells the content script about the filtered list. **Only five keys are sent** (see the header comment). No URL, query
 * string, headers or status code. A response that does not have the right shape and a response that could not be read
 * are not sent.
 */
function postQueryInsights(target: QueryInsightsTarget, payload: unknown): void {
  const queries = readQueryInsightsList(payload)

  if (queries === null) {
    return
  }

  window.postMessage(
    {
      firestoreInsightsProject: target.project,
      firestoreInsightsDatabase: target.database,
      firestoreInsightsStart: target.interval.start,
      firestoreInsightsEnd: target.interval.end,
      firestoreInsightsQueries: queries,
    },
    '*',
  )
}

/**
 * null if it cannot be read. The message of the exception quotes the input, so it is swallowed here (and not logged
 * either).
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isOk(status: number): boolean {
  return status >= 200 && status < 300
}
