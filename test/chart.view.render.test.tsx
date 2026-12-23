/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import type { ChartInput } from '../entrypoints/app.content/firestore/chart/aggregate'
import { ChartButton } from '../entrypoints/app.content/firestore/chart/ChartButton'
import { ChartView } from '../entrypoints/app.content/firestore/chart/ChartView'
import { resetChartGemini } from '../entrypoints/app.content/firestore/chart/gemini'
import type { fillChartOriginals } from '../entrypoints/app.content/firestore/chart/originals'
import { patchOfCandidate, recommendCharts, resolveSpec } from '../entrypoints/app.content/firestore/chart/recommend'
import type { Candidate } from '../entrypoints/app.content/firestore/chart/recommend'
import {
  resetShownChartSource,
  showChartSource,
  shownChartSource,
} from '../entrypoints/app.content/firestore/chart/source'
import type { ChartModel, ChartSource } from '../entrypoints/app.content/firestore/chart/source'
import {
  alignChartScope,
  isChartPanelOpen,
  patchChartUser,
  readChartScope,
  resetChartState,
  setChartAi,
  setChartView,
} from '../entrypoints/app.content/firestore/chart/state'
import { rowsOfPipelineRun } from '../entrypoints/app.content/firestore/chart/table'
import { resetChartTrack } from '../entrypoints/app.content/firestore/chart/track'
import type { CutAnswer } from '../entrypoints/app.content/firestore/CutValuesDialog'
import type { PipelineResult, PipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import type { askConsoleGemini } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import {
  resetProjectPlanForTest,
  setPlanDialogOpener,
  startProjectPlan,
} from '../entrypoints/app.content/plan/projectPlan'
import { GOOGLE_FREE_PROJECT_KEY } from '../utils/googleProject'
import { EMPTY_NEWS_STATE, NEWS, NEWS_KEY } from '../utils/news'
import { resetNewsStateForTest } from '../utils/newsStore'
import { changeValue, click, mountChart, stubClientWidth, unmountCharts } from './helpers/chartDom'
import { at, chartInput, inputOf } from './helpers/chartRows'
import { captureDownloads, flushAsync } from './helpers/firestoreApp'
import { signedInAs, stubImportBackground } from './helpers/importDialog'

// **This is a regression test.** The screen of the result chart (2026-12-15, firestore/chart/ChartButton.tsx ·
// ChartView.tsx · ChartSettings.tsx), the specification of a new feature. What it protects:
//  - Chart button: absent if there is no run on screen. It looks pressed (`aria-pressed`) while the view of the scope
//    is the chart, and a click switches table ↔ chart. With 0 results it is disabled. Clicks do not leak to the
//    console. In a project blocked by the plan it does not look pressed, and a click only requests the pricing window
//    and leaves the view alone. The dot shown while the feature is new goes away on a click. When the pointer enters,
//    what to draw is computed in advance (not if it is already the chart or there are 0 results).
//  - Toolbar: 7 type buttons (the type drawn looks pressed), up to three alternative chips that do not include the
//    chart drawn, [Gemini suggestion], [Reset] (disabled while the user layer is empty), the save menu (four items;
//    Escape or a press outside closes it; copying the data and saving the SVG), and the settings toggle.
//  - Basis line: number of results and time of the run, followed by tags (limit reached → aggregation → missing
//    fields). A click on the legend records that series as hidden in the scope.
//  - When there is nothing to draw: a result without fields to chart (also a run whose table model could not be built)
//    shows just one line. If the chosen settings leave no values to draw, the toolbar and panel stay.
//  - Settings panel: a chosen value goes into the user layer of the scope (`readChartScope(scope).user`), and the
//    "Auto" mark appears only on items decided by the rules (blank if the user chose, "Gemini" if Gemini did). Setting
//    the time unit back to "Auto" removes it from the layer. The title is applied as it is typed, and counted once when
//    the field loses focus.
//  - Gemini suggestion: a click asks the console's Gemini and shows the waiting line with [Stop]. The answer read
//    becomes the Gemini layer, and the reason and [Undo] are shown. If the settings were changed while waiting, nothing
//    is overwritten and the suggestion is shown only as a chip.
//  - Cut values: if the chart drawn uses cut values (query editor results, in a project with all features),
//    `fillChartOriginals` is called, and if it asks, the same dialog as for the export appears with the chart's button
//    labels (`t.resultChart.originals`). If the chart area is unmounted, the dialog is taken down without an answer
//    (null). If values were replaced by originals, the table model is read again. It is not called for query builder
//    results, for charts that use no cut values, or in projects whose plan verdict is unknown.
//
// The run on screen is made by hand and passed to `showChartSource` (the gate normally sets it:
// test/checkAndRenderResultChart.gate.test.tsx). The stores (state.ts · source.ts · gemini.ts), rules, aggregation and
// dialog are real. The console's Gemini (`askConsoleGemini`), filling in originals (`fillChartOriginals`), analytics
// (views.ts) and the check for user input (`isUserGesture`) are fakes.
//
// **What this does not prove:** copying and saving PNG (needs a canvas and a clipboard), a press outside within the
// closed shadow, appearance (SCSS), the Gemini panel of the real console and real Google reads
// (test/chart.originals.test.ts · test/pipelineOriginals.test.ts), and the picture itself (test/chart.render.test.tsx).
//
// The time zone is fixed to UTC (for the run time on the basis line).

type Fill = typeof fillChartOriginals
type AskGemini = typeof askConsoleGemini

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  fillChartOriginals: vi.fn(),
  askConsoleGemini: vi.fn(),
  closeGeminiPanel: vi.fn(),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
  trackPageView: vi.fn(),
}))

// happy-dom's click is always `isTrusted: false`, and the dialog's [Chart with originals] accepts only user input
// (ui/userGesture.ts).
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => true,
}))

vi.mock('../entrypoints/app.content/firestore/chart/originals', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fillChartOriginals: mocks.fillChartOriginals,
}))

vi.mock('../entrypoints/app.content/firestore/quickQuery/consoleGemini', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  askConsoleGemini: mocks.askConsoleGemini,
  closeGeminiPanel: mocks.closeGeminiPanel,
}))

const SCOPE = 'qb|(default)|collection|/orders'
const EDITOR_SCOPE = 'ed|enterprise'
const ARRIVED_AT = Date.UTC(2026, 11, 15, 14, 3, 0)
const PROJECT_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/enterprise/data'
const ACCOUNT = 'dev@example.com'

