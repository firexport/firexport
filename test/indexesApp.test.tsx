/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { resetRememberedConsoleLang, startConsoleLocale } from '../entrypoints/app.content/i18n'
import { FirestoreIndexesApp } from '../entrypoints/app.content/indexes/App'
import { resetCapturedFirestoreIndexes, saveFirestoreIndexes } from '../entrypoints/app.content/indexes/capture'
import { FIRESTORE_INDEXES_SCREEN, failureReasonOf } from '../entrypoints/app.content/indexes/useApp'
import { resetLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { captureDownloads, flushAsync, stubBackground } from './helpers/firestoreApp'
import type { StubLicense, TrackCall } from './helpers/firestoreApp'
import { DEFAULT_EXEMPTION_ROWS, DEFAULT_INDEX_ROWS, mountIndexesPage } from './helpers/indexesPage'
import type { FakeIndexRow, IndexesPageOptions } from './helpers/indexesPage'

// **This is a regression test.** The Export of Firestore > Indexes (2026-09-30): asserts the app (indexes/App.tsx) and
// its export (indexes/useApp.tsx) on top of a model of the console. This is the spec of a new behavior, so it pins "the
// correct behavior":
//
// - **basic (free) = the table on screen**: **one JSON file** scraped from every page of the table on screen (manual =
//   composite indexes, automatic = exemptions). The top level is an array, cells that are lists stay lists, and there
//   is no BOM. It returns to the starting page. The menu is `export-json` and `upgrade`, and the left half is that JSON
//   too.
// - **advanced (paid) = the responses the console received**: **one `firestore.indexes.json`**
//   (`firestore.<id>.indexes.json` for a named database, with text identical to the CLI's down to the byte). The menu
//   has only `export-indexes-json`, and the left half is that file too. If no list was received it is `no_capture`, and
//   if it differs from the screen it is `stale_capture` (both give the `indexesExport.notReceived` alert and no file).
// - When the table on screen is empty (the empty state), the left half and the file item are disabled and the reason is
//   `indexesExport.noIndexes`.
// - The event is `export` with `screen: 'firestore_indexes'`, `format` **always `json`**, `index_view` (basic
//   `composite` or `field_overrides`, advanced `all`), counts and verdicts. **Collection groups, field paths and index
//   IDs are not sent in any branch.** advanced adds two counts (`count_composite`, `count_fieldOverrides`). The failure
//   reasons are a closed set. Nothing is written to storage.
//
// This file pins **four decisions of 2026-09-30** (made the same day, after the first version was seen in the real
// console). The background: the index JSON exported by basic is a copy of the table on screen, so it cannot be used for
// `firebase deploy`. The file name and a notice on screen say so.
//  1. **No notice goes inside the file**: no note field and no comment. The top level of the basic JSON stays an array.
//  2. **File names**: `firexport_index-table_{time}.json` for the manual table and
//     `firexport_index-exemptions_{time}.json` for the automatic one. The advanced `firestore.indexes.json` and
//     `firestore.{db}.indexes.json` stay as they are.
//  3. **The notice on screen**: right after a basic export, a badge appears next to Export, and a card opens when the
//     mouse is over it (the same way as the card after a Firestore export; it is the same shell). For both manual and
//     automatic, and never for advanced. The analytics values are reused from existing ones (`export_notice` of
//     `ui_view`, and `from: 'export_notice'` of the pricing dialog).
//  4. **CSV was removed**: there is none in the menu or the left half, and no building of CSV rows for advanced.
//
// The console is the model in helpers/indexesPage.ts, and the lists for advanced are real responses
// (test/fixtures/firestore-indexes/) fed to capture.ts in exactly the shape of the message the interceptor sends.
//
// **What this does not prove**: the table, paging and place (height, spacing) of the real console, and whether the
// console receives these responses in this order. There is no file received from the real console yet.

/**
 * The two languages sent with every console event: the tests do not set `<html lang>`, so they are an empty value and
 * English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

const BOM = '﻿'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const OPERATOR = 'operator@example.test'

const PROJECT_ID = 'firexport-test'
const PROJECT = `https://console.firebase.google.com/u/0/project/${PROJECT_ID}`
const MANUAL_URL = `${PROJECT}/firestore/databases/-default-/indexes`
const AUTOMATIC_URL = `${PROJECT}/firestore/databases/-default-/indexes/automatic?selectedTab=automatic`

/** Schema text that must not leak into events: collection groups, field paths and index IDs. */
const SECRETS = [
  'fx_basic',
  'fx_fieldnames',
  'fx_group',
  'fx_vectors',
  'fx_ttl',
  'meta.score',
  '`a b`',
  'embedding',
  'expireAt',
  'CICAgJim14AK',
  'CICAgOjXh4EK',
  'secret_customers',
]

function fixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/firestore-indexes/${name}`), 'utf8')
}

let root: Root
let container: HTMLDivElement
let consolePage: HTMLDivElement | null = null
let stop: (() => void) | null = null

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())

  document.documentElement.lang = ''
  resetLocale()
  resetRememberedConsoleLang()
  resetCapturedFirestoreIndexes()
  setUrl(MANUAL_URL)

  const meta = document.createElement('meta')
  meta.setAttribute('name', 'fbc-profile-acct')
  meta.setAttribute('content', OPERATOR)
  document.head.append(meta)

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  stop?.()
  stop = null

  await act(async () => {
    root.unmount()
  })

  vi.useRealTimers()
  container.remove()
  consolePage?.remove()
  consolePage = null
  document.head.innerHTML = ''
  document.documentElement.lang = ''
  resetLocale()
  vi.unstubAllGlobals()
})

/**
 * Attaches the console's indexes page to the body (separately from the container, so the React tree is not touched).
 */
function mountPage(options: IndexesPageOptions) {
  consolePage?.remove()
  consolePage = document.createElement('div')
  document.body.append(consolePage)

  return mountIndexesPage(consolePage, options)
}

async function renderApp() {
  await act(async () => {
    root.render(<FirestoreIndexesApp />)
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

/** All rows of the menu: text for the items and the plan row, '—' for a line (`.divider`). */
function menuRows() {
  return Array.from(container.querySelector('.dropdown')?.children ?? []).map((child) =>
    child.classList.contains('divider') ? '—' : child.textContent,
  )
}

function menuItems() {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary')).map((button) => ({
    item: button.dataset.item,
    label: button.textContent,
    disabled: button.disabled,
  }))
}

async function click(selector: string) {
  await act(async () => {
    query(selector).dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync()
}

/**
 * Feeds capture.ts in exactly the shape of the message the interceptor sends, with both lists (if omitted, the real
 * (default) responses).
 */
function seedCapture({
  indexes = JSON.parse(fixture('default.indexes.response.json')).indexes,
  fields = JSON.parse(fixture('default.fields-console.response.json')).fields,
  database = '(default)',
}: {
  indexes?: unknown[] | null
  fields?: unknown[] | null
  database?: string
} = {}) {
  const send = (kind: 'indexes' | 'fields', items: unknown[]) => {
    saveFirestoreIndexes(
      {
        firestoreIndexesProject: PROJECT_ID,
        firestoreIndexesDatabase: database,
        firestoreIndexesKind: kind,
        firestoreIndexesItems: items,
        firestoreIndexesMore: false,
        firestoreIndexesAppend: false,
      },
      {} as any,
    )
  }

  if (indexes !== null) {
    send('indexes', indexes)
  }

  if (fields !== null) {
    send('fields', fields)
  }
}

/**
 * What this screen always sends with the export event. What differs per result (success, count_*, failure_reason) is
 * added by each case.
 */
function baseProps({
  plan,
  indexView,
}: {
  plan: 'basic' | 'advanced'
  indexView: 'composite' | 'field_overrides' | 'all' | null
}) {
  return {
    plan,
    screen: 'firestore_indexes',
    // Decided 2026-09-30 (CSV was removed): the `format` of this screen is always json.
    format: 'json',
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
    index_view: indexView,
    duration: expect.any(Number),
  }
}

/**
 * The export keys of other screens that this screen **never** sends. They must not be sent even as 0 or a default
 * value.
 */
const ABSENT_KEYS = [
  'query',
  'scopeType',
  'scopeName',
  'count_cache',
  'count_noCache',
  'count_partial',
  'count_absentField',
  'count_duplicate',
  'count_lines',
  'advanced_diff_cells',
  'advanced_diff_rows',
  'advanced_diff_columns',
  'advanced_diff_kinds',
  'integrity_row',
  'integrity_document',
  'integrity_samples',
  'integrity_causes',
]

/** An export that is not advanced (basic, and any failure) does not have the two spec counts. */
const SPEC_COUNT_KEYS = ['count_composite', 'count_fieldOverrides']

function expectNoKeys(props: { [key: string]: unknown } | undefined, keys: string[]) {
  for (const key of keys) {
    expect(Object.hasOwn(props ?? {}, key), key).toBe(false)
  }
}

function expectNoSchema(trackCalls: TrackCall[]) {
  const sent = JSON.stringify(trackCalls)

  for (const secret of SECRETS) {
    expect(sent.includes(secret), secret).toBe(false)
  }
}

function onlyExport(trackCalls: TrackCall[]): TrackCall {
  const exports = trackCalls.filter((call) => call.event === 'export')

  expect(exports).toHaveLength(1)

  const [call] = exports

  if (!call) {
    throw new Error('no export event')
  }

  return call
}

describe('FirestoreIndexesApp: assembly of the shared UI (2026-09-30)', () => {
  it('basic: Export label, Powered by Firexport tooltip, and a menu of JSON and 🚀 Upgrade, without CSV', async () => {
    stubBackground({ license: null })
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')
    expect(menuItems()).toEqual([
      { item: 'export-json', label: 'Export to JSON', disabled: false },
      { item: 'upgrade', label: '🚀 Upgrade', disabled: false },
    ])
    expect(container.querySelector('[data-item="export-csv"]')).toBeNull()
    // There is a line between the file item and the upgrade.
    expect(query('[data-item="upgrade"]').previousElementSibling?.className).toBe('divider')
  })

  it('advanced: the same Export label as basic, the Advanced tooltip, and firestore.indexes.json as the only item to click: neither CSV nor Upgrade, and the plan row in their place', async () => {
    stubBackground({ license: LICENSE })
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport Pro')
    expect(menuItems()).toEqual([
      { item: 'export-indexes-json', label: 'Export to firestore.indexes.json', disabled: false },
    ])
    expect(menuRows()).toEqual(['Export to firestore.indexes.json', '—', 'Firexport Pro'])
  })

  it('has no Settings and no settings tag, and no notice before an export, but has the overlay (while basic runs)', async () => {
    stubBackground({ license: null })
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()

    expect(container.querySelector('[data-item="settings"]')).toBeNull()
    expect(container.querySelector('[data-option]')).toBeNull()
    expect(container.querySelector('.notice-badge')).toBeNull()
    expect(container.querySelector('.export-notice')).toBeNull()
    expect(query('.background').getAttribute('popover')).toBe('manual')
    expect(query('.background').classList.contains('active')).toBe(false)
  })

  it('has no button while the license is not known yet', async () => {
    stubBackground({ neverResolveLicense: true })
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()

    expect(container.querySelector('.wrapper')).toBeNull()
  })

  it('shows basic when the license cannot be read (an { error } envelope): the known bug of the Firestore side is not carried over', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ licenseError: 'storage unavailable' })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(onlyExport(tracks).props.plan).toBe('basic')
  })

  it.each([
    ['manual', 'composite'],
    ['automatic', 'field_overrides'],
  ] as const)(
    '%s: with an empty table (the empty state) the left half and the file item are disabled with the reason No indexes to export, and Upgrade stays as it is',
    async (_label, view) => {
      stubBackground({ license: null })
      mountPage({ view, rows: [] })

      await renderApp()

      const button = query<HTMLButtonElement>('button.primary.export')
      expect(button.disabled).toBe(true)
      expect(button.getAttribute('title')).toBe('No indexes to export')
      expect(menuItems().map(({ item, disabled }) => [item, disabled])).toEqual([
        ['export-json', true],
        ['upgrade', false],
      ])
    },
  )

  it('the file item is disabled for advanced too when the table is empty', async () => {
    stubBackground({ license: LICENSE })
    mountPage({ view: 'composite', rows: [] })

    await renderApp()

    expect(query<HTMLButtonElement>('button.primary.export').disabled).toBe(true)
    expect(menuItems().map(({ item, disabled }) => [item, disabled])).toEqual([['export-indexes-json', true]])
  })

  it('the label and the reason are Korean in a Korean console (with the Korean word for "indexes"), while data-item and the file name stay the same', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    stubBackground({ license: LICENSE })
    mountPage({ view: 'composite', rows: [], lang: 'ko' })

    await renderApp()

    expect(query('button.primary.export').getAttribute('title')).toBe(MESSAGES.ko.indexesExport.noIndexes)
    expect(MESSAGES.ko.indexesExport.noIndexes).toContain('색인')
    expect(menuItems().map(({ item, label }) => ({ item, label }))).toEqual([
      { item: 'export-indexes-json', label: MESSAGES.ko.indexesExport.toIndexesJson },
    ])
  })

  it('all nine languages use the file name untranslated in the file item', () => {
    for (const [locale, messages] of Object.entries(MESSAGES)) {
      expect(messages.indexesExport.toIndexesJson, locale).toContain('firestore.indexes.json')
    }
  })

  it('ui_view has the same shape as on other screens and does not send screen', async () => {
    const tracks = stubBackground({ license: null })
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()

    expect(tracks.filter((track) => track.event === 'ui_view').map((track) => track.props)).toEqual([
      { ui: 'export_button', ...LANG },
    ])
  })

  it('FIRESTORE_INDEXES_SCREEN is firestore_indexes: a contract from the moment it is sent', () => {
    expect(FIRESTORE_INDEXES_SCREEN).toBe('firestore_indexes')
  })
})

describe('basic: every page of the table on screen (2026-09-30)', () => {
  /** The file name for the manual table: the name alone shows that it is not `firestore.indexes.json`. */
  const TABLE_FILE = /^firexport_index-table_\d+\.json$/
  /** The file name for the automatic table. */
  const EXEMPTIONS_FILE = /^firexport_index-exemptions_\d+\.json$/

  it('left half = JSON: manual (12 composite indexes, two pages), named …_index-table_…, and returns to the starting page', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    const page = mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual([expect.stringMatching(TABLE_FILE)])
    expect(downloads[0]?.blob.type).toBe('application/json')

    const text = (await downloads[0]?.blob.text()) ?? ''
    const rows = JSON.parse(text)

    expect(text.startsWith(BOM)).toBe(false)
    expect(rows).toHaveLength(12)
    expect(rows[0]).toStrictEqual({
      collectionGroup: 'fx_basic',
      fields: [
        { fieldPath: 'status', mode: 'Ascending' },
        { fieldPath: '__name__', mode: 'Descending' },
      ],
      queryScope: 'Collection',
      indexId: 'CICAgJim14AK',
      status: 'Enabled',
    })
    expect(rows[3]).toMatchObject({ collectionGroup: 'fx_group', queryScope: 'Collection group' })
    expect(rows[11]).toMatchObject({
      collectionGroup: 'fx_vectors',
      fields: [{}, {}, { fieldPath: 'embedding', mode: 'Vector<3>' }],
    })
    expect(page.clicks).toEqual(['next', 'previous'])
    expect(page.pageIndex()).toBe(0)

    const call = onlyExport(tracks)

    expect(call.props).toEqual({
      ...baseProps({ plan: 'basic', indexView: 'composite' }),
      success: true,
      count_table: 12,
      count_expected: 12,
      count_missing: 0,
      integrity: 'ok',
    })
    expect(call.accountEmail).toBe(OPERATOR)
    expectNoKeys(call.props, [...ABSENT_KEYS, ...SPEC_COUNT_KEYS])
    expectNoSchema(tracks)
    expect(alert).not.toHaveBeenCalled()
  })

  it('Export to JSON in the menu gives the same file: there is only one file item', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('[data-item="export-json"]')

    expect(downloads.map((download) => download.filename)).toEqual([expect.stringMatching(TABLE_FILE)])
    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toHaveLength(12)
    expect(onlyExport(tracks).props).toEqual({
      ...baseProps({ plan: 'basic', indexView: 'composite' }),
      success: true,
      count_table: 12,
      count_expected: 12,
      count_missing: 0,
      integrity: 'ok',
    })
  })

  // Decision 1: no notice goes inside the file, neither a note field nor a comment. The top level is an array and holds
  // only the scraped rows.
  it.each([
    [
      'manual',
      'composite',
      MANUAL_URL,
      DEFAULT_INDEX_ROWS,
      ['collectionGroup', 'fields', 'queryScope', 'indexId', 'status'],
    ],
    [
      'automatic',
      'field_overrides',
      AUTOMATIC_URL,
      DEFAULT_EXEMPTION_ROWS,
      ['collectionGroup', 'fieldPath', 'collectionScope', 'collectionGroupScope'],
    ],
  ] as const)(
    '%s: the top level of the file is an array and every row has only the columns of the table, without a note or notice field or a comment',
    async (_label, view, href, pageRows, columns) => {
      setUrl(href)
      stubBackground({ license: null })
      const downloads = captureDownloads()
      mountPage({ view, rows: [...pageRows] } as IndexesPageOptions)

      await renderApp()
      await click('button.primary.export')

      const text = (await downloads[0]?.blob.text()) ?? ''
      const parsed = JSON.parse(text)

      // Starts with `[` and ends with `]`: nothing was added before or after (a comment, a wrapping object).
      expect(text.startsWith('[\n')).toBe(true)
      expect(text.endsWith('\n]')).toBe(true)
      expect(text).toBe(JSON.stringify(parsed, null, 2))
      expect(Array.isArray(parsed)).toBe(true)
      expect(parsed).toHaveLength(pageRows.length)

      for (const row of parsed) {
        expect(Object.keys(row)).toEqual(columns)
      }

      // The words of the notice (what the card says) did not go into the file. There is no comment either (JSON.parse
      // has already passed; it throws on a comment).
      expect(text).not.toMatch(/firebase deploy|firestore\.indexes\.json|Advanced|\bPro\b|Firexport/i)
    },
  )

  it('automatic: the exemptions table, named …_index-exemptions_…, with the scopes as the list of texts per button, unchanged', async () => {
    setUrl(AUTOMATIC_URL)
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual([expect.stringMatching(EXEMPTIONS_FILE)])
    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toStrictEqual([
      {
        collectionGroup: 'fx_basic',
        fieldPath: 'note',
        collectionScope: ['Ascending: disabled', 'Descending: disabled', 'Arrays: disabled'],
        collectionGroupScope: ['No changes from automatic index settings'],
      },
      {
        collectionGroup: 'fx_group',
        fieldPath: 'kind',
        collectionScope: ['No changes from automatic index settings'],
        collectionGroupScope: ['Ascending: enabled', '+ 2 unchanged'],
      },
      {
        collectionGroup: 'fx_ttl',
        fieldPath: 'expireAt',
        collectionScope: ['Ascending: disabled', 'Descending: disabled', 'Arrays: disabled'],
        collectionGroupScope: ['No changes from automatic index settings'],
      },
    ])
    expect(onlyExport(tracks).props).toEqual({
      ...baseProps({ plan: 'basic', indexView: 'field_overrides' }),
      success: true,
      count_table: 3,
      count_expected: 3,
      count_missing: 0,
      integrity: 'ok',
    })
    expectNoSchema(tracks)
  })

  it('the file names of the two tables differ, and neither is firestore.indexes.json', async () => {
    stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')

    setUrl(AUTOMATIC_URL)
    mountPage({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })
    await click('button.primary.export')

    const names = downloads.map((download) => download.filename)

    expect(names).toEqual([expect.stringMatching(TABLE_FILE), expect.stringMatching(EXEMPTIONS_FILE)])

    for (const name of names) {
      expect(name).not.toContain('firestore.')
      expect(name).not.toContain('indexes.json')
      expect(name?.endsWith('.json')).toBe(true)
    }
  })

  it("Korean console: the values are the console's Korean and the column names stay English", async () => {
    stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(3, 4), lang: 'ko' })

    await renderApp()
    await click('button.primary.export')

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toStrictEqual([
      {
        collectionGroup: 'fx_group',
        fields: [
          { fieldPath: 'kind', mode: '오름차순' },
          { fieldPath: 'n', mode: '내림차순' },
          { fieldPath: '__name__', mode: '내림차순' },
        ],
        queryScope: '컬렉션 그룹',
        indexId: 'CICAgOjXh4EJ',
        status: '사용 설정됨',
      },
    ])
  })

  it('Enterprise table: adds the density, unique and name columns (on a page without the toggle row)', async () => {
    setUrl(`${PROJECT}/firestore/databases/enerprise-mode/indexes`)
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({
      view: 'composite',
      enterprise: true,
      rows: [
        { collectionGroup: 'fx_bson', fields: [['sku', 'asc']], scope: 'group', id: 'E2', sparse: true, name: 'sku_1' },
      ],
    })

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual([expect.stringMatching(TABLE_FILE)])
    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toStrictEqual([
      {
        collectionGroup: 'fx_bson',
        fields: [{ fieldPath: 'sku', mode: 'Ascending' }],
        queryScope: 'Collection group',
        indexId: 'E2',
        status: 'Enabled',
        density: true,
        unique: false,
        name: 'sku_1',
      },
    ])
    expect(onlyExport(tracks).props).toMatchObject({ index_view: 'composite', success: true, count_table: 1 })
  })

  // Seen in the real console 2026-09-30 (`enter-mongo`): there is no `queryScope` cell, there is a `multikey` cell, and
  // `unique` is a check.
  it('MongoDB compatible table: no queryScope key, and multikey and unique are the presence of the check', async () => {
    setUrl(`${PROJECT}/firestore/databases/enter-mongo/indexes`)
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({
      view: 'composite',
      mongo: true,
      rows: [
        {
          collectionGroup: 'fx_bson',
          fields: [
            ['status', 'asc'],
            ['total', 'desc'],
          ],
          id: 'M1',
          multikey: true,
        },
        { collectionGroup: 'fx_bson', fields: [['sku', 'asc']], id: 'M2', sparse: true, unique: true, name: 'sku_1' },
      ],
    })

    await renderApp()
    await click('button.primary.export')

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toStrictEqual([
      {
        collectionGroup: 'fx_bson',
        fields: [
          { fieldPath: 'status', mode: 'Ascending' },
          { fieldPath: 'total', mode: 'Descending' },
        ],
        indexId: 'M1',
        status: 'Enabled',
        density: false,
        multikey: true,
        unique: false,
        name: '',
      },
      {
        collectionGroup: 'fx_bson',
        fields: [{ fieldPath: 'sku', mode: 'Ascending' }],
        indexId: 'M2',
        status: 'Enabled',
        density: true,
        multikey: false,
        unique: true,
        name: 'sku_1',
      },
    ])
    expect(onlyExport(tracks).props).toMatchObject({ index_view: 'composite', success: true, count_table: 2 })
  })

  it('pressed on the second page, exports everything from the first page on and comes back to the second page when done', async () => {
    stubBackground({ license: null })
    const downloads = captureDownloads()
    const page = mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, startPage: 1 })

    await renderApp()
    await click('button.primary.export')

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toHaveLength(12)
    expect(page.clicks).toEqual(['previous', 'next'])
    expect(page.pageIndex()).toBe(1)
  })

  it('gives rows_missing and a warning alert when there are fewer than the number in the label, and the file still goes out', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(0, 6) })
    const label = consolePage?.querySelector('.mat-mdc-paginator-range-label')

    if (label) {
      label.textContent = ' 1 – 6 of 7 '
    }

    await renderApp()
    await click('button.primary.export')

    expect(downloads).toHaveLength(1)
    expect(onlyExport(tracks).props).toMatchObject({
      success: true,
      count_table: 6,
      count_expected: 7,
      count_missing: 1,
      integrity: 'rows_missing',
    })
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.rowWarning(6, 7))
  })

  it("the progress card shows this screen's sentence: nothing more is read from the database", async () => {
    vi.useFakeTimers()
    stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })

    expect(query('.background').classList.contains('active')).toBe(true)
    expect(query('.progress .note').textContent).toBe(MESSAGES.en.indexesExport.progressNote)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(query('.background').classList.contains('active')).toBe(false)
  })

  it('writes nothing to storage: no query history, no read meter, nothing else', async () => {
    stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')

    await expect(fakeBrowser.storage.local.get(null)).resolves.toEqual({})
    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})
  })
})

// Decision 3 (2026-09-30): right after indexes are exported with basic, a notice says that this file is a copy of the
// console table and that the firestore.indexes.json for deploying comes from Advanced, and gives the way to upgrade,
// the same way as the card after a Firestore export (ExportNotice).
describe('the notice after a basic export: this file is the console table (2026-09-30)', () => {
  // React computes onMouseEnter/onMouseLeave from pairs of mouseover/mouseout (as in ui.exportNotice.test.tsx).
  async function hoverNotice() {
    await act(async () => {
      query('.diff-notice').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })

    await flushAsync()
  }

  async function unhoverNotice() {
    await act(async () => {
      query('.diff-notice').dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })

    await flushAsync()
  }

  function isCardOpen() {
    return query('.export-notice').classList.contains('open')
  }

  function uiViews(tracks: TrackCall[]) {
    return tracks.filter((track) => track.event === 'ui_view').map((track) => track.props)
  }

  it.each([
    ['manual', 'composite', MANUAL_URL, DEFAULT_INDEX_ROWS],
    ['automatic', 'field_overrides', AUTOMATIC_URL, DEFAULT_EXEMPTION_ROWS],
  ] as const)(
    '%s: the badge appears next to Export right after the export and does not open by itself',
    async (_label, view, href, pageRows) => {
      setUrl(href)
      stubBackground({ license: null })
      const downloads = captureDownloads()
      mountPage({ view, rows: [...pageRows] } as IndexesPageOptions)

      await renderApp()
      expect(container.querySelector('.notice-badge')).toBeNull()

      await click('button.primary.export')

      expect(downloads).toHaveLength(1)
      // The badge is inside the control (.wrapper), after the More button: the same place as the Firestore card.
      expect(query('.wrapper > .diff-notice').previousElementSibling?.classList.contains('more')).toBe(true)
      expect(query('.notice-badge').textContent).toBe(MESSAGES.en.indexesExport.notice.badge)
      // It is not in the warning color: it does not talk about cut values.
      expect(query('.notice-badge').className).toBe('notice-badge')
      expect(isCardOpen()).toBe(false)
    },
  )

  it('the card opens when the mouse is over the badge: that it is the console table, that the file for deploying is Advanced, and two buttons', async () => {
    stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')
    await hoverNotice()

    const copy = MESSAGES.en.indexesExport.notice

    expect(isCardOpen()).toBe(true)
    expect(query('.notice-badge').classList.contains('active')).toBe(true)
    expect(query('.export-notice .title').textContent).toBe(copy.title)
    expect(query('.export-notice .body').textContent).toBe(copy.body)
    expect(query('.export-notice .dismiss').textContent).toBe(MESSAGES.en.notice.hide)
    expect(query('.export-notice .cta').textContent).toBe(copy.cta)
    // The point of what the card says: that it cannot be used for deploying, and the file name of Pro (Advanced before
    // 2026-11-23).
    expect(copy.body).toContain('firebase deploy')
    expect(copy.body).toContain('Pro')
    expect(copy.body).toContain('firestore.indexes.json')
    // Does not use the copy of the Firestore card: this copy is kept separately.
    expect(query('.export-notice').textContent).not.toContain(MESSAGES.en.notice.pitch)
    expect(query('.export-notice').textContent).not.toContain(MESSAGES.en.notice.cta)
    expect(container.querySelector('.export-notice .group')).toBeNull()
    // It is a popover in the top layer and it cuts off the tooltip of the wrapper: the same shell.
    expect(query('.export-notice').getAttribute('popover')).toBe('manual')
    expect(query('.export-notice').getAttribute('title')).toBe('')

    await unhoverNotice()
    expect(isCardOpen()).toBe(false)
  })

  it('ui_view is the existing value export_notice: once per export, when first opened, and once more for the next export, with no new value', async () => {
    const tracks = stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')
    expect(uiViews(tracks)).toEqual([{ ui: 'export_button', ...LANG }])

    await hoverNotice()
    await unhoverNotice()
    await hoverNotice()
    await unhoverNotice()

    expect(uiViews(tracks)).toEqual([
      { ui: 'export_button', ...LANG },
      { ui: 'export_notice', ...LANG },
    ])

    await click('button.primary.export')
    await hoverNotice()

    expect(uiViews(tracks)).toEqual([
      { ui: 'export_button', ...LANG },
      { ui: 'export_notice', ...LANG },
      { ui: 'export_notice', ...LANG },
    ])
  })

  it('the button of the card closes the card and opens the pricing dialog with export_notice, and the badge stays', async () => {
    const tracks = stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')
    await hoverNotice()
    await click('.export-notice .cta')

    expect(isCardOpen()).toBe(false)
    expect(container.querySelector('.notice-badge')).not.toBeNull()
    expect(uiViews(tracks)).toEqual([
      { ui: 'export_button', ...LANG },
      { ui: 'export_notice', ...LANG },
      { ui: 'pricing_modal', from: 'export_notice', ...LANG },
    ])
  })

  it("'Hide until next export' removes the badge and the card, and they appear again on the next export, with nothing written to storage", async () => {
    stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')
    await hoverNotice()
    await click('.export-notice .dismiss')

    expect(container.querySelector('.diff-notice')).toBeNull()
    expect(container.querySelector('.export-notice')).toBeNull()
    await expect(fakeBrowser.storage.local.get(null)).resolves.toEqual({})
    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})

    await click('button.primary.export')

    expect(query('.notice-badge').textContent).toBe(MESSAGES.en.indexesExport.notice.badge)
    expect(isCardOpen()).toBe(false)
  })

  it('starting the next export removes the notice of the previous file: there is none while it runs, and a new one appears when it is done', async () => {
    vi.useFakeTimers()
    stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(downloads).toHaveLength(1)
    expect(container.querySelector('.notice-badge')).not.toBeNull()

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })

    // The second export is turning pages.
    expect(query('.background').classList.contains('active')).toBe(true)
    expect(container.querySelector('.notice-badge')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })

    expect(downloads).toHaveLength(2)
    expect(container.querySelector('.notice-badge')).not.toBeNull()
  })

  it.each([
    ['manual', 'composite', MANUAL_URL, DEFAULT_INDEX_ROWS],
    ['automatic', 'field_overrides', AUTOMATIC_URL, DEFAULT_EXEMPTION_ROWS],
  ] as const)('does not appear for advanced: %s', async (_label, view, href, pageRows) => {
    setUrl(href)
    const tracks = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountPage({ view, rows: [...pageRows] } as IndexesPageOptions)
    seedCapture()

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual(['firestore.indexes.json'])
    expect(container.querySelector('.diff-notice')).toBeNull()
    expect(container.querySelector('.notice-badge')).toBeNull()
    expect(container.querySelector('.export-notice')).toBeNull()
    expect(uiViews(tracks)).toEqual([{ ui: 'export_button', ...LANG }])
  })

  it('does not appear when no file went out: an export that ended with no_rows because the table is empty', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    mountPage({ view: 'composite', rows: [] })
    await click('[data-item="export-json"]')

    expect(downloads).toEqual([])
    expect(onlyExport(tracks).props.failure_reason).toBe('no_rows')
    expect(container.querySelector('.notice-badge')).toBeNull()
  })

  it('the notice of the previous export does not stay even when the next export fails', async () => {
    stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')
    expect(container.querySelector('.notice-badge')).not.toBeNull()

    mountPage({ view: 'composite', rows: [] })
    await click('[data-item="export-json"]')

    expect(downloads).toHaveLength(1)
    expect(container.querySelector('.notice-badge')).toBeNull()
  })

  it('disappears when a license is activated after a basic export: Advanced is not recommended to an advanced user', async () => {
    // stubBackground knows only the two license messages, so a listener is added directly to get as far as the
    // activation (as in firestoreApp.render.test.tsx).
    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      const type = message?.type

      if (type === 'validateLicenseKey') {
        sendResponse({ data: { error: null, valid: true } })
      } else if (type === 'activateLicenseKey') {
        sendResponse({ data: LICENSE })
      } else {
        sendResponse({ data: null })
      }

      return true
    })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    await click('button.primary.export')
    await hoverNotice()
    await click('.export-notice .cta')
    expect(query('.overlay').classList.contains('active')).toBe(true)

    await click('.overlay button.cta')

    const input = query<HTMLInputElement>('#licenseKey')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

    await act(async () => {
      setter?.call(input, LICENSE.licenseKey)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('.dimmed button.primary')

    expect(query('[data-item="plan"]').textContent).toBe('Firexport Pro')
    expect(container.querySelector('.diff-notice')).toBeNull()
    expect(container.querySelector('.notice-badge')).toBeNull()
  })

  it('the notice is Korean in a Korean console too (with the Korean word for "indexes"), while firebase deploy and firestore.indexes.json stay the same', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, lang: 'ko' })

    await renderApp()
    await click('button.primary.export')
    await hoverNotice()

    const copy = MESSAGES.ko.indexesExport.notice

    expect(query('.notice-badge').textContent).toBe(copy.badge)
    expect(query('.export-notice .title').textContent).toBe(copy.title)
    expect(query('.export-notice .body').textContent).toBe(copy.body)
    expect(query('.export-notice .cta').textContent).toBe(copy.cta)
    expect(query('.export-notice .dismiss').textContent).toBe(MESSAGES.ko.notice.hide)
    expect(copy.body).toContain('색인')
  })

  it('the notice in all nine languages leaves firebase deploy and the file name untranslated, and differs from the copy of the Firestore card', () => {
    for (const [locale, messages] of Object.entries(MESSAGES)) {
      const copy = messages.indexesExport.notice

      expect(copy.badge, locale).toContain('firebase deploy')
      expect(copy.body, locale).toContain('firebase deploy')
      expect(copy.body, locale).toContain('firestore.indexes.json')
      expect(copy.body, locale).toContain('Pro')
      // The word order of `Firebase CLI` differs per language (es `la CLI de Firebase`), so it is enough that both
      // words are there.
      expect(copy.body, locale).toContain('Firebase')
      expect(copy.body, locale).toContain('CLI')
      expect(copy.cta, locale).toContain('firestore.indexes.json')
      expect(copy.body, locale).not.toBe(messages.notice.pitch)
      expect(copy.cta, locale).not.toBe(messages.notice.cta)
      expect(copy.title, locale).not.toBe(messages.notice.title(1))
    }
  })
})

describe('advanced: the responses the console received (2026-09-30)', () => {
  // 2026-10-07: the 5-pass pack. When a pass ends with the tab open, the plan is checked again at the moment of the
  // click (before the first await), and it is basic (licenseGate.ts).
  it('pressed after the pass ended, it is basic without waiting for the timer: the table file and not the response file, plan basic', async () => {
    const now = Date.now()
    const tracks = stubBackground({ license: { ...LICENSE, endsAt: now + 10 * 60_000 } as StubLicense })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    seedCapture()

    try {
      await renderApp()
      vi.setSystemTime(now + 20 * 60_000)
      await click('button.primary.export')

      expect(downloads.map((download) => download.filename)).not.toContain('firestore.indexes.json')
      expect(onlyExport(tracks).props).toMatchObject({ plan: 'basic', licensed: false, license_id: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it("left half = firestore.indexes.json: identical to the CLI's output down to the byte, and the event has all and the two spec counts", async () => {
    const tracks = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    const page = mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    seedCapture()

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual(['firestore.indexes.json'])
    expect(downloads[0]?.blob.type).toBe('application/json')
    await expect(downloads[0]?.blob.text()).resolves.toBe(fixture('default.firebase-tools.json'))
    // Turns no page.
    expect(page.clicks).toEqual([])

    const call = onlyExport(tracks)

    expect(call.props).toEqual({
      ...baseProps({ plan: 'advanced', indexView: 'all' }),
      success: true,
      count_table: 12,
      count_expected: 12,
      count_missing: 0,
      integrity: 'ok',
      count_composite: 12,
      count_fieldOverrides: 3,
    })
    expectNoKeys(call.props, ABSENT_KEYS)
    expectNoSchema(tracks)
    expect(alert).not.toHaveBeenCalled()
  })

  it('the same file on automatic too (by the menu item), compared by the number of exemptions (3, without __default__)', async () => {
    setUrl(AUTOMATIC_URL)
    const tracks = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountPage({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })
    seedCapture()

    await renderApp()
    await click('[data-item="export-indexes-json"]')

    await expect(downloads[0]?.blob.text()).resolves.toBe(fixture('default.firebase-tools.json'))
    expect(onlyExport(tracks).props).toMatchObject({ index_view: 'all', count_table: 3, count_expected: 3 })
  })

  it.each([
    ['enerprise-mode', 'firestore.enerprise-mode.indexes.json'],
    ['enter-mongo', 'firestore.enter-mongo.indexes.json'],
  ])('named database %s: %s, with the lists of that database', async (database, filename) => {
    setUrl(`${PROJECT}/firestore/databases/${database}/indexes`)
    stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    const indexes = JSON.parse(fixture(`${database}.indexes.response.json`)).indexes
    mountPage({
      view: 'composite',
      enterprise: true,
      rows: indexes.map((index: any, i: number) => ({
        collectionGroup: 'x',
        fields: [['a', 'asc']],
        id: index.name.split('/').at(-1),
        name: `n${i}`,
      })),
    })
    seedCapture({ indexes, fields: JSON.parse(fixture(`${database}.fields-console.response.json`)).fields, database })

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual([filename])
    await expect(downloads[0]?.blob.text()).resolves.toBe(fixture(`${database}.firebase-tools.json`))
  })

  describe('stops without a file when there is no received list or it differs from the screen', () => {
    function expectFailure(tracks: TrackCall[], reason: string) {
      const call = onlyExport(tracks)

      expect(call.props).toEqual({
        ...baseProps({ plan: 'advanced', indexView: 'all' }),
        success: false,
        failure_reason: reason,
      })
      expectNoKeys(call.props, [...ABSENT_KEYS, ...SPEC_COUNT_KEYS, 'count_table'])
      expectNoSchema(tracks)
    }

    it('nothing was received: no_capture and the "not received" alert', async () => {
      const tracks = stubBackground({ license: LICENSE })
      const downloads = captureDownloads()
      mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

      await renderApp()
      await click('button.primary.export')

      expect(downloads).toEqual([])
      expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.indexesExport.notReceived)
      expectFailure(tracks, 'no_capture')
    })

    it.each([
      ['only the index list', { fields: null }],
      ['only the field list', { indexes: null }],
    ])('%s was received: no_capture', async (_label, seed) => {
      const tracks = stubBackground({ license: LICENSE })
      const downloads = captureDownloads()
      mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
      seedCapture(seed)

      await renderApp()
      await click('button.primary.export')

      expect(downloads).toEqual([])
      expectFailure(tracks, 'no_capture')
    })

    it('only the lists of another database: no_capture', async () => {
      const tracks = stubBackground({ license: LICENSE })
      captureDownloads()
      mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
      seedCapture({ database: 'enter-mongo' })

      await renderApp()
      await click('button.primary.export')

      expectFailure(tracks, 'no_capture')
    })

    it('the number of received indexes differs from the number in the label: stale_capture', async () => {
      const tracks = stubBackground({ license: LICENSE })
      const downloads = captureDownloads()
      mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
      seedCapture({ indexes: JSON.parse(fixture('default.indexes.response.json')).indexes.slice(1) })

      await renderApp()
      await click('button.primary.export')

      expect(downloads).toEqual([])
      expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.indexesExport.notReceived)
      expectFailure(tracks, 'stale_capture')
    })

    it('the number is the same but an index ID of this page is not in the list: stale_capture', async () => {
      const tracks = stubBackground({ license: LICENSE })
      captureDownloads()
      const rows: FakeIndexRow[] = DEFAULT_INDEX_ROWS.map((row, i) => (i === 0 ? { ...row, id: 'NEWINDEX' } : row))
      mountPage({ view: 'composite', rows })
      seedCapture()

      await renderApp()
      await click('button.primary.export')

      expectFailure(tracks, 'stale_capture')
    })

    it('automatic: the number of exemptions differs: stale_capture', async () => {
      setUrl(AUTOMATIC_URL)
      const tracks = stubBackground({ license: LICENSE })
      const downloads = captureDownloads()
      mountPage({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS.slice(0, 2) })
      seedCapture()

      await renderApp()
      await click('[data-item="export-indexes-json"]')

      expect(downloads).toEqual([])
      expectFailure(tracks, 'stale_capture')
    })
  })
})

describe('failure, cancel and leaving (2026-09-30)', () => {
  it('no_rows when the table was empty right before the click (clicked before it was disabled): does not put out an empty file', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    mountPage({ view: 'composite', rows: [] })
    await click('[data-item="export-json"]')

    expect(downloads).toEqual([])
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.noData)
    expect(onlyExport(tracks).props).toEqual({
      ...baseProps({ plan: 'basic', indexView: 'composite' }),
      success: false,
      failure_reason: 'no_rows',
    })
  })

  it('the table is not drawn yet: Error: no indexes table (index_view null) and the general failure alert', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    consolePage?.querySelector('composite-container')?.remove()
    await click('[data-item="export-json"]')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    })

    expect(downloads).toEqual([])
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.failed)
    expect(onlyExport(tracks).props).toEqual({
      ...baseProps({ plan: 'basic', indexView: null }),
      success: false,
      failure_reason: 'Error: no indexes table',
    })
  })

  // Review of 2026-09-30: the advanced file went out as `all` even when the table was not drawn, which differed from
  // the documentation ("null if the table is not drawn yet").
  it.each([
    ['left half (firestore.indexes.json)', 'button.primary.export'],
    ['firestore.indexes.json in the menu', '[data-item="export-indexes-json"]'],
  ] as const)(
    'index_view is null for advanced too (not all) when the table is not drawn yet: %s',
    async (_label, selector) => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const tracks = stubBackground({ license: LICENSE })
      const downloads = captureDownloads()
      mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
      seedCapture()

      await renderApp()
      consolePage?.querySelector('composite-container')?.remove()
      await click(selector)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 400))
      })

      expect(downloads).toEqual([])
      expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.failed)
      expect(onlyExport(tracks).props).toEqual({
        ...baseProps({ plan: 'advanced', indexView: null }),
        success: false,
        failure_reason: 'Error: no indexes table',
      })
    },
  )

  it('Error: no database in the console URL when the URL has lost the database', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    await renderApp()
    setUrl(`${PROJECT}/firestore/databases/Bad_DB/indexes`)
    await click('button.primary.export')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    })

    expect(onlyExport(tracks).props.failure_reason).toBe('Error: no database in the console URL')
  })

  it('switched from manual to automatic while running (the path changed): page_left, no alert, no file', async () => {
    vi.useFakeTimers()
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })

    setUrl(AUTOMATIC_URL)
    mountPage({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(downloads).toEqual([])
    expect(alert).not.toHaveBeenCalled()
    expect(onlyExport(tracks).props).toEqual({
      ...baseProps({ plan: 'basic', indexView: 'composite' }),
      success: false,
      failure_reason: 'page_left',
    })
  })

  it('the path is the same but the table changed (the console changed the screen first): page_left', async () => {
    vi.useFakeTimers()
    const tracks = stubBackground({ license: null })
    captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })

    mountPage({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(alert).not.toHaveBeenCalled()
    expect(onlyExport(tracks).props.failure_reason).toBe('page_left')
  })

  it('cancel: canceled, no file, and returns to the starting page', async () => {
    vi.useFakeTimers()
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    const page = mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async', startPage: 1 })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('.progress button.cancel').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(downloads).toEqual([])
    expect(alert).not.toHaveBeenCalled()
    expect(onlyExport(tracks).props).toEqual({
      ...baseProps({ plan: 'basic', indexView: 'composite' }),
      success: false,
      failure_reason: 'canceled',
    })
    expect(page.pageIndex()).toBe(1)
  })

  it('pressing once more while running does nothing: one event and one file', async () => {
    vi.useFakeTimers()
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      query('[data-item="export-json"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(downloads).toHaveLength(1)
    expect(tracks.filter((call) => call.event === 'export')).toHaveLength(1)
  })

  it('stops the running export when the screen is taken down (unmounted)', async () => {
    vi.useFakeTimers()
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    await act(async () => {
      root.render(<FirestoreIndexesApp />)
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(10)
    })

    await act(async () => {
      root.unmount()
      await vi.advanceTimersByTimeAsync(2_000)
    })

    root = createRoot(container)

    expect(downloads).toEqual([])
    expect(onlyExport(tracks).props.failure_reason).toBe('canceled')
  })

  it('sends only the error name when the file cannot be made (even if the thrown message holds a collection name)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ license: null })
    mountPage({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    vi.mocked(URL.createObjectURL).mockImplementation(() => {
      throw new TypeError('blob failed for secret_customers')
    })

    await renderApp()
    await click('button.primary.export')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    })

    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.failed)
    expect(onlyExport(tracks).props.failure_reason).toBe('TypeError')
    expectNoSchema(tracks)
  })
})

describe('failureReasonOf: a closed set (2026-09-30)', () => {
  it.each([
    [new Error('no indexes table'), 'Error: no indexes table'],
    [new Error('no exemptions table'), 'Error: no exemptions table'],
    [new Error('no previous button'), 'Error: no previous button'],
    [new Error('no next button'), 'Error: no next button'],
    [new Error('timeout while moving to the previous page'), 'Error: timeout while moving to the previous page'],
    [new Error('timeout while moving to the next page'), 'Error: timeout while moving to the next page'],
    [new Error('no project in the console URL'), 'Error: no project in the console URL'],
    [new Error('no database in the console URL'), 'Error: no database in the console URL'],
    [new TypeError('no indexes table'), 'TypeError: no indexes table'],
    [new Error('no users table'), 'Error'],
    [new Error('no prev button'), 'Error'],
    [new Error('timeout while moving to the first page'), 'Error'],
    [new Error('no indexes table — fx_basic'), 'Error'],
    [new SyntaxError('Unexpected token < in JSON at position 0'), 'SyntaxError'],
    [Object.assign(new Error('x'), { name: 'Weird name!' }), 'Error'],
    ['a string', 'unknown'],
    [null, 'unknown'],
  ])('%s → %s', (error, reason) => {
    expect(failureReasonOf(error)).toBe(reason)
  })
})
