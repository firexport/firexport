/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { checkAndRenderFirestoreChart, resetChartGate } from '../entrypoints/app.content/firestore/chart/gate'
import { resetChartGemini } from '../entrypoints/app.content/firestore/chart/gemini'
import {
  jsQueryChartSource,
  readExpectedChartScope,
  resetShownChartSource,
  showChartSource,
  shownChartSource,
} from '../entrypoints/app.content/firestore/chart/source'
import type { ConsoleChartSurface } from '../entrypoints/app.content/firestore/chart/source'
import {
  patchChartUser,
  readChartScope,
  resetChartState,
  setChartView,
} from '../entrypoints/app.content/firestore/chart/state'
import { resetChartTrack } from '../entrypoints/app.content/firestore/chart/track'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { noteQueryRun, readLatestQueryRun, resetQueryRun } from '../entrypoints/app.content/firestore/queryRun'
import { REDRAW_MS, noteRealtimeFrames, resetRealtimeRuns } from '../entrypoints/app.content/firestore/realtimeRun'
import {
  currentProjectPlan,
  resetProjectPlanForTest,
  startProjectPlan,
} from '../entrypoints/app.content/plan/projectPlan'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { GOOGLE_FREE_PROJECT_KEY } from '../utils/googleProject'
import { resetNewsStateForTest } from '../utils/newsStore'
import { chartValue } from './helpers/chartRows'
import { stubImportBackground } from './helpers/importDialog'

// **This is a regression test** of the gate that attaches the chart of query results (2026-12-15,
// `checkAndRenderFirestoreChart` in firestore/chart/gate.tsx), and the spec of the new feature. It is based on what was
// measured that day in the real console (header comment of the gate: the result cards of the query builder and of the
// Enterprise query editor have the same shape). What it protects:
//  - 2026-12-15: the chart button is shown only when there is a run record of the same run as the one on screen, right
//    after our Export in the header row of the result (after the title if there is no Export). When the record arrives
//    it appears on the spot, without a timer. It is shown even with 0 results (disabled), and the host stays the same
//    through a rerun (only the run in the store changes).
//  - 2026-12-15: the chart area is shown at the end of the result header (below the header row) when the view of that
//    scope is the chart, and during that time `data-firexport-chart` is set on the body. The table and the paginator
//    stay in the DOM and are hidden by clipping (not with `display`, which would change the text Export reads). The
//    view is kept per scope.
//  - 2026-12-15: every time a new result is shown as a chart, the Gemini store is told once (`renewChartGemini`). The
//    table model is built only in a scope in the chart view (source.ts "The table model once per run": in the table
//    view it is not built even when a result arrives). When the console redraws the card, the hosts and the observer
//    move to the new card.
//  - 2026-12-15: while loading (`fire-spinner` in the body) the button stays and only the chart area is removed. Once
//    the result is shown, the chart comes back within that same task. If the record of that run is not there yet, it
//    waits up to 200ms: the button stays as it was whatever the view (fixed the same day: after changing and running
//    the query in the table view, the button was removed and attached again), and in a scope in the chart view the
//    table is kept hidden too (it does not flash). When the record arrives the chart is shown at once; if it does not,
//    the button is removed and the table is shown. In a blocked project the table is not hidden. It does not wait for a
//    count or an empty result (for a 'Real-time results' run it waits for the first version of that run).
//  - 2026-12-15: a 'Real-time results' run of the query builder (one tab, and a paginator is present) is shown from the
//    Listen record of that run (realtimeRun.ts). The record of the earlier 'Results only' run is not read and is
//    discarded after two ticks. When the result changes, the host is not attached again; it redraws with a new version
//    of the same run (aligning the settings and telling Gemini happen once per run; running again makes a new run).
//    Even when the target is removed (the run mode was switched to 'Results only'), the last version stays.
//  - 2026-12-15: cases with no chart: no record / the record of another query, a failed run, a count, a 'Real-time
//    results' run with no record of that run, a 'Real-time results' run whose result count differs from the table, a
//    project blocked by the plan (only the button is shown), the 'Query explain' tab (attached again to the new header
//    on return), the editor before a run, and a screen where the record has results but the console draws "no results".
//  - 2026-12-15: on leaving the data tab (whether the gate is called, a tick notices, or the context dies) both hosts
//    and the body's attribute are removed and the React roots are unmounted. After the context dies, nothing is
//    attached again even if the run record, the view or the plan changes (fixed the same day: the button of an orphaned
//    content script came back to life).
//
// The structure follows test/checkAndRenderQueryExplain.gate.test.ts (a fake `createShadowRootUi`, `happyDOM.setURL`,
// fake timers, and observer callbacks checked by flushing only microtasks). Differences:
//  - The fake UI copies WXT's own as it is (node_modules/wxt/dist/utils/content-script-ui/shadow-root.mjs ·
//    shared.mjs): it inserts the host first (`append: 'after'` is
//    `anchor.parentElement.insertBefore(host, anchor.nextElementSibling)`, `'last'` is `anchor.append(host)`) and calls
//    `onMount` after that. `mounted` is what `onMount` returns, and `remove` calls `onRemove(mounted)`, then removes
//    the host and empties it. **It draws into a real shadow root**, so that the gate's observer does not take our
//    components' rendering for a change by the console (same as in the real console).
//  - Modules are not loaded again; the `@internal` reset functions are called in `beforeEach`.
//  - The button and the chart area are the real components (ChartButton.tsx · ChartView.tsx; their screens are covered
//    by test/chart.view.render.test.tsx). The run records (queryRun.ts · realtimeRun.ts · pipeline.ts), the view
//    (state.ts), the run on screen (source.ts) and the plan (plan/projectPlan.ts) are real too. Only analytics
//    (views.ts) is fake, and for the Gemini store the gate's calls are just recorded and passed on to the real one.
//
// **What this does not prove:** whether the real console lays out this DOM in this shape and order (the DOM below is a
// reduced model of what was measured; the empty row while loading, the table of a count result, and the empty table
// after a failed editor run were reduced without measuring their shape), whether the observer callback really runs
// before paint (whether the table never shows for even one frame), and whether the stylesheet really hides the table.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  renewChartGemini: vi.fn<(...args: unknown[]) => void>(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
  trackPageView: vi.fn(),
}))

vi.mock('../entrypoints/app.content/firestore/chart/gemini', async (importOriginal) => {
  const original = await importOriginal<typeof import('../entrypoints/app.content/firestore/chart/gemini')>()

  return {
    ...original,
    renewChartGemini: (...args: Parameters<typeof original.renewChartGemini>) => {
      mocks.renewChartGemini(...args)
      original.renewChartGemini(...args)
    },
  }
})

type Mounted = { root: Root }

type FakeUi = {
  name: string
  shadowHost: HTMLElement
  mount: Mock<() => void>
  remove: Mock<() => void>
  readonly mounted: Mounted | undefined
}

const BUTTON = 'firexport-firestore-chart-button'
const AREA = 'firexport-firestore-chart'
const HIDE_ATTR = 'data-firexport-chart'
const STYLE_ID = 'firexport-chart-style'

let uis: FakeUi[]

function calls(name: string): any[] {
  return mocks.createShadowRootUi.mock.calls.map((call) => call[1]).filter((options) => options.name === name)
}

function ui(name: string): FakeUi {
  const value = uis.find((candidate) => candidate.name === name)

  if (!value) {
    throw new Error(`no ui named ${name}`)
  }

  return value
}

