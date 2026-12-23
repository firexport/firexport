import { describe, expect, it } from 'vitest'
import {
  CHART_MAX_BUCKETS,
  addLocalDays,
  chartBuckets,
  defaultDatabase,
  listDatabases,
  parseDatabase,
  periodStart,
  periodTotals,
  sessionTotals,
  sessionsInPeriod,
  sourceTotals,
  startOfLocalDay,
  topCollections,
  trimmedSince,
  windowStart,
} from '../entrypoints/meter/aggregate'
import { niceCeiling } from '../entrypoints/meter/Dashboard'
import { DATABASE_LEVEL, READ_METER_COARSE_MS, minuteOf } from '../utils/readMeter'
import type { ReadMeterSession, ReadMinute } from '../utils/readMeter'

// This is a regression test (2026-09-26, the read meter, the spec of a new behavior; rebuilt 2026-12-11 as "Console
// usage", where writes and deletes were added and the user picks the period). The numbers the extension page derives
// from the session records.
//
// Times are made with the **local constructor** (`new Date(y, m, d, h, min)`), so that "local midnight" means the same
// thing whatever the time zone of the machine that runs the tests. Minute records are cut in UTC, as on the writing
// side (`minuteOf`).

const DB = 'projects/demo/databases/(default)'
const OTHER = 'projects/demo/databases/orders-db'

/** 2026-09-26 15:00 local. */
const NOW = new Date(2026, 8, 26, 15, 0).getTime()

function local(day: number, hour: number, minute = 0): number {
  return new Date(2026, 8, day, hour, minute).getTime()
}

function session(overrides: Partial<ReadMeterSession> = {}): ReadMeterSession {
  return {
    v: 1,
    id: 's1',
    startedAt: local(26, 14),
    updatedAt: local(26, 14, 30),
    closedAt: null,
    lastDatabase: DB,
    counts: {},
    liveUpdates: {},
    watching: {},
    timeline: {},
    ...overrides,
  }
}

function minute(at: number, reads: number, readUnits = 0, writes = 0, deletes = 0): ReadMinute {
  return [minuteOf(at), reads, readUnits, writes, deletes]
}

describe('Console usage: the totals of one session', () => {
  it('adds up per source and groups into kinds (reads, writes, deletes, read units), and never adds kinds together', () => {
    const totals = sessionTotals(
      session({
        counts: {
          [DB]: {
            // The mask query of the Panel view filter card (2026-12-12): it is a read.
            users: { listen: 23, document_list: 23, panel_filter: 4, write: 2, write_check: 2 },
            // The query builder (2026-10-20): the first 50 are Listen and the whole result is runQuery. Both are reads.
            orders: { listen: 50, run_query: 66, collection_list: 60, delete: 1, write_check: 1 },
            // What Firexport called through OAuth (2026-12-11): it goes into the same kinds.
            logs: { firexport_read: 4, firexport_write: 3, firexport_delete: 1 },
            [DATABASE_LEVEL]: {
              kind_query: 1,
              collection_list: 1,
              pipeline: 7,
              // Scripts (2026-12-16): the document counts go into reads, writes and deletes. The read units that an
              // Enterprise pipeline reports in its response (2026-12-19) go into read units.
              script: 9,
              script_units: 5,
              script_write: 2,
              script_delete: 3,
            },
          },
          [OTHER]: { logs: { listen: 999 } },
        },
        liveUpdates: { [DB]: 5 },
        watching: { [DB]: 2 },
      }),
      DB,
    )

    expect(totals.bySource).toEqual({
      listen: 73,
      run_query: 66,
      document_list: 23,
      panel_filter: 4,
      collection_list: 61,
      kind_query: 1,
      write_check: 3,
      firexport_read: 4,
      script: 9,
      pipeline: 7,
      script_units: 5,
      write: 2,
      firexport_write: 3,
      script_write: 2,
      delete: 1,
      firexport_delete: 1,
      script_delete: 3,
    })
    expect(totals.reads).toBe(244)
    expect(totals.readUnits).toBe(12)
    expect(totals.writes).toBe(7)
    expect(totals.deletes).toBe(5)
    expect(totals.liveUpdates).toBe(5)
    expect(totals.watching).toBe(2)
  })

  it('a session that did not use that database is all 0', () => {
    const totals = sessionTotals(session({ counts: { [OTHER]: { logs: { listen: 3, write: 1 } } } }), DB)

    expect(totals).toMatchObject({ reads: 0, readUnits: 0, writes: 0, deletes: 0, liveUpdates: 0 })
  })
})

