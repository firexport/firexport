import { readPanelDocumentPaths } from '../panelDoc'
import {
  cancelAddDocumentDialog,
  consoleRowsOf,
  consoleSnackBars,
  fillAddDocumentDialog,
  hideAddDocumentDialog,
  isConsoleUiOpen,
  newSnackBarText,
  openAddDocumentDialog,
  readDocumentIdError,
  saveAddDocumentDialog,
} from './console'
import type { IdCheckWatch } from './console'
import type { RestValue } from './fields'
import type { PlannedWrite } from './plan'
import type { RunResult, WriteFailure } from './run'

// The run of an import without a Google account (2026-10-23). For each write it opens the console's 'Add document'
// dialog, fills it in and clicks Save (console.ts), and **waits until that document exists.** The result has the same
// shape as the run with a Google account (`runImport` in run.ts), so the run section (import/RunSection.tsx) does not
// know which path it is.
//
// One document takes about 1 second (measured: 0.5 seconds of debounce for the ID check + 0.2 seconds for the check +
// 0.1 seconds for the save + the move to the new document). So this path takes **only a small number**
// (`CONSOLE_IMPORT_LIMIT` in FirestoreImport.tsx). It goes one at a time, in order: the console has only one dialog at
// a time.
//
// One document can end in four ways.
// - **Created**: the console opens the new document (the URL changes to it, measured, after the 200 of the `PATCH`). If
//   the URL differs from the one before the save and points at that document, it was created. Our cache (store.ts, the
//   same Listen) is not consulted: the import modules do not reach the bridge receivers (test/import.bridge.test.ts).
//   So whether the values the console wrote equal the plan is not checked (unlike the document edit; that the console
//   accepted the text exactly is checked while filling in, `setText` in edit/console.ts).
// - **Already exists**: the console's ID check showed text below the ID field. We do not click Save, close with Cancel,
//   and that row fails with `ALREADY_EXISTS` (the same outcome as create-only on the Google account path). It goes on
//   to the next document.
// - **The console could not create it**: a new snack bar after the save. The dialog has already closed. That document
//   was not written (the server rejected it). It stops and leaves that document and the rest. The console does not say
//   why (it is always the same text), and the next document may well fail the same way (permission, quota).
// - **Unknown**: nothing happens in time. It stops and leaves that document and the rest. The document may have been
//   written, but continuing and doing it again **does not write twice**: this path only creates, and if the document
//   exists the console disables Save (second case above).
//
// A failure before the click on Save (the panel is gone, the user has a console dialog open, a field was not found, the
// ID check was not seen) did not write that document, so it stops and leaves that document and the rest, to be done
// again when continuing. A stop (`signal`) is checked only between documents.

/**
 * The longest wait for the document to show up after a save. Measured 0.25 seconds; this leaves plenty of room for a
 * slow network (the same as the limit per operation in the document edit).
 */
export const CONSOLE_SAVE_TIMEOUT_MS = 20_000
/** The longest wait for the ID check. Measured 0.7 seconds (0.5 seconds of debounce + two requests). */
export const CONSOLE_ID_CHECK_TIMEOUT_MS = 15_000
/** The gap given to the console to draw the text of the ID field after the response of the check has finished. */
const SETTLE_MS = 50
/**
 * The longest wait for a closed dialog to leave the DOM. A canceled dialog remains as a `mat-dialog-container` while it
 * closes (measured about 0.15 seconds). Trying to open the next document in that time took it for a dialog the user had
 * opened, and the run stopped (found in the real console on 2026-10-23).
 */
export const CONSOLE_DIALOG_CLOSE_TIMEOUT_MS = 3_000
const POLL_MS = 50

/**
 * The code for why it stopped. `CONSOLE_NO_PANEL`: the collection is not on the screen. `CONSOLE_BUSY`: the user has a
 * console dialog or form open. `CONSOLE_DRIVER`: the dialog could not be opened or filled in (`detail` says where).
 * `CONSOLE_ID_CHECK`: the end of the console's ID check was not seen. `CONSOLE_WRITE_FAILED`: the console could not
 * create it (`detail` is the text of the snack bar). `CONSOLE_TIMEOUT`: the document did not show up in time.
 */
export const CONSOLE_RUN_ERRORS = {
  noPanel: 'CONSOLE_NO_PANEL',
  busy: 'CONSOLE_BUSY',
  driver: 'CONSOLE_DRIVER',
  idCheck: 'CONSOLE_ID_CHECK',
  writeFailed: 'CONSOLE_WRITE_FAILED',
  timeout: 'CONSOLE_TIMEOUT',
} as const

/**
 * The failure code of the row: the console did not accept the ID (`ALREADY_EXISTS`), or Save was disabled (the console
 * did not accept a value).
 */
export const CONSOLE_FAILURES = {
  exists: 'ALREADY_EXISTS',
  rejected: 'CONSOLE_REJECTED',
} as const

