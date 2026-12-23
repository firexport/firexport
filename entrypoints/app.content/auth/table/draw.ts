import type { AuthTableColumn } from '../../../../utils/authUsersTable'
import { isFeatureOn, subscribeFeatureSwitches } from '../../../../utils/featureSwitchStore'
import { getMessages, subscribeLocale } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { consoleHref } from '../../consoleLocation'
import { capturedAuthUser, subscribeCapturedAuthUsers } from '../capture'
import { authUserEntity, projectOfConsoleUrl, readAuthUserRow, recordMatchesRow } from '../users'
import type { AuthUserRecord } from '../../../../utils/authUsers'
import { authCellOf } from './cells'
import { isAuthTableExpanded, readAuthTableColumns, setAuthTableExpanded, subscribeAuthTable } from './store'
import { currentProjectPlan, isProjectBlocked, subscribeProjectPlan } from '../../plan/projectPlan'

// The two things that change the Authentication > Users table **in the console's DOM** (2026-12-10).
//
// ## Wide view: a button that widens the table into the empty space on both sides of the card and restores it
//
// The console's canvas (`.gmp-module-canvas`, the parent of the card) is limited to 960px and centered in the content
// area however wide the window is (measured 2026-12-10: 960 out of a content area of 1421 in a window of 1733). Wide
// view lifts that limit, so the canvas uses the full width of the content area, and the card and the notice bar above
// it fill the canvas; both ends line up with the tab row in the page header. Height and scrolling stay the console's.
// When the content area is narrower than 960, the original width is kept (`min-width`). The mark is put on the canvas
// (`data-firexport-expanded`) and adjusted again on every tick: when the console draws the canvas anew, it goes on the
// new canvas. **It is not stored**: leaving the users page restores the original width (store.ts). The first version
// showed the card over the whole screen (`position: fixed`); the same day it was changed to widen only to the width of
// the content area, not to full screen.
//
// ## Added columns: information that only the user details card showed can be seen right in the list
//
// For each chosen column (store.ts; storage is in utils/authUsersTable.ts), a header cell and one cell per row are
// inserted **before the actions cell**. The cells have the same classes as the console's cells (`mat-mdc-cell` …), and
// the padding and text that the console's scoped rules (`[_ngcontent-…]`) do not reach are given by our rules in
// `<head>`, with the values measured in the console. The values come from the same record as the user details card
// (cells.ts).
//
// With added columns the table gets wider: the table gets `min-width: max(100%, 936px + the sum of the added columns)`
// (the console's columns are in %, so they keep their original width; measured: with three columns added and the table
// widened by that much, the px of the five original columns were unchanged), and `user-table` scrolls sideways (the
// canvas has `overflow: hidden`, so the scrolling has to happen inside it). The actions cell is stuck to the right edge
// (`position: sticky`), so Copy UID, View more options and User details stay beside the row even when scrolled. While
// columns are hidden under it (while it can still scroll to the right), a shadow falls to the left of the actions cell,
// which shows at once that there is more content and that it can be scrolled. The shadow replaced the vertical divider
// of the beginning. Whether something is hidden is measured on every draw and every scroll
// (`data-firexport-hidden-right`). The shadow is drawn by the `::before` of the actions cell, outside the cell on the
// left. The console's cells have `overflow: hidden`, so that was lifted for the actions cell only (measured: without
// that the shadow was clipped and not visible). Each cell draws it 1px further up so that it is not broken at the lines
// between rows.
//
// **When it draws**: on the gate's tick (500ms) and when the rows of the table change (checkAndRender.tsx), and when
// the chosen columns, wide view, the received records or the language change (this file listens for those). What each
// row was drawn with is recorded, so only changed rows are drawn again. On leaving, all inserted cells, attributes and
// rules are removed (`removeAuthTable`).

const USER_TABLE = 'user-table'
const USER_CARD = 'mat-card[data-test-id="user-card"]'

