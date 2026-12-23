import { useCallback, useMemo, useRef, useState } from 'react'

import { requestGoogleApi } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import { AccountFix, AccountNotice, ConfirmList, accountProblemText } from '../../import/AccountNotice'
import { useImportDialog } from '../../import/dialogStore'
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
import { useGoogleAccount } from '../../import/useGoogleAccount'
import { findPanelShowing } from '../panelDoc'
import { consoleHref } from '../../consoleLocation'
import { consoleValueProblem, watchIdCheck } from './console'
import type { ConsoleValueReason } from './console'
import { CONSOLE_FAILURES, CONSOLE_RUN_ERRORS, runConsoleImport } from './consoleRun'
import { FieldsSection, problemKey, problemText } from './FieldsSection'
import type { FieldType, RestValue } from './fields'
import { planImport } from './plan'
import type { IdSource, ImportDestination, PlannedWrite, WriteMode } from './plan'
import { columnStats, defaultFieldType, defaultIdSource, reportLines } from './preview'
import type { ColumnStat } from './preview'
import { runImport } from './run'
import type { WriteFailure } from './run'

// The body of the Firestore import dialog (2026-10-12). The decisions of the old extension page stay as they were: four
// file formats, a guess per field corrected in the preview, three ways of writing with create only as the default, the
// speed and retries of batchWrite, and all of it free.
//
// **The icon to the right of the "Add document" row of a collection in Panel view** (PanelImport.tsx) opens this
// dialog, and that is the only entry point. It goes from top to bottom: the data (a file or pasted text), the fields
// (FieldsSection), the import (import/RunSection.tsx). **The data comes first and all three steps are visible from the
// start** (2026-10-20: before reading, the fields and the import are dimmed sections with the same numbers,
// import/PendingSection.tsx). Once sending starts, the data and the fields are locked (so that the screen and the plan
// that was sent cannot differ). To start over, there is "Import other data".
//
// **The destination and the account are not chosen** (2026-10-23: there is no field to edit, only a confirmation). The
// destination is **frozen from the console URL at the moment the icon was pressed and from the path of that panel**
// (PanelImport.tsx; nothing is read from the bridge cache or from text in the console DOM), and the account is the one
// signed in to the console (import/useGoogleAccount.ts). Both are only shown as confirmation lines in the run section
// (`ConfirmList` in import/AccountNotice.tsx). The earlier collection choice (the open collection; the top-level
// collections, which cost a billed `listCollectionIds` for every dialog; "New collection…"), the collapsed destination
// section and the account choice were removed.
//
// **There are two routes for writing, and the screen does not offer a choice** (the same day; connecting a Google
// account is not required):
// - If the console account is connected as a Google account and the advance check on opening (`googleCheck`) succeeded,
//   that account's `batchWrite` (run.ts). This is the same rule as the Google route of document editing.
// - Otherwise **the console's "Add document" is pressed instead** (consoleRun.ts, in the console's own session). One
//   document takes about 1 second, so it goes up to `CONSOLE_IMPORT_LIMIT` documents, and only what that dialog can do:
//   creating new documents only (no replace, no merge), and only values that the console's fields accept
//   (`consoleValueProblem` in console.ts). Beyond that, the run section shows the reason and a connect button.
//
// **If something is wrong with the account, it says so right on opening** (the same day: an exceptional situation is
// shown the moment it is known, and as early as possible). If there is a connection but no token can be obtained
// silently (`consent`), a card with "Allow access and import" appears above the data section, before a file is chosen.
// Having no connection is not a problem (the console is pressed), so there is no card, and the run section suggests
// connecting only when the data cannot go through the console.

/**
 * The maximum number of documents created by pressing the console, without a Google account. One document takes about 1
 * second (consoleRun.ts). The limit is a chosen value, not a measured one.
 */
export const CONSOLE_IMPORT_LIMIT = 100

/**
 * The data that was read. `name` is the file name, or null for pasted text (the screen says "Pasted text"). `serial`
 * goes up with every read and is the `key` of the run section (a new read starts it over).
 */
export type LoadedFile = { serial: number; name: string | null; parsed: ParsedFile; stats: ColumnStat[] }

/**
 * How to write. `google`: `batchWrite` with the console account. `console`: press the console's "Add document". `wait`:
 * the account is still being checked. `blocked`: the console cannot do it (`why`) and no Google account can be used
 * either.
 */
type Route =
  | { kind: 'google'; account: string }
  | { kind: 'console' }
  | { kind: 'wait' }
  | { kind: 'blocked'; why: 'count' | 'mode' | 'value'; problem: ConsoleWriteProblem | null }

/** The first document that cannot be written exactly through the console. */
type ConsoleWriteProblem = { row: number; field: string; reason: ConsoleValueReason }

