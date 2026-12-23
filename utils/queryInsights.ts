// The advanced export of Firestore > Query insights (2026-11-09). From the response of
// `POST firestore.clients6.google.com/v1/projects/{p}/databases/{db}:queryTopAggregatedInsightsData`, which the console
// calls when it opens that screen (and every time the period changes), this file holds the shape that carries **only
// the allowed fields**, and the rules that turn it into the rows of the file.
//
// **The same functions are used in two places** (the same division of work as utils/firestoreIndexes.ts). The
// interceptor on the page side (`entrypoints/interceptor/queryInsights.interceptor.ts`) filters the response with them
// **before** putting it on the bridge, and the receiving side in the content script
// (`entrypoints/app.content/queryInsights/capture.ts`) filters the received message **again**. The bridge goes over
// `'*'` without an origin check, so the receiving side does not trust the sender. That is why these are pure functions
// and live in `utils/`: so that the two bundles do not import each other's modules. The filter functions are
// **idempotent on their own output** (a carried item has the same keys and the same value shapes as the response; units
// are converted when the rows of the file are made).
//
// ## The measured response (2026-11-09, Chrome 156, `(default)`, `enerprise-mode` and `enter-mongo` of
// `firexport-test`)
//
// The request body is
// `{"interval":{"startTime":"2026-11-08T08:00:00.000Z","endTime":"2026-11-09T08:00:00.000Z"},"type":"DATA_TYPE_QUERY"}`
// (24 hours; the period picker has 24 hours, 7 days and 30 days), and the response is a single
// `{topQueries:{queries:[…]}}` in which **all 100 came at once** (the screen turns 10 at a time, and a page turn makes
// no request). Without queries (MongoDB compatible, 24 hours that day) there was no `queries`. One item:
//
//   id                      "2403333242379348293"   an int64 string (can be negative)
//   text                    "COLLECTION /fx_crename_parent/*/bulk PageSize 251"   the normalized query, same text as the "Query" cell
//   avgExecutionDuration    "0.283615s"             a Duration string. The screen shows rounded milliseconds (284)
//   execCount               "57"                    an int64 string
//   totalReadOperations     "2909"                  an int64 string. **Absent when 0** (proto3; the screen shows 0)
//   avgResultsReturned      27.017543859649123      double. Absent when 0. The screen shows three decimals (27.018)
//   avgDocumentsScanned     51.035087719298247      double. Absent when 0
//   avgIndexEntriesScanned  51.035087719298247      double. Absent when 0
//   api                     "API_FIRESTORE"         enum (`API_DATASTORE` was seen too, for Datastore's `__kind__` query). Not on screen
//   queryJson               "{\"parent\":\"projects/firexport-test/databases/(default)/documents/fx_crename_parent/p1\",…}"
//                           **A sample of the query that really ran** (a JSON string). Not on screen. It held the real document
//                           path that `text` hides as `*`, a page token, `explainOptions` and `readTime`, and **it can hold
//                           filter values too** (there was no query with a filter that day)
//   errorCount              (not seen that day; "Error count" in the documentation. Taken as an int64 string, absent when 0)
//
// **Carrying queryJson was decided explicitly** (2026-11-09; it is of the same nature as the bridge carrying document
// values). The two ratio cells of the screen (Docs scanned / Results returned …) are not in the response: the screen
// divides the averages (51.035 / 27.018 = 1.89, equal to what was measured). The rows of the file make them again with
// the same formula (when the results returned are 0, the screen shows `-` and the file has null).
//
// **It is an allowlist.** Only the eleven fields above are carried, and all others (fields Google may add later) are
// dropped. A value is carried only when it has the expected shape, and **if a field that is present is malformed, the
// whole item is dropped** (dropping just that field would make it read as 0 and put a row with a changed meaning into
// the file). Items without `id` or `text` are dropped too.
//
// **The counts are bounded** (a condition of the approval, the same rule as for the other bridges): per message 1,000
// queries (over that, the whole message is dropped, because a cut list is a wrong list that looks like "everything"),
// 10,000 characters of query text, 100,000 characters of queryJson, and a sum of 4,000,000 characters carried by one
// message (over that, all of it is dropped; limits per field multiply by the number of fields). Items over a limit are
// dropped (not cut). Real responses do not come near these (100 queries were 49KB).

/**
 * The limit on the number of queries that one message (response) carries. Over that, the message is dropped. Measured:
 * 100 (the console receives only the top 100).
 */
export const QUERY_INSIGHTS_PER_MESSAGE_LIMIT = 1_000

/** The limit on the length of one normalized query text. */
const TEXT_CHAR_LIMIT = 10_000

/**
 * The limit on one queryJson. Queries with filter values fit in it too (Firestore's limit for the size of a query is 1
 * MiB, but the console does not give the sample as it is; the measured maximum was about 400 characters).
 */
