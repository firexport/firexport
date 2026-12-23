import { useEffect, useMemo, useRef, useState } from 'react'

import { hasGoogleApiPermission, requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreTarget } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { isComposing } from '../../ui/dialog'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { trackConsoleTool } from '../../views'
import { ConnectHint, failureLine } from '../edit/GoogleHints'
import { targetOfDatabasePrefix } from '../edit/commit'
import { googleFailureKind, googleFailureOf, writeAccountOf } from '../edit/googleWrite'
import type { GoogleFailure } from '../edit/googleWrite'
import { closeDocRenameDialog, setDocRenameRunning } from './dialogStore'
import type { CollectionRenameRequest } from './dialogStore'
import { showRenamedCollection } from './navigate'
import {
  RENAME_MAX_DOCUMENTS,
  RENAME_MAX_REQUEST_BYTES,
  buildRenameWrites,
  buildRoundWrites,
  idProblemOf,
  renamedRoot,
  requestBytesOf,
} from './plan'
import type { RenameWrite } from './plan'
import { hasAnyDocument, scanCollectionForRename } from './scan'
import type { RenameRead } from './scan'

// The body of the dialog that changes a collection ID (2026-11-09). The shell, the host and the store are those for
// changing a document ID (DocRenameDialog.tsx, with `kind: 'collection'` in the request). A large collection that
// exceeds what fits in one commit is moved in batches.
//
// Firestore has no operation that changes a collection ID. Every document of the collection, and every document of all
// the subcollections under it, is **created at the same place under the new ID and deleted from the old place.**
//
// - **If the collection at the new ID has documents, it stops before writing** (1 read), so that the two are not mixed.
//   To put them in anyway there is 'Merge' (if a document with the same ID exists, that write is rejected; nothing is
//   overwritten). It is also the way to continue an interrupted batched move after the tab was closed.
// - **If it fits in one commit (up to 250 documents and 9 MiB), it moves at once, atomically** (the same as changing a
//   document ID: if the collection has one document it writes right away, otherwise it shows how many there are and
//   'Move').
// - **If it does not fit, it asks for one more click on 'Move in batches' and moves in batches.** One round
//   (`buildRoundWrites`) is up to the first 250 of the documents just read again, and it puts **the create and the
//   delete in the same commit** for each document: if that commit succeeds those documents have moved, and if not, none
//   of them has. So wherever it is interrupted, no document is in both places or in neither, and the rest are still at
//   the old place. 'Continue moving' reads the rest again and goes on (also after a write that may or may not have
//   arrived: if it did, those documents are no longer at the old place). Copying and then deleting each document (or
//   copying all and then deleting all) would leave the same document in both collections after an interruption. During
//   a batched move a document and its subcollections can fall into different commits (reading goes shallowest first).
// - During a batched move there is 'Stop', which stops after the current commit has finished. If the user tries to
//   leave the page, the browser asks (`beforeunload`). If a commit is rejected because a document changed after it was
//   read (`FAILED_PRECONDITION`), it reads again and retries up to two times.
// - It uses the user's IAM permissions, so Security Rules do not apply. Every button works only on real user input
//   (`isUserGesture`), the same as changing a document ID.
// - On success it closes and opens the collection at the new ID (navigate.ts: for a subcollection it reopens the parent
//   document without a reload, so that the list is right too; for a root collection it reloads). The dialog does not
//   close while reading and writing.
// - Analytics: `collection_rename` of `console_tool` (each time a run ends). No path, ID or value is sent.

/**
 * How many times a round rejected because a document changed after it was read is read again and retried (batched
 * move).
 */
const MAX_STALE_RETRIES = 2

type BodyProps = { request: CollectionRenameRequest; onClose: () => void }

export function CollectionRenameBody(props: BodyProps) {
  // INFO: The Google account is read only in builds whose manifest has `identity`. The menu item appears only in such
  // builds too (collectionMenu.ts), so only tests reach the branch without it.
  return hasGoogleApiPermission() ? (
    <CollectionRenameBodyWithGoogle {...props} />
  ) : (
    <CollectionRenameForm {...props} google={null} />
  )
}

