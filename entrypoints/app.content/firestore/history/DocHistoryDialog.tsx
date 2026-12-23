import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { requestGetLicense } from '../../../../utils'
import type { GatedLicense } from '../../../../utils'
import { hasGoogleApiPermission, requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreReadRequest, FirestoreTarget } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import { consoleHref } from '../../consoleLocation'
import { routeConsole } from '../../consoleRouter'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { liveLicense } from '../../licenseGate'
import { hasAllFeatures } from '../../plan/projectPlan'
import { ProjectUpgradeHost } from '../../ui/ProjectGate'
import { UpgradeDialogs } from '../../ui/UpgradeDialogs'
import { handleDialogEscape, leaveFocusedControl, showDialog, useConsoleDark, useScrimClose } from '../../ui/dialog'
import { CloseIcon, LockIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { useUpgrade } from '../../ui/useUpgrade'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../../views'
import { ConnectHint, DialogLoading, failureLine } from '../edit/GoogleHints'
import { targetOfDatabasePrefix } from '../edit/commit'
import { googleFailureKind, googleFailureOf, writeAccountOf } from '../edit/googleWrite'
import type { GoogleFailure } from '../edit/googleWrite'
import { findPanelShowing } from '../panelDoc'
import { disasterRecoveryHref } from '../util'
import {
  closeDocHistoryDialog,
  requestDocHistoryUpgrade,
  showDocHistoryRequest,
  setDocHistoryRunning,
  takeDocHistoryReturnFocus,
  takeDocHistoryUpgrade,
  takeDocHistoryUpgradeRequest,
  useDocHistoryDialog,
} from './dialogStore'
import type { DocHistoryRequest } from './dialogStore'
import { diffFields, documentJson, previewValue } from './diff'
import type { FieldChange } from './diff'
import { buildRestoreWrite, restoreKindOf, restoredFields } from './restore'
import type { RestoreKind } from './restore'
import { parseTimestamp } from './time'
import { findLastVersion, readCurrent, readVersionAt, retentionOf, walkBack } from './walk'
import type { HistoryEnd, Retention, Version } from './walk'

// The dialog for document history and restoring (2026-10-23). It is opened by the clock icon in the document header of
// Panel view (PanelDocHistory.tsx). Through Firestore's PITR reads it shows the past versions of **one document** and
// restores them: the whole document, or only the fields picked from the list of differences. For a document that does
// not exist now (a deleted document opened with go to ID) it finds the last version that existed and recreates it.
//
// - **The order is by design**: ① connect the Google account (without looking at the plan; the same connect notice as
//   changing a document ID) → ② once connected, the plan → ③ read right away (clicking the icon means the user wants to
//   see it).
// - **Basic sees and restores the current version and the one right before it** (`FREE_VERSIONS`) (since 2026-11-17;
//   before that it was a locked screen with 0 reads). Of versions older than that it says **only that they exist**: it
//   reads one more (`FREE_VERSIONS + 1`) to see whether there is one, and shows neither its time nor its value. 'View
//   with Pro' in that place, and going to a time, open this host's pricing dialog (once activated, the dialog opens
//   again with the same document).
// - It is **one read per version** (walk.ts: it reads backward, right before the current version). Advanced reads
//   `PAGE_SIZE` at a time, and more with 'Load older versions'. It can jump to a time. These reads are billed, so the
//   footer shows how many were made (since 2026-12-11 "Console usage" counts them too, on the "Firexport" line).
// - A restore is one `commit` (restore.ts). The values and the precondition (the `updateTime` of the current version)
//   are **what was read from the server**; the bridge cache is not read. It asks once more before writing.
// - It uses the user's IAM permissions, so Security Rules do not apply. Loading more, jumping, restoring, connecting
//   and reconnecting work only on real user input (`isUserGesture`), and the host is a closed shadow root
//   (dialogHost.tsx). What is read and written is the one document frozen from the URL at the moment the icon was
//   clicked (dialogStore.ts).
// - Analytics: `ui_view` (`panel_doc_history`, on every opening) and `console_tool` (`doc_history`: reads and restores;
//   a read on Basic also has whether older versions were locked, `older_locked`). The path, fields, values and times
//   are not sent.

/** The number of versions read at a time. */
const PAGE_SIZE = 10

/**
 * The number of past versions Basic can see and restore, starting right before the current version (since 2026-11-17
 * free users have the 1 most recent one too).
 */
export const FREE_VERSIONS = 1

export function DocHistoryDialogRoot() {
  const { upgradePending } = useDocHistoryDialog()
  const upgrade = useUpgrade({
    // Once activated, opens again with the document from which the pricing dialog was opened, only while that panel is
    // still on the screen (if the user went elsewhere in the meantime, they click again).
    onActivated: useCallback((_license: GatedLicense) => {
      const request = takeDocHistoryUpgradeRequest()

      if (request !== null && findPanelShowing(request.path) !== null) {
        showDocHistoryRequest(request)
      }
    }, []),
  })
  const { open: openUpgrade } = upgrade

  useEffect(() => {
    if (upgradePending && takeDocHistoryUpgrade()) {
      openUpgrade('doc_history')
    }
  }, [upgradePending, openUpgrade])

  return (
    <>
      <ProjectUpgradeHost close={closeProjectUpgrade}>
        <DocHistoryDialog />
      </ProjectUpgradeHost>
      <UpgradeDialogs {...upgrade} />
    </>
  )
}

/** [Activate all projects] in a project that is not the active project: closes the dialog (ui/ProjectGate.tsx). */
function closeProjectUpgrade() {
  closeDocHistoryDialog()
}

function DocHistoryDialog() {
  const t = useMessages()
  const { request, isRunning, serial } = useDocHistoryDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  const isOpen = request !== null
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()

  const close = () => {
    closeDocHistoryDialog()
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

    takeDocHistoryReturnFocus()?.focus()
  }, [isOpen])

  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView('panel_doc_history')
    }
  }, [request, serial])

  return (
    <dialog
      ref={dialogRef}
      className={`doc-edit doc-history${isDark ? ' dark' : ''}`}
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
              {t.docHistory.title}
            </h2>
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
          <DocHistoryBody key={serial} request={request} onClose={close} />
        </div>
      ) : null}
    </dialog>
  )
}

