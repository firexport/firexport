import { describe, expect, it, vi } from 'vitest'

import type { AuthPlannedUser } from '../entrypoints/app.content/auth/import/plan'
import {
  MAX_AUTH_BATCH_BYTES,
  authFailureKind,
  authReportLines,
  backoffMs,
  runAuthImport,
} from '../entrypoints/app.content/auth/import/run'
import { reportCsv } from '../entrypoints/app.content/import/report'
import { GOOGLE_API_ERRORS, GoogleApiError } from '../utils/googleApi'
import type { AuthUserInfo } from '../utils/googleApi'

// **This is a regression test.** Sending in the Authentication import (entrypoints/app.content/auth/import/run.ts,
// 2026-10-12): a specification of new behavior. What it pins: batches (1000 users, 2MB), one after another, failures
// per user (index → original row, not sent again), request errors to retry (1, 2, 4, 8 seconds, stopping at the fifth),
// other errors stop and keep what is left, **an 'already exists' in a batch that failed ambiguously is maybe_imported**
// (also when carried over by 'continue'), a token without enough scope needs consent, stopping only between batches,
// progress, and the lines of the report.

function planned(count: number, from = 0): AuthPlannedUser[] {
  return Array.from({ length: count }, (_, index) => {
    const uid = `u${from + index}`

    return { row: from + index + 1, uid, user: { localId: uid } }
  })
}

const noSleep = () => Promise.resolve()

describe('runAuthImport', () => {
  it('sends 1000 at a time, one batch after another; done when everything is written', async () => {
    const sent: AuthUserInfo[][] = []
    const progress: unknown[] = []
    const result = await runAuthImport(planned(2500), {
      send: async (users) => {
        sent.push(users)
        return {}
      },
      onProgress: (value) => progress.push(value),
      sleep: noSleep,
    })

    expect(sent.map((batch) => batch.length)).toEqual([1000, 1000, 500])
    expect(sent[2]?.[0]).toEqual({ localId: 'u2000' })
    expect(result).toEqual({ state: 'done', written: 2500, failures: [], remaining: [], error: null })
    expect(progress).toEqual([
      { written: 0, failed: 0 },
      { written: 1000, failed: 0 },
      { written: 2000, failed: 0 },
      { written: 2500, failed: 0 },
    ])
  })

  it('cuts the batch before it exceeds 2MB of JSON', async () => {
    const sizes: number[] = []
    const big = (index: number): AuthPlannedUser => ({
      row: index + 1,
      uid: `u${index}`,
      user: { localId: `u${index}`, displayName: 'x'.repeat(100_000) },
    })

    await runAuthImport(
      Array.from({ length: 50 }, (_, index) => big(index)),
      {
        send: async (users) => {
          sizes.push(users.length)
          expect(new TextEncoder().encode(JSON.stringify({ users })).length).toBeLessThanOrEqual(MAX_AUTH_BATCH_BYTES)
          return {}
        },
        sleep: noSleep,
      },
    )

    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(50)
    expect(sizes.length).toBeGreaterThan(1)
  })

  it('finds the original row of a failure per user (error[]) from its position in the batch; the rest are written and not sent again', async () => {
    const send = vi.fn(async () => ({
      error: [
        { index: 1, message: 'localId belongs to an existing account - can not overwrite.' },
        { index: 1, message: 'twice' },
        { index: 9, message: 'out of range' },
      ],
    }))
    const result = await runAuthImport(planned(3), { send, sleep: noSleep })

    expect(send).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      state: 'done',
      written: 2,
      failures: [
        {
          row: 2,
          uid: 'u1',
          message: 'localId belongs to an existing account - can not overwrite.',
          maybeImported: false,
        },
      ],
      remaining: [],
      error: null,
    })
  })

  it('retries a retryable request error after backing off 1, 2, 4 and 8 seconds; stops at the fifth and keeps everything from that batch on', async () => {
    const waits: number[] = []
    const send = vi.fn(async () => {
      throw new GoogleApiError('UNAVAILABLE', 'try later')
    })
    const result = await runAuthImport(planned(2), {
      send,
      sleep: async (ms) => {
        waits.push(ms)
      },
    })

    expect(send).toHaveBeenCalledTimes(5)
    expect(waits).toEqual([1000, 2000, 4000, 8000])
    expect(backoffMs(5)).toBe(16_000)
    expect(result.state).toBe('stopped')
    expect(result.error).toEqual({ code: 'UNAVAILABLE', detail: 'try later' })
    // It failed ambiguously: the remaining users carry the 'resent' mark along.
    expect(result.remaining.map((item) => [item.uid, item.resent])).toEqual([
      ['u0', true],
      ['u1', true],
    ])
  })

  it.each([
    'RESOURCE_EXHAUSTED',
    'DEADLINE_EXCEEDED',
    'INTERNAL',
    'ABORTED',
    'NETWORK_ERROR',
    'HTTP_502',
    'HTTP_503',
    'HTTP_504',
  ])('%s is sent again', async (code) => {
    let calls = 0
    const result = await runAuthImport(planned(1), {
      send: async () => {
        calls += 1

        if (calls === 1) {
          throw new GoogleApiError(code)
        }

        return {}
      },
      sleep: noSleep,
    })

    expect(calls).toBe(2)
    expect(result.state).toBe('done')
  })

  it('an "already exists" kind of failure in a resent batch is maybeImported, because an earlier attempt may have put it in. Other failures are not', async () => {
    let calls = 0
    const result = await runAuthImport(planned(3), {
      send: async () => {
        calls += 1

        if (calls === 1) {
          throw new GoogleApiError('NETWORK_ERROR')
        }

        return {
          error: [
            { index: 0, message: 'localId belongs to an existing account - can not overwrite.' },
            { index: 1, message: 'email exists in other account in database' },
            { index: 2, message: 'email is invalid' },
          ],
        }
      },
      sleep: noSleep,
    })

    expect(result.failures.map((failure) => [failure.uid, failure.maybeImported, authFailureKind(failure)])).toEqual([
      ['u0', true, 'maybe_imported'],
      ['u1', true, 'maybe_imported'],
      ['u2', false, 'rejected'],
    ])
  })

  it("ambiguous users carried over by 'continue' have the same mark", async () => {
    const remaining = planned(1).map((item) => ({ ...item, resent: true }))
    const result = await runAuthImport(remaining, {
      send: async () => ({ error: [{ index: 0, message: 'raw id exists in other account in database' }] }),
      sleep: noSleep,
    })

    expect(result.failures[0]?.maybeImported).toBe(true)
  })

  it('other request errors stop without a retry, keeping that batch and the ones after it (without the mark)', async () => {
    const send = vi.fn(async (users: AuthUserInfo[]) => {
      if (users[0]?.localId === 'u1000') {
        throw new GoogleApiError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED: nope')
      }

      return {}
    })
    const result = await runAuthImport(planned(2500), { send, sleep: noSleep })

    expect(send).toHaveBeenCalledTimes(2)
    expect(result.state).toBe('stopped')
    expect(result.written).toBe(1000)
    expect(result.error).toEqual({ code: 'PERMISSION_DENIED', detail: 'IAM_PERMISSION_DENIED: nope' })
    expect(result.remaining).toHaveLength(1500)
    expect(result.remaining[0]).toEqual({ row: 1001, uid: 'u1000', user: { localId: 'u1000' } })
  })

  it('a token without enough scope (403 ACCESS_TOKEN_SCOPE_INSUFFICIENT) stops as consent needed; the screen shows reconnect', async () => {
    const result = await runAuthImport(planned(1), {
      send: async () => {
        throw new GoogleApiError(
          'PERMISSION_DENIED',
          'ACCESS_TOKEN_SCOPE_INSUFFICIENT: Request had insufficient scopes.',
        )
      },
      sleep: noSleep,
    })

    expect(result.error).toEqual({
      code: GOOGLE_API_ERRORS.consentRequired,
      detail: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT: Request had insufficient scopes.',
    })
  })

  it('EXTENSION_ERROR if what was thrown is not a GoogleApiError', async () => {
    const result = await runAuthImport(planned(1), {
      send: async () => {
        throw new Error('boom')
      },
      sleep: noSleep,
    })

    expect(result.error).toEqual({ code: 'EXTENSION_ERROR', detail: 'boom' })
  })

  it('stops only between batches: waits for a sent batch to finish and keeps the ones after it. Stopping during a backoff keeps that batch too', async () => {
    const controller = new AbortController()
    const result = await runAuthImport(planned(2500), {
      send: async () => {
        controller.abort()
        return {}
      },
      signal: controller.signal,
      sleep: noSleep,
    })

    expect(result.state).toBe('cancelled')
    expect(result.written).toBe(1000)
    expect(result.remaining).toHaveLength(1500)

    const second = new AbortController()
    const backingOff = await runAuthImport(planned(2), {
      send: async () => {
        throw new GoogleApiError('UNAVAILABLE')
      },
      signal: second.signal,
      sleep: async () => {
        second.abort()
      },
    })

    expect(backingOff.state).toBe('cancelled')
    expect(backingOff.remaining.map((item) => item.resent)).toEqual([true, true])
  })
})

