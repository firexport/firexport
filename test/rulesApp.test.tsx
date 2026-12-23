/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { resetRememberedConsoleLang, startConsoleLocale } from '../entrypoints/app.content/i18n'
import { FirestoreRulesApp } from '../entrypoints/app.content/rules/App'
import { FIRESTORE_RULES_SCREEN, failureReasonOf } from '../entrypoints/app.content/rules/useApp'
import { resetLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { captureDownloads, flushAsync, stubBackground } from './helpers/firestoreApp'
import type { StubLicense, TrackCall } from './helpers/firestoreApp'
import { emulateCodeMirror, layOutRulesEditors, rulesCardHtml, rulesContents, sampleRules } from './helpers/rulesPage'
import type { CodeMirrorLog, FakeEditor } from './helpers/rulesPage'

// **This is a regression test.** Export on Firestore > Rules (2026-09-30): asserts the app (rules/App.tsx) and its
// export (rules/useApp.tsx) on a model of the console. It is the specification of a new behavior, so it pins the
// correct behavior, not "the current behavior":
//
// - **Free for everyone**: basic and advanced produce the same file (`firestore.rules`, or `firestore.<id>.rules` for a
//   named database). The file is the editor's document as is (no BOM or line break added, `text/plain;charset=utf-8`).
// - The menu is `export-rules` (+ `upgrade` without a license, or the plan row `plan` with one). The label and tooltip
//   follow the same rules as on other screens (`Export` whatever the plan, poweredBy). When the editor is empty (or
//   only whitespace), the button and the file item are disabled and the reason is `rulesExport.noRules`.
// - The event is `export` with `screen: 'firestore_rules'`, `format: 'rules'`, and only the line count (`count_lines`)
//   and the outcome. **No path sends the text of the rules (emails, collection names).** The failure reasons are a
//   closed set (`no_rows`, `no_editor`, `partial_editor`, our fixed messages, error names).
// - The plan comes only from the stored license (`getLicense`); the LemonSqueezy validation (`getValidatedLicense`) is
//   not called. Nothing is written to storage.
//
// The editor is the model in helpers/rulesPage.ts, and CodeMirror's copy behavior is emulated (header comment of
// rulesEditorText.test.ts).
//
// **What this does not prove**: whether a file downloaded in the real console equals the published rules (on 2026-09-30
// it was measured only that the text read through CodeMirror's copy equals the original; a file that went through this
// app has not been downloaded for real yet), and whether `firebase deploy` accepts that file as is.

/**
 * The two languages sent with every console event: the tests do not set `<html lang>`, so they are an empty value and
 * English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

const BOM = '﻿'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const OPERATOR = 'operator@example.test'

const PROJECT = 'https://console.firebase.google.com/u/0/project/firexport-test'
const RULES_URL = `${PROJECT}/firestore/databases/-default-/security/rules`

/** End-user and schema values written in the rules. They must not leak into events. */
const SECRET_EMAIL = 'admin@example.test'
const SECRET_COLLECTION = 'fx_rules_secret'
const LONG = sampleRules(172, [
  `allow write: if request.auth.token.email == "${SECRET_EMAIL}";`,
  `match /${SECRET_COLLECTION}/{id} — a secret collection`,
])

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

function setOperatorMeta() {
  const meta = document.createElement('meta')
  meta.setAttribute('name', 'fbc-profile-acct')
  meta.setAttribute('content', OPERATOR)
  document.head.append(meta)
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())

  document.documentElement.lang = ''
  resetLocale()
  resetRememberedConsoleLang()
  setUrl(RULES_URL)
  setOperatorMeta()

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

  container.remove()
  consolePage?.remove()
  consolePage = null
  document.head.innerHTML = ''
  document.documentElement.lang = ''
  resetLocale()
  vi.unstubAllGlobals()
})

/**
 * Attaches the console's rules card to body (apart from the container, so that the React tree is not touched) and adds
 * a CodeMirror emulation to each editor. Returns the log of the editor that will be read (the only one in the single
 * view, the left one in the compare view).
 */
