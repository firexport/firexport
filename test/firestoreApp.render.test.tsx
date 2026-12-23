/** @vitest-environment happy-dom */
import { DEFAULT_EXPORT_OPTIONS } from '../utils/exportOptions'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { FirestoreApp, NO_RESULTS_REASON } from '../entrypoints/app.content/firestore/App'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { cachedDocuments } from './helpers/cache'
import type { ExportSurface } from '../entrypoints/app.content/firestore/useApp'
import { ExportSettingsDialog } from '../entrypoints/app.content/ui/ExportSettingsDialog'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderEditorPage,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'
import { endSettingsScroll, fakeSettingsLayout, scrollSettingsBody } from './helpers/settingsLayout'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// This is a characterization test. It pins the result of FirestoreApp assembling the shared UI (ExportButton,
// UpgradeDialogs) with the state of the Firestore surface: the label, tooltip and menu items for each plan, not drawing
// the button while the license is still unknown, and an upgrade activation really replacing this surface's license
// state. The last one is the only seam of the refactoring (onActivated of useUpgrade → setLicense of useFirestoreApp).
//
// Export is pressed only once, to check the wiring by which the card after a basic export (ExportNotice) opens the
// pricing dialog as export_notice (2026-09-21). The export itself is covered at the hook level by
// test/useApp.export.test.ts.

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  vi.unstubAllGlobals()
})

