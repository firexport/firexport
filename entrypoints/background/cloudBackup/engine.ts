import {
  CLOUD_BACKUP_CONSOLE_PROJECTS_LIMIT,
  CLOUD_BACKUP_ISSUES,
  CLOUD_BACKUP_DEBOUNCE_MS,
  CLOUD_BACKUP_KEY,
  CLOUD_BACKUP_MAX_BYTES,
  CLOUD_BACKUP_PROBE_RETRY_MS,
  CLOUD_BACKUP_REFRESH_MS,
  CLOUD_BACKUP_SCHEMA,
  CLOUD_BACKUP_SETTINGS_KEYS,
  CLOUD_BACKUP_WATCHED_KEYS,
  cloudBackupTarget,
  hasCloudBackup,
  hashOf,
  isEmail,
  isProjectId,
  itemIdOf,
  itemsToPull,
  listFieldsProjectsOf,
  mergeForPush,
  parseQuickQueriesText,
  parseSettingsBundle,
  projectKeyOf,
  quickQueriesByProject,
  restorableSettings,
  settingsBundleFor,
  settingsToRestore,
  splitProjectKey,
  toCloudBackupState,
  utf8Length,
} from '../../../utils/cloudBackup'
import type {
  CloudBackupEnableFrom,
  CloudBackupIssueCode,
  CloudBackupPull,
  CloudBackupState,
  CloudBackupStatus,
  CloudBackupTarget,
} from '../../../utils/cloudBackup'
import { GOOGLE_API_ERRORS, GoogleApiError } from '../../../utils/googleApi'
import { QUICK_QUERIES_KEY } from '../../../utils/quickQuery'
import { track } from '../analytics/track'
import { forgetBackupSession, getBackupSession, startBackupSession } from '../google/firebaseAuth'
import type { BackupSession } from '../google/firebaseAuth'
import { disconnect, forgetAccount, isOAuthAvailable, isSignedOutError } from '../google/oauth'
import type { GoogleIdentity } from '../google/oauth'
import { buildWrite, commit, documentName, getDocument, listProjects, projectPath, settingsPath } from './remote'

// The engine of cloud save (2026-11-03). What it does:
//  - **Compare** (`syncCloudBackup`): for each account that is on, it compares the hash of the bundle built from the
//    current local values with the sync record, and sends only the scopes that differ. It keeps no list of things to
//    send (`pending`): whatever step the worker goes down at, the next trigger (a change, onStartup, a visit) fills the
//    gap. A scope that stays the same for over 30 days is written once more to extend `expireAt`.
//  - **Turn on** (`enableCloudBackup`, the popup's button, opens a window): turns on that account and creates the
//    settings document **first** (it always exists while on; it is the marker that "was it deleted" on other devices
//    and the probe of the console visit look at). If there are remote settings, they are restored **per key** (only
//    keys missing locally).
//  - **Sign out** (`onGoogleDisconnected`): removes that account from this install. The caller (`googleDisconnect` in
//    google.message.ts) revokes the Google grant.
//
// **Since 2026-11-06 signing in to cloud save is the Google account sign-in itself**, by design. On = signed in.
// Turning off and deleting were removed: the only way to stop saving is to sign out (on all computers, since it revokes
// the Google grant), and the ways to delete are the retention period and a request by email (deletion by the operator).
// Signing in from a write feature's dialog (`onGoogleSignedIn`; the window is already done) turns it on right away with
// that identity. When this install learns that the user signed out on another computer (Google turns the silent sign-in
// back) or that the remote data was deleted, it removes that account here too.
//
// Everything that reads, changes and writes the state (`storage.local.cloudBackup`) goes through **a single chain** in
// this file (the same shape as `serialized` in analytics/queue.ts; the chain is never called again from inside the
// chain). Only reading the status (`getCloudBackupStatus`) is outside the chain, so that the popup does not wait for
// the silent flow (up to 10 seconds).
//
// **In the evening of 2026-11-03** two things were added. The probe of the console visit, and the **pull** (`pullFor`:
// if this install has never pulled that project, the visit response carries the remote items missing locally. The
// console tab writes them locally inside a Web Lock and reports with `cloudBackupPulled` → `recordPulled`). The
// `cloud_backup` analytics event came along with it (`report`; it carries no email, project, name or value).
//
// **It is on by default since 2026-11-04**, by design. The probe became the **automatic turn-on** (`autoStartOnVisit`):
// in any install, unless cloud save was turned off, it tries a silent sign-in for each console account that is not on,
// and if the consent marker is there, it turns on by restoring the remote backup or **creating a new one if there is
// none**. An account without the marker is recorded as `no_consent`. Since 2026-11-06 the console shows the sign-in row
// for any account that is not signed in, whatever the reason (`signInNeeded` of the visit response; a click goes
// `cloudBackupAllow` → `enableCloudBackup`).
//
// Quick queries are **read, merged and written** (`pushProject`): the remote is the union of the devices. This does not
// write locally, so no Web Lock is needed. Settings are small preference values, so they are overwritten as a whole
// (with those of the device that changed them last). In both cases the email in the path comes only from the token
// (remote.ts).

/**
 * How many times the read, merge and write of one project document is retried (when another device wrote in between).
 */
const PUSH_ATTEMPTS = 3

/**
 * Errors that stop the uploads of this account, until the user turns it on again (reconnect) or the browser is started
 * again (rejected).
 */
const BLOCKING_ISSUES: readonly CloudBackupIssueCode[] = ['reconnect', 'rejected', 'schema_newer', 'deleted_elsewhere']

/** Number of deletes in one commit (2026-12-13, `purgeExcept`). Firestore's limit is 500. */
const DELETES_PER_COMMIT = 400

/**
 * When the probe of an email ends in a temporary failure, it is not repeated for this long (so that the silent flow
 * does not run on every move in the console). Forgotten when the worker goes down.
 */
const PROBE_COOLDOWN_MS = 10 * 60 * 1000

const probeAttempts = new Map<string, number>()

let chain: Promise<unknown> = Promise.resolve()

function noop() {}

