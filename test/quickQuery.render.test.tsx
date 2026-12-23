/** @vitest-environment happy-dom */
import { act } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  editorBuilderSession,
  resetEditorBuilderStore,
  sourceKeyOf,
} from '../entrypoints/app.content/firestore/editorBuilderStore'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { AskForm } from '../entrypoints/app.content/firestore/quickQuery/AskForm'
import { QuickQueryBar } from '../entrypoints/app.content/firestore/quickQuery/QuickQueryBar'
import {
  QuickQueryButton,
  resetEditorCollections,
} from '../entrypoints/app.content/firestore/quickQuery/QuickQueryButton'
import { QuickQueryDialogRoot } from '../entrypoints/app.content/firestore/quickQuery/QuickQueryDialog'
import {
  QUICK_QUERY_HOST_NAME,
  closeQuickQueryDialog,
  resetQuickQueryDialogStore,
  clearQuickQueryFreeFull,
  markQuickQueryBesideGemini,
  showQuickQueryRequest,
  showQuickQueryUpgrade,
} from '../entrypoints/app.content/firestore/quickQuery/dialogStore'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import { resetPanelFieldHints } from '../entrypoints/app.content/firestore/quickQuery/panelFilter'
import { resetQuestionForTest } from '../entrypoints/app.content/firestore/quickQuery/questionStore'
import type { QuickRunResult } from '../entrypoints/app.content/firestore/quickQuery/run'
import type { QuickSurface } from '../entrypoints/app.content/firestore/quickQuery/support'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { GEMINI_OPTIONS_KEY } from '../utils/geminiOptions'
import { MESSAGES } from '../utils/i18n/messages'
import { QUICK_QUERIES_KEY, readQuickQueries } from '../utils/quickQuery'
import type { QuickQuery } from '../utils/quickQuery'
import { mountFakeFilterCard } from './helpers/fakeFilterCard'
import type { FakeFilterCard } from './helpers/fakeFilterCard'
import { flushAsync, stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'

// **regression test.** The screens of quick queries (2026-10-23): the two rows in the panel's filter card
// (QuickQueryBar), the button and box in the query builder and editor (QuickQueryButton), and the create and edit form
// (QuickQueryDialog). The side that runs (run.ts) and the side that opens the form (dialogHost.tsx) are fakes. What is
// passed where is pinned here (quickQuery.run.test.ts and quickQuery.host.test.tsx cover those two).
//
// What this pins: only the quick queries of this database appear; one that cannot work in the panel is dimmed and not
// run; a quick query that asks for a value opens a field and runs with that value on Enter (an empty field does not
// run); it says why it could not run; `+` opens the form with that place and the card's suggested fields; the form
// shows 'Works in' before saving, and saving leaves it in storage; the free number is counted again on saving; a quick
// query deleted in another tab says so and turns saving off; with too many values in an asked list, that field says so;
// the shape of the events, with names and fields nowhere in them (2026-10-27 QA). The row, from the same QA: Escape is
// sent again from inside the console's form (the row is drawn inside a shadow root in the fake card); canceling the
// asking or deleting with the pencil does not let focus fall to `<body>`; the keys of the form do not go up to
// `<body>`; `+` is outside the scroll area; the vertical wheel; `.label` and title of the name; pressing a dimmed pill
// gives the reason; the field with a wrong value gets the focus after it is enabled again, and the box scrolls down to
// the reason line; the run and cancel group; field suggestions in a card where a field is chosen. The box: opening
// upward; the first value of the editor's collection field; the undo hint and the editor focus after running (only
// `focusEditor` of `consoleEditor` is a fake); Escape and presses in the box (asked field, composing, pricing dialog,
// the neighboring button in the same host); focus going back to the button; the `+` in the footer after deleting with
// the pencil; the mark on the collection field; the scope line of the query builder; field suggestions; the places
// passed to the form and the text of the empty state. The form: a sort row with an empty field is left out; list
// operators with null; the limit (placeholder, full-width digits, only the limit wrong); 'Works in' judged by the shape
// to be saved, and only for the places the opener passed; the delete confirmation that is released by editing or
// leaving. Review of the same day: when the pill of a canceled question is outside the row, the row is scrolled; while
// the pricing dialog is up, Escape in the row does not close the card; closing the pricing dialog returns focus to the
// `+` that opened it (or the button that opened the form if it came from the form). Measured the same day: the dialog
// holds the focus while the save and delete buttons are off; focus goes to cancel for a quick query deleted in another
// tab; the form of the Enterprise editor box has no panel. The name, 'Ask Gemini' (2026-12-11): an incomplete query is
// marked instead of asked; the form gives up being modal and moves next to Gemini (the `close` fired then does not
// close the form), with the focus staying on that button; an open panel filter card is closed the console's way and the
// box closes itself; the steps of the panel show below the name field; the answer is tidied and put in; editing the
// name or the query, or closing the form, stops the waiting. Once the name is put in, it stops watching, closes the
// panel, and returns to the place of the dialog with the focus on the name field (it also returns to the dialog when
// the user closed the panel or it did not open). If sending automatically is off, it asks once, after typing in the
// question, whether to turn it on: 'Yes' turns it on and sends, 'No' says where to turn it on, and once answered it
// does not ask again (since 2026-12-11). The first line of the question is the collection. happy-dom has no popover, so
// it is imitated (`shimPopover`).
// The side that handles the panel (`askConsoleGemini` in consoleGemini.ts) is a fake; quickQuery.consoleGemini.test.ts
// covers the panel with a fake panel.
//
// Not covered here: the layout inside the real console card (whether it fits in two rows at 357px, the ellipsis,
// whether the asked fields wrap), the top layer, a real keyboard, the real cdk overlay, and the height of the box when
// it opens upward (happy-dom does no layout, so only inline styles are checked).

const mocks = vi.hoisted(() => ({
  runQuickQuery: vi.fn(async (): Promise<QuickRunResult> => ({ ok: true })),
  executeQuickQuery: vi.fn(async (_query: unknown, _target: unknown): Promise<QuickRunResult> => ({ ok: true })),
  startCreateQuickQuery: vi.fn(
    async (_place: unknown, _fieldHints: string[], _opener: HTMLElement | null, _surfaces?: QuickSurface[]) => {},
  ),
  startEditQuickQuery: vi.fn(
    async (
      _query: unknown,
      _fieldHints: string[],
      _opener: HTMLElement | null,
      _fallback?: HTMLElement | null,
      _surfaces?: QuickSurface[],
    ) => {},
  ),
  focusEditor: vi.fn(),
  askConsoleGemini: vi.fn(
    (
      _prompt: string,
      _options: { autoSend: boolean; signal: AbortSignal; onPhase: (phase: GeminiAskPhase) => void },
    ) => {},
  ),
  closeGeminiPanel: vi.fn((): boolean => true),
  sendGeminiPrompt: vi.fn((): boolean => true),
}))

// The console's Gemini panel is a fake: only what the form asks and what it does at each step is checked. The panel
// takes 600px on the right (the measured width of the open panel).
vi.mock('../entrypoints/app.content/firestore/quickQuery/consoleGemini', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/quickQuery/consoleGemini')>()),
  askConsoleGemini: mocks.askConsoleGemini,
  closeGeminiPanel: mocks.closeGeminiPanel,
  sendGeminiPrompt: mocks.sendGeminiPrompt,
  geminiPanelInset: () => 600,
}))

vi.mock('../entrypoints/app.content/firestore/consoleEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/consoleEditor')>()),
  focusEditor: mocks.focusEditor,
}))

vi.mock('../entrypoints/app.content/firestore/quickQuery/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/quickQuery/run')>()),
  runQuickQuery: mocks.runQuickQuery,
  executeQuickQuery: mocks.executeQuickQuery,
}))

vi.mock('../entrypoints/app.content/firestore/quickQuery/dialogHost', () => ({
  startCreateQuickQuery: mocks.startCreateQuickQuery,
  startEditQuickQuery: mocks.startEditQuickQuery,
  setQuickQueryContext: vi.fn(),
}))

const PANEL_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers'
const BUILDER_URL = `${PANEL_URL}?view=query-view&scopeType=collection&scopeName=%2Fusers&query=1%7CLIM%7C3%2F100`

function quick(overrides: Partial<QuickQuery>): QuickQuery {
  return {
    id: 'q',
    project: 'demo',
    database: '(default)',
    name: 'Newest first',
    filters: [],
    sorts: [{ field: 'createdAt', direction: 'desc' }],
    createdAt: 1,
    ...overrides,
  }
}

const NEWEST = quick({ id: 'newest' })
const BY_NAME = quick({
  id: 'by-name',
  name: 'Name search',
  sorts: [],
  filters: [{ field: 'name', op: 'eq', type: 'string', value: '', ask: true }],
})
const LIMITED = quick({ id: 'limited', name: 'Top 10', limit: 10 })
const ELSEWHERE = quick({ id: 'elsewhere', name: 'Other db', database: 'named' })

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing')
  }

  happyDOM.setURL(href)
}

/** The element that was found. If there is none, throws on the spot (so that the test says what it did not find). */
function must<T>(value: T | null | undefined, what = 'the element'): T {
  if (value === null || value === undefined) {
    throw new Error(`${what} is missing`)
  }

  return value
}

async function typeInto(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function click(element: Element | null | undefined) {
  if (!element) {
    throw new Error('there is nothing to press')
  }

  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flushAsync()
}

/**
 * What the form last asked the console's Gemini: the question, sending automatically, and the abort. `phase` tells the
 * form that the panel has reached that step (`askConsoleGemini` is a fake).
 */
function lastGeminiAsk() {
  const call = must(mocks.askConsoleGemini.mock.calls.at(-1), 'the question to Gemini')
  const [prompt, { autoSend, signal, onPhase }] = call

  return {
    prompt,
    autoSend,
    signal,
    phase: async (phase: GeminiAskPhase) => {
      await act(async () => {
        onPhase(phase)
      })
    },
  }
}

async function nameIt(dialog: Element, name: string) {
  await typeInto(must(dialog.querySelector<HTMLInputElement>('.quick-query-name input'), 'the name'), name)
}

/**
 * Adds one sort row and types the field: a new quick query opens without condition and sort rows (2026-11-02). Returns
 * that row.
 */
async function addSort(root: ParentNode, field: string): Promise<Element> {
  const sorts = must(root.querySelectorAll('.quick-query-section')[1], 'the sort section')

  await click(sorts.querySelector('.doc-edit-add'))

  const row = must(Array.from(sorts.querySelectorAll('.quick-query-row.sort')).at(-1), 'the sort row')

  await typeInto(must(row.querySelector<HTMLInputElement>('input')), field)

  return row
}

async function pressEnter(element: Element) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await flushAsync()
}

/** One key, going up out of the shadow root like a real key (`composed`). Returns the event that was sent. */
async function keydown(element: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init })

  await act(async () => {
    element.dispatchEvent(event)
  })
  await flushAsync()

  return event
}

/**
 * An imitation of the Popover API, which happy-dom does not have. With it the form is shown next to Gemini as a popover
 * (`showPopover`), and when the panel closes it returns to the place of the dialog (`showModal()` after `hidePopover`).
 * Returns a function that undoes it.
 */
function shimPopover(): () => void {
  const proto = HTMLElement.prototype as unknown as { showPopover?: () => void; hidePopover?: () => void }

  proto.showPopover = function (this: HTMLElement) {
    this.dataset.testPopover = 'open'
  }
  proto.hidePopover = function (this: HTMLElement) {
    delete this.dataset.testPopover
  }

  return () => {
    delete proto.showPopover
    delete proto.hidePopover
  }
}

/** The element with the focus inside that shadow root. One detached from the document counts as none. */
function focusedIn(shadow: ShadowRoot): Element | null {
  return document.activeElement === shadow.host ? shadow.activeElement : null
}

function rectOf(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: 300,
    width: 300,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

let root: Root | null = null
let container: HTMLDivElement
let trackCalls: TrackCall[] = []

async function mount(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  await act(async () => {
    root?.render(node)
  })
  await flushAsync()
}

/**
 * The host of the form and the pricing dialog: an open shadow root at the end of `<body>` (made by dialogHost.tsx). The
 * box and the panel row use this name to tell whether the pricing dialog is up. Call `unmount` when done.
 */
async function mountDialogHost(): Promise<{ shadow: ShadowRoot; unmount: () => Promise<void> }> {
  const host = document.createElement(QUICK_QUERY_HOST_NAME)
  const shadow = host.attachShadow({ mode: 'open' })
  const dialogContainer = document.createElement('div')
  shadow.append(dialogContainer)
  document.body.append(host)
  const dialogRoot = createRoot(dialogContainer)

  await act(async () => {
    dialogRoot.render(<QuickQueryDialogRoot />)
  })

  return {
    shadow,
    unmount: async () => {
      await act(async () => {
        dialogRoot.unmount()
      })
    },
  }
}

/**
 * The × of the pricing dialog: it takes the focus when pressed (`tabIndex` 0). It is a manual popover, so it does not
 * return the focus when it closes.
 */
async function closePricing(shadow: ShadowRoot) {
  const close = must(
    shadow.querySelector<HTMLElement>('.overlay.active .header .right .icon'),
    'the × of the pricing dialog',
  )

  close.focus()
  await click(close)
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.runQuickQuery.mockClear()
  mocks.executeQuickQuery.mockClear()
  mocks.startCreateQuickQuery.mockClear()
  mocks.startEditQuickQuery.mockClear()
  mocks.focusEditor.mockClear()
  mocks.askConsoleGemini.mockReset()
  mocks.closeGeminiPanel.mockReset()
  mocks.sendGeminiPrompt.mockReset()
  trackCalls = stubBackground()
  resetQuickQueryDialogStore()
  resetPipelineRuns()
  resetEditorBuilderStore()
  resetEditorCollections()
  resetPanelFieldHints()
  resetQuestionForTest()
  resetFeatureSwitchesForTest()
  await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST, BY_NAME, LIMITED, ELSEWHERE] })
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = null
  document.body.replaceChildren()
})