describe('authFailureKind · authReportLines', () => {
  it('tells failures apart by the shape of the text from the emulator and prod (2026-10-13, the same text); unknown text is rejected', () => {
    const kind = (message: string, maybeImported = false) =>
      authFailureKind({ row: 1, uid: 'u', message, maybeImported })

    expect(kind('localId belongs to an existing account - can not overwrite.')).toBe('uid_exists')
    expect(kind('email exists in other account in database')).toBe('email_exists')
    expect(kind('raw id exists in other account in database')).toBe('provider_exists')
    expect(kind('Second factor account requires email to be verified.')).toBe('rejected')
    expect(kind('anything', true)).toBe('maybe_imported')
  })

  it('report: rows not sent (reason, field, reserved claim) and rejected users (kind, text from Google); the column name is uid', () => {
    const text = reportCsv(
      authReportLines(
        [
          { row: 2, uid: 'u2', code: 'value_invalid', field: 'email', column: 'mail' },
          { row: 3, uid: null, code: 'uid_missing', field: 'uid', column: null },
          { row: 4, uid: 'u4', code: 'claims_reserved', field: 'customClaims', column: 'customClaims', claim: 'sub' },
        ],
        [{ row: 1, uid: 'u1', message: 'email exists in other account in database', maybeImported: false }],
      ),
      'uid',
    )

    expect(text).toBe(
      '﻿"row","uid","result","code","field","message"\n' +
        '"2","u2","skipped","value_invalid","email",""\n' +
        '"3","","skipped","uid_missing","uid",""\n' +
        '"4","u4","skipped","claims_reserved","customClaims","sub"\n' +
        '"1","u1","failed","email_exists","","email exists in other account in database"\n',
    )
  })
})
