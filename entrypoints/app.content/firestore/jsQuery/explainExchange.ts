import { GoogleApiError } from '../../../../utils/googleApi'
import { EXPLAIN_MEMBER, cutExplain, explainRpcOf, hasExplainMember, loadExplain } from './explainWire'
import type { JsQueryHttpRequest, JsQueryHttpResponse } from './protocol'
import { answerOf, arrayOf, bodyOf, isOk, placeOfRequest, retriedCodeOf } from './wire'

// Query explain for scripts (2026-12-19, stage 1). The rules for exchanging one request: if an explain can be attached,
// it is sent with one (`loadExplain` in explainWire.ts), and only the explain is cut out of the response (`cutExplain`)
// before handing it over. **What the SDK receives is either the answer to its own request or a successful response with
// nothing but the explain field removed.**
// Sending is supplied from outside (`send`): the runner sends to the background, and the comparison with the real
// server (test/jsQuery.explainLive.test.ts) goes through the wall and sends straight to Google. Both use the same
// rules.
//
//  - What carries it: queries and aggregations on Standard, reading pipelines on Enterprise. If the edition is unknown,
//    all three. An explain requested by the code itself is neither attached nor cut out.
//  - If a request with the option fails, that answer is dropped and **the original request is sent once and its answer
//    is handed over.** After `MAX_LOAD_FAILURES` of these in one run, that run attaches no more, so that a failing
//    request is not sent twice every time.
//  - If it is refused with the option and succeeds without it, that request type of that database carries it no more
//    (`refused`, until the page is opened anew). Temporary failures the SDK retries by itself (`retriedCodeOf`) are not
//    made permanent this way.
//  - If it succeeded without an explain, the answer is handed over as is.
//  - If the cut result fails verification (`ExplainCut.isSound`, or the parsed side has the field but the place to cut
//    was not found), the original request is sent again and its answer is handed over, and that request type carries it
//    no more. If the dropped response opened a transaction, that transaction is rolled back, since the request sent
//    again opens a new one.
//  - A network failure is thrown as is (the SDK knows it) and that run attaches no more.

/** A run in which this many requests with the option failed attaches no more. */
export const MAX_LOAD_FAILURES = 3

/** Attaching for one run: how many requests with the option failed, and why it stopped attaching. */
export type ExplainLoading = { failures: number; stopped: 'failures' | 'network' | null }

export function newExplainLoading(): ExplainLoading {
  return { failures: 0, stopped: null }
}

export type ExplainExchange = {
  /** The response the SDK gets. */
  result: JsQueryHttpResponse
  /** The response to count and read: the one before the explain is cut out. */
  counted: JsQueryHttpResponse
  /**
   * A successful response that was dropped: the cut could not be trusted, so the original request was sent again. This
   * one was billed too. null if there is none.
   */
  discarded: JsQueryHttpResponse | null
  /**
   * How it ended: `plain` not attached · `cut` cut out · `none` succeeded without an explain · `resent` the request
   * with the option failed, so the original request was sent again · `unsound` the cut could not be trusted, so it was
   * sent again.
   */
  how: 'plain' | 'cut' | 'none' | 'resent' | 'unsound'
}

export type ExplainExchangeOptions = {
  /** Sends one request and receives the response. A network failure is thrown as `GoogleApiError('NETWORK_ERROR')`. */
  send: (request: JsQueryHttpRequest) => Promise<JsQueryHttpResponse>
  /** Whether the database the request goes to is Enterprise. null if unknown. */
  isEnterprise: boolean | null
  /** Attaching for that run. */
  loading: ExplainLoading
  /** The places that refuse an explain (or whose cut cannot be trusted): `explainRefusalKey`. */
  refused: Set<string>
}

/**
 * The key that is made permanent when that request is refused an explain: `project/database:request type`. null for a
 * request that cannot carry an explain.
 */
export function explainRefusalKey(request: JsQueryHttpRequest): string | null {
  const rpc = explainRpcOf(request)
  const place = placeOfRequest(request)

  return rpc === null || place === null ? null : `${place.projectId}/${place.databaseId}:${rpc}`
}

/** Exchanges one request. */
export async function exchangeWithExplain(
  request: JsQueryHttpRequest,
  { send, isEnterprise, loading, refused }: ExplainExchangeOptions,
): Promise<ExplainExchange> {
  const rpc = explainRpcOf(request)
  const key = explainRefusalKey(request)
  const loaded =
    rpc === null || key === null || loading.stopped !== null || refused.has(key)
      ? null
      : loadExplain(request, isEnterprise)

  if (rpc === null || key === null || loaded === null) {
    const result = await send(request)

    return { result, counted: result, discarded: null, how: 'plain' }
  }

  let answer: JsQueryHttpResponse

  try {
    answer = await send(loaded)
  } catch (e) {
    if (e instanceof GoogleApiError && e.code === 'NETWORK_ERROR') {
      loading.stopped ??= 'network'
    }

    throw e
  }

  if (!isOk(answer)) {
    loading.failures += 1

    if (loading.failures >= MAX_LOAD_FAILURES) {
      loading.stopped ??= 'failures'
    }

    const result = await send(request)

    // Refused with the option, successful without it. A temporary failure is not made permanent.
    if (isOk(result) && retriedCodeOf(answer) === null) {
      refused.add(key)
    }

    return { result, counted: result, discarded: null, how: 'resent' }
  }

  const member = EXPLAIN_MEMBER[rpc]
  const cut = cutExplain(answer.body, member)

  if (cut?.isSound) {
    return { result: { ...answer, body: cut.body }, counted: answer, discarded: null, how: 'cut' }
  }

  if (cut === null && !hasExplainMember(answerOf(answer), member)) {
    return { result: answer, counted: answer, discarded: null, how: 'none' }
  }

  refused.add(key)

  const rollback = rollbackOf(request, answer)

  // INFO: The answer is not awaited: even if this fails, Firestore closes the abandoned transaction in its own time.
  if (rollback !== null) {
    send(rollback).catch((e) => console.log(e))
  }

  const result = await send(request)

  return { result, counted: result, discarded: answer, how: 'unsound' }
}

/**
 * The request that rolls back the transaction opened by a dropped response. Sending the original request again opens a
 * new transaction, and the earlier one would stay with the documents it read locked. null if none was opened.
 */
function rollbackOf(request: JsQueryHttpRequest, answer: JsQueryHttpResponse): JsQueryHttpRequest | null {
  const place = placeOfRequest(request)

  if (place === null || bodyOf(request)?.newTransaction == null) {
    return null
  }

  const transaction = arrayOf(answerOf(answer))
    .map((element) => (element as { transaction?: unknown } | null)?.transaction)
    .find((id) => typeof id === 'string' && id !== '')

  if (transaction === undefined) {
    return null
  }

  const url = new URL(request.url)

  url.pathname = `/v1/projects/${encodeURIComponent(place.projectId)}/databases/${encodeURIComponent(place.databaseId)}/documents:rollback`

  return { url: url.href, method: 'POST', headers: request.headers, body: JSON.stringify({ transaction }) }
}