function CollectionRenameBodyWithGoogle(props: BodyProps) {
  const projectId = useMemo(
    () => targetOfDatabasePrefix(props.request.databasePrefix)?.projectId ?? null,
    [props.request.databasePrefix],
  )
  const google = useGoogleAccount('firestore', { projectId })

  return <CollectionRenameForm {...props} google={google} />
}

/** The plan for moving in one commit: one `commit` built from what was read. */
type Plan = {
  newId: string
  merge: boolean
  writes: RenameWrite[]
  documents: number
  collections: number
  reads: number
  startedAt: number
}

/** A batched move: the progress so far (it keeps adding up when stopped and continued). */
type Batch = {
  newId: string
  merge: boolean
  resumed: boolean
  startedAt: number
  moved: number
  reads: number
  writes: number
  commits: number
}

/** Why it stopped without writing anything. The field is editable. */
type Stop =
  | { kind: 'missing' }
  | { kind: 'stale' }
  /** The collection at the new ID has documents. If this was seen before writing, 'Merge' can be chosen. */
  | { kind: 'exists'; canMerge: boolean }
  | { kind: 'scan_failed' | 'commit_failed'; failure: GoogleFailure }

/** Why a batched move stopped: what was moved until then is at the new place, the rest is at the old place. */
type Halt = { kind: 'stopped' | 'exists' | 'stale' } | { kind: 'scan_failed' | 'commit_failed'; failure: GoogleFailure }

type Phase =
  | { kind: 'editing'; stop: Stop | null }
  | { kind: 'scanning'; documents: number }
  /** Moves in one commit: shows how many there are and asks for one more click. */
  | { kind: 'confirm'; plan: Plan }
  | { kind: 'committing'; plan: Plan }
  /** Does not fit in one commit: says that it moves in batches and asks for one more click. */
  | { kind: 'confirm_batched'; batch: Batch }
  | { kind: 'moving'; batch: Batch; isStopping: boolean }
  | { kind: 'halted'; batch: Batch; halt: Halt }
  /**
   * It is not known whether the single write reached Google. It does not offer another click (the user has to look in
   * the console).
   */
  | { kind: 'unconfirmed'; failure: GoogleFailure }

/** The counts sent in the event, only the ones that are known. */
type Counts = {
  startedAt: number
  merge: boolean
  mode?: 'atomic' | 'batched'
  resumed?: boolean
  documents?: number
  collections?: number
  reads?: number
  writes?: number
  commits?: number
}

