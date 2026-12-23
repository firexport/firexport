/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ExportCanceled,
  PageJumped,
  PageTranslated,
  canMovePage,
  createScrapeTrace,
  isPageTranslated,
  moveBackPages,
  movePage,
  scrapQueryResult,
  streamQueryResult,
} from '../entrypoints/app.content/firestore/util'
import { resetPageTranslation, translatePage } from './helpers/pageTranslation'

// This is the part of scrapQueryResult that scrapes the table while pressing the paginator of the Firebase Console. The
// fixtures here are only a miniature of the real console DOM, so passing these tests does not mean that it works in the
// real console. See the header comment of util.csv.test.ts.
//
// moveTo waits 1 second for a childList change of the tbody, so this runs on fake timers. The MutationObserver is
// happy-dom's own: what it observes has to be a real DOM for the resolve path of moveTo to be really taken.

/** A fake console that imitates page changes. Each page has one row with a Document ID. */
function renderConsole({
  pageCount,
  /** How long it takes from the press until the tbody is really replaced (ms). */
  tbodyDelayMs = 0,
  /** Whether the tbody is never replaced after a press. Only the label moves. */
  freezeTbody = false,
  /** Whether not even the label moves after a press: a console that has stalled completely. */
  freezeAll = false,
  /** Whether to stall completely after N successful moves. Used to keep STEP1 and 2 alive and kill only STEP3. */
  freezeAfterMoves,
  /** The page at the moment the user pressed Export. When it is not 0, the rewind of STEP1 really runs. */
  startPageIndex = 0,
  /**
   * Starts with the `n` column hidden by the console's column picker. When on, the table has an `n` column, and on the
   * start page its th and td are not in the DOM. **A single page change releases it**, even when both pages have the
   * same columns and even after coming back (measured 2026-10-10).
   */
  hideColumnUntilMove = false,
  /**
   * How many pages one Next or Previous moves (2026-10-22). When it is not 1, the console skips pages: labels have been
   * seen jumping three pages per step. Past the end it stops at the end.
   */
  pagesPerMove = 1,
  /**
   * When on, only the paginator (label and buttons) follows `pagesPerMove` and the table moves one page at a time:
   * **the label runs ahead of the table.** The rows of the table are continuous, but Next is disabled early and the
   * later pages are never scraped at all.
   */
  tbodyOnePagePerMove = false,
  /**
   * After a press, draws the label this much later than the table (ms): a console where the table comes first and the
   * label second.
   */
  labelDelayMs = 0,
  /** The text of the range label. There is one row per page, so the start and the end are equal. */
  rangeLabel = (start: number, end: number, total: number) => `${start} - ${end} / ${total}`,
}: {
  pageCount: number
  tbodyDelayMs?: number
  freezeTbody?: boolean
  freezeAll?: boolean
  freezeAfterMoves?: number
  startPageIndex?: number
  hideColumnUntilMove?: boolean
  pagesPerMove?: number
  tbodyOnePagePerMove?: boolean
  labelDelayMs?: number
  rangeLabel?: (start: number, end: number, total: number) => string
}) {
  /** The page the paginator (label and buttons) is on. */
  let pageIndex = startPageIndex
  /** The page the table is drawing. Always equal to pageIndex unless `tbodyOnePagePerMove` is on. */
  let rowIndex = startPageIndex
  let movedCount = 0
  let isColumnHidden = hideColumnUntilMove
  const showsColumn = () => hideColumnUntilMove && !isColumnHidden
  const headerHtml = () => `<tr><th>Document ID</th>${showsColumn() ? '<th>n</th>' : ''}<th>name</th></tr>`
  const rowHtml = () =>
    `<tr><td>doc${rowIndex}</td>${showsColumn() ? `<td>${rowIndex}</td>` : ''}<td>"kim${rowIndex}"</td></tr>`
  const labelText = () => rangeLabel(pageIndex + 1, pageIndex + 1, pageCount)
  /** Number of clicks per button. Clicks on a stalled console or a disabled button are counted too. */
  const clickCounts = { prev: 0, next: 0 }

  // INFO: With Document ID as the only column, scrapTable takes the document as empty and drops it. So there are two
  // columns.
  document.body.innerHTML = `
    <table>
      <thead>${headerHtml()}</thead>
      <tbody>${rowHtml()}</tbody>
    </table>
    <mat-paginator>
      <div class="mat-mdc-paginator-range-label">${labelText()}</div>
      <button aria-label="Previous page" aria-disabled="true"></button>
      <button aria-label="Next page" aria-disabled="false"></button>
    </mat-paginator>
  `

  const thead = document.querySelector('table thead') as HTMLElement
  const tbody = document.querySelector('table tbody') as HTMLElement
  const label = document.querySelector('.mat-mdc-paginator-range-label') as HTMLElement
  const prevButton = document.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement
  const nextButton = document.querySelector('button[aria-label="Next page"]') as HTMLButtonElement

  function syncButtons() {
    prevButton.setAttribute('aria-disabled', pageIndex === 0 ? 'true' : 'false')
    nextButton.setAttribute('aria-disabled', pageIndex >= pageCount - 1 ? 'true' : 'false')
  }

  function paint() {
    const text = labelText()

    if (labelDelayMs > 0) {
      setTimeout(() => {
        label.textContent = text
      }, labelDelayMs)
    } else {
      label.textContent = text
    }

    syncButtons()

    if (freezeTbody) {
      return
    }

    const swap = () => {
      thead.innerHTML = headerHtml()
      tbody.innerHTML = rowHtml()
    }

    if (tbodyDelayMs > 0) {
      setTimeout(swap, tbodyDelayMs)
    } else {
      swap()
    }
  }

  function move(step: number) {
    if (freezeAll) {
      return
    }

    if (freezeAfterMoves !== undefined && movedCount >= freezeAfterMoves) {
      return
    }

    const next = Math.min(pageCount - 1, Math.max(0, pageIndex + step * pagesPerMove))

    if (next === pageIndex) {
      return
    }

    pageIndex = next
    rowIndex = tbodyOnePagePerMove ? rowIndex + step : next
    movedCount += 1
    isColumnHidden = false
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

  syncButtons()

  return {
    clickCounts,
    /** The current text of the paginator label. Used to check where STEP3 left the user. */
    readLabel: () => label.textContent,
  }
}

/** Pushes a promise that runs on fake timers through to the end. */
async function run<T>(promise: Promise<T>) {
  const settled = promise.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  )

  // A generous push costs no real waiting. It passes even the default grace (10s) in one go.
  await vi.advanceTimersByTimeAsync(30_000)

  return settled
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('scrapQueryResult', () => {
  it('scrapes to the last page in order', async () => {
    renderConsole({ pageCount: 3 })

    const result = await run(scrapQueryResult())

    expect(result.ok).toBe(true)
    expect(result.ok && result.value).toEqual([
      { 'Document ID': 'doc0', name: 'kim0' },
      { 'Document ID': 'doc1', name: 'kim1' },
      { 'Document ID': 'doc2', name: 'kim2' },
    ])
  })

  it('with a trace, records the label and the row count of each scraped page, one line each', async () => {
    // The rows_missing sample includes this: the place where the label ranges skip is the missing page.
    renderConsole({ pageCount: 3 })
    const trace = createScrapeTrace()

    const result = await run(scrapQueryResult({ trace }))

    expect(result.ok).toBe(true)
    expect(trace.pages).toEqual([
      { label: '1 - 1 / 3', rows: 1, dropped: 0 },
      { label: '2 - 2 / 3', rows: 1, dropped: 0 },
      { label: '3 - 3 / 3', rows: 1, dropped: 0 },
    ])
  })

  it('does not drop the remaining pages when the next page takes more than 1 second to load', async () => {
    // moveTo times out when the tbody does not change within 1 second. Here it changes after 1.5 seconds, so moveTo
    // always times out, but the page did change.
    renderConsole({ pageCount: 3, tbodyDelayMs: 1500 })

    const result = await run(scrapQueryResult())

    expect(result.ok).toBe(true)
    // It used to conclude at the first timeout that this was the last page and returned only [doc0].
    expect(result.ok && result.value).toEqual([
      { 'Document ID': 'doc0', name: 'kim0' },
      { 'Document ID': 'doc1', name: 'kim1' },
      { 'Document ID': 'doc2', name: 'kim2' },
    ])
  })

  it('throws instead of silently cutting off when the page really does not change', async () => {
    renderConsole({ pageCount: 3, freezeAll: true })

    const result = await run(scrapQueryResult({ pageMoveGraceMs: 2000 }))

    expect(result.ok).toBe(false)
    expect(result.ok === false && (result.error as Error).message).toBe('timeout while moving to the next page')
  })

  // This is a regression test. Only this describe is not a characterization test: it asserts the correct behavior.
  //
  // STEP1 used to call moveTo('prev') with neither a try nor a grace. next got a grace period, but prev threw right at
  // 1 second, so a user who pressed Export while looking at a later page saw 'fail to export' before a single row had
  // been scraped. The larger the result, the more likely the user has paged deep before pressing.
  describe('the STEP1 rewind gets the same grace as next', () => {
    it('survives a prev move that takes more than 1 second and rewinds to the first page', async () => {
      renderConsole({ pageCount: 3, startPageIndex: 2, tbodyDelayMs: 1500 })

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(true)
      // The timeout of the first prev move used to propagate and end in alert('fail to export').
      expect(result.ok && result.value).toEqual([
        { 'Document ID': 'doc0', name: 'kim0' },
        { 'Document ID': 'doc1', name: 'kim1' },
        { 'Document ID': 'doc2', name: 'kim2' },
      ])
    })

    it('throws a message distinct from next when prev never changes the table', async () => {
      renderConsole({ pageCount: 3, startPageIndex: 2, freezeAll: true })

      const result = await run(scrapQueryResult({ pageMoveGraceMs: 2000 }))

      expect(result.ok).toBe(false)
      // Telemetry has to be able to tell a STEP1 failure from a STEP2 failure.
      expect(result.ok === false && (result.error as Error).message).toBe('timeout while moving to the previous page')
    })

    it('never presses prev when there is no page to rewind', async () => {
      renderConsole({ pageCount: 3, freezeAll: true })

      // startPageIndex is 0, so STEP1 is skipped entirely. A failure here is therefore on the next side.
      const result = await run(scrapQueryResult({ pageMoveGraceMs: 2000 }))

      expect(result.ok === false && (result.error as Error).message).toBe('timeout while moving to the next page')
    })
  })

  it('when the label moved but the table did not change, takes the page as changed and keeps scraping', async () => {
    // Records the limit of a verdict that trusts only the label. The table is not updated, so the same row is collected
    // repeatedly.
    renderConsole({ pageCount: 3, freezeTbody: true })

    // The table never changes, so every page uses up the whole grace. It is kept short to finish quickly.
    const result = await run(scrapQueryResult({ pageMoveGraceMs: 2000 }))

    expect(result.ok).toBe(true)
    expect(result.ok && result.value).toEqual([
      { 'Document ID': 'doc0', name: 'kim0' },
      { 'Document ID': 'doc0', name: 'kim0' },
      { 'Document ID': 'doc0', name: 'kim0' },
    ])
  })

  // This is a regression test (2026-10-10). The console's column picker removes hidden columns from the DOM and drops
  // that selection when the page changes (measured). When Export was pressed with a column hidden on the first page,
  // only the rows of the first page were scraped without that column, and since the columns are the union of all rows
  // (csv.ts), those cells were silently empty in the file: in a real advanced CSV of 60 rows, `n` was empty in all 50
  // rows of page 1.
  describe('releaseColumnSelection: releases the columns hidden with the console column picker before scraping', () => {
    async function collect(options: { releaseColumnSelection?: boolean } = {}) {
      const rows: Array<{ [key: string]: any }> = []
      const result = await run(streamQueryResult({ ...options, onPage: (page) => void rows.push(...page) }))

      expect(result.ok).toBe(true)

      return rows
    }

    it('when off, only the rows of the first page lack the hidden column: how it was before the fix', async () => {
      renderConsole({ pageCount: 3, hideColumnUntilMove: true })

      expect(await collect()).toEqual([
        { 'Document ID': 'doc0', name: 'kim0' },
        { 'Document ID': 'doc1', n: 1, name: 'kim1' },
        { 'Document ID': 'doc2', n: 2, name: 'kim2' },
      ])
    })

    it('starting on the first page, goes to the next page and back before scraping: every row has the column', async () => {
      const { clickCounts, readLabel } = renderConsole({ pageCount: 3, hideColumnUntilMove: true })

      expect(await collect({ releaseColumnSelection: true })).toEqual([
        { 'Document ID': 'doc0', n: 0, name: 'kim0' },
        { 'Document ID': 'doc1', n: 1, name: 'kim1' },
        { 'Document ID': 'doc2', n: 2, name: 'kim2' },
      ])
      // One next and one prev to release, 2 next to scrape, 2 prev for the rewind of STEP3. It is back on the original
      // page (1).
      expect(clickCounts).toEqual({ next: 3, prev: 3 })
      expect(readLabel()).toBe('1 - 1 / 3')
    })

    it('starting on a later page, the rewind has already released it, so nothing more is pressed', async () => {
      const { clickCounts } = renderConsole({ pageCount: 3, startPageIndex: 2, hideColumnUntilMove: true })

      expect(await collect({ releaseColumnSelection: true })).toEqual([
        { 'Document ID': 'doc0', n: 0, name: 'kim0' },
        { 'Document ID': 'doc1', n: 1, name: 'kim1' },
        { 'Document ID': 'doc2', n: 2, name: 'kim2' },
      ])
      // 2 prev in STEP1, 2 next to scrape. The end is the original page (3), so STEP3 presses nothing, the same as
      // without the option.
      expect(clickCounts).toEqual({ next: 2, prev: 2 })
    })

    it('a one-page result has nowhere to go, so it is scraped as selected: the hidden column is missing entirely', async () => {
      const { clickCounts } = renderConsole({ pageCount: 1, hideColumnUntilMove: true })

      expect(await collect({ releaseColumnSelection: true })).toEqual([{ 'Document ID': 'doc0', name: 'kim0' }])
      expect(clickCounts).toEqual({ next: 0, prev: 0 })
    })

    it('canceling during the release hands over no rows and ends in ExportCanceled', async () => {
      renderConsole({ pageCount: 3, hideColumnUntilMove: true })
      const controller = new AbortController()
      const rows: Array<{ [key: string]: any }> = []
      const nextButton = document.querySelector('button[aria-label="Next page"]') as HTMLButtonElement

      nextButton.addEventListener('click', () => controller.abort(), { once: true })

      const result = await run(
        streamQueryResult({
          releaseColumnSelection: true,
          signal: controller.signal,
          onPage: (page) => void rows.push(...page),
        }),
      )

      expect(result.ok === false && result.error).toBeInstanceOf(ExportCanceled)
      expect(rows).toEqual([])
    })
  })

  // STEP3 is a nicety that takes the user back to the page they were looking at after the scrape. This checks with the
  // paginator label that rightLength = totalLength - leftLength really lands on the original page, and pins the
  // tolerance on failure (it is swallowed and the data is still returned).
  describe('STEP3: rewinding to the original page', () => {
    it('starting on a later page, the label is back on the original page after scraping to the end', async () => {
      const { readLabel } = renderConsole({ pageCount: 4, startPageIndex: 2 })

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(true)
      expect(result.ok && result.value).toEqual([
        { 'Document ID': 'doc0', name: 'kim0' },
        { 'Document ID': 'doc1', name: 'kim1' },
        { 'Document ID': 'doc2', name: 'kim2' },
        { 'Document ID': 'doc3', name: 'kim3' },
      ])
      // leftLength 2, totalLength 3 → rightLength 1. From the last page (4) it rewinds one step to page 3.
      expect(readLabel()).toBe('3 - 3 / 4')
    })

    it('starting on the first page, rewinds all the way from the last page to the first', async () => {
      const { readLabel, clickCounts } = renderConsole({ pageCount: 3 })

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(true)
      // leftLength 0 → rightLength = totalLength = 2. The original page is the first page, so it is back in place.
      expect(readLabel()).toBe('1 - 1 / 3')
      // STEP1 did not press prev, so both prev clicks are the rewind of STEP3.
      expect(clickCounts.prev).toBe(2)
    })

    it('when the console stalls after the scrape, gives up the rewind and still returns every scraped row', async () => {
      // Only 5 moves work, STEP1 (2 prev) + STEP2 (3 next), and from STEP3 on it stalls.
      const { readLabel } = renderConsole({ pageCount: 4, startPageIndex: 2, freezeAfterMoves: 5 })

      const result = await run(scrapQueryResult())

      // The timeout thrown here used to throw away the whole successful scrape and show 'fail to export'.
      expect(result.ok).toBe(true)
      expect(result.ok && result.value).toEqual([
        { 'Document ID': 'doc0', name: 'kim0' },
        { 'Document ID': 'doc1', name: 'kim1' },
        { 'Document ID': 'doc2', name: 'kim2' },
        { 'Document ID': 'doc3', name: 'kim3' },
      ])
      // The rewind failed, so the user stays on the last page and not on the original page (3).
      expect(readLabel()).toBe('4 - 4 / 4')
    })

    it('the rewind stops at the first failure: prev is not pressed again for the remaining count', async () => {
      // leftLength 1, totalLength 3 → rightLength 2. It stalls after 4 moves (1 prev + 3 next).
      const { clickCounts } = renderConsole({ pageCount: 4, startPageIndex: 1, freezeAfterMoves: 4 })

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(true)
      expect(clickCounts.next).toBe(3)
      // Not counting the 1 prev click of STEP1, STEP3 pressed exactly once and stopped, instead of rightLength (2)
      // times.
      expect(clickCounts.prev - 1).toBe(1)
    })
  })

  // The failure modes when the export button is pressed on the wrong screen (one without a query result table). Which
  // error comes out depends on how much of the DOM is there and on the state of the prev button.
  describe('when the DOM is not as expected', () => {
    it('throws no prev button when there is no DOM at all', async () => {
      document.body.innerHTML = ''

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(false)
      expect(result.ok === false && (result.error as Error).message).toBe('no prev button')
    })

    it('with only a paginator on the first page, scrapTable throws no table', async () => {
      document.body.innerHTML = `
        <mat-paginator>
          <div class="mat-mdc-paginator-range-label">1 - 1 / 3</div>
          <button aria-label="Previous page" aria-disabled="true"></button>
          <button aria-label="Next page" aria-disabled="false"></button>
        </mat-paginator>
      `

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(false)
      // checkMovableTo('prev') looks only at the button, so it passes. prev is disabled, so STEP1 is skipped, and STEP2
      // calls scrapTable before checkMovableTo('next'), so no table wins.
      expect(result.ok === false && (result.error as Error).message).toBe('no table')
    })

    it('with only a paginator on a later page, moveTo throws no tbody', async () => {
      document.body.innerHTML = `
        <mat-paginator>
          <div class="mat-mdc-paginator-range-label">2 - 2 / 3</div>
          <button aria-label="Previous page" aria-disabled="false"></button>
          <button aria-label="Next page" aria-disabled="false"></button>
        </mat-paginator>
      `

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(false)
      // With the same parts of the DOM missing, moveTo of STEP1 throws first when prev is enabled. no tbody is not a
      // timeout, so moveToWithGrace rethrows it without a grace period.
      expect(result.ok === false && (result.error as Error).message).toBe('no tbody')
    })

    it('with only the next button missing, throws no next button right after scraping the first page', async () => {
      // Unlike the three cases above (no prev button / no table / no tbody), this is a fourth failure path in which the
      // table and the prev button are fine. On the first page prev is disabled, so STEP1 is skipped, and right after
      // STEP2 has really scraped the first page with scrapTable, checkMovableTo('next') throws. That the error is no
      // next button and not no table is the proof that scrapTable succeeded first. The scraped rows are thrown away
      // with the throw, and useApp reports `${e.name}: ${e.message}`, so the telemetry message is 'Error: no next
      // button'.
      renderConsole({ pageCount: 3 })
      document.querySelector('button[aria-label="Next page"]')?.remove()

      const result = await run(scrapQueryResult())

      expect(result.ok).toBe(false)
      expect(result.ok === false && (result.error as Error).message).toBe('no next button')
    })
  })
})

// What the path that streams to a file and the cancel use. scrapQueryResult is a shell on top of this function, so the
// suite above already pins 'collect and return', and here only **the page boundaries** are checked.
describe('streamQueryResult', () => {
  it('calls onPage once per page, and the progress accumulates', async () => {
    renderConsole({ pageCount: 3 })

    const pages: Array<{ ids: string[]; rows: number; pageNo: number }> = []

    const result = await run(
      streamQueryResult({
        onPage: (rows, progress) => {
          pages.push({
            ids: rows.map((row) => row['Document ID']),
            rows: progress.rows,
            pageNo: progress.pages,
          })
        },
      }),
    )

    expect(result.ok).toBe(true)
    expect(pages).toEqual([
      { ids: ['doc0'], rows: 1, pageNo: 1 },
      { ids: ['doc1'], rows: 2, pageNo: 2 },
      { ids: ['doc2'], rows: 3, pageNo: 3 },
    ])
  })

  it('throws ExportCanceled without handing over a single page when the signal is already aborted', async () => {
    renderConsole({ pageCount: 3 })

    const controller = new AbortController()
    controller.abort()

    const onPage = vi.fn()
    const result = await run(streamQueryResult({ signal: controller.signal, onPage }))

    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error).toBeInstanceOf(ExportCanceled)
    expect(onPage).not.toHaveBeenCalled()
  })

  it('when canceled after the first page is handed over, the next page never comes and no more pages are turned', async () => {
    const console_ = renderConsole({ pageCount: 3 })

    const controller = new AbortController()
    const pages: string[][] = []

    const result = await run(
      streamQueryResult({
        signal: controller.signal,
        onPage: (rows) => {
          pages.push(rows.map((row) => row['Document ID']))
          controller.abort()
        },
      }),
    )

    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error).toBeInstanceOf(ExportCanceled)
    // Only the first page came. **It does not even turn one more page after the press**, because the signal is checked
    // once more after onPage.
    expect(pages).toEqual([['doc0']])
    expect(console_.clickCounts.next).toBe(0)
  })

  it('even when canceled, the STEP1 rewind is already done: if it started on the page the user was viewing, it is now on the first page', async () => {
    // This is a user who pressed on page 3 and canceled right away. STEP1 (rewinding to the first page) may already
    // have run before the cancel is seen. That is a move on screen which would be better undone, but it is left as is.
    const console_ = renderConsole({ pageCount: 3, startPageIndex: 2 })

    const controller = new AbortController()

    const result = await run(
      streamQueryResult({
        signal: controller.signal,
        onPage: () => {
          controller.abort()
        },
      }),
    )

    expect(result.ok).toBe(false)
    expect(console_.clickCounts.prev).toBe(2)
    expect(console_.readLabel()).toBe('1 - 1 / 3')
  })
})

