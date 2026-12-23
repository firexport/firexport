/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MONGO_ID_COLUMN,
  createScrapeTrace,
  readPipelineTableIsMongo,
  scrapPipelineTable,
  scrapTable,
  streamQueryResult,
} from '../entrypoints/app.content/firestore/util'

// **regression test.** The part of basic that scrapes the result table of the Firestore Enterprise query editor
// (`f7e-data-table`) (`scrapPipelineTable` and `readPipelineTableIsMongo` in firestore/util.ts, and the `scrap` option
// of `streamQueryResult`; 2026-09-24).
//
// The DOM here is **a reduced version of what was measured in the real console on 2026-09-24** (firexport-test, Native
// DB `enerprise-mode`, MongoDB-compatible DB `enter-mongo`, Chrome 153, Korean console). Even so, a pass of this test
// does **not** mean that it works in the real console: the selectors, classes and header texts are all Google's
// strings, and the Tier 1/2 harness does not cover the editor yet. This file only pins how our code reads the shape we
// measured.
//
// Measurements carried over:
//  - The th class of each column tells its role: the column that identifies the result is `mat-column-fbc_6` (the
//    number changes), a field column is `mat-column-field_{name}`, and the ⋮ menu column is `mat-column-action` (its th
//    is `<span class="cdk-visually-hidden">작업</span>`, "Actions", and its td holds a button inside
//    `f7e-enterprise-document-action-menu`).
//  - The textContent of headers and cells is surrounded by one template space on each side (`' 문서 이름 '`,
//    `' "/fx_basic/b4" '`, `' 4002 '`).
//  - The header of the identifying column is **translated** in Native (`' 문서 이름 '`, "Document name"). In Mongo it is '
//    __id ' and the cell is ' ObjectId(66f2…) '.
//  - With no results, tbody has one notice row with a single cell, and the label is '0~0/0'.
//  - The paginator is the same as in the query builder (aria-label and aria-disabled of Previous/Next page, the label
//    '1~50/120').
// Anything that was not measured is noted where it appears.

/** One column. `id` is the id in `mat-column-{id}`, and `header` is the raw HTML inside the th (spaces included). */
type Col = { id: string; header: string }

const NATIVE_ID: Col = { id: 'fbc_6', header: ' 문서 이름 ' }
const MONGO_ID: Col = { id: 'fbc_6', header: ' __id ' }
const ACTION: Col = { id: 'action', header: '<span class="cdk-visually-hidden">작업</span>' }

function field(name: string): Col {
  return { id: `field_${name}`, header: ` ${name} ` }
}

// INFO: Neighboring classes such as `mat-mdc-header-cell` and `cdk-column-*` are just the usual look of Angular
// Material, not carried over from a measurement. They are put next to it on purpose, to show that the role is told by
// the `mat-column-` class alone.
function th(col: Col) {
  return `<th class="mat-mdc-header-cell cdk-header-cell cdk-column-${col.id} mat-column-${col.id}">${col.header}</th>`
}

function td(col: Col, inner: string) {
  return `<td class="mat-mdc-cell cdk-cell cdk-column-${col.id} mat-column-${col.id}">${inner}</td>`
}

// INFO: The icon text inside the button (`more_vert`) was not measured. It is there to show that text in a button does
// not count as content of the row.
const MENU =
  '<f7e-enterprise-document-action-menu><button type="button"><mat-icon>more_vert</mat-icon></button></f7e-enterprise-document-action-menu>'

/**
 * One result row. `values` go in order into the columns other than action, surrounded by one space on each side as in
 * the console. The cell of the action column gets the ⋮ menu.
 */
function resultRow(cols: Col[], values: string[]) {
  const dataCols = cols.filter((col) => col.id !== 'action')

  if (values.length !== dataCols.length) {
    throw new Error(`fixture: ${dataCols.length} values expected, got ${values.length}`)
  }

  return `<tr class="mat-mdc-row">${cols
    .map((col) => (col.id === 'action' ? td(col, MENU) : td(col, ` ${values[dataCols.indexOf(col)]} `)))
    .join('')}</tr>`
}

