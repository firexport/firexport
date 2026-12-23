import type { SaveData } from '../type'
import { observeGoogleApi } from '../../../utils/googleApi'
import type { GoogleApiCall } from '../../../utils/googleApi'
import type { ProjectAccess } from '../../../utils/googleProject'
import {
  DATABASE_LEVEL,
  MINUTE_SLOT,
  READ_METER_BYTE_BUDGET,
  READ_METER_COARSE_MS,
  READ_METER_COLLECTION_LIMIT,
  READ_METER_COLLECTION_PATH_LIMIT,
  READ_METER_DATABASE_LIMIT,
  READ_METER_DATABASE_NAME_LIMIT,
  READ_METER_RETENTION_MS,
  READ_METER_SESSION_BYTE_LIMIT,
  READ_METER_SESSION_LIMIT,
  READ_METER_TIMELINE_LIMIT,
  READ_METER_TRIMMED_KEY,
  SOURCE_KIND,
  isReadMeterKey,
  minuteOf,
  projectOfDatabase,
  readMeterKey,
  toReadMeterSession,
  wildcardCollectionPath,
} from '../../../utils/readMeter'
import type { ReadCounts, ReadMeterSession, ReadMinute, ReadSource } from '../../../utils/readMeter'
import { aggregationReads } from './aggregationReads'

// The **counting side** of the read meter (2026-09-26). The stored shape is in `utils/readMeter.ts`.
//
// Since 2026-12-11 it is called 'Console usage' on screen, and it counts not only reads but also the console's writes
// and deletes, and the Firestore calls that Firexport makes with the Google account (header comment of
// utils/readMeter.ts, "Console usage"). For the console's writes and deletes and the reads before a write, the
// interceptor looks at the request and sends only the count (saveReadMeterRead). Firexport's calls are counted by
// observing `requestGoogleApi` of utils/googleApi.ts (noteGoogleApiCall).
//
// It counts the Firestore reads that the console in this tab received, by the billing rules, and writes them as one
// session to this device's `storage.local`. It sends them nowhere. Since 2026-09-28 it runs for everyone and everyone
// can view it (for the two days before that, only viewing was paid).
//
// **Since 2026-12-13, only the active project is counted for Free users** (header comment of utils/readMeter.ts, "Free:
// the active project only"). The decision comes from the console tab's active project decision (plan/projectPlan.ts),
// asked **for the project of the counted database**; the entry point (index.ts) passes it to `startReadMeter`
// (`ProjectGate`). For a database of a blocked project, nothing is recorded: no counts, no live updates, no watching
// count (`canRecordDatabase`). When the decision changes (the active project was changed in the popup, or a pass
// ended), that database is removed from memory and the stored session of this tab is brought in line; if nothing is
// left, the key is deleted (`writeNow`). Even if the deleting side (`clearReadMeterSessions` of the background)
// interleaves with this tab's writes, the write this tab makes after hearing the decision is the last one. While the
// decision is not known yet (still being read), it counts but does not write, so that the counts of a blocked project
// are never stored, not even briefly. If the decision could not be read (`unknown`), nothing is blocked (the rule of
// that decision). Without a gate (tests), everything is counted as before.
//
// ## What counts as 1: measured 2026-09-26 (`firexport-test`, Chrome 153, Korean console, dark)
//
// Opening `fx_types` (23 documents) in the Panel view made the console fetch one document ID list (23) and open four
// targets in Listen: 1010 (5 for the preview) and 1012 (1 document), both soon REMOVEd, and 1014 (all 23) and 1016 (the
// 1 automatically selected document, `t01_string`). Together that is 30 `documentChange`s. Cloud Monitoring's
// `read_ops_count` for that minute was **53 = 23 (ID list) + 30 (documentChange)**. So one documentChange (per target)
// is 1 read, and an ID list is 1 read per returned document.
//
// The rest follows the official billing documentation (read the same day): a query without results is also at least 1;
// a real-time query is 1 every time a document enters the result or changes (also when it leaves the result because it
// changed; see "Documents missing from the result" below); a "query other than a document read", such as a list of
// collection IDs, is 1. The documentation itself says that the usage dashboard counts `:listCollectionIds` per returned
// ID (in the measurement too, that request was 0 on the dashboard for a document without subcollections). Here we
// follow **the rules of the bill**.
//
// **These counts are estimates.** The bill cannot tell the console's reads from the app's (billing FAQ). The counts
// here are of what the console in this tab received, not values charged by Google. There are two exceptions. For the
// Enterprise query editor, `explainStats` in the response states the exact read units of that run (readUnitsOfChunks in
// aggregationReads.ts). For `:runQuery` of the query builder, `explainMetrics` in the response states the billed read
// count (readOperationsOf in aggregationReads.ts; see "The query builder's runQuery" below).
//
// ## The query builder's runQuery: measured 2026-10-20 (`bigcoll` of `firexport-test`, 66 rows, LIMIT 100, Chrome 155,
// compared with Cloud Monitoring)
//
// The query builder fetches the same query through Listen (a limit 50 target) and through `POST …/documents:runQuery`
// (the limit as is, `explainOptions.analyze`). `read_ops_count` for a newly opened tab was **170 = Listen 50 + runQuery
// 66 + 22 IDs of the root list + 32 kinds** all three times, so the first 50 rows are billed both ways. That is why the
// overlap is not subtracted. 'Run query' sent only runQuery again and the metric was 66, the same as `readOperations`
// in the response. For an empty result the response stated `readOperations` 1 (`min_query_cost` 1) and the metric was
// 0. Here we follow the server's billed value and the billing documentation (at least 1 per query).
//
// ## Documents missing from the result: 1 if it left because it changed, 0 if it was deleted (measured 2026-12-11,
// `firexport-test`, compared with Cloud Monitoring)
//
// The billing documentation "Listening to query results" says that besides 1 every time a document enters the result or
// changes, it is **also 1 when a document leaves the result because it changed**, and 0 for a deleted document. Until
// then, every document that left was counted as 0 here. The Listen response (google.firestore.v1 `ListenResponse`)
// tells three cases apart.
// - `removedTargetIds` of `documentChange`: the proto describes them as "targets that no longer match this document",
//   and the frame carries the document's **new value**. It left because it changed → 1 per such target (the same
//   per-target choice as for `targetIds`). 0 while resyncing; after CURRENT it also goes into `liveUpdates`.
// - `documentDelete`: it was deleted → 0.
// - `documentRemove`: "it left the view of the target". The proto says it comes **instead of** `documentDelete` or
//   `documentChange` when the server cannot send the new value, so the frame alone does not tell whether the document
//   changed or was deleted. It is left at 0 (see "Choices not measured" below).
//
// What was measured (test/fixtures/listen-channel/leave.json): when `state == "in"` is applied with the console's
// filter card in the Panel view, the console holds that query as a Listen target without a limit. When documents were
// edited elsewhere, a change that stays in the result came as `targetIds`, a change that leaves it came as a
// documentChange with `removedTargetIds` and the new value, and a deletion came as `documentDelete`. `documentRemove`
// did not come. Repeated 50 at a time, `read_ops_count` was **50 for changes that stay, 50 for changes that leave, 0
// for deletions**. With the same filter in the query builder, the filtered query went only through runQuery and the
// Listen target had no filter (limit 50, REMOVEd soon after CURRENT), so there a document that leaves does not come
// through Listen.
//
// ## Choices not measured: look here first if the counts are wrong
//
// - If one documentChange is on **several targets**, it counts once per target. This was never seen for real: the first
//   result always had one target.
// - `documentRemove` is 0 ("Documents missing from the result" above). If a document that left because it changed comes
//   this way, we count too few; if it counted as 1, deleted documents that come this way would be counted too many. It
//   was never received from the console (both the changed ones and the deleted ones came as other frames).
// - A target that became CURRENT without documents is at least 1 (the rule of the documentation). If a stream that
//   dropped and reconnected ADDs the same target again with a resume token and becomes CURRENT with nothing changed,
//   that also counts as 1. Whether that is billed is not known.
//
// ## RESET is not billed: measured 2026-09-26
//
// When `bigcoll` (60 documents, limit 100) was opened in the query builder by SPA navigation, target 1002 went ADD → 60
// → CURRENT → **RESET → the same 60 → CURRENT** (120 documentChanges). `read_ops_count` for the same minute was **108 =
// 60 + 19 (IDs returned by the top-level `:listCollectionIds`) + 29 (kinds returned by the `__kind__` query)**; the 60
// subcollection checks, one per row, returned 0 IDs and so were 0. The 60 that came again after RESET were not charged.
// So documents that arrive between a RESET and the next CURRENT of that target are not counted. The capture fixtures
// (2026-08-24) have the same shape four times (in `bigcoll` the 60 came twice more after RESET). If a document that
// really changed is mixed in there, we count too few; the two cannot be told apart.
//
// ## Target ID already exists: measured 2026-10-20 (`bigcoll` LIMIT 100, test/fixtures/run-query/bigcoll.json)
//
// The query builder sends the same addTarget (1002) twice (`ofs` 0 and 1), and after ADD 1002 the server sends a
// **REMOVE 1002 that carries `cause: { code: 6, message: "Target ID already exists: 1002" }`**. That REMOVE rejects the
// second request; it does not close the target. Right after it, 50 documents, CURRENT, RESET, the same 50 and CURRENT
// come for the same 1002, and the metric charged those 50 too. So that REMOVE does not make us forget the target. It
// used to. When documents came, the target was created again as 'a target whose ADD was not seen' and the count was
// right, but for a query without results CURRENT could not find the target, so the minimum of 1 was not counted and the
// target was missing from `watching`. A REMOVE with another `cause` (permissions, for example) still closes the target.
// Whether this explains the `watching` 0 stored by real tabs could not be measured.
//
// ## Is the same Listen tuple counted twice? An answer worked out from the code (2026-09-26, not tested by really
// cutting a connection)
//
// The code has no path that counts twice. So there is no deduplication by array number (`seq`).
// - One request comes through one path only. The fetch patch (interceptor/index.ts) `clone()`s the response and reads
//   our copy, and the XHR patch calls once on `loadend`. No request goes through both patches: even when the Firestore
//   SDK emulates XHR on top of fetch, that is not an `XMLHttpRequest`, so only the fetch patch sees it. If the script
//   is injected twice, the `isModifiedByFirexport` guard still leaves one interceptor.
// - When WebChannel continues a long-polling response in a new request, the server sends only the arrays after the
//   `AID` in the URL (the last array number that the client **received and processed**). The unit the client processes
//   (a length-prefixed chunk that has fully arrived) and the unit in which saveData cuts out frames are the same, and
//   both look at the same bytes (the clone). So an array that the client received does not come again, and one that it
//   did not receive was not counted by us either.
// - There is an error in the other direction: **we count too few.** If a response breaks off in the middle of a chunk,
//   saveData keeps the whole buffer that does not end in `]]]` as its tail and drops it on the end signal. If that
//   buffer held a chunk that had fully arrived, the client processed it (the AID moves on) and we did not count it. If
//   a Listen over XHR breaks off (status 0), none of it is counted. Both belong to the parsing in saveData, so they are
//   not fixed here.
// - To filter duplicates, the interceptor would have to send the channel's `SID` over the bridge as well. That widens
//   the bridge, which is a security-relevant change, and there is no duplicate to prevent. When the SDK opens a new
//   stream and ADDs the same target again with a resume token, that is not a duplicate: the server really sent those
//   documents again (counting the minimum of 1 when it becomes CURRENT with nothing changed is the choice described
//   above).

