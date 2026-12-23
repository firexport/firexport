import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { track } from '../entrypoints/background/analytics/track'
import {
  enableCloudBackup,
  getCloudBackupStatus,
  handleConsoleVisit,
  onCloudBackupInstalled,
  onGoogleDisconnected,
  onGoogleSignedIn,
  readCloudBackupState,
  recordConsoleVisit,
  recordPulled,
  requestCloudPurgeExcept,
  syncCloudBackup,
} from '../entrypoints/background/cloudBackup/engine'
import { BACKUP_TOKENS_KEY } from '../entrypoints/background/google/firebaseAuth'
import { GOOGLE_TOKENS_KEY } from '../entrypoints/background/google/oauth'
import { CLOUD_BACKUP_KEY, projectKeyOf } from '../utils/cloudBackup'
import { GOOGLE_ACCOUNTS_KEY } from '../utils/googleApi'
import { mergeQuickQueries } from '../utils/quickQuery'
import { docValue, installFakeCloud, jwt, seedDoc } from './helpers/fakeCloudBackup'
import type { FakeCloud, GoogleUser } from './helpers/fakeCloudBackup'

// The cloud save engine (2026-11-03, entrypoints/background/cloudBackup/engine.ts). It runs one install, or two in
// turn, on top of a fake Google, Firebase and Firestore (test/helpers/fakeCloudBackup.ts). The second install is
// imitated by swapping storage (the remote stays the same). The silent probe of a new install, pulling, 'load previous
// backup' and the analytics event `cloud_backup`, all of the same day, are covered here too. For analytics, `track` is
// replaced and only what it received is checked.

vi.mock('../entrypoints/background/analytics/track', () => ({ track: vi.fn(async () => true) }))

const A: GoogleUser = { email: 'a@example.com', sub: 'sub-a', name: '에이' }
const B: GoogleUser = { email: 'b@example.com', sub: 'sub-b' }

const SETTINGS = `backups/${A.email}`
const P1 = `backups/${A.email}/projects/p1`

const q = (id: string, project = 'p1', extra: Record<string, unknown> = {}) => ({
  id,
  project,
  database: '(default)',
  name: id,
  filters: [],
  sorts: [],
  createdAt: 1,
  ...extra,
})

let cloud: FakeCloud

