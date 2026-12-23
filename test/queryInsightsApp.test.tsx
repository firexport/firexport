/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetRememberedConsoleLang } from '../entrypoints/app.content/i18n'
import { FirestoreQueryInsightsApp } from '../entrypoints/app.content/queryInsights/App'
import { resetCapturedQueryInsights, saveQueryInsights } from '../entrypoints/app.content/queryInsights/capture'
import { FIRESTORE_QUERY_INSIGHTS_SCREEN, failureReasonOf } from '../entrypoints/app.content/queryInsights/useApp'
import { resetLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { captureDownloads, flushAsync, stubBackground } from './helpers/firestoreApp'
import type { StubLicense, TrackCall } from './helpers/firestoreApp'
import { fixtureQueries, mountQueryInsightsPage } from './helpers/queryInsightsPage'
import type { QueryInsightsPageOptions } from './helpers/queryInsightsPage'

// **This is a regression test.** The Export of Firestore > Query insights (2026-11-09): asserts the app
// (queryInsights/App.tsx) and its export (queryInsights/useApp.tsx) on top of a model of the console. This is the spec
// of a new behavior, so it pins "the correct behavior" (Free and paid are split, `queryJson` is included, and there are
// both CSV and JSON):
//
// - **basic (free) = the table on screen**: every page scraped into CSV (BOM) or JSON. The columns are fixed English
//   names and the values are the text the console shows. It returns to the starting page.
// - **advanced (paid) = the response the console received**: values under the same column names + `api`, `queryId`,
//   `queryJson`, `periodStart`, `periodEnd`. If no list was received it is `no_capture`, and if it differs from the
//   screen it is `stale_capture` (both give the `queryInsightsExport.notReceived` alert and no file).
// - The menu is `export-csv` and `export-json` + `upgrade` for basic / the plan row for advanced. The left half is CSV.
//   With an empty table it is disabled and the reason is `noQueries`.
// - The event is `export` with `screen: 'firestore_query_insights'`, `format`, counts and verdicts. **Query texts,
//   query IDs and queryJson are nowhere in it.**
//
// **What this does not prove**: the table and place (spacing, height) of the real console, and whether the console
// receives this response in this order.

const LANG = { console_lang: '', ui_lang: 'en' }
const BOM = '﻿'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const PROJECT_ID = 'firexport-test'
const URL_DEFAULT = `https://console.firebase.google.com/u/0/project/${PROJECT_ID}/firestore/databases/-default-/query-insights`
const INTERVAL = { start: '2026-11-08T08:00:00.000Z', end: '2026-11-09T08:00:00.000Z' }

/** What must not leak into events: pieces of query text, query IDs, and the document path in queryJson. */
const SECRETS = ['fx_sort_probe', 'fx_crename_parent', '__kind__', '2403333242379348293', 'PageSize']

let root: Root
let container: HTMLDivElement
let consolePage: HTMLDivElement | null = null

function setUrl(href: string) {
  ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(href)
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())
  document.documentElement.lang = ''
  document.documentElement.className = ''
  resetLocale()
  resetRememberedConsoleLang()
  resetCapturedQueryInsights()
  setUrl(URL_DEFAULT)

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  consolePage?.remove()
  consolePage = null
  document.documentElement.className = ''
  resetLocale()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountPage(options: QueryInsightsPageOptions = {}) {
  consolePage?.remove()
  consolePage = document.createElement('div')
  document.body.append(consolePage)

  return mountQueryInsightsPage(consolePage, options)
}

async function renderApp() {
  await act(async () => {
    root.render(<FirestoreQueryInsightsApp />)
  })

  await flushAsync()
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

async function click(selector: string) {
  await act(async () => {
    query(selector).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync(6)
}

function menuItems() {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary')).map((button) => ({
    item: button.dataset.item,
    disabled: button.disabled,
  }))
}

/**
 * Feeds capture.ts in exactly the shape of the message the interceptor sends (if omitted, the 12 of the real response).
 */
function seedCapture(queries: unknown[] = fixtureQueries(), database = '(default)') {
  saveQueryInsights(
    {
      firestoreInsightsProject: PROJECT_ID,
      firestoreInsightsDatabase: database,
      firestoreInsightsStart: INTERVAL.start,
      firestoreInsightsEnd: INTERVAL.end,
      firestoreInsightsQueries: queries,
    },
    {} as any,
  )
}

function onlyExport(trackCalls: TrackCall[]): TrackCall {
  const exports = trackCalls.filter((call) => call.event === 'export')

  expect(exports).toHaveLength(1)

  return exports[0] as TrackCall
}

function expectNoSecrets(trackCalls: TrackCall[]) {
  const sent = JSON.stringify(trackCalls)

  for (const secret of SECRETS) {
    expect(sent.includes(secret), secret).toBe(false)
  }
}

/** The product's CSV puts quotes around every cell (entitiesToCsv, the same rule as the Firestore export). */
function csvLine(cells: string[]): string {
  return cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')
}

const TABLE_COLUMNS = [
  'query',
  'executions',
  'readOperations',
  'avgLatencyMs',
  'errors',
  'avgDocumentsScanned',
  'avgIndexEntriesScanned',
  'avgResultsReturned',
  'documentsScannedPerResult',
  'indexEntriesScannedPerResult',
]

function baseProps(plan: 'basic' | 'advanced', format: 'csv' | 'json') {
  return {
    plan,
    screen: 'firestore_query_insights',
    format,
    licensed: plan === 'advanced',
    license_id: plan === 'advanced' ? LICENSE.licenseKeyId : null,
    isTrial: false,
    ...LANG,
    stream: false,
    csv_flatten: false,
    json_layout: null,
    csv_delimiter: null,
    document_path: false,
    document_times: false,
    timestamp_format: null,
    reference_format: null,
    json_types: false,
    duration: expect.any(Number),
  }
}

describe('FirestoreQueryInsightsApp: the menu', () => {
  it('basic: CSV, JSON and 🚀 Upgrade, with a left half', async () => {
    stubBackground({ license: null })
    mountPage()

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(menuItems()).toEqual([
      { item: 'export-csv', disabled: false },
      { item: 'export-json', disabled: false },
      { item: 'upgrade', disabled: false },
    ])
  })

  it('advanced: CSV, JSON and the plan row, without Upgrade', async () => {
    stubBackground({ license: LICENSE })
    mountPage()

    await renderApp()

    expect(menuItems()).toEqual([
      { item: 'export-csv', disabled: false },
      { item: 'export-json', disabled: false },
    ])
    expect(container.querySelector('[data-item="upgrade"]')).toBeNull()
  })

  it('the left half and the file items are disabled with the reason noQueries when there are no queries in that period', async () => {
    stubBackground({ license: null })
    mountPage({ rows: [] })

    await renderApp()

    expect(query<HTMLButtonElement>('button.primary.export').disabled).toBe(true)
    expect(menuItems().filter((item) => item.item?.startsWith('export-'))).toEqual([
      { item: 'export-csv', disabled: true },
      { item: 'export-json', disabled: true },
    ])
    expect(query('button.primary.export').getAttribute('title')).toBe(MESSAGES.en.queryInsightsExport.noQueries)
  })
})

describe('basic: the table on screen', () => {
  it('left half = CSV: every page (12 rows) with a BOM, and returns to the starting page', async () => {
    const trackCalls = stubBackground({ license: null })
    const downloads = captureDownloads()
    const page = mountPage({ page: 1 })

    await renderApp()
    await click('button.primary.export')

    expect(downloads).toHaveLength(1)
    expect(downloads[0]?.filename).toMatch(/^firexport_query-insights_\d+\.csv$/)

    const text = await downloads[0]?.blob.text()
    const lines = (text ?? '').split('\n')

    expect(text?.startsWith(BOM)).toBe(true)
    expect(lines[0]?.replace(BOM, '')).toBe(csvLine(TABLE_COLUMNS))
    expect(lines).toHaveLength(13)
    expect(lines[1]).toBe(
      csvLine(['COLLECTION /fx_sort_probe SELECT _none_ PageSize 1000', '1', '0', '284', '0', '0', '0', '0', '-', '-']),
    )
    expect(page.currentPage()).toBe(1)

    expect(onlyExport(trackCalls).props).toEqual({
      ...baseProps('basic', 'csv'),
      success: true,
      count_table: 12,
      count_expected: 12,
      count_missing: 0,
      integrity: 'ok',
    })
    expectNoSecrets(trackCalls)
  })

  it('JSON: the top level is an array and the values are the text on screen', async () => {
    const trackCalls = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage()

    await renderApp()
    await click('[data-item="export-json"]')

    expect(downloads[0]?.filename).toMatch(/^firexport_query-insights_\d+\.json$/)

    const rows = JSON.parse((await downloads[0]?.blob.text()) ?? '')

    expect(rows).toHaveLength(12)
    expect(rows[1]).toMatchObject({ query: 'KIND __kind__', readOperations: '154', documentsScannedPerResult: '1.83' })
    expect(onlyExport(trackCalls).props.format).toBe('json')
  })

  it('puts out no file when a browser translator has changed the screen (page_translated)', async () => {
    const trackCalls = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage()
    document.documentElement.classList.add('translated-ltr')

    await renderApp()
    await click('button.primary.export')

    expect(downloads).toHaveLength(0)
    expect(alert).toHaveBeenCalledWith(MESSAGES.en.alert.pageTranslated)
    expect(onlyExport(trackCalls).props).toMatchObject({ success: false, failure_reason: 'page_translated' })
  })
})

describe('advanced: the response the console received', () => {
  it('JSON: the values of the response as they are + api, queryId, queryJson and the period', async () => {
    const trackCalls = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountPage()
    seedCapture()

    await renderApp()
    await click('[data-item="export-json"]')

    expect(downloads[0]?.filename).toMatch(/^firexport_query-insights_\d+\.json$/)

    const rows = JSON.parse((await downloads[0]?.blob.text()) ?? '')

    expect(rows).toHaveLength(12)
    expect(rows[0]).toMatchObject({
      query: 'COLLECTION /fx_sort_probe SELECT _none_ PageSize 1000',
      avgLatencyMs: 283.615,
      api: 'API_FIRESTORE',
      queryId: '2403333242379348293',
      queryJson: { collectionId: 'fx_sort_probe', pageSize: 1000 },
      periodStart: INTERVAL.start,
      periodEnd: INTERVAL.end,
    })

    expect(onlyExport(trackCalls).props).toEqual({
      ...baseProps('advanced', 'json'),
      success: true,
      count_table: 12,
      count_expected: 12,
      count_missing: 0,
      integrity: 'ok',
    })
    expectNoSecrets(trackCalls)
  })

  it('CSV: queryJson is one JSON cell', async () => {
    stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountPage()
    seedCapture()

    await renderApp()
    await click('button.primary.export')

    const text = (await downloads[0]?.blob.text()) ?? ''

    expect(downloads[0]?.filename).toMatch(/^firexport_query-insights_\d+\.csv$/)
    expect(text.split('\n')[0]?.replace(BOM, '')).toBe(
      csvLine([...TABLE_COLUMNS, 'api', 'queryId', 'queryJson', 'periodStart', 'periodEnd']),
    )
    expect(text).toContain('fx_crename_parent/p1')
  })

  it('gives the notReceived alert without a file when there is no received list (no_capture)', async () => {
    const trackCalls = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountPage()

    await renderApp()
    await click('button.primary.export')

    expect(downloads).toHaveLength(0)
    expect(alert).toHaveBeenCalledWith(MESSAGES.en.queryInsightsExport.notReceived)
    expect(onlyExport(trackCalls).props).toMatchObject({ success: false, failure_reason: 'no_capture' })
  })

  it('gives stale_capture without a file when the received list differs from the screen (the count, or a query of this page)', async () => {
    const trackCalls = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountPage()

    // The count differs: the list of the previous period is left over.
    seedCapture(fixtureQueries().slice(0, 11))

    await renderApp()
    await click('button.primary.export')

    // The count is the same, but a query of this page is missing.
    seedCapture(fixtureQueries().map((query, i) => (i === 0 ? { ...query, text: 'COLLECTION /other' } : query)))
    await click('button.primary.export')

    expect(downloads).toHaveLength(0)
    expect(trackCalls.filter((call) => call.event === 'export').map((call) => call.props.failure_reason)).toEqual([
      'stale_capture',
      'stale_capture',
    ])
  })

  it('does not use the list of another database', async () => {
    const trackCalls = stubBackground({ license: LICENSE })
    mountPage()
    seedCapture(fixtureQueries(), 'enter-mongo')

    await renderApp()
    await click('button.primary.export')

    expect(onlyExport(trackCalls).props.failure_reason).toBe('no_capture')
  })
})

describe('the event', () => {
  it(`screen is ${FIRESTORE_QUERY_INSIGHTS_SCREEN}: a contract from the moment it is sent`, () => {
    expect(FIRESTORE_QUERY_INSIGHTS_SCREEN).toBe('firestore_query_insights')
  })

  it('failureReasonOf: sends the message only for our own fixed texts, and only the name for anything else', () => {
    expect(failureReasonOf(new Error('no query insights table'))).toBe('Error: no query insights table')
    expect(failureReasonOf(new Error('timeout while moving to the next page'))).toBe(
      'Error: timeout while moving to the next page',
    )
    expect(failureReasonOf(new TypeError('COLLECTION /secret'))).toBe('TypeError')
    expect(failureReasonOf('nope')).toBe('unknown')
  })
})
