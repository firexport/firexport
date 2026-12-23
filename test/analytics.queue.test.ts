import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. It asserts the analytics queue (entrypoints/background/analytics/queue.ts) as the correct
// behavior: handling per response, keeping installed and purchased at the 200-event cap, the 7-day TTL, serialized
// writes, single-run flush, and keeping the time of queueing. Also the order in which view events (page_view, ui_view)
// are dropped first at the cap, and holding them before sending (2026-09-17).
//
// Only sendBatch is mocked (the mixpanel.api submodule, spreading importOriginal). Each case supplies the responses in
// order. The queue module keeps its chain, inflight promise and backoff at module scope, so each test uses
// vi.resetModules() + a dynamic import. The time is fixed with fake timers, because the backoff and the TTL look at
// Date.now.

const api = vi.hoisted(() => ({
  sendBatch: vi.fn<(events: any[]) => Promise<Response>>(),
}))

vi.mock('../entrypoints/background/api/mixpanel.api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../entrypoints/background/api/mixpanel.api')>()

  return { ...original, sendBatch: api.sendBatch }
})

const T0 = Date.parse('2026-09-12T00:00:00Z')

type Queue = typeof import('../entrypoints/background/analytics/queue')

async function loadQueue(): Promise<Queue> {
  return await import('../entrypoints/background/analytics/queue')
}

function event(name: string, id: string, queuedAt = Date.now()) {
  return { event: name, properties: { $insert_id: id, time: queuedAt, distinct_id: 'install-1' }, queuedAt }
}

function ok() {
  return new Response('{"num_records_imported":1,"status":"OK"}', { status: 200 })
}

function status(code: number, body = '{}') {
  return new Response(body, { status: code })
}

/** The list of $insert_id that the nth sendBatch call received. */
function sentIds(index: number): string[] {
  const call = api.sendBatch.mock.calls[index]

  if (!call) {
    throw new Error(`no sendBatch call at index ${index}`)
  }

  return call[0].map((item: any) => item.properties.$insert_id)
}

async function storedQueue(queue: Queue): Promise<any[]> {
  const { [queue.QUEUE_KEY]: stored } = await fakeBrowser.storage.local.get(queue.QUEUE_KEY)
  return Array.isArray(stored) ? stored : []
}

async function storedIds(queue: Queue): Promise<string[]> {
  return (await storedQueue(queue)).map((item) => item.properties.$insert_id)
}

async function backoffUntil(queue: Queue): Promise<number | undefined> {
  const { [queue.BACKOFF_KEY]: until } = await fakeBrowser.storage.local.get(queue.BACKOFF_KEY)
  return until
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  api.sendBatch.mockReset()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
})

describe('enqueue + flush', () => {
  it('queues in the exact /import shape and, on 200, removes what was sent from the queue; queuedAt is stripped from the request body', async () => {
    api.sendBatch.mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1'))
    await expect(storedQueue(queue)).resolves.toEqual([event('export', 'e1')])

    await queue.flush()

    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.sendBatch.mock.calls[0]?.[0]).toEqual([event('export', 'e1')])
    await expect(storedQueue(queue)).resolves.toEqual([])
    await expect(backoffUntil(queue)).resolves.toBeUndefined()
  })

  it('does not send when the queue is empty', async () => {
    const queue = await loadQueue()

    await queue.flush()
    await queue.flushIfPending()

    expect(api.sendBatch).not.toHaveBeenCalled()
  })
})