function mountRulesPage(
  options: Parameters<typeof rulesCardHtml>[0] & { copy?: boolean } = { editor: { doc: LONG, rendered: 50 } },
): CodeMirrorLog | null {
  consolePage?.remove()

  consolePage = document.createElement('div')
  consolePage.innerHTML = rulesCardHtml(options)
  document.body.append(consolePage)
  layOutRulesEditors(consolePage)

  const editors: FakeEditor[] = options.compare
    ? [options.compare.hidden, options.compare.left, options.compare.right]
    : [options.editor ?? { doc: '' }]
  const logs = rulesContents().map((content, index) =>
    emulateCodeMirror(content, { doc: editors[index]?.doc ?? '', copy: options.copy ?? true, cursor: 3 }),
  )

  return (options.compare ? logs[1] : logs[0]) ?? null
}

async function renderApp() {
  await act(async () => {
    root.render(<FirestoreRulesApp />)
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

async function waitForPoll() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))
  })
}

/** Records every type of message sent to the background. It is there to see that `getValidatedLicense` is not sent. */
function recordMessages(): string[] {
  const types: string[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any) => {
    types.push(String(message?.type))
    return false
  })

  return types
}

/**
 * What this screen always sends in an export event. Each case adds what depends on the outcome (success, count_lines,
 * failure_reason).
 */
function baseProps(plan: 'basic' | 'advanced') {
  return {
    plan,
    screen: 'firestore_rules',
    format: 'rules',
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

/**
 * The export keys of other screens that this screen **never** sends. They must not be sent even as 0 or a default
 * value.
 */
const ABSENT_KEYS = [
  'query',
  'scopeType',
  'scopeName',
  'count_table',
  'count_expected',
  'count_missing',
  'count_cache',
  'count_noCache',
  'count_partial',
  'count_absentField',
  'count_duplicate',
  'integrity',
  'advanced_diff_cells',
  'advanced_diff_rows',
  'advanced_diff_columns',
  'advanced_diff_kinds',
  'integrity_row',
  'integrity_document',
  'integrity_samples',
  'integrity_causes',
]

function expectNoKeys(props: { [key: string]: unknown } | undefined, keys: string[]) {
  for (const key of keys) {
    expect(Object.hasOwn(props ?? {}, key), key).toBe(false)
  }
}

/**
 * No value written in the rules appears anywhere in the events, and none of their lines does either (comments, match
 * paths).
 */
function expectNoRulesText(trackCalls: TrackCall[]) {
  const sent = JSON.stringify(trackCalls)

  for (const secret of [SECRET_EMAIL, SECRET_COLLECTION, 'fx_rules_01', 'rules_version', '한글', 'request.auth']) {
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

describe('FirestoreRulesApp: assembling the shared UI (2026-09-30)', () => {
  it('basic: the Export label, the Powered by Firexport tooltip, and two menu items, firestore.rules and 🚀 Upgrade', async () => {
    stubBackground({ license: null })
    mountRulesPage()

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')
    expect(menuItems()).toEqual([
      { item: 'export-rules', label: 'Export to firestore.rules', disabled: false },
      { item: 'upgrade', label: '🚀 Upgrade', disabled: false },
    ])
  })

  it('advanced: the same Export label as basic, the Advanced tooltip, one clickable item (firestore.rules), and the plan row in place of the upgrade (2026-10-01)', async () => {
    stubBackground({ license: LICENSE })
    mountRulesPage()

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport Pro')
    expect(menuItems().map((entry) => entry.item)).toEqual(['export-rules'])
    expect(menuRows()).toEqual(['Export to firestore.rules', '—', 'Firexport Pro'])
  })

  it('has no CSV, JSON, Settings, settings tags, progress overlay or card after the export', async () => {
    stubBackground({ license: null })
    mountRulesPage()

    await renderApp()

    for (const item of ['export-csv', 'export-json', 'settings']) {
      expect(container.querySelector(`[data-item="${item}"]`), item).toBeNull()
    }

    expect(container.querySelector('[data-option]')).toBeNull()
    expect(container.querySelector('.background')).toBeNull()
    expect(container.querySelector('.export-notice')).toBeNull()
  })

  it('has no button while the license is not known yet', async () => {
    stubBackground({ neverResolveLicense: true })
    mountRulesPage()

    await renderApp()

    expect(container.querySelector('.wrapper')).toBeNull()
  })

  it('comes up as basic when the license cannot be read (an { error } envelope): does not copy the known Firestore bug where the button never appears', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ licenseError: 'storage unavailable' })
    mountRulesPage()

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(log).toHaveBeenCalled()

    await click('button.primary.export')

    expect(onlyExport(tracks).props.plan).toBe('basic')
  })
})

describe('FirestoreRulesApp: disables Export when the editor is empty (2026-09-30)', () => {
  function expectDisabled(isDisabled: boolean) {
    const button = query<HTMLButtonElement>('button.primary.export')

    expect(button.disabled).toBe(isDisabled)
    expect(button.getAttribute('title')).toBe(isDisabled ? 'No rules to export' : null)
    expect(query<HTMLButtonElement>('[data-item="export-rules"]').disabled).toBe(isDisabled)
  }

  it.each([
    ['an empty document', ''],
    ['only whitespace and blank lines', '  \n\n\t'],
  ])(
    '%s disables the left half and the file item with the reason No rules to export; 🚀 Upgrade stays as it is',
    async (_label, doc) => {
      stubBackground({ license: null })
      mountRulesPage({ editor: { doc } })

      await renderApp()

      expectDisabled(true)
      expect(query<HTMLButtonElement>('[data-item="upgrade"]').disabled).toBe(false)
    },
  )

  it('is enabled when there is text, also for long rules that are only partly rendered', async () => {
    stubBackground({ license: null })
    mountRulesPage()

    await renderApp()

    expectDisabled(false)
  })

  it('stays enabled when the editor is not found (unknown): a failed read does not block', async () => {
    stubBackground({ license: null })

    await renderApp()

    expectDisabled(false)
  })

  it('follows the editor as it changes: empty document → text → empty document', async () => {
    stubBackground({ license: LICENSE })
    mountRulesPage({ editor: { doc: '' } })

    await renderApp()
    expectDisabled(true)

    mountRulesPage({ editor: { doc: "rules_version = '2';" } })
    await waitForPoll()
    expectDisabled(false)

    mountRulesPage({ editor: { doc: '' } })
    await waitForPoll()
    expectDisabled(true)
  })
})

describe('FirestoreRulesApp: console language (2026-09-30)', () => {
  it('in a Korean console the label, tooltip and reason are Korean; data-item and the file name stay the same', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    stubBackground({ license: null })
    mountRulesPage({ editor: { doc: '' } })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe(MESSAGES.ko.export.label)
    expect(query('button.primary.export').getAttribute('title')).toBe(MESSAGES.ko.rulesExport.noRules)
    expect(menuItems().map(({ item, label }) => ({ item, label }))).toEqual([
      { item: 'export-rules', label: MESSAGES.ko.rulesExport.toFile },
      { item: 'upgrade', label: MESSAGES.ko.export.upgrade },
    ])
    expect(MESSAGES.ko.rulesExport.toFile).toContain('firestore.rules')
  })

  it('all nine languages use the file name untranslated in the file item', () => {
    for (const [locale, messages] of Object.entries(MESSAGES)) {
      expect(messages.rulesExport.toFile, locale).toContain('firestore.rules')
    }
  })
})