describe('Console usage: totals per period (local dates)', () => {
  const sessions = [
    session({
      id: 'today',
      timeline: {
        [DB]: [minute(local(26, 0, 0), 10, 0, 1), minute(local(26, 14, 5), 5, 3, 0, 1)],
        [OTHER]: [minute(local(26, 14, 5), 1000)],
      },
    }),
    session({
      id: 'yesterday',
      updatedAt: local(25, 23, 59),
      timeline: { [DB]: [minute(local(25, 23, 59), 7, 0, 2)] },
    }),
    session({
      id: 'week-edge',
      updatedAt: local(20, 0, 0),
      // 9/20 00:00 is the first minute of the "last 7 days" (9/20 to 9/26), and 9/19 23:59 is outside.
      timeline: { [DB]: [minute(local(19, 23, 59), 100), minute(local(20, 0, 0), 20)] },
    }),
    session({
      id: 'old',
      updatedAt: local(1, 12),
      // 9/1 is inside the 30-day window (8/28 to 9/26), and 8/27 is outside.
      timeline: { [DB]: [minute(new Date(2026, 7, 27, 12).getTime(), 5000), minute(local(1, 12), 300)] },
    }),
  ]

  it('cuts today, 7 days and 30 days at local midnight and adds up each kind separately', () => {
    const totals = periodTotals(sessions, DB, NOW)

    expect(totals.today).toEqual({ reads: 15, readUnits: 3, writes: 1, deletes: 1 })
    expect(totals.last7Days).toEqual({ reads: 42, readUnits: 3, writes: 3, deletes: 1 })
    expect(totals.last30Days).toEqual({ reads: 442, readUnits: 3, writes: 3, deletes: 1 })
  })

  it('old records (three slots per minute, from before 2026-12-11) have 0 writes and deletes', () => {
    const old = [session({ timeline: { [DB]: [[minuteOf(local(26, 9)), 6, 1] as unknown as ReadMinute] } })]

    expect(periodTotals(old, DB, NOW).today).toEqual({ reads: 6, readUnits: 1, writes: 0, deletes: 0 })
  })

  it('puts minutes later than now (a machine whose clock was set back) into today', () => {
    const future = [session({ timeline: { [DB]: [minute(local(27, 9), 4)] } })]

    expect(periodTotals(future, DB, NOW).today.reads).toBe(4)
  })

  it('the start of a period: midnight today, and midnight of the 7th and 30th day counting today', () => {
    expect(periodStart('today', NOW)).toBe(local(26, 0))
    expect(periodStart('last7Days', NOW)).toBe(local(20, 0))
    expect(periodStart('last30Days', NOW)).toBe(windowStart(NOW))
    expect(windowStart(NOW)).toBe(new Date(2026, 7, 28).getTime())
  })
})

