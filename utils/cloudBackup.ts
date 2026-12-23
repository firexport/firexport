import { hasCloudBackupInBuild } from '../scripts/cloud-backup-release.mjs'
import { AUTH_USERS_TABLE_KEY } from './authUsersTable'
import { DISPLAY_OPTIONS_KEY } from './displayOptions'
import { EXPORT_OPTIONS_KEY } from './exportOptions'
import { GOOGLE_API_ERRORS, GOOGLE_PROJECT_PATTERN, GoogleApiError, fromMessageError } from './googleApi'
import { LIST_FIELDS_KEY, listFieldsProjectOf, toStoredListFields } from './listFields'
import { IS_OFFICIAL_BUILD } from './officialBuild'
import { QUERY_EXPLAIN_VIEW_KEY } from './queryExplainView'
import { QUICK_QUERIES_KEY } from './quickQuery'
import { READ_METER_TAB_HIDDEN_KEY } from './readMeter'

// The contract of the cloud save of quick queries and settings (2026-11-03).
// The background (cloudBackup/), the popup (AccountView.tsx, SettingsView.tsx) and the console's visit
// (app.content/cloudBackupVisit.ts) share it. It holds only keys, shapes and pure functions: tokens and network
// requests never leave the background (the same rule as utils/googleApi.ts).
//
// **Local is the source of truth.** The screens still read and write only `storage.local`. The backup syncs those
// values to Firexport's own Firestore (`cloudBackupTarget` per build, a named database `backups`). The paths are
// `backups/{email}` (settings) and `backups/{email}/projects/{project}` (the quick queries of that project), and every
// document has `owner` (the `sub` of the Google account) and `expireAt` (time of the write + 24 months, by design). The
// rules are in firebase/backups/firestore.rules.
//
// **In the first version**: turning on, turning off and deleting in the popup, an upload on every change (settings as a
// whole, quick queries by read, merge and write), and the account of a project as reported by the console.
// **Not in the first version**: the silent probe of a new install, pulling remote quick queries into local storage, the
// toast, the analytics event.

/**
 * The storage.local key that holds the state. It is a contract (changing it silently turns off a backup that is on).
 */
export const CLOUD_BACKUP_KEY = 'cloudBackup'

/**
 * The settings keys that are backed up. Only these six (the display settings were added on 2026-11-20, the fields shown
 * in the panel list and the columns of the Authentication user table on 2026-12-10).
 * The user table columns (utils/authUsersTable.ts) are only fixed words, so they are not split by account (same as the
 * display settings).
 * Only the shown fields **differ per account**: their scope contains a project and their values are field names (the
 * user's data), so the settings document of an account carries only those of the projects the console opened with that
 * account (`settingsBundleFor`). It is the same reason quick queries are split by the console account of the project.
 */
export const CLOUD_BACKUP_SETTINGS_KEYS = [
  EXPORT_OPTIONS_KEY,
  QUERY_EXPLAIN_VIEW_KEY,
  READ_METER_TAB_HIDDEN_KEY,
  DISPLAY_OPTIONS_KEY,
  LIST_FIELDS_KEY,
  AUTH_USERS_TABLE_KEY,
] as const

export type CloudBackupSettingsKey = (typeof CLOUD_BACKUP_SETTINGS_KEYS)[number]

/** The keys whose change wakes up the upload: the six settings and the quick queries. */
export const CLOUD_BACKUP_WATCHED_KEYS: readonly string[] = [...CLOUD_BACKUP_SETTINGS_KEYS, QUICK_QUERIES_KEY]

/** The `schema` of the remote document. A document with a larger one is not pulled, merged or uploaded. */
export const CLOUD_BACKUP_SCHEMA = 1

/** Retention period: 24 months from the last write (decided 2026-11-03). The rules accept only this value ±5 days. */
export const CLOUD_BACKUP_RETENTION_DAYS = 730

/** A scope last synced longer ago than this is written again even when its hash is the same, to extend `expireAt`. */
export const CLOUD_BACKUP_REFRESH_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Upper limit, in UTF-8 bytes, of the JSON text carried in one document (Firestore's 1 MiB minus the share of the names
 * and the other fields).
 */
export const CLOUD_BACKUP_MAX_BYTES = 1_000_000

/** Changes are collected for this long before they are sent. */
export const CLOUD_BACKUP_DEBOUNCE_MS = 2_000