describe('FirestoreRulesApp: one export (2026-09-30)', () => {
  it('basic, left half: (default) gives firestore.rules, the content is the whole document of the editor as is (no BOM), and the event has only counts', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    const log = mountRulesPage()

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual(['firestore.rules'])

    const [download] = downloads
    const text = await download?.blob.text()

    expect(text).toBe(LONG)
    expect(text?.startsWith(BOM)).toBe(false)
    expect(download?.blob.type).toBe('text/plain;charset=utf-8')

    const call = onlyExport(tracks)

    expect(call.props).toEqual({ ...baseProps('basic'), success: true, count_lines: 172 })
    expect(call.accountEmail).toBe(OPERATOR)
    expectNoKeys(call.props, ABSENT_KEYS)
    expectNoRulesText(tracks)
    expect(alert).not.toHaveBeenCalled()
    // The selection that covered everything for the copy is collapsed to a cursor at the start of the document.
    expect(log?.selection()).toEqual({ from: 0, to: 0 })
  })

  it('Export to firestore.rules in the More menu gives the same file', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountRulesPage()

    await renderApp()
    await click('[data-item="export-rules"]')

    expect(downloads.map((download) => download.filename)).toEqual(['firestore.rules'])
    await expect(downloads[0]?.blob.text()).resolves.toBe(LONG)
    expect(onlyExport(tracks).props).toEqual({ ...baseProps('basic'), success: true, count_lines: 172 })
  })

  // 2026-10-07, the 5-pass pack. This screen does not depend on the plan, but the plan in the event follows the same
  // gate as on other screens: when the pass ends while the tab is open, it is basic.
  it('an export after the pass has ended has the plan basic in its event', async () => {
    const now = Date.now()
    const tracks = stubBackground({ license: { ...LICENSE, endsAt: now + 10 * 60_000 } as StubLicense })
    captureDownloads()
    mountRulesPage()

    try {
      await renderApp()
      vi.setSystemTime(now + 20 * 60_000)
      await click('button.primary.export')

      expect(onlyExport(tracks).props).toMatchObject({ plan: 'basic', licensed: false, license_id: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('advanced gives the same file; only the plan and license in the event differ', async () => {
    const tracks = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    mountRulesPage()

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual(['firestore.rules'])
    await expect(downloads[0]?.blob.text()).resolves.toBe(LONG)
    expect(onlyExport(tracks).props).toEqual({ ...baseProps('advanced'), success: true, count_lines: 172 })
    expectNoRulesText(tracks)
  })

  it.each([
    [
      'a named database',
      `${PROJECT}/firestore/databases/enerprise-mode/security/rules`,
      'firestore.enerprise-mode.rules',
    ],
    [
      'a named database (multiple accounts, language parameter)',
      'https://console.firebase.google.com/u/1/project/firexport-test/firestore/databases/orders-eu/security/rules?hl=ko',
      'firestore.orders-eu.rules',
    ],
    ['-default- in the short path (/rules)', `${PROJECT}/firestore/databases/-default-/rules`, 'firestore.rules'],
    ['a decoded (default)', `${PROJECT}/firestore/databases/%28default%29/security/rules`, 'firestore.rules'],
  ])('%s: the file name follows the database in %s', async (_label, href, filename) => {
    setUrl(href)
    stubBackground({ license: null })
    const downloads = captureDownloads()
    mountRulesPage({ editor: { doc: 'x\ny' } })

    await renderApp()
    await click('button.primary.export')

    expect(downloads.map((download) => download.filename)).toEqual([filename])
    await expect(downloads[0]?.blob.text()).resolves.toBe('x\ny')
  })

  it('in the compare view it exports the version picked in the version list (left), not the hidden editor and not the right one (latest)', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    const left = sampleRules(12, ['the older version'])
    mountRulesPage({
      state: 'compare',
      compare: { hidden: { doc: 'hidden' }, left: { doc: left }, right: { doc: sampleRules(20, ['latest']) } },
    })

    await renderApp()
    await click('button.primary.export')

    await expect(downloads[0]?.blob.text()).resolves.toBe(left)
    expect(onlyExport(tracks).props.count_lines).toBe(12)
  })

  it('when the copy does not work but the document is fully rendered, produces the same file from those lines', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    const short = sampleRules(19)
    mountRulesPage({ editor: { doc: short }, copy: false })

    await renderApp()
    await click('button.primary.export')

    await expect(downloads[0]?.blob.text()).resolves.toBe(short)
    expect(onlyExport(tracks).props).toEqual({ ...baseProps('basic'), success: true, count_lines: 19 })
  })

  it('does not call the LemonSqueezy validation; reads only the stored license', async () => {
    const types = recordMessages()
    stubBackground({ license: LICENSE })
    mountRulesPage()

    await renderApp()
    await click('button.primary.export')

    expect(types).toContain('getLicense')
    expect(types).toContain('track')
    expect(types).not.toContain('getValidatedLicense')
  })

  it('writes nothing to storage: no query history, no read meter, nothing else', async () => {
    stubBackground({ license: null })
    captureDownloads()
    mountRulesPage()

    await renderApp()
    await click('button.primary.export')

    await expect(fakeBrowser.storage.local.get(null)).resolves.toEqual({})
    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})
  })

  it('FIRESTORE_RULES_SCREEN is firestore_rules, a contract from the moment it ships', () => {
    expect(FIRESTORE_RULES_SCREEN).toBe('firestore_rules')
  })
})