/** Date, split and two numbers. The rules' default chart is a line by date (split by plan), with two alternatives. */
const ORDERS = [
  { status: 'paid', plan: 'pro', amount: 120, fee: 3.5, createdAt: at('2026-12-01T03:00:00Z') },
  { status: 'paid', plan: 'free', amount: 80, fee: 2.5, createdAt: at('2026-12-01T09:00:00Z') },
  { status: 'open', plan: 'pro', amount: 40, fee: 1.5, createdAt: at('2026-12-02T03:00:00Z') },
  { status: 'void', plan: 'free', amount: 10, fee: 0.5, createdAt: at('2026-12-03T03:00:00Z') },
  { status: 'paid', plan: 'team', amount: 300, fee: 9.5, createdAt: at('2026-12-04T03:00:00Z') },
  { status: 'open', plan: 'team', amount: 55, fee: 2, createdAt: at('2026-12-05T03:00:00Z') },
]

const KINDS = ['Bar', 'Line', 'Area', 'Donut', 'Scatter', 'Number', 'Histogram']

let previousTz: string | undefined

beforeAll(() => {
  previousTz = process.env.TZ
  process.env.TZ = 'UTC'
})

afterAll(() => {
  if (previousTz === undefined) {
    delete process.env.TZ
  } else {
    process.env.TZ = previousTz
  }
})

function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`no ${what}`)
  }

  return value
}

/**
 * The table model and rule candidates of the result. `more` adds candidates after those of the rules (the rules give at
 * most three).
 */
function modelOf(input: ChartInput, more: (rule: Candidate) => Candidate[] = () => []): ChartModel {
  const candidates = recommendCharts(input)
  const rule = candidates[0]

  return {
    input,
    candidates: rule === undefined ? candidates : [...candidates, ...more(rule)],
    outline: { collection: 'orders', clauses: [] },
  }
}

/** One run on screen: a query builder result. */
function sourceOf(model: ChartModel, over: Partial<ChartSource> = {}): ChartSource {
  return {
    surface: 'query-builder',
    screen: 'firestore',
    scope: SCOPE,
    runKey: `${SCOPE}#1`,
    version: 0,
    isRealtime: false,
    arrivedAt: ARRIVED_AT,
    rowCount: model.input.table.rowCount,
    pipelineRun: null,
    model: () => model,
    ...over,
  }
}

function ordersSource(over: Partial<ChartSource> = {}): ChartSource {
  return sourceOf(modelOf(inputOf(ORDERS)), over)
}

/** Sets the run on screen and draws the chart area. */
async function showView(source: ChartSource) {
  showChartSource(source)

  return mountChart(<ChartView />)
}

async function showButton(source: ChartSource | null) {
  showChartSource(source)

  return mountChart(<ChartButton />)
}

/** Changes the store from outside React (as the gate and other screens do). */
async function outside(change: () => void): Promise<void> {
  await act(async () => {
    change()
  })
}

function texts(root: ParentNode, selector: string): string[] {
  return [...root.querySelectorAll(selector)].map((element) => element.textContent ?? '')
}

function buttonNamed(root: ParentNode, selector: string, name: string): HTMLButtonElement {
  return must(
    [...root.querySelectorAll<HTMLButtonElement>(selector)].find(
      (button) => button.textContent === name || button.getAttribute('aria-label') === name,
    ),
    `${selector} named ${name}`,
  )
}

function pressedKinds(root: ParentNode): string[] {
  return [...root.querySelectorAll('.rc-kind[aria-pressed="true"]')].map(
    (button) => button.getAttribute('aria-label') ?? '',
  )
}

function chips(root: ParentNode): string[] {
  return texts(root, '.rc-alts .rc-chip')
}

function rowKeys(root: ParentNode): string[] {
  return [...root.querySelectorAll('.rc-panel .rc-row')].map((row) => row.getAttribute('data-row') ?? '')
}

function rowOf(root: ParentNode, key: string): HTMLElement {
  return must(root.querySelector<HTMLElement>(`.rc-panel .rc-row[data-row="${key}"]`), `row ${key}`)
}

function selectOf(root: ParentNode, key: string): HTMLSelectElement {
  return must(rowOf(root, key).querySelector('select'), `select of ${key}`)
}

/** The mark of an item: 'Auto' (rules) · 'Gemini' · '' (user). */
function markOf(root: ParentNode, key: string): string {
  const mark = must(rowOf(root, key).querySelector('.rc-mark'), `mark of ${key}`)

  return mark.classList.contains('auto') ? 'Auto' : mark.classList.contains('ai') ? 'Gemini' : (mark.textContent ?? '')
}

function marks(root: ParentNode): { [key: string]: string } {
  return Object.fromEntries(rowKeys(root).map((key) => [key, markOf(root, key)]))
}

function edits(): unknown[] {
  return mocks.trackConsoleTool.mock.calls.filter(([name]) => name === 'result_chart_edit').map(([, props]) => props)
}

function setUrl(href: string): void {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (next: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing')
  }

  happyDOM.setURL(href)
}

/**
 * Sets the verdict for the project in the console address (`demo`): `free` (this project is the active project: all
 * features) or `locked` (another project is active: blocked).
 * The background is a fake (no license; the Google connections are `connections`).
 */
async function givenPlan(access: 'free' | 'locked', connections = signedInAs(ACCOUNT, ['firestore'])) {
  setUrl(PROJECT_URL)
  await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: access === 'free' ? 'demo' : 'other' })
  stubImportBackground({ getLicense: () => ({ data: null }), googleConnections: connections })
  startProjectPlan()
  await flushAsync()
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  resetChartState()
  resetShownChartSource()
  resetChartGemini()
  resetChartTrack()
  resetProjectPlanForTest()
  resetNewsStateForTest()
  mocks.trackUiView.mockReset()
  mocks.trackConsoleTool.mockReset()
  mocks.askConsoleGemini.mockReset()
  mocks.closeGeminiPanel.mockReset()
  mocks.fillChartOriginals.mockReset().mockResolvedValue(false)
})

afterEach(async () => {
  await unmountCharts()
  resetProjectPlanForTest()
  setUrl('about:blank')

  for (const meta of document.head.querySelectorAll('meta[name="fbc-profile-acct"]')) {
    meta.remove()
  }
})