/** A reduced version of WXT's shadow-root UI (see the header comment above). */
function fakeUi(options: any): FakeUi {
  const shadowHost: HTMLElement = document.createElement(options.name)
  const shadow = shadowHost.attachShadow({ mode: 'open' })
  const uiContainer = document.createElement('div')
  let mounted: Mounted | undefined

  shadow.append(uiContainer)

  const value: FakeUi = {
    name: options.name,
    shadowHost,
    mount: vi.fn(() => {
      const anchor = typeof options.anchor === 'function' ? options.anchor() : options.anchor

      if (!(anchor instanceof Element)) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append === 'after') {
        anchor.parentElement?.insertBefore(shadowHost, anchor.nextElementSibling)
      } else if (options.append === 'last') {
        anchor.append(shadowHost)
      } else {
        throw new Error(`this fake only imitates append: 'after' | 'last' (received: ${String(options.append)})`)
      }

      mounted = options.onMount(uiContainer, shadow, shadowHost)
    }),
    remove: vi.fn(() => {
      options.onRemove?.(mounted)
      shadowHost.remove()
      uiContainer.replaceChildren()
      mounted = undefined
    }),
    get mounted() {
      return mounted
    },
  }

  uis.push(value)

  return value
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(`no ${what}`)
  }

  return value
}

const PROJECT = 'https://console.firebase.google.com/project/firexport-test'
const BUILDER = `${PROJECT}/firestore/databases/-default-/data?view=query-view&scopeType=collection`
/** A query run in the query builder (limit 100). The console writes the query it ran into `query` in the URL. */
const ORDERS_RUN = `${BUILDER}&scopeName=%2Forders&query=1%7CLIM%7C3%2F100`
/** Another query on the same collection (limit 50): the scope is the same and the run key differs. */
const ORDERS_OTHER_RUN = `${BUILDER}&scopeName=%2Forders&query=1%7CLIM%7C2%2F50`
/** A count on the same collection (the `COU` clause). */
const ORDERS_COUNT = `${BUILDER}&scopeName=%2Forders&query=1%7CCOU`
const USERS_RUN = `${BUILDER}&scopeName=%2Fusers&query=1%7CLIM%7C3%2F100`
const PANEL_VIEW = `${PROJECT}/firestore/databases/-default-/data/~2Forders`
const NATIVE_EDITOR = `${PROJECT}/firestore/databases/enerprise-mode/data?view=editor-view`
// The editor URL in MongoDB compatibility mode has no view (header comment of the editor app gate).
const MONGO_EDITOR = `${PROJECT}/firestore/databases/enter-mongo/data`
const RULES = `${PROJECT}/firestore/databases/-default-/rules`
const OVERVIEW = `${PROJECT}/overview`

type Card = 'builder' | 'editor'

const CARD_SCOPE: Record<Card, string> = {
  builder: 'f7e-query-view',
  editor: 'f7e-single-panel-data-explorer',
}
/** The host of our Export in the header row. Its gates attach it right after the title. */
const EXPORT_HOST: Record<Card, string> = {
  builder: 'firexport-firestore-app',
  editor: 'firexport-firestore-pipeline-app',
}

/** Our Export to put after the title when a new header is drawn. null for none. */
let exportHost: string | null

/**
 * A result card reduced from what was measured: the tab header and an empty body (the diagram in the gate's header
 * comment). Every call makes a new card (the console redrew the card). `showResults`, `showLoading` and
 * `showExplainTab` fill the body.
 */
function resultCard(card: Card = 'builder', options: { hasExport?: boolean } = {}) {
  const scope = CARD_SCOPE[card]

  exportHost = (options.hasExport ?? true) ? EXPORT_HOST[card] : null
  document.body.innerHTML =
    `<${scope}><f7e-data-table><mat-card><mat-tab-group><mat-tab-header></mat-tab-header>` +
    '<mat-tab-body class="mat-mdc-tab-body-active"><div class="mat-mdc-tab-body-content"></div></mat-tab-body>' +
    `</mat-tab-group></mat-card></f7e-data-table></${scope}>`
}

/** The body of the results tab, the parent of the table and the paginator. */
function body(): Element {
  return must(document.querySelector('.mat-mdc-tab-body-content'), 'tab body')
}

function head(): Element | null {
  return document.querySelector('fire-canvas-bar.card-level')
}

function setTabs(count: 1 | 2) {
  must(document.querySelector('mat-tab-header'), 'tab header').innerHTML = ['결과', '쿼리 설명']
    .slice(0, count)
    .map((name) => `<div role="tab">${name}</div>`)
    .join('')
}

/**
 * Redraws what is below the header. **The body and the header stay the same elements through a rerun, while the column
 * selector, the table and the paginator are created anew on every run** (header comment of the gate). If there is no
 * header (back from the 'Query explain' tab, or drawn for the first time), it makes a new one.
 */
function redrawBelowHead(html: string) {
  if (head() === null) {
    body().innerHTML =
      '<fire-canvas-bar class="card-level"><div class="fire-canvas-bar-container"><h2 class="title">쿼리 결과</h2>' +
      (exportHost === null ? '' : `<${exportHost}></${exportHost}>`) +
      '<span class="canvas-bar-actions"></span></div></fire-canvas-bar>'
  }

  const kept = must(head(), 'head')

  for (const child of [...body().children]) {
    if (child !== kept) {
      child.remove()
    }
  }

  must(kept.querySelector('.canvas-bar-actions'), 'actions').innerHTML =
    '<fire-table-column-selector></fire-table-column-selector>'
  body().insertAdjacentHTML('beforeend', html)
}

/** The empty row in which the console says there are no results (header comment of `readResultPresence` in util.ts). */
const NO_DATA_ROW = '<tr class="mat-mdc-no-data-row cdk-no-data-row"><td>일치하는 결과 없음</td></tr>'

function tableHtml(count: number) {
  const rows =
    count === 0
      ? NO_DATA_ROW
      : Array.from(
          { length: Math.min(count, 50) },
          (_, index) => `<tr class="mat-mdc-row"><td>d${index}</td></tr>`,
        ).join('')

  return (
    '<div class="horizontal-scroll-container"><table><thead><tr><th>문서 ID</th></tr></thead>' +
    `<tbody>${rows}</tbody></table></div>`
  )
}

/**
 * The screen with a result: the table (up to 50 rows) and the paginator. There are two tabs ([Results] [Query
 * explain]); `tabs: 1` is a 'Real-time results' run of the query builder (one tab, and a paginator is present).
 * `label: null` is a paginator whose result count cannot be read.
 */
function showResults(count: number, options: { tabs?: 1 | 2; label?: string | null } = {}) {
  const label =
    options.label === undefined ? (count === 0 ? '0~0/0' : `1~${Math.min(count, 50)}/${count}`) : options.label

  setTabs(options.tabs ?? 2)
  redrawBelowHead(
    `${tableHtml(count)}<mat-paginator>${
      label === null ? '' : `<div class="mat-mdc-paginator-range-label"> ${label} </div>`
    }</mat-paginator>`,
  )
}

/**
 * The loading screen: the body is [header, table (one empty row), fire-spinner] and there is one tab (measured
 * 2026-12-15).
 */
function showLoading() {
  setTabs(1)
  redrawBelowHead(
    '<div class="horizontal-scroll-container"><table><tbody><tr class="mat-mdc-no-data-row"><td></td></tr></tbody></table></div>' +
      '<fire-spinner></fire-spinner>',
  )
}

