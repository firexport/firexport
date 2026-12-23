/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// **This is a regression test.** The gate that attaches the summary card and the View button to the "Query explain" tab
// (checkAndRenderFirestoreQueryExplain, the thirteenth gate, 2026-10-22 and 10-23,
// docs/query-explain-visualization.md).
//
// Specific to this gate (measured, Chrome 155, Korean, dark, `firexport-test`):
//
// - The box inside the console's code block in the "Query explain" body
//   (`fire-code-block .expandable-content-container`) holds the raw text box and the copy button. The View button is
//   attached at the **end** of that box (after the copy button; style.scss places it to the left of the copy button),
//   and the summary card at the **very front** of it.
// - **View** (utils/queryExplainView.ts, this device's `storage.local`, Raw by default): with Raw there is only the
//   button, with Split the card is above the raw text, and with Visual there is only the card (the raw text box is
//   hidden). A change made in another tab is followed.
// - The result card keeps **only the body of the selected tab** in the DOM: switching tabs removes the body, and
//   selecting it again creates a new one. The result card itself (`f7e-data-table`) stays.
// - It attaches **only when the explanation on screen is the last run this tab has received**. In the query builder
//   that is decided by the `executionDuration` text, in the editor by the whole text with whitespace removed. Otherwise
//   (a COUNT run, another run) there is neither button nor card, and the console stays as it is.
// - **It attaches within the same task that creates the tab body** (so that the layout does not shift). A
//   MutationObserver on the result card decides in a microtask, and the synchronous `mount()` of a UI created in
//   advance and a `flushSync` render finish before paint. So the cases here change the body and then flush only
//   microtasks, **without advancing timers**. The 500ms pass creates the UIs, moves the observer, and picks up changes
//   that do not alter the DOM (a new run came in).
// - The scope depends on the screen: the query builder (`f7e-query-view`) uses the explanation from runQuery, the
//   Enterprise editor (`f7e-single-panel-data-explorer`) uses the last editor run of that database.
// - Gemini for query explain (2026-12-19): ✦ in front of the View button, and the host of the plain explanation box at
//   the very front of the box (even before the card). It attaches and detaches together with the View button. If
//   nothing was asked, the box is empty (asking and answering are covered by test/explainGemini.console.test.tsx).
//
// The fake createShadowRootUi follows WXT's: if `anchor` is a function it is called on mount, `append: 'first'` is
// `prepend` and `'last'` is `append`, mount calls onMount and keeps its return value as `mounted`, and remove detaches
// the host after onRemove(mounted). The same UI can be attached and detached many times. The body it was given is
// placed inside the host so that onMount renders the real components. The stores (queryExplain.ts, pipeline.ts) and the
// view (explainView.ts, on the fake browser's storage) are real.
//
// **What this does not prove:** whether the real console keeps this DOM in this shape (Tier 1 cannot see the "Query
// explain" body, because the default tab is "Results"), whether the observer callback really runs before paint, and
// whether the button sits to the left of the copy button (those were measured in the real console: design §10 and §12).

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
  trackPageView: vi.fn(),
}))

type FakeUi = {
  name: string
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  readonly mounted: unknown
}

const CARD = 'firexport-firestore-query-explain'
const VIEW = 'firexport-firestore-query-explain-view'
/**
 * The plain explanation box of Gemini for query explain (2026-12-19). It attaches together with the View button and is
 * at the very front of the box (even before the card). If nothing was asked, it is empty.
 */
const GEMINI = 'firexport-firestore-explain-gemini'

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
  const shadowHost = document.createElement(options.name)
  let mounted: unknown

  const value: FakeUi = {
    name: options.name,
    shadowHost,
    mount: vi.fn(() => {
      const anchor = typeof options.anchor === 'function' ? options.anchor() : options.anchor

      if (!(anchor instanceof Element)) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append === 'first') {
        anchor.prepend(shadowHost)
      } else if (options.append === 'last') {
        anchor.append(shadowHost)
      } else {
        throw new Error(`this fake only imitates append: 'first' | 'last' (received: ${String(options.append)})`)
      }

      const body = document.createElement('div')
      shadowHost.append(body)
      mounted = options.onMount(body)
    }),
    remove: vi.fn(() => {
      options.onRemove?.(mounted)
      shadowHost.remove()
      shadowHost.replaceChildren()
      mounted = undefined
    }),
    get mounted() {
      return mounted
    },
  }

  uis.push(value)

  return value
}