describe('Console usage: the bars of the selected period', () => {
  const sessions = [
    session({
      id: 'today',
      timeline: {
        [DB]: [minute(local(26, 0, 0), 10), minute(local(26, 14, 5), 5, 3, 2, 1)],
      },
    }),
    session({
      id: 'yesterday',
      updatedAt: local(25, 23, 59),
      timeline: { [DB]: [minute(local(25, 23, 59), 7)] },
    }),
    session({
      id: 'week-edge',
      updatedAt: local(20, 0, 0),
      timeline: { [DB]: [minute(local(19, 23, 59), 100), minute(local(20, 0, 0), 20)] },
    }),
  ]

  it("today is 24 buckets of one hour from midnight: yesterday's minutes are left out, and the bucket that contains now is the one read out first", () => {
    const chart = chartBuckets(sessions, DB, 'today', NOW, null)

    expect(chart.step).toBe('hour')
    expect(chart.buckets).toHaveLength(24)
    expect(chart.buckets[0]).toEqual({ start: local(26, 0), reads: 10, readUnits: 0, writes: 0, deletes: 0 })
    expect(chart.buckets[14]).toEqual({ start: local(26, 14), reads: 5, readUnits: 3, writes: 2, deletes: 1 })
    expect(chart.buckets[23]?.start).toBe(local(26, 23))
    expect(chart.current).toBe(15)
    expect(chart.buckets.reduce((sum, bucket) => sum + bucket.reads, 0)).toBe(15)
  })

  it('minutes later than now today (a clock that went over to the next day) go into the last bucket', () => {
    const chart = chartBuckets([session({ timeline: { [DB]: [minute(local(27, 9), 4)] } })], DB, 'today', NOW, null)

    expect(chart.buckets[23]?.reads).toBe(4)
  })

  it('7 and 30 days are one bucket per day from the oldest, the last bucket is today, and days without numbers have a bucket too', () => {
    const week = chartBuckets(sessions, DB, 'last7Days', NOW, null)

    expect(week.step).toBe('day')
    expect(week.buckets).toHaveLength(7)
    expect(week.current).toBe(6)
    expect(week.buckets[0]).toMatchObject({ start: local(20, 0), reads: 20 })
    // 23:59 and 00:00 of the next day are different buckets.
    expect(week.buckets[5]).toMatchObject({ start: local(25, 0), reads: 7 })
    expect(week.buckets[6]).toMatchObject({ start: local(26, 0), reads: 15, writes: 2, deletes: 1 })
    expect(week.buckets[3]).toMatchObject({ reads: 0, writes: 0 })

    const month = chartBuckets(sessions, DB, 'last30Days', NOW, null)

    expect(month.buckets).toHaveLength(30)
    expect(month.buckets[0]?.start).toBe(addLocalDays(startOfLocalDay(NOW), -29))
    expect(month.buckets[22]).toMatchObject({ start: local(19, 0), reads: 100 })
  })

  // Review of 2026-09-26. The writing side merges the old minutes of a session over the limit into 15-minute buckets.
  // Only the start of a bucket is looked at when adding up, so it still comes out right, and a 15-minute bucket never
  // crosses local midnight (every time zone offset is a multiple of 15 minutes).
  it('15-minute buckets (old minutes merged by the writing side) are assigned to a date by their start too', () => {
    const coarse = (at: number, reads: number): ReadMinute => [
      Math.floor(at / READ_METER_COARSE_MS) * READ_METER_COARSE_MS,
      reads,
      0,
      0,
      0,
    ]
    const merged = [
      session({
        timeline: { [DB]: [coarse(local(23, 23, 50), 30), coarse(local(24, 0, 5), 40), minute(local(26, 9), 1)] },
      }),
    ]
    const week = chartBuckets(merged, DB, 'last7Days', NOW, null)

    expect(week.buckets[3]).toMatchObject({ start: local(23, 0), reads: 30 })
    expect(week.buckets[4]).toMatchObject({ start: local(24, 0), reads: 40 })
    expect(periodTotals(merged, DB, NOW).last7Days.reads).toBe(71)
  })

  describe('this tab: picks the bucket size to fit how long it has been open (within 60 buckets)', () => {
    it('no buckets without a session', () => {
      expect(chartBuckets(sessions, DB, 'tab', NOW, null)).toEqual({ step: 'minute', buckets: [], current: -1 })
    })

    it('one-minute buckets within an hour: from the minute the tab was opened to the current minute', () => {
      const tab = session({
        startedAt: local(26, 14, 30),
        timeline: { [DB]: [minute(local(26, 14, 31), 4, 0, 1), minute(local(26, 14, 59), 2)] },
      })
      const chart = chartBuckets([tab], DB, 'tab', NOW, tab)

      expect(chart.step).toBe('minute')
      expect(chart.buckets).toHaveLength(31)
      expect(chart.buckets[0]?.start).toBe(local(26, 14, 30))
      expect(chart.buckets[1]).toMatchObject({ reads: 4, writes: 1 })
      expect(chart.buckets[29]).toMatchObject({ reads: 2 })
      expect(chart.current).toBe(30)
    })

    it('5-minute buckets over one hour, 15-minute over five hours, one-hour over fifteen hours', () => {
      const steps = [
        [local(26, 14), 'fiveMinutes', 13],
        [local(26, 10, 5), 'fiveMinutes', 60],
        // With 5-minute buckets this would be 61 buckets: the boundary is counted from the first bucket after aligning.
        [local(26, 10, 4), 'quarterHour', 21],
        [local(26, 0, 15), 'quarterHour', 60],
        [local(26, 0, 14), 'hour', 16],
        [local(25, 23), 'hour', 17],
      ] as const

      for (const [startedAt, step, length] of steps) {
        const tab = session({ startedAt })
        const chart = chartBuckets([tab], DB, 'tab', NOW, tab)

        expect([chart.step, chart.buckets.length]).toEqual([step, length])
        expect(chart.buckets.length).toBeLessThanOrEqual(CHART_MAX_BUCKETS)
        expect(chart.current).toBe(chart.buckets.length - 1)
      }
    })

    it('one-hour buckets start on the local hour, and past almost three days it is one bucket per day', () => {
      const hourly = session({ startedAt: local(25, 10, 40), timeline: { [DB]: [minute(local(25, 10, 41), 3)] } })
      const hours = chartBuckets([hourly], DB, 'tab', NOW, hourly)

      expect(hours.step).toBe('hour')
      expect(hours.buckets[0]).toMatchObject({ start: local(25, 10), reads: 3 })

      const long = session({ startedAt: local(22, 10), timeline: { [DB]: [minute(local(23, 1), 8)] } })
      const days = chartBuckets([long], DB, 'tab', NOW, long)

      expect(days.step).toBe('day')
      expect(days.buckets.map((bucket) => bucket.start)).toEqual([
        local(22, 0),
        local(23, 0),
        local(24, 0),
        local(25, 0),
        local(26, 0),
      ])
      expect(days.buckets[1]?.reads).toBe(8)
    })

    it('an ended tab goes up to when it ended, and the bucket read out first is the last one', () => {
      const closed = session({ startedAt: local(26, 9, 0), closedAt: local(26, 9, 20) })
      const chart = chartBuckets([closed], DB, 'tab', NOW, closed)

      expect(chart.step).toBe('minute')
      expect(chart.buckets).toHaveLength(21)
      expect(chart.buckets.at(-1)?.start).toBe(local(26, 9, 20))
      expect(chart.current).toBe(20)
    })

    it('draws only the minutes of that session, and puts a 15-minute bucket from before the tab was opened into the first bucket', () => {
      const tab = session({
        startedAt: local(26, 13, 10),
        timeline: { [DB]: [[local(26, 13, 0), 9, 0, 0, 0], minute(local(26, 13, 12), 1)] },
      })
      const other = session({ id: 'other', timeline: { [DB]: [minute(local(26, 13, 12), 500)] } })
      const chart = chartBuckets([tab, other], DB, 'tab', NOW, tab)

      expect(chart.step).toBe('fiveMinutes')
      expect(chart.buckets[0]).toMatchObject({ start: local(26, 13, 10), reads: 10 })
      expect(chart.buckets.reduce((sum, bucket) => sum + bucket.reads, 0)).toBe(10)
    })
  })
})

