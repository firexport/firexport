import { isMacPlatform, readCodeMirrorContent } from '../firestore/consoleEditor'

// The **contract with the console** for the Firestore > Rules page (2026-09-30). Everything is here: where the rules
// export is attached, which editor to read, and how to get the whole text out of that editor. The selectors and the
// behavior are all **Google's**. For the same reason that util.ts keeps the rules for scraping tables in one place and
// consoleEditor.ts those for the query editor, this file is that list for this page. No other file in rules/ uses a
// console string that is not here (only the URL check `isFirestoreRulesPage` is in the gate file; see below).
//
// ## Measured (2026-09-30, Chrome 154, `firexport-test`, English and Korean consoles, dark)
//
// The URL is `/project/{p}/firestore/databases/{db}/security/rules` (`{db}` is `-default-` or a name, with an optional
// `/u/N/` prefix). `/databases/{db}/rules`, which the gate tests of the read meter tab used, is accepted too
// (`isFirestoreRulesPage` of checkAndRender.tsx).
//
//   fire-rules-card
//     .fire-major-minor-container
//       .fire-major-container          version list (fire-history-list; the picked version is
//                                      `div.container.selected`) + Rules Playground
//       .fire-minor-container > div.minor-container
//         fire-card-action-bar > div.fire-card-action-bar     display:flex; flex-wrap:wrap; align-items:center; 56px high
//           (a back button that shows only on narrow screens)
//           latest version: nothing else
//           unpublished changes: the row has `.is-active`, `span.fire-card-action-bar-text` ('Unpublished changes'),
//             a divider, and the Publish and Discard buttons (on the left)
//             **That row uses a color theme**: measured (dark) background `rgb(124, 172, 248)`, **the same color as the
//             fill of our button**, so the shape of the button disappeared. On it, the console's own buttons are
//             Publish = white fill with `rgb(4, 30, 73)` text, and Discard = transparent +
//             `box-shadow: rgb(4, 30, 73) 0 0 0 1px inset` (outline only). In that state we draw only an outline too
//             (`RULES_ACTIVE_BAR_SELECTOR`; the gate marks `#root` inside the shadow).
//             As measured, `.is-active` is set on the **`fire-card-action-bar` element** (the grandparent of our
//             host). The shape where it is set on the inner `div` is accepted as well (no DOM dump is left that shows
//             which one it is).
//           an old version is picked: `div.version-options` (on the right: 'Compare to latest' and a delete icon),
//             and the editor is read-only
//             **This box is outside the flow of the row**: `position: absolute; right: 0; top: 8px; display: flex`
//             (the row is `position: relative`). Measured at 1440px in Korean [x 1178, width 180, height 40]; in English
//             the width is 205 (x 993…1198 at 1280×800), so it grows with its text. On the compare screen it is 0×0.
//         div.code-detail-container > div.code-detail > div.code-container
//           fire-code-mirror(.read-only)(.diff-view)
//             single:     div.cm-editor > div.cm-scroller > div.cm-content[role=textbox] > div.cm-line …
//             comparing:  a div.cm-editor hidden at 0×0 **and** div.cm-mergeView > .cm-mergeViewEditors > .cm-mergeViewEditor ×2
//                         (left = the picked old version, read-only · right = the latest, editable)
//
// CodeMirror **draws only the lines near the screen**: a 172-line file was drawn as 50 `.cm-line` plus a `.cm-gap`. So
// long rules cannot be read in full from the DOM. Instead, we get the whole document from CodeMirror:
//
// 1. Send a `Mod-a` keydown to the chosen `.cm-content` (metaKey on Mac, otherwise ctrlKey; `isMacPlatform` of
//    consoleEditor.ts) → CodeMirror's selectAll.
// 2. Dispatch `new ClipboardEvent('copy', { clipboardData: new DataTransfer() })` at the same place → CodeMirror's copy
//    handler writes **the selected part of the document (state.doc)** into that DataTransfer and calls
//    `preventDefault()`. Read the text from there.
//
// The text read this way was the same as the source of the published rules (the ruleset source on the network) **down
// to the byte**, for 19 lines, 172 lines (virtualized) and a read-only old version. Focus did not move, and **the
// system clipboard is untouched** (the DataTransfer is ours). The only thing left behind is that the editor's selection
// becomes 'all', so at the end we send an `ArrowLeft` keydown (without modifier keys; the selection collapses to a
// cursor at the start of the document), and if that cursor move shifted the scroll position we restore it
// (`keepScroll`; it does not use requestAnimationFrame, which never fires in a background tab: during the measurement
// CDP hung there).
//
// If the copy is not handled (`defaultPrevented` is false: a static mirror of an empty document, CodeMirror changed …),
// we **fall back to the DOM**: read each `.cm-line`, but only when what is drawn is the whole document (a `.cm-gap`, a
// folded range, the dot of an invisible character, or a `div` inside a line means 'only a part'; this shares
// `readCodeMirrorContent` of consoleEditor.ts).
//
// **Which editor**: **the first rendered `.cm-content`** inside `fire-rules-card .code-container` (its box is not 0×0).
// On the compare screen that is the left one (the version picked in the version list), so we export the version being
// viewed. When the latest version has unpublished changes, it is that text in the editor (exactly what is on screen).
//
// ## What breaks when Google changes something
//
// - `fire-rules-card`, `fire-card-action-bar > .fire-card-action-bar`: the gate (checkAndRender.tsx) does not find
//   where to attach, and Export **does not appear at all** (silently). It is never attached in the wrong place.
// - `.is-active` (the row with unpublished changes): if the name changes, our button **blends into the row's
//   background, which has the same color** (exactly the fault measured on 2026-09-30: only the text and the icon are
//   visible, though it can still be clicked).
// - `.version-options`: if the name changes, on an old version our button **overlaps in the same place** with the
//   console's Compare to latest and delete (exactly the fault measured on 2026-09-30: Export lies under them, and the
//   More button covers delete). If the box moves into the flow (no longer absolute), they do not overlap, and we do not
//   add the margin that makes room either (`standClearOfVersionOptions` of checkAndRender.tsx makes room only when that
//   box reaches over our right end).
// - `.code-container`, `.cm-content`, `.cm-editor`: Export appears, but clicking it gives the `rulesExport.unreadable`
//   alert and `no_editor`. It never produces an empty file. If the hidden editor of the compare screen stops being 0×0,
//   **that editor (the latest version) is read first**, so the latest version would be exported while an old one is
//   being viewed. This is a place where a wrong file can go out (only on the compare screen).
// - `Mod-a` and the `copy` handling (CodeMirror's default keymap and copy): if the console blocks or changes them, we
//   fall back to the DOM. Short rules (one screen) still go out correctly, and long rules give `partial_editor` (alert)
//   because of `.cm-gap`. **If only select-all fails and copy works**, CodeMirror copies the single line the cursor is
//   on, so when the copied text has fewer lines than are drawn, we take it as not the whole document and fall back
//   (`coversRenderedLines`). In a one-line document that line is the document, so it is still right.
// - `.cm-gap`, `.cm-foldPlaceholder`, `.cm-specialChar`, a `div` inside a line: only the fallback read depends on
//   these. If a name changes, the fallback read may take a placeholder for text (the same risk as in the header comment
//   of consoleEditor.ts); while copy works it is not used.
// - `.cm-scroller`: only the starting point for restoring the scroll position after collapsing the selection. If it
//   changes, we look at the ancestors starting from `.cm-content`.