describe('ChartButton', () => {
  it('is not there without a shown run', async () => {
    const { container } = await showButton(null)

    expect(container.innerHTML).toBe('')
  })

  it('is pressed while its scope is in the chart view, and pressing it switches table and chart', async () => {
    const source = ordersSource()
    const { container } = await showButton(source)
    const button = must(container.querySelector<HTMLButtonElement>('button.rc-toggle'))

    expect(button.getAttribute('aria-label')).toBe('Chart')
    expect(button.title).toBe('Chart')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.disabled).toBe(false)

    await click(button)

    expect(readChartScope(SCOPE).view).toBe('chart')
    expect(button.getAttribute('aria-pressed')).toBe('true')

    await click(button)

    expect(readChartScope(SCOPE).view).toBe('table')
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('follows the view of its own scope only', async () => {
    const { container } = await showButton(ordersSource())
    const button = must(container.querySelector('button.rc-toggle'))

    await outside(() => {
      setChartView('qb|(default)|collection|/users', 'chart')
    })

    expect(button.getAttribute('aria-pressed')).toBe('false')

    await outside(() => {
      setChartView(SCOPE, 'chart')
    })

    expect(button.getAttribute('aria-pressed')).toBe('true')
  })

  it('is disabled for a run with no rows', async () => {
    const { container } = await showButton(ordersSource({ rowCount: 0 }))

    expect(must(container.querySelector<HTMLButtonElement>('button.rc-toggle')).disabled).toBe(true)
  })

  it('keeps its click from the console', async () => {
    const onConsole = vi.fn()
    const { container } = await showButton(ordersSource())

    document.body.addEventListener('click', onConsole)

    try {
      await click(must(container.querySelector('button.rc-toggle')))
    } finally {
      document.body.removeEventListener('click', onConsole)
    }

    expect(readChartScope(SCOPE).view).toBe('chart')
    expect(onConsole).not.toHaveBeenCalled()
  })

  it('in a blocked project is not pressed, and pressing it asks for the plan dialog instead of the chart', async () => {
    const openPlan = vi.fn()

    await givenPlan('locked')
    setPlanDialogOpener(openPlan)

    const { container } = await showButton(ordersSource())
    const button = must(container.querySelector('button.rc-toggle'))

    await click(button)

    expect(openPlan).toHaveBeenCalledTimes(1)
    expect(openPlan).toHaveBeenCalledWith({ feature: 'result_chart', access: 'locked' })
    expect(readChartScope(SCOPE).view).toBe('table')
    expect(button.getAttribute('aria-pressed')).toBe('false')

    // Even if the scope's view was still the chart (turned on before it was blocked), the button does not look pressed,
    // because no chart is shown (the gate).
    await outside(() => {
      setChartView(SCOPE, 'chart')
    })

    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('carries the news dot while the feature is new, until it is pressed', async () => {
    const news = must(
      NEWS.find((item) => item.spot === 'result-chart'),
      'news item',
    )

    // An installation upgraded from a version before this news item.
    await fakeBrowser.storage.local.set({ [NEWS_KEY]: { ...EMPTY_NEWS_STATE, baseline: '0.0.1' } })

    const { container } = await showButton(ordersSource())

    await flushAsync()

    expect(container.querySelector('.rc-toggle .news-dot')).not.toBeNull()

    await click(must(container.querySelector('button.rc-toggle')))
    await flushAsync()

    expect(container.querySelector('.news-dot')).toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('news', { news: news.id, from: 'spot' })
  })

  it('has no dot on a fresh install', async () => {
    const { container } = await showButton(ordersSource())

    await flushAsync()

    expect(container.querySelector('.news-dot')).toBeNull()
  })

  it('works the chart out ahead when the pointer comes over it', async () => {
    const model = vi.fn(ordersSource().model)
    const { container } = await showButton(ordersSource({ model }))
    const button = must(container.querySelector('button.rc-toggle'))
    const enter = async () => {
      await act(async () => {
        button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
      })
      await flushAsync(1)
    }

    expect(model).not.toHaveBeenCalled()

    await enter()

    expect(model).toHaveBeenCalledTimes(1)

    // If the chart is already in view, there is nothing to compute again.
    await outside(() => {
      setChartView(SCOPE, 'chart')
    })
    model.mockClear()
    await enter()

    expect(model).not.toHaveBeenCalled()
  })
})

describe('ChartView toolbar', () => {
  it('is not there without a shown run', async () => {
    const { container } = await mountChart(<ChartView />)

    expect(container.innerHTML).toBe('')
  })

  it('has seven kind buttons, the drawn kind pressed, and counts the chart as shown once per run', async () => {
    const source = ordersSource()
    const { container } = await showView(source)
    const group = must(container.querySelector('.rc-bar .rc-kinds'))

    expect(group.getAttribute('role')).toBe('group')
    expect(group.getAttribute('aria-label')).toBe('Chart type')
    expect([...group.querySelectorAll('button.rc-kind')].map((button) => button.getAttribute('aria-label'))).toEqual(
      KINDS,
    )
    expect(pressedKinds(container)).toEqual(['Line'])
    expect(mocks.trackUiView.mock.calls).toEqual([['result_chart', { screen: 'firestore', chart_type: 'line' }]])

    // Redrawing the same run (after a settings change) still counts once.
    await click(buttonNamed(container, '.rc-kind', 'Bar'))

    expect(mocks.trackUiView).toHaveBeenCalledTimes(1)
  })

  it('writes a picked kind to the user layer and presses it; picking it again changes nothing', async () => {
    const { container } = await showView(ordersSource())

    await click(buttonNamed(container, '.rc-kind', 'Bar'))

    expect(readChartScope(SCOPE).user).toEqual({ type: 'bar' })
    expect(pressedKinds(container)).toEqual(['Bar'])
    expect(edits()).toEqual([{ screen: 'firestore', setting: 'type', chart_type: 'bar' }])

    const before = readChartScope(SCOPE)

    await click(buttonNamed(container, '.rc-kind', 'Bar'))

    expect(readChartScope(SCOPE)).toBe(before)
    expect(edits()).toHaveLength(1)
  })

  it('keeps Reset off while the user layer is empty; Reset empties the layer', async () => {
    const { container } = await showView(ordersSource())
    const reset = buttonNamed(container, '.rc-btn', 'Reset')

    expect(reset.disabled).toBe(true)

    await click(buttonNamed(container, '.rc-kind', 'Donut'))

    expect(reset.disabled).toBe(false)
    expect(pressedKinds(container)).toEqual(['Donut'])

    await click(reset)

    expect(readChartScope(SCOPE).user).toEqual({})
    expect(reset.disabled).toBe(true)
    expect(pressedKinds(container)).toEqual(['Line'])
    // The analytics event of a reset carries the type of the default chart it returned to.
    expect(edits().at(-1)).toEqual({ screen: 'firestore', setting: 'reset', chart_type: 'line' })
  })

  it('offers the other candidates as chips: three at most, never the drawn chart', async () => {
    const input = inputOf(ORDERS)
    // Adds two more after the three rule candidates. Without the one drawn, four remain.
    const model = modelOf(input, (rule) => [
      {
        id: 'donut',
        name: { kind: 'type', type: 'donut', variant: 'plain' },
        spec: resolveSpec(rule.spec, { type: 'donut', 'x.column': 'status', y: [null], 'series.column': null }, input),
      },
      {
        id: 'histogram',
        name: { kind: 'column', type: 'histogram', column: 'fee' },
        spec: resolveSpec(rule.spec, { type: 'histogram', y: ['fee'], 'series.column': null }, input),
      },
    ])
    const { container } = await showView(sourceOf(model))

    expect(model.candidates.map((candidate) => candidate.id)).toEqual([
      'line',
      'area-stacked',
      'bar-stacked',
      'donut',
      'histogram',
    ])
    expect(chips(container)).toEqual(['Stacked area', 'Stacked bar', 'Donut'])

    await click(buttonNamed(container, '.rc-chip', 'Stacked area'))

    expect(readChartScope(SCOPE).user).toEqual(patchOfCandidate(must(model.candidates[1])))
    expect(pressedKinds(container)).toEqual(['Area'])
    // The one drawn leaves the chips, and the default chart that was drawn before becomes a chip.
    expect(chips(container)).toEqual(['Line', 'Stacked bar', 'Donut'])
    expect(edits()).toEqual([{ screen: 'firestore', setting: 'candidate', chart_type: 'area' }])

    // When the chart drawn is not a candidate, all candidates are alternatives, but still only up to three.
    await click(buttonNamed(container, '.rc-kind', 'Number'))

    expect(chips(container)).toEqual(['Line', 'Stacked area', 'Stacked bar'])
  })

  it('opens the save menu with its four actions and closes it on Escape or a press outside', async () => {
    const { container } = await showView(ordersSource())
    const save = buttonNamed(container, '.rc-icon', 'Save')

    expect(save.getAttribute('aria-haspopup')).toBe('true')
    expect(save.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.rc-menu')).toBeNull()

    await click(save)

    const menu = must(container.querySelector('.rc-menu[role="menu"]'))

    expect(save.getAttribute('aria-expanded')).toBe('true')
    expect(save.getAttribute('aria-controls')).toBe(menu.id)
    expect(texts(menu, 'button[role="menuitem"]')).toEqual(['Copy PNG', 'Save PNG', 'Save SVG', 'Copy data'])

    const escapeKey = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    const onConsole = vi.fn()

    document.body.addEventListener('keydown', onConsole)

    try {
      await act(async () => {
        menu.dispatchEvent(escapeKey)
      })
    } finally {
      document.body.removeEventListener('keydown', onConsole)
    }

    expect(container.querySelector('.rc-menu')).toBeNull()
    expect(save.getAttribute('aria-expanded')).toBe('false')
    // It does not leak to the console's keyboard shortcuts.
    expect(onConsole).not.toHaveBeenCalled()

    await click(save)
    expect(container.querySelector('.rc-menu')).not.toBeNull()

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })

    expect(container.querySelector('.rc-menu')).toBeNull()
  })

  it('copies the drawn values as text and says so', async () => {
    const writeText = vi.fn(async (_text: string) => {})

    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard)

    const { container } = await showView(ordersSource())

    await click(buttonNamed(container, '.rc-icon', 'Save'))
    await click(buttonNamed(container, '.rc-menu button', 'Copy data'))
    await flushAsync()

    expect(writeText).toHaveBeenCalledTimes(1)
    // These are the values the chart drew: one line per date bucket, one cell per series (test/chart.export.test.ts
    // protects the shape).
    expect(must(writeText.mock.calls[0])[0].split('\n')).toEqual([
      'createdAt\tteam\tpro\tfree',
      '2026-12-01\t\t120\t80',
      '2026-12-02\t\t40\t',
      '2026-12-03\t\t\t10',
      '2026-12-04\t300\t\t',
      '2026-12-05\t55\t\t',
    ])
    expect(container.querySelector('.rc-menu')).toBeNull()
    expect(must(container.querySelector('.copied-toast')).classList.contains('open')).toBe(true)
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('result_chart_export', {
      screen: 'firestore',
      format: 'data_copy',
      chart_type: 'line',
    })
  })

  it('saves the drawn chart as an SVG file with its title and basis line', async () => {
    stubClientWidth(700)

    const downloads = captureDownloads()
    const { container } = await showView(ordersSource())

    await click(buttonNamed(container, '.rc-icon', 'Save'))
    await click(buttonNamed(container, '.rc-menu button', 'Save SVG'))
    await flushAsync()

    expect(downloads).toHaveLength(1)

    const file = must(downloads[0])
    const text = await file.blob.text()

    expect(file.filename).toMatch(/^firexport_chart_\d{8}_\d{4}\.svg$/)
    expect(file.blob.type).toBe('image/svg+xml;charset=utf-8')
    expect(text.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(text).toContain('>amount, by day</text>')
    expect(text).toContain('>6 results · ran at 14:03 · amount · by day</text>')
    // Producing a file is not copying, so the copy notice does not appear.
    expect(must(container.querySelector('.copied-toast')).classList.contains('open')).toBe(false)
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('result_chart_export', {
      screen: 'firestore',
      format: 'svg_save',
      chart_type: 'line',
    })
  })

  it('folds and unfolds the settings panel from its toggle', async () => {
    const { container } = await showView(ordersSource())
    const toggle = buttonNamed(container, '.rc-icon', 'Settings')

    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('aside.rc-panel')).not.toBeNull()

    await click(toggle)

    expect(isChartPanelOpen()).toBe(false)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(container.querySelector('aside.rc-panel')).toBeNull()

    await click(toggle)

    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('aside.rc-panel')).not.toBeNull()
  })
})

