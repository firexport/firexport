import { childFieldNodes, fieldNodeKey, rootFieldNodes } from '../panelDoc'
import { fullTime, referenceSegments } from './model'
import type { ConsoleKind, EditOp, EditValue, FieldPath } from './model'

// The part of editing a whole document at once (2026-10-14) that **clicks the console's own field editing UI for the
// user**. All selectors and the order were measured on 2026-10-14 (Korean, dark, Chrome 155, `fx_edit_probe/p1`).
//
// **One operation finishes synchronously within one task.** When the edit button's `click()` returns, the form is
// already in the DOM; right after the type trigger is clicked the list of options is there; right after an option is
// clicked the value field of that type is there; and right after a child row's 'Add field' or ⊖ is clicked that row is
// there or gone (Angular redraws right at the end of the event handler). So nothing here waits. Whether the write
// finished after the click is watched by run.ts, through the cache and the screen.
//
// - Values go in through the `input` event (an Angular form). For type and boolean, `click()` the trigger of the
//   `mat-select` and then `click()` the `mat-option` in the overlay.
// - The selectors are classes, `data-test-id` and `name`. The aria-labels and button texts differ per language (such as
//   those of the button that edits `f_bool`, and of Update). The text of the boolean options is translated too (true
//   and false), so they are picked by **order** (0 is true).
// - Deleting clicks the trash icon **with Shift held down**, as the console's confirmation dialog explains (it says to
//   click with Shift held down to delete a field without confirmation). Synthetic events also deleted without the
//   dialog (measured). If the dialog opens anyway, its delete button is clicked.
// - It works even while our dialog is open through `showModal()` and the console is inert (measured: inert does not
//   block a synthetic `click()`).

const FIELD_ADD_BUTTON = 'f7e-panel-add-data-button[data-test-id="add-field-button"] button'
const NODE_BUTTONS = ':scope > .database-node-click-target .database-buttons'
const EDIT_BUTTON = `${NODE_BUTTONS} button.edit-button`
const ADD_CHILD_BUTTON = `${NODE_BUTTONS} button.add-button`
const DELETE_BUTTON = `${NODE_BUTTONS} button.delete-button`

/** The console's inline edit form: a card in the cdk overlay, not inside the node. */
export const CONSOLE_FORM = '.f7e-inline-editor-overlay'
const FORM_ROOT_ROW = 'form > f7e-unified-document-field-editor > .f7e-field-editor-item'
const UPDATE_BUTTON = '.f7e-update-button'
const ADD_BUTTON = '.f7e-add-button'
const CANCEL_BUTTON = '.f7e-close-button'

// One row of the form (`.f7e-field-editor-item`): its own fields (`f7e-unified-field-editor`) and, for a map or array,
// the group of child rows that is their sibling.
const ROW_EDITOR = ':scope > f7e-unified-field-editor'
const ROW_NAME = ':scope > .single-row-input input[name$=".fieldId"]'
const ROW_TYPE = ':scope > .single-row-input > .f7e-type-input mat-select'
const ROW_CHILDREN = ':scope > f7e-unified-document-field-editor'
const CHILD_ROWS = ':scope > .f7e-field-editor-item'
const CHILD_ADD = ':scope > .add-field-button-wrapper > button.add-field-button'
const ROW_REMOVE = ':scope > f7e-unified-field-editor > .single-row-input > button.remove-field-button'

const TYPE_OPTIONS = 'f7e-type-options'
const BOOLEAN_OPTIONS = 'f7e-boolean-options'

/** What the console draws between writes. Hidden during the run (it appears in the top layer **above** our dialog). */
const HIDE_STYLE_ID = 'firexport-doc-edit-hide'
const HIDE_CSS = `${CONSOLE_FORM}, .${TYPE_OPTIONS}, .${BOOLEAN_OPTIONS} { visibility: hidden !important; }`