/** Selects the 'Query explain' tab. The header goes away with the rest. */
function showExplainTab() {
  body().replaceChildren(document.createElement('f7e-data-table-explain-tab-content'))
}

function tags(parent: Element | null | undefined): string[] {
  return [...(parent?.children ?? [])].map((child) => child.tagName.toLowerCase())
}

/** What is in the header row, and in which order. */
function rowTags(): string[] {
  return tags(head()?.querySelector('.fire-canvas-bar-container'))
}

/** The children of the result header: the header row (`div`) and what is below it. */
function headTags(): string[] {
  return tags(head())
}

function isTableHidden(): boolean {
  return body().hasAttribute(HIDE_ATTR)
}

function onScreen(name: string): Element | null {
  return document.querySelector(name)
}

/** The real chart button drawn inside the button host. */
function chartButton(): HTMLButtonElement {
  return must(ui(BUTTON).shadowHost.shadowRoot?.querySelector('button'), 'chart button')
}

function press(target: Element) {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

/** The scope of that URL (exactly the key source.ts makes). */
function scopeOf(href: string, surface: ConsoleChartSurface = 'query-builder'): string {
  return must(readExpectedChartScope(surface, new URL(href)), `scope of ${href}`)
}

/** Puts in a run record for that URL, as the runQuery receiver does, with `count` documents. */
function receive(href: string, count: number) {
  noteQueryRun(
    Array.from({ length: count }, (_, index) => ({
      document: {
        name: `projects/firexport-test/databases/(default)/documents/orders/d${index}`,
        fields: {
          status: chartValue(index % 2 === 0 ? 'paid' : 'open'),
          amount: chartValue(10 * (index + 1)),
        },
        createTime: '2026-12-01T00:00:00.000000Z',
        updateTime: '2026-12-01T00:00:00.000000Z',
      },
    })),
    new URL(href),
  )
}

/**
 * One Listen response frame was received on the page of that URL (realtimeRun.ts; the elements are
 * `[number, [payload]]`).
 */
function receiveListen(href: string, ...payloads: unknown[]) {
  noteRealtimeFrames(
    [payloads.map((payload, index) => [index + 1, [payload]])],
    'projects/firexport-test/databases/(default)',
    new URL(href),
  )
}

function targetChange(type: 'ADD' | 'REMOVE', targetId: number): unknown {
  return { targetChange: { targetChangeType: type, targetIds: [targetId] } }
}

/**
 * Receives the target's result again from scratch with `count` documents, up to the point where all targets are
 * consistent: RESET · documents · CURRENT · snapshot time (the order measured 2026-12-15). The documents have the same
 * shape as in `receive`, with `amount` multiplied by `scale` (a version with changed values).
 */
function liveResults(targetId: number, count: number, scale = 1): unknown[] {
  return [
    { targetChange: { targetChangeType: 'RESET', targetIds: [targetId] } },
    ...Array.from({ length: count }, (_, index) => ({
      documentChange: {
        document: {
          name: `projects/firexport-test/databases/(default)/documents/orders/d${index}`,
          fields: {
            status: chartValue(index % 2 === 0 ? 'paid' : 'open'),
            amount: chartValue(10 * (index + 1) * scale),
          },
          createTime: '2026-12-01T00:00:00.000000Z',
          updateTime: `2026-12-0${scale}T00:00:00.000000Z`,
        },
        targetIds: [targetId],
      },
    })),
    { targetChange: { targetChangeType: 'CURRENT', targetIds: [targetId], readTime: '2026-12-15T05:03:00Z' } },
    { targetChange: { readTime: '2026-12-15T05:03:00Z' } },
  ]
}

/** Ran with 'Real-time results' at that URL: added the target and received `count` results. */
function runLive(href: string, targetId: number, count: number) {
  receiveListen(href, targetChange('ADD', targetId), ...liveResults(targetId, count))
}

/** The basis line of the chart area. */
function basisText(): string {
  return ui(AREA).shadowHost.shadowRoot?.querySelector('.rc-basis')?.textContent ?? ''
}

function fixture(name: string) {
  return readFileSync(join(process.cwd(), 'test/fixtures/stream-pipeline-rows', name), 'utf8')
}

/**
 * Puts in a raw measured response (2026-12-14; `StreamPipelineRows`, which the console sends now) as the last run of
 * that database, as the editor run receiver does. It is exactly the message the interceptor sends. Only responses
 * without cut values are used (for restoring cut values see test/chart.originals.test.ts ·
 * test/chart.view.render.test.tsx). `request: false` is a run whose request could not be read (a response with no
 * captured request).
 */
function receivePipeline(name: string, database: string, options: { status?: number; request?: boolean } = {}) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: `projects/firexport-test/databases/${database}`,
      firestorePipelineStatus: options.status ?? 200,
      firestorePipelineRequest:
        (options.request ?? true) ? JSON.parse(fixture(`${name}.request.json`)).variables.structuredPipeline : null,
      firestorePipelineText: fixture(`${name}.response.json`),
      firestorePipelineRows: true,
    },
    null as never,
  )
}

let ctx: any
/**
 * What went out through `console.log` and `console.error`: the gate logs instead of throwing. It must be empty at the
 * end.
 */
let logged: unknown[][]

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

/**
 * Moves the URL and calls the gate. The gate does not wait for its loop, so this lets the first tick run (creating the
 * UI, attaching the observer, the first check).
 */
async function visit(href: string) {
  setUrl(href)
  await checkAndRenderFirestoreChart(null, new URL(href), ctx)
  await vi.advanceTimersByTimeAsync(0)
}

async function tick(times = 1) {
  await vi.advanceTimersByTimeAsync(500 * times)
}

/** Lets the observer callbacks run, without advancing timers. */
async function microtask() {
  await Promise.resolve()
  await Promise.resolve()
}

/**
 * On the free plan with `project` as the active project. If it differs from the console's project (firexport-test),
 * this tab is in a blocked project.
 */
async function givenFreeProject(project: string) {
  await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: project })
  stubImportBackground({ getLicense: () => ({ data: null }) })
  startProjectPlan()
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(0)
}

/**
 * The query builder shows the result of `ORDERS_RUN` and has the record of that run. With `view: 'chart'` that scope is
 * already in the chart view.
 */
async function openOrders(options: { count?: number; view?: 'chart' } = {}) {
  const count = options.count ?? 3

  resultCard()
  showResults(count)
  receive(ORDERS_RUN, count)

  if (options.view === 'chart') {
    setChartView(scopeOf(ORDERS_RUN), 'chart')
  }

  await visit(ORDERS_RUN)
}

/** The Native editor shows 23 run results and has the record of that run. */
async function openEditor(options: { view?: 'chart' } = {}) {
  resultCard('editor')
  showResults(23)
  receivePipeline('native-fx-types', 'enerprise-mode')

  if (options.view === 'chart') {
    setChartView(scopeOf(NATIVE_EDITOR, 'pipeline'), 'chart')
  }

  await visit(NATIVE_EDITOR)
}

beforeEach(() => {
  vi.useFakeTimers()

  logged = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args)
  })
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args)
  })

  resetChartGate()
  resetChartState()
  resetShownChartSource()
  resetChartGemini()
  resetChartTrack()
  resetQueryRun()
  resetRealtimeRuns()
  resetPipelineRuns()
  resetProjectPlanForTest()
  resetNewsStateForTest()
  resetFeatureSwitchesForTest()

  ctx = { isInvalid: false }
  uis = []
  exportHost = EXPORT_HOST.builder
  mocks.trackUiView.mockReset()
  mocks.trackConsoleTool.mockReset()
  mocks.renewChartGemini.mockReset()
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeUi(options))
})

