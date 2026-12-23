import { fillFieldGroup, hideConsoleForms, setText } from '../edit/console'
import type { DriverResult } from '../edit/console'
import { editTreeOf, localTimestampMs, localTimestampParts, timestampMs } from '../edit/model'
import type { EditNode } from '../edit/model'
import type { ValueObj } from '../value'
import type { RestValue } from './fields'

// Imports without a Google account: **it clicks through the console's 'Add document' dialog for the user**
// (2026-10-23). A modest number of documents can be imported without connecting an account, which spares the user the
// authorization. It is of the same nature as editing a whole document at once (firestore/edit/console.ts): it clicks
// the console's UI in the console's session, so it is not a new way to write. All selectors and the order were measured
// on the same day (Korean, dark, Chrome 155, `fx_edit_probe` in `firexport-test`).
//
// - 'Add document' is `f7e-panel-add-data-button[data-test-id="add-document-button"] button` of the collection panel
//   (the very row the import icon is attached to). After a click, **within one task**, `f7e-add-docuemnt-data-dialog`
//   (the console's own spelling) appears inside a `mat-dialog-container`. `.f7e-add-data-path` in its header states the
//   parent path (`/fx_edit_probe`); if it is the dialog of some other collection, we do not click.
// - The document ID is `input[name$=".documentId"]` in `fire-input-container[data-test-id="document-id"]`, and the
//   group of top-level field rows is `f7e-document-editor > f7e-unified-document-field-editor`. It has the same shape
//   as the map child rows of the document edit form, so the same filling code (`fillFieldGroup`) is used. At first
//   there is one empty string row (it is removed before starting). Save is `button.add-data-save-button`, Cancel is
//   `button.add-data-close-button`.
// - **The console checks whether the document exists each time the ID is typed.** About 0.5 seconds later it sends
//   `documents:batchGet` (1 read) and `documents:commit` (`verify` + `currentDocument.exists: false`), and if the
//   document exists it shows a `fire-input-error` below the ID field (saying that another document in this collection
//   already uses the ID) and disables Save. **For an ID that does not exist, nothing at all changes in the DOM**
//   (measured with a MutationObserver). But **Save is a `PATCH` without a precondition**: clicking it before the check
//   has finished overwrites an existing document (Save is enabled in the meantime, measured). So we watch for the end
//   of the check's `:commit` through resource timing (`PerformanceObserver`) and only then read the error of the ID
//   field (`watchIdCheck`). If we cannot see it, we do not click.
// - After a click on Save the dialog closes about 0.1 seconds later and `PATCH …/documents/{path}` goes out (no mask,
//   no precondition). On success the console opens the new document (the URL changes to it and Listen receives it, so
//   it also enters our cache). **On failure the dialog has already closed** and a snack bar appears
//   (`mat-snack-bar-container`, saying that an error occurred while creating the document). After that the console
//   sends `listCollectionIds` for the new document (1 read).
//
// So this path can **only create**: replacing and merging are not possible with this dialog (for an ID that exists the
// console disables Save). Values too are limited to what the console's fields accept (`consoleValueProblem`).

/** The 'Add document' button inside the collection panel (the same row as the anchor of the import icon). */
const ADD_DOCUMENT_BUTTON = ':scope > f7e-panel-add-data-button[data-test-id="add-document-button"] button'
/** The body of the 'Add document' dialog, in the console's own spelling (`docuemnt`). */
const ADD_DOCUMENT_DIALOG = 'f7e-add-docuemnt-data-dialog'
const DIALOG_CONTAINER = 'mat-dialog-container'
const DIALOG_PATH = '.f7e-add-data-path'
const DOCUMENT_ID = 'fire-input-container[data-test-id="document-id"]'
const DOCUMENT_ID_INPUT = `${DOCUMENT_ID} input[name$=".documentId"]`
const DOCUMENT_ID_ERROR = `${DOCUMENT_ID} fire-input-error`
const FIELD_GROUP = 'f7e-document-editor > f7e-unified-document-field-editor'
const SAVE_BUTTON = 'button.add-data-save-button'
const CANCEL_BUTTON = 'button.add-data-close-button'
export const CONSOLE_SNACK_BAR = 'mat-snack-bar-container'
/** A console dialog or inline edit form the user has open. If there is one, we do not click. */
const OPEN_CONSOLE_UI = `${DIALOG_CONTAINER}, .f7e-inline-editor-overlay`

/**
 * What to hide during the run: the 'Add document' dialog and its backdrop. They can appear in the top layer above our
 * dialog (the document edit form did). A synthetic `click()` reaches them even while hidden.
 */