describe('the two rows of the panel filter card: QuickQueryBar', () => {
  const card = () => document.createElement('fire-card')
  const PLACE = { project: 'demo', database: '(default)', collection: 'users' }

  /**
   * Draws the row at the very front of the fake filter card's body, inside an open shadow root, as in the console
   * (panelBar.tsx).
   */
  async function mountInCard(fake: FakeFilterCard, collection = 'users'): Promise<ShadowRoot> {
    const host = document.createElement('firexport-firestore-quick-query-bar')
    const shadow = host.attachShadow({ mode: 'open' })
    container = document.createElement('div')
    shadow.append(container)
    fake.body.prepend(host)
    root = createRoot(container)

    await act(async () => {
      root?.render(<QuickQueryBar card={fake.card} trigger={document.body} place={{ ...PLACE, collection }} />)
    })
    await flushAsync()

    return shadow
  }

  it('the header line (bolt, title, Firexport), the natural language field and the pills of this database, ending with the dashed + New quick query (2026-12-11)', async () => {
    setUrl(PANEL_URL)
    await mount(<QuickQueryBar card={card()} trigger={document.body} place={PLACE} />)

    expect(container.querySelector('.quick-head .title')?.textContent).toBe('Quick queries')
    expect(container.querySelector('.quick-head .brand')?.textContent).toContain('Firexport')
    expect(container.querySelector('.quick-question input')).not.toBeNull()
    expect(Array.from(container.querySelectorAll('.quick-chip-run')).map((chip) => chip.textContent)).toEqual([
      'Newest first',
      'Name search…',
      'Top 10',
    ])
    // The name is in its own element (`.label`): that is what gets cut with an ellipsis, and the mark for asking stays
    // (2026-10-27 QA).
    expect(
      Array.from(container.querySelectorAll('.quick-chip-run > .label')).map((label) => label.textContent),
    ).toEqual(['Newest first', 'Name search', 'Top 10'])
    // `+ New quick query` is the last pill (dashed). Without an applied filter there is no "Save current filter".
    expect(container.querySelector('.quick-chips > :last-child')?.className).toBe('quick-chip add')
    expect(container.querySelector('.quick-chips > :last-child .quick-add')?.textContent).toBe('New quick query')
    expect(container.querySelector('.quick-save-current')).toBeNull()
    // There is no text telling what to do.
    expect(container.querySelector('.quick-bar-empty')).toBeNull()
  })
  it('newest first: runs at once with that card when pressed', async () => {
    const target = card()
    await mount(
      <QuickQueryBar
        card={target}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection: 'users' }}
      />,
    )

    await click(container.querySelectorAll('.quick-chip-run')[0])

    expect(mocks.runQuickQuery).toHaveBeenCalledWith(NEWEST, [], { surface: 'panel', card: target })
  })

  it('runs in the panel even with a limit: it is not dimmed and runs with that card (2026-11-17, the limit is dropped)', async () => {
    const target = card()
    await mount(<QuickQueryBar card={target} trigger={document.body} place={PLACE} />)

    const limited = container.querySelectorAll('.quick-chip')[2]

    expect(limited?.classList.contains('blocked')).toBe(false)
    expect(limited?.querySelector('.quick-chip-run')?.getAttribute('title')).toBe(
      'Top 10\norder by createdAt desc\nlimit 10',
    )

    await click(limited?.querySelector('.quick-chip-run'))

    expect(mocks.runQuickQuery).toHaveBeenCalledWith(LIMITED, [], { surface: 'panel', card: target })
  })

  it('one that cannot work in the panel (null) is dimmed and does not run: pressing it gives the reason below the row, and the title has it too', async () => {
    const notDeleted = quick({
      id: 'not-deleted',
      name: 'Not deleted',
      sorts: [],
      filters: [{ field: 'deletedAt', op: 'eq', type: 'null', value: '' }],
    })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST, BY_NAME, notDeleted] })
    await mount(<QuickQueryBar card={card()} trigger={document.body} place={PLACE} />)

    const blocked = container.querySelectorAll('.quick-chip')[2]

    expect(blocked?.classList.contains('blocked')).toBe(true)
    // The title has the name, the text and the reason, one per line: a name cut off in the pill can be read here
    // (2026-10-27 QA).
    expect(blocked?.querySelector('.quick-chip-run')?.getAttribute('title')).toBe(
      'Not deleted\ndeletedAt == null\nThe panel filter can’t compare with null.',
    )
    expect(container.querySelector('.quick-chip-run')?.getAttribute('title')).toBe(
      'Newest first\norder by createdAt desc',
    )

    await click(blocked?.querySelector('.quick-chip-run'))

    // A title does not show for keyboard and touch, so pressing says it (2026-10-27 QA). Nothing was run, so there is
    // no event either.
    expect(container.querySelector('.quick-problem')?.textContent).toBe('The panel filter can’t compare with null.')
    expect(mocks.runQuickQuery).not.toHaveBeenCalled()
    expect(trackCalls.filter((call) => call.event === 'console_tool')).toEqual([])

    // The reason goes away on the next run.
    await click(container.querySelectorAll('.quick-chip-run')[0])

    expect(container.querySelector('.quick-problem')).toBeNull()
    expect(mocks.runQuickQuery).toHaveBeenCalledWith(NEWEST, [], expect.anything())
  })

  it('name search: a field opens, an empty field does not run, and Enter runs with that value', async () => {
    const target = card()
    await mount(
      <QuickQueryBar
        card={target}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection: 'users' }}
      />,
    )

    await click(container.querySelectorAll('.quick-chip-run')[1])

    const input = must(container.querySelector<HTMLInputElement>('.quick-ask input'), 'the asked field')

    expect(container.querySelector('.quick-ask-label')?.textContent).toBe('name ==')
    // Run and cancel are one group: when space is narrow, the whole group goes to the next line (style.scss, 2026-10-27
    // QA).
    expect(
      Array.from(container.querySelectorAll('.quick-ask-actions > button')).map((button) => button.className),
    ).toEqual(['quick-ask-run', 'quick-ask-cancel'])
    await pressEnter(input)
    expect(mocks.runQuickQuery).not.toHaveBeenCalled()

    await typeInto(input, 'Ann')
    await pressEnter(input)

    expect(mocks.runQuickQuery).toHaveBeenCalledWith(BY_NAME, ['Ann'], { surface: 'panel', card: target })
  })

  it('says that the field is wrong when more than 10 values are typed into an asked list: it is not the failure below the row (2026-10-27 QA)', async () => {
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'value', askedIndex: 0, tooMany: true } as never)
    await mount(
      <QuickQueryBar
        card={card()}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection: 'users' }}
      />,
    )

    await click(container.querySelectorAll('.quick-chip-run')[1])

    const input = must(container.querySelector<HTMLInputElement>('.quick-ask input'), 'the asked field')

    await typeInto(input, 'a, b, c, d, e, f, g, h, i, j, k')
    await pressEnter(input)

    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.classList.contains('invalid')).toBe(true)
    expect(Array.from(container.querySelectorAll('.quick-problem')).map((line) => line.textContent)).toEqual([
      'The panel filter takes up to 10 values.',
    ])

    await typeInto(input, 'a, b')

    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(container.querySelector('.quick-problem')).toBeNull()
  })

  it('says why it could not run', async () => {
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'panel_operator' } as never)
    await mount(
      <QuickQueryBar
        card={card()}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection: 'users' }}
      />,
    )

    await click(container.querySelectorAll('.quick-chip-run')[0])

    expect(container.querySelector('.quick-problem')?.textContent).toBe(
      'Couldn’t fill in the console’s filter. Try again, or set it by hand.',
    )
  })

  it('sends Escape again from the header inside the form of the console to close the card: the keys of our row do not go up to the card (2026-10-27 QA)', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    const header = must(fake.card.querySelector('form mat-expansion-panel-header'), 'the header of the form')
    const atHeader: string[] = []
    header.addEventListener('keydown', (event) => atHeader.push((event as KeyboardEvent).key))
    const atBody: string[] = []
    const listen = (event: Event) => atBody.push((event as KeyboardEvent).key)
    document.body.addEventListener('keydown', listen)

    try {
      const pill = must(shadow.querySelector<HTMLElement>('.quick-chip-run'), 'the pill')

      await keydown(pill, { key: 'ArrowRight' })

      expect(atBody).toEqual([])
      expect(fake.card.isConnected).toBe(true)

      const event = await keydown(pill, { key: 'Escape' })

      expect(event.defaultPrevented).toBe(true)
      expect(atHeader).toEqual(['Escape'])
      // It is the way of the form. By way of the overlay (`overlay`) the console's filter icon would die.
      expect(fake.closedBy).toBe('form')
    } finally {
      document.body.removeEventListener('keydown', listen)
    }
  })

  it('canceling the question returns focus to its pill, by Escape or by the cancel button, and the next Escape closes the card by way of the form (2026-10-27 QA)', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    const pill = () => must(shadow.querySelectorAll<HTMLElement>('.quick-chip-run')[1], 'the name search pill')

    await click(pill())

    const input = must(shadow.querySelector<HTMLInputElement>('.quick-ask input'), 'the asked field')

    expect(focusedIn(shadow)).toBe(input)

    // The first Escape only cancels the question.
    await keydown(input, { key: 'Escape' })

    expect(shadow.querySelector('.quick-ask')).toBeNull()
    expect(fake.closedBy).toBeNull()
    expect(focusedIn(shadow)).toBe(pill())

    await click(pill())
    await click(shadow.querySelector('.quick-ask-cancel'))

    expect(shadow.querySelector('.quick-ask')).toBeNull()
    expect(focusedIn(shadow)).toBe(pill())

    await keydown(pill(), { key: 'Escape' })

    expect(fake.closedBy).toBe('form')
  })

  it('Escape while composing does not cancel the question and reaches neither the card nor <body>', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    const atBody: string[] = []
    const listen = (event: Event) => atBody.push((event as KeyboardEvent).key)
    document.body.addEventListener('keydown', listen)

    try {
      await click(shadow.querySelectorAll('.quick-chip-run')[1])

      const input = must(shadow.querySelector<HTMLInputElement>('.quick-ask input'), 'the asked field')

      await keydown(input, { key: 'Escape', isComposing: true, keyCode: 229 })

      expect(shadow.querySelector('.quick-ask')).not.toBeNull()
      expect(fake.closedBy).toBeNull()
      expect(fake.card.isConnected).toBe(true)
      expect(atBody).toEqual([])
    } finally {
      document.body.removeEventListener('keydown', listen)
    }
  })

  it('deleting with the pencil moves focus to +: the pencil disappears together with its pill (2026-10-27 QA)', async () => {
    // The side that opens the form is a fake: it passes what it receives to the store (what dialogHost.tsx does).
    mocks.startEditQuickQuery.mockImplementationOnce((async (
      query: QuickQuery,
      fieldHints: string[],
      opener: HTMLElement | null,
      fallback: HTMLElement | null,
    ) => {
      showQuickQueryRequest({ mode: 'edit', query, fieldHints }, opener, fallback)
    }) as never)

    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    // The form is in its own host at the end of `<body>`.
    const dialogContainer = document.createElement('div')
    document.body.append(dialogContainer)
    const dialogRoot = createRoot(dialogContainer)

    try {
      await act(async () => {
        dialogRoot.render(<QuickQueryDialogRoot />)
      })

      const pencil = must(shadow.querySelector<HTMLElement>('.quick-chip-edit'), 'the pencil')
      const add = must(shadow.querySelector<HTMLElement>('.quick-add'), '+')

      pencil.focus()
      await click(pencil)

      expect(mocks.startEditQuickQuery).toHaveBeenCalledWith(NEWEST, ['active', 'name', 'price'], pencil, add)

      await click(dialogContainer.querySelector('.quick-query-remove'))
      await click(dialogContainer.querySelector('.quick-query-remove'))

      expect((await readQuickQueries()).map((query) => query.id)).not.toContain('newest')
      expect(dialogContainer.querySelector('.doc-edit-shell')).toBeNull()
      expect(shadow.querySelectorAll('.quick-chip-run')).toHaveLength(2)
      expect(focusedIn(shadow)).toBe(add)
    } finally {
      await act(async () => {
        dialogRoot.unmount()
      })
    }
  })

  it('the line that the free number is used up shows only while that is still true: it goes away after a delete, and when a license is activated (2026-10-27 review)', async () => {
    mocks.startCreateQuickQuery.mockImplementation((async (
      _place: unknown,
      _fieldHints: string[],
      opener: HTMLElement | null,
    ) => {
      showQuickQueryUpgrade(opener)
    }) as never)

    try {
      const fake = mountFakeFilterCard()
      const shadow = await mountInCard(fake)
      const add = must(shadow.querySelector<HTMLElement>('.quick-add'), '+')

      // There are four (those made when 3 were free count too), so it is used up. After deleting three, one is left and
      // it is still used up; after deleting all, it is not.
      await click(add)
      expect(shadow.querySelector('.quick-problem')?.textContent).toContain('Your 1 free quick query is in use.')

      await act(async () => {
        await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })
      })
      await flushAsync()

      expect(shadow.querySelector('.quick-problem')).not.toBeNull()

      await act(async () => {
        await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
      })
      await flushAsync()

      expect(shadow.querySelector('.quick-problem')).toBeNull()

      await act(async () => {
        await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST, BY_NAME, LIMITED, ELSEWHERE] })
      })
      await click(add)
      expect(shadow.querySelector('.quick-problem')).not.toBeNull()

      act(() => {
        clearQuickQueryFreeFull()
      })

      expect(shadow.querySelector('.quick-problem')).toBeNull()
    } finally {
      mocks.startCreateQuickQuery.mockReset()
    }
  })

  it('the row holds the focus: Escape after pressing our text also closes the card the way the console does (measured 2026-10-27)', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    const bar = must(shadow.querySelector<HTMLElement>('.quick-bar'), 'the row')

    expect(bar.tabIndex).toBe(-1)

    bar.focus()
    await keydown(bar, { key: 'Escape' })

    expect(fake.closedBy).toBe('form')
  })

  it('Escape while the pricing dialog is up (+ after the free number is used up) does not close the card, and closing the dialog returns focus to + (2026-10-27 review)', async () => {
    // The side that opens the form is a fake: it does what happens when the free number is used up
    // (`startCreateQuickQuery` in dialogHost.tsx).
    mocks.startCreateQuickQuery.mockImplementationOnce((async (
      _place: unknown,
      _fieldHints: string[],
      opener: HTMLElement | null,
    ) => {
      showQuickQueryUpgrade(opener)
    }) as never)

    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    const dialogs = await mountDialogHost()
    const atBody: string[] = []
    const listen = (event: Event) => atBody.push((event as KeyboardEvent).key)
    document.body.addEventListener('keydown', listen)

    try {
      const add = must(shadow.querySelector<HTMLElement>('.quick-add'), '+')

      add.focus()
      await click(add)

      expect(dialogs.shadow.querySelector('.overlay.active')).not.toBeNull()

      // The dialog is a popover and does not take the focus, so Escape comes from +. It does not close the card under
      // the dialog (the same as in the box).
      await keydown(add, { key: 'Escape' })

      expect(fake.closedBy).toBeNull()
      expect(fake.card.isConnected).toBe(true)
      expect(atBody).toEqual([])

      // Closing with × returns focus to +. If it fell to `<body>`, the next Escape would go to the cdk overlay and kill
      // the filter icon.
      await closePricing(dialogs.shadow)

      expect(dialogs.shadow.querySelector('.overlay.active')).toBeNull()
      expect(focusedIn(shadow)).toBe(add)
      // Below the row it says that the free number is used up and where the ones of other places are (decided
      // 2026-10-27).
      expect(shadow.querySelector('.quick-problem')?.textContent).toBe(
        'Your 1 free quick query is in use. Elsewhere: Other db (demo · named).',
      )

      await keydown(add, { key: 'Escape' })

      expect(fake.closedBy).toBe('form')
    } finally {
      document.body.removeEventListener('keydown', listen)
      await dialogs.unmount()
    }
  })

  it('+ opens the form with that place and the suggested fields of the card', async () => {
    const target = card()
    target.innerHTML =
      '<div class="suggested-fields"><fire-chip><span class="content"> name </span></fire-chip><fire-chip><span class="content">age</span></fire-chip></div>'
    await mount(
      <QuickQueryBar
        card={target}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection: 'users' }}
      />,
    )

    await click(container.querySelector('.quick-add'))

    expect(mocks.startCreateQuickQuery).toHaveBeenCalledWith(
      { project: 'demo', database: '(default)', collection: 'users' },
      ['name', 'age'],
      container.querySelector('.quick-add'),
    )
  })

  it('a card with a chosen field does not draw suggestions: the chosen field is added to the suggestions seen in that collection (2026-10-27 QA)', async () => {
    // The card opened for the first time, so the suggestions are visible. They are remembered just by the row
    // appearing.
    await mountInCard(mountFakeFilterCard({}, ['active', 'name', 'price']), 'fx_basic')
    await act(async () => {
      root?.unmount()
    })
    document.body.replaceChildren()

    // The card opened again after a pill was run once: it has only the field pill.
    const shadow = await mountInCard(mountFakeFilterCard({ field: 'updated', sort: 'desc' }, []), 'fx_basic')

    await click(shadow.querySelector('.quick-add'))
    await click(shadow.querySelector('.quick-chip-edit'))

    expect(mocks.startCreateQuickQuery.mock.calls[0]?.[1]).toEqual(['active', 'name', 'price', 'updated'])
    expect(mocks.startEditQuickQuery.mock.calls[0]?.[1]).toEqual(['active', 'name', 'price', 'updated'])

    // A card of another collection does not use that memory.
    await act(async () => {
      root?.unmount()
    })
    document.body.replaceChildren()
    mocks.startCreateQuickQuery.mockClear()

    const other = await mountInCard(mountFakeFilterCard({ field: 'qty' }, []), 'fx_other')

    await click(other.querySelector('.quick-add'))

    expect(mocks.startCreateQuickQuery.mock.calls[0]?.[1]).toEqual(['qty'])
  })
})

