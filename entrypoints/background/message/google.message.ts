import type { Browser } from 'wxt/browser'

import { GOOGLE_API_ERRORS, GOOGLE_PROJECT_PATTERN, GoogleApiError, isGoogleApiScope } from '../../../utils/googleApi'
import type { GoogleApiMessages, GoogleApiScope } from '../../../utils/googleApi'
import { hasCloudBackup } from '../../../utils/cloudBackup'
import { projectAccessOf } from '../../../utils/googleProject'
import { onGoogleDisconnected, onGoogleSignedIn, readCloudBackupState } from '../cloudBackup/engine'
import { buildRead, buildWrite, sendFirestore } from '../google/firestore'
import { buildIndexCall } from '../google/firestoreAdmin'
import {
  assertReadOnly,
  parseFirestoreFetch,
  readFetchPart,
  refusedAnswer,
  sendFirestoreFetch,
} from '../google/firestoreFetch'
import type { ParsedFirestoreFetch } from '../google/firestoreFetch'
import { claimFreeProject, readFreeProject, setFreeProject } from '../google/freeProject'
import { resetForProjectSwitch } from '../google/projectSwitch'
import { listFirebaseProjects } from '../google/projects'
import {
  buildAuthWrite,
  buildUserCreate,
  buildUserRead,
  buildUserUpdate,
  sendIdentityToolkit,
  sendUserCreate,
  sendUserRead,
  sendUserUpdate,
} from '../google/identityToolkit'
import {
  connect,
  disconnect,
  getAccessToken,
  invalidateToken,
  isOAuthAvailable,
  listConnections,
} from '../google/oauth'
import { readGatedLicense } from './license.message'
import type { MessageHandler } from './type'

