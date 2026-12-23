import { requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreTarget } from '../../../../utils/googleApi'

// The edition of the database (2026-12-17, the Gemini field; moved out of gemini.ts on 2026-12-19 because the run
// manager (runner.ts) uses it too). The Gemini field uses it to decide whether to say that pipelines are available, and
// query explain to decide which requests carry the explain option (explainWire.ts: only pipelines on Enterprise, only
// queries and aggregations on Standard).

/** Whether each database is Enterprise. Only what was read successfully is remembered. */
const editions = new Map<string, Promise<boolean | null>>()
/** Those whose read has finished, available without waiting (`knownJsQueryEdition`). */
const known = new Map<string, boolean>()

/** How long to wait for the edition. Past it, the edition counts as unknown (so that the question is not delayed). */
const EDITION_TIMEOUT_MS = 3_000

/**
 * Whether the database is Enterprise: `databaseEdition` of the admin API (`getDatabase` in the background; it is not a
 * document read, so it is not billed; the same request as document history). On the Script screen the console has taken
 * its view down, so the editor (Enterprise) and the query builder (Standard) cannot be used to tell. null if there is
 * no account (access not granted yet) or it could not be read. A failed read is not remembered.
 */
export function jsQueryEditionOf(
  key: string,
  target: FirestoreTarget,
  account: string | null,
): Promise<boolean | null> {
  const reading = editions.get(key)

  if (reading !== undefined) {
    return reading
  }

  if (account === null) {
    return Promise.resolve(null)
  }

  const asked = requestGoogleApi('firestoreRead', { account, target, request: { op: 'getDatabase' } })
    .then(({ result }) => {
      const isEnterprise = (result as { databaseEdition?: unknown } | null)?.databaseEdition === 'ENTERPRISE'

      known.set(key, isEnterprise)

      return isEnterprise
    })
    .catch((e): null => {
      console.log(e)
      editions.delete(key)
      return null
    })

  editions.set(key, asked)

  let timer: ReturnType<typeof setTimeout> | undefined

  return Promise.race([
    asked,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), EDITION_TIMEOUT_MS)
    }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * The edition already read, or null if not known yet. Neither asks nor waits (for callers that must not delay a
 * request: runner.ts).
 */
export function knownJsQueryEdition(key: string): boolean | null {
  return known.get(key) ?? null
}

/** For tests: forgets what was read. */
export function resetJsQueryEditionsForTest(): void {
  editions.clear()
  known.clear()
}
