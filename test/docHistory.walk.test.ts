import { describe, expect, it } from 'vitest'

import {
  HOUR,
  MINUTE,
  SECOND,
  formatTimestamp,
  parseTimestamp,
} from '../entrypoints/app.content/firestore/history/time'
import {
  findLastVersion,
  readCurrent,
  readVersionAt,
  retentionOf,
  walkBack,
} from '../entrypoints/app.content/firestore/history/walk'
import type { Version } from '../entrypoints/app.content/firestore/history/walk'
import { GoogleApiError } from '../utils/googleApi'
import type { FirestoreReadRequest } from '../utils/googleApi'

// **This is a regression test.** Reading the document history (firestore/history/walk.ts, 2026-10-23): the
// specification of new behavior. The fake Firestore is the list of write and delete events of one document, and it
// imitates the rules of PITR: it returns the state at the instant of `readTime`; for times older than 1 hour it accepts
// only whole minutes (otherwise `INVALID_ARGUMENT`); before the earliest version it is `FAILED_PRECONDITION`. What it
// pins: one version per read (a chain), stopping at creation and at the end of retention, versions merged per minute
// beyond 1 hour, one more try at the minute after microseconds were rejected, finding the last version of a deleted
// document, the number of reads, and any other error as it is.

const NOW = parseTimestamp('2026-10-23T12:00:00.000000Z') as bigint
const PATH = 'users/u1'

type Event = { at: bigint; fields: { [name: string]: { stringValue: string } } | null }

/**
 * The fake Firestore: holds the events (writes, deletes) in time order. `fineWindow` makes the window in which the
 * server accepts microsecond reads narrower than 1 hour (when our clock is slow).
 */
function fakeFirestore(events: Event[], { earliest = null as bigint | null, fineWindow = HOUR } = {}) {
  const sorted = [...events].sort((a, b) => (a.at < b.at ? -1 : 1))
  const log: string[] = []

  const stateAt = (t: bigint) => {
    let createTime: bigint | null = null
    let last: Event | null = null

    for (const event of sorted) {
      if (event.at > t) {
        break
      }

      if (event.fields === null) {
        createTime = null
      } else if (createTime === null) {
        createTime = event.at
      }

      last = event
    }

    if (last === null || last.fields === null || createTime === null) {
      return null
    }

    return {
      name: `projects/p/databases/(default)/documents/${PATH}`,
      fields: last.fields,
      createTime: formatTimestamp(createTime),
      updateTime: formatTimestamp(last.at),
    }
  }

  const read = async (request: FirestoreReadRequest) => {
    if (request.op !== 'getDocument' || request.path !== PATH) {
      throw new Error(`unexpected ${JSON.stringify(request)}`)
    }

    const t = request.readTime === undefined ? NOW : (parseTimestamp(request.readTime) as bigint)

    log.push(request.readTime ?? 'now')

    if (earliest !== null && t < earliest) {
      throw new GoogleApiError('FAILED_PRECONDITION', 'read_time is too old')
    }

    if (NOW - t > fineWindow && t % MINUTE !== 0n) {
      throw new GoogleApiError('INVALID_ARGUMENT', 'read_time must be a whole minute')
    }

    const state = stateAt(t)

    if (state === null) {
      throw new GoogleApiError('NOT_FOUND', 'no entity')
    }

    return state
  }

  return { read, log }
}

const ago = (micros: bigint) => NOW - micros
const write = (at: bigint, value: string): Event => ({ at, fields: { v: { stringValue: value } } })
const remove = (at: bigint): Event => ({ at, fields: null })
const now = () => NOW
const valuesOf = (versions: Version[]) => versions.map((version) => version.fields.v?.stringValue)

async function current(fake: ReturnType<typeof fakeFirestore>, counter = { reads: 0 }) {
  return (await readCurrent(fake.read, PATH, counter)) as Version
}

