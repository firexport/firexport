/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { EditorBuilderButton } from '../entrypoints/app.content/firestore/EditorBuilder'
import { focusEditor, readEditorText, writeEditorText } from '../entrypoints/app.content/firestore/consoleEditor'
import { resetEditorBuilderStore } from '../entrypoints/app.content/firestore/editorBuilderStore'
import { mongoCode } from '../entrypoints/app.content/firestore/editorMongo'
import { nativeCode } from '../entrypoints/app.content/firestore/editorNative'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'
import { query } from './helpers/editorQueries'
import { stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// **This is a regression test.** The screen and behavior of the Enterprise query editor's builder
// (firestore/EditorBuilder.tsx, 2026-09-25; fifth version 2026-09-26). The gate is covered by
// checkAndRenderEditorBuilder.gate.test.ts, the checks on each card and the rules for making the text by the
// editorQuery, editorNative, editorMongo and editorCode tests, the fields each card receives by pipelineShape.test.ts,
// and the way of writing into the console's editor by consoleEditor.test.ts. Here they are joined **for real**
// (editorQuery, editorCode and pipelineShape are not replaced with fakes) to pin the intended behavior.
//
// The fifth version (the builder is a dialog that opens and closes, and the query is a list of stages):
//
// - The `Query builder` button next to `Save` in the editor card opens the dialog (`<dialog>`). **It opens only on a
//   press**: it is closed when attached, as passes go by, when the console redraws the editor and after a reload (the
//   console's default screen is not changed, the same rule as in the second version). ×, Cancel, Esc (not while an IME
//   is composing) and a press on the dark backdrop close it, and the form is kept after closing (session). Opening
//   moves the focus to the first field, closing to the button. If the database in the URL changes while the dialog is
//   open, it closes. CodeMirror is not hidden.
// - The query is a source + a list of cards. The `+ Add stage` menu adds a card at the end (before the last card if
//   that is a Limit) and focuses its first field, the up and down buttons and drag and drop change the order, and ×
//   removes. The fields a card receives are those the card before it puts out: a Where after a summary has only the
//   grouping fields and aliases, without the document ID.
// - A card that cannot become text is left out of the preview, and the footer says `N stage(s) left out of the query`.
//   If there is a problem, Insert does not insert but goes to the field of the first problem in list order.
// - Carried over from the fourth version: **the editor's text is the source of truth. The builder does not read it and
//   writes only through Insert** (one paste). Inserting closes the dialog and focuses the editor. There is no shortcut
//   for running (Mod+Enter does nothing anywhere). The source and the fields are a select when the list is known and an
//   input when it is not (the user is not told to fill the list). When a list appears, the input becomes a select that
//   keeps the typed value, and the focus follows.
// - Fields are learned from the runs the user makes, **even while the dialog is closed** (as long as the button is
//   attached). Nothing is learned from a run that changed the shape of the result (for Native, an allowlist of request
//   stages; for Mongo, the result fields of the last inserted query).
// - Analytics carry only the screen and what was done. Field names, values, paths and text are not sent.
//
// The premise is what was measured on 2026-09-25 (see the header comment of consoleEditor.ts): the editor's DOM, and
// that `Mod-a` + `paste` replaces the whole document. happy-dom does not run CodeMirror, so `emulateCodeMirror`
// imitates only the two behaviors confirmed that day (the same as in consoleEditor.test.ts; test files do not import
// each other). The button's host is put where the gate attaches it (the end of the button box). Runs are imitated by
// `saveRun` (the shape the interceptor passes on: the user ran it in the editor).
//
// **What this does not prove:** happy-dom's `showModal()` only sets the `open` attribute, so the top layer, the
// covering of the page (inert), the Tab trap, the browser's Esc (`cancel`), and `<dialog>` being the target of a press
// on `::backdrop` are not proven here (for Esc and backdrop presses the events are dispatched directly, and only our
// handling is checked). Neither are the layout (two columns, 880px, cards wrapping, the place of the drop line), the
// real event order of HTML5 dragging (here dragstart, dragover and drop are dispatched by hand; there is no
// `DragEvent`, so a `dataTransfer` is put on a MouseEvent), whether a closed select fires change on every key and
// `showPicker()` opens the list inside the console's shadow root, whether CodeMirror takes the focus moved to
// `.cm-content` after Insert, and the stage names of Native requests (`select` and so on; `saveRun` carries the names
// measured on 2026-09-26). All of these can only be seen in a browser.

// Writing and focusing are **real**, and the number of calls is observed (importOriginal is spread and wrapped).
// `readEditorText` is wrapped to see whether the builder calls it; the read-back of `writeEditorText` is a call inside
// the module and is not caught here.
vi.mock('../entrypoints/app.content/firestore/consoleEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../entrypoints/app.content/firestore/consoleEditor')>()

  return {
    ...actual,
    writeEditorText: vi.fn(actual.writeEditorText),
    readEditorText: vi.fn(actual.readEditorText),
    focusEditor: vi.fn(actual.focusEditor),
  }
})

const PROJECT = 'https://console.firebase.google.com/project/firexport-test/firestore/databases'
const NATIVE_URL = `${PROJECT}/enerprise-mode/data?view=editor-view`
const MONGO_URL = `${PROJECT}/enter-mongo/data`
const OTHER_DATABASE_URL = `${PROJECT}/other-db/data?view=editor-view`
const NATIVE_DATABASE = 'projects/firexport-test/databases/enerprise-mode'
const MONGO_DATABASE = 'projects/firexport-test/databases/enter-mongo'
const HOST = 'firexport-firestore-editor-builder'

/** A query the user wrote by hand in Code. The builder does not read this text. */
const NATIVE_TEXT = [
  'db.pipeline()',
  '  .collection("hand_written")',
  '  .where(field("qty").greaterThan(10))',
  '  .unnest(field("tags"))',
  '  .limit(7)',
]

/**
 * The fields in the result of running `fx_basic` (the shape of the seed data). The options of the field inputs come
 * from here.
 */
const BASIC_FIELDS: { [key: string]: ValueObj } = {
  qty: { integerValue: '3' },
  price: { doubleValue: 1.5 },
  name: { stringValue: 'x' },
  status: { stringValue: 'open' },
  active: { booleanValue: true },
}

const BASIC_NAMES = ['active', 'name', 'price', 'qty', 'status']

/** Fields and phrases that existed up to the fourth version. In the fifth version they are nowhere. */
const GONE = ['Run the query', 'to list fields', 'No fields in this', 'Open the collection', 'Not used with summaries']

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function lineHtml(line: string): string {
  return line === '' ? '<div class="cm-line"><br></div>' : `<div class="cm-line">${escapeHtml(line)}</div>`
}

/**
 * The inside of the explorer (mat-drawer): breadcrumbs (the first is the root) and a list. At the root the list holds
 * the top-level collections.
 */
function explorerHtml(crumbs: string[], items: string[]): string {
  const crumbHtml = [
    '<span class="crumb-text crumb-root">루트</span>',
    ...crumbs.map((crumb) => `<span class="crumb-text">${crumb}</span>`),
  ].join('')
  const itemHtml = items
    .map(
      (item) =>
        `<fire-list-with-navigation-link><a class="nav-link-btn"><div class="link-text-container"><span class="value">${item}</span></div></a></fire-list-with-navigation-link>`,
    )
    .join('')

  return `<fire-breadcrumbs>${crumbHtml}</fire-breadcrumbs>${itemHtml}`
}

type EditorOptions = { dialect?: 'native' | 'mongo'; lines?: string[]; crumbs?: string[]; items?: string[] }

/**
 * The measured editor DOM, reduced (the same selectors as drawConsole in consoleEditor.test.ts). Every call gives a new
 * editor element.
 */
function drawEditor(options: EditorOptions = {}) {
  const { dialect = 'native', lines = NATIVE_TEXT, crumbs = [], items = [] } = options
  const viewToggle =
    dialect === 'native'
      ? '<div class="fire-canvas-bar-right"><mat-button-toggle-group><mat-button-toggle>패널 뷰</mat-button-toggle><mat-button-toggle>쿼리 편집기</mat-button-toggle></mat-button-toggle-group></div>'
      : ''

  document.body.innerHTML = `
    ${viewToggle}
    <f7e-single-panel-data-explorer>
      <mat-drawer-container>
        <mat-drawer>${explorerHtml(crumbs, items)}</mat-drawer>
        <mat-drawer-content><div class="content">
          <fire-card-action-bar><div class="fire-card-action-bar">
            <fire-explorer-card-left-actions><button class="mat-mdc-outlined-button"><mat-icon>save</mat-icon> 저장 </button></fire-explorer-card-left-actions>
            <fire-card-action-bar-primary-action><fire-explorer-card-actions>
              <button class="mdc-button mat-mdc-raised-button mat-primary"><mat-icon class="mat-icon">play_circle</mat-icon><span class="mdc-button__label"> 실행 </span></button>
            </fire-explorer-card-actions></fire-card-action-bar-primary-action>
          </div></fire-card-action-bar>
          <fire-explorer-card-editor>
            <fs-pipelines-evaluator></fs-pipelines-evaluator>
            <fire-code-mirror style="flex: 1 1 0px;"><div class="cm-editor"><div class="cm-scroller">
              <div class="cm-content" contenteditable="true" role="textbox">${lines.map(lineHtml).join('')}</div>
            </div></div></fire-code-mirror>
          </fire-explorer-card-editor>
        </div></mat-drawer-content>
      </mat-drawer-container>
    </f7e-single-panel-data-explorer>`
}

/** Moves only the explorer (the user clicked a collection in it). The editor's text stays the same (measured). */
function setExplorer({ crumbs = [], items = [] }: { crumbs?: string[]; items?: string[] }) {
  const drawer = document.querySelector('f7e-single-panel-data-explorer mat-drawer')

  if (!drawer) {
    throw new Error('no explorer')
  }

  drawer.innerHTML = explorerHtml(crumbs, items)
}

/**
 * One run of this database finished (the shape the interceptor passes on). The result documents are `path → fields`.
 * `stages` are the stage names of the request: by default a single Native collection (`collection`), and for Mongo a
 * single `iql` that carries the editor's text.
 */
function saveRun(
  docs: { [path: string]: { [key: string]: ValueObj } },
  database = NATIVE_DATABASE,
  stages = [database === MONGO_DATABASE ? 'iql' : 'collection'],
) {
  saveRunResults(
    Object.entries(docs).map(([path, fields]) => ({ name: `${database}/documents/${path}`, fields })),
    database,
    stages,
  )
}

/**
 * A run that carries the results as given, to imitate rows without a `name`, such as a summary (measured: the
 * native-aggregate fixture).
 */
function saveRunResults(results: object[], database: string, stages: string[]) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: JSON.stringify({
        structuredPipeline: { pipeline: { stages: stages.map((name) => ({ name, args: [] })) } },
      }),
      firestorePipelineText: JSON.stringify([{ results }]),
    },
    {} as any,
  )
}

function content(): HTMLElement {
  const element = document.querySelector<HTMLElement>('fire-explorer-card-editor .cm-content')

  if (!element) {
    throw new Error('no .cm-content')
  }

  return element
}

function codeMirror(): HTMLElement {
  const element = document.querySelector<HTMLElement>('fire-explorer-card-editor fire-code-mirror')

  if (!element) {
    throw new Error('no fire-code-mirror')
  }

  return element
}

function runButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('fire-explorer-card-actions button')

  if (!button) {
    throw new Error('no run button')
  }

  return button
}

function anchor(selector: string): Element {
  const element = document.querySelector(`f7e-single-panel-data-explorer ${selector}`)

  if (!element) {
    throw new Error(`no ${selector}`)
  }

  return element
}

function isMacPlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}

/**
 * The two CodeMirror behaviors confirmed that day: `Mod-a` selects everything, and a paste while selected replaces the
 * lines (without a selection it appends at the end).
 */
function emulateCodeMirror() {
  const target = content()
  const pastes: string[] = []
  let selectedAll = false

  target.addEventListener('keydown', (event) => {
    const mod = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey

    if (event.key === 'a' && mod) {
      selectedAll = true
      event.preventDefault()
    }
  })

  target.addEventListener('paste', (event) => {
    const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
    pastes.push(text)

    const current = Array.from(target.querySelectorAll(':scope > .cm-line'), (line) => line.textContent ?? '')
    const next = selectedAll ? text : `${current.join('\n')}${text}`

    target.innerHTML = next.split('\n').map(lineHtml).join('')
    selectedAll = false
    event.preventDefault()
  })

  return pastes
}

function editorText(): string {
  return Array.from(content().querySelectorAll(':scope > .cm-line'), (line) => line.textContent ?? '').join('\n')
}

let host: HTMLElement
let root: Root | null = null

/** Advances the timers inside act (fake timers). 0 flushes only the microtasks. */
async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/**
 * Attaches the host at the end of the button box and renders the button, as the gate does. The button receives its own
 * host.
 */
async function mountButton(Button: typeof EditorBuilderButton = EditorBuilderButton) {
  host = document.createElement(HOST)
  anchor('fire-explorer-card-left-actions').append(host)

  const container = document.createElement('div')
  host.append(container)
  root = createRoot(container)

  await act(async () => {
    root?.render(<Button host={host} />)
  })
  await advance()
}

async function unmount() {
  await act(async () => {
    root?.unmount()
  })
  root = null
}

/**
 * The console redraws the whole editor (a new `f7e-single-panel-data-explorer`). The old host is detached from the
 * document, and the gate takes the old one down and attaches a new one in the new place. The caller attaches the
 * CodeMirror emulation to the new editor again.
 */
async function redrawEditor(options: EditorOptions = {}) {
  drawEditor(options)
  await unmount()
  await mountButton()
}

function openButton(): HTMLButtonElement {
  const button = host.querySelector<HTMLButtonElement>('button.editor-builder-open')

  if (!button) {
    throw new Error('no open button')
  }

  return button
}

function dialog(): HTMLDialogElement {
  const element = host.querySelector('dialog')

  if (!element) {
    throw new Error('no dialog')
  }

  return element
}

function isOpen(): boolean {
  return dialog().open && host.querySelector('.editor-builder') !== null
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
  })
}

async function openDialog() {
  await click(openButton())
  await advance()
}

/**
 * Draws the editor (with the CodeMirror emulation), attaches the button and opens the dialog. Returns the pastes the
 * editor received.
 */
async function openBuilder(options: EditorOptions = {}) {
  drawEditor(options)
  const pastes = emulateCodeMirror()
  await mountButton()
  await openDialog()

  return pastes
}

/**
 * Opens in an editor whose explorer points to `fx_basic`, after `fx_basic` has been run once (the fields are known).
 */
async function openBasic() {
  saveRun({ 'fx_basic/b1': BASIC_FIELDS })
  return openBuilder({ crumbs: ['fx_basic'] })
}

function form(): HTMLElement {
  const element = host.querySelector<HTMLElement>('.editor-builder')

  if (!element) {
    throw new Error('the builder dialog is not open')
  }

  return element
}

function source(): HTMLElement {
  const element = form().querySelector<HTMLElement>('.eb-source-block')

  if (!element) {
    throw new Error('no source')
  }

  return element
}

function cards(): HTMLElement[] {
  return Array.from(form().querySelectorAll<HTMLElement>('.eb-card'))
}

function titleOf(element: Element): string {
  return element.querySelector('.eb-card-title')?.textContent ?? ''
}

function cardTitles(): string[] {
  return cards().map(titleOf)
}

/** The card with that title (the `index`-th one if several have it). */
function card(title: string, index = 0): HTMLElement {
  const found = cards().filter((element) => titleOf(element) === title)[index]

  if (!found) {
    throw new Error(`no card ${title} #${index} — ${JSON.stringify(cardTitles())}`)
  }

  return found
}

function hintOf(element: Element): string {
  return element.querySelector('.eb-card-hint')?.textContent ?? ''
}

function addStageButton(): HTMLButtonElement {
  const button = form().querySelector<HTMLButtonElement>('.eb-add-stage-button')

  if (!button) {
    throw new Error('no Add stage')
  }

  return button
}

function menuItems(): HTMLElement[] {
  return Array.from(form().querySelectorAll<HTMLElement>('[role="menuitem"]'))
}

