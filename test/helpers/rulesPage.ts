// Harness for testing the Firestore > Rules page (2026-09-30). It is a helper, not a test file; vitest collects only
// *.test.*. Used by test/checkAndRenderRules.gate.test.ts, test/rulesEditorText.test.ts and test/rulesApp.test.tsx.
//
// The model is a reduced version of what was measured (2026-09-30, Chrome 154, `firexport-test`, English and Korean
// console; header comment of rules/editorText.ts). The code looks for tags and classes (`fire-rules-card`,
// `fire-card-action-bar > .fire-card-action-bar`, `.code-container`, `.cm-editor`, `.cm-content`, `.cm-line`,
// `.cm-gap`, `.cm-mergeView`), so that nesting is kept as in the real page and the rest (Angular attributes, the line
// number gutter, most highlight classes) is left out.
//
// happy-dom does no layout (every box is 0×0). So `layOutRulesEditors` imitates **only the measured sizes**: the hidden
// editor of the compare view (`fire-code-mirror.diff-view > .cm-editor`) is 0×0, and the other editors are 620×400.
//
// happy-dom does not run CodeMirror either. `emulateCodeMirror` imitates **only the behavior confirmed that day**: a
// `Mod-a` keydown selects everything; a `copy` event writes the selected part (or, if the selection is empty, the one
// line with the cursor: CodeMirror's line-wise copy) to the DataTransfer of that event and calls `preventDefault()`; an
// `ArrowLeft` without modifiers collapses the selection to its start and, **around the next frame (16ms later)**,
// scrolls so that the cursor is visible (it is at the start of the document, so the scroll boxes go to the top). The
// document (`doc`) is separate from the rendered lines: for a long document only the first lines are rendered, followed
// by a `.cm-gap` (measured: 172 lines → 50 lines).
//
// **What this does not prove:** whether the real CodeMirror keeps handling these events this way (it did in the real
// console on 2026-09-30), and whether the console still has this shape.

/**
 * One line. An empty line is a single `<br>` (that is how CodeMirror renders it). It contains one highlight span, to
 * check that the reading side joins text across spans.
 */
