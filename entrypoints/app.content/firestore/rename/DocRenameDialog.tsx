import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { hasGoogleApiPermission, requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreTarget } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import {
  handleDialogEscape,
  isComposing,
  leaveFocusedControl,
  showDialog,
  useConsoleDark,
  useScrimClose,
} from '../../ui/dialog'
import { CloseIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../../views'
import { ConnectHint, failureLine } from '../edit/GoogleHints'
import { targetOfDatabasePrefix } from '../edit/commit'
import { googleFailureKind, googleFailureOf, writeAccountOf } from '../edit/googleWrite'
import type { GoogleFailure } from '../edit/googleWrite'
import { CollectionRenameBody } from './CollectionRenameDialog'
import { closeDocRenameDialog, setDocRenameRunning, takeDocRenameReturnFocus, useDocRenameDialog } from './dialogStore'
import type { DocRenameRequest } from './dialogStore'
import { showRenamedDocument } from './navigate'
import {
  RENAME_MAX_DOCUMENTS,
  RENAME_MAX_REQUEST_BYTES,
  buildRenameWrites,
  idProblemOf,
  renamedRoot,
  requestBytesOf,
} from './plan'
import type { RenameWrite } from './plan'
import { scanForRename } from './scan'

// The dialog that changes a document ID (2026-10-23). It is opened from the row menu of the document list in Panel view
// (the console's ⋮, menu.ts). A connected Google account is required; the item is always there even without a
// connection, and in that case the dialog says to connect. The subcollections move along.
//
// - **It writes only with a Google account**: the console has no UI for changing an ID, so there is nothing to click
//   through. The account to use follows the same rule as in the edit dialog (`writeAccountOf` in edit/googleWrite.ts:
//   only when the account signed in to the console is connected with the `firestore` scope). Otherwise 'Change ID' is
//   disabled and a line that says to connect appears; its button opens the consent window with the console's account as
//   `login_hint`, and once connected the same dialog can write on the spot.
// - A click on 'Change ID' **reads the document and all documents under it** (scan.ts: these reads are billed; just
//   opening the dialog reads nothing) and sends all the writes, which create at the new path and delete at the old
//   path, as **one `commit`** (plan.ts: atomic). If that one document is all there is to move, it writes right away; if
//   there are subdocuments, it shows how many it moves (the number of writes and reads) and asks for one more click on
//   'Move'.
// - If it does not fit in one commit (more than `RENAME_MAX_DOCUMENTS` documents, more than 10 MiB), it writes nothing
//   and says so: split writes would not be atomic.
// - It uses the user's IAM permissions, so Security Rules do not apply. 'Change ID', 'Move', connecting and
//   reconnecting work only on real user input (`isUserGesture`), and the host is a closed shadow root (dialogHost.tsx).
//   What is written is the one document frozen from the URL and the row at the moment the menu item was clicked
//   (dialogStore.ts).
// - On success it closes and opens the document at the new ID (navigate.ts). It does not close while reading and
//   writing.
// - Analytics: `ui_view` (`panel_doc_rename`, on every opening) and `console_tool` (`doc_rename`: the result, counts
//   and time, and on failure the code of the Google error). No path, ID or value is sent.
//
// **Since 2026-11-09 changing a collection ID uses this shell too** (`kind: 'collection'` in the request; the body is
// CollectionRenameDialog.tsx, the analytics `panel_collection_rename`).

export function DocRenameDialog() {
  const t = useMessages()
  const { request, isRunning, serial } = useDocRenameDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  const isOpen = request !== null
  const isCollection = request?.kind === 'collection'
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()

  const close = () => {
    closeDocRenameDialog()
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

    takeDocRenameReturnFocus()?.focus()
  }, [isOpen])

  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView(request.kind === 'collection' ? 'panel_collection_rename' : 'panel_doc_rename')
    }
  }, [request, serial])

  return (
    <dialog
      ref={dialogRef}
      className={`doc-edit doc-rename${isDark ? ' dark' : ''}`}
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
              {isCollection ? t.collectionRename.title : t.docRename.title}
            </h2>
            {/* Says who opened this dialog: it opens from the console's menu (the same reason as the edit dialog). */}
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
          {request.kind === 'collection' ? (
            <CollectionRenameBody key={serial} request={request} onClose={close} />
          ) : (
            <DocRenameBody key={serial} request={request} onClose={close} />
          )}
        </div>
      ) : null}
    </dialog>
  )
}

