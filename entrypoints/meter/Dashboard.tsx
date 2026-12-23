import { DATABASE_LEVEL, READ_SOURCES, SOURCE_KIND, USAGE_KINDS } from '../../utils/readMeter'
import type { ReadMeterSession, ReadSource, UsageKind } from '../../utils/readMeter'
import { useMessages } from '../../utils/i18n/current'
import type { Messages } from '../../utils/i18n/messages/en'
import {
  PERIODS,
  chartBuckets,
  emptyKinds,
  formatCount,
  parseDatabase,
  periodStart,
  periodTotals,
  sessionTotals,
  sessionsInPeriod,
  sourceTotals,
  topCollections,
  trimmedSince,
} from './aggregate'
import type { Chart, ChartStep, KindTotals, Period, Totals } from './aggregate'

// The Console usage dashboard: it draws the numbers of one database (2026-09-26, rebuilt 2026-12-11). It knows nothing
// of storage or the background and draws only what it is given; reading and listening is the job of MeterView.
//
// **It shows only the essentials, without long explanations** (2026-12-11). The screen before that had one big number
// (document reads of this tab), three tiles, four paragraphs of "Why the console reads" and six lines of "How it's
// counted". After a version the same day with every explanation removed, it got a period picker and kept the helpful
// explanations in short form, which is the current shape:
// - A period is picked (This tab, Today, Last 7 days, Last 30 days), and it is the period of everything below (numbers,
//   bars, causes, collections). When opened from a console tab, it starts with this tab.
// - One number per kind (reads, writes, deletes: the words of the console's "Usage" tab; Enterprise read units only
//   when there are any). The state of this tab (live queries being watched, reads from live updates) is shown below
//   them as short pieces.
// - The bars are below that, in the same card, and draw the kind picked by pressing one of the numbers. Reads are in
//   the thousands and writes are a few, so on one axis the writes would not be visible. The number itself is the button
//   that picks, so the name of the kind is not written twice. The buckets follow the period (chartBuckets in
//   aggregate.ts).
// - Causes are grouped by kind, and rows that are 0 are not drawn. Each row gets **one line** on what makes that number
//   (a shortened form of the old "Why the console reads").
// - "How it's counted" at the very bottom is four lines (a shortened form of the old six paragraphs).
//
// Numbers of different kinds are not added into one (UsageKind in utils/readMeter.ts). The source rows have a fixed
// order, so they do not change places when the numbers change live.