describe('handling per response', () => {
  it('400 + failed_records: removes only the events with those $insert_id values, keeps the rest and sends it again right away', async () => {
    api.sendBatch
      .mockResolvedValueOnce(
        status(
          400,
          JSON.stringify({
            code: 400,
            failed_records: [{ index: 1, $insert_id: 'bad', message: 'invalid' }],
            num_records_imported: 0,
          }),
        ),
      )
      .mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'good-1'))
    await queue.enqueue(event('export', 'bad'))
    await queue.enqueue(event('export', 'good-2'))
    await queue.flush()

    expect(sentIds(0)).toEqual(['good-1', 'bad', 'good-2'])
    // Everything except the validation failures goes out once more within the same flush.
    expect(sentIds(1)).toEqual(['good-1', 'good-2'])
    await expect(storedQueue(queue)).resolves.toEqual([])
  })

  it('when 400 + failed_records only gives an index, removes the event at that position', async () => {
    api.sendBatch
      .mockResolvedValueOnce(status(400, JSON.stringify({ failed_records: [{ index: 0 }] })))
      .mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'bad'))
    await queue.enqueue(event('export', 'good'))
    await queue.flush()

    expect(sentIds(1)).toEqual(['good'])
    await expect(storedQueue(queue)).resolves.toEqual([])
  })

  it.each([
    ['400 (no failed_records)', 400],
    ['401', 401],
    ['403', 403],
  ])('%s: drops the whole batch and calls console.log. No retry and no backoff', async (_label, code) => {
    api.sendBatch.mockResolvedValueOnce(status(code, '{"error":"invalid token"}'))
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1'))
    await queue.enqueue(event('installed', 'i1'))
    await queue.flush()

    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    await expect(storedQueue(queue)).resolves.toEqual([])
    await expect(backoffUntil(queue)).resolves.toBeUndefined()
    expect(console.log).toHaveBeenCalled()
  })

  it('413: splits the batch in half and sends again', async () => {
    api.sendBatch.mockResolvedValueOnce(status(413)).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1'))
    await queue.enqueue(event('export', 'e2'))
    await queue.enqueue(event('export', 'e3'))
    await queue.flush()

    expect(sentIds(0)).toEqual(['e1', 'e2', 'e3'])
    expect(sentIds(1)).toEqual(['e1', 'e2'])
    expect(sentIds(2)).toEqual(['e3'])
    await expect(storedQueue(queue)).resolves.toEqual([])
  })

  it('when 413 happens for a single event, drops that one: it cannot be split further', async () => {
    api.sendBatch.mockResolvedValueOnce(status(413))
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'huge'))
    await queue.flush()

    await expect(storedQueue(queue)).resolves.toEqual([])
  })

  it.each([
    ['429', () => status(429)],
    ['5xx', () => status(503)],
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s: keeps the events and backs off. Sends nothing during the backoff', async (_label, respond) => {
    api.sendBatch.mockImplementationOnce(async () => respond())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1'))
    await queue.flush()

    await expect(storedIds(queue)).resolves.toEqual(['e1'])
    await expect(backoffUntil(queue)).resolves.toBe(T0 + 2_000)

    await queue.flush()
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
  })

  it('the backoff grows 2s → 4s → 8s … 60s and is released on success', async () => {
    api.sendBatch
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1'))

    await queue.flush()
    await expect(backoffUntil(queue)).resolves.toBe(T0 + 2_000)

    vi.setSystemTime(T0 + 2_000)
    await queue.flush()
    await expect(backoffUntil(queue)).resolves.toBe(T0 + 2_000 + 4_000)

    vi.setSystemTime(T0 + 6_000)
    await queue.flush()
    await expect(backoffUntil(queue)).resolves.toBe(T0 + 6_000 + 8_000)

    vi.setSystemTime(T0 + 14_000)
    await queue.flush()
    expect(api.sendBatch).toHaveBeenCalledTimes(4)
    await expect(storedQueue(queue)).resolves.toEqual([])
    await expect(backoffUntil(queue)).resolves.toBeUndefined()
  })

  it('the backoff is capped at 60s', async () => {
    api.sendBatch.mockImplementation(async () => status(503))
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1'))

    let now = T0
    for (let attempt = 0; attempt < 8; attempt += 1) {
      vi.setSystemTime(now)
      await queue.flush()
      const until = (await backoffUntil(queue)) as number
      expect(until - now).toBeLessThanOrEqual(60_000)
      now = until
    }

    expect((await backoffUntil(queue)) as number).toBe(now)
    expect(now - T0).toBe(2_000 + 4_000 + 8_000 + 16_000 + 32_000 + 60_000 * 3)
  })

  it('the time of queueing and $insert_id stay the same across retries: Mixpanel deduplicates by those two', async () => {
    api.sendBatch.mockResolvedValueOnce(status(503)).mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('export', 'e1', T0))
    await queue.flush()

    vi.setSystemTime(T0 + 60 * 60 * 1000)
    await queue.flush()

    const retried = api.sendBatch.mock.calls[1]?.[0][0]
    expect(retried.properties.time).toBe(T0)
    expect(retried.properties.$insert_id).toBe('e1')
  })
})

