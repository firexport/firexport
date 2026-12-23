import type { EditorDialect } from './editorQuery'

// The **console side of the contract** for the Enterprise query editor (`f7e-single-panel-data-explorer`) (2026-09-25).
// Putting the text made by the builder (EditorBuilder.tsx) into the console's editor, moving the focus to the editor,
// and picking up collection names from the explorer all happen here. The builder does **not read** the editor's text
// (fourth version of the same day: the editor's text is the source of truth for the query). Reading (`readEditorText`)
// happens only inside writing (`writeEditorText`): before the write (nothing is pasted if the text is already the same)
// and after it (did it go in correctly). It is never read into the form. The builder neither presses nor watches the
// Run button either; the user runs the query with the console's own button (quick queries do press it:
// `clickEditorRun`, 2026-10-23). The selectors and texts are all **Google's**, and this file is their list, for the
// same reason that util.ts keeps the rules for scraping the table in one place. The builder does not use any console
// string that is not here.
//
// In the fifth version (2026-09-26) the builder left the editor's area and became a dialog. Hiding CodeMirror
// (`setCodeMirrorHidden`), used up to the fourth version, and recognizing clicks on the Run button (`isRunButtonClick`,
// which switched back to Code when hidden text was run) were removed. While the dialog is open the page is covered and
// the Run button cannot be pressed, and once it closes the editor is visible as it is: the text that runs is always the
// text on screen.
//
// ## What was measured (2026-09-25, Chrome 153, Korean console, dark, `firexport-test`: Native `enerprise-mode`, Mongo
// `enter-mongo`)
//
// The editor's DOM is the same for both dialects.
//
//   f7e-single-panel-data-explorer
//     fire-explorer-card > fire-card > mat-card > div.explorer-card-wrapper
//       fire-explorer-card-siderail            (Explorer / Saved queries buttons)
//       mat-drawer-container
//         mat-drawer                           explorer: fire-breadcrumbs .crumb-text (first: .crumb-root, "root"),
//                                              items fire-list-with-navigation-link a.nav-link-btn
//                                              .link-text-container span.value
//         mat-drawer-content > div.content
//           fire-explorer-card-tabs            ("Query 1" tabs)
//           fire-card-action-bar
//             fire-explorer-card-left-actions  Save button (outlined, 36px).
//                                              **The button that opens the builder goes at the end**
//             fire-card-action-bar-primary-action > fire-explorer-card-actions
//               mat-slide-toggle ("Read-only"), button.mat-mdc-raised-button (mat-icon `play_circle` + "Run")
//           fire-explorer-card-editor          display:flex; column; height 287.5px
//             fs-pipelines-evaluator           (height 0, sandbox iframe)
//             fire-code-mirror > div.cm-editor > .cm-scroller > .cm-content > div.cm-line …
//     f7e-data-table                           (results)
//
// The dialects differ in one place: the Native Data tab has the page's view toggle (`mat-button-toggle-group`, "Panel
// view | Query editor") and Mongo has **none**. The editor card has a fixed height (396px), so inserting a 220px box
// squeezed CodeMirror down to 68px. Up to the fourth version CodeMirror was hidden and the form was drawn in its place;
// the fifth version moved the form into a dialog (the card holds only the button that opens it).
//
// CodeMirror draws a `div.cm-line` per line. An empty line is `<div class="cm-line"><br></div>`, and an empty document
// is one such line (there was no placeholder widget). Lines outside the screen are not drawn, and a `.cm-gap` takes
// their place. **Do not read with innerText**: line breaks double around `<br>`. The textContent of each line is joined
// with `\n`.
//
// Writing works **from outside CodeMirror, without taking the focus**: sending a `Mod-a` keydown (CodeMirror's
// selectAll) to `.cm-content` followed by a `paste` event (text/plain in a `DataTransfer`) replaces the whole document.
// A focus and selection in another input stayed as they were. One paste is one undo step of the editor, so a single
// Cmd+Z in the editor undoes one `Insert into editor` of the builder. Writing uses neither `.focus()` nor
// `execCommand('insertText')`; the latter needs the focus. Moving the focus to the editor is separate from writing
// (`focusEditor`: only when the user pressed Insert and the dialog closed, and when a quick query in the editor's
// button box has run).
//
// Up to the fourth version, writing happened with `fire-code-mirror` hidden by `display: none` (writing while hidden,
// reading back and running were tried in the real console the same day). The fifth version does not hide the editor: it
// writes into the editor visible on the page beneath the open dialog. Every write is read back to check; a mismatch
// shows up as `failed`.
//
// **Not measured:** whether the console's CodeMirror marks special characters (`highlightSpecialChars` draws characters
// such as U+200B as a `.cm-specialChar` dot), and whether writing a long line (over 4000 characters) leaves a
// horizontal gap inside the line (LineGapWidget, a `div` without a class). Both are done by CodeMirror's default setup,
// so reading **assumes they exist** (`readEditorText` treats them as "only part"). Pasting `"a\u200bb"` into the
// console and looking for a `.cm-specialChar` would measure the first.
//
// ## What breaks if Google changes something
//
// - `f7e-single-panel-data-explorer`: the gate (checkAndRender.tsx, which attaches to the left button box) cannot find
//   its place, so the button that opens the builder **does not appear at all** (silently). It does not attach in a
//   wrong place.
// - `fire-explorer-card-left-actions`: the button that opens the builder is not attached (there is no way to open the
//   builder). The console's editor is unaffected.
// - `fire-explorer-card-editor`, `.cm-content`, `.cm-line`: the button appears and the dialog opens (the gate does not
//   look at this place; up to the fourth version it did, because the form attached here). Either the write cannot find
//   `.cm-content` (`editorContent()` is null) or reading back (`readEditorText`) gives 'missing', so `writeEditorText`
//   returns `failed`. The builder shows "Couldn’t write into the query editor" and does not close the dialog. It never
//   goes wrong silently. Moving the focus to the editor (`focusEditor`) does nothing.
// - `.cm-gap`, `.cm-foldPlaceholder`, `.cm-specialChar`, a `div` inside a line: if a name or shape changes, reading
//   back takes a placeholder drawn on screen for document text. The text the builder writes escapes invisible
//   characters (`jsString` in editorQuery), so such text differs from what was written and gives `failed`: it only says
//   that it could not write, and never calls wrong text correct. For text with a line over 4000 characters (a long `in`
//   list) reading back gives only part, so it is `unverified`: the builder does not say that it could not write, and
//   closes the dialog so that the user sees the editor.
// - `Mod-a` + `paste`: this relies on CodeMirror's default keymap and paste handling. If the console changes the keymap
//   or blocks pasting, reading back differs and `writeEditorText` returns `failed`; the builder shows "Couldn’t write
//   into the query editor".
// - `.crumb-text`, `.crumb-root`, `span.value`: only the explorer's collections are missing from the options of the
//   source field (select); those seen in run results are still there. If the first segment does not look like the root,
//   nothing is returned: taking a segment that is not the root for the root and dropping it would put a wrong path into
//   the options.
// - `mat-button-toggle-group`: the **only** fallback for telling the dialect when there is no last run
//   (`detectEditorDialect`). It is used only when that database has never been run. If it is not found, a Native page
//   is taken for Mongo.
// - `fire-scheme-dark`: only the colors of the dialog's native controls (select, date picker) are off.