/**
 * Puts the work that reads, changes and writes the state in a single line. The next task runs even if the previous one
 * failed. **Calling it again from inside the chain waits forever.**
 */
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task)
  chain = run.then(noop, noop)
  return run
}

export async function readCloudBackupState(): Promise<CloudBackupState> {
  return toCloudBackupState((await browser.storage.local.get(CLOUD_BACKUP_KEY))[CLOUD_BACKUP_KEY])
}

async function writeState(state: CloudBackupState): Promise<void> {
  await browser.storage.local.set({ [CLOUD_BACKUP_KEY]: state })
}

// ── Triggers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a watched key (the settings, the quick queries) changed. */
export function touchesCloudBackup(changes: Record<string, unknown>, areaName: string): boolean {
  return areaName === 'local' && CLOUD_BACKUP_WATCHED_KEYS.some((key) => Object.hasOwn(changes, key))
}

let scheduled: ReturnType<typeof setTimeout> | undefined

/**
 * Collects changes for 2 seconds and then compares. Does nothing if one is already scheduled. If the worker goes down
 * before that, the next trigger fills the gap (what has been synced is in the state).
 */
export function scheduleCloudBackupSync(): void {
  if (!hasCloudBackup() || scheduled) {
    return
  }

  scheduled = setTimeout(() => {
    scheduled = undefined
    syncCloudBackup().catch((e) => console.log(e))
  }, CLOUD_BACKUP_DEBOUNCE_MS)
}

let inflight: Promise<void> | undefined
let dirty = false

/**
 * The comparison. Only one runs at a time: if it is called while running, it compares once more after it finishes (the
 * same form as syncProfile in analytics/profile.ts). Does not throw.
 */
export function syncCloudBackup(): Promise<void> {
  if (!hasCloudBackup()) {
    return Promise.resolve()
  }

  if (inflight) {
    dirty = true
    return inflight
  }

  inflight = (async () => {
    try {
      do {
        dirty = false
        await serialized(syncOnce).catch((e) => console.log(e))
      } while (dirty)
    } finally {
      inflight = undefined
    }
  })()

  return inflight
}

/**
 * On update. Clears the pause "backup made by a newer version", since it may be readable now. A new install has nothing
 * to do: without a state it is `unset` (on by default).
 */
export function onCloudBackupInstalled(reason: string): Promise<void> {
  if (!hasCloudBackup() || reason !== 'update') {
    return Promise.resolve()
  }

  return serialized(async () => {
    const stored = (await browser.storage.local.get(CLOUD_BACKUP_KEY))[CLOUD_BACKUP_KEY]

    if (stored !== undefined) {
      let state = clearIssues(toCloudBackupState(stored), ['schema_newer'])

      // INFO: Migration (2026-11-06). The "reconnect" pause of old builds (`reconnect`, an account that was
      // disconnected or whose grant was revoked) is now a sign-out: that account is removed. If left as is, it is a
      // blocking pause, so the comparison would never look at it again and it would stay "signed in but paused".
      for (const account of state.accounts) {
        if (state.issues[account]?.code === 'reconnect') {
          await forgetBackupSession(account)
          state = withoutAccount(state, account)
        }
      }

      await writeState(state)
    }
  })
}

/**
 * The browser was started again. Clears the pauses from rejections and temporary failures of the last session, and
 * compares.
 */
export async function onCloudBackupStartup(): Promise<void> {
  if (!hasCloudBackup()) {
    return
  }

  await serialized(async () => {
    await writeState(clearIssues(await readCloudBackupState(), ['rejected', 'unreachable']))
  })
  await syncCloudBackup()
}

/**
 * Sign-out: the popup's sign-out (`googleDisconnect`) revoked the Google grant of that account (2026-11-06; signing out
 * has one meaning only: on all computers). Removes that account from this install: the backup session, its place among
 * the accounts that are on, the sync records, the pauses, and the result of the automatic turn-on. What is saved in the
 * remote stays (it comes back on the next sign-in). `disabledAt` is not written.
 */
export async function onGoogleDisconnected(account: string): Promise<void> {
  if (!hasCloudBackup()) {
    return
  }

  await forgetBackupSession(account)
  await serialized(async () => {
    const state = await readCloudBackupState()

    if (state.accounts.includes(account)) {
      report('signed_out')
    }

    await writeState(withoutAccount(state, account))
  })
}

/**
 * A sign-in from a write feature's dialog or the popup's account screen (`googleConnect`, 2026-11-06). The window is
 * already done, and the received identity is used to sign in to Firebase right away and turn it on: signing in means
 * saving, by design. Even if the Firebase sign-in or the settings sync fails, the account counts as signed in; only a
 * pause (`issues`) remains, and the next comparison tries again silently. Does not throw.
 */
export async function onGoogleSignedIn(identity: GoogleIdentity, from: CloudBackupEnableFrom): Promise<void> {
  if (!hasCloudBackup()) {
    return
  }

  const target = cloudBackupTarget()

  await serialized(async () => {
    try {
      await adoptSession(await startBackupSession(target, identity), target, from)
    } catch (e) {
      console.log(e)

      const state = await readCloudBackupState()

      await writeState(setIssue(signedIn(state, identity.email), identity.email, issueOf(e)))
      report('failed', { failure_reason: issueOf(e), from })
    }
  })

  await syncCloudBackup()
}

/**
 * Records the (project, account) reported by a console tab. If it changed and cloud save is on, a comparison is
 * scheduled.
 */
export async function recordConsoleVisit(project: string, account: string): Promise<boolean> {
  if (!isProjectId(project) || !isEmail(account)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad visit')
  }

  const changed = await serialized(async () => {
    const state = await readCloudBackupState()
    const known = Object.hasOwn(state.console.projects, project)
    const room = known || Object.keys(state.console.projects).length < CLOUD_BACKUP_CONSOLE_PROJECTS_LIMIT
    const projectChanged = room && state.console.projects[project] !== account
    const accountChanged = state.console.account !== account

    if (!projectChanged && !accountChanged) {
      return false
    }

    await writeState({
      ...state,
      console: {
        account,
        projects: projectChanged ? { ...state.console.projects, [project]: account } : state.console.projects,
      },
    })

    return projectChanged && state.mode === 'on'
  })

  if (changed) {
    scheduleCloudBackupSync()
  }

  return changed
}