const STYLE_ID = 'firexport-auth-table'
const COL_CLASS = 'firexport-auth-col'
const LABEL_CLASS = 'firexport-auth-label'
const CELL_CLASS = 'firexport-auth-cell'
const COL_ATTR = 'data-firexport-col'
/**
 * On `user-table`: the number of added columns. The rules for sideways scrolling and for sticking the actions cell
 * depend on it.
 */
const COLS_ATTR = 'data-firexport-cols'
/**
 * On the table: the inline value from before we set `min-width`. It is restored on removal (it stays in the DOM even
 * when this script starts again).
 */
const MIN_WIDTH_ATTR = 'data-firexport-min-width'
/**
 * On the canvas: wide view. It lifts the 960px limit of the canvas, and its children (the card and the notice bar) fill
 * it.
 */
const EXPANDED_ATTR = 'data-firexport-expanded'
/**
 * On `user-table`: there are columns hidden under the actions cell stuck to the right (it can still scroll to the
 * right). The shadow to the left of the actions cell depends on it.
 */
const HIDDEN_RIGHT_ATTR = 'data-firexport-hidden-right'
/** The canvas that limits the users card to 960px (measured: the parent of the card). */
const CANVAS = '.gmp-module-canvas'

/**
 * The width of the table without added columns: the inner width of the card in the console's canvas (960px), measured
 * as 936px. With added columns, the table is at least this plus their widths.
 */
const BASE_TABLE_PX = 936

/**
 * The width of each column. Chosen so that the header (12px) and the value (13px) fit inside the 24px padding on both
 * sides; for times, wide enough for the Korean '2026년 12월 10일 오후 3:45' (December 10, 2026, 3:45 PM). What does not fit
 * gets an ellipsis, and the tooltip has all of it.
 */
const COLUMN_PX: Record<AuthTableColumn, number> = {
  displayName: 180,
  email: 240,
  emailVerified: 140,
  phoneNumber: 160,
  photoURL: 240,
  lastRefreshTime: 220,
  tokensValidAfterTime: 220,
  passwordUpdatedTime: 220,
  expirationTime: 220,
  customClaims: 260,
  multiFactor: 200,
}

/**
 * Values that follow the console's scoped rules (measured 2026-12-10: header text cell 8px 24px, 12px/16px, 500, ink-2,
 * normal letter spacing; cell 4px 0, 13px/24px, ink-1, inside 0 24px, ellipsis). The text values of the cells are
 * `!important`, because an unreadable (cross-origin) stylesheet of the console overrode the color and line height of
 * our cells with ink-2 and 16px (measured).
 */
