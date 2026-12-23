import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPassVariant } from '../entrypoints/background/analytics/pricing'
import { gateLicense, isBoundPass, toStoredLicense } from '../entrypoints/background/licenseStore'
import {
  appendToLedger,
  formatPassTime,
  isPassOver,
  ledgerPasses,
  PASS_MS,
  parseHttpDate,
  parseLsTime,
  passEndsAt,
  passesUsed,
  passLengthMs,
  passNow,
  passNumber,
  passTotal,
  toIsoUtc,
  toPassLedger,
} from '../utils/pass'

// This is a regression test. It asserts the clock of the 5-pass pack (utils/pass.ts, 2026-10-07) as the correct
// behavior.
// The verdict is not stored but made with these pure functions on every read, so everything is decided here: the
// 72-hour boundary, a key expiry that comes earlier, LS times without a time zone, and unreadable times (NaN). If
// something cannot be read, it counts as "ended" (Advanced is not given).

const START = '2026-10-07T12:00:00.000000Z'
const START_MS = Date.UTC(2026, 9, 7, 12, 0, 0)
const HOUR = 60 * 60 * 1000

describe('isPassVariant: the 5-pass pack is a single variant', () => {
  it('only 2178354 is the 5-pass pack: not the 3-day pass, lifetime, old 1-month, 1-year or unknown variants', () => {
    expect(isPassVariant(2178354)).toBe(true)

    for (const other of [2178320, 621271, 668070, 668069, 999, null, undefined, '2178354']) {
      expect(isPassVariant(other)).toBe(false)
    }
  })
})

describe('parseLsTime: LS times', () => {
  it('reads the usual shape of LS (six digits of microseconds, Z)', () => {
    expect(parseLsTime(START)).toBe(START_MS)
    expect(parseLsTime('2026-10-07T12:00:00Z')).toBe(START_MS)
    expect(parseLsTime('2026-10-07T12:00:00.250Z')).toBe(START_MS + 250)
  })

  it('is UTC without a time zone: read as the local time of the user, a pass would end 9 hours early in KST', () => {
    // The shape of the example in the LS tutorial (`2021-04-06 14:08:46`).
    expect(parseLsTime('2026-10-07 12:00:00')).toBe(START_MS)
    expect(parseLsTime('2026-10-07T12:00:00')).toBe(START_MS)
  })

  it('shifts by the offset when there is one', () => {
    expect(parseLsTime('2026-10-07T21:00:00+09:00')).toBe(START_MS)
    expect(parseLsTime('2026-10-07T07:00:00-0500')).toBe(START_MS)
  })

  it('is NaN for a different shape or a day that does not exist', () => {
    for (const bad of [
      '',
      'yesterday',
      '2026-13-01T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-10-07',
      1_700_000_000_000,
      null,
    ]) {
      expect(parseLsTime(bad)).toBeNaN()
    }
  })

  it('toIsoUtc converts to the stored shape (…Z), and gives null when unreadable', () => {
    expect(toIsoUtc('2026-10-07 12:00:00')).toBe('2026-10-07T12:00:00.000Z')
    expect(toIsoUtc('nope')).toBeNull()
  })

  it('parseHttpDate reads the Date header, and gives null when it is missing or unreadable', () => {
    expect(parseHttpDate('Wed, 07 Oct 2026 12:00:00 GMT')).toBe(START_MS)
    expect(parseHttpDate(null)).toBeNull()
    expect(parseHttpDate('')).toBeNull()
    expect(parseHttpDate('not a date')).toBeNull()
  })
})

