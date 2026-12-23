import { describe, expect, it, vi } from 'vitest'

import { GoogleApiError } from '../utils/googleApi'
import type { PlannedWrite } from '../entrypoints/app.content/firestore/import/plan'
import { MAX_ATTEMPTS, runImport } from '../entrypoints/app.content/firestore/import/run'
import type { BatchStatus } from '../entrypoints/app.content/firestore/import/run'

// **This is a regression test.** The sending of the import (entrypoints/app.content/firestore/import/run.ts,
// 2026-10-12; only the path changed when it moved into the console dialog on 2026-10-12). There is no real Firestore:
// `send` is replaced with a fake that imitates the response of `batchWrite` (a `status` per write, an empty object for
// success, measured). It pins the size of the batches, 500 writes per second, the codes that are sent again and the
// codes that stop it, and the writes left after a stop. The clock and the sleep are fake, so the test does not wait.

function planned(count: number, from = 1): PlannedWrite[] {
  return Array.from({ length: count }, (_, index) => ({
    row: from + index,
    id: `d${from + index}`,
    write: { update: { name: `projects/p/databases/(default)/documents/c/d${from + index}`, fields: {} } },
  }))
}

/** A fake clock: a sleep moves the clock by that much. It records the time slept. */
function clock() {
  let time = 0
  const slept: number[] = []

  return {
    now: () => time,
    sleep: async (ms: number) => {
      slept.push(ms)
      time += ms
    },
    slept,
  }
}

function ok(writes: object[]): { status: BatchStatus[] } {
  return { status: writes.map(() => ({})) }
}

describe('batches and speed', () => {
  it('500 writes at a time, up to 500 writes per second', async () => {
    const time = clock()
    const sizes: number[] = []
    const send = vi.fn(async (writes: object[]) => {
      sizes.push(writes.length)
      return ok(writes)
    })

    const result = await runImport(planned(1200), { send, ...time })

    expect(sizes).toEqual([500, 500, 200])
    // INFO: It waits 1 second after the first batch and 1 second after the second (sending itself takes 0).
    expect(time.slept).toEqual([1000, 1000])
    expect(result).toEqual({ state: 'done', written: 1200, failures: [], remaining: [], error: null })
  })

  it('cuts the batch before it exceeds 9MB', async () => {
    const big = 'x'.repeat(3 * 1024 * 1024)
    const writes = planned(4).map((item) => ({ ...item, write: { ...item.write, pad: big } }))
    const sizes: number[] = []

    await runImport(writes, {
      send: async (batch) => {
        sizes.push(batch.length)
        return ok(batch)
      },
      ...clock(),
    })

    expect(sizes).toEqual([2, 2])
  })

  it('progress: 0 at the start, then per batch', async () => {
    const progress: object[] = []

    await runImport(planned(600), {
      send: async (batch) => ({ status: batch.map((_, index) => (index === 0 ? { code: 6, message: 'exists' } : {})) }),
      onProgress: (value) => progress.push(value),
      ...clock(),
    })

    expect(progress).toEqual([
      { total: 600, written: 0, failed: 0 },
      { total: 600, written: 499, failed: 1 },
      { total: 600, written: 598, failed: 2 },
    ])
  })
})

describe('status of each write', () => {
  it('leaves ALREADY_EXISTS and INVALID_ARGUMENT as failures: row, ID, code name and the text of Google', async () => {
    const result = await runImport(planned(3), {
      send: async () => ({
        status: [{}, { code: 6, message: 'Document already exists: projects/p/…/d2' }, { code: 3 }],
      }),
      ...clock(),
    })

    expect(result.written).toBe(1)
    expect(result.failures).toEqual([
      { row: 2, id: 'd2', code: 'ALREADY_EXISTS', message: 'Document already exists: projects/p/…/d2' },
      { row: 3, id: 'd3', code: 'INVALID_ARGUMENT', message: '' },
    ])
  })

  it('on ABORTED and UNAVAILABLE, backs off and sends only that write again: it fails on the fifth time', async () => {
    const time = clock()
    const seen: string[][] = []
    const result = await runImport(planned(2), {
      send: async (batch) => {
        seen.push(batch.map((write: any) => write.update.name.split('/').pop()))
        return { status: batch.map((write: any) => (write.update.name.endsWith('d2') ? { code: 10 } : {})) }
      },
      ...time,
    })

    expect(seen).toEqual([['d1', 'd2'], ['d2'], ['d2'], ['d2'], ['d2']])
    expect(seen).toHaveLength(MAX_ATTEMPTS)
    expect(time.slept).toEqual([1000, 2000, 4000, 8000])
    expect(result.written).toBe(1)
    expect(result.failures).toEqual([{ row: 2, id: 'd2', code: 'ABORTED', message: '' }])
  })

  it('does not count writes as done when the response has too few statuses', async () => {
    const result = await runImport(planned(2), { send: async () => ({ status: [{}] }), ...clock() })

    expect(result.written).toBe(1)
    expect(result.failures).toEqual([{ row: 2, id: 'd2', code: 'UNKNOWN', message: '' }])
  })
})