const STYLE = `
user-table[${COLS_ATTR}] {
  display: block;
  overflow-x: auto;
}
user-table > table.mat-mdc-table > thead > tr > th.${COL_CLASS} {
  padding: 0;
  text-align: start;
}
user-table > table.mat-mdc-table .${LABEL_CLASS} {
  box-sizing: border-box;
  padding: 8px 24px !important;
  font-size: 12px !important;
  line-height: 16px !important;
  font-weight: 500 !important;
  letter-spacing: normal !important;
  color: var(--theme-color-ink-2) !important;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
user-table > table.mat-mdc-table > tbody > tr > td.${COL_CLASS} {
  box-sizing: border-box;
  padding: 4px 0 !important;
  font-size: 13px !important;
  line-height: 24px !important;
  color: var(--theme-color-ink-1) !important;
}
user-table > table.mat-mdc-table > tbody > tr.disabled > td.${COL_CLASS} {
  color: var(--theme-color-ink-2) !important;
}
user-table > table.mat-mdc-table .${CELL_CLASS} {
  padding: 0 24px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
user-table[${COLS_ATTR}] > table > thead > tr > th.cdk-column-actions,
user-table[${COLS_ATTR}] > table > tbody > tr > td.cdk-column-actions {
  position: sticky;
  right: 0;
  z-index: 1;
  background-color: var(--theme-color-bg);
  overflow: visible !important;
}
user-table[${COLS_ATTR}] > table > thead > tr > th.cdk-column-actions::before,
user-table[${COLS_ATTR}] > table > tbody > tr > td.cdk-column-actions::before {
  content: '';
  position: absolute;
  top: -1px;
  bottom: 0;
  right: 100%;
  width: 16px;
  pointer-events: none;
  background: linear-gradient(to left, rgba(0, 0, 0, 0.16), rgba(0, 0, 0, 0));
  opacity: 0;
  transition: opacity 0.15s;
}
body.fire-scheme-dark user-table[${COLS_ATTR}] > table > thead > tr > th.cdk-column-actions::before,
body.fire-scheme-dark user-table[${COLS_ATTR}] > table > tbody > tr > td.cdk-column-actions::before {
  background: linear-gradient(to left, rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0));
}
user-table[${COLS_ATTR}][${HIDDEN_RIGHT_ATTR}] > table > thead > tr > th.cdk-column-actions::before,
user-table[${COLS_ATTR}][${HIDDEN_RIGHT_ATTR}] > table > tbody > tr > td.cdk-column-actions::before {
  opacity: 1;
}
user-table[${COLS_ATTR}] > table > tbody > tr:is(:hover, :focus-within) > td.cdk-column-actions {
  background-image: linear-gradient(var(--theme-color-bg-hover), var(--theme-color-bg-hover));
}
[${EXPANDED_ATTR}] {
  width: auto !important;
  min-width: 960px !important;
  max-width: none !important;
  margin-left: 0 !important;
  margin-right: 0 !important;
}
[${EXPANDED_ATTR}] > :not(.cdk-visually-hidden) {
  flex: 1 1 100% !important;
  width: auto !important;
  max-width: none !important;
}
`

type RowState = { columns: readonly AuthTableColumn[]; t: Messages; record: AuthUserRecord | null }

/** Header row → the columns and language it was drawn with. */
const headStates = new WeakMap<Element, { columns: readonly AuthTableColumn[]; t: Messages }>()
/** Row → the columns, language and record it was drawn with. If they are the same, it is not drawn again. */
const rowStates = new WeakMap<Element, RowState>()
/** Tables that got columns or were widened. */
const drawnTables = new Set<HTMLTableElement>()
/** A `user-table` whose sideways scrolling we listen to → its listener. Removed together with the table's changes. */
const scrollListeners = new Map<HTMLElement, () => void>()

let stopWatching: (() => void) | null = null
let isScheduled = false
/** The column the next draw should bring into view: the one just added in the box (`revealAuthTableColumn`). */
let pendingReveal: AuthTableColumn | null = null

/** The columns to draw in a blocked project: none. */
const NO_COLUMNS: readonly AuthTableColumn[] = Object.freeze([])

/**
 * Makes the next draw scroll the table sideways so that the column just added is visible (2026-12-10). An added column
 * comes after UID, so at the card's width (936px) it is off to the right. Without scrolling, the table looks the same
 * after ticking the checkbox and the user cannot tell that the column was added. It is called before drawing (the box
 * calls it together with storing).
 */
export function revealAuthTableColumn(column: AuthTableColumn): void {
  pendingReveal = column
}

/**
 * Brings the table in line with the current state. The gate calls it on every tick and when the rows change. When
 * nothing changed, the DOM is not touched.
 */
export function ensureAuthTable(): void {
  watchStores()

  const userTable = document.querySelector<HTMLElement>(USER_TABLE)
  const table = userTable?.querySelector<HTMLTableElement>(':scope > table') ?? null
  // INFO: In a blocked project (2026-12-13: on Free, any project other than the active project; plan/projectPlan.ts),
  // the chosen columns are not added by themselves. The choice itself stays. The same when the feature is turned off
  // (2026-12-20, utils/featureSwitches.ts): no columns are added and the card has its original width. The chosen
  // columns and wide view are kept, so they come back when it is turned on.
  const columns =
    isProjectBlocked(currentProjectPlan()) || !isFeatureOn('auth/users/auth-columns')
      ? NO_COLUMNS
      : readAuthTableColumns()
  const isExpanded = isAuthTableExpanded() && isFeatureOn('auth/users/auth-expand')

  if (columns.length > 0 || isExpanded) {
    ensureStyle()
  }

  drawExpanded(userTable, isExpanded)
  drawColumns(userTable, table, columns)
}

