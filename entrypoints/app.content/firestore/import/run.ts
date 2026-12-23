import { FIRESTORE_WRITES_PER_REQUEST, GoogleApiError } from '../../../../utils/googleApi'
import type { PlannedWrite } from './plan'

// Sends the planned writes (2026-10-12). It uses `batchWrite`: unlike `commit` it is not atomic, but each write
// succeeds on its own and `status` in the response reports them one by one. That suits an import: if one row out of ten
// thousand is wrong, the rest still go in, and only the wrong row is reported with its reason.
//
// The sending (`send`) is passed in: the console's import dialog passes the background's `firestoreWrite` (the token is
// there), tests pass a fake. The clock and the sleep are passed in too.
//
// - **Per request** up to 500 writes (Firestore's limit) and 9MB (below the request limit of 10MiB).
// - Paced at **up to 500 writes per second**, the starting rate Firestore recommends for a new collection (the 500 of
//   the 500/50/5 rule). It is not raised further (ten thousand rows take 20 seconds).
// - **What is resent**: if the whole request fails with `RESOURCE_EXHAUSTED`, `UNAVAILABLE`, `ABORTED`,
//   `DEADLINE_EXCEEDED`, `INTERNAL` or a network error, that batch; if a single write's status is one of those codes,
//   that write. Each after a backoff (1, 2, 4, 8 seconds). It stops at the fifth. **Any other request error
//   (permission, consent needed …) stops the run** and returns the remaining writes: the UI shows the reason and calls
//   again with "Resume".
// - Stopping (`signal`) is only checked between batches: a batch that was sent is waited for to the end (it has already
//   reached Firestore).

/** One status of the batchWrite response (google.rpc.Status). Success is an empty object (measured). */
export type BatchStatus = { code?: number; message?: string }

export type SendBatch = (writes: Array<{ [key: string]: unknown }>) => Promise<{ status?: BatchStatus[] } | null>

export type ImportProgress = { total: number; written: number; failed: number }

/**
 * One rejected write. `code` is the google.rpc.Code name (`ALREADY_EXISTS` …), `message` is Google's text as is (it
 * contains the document path, so it is only used on screen).
 */
export type WriteFailure = { row: number; id: string; code: string; message: string }

export type RunResult = {
  /**
   * `done`: everything was sent. `cancelled`: the user stopped it. `stopped`: stopped on an error that resending would
   * not fix (`error`).
   */
  state: 'done' | 'cancelled' | 'stopped'
  written: number
  failures: WriteFailure[]
  /**
   * Writes that were not sent yet (or were sent but put back because no answer came). "Resume" passes them in again.
   */
  remaining: PlannedWrite[]
  error: { code: string; detail: string } | null
}

export const MAX_BATCH_BYTES = 9 * 1024 * 1024
export const WRITES_PER_SECOND = 500
export const MAX_ATTEMPTS = 5

const RETRYABLE_REQUEST_CODES = new Set([
  'RESOURCE_EXHAUSTED',
  'UNAVAILABLE',
  'ABORTED',
  'DEADLINE_EXCEEDED',
  'INTERNAL',
  'NETWORK_ERROR',
  'HTTP_502',
  'HTTP_504',
])

/** Write statuses to resend: DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED, ABORTED, INTERNAL, UNAVAILABLE. */
const RETRYABLE_STATUS_CODES = new Set([4, 8, 10, 13, 14])

/** The names of google.rpc.Code. */
const CODE_NAMES = [
  'OK',
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
]

export function statusCodeName(code: number): string {
  return CODE_NAMES[code] ?? `CODE_${code}`
}

/** How long to back off before the nth resend: 1, 2, 4, 8 seconds (up to 30). */
export function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 30_000)
}

export async function runImport(
  writes: PlannedWrite[],
  {
    send,
    onProgress,
    signal,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = () => Date.now(),
  }: {
    send: SendBatch
    onProgress?: (progress: ImportProgress) => void
    signal?: AbortSignal
    sleep?: (ms: number) => Promise<void>
    now?: () => number
  },
): Promise<RunResult> {
  type Item = { planned: PlannedWrite; attempts: number; bytes: number }

  const queue: Item[] = writes.map((planned) => ({ planned, attempts: 1, bytes: writeBytes(planned.write) }))
  const total = writes.length
  const failures: WriteFailure[] = []
  let written = 0
  let nextAllowedAt = Number.NEGATIVE_INFINITY
  let backoff = 0

  const result = (state: RunResult['state'], error: RunResult['error'] = null): RunResult => ({
    state,
    written,
    failures,
    remaining: queue.map((item) => item.planned),
    error,
  })

  onProgress?.({ total, written, failed: 0 })

  while (queue.length > 0) {
    if (signal?.aborted) {
      return result('cancelled')
    }

    const batch = takeBatch(queue)
    const wait = Math.max(backoff, nextAllowedAt - now())

    backoff = 0

    if (wait > 0) {
      await sleep(wait)

      if (signal?.aborted) {
        queue.unshift(...batch)
        return result('cancelled')
      }
    }

    let response: { status?: BatchStatus[] } | null = null

    for (let attempt = 1; ; attempt += 1) {
      nextAllowedAt = now() + (batch.length / WRITES_PER_SECOND) * 1000

      try {
        response = await send(batch.map((item) => item.planned.write))
        break
      } catch (e) {
        const error = errorOf(e)

        if (!RETRYABLE_REQUEST_CODES.has(error.code) || attempt >= MAX_ATTEMPTS) {
          queue.unshift(...batch)
          return result('stopped', error)
        }

        await sleep(backoffMs(attempt))

        if (signal?.aborted) {
          queue.unshift(...batch)
          return result('cancelled')
        }
      }
    }

    const statuses = Array.isArray(response?.status) ? response.status : []

    batch.forEach((item, index) => {
      const status = statuses[index]
      // INFO: without a status (the response is too short; never seen) we do not know whether it succeeded. It is not
      // counted as a success.
      const code = status === undefined ? 2 : typeof status.code === 'number' ? status.code : 0

      if (code === 0) {
        written += 1
        return
      }

      if (RETRYABLE_STATUS_CODES.has(code) && item.attempts < MAX_ATTEMPTS) {
        backoff = Math.max(backoff, backoffMs(item.attempts))
        item.attempts += 1
        queue.push(item)
        return
      }

      failures.push({
        row: item.planned.row,
        id: item.planned.id,
        code: statusCodeName(code),
        message: typeof status?.message === 'string' ? status.message : '',
      })
    })

    onProgress?.({ total, written, failed: failures.length })
  }

  return result('done')
}

/**
 * Takes up to 500 writes and 9MB off the front. If a single write exceeds 9MB, only that one (Firestore rejects it and
 * it ends up as that write's failure).
 */
function takeBatch<T extends { bytes: number }>(queue: T[]): T[] {
  let bytes = 0
  let count = 0

  while (count < queue.length && count < FIRESTORE_WRITES_PER_REQUEST) {
    const next = queue[count]?.bytes ?? 0

    if (count > 0 && bytes + next > MAX_BATCH_BYTES) {
      break
    }

    bytes += next
    count += 1
  }

  return queue.splice(0, count)
}

/** The JSON bytes of one write. */
export function writeBytes(write: object): number {
  return new TextEncoder().encode(JSON.stringify(write)).length
}

function errorOf(e: unknown): { code: string; detail: string } {
  if (e instanceof GoogleApiError) {
    return { code: e.code, detail: e.detail }
  }

  return { code: 'EXTENSION_ERROR', detail: e instanceof Error ? e.message : String(e) }
}