type ExplainFixture = { runs: { [name: string]: { explainMetrics: unknown } } }

const EXPLAIN = JSON.parse(
  readFileSync(join(process.cwd(), 'test/fixtures/run-query/explain.json'), 'utf8'),
) as ExplainFixture

function run(name: string) {
  const value = EXPLAIN.runs[name]

  if (!value) {
    throw new Error(`no run ${name}`)
  }

  return value
}

/** The text the console draws in that tab of the query builder: indented JSON (measured 2026-10-22). */
function consoleJson(name: string) {
  return JSON.stringify(run(name).explainMetrics, null, 2)
}

/** The measured raw response of an editor run (2026-09-24, `test/fixtures/execute-pipeline/`). */
function pipelineResponse(name: string) {
  return readFileSync(join(process.cwd(), 'test/fixtures/execute-pipeline', `${name}.response.json`), 'utf8')
}

/** The explain text of that response. */
function pipelineExplainText(name: string) {
  const chunks = JSON.parse(pipelineResponse(name)) as { explainStats?: { data?: { value?: string } } }[]

  return chunks.at(-1)?.explainStats?.data?.value ?? ''
}

let ctx: any

const PROJECT = 'https://console.firebase.google.com/project/firexport-test'
const QUERY_VIEW = `${PROJECT}/firestore/databases/-default-/data?view=query-view&scopeType=collection&scopeName=%2Fbigcoll`
const PANEL_VIEW = `${PROJECT}/firestore/databases/-default-/data/~2Fbigcoll`
const OVERVIEW = `${PROJECT}/overview`
const NATIVE_EDITOR = `${PROJECT}/firestore/databases/enerprise-mode/data?view=editor-view`
// The editor URL in MongoDB compatibility mode has no view (see the header comment of the editor app gate test).
const MONGO_EDITOR = `${PROJECT}/firestore/databases/enter-mongo/data`

/**
 * A result card reduced from what was measured. It starts on the "Results" tab. Every call gives a new card (as when
 * the console redraws the card).
 */
function resultCard(scope = 'f7e-query-view') {
  document.body.innerHTML =
    `<${scope}><f7e-data-table><mat-card><mat-tab-group><mat-tab-body><div class="mat-mdc-tab-body-content">` +
    '<h2 class="title">쿼리 결과</h2>' +
    `</div></mat-tab-body></mat-tab-group></mat-card></f7e-data-table></${scope}>`
}

