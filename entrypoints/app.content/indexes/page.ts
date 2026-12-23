import { rangeLabelTotal } from '../firestore/util'
import { walkTablePages } from '../ui/tableWalk'
import type { WalkableTable } from '../ui/tableWalk'

// INFO: The guard value of the walk belongs to the shared walk (ui/tableWalk.ts, extracted from here 2026-11-09 to
// share it with query insights). Tests read it by this name.
export { PAGE_MOVE_GUARD_MS } from '../ui/tableWalk'

// The **contract with the console** on the Firestore > Indexes page (2026-09-30). The place where Export attaches,
// which table is on screen, the rules for scraping the two tables and the way to turn the pages of the table are all
// here. The selectors and texts are all **Google's**: this file is the inventory of this page for the same reason that
// rules/editorText.ts is the inventory of the rules page. No other file in indexes/ uses a console string that is not
// listed here (only the URL check `isFirestoreIndexesPage` is in the gate file).
//
// ## What was measured (2026-09-30, Chrome 154, `firexport-test`, English and Korean consoles, dark)
//
// The URL is `/project/{p}/firestore/databases/{db}/indexes` (manual = composite indexes) and
// `…/indexes/automatic?selectedTab=automatic` (automatic = single-field settings and exemptions). In a **Standard
// database** both screens have the same toggle at the top:
//
//   indexes > div.indexes > div > fire-canvas-bar > div.fire-canvas-bar-container      display:flex; align-items:center; height 36px
//     div (margin-left:auto, the right end) > mat-button-toggle-group
//       mat-button-toggle(.mat-button-toggle-checked)                     "Manual"
//       mat-button-toggle.single-field-toggle(.mat-button-toggle-checked)  "Automatic"
//
// **Enterprise databases (Native and MongoDB compatible) have neither that toggle nor that row (`fire-canvas-bar`)**:
// there is only `indexes > div.indexes > div > composite-container` (seen in the real console the same day; the first
// version attached to this row, so on Enterprise Export did not appear at all). So **the place of Export is not the
// toggle row but the action row of the card** (the same place as next to "Add user" in Authentication):
//
//   composite-container mat-card > fire-card-action-bar > div.fire-card-action-bar      display:flex; align-items:center; flex-wrap:wrap;
//     div.flex-spacer (flex 1 1 0%)                                                     padding 0 8px 0 16px; height 56px
//     button "Add index" (margin-left 8px, height 36px, border-radius 9999px: a pill)
//     ← here (the last child)
//
//   f7e-exemptions-list mat-card section.fire-table-container > fire-card-action-bar > div.fire-card-action-bar (the same box)
//     div.table-actions                                             display:flex; justify-content:flex-end; flex 1 1 0%; height 36px
//       button "Add exemption" (margin-left 8px, 36px, a pill; it has the class `fire-narrow-only` but is visible on desktop)
//       ← here (the last child)
//
// The exemptions card (`f7e-exemptions-list`) also has a `fire-canvas-bar.card-level` (the "Exemptions" title) inside
// it, which is not the place. **The host lives inside the card, so it disappears together with the card when manual ↔
// automatic is switched**: the gate removes it on its 500ms tick (including its React root) and attaches a new one to
// the other card. The card of the empty state has no action row, so it has no Export either (that table has nothing to
// export).
//
// **Manual (composite indexes)**: without indexes it is `composite-container div.indexes-zero-state` (no table, no
// paginator, no action row). With indexes, `composite-container mat-card` holds `fire-card-action-bar` ("Add index") +
// `table.indexes-table` + `mat-paginator` (10 per page). Rows are `tbody > tr.data-row`, and cells are found by class
// (the header texts are in the console's language):
//   td.cdk-column-collectionId   the collection group (with template whitespace around it)
//   td.cdk-column-fieldsIndexed  per f7e-index-fields span.field, a mat-icon.field-icon + span.field-path
//                                The **text of the icon is a ligature that does not depend on the language** (arrow_upward,
//                                arrow_downward, data_array, polyline), and its aria-label **is translated**
//                                (en Ascending, Descending, Arrays, Vector<3>; Korean words in ko)
//   td.cdk-column-queryScope     translated text (en Collection, Collection group)
//   td.cdk-column-indexId        the index ID (`CICAgOjXh4EK`)
//   td.cdk-column-status         translated text (en Enabled, Building...)
// The Enterprise Native table also has `td.cdk-column-density` (header "Sparse":
// `mat-icon.enabled-icon[aria-label=Enabled]` 'check' if sparse, otherwise empty), `td.cdk-column-unique` and
// `td.cdk-column-name`, and does not list `__name__` (in the measured rows the unique and name cells were empty). The
// Standard table always lists `__name__` with its direction (so does the API).
// **The table of a MongoDB compatible database** (measured: `enter-mongo`) has the cells `collectionId`,
// `fieldsIndexed`, `density` (header "Sparse"), **`multikey`** (header "Multikey": `mat-icon.enabled-icon` 'check' when
// true), `unique` (the same check when true), `name`, `indexId`, `info`, `status` and `actions`, and **has no
// `queryScope` cell**. So `queryScope` is carried only from a table that has the cell (otherwise the key is left out),
// `multikey` only when the cell exists, as the presence of the check, and `unique` as the presence of the check when it
// has no text.
//
// **Automatic (exemptions)**: the `f7e-automatic-settings` card (`__default__`, not scraped) and `f7e-exemptions-list`:
// without exemptions it is `div.exemption-zero-state`, and with them `mat-card section.fire-table-container` holds
// `table#exemptions-table` + `mat-paginator` (25 per page, without first and last buttons). Cells:
// `td.cdk-column-collectionId span.ellipsis`, `td.cdk-column-fieldPath span.ellipsis`, `td.cdk-column-collectionScope`,
// `td.cdk-column-collectionGroupScope`. A scope cell is either a `span.no-changes-label` (a translated sentence saying
// that the automatic index settings are unchanged) or a set of `button.status-button`: each button has, inside
// `.mdc-button__label`, an `f7e-status-icon.(enabled|disabled|creating)` (the icon ligatures check and not_interested,
// and a spinner) and the translated mode text (en Ascending …). Indexes that were not changed **are collapsed into a
// single `+ 2 unchanged` button** (no status icon, and it was English in the Korean console too). **TTL is not visible
// anywhere in the console** (there is no TTL page; `/ttl` redirects back).
//
// **Paginator**: the composite indexes table has the four
// `button.mat-mdc-paginator-navigation-{first,previous,next,last}`, and the exemptions table has two, `previous` and
// `next`. **On this page the aria-label is translated** (ko has the Korean for "Previous page"; in Authentication and
// the query builder it stayed English), so they are found by class. A button that cannot go anywhere has
// `aria-disabled="true"` (the `disabled` attribute stays false). The label `.mat-mdc-paginator-range-label` is en
// ` 1 – 10 of 12 `, ko ` 1~6/6 `. **A page turn finishes within the page**: pressing next changes the rows of the same
// `tbody` **on the spot (synchronously)**, without a request. The walk in firestore/util.ts looks at the English
// aria-label and the first `table tbody` of the document, so it is not used on this page: the walk here
// (`walkIndexesPages`) looks only at the card's own paginator and table.
//
// ## What breaks if Google changes it
//
// - The action row of the card (`composite-container fire-card-action-bar > .fire-card-action-bar`,
//   `f7e-exemptions-list fire-card-action-bar .table-actions`): the gate cannot find the place, and Export **does not
//   appear at all** on that screen (silently). It does not attach anywhere wrong.
// - The toggle (`indexes mat-button-toggle.single-field-toggle`) and `.mat-button-toggle-checked`: looked at only while
//   both cards are drawn (in the middle of a switch). If they change, that moment counts as manual. On Enterprise,
//   which has no toggle, the card that is drawn is always the answer.
// - The cards (`composite-container`, `f7e-exemptions-list`): the table on screen is unknown. The place is not found
//   either (Export does not appear).
// - The tables (`table.indexes-table`, `table#exemptions-table`) and rows (`tr.data-row`): `no indexes table`,
//   `no exemptions table` (alert), or the rows are not read and it is `no_rows` (alert). If the classes of the empty
//   state (`div.indexes-zero-state`, `div.exemption-zero-state`) change, that card still has no action row, so Export
//   does not appear. If the empty state gets an action row, a disabled Export is attached (`indexesExport.noIndexes`).
// - The cell classes (`cdk-column-*`), `span.field`, `span.field-path`, `span.ellipsis`, `button.status-button` and the
//   state classes of `f7e-status-icon`: **the cells of the basic file become empty** (silently). advanced does not read
//   the cells (only the index IDs of manual, for the comparison; if that cell is empty it is `stale_capture`).
//   `cdk-column-queryScope`, `density`, `multikey`, `unique` and `name` are **carried only when present**, so if their
//   names change, those keys silently disappear from the file. If `mat-icon.enabled-icon` changes, `density`,
//   `multikey` and `unique` all go out as false.
// - The aria-label of the icons: falls back to English words from the ligature (the mode text is then not in the
//   console's language). If the ligatures change too, the modes are empty.
// - The classes and `aria-disabled` of the paginator: it cannot go back or forward and gives `no previous button`,
//   `no next button`, or it scrapes only one page and gives the `rows_missing` warning because there are fewer rows
//   than the number in the label. If page turns become asynchronous, it waits up to 1 second **until the rows change**
//   (`PAGE_MOVE_GUARD_MS`), and past that it gives `timeout while moving to the … page`. The label does not count as a
//   sign that the page was turned (`pageSignature`).
// - The label: if the number cannot be read, it is `total_unreadable` (the file goes out). The comparison of the count
//   for advanced is skipped too.

