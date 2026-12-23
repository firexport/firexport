import { ExportCanceled } from '../firestore/util'

// The walk that scrapes the table of one card by paging through it **on the screen**. It was first made for Firestore >
// Indexes (2026-09-30, indexes/page.ts), and on 2026-11-09 it was moved here so that query insights
// (queryInsights/page.ts) could share it (the behavior did not change at all; the walk suite of
// test/indexesPage.test.ts still guards it as is). What the two screens have in common: paging makes no request (the
// rows of the same tbody change **synchronously**, measured), the aria-labels of the paginator are **translated** so
// buttons have to be found by class, and a button that cannot go further is `aria-disabled="true"`. The walk in
// firestore/util.ts looks at English aria-labels and the first `table tbody` of the document, so it is not used on
// these screens.
//
// The signal that the page has turned is **the text of the table rows** (`signature`), not the range label. If paging
// ever becomes asynchronous, the usual form is that the paginator changes the label and `aria-disabled` first and the
// rows follow. Going by the label would then scrape the rows of the previous page again (2026-09-30 review;
// `pageSignature` in indexes/page.ts).

/**
 * How long to wait for the rows to change after turning a page. As measured, paging was synchronous; this is a guard
 * for the day it is not.
 */
export const PAGE_MOVE_GUARD_MS = 1_000

const PAGE_MOVE_POLL_MS = 20

/** The maximum number of pages to turn in one direction, so as not to get stuck in a paginator that never ends. */
const PAGE_WALK_LIMIT = 1_000

/** The paginator buttons, by class (the aria-labels are translated on these screens). */
const NAV_BUTTON_SELECTOR = {
  previous: 'button.mat-mdc-paginator-navigation-previous',
  next: 'button.mat-mdc-paginator-navigation-next',
} as const

type Direction = keyof typeof NAV_BUTTON_SELECTOR

/** The table to walk. Both are looked up anew on every call (so it keeps up when the console swaps elements). */
export type WalkableTable = {
  /** The `mat-paginator` of that card. null if there is none (treated as a single page). */
  paginator: () => Element | null
  /**
   * The text that tells whether the page has changed: only the text of the table rows (do not include the range label;
   * see the header comment). It must be a table where two pages cannot have the same row text.
   */
  signature: () => string
}

function navButton(table: WalkableTable, direction: Direction): HTMLButtonElement | null {
  return table.paginator()?.querySelector<HTMLButtonElement>(NAV_BUTTON_SELECTOR[direction]) ?? null
}

/**
 * Whether it can go in that direction: the button exists and is not `aria-disabled="true"` (the `disabled` attribute
 * was always false when measured, but it is checked anyway).
 */
function canMove(table: WalkableTable, direction: Direction): boolean {
  const button = navButton(table, direction)

  return button !== null && button.getAttribute('aria-disabled') !== 'true' && !button.disabled
}

/**
 * Turns one page. Returns after seeing that **the rows** have changed (not the label). When measured this was
 * synchronous; if it is not, waits up to `PAGE_MOVE_GUARD_MS`.
 */
async function move(table: WalkableTable, direction: Direction): Promise<void> {
  const button = navButton(table, direction)

  if (button === null) {
    throw new Error(`no ${direction} button`)
  }

  const before = table.signature()

  button.click()

  if (table.signature() !== before) {
    return
  }

  const deadline = Date.now() + PAGE_MOVE_GUARD_MS

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PAGE_MOVE_POLL_MS))

    if (table.signature() !== before) {
      return
    }
  }

  throw new Error(`timeout while moving to the ${direction} page`)
}

function throwIfCanceled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ExportCanceled()
  }
}

/**
 * Scrapes every page of the table. Goes back to the first page (until `previous` is off; the number of clicks is the
 * starting page), gives `onPage` what `scrap` returned for each page, turns pages until `next` is off, and then
 * **returns to the starting page** (a failure on the way back is swallowed, since all rows are already scraped).
 * Without a paginator it scrapes once. The first and last buttons are not used (the exemptions table of Indexes does
 * not have them).
 *
 * Cancellation (`signal`) is checked at page boundaries and throws `ExportCanceled`. Then too, if `stillHere()` is
 * true, it returns to the starting page (a failure is swallowed). On other failures (left the screen, no table, page
 * turn timed out) it clicks nothing. The messages we throw are `no previous button`, `no next button` and
 * `timeout while moving to the (previous|next) page` (in the closed set of failure reasons of the calling screen).
 */
export async function walkTablePages<T>({
  table,
  signal,
  scrap,
  onPage,
  stillHere,
}: {
  table: WalkableTable
  signal?: AbortSignal
  scrap: () => T[]
  onPage: (rows: T[], progress: { rows: number; pages: number }) => void | Promise<void>
  /** Whether it is still that screen. Decides whether it may go back after a cancellation. */
  stillHere: () => boolean
}): Promise<{ rows: number; pages: number }> {
  throwIfCanceled(signal)

  if (table.paginator() === null) {
    const rows = scrap()
    await onPage(rows, { rows: rows.length, pages: 1 })

    return { rows: rows.length, pages: 1 }
  }

  if (navButton(table, 'previous') === null) {
    throw new Error('no previous button')
  }

  if (navButton(table, 'next') === null) {
    throw new Error('no next button')
  }

  // INFO: `start` is the starting page (from 0; the number of `previous` clicks to the first page), and `index` is the
  // current page. On the way to the first page, the current page counts as 0 and the starting page is `start` pages
  // after it.
  let start = 0
  let index = 0
  let rows = 0
  let pages = 0

  try {
    while (canMove(table, 'previous')) {
      if (start >= PAGE_WALK_LIMIT) {
        throw new Error('timeout while moving to the previous page')
      }

      throwIfCanceled(signal)
      await move(table, 'previous')
      start += 1
    }

    while (true) {
      throwIfCanceled(signal)

      const pageRows = scrap()
      rows += pageRows.length
      pages += 1

      await onPage(pageRows, { rows, pages })
      throwIfCanceled(signal)

      if (!canMove(table, 'next')) {
        break
      }

      if (index >= PAGE_WALK_LIMIT) {
        throw new Error('timeout while moving to the next page')
      }

      await move(table, 'next')
      index += 1
    }
  } catch (e) {
    if (e instanceof ExportCanceled && stillHere()) {
      await returnTo(table, index, start).catch((error) => console.log(error))
    }

    throw e
  }

  // INFO: A failure on the way back is swallowed, since all rows are already scraped (the same as moveBackPages of
  // Authentication). The screen position is decoration.
  await returnTo(table, index, start).catch((error) => console.log(error))

  return { rows, pages }
}

/** Returns from page `from` (from 0) to page `to`. */
async function returnTo(table: WalkableTable, from: number, to: number): Promise<void> {
  const direction = from > to ? 'previous' : 'next'

  for (let step = 0; step < Math.abs(from - to); step += 1) {
    await move(table, direction)
  }
}
