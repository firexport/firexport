import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { useFirestoreApp } from '../../entrypoints/app.content/firestore/useApp'
import type { ExportSurface } from '../../entrypoints/app.content/firestore/useApp'

// The harness for testing the useFirestoreApp hook. It is a helper, not a test file: vitest collects only *.test.*, so
// this file is not run directly. test/useApp.export.test.ts uses it, and the API is kept small so that other suites can
// use it too.
//
// Two premises.
// - It works only in the happy-dom environment. The first line of the test file that uses it must be
//   @vitest-environment happy-dom.
// - setup.ts replaces URL.createObjectURL with vi.fn(() => 'blob:test'). captureDownloads reads the Blob back from the
//   last call of that mock.

export type StubLicense = { licenseKey: string; instanceId: string; licenseKeyId: number | null }

export type TrackCall = { event: string; props: { [key: string]: any }; accountEmail: string | null }

/**
 * Stands in for the background with a single fakeBrowser message listener. It must be called **before** mounting the
 * hook, so that requestGetLicense and requestGetValidatedLicense of the mount effect get an answer.
 *
 * INFO: sendMessage of fake-browser 2.0.1 does not use the value of the Promise returned by the listener as the
 * response. Answering with `(msg) => Promise.resolve({ data })` makes sendMessage resolve to undefined, and requestXxx
 * dies on accessing response.error. The response is delivered only by calling sendResponse and returning true.
 * Returning true without calling sendResponse leaves sendMessage pending forever, and that is the neverResolveLicense
 * mode (the hook's license stays undefined).
 *
 * The return value is the list of recorded track calls. The array reference stays live, so read it after the export.
 */
export function stubBackground({
  license = null,
  validatedLicense = license,
  neverResolveLicense = false,
  licenseError,
}: {
  /** The value returned by getLicense and getValidatedLicense. null means the basic plan. */
  license?: StubLicense | null
  /**
   * A different value to answer for getValidatedLicense only. If omitted, it is the same as license (the existing
   * behavior).
   */
  validatedLicense?: StubLicense | null
  /** If true, the two license requests never settle. The rest, such as track, answer normally. */
  neverResolveLicense?: boolean
  /**
   * If set, the two license requests are answered with an { error } envelope. This is the mode in which
   * requestGetLicense throws.
   */
  licenseError?: string
} = {}): TrackCall[] {
  const trackCalls: TrackCall[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    const type = message?.type

    if (type === 'getLicense' || type === 'getValidatedLicense') {
      if (licenseError !== undefined) {
        sendResponse({ error: licenseError })
      } else if (!neverResolveLicense) {
        sendResponse({ data: type === 'getValidatedLicense' ? validatedLicense : license })
      }
      return true
    }

    if (type === 'track') {
      trackCalls.push({
        event: message.data.event,
        props: message.data.props,
        accountEmail: message.data.accountEmail ?? null,
      })
      sendResponse({ data: null })
      return true
    }

    // Other messages are answered with a success envelope too, so that requestXxx does not die on accessing
    // response.error.
    sendResponse({ data: null })
    return true
  })

  return trackCalls
}

/** React warns when waiting happens outside act, so a few macrotasks are flushed wrapped in act. */
export async function flushAsync(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0)
      })
    })
  }
}

/**
 * Mounts a 1-pixel component that calls useFirestoreApp with createRoot, and returns after flushing long enough for the
 * two license requests of the mount effect to settle. stubBackground must be called first: without a listener,
 * sendMessage throws 'No listeners available'.
 *
 * It does not hang in the neverResolveLicense mode either, because it does not wait for a particular state but only
 * runs a few macrotasks (in that mode license stays undefined).
 *
 * INFO: The container is not attached to the document. renderConsolePage replaces the whole body.innerHTML, so an
 * attached React tree would silently be wiped out.
 *
 * `surface` is passed to the hook as is. If omitted, it is the hook's default (`'query-builder'`), so earlier callers
 * are unchanged. The export of the Enterprise query editor (2026-09-24) passes `'pipeline'`.
 */