describe('the button and box of the query builder: QuickQueryButton', () => {
  it('opens with the quick queries of this database, and pressing one runs it in the query builder and closes the box', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-pop')?.classList.contains('open')).toBe(true)
    expect(
      Array.from(container.querySelectorAll('.quick-pop .quick-chip-run')).map((name) => name.textContent),
    ).toEqual(['Newest first', 'Name search…', 'Top 10'])
    // There is no license, so below the list it shows where the quick queries of other databases are, because the free
    // number counts them (decided 2026-10-27). They can be neither run nor edited there.
    const elsewhere = must(container.querySelector('.quick-pop .elsewhere'), 'the group for other places')

    expect(elsewhere.querySelector('.elsewhere-title')?.textContent).toBe(
      'In other collections, projects and databases',
    )
    expect(
      Array.from(elsewhere.querySelectorAll('.elsewhere-entry')).map((entry) => [
        entry.querySelector('.name')?.textContent,
        entry.querySelector('.place')?.textContent,
      ]),
    ).toEqual([['Other db', 'demo · named']])
    expect(elsewhere.querySelectorAll('button')).toHaveLength(0)
    // The query builder takes a limit, so it is not dimmed.
    expect(container.querySelectorAll('.quick-pop .quick-chip.blocked')).toHaveLength(0)

    await click(container.querySelectorAll('.quick-pop .quick-chip-run')[2])

    expect(mocks.runQuickQuery).toHaveBeenCalledWith(LIMITED, [], { surface: 'builder' })
    expect(container.querySelector('.quick-pop')?.classList.contains('open')).toBe(false)
  })

  it('does not show the group for other places with a license: there is no free number', async () => {
    fakeBrowser.reset()
    trackCalls = stubBackground({ license: { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 } })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST, BY_NAME, LIMITED, ELSEWHERE] })
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-pop .quick-foot .free')).toBeNull()
    expect(container.querySelector('.quick-pop .elsewhere')).toBeNull()
  })

  it('the box says so when the free number is used up and + opens the pricing dialog: the group for other places shows where they are (2026-10-27)', async () => {
    mocks.startCreateQuickQuery.mockImplementationOnce((async (
      _place: unknown,
      _fieldHints: string[],
      opener: HTMLElement | null,
    ) => {
      showQuickQueryUpgrade(opener)
    }) as never)
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))
    await click(container.querySelector('.quick-pop .quick-add'))

    expect(container.querySelector('.quick-pop .quick-problem')?.textContent).toBe('Your 1 free quick query is in use.')
    expect(container.querySelector('.quick-pop .elsewhere-entry .place')?.textContent).toBe('demo · named')

    // Opening it again clears that.
    await click(container.querySelector('.quick-query-button'))
    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-pop .quick-problem')).toBeNull()
  })

  it('the title of a row has the name, the text and the reason it cannot work, one per line: for reading a cut-off name and list values (2026-10-27 QA)', async () => {
    const MANY = quick({
      id: 'many',
      name: 'Not these eleven',
      sorts: [],
      filters: [{ field: 'status', op: 'not_in', type: 'string', value: 'a, b, c, d, e, f, g, h, i, j, k' }],
    })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST, BY_NAME, MANY] })
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))

    expect(
      Array.from(container.querySelectorAll('.quick-pop .quick-chip-run')).map((open) => open.getAttribute('title')),
    ).toEqual([
      'Newest first\norder by createdAt desc',
      'Name search\nname == ?',
      'Not these eleven\nstatus not-in ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]\nThe query builder takes up to 10 not-in values and up to 30 in / array-contains-any combinations.',
    ])
  })

  it('says without a license how many of the free ones are used, over all projects together', async () => {
    // None in this database and one in another database: that one counts too.
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [ELSEWHERE] })
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-pop .quick-foot .free')?.textContent).toBe('1 of 1 free')
  })

  it('does not say more than the free number even with four made when 3 were free: 1 of 1 (2026-11-17)', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-pop .quick-foot .free')?.textContent).toBe('1 of 1 free')
    // What was made still appears: only making new ones is blocked.
    expect(container.querySelectorAll('.quick-pop .quick-chip:not(.add)')).toHaveLength(3)
  })

  it('editor: runs with the value of the collection field', async () => {
    setUrl('https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=editor-view')
    await mount(<QuickQueryButton surface="editor" />)

    await click(container.querySelector('.quick-query-button'))
    await typeInto(must(container.querySelector<HTMLInputElement>('.quick-collection input')), 'users')
    await click(container.querySelectorAll('.quick-pop .quick-chip-run')[0])

    expect(mocks.runQuickQuery).toHaveBeenCalledWith(NEWEST, [], {
      surface: 'editor',
      dialect: expect.any(String),
      collection: 'users',
    })
  })
  it('follows the button on scroll, and closes when the button goes under the header line or off the screen', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    const button = must(container.querySelector<HTMLButtonElement>('.quick-query-button'))
    let rect = { left: 100, top: 200, bottom: 240, right: 200 }

    button.getBoundingClientRect = () =>
      ({ ...rect, width: 100, height: 40, x: rect.left, y: rect.top, toJSON: () => rect }) as DOMRect

    await click(button)

    const pop = must(container.querySelector<HTMLElement>('.quick-pop'))

    expect(pop.style.top).toBe('246px')

    // The console's body scrolled: the button moved up by 120px.
    rect = { left: 100, top: 80, bottom: 120, right: 200 }
    await act(async () => {
      document.body.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(pop.style.top).toBe('126px')
    expect(pop.classList.contains('open')).toBe(true)

    // The button went under the console's fixed header line: it is on the screen, but another element is at its center.
    const header = document.createElement('header')
    const realElementFromPoint = document.elementFromPoint
    document.elementFromPoint = () => header

    try {
      await act(async () => {
        document.body.dispatchEvent(new Event('scroll'))
        await new Promise((resolve) => setTimeout(resolve, 50))
      })

      expect(pop.classList.contains('open')).toBe(false)
    } finally {
      document.elementFromPoint = realElementFromPoint
    }

    await click(button)
    expect(pop.classList.contains('open')).toBe(true)

    // The button went off the top of the screen.
    rect = { left: 100, top: -80, bottom: -40, right: 200 }
    await act(async () => {
      document.body.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(pop.classList.contains('open')).toBe(false)
  })

  it('opens upward when there is not enough room below the button, and downward again once scrolling makes room (2026-10-27 QA)', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    const button = must(container.querySelector<HTMLButtonElement>('.quick-query-button'))
    // The happy-dom window is 1024×768.
    let rect = { left: 100, top: 640, bottom: 680, right: 200 }

    button.getBoundingClientRect = () =>
      ({ ...rect, width: 100, height: 40, x: rect.left, y: rect.top, toJSON: () => rect }) as DOMRect

    await click(button)

    const pop = must(container.querySelector<HTMLElement>('.quick-pop'))

    expect(pop.style.bottom).toBe('134px')
    expect(pop.style.top).toBe('')
    expect(pop.style.maxHeight).toBe('560px')

    rect = { left: 100, top: 200, bottom: 240, right: 200 }
    await act(async () => {
      document.body.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(pop.style.top).toBe('246px')
    expect(pop.style.bottom).toBe('')
  })
})

describe('per collection (since 2026-11-02)', () => {
  const IN_USERS = quick({ id: 'in-users', name: 'Users query', collection: 'users' })
  const IN_ORDERS = quick({ id: 'in-orders', name: 'Orders query', collection: 'orders' })
  const IN_POSTS = quick({ id: 'in-posts', name: 'Posts query', collection: 'posts' })
  /** An entry made before that: it has no collection, so it shows in every collection. */
  const OLD = quick({ id: 'old', name: 'Old query' })
  const EDITOR_URL =
    'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=editor-view'
  const builderUrlOf = (scope: string, type = 'collection') =>
    `${PANEL_URL}?view=query-view&scopeType=${type}&scopeName=${encodeURIComponent(scope)}&query=1%7CLIM%7C3%2F100`
  const boxNames = () =>
    Array.from(container.querySelectorAll('.quick-pop .quick-chip-run')).map((name) => name.textContent)
  const elsewhereRows = () =>
    Array.from(container.querySelectorAll('.quick-pop .elsewhere-entry')).map((entry) => [
      entry.querySelector('.name')?.textContent,
      entry.querySelector('.place')?.textContent,
    ])
  const collectionInput = () =>
    must(container.querySelector<HTMLInputElement>('.quick-collection input'), 'the collection field')

  beforeEach(async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [IN_USERS, IN_ORDERS, IN_POSTS, OLD] })
  })

  describe('the panel filter card', () => {
    const names = () => Array.from(container.querySelectorAll('.quick-chip .label')).map((label) => label.textContent)
    const barOf = (collection: string) => (
      <QuickQueryBar
        card={document.createElement('fire-card')}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection }}
      />
    )

    it('shows only those of that collection and old entries, not those of another collection', async () => {
      await mount(barOf('users'))

      expect(names()).toEqual(['Users query', 'Old query'])
    })

    it('the card of another collection shows those of that collection', async () => {
      await mount(barOf('orders'))

      expect(names()).toEqual(['Orders query', 'Old query'])
    })

    it('`+` passes that collection', async () => {
      await mount(barOf('orders'))

      await click(container.querySelector('.quick-add'))

      expect(mocks.startCreateQuickQuery.mock.calls[0]?.[0]).toEqual({
        project: 'demo',
        database: '(default)',
        collection: 'orders',
      })
    })

    it('the line that the free number is used up also says where those of other collections are', async () => {
      mocks.startCreateQuickQuery.mockImplementationOnce((async (
        _place: unknown,
        _hints: unknown,
        opener: HTMLElement | null,
      ) => {
        showQuickQueryUpgrade(opener)
      }) as never)
      await mount(barOf('users'))

      await click(container.querySelector('.quick-add'))

      const line = container.querySelector('.quick-problem')?.textContent

      expect(line).toContain('Orders query (demo · (default) · orders)')
      expect(line).toContain('Posts query (demo · (default) · posts)')
      expect(line).not.toContain('Users query')
    })
  })

  describe('the box of the query builder: the scope in the URL is the collection', () => {
    it('shows only those of the scope and old entries, and lists those of other collections in the group for other places with their collection', async () => {
      setUrl(BUILDER_URL)
      await mount(<QuickQueryButton surface="builder" />)

      await click(container.querySelector('.quick-query-button'))

      expect(boxNames()).toEqual(['Users query', 'Old query'])
      expect(elsewhereRows()).toEqual([
        ['Orders query', 'demo · (default) · orders'],
        ['Posts query', 'demo · (default) · posts'],
      ])
    })

    it('follows the scope at the time of opening: when the scope changes, those of that collection appear', async () => {
      setUrl(BUILDER_URL)
      await mount(<QuickQueryButton surface="builder" />)
      await click(container.querySelector('.quick-query-button'))
      await click(container.querySelector('.quick-query-button'))

      setUrl(builderUrlOf('/orders'))
      await click(container.querySelector('.quick-query-button'))

      expect(boxNames()).toEqual(['Orders query', 'Old query'])
    })

    it('a subcollection and a collection group see the same ones by ID', async () => {
      setUrl(builderUrlOf('/users/u1/posts'))
      await mount(<QuickQueryButton surface="builder" />)
      await click(container.querySelector('.quick-query-button'))

      expect(boxNames()).toEqual(['Posts query', 'Old query'])

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery.mock.calls[0]?.[0]).toEqual({
        project: 'demo',
        database: '(default)',
        collection: 'posts',
      })

      await click(container.querySelector('.quick-query-button'))
      setUrl(builderUrlOf('posts', 'collection_group'))
      await click(container.querySelector('.quick-query-button'))

      expect(boxNames()).toEqual(['Posts query', 'Old query'])
    })

    it('without a scope only old entries: `+` does not open the form but says to run a query once', async () => {
      setUrl(`${PANEL_URL}?view=query-view`)
      await mount(<QuickQueryButton surface="builder" />)
      await click(container.querySelector('.quick-query-button'))

      expect(boxNames()).toEqual(['Old query'])

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery).not.toHaveBeenCalled()
      expect(container.querySelector('.quick-problem')?.textContent).toBe(
        'Run the query builder on a collection first.',
      )
    })

    it('without a scope and old entries only the dashed pills: there is no text telling what to do, and asking says the same as running does (2026-12-11)', async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [IN_USERS] })
      setUrl(`${PANEL_URL}?view=query-view`)
      await mount(<QuickQueryButton surface="builder" />)
      await click(container.querySelector('.quick-query-button'))

      expect(container.querySelectorAll('.quick-pop .quick-chip-run')).toHaveLength(0)
      expect(container.querySelector('.quick-pop .quick-add')).not.toBeNull()
      expect(container.querySelector('.quick-pop .quick-scope')).toBeNull()
      expect(container.querySelector('.quick-problem')).toBeNull()

      await typeInto(
        must(container.querySelector<HTMLInputElement>('.quick-question input'), 'the natural language field'),
        'newest',
      )
      await keydown(must(container.querySelector('.quick-question input'), 'the natural language field'), {
        key: 'Enter',
      })

      expect(mocks.askConsoleGemini).not.toHaveBeenCalled()
      expect(container.querySelector('.quick-problem')?.textContent).toBe(
        'Run the query builder on a collection first.',
      )
    })

    it('only the dashed pills when that collection has none: those of another collection do not appear', async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [IN_ORDERS] })
      setUrl(BUILDER_URL)
      await mount(<QuickQueryButton surface="builder" />)
      await click(container.querySelector('.quick-query-button'))

      expect(container.querySelectorAll('.quick-pop .quick-chip-run')).toHaveLength(0)
      expect(container.querySelector('.quick-pop .quick-chips > :last-child .quick-add')).not.toBeNull()
    })
  })

  describe('the box of the editor: the collection field is the collection', () => {
    async function openEditorBox() {
      // One Native run: the dialect is known from the last run (`detectEditorDialect` in consoleEditor.ts).
      saveFirestorePipelineRun(
        {
          firestorePipelineDatabase: 'projects/demo/databases/(default)',
          firestorePipelineStatus: 200,
          firestorePipelineRequest: JSON.stringify({
            structuredPipeline: { pipeline: { stages: [{ name: 'collection', args: [] }] } },
          }),
          firestorePipelineText: JSON.stringify([
            { results: [{ name: 'projects/demo/databases/(default)/documents/users/u1', fields: {} }] },
          ]),
        },
        {} as never,
      )
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)
      await click(container.querySelector('.quick-query-button'))
    }

    it('the list follows as the field is edited', async () => {
      await openEditorBox()
      await typeInto(collectionInput(), 'users')

      expect(boxNames()).toEqual(['Users query', 'Old query'])

      await typeInto(collectionInput(), 'orders')

      expect(boxNames()).toEqual(['Orders query', 'Old query'])
    })

    it('takes a subcollection path by its ID: `+` passes the ID, and running uses the path exactly as typed', async () => {
      await openEditorBox()
      await typeInto(collectionInput(), 'users/u1/posts')

      expect(boxNames()).toEqual(['Posts query', 'Old query'])

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery.mock.calls[0]?.[0]).toEqual({
        project: 'demo',
        database: '(default)',
        collection: 'posts',
      })

      await click(container.querySelectorAll('.quick-pop .quick-chip-run')[0])

      expect(mocks.runQuickQuery).toHaveBeenCalledWith(IN_POSTS, [], {
        surface: 'editor',
        dialect: 'native',
        collection: 'users/u1/posts',
      })
    })

    it('`+` with an empty field does not open the form but points at that field', async () => {
      await openEditorBox()
      await typeInto(collectionInput(), '')

      expect(boxNames()).toEqual(['Old query'])

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery).not.toHaveBeenCalled()
      expect(container.querySelector('.quick-problem')?.textContent).toBe('Enter the collection to run it on.')
      expect(collectionInput().getAttribute('aria-invalid')).toBe('true')
    })

    it('does not take the last segment of a document path (the document ID) for a collection', async () => {
      await fakeBrowser.storage.local.set({
        [QUICK_QUERIES_KEY]: [quick({ id: 'doc-named', name: 'Doc named', collection: 'b1' })],
      })
      await openEditorBox()
      await typeInto(collectionInput(), 'fx_basic/b1')

      expect(boxNames()).toEqual([])

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery).not.toHaveBeenCalled()
      expect(collectionInput().getAttribute('aria-invalid')).toBe('true')
    })
  })

  describe('the form: one line for which collection it belongs to', () => {
    const collectionLine = () => container.querySelector('.quick-query-collection code')?.textContent

    it('creating shows the collection it will be saved to, and saving keeps it with that collection', async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
      await mount(<QuickQueryDialogRoot />)
      await act(async () => {
        showQuickQueryRequest({
          mode: 'create',
          place: { project: 'demo', database: '(default)', collection: 'orders' },
          fieldHints: [],
        })
      })
      await flushAsync()

      expect(collectionLine()).toBe('orders')

      await addSort(container, 'createdAt')
      await nameIt(container, 'Newest')
      await click(container.querySelector('.doc-edit-foot .primary'))
      await flushAsync()

      const stored = (await fakeBrowser.storage.local.get(QUICK_QUERIES_KEY))[QUICK_QUERIES_KEY] as QuickQuery[]

      expect(stored.map((query) => query.collection)).toEqual(['orders'])
    })

    it('editing shows the collection of that quick query, and an old entry has no such line', async () => {
      await mount(<QuickQueryDialogRoot />)
      await act(async () => {
        showQuickQueryRequest({ mode: 'edit', query: IN_ORDERS, fieldHints: [] })
      })
      await flushAsync()

      expect(collectionLine()).toBe('orders')

      await act(async () => {
        closeQuickQueryDialog()
      })
      await flushAsync()
      await act(async () => {
        showQuickQueryRequest({ mode: 'edit', query: OLD, fieldHints: [] })
      })
      await flushAsync()

      expect(container.querySelector('.quick-query-collection')).toBeNull()
    })
  })
})