/**
 * Writes after this much quiet following a read. 60 rows in the query builder mean 60 `:listCollectionIds`, so writing
 * on every read would mean 60 writes.
 */
const WRITE_DEBOUNCE_MS = 1_000

/**
 * Writes after this much time even if reads never stop, so that an open extension page does not show old counts for too
 * long.
 */
const WRITE_MAX_WAIT_MS = 5_000

const DATABASE_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+$/

/**
 * gRPC `ALREADY_EXISTS`. When a Listen REMOVE carries this `cause`, the target was not closed (header comment, "Target
 * ID already exists").
 */
const ALREADY_EXISTS = 6

/**
 * The shape (`__.*__`) that Firestore does not accept as a collection or document ID. It cannot appear in a real
 * request, so a path that contains it is forged.
 */
const RESERVED_ID_PATTERN = /^__.*__$/s

/**
 * The database and what follows `documents/` in a wire name. Of the same family as DOCUMENT_NAME_PATTERN in saveData
 * and documentList (down to the `s` flag).
 */
const RESOURCE_NAME_PATTERN = /^(projects\/[^/]+\/databases\/[^/]+)\/documents\/(.+)$/s

/**
 * Where the target state is kept when the database of a Listen stream is unknown. Since the interceptor started sending
 * the `database` from the URL, this should not happen. Targets here do not go into `watching`, and the minimum of 1 for
 * a query that ended without documents is not counted either, because there is nowhere to record it.
 */
const UNKNOWN_STREAM = ''

type TargetState = {
  /**
   * Whether the first result has fully arrived (CURRENT). A documentChange after that is a change made while watching
   * (`liveUpdates`).
   */
  current: boolean
  /**
   * The number of documentChanges this target received (including documents that left because they changed). If it is 0
   * at CURRENT, the query has no results.
   */
  docs: number
  /**
   * RESET was received and CURRENT has not come yet. The documents arriving now are ones the server is **sending
   * again**, so they are not counted (measured 2026-09-26, header comment, "RESET is not billed").
   */
  resyncing: boolean
}

/**
 * Per stream (database), target ID → state. The console's SDK assigns increasing target IDs and does not reuse them
 * (1010, 1012 …).
 */
const targetsByStream = new Map<string, Map<number, TargetState>>()

const sessionId = makeSessionId()
const startedAt = Date.now()

