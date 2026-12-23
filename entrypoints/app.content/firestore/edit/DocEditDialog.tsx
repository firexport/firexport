import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { hasGoogleApiPermission, requestGoogleApi } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages'
import { isProjectGated, useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { ProjectGate } from '../../ui/ProjectGate'
import { handleDialogEscape, leaveFocusedControl, showDialog, useConsoleDark, useScrimClose } from '../../ui/dialog'
import { AddCircleIcon, CloseIcon, RemoveCircleIcon, UndoIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../../views'
import { fieldsPanelAfter, findPanelShowing } from '../panelDoc'
import { documentById } from '../store'
import type { CachedDocument } from '../store'
import { buildDocEditWrite, targetOfDatabasePrefix } from './commit'
import { closeDocEditDialog, setDocEditRunning, takeDocEditReturnFocus, useDocEditDialog } from './dialogStore'
import type { DocEditRequest } from './dialogStore'
import { googleFailureKind, googleFailureOf, writeAccountOf } from './googleWrite'
import type { GoogleFailure } from './googleWrite'
import {
  CONSOLE_KINDS,
  countDirtyFields,
  editTreeOf,
  isChangedHere,
  isContainer,
  isKindLocked,
  newNode,
  planOps,
  updateTree,
  validateTree,
  withKind,
  withNewChild,
} from './model'
import type { ConsoleKind, EditNode, EditOp, EditValue, ParentKind, Problem, Problems } from './model'
import { canContinue, runEditOps } from './run'
import type { RunResult } from './run'

// The dialog that edits a whole document at once (2026-10-14). It follows the original field editing UI but shows
// everything at once, and automates saving what was changed there. So the body has the same shape as the console's 'Add
// document' dialog: `field = type ⊖` on each row with the value below it, and for maps and arrays indented child rows
// and ⊕ Add field. The only difference is that it is **filled in with the current values**.
//
// - The values are the cached document at the moment the icon was clicked (store.ts; the Listen the console already
//   received). **Opening costs no read** (the first attempt made one `getDocument` per opening, so every opening was
//   billed). There is no Google sign-in either.
// - What the console cannot do cannot be done here either: the names of existing fields, the type of maps, arrays and
//   bytes, and the value of bytes (header comment of model.ts).
// - Saving turns the changes into console operations (`planOps` in model.ts) and clicks through the console's field
//   edit form one after another (run.ts, console.ts). **It is one write per change, and it is not atomic**; the screen
//   says so beforehand (the number of writes). If it stops, it says how many were written and where it stopped.
// - The dialog does not close while saving (dialogStore.ts). When everything is done it closes; Panel view updates by
//   itself through the console's Listen.
//
// **If the console's account is connected as a Google account, it writes through Firestore REST instead of clicking
// through the console** (2026-10-20). If it is not connected, it is console automation. Which one it is is known before
// Save is clicked. In builds whose manifest has `identity`, if **the account signed in to the console** (the meta tag,
// `readAccountUserId`) is in the list of connections with the `firestore` scope, all changes are one `commit`
// (commit.ts: atomic, with the version the dialog opened with as the precondition). There is neither a control to pick
// nor a warning that the account differs: if only another account is connected, it does not write with that account and
// clicks through the console as before (so the permissions the console writes with and the ones we write with are
// always the same). That write uses the user's IAM permissions and Security Rules do not apply, so saving, connecting
// and reconnecting work only on real user input (`isUserGesture`), and the host is a closed shadow root
// (dialogHost.tsx).
//
// **If the path that clicks through the console needs several writes, it suggests connecting** (same day): once
// connected, editing several fields is 1 write. When two or more things changed, a hint that connecting the console's
// account makes it 1 write instead of N appears above the footer with a connect button. The button opens the consent
// window with that account as `login_hint` (`googleConnect` in the background), and once connected the same dialog
// switches to one `commit` on the spot.
//
// `ui_view` (`panel_doc_edit`) is sent once per opening, and the result of a save is one `console_tool` (`doc_edit`),
// where `method` tells `console` and `google` apart. The path, field names and values are not sent.

export function DocEditDialog() {
  const t = useMessages()
  const { request, isRunning, serial } = useDocEditDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  const isOpen = request !== null
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()
  // With edits present, a click on the backdrop or Esc does not close the dialog, because the edits would be lost. ×
  // and Cancel do close it.
  const [isDirty, setIsDirty] = useState(false)

  const close = () => {
    closeDocEditDialog()
  }

  const softClose = () => {
    if (!isDirty) {
      close()
    }
  }

  const scrim = useScrimClose(softClose)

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
    setIsDirty(false)

    if (dialog.open) {
      dialog.close()
    }

    takeDocEditReturnFocus()?.focus()
  }, [isOpen])

  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView('panel_doc_edit')
    }
  }, [request, serial])

  return (
    <dialog
      ref={dialogRef}
      className={`doc-edit${isDark ? ' dark' : ''}`}
      aria-labelledby={titleId}
      style={{ colorScheme: isDark ? 'dark' : 'light' }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (isRunning || isDirty)) {
          event.preventDefault()
          return
        }

        handleDialogEscape(event, dialogRef.current, close)
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) {
          return
        }

        if (isRunning || isDirty) {
          event.preventDefault()
          return
        }

        leaveFocusedControl(dialogRef.current)
        close()
      }}
      onClose={() => {
        // A close that could not be prevented (the browser ignored the cancel): if we are clicking through the console,
        // show the dialog again. Otherwise bring the state in line.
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
              {t.docEdit.title}
            </h2>
            {/* Says who opened this dialog: it appears inside the console with the same look as the console (the
                same reason as the import dialog). */}
            <FirexportBrand size={14} className="doc-edit-brand" />
            <button
              type="button"
              className="doc-edit-close"
              aria-label={t.common.close}
              title={isRunning ? t.docEdit.closeWhileRunning : t.common.close}
              disabled={isRunning}
              onClick={close}
            >
              <span className="icon">
                <CloseIcon />
              </span>
            </button>
          </header>
          <DocEditBody key={serial} request={request} onClose={close} onDirtyChange={setIsDirty} />
        </div>
      ) : null}
    </dialog>
  )
}

