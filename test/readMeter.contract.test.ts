import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  DATABASE_LEVEL,
  MINUTE_SLOT,
  READ_METER_KEY_PREFIX,
  READ_METER_TRIMMED_KEY,
  READ_SOURCES,
  SOURCE_KIND,
  clearReadMeterSessions,
  isReadMeterKey,
  keepDatabases,
  minuteOf,
  projectOfDatabase,
  readMeterKey,
  readReadMeterSessions,
  readReadMeterTrimmedBefore,
  toReadMeterSession,
  watchReadMeterSessions,
  watchReadMeterTrimmedBefore,
  wildcardCollectionPath,
} from '../utils/readMeter'
import type { ReadMeterSession } from '../utils/readMeter'

// **This is a regression test.** The stored shape of the read meter (2026-09-26): the contract (utils/readMeter.ts)
// between the writing side (the content script of a console tab) and the reading side (the extension page). The key
// prefix and the field names are a contract from the moment they ship, so they are pinned here.
//
// The rules of the reading side: an unknown shape drops the whole session (null), a number is accepted only if it is a
// safe integer of 0 or more, and any other entry is dropped. It does not throw: a value written by another version of
// the extension, or edited by hand, must not break the page.

const DB = 'projects/firexport-test/databases/(default)'
const T0 = Date.parse('2026-09-26T03:00:00Z')