describe('keys, presses and focus of the box: QuickQueryButton (2026-10-27 QA)', () => {
  const EDITOR_URL =
    'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=editor-view'
  const DATABASE = 'projects/demo/databases/(default)'

  /**
   * One editor run in this database has finished (the shape that the interceptor passes). `stages` are the stage names
   * of the request; Mongo has only `iql`.
   */
  function saveRun(docs: { [path: string]: object }, stages: string[] = ['collection']) {
    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: DATABASE,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: JSON.stringify({
          structuredPipeline: { pipeline: { stages: stages.map((name) => ({ name, args: [] })) } },
        }),
        firestorePipelineText: JSON.stringify([
          {
            results: Object.entries(docs).map(([path, fields]) => ({
              ...(path === '' ? {} : { name: `${DATABASE}/documents/${path}` }),
              fields,
            })),
          },
        ]),
      },
      {} as never,
    )
  }

  const STRING = { stringValue: 'x' }
  const pop = () => must(container.querySelector<HTMLElement>('.quick-pop'), 'the box')
  const entries = () => Array.from(container.querySelectorAll<HTMLElement>('.quick-pop .quick-chip-run'))
  const collectionInput = () =>
    must(container.querySelector<HTMLInputElement>('.quick-collection input'), 'the collection field')

  async function pointerdown(element: EventTarget) {
    await act(async () => {
      element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }))
    })
  }

  async function reopen() {
    if (pop().classList.contains('open')) {
      await click(container.querySelector('.quick-query-button'))
    }

    await click(container.querySelector('.quick-query-button'))
  }

  describe('the first value of the collection field in the editor: the last run, then the memory of quick queries, then the explorer', () => {
    it('is the other collection when it was run by hand after a quick query', async () => {
      mocks.runQuickQuery.mockImplementationOnce(async () => {
        saveRun({ 'orders/o1': { total: STRING } })
        return { ok: true }
      })
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)

      await click(container.querySelector('.quick-query-button'))
      await typeInto(collectionInput(), 'orders')
      await click(entries()[0])

      saveRun({ 'customers/c1': { email: STRING } })
      await reopen()

      expect(collectionInput().value).toBe('customers')
    })

    it('is still the typed collection when reopened before the response to the quick query arrives', async () => {
      saveRun({ 'customers/c1': { email: STRING } })
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)

      await click(container.querySelector('.quick-query-button'))

      expect(collectionInput().value).toBe('customers')

      await typeInto(collectionInput(), 'orders')
      await click(entries()[0])
      await reopen()

      expect(collectionInput().value).toBe('orders')
    })

    it('is the remembered collection when the quick query has 0 results: the result does not tell the collection', async () => {
      mocks.runQuickQuery.mockImplementationOnce(async () => {
        saveRun({})
        return { ok: true }
      })
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)

      await click(container.querySelector('.quick-query-button'))
      await typeInto(collectionInput(), 'orders')
      await click(entries()[0])
      await reopen()

      expect(collectionInput().value).toBe('orders')
    })

    it('the first result of a run that starts with database() or collection_group() is not the scope of that run: the field is not filled in', async () => {
      saveRun({ 'fx_basic/b1': { name: STRING } }, ['database', 'where'])
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)

      await click(container.querySelector('.quick-query-button'))

      expect(collectionInput().value).toBe('')

      saveRun({ 'fx_parent/pa/fx_group/g1': { name: STRING } }, ['collection_group'])
      await reopen()

      expect(collectionInput().value).toBe('')

      saveRun({ 'fx_basic/b1': { name: STRING } })
      await reopen()

      expect(collectionInput().value).toBe('fx_basic')
    })
  })

  it('has no hint lines (2026-11-02: undo, run, where it is saved) and gives the focus to the editor after running, but not when it could not run', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))

    expect(pop().querySelector('.note')).toBeNull()

    await act(async () => {
      root?.unmount()
    })
    setUrl(EDITOR_URL)
    await mount(<QuickQueryButton surface="editor" />)
    await click(container.querySelector('.quick-query-button'))

    expect(pop().querySelector('.note')).toBeNull()
    expect(pop().textContent).not.toContain('undo with')

    await typeInto(collectionInput(), 'users')
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'run_button' })
    await click(entries()[0])

    expect(mocks.focusEditor).not.toHaveBeenCalled()

    await click(entries()[0])

    expect(mocks.focusEditor).toHaveBeenCalledTimes(1)
    expect(pop().classList.contains('open')).toBe(false)
  })

  it('Escape in an asked field only cancels the question and moves focus to that row, and the next Escape closes the box and moves it to the button', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))
    await click(entries()[1])

    const input = must(container.querySelector<HTMLInputElement>('.quick-ask input'), 'the asked field')

    expect(document.activeElement).toBe(input)

    await keydown(input, { key: 'Escape' })

    expect(pop().classList.contains('open')).toBe(true)
    expect(container.querySelector('.quick-ask')).toBeNull()
    expect(document.activeElement).toBe(entries()[1])

    await keydown(must(entries()[1]), { key: 'Escape' })

    expect(pop().classList.contains('open')).toBe(false)
    expect(document.activeElement).toBe(container.querySelector('.quick-query-button'))
  })

  it('the box closes when the form moves next to Gemini: the box is in the top layer too and covers the panel (2026-12-11)', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))
    await act(async () => {
      showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
    })

    // Under the form as a modal dialog it stays open: the user comes back to it after closing the form.
    expect(pop().classList.contains('open')).toBe(true)

    await act(async () => {
      markQuickQueryBesideGemini()
    })

    expect(pop().classList.contains('open')).toBe(false)
  })

  it('Escape while composing (canceling a Japanese conversion) does not close the box, and the typed value stays', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))
    await click(entries()[1])

    const input = must(container.querySelector<HTMLInputElement>('.quick-ask input'), 'the asked field')

    await typeInto(input, 'なまえ')
    await keydown(input, { key: 'Escape', isComposing: true, keyCode: 229 })

    expect(pop().classList.contains('open')).toBe(true)
    expect(container.querySelector<HTMLInputElement>('.quick-ask input')?.value).toBe('なまえ')

    // The collection field of the editor: outside the asked fields.
    await act(async () => {
      root?.unmount()
    })
    setUrl(EDITOR_URL)
    await mount(<QuickQueryButton surface="editor" />)
    await click(container.querySelector('.quick-query-button'))
    await typeInto(collectionInput(), 'コレ')
    await keydown(collectionInput(), { key: 'Escape', isComposing: true, keyCode: 229 })

    expect(pop().classList.contains('open')).toBe(true)
    expect(collectionInput().value).toBe('コレ')
  })

  it('presses and Escape while the pricing dialog (same host) is up belong to the dialog and do not close the box, and closing the dialog moves focus to +', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    const dialogs = await mountDialogHost()

    try {
      await click(container.querySelector('.quick-query-button'))

      // A press outside closes it when there is no dialog.
      await pointerdown(document.body)

      expect(pop().classList.contains('open')).toBe(false)

      await click(container.querySelector('.quick-query-button'))

      const add = must(container.querySelector<HTMLElement>('.quick-pop .quick-add'), '+')

      add.focus()
      // What `+` does when the free number is used up (`startCreateQuickQuery` in dialogHost.tsx).
      await act(async () => {
        showQuickQueryUpgrade(add)
      })
      await flushAsync()

      const overlay = must(dialogs.shadow.querySelector('.overlay.active'), 'the pricing dialog')

      await pointerdown(overlay)
      await keydown(add, { key: 'Escape' })

      expect(pop().classList.contains('open')).toBe(true)

      // Closing with × returns focus to + (2026-10-27 review; before, it was `<body>`).
      await closePricing(dialogs.shadow)

      expect(document.activeElement).toBe(add)

      // Once the dialog is closed, a press outside closes the box again.
      await pointerdown(document.body)

      expect(pop().classList.contains('open')).toBe(false)
    } finally {
      await dialogs.unmount()
    }
  })

  it('closes when the neighboring button in the same host (the query builder of the editor) is pressed: the box decides, not the host', async () => {
    setUrl(EDITOR_URL)

    const host = document.createElement('firexport-firestore-editor-builder')
    const shadow = host.attachShadow({ mode: 'open' })
    const sibling = document.createElement('button')
    sibling.className = 'editor-builder-open'
    container = document.createElement('div')
    shadow.append(sibling, container)
    document.body.append(host)
    root = createRoot(container)

    await act(async () => {
      root?.render(<QuickQueryButton surface="editor" />)
    })
    await flushAsync()
    await click(container.querySelector('.quick-query-button'))

    await pointerdown(must(container.querySelector('.quick-pop .brand')))

    expect(pop().classList.contains('open')).toBe(true)

    await pointerdown(sibling)

    expect(pop().classList.contains('open')).toBe(false)
  })

  it('returns focus to the button when closed by Escape or by running, but does not take back focus that the user moved in the meantime', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    const button = must(container.querySelector<HTMLButtonElement>('.quick-query-button'))

    await click(button)
    must(entries()[0]).focus()
    await keydown(must(entries()[0]), { key: 'Escape' })

    expect(pop().classList.contains('open')).toBe(false)
    expect(document.activeElement).toBe(button)

    await click(button)
    must(entries()[0]).focus()
    await click(entries()[0])

    expect(pop().classList.contains('open')).toBe(false)
    expect(document.activeElement).toBe(button)

    const outside = document.createElement('input')
    document.body.append(outside)
    mocks.runQuickQuery.mockImplementationOnce(async () => {
      outside.focus()
      return { ok: true }
    })

    await click(button)
    must(entries()[0]).focus()
    await click(entries()[0])

    expect(document.activeElement).toBe(outside)

    // When it could not run, the box stays, and so does the focus.
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'no_scope' })
    await click(button)
    must(entries()[0]).focus()
    await click(entries()[0])

    expect(document.activeElement).toBe(entries()[0])
  })

  it('deleting with the pencil moves focus to the + of the box: the pencil disappears together with its row', async () => {
    mocks.startEditQuickQuery.mockImplementationOnce((async (
      query: QuickQuery,
      fieldHints: string[],
      opener: HTMLElement | null,
      fallback: HTMLElement | null,
    ) => {
      showQuickQueryRequest({ mode: 'edit', query, fieldHints }, opener, fallback)
    }) as never)
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    const dialogContainer = document.createElement('div')
    document.body.append(dialogContainer)
    const dialogRoot = createRoot(dialogContainer)

    try {
      await act(async () => {
        dialogRoot.render(<QuickQueryDialogRoot />)
      })
      await click(container.querySelector('.quick-query-button'))

      const pencil = must(container.querySelector<HTMLElement>('.quick-pop .quick-chip-edit'), 'the pencil')
      const add = must(container.querySelector<HTMLElement>('.quick-pop .quick-add'), '+')

      pencil.focus()
      await click(pencil)

      expect(mocks.startEditQuickQuery).toHaveBeenCalledWith(NEWEST, [], pencil, add, ['panel', 'builder'])

      await click(dialogContainer.querySelector('.quick-query-remove'))
      await click(dialogContainer.querySelector('.quick-query-remove'))

      expect(entries()).toHaveLength(2)
      expect(document.activeElement).toBe(add)
    } finally {
      await act(async () => {
        dialogRoot.unmount()
      })
    }
  })

  it('marks the collection field as wrong and focuses it for a document path, an empty segment or an empty field, and editing clears the mark', async () => {
    setUrl(EDITOR_URL)
    await mount(<QuickQueryButton surface="editor" />)
    await click(container.querySelector('.quick-query-button'))
    await typeInto(collectionInput(), 'users/abc')
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'document_path' })
    await click(entries()[0])

    expect(collectionInput().getAttribute('aria-invalid')).toBe('true')
    expect(collectionInput().classList.contains('invalid')).toBe(true)
    expect(document.activeElement).toBe(collectionInput())

    await typeInto(collectionInput(), 'users')

    expect(collectionInput().getAttribute('aria-invalid')).toBe('false')
    expect(collectionInput().classList.contains('invalid')).toBe(false)

    // Other reasons are not about the field.
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'run_button' })
    await click(entries()[0])

    expect(collectionInput().classList.contains('invalid')).toBe(false)
  })

  it('the header of the query builder box has one field for the scope: the scope that ran last (URL) (2026-12-11, instead of an explaining sentence)', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-pop .quick-head .quick-scope')?.textContent).toBe('/users')

    setUrl(`${PANEL_URL}?view=query-view&scopeType=collection_group&scopeName=fx_group&query=1%7CLIM%7C3%2F100`)
    await reopen()

    expect(container.querySelector('.quick-pop .quick-scope')?.textContent).toBe('fx_group')

    setUrl(`${PANEL_URL}?view=query-view`)
    await reopen()

    expect(container.querySelector('.quick-pop .quick-scope')).toBeNull()

    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'no_scope' })
    await click(entries()[0])

    expect(container.querySelector('.quick-problem')?.textContent).toBe('Run the query builder on a collection first.')
  })

  describe('field suggestions of the form', () => {
    function resultsTable(headers: string[]) {
      const view = document.createElement('f7e-query-view')
      view.innerHTML = `<f7e-data-table><table><thead><tr>${headers.map((name) => `<th> ${name} </th>`).join('')}</tr></thead><tbody></tbody></table></f7e-data-table>`
      document.body.append(view)
      return view
    }

    it('query builder: the columns of the result table, none when it is not a table of documents (COUNT), and without names that contain a dot', async () => {
      const view = resultsTable(['Document ID', 'active', 'name', 'price', 'qty', 'updated', 'a.b'])
      setUrl(BUILDER_URL)
      await mount(<QuickQueryButton surface="builder" />)
      await click(container.querySelector('.quick-query-button'))
      await click(container.querySelector('.quick-pop .quick-add'))
      await click(container.querySelector('.quick-pop .quick-chip-edit'))

      const fields = ['active', 'name', 'price', 'qty', 'updated']

      expect(mocks.startCreateQuickQuery).toHaveBeenCalledWith(
        { project: 'demo', database: '(default)', collection: 'users' },
        fields,
        container.querySelector('.quick-pop .quick-add'),
        ['panel', 'builder'],
      )
      expect(mocks.startEditQuickQuery.mock.calls[0]?.[1]).toEqual(fields)

      view.remove()
      resultsTable(['count'])
      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery.mock.calls[1]?.[1]).toEqual([])
    })

    it('editor: the fields seen in that collection (those gathered by the editor builder + the last run), not from another collection or a summary result', async () => {
      saveRun({ 'fx_basic/b1': { name: STRING, price: { integerValue: '3' } }, 'other/o1': { secret: STRING } })
      editorBuilderSession(DATABASE).fields.set(sourceKeyOf({ kind: 'collection', path: 'fx_basic' }, 'native'), [
        { name: 'createdAt', type: null },
      ])
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)
      await click(container.querySelector('.quick-query-button'))

      expect(collectionInput().value).toBe('fx_basic')

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery.mock.calls[0]?.[1]).toEqual(['createdAt', 'name', 'price'])

      // A summary: the results are not documents, and that stage changes the shape.
      saveRun({ 'fx_basic/b1': { total: STRING } }, ['collection', 'aggregate'])
      await click(container.querySelector('.quick-pop .quick-chip-edit'))

      expect(mocks.startEditQuickQuery.mock.calls[0]?.[1]).toEqual(['createdAt'])
    })

    it('editor (MongoDB compatibility): `__id__` is `_id`', async () => {
      saveRun({ 'fx_bson/x1': { __id__: STRING, title: STRING } }, ['iql'])
      setUrl(EDITOR_URL)
      await mount(<QuickQueryButton surface="editor" />)
      await click(container.querySelector('.quick-query-button'))

      expect(collectionInput().value).toBe('fx_bson')

      await click(container.querySelector('.quick-pop .quick-add'))

      expect(mocks.startCreateQuickQuery.mock.calls[0]?.[1]).toEqual(['_id', 'title'])
    })
  })

  it('the form names only the places that exist in this database: Panel view and query builder in Standard, only the editor in Enterprise (2026-10-27 QA)', async () => {
    // The Panel view of Enterprise Native has no filter card (measured 2026-10-27), so there is no place for our row.
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
    const remount = async (node: ReactNode) => {
      await act(async () => {
        root?.unmount()
      })
      await mount(node)
      await click(container.querySelector('.quick-query-button'))
      await click(container.querySelector('.quick-pop .quick-add'))
    }

    setUrl(BUILDER_URL)
    await remount(<QuickQueryButton surface="builder" />)

    expect(mocks.startCreateQuickQuery.mock.calls[0]?.[3]).toEqual(['panel', 'builder'])

    saveRun({ 'fx_basic/b1': { name: STRING } })
    setUrl(EDITOR_URL)
    await remount(<QuickQueryButton surface="editor" />)

    expect(mocks.startCreateQuickQuery.mock.calls[1]?.[3]).toEqual(['editor_native'])

    saveRun({ 'fx_bson/x1': { title: STRING } }, ['iql'])
    await remount(<QuickQueryButton surface="editor" />)

    expect(mocks.startCreateQuickQuery.mock.calls[2]?.[3]).toEqual(['editor_mongo'])
  })
})

