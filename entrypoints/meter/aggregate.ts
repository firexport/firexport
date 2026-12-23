import { DATABASE_LEVEL, READ_SOURCES, SOURCE_KIND, USAGE_KINDS, wildcardCollectionPath } from '../../utils/readMeter'
import type { ReadCounts, ReadMeterSession, ReadSource, UsageKind } from '../../utils/readMeter'

// Pure functions that take the numbers drawn on the Console usage page (formerly the read meter) out of the session
// records (2026-09-26). The storage shape is in `utils/readMeter.ts`.
//
// **Every time comes in as an argument (`now`).** The screen redraws every minute with a new `now`, and the tests pass
// a fixed value.
//
// **The day boundary is in the user's time zone.** The writing side cuts minutes in UTC (`minuteOf`) and does not
// decide the date; midnight is found here with the local fields of `Date`. Every time zone offset is a multiple of 15
// minutes, so a minute cut in UTC does not straddle two local days.
//
// **Numbers of different kinds are not added into one** (UsageKind of utils/readMeter.ts). Reads, writes, deletes, and
// the read units of the Enterprise query editor are kept apart (writes and deletes were added on 2026-12-11; before
// that there were two, `documentReads` and `readUnits`).
//
// **The breakdown by source and collection has no time axis.** `counts` of a session is the total over the whole
// session, and the per-minute record (`timeline`) has neither source nor collection. So the source and collection sums
// of a period (today, 7 days, 30 days; chosen by the user since 2026-12-11) are **the full totals of the sessions
// updated in that period** (sessionsInPeriod), while the period totals and the bars are measured from the minute
// records. The two can differ by the one session that straddles the start of the period, and "How it’s counted" on the
// screen says so in one line. "This tab" is a single session, so the two are the same. The old minutes of a tab that
// went over the minute record limit (`READ_METER_TIMELINE_LIMIT`) have been merged into 15-minute slots (by the writing
// side); here only the start is looked at when adding, so it still comes out right. Only a tab that reads every minute
// for more than 7.5 days loses what came before.
//
// **The records may not cover all 30 days.** When the sessions go over their size budget, the writing side deletes old
// sessions even within the retention period and records when (`READ_METER_TRIMMED_KEY`). `trimmedSince` tells whether
// that time is within the chosen period, and the screen says so.

/** The numbers per kind. */
export type KindTotals = { [kind in UsageKind]: number }

export type Totals = KindTotals & {
  bySource: { [source in ReadSource]: number }
}

export type SessionTotals = Totals & {
  liveUpdates: number
  watching: number
}

export type PeriodTotals = {
  today: KindTotals
  last7Days: KindTotals
  last30Days: KindTotals
}

/**
 * The period the user chooses (2026-12-11). `tab` is the one session of the console tab that opened this page; it
 * exists only when the page was opened from a console tab.
 */
export type Period = 'tab' | 'today' | 'last7Days' | 'last30Days'

export const PERIODS: readonly Period[] = ['tab', 'today', 'last7Days', 'last30Days']

/**
 * The length of one bar. The minute steps (1, 5, 15 minutes) and the hour are a fixed length from the start of the
 * slot; a day is from local midnight to the next midnight.
 */
export type ChartStep = 'minute' | 'fiveMinutes' | 'quarterHour' | 'hour' | 'day'

export type ChartBucket = KindTotals & {
  /** The start of the slot (epoch ms). For a day slot it is the local midnight of that day. */
  start: number
}

export type Chart = {
  step: ChartStep
  buckets: ChartBucket[]
  /**
   * The slot that contains now (for a tab that has ended, the last slot). It is the slot the screen reads out first. -1
   * if there are no slots.
   */
  current: number
}

export type CollectionTotal = KindTotals & {
  /** The collection path. Numbers for the whole database use `DATABASE_LEVEL` (''). */
  collection: string
}

export type DatabaseEntry = {
  /** `projects/{p}/databases/{db}`. */
  database: string
  project: string
  name: string
  label: string
}

/**
 * The number of days covered by the period totals and the source and collection breakdowns. The same as the retention
 * period of the writing side (30 days).
 */
export const WINDOW_DAYS = 30

export function emptyKinds(): KindTotals {
  return { reads: 0, readUnits: 0, writes: 0, deletes: 0 }
}

