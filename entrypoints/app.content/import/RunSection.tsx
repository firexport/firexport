import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { GOOGLE_API_ERRORS } from '../../../utils/googleApi'
import { useMessages } from '../../../utils/i18n/current'
import { isUserGesture } from '../ui/userGesture'
import { finishImportDialog, setImportDialogRunning } from './dialogStore'
import { ErrorRow } from './ErrorRow'
import { PendingSection } from './PendingSection'
import { downloadReport } from './report'

// The last section of the import dialog (2026-10-12): it confirms, sends, and shows the progress and the result. It
// generalizes the RunSection of the old extension page so that both surfaces (Firestore, Authentication) can use it:
// **what is sent and how (`run`), and the few phrases that contain numbers (`texts`), are passed in by the surface.**
// The rest (start, stop, resume, reconnect, report, another file, progress, result) exists only here. Before data is
// read, `RunPendingSection` stands in its place with the same number.
//
// ~**The project ID is typed once more.**~~ **Removed on 2026-10-20, by design.** That field was the last guard against pressing without noticing that the dialog was opened from the tab of another project (often prod), and against a URL the page changed with `pushState`. What remains is the confirmation right above the start button (what, where and as whom, drawn by the surface as `summary`, `ConfirmList` in import/AccountNotice.tsx). It only starts when the button is pressed.
//
// **It only accepts a press by the user** (2026-10-12). Start, resume and reconnect do nothing unless `isUserGesture`
// holds.
//
// **The surface decides how to write** (2026-10-23). The writing account is the one account of the console
// (import/useGoogleAccount.ts) and there is no picker, so the earlier "pick another account, then resume" and "connect
// another account" are gone too. If it cannot start right now, the surface passes the reason and the button that fixes
// it (`blocked`), and `run` sends by whichever route applies **at the time it is called** (for Firestore, `batchWrite`
// with the Google account or pressing the console's "Add document", firestore/import/FirestoreImport.tsx). "Resume"
// also takes the route of that moment: if the run stopped because consent was needed and the user reconnected, it goes
// with that account. Resuming **does not write twice**: a batch that stopped was rejected as a whole request (both
// run.ts files put that batch back at the front of what remains), and the route that presses the console only creates,
// so the console refuses an ID that already exists. (A batch that failed ambiguously, with network errors or 5xx five
// times, may have gone in: for Firestore's create only this shows up as `ALREADY_EXISTS`, for Authentication as
// `maybe_imported`.)
//
// **When everything was written without a failure, the dialog closes** (2026-10-20). On closing it leaves the text of
// `texts.doneToast`, which the dialog's host shows briefly over the console (`finishImportDialog` in dialogStore,
// ImportDialog). **With even one failure it does not close**: the list of failures, the report and "Resume" are on the
// final screen. It does not close after a stop either (by the user or by an error). Rows that were not sent (`skipped`)
// do not keep it open, since the field section showed them before the start.
//
// While sending: the dialog does not close (`isRunning` in dialogStore), and closing or refreshing the tab asks first
// (`beforeunload`: batches already sent go in, the rest are not sent. SPA navigation inside the console does not
// matter, because the dialog's host is at the end of `<body>`). If this section unmounts (the host was removed by an
// extension update or by the page), sending stops, so that no writes go on without a screen. Pressing start twice
// counts once (a re-entry guard, the lesson of the known `onExport` bug).

/**
 * `done`: everything was sent. `cancelled`: the user stopped it. `stopped`: stopped on an error that resending would
 * not fix (`error`).
 */
export type RunState = 'done' | 'cancelled' | 'stopped'

/**
 * Why it stopped. `code` is one of `GOOGLE_API_ERRORS` in utils/googleApi.ts or a Google code, `detail` is Google's
 * text (it can contain user data).
 */
export type RunError = { code: string; detail: string }

/**
 * The result of one run. It counts **only this call** (this section does the accumulating). Same shape as `RunResult`
 * in firestore/import/run.ts.
 */
export type RunOutcome<Item, Failure> = {
  state: RunState
  written: number
  failures: Failure[]
  remaining: Item[]
  error: RunError | null
}

/** Progress: written and failed counts within this call. */
export type RunProgress = { written: number; failed: number }

