import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEV_ADVANCED_KEY,
  DEV_ADVANCED_LICENSE,
  DEV_BASIC_KEY,
  readDevAdvancedLicense,
  readDevBasicStub,
  setDevAdvancedLicense,
  setDevBasicStub,
} from '../entrypoints/background/devLicense'
import { licenseHandler } from '../entrypoints/background/message/license.message'
import {
  DEV_ADVANCED_KEY as SCRIPT_KEY,
  DEV_BASIC_KEY as SCRIPT_BASIC_KEY,
  parseArgs,
} from '../scripts/dev-advanced.mjs'

// This is a regression test. It pins the **boundaries** the advanced stub has to respect. The point of this suite is
// less that the stub turns on advanced than what it leaves alone even while it is on.
//
//  1. It neither reads nor writes the real license in `storage.sync`. No license, real or fake, is seeded there: it is
//     sync, so it spreads to every profile of that account.
//  2. It never calls LemonSqueezy. On this path, neither using up an activation nor deleting the sync license because
//     of {valid:false} may be possible.
//  3. It does not exist in a prod build. Even with the flag on it is null.
//
// Type checking and lint stay green even if all three break.

// MessageHandler is `{ [type: string]: ... }`, so indexing it mixes in undefined (narrowed only in tests, for the same
// reason as in the license.validated suite).
function callHandler(
  type:
    | 'getLicense'
    | 'getValidatedLicense'
    | 'getActivationInfo'
    | 'deactivateLicense'
    | 'validateLicenseKey'
    | 'activateLicenseKey'
    | 'removePassKey'
    | 'getEndedPass',
  data: unknown = {},
) {
  const handler = licenseHandler[type]

  if (!handler) {
    throw new Error(`no handler: ${type}`)
  }

  return handler(data, null as any)
}

/**
 * A fetch that breaks the test when it is called. It is the only way to assert that "nothing goes out to the network".
 */
function forbidFetch() {
  const fetchMock = vi.fn(async () => {
    throw new Error('LemonSqueezy was called')
  })

  vi.stubGlobal('fetch', fetchMock)

  return fetchMock
}

async function storedSyncLicense() {
  const { licenseKey, instanceId } = await browser.storage.sync.get(['licenseKey', 'instanceId'])

  return licenseKey && instanceId ? { licenseKey, instanceId } : null
}