export type DriverFailure =
  /** The field panel has no node at that path. */
  | 'no_node'
  /** The node does not have that button (such as edit on a map, an array or bytes). */
  | 'no_button'
  /** The button was clicked but the form did not appear. */
  | 'no_form'
  /** A field or option of the form was not found. */
  | 'no_input'
  /** The field did not accept the text (a number field cleared it, a date could not be read). */
  | 'input_rejected'
  /** The console's edit form is already open: the user opened it. */
  | 'form_open'
  /** Update or Add in the form is disabled: the console did not accept the value. */
  | 'submit_disabled'
  /** The console cannot write bytes. */
  | 'bytes'

/**
 * On failure `step` says where it stopped (such as `type:int64` or `input:.integerValue`). It goes as is to the user's
 * screen and the console log (no value is included).
 */
export type DriverResult = { ok: true; form: HTMLElement | null } | { ok: false; failure: DriverFailure; step?: string }

/**
 * The node at that path in the field panel. The key of an array element is the index as text (the console draws `0`,
 * `1`).
 */
export function findFieldNode(fieldsPanel: HTMLElement, path: FieldPath): HTMLElement | null {
  let nodes = rootFieldNodes(fieldsPanel)
  let found: HTMLElement | null = null

  for (const segment of path) {
    found = nodes.find((node) => fieldNodeKey(node) === segment) ?? null

    if (found === null) {
      return null
    }

    nodes = childFieldNodes(found)
  }

  return found
}

/**
 * The number of children of that map or array node; null if there is no node. For the top level (`[]`), the number of
 * top-level fields.
 */
export function countChildNodes(fieldsPanel: HTMLElement, path: FieldPath): number | null {
  if (path.length === 0) {
    return rootFieldNodes(fieldsPanel).length
  }

  const node = findFieldNode(fieldsPanel, path)

  return node === null ? null : childFieldNodes(node).length
}

/** The console's edit form that is open, or null. */
export function openConsoleForm(): HTMLElement | null {
  const forms = document.querySelectorAll<HTMLElement>(CONSOLE_FORM)

  return forms[forms.length - 1] ?? null
}

/**
 * Clicks through one operation: opens the form, fills it in, up to Update or Add (a delete is one Shift click). **It is
 * synchronous.** On success it returns that form (null for a delete). The form stays open until the request finishes
 * (measured), and on failure the console's warning appears in it (run.ts watches for that). If it fails before the
 * final click, the form it opened is closed with Cancel.
 */
export function performOp(fieldsPanel: HTMLElement, op: EditOp): DriverResult {
  if (openConsoleForm() !== null) {
    return { ok: false, failure: 'form_open' }
  }

  if (op.type === 'delete') {
    return deleteNode(fieldsPanel, op.path)
  }

  let opener: HTMLButtonElement | null

  if (op.type === 'edit') {
    const node = findFieldNode(fieldsPanel, op.path)

    if (node === null) {
      return { ok: false, failure: 'no_node', step: 'edit' }
    }

    opener = node.querySelector<HTMLButtonElement>(EDIT_BUTTON)
  } else if (op.parent.length === 0) {
    opener = fieldsPanel.querySelector<HTMLButtonElement>(FIELD_ADD_BUTTON)
  } else {
    const node = findFieldNode(fieldsPanel, op.parent)

    if (node === null) {
      return { ok: false, failure: 'no_node', step: 'add' }
    }

    opener = node.querySelector<HTMLButtonElement>(ADD_CHILD_BUTTON)
  }

  if (opener === null) {
    return { ok: false, failure: 'no_button', step: op.type }
  }

  opener.click()

  const form = openConsoleForm()
  const row = form?.querySelector<HTMLElement>(FORM_ROOT_ROW) ?? null

  if (form === null || row === null) {
    if (form !== null) {
      cancelConsoleForm(form)
    }

    return { ok: false, failure: 'no_form', step: form === null ? 'overlay' : 'row' }
  }

  const filled = fillRow(row, op.value, op.type === 'add' ? op.name : null)

  if (!filled.ok) {
    cancelConsoleForm(form)
    return filled
  }

  const submit = form.querySelector<HTMLButtonElement>(op.type === 'edit' ? UPDATE_BUTTON : ADD_BUTTON)

  if (submit === null || submit.disabled) {
    cancelConsoleForm(form)
    return { ok: false, failure: submit === null ? 'no_input' : 'submit_disabled', step: 'submit' }
  }

  submit.click()

  return { ok: true, form }
}