// The messages that call Google APIs with the permissions of the user's Google account (2026-10-12, see the header
// comment of utils/googleApi.ts). Among the senders are:
//  - The Google account screen of the toolbar popup (popup/AccountView.tsx: `googleConnections`, `googleConnect`,
//    `googleDisconnect`, and the messages of the active project below). That screen is one reason why the consent
//    window is opened here, in the background: when the window opens, the popup loses focus and closes, while the flow
//    here runs to the end and the connection is stored.
//  - **The import dialogs in the console tab** (2026-10-12; app.content/import/, firestore/import/, auth/import/). The
//    dialog opened by the icon of a collection in Panel view sends `firestoreWrite`, the one opened by "Several at
//    once" of the "Add user" split button in Authentication > Users (an icon until 2026-10-26) sends `authUsersWrite`,
//    and both send `googleConnections` and (only when the user presses "Allow access and import" or "Allow access")
//    `googleConnect`. Since 2026-10-23 the only account that writes is the one signed in to the console, and when a
//    dialog opens it asks with `googleCheck` whether that account can get a token silently, so that the need to
//    reconnect does not come up only at the start, after the file has been chosen.
//  - **The dialog in the console tab that edits a whole document at once** (2026-10-20; firestore/edit/). If the
//    account signed in to the console is connected with the `firestore` scope, saving is a `firestoreWrite` (one
//    `commit`: that one document, with the version the dialog was opened on as the precondition). `googleConnect` is
//    sent only when the user presses "Allow access" (after a save that stopped because consent is needed) or "Allow
//    access and save in 1 write" (the line that suggests it when pressing the console would take several writes, with
//    the console account as `login_hint`).
//  - **The dialog in the console tab that edits a user** (2026-10-26; auth/editUser/. From 2026-10-24 to 10-26 the
//    dialog of auth/claims/, which only edited claims, sent `authClaimsRead` and `authClaimsWrite`). It is opened by
//    "Edit user", inserted into the row menu (the console's ⋮) of Authentication > Users. On opening it reads that user
//    with `authUserRead`, and when the user presses save it reads again and then sends `authUserUpdate`. The scope is
//    `identityToolkit` (the two methods do not accept `firebase`).
//  - **The advanced "Add user" dialog in the console tab** (2026-10-26; auth/addUser/). It is opened by the "Add user"
//    split button of Authentication > Users. When the user presses "Add user", it sends one `authUserCreate` (a lookup
//    for colliding users plus `batchCreate`, identityToolkit.ts). The scope is `identityToolkit`, the same as for
//    claims.
//  - **The script runner in the console tab** (2026-12-16; app.content/firestore/jsQuery/). A Worker in a hidden
//    sandbox runs the user's code with the Firestore server SDK, and every single HTTP request of the SDK arrives as
//    `firestoreFetch` (the later parts of a large response through `firestoreFetchPart`). The content script receives
//    the requests on a `MessageChannel` port that it shares only with the sandbox, not as window messages of the
//    console page (see the rule below). The content script adds the read-only mark (`readOnly`) to every run. The scope
//    is `firestore`.
//
// **Since 2026-11-06 connecting is signing in.** The window of `googleConnect` also asks for sign-in (`profile`), and
// when it finishes, cloud save is signed in with that identity (`onGoogleSignedIn` in cloudBackup/engine.ts; it is not
// awaited, because the dialog waits only for the connection). Sent without scopes, it is sign-in only.
// `googleDisconnect` is signing out: it revokes the grant at Google, so it applies to every computer.
// `googleConnections` says for each account whether it is signed in (`signedIn`, the accounts turned on in cloud save).
//
// **Since 2026-11-18 Basic works in one project only** (see the header comment of utils/googleProject.ts). The messages
// that read or write that project (`firestoreRead`, `firestoreWrite`, `authUsersWrite`, `authUserRead`,
// `authUserUpdate`, `authUserCreate`, since 2026-12-16 `firestoreFetch`, and since 2026-12-20 `firestoreIndex`) check
// the project after building the request and before getting a token (`inProject`). If another project is the free
// project it is `google_api_project_limit`, and if there is no free project it is `google_api_project_unclaimed`:
// **none is set automatically** (since 2026-11-20 the user confirms once before it is set). The dialog sends
// `googleFreeProjectClaim` from [Activate this project ({ID})], which sets it **only when there is none** (it is
// accepted from a console tab too; it cannot change the project, so "only the popup changes it" still holds). Until
// 2026-11-19 this project was set silently after what was sent had succeeded. The dialogs of the console know in
// advance through `googleProjectAccess`, and only the popup changes it (on the screen the free project is called the
// "active project"): the Google account screen of the popup reads the current active project with `googleFreeProject`
// and the projects to choose from (the `projects` scope) with `googleProjectList`, and changes it with
// `googleFreeProjectSet`. The last two are accepted only from an extension page (`assertPopup`). Connecting, signing
// in, disconnecting and `googleCheck` have no project, so they are not gated.
//
// The rules of the receiving side:
//  - **It does not return the token.** Only the result and the email of the account go out.
//  - **Only `googleConnect` opens a window** (in this table; `cloudBackupEnable` of the cloud backup also opens one and
//    is accepted only from the popup (`cloudBackupDelete` was removed on 2026-11-06), and since 2026-11-04 so does
//    `cloudBackupAllow`, sent by the line in the console that asks for access, only on a click by a person; see
//    cloudBackup.message.ts). Reads and writes without a token or a scope open no window and throw
//    `google_api_consent_required`.
//  - **The message does not choose the scope.** Reads and writes have their scope fixed (`firestore` for Firestore;
//    `identityToolkit` for the Authentication import, editing a user and creating one user. For the import it was
//    `firebase` until 2026-10-26; `batchCreate` worked with `identityToolkit`, measured).
//  - **It checks the sender** (`assertOurSender`, for every message in this table). Only a page of our extension (the
//    popup, an extension page) or the content script in the top frame of a console tab is accepted. Even now only
//    contexts of our extension reach this listener (there is no `externally_connectable`, and the content script goes
//    only into the top frame of the console), but this is a second wall for when matches or all_frames widen or a
//    web-accessible page appears. **It cannot prove intent**: a message caused by a script of the console page driving
//    our UI and a message from the user's press have the same sender. The console side stops that: a closed shadow
//    root, writing and connecting only on trusted (`isTrusted`) user events, and a destination frozen from the URL at
//    the moment the dialog opens (until 2026-10-20 the user also had to type the project ID again).
//  - The content script of the console tab receives window messages sent by the page without an origin check, so **no
//    code may take such a message and pass it on to here**: any script of the console page could then write with the
//    user's IAM permissions. The destination, the account and the content come only from the URL (the frozen value),
//    user input, and files the user chose. **There is one exception**: editing a whole document at once (2026-10-20)
//    reads part of the content from the bridge cache (firestore/store.ts, filled by window messages without an origin
//    check), namely the unedited elements of an array that is rewritten as a whole, and the `updateTime` of the
//    precondition. The most a forged cache can do is mix made-up elements into the array the user edited, in the
//    document the user opened (a write that is already possible with the console's session; only the connection of the
//    console account writes, so the permissions are the same too. The text of that account, however, is a meta that the
//    page can change, so forging it can make another account that the user has connected do the write).