describe('walks back along the chain of versions', () => {
  it('within 1 hour: one version per read, stopping at creation (the read that finds nothing also counts as 1)', async () => {
    const fake = fakeFirestore([
      write(ago(50n * MINUTE + 123n), 'a'),
      write(ago(40n * MINUTE + 7n), 'b'),
      write(ago(30n * MINUTE), 'c'),
    ])
    const counter = { reads: 0 }
    const from = await current(fake, counter)
    const walked = await walkBack({ read: fake.read, path: PATH, from, limit: 10, earliest: null, now, counter })

    expect(valuesOf([from])).toEqual(['c'])
    expect(valuesOf(walked.versions)).toEqual(['b', 'a'])
    expect(walked.versions.every((version) => !version.coarse)).toBe(true)
    expect(walked.end).toEqual({ kind: 'created' })
    expect(counter.reads).toBe(4)
    // Reads 1µs before the version: right before the updateTime of the cursor.
    expect(fake.log[1]).toBe(formatTimestamp(ago(30n * MINUTE) - 1n))
  })

  it('beyond 1 hour, whole minutes: of several writes within one minute only the last one is visible', async () => {
    const minute = ago(3n * HOUR)
    const fake = fakeFirestore([
      write(minute + 10n * SECOND, 'a'),
      write(minute + 20n * SECOND, 'b'),
      write(minute + 40n * SECOND, 'c'),
      write(ago(2n * HOUR) + 5n * SECOND, 'd'),
    ])
    const counter = { reads: 0 }
    const walked = await walkBack({
      read: fake.read,
      path: PATH,
      from: await current(fake, counter),
      limit: 10,
      earliest: null,
      now,
      counter,
    })

    expect(valuesOf(walked.versions)).toEqual(['c'])
    expect(walked.versions[0]?.coarse).toBe(true)
    expect(walked.versions[0]?.readTime).toBe(formatTimestamp(ago(2n * HOUR)))
    expect(walked.end).toEqual({ kind: 'created' })
  })

  it('does not read before the earliest version: the end of retention', async () => {
    const earliest = ago(HOUR) + 10n * SECOND
    const fake = fakeFirestore([write(ago(2n * HOUR) + 30n * SECOND, 'old'), write(ago(30n * MINUTE), 'new')], {
      earliest,
    })
    const counter = { reads: 0 }
    const walked = await walkBack({
      read: fake.read,
      path: PATH,
      from: await current(fake, counter),
      limit: 10,
      earliest,
      now,
      counter,
    })

    // 1µs before the version of 30 minutes ago is within the retention period and can be read (the version at that time
    // was written 2 hours ago); what came before that version is outside the retention period.
    expect(valuesOf(walked.versions)).toEqual(['old'])
    expect(walked.end).toEqual({ kind: 'retention' })
    expect(counter.reads).toBe(2)
  })

  it('when the retention state is unknown, the rejection for being too old marks the end', async () => {
    const fake = fakeFirestore([write(ago(3n * HOUR), 'old'), write(ago(30n * MINUTE), 'new')], {
      earliest: ago(HOUR),
    })
    const counter = { reads: 0 }
    const walked = await walkBack({
      read: fake.read,
      path: PATH,
      from: await current(fake, counter),
      limit: 10,
      earliest: null,
      now,
      counter,
    })

    expect(valuesOf(walked.versions)).toEqual(['old'])
    expect(walked.end).toEqual({ kind: 'retention' })
    // A rejected read is not counted.
    expect(counter.reads).toBe(2)
  })

  it('reads once more at the whole minute when the server rejects a microsecond read (our clock is slow)', async () => {
    const fake = fakeFirestore([write(ago(2n * HOUR), 'a'), write(ago(53n * MINUTE) + 7n, 'b')], {
      fineWindow: 50n * MINUTE,
    })
    const counter = { reads: 0 }
    const walked = await walkBack({
      read: fake.read,
      path: PATH,
      from: await current(fake, counter),
      limit: 1,
      earliest: null,
      now,
      counter,
    })

    expect(valuesOf(walked.versions)).toEqual(['a'])
    expect(walked.versions[0]?.coarse).toBe(true)
    expect(fake.log.slice(1)).toEqual([
      formatTimestamp(ago(53n * MINUTE) + 6n),
      formatTimestamp(ago(53n * MINUTE) - (ago(53n * MINUTE) % MINUTE)),
    ])
  })

  it('`limit` versions at a time: no end while there are more, and it continues from the last version', async () => {
    const events = Array.from({ length: 15 }, (_, index) => write(ago(BigInt(45 - index * 2) * MINUTE), `v${index}`))
    const fake = fakeFirestore(events)
    const counter = { reads: 0 }
    const first = await walkBack({
      read: fake.read,
      path: PATH,
      from: await current(fake, counter),
      limit: 10,
      earliest: null,
      now,
      counter,
    })

    expect(first.versions).toHaveLength(10)
    expect(first.end).toBeNull()

    const second = await walkBack({
      read: fake.read,
      path: PATH,
      from: first.versions.at(-1) as Version,
      limit: 10,
      earliest: null,
      now,
      counter,
    })

    expect(valuesOf([...first.versions, ...second.versions])).toEqual(
      Array.from({ length: 14 }, (_, index) => `v${13 - index}`),
    )
    expect(second.end).toEqual({ kind: 'created' })
  })

  it('throws any other error as it is', async () => {
    const read = async () => {
      throw new GoogleApiError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED: no')
    }

    await expect(readCurrent(read, PATH, { reads: 0 })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  })
})

describe('the last version of a deleted document', () => {
  it('readCurrent is null when it does not exist now', async () => {
    const fake = fakeFirestore([write(ago(40n * MINUTE), 'a'), remove(ago(10n * MINUTE))])

    expect(await readCurrent(fake.read, PATH, { reads: 0 })).toBeNull()
  })

  it('when deleted within 1 hour, uses a grid to find a time when it existed and narrows it down to 1 second', async () => {
    const deletedAt = ago(10n * MINUTE) + 123_456n
    const fake = fakeFirestore([write(ago(40n * MINUTE), 'a'), write(ago(20n * MINUTE), 'b'), remove(deletedAt)])
    const counter = { reads: 0 }
    const found = await findLastVersion({ read: fake.read, path: PATH, earliest: ago(HOUR), now, counter })

    expect(valuesOf([found.version as Version])).toEqual(['b'])

    const existedAt = parseTimestamp(found.existedAt) as bigint
    const missingAt = parseTimestamp(found.missingAt) as bigint

    expect(existedAt < deletedAt && deletedAt <= missingAt).toBe(true)
    expect(missingAt - existedAt <= SECOND).toBe(true)
    expect(counter.reads).toBeLessThanOrEqual(3 + 12)
  })

  it('when deleted days ago (PITR), narrows it down to a whole minute', async () => {
    const deletedAt = ago(30n * HOUR) + 17n * SECOND
    const earliest = ago(7n * 24n * HOUR) + 30n * SECOND
    const fake = fakeFirestore([write(ago(72n * HOUR), 'a'), write(ago(40n * HOUR), 'b'), remove(deletedAt)], {
      earliest,
    })
    const counter = { reads: 0 }
    const found = await findLastVersion({ read: fake.read, path: PATH, earliest, now, counter })

    expect(valuesOf([found.version as Version])).toEqual(['b'])
    expect(found.version?.coarse).toBe(true)

    const existedAt = parseTimestamp(found.existedAt) as bigint
    const missingAt = parseTimestamp(found.missingAt) as bigint

    expect(existedAt < deletedAt && deletedAt <= missingAt).toBe(true)
    expect(missingAt - existedAt).toBe(MINUTE)
    expect(counter.reads).toBeLessThanOrEqual(25)
  })

  it('finds nothing when it did not exist anywhere in the retention period, reading only to the end of the grid (the earliest version)', async () => {
    const earliest = ago(HOUR) + 10n * SECOND
    const fake = fakeFirestore([], { earliest })
    const counter = { reads: 0 }
    const found = await findLastVersion({ read: fake.read, path: PATH, earliest, now, counter })

    expect(found).toEqual({ version: null, existedAt: null, missingAt: null })
    // 1, 5 and 15 minutes ago, and, since 1 hour ago is outside the retention period, once at its end (rounded up to a
    // whole minute).
    expect(counter.reads).toBe(4)
    expect(fake.log.every((readTime) => (parseTimestamp(readTime) as bigint) >= earliest)).toBe(true)
  })
})

describe('the version at a given time', () => {
  it('that version if there is one, null if it did not exist then, outOfRange outside the retention period', async () => {
    const earliest = ago(HOUR) + 10n * SECOND
    const fake = fakeFirestore([write(ago(40n * MINUTE), 'a'), write(ago(20n * MINUTE), 'b')], { earliest })
    const counter = { reads: 0 }
    const at = (micros: bigint) => readVersionAt({ read: fake.read, path: PATH, at: micros, earliest, now, counter })

    expect(valuesOf([(await at(ago(30n * MINUTE))).version as Version])).toEqual(['a'])
    expect(await at(ago(50n * MINUTE))).toEqual({ version: null, outOfRange: false })
    expect(await at(ago(2n * HOUR))).toEqual({ version: null, outOfRange: true })
    expect(counter.reads).toBe(2)
  })
})

describe('the retention state', () => {
  it('whether PITR is on, and the time of the earliest version', () => {
    expect(
      retentionOf({
        pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED',
        earliestVersionTime: '2026-10-16T12:00:00.5Z',
      }),
    ).toEqual({ pitr: 'enabled', earliest: parseTimestamp('2026-10-16T12:00:00.5Z') })
    // When it is off, the field may be missing altogether (gcloud documentation).
    expect(retentionOf({ earliestVersionTime: '2026-10-23T11:00:00Z' }).pitr).toBe('disabled')
    expect(retentionOf(null)).toEqual({ pitr: 'unknown', earliest: null })
  })
})