beforeEach(() => {
  vi.stubEnv('BROWSER', 'chrome')
  vi.mocked(track).mockClear()
  cloud = installFakeCloud()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Takes a snapshot of the current install's storage. */
async function snapshot() {
  return {
    local: await fakeBrowser.storage.local.get(null),
    session: await fakeBrowser.storage.session.get(null),
  }
}

/** Switches to another install: only storage is swapped, the remote (cloud) stays the same. */
async function switchTo(install: { local: Record<string, unknown>; session: Record<string, unknown> } | null) {
  await fakeBrowser.storage.local.clear()
  await fakeBrowser.storage.session.clear()

  if (install) {
    await fakeBrowser.storage.local.set(install.local)
    await fakeBrowser.storage.session.set(install.session)
  }
}

async function enableAs(user: GoogleUser) {
  cloud.interactive.push(user)
  return enableCloudBackup()
}

/** The analytics events sent: the properties of `cloud_backup`. */
function reported(): Record<string, unknown>[] {
  return vi.mocked(track).mock.calls.map(([event, props]) => ({ event, ...props }))
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

describe('enable', () => {
  it('creates the settings document first, even for the default settings (all six missing)', async () => {
    const status = await enableAs(A)

    expect(status.mode).toBe('on')
    expect(status.accounts.map((item) => item.account)).toEqual([A.email])
    expect(docValue(cloud, SETTINGS, 'settings')).toEqual({
      exportOptions: null,
      queryExplainView: null,
      readMeterTabHidden: null,
      displayOptions: null,
      panelListFields: null,
      authUsersTable: null,
    })
    expect(cloud.docs.get(SETTINGS)?.fields.owner).toEqual({ stringValue: A.sub })
    // The only window is the one from the user pressing enable.
    expect(cloud.flows.filter((flow) => flow.interactive)).toHaveLength(1)
    // INFO: since 2026-11-06 the connection flow provides the identity (oauth.ts). The sign-in window uses
    // `token id_token` and includes all scopes already granted.
    expect(cloud.flows[0]?.url.searchParams.get('response_type')).toBe('token id_token')
    expect(cloud.flows[0]?.url.searchParams.get('scope')).toBe('openid email profile')
    expect(cloud.flows[0]?.url.searchParams.get('include_granted_scopes')).toBe('true')
  })

  it('pulls the remote settings per key: for keys that exist locally the local one wins', async () => {
    seedDoc(cloud, SETTINGS, {
      owner: A.sub,
      field: 'settings',
      value: {
        exportOptions: { flattenCsv: true, future: 'kept' },
        queryExplainView: 'split',
        readMeterTabHidden: true,
        displayOptions: { popupTheme: 'dark', hideLogo: true },
      },
    })
    await fakeBrowser.storage.local.set({ queryExplainView: 'visual' })

    await enableAs(A)

    const local = await fakeBrowser.storage.local.get(null)
    expect(local.exportOptions).toEqual({ flattenCsv: true, future: 'kept' })
    expect(local.queryExplainView).toBe('visual')
    expect(local.readMeterTabHidden).toBe(true)
    expect(local.displayOptions).toEqual({ popupTheme: 'dark', hideLogo: true })
    expect(docValue(cloud, SETTINGS, 'settings')).toEqual({
      exportOptions: { flattenCsv: true, future: 'kept' },
      queryExplainView: 'visual',
      readMeterTabHidden: true,
      displayOptions: { popupTheme: 'dark', hideLogo: true },
      panelListFields: null,
      authUsersTable: null,
    })
  })

  it('enabling clears the disabledAt left by a device that turned it off', async () => {
    seedDoc(cloud, SETTINGS, { owner: A.sub, field: 'settings', value: {}, disabled: true })

    await enableAs(A)

    expect(cloud.docs.get(SETTINGS)?.fields.disabledAt).toBeUndefined()
  })

  it('does not read the documents of a different person at the same address (another owner) and overwrites them', async () => {
    seedDoc(cloud, SETTINGS, { owner: 'someone-before', field: 'settings', value: { exportOptions: { secret: 1 } } })

    await enableAs(A)

    expect((await fakeBrowser.storage.local.get('exportOptions')).exportOptions).toBeUndefined()
    expect(cloud.docs.get(SETTINGS)?.fields.owner).toEqual({ stringValue: A.sub })
  })

  it('closing the window gives consent_cancelled and nothing is enabled', async () => {
    await expect(enableCloudBackup()).rejects.toMatchObject({ code: 'google_api_consent_cancelled' })
    expect((await readCloudBackupState()).mode).not.toBe('on')
  })

  it('after signing in, the account is in the connection list (googleOAuthAccounts) too; the token text is not in storage.local (2026-11-06)', async () => {
    await enableAs(A)
    await recordConsoleVisit('p1', A.email)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await syncCloudBackup()

    const local = await fakeBrowser.storage.local.get(null)
    const session = (await fakeBrowser.storage.session.get(BACKUP_TOKENS_KEY))[BACKUP_TOKENS_KEY] as Record<string, any>
    const idToken = session[A.email].idToken as string
    const accessToken = ((await fakeBrowser.storage.session.get(GOOGLE_TOKENS_KEY))[GOOGLE_TOKENS_KEY] as any)[A.email]
      .accessToken as string

    expect(local[GOOGLE_ACCOUNTS_KEY]).toEqual({ [A.email]: { scopes: ['openid', 'email', 'profile'] } })
    expect(JSON.stringify(local)).not.toContain(idToken)
    expect(JSON.stringify(local)).not.toContain(accessToken)
    expect(JSON.stringify(local)).not.toContain('refresh-secret')
    expect(JSON.stringify(session)).not.toContain('refresh-secret')
  })
})

describe('upload', () => {
  beforeEach(async () => {
    await enableAs(A)
  })

  it('uploads only projects of the account the console reported; unknown projects wait', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2', 'p2')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
    expect(cloud.docs.has(`backups/${A.email}/projects/p2`)).toBe(false)

    const status = await getCloudBackupStatus()
    expect(status.waitingForConsole).toBe(1)
    expect(status.accounts[0]).toMatchObject({ projects: 1, pending: false })
  })

  it('does not use another account to upload the projects of a console account that is not enabled', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1', 'work')] })
    await recordConsoleVisit('work', B.email)
    await syncCloudBackup()

    expect([...cloud.docs.keys()].some((path) => path.includes('/projects/work'))).toBe(false)
    expect((await getCloudBackupStatus()).otherAccounts).toEqual([{ account: B.email, projects: 1 }])
  })

  it('uploads unknown fields and items exactly as stored', async () => {
    const odd = { ...q('q1'), futureField: { x: 1 } }
    await fakeBrowser.storage.local.set({ quickQueries: [odd] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([odd])
  })

  it('does not write again when the hash is the same', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    const commits = cloud.commits.length

    await syncCloudBackup()

    expect(cloud.commits.length).toBe(commits)
  })

  it('does not create a document for an empty project', async () => {
    await recordConsoleVisit('empty', A.email)
    await syncCloudBackup()

    expect([...cloud.docs.keys()].some((path) => path.endsWith('/projects/empty'))).toBe(false)
  })

  it('two devices: the remote is the union, and a deletion only takes out what the deleting device had sent', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    const laptop = await snapshot()

    // Desktop: a new install. It creates q3 and enables (window). It opens the same project.
    await switchTo(null)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q3')] })
    await enableAs(A)
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q3'), q('q1'), q('q2')])
    const desktop = await snapshot()

    // The laptop deletes q1. The laptop had sent it, so it leaves the remote. q3 is unknown to the laptop, so it stays.
    await switchTo(laptop)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q2')] })
    await syncCloudBackup()
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q2'), q('q3')])

    // Just renaming on the desktop does not make the laptop's q2 disappear (it would have under "the last device
    // overwrites" of the first version).
    await switchTo(desktop)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q3', 'p1', { name: 'renamed' })] })
    await syncCloudBackup()
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q3', 'p1', { name: 'renamed' }), q('q2')])
  })

  it('deleting all local quick queries of a synced project takes what this install sent out of the remote', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    await fakeBrowser.storage.local.set({ quickQueries: [] })
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([])
  })

  it('reads again and merges when another device writes in between (updateTime mismatch)', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    // Another device adds q9 after this install reads and before it writes.
    let raced = false
    cloud.intercept = (url, init) => {
      if (!raced && init.method === 'POST' && url.pathname.endsWith(':commit')) {
        raced = true
        const doc = cloud.docs.get(P1)
        if (doc) {
          cloud.docs.set(P1, {
            fields: { ...doc.fields, quickQueries: { stringValue: JSON.stringify([q('q1'), q('q9')]) } },
            updateTime: '2026-12-01T00:00:00.000Z',
          })
        }
      }
      return null
    }
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2')] })
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1'), q('q2'), q('q9')])
  })

  it('overwrites the settings as a whole (those of the device that changed them last)', async () => {
    await fakeBrowser.storage.local.set({ queryExplainView: 'split' })
    await syncCloudBackup()

    expect(docValue(cloud, SETTINGS, 'settings')).toMatchObject({ queryExplainView: 'split' })
  })

  it('does not touch a project document made by a newer version (schema 2)', async () => {
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('future')], schema: 2 })
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('future')])
    expect((await readCloudBackupState()).issues[A.email]?.code).toBe('schema_newer')
  })
})

