import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { licenseHandler } from '../entrypoints/background/message/license.message'
import { LS_LAST_SERVER_TIME_KEY, PASS_LEDGER_KEY, PASS_MS } from '../utils/pass'

// This is a regression test. The background counts the 72 hours of the 5-pass pack (variant 2178354) (2026-10-07).
// What it asserts as the correct behavior:
//  - For a pass that has ended, getLicense and getValidatedLicense return null, **without deleting the key and instance
//    from storage and without calling /deactivate.**
//  - "Now" for the verdict is the Date of the LS response first, and without it max(device clock, last LS time).
//  - If the same key is entered again while its pass is running, LS is not called (every call to /activate uses a
//    pass).
//  - Deactivating a pass key is refused. When all are used up, it is a named error.
//  - Lifetime licenses and old 1-month keys do not differ from before, not even by a line.
//
// Only fetch is stubbed: the three LS paths, with an empty success for Mixpanel and ipify, which purchased calls. Of
// the clock only Date is fake (the async work of fake-browser runs on real timers).

const PASS_VARIANT = 2178354
const LIFETIME_VARIANT = 621271
const MONTH_VARIANT = 668070

const START = '2026-10-07T12:00:00.000000Z'
const START_MS = Date.UTC(2026, 9, 7, 12, 0, 0)
const HOUR = 60 * 60 * 1000
const KEY_EXPIRES = '2027-10-07T12:00:00.000000Z'

type Call = { path: string; body: URLSearchParams }

type LsBody = { [key: string]: unknown }

/** Answers in place of the three LS paths. With `date`, the response gets a Date header (epoch ms). */
function stubLs(answers: {
  validate?: LsBody | ((body: URLSearchParams) => LsBody)
  activate?: LsBody
  activateStatus?: number
  deactivateStatus?: number
  date?: number
}): Call[] {
  const calls: Call[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      const text = String(url)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }

      if (answers.date !== undefined) {
        headers.date = new Date(answers.date).toUTCString()
      }

      const match = /lemonsqueezy\.com\/v1\/licenses\/(\w+)/.exec(text)

      if (!match) {
        return new Response('{}', { status: 200 })
      }

      const body = new URLSearchParams(String(init?.body ?? ''))
      calls.push({ path: match[1] ?? '', body })

      if (match[1] === 'validate') {
        const answer = typeof answers.validate === 'function' ? answers.validate(body) : answers.validate
        return new Response(JSON.stringify(answer ?? { valid: true }), { status: 200, headers })
      }

      if (match[1] === 'activate') {
        return new Response(JSON.stringify(answers.activate ?? {}), { status: answers.activateStatus ?? 200, headers })
      }

      return new Response('{}', { status: answers.deactivateStatus ?? 200, headers })
    }),
  )

  return calls
}

function licenseKeyBody(overrides: LsBody = {}) {
  return {
    id: 77,
    status: 'active',
    key: 'PASS-KEY',
    activation_limit: 5,
    activation_usage: 1,
    created_at: '2026-10-01T00:00:00.000000Z',
    expires_at: KEY_EXPIRES,
    ...overrides,
  }
}

function meta(variantId: number) {
  return { store_id: 137212, order_id: 1, product_id: 1394867, variant_id: variantId, variant_name: 'Default' }
}

function activateBody({
  instanceId = 'I1',
  createdAt = START,
  variantId = PASS_VARIANT,
  licenseKey = {} as LsBody,
} = {}) {
  return {
    activated: true,
    error: null,
    license_key: licenseKeyBody(licenseKey),
    instance: { id: instanceId, name: 'x', created_at: createdAt },
    meta: meta(variantId),
  }
}

function validateBody({
  instanceId = 'I1',
  createdAt = START,
  variantId = PASS_VARIANT,
  licenseKey = {} as LsBody,
  valid = true,
} = {}) {
  return {
    valid,
    error: null,
    license_key: licenseKeyBody(licenseKey),
    instance: instanceId === '' ? null : { id: instanceId, name: 'x', created_at: createdAt },
    meta: meta(variantId),
  }
}

type HandlerName =
  | 'getLicense'
  | 'getValidatedLicense'
  | 'validateLicenseKey'
  | 'activateLicenseKey'
  | 'deactivateLicense'
  | 'removePassKey'
  | 'getActivationInfo'
  | 'getEndedPass'

function call(type: HandlerName, data: unknown = {}) {
  const handler = licenseHandler[type]

  if (!handler) {
    throw new Error(`no handler: ${type}`)
  }

  return handler(data, {} as any)
}

/** The stored shape of a pass key activated by 1.4.12. */
async function seedPass(overrides: LsBody = {}) {
  await fakeBrowser.storage.sync.set({
    licenseKey: 'PASS-KEY',
    instanceId: 'I1',
    variantId: PASS_VARIANT,
    passStartedAt: '2026-10-07T12:00:00.000Z',
    keyExpiresAt: '2027-10-07T12:00:00.000Z',
    licenseKeyId: 77,
    passInstanceId: 'I1',
    [PASS_LEDGER_KEY]: [{ keyId: 77, passes: [{ instanceId: 'I1', startedAt: '2026-10-07T12:00:00.000Z' }] }],
    ...overrides,
  })
}