/**
 * The surface's run function. Sends `items` and returns the result; it does not throw (the reason for stopping is in
 * `error`). The surface decides at the moment of the call which route and account to use. Once `signal` stops it, no
 * further batch is sent (a batch already sent is waited for to the end).
 */
export type RunItems<Item, Failure> = (
  items: Item[],
  context: { signal: AbortSignal; onProgress: (progress: RunProgress) => void },
) => Promise<RunOutcome<Item, Failure>>

/** Texts that differ by surface: the ones that name what is being sent (documents, users). */
export type RunTexts = {
  /** The start button. */
  start: (count: number) => string
  /** The user stopped it: the number left. */
  cancelled: (remaining: number) => string
  /** Stopped by an error: the number left. */
  stopped: (remaining: number) => string
  /** The heading of the failure list. */
  failedTitle: (count: number) => string
  /**
   * The notice shown briefly over the console after everything is written and the dialog closes: the number written.
   */
  doneToast: (written: number) => string
}

/** One line of a list (failures, rows that will not be sent). The surface makes the text. */
export type RunLine = { key: string; text: string }

type RunView<Item, Failure> =
  | { phase: 'ready' }
  | { phase: 'running'; written: number; failed: number; cancelling: boolean }
  | {
      phase: 'ended'
      state: RunState
      written: number
      failures: Failure[]
      remaining: Item[]
      error: RunError | null
    }

/** The number of lines listed on screen. The rest is in the report file. */
const LIST_LIMIT = 20