/**
 * The table on screen: manual (composite indexes) or automatic (exemptions of the single-field settings). The same text
 * as the values of `index_view` in analytics (a contract).
 */
export type IndexesView = 'composite' | 'field_overrides'

/**
 * The automatic side of the manual/automatic toggle (only on Standard; see the header comment). Used only to tell which
 * side is being viewed while both cards are drawn.
 */
const AUTOMATIC_TOGGLE_SELECTOR = 'indexes mat-button-toggle.single-field-toggle'

/** The side the toggle currently selects. */
const CHECKED_TOGGLE_CLASS = 'mat-button-toggle-checked'

/**
 * The places per table: the card, the table, the empty state, and **the action row Export attaches to** (`actions`,
 * looked up inside the card). The gate attaches it as the **last child**: for manual after "Add index", for automatic
 * after "Add exemption" inside `.table-actions` (see the header comment).
 */
const VIEWS: Record<IndexesView, { card: string; table: string; zero: string; actions: string; missing: string }> = {
  composite: {
    card: 'composite-container',
    table: 'table.indexes-table',
    zero: 'div.indexes-zero-state',
    actions: 'fire-card-action-bar > .fire-card-action-bar',
    missing: 'no indexes table',
  },
  field_overrides: {
    card: 'f7e-exemptions-list',
    table: 'table#exemptions-table',
    zero: 'div.exemption-zero-state',
    actions: 'fire-card-action-bar .table-actions',
    missing: 'no exemptions table',
  },
}

