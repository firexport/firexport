/** @vitest-environment happy-dom */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { App } from '../entrypoints/meter/App'
import { READ_METER_TRIMMED_KEY, readMeterKey } from '../utils/readMeter'
import type { ReadMeterSession } from '../utils/readMeter'
import { flushAsync } from './helpers/firestoreApp'

// This is a regression test (2026-09-26, the read meter, the spec of a new behavior; rebuilt 2026-12-11 as "Console
// usage"). What the extension page (`meter.html`) draws.
//
// **Free for everyone since 2026-09-28.** For the two days before that, the license was the gate: Free users saw a
// locked screen (a description, a blurred fake preview and an upgrade card), and this file pinned that not one of their
// numbers was visible. Now the point is the opposite: (1) **the numbers are visible without a license, and the page
// does not ask for one** (`getLicense` and `getValidatedLicense` do not go to the background, so nothing goes out to
// LemonSqueezy). There is no pricing or activation card and no plan label. (2) `ui_view` (`read_meter`) is sent
// **once** by main.tsx when the page opens and does not include `plan`; App sends nothing.
//
// Since 2026-12-11 the period can be picked and the explanations say only the essentials: picking a period makes the
// numbers, bars, causes and collections all of that period, and the explanations remain as one short line each.
//
// What cannot be seen here: the look (happy-dom does not compute styles; dark mode and narrow widths show only in a
// browser).

type Sent = { type: string; data?: any }

const DB = 'projects/demo/databases/(default)'
const SESSION_ID = 'tab-1'

/**
 * Conspicuous numbers, so that they are easy to find on the screen. This tab has 99,065 reads (listen + document_list),
 * 3 writes and 1 delete.
 */
function realSession(listen = 98765): ReadMeterSession {
  const now = Date.now()

  return {
    v: 1,
    id: SESSION_ID,
    startedAt: now - 60_000,
    updatedAt: now,
    closedAt: null,
    lastDatabase: DB,
    counts: { [DB]: { secret_collection: { listen, document_list: 300, write: 3, delete: 1, write_check: 0 } } },
    liveUpdates: { [DB]: 4321 },
    watching: { [DB]: 2 },
    timeline: { [DB]: [[Math.floor(now / 60_000) * 60_000, listen + 300, 0, 3, 1]] },
  }
}

/** Another tab used today: it counts in today, 7 days and 30 days, and not in this tab. */
function otherTab(): ReadMeterSession {
  const now = Date.now()

  return {
    ...realSession(),
    id: 'other-tab',
    counts: { [DB]: { logs: { listen: 777 }, audit: { firexport_write: 5 } } },
    liveUpdates: {},
    watching: {},
    timeline: { [DB]: [[Math.floor(now / 60_000) * 60_000, 777, 0, 5, 0]] },
  }
}

/** Answers in place of the background. A type that is not in `answers` gets `{ data: null }`. */
function stubBackground(answers: Record<string, (data: any) => any> = {}): Sent[] {
  const sent: Sent[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    sent.push({ type: message?.type, data: message?.data })

    const answer = answers[message?.type]

    try {
      const result = answer ? answer(message?.data) : { data: null }

      if (result instanceof Promise) {
        result.then(sendResponse)
      } else {
        sendResponse(result)
      }
    } catch (e) {
      sendResponse({ error: { name: 'Error', message: String(e) } })
    }

    return true
  })

  return sent
}

function tracksOf(sent: Sent[]) {
  return sent.filter((s) => s.type === 'track').map((s) => s.data)
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
})

/** In StrictMode like main.tsx, to check that no event goes out even when effects run twice. */
async function mount(sessionId: string | null = SESSION_ID) {
  act(() => {
    root.render(
      <React.StrictMode>
        <App sessionId={sessionId} />
      </React.StrictMode>,
    )
  })
  await flushAsync(6)
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const tile = (kind: string) => query(`.meter-tile-${kind} .meter-tile-value`).textContent
const periodButton = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('.meter-period button')].find(
    (button) => button.textContent === label,
  ) as HTMLButtonElement