function lineHtml(line: string): string {
  if (line === '') {
    return '<div class="cm-line"><br></div>'
  }

  const [head, ...rest] = line.split(' ')
  const tail = rest.length > 0 ? ` ${rest.join(' ')}` : ''

  return `<div class="cm-line"><span class="ͼc">${escapeHtml(head ?? '')}</span>${escapeHtml(tail)}</div>`
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export type FakeEditor = {
  /** The whole document. */
  doc: string
  /**
   * The number of lines rendered from the start. If it is less than the lines of the document, a `.cm-gap` follows. If
   * omitted, all are rendered.
   */
  rendered?: number
  /**
   * HTML to put in place of the lines (a model of placeholders such as `.cm-foldPlaceholder`). When given, `doc` and
   * `rendered` are not used for rendering.
   */
  linesHtml?: string
  readOnly?: boolean
}

/** One CodeMirror: `div.cm-editor > div.cm-scroller > div.cm-content[role=textbox] > div.cm-line …` (+ `.cm-gap`). */
export function codeMirrorHtml({ doc, rendered, linesHtml, readOnly = false }: FakeEditor): string {
  const lines = doc.split('\n')
  const count = rendered ?? lines.length
  const body =
    linesHtml ??
    lines.slice(0, count).map(lineHtml).join('') +
      (count < lines.length ? '<div class="cm-gap" style="height: 2000px"></div>' : '')

  return (
    '<div class="cm-editor"><div class="cm-scroller"><div class="cm-gutters"></div>' +
    `<div class="cm-content cm-lineWrapping" role="textbox" contenteditable="${readOnly ? 'false' : 'true'}">${body}</div>` +
    '</div></div>'
  )
}

/**
 * The state of the action bar: the latest version, unpublished changes, an older version picked, an older version
 * compared with the latest.
 */
export type RulesBarState = 'latest' | 'draft' | 'older' | 'compare'

/**
 * The action bar in the right header of the rules card (`fire-card-action-bar > div.fire-card-action-bar`). The back
 * button for narrow screens is always there.
 *
 * **The shape of unpublished changes (`draft`)**: the bar (the `fire-card-action-bar` element) gets `.is-active`, the
 * inner `div` gets a color theme (`.colorful-theme-container`), and its children are the text ('Unpublished changes'),
 * a divider, Publish and Discard (measured 2026-09-30: the check of the first version in the real console saw
 * `.is-active` on the `fire-card-action-bar` element, the grandparent of the host, and it was on that element in the
 * second check with the fixed build too). There is no DOM dump of that state, so the shape with `.is-active` on the
 * inner `div` (`activeOn: 'inner'`) can be rendered as well; the gate accepts both.
 */
export function actionBarHtml(
  state: RulesBarState,
  { activeOn = 'outer' }: { activeOn?: 'outer' | 'inner' } = {},
): string {
  const back =
    '<button class="mdc-icon-button fire-narrow-only" aria-label="Return to versions and resources list"><mat-icon>navigate_before</mat-icon></button>'

  if (state === 'draft') {
    return (
      `<fire-card-action-bar${activeOn === 'outer' ? ' class="is-active"' : ''}>` +
      `<div class="fire-card-action-bar colorful-theme-container${activeOn === 'inner' ? ' is-active' : ''}">` +
      back +
      '<span class="fire-card-action-bar-text">Unpublished changes</span><span class="fire-card-action-bar-divider"></span>' +
      '<button class="publish-button">Publish</button><button class="discard-button">Discard</button>' +
      '</div></fire-card-action-bar>'
    )
  }

  const options =
    state === 'older'
      ? '<div class="version-options"><button class="mat-mdc-raised-button">Compare to latest</button><button class="mat-mdc-icon-button" aria-label="Delete"><mat-icon>delete</mat-icon></button></div>'
      : state === 'compare'
        ? '<div class="version-options"></div>'
        : ''

  return `<fire-card-action-bar><div class="fire-card-action-bar on-grey-theme-container">${back}${options}</div></fire-card-action-bar>`
}

/**
 * The whole rules card. With `compare` it is the compare view: the hidden editor (`hidden`, measured as 0×0) **and**
 * the two editors of the merge view (left = the older version picked, right = the latest).
 */
export function rulesCardHtml({
  state = 'latest',
  editor = { doc: "rules_version = '2';" },
  compare,
}: {
  state?: RulesBarState
  editor?: FakeEditor
  compare?: { hidden: FakeEditor; left: FakeEditor; right: FakeEditor }
} = {}): string {
  const codeMirror = compare
    ? '<fire-code-mirror class="read-only diff-view">' +
      codeMirrorHtml(compare.hidden) +
      '<div class="cm-mergeView"><div class="cm-mergeViewEditors">' +
      `<div class="cm-mergeViewEditor">${codeMirrorHtml({ ...compare.left, readOnly: true })}</div>` +
      `<div class="cm-mergeViewEditor">${codeMirrorHtml(compare.right)}</div>` +
      '</div></div></fire-code-mirror>'
    : `<fire-code-mirror class="${editor.readOnly ? 'read-only' : ''}">${codeMirrorHtml(editor)}</fire-code-mirror>`

  const titles = compare
    ? '<div class="diff-titles-container"><div class="diff-header-left"><div class="diff-title">Aug 24, 2026 • 1:02 PM</div></div><div class="diff-header-right"><div class="diff-title">Latest</div></div></div>'
    : ''

  return (
    '<fire-rules-card><mat-card><div class="fire-major-minor-container">' +
    '<div class="fire-major-container"><fire-history-list><fire-history-list-item><div class="container selected" role="button">Today • 2:09 PM</div></fire-history-list-item></fire-history-list></div>' +
    '<div class="fire-minor-container"><div class="minor-container">' +
    actionBarHtml(state) +
    '<div class="code-detail-container"><div class="code-detail"><div class="code-container">' +
    titles +
    codeMirror +
    '</div></div></div>' +
    '</div></div></div></mat-card></fire-rules-card>'
  )
}

/**
 * Imitates the measured sizes of the editor boxes: the hidden editor of the compare view
 * (`fire-code-mirror.diff-view > .cm-editor`) is 0×0, the others are 620×400. Call it again after rendering new markup.
 */
export function layOutRulesEditors(root: ParentNode = document): void {
  for (const editor of Array.from(root.querySelectorAll<HTMLElement>('.cm-editor'))) {
    const hidden = editor.parentElement?.matches('fire-code-mirror.diff-view') ?? false

    setBox(editor, hidden ? 0 : 620, hidden ? 0 : 400)
  }
}

/** Sets the box of one element (in happy-dom it is always 0×0). */
export function setBox(element: Element, width: number, height: number): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(0, 0, width, height),
  })
}