const HIDE_SELECTORS = [`.cdk-global-overlay-wrapper:has(${ADD_DOCUMENT_DIALOG})`, '.cdk-overlay-backdrop']

/**
 * Why the console cannot write a value as is. `bytes`: there is no field for it. `precision`: a time finer than 1
 * second, or one that is ambiguous in this time zone. `number`: NaN, Infinity, -0.
 */
export type ConsoleValueReason = 'bytes' | 'precision' | 'number'

/** The first field that has a problem (its top-level name) and the reason. null if everything can be written. */
export type ConsoleValueProblem = { field: string; reason: ConsoleValueReason }

/**
 * Whether this document can be written **exactly** through the fields of the console's 'Add document'. The fields are
 * those of the document edit (header comment of edit/model.ts): there is no bytes field; a time is a date and a time to
 * the second in the browser's time zone (fractional seconds are lost, measured `.000Z`); the double field is a number
 * input, so NaN and Infinity cannot be typed and -0 becomes 0. An ambiguous time (the hour that repeats when daylight
 * saving time ends) is excluded, because turning it into date and time text and back can give a different instant.
 */
export function consoleValueProblem(fields: { [name: string]: RestValue }): ConsoleValueProblem | null {
  for (const [field, value] of Object.entries(fields)) {
    const reason = valueReason(value)

    if (reason !== null) {
      return { field, reason }
    }
  }

  return null
}

function valueReason(value: RestValue): ConsoleValueReason | null {
  if (value.bytesValue !== undefined) {
    return 'bytes'
  }

  if (value.doubleValue !== undefined) {
    const number = value.doubleValue

    return typeof number === 'number' && Number.isFinite(number) && !Object.is(number, -0) ? null : 'number'
  }

  if (typeof value.timestampValue === 'string') {
    const ms = timestampMs(value.timestampValue)
    const parts = localTimestampParts(value.timestampValue)

    return ms !== null &&
      ms % 1000 === 0 &&
      !hasFraction(value.timestampValue) &&
      parts !== null &&
      localTimestampMs(parts.date, parts.time) === ms
      ? null
      : 'precision'
  }

  const map = value.mapValue as { fields?: { [name: string]: RestValue } } | undefined

  if (map !== undefined) {
    return consoleValueProblem(map.fields ?? {})?.reason ?? null
  }

  const array = value.arrayValue as { values?: RestValue[] } | undefined

  if (array !== undefined) {
    for (const child of array.values ?? []) {
      const reason = valueReason(child)

      if (reason !== null) {
        return reason
      }
    }
  }

  return null
}

/**
 * Whether the fractional seconds have a nonzero digit. `timestampMs` reads only down to milliseconds and cannot see
 * microseconds.
 */
function hasFraction(text: string): boolean {
  const fraction = /\.(\d+)/.exec(text.slice(text.indexOf('T')))?.[1] ?? ''

  return /[1-9]/.test(fraction)
}

/**
 * Turns the fields of a document to write into rows for the console's fields. A reference is given as the path below
 * that database (the shape the console's reference field accepts).
 */
export function consoleRowsOf(fields: { [name: string]: RestValue }, databasePrefix: string): EditNode[] {
  return editTreeOf(fields as { [name: string]: ValueObj }, databasePrefix)
}

export type ConsoleDriverFailure =
  /** The panel has no 'Add document' button. */
  | 'no_button'
  /** The button was clicked but the dialog did not appear, or its shape is different. */
  | 'no_dialog'
  /** The parent path of the dialog is not the collection to write to. */
  | 'wrong_path'
  /** A field was not found, or the console did not accept the text. */
  | 'fill'

export type OpenedDialog =
  | { ok: true; dialog: HTMLElement }
  | { ok: false; failure: ConsoleDriverFailure; step?: string }

/** Whether the user has a console dialog or edit form open. */
export function isConsoleUiOpen(): boolean {
  return document.querySelector(OPEN_CONSOLE_UI) !== null
}

/**
 * Clicks 'Add document' in that collection panel and opens the dialog. **It is synchronous** (measured: it is in the
 * DOM right after the click). If the parent path is not `/${collectionPath}`, it closes the dialog with Cancel and
 * fails.
 */
