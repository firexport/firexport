import { useId } from 'react'

import { CLOUD_BACKUP_KEY, requestCloudBackup } from '../../utils/cloudBackup'
import type { CloudBackupAccountStatus, CloudBackupIssueCode, CloudBackupStatus } from '../../utils/cloudBackup'
import {
  GOOGLE_ACCOUNTS_KEY,
  GOOGLE_API_ERRORS,
  GOOGLE_API_SCOPES,
  GoogleApiError,
  requestGoogleApi,
} from '../../utils/googleApi'
import type { GoogleApiMessages, GoogleApiScope, GoogleConnection } from '../../utils/googleApi'
import { GOOGLE_FREE_PROJECT_KEY } from '../../utils/googleProject'
import { useMessages } from '../../utils/i18n/current'
import { PRIVACY_URL } from '../../utils/i18n/locale'
import { LICENSE_WATCH_KEYS } from '../../utils/pass'
import { BackIcon, ErrorIcon } from '../app.content/ui/icons'

// The Google account screen (2026-11-06). It merges the earlier Google account view (GoogleAccountView.tsx: connect and
// disconnect) and the cloud save view (BackupView.tsx: turn on, turn off, delete). By design there are two things,
// **signing in and allowing access**: quick queries and settings are saved to a signed-in account (there is no switch
// to turn that off), and once access is allowed, it is used for things like importing and editing. Several accounts can
// be signed in. Signing out has one meaning: on every computer (it revokes the Google grant). There is no delete on the
// screen. There is no explanatory text (by design): this screen has only names, states, buttons and errors. The link to
// the privacy policy at the end replaces the list of facts that was removed.
//
// There are three kinds of account rows.
//  - **A signed-in account**: the email and [Sign out], small text (the number of projects; until 2026-11-20 also '·
//    time of the last save / waiting to save'), a paused line, and for each permission either ✓ name or name [Allow
//    access].
//    Since 2026-11-20 the number of projects is **the number of Firebase projects that account can see** (the rows of
//    that account in `googleProjectList`; left out when the project list permission is missing or the list could not be
//    read). Before that it was the number of projects whose quick queries were saved to the cloud (`projects` of
//    `cloudBackupStatus`).
//  - **An account that only gave access** (an old account that was only 'connected'; an edge case): the email and [Sign
//    out], 'Not signed in [Sign in]', and ✓ names of the permissions it gave. There is no [Allow access] (access is not
//    requested without signing in).
//  - **A console account that is not signed in** (a project was opened with it, the automatic turn-on looked it up, or
//    it is the last console account; `signedOut` in the status): the email and 'Not signed in [Sign in]'.
//
// Messages sent: on opening, `googleConnections` and `cloudBackupStatus`; from the buttons, `googleConnect` (signing in
// without a scope, allowing access with that scope; the window always asks for sign-in as well) and `googleDisconnect`
// (signing out). **When the window opens, this popup closes.** The work runs to its end in the background and stays in
// the status, so the result is visible when the popup is opened again (the notice line that said so was removed). It
// listens to the keys of the connection list and of cloud save and reads again when they change. It sends no analytics
// events (the popup sends only the one `ui_view` of main.tsx).
//
// **The active project field below the account rows** (2026-11-18, `ActiveProject`). Free works in one project only
// (the active project, utils/googleProject.ts): all features since 2026-12-13, and before that only the features that
// use Google access. **This is the only place to change it** (the third version of the same day). The field is 'Active
// project' and one select: it shows the project that is active now, and picking another changes it right away
// (`googleFreeProjectSet`). The projects to pick from are all Firebase projects visible to the accounts that gave the
// `projects` scope (`firebase.readonly`) (`googleProjectList`). The window that asks for data access requests that
// scope together with it (`withProjectList` of the background). For an account that gave data access before that,
// 'Project list [Allow access]' appears in the permission list of the account row (the same place as the other
// permissions). Without that scope the select holds only the current active project. On Advanced it says 'All
// projects'.
// Until 2026-12-13 the field was missing when there was neither a permission nor an active project; now it is always
// shown (also without signing in). It asks again when the free project (`storage.local`) or the license
// (`storage.sync`) changes, and reads the list again when the accounts that gave `projects` change. While the list is
// being read or the project is being changed, the select is disabled and a spinner turns in place of its arrow
// (`aria-busy`). The first and second versions of the same day had a button that picked the project of the current tab,
// and [Activate all projects].
// **2026-11-20: one line below the select, only when the project cannot be changed for lack of the project list
// permission** ('Allow Project list access to change the active project.'). The button that allows it is 'Project list
// [Allow access]' in the account row above. This is when no account gave `projects`; if one did but the list has
// nothing to pick, that is not a permission problem, so nothing is said. **2026-11-21: an account recorded as having
// given it, for which Google answered that access must be allowed again when the list was read (`reconnect` of
// `googleProjectList`), counts as not having given it** ([Allow access] appears in the account row again, and this line
// is decided without that account). It does not exist on Advanced. The first version of the same day always said, on
// Basic, 'The free plan can activate only one project, and … only in the active project.' (removed).
// **2026-11-20: the select is grouped by account.** Projects belong to accounts, so it shows which account each one is
// from. Each row of `googleProjectList` carries the accounts that returned the project (`accounts`), and the select has
// one `<optgroup label={account}>` per account (in the order of the connection list; a project shared by several
// accounts appears in each group). An active project that is not in the list goes at the very top, outside any group.
// For a short time that day this field was moved to an entry row of the account screen and a subscreen, and then moved
// back here. For a short time there was also a line below the select with the account of the current project; it was
// removed (an account alone does not make clear what it is).
// **2026-11-20: when a Free user changes the project, the quick queries of the previous project are deleted and the
// settings go back to their defaults**, and the warning appears on every change. Picking another project in the select
// does not change it right away but shows a warning below it (the same look as `.confirm` for deactivating a license:
// 'Changing the active project deletes your settings.' with [Cancel] and [Activate {new ID}]; just one sentence on what
// is deleted and when). `googleFreeProjectSet` of the background does the deleting and the change
// (google/projectSwitch.ts). The first pick, when there was no active project, does not ask (there is nothing to
// delete).

