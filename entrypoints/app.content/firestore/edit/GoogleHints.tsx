import { useMessages } from '../../../../utils/i18n/current'
import { isImportUnavailable, isProjectGated } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { ProjectGate } from '../../ui/ProjectGate'
import type { GestureEvent } from '../../ui/userGesture'
import type { GoogleFailure } from './googleWrite'

// Lines shared by the dialogs that work only with a Google account (the ID change in rename/DocRenameDialog.tsx,
// document history in history/DocHistoryDialog.tsx, and since 2026-10-26 editing and adding a user in
// auth/editUser/EditUserDialog.tsx and auth/addUser/AddUserDialog.tsx; from 2026-10-24 to 10-26 the first was a dialog
// that only edited custom claims). Taken out of DocRenameDialog.tsx on 2026-10-23, when document history was added.
//
// **2026-11-06: sign-in and access.** It shows one line with the names of the account and the permission, and one
// button (by design: no explanatory text in the UI). For an account that is not signed in it is [Sign in], where one
// window asks for sign-in and the permission together (by design). If signed in without that permission, it is [Allow
// access]. Both did the same thing (`googleConnect`).
//
// **Since the evening of the same day the button is always [Allow access]**: a button where a permission is granted
// must say that access is allowed, not that it signs in. For an account that is not signed in, the window still asks
// for sign-in as well.
//
// **The night of the same day: the button [Allow access and {the feature}] and "Allow with {account}" to its right.** A
// line with only the names of the account and the permission, like "you@example.com · Firestore", does not say what to
// do. One button says what will happen, and the text to its right says which account to allow it with. The "account ·
// permission name" line was removed. The button is each dialog's `allow`, and the text on the right is
// `common.allowWith`.

/**
 * The three texts of the line. Each dialog uses the name of its own feature (the button that allows access and does the
 * feature, a build that cannot use it, an unknown console account).
 */
export type ConnectHintTexts = {
  allow: string
  accountUnknown: string
  unavailable: string
}

/**
 * The line for sign-in and access: shown when the console account cannot be used with the scope of that dialog
 * (`firestore` for Firestore dialogs, `identityToolkit` for Authentication dialogs). The feature is always visible, and
 * without the permission this line suggests allowing it. The button is the same as in the suggesting line of the edit
 * dialog: it opens the consent window with the console account as `login_hint` (the caller checks `isUserGesture`).
 */
export function ConnectHint({
  texts,
  google,
  hasTarget,
  consoleAccount,
  onConnect,
}: {
  texts: ConnectHintTexts
  google: GoogleAccountState | null
  hasTarget: boolean
  consoleAccount: string | null
  onConnect: (event: GestureEvent) => void
}) {
  const t = useMessages()

  if (google !== null && google.connections === null) {
    // The list of connections is still being read, so what to suggest is not known yet.
    return null
  }

  // INFO: Another project is the free project (2026-11-18): even with access allowed, this project cannot be used.
  // Instead of the button that allows access, it shows the line about the limit of one project and [Activate all
  // projects]. When there is no active project yet and confirmation is needed (2026-11-20, `claim`; the permission is
  // already there), it is [Activate this project ({ID})].
  if (google !== null && isProjectGated(google)) {
    return <ProjectGate google={google} />
  }

  if (google === null || !hasTarget || isImportUnavailable(google) || google.failure === 'load') {
    return (
      <div className="doc-edit-hint">
        <p>{texts.unavailable}</p>
      </div>
    )
  }

  if (consoleAccount === null) {
    return (
      <div className="doc-edit-hint">
        <p>{texts.accountUnknown}</p>
      </div>
    )
  }

  return (
    <div className="doc-edit-hint">
      <button type="button" className="text-button" disabled={google.isConnecting} onClick={onConnect}>
        {google.isConnecting ? t.docEdit.google.connecting : texts.allow}
      </button>
      <p className="doc-edit-hint-note">{t.common.allowWith(consoleAccount)}</p>
      {google.failure !== null ? (
        <p className="doc-edit-hint-error">{t.importDialog.accountErrors[google.failure]}</p>
      ) : null}
    </div>
  )
}

/**
 * The spinner that dialogs which read through Google as soon as they open (document history, editing a user) show in
 * place of the content (since 2026-11-17: while reading, the content was empty, so the dialog was as tall as the single
 * path line and then jumped). It has no text: the line in the footer (`aria-live`) says that it is reading.
 */
export function DialogLoading() {
  return (
    <div className="doc-edit-loading" aria-hidden="true">
      <span className="doc-edit-spinner" />
    </div>
  )
}

/** The code and Google's text, which can contain a document path. Only shown on the screen. */
export function failureLine(failure: GoogleFailure): string {
  return failure.detail ? `${failure.code}: ${failure.detail}` : failure.code
}