// The describe 'stops when the range labels do not follow on (2026-10-22)', further below, is a regression test. When
// the console's range label moved three pages per step, `1-50`, `151-200`, `301-350`…, the basic CSV went out **as a
// success** with only a third of the rows: we press Next only once, and the rows in between silently went missing from
// the file, with nothing but a late `rows_missing` warning to tell. Now, when the range label of a new page does not
// start right after the end of the previous page, that page is not handed over and `PageJumped` is thrown. Every
// 'throws' in that describe is red with the page walk from before the fix, which returned the short rows with `ok`.
//
// The describe right below is a regression test (2026-11-02). A translator changed the aria-label of the paginator and
// the walk died with `no prev button`; the `<html lang>` at the time was one the console does not serve (vi, ru).
// Before the fix, every walk in it gave `no prev button`.
describe('translated page (2026-11-02)', () => {
  afterEach(() => {
    resetPageTranslation()
  })

  describe('isPageTranslated', () => {
    it('the real fixture (the users page of the Korean console) is not a translation: the buttons have both the class and an English aria-label', () => {
      document.body.innerHTML = readFileSync(
        join(process.cwd(), 'test/fixtures/auth-users/users-page2.ko.html'),
        'utf8',
      )
      document.documentElement.lang = 'ko'

      expect(document.querySelector('button.mat-mdc-paginator-navigation-previous')).not.toBeNull()
      expect(isPageTranslated()).toBe(false)
    })

    it('without a paginator it is not a translation', () => {
      document.body.innerHTML = '<table><tbody><tr><td>x</td></tr></tbody></table>'

      expect(isPageTranslated()).toBe(false)
    })

    // There is no telling when the console will add that language, and on that day the export of all of its users must
    // not be blocked.
    it('`<html lang>` alone does not count as a translation', () => {
      renderConsole({ pageCount: 2 })
      document.documentElement.lang = 'vi'

      expect(isPageTranslated()).toBe(false)
    })

    it.each(['translated-ltr', 'translated-rtl'])(
      '%s on `<html>` is a translation (Google Translate, measured)',
      (name) => {
        renderConsole({ pageCount: 2 })
        document.documentElement.classList.add(name)

        expect(isPageTranslated()).toBe(true)
      },
    )

    it.each(['vi', 'ru'] as const)(
      'even without a marker it is a translation when the aria-label of a button found by class is not English (%s)',
      (language) => {
        renderConsole({ pageCount: 2 })
        translatePage({ language, engine: 'attributes-only' })

        expect(document.documentElement.classList.contains('translated-ltr')).toBe(false)
        expect(isPageTranslated()).toBe(true)
      },
    )

    // That is not a translation but a change in the console, so it has to go out loudly as a general failure
    // (`no prev button`).
    it('a button without an aria-label or without the class is no evidence of a translation', () => {
      document.body.innerHTML = `<mat-paginator>
        <button class="mat-mdc-paginator-navigation-previous"></button>
        <button aria-label="Trang tiếp theo"></button>
      </mat-paginator>`

      expect(isPageTranslated()).toBe(false)
      expect(() => canMovePage('prev')).toThrow('no prev button')
    })
  })

  async function walk() {
    const pages: string[][] = []
    const result = await run(
      streamQueryResult({ restore: false, onPage: (rows) => void pages.push(rows.map((row) => row['Document ID'])) }),
    )

    return { result, pages }
  }

  it.each([
    { language: 'vi', engine: 'google' },
    { language: 'ru', engine: 'google' },
    { language: 'vi', engine: 'attributes-only' },
  ] as const)(
    'walk: stops with PageTranslated without scraping a single page ($language, $engine)',
    async (translation) => {
      const { clickCounts } = renderConsole({ pageCount: 3 })
      translatePage(translation)

      const { result, pages } = await walk()

      expect(result.ok === false && result.error).toBeInstanceOf(PageTranslated)
      expect(pages).toEqual([])
      expect(clickCounts).toEqual({ prev: 0, next: 0 })
    },
  )

  it('pressed on a later page, it stops without rewinding', async () => {
    const { clickCounts } = renderConsole({ pageCount: 3, startPageIndex: 2 })
    translatePage()

    const { result } = await walk()

    expect(result.ok === false && result.error).toBeInstanceOf(PageTranslated)
    expect(clickCounts).toEqual({ prev: 0, next: 0 })
  })

  it('when a translation is turned on along the way, it stops without going to the next page: the caller throws the file away', async () => {
    const { clickCounts } = renderConsole({ pageCount: 3 })
    const pages: string[][] = []

    const result = await run(
      streamQueryResult({
        restore: false,
        onPage: (rows) => {
          pages.push(rows.map((row) => row['Document ID']))
          translatePage()
        },
      }),
    )

    expect(result.ok === false && result.error).toBeInstanceOf(PageTranslated)
    expect(pages).toEqual([['doc0']])
    expect(clickCounts).toEqual({ prev: 0, next: 0 })
  })

  it('canMovePage: asking again for the start page in Authentication stops for the same reason', () => {
    renderConsole({ pageCount: 2 })
    translatePage()

    expect(() => canMovePage('prev')).toThrow(PageTranslated)
  })
})