describe('passEndsAt and isPassOver: the 72-hour boundary', () => {
  it('end = start + 72 hours: still running at 71 hours 59 minutes, ended from exactly 72 hours', () => {
    const endsAt = passEndsAt(START, null)

    expect(endsAt).toBe(START_MS + PASS_MS)
    expect(PASS_MS).toBe(72 * HOUR)
    expect(isPassOver(endsAt, START_MS + 72 * HOUR - 60_000)).toBe(false)
    expect(isPassOver(endsAt, START_MS + 72 * HOUR - 1)).toBe(false)
    expect(isPassOver(endsAt, START_MS + 72 * HOUR)).toBe(true)
    expect(isPassOver(endsAt, START_MS + 100 * HOUR)).toBe(true)
  })

  it('ends at the expiry of the key when that is earlier than the 72 hours: a pass started at the end of the use-by period', () => {
    const expiresAt = '2026-10-08T12:00:00.000000Z'

    expect(passEndsAt(START, expiresAt)).toBe(START_MS + 24 * HOUR)
    expect(isPassOver(passEndsAt(START, expiresAt), START_MS + 25 * HOUR)).toBe(true)
  })

  it('is 72 hours when the expiry of the key is later, missing or unreadable', () => {
    expect(passEndsAt(START, '2027-10-07T12:00:00Z')).toBe(START_MS + PASS_MS)
    expect(passEndsAt(START, null)).toBe(START_MS + PASS_MS)
    expect(passEndsAt(START, 'garbage')).toBe(START_MS + PASS_MS)
  })

  it('counts a start without a time zone as UTC too', () => {
    expect(passEndsAt('2026-10-07 12:00:00', null)).toBe(START_MS + PASS_MS)
  })

  it('is NaN when the start is unreadable, and NaN always counts as ended: it does not become an endless pass', () => {
    for (const bad of [null, undefined, '', 'nope']) {
      const endsAt = passEndsAt(bad, null)

      expect(endsAt).toBeNaN()
      expect(isPassOver(endsAt, 0)).toBe(true)
      expect(isPassOver(endsAt, START_MS)).toBe(true)
    }

    expect(isPassOver(START_MS + PASS_MS, Number.NaN)).toBe(true)
  })
})

describe('passNow: the now of the verdict', () => {
  it('is the LS time that was just received, wherever the device clock is', () => {
    expect(passNow({ serverNow: START_MS, lastServerNow: START_MS + HOUR, deviceNow: START_MS - 10 * HOUR })).toBe(
      START_MS,
    )
  })

  it('is max(device clock, last LS time) without one: turning the clock back does not move it back', () => {
    expect(passNow({ serverNow: null, lastServerNow: START_MS + HOUR, deviceNow: START_MS })).toBe(START_MS + HOUR)
    expect(passNow({ serverNow: null, lastServerNow: START_MS, deviceNow: START_MS + HOUR })).toBe(START_MS + HOUR)
    expect(passNow({ deviceNow: START_MS, lastServerNow: 'garbage' })).toBe(START_MS)
    expect(passNow({ deviceNow: START_MS, serverNow: Number.NaN })).toBe(START_MS)
  })
})