/** The data rows of the table. */
const ROW_SELECTOR = ':scope > tbody > tr.data-row'

const PAGINATOR_SELECTOR = 'mat-paginator'
const RANGE_LABEL_SELECTOR = '.mat-mdc-paginator-range-label'

/**
 * The English words to fall back to from the ligature when an icon has no aria-label (the same text as the aria-label
 * in the English console; for a vector, without the dimension).
 */
const FIELD_MODE_BY_ICON: { [ligature: string]: string } = {
  arrow_upward: 'Ascending',
  arrow_downward: 'Descending',
  data_array: 'Arrays',
  polyline: 'Vector',
}

/**
 * The state icon class of the exemptions table → the word in the file. `creating` is "being created", which the console
 * draws as a spinner.
 */
const EXEMPTION_STATUS_BY_CLASS: Array<[className: string, status: string]> = [
  ['enabled', 'enabled'],
  ['disabled', 'disabled'],
  ['creating', 'building'],
]

/**
 * The place to attach Export: the action row of **the card of the table on screen** (manual: the row that holds "Add
 * index"; automatic: the `.table-actions` that holds "Add exemption"). The gate attaches it as the last child. null if
 * there is none: the table is not drawn yet, or it is the empty state, which has no action row (that screen has no
 * Export).
 *
 * It is not the toggle row because Enterprise databases do not have that row (see the header comment).
 * `readIndexesView` decides which card it is: even without the toggle, the card that is drawn is the answer.
 */