/**
 * A free user switched the active project (background/google/projectSwitch.ts): the quick query documents **outside**
 * the new active project (`keep`) are deleted **from the remote of every account that is on**. On 2026-11-20 only the
 * document of the previous project was deleted (`purge`). Since 2026-12-13 the quick queries of other projects are
 * deleted both locally and in the remote: the remote list is read, so projects uploaded by other devices are deleted
 * too. This function only records it in the state (`purgeExcept`) and wakes up the comparison, which does the deleting
 * (`syncAccount`; without a network the next comparison tries again). If an earlier request has not been carried out
 * yet, the new one wins: the previous active project is deleted too if it is outside the new one.
 * Nothing to do if no account is on.
 */
export async function requestCloudPurgeExcept(keep: string): Promise<void> {
  if (!hasCloudBackup() || !isProjectId(keep)) {
    return
  }

  const queued = await serialized(async () => {
    const state = await readCloudBackupState()

    if (state.mode !== 'on' || state.accounts.length === 0) {
      return false
    }

    const purgeExcept = { ...(state.purgeExcept ?? {}) }

    for (const account of state.accounts) {
      purgeExcept[account] = keep
    }

    await writeState({ ...state, purgeExcept })

    return true
  })

  if (queued) {
    scheduleCloudBackupSync()
  }
}

/**
 * One console visit. It records the visit (`recordConsoleVisit`), tries to turn on that account silently if it is not
 * on (`autoStartOnVisit`), and on a Firestore screen checks whether it is time to pull (`pullFor`). The returned `pull`
 * is what the console tab should add locally plus the fact that "it was turned on this time"; null if there is neither.
 * With `signInNeeded`, that tab shows the sign-in row.
 */
export async function handleConsoleVisit(
  project: string,
  account: string,
  firestore: boolean,
): Promise<{ recorded: boolean; pull: CloudBackupPull | null; signInNeeded: boolean }> {
  const recorded = await recordConsoleVisit(project, account)

  if (!hasCloudBackup()) {
    return { recorded, pull: null, signInNeeded: false }
  }

  const started = await serialized(() => autoStartOnVisit(account))

  if (started) {
    scheduleCloudBackupSync()
  }

  const items = firestore ? await serialized(() => pullFor(project, account)) : null
  const state = await readCloudBackupState()
  // INFO: When not signed in, it is always the sign-in row (2026-11-06). Why the automatic turn-on could not turn it on
  // (no consent marker, turned off in an old build, turned off on another device, a temporary failure) makes no
  // difference. In a build that cannot open the window, the row does not appear.
  const signInNeeded = isOAuthAvailable() && !state.accounts.includes(account)

  if (started === null && (items === null || items.length === 0)) {
    return { recorded, pull: null, signInNeeded }
  }

  return { recorded, pull: { account, project, items: items ?? [], started }, signInNeeded }
}

/**
 * The automatic turn-on. If cloud save is not turned off (not `off`) and that console account is not on yet, it tries
 * to sign in with that account **silently**. It does not try if the last result (`probed`) is less than a day old or
 * the same email was tried within the last 10 minutes. An account that never gave the consent marker of cloud save
 * (`profile`) is turned back by Google and never reaches Firebase (`no_consent`). After a sign-in it looks at the
 * settings document: if it exists and is not turned off, the account is turned on and restored per key (`restored`); if
 * it was turned off on another device, it is not turned on (`off_elsewhere`, the user turned it off); if there is none,
 * one is created and the account is turned on (`created`). Returns how it was turned on, if it was. Runs inside the
 * chain.
 */
async function autoStartOnVisit(account: string): Promise<'created' | 'restored' | null> {
  const state = await readCloudBackupState()
  const now = Date.now()

  if (state.mode === 'off' || state.accounts.includes(account)) {
    return null
  }

  const prior = state.probed[account]
  const attempted = probeAttempts.get(account)

  if ((prior && now - prior.at < CLOUD_BACKUP_PROBE_RETRY_MS) || (attempted && now - attempted < PROBE_COOLDOWN_MS)) {
    return null
  }

  probeAttempts.set(account, now)

  const target = cloudBackupTarget()
  const remember = async (result: 'no_consent' | 'off_elsewhere') => {
    const current = await readCloudBackupState()
    await writeState({ ...current, probed: { ...current.probed, [account]: { result, at: Date.now() } } })
    report(result === 'no_consent' ? 'consent_needed' : 'off_elsewhere')
  }
  let session: BackupSession

  try {
    session = await getBackupSession(target, account, { interactive: false, fresh: true })
  } catch (e) {
    if (e instanceof GoogleApiError && e.code === GOOGLE_API_ERRORS.consentRequired) {
      await remember('no_consent')
    } else {
      report('auto_error', { failure_reason: issueOf(e) })
    }

    return null
  }

  try {
    const settings = await getDocument(target, session.idToken, settingsPath(session.email), 'settings')

    if (settings.kind === 'present' && settings.schema !== null && settings.schema > CLOUD_BACKUP_SCHEMA) {
      report('auto_error', { failure_reason: 'schema_newer' })
      return null
    }

    if (settings.kind === 'present' && settings.disabled) {
      await forgetBackupSession(session.email)
      await remember('off_elsewhere')
      return null
    }

    // INFO: If it exists, it is restored per key; if not (also for someone else's document, another `sub` with the same
    // address), it is created from the local bundle. `settleSettings` does both (same as turning on).
    const started = settings.kind === 'present' ? 'restored' : 'created'
    let next = await readCloudBackupState()

    next = clearIssueOf(
      {
        ...next,
        mode: 'on',
        accounts: next.accounts.includes(session.email) ? next.accounts : [...next.accounts, session.email],
        probed: withoutKey(next.probed, account),
      },
      session.email,
    )
    await writeState(next)
    next = await settleSettings(next, session, target)
    await writeState(next)
    report(started === 'restored' ? 'auto_restored' : 'auto_created')

    return started
  } catch (e) {
    console.log(e)
    report('auto_error', { failure_reason: issueOf(e) })
  }

  return null
}