/** The key of a card (`data-stage`). */
function stageIdOf(element: Element): string {
  return element.closest('[data-stage]')?.getAttribute('data-stage') ?? ''
}

/**
 * Adds that card from the `+ Add stage` menu and returns it. It goes at the end, or before the last card if that is a
 * Limit (`insertStage` in editorQuery).
 */
async function addStage(title: string): Promise<HTMLElement> {
  const before = new Set(cards().map(stageIdOf))

  await click(addStageButton())
  await advance()

  const item = menuItems().find((element) => element.querySelector('.title')?.textContent === title)

  if (!item) {
    throw new Error(`no menu item ${title}`)
  }

  await click(item)
  await advance()

  const added = cards().filter((element) => !before.has(stageIdOf(element)))
  const [only] = added

  if (added.length !== 1 || !only || titleOf(only) !== title) {
    throw new Error(`no new ${title} card — ${JSON.stringify(cardTitles())}`)
  }

  return only
}

function input(parent: ParentNode, selector: string): HTMLInputElement {
  const element = parent.querySelector<HTMLInputElement>(selector)

  if (!element) {
    throw new Error(`no input ${selector}`)
  }

  return element
}

function select(parent: ParentNode, selector: string): HTMLSelectElement {
  const element = parent.querySelector<HTMLSelectElement>(selector)

  if (!element) {
    throw new Error(`no select ${selector}`)
  }

  return element
}

function button(parent: ParentNode, label: string): HTMLButtonElement {
  const element = parent.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

  if (!element) {
    throw new Error(`no button ${label}`)
  }

  return element
}

function optionValues(element: HTMLSelectElement): string[] {
  return Array.from(element.options, (option) => option.value)
}

/** Pairs of `[value, text on screen]`. */
function options(element: HTMLSelectElement): [string, string][] {
  return Array.from(element.options, (option) => [option.value, option.textContent ?? ''])
}

function sourceHint(): string | null {
  return source().querySelector('.eb-source .eb-hint')?.textContent ?? null
}

/** The preview (`<pre aria-label="Generated query">`). */
function preview(): HTMLElement {
  const element = form().querySelector<HTMLElement>('pre[aria-label="Generated query"]')

  if (!element) {
    throw new Error('no preview')
  }

  return element
}

function previewText(): string {
  return preview().textContent ?? ''
}

function insertButton(): HTMLButtonElement {
  const element = form().querySelector<HTMLButtonElement>('button.eb-insert')

  if (!element) {
    throw new Error('no Insert button')
  }

  return element
}

function footerNote(): string {
  return form().querySelector('.eb-status')?.textContent ?? ''
}

/**
 * Presses Insert. The leave (focusout) at the moment of the press (mousedown) is fired beforehand by the caller with
 * `leave`.
 */
async function pressInsert() {
  await click(insertButton())
  await advance()
}

/**
 * React puts a tracker on an input's value and compares it with the value React set. Only setting it through the
 * prototype's setter makes the tracker differ and fires onChange (the same way as in test/ui.upgrade.test.tsx).
 */
async function typeInto(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

  if (!setter) {
    throw new Error('HTMLInputElement.prototype.value has no setter')
  }

  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function choose(element: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

  if (!setter) {
    throw new Error('there is no HTMLSelectElement.prototype.value setter')
  }

  if (!optionValues(element).includes(value)) {
    throw new Error(`'${value}' is not among the options: ${JSON.stringify(optionValues(element))}`)
  }

  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

/**
 * Leaves a field (React's onBlur listens for focusout). It is a leave with an unknown destination, so the card counts
 * as left too.
 */
async function leave(element: Element) {
  await act(async () => {
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })
}

async function keydown(element: Element, init: KeyboardEventInit): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

  await act(async () => {
    element.dispatchEvent(event)
  })

  return event
}

async function pressRunShortcut(element: Element): Promise<KeyboardEvent> {
  const isMac = isMacPlatform()

  return keydown(element, { key: 'Enter', metaKey: isMac, ctrlKey: !isMac })
}

async function focusOn(element: HTMLElement) {
  await act(async () => {
    element.focus()
  })
}

function active(): Element | null {
  return document.activeElement
}

function chipTexts(parent: ParentNode): string[] {
  return Array.from(parent.querySelectorAll('.eb-chip .text'), (chip) => chip.textContent ?? '')
}

function expectNothingGone() {
  const text = form().textContent ?? ''

  for (const gone of GONE) {
    expect(text).not.toContain(gone)
  }

  expect(form().querySelector('option[disabled]')).toBeNull()
}

function builderViews(tracks: TrackCall[]) {
  return tracks.filter((track) => track.event === 'ui_view' && track.props.ui === 'editor_builder')
}

function builderTools(tracks: TrackCall[]) {
  return tracks.filter((track) => track.event === 'console_tool' && track.props.tool === 'editor_builder')
}

/** An HTML5 drag event (happy-dom has no `DragEvent`, so a `dataTransfer` is put on a MouseEvent). */
async function drag(target: Element, type: 'dragstart' | 'dragover' | 'drop' | 'dragend', clientY = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY })

  Object.defineProperty(event, 'dataTransfer', { value: new DataTransfer() })

  await act(async () => {
    target.dispatchEvent(event)
  })

  return event
}

let tracks: TrackCall[]

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  // INFO: `restoreMocks` does not clear the call records of vi.fn (since Vitest 3), so the wrapped functions of the
  // module mock are cleared here.
  vi.mocked(writeEditorText).mockClear()
  vi.mocked(readEditorText).mockClear()
  vi.mocked(focusEditor).mockClear()
  vi.useFakeTimers()
  resetEditorBuilderStore()
  resetPipelineRuns()
  setUrl(NATIVE_URL)
  document.body.className = 'fire-scheme-dark'
  tracks = stubBackground()
})

afterEach(async () => {
  await unmount()

  vi.useRealTimers()
  document.body.innerHTML = ''
  document.body.className = ''
})

