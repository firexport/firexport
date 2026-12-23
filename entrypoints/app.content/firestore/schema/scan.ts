import { useSyncExternalStore } from 'react'

import { GOOGLE_API_ERRORS, GoogleApiError, requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreReadRequest, FirestoreTarget } from '../../../../utils/googleApi'
import { childShapeOf, collectionShapeOf, isCollectionId, locateDocument } from './shape'
import {
  hasKnownChildren,
  hasNoDocuments,
  loadSchema,
  minuteOf,
  noteSchemaChildren,
  noteSchemaCollectionIds,
  noteSchemaDocuments,
  noteSchemaEmpty,
  noteSchemaSampled,
  noteSchemaScan,
  schemaEpoch,
} from './store'
import type { SchemaDocument, StoredCollection, StoredSchema } from './store'

// The **scan** of the structure (2026-12-16, script stage 4). When the collected structure is not enough, Firexport
// reads a few documents to fill it in. Reads use the same Google permission as scripts (`firestoreRead` of the
// background), and the number read goes into the `Script` item of "Console usage" (`usage: 'script'`;
// `noteGoogleApiCall` in readMeter.ts). Just opening the Script screen reads nothing.
//
// |        | Light scan (`lightScan`)                                      | Scan (`startSchemaScan`)
// | When   | When asking Gemini, only if not enough (`needsLightScan`)     | When the user clicks the button
// | Reads  | The top-level list (if unknown or not fetched for over 10     | The top-level list, 5 documents per collection and the
// |        | minutes), for each top-level collection not sampled yet 10    | subcollection lists of those documents, and the same for
// |        | documents (if full, the next 10) and the subcollection lists  | subcollections down to depth 3. Stops at 2,000 reads
// |        | of the first 3, and 5 documents for each subcollection found. |
// |        | Up to 100 collections and 2,000 reads. Reads the documents of |
// |        | all top-level collections first, then goes down (`lightScan`) |
// | Screen | `Reading structure…` below the box; after 20 seconds it asks  | The button becomes `Scanning 12` with ■. When it ends, the
// |        | with what has been read so far. The scan runs to the end for  | last line of the tooltip is `24 collections · 14:02`
// |        | the next question to use (`lightScanFor`)                     |
// | Again  | Skips collections already sampled (`k`) and collections that  | From the start on every click
// |        | had no documents                                              |
//
// Documents are picked with `runQuery` without an ordering (document ID order). It is a sample, so rare fields can be
// missing; they are added when seen in the console. A subcollection is read from one path per path shape, the first one
// found (after reading `users/u1/orders`, `users/{id}/orders` counts as fully read).
//
// **Why the light scan reads several documents and the subcollection lists** (2026-12-18, from cases of asking Gemini
// ordinary questions in the console): looking at just 1 document hides fields that are only in some documents
// (`deleted` is in only a few documents → `where('deleted', '==', false)` gave 2, the correct answer is 17), types that
// differ per document (`price` is a number or text → `sum` skipped the text), and map keys that differ per document
// (`staff.Seoul` → only the two keys seen were added up). And without knowing the subcollections of a collection that
// has documents, Gemini guessed a top-level collection that does not exist (`members` instead of `teams/{id}/members` →
// 0 for every team). It reads 10 in document ID order and, if full, the next 10. Reading from the end (descending ID)
// is not used because it requires an index on Standard (measured 2026-12-18). A failure of one collection is skipped
// (that day a single such failure stopped the whole scan). When several documents are seen, the store marks missing
// fields with `?` (`addFields` in store.ts).
//
// **Collections with no documents and only subcollections** (2026-12-17: `specialties/metal/workers` exists but there
// is no `specialties/metal` document): `runQuery` returns nothing for them. In that case it gets the IDs with
// `showMissing` of `listDocuments` and goes down below them. Scan uses 5 IDs, and the light scan uses 1 ID and
// `LIGHT_SCAN_CHILD_SAMPLE` documents of each collection below it (up to `LIGHT_SCAN_CHILD_LIMIT` collections). If what
// is below is already known it does not read, and if nothing was found below it looks again after a day. prompt.ts adds
// the words to the question line.

