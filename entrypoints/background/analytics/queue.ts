import { sendBatch } from '../api/mixpanel.api'

// The analytics event queue. It is kept in storage.local so that events are not lost even if the MV3 worker dies.
//
// Events are queued in exactly the shape sent to `/import` (with the common properties, time, distinct_id and
// $insert_id all attached). That way flush sends the array as is, and the $lib_version or ip of an event that goes out
// late does not differ from the time it was queued. `queuedAt` is the only field outside the shape that is sent: it is
// for the TTL and is stripped when sending. The TTL must not be measured with `properties.time`: the time of purchased
// is the order time, so after a late activation the event would be more than 7 days old the moment it is queued.
//
// **All writes stand in a single line.** get/set of storage.local are not atomic, so without the chain, the order
// enqueue.get → removal.get → enqueue.set → removal.set would lose the new event. Every operation that reads, changes
// and writes goes through `serialized()`, and the install record (identity.ts) uses the same chain, because there is a
// place (onInstalled) that has to write the record and the queue in a single set. MV3 has a single worker instance, so
// a chain in module scope is enough.
//
// **Only one flush runs at a time.** If it is called while one is running, it only sets dirty and returns that promise.
// Without this, the two moments "right after queueing" and "right after handling a message" would send the same batch
// twice. Since `$insert_id` is fixed in the queue, a retry does not create duplicates (Mixpanel keeps only one when
// (event, time, distinct_id, $insert_id) are the same), but the number of requests would double.
//
// **View events (`VIEW_EVENTS`) differ in two ways (2026-09-17).** They occur on every page change in the console, so
// there are orders of magnitude more of them than of the others. (1) They are dropped first when the limit is reached,
// so that they do not push out `export` in an install whose queue is always full because an ad blocker blocks it. (2)
// They are not sent right after queueing but collected for `VIEW_FLUSH_DELAY_MS`, so that not every page change sends
// an `/import` request. It does not wait until a certain number has gathered, because installs that open the console a
// few times and leave are exactly what these events are meant to show, and the worker of such an install may never wake
// up again.

export type QueuedEvent = {
  event: string
  properties: Record<string, any>
  /**
   * When it was queued (ms). The TTL is measured with this, not with `properties.time` (see the header comment).
   * Stripped when sending.
   */
  queuedAt: number
}

export type QueueState = {
  queue: QueuedEvent[]
  /**
   * The number of events dropped because of the limit. Once the next queued event has carried it as
   * `analytics_dropped`, counting starts over.
   */
  dropped: number
}

export const QUEUE_KEY = 'analyticsQueue'
export const BACKOFF_KEY = 'analyticsBackoffUntil'
export const DROPPED_KEY = 'analyticsDropped'

/**
 * The queue limit. On overflow, `VIEW_EVENTS` are dropped one kind at a time from the front of the list, oldest first,
 * and if it still overflows, the oldest of the rest are dropped. `installed` and `purchased` are never dropped: those
 * two are the denominator and the numerator.
 */
export const MAX_QUEUE_LENGTH = 200
/**
 * Events that have been in the queue longer than this are dropped. The queue is a place where emails, console addresses
 * and document IDs remain on disk, so they are not kept forever.
 */
export const QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000
/**
 * How long to wait before sending after a view event was queued. An MV3 worker lives for about 30 seconds after the
 * last message, so this is shorter.
 */
export const VIEW_FLUSH_DELAY_MS = 5_000
const BACKOFF_MIN_MS = 2_000
const BACKOFF_MAX_MS = 60_000
const PROTECTED_EVENTS: readonly string[] = ['installed', 'purchased']
/**
 * Events that are dropped first, in this order, when the limit is reached, and that are not sent right after queueing
 * (see the header comment).
 */
const VIEW_EVENTS: readonly string[] = ['page_view', 'ui_view']

let chain: Promise<unknown> = Promise.resolve()

function noop() {}

/**
 * Puts operations that read, change and write storage.local in a single line. The next one runs even if the previous
 * one failed.
 *
 * **Calling serialized() again from inside the chain waits forever**: inside it, read storage directly.
 */
export function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task)
  chain = run.then(noop, noop)
  return run
}

async function readState(): Promise<QueueState> {
  const stored = await browser.storage.local.get([QUEUE_KEY, DROPPED_KEY])
  const queue = stored[QUEUE_KEY]
  const dropped = stored[DROPPED_KEY]

  return {
    queue: Array.isArray(queue) ? queue : [],
    dropped: typeof dropped === 'number' && dropped > 0 ? dropped : 0,
  }
}