/**
 * The pull. If this install has never pulled `project` with the account `account` that is on (`pulled`), it returns the
 * remote items that are neither local nor in `sentIds`. If the remote has none or there is nothing to add, it records
 * the project as pulled and returns null. null on failure (tried again on the next visit). Runs inside the chain.
 */
async function pullFor(project: string, account: string): Promise<unknown[] | null> {
  const state = await readCloudBackupState()
  const issue = state.issues[account]

  if (state.mode !== 'on' || !state.accounts.includes(account) || (issue && BLOCKING_ISSUES.includes(issue.code))) {
    return null
  }

  // INFO: A project that is due to be deleted from the remote is not pulled (2026-12-13): pulling it before the
  // comparison deletes it would bring the deleted quick queries back to local. It is not recorded as pulled either;
  // once deleted it is not in the remote, so the next visit records that.
  if (isPurging(state, account, project)) {
    return null
  }

  const key = projectKeyOf(account, project)
  const synced = state.projects[key]

  if (synced?.pulled) {
    return null
  }

  const target = cloudBackupTarget()
  const markPulled = async () => {
    const current = await readCloudBackupState()
    const record = current.projects[key] ?? { hash: '', updateTime: '', at: 0, sentIds: [], pulled: false }
    await writeState({ ...current, projects: { ...current.projects, [key]: { ...record, pulled: true } } })
  }

  try {
    const session = await getBackupSession(target, account, { interactive: false })
    const remote = await getDocument(target, session.idToken, projectPath(session.email, project), 'quickQueries')

    if (remote.kind !== 'present') {
      await markPulled()
      return null
    }

    if (remote.schema !== null && remote.schema > CLOUD_BACKUP_SCHEMA) {
      await writeState(setIssue(state, account, 'schema_newer'))
      return null
    }

    const remoteItems = remote.text === null ? [] : parseQuickQueriesText(remote.text)

    if (remoteItems === null) {
      return null
    }

    const local = quickQueriesByProject((await browser.storage.local.get(QUICK_QUERIES_KEY))[QUICK_QUERIES_KEY])
    const items = itemsToPull(local.get(project) ?? [], remoteItems, synced?.sentIds ?? [])

    if (items.length === 0) {
      await markPulled()
      return null
    }

    return items
  } catch (e) {
    console.log(e)
    return null
  }
}

/**
 * The console tab added the pulled items locally (`cloudBackupPulled`). Records that project as pulled and adds the
 * `id`s to `sentIds`, so that if the user deletes a pulled item right away it is removed from the remote too. false if
 * the account is not on.
 */
export async function recordPulled(project: string, account: string, ids: string[]): Promise<boolean> {
  if (!isProjectId(project) || !isEmail(account)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad pull')
  }

  const recorded = await serialized(async () => {
    const state = await readCloudBackupState()

    if (state.mode !== 'on' || !state.accounts.includes(account)) {
      return false
    }

    const key = projectKeyOf(account, project)
    const record = state.projects[key] ?? { hash: '', updateTime: '', at: 0, sentIds: [], pulled: false }

    await writeState({
      ...state,
      projects: {
        ...state.projects,
        [key]: { ...record, pulled: true, sentIds: [...new Set([...record.sentIds, ...ids])] },
      },
    })

    return true
  })

  if (recorded) {
    report('restored', { scope: 'project', count: ids.length })
    scheduleCloudBackupSync()
  }

  return recorded
}

// ── The popup's button ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Turns it on (where the user clicked; opens a window). Called by the popup's cloud save screen and settings view and
 * by the console's sign-in row (`cloudBackupAllow`). With `account` it uses that account (allow, reconnect); without
 * it, the last console account is the hint. The account that comes back is the real one (if the user picks another
 * account, that one is turned on). If it was turned off (`off`), it is turned on again.
 * The settings document is synced first (restored per key if the remote exists), and then the comparison uploads the
 * projects. `from` is only for analytics.
 */
export async function enableCloudBackup(
  account?: string,
  from: CloudBackupEnableFrom = 'popup',
): Promise<CloudBackupStatus> {
  const target = cloudBackupTarget()

  await serialized(async () => {
    const state = await readCloudBackupState()
    const session = await getBackupSession(target, null, {
      interactive: true,
      fresh: true,
      hint: account ?? state.console.account,
    })

    await adoptSession(session, target, from)
  })

  await syncCloudBackup()

  return getCloudBackupStatus()
}

/**
 * Turns on the account of the received session: first records that it is on, then syncs the settings document (restores
 * per key if the remote exists, creates it if not; `disabledAt` is cleared too). Runs inside the chain.
 */
async function adoptSession(session: BackupSession, target: CloudBackupTarget, from: CloudBackupEnableFrom) {
  // INFO: The fact that it is on is recorded first: even if the settings sync below is cut off, the next comparison
  // sees "the account is on but its settings document has never been synced" and does it again.
  let state = signedIn(await readCloudBackupState(), session.email)

  await writeState(state)
  state = await settleSettings(state, session, target)
  await writeState(state)
  report('enabled', { from })
}

/**
 * Makes the account one that is on: clears the old turn-off of this browser (`mode: off`) and that account's automatic
 * turn-on result and pause. The user signed in.
 */
function signedIn(state: CloudBackupState, account: string): CloudBackupState {
  return clearIssueOf(
    {
      ...state,
      mode: 'on',
      accounts: state.accounts.includes(account) ? state.accounts : [...state.accounts, account],
      probed: withoutKey(state.probed, account),
    },
    account,
  )
}

// ── Reading the status ────────────────────────────────────────────────────────────────────────────────────────────────