describe('a free user who changed the active project: removes all remote quick queries outside the new active project (2026-11-20, 2026-12-13)', () => {
  // background/google/projectSwitch.ts deletes the local quick queries of other projects and then hands over with
  // `requestCloudPurgeExcept` (since 2026-11-20 they are deleted remotely too, and since 2026-12-13 those of all other
  // projects are deleted both locally and remotely). For every enabled account, the documents of
  // `backups/{account}/projects/*` outside the project to keep are removed. Unlike an ordinary upload, which only takes
  // out what this install sent, this includes what other devices uploaded and projects this install never synced (it
  // reads the remote list).
  const B_P1 = `backups/${B.email}/projects/p1`
  const P2 = `backups/${A.email}/projects/p2`
  const P3 = `backups/${A.email}/projects/p3`
  const failRunQuery = (url: URL, init: RequestInit) =>
    init.method === 'POST' && url.pathname.endsWith(':runQuery')
      ? new Response(JSON.stringify([{ error: { code: 503, status: 'UNAVAILABLE', message: 'down' } }]), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      : null

  beforeEach(async () => {
    await enableAs(A)
  })

  it('deletes every document outside the project to keep from the remote of all enabled accounts, including projects other devices uploaded; the settings document and the kept project are unaffected', async () => {
    await enableAs(B)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2', 'p2')] })
    await recordConsoleVisit('p1', A.email)
    await recordConsoleVisit('p2', A.email)
    await syncCloudBackup()
    // Another device uploaded q9 to p1 of A and q7 to p3, which this install never synced, and another device opened
    // with B uploaded p1 too.
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1'), q('q9')] })
    seedDoc(cloud, P3, { owner: A.sub, field: 'quickQueries', value: [q('q7', 'p3')] })
    seedDoc(cloud, B_P1, { owner: B.sub, field: 'quickQueries', value: [q('q8')] })

    // Locally, projectSwitch.ts has already kept only what belongs to the project to keep (p2).
    await fakeBrowser.storage.local.set({ quickQueries: [q('q2', 'p2')] })
    await requestCloudPurgeExcept('p2')

    expect((await readCloudBackupState()).purgeExcept).toEqual({ [A.email]: 'p2', [B.email]: 'p2' })

    await syncCloudBackup()

    expect(cloud.docs.has(P1)).toBe(false)
    expect(cloud.docs.has(P3)).toBe(false)
    expect(cloud.docs.has(B_P1)).toBe(false)
    expect(docValue(cloud, P2, 'quickQueries')).toEqual([q('q2', 'p2')])
    expect(cloud.docs.has(SETTINGS)).toBe(true)
    expect(cloud.docs.has(`backups/${B.email}`)).toBe(true)

    const state = await readCloudBackupState()

    expect(state.purgeExcept).toBeUndefined()
    expect(state.projects[projectKeyOf(A.email, 'p1')]).toBeUndefined()
    expect(state.projects[projectKeyOf(A.email, 'p2')]).toBeDefined()
  })

  it('when it cannot delete (network), the mark stays and the next reconcile deletes', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    await fakeBrowser.storage.local.set({ quickQueries: [] })
    await requestCloudPurgeExcept('p2')

    cloud.intercept = failRunQuery
    await syncCloudBackup()

    expect(cloud.docs.has(P1)).toBe(true)
    expect((await readCloudBackupState()).purgeExcept).toEqual({ [A.email]: 'p2' })

    cloud.intercept = null
    await syncCloudBackup()

    expect(cloud.docs.has(P1)).toBe(false)
    expect((await readCloudBackupState()).purgeExcept).toBeUndefined()
  })

  it('does not pull a project that is due for deletion before deleting it; the project to keep is pulled', async () => {
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1')] })
    seedDoc(cloud, P2, { owner: A.sub, field: 'quickQueries', value: [q('q2', 'p2')] })
    await requestCloudPurgeExcept('p2')

    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
    expect((await readCloudBackupState()).projects[projectKeyOf(A.email, 'p1')]).toBeUndefined()
    expect((await handleConsoleVisit('p2', A.email, true)).pull?.items).toEqual([q('q2', 'p2')])
  })

  it('the later request wins: when the project to keep changes, the one that was to be kept before is deleted too', async () => {
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1')] })
    seedDoc(cloud, P2, { owner: A.sub, field: 'quickQueries', value: [q('q2', 'p2')] })
    await requestCloudPurgeExcept('p1')
    await requestCloudPurgeExcept('p2')

    expect((await readCloudBackupState()).purgeExcept).toEqual({ [A.email]: 'p2' })

    await syncCloudBackup()

    expect(cloud.docs.has(P1)).toBe(false)
    expect(cloud.docs.has(P2)).toBe(true)
  })

  it('uploads quick queries created in that project after the deletion as usual', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    await fakeBrowser.storage.local.set({ quickQueries: [] })
    await requestCloudPurgeExcept('p2')
    await syncCloudBackup()

    expect(cloud.docs.has(P1)).toBe(false)

    await fakeBrowser.storage.local.set({ quickQueries: [q('q3')] })
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q3')])
  })

  it('a `purge` that the previous version recorded but could not carry out (2026-11-20) is finished by the reconcile', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2', 'p2')] })
    await recordConsoleVisit('p1', A.email)
    await recordConsoleVisit('p2', A.email)
    await syncCloudBackup()
    await fakeBrowser.storage.local.set({
      quickQueries: [q('q2', 'p2')],
      [CLOUD_BACKUP_KEY]: { ...(await readCloudBackupState()), purge: { [A.email]: ['p1'] } },
    })
    await syncCloudBackup()

    expect(cloud.docs.has(P1)).toBe(false)
    expect(docValue(cloud, P2, 'quickQueries')).toEqual([q('q2', 'p2')])
    expect((await readCloudBackupState()).purge).toBeUndefined()
  })

  it('records nothing without an enabled account', async () => {
    await onGoogleDisconnected(A.email)
    await requestCloudPurgeExcept('p2')

    expect((await readCloudBackupState()).purgeExcept).toBeUndefined()
  })
})