const QUERY_JSON_CHAR_LIMIT = 100_000

/**
 * The limit on the sum of the characters (`text`, `queryJson`) that one message carries. Over that, the message is
 * dropped.
 */
export const QUERY_INSIGHTS_CHARS_PER_MESSAGE_LIMIT = 4_000_000

const INT64_PATTERN = /^-?\d{1,20}$/
const COUNT_PATTERN = /^\d{1,20}$/
const DURATION_PATTERN = /^\d{1,12}(\.\d{1,9})?s$/
const ENUM_PATTERN = /^[A-Z_]{1,40}$/

/** The ends of the period in the request body: UTC times in RFC 3339 (measured: `2026-11-08T08:00:00.000Z`). */
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/

/**
 * The `type` of the request the console makes for the query insights table (measured). A response of another type does
 * not belong to this table.
 */
export const QUERY_INSIGHTS_DATA_TYPE = 'DATA_TYPE_QUERY'

/**
 * One query: the fields of the response as they are (only the allowed ones). A missing field is 0 (proto3; the screen
 * draws 0 too).
 */
export type QueryInsightRecord = {
  id: string
  text: string
  api?: string
  execCount?: string
  errorCount?: string
  totalReadOperations?: string
  avgExecutionDuration?: string
  avgResultsReturned?: number
  avgDocumentsScanned?: number
  avgIndexEntriesScanned?: number
  queryJson?: string
}

/** The period the response covers: `interval` of the request body. */
export type QueryInsightsInterval = { start: string; end: string }

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * An int64 field: taken as a string (measured), and if it ever comes as a number (another serialization), only a
 * non-negative integer is carried, as a string. When malformed it is `false`, not `undefined`.
 */
function readCount(value: unknown): string | undefined | false {
  if (value === undefined) {
    return undefined
  }

  if (typeof value === 'string') {
    return COUNT_PATTERN.test(value) ? value : false
  }

  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value)
  }

  return false
}

function readAverage(value: unknown): number | undefined | false {
  if (value === undefined) {
    return undefined
  }

  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : false
}

/**
 * @internal Exported only for tests.
 *
 * Carries one query of the response through the allowlist. null if malformed (the item is dropped).
 */
export function readQueryInsightRecord(raw: unknown): QueryInsightRecord | null {
  if (!isObject(raw)) {
    return null
  }

  const { id, text, api, queryJson, avgExecutionDuration } = raw

  if (typeof id !== 'string' || !INT64_PATTERN.test(id)) {
    return null
  }

  if (typeof text !== 'string' || text === '' || text.length > TEXT_CHAR_LIMIT) {
    return null
  }

  const record: QueryInsightRecord = { id, text }

  if (api !== undefined) {
    if (typeof api !== 'string' || !ENUM_PATTERN.test(api)) {
      return null
    }

    record.api = api
  }

  for (const key of ['execCount', 'errorCount', 'totalReadOperations'] as const) {
    const count = readCount(raw[key])

    if (count === false) {
      return null
    }

    if (count !== undefined) {
      record[key] = count
    }
  }

  if (avgExecutionDuration !== undefined) {
    if (typeof avgExecutionDuration !== 'string' || !DURATION_PATTERN.test(avgExecutionDuration)) {
      return null
    }

    record.avgExecutionDuration = avgExecutionDuration
  }

  for (const key of ['avgResultsReturned', 'avgDocumentsScanned', 'avgIndexEntriesScanned'] as const) {
    const average = readAverage(raw[key])

    if (average === false) {
      return null
    }

    if (average !== undefined) {
      record[key] = average
    }
  }

  if (queryJson !== undefined) {
    if (typeof queryJson !== 'string' || queryJson.length > QUERY_JSON_CHAR_LIMIT) {
      return null
    }

    record.queryJson = queryJson
  }

  return record
}

/**
 * Carries the whole response (`{topQueries:{queries:[…]}}`). Without `topQueries` or `queries` it is an empty list
 * (measured: a period without queries). null (the message is dropped) if it does not have the shape of the response, if
 * there are more queries than `QUERY_INSIGHTS_PER_MESSAGE_LIMIT`, or if the sum of the characters to carry is over
 * `QUERY_INSIGHTS_CHARS_PER_MESSAGE_LIMIT`. Malformed items are left out.
 */