afterEach(async () => {
  setUrl(OVERVIEW)
  await vi.advanceTimersByTimeAsync(1_000)

  // Removes anything still attached after the stop (so that no React root carries over to the next case).
  for (const fake of uis) {
    if (fake.mounted !== undefined) {
      fake.remove()
    }
  }

  vi.useRealTimers()
  resetProjectPlanForTest()
  document.body.innerHTML = ''
  document.getElementById(STYLE_ID)?.remove()

  expect(logged).toEqual([])
})

describe('the chart button', () => {
  it('prepares both UIs on the data tab and attaches nothing while there is no run', async () => {
    resultCard()
    showResults(3)

    await visit(ORDERS_RUN)

    expect(calls(BUTTON)).toEqual([expect.objectContaining({ position: 'inline', append: 'after' })])
    expect(calls(AREA)).toEqual([expect.objectContaining({ position: 'inline', append: 'last' })])
    expect(ui(BUTTON).mount).not.toHaveBeenCalled()
    expect(ui(AREA).mount).not.toHaveBeenCalled()
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', 'span'])
    expect(shownChartSource()).toBeNull()
  })

  it('stands right after our export as soon as the run of this query is recorded', async () => {
    resultCard()
    showResults(3)
    await visit(ORDERS_RUN)

    // Neither timers nor microtasks are flushed: it appears on the spot when the record arrives.
    receive(ORDERS_RUN, 3)

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(shownChartSource()).toMatchObject({ surface: 'query-builder', screen: 'firestore', rowCount: 3 })
    // It is already drawn when attached (the run on screen is written first, and the drawing is synchronous).
    expect(chartButton().getAttribute('aria-pressed')).toBe('false')
    expect(chartButton().disabled).toBe(false)
  })

  it('uses a record that was already there on the first pass', async () => {
    await openOrders()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)
  })

  it('tries again on the next call when making the UIs failed', async () => {
    mocks.createShadowRootUi.mockRejectedValueOnce(new Error('could not load the stylesheet'))

    await openOrders()

    // It logs instead of throwing, and that loop stops.
    expect(onScreen(BUTTON)).toBeNull()
    expect(logged).toEqual([[new Error('could not load the stylesheet')]])
    logged = []

    await visit(ORDERS_RUN)

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
  })

  it('stands right after the title when our export is not there', async () => {
    resultCard('builder', { hasExport: false })
    showResults(3)
    receive(ORDERS_RUN, 3)

    await visit(ORDERS_RUN)

    expect(rowTags()).toEqual(['h2', BUTTON, 'span'])
  })

  it.each([
    { mode: 'Native', href: NATIVE_EDITOR, database: 'enerprise-mode', run: 'native-fx-types', count: 23 },
    { mode: 'MongoDB compatible', href: MONGO_EDITOR, database: 'enter-mongo', run: 'mongo-fx-bson', count: 1 },
  ])('stands right after our export in the query editor — $mode', async ({ mode, href, database, run, count }) => {
    resultCard('editor')
    showResults(count)
    await visit(href)

    expect(onScreen(BUTTON)).toBeNull()

    receivePipeline(run, database)

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-pipeline-app', BUTTON, 'span'])
    expect(shownChartSource()).toMatchObject({
      surface: 'pipeline',
      screen: mode === 'Native' ? 'firestore_editor' : 'firestore_mongo',
      rowCount: count,
    })
  })

  it('goes by the card on screen, not by the URL', async () => {
    // When switching from the Standard query builder to an Enterprise database, the URL stays that of the query builder
    // while the screen is the editor (header comment of the editor app gate).
    const carried = `${PROJECT}/firestore/databases/enerprise-mode/data?view=query-view&scopeType=collection&scopeName=%2Forders&query=1%7CLIM%7C3%2F100`

    resultCard('editor')
    showResults(23)
    receive(carried, 23)

    await visit(carried)

    expect(onScreen(BUTTON)).toBeNull()

    receivePipeline('native-fx-types', 'enerprise-mode')

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-pipeline-app', BUTTON, 'span'])
    expect(must(shownChartSource(), 'shown run').surface).toBe('pipeline')
  })

  it('stands switched off for a result with no rows, and no chart stands even in the chart view', async () => {
    setChartView(scopeOf(ORDERS_RUN), 'chart')

    await openOrders({ count: 0 })

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(chartButton().disabled).toBe(true)
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('keeps its host when the same query runs again — only the shown run changes', async () => {
    await openOrders()
    const host = onScreen(BUTTON)
    const first = must(shownChartSource(), 'shown run').runKey

    receive(ORDERS_RUN, 3)

    expect(must(shownChartSource(), 'shown run').runKey).not.toBe(first)
    expect(onScreen(BUTTON)).toBe(host)
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)
    expect(ui(BUTTON).remove).not.toHaveBeenCalled()
  })
})