describe('ChartView basis line and legend', () => {
  it('tells the result count and the time of the run, then how the chart is drawn', async () => {
    const { container } = await showView(ordersSource())
    const basis = must(container.querySelector('.rc-basis'))

    expect(must(basis.firstElementChild).textContent).toBe('6 results · ran at 14:03')
    expect([...basis.querySelectorAll('.rc-tag')].map((tag) => [tag.className, tag.textContent])).toEqual([
      ['rc-tag agg', 'amount · by day'],
    ])
  })

  it('tells the time of the result it draws for a realtime run — that result is updated, not run', async () => {
    const { container } = await showView(ordersSource({ runKey: `${SCOPE}#live1`, version: 3, isRealtime: true }))

    expect(must(container.querySelector('.rc-basis')?.firstElementChild).textContent).toBe(
      '6 results · updated at 14:03',
    )
  })

  it('warns of a reached limit before, and of a field that is gone after, the tag of the drawing', async () => {
    const input = inputOf(ORDERS, { limit: 6 })
    const source = sourceOf(modelOf(input))

    // The split field chosen by the user is missing from the result of the new run. The gate releases it when aligning
    // with the new run (`alignChartScope` in state.ts).
    patchChartUser(SCOPE, { 'series.column': 'region' })
    alignChartScope(SCOPE, source.runKey, input.profile)

    const { container } = await showView(source)

    expect([...container.querySelectorAll('.rc-basis .rc-tag')].map((tag) => [tag.className, tag.textContent])).toEqual(
      [
        ['rc-tag warn', 'limit 6 reached'],
        ['rc-tag agg', 'amount · by day'],
        ['rc-tag warn', 'No region field — split cleared'],
      ],
    )
  })

  it('hides a series from the legend and keeps that in the scope', async () => {
    stubClientWidth(700)

    const { container } = await showView(ordersSource())

    expect(texts(container, '.rc-legend .rc-leg')).toEqual(['team', 'pro', 'free'])
    expect(container.querySelector('.rc-svg svg')).not.toBeNull()

    await click(buttonNamed(container, '.rc-leg', 'pro'))

    const pro = buttonNamed(container, '.rc-leg', 'pro')

    expect(readChartScope(SCOPE).hidden).toHaveLength(1)
    expect(pro.classList.contains('off')).toBe(true)
    expect(pro.getAttribute('aria-pressed')).toBe('false')
    expect(buttonNamed(container, '.rc-leg', 'team').getAttribute('aria-pressed')).toBe('true')

    await click(pro)

    expect(readChartScope(SCOPE).hidden).toEqual([])
  })

  // Decided 2026-12-15: hiding is a matter of the screen. Copied data includes hidden series, while a saved picture is
  // what the screen shows, so it has none.
  it('keeps a hidden series in the copied data and leaves it out of the saved picture', async () => {
    stubClientWidth(700)

    const writeText = vi.fn(async (_text: string) => {})

    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard)

    const downloads = captureDownloads()
    const { container } = await showView(ordersSource())

    await click(buttonNamed(container, '.rc-leg', 'pro'))

    await click(buttonNamed(container, '.rc-icon', 'Save'))
    await click(buttonNamed(container, '.rc-menu button', 'Copy data'))
    await flushAsync()

    expect(must(writeText.mock.calls[0])[0].split('\n')[0]).toBe('createdAt\tteam\tpro\tfree')
    expect(must(writeText.mock.calls[0])[0]).toContain('2026-12-01\t\t120\t80')

    await click(buttonNamed(container, '.rc-icon', 'Save'))
    await click(buttonNamed(container, '.rc-menu button', 'Save SVG'))
    await flushAsync()

    const text = await must(downloads[0]).blob.text()

    expect(text).toContain('>team</text>')
    expect(text).toContain('>free</text>')
    expect(text).not.toContain('>pro</text>')
  })
})