describe('ledger: started passes, append-only', () => {
  it('adds per key, and does not add the same instance twice (returns the same object)', () => {
    const one = appendToLedger([], 7, { instanceId: 'i1', startedAt: START })
    const two = appendToLedger(one, 7, { instanceId: 'i2', startedAt: null })

    expect(ledgerPasses(two, 7).map((entry) => entry.instanceId)).toEqual(['i1', 'i2'])
    expect(appendToLedger(two, 7, { instanceId: 'i1', startedAt: START })).toBe(two)
    expect(ledgerPasses(two, 8)).toEqual([])
    expect(ledgerPasses(two, null)).toEqual([])
  })

  it('corrects only the start of the entry when the start of the same instance differs from LS: no entry is added and the recorded number stays', () => {
    const one = appendToLedger([], 7, { instanceId: 'i1', startedAt: '2027-01-01T00:00:00.000Z', number: 2 })
    const fixed = appendToLedger(one, 7, { instanceId: 'i1', startedAt: START })

    expect(ledgerPasses(fixed, 7)).toEqual([{ instanceId: 'i1', startedAt: START, number: 2 }])
    // An entry with an unknown (null) start does not correct it.
    expect(appendToLedger(fixed, 7, { instanceId: 'i1', startedAt: null })).toBe(fixed)
  })

  it('reads the recorded number, and drops it unless it is a positive integer', () => {
    expect(
      toPassLedger([
        {
          keyId: 1,
          passes: [
            { instanceId: 'a', startedAt: START, number: 3 },
            { instanceId: 'b', startedAt: START, number: 0 },
            { instanceId: 'c', startedAt: START, number: '4' },
          ],
        },
      ]),
    ).toEqual([
      {
        keyId: 1,
        passes: [
          { instanceId: 'a', startedAt: START, number: 3 },
          { instanceId: 'b', startedAt: START },
          { instanceId: 'c', startedAt: START },
        ],
      },
    ])
  })

  it('stays small: three keys, up to ten passes per key (a storage.sync item holds 8KB)', () => {
    let ledger = toPassLedger([])

    for (let key = 1; key <= 5; key += 1) {
      for (let pass = 1; pass <= 12; pass += 1) {
        ledger = appendToLedger(ledger, key, {
          instanceId: `k${key}-p${pass}-${crypto.randomUUID()}`,
          startedAt: START,
          number: pass,
        })
      }
    }

    expect(ledger.map((item) => item.keyId)).toEqual([3, 4, 5])
    expect(ledgerPasses(ledger, 5)).toHaveLength(10)
    expect(ledgerPasses(ledger, 5)[0]?.instanceId).toMatch(/^k5-p3-/)
    expect(new TextEncoder().encode(JSON.stringify(ledger)).length).toBeLessThan(8 * 1024)
  })

  it('drops only the broken item when the stored shape is broken', () => {
    expect(
      toPassLedger([
        { keyId: 1, passes: [{ instanceId: 'a', startedAt: START }, { instanceId: 3 }, 'x'] },
        { keyId: 'two', passes: [] },
        null,
      ]),
    ).toEqual([{ keyId: 1, passes: [{ instanceId: 'a', startedAt: START }] }])
    expect(toPassLedger('nope')).toEqual([])
  })

  it('number used = max(usage of LS, length of the ledger): the ledger remembers even if the usage is given back through the public /deactivate', () => {
    expect(passesUsed(2, 3)).toBe(3)
    expect(passesUsed(4, 3)).toBe(4)
    expect(passesUsed(undefined, 1)).toBe(1)
  })

  it('the total number of passes is the limit of LS, 5 is not hardcoded; the number used when it is not a number', () => {
    expect(passTotal(5, 2)).toBe(5)
    expect(passTotal(6, 2)).toBe(6)
    expect(passTotal(null, 2)).toBe(2)
  })

  it('pass number: the recorded number first, otherwise counted from the end of the ledger, and the number used when it is not in the ledger', () => {
    const entries = [
      { instanceId: 'i1', startedAt: null },
      { instanceId: 'i2', startedAt: null },
    ]

    // When the ledger and the LS usage are equal, it is the position in the ledger.
    expect(passNumber(entries, 'i1', 2)).toBe(1)
    expect(passNumber(entries, 'i2', 2)).toBe(2)
    // LS counted more: earlier passes were used in another browser profile. It is counted from the end.
    expect(passNumber(entries, 'i1', 3)).toBe(2)
    expect(passNumber(entries, 'i2', 3)).toBe(3)
    expect(passNumber([{ instanceId: 'i2', startedAt: null }], 'i2', 2)).toBe(2)
    // If a number was recorded on activation, it is that.
    expect(passNumber([{ instanceId: 'i2', startedAt: null, number: 4 }], 'i2', 2)).toBe(4)
    expect(passNumber(entries, 'i9', 3)).toBe(3)
    expect(passNumber([], 'i9', 0)).toBe(1)
  })
})