/**
 * Where Export is attached: the action row at the head of the right (editor) side of the rules card. The gate attaches
 * it as the **last child** of this row.
 */
export const RULES_ACTION_BAR_SELECTOR = 'fire-rules-card fire-card-action-bar > .fire-card-action-bar'

/**
 * The console's box that appears at the right end of the action row when an old version is picked ('Compare to latest'
 * and delete). Looked up from the action row (`:scope >`). It is outside the flow of the row (absolute, right 0; see
 * the header comment), so our host is not pushed aside but **overlaps it in the same place**; the gate makes room for
 * the width of this box.
 */
export const RULES_VERSION_OPTIONS_SELECTOR = ':scope > .version-options'

/**
 * The action row when there are unpublished changes (color theme; see the header comment). Asked with `closest` from
 * the action row (the `div` of `RULES_ACTION_BAR_SELECTOR`): true when that `div` itself or the `fire-card-action-bar`
 * element right above it has `.is-active`. The gate checks this and has the button drawn as an outline only.
 */
export const RULES_ACTIVE_BAR_SELECTOR = 'fire-card-action-bar.is-active, .fire-card-action-bar.is-active'

/**
 * Where the text of the rules editor is. On the compare screen there are three (one hidden, plus left and right);
 * `findRulesEditorContent` picks one.
 */