describe('the opening button and the dialog, which opens only on a press', () => {
  it('the `Query builder` button next to Save starts closed and does not open as passes go by, a press opens the dialog, and storage is unchanged', async () => {
    drawEditor()
    emulateCodeMirror()
    await mountButton()

    expect(anchor('fire-explorer-card-left-actions').lastElementChild).toBe(host)
    expect(openButton().textContent).toBe('Query builder')
    expect(openButton().querySelector('img.logo')).not.toBeNull()
    expect(openButton().getAttribute('aria-haspopup')).toBe('dialog')
    expect(openButton().getAttribute('aria-expanded')).toBe('false')
    expect(openButton().title).toBe('Firexport query builder')
    // The `Code | Builder` toggle of the fourth version does not exist.
    expect(host.querySelector('.segment, .editor-builder-toggle')).toBeNull()
    expect(document.querySelector('firexport-firestore-editor-builder-toggle')).toBeNull()
    expect(dialog().open).toBe(false)
    expect(host.querySelector('.editor-builder')).toBeNull()

    await advance(2_000)
    expect(dialog().open).toBe(false)
    expect(builderViews(tracks)).toEqual([])

    await openDialog()

    expect(isOpen()).toBe(true)
    expect(openButton().getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(dialog().getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Query builder')
    expect(form().querySelector('.eb-header .eb-dialect')?.textContent).toBe('Pipeline syntax')
    expect(button(form(), 'Close')).toBeTruthy()
    expect(dialog().getAttribute('style')).toContain('color-scheme: dark')
    // In a dark console the backdrop is darker (`.dark::backdrop`: the light one was hardly visible in the dark
    // console, observed 2026-09-26).
    expect(dialog().classList.contains('dark')).toBe(true)
    // CodeMirror is not hidden: the dialog floats above the page.
    expect(codeMirror().style.display).toBe('')
    expect(builderViews(tracks).map((track) => track.props)).toEqual([
      { ui: 'editor_builder', screen: 'firestore_editor', ...LANG },
    ])
    expect(await fakeBrowser.storage.local.get()).toEqual({})
    expect(await fakeBrowser.storage.sync.get()).toEqual({})
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(writeEditorText).not.toHaveBeenCalled()
    expectNothingGone()
  })

  it('opens with showModal() (top layer), or only sets the open attribute without it, and opens and closes the same way', async () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')

    await openBuilder()
    expect(showModal).toHaveBeenCalledTimes(1)
    await click(button(form(), 'Close'))
    await advance()
    showModal.mockRestore()

    const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')

    try {
      await openDialog()
      expect(dialog().hasAttribute('open')).toBe(true)
      expect(isOpen()).toBe(true)

      await click(button(form(), 'Close'))
      await advance()
      expect(dialog().open).toBe(false)
    } finally {
      if (original) {
        Object.defineProperty(HTMLDialogElement.prototype, 'showModal', original)
      }
    }
  })

  it.each([
    ['×', async () => click(button(form(), 'Close'))],
    ['Cancel', async () => click(form().querySelector('button.eb-cancel') as Element)],
    ['Esc', async () => keydown(input(source(), 'input.path'), { key: 'Escape' })],
    [
      'the dark backdrop',
      async () => {
        await act(async () => {
          dialog().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
          dialog().dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        })
        await click(dialog())
      },
    ],
  ])('%s closes it without asking, the form is kept, and the focus returns to the button', async (_label, close) => {
    const pastes = await openBuilder()

    await typeInto(input(source(), 'input.path'), 'fx_kept')
    await addStage('Where')
    await close()
    await advance()

    expect(dialog().open).toBe(false)
    expect(host.querySelector('.editor-builder')).toBeNull()
    expect(openButton().getAttribute('aria-expanded')).toBe('false')
    expect(active()).toBe(openButton())
    expect(pastes).toEqual([])
    expect(focusEditor).not.toHaveBeenCalled()

    await openDialog()

    expect(input(source(), 'input.path').value).toBe('fx_kept')
    expect(cardTitles()).toEqual(['Where', 'Limit'])
    expect(builderViews(tracks)).toHaveLength(2)
  })

  it('does not close on a press inside the dialog, nor on one that starts inside and ends on the backdrop (selecting preview text)', async () => {
    await openBasic()

    await click(preview())
    expect(isOpen()).toBe(true)

    // The press started in the preview and was released over the backdrop: the target of the click is `<dialog>`, the
    // ancestor of both.
    await act(async () => {
      preview().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      dialog().dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await click(dialog())
    expect(isOpen()).toBe(true)

    // The other way round: the press started on the backdrop and was released inside the dialog (the preview). The
    // click goes to `<dialog>` again (2026-09-26 review: it closed).
    await act(async () => {
      dialog().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      preview().dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await click(dialog())
    expect(isOpen()).toBe(true)
  })

  it('Esc while an IME is composing does not close the dialog (closing by the browser is prevented too)', async () => {
    await openBuilder()

    const event = await keydown(input(source(), 'input.path'), { key: 'Escape', isComposing: true, keyCode: 229 })

    expect(event.defaultPrevented).toBe(true)
    expect(isOpen()).toBe(true)

    const plain = await keydown(input(source(), 'input.path'), { key: 'Escape' })
    expect(plain.defaultPrevented).toBe(true)
    expect(dialog().open).toBe(false)
  })

  it('Enter inside a field neither inserts nor closes', async () => {
    const pastes = await openBasic()

    for (const target of [input(card('Limit'), 'input.count'), select(source(), '.path select')]) {
      await keydown(target, { key: 'Enter' })
    }

    await advance(500)
    expect(isOpen()).toBe(true)
    expect(pastes).toEqual([])
    expect(writeEditorText).not.toHaveBeenCalled()
  })

  it('opening focuses the collection field of the source, whether an input or a select, or the first field of the first card when the source is settled (All collections)', async () => {
    await openBuilder()
    expect(active()).toBe(input(source(), 'input.path'))

    await choose(select(source(), '.kind select'), 'database')
    await click(button(form(), 'Close'))
    await advance()
    await openDialog()

    expect(source().querySelector('.path')?.textContent).toBe('Every collection in this database')
    expect(active()).toBe(input(card('Limit'), 'input.count'))

    await unmount()
    resetEditorBuilderStore()
    await openBasic()
    expect(active()).toBe(select(source(), '.path select'))
  })

  it('when the console redraws the editor (a database switch, so new elements), the open dialog goes away with the host, and the dialog of the new button is closed', async () => {
    await openBuilder()
    await typeInto(input(source(), 'input.path'), 'fx_basic')

    await redrawEditor()
    emulateCodeMirror()
    await advance(1_000)

    expect(dialog().open).toBe(false)
    expect(host.querySelector('.editor-builder')).toBeNull()

    // It is a session of the same database, so reopening shows the form as it was left.
    await openDialog()
    expect(input(source(), 'input.path').value).toBe('fx_basic')
    expect(builderViews(tracks)).toHaveLength(2)
  })

  it('closes the open dialog when the database in the URL changes while the editor element stays, since each database has its own form', async () => {
    await openBuilder()
    await typeInto(input(source(), 'input.path'), 'fx_one')

    setUrl(OTHER_DATABASE_URL)
    content().innerHTML = lineHtml('db.pipeline().collection("other_coll").limit(7)')
    await advance(1_000)

    expect(dialog().open).toBe(false)
    expect(active()).toBe(openButton())

    // It is a new form for that database (`other_coll` in the editor's text is not read). The pass does not close it
    // again.
    await openDialog()
    await advance(1_000)

    expect(isOpen()).toBe(true)
    expect(input(source(), 'input.path').value).toBe('')

    // Back on the first database while closed: the form left there is still the same.
    await click(button(form(), 'Close'))
    setUrl(NATIVE_URL)
    await advance(1_000)
    await openDialog()

    expect(input(source(), 'input.path').value).toBe('fx_one')
  })

  it('is closed after a reload (the module is read anew), ignoring any storage value left by the first attempt at the fourth version', async () => {
    await openBuilder()
    await unmount()

    await fakeBrowser.storage.local.set({ editorBuilderMode: 'builder' })

    vi.resetModules()
    const fresh = await import('../entrypoints/app.content/firestore/EditorBuilder')

    drawEditor()
    emulateCodeMirror()
    await mountButton(fresh.EditorBuilderButton)
    await advance(1_000)

    expect(dialog().open).toBe(false)
    expect(host.querySelector('.editor-builder')).toBeNull()
  })
})

describe('the text of the editor is the source of truth: the builder does not read the editor and writes only through Insert', () => {
  it('does not draw the text of the editor into the form on opening: a new form is the source + one Limit 100 card, even as passes go by and the text changes', async () => {
    const pastes = await openBuilder()

    // The handwritten query (`hand_written`, `qty > 10`, `.unnest`, limit 7) is not in the form.
    expect(select(source(), '.kind select').value).toBe('collection')
    expect(input(source(), 'input.path').value).toBe('')
    expect(cardTitles()).toEqual(['Limit'])
    expect(input(card('Limit'), 'input.count').value).toBe('100')

    content().innerHTML = lineHtml('db.pipeline().collection("changed").limit(1)')
    await advance(2_000)

    expect(input(source(), 'input.path').value).toBe('')
    expect(readEditorText).not.toHaveBeenCalled()
    expect(writeEditorText).not.toHaveBeenCalled()
    expect(pastes).toEqual([])
    expect(editorText()).toBe('db.pipeline().collection("changed").limit(1)')
  })

  it('the editor stays the same when the form is edited', async () => {
    const pastes = await openBuilder()

    await typeInto(input(source(), 'input.path'), 'fx_basic')
    const where = await addStage('Where')
    await typeInto(input(where, 'input.ffield'), 'qty')
    await choose(select(where, '.type select'), 'number')
    await typeInto(input(where, 'input.value'), '5')
    await typeInto(input(card('Limit'), 'input.count'), '20')
    await advance(2_000)

    expect(pastes).toEqual([])
    expect(writeEditorText).not.toHaveBeenCalled()
    expect(readEditorText).not.toHaveBeenCalled()
    expect(editorText()).toBe(NATIVE_TEXT.join('\n'))
    expect(builderTools(tracks)).toEqual([])
  })

  it('a new form starts with the collection the explorer points to (inside a document, its collection), as a suggestion only, without writing', async () => {
    const pastes = await openBuilder({ lines: ['/* new query */', ''], crumbs: ['fx_basic', 'b1'] })

    expect(select(source(), '.path select').value).toBe('fx_basic')
    expect(previewText()).toBe(['db.pipeline()', '  .collection("fx_basic")', '  .limit(100)'].join('\n'))

    await advance(1_000)
    expect(pastes).toEqual([])
  })
})

describe('dialect: decided by the last run and the page, not by the text of the editor', () => {
  it('Mongo page (no view toggle): a single collection field, find syntax, and MongoDB syntax in the header', async () => {
    setUrl(MONGO_URL)
    // The editor's text is not looked at, even when it has the Native shape.
    await openBuilder({ dialect: 'mongo', lines: ['db.pipeline().database()'] })

    expect(source().querySelector('.eb-block-label')?.textContent).toBe('Collection')
    expect(source().querySelector('.kind select')).toBeNull()
    expect(input(source(), 'input.path').placeholder).toBe('collection')
    expect(form().querySelector('.eb-dialect')?.textContent).toBe('MongoDB syntax')

    await typeInto(input(source(), 'input.path'), 'fx_bson')
    const where = await addStage('Where')
    await typeInto(input(where, 'input.ffield'), 's')
    await typeInto(input(where, 'input.value'), 'b')
    // A new Where goes before the final Limit, the order that can be written as find (isFindShape in editorMongo).
    expect(cardTitles()).toEqual(['Where', 'Limit'])
    await typeInto(input(card('Limit'), 'input.count'), '5')

    // Mongo's list of operators has no array-contains (MONGO_OPS in editorQuery.ts).
    expect(optionValues(select(card('Where'), '.op select'))).not.toContain('array_contains')
    expect(previewText()).toBe(['db.fx_bson.find({ "s": "b" })', '  .limit(5)'].join('\n'))
    expect(builderViews(tracks).map((track) => track.props)).toEqual([
      { ui: 'editor_builder', screen: 'firestore_mongo', ...LANG },
    ])
  })

  it('Mongo: a Where added to a new form is a find (it goes before Limit), and an order that find cannot express is an aggregate with one element per card', async () => {
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const where = await addStage('Where')
    await typeInto(input(where, 'input.ffield'), 's')
    await typeInto(input(where, 'input.value'), 'b')

    // 2026-09-26 review: the first attempt added it at the end, which gave a `$match` after a `$limit` of 100 and
    // filtered only 100 documents cut off arbitrarily.
    expect(previewText()).toBe(['db.fx_bson.find({ "s": "b" })', '  .limit(100)'].join('\n'))

    // Moved after the limit, it cannot be written as find (find filters and then cuts, whatever the written order).
    await click(button(where, 'Move stage down'))
    await advance()

    expect(previewText()).toBe(
      mongoCode(
        query(
          [
            { kind: 'limit', count: 100 },
            {
              kind: 'where',
              match: 'all',
              filters: [{ field: 's', op: 'eq', values: [{ type: 'string', value: 'b' }] }],
            },
          ],
          { kind: 'collection', path: 'fx_bson' },
        ),
      ),
    )
    expect(previewText()).toBe(
      ['db.fx_bson.aggregate([', '  { "$limit": 100 },', '  { "$match": { "s": "b" } }', '])'].join('\n'),
    )

    // A Summarize added to a new form goes before the limit too, so that what is counted is not cut to 100.
    await click(button(card('Where'), 'Remove stage'))
    await advance()
    await addStage('Summarize')

    expect(cardTitles()).toEqual(['Summarize', 'Limit'])
    expect(previewText()).toBe(
      [
        'db.fx_bson.aggregate([',
        '  { "$group": { "_id": null, "count": { "$sum": 1 } } },',
        '  { "$limit": 100 }',
        '])',
      ].join('\n'),
    )
  })

  it('the last run decides if it tells: a Mongo run means Mongo even if the page has the view toggle', async () => {
    saveRun({ 'fx_bson/a1': { s: { stringValue: 'a' } } }, MONGO_DATABASE)
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'native' })

    expect(form().querySelector('.eb-dialect')?.textContent).toBe('MongoDB syntax')
    expect(source().querySelector('.kind select')).toBeNull()
  })

  it('redraws in the dialect that a run reveals while open: a percentage sample made in Native is a problem in Mongo', async () => {
    setUrl(MONGO_URL)
    // A Mongo database that has never been run, but the page was not fully drawn and had a view toggle, so it was taken
    // for Native.
    await openBuilder({ dialect: 'native', crumbs: ['fx_bson'] })
    expect(form().querySelector('.eb-dialect')?.textContent).toBe('Pipeline syntax')

    const sample = await addStage('Sample')
    await choose(select(sample, '.unit select'), 'percent')
    await typeInto(input(sample, 'input.count'), '50')
    expect(previewText()).toContain('.sample({ percentage: 0.5 })')

    saveRun({ 'fx_bson/a1': { s: { stringValue: 'a' } } }, MONGO_DATABASE)
    await advance(500)

    expect(form().querySelector('.eb-dialect')?.textContent).toBe('MongoDB syntax')
    expect(previewText()).not.toContain('sample')
    // The unit field stays and is red (Mongo has no percentage), and the card tells why.
    expect(select(card('Sample'), '.unit select').classList.contains('invalid')).toBe(true)
    expect(hintOf(card('Sample'))).toBe('MongoDB samples a number of documents, not a percentage')
    expect(footerNote()).toBe('1 stage left out of the query')

    await pressInsert()
    expect(active()).toBe(select(card('Sample'), '.unit select'))

    await choose(select(card('Sample'), '.unit select'), 'documents')
    expect(previewText()).toContain('{ "$sample": { "size": 50 } }')
  })
})

describe('preview: the text made by the form is always shown and changes as the form is edited', () => {
  it('each line is a block, and a long line wraps with a hanging indent four characters deeper than its own, with the leading spaces in an unbreakable piece and the text unchanged', async () => {
    // Observed in the real console, 2026-09-26: the preview of the wide dialog was a `pre` that does not wrap, so the
    // end of the `.aggregate({ … })` line was hidden outside the box.
    await openBasic()

    const lines = Array.from(preview().querySelectorAll<HTMLElement>('code > .eb-code-line'))
    const code = nativeCode(query([{ kind: 'limit', count: 100 }]))

    expect(lines.map((line) => line.textContent?.replace(/\n$/, ''))).toEqual(code.split('\n'))
    // Only the last line has no line break at its end, so the selected text and `textContent` equal the text to insert.
    expect(previewText()).toBe(code)
    expect(lines.at(-1)?.textContent?.endsWith('\n')).toBe(false)
    // `db.pipeline()` has no indent and stage lines have two characters; the hanging position is the indent + 4. The
    // wrapped part of a line with indent 0 must be deeper than the two-character lines that follow (with +2, the rest
    // of a Mongo `find({ … })` read like a `.sort(…)` line: 2026-09-26 review).
    expect(lines[0]?.style.paddingLeft).toBe('4ch')
    expect(lines[0]?.style.textIndent).toBe('-4ch')
    expect(lines[0]?.querySelector('.eb-code-indent')).toBeNull()
    expect(lines[1]?.style.paddingLeft).toBe('6ch')
    expect(lines[1]?.style.textIndent).toBe('-6ch')
    expect(lines[1]?.querySelector('.eb-code-indent')?.textContent).toBe('  ')
  })

  it('Native: nativeCode in the order of the cards, in a read-only region whose text can be selected', async () => {
    await openBasic()

    expect(preview().tagName).toBe('PRE')
    expect(preview().getAttribute('role')).toBe('region')
    expect(preview().querySelector('code')?.textContent).toBe(previewText())
    expect(preview().classList.contains('empty')).toBe(false)
    expect(previewText()).toBe(nativeCode(query([{ kind: 'limit', count: 100 }])))

    const where = await addStage('Where')
    // The card with the empty row just added is not in the text.
    expect(previewText()).toBe(nativeCode(query([{ kind: 'limit', count: 100 }])))

    await choose(select(where, '.ffield select'), 'qty')
    await choose(select(where, '.op select'), 'gt')
    await typeInto(input(where, 'input.value'), '10')

    const sort = await addStage('Sort')
    await choose(select(sort, '.sfield select'), 'price')
    await choose(select(sort, '.direction select'), 'desc')
    const selectCard = await addStage('Select fields')
    await choose(select(selectCard, '.eb-chips select'), 'name')
    await typeInto(input(card('Limit'), 'input.count'), '30')

    // The new cards went before the final Limit. Limit moves up two places, and the text follows the order of the cards
    // (it sorts after cutting).
    expect(cardTitles()).toEqual(['Where', 'Sort', 'Select fields', 'Limit'])
    await click(button(card('Limit'), 'Move stage up'))
    await advance()
    await click(button(card('Limit'), 'Move stage up'))
    await advance()
    expect(cardTitles()).toEqual(['Where', 'Limit', 'Sort', 'Select fields'])

    expect(previewText()).toBe(
      nativeCode(
        query([
          {
            kind: 'where',
            match: 'all',
            filters: [{ field: 'qty', op: 'gt', values: [{ type: 'number', raw: '10' }] }],
          },
          { kind: 'limit', count: 30 },
          { kind: 'sort', orderings: [{ field: 'price', direction: 'desc' }] },
          { kind: 'select', fields: ['name'] },
        ]),
      ),
    )
    expect(previewText()).toBe(
      [
        'db.pipeline()',
        '  .collection("fx_basic")',
        '  .where(field("qty").greaterThan(10))',
        '  .limit(30)',
        '  .sort(field("price").descending())',
        '  .select("__name__", "name")',
      ].join('\n'),
    )
    expect(writeEditorText).not.toHaveBeenCalled()
  })

  it('an empty source gives one dim line and Insert cannot be pressed: Choose a collection', async () => {
    const pastes = await openBuilder()

    expect(preview().classList.contains('empty')).toBe(true)
    expect(previewText()).toBe('Choose a collection to see the query')
    expect(insertButton().disabled).toBe(true)
    expect(insertButton().title).toBe('Choose a collection')

    await pressInsert()
    expect(pastes).toEqual([])
    expect(isOpen()).toBe(true)

    // A source the console would reject (a document path) gives no text either; the short note next to the field is the
    // reason.
    await typeInto(input(source(), 'input.path'), 'fx_basic/b1')

    expect(sourceHint()).toBe("That's a document path")
    expect(previewText()).toBe("That's a document path — fix it above to see the query")
    expect(insertButton().disabled).toBe(true)
    expect(insertButton().title).toBe("That's a document path")

    await typeInto(input(source(), 'input.path'), 'fx_basic')

    expect(preview().classList.contains('empty')).toBe(false)
    expect(insertButton().disabled).toBe(false)
    expect(insertButton().title).toBe(
      `Replaces the query in the editor — undo with ${isMacPlatform() ? '⌘Z' : 'Ctrl+Z'}`,
    )
  })

  it.each([
    ['MacIntel', '⌘Z'],
    ['Win32', 'Ctrl+Z'],
  ])(
    'the undo hint in the footer has the key of the platform (%s → %s), with Cancel and Insert in the footer',
    async (platform, keys) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
      await openBasic()

      const hint = form().querySelector('.eb-footer .eb-undo')

      expect(hint?.textContent).toBe(`Replaces the query in the editor — undo with ${keys}`)
      expect(hint?.getAttribute('title')).toBe(`Replaces the query in the editor — undo with ${keys}`)
      expect(insertButton().closest('.eb-footer')).not.toBeNull()
      expect(insertButton().textContent).toBe('Insert into editor')
      expect(form().querySelector('.eb-footer button.eb-cancel')?.textContent).toBe('Cancel')
      expect(form().querySelector('kbd')).toBeNull()
    },
  )
})

describe('stage list: the add menu, removing, and moving (buttons and dragging)', () => {
  it('the `+ Add stage` menu shows ten kinds with a one-line description each, and the chosen card goes at the end (before a final Limit) with its first field focused', async () => {
    await openBasic()

    expect(addStageButton().getAttribute('aria-haspopup')).toBe('menu')
    expect(addStageButton().getAttribute('aria-expanded')).toBe('false')

    await click(addStageButton())
    await advance()

    expect(addStageButton().getAttribute('aria-expanded')).toBe('true')
    expect(form().querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Add stage')
    expect(menuItems().map((item) => item.querySelector('.title')?.textContent)).toEqual([
      'Where',
      'Sort',
      'Offset',
      'Limit',
      'Select fields',
      'Remove fields',
      'Summarize',
      'Distinct',
      'Sample',
      'Unnest array',
    ])
    expect(menuItems()[0]?.querySelector('.description')?.textContent).toBe('Keep documents that match conditions')
    expect(menuItems()[8]?.querySelector('.description')?.textContent).toBe(
      'Pick random documents, by count or percentage',
    )
    // Opening focuses the first item.
    expect(active()).toBe(menuItems()[0])

    // The press does not move the focus, so that in browsers that do not focus buttons a blur does not close the menu
    // first.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      menuItems()[6]?.dispatchEvent(press)
    })
    expect(press.defaultPrevented).toBe(true)

    await click(menuItems()[6] as Element)
    await advance()

    expect(form().querySelector('[role="menu"]')).toBeNull()
    expect(cardTitles()).toEqual(['Summarize', 'Limit'])
    expect(active()).toBe(select(card('Summarize'), '.fn select'))

    for (const [title, focus] of [
      ['Where', 'input.ffield, .ffield select'],
      ['Sort', 'input.sfield, .sfield select'],
      ['Offset', 'input.count'],
      ['Select fields', '.eb-chips select, .eb-chips input'],
      ['Unnest array', '.ufield select, input.ufield'],
    ] as const) {
      const added = await addStage(title)
      expect(active()).toBe(added.querySelector(focus))
    }
  })

  it('the menu is anchored to the button and does not scroll the list, and pressing the button while it is open closes it, without reopening, and focuses the button', async () => {
    await openBasic()

    const focus = vi.spyOn(HTMLElement.prototype, 'focus')

    await click(addStageButton())
    await advance()

    const menu = form().querySelector<HTMLElement>('[role="menu"]')

    // The position is given by `placeMenu` (happy-dom has no sizes, so the values are not checked). Focusing the first
    // item does not scroll the list. 2026-09-26 review: the first attempt expanded inside the list and called
    // `scrollIntoView`, which pushed the button up and made the list jump on every close.
    expect(menu?.style.top).not.toBe('')
    expect(menu?.style.maxHeight).not.toBe('')
    expect(active()).toBe(menuItems()[0])
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }])
    focus.mockRestore()

    // Presses the button while the menu is open: the press leaves the focus in the menu (so that the menu's blur does
    // not close it first and the click reopen it), and the click closes it.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      addStageButton().dispatchEvent(press)
    })
    expect(press.defaultPrevented).toBe(true)

    await click(addStageButton())
    await advance()

    expect(form().querySelector('[role="menu"]')).toBeNull()
    expect(addStageButton().getAttribute('aria-expanded')).toBe('false')
    expect(active()).toBe(addStageButton())

    // The press on the button of a closed menu is not prevented (it is an ordinary button).
    const plain = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      addStageButton().dispatchEvent(plain)
    })
    expect(plain.defaultPrevented).toBe(false)

    // Closes when the list scrolls (the button it is anchored to moved).
    await click(addStageButton())
    await advance()
    expect(form().querySelector('[role="menu"]')).not.toBeNull()

    await act(async () => {
      form().querySelector('.eb-body')?.dispatchEvent(new Event('scroll'))
    })
    expect(form().querySelector('[role="menu"]')).toBeNull()
  })

  it('keyboard of the menu: ↑↓, Home and End move, Enter (the click of the button) adds, and Esc closes only the menu and leaves the dialog', async () => {
    await openBasic()

    await click(addStageButton())
    await advance()

    const menu = form().querySelector('[role="menu"]') as HTMLElement

    await keydown(menu, { key: 'ArrowDown' })
    expect(active()).toBe(menuItems()[1])
    await keydown(menu, { key: 'ArrowUp' })
    await keydown(menu, { key: 'ArrowUp' })
    expect(active()).toBe(menuItems()[9])
    await keydown(menu, { key: 'Home' })
    expect(active()).toBe(menuItems()[0])
    await keydown(menu, { key: 'End' })
    expect(active()).toBe(menuItems()[9])

    const escaped = await keydown(active() as Element, { key: 'Escape' })

    expect(escaped.defaultPrevented).toBe(true)
    expect(form().querySelector('[role="menu"]')).toBeNull()
    expect(isOpen()).toBe(true)
    expect(active()).toBe(addStageButton())

    // Opened again, it closes when left with Tab.
    await click(addStageButton())
    await advance()
    await keydown(menuItems()[0] as Element, { key: 'Tab' })
    expect(form().querySelector('[role="menu"]')).toBeNull()
  })

  it('Remove stage: the card leaves the list and the text, and the focus goes to the card that moved up into its place (or the one before, or + Add stage)', async () => {
    await openBasic()

    await addStage('Offset')
    await typeInto(input(card('Offset'), 'input.count'), '5')
    await addStage('Distinct')
    await choose(select(card('Distinct'), '.eb-chips select'), 'active')

    expect(previewText()).toContain('.offset(5)')

    await click(button(card('Offset'), 'Remove stage'))
    await advance()

    expect(cardTitles()).toEqual(['Distinct', 'Limit'])
    expect(previewText()).not.toContain('.offset(')
    expect(active()).toBe(button(card('Distinct'), 'Remove stage'))

    // Removing the last card moves the focus to the one before.
    await click(button(card('Limit'), 'Remove stage'))
    await advance()
    expect(active()).toBe(button(card('Distinct'), 'Remove stage'))

    await click(button(card('Distinct'), 'Remove stage'))
    await advance()

    expect(cards()).toHaveLength(0)
    expect(form().querySelector('ol.eb-stages')).toBeNull()
    expect(active()).toBe(addStageButton())
    expect(previewText()).toBe(['db.pipeline()', '  .collection("fx_basic")'].join('\n'))
  })

  it('up and down buttons: move one place at a time and keep the focus on the same button of the moved card, and at the ends the button is disabled (aria-disabled) but still takes the focus', async () => {
    await openBasic()

    await addStage('Offset')
    await typeInto(input(card('Offset'), 'input.count'), '5')
    await addStage('Sample')
    await typeInto(input(card('Sample'), 'input.count'), '2')

    // A new card goes before the final Limit (`insertStage` in editorQuery).
    expect(cardTitles()).toEqual(['Offset', 'Sample', 'Limit'])
    expect(button(card('Offset'), 'Move stage up').getAttribute('aria-disabled')).toBe('true')
    expect(button(card('Offset'), 'Move stage down').getAttribute('aria-disabled')).toBe('false')
    expect(button(card('Limit'), 'Move stage down').getAttribute('aria-disabled')).toBe('true')

    const up = button(card('Limit'), 'Move stage up')
    await focusOn(up)
    await click(up)
    await advance()

    expect(cardTitles()).toEqual(['Offset', 'Limit', 'Sample'])
    expect(active()).toBe(button(card('Limit'), 'Move stage up'))

    await click(button(card('Limit'), 'Move stage up'))
    await advance()

    expect(cardTitles()).toEqual(['Limit', 'Offset', 'Sample'])
    expect(active()).toBe(button(card('Limit'), 'Move stage up'))
    expect(button(card('Limit'), 'Move stage up').getAttribute('aria-disabled')).toBe('true')

    // Once more at the end: nothing happens.
    await click(button(card('Limit'), 'Move stage up'))
    await advance()
    expect(cardTitles()).toEqual(['Limit', 'Offset', 'Sample'])

    await click(button(card('Limit'), 'Move stage down'))
    await advance()

    expect(cardTitles()).toEqual(['Offset', 'Limit', 'Sample'])
    expect(active()).toBe(button(card('Limit'), 'Move stage down'))
    expect(previewText()).toBe(
      ['db.pipeline()', '  .collection("fx_basic")', '  .offset(5)', '  .limit(100)', '  .sample(2)'].join('\n'),
    )
  })

  it('drag and drop: dragging the handle onto the upper or lower half of another card shows a line where it will land, and dropping changes the order and the text', async () => {
    await openBasic()

    await addStage('Offset')
    await typeInto(input(card('Offset'), 'input.count'), '5')
    await addStage('Sample')
    await typeInto(input(card('Sample'), 'input.count'), '2')

    // Cards in happy-dom have size 0: above the middle (0), at -1, is before; below it, at 1, is after.
    const handle = card('Sample').querySelector('.eb-handle') as Element

    expect(handle.getAttribute('draggable')).toBe('true')
    expect(handle.getAttribute('aria-hidden')).toBe('true')

    const start = await drag(handle, 'dragstart')
    expect((start as MouseEvent & { dataTransfer: DataTransfer }).dataTransfer.effectAllowed).toBe('move')
    expect(card('Sample').classList.contains('dragged')).toBe(true)

    const over = await drag(card('Offset'), 'dragover', -1)
    expect(over.defaultPrevented).toBe(true)
    expect(card('Offset').classList.contains('drop-before')).toBe(true)

    await drag(card('Offset'), 'drop', -1)
    await drag(handle, 'dragend')

    expect(cardTitles()).toEqual(['Sample', 'Offset', 'Limit'])
    expect(form().querySelector('.drop-before, .drop-after, .dragged')).toBeNull()

    // Drops an earlier card on the lower half of a later card.
    await drag(card('Sample').querySelector('.eb-handle') as Element, 'dragstart')
    await drag(card('Limit'), 'dragover', 1)
    expect(card('Limit').classList.contains('drop-after')).toBe(true)
    await drag(card('Limit'), 'drop', 1)

    expect(cardTitles()).toEqual(['Offset', 'Limit', 'Sample'])
    expect(previewText()).toBe(
      ['db.pipeline()', '  .collection("fx_basic")', '  .offset(5)', '  .limit(100)', '  .sample(2)'].join('\n'),
    )
  })

  it('the line and the drop agree: the line goes away outside the cards (over the preview), and a drop in the gap between cards (where the line is drawn) lands there', async () => {
    await openBasic()

    await addStage('Offset')
    await typeInto(input(card('Offset'), 'input.count'), '5')

    const handle = card('Limit').querySelector('.eb-handle') as Element

    // 2026-09-26 review: only the cards accepted the drag, so after passing a card and moving to the preview the last
    // card's line stayed, and dropping there did nothing.
    await drag(handle, 'dragstart')
    await drag(card('Offset'), 'dragover', -1)
    expect(card('Offset').classList.contains('drop-before')).toBe(true)

    const outside = await drag(preview(), 'dragover')
    expect(outside.defaultPrevented).toBe(false)
    expect(form().querySelector('.drop-before, .drop-after')).toBeNull()

    await drag(preview(), 'drop')
    await drag(handle, 'dragend')
    expect(cardTitles()).toEqual(['Offset', 'Limit'])

    // The gap: the line is drawn outside the card's edge (between two cards). The list receives it, not the card.
    await drag(handle, 'dragstart')
    await drag(card('Offset'), 'dragover', -1)

    const list = form().querySelector('ol.eb-stages') as Element
    const gap = await drag(list, 'dragover')

    expect(gap.defaultPrevented).toBe(true)
    expect(card('Offset').classList.contains('drop-before')).toBe(true)

    await drag(list, 'drop')
    await drag(handle, 'dragend')

    expect(cardTitles()).toEqual(['Limit', 'Offset'])
    expect(form().querySelector('.drop-before, .drop-after, .dragged')).toBeNull()
    expect(previewText()).toBe(
      ['db.pipeline()', '  .collection("fx_basic")', '  .limit(100)', '  .offset(5)'].join('\n'),
    )
  })

  it('a card does not accept a drop when no card is being dragged (some text was dragged in)', async () => {
    await openBasic()

    const over = await drag(card('Limit'), 'dragover', 1)

    expect(over.defaultPrevented).toBe(false)
    expect(card('Limit').classList.contains('drop-after')).toBe(false)
  })

  it('each card is a group with its own name (role=group), which tells which card a repeated field name belongs to', async () => {
    await openBasic()

    const where = await addStage('Where')

    expect(where.getAttribute('role')).toBe('group')
    expect(document.getElementById(where.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Where')
    expect(form().querySelector('ol.eb-stages')?.getAttribute('aria-label')).toBe('Stages')
  })
})