/**
 * The editor element. It decides whether a view toggle is outside the editor (`hasNativeViewToggle`). @internal Up to
 * the fourth version the mode was tied to this element and the builder used it too; now it is exported so that tests
 * can draw the same place.
 */
export const EDITOR_ROOT_SELECTOR = 'f7e-single-panel-data-explorer'

/**
 * The left button box (the one with Save). The button that opens the builder is attached as the last child of this box
 * (the gate in checkAndRender.tsx).
 */
export const EDITOR_LEFT_ACTIONS_SELECTOR = 'f7e-single-panel-data-explorer fire-explorer-card-left-actions'

/**
 * The editor's area (where fire-code-mirror is). Writing, reading back and focusing find `.cm-content` here. @internal
 * Up to the fourth version the builder panel was attached to this box and the gate used it too; now it is exported so
 * that tests can draw the same place.
 */
export const EDITOR_AREA_SELECTOR = 'f7e-single-panel-data-explorer fire-explorer-card-editor'

/** The console's `Run` button. Quick queries and [Run again] in the query explain box press it (`clickEditorRun`). */
const EDITOR_RUN_SELECTOR = 'f7e-single-panel-data-explorer fire-explorer-card-actions button.mat-mdc-raised-button'

/**
 * The tabs of the result card (`Results` and `Query explain`): the header tabs of
 * `f7e-data-table > mat-card > mat-tab-group` (measured 2026-12-20, Native `enerprise-mode`, Korean: two `[role=tab]`,
 * `aria-posinset` 1 and 2). The console goes to the `Results` tab within 50ms of pressing `Run` (before the response
 * arrives, measured the same day).
 */
const EDITOR_RESULT_TAB_SELECTOR =
  'f7e-single-panel-data-explorer f7e-data-table > mat-card > mat-tab-group > mat-tab-header [role="tab"]'