describe('stops when the range labels do not follow on (2026-10-22)', () => {
  async function walk(options: { pageMoveGraceMs?: number } = {}) {
    const pages: string[][] = []
    const result = await run(
      streamQueryResult({ ...options, onPage: (rows) => void pages.push(rows.map((row) => row['Document ID'])) }),
    )

    return { result, pages }
  }

  function jumpOf(result: { ok: boolean; error?: unknown }) {
    expect(result.ok).toBe(false)
    expect(result.error).toBeInstanceOf(PageJumped)

    const error = result.error as PageJumped

    return { previousEnd: error.previousEnd, start: error.start, message: error.message }
  }

  it.each([
    { pagesPerMove: 2, pageCount: 5, start: 3 },
    { pagesPerMove: 3, pageCount: 7, start: 4 },
  ])(
    'when one Next moves the console $pagesPerMove pages, throws on the second page and does not hand that page over',
    async ({ pagesPerMove, pageCount, start }) => {
      renderConsole({ pageCount, pagesPerMove })

      const { result, pages } = await walk()

      // Before the fix it handed over [doc0], [doc2], [doc4] (or [doc0], [doc3], [doc6]) and succeeded: a file with
      // only those rows.
      expect(jumpOf(result)).toEqual({ previousEnd: 1, start, message: `page jumped: row 1 then row ${start}` })
      expect(pages).toEqual([['doc0']])
    },
  )

  it('scrapQueryResult, which collects and returns, throws the same error', async () => {
    renderConsole({ pageCount: 7, pagesPerMove: 3 })

    const result = await run(scrapQueryResult())

    expect(jumpOf(result)).toMatchObject({ previousEnd: 1, start: 4 })
  })

  it('when the label runs ahead of the table (three pages per step for the label, one for the table), throws even though the table rows look continuous', async () => {
    renderConsole({ pageCount: 7, pagesPerMove: 3, tbodyOnePagePerMove: true })

    const { result, pages } = await walk()

    // Before the fix it handed over [doc0], [doc1], [doc2] and succeeded. The rows were continuous, but Next went off
    // on the last page of the label (7), so it was 3 of 7 rows.
    expect(jumpOf(result)).toMatchObject({ previousEnd: 1, start: 4 })
    expect(pages).toEqual([['doc0']])
  })

  it('catches a skip even when the label changes before the table (the table 300ms later): the label is read at scrape time, after the table has changed', async () => {
    renderConsole({ pageCount: 7, pagesPerMove: 3, tbodyDelayMs: 300 })

    const { result, pages } = await walk()

    expect(jumpOf(result)).toMatchObject({ previousEnd: 1, start: 4 })
    expect(pages).toEqual([['doc0']])
  })

  it('throws when a page goes back after a move: something else pressed Previous', async () => {
    renderConsole({ pageCount: 5 })
    const prevButton = document.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement
    const pages: string[][] = []

    const result = await run(
      streamQueryResult({
        onPage: (rows) => {
          pages.push(rows.map((row) => row['Document ID']))

          // Rewinds two pages right after the third page is handed over. The next Next lands on the second page.
          if (pages.length === 3) {
            prevButton.click()
            prevButton.click()
          }
        },
      }),
    )

    expect(jumpOf(result)).toMatchObject({ previousEnd: 3, start: 2 })
    expect(pages).toEqual([['doc0'], ['doc1'], ['doc2']])
  })

  // Measured label shapes (those with different separators among the seven locales of the query builder, and
  // `1 – 4 of 4` of Authentication).
  it.each([
    { hl: 'ko', rangeLabel: (s: number, e: number, t: number) => `${s}~${e}/${t}` },
    { hl: 'ja', rangeLabel: (s: number, e: number, t: number) => `${s}～${e}/${t}` },
    { hl: 'en', rangeLabel: (s: number, e: number, t: number) => `${s} - ${e} of ${t}` },
    { hl: 'de', rangeLabel: (s: number, e: number, t: number) => `${s}–${e} von ${t}` },
    { hl: 'zh', rangeLabel: (s: number, e: number, t: number) => `${s} - ${e}（共 ${t} 项）` },
    { hl: 'auth', rangeLabel: (s: number, e: number, t: number) => `${s} – ${e} of ${t}` },
  ])('$hl label: scrapes to the end when it moves one page at a time, throws when it skips', async ({ rangeLabel }) => {
    renderConsole({ pageCount: 3, rangeLabel })

    const normal = await walk()

    expect(normal.result.ok).toBe(true)
    expect(normal.pages).toEqual([['doc0'], ['doc1'], ['doc2']])

    renderConsole({ pageCount: 7, pagesPerMove: 3, rangeLabel })

    expect(jumpOf((await walk()).result)).toMatchObject({ previousEnd: 1, start: 4 })
  })

  // The check must not kill an export: in a console whose label cannot be read, the walk is as before. If that console
  // skips pages, the file still goes out short, and all that is left is `count_missing` and `rows_missing` as before
  // (and only when the total can be read).
  it.each([
    { name: 'no total', rangeLabel: (s: number, e: number) => `${s} - ${e}` },
    { name: 'no numbers', rangeLabel: () => 'Page' },
    { name: 'empty text', rangeLabel: () => '' },
    {
      name: 'the start is larger than the end (a locale with a different order of the groups)',
      rangeLabel: (s: number, e: number, t: number) => `${t}: ${s}-${e}`,
    },
  ])(
    'when the label cannot be read ($name), compares nothing and walks to the end as before',
    async ({ rangeLabel }) => {
      renderConsole({ pageCount: 7, pagesPerMove: 3, rangeLabel })

      const { result, pages } = await walk()

      expect(result.ok).toBe(true)
      expect(pages).toEqual([['doc0'], ['doc3'], ['doc6']])
    },
  )

  it('walks to the end as before even without any label', async () => {
    renderConsole({ pageCount: 7, pagesPerMove: 3 })
    document.querySelector('.mat-mdc-paginator-range-label')?.remove()

    const { result, pages } = await walk()

    expect(result.ok).toBe(true)
    expect(pages).toEqual([['doc0'], ['doc3'], ['doc6']])
  })

  it('does not compare when the label lags behind the table (same label as the previous page): scrapes to the end when it moves one page at a time', async () => {
    // The table changes right on the press, the label 300ms later. At every scrape the label still says the previous
    // (first) page.
    renderConsole({ pageCount: 3, labelDelayMs: 300 })

    const { result, pages } = await walk()

    expect(result.ok).toBe(true)
    expect(pages).toEqual([['doc0'], ['doc1'], ['doc2']])
  })

  it('when a console whose label lags one step behind skips pages, the next step catches it', async () => {
    // Each move rests 10ms before the scrape, so a label that is 15ms late says the page one step before at scrape
    // time: at the second step (doc3) it is still `1 - 1` of the first page (the same label, so nothing is compared),
    // at the third step (doc6) it is `4 - 4` of doc3. After 1 comes 4, so it throws there. The caller throws away doc3,
    // which was already handed over (the catch in useApp throws away the file being streamed, and collected rows never
    // become a file).
    renderConsole({ pageCount: 10, pagesPerMove: 3, labelDelayMs: 15 })

    const { result, pages } = await walk()

    expect(jumpOf(result)).toMatchObject({ previousEnd: 1, start: 4 })
    expect(pages).toEqual([['doc0'], ['doc3']])
  })
})

