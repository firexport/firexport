import { useEffect, useState } from 'react'

import { readConsoleDatabase } from '../../../../utils/consoleQuery'
import { readQuickQueries, watchQuickQueries } from '../../../../utils/quickQuery'
import type { QuickQuery } from '../../../../utils/quickQuery'

/** The project and database of the console URL (with `(default)` resolved). */
export type QuickQueryDatabase = { project: string; database: string }

/** Where a new quick query lives: that database and the collection ID (`quickCollectionOf` in utils/quickQuery.ts). */
export type QuickQueryPlace = QuickQueryDatabase & { collection: string }

/**
 * The project and database the console URL points to. null when they cannot be read, and no quick queries are drawn
 * there.
 */
export function quickQueryDatabaseOf(url: URL): QuickQueryDatabase | null {
  return readConsoleDatabase(url)
}

/**
 * All quick queries on this device (every project): read once at first, then kept up to date when another tab changes
 * them.
 */
export function useQuickQueries(): { queries: QuickQuery[]; isLoaded: boolean } {
  const [queries, setQueries] = useState<QuickQuery[]>([])
  const [isLoaded, setIsLoaded] = useState(false)

  useEffect(() => {
    let isMounted = true

    readQuickQueries().then((stored) => {
      if (isMounted) {
        setQueries(stored)
        setIsLoaded(true)
      }
    })

    const stop = watchQuickQueries((next) => {
      if (isMounted) {
        setQueries(next)
        setIsLoaded(true)
      }
    })

    return () => {
      isMounted = false
      stop()
    }
  }, [])

  return { queries, isLoaded }
}