/** The plan before writing: one `commit` built from what was read. */
type Plan = {
  newId: string
  writes: RenameWrite[]
  documents: number
  collections: number
  reads: number
  startedAt: number
}

/** Why it stopped without writing anything. The field is editable: the user edits it or clicks again as is. */
type Stop =
  | { kind: 'missing' | 'too_many' | 'too_large' | 'exists' | 'stale' }
  | { kind: 'scan_failed' | 'commit_failed'; failure: GoogleFailure }

type Phase =
  | { kind: 'editing'; stop: Stop | null }
  | { kind: 'scanning'; documents: number }
  /** Moves subdocuments too: shows how many there are and asks for one more click. */
  | { kind: 'confirm'; plan: Plan }
  | { kind: 'committing'; plan: Plan }
  /**
   * It is unknown whether the write reached Google. It does not offer another click (the user has to look in the
   * console).
   */
  | { kind: 'unconfirmed'; failure: GoogleFailure }

type BodyProps = { request: DocRenameRequest; onClose: () => void }

function DocRenameBody(props: BodyProps) {
  // INFO: Google accounts are read only in builds whose manifest has `identity` (utils/googleApi.ts); without it, the
  // background is not even asked. The menu item too is shown only in such builds (menu.ts), so only tests reach this
  // branch.
  return hasGoogleApiPermission() ? <DocRenameBodyWithGoogle {...props} /> : <DocRenameForm {...props} google={null} />
}

function DocRenameBodyWithGoogle(props: BodyProps) {
  const projectId = useMemo(
    () => targetOfDatabasePrefix(props.request.databasePrefix)?.projectId ?? null,
    [props.request.databasePrefix],
  )
  const google = useGoogleAccount('firestore', { projectId })

  return <DocRenameForm {...props} google={google} />
}