// This is a regression test (2026-09-29, Export in Authentication > Users). That table asks the server again on every
// page change, so the walk skips STEP3 (going back to the original page) (`restore: false`), the file is written first,
// and then it goes back separately (`moveBackPages`) with the `pagesAfterStart` that was returned. The places that turn
// a single page to make the console ask for the start page again (`movePage`) and that check whether a page can be
// turned (`canMovePage`) came out of this too. **The default (`restore` omitted) is as before**: the STEP3 describe
// above staying green is the proof, and here only the returned value is checked in addition.
describe('streamQueryResult: restore and pagesAfterStart (2026-09-29)', () => {
  it('by default goes back to the original page as before and returns the number of pages it went back as pagesAfterStart: starting on a later page', async () => {
    const { readLabel } = renderConsole({ pageCount: 4, startPageIndex: 2 })

    const result = await run(streamQueryResult({ onPage: () => {} }))

    expect(result.ok).toBe(true)
    // 2 prev in STEP1, 3 next in STEP2 → 3 - 2 = 1. STEP3 rewinds that one step to page 3.
    expect(result.ok && result.value).toEqual({ pagesAfterStart: 1 })
    expect(readLabel()).toBe('3 - 3 / 4')
  })

  it('default: starting on the first page, pagesAfterStart is every page that was turned and it is back on the first page', async () => {
    const { readLabel } = renderConsole({ pageCount: 3 })

    const result = await run(streamQueryResult({ onPage: () => {} }))

    expect(result.ok && result.value).toEqual({ pagesAfterStart: 2 })
    expect(readLabel()).toBe('1 - 1 / 3')
  })

  it('with restore: false it stays on the last page, and pagesAfterStart is the pages moved forward − the pages rewound in STEP1: starting on a later page', async () => {
    const { readLabel, clickCounts } = renderConsole({ pageCount: 4, startPageIndex: 2 })

    const pages: string[][] = []
    const result = await run(
      streamQueryResult({
        restore: false,
        onPage: (rows) => {
          pages.push(rows.map((row) => row['Document ID']))
        },
      }),
    )

    expect(result.ok).toBe(true)
    expect(result.ok && result.value).toEqual({ pagesAfterStart: 1 })
    // What is scraped is the same as by default: from the first page to the end.
    expect(pages).toEqual([['doc0'], ['doc1'], ['doc2'], ['doc3']])
    expect(readLabel()).toBe('4 - 4 / 4')
    // The only prev clicks are the two of STEP1: it did not go back.
    expect(clickCounts).toEqual({ prev: 2, next: 3 })
  })

  it('restore: false: starting on the first page, prev is never pressed and pagesAfterStart is the number of pages turned', async () => {
    const { readLabel, clickCounts } = renderConsole({ pageCount: 3 })

    const result = await run(streamQueryResult({ restore: false, onPage: () => {} }))

    expect(result.ok && result.value).toEqual({ pagesAfterStart: 2 })
    expect(readLabel()).toBe('3 - 3 / 3')
    expect(clickCounts).toEqual({ prev: 0, next: 2 })
  })

  it('calling moveBackPages(pagesAfterStart) after a run with restore: false lands on the page the user was viewing', async () => {
    const { readLabel } = renderConsole({ pageCount: 5, startPageIndex: 1 })

    const walked = await run(streamQueryResult({ restore: false, onPage: () => {} }))

    expect(walked.ok && walked.value).toEqual({ pagesAfterStart: 3 })
    expect(readLabel()).toBe('5 - 5 / 5')

    const restored = await run(moveBackPages(walked.ok ? walked.value.pagesAfterStart : 0))

    expect(restored.ok).toBe(true)
    expect(readLabel()).toBe('2 - 2 / 5')
  })

  it('pagesAfterStart is 0 when there is only one page', async () => {
    const { clickCounts } = renderConsole({ pageCount: 1 })

    const result = await run(streamQueryResult({ restore: false, onPage: () => {} }))

    expect(result.ok && result.value).toEqual({ pagesAfterStart: 0 })
    expect(clickCounts).toEqual({ prev: 0, next: 0 })
  })
})