async function renderApp(surface?: ExportSurface) {
  await act(async () => {
    root.render(<FirestoreApp surface={surface} />)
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

function clickButtonWithText(text: string) {
  const target = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === text)

  if (!target) {
    throw new Error(`no button with text ${text}`)
  }

  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function menuLabels() {
  return Array.from(container.querySelectorAll('.dropdown button.secondary')).map((button) => button.textContent)
}

/** All rows of the menu: text for the items and the plan row, '—' for a line (`.divider`). */
function menuRows() {
  return Array.from(container.querySelector('.dropdown')?.children ?? []).map((child) =>
    child.classList.contains('divider') ? '—' : child.textContent,
  )
}

function typeInto(selector: string, value: string) {
  const input = query<HTMLInputElement>(selector)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

  if (!setter) {
    throw new Error('HTMLInputElement.prototype.value has no setter')
  }

  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const LICENSE = { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 }

describe('FirestoreApp: assembling the shared UI', () => {
  it('basic plan: Export label, Powered by Firexport tooltip, four menu items (CSV / JSON / settings / 🚀 Upgrade)', async () => {
    stubBackground({ license: null })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')
    // 'Export to JSON' is the item the Tier 2 harness looks for by its **exact text**.
    expect(menuLabels()).toEqual(['Export to CSV', 'Export to JSON', 'Settings', '🚀 Upgrade'])
    expect(container.querySelector('[data-item="plan"]')).toBeNull()
  })

  it('advanced plan: the same Export label as basic, the Advanced tooltip, and a plan row that cannot be pressed in place of the upgrade (2026-10-01)', async () => {
    stubBackground({ license: LICENSE })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport Pro')
    expect(menuLabels()).toEqual(['Export to CSV', 'Export to JSON', 'Settings'])
    // In the same group as Settings, like `🚀 Upgrade`: there is no line above it.
    expect(menuRows()).toEqual(['Export to CSV', 'Export to JSON', '—', 'Settings', 'Firexport Pro'])
    expect(query('[data-item="plan"]').tagName).toBe('DIV')
  })

  describe('export settings (2026-09-23)', () => {
    function tagsOf(label: string) {
      const button = Array.from(container.querySelectorAll('.dropdown button.secondary')).find(
        (item) => item.firstChild?.textContent === label,
      )

      return Array.from(button?.querySelectorAll('.tag') ?? []).map((tag) => tag.textContent)
    }

    function setting(name: string) {
      return query<HTMLInputElement>(`.export-settings input[name="${name}"]`)
    }

    function toggle(name: string) {
      act(() => {
        setting(name).click()
      })
    }

    function layout() {
      return query<HTMLSelectElement>('.export-settings select[name="jsonLayout"]')
    }

    function chooseLayout(value: string) {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

      act(() => {
        setter?.call(layout(), value)
        layout().dispatchEvent(new Event('change', { bubbles: true }))
      })
    }

    it('stored settings show as tags next to the CSV and JSON items, flattening only on CSV', async () => {
      await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: true, documentPath: true } })
      stubBackground({ license: null })

      await renderApp()

      expect(tagsOf('Export to CSV')).toEqual(['Flatten', 'Path'])
      expect(tagsOf('Export to JSON')).toEqual(['Path'])
    })

    it('with all three on, CSV has flattening and path, JSON has JSONL and path, and a tag that means something for one format is only on that item', async () => {
      await fakeBrowser.storage.local.set({
        exportOptions: { flattenCsv: true, documentPath: true, jsonLayout: 'lines' },
      })
      stubBackground({ license: null })

      await renderApp()

      expect(tagsOf('Export to CSV')).toEqual(['Flatten', 'Path'])
      expect(tagsOf('Export to JSON')).toEqual(['JSONL', 'Path'])
    })

    it('Settings opens the dialog, which starts from the stored values, and with everything off there are no tags', async () => {
      stubBackground({ license: null })

      await renderApp()

      expect(container.querySelector('.tag')).toBeNull()
      expect(query('.export-settings').classList.contains('active')).toBe(false)

      clickButtonWithText('Settings')

      expect(query('.export-settings').classList.contains('active')).toBe(true)
      expect(setting('flattenCsv').checked).toBe(false)
      expect(layout().value).toBe('array')
      expect(setting('documentPath').checked).toBe(false)
      // With nothing changed, Save cannot be pressed.
      expect(query<HTMLButtonElement>('.export-settings button.primary').disabled).toBe(true)
    })

    it('choices are stored only when Save is pressed, and then the dialog closes, the tags appear and no export starts', async () => {
      const trackCalls = stubBackground({ license: null })
      const downloads = captureDownloads()

      await renderApp()

      clickButtonWithText('Settings')
      toggle('documentPath')

      // Choosing alone stores nothing.
      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({})

      await act(async () => {
        query('.export-settings button.primary').click()
      })
      await flushAsync()

      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
        exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: false, documentPath: true, jsonLayout: 'array' },
      })
      expect(query('.export-settings').classList.contains('active')).toBe(false)
      expect(tagsOf('Export to CSV')).toEqual(['Path'])
      expect(tagsOf('Export to JSON')).toEqual(['Path'])
      expect(downloads).toHaveLength(0)
      expect(trackCalls.filter((call) => call.event === 'export')).toHaveLength(0)
    })

    it('JSON format is a dropdown: choosing JSON Lines stores jsonLayout as lines, and the tag is only on Export to JSON (2026-10-08)', async () => {
      stubBackground({ license: null })

      await renderApp()

      // The order of the rows is the order of the menu tags: those that mean something for only one format come first,
      // the path last. Only the middle rows are dropdowns and not checkboxes.
      expect(
        Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.export-settings [name]')).map(
          (control) => `${control.tagName.toLowerCase()}:${control.name}`,
        ),
        // Since 2026-10-10 there are three groups: file (flattening, delimiter, JSON format, and since 2026-10-14 the
        // type-preserving JSON checkbox below it), columns (path, times) and values (two dropdowns). Since 2026-10-14
        // it is one list (before that they were tabs, and the panels of hidden tabs also stayed in the DOM). Since the
        // evening of the same day basic does not have the four that are advanced only, and this is basic (advanced's
        // eight are in 'basic has no advanced settings' below).
      ).toEqual(['input:flattenCsv', 'select:csvDelimiter', 'select:jsonLayout', 'input:documentPath'])
      expect(Array.from(layout().options).map((option) => [option.value, option.textContent])).toEqual([
        ['array', 'JSON array (.json)'],
        ['map', 'JSON map (.json)'],
        ['lines', 'JSON Lines (.jsonl)'],
        ['yaml', 'YAML (.yaml)'],
      ])
      // The name is linked with `<label for>` and the description with aria-describedby, so that the text of the chosen
      // option does not get mixed into the name.
      expect(container.querySelector(`.export-settings label[for="${layout().id}"]`)?.textContent).toBe('JSON format')
      expect(
        container.querySelector(`.export-settings [id="${layout().getAttribute('aria-describedby')}"]`)?.textContent,
      ).toContain('JSON Lines puts one document per line')

      clickButtonWithText('Settings')
      chooseLayout('lines')
      toggle('documentPath')

      await act(async () => {
        query('.export-settings button.primary').click()
      })
      await flushAsync()

      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
        exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: false, documentPath: true, jsonLayout: 'lines' },
      })
      expect(tagsOf('Export to CSV')).toEqual(['Path'])
      expect(tagsOf('Export to JSON')).toEqual(['JSONL', 'Path'])
      expect(container.querySelector('.tag[data-option="jsonLines"]')?.textContent).toBe('JSONL')

      // Opened again, it starts from the stored value, and going back to the array removes the tag.
      clickButtonWithText('Settings')
      expect(layout().value).toBe('lines')
      chooseLayout('array')

      await act(async () => {
        query('.export-settings button.primary').click()
      })
      await flushAsync()

      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
        exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: false, documentPath: true, jsonLayout: 'array' },
      })
      expect(tagsOf('Export to JSON')).toEqual(['Path'])
    })

    it('the map and YAML tags are also only on Export to JSON, each format under its own name', async () => {
      await fakeBrowser.storage.local.set({
        exportOptions: { flattenCsv: false, documentPath: false, jsonLayout: 'map' },
      })
      stubBackground({ license: null })

      await renderApp()

      expect(tagsOf('Export to CSV')).toEqual([])
      expect(tagsOf('Export to JSON')).toEqual(['Map'])
      expect(container.querySelector('.tag')?.getAttribute('data-option')).toBe('jsonMap')

      clickButtonWithText('Settings')
      chooseLayout('yaml')

      await act(async () => {
        query('.export-settings button.primary').click()
      })
      await flushAsync()

      expect(tagsOf('Export to JSON')).toEqual(['YAML'])
      expect(container.querySelector('.tag')?.getAttribute('data-option')).toBe('yaml')
    })

    it('changing the dropdown and changing it back disables Save again, since equal to the stored value means unchanged', async () => {
      stubBackground({ license: null })

      await renderApp()

      clickButtonWithText('Settings')
      chooseLayout('lines')
      expect(query<HTMLButtonElement>('.export-settings button.primary').disabled).toBe(false)

      chooseLayout('array')
      expect(query<HTMLButtonElement>('.export-settings button.primary').disabled).toBe(true)
    })

    describe('Reset to defaults (2026-10-10)', () => {
      const ALL_CHANGED = {
        flattenCsv: true,
        csvDelimiter: 'semicolon',
        documentPath: true,
        documentTimes: true,
        jsonLayout: 'lines',
        timestampFormat: 'spreadsheet',
        referenceFormat: 'path',
        jsonTypes: true,
      }

      function resetButton() {
        return query<HTMLButtonElement>('.export-settings .footer button.reset')
      }

      /** The control values of the three groups, which are one list. */
      function controlValues() {
        return Object.fromEntries(
          Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.export-settings [name]')).map(
            (control) => [control.name, control instanceof HTMLInputElement ? control.checked : control.value],
          ),
        )
      }

      it('is at the left end of the footer (the same look as Cancel) and disabled when every stored value is the default', async () => {
        stubBackground({ license: null })

        await renderApp()
        clickButtonWithText('Settings')

        const footer = Array.from(query('.export-settings .footer').children)

        expect(footer[0]).toBe(resetButton())
        expect(resetButton().classList.contains('secondary')).toBe(true)
        expect(resetButton().textContent).toBe('Reset to defaults')
        expect(resetButton().disabled).toBe(true)
      })

      it('returns all eight of the three groups to the default at once, in the draft only, and pressing Save stores it and the tags go away', async () => {
        await fakeBrowser.storage.local.set({ exportOptions: ALL_CHANGED })
        stubBackground({ license: LICENSE })

        await renderApp()

        expect(tagsOf('Export to CSV')).toEqual(['Flatten', ';', 'Formats', 'Path', 'Times'])

        clickButtonWithText('Settings')
        act(() => {
          resetButton().click()
        })

        expect(controlValues()).toEqual({
          flattenCsv: false,
          csvDelimiter: 'comma',
          jsonLayout: 'array',
          documentPath: false,
          documentTimes: false,
          timestampFormat: 'iso',
          referenceFormat: 'name',
          jsonTypes: false,
        })
        expect(resetButton().disabled).toBe(true)
        // Not saved yet, so the tags are unchanged too.
        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({ exportOptions: ALL_CHANGED })
        expect(tagsOf('Export to CSV')).toEqual(['Flatten', ';', 'Formats', 'Path', 'Times'])

        await act(async () => {
          query('.export-settings button.primary').click()
        })
        await flushAsync()

        expect(query('.export-settings').classList.contains('active')).toBe(false)
        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
          exportOptions: DEFAULT_EXPORT_OPTIONS,
        })
        expect(container.querySelector('.tag')).toBeNull()
      })

      it('Cancel after a reset changes nothing, and opening again starts from the stored values', async () => {
        await fakeBrowser.storage.local.set({ exportOptions: ALL_CHANGED })
        stubBackground({ license: null })

        await renderApp()
        clickButtonWithText('Settings')
        act(() => {
          resetButton().click()
        })
        clickButtonWithText('Cancel')

        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({ exportOptions: ALL_CHANGED })

        clickButtonWithText('Settings')

        expect(setting('flattenCsv').checked).toBe(true)
        expect(resetButton().disabled).toBe(false)
      })
    })

    it('Cancel discards the choices, and opening again starts from the stored values', async () => {
      stubBackground({ license: null })

      await renderApp()

      clickButtonWithText('Settings')
      toggle('flattenCsv')
      clickButtonWithText('Cancel')

      expect(query('.export-settings').classList.contains('active')).toBe(false)
      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({})

      clickButtonWithText('Settings')

      expect(setting('flattenCsv').checked).toBe(false)
    })

    it('when saving fails the dialog does not close and says so', async () => {
      stubBackground({ license: null })
      vi.spyOn(console, 'log').mockImplementation(() => {})

      await renderApp()

      clickButtonWithText('Settings')
      toggle('flattenCsv')
      vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

      await act(async () => {
        query('.export-settings button.primary').click()
      })
      await flushAsync()

      expect(query('.export-settings').classList.contains('active')).toBe(true)
      expect(query('.export-settings [role="alert"]').textContent).toContain('Couldn’t save')
      expect(container.querySelector('.tag')).toBeNull()
    })

    it('when the toolbar popup saves, the tags of an open tab change without a reload', async () => {
      stubBackground({ license: LICENSE })

      await renderApp()

      await act(async () => {
        await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: true, documentPath: false } })
      })
      await flushAsync()

      expect(tagsOf('Export to CSV')).toEqual(['Flatten'])
      expect(tagsOf('Export to JSON')).toEqual([])
    })

    describe('value format group (2026-10-10)', () => {
      function section(name: 'file' | 'columns' | 'values') {
        return query<HTMLElement>(`.export-settings .settings-section[data-section="${name}"]`)
      }

      function choose(name: string, value: string) {
        const select = query<HTMLSelectElement>(`.export-settings select[name="${name}"]`)
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

        act(() => {
          setter?.call(select, value)
          select.dispatchEvent(new Event('change', { bubbles: true }))
        })
      }

      it('three groups in one list: every group has a title and none is hidden, the shortcuts in the header row are not tabs, and the value group is a description and two dropdowns (2026-10-14)', async () => {
        // The value group appears only on advanced (since the evening of the same day).
        stubBackground({ license: LICENSE })

        await renderApp()

        clickButtonWithText('Settings')

        // The shortcuts and the titles use the same text in the same order.
        expect(
          Array.from(container.querySelectorAll('.export-settings .settings-jumps button')).map((t) => t.textContent),
        ).toEqual(['File', 'Columns', 'Values'])
        expect(
          Array.from(container.querySelectorAll('.export-settings .settings-section > h3')).map((t) => t.textContent),
        ).toEqual(['File', 'Columns', 'Values'])
        expect(section('values').getAttribute('aria-labelledby')).toBe(section('values').querySelector('h3')?.id)
        // They are not tabs: there is no selected state and no hidden group.
        expect(
          container.querySelectorAll('.export-settings [role="tab"], .export-settings [role="tabpanel"]'),
        ).toHaveLength(0)
        expect(container.querySelectorAll('.export-settings .settings-body [hidden]')).toHaveLength(0)
        // Both apply only on advanced, but the paragraph does not mention the plan, because basic does not have this
        // group (since the evening of 2026-10-14; before that it said 'apply with Advanced').
        expect(section('values').querySelector('.value-formats-description')?.textContent).toContain(
          'How timestamps and references are written',
        )
        expect(section('values').querySelector('.value-formats-description')?.textContent).not.toMatch(
          /Advanced|\bPro\b/,
        )

        const rows = Array.from(section('values').querySelectorAll('.value-format')).map((row) => [
          row.querySelector('label')?.textContent,
          Array.from(row.querySelectorAll('option')).map((option) => [option.value, option.textContent]),
        ])

        expect(rows).toEqual([
          [
            'Timestamps',
            [
              ['iso', 'ISO 8601, UTC'],
              ['spreadsheet', 'Spreadsheet, local time'],
              ['unixMillis', 'Unix milliseconds'],
            ],
          ],
          [
            'References',
            [
              ['name', 'Full name (projects/…)'],
              ['path', 'Document path (users/u1)'],
            ],
          ],
        ])
      })

      it('the groups edit one draft and a single Save stores all of it', async () => {
        stubBackground({ license: LICENSE })

        await renderApp()

        clickButtonWithText('Settings')
        toggle('documentPath')
        choose('timestampFormat', 'spreadsheet')
        choose('referenceFormat', 'path')

        await act(async () => {
          query('.export-settings button.primary').click()
        })
        await flushAsync()

        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
          exportOptions: {
            ...DEFAULT_EXPORT_OPTIONS,
            documentPath: true,
            timestampFormat: 'spreadsheet',
            referenceFormat: 'path',
          },
        })
        expect(tagsOf('Export to CSV')).toEqual(['Formats', 'Path'])
        expect(tagsOf('Export to JSON')).toEqual(['Formats', 'Path'])
        expect(
          container.querySelector('.dropdown button.secondary .tag[data-option="valueFormats"]')?.textContent,
        ).toBe('Formats')
      })

      it('basic has no Formats tag, since its file is the same even with formats chosen', async () => {
        await fakeBrowser.storage.local.set({
          exportOptions: { timestampFormat: 'unixMillis', referenceFormat: 'path' },
        })
        stubBackground({ license: null })

        await renderApp()

        expect(tagsOf('Export to CSV')).toEqual([])
        expect(tagsOf('Export to JSON')).toEqual([])
      })
    })

    it('the dialog has a fixed height and only the list scrolls: a shortcut scrolls the title of its group to the top edge of the box, and opening again goes back to the top (2026-10-14)', async () => {
      // Advanced, where all three groups appear (basic has no value group, since the evening of the same day).
      stubBackground({ license: LICENSE })

      await renderApp()

      clickButtonWithText('Settings')

      // The height (600px) and the scrolling are `.export-settings .modal` and `.settings-body` in style.scss.
      // happy-dom does no layout, so only the structure is checked.
      const body = query('.export-settings .body > .settings-body')

      // The three groups are inside one scroll box, and the header (shortcuts), the description and the footer (Save)
      // are outside it (always visible).
      expect(
        Array.from(body.querySelectorAll(':scope > .settings-section')).map((section) =>
          section.getAttribute('data-section'),
        ),
      ).toEqual(['file', 'columns', 'values'])
      expect(body.contains(query('.export-settings .settings-jumps'))).toBe(false)
      // INFO: 2026-11-06: the line that said where the settings are stored (`.note`) was removed.
      expect(container.querySelector('.export-settings .body > .note')).toBeNull()
      expect(container.querySelector('.export-settings .body')).not.toBeNull()
      expect(body.contains(query('.export-settings .footer'))).toBe(false)

      // A shortcut scrolls so that the title of its group comes to the top edge of the box. There is no layout, so
      // positions are planted (box 400px, content 1000px, so it scrolls up to 600). Even with the box already scrolled
      // by 30px, going to the column group (460px into the content) gives 460. The value group (720px) goes only to the
      // end of the scroll range (600).
      fakeSettingsLayout(body, { file: 0, columns: 460, values: 720 })

      const scrollTo = vi.spyOn(body, 'scrollTo').mockImplementation(() => {})

      body.scrollTop = 30
      clickButtonWithText('Columns')

      expect(scrollTo).toHaveBeenLastCalledWith({ top: 460, behavior: 'smooth' })

      clickButtonWithText('Values')

      expect(scrollTo).toHaveBeenLastCalledWith({ top: 600, behavior: 'smooth' })
      // Nothing is hidden.
      expect(query('.export-settings .settings-section[data-section="file"]').hidden).toBe(false)

      // With the setting to reduce motion, it does not scroll smoothly.
      vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
      clickButtonWithText('Columns')

      expect(scrollTo).toHaveBeenLastCalledWith({ top: 460, behavior: 'auto' })

      body.scrollTop = 80
      clickButtonWithText('Cancel')
      clickButtonWithText('Settings')

      expect(body.scrollTop).toBe(0)
    })

    describe('keeping the shortcuts in sync with the scroll (2026-10-14)', () => {
      // The shortcut of the group being viewed is active, and it follows the scrolling. Positions are planted by
      // fakeSettingsLayout: the box is 400px high starting 100px from the top of the screen, the content is 1000px
      // (scrolls up to 600), and the groups are at 0, 460 and 720px in the content. A group becomes active when its top
      // edge is within the top edge of the box + 24px.
      function activeJumps() {
        return Array.from(container.querySelectorAll('.export-settings .settings-jump.active')).map((jump) =>
          jump.getAttribute('data-section'),
        )
      }

      async function openWithLayout() {
        // Advanced, where all three groups appear. The end on basic (two groups) is in 'basic has no advanced settings'
        // below.
        stubBackground({ license: LICENSE })

        await renderApp()

        clickButtonWithText('Settings')

        const body = query('.export-settings .settings-body')

        fakeSettingsLayout(body, { file: 0, columns: 460, values: 720 })
        vi.spyOn(body, 'scrollTo').mockImplementation(() => {})

        return body
      }

      it('File is active at first, with the same `active` as the earlier tabs, and says so with aria-current', async () => {
        await openWithLayout()

        expect(activeJumps()).toEqual(['file'])
        expect(query('.export-settings .settings-jump[data-section="file"]').getAttribute('aria-current')).toBe('true')
        expect(query('.export-settings .settings-jump[data-section="columns"]').hasAttribute('aria-current')).toBe(
          false,
        )
      })

      it('scrolling activates the group at the top edge, and scrolling to the end of the box activates Values (too short to reach the top edge)', async () => {
        const body = await openWithLayout()

        // The top edge of Columns is at the top edge of the box + 50px, so it is still File.
        scrollSettingsBody(body, 410)
        expect(activeJumps()).toEqual(['file'])

        // + 10px, so it is Columns. The top edge of Values is still 270px below.
        scrollSettingsBody(body, 450)
        expect(activeJumps()).toEqual(['columns'])

        scrollSettingsBody(body, 600)
        expect(activeJumps()).toEqual(['values'])

        scrollSettingsBody(body, 0)
        expect(activeJumps()).toEqual(['file'])
      })

      it('pressing one activates it at once, the groups passed while scrolling do not become active, and after arrival it follows the scroll again', async () => {
        const body = await openWithLayout()

        clickButtonWithText('Values')
        expect(activeJumps()).toEqual(['values'])

        // Scrolls smoothly past Columns.
        scrollSettingsBody(body, 300)
        scrollSettingsBody(body, 470)
        expect(activeJumps()).toEqual(['values'])

        // Reached the target (the end of the scroll range, 600).
        scrollSettingsBody(body, 600)
        endSettingsScroll(body)
        expect(activeJumps()).toEqual(['values'])

        // Scrolling after that is followed again.
        scrollSettingsBody(body, 470)
        expect(activeJumps()).toEqual(['columns'])
      })

      it('when the user interrupts the scrolling, the group at the place where it stopped becomes active', async () => {
        const body = await openWithLayout()

        clickButtonWithText('Columns')
        scrollSettingsBody(body, 200)
        expect(activeJumps()).toEqual(['columns'])

        // It stopped without reaching the target (460), and that place is File.
        endSettingsScroll(body)
        expect(activeJumps()).toEqual(['file'])
      })

      it('when already in place it does not wait for scrolling and follows the next scroll right away', async () => {
        const body = await openWithLayout()

        scrollSettingsBody(body, 460)
        clickButtonWithText('Columns')
        expect(activeJumps()).toEqual(['columns'])

        scrollSettingsBody(body, 0)
        expect(activeJumps()).toEqual(['file'])
      })

      it('opening again activates File at the top, even when it was closed in the middle of scrolling', async () => {
        const body = await openWithLayout()

        clickButtonWithText('Values')
        scrollSettingsBody(body, 300)
        clickButtonWithText('Cancel')
        clickButtonWithText('Settings')

        expect(body.scrollTop).toBe(0)
        expect(activeJumps()).toEqual(['file'])

        // The wait for scrolling was dropped too, so the next scroll is followed.
        scrollSettingsBody(body, 470)
        expect(activeJumps()).toEqual(['columns'])
      })
    })

    describe('type-preserving JSON (2026-10-14)', () => {
      function panel(name: 'file' | 'values') {
        return query<HTMLElement>(`.export-settings .settings-section[data-section="${name}"]`)
      }

      it('is one checkbox below JSON format in the file group: only advanced has it, so the description does not mention the plan, and it is stored only when Save is pressed', async () => {
        stubBackground({ license: LICENSE })

        await renderApp()

        clickButtonWithText('Settings')

        const names = (element: HTMLElement) =>
          Array.from(element.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')).map(
            (control) => control.name,
          )

        // Moved here from the value group the same day (by design). Only the two dropdowns remain in the value group.
        expect(names(panel('file'))).toEqual(['flattenCsv', 'csvDelimiter', 'jsonLayout', 'jsonTypes'])
        expect(names(panel('values'))).toEqual(['timestampFormat', 'referenceFormat'])
        expect(panel('values').querySelector('.value-formats-description')?.textContent).toContain(
          'JSON that keeps Firestore types (under File) doesn’t use them.',
        )

        const row = setting('jsonTypes').closest('label')

        expect(row?.querySelector('.label')?.textContent).toBe('Keep Firestore types in JSON')
        expect(row?.querySelector('.description')?.textContent).not.toMatch(/Advanced|\bPro\b/)
        expect(row?.querySelector('.description')?.textContent).toContain('formats under Values then apply to CSV only')
        expect(setting('jsonTypes').checked).toBe(false)

        toggle('jsonTypes')
        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({})

        await act(async () => {
          query('.export-settings button.primary').click()
        })
        await flushAsync()

        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
          exportOptions: { ...DEFAULT_EXPORT_OPTIONS, jsonTypes: true },
        })
        // Appears only on Export to JSON.
        expect(tagsOf('Export to JSON')).toEqual(['Types'])
        expect(tagsOf('Export to CSV')).toEqual([])
        expect(container.querySelector('.dropdown button.secondary .tag[data-option="jsonTypes"]')?.textContent).toBe(
          'Types',
        )
      })

      it('when it is on, Export to JSON has no format, path or time tags because they do not apply to that file, and CSV is unchanged', async () => {
        await fakeBrowser.storage.local.set({
          exportOptions: {
            jsonTypes: true,
            jsonLayout: 'lines',
            documentPath: true,
            documentTimes: true,
            timestampFormat: 'unixMillis',
          },
        })
        stubBackground({ license: LICENSE })

        await renderApp()

        expect(tagsOf('Export to JSON')).toEqual(['JSONL', 'Types'])
        expect(tagsOf('Export to CSV')).toEqual(['Formats', 'Path', 'Times'])
      })

      it('basic has no Types tag, since its file is the earlier JSON even with it chosen, and the path tag stays (every plan)', async () => {
        await fakeBrowser.storage.local.set({ exportOptions: { jsonTypes: true, documentPath: true } })
        stubBackground({ license: null })

        await renderApp()

        expect(tagsOf('Export to JSON')).toEqual(['Path'])
        expect(tagsOf('Export to CSV')).toEqual(['Path'])
      })
    })

    describe('the column group and the CSV delimiter (2026-10-10)', () => {
      function panelOf(name: 'file' | 'columns') {
        return query<HTMLElement>(`.export-settings .settings-section[data-section="${name}"]`)
      }

      function chooseDelimiter(value: string) {
        const select = query<HTMLSelectElement>('.export-settings select[name="csvDelimiter"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

        act(() => {
          setter?.call(select, value)
          select.dispatchEvent(new Event('change', { bubbles: true }))
        })
      }

      it('the file group is flattening, delimiter, JSON format and type-preserving JSON, the column group is path and times, and the delimiter has its name in <label for> and its description in aria-describedby', async () => {
        // Advanced, because basic does not have the type-preserving JSON and time rows (since the evening of the same
        // day).
        stubBackground({ license: LICENSE })

        await renderApp()

        clickButtonWithText('Settings')

        const names = (panel: HTMLElement) =>
          Array.from(panel.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')).map(
            (control) => control.name,
          )

        expect(names(panelOf('file'))).toEqual(['flattenCsv', 'csvDelimiter', 'jsonLayout', 'jsonTypes'])
        expect(names(panelOf('columns'))).toEqual(['documentPath', 'documentTimes'])

        const select = query<HTMLSelectElement>('.export-settings select[name="csvDelimiter"]')

        expect(select.value).toBe('comma')
        expect(Array.from(select.options).map((option) => [option.value, option.textContent])).toEqual([
          ['comma', 'Comma (,)'],
          ['semicolon', 'Semicolon (;)'],
        ])
        expect(container.querySelector(`.export-settings label[for="${select.id}"]`)?.textContent).toBe('CSV delimiter')
        expect(container.querySelector(`[id="${select.getAttribute('aria-describedby')}"]`)?.textContent).toContain(
          'Excel',
        )
        // The times row appears only for advanced, so it does not mention the plan (since the evening of 2026-10-14;
        // before that it said 'With Advanced only'). The format follows the value group.
        expect(setting('documentTimes').closest('.setting')?.textContent).not.toMatch(/Advanced|\bPro\b/)
        expect(setting('documentTimes').closest('.setting')?.textContent).toContain('timestamp format under Values')
      })

      it('basic chooses a delimiter and presses Save: it is stored and only the `;` tag appears, and times turned on earlier stay as they are without a row (they do not apply to basic files)', async () => {
        // Before the evening of 2026-10-14 basic could turn on the times row too. This is a value turned on then.
        await fakeBrowser.storage.local.set({ exportOptions: { documentTimes: true } })
        stubBackground({ license: null })

        await renderApp()

        clickButtonWithText('Settings')
        expect(container.querySelector('.export-settings input[name="documentTimes"]')).toBeNull()
        chooseDelimiter('semicolon')

        await act(async () => {
          query('.export-settings button.primary').click()
        })
        await flushAsync()

        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
          exportOptions: { ...DEFAULT_EXPORT_OPTIONS, csvDelimiter: 'semicolon', documentTimes: true },
        })
        expect(tagsOf('Export to CSV')).toEqual([';'])
        expect(tagsOf('Export to JSON')).toEqual([])
        expect(container.querySelector('.tag[data-option="csvDelimiter"]')?.textContent).toBe(';')
      })

      it('advanced has the Times tag on both items, after the path', async () => {
        await fakeBrowser.storage.local.set({
          exportOptions: { csvDelimiter: 'semicolon', documentPath: true, documentTimes: true },
        })
        stubBackground({ license: LICENSE })

        await renderApp()

        expect(tagsOf('Export to CSV')).toEqual([';', 'Path', 'Times'])
        expect(tagsOf('Export to JSON')).toEqual(['Path', 'Times'])
        expect(container.querySelectorAll('.tag[data-option="documentTimes"]')).toHaveLength(2)
      })
    })

    describe('basic has no advanced settings (evening of 2026-10-14)', () => {
      // The four that apply only on advanced (`ADVANCED_SETTING_NAMES` in utils/exportOptions.ts: type-preserving JSON,
      // document times and the two value formats) do not appear in basic's dialog. The value group has no rows left, so
      // the whole group is absent. Stored values are left as they are.
      const ADVANCED_CHANGED = {
        jsonTypes: true,
        documentTimes: true,
        timestampFormat: 'unixMillis',
        referenceFormat: 'path',
      }

      function controlNames() {
        return Array.from(
          container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.export-settings [name]'),
        ).map((control) => control.name)
      }

      function sectionsShown() {
        return Array.from(container.querySelectorAll('.export-settings .settings-section')).map((section) =>
          section.getAttribute('data-section'),
        )
      }

      function jumpsShown() {
        return Array.from(container.querySelectorAll('.export-settings .settings-jump')).map((jump) =>
          jump.getAttribute('data-section'),
        )
      }

      function resetButton() {
        return query<HTMLButtonElement>('.export-settings .footer button.reset')
      }

      it('basic has three file rows and one column row, the shortcuts and the groups are both `File | Columns`, and the paragraph of the value group is absent too', async () => {
        stubBackground({ license: null })

        await renderApp()
        clickButtonWithText('Settings')

        expect(controlNames()).toEqual(['flattenCsv', 'csvDelimiter', 'jsonLayout', 'documentPath'])
        expect(sectionsShown()).toEqual(['file', 'columns'])
        expect(jumpsShown()).toEqual(['file', 'columns'])
        expect(container.querySelector('.export-settings .value-formats-description')).toBeNull()
        // They are not shown locked either: there are no disabled rows.
        expect(container.querySelectorAll('.export-settings .settings-body [disabled]')).toHaveLength(0)
      })

      it('advanced has all eight in three groups', async () => {
        stubBackground({ license: LICENSE })

        await renderApp()
        clickButtonWithText('Settings')

        expect(controlNames()).toEqual([
          'flattenCsv',
          'csvDelimiter',
          'jsonLayout',
          'jsonTypes',
          'documentPath',
          'documentTimes',
          'timestampFormat',
          'referenceFormat',
        ])
        expect(sectionsShown()).toEqual(['file', 'columns', 'values'])
        expect(jumpsShown()).toEqual(['file', 'columns', 'values'])
      })

      it('Save on basic leaves the stored values of the four hidden ones as they are, and on becoming Advanced they come back exactly as chosen', async () => {
        await fakeBrowser.storage.local.set({ exportOptions: ADVANCED_CHANGED })
        stubBackground({ license: null })

        await renderApp()
        // They do not apply to basic's files, and there are no tags either.
        expect(container.querySelector('.tag')).toBeNull()

        clickButtonWithText('Settings')
        toggle('flattenCsv')

        await act(async () => {
          query('.export-settings button.primary').click()
        })
        await flushAsync()

        await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
          exportOptions: { ...DEFAULT_EXPORT_OPTIONS, ...ADVANCED_CHANGED, flattenCsv: true },
        })
      })

      it("'Reset to defaults' on basic resets only the visible rows, and is disabled when only the four hidden ones have non-default values", async () => {
        await fakeBrowser.storage.local.set({ exportOptions: ADVANCED_CHANGED })
        stubBackground({ license: null })

        await renderApp()
        clickButtonWithText('Settings')

        // The visible rows are all at the default, so pressing it would change nothing.
        expect(resetButton().disabled).toBe(true)

        toggle('flattenCsv')
        toggle('documentPath')
        expect(resetButton().disabled).toBe(false)

        act(() => {
          resetButton().click()
        })

        expect(setting('flattenCsv').checked).toBe(false)
        expect(setting('documentPath').checked).toBe(false)
        expect(resetButton().disabled).toBe(true)
        // The draft became equal to the stored values, because the four hidden ones were not touched.
        expect(query<HTMLButtonElement>('.export-settings button.primary').disabled).toBe(true)
      })

      it('becoming basic while open (the pass ended) removes the value group, and if Values was active the last group (Columns) becomes active', async () => {
        const renderDialog = async (plan: 'basic' | 'advanced') => {
          await act(async () => {
            root.render(
              <ExportSettingsDialog
                isOpen
                plan={plan}
                options={DEFAULT_EXPORT_OPTIONS}
                onSave={async () => {}}
                onClose={() => {}}
              />,
            )
          })
        }
        const activeJumps = () =>
          Array.from(container.querySelectorAll('.export-settings .settings-jump.active')).map((jump) =>
            jump.getAttribute('data-section'),
          )

        await renderDialog('advanced')
        vi.spyOn(query('.export-settings .settings-body'), 'scrollTo').mockImplementation(() => {})
        clickButtonWithText('Values')
        expect(activeJumps()).toEqual(['values'])

        await renderDialog('basic')

        expect(jumpsShown()).toEqual(['file', 'columns'])
        expect(activeJumps()).toEqual(['columns'])
        expect(controlNames()).not.toContain('timestampFormat')
      })

      it('the last group on basic is Columns, and scrolling to the end of the box activates it', async () => {
        stubBackground({ license: null })

        await renderApp()
        clickButtonWithText('Settings')

        const body = query('.export-settings .settings-body')
        const activeJumps = () =>
          Array.from(container.querySelectorAll('.export-settings .settings-jump.active')).map((jump) =>
            jump.getAttribute('data-section'),
          )

        // The column group is too short to reach the top edge (box 400px, content 600px, Columns 380px into the
        // content).
        fakeSettingsLayout(body, { file: 0, columns: 380 }, { scrollHeight: 600 })

        scrollSettingsBody(body, 100)
        expect(activeJumps()).toEqual(['file'])

        scrollSettingsBody(body, 200)
        expect(activeJumps()).toEqual(['columns'])
      })
    })
  })

  it('while the license is still unknown there is no button, and the export overlay and the two dialogs stay closed', async () => {
    stubBackground({ neverResolveLicense: true })

    await renderApp()

    expect(container.querySelector('.wrapper')).toBeNull()
    expect(query('.background').classList.contains('active')).toBe(false)
    expect(query('.overlay').classList.contains('active')).toBe(false)
    expect(query('.dimmed').classList.contains('active')).toBe(false)
  })

  it('the four overlays (.background / .overlay / .dimmed / .export-settings) have popover="manual", so they go to the top layer when opened', async () => {
    // Whether it really goes up can be seen only in a browser, as the comment in ui/useTopLayer.ts says. This only pins
    // the wiring: App put that hook on the export overlay too. The hook itself is covered by test/ui.topLayer.test.tsx.
    stubBackground({ license: null })

    await renderApp()

    for (const selector of ['.background', '.overlay', '.dimmed', '.export-settings']) {
      expect(query(selector).getAttribute('popover')).toBe('manual')
    }
  })

  it("'🚀 Upgrade' opens the pricing dialog with export_menu as from", async () => {
    const tracks = stubBackground({ license: null })

    await renderApp()

    expect(query('.overlay').classList.contains('active')).toBe(false)

    clickButtonWithText('🚀 Upgrade')
    await flushAsync()

    expect(query('.overlay').classList.contains('active')).toBe(true)
    expect(tracks.filter((track) => track.props.ui === 'pricing_modal').map((track) => track.props.from)).toEqual([
      'export_menu',
    ])
  })

  it('when a basic export leaves cells that differ from the original, a badge appears next to Export, and the button in the card opened by hover opens the pricing dialog as export_notice', async () => {
    resetDocumentById()
    const tracks = stubBackground({ license: null })
    captureDownloads()
    setConsoleUrl({ scopeType: 'collection', scopeName: 'orders' })
    renderConsolePage({
      headers: ['Document ID', 'createdAt'],
      rows: [['o1', '2026년 8월 24일 오후 1시 16분 9초 UTC+9']],
      totalLabel: '1 - 1 / 1',
    })
    // renderConsolePage replaced the body, so the container was detached. Attach it again.
    document.body.append(container)
    extendDocumentById(
      cachedDocuments({
        'projects/demo/databases/(default)/documents/orders/o1': { createdAt: '2026-08-24T04:16:09Z' },
      }),
    )

    await renderApp()

    expect(container.querySelector('.notice-badge')).toBeNull()

    await act(async () => {
      query('button.primary.export').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushAsync()

    expect(query('.notice-badge').textContent).toBe('1 cell differs')
    // It does not open by itself. It opens only on hover.
    expect(query('.export-notice').classList.contains('open')).toBe(false)

    await act(async () => {
      query('.diff-notice').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(query('.export-notice').classList.contains('open')).toBe(true)

    clickButtonWithText('Get original values')
    await flushAsync()

    expect(query('.export-notice').classList.contains('open')).toBe(false)
    expect(query('.overlay').classList.contains('active')).toBe(true)
    expect(tracks.filter((track) => track.event === 'ui_view').map((track) => track.props)).toEqual([
      { ui: 'export_button', ...LANG },
      { ui: 'export_notice', ...LANG },
      { ui: 'pricing_modal', from: 'export_notice', ...LANG },
    ])
  })

  it('a successful activation changes the license of this surface and the button takes the advanced form', async () => {
    // stubBackground knows only the two license messages and answers the rest with { data: null }. validate and
    // activate would die on that, so the listener is set up directly here.
    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      const type = message?.type

      if (type === 'getLicense' || type === 'getValidatedLicense') {
        sendResponse({ data: null })
      } else if (type === 'validateLicenseKey') {
        sendResponse({ data: { error: null, valid: true } })
      } else if (type === 'activateLicenseKey') {
        sendResponse({ data: LICENSE })
      } else {
        sendResponse({ data: null })
      }

      return true
    })

    await renderApp()

    expect(query('button.primary.export .text').textContent).toBe('Export')

    clickButtonWithText('🚀 Upgrade')
    clickButtonWithText('Upgrade via license')
    typeInto('#licenseKey', LICENSE.licenseKey)
    clickButtonWithText('Activate')
    await flushAsync()

    expect(query('button.primary.export .text').textContent).toBe('Export')
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport Pro')
    expect(menuLabels()).toEqual(['Export to CSV', 'Export to JSON', 'Settings'])
    expect(query('[data-item="plan"]').textContent).toBe('Firexport Pro')
    expect(query('.dimmed').classList.contains('active')).toBe(false)
    expect(query('.overlay').classList.contains('active')).toBe(false)
    expect(alert).toHaveBeenCalledTimes(1)
  })
})