const periods = () => [...container.querySelectorAll('.meter-period button')].map((button) => button.textContent)
const pressed = (selector: string) =>
  [...container.querySelectorAll(selector)]
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent)

describe('Console usage: for everyone (regression, 2026-09-28)', () => {
  it('draws the numbers of this tab without a license and does not ask for one: no pricing card and no plan label', async () => {
    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession() })
    const sent = stubBackground()

    await mount()

    expect(query('h1').textContent).toBe('Console usage')
    expect(tile('reads')).toBe('99,065')
    expect(container.textContent).toContain('secret_collection')

    expect(sent.filter((s) => s.type === 'getLicense' || s.type === 'getValidatedLicense')).toEqual([])
    expect(container.querySelector('.plans')).toBeNull()
    expect(container.querySelector('.meter-plan')).toBeNull()
    expect(container.textContent).not.toMatch(/Advanced|\bPro\b/)
    expect(container.querySelectorAll('main')).toHaveLength(1)
  })

  it('App sends no event: ui_view is the job of main.tsx', async () => {
    const sent = stubBackground()

    await mount()

    expect(tracksOf(sent)).toEqual([])
  })

  it('shows a skeleton while the records are being read', () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockReturnValue(new Promise(() => {}) as any)
    stubBackground()

    act(() => {
      root.render(<App sessionId={SESSION_ID} />)
    })

    expect(container.querySelector('.skeleton')).not.toBeNull()
    expect(container.querySelector('.meter-dashboard')).toBeNull()
  })
})

