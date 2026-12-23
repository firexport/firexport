/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { showCloudBackupToast } from '../entrypoints/app.content/cloudBackupToast'
import {
  consoleProjectOf,
  isFirestorePage,
  sendCloudBackupVisit,
  watchCloudSaveSignIn,
} from '../entrypoints/app.content/cloudBackupVisit'
import { allowCloudSave, cloudSaveConsent } from '../entrypoints/app.content/cloudSaveConsent'
import { CLOUD_BACKUP_KEY, requestCloudBackup } from '../utils/cloudBackup'
import { getMessages } from '../utils/i18n/current'
import { QUICK_QUERIES_KEY } from '../utils/quickQuery'

// The console side of the cloud save visit (2026-11-03, app.content/cloudBackupVisit.ts). When the background's answer
// carries `pull`, it adds the items locally, reports the added `id`s and shows one toast. The background is replaced
// (cloudBackup.engine.test.ts covers the engine). Since 2026-11-04 (on by default) it keeps the `consentNeeded` of the
// response (`signInNeeded` since 2026-11-06) in the store of the sign-in row (cloudSaveConsent.ts), and sends the visit
// again after a sign-in.

vi.mock('../utils/cloudBackup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/cloudBackup')>()),
  hasCloudBackup: () => true,
  requestCloudBackup: vi.fn(),
}))
vi.mock('../entrypoints/app.content/cloudBackupToast', () => ({ showCloudBackupToast: vi.fn(async () => {}) }))
vi.mock('../entrypoints/app.content/firestore/identity', () => ({ readAccountUserId: () => 'a@example.com' }))

const ACCOUNT = 'a@example.com'
const q = (id: string, project: string) => ({ id, project, database: '(default)', name: id, filters: [], sorts: [] })
const firestoreUrl = (project: string) =>
  new URL(`https://console.firebase.google.com/u/1/project/${project}/firestore/databases/-default-/data`)

beforeEach(() => {
  vi.mocked(requestCloudBackup).mockReset()
  vi.mocked(showCloudBackupToast).mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Sets the answer to the visit, sends it, and waits until the console side is done. */
async function visit(project: string, pull: unknown, signInNeeded = false) {
  vi.mocked(requestCloudBackup).mockImplementation(async (type) =>
    type === 'cloudBackupVisit'
      ? ({ recorded: false, pull, signInNeeded } as any)
      : type === 'cloudBackupAllow'
        ? ({ enabled: true } as any)
        : ({ recorded: true } as any),
  )
  sendCloudBackupVisit(firestoreUrl(project))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('console URL', () => {
  it('the project and whether it is a Firestore screen, including the multi-account prefix (/u/1/)', () => {
    expect(consoleProjectOf(firestoreUrl('demo-project'))).toBe('demo-project')
    expect(isFirestorePage(firestoreUrl('demo-project'))).toBe(true)

    const overview = new URL('https://console.firebase.google.com/project/demo-project/overview')
    expect(consoleProjectOf(overview)).toBe('demo-project')
    expect(isFirestorePage(overview)).toBe(false)

    expect(consoleProjectOf(new URL('https://console.firebase.google.com/'))).toBeNull()
    expect(consoleProjectOf(new URL('https://console.firebase.google.com/project/a%2Fb/overview'))).toBeNull()
  })
})

describe('pull', () => {
  it('says so when it is a Firestore screen', async () => {
    await visit('visit-flag', null)

    expect(requestCloudBackup).toHaveBeenCalledWith('cloudBackupVisit', {
      project: 'visit-flag',
      account: ACCOUNT,
      firestore: true,
    })
    expect(showCloudBackupToast).not.toHaveBeenCalled()
  })

  it('adds the pulled items locally, reports their ids, and shows the number added in a toast', async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [q('q1', 'pull-a')] })

    await visit('pull-a', {
      account: ACCOUNT,
      project: 'pull-a',
      items: [q('q1', 'pull-a'), q('q2', 'pull-a')],
      started: null,
    })

    expect((await fakeBrowser.storage.local.get(QUICK_QUERIES_KEY))[QUICK_QUERIES_KEY]).toEqual([
      q('q1', 'pull-a'),
      q('q2', 'pull-a'),
    ])
    // It reports the ids of all received items: q1, which already existed, is also something "this install knows", so
    // it goes into sentIds.
    expect(requestCloudBackup).toHaveBeenCalledWith('cloudBackupPulled', {
      project: 'pull-a',
      account: ACCOUNT,
      ids: ['q1', 'q2'],
    })
    expect(showCloudBackupToast).toHaveBeenCalledWith(getMessages().cloudBackup.restored(1))
  })

  it('says so when it turned on by itself: that it restored, or that it saves from now on if newly created, plus the number when items were added', async () => {
    await visit('pull-b', { account: ACCOUNT, project: 'pull-b', items: [], started: 'restored' })
    expect(showCloudBackupToast).toHaveBeenLastCalledWith(getMessages().cloudBackup.turnedOn)
    expect(requestCloudBackup).not.toHaveBeenCalledWith('cloudBackupPulled', expect.anything())

    await visit('pull-c', { account: ACCOUNT, project: 'pull-c', items: [q('q3', 'pull-c')], started: 'restored' })
    expect(showCloudBackupToast).toHaveBeenLastCalledWith(getMessages().cloudBackup.restoredAndOn(1))

    await visit('pull-e', { account: ACCOUNT, project: 'pull-e', items: [], started: 'created' })
    expect(showCloudBackupToast).toHaveBeenLastCalledWith(getMessages().cloudBackup.startedSaving)
  })

  it('only reports, without a toast, when nothing was added (another tab added it first)', async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [q('q4', 'pull-d')] })

    await visit('pull-d', { account: ACCOUNT, project: 'pull-d', items: [q('q4', 'pull-d')], started: null })

    expect(requestCloudBackup).toHaveBeenCalledWith('cloudBackupPulled', {
      project: 'pull-d',
      account: ACCOUNT,
      ids: ['q4'],
    })
    expect(showCloudBackupToast).not.toHaveBeenCalled()
  })
})