// Export is turned off when the result is empty (since 2026-09-25). The check itself (readResultPresence in util.ts) is
// covered by test/util.resultPresence.test.ts. This pins the wiring from that check to the button and the menu, and
// that they follow when the console redraws the table (every 500ms).
describe('FirestoreApp: Export is off when the result is empty (2026-09-25)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function menuItem(label: string) {
    const found = Array.from(container.querySelectorAll<HTMLButtonElement>('.dropdown button.secondary')).find(
      (button) => button.firstChild?.textContent === label,
    )

    if (!found) {
      throw new Error(`no menu item ${label}`)
    }

    return found
  }

  /**
   * Attaches the container again if the body was replaced after rendering (renderConsolePage replaces the whole body).
   */
  function reattach() {
    document.body.append(container)
  }

  async function waitForPoll() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
    })
  }

  function expectDisabled(isDisabled: boolean) {
    const button = query<HTMLButtonElement>('button.primary.export')

    expect(button.disabled).toBe(isDisabled)
    expect(button.getAttribute('title')).toBe(isDisabled ? NO_RESULTS_REASON : null)
    expect(menuItem('Export to CSV').disabled).toBe(isDisabled)
    expect(menuItem('Export to JSON').disabled).toBe(isDisabled)
  }

  it('an empty query builder result disables the left half, CSV and JSON, and leaves Settings, 🚀 Upgrade and the wrapper tooltip as they are', async () => {
    stubBackground({ license: null })
    renderConsolePage({ headers: ['Document ID'], rows: [], totalLabel: '0~0/0' })
    reattach()

    await renderApp()

    expectDisabled(true)
    expect(menuItem('Settings').disabled).toBe(false)
    expect(menuItem('🚀 Upgrade').disabled).toBe(false)
    expect(query('.wrapper').getAttribute('title')).toBe('Powered by Firexport')
  })

  it('is enabled when there are results', async () => {
    stubBackground({ license: LICENSE })
    renderConsolePage({ headers: ['Document ID'], rows: [['a']], totalLabel: '1 - 1 of 1' })
    reattach()

    await renderApp()

    expectDisabled(false)
  })

  it('stays enabled when the table is not found (unknown), since failing to read it is no reason to block', async () => {
    stubBackground({ license: null })

    await renderApp()

    expectDisabled(false)
  })

  it('follows when the console redraws the table: empty result → results → empty result', async () => {
    stubBackground({ license: null })
    renderConsolePage({ headers: ['Document ID'], rows: [], totalLabel: '0~0/0' })
    reattach()

    await renderApp()
    expectDisabled(true)

    renderConsolePage({ headers: ['Document ID'], rows: [['a'], ['b']], totalLabel: '1 - 2 of 2' })
    reattach()
    await waitForPoll()
    expectDisabled(false)

    renderConsolePage({ headers: ['Document ID'], rows: [], totalLabel: ' 0 - 0 of 0 ' })
    reattach()
    await waitForPoll()
    expectDisabled(true)
  })

  it('the Enterprise query editor looks at the editor table: disabled before a run and on an empty result, enabled when results arrive', async () => {
    stubBackground({ license: LICENSE })
    renderEditorPage({ fields: [], rows: [], totalLabel: '0~0/0' })
    reattach()

    await renderApp('pipeline')
    expectDisabled(true)

    renderEditorPage({ fields: ['n'], rows: [['"/fx/a"', '1']], totalLabel: '1~1/1' })
    reattach()
    await waitForPoll()
    expectDisabled(false)
  })
})