/** Upper limit of top-level collections the light scan reads. */
export const LIGHT_SCAN_COLLECTION_LIMIT = 100
/** Upper limit of collections the light scan reads below one top-level collection. */
export const LIGHT_SCAN_CHILD_LIMIT = 5
/**
 * How many documents the light scan reads from a top-level collection: in document ID order, and if full, this many
 * more after them.
 */
export const LIGHT_SCAN_SAMPLE = 10
/** For how many documents the light scan gets the subcollection list (from the start of the documents read). */
export const LIGHT_SCAN_PARENTS = 3
/** How many documents the light scan reads from a subcollection. */
export const LIGHT_SCAN_CHILD_SAMPLE = 5
/** The read limit of the light scan. It stops before going over (it can go over by the few requests in flight). */
export const LIGHT_SCAN_READ_LIMIT = 2_000
/**
 * How long to wait for the light scan. After that it asks with what has been read so far (the scan keeps running). A
 * normal database finishes in 1 to 2 seconds. An Enterprise database asked about for the first time took 4 to 5 seconds
 * for the top-level list and 3 to 6 seconds for a list below a document, so about 13 seconds down to the subcollections
 * (measured 2026-12-18; at 8 seconds it asked without fields and Gemini guessed the field names).
 */
export const LIGHT_SCAN_TIMEOUT_MS = 20_000
/** When to look again at a collection where neither documents nor anything below was found (in minutes). */
export const TOP_LIST_STALE_MINUTES = 24 * 60
/**
 * When to fetch the top-level list again on asking (in minutes), so that a collection just created is not missing from
 * the question (one list is 1 read).
 */
export const LIGHT_TOP_LIST_STALE_MINUTES = 10
/** How many documents Scan reads per collection. */
export const SCAN_DOCUMENTS = 5
/** The depth Scan goes down to. The top level is 1. */
export const SCAN_DEPTH = 3
/** The read limit of Scan. It stops before going over (it can go over by the few requests in flight). */
export const SCAN_READ_LIMIT = 2_000
const SCAN_CONCURRENCY = 4
/**
 * How many requests the light scan sends at once. On an Enterprise database one request takes several seconds (measured
 * 2026-12-18), so it sends many in parallel.
 */
const LIGHT_SCAN_CONCURRENCY = 32

/** A job of the light scan. Jobs with a smaller `stage` run first (`lightScan`). */
type LightScanJob = { stage: 1 | 2 | 3 | 4; run: () => Promise<void> }
const LIST_PAGE_SIZE = 300
/**
 * Upper limit of pages fetched to get the whole top-level list, so as not to exceed the store's collection limit
 * (1,000).
 */
const TOP_LIST_PAGES = 4
/** Upper limit of failures (other than permission) that Scan skips. Above it, it ends with an error. */
const SCAN_SKIP_LIMIT = 5

/**
 * The database to read and the account. The account comes from the Google connection of the Script screen
 * (useGoogleAccount). Without it the background chooses (the same as for a run).
 */
export type ScanAccess = { target: FirestoreTarget; account?: string }

export function databaseOfTarget(target: FirestoreTarget): string {
  return `projects/${target.projectId}/databases/${target.databaseId}`
}

/**
 * Failures that make the scan stop: permission, consent, account, project limit, connection (`google_api_*`). Failures
 * of just that collection (other Firestore statuses, a path that is not accepted) are skipped.
 */
function isFatal(error: unknown): boolean {
  if (!(error instanceof GoogleApiError)) {
    return true
  }

  return (
    error.code === 'PERMISSION_DENIED' ||
    error.code === 'UNAUTHENTICATED' ||
    error.code === 'NETWORK_ERROR' ||
    (error.code.startsWith('google_api_') && error.code !== GOOGLE_API_ERRORS.invalidRequest)
  )
}