/** Upper limit of the project → account table reported by the console. Beyond it, no new project is added. */
export const CLOUD_BACKUP_CONSOLE_PROJECTS_LIMIT = 1000

/**
 * How long the result of the automatic turn-on (no consent, turned off on another device) is trusted. After that the
 * email is checked again: access may have been allowed, or it may have been turned on on another device, in the
 * meantime.
 */
export const CLOUD_BACKUP_PROBE_RETRY_MS = 24 * 60 * 60 * 1000

/**
 * Where each build writes (2026-11-03: dev builds write to the `firexport---dev` project). The keys are web API keys
 * used only by the extension. They are public values; the API restriction is `identitytoolkit.googleapis.com` alone,
 * and there is no application restriction (the UUID of Firefox's `moz-extension://` differs per browser). The prod key
 * was added in the evening of 2026-11-03, so whether the feature appears in a production build is now decided only by
 * the switch (`CLOUD_BACKUP_RELEASE`). If the key is empty, the feature does not appear in that build
 * (`hasCloudBackup`).
 *
 * The two values stay inside the branches instead of in one object: when the build replaces `import.meta.env.DEV` with
 * a constant, the unused side drops out of the bundle (so the production bundle does not carry the key of the dev
 * project).
 */
export function cloudBackupTarget(): CloudBackupTarget {
  if (import.meta.env.DEV) {
    return { projectId: 'firexport---dev', apiKey: 'AIzaSyBw0jC9gY5G27_bGvqS8cX3s9_litwcDEI' }
  }

  return { projectId: 'firexport---prod', apiKey: 'AIzaSyBc23kiWzAHyKV2ONG33b9lKCzorwSMbec' }
}

export type CloudBackupTarget = { projectId: string; apiKey: string }

/**
 * Whether this build has cloud save: it is an official build, the switch (scripts/cloud-backup-release.mjs) is on, and
 * the key for that build exists.
 */
export function hasCloudBackup(): boolean {
  return (
    IS_OFFICIAL_BUILD &&
    hasCloudBackupInBuild(import.meta.env.DEV ? 'development' : 'production') &&
    cloudBackupTarget().apiKey !== ''
  )
}

// ── State ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * On by default (2026-11-04). unset: no account has been turned on yet (no account is signed in). It turns on by itself
 * when it meets a console account that has given consent.
 * on: there is an account that is turned on (signed in). It still turns on another console account with consent when it
 * meets one. off: the user turned it off or deleted it **in an old build**. Turning off and deleting have been gone
 * since 2026-11-06, so it no longer arises; it remains only as a record that nothing turns on by itself until the user
 * signs in. The old `probe` is read as `unset`.
 */
export type CloudBackupMode = 'unset' | 'on' | 'off'

/**
 * Why the automatic turn-on could not turn on that email: there is no consent marker, or it was turned off on another
 * device (old builds). From 2026-11-04 to 11-06 there was also the "Don't save" of the allow row (`declined`), removed
 * on 2026-11-06. A `declined` left in an old install is dropped on read (the next visit probes again).
 */
export type CloudBackupProbeResult = 'no_consent' | 'off_elsewhere'

/**
 * The record of a sync. `hash` is the hash of the local bundle at that time, `updateTime` is that of the remote
 * document (used as the precondition), `at` is when it was synced (epoch ms).
 */
export type CloudBackupSynced = { hash: string; updateTime: string; at: number }

/**
 * The sync record of a project. `sentIds` are the `id`s of the quick queries this install last sent, the basis for
 * removing deleted ones from the remote.
 */
export type CloudBackupProjectSynced = CloudBackupSynced & { sentIds: string[]; pulled: boolean }

/** Pauses and errors per account. This is the error row in the popup. */
export const CLOUD_BACKUP_ISSUES = [
  /**
   * The user has to go through the sign-in window again (the silent sign-in failed for a reason such as an account
   * mismatch). Since 2026-11-06 a grant that is gone (signed out on another computer) is not this but a sign-out: that
   * account is removed (cloudBackup/engine.ts).
   */
  'reconnect',
  /**
   * The remote saved data was deleted (deletion in an old build, or by the operator). This account has been signed out;
   * the issue stays once, outside the accounts that are on.
   */
  'deleted_elsewhere',
  /** The backup was made by a newer version of Firexport, so an update is needed. */
  'schema_newer',
  /** The document is too large (the quick queries of one project are close to 1 MB). */
  'too_large',
  /** The network or Google was briefly unavailable. It is retried on the next trigger. */
  'unreachable',
  /** The rules or the server rejected it. If that continues, uploads rest until the browser is started again. */
  'rejected',
] as const

