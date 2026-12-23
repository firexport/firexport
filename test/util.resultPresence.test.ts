/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from 'vitest'
import { readResultPresence } from '../entrypoints/app.content/firestore/util'
import { renderConsolePage, renderEditorPage } from './helpers/firestoreApp'

// Export is disabled when the result is empty (2026-09-25). The shapes this verdict reads were measured on 2026-09-25
// (Chrome 153, Korean and English console): all four screens without a result (the empty result of the query builder;
// before a run, an empty result and a failure in the editor) have a single `tr.mat-mdc-no-data-row` in the tbody and a
// label total of 0. With a result, the rows are `mat-mdc-row`.

afterEach(() => {
  document.body.innerHTML = ''
})

/** The empty result of the query builder, exactly in the measured shape (a message row with a single cell). */
function renderEmptyQueryBuilder(totalLabel: string | null = '0~0/0') {
  document.body.innerHTML = `
    <table class="mat-mdc-table">
      <thead><tr class="mat-mdc-header-row"><th>문서 ID</th></tr></thead>
      <tbody><tr class="cdk-no-data-row cdk-row mat-mdc-no-data-row mat-mdc-row mdc-data-table__row"><td colspan="1">일치하는 결과 없음</td></tr></tbody>
    </table>
    <mat-paginator>
      ${totalLabel === null ? '' : `<div class="mat-mdc-paginator-range-label">${totalLabel}</div>`}
    </mat-paginator>
  `
}

describe('readResultPresence: query builder', () => {
  it('rows when there is at least one result row', () => {
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['a', 'x']], totalLabel: '1 - 1 of 1' })

    expect(readResultPresence('query-builder')).toBe('rows')
  })

  it('empty when there is only one empty row (mat-mdc-no-data-row): decided by the row even without a label', () => {
    renderEmptyQueryBuilder(null)

    expect(readResultPresence('query-builder')).toBe('empty')
  })

  it('an empty row is an empty row even when it only has cdk-no-data-row', () => {
    renderEmptyQueryBuilder()
    document.querySelector('tbody tr')?.classList.remove('mat-mdc-no-data-row')

    expect(readResultPresence('query-builder')).toBe('empty')
  })

  it('when the tbody is empty the label decides: empty when the total is 0 (both the Korean and the English label)', () => {
    renderConsolePage({ headers: ['Document ID'], rows: [], totalLabel: '0~0/0' })
    expect(readResultPresence('query-builder')).toBe('empty')

    renderConsolePage({ headers: ['Document ID'], rows: [], totalLabel: ' 0 - 0 of 0 ' })
    expect(readResultPresence('query-builder')).toBe('empty')
  })

  it('unknown when the tbody is empty and the label is missing or not 0: Export is not disabled when it cannot tell', () => {
    renderConsolePage({ headers: ['Document ID'], rows: [] })
    expect(readResultPresence('query-builder')).toBe('unknown')

    renderConsolePage({ headers: ['Document ID'], rows: [], totalLabel: '1 - 2 of 2' })
    expect(readResultPresence('query-builder')).toBe('unknown')
  })

  it('unknown when there is no table', () => {
    expect(readResultPresence('query-builder')).toBe('unknown')
  })

  it('reads the first table of the document: the very table the export scrapes (scrapTable)', () => {
    renderEmptyQueryBuilder()
    document.body.insertAdjacentHTML(
      'beforeend',
      '<table><tbody><tr class="mat-mdc-row"><td>x</td></tr></tbody></table>',
    )

    expect(readResultPresence('query-builder')).toBe('empty')
  })
})

describe('readResultPresence: Enterprise query editor', () => {
  it('rows when there are result rows', () => {
    renderEditorPage({ fields: ['n'], rows: [['"/fx/a"', '1']], totalLabel: '1~1/1' })

    expect(readResultPresence('pipeline')).toBe('rows')
  })

  it('before a run, an empty result and a failure are one empty row, so empty', () => {
    renderEditorPage({ fields: [], rows: [], totalLabel: '0~0/0' })

    expect(readResultPresence('pipeline')).toBe('empty')
  })

  it('reads the table inside f7e-data-table even when another table comes before it (the same table as scrapPipelineTable)', () => {
    renderEditorPage({ fields: [], rows: [], totalLabel: '0~0/0' })
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<table><tbody><tr class="mat-mdc-row"><td>x</td></tr></tbody></table>',
    )

    expect(readResultPresence('pipeline')).toBe('empty')
    expect(readResultPresence('query-builder')).toBe('rows')
  })

  it('unknown when the editor table is missing, even when there is another table', () => {
    renderConsolePage({ headers: ['Document ID'], rows: [['a']] })

    expect(readResultPresence('pipeline')).toBe('unknown')
  })
})
