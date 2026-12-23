import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { GOOGLE_API_ERRORS, GoogleApiError, deniedReasonOf, requestGoogleApi } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import { sampleText } from '../../firestore/import/preview'
import { AccountNotice, ConfirmList, accountProblemText, needsAllow } from '../../import/AccountNotice'
import { useImportDialog } from '../../import/dialogStore'
import { ErrorRow } from '../../import/ErrorRow'
import { FileSection, fileProblemText } from '../../import/FileSection'
import type { FileProblem } from '../../import/FileSection'
import { ImportParseError } from '../../import/parse'
import type { ParsedFile } from '../../import/parse'
import { PendingSection } from '../../import/PendingSection'
import { reportCsv } from '../../import/report'
import { RunPendingSection, RunSection } from '../../import/RunSection'
import type { RunError, RunItems, RunLine } from '../../import/RunSection'
import { importSourceName, isImportSourceTooLarge, parseImportSource } from '../../import/source'
import type { ImportSource } from '../../import/source'
import { isImportUnavailable, isProjectGated, useGoogleAccount } from '../../import/useGoogleAccount'
import { RELOAD_USERS_BUTTON } from '../usersPage'
import { AUTH_IMPORT_FIELDS, authColumnsOf, chooseAuthField, defaultAuthChoices } from './columns'
import type { AuthColumnChoice, AuthFileColumn } from './columns'
import { planAuthImport } from './plan'
import type { AuthPlan, AuthPlannedUser, AuthRowProblem } from './plan'
import { authFailureKind, authReportLines, runAuthImport } from './run'
import type { AuthUserFailure } from './run'

// The body of the Authentication import dialog (2026-10-12). Opened by 'Several at once' of the 'Add user' split button
// in Authentication > Users (auth/addUser/AddUserButton.tsx; from 2026-10-12 to 10-26 it was the icon to the right of
// Export). The destination is a single project, **frozen from the console URL at the moment that was clicked** (tenants
// are not accepted). Nothing is read from the bridge cache (auth/capture.ts) or from text in the console's DOM.
//
// The flow goes from top to bottom: data (a file or pasted text, `{ "users": [ … ] }` too), columns (column → user
// field, notices, preview of the first user), import (import/RunSection.tsx; this file sends `authUsersWrite`, for
// which background sends `accounts:batchCreate` as **create only**). **The data comes first and all three steps are
// visible from the start** (since 2026-10-20, the same as the Firestore dialog, see the header comment of
// FirestoreImport.tsx). Once sending starts, data and columns are locked.
//
// **The destination and account are not chosen** (2026-10-23, the same as the Firestore dialog). The project is the
// frozen value, and the account is the one signed in to the console (scope `identityToolkit`; until 2026-10-26 it was
// `firebase`. It is the same scope as for claims and advanced add user, so one connection covers all three). They are
// shown only as confirmation rows in the run section. **This dialog must have a Google account**: the console's 'Add
// user' is an inline form that takes only email and password (measured the same day), so it could not carry over UID,
// providers and claims, and a password would have to be made up. So there is no way of pressing the console as with
// Firestore, and every state in which the console's account cannot write (no connection, no scope, no token obtained
// silently, console account not known) is a card above the data section right after opening (import/AccountNotice.tsx),
// to be fixed before choosing a file. The rules are in the header comments of columns.ts, convert.ts, plan.ts and
// run.ts.
//
// **On closing**, if at least one user was written, it presses the console's Refresh button (`reload-user-button`),
// because the console's user table does not change by itself. That click is `isTrusted: false`, but the console took it
// (measured 2026-10-13: within 0.1 seconds after closing, two `accounts:query` went out and the new users appeared in
// the table). The end screen still says to press Refresh (for the day the console starts filtering synthetic clicks).

/**
 * The data that was read. `name` is the file name, or null for pasted text. `serial` goes up with each read; it is the
 * `key` of the run section.
 */
