import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Harness for tests of the Firestore > Query insights screen (2026-11-09). It is a helper, not a test file: vitest
// collects only *.test.*. Used by test/queryInsightsPage.test.ts and test/queryInsightsApp.test.tsx.
//
// The model is reduced from what was measured (2026-11-09, Chrome 156, `firexport-test`, Korean and English consoles;
// see the header comment of queryInsights/page.ts). Things are found by tag and class (`f7e-query-insights`,
// `fire-canvas-bar .fire-canvas-bar-container`, `div[fire-canvas-bar-right]`, `table#query-insights-table`,
// `thead th.cdk-column-*`, `tr.data-row`, `tr.mat-mdc-no-data-row`, `td.cdk-column-*`, `span.query-text`,
// `mat-paginator` and the classes, `aria-disabled` and label of its buttons), so that nesting is as in the real console
// and the rest (the SVG of the checkboxes, the chart, sort arrows, Angular attributes) is left out.
//
// The paginator imitates **the measured page turn**: a press replaces the rows of the same `tbody` **on the spot
// (synchronously)** and updates the label and the `aria-disabled` of the buttons. There is no request. It has 10 per
// page and no first and last buttons. `paging: 'stuck'` never changes them (to test the guard of the walk).
//
// The default rows are the real response (test/fixtures/query-insights/default.aggregated.response.json, 12 queries)
// turned into **the text the console draws** (latency in rounded milliseconds; averages up to three decimals, without
// trailing zeros; ratios with two decimals, `-` when the results are 0). So the response of advanced and the table of
// basic speak of the same queries.
//
// **What this does not prove:** that the console has exactly this shape, and the text of large numbers with a thousands
// separator (the largest number seen that day had 4 digits).

export type Lang = 'en' | 'ko'

/** One row of the table, exactly the text the console draws. */
export type FakeInsightRow = {
  query: string
  executions: string
  readOperations: string
  latency: string
  errors: string
  docsRead: string
  indexEntries: string
  results: string
  docsRatio: string
  indexRatio: string
}

const COLUMNS: Array<[consoleColumn: string, key: keyof FakeInsightRow, en: string, ko: string]> = [
  ['query', 'query', 'Query', '쿼리'],
  ['executions', 'executions', 'Executions', '실행'],
  ['read_operations', 'readOperations', 'Read operations', '읽기 작업'],
  ['latency', 'latency', 'Average latency (ms)', '평균 지연 시간(밀리초)'],
  ['errors', 'errors', 'Errors', '오류'],
  ['docs_read', 'docsRead', 'Average docs scanned', '스캔된 평균 문서 수'],
  ['index_entries', 'indexEntries', 'Average index entries read', '읽은 평균 색인 항목 수'],
  ['results', 'results', 'Average results returned', '반환된 평균 결과 수'],
  ['docs_scanned_ratio', 'docsRatio', 'Docs scanned / Results returned', '스캔된 문서/반환된 결과'],
  ['index_entries_ratio', 'indexRatio', 'Index entries scanned / Results returned', '스캔된 색인 항목/반환된 결과'],
]

export const PAGE_SIZE = 10