export function findIndexesExportAnchor(): Element | null {
  const view = readIndexesView()

  if (view === null) {
    return null
  }

  return cardOf(view)?.querySelector(VIEWS[view].actions) ?? null
}

/**
 * The table on screen, decided by the card that is drawn. With both (in the middle of a switch) it is the side the
 * toggle selects (manual if there is no toggle), and with neither (not drawn yet) it is null.
 */
export function readIndexesView(): IndexesView | null {
  const composite = document.querySelector(VIEWS.composite.card) !== null
  const exemptions = document.querySelector(VIEWS.field_overrides.card) !== null

  if (composite && exemptions) {
    const automatic = document.querySelector(AUTOMATIC_TOGGLE_SELECTOR)

    return automatic?.classList.contains(CHECKED_TOGGLE_CLASS) ? 'field_overrides' : 'composite'
  }

  if (composite) {
    return 'composite'
  }

  return exemptions ? 'field_overrides' : null
}

function cardOf(view: IndexesView): Element | null {
  return document.querySelector(VIEWS[view].card)
}

function tableOf(view: IndexesView): HTMLTableElement | null {
  return cardOf(view)?.querySelector<HTMLTableElement>(VIEWS[view].table) ?? null
}

function isZeroState(view: IndexesView): boolean {
  return cardOf(view)?.querySelector(VIEWS[view].zero) != null
}

function rowsOf(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.querySelectorAll<HTMLTableRowElement>(ROW_SELECTOR))
}

/**
 * Whether to disable Export: `rows` means there are rows, `empty` is the empty state (or a table without rows), and
 * `unknown` means not drawn yet (does not block).
 */
export type IndexesPresence = 'rows' | 'empty' | 'unknown'

export function readIndexesPresence(): IndexesPresence {
  const view = readIndexesView()

  if (view === null) {
    return 'unknown'
  }

  if (isZeroState(view)) {
    return 'empty'
  }

  const table = tableOf(view)

  if (table === null) {
    return 'unknown'
  }

  return rowsOf(table).length > 0 ? 'rows' : 'empty'
}