export type LoadedAuthFile = { serial: number; name: string | null; parsed: ParsedFile; columns: AuthFileColumn[] }

/** How many of the rows that will not be sent are listed on screen. The rest are in the report file. */
const PROBLEM_LIST_LIMIT = 20

export function AuthImport({ projectId }: { projectId: string }) {
  const t = useMessages()
  const texts = t.authImport
  const google = useGoogleAccount('identityToolkit', { check: true, projectId })
  const { isRunning } = useImportDialog()
  const [loaded, setLoaded] = useState<LoadedAuthFile | null>(null)
  const [fileProblem, setFileProblem] = useState<FileProblem | null>(null)
  const [isReading, setIsReading] = useState(false)
  const [choices, setChoices] = useState<ReadonlyMap<string, AuthColumnChoice>>(new Map())
  const [isLocked, setIsLocked] = useState(false)
  // Keeps an old file read that finishes late from overwriting a newer file.
  const readSerialRef = useRef(0)
  // The number of users created in this dialog (it adds up when repeated with another file). On closing, it decides
  // whether to load the console's list again.
  const writtenRef = useRef(0)

  useEffect(() => {
    return () => {
      if (writtenRef.current > 0) {
        document.querySelector<HTMLElement>(RELOAD_USERS_BUTTON)?.click()
      }
    }
  }, [])

  const plan = useMemo(
    () => (loaded ? planAuthImport(loaded.parsed, loaded.columns, choices) : null),
    [loaded, choices],
  )

  const skipped = useMemo(
    () =>
      plan
        ? {
            count: plan.skippedRows,
            lines: plan.problems.map((problem) => ({ key: problemKey(problem), text: problemText(t, problem) })),
          }
        : { count: 0, lines: [] },
    [plan, t],
  )

  const readSource = useCallback(async (source: ImportSource) => {
    const serial = readSerialRef.current + 1
    readSerialRef.current = serial

    setFileProblem(null)
    setLoaded(null)

    if (isImportSourceTooLarge(source)) {
      setFileProblem({ code: 'too_large' })
      return
    }

    setIsReading(true)

    try {
      // INFO: The JSON of firebase-tools `auth:export` and files made by hand are `{ "users": [ … ] }`: that array is
      // read as the rows. Pasted text is the same.
      const parsed = await parseImportSource(source, { arrayKey: 'users' })

      if (serial !== readSerialRef.current) {
        return
      }

      if (parsed.rows.length === 0) {
        setFileProblem({ code: 'no_rows' })
        return
      }

      const columns = authColumnsOf(parsed)

      setChoices(defaultAuthChoices(columns))
      setLoaded({ serial, name: importSourceName(source), parsed, columns })
    } catch (e) {
      console.log(e)

      if (serial === readSerialRef.current) {
        setFileProblem(e instanceof ImportParseError ? e.problem : { code: 'read' })
      }
    } finally {
      if (serial === readSerialRef.current) {
        setIsReading(false)
      }
    }
  }, [])

  const reset = useCallback(() => {
    readSerialRef.current += 1
    setLoaded(null)
    setFileProblem(null)
    setIsReading(false)
    setIsLocked(false)
  }, [])

  const run: RunItems<AuthPlannedUser, AuthUserFailure> = async (users, { signal, onProgress }) => {
    const account = google.account

    if (account === null) {
      return {
        state: 'stopped',
        written: 0,
        failures: [],
        remaining: users,
        error: { code: 'EXTENSION_ERROR', detail: 'no account' },
      }
    }

    const outcome = await runAuthImport(users, {
      // Sending is done by `authUsersWrite` in background: the token is there and never comes here. The account is the
      // console's account at the moment of the call.
      send: async (batch) =>
        (
          await requestGoogleApi('authUsersWrite', {
            account,
            target: { projectId },
            request: { op: 'batchCreate', users: batch },
          })
        ).result,
      signal,
      onProgress,
    })

    writtenRef.current += outcome.written

    return outcome
  }

  if (isImportUnavailable(google)) {
    return <p className="import-unavailable">{t.importDialog.unavailable}</p>
  }

  const accountProblem = accountProblemText(t, google)
  const confirm = (
    <ConfirmList
      rows={[
        { label: t.importDialog.targetTitle, value: <code className="import-path">{projectId}</code> },
        {
          label: t.importDialog.accountTitle,
          value:
            google.status === 'loading' ? (
              <span className="note">{t.importDialog.account.checking}</span>
            ) : (
              <code className="import-path">
                {google.account ?? google.consoleAccount ?? t.importDialog.account.unknownLabel}
              </code>
            ),
        },
      ]}
    />
  )

  return (
    <div className="import-content">
      {/* The console's account cannot write: this dialog must have a Google account (see the header comment).
          Appears right after opening. */}
      {accountProblem !== null || needsAllow(google) || isProjectGated(google) ? (
        <AccountNotice google={google} text={accountProblem} disabled={isRunning} />
      ) : null}

      <FileSection
        step={1}
        disabled={isLocked}
        isReading={isReading}
        summary={
          loaded ? (
            <p className="import-file-summary">
              <span className="import-file-name">{loaded.name ?? t.importDialog.pastedText}</span>
              <span>
                {loaded.parsed.format === 'json-map' ? texts.formatMap : t.importDialog.formats[loaded.parsed.format]} ·{' '}
                {texts.fileSummary(loaded.parsed.rows.length, loaded.columns.length)}
              </span>
            </p>
          ) : null
        }
        problem={fileProblem ? authFileProblemText(t, fileProblem) : null}
        onSource={(source) => {
          readSource(source).catch((e) => console.log(e))
        }}
      />

      {loaded && plan ? (
        <ColumnsSection
          loaded={loaded}
          plan={plan}
          choices={choices}
          disabled={isLocked}
          onChoose={(column, choice) => {
            setChoices((current) => chooseAuthField(current, column, choice))
          }}
        />
      ) : (
        <PendingSection id="import-columns-pending" step={2} title={texts.columnsTitle} note={texts.columnsPending} />
      )}

      {loaded && plan ? (
        <RunSection<AuthPlannedUser, AuthUserFailure>
          key={loaded.serial}
          step={3}
          items={plan.users}
          blocked={
            google.status === 'ready' ? null : (
              <p className="note">
                {google.status === 'loading' ? t.importDialog.account.checking : t.importDialog.account.fixAbove}
              </p>
            )
          }
          summary={confirm}
          notes={<p className="note">{texts.createOnlyNote}</p>}
          doneNote={<p className="note">{texts.refreshNote}</p>}
          texts={{
            start: texts.start,
            cancelled: texts.cancelled,
            stopped: texts.stopped,
            failedTitle: texts.failedTitle,
            doneToast: texts.doneToast,
          }}
          run={run}
          errorText={(error) => runErrorText(texts, error)}
          failureLine={(failure) => failureLine(t, failure)}
          skipped={skipped}
          report={(failures) => reportCsv(authReportLines(plan.problems, failures), 'uid')}
          onStart={() => {
            setIsLocked(true)
          }}
          onReconnect={() =>
            google.consoleAccount === null ? Promise.resolve(false) : google.connect(google.consoleAccount)
          }
          onReset={reset}
        />
      ) : (
        <RunPendingSection step={3}>{confirm}</RunPendingSection>
      )}
    </div>
  )
}