export function openAddDocumentDialog(collectionPanel: HTMLElement, collectionPath: string): OpenedDialog {
  const button = collectionPanel.querySelector<HTMLButtonElement>(ADD_DOCUMENT_BUTTON)

  if (button === null) {
    return { ok: false, failure: 'no_button' }
  }

  const before = new Set(document.querySelectorAll(DIALOG_CONTAINER))

  button.click()

  const container = Array.from(document.querySelectorAll<HTMLElement>(DIALOG_CONTAINER)).find(
    (candidate) => !before.has(candidate),
  )
  const dialog = container?.querySelector<HTMLElement>(ADD_DOCUMENT_DIALOG) ?? null

  if (container === undefined || dialog === null) {
    if (container !== undefined) {
      cancelAddDocumentDialog(container)
    }

    return { ok: false, failure: 'no_dialog' }
  }

  // INFO: The console draws the path without spaces as `/a/b/c` (measured; the outer whitespace is from the Angular
  // template). Spaces inside a segment are compared as they are.
  const path = dialog.querySelector(DIALOG_PATH)?.textContent?.trim() ?? null

  if (path !== `/${collectionPath}`.trim()) {
    cancelAddDocumentDialog(container)
    return { ok: false, failure: 'wrong_path', step: path === null ? 'no path' : 'path' }
  }

  return { ok: true, dialog: container }
}

/**
 * Fills in the document ID and the fields. **It is synchronous.** On failure Save has not been clicked; the caller
 * closes the dialog with Cancel.
 */
export function fillAddDocumentDialog(dialog: HTMLElement, id: string, rows: EditNode[]): DriverResult {
  const idInput = dialog.querySelector<HTMLInputElement>(DOCUMENT_ID_INPUT)
  const group = dialog.querySelector<HTMLElement>(FIELD_GROUP)

  if (idInput === null || group === null) {
    return { ok: false, failure: 'no_input', step: idInput === null ? 'document id' : 'fields' }
  }

  if (!setText(idInput, id)) {
    return { ok: false, failure: 'input_rejected', step: 'document id' }
  }

  return fillFieldGroup(group, 'map', rows)
}

/**
 * The text the console shows below the ID field: an ID that already exists (or one the console does not accept).
 * Otherwise null.
 */
export function readDocumentIdError(dialog: HTMLElement): string | null {
  const text = dialog.querySelector(DOCUMENT_ID_ERROR)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

  return text === '' ? null : text
}

/** Clicks Save. If it is disabled (the console did not accept a value), it does not click and returns false. */
export function saveAddDocumentDialog(dialog: HTMLElement): boolean {
  const save = dialog.querySelector<HTMLButtonElement>(SAVE_BUTTON)

  if (save === null || save.disabled) {
    return false
  }

  save.click()
  return true
}

export function cancelAddDocumentDialog(dialog: HTMLElement): void {
  dialog.querySelector<HTMLButtonElement>(CANCEL_BUTTON)?.click()
}

/** The snack bars visible now. A new one after a save means failure. */
export function consoleSnackBars(): Set<Element> {
  return new Set(document.querySelectorAll(CONSOLE_SNACK_BAR))
}

/** The text of a snack bar that newly appeared, or null. */
export function newSnackBarText(before: Set<Element>): string | null {
  for (const bar of document.querySelectorAll<HTMLElement>(CONSOLE_SNACK_BAR)) {
    if (!before.has(bar)) {
      return (bar.textContent ?? '').replace(/\s+/g, ' ').trim()
    }
  }

  return null
}

/** Hides the 'Add document' dialog and the lists of options during the run; the returned function undoes it. */
export function hideAddDocumentDialog(): () => void {
  return hideConsoleForms(HIDE_SELECTORS)
}

/**
 * One watch for whether the ID check has finished. Create it **before** typing. If `finished` is true, the `:commit`
 * response of a check that began after that has finished.
 */
export type IdCheckWatch = { finished: () => boolean; stop: () => void }

/**
 * Watches through resource timing whether the console's ID check (the verify of `documents:commit`) has finished (see
 * the header comment). An entry is created only when the response has finished. The only `:commit` after the watch
 * begins is that check, since no other write is clicked during the run. Without `PerformanceObserver` it is always
 * false (the run stops without clicking).
 */
export function watchIdCheck(): IdCheckWatch {
  let seen = false
  let observer: PerformanceObserver | null = null

  try {
    observer = new PerformanceObserver((list) => {
      if (list.getEntries().some((entry) => isIdCheckRequest(entry.name))) {
        seen = true
      }
    })
    observer.observe({ type: 'resource' })
  } catch (e) {
    console.log(e)
    observer = null
  }

  return {
    finished: () => seen,
    stop: () => observer?.disconnect(),
  }
}

/** Whether this is a request to Firestore's `…/databases/{db}/documents:commit`. */
export function isIdCheckRequest(url: string): boolean {
  try {
    const { pathname } = new URL(url)

    return pathname.includes('/databases/') && pathname.endsWith('/documents:commit')
  } catch {
    return false
  }
}