async function sync() {
  return fakeBrowser.storage.sync.get(null)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START_MS + HOUR)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('activateLicenseKey: records the start of a single pass', () => {
  it('records the variant, start (created_at of the instance), key expiry, key ID and ledger, and returns the end time with them', async () => {
    stubLs({ activate: activateBody() })

    await expect(call('activateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: START_MS + PASS_MS,
      remainingMs: PASS_MS - HOUR,
    })

    await expect(sync()).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      variantId: PASS_VARIANT,
      passStartedAt: '2026-10-07T12:00:00.000Z',
      passInstanceId: 'I1',
      keyExpiresAt: '2027-10-07T12:00:00.000Z',
      licenseKeyId: 77,
      [PASS_LEDGER_KEY]: [
        { keyId: 77, passes: [{ instanceId: 'I1', startedAt: '2026-10-07T12:00:00.000Z', number: 1 }] },
      ],
    })
  })

  it('records a created_at without a time zone as UTC', async () => {
    stubLs({ activate: activateBody({ createdAt: '2026-10-07 12:00:00' }) })

    await call('activateLicenseKey', { licenseKey: 'PASS-KEY' })

    await expect(fakeBrowser.storage.sync.get('passStartedAt')).resolves.toEqual({
      passStartedAt: '2026-10-07T12:00:00.000Z',
    })
  })

  it('uses the Date of the same response as the start when created_at cannot be read', async () => {
    stubLs({ activate: activateBody({ createdAt: 'garbage' }), date: START_MS + 2 * HOUR })

    const license = await call('activateLicenseKey', { licenseKey: 'PASS-KEY' })

    expect(license.endsAt).toBe(START_MS + 2 * HOUR + PASS_MS)
  })

  it('leaves the start empty and returns 0 as the end when both are missing, so the console tab sees Basic right away', async () => {
    stubLs({ activate: activateBody({ createdAt: 'garbage' }) })

    const license = await call('activateLicenseKey', { licenseKey: 'PASS-KEY' })

    expect(license).toEqual({ licenseKey: 'PASS-KEY', instanceId: 'I1', licenseKeyId: 77, endsAt: 0, remainingMs: 0 })
    await expect(call('getLicense')).resolves.toBeNull()
  })

  it('returns the key, the instance and the key ID for a lifetime license, and clears the fields of the previous pass key in a single write (the ledger stays)', async () => {
    await seedPass()
    stubLs({
      activate: activateBody({
        instanceId: 'L1',
        variantId: LIFETIME_VARIANT,
        licenseKey: { expires_at: null, id: 5 },
      }),
    })

    await expect(call('activateLicenseKey', { licenseKey: 'LIFE-KEY' })).resolves.toEqual({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L1',
      licenseKeyId: 5,
    })

    const stored = await sync()

    expect(stored).toMatchObject({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L1',
      variantId: LIFETIME_VARIANT,
      licenseKeyId: 5,
    })
    // The fields to clear go into the same set as null: written separately, the new key would sit next to the start of
    // the previous key in between.
    expect(stored.passStartedAt ?? null).toBeNull()
    expect(stored.passInstanceId ?? null).toBeNull()
    expect(stored.keyExpiresAt ?? null).toBeNull()
    expect(stored[PASS_LEDGER_KEY]).toHaveLength(1)
    await expect(call('getLicense')).resolves.toEqual({ licenseKey: 'LIFE-KEY', instanceId: 'L1', licenseKeyId: 5 })
  })

  it('returns what is stored without calling LS when the same key is entered again while its pass is running', async () => {
    await seedPass()
    const calls = stubLs({ activate: activateBody({ instanceId: 'I2' }) })

    await expect(call('activateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: START_MS + PASS_MS,
      remainingMs: PASS_MS - HOUR,
    })
    // The console dialog sends the pasted key without trimming it: with spaces around it, it is still the same key.
    await expect(call('activateLicenseKey', { licenseKey: ' PASS-KEY\n' })).resolves.toMatchObject({ instanceId: 'I1' })
    expect(calls).toEqual([])
  })

  it('starts the next pass when the pass has ended even with the same key, and the ledger has two entries', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    const next = '2026-10-10T13:00:00.000000Z'
    stubLs({ activate: activateBody({ instanceId: 'I2', createdAt: next, licenseKey: { activation_usage: 2 } }) })

    const license = await call('activateLicenseKey', { licenseKey: 'PASS-KEY' })

    expect(license).toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I2',
      licenseKeyId: 77,
      endsAt: Date.parse(next) + PASS_MS,
      remainingMs: Date.parse(next) + PASS_MS - (START_MS + PASS_MS + HOUR),
    })
    expect((await sync())[PASS_LEDGER_KEY]).toEqual([
      {
        keyId: 77,
        passes: [
          { instanceId: 'I1', startedAt: '2026-10-07T12:00:00.000Z' },
          { instanceId: 'I2', startedAt: '2026-10-10T13:00:00.000Z', number: 2 },
        ],
      },
    ])
  })

  it('is a named error when LS says the limit is reached (4xx, usage >= limit), decided by the numbers and not by the English sentence of LS', async () => {
    stubLs({
      activateStatus: 400,
      activate: {
        activated: false,
        error: 'This license key has reached the activation limit.',
        license_key: licenseKeyBody({ activation_usage: 5 }),
        meta: meta(PASS_VARIANT),
      },
    })

    await expect(call('activateLicenseKey', { licenseKey: 'PASS-KEY' })).rejects.toMatchObject({ name: 'PassesUsedUp' })
  })

  it('a limit error of a lifetime license is a KnownError as before', async () => {
    stubLs({
      activateStatus: 400,
      activate: {
        activated: false,
        error: 'This license key has reached the activation limit.',
        license_key: licenseKeyBody({ activation_usage: 1, activation_limit: 1 }),
        meta: meta(LIFETIME_VARIANT),
      },
    })

    await expect(call('activateLicenseKey', { licenseKey: 'LIFE-KEY' })).rejects.toMatchObject({
      name: 'KnownError',
      message: 'This license key has reached the activation limit.',
    })
  })
})

