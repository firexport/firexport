import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { MAX_CLAIMS_BYTES, hasGoogleApiPermission, requestGoogleApi } from '../../../../utils/googleApi'
import type { AuthUserReadResult, AuthUserUpdateConflict } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { ConnectHint, DialogLoading, failureLine } from '../../firestore/edit/GoogleHints'
import { googleFailureKind, googleFailureOf, writeAccountOf } from '../../firestore/edit/googleWrite'
import type { GoogleFailure } from '../../firestore/edit/googleWrite'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { handleDialogEscape, leaveFocusedControl, showDialog, useConsoleDark, useScrimClose } from '../../ui/dialog'
import { DoneToast, useDoneToast } from '../../ui/DoneToast'
import { CloseIcon, RemoveCircleIcon, UndoIcon, VisibilityIcon, VisibilityOffIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../../views'
import { useConsoleAddUser } from '../addUser/consoleButton'
import { newProviderDraft } from '../addUser/model'
import type { ProviderDraft } from '../addUser/model'
import { AddButton, ClaimRows } from '../claims/ClaimRows'
import { countClaims, newClaimNode, updateClaims } from '../claims/model'
import type { ClaimNode } from '../claims/model'
import { RELOAD_USERS_BUTTON } from '../usersPage'
import {
  closeEditUserDialog,
  finishEditUserDialog,
  setEditUserRunning,
  takeEditUserReturnFocus,
  useEditUserDialog,
} from './dialogStore'
import type { EditUserRequest } from './dialogStore'
import {
  editFingerprintOf,
  editFormOf,
  editUserShapeOf,
  hasEditUserProblems,
  userUpdateOf,
  validateEditUser,
  verifiedAfterEmailEdit,
  whoOf,
} from './model'
import type { EditUserBase, EditUserFieldProblem, EditUserForm, EditUserLinkProblem, EditUserProblems } from './model'

// The "Edit user" dialog (2026-10-26). It is opened by "Edit user", which we insert into the row menu (the console's ⋮)
// of Authentication > Users (menu.ts). It edits the whole user, not just the custom claims. From 2026-10-24 to 10-26
// the pencil on the user details card opened a dialog that edited only claims (auth/claims/ClaimsDialog.tsx), and this
// dialog took its place. The skeleton (reading, reading again before writing, stopping) is the same as in that dialog,
// and the fields are the four groups of the advanced "Add user" dialog (auth/addUser/): sign-in, profile, providers,
// claims.
//
// - **It reads and writes only with a Google account**: the console's row menu has only password reset, disable and
//   delete, so there is nothing to press. The account to write with follows the same rule as in the claims dialog
//   before it (`writeAccountOf` in firestore/edit/googleWrite.ts: only when the account signed in to the console is
//   connected with the `identityToolkit` scope). Otherwise a line asking to connect is shown.
// - **Opening it reads from the server** (`authUserRead`; Auth lookups are not billed). The form is filled with the
//   server's values; the values the card was showing (the record received over the bridge) are not used. The header
//   shows the user as the server describes them (email → phone number → display name).
// - **Saving sends only the changed fields** (`authUserUpdate`, a single `accounts:update`; the rules of the fields are
//   in the header comment of model.ts). `accounts:update` has no precondition, so the dialog **reads again right before
//   writing** and does not write if the user differs from when it was opened (`stale`). A gap between that read and the
//   write remains. If another user already has the new email, the new phone number or the provider to link, nothing is
//   written and that field says so (the background looks it up).
// - **It takes a new password**: the field is `type=password` (the eye button shows it), `autoComplete="new-password"`.
//   The value goes to the background once and is not kept anywhere. Analytics carries only whether it was changed. The
//   current password is neither read nor shown.
// - It uses the user's IAM permissions, so Security Rules do not matter. Saving, connecting, reconnecting and reading
//   again work only on real user input (`isUserGesture`), and the host is a closed shadow (dialogHost.tsx). What is
//   written to is the project and UID frozen at the moment "Edit user" was pressed (dialogStore.ts).
// - On success it closes (one notice, ui/DoneToast.tsx) and presses the console's Refresh, so that the table and the
//   card show the new values from the record the console receives again. It does not close while reading or writing. If
//   it is not known whether the write arrived, it locks the fields and presses Refresh, so that the user can check in
//   the table.
// - Analytics: `ui_view` (`auth_user_edit`, on every open) and `console_tool` (`auth_edit_user`: for every read and
//   save, the result, which fields were changed and the time, plus the code of the Google error on failure). UID,
//   email, phone number, name, password, claim names and values, and provider IDs are not included.

/** Field names: only a field that has lost focus shows its problem (so that it is not red while typing). */
type TextField = 'email' | 'password' | 'phoneNumber' | 'displayName' | 'photoUrl'

/**
 * Why it stopped without saving. The fields stay open: the user edits them or reads again. When `stage` is `check`, it
 * stopped at the read before writing (nothing was written).
 */
type Stop =
  | { kind: 'stale' }
  | { kind: 'conflict'; conflict: AuthUserUpdateConflict }
  | { kind: 'failed'; stage: 'check' | 'write'; failure: GoogleFailure }

type Phase =
  /** Waiting for an account to write with: a line asking to connect is shown. */
  | { kind: 'waiting' }
  | { kind: 'reading' }
  | { kind: 'read_failed'; failure: GoogleFailure }
  /** That UID does not exist in this project. */
  | { kind: 'missing' }
  | { kind: 'editing'; stop: Stop | null }
  | { kind: 'saving' }
  /**
   * It is not known whether the write reached Google: the user is not asked to press again (they have to look in the
   * table).
   */
  | { kind: 'unconfirmed'; failure: GoogleFailure }

/**
 * What the provider ID field suggests: the same Firebase federated providers as in the advanced "Add user" dialog (the
 * names in the console's "Sign-in method").
 */
const PROVIDER_SUGGESTIONS = [
  'google.com',
  'apple.com',
  'facebook.com',
  'github.com',
  'twitter.com',
  'microsoft.com',
  'yahoo.com',
]

export function EditUserDialog() {
  const t = useMessages()
  const { request, isRunning, serial, done } = useEditUserDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  const isOpen = request !== null
  const isDark = useConsoleDark(isOpen)
  const toast = useDoneToast(done, isOpen)
  const titleId = useId()

  const close = () => {
    closeEditUserDialog()
  }

  const scrim = useScrimClose(close)

  useLayoutEffect(() => {
    const dialog = dialogRef.current

    if (dialog === null) {
      return
    }

    if (isOpen) {
      wasOpenRef.current = true

      if (!dialog.open) {
        showDialog(dialog)
      }

      return
    }

    if (!wasOpenRef.current) {
      return
    }

    wasOpenRef.current = false

    if (dialog.open) {
      dialog.close()
    }

    takeEditUserReturnFocus()?.focus()
  }, [isOpen])

  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView('auth_user_edit')
    }
  }, [request, serial])

  return (
    <>
      <dialog
        ref={dialogRef}
        className={`doc-edit auth-add-user auth-edit-user${isDark ? ' dark' : ''}`}
        aria-labelledby={titleId}
        style={{ colorScheme: isDark ? 'dark' : 'light' }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && isRunning) {
            event.preventDefault()
            return
          }

          handleDialogEscape(event, dialogRef.current, close)
        }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) {
            return
          }

          if (isRunning) {
            event.preventDefault()
            return
          }

          leaveFocusedControl(dialogRef.current)
          close()
        }}
        onClose={() => {
          // A close that could not be prevented (the browser ignored the cancel): if it is reading or writing, show the
          // dialog again. Otherwise bring the state in line.
          const dialog = dialogRef.current

          if (request === null || dialog === null) {
            return
          }

          if (isRunning) {
            showDialog(dialog)
            return
          }

          close()
        }}
        {...scrim}
      >
        {request !== null ? (
          <div className="doc-edit-shell">
            <header className="doc-edit-head">
              <h2 id={titleId} className="doc-edit-title">
                {t.authEditUser.title}
              </h2>
              {/* Says who put up this dialog, because it appears on top of the console (same reasoning as the edit
                  dialog). */}
              <FirexportBrand size={14} className="doc-edit-brand" />
              <button
                type="button"
                className="doc-edit-close"
                aria-label={t.common.close}
                title={t.common.close}
                disabled={isRunning}
                onClick={close}
              >
                <span className="icon">
                  <CloseIcon />
                </span>
              </button>
            </header>
            <EditUserBody key={serial} request={request} onClose={close} />
          </div>
        ) : null}
      </dialog>

      <DoneToast text={toast} />
    </>
  )
}

