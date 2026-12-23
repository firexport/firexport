import { queryRunDocumentOf, queryRunKeyOf } from './queryRun'
import type { QueryRunDocument } from './queryRun'
import { readDatabasePrefix } from './util'

// A **'Real-time results' run** of the query builder (2026-12-15, the result chart; chart/ reads it).
//
// When a query is run with 'Real-time results', the console does not send `:runQuery` but adds the query to the Listen
// stream as one target (measured 2026-12-15, firexport-test `fx_bulk_1k`, limit 100). The target's query is exactly the
// query that was run (including the limit), and the whole result arrives as the documents of that target: the table
// merely shows them 50 at a time, and turning pages sends no request. A 'Results only' run adds no target (just one
// `:runQuery`, measured the same day). So a target added at a query builder URL belongs to a real-time run. Running
// again removes the old target and adds one with a new number. Merely switching the run mode to 'Results only' also
// removes the target (the table keeps its last result).
//
// We already receive the Listen responses: the document cache (saveData.tsx) and the read meter (readMeter.ts) read the
// same frames. This file works out from those frames **which documents each target contains**. The request (the
// target's query) is not read, and the bridge is not widened (the interceptor carries only the raw Listen responses).
// So which query a target belongs to is known from **the URL at the time the target was added**. The console changes
// the URL before it runs the query ("Is it the same run" in queryRun.ts).
//
// ## What the frames mean (ListenResponse, in the measured sequence)
//
//   targetChange ADD [t]          The target was added. If the URL at that time is not a query builder URL of that database (a scope target of the Panel view, for example), it is not counted
//   documentChange [t…] -[u…]     The document is in the targets t (with the new value if it changed) · it drops out of the targets u
//   documentDelete·Remove -[u…]   The document drops out of the targets u
//   targetChange RESET [t]        Discards all documents of t: the server sends them again from scratch
//   targetChange CURRENT [t]      t is consistent with the server
//   targetChange (no type) []     With a readTime, a **snapshot where all targets are consistent**: where the SDK updates the screen. Results are published only here
//   targetChange REMOVE [t]       The target was removed
//
// ## If the same query is run again: resuming
//
// The SDK adds the new target with the resume token it received from the previous target of the same query (measured:
// the request has a resumeToken and an expectedCount of 100). If the server can resume, it sends **only the documents
// that changed**, and if nothing changed it sends no documents at all (measured: just ADD · snapshot · CURRENT ·
// snapshot). If it cannot, it sends everything after a RESET (two of three times on the same day). So a new target
// starts from **the last consistent documents of the previous target with the same URL key**, and a RESET empties it.
// If a removed target number is added again (the SDK compared the counts, found them wrong and listens again from
// scratch), it starts empty; if a number that was not removed is added again (the stream was reopened), it keeps the
// documents it has. If the previous target was removed without ever becoming consistent (the query was run again right
// away), the new one starts from the documents that target had started from.
//
// Until the new target publishes its first version, the last version of the previous target is returned
// (`realtimeRunOf`): it is a result of the same query, and the button and the chart do not detach and reattach in the
// meantime.
//
// What was taken over can be wrong (a run whose previous target we did not see, or a result the SDK received from
// scratch after dropping the token). So the chart is drawn only once the result count matches the result count of the
// console's table (chart/source.ts).
//
// ## What is published: one run, many versions
//
// One target is one run (`id`, which goes up by one in this tab; the same number added again to correct the count is
// the same run). When the result changes, it is a new version of the same run (`version`). Versions are made only at
// the consistent snapshots above; half-changed results in between are not published. If the same documents (name and
// both times) merely arrived again (all of them after a RESET), it is not a new version. Versions come at most once per
// second per run (`REDRAW_MS`): the first at once, later ones when the second is up, with the last consistent result.
//
// The result documents are in name order; they do not follow the order of the console's table (the query's sort). The
// chart does not draw by row order (sorting is by axis and by value).
//
// It holds its own documents instead of reading the document cache (store.ts): the cache accumulates per database and
// is mixed with the responses of runQuery (the same reason as in queryRun.ts). It holds only the results of targets
// added at a query builder URL.
//
// The functions in this file do not throw. The messages come from a listener without an origin check, so elements with
// the wrong shape are skipped.

