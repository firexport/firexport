import { useCallback, useEffect, useState } from 'react'

import { CLOUD_BACKUP_KEY } from '../../../utils/cloudBackup'
import { GOOGLE_ACCOUNTS_KEY, GOOGLE_API_ERRORS, GoogleApiError, requestGoogleApi } from '../../../utils/googleApi'
import type { GoogleApiScope, GoogleConnection } from '../../../utils/googleApi'
import { GOOGLE_FREE_PROJECT_KEY } from '../../../utils/googleProject'
import type { ProjectAccess } from '../../../utils/googleProject'
import { LICENSE_WATCH_KEYS } from '../../../utils/pass'
import { readAccountUserId } from '../firestore/identity'

// The Google account of the dialogs inside the console (2026-10-12). It uses the same two messages
// (`googleConnections`, `googleConnect`) as the Google account screen of the toolbar popup (popup/AccountView.tsx); no
// token comes here. It is used by the two import dialogs (scopes `firestore` and `identityToolkit`; Authentication used
// `firebase` until 2026-10-26), the dialog that edits a whole document at once (`firestore`), and the later dialogs and
// screens that need the Google account.
//
// **The writing account is the one account signed in to the console** (2026-10-23). Before that (2026-10-12 to 10-22)
// the user picked from the list of connections, and picking an account other than the console's only gave a warning.
// Now there is no picker: if the list of connections has the console's account (meta tag, `readAccountUserId`,
// lowercase) with that scope, that is the account; if not, there is no account to write with (`status`). Editing a
// whole document (2026-10-20) did it this way first. The permissions the console uses and the ones we use always belong
// to the same account, so there can be no "wrong account". The account string used is always the one from the
// background's list (it is only compared with the meta tag in lowercase; the meta tag is DOM that the page can change,
// 2026-10-23).
//
// **It asks in advance on open** (`check`, for the import only, same day), so that a user does not upload a file,
// choose all the field types and press import only to learn that the account is wrong. If the console's account is
// connected with that scope, the background's `googleCheck` sees whether a token can be obtained silently; if not, the
// status is `consent` (the user has to reconnect). It does not call a Google API, so there are no billed reads. When
// the list of connections changes (connect, disconnect, reconnect) it asks again.
//
// Connecting and granting access open a consent window, so they are called **only from a press by the user** (after the
// caller has checked `isUserGesture`). The console's account is passed as `login_hint`.
//
// **Since 2026-11-06 connecting is signing in.** The window always asks for sign-in (`profile`) as well, so the button
// does one thing (`connect`) and only its text differs: an account that is not signed in (not in the list of
// connections, or one that only granted access, so not `signedIn`) is `none` (sign in), and one that is signed in
// without the scope is `scope` (allow access). Since the evening of the same day the text is the same too: all three
// say [Allow access] (where access is asked for together with sign-in, the button is an allow-access button, not a
// sign-in button). The statuses remain separate. An account that only granted access and has the scope is still `ready`
// (a dialog opened to write something does not force a sign-in). Signing in changes the state of cloud save
// (`cloudBackup`), so that key is listened to as well.
//
// **2026-11-18: one project** (utils/googleProject.ts). When the dialog passes the project it will use (`projectId`),
// the background is also asked whether that project may be used (`googleProjectAccess`). On `basic` with another
// project as the free project, the status is `project`: whatever the connection, there is no account to write with, and
// instead of connecting the dialog shows the one-project limit line and [Activate all projects] (ProjectGate.tsx). Only
// the popup can change the project, so this hook has no way to change it (third version of 2026-11-18). Until that
// answer is known `connections` is null (reading), so the "reading" state of each dialog waits for it too. When the
// free project (`storage.local`) or the license (`storage.sync`) changes, it asks again. If no answer comes, the UI
// does not block (`unknown`; the receiving side blocks).
//
// **2026-11-20: if there is no active project yet, the status is `claim`** (it is not set automatically but confirmed
// once. Paid plans have no such confirmation). This only happens when everything else is ready (in place of `ready`):
// allowing access comes first, and closing without allowing it sets no project. Like `project` it gives no account to
// write with, so nothing is read or written, and the dialog shows [Activate this project ({ID})] in that place
// (ProjectGate.tsx). Pressing it makes `claim` send `googleFreeProjectClaim` (which only sets the project when there is
// none), and the answer turns the status into `ready` on the spot. `advanced` (`licensed`) is not asked.

/**
 * The list could not be read; the consent window was closed; the connection failed; an account other than the console's
 * was picked in the consent window.
 */
export type AccountFailure = 'load' | 'cancelled' | 'connect' | 'other_account'

/**
 * Whether the console's account can be used. `loading`: the list or the advance check is not known yet. `unavailable`:
 * not usable in this build (the OAuth client ID is empty, or the list could not be read). `unknown`: the console's
 * account could not be read. `none`: the console's account is not connected. `scope`: connected, but this scope was not
 * granted. `consent`: the scope was granted, but a token cannot be obtained silently (access was revoked, or the
 * browser's Google sign-in ended; the user has to reconnect). `ready`: usable. `project`: on `basic`, another project
 * is the active project (comes before the connection). `claim`: on `basic`, there is no active project yet; everything
 * is ready, and the user has to confirm activating this project (2026-11-20, see the header comment).
 */
