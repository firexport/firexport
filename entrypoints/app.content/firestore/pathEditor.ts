// Navigates through **the console's own 'Edit path' in the breadcrumb** of the Panel view (2026-10-06, POC).
//
// When the document ID go-to control (PanelGoTo.tsx) went to a document the console had not fetched yet (past the
// 300th), it used `location.href`, a full page reload. The way in this file is now tried before that. It uses a feature
// the console already has, so it navigates as an SPA, and the screen is the same as after clicking a list item (that
// list stays as it is, and deeper panels collapse if there are any).
//
// ## Why this way: every other way was measured in the real console on 2026-10-06 before choosing
//
// The Panel view **reads the path from the URL only once, at the start.** According to the console's bundle, the panel
// viewer holds its own store (a component-level provider) and restarts from the router's path only when the project or
// the database changes. After that the store is the truth, and it writes back to the router. So `pushState` +
// `popstate` (the way of consoleRouter.ts) changes only the URL while the screen stays on the old document (a real
// popstate, calling the router directly and the Navigation API either did the same or caused a full page reload). The
// path edit field is the console's UI that moves that store directly; it goes through the same call as clicking a list
// item or a breadcrumb link.
//
// ## Finish within one task: this is the key point
//
// Clicking the pencil turns the breadcrumb into an input field, and that field is **already in the DOM the moment
// click() returns** (measured: synchronous). So if clicking, filling in the value and submitting all happen in one
// task, the field is **never painted** (0 of 300 rAF frames, 0 of 183 captured screen frames). With even one setTimeout
// in between, the input field is visible for about 130ms in place of the breadcrumb: the flicker we wanted to remove
// comes back in another form. **So this function is synchronous, and if the field does not appear synchronously, it
// gives up instead of waiting.**
//
// ## All three are needed
//
// - The `input` event: Angular reactive forms read the value only through this event. Without it, the submit goes to
//   the prefilled current path and nothing happens.
// - `requestSubmit()`, not `form.submit()`: the form is a GET without an action, so submit() bypasses Angular and does
//   **a full page reload of the current document** (measured).
// - Restoring the scroll position: the console calls focus() on the new input field, and if the breadcrumb has been
//   scrolled off the top of the screen, that focus pulls the content down by 57px (measured). The scroll positions of
//   the ancestors are noted and restored in the same task.
//
// ## The text is typed literally
//
// The field only splits at `/` and drops `''`, `.` and `..` segments. It does not trim, decode or unquote (the parser
// in the bundle and the measurement agree). So the ID goes in as is, **without encoding**. Of the 33 seeded
// `fx_idshapes` IDs, 32 (surrounding spaces, NBSP, tab, Korean, `{a: 1}` …) reached their own document, and so did 26
// special IDs outside the seed (`%`, `#`, `?`, ``
// ` ``, `\`, emoji, 1500 characters …). **The one that did not is the line break**: `<input
// type=text>` removes `\n` and `\r` from its value, so `a\nb` goes to `ab`, a document that does not exist. Such an ID
// never takes this way in the first place (the URL can go there).
//
// ## What this knows and does not know
//
// It relies on three names of the console (`crumb-mode-edit-button`, `fire-action-bar-input`,
// `formcontrolname="pathString"`) and on the property that "the field appears synchronously". If any of them changes,
// it returns false and the caller takes the old way (a full page reload); it does not fail by silently opening the
// wrong document. The aria-label (`Edit path` in English) differs by language, so it is not used.

const EDIT_BUTTON = 'button.crumb-mode-edit-button'
const PATH_INPUT = 'input.fire-action-bar-input[formcontrolname="pathString"]'
const CLOSE_BUTTON = 'button.fire-action-bar-input-close'

/**
 * Puts a path inside the database (`['fx_parent', 'pa', 'fx_group', 'pa_g1']`) into the console's path edit field and
 * submits it.
 *
 * **Synchronous.** Everything up to the submit must finish in one task so that the field is not painted (see the header
 * comment). true means 'submitted', not 'arrived'; the caller checks the arrival (panelList.ts). false means nothing
 * was submitted, and the caller falls back to a full navigation. If the field was opened it is closed, but in a console
 * that opens the field asynchronously there is no field to close yet, so it stays open (the full navigation that
 * follows clears it).
 */
export function submitConsolePath(segments: string[]): boolean {
  if (segments.length === 0 || segments.some((segment) => !isTypableSegment(segment))) {
    return false
  }

  const path = `/${segments.join('/')}`

  // If the user already has the path editor open, there is no pencil button; use that field as is (the typed text is
  // discarded).
  const existing = document.querySelector<HTMLInputElement>(PATH_INPUT)
  const button = existing ? null : document.querySelector<HTMLButtonElement>(EDIT_BUTTON)

  if (!existing && !button) {
    return false
  }

  const scrolls = existing ? [] : rememberScrolls(button)

  button?.click()

  const input = existing ?? document.querySelector<HTMLInputElement>(PATH_INPUT)
  const form = input?.form

  if (!input || !form) {
    // The field did not appear synchronously: the console has changed. **Do not wait**: waiting would let the field be
    // painted.
    closeEditor()
    restoreScrolls(scrolls)
    return false
  }

  input.value = path

  if (input.value !== path) {
    // The field changed the text (a line break, for example). Submitting it as is would go to another document.
    closeEditor()
    restoreScrolls(scrolls)
    return false
  }

  input.dispatchEvent(new Event('input', { bubbles: true }))
  form.requestSubmit()
  restoreScrolls(scrolls)

  return true
}

/**
 * Whether the segment is read back unchanged when put into the field. The field splits at `/` and drops `''`, `.` and
 * `..`, so such segments would change the path. Line breaks are removed by `<input type=text>`. A Firestore ID cannot
 * contain `/` and cannot be `.` or `..`, so for real IDs only line breaks matter.
 */
export function isTypableSegment(segment: string): boolean {
  // INFO: There is no `/` in a regular expression character class here: the happy-dom module scanner of the smoke test
  // of the onboarding demo read it as the end of the regular expression, and loading the bundle broke (it happened once
  // with query history on 2026-09-24, and again in this function on 2026-10-06). The demo was removed on 2026-11-23.
  return segment !== '' && segment !== '.' && segment !== '..' && !segment.includes('/') && !/[\n\r]/.test(segment)
}

function closeEditor(): void {
  document.querySelector<HTMLButtonElement>(CLOSE_BUTTON)?.click()
}

type Scroll = { element: Element; top: number; left: number }

/**
 * The scroll positions of the breadcrumb's ancestors (and the document). The focus() the console gives the field moves
 * them.
 */
function rememberScrolls(from: Element | null): Scroll[] {
  const scrolls: Scroll[] = []

  // Note the ones at 0 as well: if the breadcrumb is off the bottom of the screen, focus() pulls them down from 0.
  for (let element = from?.parentElement ?? null; element; element = element.parentElement) {
    scrolls.push({ element, top: element.scrollTop, left: element.scrollLeft })
  }

  const page = document.scrollingElement

  if (page && !scrolls.some((scroll) => scroll.element === page)) {
    scrolls.push({ element: page, top: page.scrollTop, left: page.scrollLeft })
  }

  return scrolls
}

function restoreScrolls(scrolls: Scroll[]): void {
  for (const { element, top, left } of scrolls) {
    if (element.scrollTop !== top) {
      element.scrollTop = top
    }

    if (element.scrollLeft !== left) {
      element.scrollLeft = left
    }
  }
}