const session: ReadMeterSession = {
  v: 1,
  id: sessionId,
  startedAt,
  updatedAt: startedAt,
  closedAt: null,
  lastDatabase: null,
  counts: {},
  liveUpdates: {},
  watching: {},
  timeline: {},
}

/**
 * Whether anything has been counted yet. Nothing is written before that, so that tabs without reads do not pile up
 * empty records.
 */
let hasCounted = false

/**
 * Whether writing stopped because the session went over the size limit (READ_METER_SESSION_BYTE_LIMIT). Kept so that it
 * logs only once.
 */
let isOverSizeLimit = false

/** Whether anything changed since the last write. */
let isDirty = false

let writeTimer: ReturnType<typeof setTimeout> | null = null

/** When the first still unwritten change happened. The maximum wait (WRITE_MAX_WAIT_MS) is measured from here. */
let pendingSince: number | null = null

let isStarted = false

/**
 * The console tab's active project decision (2026-12-13, see the header comment). `accessOf` gives the decision for a
 * project (`projectAccessFor` in plan/projectPlan.ts; null means it is still being read), and `subscribe` calls back
 * when the decision changes (`subscribeProjectPlan`).
 */
export type ProjectGate = {
  accessOf: (projectId: string) => ProjectAccess | 'unknown' | null
  subscribe: (listener: () => void) => () => void
}

/** If there is none (tests), everything is counted. */
let projectGate: ProjectGate | null = null

/** The session ID of this tab (content script). Passed to the background when the extension page is opened. */
export function currentReadMeterSessionId(): string {
  return sessionId
}

/**
 * Writes the collected counts to `storage.local` now. Called right before the extension page is opened, so that the
 * page reads the latest counts. If nothing was counted, it writes nothing (the page shows this session as "nothing
 * yet"). Resolves only when the write is done. **Does not throw.**
 */
export async function flushReadMeter(): Promise<void> {
  try {
    await writeNow()
  } catch (e) {
    console.log(e)
  }
}

/**
 * Called once when the content script starts. Deletes old sessions and sets up the last write for when the tab is left
 * or hidden. Runs once even if called twice. `gate` is the active project decision (2026-12-13, see the header
 * comment): when the decision changes, it removes what has to be removed and makes the postponed write.
 *
 * The browser does not wait for a write in `pagehide`, so it also writes when the tab is hidden (`visibilitychange` →
 * hidden). Someone who closes a tab has almost always switched to another tab or covered the window before that.
 */
export function startReadMeter(gate?: ProjectGate): void {
  if (isStarted) {
    return
  }

  isStarted = true

  try {
    if (gate) {
      projectGate = gate
      gate.subscribe(onProjectPlanChanged)
    }

    pruneReadMeterSessions().catch((e) => console.log(e))

    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('visibilitychange', onVisibilityChange)

    // The Firestore calls this tab makes with the Google account (2026-12-11). It never stops listening: the session
    // lives as long as this content script.
    observeGoogleApi(noteGoogleApiCall)
  } catch (e) {
    console.log(e)
  }
}

/**
 * The frames (lists of tuples) that saveData cut out of a Listen response, and the database of that stream. One frame
 * is an array of `[seq, [payload]]` tuples, the same shape that saveData reads.
 *
 * - `targetChange` ADD → starts that target from the beginning. RESET → resyncing (documents that arrive until the next
 *   CURRENT are not counted; they were not billed, see the header comment). CURRENT → 1 if no document came at all (the
 *   minimum for a query without results; the response does not say which collection, so it goes to `DATABASE_LEVEL`; a
 *   CURRENT after RESET is excluded because it is not a new query). REMOVE → forgets the target, except that it stays
 *   when `cause` is ALREADY_EXISTS (that rejects a second addTarget with the same ID, see the header comment). One
 *   without a type or a target (a global NO_CHANGE) is only looked at.
 * - `documentChange` → 1 for each target that is not resyncing, both the `targetIds` that the document entered or
 *   changed in and the `removedTargetIds` whose result it left because it changed (header comment, "Documents missing
 *   from the result"). If the target is CURRENT, 1 also goes into `liveUpdates`.
 * - `documentDelete` (deleted), `documentRemove` (changed or deleted cannot be told apart, see the header comment),
 *   `filter` and `noop` → 0.
 */
export function noteListenFrames(tuplesList: unknown[], database: string | null): void {
  try {
    const streamDatabase = typeof database === 'string' && DATABASE_NAME_PATTERN.test(database) ? database : null
    const targets = targetsOf(streamDatabase ?? UNKNOWN_STREAM)

    for (const tuples of tuplesList) {
      if (!Array.isArray(tuples)) {
        continue
      }

      for (const tuple of tuples) {
        const payload = Array.isArray(tuple) && Array.isArray(tuple[1]) ? tuple[1][0] : undefined

        if (payload === null || typeof payload !== 'object') {
          continue
        }

        if ('targetChange' in payload) {
          noteTargetChange(payload.targetChange, targets, streamDatabase)
        } else if ('documentChange' in payload) {
          noteDocumentChange(payload.documentChange, targets, streamDatabase)
        }
      }
    }

    if (
      streamDatabase !== null &&
      canRecordDatabase(streamDatabase) &&
      (session.watching[streamDatabase] ?? 0) !== targets.size
    ) {
      session.watching[streamDatabase] = targets.size
      markDirty()
    }
  } catch (e) {
    console.log(e)
  }
}

/**
 * One response with the document ID list of the Panel view. `collectionName` is the wire name
 * (`projects/{p}/databases/{db}/documents/{collection}`).
 */
export function noteDocumentList(collectionName: string, documentCount: number): void {
  try {
    const location = locationOf(collectionName)

    if (location === null) {
      return
    }

    // Even when only IDs come back without values, it is 1 per returned document (measured, see the header comment). An
    // empty list is still one query, so it is at least 1.
    const returned = Number.isSafeInteger(documentCount) && documentCount > 0 ? documentCount : 0

    record(location.database, location.path, 'document_list', Math.max(1, returned))
  } catch (e) {
    console.log(e)
  }
}

/**
 * One `:runQuery` response of the query builder (2026-10-20, runQuery.ts). `documentNames` are the wire names of the
 * documents the response returned, `readOperations` is `explainMetrics.executionStats.readOperations` of the response
 * (null if it could not be read), and `fallbackDatabase` is the database to record under when there are no documents
 * (the one in the console URL; the response of an empty result does not name a database).
 *
 * The count is exactly the `readOperations` stated by the server. The Query Explain document describes that field as
 * "all billed reads", and analyze charges nothing beyond the price of the query. Without it (if the console dropped
 * analyze), the billing rules apply: 1 per returned document, at least 1. As for the breakdown, each document puts 1
 * into its own collection. The rest (the minimum of 1 for an empty result, reads of index entries) goes to that
 * collection if all documents are of one collection, and to the database level otherwise. The total is always that
 * count.
 *
 * **Is this counted twice together with Listen?** The first 50 rows of the query builder also come through Listen (a
 * limit 50 target), but on the server these are two queries and both are billed (measured, header comment, "The query
 * builder's runQuery": the metric for a new tab, 170 = 50 + 66 + list and kinds). So nothing is filtered out.
 */