describe('Console usage: numbers and period', () => {
  it('opened from a console tab, starts with this tab: reads, writes and deletes separately, with the state pieces, and follows when the storage changes', async () => {
    await fakeBrowser.storage.local.set({
      [readMeterKey(SESSION_ID)]: realSession(),
      [readMeterKey('other-tab')]: otherTab(),
    })
    stubBackground()

    await mount()

    expect(periods()).toEqual(['This tab', 'Today', 'Last 7 days', 'Last 30 days'])
    expect(pressed('.meter-period button')).toEqual(['This tab'])
    expect([tile('reads'), tile('writes'), tile('deletes')]).toEqual(['99,065', '3', '1'])
    // Without use of the Enterprise query editor, there is no read units cell.
    expect(container.querySelector('.meter-tile-readUnits')).toBeNull()
    expect([...container.querySelectorAll('.meter-states li')].map((li) => li.textContent)).toEqual([
      '2 live queries — each change is one more read',
      '4,321 reads from live updates',
    ])
    expect(query('.meter-period-note').textContent).toMatch(/^Since /)
    expect(container.textContent).not.toContain('logs')

    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession(98766) })
    await flushAsync()

    expect(tile('reads')).toBe('99,066')
  })

  it('picking a period makes the numbers, causes and collections all of that period, and the card titles get the period', async () => {
    await fakeBrowser.storage.local.set({
      [readMeterKey(SESSION_ID)]: realSession(),
      [readMeterKey('other-tab')]: otherTab(),
    })
    stubBackground()

    await mount()

    expect(query('.meter-sources .meter-card-title').textContent).toBe('By source · This tab')

    click(periodButton('Today'))

    expect(pressed('.meter-period button')).toEqual(['Today'])
    expect([tile('reads'), tile('writes'), tile('deletes')]).toEqual(['99,842', '8', '1'])
    expect(query('.meter-sources .meter-card-title').textContent).toBe('By source · Today')
    expect(query('.meter-collections .meter-card-title').textContent).toBe('Collections · Today')
    expect(container.textContent).toContain('logs')
    expect(container.textContent).toContain('audit')
    // The state and the time of this tab are shown only when "This tab" is selected.
    expect(container.querySelector('.meter-states')).toBeNull()
    expect(container.querySelector('.meter-period-note')).toBeNull()

    click(periodButton('Last 30 days'))

    expect(tile('reads')).toBe('99,842')
    expect(query('.meter-chart-plot').getAttribute('aria-label')).toBe('Reads, Last 30 days')
    expect(container.querySelectorAll('.meter-chart-col')).toHaveLength(30)
  })

  it('opened from the toolbar (no session), has no This tab and starts with Today', async () => {
    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession() })
    stubBackground()

    await mount(null)

    expect(periods()).toEqual(['Today', 'Last 7 days', 'Last 30 days'])
    expect(pressed('.meter-period button')).toEqual(['Today'])
    expect(tile('reads')).toBe('99,065')
    expect(container.querySelectorAll('.meter-chart-col')).toHaveLength(24)
  })

  it('pressing a number switches the bars to that kind, and the selected number is highlighted', async () => {
    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession() })
    stubBackground()

    await mount()

    expect(pressed('.meter-tile')).toEqual(['Reads 99,065'])
    expect(query('.meter-chart-plot').getAttribute('aria-label')).toBe('Reads, This tab')

    click(query('.meter-tile-writes'))

    expect(pressed('.meter-tile')).toEqual(['Writes 3'])
    expect(query('.meter-tile-writes').className).toContain('active')
    expect(query('.meter-chart-plot').getAttribute('aria-label')).toBe('Writes, This tab')
    expect(query('.meter-chart-readout').textContent).toContain('3')
  })

  it('one line per cause on what makes that number, and a short How it’s counted at the very bottom', async () => {
    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession() })
    stubBackground()

    await mount()

    const rows = [...container.querySelectorAll('.meter-bar-row')].map((row) => [
      row.querySelector('.meter-bar-label')?.textContent,
      row.querySelector('.meter-bar-value')?.textContent,
      row.querySelector('.meter-bar-hint')?.textContent,
    ])

    // Rows that are 0 are not drawn (write_check 0).
    expect(rows).toEqual([
      ['Documents loaded & updated', '98,765', 'Each document shown, then each change'],
      ['Document ID lists', '300', 'Each ID the panel view lists'],
      ['Console', '3', 'Saving documents and fields, deleting fields'],
      ['Console', '1', 'Deleting documents, subdocuments included'],
    ])
    expect(query('.meter-notes h2').textContent).toBe('How it’s counted')
    expect(container.querySelectorAll('.meter-notes li')).toHaveLength(4)
    expect(query('.meter-subtitle').textContent).toContain('the Firebase console and Firexport')
  })

  // 2026-12-12: the mask query of the Panel view filter card (`panel_filter`), separate from query builder runs, in the
  // row after the document ID list.
  it('the Panel view filter is the row after the document ID list', async () => {
    const session = realSession()

    session.counts = { [DB]: { secret_collection: { listen: 98765, document_list: 300, panel_filter: 102 } } }
    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: session })
    stubBackground()

    await mount()

    const rows = [...container.querySelectorAll('.meter-bar-row')].map((row) => [
      row.querySelector('.meter-bar-label')?.textContent,
      row.querySelector('.meter-bar-value')?.textContent,
      row.querySelector('.meter-bar-hint')?.textContent,
    ])

    expect(rows).toEqual([
      ['Documents loaded & updated', '98,765', 'Each document shown, then each change'],
      ['Document ID lists', '300', 'Each ID the panel view lists'],
      ['Panel view filters', '102', 'Each matching document, up to 301 per filter'],
    ])
  })

  // Review of 2026-09-26. A session lives as long as one content script, so reloading the console tab makes a new
  // session, while this page holds on to the session it was opened with. If that session has ended (`closedAt`), the
  // page says why the numbers stopped and how to go on watching.
  it('says so when the session of this tab has ended (closedAt), and leaves out the piece about watched queries', async () => {
    const closedAt = Date.now() - 30_000

    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: { ...realSession(), closedAt } })
    stubBackground()

    await mount()

    expect(query('.meter-period-note').textContent).toContain('The console tab closed or reloaded at')
    expect(query('.meter-period-note').textContent).toContain('Open this page from that tab again')
    expect(container.textContent).not.toContain('live queries')
    // The numbers stay visible: what that session counted is right.
    expect(tile('reads')).toBe('99,065')
  })

  // Review of 2026-09-26. When the sessions go over their size budget, the writing side deletes old sessions even
  // within the retention period and leaves the time of it (READ_METER_TRIMMED_KEY). The page says that the numbers of
  // the selected period are not complete, and says nothing about a mark outside the period.
  it('says so when records deleted because of size are within the selected period, and follows when the mark changes', async () => {
    await fakeBrowser.storage.local.set({
      [readMeterKey(SESSION_ID)]: realSession(),
      [READ_METER_TRIMMED_KEY]: Date.now() - 40 * 24 * 60 * 60 * 1000,
    })
    stubBackground()

    await mount()
    click(periodButton('Last 30 days'))

    expect(container.querySelector('.meter-trimmed')).toBeNull()

    await fakeBrowser.storage.local.set({ [READ_METER_TRIMMED_KEY]: Date.now() - 2 * 24 * 60 * 60 * 1000 })
    await flushAsync()

    expect(query('.meter-trimmed').textContent).toContain('were removed to save space')

    // A mark from before today has nothing to do with the numbers of today.
    click(periodButton('Today'))
    expect(container.querySelector('.meter-trimmed')).toBeNull()

    click(periodButton('Last 30 days'))
    await fakeBrowser.storage.local.remove(READ_METER_TRIMMED_KEY)
    await flushAsync()

    expect(container.querySelector('.meter-trimmed')).toBeNull()
  })

  it('shows a short notice when there are no records at all, and the numbers appear in its place once there are records', async () => {
    stubBackground()

    await mount()

    expect(container.textContent).toContain('No usage yet.')
    expect(container.textContent).toContain('Open Firestore data in the Firebase console and it shows up here.')
    expect(container.querySelector('.meter-tile')).toBeNull()

    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession() })
    await flushAsync()

    expect(tile('reads')).toBe('99,065')
    expect(container.textContent).not.toContain('it shows up here')
  })

  it('the database can be picked when there are two or more, starting with the one this tab used last', async () => {
    const other = 'projects/demo/databases/orders-db'
    const now = Date.now()

    await fakeBrowser.storage.local.set({
      [readMeterKey(SESSION_ID)]: realSession(),
      [readMeterKey('older')]: {
        ...realSession(5),
        id: 'older',
        lastDatabase: other,
        counts: { [other]: { logs: { listen: 777 } } },
        timeline: { [other]: [[Math.floor(now / 60_000) * 60_000, 777, 0, 0, 0]] },
      },
    })
    stubBackground()

    await mount()

    const select = query<HTMLSelectElement>('.meter-database select')
    expect(select.value).toBe(DB)
    expect([...select.options].map((option) => option.textContent)).toEqual(['demo · (default)', 'demo · orders-db'])

    act(() => {
      select.value = other
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // This tab did not use that database: along with 0, one line says which one this tab used.
    expect(tile('reads')).toBe('0')
    expect(query('.meter-overview').textContent).toContain('This tab used demo · (default).')

    click(periodButton('Today'))

    expect(tile('reads')).toBe('777')
    expect(container.textContent).toContain('logs')
  })
})