/** The origin of the console. It is the only place the content script goes into (`matches` in app.content/index.ts). */
const CONSOLE_ORIGIN = 'https://console.firebase.google.com'

export const googleHandler: MessageHandler = fromOurSenders({
  async googleConnections(): Promise<GoogleApiMessages['googleConnections']['res']> {
    // A build without cloud save (an unofficial build) does not record sign-in separately: if connected, the account is
    // signed in.
    const signedIn = hasCloudBackup() ? (await readCloudBackupState()).accounts : null
    const connections = (await listConnections()).map((connection) => ({
      ...connection,
      signedIn: signedIn === null || signedIn.includes(connection.account),
    }))

    return { available: isOAuthAvailable(), connections }
  },

  async googleConnect(data, sender): Promise<GoogleApiMessages['googleConnect']['res']> {
    const { connection, identity } = await connect(
      withProjectList(parseScopes(data?.scopes, true)),
      parseAccount(data?.account),
    )

    // INFO: Signing in means saving (by design). The dialog does not wait for the result: even if it fails, the account
    // is signed in, and all that is left is that cloud save is paused (engine.ts).
    onGoogleSignedIn(identity, isExtensionPage(sender) ? 'account' : 'feature').catch((e) => console.log(e))

    return connection
  },

  // INFO: An account that is not in the list is not asked about: getAccessToken goes to get a token silently even for
  // an account outside the list (pickAccount in oauth.ts). The same goes for an account that never granted that scope
  // (widening the granted scopes is the job of the `googleConnect` that the user presses).
  async googleCheck(data): Promise<GoogleApiMessages['googleCheck']['res']> {
    const account = parseAccount(data?.account)
    const scopes = parseScopes(data?.scopes)
    const connection = (await listConnections()).find((item) => item.account === account)

    if (
      account === undefined ||
      connection === undefined ||
      !scopes.every((scope) => connection.scopes.includes(scope))
    ) {
      throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'not connected')
    }

    return { account: (await getAccessToken(scopes, account)).account }
  },

  async googleDisconnect(data): Promise<GoogleApiMessages['googleDisconnect']['res']> {
    const account = parseAccount(data?.account)

    if (account === undefined) {
      throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'no account')
    }

    await disconnect(account)
    // INFO: This is signing out (2026-11-06): the grant at Google has been revoked, so the account is removed from
    // cloud save too (cloudBackup/engine.ts). Other computers do the same when Google turns them away at their next
    // token refresh.
    await onGoogleDisconnected(account).catch((e) => console.log(e))

    return { disconnected: true }
  },

  async googleProjectAccess(data): Promise<GoogleApiMessages['googleProjectAccess']['res']> {
    return accessOf(parseProjectId(data?.projectId))
  },

  async googleFreeProject(): Promise<GoogleApiMessages['googleFreeProject']['res']> {
    const [license, freeProject] = await Promise.all([readGatedLicense(), readFreeProject()])

    return { licensed: license !== null, freeProject }
  },

  // INFO: The active project select of the popup (2026-11-18). It calls once for each account that has the `projects`
  // scope and merges the results: if one account fails, the lists of the others are still shown. If all fail, the first
  // error is thrown. It is not accepted from a console tab (only the popup changes the project). Since 2026-11-20 each
  // row carries the accounts that returned that project (`accounts`), so the select can group by account and show whose
  // project it is.
  async googleProjectList(_data, sender): Promise<GoogleApiMessages['googleProjectList']['res']> {
    assertPopup(sender)

    const accounts = (await listConnections())
      .filter((connection) => connection.scopes.includes('projects'))
      .map((connection) => connection.account)
    const byId = new Map<string, GoogleApiMessages['googleProjectList']['res']['projects'][number]>()
    const reconnect: string[] = []
    let failure: unknown = null

    for (const account of accounts) {
      try {
        const { result } = await withToken(['projects'], account, (token) => listFirebaseProjects(token))

        for (const project of result) {
          const known = byId.get(project.projectId)

          if (known === undefined) {
            byId.set(project.projectId, { ...project, accounts: [account] })
          } else if (!known.accounts.includes(account)) {
            known.accounts.push(account)
          }
        }
      } catch (e) {
        console.log(e)

        // INFO: An account that needs consent again is not a failure and goes into `reconnect` (2026-11-21). This is
        // when the record on this device says that the scope was granted, but Google answers the silent flow with
        // `interaction_required`. The popup shows [Allow access] again in the row of that account (only the
        // `googleConnect` of that button opens a window).
        if (needsConsent(e)) {
          reconnect.push(account)
        } else {
          failure ??= e
        }
      }
    }

    // INFO: If there is an account to allow again, it does not throw: if it did, the popup would not know which account
    // to allow again. In that case a temporary failure of another account is not reported.
    if (failure !== null && byId.size === 0 && reconnect.length === 0) {
      throw failure
    }

    return {
      listed: accounts.length > 0,
      projects: [...byId.values()].sort((a, b) => a.projectId.localeCompare(b.projectId)),
      reconnect,
    }
  },

  // INFO: This comes only from the select of the popup (2026-11-18, third version: the active project is changed only
  // in the popup). What the content script of a console tab sends is refused, and the dialogs of the console have no
  // button for changing it. Since 2026-11-20, **when a free user changes to another project, the quick queries of the
  // previous project are deleted and the settings are reset to their defaults before the change**
  // (google/projectSwitch.ts; the popup warns first). Since 2026-12-13 it also deletes every quick query outside the
  // new active project, the fields shown in the Panel view list, the columns of the Authentication user table (local
  // and cloud), and the console usage on this device. The first choice without an active project, the same project, and
  // Advanced delete nothing. If deleting fails, it does not change the project and throws.
  async googleFreeProjectSet(data, sender): Promise<GoogleApiMessages['googleFreeProjectSet']['res']> {
    assertPopup(sender)

    const projectId = parseProjectId(data?.projectId)
    const [license, previous] = await Promise.all([readGatedLicense(), readFreeProject()])

    if (license === null && previous !== null && previous !== projectId) {
      await resetForProjectSwitch(projectId)
    }

    await setFreeProject(projectId)

    return accessOf(projectId)
  },

  // INFO: [Activate this project ({ID})] in a console dialog (2026-11-20). It sets the project only when there is none.
  // If there already is one, it stays, and the answer is `locked`. With Advanced nothing is set (the first project
  // confirmed after the pass ends becomes the one). The receiving side asks nothing more: what this guards is money and
  // not data, so even if a page script presses it, it is something a free user can do anyway.
  async googleFreeProjectClaim(data): Promise<GoogleApiMessages['googleFreeProjectClaim']['res']> {
    const projectId = parseProjectId(data?.projectId)

    if ((await readGatedLicense()) === null) {
      await claimFreeProject(projectId)
    }

    return accessOf(projectId)
  },

  async firestoreRead(data): Promise<GoogleApiMessages['firestoreRead']['res']> {
    const call = buildRead(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['firestore'], parseAccount(data?.account), (token) => sendFirestore(call, token)),
    )
  },

  async firestoreWrite(data): Promise<GoogleApiMessages['firestoreWrite']['res']> {
    const call = buildWrite(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['firestore'], parseAccount(data?.account), (token) => sendFirestore(call, token)),
    )
  },

  // INFO: Creating an index, reading the operation and deleting an index (2026-12-20, Gemini in query explain,
  // google/firestoreAdmin.ts). They use the same scope (`firestore`) and the same project gate as writes.
  async firestoreIndex(data): Promise<GoogleApiMessages['firestoreIndex']['res']> {
    const call = buildIndexCall(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['firestore'], parseAccount(data?.account), (token) => sendFirestore(call, token)),
    )
  },

  // INFO: The Firestore requests of scripts (2026-12-16, google/firestoreFetch.ts). The SDK under the user's code makes
  // the request, so instead of the shape this checks a wall (host, path, database, headers), and a read-only run sends
  // only reads. On a 401 a token is fetched once more, silently, like in `withToken`, and a second 401 is thrown as
  // `UNAUTHENTICATED`; other HTTP statuses go to the SDK as a response. A refusal that the user's code can fix is not
  // thrown but answered like Google's 400 (`refusedAnswer`).
  async firestoreFetch(data): Promise<GoogleApiMessages['firestoreFetch']['res']> {
    let request: ParsedFirestoreFetch

    try {
      request = parseFirestoreFetch(data?.request)
    } catch (e) {
      const refused = refusedAnswer(e)

      if (refused === null) {
        throw e
      }

      return { account: parseAccount(data?.account) ?? '', ...refused }
    }

    if (data?.readOnly !== false) {
      assertReadOnly(request)
    }

    return inProject(request.projectId, async () => {
      const first = await getAccessToken(['firestore'], parseAccount(data?.account))
      const response = await sendFirestoreFetch(request, first.accessToken)

      if (response.status !== 401) {
        return { account: first.account, ...response }
      }

      await invalidateToken(first.account)

      const second = await getAccessToken(['firestore'], first.account)
      const retried = await sendFirestoreFetch(request, second.accessToken)

      if (retried.status === 401) {
        throw new GoogleApiError('UNAUTHENTICATED', 'firestoreFetch')
      }

      return { account: second.account, ...retried }
    })
  },

  async firestoreFetchPart(data): Promise<GoogleApiMessages['firestoreFetchPart']['res']> {
    return { body: readFetchPart(data?.partsKey, data?.index) }
  },

  async authUsersWrite(data): Promise<GoogleApiMessages['authUsersWrite']['res']> {
    const call = buildAuthWrite(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['identityToolkit'], parseAccount(data?.account), (token) => sendIdentityToolkit(call, token)),
    )
  },

  async authUserRead(data): Promise<GoogleApiMessages['authUserRead']['res']> {
    const call = buildUserRead(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['identityToolkit'], parseAccount(data?.account), (token) => sendUserRead(call, token)),
    )
  },

  async authUserUpdate(data): Promise<GoogleApiMessages['authUserUpdate']['res']> {
    const calls = buildUserUpdate(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['identityToolkit'], parseAccount(data?.account), (token) => sendUserUpdate(calls, token)),
    )
  },

  async authUserCreate(data): Promise<GoogleApiMessages['authUserCreate']['res']> {
    const calls = buildUserCreate(data?.target, data?.request)

    return inProject(data.target.projectId, () =>
      withToken(['identityToolkit'], parseAccount(data?.account), (token) => sendUserCreate(calls, token)),
    )
  },
})