describe('getLicense: decides without the network', () => {
  it('returns the key, the instance and the end time within the 72 hours', async () => {
    await seedPass()
    const calls = stubLs({})

    await expect(call('getLicense')).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: START_MS + PASS_MS,
      remainingMs: PASS_MS - HOUR,
    })
    expect(calls).toEqual([])
  })

  it('is null after 72 hours, and storage stays as is', async () => {
    await seedPass()
    const before = await sync()
    vi.setSystemTime(START_MS + PASS_MS)

    await expect(call('getLicense')).resolves.toBeNull()
    await expect(sync()).resolves.toEqual(before)
  })

  it('does not go back before the last LS time seen even when the device clock is turned back', async () => {
    await seedPass()
    await fakeBrowser.storage.local.set({ [LS_LAST_SERVER_TIME_KEY]: START_MS + PASS_MS + HOUR })
    vi.setSystemTime(START_MS + HOUR)

    await expect(call('getLicense')).resolves.toBeNull()
  })

  it('ends at the expiry of the key when that is earlier than the 72 hours', async () => {
    await seedPass({ keyExpiresAt: '2026-10-07T13:30:00.000Z' })

    await expect(call('getLicense')).resolves.toMatchObject({ endsAt: START_MS + 90 * 60_000 })
    vi.setSystemTime(START_MS + 2 * HOUR)
    await expect(call('getLicense')).resolves.toBeNull()
  })

  it('is null for a pass key without a start: it is not left open', async () => {
    await seedPass({ passStartedAt: undefined })
    await fakeBrowser.storage.sync.remove('passStartedAt')

    await expect(call('getLicense')).resolves.toBeNull()
  })

  it.each([
    ['lifetime license', { variantId: LIFETIME_VARIANT, licenseKeyId: 5 }, 5],
    ['old 1-month key', { variantId: MONTH_VARIANT, keyExpiresAt: '2026-10-08T00:00:00.000Z' }, null],
    ['old stored license with an unknown variant (≤1.4.11)', {}, null],
  ])(
    '%s: only the key, the instance and the key ID, without looking at the time',
    async (_label, extra, licenseKeyId) => {
      await fakeBrowser.storage.sync.set({ licenseKey: 'LK', instanceId: 'I9', ...extra })
      vi.setSystemTime(START_MS + 1000 * HOUR)

      await expect(call('getLicense')).resolves.toEqual({ licenseKey: 'LK', instanceId: 'I9', licenseKeyId })
    },
  )
})

