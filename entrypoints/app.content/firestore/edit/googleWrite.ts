import { GOOGLE_API_ERRORS, GoogleApiError, deniedReasonOf } from '../../../../utils/googleApi'
import type { GoogleApiScope } from '../../../../utils/googleApi'
import type { Messages } from '../../../../utils/i18n/messages'
import { isProjectGated } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'

// What the dialogs share when they **write a document of Panel view with a Google account** (the editor in
// DocEditDialog.tsx and the ID change in rename/DocRenameDialog.tsx; taken out of DocEditDialog.tsx on 2026-10-23, when
// the document ID change was added): the rule that picks the account to write with, and the rule that reads why it
// stopped. The dialogs of Authentication that edit and add a user (auth/editUser/EditUserDialog.tsx and
// auth/addUser/AddUserDialog.tsx, 2026-10-26; from 2026-10-24 a dialog that only edited claims) use it too, with only a
// different scope (`identityToolkit`).

/**
 * The account to write with: **the account signed in to the console** (the meta, `readAccountUserId`), and only when it
 * is in the background's connection list with the `firestore` scope (2026-10-20, by design: if only another account is
 * connected, it is not used for writing). The text of the account comes from the page's meta, but the account that
 * writes is always one in the list. `canCommit` is whether the destination has the right shape and there is a
 * precondition (the version the dialog was opened on); without it there is no account to write with either. `scope` is
 * the scope that dialog uses (`firestore` for the Firestore dialogs).
 */
export function writeAccountOf(
  google: GoogleAccountState | null,
  canCommit: boolean,
  scope: GoogleApiScope = 'firestore',
): { consoleAccount: string | null; googleAccount: string | null } {
  const consoleAccount = google?.consoleAccount ?? null
  const consoleConnection =
    consoleAccount === null
      ? null
      : (google?.connections?.find((connection) => connection.account.toLowerCase() === consoleAccount) ?? null)
  // INFO: With Basic and another project as the free project (2026-11-18, `project`), there is no account to write with
  // even if there is a connection: a dialog that presses the console does that, and a dialog that writes only through
  // Google shows the line about the limit of one project and [Activate all projects] (ProjectGate.tsx). The same goes
  // for when there is no active project yet and confirmation is needed (2026-11-20, `claim`): before the confirmation
  // this project is neither read nor written with Google access.
  const googleAccount =
    canCommit &&
    google?.available === true &&
    !isProjectGated(google) &&
    consoleConnection?.scopes.includes(scope) === true
      ? consoleConnection.account
      : null

  return { consoleAccount, googleAccount }
}

/**
 * Why writing with the Google account stopped. With `uncertain` it is not known whether it reached Google: it may have
 * been written.
 */
export type GoogleFailure = { code: string; detail: string; uncertain: boolean }

/**
 * Errors where it is not known whether Google was reached: no response came back (the network, a timeout, an error on
 * the server side, the extension's message cut off). It may have been written.
 */
const UNCERTAIN_CODES = new Set([
  'NETWORK_ERROR',
  'DEADLINE_EXCEEDED',
  'UNAVAILABLE',
  'INTERNAL',
  'UNKNOWN',
  'EXTENSION_ERROR',
])

export function googleFailureOf(e: unknown): GoogleFailure {
  const code = e instanceof GoogleApiError ? e.code : 'EXTENSION_ERROR'
  const detail = e instanceof GoogleApiError ? e.detail : e instanceof Error ? e.message : String(e)

  return { code, detail, uncertain: UNCERTAIN_CODES.has(code) || /^HTTP_5\d\d$/.test(code) }
}

export function googleFailureKind(failure: GoogleFailure): keyof Messages['docEdit']['google']['failures'] {
  if (failure.uncertain) {
    return 'uncertain'
  }

  switch (failure.code) {
    case GOOGLE_API_ERRORS.consentRequired:
    case 'UNAUTHENTICATED':
      return 'consent'
    case GOOGLE_API_ERRORS.unavailable:
      return 'unavailable'
    case 'PERMISSION_DENIED':
      // INFO: An API that is off in the consumer project (`SERVICE_DISABLED`) is the same with another account, so the
      // text is shown as it is.
      return deniedReasonOf(new GoogleApiError(failure.code, failure.detail)) === 'SERVICE_DISABLED'
        ? 'other'
        : 'permission'
    default:
      return 'other'
  }
}
