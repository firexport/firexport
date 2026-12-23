/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EDITOR_AREA_SELECTOR,
  EDITOR_LEFT_ACTIONS_SELECTOR,
  EDITOR_ROOT_SELECTOR,
  clickEditorRun,
  detectEditorDialect,
  focusEditor,
  hasNativeViewToggle,
  isConsoleDark,
  readEditorText,
  readExplorerCollections,
  readExplorerPath,
  writeEditorText,
} from '../entrypoints/app.content/firestore/consoleEditor'

// **This is a regression test.** The contract with the console's editor that the query editor builder relies on
// (firestore/consoleEditor.ts, 2026-09-25). It does not freeze the current behavior; it asserts that the DOM and the
// way of writing measured in the real console that day are handled correctly.
//
// Measured 2026-09-25 (`firexport-test`, Native `enerprise-mode` and Mongo `enter-mongo`, Chrome 153, Korean console,
// dark):
//
// - The editor is `fire-explorer-card-editor > fire-code-mirror > .cm-editor > .cm-scroller > .cm-content` inside
//   `f7e-single-panel-data-explorer`, with a `div.cm-line` per line. An empty line is a single `<br>`, and an empty
//   document is one such line. CodeMirror puts a `.cm-gap` in place of the lines outside the screen.
// - Sending a `Mod-a` keydown and a `paste` (DataTransfer text/plain) to `.cm-content` replaces the whole document. The
//   focus and selection of another input stayed as they were.
// - The Run button is the raised button in `fire-explorer-card-actions` (mat-icon `play_circle` + "Run"). The builder
//   neither presses nor watches this button (fourth version: the user is the one who runs. In the fifth version the
//   builder became a dialog, and watching whether it was pressed was removed as well).
// - The explorer's path is `fire-breadcrumbs .crumb-text` (the first is `.crumb-root`, "root"), and its items are
//   `fire-list-with-navigation-link a.nav-link-btn .link-text-container span.value`. Only Native has the page's view
//   toggle, `mat-button-toggle-group`.
//
// happy-dom does not run CodeMirror. So `emulateCodeMirror` imitates **only the two behaviors confirmed that day**: a
// `Mod-a` keydown selects everything, and a paste while selected replaces the lines with the clipboard text. A paste
// without a selection appends at the end (like CodeMirror with the cursor at the end).
//
// **What this does not prove:** whether the real CodeMirror keeps accepting these events (it did in the real console on
// 2026-09-25, see the header comment of consoleEditor.ts), and whether the console still has this shape. The selectors
// are all Google's strings, and the DOM here is a reduced model of what was measured.

type Dialect = 'native' | 'mongo'

