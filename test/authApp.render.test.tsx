/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthUsersApp } from '../entrypoints/app.content/auth/App'
import { resetRememberedConsoleLang, startConsoleLocale } from '../entrypoints/app.content/i18n'
import { resetLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { DEFAULT_EXPORT_OPTIONS } from '../utils/exportOptions'
import type { ExportOptions } from '../utils/exportOptions'
import { captureDownloads, flushAsync, stubBackground } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// This is a regression test. It asserts as the correct behavior the result of Export of Authentication > Users
// (2026-09-29, the same way as Firestore) putting together the shared UI (ExportButton, ExportProgress, UpgradeDialogs)
// with the state of this screen:
//
// - The menu is `export-csv`, `export-json`, `settings` (+ `upgrade` without a license). `settings` is there since
//   2026-10-10 (it opens the same settings dialog as Firestore). There is no card after an export (ExportNotice). The
//   `data-item` names are the same as in Firestore, where Tier 2 looks for them.
// - Setting tags (`data-option`) appear only for the four that this screen follows (flatten, CSV delimiter, JSON
//   format, and the timestamp format of advanced). Path, times and reference format do not change the files of this
//   screen, so they do not appear even when turned on (2026-10-10).
// - The label, tooltip and plan row follow the same rules as Firestore (the label is `Export` whatever the plan,
//   poweredBy, and `plan` in place of `upgrade` when paid) and follow the console's language.
// - When the user table is empty, Export and the file items are disabled with the reason `authExport.noUsers`. Upgrade
//   can still be clicked.
// - `ui_view` (`export_button`, `export_menu`) has **the same shape** as in Firestore: it does not send `screen`.
// - The overlay during an export is `.background.active`, and the progress card says `authExport.progressNote` instead
//   of Firestore's sentence about reads.
//
// The user table is the real fixture (test/fixtures/auth-users/users-page2.ko.html: page 2 of the Korean console, 17
// rows) attached to body. The export flow itself (files, events, records) is not this file's job: it only looks at how
// the overlay and progress card are attached and removed.

const FIXTURE = readFileSync(join(process.cwd(), 'test/fixtures/auth-users/users-page2.ko.html'), 'utf8')

const AUTH_USERS_URL = 'https://console.firebase.google.com/u/0/project/firexport-test/authentication/users'

const LICENSE = { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 }

let root: Root
let container: HTMLDivElement
let consolePage: HTMLDivElement | null = null
let stop: (() => void) | null = null

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())

  document.documentElement.lang = ''
  resetLocale()
  resetRememberedConsoleLang()
  resetFeatureSwitchesForTest()

  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(AUTH_USERS_URL)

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
  document.documentElement.lang = ''
  resetLocale()
  vi.unstubAllGlobals()
})

/**
 * Attaches the console's users screen (search bar + table + paginator) to body, separately from the container so that
 * the React tree is not touched. With `empty`, the rows and the paginator are taken out of the real table: for an empty
 * search result the console empties tbody and removes the whole paginator (measured).
 */
function mountUsersPage({ empty = false }: { empty?: boolean } = {}) {
  consolePage?.remove()

  consolePage = document.createElement('div')
  consolePage.innerHTML = FIXTURE

  if (empty) {
    for (const row of consolePage.querySelectorAll('user-table table > tbody > tr')) {
      row.remove()
    }

    consolePage.querySelector('mat-paginator')?.remove()
  }

  document.body.append(consolePage)

  return consolePage
}

async function renderApp() {
  await act(async () => {
    root.render(<AuthUsersApp />)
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

function hoverMore() {
  // React synthesizes onMouseEnter from mouseover (the same way as in test/views.content.test.tsx).
  act(() => {
    query('.more').dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))
  })
}

async function waitForPoll() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))
  })
}