describe('kinds of cards: the text made from the form', () => {
  it('Native: Remove fields, Distinct, Sample (count and percentage), Unnest array (alias and element index), Summarize (grouping)', async () => {
    await openBasic()

    const remove = await addStage('Remove fields')
    await choose(select(remove, '.eb-chips select'), 'price')
    expect(previewText()).toContain('.removeFields("price")')

    const distinct = await addStage('Distinct')
    await choose(select(distinct, '.eb-chips select'), 'active')
    await choose(select(distinct, '.eb-chips select'), 'qty')
    expect(previewText()).toContain('.distinct("active", "qty")')

    await click(button(distinct, 'Remove stage'))
    await click(button(card('Remove fields'), 'Remove stage'))
    await advance()

    const sample = await addStage('Sample')
    expect(optionValues(select(sample, '.unit select'))).toEqual(['documents', 'percent'])
    await typeInto(input(sample, 'input.count'), '3')
    expect(previewText()).toContain('.sample(3)')
    // The same number as a percentage: 3%.
    await choose(select(sample, '.unit select'), 'percent')
    expect(previewText()).toContain('.sample({ percentage: 0.03 })')
    await typeInto(input(sample, 'input.count'), '150')
    expect(hintOf(card('Sample'))).toBe('Use a percentage above 0, up to 100')
    expect(previewText()).not.toContain('.sample(')
    await typeInto(input(sample, 'input.count'), '12.5')
    expect(previewText()).toContain('.sample({ percentage: 0.125 })')

    const unnest = await addStage('Unnest array')
    await choose(select(unnest, '.ufield select'), 'name')
    // Without an alias it cannot become text (Native).
    expect(previewText()).not.toContain('.unnest(')
    await typeInto(input(unnest, 'input.alias'), 'item')
    expect(previewText()).toContain('.unnest(field("name").as("item"))')
    await typeInto(input(unnest, 'input.index'), 'idx')
    expect(previewText()).toContain('.unnest(field("name").as("item"), "idx")')

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'avg')
    expect(select(summarize, '.afield select').value).toBe('')
    await choose(select(summarize, '.afield select'), 'price')
    await choose(select(summarize, '.eb-group-by .eb-chips select'), 'active')

    expect(chipTexts(summarize.querySelector('.eb-group-by') as Element)).toEqual(['active'])
    expect(previewText()).toContain('average(field("price")).as("avg_price")')
    expect(previewText()).toContain('groups: ["active"]')
  })

  it('Mongo: a sample is a count only (no unit field), and unnesting an array has no alias: `$sample` and `$unwind` of aggregate', async () => {
    saveRun(
      { 'fx_bson/a1': { __id__: { stringValue: 'a1' }, arr: { arrayValue: { values: [] } }, s: { stringValue: 'x' } } },
      MONGO_DATABASE,
    )
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const sample = await addStage('Sample')
    expect(sample.querySelector('.unit select')).toBeNull()
    expect(sample.querySelector('.eb-muted.unit')?.textContent).toBe('documents')
    await typeInto(input(sample, 'input.count'), '2')

    const unnest = await addStage('Unnest array')
    expect(unnest.querySelector('input.alias')).toBeNull()
    await choose(select(unnest, '.ufield select'), 'arr')
    await typeInto(input(unnest, 'input.index'), 'idx')

    expect(previewText()).toBe(
      [
        'db.fx_bson.aggregate([',
        '  { "$sample": { "size": 2 } },',
        '  { "$unwind": { "path": "$arr", "includeArrayIndex": "idx" } },',
        '  { "$limit": 100 }',
        '])',
      ].join('\n'),
    )
  })

  it('the element index field of Unnest array has a visible name (`index as`), so it is clear what it is even when filled and the placeholder is gone', async () => {
    await openBasic()

    // The name and the field are one unit (`.index-group`). Kept apart, when the row wrapped the name ended up at the
    // end of the upper line and the field on the lower one (observed in the real console, 2026-09-26, Mongo card).
    const native = await addStage('Unnest array')
    const nativeGroup = native.querySelector('.eb-unnest > .index-group') as Element

    expect(Array.from(nativeGroup.children, (child) => child.textContent)[0]).toBe('index as')
    expect(nativeGroup.lastElementChild).toBe(input(native, 'input.index'))
    expect(input(native, 'input.index').getAttribute('aria-label')).toBe('Index field (optional)')
    expect(input(native, 'input.index').placeholder).toBe('optional')

    await unmount()
    resetEditorBuilderStore()
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const mongo = await addStage('Unnest array')
    const mongoLine = mongo.querySelector('.eb-unnest') as Element

    expect(Array.from(mongoLine.children, (child) => child.textContent)[1]).toBe('each element in place of the array')
    expect(mongoLine.lastElementChild?.className).toBe('index-group')
    expect(mongoLine.lastElementChild?.firstElementChild?.textContent).toBe('index as')
    expect(mongoLine.lastElementChild?.lastElementChild).toBe(input(mongo, 'input.index'))
  })
})

describe('the fields each card receives are those the card before it puts out', () => {
  it('a Where after a summary offers only the grouping field and the summary columns, without the document ID, and the type follows', async () => {
    await openBasic()

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.eb-group-by .eb-chips select'), 'active')
    const where = await addStage('Where')

    expect(options(select(where, '.ffield select'))).toEqual([
      ['', 'Field'],
      ['active', 'active · boolean'],
      ['count', 'count · number'],
    ])

    await choose(select(where, '.ffield select'), 'count')
    expect(select(where, '.type select').value).toBe('number')
    await typeInto(input(where, 'input.value'), '2')
    expect(previewText()).toContain('.where(field("count").equal(2))')

    // A card before the summary has the source's own fields (Document ID included).
    const sort = await addStage('Sort')
    await click(button(sort, 'Move stage up'))
    await click(button(sort, 'Move stage up'))
    await advance()
    expect(cardTitles()).toEqual(['Sort', 'Summarize', 'Where', 'Limit'])
    expect(optionValues(select(card('Sort'), '.sfield select'))).toEqual(['', '__name__', ...BASIC_NAMES])
  })

  it('a card after Select fields has only the selected fields (and the document ID), and a field picked earlier and then removed from Select stays visible as the value (not changed silently)', async () => {
    await openBasic()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'price')
    await typeInto(input(where, 'input.value'), '2')

    const selectCard = await addStage('Select fields')
    await choose(select(selectCard, '.eb-chips select'), 'price')
    await choose(select(selectCard, '.eb-chips select'), 'qty')
    // Moves Where after Select.
    await click(button(card('Where'), 'Move stage down'))
    await advance()

    expect(cardTitles()).toEqual(['Select fields', 'Where', 'Limit'])
    expect(optionValues(select(card('Where'), '.ffield select'))).toEqual(['__name__', 'price', 'qty'])

    // price was removed from Select, and the value of Where stays visible as one option.
    await click(button(card('Select fields'), 'Remove price'))
    await advance()

    expect(select(card('Where'), '.ffield select').value).toBe('price')
    expect(optionValues(select(card('Where'), '.ffield select'))).toEqual(['price', '__name__', 'qty'])
    expect(previewText()).toContain('.where(field("price").equal(2))')
  })

  it('Mongo: after a summary there are `_id` (the grouping value) and the summary columns', async () => {
    saveRun(
      { 'fx_bson/a1': { __id__: { stringValue: 'a1' }, s: { stringValue: 'x' }, n: { integerValue: '1' } } },
      MONGO_DATABASE,
    )
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'sum')
    await choose(select(summarize, '.afield select'), 'n')
    await choose(select(summarize, '.eb-group-by .eb-chips select'), 's')
    const sort = await addStage('Sort')

    expect(options(select(sort, '.sfield select'))).toEqual([
      ['', 'Field'],
      ['_id', '_id'],
      ['sum_n', 'sum_n · number'],
    ])
  })

  it('Mongo: after a Distinct on one field, `_id` (its value) is the only field, and summaries, unnesting and pills can pick `_id` too (not a select with nothing to pick)', async () => {
    saveRun(
      { 'fx_bson/a1': { __id__: { stringValue: 'a1' }, s: { stringValue: 'x' }, n: { integerValue: '1' } } },
      MONGO_DATABASE,
    )
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const distinct = await addStage('Distinct')
    await choose(select(distinct, '.eb-chips select'), 's')
    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'max')

    // 2026-09-26 review: this field was a select with only [['', 'Field']], so nothing could be entered.
    expect(options(select(summarize, '.afield select'))).toEqual([
      ['', 'Field'],
      ['_id', '_id'],
    ])
    expect(optionValues(select(summarize, '.eb-group-by .eb-chips select'))).toEqual(['', '_id'])

    await choose(select(summarize, '.afield select'), '_id')
    expect(previewText()).toContain('{ "$group": { "_id": null, "max__id": { "$max": "$_id" } } }')

    await click(button(summarize, 'Remove stage'))
    await advance()

    const unnest = await addStage('Unnest array')
    expect(optionValues(select(unnest, '.ufield select'))).toEqual(['', '_id'])
  })

  it('a field is an input when the fields are known but none is left to pick, because an earlier Remove fields removed all the known ones', async () => {
    await openBasic()

    const remove = await addStage('Remove fields')

    for (const name of BASIC_NAMES) {
      await choose(select(remove, '.eb-chips select'), name)
    }

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'sum')

    // A select with only a placeholder cannot take any value. The rule is the same as for the pill list (`isPicking`).
    expect(summarize.querySelector('.afield select')).toBeNull()
    await typeInto(input(summarize, 'input.afield'), 'extra')
    expect(previewText()).toContain('sum(field("extra")).as("sum_extra")')
  })

  it('the fields after Select fields are known even on an unknown source: the chosen pills become the select of the next card', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })

    const selectCard = await addStage('Select fields')
    const add = input(selectCard, '.eb-chips input')
    await typeInto(add, 'a, b')
    await keydown(add, { key: 'Enter' })
    const where = await addStage('Where')

    expect(card('Limit').querySelector('input.count')).not.toBeNull()
    expect(optionValues(select(where, '.ffield select'))).toEqual(['', '__name__', 'a', 'b'])
  })
})