export type CloudBackupIssueCode = (typeof CLOUD_BACKUP_ISSUES)[number]

export type CloudBackupIssue = { code: CloudBackupIssueCode; at: number }

export type CloudBackupState = {
  schema: 1
  mode: CloudBackupMode
  /**
   * The accounts that are on (lowercase emails, turned on automatically or by the user). Each account has a settings
   * document.
   */
  accounts: string[]
  /**
   * The accounts reported by the console, recorded even when cloud save is off (they stay on this device). `projects`
   * is the console account that last opened each project.
   */
  console: { account: string | null; projects: Record<string, string> }
  /** The key is the account. */
  settings: Record<string, CloudBackupSynced>
  /** The key is `account/project` (`projectKeyOf`). */
  projects: Record<string, CloudBackupProjectSynced>
  /** Emails the automatic turn-on could not turn on, and why. Temporary failures are not recorded. */
  probed: Record<string, { result: CloudBackupProbeResult; at: number }>
  /** Pauses and errors per account. */
  issues: Record<string, CloudBackupIssue>
  /**
   * Project documents to delete from the remote: the key is the account, the value the projects (2026-11-20). When a
   * free user switched the active project, the quick queries of the previous project were deleted from the remote of
   * every account that is on (background/google/projectSwitch.ts). Since 2026-12-13 nothing new is recorded here
   * (`purgeExcept` replaces it); the comparison finishes and removes what the previous version recorded and has not
   * deleted yet. The field is absent when empty.
   */
  purge?: Record<string, string[]>
  /**
   * Deletes from the remote every project document **other than** this project's: the key is the account, the value the
   * project to keep (2026-12-13). When a free user switches the active project, the quick queries outside the new
   * active project are deleted from the remote of every account that is on (background/google/projectSwitch.ts, which
   * also deletes the local ones). The comparison reads the remote list, deletes them and removes the entry; without a
   * network the next comparison tries again. The field is absent when empty.
   */
  purgeExcept?: Record<string, string>
}

export function emptyCloudBackupState(mode: CloudBackupMode = 'unset'): CloudBackupState {
  return {
    schema: 1,
    mode,
    accounts: [],
    console: { account: null, projects: {} },
    settings: {},
    projects: {},
    probed: {},
    issues: {},
  }
}

/**
 * Turns the stored value into a state. Fields of an unknown shape are dropped: only this extension writes the state,
 * and if it is wrong an empty state is the safest (nothing is uploaded).
 */
export function toCloudBackupState(stored: unknown): CloudBackupState {
  if (!isRecord(stored) || stored.schema !== 1) {
    return emptyCloudBackupState()
  }

  const mode: CloudBackupMode = stored.mode === 'on' || stored.mode === 'off' ? stored.mode : 'unset'
  const accounts = Array.isArray(stored.accounts)
    ? [...new Set(stored.accounts.filter((item): item is string => typeof item === 'string' && isEmail(item)))]
    : []
  const consoleRecord = isRecord(stored.console) ? stored.console : {}
  const consoleProjects: Record<string, string> = {}

  for (const [project, account] of Object.entries(isRecord(consoleRecord.projects) ? consoleRecord.projects : {})) {
    if (isProjectId(project) && typeof account === 'string' && isEmail(account)) {
      consoleProjects[project] = account
    }
  }

  const settings: Record<string, CloudBackupSynced> = {}

  for (const [account, synced] of Object.entries(isRecord(stored.settings) ? stored.settings : {})) {
    const parsed = toSynced(synced)

    if (isEmail(account) && parsed) {
      settings[account] = parsed
    }
  }

  const projects: Record<string, CloudBackupProjectSynced> = {}

  for (const [key, synced] of Object.entries(isRecord(stored.projects) ? stored.projects : {})) {
    const parsed = toSynced(synced)
    const record = synced as Record<string, unknown>

    if (parsed && splitProjectKey(key) && Array.isArray(record.sentIds)) {
      projects[key] = {
        ...parsed,
        sentIds: record.sentIds.filter((id): id is string => typeof id === 'string'),
        pulled: record.pulled === true,
      }
    }
  }

  const probed: CloudBackupState['probed'] = {}

  for (const [email, value] of Object.entries(isRecord(stored.probed) ? stored.probed : {})) {
    if (
      isEmail(email) &&
      isRecord(value) &&
      (value.result === 'no_consent' || value.result === 'off_elsewhere') &&
      typeof value.at === 'number'
    ) {
      probed[email] = { result: value.result, at: value.at }
    }
  }

  const issues: Record<string, CloudBackupIssue> = {}

  for (const [account, value] of Object.entries(isRecord(stored.issues) ? stored.issues : {})) {
    if (
      isEmail(account) &&
      isRecord(value) &&
      CLOUD_BACKUP_ISSUES.includes(value.code as CloudBackupIssueCode) &&
      typeof value.at === 'number'
    ) {
      issues[account] = { code: value.code as CloudBackupIssueCode, at: value.at }
    }
  }

  return {
    schema: 1,
    mode,
    accounts,
    console: {
      account:
        typeof consoleRecord.account === 'string' && isEmail(consoleRecord.account) ? consoleRecord.account : null,
      projects: consoleProjects,
    },
    settings,
    projects,
    probed,
    issues,
    ...purgeOf(stored.purge, accounts),
    ...purgeExceptOf(stored.purgeExcept, accounts),
  }
}