type BodyProps = { request: EditUserRequest; onClose: () => void }

function EditUserBody(props: BodyProps) {
  // INFO: Google accounts are read only in builds whose manifest has `identity` (utils/googleApi.ts); without it, the
  // background is not even asked. The menu item too is shown only in such builds (menu.ts), so only tests reach this
  // branch.
  return hasGoogleApiPermission() ? (
    <EditUserBodyWithGoogle {...props} />
  ) : (
    <EditUserFormView {...props} google={null} />
  )
}

function EditUserBodyWithGoogle(props: BodyProps) {
  const google = useGoogleAccount('identityToolkit', { projectId: props.request.projectId })

  return <EditUserFormView {...props} google={google} />
}

function EditUserFormView({ request, onClose, google }: BodyProps & { google: GoogleAccountState | null }) {
  const t = useMessages()
  const texts = t.authEditUser
  const [phase, setPhase] = useState<Phase>({ kind: 'waiting' })
  /** The server's values at the time of opening (or of reading again) and their fingerprint. Null before reading. */
  const [loaded, setLoaded] = useState<{ base: EditUserBase; fingerprint: string } | null>(null)
  const [form, setForm] = useState<EditUserForm | null>(null)
  const [who, setWho] = useState<string | null>(null)
  const [touched, setTouched] = useState<ReadonlySet<TextField>>(new Set())
  const [showPassword, setShowPassword] = useState(false)
  /**
   * Whether the user changed "Email is verified" by hand. If not, it follows an edit of the email, the way Firebase
   * does it (`verifiedAfterEmailEdit` in model.ts).
   */
  const [verifiedTouched, setVerifiedTouched] = useState(false)
  const startedRef = useRef(false)
  const consoleAddUser = useConsoleAddUser()
  const target = useMemo(() => ({ projectId: request.projectId }), [request.projectId])
  const { consoleAccount, googleAccount } = writeAccountOf(google, true, 'identityToolkit')
  const base = loaded?.base ?? null
  const problems = useMemo(() => (form && base ? validateEditUser(form, base) : null), [form, base])
  const update = useMemo(
    () => (form && base && problems && !hasEditUserProblems(problems) ? userUpdateOf(form, base, request.uid) : null),
    [form, base, problems, request.uid],
  )
  const hasProblems = problems !== null && hasEditUserProblems(problems)
  const isBusy = phase.kind === 'reading' || phase.kind === 'saving'
  const fieldIds = useId()

  const track = (
    stage: 'read' | 'write',
    outcome: string,
    startedAt: number,
    extra: { [key: string]: string | number | boolean } = {},
  ) => {
    trackConsoleTool('auth_edit_user', {
      screen: 'auth_users',
      method: 'google',
      stage,
      outcome,
      duration: (Date.now() - startedAt) / 1000,
      ...extra,
    })
  }

  const readUser = async (account: string): Promise<AuthUserReadResult> =>
    (await requestGoogleApi('authUserRead', { account, target, request: { localId: request.uid } })).result

  /** Reads from the server and fills the form: on opening and on "Read again". Unsaved edits are discarded. */
  const load = async (account: string) => {
    const startedAt = Date.now()

    setPhase({ kind: 'reading' })
    setEditUserRunning(true)

    try {
      const result = await readUser(account)

      if (!result.found) {
        track('read', 'missing', startedAt)
        setPhase({ kind: 'missing' })
        return
      }

      const opened = editFormOf(result.user)

      setWho(whoOf(result.user))
      setLoaded({ base: opened.base, fingerprint: editFingerprintOf(result.user) })
      setForm(opened.form)
      setTouched(new Set())
      setVerifiedTouched(false)
      track('read', 'loaded', startedAt, {
        count_claims: opened.form.claims === null ? 0 : countClaims(opened.form.claims),
        claims_object: opened.form.claims !== null,
        count_providers: result.user.providers.length,
      })
      setPhase({ kind: 'editing', stop: null })
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      track('read', 'failed', startedAt, { failure_reason: failure.code })
      setPhase({ kind: 'read_failed', failure })
    } finally {
      setEditUserRunning(false)
    }
  }

  // When there is an account to write with, it reads right away, once only (reading again is a button). After
  // connecting from the line that asks for it, it reads on the spot.
  useEffect(() => {
    if (googleAccount === null || startedRef.current) {
      return
    }

    startedRef.current = true
    load(googleAccount).catch((e) => console.log(e))
  }, [googleAccount])

  const save = async (event: GestureEvent) => {
    // INFO: Writes with the user's IAM permissions, so a `click()` by a page script does nothing (the same rule as
    // claims and changing an ID, ui/userGesture.ts).
    if (
      googleAccount === null ||
      phase.kind !== 'editing' ||
      phase.stop?.kind === 'stale' ||
      loaded === null ||
      form === null ||
      update === null ||
      !isUserGesture(event)
    ) {
      return
    }

    const account = googleAccount
    const startedAt = Date.now()
    const shape = editUserShapeOf(update, form)
    let stage: 'check' | 'write' = 'check'

    setPhase({ kind: 'saving' })
    setEditUserRunning(true)

    try {
      // `accounts:update` has no precondition, so it reads again right before writing and checks that the user is the
      // same as when it was opened.
      const latest = await readUser(account)

      if (!latest.found) {
        track('write', 'missing', startedAt, shape)
        setPhase({ kind: 'missing' })
        return
      }

      if (editFingerprintOf(latest.user) !== loaded.fingerprint) {
        track('write', 'stale', startedAt, shape)
        setPhase({ kind: 'editing', stop: { kind: 'stale' } })
        return
      }

      stage = 'write'

      const result = (await requestGoogleApi('authUserUpdate', { account, target, request: update })).result

      if (!result.updated) {
        track('write', 'exists', startedAt, { ...shape, conflict: result.conflict })
        setPhase({ kind: 'editing', stop: { kind: 'conflict', conflict: result.conflict } })
        return
      }
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      // INFO: If it stopped while reading again, nothing was written: even an error that leaves the arrival unknown
      // does not mean "unknown" here.
      if (stage === 'write' && failure.uncertain) {
        track('write', 'unconfirmed', startedAt, { ...shape, failure_reason: failure.code })
        setPhase({ kind: 'unconfirmed', failure })
        // It may have changed: makes the console fetch the list again so that the user can look in the table.
        document.querySelector<HTMLElement>(RELOAD_USERS_BUTTON)?.click()
        return
      }

      // The user was deleted after the second read: Google rejects with `INVALID_ARGUMENT: USER_NOT_FOUND` (nothing was
      // written).
      if (failure.detail.startsWith('USER_NOT_FOUND')) {
        track('write', 'missing', startedAt, shape)
        setPhase({ kind: 'missing' })
        return
      }

      track('write', 'failed', startedAt, { ...shape, failure_reason: failure.code })
      setPhase({ kind: 'editing', stop: { kind: 'failed', stage, failure } })
      return
    } finally {
      setEditUserRunning(false)
    }

    track('write', 'saved', startedAt, shape)
    // If the email was changed, the notice uses the new one: that row in the table shows the new email too.
    finishEditUserDialog(texts.doneToast(update.email ?? who ?? (request.identifier || request.uid)))
    // When the console fetches the list again, the table and the card show the new values (the bridge,
    // auth/capture.ts).
    document.querySelector<HTMLElement>(RELOAD_USERS_BUTTON)?.click()
  }

  const reload = (event: GestureEvent) => {
    if (googleAccount !== null && !isBusy && isUserGesture(event)) {
      load(googleAccount).catch((e) => console.log(e))
    }
  }

  const connect = (event: GestureEvent) => {
    if (google !== null && consoleAccount !== null && isUserGesture(event)) {
      google.connect(consoleAccount).catch((e) => console.log(e))
    }
  }

  // Consent is needed again: opens the window for that account. Once done, the user presses "Read again" or "Save"
  // again.
  const reconnect = (event: GestureEvent) => {
    if (google !== null && googleAccount !== null && isUserGesture(event)) {
      google.connect(googleAccount).catch((e) => console.log(e))
    }
  }

  const edit = (change: (current: EditUserForm) => EditUserForm) => {
    setForm((current) => (current === null ? current : change(current)))

    // After an edit, the earlier stop (a rejection, a collision) is no longer relevant. A change made in the meantime
    // (`stale`) is cleared only by reading again.
    if (phase.kind === 'editing' && phase.stop !== null && phase.stop.kind !== 'stale') {
      setPhase({ kind: 'editing', stop: null })
    }
  }

  const isEditing = phase.kind === 'editing' || phase.kind === 'saving'
  const stop = phase.kind === 'editing' ? phase.stop : null
  const isLocked = phase.kind !== 'editing' || stop?.kind === 'stale'
  // While the list of connections and then that user are being read (also when reading again), a spinner is shown where
  // the fields will be. If that place were empty, the dialog would be one user line high and then jump (since
  // 2026-11-17).
  const isLoading =
    phase.kind === 'reading' || (phase.kind === 'waiting' && (google?.connections === null || googleAccount !== null))

  return (
    <>
      <div className="doc-edit-body">
        <p className="doc-edit-path">
          <span className="doc-edit-label">{texts.user}</span>
          <span className="auth-edit-user-who">{who ?? request.identifier}</span>
          <code>{request.uid}</code>
        </p>
        {isLoading ? <DialogLoading /> : null}
        {isEditing && form !== null && base !== null && problems !== null ? (
          <EditUserFields
            form={form}
            base={base}
            problems={problems}
            touched={touched}
            showPassword={showPassword}
            locked={isLocked}
            providerOff={consoleAddUser.disabled}
            fieldIds={fieldIds}
            onEdit={edit}
            onTouch={(field) => {
              setTouched((current) => (current.has(field) ? current : new Set([...current, field])))
            }}
            onEmail={(email) => {
              edit((current) => ({
                ...current,
                email,
                emailVerified: verifiedTouched ? current.emailVerified : verifiedAfterEmailEdit(email, base),
              }))
            }}
            onVerified={(emailVerified) => {
              setVerifiedTouched(true)
              edit((current) => ({ ...current, emailVerified }))
            }}
            onTogglePassword={() => {
              setShowPassword((current) => !current)
            }}
          />
        ) : null}
        {isEditing && (update?.email !== undefined || update?.password !== undefined || update?.disabled === true) ? (
          <p className="doc-edit-note auth-edit-user-session">{texts.sessionNote}</p>
        ) : null}
      </div>
      {phase.kind === 'missing' ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{texts.missing}</p>
        </div>
      ) : null}
      {phase.kind === 'read_failed' ? (
        <FailureNotice
          message={texts.readFailures[googleFailureKind(phase.failure)]}
          failure={phase.failure}
          onReconnect={reconnect}
          onReload={reload}
        />
      ) : null}
      {stop?.kind === 'stale' ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{texts.stale}</p>
          <div className="doc-edit-stopped-actions">
            <button type="button" className="text-button" onClick={reload}>
              {texts.readLatest}
            </button>
          </div>
        </div>
      ) : null}
      {stop?.kind === 'conflict' ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{texts.conflicts[stop.conflict]}</p>
        </div>
      ) : null}
      {stop?.kind === 'failed' ? (
        <FailureNotice
          message={failureMessage(texts, stop)}
          failure={stop.failure}
          onReconnect={reconnect}
          onReload={null}
        />
      ) : null}
      {phase.kind === 'unconfirmed' ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{texts.failures.uncertain}</p>
          <p>
            <code className="doc-edit-failure-code">{failureLine(phase.failure)}</code>
          </p>
        </div>
      ) : null}
      {googleAccount === null ? (
        <ConnectHint texts={texts} google={google} hasTarget consoleAccount={consoleAccount} onConnect={connect} />
      ) : null}
      <footer className="doc-edit-foot">
        <span className="doc-edit-summary" aria-live="polite">
          {phase.kind === 'reading'
            ? texts.reading
            : phase.kind === 'saving'
              ? texts.saving
              : isEditing
                ? hasProblems
                  ? texts.fixFirst
                  : update !== null
                    ? texts.changed
                    : texts.noChanges
                : null}
        </span>
        <button type="button" className="secondary" disabled={isBusy} onClick={onClose}>
          {isEditing ? t.common.cancel : t.common.close}
        </button>
        {isEditing ? (
          <button
            type="button"
            className="primary"
            disabled={googleAccount === null || phase.kind !== 'editing' || stop?.kind === 'stale' || update === null}
            onClick={save}
          >
            {phase.kind === 'saving' ? texts.saving : t.common.save}
          </button>
        ) : null}
      </footer>
    </>
  )
}

