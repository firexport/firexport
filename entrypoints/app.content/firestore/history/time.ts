// Times of the document history (2026-10-23). Pure functions only.
//
// Firestore's PITR reads (`readTime`) are picky about the shape of the time: **any microsecond within the last hour**,
// and beyond that (only with PITR enabled, up to 7 days) **whole minutes**. `updateTime` arrives as text with
// microseconds, but `Date` has milliseconds and cannot express the point right before it (`− 1µs`). So all times are
// counted as **a BigInt of epoch microseconds**.
//
// The one-hour boundary is measured with our clock, which can differ from the server's, so with a margin of 5 minutes
// only the last 55 minutes are read at microsecond precision (beyond that, whole minutes). If the server still rejects
// it, the caller (walk.ts) reads once more at the minute.

export const SECOND = 1_000_000n
export const MINUTE = 60n * SECOND
export const HOUR = 60n * MINUTE

/** The window for reading at microsecond precision: one hour minus 5 minutes for clock difference. */
export const FINE_WINDOW = 55n * MINUTE

const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/

/** RFC 3339 (`Z`) → epoch microseconds. Anything below a microsecond (nanoseconds) is dropped. null if malformed. */
export function parseTimestamp(text: unknown): bigint | null {
  const match = typeof text === 'string' ? TIMESTAMP_PATTERN.exec(text) : null

  if (match === null) {
    return null
  }

  const [, year, month, day, hour, minute, second, fraction = ''] = match
  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second))

  if (!Number.isFinite(ms)) {
    return null
  }

  return BigInt(ms) * 1000n + BigInt(fraction.padEnd(6, '0').slice(0, 6))
}

/** Epoch microseconds → RFC 3339 (`Z`, six decimal places). This is the text sent as `readTime`. */
export function formatTimestamp(micros: bigint): string {
  const seconds = micros / SECOND
  const fraction = micros % SECOND
  const iso = new Date(Number(seconds) * 1000).toISOString()

  return `${iso.slice(0, 19)}.${fraction.toString().padStart(6, '0')}Z`
}

export function nowMicros(): bigint {
  return BigInt(Date.now()) * 1000n
}

export function floorMinute(micros: bigint): bigint {
  return micros - (micros % MINUTE)
}

/**
 * One time to read at: microseconds if `precise`, otherwise a whole minute (which returns the last version within that
 * minute).
 */
export type ReadPoint = { at: bigint; precise: boolean }

/**
 * Puts a time into the shape Firestore accepts: as is within 55 minutes, rounded down to a whole minute beyond that.
 * null if it is before `earliest` (the database's `earliestVersionTime`).
 */
export function readPointAt(at: bigint, now: bigint, earliest: bigint | null): ReadPoint | null {
  const point = now - at < FINE_WINDOW ? { at, precise: true } : { at: floorMinute(at), precise: false }

  return earliest !== null && point.at < earliest ? null : point
}

/**
 * The time at which to read **right before** a version (`updateTime`): `updateTime − 1µs` within 55 minutes, otherwise
 * the whole minute before it (if equal, 1 minute earlier). The version read at that time is always older than this one.
 * null if it is before `earliest` (the end of the retention period).
 */
export function readPointBefore(updateTime: bigint, now: bigint, earliest: bigint | null): ReadPoint | null {
  let point: ReadPoint

  if (now - updateTime < FINE_WINDOW) {
    point = { at: updateTime - 1n, precise: true }
  } else {
    const floor = floorMinute(updateTime)

    point = { at: floor === updateTime ? floor - MINUTE : floor, precise: false }
  }

  return earliest !== null && point.at < earliest ? null : point
}

/** The whole minute to read again when the server rejected a microsecond read. */
export function coarsen(point: ReadPoint): ReadPoint {
  return { at: floorMinute(point.at), precise: false }
}