/**
 * How to save: click through the console's field editing (run.ts), or one `commit` with the Google account (commit.ts).
 */
type SaveMethod = 'console' | 'google'

type Phase =
  /**
   * `failure` means the Google save just before was rejected. Nothing was written, so the user can edit and save again
   * as is.
   */
  | { kind: 'editing'; failure: GoogleFailure | null }
  | { kind: 'running'; method: SaveMethod; done: number; total: number }
  /**
   * It is unknown whether the Google save arrived, so the user has to start over with the latest values (clicking
   * through the console with the same edits could append to an array twice).
   */
  | { kind: 'unconfirmed'; failure: GoogleFailure }
  /**
   * `done` is everything written out of the first plan, `remaining` is the operations not written yet (from the one
   * that stopped).
   */
  | {
      kind: 'stopped'
      result: Exclude<RunResult, { outcome: 'saved' }>
      total: number
      done: number
      remaining: EditOp[]
    }

type BodyProps = {
  request: DocEditRequest
  onClose: () => void
  onDirtyChange: (isDirty: boolean) => void
}

function DocEditBody(props: BodyProps) {
  // INFO: The Google account is read only in builds whose manifest has `identity` (utils/googleApi.ts); without it the
  // background is not even asked.
  return hasGoogleApiPermission() ? <DocEditBodyWithGoogle {...props} /> : <DocEditForm {...props} google={null} />
}

function DocEditBodyWithGoogle(props: BodyProps) {
  // INFO: On Basic, when another project is the free project (2026-11-18), it clicks through the console even with a
  // connection. The console path does not depend on the project (ui/ProjectGate.tsx).
  const projectId = useMemo(
    () => targetOfDatabasePrefix(props.request.databasePrefix)?.projectId ?? null,
    [props.request.databasePrefix],
  )
  const google = useGoogleAccount('firestore', { projectId })

  return <DocEditForm {...props} google={google} />
}