function session(over: Partial<ReadMeterSession> = {}): ReadMeterSession {
  return {
    v: 1,
    id: 's-1',
    startedAt: T0,
    updatedAt: T0 + 60_000,
    closedAt: null,
    lastDatabase: DB,
    counts: { [DB]: { fx_types: { listen: 30, document_list: 23 }, [DATABASE_LEVEL]: { collection_list: 1 } } },
    liveUpdates: { [DB]: 2 },
    watching: { [DB]: 2 },
    timeline: { [DB]: [[minuteOf(T0), 54, 0, 1, 0]] },
    ...over,
  }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('keys', () => {
  it('the prefix is a contract', () => {
    expect(READ_METER_KEY_PREFIX).toBe('readMeter:')
    expect(readMeterKey('abc')).toBe('readMeter:abc')
  })

  it('a key that is only the prefix, or any other key, is not a session key', () => {
    expect(isReadMeterKey('readMeter:abc')).toBe(true)
    expect(isReadMeterKey('readMeter:')).toBe(false)
    expect(isReadMeterKey('exportOptions')).toBe(false)
    expect(isReadMeterKey('xreadMeter:abc')).toBe(false)
  })

  // 2026-09-26. The marker for when sessions were deleted because of size. The key is **outside** the prefix, so it is
  // not read as a session.
  it('the key of the trimmed marker is a contract, and is not a session key', () => {
    expect(READ_METER_TRIMMED_KEY).toBe('readMeterTrimmedBefore')
    expect(isReadMeterKey(READ_METER_TRIMMED_KEY)).toBe(false)
  })

  it('a path with its document ID segments folded: the limit of the writing side and the grouping of the reading side make the same shape', () => {
    expect(wildcardCollectionPath('users/u1/orders')).toBe('users/*/orders')
    expect(wildcardCollectionPath('a/b/c/d/e')).toBe('a/*/c/*/e')
    expect(wildcardCollectionPath('users')).toBe('users')
    expect(wildcardCollectionPath(DATABASE_LEVEL)).toBe(DATABASE_LEVEL)
  })

  // Console usage, 2026-12-11: the checks before a write and Firexport's reads (reads), and writes and deletes (by the
  // console and by Firexport) were added. The first six keep their order, and each new source was inserted at the place
  // of its kind. Stored values are read by name, so the order is only the order on the screen (the rows by cause). On
  // 2026-12-12 the Panel view filter (`panel_filter`) was inserted after the document ID list. On 2026-12-16 the script
  // sources (`script*`) were inserted after Firexport in each kind. On 2026-12-19 the read units of scripts
  // (`script_units`) were inserted after the query editor.
  it('the order of the sources is a contract', () => {
    expect(READ_SOURCES).toEqual([
      'listen',
      'run_query',
      'document_list',
      'panel_filter',
      'collection_list',
      'kind_query',
      'write_check',
      'firexport_read',
      'script',
      'pipeline',
      'script_units',
      'write',
      'firexport_write',
      'script_write',
      'delete',
      'firexport_delete',
      'script_delete',
    ])
  })

  it('every source has one kind: reads, read units, writes or deletes. Its slot in the minute record is the slot of that kind', () => {
    expect(Object.fromEntries(READ_SOURCES.map((source) => [source, SOURCE_KIND[source]]))).toEqual({
      listen: 'reads',
      run_query: 'reads',
      document_list: 'reads',
      panel_filter: 'reads',
      collection_list: 'reads',
      kind_query: 'reads',
      write_check: 'reads',
      firexport_read: 'reads',
      script: 'reads',
      pipeline: 'readUnits',
      script_units: 'readUnits',
      write: 'writes',
      firexport_write: 'writes',
      script_write: 'writes',
      delete: 'deletes',
      firexport_delete: 'deletes',
      script_delete: 'deletes',
    })
    expect(MINUTE_SLOT).toEqual({ reads: 1, readUnits: 2, writes: 3, deletes: 4 })
  })

  it('minutes are cut in UTC', () => {
    expect(minuteOf(T0 + 59_999)).toBe(T0)
    expect(minuteOf(T0 + 60_000)).toBe(T0 + 60_000)
  })
})

describe('toReadMeterSession', () => {
  it('returns an intact session as is', () => {
    expect(toReadMeterSession(session())).toEqual(session())
  })

  it.each([
    ['null', null],
    ['an array', [session()]],
    ['a string', 'readMeter'],
    ['another version (v 2)', { ...session(), v: 2 }],
    ['no version', { ...session(), v: undefined }],
    ['an empty id', { ...session(), id: '' }],
    ['an id that is not a string', { ...session(), id: 1 }],
    ['no startedAt', { ...session(), startedAt: undefined }],
    ['updatedAt is 0', { ...session(), updatedAt: 0 }],
    ['updatedAt is NaN', { ...session(), updatedAt: Number.NaN }],
  ])('%s → null', (_label, stored) => {
    expect(toReadMeterSession(stored)).toBeNull()
  })

  it('drops negative, fractional, NaN and string counts, and only those entries', () => {
    const stored = session({
      counts: {
        [DB]: {
          fx_types: {
            listen: 3,
            document_list: -1,
            collection_list: 1.5,
            kind_query: Number.NaN,
            pipeline: '2' as any,
          },
        },
      },
    })

    expect(toReadMeterSession(stored)?.counts).toEqual({ [DB]: { fx_types: { listen: 3 } } })
  })

  it('drops unknown sources and 0, and leaves out collections and databases that end up empty', () => {
    const stored = session({
      counts: {
        [DB]: { a: { listen: 0, unknown: 5 } as any, b: { kind_query: 1 } },
        'projects/p/databases/other': { c: { made_up: 3 } as any },
      },
    })

    expect(toReadMeterSession(stored)?.counts).toEqual({ [DB]: { b: { kind_query: 1 } } })
  })

  it('keeps only the minute records with the right shape', () => {
    const stored = session({
      timeline: {
        [DB]: [[T0, 1, 0, 0, 0], [0, 1, 0, 0, 0], [T0 + 60_000, -1, 0, 0, 0], 'x', [T0 + 120_000, 2, 3, 4, 5]] as any,
        'projects/p/databases/other': 'not an array' as any,
      },
    })

    expect(toReadMeterSession(stored)?.timeline).toEqual({
      [DB]: [
        [T0, 1, 0, 0, 0],
        [T0 + 120_000, 2, 3, 4, 5],
      ],
    })
  })

  // Versions before 2026-12-11 wrote three slots per minute (`[minute, reads, read units]`). Such a record is read with
  // writes and deletes as 0. If only the last two slots are wrong, only those slots become 0 (the reads are kept as
  // long as the first three slots are right).
  it('reads an old three-slot minute record with writes and deletes as 0, and when only a write or delete slot is wrong, only that slot becomes 0', () => {
    const stored = session({
      timeline: {
        [DB]: [
          [T0, 7, 1],
          [T0 + 60_000, 2, 0, -1, 'x'],
          [T0 + 120_000, 0, 0, 3],
        ] as any,
      },
    })

    expect(toReadMeterSession(stored)?.timeline).toEqual({
      [DB]: [
        [T0, 7, 1, 0, 0],
        [T0 + 60_000, 2, 0, 0, 0],
        [T0 + 120_000, 0, 0, 3, 0],
      ],
    })
  })

  // From the 2026-09-26 review. A collection path is user data. If `__proto__` comes back from storage (JSON.parse
  // makes it an own property), putting it into `{}` changes the prototype instead of adding a property. The reading
  // side also collects into a map without a prototype.
  it('reads the `__proto__` and `constructor` collections as own properties and does not touch the prototype', () => {
    const stored = JSON.parse(
      JSON.stringify({ ...session(), counts: {} }).replace(
        '"counts":{}',
        `"counts":{"${DB}":{"__proto__":{"listen":3},"constructor":{"collection_list":2}}}`,
      ),
    )

    const byCollection = toReadMeterSession(stored)?.counts[DB] ?? {}

    expect(Object.hasOwn(byCollection, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(byCollection, '__proto__')?.value).toEqual({ listen: 3 })
    expect(byCollection.constructor).toEqual({ collection_list: 2 })
    expect(({} as Record<string, unknown>).listen).toBeUndefined()
  })

  it('closedAt and lastDatabase become null when malformed; liveUpdates and watching keep only numbers', () => {
    const stored = {
      ...session(),
      closedAt: 'yesterday',
      lastDatabase: '',
      liveUpdates: { [DB]: -2, other: 3 },
      watching: { [DB]: 1.5, other: 0 },
    }

    expect(toReadMeterSession(stored)).toMatchObject({
      closedAt: null,
      lastDatabase: null,
      liveUpdates: { other: 3 },
      watching: { other: 0 },
    })
  })
})

describe('readReadMeterSessions', () => {
  it('reads only session keys, and only those with the right shape', async () => {
    await fakeBrowser.storage.local.set({
      [readMeterKey('a')]: session({ id: 'a' }),
      [readMeterKey('b')]: { v: 9 },
      'readMeter:': session({ id: 'prefix-only' }),
      exportOptions: session({ id: 'not-mine' }),
      analyticsQueue: [],
    })

    const sessions = await readReadMeterSessions()

    expect(sessions.map((s) => s.id)).toEqual(['a'])
  })

  it('returns an empty list when there is nothing', async () => {
    await expect(readReadMeterSessions()).resolves.toEqual([])
  })

  it('returns an empty list when the read fails, without throwing', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'))

    await expect(readReadMeterSessions()).resolves.toEqual([])
  })
})

describe('watchReadMeterSessions', () => {
  it('reports changed sessions and the IDs of deleted sessions. Ignores other keys', async () => {
    const changes: Array<{ updated: string[]; removed: string[] }> = []
    const stop = watchReadMeterSessions(({ updated, removed }) => {
      changes.push({ updated: updated.map((s) => s.id), removed })
    })

    await fakeBrowser.storage.local.set({ [readMeterKey('a')]: session({ id: 'a' }) })
    await fakeBrowser.storage.local.set({ exportOptions: {} })
    await fakeBrowser.storage.local.remove(readMeterKey('a'))

    await vi.waitFor(() => expect(changes).toHaveLength(2))
    expect(changes).toEqual([
      { updated: ['a'], removed: [] },
      { updated: [], removed: ['a'] },
    ])

    stop()
    await fakeBrowser.storage.local.set({ [readMeterKey('b')]: session({ id: 'b' }) })
    expect(changes).toHaveLength(2)
  })

  it('reports a session that changed to an unknown shape as deleted, so that the reading side does not hold on to the old value', async () => {
    const removed: string[] = []
    watchReadMeterSessions((change) => removed.push(...change.removed))

    await fakeBrowser.storage.local.set({ [readMeterKey('a')]: { v: 2 } })

    await vi.waitFor(() => expect(removed).toEqual(['a']))
  })

  it('ignores areas other than local', async () => {
    const listener = vi.fn()
    watchReadMeterSessions(listener)

    await fakeBrowser.storage.sync.set({ [readMeterKey('a')]: session({ id: 'a' }) })
    // The notification can come late, so a local write follows, and when that one arrives we check that nothing came
    // for sync.
    await fakeBrowser.storage.local.set({ [readMeterKey('b')]: session({ id: 'b' }) })

    await vi.waitFor(() => expect(listener).toHaveBeenCalled())
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0]?.[0].updated.map((s: ReadMeterSession) => s.id)).toEqual(['b'])
  })
})

