import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloudBackupHandler } from '../entrypoints/background/message/cloudBackup.message'
import { readCloudBackupState } from '../entrypoints/background/cloudBackup/engine'
import { installFakeCloud } from './helpers/fakeCloudBackup'
import type { FakeCloud } from './helpers/fakeCloudBackup'

// The walls around the cloud save messages (2026-11-03, cloudBackup.message.ts). Enable and status only from the popup
// (or another extension page in the top frame of a tab); visit and the pull confirmation only from the content script
// in the top frame of the console.

vi.mock('../entrypoints/background/analytics/track', () => ({ track: vi.fn(async () => true) }))

const POPUP = { id: 'test-extension-id', url: 'chrome-extension://test-extension-id/popup.html' } as any
const CONSOLE = {
  id: 'test-extension-id',
  url: 'https://console.firebase.google.com/project/p1/firestore/databases/-default-/data',
  tab: { id: 7 },
  frameId: 0,
} as any
const CONSOLE_IFRAME = { ...CONSOLE, frameId: 3 } as any
const OTHER_EXTENSION = { ...POPUP, id: 'someone-else' } as any
const OTHER_PAGE = { ...CONSOLE, url: 'https://evil.example.com/' } as any
/** An extension page opened in a tab (the read meter page) is accepted like the popup. An iframe inside it is not. */
const EXTENSION_TAB = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/meter.html',
  tab: { id: 9 },
  frameId: 0,
} as any
const EXTENSION_IFRAME = { ...EXTENSION_TAB, frameId: 2 } as any

let cloud: FakeCloud

beforeEach(() => {
  vi.stubEnv('BROWSER', 'chrome')
  cloud = installFakeCloud()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('sender', () => {
  it.each(['cloudBackupStatus', 'cloudBackupEnable'])('%s only accepts messages from the popup', async (type) => {
    for (const sender of [CONSOLE, CONSOLE_IFRAME, OTHER_EXTENSION, EXTENSION_IFRAME, {} as any]) {
      await expect(cloudBackupHandler[type]?.({}, sender)).rejects.toMatchObject({ detail: 'bad sender' })
    }

    // An enable coming from the console is rejected before a window opens.
    expect(cloud.flows).toHaveLength(0)
  })

  it('there are no disable and delete messages (2026-11-06: signing out is what stops saving)', () => {
    expect(cloudBackupHandler.cloudBackupDisable).toBeUndefined()
    expect(cloudBackupHandler.cloudBackupDelete).toBeUndefined()
    // INFO: 'Don’t save' (2026-11-04) was removed on 2026-11-06 too: when not signed in, the sign-in row always
    // appears.
    expect(cloudBackupHandler.cloudBackupDecline).toBeUndefined()
  })

  it('accepts the top frame of an extension page opened in a tab like the popup', async () => {
    await expect(cloudBackupHandler.cloudBackupStatus?.({}, EXTENSION_TAB)).resolves.toMatchObject({ mode: 'unset' })
  })

  it('only the content script in the top frame of the console may send visit', async () => {
    for (const sender of [POPUP, CONSOLE_IFRAME, OTHER_PAGE, OTHER_EXTENSION]) {
      await expect(
        cloudBackupHandler.cloudBackupVisit?.({ project: 'p1', account: 'a@example.com' }, sender),
      ).rejects.toMatchObject({ detail: 'bad sender' })
    }

    await expect(
      cloudBackupHandler.cloudBackupVisit?.({ project: 'p1', account: 'A@Example.com ' }, CONSOLE),
    ).resolves.toEqual({ recorded: false, pull: null, signInNeeded: true })
    expect((await readCloudBackupState()).console.projects).toEqual({ p1: 'a@example.com' })
  })

  it('only the content script in the top frame of the console may send the pull confirmation (cloudBackupPulled) too; throws when malformed', async () => {
    const pulled = { project: 'p1', account: 'a@example.com', ids: ['q1'] }

    for (const sender of [POPUP, EXTENSION_TAB, CONSOLE_IFRAME, OTHER_PAGE, OTHER_EXTENSION]) {
      await expect(cloudBackupHandler.cloudBackupPulled?.(pulled, sender)).rejects.toMatchObject({
        detail: 'bad sender',
      })
    }

    for (const ids of [
      undefined,
      'q1',
      [''],
      [1],
      ['x'.repeat(201)],
      Array.from({ length: 10_001 }, (_, i) => `q${i}`),
    ]) {
      await expect(cloudBackupHandler.cloudBackupPulled?.({ ...pulled, ids }, CONSOLE)).rejects.toMatchObject({
        code: 'google_api_invalid_request',
      })
    }

    // Nothing is recorded for an account that is not enabled.
    await expect(cloudBackupHandler.cloudBackupPulled?.(pulled, CONSOLE)).resolves.toEqual({ recorded: false })
  })

  it('only the content script in the top frame of the console may send allow (cloudBackupAllow) too; the window only opens after that check', async () => {
    const allow = { account: 'a@example.com', from: 'quick_queries' }

    for (const sender of [POPUP, EXTENSION_TAB, CONSOLE_IFRAME, OTHER_PAGE, OTHER_EXTENSION]) {
      await expect(cloudBackupHandler.cloudBackupAllow?.(allow, sender)).rejects.toMatchObject({ detail: 'bad sender' })
    }

    for (const bad of [{ from: 'quick_queries' }, { ...allow, from: 'popup' }, { ...allow, from: 'nope' }]) {
      await expect(cloudBackupHandler.cloudBackupAllow?.(bad, CONSOLE)).rejects.toMatchObject({
        code: 'google_api_invalid_request',
      })
    }

    expect(cloud.flows).toHaveLength(0)

    cloud.interactive.push({ email: 'a@example.com', sub: 'sub-a' })
    await expect(cloudBackupHandler.cloudBackupAllow?.(allow, CONSOLE)).resolves.toEqual({ enabled: true })
    expect(cloud.flows.at(-1)?.interactive).toBe(true)
    expect(cloud.flows.at(-1)?.url.searchParams.get('login_hint')).toBe('a@example.com')
  })

  it('the sign-in row in the box for the fields to show in the Panel view list (`list_fields`, 2026-12-10) sends allow too', async () => {
    cloud.interactive.push({ email: 'a@example.com', sub: 'sub-a' })

    await expect(
      cloudBackupHandler.cloudBackupAllow?.({ account: 'a@example.com', from: 'list_fields' }, CONSOLE),
    ).resolves.toEqual({ enabled: true })
  })

  it('the sign-in row in the box for the columns to show in the Authentication user table (`auth_columns`, 2026-12-10) sends allow too', async () => {
    cloud.interactive.push({ email: 'a@example.com', sub: 'sub-a' })

    await expect(
      cloudBackupHandler.cloudBackupAllow?.({ account: 'a@example.com', from: 'auth_columns' }, CONSOLE),
    ).resolves.toEqual({ enabled: true })
  })

  it('the status read of the popup carries no token', async () => {
    cloud.interactive.push({ email: 'a@example.com', sub: 'sub-a' })
    const status = await cloudBackupHandler.cloudBackupEnable?.({}, POPUP)

    expect(status.mode).toBe('on')
    expect(JSON.stringify(status)).not.toMatch(/eyJ/)
    expect(JSON.stringify(await cloudBackupHandler.cloudBackupStatus?.({}, POPUP))).not.toMatch(/eyJ/)
  })
})
