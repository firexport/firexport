/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isFirestoreQueryInsightsPage } from '../entrypoints/app.content/queryInsights/checkAndRender'
import {
  findQueryInsightsExportAnchor,
  readQueryInsightsPageQueries,
  readQueryInsightsPresence,
  readQueryInsightsTotal,
  scrapQueryInsightsPage,
  walkQueryInsightsPages,
} from '../entrypoints/app.content/queryInsights/page'
import type { QueryInsightsTableRow } from '../entrypoints/app.content/queryInsights/page'
import { ExportCanceled } from '../entrypoints/app.content/firestore/util'
import { PAGE_MOVE_GUARD_MS } from '../entrypoints/app.content/ui/tableWalk'
import { mountQueryInsightsPage, rowsFromFixture } from './helpers/queryInsightsPage'

// **This is a regression test.** The contract with the console on the Firestore > Query insights screen
// (queryInsights/page.ts, 2026-11-09): the place of Export, the table that basic scrapes, the walk that turns the pages
// of the table, and the URL check. This is the spec of a new behavior, so it asserts it as the correct behavior. The
// screen is the model in helpers/queryInsightsPage.ts (the measured nesting: cells by class; the query in
// `span.query-text`; the paginator as classes and `aria-disabled` with a translated aria-label; page turns as a
// synchronous replacement inside the same tbody).
//
// **What this does not prove**: that the real console has this shape, and the order of a sorted table.

let root: HTMLDivElement

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(() => {
  vi.useRealTimers()
  root.remove()
  document.body.innerHTML = ''
})

const FIRST: QueryInsightsTableRow = {
  query: 'COLLECTION /fx_sort_probe SELECT _none_ PageSize 1000',
  executions: '1',
  readOperations: '0',
  avgLatencyMs: '284',
  errors: '0',
  avgDocumentsScanned: '0',
  avgIndexEntriesScanned: '0',
  avgResultsReturned: '0',
  documentsScannedPerResult: '-',
  indexEntriesScannedPerResult: '-',
}

describe('the place', () => {
  it('the place of Export is the flex box of the row at the top of the screen: the row that holds the period picker', () => {
    mountQueryInsightsPage(root)

    const anchor = findQueryInsightsExportAnchor()

    expect(anchor?.className).toBe('fire-canvas-bar-container')
    expect(anchor?.querySelector('fire-date-range-preset-picker')).not.toBeNull()
  })

  it('there is no place when it is not that screen', () => {
    root.innerHTML = '<div class="fire-canvas-bar-container"></div>'

    expect(findQueryInsightsExportAnchor()).toBeNull()
  })
})

describe('the table', () => {
  it('scrapes the rows with fixed English column names and the text the console shows as values (trimmed), the same in Korean and English', () => {
    for (const lang of ['ko', 'en'] as const) {
      mountQueryInsightsPage(root, { lang })

      const rows = scrapQueryInsightsPage()

      expect(rows).toHaveLength(10)
      expect(rows[0]).toEqual(FIRST)
      expect(Object.keys(rows[0] ?? {})).toEqual(Object.keys(FIRST))
    }
  })

  it('does not carry a cell hidden with the column selector (no key either: a missing cell is not reported as empty)', () => {
    mountQueryInsightsPage(root, { hidden: ['latency', 'docs_scanned_ratio'] })

    const [row] = scrapQueryInsightsPage()

    expect(Object.keys(row ?? {})).not.toContain('avgLatencyMs')
    expect(Object.keys(row ?? {})).not.toContain('documentsScannedPerResult')
    expect(row?.indexEntriesScannedPerResult).toBe('-')
  })

  it('presence: rows when there are rows, empty for the empty row, unknown without a table', () => {
    mountQueryInsightsPage(root)
    expect(readQueryInsightsPresence()).toBe('rows')

    mountQueryInsightsPage(root, { rows: [] })
    expect(readQueryInsightsPresence()).toBe('empty')
    expect(scrapQueryInsightsPage()).toEqual([])

    mountQueryInsightsPage(root, { noTable: true })
    expect(readQueryInsightsPresence()).toBe('unknown')
    expect(() => scrapQueryInsightsPage()).toThrow('no query insights table')
  })

  it('the total: the last number of the label (ko ` 1~10/12 `, en ` 1 – 10 of 12 `), and 0 for an empty table (` 0/0 `)', () => {
    mountQueryInsightsPage(root, { lang: 'ko' })
    expect(readQueryInsightsTotal()).toBe(12)

    mountQueryInsightsPage(root, { lang: 'en' })
    expect(readQueryInsightsTotal()).toBe(12)

    mountQueryInsightsPage(root, { rows: [] })
    expect(readQueryInsightsTotal()).toBe(0)
  })

  it('the query texts of this page, used for the comparison of advanced', () => {
    mountQueryInsightsPage(root, { page: 1 })

    expect(readQueryInsightsPageQueries()).toEqual(
      rowsFromFixture()
        .slice(10)
        .map((row) => row.query),
    )
  })
})

describe('walkQueryInsightsPages: scrapes while turning the pages of the table', () => {
  it('started on the second page, scrapes from the first page to the last and returns to the starting page', async () => {
    const page = mountQueryInsightsPage(root, { page: 1 })
    const rows: QueryInsightsTableRow[] = []

    const result = await walkQueryInsightsPages({
      scrap: scrapQueryInsightsPage,
      onPage: (pageRows) => {
        rows.push(...pageRows)
      },
      stillHere: () => true,
    })

    expect(result).toEqual({ rows: 12, pages: 2 })
    expect(rows.map((row) => row.query)).toEqual(rowsFromFixture().map((row) => row.query))
    expect(page.currentPage()).toBe(1)
  })

  it('throws ExportCanceled when canceled and returns to the starting page', async () => {
    const page = mountQueryInsightsPage(root, { page: 1 })
    const controller = new AbortController()

    await expect(
      walkQueryInsightsPages({
        signal: controller.signal,
        scrap: scrapQueryInsightsPage,
        onPage: () => {
          controller.abort()
        },
        stillHere: () => true,
      }),
    ).rejects.toBeInstanceOf(ExportCanceled)
    expect(page.currentPage()).toBe(1)
  })

  it(`gives timeout while moving to the next page after ${PAGE_MOVE_GUARD_MS}ms when the rows do not change after a page turn`, async () => {
    vi.useFakeTimers()
    mountQueryInsightsPage(root, { paging: 'stuck' })

    const promise = walkQueryInsightsPages({ scrap: scrapQueryInsightsPage, onPage: () => {}, stillHere: () => true })
    const settled = expect(promise).rejects.toThrow('timeout while moving to the next page')

    await vi.advanceTimersByTimeAsync(PAGE_MOVE_GUARD_MS + 100)
    await settled
  })
})

describe('isFirestoreQueryInsightsPage: the URL is the gate', () => {
  it.each([
    ['https://console.firebase.google.com/u/0/project/p/firestore/databases/-default-/query-insights', true],
    ['https://console.firebase.google.com/project/p/firestore/databases/enter-mongo/query-insights?hl=en', true],
    ['https://console.firebase.google.com/u/0/project/p/firestore/databases/-default-/indexes', false],
    ['https://console.firebase.google.com/u/0/project/p/firestore/databases/-default-/data', false],
    ['https://console.firebase.google.com/u/0/project/p/firestore/databases', false],
    ['https://example.com/project/p/firestore/databases/-default-/query-insights', false],
  ])('%s → %s', (href, expected) => {
    expect(isFirestoreQueryInsightsPage(new URL(href))).toBe(expected)
  })
})