const EXPLORER_SELECTOR = 'f7e-single-panel-data-explorer mat-drawer'
const CRUMB_SELECTOR = 'fire-breadcrumbs .crumb-text'
const CRUMB_ROOT_CLASS = 'crumb-root'
const EXPLORER_ITEM_SELECTOR = 'fire-list-with-navigation-link a.nav-link-btn .link-text-container span.value'

/**
 * Things inside a line that are not document text and **can simply be left out when reading**: the buffer CodeMirror
 * inserts at the cursor, and the placeholder of an empty document.
 */
const NON_TEXT_CLASSES = ['cm-widgetBuffer', 'cm-placeholder']

/**
 * Things drawn **in place of** document text: leaving them out loses text, and including them gives different text. If
 * there is even one, only part is visible (`partial`). They are a folded place (`…`), the dot of an invisible character
 * (`highlightSpecialChars` draws characters such as U+200B, U+200F and U+00AD as
 * `<span class="cm-specialChar">•</span>`), and the off-screen part of a long line (LineGapWidget, a `div` without a
 * class inside the line, which appears when a line exceeds 4000 characters). All three shapes were read from
 * CodeMirror's source and not measured in the console (see the header comment).
 */
const STAND_IN_SELECTOR = '.cm-foldPlaceholder, .cm-specialChar, .cm-line div'

/**
 * Platforms where CodeMirror reads `Mod` as Cmd. It is the same text as CodeMirror's own check. If they diverge, Ctrl-a
 * is sent on a Mac, nothing gets selected, and the paste is **added** at the cursor (reading back differs, so it shows
 * up as `failed`).
 */
const MAC_PLATFORM = /Mac|iPhone|iPad|iPod/

/**
 * Whether `Mod` is Cmd on this platform. The builder's undo hint (`⌘Z` or `Ctrl+Z`) uses it too; it must be the same
 * check as the `Mod-a` of writing.
 */
export function isMacPlatform(): boolean {
  return MAC_PLATFORM.test(navigator.platform)
}

function editorContent(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`${EDITOR_AREA_SELECTOR} .cm-content`)
}

/**
 * The whole text of the editor. If it cannot be read, the reason: `missing` means there is no editor (not drawn yet, or
 * its shape changed), and `partial` means CodeMirror drew only part (`.cm-gap`) or drew a placeholder in place of text
 * (`STAND_IN_SELECTOR`). Text that was read only in part is never called equal to the text written.
 *
 * At runtime only `writeEditorText` calls it: before the write (nothing is pasted if the text is already the same) and
 * after it (did it go in correctly). The builder does not read the editor's text into the form. @internal Exported so
 * that tests can check the reading rules on their own.
 */
export function readEditorText(): CodeMirrorRead {
  const content = editorContent()

  if (!content) {
    return { ok: false, reason: 'missing' }
  }

  return readCodeMirrorContent(content)
}

/** The result of reading one CodeMirror from the DOM (`readCodeMirrorContent`). */
export type CodeMirrorRead = { ok: true; text: string } | { ok: false; reason: 'missing' | 'partial' }

/**
 * All the text **drawn** by one `.cm-content`: the textContent of each line joined with `\n` (see the header comment:
 * do not read with innerText). The rules are those of `readEditorText`: no lines gives `missing`, and off-screen lines
 * (`.cm-gap`) or something drawn in place of text (`STAND_IN_SELECTOR`) gives `partial`. Finding the editor is up to
 * the caller. The Enterprise query editor (`readEditorText`) and the Firestore rules editor (the fallback in
 * rules/editorText.ts, 2026-09-30) are the same CodeMirror, so they share these rules.
 */
export function readCodeMirrorContent(content: Element): CodeMirrorRead {
  // INFO: Reading the dot of an invisible character as text turns `equal("a\u200bb")` into `equal("a•b")` (2026-09-25
  // review). The horizontal gap of a long line leaves only the start of the line.
  if (content.querySelector(STAND_IN_SELECTOR) !== null) {
    return { ok: false, reason: 'partial' }
  }

  const lines: string[] = []

  for (const child of Array.from(content.children)) {
    if (child.classList.contains('cm-gap')) {
      return { ok: false, reason: 'partial' }
    }

    if (child.classList.contains('cm-line')) {
      lines.push(lineText(child))
    }
  }

  // INFO: CodeMirror draws one line even for an empty document. If there is no line at all, the editor is not fully
  // drawn yet or its shape changed. Reading that as empty text would make reading back confirm a write of empty text.
  if (lines.length === 0) {
    return { ok: false, reason: 'missing' }
  }

  return { ok: true, text: lines.join('\n') }
}

