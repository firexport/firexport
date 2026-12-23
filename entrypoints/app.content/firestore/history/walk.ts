import { GoogleApiError } from '../../../../utils/googleApi'
import type { FirestoreReadRequest } from '../../../../utils/googleApi'
import type { ValueObj } from '../value'
import {
  FINE_WINDOW,
  HOUR,
  MINUTE,
  SECOND,
  coarsen,
  floorMinute,
  formatTimestamp,
  nowMicros,
  parseTimestamp,
  readPointAt,
  readPointBefore,
} from './time'
import type { ReadPoint } from './time'

// Reads the past versions of one document (2026-10-23). It takes `read`: the dialog passes the background's
// `firestoreRead` (the user's Google account; these are billed reads. Since 2026-12-11 Console usage counts them on the
// "Firexport" row of that console tab, see noteGoogleApiCall in app.content/firestore/readMeter.ts), tests pass a fake
// version table (same shape as rename/scan.ts).
//
// **It walks the chain of versions backwards**, one version per read. Reading right before the `updateTime` of the
// current version (`readPointBefore`) returns the version before it, then it reads right before that version's
// `updateTime`, and so on. It does not scan times densely. Anything older than one hour can only be read at whole
// minutes, so **of several changes within a minute only the last one** is visible (`coarse`).
//
// For a document that does not exist now (it was deleted), it looks for the last time it existed (`findLastVersion`):
// it goes back over a grid to catch one point where the document existed, then bisects between that point and one where
// it did not. From the version found, the chain is the same.

/**
 * One version. Values are the wire values exactly as read from the server; a restore uses them as they are
 * (restore.ts).
 */
export type Version = {
  fields: { [name: string]: ValueObj }
  createTime: string
  updateTime: string
  /** The time at which this version was read (`readTime`). null for the current version. */
  readTime: string | null
  /** Read at a whole minute: earlier changes within that minute do not show in the history. */
  coarse: boolean
}

/**
 * Why the history ended. `created`: there was no document before that (the oldest version is its creation).
 * `retention`: the end of the retention period (1 hour with PITR disabled, 7 days with it enabled).
 */
export type HistoryEnd = { kind: 'created' } | { kind: 'retention' }

export type HistoryRead = (request: FirestoreReadRequest) => Promise<unknown>

/**
 * The state of PITR (`projects.databases.get`). If it could not be read it is `unknown` and `earliest` is null; then a
 * rejection for being too old marks the end.
 */
export type Retention = { pitr: 'enabled' | 'disabled' | 'unknown'; earliest: bigint | null }

export function retentionOf(database: unknown): Retention {
  if (typeof database !== 'object' || database === null) {
    return { pitr: 'unknown', earliest: null }
  }

  const value = database as { pointInTimeRecoveryEnablement?: unknown; earliestVersionTime?: unknown }

  return {
    // INFO: when disabled it is `POINT_IN_TIME_RECOVERY_DISABLED`, or the field is missing altogether (gcloud docs).
    pitr: value.pointInTimeRecoveryEnablement === 'POINT_IN_TIME_RECOVERY_ENABLED' ? 'enabled' : 'disabled',
    earliest: parseTimestamp(value.earliestVersionTime),
  }
}

/**
 * The box that counts reads. It is an estimate that follows the billing rules (reading a missing document is 1 too, a
 * rejected request is 0).
 */
type Counter = { reads: number }

type ReadAtResult =
  | { kind: 'version'; version: Version; point: ReadPoint }
  | { kind: 'missing'; point: ReadPoint }
  /** Firestore did not accept that time: it is outside the retention period. */
  | { kind: 'too_old' }

/** The current version. null if there is none (deleted, or only subcollections are left). */
export async function readCurrent(read: HistoryRead, path: string, counter: Counter): Promise<Version | null> {
  try {
    const document = await read({ op: 'getDocument', path })

    counter.reads += 1

    return versionOf(document, null, false)
  } catch (e) {
    if (codeOf(e) === 'NOT_FOUND') {
      counter.reads += 1
      return null
    }

    throw e
  }
}

/**
 * The versions before `from`, newest first, up to `limit`. If not all were read, `end` is null (more can be loaded).
 * Errors are thrown as they are (versions already read are dropped; the caller has the user press again).
 */
export async function walkBack({
  read,
  path,
  from,
  limit,
  earliest,
  now = nowMicros,
  counter,
}: {
  read: HistoryRead
  path: string
  from: Version
  limit: number
  earliest: bigint | null
  now?: () => bigint
  counter: Counter
}): Promise<{ versions: Version[]; end: HistoryEnd | null }> {
  const versions: Version[] = []
  let cursor = from

  while (versions.length < limit) {
    const updateTime = parseTimestamp(cursor.updateTime)

    if (updateTime === null) {
      throw new Error('unreadable updateTime')
    }

    const point = readPointBefore(updateTime, now(), earliest)

    if (point === null) {
      return { versions, end: { kind: 'retention' } }
    }

    const result = await readAt(read, path, point, counter)

    if (result.kind === 'too_old') {
      return { versions, end: { kind: 'retention' } }
    }

    if (result.kind === 'missing') {
      return { versions, end: { kind: 'created' } }
    }

    // INFO: the version read at that time is always older than the cursor (that is what Firestore means by it). If not,
    // we would circle in one place, so stop.
    if ((parseTimestamp(result.version.updateTime) ?? updateTime) >= updateTime) {
      throw new Error('version is not older')
    }

    versions.push(result.version)
    cursor = result.version
  }

  return { versions, end: null }
}

/**
 * The version at a given time (jump to a time). `version` is null if the document did not exist then, `outOfRange` if
 * the time is outside the retention period.
 */