export function noteRunQuery(
  documentNames: readonly string[],
  readOperations: number | null,
  fallbackDatabase: string | null,
): void {
  try {
    // Database → collection → number of returned documents. A real response always has one database (the request path
    // decides it).
    const returned = new Map<string, Map<string, number>>()
    let documents = 0

    for (const name of documentNames) {
      const location = locationOf(name)

      if (location === null) {
        continue
      }

      const collection = location.path.slice(0, Math.max(0, location.path.lastIndexOf('/')))
      let byCollection = returned.get(location.database)

      if (!byCollection) {
        byCollection = new Map()
        returned.set(location.database, byCollection)
      }

      byCollection.set(collection, (byCollection.get(collection) ?? 0) + 1)
      documents += 1
    }

    const total =
      readOperations !== null && Number.isSafeInteger(readOperations) && readOperations >= 0
        ? readOperations
        : Math.max(1, documents)

    let left = total

    for (const [database, byCollection] of returned) {
      for (const [collection, count] of byCollection) {
        const amount = Math.min(count, left)

        record(database, collection, 'run_query', amount)
        left -= amount
      }
    }

    if (left <= 0) {
      return
    }

    // Where the rest goes. Without documents it is the database of the console URL, and if that is unknown too, there
    // is nowhere to record it (the same as UNKNOWN_STREAM for Listen).
    const [first] = returned
    const database =
      first?.[0] ??
      (typeof fallbackDatabase === 'string' && DATABASE_NAME_PATTERN.test(fallbackDatabase) ? fallbackDatabase : null)

    if (database === null) {
      return
    }

    const onlyCollection = returned.size === 1 && first?.[1].size === 1 ? [...first[1].keys()][0] : undefined

    record(database, onlyCollection ?? DATABASE_LEVEL, 'run_query', left)
  } catch (e) {
    console.log(e)
  }
}

/**
 * One run of the Enterprise query editor. `readUnits` is the value stated by explainStats in the response, or null if
 * it could not be read.
 */
export function notePipelineRun(database: string, readUnits: number | null): void {
  try {
    if (readUnits === null || !DATABASE_NAME_PATTERN.test(database)) {
      return
    }

    // A run is not tied to one collection (a pipeline that starts with `database()`, several stages), so it goes to the
    // level of the whole database.
    record(database, DATABASE_LEVEL, 'pipeline', Number.isSafeInteger(readUnits) && readUnits > 0 ? readUnits : 0)
  } catch (e) {
    console.log(e)
  }
}

/**
 * The sources for which the interceptor only reports a count (postMeterRead in firestore.interceptor.ts). On 2026-09-26
 * there were only the first two (`:listCollectionIds` and the Datastore `__kind__` query). COUNT of the query builder
 * (`run_query`) and the console's reads before a write, writes and deletes were added on 2026-12-11, and the field mask
 * query of the Panel view's filter card (`panel_filter`) on 2026-12-12.
 */
const INTERCEPTED_SOURCES: ReadonlySet<ReadSource> = new Set<ReadSource>([
  'collection_list',
  'kind_query',
  'run_query',
  'panel_filter',
  'write_check',
  'write',
  'delete',
])

/**
 * The limit on the count that one message can carry. Counts of real requests are far smaller: a write request has up to
 * 500 writes, a list of subdocuments has 300 per page, and COUNT is 1 per 1000. This is a backstop that keeps one
 * forged message from inflating the counts without end.
 */
const INTERCEPTED_COUNT_LIMIT = 100_000

/**
 * A `firestoreMeterRead` message of the interceptor: one source, a database, a collection path and a count
 * (`firestoreMeterCount`; 1 if absent, because the two sources of 2026-09-26 were 1 per request and sent no count). The
 * message keys are named after the time when only reads were counted; writes and deletes also come under this key.
 *
 * This listener has no origin check. So it accepts only a narrow shape and otherwise **returns silently**: throwing
 * would also stop the other receivers of the same listener. The most a forged message can do is inflate the counts on
 * this device.
 */
export const saveReadMeterRead: SaveData = (data, _ctx) => {
  try {
    const { firestoreMeterRead, firestoreMeterDatabase, firestoreMeterCollection, firestoreMeterCount } = data ?? {}

    if (typeof firestoreMeterRead !== 'string' || !INTERCEPTED_SOURCES.has(firestoreMeterRead as ReadSource)) {
      return
    }

    const source = firestoreMeterRead as ReadSource
    const count = firestoreMeterCount === undefined ? 1 : firestoreMeterCount

    if (!Number.isSafeInteger(count) || count < 1 || count > INTERCEPTED_COUNT_LIMIT) {
      return
    }

    if (typeof firestoreMeterDatabase !== 'string' || !DATABASE_NAME_PATTERN.test(firestoreMeterDatabase)) {
      return
    }

    if (typeof firestoreMeterCollection !== 'string') {
      return
    }

    // A collection path has an odd number of segments. A `__kind__` query is about the whole database. A path with an
    // ID that Firestore does not accept (`__.*__`, such as `__proto__`) can only be forged, so it is dropped. The
    // recording side (record) is safe with such names too, but there is no reason to count them.
    const segments = firestoreMeterCollection.split('/')
    const isCollectionPath =
      firestoreMeterCollection === DATABASE_LEVEL ||
      (segments.length % 2 === 1 && !segments.some((segment) => RESERVED_ID_PATTERN.test(segment)))

    if (!isCollectionPath) {
      return
    }

    record(firestoreMeterDatabase, source === 'kind_query' ? DATABASE_LEVEL : firestoreMeterCollection, source, count)
  } catch (e) {
    console.log(e)
  }
}

/**
 * One request of a script (2026-12-16, stage 3; `script*` in utils/readMeter.ts). Records the counts of the Firestore
 * REST calls made by the user's code exactly as the run counted them (jsQuery/counts.ts), the same numbers as the run's
 * `reads · read units · writes` (read units since 2026-12-19: the value that Google states in the response of a
 * pipeline). A response that comes back after the run was stopped is recorded too, because the request already went out
 * and was billed. A run is not tied to one collection, so it goes to the database level.
 */
export function noteJsQueryRequest(
  target: { projectId: string; databaseId: string },
  counts: { reads: number; readUnits: number; writes: number; deletes: number },
): void {
  try {
    const database = databaseOfTarget(target)

    if (database === null) {
      return
    }

    record(database, DATABASE_LEVEL, 'script', counts.reads)
    record(database, DATABASE_LEVEL, 'script_units', counts.readUnits)
    record(database, DATABASE_LEVEL, 'script_write', counts.writes)
    record(database, DATABASE_LEVEL, 'script_delete', counts.deletes)
  } catch (e) {
    console.log(e)
  }
}

/**
 * The limit on the number of documents in a list read at once (the maximum `pageSize` of Firestore REST): a backstop
 * before trusting the array length of a response.
 */