describe('the trimmed marker (READ_METER_TRIMMED_KEY)', () => {
  it('reads it: null when it is missing, malformed or the read fails', async () => {
    await expect(readReadMeterTrimmedBefore()).resolves.toBeNull()

    await fakeBrowser.storage.local.set({ [READ_METER_TRIMMED_KEY]: T0 })
    await expect(readReadMeterTrimmedBefore()).resolves.toBe(T0)

    await fakeBrowser.storage.local.set({ [READ_METER_TRIMMED_KEY]: 'yesterday' })
    await expect(readReadMeterTrimmedBefore()).resolves.toBeNull()

    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'))
    await expect(readReadMeterTrimmedBefore()).resolves.toBeNull()
  })

  it('reports a change, and null when it is deleted. Ignores other keys', async () => {
    const heard: Array<number | null> = []
    const stop = watchReadMeterTrimmedBefore((value) => heard.push(value))

    await fakeBrowser.storage.local.set({ [READ_METER_TRIMMED_KEY]: T0 })
    await fakeBrowser.storage.local.set({ exportOptions: {} })
    await fakeBrowser.storage.local.remove(READ_METER_TRIMMED_KEY)

    await vi.waitFor(() => expect(heard).toEqual([T0, null]))

    stop()
    await fakeBrowser.storage.local.set({ [READ_METER_TRIMMED_KEY]: T0 + 1 })
    expect(heard).toEqual([T0, null])
  })
})