describe('getValidatedLicense: null after 72 hours even if LS says it is valid, without deleting', () => {
  it('ended pass: returns null, leaves storage as is and does not call /deactivate', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    const before = await sync()
    const calls = stubLs({ validate: validateBody() })

    await expect(call('getValidatedLicense')).resolves.toBeNull()
    await expect(sync()).resolves.toEqual(before)
    expect(calls.map((c) => c.path)).toEqual(['validate'])
  })

  it('the Date of LS comes before the device clock: even if the device clock is behind, the pass ends by the LS time', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + HOUR)
    stubLs({ validate: validateBody(), date: START_MS + PASS_MS + 60_000 })

    await expect(call('getValidatedLicense')).resolves.toBeNull()
    // That time is recorded: the next offline verdict does not go back before it.
    await expect(fakeBrowser.storage.local.get(LS_LAST_SERVER_TIME_KEY)).resolves.toEqual({
      [LS_LAST_SERVER_TIME_KEY]: Math.floor((START_MS + PASS_MS + 60_000) / 1000) * 1000,
    })
    await expect(call('getLicense')).resolves.toBeNull()
  })

  it('trusts LS when the Date of LS is earlier than the device clock', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    stubLs({ validate: validateBody(), date: START_MS + 2 * HOUR })

    await expect(call('getValidatedLicense')).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: START_MS + PASS_MS,
      remainingMs: PASS_MS - 2 * HOUR,
    })
  })

  it('deletes on valid: false as before, but keeps the ledger', async () => {
    await seedPass()
    stubLs({ validate: { valid: false, error: 'license_key expired' } })

    await expect(call('getValidatedLicense')).resolves.toBeNull()

    const stored = await sync()

    expect(Object.keys(stored)).toEqual([PASS_LEDGER_KEY])
  })

  it('counts with the stored start even without a verdict (429): blocking LS does not keep a pass from ending', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    stubLs({ validate: { error: 'Too many requests' } })

    await expect(call('getValidatedLicense')).resolves.toBeNull()
    await expect(sync()).resolves.toMatchObject({ licenseKey: 'PASS-KEY', instanceId: 'I1' })
  })

  it('fills in a pass key activated in ≤1.4.11 (no start) with the values of LS on the first validation', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'PASS-KEY', instanceId: 'I1' })
    // Before it is filled in, there is no telling that it is a pass key: it is as before.
    await expect(call('getLicense')).resolves.toEqual({ licenseKey: 'PASS-KEY', instanceId: 'I1', licenseKeyId: null })

    stubLs({ validate: validateBody() })

    await expect(call('getValidatedLicense')).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: START_MS + PASS_MS,
      remainingMs: PASS_MS - HOUR,
    })
    await expect(sync()).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      variantId: PASS_VARIANT,
      passStartedAt: '2026-10-07T12:00:00.000Z',
      passInstanceId: 'I1',
      keyExpiresAt: '2027-10-07T12:00:00.000Z',
      licenseKeyId: 77,
      [PASS_LEDGER_KEY]: [{ keyId: 77, passes: [{ instanceId: 'I1', startedAt: '2026-10-07T12:00:00.000Z' }] }],
    })

    vi.setSystemTime(START_MS + PASS_MS)
    await expect(call('getLicense')).resolves.toBeNull()
  })

  it('a validation that returns late does not overwrite the fields of a new pass started in the meantime', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'PASS-KEY', instanceId: 'I1' })

    stubLs({
      validate: () => {
        // While the validation was out, the next pass was started elsewhere (in the popup).
        void fakeBrowser.storage.sync.set({
          instanceId: 'I2',
          variantId: PASS_VARIANT,
          passStartedAt: '2026-10-08T00:00:00.000Z',
          passInstanceId: 'I2',
          licenseKeyId: 77,
        })
        return validateBody({ createdAt: START })
      },
    })

    // What is returned is also the gate of what is stored now (I2), not the verdict on the old instance, so that open
    // tabs do not become Basic for the duration of the new pass.
    await expect(call('getValidatedLicense')).resolves.toMatchObject({
      instanceId: 'I2',
      endsAt: Date.parse('2026-10-08T00:00:00.000Z') + PASS_MS,
    })

    await expect(sync()).resolves.toMatchObject({ instanceId: 'I2', passStartedAt: '2026-10-08T00:00:00.000Z' })
  })

  it('a lifetime license is as before: valid when LS says so, no matter how much time has passed', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'LK', instanceId: 'I9', variantId: LIFETIME_VARIANT })
    vi.setSystemTime(START_MS + 1000 * HOUR)
    stubLs({ validate: validateBody({ variantId: LIFETIME_VARIANT, licenseKey: { expires_at: null } }) })

    await expect(call('getValidatedLicense')).resolves.toEqual({ licenseKey: 'LK', instanceId: 'I9', licenseKeyId: 77 })
  })

  it('fills in the key ID of a license stored without one (≤1.4.11), whether or not it is a pass', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'LK', instanceId: 'I9', variantId: LIFETIME_VARIANT })
    await expect(call('getLicense')).resolves.toMatchObject({ licenseKeyId: null })

    stubLs({ validate: validateBody({ variantId: LIFETIME_VARIANT, licenseKey: { id: 5, expires_at: null } }) })

    await expect(call('getValidatedLicense')).resolves.toMatchObject({ licenseKeyId: 5 })
    await expect(sync()).resolves.toMatchObject({ licenseKeyId: 5 })
    await expect(call('getLicense')).resolves.toMatchObject({ licenseKeyId: 5 })
  })
})