function deleteNode(fieldsPanel: HTMLElement, path: FieldPath): DriverResult {
  const button = findFieldNode(fieldsPanel, path)?.querySelector<HTMLButtonElement>(DELETE_BUTTON) ?? null

  if (button === null) {
    return { ok: false, failure: path.length === 0 ? 'no_button' : 'no_node', step: 'delete' }
  }

  const dialogsBefore = new Set(document.querySelectorAll('mat-dialog-container'))

  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))

  // INFO: If the console did not see Shift, the 'Delete data' confirmation dialog opens (measured: Cancel and Delete,
  // with Delete raised). We caused that dialog, so we click its Delete.
  const dialog = Array.from(document.querySelectorAll<HTMLElement>('mat-dialog-container')).find(
    (candidate) => !dialogsBefore.has(candidate),
  )

  if (dialog !== undefined) {
    const confirm = dialog.querySelector<HTMLButtonElement>('button.mdc-button--raised')

    if (confirm === null) {
      return { ok: false, failure: 'no_input', step: 'delete confirm' }
    }

    confirm.click()
  }

  return { ok: true, form: null }
}

/**
 * Fills one row of the form: the name (only for a new map row or a top-level row), the type, the value. For a map or
 * array it removes the child rows the console put there, and adds and fills one row per child with 'Add field'.
 */
function fillRow(row: HTMLElement, value: EditValue, name: string | null): DriverResult {
  const editor = row.querySelector<HTMLElement>(ROW_EDITOR)

  if (editor === null) {
    return { ok: false, failure: 'no_input', step: 'row editor' }
  }

  if (name !== null) {
    const nameInput = editor.querySelector<HTMLInputElement>(ROW_NAME)

    if (nameInput === null || nameInput.disabled) {
      return { ok: false, failure: 'no_input', step: 'name' }
    }

    if (!setText(nameInput, name)) {
      return { ok: false, failure: 'input_rejected', step: 'name' }
    }
  }

  if (value.kind === 'bytes') {
    return { ok: false, failure: 'bytes' }
  }

  const typeSelect = editor.querySelector<HTMLElement>(ROW_TYPE)

  if (typeSelect === null || !selectType(typeSelect, value.kind)) {
    return { ok: false, failure: 'no_input', step: `type:${value.kind}` }
  }

  return fillValue(row, value)
}

/**
 * The value fields of the row **after** its type was picked. They are looked up again from the row: changing the type
 * can redraw the row's editor (an element held from before can be a detached one).
 */
function fillValue(row: HTMLElement, value: Exclude<EditValue, { kind: 'bytes' }>): DriverResult {
  const editor = row.querySelector<HTMLElement>(ROW_EDITOR)

  if (editor === null) {
    return { ok: false, failure: 'no_input', step: 'row editor after type' }
  }

  switch (value.kind) {
    case 'string':
      return fillText(editor, 'textarea[name$=".stringValue"]', value.text)

    case 'int64':
      return fillText(editor, 'input[name$=".integerValue"]', value.text.trim())

    case 'double':
      return fillText(editor, 'input[name$=".doubleValue"]', decimalText(value.text))

    case 'boolean': {
      const select = editor.querySelector<HTMLElement>('mat-select.value-select')
      const chosen = select !== null && chooseOption(select, BOOLEAN_OPTIONS, (options) => options[value.value ? 0 : 1])

      return chosen ? { ok: true, form: null } : { ok: false, failure: 'no_input', step: 'boolean' }
    }

    case 'null':
      return { ok: true, form: null }

    case 'timestamp':
      return fillTimestamp(editor, value.date, value.time)

    case 'geopoint': {
      const latitude = fillText(editor, 'input[name$=".latitude"]', decimalText(value.latitude))

      return latitude.ok ? fillText(editor, 'input[name$=".longitude"]', decimalText(value.longitude)) : latitude
    }

    case 'reference':
      return fillText(editor, 'input[name$=".referenceValue"]', referenceSegments(value.path).join('/'))

    case 'map':
    case 'array':
      return fillChildren(row, value.kind, value.children)
  }
}