export function Dashboard({
  sessions,
  sessionId,
  database,
  now,
  trimmedBefore = null,
}: {
  sessions: readonly ReadMeterSession[]
  sessionId: string | null
  database: string
  now: number
  /**
   * The latest update time among the sessions deleted because of size (READ_METER_TRIMMED_KEY in utils/readMeter.ts).
   * null if there are none.
   */
  trimmedBefore?: number | null
}) {
  const t = useMessages()
  const [picked, setPicked] = useState<Period | null>(null)
  // "This tab" exists only when opened from a console tab (when opened from the toolbar popup, there is no session).
  const periods = PERIODS.filter((each) => each !== 'tab' || sessionId !== null)
  const period = picked && periods.includes(picked) ? picked : (periods[0] ?? 'today')
  const session = sessionId ? (sessions.find((candidate) => candidate.id === sessionId) ?? null) : null
  const tab = session ? sessionTotals(session, database) : null
  const byPeriod = periodTotals(sessions, database, now)
  const totals: KindTotals = period === 'tab' ? (tab ?? emptyKinds()) : byPeriod[period]
  const scoped = sessionsInPeriod(sessions, period, now, sessionId)
  const bySource = sourceTotals(scoped, database)
  const trimmed = period === 'tab' ? null : trimmedSince(trimmedBefore, periodStart(period, now))

  // Read units exist only for a database where the Enterprise query editor was used; without them there is neither a
  // row nor a cell. Reads, writes and deletes are always there, even at 0 (like the console's Usage tab).
  const kinds = USAGE_KINDS.filter(
    (kind) => kind !== 'readUnits' || byPeriod.last30Days.readUnits > 0 || (tab?.readUnits ?? 0) > 0,
  )

  return (
    <div className="meter-dashboard">
      <PeriodPicker
        t={t}
        periods={periods}
        period={period}
        onPick={setPicked}
        note={period === 'tab' && session ? tabNote(t, session, now) : null}
      />

      <Overview
        t={t}
        kinds={kinds}
        totals={totals}
        states={period === 'tab' && session && tab ? tabStates(t, session, tab) : []}
        otherDatabase={period === 'tab' && session ? otherDatabaseOf(session, database) : null}
        trimmed={trimmed === null ? null : t.meter.trimmed(formatClock(t, trimmed, now))}
        chart={chartBuckets(sessions, database, period, now, session)}
        periodLabel={periodLabel(t, period)}
        now={now}
      />

      <div className="meter-split">
        <Sources t={t} kinds={kinds} totals={bySource} period={periodLabel(t, period)} />
        <Collections t={t} kinds={kinds} sessions={scoped} database={database} period={periodLabel(t, period)} />
      </div>

      <section className="meter-notes">
        <h2>{t.meter.howCounted}</h2>
        <ul>
          <li>{t.meter.notes.estimate}</li>
          <li>{t.meter.notes.scope}</li>
          <li>{t.meter.notes.period}</li>
          <li>{t.meter.notes.local}</li>
        </ul>
      </section>
    </div>
  )
}

function periodLabel(t: Messages, period: Period): string {
  return period === 'tab' ? t.meter.thisTab : t.meter[period]
}

/**
 * The time of this tab: since when, if it is open; if it has ended (reloaded or closed), when it did and how to go on
 * watching.
 */
function tabNote(t: Messages, session: ReadMeterSession, now: number): string {
  // A session lives as long as one content script, so reloading the console tab makes a new session, while this page
  // holds on to the session it was opened with. `closedAt` is written on pagehide as a best effort, so it may be
  // missing (utils/readMeter.ts).
  return session.closedAt !== null
    ? t.meter.ended(formatClock(t, session.closedAt, now))
    : t.meter.since(formatClock(t, session.startedAt, now))
}

/** The state pieces of this tab: live queries being watched (an ended session has none) and reads from live updates. */
function tabStates(t: Messages, session: ReadMeterSession, tab: { watching: number; liveUpdates: number }): string[] {
  return [
    session.closedAt === null && tab.watching > 0 ? t.meter.watching(tab.watching) : null,
    tab.liveUpdates > 0 ? t.meter.liveUpdates(tab.liveUpdates) : null,
  ].filter((state): state is string => state !== null)
}

/** If this tab did not use the selected database, the name of the database that tab used last; otherwise null. */
function otherDatabaseOf(session: ReadMeterSession, database: string): string | null {
  if (
    session.counts[database] ||
    session.timeline[database] ||
    !session.lastDatabase ||
    session.lastDatabase === database
  ) {
    return null
  }

  return parseDatabase(session.lastDatabase).label
}

/**
 * The period picker: a row of quiet pills like the console's. Only the selected one is filled. For this tab, the time
 * (since when, or whether it ended) is shown next to it.
 */
function PeriodPicker({
  t,
  periods,
  period,
  onPick,
  note,
}: {
  t: Messages
  periods: readonly Period[]
  period: Period
  onPick: (period: Period) => void
  note: string | null
}) {
  return (
    <div className="meter-period-row">
      <div className="meter-period meter-pills" role="group" aria-label={t.meter.period}>
        {periods.map((each) => (
          <button
            key={each}
            type="button"
            className={each === period ? 'active' : undefined}
            aria-pressed={each === period}
            onClick={() => onPick(each)}
          >
            {periodLabel(t, each)}
          </button>
        ))}
      </div>
      {note ? <p className="meter-muted meter-period-note">{note}</p> : null}
    </div>
  )
}