/**
 * Removes all inserted cells, attributes and rules and stops listening. Also turns off wide view. The gate calls it
 * when the users page is left.
 */
export function removeAuthTable(): void {
  stopWatching?.()
  stopWatching = null
  setAuthTableExpanded(false)

  for (const element of document.querySelectorAll(`[${EXPANDED_ATTR}]`)) {
    element.removeAttribute(EXPANDED_ATTR)
  }

  for (const table of [...drawnTables]) {
    clearTable(table)
  }

  // INFO: Also removes cells this script does not know about (left behind by an earlier context).
  for (const table of document.querySelectorAll<HTMLTableElement>(`${USER_TABLE} > table`)) {
    clearTable(table)
  }

  document.getElementById(STYLE_ID)?.remove()
}

function watchStores(): void {
  if (stopWatching !== null) {
    return
  }

  // INFO: Several changes (choosing a column, a record arriving …) are drawn at once. It uses setTimeout, not
  // requestAnimationFrame: rAF does not run in a hidden tab.
  const schedule = () => {
    if (isScheduled) {
      return
    }

    isScheduled = true

    setTimeout(() => {
      isScheduled = false

      if (stopWatching !== null) {
        ensureAuthTable()
      }
    }, 0)
  }

  const stops = [
    subscribeAuthTable(schedule),
    subscribeCapturedAuthUsers(schedule),
    subscribeLocale(schedule),
    // When the active project is set or changes ([Activate this project] in the pricing dialog, the popup, a license),
    // columns are added or removed on the spot.
    subscribeProjectPlan(schedule),
    subscribeFeatureSwitches(schedule),
  ]

  stopWatching = () => {
    for (const stop of stops) {
      stop()
    }
  }
}

function ensureStyle(): void {
  const existing = document.getElementById(STYLE_ID)

  // INFO: Rules left behind by an earlier version of the extension are replaced with those of this version (the
  // `<head>` of the console tab survives an extension update).
  if (existing !== null) {
    if (existing.textContent !== STYLE) {
      existing.textContent = STYLE
    }

    return
  }

  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLE
  document.head.append(style)
}

/**
 * In wide view, puts the mark on the canvas of the users card. Otherwise (or if it is another canvas) removes it. When
 * the card is missing for a moment (the console is drawing it again), nothing changes.
 */
function drawExpanded(userTable: HTMLElement | null, isExpanded: boolean): void {
  const card = document.querySelector<HTMLElement>(USER_CARD) ?? userTable?.closest<HTMLElement>('mat-card') ?? null

  if (isExpanded && card === null) {
    return
  }

  const canvas = isExpanded && card !== null ? canvasOf(card) : null

  for (const element of document.querySelectorAll(`[${EXPANDED_ATTR}]`)) {
    if (element !== canvas) {
      element.removeAttribute(EXPANDED_ATTR)
    }
  }

  if (canvas !== null) {
    setFlag(canvas, EXPANDED_ATTR)
  }
}

/**
 * The canvas that limits the card. If the class has changed, the parent of the card is used, but never body: that would
 * stretch everything on the page.
 */
function canvasOf(card: HTMLElement): HTMLElement | null {
  const canvas = card.closest<HTMLElement>(CANVAS) ?? card.parentElement

  return canvas === null || canvas === document.body || canvas === document.documentElement ? null : canvas
}