export function emptyBySource(): { [source in ReadSource]: number } {
  const bySource = {} as { [source in ReadSource]: number }

  for (const source of READ_SOURCES) {
    bySource[source] = 0
  }

  return bySource
}

export function emptyTotals(): Totals {
  return { ...emptyKinds(), bySource: emptyBySource() }
}

/** Whether at least one kind has a count above 0. */
export function hasUsage(totals: KindTotals): boolean {
  return USAGE_KINDS.some((kind) => totals[kind] > 0)
}

/** Local midnight. */
export function startOfLocalDay(at: number): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * The local midnight `days` days away from a local midnight. The reason for not multiplying by 24 hours is daylight
 * saving time: that day is 23 or 25 hours long, so multiplying would land on a time other than midnight. A day without
 * a midnight (time zones that move the clock forward at midnight) uses the first time of that day.
 */
export function addLocalDays(dayStart: number, days: number): number {
  const date = new Date(dayStart)
  date.setDate(date.getDate() + days)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** The start of the 30-day window: the local midnight of the 30th day, counting today. */
export function windowStart(now: number): number {
  return addLocalDays(startOfLocalDay(now), -(WINDOW_DAYS - 1))
}

/**
 * The start of a period measured in days: for today, midnight today; for 7 days, midnight of the 7th day counting
 * today; for 30 days, windowStart.
 */
export function periodStart(period: Exclude<Period, 'tab'>, now: number): number {
  const today = startOfLocalDay(now)

  if (period === 'today') {
    return today
  }

  return period === 'last7Days' ? addLocalDays(today, -6) : windowStart(now)
}

/**
 * The sessions of that period, which are what the source and collection breakdowns add up (the header comment: totals
 * of whole sessions). `tab` is the one session with `sessionId` (none if nothing is stored yet), and the others are all
 * sessions updated in that period.
 */
export function sessionsInPeriod(
  sessions: readonly ReadMeterSession[],
  period: Period,
  now: number,
  sessionId: string | null,
): ReadMeterSession[] {
  if (period === 'tab') {
    return sessions.filter((session) => sessionId !== null && session.id === sessionId)
  }

  const from = periodStart(period, now)

  return sessions.filter((session) => session.updatedAt >= from)
}

function addCounts(totals: KindTotals & { bySource?: { [source in ReadSource]: number } }, counts: ReadCounts) {
  for (const source of READ_SOURCES) {
    const value = counts[source] ?? 0

    if (value === 0) {
      continue
    }

    if (totals.bySource) {
      totals.bySource[source] += value
    }

    totals[SOURCE_KIND[source]] += value
  }
}

function addMinute(totals: KindTotals, [, reads, readUnits, writes, deletes]: readonly number[]) {
  totals.reads += reads ?? 0
  totals.readUnits += readUnits ?? 0
  totals.writes += writes ?? 0
  totals.deletes += deletes ?? 0
}

/** The sums of one session for one database. All 0 if it did not read that database. */
export function sessionTotals(session: ReadMeterSession, database: string): SessionTotals {
  const totals = emptyTotals()

  for (const counts of Object.values(session.counts[database] ?? {})) {
    addCounts(totals, counts)
  }

  return {
    ...totals,
    liveUpdates: session.liveUpdates[database] ?? 0,
    watching: session.watching[database] ?? 0,
  }
}

/**
 * The sums of the sessions by source (the header comment: totals of whole sessions). Filtering by period is up to the
 * caller (sessionsInPeriod).
 */
export function sourceTotals(sessions: readonly ReadMeterSession[], database: string): Totals {
  const totals = emptyTotals()

  for (const session of sessions) {
    for (const counts of Object.values(session.counts[database] ?? {})) {
      addCounts(totals, counts)
    }
  }

  return totals
}

/**
 * If the latest update time among the sessions deleted for size (`READ_METER_TRIMMED_KEY` of the writing side) is after
 * `from`, that time; otherwise null. The records up to that time may have sessions missing, and after it they are
 * complete.
 */
export function trimmedSince(trimmedBefore: number | null, from: number): number | null {
  return trimmedBefore !== null && trimmedBefore >= from ? trimmedBefore : null
}

/**
 * The sums of the sessions by collection (filtering by period is up to the caller, sessionsInPeriod). Ordered by most
 * reads, then by most writes, deletes and read units, then by path. Those over `limit` are folded into `rest`, which
 * the screen draws as one line, "N others".
 *
 * **Paths that differ only in document ID segments are grouped into one line** (`users/u01/orders` … `users/u60/orders`
 * → `users/*` + `/orders`). The writing side records a document's parent path as the collection, so a single collection
 * group query in the query builder with 60 rows was scattered as 2 each over 60 "collections": it did not make the top
 * ten lines and was folded into "others", and nothing showed that the query had cost 120 reads (review of 2026-09-26).
 * A path with no match stays as it is. A path that the writing side folded at its limit (`wildcardCollectionPath`) goes
 * on the same line too. The storage shape does not change.
 */
export function topCollections(
  sessions: readonly ReadMeterSession[],
  database: string,
  limit = 10,
): { top: CollectionTotal[]; rest: KindTotals & { collections: number } } {
  const byCollection = new Map<string, CollectionTotal>()

  for (const session of sessions) {
    for (const [collection, counts] of Object.entries(session.counts[database] ?? {})) {
      let entry = byCollection.get(collection)

      if (!entry) {
        entry = { collection, ...emptyKinds() }
        byCollection.set(collection, entry)
      }

      addCounts(entry, counts)
    }
  }

  const byShape = new Map<string, CollectionTotal[]>()

  for (const entry of byCollection.values()) {
    const shape = entry.collection === DATABASE_LEVEL ? DATABASE_LEVEL : wildcardCollectionPath(entry.collection)
    const members = byShape.get(shape)

    if (members) {
      members.push(entry)
    } else {
      byShape.set(shape, [entry])
    }
  }

  const rows: CollectionTotal[] = []

  for (const [shape, members] of byShape) {
    if (members.length === 1 && members[0]) {
      rows.push(members[0])
      continue
    }

    const row: CollectionTotal = { collection: shape, ...emptyKinds() }

    for (const member of members) {
      for (const kind of USAGE_KINDS) {
        row[kind] += member[kind]
      }
    }

    rows.push(row)
  }

  const sorted = rows
    .filter((entry) => hasUsage(entry))
    .sort(
      (a, b) =>
        b.reads - a.reads ||
        b.writes - a.writes ||
        b.deletes - a.deletes ||
        b.readUnits - a.readUnits ||
        (a.collection < b.collection ? -1 : a.collection > b.collection ? 1 : 0),
    )

  const rest = { collections: 0, ...emptyKinds() }

  for (const entry of sorted.slice(limit)) {
    rest.collections += 1

    for (const kind of USAGE_KINDS) {
      rest[kind] += entry[kind]
    }
  }

  return { top: sorted.slice(0, limit), rest }
}

/**
 * The sums of today, the last 7 days and the last 30 days, from the minute records, by local date. "The last 7 days" is
 * 7 days including today (from midnight until now). Minutes later than now (a device whose clock was set back) also go
 * into today; dropping them would make that much disappear.
 */
export function periodTotals(sessions: readonly ReadMeterSession[], database: string, now: number): PeriodTotals {
  const today = startOfLocalDay(now)
  const week = addLocalDays(today, -6)
  const month = windowStart(now)
  const totals: PeriodTotals = { today: emptyKinds(), last7Days: emptyKinds(), last30Days: emptyKinds() }

  for (const session of sessions) {
    for (const minute of session.timeline[database] ?? []) {
      const [start] = minute

      if (start < month) {
        continue
      }

      addMinute(totals.last30Days, minute)

      if (start >= week) {
        addMinute(totals.last7Days, minute)
      }

      if (start >= today) {
        addMinute(totals.today, minute)
      }
    }
  }

  return totals
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/**
 * The number of slots the bars of "This tab" do not exceed. Of 1, 5 and 15 minutes, 1 hour and a day, the shortest slot
 * that stays within this number is chosen to fit how long the tab was open.
 */
export const CHART_MAX_BUCKETS = 60

const FIXED_STEPS: ReadonlyArray<[ChartStep, number]> = [
  ['minute', MINUTE_MS],
  ['fiveMinutes', 5 * MINUTE_MS],
  ['quarterHour', 15 * MINUTE_MS],
  ['hour', HOUR_MS],
]

/**
 * The bars of the chosen period, from the minute records. Today has 24 slots, one per hour (hours after now are empty
 * slots too, so the shape of the day can be seen); 7 days and 30 days have one per day; this tab puts the time the
 * session was open into at most `CHART_MAX_BUCKETS` slots (no slots without a session). Minutes outside the slots go
 * into the nearest end slot, so that minutes later than now (a device whose clock was set back) do not disappear (the
 * same rule as periodTotals).
 */
export function chartBuckets(
  sessions: readonly ReadMeterSession[],
  database: string,
  period: Period,
  now: number,
  session: ReadMeterSession | null,
): Chart {
  if (period === 'tab') {
    return session ? tabChart(session, database, now) : { step: 'minute', buckets: [], current: -1 }
  }

  if (period === 'today') {
    const start = startOfLocalDay(now)
    const end = addLocalDays(start, 1)
    const buckets: ChartBucket[] = []

    // One hour at a time from midnight. On a day when daylight saving time changes there are 23 or 25 slots (the name
    // of a slot is its local time).
    for (let at = start; at < end; at += HOUR_MS) {
      buckets.push({ start: at, ...emptyKinds() })
    }

    fillFixed(buckets, sessions, database, HOUR_MS, false)

    return { step: 'hour', buckets, current: clampIndex(Math.floor((now - start) / HOUR_MS), buckets.length) }
  }

  const days = period === 'last7Days' ? 7 : WINDOW_DAYS
  const buckets = dayBuckets(sessions, database, now, days)

  return { step: 'day', buckets, current: buckets.length - 1 }
}

function tabChart(session: ReadMeterSession, database: string, now: number): Chart {
  const from = session.startedAt
  const to = Math.max(from, session.closedAt ?? now)

  for (const [step, size] of FIXED_STEPS) {
    // Hour slots are cut at the local hour and minute slots from the epoch. Time zone offsets are multiples of 15
    // minutes, so the boundaries of the minute slots are the same in local time.
    const first = step === 'hour' ? startOfLocalHour(from) : Math.floor(from / size) * size

    if (Math.floor((to - first) / size) + 1 > CHART_MAX_BUCKETS) {
      continue
    }

    const buckets: ChartBucket[] = []

    for (let at = first; at <= to; at += size) {
      buckets.push({ start: at, ...emptyKinds() })
    }

    fillFixed(buckets, [session], database, size, true)

    return { step, buckets, current: clampIndex(Math.floor((Math.min(now, to) - first) / size), buckets.length) }
  }

  const first = startOfLocalDay(from)
  const days = Math.round((startOfLocalDay(to) - first) / (24 * HOUR_MS)) + 1
  const buckets = dayBuckets([session], database, to, days)

  return { step: 'day', buckets, current: buckets.length - 1 }
}

/**
 * Adds the minute records to slots of a fixed length. The slot of a minute is its distance from the first slot divided
 * by the slot length (rounded down), and anything after the last slot goes into the last slot. Minutes before the first
 * slot go into the first slot with `keepEarly` (this tab: everything of that session is included, and old minutes
 * merged into 15-minute slots can start earlier than the tab was opened); otherwise they are dropped (today: they are
 * yesterday's minutes).
 */
function fillFixed(
  buckets: ChartBucket[],
  sessions: readonly ReadMeterSession[],
  database: string,
  size: number,
  keepEarly: boolean,
): void {
  const first = buckets[0]?.start

  if (first === undefined) {
    return
  }

  for (const session of sessions) {
    for (const minute of session.timeline[database] ?? []) {
      if (minute[0] < first && !keepEarly) {
        continue
      }

      const bucket = buckets[clampIndex(Math.floor((minute[0] - first) / size), buckets.length)]

      if (bucket) {
        addMinute(bucket, minute)
      }
    }
  }
}

function clampIndex(index: number, length: number): number {
  return length === 0 ? -1 : Math.min(Math.max(index, 0), length - 1)
}

function startOfLocalHour(at: number): number {
  const date = new Date(at)
  date.setMinutes(0, 0, 0)
  return date.getTime()
}

/**
 * The sums by local date, `days` slots from the oldest day. The last slot is the day of `now`. Days without numbers
 * have a slot too (0).
 */
function dayBuckets(sessions: readonly ReadMeterSession[], database: string, now: number, days: number): ChartBucket[] {
  const today = startOfLocalDay(now)
  const buckets: ChartBucket[] = []
  const indexByStart = new Map<number, number>()

  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const start = addLocalDays(today, -offset)
    indexByStart.set(start, buckets.length)
    buckets.push({ start, ...emptyKinds() })
  }

  const first = buckets[0]?.start ?? today
  const last = buckets.length - 1

  for (const session of sessions) {
    for (const minute of session.timeline[database] ?? []) {
      const [start] = minute

      if (start < first) {
        continue
      }

      // Minutes after the last day go into the last slot (the same rule as periodTotals).
      const index = start >= today ? last : indexByStart.get(startOfLocalDay(start))
      const bucket = index === undefined ? undefined : buckets[index]

      if (bucket) {
        addMinute(bucket, minute)
      }
    }
  }

  return buckets
}

/**
 * Splits `projects/{p}/databases/{db}`. If the shape differs, the whole text is kept as the name rather than dropped.
 */
export function parseDatabase(database: string): DatabaseEntry {
  const match = /^projects\/([^/]+)\/databases\/([^/]+)$/.exec(database)

  if (!match) {
    return { database, project: '', name: database, label: database }
  }

  const [, project = '', name = ''] = match

  return { database, project, name, label: `${project} · ${name}` }
}

/**
 * All the databases that the sessions of this device have ever read. **They are ordered by name** (by project, and
 * within it `(default)` first): ordered by reads, the list to choose from would keep moving as the numbers change in
 * real time.
 */
export function listDatabases(sessions: readonly ReadMeterSession[]): DatabaseEntry[] {
  const seen = new Set<string>()

  for (const session of sessions) {
    for (const database of Object.keys(session.counts)) {
      seen.add(database)
    }

    for (const database of Object.keys(session.timeline)) {
      seen.add(database)
    }
  }

  const entries: DatabaseEntry[] = []

  for (const database of seen) {
    entries.push(parseDatabase(database))
  }

  return entries.sort((a, b) => {
    if (a.project !== b.project) {
      return a.project < b.project ? -1 : 1
    }

    if (a.name === '(default)' || b.name === '(default)') {
      return a.name === '(default)' ? (b.name === '(default)' ? 0 : -1) : 1
    }

    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
}

/**
 * The database to show first. The database this tab (`sessionId`) counted last comes first: this page is opened from a
 * console tab, so it is what that tab was looking at. If that tab has not counted anything yet, it is the one with the
 * most reads over 30 days (then by read units, writes, deletes, and if those are equal too, the most recently updated).
 * null if there are no records at all.
 */
export function defaultDatabase(
  sessions: readonly ReadMeterSession[],
  sessionId: string | null,
  now: number,
): string | null {
  const own = sessionId ? sessions.find((session) => session.id === sessionId) : undefined

  if (own?.lastDatabase) {
    return own.lastDatabase
  }

  let best: (KindTotals & { database: string; updatedAt: number }) | null = null

  for (const { database } of listDatabases(sessions)) {
    const { last30Days } = periodTotals(sessions, database, now)
    let updatedAt = 0

    for (const session of sessions) {
      if (session.counts[database] && session.updatedAt > updatedAt) {
        updatedAt = session.updatedAt
      }
    }

    const candidate = { database, ...last30Days, updatedAt }
    const order = (entry: KindTotals & { updatedAt: number }) => [
      entry.reads,
      entry.readUnits,
      entry.writes,
      entry.deletes,
      entry.updatedAt,
    ]

    if (!best || isGreater(order(candidate), order(best))) {
      best = candidate
    }
  }

  return best?.database ?? null
}

/** Lexicographic comparison: the larger one is the one with the larger value at the first place that differs. */
function isGreater(a: readonly number[], b: readonly number[]): boolean {
  for (const [index, value] of a.entries()) {
    const other = b[index] ?? 0

    if (value !== other) {
      return value > other
    }
  }

  return false
}

/**
 * The number format, with thousands separators in the language of this page (`1,234`, `1.234`). It is the same rule as
 * `n()` of the language table, so numbers in tables and numbers in sentences look the same.
 */
export function formatCount(value: number, intl = 'en-US'): string {
  return value.toLocaleString(intl)
}