describe('cards left out of the text: the footer says so, and Insert goes to the first problem instead of inserting', () => {
  it('a wrong value in Where (abc in a number field) leaves the card out and turns it red, Insert goes to that field, and once fixed it inserts', async () => {
    const pastes = await openBasic()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'qty')
    await typeInto(input(where, 'input.value'), 'abc')

    expect(input(where, 'input.value').classList.contains('invalid')).toBe(true)
    expect(card('Where').classList.contains('invalid')).toBe(true)
    expect(hintOf(card('Where'))).toBe('1 condition left out')
    expect(footerNote()).toBe('1 stage left out of the query')
    expect(previewText()).not.toContain('qty')

    await focusOn(input(card('Limit'), 'input.count'))
    await pressInsert()

    expect(pastes).toEqual([])
    expect(isOpen()).toBe(true)
    expect(active()).toBe(input(card('Where'), 'input.value'))
    expect(builderTools(tracks)).toEqual([])

    await typeInto(input(card('Where'), 'input.value'), '5')
    expect(card('Where').classList.contains('invalid')).toBe(false)
    expect(form().querySelector('.eb-problem')).toBeNull()

    await pressInsert()

    expect(pastes).toHaveLength(1)
    expect(editorText()).toContain('.where(field("qty").equal(5))')
  })

  it('a card just added is not red: the footer says so dimly, and it turns red only after the card is left or Insert is blocked', async () => {
    const pastes = await openBasic()

    const where = await addStage('Where')

    expect(where.classList.contains('invalid')).toBe(false)
    expect(hintOf(where)).toBe('')
    expect(form().querySelector('.eb-problem')?.textContent).toBe('1 stage left out of the query')
    expect(form().querySelector('.eb-problem')?.classList.contains('shown')).toBe(false)

    await pressInsert()

    expect(pastes).toEqual([])
    expect(card('Where').classList.contains('invalid')).toBe(true)
    expect(hintOf(card('Where'))).toBe('Add a condition')
    expect(form().querySelector('.eb-problem')?.classList.contains('shown')).toBe(true)
    expect(select(card('Where'), '.ffield select').classList.contains('invalid')).toBe(true)
    expect(active()).toBe(select(card('Where'), '.ffield select'))
  })

  it('the empty value of a Where whose field was just picked is not red until the card is left or Insert is blocked (2026-09-26 review: it was red as soon as the field was picked)', async () => {
    const pastes = await openBasic()

    const where = await addStage('Where')
    // qty is guessed to be a number. An empty number field means "not typed yet", not "wrong" (`valueReason` in
    // editorQuery).
    await choose(select(where, '.ffield select'), 'qty')

    expect(select(card('Where'), '.type select').value).toBe('number')
    expect(card('Where').classList.contains('invalid')).toBe(false)
    expect(input(card('Where'), 'input.value').classList.contains('invalid')).toBe(false)
    expect(form().querySelector('.eb-problem')?.classList.contains('shown')).toBe(false)

    // The same goes for a list operator (empty list).
    await choose(select(card('Where'), '.op select'), 'in')
    expect(card('Where').classList.contains('invalid')).toBe(false)

    await leave(input(card('Where'), 'input.value'))

    expect(card('Where').classList.contains('invalid')).toBe(true)
    expect(hintOf(card('Where'))).toBe('1 condition left out')
    expect(input(card('Where'), 'input.value').classList.contains('invalid')).toBe(true)
    expect(form().querySelector('.eb-problem')?.classList.contains('shown')).toBe(true)

    // When Insert is blocked, it turns red as well and the focus goes to the value field.
    await click(button(card('Where'), 'Remove stage'))
    await advance()
    const next = await addStage('Where')
    await choose(select(next, '.ffield select'), 'price')
    expect(card('Where').classList.contains('invalid')).toBe(false)

    await pressInsert()

    expect(pastes).toEqual([])
    expect(card('Where').classList.contains('invalid')).toBe(true)
    expect(active()).toBe(input(card('Where'), 'input.value'))
  })

  it('the footer is red when any card is red: a card with a wrong typed value is red before it is left, and also after closing and reopening (2026-09-26 review)', async () => {
    await openBasic()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'qty')
    await typeInto(input(where, 'input.value'), 'abc')

    expect(card('Where').classList.contains('invalid')).toBe(true)
    expect(form().querySelector('.eb-problem')?.classList.contains('shown')).toBe(true)

    // Closing discards the record of which fields were left (it is the dialog's state). The card is red because of the
    // wrong value, and so is the footer.
    await click(form().querySelector('button.eb-cancel') as Element)
    await advance()
    await openDialog()

    expect(card('Where').classList.contains('invalid')).toBe(true)
    expect(form().querySelector('.eb-problem')?.textContent).toBe('1 stage left out of the query')
    expect(form().querySelector('.eb-problem')?.classList.contains('shown')).toBe(true)
  })

  it('an empty row (just added) does not block a Where whose other row becomes text', async () => {
    const pastes = await openBasic()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'status')
    await typeInto(input(where, 'input.value'), 'open')
    await click(button(where, 'Move stage up'))
    await advance()
    await click(form().querySelector('.eb-add-row-button') as Element)
    await advance()

    expect(card('Where').querySelectorAll('.eb-filter')).toHaveLength(2)
    expect(form().querySelector('.eb-problem')).toBeNull()

    await pressInsert()

    expect(pastes).toEqual([
      ['db.pipeline()', '  .collection("fx_basic")', '  .where(field("status").equal("open"))', '  .limit(100)'].join(
        '\n',
      ),
    ])
    expect(dialog().open).toBe(false)
  })

  it('a row with only a value goes to its field input, a card with two wrong rows reports both, and a card without rows goes to its add row button', async () => {
    const pastes = await openBuilder({ crumbs: ['fx_basic'] })

    const where = await addStage('Where')
    await typeInto(input(where, 'input.value'), '5')
    await click(button(where, 'Remove condition'))
    await advance()
    expect(card('Where').querySelectorAll('.eb-filter')).toHaveLength(0)

    await pressInsert()
    expect(pastes).toEqual([])
    expect(active()).toBe(card('Where').querySelector('.eb-add-row-button'))
    expect(card('Where').querySelector('.eb-add-row-button')?.classList.contains('invalid')).toBe(true)

    await click(card('Where').querySelector('.eb-add-row-button') as Element)
    await advance()
    const first = () => card('Where').querySelectorAll('.eb-filter')[0] as Element
    await typeInto(input(first(), 'input.value'), '5')
    await click(card('Where').querySelector('.eb-add-row-button') as Element)
    await advance()
    const second = () => card('Where').querySelectorAll('.eb-filter')[1] as Element
    await typeInto(input(second(), 'input.ffield'), 'status')
    await choose(select(second(), '.type select'), 'number')
    await typeInto(input(second(), 'input.value'), 'x')

    expect(hintOf(card('Where'))).toBe('2 conditions left out')

    await pressInsert()

    expect(pastes).toEqual([])
    expect(active()).toBe(input(first(), 'input.ffield'))
    expect(input(first(), 'input.ffield').classList.contains('invalid')).toBe(true)
    expect(input(second(), 'input.value').classList.contains('invalid')).toBe(true)
  })

  it('a red Limit is not inserted either and gets the focus, and the first problem follows the list order (card → field within the card)', async () => {
    const pastes = await openBasic()
    const limit = () => input(card('Limit'), 'input.count')

    // The letter O: the limit is left out of the text.
    await typeInto(limit(), '1O')

    expect(limit().classList.contains('invalid')).toBe(true)
    expect(hintOf(card('Limit'))).toBe('Use a whole number, 1 or more')
    expect(previewText()).not.toContain('.limit(')
    expect(footerNote()).toBe('1 stage left out of the query')

    await pressInsert()

    expect(pastes).toEqual([])
    expect(active()).toBe(limit())

    // Offset (-1) and Where (abc) are left out as well; both went before the final Limit (`insertStage`). In list order
    // the first problem is Offset. The footer counts three.
    const offset = await addStage('Offset')
    await typeInto(input(offset, 'input.count'), '-1')
    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'qty')
    await typeInto(input(where, 'input.value'), 'abc')

    expect(cardTitles()).toEqual(['Offset', 'Where', 'Limit'])
    expect(footerNote()).toBe('3 stages left out of the query')
    await pressInsert()
    expect(active()).toBe(input(card('Offset'), 'input.count'))
    expect(hintOf(card('Offset'))).toBe('Use a whole number, 0 or more')

    await click(button(card('Offset'), 'Remove stage'))
    await advance()
    await pressInsert()
    expect(active()).toBe(input(card('Where'), 'input.value'))

    await typeInto(input(card('Where'), 'input.value'), '5')
    await pressInsert()
    expect(pastes).toEqual([])
    expect(active()).toBe(limit())

    await typeInto(limit(), '10')
    await advance()
    expect(form().querySelector('.eb-problem')).toBeNull()

    await pressInsert()

    expect(pastes).toHaveLength(1)
    expect(editorText()).toContain('.limit(10)')
  })

  it('a card left out only in part (a `$` pill in Mongo) blocks too, and the footer says that it is a part', async () => {
    setUrl(MONGO_URL)
    const pastes = await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const selectCard = await addStage('Select fields')
    const add = input(selectCard, '.eb-chips input')
    await typeInto(add, '$z')
    await keydown(add, { key: 'Enter' })
    await typeInto(add, 's')
    await keydown(add, { key: 'Enter' })

    expect(Array.from(selectCard.querySelectorAll('.eb-chip'), (chip) => chip.classList.contains('invalid'))).toEqual([
      true,
      false,
    ])
    expect(footerNote()).toBe('Part of 1 stage left out of the query')
    expect(hintOf(card('Select fields'))).toBe("Field names can't start with $")
    expect(previewText()).toContain('"s": 1')
    expect(previewText()).not.toContain('$z')

    await pressInsert()
    expect(pastes).toEqual([])
    expect(active()).toBe(input(card('Select fields'), '.eb-chips input'))
  })

  it('Mongo: a limit of 0 is red and does not make `.limit(0)` (no limit)', async () => {
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const limit = input(card('Limit'), 'input.count')
    await typeInto(limit, '0')

    expect(limit.classList.contains('invalid')).toBe(true)
    expect(previewText()).toBe('db.fx_bson.find({})')
  })
})

describe('Insert into editor: puts the generated text into the editor and closes the dialog without running it', () => {
  it('inserts exactly what the preview shows in one paste, closes the dialog, and moves the focus to the editor', async () => {
    const pastes = await openBasic()
    const runs = vi.fn()
    runButton().addEventListener('click', runs)

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'status')
    await typeInto(input(where, 'input.value'), 'open')

    const shown = previewText()

    await pressInsert()

    expect(pastes).toEqual([shown])
    expect(editorText()).toBe(shown)
    expect(writeEditorText).toHaveBeenCalledTimes(1)
    expect(dialog().open).toBe(false)
    expect(host.querySelector('.editor-builder')).toBeNull()
    expect(focusEditor).toHaveBeenCalledTimes(1)
    expect(active()).toBe(content())
    // The builder does not run it: the user presses the console's Run button.
    expect(runs).not.toHaveBeenCalled()

    expect(builderTools(tracks).map((track) => track.props)).toEqual([
      { tool: 'editor_builder', screen: 'firestore_editor', outcome: 'insert', ...LANG },
    ])

    // Reopened, the inserted form is still there.
    await openDialog()
    expect(select(card('Where'), '.ffield select').value).toBe('status')
    expect(previewText()).toBe(shown)
  })

  it('does not paste when the editor already has that text (no wasted undo step), but still closes and counts it', async () => {
    const pastes = await openBuilder({
      lines: ['db.pipeline()', '  .collection("fx_basic")', '  .limit(100)'],
      crumbs: ['fx_basic'],
    })

    await pressInsert()

    expect(pastes).toEqual([])
    expect(dialog().open).toBe(false)
    expect(builderTools(tracks)).toHaveLength(1)
  })

  it('says that it could not write and keeps the dialog open when the editor does not accept the paste (reading back differs), and clears the message once it does', async () => {
    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    drawEditor({ crumbs: ['fx_basic'] })
    // The CodeMirror emulation is not attached yet, so a paste changes nothing.
    await mountButton()
    await openDialog()

    await pressInsert()

    const error = form().querySelector('.eb-insert-error')
    expect(error?.getAttribute('role')).toBe('alert')
    expect(error?.textContent).toBe("Couldn't write to the editor. Close the builder and edit the query directly.")
    expect(error?.closest('.eb-footer')).not.toBeNull()
    expect(isOpen()).toBe(true)
    expect(focusEditor).not.toHaveBeenCalled()
    expect(builderTools(tracks)).toEqual([])
    expect(editorText()).toBe(NATIVE_TEXT.join('\n'))

    // The editor accepts again: one more press inserts.
    const pastes = emulateCodeMirror()
    await pressInsert()

    expect(pastes).toHaveLength(1)
    expect(dialog().open).toBe(false)

    await openDialog()
    expect(form().querySelector('.eb-insert-error')).toBeNull()
  })

  it('closes without saying that it could not write when only part can be read back (the horizontal gap of a long line), so that the same text is not pasted again by another press', async () => {
    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    drawEditor({ crumbs: ['fx_basic'] })
    // CodeMirror draws the off-screen part of a line over 4000 characters as a div without a class inside the line
    // (LineGapWidget). The text is received in that shape.
    const target = content()
    const pastes: string[] = []
    target.addEventListener('paste', (event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
      pastes.push(text)
      target.innerHTML = text
        .split('\n')
        .map((line) =>
          line.length > 4000
            ? `<div class="cm-line">${escapeHtml(line.slice(0, 100))}<div></div></div>`
            : lineHtml(line),
        )
        .join('')
      event.preventDefault()
    })
    await mountButton()
    await openDialog()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), '__name__')
    await choose(select(where, '.op select'), 'in')
    await typeInto(
      input(where, 'input.value'),
      Array.from({ length: 400 }, (_, index) => `document_id_${index}`).join(', '),
    )

    await pressInsert()

    expect(pastes).toHaveLength(1)
    expect(pastes[0]?.split('\n').some((line) => line.length > 4000)).toBe(true)
    expect(host.querySelector('.eb-insert-error')).toBeNull()
    expect(dialog().open).toBe(false)
    expect(builderTools(tracks)).toHaveLength(1)
  })

  it('inserts the pill as well when a name was typed in the pill field and Insert is pressed without Enter (the press leaves the field)', async () => {
    const pastes = await openBuilder({ crumbs: ['fx_basic'] })

    const summarize = await addStage('Summarize')
    const add = input(summarize, '.eb-group-by .eb-chips input')
    await focusOn(add)
    await typeInto(add, 'status')
    // The mousedown of pressing Insert makes the focus leave the field, and the click comes after that.
    await leave(add)
    await pressInsert()

    expect(pastes).toHaveLength(1)
    expect(pastes[0]).toContain('groups: ["status"]')
  })

  it('a typed collection does not become an option even after inserting, and the field stays an input', async () => {
    await openBuilder()

    await typeInto(input(source(), 'input.path'), 'fx_typed')
    await pressInsert()
    await openDialog()

    expect(source().querySelector('.path select')).toBeNull()
    expect(input(source(), 'input.path').value).toBe('fx_typed')
  })
})

