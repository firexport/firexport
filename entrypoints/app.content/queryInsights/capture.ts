import type { SaveData } from '../type'
import { isQueryInsightsTimestamp, readQueryInsightsList } from '../../../utils/queryInsights'
import type { QueryInsightRecord, QueryInsightsInterval } from '../../../utils/queryInsights'

// The list used by the advanced export of Firestore > Query insights (2026-11-09). The interceptor
// (queryInsights.interceptor.ts) filters the console's `…:queryTopAggregatedInsightsData` response and sends it; it is
// held here **by project and database**, and the export makes the file of that database from it (useApp.tsx).
//
// **The list is replaced as a whole.** The console fetches the whole list again when the screen opens and every time
// the period changes (measured: 100 at once, and paging makes no request). The most recent response is the list now on
// screen. The period (`interval` in the request body) is held along with it: it is a column of the file, and it is not
// used to detect a stale list whose period differs from the screen's (the period text on screen is in the console's
// language; useApp compares by the count and the query text).
//
// **This is a listener without an origin check** (app.content/index.ts). The shape is filtered again here
// (utils/queryInsights.ts, the same allowlist and limits as the sending side), and it is bounded to 20 databases (the
// one seen longest ago is dropped first). What a forged message can do is **swap the advanced file of that database**.
// The export compares with the screen (the total count and the query text of this page), so a difference is blocked,
// but a forgery made to match with the same count and the same text cannot be blocked.
//
// **A message over the limit drops the list of that database**: ignored silently, the list received earlier would stay
// as the current one. The real sender does not send a list over the limit.
//
// It is only in the memory of this device. It is not written to storage and disappears when the tab is closed.

/**
 * The limit on the number of databases held. Over it, the one seen longest ago is dropped first. It is not a measured
 * value but one chosen to bound memory.
 */
export const QUERY_INSIGHTS_DATABASE_LIMIT = 20

/** The shape of a project ID, the same as in indexes/capture.ts (the key separator NUL cannot be in it). */
const PROJECT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,127}$/

/** The shape of a database ID: `(default)` or a named database (the same as in indexes/capture.ts). */
const DATABASE_PATTERN = /^\(default\)$|^[a-z][a-z0-9-]{0,62}$/

export type QueryInsightsCapture = { queries: QueryInsightRecord[]; interval: QueryInsightsInterval }

/**
 * `${project}\u0000${database}` → the last list. The insertion order is the order they were seen (when seen again, it
 * is deleted and inserted again).
 */
const captures = new Map<string, QueryInsightsCapture>()

export const saveQueryInsights: SaveData = (data) => {
  const {
    firestoreInsightsProject: project,
    firestoreInsightsDatabase: database,
    firestoreInsightsStart: start,
    firestoreInsightsEnd: end,
    firestoreInsightsQueries: queries,
  } = data ?? {}

  if (
    typeof project !== 'string' ||
    !PROJECT_PATTERN.test(project) ||
    typeof database !== 'string' ||
    !DATABASE_PATTERN.test(database) ||
    !isQueryInsightsTimestamp(start) ||
    !isQueryInsightsTimestamp(end) ||
    !Array.isArray(queries)
  ) {
    return
  }

  const key = keyOf(project, database)

  // INFO: Filtered again with the same function and the same limits as the sending side; this listener does not trust
  // the sender. A message over the limit (`null`) drops the list of that database (the header comment).
  const read = readQueryInsightsList({ topQueries: { queries } })

  captures.delete(key)

  if (read === null) {
    return
  }

  captures.set(key, { queries: read, interval: { start, end } })

  while (captures.size > QUERY_INSIGHTS_DATABASE_LIMIT) {
    const oldest = captures.keys().next().value

    if (oldest === undefined) {
      break
    }

    captures.delete(oldest)
  }
}

/** The last list of that database. null if there is none (advanced stops with `no_capture`). */
export function capturedQueryInsights(project: string, database: string): QueryInsightsCapture | null {
  return captures.get(keyOf(project, database)) ?? null
}

/** Clears what is held. Only the tests call it. The extension does not call it at runtime. */
export function resetCapturedQueryInsights(): void {
  captures.clear()
}

function keyOf(project: string, database: string): string {
  return `${project}\u0000${database}`
}