function CollectionRenameForm({ request, onClose, google }: BodyProps & { google: GoogleAccountState | null }) {
  const t = useMessages()
  const texts = t.collectionRename
  const [newId, setNewId] = useState(request.collectionId)
  const [phase, setPhase] = useState<Phase>({ kind: 'editing', stop: null })
  const inputRef = useRef<HTMLInputElement>(null)
  /** Stops a batched move after the current commit: on 'Stop', and when the dialog unmounts. */
  const stopRef = useRef(false)
  const target = useMemo(() => targetOfDatabasePrefix(request.databasePrefix), [request.databasePrefix])
  const isLoadingAccounts = google !== null && google.connections === null
  const { consoleAccount, googleAccount } = writeAccountOf(google, target !== null)
  const problem = idProblemOf(newId, request.collectionId)
  const isMoving = phase.kind === 'moving'
  const isBusy = phase.kind === 'scanning' || phase.kind === 'committing' || isMoving
  const isLocked = phase.kind !== 'editing'

  // INFO: The first focus is the new ID field, with the current ID selected (the same as changing a document ID).
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  // When the dialog unmounts (the extension was updated, dialogHost.tsx), stop the batched move after the current
  // commit. It must not keep writing without a screen.
  useEffect(
    () => () => {
      stopRef.current = true
    },
    [],
  )

  // If the user tries to leave the page during a batched move, the browser asks. An interruption loses no document
  // (header comment above) but leaves the move half done.
  useEffect(() => {
    if (!isMoving) {
      return
    }

    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }

    window.addEventListener('beforeunload', warn)

    return () => {
      window.removeEventListener('beforeunload', warn)
    }
  }, [isMoving])

  const track = (outcome: string, counts: Counts, extra: { [key: string]: string } = {}) => {
    trackConsoleTool('collection_rename', {
      screen: 'firestore_panel',
      method: 'google',
      outcome,
      merge: counts.merge,
      ...(counts.mode === undefined ? {} : { mode: counts.mode }),
      ...(counts.resumed === undefined ? {} : { resumed: counts.resumed }),
      ...(counts.documents === undefined ? {} : { count_documents: counts.documents }),
      ...(counts.collections === undefined ? {} : { count_collections: counts.collections }),
      ...(counts.reads === undefined ? {} : { count_reads: counts.reads }),
      ...(counts.writes === undefined ? {} : { count_writes: counts.writes }),
      ...(counts.commits === undefined ? {} : { count_commits: counts.commits }),
      duration: (Date.now() - counts.startedAt) / 1000,
      ...extra,
    })
  }

  const batchCounts = (batch: Batch): Counts => ({
    startedAt: batch.startedAt,
    merge: batch.merge,
    mode: 'batched',
    resumed: batch.resumed,
    documents: batch.moved,
    reads: batch.reads,
    writes: batch.writes,
    commits: batch.commits,
  })

  const readerOf =
    (account: string, writeTarget: FirestoreTarget): RenameRead =>
    async (readRequest) =>
      (await requestGoogleApi('firestoreRead', { account, target: writeTarget, request: readRequest })).result

  const scanAll = (read: RenameRead, onProgress?: (documents: number) => void) =>
    scanCollectionForRename({
      databasePrefix: request.databasePrefix,
      collectionPath: request.path,
      read,
      maxDocuments: RENAME_MAX_DOCUMENTS,
      maxBytes: RENAME_MAX_REQUEST_BYTES,
      onProgress,
    })

  const finish = (id: string) => {
    closeDocRenameDialog()
    showRenamedCollection(request, id).catch((e) => console.log(e))
  }

  /**
   * Looks at the collection at the new ID (unless merging) and reads what has to be moved. If it fits in one commit,
   * that becomes the plan; if not, it asks about moving in batches.
   */
  const begin = async (account: string, writeTarget: FirestoreTarget, id: string, merge: boolean) => {
    const startedAt = Date.now()
    const read = readerOf(account, writeTarget)
    const toRoot = renamedRoot(request.path, id)
    let reads = 0
    let result: Awaited<ReturnType<typeof scanCollectionForRename>>

    setPhase({ kind: 'scanning', documents: 0 })
    setDocRenameRunning(true)

    try {
      if (!merge) {
        reads += 1

        if (await hasAnyDocument(read, toRoot)) {
          setDocRenameRunning(false)
          track('exists', { startedAt, merge, reads })
          setPhase({ kind: 'editing', stop: { kind: 'exists', canMerge: true } })
          return
        }
      }

      result = await scanAll(read, (documents) => {
        setPhase({ kind: 'scanning', documents })
      })
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      setDocRenameRunning(false)
      track('failed', { startedAt, merge, reads }, { stage: 'scan', failure_reason: failure.code })
      setPhase({ kind: 'editing', stop: { kind: 'scan_failed', failure } })
      return
    }

    reads += result.reads

    if (result.outcome === 'ok' && result.documents.length === 0) {
      setDocRenameRunning(false)
      track('missing', { startedAt, merge, reads })
      setPhase({ kind: 'editing', stop: { kind: 'missing' } })
      return
    }

    const writes =
      result.outcome === 'ok'
        ? buildRenameWrites({
            databasePrefix: request.databasePrefix,
            fromRoot: request.path,
            toRoot,
            documents: result.documents,
          })
        : null

    if (writes === null || requestBytesOf(writes) > RENAME_MAX_REQUEST_BYTES) {
      setDocRenameRunning(false)
      setPhase({
        kind: 'confirm_batched',
        batch: { newId: id, merge, resumed: false, startedAt, moved: 0, reads, writes: 0, commits: 0 },
      })
      return
    }

    const plan: Plan = {
      newId: id,
      merge,
      writes,
      documents: result.documents.length,
      collections: result.collections,
      reads,
      startedAt,
    }

    if (plan.documents === 1) {
      await commitOnce(account, writeTarget, plan)
      return
    }

    setDocRenameRunning(false)
    setPhase({ kind: 'confirm', plan })
  }

  /** Moves in one commit: a single `commit`, all or nothing. */
  const commitOnce = async (account: string, writeTarget: FirestoreTarget, plan: Plan) => {
    const counts: Counts = {
      startedAt: plan.startedAt,
      merge: plan.merge,
      mode: 'atomic',
      documents: plan.documents,
      collections: plan.collections,
      reads: plan.reads,
      writes: plan.writes.length,
    }
    let failure: GoogleFailure | null = null

    setPhase({ kind: 'committing', plan })
    setDocRenameRunning(true)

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
      track('renamed', counts)
      finish(plan.newId)
      return
    }

    if (failure.code === 'ALREADY_EXISTS') {
      track('exists', counts)
      setPhase({ kind: 'editing', stop: { kind: 'exists', canMerge: false } })
      return
    }

    if (failure.code === 'FAILED_PRECONDITION' || failure.code === 'NOT_FOUND') {
      track('stale', counts)
      setPhase({ kind: 'editing', stop: { kind: 'stale' } })
      return
    }

    track(failure.uncertain ? 'unconfirmed' : 'failed', counts, { stage: 'commit', failure_reason: failure.code })
    setPhase(
      failure.uncertain
        ? { kind: 'unconfirmed', failure }
        : { kind: 'editing', stop: { kind: 'commit_failed', failure } },
    )
  }

  /**
   * Moves in batches: reads what is left again (`scanCollectionForRename`) and moves its leading part in one commit,
   * until nothing is left. It reads from the beginning every time: documents that have moved are no longer at the old
   * place, so only the rest come out.
   */
  const runBatched = async (account: string, writeTarget: FirestoreTarget, start: Batch) => {
    const read = readerOf(account, writeTarget)
    const toRoot = renamedRoot(request.path, start.newId)
    let batch = start
    let staleRetries = 0

    const halt = (stopped: Halt, outcome: string, extra: { [key: string]: string } = {}) => {
      setDocRenameRunning(false)
      track(outcome, batchCounts(batch), extra)
      setPhase({ kind: 'halted', batch, halt: stopped })
    }

    stopRef.current = false
    setDocRenameRunning(true)
    setPhase({ kind: 'moving', batch, isStopping: false })

    for (;;) {
      if (stopRef.current) {
        halt({ kind: 'stopped' }, 'stopped')
        return
      }

      let scanned: Awaited<ReturnType<typeof scanCollectionForRename>>

      try {
        scanned = await scanAll(read)
      } catch (e) {
        console.log(e)

        const failure = googleFailureOf(e)

        halt({ kind: 'scan_failed', failure }, 'failed', { stage: 'scan', failure_reason: failure.code })
        return
      }

      batch = { ...batch, reads: batch.reads + scanned.reads }

      if (scanned.documents.length === 0) {
        setDocRenameRunning(false)
        track('renamed', batchCounts(batch))
        finish(batch.newId)
        return
      }

      const round = buildRoundWrites({
        databasePrefix: request.databasePrefix,
        fromRoot: request.path,
        toRoot,
        documents: scanned.documents,
        maxDocuments: RENAME_MAX_DOCUMENTS,
        maxBytes: RENAME_MAX_REQUEST_BYTES,
      })

      if (round.count === 0) {
        // INFO: One document is larger than one commit. A Firestore document is at most 1 MiB, so this does not happen
        // in practice.
        halt({ kind: 'commit_failed', failure: { code: 'TOO_LARGE', detail: '', uncertain: false } }, 'failed', {
          stage: 'commit',
          failure_reason: 'TOO_LARGE',
        })
        return
      }

      try {
        await requestGoogleApi('firestoreWrite', {
          account,
          target: writeTarget,
          request: { op: 'commit', writes: round.writes },
        })
      } catch (e) {
        console.log(e)

        const failure = googleFailureOf(e)
        const isStale = failure.code === 'FAILED_PRECONDITION' || failure.code === 'NOT_FOUND'

        // Someone changed that document after it was read, and nothing was written. Read again and retry.
        if (isStale && staleRetries < MAX_STALE_RETRIES) {
          staleRetries += 1
          continue
        }

        if (failure.code === 'ALREADY_EXISTS') {
          halt({ kind: 'exists' }, 'exists')
        } else if (isStale) {
          halt({ kind: 'stale' }, 'stale')
        } else {
          halt({ kind: 'commit_failed', failure }, failure.uncertain ? 'unconfirmed' : 'failed', {
            stage: 'commit',
            failure_reason: failure.code,
          })
        }

        return
      }

      staleRetries = 0
      batch = {
        ...batch,
        moved: batch.moved + round.count,
        writes: batch.writes + round.writes.length,
        commits: batch.commits + 1,
      }
      setPhase({ kind: 'moving', batch, isStopping: stopRef.current })
    }
  }

  const start = (event: GestureEvent) => {
    // INFO: It reads and writes with the user's IAM permissions, so it does nothing on a page script's `click()` or key
    // input (ui/userGesture.ts).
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

    begin(googleAccount, target, newId, false).catch((e) => console.log(e))
  }

  const merge = (event: GestureEvent) => {
    if (
      googleAccount === null ||
      target === null ||
      problem !== null ||
      phase.kind !== 'editing' ||
      phase.stop?.kind !== 'exists' ||
      !phase.stop.canMerge ||
      !isUserGesture(event)
    ) {
      return
    }

    begin(googleAccount, target, newId, true).catch((e) => console.log(e))
  }

  const confirm = (event: GestureEvent) => {
    if (phase.kind !== 'confirm' || googleAccount === null || target === null || !isUserGesture(event)) {
      return
    }

    commitOnce(googleAccount, target, phase.plan).catch((e) => console.log(e))
  }

  const confirmBatched = (event: GestureEvent) => {
    if (phase.kind !== 'confirm_batched' || googleAccount === null || target === null || !isUserGesture(event)) {
      return
    }

    runBatched(googleAccount, target, phase.batch).catch((e) => console.log(e))
  }

  const resume = (event: GestureEvent) => {
    if (phase.kind !== 'halted' || googleAccount === null || target === null || !isUserGesture(event)) {
      return
    }

    runBatched(googleAccount, target, { ...phase.batch, resumed: true, startedAt: Date.now() }).catch((e) =>
      console.log(e),
    )
  }

  const requestStop = () => {
    stopRef.current = true
    setPhase((current) => (current.kind === 'moving' ? { ...current, isStopping: true } : current))
  }

  const connect = (event: GestureEvent) => {
    if (google !== null && consoleAccount !== null && isUserGesture(event)) {
      google.connect(consoleAccount).catch((e) => console.log(e))
    }
  }

  // Consent is needed again: opens the window for that account. When it is done, the user clicks again.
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
          <span className="doc-edit-label">{t.common.collection}</span>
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
        {phase.kind === 'confirm_batched' ? (
          <div className="doc-rename-summary" role="status">
            <p>{texts.batched(RENAME_MAX_DOCUMENTS)}</p>
          </div>
        ) : null}
      </div>
      {stop !== null ? <StopNotice stop={stop} onReconnect={reconnect} onMerge={merge} /> : null}
      {phase.kind === 'halted' ? (
        <HaltNotice moved={phase.batch.moved} halt={phase.halt} onReconnect={reconnect} />
      ) : null}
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
          {phase.kind === 'moving' ? texts.moving(phase.batch.moved) : null}
        </span>
        <FootButtons
          phase={phase}
          canStart={googleAccount !== null && !isLoadingAccounts && problem === null && !isBusy}
          onBack={() => {
            setPhase({ kind: 'editing', stop: null })
          }}
          onClose={onClose}
          onStart={start}
          onConfirm={confirm}
          onConfirmBatched={confirmBatched}
          onStop={requestStop}
          onResume={resume}
        />
      </footer>
    </>
  )
}