describe('does not run: Mod+Enter does nothing anywhere, and the Run button of the console is neither blocked nor preceded by a write', () => {
  it('Mod+Enter inside the dialog, on the opening button, inside the editor card and on the body does not write, press or count anything', async () => {
    const pastes = await openBasic()
    const runs = vi.fn()
    runButton().addEventListener('click', runs)

    await typeInto(input(card('Limit'), 'input.count'), '30')
    const shown = previewText()

    const targets: Element[] = [
      input(card('Limit'), 'input.count'),
      select(source(), '.path select'),
      form(),
      dialog(),
      openButton(),
      runButton(),
      document.body,
    ]

    for (const target of targets) {
      const event = await pressRunShortcut(target)
      expect(event.defaultPrevented).toBe(false)
    }

    await advance(1_000)

    expect(runs).not.toHaveBeenCalled()
    expect(pastes).toEqual([])
    expect(writeEditorText).not.toHaveBeenCalled()
    expect(editorText()).toBe(NATIVE_TEXT.join('\n'))
    expect(isOpen()).toBe(true)
    expect(previewText()).toBe(shown)
    expect(builderTools(tracks)).toEqual([])
  })

  it('pressing the Run button of the console with the dialog closed runs the text of the editor as it is, and the builder does not block, write or open', async () => {
    const pastes = await openBasic()
    const runs: { text: string; isDefaultPrevented: boolean }[] = []
    runButton().addEventListener('click', (event) => {
      runs.push({ text: editorText(), isDefaultPrevented: event.defaultPrevented })
    })

    await typeInto(input(card('Limit'), 'input.count'), '40')
    await click(button(form(), 'Close'))
    await advance()
    await click(runButton().querySelector('.mdc-button__label') as Element)
    await advance(1_000)

    expect(runs).toEqual([{ text: NATIVE_TEXT.join('\n'), isDefaultPrevented: false }])
    expect(pastes).toEqual([])
    expect(writeEditorText).not.toHaveBeenCalled()
    expect(dialog().open).toBe(false)

    await openDialog()
    expect(input(card('Limit'), 'input.count').value).toBe('40')
  })
})

describe('source field: a select when the list is known and an input when it is not, with options only from what has been seen', () => {
  it('collects the root of the explorer (in its order), the place the explorer points to, and the collections in run results, with those after the root by name', async () => {
    await openBuilder({ items: ['fx_types', 'bigcoll', 'fx_basic'] })

    const path = () => select(source(), '.path select')

    expect(options(path())).toEqual([
      ['', 'Choose a collection'],
      ['fx_types', 'fx_types'],
      ['bigcoll', 'bigcoll'],
      ['fx_basic', 'fx_basic'],
    ])
    expect(path().value).toBe('')
    // The same words are not repeated next to it: the field's placeholder already says `Choose a collection` (measured
    // 2026-09-25: it was shown twice).
    expect(sourceHint()).toBeNull()

    // The explorer moved inside a document of a subcollection. What was seen stays in its order, and the collection it
    // points to (full path) is added. The **root** collections of the runs made in the meantime are added; for
    // subcollection results it is not the full path but their ID that becomes a collection group option.
    setExplorer({ crumbs: ['fx_parent', 'pa', 'sub', 's1'] })
    saveRun({ 'runs_coll/r1': {}, 'users/u1/orders/o1': {}, 'users/u2/orders/o2': {} })
    await advance(500)

    expect(optionValues(path())).toEqual([
      '',
      'fx_types',
      'bigcoll',
      'fx_basic',
      'fx_parent/pa/sub',
      'runs_coll',
      'users',
    ])

    await choose(select(source(), '.kind select'), 'collection_group')

    expect(optionValues(path())).toEqual(['', 'fx_types', 'bigcoll', 'fx_basic', 'orders', 'runs_coll', 'sub', 'users'])

    await choose(select(source(), '.kind select'), 'collection')
    await choose(path(), 'fx_parent/pa/sub')

    expect(previewText()).toBe(['db.pipeline()', '  .collection("fx_parent/pa/sub")', '  .limit(100)'].join('\n'))
    expect(optionValues(path())).not.toContain('')
  })

  it('changing a group ID to a collection keeps only known paths, without making up a root collection that was never seen', async () => {
    saveRun({ 'users/u1/orders/o1': {} })
    await openBuilder({ items: ['fx_basic'] })

    const path = () => select(source(), '.path select')

    await choose(select(source(), '.kind select'), 'collection_group')
    await choose(path(), 'orders')
    expect(previewText()).toContain('.collectionGroup("orders")')

    await choose(select(source(), '.kind select'), 'collection')

    expect(path().value).toBe('')
    expect(optionValues(path())).toEqual(['', 'fx_basic', 'users'])
    expect(insertButton().disabled).toBe(true)

    await choose(path(), 'fx_basic')
    await choose(select(source(), '.kind select'), 'collection_group')
    await choose(select(source(), '.kind select'), 'collection')
    expect(path().value).toBe('fx_basic')
  })

  it('is an input when no collection is known, without telling the user to open the explorer; it builds with the typed source, and a typed name does not become an option', async () => {
    await openBuilder({ lines: ['/* new query */'] })

    const path = () => input(source(), 'input.path')

    expect(source().querySelector('.path select')).toBeNull()
    expect(path().value).toBe('')
    expect(path().placeholder).toBe('collection or a/b/c path')
    expect(path().getAttribute('aria-label')).toBe('Collection path')
    expect(path().getAttribute('data-focus')).toBe('path')
    expect(path().getAttribute('spellcheck')).toBe('false')
    expect(path().getAttribute('autocomplete')).toBe('off')
    expect(path().classList.contains('mono')).toBe(true)
    expect(path().classList.contains('invalid')).toBe(false)
    expect(sourceHint()).toBeNull()
    expectNothingGone()

    await typeInto(path(), 'fx_ty')
    await typeInto(path(), 'fx_types')
    await advance(1_000)

    expect(previewText()).toBe(['db.pipeline()', '  .collection("fx_types")', '  .limit(100)'].join('\n'))
    expect(source().querySelector('.path select')).toBeNull()
    expect(active()).toBe(path())

    await typeInto(path(), 'fx_types/t1')
    expect(path().classList.contains('invalid')).toBe(true)
    expect(path().getAttribute('aria-invalid')).toBe('true')
    expect(sourceHint()).toBe("That's a document path")
  })

  it('becomes a select when a list appears: the typed value is selected, the focus of the input goes to the select, and further typing is swallowed', async () => {
    await openBuilder({ lines: ['/* new query */'] })

    expect(active()).toBe(input(source(), 'input.path'))
    await typeInto(input(source(), 'input.path'), 'fx_ty')

    // The user moved the explorer to the root (the explorer behind the dialog; the pass sees it without the dialog
    // being closed and reopened).
    setExplorer({ items: ['fx_basic', 'fx_types'] })
    await advance(500)

    const path = () => select(source(), '.path select')

    expect(source().querySelector('input.path')).toBeNull()
    expect(path().value).toBe('fx_ty')
    expect(optionValues(path())).toEqual(['fx_ty', 'fx_basic', 'fx_types'])
    expect(path().getAttribute('aria-label')).toBe('Collection path')
    expect(path().getAttribute('data-focus')).toBe('path')
    expect(active()).toBe(path())
    expectNothingGone()

    expect((await keydown(path(), { key: 'p' })).defaultPrevented).toBe(true)

    await choose(path(), 'fx_types')

    expect(previewText()).toBe(['db.pipeline()', '  .collection("fx_types")', '  .limit(100)'].join('\n'))
    expect(optionValues(path())).toEqual(['fx_basic', 'fx_types'])
  })

  it('keeps the typed ID when changing from collection group to collection with no known path', async () => {
    await openBuilder({ lines: ['/* new query */'] })

    await choose(select(source(), '.kind select'), 'collection_group')
    await typeInto(input(source(), 'input.path'), 'orders')
    expect(previewText()).toContain('.collectionGroup("orders")')

    await choose(select(source(), '.kind select'), 'collection')

    expect(input(source(), 'input.path').value).toBe('orders')
    expect(previewText()).toContain('.collection("orders")')
  })

  it('a collection group is an input too when unknown: the placeholder says ID, and an ID with `/` is red and cannot be inserted', async () => {
    await openBuilder()

    await choose(select(source(), '.kind select'), 'collection_group')

    const path = () => input(source(), 'input.path')

    expect(path().placeholder).toBe('collection ID')
    expect(path().getAttribute('aria-label')).toBe('Collection ID')

    await typeInto(path(), 'users/orders')

    expect(path().classList.contains('invalid')).toBe(true)
    expect(sourceHint()).toBe('Use a collection ID')
    expect(insertButton().disabled).toBe(true)
    expect(insertButton().title).toBe('Use a collection ID')

    await choose(select(source(), '.kind select'), 'collection')
    await typeInto(path(), 'fx_parent/pa/fx_group')
    await choose(select(source(), '.kind select'), 'collection_group')

    expect(path().value).toBe('fx_group')
    expect(previewText()).toContain('.collectionGroup("fx_group")')
  })
})

describe('field input: a select when the fields the card receives are known', () => {
  it('Where: the document ID and the fields of the results (with the types seen), and picking one sets the type of the row (until the user picks a type)', async () => {
    await openBasic()

    const where = await addStage('Where')
    const field = () => select(where, '.ffield select')

    expect(active()).toBe(field())
    expect(options(field())).toEqual([
      ['', 'Field'],
      ['__name__', 'Document ID'],
      ['active', 'active · boolean'],
      ['name', 'name · string'],
      ['price', 'price · number'],
      ['qty', 'qty · number'],
      ['status', 'status · string'],
    ])
    expect(field().getAttribute('aria-label')).toBe('Field')
    expectNothingGone()

    await choose(field(), 'qty')
    expect(select(where, '.type select').value).toBe('number')
    expect(optionValues(field())[0]).toBe('__name__')

    await choose(field(), 'active')
    expect(select(where, '.type select').value).toBe('boolean')
    expect(select(where, '.value select').value).toBe('true')

    await choose(select(where, '.type select'), 'string')
    await choose(field(), 'qty')
    expect(select(where, '.type select').value).toBe('string')
  })

  it('Sort has the document ID, while summaries and pills do not', async () => {
    await openBasic()

    const sort = await addStage('Sort')
    expect(active()).toBe(select(sort, '.sfield select'))
    expect(optionValues(select(sort, '.sfield select'))).toEqual(['', '__name__', ...BASIC_NAMES])

    const selectCard = await addStage('Select fields')
    expect(optionValues(select(selectCard, '.eb-chips select'))).toEqual(['', ...BASIC_NAMES])

    await click(button(selectCard, 'Remove stage'))
    await advance()

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'avg')

    expect(optionValues(select(summarize, '.afield select'))).toEqual(['', ...BASIC_NAMES])
    expect(optionValues(select(summarize, '.eb-group-by .eb-chips select'))).toEqual(['', ...BASIC_NAMES])
  })

  it('is an input that builds with whatever is typed when the fields of this source are unknown, and becomes a select when results of a run by the user arrive', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })

    const where = await addStage('Where')
    const sort = await addStage('Sort')
    const whereField = () => input(card('Where'), 'input.ffield')
    const sortField = () => input(card('Sort'), 'input.sfield')

    expect(where.querySelector('.ffield select')).toBeNull()
    expect(whereField().placeholder).toBe('field')
    expect(whereField().getAttribute('aria-label')).toBe('Field')
    expect(whereField().getAttribute('data-focus')).toMatch(/^filter-field:/)
    expect(whereField().getAttribute('spellcheck')).toBe('false')
    expect(whereField().getAttribute('autocomplete')).toBe('off')
    expect(whereField().classList.contains('mono')).toBe(true)
    expect(sort.querySelector('input.sfield')?.getAttribute('aria-label')).toBe('Sort field')
    expectNothingGone()

    await typeInto(whereField(), 'status')
    await typeInto(input(card('Where'), 'input.value'), 'a')
    await typeInto(sortField(), 'yyy')
    expect(previewText()).toBe(
      [
        'db.pipeline()',
        '  .collection("fx_basic")',
        '  .where(field("status").equal("a"))',
        '  .sort(field("yyy").ascending())',
        '  .limit(100)',
      ].join('\n'),
    )
    expect(select(card('Where'), '.type select').value).toBe('string')

    // The focus is in another field (limit). When results arrive, the field input becomes a select: the typed name is
    // selected even if the results do not have it, and names used by the cards that receive the source as it is are
    // options too. The focus does not move (it was not in the input).
    const limit = input(card('Limit'), 'input.count')
    await focusOn(limit)
    saveRun({ 'fx_basic/b1': { qty: { integerValue: '1' } } })
    await advance(500)

    expect(card('Where').querySelector('input.ffield')).toBeNull()
    expect(select(card('Where'), '.ffield select').value).toBe('status')
    expect(options(select(card('Where'), '.ffield select'))).toEqual([
      ['__name__', 'Document ID'],
      ['qty', 'qty · number'],
      ['status', 'status'],
      ['yyy', 'yyy'],
    ])
    expect(select(card('Sort'), '.sfield select').value).toBe('yyy')
    expect(active()).toBe(limit)
    expectNothingGone()
  })

  it('the field of a summary is an input too when unknown, and builds with whatever is typed', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'sum')

    const summaryField = input(summarize, 'input.afield')

    expect(summaryField.placeholder).toBe('field')
    expect(summaryField.getAttribute('aria-label')).toBe('Sum of field')

    await typeInto(summaryField, 'price')
    expect(previewText()).toContain('sum(field("price"))')
  })

  it('turns red when left without picking a field (a row just added is not red)', async () => {
    await openBasic()

    const where = await addStage('Where')
    const field = () => select(where, '.ffield select')

    expect(field().classList.contains('invalid')).toBe(false)
    await leave(field())
    expect(field().classList.contains('invalid')).toBe(true)
    expect(field().getAttribute('aria-invalid')).toBe('true')
  })

  it('the focus goes to the select when results arrive while the input has the focus, and further typing is swallowed', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })

    const where = await addStage('Where')
    const row = () => card('Where').querySelector('.eb-filter') as Element

    expect(active()).toBe(input(row(), 'input.ffield'))
    await typeInto(input(row(), 'input.ffield'), 'pri')
    const focusKey = input(row(), 'input.ffield').getAttribute('data-focus')

    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    await advance(500)

    const field = () => select(row(), '.ffield select')

    expect(where.querySelector('input.ffield')).toBeNull()
    expect(field().value).toBe('pri')
    expect(field().getAttribute('data-focus')).toBe(focusKey)
    expect(field().getAttribute('aria-label')).toBe('Field')
    expect(active()).toBe(field())

    for (const key of ['c', 'e', ' ', 'Q']) {
      expect((await keydown(field(), { key, shiftKey: key === 'Q' })).defaultPrevented).toBe(true)
    }

    await act(async () => {
      field().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect((await keydown(field(), { key: 'p' })).defaultPrevented).toBe(false)
    expect(field().value).toBe('pri')
  })

  it('names used by the form become options after trimming, so a typed `price ` and the seen `price` are not two rows, and a typed `$x` in Mongo is not an option of other fields', async () => {
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const where = await addStage('Where')
    await typeInto(input(where, 'input.ffield'), '$x')
    await click(where.querySelector('.eb-add-row-button') as Element)
    await advance()
    const second = () => card('Where').querySelectorAll('.eb-filter')[1] as Element
    await typeInto(input(second(), 'input.ffield'), 'price ')
    await addStage('Sort')

    saveRun(
      { 'fx_bson/a1': { __id__: { stringValue: 'a1' }, price: { doubleValue: 1.5 }, qty: { integerValue: '1' } } },
      MONGO_DATABASE,
    )
    await advance(500)

    const first = select(card('Where').querySelector('.eb-filter') as Element, '.ffield select')
    const priced = select(second(), '.ffield select')

    expect(first.value).toBe('$x')
    expect(first.classList.contains('invalid')).toBe(true)
    expect(optionValues(select(card('Sort'), '.sfield select'))).toEqual(['', '_id', 'price', 'qty'])
    expect(priced.value).toBe('price')
    expect(optionValues(priced)).toEqual(['_id', 'price', 'qty'])
  })

  it('passing through fields does not change the typed value: a value that turned into true on a boolean field comes back on the next field', async () => {
    await openBasic()

    const where = await addStage('Where')
    const rows = () => Array.from(card('Where').querySelectorAll('.eb-filter'))
    const field = (index: number) => select(rows()[index] as Element, '.ffield select')

    await choose(field(0), 'name')
    await typeInto(input(rows()[0] as Element, 'input.value'), 'order-42')
    expect(previewText()).toContain('.where(field("name").equal("order-42"))')

    await choose(field(0), 'active')
    expect(select(rows()[0] as Element, '.value select').value).toBe('true')
    await choose(field(0), 'status')

    expect(select(rows()[0] as Element, '.type select').value).toBe('string')
    expect(input(rows()[0] as Element, 'input.value').value).toBe('order-42')
    expect(previewText()).toContain('.where(field("status").equal("order-42"))')

    await click(where.querySelector('.eb-add-row-button') as Element)
    await advance()
    await choose(field(1), 'active')
    await choose(field(1), 'qty')

    const qtyValue = input(rows()[1] as Element, 'input.value')
    expect(qtyValue.value).toBe('')
    expect(qtyValue.classList.contains('invalid')).toBe(false)

    await choose(field(1), 'active')
    await choose(select(rows()[1] as Element, '.value select'), 'false')
    await choose(field(1), 'name')
    expect(input(rows()[1] as Element, 'input.value').value).toBe('false')
  })

  it('a name cut off in a narrow field is shown in full by title, the selected row shows only the name, and an empty field (placeholder) is dim', async () => {
    await openBasic()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'price')
    const selectCard = await addStage('Select fields')
    await choose(select(selectCard, '.eb-chips select'), 'name')

    const path = select(source(), '.path select')
    const field = select(card('Where'), '.ffield select')

    expect(path.getAttribute('title')).toBe('fx_basic')
    expect(field.getAttribute('title')).toBe('price')
    expect(options(field).find(([value]) => value === 'price')).toEqual(['price', 'price'])
    expect(options(field).find(([value]) => value === 'qty')).toEqual(['qty', 'qty · number'])
    expect(field.classList.contains('placeholder')).toBe(false)
    expect(card('Select fields').querySelector('.eb-chip .text')?.getAttribute('title')).toBe('name')
    expect(select(card('Select fields'), '.eb-chips select').classList.contains('placeholder')).toBe(true)

    await click(card('Where').querySelector('.eb-add-row-button') as Element)
    await advance()

    const empty = select(card('Where').querySelectorAll('.eb-filter')[1] as Element, '.ffield select')
    expect(empty.value).toBe('')
    expect(empty.classList.contains('placeholder')).toBe(true)
    expect(empty.getAttribute('title')).toBeNull()
  })
})