describe('the create and edit form: QuickQueryDialog', () => {
  it('editing focuses the field of the first row: a quick query with only a sort does not skip to Add condition either (2026-11-02)', async () => {
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
    })
    await flushAsync()

    const dialog = must(container.querySelector('dialog.quick-query-form'), 'the form')

    expect(dialog.querySelectorAll('.quick-query-row.filter')).toHaveLength(0)
    expect(document.activeElement).toBe(dialog.querySelector('.quick-query-row.sort input.field'))
  })

  it('creates newest first: shows where it works, and saving leaves it in storage', async () => {
    // There is no license, so it is made within the free number (counted again on saving). 1 is free, so storage has to
    // be empty (2026-11-17).
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
    setUrl(PANEL_URL)
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({
        mode: 'create',
        place: { project: 'demo', database: 'named', collection: 'users' },
        fieldHints: ['createdAt'],
      })
    })
    await flushAsync()

    const dialog = must(container.querySelector('dialog.quick-query-form'), 'the form')

    expect(dialog.querySelector('.doc-edit-title')?.textContent).toBe('New quick query')
    expect(
      Array.from(dialog.querySelectorAll('datalist option')).map((option) => option.getAttribute('value')),
    ).toEqual(['createdAt'])

    // It opens without conditions and sorts, with the focus on 'Add condition' (since 2026-11-02; before that there was
    // one empty sort row).
    expect(dialog.querySelectorAll('.quick-query-row')).toHaveLength(0)
    expect(document.activeElement).toBe(dialog.querySelector('.doc-edit-add'))

    await typeInto(must(dialog.querySelector<HTMLInputElement>('.quick-query-name input')), 'Newest')
    await addSort(dialog, 'createdAt')

    // The panel opened this form: Panel view and query builder (only Standard has the filter card).
    expect(Array.from(dialog.querySelectorAll('.quick-query-support li')).map((item) => item.className)).toEqual([
      'yes',
      'yes',
    ])

    await typeInto(must(dialog.querySelector<HTMLInputElement>('.quick-query-limit input')), '20')

    // A limit works in the panel too (2026-11-17: the panel drops the limit and runs). Before that, the panel line was
    // dimmed and said that it has no limit.
    expect(Array.from(dialog.querySelectorAll('.quick-query-support li')).map((item) => item.className)).toEqual([
      'yes',
      'yes',
    ])

    await click(dialog.querySelector('.doc-edit-foot .primary'))

    const saved = (await readQuickQueries()).at(-1)

    expect(saved).toMatchObject({
      project: 'demo',
      database: 'named',
      name: 'Newest',
      filters: [],
      sorts: [{ field: 'createdAt', direction: 'desc' }],
      limit: 20,
    })
  })

  describe('the name: the user types it or asks the Gemini of the console (decided 2026-12-11, when the AI on our server was removed)', () => {
    const openCreate = async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
      await mount(<QuickQueryDialogRoot />)
      await act(async () => {
        showQuickQueryRequest({
          mode: 'create',
          place: { project: 'demo', database: '(default)', collection: 'users' },
          fieldHints: [],
        })
      })
      await flushAsync()

      return must(container.querySelector<HTMLDialogElement>('dialog.quick-query-form'), 'the form')
    }
    const nameInput = (dialog: Element) =>
      must(dialog.querySelector<HTMLInputElement>('.quick-query-name input'), 'the name')
    const nameNote = (dialog: Element) => dialog.querySelector('.quick-query-name .doc-edit-note')?.textContent ?? null
    const nameNotes = (dialog: Element) =>
      Array.from(dialog.querySelectorAll('.quick-query-name .doc-edit-note')).map((note) => note.textContent)
    const offerButton = (dialog: Element, label: string) =>
      must(
        Array.from(dialog.querySelectorAll<HTMLButtonElement>('.quick-query-offer button')).find(
          (button) => button.textContent === label,
        ),
        label,
      )
    const storedLocal = async (key: string) => (await fakeBrowser.storage.local.get(key))[key]
    const askButton = (dialog: Element) =>
      must(dialog.querySelector<HTMLButtonElement>('.quick-query-ask'), 'Ask Gemini')
    const limitInput = (dialog: Element) =>
      must(dialog.querySelector<HTMLInputElement>('.quick-query-limit input'), 'the limit')

    it('the name is at the bottom; an incomplete query is marked instead of asked, and for a complete one the form moves next to Gemini and asks in the language of the console', async () => {
      const dialog = await openCreate()
      const sections = Array.from(dialog.querySelectorAll('.doc-edit-body > *')).map((element) => element.className)

      // The name comes after the limit, last among the fields.
      expect(sections.indexOf('quick-query-name')).toBe(sections.indexOf('quick-query-limit') + 1)
      expect(nameNote(dialog)).toBeNull()
      expect(askButton(dialog).textContent).toBe('Ask Gemini')
      expect(askButton(dialog).disabled).toBe(false)

      await click(askButton(dialog))

      expect(mocks.askConsoleGemini).not.toHaveBeenCalled()
      expect(dialog.querySelector('.doc-edit-problem')?.textContent).toBe('Add a filter, a sort or a limit.')
      expect(dialog.classList.contains('beside-gemini')).toBe(false)

      await addSort(dialog, 'createdAt')
      await click(askButton(dialog))

      const ask = lastGeminiAsk()

      expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1)
      expect(ask.prompt).toBe(MESSAGES.en.quickQuery.geminiPrompt('- collection: users\n- sort: createdAt descending'))
      expect(ask.autoSend).toBe(false)
      // It gives up being modal and moves to the left of the panel: the `close` fired then does not close the form.
      expect(dialog.open).toBe(true)
      expect(dialog.querySelector('.doc-edit-shell')).not.toBeNull()
      expect(dialog.classList.contains('beside-gemini')).toBe(true)
      expect(dialog.style.getPropertyValue('--quick-query-gemini-inset')).toBe('600px')
      expect(nameNote(dialog)).toBe('Waiting for Gemini…')

      // The first line of the answer is tidied.
      await ask.phase({ phase: 'answered', text: '**"Newest first".**\nIt sorts by createdAt.' })

      expect(nameInput(dialog).value).toBe('Newest first')
      expect(nameNote(dialog)).toBe('Named by Gemini')

      await click(dialog.querySelector('.doc-edit-foot .primary'))

      expect((await readQuickQueries()).map((query) => query.name)).toEqual(['Newest first'])
      expect(trackCalls.filter((call) => call.event === 'console_tool').map((call) => call.props)).toEqual([
        expect.objectContaining({ tool: 'quick_query_edit', outcome: 'created', name_source: 'ai' }),
      ])
      // On closing, it goes back to the place of the dialog.
      expect(dialog.open).toBe(false)
      expect(dialog.classList.contains('beside-gemini')).toBe(false)
      expect(dialog.hasAttribute('popover')).toBe(false)
    })

    it('puts the text of the answer in once it stays the same for a moment (answering) and stops watching: closes the panel, returns to the place of the dialog and focuses the name field; text that is not a name is waited out', async () => {
      const restore = shimPopover()

      try {
        const dialog = await openCreate()

        await addSort(dialog, 'createdAt')
        await click(askButton(dialog))

        const ask = lastGeminiAsk()

        // It is shown next to Gemini as a popover.
        expect(dialog.getAttribute('popover')).toBe('manual')
        expect(dialog.open).toBe(false)

        await ask.phase({ phase: 'answering', text: ' “” ' })
        expect(nameInput(dialog).value).toBe('')
        expect(nameNote(dialog)).toBe('Waiting for Gemini…')
        expect(ask.signal.aborted).toBe(false)

        await ask.phase({ phase: 'answering', text: 'Newest first' })

        expect(nameInput(dialog).value).toBe('Newest first')
        expect(nameNote(dialog)).toBe('Named by Gemini')
        expect(ask.signal.aborted).toBe(true)
        expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
        expect(dialog.classList.contains('beside-gemini')).toBe(false)
        expect(dialog.hasAttribute('popover')).toBe(false)
        expect(dialog.open).toBe(true)
        expect(document.activeElement).toBe(nameInput(dialog))

        // Text after that is not taken.
        await ask.phase({ phase: 'answered', text: 'Something else' })
        expect(nameInput(dialog).value).toBe('Newest first')

        await click(dialog.querySelector('.doc-edit-foot .primary'))

        expect((await readQuickQueries()).map((query) => query.name)).toEqual(['Newest first'])
        expect(trackCalls.filter((call) => call.event === 'console_tool').map((call) => call.props)).toEqual([
          expect.objectContaining({ name_source: 'ai' }),
        ])
      } finally {
        restore()
      }
    })

    it('returns to the place of the dialog when the user closes the panel or it does not open, and moves next to it again when asked again', async () => {
      const restore = shimPopover()

      try {
        const dialog = await openCreate()

        await addSort(dialog, 'createdAt')
        await click(askButton(dialog))
        await lastGeminiAsk().phase({ phase: 'closed' })

        expect(dialog.classList.contains('beside-gemini')).toBe(false)
        expect(dialog.open).toBe(true)
        expect(nameNote(dialog)).toBeNull()
        expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()

        await click(askButton(dialog))

        expect(dialog.classList.contains('beside-gemini')).toBe(true)
        expect(dialog.getAttribute('popover')).toBe('manual')

        await lastGeminiAsk().phase({ phase: 'unavailable' })

        expect(dialog.classList.contains('beside-gemini')).toBe(false)
        expect(dialog.open).toBe(true)
        expect(nameNote(dialog)).toBe('Couldn’t open Gemini')
      } finally {
        restore()
      }
    })

    it('with sending automatically off, asks after typing in the question whether to turn it on: yes turns it on, sends this question too, and does not ask again', async () => {
      const dialog = await openCreate()

      await addSort(dialog, 'createdAt')
      await click(askButton(dialog))

      const ask = lastGeminiAsk()

      await ask.phase({ phase: 'opening' })
      expect(dialog.querySelector('.quick-query-offer')).toBeNull()

      await ask.phase({ phase: 'typed' })
      expect(nameNotes(dialog)).toEqual(['Waiting for Gemini…', 'Send questions automatically?YesNo'])

      await click(offerButton(dialog, 'Yes'))

      expect(mocks.sendGeminiPrompt).toHaveBeenCalledTimes(1)
      expect(nameNotes(dialog)).toEqual(['Waiting for Gemini…'])
      // The focus of the button that disappeared goes to 'Ask Gemini'.
      expect(document.activeElement).toBe(askButton(dialog))
      await vi.waitFor(async () => {
        expect(await storedLocal(GEMINI_OPTIONS_KEY)).toEqual({ autoSend: true })
      })
      expect(await storedLocal('geminiAutoSendAsked')).toBe(true)

      // The next question is sent automatically: it does not ask.
      await click(askButton(dialog))
      expect(lastGeminiAsk().autoSend).toBe(true)
      await lastGeminiAsk().phase({ phase: 'typed' })
      expect(dialog.querySelector('.quick-query-offer')).toBeNull()
    })

    it('no says where to turn it on and does not ask again; sending from the panel without answering takes the offer back, and it asks again next time', async () => {
      const dialog = await openCreate()

      await addSort(dialog, 'createdAt')
      await click(askButton(dialog))
      await lastGeminiAsk().phase({ phase: 'typed' })
      expect(dialog.querySelector('.quick-query-offer')).not.toBeNull()

      // The user sent it from the panel.
      await lastGeminiAsk().phase({ phase: 'waiting' })
      expect(dialog.querySelector('.quick-query-offer')).toBeNull()
      expect(await storedLocal('geminiAutoSendAsked')).toBeUndefined()

      await click(askButton(dialog))
      await lastGeminiAsk().phase({ phase: 'typed' })
      await click(offerButton(dialog, 'No'))

      expect(nameNotes(dialog)).toEqual([
        'Waiting for Gemini…',
        'You can turn it on in the Firexport popup under Settings › Gemini',
      ])
      expect(mocks.sendGeminiPrompt).not.toHaveBeenCalled()
      await vi.waitFor(async () => {
        expect(await storedLocal('geminiAutoSendAsked')).toBe(true)
      })
      expect(await storedLocal(GEMINI_OPTIONS_KEY)).toBeUndefined()

      // It does not ask again. Where to turn it on stays until the form closes.
      await click(askButton(dialog))
      expect(lastGeminiAsk().autoSend).toBe(false)
      await lastGeminiAsk().phase({ phase: 'typed' })
      expect(dialog.querySelector('.quick-query-offer')).toBeNull()
      expect(nameNotes(dialog)).toContain('You can turn it on in the Firexport popup under Settings › Gemini')
    })

    it('sending automatically follows the popup setting, which is read for every question', async () => {
      const dialog = await openCreate()

      await addSort(dialog, 'createdAt')
      await click(askButton(dialog))

      expect(lastGeminiAsk().autoSend).toBe(false)

      await fakeBrowser.storage.local.set({ [GEMINI_OPTIONS_KEY]: { autoSend: true } })
      await click(askButton(dialog))

      expect(lastGeminiAsk().autoSend).toBe(true)
    })

    it('shows below the name field what the panel says: Gemini has to be turned on (it goes on waiting once it is), no permission, could not be opened, an answer that is not a name', async () => {
      const dialog = await openCreate()

      await addSort(dialog, 'createdAt')
      await click(askButton(dialog))

      const ask = lastGeminiAsk()

      await ask.phase({ phase: 'opening' })
      expect(nameNote(dialog)).toBe('Waiting for Gemini…')

      await ask.phase({ phase: 'setup' })
      expect(nameNote(dialog)).toBe('Set up Gemini in Firebase')

      // The user turned it on in the panel: the question is typed in and it waits.
      await ask.phase({ phase: 'waiting' })
      expect(nameNote(dialog)).toBe('Waiting for Gemini…')

      await ask.phase({ phase: 'no_permission' })
      expect(nameNote(dialog)).toBe('No permission to use Gemini in this project')

      await ask.phase({ phase: 'error' })
      expect(nameNote(dialog)).toBe('Couldn’t open Gemini')

      await ask.phase({ phase: 'answered', text: ' “” ' })
      expect(nameNote(dialog)).toBe('Couldn’t name it')
      expect(nameInput(dialog).value).toBe('')

      // The panel was closed: the message is taken back.
      await click(askButton(dialog))
      await lastGeminiAsk().phase({ phase: 'closed' })
      expect(nameNote(dialog)).toBeNull()

      await click(askButton(dialog))
      await lastGeminiAsk().phase({ phase: 'unavailable' })
      expect(nameNote(dialog)).toBe('Couldn’t open Gemini')
      expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(3)
    })

    it('stops waiting when the name is typed or the query is edited: an answer that comes is for the query before the edit; closing the form stops it too', async () => {
      const dialog = await openCreate()

      await addSort(dialog, 'createdAt')
      await click(askButton(dialog))

      const first = lastGeminiAsk()

      await nameIt(dialog, 'Mine')

      expect(first.signal.aborted).toBe(true)
      expect(nameNote(dialog)).toBeNull()

      await click(askButton(dialog))

      const second = lastGeminiAsk()

      await typeInto(limitInput(dialog), '20')

      expect(second.signal.aborted).toBe(true)
      expect(nameNote(dialog)).toBeNull()
      expect(nameInput(dialog).value).toBe('Mine')

      // Pressing again asks with the edited query. A name made by Gemini stays even when the query is edited.
      await click(askButton(dialog))

      const third = lastGeminiAsk()

      expect(third.prompt).toBe(
        MESSAGES.en.quickQuery.geminiPrompt('- collection: users\n- sort: createdAt descending\n- limit: 20'),
      )

      await third.phase({ phase: 'answered', text: 'Newest 20' })
      await typeInto(limitInput(dialog), '30')

      expect(nameInput(dialog).value).toBe('Newest 20')
      expect(nameNote(dialog)).toBe('Named by Gemini')

      await click(askButton(dialog))

      const fourth = lastGeminiAsk()

      act(() => {
        closeQuickQueryDialog()
      })

      expect(fourth.signal.aborted).toBe(true)
    })
  })

  it('does not save an empty name, and marks the field', async () => {
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({
        mode: 'create',
        place: { project: 'demo', database: '(default)', collection: 'users' },
        fieldHints: [],
      })
    })
    await flushAsync()

    const before = (await readQuickQueries()).length

    await click(container.querySelector('dialog .doc-edit-foot .primary'))

    expect(container.querySelector('.quick-query-name input')?.classList.contains('invalid')).toBe(true)
    expect(await readQuickQueries()).toHaveLength(before)
  })

  it('editing has a delete button, which deletes only on a second press', async () => {
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
    })
    await flushAsync()

    const remove = container.querySelector('.quick-query-remove')

    expect(container.querySelector('.doc-edit-title')?.textContent).toBe('Edit quick query')
    await click(remove)
    expect((await readQuickQueries()).map((query) => query.id)).toContain('newest')

    await click(container.querySelector('.quick-query-remove'))
    expect((await readQuickQueries()).map((query) => query.id)).not.toContain('newest')

    act(() => {
      closeQuickQueryDialog()
    })
  })

  it('the keys of the form do not go up to <body>, so that the cdk overlay of the console does not give them to the filter card behind the dialog (2026-10-27 QA)', async () => {
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({
        mode: 'create',
        place: { project: 'demo', database: '(default)', collection: 'users' },
        fieldHints: [],
      })
    })
    await flushAsync()

    const atBody: string[] = []
    const listen = (event: Event) => atBody.push((event as KeyboardEvent).key)
    document.body.addEventListener('keydown', listen)

    try {
      const name = must(container.querySelector<HTMLInputElement>('.quick-query-name input'), 'the name field')

      await keydown(name, { key: 'a' })
      await keydown(name, { key: 'Escape' })

      expect(container.querySelector('.doc-edit-shell')).toBeNull()
      expect(atBody).toEqual([])
    } finally {
      document.body.removeEventListener('keydown', listen)
    }
  })

  /** Opens the new quick query form and fills in the sort field and the name: only saving is left. */
  async function openFilledCreate() {
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({
        mode: 'create',
        place: { project: 'demo', database: '(default)', collection: 'users' },
        fieldHints: [],
      })
    })
    await flushAsync()

    const dialog = must(container.querySelector('dialog.quick-query-form'), 'the form')

    await addSort(dialog, 'createdAt')
    await nameIt(dialog, 'Newest')

    return dialog
  }

  it('closing the pricing dialog opened by the recount of the free number on saving goes back to the button that opened the form (2026-10-27 review)', async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })

    const opener = document.createElement('button')
    document.body.append(opener)
    const dialogs = await mountDialogHost()

    try {
      opener.focus()
      await act(async () => {
        showQuickQueryRequest(
          { mode: 'create', place: { project: 'demo', database: '(default)', collection: 'users' }, fieldHints: [] },
          opener,
        )
      })
      await flushAsync()

      const dialog = must(dialogs.shadow.querySelector('dialog.quick-query-form'), 'the form')

      await addSort(dialog, 'createdAt')
      await nameIt(dialog, 'Newest')
      // Created in another tab.
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })
      await click(dialog.querySelector('.doc-edit-foot .primary'))

      expect(dialogs.shadow.querySelector('.overlay.active')).not.toBeNull()
      expect(document.activeElement).toBe(opener)

      await closePricing(dialogs.shadow)

      expect(document.activeElement).toBe(opener)
    } finally {
      await dialogs.unmount()
    }
  })

  it('counts the free number again on saving: if another tab made one while the form was open, closes the form and shows the pricing dialog', async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })

    const dialog = await openFilledCreate()

    // Created in another tab.
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })
    await click(dialog.querySelector('.doc-edit-foot .primary'))

    expect((await readQuickQueries()).map((query) => query.id)).toEqual(['newest'])
    expect(dialog.querySelector('.doc-edit-shell')).toBeNull()
    expect(container.querySelector('.overlay')?.classList.contains('active')).toBe(true)
    expect(trackCalls.filter((call) => call.event === 'console_tool')).toEqual([])
    expect(trackCalls.find((call) => call.event === 'ui_view' && call.props.ui === 'pricing_modal')?.props.from).toBe(
      'quick_query',
    )
  })

  it('saves beyond the free number with a license', async () => {
    fakeBrowser.reset()
    trackCalls = stubBackground({ license: { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 } })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST, BY_NAME, LIMITED, ELSEWHERE] })

    const dialog = await openFilledCreate()

    await click(dialog.querySelector('.doc-edit-foot .primary'))

    expect(await readQuickQueries()).toHaveLength(5)
    expect(container.querySelector('.overlay')?.classList.contains('active')).toBe(false)
  })

  it('says so and turns saving off when the quick query being edited was deleted in another tab, without telling the user to try again', async () => {
    await mount(<QuickQueryDialogRoot />)

    await act(async () => {
      showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
    })
    await flushAsync()

    const dialog = must(container.querySelector('dialog.quick-query-form'), 'the form')
    const save = must(dialog.querySelector<HTMLButtonElement>('.doc-edit-foot .primary'), 'the save button')

    // Deleted in another tab.
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
    save.focus()
    await click(save)

    expect(dialog.querySelector('.doc-edit-stopped')?.textContent).toBe(
      'Another tab deleted this quick query, so it wasn’t saved.',
    )
    expect(save.disabled).toBe(true)
    // Focus on the save button fell to `<body>` when the button was turned off, and the next Escape reached the
    // console's cdk overlay and killed the panel's filter icon (measured 2026-10-27). It goes to cancel, the way that
    // is left.
    expect(document.activeElement).toBe(dialog.querySelector('.doc-edit-foot .secondary'))

    // Enter does nothing either.
    await pressEnter(must(dialog.querySelector<HTMLInputElement>('.quick-query-name input')))

    expect(await readQuickQueries()).toEqual([])
    expect(trackCalls.filter((call) => call.event === 'console_tool')).toEqual([])

    act(() => {
      closeQuickQueryDialog()
    })
  })

  it('the dialog holds the focus on save and delete instead of the button about to be turned off: Chrome drops the focus of a disabled button to `<body>` (measured 2026-10-27)', async () => {
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })
    await mount(<QuickQueryDialogRoot />)

    for (const selector of ['.doc-edit-foot .primary', '.doc-edit-foot .quick-query-remove']) {
      await act(async () => {
        showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
      })
      await flushAsync()

      const dialog = must(container.querySelector<HTMLDialogElement>('dialog.quick-query-form'), 'the form')
      const button = must(dialog.querySelector<HTMLButtonElement>(selector), selector)
      const holds = vi.spyOn(dialog, 'focus')

      expect(dialog.tabIndex).toBe(-1)

      button.focus()

      if (selector.endsWith('remove')) {
        // The first press only asks for confirmation: the button is not turned off.
        await click(button)
        expect(holds).not.toHaveBeenCalled()
        button.focus()
      }

      await click(button)

      expect(holds).toHaveBeenCalledTimes(1)
      holds.mockRestore()
    }

    expect(await readQuickQueries()).toEqual([])
  })

  describe('does not drop the focus to `<body>`: an Escape from there reached the cdk overlay of the console and killed the panel filter icon (measured and reviewed 2026-10-27)', () => {
    async function withBodyListener(run: (atBody: string[]) => Promise<void>) {
      const atBody: string[] = []
      const listen = (event: Event) => atBody.push((event as KeyboardEvent).key)
      document.body.addEventListener('keydown', listen)

      try {
        await run(atBody)
      } finally {
        document.body.removeEventListener('keydown', listen)
      }
    }

    /** Imitates the focus being dropped, including the focus inside the shadow root. */
    function dropFocus() {
      let active: Element | null = document.activeElement

      while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement
      }

      ;(active as HTMLElement | null)?.blur()
      expect(document.activeElement).toBe(document.body)
    }

    /**
     * Puts up the host of the form, runs `run`, and takes it down even on failure, so that a leftover root does not
     * listen to the store of the next test.
     */
    async function withDialogHost(run: (dialogs: { shadow: ShadowRoot }) => Promise<void>) {
      const dialogs = await mountDialogHost()

      try {
        await run(dialogs)
      } finally {
        await dialogs.unmount()
      }
    }

    it('while the form is open it takes an Escape from `<body>`: closes the form without sending it to the console', async () => {
      await withDialogHost(async (dialogs) => {
        await withBodyListener(async (atBody) => {
          await act(async () => {
            showQuickQueryRequest({
              mode: 'create',
              place: { project: 'demo', database: '(default)', collection: 'users' },
              fieldHints: [],
            })
          })
          await flushAsync()
          expect(dialogs.shadow.querySelector('.doc-edit-shell')).not.toBeNull()

          dropFocus()
          const event = await keydown(document.body, { key: 'Escape' })

          expect(atBody).toEqual([])
          expect(event.defaultPrevented).toBe(true)
          expect(dialogs.shadow.querySelector('.doc-edit-shell')).toBeNull()
        })
      })
    })

    it('while the pricing dialog is up it takes an Escape from `<body>`: returns focus to the dialog without sending it to the console', async () => {
      await withDialogHost(async (dialogs) => {
        await withBodyListener(async (atBody) => {
          await act(async () => {
            showQuickQueryUpgrade(null)
          })
          await flushAsync()
          const overlay = must(dialogs.shadow.querySelector<HTMLElement>('.overlay.active'), 'the pricing dialog')

          dropFocus()
          await keydown(document.body, { key: 'Escape' })

          expect(atBody).toEqual([])
          expect(dialogs.shadow.querySelector('.overlay.active')).toBe(overlay)
          expect(focusedIn(dialogs.shadow)).toBe(overlay.querySelector('.modal'))

          // On closing, the safety net is removed too: an Escape without a dialog of ours belongs to the console.
          await closePricing(dialogs.shadow)
          dropFocus()
          await keydown(document.body, { key: 'Escape' })

          expect(atBody).toEqual(['Escape'])
        })
      })
    })

    it('the × of a row moves focus to the add button of its section before deleting', async () => {
      await withDialogHost(async (dialogs) => {
        await act(async () => {
          showQuickQueryRequest({
            mode: 'create',
            place: { project: 'demo', database: '(default)', collection: 'users' },
            fieldHints: [],
          })
        })
        await flushAsync()
        await click(dialogs.shadow.querySelectorAll('.quick-query-section')[1]?.querySelector('.doc-edit-add'))

        const sortRemove = must(
          dialogs.shadow.querySelector<HTMLButtonElement>('.quick-query-row.sort .remove'),
          'the × of the empty sort row',
        )
        const sortSection = must(sortRemove.closest('section'), 'the sort section')

        sortRemove.focus()
        await click(sortRemove)

        expect(dialogs.shadow.querySelector('.quick-query-row.sort')).toBeNull()
        expect(focusedIn(dialogs.shadow)).toBe(sortSection.querySelector('.doc-edit-add'))

        await click(dialogs.shadow.querySelector('.doc-edit-add'))
        const filterRemove = must(
          dialogs.shadow.querySelector<HTMLButtonElement>('.quick-query-row.filter .remove'),
          'the × of the condition row',
        )
        const filterSection = must(filterRemove.closest('section'), 'the condition section')

        filterRemove.focus()
        await click(filterRemove)

        expect(focusedIn(dialogs.shadow)).toBe(filterSection.querySelector('.doc-edit-add'))
      })
    })

    it('Ask Gemini keeps the focus on its button, even when it gives up being modal and closes an open panel filter card the way the console does (2026-12-11)', async () => {
      const fake = mountFakeFilterCard()

      await withDialogHost(async (dialogs) => {
        await act(async () => {
          showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
        })
        await flushAsync()

        const ask = must(dialogs.shadow.querySelector<HTMLButtonElement>('.quick-query-ask'), 'Ask Gemini')

        ask.focus()
        await click(ask)

        expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1)
        // It was closed with an Escape sent from inside the card's form: if the cdk overlay removed it, the console's
        // filter icon would die (`closeFilterCard` in panelFilter.ts).
        expect(fake.closedBy).toBe('form')
        expect(focusedIn(dialogs.shadow)).toBe(ask)
      })
    })

    it('keeps the focus in the field when a deleted quick query was saved with Enter from it: moved to cancel, the next Enter threw away the edits and closed the form (review of the same day)', async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })

      await withDialogHost(async (dialogs) => {
        await act(async () => {
          showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
        })
        await flushAsync()

        // Deleted in another tab.
        await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
        const nameInput = must(
          dialogs.shadow.querySelector<HTMLInputElement>('.quick-query-name input'),
          'the name field',
        )

        nameInput.focus()
        await pressEnter(nameInput)

        expect(dialogs.shadow.querySelector('.doc-edit-stopped')).not.toBeNull()
        expect(focusedIn(dialogs.shadow)).toBe(nameInput)

        await pressEnter(nameInput)

        expect(dialogs.shadow.querySelector('.doc-edit-shell')).not.toBeNull()
      })
    })

    it('returns focus to the button when saving fails and it is enabled again, so that it can be pressed again', async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })
      await withDialogHost(async (dialogs) => {
        await act(async () => {
          showQuickQueryRequest({ mode: 'edit', query: NEWEST, fieldHints: [] })
        })
        await flushAsync()

        const save = must(dialogs.shadow.querySelector<HTMLButtonElement>('.doc-edit-foot .primary'), 'the save button')
        const write = vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

        save.focus()
        await click(save)

        expect(dialogs.shadow.querySelector('.doc-edit-stopped')).not.toBeNull()
        expect(save.disabled).toBe(false)
        expect(focusedIn(dialogs.shadow)).toBe(save)

        write.mockRestore()
      })
    })
  })

  describe('2026-10-27 QA', () => {
    const CREATE: Extract<Parameters<typeof showQuickQueryRequest>[0], { mode: 'create' }> = {
      mode: 'create',
      place: { project: 'demo', database: '(default)', collection: 'users' },
      fieldHints: [],
    }

    async function openForm(request: Parameters<typeof showQuickQueryRequest>[0]) {
      if (root === null) {
        await mount(<QuickQueryDialogRoot />)
      }

      await act(async () => {
        showQuickQueryRequest(request)
      })
      await flushAsync()

      return must(container.querySelector('dialog.quick-query-form'), 'the form')
    }

    /**
     * Adds one condition row and types the field, and returns that row. A new row has 'Ask' turned on (2026-11-02);
     * tests that type a value turn it off with `{ ask: false }`.
     */
    async function addFilter(dialog: Element, field: string, { ask = true }: { ask?: boolean } = {}) {
      await click(dialog.querySelector('.quick-query-section .doc-edit-add'))

      const row = must(Array.from(dialog.querySelectorAll('.quick-query-row.filter')).at(-1), 'the condition row')

      await typeInto(must(row.querySelector<HTMLInputElement>('input.field')), field)

      if (!ask) {
        await act(async () => {
          must(row.querySelector<HTMLInputElement>('.ask input'), 'the ask checkbox').click()
        })
      }

      return row
    }

    async function choose(select: HTMLSelectElement | null, value: string) {
      await act(async () => {
        must(select, 'the option').value = value
        select?.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }

    const supportRows = (dialog: Element) =>
      Array.from(dialog.querySelectorAll('.quick-query-support li')).map((item) => [
        item.className,
        item.querySelector('.where')?.textContent,
        item.querySelector('.why')?.textContent ?? null,
      ])
    const problems = (dialog: Element) =>
      Array.from(dialog.querySelectorAll('.doc-edit-problem')).map((problem) => problem.textContent)
    const save = (dialog: Element) => click(dialog.querySelector('.doc-edit-foot .primary'))

    beforeEach(async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [] })
    })

    afterEach(() => {
      act(() => {
        closeQuickQueryDialog()
      })
    })

    it('a quick query with only filters: a sort row that was added and left empty is left out on saving (before, that row had to be deleted to save)', async () => {
      const dialog = await openForm(CREATE)

      await click(dialog.querySelectorAll('.quick-query-section')[1]?.querySelector('.doc-edit-add'))
      await save(dialog)

      // With nothing at all, that is what it says: it does not ask to fill in the empty sort row.
      expect(problems(dialog)).toEqual(['Add a filter, a sort or a limit.', 'Fill in the marked fields.'])
      expect(dialog.querySelector('.quick-query-row.sort input')?.classList.contains('invalid')).toBe(false)

      const row = await addFilter(dialog, 'name')

      // A new condition row has 'Ask' turned on: instead of the value field it shows 'Asked when you run it' (since
      // 2026-11-02).
      expect(row.querySelector<HTMLInputElement>('.ask input')?.checked).toBe(true)
      expect(row.querySelector('input.value')).toBeNull()
      expect(dialog.querySelector('.quick-query-row.sort')).not.toBeNull()
      expect(supportRows(dialog).map(([className]) => className)).toEqual(['yes', 'yes'])

      await nameIt(dialog, 'Find by name')
      await save(dialog)

      const [saved] = await readQuickQueries()

      expect(saved?.filters).toEqual([{ field: 'name', op: 'eq', type: 'string', value: '', ask: true }])
      expect(saved?.sorts).toEqual([])
      expect(saved?.name).toBe('Find by name')
    })

    it('saves a list operator with null too: the value is a single null, and the text of the row comes back when the type is switched back (before, it got stuck on a field without a mark)', async () => {
      const dialog = await openForm(CREATE)
      const row = await addFilter(dialog, 'deletedAt', { ask: false })

      await choose(row.querySelector('select.op'), 'not_in')
      await typeInto(must(row.querySelector<HTMLInputElement>('input.value')), 'a, b')
      await choose(row.querySelector('select.type'), 'null')
      await choose(row.querySelector('select.type'), 'string')

      expect(row.querySelector<HTMLInputElement>('input.value')?.value).toBe('a, b')

      await choose(row.querySelector('select.type'), 'null')

      expect(supportRows(dialog).map(([className]) => className)).toEqual(['no', 'yes'])

      // The line that asks Gemini has the single value `null` too.
      await click(dialog.querySelector('.quick-query-ask'))

      expect(lastGeminiAsk().prompt.endsWith('\n- filter: deletedAt not-in [null]')).toBe(true)

      await nameIt(dialog, 'Not deleted')
      await save(dialog)

      expect((await readQuickQueries())[0]?.filters).toEqual([
        { field: 'deletedAt', op: 'not_in', type: 'null', value: 'null' },
      ])
    })

    it('the limit: the placeholder is the default 100, full-width digits are read, and saving says so even when only the limit is wrong', async () => {
      const dialog = await openForm(CREATE)
      const limit = must(dialog.querySelector<HTMLInputElement>('.quick-query-limit input'), 'the limit')

      expect(limit.placeholder).toBe('Default 100')

      await addSort(dialog, 'createdAt')
      await nameIt(dialog, 'Newest')
      await typeInto(limit, '0')
      await save(dialog)

      expect(problems(dialog)).toEqual(['Fill in the marked fields.'])
      expect(limit.getAttribute('aria-invalid')).toBe('true')
      expect(dialog.querySelector(`#${CSS.escape(limit.getAttribute('aria-describedby') ?? '')}`)?.textContent).toBe(
        'Fill in the marked fields.',
      )
      expect(await readQuickQueries()).toEqual([])
      expect(dialog.querySelector('.doc-edit-shell')).not.toBeNull()

      // Full-width input from a Japanese IME.
      await typeInto(limit, '２０')
      await save(dialog)

      expect((await readQuickQueries())[0]?.limit).toBe(20)
    })

    it("'Works in' looks at the shape to be saved: a space at the end of a field name does not rule out the panel", async () => {
      const dialog = await openForm(CREATE)
      const row = await addFilter(dialog, 'price', { ask: false })

      await choose(row.querySelector('select.op'), 'gt')
      await choose(row.querySelector('select.type'), 'number')
      await typeInto(must(row.querySelector<HTMLInputElement>('input.value')), '10')
      await addSort(dialog, 'price ')

      expect(supportRows(dialog).map(([className]) => className)).toEqual(['yes', 'yes'])

      await nameIt(dialog, 'Over 10')
      await save(dialog)

      expect((await readQuickQueries())[0]?.sorts).toEqual([{ field: 'price', direction: 'desc' }])
    })

    it("'Works in' shows only the places passed by the opener: array-contains in MongoDB compatibility is one '—' line (before, it was three ✓)", async () => {
      let dialog = await openForm({ ...CREATE, surfaces: ['editor_mongo'] })
      const row = await addFilter(dialog, 'tags', { ask: false })

      await choose(row.querySelector('select.op'), 'array_contains')
      await typeInto(must(row.querySelector<HTMLInputElement>('input.value')), 'x')

      expect(supportRows(dialog)).toEqual([
        ['no', 'Query editor', 'Not in MongoDB compatibility mode (no array-contains).'],
      ])

      act(() => {
        closeQuickQueryDialog()
      })
      dialog = await openForm({ ...CREATE, surfaces: ['editor_native'] })
      await addSort(dialog, 'createdAt')

      expect(supportRows(dialog)).toEqual([['yes', 'Query editor', null]])

      // If the opener passes none (the panel), it is Panel view and query builder: only Standard has the filter card
      // (measured 2026-10-27).
      act(() => {
        closeQuickQueryDialog()
      })
      dialog = await openForm(CREATE)
      await addSort(dialog, 'createdAt')

      expect(supportRows(dialog)).toEqual([
        ['yes', 'Panel view filter', null],
        ['yes', 'Query builder', null],
      ])
    })

    it('does not save a quick query that cannot run anywhere in this database: it says so and does not turn the save button off (decided 2026-10-27)', async () => {
      const dialog = await openForm({ ...CREATE, surfaces: ['editor_mongo'] })
      const row = await addFilter(dialog, 'tags', { ask: false })

      await choose(row.querySelector('select.op'), 'array_contains')
      await typeInto(must(row.querySelector<HTMLInputElement>('input.value')), 'x')
      await nameIt(dialog, 'Tagged')

      expect(problems(dialog)).toEqual([
        'It can’t run anywhere in this database, so it can’t be saved. Fix what “Works in” marks.',
      ])

      const saveButton = must(dialog.querySelector<HTMLButtonElement>('.doc-edit-foot .primary'), 'the save button')

      expect(saveButton.disabled).toBe(false)

      await save(dialog)
      await pressEnter(must(row.querySelector<HTMLInputElement>('input.value')))

      expect(await readQuickQueries()).toEqual([])
      expect(trackCalls.filter((call) => call.event === 'console_tool')).toEqual([])
      expect(dialog.querySelector('.doc-edit-shell')).not.toBeNull()

      // It saves when even one place works: changes the operator to equality.
      await choose(row.querySelector('select.op'), 'eq')

      expect(problems(dialog)).toEqual([])

      await save(dialog)

      expect((await readQuickQueries()).map((query) => query.filters[0]?.op)).toEqual(['eq'])
    })

    it('a saved quick query that cannot run anywhere has to be fixed before it can be saved, but it can be deleted', async () => {
      const stuck = quick({
        id: 'stuck',
        database: 'mongo',
        sorts: [],
        filters: [{ field: 'tags', op: 'array_contains', type: 'string', value: 'x' }],
      })
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [stuck] })

      const dialog = await openForm({ mode: 'edit', query: stuck, fieldHints: [], surfaces: ['editor_mongo'] })

      await save(dialog)

      expect(problems(dialog)).toContain(
        'It can’t run anywhere in this database, so it can’t be saved. Fix what “Works in” marks.',
      )
      expect((await readQuickQueries()).map((query) => query.id)).toEqual(['stuck'])

      const remove = must(dialog.querySelector<HTMLButtonElement>('.quick-query-remove'), 'the delete button')

      await click(remove)
      await click(remove)

      expect(await readQuickQueries()).toEqual([])
    })

    it('the delete confirmation is released by editing or leaving the button, and two presses in a row delete', async () => {
      await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })

      const dialog = await openForm({ mode: 'edit', query: NEWEST, fieldHints: [] })
      const remove = must(dialog.querySelector<HTMLButtonElement>('.quick-query-remove'), 'the delete button')

      await click(remove)
      expect(remove.textContent).toBe('Delete it?')

      await typeInto(must(dialog.querySelector<HTMLInputElement>('.quick-query-limit input')), '5')
      expect(remove.textContent).toBe('Delete')

      await click(remove)
      expect((await readQuickQueries()).map((query) => query.id)).toEqual(['newest'])

      await act(async () => {
        remove.focus()
        dialog.querySelector<HTMLInputElement>('.quick-query-name input')?.focus()
      })
      expect(remove.textContent).toBe('Delete')

      await click(remove)
      await click(remove)
      expect(await readQuickQueries()).toEqual([])
    })
  })
})