/** The visible text of a cell: leaves out icons (their ligature text) and collapses whitespace to one space. */
function visibleText(element: Element | null | undefined): string {
  if (!element) {
    return ''
  }

  const clone = element.cloneNode(true) as Element

  for (const icon of Array.from(clone.querySelectorAll('mat-icon, f7e-status-icon'))) {
    icon.remove()
  }

  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function cell(row: Element, column: string): Element | null {
  return row.querySelector(`:scope > td.cdk-column-${column}`)
}

function hasColumn(table: HTMLTableElement, column: string): boolean {
  return table.querySelector(`th.cdk-column-${column}, td.cdk-column-${column}`) !== null
}

/**
 * One field of a composite index in the basic file, exactly as the console shows it (the mode is in the console's
 * language).
 */
export type IndexesFieldCell = { fieldPath: string; mode: string }

/**
 * The row of a composite index in the basic file. The columns are fixed English names: `collectionGroup`, `fields`,
 * `queryScope`, `indexId`, `status`, and, **only when the table has the cell**, `density`, `multikey`, `unique`, `name`
 * (Enterprise). `queryScope` too is only there when the cell exists: the table of a MongoDB compatible database does
 * not have it, so the key is left out (it is not sent as an empty string, since a missing cell must not be reported as
 * "empty"). The values are the text the console shows, and for cells with only a check icon (`density`, `multikey`,
 * `unique` without text) they are its presence.
 */
export type CompositeRow = {
  collectionGroup: string
  fields: IndexesFieldCell[]
  queryScope?: string
  indexId: string
  status: string
  density?: boolean
  multikey?: boolean
  unique?: string | boolean
  name?: string
}

/**
 * The cells that **may or may not exist** in the composite indexes table, looked up once per table
 * (`scrapIndexesPage`).
 */
type OptionalCompositeColumns = {
  queryScope: boolean
  density: boolean
  multikey: boolean
  unique: boolean
  name: boolean
}

/**
 * The row of an exemption in the basic file. A scope cell is a list of texts, one per button (such as
 * `Ascending: disabled`, `+ 2 unchanged`, or the no-changes sentence).
 */
export type FieldOverrideRow = {
  collectionGroup: string
  fieldPath: string
  collectionScope: string[]
  collectionGroupScope: string[]
}

export type IndexesRow = CompositeRow | FieldOverrideRow

function readFieldCell(field: Element): IndexesFieldCell {
  const icon = field.querySelector('mat-icon.field-icon') ?? field.querySelector('mat-icon')
  const label = icon?.getAttribute('aria-label')?.trim()
  const ligature = icon?.textContent?.trim() ?? ''

  return {
    fieldPath: (field.querySelector('span.field-path')?.textContent ?? '').trim(),
    mode: label || FIELD_MODE_BY_ICON[ligature] || '',
  }
}

/**
 * The value of a cell with only a check icon (`density`, `multikey`, `unique`): true if the icon is there (measured:
 * `mat-icon.enabled-icon` 'check' when true, otherwise an empty cell).
 */
function hasCheck(row: Element, column: string): boolean {
  return cell(row, column)?.querySelector('mat-icon.enabled-icon') != null
}

function readCompositeRow(row: Element, columns: OptionalCompositeColumns): CompositeRow {
  // INFO: The order of the keys is the order of the columns in the file. When present, `queryScope` comes between
  // `fields` and `indexId` (exactly the order of the Standard table).
  const composite: CompositeRow = {
    collectionGroup: visibleText(cell(row, 'collectionId')),
    fields: Array.from(cell(row, 'fieldsIndexed')?.querySelectorAll('f7e-index-fields span.field') ?? []).map(
      readFieldCell,
    ),
    ...(columns.queryScope ? { queryScope: visibleText(cell(row, 'queryScope')) } : {}),
    indexId: visibleText(cell(row, 'indexId')),
    status: visibleText(cell(row, 'status')),
  }

  if (columns.density) {
    composite.density = hasCheck(row, 'density')
  }

  if (columns.multikey) {
    composite.multikey = hasCheck(row, 'multikey')
  }

  if (columns.unique) {
    // INFO: In the MongoDB compatible table it is a check icon (measured: 'check' when true, otherwise an empty cell).
    // If a table with text comes along, that text is used.
    const text = visibleText(cell(row, 'unique'))

    composite.unique = text !== '' ? text : hasCheck(row, 'unique')
  }

  if (columns.name) {
    composite.name = visibleText(cell(row, 'name'))
  }

  return composite
}

function readScopeCell(scope: Element | null): string[] {
  if (!scope) {
    return []
  }

  const noChanges = scope.querySelector('span.no-changes-label')

  if (noChanges) {
    return [visibleText(noChanges)]
  }

  return Array.from(scope.querySelectorAll('button.status-button')).map((button) => {
    const label = visibleText(button.querySelector('.mdc-button__label') ?? button)
    const statusIcon = button.querySelector('f7e-status-icon')

    if (!statusIcon) {
      // INFO: `+ 2 unchanged` is a collapsed button. It has no status icon, and its text is carried as it is.
      return label
    }

    const status = EXEMPTION_STATUS_BY_CLASS.find(([className]) => statusIcon.classList.contains(className))?.[1]

    return status ? `${label}: ${status}` : label
  })
}

function readFieldOverrideRow(row: Element): FieldOverrideRow {
  const collectionCell = cell(row, 'collectionId')
  const fieldCell = cell(row, 'fieldPath')

  return {
    collectionGroup: visibleText(collectionCell?.querySelector('span.ellipsis') ?? collectionCell),
    fieldPath: visibleText(fieldCell?.querySelector('span.ellipsis') ?? fieldCell),
    collectionScope: readScopeCell(cell(row, 'collectionScope')),
    collectionGroupScope: readScopeCell(cell(row, 'collectionGroupScope')),
  }
}

/**
 * The rows of the current page, in the row shape of the basic file. `[]` in the empty state. If there is neither a
 * table nor the empty state, it throws `no indexes table` or `no exemptions table` (our own fixed texts, in the closed
 * set of failure reasons of useApp).
 */
export function scrapIndexesPage(view: 'composite'): CompositeRow[]
export function scrapIndexesPage(view: 'field_overrides'): FieldOverrideRow[]
export function scrapIndexesPage(view: IndexesView): IndexesRow[]
export function scrapIndexesPage(view: IndexesView): IndexesRow[] {
  const table = tableOf(view)

  if (table === null) {
    if (isZeroState(view)) {
      return []
    }

    throw new Error(VIEWS[view].missing)
  }

  if (view === 'field_overrides') {
    return rowsOf(table).map(readFieldOverrideRow)
  }

  const columns: OptionalCompositeColumns = {
    queryScope: hasColumn(table, 'queryScope'),
    density: hasColumn(table, 'density'),
    multikey: hasColumn(table, 'multikey'),
    unique: hasColumn(table, 'unique'),
    name: hasColumn(table, 'name'),
  }

  return rowsOf(table).map((row) => readCompositeRow(row, columns))
}

/** The total that the label of the card gives. 0 in the empty state, null if it cannot be read. */
export function readIndexesTotal(view: IndexesView): number | null {
  if (isZeroState(view) && tableOf(view) === null) {
    return 0
  }

  const label = cardOf(view)?.querySelector(`${PAGINATOR_SELECTOR} ${RANGE_LABEL_SELECTOR}`)?.textContent?.trim()

  return label ? rangeLabelTotal(label) : null
}

function paginatorOf(view: IndexesView): Element | null {
  return cardOf(view)?.querySelector(PAGINATOR_SELECTOR) ?? null
}

/**
 * The text that tells whether the page has changed: **only the text of the table's rows**. The table element is looked
 * up anew every time (so it follows even if the console replaces it).
 *
 * The range label is not included. If page turns become asynchronous one day, the common shape is that the paginator
 * changes the label and `aria-disabled` first and the rows follow. Counting the changed label as a turned page would
 * scrape the rows of the previous page again, and that is a wrong file which the check does not catch either, because
 * the count is not lower than the label (it is higher by the overlap). (Review of 2026-09-30; the walk of the query
 * builder waits for the table and not the label for the same reason.) The index ID and the pair (collection group,
 * field path) are unique in the table, so the row text of two pages cannot be the same. If the rows never change, the
 * walk throws on a timeout (it fails closed).
 */
function pageSignature(view: IndexesView): string {
  return tableOf(view)?.querySelector(':scope > tbody')?.textContent ?? ''
}

function walkableOf(view: IndexesView): WalkableTable {
  return { paginator: () => paginatorOf(view), signature: () => pageSignature(view) }
}

/**
 * Scrapes every page of the table: gives the shared walk (`walkTablePages` in ui/tableWalk.ts) the paginator of this
 * card and the row text. It goes back to the first page, gives what `scrap` returned for each page to `onPage`, and
 * after the last page **returns to the starting page**. Turning pages happens within the page (no request; see the
 * header comment), so the way back costs nothing. The first and last buttons are not used (the exemptions table does
 * not have them). The rules for cancel and failure are those of that function.
 */
export async function walkIndexesPages<T>({
  view,
  signal,
  scrap,
  onPage,
  stillHere,
}: {
  view: IndexesView
  signal?: AbortSignal
  scrap: () => T[]
  onPage: (rows: T[], progress: { rows: number; pages: number }) => void | Promise<void>
  /** Whether it is still that screen (path and table): decides whether it may go back after a cancel. */
  stillHere: () => boolean
}): Promise<{ rows: number; pages: number }> {
  return walkTablePages({ table: walkableOf(view), signal, scrap, onPage, stillHere })
}