describe('FirestoreRulesApp: failure (2026-09-30)', () => {
  async function exportOnce() {
    await renderApp()
    await click('button.primary.export')
  }

  function expectFailure(tracks: TrackCall[], reason: string) {
    const call = onlyExport(tracks)

    expect(call.props).toEqual({ ...baseProps('basic'), success: false, failure_reason: reason })
    expectNoKeys(call.props, [...ABSENT_KEYS, 'count_lines'])
    expectNoRulesText(tracks)
  }

  it('no_editor when the editor is not found: no file, and the alert that the rules editor could not be read in full', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()

    await exportOnce()

    expect(downloads).toEqual([])
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.rulesExport.unreadable)
    expectFailure(tracks, 'no_editor')
  })

  it('partial_editor when the copy does not work and only part is rendered: does not produce a partial file', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountRulesPage({ editor: { doc: LONG, rendered: 50 }, copy: false })

    await exportOnce()

    expect(downloads).toEqual([])
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.rulesExport.unreadable)
    expectFailure(tracks, 'partial_editor')
  })

  it('no_rows when the editor became empty right before the click (clicked before it was disabled): does not produce an empty file', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountRulesPage({ editor: { doc: "rules_version = '2';" } })

    await renderApp()

    // The user deleted everything, and the half-second check has not run yet.
    mountRulesPage({ editor: { doc: ' \n ' } })
    await click('button.primary.export')

    expect(downloads).toEqual([])
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.rulesExport.noRules)
    expectFailure(tracks, 'no_rows')
  })

  it('our fixed message when the URL lost the database in the meantime, with the general failure alert', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    mountRulesPage()

    await renderApp()
    setUrl(`${PROJECT}/firestore/databases`)
    await click('button.primary.export')

    expect(downloads).toEqual([])
    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.failed)
    expect(log).toHaveBeenCalled()
    expectFailure(tracks, 'Error: no database in the console URL')
  })

  it('sends only the error name when the file cannot be created, even if the thrown message contains text of the rules', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const tracks = stubBackground({ license: null })
    mountRulesPage()
    vi.mocked(URL.createObjectURL).mockImplementation(() => {
      throw new TypeError(`blob failed for ${SECRET_EMAIL} in ${SECRET_COLLECTION}`)
    })

    await exportOnce()

    expect(alert).toHaveBeenCalledExactlyOnceWith(MESSAGES.en.alert.failed)
    expectFailure(tracks, 'TypeError')
  })
})