describe('sign-in row: on by default since 2026-11-04, always when not signed in since 2026-11-06', () => {
  it('records signInNeeded of the visit with the account of the tab; after a sign-in it clears the row and sends the visit again', async () => {
    await visit('consent-a', null, true)
    expect(cloudSaveConsent()).toEqual({ account: ACCOUNT, needed: true })

    // The visit after turning on answers that no permission is needed (the background turned on that account).
    vi.mocked(requestCloudBackup).mockClear()
    vi.mocked(requestCloudBackup).mockImplementation(async (type) =>
      type === 'cloudBackupAllow'
        ? ({ enabled: true } as any)
        : ({ recorded: false, pull: null, signInNeeded: false } as any),
    )
    // The resent visit reads the `location` of this tab.
    ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
      firestoreUrl('consent-a').href,
    )
    expect(await allowCloudSave('quick_queries')).toBe(true)

    expect(requestCloudBackup).toHaveBeenCalledWith('cloudBackupAllow', { account: ACCOUNT, from: 'quick_queries' })
    expect(cloudSaveConsent()).toEqual({ account: ACCOUNT, needed: false })
    // It is sent again even in the same place of the same tab, so that the project is pulled right away with the
    // account that was turned on.
    expect(requestCloudBackup).toHaveBeenCalledWith('cloudBackupVisit', expect.objectContaining({ account: ACCOUNT }))
  })

  it('updates the row without a visit when sign-in or sign-out happens elsewhere (write feature dialog, popup, another tab)', async () => {
    const stop = watchCloudSaveSignIn()
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

    await visit('watch-a', null, true)
    expect(cloudSaveConsent()).toEqual({ account: ACCOUNT, needed: true })
    vi.mocked(requestCloudBackup).mockClear()

    await fakeBrowser.storage.local.set({ [CLOUD_BACKUP_KEY]: { schema: 1, mode: 'on', accounts: [ACCOUNT] } })
    await tick()
    expect(cloudSaveConsent()).toEqual({ account: ACCOUNT, needed: false })

    // A change of another account, or the change on every upload, leaves it as is.
    await fakeBrowser.storage.local.set({
      [CLOUD_BACKUP_KEY]: { schema: 1, mode: 'on', accounts: [ACCOUNT, 'b@example.com'] },
    })
    await tick()
    expect(cloudSaveConsent()).toEqual({ account: ACCOUNT, needed: false })

    await fakeBrowser.storage.local.set({ [CLOUD_BACKUP_KEY]: { schema: 1, mode: 'on', accounts: ['b@example.com'] } })
    await tick()
    expect(cloudSaveConsent()).toEqual({ account: ACCOUNT, needed: true })
    expect(requestCloudBackup).not.toHaveBeenCalled()

    stop()
  })
})