describe('pause', () => {
  beforeEach(async () => {
    await enableAs(A)
    await recordConsoleVisit('p1', A.email)
  })

  it('signing out on another computer (no consent) removes the account from this install too; signing in resumes it (2026-11-06)', async () => {
    cloud.consented.delete(A.email)
    await fakeBrowser.storage.session.clear()
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await syncCloudBackup()

    const state = await readCloudBackupState()
    expect(state.accounts).toEqual([])
    expect(state.mode).toBe('unset')
    expect(state.issues).toEqual({})
    expect((await fakeBrowser.storage.local.get(GOOGLE_ACCOUNTS_KEY))[GOOGLE_ACCOUNTS_KEY]).toEqual({})
    expect(cloud.docs.has(P1)).toBe(false)
    expect(reported()).toContainEqual({
      event: 'cloud_backup',
      outcome: 'signed_out_elsewhere',
      failure_reason: 'revoked',
    })

    cloud.interactive.push(A)
    await enableCloudBackup(A.email)

    expect((await readCloudBackupState()).accounts).toEqual([A.email])
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
  })

  it('a silent flow that ends without an answer is a temporary failure: it tries again at the next trigger', async () => {
    await fakeBrowser.storage.session.clear()
    cloud.silentUnreachable = true
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await syncCloudBackup()

    expect((await readCloudBackupState()).issues[A.email]?.code).toBe('unreachable')

    cloud.silentUnreachable = false
    await syncCloudBackup()

    expect((await readCloudBackupState()).issues[A.email]).toBeUndefined()
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
  })

  it('signing out (after googleDisconnect) removes the account from this install; the remote stays and disabledAt is not written', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await syncCloudBackup()

    await onGoogleDisconnected(A.email)

    expect((await fakeBrowser.storage.session.get(BACKUP_TOKENS_KEY))[BACKUP_TOKENS_KEY]).toEqual({})
    const state = await readCloudBackupState()
    expect(state.accounts).toEqual([])
    expect(state.mode).toBe('unset')
    expect(state.settings).toEqual({})
    expect(state.projects).toEqual({})
    expect(state.issues).toEqual({})
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
    expect(cloud.docs.get(SETTINGS)?.fields.disabledAt).toBeUndefined()
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'signed_out' })
  })
})

describe('when the remote was deleted: by the deletion of an old build or by the operator (2026-11-06)', () => {
  it('an enabled device does not bring the documents back but signs the account out: it revokes the Google consent', async () => {
    await enableAs(A)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2', 'p2')] })
    await recordConsoleVisit('p1', A.email)
    await recordConsoleVisit('p2', A.email)
    await syncCloudBackup()

    for (const path of [...cloud.docs.keys()]) {
      cloud.docs.delete(path)
    }

    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2', 'p2'), q('q3')] })
    await syncCloudBackup()

    const state = await readCloudBackupState()
    expect(state.accounts).toEqual([])
    expect(state.mode).toBe('unset')
    expect(state.issues[A.email]?.code).toBe('deleted_elsewhere')
    expect(cloud.docs.size).toBe(0)
    expect(cloud.revoked).toEqual([A.email])
    expect((await fakeBrowser.storage.local.get(GOOGLE_ACCOUNTS_KEY))[GOOGLE_ACCOUNTS_KEY]).toEqual({})
    expect(reported()).toContainEqual({
      event: 'cloud_backup',
      outcome: 'signed_out_elsewhere',
      failure_reason: 'deleted_elsewhere',
    })
  })
})