function paginatorHtml(label: string, { prevDisabled = true, nextDisabled = true } = {}) {
  return `<mat-paginator>
    <div class="mat-mdc-paginator-range-label"> ${label} </div>
    <button aria-label="Previous page" aria-disabled="${prevDisabled}"></button>
    <button aria-label="Next page" aria-disabled="${nextDisabled}"></button>
  </mat-paginator>`
}

/** The editor screen. The result box holds the title, the column picker, the table and the paginator. */
function editorHtml({ cols, rows, label }: { cols: Col[]; rows: string[]; label?: string }) {
  return `<f7e-single-panel-data-explorer>
    <div class="fire-canvas-bar-container">
      <h2 class="title">쿼리 결과</h2>
      <span fire-canvas-bar-right></span>
    </div>
    <f7e-data-table>
      <table class="mat-mdc-table">
        <thead><tr class="mat-mdc-header-row">${cols.map(th).join('')}</tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
    </f7e-data-table>
    ${label === undefined ? '' : paginatorHtml(label)}
  </f7e-single-panel-data-explorer>`
}

/**
 * The query builder table of a Standard DB. Unlike the editor it has no `f7e-data-table` (measured: the query builder
 * is `f7e-query-view`).
 */
function queryBuilderHtml(rows: Array<[string, string]>) {
  return `<f7e-query-view>
    <table>
      <thead><tr><th> Document ID </th><th> name </th></tr></thead>
      <tbody>${rows.map(([id, name]) => `<tr><td> ${id} </td><td> ${name} </td></tr>`).join('')}</tbody>
    </table>
  </f7e-query-view>`
}

const NATIVE_COLS = [NATIVE_ID, field('name'), field('qty'), ACTION]

afterEach(() => {
  document.body.innerHTML = ''
})