async function read(access: ScanAccess, request: FirestoreReadRequest): Promise<any> {
  const { result } = await requestGoogleApi('firestoreRead', {
    ...(access.account === undefined ? {} : { account: access.account }),
    target: access.target,
    request,
    usage: 'script',
  })

  return result
}

/**
 * The number of reads: 1 for each document a request returned, at least 1 (the same billing rule as "Console usage").
 */
type Budget = { reads: number }

/** Fetches the top-level collection IDs page by page. `complete` if all were received. */
async function listTopCollections(
  access: ScanAccess,
  budget: Budget,
  shouldStop: () => boolean,
): Promise<{ ids: string[]; complete: boolean }> {
  const ids: string[] = []
  let pageToken: string | undefined

  for (let page = 0; page < TOP_LIST_PAGES; page += 1) {
    if (shouldStop()) {
      return { ids, complete: false }
    }

    const result = await read(access, {
      op: 'listCollectionIds',
      parent: '',
      pageSize: LIST_PAGE_SIZE,
      ...(pageToken === undefined ? {} : { pageToken }),
    })

    budget.reads += 1
    ids.push(...arrayOf(result?.collectionIds).filter(isCollectionId))

    const next = result?.nextPageToken

    if (typeof next !== 'string' || next === '') {
      return { ids, complete: true }
    }

    pageToken = next
  }

  return { ids, complete: false }
}

/**
 * Reads `limit` documents of a collection path (`users`, `users/u1/orders`). Without `order` there is no ordering
 * (document ID order on Standard); with it, ascending document ID, and with `after`, starting after that document.
 */
async function sampleDocuments(
  access: ScanAccess,
  collectionPath: string,
  limit: number,
  budget: Budget,
  order?: { after?: string },
): Promise<SchemaDocument[]> {
  const slash = collectionPath.lastIndexOf('/')
  // In document ID order: without an ordering Enterprise has no fixed order, so the next page cannot be read on from
  // there. An ascending ID ordering needs no index on either edition (descending requires one on Standard; measured
  // 2026-12-18).
  const ordered =
    order === undefined
      ? {}
      : {
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          ...(order.after === undefined
            ? {}
            : { startAt: { values: [{ referenceValue: order.after }], before: false } }),
        }
  const result = await read(access, {
    op: 'runQuery',
    parent: slash === -1 ? '' : collectionPath.slice(0, slash),
    structuredQuery: {
      from: [{ collectionId: collectionPath.slice(slash + 1) }],
      ...ordered,
      limit,
    },
  })
  const documents = arrayOf(result).flatMap((element) => {
    const document = (element as { document?: unknown } | null)?.document

    return document !== null && typeof document === 'object' ? [document as SchemaDocument] : []
  })

  budget.reads += Math.max(1, documents.length)

  return documents
}

/**
 * Document paths for `limit` document ID slots of a collection path, **including IDs that have no document and only
 * subcollections** (`showMissing`). Used only for a collection where the query found no documents.
 */
async function listParents(
  access: ScanAccess,
  collectionPath: string,
  limit: number,
  budget: Budget,
): Promise<string[]> {
  const result = await read(access, {
    op: 'listDocuments',
    collection: collectionPath,
    pageSize: limit,
    mask: ['_none_'],
    showMissing: true,
  })
  const documents = arrayOf(result?.documents)

  budget.reads += Math.max(1, documents.length)

  return documentPathsOf(documents, databaseOfTarget(access.target))
}

/** The paths of documents in that database. Those of the wrong shape or of another database are left out. */
function documentPathsOf(documents: readonly unknown[], database: string): string[] {
  return documents.flatMap((document) => {
    const located = locateDocument((document as { name?: unknown } | null)?.name)

    return located === null || located.database !== database ? [] : [located.documentPath]
  })
}

/** The collection IDs below that document (first page). */
async function listChildren(access: ScanAccess, documentPath: string, budget: Budget): Promise<string[]> {
  const result = await read(access, { op: 'listCollectionIds', parent: documentPath, pageSize: LIST_PAGE_SIZE })

  budget.reads += 1

  return arrayOf(result?.collectionIds).filter(isCollectionId)
}