/**
 * Whether this project can be used. The plan is decided the same way as the console tab sees it (`readGatedLicense`, no
 * network).
 */
async function accessOf(projectId: string): Promise<GoogleApiMessages['googleProjectAccess']['res']> {
  const [license, freeProject] = await Promise.all([readGatedLicense(), readFreeProject()])

  return { access: projectAccessOf(license !== null, freeProject, projectId), freeProject }
}

/**
 * Reads or writes that project with Google access. With Basic, only in the free project (utils/googleProject.ts). If
 * another project is the free project, it is `google_api_project_limit` before a token is fetched. If there is no free
 * project yet, it is `google_api_project_unclaimed`: the user confirms and sets it (`googleFreeProjectClaim`,
 * 2026-11-20). `projectId` has already been checked by the function that built the request (buildRead and so on).
 */
async function inProject<T>(projectId: string, send: () => Promise<T>): Promise<T> {
  const { access, freeProject } = await accessOf(projectId)

  if (access === 'locked') {
    throw new GoogleApiError(GOOGLE_API_ERRORS.projectLimit, freeProject ?? '')
  }

  if (access === 'unclaimed') {
    throw new GoogleApiError(GOOGLE_API_ERRORS.projectUnclaimed, projectId)
  }

  return send()
}

/** Puts the sender check in front of every message in the table, so that a new message cannot be added without it. */
function fromOurSenders(handlers: MessageHandler): MessageHandler {
  const guarded: MessageHandler = {}

  for (const [type, handle] of Object.entries(handlers)) {
    guarded[type] = async (data, sender) => {
      assertOurSender(sender)

      return handle(data, sender)
    }
  }

  return guarded
}

