import type { ReactNode } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { ProjectGate } from '../ui/ProjectGate'
import { isUserGesture } from '../ui/userGesture'
import { ErrorRow } from './ErrorRow'
import { isProjectGated } from './useGoogleAccount'
import type { GoogleAccountState } from './useGoogleAccount'

// The account and the destination in the import dialog (2026-10-23; the earlier AccountSection and WhereSection were
// removed). The rules:
//
// - When all is well, the collection and the account are not editable.
// - They do need to be confirmed: which account writes to which collection is always visible.
// - Only when something is wrong with the account does the dialog say so and offer the fix (authorize again, or
//   authorize with another account). This is not always visible: it appears only once an exception is known, and the
//   exception is found out as early as possible.
//
// So there are two parts.
// - **`ConfirmList`**: the confirmation lines for the destination and the account. There is nothing to pick (the
//   destination is the URL at the moment the icon was clicked, the account is the one signed in to the console,
//   useGoogleAccount.ts). The run section draws it right above the start button, so that what is written, where and as
//   whom is seen just before clicking.
// - **`AccountNotice`**: the card above the data section. It appears only when the surface decides 'this has to be
//   fixed now' (normally it is absent). The surface defines what that is. Authentication cannot write without a Google
//   account, so there it is every state that is not a usable account; in Firestore it is only a connection that exists
//   but is broken (`consent`), since without a connection the documents are created by clicking through the console
//   (firestore/import/FirestoreImport.tsx). The check made in advance on opening (`googleCheck`) reports `consent`
//   before a file is chosen.
//
// Connecting, allowing access and connecting again open the consent window. Unless `isUserGesture` holds (a page
// script's `click()`), they do nothing. The console's account is always passed as `login_hint`. If the user picks
// another account in the consent window, the connection is made but it does not become the account used for writing;
// the dialog says `other_account`.

/** One confirmation line: a name and a value. */
export type ConfirmRow = { label: string; value: ReactNode }

export function ConfirmList({ rows }: { rows: ConfirmRow[] }) {
  return (
    <dl className="import-confirm">
      {rows.map((row) => (
        <div key={row.label} className="import-confirm-row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The one button that fixes the console's account: what the state calls for (connect, allow access, connect again).
 * Absent when there is nothing to fix or the console's account is unknown. If connecting failed, one line with the
 * reason goes below it.
 */
export function AccountFix({ google, disabled = false }: { google: GoogleAccountState; disabled?: boolean }) {
  const t = useMessages()

  // INFO: Another project is the free project (2026-11-18): instead of allowing access, this shows the one-project
  // limit line and [Activate all projects] (ui/ProjectGate.tsx). If there is no active project yet (2026-11-20,
  // `claim`), it is [Activate this project ({ID})].
  if (isProjectGated(google)) {
    return <ProjectGate google={google} variant="import" />
  }

  const texts = t.importDialog
  const account = google.consoleAccount
  // INFO: Since the night of 2026-11-06 all three are [Allow access and import] with 'Allow with {account}' to its
  // right (where sign-in and access are asked for together, the button is an allow-access button that says what it
  // leads to and which account has to allow it). If the user is not signed in, the window asks for the sign-in too.
  const label = needsAllow(google) ? texts.allowAndImport : null

  return (
    <>
      {label !== null && account !== null ? (
        <div className="import-actions">
          <button
            type="button"
            className="primary"
            disabled={google.isConnecting || disabled}
            onClick={(event) => {
              if (!isUserGesture(event)) {
                return
              }

              google.connect(account).catch((e) => console.log(e))
            }}
          >
            {google.isConnecting ? texts.connecting : label}
          </button>
          <span className="note">{t.common.allowWith(account)}</span>
        </div>
      ) : null}
      {google.failure ? <ErrorRow text={texts.accountErrors[google.failure]} /> : null}
    </>
  )
}

/**
 * Access has to be allowed: not signed in, without that permission, or unable to get a token silently. One button
 * (allow access with that account and import) fixes it.
 */
export function needsAllow(google: GoogleAccountState): boolean {
  return google.status === 'none' || google.status === 'scope' || google.status === 'consent'
}

/**
 * The card above the data section: what is wrong (`text`, absent when access has to be allowed) and the button that
 * fixes it. The surface decides when it appears (see the header comment).
 */
export function AccountNotice({
  google,
  text,
  children,
  disabled = false,
}: {
  google: GoogleAccountState
  text: string | null
  /** Lines specific to the surface: below the text, above the button. */
  children?: ReactNode
  disabled?: boolean
}) {
  const t = useMessages()

  return (
    <section className="import-section import-account-gate" aria-labelledby="import-account">
      <h3 id="import-account" className="import-section-title">
        {t.importDialog.accountTitle}
      </h3>
      {text !== null ? <p className="import-account-text">{text}</p> : null}
      {children}
      <AccountFix google={google} disabled={disabled} />
    </section>
  )
}

/**
 * The text for the state, shared by the card and the blocked line of the run section. null when the account is usable
 * or not known yet. Also null when access has to be allowed: the button text says both the account and what to do
 * (2026-11-06: no explanatory text on the screen. The 'account · permission name' line was removed the same night).
 */
export function accountProblemText(t: ReturnType<typeof useMessages>, google: GoogleAccountState): string | null {
  switch (google.status) {
    case 'unavailable':
      return google.failure === 'load' ? null : t.importDialog.unavailable
    case 'unknown':
      return t.importDialog.account.unknown
    case 'none':
    case 'scope':
    case 'consent':
    case 'loading':
    case 'ready':
    // Not the free project, or asking to confirm the active project: the line and the button say it all (ProjectGate).
    case 'project':
    case 'claim':
      return null
  }
}