/**
 * A collection whose fields are unknown: no document was ever seen, no field was seen, and it is not recorded as having
 * no documents.
 */
export function isFieldsUnknown(collection: StoredCollection): boolean {
  return collection.d === undefined && collection.e === undefined && Object.keys(collection.f ?? {}).length === 0
}

/**
 * Whether the collection had no documents and what is below it is unknown too. It is looked at again only once a day
 * (so that a collection with nothing to find is not read at every question).
 */
function isBelowUnknown(schema: StoredSchema, shape: string, collection: StoredCollection, now: number): boolean {
  return (
    hasNoDocuments(collection) && now - (collection.e ?? 0) > TOP_LIST_STALE_MINUTES && !hasKnownChildren(schema, shape)
  )
}

/**
 * Whether the light scan should read this collection: it was not sampled and is not recorded as having no documents, or
 * it has no documents and what is below it is unknown.
 */
function needsSample(schema: StoredSchema, shape: string, collection: StoredCollection, now: number): boolean {
  if (hasNoDocuments(collection)) {
    return isBelowUnknown(schema, shape, collection, now)
  }

  return collection.k === undefined
}

/**
 * The top-level collections to read: those not sampled (`needsSample`), or with no documents and unknown below. The
 * ones to read first (`first`) come first, then from the most recently seen.
 */
function unknownTopCollections(schema: StoredSchema, first: readonly string[], now: number): string[] {
  const unknown = Object.entries(schema.c)
    .filter(([shape, collection]) => !shape.includes('/') && needsSample(schema, shape, collection, now))
    .sort(([x, a], [y, b]) => b.s - a.s || (x < y ? -1 : 1))
    .map(([shape]) => shape)
  const set = new Set(unknown)
  const ordered = first.filter((shape) => set.has(shape))

  return [...new Set([...ordered, ...unknown])]
}

/**
 * Whether a light scan is needed: the top-level list is unknown or was not fetched for over 10 minutes, or there are
 * top-level collections to read (`unknownTopCollections`).
 */
export function needsLightScan(schema: StoredSchema, now = minuteOf(Date.now())): boolean {
  return isTopListStale(schema, now, LIGHT_TOP_LIST_STALE_MINUTES) || unknownTopCollections(schema, [], now).length > 0
}

function isTopListStale(schema: StoredSchema, now: number, minutes: number): boolean {
  return schema.t === undefined || now - schema.t > minutes
}

/**
 * Light scan: reads only when the structure is not enough. true if anything was read. If permission or the connection
 * fails, it stops there (without throwing) and keeps what was read. Any other failure of one collection is skipped.
 * When `signal` is aborted (■, or the project was changed), it sends no new requests, and the answers of requests
 * already sent are still collected. The 20 seconds the question waits do not cut this scan off (`lightScanFor`).
 *
 * For each top-level collection: `LIGHT_SCAN_SAMPLE` documents in document ID order (and the next ones if full), the
 * subcollection lists of the first `LIGHT_SCAN_PARENTS` of them, and `LIGHT_SCAN_CHILD_SAMPLE` documents of each
 * subcollection found (one path per path shape, the first one found). If there are no documents, it looks below one ID
 * (an ID with no document and only subcollections; header comment).
 */