describe('gateLicense: the gate of the background', () => {
  const base = { licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77 }

  it('is only the key, the instance and the key ID when it is not a pass key, without looking at the time', () => {
    for (const variantId of [undefined, 621271, 668070, 2178320]) {
      const stored = toStoredLicense({ ...base, variantId, passStartedAt: 'garbage' })

      expect(stored && gateLicense(stored, Number.NaN)).toEqual(base)
    }
  })

  it('adds endsAt and remainingMs to a pass key within the 72 hours, and is null after that', () => {
    const stored = toStoredLicense({ ...base, variantId: 2178354, passStartedAt: START, passInstanceId: 'I1' })

    expect(stored && gateLicense(stored, START_MS + HOUR)).toEqual({
      ...base,
      endsAt: START_MS + PASS_MS,
      remainingMs: PASS_MS - HOUR,
    })
    expect(stored && gateLicense(stored, START_MS + PASS_MS)).toBeNull()
  })

  it('is null for a pass of this instance without a start: it is not left open', () => {
    const stored = toStoredLicense({ ...base, variantId: 2178354, passInstanceId: 'I1' })

    expect(stored && gateLicense(stored, START_MS)).toBeNull()
  })

  it('is as before when the start belongs to another instance: a stored license where an old version overwrote only the key and instance', () => {
    for (const passInstanceId of [undefined, 'I0']) {
      const stored = toStoredLicense({ ...base, variantId: 2178354, passStartedAt: START, passInstanceId })

      expect(stored && isBoundPass(stored)).toBe(false)
      // The key ID next to it may be the one of the previous key, so it is not given out.
      expect(stored && gateLicense(stored, START_MS + 1000 * HOUR)).toEqual({ ...base, licenseKeyId: null })
    }
  })

  it('ends at the expiry of the key when that is earlier than the 72 hours', () => {
    const stored = toStoredLicense({
      ...base,
      variantId: 2178354,
      passStartedAt: START,
      passInstanceId: 'I1',
      keyExpiresAt: '2026-10-08T12:00:00Z',
    })

    expect(stored && gateLicense(stored, START_MS + HOUR)).toMatchObject({ endsAt: START_MS + 24 * HOUR })
    expect(stored && gateLicense(stored, START_MS + 30 * HOUR)).toBeNull()
  })
})

describe('formatPassTime', () => {
  it('turns epoch ms and ISO into a date and time in the given language, and into an empty string when unreadable', () => {
    expect(formatPassTime(START_MS, 'en-US')).toBe(
      new Date(START_MS).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }),
    )
    expect(formatPassTime(START, 'en-US')).toBe(formatPassTime(START_MS, 'en-US'))
    expect(formatPassTime(null, 'en-US')).toBe('')
    expect(formatPassTime('nope', 'en-US')).toBe('')
  })
})

describe('passLengthMs and PASS_MS: shorter only in dev builds (2026-10-08)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('is that many minutes when greater than 0, and 72 hours otherwise', () => {
    expect(passLengthMs('3')).toBe(3 * 60_000)
    expect(passLengthMs(0.5)).toBe(30_000)

    for (const minutes of [undefined, null, '', ' ', '0', '-5', 'abc', 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(passLengthMs(minutes)).toBe(72 * HOUR)
    }
  })

  it('a dev build follows WXT_DEV_PASS_MINUTES', async () => {
    vi.stubEnv('DEV', true)
    vi.stubEnv('WXT_DEV_PASS_MINUTES', '3')
    vi.resetModules()

    const { PASS_MS: devPassMs } = await import('../utils/pass')

    expect(devPassMs).toBe(3 * 60_000)
  })

  it('a prod build (DEV false) is 72 hours even with the variable', async () => {
    // INFO: This reproduces only the gate in the source. That the branch disappears from the prod bundle is Vite's
    // static replacement (the same as the stub of devLicense).
    vi.stubEnv('DEV', false)
    vi.stubEnv('WXT_DEV_PASS_MINUTES', '3')
    vi.resetModules()

    const { PASS_MS: prodPassMs } = await import('../utils/pass')

    expect(prodPassMs).toBe(72 * HOUR)
  })
})