function DocEditForm({
  request,
  onClose,
  onDirtyChange,
  google,
}: BodyProps & {
  /** The Google account state of this build. null if the build does not have it: always click through the console. */
  google: GoogleAccountState | null
}) {
  const t = useMessages()
  const [base, setBase] = useState<CachedDocument | null>(request.document)
  const [tree, setTree] = useState<EditNode[]>(() =>
    request.document === null ? [] : editTreeOf(request.document.fields, request.databasePrefix),
  )
  const [phase, setPhase] = useState<Phase>({ kind: 'editing', failure: null })
  const ops = useMemo(() => planOps(tree), [tree])
  const problems = useMemo(() => validateTree(tree), [tree])
  const isRunning = phase.kind === 'running'
  const target = useMemo(() => targetOfDatabasePrefix(request.databasePrefix), [request.databasePrefix])
  // While the list of connections is still being read, the path is not known yet, so Save is blocked for a moment.
  const isLoadingAccounts = google !== null && google.connections === null
  // Whether it can be written: a `commit` needs a well-formed write target and a precondition (the version the dialog
  // opened with).
  const canCommit = google?.available === true && target !== null && base !== null && base.updateTime !== null
  // The connection of the account signed in to the console. The account text comes from the page's meta tag, but the
  // account used for writing is always one in the background's list of connections (googleWrite.ts).
  const { consoleAccount, googleAccount } = writeAccountOf(google, canCommit)
  const method: SaveMethod = googleAccount === null ? 'console' : 'google'

  useEffect(() => {
    onDirtyChange(ops.length > 0)
  }, [ops.length, onDirtyChange])

  if (base === null) {
    return (
      <>
        <div className="doc-edit-body">
          <p className="doc-edit-path">
            <span className="doc-edit-label">{t.common.document}</span>
            <code>/{request.path}</code>
          </p>
          <p className="doc-edit-notice">{t.docEdit.notCached}</p>
        </div>
        <footer className="doc-edit-foot">
          <span className="doc-edit-summary" />
          <button type="button" className="secondary" onClick={onClose}>
            {t.common.close}
          </button>
        </footer>
      </>
    )
  }

  const change = (id: string, update: (node: EditNode) => EditNode | null) => {
    setTree((current) => updateTree(current, id, update))
  }

  /**
   * Writes with the Google account: all changes are one `commit` (commit.ts). The version the dialog opened with
   * (`base.updateTime`) is the precondition, so if the document changed in the meantime Firestore rejects it with
   * `FAILED_PRECONDITION` and writes nothing. The notice is the same as for stale on the console path.
   */
  const saveWithGoogle = async (account: string) => {
    const write =
      target === null
        ? null
        : buildDocEditWrite({
            root: tree,
            databasePrefix: request.databasePrefix,
            path: request.path,
            updateTime: base.updateTime,
          })

    if (target === null || write === null || isRunning) {
      return
    }

    const startedAt = Date.now()

    setPhase({ kind: 'running', method: 'google', done: 0, total: 1 })
    setDocEditRunning(true)

    let failure: GoogleFailure | null = null

    try {
      await requestGoogleApi('firestoreWrite', { account, target, request: { op: 'commit', writes: [write] } })
    } catch (e) {
      console.log(e)
      failure = googleFailureOf(e)
    } finally {
      setDocEditRunning(false)
    }

    const isStale = failure?.code === 'FAILED_PRECONDITION'

    trackConsoleTool('doc_edit', {
      screen: 'firestore_panel',
      method: 'google',
      outcome: failure === null ? 'saved' : isStale ? 'stale' : 'failed',
      count_writes: 1,
      count_done: failure === null ? 1 : 0,
      count_fields: countDirtyFields(tree),
      duration: (Date.now() - startedAt) / 1000,
      ...(failure !== null && !isStale ? { failure_reason: failure.code } : {}),
    })

    if (failure === null) {
      closeDocEditDialog()
      return
    }

    if (isStale) {
      setPhase({ kind: 'stopped', result: { outcome: 'stale', done: 0 }, total: 1, done: 0, remaining: [] })
      return
    }

    setPhase(failure.uncertain ? { kind: 'unconfirmed', failure } : { kind: 'editing', failure })
  }

  /**
   * Clicks through the console. At first it is the whole plan, from the version the dialog opened with; when continuing
   * after a stop, it is the remaining operations, from the version at the moment of the stop (there must be no other
   * write in between; run.ts checks that by `updateTime`). `offset` is the number already written before: 'how many of
   * how many' in the progress and at a stop counts the whole first plan.
   */
  const run = async (toRun: EditOp[], baseUpdateTime: string | null, offset: number, total: number) => {
    const firstOp = toRun[0]

    if (firstOp === undefined || isRunning) {
      return
    }

    const startedAt = Date.now()

    setPhase({ kind: 'running', method: 'console', done: offset, total })
    setDocEditRunning(true)

    let result: RunResult

    try {
      result = await runEditOps({
        ops: toRun,
        baseUpdateTime,
        databasePrefix: request.databasePrefix,
        readDocument: () => (Object.hasOwn(documentById, request.key) ? documentById[request.key] : undefined),
        findFieldsPanel: () => {
          const panel = findPanelShowing(request.path)
          return panel === null ? null : fieldsPanelAfter(panel)
        },
        onProgress: (done) => {
          setPhase({ kind: 'running', method: 'console', done: offset + done, total })
        },
      })
    } catch (e) {
      // INFO: We get here when the console's DOM has a shape we do not know. How many were written is unknown, so it
      // says 0 and has the user start over (continuing is not possible).
      console.log(e)
      result = { outcome: 'failed', done: 0, failure: 'no_input', detail: null, op: firstOp, updateTime: null }
    } finally {
      setDocEditRunning(false)
    }

    trackConsoleTool('doc_edit', {
      screen: 'firestore_panel',
      method: 'console',
      outcome: result.outcome,
      count_writes: toRun.length,
      count_done: result.done,
      count_fields: countDirtyFields(tree),
      duration: (Date.now() - startedAt) / 1000,
      continued: offset > 0,
      ...(result.outcome === 'failed' ? { failure_reason: result.failure } : {}),
    })

    if (result.outcome === 'saved') {
      closeDocEditDialog()
      return
    }

    setPhase({
      kind: 'stopped',
      result,
      total,
      done: offset + result.done,
      remaining: toRun.slice(result.done),
    })
  }

  const save = (event: GestureEvent) => {
    if (problems.size > 0 || isLoadingAccounts) {
      return
    }

    if (googleAccount !== null) {
      // INFO: It writes with the user's IAM permissions, so it does nothing on a page script's `click()` (the same rule
      // as the import, ui/userGesture.ts).
      if (isUserGesture(event)) {
        saveWithGoogle(googleAccount).catch((e) => console.log(e))
      }

      return
    }

    run(ops, base.updateTime, 0, ops.length)
  }

  // Consent is needed again: opens the window for that account (only where the user clicked). When it is done, the user
  // clicks Save again.
  const reconnect = (event: GestureEvent) => {
    if (google !== null && googleAccount !== null && isUserGesture(event)) {
      google.connect(googleAccount).catch((e) => console.log(e))
    }
  }

  // Connects the console's account (the button of the hint line): opens the consent window with that account as
  // `login_hint`. On success the list of connections is read again and this dialog switches to one `commit`.
  const connectConsoleAccount = (event: GestureEvent) => {
    if (google !== null && consoleAccount !== null && isUserGesture(event)) {
      google.connect(consoleAccount).catch((e) => console.log(e))
    }
  }

  // Continues with the remaining operations from where it stopped, so that the edits do not have to be typed again
  // (2026-10-15). Offered only for a stop where it is certain that nothing was written (`canContinue` in run.ts).
  const resume = () => {
    if (phase.kind === 'stopped' && phase.result.outcome === 'failed' && canContinue(phase.result)) {
      run(phase.remaining, phase.result.updateTime, phase.done, phase.total)
    }
  }

  // Starts over with the latest version, when the document changed in the meantime or only part was written. It is
  // rebuilt from the current document in the cache (no read).
  const restart = () => {
    const latest = Object.hasOwn(documentById, request.key) ? documentById[request.key] : undefined

    setBase(latest ?? null)
    setTree(latest === undefined ? [] : editTreeOf(latest.fields, request.databasePrefix))
    setPhase({ kind: 'editing', failure: null })
  }

  const isLocked = phase.kind !== 'editing'
  // Clicking through the console takes several writes, connecting the console's account makes it one. Suggested only
  // when there is that difference.
  const showConnectHint =
    method === 'console' && canCommit && consoleAccount !== null && ops.length >= 2 && phase.kind === 'editing'
  const googleFailure = phase.kind === 'editing' || phase.kind === 'unconfirmed' ? phase.failure : null

  return (
    <>
      <div className="doc-edit-body">
        <p className="doc-edit-path">
          <span className="doc-edit-label">{t.common.document}</span>
          <code>/{request.path}</code>
        </p>
        <fieldset className="doc-edit-fields" disabled={isLocked}>
          <FieldRows nodes={tree} parentKind="document" problems={problems} onChange={change} />
          <AddFieldButton
            onClick={() => {
              setTree((current) => [...current, newNode('string')])
            }}
          />
        </fieldset>
      </div>
      {phase.kind === 'stopped' ? <StoppedNotice phase={phase} onRestart={restart} onResume={resume} /> : null}
      {googleFailure !== null ? (
        <GoogleFailureNotice failure={googleFailure} onReconnect={reconnect} onRestart={restart} />
      ) : null}
      {/* INFO: In a locked project (`project`: not the active project) nothing is suggested. It saves through the
          console path, and the pricing dialog would open only after closing this one (ui/ProjectGate.tsx). If there
          is no active project yet (2026-11-20, `claim`), only [Activate this project ({ID})] takes the place of the
          allow-access line; after a click it is 1 write on the spot. */}
      {showConnectHint && google?.status === 'claim' ? <ProjectGate google={google} /> : null}
      {showConnectHint && google !== null && !isProjectGated(google) && consoleAccount !== null ? (
        <div className="doc-edit-hint">
          {/* INFO: Night of 2026-11-06: [Allow access and save in 1 write] with 'Allow with {account}' to its right
              (GoogleHints.tsx). */}
          <button type="button" className="text-button" disabled={google.isConnecting} onClick={connectConsoleAccount}>
            {google.isConnecting ? t.docEdit.google.connecting : t.docEdit.google.allow}
          </button>
          <p className="doc-edit-hint-note">{t.common.allowWith(consoleAccount)}</p>
          {google.failure !== null && google.failure !== 'load' ? (
            <p className="doc-edit-hint-error">{t.importDialog.accountErrors[google.failure]}</p>
          ) : null}
        </div>
      ) : null}
      <footer className="doc-edit-foot">
        <span className="doc-edit-summary" aria-live="polite">
          {phase.kind === 'running'
            ? phase.method === 'google'
              ? t.common.saving
              : t.docEdit.saving(phase.done, phase.total)
            : ops.length === 0
              ? t.docEdit.noChanges
              : method === 'google'
                ? t.docEdit.changesAtOnce(ops.length)
                : t.docEdit.changes(ops.length)}
        </span>
        <button type="button" className="secondary" disabled={isRunning} onClick={onClose}>
          {phase.kind === 'stopped' || phase.kind === 'unconfirmed' ? t.common.close : t.common.cancel}
        </button>
        {phase.kind === 'stopped' || phase.kind === 'unconfirmed' ? null : (
          <button
            type="button"
            className="primary"
            disabled={ops.length === 0 || problems.size > 0 || isRunning || isLoadingAccounts}
            onClick={save}
          >
            {isRunning ? t.common.saving : t.docEdit.save}
          </button>
        )}
      </footer>
    </>
  )
}