describe('the asked fields: AskForm', () => {
  const TWO_ASKED = quick({
    id: 'two',
    name: 'Age and name',
    sorts: [],
    filters: [
      { field: 'age', op: 'gte', type: 'number', value: '', ask: true },
      { field: 'name', op: 'eq', type: 'string', value: '', ask: true },
    ],
  })
  const badFirst = () =>
    vi.fn(async (_values: string[]): Promise<QuickRunResult> => ({ ok: false, reason: 'value', askedIndex: 0 }))

  it('focuses the field with a wrong value after it is enabled again (2026-10-27 QA: before, the focus was given to a disabled field and had no effect)', async () => {
    const onRun = badFirst()
    await mount(<AskForm query={TWO_ASKED} onRun={onRun} onCancel={() => {}} />)

    const [age, name] = Array.from(container.querySelectorAll<HTMLInputElement>('.quick-ask input'))

    await typeInto(must(age), 'x')
    await typeInto(must(name), 'Ann')
    must(name).focus()
    await pressEnter(must(name))

    expect(onRun).toHaveBeenCalledWith(['x', 'Ann'])
    expect(document.activeElement).toBe(age)
    expect(age?.disabled).toBe(false)
    expect(age?.classList.contains('invalid')).toBe(true)
  })

  it('scrolls the box down by as much as the reason line is outside its scroll area (2026-10-27 QA)', async () => {
    await mount(
      <div className="body" style={{ overflowY: 'auto' }}>
        <AskForm query={BY_NAME} onRun={badFirst()} onCancel={() => {}} />
      </div>,
    )

    const body = must(container.querySelector<HTMLElement>('.body'), 'the list of the box')
    const ask = must(container.querySelector<HTMLElement>('.quick-ask'), 'the asked field')

    body.getBoundingClientRect = () => rectOf(300, 797)
    // The reason line makes it 20px taller, past the bottom of the box.
    ask.getBoundingClientRect = () => rectOf(740, ask.querySelector('.quick-problem') === null ? 797 : 817)
    body.scrollTop = 120

    const input = must(ask.querySelector<HTMLInputElement>('input'), 'the field')

    await typeInto(input, 'Ann')
    await pressEnter(input)

    expect(ask.querySelector('.quick-problem')?.textContent).toBe('That value doesn’t fit this filter’s type.')
    expect(body.scrollTop).toBe(140)
  })
})