/**
 * The stored `purge`: only entries of accounts that are on, and only well-formed project IDs. If nothing is left, the
 * field is not included.
 */
function purgeOf(stored: unknown, accounts: string[]): { purge?: Record<string, string[]> } {
  const purge: Record<string, string[]> = {}

  for (const [account, projects] of Object.entries(isRecord(stored) ? stored : {})) {
    const valid = Array.isArray(projects) ? [...new Set(projects.filter((project) => isProjectId(project)))] : []

    if (accounts.includes(account) && valid.length > 0) {
      purge[account] = valid
    }
  }

  return Object.keys(purge).length > 0 ? { purge } : {}
}

/**
 * The stored `purgeExcept`: only entries of accounts that are on, and only well-formed project IDs. If nothing is left,
 * the field is not included.
 */
function purgeExceptOf(stored: unknown, accounts: string[]): { purgeExcept?: Record<string, string> } {
  const purgeExcept: Record<string, string> = {}

  for (const [account, project] of Object.entries(isRecord(stored) ? stored : {})) {
    if (accounts.includes(account) && typeof project === 'string' && isProjectId(project)) {
      purgeExcept[account] = project
    }
  }

  return Object.keys(purgeExcept).length > 0 ? { purgeExcept } : {}
}

/** `account/project`. Neither an email nor a project ID contains `/` (`GOOGLE_PROJECT_PATTERN`). */
export function projectKeyOf(account: string, project: string): string {
  return `${account}/${project}`
}

export function splitProjectKey(key: string): { account: string; project: string } | null {
  const slash = key.indexOf('/')

  if (slash === -1) {
    return null
  }

  const account = key.slice(0, slash)
  const project = key.slice(slash + 1)

  return isEmail(account) && isProjectId(project) ? { account, project } : null
}

// ── Bundles ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What goes into the `settings` text of the settings document: per key, the **raw value** from storage.local, or null
 * if there is none. It does not go through the validators (unknown fields survive the round trip).
 */
export type SettingsBundle = Record<CloudBackupSettingsKey, unknown>

export function settingsBundleOf(local: Record<string, unknown>): SettingsBundle {
  const bundle = {} as SettingsBundle

  for (const key of CLOUD_BACKUP_SETTINGS_KEYS) {
    bundle[key] = Object.hasOwn(local, key) && local[key] !== undefined ? local[key] : null
  }

  return bundle
}

/**
 * The bundle for the settings document of that account. Same as `settingsBundleOf`, except that the shown fields
 * (`panelListFields`) keep only the scopes of the projects the console opened **with that account** (`projects` is the
 * state's `console.projects`). If none are left it is null (no key). The scope values stay raw.
 */
export function settingsBundleFor(
  local: Record<string, unknown>,
  projects: Record<string, string>,
  account: string,
): SettingsBundle {
  return withListFieldsOf(settingsBundleOf(local), (project) => projects[project] === account)
}