function FootButtons({
  phase,
  canStart,
  onBack,
  onClose,
  onStart,
  onConfirm,
  onConfirmBatched,
  onStop,
  onResume,
}: {
  phase: Phase
  canStart: boolean
  onBack: () => void
  onClose: () => void
  onStart: (event: GestureEvent) => void
  onConfirm: (event: GestureEvent) => void
  onConfirmBatched: (event: GestureEvent) => void
  onStop: () => void
  onResume: (event: GestureEvent) => void
}) {
  const t = useMessages()
  const texts = t.collectionRename

  if (phase.kind === 'confirm' || phase.kind === 'confirm_batched') {
    return (
      <>
        <button type="button" className="secondary" onClick={onBack}>
          {t.common.back}
        </button>
        <button type="button" className="primary" onClick={phase.kind === 'confirm' ? onConfirm : onConfirmBatched}>
          {phase.kind === 'confirm' ? texts.confirm : texts.confirmBatched}
        </button>
      </>
    )
  }

  if (phase.kind === 'moving') {
    return (
      <>
        <button type="button" className="secondary" disabled={phase.isStopping} onClick={onStop}>
          {phase.isStopping ? texts.stopping : texts.stop}
        </button>
        <button type="button" className="primary" disabled>
          {texts.renaming}
        </button>
      </>
    )
  }

  if (phase.kind === 'halted') {
    return (
      <>
        <button type="button" className="secondary" onClick={onClose}>
          {t.common.close}
        </button>
        <button type="button" className="primary" onClick={onResume}>
          {texts.resume}
        </button>
      </>
    )
  }

  const isBusy = phase.kind === 'scanning' || phase.kind === 'committing'

  return (
    <>
      <button type="button" className="secondary" disabled={isBusy} onClick={onClose}>
        {phase.kind === 'unconfirmed' ? t.common.close : t.common.cancel}
      </button>
      {phase.kind === 'unconfirmed' ? null : (
        <button type="button" className="primary" disabled={!canStart} onClick={onStart}>
          {isBusy ? texts.renaming : texts.change}
        </button>
      )}
    </>
  )
}