describe('one sentence for why it could not run: failureText', () => {
  it('editor: a document path or an empty segment uses the words of the editor builder, and a disabled Run button is told apart from one that was not found', async () => {
    setUrl('https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=editor-view')
    await mount(<QuickQueryButton surface="editor" />)

    const lines: (string | null | undefined)[] = []

    for (const reason of ['document_path', 'empty_segment', 'run_disabled', 'run_button']) {
      mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason } as never)
      await click(container.querySelector('.quick-query-button'))
      await click(container.querySelectorAll('.quick-pop .quick-chip-run')[0])
      lines.push(container.querySelector('.quick-problem')?.textContent)
    }

    expect(lines).toEqual([
      "That's a document path",
      'Empty part in the path',
      'The query is in the editor, but the console’s Run button is disabled. Run it there once it’s enabled.',
      'The query is in the editor, but the console’s Run button wasn’t found. Run it there.',
    ])
  })

  it('query builder: the list limits of Standard', async () => {
    mocks.runQuickQuery.mockResolvedValueOnce({ ok: false, reason: 'builder_values' } as never)
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    await click(container.querySelector('.quick-query-button'))
    await click(container.querySelectorAll('.quick-pop .quick-chip-run')[0])

    expect(container.querySelector('.quick-problem')?.textContent).toBe(
      'The query builder takes up to 10 not-in values and up to 30 in / array-contains-any combinations.',
    )
    expect(container.querySelector('.quick-pop')?.classList.contains('open')).toBe(true)
  })
})

describe('analytics: names, fields and values are not sent', () => {
  /** The properties of an event, without the two languages (they are added to every console event). */
  function eventsOf(event: string) {
    return trackCalls
      .filter((call) => call.event === event)
      .map(({ props: { console_lang: _console, ui_lang: _ui, ...props } }) => props)
  }

  it('ui_view quick_queries: with the screen, when the card opens in the panel, and when the box opens in the query builder and editor', async () => {
    await mount(
      <QuickQueryBar
        card={document.createElement('fire-card')}
        trigger={document.body}
        place={{ project: 'demo', database: '(default)', collection: 'users' }}
      />,
    )
    await act(async () => {
      root?.unmount()
    })

    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    expect(eventsOf('ui_view')).toEqual([{ ui: 'quick_queries', screen: 'firestore_panel' }])

    await click(container.querySelector('.quick-query-button'))
    await act(async () => {
      root?.unmount()
    })

    // Editor: without a last run and without Native's view switch, it is MongoDB compatibility.
    setUrl('https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=editor-view')
    await mount(<QuickQueryButton surface="editor" />)
    await click(container.querySelector('.quick-query-button'))
    await flushAsync()

    expect(eventsOf('ui_view')).toEqual([
      { ui: 'quick_queries', screen: 'firestore_panel' },
      { ui: 'quick_queries', screen: 'firestore' },
      { ui: 'quick_queries', screen: 'firestore_mongo' },
    ])
  })

  it('ui_view quick_query_dialog has mode each time the form opens (and from when creating), and console_tool quick_query_edit has outcome and name_source on each save and delete (and from when creating)', async () => {
    // There is a license, so that creating two is not blocked by the free number (1).
    fakeBrowser.reset()
    trackCalls = stubBackground({ license: { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 } })
    await fakeBrowser.storage.local.set({ [QUICK_QUERIES_KEY]: [NEWEST] })
    await mount(<QuickQueryDialogRoot />)

    const open = async (request: Parameters<typeof showQuickQueryRequest>[0]) => {
      await act(async () => {
        showQuickQueryRequest(request)
      })
      await flushAsync()

      return must(container.querySelector('dialog.quick-query-form'), 'the form')
    }
    const save = async (dialog: Element) => {
      await click(dialog.querySelector('.doc-edit-foot .primary'))
      await flushAsync()
    }
    const create: Parameters<typeof showQuickQueryRequest>[0] = {
      mode: 'create',
      place: { project: 'demo', database: '(default)', collection: 'users' },
      fieldHints: [],
    }

    // The name exactly as Gemini made it.
    let dialog = await open(create)
    await addSort(dialog, 'createdAt')
    await click(dialog.querySelector('.quick-query-ask'))
    await lastGeminiAsk().phase({ phase: 'answered', text: 'Newest first' })
    await save(dialog)

    // A name typed by the user.
    dialog = await open(create)
    await addSort(dialog, 'updatedAt')
    await typeInto(must(dialog.querySelector<HTMLInputElement>('.quick-query-name input')), 'Secret name')
    await save(dialog)

    // "Save current filter": the form filled with that filter. Only the name is typed.
    dialog = await open({ ...create, draft: { filters: [], sorts: [{ field: 'updatedAt', direction: 'desc' }] } })
    await typeInto(must(dialog.querySelector<HTMLInputElement>('.quick-query-name input')), 'Secret name')
    await save(dialog)

    // Editing and deleting.
    dialog = await open({ mode: 'edit', query: NEWEST, fieldHints: [] })
    await save(dialog)

    dialog = await open({ mode: 'edit', query: NEWEST, fieldHints: [] })
    await click(dialog.querySelector('.quick-query-remove'))
    await click(dialog.querySelector('.quick-query-remove'))
    await flushAsync()

    expect(eventsOf('ui_view')).toEqual([
      { ui: 'quick_query_dialog', mode: 'create', from: 'new' },
      { ui: 'quick_query_dialog', mode: 'create', from: 'new' },
      { ui: 'quick_query_dialog', mode: 'create', from: 'current_filter' },
      { ui: 'quick_query_dialog', mode: 'edit' },
      { ui: 'quick_query_dialog', mode: 'edit' },
    ])
    expect(eventsOf('console_tool')).toEqual([
      { tool: 'quick_query_edit', outcome: 'created', name_source: 'ai', from: 'new' },
      { tool: 'quick_query_edit', outcome: 'created', name_source: 'typed', from: 'new' },
      { tool: 'quick_query_edit', outcome: 'created', name_source: 'typed', from: 'current_filter' },
      { tool: 'quick_query_edit', outcome: 'updated', name_source: 'typed' },
      { tool: 'quick_query_edit', outcome: 'removed' },
    ])
    expect(JSON.stringify(trackCalls)).not.toMatch(/Secret name|createdAt|updatedAt|Newest first/)
  })
})