describe('ChartView with nothing to draw', () => {
  it('is one line when the result has no field to chart', async () => {
    const model = modelOf(inputOf([{ tags: ['a', 'b'] }, { tags: ['c'] }, { tags: ['d'] }]))
    const { container } = await showView(sourceOf(model))

    expect(model.candidates).toEqual([])
    expect(container.innerHTML).toBe('<div class="rc"><div class="rc-empty">No fields to chart</div></div>')
    expect(mocks.trackUiView.mock.calls).toEqual([['result_chart', { screen: 'firestore', chart_type: 'none' }]])
  })

  it('is the same line when the table model cannot be built', async () => {
    const { container } = await showView(
      ordersSource({
        model: () => {
          throw new Error('broken run')
        },
      }),
    )

    expect(container.innerHTML).toBe('<div class="rc"><div class="rc-empty">No fields to chart</div></div>')
  })

  it('keeps the toolbar and the panel when the chosen setting has no values to draw', async () => {
    const model = modelOf(inputOf([{ status: 'open' }, { status: 'open' }, { status: 'paid' }]))
    const { container } = await showView(sourceOf(model))

    expect(pressedKinds(container)).toEqual(['Bar'])
    expect(container.querySelector('.rc-body .rc-empty')).toBeNull()

    // A histogram was chosen for a result without number fields.
    await click(buttonNamed(container, '.rc-kind', 'Histogram'))

    expect(must(container.querySelector('.rc-body > .rc-plot > .rc-empty')).textContent).toBe('No fields to chart')
    expect(pressedKinds(container)).toEqual(['Histogram'])
    expect(container.querySelectorAll('.rc-bar .rc-kind')).toHaveLength(7)
    expect(container.querySelector('aside.rc-panel')).not.toBeNull()
    // The value box has nothing to choose from: it shows a single disabled "None" (not an option without text,
    // 2026-12-15).
    expect(selectOf(container, 'y').disabled).toBe(true)
    expect([...selectOf(container, 'y').options].map((option) => option.textContent)).toEqual(['None'])
    expect(buttonNamed(container, '.rc-btn', 'Reset').disabled).toBe(false)

    await click(buttonNamed(container, '.rc-btn', 'Reset'))

    expect(container.querySelector('.rc-body .rc-empty')).toBeNull()
    expect(pressedKinds(container)).toEqual(['Bar'])
  })
})