// This is a regression test (2026-10-10, G7, firestore/columnSelection.ts). When fields are turned off with the
// console's column picker, an `n hidden` tag appears next to the CSV and JSON items. It is the sign that the export
// leaves those fields out of the whole file (by design: it follows the console by default and tells so with a tag).
// This is not a setting but the state of the console's screen, so it changes when the table does.
describe('tag for fields turned off with the console column picker', () => {
  const ORDER = 'projects/demo/databases/(default)/documents/orders/o1'

  function reattach() {
    document.body.append(container)
  }

  async function waitForPoll() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
    })
  }

  function hiddenTags() {
    return Array.from(container.querySelectorAll('.dropdown button.secondary .tag[data-option="hiddenColumns"]')).map(
      (tag) => tag.textContent,
    )
  }

  it('is on both items when fields are turned off, and goes away when all are drawn again', async () => {
    resetDocumentById()
    stubBackground({ license: null })
    setConsoleUrl({ scopeType: 'collection', scopeName: 'orders' })
    extendDocumentById(cachedDocuments({ [ORDER]: { age: 30, name: 'kim', total: 3 } }))
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['o1', '"kim"']], totalLabel: '1 - 1 / 1' })
    reattach()

    await renderApp()

    expect(hiddenTags()).toEqual(['2 hidden', '2 hidden'])

    renderConsolePage({
      headers: ['Document ID', 'age', 'name', 'total'],
      rows: [['o1', '30', '"kim"', '3']],
      totalLabel: '1 - 1 / 1',
    })
    reattach()
    await waitForPoll()

    expect(hiddenTags()).toEqual([])
  })

  it('is absent without a cache, because then it is unknown', async () => {
    resetDocumentById()
    stubBackground({ license: null })
    setConsoleUrl({ scopeType: 'collection', scopeName: 'orders' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['o1', '"kim"']], totalLabel: '1 - 1 / 1' })
    reattach()

    await renderApp()

    expect(hiddenTags()).toEqual([])
  })

  it('is absent in the Enterprise editor, since only the query builder follows the column picker', async () => {
    resetDocumentById()
    stubBackground({ license: null })
    setConsoleUrl({ scopeType: 'collection', scopeName: 'orders' })
    extendDocumentById(cachedDocuments({ [ORDER]: { age: 30, name: 'kim' } }))
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['o1', '"kim"']], totalLabel: '1 - 1 / 1' })
    reattach()

    await renderApp('pipeline')

    expect(hiddenTags()).toEqual([])
  })
})