describe('validateLicenseKey: which pass number it is, before activating', () => {
  it('is running without calling LS when the key equals the stored one and its pass is running', async () => {
    await seedPass()
    const calls = stubLs({ validate: validateBody() })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toEqual({
      error: null,
      valid: true,
      pass: { status: 'running', endsAt: START_MS + PASS_MS },
    })
    expect(calls).toEqual([])
  })

  it('asks about a new pass key without an instance, and gives the next pass number and the total from the numbers of LS', async () => {
    const calls = stubLs({
      validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 2, activation_limit: 6 } }),
    })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toEqual({
      error: null,
      valid: true,
      pass: { status: 'start', number: 3, total: 6 },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body.has('instance_id')).toBe(false)
  })

  it('the number used is the larger of the ledger and the LS usage: the ledger counts even if the usage was given back', async () => {
    await fakeBrowser.storage.sync.set({
      [PASS_LEDGER_KEY]: [
        {
          keyId: 77,
          passes: [
            { instanceId: 'a', startedAt: null },
            { instanceId: 'b', startedAt: null },
            { instanceId: 'c', startedAt: null },
          ],
        },
      ],
    })
    stubLs({ validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 1 } }) })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toMatchObject({
      pass: { status: 'start', number: 4, total: 5 },
    })
  })

  it('is usedUp when all are used', async () => {
    stubLs({ validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 5 } }) })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toEqual({
      error: null,
      valid: true,
      pass: { status: 'usedUp', total: 5 },
    })
  })

  it('asks LS when the pass has ended, even for the stored key', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    const calls = stubLs({ validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 1 } }) })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toMatchObject({
      pass: { status: 'start', number: 2, total: 5 },
    })
    expect(calls).toHaveLength(1)
  })

  it('is only { error, valid } as before when it is not a pass key', async () => {
    stubLs({ validate: validateBody({ instanceId: '', variantId: LIFETIME_VARIANT }) })

    await expect(call('validateLicenseKey', { licenseKey: 'LIFE-KEY' })).resolves.toEqual({ error: null, valid: true })
  })

  it('is as before when invalid', async () => {
    stubLs({ validate: { valid: false, error: 'license_key not found' } })

    await expect(call('validateLicenseKey', { licenseKey: 'X' })).resolves.toEqual({
      error: 'license_key not found',
      valid: false,
    })
  })
})

describe('deactivateLicense: does not deactivate a pass key', () => {
  it('refuses (PassNoDeactivate), does not call LS, and leaves storage alone', async () => {
    await seedPass()
    const before = await sync()
    const calls = stubLs({})

    await expect(call('deactivateLicense')).rejects.toMatchObject({ name: 'PassNoDeactivate' })
    expect(calls).toEqual([])
    await expect(sync()).resolves.toEqual(before)
  })

  it('refuses for an ended pass too: deactivating gives the LS usage back and revives a used pass', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    stubLs({})

    await expect(call('deactivateLicense')).rejects.toMatchObject({ name: 'PassNoDeactivate' })
  })

  it('deactivates and deletes a lifetime license as before', async () => {
    await fakeBrowser.storage.sync.set({
      licenseKey: 'LK',
      instanceId: 'I9',
      variantId: LIFETIME_VARIANT,
      licenseKeyId: 5,
    })
    const calls = stubLs({})

    await call('deactivateLicense')

    expect(calls.map((c) => c.path)).toEqual(['deactivate'])
    await expect(sync()).resolves.toEqual({})
  })
})

describe('removePassKey: removes a used-up pass key from this browser profile only (2026-10-08)', () => {
  const FIVE_PASSES = [1, 2, 3, 4, 5].map((number) => ({
    instanceId: `I${number}`,
    startedAt: '2026-10-07T12:00:00.000Z',
    number,
  }))

  it('deletes only the license fields without calling LS, and the ledger stays', async () => {
    await seedPass({ instanceId: 'I5', passInstanceId: 'I5', [PASS_LEDGER_KEY]: [{ keyId: 77, passes: FIVE_PASSES }] })
    const calls = stubLs({})

    await call('removePassKey')

    expect(calls).toEqual([])
    await expect(sync()).resolves.toEqual({ [PASS_LEDGER_KEY]: [{ keyId: 77, passes: FIVE_PASSES }] })
  })

  it('entering the same key again after removing it is used up: the ledger counts even if someone gave the LS usage back', async () => {
    await seedPass({ instanceId: 'I5', passInstanceId: 'I5', [PASS_LEDGER_KEY]: [{ keyId: 77, passes: FIVE_PASSES }] })
    stubLs({})
    await call('removePassKey')

    stubLs({ validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 1 } }) })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toEqual({
      error: null,
      valid: true,
      pass: { status: 'usedUp', total: 5 },
    })
  })

  it('refuses for a lifetime license (NotPassKey): one LS activation slot would stay tied to this browser', async () => {
    await fakeBrowser.storage.sync.set({
      licenseKey: 'LK',
      instanceId: 'I9',
      variantId: LIFETIME_VARIANT,
      licenseKeyId: 5,
    })
    const before = await sync()
    const calls = stubLs({})

    await expect(call('removePassKey')).rejects.toMatchObject({ name: 'NotPassKey' })
    expect(calls).toEqual([])
    await expect(sync()).resolves.toEqual(before)
  })

  it('refuses when the variant field is a pass but not of this instance: a stored license that an old version overwrote with another key', async () => {
    await seedPass({ instanceId: 'I-OTHER' })
    const before = await sync()

    await expect(call('removePassKey')).rejects.toMatchObject({ name: 'NotPassKey' })
    await expect(sync()).resolves.toEqual(before)
  })

  it('does nothing when there is no stored license', async () => {
    const calls = stubLs({})

    await expect(call('removePassKey')).resolves.toBeUndefined()
    expect(calls).toEqual([])
  })
})