// Since 2026-12-13, for Free users the Console usage of anything other than the active project is hidden and not
// collected either (header comment of utils/readMeter.ts, "Free: the active project only"). The page asks for the
// stored decision (`googleFreeProject`, no network) and, on Free, draws only the databases of the active project. That
// is how records from before the block and records from the time on Pro are hidden. While it is being read there is a
// skeleton, and if it cannot be read, nothing is hidden. The side that does not count is in readMeter.recorder.test.ts,
// and the side that deletes is in google.message.test.ts.
describe('Console usage. Free: the active project only (2026-12-13)', () => {
  const OTHER_DB = 'projects/other-project/databases/(default)'

  /** Another tab that counted another project: from before the block, or from the time on Pro. */
  function otherProjectTab(): ReadMeterSession {
    const now = Date.now()

    return {
      ...realSession(),
      id: 'other-project-tab',
      lastDatabase: OTHER_DB,
      counts: { [OTHER_DB]: { hidden_logs: { listen: 555 } } },
      liveUpdates: {},
      watching: {},
      timeline: { [OTHER_DB]: [[Math.floor(now / 60_000) * 60_000, 555, 0, 0, 0]] },
    }
  }

  async function seed() {
    await fakeBrowser.storage.local.set({
      [readMeterKey(SESSION_ID)]: realSession(),
      [readMeterKey('other-project-tab')]: otherProjectTab(),
    })
  }

  const plan = (licensed: boolean, freeProject: string | null) => () => ({
    data: { licensed, freeProject },
    error: null,
  })

  it('draws only the databases of the active project on Free: other projects are neither in the picker nor in the numbers', async () => {
    await seed()
    const sent = stubBackground({ googleFreeProject: plan(false, 'demo') })

    await mount()
    click(periodButton('Today'))

    expect(container.querySelector('.meter-database select')).toBeNull()
    expect(query('.meter-database-name').textContent).toBe('demo · (default)')
    expect(tile('reads')).toBe('99,065')
    expect(container.textContent).not.toContain('other-project')
    expect(container.textContent).not.toContain('hidden_logs')
    // It only asks for the stored decision and does not go and validate the license.
    expect(sent.filter((s) => s.type === 'getLicense' || s.type === 'getValidatedLicense')).toEqual([])
  })

  it('the numbers are not visible even when this tab was the one that counted another project', async () => {
    await seed()
    stubBackground({ googleFreeProject: plan(false, 'demo') })

    await mount('other-project-tab')

    expect(tile('reads')).toBe('0')
    expect(container.textContent).not.toContain('hidden_logs')
  })

  it('draws nothing when there is no active project yet', async () => {
    await seed()
    stubBackground({ googleFreeProject: plan(false, null) })

    await mount()

    expect(container.textContent).toContain('No usage yet.')
    expect(container.querySelector('.meter-tile')).toBeNull()
  })

  it('hides nothing on Pro or when the decision could not be read', async () => {
    for (const answer of [plan(true, null), () => ({ error: { name: 'Error', message: 'boom' } })]) {
      await seed()
      stubBackground({ googleFreeProject: answer })

      await mount()

      expect(
        [...query<HTMLSelectElement>('.meter-database select').options].map((option) => option.textContent),
      ).toEqual(['demo · (default)', 'other-project · (default)'])

      await act(async () => {
        root.unmount()
      })
      root = createRoot(container)
      fakeBrowser.reset()
    }
  })

  it('shows a skeleton while the decision is being read, so that the numbers of another project are not visible even for a moment', async () => {
    await seed()
    stubBackground({ googleFreeProject: () => new Promise(() => {}) })

    await mount()

    expect(container.querySelector('.skeleton')).not.toBeNull()
    expect(container.querySelector('.meter-dashboard')).toBeNull()
  })

  it('asks again and follows when the active project is changed in the popup', async () => {
    await seed()
    let active = 'demo'
    stubBackground({ googleFreeProject: () => ({ data: { licensed: false, freeProject: active }, error: null }) })

    await mount()
    expect(query('.meter-database-name').textContent).toBe('demo · (default)')

    active = 'other-project'
    await fakeBrowser.storage.local.set({ googleFreeProject: active })
    await flushAsync(6)

    expect(query('.meter-database-name').textContent).toBe('other-project · (default)')
    expect(container.textContent).not.toContain('secret_collection')
  })
})