export function RunSection<Item, Failure>({
  step,
  items,
  blocked,
  summary,
  notes,
  doneNote,
  texts,
  run,
  errorText,
  failureLine,
  skipped,
  report,
  onStart,
  onReconnect,
  onReset,
}: {
  step: number
  /** What to send (the plan's writes, or users). The list at the moment start is pressed is what gets sent. */
  items: Item[]
  /**
   * Why it cannot start right now, with the button that fixes it (connect an account, too many for the console …). If
   * not null, start and resume are disabled and this appears. Drawn by the surface.
   */
  blocked: ReactNode | null
  /** The first line of the ready screen: what, where and as whom. Drawn by the surface. */
  summary: ReactNode
  /** Notes of the ready screen (billing, notifications). */
  notes?: ReactNode
  /** A note on the final screen (how to see the new items in the console). */
  doneNote?: ReactNode
  texts: RunTexts
  run: RunItems<Item, Failure>
  /**
   * Text for stop reasons specific to the surface (permission, not found …). null means the shared text (consent, this
   * build, other).
   */
  errorText?: (error: RunError) => string | null
  failureLine: (failure: Failure) => RunLine
  /**
   * Rows that will not be sent: the count (of rows) and the lines. They go into the collapsed list on the final screen
   * and into the report.
   */
  skipped: { count: number; lines: RunLine[] }
  /** The report CSV (`reportCsv` in import/report.ts), built from the failures passed in. */
  report: (failures: Failure[]) => string
  /** Sending starts: the surface locks the sections above and freezes the destination. Called before `run`. */
  onStart: () => void
  /** Stopped because consent is needed: get consent again with the console's account. true on success. */
  onReconnect: () => Promise<boolean>
  /** Start from the beginning (another file). */
  onReset: () => void
}) {
  const t = useMessages()
  const shared = t.importDialog
  const [view, setView] = useState<RunView<Item, Failure>>({ phase: 'ready' })
  const abortRef = useRef<AbortController | null>(null)
  // INFO: the number at the moment of sending, which is the denominator of the progress bar. "Resume" keeps the same
  // denominator.
  const sentRef = useRef<{ total: number } | null>(null)
  // Re-entry guard: start and resume are not accepted again while sending (the state only changes on the next render).
  const isSendingRef = useRef(false)
  const total = sentRef.current?.total ?? items.length
  const isRunning = view.phase === 'running'

  useEffect(() => {
    setImportDialogRunning(isRunning)

    if (!isRunning) {
      return
    }

    // Ask when the tab is closed or refreshed while sending: batches already sent go in, the rest are not sent.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }

    window.addEventListener('beforeunload', onBeforeUnload)

    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [isRunning])

  // Stop on unmount, so that no writes go on without a screen (see the header comment).
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      setImportDialogRunning(false)
    }
  }, [])

  const send = useCallback(
    async (list: Item[], before: { written: number; failures: Failure[] }) => {
      const sent = sentRef.current

      if (!sent || isSendingRef.current) {
        return
      }

      isSendingRef.current = true

      const controller = new AbortController()
      abortRef.current = controller
      setView({ phase: 'running', written: before.written, failed: before.failures.length, cancelling: false })

      try {
        const result = await run(list, {
          signal: controller.signal,
          onProgress: (progress) =>
            setView((current) =>
              current.phase === 'running'
                ? {
                    ...current,
                    written: before.written + progress.written,
                    failed: before.failures.length + progress.failed,
                  }
                : current,
            ),
        })

        setView({
          phase: 'ended',
          state: result.state,
          written: before.written + result.written,
          failures: [...before.failures, ...result.failures],
          remaining: result.remaining,
          error: result.error,
        })
      } catch (e) {
        // `run` is contracted not to throw. If it throws anyway, treat it as if nothing was sent and keep the remaining
        // items.
        console.log(e)
        setView({
          phase: 'ended',
          state: 'stopped',
          written: before.written,
          failures: before.failures,
          remaining: list,
          error: { code: 'EXTENSION_ERROR', detail: e instanceof Error ? e.message : String(e) },
        })
      } finally {
        abortRef.current = null
        isSendingRef.current = false
      }
    },
    [run],
  )

  // Close when everything was written without a failure (see the header comment). The effect above turns "sending" off
  // first in the same commit, which `finishImportDialog` needs in order to accept the call.
  const doneText =
    view.phase === 'ended' && view.state === 'done' && view.failures.length === 0 ? texts.doneToast(view.written) : null

  useEffect(() => {
    if (doneText !== null) {
      finishImportDialog(doneText)
    }
  }, [doneText])

  const canStart = view.phase === 'ready' && blocked === null && items.length > 0

  const start = (event: { nativeEvent: Event }) => {
    if (!isUserGesture(event) || !canStart || isSendingRef.current) {
      return
    }

    sentRef.current = { total: items.length }
    onStart()
    send(items, { written: 0, failures: [] }).catch((e) => console.log(e))
  }

  // Resume, by the route of that moment (see the header comment). Disabled if it cannot start right now (`blocked`).
  const resume = (event: { nativeEvent: Event }, ended: Extract<RunView<Item, Failure>, { phase: 'ended' }>) => {
    if (!isUserGesture(event) || sentRef.current === null || blocked !== null || isSendingRef.current) {
      return
    }

    send(ended.remaining, { written: ended.written, failures: ended.failures }).catch((e) => console.log(e))
  }

  const errorMessage = (error: RunError): string => {
    const own = errorText?.(error)

    if (own) {
      return own
    }

    switch (error.code) {
      case GOOGLE_API_ERRORS.consentRequired:
      case 'UNAUTHENTICATED':
        return shared.runErrors.consent
      case GOOGLE_API_ERRORS.unavailable:
        return shared.unavailable
      default:
        return shared.runErrors.other(error.detail ? `${error.code}: ${error.detail}` : error.code)
    }
  }

  return (
    <section className="import-section" aria-labelledby="import-run">
      <h3 id="import-run" className="import-section-title">
        <span className="import-step">{step}</span>
        {shared.runTitle}
      </h3>

      {view.phase === 'ready' ? (
        <>
          {summary}
          {blocked}
          {notes}

          <div className="import-actions">
            <button type="button" className="primary" disabled={!canStart} onClick={start}>
              {texts.start(items.length)}
            </button>
          </div>
        </>
      ) : view.phase === 'running' ? (
        <>
          <Progress written={view.written} failed={view.failed} total={total} />
          <div className="import-actions">
            <button
              type="button"
              className="secondary"
              disabled={view.cancelling}
              onClick={() => {
                setView((current) => (current.phase === 'running' ? { ...current, cancelling: true } : current))
                abortRef.current?.abort()
              }}
            >
              {view.cancelling ? shared.stopping : shared.stop}
            </button>
          </div>
        </>
      ) : (
        <>
          <Progress written={view.written} failed={view.failures.length} total={total} />

          <EndStatus view={view} texts={texts} />

          {view.error ? <ErrorRow text={errorMessage(view.error)} /> : null}
          {view.remaining.length > 0 ? blocked : null}
          {view.written > 0 ? doneNote : null}

          <div className="import-actions">
            {view.error?.code === GOOGLE_API_ERRORS.consentRequired && blocked === null ? (
              <button
                type="button"
                className="secondary"
                onClick={(event) => {
                  if (isUserGesture(event)) {
                    onReconnect().catch((e) => console.log(e))
                  }
                }}
              >
                {shared.allowAccess}
              </button>
            ) : null}
            {view.remaining.length > 0 ? (
              <button
                type="button"
                className="primary"
                disabled={blocked !== null}
                onClick={(event) => {
                  resume(event, view)
                }}
              >
                {shared.resume(view.remaining.length)}
              </button>
            ) : null}
            {view.failures.length > 0 || skipped.count > 0 ? (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  downloadReport(report(view.failures))
                }}
              >
                {shared.downloadReport}
              </button>
            ) : null}
            <button type="button" className="text-button" onClick={onReset}>
              {shared.another}
            </button>
          </div>

          {view.failures.length > 0 ? (
            <div className="import-problems">
              <h4 className="import-subtitle bad">{texts.failedTitle(view.failures.length)}</h4>
              <ul>
                {view.failures.slice(0, LIST_LIMIT).map((failure) => {
                  const line = failureLine(failure)

                  return <li key={line.key}>{line.text}</li>
                })}
              </ul>
              {view.failures.length > LIST_LIMIT ? (
                <p className="note">{shared.moreInReport(view.failures.length - LIST_LIMIT)}</p>
              ) : null}
            </div>
          ) : null}

          {skipped.count > 0 ? (
            <details className="import-skipped">
              <summary>{shared.skippedRows(skipped.count)}</summary>
              <ul>
                {skipped.lines.slice(0, LIST_LIMIT).map((line) => (
                  <li key={line.key}>{line.text}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </section>
  )
}

/**
 * The last section before any data is read: the same number and name, one line about what comes here, and a disabled
 * import button (2026-10-20: shows from the start that there are steps 1, 2 and 3). Once data is read, the surface
 * draws RunSection in this place. `children` are the confirmation lines that are visible even before reading
 * (destination and account; since 2026-10-23 it is always visible which account writes to which collection).
 */
export function RunPendingSection({ step, children }: { step: number; children?: ReactNode }) {
  const t = useMessages()
  const shared = t.importDialog

  return (
    <PendingSection id="import-run-pending" step={step} title={shared.runTitle} note={shared.runPending}>
      {children}
      <div className="import-actions">
        <button type="button" className="primary" disabled>
          {shared.runTitle}
        </button>
      </div>
    </PendingSection>
  )
}

/**
 * The status line of the final screen. **It is not green (`done`) if there is even one failure** (observed 2026-10-13:
 * sending the same file again gave `0 written · 3 failed` together with a green "Import finished."). If everything was
 * sent but 0 were written, it is `failed` (danger color) with "Nothing was imported"; if some were written, it is
 * `partial` (no color) with "Import finished, but N failed". The number only counts failures (what Google rejected):
 * rows that were not sent (`skipped`) are not failures. Stopped runs (`cancelled`, `stopped`) are unchanged.
 */
function EndStatus<Item, Failure>({
  view,
  texts,
}: {
  view: Extract<RunView<Item, Failure>, { phase: 'ended' }>
  texts: RunTexts
}) {
  const t = useMessages()
  const shared = t.importDialog
  const failed = view.failures.length
  const kind = view.state !== 'done' ? view.state : failed === 0 ? 'done' : view.written === 0 ? 'failed' : 'partial'
  const text =
    kind === 'done'
      ? shared.done
      : kind === 'failed'
        ? shared.doneNone(failed)
        : kind === 'partial'
          ? shared.doneWithFailures(failed)
          : kind === 'cancelled'
            ? texts.cancelled(view.remaining.length)
            : texts.stopped(view.remaining.length)

  return (
    <p className={`import-status ${kind}`} role="status">
      {text}
    </p>
  )
}

function Progress({ written, failed, total }: { written: number; failed: number; total: number }) {
  const t = useMessages()
  const texts = t.importDialog
  const done = written + failed

  return (
    <div className="import-progress">
      <progress max={total} value={done} aria-label={texts.progressLabel} />
      <p className="import-progress-text">
        <span>{texts.progress(done, total)}</span>
        <span className="good">{texts.written(written)}</span>
        {failed > 0 ? <span className="bad">{texts.failed(failed)}</span> : null}
      </p>
    </div>
  )
}