export type ConsoleAccountStatus =
  | 'loading'
  | 'unavailable'
  | 'project'
  | 'unknown'
  | 'none'
  | 'scope'
  | 'consent'
  | 'claim'
  | 'ready'

/**
 * Not usable because of the project: another project is active (`project`), or activating this one has to be confirmed
 * (`claim`). In both cases ProjectGate appears in that place.
 */
export function isProjectGated(google: Pick<GoogleAccountState, 'status'>): boolean {
  return google.status === 'project' || google.status === 'claim'
}

/**
 * Whether features that need Google access can be used in this dialog's project (2026-11-18). If `access` is null it is
 * still asking; `unknown` means no answer came (the UI does not block). `freeProject` is the current free project
 * (called the active project in the UI); the one-project limit line shows its ID (fourth version of the same day).
 */
export type GoogleProjectState = {
  projectId: string
  access: ProjectAccess | 'unknown' | null
  freeProject: string | null
  /**
   * Makes this project the active project, only when there is none yet (`googleFreeProjectClaim`, 2026-11-20). The
   * caller checks `isUserGesture`. true on success.
   */
  claim: () => Promise<boolean>
  isClaiming: boolean
  claimFailed: boolean
}

/** What this hook returns. */
export type GoogleAccountState = {
  /**
   * All connected accounts (including ones without the scope). null while unknown; if a project was passed, it stays
   * null until the answer for that project is known too.
   */
  connections: GoogleConnection[] | null
  /**
   * The account signed in to the console (meta tag, `readAccountUserId`, lowercase). Read together with the list. null
   * if it could not be read.
   */
  consoleAccount: string | null
  /**
   * Whether it can be used in this build (OAuth client ID, `identity` permission). If it could not be read, it is false
   * and `failure` is `'load'`.
   */
  available: boolean
  status: ConsoleAccountStatus
  /** The scope this dialog uses. The account line names that permission. */
  scope: GoogleApiScope
  /** The account to write with, only when `status` is `ready` (the string from the list). Otherwise null. */
  account: string | null
  /** Opens the consent window. With `account`, asks that account (`login_hint`) for this scope. true on success. */
  connect: (account?: string) => Promise<boolean>
  isConnecting: boolean
  failure: AccountFailure | null
  /**
   * Only when the dialog passed a project. Otherwise null, and no project is checked here (the receiving side still
   * blocks).
   */
  project: GoogleProjectState | null
}

/**
 * When to say it cannot be used in this build: the accounts **were read** and the background answered that it cannot
 * (different from not being able to read them).
 */
export function isImportUnavailable(google: GoogleAccountState): boolean {
  return google.connections !== null && !google.available && google.failure !== 'load'
}

/** The result of the advance check: which account and scope were asked about, and whether a token was obtained. */
type Checked = { account: string; scope: GoogleApiScope; ok: boolean }