function lineText(node: Node): string {
  let text = ''

  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += child.nodeValue ?? ''
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const element = child as Element

      if (!NON_TEXT_CLASSES.some((name) => element.classList.contains(name))) {
        text += lineText(element)
      }
    }
  }

  return text
}

/**
 * How `writeEditorText` went. `written`: the text read back is the text written. `unverified`: it was pasted, but
 * reading back gave only part (`partial`: the horizontal gap of a long line, a folded place), so it is unknown whether
 * it went in. `failed`: there is no editor, or the text read back differs.
 */
export type EditorWrite = 'written' | 'unverified' | 'failed'

/**
 * Replaces the whole text of the editor with `text`: selects everything with a `Mod-a` keydown and swaps it with a
 * `paste` (see the header comment). It does not move the focus. After writing it reads back to decide the outcome
 * (`EditorWrite`).
 *
 * If the text is already the same, nothing is sent and the result is `written`. One paste is one undo step, so writing
 * the same text again would make the user's Cmd+Z use up a step that undoes nothing first.
 */
export function writeEditorText(text: string): EditorWrite {
  const content = editorContent()

  if (!content) {
    return 'failed'
  }

  // INFO: CodeMirror reads `\r\n` and `\r` as line breaks and draws separate lines. The text is brought to the same
  // form before it is compared with what was read back.
  const expected = text.replace(/\r\n?/g, '\n')
  const before = readEditorText()

  if (before.ok && before.text === expected) {
    return 'written'
  }

  const isMac = isMacPlatform()

  content.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      keyCode: 65,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    }),
  )

  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)

  content.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))

  const after = readEditorText()

  // INFO: If only part was read, it is unknown whether the text went in, so this does not say that it could not write
  // (it probably did, and pressing again would paste the same text once more and only add an undo step). The caller
  // shows the editor to the user.
  if (!after.ok && after.reason === 'partial') {
    return 'unverified'
  }

  return after.ok && after.text === expected ? 'written' : 'failed'
}

/**
 * Presses the console's `Run` (the raised button in `fire-explorer-card-actions`, mat-icon `play_circle`; see the DOM
 * in the header comment). Returns `clicked` if it was pressed, `missing` if it was not found, and `disabled` if it is
 * disabled (it is not pressed, and the caller checks once more. Until the 2026-10-27 QA both gave false, so a disabled
 * button was reported as not found).
 *
 * **The builder does not call this** (by design since the fourth version: the builder is a code generator). Only quick
 * queries call it (2026-10-23, quickQuery/run.ts): they exist to run frequent queries as fast as possible, so a press
 * runs them. The place was looked at again on 2026-10-23 (Native `enerprise-mode`): `Save`, our `Query builder` … the
 * `Read-only` toggle, `Run`. Whether the console ever disables Run was not measured. The 2026-10-27 QA saw it enabled
 * even during a run, and did not look at an empty editor.
 */
export function clickEditorRun(): 'clicked' | 'missing' | 'disabled' {
  const button = document.querySelector<HTMLButtonElement>(EDITOR_RUN_SELECTOR)

  if (button === null) {
    return 'missing'
  }

  if (button.disabled) {
    return 'disabled'
  }

  button.click()

  return 'clicked'
}

/** The position of the tab currently selected in the result card (from 0). Null if it is not found. */
export function selectedEditorResultTab(): number | null {
  const at = [...document.querySelectorAll(EDITOR_RESULT_TAB_SELECTOR)].findIndex(
    (tab) => tab.getAttribute('aria-selected') === 'true',
  )

  return at < 0 ? null : at
}

/** Selects the tab at that position in the result card, or leaves it if already selected. False if it is not found. */
export function selectEditorResultTab(index: number): boolean {
  const tab = document.querySelectorAll<HTMLElement>(EDITOR_RESULT_TAB_SELECTOR)[index]

  if (tab === undefined) {
    return false
  }

  if (tab.getAttribute('aria-selected') !== 'true') {
    tab.click()
  }

  return true
}

/**
 * Moves the focus to the editor (`.cm-content`). It is called only when the user pressed `Insert into editor` and the
 * dialog closed (EditorBuilder.tsx), and when a quick query in the editor's button box replaced the editor's text and
 * pressed Run (QuickQueryButton.tsx). Otherwise the focus goes back to the button that opened the dialog, and the undo
 * hint (`⌘Z`) does nothing until the editor is clicked once. Without an editor it does nothing. The page does not
 * scroll (`preventScroll`).
 *
 * INFO: Not measured in the real console (2026-09-25, fourth version). CodeMirror's own `view.focus()` also uses
 * `focus()` of `.cm-content`, and on receiving the focus it draws its selection (the end of the paste) into the DOM
 * again. It must be called **after** the dialog has closed: while the dialog is open the page is covered (inert) and
 * cannot take the focus.
 */