describe('signing in from the dialog of a writing feature (onGoogleSignedIn, 2026-11-06)', () => {
  it('the window is already done: enables right away with the identity received and opens no further window', async () => {
    const identity = {
      idToken: jwt({ email: A.email, email_verified: true, sub: A.sub, aud: 'ours' }),
      email: A.email,
      name: null,
    }

    await onGoogleSignedIn(identity, 'feature')

    expect((await readCloudBackupState()).accounts).toEqual([A.email])
    expect(cloud.flows).toHaveLength(0)
    expect(cloud.docs.has(SETTINGS)).toBe(true)
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'enabled', from: 'feature' })
  })

  it('the account counts as signed in even when the Firebase sign-in fails: only a pause is left and nothing is thrown', async () => {
    // INFO: the user gave consent in the window, so the silent sign-in of the reconcile that follows works.
    cloud.consented.set(A.email, A)
    const identity = {
      idToken: jwt({ email: A.email, email_verified: true, sub: A.sub, aud: 'ours' }),
      email: A.email,
      name: null,
    }
    cloud.intercept = (url) =>
      url.href.includes('accounts:signInWithIdp')
        ? new Response(JSON.stringify({ error: { code: 503, message: 'UNAVAILABLE' } }), { status: 503 })
        : null

    await onGoogleSignedIn(identity, 'feature')

    // The failure is reported and the account stays signed in. The reconcile that follows signs in again silently and
    // syncs the settings document.
    expect(reported()).toContainEqual({
      event: 'cloud_backup',
      outcome: 'failed',
      failure_reason: 'unreachable',
      from: 'feature',
    })
    const state = await readCloudBackupState()
    expect(state.accounts).toEqual([A.email])
    expect(state.issues[A.email]).toBeUndefined()
    expect(cloud.docs.has(SETTINGS)).toBe(true)
    expect(cloud.flows.every((flow) => !flow.interactive)).toBe(true)
  })

  it('an account for which auto-enable had not found a consent mark is saved after signing in too', async () => {
    await handleConsoleVisit('p1', A.email, true)
    expect((await readCloudBackupState()).probed[A.email]?.result).toBe('no_consent')
    const identity = {
      idToken: jwt({ email: A.email, email_verified: true, sub: A.sub, aud: 'ours' }),
      email: A.email,
      name: null,
    }

    await onGoogleSignedIn(identity, 'feature')

    const state = await readCloudBackupState()
    expect(state.accounts).toEqual([A.email])
    expect(state.probed).toEqual({})
  })
})

describe('install and visit', () => {
  it("an update removes an account paused with the 'reconnect' of an old build as signed out (2026-11-06 migration)", async () => {
    await fakeBrowser.storage.local.set({
      [CLOUD_BACKUP_KEY]: {
        schema: 1,
        mode: 'on',
        accounts: [A.email, B.email],
        console: { account: A.email, projects: { p1: A.email } },
        issues: { [A.email]: { code: 'reconnect', at: 1 } },
      },
    })

    await onCloudBackupInstalled('update')

    const state = await readCloudBackupState()
    expect(state.accounts).toEqual([B.email])
    expect(state.issues).toEqual({})
    expect(state.mode).toBe('on')
  })

  it('an install creates no state (missing means unset, on by default); an update only releases the new-version pause', async () => {
    await onCloudBackupInstalled('install')
    expect((await fakeBrowser.storage.local.get(CLOUD_BACKUP_KEY))[CLOUD_BACKUP_KEY]).toBeUndefined()
    expect((await readCloudBackupState()).mode).toBe('unset')

    await fakeBrowser.storage.local.set({
      [CLOUD_BACKUP_KEY]: { schema: 1, mode: 'probe', issues: { [A.email]: { code: 'schema_newer', at: 1 } } },
    })
    await onCloudBackupInstalled('update')
    const state = await readCloudBackupState()
    expect(state.mode).toBe('unset')
    expect(state.issues).toEqual({})
  })

  it('visit records the console account even when it is off, and throws when malformed', async () => {
    expect(await recordConsoleVisit('p1', A.email)).toBe(false)
    expect((await readCloudBackupState()).console).toEqual({ account: A.email, projects: { p1: A.email } })

    await expect(recordConsoleVisit('bad/project', A.email)).rejects.toMatchObject({
      code: 'google_api_invalid_request',
    })
    await expect(recordConsoleVisit('p1', 'Not-Lowercase@Example.com')).rejects.toMatchObject({
      code: 'google_api_invalid_request',
    })
  })
})

// ── Auto-enable · pull · analytics events ─────────────────────────────────────────────────────────────────────────