describe('moveBackPages (2026-09-29)', () => {
  it('presses prev exactly n times', async () => {
    const { readLabel, clickCounts } = renderConsole({ pageCount: 4, startPageIndex: 3 })

    const result = await run(moveBackPages(2))

    expect(result.ok).toBe(true)
    expect(clickCounts).toEqual({ prev: 2, next: 0 })
    expect(readLabel()).toBe('2 - 2 / 4')
  })

  it('presses nothing for 0', async () => {
    const { clickCounts } = renderConsole({ pageCount: 4, startPageIndex: 3 })

    const result = await run(moveBackPages(0))

    expect(result.ok).toBe(true)
    expect(clickCounts).toEqual({ prev: 0, next: 0 })
  })

  it('when the console stalls, stops at the first failure without throwing: it does not press for the remaining count', async () => {
    const { readLabel, clickCounts } = renderConsole({ pageCount: 4, startPageIndex: 3, freezeAll: true })

    const result = await run(moveBackPages(3))

    expect(result.ok).toBe(true)
    expect(clickCounts.prev).toBe(1)
    expect(readLabel()).toBe('4 - 4 / 4')
  })

  it('does not throw even when there is no table at all', async () => {
    document.body.innerHTML = ''

    const result = await run(moveBackPages(2))

    expect(result.ok).toBe(true)
  })
})