export async function renderFirestoreHook(surface?: ExportSurface) {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  let latest: ReturnType<typeof useFirestoreApp> | null = null

  function Probe() {
    latest = useFirestoreApp(surface)
    return null
  }

  const root = createRoot(document.createElement('div'))

  await act(async () => {
    root.render(<Probe />)
  })

  await flushAsync()

  return {
    /**
     * The hook's return value from the last render. onExport and the others are new functions on every state change, so
     * read them again each time.
     */
    current: () => {
      if (latest === null) {
        throw new Error('hook not rendered')
      }
      return latest
    },
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
    },
  }
}

/**
 * Intercepts the downloads made by the export functions. Replaces HTMLAnchorElement.prototype.click with a spy and
 * records { filename, blob } on every click.
 *
 * In every export function createObjectURL → a.click() alternate strictly once each, so the last createObjectURL call
 * at the time of the click is the Blob of that anchor. With restoreMocks: true, the spy is restored automatically for
 * every test.
 */
export function captureDownloads() {
  const downloads: Array<{ filename: string; blob: Blob }> = []

  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const [blob] = vi.mocked(URL.createObjectURL).mock.calls.at(-1) ?? []

    if (!(blob instanceof Blob)) {
      throw new Error('no URL.createObjectURL(Blob) call before a.click()')
    }

    downloads.push({ filename: this.download, blob })
  })

  return downloads
}

/**
 * Moves happy-dom's window to the URL of the Firebase Console query view. useFirestoreApp.onExport reads query /
 * scopeType / scopeName from the search params of location.href.
 *
 * It uses window.happyDOM.setURL (the DetachedWindowAPI that happy-dom exposes to the vitest environment), which
 * changes only the URL without navigating.
 *
 * Three were added on 2026-09-24 (`database`, `dataPath` and `view`, plus `query: null`) to make the URLs of the
 * Enterprise query editor. The measured shapes: Native is `.../databases/{db}/data[/~2Fpath]?view=editor-view`; Mongo
 * is `.../data` or `.../data/~2Fabc` without view, or with old parameters that came along when the database was
 * switched (`view=query-view&scopeName=…&query=…`). **With all three omitted, the URL does not differ from before by a
 * single character** (`.../databases/-default-/data/query?query=…`).
 */
export function setConsoleUrl({
  query = '',
  scopeType,
  scopeName,
  project = 'demo',
  database = '-default-',
  dataPath = '/query',
  view,
}: {
  /** If null, the parameter is left out of the URL entirely, as in editor URLs, which do not have it. */
  query?: string | null
  /**
   * If omitted, the parameter is left out of the URL entirely. Used to go through the path with useApp's defaults
   * ('collection'/'/').
   */
  scopeType?: string
  scopeName?: string
  /**
   * The project id in the URL. The cache key on the reading side makes its `projects/{project}/databases/(default)`
   * prefix from it, so a test that fills the cache from a real fixture (`firexport-test`) must set this to match for
   * the cache to hit.
   */
  project?: string
  /** The database segment of the URL. The default database is `-default-` in the URL (`(default)` on the wire). */
  database?: string
  /**
   * The path after `/data`. The default is `/query`, as before. The editor uses values such as `''` or `/~2Ffx_types`.
   */
  dataPath?: string
  /** The `view` parameter (`editor-view`, `query-view`, `panel-view`). Not added if omitted. */
  view?: string
}) {
  const url = new URL(
    `https://console.firebase.google.com/u/0/project/${project}/firestore/databases/${database}/data${dataPath}`,
  )

  if (view !== undefined) {
    url.searchParams.set('view', view)
  }

  if (query !== null) {
    url.searchParams.set('query', query)
  }

  if (scopeType !== undefined) {
    url.searchParams.set('scopeType', scopeType)
  }

  if (scopeName !== undefined) {
    url.searchParams.set('scopeName', scopeName)
  }

  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(url.href)
}