/** The permissions this screen shows, in the order of the scope names. */
const PERMISSIONS = Object.keys(GOOGLE_API_SCOPES) as GoogleApiScope[]

type Row =
  | { kind: 'signedIn'; account: string; scopes: GoogleApiScope[]; cloud: CloudBackupAccountStatus | null }
  | { kind: 'permissionOnly'; account: string; scopes: GoogleApiScope[] }
  | { kind: 'signedOut'; account: string }

type Pending =
  | { kind: 'signIn'; account: string | null }
  | { kind: 'allow'; account: string; scope: GoogleApiScope }
  | { kind: 'signOut'; account: string }
  | null

type Failure = 'load' | 'cancelled' | 'signIn' | 'signOut'

/**
 * Turns the connection list and the cloud save status into account rows: signed-in accounts, accounts that only gave
 * access, console accounts that are not signed in, in that order.
 */
export function accountRows(connections: GoogleConnection[], status: CloudBackupStatus | null): Row[] {
  const cloud = new Map((status?.accounts ?? []).map((item) => [item.account, item]))
  const rows: Row[] = []
  const seen = new Set<string>()

  for (const connection of connections) {
    if (connection.signedIn === true || cloud.has(connection.account)) {
      rows.push({
        kind: 'signedIn',
        account: connection.account,
        scopes: connection.scopes,
        cloud: cloud.get(connection.account) ?? null,
      })
      seen.add(connection.account)
    }
  }

  // INFO: An account that is on in cloud save but not yet in the connection list (the next silent sign-in of that
  // account fills the list) is a signed-in account.
  for (const [account, item] of cloud) {
    if (!seen.has(account)) {
      rows.push({ kind: 'signedIn', account, scopes: [], cloud: item })
      seen.add(account)
    }
  }

  for (const connection of connections) {
    if (!seen.has(connection.account)) {
      rows.push({ kind: 'permissionOnly', account: connection.account, scopes: connection.scopes })
      seen.add(connection.account)
    }
  }

  const known = [...(status?.signedOut ?? []), ...(status?.otherAccounts ?? []).map((other) => other.account)]

  for (const account of known) {
    if (!seen.has(account)) {
      rows.push({ kind: 'signedOut', account })
      seen.add(account)
    }
  }

  return rows
}