/**
 * The second section: the user field each column of the file goes into, the notices, the first user (exactly the shape
 * that is sent), and the rows that will not be sent.
 */
function ColumnsSection({
  loaded,
  plan,
  choices,
  disabled,
  onChoose,
}: {
  loaded: LoadedAuthFile
  plan: AuthPlan
  choices: ReadonlyMap<string, AuthColumnChoice>
  disabled: boolean
  onChoose: (column: string, choice: AuthColumnChoice) => void
}) {
  const t = useMessages()
  const texts = t.authImport
  const invalidCounts = useMemo(() => {
    const counts = new Map<string, number>()

    for (const problem of plan.problems) {
      if (problem.column !== null) {
        counts.set(problem.column, (counts.get(problem.column) ?? 0) + 1)
      }
    }

    return counts
  }, [plan.problems])
  const first = plan.users[0]
  const hasPasswordHash = loaded.columns.some((column) => column.skipReason === 'password_hash')
  const hasFlattenedClaims = loaded.columns.some(
    (column) => column.parts.length > 0 && choices.get(column.name) === 'customClaims',
  )

  return (
    <section className="import-section" aria-labelledby="import-columns">
      <h3 id="import-columns" className="import-section-title">
        <span className="import-step">2</span>
        {texts.columnsTitle}
      </h3>

      <div className="import-table-wrap">
        <table className="import-table">
          <thead>
            <tr>
              <th scope="col">{texts.column}</th>
              <th scope="col">{texts.example}</th>
              <th scope="col">{texts.field}</th>
              <th scope="col">
                <span className="import-visually-hidden">{texts.issues}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loaded.columns.map((column) => {
              const choice = choices.get(column.name) ?? 'skip'
              const invalid = invalidCounts.get(column.name) ?? 0
              const isFolded = column.parts.length > 0

              return (
                <tr key={column.name} className={choice === 'skip' ? 'skipped' : undefined}>
                  <th
                    scope="row"
                    className="import-field-name"
                    title={isFolded ? column.parts.join('\n') : column.name}
                  >
                    {isFolded ? `${column.name}.*` : column.name}
                  </th>
                  <td className="import-sample" title={sampleText(column.sample, 2000)}>
                    {sampleText(column.sample)}
                  </td>
                  <td>
                    <select
                      className="import-select compact"
                      aria-label={texts.fieldOf(column.name)}
                      value={choice}
                      disabled={disabled}
                      onChange={(event) => {
                        onChoose(column.name, event.target.value as AuthColumnChoice)
                      }}
                    >
                      {AUTH_IMPORT_FIELDS.map((field) => (
                        <option key={field} value={field}>
                          {`${field} — ${texts.fields[field]}`}
                        </option>
                      ))}
                      <option value="skip">{texts.skip}</option>
                    </select>
                  </td>
                  <td className="import-issue">
                    {invalid > 0 ? (
                      <span className="bad">{texts.invalidValues(invalid)}</span>
                    ) : choice === 'skip' && column.skipReason !== null ? (
                      <span className="muted">{texts.skipReasons[column.skipReason]}</span>
                    ) : isFolded ? (
                      <span className="muted">{texts.foldedColumns(column.parts.length)}</span>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {plan.missingUid ? <ErrorRow text={texts.notices.missingUid} /> : null}

      <div className="import-notices">
        <p className="note">{texts.notices.passwords}</p>
        {hasPasswordHash ? <p className="note">{texts.notices.passwordHash}</p> : null}
        {plan.notices.droppedFactors > 0 ? (
          <p className="note">{texts.notices.droppedFactors(plan.notices.droppedFactors)}</p>
        ) : null}
        {plan.notices.anonymous > 0 ? <p className="note">{texts.notices.anonymous(plan.notices.anonymous)}</p> : null}
        {plan.notices.localTime > 0 ? <p className="note">{texts.notices.localTime}</p> : null}
        {plan.notices.phone > 0 ? <p className="note">{texts.notices.phone(plan.notices.phone)}</p> : null}
        {hasFlattenedClaims ? <p className="note">{texts.notices.flattenedClaims}</p> : null}
      </div>

      {first ? (
        <div className="import-preview">
          <h4 className="import-subtitle">{texts.previewTitle(first.row)}</h4>
          <pre className="import-json">{JSON.stringify(first.user, null, 2)}</pre>
        </div>
      ) : null}

      {plan.skippedRows > 0 ? (
        <div className="import-problems">
          <h4 className="import-subtitle bad">{t.importDialog.skippedRows(plan.skippedRows)}</h4>
          <ul>
            {plan.problems.slice(0, PROBLEM_LIST_LIMIT).map((problem) => (
              <li key={problemKey(problem)}>{problemText(t, problem)}</li>
            ))}
          </ul>
          {plan.problems.length > PROBLEM_LIST_LIMIT ? (
            <p className="note">{t.importDialog.moreInReport(plan.problems.length - PROBLEM_LIST_LIMIT)}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/** The key of the list: a row has one reason per field, so row, reason and field do not collide. */
function problemKey(problem: AuthRowProblem): string {
  return `${problem.row}:${problem.code}:${problem.field ?? ''}`
}

function problemText(t: ReturnType<typeof useMessages>, problem: AuthRowProblem): string {
  const texts = t.authImport.problems
  const reason = (() => {
    switch (problem.code) {
      case 'uid_missing':
        return texts.uidMissing
      case 'uid_invalid':
        return texts.uidInvalid
      case 'value_invalid':
        return texts.valueInvalid(problem.field ?? '')
      case 'duplicate_uid':
        return texts.duplicateUid
      case 'duplicate_email':
        return texts.duplicateEmail
      case 'duplicate_phone':
        return texts.duplicatePhone
      case 'duplicate_provider':
        return texts.duplicateProvider
      case 'mfa_needs_verified_email':
        return texts.mfaNeedsVerifiedEmail
      case 'claims_reserved':
        return texts.claimsReserved(problem.claim ?? '')
      case 'claims_too_large':
        return texts.claimsTooLarge
    }
  })()

  return t.importDialog.rowLine(problem.row, problem.uid, reason)
}

/**
 * The line for one rejected user. The three common ones are in plain words, the rest is Google's text as is (it
 * contains the email, so it is used only on screen).
 */
function failureLine(t: ReturnType<typeof useMessages>, failure: AuthUserFailure): RunLine {
  const texts = t.authImport.failures
  const kind = authFailureKind(failure)
  const reason =
    kind === 'maybe_imported'
      ? texts.maybeImported
      : kind === 'uid_exists'
        ? texts.uidExists
        : kind === 'email_exists'
          ? texts.emailExists
          : kind === 'provider_exists'
            ? texts.providerExists
            : failure.message || kind

  return { key: `${failure.row}:${failure.uid}`, text: t.importDialog.rowLine(failure.row, failure.uid, reason) }
}

/** Why the file could not be read: only the two that mention 'users' are text of this surface, the rest are shared. */
function authFileProblemText(t: ReturnType<typeof useMessages>, problem: FileProblem): string {
  switch (problem.code) {
    case 'no_rows':
      return t.authImport.fileErrors.noUsers
    case 'json_shape':
      return t.authImport.fileErrors.jsonShape
    default:
      return fileProblemText(t, problem)
  }
}

/**
 * The reasons for stopping that only Authentication has. A 403 is told apart by the reason Google gave
 * (`deniedReasonOf` in utils/googleApi.ts): a token without enough scope (run.ts turns it into 'consent needed', which
 * shows 'Allow access'), a consumer project where the API is turned off, permission to use the quota project
 * (`serviceusage.services.use`), and the IAM of the project. Anything else (consent, this build, other codes) is the
 * shared wording of RunSection.
 */
function runErrorText(texts: ReturnType<typeof useMessages>['authImport'], error: RunError): string | null {
  const reason = deniedReasonOf(new GoogleApiError(error.code, error.detail))

  if (error.code === GOOGLE_API_ERRORS.consentRequired && reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
    return texts.runErrors.scope
  }

  if (error.code === 'PERMISSION_DENIED') {
    switch (reason) {
      case 'SERVICE_DISABLED':
        return texts.runErrors.serviceDisabled
      case 'USER_PROJECT_DENIED':
        return texts.runErrors.userProject
      default:
        return texts.runErrors.permission
    }
  }

  return error.code === 'NOT_FOUND' ? texts.runErrors.notFound : null
}