describe('getActivationInfo: the pass card of the popup', () => {
  it('running pass: number, total, number left, end, use-by date and variant', async () => {
    await seedPass()
    stubLs({ validate: validateBody({ licenseKey: { activation_usage: 1 } }) })

    await expect(call('getActivationInfo')).resolves.toMatchObject({
      licenseKey: 'PASS-KEY',
      instanceId: 'I1',
      variantId: PASS_VARIANT,
      pass: {
        number: 1,
        total: 5,
        used: 1,
        left: 4,
        startedAt: '2026-10-07T12:00:00.000Z',
        endsAt: START_MS + PASS_MS,
        ended: false,
        keyExpiresAt: '2027-10-07T12:00:00.000Z',
      },
    })
  })

  it('ended pass: ended, and the key stays', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS)
    stubLs({ validate: validateBody({ licenseKey: { activation_usage: 1 } }) })

    await expect(call('getActivationInfo')).resolves.toMatchObject({ pass: { ended: true, left: 4 } })
    await expect(sync()).resolves.toMatchObject({ licenseKey: 'PASS-KEY', instanceId: 'I1' })
  })

  it('carries the variant and a null pass when it is not a pass', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'LK', instanceId: 'I9' })
    stubLs({ validate: validateBody({ variantId: MONTH_VARIANT, licenseKey: { activation_limit: 1 } }) })

    const info = await call('getActivationInfo')

    expect(info).toMatchObject({
      licenseKey: 'LK',
      instanceId: 'I9',
      variantId: MONTH_VARIANT,
      pass: null,
      activationLimit: 1,
    })
    // For a key that is not a pass, only the variant and the key ID of LS are recorded (the write that corrects
    // mismatched fields). The start and the ledger are not written.
    await expect(sync()).resolves.toEqual({
      licenseKey: 'LK',
      instanceId: 'I9',
      variantId: MONTH_VARIANT,
      licenseKeyId: 77,
    })
  })
})

// This is a regression test (review of 2026-10-07). The pass fields are trusted **only when they belong to that
// instance**, and a variant given by LS takes precedence.
// Devices with 1.4.11 or older overwrite or delete only `licenseKey` and `instanceId` on activation and deactivation,
// so the fields of the previous pass key stay next to them.
describe('fields left by a device with an old version: a lifetime license is not judged as a pass', () => {
  /**
   * What is stored when, after a pass was used on this device (1.4.12), a 1.4.11 device activated a lifetime license
   * and overwrote only the key and instance.
   */
  async function seedLeftover() {
    await seedPass({ licenseKey: 'LIFE-KEY', instanceId: 'L9' })
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
  }

  const lifetimeValidate = () =>
    validateBody({ instanceId: 'L9', variantId: LIFETIME_VARIANT, licenseKey: { id: 5, expires_at: null } })

  it('getLicense asks LS, answers with the lifetime license and corrects the fields', async () => {
    await seedLeftover()
    const calls = stubLs({ validate: lifetimeValidate() })

    await expect(call('getLicense')).resolves.toEqual({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L9',
      licenseKeyId: 5,
    })
    expect(calls.map((c) => c.path)).toEqual(['validate'])

    const stored = await sync()

    expect(stored).toMatchObject({ licenseKey: 'LIFE-KEY', instanceId: 'L9', variantId: LIFETIME_VARIANT })
    expect(stored.passStartedAt ?? null).toBeNull()
    expect(stored.passInstanceId ?? null).toBeNull()
    expect(stored.keyExpiresAt ?? null).toBeNull()
    // The ledger stays (the record of used passes).
    expect(stored[PASS_LEDGER_KEY]).toHaveLength(1)

    // Once corrected, it is a lifetime license without the network.
    await expect(call('getLicense')).resolves.toEqual({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L9',
      licenseKeyId: 5,
    })
    expect(calls).toHaveLength(1)
  })

  it('does not drop to Basic even when LS cannot be reached, and does not give out the key ID of the previous key', async () => {
    await seedLeftover()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    await expect(call('getLicense')).resolves.toEqual({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L9',
      licenseKeyId: null,
    })
  })

  it('getValidatedLicense gives the lifetime license too, and is not Basic even without a verdict (429)', async () => {
    await seedLeftover()
    stubLs({ validate: { error: 'Too many requests' } })

    await expect(call('getValidatedLicense')).resolves.toEqual({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L9',
      licenseKeyId: null,
    })

    stubLs({ validate: lifetimeValidate() })

    await expect(call('getValidatedLicense')).resolves.toEqual({
      licenseKey: 'LIFE-KEY',
      instanceId: 'L9',
      licenseKeyId: 5,
    })
    await expect(sync()).resolves.toMatchObject({ variantId: LIFETIME_VARIANT })
  })

  it('deactivation is decided by the variant of LS: a lifetime license is deactivated and deleted', async () => {
    await seedLeftover()
    const calls = stubLs({ validate: lifetimeValidate() })

    await call('deactivateLicense')

    expect(calls.map((c) => c.path)).toEqual(['validate', 'deactivate'])
    expect(calls[1]?.body.get('instance_id')).toBe('L9')
    await expect(sync()).resolves.toEqual({
      [PASS_LEDGER_KEY]: [{ keyId: 77, passes: [{ instanceId: 'I1', startedAt: '2026-10-07T12:00:00.000Z' }] }],
    })
  })

  it('refuses to deactivate when LS says it is a pass key', async () => {
    await seedPass({ instanceId: 'I2' })
    const calls = stubLs({ validate: validateBody({ instanceId: 'I2', createdAt: '2026-10-10T00:00:00.000000Z' }) })

    await expect(call('deactivateLicense')).rejects.toMatchObject({ name: 'PassNoDeactivate' })
    expect(calls.map((c) => c.path)).toEqual(['validate'])
  })

  it('getActivationInfo records the variant of LS and clears the pass fields too', async () => {
    await seedLeftover()
    stubLs({ validate: lifetimeValidate() })

    await expect(call('getActivationInfo')).resolves.toMatchObject({ variantId: LIFETIME_VARIANT, pass: null })
    const stored = await sync()

    expect(stored).toMatchObject({ variantId: LIFETIME_VARIANT })
    expect(stored.passInstanceId ?? null).toBeNull()
  })
})