describe('AuthUsersApp: putting together the shared UI (2026-09-29)', () => {
  it('basic: the Export label, the Powered by Firexport tooltip, and CSV, JSON, Settings, 🚀 Upgrade in the menu', async () => {
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')
    expect(menuItems()).toEqual([
      { item: 'export-csv', label: 'Export to CSV', disabled: false },
      { item: 'export-json', label: 'Export to JSON', disabled: false },
      { item: 'settings', label: 'Settings', disabled: false },
      { item: 'upgrade', label: '🚀 Upgrade', disabled: false },
    ])
    // The same lines as in Firestore: the two file items / settings and upgrade (before 2026-10-10 there was only a
    // line before upgrade).
    expect(menuRows()).toEqual(['Export to CSV', 'Export to JSON', '—', 'Settings', '🚀 Upgrade'])
  })

  it('advanced: the same Export label as basic, the Advanced tooltip, the clickable items are CSV, JSON and Settings, and the plan row is in place of upgrade (2026-10-01)', async () => {
    stubBackground({ license: LICENSE })
    mountUsersPage()

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport Pro')
    expect(menuItems().map((entry) => entry.item)).toEqual(['export-csv', 'export-json', 'settings'])
    expect(menuRows()).toEqual(['Export to CSV', 'Export to JSON', '—', 'Settings', 'Firexport Pro'])
  })

  it('no tags without saved settings, and this screen has no card after an export (ExportNotice)', async () => {
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    expect(container.querySelector('.tag')).toBeNull()
    expect(container.querySelector('[data-option]')).toBeNull()
    expect(container.querySelector('.export-settings.active')).toBeNull()
    expect(container.querySelector('.notice-badge')).toBeNull()
    expect(container.querySelector('.export-notice')).toBeNull()
    expect(container.querySelector('.diff-notice')).toBeNull()
  })

  it('while the license is not known yet there is no button, and the overlay is there but closed', async () => {
    stubBackground({ neverResolveLicense: true })
    mountUsersPage()

    await renderApp()

    expect(container.querySelector('.wrapper')).toBeNull()
    expect(query('.background').classList.contains('active')).toBe(false)
  })

  it('the export overlay holds the loader in the same .background (popover="manual") as Firestore', async () => {
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    const background = query('.background')

    expect(background.getAttribute('popover')).toBe('manual')
    expect(background.querySelector('.loader')).not.toBeNull()
    // There is no progress card either while no export is running.
    expect(background.querySelector('.progress')).toBeNull()
  })
})

describe('AuthUsersApp: disables Export when there are no users (2026-09-29)', () => {
  function expectDisabled(isDisabled: boolean) {
    const button = query<HTMLButtonElement>('button.primary.export')

    expect(button.disabled).toBe(isDisabled)
    expect(button.getAttribute('title')).toBe(isDisabled ? 'No users to export' : null)
    expect(query<HTMLButtonElement>('[data-item="export-csv"]').disabled).toBe(isDisabled)
    expect(query<HTMLButtonElement>('[data-item="export-json"]').disabled).toBe(isDisabled)
  }

  it('with an empty table the left half, CSV and JSON are disabled with the reason No users to export; 🚀 Upgrade and the wrapper tooltip stay the same', async () => {
    stubBackground({ license: null })
    mountUsersPage({ empty: true })

    await renderApp()

    expectDisabled(true)
    expect(query<HTMLButtonElement>('[data-item="upgrade"]').disabled).toBe(false)
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')
  })

  it('same for advanced: disabled when the table is empty', async () => {
    stubBackground({ license: LICENSE })
    mountUsersPage({ empty: true })

    await renderApp()

    expectDisabled(true)
  })

  it('enabled when there are rows', async () => {
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    expectDisabled(false)
  })

  it('stays enabled when the user table cannot be found (unknown): not being able to read it does not block', async () => {
    stubBackground({ license: null })

    await renderApp()

    expectDisabled(false)
  })

  it('follows when the console redraws the table: empty result → rows → empty result', async () => {
    stubBackground({ license: null })
    mountUsersPage({ empty: true })

    await renderApp()
    expectDisabled(true)

    mountUsersPage()
    await waitForPoll()
    expectDisabled(false)

    mountUsersPage({ empty: true })
    await waitForPoll()
    expectDisabled(true)
  })
})

describe('AuthUsersApp: console language (2026-09-29)', () => {
  it('the label, tooltip and reason are Korean in a Korean console; data-item stays the same', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    stubBackground({ license: null })
    mountUsersPage({ empty: true })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe(MESSAGES.ko.export.label)
    expect(query('.wrapper').getAttribute('title')).toBe(MESSAGES.ko.export.poweredBy(false))
    expect(query('button.primary.export').getAttribute('title')).toBe(MESSAGES.ko.authExport.noUsers)
    expect(menuItems().map(({ item, label }) => ({ item, label }))).toEqual([
      { item: 'export-csv', label: MESSAGES.ko.export.toCsv },
      { item: 'export-json', label: MESSAGES.ko.export.toJson },
      { item: 'settings', label: MESSAGES.ko.export.settings },
      { item: 'upgrade', label: MESSAGES.ko.export.upgrade },
    ])
  })
})

/**
 * The tags of one item: `[data-option, text]`. Without tags, the button contains only the label text (the same contract
 * as Firestore).
 */
