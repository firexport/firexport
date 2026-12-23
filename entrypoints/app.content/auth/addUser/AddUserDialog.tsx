import { useId, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { MAX_CLAIMS_BYTES, hasGoogleApiPermission, requestGoogleApi } from '../../../../utils/googleApi'
import type { AuthUserConflict, AuthUserCreateResult } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { ConnectHint, failureLine } from '../../firestore/edit/GoogleHints'
import { googleFailureKind, googleFailureOf, writeAccountOf } from '../../firestore/edit/googleWrite'
import type { GoogleFailure } from '../../firestore/edit/googleWrite'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { handleDialogEscape, leaveFocusedControl, showDialog, useConsoleDark, useScrimClose } from '../../ui/dialog'
import { DoneToast, useDoneToast } from '../../ui/DoneToast'
import { CloseIcon, RemoveCircleIcon, VisibilityIcon, VisibilityOffIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../../views'
import { AddButton, ClaimRows } from '../claims/ClaimRows'
import { newClaimNode, updateClaims } from '../claims/model'
import type { ClaimNode } from '../claims/model'
import { RELOAD_USERS_BUTTON } from '../usersPage'
import {
  closeAddUserDialog,
  finishAddUserDialog,
  setAddUserRunning,
  takeAddUserReturnFocus,
  useAddUserDialog,
} from './dialogStore'
import { useConsoleAddUser } from './consoleButton'
import type { AddUserRequest } from './dialogStore'
import {
  EMPTY_ADD_USER_FORM,
  addUserShapeOf,
  generateUid,
  hasAddUserProblems,
  isAnonymousDraft,
  newProviderDraft,
  newUserRequestOf,
  rejectedKindOf,
  validateAddUser,
} from './model'
import type { AddUserForm, ProviderDraft } from './model'

// The advanced add user dialog (2026-10-26), opened by 'Advanced' of the 'Add user' split button in Authentication >
// Users (AddUserButton.tsx). The console's 'Add user' has only email and password, so this creates a user with the
// other fields filled in too, through the Google account.
//
// - **Created only with a Google account**: which account to use follows the same rule as the "Edit user" dialog
//   (`writeAccountOf` in firestore/edit/googleWrite.ts: only when the account signed in to the console is connected
//   with the `identityToolkit` scope). Otherwise a row asks to connect it. The target is the project frozen at the
//   moment 'Advanced' was clicked (dialogStore.ts).
// - **One user, sent once** (`authUserCreate`: background first looks for a conflicting user by that UID, email, phone
//   number and provider, and if there is none, makes one `batchCreate`. It only creates). On a conflict nothing is
//   written, and the dialog says which field it is. The rules of the fields are in the header comment of model.ts.
// - **It takes a password**: the field is `type=password` (the eye button shows it), `autoComplete="new-password"`. The
//   value goes to background once (the user's `rawPassword`, which Google hashes) and is not kept anywhere. Analytics
//   only gets whether a password was set.
// - These are the user's IAM permissions, so Security Rules do not matter. Creating, connecting and reconnecting happen
//   only on input by a person (`isUserGesture`), and the host is a closed shadow root (dialogHost.tsx).
// - **On success it closes** (with one notice, ui/DoneToast.tsx) and presses the console's Refresh, so that the console
//   loads the list again and the new user appears in the table (the same button and the same untrusted `click()` as the
//   import). If it is not known whether the request arrived, the fields are locked and Refresh is pressed, so that the
//   user can check in the table.
// - Analytics: `ui_view` (`auth_add_user`, on every opening) and `console_tool` (`auth_add_user`, `stage: create`: the
//   result, which fields were used, the time, and for a failure the Google error code). UID, email, phone number, name,
//   claims and provider ID are not sent.

/** Field names: only a field that has lost focus shows its problem (so that it is not red while typing). */
type TextField = 'uid' | 'email' | 'password' | 'phoneNumber' | 'displayName' | 'photoUrl'

/** Why it stopped without creating. The fields stay open, and an edit clears this. */
type Stop =
  | { kind: 'conflict'; conflict: AuthUserConflict }
  | { kind: 'rejected'; message: string }
  | { kind: 'failed'; failure: GoogleFailure }

type Phase =
  | { kind: 'editing'; stop: Stop | null }
  | { kind: 'saving' }
  /**
   * It is not known whether the create request reached Google: do not let the user click again (they have to look in
   * the table).
   */
  | { kind: 'unconfirmed'; failure: GoogleFailure }

/**
 * What the provider ID field suggests: the federated providers of Firebase (their names under 'Sign-in method' in the
 * console). Others (`oidc.…`, `saml.…`) can be typed too.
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

export function AddUserDialog() {
  const t = useMessages()
  const { request, isRunning, serial, done } = useAddUserDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  const isOpen = request !== null
  const isDark = useConsoleDark(isOpen)
  const toast = useDoneToast(done, isOpen)
  const titleId = useId()

  const close = () => {
    closeAddUserDialog()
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

    takeAddUserReturnFocus()?.focus()
  }, [isOpen])

  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView('auth_add_user')
    }
  }, [request, serial])

  return (
    <>
      <dialog
        ref={dialogRef}
        className={`doc-edit auth-add-user${isDark ? ' dark' : ''}`}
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
          // A close that could not be prevented (the browser ignored cancel): show it again if a request is being sent.
          // Otherwise, bring the state in line.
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
                {t.authAddUser.title}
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
            <AddUserBody key={serial} request={request} onClose={close} />
          </div>
        ) : null}
      </dialog>

      <DoneToast text={toast} />
    </>
  )
}

type BodyProps = { request: AddUserRequest; onClose: () => void }

function AddUserBody(props: BodyProps) {
  // INFO: The Google account is read only in builds whose manifest has `identity` (utils/googleApi.ts); without it,
  // background is not even asked. The split button appears only in such builds too (auth/checkAndRender.tsx), so this
  // branch is reached only in tests.
  return hasGoogleApiPermission() ? <AddUserBodyWithGoogle {...props} /> : <AddUserFormView {...props} google={null} />
}

function AddUserBodyWithGoogle(props: BodyProps) {
  const google = useGoogleAccount('identityToolkit', { projectId: props.request.projectId })

  return <AddUserFormView {...props} google={google} />
}

function AddUserFormView({ request, onClose, google }: BodyProps & { google: GoogleAccountState | null }) {
  const t = useMessages()
  const texts = t.authAddUser
  const [form, setForm] = useState<AddUserForm>(EMPTY_ADD_USER_FORM)
  const [phase, setPhase] = useState<Phase>({ kind: 'editing', stop: null })
  const [touched, setTouched] = useState<ReadonlySet<TextField>>(new Set())
  const [showPassword, setShowPassword] = useState(false)
  const consoleAddUser = useConsoleAddUser()
  const target = useMemo(() => ({ projectId: request.projectId }), [request.projectId])
  const { consoleAccount, googleAccount } = writeAccountOf(google, true, 'identityToolkit')
  const problems = useMemo(() => validateAddUser(form), [form])
  const hasProblems = hasAddUserProblems(problems)
  const isSaving = phase.kind === 'saving'
  const isLocked = phase.kind !== 'editing'
  const stop = phase.kind === 'editing' ? phase.stop : null
  const fieldIds = useId()

  const edit = (update: (current: AddUserForm) => AddUserForm) => {
    setForm(update)

    // After an edit, the earlier stop no longer applies.
    if (phase.kind === 'editing' && phase.stop !== null) {
      setPhase({ kind: 'editing', stop: null })
    }
  }

  const textProps = (field: TextField) => ({
    id: `${fieldIds}-${field}`,
    value: form[field],
    spellCheck: false,
    autoComplete: 'off',
    className: touched.has(field) && field in problems.fields ? 'invalid' : undefined,
    'aria-invalid': touched.has(field) && field in problems.fields ? true : undefined,
    onChange: (event: { target: { value: string } }) => {
      const value = event.target.value
      edit((current) => ({ ...current, [field]: value }))
    },
    onBlur: () => {
      setTouched((current) => (current.has(field) ? current : new Set([...current, field])))
    },
  })

  const problemOf = (field: Exclude<TextField, 'displayName'>): ReactNode => {
    const problem = problems.fields[field]

    return touched.has(field) && problem !== undefined ? (
      <p className="doc-edit-problem">{texts.problems[problem]}</p>
    ) : null
  }

  const changeClaim = (id: string, update: (node: ClaimNode) => ClaimNode | null) => {
    edit((current) => ({ ...current, claims: updateClaims(current.claims, id, update) }))
  }

  const changeProvider = (id: string, update: Partial<Omit<ProviderDraft, 'id'>>) => {
    edit((current) => ({
      ...current,
      providers: current.providers.map((draft) => (draft.id === id ? { ...draft, ...update } : draft)),
    }))
  }

  const track = (outcome: string, startedAt: number, extra: { [key: string]: string | number | boolean } = {}) => {
    trackConsoleTool('auth_add_user', {
      screen: 'auth_users',
      method: 'google',
      stage: 'create',
      outcome,
      duration: (Date.now() - startedAt) / 1000,
      ...addUserShapeOf(form),
      ...extra,
    })
  }

  const create = async (event: GestureEvent) => {
    // INFO: Writes with the user's IAM permissions, so a `click()` by a page script does nothing (the same rule as
    // claims and changing an ID, ui/userGesture.ts).
    if (googleAccount === null || phase.kind !== 'editing' || hasProblems || !isUserGesture(event)) {
      return
    }

    const account = googleAccount
    const startedAt = Date.now()
    const uid = form.uid === '' ? generateUid() : form.uid
    let result: AuthUserCreateResult

    setPhase({ kind: 'saving' })
    setAddUserRunning(true)

    try {
      result = (await requestGoogleApi('authUserCreate', { account, target, request: newUserRequestOf(form, uid) }))
        .result
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      if (failure.uncertain) {
        track('unconfirmed', startedAt, { failure_reason: failure.code })
        setPhase({ kind: 'unconfirmed', failure })
        // It may have been created: make the console load the list again so that the user can look in the table.
        document.querySelector<HTMLElement>(RELOAD_USERS_BUTTON)?.click()
        return
      }

      track('failed', startedAt, { failure_reason: failure.code })
      setPhase({ kind: 'editing', stop: { kind: 'failed', failure } })
      return
    } finally {
      setAddUserRunning(false)
    }

    if (!result.created) {
      if ('conflict' in result) {
        track('exists', startedAt, { conflict: result.conflict })
        setPhase({ kind: 'editing', stop: { kind: 'conflict', conflict: result.conflict } })
        return
      }

      track('rejected', startedAt, { rejected_kind: rejectedKindOf(result.rejected) })
      setPhase({ kind: 'editing', stop: { kind: 'rejected', message: result.rejected } })
      return
    }

    track('created', startedAt)
    finishAddUserDialog(texts.doneToast(form.email.trim() || form.phoneNumber.trim() || uid))
    // When the console loads the list again, the new user appears in the table (at the top, because it is sorted by
    // creation date, descending).
    document.querySelector<HTMLElement>(RELOAD_USERS_BUTTON)?.click()
  }

  const connect = (event: GestureEvent) => {
    if (google !== null && consoleAccount !== null && isUserGesture(event)) {
      google.connect(consoleAccount).catch((e) => console.log(e))
    }
  }

  // Consent is needed again: open the window for that account. When it is done, the user clicks 'Add user' again.
  const reconnect = (event: GestureEvent) => {
    if (google !== null && googleAccount !== null && isUserGesture(event)) {
      google.connect(googleAccount).catch((e) => console.log(e))
    }
  }

  const providerOptionsId = `${fieldIds}-providers`
  const emailEmpty = form.email.trim() === ''

  return (
    <>
      <div className="doc-edit-body">
        <fieldset className="doc-edit-fields auth-add-user-fields" disabled={isLocked}>
          <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-sign-in`}>
            <h3 id={`${fieldIds}-sign-in`} className="auth-add-user-heading">
              {texts.sections.signIn}
            </h3>
            <div className="auth-add-user-grid">
              <div className="doc-edit-cell">
                <label className="doc-edit-label" htmlFor={`${fieldIds}-uid`}>
                  {texts.fields.uid}
                </label>
                <input type="text" placeholder={texts.placeholders.uid} {...textProps('uid')} />
                {problemOf('uid')}
              </div>
              <div className="doc-edit-cell">
                <label className="doc-edit-label" htmlFor={`${fieldIds}-email`}>
                  {texts.fields.email}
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
                    placeholder={texts.placeholders.password}
                    {...textProps('password')}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="doc-edit-icon-button"
                    aria-label={showPassword ? texts.hidePassword : texts.showPassword}
                    title={showPassword ? texts.hidePassword : texts.showPassword}
                    aria-pressed={showPassword}
                    onClick={() => {
                      setShowPassword((current) => !current)
                    }}
                  >
                    <span className="icon">{showPassword ? <VisibilityOffIcon /> : <VisibilityIcon />}</span>
                  </button>
                </div>
                {problemOf('password')}
              </div>
              <div className="doc-edit-cell">
                <label className="doc-edit-label" htmlFor={`${fieldIds}-phoneNumber`}>
                  {texts.fields.phoneNumber}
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
                  const emailVerified = event.target.checked
                  edit((current) => ({ ...current, emailVerified }))
                }}
              />
              <span>{texts.fields.emailVerified}</span>
            </label>
            <p className="doc-edit-note">{texts.passwordNote}</p>
            {/* There is a single reason for the console to disable 'Add user': Email/Password sign-in is off (the
                console's template, see consoleButton.ts). A password set then cannot be used until it is turned on. */}
            {consoleAddUser.disabled && form.password !== '' ? (
              <p className="doc-edit-note auth-add-user-provider-off">{texts.passwordProviderOff}</p>
            ) : null}
          </section>

          <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-profile`}>
            <h3 id={`${fieldIds}-profile`} className="auth-add-user-heading">
              {texts.sections.profile}
            </h3>
            <div className="auth-add-user-grid">
              <div className="doc-edit-cell">
                <label className="doc-edit-label" htmlFor={`${fieldIds}-displayName`}>
                  {texts.fields.displayName}
                </label>
                <input type="text" {...textProps('displayName')} />
              </div>
              <div className="doc-edit-cell">
                <label className="doc-edit-label" htmlFor={`${fieldIds}-photoUrl`}>
                  {texts.fields.photoUrl}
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
                  edit((current) => ({ ...current, disabled }))
                }}
              />
              <span>{texts.fields.disabled}</span>
            </label>
          </section>

          <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-providers-title`}>
            <h3 id={`${fieldIds}-providers-title`} className="auth-add-user-heading">
              {texts.sections.providers}
            </h3>
            <datalist id={providerOptionsId}>
              {PROVIDER_SUGGESTIONS.map((providerId) => (
                <option key={providerId} value={providerId} />
              ))}
            </datalist>
            {form.providers.length > 0 ? (
              <ul className="doc-edit-rows auth-add-user-providers">
                {form.providers.map((draft) => {
                  const problem = problems.providers.get(draft.id)

                  return (
                    <li key={draft.id} className="doc-edit-row is-new">
                      <div className="doc-edit-line">
                        <label className="doc-edit-cell auth-add-user-provider-id">
                          <span className="doc-edit-label">{texts.fields.providerId}</span>
                          <input
                            type="text"
                            list={providerOptionsId}
                            value={draft.providerId}
                            spellCheck={false}
                            autoComplete="off"
                            className={problem?.providerId ? 'invalid' : undefined}
                            aria-invalid={problem?.providerId ? true : undefined}
                            onChange={(event) => {
                              changeProvider(draft.id, { providerId: event.target.value })
                            }}
                          />
                        </label>
                        <label className="doc-edit-cell auth-add-user-raw-id">
                          <span className="doc-edit-label">{texts.fields.rawId}</span>
                          <input
                            type="text"
                            value={draft.rawId}
                            spellCheck={false}
                            autoComplete="off"
                            className={problem?.rawId ? 'invalid' : undefined}
                            aria-invalid={problem?.rawId ? true : undefined}
                            onChange={(event) => {
                              changeProvider(draft.id, { rawId: event.target.value })
                            }}
                          />
                        </label>
                        <label className="doc-edit-cell auth-add-user-provider-email">
                          <span className="doc-edit-label">{texts.fields.providerEmail}</span>
                          <input
                            type="text"
                            inputMode="email"
                            value={draft.email}
                            spellCheck={false}
                            autoComplete="off"
                            className={problem?.email ? 'invalid' : undefined}
                            aria-invalid={problem?.email ? true : undefined}
                            onChange={(event) => {
                              changeProvider(draft.id, { email: event.target.value })
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          className="doc-edit-icon-button"
                          aria-label={texts.removeProvider}
                          title={texts.removeProvider}
                          onClick={() => {
                            edit((current) => ({
                              ...current,
                              providers: current.providers.filter((item) => item.id !== draft.id),
                            }))
                          }}
                        >
                          <span className="icon">
                            <RemoveCircleIcon />
                          </span>
                        </button>
                      </div>
                      {problem?.providerId ? (
                        <p className="doc-edit-problem">{texts.problems[problem.providerId]}</p>
                      ) : null}
                      {problem?.rawId ? <p className="doc-edit-problem">{texts.problems[problem.rawId]}</p> : null}
                      {problem?.email ? <p className="doc-edit-problem">{texts.problems[problem.email]}</p> : null}
                    </li>
                  )
                })}
              </ul>
            ) : null}
            <AddButton
              label={texts.addProvider}
              onClick={() => {
                edit((current) => ({ ...current, providers: [...current.providers, newProviderDraft()] }))
              }}
            />
          </section>

          <section className="auth-add-user-section" aria-labelledby={`${fieldIds}-claims`}>
            <h3 id={`${fieldIds}-claims`} className="auth-add-user-heading">
              {texts.sections.claims}
            </h3>
            <ClaimRows nodes={form.claims} parent="claims" problems={problems.claims} onChange={changeClaim} />
            <AddButton
              label={t.authClaims.addClaim}
              onClick={() => {
                edit((current) => ({ ...current, claims: [...current.claims, newClaimNode('string')] }))
              }}
            />
            {problems.claimsBytes > MAX_CLAIMS_BYTES ? (
              <p className="doc-edit-problem">{t.authClaims.tooLarge(problems.claimsBytes, MAX_CLAIMS_BYTES)}</p>
            ) : null}
          </section>
        </fieldset>

        {isAnonymousDraft(form) ? <p className="doc-edit-note auth-add-user-anonymous">{texts.anonymousNote}</p> : null}
      </div>

      {stop !== null ? <StopNotice stop={stop} texts={texts} onReconnect={reconnect} /> : null}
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
          {isSaving ? texts.creating : hasProblems ? texts.fixFirst : null}
        </span>
        <button type="button" className="secondary" disabled={isSaving} onClick={onClose}>
          {phase.kind === 'unconfirmed' ? t.common.close : t.common.cancel}
        </button>
        {phase.kind !== 'unconfirmed' ? (
          <button
            type="button"
            className="primary"
            disabled={googleAccount === null || phase.kind !== 'editing' || hasProblems}
            onClick={create}
          >
            {isSaving ? texts.creating : texts.create}
          </button>
        ) : null}
      </footer>
    </>
  )
}