describe('another device (old version) started the next pass of the same key: the start is that of its instance', () => {
  const NEXT = '2026-10-10T13:00:00.000000Z'

  async function seedNextOnOldDevice() {
    // After pass 1 (I1) ended, a 1.4.11 device activated I2 with the same key: only instanceId changed.
    await seedPass({ instanceId: 'I2' })
    vi.setSystemTime(Date.parse(NEXT) + HOUR)
  }

  it('getLicense reads the start of I2 from LS and decides by its 72 hours', async () => {
    await seedNextOnOldDevice()
    stubLs({ validate: validateBody({ instanceId: 'I2', createdAt: NEXT, licenseKey: { activation_usage: 2 } }) })

    await expect(call('getLicense')).resolves.toMatchObject({ instanceId: 'I2', endsAt: Date.parse(NEXT) + PASS_MS })
    await expect(sync()).resolves.toMatchObject({
      passInstanceId: 'I2',
      passStartedAt: '2026-10-10T13:00:00.000Z',
    })
  })

  it('answers that it is running when the same key is entered again, without burning another pass', async () => {
    await seedNextOnOldDevice()
    const calls = stubLs({
      validate: (body) =>
        body.has('instance_id')
          ? validateBody({ instanceId: 'I2', createdAt: NEXT, licenseKey: { activation_usage: 2 } })
          : validateBody({ instanceId: '', licenseKey: { activation_usage: 2 } }),
    })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toMatchObject({
      pass: { status: 'running', endsAt: Date.parse(NEXT) + PASS_MS },
    })
    await expect(call('activateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toMatchObject({ instanceId: 'I2' })
    expect(calls.map((c) => c.path)).not.toContain('activate')
  })
})

describe('LS takes precedence: the stored start and expiry are corrected on every validation', () => {
  it('the next validation restores created_at of LS even if the start in storage was moved later by hand', async () => {
    await seedPass({ passStartedAt: '2027-10-01T00:00:00.000Z' })
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    stubLs({ validate: validateBody() })

    await expect(call('getValidatedLicense')).resolves.toBeNull()
    await expect(sync()).resolves.toMatchObject({ passStartedAt: '2026-10-07T12:00:00.000Z' })
    await expect(call('getLicense')).resolves.toBeNull()
  })

  it('deletes the stored expiry when LS gives expires_at: null, so no old limit stays on a key that no longer expires', async () => {
    await seedPass({ keyExpiresAt: '2026-10-07T13:00:00.000Z' })
    stubLs({ validate: validateBody({ licenseKey: { expires_at: null } }) })

    await expect(call('getValidatedLicense')).resolves.toMatchObject({ endsAt: START_MS + PASS_MS })
    expect((await sync()).keyExpiresAt ?? null).toBeNull()
  })
})

describe('which pass number it is, when earlier passes were used in another browser profile', () => {
  it('the activation records the number from the LS usage, and the popup card shows the same number (the one the confirmation said)', async () => {
    stubLs({
      validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 1 } }),
      activate: activateBody({ instanceId: 'I2', licenseKey: { activation_usage: 2 } }),
    })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toMatchObject({
      pass: { status: 'start', number: 2, total: 5 },
    })

    await call('activateLicenseKey', { licenseKey: 'PASS-KEY', pass: true })

    expect((await sync())[PASS_LEDGER_KEY]).toEqual([
      { keyId: 77, passes: [{ instanceId: 'I2', startedAt: '2026-10-07T12:00:00.000Z', number: 2 }] },
    ])

    stubLs({ validate: validateBody({ instanceId: 'I2', licenseKey: { activation_usage: 2 } }) })

    await expect(call('getActivationInfo')).resolves.toMatchObject({ pass: { number: 2, used: 2, left: 3 } })
  })

  it('counts with the ledger when it is longer than the LS usage (the usage was given back): 0 left', async () => {
    const passes = ['a', 'b', 'c', 'd'].map((instanceId) => ({ instanceId, startedAt: null }))
    await seedPass({
      [PASS_LEDGER_KEY]: [
        { keyId: 77, passes: [...passes, { instanceId: 'I1', startedAt: '2026-10-07T12:00:00.000Z' }] },
      ],
    })
    stubLs({ validate: validateBody({ licenseKey: { activation_usage: 4 } }) })

    await expect(call('getActivationInfo')).resolves.toMatchObject({
      pass: { number: 5, used: 5, total: 5, left: 0 },
    })
  })
})

