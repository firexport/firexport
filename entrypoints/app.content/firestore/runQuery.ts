import { shapeOf } from '../../../utils/consoleMiss'
import { reportConsoleMiss } from '../consoleMiss'
import type { SaveData } from '../type'
import { readOperationsOf } from './aggregationReads'
import { noteQueryExplain, readLatestQueryExplain } from './queryExplain'
import { noteQueryRun } from './queryRun'
import { noteRunQuery } from './readMeter'
import { cachedDocumentsOf } from './saveData'
import { noteWireDocuments } from './schema/collect'
import type { WireDocument } from './saveData'
import { documentById, extendDocumentById } from './store'
import { readDatabasePrefix } from './util'

// The whole result of the query builder (2026-10-20).
//
// Measured that day in the real console: the query builder receives the same query two ways. On `Listen/channel` it
// uses **limit 50** (the first page, real-time), and with `POST …/documents:runQuery` (XHR) it runs once with the
// query's own limit. From the second page on, the table shows the documents of runQuery. While we did not watch it, the
// cache held only the first 50, and every row of an export from the 51st on was `not_cached`.
//
// The response is the JSON array of REST's `RunQueryResponse`: each element is `{ document, readTime }`, and the last
// one has `explainMetrics` (the console calls it with `explainOptions: { analyze: true }`). `document` has the same
// shape as `documentChange.document` in Listen, so there is a single decision about what goes into the cache:
// `cachedDocumentsOf` in saveData.tsx.
//
// ## One difference from Listen: a newer version is not overwritten
//
// Listen is real-time, so what comes later is always the newer version. runQuery is **a snapshot of one moment**:
// before its response arrives, Listen may already have stored a newer version of the document (the first 50 arrive both
// ways). So if the `updateTime` of the cached document is later, the incoming one is not stored. If a time cannot be
// read, the incoming document wins, as with Listen.
//
// ## What does not come this way
//
// The interceptor filters out (isRunQueryReq in entrypoints/interceptor/firestore.interceptor.ts) responses that are
// not 2xx, and queries whose request has a field mask (`structuredQuery.select`). With a mask, a document of the same
// name arrives with only some of its fields, and because the cache replaces whole documents by name, half a document
// would overwrite the complete one (the same reason as in the header comment of firestore/pipeline.ts). The query
// builder used no mask (measured). The filter card of the Panel view does: with one `select` field, `offset 300` and
// `limit 1`, it gets back no document or one (measured 2026-12-11). The interceptor sends that count to the read meter
// separately (postMaskedRunQueryRead, `panel_filter`). The read meter cannot count responses that are not 2xx either.
//
// ## The read meter counts separately from the cache
//
// The same response is also passed to the read meter (noteRunQuery in readMeter.ts). The count is
// `explainMetrics.executionStats.readOperations` of the response, and a response without documents is counted too (an
// empty result is still charged at least 1). It covers every document returned, whatever the decision about the cache
// (which leaves out documents with a value that cannot be converted). The cache must be filled even if the meter
// throws, so the meter runs inside its own try.
//
// ## Query explain: the last element of the same response
//
// Since 2026-10-22, the `explainMetrics` of the same response is also passed to the summary card of the 'Query explain'
// tab (queryExplain.ts). Like the meter, it gets empty results too and runs inside its own try.
//
// ## Result chart: all documents of the same response
//
// Since 2026-12-15, the documents of the same response are also passed, **in their order**, to the run record
// (queryRun.ts), and the result chart draws from that record alone (0 extra reads). It covers every document returned,
// whatever the decision about the cache, gets empty results too, and runs inside its own try.