function Count({ t, value }: { t: Messages; value: number }) {
  return <td className={value === 0 ? 'zero' : undefined}>{formatCount(value, t.intl)}</td>
}

/**
 * Causes: one group per kind, with the source rows inside it (in the order of READ_SOURCES). Rows that are 0 and groups
 * that are 0 are not drawn. Bars are compared within a group, so thousands of reads and a few writes are not put on one
 * axis. Each row has one line on what makes that number (`sourceHint`).
 */
function Sources({
  t,
  kinds,
  totals,
  period,
}: {
  t: Messages
  kinds: readonly UsageKind[]
  totals: Totals
  period: string
}) {
  const groups = kinds
    .map((kind) => ({
      kind,
      sources: READ_SOURCES.filter((source) => SOURCE_KIND[source] === kind && totals.bySource[source] > 0),
    }))
    .filter((group) => group.sources.length > 0)

  return (
    <section className="meter-card meter-sources">
      <CardTitle title={t.meter.bySource} period={period} />
      {groups.length === 0 ? (
        <p className="meter-muted">{t.meter.noUsage}</p>
      ) : (
        groups.map(({ kind, sources }) => (
          <div key={kind} className={`meter-source-group meter-source-${kind}`}>
            <div className="meter-source-head">
              <span>{t.meter.kind[kind]}</span>
              <span className="meter-source-total">{formatCount(totals[kind], t.intl)}</span>
            </div>
            <ul className="meter-bars">
              {sources.map((source) => (
                <BarRow
                  key={source}
                  t={t}
                  source={source}
                  value={totals.bySource[source]}
                  max={Math.max(...sources.map((each) => totals.bySource[each]))}
                />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  )
}

function CardTitle({ title, period }: { title: string; period: string }) {
  return (
    <h2 className="meter-card-title">
      {title}
      <span className="meter-card-period"> · {period}</span>
    </h2>
  )
}

function BarRow({ t, source, value, max }: { t: Messages; source: ReadSource; value: number; max: number }) {
  const width = max > 0 ? (value / max) * 100 : 0
  const label = t.meter.source[source]

  return (
    <li className={`meter-bar-row meter-bar-${source}`}>
      <span className="meter-bar-label" title={label}>
        {label}
      </span>
      <span className="meter-bar-value">{formatCount(value, t.intl)}</span>
      <span className="meter-bar-hint">{t.meter.sourceHint[source]}</span>
      <span className="meter-bar-track" aria-hidden="true">
        <span className="meter-bar-fill" style={{ width: `${width}%` }} />
      </span>
    </li>
  )
}

/** Collections: one column per kind. The top ten rows and one line of "N more" (topCollections in aggregate.ts). */
function Collections({
  t,
  kinds,
  sessions,
  database,
  period,
}: {
  t: Messages
  kinds: readonly UsageKind[]
  sessions: readonly ReadMeterSession[]
  database: string
  period: string
}) {
  const { top, rest } = topCollections(sessions, database)

  return (
    <section className="meter-card meter-collections">
      <CardTitle title={t.meter.collections} period={period} />
      {top.length === 0 ? (
        <p className="meter-muted">{t.meter.noUsage}</p>
      ) : (
        <table className="meter-table">
          <thead>
            <tr>
              <th scope="col" className="meter-table-name">
                <span className="meter-sr">{t.meter.collection}</span>
              </th>
              {kinds.map((kind) => (
                <th key={kind} scope="col">
                  {t.meter.kind[kind]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {top.map((entry) => {
              const label = entry.collection === DATABASE_LEVEL ? t.meter.databaseLevel : entry.collection

              return (
                <tr key={entry.collection}>
                  <th
                    scope="row"
                    className={`meter-table-name ${entry.collection === DATABASE_LEVEL ? 'meter-db-level' : 'meter-path'}`}
                    title={label}
                  >
                    {label}
                  </th>
                  {kinds.map((kind) => (
                    <Count key={kind} t={t} value={entry[kind]} />
                  ))}
                </tr>
              )
            })}
            {rest.collections > 0 ? (
              <tr className="meter-rest">
                <th scope="row" className="meter-table-name">
                  {t.meter.moreCollections(rest.collections)}
                </th>
                {kinds.map((kind) => (
                  <Count key={kind} t={t} value={rest[kind]} />
                ))}
              </tr>
            ) : null}
          </tbody>
        </table>
      )}
    </section>
  )
}

/**
 * The numbers and bars of the selected period, in one card. At the top is one big number per kind, and the number
 * itself is the button that picks the kind of the bars (reads by default, or read units if the database has only read
 * units). The selected number is highlighted. Below it are the state pieces of this tab and, if there is one, a short
 * notice (another database, deleted records).
 *
 * The buckets of the bars follow the period (hours for today, days for 7 and 30 days, and minutes or hours for this
 * tab, to fit how long it has been open). The value is on one line above the bars: by default for the bucket that
 * contains now, and when the mouse is over a bar, for that bucket. The height of the line is fixed, so nothing below
 * shifts when it changes. For screen readers, every bar has its bucket and number as its name (`role="img"`).
 */
function Overview({
  t,
  kinds,
  totals,
  states,
  otherDatabase,
  trimmed,
  chart,
  periodLabel: label,
  now,
}: {
  t: Messages
  kinds: readonly UsageKind[]
  totals: KindTotals
  states: readonly string[]
  otherDatabase: string | null
  trimmed: string | null
  chart: Chart
  periodLabel: string
  now: number
}) {
  const [picked, setPicked] = useState<UsageKind | null>(null)
  const [hovered, setHovered] = useState<number | null>(null)
  const fallback: UsageKind = totals.reads === 0 && totals.readUnits > 0 ? 'readUnits' : 'reads'
  const kind = picked && kinds.includes(picked) ? picked : fallback
  const { buckets, step } = chart
  const values = buckets.map((bucket) => bucket[kind])
  let max = 0

  for (const value of values) {
    max = Math.max(max, value)
  }

  const top = niceCeiling(max)
  const active = hovered !== null && hovered < buckets.length ? hovered : chart.current
  const activeBucket = buckets[active]
  const first = buckets[0]
  const last = buckets.at(-1)

  return (
    <section className="meter-card meter-overview">
      <div className="meter-tiles" role="group">
        {kinds.map((each) => (
          <button
            key={each}
            type="button"
            className={`meter-tile meter-tile-${each}${each === kind ? ' active' : ''}${totals[each] === 0 ? ' zero' : ''}`}
            aria-pressed={each === kind}
            onClick={() => setPicked(each)}
          >
            {/* The space in between is for the name in screen readers (`Reads 99,065`). Inside flex, it takes no
                visible room. */}
            <span className="meter-tile-label">{t.meter.kind[each]}</span>{' '}
            <span className="meter-tile-value">{formatCount(totals[each], t.intl)}</span>
          </button>
        ))}
      </div>

      {states.length > 0 ? (
        <ul className="meter-states">
          {states.map((state) => (
            <li key={state}>{state}</li>
          ))}
        </ul>
      ) : null}

      {otherDatabase !== null ? <p className="meter-muted meter-note">{t.meter.otherDatabase(otherDatabase)}</p> : null}

      {/* Only when the records do not cover the whole period: the sessions went over the size budget and old ones
          were deleted (pruneReadMeterSessions on the writing side). */}
      {trimmed !== null ? <p className="meter-muted meter-note meter-trimmed">{trimmed}</p> : null}

      {buckets.length > 0 ? (
        <div className="meter-chart">
          <div className="meter-chart-readout" aria-hidden="true">
            {activeBucket ? (
              <>
                <span className="meter-chart-day">{bucketLabel(t, step, activeBucket.start, now)}</span>
                <span className="meter-chart-value">{formatCount(values[active] ?? 0, t.intl)}</span>
              </>
            ) : null}
          </div>

          <div
            className="meter-chart-plot"
            role="group"
            aria-label={t.meter.chart(t.meter.kind[kind], label)}
            onMouseLeave={() => setHovered(null)}
          >
            {top > 0 ? (
              <span className="meter-chart-max" aria-hidden="true">
                {formatCount(top, t.intl)}
              </span>
            ) : null}
            {buckets.map((bucket, index) => {
              const value = values[index] ?? 0

              return (
                <div
                  key={bucket.start}
                  role="img"
                  aria-label={t.meter.barValue(bucketLabel(t, step, bucket.start, now), value)}
                  className={`meter-chart-col${index === active ? ' active' : ''}${hovered !== null ? ' dimmed' : ''}`}
                  onMouseEnter={() => setHovered(index)}
                >
                  {value > 0 ? (
                    <span className="meter-chart-bar" style={{ height: `${(value / top) * 100}%` }} />
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="meter-chart-axis" aria-hidden="true">
            <span>{first ? axisLabel(t, step, first.start, now) : ''}</span>
            <span>{last && last !== first ? axisLabel(t, step, last.start, now) : ''}</span>
          </div>
        </div>
      ) : null}
    </section>
  )
}

/**
 * The top line of the axis: the maximum rounded up to a clean number (1, 2, 2.5 or 5 × 10ⁿ). The bars do not touch the
 * top line, and the ticks are easy numbers to read.
 */
export function niceCeiling(value: number): number {
  if (value <= 0) {
    return 0
  }

  const magnitude = 10 ** Math.floor(Math.log10(value))

  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value) {
      return step * magnitude
    }
  }

  return 10 * magnitude
}

/**
 * The name of one bucket of the bars: for a day bucket, today, yesterday, or the weekday and date; for an hour bucket,
 * the hour (`5 PM`); for a minute bucket, the time. The date is added when it is not today.
 */
function bucketLabel(t: Messages, step: ChartStep, start: number, now: number): string {
  if (step === 'day') {
    return dayLabel(t, start, now)
  }

  const date = new Date(start)
  const time =
    step === 'hour'
      ? date.toLocaleTimeString(t.intl, { hour: 'numeric' })
      : date.toLocaleTimeString(t.intl, { hour: 'numeric', minute: '2-digit' })

  return isSameDay(start, now) ? time : `${shortDate(t, start)}, ${time}`
}

/**
 * The name at the ends of the axis: for a day bucket the date ("Today" if the last bucket is today), otherwise the name
 * of the bucket.
 */
function axisLabel(t: Messages, step: ChartStep, start: number, now: number): string {
  if (step === 'day') {
    return isSameDay(start, now) ? t.meter.today : shortDate(t, start)
  }

  return bucketLabel(t, step, start, now)
}

/**
 * Only the time if it is today (`2:31 PM`), otherwise with the date (`Sep 25, 2:31 PM`), in the format of the language.
 */
function formatClock(t: Messages, at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString(t.intl, { hour: 'numeric', minute: '2-digit' })

  return isSameDay(at, now) ? time : `${shortDate(t, at)}, ${time}`
}

function isSameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString()
}

function shortDate(t: Messages, at: number): string {
  return new Date(at).toLocaleDateString(t.intl, { month: 'short', day: 'numeric' })
}

function dayLabel(t: Messages, start: number, now: number): string {
  if (isSameDay(start, now)) {
    return t.meter.today
  }

  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)

  if (isSameDay(start, yesterday.getTime())) {
    return t.meter.yesterday
  }

  return new Date(start).toLocaleDateString(t.intl, { weekday: 'short', month: 'short', day: 'numeric' })
}