describe('cap and TTL', () => {
  it('append: over 200 events, drops the oldest ones that are not installed or purchased, and counts them', async () => {
    const { append, MAX_QUEUE_LENGTH } = await loadQueue()

    const full = [
      event('installed', 'installed'),
      event('purchased', 'purchased'),
      ...Array.from({ length: MAX_QUEUE_LENGTH - 2 }, (_, i) => event('export', `e${i}`)),
    ]

    const once = append({ queue: full, dropped: 0 }, event('export', 'new-1'), T0)

    expect(once.queue).toHaveLength(MAX_QUEUE_LENGTH)
    expect(once.dropped).toBe(1)
    // The denominator (installed) and the numerator (purchased) are kept to the end. What was dropped is the oldest
    // export.
    expect(once.queue.map((item) => item.properties.$insert_id)).toEqual(
      expect.arrayContaining(['installed', 'purchased', 'new-1']),
    )
    expect(once.queue.map((item) => item.properties.$insert_id)).not.toContain('e0')

    // The next event added carries the dropped count as analytics_dropped, and the counter restarts from the number
    // dropped this time.
    const twice = append(once, event('export', 'new-2'), T0)
    const newest = twice.queue.at(-1)
    expect(newest?.properties.analytics_dropped).toBe(1)
    expect(twice.dropped).toBe(1)
    expect(twice.queue.map((item) => item.properties.$insert_id)).not.toContain('e1')
  })

  it('leaves the queue as is when protected events alone exceed the cap', async () => {
    const { trim, MAX_QUEUE_LENGTH } = await loadQueue()
    const protectedOnly = Array.from({ length: MAX_QUEUE_LENGTH + 5 }, (_, i) => event('purchased', `p${i}`))

    const result = trim(protectedOnly, T0)

    expect(result.queue).toHaveLength(MAX_QUEUE_LENGTH + 5)
    expect(result.overflow).toBe(0)
  })

  it('analytics_dropped goes out on the next event through the enqueue path too', async () => {
    api.sendBatch.mockResolvedValue(ok())
    const queue = await loadQueue()
    await fakeBrowser.storage.local.set({ [queue.DROPPED_KEY]: 3 })

    await queue.enqueue(event('export', 'e1'))
    await queue.flush()

    expect(api.sendBatch.mock.calls[0]?.[0][0].properties.analytics_dropped).toBe(3)
    await expect(fakeBrowser.storage.local.get(queue.DROPPED_KEY)).resolves.toEqual({ [queue.DROPPED_KEY]: 0 })
  })

  it('drops events that were in the queue for more than 7 days on flush, going by queuedAt, not properties.time', async () => {
    api.sendBatch.mockResolvedValueOnce(ok())
    const queue = await loadQueue()

    const stale = event('export', 'stale', T0 - queue.QUEUE_TTL_MS - 1)
    // The time of purchased is the order time, so it can be in the past. With a recent queuedAt it survives.
    const oldOrder = {
      ...event('purchased', 'old-order', T0),
      properties: { $insert_id: 'old-order', time: T0 - 30 * 24 * 60 * 60 * 1000, distinct_id: 'install-1' },
    }
    await fakeBrowser.storage.local.set({ [queue.QUEUE_KEY]: [stale, oldOrder, event('export', 'fresh', T0)] })

    await queue.flush()

    expect(sentIds(0)).toEqual(['old-order', 'fresh'])
    await expect(storedQueue(queue)).resolves.toEqual([])
  })
})