const GOOGLE_API_DOCUMENTS_LIMIT = 100_000

/**
 * One Firestore call that Firexport made with the user's Google account (2026-12-11; observeGoogleApi in
 * utils/googleApi.ts). It is the background, not the console, that calls `firestore.googleapis.com`, but this tab's UI
 * (document history, renaming, editing, import) asked for it, so it is recorded in this tab's session. The counting
 * follows the same billing rules as the console's:
 *
 * - `getDocument` is 1 (a missing document, that is a `NOT_FOUND` failure, is also 1: looking up a missing document is
 *   a read too). `listDocuments` is 1 per returned document, at least 1. `runQuery` is the same. `runAggregationQuery`
 *   is 1 per 1000 counted, at least 1 (1 if the COUNT result cannot be read). `listCollectionIds` is 1 per request (the
 *   same as the console's `collection_list`). `getDatabase` is not a document read, so 0.
 * - `commit` counts per write when it succeeded: `update` and `transform` are writes, `delete` is a delete, `verify` is
 *   a read. `batchWrite` counts only the writes whose `status` in the response is a success (code 0 or absent).
 * - A failed call is not counted (except the `NOT_FOUND` above). Authentication calls (`auth*`) are not Firestore
 *   usage.
 *
 * What it receives is the request sent by this tab's code and the answer of the background; it does not pass through
 * the bridge (window message). Even so, it accepts only a narrow shape and does not throw.
 */
export function noteGoogleApiCall(call: GoogleApiCall): void {
  try {
    if (call.type !== 'firestoreRead' && call.type !== 'firestoreWrite') {
      return
    }

    const { target, request, usage } = (call.data ?? {}) as { target?: unknown; request?: unknown; usage?: unknown }
    const database = databaseOfTarget(target)
    const op = (request as { op?: unknown } | null)?.op

    if (database === null || typeof op !== 'string') {
      return
    }

    const result = (call.response as { result?: unknown } | undefined)?.result

    if (call.type === 'firestoreRead') {
      // The structure scan of a script (firestore/schema/scan.ts) belongs to the `Script` item: it is a read that the
      // user asked for on the Script screen.
      const source: ReadSource = usage === 'script' ? 'script' : 'firexport_read'

      noteGoogleApiRead(database, request as { [key: string]: unknown }, op, result, call.error, source)
    } else if (call.error === undefined) {
      noteGoogleApiWrite(database, request as { [key: string]: unknown }, op, result)
    }
  } catch (e) {
    console.log(e)
  }
}

function noteGoogleApiRead(
  database: string,
  request: { [key: string]: unknown },
  op: string,
  result: unknown,
  error: unknown,
  source: ReadSource,
): void {
  if (error !== undefined) {
    // Reading a missing document is billed too (Cloud Monitoring's `read_ops_count` counts it as `NOT_FOUND`). Other
    // failures are not counted.
    if (op === 'getDocument' && (error as { code?: unknown } | null)?.code === 'NOT_FOUND') {
      record(database, collectionOfDocumentPath(request.path), source, 1)
    }

    return
  }

  switch (op) {
    case 'getDocument': {
      record(database, collectionOfDocumentPath(request.path), source, 1)
      return
    }

    case 'listDocuments': {
      const documents = (result as { documents?: unknown } | null)?.documents
      const returned = Array.isArray(documents) ? Math.min(documents.length, GOOGLE_API_DOCUMENTS_LIMIT) : 0

      record(database, relativeCollectionPath(request.collection), source, Math.max(1, returned))
      return
    }

    case 'listCollectionIds': {
      record(database, collectionOfDocumentPath(request.parent), source, 1)
      return
    }

    case 'runQuery': {
      // The response is an array of `{ document?, readTime }` elements. Returned documents go to their collection;
      // without results, the minimum of 1 goes to the collection of the query (the database level if unknown).
      const byCollection = new Map<string, number>()
      let documents = 0

      for (const entry of Array.isArray(result) ? result.slice(0, GOOGLE_API_DOCUMENTS_LIMIT) : []) {
        const name = (entry as { document?: { name?: unknown } } | null)?.document?.name
        const location = typeof name === 'string' ? locationOf(name) : null

        if (location === null || location.database !== database) {
          continue
        }

        const collection = location.path.slice(0, Math.max(0, location.path.lastIndexOf('/')))
        byCollection.set(collection, (byCollection.get(collection) ?? 0) + 1)
        documents += 1
      }

      for (const [collection, count] of byCollection) {
        record(database, collection, source, count)
      }

      if (documents === 0) {
        record(database, queriedCollection(request.parent, request.structuredQuery), source, 1)
      }

      return
    }

    case 'runAggregationQuery': {
      const query = (request.structuredAggregationQuery as { structuredQuery?: unknown } | null)?.structuredQuery

      record(database, queriedCollection(request.parent, query), source, aggregationReads(result))
      return
    }

    default:
      // `getDatabase` is an admin API that reads the settings of the database, so it is not a document read.
      return
  }
}

function noteGoogleApiWrite(database: string, request: { [key: string]: unknown }, op: string, result: unknown): void {
  if (op !== 'commit' && op !== 'batchWrite') {
    return
  }

  const writes = Array.isArray(request.writes) ? request.writes : []
  const statuses = (result as { status?: unknown } | null)?.status

  for (const [index, write] of writes.entries()) {
    // In `batchWrite` each write succeeds or fails on its own, so failed writes are not counted. If a `commit`
    // succeeded, all of it did.
    if (op === 'batchWrite') {
      const code = Array.isArray(statuses) ? (statuses[index] as { code?: unknown } | null)?.code : undefined

      if (code !== undefined && code !== 0) {
        continue
      }
    }

    const counted = writtenSourceOf(write)

    if (counted === null) {
      continue
    }

    const location = locationOf(counted.name)

    if (location === null || location.database !== database) {
      continue
    }

    record(database, location.path.slice(0, Math.max(0, location.path.lastIndexOf('/'))), counted.source, 1)
  }
}

/**
 * What one `Write` of Firestore REST counts as: `update` and `transform` are writes, `delete` is a delete, `verify` is
 * a read.
 */
function writtenSourceOf(write: unknown): { source: ReadSource; name: string } | null {
  const value = (write ?? {}) as {
    update?: { name?: unknown } | null
    delete?: unknown
    transform?: { document?: unknown } | null
    verify?: unknown
  }

  if (typeof value.update?.name === 'string') {
    return { source: 'firexport_write', name: value.update.name }
  }

  if (typeof value.transform?.document === 'string') {
    return { source: 'firexport_write', name: value.transform.document }
  }

  if (typeof value.delete === 'string') {
    return { source: 'firexport_delete', name: value.delete }
  }

  if (typeof value.verify === 'string') {
    return { source: 'firexport_read', name: value.verify }
  }

  return null
}