describe('scrapPipelineTable', () => {
  it('throws no table when there is no f7e-data-table, and does not read the query builder table even if there is one', () => {
    expect(() => scrapPipelineTable()).toThrow('no table')

    document.body.innerHTML = queryBuilderHtml([['u1', '"kim"']])

    expect(() => scrapPipelineTable()).toThrow('no table')
  })

  it('reads only the table inside f7e-data-table even when a query builder table is in the same document', () => {
    // A Standard DB has no f7e-single-panel-data-explorer, so a screen that really has both was never measured. This
    // only checks that the selector is narrowed to `f7e-data-table table`: if it took the first `table` in the
    // document, this test would go red.
    document.body.innerHTML =
      queryBuilderHtml([['std', '"builder"']]) +
      editorHtml({ cols: NATIVE_COLS, rows: [resultRow(NATIVE_COLS, ['"/fx_basic/b4"', '"item 4"', '4002'])] })

    expect(scrapPipelineTable()).toEqual([{ 'Document ID': '/fx_basic/b4', name: 'item 4', qty: 4002 }])
  })

  describe('the column that identifies the result', () => {
    it('names the document name column of Native Document ID, and decodes the quoted path as a JSON string, keeping its leading slash', () => {
      document.body.innerHTML = editorHtml({
        cols: NATIVE_COLS,
        rows: [
          resultRow(NATIVE_COLS, ['"/fx_basic/b4"', '"item 4"', '4002']),
          // Documents of a subcollection, as in collection group results, also have the full path.
          resultRow(NATIVE_COLS, ['"/fx_basic/b4/sub/s1"', '"sub"', '1']),
          // Quotes in the ID itself are decoded on the assumption that the console draws them escaped as in JSON (this
          // ID shape was not measured).
          resultRow(NATIVE_COLS, ['"/fx_ids/q\\"1"', '"quoted"', '2']),
        ],
      })

      expect(scrapPipelineTable()).toEqual([
        { 'Document ID': '/fx_basic/b4', name: 'item 4', qty: 4002 },
        { 'Document ID': '/fx_basic/b4/sub/s1', name: 'sub', qty: 1 },
        { 'Document ID': '/fx_ids/q"1', name: 'quoted', qty: 2 },
      ])
    })

    it('takes the ID from the raw text (textContent), not innerText, and strips only one template space on each side, so spaces of the ID itself stay', () => {
      // The same rule as for the Document ID of the query builder. This ID shape was never measured in the editor.
      document.body.innerHTML = editorHtml({
        cols: NATIVE_COLS,
        rows: [resultRow(NATIVE_COLS, ['"/fx_ids/a  b "', '"x"', '1'])],
      })

      expect(scrapPipelineTable()).toEqual([{ 'Document ID': '/fx_ids/a  b ', name: 'x', qty: 1 }])
    })

    it('leaves quotes that do not decode as a JSON string as they are', () => {
      document.body.innerHTML = editorHtml({
        cols: NATIVE_COLS,
        rows: [resultRow(NATIVE_COLS, ['"/fx_ids/a"b"', '"x"', '1'])],
      })

      expect(scrapPipelineTable()).toEqual([{ 'Document ID': '"/fx_ids/a"b"', name: 'x', qty: 1 }])
    })

    it('finds the column by class, not by header text: it is Document ID even with another number and a header in another language', () => {
      // Only the Korean `' 문서 이름 '` ("Document name") was measured. The English header text and fbc_9 here were not;
      // this only checks that the code does not rely on the text.
      const cols = [{ id: 'fbc_9', header: ' Document name ' }, field('name'), ACTION]
      document.body.innerHTML = editorHtml({ cols, rows: [resultRow(cols, ['"/fx_basic/b1"', '"item 1"'])] })

      expect(scrapPipelineTable()).toEqual([{ 'Document ID': '/fx_basic/b1', name: 'item 1' }])
    })

    it('names the __id column of Mongo _id, keeps ObjectId(…) exactly as the console shows it, and decodes a quoted string id', () => {
      const cols = [MONGO_ID, field('s'), field('b'), ACTION]
      document.body.innerHTML = editorHtml({
        cols,
        rows: [
          resultRow(cols, ['ObjectId(66f2a1b2c3d4e5f607182930)', '"str"', 'true']),
          resultRow(cols, ['"coJR02V3ATVABTdzxY1N"', '"plain id"', 'false']),
        ],
      })

      expect(MONGO_ID_COLUMN).toBe('_id')
      expect(scrapPipelineTable()).toEqual([
        { _id: 'ObjectId(66f2a1b2c3d4e5f607182930)', s: 'str', b: true },
        { _id: 'coJR02V3ATVABTdzxY1N', s: 'plain id', b: false },
      ])
    })
  })

  describe('field cells', () => {
    // The rules that turn console text into values are **the same detect/parse** as in scrapTable of the query builder.
    // Of the cell text shapes, string, number, boolean and date ('… UTC+9') were measured in the editor. The null, map,
    // array, geopoint and empty string shapes simply follow the query builder's rules (whether the editor draws them
    // that way was never measured).
    const CELLS: Array<[string, string, unknown]> = [
      ['s', '"item 4"', 'item 4'],
      ['empty_s', '""', ''],
      ['i', '4002', 4002],
      ['d', '1.5', 1.5],
      ['t', 'true', true],
      ['f', 'false', false],
      ['n', 'null', null],
      ['m', '{k: "v"}', { k: 'v' }],
      ['a', '[1, 2]', [1, 2]],
      ['ts', '2026년 8월 24일 오전 10시 16분 9초 UTC+9', '2026년 8월 24일 오전 10시 16분 9초 UTC+9'],
      ['geo', '[37° N, 127° E]', '[37° N, 127° E]'],
      ['oid', 'ObjectId(66f2a1b2c3d4e5f607182931)', 'ObjectId(66f2a1b2c3d4e5f607182931)'],
    ]

    it('decodes quoted strings, turns numbers, booleans, null, maps and arrays into values, and leaves display text such as dates and geopoints as it is', () => {
      const cols = [NATIVE_ID, ...CELLS.map(([name]) => field(name)), ACTION]
      document.body.innerHTML = editorHtml({
        cols,
        rows: [resultRow(cols, ['"/fx_types/t1"', ...CELLS.map(([, text]) => text)])],
      })

      expect(scrapPipelineTable()).toEqual([
        { 'Document ID': '/fx_types/t1', ...Object.fromEntries(CELLS.map(([name, , value]) => [name, value])) },
      ])
    })

    it('gives the same values as scrapTable when the same text is drawn in a query builder table', () => {
      const cols = [NATIVE_ID, ...CELLS.map(([name]) => field(name)), ACTION]
      document.body.innerHTML = editorHtml({
        cols,
        rows: [resultRow(cols, ['"/fx_types/t1"', ...CELLS.map(([, text]) => text)])],
      })
      const [editorRow] = scrapPipelineTable()

      document.body.innerHTML = `<table>
        <thead><tr><th> Document ID </th>${CELLS.map(([name]) => `<th> ${name} </th>`).join('')}</tr></thead>
        <tbody><tr><td> t1 </td>${CELLS.map(([, text]) => `<td> ${text} </td>`).join('')}</tr></tbody>
      </table>`
      const [builderRow] = scrapTable()

      const { 'Document ID': _editorId, ...editorFields } = editorRow ?? {}
      const { 'Document ID': _builderId, ...builderFields } = builderRow ?? {}

      expect(editorFields).toEqual(builderFields)
    })
  })

  it('leaves the action column out of the rows even though its header has text ("Actions")', () => {
    document.body.innerHTML = editorHtml({
      cols: NATIVE_COLS,
      rows: [resultRow(NATIVE_COLS, ['"/fx_basic/b4"', '"item 4"', '4002'])],
    })

    const rows = scrapPipelineTable()

    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0] ?? {})).toEqual(['Document ID', 'name', 'qty'])
    expect(JSON.stringify(rows)).not.toContain('more_vert')
  })

  it('drops the action column by its role (class) even when its cell has no button', () => {
    // A cell with a button in it is skipped in any column (the same rule as in the query builder), so the test above
    // alone does not show the check of the role. A cell whose menu has not drawn its button yet was not measured. This
    // only checks that a column named '작업' ("Actions") must not appear in the file even then.
    document.body.innerHTML = editorHtml({
      cols: NATIVE_COLS,
      rows: [
        `<tr class="mat-mdc-row">${td(NATIVE_ID, ' "/fx_basic/b4" ')}${td(field('name'), ' "item 4" ')}${td(field('qty'), ' 4002 ')}${td(ACTION, '<f7e-enterprise-document-action-menu></f7e-enterprise-document-action-menu>')}</tr>`,
      ],
    })

    expect(scrapPipelineTable()).toEqual([{ 'Document ID': '/fx_basic/b4', name: 'item 4', qty: 4002 }])
  })

  it('strips only one template space on each side of the header text for the column name: spaces of the name itself stay, and the class id is not used', () => {
    // The same rule as readHeaderNames of the query builder. The class shape of a field whose name has characters that
    // a class cannot hold (like `field_user-name`) was not measured; this only checks that the name is read from the
    // header text and not from the class.
    const cols = [
      NATIVE_ID,
      field('name'),
      field('qty'),
      { id: 'field_suspended-', header: ' suspended  ' },
      { id: 'field_a--b', header: ' a  b ' },
      { id: 'field_user-name', header: ' user.name ' },
      ACTION,
    ]
    document.body.innerHTML = editorHtml({
      cols,
      rows: [resultRow(cols, ['"/fx_basic/b4"', '"item 4"', '4002', 'true', '1', '"kim"'])],
    })

    expect(scrapPipelineTable()).toEqual([
      { 'Document ID': '/fx_basic/b4', name: 'item 4', qty: 4002, 'suspended ': true, 'a  b': 1, 'user.name': 'kim' },
    ])
  })

  it('keeps the spaces of the name itself in a small table too: the header of the ⋮ menu column does not count in the check for template spaces', () => {
    // Found and fixed on 2026-09-24 while writing this suite. The header of the ⋮ menu column ('작업', "Actions") is a
    // single `cdk-visually-hidden` span, so it has no template spaces. That header used to have a vote in "is this the
    // shape we measured" too, and in a table with few fields that one vote against made the whole table fall back to
    // innerText.trim(), turning `'suspended '` into `'suspended'` (the query builder table has no such column, so it is
    // not affected).
    const nativeCols = [NATIVE_ID, { id: 'field_suspended-', header: ' suspended  ' }, ACTION]
    document.body.innerHTML = editorHtml({ cols: nativeCols, rows: [resultRow(nativeCols, ['"/c/d"', 'true'])] })

    expect(scrapPipelineTable()).toEqual([{ 'Document ID': '/c/d', 'suspended ': true }])

    const mongoCols = [MONGO_ID, { id: 'field_x', header: '  x ' }, ACTION]
    document.body.innerHTML = editorHtml({ cols: mongoCols, rows: [resultRow(mongoCols, ['ObjectId(66f2)', '1'])] })

    expect(scrapPipelineTable()).toEqual([{ _id: 'ObjectId(66f2)', ' x': 1 }])
    expect(readPipelineTableIsMongo()).toBe(true)
  })

  describe('rows that are not result rows', () => {
    it.each([
      ['a table that still has the columns of the previous result', [NATIVE_ID, field('name'), ACTION]],
      ['a table with no columns', []],
    ])(
      'drops the single-cell notice row shown when there are no results, and returns [] if it is the only row (%s)',
      (_, cols) => {
        // The single-cell notice row and the label '0~0/0' were measured. How the header is drawn at that point was not,
        // so both shapes are checked.
        document.body.innerHTML = editorHtml({
          cols,
          rows: ['<tr><td> 일치하는 결과 없음 </td></tr>'],
          label: '0~0/0',
        })
        const trace = createScrapeTrace()

        expect(scrapPipelineTable(trace)).toEqual([])
        expect(trace.pages).toEqual([{ label: '0~0/0', rows: 0, dropped: 1 }])
      },
    )

    it('drops a row whose cells are all empty; the ⋮ menu button does not count as content', () => {
      const emptyRow = `<tr class="mat-mdc-row">${td(NATIVE_ID, '')}${td(field('name'), ' ')}${td(field('qty'), '')}${td(ACTION, MENU)}</tr>`
      document.body.innerHTML = editorHtml({
        cols: NATIVE_COLS,
        rows: [resultRow(NATIVE_COLS, ['"/fx_basic/b4"', '"item 4"', '4002']), emptyRow],
        label: '1~2/2',
      })
      const trace = createScrapeTrace()

      expect(scrapPipelineTable(trace)).toEqual([{ 'Document ID': '/fx_basic/b4', name: 'item 4', qty: 4002 }])
      expect(trace.pages).toEqual([{ label: '1~2/2', rows: 1, dropped: 1 }])
    })

    it('keeps the row of a result with a single document that has no fields; the notice row is told by its number of cells', () => {
      // scrapTable of the query builder drops 'one row with only a Document ID' as an empty result (it stands for the
      // notice row of that screen). The editor tells the notice row by its number of cells, so it does not need that
      // heuristic, and inheriting it would lose a real result. Whether the editor draws a document without fields this
      // way was never measured.
      const cols = [NATIVE_ID, ACTION]
      document.body.innerHTML = editorHtml({ cols, rows: [resultRow(cols, ['"/fx_empty/e1"'])], label: '1~1/1' })

      expect(scrapPipelineTable()).toEqual([{ 'Document ID': '/fx_empty/e1' }])
    })
  })

  it('reads an aggregation result (a table without the identifying column) from its field columns alone', () => {
    // The values are the two results in test/fixtures/execute-pipeline/native-aggregate.response.json. Whether an
    // aggregation table has an action column, and the order of its columns, were never measured.
    const cols = [field('active'), field('total'), field('n')]
    document.body.innerHTML = editorHtml({
      cols,
      rows: [resultRow(cols, ['true', '36', '3']), resultRow(cols, ['false', '27', '3'])],
      label: '1~2/2',
    })

    expect(scrapPipelineTable()).toEqual([
      { active: true, total: 36, n: 3 },
      { active: false, total: 27, n: 3 },
    ])
  })

  it('adds one line to trace per call: the raw label, the number of rows kept and the number of rows dropped', () => {
    document.body.innerHTML = editorHtml({
      cols: NATIVE_COLS,
      rows: [
        resultRow(NATIVE_COLS, ['"/fx_basic/b1"', '"item 1"', '1']),
        resultRow(NATIVE_COLS, ['"/fx_basic/b2"', '"item 2"', '2']),
      ],
      label: '1~50/120',
    })
    const trace = createScrapeTrace()

    const rows = scrapPipelineTable(trace)

    expect(rows).toHaveLength(2)
    expect(trace.pages).toEqual([{ label: '1~50/120', rows: 2, dropped: 0 }])
  })
})