export async function lightScan(
  access: ScanAccess,
  { signal, first = [] }: { signal: AbortSignal; first?: readonly string[] },
): Promise<boolean> {
  const database = databaseOfTarget(access.target)
  const budget: Budget = { reads: 0 }
  // If the structure was cleared while running (the active project was changed), what was read is not recorded.
  const epoch = schemaEpoch()
  const isReset = () => schemaEpoch() !== epoch
  const shouldStop = () => signal.aborted || isReset() || budget.reads >= LIGHT_SCAN_READ_LIMIT

  try {
    const schema = await loadSchema(database)

    if (!needsLightScan(schema) || shouldStop()) {
      return false
    }

    // Jobs are queued in stage order: while the question waits, first the fields of all top-level collections (1), then
    // the next page and what is below the first document (2), the subcollections found there (3), and then what is
    // below the other parents (4). Going depth-first, in a database with many collections those late in name order
    // would be included without fields.
    const queue: LightScanJob[] = []
    const enqueue = (stage: LightScanJob['stage'], run: () => Promise<void>): void => {
      const at = queue.findIndex((job) => job.stage > stage)

      queue.splice(at === -1 ? queue.length : at, 0, { stage, run })
    }
    // The path shapes this scan has decided to read, so that the same shape is not read twice.
    const queued = new Set<string>()

    /** The sample of one subcollection. */
    const sampleChild = async (path: string, shape: string): Promise<void> => {
      const documents = await sampleDocuments(access, path, LIGHT_SCAN_CHILD_SAMPLE, budget)

      if (isReset()) {
        return
      }

      if (documents.length === 0) {
        noteSchemaEmpty(database, shape)
        return
      }

      noteSchemaDocuments(documents)
      noteSchemaSampled(database, shape)
    }

    /**
     * Fetches and records the collections below those documents, and queues the shapes not sampled yet (up to
     * `LIGHT_SCAN_CHILD_LIMIT` per top-level collection).
     */
    const descend = async (parents: readonly string[], added: { count: number }): Promise<void> => {
      for (const parent of parents) {
        if (shouldStop()) {
          return
        }

        const ids = await listChildren(access, parent, budget)

        if (isReset()) {
          return
        }

        noteSchemaChildren(database, parent, ids)

        const known = await loadSchema(database)

        for (const id of ids) {
          const shape = childShapeOf(parent, id)

          if (shape === null || queued.has(shape) || added.count >= LIGHT_SCAN_CHILD_LIMIT) {
            continue
          }

          if (known.c[shape]?.k !== undefined) {
            continue
          }

          queued.add(shape)
          added.count += 1
          enqueue(3, () => sampleChild(`${parent}/${id}`, shape))
        }
      }
    }

    /** One top-level collection: reads the first sample and queues going down and widening. */
    const sampleTop = async (path: string, shape: string): Promise<void> => {
      const documents = await sampleDocuments(access, path, LIGHT_SCAN_SAMPLE, budget, {})

      if (isReset()) {
        return
      }

      const added = { count: 0 }

      if (documents.length === 0) {
        // It was not in the top-level list fetched alongside. A deleted collection is not recorded again.
        if ((await loadSchema(database)).c[shape] === undefined) {
          return
        }

        noteSchemaEmpty(database, shape)

        // A top-level collection with no documents: if what is below is already known, that is all; if not, it looks
        // below one ID.
        if (!hasKnownChildren(await loadSchema(database), shape)) {
          enqueue(2, async () => {
            const [parent] = await listParents(access, path, 1, budget)

            if (parent !== undefined && !shouldStop()) {
              await descend([parent], added)
            }
          })
        }

        return
      }

      noteSchemaDocuments(documents)

      const parents = documentPathsOf(documents.slice(0, LIGHT_SCAN_PARENTS), database)

      // The next page and what is below the first document are one job: the collection counts as sampled (`k`) only
      // when both are done. The next page finds more fields that are missing in some documents. If one fails for a
      // reason other than permission, it still counts as sampled (so that it does not fail again at every question).
      const last = documents.at(-1)?.name

      enqueue(2, async () => {
        const settled = await Promise.allSettled([
          descend(parents.slice(0, 1), added),
          documents.length === LIGHT_SCAN_SAMPLE && typeof last === 'string'
            ? sampleNextPage(path, last)
            : Promise.resolve(),
        ])
        const fatal = settled.find((result) => result.status === 'rejected' && isFatal(result.reason))

        if (fatal !== undefined) {
          throw (fatal as PromiseRejectedResult).reason
        }

        if (!isReset()) {
          noteSchemaSampled(database, shape)
        }
      })

      if (parents.length > 1) {
        enqueue(4, () => descend(parents.slice(1), added))
      }
    }

    /** The `LIGHT_SCAN_SAMPLE` documents after the first sample (in document ID order). */
    const sampleNextPage = async (path: string, after: string): Promise<void> => {
      const more = await sampleDocuments(access, path, LIGHT_SCAN_SAMPLE, budget, { after })

      if (more.length > 0 && !isReset()) {
        noteSchemaDocuments(more)
      }
    }

    let tops = 0

    /**
     * Queues the top-level collections not sampled yet, those to include first at the front, up to
     * `LIGHT_SCAN_COLLECTION_LIMIT`.
     */
    const enqueueTops = (known: StoredSchema): void => {
      for (const path of unknownTopCollections(known, first, minuteOf(Date.now()))) {
        if (tops >= LIGHT_SCAN_COLLECTION_LIMIT) {
          return
        }

        const shape = collectionShapeOf(path)

        if (shape !== null && !queued.has(shape)) {
          queued.add(shape)
          tops += 1
          enqueue(1, () => sampleTop(path, shape))
        }
      }
    }

    // The top-level list is slow (measured 2026-12-18: 5 seconds on Enterprise). It is fetched while the known
    // collections are being read, and newly found collections are added to the queue.
    if (isTopListStale(schema, minuteOf(Date.now()), LIGHT_TOP_LIST_STALE_MINUTES)) {
      enqueue(1, async () => {
        const top = await listTopCollections(access, budget, shouldStop)

        if (isReset()) {
          return
        }

        noteSchemaCollectionIds(database, '', top.ids, { complete: top.complete })
        enqueueTops(await loadSchema(database))
      })
    }

    enqueueTops(schema)

    // A failure of one collection (a path that is not accepted, an index, and so on) is skipped. Only failures such as
    // permission or connection stop the scan (`isFatal`).
    await pool(queue, LIGHT_SCAN_CONCURRENCY, shouldStop, async (job) => {
      try {
        await job.run()
      } catch (error) {
        if (isFatal(error)) {
          throw error
        }

        console.log(error)
      }
    })
  } catch (e) {
    console.log(e)
  }

  return budget.reads > 0
}