// Decided 2026-09-27: the console's `Console usage` tab (`Read meter` until 2026-12-11) can be hidden from the read
// meter page. The console tab (checkAndRender.tsx) and the read meter page (useConsoleTabToggle.tsx) both look at this
// one key. The key name is a contract (if it changes, the tab comes back for everyone who hid it).
describe('hiding the console tab (READ_METER_TAB_HIDDEN_KEY) (regression)', () => {
  it('the key name is readMeterTabHidden and it is not read as a session key', async () => {
    const readMeter = await import('../utils/readMeter')

    expect(readMeter.READ_METER_TAB_HIDDEN_KEY).toBe('readMeterTabHidden')
    expect(readMeter.isReadMeterKey(readMeter.READ_METER_TAB_HIDDEN_KEY)).toBe(false)
  })

  it('is shown (false) when the key is missing. Hiding writes true, and showing it again deletes the key', async () => {
    const readMeter = await import('../utils/readMeter')

    expect(await readMeter.readReadMeterTabHidden()).toBe(false)

    await readMeter.setReadMeterTabHidden(true)
    expect(await fakeBrowser.storage.local.get('readMeterTabHidden')).toEqual({ readMeterTabHidden: true })
    expect(await readMeter.readReadMeterTabHidden()).toBe(true)

    await readMeter.setReadMeterTabHidden(false)
    expect(await fakeBrowser.storage.local.get(null)).toEqual({})
    expect(await readMeter.readReadMeterTabHidden()).toBe(false)
  })

  it("is shown for a value other than true and for a failed read: a failed read does not remove the tab from the user's console", async () => {
    const readMeter = await import('../utils/readMeter')

    await fakeBrowser.storage.local.set({ readMeterTabHidden: 'true' })
    expect(await readMeter.readReadMeterTabHidden()).toBe(false)

    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'))
    expect(await readMeter.readReadMeterTabHidden()).toBe(false)
  })

  it('throws when the write fails: it must not say it worked while the tab stays as it was', async () => {
    const readMeter = await import('../utils/readMeter')

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await expect(readMeter.setReadMeterTabHidden(true)).rejects.toThrow('quota')
  })

  it('reports a change: true when hidden, false when deleted. Ignores other keys and areas other than local', async () => {
    const readMeter = await import('../utils/readMeter')
    const seen: boolean[] = []
    const stop = readMeter.watchReadMeterTabHidden((hidden) => {
      seen.push(hidden)
    })

    await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    await fakeBrowser.storage.local.set({ exportOptions: {} })
    await fakeBrowser.storage.sync.set({ readMeterTabHidden: false })
    await fakeBrowser.storage.local.remove('readMeterTabHidden')

    stop()
    await fakeBrowser.storage.local.set({ readMeterTabHidden: true })

    expect(seen).toEqual([true, false])
  })
})