export async function readVersionAt({
  read,
  path,
  at,
  earliest,
  now = nowMicros,
  counter,
}: {
  read: HistoryRead
  path: string
  at: bigint
  earliest: bigint | null
  now?: () => bigint
  counter: Counter
}): Promise<{ version: Version | null; outOfRange: boolean }> {
  const point = readPointAt(at, now(), earliest)

  if (point === null) {
    return { version: null, outOfRange: true }
  }

  const result = await readAt(read, path, point, counter)

  if (result.kind === 'too_old') {
    return { version: null, outOfRange: true }
  }

  return { version: result.kind === 'version' ? result.version : null, outOfRange: false }
}

/**
 * The ages to look back at when searching for a deleted document: dense nearby, sparse further away. The last one is
 * the end of the retention period (7 days).
 */
const PROBE_AGES: bigint[] = [
  MINUTE,
  5n * MINUTE,
  15n * MINUTE,
  HOUR,
  3n * HOUR,
  6n * HOUR,
  12n * HOUR,
  24n * HOUR,
  48n * HOUR,
  96n * HOUR,
  168n * HOUR,
]

/**
 * **The last version that existed** of a document that does not exist now. It reads back over the grid (`PROBE_AGES`)
 * to catch one point where the document existed, then bisects between that point (exists) and a newer one (does not
 * exist), down to 1 second within 55 minutes and to 1 minute beyond. So a change within that last second (or minute)
 * before the deletion can be missed. A document that only existed briefly between grid points is not found (jumping to
 * a time is there for that). `existedAt` and `missingAt` are the last time it existed and the first time it did not; it
 * was deleted in between.
 */
export async function findLastVersion({
  read,
  path,
  earliest,
  now = nowMicros,
  counter,
}: {
  read: HistoryRead
  path: string
  earliest: bigint | null
  now?: () => bigint
  counter: Counter
}): Promise<{ version: Version | null; existedAt: string | null; missingAt: string | null }> {
  const start = now()
  let missing = start
  let hit: { at: bigint; version: Version } | null = null

  for (const age of PROBE_AGES) {
    let point = readPointAt(start - age, now(), earliest)
    let isLast = false

    if (point === null) {
      // The grid went past the retention period: look once more at its very end (rounded up to a whole minute).
      if (earliest === null) {
        break
      }

      const edge = floorMinute(earliest) === earliest ? earliest : floorMinute(earliest) + MINUTE

      point = readPointAt(edge, now(), earliest)
      isLast = true

      if (point === null) {
        break
      }
    }

    if (point.at >= missing) {
      if (isLast) {
        break
      }

      continue
    }

    const result = await readAt(read, path, point, counter)

    if (result.kind === 'too_old') {
      break
    }

    if (result.kind === 'version') {
      hit = { at: result.point.at, version: result.version }
      break
    }

    missing = result.point.at

    if (isLast) {
      break
    }
  }

  if (hit === null) {
    return { version: null, existedAt: null, missingAt: null }
  }

  let low = hit.at
  let version = hit.version
  let high = missing

  for (;;) {
    const middle = snap((low + high) / 2n, now())

    if (middle <= low || middle >= high) {
      break
    }

    const result = await readAt(read, path, { at: middle, precise: now() - middle < FINE_WINDOW }, counter)

    if (result.kind === 'version') {
      low = result.point.at
      version = result.version
    } else if (result.kind === 'missing') {
      high = result.point.at
    } else {
      break
    }
  }

  return { version, existedAt: formatTimestamp(low), missingAt: formatTimestamp(high) }
}

/**
 * Puts a bisected time into a readable shape: rounded down to the second within 55 minutes, to the whole minute beyond.
 */
function snap(at: bigint, now: bigint): bigint {
  return now - at < FINE_WINDOW ? at - (at % SECOND) : floorMinute(at)
}

/**
 * Reads at that time. If a microsecond read is rejected because of the time (`INVALID_ARGUMENT`, `FAILED_PRECONDITION`:
 * our clock is behind the server's and the hour has passed), it reads once more at the whole minute; if that is
 * rejected too, the time is outside the retention period. Other errors are thrown as they are.
 */
async function readAt(read: HistoryRead, path: string, point: ReadPoint, counter: Counter): Promise<ReadAtResult> {
  try {
    const document = await read({ op: 'getDocument', path, readTime: formatTimestamp(point.at) })

    counter.reads += 1

    return { kind: 'version', version: versionOf(document, point.at, !point.precise), point }
  } catch (e) {
    const code = codeOf(e)

    if (code === 'NOT_FOUND') {
      counter.reads += 1
      return { kind: 'missing', point }
    }

    if (code === 'INVALID_ARGUMENT' || code === 'FAILED_PRECONDITION') {
      return point.precise ? readAt(read, path, coarsen(point), counter) : { kind: 'too_old' }
    }

    throw e
  }
}

function versionOf(document: unknown, readTime: bigint | null, coarse: boolean): Version {
  const value = (typeof document === 'object' && document !== null ? document : {}) as {
    fields?: unknown
    createTime?: unknown
    updateTime?: unknown
  }

  if (typeof value.createTime !== 'string' || typeof value.updateTime !== 'string') {
    throw new Error('unreadable document')
  }

  const fields =
    typeof value.fields === 'object' && value.fields !== null && !Array.isArray(value.fields)
      ? (value.fields as { [name: string]: ValueObj })
      : {}

  return {
    fields,
    createTime: value.createTime,
    updateTime: value.updateTime,
    readTime: readTime === null ? null : formatTimestamp(readTime),
    coarse,
  }
}

function codeOf(e: unknown): string | null {
  return e instanceof GoogleApiError ? e.code : null
}