function StoppedNotice({
  phase,
  onRestart,
  onResume,
}: {
  phase: Extract<Phase, { kind: 'stopped' }>
  onRestart: () => void
  onResume: () => void
}) {
  const t = useMessages()
  const { result } = phase

  return (
    <div className="doc-edit-stopped" role="alert">
      {result.outcome === 'stale' ? (
        <p>{t.docEdit.stale}</p>
      ) : (
        <>
          <p>{t.docEdit.failed(phase.done, phase.total)}</p>
          <p className="doc-edit-stopped-at">
            {t.docEdit.failedAt(
              result.op.type === 'add'
                ? [...result.op.parent, result.op.name ?? '…'].join('.')
                : result.op.path.join('.'),
            )}
          </p>
          <p>
            {failureText(t, result.failure)}
            {result.detail !== null ? (
              <>
                {' '}
                <code>{result.detail}</code>
              </>
            ) : null}
            {/* A failure where the console could not be clicked also shows where it stopped as a code, so that a
                user's report tells us that the console's DOM changed (no value is included). */}
            {result.failure !== 'rejected' ? <code className="doc-edit-failure-code"> ({result.failure})</code> : null}
          </p>
        </>
      )}
      <div className="doc-edit-stopped-actions">
        {result.outcome === 'failed' && canContinue(result) ? (
          <button type="button" className="text-button" onClick={onResume}>
            {t.docEdit.resume(phase.remaining.length)}
          </button>
        ) : null}
        <button type="button" className="text-button" onClick={onRestart}>
          {t.docEdit.restart}
        </button>
      </div>
    </div>
  )
}