describe('request errors', () => {
  it('sends the batch again on RESOURCE_EXHAUSTED', async () => {
    const time = clock()
    const send = vi
      .fn()
      .mockRejectedValueOnce(new GoogleApiError('RESOURCE_EXHAUSTED', 'quota'))
      .mockImplementation(async (batch: object[]) => ok(batch))

    const result = await runImport(planned(3), { send, ...time })

    expect(send).toHaveBeenCalledTimes(2)
    expect(time.slept).toEqual([1000])
    expect(result.state).toBe('done')
    expect(result.written).toBe(3)
  })

  it('stops when consent is needed and returns the remaining writes: the earlier batch went in', async () => {
    const send = vi
      .fn()
      .mockImplementationOnce(async (batch: object[]) => ok(batch))
      .mockRejectedValueOnce(new GoogleApiError('google_api_consent_required'))

    const writes = planned(700)
    const result = await runImport(writes, { send, ...clock() })

    expect(result.state).toBe('stopped')
    expect(result.error).toEqual({ code: 'google_api_consent_required', detail: '' })
    expect(result.written).toBe(500)
    expect(result.remaining).toEqual(writes.slice(500))
  })

  it('does not send again on PERMISSION_DENIED', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(new GoogleApiError('PERMISSION_DENIED', 'Missing or insufficient permissions.'))
    const result = await runImport(planned(2), { send, ...clock() })

    expect(send).toHaveBeenCalledTimes(1)
    expect(result.error).toEqual({ code: 'PERMISSION_DENIED', detail: 'Missing or insufficient permissions.' })
    expect(result.remaining).toHaveLength(2)
  })

  it('stops after UNAVAILABLE five times', async () => {
    const send = vi.fn().mockRejectedValue(new GoogleApiError('UNAVAILABLE'))
    const result = await runImport(planned(1), { send, ...clock() })

    expect(send).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    expect(result.state).toBe('stopped')
    expect(result.remaining).toHaveLength(1)
  })

  it('an extension message error stops it too', async () => {
    const result = await runImport(planned(1), {
      send: async () => {
        throw new Error('Could not establish connection')
      },
      ...clock(),
    })

    expect(result.error).toEqual({ code: 'EXTENSION_ERROR', detail: 'Could not establish connection' })
  })
})

describe('stopping and resuming', () => {
  it('stops only between batches: a batch that was sent runs to its end', async () => {
    const controller = new AbortController()
    const send = vi.fn(async (batch: object[]) => {
      controller.abort()
      return ok(batch)
    })

    const writes = planned(1100)
    const result = await runImport(writes, { send, signal: controller.signal, ...clock() })

    expect(send).toHaveBeenCalledTimes(1)
    expect(result.state).toBe('cancelled')
    expect(result.written).toBe(500)
    expect(result.remaining).toEqual(writes.slice(500))
  })

  it('continues when the remaining writes are passed in again', async () => {
    const first = await runImport(planned(3), {
      send: vi.fn().mockRejectedValue(new GoogleApiError('google_api_consent_required')),
      ...clock(),
    })
    const second = await runImport(first.remaining, { send: async (batch) => ok(batch), ...clock() })

    expect(second).toMatchObject({ state: 'done', written: 3, remaining: [] })
  })
})