type BodyProps = { request: DocHistoryRequest; onClose: () => void }

function DocHistoryBody(props: BodyProps) {
  // INFO: The Google account is read only in builds whose manifest has `identity` (utils/googleApi.ts); without it the
  // background is not even asked.
  return hasGoogleApiPermission() ? (
    <DocHistoryBodyWithGoogle {...props} />
  ) : (
    <DocHistoryView {...props} google={null} />
  )
}

function DocHistoryBodyWithGoogle(props: BodyProps) {
  const projectId = useMemo(
    () => targetOfDatabasePrefix(props.request.databasePrefix)?.projectId ?? null,
    [props.request.databasePrefix],
  )
  const google = useGoogleAccount('firestore', { projectId })

  return <DocHistoryView {...props} google={google} />
}

/** The history that was read. If `current` is null the document does not exist now. `past` is newest first. */
type History = {
  retention: Retention
  current: Version | null
  past: Version[]
  /** If null, more can be loaded. */
  end: HistoryEnd | null
  /** The time jumped to, if any (`past` starts there). */
  jumpedTo: string | null
  /** When a document that does not exist now was found: it was deleted between these times. */
  deletedBetween: { from: string; to: string } | null
  reads: number
}

/** The restore about to be written; held while asking once more. */
type PendingRestore = { version: Version; fields: string[] | null; kind: RestoreKind; changes: number }

type Phase =
  | { kind: 'idle' }
  | { kind: 'reading'; what: 'first' | 'search' | 'more' | 'jump' }
  | { kind: 'confirm'; restore: PendingRestore }
  | { kind: 'restoring'; restore: PendingRestore }
  /**
   * It is unknown whether the write reached Google. It does not offer another click (the user has to look in the
   * console).
   */
  | { kind: 'unconfirmed'; failure: GoogleFailure }

/** The one line shown above the history. */
type Notice =
  | { kind: 'read_failed'; failure: GoogleFailure }
  | { kind: 'restore_failed'; failure: GoogleFailure }
  | { kind: 'stale' }
  | { kind: 'restored' }
  | { kind: 'jump_missing' }
  | { kind: 'jump_out_of_range' }

type Plan = 'checking' | 'basic' | 'advanced'

/**
 * How many versions can be seen: all of them with Pro or if this project is the active project (`advanced`), otherwise
 * the most recent one (`basic`). Since 2026-12-13 free users see all of them in the active project too
 * (plan/projectPlan.ts: the only limit of the free plan is 1 active project). The dialog does not open in a blocked
 * project (PanelDocHistory.tsx), so `basic` is for when the verdict is unknown (free as it was before).
 */
function planOf(license: GatedLicense | null): 'basic' | 'advanced' {
  return liveLicense(license) !== null || hasAllFeatures() ? 'advanced' : 'basic'
}

/**
 * The past versions Basic can see: the `FREE_VERSIONS` right before the current version. A list that jumped to a time
 * does not hold the most recent versions, so it has none (the pass ended after Advanced had jumped).
 */
function freePastOf(history: History): Version[] {
  return history.jumpedTo === null ? history.past.slice(0, FREE_VERSIONS) : []
}