/**
 * The light scan running for each database. It runs to the end even when the question stops waiting (`lightScanFor`).
 */
const lightScans = new Map<string, { promise: Promise<boolean>; controller: AbortController }>()

/**
 * The light scan of that database: the running one if there is one, otherwise a new one. The question waits only up to
 * `LIGHT_SCAN_TIMEOUT_MS` (question.ts), and the scan runs to the end within its limits, so that the next question (a
 * fix) includes the fully read structure (2026-12-18: on an Enterprise database one list below a document takes 3 to 6
 * seconds, so it does not get to the subcollections during the wait). Aborting `controller` (■) stops new requests.
 */
export function lightScanFor(
  access: ScanAccess,
  first: readonly string[],
): { promise: Promise<boolean>; controller: AbortController } {
  const database = databaseOfTarget(access.target)
  const running = lightScans.get(database)

  if (running !== undefined && !running.controller.signal.aborted) {
    return running
  }

  const controller = new AbortController()
  const scan = {
    controller,
    promise: lightScan(access, { signal: controller.signal, first }).finally(() => {
      if (lightScans.get(database) === scan) {
        lightScans.delete(database)
      }
    }),
  }

  lightScans.set(database, scan)

  return scan
}

/** Stops all running light scans. */
function stopLightScans(): void {
  for (const { controller } of lightScans.values()) {
    controller.abort()
  }

  lightScans.clear()
}

/**
 * The end of Scan: the number of collections found (path shapes) and the number of reads. `error` is set when `outcome`
 * is `error`.
 */
export type ScanResult = {
  outcome: 'done' | 'stopped' | 'error'
  found: number
  reads: number
  error: unknown
}