describe('the chart area', () => {
  /** Splits the hide rules into selectors and declarations. */
  function hideRules() {
    const text = must(document.getElementById(STYLE_ID), 'hide style').textContent ?? ''

    return [...text.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((match) => ({
      selectors: (match[1] ?? '').split(',').map((selector) => selector.trim()),
      properties: (match[2] ?? '')
        .split(';')
        .map((declaration) => declaration.split(':')[0]?.trim() ?? '')
        .filter((property) => property !== ''),
    }))
  }

  it('stands at the end of the result head and hides the table once the button is pressed', async () => {
    await openOrders()

    press(chartButton())

    // This is still inside the task of the click: neither timers nor microtasks were flushed. The chart area is drawn
    // when attached.
    expect(headTags()).toEqual(['div', AREA])
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(isTableHidden()).toBe(true)
    expect(readChartScope(scopeOf(ORDERS_RUN)).view).toBe('chart')
    expect(ui(AREA).shadowHost.shadowRoot?.querySelector('.rc')).not.toBeNull()

    // React redraws the pressed look of the button at the end of that click (a microtask).
    await microtask()

    expect(chartButton().getAttribute('aria-pressed')).toBe('true')
  })

  it('leaves the table and the paginator in the page — they are clipped, not removed from layout', async () => {
    await openOrders({ view: 'chart' })

    expect(body().querySelectorAll('table tbody tr')).toHaveLength(3)
    expect(body().querySelector('mat-paginator')).not.toBeNull()

    const [clipped, columns] = hideRules()

    expect(clipped?.selectors).toEqual([
      `[${HIDE_ATTR}] > .horizontal-scroll-container`,
      `[${HIDE_ATTR}] > mat-paginator`,
    ])
    // With `display: none` the `innerText` of the cells changes, and so would the Export file (comment on the gate's
    // `HIDE_STYLE`).
    expect(clipped?.properties).not.toContain('display')
    expect(clipped?.properties).toEqual(expect.arrayContaining(['height', 'overflow', 'clip-path']))
    expect(columns).toEqual({ selectors: [`[${HIDE_ATTR}] fire-table-column-selector`], properties: ['display'] })
  })

  it('goes away and shows the table again when the button is pressed once more', async () => {
    await openOrders()
    press(chartButton())
    await microtask()

    press(chartButton())

    expect(headTags()).toEqual(['div'])
    expect(isTableHidden()).toBe(false)
    expect(ui(AREA).mounted).toBeUndefined()
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])

    await microtask()
    press(chartButton())

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(document.querySelectorAll(`#${STYLE_ID}`)).toHaveLength(1)
  })

  it('stands with the button for a scope that is already in the chart view, settings aligned to that run', async () => {
    const scope = scopeOf(ORDERS_RUN)

    patchChartUser(scope, { 'series.column': 'region', type: 'bar' })

    await openOrders({ view: 'chart' })

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    // A setting that pointed to a field missing from this result is cleared before drawing.
    expect(readChartScope(scope)).toMatchObject({
      user: { type: 'bar' },
      dropped: [{ path: 'series.column', column: 'region' }],
      runKey: must(shownChartSource(), 'shown run').runKey,
    })
  })

  it('keeps both hosts when a new run arrives — the chart is redrawn, not attached again', async () => {
    await openOrders({ view: 'chart' })
    const hosts = [onScreen(BUTTON), onScreen(AREA)]

    receive(ORDERS_RUN, 3)

    const shown = must(shownChartSource(), 'shown run')

    expect(shown.runKey).toBe(`${scopeOf(ORDERS_RUN)}#2`)
    expect(readChartScope(scopeOf(ORDERS_RUN)).runKey).toBe(shown.runKey)
    expect([onScreen(BUTTON), onScreen(AREA)]).toEqual(hosts)
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)
    expect(ui(AREA).mount).toHaveBeenCalledTimes(1)
    expect(isTableHidden()).toBe(true)
  })

  it('follows the scope — a collection in the table view shows its table', async () => {
    await openOrders({ view: 'chart' })

    setUrl(USERS_RUN)
    receive(USERS_RUN, 3)

    expect(must(shownChartSource(), 'shown run').scope).toBe(scopeOf(USERS_RUN))
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])

    setUrl(ORDERS_RUN)
    receive(ORDERS_RUN, 3)

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
  })

  it('tells the Gemini store about every new result it charts, once', async () => {
    const scope = scopeOf(ORDERS_RUN)

    await openOrders({ view: 'chart' })
    const before = mocks.renewChartGemini.mock.calls.length

    receive(ORDERS_RUN, 3)

    expect(mocks.renewChartGemini).toHaveBeenCalledTimes(before + 1)
    expect(mocks.renewChartGemini).toHaveBeenLastCalledWith(scope, `${scope}#2`, expect.anything())

    // Ticks over the same result do not tell it again: each call removes that scope's pending question.
    await tick(2)

    expect(mocks.renewChartGemini).toHaveBeenCalledTimes(before + 1)

    // A result that arrived in the table view is reported on return to the chart.
    setChartView(scope, 'table')
    receive(ORDERS_RUN, 3)
    setChartView(scope, 'chart')

    expect(mocks.renewChartGemini).toHaveBeenCalledTimes(before + 2)
    expect(mocks.renewChartGemini).toHaveBeenLastCalledWith(scope, `${scope}#3`, expect.anything())
  })

  it('builds the chart model only when the scope is in the chart view', async () => {
    // The table model is built by reading the document's fields, so the number of reads shows whether it was built.
    let reads = 0
    const fields = Object.defineProperty({}, 'amount', {
      enumerable: true,
      get() {
        reads += 1

        return chartValue(10)
      },
    })

    const run = () =>
      noteQueryRun(
        [{ document: { name: 'projects/firexport-test/databases/(default)/documents/orders/d0', fields } }],
        new URL(ORDERS_RUN),
      )

    resultCard()
    showResults(1)
    await visit(ORDERS_RUN)

    // In the table view only the button is shown even when results arrive (or the query is run again). The table model
    // is built when the pointer enters or when in the chart view (source.ts "The table model once per run").
    run()
    run()
    await tick()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(reads).toBe(0)

    press(chartButton())

    expect(headTags()).toEqual(['div', AREA])
    expect(reads).toBeGreaterThan(0)
  })

  it('moves to a card the console drew anew', async () => {
    await openOrders({ view: 'chart' })

    resultCard()
    showResults(3)
    await tick()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    // The React roots attached to the old card were unmounted and drawn anew: one root per host.
    expect([BUTTON, AREA].map((name) => ui(name).shadowHost.shadowRoot?.querySelectorAll('#root').length)).toEqual([
      1, 1,
    ])

    // The observer moved to the new card too: it picks up changes of the new card without a timer.
    showLoading()
    await microtask()

    expect(onScreen(AREA)).toBeNull()
  })

  it('moves its observer with a record that arrives on a new card, without waiting for the round', async () => {
    await openOrders({ view: 'chart' })

    resultCard()
    showResults(3)
    receive(ORDERS_RUN, 3)
    // Removing the hosts from the old card is a change as well, so what is left in the old observer is flushed first
    // (from here on only the observer of the new card can see anything).
    await microtask()

    expect(headTags()).toEqual(['div', AREA])

    showLoading()
    await microtask()

    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('puts the mark back on its round when the console wiped it', async () => {
    await openOrders({ view: 'chart' })

    body().removeAttribute(HIDE_ATTR)
    await tick()

    expect(isTableHidden()).toBe(true)
  })
})