/** `{ projectId, databaseId }` → `projects/{p}/databases/{db}`. null if malformed. */
function databaseOfTarget(target: unknown): string | null {
  const { projectId, databaseId } = (target ?? {}) as { projectId?: unknown; databaseId?: unknown }

  if (typeof projectId !== 'string' || typeof databaseId !== 'string') {
    return null
  }

  const database = `projects/${projectId}/databases/${databaseId}`

  return DATABASE_NAME_PATTERN.test(database) ? database : null
}

/**
 * A document path below `documents` (`users/u1`) → the collection of that document (`users`). The database level for
 * the root (`''`) or when malformed.
 */
function collectionOfDocumentPath(path: unknown): string {
  if (typeof path !== 'string' || path === '') {
    return DATABASE_LEVEL
  }

  const segments = path.split('/')

  return segments.length % 2 === 0 ? segments.slice(0, -1).join('/') : DATABASE_LEVEL
}

/** Returns a collection path below `documents` as is, otherwise the database level. */
function relativeCollectionPath(path: unknown): string {
  return typeof path === 'string' && path !== '' && path.split('/').length % 2 === 1 ? path : DATABASE_LEVEL
}

/**
 * The collection of a query: the parent document path (`''` is the root) + the only collection in `from`. The database
 * level for a collection group (`allDescendants`), several `from`s or an unknown shape.
 */
function queriedCollection(parent: unknown, structuredQuery: unknown): string {
  const from = (structuredQuery as { from?: unknown } | null)?.from

  if (!Array.isArray(from) || from.length !== 1) {
    return DATABASE_LEVEL
  }

  const { collectionId, allDescendants } = (from[0] ?? {}) as { collectionId?: unknown; allDescendants?: unknown }

  if (
    typeof collectionId !== 'string' ||
    collectionId === '' ||
    collectionId.includes('/') ||
    allDescendants === true
  ) {
    return DATABASE_LEVEL
  }

  if (parent === '' || parent === undefined) {
    return collectionId
  }

  return typeof parent === 'string' && parent.split('/').length % 2 === 0 ? `${parent}/${collectionId}` : DATABASE_LEVEL
}

function noteTargetChange(change: unknown, targets: Map<number, TargetState>, streamDatabase: string | null): void {
  const { targetChangeType, targetIds, cause } = (change ?? {}) as {
    targetChangeType?: unknown
    targetIds?: unknown
    cause?: { code?: unknown } | null
  }
  const ids = targetIdsOf(targetIds)

  if (typeof targetChangeType !== 'string' || ids.length === 0) {
    return
  }

  for (const id of ids) {
    switch (targetChangeType) {
      case 'ADD': {
        targets.set(id, { current: false, docs: 0, resyncing: false })
        break
      }

      case 'RESET': {
        // The document count is kept, so that the CURRENT after the resync does not charge the minimum of 1 for a query
        // without results again.
        const state = targets.get(id)

        targets.set(id, { current: false, docs: state?.docs ?? 0, resyncing: true })
        break
      }

      case 'CURRENT': {
        const state = targets.get(id)

        if (!state || state.current) {
          break
        }

        if (state.docs === 0 && !state.resyncing && streamDatabase !== null) {
          record(streamDatabase, DATABASE_LEVEL, 'listen', 1)
        }

        state.current = true
        state.resyncing = false
        break
      }

      case 'REMOVE': {
        // Another addTarget with the same ID came and the server rejected that second one. The target of the first ADD
        // keeps running (header comment, "Target ID already exists").
        if (cause?.code === ALREADY_EXISTS) {
          break
        }

        targets.delete(id)
        break
      }
    }
  }
}

function noteDocumentChange(change: unknown, targets: Map<number, TargetState>, streamDatabase: string | null): void {
  const { document, targetIds, removedTargetIds } = (change ?? {}) as {
    document?: { name?: unknown } | null
    targetIds?: unknown
    removedTargetIds?: unknown
  }
  // The targets whose result the document entered or changed in, and the targets whose result it left because it
  // changed. Either way it is 1 per target (header comment, "Documents missing from the result").
  const ids = [...targetIdsOf(targetIds), ...targetIdsOf(removedTargetIds)]

  if (ids.length === 0) {
    return
  }

  const name = document?.name
  const location = typeof name === 'string' ? locationOf(name) : null
  const database = location?.database ?? streamDatabase

  if (database === null) {
    return
  }

  let reads = 0
  let liveUpdates = 0

  for (const id of ids) {
    const state = targets.get(id)

    if (!state) {
      // A target whose ADD this tab did not see (the extension attached in the middle of the stream). It is treated as
      // a first result.
      targets.set(id, { current: false, docs: 1, resyncing: false })
      reads += 1
      continue
    }

    state.docs += 1

    // Documents that come again after RESET: the server is resyncing what it already sent, so they were not billed (see
    // the header comment).
    if (state.resyncing) {
      continue
    }

    reads += 1

    if (state.current) {
      liveUpdates += 1
    }
  }

  // The document's collection = the document path without its last segment (the ID). If the name could not be read, it
  // is the level of the whole database.
  const collection = location ? location.path.slice(0, Math.max(0, location.path.lastIndexOf('/'))) : DATABASE_LEVEL

  record(database, collection, 'listen', reads)

  if (liveUpdates > 0 && canRecordDatabase(database)) {
    session.liveUpdates[database] = (session.liveUpdates[database] ?? 0) + liveUpdates
    markDirty()
  }
}

function targetsOf(stream: string): Map<number, TargetState> {
  let targets = targetsByStream.get(stream)

  if (!targets) {
    targets = new Map()
    targetsByStream.set(stream, targets)
  }

  return targets
}

function targetIdsOf(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return []
  }

  const ids: number[] = []

  for (const id of value) {
    if (Number.isSafeInteger(id)) {
      ids.push(id)
    }
  }

  return ids
}

/** Wire name → the database and the path after `documents/`. null if malformed. */
function locationOf(name: string): { database: string; path: string } | null {
  const matched = RESOURCE_NAME_PATTERN.exec(name)
  const database = matched?.[1]
  const path = matched?.[2]

  return database && path ? { database, path } : null
}

/**
 * Records `amount`. In the minute record it goes to the slot of the source's kind (SOURCE_KIND: reads, read units,
 * writes, deletes). Counts of different kinds are never added into one number: `pipeline` goes to the read units slot,
 * and writes and deletes go to the fourth and fifth slots, added on 2026-12-11.
 *
 * The size of the session is bounded here (the limits in utils/readMeter.ts): reads of a database whose name is too
 * long, or of a new database over the limit, are dropped, and collectionSlot folds the collection slots.
 */