const RULES_CONTENT_SELECTOR = 'fire-rules-card .code-container .cm-content'

/**
 * The outer box of one CodeMirror. It is used to measure whether the editor is rendered (not 0×0). The hidden editor of
 * the compare screen is 0×0 (measured).
 */
const EDITOR_BOX_SELECTOR = '.cm-editor'

/**
 * The box CodeMirror scrolls. On the rules page the editor grows with its text, so it is usually the page (an ancestor)
 * that scrolls (measured at 1280px: the editor was 3417px).
 */
const SCROLLER_SELECTOR = '.cm-scroller'

/**
 * When to restore the scroll position after collapsing the selection. 0 is the very next turn. The later one is there
 * because CodeMirror does the scroll that makes the cursor visible **in the measurement of the next frame**
 * (requestAnimationFrame; within 16ms in a foreground tab). With 0 alone, we could restore the position before that and
 * have it moved afterwards. We do not use requestAnimationFrame ourselves (see the header comment: it does not fire in
 * a background tab).
 */
const SCROLL_RESTORE_DELAYS_MS = [0, 150]

/**
 * The result of `readRulesEditorText`. `source` says how it was read: `copy` is CodeMirror's document, `dom` the drawn
 * lines (only when they were the whole document).
 */
export type RulesEditorRead =
  | { ok: true; text: string; source: 'copy' | 'dom' }
  | { ok: false; reason: 'missing' | 'partial' }

/**
 * Whether the rules editor has text; decides whether to disable Export (`useFirestoreRulesPresence` of useApp, every
 * 500ms). **It looks only at the DOM**: reading by copy would disturb the user's selection every half second. `unknown`
 * means the editor was not found (not drawn yet); failing to read does not disable the button.
 */
export type RulesPresence = 'text' | 'empty' | 'unknown'

/**
 * The editor to read: **the first rendered `.cm-content`** in the code area of the rules card. On the compare screen it
 * is the left one (the picked version; see the header comment). null when there is none. @internal Exported so that
 * tests can check the selection rule separately.
 */
export function findRulesEditorContent(): HTMLElement | null {
  for (const content of Array.from(document.querySelectorAll<HTMLElement>(RULES_CONTENT_SELECTOR))) {
    if (isRendered(content)) {
      return content
    }
  }

  return null
}

/**
 * Whether it is rendered: it has a box of its own (no ancestor with `display: none`), and the outer box of its
 * CodeMirror is not 0×0. The outer box of the hidden editor on the compare screen was 0×0 (measured).
 */
function isRendered(content: HTMLElement): boolean {
  if (content.getClientRects().length === 0) {
    return false
  }

  const box = (content.closest(EDITOR_BOX_SELECTOR) ?? content).getBoundingClientRect()

  return box.width > 0 && box.height > 0
}

/**
 * The whole text of the rules editor (the method in the header comment). First it has CodeMirror copy the document; if
 * that fails, it reads from the DOM, but only when the drawn lines are the whole document. When it cannot be read, the
 * reason: `missing` means there is no editor, `partial` that the copy failed and only a part is drawn on screen (long
 * rules). Text that was only partly read is never passed off as the whole.
 *
 * Side effect: the editor's selection becomes a cursor at the start of the document (this collapses the select-all made
 * for the copy). Focus and the system clipboard are untouched.
 */