function tabBody(): Element {
  const element = document.querySelector('.mat-mdc-tab-body-content')

  if (!element) {
    throw new Error('no tab body')
  }

  return element
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

/**
 * Selects the "Query explain" tab: replaces the body with that tab's. The shape of the code block is reduced from what
 * was measured on 2026-10-23 (the raw text box and the copy button inside the box). The raw text box holds both a text
 * node with the whole text joined without line breaks and an element per line (measured).
 */
function showExplainText(text: string) {
  const anchor = document.createElement('f7e-data-table-explain-tab-content')
  const lines = text
    .split('\n')
    .map((line) => `<div class="line-container">${escapeHtml(line)}</div>`)
    .join('')
  anchor.innerHTML =
    '<fire-code-block role="region"><div></div><div class="code-wrapper"><fire-expandable class="is-expanded"><div class="fire-expandable">' +
    `<div class="expandable-content-container"><div class="fire-code-block c5e-code-block">${escapeHtml(text.replace(/\n/g, ''))}${lines}</div>` +
    '<button class="copy">content_copy</button></div></div></fire-expandable></div></fire-code-block>'
  tabBody().replaceChildren(anchor)
}

function showExplain(name: string) {
  showExplainText(consoleJson(name))
}

/** Selects the "Results" tab. */
function showResults() {
  tabBody().innerHTML = '<h2 class="title">쿼리 결과</h2>'
}

function container() {
  return document.querySelector('.expandable-content-container')
}

function raw() {
  return document.querySelector<HTMLElement>('.expandable-content-container > .fire-code-block')
}

/** The children of the box inside the code block: what is there, and in which order. */
function children() {
  return [...(container()?.children ?? [])].map((child) =>
    child.tagName === 'BUTTON'
      ? 'copy'
      : child.classList.contains('fire-code-block')
        ? 'raw'
        : child.tagName.toLowerCase(),
  )
}

function card() {
  return document.querySelector(CARD)
}

/** Lets the observer callbacks run, without advancing timers. */
async function microtask() {
  await Promise.resolve()
  await Promise.resolve()
}

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const gates = await import('../entrypoints/app.content/firestore/checkAndRender')
  const store = await import('../entrypoints/app.content/firestore/queryExplain')
  const pipeline = await import('../entrypoints/app.content/firestore/pipeline')
  const view = await import('../entrypoints/app.content/firestore/explainView')

  /** Feeds response elements as the runQuery receiver does. */
  const receive = (name: string) => store.noteQueryExplain([{ readTime: '2026-10-22T05:00:00.000000Z', ...run(name) }])

  /** Stores the measured raw response as the last run of that database, as the receiver of editor runs does. */
  const receivePipeline = (name: string, database: string, status = 200) =>
    pipeline.saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: `projects/firexport-test/databases/${database}`,
        firestorePipelineStatus: status,
        // The raw request tells whether it is Mongo (the first stage is `iql`), so the measured request is included
        // too.
        firestorePipelineRequest: readFileSync(
          join(process.cwd(), 'test/fixtures/execute-pipeline', `${name}.request.json`),
          'utf8',
        ),
        firestorePipelineText: pipelineResponse(name),
      },
      null as never,
    )

  return { gate: gates.checkAndRenderFirestoreQueryExplain, receive, receivePipeline, view }
}

type Gate = Awaited<ReturnType<typeof loadIsolated>>['gate']

/**
 * Moves the URL and calls the gate. The gate does not wait for its loop, so this lets the first pass run (reading the
 * view, creating the UIs, attaching the observer).
 */
async function visit(gate: Gate, href: string) {
  setUrl(href)
  await gate(null, new URL(href), ctx)
  await vi.advanceTimersByTimeAsync(0)
}

async function tick(times = 1) {
  await vi.advanceTimersByTimeAsync(500 * times)
}

/** Sets this device's view in advance (the same as choosing it in another tab). */
async function storeView(view: 'split' | 'visual' | 'raw') {
  if (view === 'raw') {
    await fakeBrowser.storage.local.remove('queryExplainView')
  } else {
    await fakeBrowser.storage.local.set({ queryExplainView: view })
  }
}

beforeEach(() => {
  vi.useFakeTimers()

  ctx = { isInvalid: false }
  uis = []
  mocks.trackUiView.mockReset()
  mocks.trackConsoleTool.mockReset()
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeUi(options))
})