function lineHtml(line: string): string {
  if (line === '') {
    return '<div class="cm-line"><br></div>'
  }

  // INFO: CodeMirror splits the inside of a line into highlight spans. Only the first token is wrapped, to check that
  // the reader joins the text across spans.
  const [head, ...rest] = line.split('.')
  const tail = rest.length > 0 ? `.${rest.join('.')}` : ''

  return `<div class="cm-line"><span class="ͼb">${escapeHtml(head ?? '')}</span>${escapeHtml(tail)}</div>`
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function drawConsole(options: { dialect?: Dialect; lines?: string[]; crumbs?: string[]; items?: string[] } = {}) {
  const { dialect = 'native', lines = ['db.pipeline().database().limit(100)'], crumbs = [], items = [] } = options
  const runButton =
    '<button class="mdc-button mat-mdc-raised-button mat-primary"><mat-icon class="mat-icon">play_circle</mat-icon><span class="mdc-button__label"> 실행 </span></button>'

  const viewToggle =
    dialect === 'native'
      ? '<div class="fire-canvas-bar-right"><mat-button-toggle-group><mat-button-toggle>패널 뷰</mat-button-toggle><mat-button-toggle>쿼리 편집기</mat-button-toggle></mat-button-toggle-group></div>'
      : ''

  const crumbHtml = [
    '<span class="crumb-text crumb-root">루트</span>',
    ...crumbs.map((crumb) => `<span class="crumb-separator">/</span><span class="crumb-text">${crumb}</span>`),
  ].join('')

  const itemHtml = items
    .map(
      (item) =>
        `<fire-list-with-navigation-link><a class="nav-link-btn"><div class="link-text-container"><span class="value">${item}</span></div></a><div class="action-container"><button class="mat-mdc-icon-button"><mat-icon>more_vert</mat-icon></button></div></fire-list-with-navigation-link>`,
    )
    .join('')

  document.body.innerHTML = `
    ${viewToggle}
    <f7e-single-panel-data-explorer class="has-tabs">
      <fire-explorer-card class="has-siderail has-tabs"><fire-card><mat-card><div class="explorer-card-wrapper">
        <fire-explorer-card-siderail>
          <button aria-label="탐색기"><mat-icon>explore</mat-icon></button>
          <button aria-label="저장된 쿼리"><mat-icon>folder</mat-icon></button>
        </fire-explorer-card-siderail>
        <mat-drawer-container>
          <mat-drawer class="mat-drawer-opened">
            <div class="mat-drawer-inner-container">
              <fire-card-action-bar><div class="fire-card-action-bar">
                <fire-card-action-bar-primary-action>
                  <button class="mdc-icon-button mat-mdc-icon-button" aria-label="탐색기 닫기"><mat-icon>chevron_left</mat-icon></button>
                </fire-card-action-bar-primary-action>
              </div></fire-card-action-bar>
              <fire-breadcrumbs>${crumbHtml}</fire-breadcrumbs>
              <fire-list-with-navigation-section>
                <button class="mdc-button add-data-button mat-mdc-button mat-primary"><mat-icon>add</mat-icon>컬렉션 추가</button>
              </fire-list-with-navigation-section>
              ${itemHtml}
            </div>
          </mat-drawer>
          <mat-drawer-content><div class="content">
            <fire-explorer-card-tabs><fire-editor-tabs><a class="mat-mdc-tab-link">쿼리 1</a></fire-editor-tabs></fire-explorer-card-tabs>
            <fire-card-action-bar><div class="fire-card-action-bar">
              <fire-explorer-card-left-actions>
                <button class="mdc-button mat-mdc-outlined-button"><mat-icon>save</mat-icon> 저장 </button>
                <fire-cdk-popover></fire-cdk-popover>
              </fire-explorer-card-left-actions>
              <fire-card-action-bar-primary-action><fire-explorer-card-actions>
                <mat-slide-toggle><button role="switch" class="mdc-switch"></button>읽기 전용</mat-slide-toggle>
                ${runButton}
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
      </div></mat-card></fire-card></fire-explorer-card>
      <f7e-data-table><h2 class="title">쿼리 결과</h2><table></table></f7e-data-table>
    </f7e-single-panel-data-explorer>`
}

function content(): HTMLElement {
  const element = document.querySelector<HTMLElement>(`${EDITOR_AREA_SELECTOR} .cm-content`)

  if (!element) {
    throw new Error('no .cm-content')
  }

  return element
}

/** The platform check CodeMirror uses (the same pattern as MAC_PLATFORM in consoleEditor.ts). */
function isMacPlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}

/**
 * Imitates only the two CodeMirror behaviors confirmed that day (see the header comment). Collects the events received
 * and returns them.
 */
function emulateCodeMirror(target: HTMLElement = content()) {
  const received: { keydowns: KeyboardEvent[]; pastes: string[] } = { keydowns: [], pastes: [] }
  let selectedAll = false

  target.addEventListener('keydown', (event) => {
    received.keydowns.push(event)

    const mod = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey

    if (event.key === 'a' && mod) {
      selectedAll = true
      event.preventDefault()
    }
  })

  target.addEventListener('paste', (event) => {
    const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
    received.pastes.push(text)

    const current = Array.from(target.querySelectorAll(':scope > .cm-line'), (line) => line.textContent ?? '')
    const next = selectedAll ? text : `${current.join('\n')}${text}`

    target.innerHTML = next
      .split(/\r\n?|\n/)
      .map(lineHtml)
      .join('')
    selectedAll = false
    event.preventDefault()
  })

  return received
}

function editorLines(): string[] {
  return Array.from(content().querySelectorAll(':scope > .cm-line'), (line) => line.textContent ?? '')
}

beforeEach(() => {
  drawConsole()
})

afterEach(() => {
  document.body.innerHTML = ''
  document.body.className = ''
})

describe('selectors: where the gate attaches, and the editor area', () => {
  it('the left button box is the one with Save (the button that opens the builder attaches there), and the editor area is the box with fire-code-mirror', () => {
    const left = document.querySelector(EDITOR_LEFT_ACTIONS_SELECTOR)
    const area = document.querySelector(EDITOR_AREA_SELECTOR)

    expect(left?.tagName.toLowerCase()).toBe('fire-explorer-card-left-actions')
    expect(left?.textContent).toContain('저장')
    expect(area?.tagName.toLowerCase()).toBe('fire-explorer-card-editor')
    expect(area?.querySelector(':scope > fire-code-mirror')).not.toBeNull()
    expect(area?.closest(EDITOR_ROOT_SELECTOR)).not.toBeNull()
  })

  it('does not match the same tags outside the editor', () => {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<fire-explorer-card-editor class="elsewhere"><fire-code-mirror><div class="cm-content"><div class="cm-line">other</div></div></fire-code-mirror></fire-explorer-card-editor>',
    )

    expect(document.querySelector(EDITOR_AREA_SELECTOR)?.classList.contains('elsewhere')).toBe(false)
    expect(readEditorText()).toEqual({ ok: true, text: 'db.pipeline().database().limit(100)' })
  })
})