function drawColumns(
  userTable: HTMLElement | null,
  table: HTMLTableElement | null,
  columns: readonly AuthTableColumn[],
): void {
  for (const drawn of [...drawnTables]) {
    if (drawn !== table) {
      clearTable(drawn)
    }
  }

  if (userTable === null || table === null) {
    return
  }

  if (columns.length === 0) {
    // INFO: Also removes cells left behind by an earlier context: the cells in the console's DOM stay even when the
    // extension starts again.
    if (drawnTables.has(table) || userTable.hasAttribute(COLS_ATTR) || table.querySelector(`.${COL_CLASS}`)) {
      clearTable(table)
    }

    return
  }

  drawnTables.add(table)
  setFlag(userTable, COLS_ATTR, String(columns.length))
  widenTable(table, columns)

  const t = getMessages()
  const head = table.querySelector(':scope > thead > tr')

  if (head) {
    drawHead(head, columns, t)
  }

  const project = projectOfConsoleUrl(new URL(consoleHref()))

  for (const row of table.querySelectorAll(':scope > tbody > tr')) {
    drawRow(row, columns, t, project)
  }

  if (pendingReveal !== null && columns.includes(pendingReveal)) {
    reveal(userTable, table, pendingReveal)
    pendingReveal = null
  }

  watchScroll(userTable)
  drawHiddenRight(userTable)
}

/**
 * Puts the mark when columns are hidden under the actions cell (when it can still scroll to the right). The 1px is the
 * inaccuracy of fractional widths.
 */
function drawHiddenRight(userTable: HTMLElement): void {
  const isHidden =
    userTable.hasAttribute(COLS_ATTR) && userTable.scrollWidth - userTable.clientWidth - userTable.scrollLeft > 1

  if (isHidden) {
    setFlag(userTable, HIDDEN_RIGHT_ATTR)
  } else if (userTable.hasAttribute(HIDDEN_RIGHT_ATTR)) {
    userTable.removeAttribute(HIDDEN_RIGHT_ATTR)
  }
}

function watchScroll(userTable: HTMLElement): void {
  if (scrollListeners.has(userTable)) {
    return
  }

  const listener = () => drawHiddenRight(userTable)

  userTable.addEventListener('scroll', listener, { passive: true })
  scrollListeners.set(userTable, listener)
}

function unwatchScroll(userTable: HTMLElement): void {
  const listener = scrollListeners.get(userTable)

  if (listener !== undefined) {
    userTable.removeEventListener('scroll', listener)
    scrollListeners.delete(userTable)
  }
}

/**
 * Scrolls sideways so that the header cell of that column comes into the visible part of the table (before the actions
 * cell stuck to the right). If it is already visible, nothing changes.
 */
function reveal(userTable: HTMLElement, table: HTMLTableElement, column: AuthTableColumn): void {
  const cell = table.querySelector(`:scope > thead > tr > [${COL_ATTR}="${column}"]`)

  if (cell === null) {
    return
  }

  const view = userTable.getBoundingClientRect()
  const box = cell.getBoundingClientRect()
  const pinned = table.querySelector(':scope > thead > tr > .cdk-column-actions')?.getBoundingClientRect().width ?? 0
  const overRight = box.right - (view.right - pinned)
  const overLeft = view.left - box.left
  const delta = overRight > 0 ? overRight : overLeft > 0 ? -overLeft : 0

  if (delta !== 0) {
    userTable.scrollBy({ left: delta, behavior: 'smooth' })
  }
}

function widenTable(table: HTMLTableElement, columns: readonly AuthTableColumn[]): void {
  const total = columns.reduce((sum, column) => sum + COLUMN_PX[column], BASE_TABLE_PX)
  const minWidth = `max(100%, ${total}px)`

  if (!table.hasAttribute(MIN_WIDTH_ATTR)) {
    table.setAttribute(MIN_WIDTH_ATTR, table.style.minWidth)
  }

  if (table.dataset.firexportMinWidthApplied !== minWidth) {
    table.style.minWidth = minWidth
    table.dataset.firexportMinWidthApplied = minWidth
  }
}