afterEach(async () => {
  setUrl(OVERVIEW)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('View: Raw by default (2026-10-23)', () => {
  it('creates the three UIs (card, button, plain explanation box) on entering the Data tab, before the tab is pressed', async () => {
    const { gate } = await loadIsolated()
    resultCard()

    await visit(gate, QUERY_VIEW)

    expect(calls(CARD)).toEqual([expect.objectContaining({ position: 'inline', append: 'first' })])
    expect(calls(VIEW)).toEqual([expect.objectContaining({ position: 'inline', append: 'last' })])
    expect(calls(GEMINI)).toEqual([expect.objectContaining({ position: 'inline', append: 'first' })])
    expect(ui(CARD).mount).not.toHaveBeenCalled()
    expect(ui(VIEW).mount).not.toHaveBeenCalled()
    expect(ui(GEMINI).mount).not.toHaveBeenCalled()
  })

  it('places ✦ before the View button, with the plain explanation box empty because nothing was asked', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()

    const head = document.querySelector(VIEW)?.querySelector('.explain-head')

    expect([...(head?.children ?? [])].map((child) => child.className)).toEqual(['qx-gem cx-gem', 'explain-view'])
    expect(head?.querySelector('.qx-gem')?.getAttribute('aria-label')).toBe('Ask Gemini')
    expect(document.querySelector(GEMINI)?.querySelector('#root')?.childElementCount).toBe(0)
  })

  it('keeps the plain explanation box at the very front when the card is attached anew after a view change', async () => {
    const { gate, receive, view } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()

    await view.chooseExplainView('split')
    await microtask()

    expect(children()).toEqual([GEMINI, CARD, 'raw', 'copy', VIEW])
  })

  it("Raw: only the button appears after the copy button, in the same task that selects 'Query explain', with no card and the raw text unchanged", async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()

    expect(children()).toEqual([GEMINI, 'raw', 'copy', VIEW])
    expect(card()).toBeNull()
    expect(raw()?.style.display).toBe('')
    // The button has been rendered (flushSync), and the current view is Raw.
    expect(document.querySelector(VIEW)?.querySelector('.explain-view-trigger')?.getAttribute('aria-label')).toBe(
      'View: Raw',
    )
    expect(mocks.trackUiView).toHaveBeenCalledWith('query_explain', { screen: 'firestore', view: 'raw' })
  })

  it('Split: the card is above the raw text (at the very front of the box), and the raw text is unchanged', async () => {
    await storeView('split')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()

    expect(children()).toEqual([GEMINI, CARD, 'raw', 'copy', VIEW])
    expect(card()?.getAttribute('data-view')).toBe('split')
    expect(raw()?.style.display).toBe('')
    expect(card()?.querySelector('.summary')?.textContent).toBe('Returned67Billed reads67Server time7 ms')
  })

  it('Visual: only the card, with the raw text box hidden in the same task (the copy button stays)', async () => {
    await storeView('visual')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()

    expect(children()).toEqual([GEMINI, CARD, 'raw', 'copy', VIEW])
    expect(card()?.getAttribute('data-view')).toBe('visual')
    expect(raw()?.style.display).toBe('none')
  })

  it('follows a choice made in this tab at once, Visual → Split → Raw, and on Raw detaches the card and restores the raw text', async () => {
    const { gate, receive, view } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()

    await view.chooseExplainView('visual')
    expect(raw()?.style.display).toBe('none')
    expect(card()).not.toBeNull()

    await view.chooseExplainView('split')
    expect(raw()?.style.display).toBe('')
    expect(card()?.getAttribute('data-view')).toBe('split')

    await view.chooseExplainView('raw')
    expect(card()).toBeNull()
    expect(children()).toEqual([GEMINI, 'raw', 'copy', VIEW])
    await expect(fakeBrowser.storage.local.get('queryExplainView')).resolves.toEqual({})
  })

  it('follows a choice made in another tab without a reload', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()

    await storeView('visual')
    await microtask()

    expect(raw()?.style.display).toBe('none')
    expect(card()).not.toBeNull()
  })

  it('does not attach again on the same screen once attached, not even on changes made by our own hosts', async () => {
    await storeView('split')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()
    await tick(4)

    expect(ui(CARD).mount).toHaveBeenCalledTimes(1)
    expect(ui(VIEW).mount).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll(CARD)).toHaveLength(1)
    expect(document.querySelectorAll(VIEW)).toHaveLength(1)
  })
})

describe('leaves the console as it is when no summary can be made', () => {
  it('shows neither button nor card when no run has been received', async () => {
    await storeView('visual')
    const { gate } = await loadIsolated()
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()
    await tick(2)

    expect(children()).toEqual(['raw', 'copy'])
    expect(raw()?.style.display).toBe('')
  })

  it('shows neither button nor card when the screen has the JSON of another run (COUNT)', async () => {
    await storeView('visual')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('count')
    await microtask()
    await tick(2)

    expect(children()).toEqual(['raw', 'copy'])
  })

  it('attaches in the task that brings in the code block when it comes late', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    tabBody().replaceChildren(document.createElement('f7e-data-table-explain-tab-content'))
    await microtask()
    expect(ui(VIEW).mount).not.toHaveBeenCalled()

    showExplain('bigcoll')
    await microtask()

    expect(ui(VIEW).mount).toHaveBeenCalledTimes(1)
  })
})