describe('on by default: auto-enable (2026-11-04)', () => {
  // INFO: once the engine has probed an email, it does not probe it again for 10 minutes (kept in memory). Each test
  // moves the clock forward a year so that nothing from an earlier test gets in the way (a single test moves it by up
  // to two days).
  let clock = Date.UTC(2027, 0, 1)

  beforeEach(() => {
    clock += 365 * DAY
    vi.useFakeTimers({ toFake: ['Date'], now: clock })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms)

  it('when a backup was enabled on another device, enables silently and pulls the settings; on a Firestore screen it includes the quick queries too', async () => {
    cloud.consented.set(A.email, A)
    cloud.users.set(A.sub, A.email)
    seedDoc(cloud, SETTINGS, { owner: A.sub, field: 'settings', value: { queryExplainView: 'split' } })
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1'), q('q2')] })
    await fakeBrowser.storage.local.set({ quickQueries: [q('q3')] })

    const { pull, signInNeeded } = await handleConsoleVisit('p1', A.email, true)

    expect(signInNeeded).toBe(false)
    expect(pull).toEqual({ account: A.email, project: 'p1', items: [q('q1'), q('q2')], started: 'restored' })
    expect(cloud.flows.every((flow) => !flow.interactive)).toBe(true)
    expect(cloud.flows[0]?.url.searchParams.get('login_hint')).toBe(A.email)
    expect(cloud.flows[0]?.url.searchParams.get('prompt')).toBe('none')
    const state = await readCloudBackupState()
    expect(state.mode).toBe('on')
    expect(state.accounts).toEqual([A.email])
    expect((await fakeBrowser.storage.local.get('queryExplainView')).queryExplainView).toBe('split')

    // The console tab adds them inside the lock and reports back. The reconcile after that uploads the union.
    expect(await mergeQuickQueries(pull?.items ?? [])).toBe(2)
    expect(await recordPulled('p1', A.email, ['q1', 'q2'])).toBe(true)
    await syncCloudBackup()

    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q3'), q('q1'), q('q2')])
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'auto_restored' })
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'restored', scope: 'project', count: 2 })

    // A project that was pulled once is not included again.
    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
  })

  it('creates a new backup and enables it when an allowed account has none, also for an install that came by update (no state)', async () => {
    cloud.consented.set(A.email, A)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })

    const { pull, signInNeeded } = await handleConsoleVisit('p1', A.email, true)

    expect(signInNeeded).toBe(false)
    expect(pull).toEqual({ account: A.email, project: 'p1', items: [], started: 'created' })
    expect(cloud.flows.every((flow) => !flow.interactive)).toBe(true)
    expect((await readCloudBackupState()).mode).toBe('on')
    expect(docValue(cloud, SETTINGS, 'settings')).toEqual({
      exportOptions: null,
      queryExplainView: null,
      readMeterTabHidden: null,
      displayOptions: null,
      panelListFields: null,
      authUsersTable: null,
    })
    expect(cloud.users.has(A.sub)).toBe(true)

    await syncCloudBackup()
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'auto_created' })
  })

  it('an account that never allowed it does not reach Firebase and shows the sign-in row; it is not probed again within a day', async () => {
    const first = await handleConsoleVisit('p1', B.email, true)

    expect(first).toEqual({ recorded: false, pull: null, signInNeeded: true })
    expect(cloud.flows).toHaveLength(1)
    expect(cloud.signIns).toEqual([])
    expect((await getCloudBackupStatus()).signedOut).toEqual([B.email])
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'consent_needed' })

    advance(HOUR)
    expect((await handleConsoleVisit('p1', B.email, true)).signInNeeded).toBe(true)
    expect(cloud.flows).toHaveLength(1)

    advance(DAY)
    await handleConsoleVisit('p1', B.email, true)
    expect(cloud.flows).toHaveLength(2)
  })

  it('signing in (the sign-in row in the console) enables it and removes the row; analytics carry where it was enabled', async () => {
    await handleConsoleVisit('p1', B.email, true)
    expect((await getCloudBackupStatus()).signedOut).toEqual([B.email])

    cloud.interactive.push(B)
    const status = await enableCloudBackup(B.email, 'quick_queries')

    expect(status.mode).toBe('on')
    expect(status.signedOut).toEqual([])
    expect(cloud.flows.at(-1)?.url.searchParams.get('login_hint')).toBe(B.email)
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'enabled', from: 'quick_queries' })
    expect((await handleConsoleVisit('p1', B.email, true)).signInNeeded).toBe(false)
  })

  it("the 'Don’t save' (declined) of an old install is dropped on read: it probes again and the sign-in row appears ('Don’t save' was removed 2026-11-06)", async () => {
    await fakeBrowser.storage.local.set({
      [CLOUD_BACKUP_KEY]: {
        schema: 1,
        mode: 'unset',
        accounts: [],
        probed: { [B.email]: { result: 'declined', at: Date.now() } },
      },
    })

    expect((await readCloudBackupState()).probed).toEqual({})
    expect((await handleConsoleVisit('p1', B.email, true)).signInNeeded).toBe(true)
    expect(cloud.flows).toHaveLength(1)
    expect((await readCloudBackupState()).probed[B.email]?.result).toBe('no_consent')
  })

  it('on a browser where it is already enabled, enables another allowed console account when it meets one', async () => {
    cloud.consented.set(A.email, A)
    cloud.consented.set(B.email, B)
    await handleConsoleVisit('p1', A.email, false)
    advance(HOUR)
    await handleConsoleVisit('work', B.email, false)

    expect((await readCloudBackupState()).accounts).toEqual([A.email, B.email])
    expect(cloud.docs.has(`backups/${B.email}`)).toBe(true)
  })

  it('does not auto-enable a backup that was turned off on another device (disabledAt)', async () => {
    cloud.consented.set(A.email, A)
    cloud.users.set(A.sub, A.email)
    seedDoc(cloud, SETTINGS, { owner: A.sub, field: 'settings', value: {}, disabled: true })

    expect(await handleConsoleVisit('p1', A.email, true)).toEqual({ recorded: false, pull: null, signInNeeded: true })

    const status = await getCloudBackupStatus()
    expect(status.mode).toBe('unset')
    expect(status.signedOut).toEqual([A.email])
    expect(cloud.docs.get(SETTINGS)?.fields.disabledAt).toBeDefined()
  })

  it('does not auto-enable when an old build turned it off or deleted it in this browser (mode: off); the sign-in row appears, and signing in releases it', async () => {
    cloud.consented.set(A.email, A)
    await fakeBrowser.storage.local.set({
      [CLOUD_BACKUP_KEY]: {
        schema: 1,
        mode: 'off',
        accounts: [],
        console: { account: A.email, projects: { p1: A.email } },
      },
    })
    const flows = cloud.flows.length

    expect(await handleConsoleVisit('p1', A.email, true)).toEqual({ recorded: false, pull: null, signInNeeded: true })
    expect(await handleConsoleVisit('p2', B.email, true)).toEqual({ recorded: false, pull: null, signInNeeded: true })
    expect(cloud.flows).toHaveLength(flows)

    advance(DAY)
    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
    expect((await readCloudBackupState()).mode).toBe('off')

    await enableAs(A)
    expect((await readCloudBackupState()).mode).toBe('on')
  })

  it('does not record a temporary failure: no retry for 10 minutes, then it probes again', async () => {
    cloud.consented.set(A.email, A)
    cloud.silentUnreachable = true

    // Not signed in, so the sign-in row appears (whatever the reason).
    expect((await handleConsoleVisit('p1', A.email, false)).signInNeeded).toBe(true)
    expect((await readCloudBackupState()).probed).toEqual({})
    expect(reported()).toContainEqual({ event: 'cloud_backup', outcome: 'auto_error', failure_reason: 'unreachable' })

    advance(5 * 60_000)
    await handleConsoleVisit('p1', A.email, false)
    expect(cloud.flows).toHaveLength(1)

    cloud.silentUnreachable = false
    advance(6 * 60_000)
    const { pull } = await handleConsoleVisit('p1', A.email, false)

    expect(pull).toEqual({ account: A.email, project: 'p1', items: [], started: 'created' })
  })
})