describe('ChartView settings panel', () => {
  it('lists the settings of the drawn chart, every one marked Auto while the rules chose it', async () => {
    const { container } = await showView(ordersSource())

    expect(rowKeys(container)).toEqual(['type', 'x', 'timeUnit', 'y', 'agg', 'series', 'sort', 'top', 'stack'])
    expect(new Set(Object.values(marks(container)))).toEqual(new Set(['Auto']))
    expect(texts(container, '.rc-panel .rc-row .rc-mark')).toEqual(Array.from({ length: 9 }, () => 'Auto'))
    expect(selectOf(container, 'type').value).toBe('line')
    expect(selectOf(container, 'x').value).toBe('createdAt')
    expect(selectOf(container, 'series').value).toBe('plan')
    // The two groups start collapsed.
    expect(
      [...container.querySelectorAll('.rc-panel .rc-sec')].map((section) => [
        section.textContent,
        section.getAttribute('aria-expanded'),
      ]),
    ).toEqual([
      ['Axis', 'false'],
      ['Display', 'false'],
    ])

    // The label of an item points to its own field.
    const label = must(rowOf(container, 'x').querySelector('label'))

    expect(label.textContent).toBe('X axis')
    expect(label.htmlFor).toBe(selectOf(container, 'x').id)
  })

  it('puts a chosen value on the user layer and takes the Auto mark off that setting only', async () => {
    const { container } = await showView(ordersSource())

    await changeValue(selectOf(container, 'series'), 'status')

    expect(readChartScope(SCOPE).user).toEqual({ 'series.column': 'status' })
    expect(selectOf(container, 'series').value).toBe('status')
    expect(marks(container)).toEqual({
      type: 'Auto',
      x: 'Auto',
      timeUnit: 'Auto',
      y: 'Auto',
      agg: 'Auto',
      series: '',
      sort: 'Auto',
      top: 'Auto',
      stack: 'Auto',
    })
    expect(edits()).toEqual([{ screen: 'firestore', setting: 'series', chart_type: 'line' }])

    await changeValue(selectOf(container, 'type'), 'area')

    expect(readChartScope(SCOPE).user).toEqual({ 'series.column': 'status', type: 'area' })
    expect(pressedKinds(container)).toEqual(['Area'])
    expect(markOf(container, 'type')).toBe('')
    // The analytics event carries the type after the choice.
    expect(edits().at(-1)).toEqual({ screen: 'firestore', setting: 'type', chart_type: 'area' })
  })

  it('unlocks the time unit when Auto is chosen for it', async () => {
    const { container } = await showView(ordersSource())

    expect(selectOf(container, 'timeUnit').value).toBe('day')

    await changeValue(selectOf(container, 'timeUnit'), 'month')

    expect(readChartScope(SCOPE).user).toEqual({ 'x.timeUnit': 'month' })
    expect(markOf(container, 'timeUnit')).toBe('')
    // Several rows fall into one bucket, so the values are added up, and the basis line says so.
    expect(must(container.querySelector('.rc-basis .rc-tag.agg')).textContent).toBe('Sum of amount · by month')

    await changeValue(selectOf(container, 'timeUnit'), '')

    expect(readChartScope(SCOPE).user).toEqual({})
    expect(markOf(container, 'timeUnit')).toBe('Auto')
    // The select box shows the unit drawn now.
    expect(selectOf(container, 'timeUnit').value).toBe('day')
    expect(must(container.querySelector('.rc-basis .rc-tag.agg')).textContent).toBe('amount · by day')
  })

  it('opens a section and flips a switch onto the user layer', async () => {
    const { container } = await showView(ordersSource())
    const display = buttonNamed(container, '.rc-sec', 'Display')

    await click(display)

    expect(display.getAttribute('aria-expanded')).toBe('true')
    expect(rowKeys(container).slice(9)).toEqual(['showValues', 'legend', 'title', 'axisNames'])

    const toggle = must(rowOf(container, 'showValues').querySelector<HTMLButtonElement>('button[role="switch"]'))

    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(markOf(container, 'showValues')).toBe('Auto')

    await click(toggle)

    expect(readChartScope(SCOPE).user).toEqual({ showValues: true })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(markOf(container, 'showValues')).toBe('')

    // For lines, the "Axis" group has log scale and start at 0. The other groups are the same.
    await click(buttonNamed(container, '.rc-sec', 'Axis'))

    expect(rowKeys(container).slice(9)).toEqual(['logScale', 'zeroBase', 'showValues', 'legend', 'title', 'axisNames'])

    await click(display)

    expect(rowKeys(container).slice(9)).toEqual(['logScale', 'zeroBase'])
  })

  it('takes a typed title as it is typed and counts the edit once, on leaving the field', async () => {
    const { container } = await showView(ordersSource())

    await click(buttonNamed(container, '.rc-sec', 'Display'))

    const title = must(rowOf(container, 'title').querySelector<HTMLInputElement>('input.rc-input'))
    const leave = async () => {
      await act(async () => {
        title.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      })
    }

    // If the user has not written one, it is the automatically built title.
    expect(title.value).toBe('amount, by day')
    expect(markOf(container, 'title')).toBe('Auto')

    await changeValue(title, 'Rev')
    await changeValue(title, 'Revenue')

    expect(readChartScope(SCOPE).user).toEqual({ title: 'Revenue' })
    expect(title.value).toBe('Revenue')
    expect(markOf(container, 'title')).toBe('')
    expect(edits()).toEqual([])

    await leave()

    expect(edits()).toEqual([{ screen: 'firestore', setting: 'title', chart_type: 'line' }])

    // Clearing it all removes it from the layer. While typing, the field stays empty, and the automatic title returns
    // when it loses focus.
    await changeValue(title, '')

    expect(readChartScope(SCOPE).user).toEqual({})
    expect(title.value).toBe('')

    await leave()

    expect(title.value).toBe('amount, by day')
    expect(markOf(container, 'title')).toBe('Auto')

    // Leaving the field without a change is not counted.
    await leave()

    expect(edits()).toHaveLength(2)
  })

  it('marks what Gemini chose as Gemini, and what the user then chooses as neither', async () => {
    const { container } = await showView(ordersSource())

    await outside(() => {
      setChartAi(SCOPE, { patch: { type: 'bar', stack: 'stacked' }, rationale: 'Shares of each plan per day.' })
    })

    expect(pressedKinds(container)).toEqual(['Bar'])
    expect(marks(container)).toEqual({
      type: 'Gemini',
      x: 'Auto',
      timeUnit: 'Auto',
      y: 'Auto',
      agg: 'Auto',
      series: 'Auto',
      sort: 'Auto',
      top: 'Auto',
      stack: 'Gemini',
    })
    expect(must(rowOf(container, 'type').querySelector('.rc-mark')).textContent).toBe('Gemini')

    await changeValue(selectOf(container, 'stack'), 'percent')

    expect(markOf(container, 'stack')).toBe('')
    expect(markOf(container, 'type')).toBe('Gemini')

    // [Reset] empties only the user layer. What Gemini decided stays.
    await click(buttonNamed(container, '.rc-btn', 'Reset'))

    expect(markOf(container, 'stack')).toBe('Gemini')
    expect(selectOf(container, 'stack').value).toBe('stacked')
  })
})

