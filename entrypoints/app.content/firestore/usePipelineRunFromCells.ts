import { useEffect, useState } from 'react'

import { latestPipelineRun } from './pipeline'
import type { ExportSurface } from './useApp'
import { readDatabasePrefix } from './util'

/**
 * How often to look at the run record again, the same as in useResultPresence.ts. It is one Map lookup, so it is cheap.
 */
const PIPELINE_RUN_INTERVAL_MS = 500

/**
 * Whether the editor's last run was **rebuilt from the console's display cells** (2026-12-14, `isFromCells` in
 * pipeline.ts). The menu tags use it: a type-preserving JSON is not produced from such a run (useApp.tsx), so the
 * `Types` tag does not appear either. The export does not use this; it reads the run record again at the moment of the
 * press.
 *
 * A run changes without telling us (running again, switching the database; some of these do not change the URL), so
 * this polls at a short interval. When the value is the same, React does not render again. It runs only on the editor
 * screen: runs of the query builder do not use this record.
 */
export function usePipelineRunFromCells(surface: ExportSurface): boolean {
  const [isFromCells, setIsFromCells] = useState(() => readIsFromCells(surface))

  useEffect(() => {
    if (surface !== 'pipeline') {
      setIsFromCells(false)
      return
    }

    const read = () => {
      setIsFromCells(readIsFromCells(surface))
    }

    read()

    const timer = setInterval(read, PIPELINE_RUN_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [surface])

  return isFromCells
}

function readIsFromCells(surface: ExportSurface): boolean {
  if (surface !== 'pipeline') {
    return false
  }

  const database = readDatabasePrefix(new URL(location.href))

  return database !== null && latestPipelineRun(database)?.isFromCells === true
}
