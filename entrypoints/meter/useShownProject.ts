import { useCallback, useEffect, useRef, useState } from 'react'

import { requestGoogleApi } from '../../utils/googleApi'
import { GOOGLE_FREE_PROJECT_KEY, freeProjectOf } from '../../utils/googleProject'
import { LICENSE_WATCH_KEYS } from '../../utils/pass'
import { keepDatabases, projectOfDatabase } from '../../utils/readMeter'
import type { ReadMeterSession } from '../../utils/readMeter'

// The project that the Console usage page shows (2026-12-13, header comment of utils/readMeter.ts, "Free: the active
// project only"). On Free, the console usage of projects other than the active project is hidden and not collected.
//
// - On Free, only the databases of the active project are drawn. This hides the records collected before the block and
//   those from a time on Pro or a pass. While there is no active project yet, nothing is drawn.
// - The decision is the one stored in the background (`googleFreeProject`; the same answer as the active project field
//   of the popup, no network). It is asked again when the free project (`storage.local`) or the license
//   (`storage.sync`) changes, and every time `now` changes (1 minute; a pass can end while this page is open).
// - While it is being read it is `undefined`, and the drawing side shows a skeleton (so that counts of other projects
//   never show, not even briefly). If it cannot be read, nothing is hidden (`all`), the same rule as the console tab's
//   active project decision (header comment of app.content/plan/projectPlan.ts: what is gated is money, not data).

/**
 * `all`: Pro, or the decision could not be read. Otherwise the active project on Free (null if there is none, and then
 * nothing is shown).
 */
export type ShownProject = { all: true } | { all: false; projectId: string | null }

const ALL: ShownProject = { all: true }

/** The answer of `googleFreeProject` → the project to show. Nothing is hidden if it is malformed. */
export function shownProjectOf(value: unknown): ShownProject {
  if (typeof value !== 'object' || value === null) {
    return ALL
  }

  const { licensed, freeProject } = value as { licensed?: unknown; freeProject?: unknown }

  if (licensed !== false) {
    return ALL
  }

  if (freeProject === null) {
    return { all: false, projectId: null }
  }

  const projectId = freeProjectOf(freeProject)

  return projectId === null ? ALL : { all: false, projectId }
}

/** The sessions with only what belongs to the project to show. The same array if everything is shown. */
export function sessionsShown(sessions: ReadMeterSession[], shown: ShownProject): ReadMeterSession[] {
  if (shown.all) {
    return sessions
  }

  return sessions.map((session) =>
    keepDatabases(session, (database) => shown.projectId !== null && projectOfDatabase(database) === shown.projectId),
  )
}

/** The project to show; undefined before it has been read. */
export function useShownProject(now: number): ShownProject | undefined {
  const [shown, setShown] = useState<ShownProject | undefined>(undefined)
  // When requests overlap, only the last one is used, so that a late earlier answer does not overwrite a decision that
  // has just changed.
  const readRef = useRef(0)

  const reload = useCallback(async () => {
    const read = ++readRef.current
    let next: ShownProject

    try {
      next = shownProjectOf(await requestGoogleApi('googleFreeProject', {}))
    } catch (e) {
      console.log(e)
      next = ALL
    }

    if (read === readRef.current) {
      setShown(next)
    }
  }, [])

  // `now` sets how often it asks again (every minute; a pass can end while this page is open).
  useEffect(() => {
    reload().catch((e) => console.log(e))
  }, [reload, now])

  useEffect(() => {
    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      if (
        (areaName === 'local' && Object.hasOwn(changes, GOOGLE_FREE_PROJECT_KEY)) ||
        (areaName === 'sync' && LICENSE_WATCH_KEYS.some((key) => Object.hasOwn(changes, key)))
      ) {
        reload().catch((e) => console.log(e))
      }
    }

    browser.storage.onChanged.addListener(onChanged)

    return () => {
      browser.storage.onChanged.removeListener(onChanged)
    }
  }, [reload])

  return shown
}