/**
 * Whether there are older versions locked for Basic: a version beyond the visible ones was read, or it was not read to
 * the end.
 */
function hasOlderLocked(history: History): boolean {
  return history.past.length > freePastOf(history).length || history.end === null
}

function DocHistoryView({ request, onClose, google }: BodyProps & { google: GoogleAccountState | null }) {
  const t = useMessages()
  const texts = t.docHistory
  const target = useMemo(() => targetOfDatabasePrefix(request.databasePrefix), [request.databasePrefix])
  const { consoleAccount, googleAccount } = writeAccountOf(google, target !== null)
  const [plan, setPlan] = useState<Plan>('checking')
  const [history, setHistory] = useState<History | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [notice, setNotice] = useState<Notice | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [jumpAt, setJumpAt] = useState('')
  const startedRef = useRef(false)
  const isBusy = phase.kind === 'reading' || phase.kind === 'restoring'

  const track = (props: { [key: string]: string | number | boolean }) => {
    trackConsoleTool('doc_history', { screen: 'firestore_panel', ...props })
  }

  /** The background's `firestoreRead`: with that account, on the frozen database. */
  const readerOf = (account: string, readTarget: FirestoreTarget) => async (readRequest: FirestoreReadRequest) =>
    (await requestGoogleApi('firestoreRead', { account, target: readTarget, request: readRequest })).result

  // ② Once connected, look at the plan; it is not asked before the connection (the order is by design). The background
  // decides (null if the pass has ended), without going over the network.
  useEffect(() => {
    if (googleAccount === null || plan !== 'checking') {
      return
    }

    let isCurrent = true

    requestGetLicense()
      .catch(() => null)
      .then((license) => {
        if (!isCurrent) {
          return
        }

        setPlan(planOf(license))
      })

    return () => {
      isCurrent = false
    }
  }, [googleAccount, plan])

  /**
   * The first read: the database's retention state, the current version, and the versions before it. If the document
   * does not exist now, it finds the last version that existed. Basic reads only the one version to show and whether
   * there is another before it (`FREE_VERSIONS + 1`).
   */
  const loadFirst = async (account: string, readTarget: FirestoreTarget, readPlan: 'basic' | 'advanced') => {
    const startedAt = Date.now()
    const read = readerOf(account, readTarget)
    const counter = { reads: 0 }
    const limit = readPlan === 'advanced' ? PAGE_SIZE : FREE_VERSIONS + 1

    setPhase({ kind: 'reading', what: 'first' })
    setNotice(null)
    setDocHistoryRunning(true)

    try {
      // INFO: Even if the retention state cannot be read (the permission `datastore.databases.getMetadata`), the
      // history is read. The rejection for being too old then marks the end (walk.ts).
      const retention = await read({ op: 'getDatabase' })
        .then(retentionOf)
        .catch((e): Retention => {
          console.log(e)
          return { pitr: 'unknown', earliest: null }
        })
      const current = await readCurrent(read, request.path, counter)
      let next: History

      if (current !== null) {
        const walked = await walkBack({
          read,
          path: request.path,
          from: current,
          limit,
          earliest: retention.earliest,
          counter,
        })

        next = {
          retention,
          current,
          past: walked.versions,
          end: walked.end,
          jumpedTo: null,
          deletedBetween: null,
          reads: 0,
        }
      } else {
        setPhase({ kind: 'reading', what: 'search' })

        const found = await findLastVersion({ read, path: request.path, earliest: retention.earliest, counter })

        if (found.version === null) {
          next = {
            retention,
            current: null,
            past: [],
            end: { kind: 'retention' },
            jumpedTo: null,
            deletedBetween: null,
            reads: 0,
          }
        } else {
          const walked = await walkBack({
            read,
            path: request.path,
            from: found.version,
            limit: limit - 1,
            earliest: retention.earliest,
            counter,
          })

          next = {
            retention,
            current: null,
            past: [found.version, ...walked.versions],
            end: walked.end,
            jumpedTo: null,
            deletedBetween:
              found.existedAt !== null && found.missingAt !== null
                ? { from: found.existedAt, to: found.missingAt }
                : null,
            reads: 0,
          }
        }
      }

      next.reads = counter.reads
      setHistory(next)
      setSelectedKey(versionKey(next.past[0] ?? next.current))
      setChecked(new Set())
      track({
        stage: 'read',
        outcome: 'loaded',
        pitr: retention.pitr,
        deleted: current === null,
        count_versions: next.past.length + (current === null ? 0 : 1),
        count_reads: counter.reads,
        duration: (Date.now() - startedAt) / 1000,
        ...(readPlan === 'basic' ? { older_locked: hasOlderLocked(next) } : {}),
      })
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      setNotice({ kind: 'read_failed', failure })
      track({
        stage: 'read',
        outcome: 'failed',
        failure_reason: failure.code,
        count_reads: counter.reads,
        duration: (Date.now() - startedAt) / 1000,
      })
    } finally {
      setDocHistoryRunning(false)
      setPhase({ kind: 'idle' })
    }
  }

  // ③ Once the plan is known and there is an account to use, read right away, only once (reading again is a button).
  // Basic reads only one version and whether there is one before it.
  useEffect(() => {
    if (googleAccount === null || target === null || plan === 'checking' || startedRef.current) {
      return
    }

    startedRef.current = true
    loadFirst(googleAccount, target, plan).catch((e) => console.log(e))
  }, [googleAccount, target, plan])

  /**
   * The guard of the buttons that read (load more, jump, reload): the input must be from the user, and there must be an
   * account to use.
   */
  const canStart = (event: GestureEvent): boolean =>
    googleAccount !== null && target !== null && !isBusy && isUserGesture(event)

  /**
   * Looks at the plan again: if the pass has ended in the meantime it becomes Basic (Advanced if it was activated in
   * another tab).
   */
  const recheckPlan = async (): Promise<'basic' | 'advanced'> => {
    const next = planOf(await requestGetLicense().catch(() => null))

    setPlan(next)

    return next
  }

  /** The guard of loading more and jumping: Advanced only. */
  const canRead = async (event: GestureEvent): Promise<boolean> =>
    canStart(event) && (await recheckPlan()) === 'advanced'

  /** One button that reads: applies what was read to the history and counts the reads. */
  const readMore = async (what: 'more' | 'jump', run: (counter: { reads: number }) => Promise<void>) => {
    const startedAt = Date.now()
    const counter = { reads: 0 }

    setPhase({ kind: 'reading', what })
    setNotice(null)
    setDocHistoryRunning(true)

    try {
      await run(counter)
      track({
        stage: 'read',
        outcome: 'loaded',
        count_reads: counter.reads,
        duration: (Date.now() - startedAt) / 1000,
      })
    } catch (e) {
      console.log(e)

      const failure = googleFailureOf(e)

      setNotice({ kind: 'read_failed', failure })
      track({ stage: 'read', outcome: 'failed', failure_reason: failure.code, count_reads: counter.reads })
    } finally {
      setHistory((current) => (current === null ? current : { ...current, reads: current.reads + counter.reads }))
      setDocHistoryRunning(false)
      setPhase({ kind: 'idle' })
    }
  }

  const loadMore = async (event: GestureEvent) => {
    const from = history === null ? null : (history.past.at(-1) ?? history.current)

    if (history === null || from === null || history.end !== null || !(await canRead(event))) {
      return
    }

    await readMore('more', async (counter) => {
      const walked = await walkBack({
        read: readerOf(googleAccount as string, target as FirestoreTarget),
        path: request.path,
        from,
        limit: PAGE_SIZE,
        earliest: history.retention.earliest,
        counter,
      })

      setHistory((current) =>
        current === null ? current : { ...current, past: [...current.past, ...walked.versions], end: walked.end },
      )
    })
  }

  const jump = async (event: GestureEvent) => {
    const ms = jumpAt === '' ? Number.NaN : new Date(jumpAt).getTime()

    if (history === null || !Number.isFinite(ms) || !(await canRead(event))) {
      return
    }

    const read = readerOf(googleAccount as string, target as FirestoreTarget)

    await readMore('jump', async (counter) => {
      const found = await readVersionAt({
        read,
        path: request.path,
        at: BigInt(ms) * 1000n,
        earliest: history.retention.earliest,
        counter,
      })

      if (found.version === null) {
        setNotice(found.outOfRange ? { kind: 'jump_out_of_range' } : { kind: 'jump_missing' })
        return
      }

      const walked = await walkBack({
        read,
        path: request.path,
        from: found.version,
        limit: PAGE_SIZE - 1,
        earliest: history.retention.earliest,
        counter,
      })
      const past = [found.version, ...walked.versions]

      setHistory((current) =>
        current === null
          ? current
          : { ...current, past, end: walked.end, jumpedTo: found.version?.readTime ?? null, deletedBetween: null },
      )
      setSelectedKey(versionKey(found.version))
      setChecked(new Set())
    })
  }

  // Basic can reload too, as far as the plan at that time allows.
  const reload = async (event: GestureEvent) => {
    if (!canStart(event)) {
      return
    }

    await loadFirst(googleAccount as string, target as FirestoreTarget, await recheckPlan())
  }

  const isLimited = plan === 'basic'
  const shownPast = history === null ? [] : isLimited ? freePastOf(history) : history.past
  const isOlderLocked = history !== null && isLimited && hasOlderLocked(history)
  const versions = history === null ? [] : [...(history.current === null ? [] : [history.current]), ...shownPast]
  const selected = versions.find((version) => versionKey(version) === selectedKey) ?? null
  const isCurrentSelected = selected !== null && selected === history?.current
  const changes =
    selected === null || isCurrentSelected ? [] : diffFields(history?.current?.fields ?? null, selected.fields)

  /** Asks about a restore; the whole document if `fields` is null. */
  const askRestore = (event: GestureEvent, fields: string[] | null) => {
    if (selected === null || isCurrentSelected || history === null || isBusy || !isUserGesture(event)) {
      return
    }

    const kind = restoreKindOf(history.current, fields)

    setNotice(null)
    setPhase({
      kind: 'confirm',
      restore: {
        version: selected,
        fields: kind === 'fields' ? fields : null,
        kind,
        changes: kind === 'fields' ? (fields?.length ?? 0) : changes.length,
      },
    })
  }

  /**
   * One `commit`. On success it puts the new version on top (without reading again, `restoredFields` in restore.ts).
   */
  const restore = async (event: GestureEvent) => {
    if (phase.kind !== 'confirm' || history === null || googleAccount === null || target === null) {
      return
    }

    if (!isUserGesture(event)) {
      return
    }

    // INFO: Basic restores only versions it can see (`freePastOf`). If the pass has ended in the meantime and the
    // picked version is outside them, nothing is written (the list shrinks and that version is locked).
    if ((await recheckPlan()) === 'basic' && !freePastOf(history).includes(phase.restore.version)) {
      setPhase({ kind: 'idle' })
      return
    }

    const pending = phase.restore
    const current = history.current
    const startedAt = Date.now()
    const base = { stage: 'restore', restore_kind: pending.kind, count_fields: pending.changes }

    setPhase({ kind: 'restoring', restore: pending })
    setDocHistoryRunning(true)

    let failure: GoogleFailure | null = null
    let result: any = null

    try {
      const write = buildRestoreWrite({
        databasePrefix: request.databasePrefix,
        path: request.path,
        version: pending.version,
        current,
        fields: pending.fields,
      })

      result = (
        await requestGoogleApi('firestoreWrite', {
          account: googleAccount,
          target,
          request: { op: 'commit', writes: [write] },
        })
      ).result
    } catch (e) {
      console.log(e)
      failure = googleFailureOf(e)
    } finally {
      setDocHistoryRunning(false)
    }

    if (failure === null) {
      const updateTime: unknown = result?.writeResults?.[0]?.updateTime ?? result?.commitTime
      const restored: Version | null =
        typeof updateTime === 'string'
          ? {
              fields: restoredFields(current, pending.version, pending.fields),
              createTime: current?.createTime ?? updateTime,
              updateTime,
              readTime: null,
              coarse: false,
            }
          : null

      track({ ...base, outcome: 'restored', duration: (Date.now() - startedAt) / 1000 })
      setPhase({ kind: 'idle' })
      setNotice({ kind: 'restored' })
      setChecked(new Set())

      if (restored === null) {
        // The response has no time for the version, so the history has to be read again to know the current version.
        // Let the user reload.
        setNotice({ kind: 'stale' })
        return
      }

      setHistory({
        ...history,
        current: restored,
        past: current === null ? history.past : [current, ...history.past],
      })
      setSelectedKey(versionKey(restored))
      return
    }

    // INFO: The precondition failed: the document changed after it was read (`FAILED_PRECONDITION`), was deleted
    // (`NOT_FOUND`), or someone created it while we were about to recreate it (`ALREADY_EXISTS`). In all three nothing
    // was written.
    if (failure.code === 'FAILED_PRECONDITION' || failure.code === 'NOT_FOUND' || failure.code === 'ALREADY_EXISTS') {
      track({ ...base, outcome: 'stale', duration: (Date.now() - startedAt) / 1000 })
      setPhase({ kind: 'idle' })
      setNotice({ kind: 'stale' })
      return
    }

    track({
      ...base,
      outcome: failure.uncertain ? 'unconfirmed' : 'failed',
      failure_reason: failure.code,
      duration: (Date.now() - startedAt) / 1000,
    })

    if (failure.uncertain) {
      setPhase({ kind: 'unconfirmed', failure })
      return
    }

    setPhase({ kind: 'idle' })
    setNotice({ kind: 'restore_failed', failure })
  }

  const connect = (event: GestureEvent) => {
    if (google !== null && consoleAccount !== null && isUserGesture(event)) {
      google.connect(consoleAccount).catch((e) => console.log(e))
    }
  }

  const reconnect = (event: GestureEvent) => {
    if (google !== null && googleAccount !== null && isUserGesture(event)) {
      google.connect(googleAccount).catch((e) => console.log(e))
    }
  }

  // 'Turn on 7 days': closes the dialog and goes to the disaster recovery tab of that database (through the console's
  // router, without a reload).
  const recoveryHref = disasterRecoveryHref(new URL(consoleHref()))
  const openRecovery = () => {
    if (recoveryHref !== null && closeDocHistoryDialog()) {
      routeConsole(recoveryHref).catch((e) => console.log(e))
    }
  }

  const showHistory = googleAccount !== null && plan !== 'checking'
  // From opening until the first read (list of connections → plan → first read) a spinner is shown where the history
  // will be. If it were empty, the dialog would be as tall as the one path line and then jump (2026-11-17). If reading
  // failed, the reason it stopped is shown.
  const isLoading = history === null && notice === null && (google?.connections === null || googleAccount !== null)
  const time = (text: string) => formatTime(text, t.intl)

  // 'View with Pro' and going to a time on Basic: closes the dialog and opens this host's pricing dialog
  // (`from: doc_history`).
  const upgrade = () => {
    requestDocHistoryUpgrade()
  }

  return (
    <>
      <div className="doc-edit-body">
        <p className="doc-edit-path">
          <span className="doc-edit-label">{t.common.document}</span>
          <code>/{request.path}</code>
        </p>
        {isLoading ? <DialogLoading /> : null}
        {showHistory && history !== null ? (
          <>
            {/* One line on how far back it can go. If that could not be read (`unknown`), it says nothing (since
                2026-11-02). */}
            {history.retention.pitr === 'unknown' ? null : (
              <p className="doc-edit-note doc-history-pitr">
                {texts.pitr[history.retention.pitr]}
                {history.retention.pitr === 'disabled' && recoveryHref !== null ? (
                  <button type="button" className="text-button" disabled={isBusy} onClick={openRecovery}>
                    {texts.enablePitr}
                  </button>
                ) : null}
              </p>
            )}
            <div className="doc-history-columns">
              <div className="doc-history-list">
                <ul aria-label={texts.title}>
                  {history.current === null ? (
                    <li className="doc-history-deleted">
                      <span className="doc-history-time">{texts.now}</span>
                      <span className="doc-history-meta">{texts.deletedNow}</span>
                    </li>
                  ) : null}
                  {versions.map((version) => (
                    <VersionItem
                      key={versionKey(version)}
                      version={version}
                      isNow={version === history.current}
                      isSelected={versionKey(version) === selectedKey}
                      // Above the first line of the past versions, one line on why there is a gap before it: the
                      // document was deleted (this stays after recreating too), or the user jumped to a time.
                      gap={
                        version !== shownPast[0]
                          ? null
                          : history.deletedBetween !== null
                            ? texts.deletedBetween(time(history.deletedBetween.from), time(history.deletedBetween.to))
                            : history.jumpedTo !== null
                              ? texts.jumped(time(history.jumpedTo))
                              : null
                      }
                      disabled={isBusy || phase.kind === 'confirm'}
                      onSelect={() => {
                        setSelectedKey(versionKey(version))
                        setChecked(new Set())
                        setNotice(notice?.kind === 'restored' ? null : notice)
                      }}
                    />
                  ))}
                  {/* Basic: of the versions before it, only that they exist (neither time nor value is shown). */}
                  {isOlderLocked ? (
                    <li className="doc-history-older">
                      <span className="icon">
                        <LockIcon />
                      </span>
                      <span>{texts.olderLocked}</span>
                    </li>
                  ) : null}
                </ul>
                <p className="doc-history-end">
                  {isOlderLocked
                    ? null
                    : history.end?.kind === 'created' && versions.length > 0
                      ? texts.created(time((versions.at(-1) as Version).createTime))
                      : history.end?.kind === 'retention'
                        ? history.current === null && history.past.length === 0
                          ? texts.deletedNotFound
                          : texts.noOlder
                        : null}
                </p>
                {isOlderLocked ? (
                  <button type="button" className="text-button" disabled={isBusy} onClick={upgrade}>
                    {texts.unlockOlder}
                  </button>
                ) : history.end === null ? (
                  <button type="button" className="text-button" disabled={isBusy} onClick={loadMore}>
                    {texts.loadMore}
                  </button>
                ) : null}
                {versions.some((version) => version.coarse) ? (
                  <p className="doc-edit-note">{texts.perMinuteNote}</p>
                ) : null}
                <div className="doc-history-jump">
                  <label>
                    <span className="doc-edit-label">
                      {isLimited ? `${texts.jumpLabel} · ${t.upgrade.advancedName}` : texts.jumpLabel}
                    </span>
                    <input
                      type="datetime-local"
                      step={1}
                      value={jumpAt}
                      disabled={isBusy}
                      onChange={(event) => {
                        setJumpAt(event.target.value)
                      }}
                    />
                  </label>
                  {/* Basic cannot see beyond these versions, so going to a time opens the pricing dialog. */}
                  <button
                    type="button"
                    className="secondary"
                    disabled={isBusy || jumpAt === ''}
                    onClick={isLimited ? upgrade : jump}
                  >
                    {texts.jump}
                  </button>
                </div>
              </div>
              <VersionDetail
                selected={selected}
                isNow={isCurrentSelected}
                hasCurrent={history.current !== null}
                changes={changes}
                checked={checked}
                disabled={isBusy || phase.kind !== 'idle'}
                onToggle={(name) => {
                  setChecked((previous) => {
                    const next = new Set(previous)

                    if (next.has(name)) {
                      next.delete(name)
                    } else {
                      next.add(name)
                    }

                    return next
                  })
                }}
              />
            </div>
            {phase.kind === 'confirm' || phase.kind === 'restoring' ? (
              <div className="doc-rename-summary" role="status">
                <p>{confirmText(texts, phase.restore, time(phase.restore.version.updateTime))}</p>
                <p className="doc-edit-note">{texts.keeps}</p>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      {notice !== null ? <NoticeLine notice={notice} onReconnect={reconnect} onReload={reload} /> : null}
      {phase.kind === 'unconfirmed' ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{texts.failures.uncertain}</p>
          <p>
            <code className="doc-edit-failure-code">{failureLine(phase.failure)}</code>
          </p>
        </div>
      ) : null}
      {googleAccount === null ? (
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
          {phase.kind === 'reading'
            ? phase.what === 'search'
              ? texts.searching
              : texts.loading
            : phase.kind === 'restoring'
              ? texts.restoring
              : history !== null && showHistory
                ? texts.reads(history.reads)
                : null}
        </span>
        {phase.kind === 'confirm' ? (
          <>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPhase({ kind: 'idle' })
              }}
            >
              {t.common.back}
            </button>
            <button type="button" className="primary" onClick={restore}>
              {texts.confirm}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="secondary" disabled={isBusy} onClick={onClose}>
              {t.common.close}
            </button>
            {showHistory && history !== null && phase.kind !== 'unconfirmed' ? (
              <>
                {history.current !== null ? (
                  <button
                    type="button"
                    className="secondary"
                    disabled={isBusy || isCurrentSelected || selected === null || checked.size === 0}
                    onClick={(event) => {
                      askRestore(event, [...checked].sort())
                    }}
                  >
                    {texts.restoreFields(checked.size)}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="primary"
                  disabled={
                    isBusy ||
                    isCurrentSelected ||
                    selected === null ||
                    (history.current !== null && changes.length === 0)
                  }
                  onClick={(event) => {
                    askRestore(event, null)
                  }}
                >
                  {history.current === null ? texts.recreate : texts.restoreDocument}
                </button>
              </>
            ) : null}
          </>
        )}
      </footer>
    </>
  )
}

/** One line of the list: the time of the version (when it was written), 'Now', and the per-minute mark. */
function VersionItem({
  version,
  isNow,
  isSelected,
  gap,
  disabled,
  onSelect,
}: {
  version: Version
  isNow: boolean
  isSelected: boolean
  /** The text of the gap shown above this line. */
  gap: string | null
  disabled: boolean
  onSelect: () => void
}) {
  const t = useMessages()
  const texts = t.docHistory

  return (
    <>
      {gap !== null ? <li className="doc-history-gap">{gap}</li> : null}
      <li>
        <button
          type="button"
          className={`doc-history-version${isSelected ? ' selected' : ''}`}
          aria-pressed={isSelected}
          disabled={disabled}
          title={version.updateTime}
          onClick={onSelect}
        >
          <span className="doc-history-time">{formatTime(version.updateTime, t.intl)}</span>
          {isNow ? <span className="doc-history-meta">{texts.now}</span> : null}
          {version.coarse ? <span className="doc-history-meta">{texts.perMinute}</span> : null}
        </button>
      </li>
    </>
  )
}

/**
 * The difference between the picked version and now: one line per top-level field, each with a checkbox if the document
 * exists now. Below it, the JSON of the whole version.
 */
function VersionDetail({
  selected,
  isNow,
  hasCurrent,
  changes,
  checked,
  disabled,
  onToggle,
}: {
  selected: Version | null
  isNow: boolean
  hasCurrent: boolean
  changes: FieldChange[]
  checked: ReadonlySet<string>
  disabled: boolean
  onToggle: (name: string) => void
}) {
  const t = useMessages()
  const texts = t.docHistory

  if (selected === null) {
    return <div className="doc-history-detail" />
  }

  return (
    <div className="doc-history-detail">
      {isNow ? (
        <p className="doc-edit-note">{texts.pickVersion}</p>
      ) : changes.length === 0 ? (
        <p className="doc-edit-note">{texts.sameAsNow}</p>
      ) : (
        <>
          <p className="doc-history-changes">{texts.changes(changes.length)}</p>
          <ul className="doc-history-diff">
            {changes.map((change) => (
              <li key={change.name} className={`doc-history-change ${change.kind}`}>
                {/* A deleted document can only be recreated as a whole, so there are no checkboxes. */}
                {hasCurrent ? (
                  <label className="doc-history-name">
                    <input
                      type="checkbox"
                      checked={checked.has(change.name)}
                      disabled={disabled}
                      onChange={() => {
                        onToggle(change.name)
                      }}
                    />
                    <code className="doc-history-field">{change.name}</code>
                    <span className="doc-history-kind">{texts.changeKinds[change.kind]}</span>
                  </label>
                ) : (
                  <span className="doc-history-name">
                    <code className="doc-history-field">{change.name}</code>
                    <span className="doc-history-kind">{texts.changeKinds[change.kind]}</span>
                  </span>
                )}
                <span className="doc-history-values">
                  {change.current !== undefined ? <code className="before">{previewValue(change.current)}</code> : null}
                  {change.current !== undefined && change.version !== undefined ? (
                    <span aria-hidden="true">→</span>
                  ) : null}
                  {change.version !== undefined ? <code className="after">{previewValue(change.version)}</code> : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <details className="doc-history-json">
        <summary>{texts.showJson}</summary>
        <pre>{documentJson(selected.fields)}</pre>
      </details>
    </div>
  )
}

function NoticeLine({
  notice,
  onReconnect,
  onReload,
}: {
  notice: Notice
  onReconnect: (event: GestureEvent) => void
  onReload: (event: GestureEvent) => void
}) {
  const t = useMessages()
  const texts = t.docHistory

  if (notice.kind === 'restored') {
    return (
      <div className="doc-edit-hint" role="status">
        <p>{texts.restored}</p>
      </div>
    )
  }

  if (notice.kind === 'jump_missing' || notice.kind === 'jump_out_of_range') {
    return (
      <div className="doc-edit-hint" role="status">
        <p>{notice.kind === 'jump_missing' ? texts.jumpMissing : texts.jumpOutOfRange}</p>
      </div>
    )
  }

  if (notice.kind === 'stale') {
    return (
      <div className="doc-edit-stopped" role="alert">
        <p>{texts.stale}</p>
        <div className="doc-edit-stopped-actions">
          <button type="button" className="text-button" onClick={onReload}>
            {texts.reload}
          </button>
        </div>
      </div>
    )
  }

  const kind = googleFailureKind(notice.failure)
  const message = notice.kind === 'read_failed' ? texts.readFailures[kind] : texts.failures[kind]

  return (
    <div className="doc-edit-stopped" role="alert">
      <p>{message}</p>
      <p>
        <code className="doc-edit-failure-code">{failureLine(notice.failure)}</code>
      </p>
      <div className="doc-edit-stopped-actions">
        {kind === 'consent' ? (
          <button type="button" className="text-button" onClick={onReconnect}>
            {t.docEdit.google.allowAccess}
          </button>
        ) : notice.kind === 'read_failed' ? (
          <button type="button" className="text-button" onClick={onReload}>
            {texts.reload}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function confirmText(
  texts: ReturnType<typeof useMessages>['docHistory'],
  restore: PendingRestore,
  time: string,
): string {
  switch (restore.kind) {
    case 'recreate':
      return texts.confirmRecreate(time)
    case 'fields':
      return texts.confirmFields(restore.changes, time)
    case 'document':
      return texts.confirmDocument(time)
  }
}

/**
 * The key of one version: when it was written. The versions within one history were always written at different times
 * (the chain gets earlier with every step back, walk.ts).
 */
function versionKey(version: Version | null): string | null {
  return version?.updateTime ?? null
}

/** The time of a version: the date in that language, down to the second. If it cannot be read, the text as is. */
function formatTime(text: string, intl: string): string {
  const micros = parseTimestamp(text)

  if (micros === null) {
    return text
  }

  try {
    return new Intl.DateTimeFormat(intl, { dateStyle: 'medium', timeStyle: 'medium' }).format(
      new Date(Number(micros / 1000n)),
    )
  } catch (e) {
    console.log(e)
    return text
  }
}