/**
 * Why it stopped without creating: the conflicting field, Google's rejection text, or a failed request (the code and
 * text only on screen). When consent is needed, 'Allow access'.
 */
function StopNotice({
  stop,
  texts,
  onReconnect,
}: {
  stop: Stop
  texts: Messages['authAddUser']
  onReconnect: (event: GestureEvent) => void
}) {
  const t = useMessages()

  if (stop.kind === 'conflict') {
    return (
      <div className="doc-edit-stopped" role="alert">
        <p>{texts.conflicts[stop.conflict]}</p>
      </div>
    )
  }

  if (stop.kind === 'rejected') {
    const kind = rejectedKindOf(stop.message)

    return (
      <div className="doc-edit-stopped" role="alert">
        <p>{kind === 'other' ? texts.rejected : texts.conflicts[kind]}</p>
        <p>
          <code className="doc-edit-failure-code">{stop.message}</code>
        </p>
      </div>
    )
  }

  const kind = googleFailureKind(stop.failure)

  return (
    <div className="doc-edit-stopped" role="alert">
      <p>{texts.failures[kind]}</p>
      <p>
        <code className="doc-edit-failure-code">{failureLine(stop.failure)}</code>
      </p>
      {kind === 'consent' ? (
        <div className="doc-edit-stopped-actions">
          <button type="button" className="text-button" onClick={onReconnect}>
            {t.docEdit.google.allowAccess}
          </button>
        </div>
      ) : null}
    </div>
  )
}
