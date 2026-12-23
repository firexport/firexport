import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { licenseHandler } from '../entrypoints/background/message/license.message'

// This is a regression test. It is not a characterization test: it asserts the correct behavior.
//
// getValidatedLicense used to delete the license from storage.sync with a single `if (!valid)`. validateLicense throws
// only on 5xx and returns body.valid as is for the rest, so responses in which LemonSqueezy gave no verdict, such as a
// 429 rate limit or a changed response schema, were all read as "invalid" and led to a deletion. Since it is
// storage.sync, the license vanished from all profiles, and reactivating uses up an activation irreversibly.
//
// Now it is deleted only when valid is explicitly false. The cases below pin that boundary.

// MessageHandler is `{ [type: string]: ... }`, so indexing it mixes in undefined. That structure, where a typo in a
// handler name survives until runtime, is narrowed only in tests.
function callHandler(type: 'getValidatedLicense' | 'getActivationInfo') {
  const handler = licenseHandler[type]

  if (!handler) {
    throw new Error(`no handler: ${type}`)
  }

  return handler({}, null as any)
}

function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })),
  )
}

async function seedLicense() {
  await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
}

async function storedLicense() {
  const { licenseKey, instanceId } = await browser.storage.sync.get(['licenseKey', 'instanceId'])

  return licenseKey && instanceId ? { licenseKey, instanceId } : null
}

beforeEach(seedLicense)
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getValidatedLicense', () => {
  it('returns the license as is on valid: true', async () => {
    respondWith(200, { valid: true, error: null })

    await expect(callHandler('getValidatedLicense')).resolves.toEqual({
      licenseKey: 'LK-REAL',
      instanceId: 'INST-1',
      licenseKeyId: null,
    })
    await expect(storedLicense()).resolves.not.toBeNull()
  })

  it('deletes on valid: false, because that is a verdict', async () => {
    respondWith(200, { valid: false, error: 'license_key expired' })

    await expect(callHandler('getValidatedLicense')).resolves.toBeNull()
    await expect(storedLicense()).resolves.toBeNull()
  })

  it('deletes even on a 400 when valid: false is explicit', async () => {
    // For a key that does not exist, LemonSqueezy gives a 4xx together with valid: false. That is a verdict.
    respondWith(400, { valid: false, error: 'license_key not found' })

    await expect(callHandler('getValidatedLicense')).resolves.toBeNull()
    await expect(storedLicense()).resolves.toBeNull()
  })

  describe('does not delete on a response without a verdict', () => {
    it.each([
      ['429 rate limit (no valid key at all)', 429, { error: 'Too many requests' }],
      ['valid is null', 200, { valid: null, error: null }],
      ['valid is a string', 200, { valid: 'true', error: null }],
      ['body is an empty object (schema change)', 200, {}],
    ])('%s', async (_label, status, body) => {
      respondWith(status, body)

      // Without a verdict, the stored key is used as is. Accepting an invalid key for a while longer is safer than
      // irreversibly deleting a good one.
      await expect(callHandler('getValidatedLicense')).resolves.toEqual({
        licenseKey: 'LK-REAL',
        instanceId: 'INST-1',
        licenseKeyId: null,
      })
      await expect(storedLicense()).resolves.not.toBeNull()
    })
  })

  it('throws on 5xx and keeps the key', async () => {
    respondWith(503, { error: 'service unavailable' })

    await expect(callHandler('getValidatedLicense')).rejects.toThrow('status: 503')
    await expect(storedLicense()).resolves.not.toBeNull()
  })

  it('does not use the network when there is no stored key', async () => {
    await browser.storage.sync.remove(['licenseKey', 'instanceId'])
    respondWith(200, { valid: true })

    await expect(callHandler('getValidatedLicense')).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('getActivationInfo', () => {
  it('throws on a response without a verdict and keeps the key', async () => {
    respondWith(429, { error: 'Too many requests' })

    await expect(callHandler('getActivationInfo')).rejects.toThrow('no license verdict')
    await expect(storedLicense()).resolves.not.toBeNull()
  })

  it('deletes on valid: false', async () => {
    respondWith(200, { valid: false, error: 'license_key expired' })

    await expect(callHandler('getActivationInfo')).resolves.toBeNull()
    await expect(storedLicense()).resolves.toBeNull()
  })

  it('gives the limit as null for a key without a limit (activation_limit: null), instead of making up 0 or another number (2026-11-07)', async () => {
    // The real shape of a `/validate` response for a lifetime license bought in 2024-12 (without the key and personal
    // data). It is where the bug started in which the popup passed this null to `n()` and went completely blank.
    respondWith(200, {
      valid: true,
      error: null,
      license_key: {
        id: 708960,
        status: 'active',
        activation_limit: null,
        activation_usage: 2,
        created_at: '2024-12-14T11:30:02.000000Z',
        expires_at: null,
      },
      instance: { id: 'INST-1', name: 'n', created_at: '2026-11-07T04:40:50.000000Z' },
      meta: { variant_id: 621271 },
    })

    const info = await callHandler('getActivationInfo')

    expect(info).toMatchObject({ activationLimit: null, activationUsage: 2, expiresAt: null, pass: null })
    await expect(storedLicense()).resolves.not.toBeNull()
  })
})
