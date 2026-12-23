import { describe, expect, it } from 'vitest'

import {
  FINE_WINDOW,
  HOUR,
  MINUTE,
  coarsen,
  floorMinute,
  formatTimestamp,
  parseTimestamp,
  readPointAt,
  readPointBefore,
} from '../entrypoints/app.content/firestore/history/time'

// **This is a regression test.** The times of the document history (firestore/history/time.ts, 2026-10-23): the
// specification of new behavior. Firestore's PITR reads accept any time in microseconds within the last hour, and only
// whole minutes for anything older (the `readTime` documentation of REST `documents.get`). Only within 55 minutes by
// our clock (5 minutes of margin) do we read in microseconds.

const T = (text: string) => parseTimestamp(text) as bigint

describe('RFC 3339 ↔ microseconds', () => {
  it('reads 0, 3, 6 or 9 fractional digits as microseconds (dropping nanoseconds) and writes six digits', () => {
    expect(formatTimestamp(T('2026-10-23T03:47:09Z'))).toBe('2026-10-23T03:47:09.000000Z')
    expect(formatTimestamp(T('2026-10-23T03:47:09.6Z'))).toBe('2026-10-23T03:47:09.600000Z')
    expect(formatTimestamp(T('2026-10-23T03:47:09.609102Z'))).toBe('2026-10-23T03:47:09.609102Z')
    expect(formatTimestamp(T('2026-10-23T03:47:09.609102999Z'))).toBe('2026-10-23T03:47:09.609102Z')
  })

  it('null when it does not have the `Z` shape', () => {
    expect(parseTimestamp('2026-10-23T03:47:09+09:00')).toBeNull()
    expect(parseTimestamp('yesterday')).toBeNull()
    expect(parseTimestamp(undefined)).toBeNull()
  })

  it('subtracting 1µs crosses second, minute and day boundaries', () => {
    expect(formatTimestamp(T('2026-10-23T00:00:00Z') - 1n)).toBe('2026-10-22T23:59:59.999999Z')
  })
})

describe('the time at which to read right before a version', () => {
  const now = T('2026-10-23T12:00:00Z')

  it('within 55 minutes, 1µs before that version (a microsecond read)', () => {
    const updateTime = T('2026-10-23T11:30:00.123456Z')

    expect(readPointBefore(updateTime, now, null)).toEqual({ at: updateTime - 1n, precise: true })
  })

  it('older than 55 minutes, the whole minute before it', () => {
    const updateTime = T('2026-10-23T11:00:30.5Z')

    expect(readPointBefore(updateTime, now, null)).toEqual({ at: T('2026-10-23T11:00:00Z'), precise: false })
  })

  it('one more minute earlier when the version was written on a whole minute, since reading at that time returns that version', () => {
    const updateTime = T('2026-10-23T10:00:00Z')

    expect(readPointBefore(updateTime, now, null)).toEqual({ at: T('2026-10-23T09:59:00Z'), precise: false })
  })

  it('the boundary is 55 minutes', () => {
    expect(readPointBefore(now - FINE_WINDOW + 1n, now, null)?.precise).toBe(true)
    expect(readPointBefore(now - FINE_WINDOW, now, null)?.precise).toBe(false)
  })

  it('null when it is before the earliest version (`earliestVersionTime`): the end of the retention period', () => {
    // The real `earliestVersionTime` is not on a whole minute (now − the retention period).
    const earliest = now - HOUR + 10n * 1_000_000n

    expect(readPointBefore(earliest + 30n * 1_000_000n, now, earliest)).toBeNull()
    expect(readPointBefore(earliest + 2n * MINUTE, now, earliest)).not.toBeNull()
  })
})

describe('reading at a given time (going to a time)', () => {
  const now = T('2026-10-23T12:00:00Z')

  it('as it is within 55 minutes, rounded down to a whole minute beyond that', () => {
    expect(readPointAt(now - MINUTE, now, null)).toEqual({ at: now - MINUTE, precise: true })
    expect(readPointAt(T('2026-10-22T08:15:42.5Z'), now, null)).toEqual({
      at: T('2026-10-22T08:15:00Z'),
      precise: false,
    })
  })

  it('the whole minute to read again at (when the server rejected microseconds)', () => {
    expect(coarsen({ at: T('2026-10-23T11:05:59.999999Z'), precise: true })).toEqual({
      at: T('2026-10-23T11:05:00Z'),
      precise: false,
    })
    expect(floorMinute(T('2026-10-23T11:05:00Z'))).toBe(T('2026-10-23T11:05:00Z'))
  })
})