// 2026-12-13, Free: the active project only (header comment of utils/readMeter.ts). What the page uses to hide
// (`keepDatabases`), and what deletes when the active project changes (`clearReadMeterSessions`:
// google/projectSwitch.ts of the background; the receiving side is in google.message.test.ts).
describe('Free: the active project only (2026-12-13)', () => {
  const OTHER = 'projects/other-project/databases/(default)'

  it('projectOfDatabase: the project of a database name, null when malformed', () => {
    expect(projectOfDatabase(DB)).toBe('firexport-test')
    expect(projectOfDatabase('projects/p/databases/named-db')).toBe('p')
    expect(projectOfDatabase('projects/p')).toBeNull()
    expect(projectOfDatabase('')).toBeNull()
  })

  it('keepDatabases: removes from all four places together, sets lastDatabase to null when that database was removed, and returns the same object when there is nothing to remove', () => {
    const both = session({
      lastDatabase: OTHER,
      counts: { [DB]: { users: { listen: 1 } }, [OTHER]: { logs: { listen: 2 } } },
      liveUpdates: { [DB]: 1, [OTHER]: 2 },
      watching: { [OTHER]: 3 },
      timeline: { [DB]: [[T0, 1, 0, 0, 0]], [OTHER]: [[T0, 2, 0, 0, 0]] },
    })

    const kept = keepDatabases(both, (database) => database === DB)

    expect(kept).toEqual({
      ...both,
      lastDatabase: null,
      counts: { [DB]: { users: { listen: 1 } } },
      liveUpdates: { [DB]: 1 },
      watching: {},
      timeline: { [DB]: [[T0, 1, 0, 0, 0]] },
    })
    // The input is unchanged.
    expect(Object.keys(both.counts)).toEqual([DB, OTHER])
    expect(keepDatabases(both, () => true)).toBe(both)
  })

  it('clearReadMeterSessions: deletes every session and the trimmed marker, and leaves the tab hiding key and other keys', async () => {
    await fakeBrowser.storage.local.set({
      [readMeterKey('a')]: session({ id: 'a' }),
      [readMeterKey('b')]: { broken: true },
      [READ_METER_TRIMMED_KEY]: T0,
      readMeterTabHidden: true,
      googleFreeProject: 'firexport-test',
    })

    await clearReadMeterSessions()

    expect(await fakeBrowser.storage.local.get(null)).toEqual({
      readMeterTabHidden: true,
      googleFreeProject: 'firexport-test',
    })
  })

  it('clearReadMeterSessions: throws when the deletion fails (so the side that switches does not switch)', async () => {
    await fakeBrowser.storage.local.set({ [readMeterKey('a')]: session({ id: 'a' }) })
    vi.spyOn(fakeBrowser.storage.local, 'remove').mockRejectedValueOnce(new Error('boom'))

    await expect(clearReadMeterSessions()).rejects.toThrow('boom')
  })
})