function tagsOf(item: string): Array<[string | undefined, string | null]> {
  return Array.from(container.querySelectorAll<HTMLElement>(`[data-item="${item}"] .tag`)).map((tag) => [
    tag.dataset.option,
    tag.textContent,
  ])
}

async function storeOptions(options: Partial<ExportOptions>) {
  await fakeBrowser.storage.local.set({ exportOptions: { ...DEFAULT_EXPORT_OPTIONS, ...options } })
}

describe('AuthUsersApp: follows four export settings (2026-10-10)', () => {
  /**
   * All seven settings at non-default values, with the three that this screen does not follow (path, times, reference)
   * turned on as well.
   */
  const ALL_ON: Partial<ExportOptions> = {
    flattenCsv: true,
    csvDelimiter: 'semicolon',
    documentPath: true,
    documentTimes: true,
    jsonLayout: 'lines',
    timestampFormat: 'unixMillis',
    referenceFormat: 'path',
  }

  it('advanced: flatten, ; and formats on CSV; JSONL and formats on JSON. No path or times tags', async () => {
    await storeOptions(ALL_ON)
    stubBackground({ license: LICENSE })
    mountUsersPage()

    await renderApp()

    expect(tagsOf('export-csv')).toEqual([
      ['flattenCsv', 'Flatten'],
      ['csvDelimiter', ';'],
      ['valueFormats', 'Formats'],
    ])
    expect(tagsOf('export-json')).toEqual([
      ['jsonLines', 'JSONL'],
      ['valueFormats', 'Formats'],
    ])
    expect(container.querySelector('[data-option="documentPath"], [data-option="documentTimes"]')).toBeNull()
  })

  it('basic: the timestamp format does not apply, so there is no formats tag. The three of the file tab still appear', async () => {
    await storeOptions(ALL_ON)
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    expect(tagsOf('export-csv')).toEqual([
      ['flattenCsv', 'Flatten'],
      ['csvDelimiter', ';'],
    ])
    expect(tagsOf('export-json')).toEqual([['jsonLines', 'JSONL']])
  })

  it('no formats tag even on advanced if only the reference format was changed, because the files of this screen stay the same', async () => {
    await storeOptions({ referenceFormat: 'path', documentPath: true })
    stubBackground({ license: LICENSE })
    mountUsersPage()

    await renderApp()

    expect(container.querySelector('.tag')).toBeNull()
  })

  it('Settings opens the same dialog as Firestore, and Save stores the settings and the tags follow', async () => {
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    expect(container.querySelector('.export-settings.active')).toBeNull()

    act(() => {
      query('[data-item="settings"]').click()
    })

    expect(container.querySelector('.export-settings.active')).not.toBeNull()

    const select = query<HTMLSelectElement>('.export-settings select[name="csvDelimiter"]')

    act(() => {
      select.value = 'semicolon'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    await act(async () => {
      query<HTMLButtonElement>('.export-settings .footer button.primary').click()
    })

    await flushAsync()

    expect(container.querySelector('.export-settings.active')).toBeNull()
    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
      exportOptions: { ...DEFAULT_EXPORT_OPTIONS, csvDelimiter: 'semicolon' },
    })
    expect(tagsOf('export-csv')).toEqual([['csvDelimiter', ';']])
  })

  it.each([
    ['basic', null, ['flattenCsv', 'csvDelimiter', 'jsonLayout', 'documentPath']],
    [
      'advanced',
      LICENSE,
      [
        'flattenCsv',
        'csvDelimiter',
        'jsonLayout',
        'jsonTypes',
        'documentPath',
        'documentTimes',
        'timestampFormat',
        'referenceFormat',
      ],
    ],
  ])(
    '%s: the rows of the dialog follow the plan of this tab (evening of 2026-10-14: basic does not have the four that are advanced only)',
    async (_plan, license, names) => {
      stubBackground({ license })
      mountUsersPage()

      await renderApp()

      act(() => {
        query('[data-item="settings"]').click()
      })

      expect(
        Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.export-settings [name]')).map(
          (control) => control.name,
        ),
      ).toEqual(names)
    },
  )

  it('the tags follow without a reload when another screen (the toolbar popup) saves', async () => {
    stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    expect(tagsOf('export-json')).toEqual([])

    await act(async () => {
      await storeOptions({ jsonLayout: 'yaml' })
    })

    await flushAsync()

    expect(tagsOf('export-json')).toEqual([['yaml', 'YAML']])
  })
})

