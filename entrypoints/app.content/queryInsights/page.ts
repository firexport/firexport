import { rangeLabelTotal } from '../firestore/util'
import { walkTablePages } from '../ui/tableWalk'
import type { WalkableTable } from '../ui/tableWalk'

// The **contract with the console** on the Firestore > Query insights screen (2026-11-09). The place where Export
// attaches, the rules for scraping the table and the way to turn the pages of the table are all here. The selectors and
// texts are all **Google's**: this file is the inventory of this screen for the same reason that indexes/page.ts is the
// inventory of the indexes page (only the URL check `isFirestoreQueryInsightsPage` is in the gate file).
//
// ## What was measured (2026-11-09, Chrome 156, `(default)`, `enerprise-mode` and `enter-mongo` of `firexport-test`,
// Korean and English (`?hl=en`) consoles, dark)
//
// The URL is `/project/{p}/firestore/databases/{db}/query-insights` (the tab "Query insights"). The three databases
// (Standard, Enterprise Native, MongoDB compatible) have **the same screen**. The nesting:
//
//   f7e-query-insights > div
//     fire-canvas-bar.fire-canvas-bar-left-content (margin-bottom 24px)
//       div.fire-canvas-bar-container                    display:flex; align-items:center; height 35.5px
//         div[fire-canvas-bar-right] (margin-left:auto, the right end)
//           fire-date-range-preset-picker > button.mat-mdc-menu-trigger   "Last 24 hours" + 11/8 - 11/9 (32px, a text-only button)
//         ← here (the last child, to the right of the period picker)
//     fire-card > mat-card
//       div.data-content   query-insights-time-series-selector ('Latency', 'Read operations': English in any language) + a chart
//       div > div.table-scroll-container > table#query-insights-table.mat-sort
//             fire-table-paginator > mat-paginator   (10 per page, "Items per page")
//
// There is no action row (`fire-card-action-bar`) inside the card, so the place is the row at the top of the screen,
// next to the period picker. The period (24 hours, 7 days, 30 days) is the menu of that button. **When the period
// changes, the console fetches the list again** (utils/queryInsights.ts).
//
// **Table**: rows are `tbody > tr.data-row`, and without queries there is a single `tr.mat-mdc-no-data-row` ("No data
// for the selected period." in a `td colspan=13`). Cells are the class `td.cdk-column-{name}` (the header texts are in
// the console's language):
//
//   select              checkbox (the queries to draw in the chart): not scraped
//   icon                the color dot of the chart: not scraped
//   query               span.query-text   the normalized query ('COLLECTION /fx_basic SELECT _none_ PageSize 300'), same in any language
//   executions          '57'               Executions
//   read_operations     '2909'             Read operations
//   latency             '42'               Average latency (ms): a rounded integer
//   errors              '0'                Errors
//   docs_read           '51.035'           Average docs scanned: up to three decimals
//   index_entries       ' 51.035 '         Average index entries read (with template whitespace around it)
//   results             '27.018'           Average results returned
//   docs_scanned_ratio  '1.89' · '-'        Docs scanned / Results returned: two decimals, '-' when the results are 0
//   index_entries_ratio '1.89' · '-'        Index entries scanned / Results returned
//   column_selector     the column selector button (fire-table-column-selector): not scraped
//
// The text of the number cells was the same in the Korean and English consoles (a thousands separator was never seen:
// the largest number that day had 4 digits). **A cell hidden with the column selector is not in the DOM**, and basic
// does not carry it (the same rule as the query builder following its column selector: it is the table as shown on
// screen). The headers are sort buttons (`mat-sort-header`, at first `aria-sort="none"`, the order of the response).
// When sorted, it is scraped in that order.
//
// **Paginator**: two buttons, `button.mat-mdc-paginator-navigation-{previous,next}` (no first and last). **Their
// aria-label is translated** (en 'Previous page', and the Korean for it in ko), so they are found by class
// (ui/tableWalk.ts). A button that cannot go anywhere has `aria-disabled="true"`. The label
// `.mat-mdc-paginator-range-label` is ko ` 1~10/100 `, en ` 1 – 10 of 100 `, and ` 0/0 ` for an empty table. **A page
// turn finishes within the page**: pressing next changes the rows of the same `tbody` synchronously, without a request
// (the console fetches the 100 at once and keeps them).
//
// ## What breaks if Google changes it
//
// - The screen (`f7e-query-insights`) and the row at the top (`fire-canvas-bar .fire-canvas-bar-container`): the gate
//   cannot find the place, and Export **does not appear at all** (silently). It does not attach anywhere wrong.
// - The table (`table#query-insights-table`), rows (`tr.data-row`) and the empty row (`tr.mat-mdc-no-data-row`):
//   `no query insights table` (alert), or the rows are not read and it is `no_rows` (alert). If the class of the empty
//   row changes, Export stays enabled on an empty table and ends with `no_rows`.
// - The cell classes (`cdk-column-*`) and `span.query-text`: **that column is missing from the basic file** (silently,
//   since unknown cells are not carried). If the query cell changes, the comparison of advanced blocks it with
//   `stale_capture`.
// - The classes and `aria-disabled` of the paginator: `no previous button`, `no next button`, or it scrapes only one
//   page and warns because there are fewer rows than the number in the label.
// - The label: if the number cannot be read, the check and the comparison of the count for advanced are skipped.