export function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/query-insights/${name}`), 'utf8')
}

/** The queries of the real response (12, in the order of the response). */
export function fixtureQueries(): Array<{ [key: string]: any }> {
  return JSON.parse(fixture('default.aggregated.response.json')).topQueries.queries
}

/**
 * The text with which the console draws an average: up to three decimals, without trailing zeros (measured: `51.035`,
 * `138.5`, `77`).
 */
function average(value: number | undefined): string {
  return String(Number((value ?? 0).toFixed(3)))
}

function ratio(scanned: number | undefined, results: number | undefined): string {
  return results ? (Number(scanned ?? 0) / results).toFixed(2) : '-'
}

/** The real response → the rows the console draws. */
export function rowsFromFixture(): FakeInsightRow[] {
  return fixtureQueries().map((query) => ({
    query: query.text,
    executions: String(Number(query.execCount ?? 0)),
    readOperations: String(Number(query.totalReadOperations ?? 0)),
    latency: String(Math.round(Number(String(query.avgExecutionDuration ?? '0s').slice(0, -1)) * 1000)),
    errors: String(Number(query.errorCount ?? 0)),
    docsRead: average(query.avgDocumentsScanned),
    indexEntries: average(query.avgIndexEntriesScanned),
    results: average(query.avgResultsReturned),
    docsRatio: ratio(query.avgDocumentsScanned, query.avgResultsReturned),
    indexRatio: ratio(query.avgIndexEntriesScanned, query.avgResultsReturned),
  }))
}

export type QueryInsightsPageOptions = {
  rows?: FakeInsightRow[]
  lang?: Lang
  /**
   * The cells hidden with the column selector (the console's cell names): neither the header nor the cells are drawn
   * (measured: a hidden cell is not in the DOM).
   */
  hidden?: string[]
  /** The starting page (from 0). */
  page?: number
  paging?: 'sync' | 'stuck'
  /** The table is not drawn yet: only the row at the top is there. */
  noTable?: boolean
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function rangeLabel(lang: Lang, start: number, end: number, total: number): string {
  if (total === 0) {
    return ' 0/0 '
  }

  return lang === 'ko' ? ` ${start}~${end}/${total} ` : ` ${start} – ${end} of ${total} `
}

/** Draws the screen under `host`. Returns a function that tells the page on screen now, and the tbody of the table. */
export function mountQueryInsightsPage(host: HTMLElement, options: QueryInsightsPageOptions = {}) {
  const { rows = rowsFromFixture(), lang = 'ko', hidden = [], paging = 'sync', noTable = false } = options
  const columns = COLUMNS.filter(([consoleColumn]) => !hidden.includes(consoleColumn))
  let page = options.page ?? 0
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1)

  const head = [
    '<th class="mat-mdc-header-cell cdk-header-cell cdk-column-select mat-column-select"></th>',
    '<th class="mat-mdc-header-cell cdk-header-cell cdk-column-icon mat-column-icon"></th>',
    ...columns.map(
      ([consoleColumn, , en, ko]) =>
        `<th class="mat-sort-header mat-mdc-header-cell cdk-header-cell cdk-column-${consoleColumn} mat-column-${consoleColumn}" aria-sort="none"><div class="mat-sort-header-container"><div class="mat-sort-header-content">${lang === 'ko' ? ko : en}</div></div></th>`,
    ),
    '<th class="mat-mdc-header-cell cdk-header-cell table-column-selector-cell cdk-column-column_selector"><button aria-label="열 선택기 열기"><mat-icon>view_column</mat-icon></button></th>',
  ].join('')

  host.innerHTML = `<f7e-query-insights><div>
    <fire-canvas-bar class="fire-canvas-bar-left-content"><div class="fire-canvas-bar-container"><div fire-canvas-bar-right=""><fire-date-range-preset-picker><button class="mat-mdc-menu-trigger a11y-unstyled"><i class="google-symbols date-range-icon">date_range</i>${lang === 'ko' ? '지난 24시간' : 'Last 24 hours'}</button></fire-date-range-preset-picker></div></div></fire-canvas-bar>
    <fire-card><mat-card class="mat-mdc-card"><div class="data-content"><query-insights-time-series-selector></query-insights-time-series-selector></div>
    ${
      noTable
        ? ''
        : `<div><div class="table-scroll-container"><table id="query-insights-table" class="mat-mdc-table cdk-table mat-sort fire-table"><thead><tr>${head}</tr></thead><tbody></tbody></table></div>
      <fire-table-paginator><mat-paginator class="mat-mdc-paginator"><div class="mat-mdc-paginator-range-label"></div>
        <button class="mat-mdc-paginator-navigation-previous" aria-label="${lang === 'ko' ? '이전 페이지' : 'Previous page'}"></button>
        <button class="mat-mdc-paginator-navigation-next" aria-label="${lang === 'ko' ? '다음 페이지' : 'Next page'}"></button>
      </mat-paginator></fire-table-paginator></div>`
    }
    </mat-card></fire-card></div></f7e-query-insights>`

  const table = host.querySelector('table#query-insights-table')
  const tbody = table?.querySelector('tbody') ?? null
  const label = host.querySelector('.mat-mdc-paginator-range-label')
  const previous = host.querySelector<HTMLButtonElement>('.mat-mdc-paginator-navigation-previous')
  const next = host.querySelector<HTMLButtonElement>('.mat-mdc-paginator-navigation-next')

  const render = () => {
    if (!tbody || !label || !previous || !next) {
      return
    }

    const slice = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

    tbody.innerHTML =
      rows.length === 0
        ? `<tr class="mat-row cdk-no-data-row mat-mdc-no-data-row mat-mdc-row"><td class="mat-cell cdk-no-data-cell" colspan="13"><span>${lang === 'ko' ? '선택한 기간에는 데이터가 없습니다.' : 'No data for the selected period.'}</span></td></tr>`
        : slice
            .map(
              (row) =>
                `<tr class="mat-mdc-row cdk-row fire-table-row data-row"><td class="mat-mdc-cell cdk-cell cdk-column-select"><mat-checkbox><input type="checkbox"></mat-checkbox></td><td class="mat-mdc-cell cdk-cell cdk-column-icon"><fire-ac-icon><svg></svg></fire-ac-icon></td>${columns
                  .map(([consoleColumn, key]) =>
                    consoleColumn === 'query'
                      ? `<td class="mat-mdc-cell cdk-cell query-column cdk-column-query"><span class="query-text">${escapeHtml(row.query)}</span></td>`
                      : `<td class="mat-mdc-cell cdk-cell number-column cdk-column-${consoleColumn}">${consoleColumn === 'index_entries' ? ` ${row[key]} ` : row[key]}</td>`,
                  )
                  .join('')}<td class="mat-mdc-cell cdk-cell cdk-column-column_selector"></td></tr>`,
            )
            .join('')

    label.textContent = rangeLabel(lang, page * PAGE_SIZE + 1, page * PAGE_SIZE + slice.length, rows.length)
    previous.setAttribute('aria-disabled', String(page <= 0))
    next.setAttribute('aria-disabled', String(page >= lastPage))
  }

  previous?.addEventListener('click', () => {
    if (paging === 'stuck' || page <= 0) {
      return
    }

    page -= 1
    render()
  })

  next?.addEventListener('click', () => {
    if (paging === 'stuck' || page >= lastPage) {
      return
    }

    page += 1
    render()
  })

  render()

  return { currentPage: () => page, tbody }
}
