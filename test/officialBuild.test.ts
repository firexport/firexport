import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { sendFeedback } from '../entrypoints/background/api/feedback.api'
import { reportConsoleMiss } from '../entrypoints/background/consoleMiss'
import { isTechnicalDataAllowed } from '../entrypoints/background/dataCollection'
import { GOOGLE_OAUTH_CLIENT_ID } from '../entrypoints/background/google/clientId'
import type { InstallRecord } from '../entrypoints/background/identity'
import { googleHandler } from '../entrypoints/background/message/google.message'
import { openWelcomePage } from '../entrypoints/background/onboarding'
import { registerUninstallUrl } from '../entrypoints/background/uninstall'
import { hasCloudBackup } from '../utils/cloudBackup'
import { GOOGLE_ACCOUNTS_KEY } from '../utils/googleApi'

// This is a regression test. It asserts as the correct behavior that a build made from source without `.env` (a fork)
// does not use Firexport's server and OAuth client (utils/officialBuild.ts). The official build is turned on by the
// define in vitest.config.ts, so all the other tests cover that one.

vi.mock('../utils/officialBuild', () => ({ IS_OFFICIAL_BUILD: false }))

const INSTALL: InstallRecord = {
  id: '00000000-0000-4000-8000-000000000001',
  origin: 'install',
  installedAt: '2026-01-01T00:00:00.000Z',
  cohortWeek: '2026-W01',
  firstVersion: '1.0.0',
  createdAt: 1,
  lastEmail: 'someone@example.com',
  reportedOrders: [],
}

const POPUP_SENDER = { id: 'test-extension-id', url: 'chrome-extension://test-extension-id/popup.html' } as any

const fetchSpy = vi.fn(async () => new Response('{}'))

beforeEach(() => {
  fetchSpy.mockClear()
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('an unofficial build', () => {
  it("does not write feedback to Firexport's Firestore", async () => {
    await expect(sendFeedback({})).rejects.toThrow('unofficial build')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('does not report console changes', async () => {
    await expect(reportConsoleMiss({ point: 'selftest' })).resolves.toBe('not_allowed')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('does not open the welcome page or register the uninstall page', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create')
    const setUninstallURL = vi.fn()
    ;(fakeBrowser.runtime as any).setUninstallURL = setUninstallURL

    await openWelcomePage(INSTALL, 0)
    await registerUninstallUrl(INSTALL)

    expect(create).not.toHaveBeenCalled()
    expect(setUninstallURL).not.toHaveBeenCalled()
  })

  it('has no cloud save', () => {
    expect(hasCloudBackup()).toBe(false)
  })

  it('treats a connected Google account as signed in, so the popup offers the access buttons even without cloud save', async () => {
    await fakeBrowser.storage.local.set({
      [GOOGLE_ACCOUNTS_KEY]: { 'me@example.com': { scopes: ['firestore'] } },
    })

    const res = await googleHandler.googleConnections?.({}, POPUP_SENDER)

    expect(res).toMatchObject({ connections: [{ account: 'me@example.com', signedIn: true }] })
  })

  it('does not use the official OAuth client: the ID is empty unless the build supplies its own', () => {
    expect(GOOGLE_OAUTH_CLIENT_ID).not.toContain('1048721324026')
  })
})

describe('a build without a Mixpanel token', () => {
  it('turns analytics off without even checking the permission', async () => {
    vi.stubEnv('WXT_MIXPANEL_PROJECT_TOKEN', '')
    const contains = vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(true as never)

    await expect(isTechnicalDataAllowed()).resolves.toBe(false)
    expect(contains).not.toHaveBeenCalled()
  })
})
