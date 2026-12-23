/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from 'vitest'
import { rangeLabelSpan, readQueryResultCount } from '../entrypoints/app.content/firestore/util'

// Reads the reference value for checking the number of scraped rows. getQueryResultCount used to poll the same label
// for up to 60 seconds, but it had 0 callers, so it checked nothing, and even when the scrape skipped whole pages the
// file went out without a warning.
//
// When this function cannot read the label it returns null and does not throw. A finished export must not die because
// of the check.

function renderPaginator(rangeLabel: string | null) {
  document.body.innerHTML =
    rangeLabel === null
      ? '<mat-paginator></mat-paginator>'
      : `<mat-paginator><div class="mat-mdc-paginator-range-label">${rangeLabel}</div></mat-paginator>`
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('readQueryResultCount', () => {
  it.each([
    ['1 - 50 / 3000', 3000],
    ['1 - 1 / 1', 1],
    ['2951 - 3000 / 3000', 3000],
    ['1 - 50 / 1000+', 1000],
    ['1 - 50 / 3,000', 3000],
    ['1 - 50 / 0', 0],
  ])('reads from %s the number %i', (label, expected) => {
    renderPaginator(label)

    expect(readQueryResultCount()).toBe(expected)
  })

  // Measured on 2026-09-06: `fx_empty` (3 rows) of `firexport-test` was opened **in the same tab**, only the UI
  // language was changed with the `hl` parameter, and the raw label was read over CDP (Chrome 152). These are not
  // guesses but the exact strings that browser drew.
  //
  // This table is the answer to "why was count_expected always (not set) outside Korea": only ko and ja use a slash,
  // and the old parser gave a value only for those two. **If even one line here turns red, the row count check is off
  // for the users of that locale.**
  //
  // hi, tr, ar, id, th and ru could not be measured, because the console does not support them and falls back to
  // Korean. Lines that do not exist are not made up.
  describe('measured locales (2026-09-06, Chrome 152, Firebase Console)', () => {
    it.each([
      ['ko', '1~3/3'],
      ['ja', '1～3/3'],
      ['en', '1 - 3 of 3'],
      ['es', '1 - 3 de 3'],
      ['pt', '1 - 3 de 3'],
      ['de', '1–3 von 3'],
      ['fr', '1 - 3 sur 3'],
      ['zh', '1 - 3（共 3 项）'],
    ])('%s: reads 3 from `%s`', (_hl, rangeLabel) => {
      renderPaginator(rangeLabel)

      expect(readQueryResultCount()).toBe(3)
    })
  })

  // **This is not measured.** The largest seed is fx_paging with 120 rows, so a label of 1000 or more has never been
  // seen. This only pins how digit separators behave now; if the real thing differs, fix it here first.
  describe('digit separators (not measured: this only pins the current behavior)', () => {
    it.each([
      ['commas', '1 - 100 of 3,000'],
      ['periods', '1–100 von 3.000'],
      ['NBSP', '1 - 100 sur 3\u00a0000'],
    ])('reads 3000 grouped with %s', (_label, rangeLabel) => {
      renderPaginator(rangeLabel)

      expect(readQueryResultCount()).toBe(3000)
    })
  })

  describe('null when it cannot be read: the check is silently off', () => {
    it.each([
      ['no label element at all', null],
      ['an empty label', ''],
      // Without a total in its place, the end value is not passed off as the total. That is better than warning with a
      // wrong number.
      ['the total is not a number: only two groups of digits', '1 - 50 / all'],
      ['there is no total at all: only two groups of digits', '1 - 50'],
      ['only one number', '3'],
    ])('%s', (_label, rangeLabel) => {
      renderPaginator(rangeLabel)

      expect(readQueryResultCount()).toBeNull()
    })
  })

  it('does not read the same class outside the paginator', () => {
    document.body.innerHTML = '<div class="mat-mdc-paginator-range-label">1 - 50 / 9999</div>'

    expect(readQueryResultCount()).toBeNull()
  })
})

// 2026-10-22: the range that STEP2 uses on every page change to compare whether the page starts right after the end of
// the previous one (streamQueryResult). The groups of digits are the same as in rangeLabelTotal. When it cannot be read
// it is null and that page is not compared: **better to turn the check off than to stop a healthy export because of a
// wrong range.**
describe('rangeLabelSpan', () => {
  it.each([
    ['ko', '1~3/3'],
    ['ja', '1～3/3'],
    ['en', '1 - 3 of 3'],
    ['es', '1 - 3 de 3'],
    ['de', '1–3 von 3'],
    ['fr', '1 - 3 sur 3'],
    ['zh', '1 - 3（共 3 项）'],
  ])('reads from the measured %s label `%s` the range 1 - 3', (_hl, rangeLabel) => {
    expect(rangeLabelSpan(rangeLabel)).toEqual({ start: 1, end: 3 })
  })

  it.each([
    // The step with which the console skipped pages: after 50 came 151.
    ['151 - 200 of 7956', { start: 151, end: 200 }],
    ['7951 - 7956 of 7956', { start: 7951, end: 7956 }],
    // Not measured: digit separators are joined by the same rule as in rangeLabelTotal.
    ['1,001 - 1,050 of 7,956', { start: 1001, end: 1050 }],
    ['1.001–1.050 von 7.956', { start: 1001, end: 1050 }],
  ])('`%s`', (rangeLabel, expected) => {
    expect(rangeLabelSpan(rangeLabel)).toEqual(expected)
  })

  it.each([
    ['an empty label', ''],
    ['no total: only two groups of digits', '1 - 50'],
    ['only one number', '3'],
    ['the total comes first: the number in the start position is larger than the end', '7956: 151 - 200'],
    ['the end is larger than the total', '151 - 200 of 100'],
    ['the start is 0', '0 - 0 of 0'],
  ])('null for %s', (_label, rangeLabel) => {
    expect(rangeLabelSpan(rangeLabel)).toBeNull()
  })
})