describe('learns fields from the runs the user makes, even while the dialog is closed', () => {
  it('learns from runs made while the dialog is closed, and what was learned stays even if a later run that changed the shape replaces it', async () => {
    drawEditor({ crumbs: ['fx_basic'] })
    emulateCodeMirror()
    await mountButton()

    // The user ran twice in Code without opening the dialog: a document query, then a select.
    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    await advance(500)
    saveRun({ 'fx_basic/b1': { qty: BASIC_FIELDS.qty as ValueObj } }, NATIVE_DATABASE, ['collection', 'select'])
    await advance(500)

    await openDialog()
    const where = await addStage('Where')

    expect(optionValues(select(where, '.ffield select'))).toEqual(['', '__name__', ...BASIC_NAMES])
  })

  it('learns on attaching from a run made before the button was attached, for the root collection, the collection group and the whole database as the source', async () => {
    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    await openBuilder({ items: ['fx_basic'] })

    await choose(select(source(), '.kind select'), 'database')
    const where = await addStage('Where')
    expect(optionValues(select(where, '.ffield select'))).toEqual(['', '__name__', ...BASIC_NAMES])

    await choose(select(source(), '.kind select'), 'collection_group')
    await choose(select(source(), '.path select'), 'fx_basic')
    expect(optionValues(select(card('Where'), '.ffield select'))).toEqual(['', '__name__', ...BASIC_NAMES])
  })

  it.each([
    ['select', false],
    ['remove_fields', false],
    ['aggregate', false],
    ['distinct', false],
    ['unnest', false],
    ['add_fields', false],
    ['find_nearest', false],
    ['where', true],
    ['sort', true],
    ['offset', true],
    ['limit', true],
    ['sample', true],
  ])(
    'Native: whether it learns from a run with a `%s` stage in the request: %s (allowlist)',
    async (stage, isLearned) => {
      await openBuilder({ crumbs: ['fx_basic'] })

      const where = await addStage('Where')
      saveRun({ 'fx_basic/b1': BASIC_FIELDS }, NATIVE_DATABASE, ['collection', stage])
      await advance(500)

      expect(where.querySelector('.ffield select') !== null).toBe(isLearned)
    },
  )

  it('a run with 0 documents tells nothing about fields, so the field stays an input without any note, and it becomes a select after a run that returns documents', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })

    const where = await addStage('Where')
    await typeInto(input(where, 'input.ffield'), 'qty')

    saveRun({})
    await advance(500)

    expect(input(card('Where'), 'input.ffield').value).toBe('qty')
    expectNothingGone()

    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    await advance(500)

    expect(select(card('Where'), '.ffield select').value).toBe('qty')
    expect(optionValues(select(card('Where'), '.ffield select'))).toContain('status')
  })

  it('the result of a summary (rows without a name) tells nothing, and it learns from a run that returned documents', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })

    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'sum')

    saveRunResults([{ fields: { sum_qty: { integerValue: '12' }, active: { booleanValue: true } } }], NATIVE_DATABASE, [
      'collection',
      'aggregate',
    ])
    await advance(500)

    expect(card('Summarize').querySelector('input.afield')).not.toBeNull()
    expect(card('Summarize').querySelector('.eb-group-by .eb-chips input')).not.toBeNull()

    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    await advance(500)

    expect(optionValues(select(card('Summarize'), '.afield select'))).toContain('qty')
    expect(card('Summarize').querySelector('.eb-group-by .eb-chips select')).not.toBeNull()
  })

  it('Mongo: does not learn when there are only the results of the last inserted query (selected fields), and learns when there are fields beyond what was inserted', async () => {
    setUrl(MONGO_URL)
    const pastes = await openBuilder({ dialect: 'mongo', crumbs: ['fx_basic'] })

    const selectCard = await addStage('Select fields')
    const add = input(selectCard, '.eb-chips input')
    await typeInto(add, 'qty')
    await keydown(add, { key: 'Enter' })
    // The new card went before the final Limit. Moved after Limit, the order can be written as find (projection).
    await click(button(selectCard, 'Move stage down'))
    await advance()
    await pressInsert()

    expect(pastes).toHaveLength(1)
    expect(pastes[0]).toBe(['db.fx_basic.find({}, { "qty": 1 })', '  .limit(100)'].join('\n'))

    // The dialog was reopened and Select removed, but not inserted again. The editor still has the inserted text, so
    // running it with the dialog closed gives only `_id` and `qty`. Taking that as the source's list of fields would
    // turn every field input into a select with just `qty` (third and fourth reviews).
    await openDialog()
    await click(button(card('Select fields'), 'Remove stage'))
    await advance()
    await click(button(form(), 'Close'))
    await advance()
    saveRun({ 'fx_basic/b1': { __id__: { stringValue: 'b1' }, qty: BASIC_FIELDS.qty as ValueObj } }, MONGO_DATABASE)
    await advance(500)
    await openDialog()

    const where = await addStage('Where')
    expect(where.querySelector('input.ffield')).not.toBeNull()
    await typeInto(input(where, 'input.ffield'), 'price')

    // The projection was deleted in Code and the query run. The results have fields beyond what was inserted, so they
    // are not the results of the inserted query, and it learns from them.
    saveRun({ 'fx_basic/b1': { __id__: { stringValue: 'b1' }, ...BASIC_FIELDS } }, MONGO_DATABASE)
    await advance(500)

    expect(select(card('Where'), '.ffield select').value).toBe('price')
    expect(optionValues(select(card('Where'), '.ffield select'))).toEqual(['_id', ...BASIC_NAMES])
  })

  it('Mongo: when the results have only `_id`, the fields are unknown and the field stays an input', async () => {
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    saveRun({ 'fx_bson/a1': { __id__: { stringValue: 'a1' } } }, MONGO_DATABASE)
    await advance(500)

    await addStage('Where')
    await addStage('Select fields')
    const summarize = await addStage('Summarize')
    await choose(select(summarize, '.fn select'), 'sum')

    expect(card('Where').querySelector('input.ffield')).not.toBeNull()
    expect(card('Select fields').querySelector('.eb-chips input')).not.toBeNull()
    expect(card('Summarize').querySelector('input.afield')).not.toBeNull()
    expect(card('Summarize').querySelector('.eb-group-by .eb-chips input')).not.toBeNull()
  })

  it('Mongo: does not learn from the results of an inserted Unnest array with an element index on an unknown collection, so a nonexistent `idx` does not become a field of the source', async () => {
    setUrl(MONGO_URL)
    const pastes = await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const unnest = await addStage('Unnest array')
    await typeInto(input(unnest, 'input.ufield'), 'arr')
    await typeInto(input(unnest, 'input.index'), 'idx')
    await pressInsert()

    expect(pastes).toEqual([
      [
        'db.fx_bson.aggregate([',
        '  { "$unwind": { "path": "$arr", "includeArrayIndex": "idx" } },',
        '  { "$limit": 100 }',
        '])',
      ].join('\n'),
    ])

    // The result of running that text. The source is unknown, so names cannot tell, but the element index (`idx`) is
    // there. 2026-09-26 review: it learned from this, a nonexistent `idx · number` appeared in every field input, and
    // `arr` took the type of its elements (number).
    saveRun(
      {
        'fx_bson/a1': {
          __id__: { stringValue: 'a1' },
          arr: { integerValue: '1' },
          idx: { integerValue: '0' },
          s: { stringValue: 'x' },
        },
      },
      MONGO_DATABASE,
    )
    await advance(500)
    await openDialog()
    await click(button(card('Unnest array'), 'Remove stage'))
    await advance()

    const where = await addStage('Where')
    expect(where.querySelector('input.ffield')).not.toBeNull()

    // It learns from results without an element index (other text was run in Code).
    saveRun(
      { 'fx_bson/a1': { __id__: { stringValue: 'a1' }, arr: { arrayValue: { values: [] } }, s: { stringValue: 'x' } } },
      MONGO_DATABASE,
    )
    await advance(500)

    expect(optionValues(select(card('Where'), '.ffield select'))).toEqual(['', '_id', 'arr', 's'])
  })

  it('Mongo: fields starting with `$` are not options even if the results have them, and `_id` appears only in Where and Sort', async () => {
    saveRun(
      {
        'fx_bson/__oid66f2a1b2c3d4e5f607182931__': {
          __id__: { mapValue: { fields: { __oid__: { stringValue: '66f2a1b2c3d4e5f607182931' } } } },
          s: { stringValue: 'a' },
          $x: { integerValue: '1' },
        },
      },
      MONGO_DATABASE,
    )
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 's')

    expect(options(select(where, '.ffield select'))).toEqual([
      ['_id', '_id'],
      ['s', 's'],
    ])

    const sort = await addStage('Sort')
    expect(optionValues(select(sort, '.sfield select'))).toEqual(['', '_id', 's'])

    const selectCard = await addStage('Select fields')
    expect(optionValues(select(selectCard, '.eb-chips select'))).toEqual(['', 's'])
  })
})

describe('pill field: the add field and the keyboard', () => {
  afterEach(() => {
    Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker')
  })

  it('picking from Add field makes a pill and the field returns to its placeholder, and fields already in are left out of the list', async () => {
    await openBasic()

    const selectCard = await addStage('Select fields')
    const add = () => select(card('Select fields'), '.eb-chips select')

    expect(active()).toBe(add())
    expect(add().getAttribute('aria-label')).toBe('Add field')
    expect(options(add())).toEqual([
      ['', 'Add field'],
      ['active', 'active · boolean'],
      ['name', 'name · string'],
      ['price', 'price · number'],
      ['qty', 'qty · number'],
      ['status', 'status · string'],
    ])
    expect(selectCard.querySelector('.eb-chips input')).toBeNull()

    await choose(add(), 'name')
    await choose(add(), 'qty')

    expect(chipTexts(card('Select fields'))).toEqual(['name', 'qty'])
    expect(add().value).toBe('')
    expect(optionValues(add())).toEqual(['', 'active', 'price', 'status'])
    expect(previewText()).toBe(
      ['db.pipeline()', '  .collection("fx_basic")', '  .select("__name__", "name", "qty")', '  .limit(100)'].join(
        '\n',
      ),
    )
  })

  it('pressing the text of a pill or an empty part of the box does not remove a pill (if the box were a label, the × of the first pill would be pressed)', async () => {
    await openBasic()
    await addStage('Select fields')
    await choose(select(card('Select fields'), '.eb-chips select'), 'name')
    await choose(select(card('Select fields'), '.eb-chips select'), 'qty')

    const box = card('Select fields').querySelector('.eb-chips') as HTMLElement

    expect(box.tagName).not.toBe('LABEL')

    const qtyText = Array.from(box.querySelectorAll('.eb-chip .text')).find((chip) => chip.textContent === 'qty')
    await click(qtyText as Element)
    await click(box)
    await advance(300)

    expect(chipTexts(box)).toEqual(['name', 'qty'])
  })

  it('removing a pill with × keeps the focus in the add field, and the removed field returns to the list', async () => {
    await openBasic()
    await addStage('Select fields')
    await choose(select(card('Select fields'), '.eb-chips select'), 'name')
    await choose(select(card('Select fields'), '.eb-chips select'), 'qty')

    const box = card('Select fields').querySelector('.eb-chips') as HTMLElement
    const remove = button(box, 'Remove name')
    await focusOn(remove)
    await click(remove)

    expect(chipTexts(box)).toEqual(['qty'])
    expect(active()).toBe(select(box, 'select'))
    expect(optionValues(select(box, 'select'))).toContain('name')
    expect(previewText()).toContain('.select("__name__", "qty")')
  })

  it('keys that move between rows (arrows, Home, End, letters) do not add a pill: they are swallowed and open the list, and one pick from the list is one pill', async () => {
    const showPicker = vi.fn()
    Object.defineProperty(HTMLSelectElement.prototype, 'showPicker', { value: showPicker, configurable: true })

    await openBasic()
    await addStage('Select fields')

    const add = () => select(card('Select fields'), '.eb-chips select')

    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'End', 'PageDown', 'q', 'S']) {
      expect((await keydown(add(), { key, shiftKey: key === 'S' })).defaultPrevented).toBe(true)
    }

    expect(showPicker).toHaveBeenCalledTimes(8)

    // Keys that open the list, keys that go to another field, and modified keys belong to the browser. Esc belongs to
    // the dialog (it closes it, at the end).
    for (const init of [{ key: ' ' }, { key: 'Tab' }, { key: 'Enter' }, { key: 'ArrowDown', altKey: true }]) {
      expect((await keydown(add(), init)).defaultPrevented).toBe(false)
    }

    expect(card('Select fields').querySelectorAll('.eb-chip')).toHaveLength(0)

    await choose(add(), 'qty')

    expect(chipTexts(card('Select fields'))).toEqual(['qty'])
  })

  it('swallows the key even in a browser that cannot open the list (no showPicker), and no pill is added', async () => {
    await openBasic()
    await addStage('Summarize')

    const add = select(card('Summarize'), '.eb-group-by .eb-chips select')

    expect('showPicker' in add).toBe(false)
    expect((await keydown(add, { key: 'ArrowDown' })).defaultPrevented).toBe(true)
    expect((await keydown(add, { key: 'a' })).defaultPrevented).toBe(true)
    expect(card('Summarize').querySelectorAll('.eb-chip')).toHaveLength(0)
  })
})