function fillChildren(
  row: HTMLElement,
  kind: 'map' | 'array',
  children: Array<{ name: string; value: EditValue; deleted: boolean }>,
): DriverResult {
  const group = row.querySelector<HTMLElement>(ROW_CHILDREN)

  if (group === null) {
    return { ok: false, failure: 'no_input', step: `${kind} children` }
  }

  return fillFieldGroup(group, kind, children)
}

/**
 * Fills a group of rows (`f7e-unified-document-field-editor`: the child rows of a map or array, or the top-level rows
 * of the 'Add document' dialog) with `children`. It removes the rows the console put there and adds one per child with
 * 'Add field'. The import (2026-10-23, firestore/import/console.ts) fills the top-level group of the 'Add document'
 * dialog with this: the rows of that dialog have the same shape as this form's map child rows (measured: the
 * `.f7e-field-editor-item`s and `.add-field-button-wrapper > button.add-field-button` inside
 * `f7e-document-editor > f7e-unified-document-field-editor`, with one empty string row at first).
 */
export function fillFieldGroup(
  group: HTMLElement,
  kind: 'map' | 'array',
  children: Array<{ name: string; value: EditValue; deleted: boolean }>,
): DriverResult {
  // INFO: On a change to map or array the console puts in one empty string child row (measured). Start by removing them
  // all: with none left it is written as an empty map or empty array (measured).
  for (const child of Array.from(group.querySelectorAll<HTMLElement>(CHILD_ROWS))) {
    child.querySelector<HTMLButtonElement>(ROW_REMOVE)?.click()
  }

  if (group.querySelectorAll(CHILD_ROWS).length !== 0) {
    return { ok: false, failure: 'no_input', step: `${kind} default row` }
  }

  for (const child of children) {
    if (child.deleted) {
      continue
    }

    const add = group.querySelector<HTMLButtonElement>(CHILD_ADD)

    if (add === null) {
      return { ok: false, failure: 'no_input', step: `${kind} add` }
    }

    add.click()

    const rows = group.querySelectorAll<HTMLElement>(CHILD_ROWS)
    const added = rows[rows.length - 1]

    if (added === undefined) {
      return { ok: false, failure: 'no_input', step: `${kind} added row` }
    }

    const filled = fillRow(added, child.value, kind === 'map' ? child.name : null)

    if (!filled.ok) {
      return filled
    }
  }

  return { ok: true, form: null }
}

/**
 * The two fields of a timestamp. The date goes in as **ISO without a time zone (`2026-01-02T00:00:00`, local
 * midnight)**. The console's parser read `2026/01/02` as M/D/Y and wrote the year 170 (measured; it was really written
 * to the probe document), and it could not read the locale's text (`2026년 1월 2일`). Once the value is in, the console
 * rewrites the field as text of its own locale. If that text does not contain the year, the date was not read, and we
 * do not click.
 */
function fillTimestamp(editor: HTMLElement, date: string, time: string): DriverResult {
  const dateInput = editor.querySelector<HTMLInputElement>('input[name$=".timestampValue.date"]')
  const timeInput = editor.querySelector<HTMLInputElement>('input[name$=".timestampValue.time"]')

  if (dateInput === null || timeInput === null) {
    return { ok: false, failure: 'no_input', step: 'timestamp' }
  }

  setValue(dateInput, `${date}T00:00:00`)

  const year = String(Number(date.slice(0, date.indexOf('-'))))

  if (!dateInput.value.includes(year)) {
    return { ok: false, failure: 'input_rejected', step: 'date' }
  }

  return setText(timeInput, fullTime(time))
    ? { ok: true, form: null }
    : { ok: false, failure: 'input_rejected', step: 'time' }
}