/** What the popup draws. Read outside the chain (see the header comment). */
export async function getCloudBackupStatus(): Promise<CloudBackupStatus> {
  const state = await readCloudBackupState()
  const local = await browser.storage.local.get([...CLOUD_BACKUP_SETTINGS_KEYS, QUICK_QUERIES_KEY])
  const byProject = quickQueriesByProject(local[QUICK_QUERIES_KEY])
  const accounts: CloudBackupStatus['accounts'] = []

  for (const account of state.accounts) {
    const settings = state.settings[account]
    // INFO: Bundles are per account: the shown fields are only those of the projects opened with that account
    // (`settingsBundleFor` in utils/cloudBackup.ts).
    const bundleHash = await hashOf(settingsBundleFor(local, state.console.projects, account))
    let pending = settings === undefined || settings.hash !== bundleHash
    let syncedAt = settings?.at ?? 0
    let projects = 0

    for (const [project, items] of byProject) {
      if (state.console.projects[project] !== account) {
        continue
      }

      projects += 1

      const synced = state.projects[projectKeyOf(account, project)]

      if (synced === undefined || synced.hash !== (await hashOf(items))) {
        pending = true
      } else {
        syncedAt = Math.max(syncedAt, synced.at)
      }
    }

    accounts.push({
      account,
      projects,
      pending,
      syncedAt: pending ? null : syncedAt,
      issue: state.issues[account] ?? null,
    })
  }

  let waitingForConsole = 0
  const others = new Map<string, number>()

  for (const project of byProject.keys()) {
    const consoleAccount = state.console.projects[project]

    if (consoleAccount === undefined) {
      waitingForConsole += 1
    } else if (!state.accounts.includes(consoleAccount)) {
      others.set(consoleAccount, (others.get(consoleAccount) ?? 0) + 1)
    }
  }

  return {
    available: hasCloudBackup() && isOAuthAvailable(),
    mode: state.mode,
    accounts,
    waitingForConsole,
    otherAccounts: [...others].map(([account, projects]) => ({ account, projects })),
    issues: Object.entries(state.issues)
      .filter(([account]) => !state.accounts.includes(account))
      .map(([account, issue]) => ({ account, issue })),
    consoleAccount: state.console.account,
    signedOut: signedOutOf(state),
  }
}

/**
 * Console accounts that are not signed in: of the accounts the automatic turn-on looked up and the last console
 * account, those that are not on.
 */
function signedOutOf(state: CloudBackupState): string[] {
  const seen = [...Object.keys(state.probed), ...(state.console.account === null ? [] : [state.console.account])]

  return [...new Set(seen)].filter((email) => !state.accounts.includes(email))
}

// ── Comparison ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function syncOnce(): Promise<void> {
  let state = await readCloudBackupState()

  if (state.mode !== 'on' || state.accounts.length === 0) {
    return
  }

  const target = cloudBackupTarget()
  const local = await browser.storage.local.get([...CLOUD_BACKUP_SETTINGS_KEYS, QUICK_QUERIES_KEY])
  const byProject = quickQueriesByProject(local[QUICK_QUERIES_KEY])
  const now = Date.now()

  for (const account of [...state.accounts]) {
    const issue = state.issues[account]

    if (issue && BLOCKING_ISSUES.includes(issue.code)) {
      continue
    }

    // INFO: Bundles are per account (the shown fields, `settingsBundleFor`). The project accounts recorded while
    // syncing the previous account count too (`state` is the one after that).
    const bundle = settingsBundleFor(local, state.console.projects, account)
    const bundleHash = await hashOf(bundle)
    const settings = state.settings[account]
    const needSettings =
      settings === undefined || settings.hash !== bundleHash || now - settings.at > CLOUD_BACKUP_REFRESH_MS
    const purge = state.purge?.[account] ?? []
    const keep = state.purgeExcept?.[account]
    const work: { project: string; items: unknown[]; hash: string }[] = []

    for (const [project, items] of projectsOf(state, account, byProject)) {
      // INFO: A project to be deleted (`purge`, `purgeExcept`) is not uploaded if nothing of it is left locally; the
      // delete removes the whole document. Items newly created afterwards are uploaded.
      if (isPurging(state, account, project) && items.length === 0) {
        continue
      }

      const hash = await hashOf(items)
      const synced = state.projects[projectKeyOf(account, project)]

      if (synced === undefined || synced.hash !== hash || now - synced.at > CLOUD_BACKUP_REFRESH_MS) {
        work.push({ project, items, hash })
      }
    }

    if (!needSettings && work.length === 0 && purge.length === 0 && keep === undefined) {
      continue
    }

    try {
      state = await syncAccount(state, target, account, { needSettings, bundle, bundleHash, work, purge, keep })
    } catch (e) {
      console.log(e)

      if (isSignedOutError(e)) {
        // INFO: Google turned the silent sign-in back with a redirect: that account has no grant (signed out on another
        // computer, measured 2026-11-06). It is removed from this install too. The grant is already gone, so it is only
        // forgotten, not revoked. Temporary failures (timeout, network) do not get here.
        await forgetBackupSession(account)
        await forgetAccount(account)
        state = withoutAccount(state, account)
        report('signed_out_elsewhere', { failure_reason: 'revoked' })
      } else {
        state = setIssue(state, account, issueOf(e))
        report('failed', { failure_reason: issueOf(e) })
      }
    }

    await writeState(state)
  }
}

/**
 * The (project, items) to upload with that account. These are the projects the console opened with that account; a
 * project that was synced before but whose items were all deleted locally gets an empty list (they have to be removed
 * from the remote).
 */
function projectsOf(
  state: CloudBackupState,
  account: string,
  byProject: Map<string, unknown[]>,
): [string, unknown[]][] {
  const result = new Map<string, unknown[]>()

  for (const [project, items] of byProject) {
    if (state.console.projects[project] === account) {
      result.set(project, items)
    }
  }

  for (const [key, synced] of Object.entries(state.projects)) {
    const parsed = splitProjectKey(key)

    if (parsed && parsed.account === account && !result.has(parsed.project) && synced.sentIds.length > 0) {
      result.set(parsed.project, [])
    }
  }

  return [...result]
}