/**
 * Scan: goes down breadth-first from the top level. For each collection (path shape) it reads 5 documents and, above
 * depth 3, gets the subcollection lists of those documents. If there are no documents at all, it gets the subcollection
 * lists of 5 IDs that have no document and only subcollections (`listParents`). It reports the count with `onFound` at
 * every find. When `signal` is aborted, it sends no new requests and ends with `stopped`; what was read stays. When it
 * finishes or is stopped, the time is recorded (`noteSchemaScan`: the last line of the tooltip and the reference point
 * of the dot). When it ends with an error, it is not recorded.
 */
export async function scanSchema(
  access: ScanAccess,
  { signal, onFound }: { signal: AbortSignal; onFound?: (found: number) => void },
): Promise<ScanResult> {
  const database = databaseOfTarget(access.target)
  const budget: Budget = { reads: 0 }
  const seen = new Set<string>()
  let skipped = 0
  let lastSkip: unknown = null
  // If the structure was cleared while running (the active project was changed; `resetSchemaScans` stops it), neither
  // what was read nor the end time is recorded.
  const epoch = schemaEpoch()
  const isReset = () => schemaEpoch() !== epoch
  const shouldStop = () => signal.aborted || isReset() || budget.reads >= SCAN_READ_LIMIT

  const found = (shape: string): boolean => {
    if (seen.has(shape)) {
      return false
    }

    seen.add(shape)
    onFound?.(seen.size)
    return true
  }

  /** A failure of just that collection is skipped. With many of them, it ends with an error. */
  const skip = (error: unknown): void => {
    if (isFatal(error)) {
      throw error
    }

    skipped += 1
    lastSkip = error

    if (skipped >= SCAN_SKIP_LIMIT) {
      throw error
    }
  }

  try {
    await loadSchema(database)

    const top = await listTopCollections(access, budget, shouldStop)

    if (!isReset()) {
      noteSchemaCollectionIds(database, '', top.ids, { complete: top.complete })
    }

    const queue: { path: string; depth: number }[] = []

    for (const id of top.ids) {
      if (found(id)) {
        queue.push({ path: id, depth: 1 })
      }
    }

    await pool(queue, SCAN_CONCURRENCY, shouldStop, async ({ path, depth }) => {
      let documents: SchemaDocument[]

      try {
        documents = await sampleDocuments(access, path, SCAN_DOCUMENTS, budget)
      } catch (e) {
        skip(e)
        return
      }

      if (isReset()) {
        return
      }

      const shape = collectionShapeOf(path)

      if (documents.length === 0) {
        if (shape !== null) {
          noteSchemaEmpty(database, shape)
        }
      } else {
        noteSchemaDocuments(documents)

        // Reads the sample and (above depth 3) the subcollection lists, so the light scan does not read them again.
        if (shape !== null) {
          noteSchemaSampled(database, shape)
        }
      }

      if (depth >= SCAN_DEPTH || shouldStop()) {
        return
      }

      let parents: string[]

      try {
        parents =
          documents.length === 0
            ? await listParents(access, path, SCAN_DOCUMENTS, budget)
            : documentPathsOf(documents, database)
      } catch (e) {
        skip(e)
        return
      }

      for (const parent of parents) {
        if (shouldStop()) {
          return
        }

        let ids: string[]

        try {
          ids = await listChildren(access, parent, budget)
        } catch (e) {
          skip(e)
          continue
        }

        if (isReset()) {
          return
        }

        noteSchemaChildren(database, parent, ids)

        for (const id of ids) {
          const shape = childShapeOf(parent, id)

          if (shape !== null && found(shape)) {
            queue.push({ path: `${parent}/${id}`, depth: depth + 1 })
          }
        }
      }
    })
  } catch (e) {
    console.log(e)
    return { outcome: 'error', found: seen.size, reads: budget.reads, error: e }
  }

  if (lastSkip !== null) {
    console.log(lastSkip)
  }

  if (isReset()) {
    return { outcome: 'stopped', found: seen.size, reads: budget.reads, error: null }
  }

  noteSchemaScan(database, { at: Date.now(), n: seen.size })

  return { outcome: signal.aborted ? 'stopped' : 'done', found: seen.size, reads: budget.reads, error: null }
}