export function useGoogleAccount(
  scope: GoogleApiScope,
  { check = false, projectId = null }: { check?: boolean; projectId?: string | null } = {},
): GoogleAccountState {
  const project = useGoogleProject(projectId)
  const [loadedConnections, setConnections] = useState<GoogleConnection[] | null>(null)
  const connections = project !== null && project.access === null ? null : loadedConnections
  const [consoleAccount, setConsoleAccount] = useState<string | null>(null)
  const [available, setAvailable] = useState(false)
  const [isConnecting, setIsConnecting] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)
  const [checked, setChecked] = useState<Checked | null>(null)

  const load = useCallback(async () => {
    // INFO: the console's account comes from the page's meta tag, so it is known even if the list cannot be read. The
    // confirmation line names that account (Firestore can still write by pressing the console).
    setConsoleAccount(readAccountUserId())

    try {
      const status = await requestGoogleApi('googleConnections', {})

      setConnections(status.connections)
      setAvailable(status.available)
    } catch (e) {
      console.log(e)
      setConnections([])
      setAvailable(false)
      setFailure('load')
    }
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

  const connection =
    consoleAccount === null
      ? null
      : (connections?.find((candidate) => candidate.account.toLowerCase() === consoleAccount) ?? null)
  const hasScope = connection?.scopes.includes(scope) === true
  // A new object every time the list changes (the `load` after connecting or reconnecting), so it asks again and
  // verifies the reconnected token on the spot.
  const toCheck = check && available && connection !== null && hasScope ? connection : null

  useEffect(() => {
    if (toCheck === null) {
      return
    }

    let isCurrent = true

    setChecked(null)
    requestGoogleApi('googleCheck', { account: toCheck.account, scopes: [scope] }).then(
      () => {
        if (isCurrent) {
          setChecked({ account: toCheck.account, scope, ok: true })
        }
      },
      (e) => {
        console.log(e)

        if (isCurrent) {
          setChecked({ account: toCheck.account, scope, ok: false })
        }
      },
    )

    return () => {
      isCurrent = false
    }
  }, [toCheck, scope])

  const connect = useCallback(
    async (account?: string) => {
      setIsConnecting(true)
      setFailure(null)

      try {
        const connection = await requestGoogleApi(
          'googleConnect',
          account === undefined ? { scopes: [scope] } : { scopes: [scope], account },
        )

        await load()

        // INFO: the user picked another account in the consent window. It is connected, but it is not the console's
        // account, so it does not become the account to write with.
        if (account !== undefined && connection.account.toLowerCase() !== account.toLowerCase()) {
          setFailure('other_account')
          return false
        }

        return true
      } catch (e) {
        console.log(e)
        setFailure(
          e instanceof GoogleApiError && e.code === GOOGLE_API_ERRORS.consentCancelled ? 'cancelled' : 'connect',
        )
        return false
      } finally {
        setIsConnecting(false)
      }
    },
    [load, scope],
  )

  const connectionStatus: ConsoleAccountStatus =
    connections === null
      ? 'loading'
      : !available
        ? 'unavailable'
        : project?.access === 'locked'
          ? 'project'
          : consoleAccount === null
            ? 'unknown'
            : connection === null || (!hasScope && connection.signedIn !== true)
              ? 'none'
              : !hasScope
                ? 'scope'
                : !check
                  ? 'ready'
                  : checked === null || checked.account !== connection.account || checked.scope !== scope
                    ? 'loading'
                    : checked.ok
                      ? 'ready'
                      : 'consent'
  // INFO: everything is ready but there is no active project yet (2026-11-20). It is not set automatically; the user
  // confirms it (see the header comment). The receiving side neither reads nor writes before that either.
  const status: ConsoleAccountStatus =
    connectionStatus === 'ready' && project?.access === 'unclaimed' ? 'claim' : connectionStatus

  return {
    connections,
    consoleAccount,
    available,
    status,
    scope,
    account: status === 'ready' && connection !== null ? connection.account : null,
    connect,
    isConnecting,
    failure,
    project,
  }
}

/**
 * The `storage.local` key that triggers asking again when the free project changes (2026-11-18). For the plan it is the
 * license fields in `storage.sync` (`LICENSE_WATCH_KEYS`).
 */
const PROJECT_LOCAL_KEYS = [GOOGLE_FREE_PROJECT_KEY]

/**
 * Whether features that need Google access can be used in that project (2026-11-18, see the header comment). If
 * `projectId` is null it does not ask and returns null.
 */
type ProjectAnswer = { projectId: string; access: ProjectAccess | 'unknown'; freeProject: string | null }

function useGoogleProject(projectId: string | null): GoogleProjectState | null {
  const [answer, setAnswer] = useState<ProjectAnswer | null>(null)
  const [isClaiming, setIsClaiming] = useState(false)
  const [claimFailed, setClaimFailed] = useState(false)

  useEffect(() => {
    if (projectId === null) {
      return
    }

    let isCurrent = true

    const ask = () => {
      requestGoogleApi('googleProjectAccess', { projectId }).then(
        (res) => {
          if (isCurrent) {
            setAnswer(answerOf(projectId, res))
          }
        },
        (e) => {
          console.log(e)

          if (isCurrent) {
            setAnswer({ projectId, access: 'unknown', freeProject: null })
          }
        },
      )
    }

    const onChanged = (changes: Record<string, unknown>, areaName: string) => {
      const keys = areaName === 'local' ? PROJECT_LOCAL_KEYS : areaName === 'sync' ? LICENSE_WATCH_KEYS : []

      if (keys.some((key) => Object.hasOwn(changes, key))) {
        ask()
      }
    }

    ask()
    browser.storage.onChanged.addListener(onChanged)

    return () => {
      isCurrent = false
      browser.storage.onChanged.removeListener(onChanged)
    }
  }, [projectId])

  const claim = useCallback(async () => {
    if (projectId === null) {
      return false
    }

    setIsClaiming(true)
    setClaimFailed(false)

    try {
      const res = await requestGoogleApi('googleFreeProjectClaim', { projectId })

      // INFO: change it on the spot from the answer, without waiting for the storage change (and asking again).
      setAnswer(answerOf(projectId, res))
      return true
    } catch (e) {
      console.log(e)
      setClaimFailed(true)
      return false
    } finally {
      setIsClaiming(false)
    }
  }, [projectId])

  if (projectId === null) {
    return null
  }

  const current = answer?.projectId === projectId ? answer : null

  return {
    projectId,
    access: current?.access ?? null,
    freeProject: current?.freeProject ?? null,
    claim,
    isClaiming,
    claimFailed,
  }
}

/** The answer to `googleProjectAccess` and `googleFreeProjectClaim`. `unknown` if malformed (does not block). */
function answerOf(projectId: string, res: unknown): ProjectAnswer {
  const { access, freeProject } = (res ?? {}) as { access?: unknown; freeProject?: unknown }

  return typeof access === 'string'
    ? { projectId, access: access as ProjectAccess, freeProject: typeof freeProject === 'string' ? freeProject : null }
    : { projectId, access: 'unknown', freeProject: null }
}