beforeEach(async () => {
  await setDevAdvancedLicense(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('advanced stub: when on', () => {
  it('getLicense returns the fake license (= the plan in useApp becomes advanced)', async () => {
    await expect(callHandler('getLicense')).resolves.toEqual(DEV_ADVANCED_LICENSE)
  })

  it('getValidatedLicense returns the same one without calling LemonSqueezy', async () => {
    const fetchMock = forbidFetch()

    await expect(callHandler('getValidatedLicense')).resolves.toEqual(DEV_ADVANCED_LICENSE)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('getActivationInfo does not call it either: this is where just opening the popup used to send a validation', async () => {
    const fetchMock = forbidFetch()

    await expect(callHandler('getActivationInfo')).resolves.toMatchObject({
      licenseKey: DEV_ADVANCED_LICENSE.licenseKey,
      instanceId: DEV_ADVANCED_LICENSE.instanceId,
      licenseKeyId: null,
      expiresAt: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('neither reads nor writes sync, even with a real license in the same profile', async () => {
    // This breaks silently: opening the popup with the stub on would send the real key to LS for validation, and a
    // single {valid:false} would delete it from every profile of that account. Getting it back costs an activation.
    await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })

    const fetchMock = forbidFetch()

    await expect(callHandler('getValidatedLicense')).resolves.toEqual(DEV_ADVANCED_LICENSE)
    await expect(callHandler('getActivationInfo')).resolves.toMatchObject({
      licenseKey: DEV_ADVANCED_LICENSE.licenseKey,
    })

    expect(fetchMock).not.toHaveBeenCalled()
    await expect(storedSyncLicense()).resolves.toEqual({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
  })

  it('deactivateLicense only turns off the stub and touches neither the real license nor LemonSqueezy', async () => {
    await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })

    const fetchMock = forbidFetch()

    await callHandler('deactivateLicense')

    expect(fetchMock).not.toHaveBeenCalled()
    await expect(readDevAdvancedLicense()).resolves.toBeNull()
    await expect(storedSyncLicense()).resolves.toEqual({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
  })

  it('the fake key looks fake to a person: the popup keeps only the first 8 characters', () => {
    // popup/App.tsx masks it with `slice(0, 8) + '*'.repeat(…)`. The eight characters that remain are the only mark of
    // this stub, so if it imitated the shape of a LemonSqueezy key (a UUID), that screen would read as real.
    expect(DEV_ADVANCED_LICENSE.licenseKey.slice(0, 8)).toBe('FIREXPOR')
    expect(DEV_ADVANCED_LICENSE.licenseKey).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/i)
  })
})

describe('advanced stub: when off', () => {
  beforeEach(async () => {
    await setDevAdvancedLicense(false)
  })

  it('turning it off deletes the key instead of leaving it as false', async () => {
    await expect(browser.storage.local.get(DEV_ADVANCED_KEY)).resolves.toEqual({})
  })

  it('getLicense looks at storage.sync as before', async () => {
    await expect(callHandler('getLicense')).resolves.toBeNull()

    await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })

    await expect(callHandler('getLicense')).resolves.toEqual({
      licenseKey: 'LK-REAL',
      instanceId: 'INST-1',
      licenseKeyId: null,
    })
  })

  it('getValidatedLicense calls LemonSqueezy as before', async () => {
    await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ valid: true, error: null }), { status: 200 }))

    vi.stubGlobal('fetch', fetchMock)

    await expect(callHandler('getValidatedLicense')).resolves.toEqual({
      licenseKey: 'LK-REAL',
      instanceId: 'INST-1',
      licenseKeyId: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('advanced stub: prod build', () => {
  it('is null even with the flag on; this branch disappears entirely in the build', async () => {
    // When Vite statically replaces import.meta.env.DEV with false in the build, the body of readDevAdvancedLicense
    // becomes dead code and does not stay in the bundle. What can be reproduced here is only **the gate in the
    // source**. Removing the dead code itself is Vite's job, so this suite does not prove it.
    vi.stubEnv('DEV', false)

    await expect(readDevAdvancedLicense()).resolves.toBeNull()
    await expect(callHandler('getLicense')).resolves.toBeNull()
  })

  it('setDevAdvancedLicense writes nothing either', async () => {
    await setDevAdvancedLicense(false)
    vi.stubEnv('DEV', false)

    await setDevAdvancedLicense(true)

    await expect(browser.storage.local.get(DEV_ADVANCED_KEY)).resolves.toEqual({})
  })
})

// 2026-10-09: the basic stub. It is the opposite of the advanced stub, with the same boundaries (see the comment on
// `DEV_BASIC_KEY` in devLicense.ts). There is one more: while it is on, checking and activating a key is refused. The
// screen shows the Free plan, so a person could enter a key, and if that were let through, a real `/activate` would go
// out, use a pass and overwrite the real license in sync.
describe('basic stub: when on', () => {
  beforeEach(async () => {
    await setDevAdvancedLicense(false)
    await setDevBasicStub(true)
    await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
  })

  it('answers that there is no license even with a real one, without calling LemonSqueezy or touching sync', async () => {
    const fetchMock = forbidFetch()

    await expect(callHandler('getLicense')).resolves.toBeNull()
    await expect(callHandler('getValidatedLicense')).resolves.toBeNull()
    await expect(callHandler('getActivationInfo')).resolves.toBeNull()
    await expect(callHandler('getEndedPass')).resolves.toBeNull()

    expect(fetchMock).not.toHaveBeenCalled()
    await expect(storedSyncLicense()).resolves.toEqual({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
  })

  it('refuses to check or activate a key, so that a key entered on a screen that shows the Free plan does not use a pass or overwrite the real license', async () => {
    const fetchMock = forbidFetch()

    await expect(callHandler('validateLicenseKey', { licenseKey: 'LK-OTHER' })).rejects.toMatchObject({
      name: 'DevBasicStub',
    })
    await expect(callHandler('activateLicenseKey', { licenseKey: 'LK-OTHER' })).rejects.toMatchObject({
      name: 'DevBasicStub',
    })

    expect(fetchMock).not.toHaveBeenCalled()
    await expect(storedSyncLicense()).resolves.toEqual({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
  })

  it('deactivating and removing a pass key do nothing, and the real license stays', async () => {
    const fetchMock = forbidFetch()

    await callHandler('deactivateLicense')
    await callHandler('removePassKey')

    expect(fetchMock).not.toHaveBeenCalled()
    await expect(storedSyncLicense()).resolves.toEqual({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
    await expect(readDevBasicStub()).resolves.toBe(true)
  })

  it('basic wins when it is on together with the advanced stub', async () => {
    await setDevAdvancedLicense(true)

    await expect(callHandler('getLicense')).resolves.toBeNull()
  })

  it('turning it off restores the old behavior: the key is deleted instead of left as false, and the real license is seen again', async () => {
    await setDevBasicStub(false)

    await expect(browser.storage.local.get(DEV_BASIC_KEY)).resolves.toEqual({})
    await expect(callHandler('getLicense')).resolves.toEqual({
      licenseKey: 'LK-REAL',
      instanceId: 'INST-1',
      licenseKeyId: null,
    })
  })
})

describe('basic stub: prod build', () => {
  it('counts as off even with the flag on, and the real license is seen as is', async () => {
    await setDevAdvancedLicense(false)
    await setDevBasicStub(true)
    await browser.storage.sync.set({ licenseKey: 'LK-REAL', instanceId: 'INST-1' })
    vi.stubEnv('DEV', false)

    await expect(readDevBasicStub()).resolves.toBe(false)
    await expect(callHandler('getLicense')).resolves.toEqual({
      licenseKey: 'LK-REAL',
      instanceId: 'INST-1',
      licenseKeyId: null,
    })
  })

  it('setDevBasicStub writes nothing either', async () => {
    vi.stubEnv('DEV', false)

    await setDevBasicStub(true)

    await expect(browser.storage.local.get(DEV_BASIC_KEY)).resolves.toEqual({})
  })
})

describe('the key strings are a contract shared by the extension and the script', () => {
  it('looks at the same keys as scripts/dev-advanced.mjs', () => {
    // If only one side is changed, `pnpm dev:advanced on` ends green and the extension sees nothing. Neither type
    // checking nor lint connects the two strings.
    expect(SCRIPT_KEY).toBe(DEV_ADVANCED_KEY)
    expect(SCRIPT_BASIC_KEY).toBe(DEV_BASIC_KEY)
  })

  it('the script accepts basic as an action, and still only reads when run without arguments', () => {
    expect(parseArgs(['basic'])).toEqual({ action: 'basic', json: false })
    expect(parseArgs([])).toEqual({ action: 'status', json: false })
  })
})