function drawHead(head: Element, columns: readonly AuthTableColumn[], t: Messages): void {
  const ours = head.querySelectorAll<HTMLElement>(`:scope > .${COL_CLASS}`)
  const before = head.querySelector(':scope > .cdk-column-actions')
  const state = headStates.get(head)

  if (state?.columns === columns && state.t === t && isInPlace(head, ours, columns.length, before)) {
    return
  }

  for (const cell of ours) {
    cell.remove()
  }

  const fragment = document.createDocumentFragment()

  for (const column of columns) {
    const th = document.createElement('th')
    th.className = `mat-mdc-header-cell mdc-data-table__header-cell cdk-header-cell ${COL_CLASS}`
    th.setAttribute(COL_ATTR, column)
    th.setAttribute('role', 'columnheader')
    th.style.width = `${COLUMN_PX[column]}px`

    const label = document.createElement('div')
    label.className = LABEL_CLASS
    label.textContent = t.authUserDetails[column]
    label.title = t.authUserDetails[column]

    th.append(label)
    fragment.append(th)
  }

  head.insertBefore(fragment, before)
  headStates.set(head, { columns, t })
}

function drawRow(row: Element, columns: readonly AuthTableColumn[], t: Messages, project: string | null): void {
  const ours = row.querySelectorAll<HTMLElement>(`:scope > .${COL_CLASS}`)
  const rowData = readAuthUserRow(row)

  // Not a user row (such as the row of an empty result): no cells are inserted.
  if (rowData === null) {
    for (const cell of ours) {
      cell.remove()
    }

    rowStates.delete(row)
    return
  }

  const record = project === null ? undefined : capturedAuthUser(project, String(rowData.uid))
  const matched = record !== undefined && recordMatchesRow(record, rowData) ? record : null
  const before = row.querySelector(':scope > .cdk-column-actions')
  const state = rowStates.get(row)

  if (
    state?.columns === columns &&
    state.t === t &&
    state.record === matched &&
    isInPlace(row, ours, columns.length, before)
  ) {
    return
  }

  for (const cell of ours) {
    cell.remove()
  }

  const entity = matched ? authUserEntity(matched) : null
  const fragment = document.createDocumentFragment()

  for (const column of columns) {
    const td = document.createElement('td')
    td.className = `mat-mdc-cell mdc-data-table__cell cdk-cell ${COL_CLASS}`
    td.setAttribute(COL_ATTR, column)
    td.setAttribute('role', 'gridcell')

    const { text, title } = authCellOf(entity, column, t)
    const value = document.createElement('div')
    value.className = CELL_CLASS
    value.textContent = text

    if (title !== '') {
      value.title = title
    }

    td.append(value)
    fragment.append(td)
  }

  row.insertBefore(fragment, before)
  rowStates.set(row, { columns, t, record: matched })
}

/**
 * Whether exactly that many of our cells are there, right before the actions cell (or at the end of the row when there
 * is no actions cell).
 */
function isInPlace(parent: Element, ours: NodeListOf<HTMLElement>, count: number, before: Element | null): boolean {
  if (ours.length !== count) {
    return false
  }

  if (count === 0) {
    return true
  }

  const last = ours[ours.length - 1]

  if (last === undefined) {
    return false
  }

  return before === null ? parent.lastElementChild === last : last.nextElementSibling === before
}

function clearTable(table: HTMLTableElement): void {
  for (const cell of table.querySelectorAll(`.${COL_CLASS}`)) {
    cell.remove()
  }

  const userTable = table.parentElement

  if (userTable !== null) {
    userTable.removeAttribute(COLS_ATTR)
    userTable.removeAttribute(HIDDEN_RIGHT_ATTR)
    unwatchScroll(userTable)
  }

  if (table.hasAttribute(MIN_WIDTH_ATTR)) {
    table.style.minWidth = table.getAttribute(MIN_WIDTH_ATTR) ?? ''
    table.removeAttribute(MIN_WIDTH_ATTR)
  }

  delete table.dataset.firexportMinWidthApplied
  drawnTables.delete(table)
}

/** Writes only when the value differs: writing the same value on every tick would wake the console's observers. */
function setFlag(element: Element, name: string, value = ''): void {
  if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value)
  }
}