describe('Console usage: the sessions of a period and the split by source and collection', () => {
  const sessions = [
    session({
      id: 'a',
      counts: {
        [DB]: {
          orders: { listen: 60, collection_list: 60, write: 3 },
          users: { document_list: 300, delete: 2, write_check: 2 },
          [DATABASE_LEVEL]: { kind_query: 1, pipeline: 12 },
        },
      },
    }),
    session({
      id: 'b',
      updatedAt: local(20, 10),
      counts: { [DB]: { users: { listen: 5 }, 'users/u1/orders': { listen: 120 } } },
    }),
    session({ id: 'stale', updatedAt: new Date(2026, 7, 20).getTime(), counts: { [DB]: { users: { listen: 9999 } } } }),
  ]

  it('this tab is that one session, and the others are the sessions updated in that period', () => {
    const ids = (period: Parameters<typeof sessionsInPeriod>[1], sessionId: string | null = 'b') =>
      sessionsInPeriod(sessions, period, NOW, sessionId).map((each) => each.id)

    expect(ids('tab')).toEqual(['b'])
    expect(ids('tab', 'missing')).toEqual([])
    expect(ids('tab', null)).toEqual([])
    expect(ids('today')).toEqual(['a'])
    expect(ids('last7Days')).toEqual(['a', 'b'])
    // Sessions updated outside the 30-day window are not counted (the writing side deletes them soon).
    expect(ids('last30Days')).toEqual(['a', 'b'])
  })

  it('the totals per source add up all the sessions given', () => {
    const totals = sourceTotals(sessionsInPeriod(sessions, 'last30Days', NOW, null), DB)

    expect(totals.bySource).toMatchObject({
      listen: 185,
      run_query: 0,
      document_list: 300,
      collection_list: 60,
      kind_query: 1,
      write_check: 2,
      pipeline: 12,
      write: 3,
      delete: 2,
    })
    expect(totals).toMatchObject({ reads: 548, readUnits: 12, writes: 3, deletes: 2 })
  })

  it('collections are ordered by most reads, then writes, deletes and read units, then path, and those past the limit are folded into rest', () => {
    const { top, rest } = topCollections(sessionsInPeriod(sessions, 'last30Days', NOW, null), DB, 3)

    expect(top.map((entry) => [entry.collection, entry.reads, entry.writes, entry.deletes])).toEqual([
      ['users', 307, 0, 2],
      ['orders', 120, 3, 0],
      ['users/u1/orders', 120, 0, 0],
    ])
    expect(rest).toEqual({ collections: 1, reads: 1, readUnits: 12, writes: 0, deletes: 0 })

    const all = topCollections(sessions.slice(0, 1), DB).top
    expect(all.at(-1)).toEqual({ collection: DATABASE_LEVEL, reads: 1, readUnits: 12, writes: 0, deletes: 0 })
  })

  it('a collection with only writes or deletes has a row too', () => {
    const { top } = topCollections([session({ counts: { [DB]: { audit: { firexport_write: 4 } } } })], DB)

    expect(top).toEqual([{ collection: 'audit', reads: 0, readUnits: 0, writes: 4, deletes: 0 }])
  })

  // Review of 2026-09-26. The writing side records the parent path of a document as its collection, so one collection
  // group query in the query builder (60 rows under 60 users) was scattered over 60 "collections" with 1 listen + 1
  // subcollection check each. They did not make the top ten rows and were folded into "Other", so it could not be seen
  // that the query was 120 reads. Paths that differ only in their document ID segments are grouped into one row.
  it('groups paths that differ only in document ID segments (the rows of a collection group) into one row, and leaves paths without a match as they are', () => {
    const byCollection: ReadMeterSession['counts'][string] = {
      users: { listen: 30 },
      'users/solo/carts': { listen: 4 },
      // A path that the writing side folded at its limit goes into the same row.
      'users/*/orders': { collection_list: 6 },
    }

    for (let i = 1; i <= 60; i += 1) {
      byCollection[`users/u${String(i).padStart(2, '0')}/orders`] = { listen: 1, collection_list: 1 }
    }

    const { top, rest } = topCollections([session({ counts: { [DB]: byCollection } })], DB)

    expect(top.map((entry) => [entry.collection, entry.reads])).toEqual([
      ['users/*/orders', 126],
      ['users', 30],
      ['users/solo/carts', 4],
    ])
    expect(rest).toEqual({ collections: 0, reads: 0, readUnits: 0, writes: 0, deletes: 0 })
  })

  it('groups the same shape from other sessions too, even with one row per session', () => {
    const sessionsOfGroup = [1, 2, 3].map((i) =>
      session({ id: `g${i}`, counts: { [DB]: { [`rooms/r${i}/messages`]: { listen: 10 } } } }),
    )

    expect(topCollections(sessionsOfGroup, DB).top).toEqual([
      { collection: 'rooms/*/messages', reads: 30, readUnits: 0, writes: 0, deletes: 0 },
    ])
  })
})