export type RealtimeRun = {
  /** One run: goes up by one each time the console adds a new target. The versions of one run have the same `id`. */
  id: number
  /** The URL key at the time the target was added (`queryRunKeyOf` in queryRun.ts). */
  key: string
  /** The version within the run: goes up by one each time the result changes (the first version is 1). */
  version: number
  /** The whole result of this version, in document name order. `[]` for 0 documents. */
  documents: QueryRunDocument[]
  /**
   * When this version was made (`Date.now()`): the first result or the last changed one. This is the 'updated at 14:05'
   * of the basis line.
   */
  updatedAt: number
}

/** The minimum interval between versions of the same run (ms). */
export const REDRAW_MS = 1_000

/**
 * How many URL keys are remembered per database, so that the results of removed targets (the starting point for
 * resuming) do not pile up forever. Beyond this, the oldest removed targets are dropped first.
 */
const MAX_KEYS = 8

type Target = {
  targetId: number
  key: string
  /** The run: `RealtimeRun.id`. */
  run: number
  /**
   * The documents with everything received so far applied (name → document). Between snapshots it can be half changed.
   */
  documents: Map<string, QueryRunDocument>
  /**
   * The documents at the last consistent snapshot: versions and resuming use this. null if it has never been
   * consistent. Not modified after it is made.
   */
  stable: Map<string, QueryRunDocument> | null
  /**
   * The documents taken over as the starting point: if this target is removed before it becomes consistent, the next
   * target starts from here. null if it started empty.
   */
  base: Map<string, QueryRunDocument> | null
  isCurrent: boolean
  /** The documents may have changed since the last snapshot. */
  isDirty: boolean
  isRemoved: boolean
  /** The published version. null if there is none yet. */
  published: RealtimeRun | null
  /**
   * The version that stands in until the first version is published: the last version of the previous target with the
   * same URL key. null once the first version is published.
   */
  fallback: RealtimeRun | null
  /** When the version was published (`performance.now()`). */
  publishedAt: number
  /** A version is waiting to be published when the second is up. */
  timer: ReturnType<typeof setTimeout> | null
}

type DatabaseState = {
  /** The targets currently added (number → target). Only targets that are counted. */
  active: Map<number, Target>
  /**
   * The last target added per URL key (still there or removed): what the screen reads, and the starting point for
   * resuming. Insertion order is age order.
   */
  byKey: Map<string, Target>
}

const databases = new Map<string, DatabaseState>()
let nextRun = 1

const listeners = new Set<() => void>()

/**
 * The database of the stream (`projects/{p}/databases/{db}`): the interceptor reads it from the Listen URL and sends it
 * along (firestore.interceptor.ts).
 */
const DATABASE_NAME = /^projects\/[^/]+\/databases\/[^/]+$/

/**
 * Listen frames were received (saveData.tsx calls this inside its own try, with the same frames as the document cache).
 * `database` is the database of that stream, and `url` is the URL of the current page, from which the URL key at the
 * time a target is added is recorded. Without it, the page's URL is read when a target is added.
 */
export function noteRealtimeFrames(tuplesList: readonly unknown[], database: unknown, url?: URL): void {
  if (typeof database !== 'string' || !DATABASE_NAME.test(database)) {
    return
  }

  for (const tuples of tuplesList) {
    if (!Array.isArray(tuples)) {
      continue
    }

    for (const tuple of tuples) {
      const payload = Array.isArray(tuple) && Array.isArray(tuple[1]) ? (tuple[1] as unknown[])[0] : undefined

      if (payload === null || typeof payload !== 'object') {
        continue
      }

      try {
        notePayload(database, payload as Payload, url)
      } catch (e) {
        // One element does not block the rest.
        console.log(e)
      }
    }
  }
}

type Payload = {
  targetChange?: { targetChangeType?: unknown; targetIds?: unknown; readTime?: unknown }
  documentChange?: { document?: unknown; targetIds?: unknown; removedTargetIds?: unknown }
  documentDelete?: { document?: unknown; removedTargetIds?: unknown }
  documentRemove?: { document?: unknown; removedTargetIds?: unknown }
}