/**
 * The four groups: sign-in, profile, providers, claims. The same look (the same classes) as the advanced "Add user"
 * dialog.
 */
function EditUserFields({
  form,
  base,
  problems,
  touched,
  showPassword,
  locked,
  providerOff,
  fieldIds,
  onEdit,
  onTouch,
  onEmail,
  onVerified,
  onTogglePassword,
}: {
  form: EditUserForm
  base: EditUserBase
  problems: EditUserProblems
  touched: ReadonlySet<TextField>
  showPassword: boolean
  locked: boolean
  providerOff: boolean
  fieldIds: string
  onEdit: (change: (current: EditUserForm) => EditUserForm) => void
  onTouch: (field: TextField) => void
  onEmail: (email: string) => void
  onVerified: (emailVerified: boolean) => void
  onTogglePassword: () => void
}) {
  const t = useMessages()
  const texts = t.authEditUser
  const add = t.authAddUser
  const user = base.user

  const textProps = (field: TextField) => ({
    id: `${fieldIds}-${field}`,
    value: form[field],
    spellCheck: false,
    autoComplete: 'off',
    className: touched.has(field) && field in problems.fields ? 'invalid' : undefined,
    'aria-invalid': touched.has(field) && field in problems.fields ? true : undefined,
    onChange: (event: { target: { value: string } }) => {
      const value = event.target.value

      if (field === 'email') {
        onEmail(value)
        return
      }

      onEdit((current) => ({ ...current, [field]: value }))
    },
    onBlur: () => {
      onTouch(field)
    },
  })

  const problemOf = (field: Exclude<TextField, 'displayName'>): ReactNode => {
    const problem = problems.fields[field]

    return touched.has(field) && problem !== undefined ? (
      <p className="doc-edit-problem">{problemText(t, problem)}</p>
    ) : null
  }

  const changeClaim = (id: string, change: (node: ClaimNode) => ClaimNode | null) => {
    onEdit((current) =>
      current.claims === null ? current : { ...current, claims: updateClaims(current.claims, id, change) },
    )
  }

  const changeLink = (change: Partial<Omit<ProviderDraft, 'id'>>) => {
    onEdit((current) => (current.link === null ? current : { ...current, link: { ...current.link, ...change } }))
  }

  const emailEmpty = form.email.trim() === ''
  const providerOptionsId = `${fieldIds}-providers`
  const link = problems.link

  return (
    <fieldset className="doc-edit-fields auth-add-user-fields" disabled={locked}>
      <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-sign-in`}>
        <h3 id={`${fieldIds}-sign-in`} className="auth-add-user-heading">
          {add.sections.signIn}
        </h3>
        <div className="auth-add-user-grid">
          <div className="doc-edit-cell">
            <label className="doc-edit-label" htmlFor={`${fieldIds}-email`}>
              {add.fields.email}
            </label>
            <input type="text" inputMode="email" placeholder="name@example.com" {...textProps('email')} />
            {problemOf('email')}
          </div>
          <div className="doc-edit-cell">
            <label className="doc-edit-label" htmlFor={`${fieldIds}-password`}>
              {texts.fields.password}
            </label>
            <div className="auth-add-user-password">
              <input
                type={showPassword ? 'text' : 'password'}
                placeholder={user.hasPassword ? texts.placeholders.keepPassword : texts.placeholders.noPassword}
                {...textProps('password')}
                autoComplete="new-password"
              />
              <button
                type="button"
                className="doc-edit-icon-button"
                aria-label={showPassword ? add.hidePassword : add.showPassword}
                title={showPassword ? add.hidePassword : add.showPassword}
                aria-pressed={showPassword}
                onClick={onTogglePassword}
              >
                <span className="icon">{showPassword ? <VisibilityOffIcon /> : <VisibilityIcon />}</span>
              </button>
            </div>
            {problemOf('password')}
          </div>
          <div className="doc-edit-cell">
            <label className="doc-edit-label" htmlFor={`${fieldIds}-phoneNumber`}>
              {add.fields.phoneNumber}
            </label>
            <input type="text" inputMode="tel" placeholder="+15555550100" {...textProps('phoneNumber')} />
            {problemOf('phoneNumber')}
          </div>
        </div>
        <label className="auth-add-user-check">
          <input
            type="checkbox"
            checked={form.emailVerified && !emailEmpty}
            disabled={emailEmpty}
            onChange={(event) => {
              onVerified(event.target.checked)
            }}
          />
          <span>{add.fields.emailVerified}</span>
        </label>
        {form.email.trim() !== (user.email ?? '') && !emailEmpty ? (
          <p className="doc-edit-note">{texts.emailChangedNote}</p>
        ) : null}
        <p className="doc-edit-note">{user.hasPassword ? texts.passwordNote : texts.noPasswordNote}</p>
        {/* The console turns "Add user" off for one reason only: email/password sign-in is off
            (auth/addUser/consoleButton.ts). A password set while it is off cannot be used until it is turned on. */}
        {providerOff && form.password !== '' ? (
          <p className="doc-edit-note auth-add-user-provider-off">{add.passwordProviderOff}</p>
        ) : null}
      </section>

      <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-profile`}>
        <h3 id={`${fieldIds}-profile`} className="auth-add-user-heading">
          {add.sections.profile}
        </h3>
        <div className="auth-add-user-grid">
          <div className="doc-edit-cell">
            <label className="doc-edit-label" htmlFor={`${fieldIds}-displayName`}>
              {add.fields.displayName}
            </label>
            <input type="text" {...textProps('displayName')} />
          </div>
          <div className="doc-edit-cell">
            <label className="doc-edit-label" htmlFor={`${fieldIds}-photoUrl`}>
              {add.fields.photoUrl}
            </label>
            <input type="text" inputMode="url" placeholder="https://" {...textProps('photoUrl')} />
            {problemOf('photoUrl')}
          </div>
        </div>
        <label className="auth-add-user-check">
          <input
            type="checkbox"
            checked={form.disabled}
            onChange={(event) => {
              const disabled = event.target.checked
              onEdit((current) => ({ ...current, disabled }))
            }}
          />
          <span>{add.fields.disabled}</span>
        </label>
      </section>

      <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-providers-title`}>
        <h3 id={`${fieldIds}-providers-title`} className="auth-add-user-heading">
          {texts.providersTitle}
        </h3>
        {user.providers.length > 0 || form.link !== null ? (
          <ul className="doc-edit-rows auth-add-user-providers">
            {user.providers.map((provider) => {
              const isUnlinked = form.unlinked.includes(provider.providerId)

              return (
                <li key={provider.providerId} className={`doc-edit-row${isUnlinked ? ' is-deleted' : ''}`}>
                  <div className="doc-edit-line auth-edit-user-linked">
                    <span className="auth-edit-user-provider-id">{provider.providerId}</span>
                    <span className="auth-edit-user-raw-id">{provider.rawId}</span>
                    {provider.email !== undefined ? (
                      <span className="auth-edit-user-provider-email">{provider.email}</span>
                    ) : null}
                    <button
                      type="button"
                      className="doc-edit-icon-button"
                      aria-label={
                        isUnlinked ? texts.keepLinked(provider.providerId) : texts.unlink(provider.providerId)
                      }
                      title={isUnlinked ? texts.keepLinked(provider.providerId) : texts.unlink(provider.providerId)}
                      onClick={() => {
                        onEdit((current) => ({
                          ...current,
                          unlinked: isUnlinked
                            ? current.unlinked.filter((id) => id !== provider.providerId)
                            : [...current.unlinked, provider.providerId],
                        }))
                      }}
                    >
                      <span className="icon">{isUnlinked ? <UndoIcon /> : <RemoveCircleIcon />}</span>
                    </button>
                  </div>
                </li>
              )
            })}
            {form.link !== null ? (
              <LinkRow
                draft={form.link}
                problem={link}
                listId={providerOptionsId}
                onChange={changeLink}
                onRemove={() => {
                  onEdit((current) => ({ ...current, link: null }))
                }}
              />
            ) : null}
          </ul>
        ) : null}
        <datalist id={providerOptionsId}>
          {PROVIDER_SUGGESTIONS.map((providerId) => (
            <option key={providerId} value={providerId} />
          ))}
        </datalist>
        {form.link === null ? (
          <AddButton
            label={add.addProvider}
            onClick={() => {
              onEdit((current) => ({ ...current, link: newProviderDraft() }))
            }}
          />
        ) : (
          <p className="doc-edit-note">{texts.oneLinkNote}</p>
        )}
      </section>

      <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-claims`}>
        <h3 id={`${fieldIds}-claims`} className="auth-add-user-heading">
          {add.sections.claims}
        </h3>
        {form.claims === null ? (
          <>
            <p className="doc-edit-note">{texts.claimsNotObject}</p>
            <pre className="auth-edit-user-raw">{user.customAttributes ?? ''}</pre>
          </>
        ) : (
          <>
            {form.claims.length === 0 ? <p className="doc-edit-note">{t.authClaims.empty}</p> : null}
            <ClaimRows nodes={form.claims} parent="claims" problems={problems.claims} onChange={changeClaim} />
            <AddButton
              label={t.authClaims.addClaim}
              onClick={() => {
                onEdit((current) =>
                  current.claims === null
                    ? current
                    : { ...current, claims: [...current.claims, newClaimNode('string')] },
                )
              }}
            />
            {problems.claimsBytes > MAX_CLAIMS_BYTES ? (
              <p className="doc-edit-problem">{t.authClaims.tooLarge(problems.claimsBytes, MAX_CLAIMS_BYTES)}</p>
            ) : (
              <p className="doc-edit-note">{t.authClaims.bytes(problems.claimsBytes, MAX_CLAIMS_BYTES)}</p>
            )}
            <p className="doc-edit-note">{t.authClaims.tokenNote}</p>
          </>
        )}
      </section>
    </fieldset>
  )
}