function DocRenameForm({ request, onClose, google }: BodyProps & { google: GoogleAccountState | null }) {
  const t = useMessages()
  const texts = t.docRename
  const [newId, setNewId] = useState(request.documentId)
  const [phase, setPhase] = useState<Phase>({ kind: 'editing', stop: null })
  const inputRef = useRef<HTMLInputElement>(null)
  const target = useMemo(() => targetOfDatabasePrefix(request.databasePrefix), [request.databasePrefix])
  const isLoadingAccounts = google !== null && google.connections === null
  const { consoleAccount, googleAccount } = writeAccountOf(google, target !== null)
  const problem = idProblemOf(newId, request.documentId)
  const isBusy = phase.kind === 'scanning' || phase.kind === 'committing'
  const isLocked = phase.kind !== 'editing'

  // INFO: The first focus is the new ID field, with the current ID selected. This runs after the shell has given the
  // focus to the × in the header through `showModal()` (after the parent's layout effect).
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const track = (
    outcome: string,
    plan: Partial<Plan> & { startedAt: number },
    extra: { [key: string]: string } = {},
  ) => {
    trackConsoleTool('doc_rename', {
      screen: 'firestore_panel',
      method: 'google',
      outcome,
      ...(plan.documents === undefined ? {} : { count_documents: plan.documents }),
      ...(plan.collections === undefined ? {} : { count_collections: plan.collections }),
      ...(plan.reads === undefined ? {} : { count_reads: plan.reads }),
      ...(plan.writes === undefined ? {} : { count_writes: plan.writes.length }),
      duration: (Date.now() - plan.startedAt) / 1000,
      ...extra,
    })
  }

  /**
   * Reads what has to be moved and builds the plan. If it is that one document it writes right away; if there are
   * subdocuments it goes to the confirmation.
   */
  const scan = async (account: string, writeTarget: FirestoreTarget, id: string) => {
    const startedAt = Date.now()

    setPhase({ kind: 'scanning', documents: 0 })
    setDocRenameRunning(true)

    let result: Awaited<ReturnType<typeof scanForRename>>

    try {
      result = await scanForRename({
        databasePrefix: request.databasePrefix,
        rootPath: request.path,
        read: async (readRequest) =>
          (await requestGoogleApi('firestoreRead', { account, target: writeTarget, request: readRequest })).result,
        maxDocuments: RENAME_MAX_DOCUMENTS,
        maxBytes: RENAME_MAX_REQUEST_BYTES,
        onProgress: (documents) => {
          setPhase({ kind: 'scanning', documents })
        },
      })
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      setDocRenameRunning(false)
      track('failed', { startedAt }, { stage: 'scan', failure_reason: failure.code })
      setPhase({ kind: 'editing', stop: { kind: 'scan_failed', failure } })
      return
    }

    if (result.outcome !== 'ok') {
      setDocRenameRunning(false)
      track(result.outcome, { startedAt, reads: result.reads })
      setPhase({ kind: 'editing', stop: { kind: result.outcome } })
      return
    }

    const writes = buildRenameWrites({
      databasePrefix: request.databasePrefix,
      fromRoot: request.path,
      toRoot: renamedRoot(request.path, id),
      documents: result.documents,
    })
    const plan: Plan = {
      newId: id,
      writes,
      documents: result.documents.length,
      collections: result.collections,
      reads: result.reads,
      startedAt,
    }

    if (requestBytesOf(writes) > RENAME_MAX_REQUEST_BYTES) {
      setDocRenameRunning(false)
      track('too_large', plan)
      setPhase({ kind: 'editing', stop: { kind: 'too_large' } })
      return
    }

    if (plan.documents === 1) {
      await commit(account, writeTarget, plan)
      return
    }

    setDocRenameRunning(false)
    setPhase({ kind: 'confirm', plan })
  }

  /** One `commit`: all or nothing (plan.ts). */
  const commit = async (account: string, writeTarget: FirestoreTarget, plan: Plan) => {
    setPhase({ kind: 'committing', plan })
    setDocRenameRunning(true)

    let failure: GoogleFailure | null = null

    try {
      await requestGoogleApi('firestoreWrite', {
        account,
        target: writeTarget,
        request: { op: 'commit', writes: plan.writes },
      })
    } catch (e) {
      console.log(e)
      failure = googleFailureOf(e)
    } finally {
      setDocRenameRunning(false)
    }

    if (failure === null) {
      track('renamed', plan)
      closeDocRenameDialog()
      showRenamedDocument(request, plan.newId).catch((e) => console.log(e))
      return
    }

    // INFO: If the precondition of a create (`exists: false`) fails it is `ALREADY_EXISTS`; if the precondition of a
    // delete (the version read) fails it is `FAILED_PRECONDITION` (it can be `NOT_FOUND` if the document was deleted in
    // the meantime). In all three nothing was written.
    if (failure.code === 'ALREADY_EXISTS') {
      track('exists', plan)
      setPhase({ kind: 'editing', stop: { kind: 'exists' } })
      return
    }

    if (failure.code === 'FAILED_PRECONDITION' || failure.code === 'NOT_FOUND') {
      track('stale', plan)
      setPhase({ kind: 'editing', stop: { kind: 'stale' } })
      return
    }

    track(failure.uncertain ? 'unconfirmed' : 'failed', plan, { stage: 'commit', failure_reason: failure.code })
    setPhase(
      failure.uncertain
        ? { kind: 'unconfirmed', failure }
        : { kind: 'editing', stop: { kind: 'commit_failed', failure } },
    )
  }

  const start = (event: GestureEvent) => {
    // INFO: It reads and writes with the user's IAM permissions, so it does nothing on a page script's `click()` or key
    // input (the same rule as editing and importing, ui/userGesture.ts).
    if (
      googleAccount === null ||
      target === null ||
      isLoadingAccounts ||
      problem !== null ||
      phase.kind !== 'editing' ||
      !isUserGesture(event)
    ) {
      return
    }

    scan(googleAccount, target, newId).catch((e) => console.log(e))
  }

  const confirm = (event: GestureEvent) => {
    if (phase.kind !== 'confirm' || googleAccount === null || target === null || !isUserGesture(event)) {
      return
    }

    commit(googleAccount, target, phase.plan).catch((e) => console.log(e))
  }

  const connect = (event: GestureEvent) => {
    if (google !== null && consoleAccount !== null && isUserGesture(event)) {
      google.connect(consoleAccount).catch((e) => console.log(e))
    }
  }

  // Consent is needed again: opens the window for that account. When it is done, the user clicks 'Change ID' again.
  const reconnect = (event: GestureEvent) => {
    if (google !== null && googleAccount !== null && isUserGesture(event)) {
      google.connect(googleAccount).catch((e) => console.log(e))
    }
  }

  const stop = phase.kind === 'editing' ? phase.stop : null
  const shownProblem = problem === null || problem === 'same' ? null : problem

  return (
    <>
      <div className="doc-edit-body">
        <p className="doc-edit-path">
          <span className="doc-edit-label">{t.common.document}</span>
          <code>/{request.path}</code>
        </p>
        <label className="doc-rename-field">
          <span className="doc-edit-label">{texts.newId}</span>
          <input
            ref={inputRef}
            type="text"
            value={newId}
            disabled={isLocked}
            className={shownProblem === null ? undefined : 'invalid'}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={shownProblem !== null}
            onChange={(event) => {
              setNewId(event.target.value)

              // Once the field is edited, the earlier stop (already exists, changed, …) no longer applies.
              if (phase.kind === 'editing' && phase.stop !== null) {
                setPhase({ kind: 'editing', stop: null })
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !isComposing(event)) {
                event.preventDefault()
                start(event)
              }
            }}
          />
        </label>
        {shownProblem !== null ? <p className="doc-edit-problem">{texts.problems[shownProblem]}</p> : null}
        {phase.kind === 'confirm' ? (
          <div className="doc-rename-summary" role="status">
            <p>{texts.moveSummary(phase.plan.documents, phase.plan.collections)}</p>
            <p className="doc-edit-note">{texts.cost(phase.plan.writes.length, phase.plan.reads)}</p>
          </div>
        ) : null}
      </div>
      {stop !== null ? <StopNotice stop={stop} onReconnect={reconnect} /> : null}
      {phase.kind === 'unconfirmed' ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{texts.failures.uncertain}</p>
          <p>
            <code className="doc-edit-failure-code">{failureLine(phase.failure)}</code>
          </p>
        </div>
      ) : null}
      {googleAccount === null && phase.kind === 'editing' ? (
        <ConnectHint
          texts={texts}
          google={google}
          hasTarget={target !== null}
          consoleAccount={consoleAccount}
          onConnect={connect}
        />
      ) : null}
      <footer className="doc-edit-foot">
        <span className="doc-edit-summary" aria-live="polite">
          {phase.kind === 'scanning' ? texts.scanning(phase.documents) : null}
          {phase.kind === 'committing' ? texts.renaming : null}
        </span>
        {phase.kind === 'confirm' ? (
          <>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPhase({ kind: 'editing', stop: null })
              }}
            >
              {t.common.back}
            </button>
            <button type="button" className="primary" onClick={confirm}>
              {texts.confirm}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="secondary" disabled={isBusy} onClick={onClose}>
              {phase.kind === 'unconfirmed' ? t.common.close : t.common.cancel}
            </button>
            {phase.kind === 'unconfirmed' ? null : (
              <button
                type="button"
                className="primary"
                disabled={googleAccount === null || isLoadingAccounts || problem !== null || isBusy}
                onClick={start}
              >
                {isBusy ? texts.renaming : texts.change}
              </button>
            )}
          </>
        )}
      </footer>
    </>
  )
}