function notePayload(database: string, payload: Payload, url: URL | undefined): void {
  if (payload.targetChange) {
    const { targetChangeType, targetIds, readTime } = payload.targetChange
    const ids = idsOf(targetIds)

    switch (targetChangeType ?? 'NO_CHANGE') {
      case 'ADD':
        for (const id of ids) {
          addTarget(database, id, url)
        }
        break
      case 'REMOVE':
        for (const id of ids) {
          removeTarget(database, id)
        }
        break
      case 'CURRENT':
        for (const id of ids) {
          const target = activeTarget(database, id)

          if (target) {
            target.isCurrent = true
          }
        }
        break
      case 'RESET':
        for (const id of ids) {
          const target = activeTarget(database, id)

          if (target) {
            target.documents = new Map()
            target.isCurrent = false
            target.isDirty = true
          }
        }
        break
      case 'NO_CHANGE':
        // Only one without a target and with a time is a "snapshot where all targets are consistent".
        if (ids.length === 0 && typeof readTime === 'string' && readTime !== '') {
          snapshot(database)
        }
        break
      default:
        break
    }

    return
  }

  if (payload.documentChange) {
    const { document, targetIds, removedTargetIds } = payload.documentChange
    const runDocument = queryRunDocumentOf(document)

    if (runDocument === null) {
      return
    }

    for (const id of idsOf(targetIds)) {
      const target = activeTarget(database, id)

      if (target) {
        target.documents.set(runDocument.name, runDocument)
        target.isDirty = true
      }
    }

    leave(database, runDocument.name, removedTargetIds)
    return
  }

  const gone = payload.documentDelete ?? payload.documentRemove

  if (gone && typeof gone.document === 'string') {
    leave(database, gone.document, gone.removedTargetIds)
  }
}

/** The document dropped out of those targets. */
function leave(database: string, name: string, removedTargetIds: unknown): void {
  for (const id of idsOf(removedTargetIds)) {
    const target = activeTarget(database, id)

    if (target?.documents.delete(name)) {
      target.isDirty = true
    }
  }
}

/**
 * The target numbers of proto3 JSON: accepts only numbers (including an int32 that arrives as text). `[]` if there are
 * none.
 */
function idsOf(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return []
  }

  const ids: number[] = []

  for (const item of value) {
    const id = typeof item === 'string' && /^\d+$/.test(item) ? Number(item) : item

    if (typeof id === 'number' && Number.isSafeInteger(id)) {
      ids.push(id)
    }
  }

  return ids
}

function stateOf(database: string): DatabaseState {
  let state = databases.get(database)

  if (state === undefined) {
    state = { active: new Map(), byKey: new Map() }
    databases.set(database, state)
  }

  return state
}

function activeTarget(database: string, id: number): Target | undefined {
  return databases.get(database)?.active.get(id)
}

/** The URL of the current page. null where there is no page (the node environment of tests). */
function pageUrl(): URL | null {
  return typeof location === 'undefined' ? null : new URL(location.href)
}

/** The run key if that URL is a query builder URL of that database. Otherwise null. */
function keyOf(url: URL, database: string): string | null {
  return readDatabasePrefix(url) === database ? queryRunKeyOf(url) : null
}

function addTarget(database: string, id: number, url: URL | undefined): void {
  const state = stateOf(database)
  const existing = state.active.get(id)

  if (existing) {
    // The stream was reopened and the same target was added again: the documents it holds stay, and no version is
    // published until it is consistent with the server again.
    existing.isCurrent = false
    return
  }

  const at = url ?? pageUrl()
  const key = at === null ? null : keyOf(at, database)

  if (key === null) {
    return
  }

  const previous = state.byKey.get(key)
  // A removed number was added again: the SDK is listening again from scratch. It is the same run and starts empty. The
  // published version stands until a new snapshot.
  const isRelisten = previous?.isRemoved === true && previous.targetId === id
  // The last consistent documents of the previous target, or, if it was never consistent, the documents that target
  // started from.
  const inherited = previous === undefined ? null : (previous.stable ?? previous.base)

  const target: Target = {
    targetId: id,
    key,
    run: isRelisten ? previous.run : nextRun++,
    documents: isRelisten || inherited === null ? new Map() : new Map(inherited),
    stable: null,
    base: inherited,
    isCurrent: false,
    isDirty: true,
    isRemoved: false,
    published: isRelisten ? previous.published : null,
    fallback: isRelisten || previous === undefined ? null : (previous.published ?? previous.fallback),
    publishedAt: isRelisten ? previous.publishedAt : 0,
    timer: null,
  }

  if (previous?.timer) {
    clearTimeout(previous.timer)
    previous.timer = null
  }

  state.active.set(id, target)
  // Renews the insertion order, so that the oldest key comes first.
  state.byKey.delete(key)
  state.byKey.set(key, target)

  for (const [oldKey, old] of state.byKey) {
    if (state.byKey.size <= MAX_KEYS) {
      break
    }

    if (old.isRemoved) {
      if (old.timer !== null) {
        clearTimeout(old.timer)
        old.timer = null
      }

      state.byKey.delete(oldKey)
    }
  }
}