export function focusEditor(): void {
  editorContent()?.focus({ preventScroll: true })
}

/**
 * The path segments of the explorer (from after the root). Null if there is no explorer (saved queries are being
 * viewed), if the first segment does not look like the root, or if a segment is empty: the shape is unknown.
 */
function readExplorerCrumbs(): string[] | null {
  const explorer = document.querySelector(EXPLORER_SELECTOR)

  if (!explorer) {
    return null
  }

  const [root, ...rest] = Array.from(explorer.querySelectorAll(CRUMB_SELECTOR))

  if (!root || !isRootCrumb(root)) {
    return null
  }

  const crumbs = rest.map((crumb) => (crumb.textContent ?? '').trim())

  return crumbs.includes('') ? null : crumbs
}

/**
 * INFO: The measurement notes only say "the first `.crumb-text` is the `.crumb-root`", not whether it is a class on the
 * same element or an element inside or outside it. All three are accepted. The text ("root") is not used to decide,
 * because it is translated.
 */
function isRootCrumb(crumb: Element): boolean {
  return (
    crumb.classList.contains(CRUMB_ROOT_CLASS) ||
    crumb.querySelector(`.${CRUMB_ROOT_CLASS}`) !== null ||
    crumb.closest(`.${CRUMB_ROOT_CLASS}`) !== null
  )
}

/**
 * The explorer's list when it is at the root: the names of the top-level collections (in screen order, duplicates
 * once). `[]` when it is not at the root (inside a collection the list holds document IDs).
 */
export function readExplorerCollections(): string[] {
  const crumbs = readExplorerCrumbs()
  const explorer = document.querySelector(EXPLORER_SELECTOR)

  if (crumbs === null || crumbs.length > 0 || !explorer) {
    return []
  }

  const names: string[] = []

  for (const item of Array.from(explorer.querySelectorAll(EXPLORER_ITEM_SELECTOR))) {
    const name = (item.textContent ?? '').trim()

    if (name !== '' && !names.includes(name)) {
      names.push(name)
    }
  }

  return names
}

/**
 * The path the explorer points to now: the segments after the root joined with `/` (`fx_basic`,
 * `fx_parent/pa/fx_group`). Null at the root or when the explorer cannot be read.
 *
 * Clicking a collection in the explorer only moves the explorer into it, and the editor's text stays (measured). So
 * this is a **suggestion**: a clue for the builder to fill the source field, not where the editor runs. Inside a
 * document, a document path (an even number of segments) is returned.
 */
export function readExplorerPath(): string | null {
  const crumbs = readExplorerCrumbs()

  return crumbs === null || crumbs.length === 0 ? null : crumbs.join('/')
}

/**
 * Whether the page has a `mat-button-toggle-group` outside the editor, which is the "Panel view | Query editor" toggle
 * of the Native Data tab. The Mongo Data tab has none (measured). @internal Exported for tests only (at runtime it goes
 * through `detectEditorDialect`).
 */
export function hasNativeViewToggle(): boolean {
  return Array.from(document.querySelectorAll('mat-button-toggle-group')).some(
    (group) => group.closest(EDITOR_ROOT_SELECTOR) === null,
  )
}

/**
 * Whether the console is in the dark theme. The dialog sets `color-scheme` to match, so that native controls have the
 * same colors as the console.
 */
export function isConsoleDark(): boolean {
  return document.body?.classList.contains('fire-scheme-dark') ?? false
}

/**
 * Which dialect the editor uses. The surest sign comes first, and the editor's text is not looked at (the builder does
 * not read it):
 *
 * 1. Whether the last run of this database was Mongo (`isMongo` in pipeline.ts: the first stage of the request is
 *    `iql`). A database's dialect does not change, so once it has been run this is the answer.
 * 2. Whether the page has the view toggle (`hasNativeViewToggle`). Only an editor whose database has not been run yet
 *    gets this far.
 */
export function detectEditorDialect(lastRunIsMongo: boolean | null | undefined): EditorDialect {
  if (typeof lastRunIsMongo === 'boolean') {
    return lastRunIsMongo ? 'mongo' : 'native'
  }

  return hasNativeViewToggle() ? 'native' : 'mongo'
}