const ROOT_SELECTOR = 'f7e-query-insights'

/**
 * The place to attach Export: the flex box of the row at the top of the screen. The gate attaches it as the last child
 * (to the right of the period picker).
 */
const ANCHOR_SELECTOR = `${ROOT_SELECTOR} fire-canvas-bar .fire-canvas-bar-container`

const TABLE_SELECTOR = `${ROOT_SELECTOR} table#query-insights-table`

const ROW_SELECTOR = ':scope > tbody > tr.data-row'
const NO_DATA_ROW_SELECTOR = ':scope > tbody > tr.mat-mdc-no-data-row'

const PAGINATOR_SELECTOR = `${ROOT_SELECTOR} mat-paginator`
const RANGE_LABEL_SELECTOR = '.mat-mdc-paginator-range-label'

/**
 * The console's cell (class `cdk-column-{name}`) → the column name in the file. **This order is the order of the
 * columns in the file** (exactly the order on screen). The names are the same as in the advanced file
 * (`QueryInsightFileRow` in utils/queryInsights.ts). Cells that are not here (the checkbox, the color dot, the column
 * selector, cells Google may add) are not carried.
 */
export const QUERY_INSIGHTS_COLUMNS: ReadonlyArray<readonly [consoleColumn: string, fileColumn: string]> = [
  ['query', 'query'],
  ['executions', 'executions'],
  ['read_operations', 'readOperations'],
  ['latency', 'avgLatencyMs'],
  ['errors', 'errors'],
  ['docs_read', 'avgDocumentsScanned'],
  ['index_entries', 'avgIndexEntriesScanned'],
  ['results', 'avgResultsReturned'],
  ['docs_scanned_ratio', 'documentsScannedPerResult'],
  ['index_entries_ratio', 'indexEntriesScannedPerResult'],
]

/**
 * The row of the basic file: the columns are fixed English names, and the values are the text the console shows. Only
 * the cells on screen are carried (a cell hidden with the column selector has no key).
 */
export type QueryInsightsTableRow = { [fileColumn: string]: string }

export function findQueryInsightsExportAnchor(): Element | null {
  return document.querySelector(ANCHOR_SELECTOR)
}

function tableOf(): HTMLTableElement | null {
  return document.querySelector<HTMLTableElement>(TABLE_SELECTOR)
}

function rowsOf(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.querySelectorAll<HTMLTableRowElement>(ROW_SELECTOR))
}

/**
 * Whether to disable Export: `rows` means there are rows, `empty` means there are no queries in that period (the empty
 * row), and `unknown` means not drawn yet (does not block).
 */
export type QueryInsightsPresence = 'rows' | 'empty' | 'unknown'