describe('Console usage: records deleted because of size', () => {
  it('gives the time of the deletion when it is within the selected period, and null when it is outside or there is none', () => {
    const from = periodStart('last30Days', NOW)

    expect(trimmedSince(null, from)).toBeNull()
    expect(trimmedSince(from - 1, from)).toBeNull()
    expect(trimmedSince(from, from)).toBe(from)
    expect(trimmedSince(local(20, 9), from)).toBe(local(20, 9))
    expect(trimmedSince(local(20, 9), periodStart('today', NOW))).toBeNull()
  })
})

describe('Console usage: the database list and the database to show first', () => {
  it('the name is "project · database", and the whole string is the name when the shape differs', () => {
    expect(parseDatabase(DB)).toEqual({ database: DB, project: 'demo', name: '(default)', label: 'demo · (default)' })
    expect(parseDatabase('weird').label).toBe('weird')
  })

  it('the list is ordered by name, with (default) first within a project', () => {
    const sessions = [
      session({ counts: { [OTHER]: { a: { listen: 1 } }, 'projects/zeta/databases/(default)': { a: { listen: 1 } } } }),
      session({ id: 's2', timeline: { [DB]: [minute(local(26, 10), 1)] } }),
    ]

    expect(listDatabases(sessions).map((entry) => entry.database)).toEqual([
      DB,
      OTHER,
      'projects/zeta/databases/(default)',
    ])
  })

  const sessions = [
    session({
      id: 'busy',
      lastDatabase: OTHER,
      counts: { [OTHER]: { a: { listen: 500 } } },
      timeline: { [OTHER]: [minute(local(25, 10), 500)] },
    }),
    session({
      id: 'mine',
      lastDatabase: DB,
      counts: { [DB]: { a: { listen: 3 } } },
      timeline: { [DB]: [minute(local(26, 10), 3)] },
    }),
    session({ id: 'fresh', lastDatabase: null }),
  ]

  it('the database this tab used last comes first', () => {
    expect(defaultDatabase(sessions, 'mine', NOW)).toBe(DB)
  })

  it('it is the one with the most reads in 30 days when this tab has not counted anything yet or there is no tab', () => {
    expect(defaultDatabase(sessions, 'fresh', NOW)).toBe(OTHER)
    expect(defaultDatabase(sessions, 'missing', NOW)).toBe(OTHER)
    expect(defaultDatabase(sessions, null, NOW)).toBe(OTHER)
  })

  it('it is null when there are no records at all', () => {
    expect(defaultDatabase([], 'x', NOW)).toBeNull()
  })
})

describe('Console usage: the axis', () => {
  it('the top line rounds up to 1, 2, 2.5 or 5 × 10ⁿ', () => {
    expect([0, 7, 10, 11, 180, 2360, 2600].map(niceCeiling)).toEqual([0, 10, 10, 20, 200, 2500, 5000])
  })
})