describe('when it detaches', () => {
  it("takes down the React root in the same task on switching to 'Results', and attaches to the new body with the same UI on selecting the tab again", async () => {
    await storeView('visual')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()

    showResults()
    await microtask()
    expect(ui(CARD).mounted).toBeUndefined()
    expect(ui(VIEW).mounted).toBeUndefined()

    showExplain('bigcoll')
    await microtask()
    expect(calls(CARD)).toHaveLength(1)
    expect(ui(CARD).mount).toHaveBeenCalledTimes(2)
    expect(ui(VIEW).mount).toHaveBeenCalledTimes(2)
    expect(raw()?.style.display).toBe('none')
    expect(mocks.trackUiView).toHaveBeenCalledTimes(2)
  })

  it('detaches and restores the raw text on the next pass when a new run came in but the screen still shows the old one (the DOM does not change, so the observer cannot tell)', async () => {
    await storeView('visual')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()

    receive('merge')
    await tick()

    expect(children()).toEqual(['raw', 'copy'])
    expect(raw()?.style.display).toBe('')
  })

  it('attaches with the numbers of the new run when the body of the new run is selected', async () => {
    await storeView('split')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()

    showResults()
    receive('merge')
    await microtask()
    showExplain('merge')
    await microtask()

    expect(card()?.querySelector('.summary')?.textContent).toBe('Returned1Billed reads1Server time27 ms')
  })

  it('detaches, restores the raw text, disconnects the observer and stops when the Data tab is left', async () => {
    await storeView('visual')
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()

    setUrl(OVERVIEW)
    await gate(new URL(QUERY_VIEW), new URL(OVERVIEW), ctx)
    expect(children()).toEqual(['raw', 'copy'])
    expect(raw()?.style.display).toBe('')

    // Both the observer and the passes have stopped: nothing attaches even if the same DOM comes back.
    showResults()
    showExplain('bigcoll')
    await microtask()
    await tick(2)
    expect(ui(VIEW).mount).toHaveBeenCalledTimes(1)
  })
})

describe('where it watches', () => {
  it('moves the observer on the next pass when the result card is redrawn', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    await visit(gate, QUERY_VIEW)

    resultCard()
    await tick()

    showExplain('bigcoll')
    await microtask()

    expect(ui(VIEW).mount).toHaveBeenCalledTimes(1)
  })

  it('attaches on the first pass when the body was already there before the observer was set', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()
    showExplain('bigcoll')

    await visit(gate, QUERY_VIEW)

    expect(ui(VIEW).mount).toHaveBeenCalledTimes(1)
  })

  it('creates the UIs in the Panel view too, since it is the Data tab, but does not attach without a query explain body', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    document.body.innerHTML = '<f7e-multiple-panel-data-viewer></f7e-multiple-panel-data-viewer>'

    await visit(gate, PANEL_VIEW)
    await tick(2)

    expect(calls(VIEW)).toHaveLength(1)
    expect(ui(VIEW).mount).not.toHaveBeenCalled()
  })

  it('neither creates the UIs nor watches outside the Data tab', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()

    await visit(gate, OVERVIEW)
    showExplain('bigcoll')
    await microtask()
    await tick(2)

    expect(calls(CARD)).toHaveLength(0)
    expect(calls(VIEW)).toHaveLength(0)
  })

  it('keeps one set of UIs and one loop when the URL comes once more', async () => {
    const { gate, receive } = await loadIsolated()
    receive('bigcoll')
    resultCard()

    await visit(gate, QUERY_VIEW)
    await visit(gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()
    await tick(3)

    expect(calls(VIEW)).toHaveLength(1)
    expect(ui(VIEW).mount).toHaveBeenCalledTimes(1)
  })
})