export type ConsoleRunOptions = {
  /** The collection to write to (a path relative to `documents`). Compared with the parent path of the dialog. */
  collectionPath: string
  /** `projects/{p}/databases/{db}`, for document names and references. */
  databasePrefix: string
  /** The panel of that collection now; null if it is gone from the screen (`findPanelShowing` in panelDoc.ts). */
  findCollectionPanel: () => HTMLElement | null
  /** The console's URL now (`consoleHref` in consoleLocation.ts). */
  readHref: () => string
  /** Starts watching the ID check (`watchIdCheck` in console.ts; a fake in tests). */
  watchIdCheck: () => IdCheckWatch
  signal: AbortSignal
  onProgress: (progress: { written: number; failed: number }) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export async function runConsoleImport(writes: PlannedWrite[], options: ConsoleRunOptions): Promise<RunResult> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const failures: WriteFailure[] = []
  let written = 0
  const restore = hideAddDocumentDialog()

  const result = (state: RunResult['state'], index: number, error: RunResult['error'] = null): RunResult => ({
    state,
    written,
    failures,
    remaining: writes.slice(index),
    error,
  })

  // Until the dialog leaves the DOM: it is still there while closing (`CONSOLE_DIALOG_CLOSE_TIMEOUT_MS` above).
  const closed = async (dialog: HTMLElement): Promise<boolean> => {
    const deadline = now() + CONSOLE_DIALOG_CLOSE_TIMEOUT_MS

    while (dialog.isConnected && now() < deadline) {
      await sleep(POLL_MS)
    }

    return !dialog.isConnected
  }

  // Closes it with Cancel and waits until it is gone.
  const cancel = (dialog: HTMLElement): Promise<boolean> => {
    cancelAddDocumentDialog(dialog)
    return closed(dialog)
  }

  try {
    for (const [index, write] of writes.entries()) {
      if (options.signal.aborted) {
        return result('cancelled', index)
      }

      const panel = options.findCollectionPanel()

      if (panel === null) {
        return result('stopped', index, { code: CONSOLE_RUN_ERRORS.noPanel, detail: '' })
      }

      if (isConsoleUiOpen()) {
        return result('stopped', index, { code: CONSOLE_RUN_ERRORS.busy, detail: '' })
      }

      const update = write.write.update as { name: string; fields: { [name: string]: RestValue } }
      const opened = openAddDocumentDialog(panel, options.collectionPath)

      if (!opened.ok) {
        return result('stopped', index, {
          code: CONSOLE_RUN_ERRORS.driver,
          detail: opened.step ? `${opened.failure} ${opened.step}` : opened.failure,
        })
      }

      const dialog = opened.dialog
      // INFO: Start watching **before** typing: the check's `:commit` comes after that.
      const watch = options.watchIdCheck()
      const filled = fillAddDocumentDialog(dialog, write.id, consoleRowsOf(update.fields, options.databasePrefix))

      if (!filled.ok) {
        watch.stop()
        await cancel(dialog)
        return result('stopped', index, {
          code: CONSOLE_RUN_ERRORS.driver,
          detail: filled.step ? `${filled.failure} ${filled.step}` : filled.failure,
        })
      }

      const checkDeadline = now() + CONSOLE_ID_CHECK_TIMEOUT_MS

      while (!watch.finished() && now() < checkDeadline) {
        await sleep(POLL_MS)
      }

      const checked = watch.finished()

      watch.stop()

      if (!checked) {
        await cancel(dialog)
        return result('stopped', index, { code: CONSOLE_RUN_ERRORS.idCheck, detail: '' })
      }

      await sleep(SETTLE_MS)

      const idError = readDocumentIdError(dialog)

      if (idError !== null) {
        failures.push({ row: write.row, id: write.id, code: CONSOLE_FAILURES.exists, message: idError })
        options.onProgress({ written, failed: failures.length })

        // If it does not go away the next document cannot be opened, so stop (this row has already been counted as a
        // failure).
        if (!(await cancel(dialog))) {
          return result('stopped', index + 1, { code: CONSOLE_RUN_ERRORS.driver, detail: 'cancel' })
        }

        continue
      }

      const hrefBefore = options.readHref()
      const path = `${options.collectionPath}/${write.id}`
      const snackBars = consoleSnackBars()

      if (!saveAddDocumentDialog(dialog)) {
        failures.push({ row: write.row, id: write.id, code: CONSOLE_FAILURES.rejected, message: '' })
        options.onProgress({ written, failed: failures.length })

        if (!(await cancel(dialog))) {
          return result('stopped', index + 1, { code: CONSOLE_RUN_ERRORS.driver, detail: 'cancel' })
        }

        continue
      }

      const saveDeadline = now() + CONSOLE_SAVE_TIMEOUT_MS
      let outcome: 'created' | 'failed' | 'timeout' = 'timeout'
      let snackText: string | null = null

      while (now() < saveDeadline) {
        await sleep(POLL_MS)

        const href = options.readHref()

        if (href !== hrefBefore && lastDocumentPath(href) === path) {
          outcome = 'created'
          break
        }

        snackText = newSnackBarText(snackBars)

        if (snackText !== null) {
          outcome = 'failed'
          break
        }
      }

      if (outcome === 'failed') {
        return result('stopped', index, { code: CONSOLE_RUN_ERRORS.writeFailed, detail: snackText ?? '' })
      }

      if (outcome === 'timeout') {
        // INFO: If the dialog is still open (the console did not accept the save), close it so that it can be opened
        // again later.
        if (dialog.isConnected) {
          await cancel(dialog)
        }

        return result('stopped', index, { code: CONSOLE_RUN_ERRORS.timeout, detail: '' })
      }

      written += 1
      options.onProgress({ written, failed: failures.length })

      // If the document was created, the dialog has already closed (measured: 0.1 seconds after the save). Wait for it
      // to go away anyway, so that the next document does not take it for the user's dialog.
      if (!(await closed(dialog))) {
        return result('stopped', index + 1, { code: CONSOLE_RUN_ERRORS.driver, detail: 'close' })
      }
    }

    return result('done', writes.length)
  } finally {
    restore()
  }
}

/** The path of the deepest document the console URL has open (`users/u1`); null if no document is open. */
export function lastDocumentPath(href: string): string | null {
  try {
    return readPanelDocumentPaths(new URL(href)).at(-1)?.path ?? null
  } catch {
    return null
  }
}