/**
 * Why it stopped without writing anything. For a Google error it also shows the code and the text (on the screen only;
 * the event carries just the code), and 'Allow access' appears if consent is needed.
 */
function StopNotice({ stop, onReconnect }: { stop: Stop; onReconnect: (event: GestureEvent) => void }) {
  const t = useMessages()
  const texts = t.docRename

  if (stop.kind !== 'scan_failed' && stop.kind !== 'commit_failed') {
    const message =
      stop.kind === 'missing'
        ? texts.stops.missing
        : stop.kind === 'too_many'
          ? texts.stops.tooMany(RENAME_MAX_DOCUMENTS)
          : stop.kind === 'too_large'
            ? texts.stops.tooLarge
            : stop.kind === 'exists'
              ? texts.stops.exists
              : texts.stops.stale

    return (
      <div className="doc-edit-stopped" role="alert">
        <p>{message}</p>
      </div>
    )
  }

  const kind = googleFailureKind(stop.failure)
  // INFO: If it stopped while reading, nothing was written, so even an error that may or may not have arrived is
  // 'couldn't read'.
  const message =
    stop.kind === 'scan_failed' && (kind === 'uncertain' || kind === 'other') ? texts.scanFailed : texts.failures[kind]

  return (
    <div className="doc-edit-stopped" role="alert">
      <p>{message}</p>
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