export function readQueryInsightsList(payload: unknown): QueryInsightRecord[] | null {
  if (!isObject(payload)) {
    return null
  }

  const { topQueries } = payload

  if (topQueries === undefined) {
    return []
  }

  if (!isObject(topQueries)) {
    return null
  }

  const { queries } = topQueries

  if (queries === undefined) {
    return []
  }

  if (!Array.isArray(queries) || queries.length > QUERY_INSIGHTS_PER_MESSAGE_LIMIT) {
    return null
  }

  // INFO: The sum is counted **before** carrying: a message over the limit stops before any item is created (for the
  // same reason as the sum in utils/firestoreIndexes.ts).
  let chars = 0

  for (const query of queries) {
    if (isObject(query)) {
      chars += typeof query.text === 'string' ? query.text.length : 0
      chars += typeof query.queryJson === 'string' ? query.queryJson.length : 0
    }

    if (chars > QUERY_INSIGHTS_CHARS_PER_MESSAGE_LIMIT) {
      return null
    }
  }

  const records: QueryInsightRecord[] = []

  for (const query of queries) {
    const record = readQueryInsightRecord(query)

    if (record !== null) {
      records.push(record)
    }
  }

  return records
}

/**
 * The period from the request body. Only when the body is that of the query insights table (`type` is
 * `DATA_TYPE_QUERY`) and both ends of `interval` are UTC times, otherwise null, and then the sending side does not send
 * the response (a list without a known period cannot be compared with the screen).
 */
export function readQueryInsightsInterval(body: unknown): QueryInsightsInterval | null {
  let parsed: unknown = body

  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return null
    }
  }

  if (!isObject(parsed) || parsed.type !== QUERY_INSIGHTS_DATA_TYPE || !isObject(parsed.interval)) {
    return null
  }

  const { startTime, endTime } = parsed.interval

  if (
    typeof startTime !== 'string' ||
    typeof endTime !== 'string' ||
    !TIMESTAMP_PATTERN.test(startTime) ||
    !TIMESTAMP_PATTERN.test(endTime)
  ) {
    return null
  }

  return { start: startTime, end: endTime }
}

/** For the receiving side to check the period of a message again, by the same text rule as the sending side. */
export function isQueryInsightsTimestamp(value: unknown): value is string {
  return typeof value === 'string' && TIMESTAMP_PATTERN.test(value)
}

/**
 * The rows of the file: basic (the table on screen) and advanced (the response) use **the same column names** (fixed
 * English, regardless of the console's language). basic carries only the cells visible on that screen, as text, and
 * advanced carries all of the below, as values. The order of the keys is the order of the columns in the file (exactly
 * the order of the cells on screen + the columns only advanced has).
 */
export type QueryInsightFileRow = {
  query: string
  executions: number
  readOperations: number
  avgLatencyMs: number
  errors: number
  avgDocumentsScanned: number
  avgIndexEntriesScanned: number
  avgResultsReturned: number
  documentsScannedPerResult: number | null
  indexEntriesScannedPerResult: number | null
  api: string | null
  queryId: string
  /**
   * A sample of the query that really ran. If it is JSON, it is carried parsed, as an object (in CSV it is one JSON
   * cell). If it cannot be parsed it is the text as it is, and null if missing.
   */
  queryJson: unknown
  periodStart: string
  periodEnd: string
}

function countOf(value: string | undefined): number {
  return value === undefined ? 0 : Number(value)
}

/**
 * `0.283615s` → 283.615. Cuts the floating-point tail (283.61499999999995) that appears when seconds with nine decimals
 * are converted to milliseconds.
 */
export function durationToMs(duration: string | undefined): number {
  if (duration === undefined) {
    return 0
  }

  return Number((Number(duration.slice(0, -1)) * 1_000).toFixed(6))
}

function parseQueryJson(text: string | undefined): unknown {
  if (text === undefined) {
    return null
  }

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * The same formula as the ratio cells of the screen: divides the averages. null when the results returned are 0 (the
 * screen shows `-`).
 */
function perResult(scanned: number, results: number): number | null {
  return results > 0 ? scanned / results : null
}

/** The rows of the advanced file, in the order of the response (regardless of the sorting on screen). */
export function queryInsightFileRows(
  records: QueryInsightRecord[],
  interval: QueryInsightsInterval,
): QueryInsightFileRow[] {
  return records.map((record) => {
    const documents = record.avgDocumentsScanned ?? 0
    const indexEntries = record.avgIndexEntriesScanned ?? 0
    const results = record.avgResultsReturned ?? 0

    return {
      query: record.text,
      executions: countOf(record.execCount),
      readOperations: countOf(record.totalReadOperations),
      avgLatencyMs: durationToMs(record.avgExecutionDuration),
      errors: countOf(record.errorCount),
      avgDocumentsScanned: documents,
      avgIndexEntriesScanned: indexEntries,
      avgResultsReturned: results,
      documentsScannedPerResult: perResult(documents, results),
      indexEntriesScannedPerResult: perResult(indexEntries, results),
      api: record.api ?? null,
      queryId: record.id,
      queryJson: parseQueryJson(record.queryJson),
      periodStart: interval.start,
      periodEnd: interval.end,
    }
  })
}