describe('failureReasonOf: a closed set (2026-09-30)', () => {
  it.each([
    [new Error('no database in the console URL'), 'Error: no database in the console URL'],
    [new TypeError('no database in the console URL'), 'TypeError: no database in the console URL'],
    [new Error(`rules mention ${SECRET_EMAIL}`), 'Error'],
    [new SyntaxError('Unexpected token < in JSON at position 0'), 'SyntaxError'],
    [new Error('no database in the console URL — extra'), 'Error'],
    [Object.assign(new Error('x'), { name: 'Weird name!' }), 'Error'],
    ['a string', 'unknown'],
    [null, 'unknown'],
  ])('%s → %s', (error, reason) => {
    expect(failureReasonOf(error)).toBe(reason)
  })
})

describe('FirestoreRulesApp — ui_view (2026-09-30)', () => {
  it('export_button has the same shape as on other screens and carries no screen', async () => {
    const tracks = stubBackground({ license: null })
    mountRulesPage()

    await renderApp()

    const views = tracks.filter((track) => track.event === 'ui_view').map((track) => track.props)

    expect(views).toEqual([{ ui: 'export_button', ...LANG }])
  })

  it("'🚀 Upgrade' opens the pricing dialog with export_menu", async () => {
    const tracks = stubBackground({ license: null })
    mountRulesPage()

    await renderApp()
    await click('[data-item="upgrade"]')

    expect(query('.overlay').classList.contains('active')).toBe(true)
    expect(tracks.filter((track) => track.props.ui === 'pricing_modal').map((track) => track.props)).toEqual([
      { ui: 'pricing_modal', from: 'export_menu', ...LANG },
    ])
  })
})
