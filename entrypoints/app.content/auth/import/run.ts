import { AUTH_USERS_PER_REQUEST, GOOGLE_API_ERRORS, GoogleApiError, deniedReasonOf } from '../../../../utils/googleApi'
import type { AuthUserInfo, AuthUsersWriteResult } from '../../../../utils/googleApi'
import type { ReportLine } from '../../import/report'
import type { RunError, RunOutcome, RunProgress } from '../../import/RunSection'
import type { AuthPlannedUser, AuthRowProblem } from './plan'

// Authentication import: sends the planned users (2026-10-12). A pure function: it is given what sends (`send`: the
// background's `authUsersWrite` for the console's dialog, a fake in tests) and what sleeps (`sleep`).
//
// - **One request** holds up to 1000 users (`AUTH_USERS_PER_REQUEST`) or 2MB of JSON, whichever comes first. Requests
//   are sent **one after another**.
// - When a whole request fails with `RESOURCE_EXHAUSTED`, `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `INTERNAL`, `ABORTED`, a
//   network error, 502, 503 or 504, it backs off for 1, 2, 4 and 8 seconds and sends that batch again. At the fifth
//   attempt it stops and keeps what is left (the same shape as run.ts of the Firestore import). **Any other request
//   error (permission, consent needed, 400 …) stops it** and the remaining users are returned; the screen shows the
//   reason and calls it again with "Resume" or "Allow access".
// - `error[]` in a 200 is a **failure per user** (`index` is the position within that request): the other users went
//   in. They are not sent again.
// - **A request that failed ambiguously may have gone in**: only the response was missed, and the server may have
//   created the users. The users of that batch are marked `resent`, and if they fail with a kind of "already exists" in
//   a request that was sent again, they are counted separately as `maybeImported` (they may have gone in on the earlier
//   attempt). Users who come back through "Resume" carry that mark too.
// - A token with insufficient scope (403 `ACCESS_TOKEN_SCOPE_INSUFFICIENT`) is treated like "consent needed", because
//   the way to fix it is the same (reconnect with that account).
// - Stopping (`signal`) is checked only between batches: a batch that was sent is waited for to the end.

/**
 * One rejected user. `message` is Google's text as is (it contains the email, so it is used only on screen and in the
 * report).
 */
export type AuthUserFailure = { row: number; uid: string; message: string; maybeImported: boolean }

export type SendUsers = (users: AuthUserInfo[]) => Promise<AuthUsersWriteResult>

/**
 * The limit on the JSON of one request: Identity Toolkit's request limit is not documented. It is set well below
 * Firestore's (10MiB).
 */
export const MAX_AUTH_BATCH_BYTES = 2 * 1024 * 1024
export const MAX_ATTEMPTS = 5

const RETRYABLE_REQUEST_CODES = new Set([
  'RESOURCE_EXHAUSTED',
  'UNAVAILABLE',
  'DEADLINE_EXCEEDED',
  'INTERNAL',
  'ABORTED',
  'NETWORK_ERROR',
  'HTTP_502',
  'HTTP_503',
  'HTTP_504',
])

/**
 * Failures per user of the "already exists" kind, measured on the emulator (2026-10-12):
 * `localId belongs to an existing account - can not overwrite.`, `email exists in other account in database`,
 * `raw id exists in other account in database`. On prod (2026-10-13, `firexport-test`) all three were the same to the
 * character.
 */
const EXISTS_MESSAGE = /exist/i

/**
 * The kind of a rejected user: the `code` in the report, and the screen turns the three common ones into words.
 * `maybe_imported` failed with "already exists" in a request that was sent again; the other three are told apart by the
 * shape of Google's text (the same on the emulator and prod, see above; if the text changes and none matches, it is
 * `rejected` with Google's text as is).
 */
export type AuthFailureKind = 'maybe_imported' | 'uid_exists' | 'email_exists' | 'provider_exists' | 'rejected'

export function authFailureKind(failure: AuthUserFailure): AuthFailureKind {
  if (failure.maybeImported) {
    return 'maybe_imported'
  }

  if (!EXISTS_MESSAGE.test(failure.message)) {
    return 'rejected'
  }

  if (/local ?id|\buid\b/i.test(failure.message)) {
    return 'uid_exists'
  }

  if (/email/i.test(failure.message)) {
    return 'email_exists'
  }

  return /raw ?id|federated/i.test(failure.message) ? 'provider_exists' : 'rejected'
}

/**
 * The lines of the report: rows that were not sent (`skipped`: the code of the reason and the field) and rejected users
 * (`failed`: the kind and Google's text). The columns are those of `reportCsv(lines, 'uid')` in import/report.ts.
 */