/**
 * Draws a fake single-page console DOM into body. Both paginator buttons have aria-disabled="true", so scrapQueryResult
 * finishes without moving between pages (timers). For that reason hook tests must not use fake timers.
 *
 * The cell text goes through scrapTable's detect/parse as is. The rules are the way the console draws it: strings are
 * wrapped in quotes as in `"kim"`, numbers are bare as in `30`, and a Document ID is bare text. It also still holds
 * that scrapTable drops rows whose cells are all empty and a single row that has only the Document ID column.
 */
export function renderConsolePage({
  headers,
  rows,
  totalLabel,
}: {
  headers: string[]
  /** An array of cell texts per row, in the same order as the headers. */
  rows: string[][]
  /** A range label of the shape '1 - 2 / 2'. If omitted, the label element is not drawn at all. */
  totalLabel?: string
}) {
  const headerHtml = headers.map((header) => `<th>${header}</th>`).join('')
  const bodyHtml = rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')
  const labelHtml = totalLabel === undefined ? '' : `<div class="mat-mdc-paginator-range-label">${totalLabel}</div>`

  document.body.innerHTML = `
    <table>
      <thead><tr>${headerHtml}</tr></thead>
      <tbody>${bodyHtml}</tbody>
    </table>
    <mat-paginator>
      ${labelHtml}
      <button aria-label="Previous page" aria-disabled="true"></button>
      <button aria-label="Next page" aria-disabled="true"></button>
    </mat-paginator>
  `
}

/**
 * Draws the results area of the Enterprise query editor (measured 2026-09-24, Native `enerprise-mode` and Mongo
 * `enter-mongo` of `firexport-test`, Chrome 153, Korean console) into body as a single page. As in renderConsolePage,
 * both paginator buttons have aria-disabled="true", so scraping finishes without timers. Do not use fake timers.
 *
 * It has exactly the measured shape:
 *
 * - Inside `f7e-single-panel-data-explorer` there are the title row (`div.fire-canvas-bar-container` > `h2.title` "쿼리
 *   결과" ("Query results") + `span[fire-canvas-bar-right]`), `f7e-data-table > table.mat-mdc-table` and `mat-paginator`.
 * - The class of a header th tells the role of the column. The column that says which document a result is has
 *   `mat-column-fbc_6` (the number changes). Its header text is ' 문서 이름 ' ("Document name") in Native (**it is
 *   translated**) and ' __id ' in Mongo. Field columns are `mat-column-field_{name}` with the header text ' {name} '.
 *   The th of the last one, `mat-column-action`, holds a single `<span class="cdk-visually-hidden">작업</span>`
 *   ("Actions"), and its td holds `<f7e-enterprise-document-action-menu><button>`.
 * - A cell's textContent is ' … ', wrapped in one template space on each side (`' "/fx_basic/b4" '`,
 *   `' ObjectId(66f2…) '`, `' "item 4" '`, `' true '`, `' 4002 '`, `' 2026년 8월 24일 오전 10시 16분 9초 UTC+9 '`, a date and
 *   time in Korean). The helper adds the spaces, so pass only the inner text in `rows`.
 * - Without results, one notice row with a single cell is drawn in tbody (label `0~0/0`). An empty `rows` draws it. The
 *   classes of that row, `cdk-no-data-row cdk-row mat-mdc-no-data-row mat-mdc-row mdc-data-table__row`, were measured
 *   on 2026-09-25 (for the check that turns Export off on an empty result, readResultPresence in util.ts). **It has
 *   `mat-mdc-row` too**: trusting that as the class of a result row would read an empty result as results.
 *
 * **Not measured**: the shape of a cell for a field the document does not have. Here it is drawn as an empty td without
 * even the spaces (scraping gives `''` either way). The text of the notice row and the attributes of the ⋮ button were
 * not measured either; no code reads them.
 */