describe('pull', () => {
  beforeEach(async () => {
    await enableAs(A)
  })

  it('only on a Firestore screen, only remote items that are neither local nor ever sent by this install, once per project', async () => {
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1'), q('q2')] })
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })

    expect((await handleConsoleVisit('p1', A.email, false)).pull).toBeNull()

    const { pull } = await handleConsoleVisit('p1', A.email, true)
    expect(pull).toEqual({ account: A.email, project: 'p1', items: [q('q2')], started: null })

    await recordPulled('p1', A.email, ['q2'])
    const record = (await readCloudBackupState()).projects[projectKeyOf(A.email, 'p1')]
    expect(record).toMatchObject({ pulled: true, sentIds: ['q2'] })

    // What another device adds later is not pulled: a pull happens once per project (after that, uploads do the
    // merging).
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1'), q('q2'), q('q9')] })
    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
  })

  it('does not bring back items that this install sent and then deleted', async () => {
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })

    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
    expect((await readCloudBackupState()).projects[projectKeyOf(A.email, 'p1')]?.pulled).toBe(true)

    await syncCloudBackup()
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
  })

  it('records a project that is not in the remote as pulled', async () => {
    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
    expect((await readCloudBackupState()).projects[projectKeyOf(A.email, 'p1')]?.pulled).toBe(true)
  })

  it('does not pull with an account that is not enabled or is paused', async () => {
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1')] })

    expect((await handleConsoleVisit('work', B.email, true)).pull).toBeNull()
    expect(await recordPulled('work', B.email, ['x'])).toBe(false)

    await onGoogleDisconnected(A.email)
    expect((await handleConsoleVisit('p1', A.email, true)).pull).toBeNull()
  })

  it('throws when the report is malformed', async () => {
    await expect(recordPulled('bad/project', A.email, [])).rejects.toMatchObject({
      code: 'google_api_invalid_request',
    })
  })
})

describe('the analytics event cloud_backup', () => {
  it('carries only the outcome and closed values: no email, project or quick query name', async () => {
    await enableAs(A)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1'), q('q2')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    await fakeBrowser.storage.local.set({ queryExplainView: 'split' })
    await syncCloudBackup()
    await onGoogleDisconnected(A.email)
    await enableAs(A)

    expect(reported()).toEqual([
      { event: 'cloud_backup', outcome: 'enabled', from: 'popup' },
      { event: 'cloud_backup', outcome: 'pushed', scope: 'project', count: 2 },
      { event: 'cloud_backup', outcome: 'pushed', scope: 'settings' },
      { event: 'cloud_backup', outcome: 'signed_out' },
      // The sync after signing in again matches the remote, so it does not write, and what was not written is not
      // pushed.
      { event: 'cloud_backup', outcome: 'enabled', from: 'popup' },
    ])
    expect(JSON.stringify(reported())).not.toMatch(/@|"p1"|"q1"/)
  })
})

// ── Retention renewal ─────────────────────────────────────────────────────────────────────────────────────────────

