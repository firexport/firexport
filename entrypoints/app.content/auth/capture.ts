import type { SaveData } from '../type'
import { AUTH_USERS_PER_MESSAGE_LIMIT, readAuthUserRecord } from '../../../utils/authUsers'
import type { AuthUserRecord } from '../../../utils/authUsers'

// The user records that the advanced export of Authentication > Users uses (2026-09-29). The interceptor
// (auth.interceptor.ts) filters the console's `accounts:query` response and sends it; this module holds the records
// **by project and UID**, and the export looks them up by the UID of the scraped row. Since 2026-11-28 the
// `accounts:lookup` response for a user created with the console's own "Add user" form also arrives as the same message
// (that form does not request the list again). Nothing changed here for that.
//
// **Why pair by UID.** The console requests each page anew whenever the page changes (measured: also when going back to
// an earlier page). So while basic walks through the pages, the records of every row arrive in this tab. We do not need
// to know which query (search, sort, page size) a response belonged to: the row on screen is the reference, and its UID
// points to the most recently seen record. That is why the request body (which contains the search text) did not have
// to be sent along.
//
// **This listener has no origin check** (app.content/index.ts). The shape is filtered again here (utils/authUsers.ts,
// the same allowlist as the sender's) and the amount is limited. What a forged message can do is **swap in advanced
// values for a UID that is on screen**: a record is used only when, at pairing, its disabled state equals the one on
// screen and, if the identifier on screen is shaped like an email or a phone number, the record has that same value
// (recordMatchesRow in users.ts; a record without it counts as a mismatch), and it cannot add rows. A forgery that
// reads the text on screen and matches it is not stopped, and neither are forged values in the other fields (display
// name, claims …).
//
// The records exist only in the memory of this device. They are not written to storage, and they are gone when the tab
// is closed.

/**
 * The limit on records held by one tab. Beyond it, the records seen longest ago are dropped first. The export looks for
 * the records **right after** the response of each page arrives, so one page's worth is enough. That is why the limit
 * is not large (the same reason streaming writes do not hold every row in memory). 10,000 is 200 pages of 50 rows. If a
 * dropped user is on the start page, the export asks the console for that page again (refreshStartPage in useApp). The
 * number is not measured; it was chosen to limit memory.
 */
export const AUTH_USERS_CAPTURE_LIMIT = 10_000

/**
 * The shape of a project ID: the characters of a GCP project ID (letters, digits and `-`, the `.` and `:` of old
 * domain-scoped IDs, and `_` for leeway). It is one segment of the console path. The key's separator (NUL), whitespace
 * and `/` cannot appear in it, so that nothing can imitate the key of another project.
 */
const PROJECT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,127}$/

/**
 * `${project}\u0000${uid}` → record. The insertion order is the order in which they were seen (a record seen again is
 * deleted and inserted again).
 */
const records = new Map<string, AuthUserRecord>()

/**
 * A version number that goes up every time the records change, and its listeners (2026-09-30, so that an open user
 * details card draws a record that arrived through a refresh right away). This number is the snapshot for
 * `useSyncExternalStore`.
 */
let version = 0
const listeners = new Set<() => void>()

/** Calls the listener when the records change. The returned function unsubscribes. */
export function subscribeCapturedAuthUsers(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** The current version number. */
export function capturedAuthUsersVersion(): number {
  return version
}

function notify(): void {
  version += 1

  for (const listener of listeners) {
    // INFO: A listener that throws does not stop the others or the storing (the same as notifyListings in
    // documentList.ts).
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }
}

export const saveAuthUsers: SaveData = (data) => {
  const { authUsersProject: project, authUsers: users } = data ?? {}

  if (typeof project !== 'string' || !PROJECT_PATTERN.test(project) || !Array.isArray(users)) {
    return
  }

  let stored = 0

  // INFO: The same limit as on the sending side (readAuthUserRecords in utils/authUsers.ts): this listener does not
  // trust the sender.
  for (const raw of users.slice(0, AUTH_USERS_PER_MESSAGE_LIMIT)) {
    const record = readAuthUserRecord(raw)

    if (!record) {
      continue
    }

    const key = keyOf(project, record.localId)

    records.delete(key)
    records.set(key, record)
    stored += 1
  }

  while (records.size > AUTH_USERS_CAPTURE_LIMIT) {
    const oldest = records.keys().next().value

    if (oldest === undefined) {
      break
    }

    records.delete(oldest)
  }

  // INFO: If nothing was stored (only entries of the wrong shape), the listeners are not woken.
  if (stored > 0) {
    notify()
  }
}

/** The most recently seen record for that UID in that project. Undefined when there is none. */
export function capturedAuthUser(project: string, uid: string): AuthUserRecord | undefined {
  return records.get(keyOf(project, uid))
}

/** Empties the records. Only tests call it; the extension runtime does not. */
export function resetCapturedAuthUsers(): void {
  records.clear()
  notify()
}

/**
 * How many records of that project are held: the `count_cache` of the export event (the number this tab has received;
 * it corresponds to the query builder's "number of cached documents in the scope" and the editors' "number of results
 * that run received").
 */
export function countCapturedAuthUsers(project: string): number {
  const prefix = keyOf(project, '')
  let count = 0

  for (const key of records.keys()) {
    if (key.startsWith(prefix)) {
      count += 1
    }
  }

  return count
}

function keyOf(project: string, uid: string): string {
  return `${project}\u0000${uid}`
}