async function syncAccount(
  initial: CloudBackupState,
  target: CloudBackupTarget,
  account: string,
  plan: {
    needSettings: boolean
    bundle: ReturnType<typeof settingsBundleFor>
    bundleHash: string
    work: { project: string; items: unknown[]; hash: string }[]
    purge: string[]
    /** Deletes all documents outside this project (`purgeExcept`). */
    keep: string | undefined
  },
): Promise<CloudBackupState> {
  // INFO: Temporary failures and size overruns of the last comparison are cleared here; if they happen again this time,
  // the code below records them again.
  let state = clearIssueOf(initial, account, ['unreachable', 'too_large'])
  let session = await getBackupSession(target, account, { interactive: false })

  const run = async <T>(task: (current: BackupSession) => Promise<T>): Promise<T> => {
    try {
      return await task(session)
    } catch (e) {
      if (!(e instanceof GoogleApiError) || e.code !== 'UNAUTHENTICATED') {
        throw e
      }
    }

    await forgetBackupSession(account)
    session = await getBackupSession(target, account, { interactive: false })

    return task(session)
  }

  if (state.settings[account] === undefined) {
    state = await run((current) => settleSettings(state, current, target))
  } else if (plan.needSettings) {
    const outcome = await run((current) => pushSettings(target, current, plan.bundle))

    if (outcome === 'deleted') {
      return signOutDeleted(state, account)
    }

    state = {
      ...state,
      settings: { ...state.settings, [account]: { hash: plan.bundleHash, updateTime: outcome, at: Date.now() } },
    }
  }

  // INFO: Project documents to delete are removed first (2026-11-20). Deleting a missing document is fine (a Firestore
  // delete without a precondition always succeeds). After that, the sync record of the project is removed too, so the
  // next upload syncs from scratch.
  for (const project of plan.purge) {
    await run((current) =>
      commit(target, current.idToken, [{ delete: documentName(target, projectPath(current.email, project)) }]),
    )
    state = withoutPurged(state, account, project)
  }

  // INFO: Removes all documents outside the project to keep (2026-12-13, `requestCloudPurgeExcept`). It reads the
  // remote list, which includes projects uploaded by other devices, and adds those that exist only in this install's
  // sync records (deleting a missing document is fine). After all are removed, it clears the sync records of those
  // projects and the marker; if even one fails, the marker stays and the next comparison starts over.
  if (plan.keep !== undefined) {
    const keep = plan.keep
    const listed = await run((current) => listProjects(target, current.idToken, current.email, current.sub))
    const doomed = [...new Set([...listed, ...syncedProjectsOf(state, account)])].filter((project) => project !== keep)

    for (let start = 0; start < doomed.length; start += DELETES_PER_COMMIT) {
      const chunk = doomed.slice(start, start + DELETES_PER_COMMIT)

      await run((current) =>
        commit(
          target,
          current.idToken,
          chunk.map((project) => ({ delete: documentName(target, projectPath(current.email, project)) })),
        ),
      )
    }

    state = withoutPurgedExcept(state, account, keep)
  }

  for (const job of plan.work) {
    const outcome = await run((current) => pushProject(state, target, current, job.project, job.items, job.hash))

    if (outcome === 'deleted') {
      return signOutDeleted(state, account)
    }

    state = outcome
  }

  return state
}

/**
 * Syncs the settings document for the first time (when turning on, or in a comparison after turning on was cut off). If
 * there is none, it is created from the local bundle (even if every value is null): **while cloud save is on, the
 * settings document always exists.** If there is one, it is restored per key (only keys missing locally; the shown
 * fields per scope), and the merged bundle is written as a whole, which clears `disabledAt`. Someone else's document
 * (another `sub` with the same address) is overwritten without being read.
 *
 * Of the projects that the remote shown fields point to, those the console has never opened with any account are
 * recorded as this account's (2026-12-10). They were in that account's document, and if they were not recorded, this
 * device's next settings write would overwrite the document without those scopes (a bundle carries only those of the
 * projects opened with that account).
 */
async function settleSettings(
  initial: CloudBackupState,
  session: BackupSession,
  target: CloudBackupTarget,
): Promise<CloudBackupState> {
  const path = settingsPath(session.email)
  let projects = initial.console.projects

  for (let attempt = 0; attempt < PUSH_ATTEMPTS; attempt += 1) {
    const remote = await getDocument(target, session.idToken, path, 'settings')

    if (remote.kind === 'present' && remote.schema !== null && remote.schema > CLOUD_BACKUP_SCHEMA) {
      return setIssue(initial, session.email, 'schema_newer')
    }

    if (remote.kind === 'present' && remote.text !== null) {
      const remoteBundle = parseSettingsBundle(remote.text)

      if (remoteBundle !== null) {
        // INFO: The shown fields are restored without those of projects opened with another account on this device
        // (`restorableSettings`).
        const restorable = restorableSettings(remoteBundle, projects, session.email)
        // INFO: Read again right before the write: keys the user changed in the meantime are left alone.
        const restore = settingsToRestore(await browser.storage.local.get([...CLOUD_BACKUP_SETTINGS_KEYS]), restorable)

        if (Object.keys(restore).length > 0) {
          await browser.storage.local.set(restore)
        }

        projects = withUnknownProjects(projects, listFieldsProjectsOf(restorable), session.email)
      }
    }

    const bundle = settingsBundleFor(
      await browser.storage.local.get([...CLOUD_BACKUP_SETTINGS_KEYS]),
      projects,
      session.email,
    )

    try {
      const [updateTime] = await commit(target, session.idToken, [
        buildWrite(target, path, {
          field: 'settings',
          text: JSON.stringify(bundle),
          owner: session.sub,
          appVersion: appVersion(),
          now: Date.now(),
          precondition:
            remote.kind === 'missing'
              ? { exists: false }
              : remote.kind === 'present' && remote.updateTime
                ? { updateTime: remote.updateTime }
                : null,
        }),
      ])

      return {
        ...initial,
        console: projects === initial.console.projects ? initial.console : { ...initial.console, projects },
        settings: {
          ...initial.settings,
          [session.email]: { hash: await hashOf(bundle), updateTime: updateTime ?? '', at: Date.now() },
        },
      }
    } catch (e) {
      if (!isPreconditionFailure(e)) {
        throw e
      }
    }
  }

  throw new GoogleApiError('ABORTED', 'settings kept changing')
}

/**
 * The table with the projects the console has never opened with any account added as that account's. It does not exceed
 * the limit of the table (`CLOUD_BACKUP_CONSOLE_PROJECTS_LIMIT`). The same object if nothing was added.
 */
