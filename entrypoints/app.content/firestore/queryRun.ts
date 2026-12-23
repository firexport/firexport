import { documentPathAfterName } from './import/fields'
import type { ValueObj } from './value'

// **The last run** of the query builder (2026-12-15, the result chart; chart/ reads it).
//
// The console receives the whole query builder result in one `:runQuery` response (up to the query's limit; see the
// header comment of runQuery.ts). The table merely shows it 50 at a time, and turning pages sends no request. The chart
// is drawn from that response alone: 0 extra reads.
//
// Why the document cache (`documentById` in store.ts) is not used: the cache accumulates per database, so it is not
// "the current result". This file holds **one response, in its order**, and a new run replaces the old one entirely.
//
// ## Is it the same run: the URL key
//
// The console changes the URL **before** it sends the request (the Run button, the automatic run after a path change,
// going back, opening the page anew; measured 2026-12-14). So the URL at the time the response arrives (`scopeType`,
// `scopeName`, `query`) is the key of the run. The reading side draws only when the record's key equals the key of the
// current URL. Running the same query again keeps the key and changes only the record (`id` goes up).
//
// ## Runs that do not come here
//
// A count goes to `:runAggregationQuery` (and the `query` of that URL has a `COU` clause, so the key differs too), and
// a failed run is not 2xx, so the interceptor does not carry it. Queries with a field mask (the filter card of the
// Panel view) do not come either (see the header comment of runQuery.ts). A run with 'Real-time results' arrives
// through the Listen stream without `:runQuery`; the record of that run is made not here but in realtimeRun.ts, from
// the Listen responses (2026-12-15).
//
// The functions in this file do not throw. The messages come from a listener without an origin check, so elements with
// the wrong shape are skipped.

/** One result document, exactly the document of the wire (its fields are Value JSON). */
export type QueryRunDocument = {
  /** `projects/{p}/databases/{db}/documents/{path}` */
  name: string
  fields: { [key: string]: ValueObj }
  createTime: string | null
  updateTime: string | null
}

export type QueryRun = {
  /** Goes up by one per run: tells apart reruns with the same key. */
  id: number
  /** The URL key at the time the response arrived (`queryRunKeyOf`). */
  key: string
  /** The whole result, in the order of the response. `[]` for 0 documents. */
  documents: QueryRunDocument[]
  /** When the response arrived (`Date.now()`): the 'ran at 14:03' of the basis line. */
  arrivedAt: number
}

let latest: QueryRun | null = null
let nextId = 1

const listeners = new Set<() => void>()

/**
 * The run key of a query builder URL. null if it is not a query builder URL (no `query`).
 *
 * The collection is read from `scopeName`, not from the URL path: the path keeps the old collection even after the
 * scope changes (measured 2026-12-14). The database goes into the key too, so that the same query text does not give
 * the same key in another database.
 */
export function queryRunKeyOf(url: URL): string | null {
  const query = url.searchParams.get('query')

  if (!query) {
    return null
  }

  const segments = url.pathname.split('/')
  const projectAt = segments.indexOf('project')
  const databasesAt = segments.indexOf('databases')

  return JSON.stringify([
    projectAt >= 0 ? (segments[projectAt + 1] ?? '') : '',
    databasesAt >= 0 ? (segments[databasesAt + 1] ?? '') : '',
    url.searchParams.get('scopeType') ?? '',
    url.searchParams.get('scopeName') ?? '',
    query,
  ])
}

/**
 * One wire document (the `document` of a `:runQuery` response element, or `documentChange.document` of Listen: the same
 * shape) → a result document. null if the name is not a document name (`projects/{p}/databases/{db}/documents/{path}`).
 * The record of a 'Real-time results' run (realtimeRun.ts) uses this decision too, so that the same document is not
 * read differently depending on which way it came.
 */
export function queryRunDocumentOf(document: unknown): QueryRunDocument | null {
  if (document === null || typeof document !== 'object') {
    return null
  }

  const { name, fields, createTime, updateTime } = document as {
    name?: unknown
    fields?: unknown
    createTime?: unknown
    updateTime?: unknown
  }

  if (typeof name !== 'string' || !documentPathAfterName(name)) {
    return null
  }

  return {
    name,
    // A document with no fields at all has no `fields` key (proto3 JSON).
    fields:
      fields !== null && typeof fields === 'object' && !Array.isArray(fields)
        ? (fields as { [key: string]: ValueObj })
        : {},
    createTime: typeof createTime === 'string' && createTime !== '' ? createTime : null,
    updateTime: typeof updateTime === 'string' && updateTime !== '' ? updateTime : null,
  }
}

/**
 * A `:runQuery` response was received (the receiver in runQuery.ts calls this inside its own try). Runs with an empty
 * result are accepted too: 0 documents is a run.
 *
 * A response that arrives while the URL is not the query builder's is not recorded (we do not know what it answers).
 * The earlier record is left alone too: it is read only when the key matches, so a stale record is not drawn on another
 * screen.
 */
export function noteQueryRun(elements: readonly unknown[], url: URL, now: number = Date.now()): void {
  const key = queryRunKeyOf(url)

  if (key === null) {
    return
  }

  const documents: QueryRunDocument[] = []

  for (const element of elements) {
    const document = queryRunDocumentOf(
      element !== null && typeof element === 'object' ? (element as { document?: unknown }).document : null,
    )

    if (document !== null) {
      documents.push(document)
    }
  }

  latest = { id: nextId, key, documents, arrivedAt: now }
  nextId += 1
  notify()
}

/**
 * The last query builder run of this tab. null if there is none. The reading side compares `key` with the current URL.
 */
export function readLatestQueryRun(): QueryRun | null {
  return latest
}

/** The run record of the current URL. null if the key differs (another query, a COUNT, not the query builder). */
export function queryRunOf(url: URL): QueryRun | null {
  return latest !== null && latest.key === queryRunKeyOf(url) ? latest : null
}

/**
 * Discards the record. Called by the place that learns that the run on screen is no longer the recorded one (a
 * 'Real-time results' run has no `:runQuery`, so this record is not renewed, yet its URL key can equal that of the
 * earlier run).
 */
export function discardQueryRun(): void {
  if (latest === null) {
    return
  }

  latest = null
  notify()
}

/** Called when the record changes (a new run, a discard). Call the returned function to stop listening. */
export function subscribeQueryRun(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      // If one subscriber throws, the others must still be called, and the path that receives responses (runQuery.ts)
      // must not stop.
      console.log(e)
    }
  }
}

/** @internal For tests only. Not called at runtime. */
export function resetQueryRun(): void {
  latest = null
  nextId = 1
  listeners.clear()
}