/**
 * The row of the one provider to link this time: `provider ID · user ID · email ⊖` (the same fields as in the advanced
 * "Add user" dialog).
 */
function LinkRow({
  draft,
  problem,
  listId,
  onChange,
  onRemove,
}: {
  draft: ProviderDraft
  problem: EditUserLinkProblem | null
  listId: string
  onChange: (change: Partial<Omit<ProviderDraft, 'id'>>) => void
  onRemove: () => void
}) {
  const t = useMessages()
  const add = t.authAddUser

  return (
    <li className="doc-edit-row is-new">
      <div className="doc-edit-line">
        <label className="doc-edit-cell auth-add-user-provider-id">
          <span className="doc-edit-label">{add.fields.providerId}</span>
          <input
            type="text"
            list={listId}
            value={draft.providerId}
            spellCheck={false}
            autoComplete="off"
            className={problem?.providerId ? 'invalid' : undefined}
            aria-invalid={problem?.providerId ? true : undefined}
            onChange={(event) => {
              onChange({ providerId: event.target.value })
            }}
          />
        </label>
        <label className="doc-edit-cell auth-add-user-raw-id">
          <span className="doc-edit-label">{add.fields.rawId}</span>
          <input
            type="text"
            value={draft.rawId}
            spellCheck={false}
            autoComplete="off"
            className={problem?.rawId ? 'invalid' : undefined}
            aria-invalid={problem?.rawId ? true : undefined}
            onChange={(event) => {
              onChange({ rawId: event.target.value })
            }}
          />
        </label>
        <label className="doc-edit-cell auth-add-user-provider-email">
          <span className="doc-edit-label">{add.fields.providerEmail}</span>
          <input
            type="text"
            inputMode="email"
            value={draft.email}
            spellCheck={false}
            autoComplete="off"
            className={problem?.email ? 'invalid' : undefined}
            aria-invalid={problem?.email ? true : undefined}
            onChange={(event) => {
              onChange({ email: event.target.value })
            }}
          />
        </label>
        <button
          type="button"
          className="doc-edit-icon-button"
          aria-label={add.removeProvider}
          title={add.removeProvider}
          onClick={onRemove}
        >
          <span className="icon">
            <RemoveCircleIcon />
          </span>
        </button>
      </div>
      {problem?.providerId ? <p className="doc-edit-problem">{problemText(t, problem.providerId)}</p> : null}
      {problem?.rawId ? <p className="doc-edit-problem">{add.problems[problem.rawId]}</p> : null}
      {problem?.email ? <p className="doc-edit-problem">{add.problems[problem.email]}</p> : null}
    </li>
  )
}