/**
 * Runs `queue` with `workers` at a time. Jobs added to the queue by a job run too (breadth-first). With `shouldStop` it
 * takes no new jobs and waits for the running ones to finish. If a job throws, it takes no new jobs, and throws that
 * error after the running ones finish.
 */
async function pool<T>(
  queue: T[],
  workers: number,
  shouldStop: () => boolean,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let active = 0
  let failure: { error: unknown } | null = null

  await new Promise<void>((resolve) => {
    const pump = (): void => {
      while (failure === null && !shouldStop() && active < workers && queue.length > 0) {
        const item = queue.shift() as T

        active += 1
        work(item)
          .catch((error: unknown) => {
            failure ??= { error }
          })
          .finally(() => {
            active -= 1
            pump()
          })
      }

      if (active === 0) {
        resolve()
      }
    }

    pump()
  })

  if (failure !== null) {
    throw (failure as { error: unknown }).error
  }
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

// ---------------------------------------------------------------------------------------------------------------------
// The state of Scan: one per database, living in the tab (it continues after leaving the screen, the same as a run).
// The screen (jsQuery/JsQueryScan.tsx) reads it.

export type SchemaScanState =
  | { status: 'idle' }
  | { status: 'scanning'; found: number }
  | { status: 'failed'; error: unknown }

const IDLE: SchemaScanState = { status: 'idle' }
const scans = new Map<string, { state: SchemaScanState; controller: AbortController | null }>()
const scanListeners = new Set<() => void>()

function setScanState(database: string, state: SchemaScanState, controller: AbortController | null): void {
  scans.set(database, { state, controller })

  for (const listener of scanListeners) {
    listener()
  }
}

export function readSchemaScan(database: string): SchemaScanState {
  return scans.get(database)?.state ?? IDLE
}

export function subscribeSchemaScan(listener: () => void): () => void {
  scanListeners.add(listener)

  return () => {
    scanListeners.delete(listener)
  }
}

export function useSchemaScan(database: string): SchemaScanState {
  return useSyncExternalStore(
    subscribeSchemaScan,
    () => readSchemaScan(database),
    () => readSchemaScan(database),
  )
}

/** Starts Scan. Does nothing if it is already running. Returns the result when it ends (for analytics). */
export function startSchemaScan(access: ScanAccess): Promise<ScanResult> | null {
  const database = databaseOfTarget(access.target)

  if (readSchemaScan(database).status === 'scanning') {
    return null
  }

  const controller = new AbortController()

  setScanState(database, { status: 'scanning', found: 0 }, controller)

  return scanSchema(access, {
    signal: controller.signal,
    onFound: (found) => {
      if (scans.get(database)?.controller === controller) {
        setScanState(database, { status: 'scanning', found }, controller)
      }
    },
  }).then((result) => {
    if (scans.get(database)?.controller === controller) {
      setScanState(database, result.outcome === 'error' ? { status: 'failed', error: result.error } : IDLE, null)
    }

    return result
  })
}

/**
 * The active project was changed and the structure was cleared (utils/scriptStorage.ts): stops every running Scan and
 * removes past errors too.
 */
export function resetSchemaScans(): void {
  const running = Array.from(scans.values())

  scans.clear()
  stopLightScans()

  for (const { controller } of running) {
    controller?.abort()
  }

  for (const listener of scanListeners) {
    listener()
  }
}

/** ■: stops Scan. What was read stays. */
export function stopSchemaScan(database: string): void {
  scans.get(database)?.controller?.abort()
}

/** Removes the line of the past error, when the button is clicked again or the Gemini box is edited. */
export function clearSchemaScanError(database: string): void {
  if (readSchemaScan(database).status === 'failed') {
    setScanState(database, IDLE, null)
  }
}

/** Tests: clears the scan state. */
export function resetSchemaScanForTest(): void {
  for (const { controller } of scans.values()) {
    controller?.abort()
  }

  scans.clear()
  stopLightScans()
}