describe('AuthUsersApp — ui_view (2026-09-29)', () => {
  it('export_button, and export_menu on first opening the menu, have the same shape as in Firestore: they do not send screen', async () => {
    const tracks = stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    hoverMore()
    hoverMore()
    await flushAsync()

    const views = tracks.filter((track) => track.event === 'ui_view').map((track) => track.props)

    expect(views).toEqual([
      { ui: 'export_button', ...LANG },
      { ui: 'export_menu', ...LANG },
    ])

    for (const props of views) {
      expect(props).not.toHaveProperty('screen')
    }
  })

  it("'🚀 Upgrade' opens the pricing dialog as export_menu, and that event has no screen either", async () => {
    const tracks = stubBackground({ license: null })
    mountUsersPage()

    await renderApp()

    await act(async () => {
      query('[data-item="upgrade"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushAsync()

    expect(query('.overlay').classList.contains('active')).toBe(true)
    expect(tracks.filter((track) => track.props.ui === 'pricing_modal').map((track) => track.props)).toEqual([
      { ui: 'pricing_modal', from: 'export_menu', ...LANG },
    ])
  })
})

describe('AuthUsersApp: the overlay and progress card during an export (2026-09-29)', () => {
  it('during the run .background is active and the card says authExport.progressNote, not the sentence about reads of Firestore', async () => {
    const tracks = stubBackground({ license: null })
    const downloads = captureDownloads()
    const page = mountUsersPage()

    // The real fixture is page 2 (51 – 67 of 67), so prev is enabled. The walk first rewinds to the first page (STEP1):
    // the table is not replaced right away when prev is pressed, which holds the export there, and after looking at the
    // card, the first page (the only page) is drawn to let it go on.
    const prev = page.querySelector<HTMLButtonElement>('mat-paginator button[aria-label="Previous page"]')
    const tbody = page.querySelector('user-table table > tbody')
    const label = page.querySelector<HTMLElement>('mat-paginator .mat-mdc-paginator-range-label')

    if (!prev || !tbody || !label) {
      throw new Error('the fixture has no paginator, tbody or label')
    }

    let prevClicks = 0
    prev.addEventListener('click', () => {
      prevClicks += 1
    })

    await renderApp()

    expect(query('.background').classList.contains('active')).toBe(false)

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushAsync(2)

    expect(prevClicks).toBe(1)
    expect(query('.background').classList.contains('active')).toBe(true)

    const progress = query('.background .progress')
    const notes = Array.from(progress.querySelectorAll('.note')).map((note) => note.textContent)

    expect(notes).toEqual([MESSAGES.en.authExport.progressNote])
    expect(progress.textContent).not.toContain('No extra Firestore reads')

    // Draws the first page: the result has only one page, so both buttons are disabled, and the walk scrapes this page
    // and ends.
    await act(async () => {
      label.textContent = ' 1 – 17 of 17 '
      prev.setAttribute('aria-disabled', 'true')
      // Draws the same 17 rows again as new nodes: the walk detects a page change from the childList changes of tbody.
      const firstPageRows = tbody.innerHTML
      tbody.innerHTML = firstPageRows
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    await flushAsync()

    expect(query('.background').classList.contains('active')).toBe(false)
    expect(container.querySelector('.background .progress')).toBeNull()
    expect(downloads.map((download) => download.filename)).toEqual([expect.stringMatching(/^firexport_\d+\.csv$/)])
    expect(tracks.filter((track) => track.event === 'export').map((track) => track.props.success)).toEqual([true])
    // The label says 67 users at the start and 17 at the end, so the list is taken to have shrunk during the run (it
    // compares with the larger of the start and end labels, 2026-09-29 code review), and the missing 50 are warned
    // about.
    expect(alert).toHaveBeenCalledWith(MESSAGES.en.alert.rowWarning(17, 67))
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('AuthUsersApp: features turned off', () => {
  it('only the two table buttons remain when Export is turned off', async () => {
    stubBackground()
    await startFeatureSwitches()
    act(() => {
      root.render(<AuthUsersApp />)
    })
    await flushAsync()
    expect(container.querySelector('button.primary.export')).not.toBeNull()

    await act(async () => {
      await setFeatureOn('auth/users/export', false)
    })
    expect(container.querySelector('button.primary.export')).toBeNull()
    expect(container.querySelectorAll('.auth-table-button')).toHaveLength(2)

    await act(async () => {
      await setFeatureOn('auth/users/export', true)
    })
    await flushAsync()
    expect(container.querySelector('button.primary.export')).not.toBeNull()
  })
})