function fillText(editor: HTMLElement, selector: string, text: string): DriverResult {
  const input = editor.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)

  if (input === null) {
    return { ok: false, failure: 'no_input', step: `input:${selector}` }
  }

  return setText(input, text)
    ? { ok: true, form: null }
    : { ok: false, failure: 'input_rejected', step: `input:${selector}` }
}

/**
 * The shape a number field (`<input type=number>`) accepts: that field clears itself on `+1` or `1.`. It always accepts
 * JS number text (`1e+21` too).
 */
function decimalText(text: string): string {
  return String(Number(text.trim()))
}

function setValue(input: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * Puts the text in (through the `input` event, which is how the Angular form receives it) and returns whether the field
 * holds exactly that text. The import also uses it for the document ID field of 'Add document'.
 */
export function setText(input: HTMLInputElement | HTMLTextAreaElement, text: string): boolean {
  setValue(input, text)
  return input.value === text
}

/** Sets the type select to that type. Does not click if it already has that type. */
function selectType(select: HTMLElement, kind: ConsoleKind): boolean {
  if (selectedText(select) === kind) {
    return true
  }

  return chooseOption(select, TYPE_OPTIONS, (options) => options.find((option) => option.textContent?.trim() === kind))
}

function selectedText(select: HTMLElement): string {
  return select.querySelector('.mat-mdc-select-min-line')?.textContent?.trim() ?? ''
}

/**
 * Opens a `mat-select` and picks an option. The open list of options is the one the select's `aria-controls` points at;
 * without it, the last one with that `panelClass` (a previous list that is still closing can remain, so the first one
 * is not used). If nothing can be picked, it closes the list and returns false.
 */
function chooseOption(
  select: HTMLElement,
  panelClass: string,
  pick: (options: HTMLElement[]) => HTMLElement | undefined,
): boolean {
  const trigger = select.querySelector<HTMLElement>('.mat-mdc-select-trigger')

  if (trigger === null) {
    return false
  }

  trigger.click()

  const controls = select.getAttribute('aria-controls')
  const byId = controls === null ? null : document.getElementById(controls)
  const panels = document.querySelectorAll<HTMLElement>(`.${panelClass}`)
  const panel = byId?.classList.contains(panelClass) ? byId : (panels[panels.length - 1] ?? null)
  const option = panel === null ? undefined : pick(Array.from(panel.querySelectorAll<HTMLElement>('mat-option')))

  if (option === undefined) {
    document.querySelector<HTMLElement>('.cdk-overlay-backdrop')?.click()
    return false
  }

  option.click()
  return true
}

/** Closes the console's form with Cancel. */
export function cancelConsoleForm(form: HTMLElement): void {
  form.querySelector<HTMLButtonElement>(CANCEL_BUTTON)?.click()
}

/**
 * The text of the warning the console shows inside the form, or null. When the server rejects, the form does not close
 * and the server's text appears in `[role=alert]` (measured: `property path is longer than 1500 bytes.`; the `warning`
 * icon text before it and the `warning:` for screen readers are left out).
 */
export function readConsoleFormError(form: HTMLElement): string | null {
  for (const alert of form.querySelectorAll<HTMLElement>('[role="alert"], mat-error')) {
    const copy = alert.cloneNode(true) as HTMLElement

    for (const decoration of copy.querySelectorAll('mat-icon, .cdk-visually-hidden')) {
      decoration.remove()
    }

    const text = (copy.textContent ?? '').replace(/\s+/g, ' ').trim()

    if (text !== '') {
      return text
    }
  }

  return null
}

/**
 * Hides the console's form and lists of options during the run; the returned function undoes it. A synthetic `click()`
 * reaches them even while hidden. `extra` is more selectors to hide (the import adds the 'Add document' dialog,
 * firestore/import/console.ts).
 */
export function hideConsoleForms(extra: string[] = []): () => void {
  document.getElementById(HIDE_STYLE_ID)?.remove()

  const style = document.createElement('style')
  style.id = HIDE_STYLE_ID
  style.textContent = extra.length === 0 ? HIDE_CSS : `${extra.join(', ')}, ${HIDE_CSS}`
  ;(document.head ?? document.documentElement).append(style)

  return () => {
    style.remove()
  }
}