/**
 * What to restore to this device from the remote bundle of that account. For the shown fields, it leaves out the scopes
 * of projects opened **with another account** on this device. Here those projects belong to that other account, so once
 * restored, the next upload would move the scope into that account's document (data would cross between accounts).
 * Scopes of projects never opened with any account are kept; after the restore they are recorded as this account's
 * (`settleSettings` in engine.ts).
 */
export function restorableSettings(
  remote: SettingsBundle,
  projects: Record<string, string>,
  account: string,
): SettingsBundle {
  return withListFieldsOf(remote, (project) => !Object.hasOwn(projects, project) || projects[project] === account)
}

/**
 * The projects that the shown fields of a remote bundle point to. Used to record restored scopes as that account's (so
 * that the next upload does not drop them).
 */
export function listFieldsProjectsOf(bundle: SettingsBundle): string[] {
  const projects = new Set<string>()

  for (const scope of Object.keys(toStoredListFields(bundle[LIST_FIELDS_KEY]))) {
    const project = listFieldsProjectOf(scope)

    if (project !== null) {
      projects.add(project)
    }
  }

  return [...projects]
}

/**
 * Keeps only the scopes of the projects that `keep` accepts in the shown fields of a bundle. Anything that is not
 * shaped like a scope is dropped. null if nothing is left.
 */
function withListFieldsOf(bundle: SettingsBundle, keep: (project: string) => boolean): SettingsBundle {
  const stored = bundle[LIST_FIELDS_KEY]
  const kept: Record<string, unknown> = {}

  if (isRecord(stored)) {
    for (const [scope, fields] of Object.entries(stored)) {
      const project = listFieldsProjectOf(scope)

      if (project !== null && keep(project)) {
        kept[scope] = fields
      }
    }
  }

  return { ...bundle, [LIST_FIELDS_KEY]: Object.keys(kept).length > 0 ? kept : null }
}

/** Turns the remote `settings` text into a bundle. null if it cannot be read; that document is not restored. */
export function parseSettingsBundle(text: string): SettingsBundle | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  if (!isRecord(parsed)) {
    return null
  }

  return settingsBundleOf(parsed)
}

/**
 * The settings to write locally on the first sync, decided **per key**. Only keys missing locally take the remote
 * value; for keys that exist locally, local wins. If the remote is null too, nothing is written. The result is passed
 * as is to a storage.local set.
 *
 * Only the shown fields are decided **per scope**: they are chosen separately for each collection, so having chosen
 * some for one collection on this device must not keep the others from being restored. Only scopes missing locally are
 * added from the remote; for existing scopes, local wins.
 */
export function settingsToRestore(local: Record<string, unknown>, remote: SettingsBundle): Record<string, unknown> {
  const restore: Record<string, unknown> = {}

  for (const key of CLOUD_BACKUP_SETTINGS_KEYS) {
    if (key === LIST_FIELDS_KEY) {
      const merged = mergedListFields(local[key], remote[key])

      if (merged !== null) {
        restore[key] = merged
      }

      continue
    }

    const missing = !Object.hasOwn(local, key) || local[key] === undefined

    if (missing && remote[key] !== null && remote[key] !== undefined) {
      restore[key] = remote[key]
    }
  }

  return restore
}

/**
 * The value with the remote scopes that are missing locally added. null if there is nothing to add (nothing is
 * written). Remote values are normalized to the shape the console reads before they are added (`toStoredListFields`:
 * strings only, no duplicates, up to the limit), and anything not shaped like a scope is dropped. A local value that is
 * not an object counts as missing.
 */
function mergedListFields(local: unknown, remote: unknown): Record<string, unknown> | null {
  const base = isRecord(local) ? local : {}
  const added: Record<string, string[]> = {}

  for (const [scope, fields] of Object.entries(toStoredListFields(remote))) {
    if (!Object.hasOwn(base, scope) && listFieldsProjectOf(scope) !== null) {
      added[scope] = fields
    }
  }

  return Object.keys(added).length > 0 ? { ...base, ...added } : null
}

/**
 * Groups the stored `quickQueries` array by the items' `project`. Items stay **exactly as stored**: fields this build
 * does not know survive the round trip too. Items whose `project` cannot be read are not uploaded (they stay local).
 */