describe('Enterprise query editor: same components, different content', () => {
  it('Native: when the text on screen is the last run of that database, the button appears in the same task, and the editor card according to the view', async () => {
    await storeView('visual')
    const { gate, receivePipeline } = await loadIsolated()
    receivePipeline('native-aggregate', 'enerprise-mode')
    resultCard('f7e-single-panel-data-explorer')
    await visit(gate, NATIVE_EDITOR)

    showExplainText(pipelineExplainText('native-aggregate'))
    await microtask()

    expect(children()).toEqual([GEMINI, CARD, 'raw', 'copy', VIEW])
    expect(raw()?.style.display).toBe('none')
    expect(card()?.querySelector('.summary')?.textContent).toBe(
      'Returned2Read units1Latency9.44 msData read732 BRows scanned6',
    )
    expect(mocks.trackUiView).toHaveBeenCalledWith('query_explain', { screen: 'firestore_editor', view: 'visual' })
  })

  it('MongoDB-compatible: attaches even though the URL has no view, and the screen is firestore_mongo', async () => {
    const { gate, receivePipeline } = await loadIsolated()
    receivePipeline('mongo-fx-bson', 'enter-mongo')
    resultCard('f7e-single-panel-data-explorer')
    await visit(gate, MONGO_EDITOR)

    showExplainText(pipelineExplainText('mongo-fx-bson'))
    await microtask()

    expect(children()).toEqual([GEMINI, 'raw', 'copy', VIEW])
    expect(mocks.trackUiView).toHaveBeenCalledWith('query_explain', { screen: 'firestore_mongo', view: 'raw' })
  })

  it('does not attach when the text on screen is another run, a run of another database, or a failed run', async () => {
    const { gate, receivePipeline } = await loadIsolated()
    resultCard('f7e-single-panel-data-explorer')
    await visit(gate, NATIVE_EDITOR)

    receivePipeline('native-aggregate', 'enerprise-mode')
    showExplainText(pipelineExplainText('native-fx-types'))
    await microtask()

    receivePipeline('native-fx-types', 'enter-mongo')
    showResults()
    showExplainText(pipelineExplainText('native-fx-types'))
    await microtask()

    receivePipeline('native-aggregate', 'enerprise-mode', 400)
    showResults()
    showExplainText(pipelineExplainText('native-aggregate'))
    await microtask()
    await tick(2)

    expect(ui(VIEW).mount).not.toHaveBeenCalled()
  })

  it('does not attach a query builder run (runQuery) to the editor screen, nor an editor run to the query builder screen', async () => {
    const { gate, receive, receivePipeline } = await loadIsolated()
    receive('bigcoll')
    receivePipeline('native-aggregate', '-default-')
    resultCard('f7e-single-panel-data-explorer')
    await visit(gate, QUERY_VIEW)

    showExplain('bigcoll')
    await microtask()

    resultCard()
    await tick()
    showExplainText(pipelineExplainText('native-aggregate'))
    await microtask()
    await tick(2)

    expect(ui(VIEW).mount).not.toHaveBeenCalled()
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  const head = () => [...(document.querySelector(VIEW)?.querySelector('.explain-head')?.children ?? [])]
  const classes = () => head().map((child) => child.className)

  async function openVisual() {
    await storeView('visual')
    const loaded = await loadIsolated()
    loaded.receive('bigcoll')
    resultCard()
    await visit(loaded.gate, QUERY_VIEW)
    showExplain('bigcoll')
    await microtask()
  }

  async function setOff(...off: string[]) {
    await fakeBrowser.storage.local.set({ featureSwitches: { off } })
    await vi.advanceTimersByTimeAsync(50)
  }

  it('removes the card and the View button and restores the raw text when Query explain summary is off, and the chosen view is kept and returns when it is on', async () => {
    await openVisual()
    expect(card()).not.toBeNull()
    expect(raw()?.style.display).toBe('none')

    await setOff('firestore/query/query-explain')
    expect(card()).toBeNull()
    expect(raw()?.style.display).toBe('')
    expect(classes()).toEqual(['qx-gem cx-gem'])

    await setOff()
    expect(card()?.getAttribute('data-view')).toBe('visual')
    expect(raw()?.style.display).toBe('none')
    expect(classes()).toEqual(['qx-gem cx-gem', 'explain-view'])
  })

  it('removes only ✦ when Ask Gemini is off', async () => {
    await openVisual()

    await setOff('firestore/query/explain-gemini')
    expect(classes()).toEqual(['explain-view'])
    expect(card()).not.toBeNull()
  })
})