/**
 * The text of a field's problem: the two that exist only when editing a user (`email_required`, `provider_linked`)
 * belong to this dialog, and the rest are the texts of the advanced "Add user" dialog (the same rules).
 */
function problemText(
  t: Messages,
  problem: EditUserFieldProblem | NonNullable<EditUserLinkProblem['providerId']>,
): string {
  return problem === 'email_required' || problem === 'provider_linked'
    ? t.authEditUser.problems[problem]
    : t.authAddUser.problems[problem]
}

function failureMessage(texts: Messages['authEditUser'], stop: Extract<Stop, { kind: 'failed' }>) {
  const kind = googleFailureKind(stop.failure)

  // INFO: If it stopped at the read before writing, nothing was written: even an error that leaves the arrival unknown
  // is "Couldn't check".
  return stop.stage === 'check' && (kind === 'uncertain' || kind === 'other') ? texts.checkFailed : texts.failures[kind]
}

/**
 * A rejection by Google: the reason, plus the code and message (on screen only; the event carries only the code).
 * "Allow access" when consent is needed, "Read again" when it was a read.
 */
function FailureNotice({
  message,
  failure,
  onReconnect,
  onReload,
}: {
  message: string
  failure: GoogleFailure
  onReconnect: (event: GestureEvent) => void
  onReload: ((event: GestureEvent) => void) | null
}) {
  const t = useMessages()
  const isConsent = googleFailureKind(failure) === 'consent'

  return (
    <div className="doc-edit-stopped" role="alert">
      <p>{message}</p>
      <p>
        <code className="doc-edit-failure-code">{failureLine(failure)}</code>
      </p>
      {isConsent || onReload !== null ? (
        <div className="doc-edit-stopped-actions">
          {isConsent ? (
            <button type="button" className="text-button" onClick={onReconnect}>
              {t.docEdit.google.allowAccess}
            </button>
          ) : null}
          {onReload !== null ? (
            <button type="button" className="text-button" onClick={onReload}>
              {t.authEditUser.readAgain}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
