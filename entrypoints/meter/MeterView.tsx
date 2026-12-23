import {
  readReadMeterSessions,
  readReadMeterTrimmedBefore,
  watchReadMeterSessions,
  watchReadMeterTrimmedBefore,
} from '../../utils/readMeter'
import type { ReadMeterSession } from '../../utils/readMeter'
import { useMessages } from '../../utils/i18n/current'
import { defaultDatabase, listDatabases } from './aggregate'
import { Dashboard } from './Dashboard'
import { sessionsShown, useShownProject } from './useShownProject'

// Console usage (2026-09-26; visible to everyone since 2026-09-28; named the read meter until 2026-12-11). Reads the
// session records of this device (utils/readMeter.ts) and listens to `storage.onChanged`, so it is drawn again every
// time a console tab writes new numbers: with this page open in a tab next to the console, the numbers go up as the
// console is used. Since 2026-12-13, Free users see only the databases of the active project (useShownProject.ts).

export function MeterView({ sessionId }: { sessionId: string | null }) {
  const t = useMessages()
  const stored = useReadMeterSessions()
  const trimmedBefore = useReadMeterTrimmedBefore()
  const now = useNow()
  const shown = useShownProject(now)
  // Until the project to show is read, it is the same as while the records are being read, so that the numbers of
  // another project are not visible even for a moment.
  const sessions = useMemo(
    () => (stored === null || shown === undefined ? null : sessionsShown(stored, shown)),
    [stored, shown],
  )
  // The database the user picked. Before a pick (null) it follows the default, so when the first read of this tab
  // arrives, it moves to that database by itself. Once picked, it stays.
  const [picked, setPicked] = useState<string | null>(null)
  const databases = useMemo(() => listDatabases(sessions ?? []), [sessions])

  if (sessions === null) {
    return (
      <div className="meter-card" aria-busy="true">
        <div className="skeleton">
          <span />
          <span />
          <span />
        </div>
      </div>
    )
  }

  const database =
    picked && databases.some((entry) => entry.database === picked) ? picked : defaultDatabase(sessions, sessionId, now)

  return (
    <main className="meter-main">
      <div className="meter-title-row">
        <div>
          <h1>{t.meter.title}</h1>
          <p className="meter-muted meter-subtitle">{t.meter.subtitle}</p>
        </div>
        {databases.length > 1 ? (
          <label className="meter-database">
            <span>{t.meter.database}</span>
            <select value={database ?? ''} onChange={(e) => setPicked(e.target.value)}>
              {databases.map((entry) => (
                <option key={entry.database} value={entry.database}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
        ) : databases[0] ? (
          <div className="meter-database">
            <span>{t.meter.database}</span>
            <span className="meter-database-name">{databases[0].label}</span>
          </div>
        ) : null}
      </div>

      {database === null ? (
        <section className="meter-card">
          <p className="meter-empty">{t.meter.noUsage}</p>
          <p className="meter-muted">{t.meter.noUsageHint}</p>
        </section>
      ) : (
        <Dashboard
          sessions={sessions}
          sessionId={sessionId}
          database={database}
          now={now}
          trimmedBefore={trimmedBefore}
        />
      )}
    </main>
  )
}

/**
 * All the sessions of this device, null before they are read. It starts listening **first** and then reads, so as not
 * to miss a change that comes during the read. Changes that came in the meantime are put on top of what was read (the
 * read may show the state before the change).
 */
function useReadMeterSessions(): ReadMeterSession[] | null {
  const [byId, setById] = useState<Map<string, ReadMeterSession> | null>(null)

  useEffect(() => {
    let isMounted = true
    let isLoaded = false
    const early = new Map<string, ReadMeterSession | null>()

    const unwatch = watchReadMeterSessions(({ updated, removed }) => {
      if (!isMounted) {
        return
      }

      if (!isLoaded) {
        for (const session of updated) {
          early.set(session.id, session)
        }

        for (const id of removed) {
          early.set(id, null)
        }

        return
      }

      setById((previous) => {
        const next = new Map(previous ?? [])

        for (const session of updated) {
          next.set(session.id, session)
        }

        for (const id of removed) {
          next.delete(id)
        }

        return next
      })
    })

    readReadMeterSessions()
      .then((sessions) => {
        if (!isMounted) {
          return
        }

        const next = new Map<string, ReadMeterSession>()

        for (const session of sessions) {
          next.set(session.id, session)
        }

        for (const [id, session] of early) {
          if (session) {
            next.set(id, session)
          } else {
            next.delete(id)
          }
        }

        isLoaded = true
        setById(next)
      })
      .catch((e) => console.log(e))

    return () => {
      isMounted = false
      unwatch()
    }
  }, [])

  return useMemo(() => (byId ? [...byId.values()] : null), [byId])
}

/**
 * The latest update time among the sessions deleted because of size (READ_METER_TRIMMED_KEY in utils/readMeter.ts), or
 * null if there are none. Like the sessions, it starts listening first and then reads. If the read finishes after a
 * change was heard, the heard value wins.
 */
function useReadMeterTrimmedBefore(): number | null {
  const [trimmedBefore, setTrimmedBefore] = useState<number | null>(null)

  useEffect(() => {
    let isMounted = true
    let hasHeard = false

    const unwatch = watchReadMeterTrimmedBefore((value) => {
      if (isMounted) {
        hasHeard = true
        setTrimmedBefore(value)
      }
    })

    readReadMeterTrimmedBefore()
      .then((value) => {
        if (isMounted && !hasHeard) {
          setTrimmedBefore(value)
        }
      })
      .catch((e) => console.log(e))

    return () => {
      isMounted = false
      unwatch()
    }
  }, [])

  return trimmedBefore
}

/** The current time, updated every minute, so that "Today" moves on when midnight passes. */
function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)

    return () => clearInterval(timer)
  }, [intervalMs])

  return now
}