export type QueueOp<T> = (state: QueueState) => Promise<{
  state: QueueState
  result: T
  /**
   * Other keys that have to be written in **the same set** as the queue. onInstalled passes the install record here.
   */
  alongside?: Record<string, unknown>
}>

/**
 * Reads the queue inside the chain and writes the state op returned. It does not write back a snapshot; it always reads
 * again inside.
 */
export function withQueue<T>(op: QueueOp<T>): Promise<T> {
  return serialized(async () => {
    const before = await readState()
    const { state, result, alongside } = await op(before)

    await browser.storage.local.set({ [QUEUE_KEY]: state.queue, [DROPPED_KEY]: state.dropped, ...alongside })

    return result
  })
}

/**
 * A new queue with the limit and the TTL applied. A pure function.
 *
 * The TTL is based on `queuedAt` and does not count toward the dropped number (those left because they were old, not
 * because the queue overflowed). For the limit, the kinds with the lowest `evictionRank` go first, the oldest first
 * within a kind, and their number is returned as `overflow`. The order of what remains is unchanged. If the protected
 * events alone exceed the limit, they are left as is: they are kept to the last.
 */
export function trim(queue: QueuedEvent[], now: number): { queue: QueuedEvent[]; overflow: number } {
  const alive = queue.filter((item) => now - item.queuedAt <= QUEUE_TTL_MS)

  let excess = alive.length - MAX_QUEUE_LENGTH

  if (excess <= 0) {
    return { queue: alive, overflow: 0 }
  }

  const ranks = alive.map((item) => evictionRank(item.event))
  const evicted = new Set<number>()

  for (let rank = 0; rank <= VIEW_EVENTS.length && excess > 0; rank += 1) {
    for (let index = 0; index < alive.length && excess > 0; index += 1) {
      if (ranks[index] === rank) {
        evicted.add(index)
        excess -= 1
      }
    }
  }

  return { queue: alive.filter((_, index) => !evicted.has(index)), overflow: evicted.size }
}

/**
 * The order of dropping when the limit is reached. Lower goes first. For view events it is the position in
 * `VIEW_EVENTS`, the rest come after that, and protected events are never dropped.
 */
function evictionRank(event: string): number {
  if (PROTECTED_EVENTS.includes(event)) {
    return Number.POSITIVE_INFINITY
  }

  const viewRank = VIEW_EVENTS.indexOf(event)

  return viewRank === -1 ? VIEW_EVENTS.length : viewRank
}

/**
 * Whether it is an event that is not sent right after queueing but collected with `scheduleFlush` (see the header
 * comment).
 */
export function isViewEvent(event: string): boolean {
  return VIEW_EVENTS.includes(event)
}

/**
 * The new state after appending an event and trimming. A pure function. If events were dropped up to now, this event
 * carries their number as `analytics_dropped`, and the counter starts over with the number this trim dropped.
 */
export function append(state: QueueState, event: QueuedEvent, now: number): QueueState {
  const stamped =
    state.dropped > 0 ? { ...event, properties: { ...event.properties, analytics_dropped: state.dropped } } : event

  const trimmed = trim([...state.queue, stamped], now)

  return { queue: trimmed.queue, dropped: trimmed.overflow }
}

/** Puts an event in the queue. It does not send; the caller calls flush() separately. */
export function enqueue(event: QueuedEvent): Promise<void> {
  return withQueue(async (state) => ({ state: append(state, event, Date.now()), result: undefined }))
}

let inflight: Promise<void> | undefined
let dirty = false
/**
 * The backoff of the last failure. 0 means it never failed or has succeeded since. If the worker dies, it starts again
 * from 2s.
 */
let backoffMs = 0

/**
 * Sends the queue. Only one runs at a time (see the header comment). When done, it runs once more if dirty, or if
 * something was removed, the queue still has events and there is no backoff. Does not throw: a failure stays in the
 * queue and the backoff.
 */
export function flush(): Promise<void> {
  if (inflight) {
    dirty = true
    return inflight
  }

  inflight = (async () => {
    try {
      let again = true

      while (again) {
        dirty = false
        const progressed = await flushOnce()
        again = dirty || progressed
      }
    } finally {
      inflight = undefined
    }
  })()

  return inflight
}

let scheduled: ReturnType<typeof setTimeout> | undefined

/**
 * Flushes after `VIEW_FLUSH_DELAY_MS`. Does nothing if one is already scheduled; view events that arrive in the
 * meantime go out in the same batch. If the worker dies before that, `flushIfPending` sends them at the next wake-up.
 */
export function scheduleFlush(): void {
  if (scheduled) {
    return
  }

  scheduled = setTimeout(() => {
    scheduled = undefined
    flush().catch((e) => console.log(e))
  }, VIEW_FLUSH_DELAY_MS)
}