function removeTarget(database: string, id: number): void {
  const state = databases.get(database)
  const target = state?.active.get(id)

  if (!state || !target) {
    return
  }

  state.active.delete(id)
  target.isRemoved = true
}

/**
 * A snapshot where all targets are consistent: records the result of the consistent targets that changed, and publishes
 * a version.
 */
function snapshot(database: string): void {
  const state = databases.get(database)

  if (!state) {
    return
  }

  for (const target of state.active.values()) {
    if (!target.isCurrent || !target.isDirty) {
      continue
    }

    target.isDirty = false
    target.stable = new Map(target.documents)

    if (target.published !== null && isSame(target.stable, target.published.documents)) {
      continue
    }

    schedule(target)
  }
}

/**
 * Whether the consistent result equals the published version, by name and both times. When a value changes, the update
 * time changes.
 */
function isSame(documents: Map<string, QueryRunDocument>, published: readonly QueryRunDocument[]): boolean {
  if (documents.size !== published.length) {
    return false
  }

  for (const before of published) {
    const after = documents.get(before.name)

    if (after === undefined || after.updateTime !== before.updateTime || after.createTime !== before.createTime) {
      return false
    }
  }

  return true
}

function schedule(target: Target): void {
  if (target.timer !== null) {
    // A version is waiting: it will publish whatever the last consistent result is by then.
    return
  }

  const waited = performance.now() - target.publishedAt

  if (target.published === null || waited >= REDRAW_MS) {
    publish(target)
    return
  }

  target.timer = setTimeout(() => {
    target.timer = null

    try {
      publish(target)
    } catch (e) {
      console.log(e)
    }
  }, REDRAW_MS - waited)
}

function publish(target: Target): void {
  const stable = target.stable

  if (stable === null || (target.published !== null && isSame(stable, target.published.documents))) {
    return
  }

  target.published = {
    id: target.run,
    key: target.key,
    version: (target.published?.version ?? 0) + 1,
    documents: [...stable.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    updatedAt: Date.now(),
  }
  target.fallback = null
  target.publishedAt = performance.now()
  notify()
}

/**
 * The 'Real-time results' run of the current URL: the last version of the last target added in that database under that
 * URL key (even if it was removed, since the table keeps its last result). If that target has not published its first
 * version yet, it is the last version of the previous target ("If the same query is run again" in the header comment).
 * null if the URL is not a query builder URL, no target was added under that key, or there is no version. Whether the
 * screen shows a real-time run is up to the caller (chart/gate.tsx).
 */
export function realtimeRunOf(url: URL): RealtimeRun | null {
  try {
    const database = readDatabasePrefix(url)
    const key = database === null ? null : keyOf(url, database)

    if (database === null || key === null) {
      return null
    }

    const target = databases.get(database)?.byKey.get(key)

    return target?.published ?? target?.fallback ?? null
  } catch (e) {
    console.log(e)

    return null
  }
}

/** Called when a version is published. Call the returned function to stop listening. */
export function subscribeRealtimeRuns(listener: () => void): () => void {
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
      // If one subscriber throws, the others must still be called, and the path that receives frames (saveData) must
      // not stop.
      console.log(e)
    }
  }
}

/** @internal For tests only. Not called at runtime. */
export function resetRealtimeRuns(): void {
  for (const state of databases.values()) {
    for (const target of state.byKey.values()) {
      if (target.timer !== null) {
        clearTimeout(target.timer)
      }
    }
  }

  databases.clear()
  nextRun = 1
  listeners.clear()
}