export function quickQueriesByProject(stored: unknown): Map<string, unknown[]> {
  const byProject = new Map<string, unknown[]>()

  if (!Array.isArray(stored)) {
    return byProject
  }

  for (const item of stored) {
    const project = isRecord(item) && typeof item.project === 'string' ? item.project : ''

    if (!isProjectId(project)) {
      continue
    }

    const list = byProject.get(project)

    if (list) {
      list.push(item)
    } else {
      byProject.set(project, [item])
    }
  }

  return byProject
}

/** The `id` of an item. null if it is not a string or is empty. */
export function itemIdOf(item: unknown): string | null {
  return isRecord(item) && typeof item.id === 'string' && item.id !== '' ? item.id : null
}

/**
 * The merge for an upload: the remote is the union of the devices. After all local items it appends the remote items
 * **whose `id` is neither local nor in `sentIds`** (made by another device). An item that is in `sentIds` but not local
 * was deleted by this install, so it is left out. Remote items whose `id` cannot be read cannot be told apart, so they
 * are kept. A pure function.
 */
export function mergeForPush(local: unknown[], remote: unknown[], sentIds: readonly string[]): unknown[] {
  const localIds = new Set(local.map(itemIdOf).filter((id): id is string => id !== null))
  const sent = new Set(sentIds)
  const merged = [...local]

  for (const item of remote) {
    const id = itemIdOf(item)

    if (id === null || (!localIds.has(id) && !sent.has(id))) {
      merged.push(item)
    }
  }

  return merged
}

/**
 * The items to carry in a pull (remote → local): remote items whose `id` is neither local nor in `sentIds`. An item in
 * `sentIds` but not local was deleted by this install (possibly before the upload), so it is not brought back. Items
 * whose `id` cannot be read are not carried, because there is no telling whether they are the same. A pure function.
 */
export function itemsToPull(local: unknown[], remote: unknown[], sentIds: readonly string[]): unknown[] {
  const skip = new Set([...local.map(itemIdOf).filter((id): id is string => id !== null), ...sentIds])
  const pulled: unknown[] = []

  for (const item of remote) {
    const id = itemIdOf(item)

    if (id !== null && !skip.has(id)) {
      skip.add(id)
      pulled.push(item)
    }
  }

  return pulled
}

/** Turns the remote `quickQueries` text into an array. null if it cannot be read. */
export function parseQuickQueriesText(text: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(text)

    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * The fingerprint of a bundle: SHA-256 of its JSON text. Order counts too (the stored order is the order on screen).
 */
export async function hashOf(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length
}

// ── Paths ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The email in the path: the `email` of the Firebase token, normalized. Same shape as the console account
 * (firestore/identity.ts).
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isEmail(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 320 &&
    value.includes('@') &&
    !value.includes('/') &&
    value === normalizeEmail(value)
  )
}

export function isProjectId(value: string): boolean {
  return GOOGLE_PROJECT_PATTERN.test(value) && !value.includes('/')
}

// ── Messages ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type CloudBackupAccountStatus = {
  account: string
  /** The number of projects uploaded under this account that have quick queries. */
  projects: number
  /** The last time all scopes of this account were in sync. null if some scope has not been sent yet. */
  syncedAt: number | null
  /** Some scope has not been sent yet. */
  pending: boolean
  issue: CloudBackupIssue | null
}

export type CloudBackupStatus = {
  /** Whether it can be used in this build. */
  available: boolean
  mode: CloudBackupMode
  accounts: CloudBackupAccountStatus[]
  /**
   * The number of projects that have quick queries but whose account is unknown because they have not been opened in
   * the console since this feature came out. Opening them in the console backs them up.
   */
  waitingForConsole: number
  /**
   * Projects opened with a console account that is not turned on. They are uploaded once that account is turned on too.
   */
  otherAccounts: { account: string; projects: number }[]
  /** Errors that remain even after turning off (such as deleted on another device). */
  issues: { account: string; issue: CloudBackupIssue }[]
  /** The console account seen last: the `login_hint` for turning on. */
  consoleAccount: string | null
  /**
   * Console accounts that are not signed in: those the automatic turn-on looked up, or the console account seen last,
   * that are not signed in (2026-11-06; it merges the earlier three, `consentNeeded`, `offElsewhere` and `declined`,
   * into one). These are the "Not signed in [Sign in]" rows of the popup's account screen.
   */
  signedOut: string[]
}