export function FirestoreImport({ destination }: { destination: ImportDestination }) {
  const t = useMessages()
  const texts = t.firestoreImport
  const google = useGoogleAccount('firestore', { check: true, projectId: destination.projectId })
  const { isRunning } = useImportDialog()
  const [loaded, setLoaded] = useState<LoadedFile | null>(null)
  const [fileProblem, setFileProblem] = useState<FileProblem | null>(null)
  const [isReading, setIsReading] = useState(false)
  const [idSource, setIdSource] = useState<IdSource>({ kind: 'auto' })
  const [types, setTypes] = useState<ReadonlyMap<string, FieldType>>(new Map())
  const [mode, setMode] = useState<WriteMode>('create')
  const [isLocked, setIsLocked] = useState(false)
  // Keeps an old file read that finishes late from overwriting a newer file.
  const readSerialRef = useRef(0)
  const { projectId, databaseId, collectionPath } = destination
  const databasePrefix = `projects/${projectId}/databases/${databaseId}`

  const plan = useMemo(
    () => (loaded ? planImport(loaded.parsed, { idSource, types, mode }, destination) : null),
    [loaded, idSource, types, mode, destination],
  )

  const skipped = useMemo(
    () =>
      plan
        ? {
            count: new Set(plan.problems.map((problem) => problem.row)).size,
            lines: plan.problems.map((problem) => ({ key: problemKey(problem), text: problemText(t, problem) })),
          }
        : { count: 0, lines: [] },
    [plan, t],
  )

  const consoleProblem = useMemo(() => (plan ? firstConsoleProblem(plan.writes) : null), [plan])
  // INFO: With new random IDs all three are the same: it is always create only (plan.ts).
  const isCreateOnly = mode === 'create' || idSource.kind === 'auto'
  const route: Route | null =
    plan === null
      ? null
      : google.status === 'ready' && google.account !== null
        ? { kind: 'google', account: google.account }
        : google.status === 'loading'
          ? { kind: 'wait' }
          : plan.writes.length > CONSOLE_IMPORT_LIMIT
            ? { kind: 'blocked', why: 'count', problem: null }
            : !isCreateOnly
              ? { kind: 'blocked', why: 'mode', problem: null }
              : consoleProblem !== null
                ? { kind: 'blocked', why: 'value', problem: consoleProblem }
                : { kind: 'console' }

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
      const parsed = await parseImportSource(source)

      if (serial !== readSerialRef.current) {
        return
      }

      if (parsed.rows.length === 0) {
        setFileProblem({ code: 'no_rows' })
        return
      }

      const stats = columnStats(parsed)
      const nextIdSource = defaultIdSource(parsed)

      setIdSource(nextIdSource)
      setTypes(new Map(stats.map((stat) => [stat.name, defaultFieldType(stat, nextIdSource)])))
      setMode('create')
      setLoaded({ serial, name: importSourceName(source), parsed, stats })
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

  // Sends by the route at the moment of the call. "Resume" also takes the route of that moment (the Google account if
  // it was reconnected).
  const run: RunItems<PlannedWrite, WriteFailure> = (writes, { signal, onProgress }) => {
    if (route?.kind === 'google') {
      return runImport(writes, {
        // The background's `firestoreWrite` (batchWrite) does the sending. The token is there and does not come here.
        send: async (batch) =>
          (
            await requestGoogleApi('firestoreWrite', {
              account: route.account,
              target: { projectId, databaseId },
              request: { op: 'batchWrite', writes: batch },
            })
          ).result,
        signal,
        onProgress,
      })
    }

    return runConsoleImport(writes, {
      collectionPath,
      databasePrefix,
      findCollectionPanel: () => findPanelShowing(collectionPath),
      readHref: consoleHref,
      watchIdCheck,
      signal,
      onProgress,
    })
  }

  // The account line is only the account text. The second text, which described the route that presses the console
  // (`methodConsole`), was removed on 2026-11-06.
  const accountValue = (
    <span className="import-account-line">
      {google.status === 'loading' ? (
        <span className="note">{t.importDialog.account.checking}</span>
      ) : (
        <code className="import-path">
          {google.account ?? google.consoleAccount ?? t.importDialog.account.unknownLabel}
        </code>
      )}
    </span>
  )
  const confirm = (
    <ConfirmList
      rows={[
        {
          label: t.importDialog.targetTitle,
          value: (
            <code className="import-path">
              {projectId} › {databaseId} › {collectionPath}
            </code>
          ),
        },
        { label: t.importDialog.accountTitle, value: accountValue },
      ]}
    />
  )

  const blocked =
    route === null || route.kind === 'google' || route.kind === 'console' ? null : route.kind === 'wait' ? (
      <p className="note">{t.importDialog.account.checking}</p>
    ) : (
      <div className="import-blocked">
        <p className="note">{blockedText(texts, route, plan?.writes.length ?? 0)}</p>
        {accountProblemText(t, google) !== null ? <p className="note">{accountProblemText(t, google)}</p> : null}
        <AccountFix google={google} disabled={isRunning} />
      </div>
    )

  return (
    <div className="import-content">
      {/* Something is wrong with the account: there is a connection, but no token can be obtained silently (see the
          header comment). Having no connection is not a problem (the console is pressed). */}
      {google.status === 'consent' ? (
        <AccountNotice google={google} text={accountProblemText(t, google)} disabled={isRunning} />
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
                {t.importDialog.formats[loaded.parsed.format]} ·{' '}
                {texts.fileSummary(loaded.parsed.rows.length, loaded.parsed.columns.length)}
              </span>
            </p>
          ) : null
        }
        problem={fileProblem ? fileProblemText(t, fileProblem) : null}
        onSource={(source) => {
          readSource(source).catch((e) => console.log(e))
        }}
      />

      {loaded && plan ? (
        <FieldsSection
          step={2}
          loaded={loaded}
          plan={plan}
          idSource={idSource}
          types={types}
          mode={mode}
          disabled={isLocked}
          onIdSource={(next) => {
            setTypes((current) => {
              const map = new Map(current)

              // INFO: The previous ID column goes back to its suggestion, and the new ID column becomes "Don’t import".
              // The user changes it to keep it.
              if (idSource.kind === 'column') {
                const stat = loaded.stats.find((item) => item.name === idSource.column)

                if (stat) {
                  map.set(stat.name, defaultFieldType(stat, next))
                }
              }

              if (next.kind === 'column') {
                map.set(next.column, 'skip')
              }

              return map
            })
            setIdSource(next)
          }}
          onType={(column, type) => {
            setTypes((current) => {
              const map = new Map(current)
              map.set(column, type)
              return map
            })
          }}
          onMode={setMode}
        />
      ) : (
        <PendingSection id="import-fields-pending" step={2} title={texts.fieldsTitle} note={texts.fieldsPending} />
      )}

      {loaded && plan ? (
        <RunSection<PlannedWrite, WriteFailure>
          key={loaded.serial}
          step={3}
          items={plan.writes}
          blocked={blocked}
          summary={confirm}
          notes={<p className="note">{route?.kind === 'google' ? texts.billingNote : texts.billingNoteConsole}</p>}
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
          report={(failures) => reportCsv(reportLines(plan.problems, failures))}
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
 * The first document that cannot be written exactly through the console: row, field and reason (`consoleValueProblem`
 * in console.ts).
 */
function firstConsoleProblem(writes: PlannedWrite[]): ConsoleWriteProblem | null {
  for (const write of writes) {
    const update = write.write.update as { fields: { [name: string]: RestValue } }
    const problem = consoleValueProblem(update.fields)

    if (problem !== null) {
      return { row: write.row, ...problem }
    }
  }

  return null
}

/** One line on why the console cannot do it. */
function blockedText(
  texts: ReturnType<typeof useMessages>['firestoreImport'],
  route: Extract<Route, { kind: 'blocked' }>,
  count: number,
): string {
  switch (route.why) {
    case 'count':
      return texts.consoleLimits.count(CONSOLE_IMPORT_LIMIT, count)
    case 'mode':
      return texts.consoleLimits.mode
    case 'value':
      return route.problem === null
        ? texts.consoleLimits.mode
        : texts.consoleLimits.value(
            route.problem.row,
            route.problem.field,
            texts.consoleLimits.reasons[route.problem.reason],
          )
  }
}

/**
 * The line for one rejected write. The two common cases are put into words, and the rest are Google's code and text as
 * they are (they contain the document path, so they are only shown on the screen).
 */
function failureLine(t: ReturnType<typeof useMessages>, failure: WriteFailure): RunLine {
  const texts = t.firestoreImport
  const reason =
    failure.code === 'ALREADY_EXISTS'
      ? texts.failures.alreadyExists
      : failure.code === 'NOT_FOUND'
        ? texts.failures.notFound
        : failure.code === CONSOLE_FAILURES.rejected
          ? texts.failures.consoleRejected
          : failure.message
            ? `${failure.code}: ${failure.message}`
            : failure.code

  return { key: `${failure.row}:${failure.id}`, text: t.importDialog.rowLine(failure.row, failure.id, reason) }
}

/**
 * The reasons for stopping that are specific to Firestore: permission and not found on the Google account route, and
 * the six of the route that presses the console (consoleRun.ts). Anything else uses the shared wording of RunSection.
 */
function runErrorText(texts: ReturnType<typeof useMessages>['firestoreImport'], error: RunError): string | null {
  switch (error.code) {
    case 'PERMISSION_DENIED':
      return texts.runErrors.permission
    case 'NOT_FOUND':
      return texts.runErrors.notFound
    case CONSOLE_RUN_ERRORS.noPanel:
      return texts.runErrors.consoleNoPanel
    case CONSOLE_RUN_ERRORS.busy:
      return texts.runErrors.consoleBusy
    case CONSOLE_RUN_ERRORS.driver:
      return texts.runErrors.consoleDriver(error.detail)
    case CONSOLE_RUN_ERRORS.idCheck:
      return texts.runErrors.consoleIdCheck
    case CONSOLE_RUN_ERRORS.writeFailed:
      return texts.runErrors.consoleWriteFailed(error.detail)
    case CONSOLE_RUN_ERRORS.timeout:
      return texts.runErrors.consoleTimeout
    default:
      return null
  }
}