describe('the natural language field and "Save current filter" (2026-12-11)', () => {
  const PLACE = { project: 'demo', database: '(default)', collection: 'users' }

  async function mountInCard(fake: FakeFilterCard, isOpenedByUs = false): Promise<ShadowRoot> {
    const host = document.createElement('firexport-firestore-quick-query-bar')
    const shadow = host.attachShadow({ mode: 'open' })
    container = document.createElement('div')
    shadow.append(container)
    fake.body.prepend(host)
    root = createRoot(container)

    await act(async () => {
      root?.render(<QuickQueryBar card={fake.card} trigger={document.body} place={PLACE} isOpenedByUs={isOpenedByUs} />)
    })
    await flushAsync()

    return shadow
  }

  /**
   * The console's Gemini panel: open (`.is-open`), with one input. Its width is the 600px of the fake
   * `geminiPanelInset`. It has to be there before ours appears (as in the console).
   */
  function mountGeminiPanel(): { sidebar: HTMLElement; input: HTMLTextAreaElement } {
    const panel = document.createElement('helios-modal')
    const sidebar = document.createElement('fire-m3-sidebar')
    const input = document.createElement('textarea')

    sidebar.className = 'is-open'
    sidebar.append(input)
    panel.append(sidebar)
    document.body.append(panel)

    return { sidebar, input }
  }

  /**
   * Wraps the card in a cdk pane as in the console and puts a transparent backdrop before it (measured 2026-12-11: one
   * popover box holds the backdrop and the pane side by side). Returns the backdrop.
   */
  function wrapInPane(fake: FakeFilterCard): HTMLElement {
    const overlay = must(fake.card.parentElement, 'the overlay')
    const box = document.createElement('div')
    const backdrop = document.createElement('div')
    const pane = document.createElement('div')

    box.className = 'cdk-overlay-popover cdk-overlay-connected-position-bounding-box'
    backdrop.className = 'cdk-overlay-backdrop cdk-overlay-transparent-backdrop'
    pane.className = 'cdk-overlay-pane'
    box.append(backdrop, pane)
    overlay.append(box)
    pane.append(fake.card)

    return backdrop
  }

  async function setClass(element: Element, className: string) {
    await act(async () => {
      element.className = className
    })
    await flushAsync()
  }

  async function pointerdown(element: EventTarget) {
    await act(async () => {
      element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }))
    })
  }

  async function askIn(input: HTMLInputElement, text: string) {
    await typeInto(input, text)
    await keydown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1))
  }

  /**
   * As if the console had drawn a filter in the card: the chosen field pill, the value row, and the query text at the
   * bottom of the card (the shape measured on 2026-12-11).
   */
  async function fillCard(card: Element, field: string, value: string, clause: string) {
    await act(async () => {
      card.insertAdjacentHTML(
        'afterbegin',
        `<div class="selected-field-name"><span class="content">${field}</span></div><div class="filter-value-input-wrapper"><div class="value-input"><input></div></div><div class="query-reflector"><code>.collection("users")</code><code class="clause">${clause}</code></div>`,
      )
      must(card.querySelector<HTMLInputElement>('.value-input input')).value = value
    })
    // The observation of the card is read one tick later.
    await flushAsync()
    await flushAsync()
  }

  it('panel: "Save current filter" only when the card has a filter in it (a dashed pill after +), and pressing it opens a new form filled with that filter', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)

    expect(shadow.querySelector('.quick-save-current')).toBeNull()

    await fillCard(fake.card, 'age', '30', '.where("age", ">=", 30)')

    const save = must(shadow.querySelector<HTMLElement>('.quick-save-current'), 'Save current filter')

    expect(save.textContent).toBe('Save current filter')
    expect(save.closest('.quick-chip')?.previousElementSibling?.querySelector('.quick-add')).not.toBeNull()

    await click(save)

    expect(mocks.startCreateQuickQuery).toHaveBeenCalledWith(PLACE, expect.any(Array), save, undefined, {
      filters: [{ field: 'age', op: 'gte', type: 'number', value: '30' }],
      sorts: [],
    })
  })

  it('panel: with the natural language field empty ↑ is off, and typing and pressing Enter asks Gemini for that collection with the card left open', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)
    const input = must(shadow.querySelector<HTMLInputElement>('.quick-question input'), 'the natural language field')

    expect(input.placeholder).toBe('What are you looking for?')
    expect(shadow.querySelector<HTMLButtonElement>('.quick-question-send')?.disabled).toBe(true)

    await typeInto(input, 'oldest first')

    expect(shadow.querySelector('.quick-question-send')?.classList.contains('ready')).toBe(true)

    await keydown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1))

    expect(fake.closedBy).toBeNull()
    expect(fake.card.isConnected).toBe(true)
    expect(lastGeminiAsk().prompt).toContain('Collection: users')
    expect(lastGeminiAsk().prompt).toContain('Request: oldest first')
  })

  it('panel: while asking, the card stays open with the field locked, ■ and the waiting line, and ■ stops it', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)

    await typeInto(must(shadow.querySelector<HTMLInputElement>('.quick-question input')), 'oldest first')
    await keydown(must(shadow.querySelector('.quick-question input')), { key: 'Enter' })
    await vi.waitFor(() => expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1))

    expect(shadow.querySelector<HTMLInputElement>('.quick-question input')?.readOnly).toBe(true)
    expect(shadow.querySelector('.quick-question-line.waiting')?.textContent).toBe('Waiting for Gemini…')

    await click(shadow.querySelector('.quick-question-send.stop'))

    expect(lastGeminiAsk().signal.aborted).toBe(true)
    expect(shadow.querySelector('.quick-question-send.stop')).toBeNull()
    expect(shadow.querySelector<HTMLInputElement>('.quick-question input')?.value).toBe('oldest first')
  })

  it('panel: the query of the answer closes Gemini and is put into that open card and applied', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)

    await askIn(must(shadow.querySelector<HTMLInputElement>('.quick-question input')), 'oldest first')
    await lastGeminiAsk().phase({ phase: 'answering', text: '{"sorts":[{"field":"createdAt","direction":"asc"}]}' })
    await vi.waitFor(() => expect(mocks.executeQuickQuery).toHaveBeenCalledTimes(1))

    expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
    expect(mocks.executeQuickQuery).toHaveBeenCalledWith(
      { filters: [], sorts: [{ field: 'createdAt', direction: 'asc' }] },
      { surface: 'panel', card: fake.card },
    )
    // It was not reopened: on the path that closes an open card and presses the icon (`openFilterCard`), the card would
    // have closed by way of the form.
    expect(fake.closedBy).toBeNull()
  })

  it('panel: when the answer is not a query, shows the reason below the typed words in that open card, without reopening the card and leaving the Gemini panel open', async () => {
    const fake = mountFakeFilterCard()
    const shadow = await mountInCard(fake)

    await askIn(must(shadow.querySelector<HTMLInputElement>('.quick-question input')), 'every user born today')
    await lastGeminiAsk().phase({ phase: 'answered', text: 'Dates can’t be used in this query.' })
    await flushAsync()

    expect(fake.closedBy).toBeNull()
    expect(shadow.querySelector('.quick-question-line.error')?.textContent).toBe('Couldn’t turn that into a query')
    expect(shadow.querySelector<HTMLInputElement>('.quick-question input')?.value).toBe('every user born today')
    expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
  })

  it('panel: the Gemini panel can be used while the card is open: the area of the open panel is cut out of the backdrop, Escape inside the panel leaves the card, and Escape on <body> closes it the way the console does', async () => {
    const gemini = mountGeminiPanel()
    const fake = mountFakeFilterCard()
    const backdrop = wrapInPane(fake)

    await mountInCard(fake)

    expect(backdrop.style.getPropertyValue('clip-path')).toBe('inset(0 600px 0 0)')

    // The panel closed: the backdrop is restored (pressing the rail closes the card, as the console does). When the
    // panel opens again, it is cut out again.
    await setClass(gemini.sidebar, 'is-closed')

    expect(backdrop.style.getPropertyValue('clip-path')).toBe('')

    await setClass(gemini.sidebar, 'is-open')

    expect(backdrop.style.getPropertyValue('clip-path')).toBe('inset(0 600px 0 0)')

    // Escape in Gemini's input: if it got to the cdk on `<body>`, the card would be removed and the icon would die
    // (`overlay` in the fake, measured 2026-12-11).
    await keydown(gemini.input, { key: 'Escape' })

    expect(fake.closedBy).toBeNull()
    expect(fake.card.isConnected).toBe(true)

    // Pressing an empty part of the panel moves the focus to `<body>`: that Escape is sent again from inside the
    // console's form.
    await keydown(document.body, { key: 'Escape' })

    expect(fake.closedBy).toBe('form')

    // When the row is taken down (the card closed), the backdrop is restored.
    await act(async () => {
      root?.unmount()
    })
    root = null

    expect(backdrop.style.getPropertyValue('clip-path')).toBe('')
  })

  it('panel: a card that we reopened does not count as opened by the user (ui_view)', async () => {
    await mountInCard(mountFakeFilterCard(), true)

    expect(trackCalls.filter((call) => call.event === 'ui_view')).toEqual([])
  })

  it('query builder: "Save current filter" when the last run in the URL has a condition or a sort, and none with only a limit', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector('.quick-save-current')).toBeNull()

    await click(container.querySelector('.quick-query-button'))
    setUrl(
      `${PANEL_URL}?view=query-view&scopeType=collection&scopeName=%2Fusers&query=${encodeURIComponent('2|WH|1|3/age|GTE|NUM|2/30|ORD|3/age|DESC')}`,
    )
    await click(container.querySelector('.quick-query-button'))

    const save = must(container.querySelector<HTMLElement>('.quick-pop .quick-save-current'), 'Save current filter')

    await click(save)

    expect(mocks.startCreateQuickQuery).toHaveBeenCalledWith(PLACE, expect.any(Array), save, ['panel', 'builder'], {
      filters: [{ field: 'age', op: 'gte', type: 'number', value: '30' }],
      sorts: [{ field: 'age', direction: 'desc' }],
    })
  })

  it('query builder: the box stays open while asking (the field is locked, with ■), and when the answer is not a query, the reason shows below the typed words in that box', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))

    const views = trackCalls.filter((call) => call.event === 'ui_view').length

    await askIn(
      must(container.querySelector<HTMLInputElement>('.quick-pop .quick-question input'), 'the natural language field'),
      'every user born today',
    )

    expect(container.querySelector('.quick-pop.open')).not.toBeNull()
    expect(container.querySelector<HTMLInputElement>('.quick-pop .quick-question input')?.readOnly).toBe(true)
    expect(container.querySelector('.quick-pop .quick-question-send.stop')).not.toBeNull()
    expect(lastGeminiAsk().prompt).toContain('- The document ID is the field __name__.')

    await lastGeminiAsk().phase({ phase: 'answered', text: 'Dates can’t be used in this query.' })
    await flushAsync()

    expect(container.querySelector('.quick-pop.open')).not.toBeNull()
    // It stayed open and was not reopened, so the ui_view sent on each opening is not sent again.
    expect(trackCalls.filter((call) => call.event === 'ui_view')).toHaveLength(views)
    expect(container.querySelector('.quick-pop .quick-question-line.error')?.textContent).toBe(
      'Couldn’t turn that into a query',
    )
    expect(container.querySelector<HTMLInputElement>('.quick-pop .quick-question input')?.value).toBe(
      'every user born today',
    )
    expect(mocks.closeGeminiPanel).not.toHaveBeenCalled()
  })

  it('query builder: once the answer holds a query (even before it is finished), closes Gemini and runs it in that scope, and when it has run the box closes and the field is emptied', async () => {
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))

    const input = must(
      container.querySelector<HTMLInputElement>('.quick-pop .quick-question input'),
      'the natural language field',
    )

    await typeInto(input, 'oldest first')
    await keydown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(mocks.askConsoleGemini).toHaveBeenCalledTimes(1))
    await lastGeminiAsk().phase({ phase: 'answering', text: '{"sorts":[{"field":"createdAt","direction":"asc"}]}' })
    await vi.waitFor(() => expect(mocks.executeQuickQuery).toHaveBeenCalledTimes(1))

    expect(mocks.closeGeminiPanel).toHaveBeenCalledTimes(1)
    expect(mocks.executeQuickQuery).toHaveBeenCalledWith(
      { filters: [], sorts: [{ field: 'createdAt', direction: 'asc' }] },
      expect.objectContaining({ surface: 'builder' }),
    )

    await flushAsync()

    expect(container.querySelector('.quick-pop.open')).toBeNull()

    await click(container.querySelector('.quick-query-button'))

    expect(container.querySelector<HTMLInputElement>('.quick-pop .quick-question input')?.value).toBe('')
  })

  it('query builder: pressing inside the Gemini panel or Escape there while asking leaves the box open, and if it was closed by a press outside, it reopens when it could not run', async () => {
    const gemini = mountGeminiPanel()

    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    await click(container.querySelector('.quick-query-button'))
    await askIn(
      must(container.querySelector<HTMLInputElement>('.quick-pop .quick-question input'), 'the natural language field'),
      'every user born today',
    )

    await pointerdown(gemini.input)
    await keydown(gemini.input, { key: 'Escape' })

    expect(container.querySelector('.quick-pop.open')).not.toBeNull()

    await pointerdown(document.body)

    expect(container.querySelector('.quick-pop.open')).toBeNull()

    await lastGeminiAsk().phase({ phase: 'answered', text: 'Dates can’t be used in this query.' })
    await flushAsync()

    expect(container.querySelector('.quick-pop.open')).not.toBeNull()
    expect(container.querySelector('.quick-pop .quick-question-line.error')?.textContent).toBe(
      'Couldn’t turn that into a query',
    )
  })

  it('query builder: with the Gemini panel open the box is to its left, and it is measured again when the panel opens and closes', async () => {
    const gemini = mountGeminiPanel()

    await setClass(gemini.sidebar, 'is-closed')
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)

    const button = must(container.querySelector<HTMLButtonElement>('.quick-query-button'))
    const rect = { left: 700, top: 200, bottom: 240, right: 800 }

    button.getBoundingClientRect = () =>
      ({ ...rect, width: 100, height: 40, x: rect.left, y: rect.top, toJSON: () => rect }) as DOMRect

    await click(button)

    const pop = must(container.querySelector<HTMLElement>('.quick-pop'))
    // The box is 380px and the margin 16px (POP_WIDTH_PX and VIEWPORT_MARGIN_PX in QuickQueryButton.tsx).
    const leftOf = (right: number) => `${Math.max(16, Math.min(rect.left, right - 380 - 16))}px`

    expect(pop.style.left).toBe(leftOf(window.innerWidth))

    await setClass(gemini.sidebar, 'is-open')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(pop.style.left).toBe(leftOf(window.innerWidth - 600))
    expect(pop.classList.contains('open')).toBe(true)

    await setClass(gemini.sidebar, 'is-closed')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect(pop.style.left).toBe(leftOf(window.innerWidth))
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  const PLACE = { project: 'demo', database: '(default)', collection: 'users' }

  async function turn(key: Parameters<typeof setFeatureOn>[0], isOn: boolean) {
    await act(async () => {
      await setFeatureOn(key, isOn)
    })
  }

  it('filter card: with quick queries off, only the natural language field and the logo remain, and with "Query in plain words" off, only the pills', async () => {
    await startFeatureSwitches()
    setUrl(PANEL_URL)
    await mount(<QuickQueryBar card={document.createElement('fire-card')} trigger={document.body} place={PLACE} />)

    await turn('firestore/collection/quick-query', false)
    expect(container.querySelector('.quick-question input')).not.toBeNull()
    expect(container.querySelector('.quick-head .title')).toBeNull()
    expect(container.querySelector('.quick-head .brand')).not.toBeNull()
    expect(container.querySelector('.quick-chips')).toBeNull()
    expect(container.querySelector('.quick-foot')).toBeNull()

    await turn('firestore/collection/quick-query', true)
    await turn('firestore/collection/query-in-words', false)
    expect(container.querySelector('.quick-question')).toBeNull()
    expect(container.querySelector('.quick-head .title')?.textContent).toBe('Quick queries')
    expect(container.querySelectorAll('.quick-chip-run')).toHaveLength(3)
    expect(container.querySelector('.quick-foot')).not.toBeNull()
  })

  it('the box of the query builder: with "Query in plain words" off, only that field is removed', async () => {
    await startFeatureSwitches()
    setUrl(BUILDER_URL)
    await mount(<QuickQueryButton surface="builder" />)
    expect(container.querySelector('.quick-pop .quick-question')).not.toBeNull()

    await turn('firestore/collection/query-in-words', false)
    expect(container.querySelector('.quick-pop .quick-question')).toBeNull()
    expect(container.querySelector('.quick-pop .quick-head .title')?.textContent).toBe('Quick queries')

    // The quick query switch of the filter card does not apply here.
    await turn('firestore/collection/quick-query', false)
    await click(container.querySelector('.quick-query-button'))
    expect(container.querySelectorAll('.quick-pop .quick-chip-run').length).toBeGreaterThan(0)
  })
})