/**
 * Where the user turned on (signed in to) cloud save: `from` of the `cloud_backup` analytics event. The popup's screen,
 * the allow row of the console's quick query list, the allow row of the settings (the console dialog and the popup
 * settings view).
 * Since 2026-11-06 there are two more: signing in from a write feature's dialog (`feature`) and the popup's Google
 * account screen (`account`). Those two are told apart by who sent `googleConnect` (the message does not choose; the
 * list below is the values a message may carry). 2026-12-10: the sign-in row at the end of the Panel view's "Fields in
 * list" box (`list_fields`), and the one at the end of the "Columns" box of the Authentication user table
 * (`auth_columns`).
 */
export type CloudBackupEnableFrom =
  | 'popup'
  | 'quick_queries'
  | 'settings'
  | 'list_fields'
  | 'auth_columns'
  | 'feature'
  | 'account'

export const CLOUD_BACKUP_ENABLE_FROM: readonly CloudBackupEnableFrom[] = [
  'popup',
  'quick_queries',
  'settings',
  'list_fields',
  'auth_columns',
]

/**
 * The remote quick queries that the console tab adds locally (the visit response). With `started`, this visit turned on
 * cloud save for that account by itself, either by restoring a remote backup (`restored`) or by creating a new one
 * (`created`). The toast says that too. The tab adds the items inside the lock and then reports with
 * `cloudBackupPulled`.
 */
export type CloudBackupPull = {
  account: string
  project: string
  items: unknown[]
  started: 'created' | 'restored' | null
}

export type CloudBackupMessages = {
  cloudBackupStatus: { req: Record<string, never>; res: CloudBackupStatus }
  /**
   * Opens a window, only from where the user clicked on an extension page (the popup's cloud save screen or settings
   * view). With `account` it uses that account (allow, reconnect); without it, the last console account is the hint.
   * `from` is only for analytics (`popup` when missing).
   */
  cloudBackupEnable: { req: { account?: string; from?: CloudBackupEnableFrom }; res: CloudBackupStatus }
  /**
   * The (project, account) reported by a console tab. Only the content script of the console's top frame sends it. If
   * that account is not on, turning it on silently is attempted (on by default). With `firestore` (a Firestore screen
   * of that project) it also checks whether it is time to pull the remote quick queries; if there are any, they are the
   * `pull` of the response. `signInNeeded` means that account is not signed in, and the console shows the sign-in row
   * (since 2026-11-06 always when not signed in; the earlier `consentNeeded` was only for when the automatic turn-on
   * found no consent marker).
   */
  cloudBackupVisit: {
    req: { project: string; account: string; firestore?: boolean }
    res: { recorded: boolean; pull: CloudBackupPull | null; signInNeeded: boolean }
  }
  /**
   * "Sign in and remember settings", clicked by the user in the console's sign-in row (the end of the quick query list,
   * the export settings dialog) (2026-11-06; before that "Sign in", and before 11-06 "Save to cloud"). Opens a window.
   * Only the content script of the console's top frame sends it, and that side checks with `isUserGesture` that it is a
   * click by the user. `account` is the console account of that tab (a hint). `enabled` if it was turned on.
   */
  cloudBackupAllow: { req: { account: string; from: CloudBackupEnableFrom }; res: { enabled: boolean } }
  /** The console tab added the pulled items locally. Only the content script of the console's top frame sends it. */
  cloudBackupPulled: { req: { project: string; account: string; ids: string[] }; res: { recorded: boolean } }
}

export async function requestCloudBackup<T extends keyof CloudBackupMessages>(
  type: T,
  data: CloudBackupMessages[T]['req'],
): Promise<CloudBackupMessages[T]['res']> {
  const response = await browser.runtime.sendMessage({ type, data })

  if (response.error) {
    throw fromMessageError(response.error)
  }

  return response.data
}

/** Throws if this build does not have it. It comes first in every backup message of the background. */
export function assertCloudBackupAvailable(): void {
  if (!hasCloudBackup()) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.unavailable, 'cloud backup')
  }
}

function toSynced(value: unknown): CloudBackupSynced | null {
  if (
    !isRecord(value) ||
    typeof value.hash !== 'string' ||
    typeof value.updateTime !== 'string' ||
    typeof value.at !== 'number'
  ) {
    return null
  }

  return { hash: value.hash, updateTime: value.updateTime, at: value.at }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
