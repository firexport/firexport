import { useEffect, useState } from 'react'

import type { ExportSurface } from './useApp'
import { readResultPresence } from './util'
import type { ResultPresence } from './util'

/**
 * How often the result table is read again. It is only a couple of querySelector calls, so it is cheap. Same value as
 * the watch of the editor gate.
 */
const RESULT_PRESENCE_INTERVAL_MS = 500

/**
 * Whether the result table has rows, as screen state (2026-09-25: Export is disabled when the result is empty,
 * readResultPresence in util.ts).
 *
 * **It is read again at short intervals.** The console redraws the table on every query run, on every page change and,
 * in the editor, on every database change, and it tells us about none of them (many do not even change the URL). When
 * the value is the same, React does not render again.
 */
export function useResultPresence(surface: ExportSurface): ResultPresence {
  const [presence, setPresence] = useState<ResultPresence>(() => readResultPresence(surface))

  useEffect(() => {
    const read = () => {
      setPresence(readResultPresence(surface))
    }

    read()

    const timer = setInterval(read, RESULT_PRESENCE_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [surface])

  return presence
}