describe('readPipelineTableIsMongo', () => {
  it('returns true when the header of the identifying column is __id', () => {
    const cols = [MONGO_ID, field('s'), ACTION]
    document.body.innerHTML = editorHtml({
      cols,
      rows: [resultRow(cols, ['ObjectId(66f2a1b2c3d4e5f607182930)', '"a"'])],
    })

    expect(readPipelineTableIsMongo()).toBe(true)
  })

  it('returns false when it is the document name', () => {
    document.body.innerHTML = editorHtml({
      cols: NATIVE_COLS,
      rows: [resultRow(NATIVE_COLS, ['"/fx_basic/b4"', '"item 4"', '4002'])],
    })

    expect(readPipelineTableIsMongo()).toBe(false)
  })

  it('returns null without an editor table, even if there is a query builder table', () => {
    expect(readPipelineTableIsMongo()).toBeNull()

    document.body.innerHTML = queryBuilderHtml([['u1', '"kim"']])

    expect(readPipelineTableIsMongo()).toBeNull()
  })

  it('returns null without that column (an aggregation result)', () => {
    const cols = [field('total'), field('n')]
    document.body.innerHTML = editorHtml({ cols, rows: [resultRow(cols, ['36', '3'])] })

    expect(readPipelineTableIsMongo()).toBeNull()
  })
})