function record(database: string, collection: string, source: ReadSource, amount: number): void {
  if (!(amount > 0) || !canRecordDatabase(database)) {
    return
  }

  let byCollection = session.counts[database]

  if (!byCollection) {
    // INFO: This is an object without a prototype. A collection path is user data, so names like `constructor` and
    // `toString` come (Firestore accepts every ID except `__.*__`). In a `{}`, such a name returned the inherited
    // function, the count was attached to that and was lost on saving. `__proto__` modified Object.prototype (reachable
    // by a forged message). From the 2026-09-26 review.
    byCollection = Object.create(null) as { [collection: string]: ReadCounts }
    session.counts[database] = byCollection
  }

  const slot = collectionSlot(byCollection, collection)
  let bySource = byCollection[slot]

  if (!bySource) {
    bySource = {}
    byCollection[slot] = bySource
  }

  bySource[source] = (bySource[source] ?? 0) + amount

  addToTimeline(database, MINUTE_SLOT[SOURCE_KIND[source]], amount)

  session.lastDatabase = database
  hasCounted = true
  markDirty()
}

/**
 * Whether this database may be recorded in the session: its name is within the limit (READ_METER_DATABASE_NAME_LIMIT),
 * its project is not blocked (2026-12-13, see the header comment), and it is either already recorded or still below the
 * limit (READ_METER_DATABASE_LIMIT). Not only the counts (`counts`) but also the keys of `watching` and `liveUpdates`
 * pass this gate, so that forged Listen frames cannot grow the session with database names.
 */
function canRecordDatabase(database: string): boolean {
  if (database.length > READ_METER_DATABASE_NAME_LIMIT || meteringOf(database) === 'blocked') {
    return false
  }

  if (Object.hasOwn(session.counts, database) || Object.hasOwn(session.watching, database)) {
    return true
  }

  return (
    Object.keys(session.counts).length < READ_METER_DATABASE_LIMIT &&
    Object.keys(session.watching).length < READ_METER_DATABASE_LIMIT
  )
}

/**
 * The collection slot to record in (READ_METER_COLLECTION_LIMIT). An existing slot is used as is. A new one is used as
 * is below the limit; at the limit it goes to the shape with its document ID segments folded
 * (`wildcardCollectionPath`). Folded shapes can be created up to twice the limit (that is where the rows of a
 * collection group query go once they have filled the limit; blocking them would send everything to the database
 * level). Anything beyond that, and paths that are too long, go to the database level.
 */
function collectionSlot(byCollection: { [collection: string]: ReadCounts }, collection: string): string {
  if (collection.length > READ_METER_COLLECTION_PATH_LIMIT) {
    return DATABASE_LEVEL
  }

  if (Object.hasOwn(byCollection, collection)) {
    return collection
  }

  const size = Object.keys(byCollection).length

  if (size < READ_METER_COLLECTION_LIMIT) {
    return collection
  }

  const folded = wildcardCollectionPath(collection)

  if (Object.hasOwn(byCollection, folded) || (folded !== collection && size < READ_METER_COLLECTION_LIMIT * 2)) {
    return folded
  }

  return DATABASE_LEVEL
}

/**
 * Adds to position `slot` of the entry of that minute. Entries are in time order, and over the limit the older part is
 * merged more coarsely (coarsenTimeline).
 */
function addToTimeline(database: string, slot: 1 | 2 | 3 | 4, amount: number): void {
  const minute = minuteOf(Date.now())
  let minutes = session.timeline[database]

  if (!minutes) {
    minutes = []
    session.timeline[database] = minutes
  }

  // Looks for its place from the end: it is almost always the last entry, and the order holds even when the clock goes
  // back (a system time adjustment).
  let index = minutes.length - 1

  while (index >= 0 && (minutes[index]?.[0] ?? 0) > minute) {
    index -= 1
  }

  const bucket = minutes[index]

  if (bucket && bucket[0] === minute) {
    bucket[slot] += amount
  } else {
    const added: ReadMinute = [minute, 0, 0, 0, 0]

    added[slot] = amount
    minutes.splice(index + 1, 0, added)
  }

  if (minutes.length > READ_METER_TIMELINE_LIMIT) {
    coarsenTimeline(minutes)
  }
}

/**
 * Shrinks, in place, minute records that went over the limit (READ_METER_TIMELINE_LIMIT): the newer half stays as
 * minute entries, and the older part is merged into 15-minute entries (READ_METER_COARSE_MS). Aligning the start of a
 * merged entry to 15 minutes keeps the order (rounding down preserves order). If merging is not enough, entries are
 * dropped from the oldest; that happens when a tab that reads every minute goes past 7.5 days.
 *
 * The oldest minutes over the limit used to be dropped. For a tab left open all weekend, the "last 7 days" and the
 * daily bars kept only the last day (2026-09-26 review).
 */
function coarsenTimeline(minutes: ReadMinute[]): void {
  const older = minutes.splice(0, minutes.length - Math.floor(READ_METER_TIMELINE_LIMIT / 2))
  const merged: ReadMinute[] = []

  for (const [start, documentReads, readUnits, writes, deletes] of older) {
    const bucketStart = Math.floor(start / READ_METER_COARSE_MS) * READ_METER_COARSE_MS
    const last = merged[merged.length - 1]

    if (last && last[0] === bucketStart) {
      last[1] += documentReads
      last[2] += readUnits
      last[3] += writes
      last[4] += deletes
    } else {
      merged.push([bucketStart, documentReads, readUnits, writes, deletes])
    }
  }

  minutes.unshift(...merged)

  if (minutes.length > READ_METER_TIMELINE_LIMIT) {
    minutes.splice(0, minutes.length - READ_METER_TIMELINE_LIMIT)
  }
}

/**
 * Marks that something changed and, if anything was counted, schedules a write: a debounce that keeps moving back, but
 * never past the maximum wait.
 */
function markDirty(): void {
  isDirty = true

  if (!hasCounted) {
    return
  }

  const now = Date.now()

  if (pendingSince === null) {
    pendingSince = now
  }

  if (writeTimer !== null) {
    clearTimeout(writeTimer)
  }

  const delay = Math.max(0, Math.min(WRITE_DEBOUNCE_MS, pendingSince + WRITE_MAX_WAIT_MS - now))

  writeTimer = setTimeout(() => {
    writeNow().catch((e) => console.log(e))
  }, delay)
}