export function AccountView({ onBack }: { onBack: () => void }) {
  const t = useMessages()
  const [connections, setConnections] = useState<GoogleConnection[] | null>(null)
  const [status, setStatus] = useState<CloudBackupStatus | null>(null)
  const [available, setAvailable] = useState(false)
  const [pending, setPending] = useState<Pending>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const projects = useProjectList(connections)

  const load = useCallback(async () => {
    try {
      const google = await requestGoogleApi('googleConnections', {})

      setConnections(google.connections)
      setAvailable(google.available)
    } catch (e) {
      console.log(e)
      setConnections([])
      setAvailable(false)
      setFailure('load')
    }

    // INFO: In a build without cloud save the status cannot be read, so the account rows are drawn from the connection
    // list alone (all of them come as signed-in accounts, google.message.ts).
    setStatus(await requestCloudBackup('cloudBackupStatus', {}).catch(() => null))
  }, [])

  useEffect(() => {
    load().catch((e) => console.log(e))

    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      if (
        areaName === 'local' &&
        (Object.hasOwn(changes, GOOGLE_ACCOUNTS_KEY) || Object.hasOwn(changes, CLOUD_BACKUP_KEY))
      ) {
        load().catch((e) => console.log(e))
      }
    }

    browser.storage.onChanged.addListener(onChanged)

    return () => {
      browser.storage.onChanged.removeListener(onChanged)
    }
  }, [load])

  const run = useCallback(
    async (next: Exclude<Pending, null>, action: () => Promise<unknown>, failed: Failure, after?: () => void) => {
      setPending(next)
      setFailure(null)

      try {
        await action()
        await load()
        after?.()
      } catch (e) {
        console.log(e)
        setFailure(e instanceof GoogleApiError && e.code === GOOGLE_API_ERRORS.consentCancelled ? 'cancelled' : failed)
      } finally {
        setPending(null)
      }
    },
    [load],
  )

  const signIn = (account: string | null) => {
    run(
      { kind: 'signIn', account },
      () => requestGoogleApi('googleConnect', account === null ? { scopes: [] } : { scopes: [], account }),
      'signIn',
    ).catch((e) => console.log(e))
  }

  const allow = (account: string, scope: GoogleApiScope) => {
    // INFO: For an account that has to allow access again (`reconnect`), the list is read again after it did. The
    // record of that account already says that it gave the scope, so the list would not be read again by itself even
    // when the connection list changes (the key of `useProjectList` is the accounts that gave `projects`).
    run(
      { kind: 'allow', account, scope },
      () => requestGoogleApi('googleConnect', { scopes: [scope], account }),
      'signIn',
      projects.reconnect.includes(account) ? projects.reload : undefined,
    ).catch((e) => console.log(e))
  }

  // INFO: Signing out does not ask for confirmation, because it can be undone (what was saved comes back on signing in
  // again).
  const signOut = (account: string) => {
    run({ kind: 'signOut', account }, () => requestGoogleApi('googleDisconnect', { account }), 'signOut').catch((e) =>
      console.log(e),
    )
  }

  const issueText = (code: CloudBackupIssueCode) => t.popup.backupIssues[code]
  const rows = connections === null ? [] : accountRows(connections, status)
  // The given permissions as the account row draws them (2026-11-21). An account for which Google answered, when the
  // project list was read, that access must be allowed again (`reconnect`) is drawn without that permission, whatever
  // the record on this device says; if it is signed in, 'Project list [Allow access]' appears again. Before that, it
  // kept its ✓ while only the list failed, and there was no button to allow access again.
  const grantedOf = (row: Exclude<Row, { kind: 'signedOut' }>): GoogleApiScope[] =>
    projects.reconnect.includes(row.account) ? row.scopes.filter((scope) => scope !== 'projects') : row.scopes
  const busy = pending !== null || connections === null || !available
  const anySignedIn = rows.some((row) => row.kind !== 'signedOut')

  // The small text in the row of a signed-in account: only the number of Firebase projects that account can see
  // (2026-11-20; before that it was the number of projects whose quick queries were saved to the cloud). The number
  // appears only when the account gave `projects` and the list has been read; if unknown, there is no line. The time of
  // the last save ('… saved', 'waiting to save') was removed the same day, by design.
  const detailOf = (row: Extract<Row, { kind: 'signedIn' }>): string =>
    grantedOf(row).includes('projects') && projects.list.status === 'ready'
      ? t.popup.accountProjects(
          projects.list.projects.filter((project) => project.accounts.includes(row.account)).length,
        )
      : ''

  const signInButton = (account: string) => (
    <button type="button" className="text-button" disabled={busy} onClick={() => signIn(account)}>
      {pending?.kind === 'signIn' && pending.account === account ? t.popup.googleConnecting : t.popup.googleConnect}
    </button>
  )

  const signOutButton = (account: string) => (
    <button type="button" className="text-button" disabled={busy} onClick={() => signOut(account)}>
      {pending?.kind === 'signOut' && pending.account === account
        ? t.popup.googleDisconnecting
        : t.popup.googleDisconnect}
    </button>
  )

  const failureText: Record<Failure, string> = {
    load: t.popup.googleLoadError,
    cancelled: t.popup.googleCancelled,
    signIn: t.popup.googleConnectError,
    signOut: t.popup.googleDisconnectError,
  }

  return (
    <main className="view account-view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.googleAccount}</span>
      </div>

      <div className="account-body">
        {rows.length > 0 ? (
          <ul className="account-list">
            {rows.map((row) => (
              <li key={row.account} className={`account-row ${row.kind}`}>
                <div className="account-head">
                  <span className="email" title={row.account}>
                    {row.account}
                  </span>
                  {row.kind === 'signedOut' ? null : signOutButton(row.account)}
                </div>

                {row.kind === 'signedIn' ? (
                  detailOf(row) !== '' ? (
                    <span className="detail">{detailOf(row)}</span>
                  ) : null
                ) : (
                  <div className="account-line">
                    <span className="detail">{t.popup.googleSignedOut}</span>
                    {signInButton(row.account)}
                  </div>
                )}

                {row.kind === 'signedIn' && row.cloud?.issue ? (
                  <div className="error-row" role="alert">
                    <span className="icon">
                      <ErrorIcon />
                    </span>
                    <span>{issueText(row.cloud.issue.code)}</span>
                    {row.cloud.issue.code === 'reconnect' ? signInButton(row.account) : null}
                  </div>
                ) : null}

                {row.kind === 'signedOut' ? null : (
                  <ul className="account-permissions">
                    {PERMISSIONS.filter((scope) => row.kind === 'signedIn' || grantedOf(row).includes(scope)).map(
                      (scope) => (
                        <li key={scope} className={grantedOf(row).includes(scope) ? 'granted' : undefined}>
                          <span>
                            {grantedOf(row).includes(scope) ? '✓ ' : ''}
                            {t.common.permissions[scope]}
                          </span>
                          {row.kind === 'signedIn' && !grantedOf(row).includes(scope) ? (
                            <button
                              type="button"
                              className="text-button"
                              disabled={busy}
                              onClick={() => allow(row.account, scope)}
                            >
                              {pending?.kind === 'allow' && pending.account === row.account && pending.scope === scope
                                ? t.popup.googleConnecting
                                : t.popup.googleAllowAccess}
                            </button>
                          ) : null}
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : null}

        <ActiveProject projects={projects} />

        {status?.issues.map(({ account, issue }) => (
          <div key={account} className="error-row" role="alert">
            <span className="icon">
              <ErrorIcon />
            </span>
            <span>
              {account} — {issueText(issue.code)}
            </span>
          </div>
        ))}
      </div>

      <div className="account-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => signIn(null)}>
          {pending?.kind === 'signIn' && pending.account === null
            ? t.popup.googleConnecting
            : anySignedIn
              ? t.popup.googleConnectAnother
              : t.popup.googleConnect}
        </button>
        {connections !== null && !available ? <p className="note">{t.popup.googleUnavailable}</p> : null}
        {failure ? (
          <div className="error-row" role="alert">
            <span className="icon">
              <ErrorIcon />
            </span>
            <span>{failureText[failure]}</span>
          </div>
        ) : null}
        <a className="privacy" href={PRIVACY_URL} target="_blank" rel="noopener">
          {t.popup.privacy}
        </a>
      </div>
    </main>
  )
}

type ProjectState = { licensed: boolean; freeProject: string | null }

type ProjectItem = GoogleApiMessages['googleProjectList']['res']['projects'][number]

type ProjectList =
  | { status: 'loading' }
  | { status: 'ready'; projects: ProjectItem[]; reconnect: string[] }
  | { status: 'failed' }

/** The answer of `googleFreeProject`. null if malformed, and then the field is not rendered. */
function projectStateOf(value: unknown): ProjectState | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }

  const { licensed, freeProject } = value as Record<string, unknown>

  if (typeof licensed !== 'boolean' || (freeProject !== null && typeof freeProject !== 'string')) {
    return null
  }

  return { licensed, freeProject }
}

/**
 * Only the well-formed rows of the `googleProjectList` answer. If `accounts` is missing or wrong, it is an empty list
 * (not grouped under any account).
 */
function projectItemsOf(value: unknown): ProjectItem[] {
  const projects = (value as { projects?: unknown } | null)?.projects

  return Array.isArray(projects)
    ? projects
        .filter(
          (item) =>
            typeof item?.projectId === 'string' && item.projectId !== '' && typeof item?.displayName === 'string',
        )
        .map((item) => ({
          projectId: item.projectId,
          displayName: item.displayName,
          accounts: Array.isArray(item.accounts)
            ? item.accounts.filter((account: unknown): account is string => typeof account === 'string')
            : [],
        }))
    : []
}

/**
 * The accounts in the `googleProjectList` answer that have to allow access again (2026-11-21). An empty list if missing
 * or wrong.
 */
function reconnectOf(value: unknown): string[] {
  const reconnect = (value as { reconnect?: unknown } | null)?.reconnect

  return Array.isArray(reconnect)
    ? reconnect.filter((account: unknown): account is string => typeof account === 'string')
    : []
}

/** One line of the select: 'name (ID)' if the name differs from the ID. */
function projectLabel(project: Pick<ProjectItem, 'projectId' | 'displayName'>): string {
  return project.displayName && project.displayName !== project.projectId
    ? `${project.displayName} (${project.projectId})`
    : project.projectId
}

/**
 * The current active project and the plan (`googleFreeProject`). Asked again when the free project (`storage.local`) or
 * the license (`storage.sync`) changes.
 */
function useProjectState(): { state: ProjectState | null; reload: () => Promise<void> } {
  const [state, setState] = useState<ProjectState | null>(null)

  const reload = useCallback(async () => {
    try {
      setState(projectStateOf(await requestGoogleApi('googleFreeProject', {})))
    } catch (e) {
      console.log(e)
      setState(null)
    }
  }, [])

  useEffect(() => {
    reload().catch((e) => console.log(e))

    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      if (
        (areaName === 'local' && Object.hasOwn(changes, GOOGLE_FREE_PROJECT_KEY)) ||
        (areaName === 'sync' && LICENSE_WATCH_KEYS.some((key) => Object.hasOwn(changes, key)))
      ) {
        reload().catch((e) => console.log(e))
      }
    }

    browser.storage.onChanged.addListener(onChanged)

    return () => {
      browser.storage.onChanged.removeListener(onChanged)
    }
  }, [reload])

  return { state, reload }
}

/**
 * The Firebase projects that the connected accounts can see (`googleProjectList`). This is the list of the active
 * project select, and since 2026-11-20 also the source of 'N projects' in the account rows (the number of rows of that
 * account). The account screen reads it once and gives it to both. `listAccountList` holds the accounts whose
 * `projects` scope can read the list (in the order of the connection list); an account that has to allow access again
 * (`reconnect`, 2026-11-21) is left out even if it gave the scope. `reload` reads the list again after that account has
 * allowed access again.
 */
function useProjectList(connections: GoogleConnection[] | null): {
  list: ProjectList
  listAccountList: string[]
  reconnect: string[]
  reload: () => void
} {
  const [list, setList] = useState<ProjectList>({ status: 'loading' })
  // The number of the last read that was sent. Answers of earlier reads are dropped (the accounts changed, it was read
  // again, or the screen was closed).
  const request = useRef(0)
  // The accounts that gave the `projects` scope, in the order of the connection list. The select groups by account in
  // this order.
  const scopedAccountList = (connections ?? [])
    .filter((connection) => connection.scopes.includes('projects'))
    .map((connection) => connection.account)
  // INFO: When the accounts that gave the `projects` scope change (the permission was allowed in the popup, or an
  // account signed out), the list is read again.
  const listAccounts = [...scopedAccountList].sort().join(' ')
  const connectionsLoaded = connections !== null
  const reconnect = list.status === 'ready' ? list.reconnect : []
  const listAccountList = scopedAccountList.filter((account) => !reconnect.includes(account))

  const reload = useCallback(() => {
    const id = ++request.current

    setList({ status: 'loading' })
    requestGoogleApi('googleProjectList', {}).then(
      (res) => {
        if (request.current === id) {
          setList({ status: 'ready', projects: projectItemsOf(res), reconnect: reconnectOf(res) })
        }
      },
      (e) => {
        console.log(e)

        if (request.current === id) {
          setList({ status: 'failed' })
        }
      },
    )
  }, [])

  useEffect(() => {
    // INFO: Waits while the connection list is not known yet. If no account gave `projects`, it does not ask (the
    // background does not call Google then either; this keeps the spinner from flickering).
    if (!connectionsLoaded) {
      setList({ status: 'loading' })
    } else if (listAccounts === '') {
      setList({ status: 'ready', projects: [], reconnect: [] })
    } else {
      reload()
    }

    return () => {
      request.current += 1
    }
    // INFO: The list depends on the accounts that gave `projects`, so it is read again only when that string changes.
  }, [connectionsLoaded, listAccounts, reload])

  return { list, listAccountList, reconnect, reload }
}

/**
 * The active project field (see the header comment). null if no answer was received. The account screen reads the list
 * for it (`useProjectList`).
 */
function ActiveProject({ projects }: { projects: ReturnType<typeof useProjectList> }) {
  const t = useMessages()
  const texts = t.googleProject
  const selectId = useId()
  const { state, reload } = useProjectState()
  const { list, listAccountList } = projects
  const listAccounts = listAccountList.join(' ')
  const [isChanging, setIsChanging] = useState(false)
  // The project a Free user picked but has not switched to yet, while the warning is shown (2026-11-20, see the header
  // comment).
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  // INFO: Always shown since 2026-12-13. The limit of Free is one active project (header comment of
  // utils/googleProject.ts), so the current active project ('None' if there is none) is shown even without signing in.
  // It is first set in the pricing dialog of the console ([Activate this project], without signing in), and it can be
  // changed only here (with sign-in and the project list permission).
  if (state === null) {
    return null
  }

  if (state.licensed) {
    return (
      <section className="active-project">
        <span className="active-project-label">{texts.activeLabel}</span>
        <span>{texts.allProjects}</span>
      </section>
    )
  }

  const freeProject = state.freeProject
  const listed = list.status === 'ready' ? list.projects : []
  const current = listed.find((project) => project.projectId === freeProject) ?? null
  // Grouped by account (2026-11-20, see the header comment): in the order of the accounts that returned the list, and
  // for each account the projects it can see. A project shared by several accounts appears in each of their groups.
  const groups = listAccountList
    .map((account) => ({ account, projects: listed.filter((project) => project.accounts.includes(account)) }))
    .filter((group) => group.projects.length > 0)
  const canChoose = listed.some((project) => project.projectId !== freeProject)
  // While the list is being read or the project is being changed, the select is disabled and a spinner turns in place
  // of its arrow, to show that it is loading. There is no text.
  const isBusy = list.status === 'loading' || isChanging

  const change = async (projectId: string) => {
    if (!projectId || projectId === freeProject) {
      return
    }

    setIsChanging(true)
    setFailed(false)

    try {
      await requestGoogleApi('googleFreeProjectSet', { projectId })
      setPendingSwitch(null)
      await reload()
    } catch (e) {
      console.log(e)
      setFailed(true)
    } finally {
      setIsChanging(false)
    }
  }

  // INFO: Picking another project does not change it right away but shows a warning, because the change deletes the
  // quick queries of the previous project and resets the settings to their defaults (2026-11-20,
  // google/projectSwitch.ts of the background). The first pick, when there was no active project, has nothing to delete
  // and does not ask. The select keeps its current value until the change happens (a controlled value).
  const choose = (projectId: string) => {
    if (!projectId || projectId === freeProject) {
      setPendingSwitch(null)
      return
    }

    if (freeProject === null) {
      change(projectId).catch((e) => console.log(e))
      return
    }

    setFailed(false)
    setPendingSwitch(projectId)
  }

  return (
    <section className="active-project">
      <label className="active-project-label" htmlFor={selectId}>
        {texts.activeLabel}
      </label>
      <span className={`select${isBusy ? ' busy' : ''}`}>
        <select
          id={selectId}
          value={freeProject ?? ''}
          disabled={isBusy || !canChoose}
          aria-busy={isBusy}
          onChange={(event) => {
            choose(event.target.value)
          }}
        >
          {freeProject === null ? (
            <option value="" disabled>
              {texts.none}
            </option>
          ) : current === null ? (
            // The current active project is not in the list (the list permission is missing, or that account signed
            // out): it goes at the very top, outside any group.
            <option value={freeProject}>{freeProject}</option>
          ) : null}
          {groups.map((group) => (
            <optgroup key={group.account} label={group.account}>
              {group.projects.map((project) => (
                <option key={`${group.account}/${project.projectId}`} value={project.projectId}>
                  {projectLabel(project)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </span>
      {pendingSwitch !== null && freeProject !== null ? (
        <div className="confirm" role="alert">
          <p>{texts.switchWarning}</p>
          <div className="actions">
            <button type="button" className="secondary" disabled={isChanging} onClick={() => setPendingSwitch(null)}>
              {t.common.cancel}
            </button>
            <button
              type="button"
              className="primary"
              disabled={isChanging}
              onClick={() => {
                change(pendingSwitch).catch((e) => console.log(e))
              }}
            >
              {isChanging ? texts.activating : texts.switchTo(pendingSwitch)}
            </button>
          </div>
        </div>
      ) : null}
      {listAccounts === '' ? <p className="active-project-note">{texts.listPermissionNeeded}</p> : null}
      {list.status === 'failed' ? (
        <div className="error-row" role="alert">
          <span className="icon">
            <ErrorIcon />
          </span>
          <span>{texts.listFailed}</span>
        </div>
      ) : null}
      {failed ? (
        <div className="error-row" role="alert">
          <span className="icon">
            <ErrorIcon />
          </span>
          <span>{texts.activateFailed}</span>
        </div>
      ) : null}
    </section>
  )
}