export function authReportLines(problems: AuthRowProblem[], failures: AuthUserFailure[]): ReportLine[] {
  const lines: ReportLine[] = []

  for (const problem of problems) {
    lines.push({
      row: problem.row,
      id: problem.uid ?? '',
      result: 'skipped',
      code: problem.code,
      field: problem.field ?? '',
      message: problem.claim ?? '',
    })
  }

  for (const failure of failures) {
    lines.push({
      row: failure.row,
      id: failure.uid,
      result: 'failed',
      code: authFailureKind(failure),
      field: '',
      message: failure.message,
    })
  }

  return lines
}

/** How long to back off before the n-th resend: 1, 2, 4 and 8 seconds. */
export function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 30_000)
}

export async function runAuthImport(
  planned: AuthPlannedUser[],
  {
    send,
    onProgress,
    signal,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    send: SendUsers
    onProgress?: (progress: RunProgress) => void
    signal?: AbortSignal
    sleep?: (ms: number) => Promise<void>
  },
): Promise<RunOutcome<AuthPlannedUser, AuthUserFailure>> {
  const queue = [...planned]
  const failures: AuthUserFailure[] = []
  let written = 0

  const result = (
    state: RunOutcome<AuthPlannedUser, AuthUserFailure>['state'],
    batch: AuthPlannedUser[] = [],
    error: RunError | null = null,
  ): RunOutcome<AuthPlannedUser, AuthUserFailure> => ({
    state,
    written,
    failures,
    remaining: [...batch, ...queue],
    error,
  })

  onProgress?.({ written, failed: 0 })

  while (queue.length > 0) {
    if (signal?.aborted) {
      return result('cancelled')
    }

    let batch = takeBatch(queue)
    let response: AuthUsersWriteResult | null = null

    for (let attempt = 1; ; attempt += 1) {
      try {
        response = await send(batch.map((item) => item.user))
        break
      } catch (e) {
        const error = errorOf(e)

        if (!RETRYABLE_REQUEST_CODES.has(error.code)) {
          return result('stopped', batch, error)
        }

        // The server may have created them: this tells apart an "already exists" after a resend (see the header
        // comment).
        batch = batch.map((item) => (item.resent ? item : { ...item, resent: true }))

        if (attempt >= MAX_ATTEMPTS) {
          return result('stopped', batch, error)
        }

        await sleep(backoffMs(attempt))

        if (signal?.aborted) {
          return result('cancelled', batch)
        }
      }
    }

    const failed = new Map<number, string>()

    for (const item of Array.isArray(response?.error) ? response.error : []) {
      if (Number.isInteger(item?.index) && item.index >= 0 && item.index < batch.length && !failed.has(item.index)) {
        failed.set(item.index, typeof item.message === 'string' ? item.message : '')
      }
    }

    batch.forEach((item, index) => {
      const message = failed.get(index)

      if (message === undefined) {
        written += 1
        return
      }

      failures.push({
        row: item.row,
        uid: item.uid,
        message,
        maybeImported: item.resent === true && EXISTS_MESSAGE.test(message),
      })
    })

    onProgress?.({ written, failed: failures.length })
  }

  return result('done')
}

/**
 * Takes up to 1000 users or 2MB off the front. If a single one is over 2MB, it takes just that one (the fields of one
 * user cannot get that big, given the limits).
 */
function takeBatch(queue: AuthPlannedUser[]): AuthPlannedUser[] {
  // INFO: Leaves ample room for the shell of the body (`{"users":[`…`],"allowOverwrite":false,"sanityCheck":true}`) and
  // the commas.
  let bytes = 128
  let count = 0

  while (count < queue.length && count < AUTH_USERS_PER_REQUEST) {
    const user = queue[count]?.user
    const next = user ? new TextEncoder().encode(JSON.stringify(user)).length + 1 : 0

    if (count > 0 && bytes + next > MAX_AUTH_BATCH_BYTES) {
      break
    }

    bytes += next
    count += 1
  }

  return queue.splice(0, count)
}

function errorOf(e: unknown): RunError {
  if (e instanceof GoogleApiError) {
    // A token with insufficient scope: the way to fix it is "Allow access", so it is treated as consent needed (the
    // screen shows that button). The detailed text is kept as is.
    if (deniedReasonOf(e) === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
      return { code: GOOGLE_API_ERRORS.consentRequired, detail: e.detail }
    }

    return { code: e.code, detail: e.detail }
  }

  return { code: 'EXTENSION_ERROR', detail: e instanceof Error ? e.message : String(e) }
}