export function renderEditorPage({
  identity = '문서 이름',
  identityColumn = 'fbc_6',
  fields,
  rows,
  totalLabel,
}: {
  /**
   * The header text of the column that says which document a result is. ' 문서 이름 ' ("Document name" in Korean) in
   * Native, ' __id ' in Mongo. If null, the column does not exist (aggregation results).
   */
  identity?: string | null
  /** `mat-column-{id}` of that column. The number changes, as measured: `fbc_6`, `fbc_9`. */
  identityColumn?: string
  /** The names of the field columns. Pass them in the order the console draws them (by name). */
  fields: string[]
  /**
   * The inner cell texts per row. With identity, it is the first cell, followed by the order of fields. The helper adds
   * the action cell.
   */
  rows: string[][]
  /** A range label of the shape '1~4/4'. If omitted, the label element is not drawn at all. */
  totalLabel?: string
}) {
  const labelHtml = totalLabel === undefined ? '' : `<div class="mat-mdc-paginator-range-label">${totalLabel}</div>`

  document.body.innerHTML = `
    <f7e-single-panel-data-explorer>
      <div class="fire-canvas-bar-container">
        <h2 class="title">쿼리 결과</h2>
        <span fire-canvas-bar-right></span>
      </div>
      <f7e-data-table>
        <table class="mat-mdc-table">
          <thead><tr class="mat-mdc-header-row"></tr></thead>
          <tbody class="mdc-data-table__content"></tbody>
        </table>
      </f7e-data-table>
      <mat-paginator>
        ${labelHtml}
        <button aria-label="Previous page" aria-disabled="true"></button>
        <button aria-label="Next page" aria-disabled="true"></button>
      </mat-paginator>
    </f7e-single-panel-data-explorer>
  `

  const headerRow = document.querySelector('f7e-data-table thead tr')
  const tbody = document.querySelector('f7e-data-table tbody')

  if (!headerRow || !tbody) {
    throw new Error('renderEditorPage: could not draw the table skeleton')
  }

  const columnIds = [
    ...(identity === null ? [] : [identityColumn]),
    ...fields.map((field) => `field_${field}`),
    'action',
  ]
  const columnClass = (tag: 'th' | 'td', id: string) =>
    `mat-mdc-${tag === 'th' ? 'header-cell' : 'cell'} cdk-column-${id} mat-column-${id}`

  const headerTexts = [...(identity === null ? [] : [identity]), ...fields]

  for (const [i, text] of headerTexts.entries()) {
    const th = document.createElement('th')
    th.className = columnClass('th', columnIds[i] ?? '')
    th.textContent = ` ${text} `
    headerRow.append(th)
  }

  const actionTh = document.createElement('th')
  actionTh.className = columnClass('th', 'action')
  actionTh.innerHTML = '<span class="cdk-visually-hidden">작업</span>'
  headerRow.append(actionTh)

  if (rows.length === 0) {
    const tr = document.createElement('tr')
    tr.className = 'cdk-no-data-row cdk-row mat-mdc-no-data-row mat-mdc-row mdc-data-table__row'
    const td = document.createElement('td')
    td.colSpan = columnIds.length
    td.textContent = '일치하는 결과 없음'
    tr.append(td)
    tbody.append(tr)
    return
  }

  for (const cells of rows) {
    const tr = document.createElement('tr')
    tr.className = 'mat-mdc-row'

    for (const [i, text] of cells.entries()) {
      const td = document.createElement('td')
      td.className = columnClass('td', columnIds[i] ?? '')
      td.textContent = text === '' ? '' : ` ${text} `
      tr.append(td)
    }

    const actionTd = document.createElement('td')
    actionTd.className = columnClass('td', 'action')
    actionTd.innerHTML =
      '<f7e-enterprise-document-action-menu><button type="button"></button></f7e-enterprise-document-action-menu>'
    tr.append(actionTd)
    tbody.append(tr)
  }
}