describe('retention renewal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2030, 0, 1) })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const expireAtOf = (path: string) => cloud.docs.get(path)?.fields.expireAt?.timestampValue as string | undefined

  it('writes once more after 30 days even without a change, extending expireAt (time of writing + 730 days); the content is unchanged', async () => {
    await enableAs(A)
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()

    const first = { settings: expireAtOf(SETTINGS), project: expireAtOf(P1) }
    expect(first.settings).toBe(new Date(Date.now() + 730 * DAY).toISOString())
    expect(first.project).toBe(first.settings)

    vi.setSystemTime(Date.now() + 29 * DAY)
    const commits = cloud.commits.length
    await syncCloudBackup()
    expect(cloud.commits.length).toBe(commits)

    vi.setSystemTime(Date.now() + 2 * DAY)
    await syncCloudBackup()

    expect(expireAtOf(SETTINGS)).toBe(new Date(Date.now() + 730 * DAY).toISOString())
    expect(expireAtOf(P1)).toBe(new Date(Date.now() + 730 * DAY).toISOString())
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1')])
    expect(docValue(cloud, SETTINGS, 'settings')).toEqual({
      exportOptions: null,
      queryExplainView: null,
      readMeterTabHidden: null,
      displayOptions: null,
      panelListFields: null,
      authUsersTable: null,
    })
  })

  it('also extends a project holding items of another device: writes even if the merged result equals the remote', async () => {
    await enableAs(A)
    seedDoc(cloud, P1, { owner: A.sub, field: 'quickQueries', value: [q('q1'), q('other')] })
    await fakeBrowser.storage.local.set({ quickQueries: [q('q1')] })
    await recordConsoleVisit('p1', A.email)
    await syncCloudBackup()
    const before = cloud.docs.get(P1)?.updateTime

    vi.setSystemTime(Date.now() + 31 * DAY)
    await syncCloudBackup()

    expect(cloud.docs.get(P1)?.updateTime).not.toBe(before)
    expect(expireAtOf(P1)).toBe(new Date(Date.now() + 730 * DAY).toISOString())
    expect(docValue(cloud, P1, 'quickQueries')).toEqual([q('q1'), q('other')])
  })
})

describe('fields to show in the list: per account in the settings document (2026-12-10)', () => {
  const SETTINGS_B = `backups/${B.email}`
  const scope = (project: string, collection = 'users') => `projects/${project}/databases/(default)/${collection}`
  const listFieldsOf = (path: string) => (docValue(cloud, path, 'settings') as Record<string, unknown>).panelListFields

  it('only the scopes of projects the console opened with an account go to the document of that account; those of unknown projects go nowhere', async () => {
    await enableAs(A)
    await enableAs(B)
    await recordConsoleVisit('p1', A.email)
    await recordConsoleVisit('p2', B.email)
    await fakeBrowser.storage.local.set({
      panelListFields: { [scope('p1')]: ['name'], [scope('p2')]: ['plan'], [scope('p3')]: ['secret'] },
    })
    await syncCloudBackup()

    expect(listFieldsOf(SETTINGS)).toEqual({ [scope('p1')]: ['name'] })
    expect(listFieldsOf(SETTINGS_B)).toEqual({ [scope('p2')]: ['plan'] })
    expect(JSON.stringify([...cloud.docs.values()])).not.toContain('secret')

    // If only one account's project changes, only that account has something to upload.
    await fakeBrowser.storage.local.set({
      panelListFields: { [scope('p1')]: ['name'], [scope('p2')]: ['plan', 'tier'] },
    })
    const status = await getCloudBackupStatus()
    expect(status.accounts.map(({ account, pending }) => ({ account, pending }))).toEqual([
      { account: A.email, pending: false },
      { account: B.email, pending: true },
    ])
  })

  it('opening a project with another account moves its scope to the document of that account', async () => {
    await enableAs(A)
    await enableAs(B)
    await recordConsoleVisit('p1', A.email)
    await fakeBrowser.storage.local.set({ panelListFields: { [scope('p1')]: ['name'] } })
    await syncCloudBackup()
    expect(listFieldsOf(SETTINGS)).toEqual({ [scope('p1')]: ['name'] })

    await recordConsoleVisit('p1', B.email)
    await syncCloudBackup()

    expect(listFieldsOf(SETTINGS)).toBeNull()
    expect(listFieldsOf(SETTINGS_B)).toEqual({ [scope('p1')]: ['name'] })
  })

  it('signing in pulls per scope: local scopes win, and those of projects opened with another account on this device are not pulled', async () => {
    await recordConsoleVisit('p2', B.email)
    seedDoc(cloud, SETTINGS, {
      owner: A.sub,
      field: 'settings',
      value: {
        panelListFields: {
          [scope('p1')]: ['remote'],
          [scope('p1', 'orders')]: ['total', 'status'],
          [scope('p2')]: ['secret'],
          'not a scope': ['x'],
        },
      },
    })
    await fakeBrowser.storage.local.set({ panelListFields: { [scope('p1')]: ['local'] } })

    await enableAs(A)

    expect((await fakeBrowser.storage.local.get('panelListFields')).panelListFields).toEqual({
      [scope('p1')]: ['local'],
      [scope('p1', 'orders')]: ['total', 'status'],
    })
    // The project of a pulled scope (not yet opened with any account) is recorded as belonging to that account, so that
    // the next upload does not leave it out.
    expect((await readCloudBackupState()).console.projects).toEqual({ p2: B.email, p1: A.email })
    expect(listFieldsOf(SETTINGS)).toEqual({ [scope('p1')]: ['local'], [scope('p1', 'orders')]: ['total', 'status'] })

    await syncCloudBackup()
    expect(listFieldsOf(SETTINGS)).toEqual({ [scope('p1')]: ['local'], [scope('p1', 'orders')]: ['total', 'status'] })
    expect((await getCloudBackupStatus()).accounts[0]).toMatchObject({ pending: false })
  })
})