/**
 * Why the Google save stopped. For a rejection where nothing was written, the fields stay editable, and the user can
 * edit and save again ('Allow access' appears if consent is needed). If it is unknown whether it arrived, there is only
 * starting over with the latest values.
 */
function GoogleFailureNotice({
  failure,
  onReconnect,
  onRestart,
}: {
  failure: GoogleFailure
  onReconnect: (event: GestureEvent) => void
  onRestart: () => void
}) {
  const t = useMessages()
  const texts = t.docEdit.google
  const kind = googleFailureKind(failure)

  return (
    <div className="doc-edit-stopped" role="alert">
      <p>{texts.failures[kind]}</p>
      {/* The code and Google's text, which can contain the document path. Shown on the screen only; the event
          carries just the code. */}
      <p>
        <code className="doc-edit-failure-code">
          {failure.detail ? `${failure.code}: ${failure.detail}` : failure.code}
        </code>
      </p>
      <div className="doc-edit-stopped-actions">
        {kind === 'consent' ? (
          <button type="button" className="text-button" onClick={onReconnect}>
            {texts.allowAccess}
          </button>
        ) : null}
        {failure.uncertain ? (
          <button type="button" className="text-button" onClick={onRestart}>
            {t.docEdit.restart}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function failureText(t: Messages, failure: Extract<RunResult, { outcome: 'failed' }>['failure']): string {
  switch (failure) {
    case 'rejected':
      return t.docEdit.failure.rejected
    case 'timeout':
      return t.docEdit.failure.timeout
    case 'no_panel':
      return t.docEdit.failure.noPanel
    case 'form_open':
      return t.docEdit.failure.formOpen
    default:
      return t.docEdit.failure.other
  }
}

type ChangeNode = (id: string, update: (node: EditNode) => EditNode | null) => void

function FieldRows({
  nodes,
  parentKind,
  problems,
  onChange,
}: {
  nodes: EditNode[]
  parentKind: ParentKind
  problems: Problems
  onChange: ChangeNode
}) {
  return (
    <ul className="doc-edit-rows">
      {nodes.map((node, index) => (
        <FieldRow
          key={node.id}
          node={node}
          index={index}
          parentKind={parentKind}
          problems={problems}
          onChange={onChange}
        />
      ))}
    </ul>
  )
}

function FieldRow({
  node,
  index,
  parentKind,
  problems,
  onChange,
}: {
  node: EditNode
  index: number
  parentKind: ParentKind
  problems: Problems
  onChange: ChangeNode
}) {
  const t = useMessages()
  const problem = problems.get(node.id)
  const isNew = node.initial === null
  const isLocked = isKindLocked(node)
  const state = node.deleted ? ' is-deleted' : isNew ? ' is-new' : isChangedHere(node) ? ' is-changed' : ''

  const setValue = (value: EditValue) => {
    onChange(node.id, (current) => ({ ...current, value }))
  }

  return (
    <li className={`doc-edit-row${state}`}>
      <div className="doc-edit-line">
        {parentKind === 'array' ? (
          <span className="doc-edit-index">{index}</span>
        ) : (
          <label className="doc-edit-cell doc-edit-name">
            <span className="doc-edit-label">{t.docEdit.field}</span>
            <input
              type="text"
              value={node.name}
              // INFO: The console cannot change the name of an existing field either (the field input of the edit form
              // is disabled, measured).
              disabled={!isNew}
              className={problem?.name ? 'invalid' : undefined}
              aria-invalid={problem?.name ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                const name = event.target.value
                onChange(node.id, (current) => ({ ...current, name }))
              }}
            />
          </label>
        )}
        {parentKind === 'array' ? null : <span className="doc-edit-eq">=</span>}
        <label className="doc-edit-cell doc-edit-type">
          <span className="doc-edit-label">{t.docEdit.type}</span>
          <select
            value={node.value.kind}
            disabled={isLocked || node.deleted}
            title={isLocked ? t.docEdit.kindLocked : undefined}
            onChange={(event) => {
              const kind = event.target.value as ConsoleKind
              onChange(node.id, (current) => withKind(current, kind))
            }}
          >
            {node.value.kind === 'bytes' ? <option value="bytes">bytes</option> : null}
            {CONSOLE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        {node.deleted ? (
          <button
            type="button"
            className="doc-edit-icon-button"
            aria-label={t.docEdit.restore}
            title={t.docEdit.restore}
            onClick={() => {
              onChange(node.id, (current) => ({ ...current, deleted: false }))
            }}
          >
            <span className="icon">
              <UndoIcon />
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="doc-edit-icon-button"
            aria-label={t.docEdit.remove}
            title={t.docEdit.remove}
            onClick={() => {
              // A new row disappears; a row that was already there is marked as deleted (which can be undone).
              onChange(node.id, (current) => (current.initial === null ? null : { ...current, deleted: true }))
            }}
          >
            <span className="icon">
              <RemoveCircleIcon />
            </span>
          </button>
        )}
      </div>
      {problem?.name ? <ProblemText problem={problem.name} /> : null}
      {node.deleted ? null : (
        <>
          <ValueEditor value={node.value} problem={problem?.value} onChange={setValue} />
          {isContainer(node.value) ? (
            <div className="doc-edit-children">
              <FieldRows
                nodes={node.value.children}
                parentKind={node.value.kind}
                problems={problems}
                onChange={onChange}
              />
              <AddFieldButton
                onClick={() => {
                  onChange(node.id, withNewChild)
                }}
              />
            </div>
          ) : null}
        </>
      )}
    </li>
  )
}

function AddFieldButton({ onClick }: { onClick: () => void }) {
  const t = useMessages()

  return (
    <button type="button" className="doc-edit-add" onClick={onClick}>
      <span className="icon">
        <AddCircleIcon />
      </span>
      {t.docEdit.addField}
    </button>
  )
}

function ProblemText({ problem }: { problem: Problem }) {
  const t = useMessages()

  return <p className="doc-edit-problem">{t.docEdit.problems[problem]}</p>
}

/**
 * The value field per type: the same fields and labels as in the console's form (`LeafValue` in model.ts). Maps, arrays
 * and null have no field.
 */
function ValueEditor({
  value,
  problem,
  onChange,
}: {
  value: EditValue
  problem: Problem | undefined
  onChange: (value: EditValue) => void
}) {
  const t = useMessages()
  const invalid = problem === undefined ? undefined : 'invalid'

  switch (value.kind) {
    case 'map':
    case 'array':
    case 'null':
      return null

    case 'string':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell doc-edit-wide">
            <span className="doc-edit-label">{t.docEdit.string}</span>
            <textarea
              value={value.text}
              rows={Math.min(6, value.text.split('\n').length)}
              spellCheck={false}
              onChange={(event) => onChange({ kind: 'string', text: event.target.value })}
            />
          </label>
        </div>
      )

    case 'int64':
    case 'double':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell">
            <span className="doc-edit-label">{t.docEdit.value}</span>
            <input
              type="text"
              inputMode={value.kind === 'int64' ? 'numeric' : 'decimal'}
              value={value.text}
              className={invalid}
              aria-invalid={invalid ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => onChange({ kind: value.kind, text: event.target.value })}
            />
          </label>
          {problem ? <ProblemText problem={problem} /> : null}
        </div>
      )

    case 'boolean':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell">
            <span className="doc-edit-label">{t.docEdit.value}</span>
            <select
              value={value.value ? 'true' : 'false'}
              onChange={(event) => onChange({ kind: 'boolean', value: event.target.value === 'true' })}
            >
              <option value="true">{t.docEdit.true}</option>
              <option value="false">{t.docEdit.false}</option>
            </select>
          </label>
        </div>
      )

    case 'timestamp':
      return (
        <div className="doc-edit-value">
          <div className="doc-edit-pair">
            <label className="doc-edit-cell">
              <span className="doc-edit-label">{t.docEdit.date}</span>
              <input
                type="date"
                value={value.date}
                className={invalid}
                aria-invalid={invalid ? true : undefined}
                onChange={(event) => onChange({ ...value, date: event.target.value })}
              />
            </label>
            <label className="doc-edit-cell">
              <span className="doc-edit-label">{t.docEdit.time}</span>
              <input
                type="time"
                step={1}
                value={value.time}
                className={invalid}
                aria-invalid={invalid ? true : undefined}
                onChange={(event) => onChange({ ...value, time: event.target.value })}
              />
            </label>
          </div>
          {problem ? <ProblemText problem={problem} /> : null}
        </div>
      )

    case 'geopoint':
      return (
        <div className="doc-edit-value">
          <div className="doc-edit-pair">
            <label className="doc-edit-cell">
              <span className="doc-edit-label">{t.docEdit.latitude}</span>
              <input
                type="text"
                inputMode="decimal"
                value={value.latitude}
                className={problem === 'latitude' ? 'invalid' : undefined}
                aria-invalid={problem === 'latitude' ? true : undefined}
                autoComplete="off"
                onChange={(event) => onChange({ ...value, latitude: event.target.value })}
              />
            </label>
            <label className="doc-edit-cell">
              <span className="doc-edit-label">{t.docEdit.longitude}</span>
              <input
                type="text"
                inputMode="decimal"
                value={value.longitude}
                className={problem === 'longitude' ? 'invalid' : undefined}
                aria-invalid={problem === 'longitude' ? true : undefined}
                autoComplete="off"
                onChange={(event) => onChange({ ...value, longitude: event.target.value })}
              />
            </label>
          </div>
          {problem ? <ProblemText problem={problem} /> : null}
        </div>
      )

    case 'reference':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell doc-edit-wide">
            <span className="doc-edit-label">{t.docEdit.value}</span>
            <input
              type="text"
              value={value.path}
              placeholder={t.docEdit.referencePlaceholder}
              className={invalid}
              aria-invalid={invalid ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => onChange({ kind: 'reference', path: event.target.value })}
            />
          </label>
          {problem ? <ProblemText problem={problem} /> : null}
        </div>
      )

    case 'bytes':
      return (
        <div className="doc-edit-value">
          <code className="doc-edit-bytes">
            {value.base64.length > 120 ? `${value.base64.slice(0, 120)}…` : value.base64}
          </code>
          <p className="doc-edit-note">{t.docEdit.bytes}</p>
        </div>
      )
  }
}