describe('ChartView Gemini suggestion', () => {
  const ANSWER = [
    'Here is a chart:',
    '```json',
    JSON.stringify({
      candidateId: null,
      spec: {
        type: 'bar',
        x: { column: 'status' },
        y: [{ column: 'amount', agg: 'sum' }],
        series: null,
        stack: 'none',
      },
      rationale: 'Totals by status.',
    }),
    '```',
  ].join('\n')

  /** Clicks [Gemini suggestion] and returns the one question that went to the console's Gemini. */
  async function ask(container: HTMLElement) {
    await click(buttonNamed(container, '.rc-btn', 'Gemini suggestion'))
    await flushAsync()

    expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1)

    const [prompt, options] = must(mocks.askConsoleGemini.mock.calls[0]) as Parameters<AskGemini>

    return { prompt, options }
  }

  function why(container: HTMLElement): { text: string; action: HTMLButtonElement } | null {
    const line = container.querySelector('.rc-why[role="status"]')

    return line === null
      ? null
      : { text: must(line.querySelector('p')).textContent ?? '', action: must(line.querySelector('button.rc-link')) }
  }

  it('asks the console Gemini and waits on a line that can stop it', async () => {
    const { container } = await showView(ordersSource())
    const button = buttonNamed(container, '.rc-btn', 'Gemini suggestion')

    expect(why(container)).toBeNull()

    const { prompt, options } = await ask(container)

    // The question contains the column profiles and no values (the shape of the question belongs to gemini.ts).
    expect(prompt).toContain('- amount | number | measure | 6 | 6 | 0%')
    expect(prompt).not.toContain('paid')
    expect(button.disabled).toBe(true)
    expect(must(why(container)).text).toBe('Waiting for Gemini…')
    expect(must(why(container)).action.textContent).toBe('Stop')

    await click(must(why(container)).action)

    expect(options.signal.aborted).toBe(true)
    expect(why(container)).toBeNull()
    expect(button.disabled).toBe(false)
    expect(readChartScope(SCOPE).ai).toBeNull()
  })

  it('draws a readable answer as the Gemini layer, with its reason and a way back', async () => {
    const { container } = await showView(ordersSource())
    const { options } = await ask(container)

    await act(async () => {
      options.onPhase({ phase: 'answered', text: ANSWER })
    })

    expect(readChartScope(SCOPE).ai).toEqual({
      patch: {
        type: 'bar',
        'x.column': 'status',
        y: ['amount'],
        'y.agg': ['sum'],
        'series.column': null,
        stack: 'none',
      },
      rationale: 'Totals by status.',
    })
    expect(readChartScope(SCOPE).user).toEqual({})
    expect(pressedKinds(container)).toEqual(['Bar'])
    expect(selectOf(container, 'x').value).toBe('status')
    expect(markOf(container, 'x')).toBe('Gemini')
    expect(markOf(container, 'sort')).toBe('Auto')
    expect(must(why(container)).text).toBe('Totals by status.')
    expect(must(why(container)).action.textContent).toBe('Undo')
    // What Gemini chose is not the user's choice, so [Reset] stays disabled.
    expect(buttonNamed(container, '.rc-btn', 'Reset').disabled).toBe(true)

    await click(must(why(container)).action)

    expect(readChartScope(SCOPE).ai).toBeNull()
    expect(why(container)).toBeNull()
    expect(pressedKinds(container)).toEqual(['Line'])
  })

  it('keeps an answer as a chip when the settings changed while it waited', async () => {
    const { container } = await showView(ordersSource())
    const { options } = await ask(container)

    await click(buttonNamed(container, '.rc-kind', 'Area'))
    await act(async () => {
      options.onPhase({ phase: 'answered', text: ANSWER })
    })

    // It does not overwrite what the user has just chosen.
    expect(readChartScope(SCOPE).ai).toBeNull()
    expect(pressedKinds(container)).toEqual(['Area'])
    expect(chips(container)[0]).toBe('Gemini suggestion')
    expect(must(container.querySelector('.rc-alts .rc-chip')).getAttribute('title')).toBe('Totals by status.')

    await click(must(container.querySelector('.rc-alts .rc-chip')))

    expect(readChartScope(SCOPE).ai?.rationale).toBe('Totals by status.')
    expect(chips(container)).not.toContain('Gemini suggestion')
    // The type chosen by the user is locked, and the rest of Gemini's settings go on top of it.
    expect(pressedKinds(container)).toEqual(['Area'])
    expect(selectOf(container, 'x').value).toBe('status')
  })
})