function withUnknownProjects(
  projects: Record<string, string>,
  candidates: string[],
  account: string,
): Record<string, string> {
  let next = projects

  for (const project of candidates) {
    if (Object.hasOwn(next, project) || Object.keys(next).length >= CLOUD_BACKUP_CONSOLE_PROJECTS_LIMIT) {
      continue
    }

    next = { ...next, [project]: account }
  }

  return next
}

/**
 * Writes the settings after the first sync. It writes only if the document exists; if it does not, it was deleted on
 * another device (`deleted`).
 */
async function pushSettings(
  target: CloudBackupTarget,
  session: BackupSession,
  bundle: ReturnType<typeof settingsBundleFor>,
): Promise<string | 'deleted'> {
  try {
    const [updateTime] = await commit(target, session.idToken, [
      buildWrite(target, settingsPath(session.email), {
        field: 'settings',
        text: JSON.stringify(bundle),
        owner: session.sub,
        appVersion: appVersion(),
        now: Date.now(),
        precondition: { exists: true },
      }),
    ])

    report('pushed', { scope: 'settings' })

    return updateTime ?? ''
  } catch (e) {
    if (e instanceof GoogleApiError && e.code === 'NOT_FOUND') {
      return 'deleted'
    }

    throw e
  }
}

/**
 * **Reads, merges and writes** a project document. Remote items whose `id` is neither local nor in `sentIds` were made
 * by another device, so they are kept. It writes with the `updateTime` of the document it read as the precondition
 * (`exists: false` if there was no document) and starts over on a mismatch. If a document that was synced before is
 * gone and there is no settings document either, it was deleted on another device (`deleted`).
 */
async function pushProject(
  state: CloudBackupState,
  target: CloudBackupTarget,
  session: BackupSession,
  project: string,
  items: unknown[],
  hash: string,
): Promise<CloudBackupState | 'deleted'> {
  const key = projectKeyOf(session.email, project)
  const synced = state.projects[key]
  const path = projectPath(session.email, project)
  const stale = synced !== undefined && Date.now() - synced.at > CLOUD_BACKUP_REFRESH_MS
  const record = (updateTime: string): CloudBackupState => ({
    ...state,
    projects: {
      ...state.projects,
      [key]: {
        hash,
        updateTime,
        at: Date.now(),
        sentIds: items.map(itemIdOf).filter((id): id is string => id !== null),
        pulled: synced?.pulled ?? false,
      },
    },
  })

  for (let attempt = 0; attempt < PUSH_ATTEMPTS; attempt += 1) {
    const remote = await getDocument(target, session.idToken, path, 'quickQueries')
    let remoteItems: unknown[] = []

    if (remote.kind === 'missing' && synced !== undefined && synced.updateTime !== '') {
      const settings = await getDocument(target, session.idToken, settingsPath(session.email), 'settings')

      if (settings.kind === 'missing') {
        return 'deleted'
      }
    }

    if (remote.kind === 'present') {
      if (remote.schema !== null && remote.schema > CLOUD_BACKUP_SCHEMA) {
        return setIssue(state, session.email, 'schema_newer')
      }

      const parsed = remote.text === null ? [] : parseQuickQueriesText(remote.text)

      if (parsed === null) {
        return setIssue(state, session.email, 'schema_newer')
      }

      remoteItems = parsed
    }

    const merged = mergeForPush(items, remoteItems, synced?.sentIds ?? [])

    if (remote.kind === 'present' && !stale && JSON.stringify(merged) === JSON.stringify(remoteItems)) {
      return record(remote.updateTime)
    }

    if (remote.kind !== 'present' && merged.length === 0) {
      return record('')
    }

    const text = JSON.stringify(merged)

    if (utf8Length(text) > CLOUD_BACKUP_MAX_BYTES) {
      return setIssue(state, session.email, 'too_large')
    }

    try {
      const [updateTime] = await commit(target, session.idToken, [
        buildWrite(target, path, {
          field: 'quickQueries',
          text,
          owner: session.sub,
          appVersion: appVersion(),
          now: Date.now(),
          precondition:
            remote.kind === 'missing'
              ? { exists: false }
              : remote.kind === 'present' && remote.updateTime
                ? { updateTime: remote.updateTime }
                : null,
        }),
      ])

      report('pushed', { scope: 'project', count: items.length })

      return record(updateTime ?? '')
    } catch (e) {
      // INFO: A 403 on create means there is no settings document (`exists()` in the rules): it was deleted on another
      // device.
      if (remote.kind === 'missing' && e instanceof GoogleApiError && e.code === 'PERMISSION_DENIED') {
        const settings = await getDocument(target, session.idToken, settingsPath(session.email), 'settings')

        if (settings.kind === 'missing') {
          return 'deleted'
        }
      }

      if (!isPreconditionFailure(e)) {
        throw e
      }
    }
  }

  throw new GoogleApiError('ABORTED', 'project kept changing')
}

// ── Small helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────

function isPreconditionFailure(e: unknown): boolean {
  return e instanceof GoogleApiError && (e.code === 'FAILED_PRECONDITION' || e.code === 'ALREADY_EXISTS')
}

/**
 * Turns a failure into the popup's error row. No consent (other than a sign-out, such as an account mismatch) and a
 * closed window are "sign in", network and brief failures are "temporary", and the rest (such as a rejection by the
 * rules) is "rejected".
 */
function issueOf(e: unknown): CloudBackupIssueCode {
  if (!(e instanceof GoogleApiError)) {
    return 'unreachable'
  }

  if (e.code === GOOGLE_API_ERRORS.consentRequired || e.code === GOOGLE_API_ERRORS.consentCancelled) {
    return 'reconnect'
  }

  if (
    e.code === GOOGLE_API_ERRORS.unreachable ||
    e.code === 'NETWORK_ERROR' ||
    e.code === 'UNAVAILABLE' ||
    e.code === 'RESOURCE_EXHAUSTED' ||
    e.code === 'DEADLINE_EXCEEDED' ||
    e.code === 'ABORTED'
  ) {
    return 'unreachable'
  }

  return 'rejected'
}