describe('readEditorText: joins the textContent of each line with \\n', () => {
  it('reads multiple lines, highlight spans and empty lines (<br>) exactly as in the source', () => {
    drawConsole({ lines: ['db.pipeline()', '', '  .collection("fx_basic")', '  // comment', '  .limit(3)'] })

    expect(readEditorText()).toEqual({
      ok: true,
      text: 'db.pipeline()\n\n  .collection("fx_basic")\n  // comment\n  .limit(3)',
    })
  })

  it('an empty document is one <br> line, read as empty text', () => {
    drawConsole({ lines: [''] })

    expect(content().children).toHaveLength(1)
    expect(readEditorText()).toEqual({ ok: true, text: '' })
  })

  it('cursor buffers and the placeholder are not document text', () => {
    content().innerHTML =
      '<div class="cm-line">db<img class="cm-widgetBuffer" aria-hidden="true">.x</div>' +
      '<div class="cm-line"><span class="cm-placeholder">Enter a query</span><br></div>'

    expect(readEditorText()).toEqual({ ok: true, text: 'db.x\n' })
  })

  it('skips direct children that are not lines (block widgets and so on)', () => {
    content().innerHTML =
      '<div class="cm-line">a</div><div class="cm-widget" contenteditable="false">W</div><div class="cm-line">b</div>'

    expect(readEditorText()).toEqual({ ok: true, text: 'a\nb' })
  })

  it('a .cm-gap means that only part was drawn: partial', () => {
    content().innerHTML =
      '<div class="cm-line">a</div><div class="cm-gap" style="height: 4000px"></div><div class="cm-line">z</div>'

    expect(readEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  it('a folded place (.cm-foldPlaceholder) is partial too', () => {
    content().innerHTML = '<div class="cm-line">db.x.find({<span class="cm-foldPlaceholder">…</span>})</div>'

    expect(readEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  // The shape read from CodeMirror's source (highlightSpecialChars, LineGapWidget). It was not measured in the console
  // (see the header comment of consoleEditor.ts).
  it('a dot drawn for an invisible character (.cm-specialChar) is partial, and the dot is not read as text (2026-09-25 review)', () => {
    content().innerHTML =
      '<div class="cm-line">.equal("a<span class="cm-specialChar" title="Control character zero width space" contenteditable="false">•</span>b")</div>'

    expect(readEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  it('a horizontal gap in a long line (a div without a class inside the line) is partial, instead of reading only the start of the line', () => {
    content().innerHTML =
      '<div class="cm-line">.equalAny(["a", "b"<div contenteditable="false" style="width: 30000px; height: 2px; display: inline-block"></div></div>'

    expect(readEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  it('missing without an editor', () => {
    document.body.innerHTML = '<f7e-single-panel-data-explorer></f7e-single-panel-data-explorer>'

    expect(readEditorText()).toEqual({ ok: false, reason: 'missing' })
  })

  it('missing when .cm-content has no line at all, instead of being read as empty text', () => {
    content().innerHTML = ''

    expect(readEditorText()).toEqual({ ok: false, reason: 'missing' })
  })
})

describe('writeEditorText: Mod-a + paste, then reads back and compares', () => {
  it('replaces the whole document and returns written, on a Ctrl platform', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    drawConsole({ lines: ['db.pipeline()', '  .database()', '  .limit(100)'] })
    const received = emulateCodeMirror()

    const code = 'db.pipeline()\n  .collection("fx_basic")\n  .where(field("qty").greaterThan(10))\n  .limit(100)'

    expect(writeEditorText(code)).toBe('written')
    expect(editorLines()).toEqual(code.split('\n'))
    expect(received.pastes).toEqual([code])

    const [keydown] = received.keydowns

    expect(keydown).toMatchObject({ key: 'a', code: 'KeyA', keyCode: 65, ctrlKey: true, metaKey: false })
    expect(keydown?.bubbles).toBe(true)
    expect(keydown?.cancelable).toBe(true)
  })

  it('uses Cmd on a Mac, by the same check as Mod in CodeMirror', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const received = emulateCodeMirror()

    expect(writeEditorText('db.fx_basic.find({})')).toBe('written')
    expect(received.keydowns[0]).toMatchObject({ metaKey: true, ctrlKey: false })
    expect(editorLines()).toEqual(['db.fx_basic.find({})'])
  })

  it('can write an empty document', () => {
    emulateCodeMirror()

    expect(writeEditorText('')).toBe('written')
    expect(readEditorText()).toEqual({ ok: true, text: '' })
  })

  it('does not move the focus: the field the user was typing in and its selection stay', () => {
    emulateCodeMirror()
    const input = document.createElement('input')
    document.body.append(input)
    input.value = 'abc'
    input.focus()
    input.setSelectionRange(1, 2)
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')

    expect(writeEditorText('db.pipeline().collection("fx_paging").limit(7)')).toBe('written')
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2])
    expect(focus).not.toHaveBeenCalled()
  })

  it('sends nothing when the text is already the same, because one paste is one undo step', () => {
    const received = emulateCodeMirror()

    expect(writeEditorText('db.pipeline().database().limit(100)')).toBe('written')
    expect(received.keydowns).toHaveLength(0)
    expect(received.pastes).toHaveLength(0)
  })

  it('compares \\r\\n as a line break, as CodeMirror does', () => {
    emulateCodeMirror()

    expect(writeEditorText('db.pipeline()\r\n  .database()')).toBe('written')
    expect(editorLines()).toEqual(['db.pipeline()', '  .database()'])
  })

  it('failed when the editor does not accept it, since reading back differs (no listener)', () => {
    expect(writeEditorText('db.pipeline().collection("fx_basic")')).toBe('failed')
    expect(readEditorText()).toEqual({ ok: true, text: 'db.pipeline().database().limit(100)' })
  })

  it('failed when the wrong Mod key leaves nothing selected, since the appended text is read back', () => {
    // INFO: A model of the case where the platform check disagrees with CodeMirror: we send Ctrl and the editor accepts
    // only Cmd.
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    const target = content()
    target.addEventListener('keydown', (event) => {
      if (event.metaKey) {
        target.dataset.selectedAll = 'true'
      }
    })
    target.addEventListener('paste', (event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
      const current = readEditorText()
      const next = target.dataset.selectedAll === 'true' ? text : `${current.ok ? current.text : ''}${text}`
      target.innerHTML = next.split('\n').map(lineHtml).join('')
    })

    expect(writeEditorText('db.x.find({})')).toBe('failed')
    expect(readEditorText()).toEqual({ ok: true, text: 'db.pipeline().database().limit(100)db.x.find({})' })
  })

  it('failed without an editor', () => {
    document.body.innerHTML = ''

    expect(writeEditorText('db.pipeline().database()')).toBe('failed')
  })

  it('unverified when only part is drawn after writing (.cm-gap): it is unknown whether the text went in, which is not reported as a failure', () => {
    const target = content()
    target.addEventListener('paste', () => {
      target.innerHTML = '<div class="cm-line">a</div><div class="cm-gap"></div>'
    })

    expect(writeEditorText('a\nb')).toBe('unverified')
  })

  it('unverified for a horizontal gap in a long line (a div inside the line) too, and it pastes even if the read before writing was partial', () => {
    const target = content()
    const pastes: string[] = []
    const long = 'x'.repeat(5000)
    target.innerHTML = `<div class="cm-line">${long.slice(0, 10)}<div></div></div>`
    target.addEventListener('paste', (event) => {
      pastes.push((event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '')
      target.innerHTML = `<div class="cm-line">${long.slice(0, 10)}<div></div></div>`
    })

    expect(writeEditorText(long)).toBe('unverified')
    expect(pastes).toEqual([long])
  })
})

describe('focusEditor: moves the focus to the editor after Insert', () => {
  it('focuses .cm-content without scrolling the page', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')

    focusEditor()

    expect(focus).toHaveBeenCalledTimes(1)
    expect(focus.mock.contexts[0]).toBe(content())
    expect(focus.mock.calls[0]).toEqual([{ preventScroll: true }])
    expect(document.activeElement).toBe(content())
  })

  it('does nothing without an editor', () => {
    document.body.innerHTML = ''
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')

    focusEditor()

    expect(focus).not.toHaveBeenCalled()
  })
})

describe('clickEditorRun: a quick query presses Run in the console', () => {
  function runButton(): HTMLButtonElement {
    const button = document.querySelector<HTMLButtonElement>('fire-explorer-card-actions button.mat-mdc-raised-button')

    if (!button) {
      throw new Error('no run button')
    }

    return button
  }

  it('presses it when enabled and returns clicked', () => {
    const click = vi.fn()
    runButton().addEventListener('click', click)

    expect(clickEditorRun()).toBe('clicked')
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('does not press it when disabled and returns disabled, which is distinct from being absent (2026-10-27 QA)', () => {
    const click = vi.fn()
    runButton().disabled = true
    runButton().addEventListener('click', click)

    expect(clickEditorRun()).toBe('disabled')
    expect(click).not.toHaveBeenCalled()
  })

  it('missing when absent', () => {
    runButton().remove()

    expect(clickEditorRun()).toBe('missing')
  })
})

describe('explorer: collection names and the path', () => {
  it('at the root the items are the top-level collections (duplicates once, in screen order)', () => {
    drawConsole({ items: ['aaa', 'fx_basic', ' fx_empty ', 'fx_basic'] })

    expect(readExplorerCollections()).toEqual(['aaa', 'fx_basic', 'fx_empty'])
    expect(readExplorerPath()).toBeNull()
  })

  it('inside a collection the items are document IDs and are not returned as collections', () => {
    drawConsole({ crumbs: ['fx_basic'], items: ['b1', 'b2'] })

    expect(readExplorerCollections()).toEqual([])
    expect(readExplorerPath()).toBe('fx_basic')
  })

  it('joins the segments after the root with / for a deep path', () => {
    drawConsole({ crumbs: ['fx_parent', 'pa', 'fx_group'] })

    expect(readExplorerPath()).toBe('fx_parent/pa/fx_group')
  })

  it('recognizes the root when .crumb-root is inside the first segment', () => {
    drawConsole({ crumbs: ['fx_basic'] })
    const root = document.querySelector('fire-breadcrumbs .crumb-text')
    root?.classList.remove('crumb-root')
    root?.insertAdjacentHTML('afterbegin', '<span class="crumb-root"></span>')

    expect(readExplorerPath()).toBe('fx_basic')
  })

  it('returns nothing when the first segment does not look like the root, instead of dropping a segment by mistake', () => {
    drawConsole({ crumbs: ['fx_basic'], items: ['aaa'] })
    document.querySelector('fire-breadcrumbs .crumb-text')?.classList.remove('crumb-root')

    expect(readExplorerPath()).toBeNull()
    expect(readExplorerCollections()).toEqual([])
  })

  it('[] and null while viewing saved queries (no path) or without an explorer', () => {
    drawConsole({ items: ['aaa'] })
    document.querySelector('fire-breadcrumbs')?.remove()

    expect(readExplorerCollections()).toEqual([])
    expect(readExplorerPath()).toBeNull()

    document.querySelector('mat-drawer')?.remove()

    expect(readExplorerCollections()).toEqual([])
    expect(readExplorerPath()).toBeNull()
  })

  it('treats an empty segment as unreadable', () => {
    drawConsole({ crumbs: ['fx_parent', ' '] })

    expect(readExplorerPath()).toBeNull()
  })
})

describe('dialect: hasNativeViewToggle and detectEditorDialect', () => {
  it('the Native Data tab has a view toggle outside the editor, and Mongo has none', () => {
    drawConsole({ dialect: 'native' })
    expect(hasNativeViewToggle()).toBe(true)

    drawConsole({ dialect: 'mongo' })
    expect(hasNativeViewToggle()).toBe(false)
  })

  it('does not count a toggle group inside the editor', () => {
    drawConsole({ dialect: 'mongo' })
    document
      .querySelector(EDITOR_AREA_SELECTOR)
      ?.insertAdjacentHTML('beforeend', '<mat-button-toggle-group></mat-button-toggle-group>')

    expect(hasNativeViewToggle()).toBe(false)
  })

  // The editor's text is not looked at. If the last run tells, that is the answer; otherwise the page's view toggle
  // decides.
  it.each([
    [true, 'native', 'mongo'],
    [false, 'mongo', 'native'],
    [null, 'native', 'native'],
    [null, 'mongo', 'mongo'],
    [undefined, 'native', 'native'],
    [undefined, 'mongo', 'mongo'],
  ] as const)('isMongo of the last run %s, page %s → %s', (lastRunIsMongo, page, expected) => {
    drawConsole({ dialect: page })

    expect(detectEditorDialect(lastRunIsMongo)).toBe(expected)
  })
})

describe('isConsoleDark', () => {
  it('is decided by fire-scheme-dark on the body', () => {
    expect(isConsoleDark()).toBe(false)

    document.body.classList.add('fire-scheme-dark')

    expect(isConsoleDark()).toBe(true)
  })
})