export const saveFirestoreRunQuery: SaveData = (data, _ctx) => {
  // INFO: `?? {}`, as in documentList and pipeline: the known bug of saveData, which throws on null, is not inherited.
  const { firestoreRunQueryText } = data ?? {}

  if (typeof firestoreRunQueryText !== 'string' || !firestoreRunQueryText) {
    return
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(firestoreRunQueryText)
  } catch {
    reportConsoleMiss('runquery_unparsed', { shape: 'not_json' })
    return
  }

  // INFO: Only 2xx responses arrive (interceptor). If it is not an array, the console has changed the shape of the
  // response, and exports of the query builder go empty from the 51st row on.
  if (!Array.isArray(parsed)) {
    reportConsoleMiss('runquery_unparsed', { shape: shapeOf(parsed) })
    return
  }

  const documents: WireDocument[] = []

  for (const element of parsed) {
    const document =
      element !== null && typeof element === 'object' ? (element as { document?: unknown }).document : null

    if (document !== null && typeof document === 'object') {
      documents.push(document as WireDocument)
    }
  }

  meterRunQuery(parsed, documents)

  // INFO: The query explain card (2026-10-22, queryExplain.ts): like the meter, it receives runs with an empty result
  // too. It has its own try, because the cache must be filled even if it throws.
  try {
    noteQueryExplain(parsed)

    // INFO: `explainMetrics` arrived but the execution stats could not be read, so the query explain card silently
    // disappears. A response with no `explainMetrics` at all (the day the console drops analyze) is not counted: the
    // interceptor does not send the request body (the bridge contract), so whether that is what changed cannot be known
    // here.
    const metrics = lastExplainMetrics(parsed)

    if (metrics !== null && readLatestQueryExplain() === null) {
      reportConsoleMiss('explain_metrics_missing', { shape: explainShape(metrics) })
    }
  } catch (e) {
    console.log(e)
  }

  // INFO: The run record of the result chart (2026-12-15, queryRun.ts): it receives runs with an empty result too. It
  // has its own try, because the cache must be filled even if it throws.
  try {
    noteQueryRun(parsed, new URL(location.href))
  } catch (e) {
    console.log(e)
  }

  // INFO: The structure that the Gemini field of scripts sends along (2026-12-16, schema/collect.ts). Queries with a
  // mask do not get here, because the interceptor does not send their raw text. It has its own try, because the cache
  // must be filled even if it throws.
  try {
    noteWireDocuments(documents)
  } catch (e) {
    console.log(e)
  }

  if (documents.length <= 0) {
    return
  }

  const incoming = cachedDocumentsOf(documents)

  for (const [name, document] of Object.entries(incoming)) {
    const cached = documentById[name]

    if (cached && isOlderWireTime(document.updateTime, cached.updateTime)) {
      delete incoming[name]
    }
  }

  extendDocumentById(incoming)
}

/**
 * The last `explainMetrics` object among the response elements (the same rule as readQueryExplain in queryExplain.ts).
 * null if there is none.
 */
function lastExplainMetrics(elements: readonly unknown[]): object | null {
  let metrics: object | null = null

  for (const element of elements) {
    const value =
      element !== null && typeof element === 'object' ? (element as { explainMetrics?: unknown }).explainMetrics : null

    if (value !== null && typeof value === 'object') {
      metrics = value
    }
  }

  return metrics
}

/** The key names of `explainMetrics` and, if present, of `executionStats`. The values are not included. */
function explainShape(metrics: object): string | undefined {
  const stats = (metrics as { executionStats?: unknown }).executionStats

  return shapeOf(metrics) + (stats !== null && typeof stats === 'object' ? `;${shapeOf(stats)}` : '')
}

/**
 * Records this response in the read meter. **Does not throw**: if the cache step after it stopped, exports would be
 * empty from the 51st row on.
 */
function meterRunQuery(elements: readonly unknown[], documents: readonly WireDocument[]): void {
  try {
    const names: string[] = []

    for (const document of documents) {
      const name = (document as { name?: unknown }).name

      if (typeof name === 'string') {
        names.push(name)
      }
    }

    // Without documents, the response does not say which database it is, so it is recorded under the database this
    // console tab is showing (the URL). That is the database the query builder asks.
    noteRunQuery(
      names,
      readOperationsOf(elements),
      names.length > 0 ? null : readDatabasePrefix(new URL(location.href)),
    )
  } catch (e) {
    console.log(e)
  }
}

/**
 * A wire time (RFC 3339 UTC). It arrives with 0, 3, 6 or 9 fraction digits (proto3 JSON), so it cannot be compared as
 * text; the seconds and the fraction are compared separately.
 */
const WIRE_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/

/**
 * @internal Exported for tests only. True if `a` is definitely earlier than `b`; false if either cannot be read (the
 * incoming one wins).
 */
export function isOlderWireTime(a: string | null, b: string | null): boolean {
  const left = a === null ? null : WIRE_TIME.exec(a)
  const right = b === null ? null : WIRE_TIME.exec(b)

  if (!left?.[1] || !right?.[1]) {
    return false
  }

  if (left[1] !== right[1]) {
    return left[1] < right[1]
  }

  return (left[2] ?? '').padEnd(9, '0') < (right[2] ?? '').padEnd(9, '0')
}