function setIssue(state: CloudBackupState, account: string, code: CloudBackupIssueCode): CloudBackupState {
  return { ...state, issues: { ...state.issues, [account]: { code, at: Date.now() } } }
}

function clearIssueOf(state: CloudBackupState, account: string, codes?: CloudBackupIssueCode[]): CloudBackupState {
  const issue = state.issues[account]

  if (!issue || (codes && !codes.includes(issue.code))) {
    return state
  }

  return { ...state, issues: withoutKey(state.issues, account) }
}

function clearIssues(state: CloudBackupState, codes: CloudBackupIssueCode[]): CloudBackupState {
  return {
    ...state,
    issues: keepIssues(
      state,
      CLOUD_BACKUP_ISSUES.filter((code) => !codes.includes(code)),
    ),
  }
}

function keepIssues(state: CloudBackupState, codes: readonly CloudBackupIssueCode[]): CloudBackupState['issues'] {
  const kept: CloudBackupState['issues'] = {}

  for (const [account, issue] of Object.entries(state.issues)) {
    if (codes.includes(issue.code)) {
      kept[account] = issue
    }
  }

  return kept
}

/**
 * An account whose remote data was deleted (deletion in an old build or by the operator, 2026-11-06): that account is
 * **signed out**, because if it stayed signed in it would soon upload again. The Google grant is revoked, so other
 * computers stop too. The fact stays once as a pause outside the accounts that are on (`deleted_elsewhere`).
 */
async function signOutDeleted(state: CloudBackupState, account: string): Promise<CloudBackupState> {
  await forgetBackupSession(account)
  await disconnect(account).catch((e) => console.log(e))
  report('signed_out_elsewhere', { failure_reason: 'deleted_elsewhere' })

  return setIssue(withoutAccount(state, account), account, 'deleted_elsewhere')
}

/**
 * Removes that account from this install: its place among the accounts that are on, the sync records, the pause, and
 * the result of the automatic turn-on. If no account is left it is `unset` (an old turn-off, `off`, is kept).
 */
function withoutAccount(state: CloudBackupState, account: string): CloudBackupState {
  const accounts = state.accounts.filter((item) => item !== account)
  const projects: CloudBackupState['projects'] = {}

  for (const [key, value] of Object.entries(state.projects)) {
    if (splitProjectKey(key)?.account !== account) {
      projects[key] = value
    }
  }

  const { purge: _purge, purgeExcept: _purgeExcept, ...withoutPurge } = state

  return {
    ...withoutPurge,
    mode: accounts.length === 0 && state.mode === 'on' ? 'unset' : state.mode,
    accounts,
    settings: withoutKey(state.settings, account),
    projects,
    probed: withoutKey(state.probed, account),
    issues: withoutKey(state.issues, account),
    ...purgeField(withoutKey(state.purge ?? {}, account)),
    ...purgeExceptField(withoutKey(state.purgeExcept ?? {}, account)),
  }
}

/** Removes one deleted project from `purge` and from the sync records (2026-11-20). */
function withoutPurged(state: CloudBackupState, account: string, project: string): CloudBackupState {
  const rest = (state.purge?.[account] ?? []).filter((item) => item !== project)
  const purge = rest.length > 0 ? { ...(state.purge ?? {}), [account]: rest } : withoutKey(state.purge ?? {}, account)
  const { purge: _purge, ...withoutPurge } = state

  return {
    ...withoutPurge,
    projects: withoutKey(state.projects, projectKeyOf(account, project)),
    ...purgeField(purge),
  }
}

/**
 * Everything outside the project to keep has been deleted (2026-12-13): removes that account's `purgeExcept` marker and
 * the sync records outside the project to keep.
 */
function withoutPurgedExcept(state: CloudBackupState, account: string, keep: string): CloudBackupState {
  const projects: CloudBackupState['projects'] = {}

  for (const [key, value] of Object.entries(state.projects)) {
    const parsed = splitProjectKey(key)

    if (parsed?.account !== account || parsed.project === keep) {
      projects[key] = value
    }
  }

  const { purgeExcept: _purgeExcept, ...withoutPurgeExcept } = state

  return {
    ...withoutPurgeExcept,
    projects,
    ...purgeExceptField(withoutKey(state.purgeExcept ?? {}, account)),
  }
}

/**
 * Whether the project is due to be deleted from the remote with that account: it is in `purge`, or it is not the
 * project that `purgeExcept` keeps.
 */
function isPurging(state: CloudBackupState, account: string, project: string): boolean {
  const keep = state.purgeExcept?.[account]

  return (state.purge?.[account] ?? []).includes(project) || (keep !== undefined && keep !== project)
}

/** The projects this install has synced with that account. */
function syncedProjectsOf(state: CloudBackupState, account: string): string[] {
  const projects: string[] = []

  for (const key of Object.keys(state.projects)) {
    const parsed = splitProjectKey(key)

    if (parsed?.account === account) {
      projects.push(parsed.project)
    }
  }

  return projects
}

/** The `purgeExcept` field. Not included when empty. */
function purgeExceptField(purgeExcept: Record<string, string>): { purgeExcept?: Record<string, string> } {
  return Object.keys(purgeExcept).length > 0 ? { purgeExcept } : {}
}

/** The `purge` field. Not included when empty (so that the state has the same shape as before the delete). */
function purgeField(purge: Record<string, string[]>): { purge?: Record<string, string[]> } {
  return Object.keys(purge).length > 0 ? { purge } : {}
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const copy = { ...record }
  delete copy[key]
  return copy
}

/**
 * The analytics event `cloud_backup` (2026-11-03). It carries only `outcome` and closed values, never emails, projects,
 * or the names and values of quick queries. It does not wait and does not throw. It is a background event, so
 * `$current_url` is not attached. The list of values is in docs/analytics.md.
 */
function report(
  outcome: string,
  props: { scope?: 'settings' | 'project'; count?: number; failure_reason?: string; from?: CloudBackupEnableFrom } = {},
) {
  track('cloud_backup', { outcome, ...props }).catch((e) => console.log(e))
}

function appVersion(): string {
  try {
    return browser.runtime.getManifest().version
  } catch {
    return ''
  }
}