export function readRulesEditorText(): RulesEditorRead {
  const content = findRulesEditorContent()

  if (!content) {
    return { ok: false, reason: 'missing' }
  }

  const copied = copyWholeDocument(content)

  if (copied !== null && coversRenderedLines(copied, content)) {
    return { ok: true, text: copied, source: 'copy' }
  }

  const read = readCodeMirrorContent(content)

  return read.ok ? { ok: true, text: read.text, source: 'dom' } : read
}

/**
 * Whether the editor has text (`RulesPresence`). `text` when a drawn line has a non-whitespace character, or when only
 * a part is drawn (lines off screen or folded ranges: there is something there). `empty` when all lines are blank:
 * rules made only of whitespace have nothing to export either (useApp gives `no_rows` by the same criterion).
 */
export function readRulesPresence(): RulesPresence {
  const content = findRulesEditorContent()

  if (!content) {
    return 'unknown'
  }

  const read = readCodeMirrorContent(content)

  if (read.ok) {
    return read.text.trim() === '' ? 'empty' : 'text'
  }

  return read.reason === 'partial' ? 'text' : 'unknown'
}

/**
 * Has CodeMirror copy the whole document (1 and 2 in the header comment). null when the copy was not handled.
 * Afterwards it collapses the selection and restores the scroll position, whether or not the copy worked (the
 * select-all may have).
 */
function copyWholeDocument(content: HTMLElement): string | null {
  keepScroll(content)

  try {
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
    const copy = new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true })

    content.dispatchEvent(copy)

    return copy.defaultPrevented ? clipboardData.getData('text/plain') : null
  } catch (e) {
    // INFO: In an environment where DataTransfer or ClipboardEvent cannot be created, fall back to the DOM instead of
    // throwing.
    console.log(e)
    return null
  } finally {
    // INFO: ArrowLeft without modifier keys: a selection collapses to the cursor in front of it (the start of the
    // document; CodeMirror's cursorCharLeft). This keeps the next character the user types from replacing the whole
    // document.
    content.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        code: 'ArrowLeft',
        keyCode: 37,
        bubbles: true,
        cancelable: true,
      }),
    )
  }
}

/**
 * Whether the copied text is no shorter than the drawn lines. When the selection is empty, CodeMirror copies the
 * **single line** the cursor is on, so if only select-all (`Mod-a`) is ignored and copy works, that one line arrives.
 * The drawn lines (`.cm-line`) are a part of the document's lines, so anything with fewer lines is not the whole
 * document.
 */
function coversRenderedLines(text: string, content: HTMLElement): boolean {
  return text.split('\n').length >= content.querySelectorAll(':scope > .cm-line').length
}

/**
 * Notes the current scroll positions (`.cm-scroller` and all its ancestors) and restores them shortly after
 * (`SCROLL_RESTORE_DELAYS_MS`). The `ArrowLeft` that collapses the selection tells CodeMirror to make the cursor (the
 * start of the document) visible, and on the rules page the editor grows with its text, so the page moves. Only what
 * moved is restored.
 */
function keepScroll(content: HTMLElement): void {
  const saved: Array<{ element: Element; top: number; left: number }> = []

  for (
    let element: Element | null = content.closest(SCROLLER_SELECTOR) ?? content;
    element;
    element = element.parentElement
  ) {
    saved.push({ element, top: element.scrollTop, left: element.scrollLeft })
  }

  const restore = () => {
    for (const { element, top, left } of saved) {
      if (element.scrollTop !== top) {
        element.scrollTop = top
      }

      if (element.scrollLeft !== left) {
        element.scrollLeft = left
      }
    }
  }

  for (const delay of SCROLL_RESTORE_DELAYS_MS) {
    setTimeout(restore, delay)
  }
}