/**
 * Our extension sent it, and it is the popup or an extension page (under `runtime.getURL('/')`) or the content script
 * in the top frame of a console tab. Otherwise it is `google_api_invalid_request: bad sender` before anything is done.
 * This cannot prove intent (see the header comment).
 */
function assertOurSender(sender: Browser.runtime.MessageSender | undefined) {
  const url = typeof sender?.url === 'string' ? sender.url : ''
  const ours = sender?.id === browser.runtime.id
  const consoleTop = ours && sender?.tab !== undefined && sender.frameId === 0 && originOf(url) === CONSOLE_ORIGIN

  if (!isExtensionPage(sender) && !consoleTop) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad sender')
  }
}

/** Throws if it is not the popup (a page of our extension): only the popup changes the active project (2026-11-18). */
function assertPopup(sender: Browser.runtime.MessageSender | undefined) {
  if (!isExtensionPage(sender)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'popup only')
  }
}

/** Whether a page of our extension (the popup, or an extension page opened in a tab) sent it. */
function isExtensionPage(sender: Browser.runtime.MessageSender | undefined): boolean {
  const url = typeof sender?.url === 'string' ? sender.url : ''

  return sender?.id === browser.runtime.id && url.startsWith(browser.runtime.getURL('/'))
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * Gets a token and sends. If Google answers 401 (UNAUTHENTICATED), because the user revoked the grant or the token
 * ended early, it drops that token, gets another one **silently** just once, and sends again. If that fails too, it is
 * `google_api_consent_required`. The calling handler builds the request first, so a message with the wrong shape throws
 * before a token is fetched.
 */
async function withToken<T>(
  scopes: GoogleApiScope[],
  account: string | undefined,
  send: (accessToken: string) => Promise<T>,
): Promise<{ account: string; result: T }> {
  const first = await getAccessToken(scopes, account)

  try {
    return { account: first.account, result: await send(first.accessToken) }
  } catch (e) {
    if (!(e instanceof GoogleApiError) || e.code !== 'UNAUTHENTICATED') {
      throw e
    }
  }

  await invalidateToken(first.account)

  const second = await getAccessToken(scopes, first.account)

  return { account: second.account, result: await send(second.accessToken) }
}

/**
 * Whether this failure means asking again with a window: a token could not be obtained silently
 * (`google_api_consent_required`), or Google refused the new token with a 401 too (`UNAUTHENTICATED`). It is the same
 * decision as for reconnecting on the console side (`googleFailureKind` in firestore/edit/googleWrite.ts).
 */
function needsConsent(e: unknown): boolean {
  return e instanceof GoogleApiError && (e.code === GOOGLE_API_ERRORS.consentRequired || e.code === 'UNAUTHENTICATED')
}

/**
 * A window that asks for data access (`firestore`, `identityToolkit`) also asks for access to the project list
 * (`projects`) (2026-11-18, fifth version: it is granted while using a feature, the same way as sign-in). The active
 * project select of the popup uses that list. A window for sign-in only (empty scopes) stays as it is. Google asks with
 * a checkbox per scope: even if the user leaves only this one out, data access is still granted (`runFlow` records only
 * what was granted and does not throw because something is missing).
 */
function withProjectList(scopes: GoogleApiScope[]): GoogleApiScope[] {
  const wantsData = scopes.some((scope) => scope === 'firestore' || scope === 'identityToolkit')

  return wantsData && !scopes.includes('projects') ? [...scopes, 'projects'] : scopes
}

/** The names of the scopes. With `allowEmpty` an empty list is accepted too: sign-in only (`googleConnect`). */
function parseScopes(value: unknown, allowEmpty = false): GoogleApiScope[] {
  if (!Array.isArray(value) || (value.length === 0 && !allowEmpty) || !value.every(isGoogleApiScope)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad scopes')
  }

  return [...new Set(value)]
}

/** A project ID, by the same rule as the destination of a request (`GOOGLE_PROJECT_PATTERN`). */
function parseProjectId(value: unknown): string {
  if (typeof value !== 'string' || !GOOGLE_PROJECT_PATTERN.test(value)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad project')
  }

  return value
}

/** The email of the account. undefined when there is none. Normalized to lowercase (the form that oauth.ts stores). */
function parseAccount(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined
  }

  const account = typeof value === 'string' ? value.trim().toLowerCase() : ''

  if (!account || account.length > 320 || !account.includes('@')) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad account')
  }

  return account
}