/**
 * Sends only if the queue is not empty. Called after handling a message and by onStartup. If only view events are left,
 * it does not send right away but leaves it to `scheduleFlush`; otherwise this function would defeat the collecting
 * right after handling the message of a view event.
 */
export async function flushIfPending(): Promise<void> {
  const { queue } = await readState()

  if (queue.length === 0) {
    return
  }

  if (queue.every((item) => isViewEvent(item.event))) {
    scheduleFlush()
    return
  }

  await flush()
}

async function isBackingOff(now: number): Promise<boolean> {
  const { [BACKOFF_KEY]: until } = await browser.storage.local.get(BACKOFF_KEY)
  return typeof until === 'number' && now < until
}

/**
 * Sends one batch and applies the result to the queue. true if "something was removed, the queue still has events, and
 * there is no backoff".
 */
async function flushOnce(): Promise<boolean> {
  const now = Date.now()

  if (await isBackingOff(now)) {
    return false
  }

  // Applies the TTL once more before sending: a queue that sat for days while offline is filtered here.
  const batch = await withQueue(async (state) => {
    const trimmed = trim(state.queue, now)
    return { state: { queue: trimmed.queue, dropped: state.dropped + trimmed.overflow }, result: trimmed.queue }
  })

  if (batch.length === 0) {
    return false
  }

  const outcome = await send(batch)
  const removed = new Set(outcome.removed)

  // Removing what succeeded does not write back a snapshot: it reads again inside the chain and filters out only those
  // $insert_ids. That is how events that arrived while sending survive.
  const remaining =
    removed.size === 0
      ? batch.length
      : await withQueue(async (state) => {
          const queue = state.queue.filter((item) => !removed.has(item.properties.$insert_id))
          return { state: { ...state, queue }, result: queue.length }
        })

  if (outcome.retry) {
    backoffMs = backoffMs === 0 ? BACKOFF_MIN_MS : Math.min(backoffMs * 2, BACKOFF_MAX_MS)
    await browser.storage.local.set({ [BACKOFF_KEY]: Date.now() + backoffMs })
    return false
  }

  backoffMs = 0
  await browser.storage.local.remove(BACKOFF_KEY)

  return removed.size > 0 && remaining > 0
}

type SendOutcome = {
  /** The `$insert_id`s to remove from the queue: sent, or dropped because a retry would fail for the same reason. */
  removed: string[]
  /** If true, the rest is left in place and it backs off. */
  retry: boolean
}

function insertIds(batch: QueuedEvent[]): string[] {
  return batch.map((item) => String(item.properties.$insert_id))
}

/** What to do for each response status. 413 splits the batch in half and recurses. */
async function send(batch: QueuedEvent[]): Promise<SendOutcome> {
  let response: Response

  try {
    response = await sendBatch(batch)
  } catch (e) {
    console.log(e)
    return { removed: [], retry: true }
  }

  if (response.ok) {
    return { removed: insertIds(batch), retry: false }
  }

  if (response.status === 413) {
    if (batch.length <= 1) {
      // A single event is too large on its own. It cannot be split in half, so it is dropped: a retry would end the
      // same.
      console.log('analytics: dropping an event too large for /import')
      return { removed: insertIds(batch), retry: false }
    }

    const half = Math.ceil(batch.length / 2)
    const first = await send(batch.slice(0, half))
    const second = await send(batch.slice(half))

    return { removed: [...first.removed, ...second.removed], retry: first.retry || second.retry }
  }

  if (response.status === 429 || response.status >= 500) {
    return { removed: [], retry: true }
  }

  if (response.status === 400) {
    const failed = await readFailedRecords(response)

    if (failed.length > 0) {
      // strict=1 validation failed. Retrying those records would end the same, so only they are removed and the rest
      // stay.
      const removed = failed
        .map((record) =>
          typeof record.$insert_id === 'string'
            ? record.$insert_id
            : typeof record.index === 'number'
              ? batch[record.index]?.properties.$insert_id
              : undefined,
        )
        .filter((id): id is string => typeof id === 'string')

      console.log(`analytics: ${removed.length} event(s) failed validation`, failed)
      return { removed, retry: false }
    }
  }

  // 400 (without records), 401, 403 and other 4xx: the token or the shape of the request is wrong, so a retry is
  // pointless.
  console.log(`analytics: dropping a batch of ${batch.length}, status ${response.status}`)
  return { removed: insertIds(batch), retry: false }
}

async function readFailedRecords(response: Response): Promise<Array<{ index?: number; $insert_id?: string }>> {
  try {
    const body = await response.json()
    return Array.isArray(body?.failed_records) ? body.failed_records : []
  } catch {
    return []
  }
}