describe('view events: dropped first, held before sending (2026-09-17)', () => {
  it('at the cap, drops page_view first, then ui_view, then the rest from the oldest; the order of what remains is unchanged', async () => {
    const { trim, MAX_QUEUE_LENGTH } = await loadQueue()

    const queue = [
      event('export', 'x0'),
      event('ui_view', 'u0'),
      event('page_view', 'p0'),
      ...Array.from({ length: MAX_QUEUE_LENGTH - 5 }, (_, i) => event('export', `e${i}`)),
      event('page_view', 'p1'),
      event('ui_view', 'u1'),
    ]

    // 2 over → the two page_views. The export is not touched even though it is older.
    const two = trim([...queue, event('export', 'new-1'), event('export', 'new-2')], T0)
    expect(two.overflow).toBe(2)
    expect(two.queue.map((item) => item.event)).not.toContain('page_view')
    expect(two.queue.slice(0, 2).map((item) => item.properties.$insert_id)).toEqual(['x0', 'u0'])
    expect(two.queue.at(-1)?.properties.$insert_id).toBe('new-2')

    // 4 over → two page_views and two ui_views. With 5, the next one is the oldest export.
    const five = trim([...queue, ...Array.from({ length: 5 }, (_, i) => event('export', `new-${i}`))], T0)
    expect(five.overflow).toBe(5)
    expect(five.queue.map((item) => item.event)).not.toContain('page_view')
    expect(five.queue.map((item) => item.event)).not.toContain('ui_view')
    expect(five.queue[0]?.properties.$insert_id).toBe('e0')
  })

  it('installed and purchased remain even after all view events are gone', async () => {
    const { trim, MAX_QUEUE_LENGTH } = await loadQueue()

    const queue = [
      event('installed', 'installed'),
      event('page_view', 'p0'),
      ...Array.from({ length: MAX_QUEUE_LENGTH }, (_, i) => event('purchased', `o${i}`)),
    ]

    const result = trim(queue, T0)

    expect(result.overflow).toBe(1)
    expect(result.queue.map((item) => item.event)).not.toContain('page_view')
    expect(result.queue[0]?.properties.$insert_id).toBe('installed')
  })

  it('when only view events are left, flushIfPending does not send right away but sends one batch after VIEW_FLUSH_DELAY_MS', async () => {
    api.sendBatch.mockResolvedValue(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('page_view', 'p1'))
    await queue.flushIfPending()
    await queue.enqueue(event('ui_view', 'u1'))
    await queue.flushIfPending()

    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS - 1)
    expect(api.sendBatch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(sentIds(0)).toEqual(['p1', 'u1'])
    await expect(storedQueue(queue)).resolves.toEqual([])
  })

  it('with even one event that is not a view event, sends right away, and the waiting view events go out with it', async () => {
    api.sendBatch.mockResolvedValue(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('page_view', 'p1'))
    await queue.flushIfPending()
    await queue.enqueue(event('export', 'e1'))
    await queue.flushIfPending()

    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(sentIds(0)).toEqual(['p1', 'e1'])

    // The flush that was scheduled sees an empty queue and sends nothing.
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
  })

  it('overlapping scheduleFlush calls make a single timer, which can be scheduled again after everything was sent', async () => {
    api.sendBatch.mockResolvedValue(ok())
    const queue = await loadQueue()

    await queue.enqueue(event('page_view', 'p1'))
    queue.scheduleFlush()
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS / 2)
    await queue.enqueue(event('page_view', 'p2'))
    queue.scheduleFlush()

    // The first timer counts: the second call does not push the deadline back.
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS / 2)
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(sentIds(0)).toEqual(['p1', 'p2'])

    await queue.enqueue(event('page_view', 'p3'))
    queue.scheduleFlush()
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)
    expect(api.sendBatch).toHaveBeenCalledTimes(2)
    expect(sentIds(1)).toEqual(['p3'])
  })
})

describe('serialization and single run', () => {
  it('a read-modify-write task sees what the previous one wrote: no event is lost when they come in at the same time', async () => {
    const queue = await loadQueue()

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    // The second task comes in while the first one is suspended after reading storage. Without the chain both would
    // read an empty queue, and the later set would overwrite the earlier one, losing an event.
    const first = queue.withQueue(async (state) => {
      await gate
      return { state: { ...state, queue: [...state.queue, event('export', 'a')] }, result: state.queue.length }
    })
    const second = queue.withQueue(async (state) => ({
      state: { ...state, queue: [...state.queue, event('export', 'b')] },
      result: state.queue.length,
    }))

    release()

    await expect(first).resolves.toBe(0)
    await expect(second).resolves.toBe(1)
    await expect(storedIds(queue)).resolves.toEqual(['a', 'b'])
  })

  it('a task runs even if the one before it threw', async () => {
    const queue = await loadQueue()

    const failing = queue.serialized(async () => {
      throw new Error('boom')
    })
    const next = queue.serialized(async () => 'ran')

    await expect(failing).rejects.toThrow('boom')
    await expect(next).resolves.toBe('ran')
  })

  it('removing what was sent does not write a snapshot back: events that came in during the send survive', async () => {
    const queue = await loadQueue()

    let respond!: (response: Response) => void
    api.sendBatch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve
        }),
    )
    api.sendBatch.mockResolvedValueOnce(ok())

    await queue.enqueue(event('export', 'e1'))
    const flushing = queue.flush()
    await vi.waitFor(() => expect(api.sendBatch).toHaveBeenCalledTimes(1))

    await queue.enqueue(event('export', 'e2'))
    respond(ok())
    await flushing

    // e1 was removed, and e2 went out in the rerun after that.
    expect(sentIds(0)).toEqual(['e1'])
    expect(sentIds(1)).toEqual(['e2'])
    await expect(storedQueue(queue)).resolves.toEqual([])
  })

  it('only one flush runs at a time: a call during a run returns the same promise', async () => {
    const queue = await loadQueue()

    let respond!: (response: Response) => void
    api.sendBatch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve
        }),
    )

    await queue.enqueue(event('export', 'e1'))
    const first = queue.flush()
    const second = queue.flush()

    expect(second).toBe(first)
    await vi.waitFor(() => expect(api.sendBatch).toHaveBeenCalledTimes(1))
    respond(ok())
    await first

    expect(api.sendBatch).toHaveBeenCalledTimes(1)
  })
})