// 2026-09-27: anyone bothered by the `Read meter` tab in the console (now named `Console usage`) hides it on this page.
// The aim is to touch the console page less, not to close off the way in. The tab appears regardless of the plan, so
// everyone has the button too. The value is just `readMeterTabHidden` in storage.local, and the console tab listens to
// it (checkAndRenderReadMeterTab.gate.test.ts). The way back here (the button in the popup) is checked by
// popup.render.test.tsx.
describe('Console usage: hiding the console tab (regression)', () => {
  const toggle = () => query<HTMLButtonElement>('.meter-header .meter-tab-toggle')
  const status = () => query('.meter-header .meter-tab-status')

  it('is in the header: pressing it hides the tab, and one line says that it is hidden and how to come here from the popup', async () => {
    stubBackground()
    await mount()

    expect(toggle().textContent).toBe('Hide tab in console')
    expect(toggle().title).toContain('toolbar button still opens this page')
    expect(status().textContent).toBe('')

    click(toggle())
    await flushAsync(4)

    expect(await fakeBrowser.storage.local.get('readMeterTabHidden')).toEqual({ readMeterTabHidden: true })
    expect(toggle().textContent).toBe('Show tab in console')
    expect(status().getAttribute('role')).toBe('status')
    expect(status().textContent).toContain('Open this page anytime from the Firexport button')
  })

  it('is a button that undoes it when opened with the tab hidden: pressing it removes the key (the default is shown) and says that it is shown again', async () => {
    await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    stubBackground()
    await mount()

    // Someone who hid the tab long ago is not told so every time: there is no line before the press, and the button
    // text tells the current state.
    expect(toggle().textContent).toBe('Show tab in console')
    expect(status().textContent).toBe('')

    click(toggle())
    await flushAsync(4)

    expect(await fakeBrowser.storage.local.get('readMeterTabHidden')).toEqual({})
    expect(toggle().textContent).toBe('Hide tab in console')
    expect(status().textContent).toContain('back at the end of the Firestore tabs')
  })

  it('follows when it is changed in another window', async () => {
    stubBackground()
    await mount()

    await act(async () => {
      await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    })
    await flushAsync(2)

    expect(toggle().textContent).toBe('Show tab in console')
  })

  it('says so when the write fails, and does not change the state', async () => {
    stubBackground()
    await mount()

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))
    click(toggle())
    await flushAsync(4)

    expect(toggle().textContent).toBe('Hide tab in console')
    expect(status().querySelector('p')?.className).toBe('error')
    expect(status().textContent).toBe('Couldn’t save this. Try again.')
  })
})

describe('Console usage: main.tsx', () => {
  it('mounts with the session of the URL as this tab, and sends one ui_view with read_meter, without plan and without user data', async () => {
    await fakeBrowser.storage.local.set({ [readMeterKey(SESSION_ID)]: realSession() })
    const sent = stubBackground()

    const page = document.createElement('div')
    page.id = 'root'
    document.body.append(page)
    window.history.replaceState(null, '', `/meter.html?session=${SESSION_ID}`)

    try {
      vi.resetModules()
      await act(async () => {
        await import('../entrypoints/meter/main')
      })
      await flushAsync(6)

      expect(page.querySelector('.meter-tile-reads .meter-tile-value')?.textContent).toBe('99,065')
      // It is once even when rendered in StrictMode, since it is sent from the module (as in the popup). From
      // 2026-09-26 to 27 it included `plan` (Free had the locked screen).
      expect(tracksOf(sent)).toEqual([
        { event: 'ui_view', props: { ui: 'read_meter', ui_lang: 'en' }, accountEmail: null },
      ])
      expect(sent.filter((s) => s.type === 'getLicense' || s.type === 'getValidatedLicense')).toEqual([])
    } finally {
      page.remove()
      window.history.replaceState(null, '', '/')
    }
  })
})