describe('pill field: the add field is an input when the fields are unknown', () => {
  async function openFields() {
    await openBuilder({ crumbs: ['fx_basic'] })
    await addStage('Select fields')
  }

  const chips = () => card('Select fields')

  it('Enter and a comma turn the typed name into a pill, Backspace in the empty field removes the last pill, and after × the focus stays in the input', async () => {
    await openFields()

    const add = () => input(chips(), '.eb-chips input')

    expect(chips().querySelector('.eb-chips select')).toBeNull()
    expect(active()).toBe(add())
    expect(add().getAttribute('aria-label')).toBe('Add field')
    expect(add().getAttribute('data-focus')).toMatch(/^fields:/)
    expect(add().placeholder).toBe('field')
    expect(add().classList.contains('mono')).toBe(true)
    expectNothingGone()

    await typeInto(add(), ' name ')
    expect((await keydown(add(), { key: 'Enter' })).defaultPrevented).toBe(true)
    expect(chipTexts(chips())).toEqual(['name'])
    expect(add().value).toBe('')
    // Enter neither closes the dialog nor inserts.
    expect(isOpen()).toBe(true)

    await typeInto(add(), 'qty')
    expect((await keydown(add(), { key: ',' })).defaultPrevented).toBe(true)
    expect(chipTexts(chips())).toEqual(['name', 'qty'])

    await typeInto(add(), 'name')
    await keydown(add(), { key: 'Enter' })
    await keydown(add(), { key: 'Enter' })
    expect(chipTexts(chips())).toEqual(['name', 'qty'])
    expect(add().value).toBe('')

    expect(previewText()).toBe(
      ['db.pipeline()', '  .collection("fx_basic")', '  .select("__name__", "name", "qty")', '  .limit(100)'].join(
        '\n',
      ),
    )

    await typeInto(add(), 'x')
    await keydown(add(), { key: 'Backspace' })
    expect(chipTexts(chips())).toEqual(['name', 'qty'])

    await typeInto(add(), '')
    await keydown(add(), { key: 'Backspace' })
    expect(chipTexts(chips())).toEqual(['name'])

    const remove = button(chips(), 'Remove name')
    await focusOn(remove)
    await click(remove)
    expect(chipTexts(chips())).toEqual([])
    expect(active()).toBe(add())
  })

  it('Enter and a comma while an IME is composing do not make a pill, and a Korean name is one pill', async () => {
    await openBuilder({ crumbs: ['fx_basic'] })
    await addStage('Summarize')

    const add = () => input(card('Summarize'), '.eb-group-by .eb-chips input')

    expect(add().getAttribute('aria-label')).toBe('Add field')

    await typeInto(add(), '가격')
    expect((await keydown(add(), { key: 'Enter', isComposing: true, keyCode: 229 })).defaultPrevented).toBe(false)
    expect((await keydown(add(), { key: ',', isComposing: true })).defaultPrevented).toBe(false)
    expect((await keydown(add(), { key: 'Process', keyCode: 229 })).defaultPrevented).toBe(false)
    expect(chipTexts(card('Summarize'))).toEqual([])
    expect(add().value).toBe('가격')

    await keydown(add(), { key: 'Enter', keyCode: 13 })
    expect(chipTexts(card('Summarize'))).toEqual(['가격'])
    expect(add().value).toBe('')

    expect(previewText()).toContain('groups: ["가격"]')
  })

  it('the focus goes to the add select when results arrive while the input has the focus: the text left in it becomes a pill, and the select swallows further typing', async () => {
    await openFields()

    const add = input(chips(), '.eb-chips input')

    expect(active()).toBe(add)
    await typeInto(add, 'not_in_results')
    await keydown(add, { key: 'Enter' })
    await typeInto(add, 'pri')

    saveRun({ 'fx_basic/b1': BASIC_FIELDS })
    await advance(500)

    const picker = () => select(chips(), '.eb-chips select')

    expect(chips().querySelector('.eb-chips input')).toBeNull()
    expect(active()).toBe(picker())
    expect(picker().getAttribute('data-focus')).toMatch(/^fields:/)
    expect(chipTexts(chips())).toEqual(['not_in_results', 'pri'])
    expect(optionValues(picker())).toEqual(['', 'active', 'name', 'price', 'qty', 'status'])
    expect(previewText()).toContain('.select("__name__", "not_in_results", "pri")')

    const showPicker = vi.fn()
    Object.defineProperty(HTMLSelectElement.prototype, 'showPicker', { value: showPicker, configurable: true })

    try {
      for (const key of ['c', 'e', ' ']) {
        expect((await keydown(picker(), { key })).defaultPrevented).toBe(true)
      }

      expect(showPicker).not.toHaveBeenCalled()

      await act(async () => {
        picker().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      })
      expect((await keydown(picker(), { key: 'q' })).defaultPrevented).toBe(true)
      expect(showPicker).toHaveBeenCalledTimes(1)
      expect(chipTexts(chips())).toEqual(['not_in_results', 'pri'])
    } finally {
      Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker')
    }
  })

  it('a typed name becomes a pill on leaving the field without Enter, so no name is left that shows in the field but not in the text', async () => {
    await openFields()

    const add = input(chips(), '.eb-chips input')

    await typeInto(add, 'price')
    await leave(add)

    expect(chipTexts(chips())).toEqual(['price'])
    expect(add.value).toBe('')
    expect(previewText()).toContain('.select("__name__", "price")')

    await leave(add)
    expect(chipTexts(chips())).toEqual(['price'])
  })

  it('a name being typed becomes a pill on closing with Esc too, and is still there on reopening (Select fields, Group by). 2026-09-26 review: only Esc lost it', async () => {
    await openFields()

    const add = input(chips(), '.eb-chips input')
    await focusOn(add)
    await typeInto(add, 'price')
    await keydown(add, { key: 'Escape' })
    await advance()

    expect(dialog().open).toBe(false)
    expect(active()).toBe(openButton())

    await openDialog()
    expect(chipTexts(chips())).toEqual(['price'])
    expect(previewText()).toContain('.select("__name__", "price")')

    // After Select the fields are known (the `price` pill), so it is removed and a Summarize is added on the unknown
    // source.
    await click(button(chips(), 'Remove stage'))
    await advance()
    const summarize = await addStage('Summarize')
    const group = input(summarize, '.eb-group-by .eb-chips input')
    await focusOn(group)
    await typeInto(group, 'status')
    await keydown(group, { key: 'Escape' })
    await advance()
    await openDialog()

    expect(chipTexts(card('Summarize').querySelector('.eb-group-by') as Element)).toEqual(['status'])
  })

  it('a name being typed stays as a pill in the form of its database when the dialog closes because the database in the URL changed, and is not in the form of the other database', async () => {
    await openFields()

    const add = input(chips(), '.eb-chips input')
    await focusOn(add)
    await typeInto(add, 'price')

    setUrl(OTHER_DATABASE_URL)
    await advance(1_000)
    expect(dialog().open).toBe(false)

    await openDialog()
    expect(cardTitles()).toEqual(['Limit'])
    await click(button(form(), 'Close'))
    await advance()

    setUrl(NATIVE_URL)
    await advance(1_000)
    await openDialog()

    expect(chipTexts(chips())).toEqual(['price'])
  })

  it('text with commas (pasted, or entered by an IME) makes a pill per name, not a single nonexistent field `name, qty`', async () => {
    await openFields()

    const add = () => input(chips(), '.eb-chips input')

    await typeInto(add(), 'name, qty,  price')
    expect(chipTexts(chips())).toEqual(['name', 'qty'])
    expect(add().value).toBe('price')
    await keydown(add(), { key: 'Enter' })
    expect(chipTexts(chips())).toEqual(['name', 'qty', 'price'])

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(add(), '가격,,수량,name')
      add().dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
    })
    expect(add().value).toBe('가격,,수량,name')
    expect(chipTexts(chips())).toEqual(['name', 'qty', 'price'])

    await keydown(add(), { key: 'Enter', keyCode: 13 })
    expect(chipTexts(chips())).toEqual(['name', 'qty', 'price', '가격', '수량'])
    expect(add().value).toBe('')

    expect(previewText()).toContain('.select("__name__", "name", "qty", "price", "가격", "수량")')
  })

  it('is an input when the fields are known but nothing is left to add (all known fields are pills), and picking the last one moves the focus to the input', async () => {
    saveRun({ 'fx_basic/b1': { qty: { integerValue: '3' }, price: { doubleValue: 1.5 } } })
    await openFields()

    const picker = select(chips(), '.eb-chips select')

    await focusOn(picker)
    await choose(picker, 'price')
    await choose(select(chips(), '.eb-chips select'), 'qty')

    const add = input(chips(), '.eb-chips input')

    expect(chips().querySelector('.eb-chips select')).toBeNull()
    expect(chipTexts(chips())).toEqual(['price', 'qty'])
    expect(active()).toBe(add)
    expect(add.getAttribute('data-focus')).toMatch(/^fields:/)

    await typeInto(add, 'name')
    await keydown(add, { key: 'Enter' })
    expect(chipTexts(chips())).toEqual(['price', 'qty', 'name'])

    const remove = button(chips(), 'Remove qty')
    await focusOn(remove)
    await click(remove)

    expect(optionValues(select(chips(), '.eb-chips select'))).toEqual(['', 'qty'])
    expect(active()).toBe(select(chips(), '.eb-chips select'))
  })

  it('Mongo: a typed `$` name is red and left out of the text (conditions, sorts, pills)', async () => {
    setUrl(MONGO_URL)
    await openBuilder({ dialect: 'mongo', crumbs: ['fx_bson'] })

    const where = await addStage('Where')
    const whereField = input(where, 'input.ffield')
    await typeInto(whereField, '$x')
    await typeInto(input(where, 'input.value'), 'a')

    // It is red even before the field is left: it is not empty, and the name is wrong.
    expect(whereField.classList.contains('invalid')).toBe(true)

    const sort = await addStage('Sort')
    const sortField = input(sort, 'input.sfield')
    await typeInto(sortField, '$y')
    expect(sortField.classList.contains('invalid')).toBe(true)

    await addStage('Select fields')
    const add = input(card('Select fields'), '.eb-chips input')
    await typeInto(add, '$z')
    await keydown(add, { key: 'Enter' })
    await typeInto(add, 's')
    await keydown(add, { key: 'Enter' })

    const chipsInvalid = Array.from(card('Select fields').querySelectorAll('.eb-chip'), (chip) =>
      chip.classList.contains('invalid'),
    )
    expect(chipsInvalid).toEqual([true, false])

    expect(previewText()).toContain('"s"')
    for (const bad of ['$x', '$y', '$z']) {
      expect(previewText()).not.toContain(bad)
    }
  })
})

describe('analytics: does not send user data', () => {
  it('sends one ui_view { screen } per opening of the dialog and one console_tool { screen, outcome: insert } per insert, and nothing for closing or cards', async () => {
    await openBasic()

    const where = await addStage('Where')
    await choose(select(where, '.ffield select'), 'qty')
    await typeInto(input(where, 'input.value'), '12345')
    await pressInsert()
    await openDialog()
    await click(button(card('Where'), 'Move stage up'))
    await typeInto(input(card('Limit'), 'input.count'), '7')
    await pressInsert()
    await openDialog()
    await click(button(form(), 'Close'))
    await advance()

    expect(builderViews(tracks).map((track) => track.props)).toEqual([
      { ui: 'editor_builder', screen: 'firestore_editor', ...LANG },
      { ui: 'editor_builder', screen: 'firestore_editor', ...LANG },
      { ui: 'editor_builder', screen: 'firestore_editor', ...LANG },
    ])
    expect(builderTools(tracks).map((track) => track.props)).toEqual([
      { tool: 'editor_builder', screen: 'firestore_editor', outcome: 'insert', ...LANG },
      { tool: 'editor_builder', screen: 'firestore_editor', outcome: 'insert', ...LANG },
    ])
    expect(
      tracks.filter((track) => track.props.ui === 'editor_builder' || track.props.tool === 'editor_builder'),
    ).toHaveLength(5)

    const sent = JSON.stringify([...builderViews(tracks), ...builderTools(tracks)].map((track) => track.props))

    for (const secret of ['fx_basic', 'qty', '12345', 'pipeline', 'equal', 'where', 'limit']) {
      expect(sent).not.toContain(secret)
    }

    expect(await fakeBrowser.storage.local.get()).toEqual({})
  })
})

// ── Fixed by the 2026-09-25 review ──────────────────────────────────────────────────────────────────────────────────
// Below are the behaviors that the review of the fourth version found and fixed. In all of them the query shown by the
// form and the generated text silently diverged.

describe('null row: the condition stays in the text even if an old value remains in the value field', () => {
  it('changing the type to null after typing a text value gives equal(null), without losing the condition', async () => {
    await openBasic()

    const where = await addStage('Where')
    await click(button(where, 'Move stage up'))
    await advance()
    const row = card('Where').querySelector('.eb-filter') as Element

    await choose(select(row, '.ffield select'), 'status')
    await typeInto(input(row, 'input.value'), 'abc')
    expect(previewText()).toContain('.where(field("status").equal("abc"))')

    await choose(select(row, '.type select'), 'null')

    expect(row.querySelector('.value')?.textContent).toBe('null')
    expect(previewText()).toBe(
      ['db.pipeline()', '  .collection("fx_basic")', '  .where(field("status").equal(null))', '  .limit(100)'].join(
        '\n',
      ),
    )
  })

  it('changing a null row of a list (in) to == gives equal(null) too, although the first element stays in the value field', async () => {
    await openBasic()

    const where = await addStage('Where')
    const row = where.querySelector('.eb-filter') as Element

    await choose(select(row, '.ffield select'), 'status')
    await choose(select(row, '.op select'), 'in')
    await typeInto(input(row, 'input.value'), 'a, b')
    await choose(select(row, '.type select'), 'null')
    await choose(select(row, '.op select'), 'eq')

    expect(previewText()).toContain('.where(field("status").equal(null))')
  })
})

describe('time zone of the date field', () => {
  it('the UTC offset in the title is that of the date of the value, not of today (daylight saving time)', async () => {
    vi.setSystemTime(new Date('2026-09-25T00:00:00Z'))
    // Like a place with daylight saving time: UTC+2 from April to October (4~10), UTC+1 otherwise.
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (this: Date) {
      const month = this.getUTCMonth()
      return month >= 3 && month <= 9 ? -120 : -60
    })
    await openBuilder({ crumbs: ['fx_basic'] })

    const where = await addStage('Where')
    await typeInto(input(where, 'input.ffield'), 't')
    await typeInto(input(where, 'input.value'), '2026-01-15T09:00:00Z')
    await choose(select(where, '.type select'), 'timestamp')

    const value = input(card('Where'), 'input.value')

    expect(value.type).toBe('datetime-local')
    expect(value.title).toBe('Local time (UTC+01:00) — written to the query as UTC')
    expect(previewText()).toContain('.where(field("t").equal(new Date("2026-01-15T09:00:00Z")))')
  })
})