describe('movePage (2026-09-29)', () => {
  it("'next' moves one page forward", async () => {
    const { readLabel, clickCounts } = renderConsole({ pageCount: 3 })

    const result = await run(movePage('next'))

    expect(result.ok).toBe(true)
    expect(clickCounts).toEqual({ prev: 0, next: 1 })
    expect(readLabel()).toBe('2 - 2 / 3')
  })

  it("'prev' moves one page back", async () => {
    const { readLabel, clickCounts } = renderConsole({ pageCount: 3, startPageIndex: 2 })

    const result = await run(movePage('prev'))

    expect(result.ok).toBe(true)
    expect(clickCounts).toEqual({ prev: 1, next: 0 })
    expect(readLabel()).toBe('2 - 2 / 3')
  })

  it('gets the same grace as the walk and succeeds even when the table takes more than 1 second to change', async () => {
    const { readLabel } = renderConsole({ pageCount: 3, tbodyDelayMs: 1500 })

    const result = await run(movePage('next'))

    expect(result.ok).toBe(true)
    expect(readLabel()).toBe('2 - 2 / 3')
  })

  it('throws with the same message as the walk when the console stalls, for each direction', async () => {
    renderConsole({ pageCount: 3, startPageIndex: 1, freezeAll: true })

    const next = await run(movePage('next'))

    expect(next.ok).toBe(false)
    expect(next.ok === false && (next.error as Error).message).toBe('timeout while moving to the next page')

    const prev = await run(movePage('prev'))

    expect(prev.ok).toBe(false)
    expect(prev.ok === false && (prev.error as Error).message).toBe('timeout while moving to the previous page')
  })
})

describe('canMovePage (2026-09-29)', () => {
  it('follows aria-disabled: first page, a middle page, last page', async () => {
    renderConsole({ pageCount: 3 })

    expect(canMovePage('prev')).toBe(false)
    expect(canMovePage('next')).toBe(true)

    await run(movePage('next'))

    expect(canMovePage('prev')).toBe(true)
    expect(canMovePage('next')).toBe(true)

    await run(movePage('next'))

    expect(canMovePage('prev')).toBe(true)
    expect(canMovePage('next')).toBe(false)
  })

  it('throws when there is no paginator', () => {
    document.body.innerHTML = '<table><tbody><tr><td>a</td></tr></tbody></table>'

    expect(() => canMovePage('prev')).toThrow('no prev button')
    expect(() => canMovePage('next')).toThrow('no next button')
  })
})