async function writeNow(): Promise<void> {
  if (writeTimer !== null) {
    clearTimeout(writeTimer)
    writeTimer = null
  }

  pendingSince = null

  // INFO: Removes what belongs to blocked projects (2026-12-13, see the header comment) from memory. If it were only
  // left out of the write, it would come back when the decision changes again (the user switched back to that project).
  // If nothing is left after that, the stored session of this tab is deleted too.
  if (dropBlockedDatabases()) {
    isOverSizeLimit = false

    if (!hasCounted) {
      isDirty = false
      await browser.storage.local.remove(readMeterKey(sessionId))
      return
    }
  }

  if (!hasCounted) {
    return
  }

  // There are counts of a project whose decision is not known yet. This is called again when the decision arrives
  // (onProjectPlanChanged). The changed flag (`isDirty`) stays as it is.
  if (hasPendingDatabase()) {
    return
  }

  // A session that once went over the size limit does not shrink (counts only grow), so it is not serialized as a whole
  // every time only to be thrown away.
  if (isOverSizeLimit) {
    return
  }

  isDirty = false
  session.updatedAt = Date.now()

  // INFO: Passes a copy made through JSON. Reads that keep coming during the write must not modify the object that was
  // handed over. The real storage copies it at the moment of the call, but no code here relies on that. The shape is
  // all JSON, so nothing is lost.
  const serialized = JSON.stringify(session)

  // INFO: A session over the size limit is not written any more; what was already written stays. The 10MB of
  // `storage.local` is shared with the analytics queue and the export options, so if the meter alone filled it, their
  // writes would fail silently (READ_METER_SESSION_BYTE_LIMIT in utils/readMeter.ts).
  if (serialized.length > READ_METER_SESSION_BYTE_LIMIT) {
    if (!isOverSizeLimit) {
      isOverSizeLimit = true
      console.log(`read meter: this tab's session passed ${READ_METER_SESSION_BYTE_LIMIT} bytes, no longer writing it`)
    }

    return
  }

  const snapshot: ReadMeterSession = JSON.parse(serialized)

  try {
    await browser.storage.local.set({ [readMeterKey(sessionId)]: snapshot })
  } catch (e) {
    // Lets the next write try again (if the extension was updated and the context of this script was cut off, it fails
    // forever, silently).
    isDirty = true
    throw e
  }
}

/**
 * Deletes old sessions: those of an unknown shape, those unchanged for longer than the retention period
 * (READ_METER_RETENTION_MS), and, adding up sizes from the most recent one on, everything older from the point where
 * the sum goes over the budget (READ_METER_BYTE_BUDGET) or the count limit (READ_METER_SESSION_LIMIT, minus one place
 * for this session). **The key of this session is not touched**: it is the key this tab will write soon. If several
 * tabs delete at the same time, they only delete the same keys.
 *
 * If sessions were deleted because of size or count, not the retention period, the latest update time among them is
 * recorded in READ_METER_TRIMMED_KEY (the larger of that and the existing value). The extension page then notes that
 * the "30 days" count may be short before that time. The marker is deleted too once it is older than the retention
 * period. **The deletion comes first**: if writing the marker failed on a full quota, no space would be freed.
 */
async function pruneReadMeterSessions(): Promise<void> {
  const now = Date.now()
  const ownKey = readMeterKey(sessionId)
  const stored = await browser.storage.local.get(null)
  const removed: string[] = []
  const kept: Array<{ key: string; updatedAt: number; size: number }> = []

  for (const [key, value] of Object.entries(stored ?? {})) {
    if (!isReadMeterKey(key) || key === ownKey) {
      continue
    }

    const stale = toReadMeterSession(value)

    if (stale === null || now - stale.updatedAt > READ_METER_RETENTION_MS) {
      removed.push(key)
      continue
    }

    kept.push({ key, updatedAt: stale.updatedAt, size: JSON.stringify(value).length })
  }

  kept.sort((a, b) => b.updatedAt - a.updatedAt)

  let total = 0
  let trimmedBefore: number | null = null

  for (const [index, { key, updatedAt, size }] of kept.entries()) {
    total += size

    if (index < READ_METER_SESSION_LIMIT - 1 && total <= READ_METER_BYTE_BUDGET) {
      continue
    }

    removed.push(key)
    trimmedBefore = Math.max(trimmedBefore ?? 0, updatedAt)
  }

  const previous = stored?.[READ_METER_TRIMMED_KEY]
  const hasPrevious = typeof previous === 'number' && Number.isFinite(previous)

  if (trimmedBefore === null && hasPrevious && now - previous > READ_METER_RETENTION_MS) {
    removed.push(READ_METER_TRIMMED_KEY)
  }

  if (removed.length > 0) {
    await browser.storage.local.remove(removed)
  }

  if (trimmedBefore !== null) {
    await browser.storage.local.set({
      [READ_METER_TRIMMED_KEY]: hasPrevious && previous > trimmedBefore ? previous : trimmedBefore,
    })
  }
}

/**
 * Whether the project of this database is counted (2026-12-13, see the header comment). Without a gate, or if the
 * decision could not be read, it is counted. Only two cases are blocked: another project on Free, and no active
 * project.
 */
function meteringOf(database: string): 'count' | 'blocked' | 'pending' {
  const projectId = projectGate ? projectOfDatabase(database) : null

  if (projectGate === null || projectId === null) {
    return 'count'
  }

  const access = projectGate.accessOf(projectId)

  if (access === null) {
    return 'pending'
  }

  return access === 'locked' || access === 'unclaimed' ? 'blocked' : 'count'
}

/**
 * The four places where a session records a database: counts, live updates, the watching count and the minute records.
 */
function sessionDatabases(): Set<string> {
  return new Set([
    ...Object.keys(session.counts),
    ...Object.keys(session.liveUpdates),
    ...Object.keys(session.watching),
    ...Object.keys(session.timeline),
  ])
}

/**
 * Removes the databases of blocked projects from the session in memory. true if anything was removed. If `lastDatabase`
 * was removed, the remaining database with the latest minute entry takes its place, and if no counts are left at all,
 * `hasCounted` becomes false (the writing side then deletes the stored key).
 */
function dropBlockedDatabases(): boolean {
  const blocked = [...sessionDatabases()].filter((database) => meteringOf(database) === 'blocked')

  if (blocked.length === 0) {
    return false
  }

  for (const database of blocked) {
    delete session.counts[database]
    delete session.liveUpdates[database]
    delete session.watching[database]
    delete session.timeline[database]
  }

  if (session.lastDatabase !== null && blocked.includes(session.lastDatabase)) {
    let latest: { database: string; minute: number } | null = null

    for (const [database, minutes] of Object.entries(session.timeline)) {
      const minute = minutes[minutes.length - 1]?.[0] ?? 0

      if (latest === null || minute > latest.minute) {
        latest = { database, minute }
      }
    }

    session.lastDatabase = latest?.database ?? null
  }

  if (Object.keys(session.counts).length === 0) {
    hasCounted = false
  }

  return true
}

function hasPendingDatabase(): boolean {
  return [...sessionDatabases()].some((database) => meteringOf(database) === 'pending')
}

/**
 * The active project decision changed (2026-12-13, see the header comment). If there is now something to remove, or a
 * postponed write, it writes now (the writing side does the removing).
 */
function onProjectPlanChanged(): void {
  if (isDirty || [...sessionDatabases()].some((database) => meteringOf(database) === 'blocked')) {
    flushReadMeter()
  }
}

function onPageHide(): void {
  session.closedAt = Date.now()
  markDirty()
  flushReadMeter()
}

/** Returned from the bfcache, so it had not been closed. */
function onPageShow(event: PageTransitionEvent): void {
  if (event.persisted && session.closedAt !== null) {
    session.closedAt = null
    markDirty()
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden' && isDirty) {
    flushReadMeter()
  }
}

/**
 * `crypto.randomUUID` exists only in a secure context (the console is https, so it is there). Without it, the time and
 * a random number. Both have the shape that the background accepts.
 */
function makeSessionId(): string {
  const cryptoApi = globalThis.crypto

  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}