describe('activation guards: spaces, simultaneous clicks, limit errors', () => {
  it('a stored key with spaces around it is still the same key: LS is not called', async () => {
    await seedPass({ licenseKey: 'PASS-KEY ' })
    const calls = stubLs({ validate: validateBody() })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY ' })).resolves.toMatchObject({
      pass: { status: 'running' },
    })
    await expect(call('activateLicenseKey', { licenseKey: '\tPASS-KEY' })).resolves.toMatchObject({ instanceId: 'I1' })
    expect(calls).toEqual([])
  })

  it('sends the trimmed key to LS', async () => {
    const calls = stubLs({ activate: activateBody() })

    await call('activateLicenseKey', { licenseKey: ' PASS-KEY\n' })

    expect(calls[0]?.body.get('license_key')).toBe('PASS-KEY')
    await expect(sync()).resolves.toMatchObject({ licenseKey: 'PASS-KEY' })
  })

  it('only one /activate goes out when two activations of the same key overlap: the later one gets the running pass', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    const next = '2026-10-10T13:00:00.000000Z'
    const calls = stubLs({ activate: activateBody({ instanceId: 'I2', createdAt: next }) })

    const [first, second] = await Promise.all([
      call('activateLicenseKey', { licenseKey: 'PASS-KEY', pass: true }),
      call('activateLicenseKey', { licenseKey: 'PASS-KEY', pass: true }),
    ])

    expect(calls.map((c) => c.path)).toEqual(['activate'])
    expect(first).toMatchObject({ instanceId: 'I2' })
    expect(second).toMatchObject({ instanceId: 'I2' })
  })

  it('is PassesUsedUp when the limit error has no meta in its body but the activation was confirmed as a pass', async () => {
    stubLs({
      activateStatus: 400,
      activate: {
        activated: false,
        error: 'This license key has reached the activation limit.',
        license_key: licenseKeyBody({ activation_usage: 5 }),
        meta: null,
      },
    })

    await expect(call('activateLicenseKey', { licenseKey: 'PASS-KEY', pass: true })).rejects.toMatchObject({
      name: 'PassesUsedUp',
    })
    // An activation that came without a confirmation (such as a lifetime license) is a KnownError as before.
    await expect(call('activateLicenseKey', { licenseKey: 'PASS-KEY' })).rejects.toMatchObject({ name: 'KnownError' })
  })
})

describe('validateLicenseKey: when the use-by date of the key is earlier than the 72 hours', () => {
  it('start carries that time (endsAt), so that the confirmation does not say 72 hours', async () => {
    const expires = '2026-10-08T12:00:00.000000Z'
    stubLs({ validate: validateBody({ instanceId: '', licenseKey: { expires_at: expires } }) })

    await expect(call('validateLicenseKey', { licenseKey: 'PASS-KEY' })).resolves.toMatchObject({
      pass: { status: 'start', number: 2, total: 5, endsAt: Date.parse(expires) },
    })
  })

  it('has no endsAt when enough time is left', async () => {
    stubLs({ validate: validateBody({ instanceId: '' }) })

    const result = await call('validateLicenseKey', { licenseKey: 'PASS-KEY' })

    expect(result.pass).toEqual({ status: 'start', number: 2, total: 5 })
  })
})

describe('getEndedPass: the pricing dialog of the console mentions the ended pass first', () => {
  it('gives the key, number, total and number left for an ended pass (asks LS without an instance)', async () => {
    await seedPass()
    vi.setSystemTime(START_MS + PASS_MS + HOUR)
    const calls = stubLs({ validate: validateBody({ instanceId: '', licenseKey: { activation_usage: 1 } }) })

    await expect(call('getEndedPass')).resolves.toEqual({
      licenseKey: 'PASS-KEY',
      number: 1,
      total: 5,
      left: 4,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body.has('instance_id')).toBe(false)
  })

  it('is null without using the network for a running pass, a lifetime license or no license', async () => {
    const calls = stubLs({ validate: validateBody() })

    await expect(call('getEndedPass')).resolves.toBeNull()

    await seedPass()
    await expect(call('getEndedPass')).resolves.toBeNull()

    await fakeBrowser.storage.sync.set({ licenseKey: 'LK', instanceId: 'I9', variantId: LIFETIME_VARIANT })
    await fakeBrowser.storage.sync.remove(['passInstanceId', 'passStartedAt'])
    await expect(call('getEndedPass')).resolves.toBeNull()

    expect(calls).toEqual([])
  })
})