export type CodeMirrorLog = {
  /** The events received, in order: `keydown:<key>` with its modifiers, and `copy`. */
  events: string[]
  keydowns: KeyboardEvent[]
  copies: ClipboardEvent[]
  /** The current selection (document positions). */
  selection: () => { from: number; to: number }
}

/** The platform check CodeMirror uses (the same pattern as MAC_PLATFORM in consoleEditor.ts). */
function isMacPlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}

/**
 * Adds listeners to one `.cm-content` that imitate the CodeMirror behavior confirmed that day (see the header comment).
 * With `selectAll: false` it ignores `Mod-a`, and with `copy: false` it does not handle the copy (no `preventDefault`,
 * so the receiving side has to fall back to the DOM). `cursor` is the initial cursor position.
 */
export function emulateCodeMirror(
  content: HTMLElement,
  {
    doc,
    selectAll = true,
    copy = true,
    cursor = 0,
    scrollTargets = [],
  }: {
    doc: string
    selectAll?: boolean
    copy?: boolean
    cursor?: number
    /**
     * The boxes to scroll to the top 16ms after `ArrowLeft` moved the cursor (imitates CodeMirror's scrollIntoView).
     */
    scrollTargets?: Element[]
  },
): CodeMirrorLog {
  let selection = { from: cursor, to: cursor }
  const log: CodeMirrorLog = { events: [], keydowns: [], copies: [], selection: () => selection }

  content.addEventListener('keydown', (event) => {
    const modifiers = ['meta', 'ctrl', 'shift', 'alt'].filter((name) => (event as any)[`${name}Key`])

    log.events.push(`keydown:${event.key}${modifiers.length > 0 ? `+${modifiers.join('+')}` : ''}`)
    log.keydowns.push(event)

    const mod = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey

    if (event.key === 'a' && mod && !event.shiftKey && !event.altKey) {
      if (selectAll) {
        selection = { from: 0, to: doc.length }
        event.preventDefault()
      }

      return
    }

    if (event.key === 'ArrowLeft' && modifiers.length === 0) {
      selection =
        selection.from === selection.to
          ? { from: Math.max(0, selection.from - 1), to: Math.max(0, selection.from - 1) }
          : { from: selection.from, to: selection.from }
      event.preventDefault()

      setTimeout(() => {
        for (const target of scrollTargets) {
          target.scrollTop = 0
          target.scrollLeft = 0
        }
      }, 16)
    }
  })

  content.addEventListener('copy', (event) => {
    log.events.push('copy')
    log.copies.push(event as ClipboardEvent)

    if (!copy) {
      return
    }

    let text: string

    if (selection.from !== selection.to) {
      text = doc.slice(selection.from, selection.to)
    } else {
      // Line-wise copy: the one line with the cursor.
      const start = doc.lastIndexOf('\n', selection.from - 1) + 1
      const end = doc.indexOf('\n', selection.from)
      text = doc.slice(start, end === -1 ? doc.length : end)
    }

    ;(event as ClipboardEvent).clipboardData?.setData('text/plain', text)
    event.preventDefault()
  })

  return log
}

/** Every `.cm-content` of the rules card (in DOM order; in the compare view: hidden, left, right). */
export function rulesContents(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('fire-rules-card .code-container .cm-content'))
}

/** The action bar of the rules card (the same selector as the anchor of the gate). */
export function rulesActionBar(): Element {
  const bar = document.querySelector('fire-rules-card fire-card-action-bar > .fire-card-action-bar')

  if (!bar) {
    throw new Error('no rules action bar')
  }

  return bar
}

/**
 * Synthetic rules: `count` lines containing Korean comments, tabs and backticks, like the long rules that were measured
 * (172 lines, 5,803 characters). There is no line break at the end (the measured original also ended with `}`). `extra`
 * is text planted as comments (emails, collection names, to see that they do not leak into events).
 */
export function sampleRules(count: number, extra: string[] = []): string {
  const head = [
    "rules_version = '2';",
    '',
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    ...extra.map((text) => `    // ${text}`),
  ]
  const tail = ['  }', '}']
  const body: string[] = []

  for (let index = 0; head.length + body.length + tail.length < count; index += 1) {
    const id = String(Math.floor(index / 2) + 1).padStart(2, '0')

    body.push(
      index % 2 === 0
        ? `    // collection fx_rules_${id} — 한글 주석 and a tab:\there`
        : `    match /fx_rules_${id}/{docId} { allow read: if \`x\` != null; }`,
    )
  }

  return [...head, ...body, ...tail].join('\n')
}