describe('while the console loads, and right after', () => {
  it('keeps the button and takes the chart away while the console loads', async () => {
    await openOrders({ view: 'chart' })
    const host = onScreen(BUTTON)

    showLoading()
    await microtask()

    expect(onScreen(BUTTON)).toBe(host)
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(ui(BUTTON).remove).not.toHaveBeenCalled()
    expect(onScreen(AREA)).toBeNull()
    expect(ui(AREA).mounted).toBeUndefined()
    expect(isTableHidden()).toBe(false)
  })

  it('brings the chart back in the task that draws the result when the same query ran again', async () => {
    await openOrders({ view: 'chart' })
    showLoading()
    await microtask()

    showResults(3)
    await microtask()

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)

    // The record of that run arrives a little later. The host stays the same.
    receive(ORDERS_RUN, 3)

    expect(must(shownChartSource(), 'shown run').runKey).toBe(`${scopeOf(ORDERS_RUN)}#2`)
    expect(ui(AREA).mount).toHaveBeenCalledTimes(2)
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)
  })

  it('keeps the table hidden until the record of a new query arrives, then charts it', async () => {
    await openOrders({ view: 'chart' })
    const host = onScreen(BUTTON)

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()

    // The result is shown and the record is not there yet: the table does not flash. There is no chart area yet.
    expect(isTableHidden()).toBe(true)
    expect(onScreen(AREA)).toBeNull()
    expect(onScreen(BUTTON)).toBe(host)

    await vi.advanceTimersByTimeAsync(10)
    receive(ORDERS_OTHER_RUN, 2)

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(must(shownChartSource(), 'shown run')).toMatchObject({ runKey: `${scopeOf(ORDERS_RUN)}#2`, rowCount: 2 })
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)

    // Stays the same after the waiting deadline passes.
    await vi.advanceTimersByTimeAsync(300)

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
  })

  it('shows the table again when no record arrives within 200 ms', async () => {
    await openOrders({ view: 'chart' })

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()
    await vi.advanceTimersByTimeAsync(199)

    expect(isTableHidden()).toBe(true)

    await vi.advanceTimersByTimeAsync(2)

    expect(isTableHidden()).toBe(false)
    expect(onScreen(AREA)).toBeNull()
    expect(onScreen(BUTTON)).toBeNull()
    expect(shownChartSource()).toBeNull()
  })

  // Fixed 2026-12-15: the table view did not wait, so after changing and running the query, the button was removed and
  // attached again between the result being shown and the record of that run arriving (about 2ms measured), which made
  // the button flicker. Now the button stays as it was whatever the view; the table view only differs in that the table
  // is not hidden.
  it('keeps the button and leaves the table as the console drew it while it waits in the table view', async () => {
    await openOrders()
    const host = onScreen(BUTTON)

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()

    // The result is shown and the record is not there yet.
    expect(onScreen(BUTTON)).toBe(host)
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(isTableHidden()).toBe(false)

    await vi.advanceTimersByTimeAsync(2)
    receive(ORDERS_OTHER_RUN, 2)

    expect(onScreen(BUTTON)).toBe(host)
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)
    expect(ui(BUTTON).remove).not.toHaveBeenCalled()
    expect(isTableHidden()).toBe(false)
    expect(must(shownChartSource(), 'shown run')).toMatchObject({ runKey: `${scopeOf(ORDERS_RUN)}#2`, rowCount: 2 })

    // Stays the same after the waiting deadline passes.
    await vi.advanceTimersByTimeAsync(300)

    expect(onScreen(BUTTON)).toBe(host)
  })

  it('takes the button off when no record arrives within 200 ms in the table view', async () => {
    await openOrders()

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()
    await vi.advanceTimersByTimeAsync(199)

    expect(onScreen(BUTTON)).not.toBeNull()

    await vi.advanceTimersByTimeAsync(2)

    expect(onScreen(BUTTON)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(shownChartSource()).toBeNull()
  })

  it('follows the button while it waits — the table is hidden and shown at once', async () => {
    await openOrders()

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()

    // The button belongs to the earlier run; the scope is the same because the collection is. A click puts that scope
    // in the chart view.
    press(chartButton())

    expect(isTableHidden()).toBe(true)
    expect(onScreen(AREA)).toBeNull()

    await microtask()
    press(chartButton())

    expect(isTableHidden()).toBe(false)

    await microtask()
    press(chartButton())
    receive(ORDERS_OTHER_RUN, 2)

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
  })

  it('ends the wait with the record — what comes after it is judged at once', async () => {
    await openOrders({ view: 'chart' })

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()
    await vi.advanceTimersByTimeAsync(10)
    receive(ORDERS_OTHER_RUN, 2)

    // The deadline (200ms) has not passed, yet the wait is over. The old button is not kept for the result of another
    // collection that appeared without loading.
    setUrl(USERS_RUN)
    showResults(3)
    await microtask()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('does not wait for a COUNT query — its record never comes', async () => {
    await openOrders({ view: 'chart' })

    setUrl(ORDERS_COUNT)
    showLoading()
    await microtask()
    showResults(1)
    await microtask()

    expect(isTableHidden()).toBe(false)
    expect(onScreen(AREA)).toBeNull()
    expect(onScreen(BUTTON)).toBeNull()
  })

  it('waits for the first version of a realtime run, and draws it when it comes', async () => {
    await openOrders({ view: 'chart' })

    showLoading()
    await microtask()
    showResults(3, { tabs: 1 })
    await microtask()

    // The button of the earlier 'Results only' run stays as it was and the table is kept hidden.
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(isTableHidden()).toBe(true)
    expect(onScreen(AREA)).toBeNull()

    await vi.advanceTimersByTimeAsync(10)
    runLive(ORDERS_RUN, 1004, 3)

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(shownChartSource()).toMatchObject({ isRealtime: true, runKey: `${scopeOf(ORDERS_RUN)}#live1` })
  })

  it('gives up on a realtime run whose record does not come', async () => {
    await openOrders({ view: 'chart' })

    showLoading()
    await microtask()
    showResults(3, { tabs: 1 })
    await microtask()
    await vi.advanceTimersByTimeAsync(201)

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('does not wait for an empty result', async () => {
    await openOrders({ view: 'chart' })

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(0)
    await microtask()

    expect(isTableHidden()).toBe(false)
    expect(onScreen(AREA)).toBeNull()

    receive(ORDERS_OTHER_RUN, 0)

    expect(chartButton().disabled).toBe(true)
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('keeps the button but does not hide the table in a project blocked by the plan', async () => {
    await givenFreeProject('other-project')
    await openOrders({ view: 'chart' })
    const host = onScreen(BUTTON)

    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()

    // Even in a scope in the chart view, no chart is shown in a blocked project, so there is no reason to hide the
    // table. The button stays, as in the other view.
    expect(onScreen(BUTTON)).toBe(host)
    expect(isTableHidden()).toBe(false)

    receive(ORDERS_OTHER_RUN, 2)

    expect(onScreen(BUTTON)).toBe(host)
    expect(ui(BUTTON).remove).not.toHaveBeenCalled()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('charts an editor run whose record arrived while the console was still loading', async () => {
    await openEditor({ view: 'chart' })

    showLoading()
    await microtask()
    receivePipeline('native-fx-types', 'enerprise-mode')

    // The response has arrived and the console is still drawing: the console's screen as it is.
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)

    showResults(23)
    await microtask()

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(must(shownChartSource(), 'shown run').runKey).toBe(`${scopeOf(NATIVE_EDITOR, 'pipeline')}#2`)

    await vi.advanceTimersByTimeAsync(300)

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
  })

  it('keeps the editor table hidden until the record arrives when the result has another size', async () => {
    await openEditor({ view: 'chart' })

    showLoading()
    await microtask()
    // The new result has 1 row (an aggregation). The record of the earlier run (23 rows) is not the run on screen.
    showResults(1)
    await microtask()

    expect(isTableHidden()).toBe(true)
    expect(onScreen(AREA)).toBeNull()
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-pipeline-app', BUTTON, 'span'])

    receivePipeline('native-aggregate', 'enerprise-mode')

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(must(shownChartSource(), 'shown run').rowCount).toBe(1)
  })

  it('attaches the button with the first result of the editor', async () => {
    // Before a run: the console is drawing "no results".
    resultCard('editor')
    showResults(0)
    await visit(NATIVE_EDITOR)

    expect(onScreen(BUTTON)).toBeNull()

    showLoading()
    await microtask()
    receivePipeline('native-fx-types', 'enerprise-mode')
    showResults(23)
    await microtask()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-pipeline-app', BUTTON, 'span'])
    expect(onScreen(AREA)).toBeNull()
  })
})

describe("a realtime run in the query builder ('Real-time results')", () => {
  /**
   * The query builder shows a 'Real-time results' run of `ORDERS_RUN` and has the Listen record of that run. With
   * `view: 'chart'` that scope is already in the chart view.
   */
  async function openLive(options: { view?: 'chart' } = {}) {
    resultCard()
    showResults(3, { tabs: 1 })
    runLive(ORDERS_RUN, 1004, 3)

    if (options.view === 'chart') {
      setChartView(scopeOf(ORDERS_RUN), 'chart')
    }

    await visit(ORDERS_RUN)
  }

  it('stands on the record of its Listen target — the button, and the chart with the time it was updated', async () => {
    await openLive({ view: 'chart' })

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(shownChartSource()).toMatchObject({
      isRealtime: true,
      version: 1,
      runKey: `${scopeOf(ORDERS_RUN)}#live1`,
      rowCount: 3,
    })
    expect(basisText()).toMatch(/^3 results · updated at \d/)
  })

  it('stands in the table view too — the chart is one press away', async () => {
    await openLive()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(onScreen(AREA)).toBeNull()

    press(chartButton())

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
  })

  it('draws each new version in place — no host is attached again, and the settings and Gemini stay with the run', async () => {
    await openLive({ view: 'chart' })

    const hosts = [onScreen(BUTTON), onScreen(AREA)]
    const first = must(shownChartSource(), 'shown run')

    await vi.advanceTimersByTimeAsync(REDRAW_MS)
    // The result changed: the console's table changes first and the version follows. In between, the chart keeps
    // showing the previous version.
    showResults(4, { tabs: 1 })
    await microtask()

    expect(shownChartSource()).toBe(first)
    expect(isTableHidden()).toBe(true)

    receiveListen(ORDERS_RUN, ...liveResults(1004, 4, 2))
    await microtask()

    expect(shownChartSource()).toMatchObject({ runKey: first.runKey, version: 2, rowCount: 4 })
    expect(basisText()).toMatch(/^4 results · updated at \d/)
    expect([onScreen(BUTTON), onScreen(AREA)]).toEqual(hosts)
    expect(ui(BUTTON).mount).toHaveBeenCalledTimes(1)
    expect(ui(AREA).mount).toHaveBeenCalledTimes(1)
    expect(isTableHidden()).toBe(true)
    expect(readChartScope(scopeOf(ORDERS_RUN)).runKey).toBe(first.runKey)
    expect(mocks.renewChartGemini).not.toHaveBeenCalled()
  })

  it('is a new run when the query is run again — the chart stays until its result comes, and is told once', async () => {
    await openLive({ view: 'chart' })

    receiveListen(ORDERS_RUN, targetChange('REMOVE', 1004), targetChange('ADD', 1006))

    expect(shownChartSource()).toMatchObject({ runKey: `${scopeOf(ORDERS_RUN)}#live1` })
    expect(headTags()).toEqual(['div', AREA])

    receiveListen(ORDERS_RUN, ...liveResults(1006, 3, 2))

    expect(shownChartSource()).toMatchObject({ runKey: `${scopeOf(ORDERS_RUN)}#live2`, version: 1 })
    expect(readChartScope(scopeOf(ORDERS_RUN)).runKey).toBe(`${scopeOf(ORDERS_RUN)}#live2`)
    expect(mocks.renewChartGemini).toHaveBeenCalledTimes(1)
  })

  it('keeps its last version when its target is removed — the console keeps the last result on the table', async () => {
    await openLive({ view: 'chart' })

    // Just choosing 'Results only' as the run mode makes the console remove the target (measured 2026-12-15). The card
    // stays the same.
    receiveListen(ORDERS_RUN, targetChange('REMOVE', 1004))
    await tick(2)

    expect(headTags()).toEqual(['div', AREA])
    expect(shownChartSource()).toMatchObject({ runKey: `${scopeOf(ORDERS_RUN)}#live1`, version: 1 })
  })

  it('has no button when its record does not match the number of results on the table, or is of another query', async () => {
    resultCard()
    showResults(5, { tabs: 1 })
    runLive(ORDERS_RUN, 1004, 3)
    runLive(ORDERS_OTHER_RUN, 1006, 5)

    await visit(ORDERS_RUN)

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(shownChartSource()).toBeNull()
  })
})

describe('no chart', () => {
  it.each([
    { what: 'another query of this collection', recorded: ORDERS_OTHER_RUN },
    { what: 'another collection', recorded: USERS_RUN },
  ])('for a run of $what — and the table is not hidden without a load', async ({ recorded }) => {
    resultCard()
    showResults(3)
    receive(recorded, 3)
    setChartView(scopeOf(ORDERS_RUN), 'chart')

    await visit(ORDERS_RUN)
    await tick()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(shownChartSource()).toBeNull()
  })

  it('for a COUNT query, even with the record of the query before it', async () => {
    await openOrders({ view: 'chart' })

    setUrl(ORDERS_COUNT)
    showResults(1)
    await microtask()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(shownChartSource()).toBeNull()
  })

  it.each([
    { how: 'an HTTP error', name: 'native-fx-types', options: { status: 400 } },
    { how: 'an error inside the response', name: 'native-failed', options: { request: false } },
  ])(
    'for an editor run that failed with $how — the button of the run before it comes off',
    async ({ name, options }) => {
      await openEditor({ view: 'chart' })

      showLoading()
      await microtask()
      receivePipeline(name, 'enerprise-mode', options)
      // Assumes that the console draws an empty table after a failed run (not measured).
      showResults(0)
      await microtask()

      expect(onScreen(BUTTON)).toBeNull()
      expect(onScreen(AREA)).toBeNull()
      expect(isTableHidden()).toBe(false)
      expect(shownChartSource()).toBeNull()
    },
  )

  it('for the editor before any run', async () => {
    resultCard('editor')
    showResults(0)
    setChartView(scopeOf(NATIVE_EDITOR, 'pipeline'), 'chart')

    await visit(NATIVE_EDITOR)
    await tick()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('for a record with rows while the console draws no results', async () => {
    // An empty table whose result count cannot be read: there is nothing to compare with the result count of the
    // record.
    resultCard()
    showResults(0, { label: null })
    receive(ORDERS_RUN, 3)
    setChartView(scopeOf(ORDERS_RUN), 'chart')

    await visit(ORDERS_RUN)

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('for a realtime run with no record of its own — the record of the run before it is not read, and is dropped after two rounds', async () => {
    await openOrders({ view: 'chart' })

    // A 'Real-time results' run: there is only one tab, and a paginator is present. That run has no Listen record, and
    // the record of the earlier 'Results only' run is still there under the same URL key.
    showResults(3, { tabs: 1 })
    await microtask()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(readLatestQueryRun()).not.toBeNull()

    await tick()

    expect(readLatestQueryRun()).not.toBeNull()

    await tick()

    expect(readLatestQueryRun()).toBeNull()

    // The record was discarded, so even when the screen goes back to the shape of a 'Results only' run, the chart of
    // the old result is not shown.
    showResults(3)
    await microtask()

    expect(onScreen(BUTTON)).toBeNull()
  })

  it('keeps the record when the realtime look does not last two rounds in a row', async () => {
    await openOrders()

    showResults(3, { tabs: 1 })
    await microtask()
    await tick()
    showResults(3)
    await microtask()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])

    await tick()
    showResults(3, { tabs: 1 })
    await microtask()
    await tick()

    expect(readLatestQueryRun()).not.toBeNull()
  })

  it('does not take a long load for a realtime run — the tab is single but there is no paginator', async () => {
    await openOrders()

    showLoading()
    await microtask()
    await tick(3)

    expect(readLatestQueryRun()).not.toBeNull()
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
  })

  it('does not take the editor for a realtime run', async () => {
    resultCard('editor')
    showResults(23, { tabs: 1 })
    receivePipeline('native-fx-types', 'enerprise-mode')

    await visit(NATIVE_EDITOR)
    await tick(2)

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-pipeline-app', BUTTON, 'span'])
  })

  it('in a project blocked by the plan — the button stands, and the chart comes when the plan opens', async () => {
    await givenFreeProject('other-project')

    await openOrders({ view: 'chart' })

    expect(currentProjectPlan().access).toBe('locked')
    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(chartButton().getAttribute('aria-pressed')).toBe('false')
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)

    // This project became the active project (changed in another tab or the popup).
    await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: 'firexport-test' })

    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
  })

  it('on the explain tab — both come back in the new head when the results tab returns', async () => {
    await openOrders({ view: 'chart' })

    showExplainTab()
    await microtask()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(ui(BUTTON).mounted).toBeUndefined()
    expect(ui(AREA).mounted).toBeUndefined()
    expect(shownChartSource()).toBeNull()

    showResults(3)
    await microtask()

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(chartButton().getAttribute('aria-pressed')).toBe('true')
  })
})

describe('leaving the data tab', () => {
  it('does nothing on a page that is not the data tab', async () => {
    resultCard()
    showResults(3)
    receive(ORDERS_RUN, 3)

    await visit(RULES)
    await tick()

    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
    expect(onScreen(BUTTON)).toBeNull()
  })

  it('removes both hosts, shows the table and takes the React roots down', async () => {
    await openOrders({ view: 'chart' })
    const table = body()
    const unmounts = [BUTTON, AREA].map((name) => vi.spyOn(must(ui(name).mounted, name).root, 'unmount'))

    await visit(RULES)

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(table.hasAttribute(HIDE_ATTR)).toBe(false)
    expect(shownChartSource()).toBeNull()
    expect(unmounts.map((unmount) => unmount.mock.calls.length)).toEqual([1, 1])
    // The tab remembers the view: on return it is the chart.
    expect(readChartScope(scopeOf(ORDERS_RUN)).view).toBe('chart')
  })

  it('stays away when a late record arrives after the page changed', async () => {
    await openEditor({ view: 'chart' })
    await visit(`${PROJECT}/firestore/databases/enerprise-mode/indexes`)

    // The console has not removed the old card yet, and the editor's record matches by database alone. Even so, this is
    // not the data tab.
    receivePipeline('native-fx-types', 'enerprise-mode')

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(body().hasAttribute(HIDE_ATTR)).toBe(false)
    expect(shownChartSource()).toBeNull()
  })

  it('shows the table again when the page changes while it waits for a record', async () => {
    await openOrders({ view: 'chart' })
    setUrl(ORDERS_OTHER_RUN)
    showLoading()
    await microtask()
    showResults(2)
    await microtask()
    const table = body()

    expect(table.hasAttribute(HIDE_ATTR)).toBe(true)

    await visit(RULES)

    expect(table.hasAttribute(HIDE_ATTR)).toBe(false)
    expect(onScreen(BUTTON)).toBeNull()

    // Stays the same after the waiting deadline passes.
    await vi.advanceTimersByTimeAsync(300)

    expect(table.hasAttribute(HIDE_ATTR)).toBe(false)
    expect(onScreen(BUTTON)).toBeNull()
  })

  it('comes back with the UIs it already made', async () => {
    await openOrders({ view: 'chart' })
    await visit(RULES)
    await tick()

    await visit(ORDERS_RUN)

    expect(rowTags()).toEqual(['h2', 'firexport-firestore-app', BUTTON, 'span'])
    expect(headTags()).toEqual(['div', AREA])
    expect(isTableHidden()).toBe(true)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
  })

  it('notices on its own round when the gate is not called', async () => {
    await openOrders({ view: 'chart' })

    setUrl(OVERVIEW)
    await tick()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('stops when the content script context is invalidated', async () => {
    await openOrders({ view: 'chart' })

    ctx.isInvalid = true
    await tick()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
    expect(shownChartSource()).toBeNull()
  })

  // Fixed 2026-12-15: even after the gate stopped because the context died, the button was attached again when a run
  // record arrived (and the observer was attached again too). `resync` is never unsubscribed from the stores: after
  // leaving the data tab the URL blocks it, but after the context died nothing did. A content script orphaned by an
  // extension update keeps receiving the page's `message` events (the receiver in index.ts is a
  // `window.addEventListener`), so on the next run the old script's button came back to life (one more next to the new
  // script's button).
  it('stays stopped after the context is invalidated — a record, the view or the plan does not bring it back', async () => {
    await givenFreeProject('other-project')
    await openOrders({ view: 'chart' })
    ctx.isInvalid = true
    await tick()

    receive(ORDERS_RUN, 3)

    expect(onScreen(BUTTON)).toBeNull()
    expect(shownChartSource()).toBeNull()

    setChartView(scopeOf(ORDERS_RUN), 'table')
    setChartView(scopeOf(ORDERS_RUN), 'chart')
    await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: 'firexport-test' })

    expect(currentProjectPlan().access).toBe('free')
    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()

    // The observer was not attached again either: nothing changes when the console redraws the result, or when the gate
    // is called again with the dead context.
    showResults(3)
    await microtask()
    await visit(ORDERS_RUN)
    await tick()

    expect(onScreen(BUTTON)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('leaves a record alone once the context is invalidated, before its round notices', async () => {
    await openOrders({ view: 'chart' })
    const shown = must(shownChartSource(), 'shown run').runKey

    ctx.isInvalid = true
    receive(ORDERS_RUN, 3)

    // It did not check again: the run on screen is the same. Removing is the tick's job.
    expect(must(shownChartSource(), 'shown run').runKey).toBe(shown)

    await tick()

    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })

  it('takes the roots down when the console swaps the result card for the panel view', async () => {
    await openOrders({ view: 'chart' })

    setUrl(PANEL_VIEW)
    document.body.innerHTML = '<f7e-multiple-panel-data-viewer></f7e-multiple-panel-data-viewer>'
    await tick()

    expect(ui(BUTTON).mounted).toBeUndefined()
    expect(ui(AREA).mounted).toBeUndefined()
    expect(shownChartSource()).toBeNull()
  })

  it('runs one loop however many times the gate is called', async () => {
    await openOrders()
    const timers = vi.getTimerCount()

    await visit(ORDERS_RUN)
    await visit(ORDERS_RUN)

    expect(vi.getTimerCount()).toBe(timers)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
  })
})

describe('the script screen', () => {
  // 2026-12-16: on the Script screen (`?view=script`) the console empties the data area, so this gate cannot find a
  // result card. The run shown by that screen is cleared by that screen (jsQuery/chart.ts). If the gate cleared it,
  // that screen's chart button would disappear on every tick.
  it('leaves the run the script screen showed', async () => {
    const source = jsQueryChartSource({
      database: 'projects/firexport-test/databases/(default)',
      runId: 1,
      arrivedAt: 0,
      rowCount: 2,
      table: () => ({ rows: [], columns: [], isDocuments: true, collection: null }),
    })

    showChartSource(source)

    await visit(`${PROJECT}/firestore/databases/-default-/data?view=script`)
    await tick(2)

    expect(shownChartSource()).toBe(source)
    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()

    await visit(RULES)

    expect(shownChartSource()).toBe(source)
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  it('removes the button and the area and restores the table when turned off in the chart view, without waiting, and returns to the chart when turned on', async () => {
    await startFeatureSwitches()
    await openOrders({ view: 'chart' })
    expect(onScreen(BUTTON)).not.toBeNull()
    expect(onScreen(AREA)).not.toBeNull()
    expect(isTableHidden()).toBe(true)

    await setFeatureOn('firestore/query/result-chart', false)
    expect(onScreen(BUTTON)).toBeNull()
    expect(onScreen(AREA)).toBeNull()
    expect(isTableHidden()).toBe(false)

    await tick(2)
    expect(onScreen(BUTTON)).toBeNull()

    await setFeatureOn('firestore/query/result-chart', true)
    expect(onScreen(BUTTON)).not.toBeNull()
    expect(onScreen(AREA)).not.toBeNull()
    expect(isTableHidden()).toBe(true)
    expect(logged).toEqual([])
  })

  it('does not hide the table on a rerun while turned off', async () => {
    await setFeatureOn('firestore/query/result-chart', false)
    await startFeatureSwitches()
    await openOrders({ view: 'chart' })

    showLoading()
    await microtask()
    showResults(3)
    await microtask()

    expect(onScreen(BUTTON)).toBeNull()
    expect(isTableHidden()).toBe(false)
  })
})