export function readQueryInsightsPresence(): QueryInsightsPresence {
  const table = tableOf()

  if (table === null) {
    return 'unknown'
  }

  if (rowsOf(table).length > 0) {
    return 'rows'
  }

  return table.querySelector(NO_DATA_ROW_SELECTOR) !== null ? 'empty' : 'unknown'
}

/** The visible text of a cell: collapses whitespace to one space and trims both ends. */
function visibleText(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function readRow(row: Element, columns: ReadonlyArray<readonly [string, string]>): QueryInsightsTableRow {
  const values: QueryInsightsTableRow = {}

  for (const [consoleColumn, fileColumn] of columns) {
    const cell = row.querySelector(`:scope > td.cdk-column-${consoleColumn}`)

    // INFO: The query cell is the text of `span.query-text` (measured: it was the only thing in the cell). Without it,
    // the text of the cell.
    values[fileColumn] = visibleText(
      consoleColumn === 'query' ? (cell?.querySelector('span.query-text') ?? cell) : cell,
    )
  }

  return values
}

/**
 * The rows of the current page, in the row shape of the basic file. `[]` for an empty table (the empty row). Without a
 * table it throws `no query insights table` (our own fixed text, in the closed set of failure reasons of useApp). Which
 * cells are carried is decided by the **header**: a cell hidden with the column selector has neither a header nor
 * cells.
 */
export function scrapQueryInsightsPage(): QueryInsightsTableRow[] {
  const table = tableOf()

  if (table === null) {
    throw new Error('no query insights table')
  }

  const columns = QUERY_INSIGHTS_COLUMNS.filter(
    ([consoleColumn]) => table.querySelector(`:scope > thead th.cdk-column-${consoleColumn}`) !== null,
  )

  return rowsOf(table).map((row) => readRow(row, columns))
}

/**
 * The normalized query texts of this page, which advanced compares with the list it received (the same rule as the
 * comparison of row text).
 */
export function readQueryInsightsPageQueries(): string[] {
  const table = tableOf()

  if (table === null) {
    return []
  }

  return rowsOf(table).map((row) => {
    const cell = row.querySelector(':scope > td.cdk-column-query')

    return visibleText(cell?.querySelector('span.query-text') ?? cell)
  })
}

/** The total that the label gives. 0 for an empty table, null if it cannot be read. */
export function readQueryInsightsTotal(): number | null {
  const label = document.querySelector(`${PAGINATOR_SELECTOR} ${RANGE_LABEL_SELECTOR}`)?.textContent?.trim()

  if (label) {
    const total = rangeLabelTotal(label)

    if (total !== null) {
      return total
    }
  }

  return readQueryInsightsPresence() === 'empty' ? 0 : null
}

/**
 * The text that tells whether the page has changed: only the text of the table's rows (see the header comment of
 * ui/tableWalk.ts). The normalized texts of the queries in a response all differ (queries of the same shape are
 * gathered into one: "normalized query" in the documentation), so the row text of two pages cannot be the same.
 */
function pageSignature(): string {
  return tableOf()?.querySelector(':scope > tbody')?.textContent ?? ''
}

const WALKABLE: WalkableTable = {
  paginator: () => document.querySelector(PAGINATOR_SELECTOR),
  signature: pageSignature,
}

/**
 * Scrapes every page of the table: gives the shared walk (ui/tableWalk.ts) the paginator of this screen and the row
 * text. It goes back to the first page, scrapes page by page, and returns to the starting page after the last one.
 * Turning pages happens within the page, so nothing more is read from the database (see the header comment).
 */
export async function walkQueryInsightsPages<T>({
  signal,
  scrap,
  onPage,
  stillHere,
}: {
  signal?: AbortSignal
  scrap: () => T[]
  onPage: (rows: T[], progress: { rows: number; pages: number }) => void | Promise<void>
  stillHere: () => boolean
}): Promise<{ rows: number; pages: number }> {
  return walkTablePages({ table: WALKABLE, signal, scrap, onPage, stillHere })
}