/**
 * Why it stopped without writing anything. For a Google error it also shows the code and the text (on the screen only),
 * if consent is needed 'Allow access', and if the collection at the new ID has documents 'Merge'.
 */
function StopNotice({
  stop,
  onReconnect,
  onMerge,
}: {
  stop: Stop
  onReconnect: (event: GestureEvent) => void
  onMerge: (event: GestureEvent) => void
}) {
  const t = useMessages()
  const texts = t.collectionRename

  if (stop.kind === 'exists') {
    return (
      <div className="doc-edit-stopped" role="alert">
        <p>{texts.stops.exists}</p>
        {stop.canMerge ? (
          <div className="doc-edit-stopped-actions">
            <button type="button" className="text-button" onClick={onMerge}>
              {texts.merge}
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  if (stop.kind === 'missing' || stop.kind === 'stale') {
    return (
      <div className="doc-edit-stopped" role="alert">
        <p>{stop.kind === 'missing' ? texts.stops.missing : texts.stops.stale}</p>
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

/** A batched move that stopped: how many were moved, and why. 'Continue moving' is in the footer. */
function HaltNotice({
  moved,
  halt,
  onReconnect,
}: {
  moved: number
  halt: Halt
  onReconnect: (event: GestureEvent) => void
}) {
  const t = useMessages()
  const texts = t.collectionRename
  const failure = halt.kind === 'scan_failed' || halt.kind === 'commit_failed' ? halt.failure : null
  const kind = failure === null ? null : googleFailureKind(failure)
  const reason =
    halt.kind === 'stopped'
      ? null
      : halt.kind === 'exists' || halt.kind === 'stale'
        ? texts.halts[halt.kind]
        : halt.kind === 'scan_failed' && (kind === 'uncertain' || kind === 'other')
          ? texts.halts.scan
          : kind === null
            ? null
            : texts.halts[kind]

  return (
    <div className="doc-edit-stopped" role="alert">
      <p>{texts.halted(moved)}</p>
      {reason === null ? null : <p>{reason}</p>}
      {failure === null ? null : (
        <p>
          <code className="doc-edit-failure-code">{failureLine(failure)}</code>
        </p>
      )}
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