// Paging in streamQueryResult is pinned by util.scrapQueryResult.test.ts with the query builder table. Here we only
// check that the `scrap` option goes through to the end of an editor table with the same paginator, and that **without
// the option it is still scrapTable, as before**.
describe('streamQueryResult: the scrap option', () => {
  /**
   * Attaches paging to a table that is already drawn. Pressing Next/Previous replaces `table tbody` with the rows of
   * that page and updates the label and the button states. As in the console, the first `table` must be the result
   * table (moveTo looks at `table tbody`).
   */
  function mountPager({
    pages,
    labels,
    startPageIndex = 0,
  }: {
    pages: string[]
    labels: string[]
    startPageIndex?: number
  }) {
    let pageIndex = startPageIndex
    const clickCounts = { prev: 0, next: 0 }

    const tbody = document.querySelector('table tbody') as HTMLElement
    const label = document.querySelector('.mat-mdc-paginator-range-label') as HTMLElement
    const prevButton = document.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement
    const nextButton = document.querySelector('button[aria-label="Next page"]') as HTMLButtonElement

    function paint() {
      tbody.innerHTML = pages[pageIndex] ?? ''
      label.textContent = ` ${labels[pageIndex]} `
      prevButton.setAttribute('aria-disabled', pageIndex === 0 ? 'true' : 'false')
      nextButton.setAttribute('aria-disabled', pageIndex >= pages.length - 1 ? 'true' : 'false')
    }

    function move(step: number) {
      const next = pageIndex + step

      if (next < 0 || next >= pages.length) {
        return
      }

      pageIndex = next
      paint()
    }

    nextButton.addEventListener('click', () => {
      clickCounts.next += 1
      move(1)
    })
    prevButton.addEventListener('click', () => {
      clickCounts.prev += 1
      move(-1)
    })

    paint()

    return { clickCounts, readLabel: () => label.textContent?.trim() }
  }

  /**
   * Three pages of the editor screen (2, 2 and 1 rows). The Korean label shape ('1~2/5') is a reduced version of the
   * measured one ('1~50/120').
   */
  function renderEditorPages(startPageIndex = 0) {
    const ids = [['b1', 'b2'], ['b3', 'b4'], ['b5']]
    const pages = ids.map((page) =>
      page.map((id) => resultRow(NATIVE_COLS, [`"/fx_basic/${id}"`, `"item ${id}"`, '1'])).join(''),
    )

    document.body.innerHTML = editorHtml({ cols: NATIVE_COLS, rows: [], label: '' })

    return mountPager({ pages, labels: ['1~2/5', '3~4/5', '5~5/5'], startPageIndex })
  }

  /**
   * Three pages of the query builder screen (one row each). The same shape as the fake console in
   * util.scrapQueryResult.test.ts.
   */
  function renderQueryBuilderPages() {
    const pages = [0, 1, 2].map((i) => `<tr><td> doc${i} </td><td> "kim${i}" </td></tr>`)

    document.body.innerHTML = `${queryBuilderHtml([])}${paginatorHtml('')}`

    return mountPager({ pages, labels: ['1 - 1 / 3', '2 - 2 / 3', '3 - 3 / 3'] })
  }

  async function run<T>(promise: Promise<T>) {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    )

    await vi.advanceTimersByTimeAsync(30_000)

    return settled
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('scrapes every page of the editor table by the rules of the editor with scrap: scrapPipelineTable', async () => {
    renderEditorPages()
    const trace = createScrapeTrace()
    const pages: Array<Array<{ [key: string]: any }>> = []

    const result = await run(
      streamQueryResult({
        trace,
        scrap: scrapPipelineTable,
        onPage: (rows) => {
          pages.push(rows)
        },
      }),
    )

    expect(result.ok).toBe(true)
    expect(pages.map((rows) => rows.map((row) => row['Document ID']))).toEqual([
      ['/fx_basic/b1', '/fx_basic/b2'],
      ['/fx_basic/b3', '/fx_basic/b4'],
      ['/fx_basic/b5'],
    ])
    expect(pages.flat()[0]).toEqual({ 'Document ID': '/fx_basic/b1', name: 'item b1', qty: 1 })
    expect(trace.pages).toEqual([
      { label: '1~2/5', rows: 2, dropped: 0 },
      { label: '3~4/5', rows: 2, dropped: 0 },
      { label: '5~5/5', rows: 1, dropped: 0 },
    ])
  })

  it('rewinds to the first page when pressed on a later page of an editor table too, and returns to the page that was shown', async () => {
    const { readLabel } = renderEditorPages(1)
    const ids: string[] = []

    const result = await run(
      streamQueryResult({
        scrap: scrapPipelineTable,
        onPage: (rows) => {
          ids.push(...rows.map((row) => row['Document ID']))
        },
      }),
    )

    expect(result.ok).toBe(true)
    expect(ids).toEqual(['/fx_basic/b1', '/fx_basic/b2', '/fx_basic/b3', '/fx_basic/b4', '/fx_basic/b5'])
    expect(readLabel()).toBe('3~4/5')
  })

  it('still uses scrapTable of the query builder when scrap is not passed: the Standard path has not changed', async () => {
    renderQueryBuilderPages()
    const rows: Array<{ [key: string]: any }> = []

    const result = await run(
      streamQueryResult({
        onPage: (page) => {
          rows.push(...page)
        },
      }),
    )

    expect(result.ok).toBe(true)
    expect(rows).toEqual([
      { 'Document ID': 'doc0', name: 'kim0' },
      { 'Document ID': 'doc1', name: 'kim1' },
      { 'Document ID': 'doc2', name: 'kim2' },
    ])
  })

  it('really uses the scrap option: passing scrapPipelineTable on the query builder screen throws no table', async () => {
    renderQueryBuilderPages()
    const onPage = vi.fn()

    const result = await run(streamQueryResult({ scrap: scrapPipelineTable, onPage }))

    expect(result.ok).toBe(false)
    expect(result.ok === false && (result.error as Error).message).toBe('no table')
    expect(onPage).not.toHaveBeenCalled()
  })
})