describe('ChartView cut values', () => {
  const DATABASE = 'projects/demo/databases/enterprise'

  /** The shape of a string truncated by the console: the first 500 characters + `...` (pipelineCells.ts). */
  function cutText(head: string): string {
    return `${head.padEnd(500, 'x')}...`
  }

  function note(id: string, status: string, amount: number, cut = 0): PipelineResult {
    return {
      name: `${DATABASE}/documents/notes/${id}`,
      fields: { status: { stringValue: status }, amount: { integerValue: String(amount) } },
      ...(cut > 0 ? { cut } : {}),
    }
  }

  /** One query editor run. Two of its results (positions 0 and 2) have a truncated `status`. */
  function notesSource(): { run: PipelineRun; source: ChartSource; model: ReturnType<typeof vi.fn<() => ChartModel>> } {
    const results = [
      note('a', cutText('a'), 1, 1),
      note('b', 'open', 2),
      note('c', cutText('c'), 3, 1),
      note('d', 'open', 4),
      note('e', 'paid', 5),
      note('f', 'paid', 6),
    ]
    const run: PipelineRun = {
      database: DATABASE,
      ok: true,
      isMongo: false,
      stages: ['collection'],
      results,
      chunkSizes: [results.length],
      isFromCells: true,
      cutValues: 2,
      storedFields: 'all',
    }
    const built = modelOf(chartInput(must(rowsOfPipelineRun(run))))
    const model = vi.fn(() => built)

    return {
      run,
      model,
      source: {
        surface: 'pipeline',
        screen: 'firestore_editor',
        scope: EDITOR_SCOPE,
        runKey: `${EDITOR_SCOPE}#1`,
        version: 0,
        isRealtime: false,
        arrivedAt: ARRIVED_AT,
        rowCount: results.length,
        pipelineRun: run,
        model,
      },
    }
  }

  /** A chart that groups by the text of `status` as it is, so it uses cut values. */
  function drawByStatus(): void {
    patchChartUser(EDITOR_SCOPE, { type: 'bar', 'x.column': 'status', y: [null], 'series.column': null })
  }

  function signInConsole(): void {
    const meta = document.createElement('meta')

    meta.name = 'fbc-profile-acct'
    meta.content = ACCOUNT
    document.head.append(meta)
  }

  function grantIdentity(): void {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
      version: '2.0.5',
      permissions: ['storage', 'identity'],
    } as ReturnType<typeof fakeBrowser.runtime.getManifest>)
  }

  /**
   * `fillChartOriginals` requests the dialog and waits for the answer. The answers received are recorded in `answers`.
   */
  function askThroughDialog(access: 'ready' | 'permission'): (CutAnswer | null)[] {
    const answers: (CutAnswer | null)[] = []

    mocks.fillChartOriginals.mockImplementation((async ({ ask }) => {
      answers.push(await ask({ values: 2, documents: 2, access }))

      return false
    }) satisfies Fill)

    return answers
  }

  function dialogOf(container: HTMLElement): HTMLDialogElement {
    return must(container.querySelector<HTMLDialogElement>('dialog.cut-values'))
  }

  it('asks to fill the cut values the drawn chart uses, through the dialog with the chart copy', async () => {
    const answers = askThroughDialog('ready')
    const { run, source } = notesSource()

    grantIdentity()
    signInConsole()
    await givenPlan('free')
    drawByStatus()

    const { container } = await showView(source)

    await flushAsync()

    expect(mocks.fillChartOriginals).toHaveBeenCalledTimes(1)

    const [asked] = must(mocks.fillChartOriginals.mock.calls[0]) as Parameters<Fill>

    expect(asked.run).toBe(run)
    // Positions of the results with cut values, and how many each has.
    expect([...asked.use]).toEqual([
      [0, 1],
      [2, 1],
    ])

    const dialog = dialogOf(container)

    expect(dialog.open).toBe(true)
    expect(must(dialog.querySelector('.doc-edit-title')).textContent).toBe('2 cut values')
    expect(must(dialog.querySelector('.doc-edit-foot .primary')).textContent).toBe('Chart with originals')
    expect(must(dialog.querySelector<HTMLButtonElement>('.doc-edit-foot .primary')).disabled).toBe(false)
    expect(must(dialog.querySelector('.doc-edit-foot .secondary')).textContent).toBe('Chart as is')
    expect(answers).toEqual([])

    await click(must(dialog.querySelector('.doc-edit-foot .primary')))
    await flushAsync()

    expect(answers).toEqual([{ choice: 'originals', remember: false }])
    expect(dialog.open).toBe(false)
    expect(dialog.querySelector('.doc-edit-shell')).toBeNull()
  })

  it('offers to allow access with the chart copy when the access is missing', async () => {
    const answers = askThroughDialog('permission')
    const { source } = notesSource()

    grantIdentity()
    signInConsole()
    await givenPlan('free', () => ({ data: { available: true, connections: [] } }))
    drawByStatus()

    const { container } = await showView(source)

    await flushAsync()

    const dialog = dialogOf(container)

    expect(dialog.open).toBe(true)
    expect(texts(dialog, 'button')).toContain('Allow access and chart with originals')
    expect(must(dialog.querySelector<HTMLButtonElement>('.doc-edit-foot .primary')).disabled).toBe(true)

    await click(must(dialog.querySelector('.doc-edit-foot .secondary')))
    await flushAsync()

    expect(answers).toEqual([{ choice: 'as_is', remember: false }])
    expect(dialog.open).toBe(false)
  })

  it('takes the dialog down with no answer when the view goes away', async () => {
    const answers = askThroughDialog('ready')
    const { source } = notesSource()

    grantIdentity()
    signInConsole()
    await givenPlan('free')
    drawByStatus()

    const mounted = await showView(source)

    await flushAsync()

    expect(dialogOf(mounted.container).open).toBe(true)
    expect(answers).toEqual([])

    await mounted.unmount()
    await flushAsync()

    // Nothing was decided (it is not a cancellation either).
    expect(answers).toEqual([null])
    expect(mocks.fillChartOriginals).toHaveBeenCalledTimes(1)
  })

  it('reads the table model again once originals were filled in', async () => {
    const { source, model } = notesSource()

    mocks.fillChartOriginals.mockResolvedValue(true)
    await givenPlan('free')
    drawByStatus()

    const { container } = await showView(source)

    await flushAsync()

    const shown = must(shownChartSource())

    // The same run in a new object: the chart area reads the table model again.
    expect(shown).not.toBe(source)
    expect(shown.runKey).toBe(source.runKey)
    expect(model.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(mocks.fillChartOriginals).toHaveBeenCalledTimes(1)
    expect(dialogOf(container).open).toBe(false)
    expect(pressedKinds(container)).toEqual(['Bar'])
  })

  it('does not ask when the drawn chart uses no cut value', async () => {
    const { source } = notesSource()

    await givenPlan('free')
    // A number that sums one column: no column is grouped by its text.
    patchChartUser(EDITOR_SCOPE, { type: 'kpi', y: ['amount'] })

    const { container } = await showView(source)

    await flushAsync()

    expect(pressedKinds(container)).toEqual(['Number'])
    expect(mocks.fillChartOriginals).not.toHaveBeenCalled()

    // Switching to a chart that uses cut values calls it then.
    await outside(() => {
      drawByStatus()
    })
    await flushAsync()

    expect(mocks.fillChartOriginals).toHaveBeenCalledTimes(1)
  })

  it('does not ask for a query builder run, nor before the project is known to have all features', async () => {
    const { source } = notesSource()

    drawByStatus()

    // The verdict is not known yet (still being read), so the path that reads with Google permission is not taken.
    const unknown = await showView(source)

    await flushAsync()

    expect(mocks.fillChartOriginals).not.toHaveBeenCalled()

    await unknown.unmount()
    await givenPlan('free')
    patchChartUser(SCOPE, { type: 'bar', 'x.column': 'status', y: [null], 'series.column': null })

    // Query builder results have no cut values (there is no run record).
    const builder = await showView({
      ...source,
      surface: 'query-builder',
      screen: 'firestore',
      scope: SCOPE,
      runKey: `${SCOPE}#1`,
      pipelineRun: null,
    })

    await flushAsync()

    expect(pressedKinds(builder.container)).toEqual(['Bar'])
    expect(mocks.fillChartOriginals).not.toHaveBeenCalled()
  })

  it('is left alone in a blocked project', async () => {
    const { source } = notesSource()

    await givenPlan('locked')
    drawByStatus()

    await showView(source)
    await flushAsync()

    expect(mocks.fillChartOriginals).not.toHaveBeenCalled()
  })
})
