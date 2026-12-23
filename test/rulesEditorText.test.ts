/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  RULES_ACTION_BAR_SELECTOR,
  findRulesEditorContent,
  readRulesEditorText,
  readRulesPresence,
} from '../entrypoints/app.content/rules/editorText'
import {
  emulateCodeMirror,
  layOutRulesEditors,
  rulesActionBar,
  rulesCardHtml,
  rulesContents,
  sampleRules,
  setBox,
} from './helpers/rulesPage'
import type { FakeEditor } from './helpers/rulesPage'

// **This is a regression test.** It covers the console side of the Firestore > Rules page (rules/editorText.ts,
// 2026-09-30). It does not freeze current behavior: it asserts that the DOM and the way of reading measured in the real
// console that day are handled correctly:
//
// - The whole text of the editor is **obtained from CodeMirror by copying**: a `Mod-a` keydown is sent to
//   `.cm-content`, then a `copy` event that holds our DataTransfer, and the text is read from that DataTransfer. Long
//   rules of which only a part is drawn (172 lines → 50 lines + `.cm-gap`) are complete too.
// - If the copy is not handled, it falls back to the DOM, but **only when what is drawn is the whole document**. With
//   `.cm-gap`, a folded place or a dot for an invisible character it is "partial". If only select-all does not work and
//   copy does (one line, that of the cursor, comes), that is not taken as the document either, and it falls back.
// - When done, it collapses the selection (`ArrowLeft`, without modifier keys) and restores the scroll position that
//   moved, with a timer, not requestAnimationFrame.
// - Which editor: **the first drawn** `.cm-content` in the code area of the rules card. On the compare screen it skips
//   the hidden 0×0 editor and takes the left one (the picked version).
//
// happy-dom runs neither CodeMirror nor layout. helpers/rulesPage.ts imitates only the behavior and sizes confirmed
// that day.
//
// **What this does not prove:** whether the real CodeMirror keeps accepting these events this way (it did in the real
// console on 2026-09-30: 19 and 172 lines, and a read-only old version), whether the moments of restoring the scroll (0
// and 150ms) come after the cursor scroll of the real console, and whether the console keeps this shape.

/** The same number of lines as the long rules measured. Only 50 lines were drawn on screen. */
const LONG = sampleRules(172)
const SHORT = sampleRules(19)

function draw(options: Parameters<typeof rulesCardHtml>[0] = {}) {
  document.body.innerHTML = rulesCardHtml(options)
  layOutRulesEditors()
}

function onlyContent(): HTMLElement {
  const [content] = rulesContents()

  if (!content) {
    throw new Error('no .cm-content')
  }

  return content
}

function isMacPlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}

const MOD = isMacPlatform() ? 'meta' : 'ctrl'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('selector: the place where the gate attaches', () => {
  it('it is the action row at the right of the rules card header: the div right below fire-card-action-bar on the editor side (minor)', () => {
    draw()

    const bar = document.querySelector(RULES_ACTION_BAR_SELECTOR)

    expect(bar).toBe(rulesActionBar())
    expect(bar?.classList.contains('fire-card-action-bar')).toBe(true)
    expect(bar?.parentElement?.tagName.toLowerCase()).toBe('fire-card-action-bar')
    expect(bar?.closest('.minor-container')).not.toBeNull()
  })

  it('does not match the same row outside the rules card', () => {
    document.body.innerHTML =
      '<user-search-bar><fire-card-action-bar><div class="fire-card-action-bar elsewhere"></div></fire-card-action-bar></user-search-bar>' +
      rulesCardHtml()

    expect(document.querySelector(RULES_ACTION_BAR_SELECTOR)?.classList.contains('elsewhere')).toBe(false)
  })
})

describe('readRulesEditorText: obtains a copy from CodeMirror', () => {
  it('reads the whole document byte for byte even for 172-line rules with only 50 lines drawn (Korean, tabs, backticks, no final line break)', () => {
    draw({ editor: { doc: LONG, rendered: 50 } })
    emulateCodeMirror(onlyContent(), { doc: LONG })

    expect(onlyContent().querySelector(':scope > .cm-gap')).not.toBeNull()
    expect(onlyContent().querySelectorAll(':scope > .cm-line')).toHaveLength(50)

    const read = readRulesEditorText()

    expect(read).toEqual({ ok: true, text: LONG, source: 'copy' })
    expect(LONG.split('\n')).toHaveLength(172)
    expect(LONG).toContain('\t')
    expect(LONG).toContain('한글')
    expect(LONG.endsWith('}')).toBe(true)
  })

  it('the events sent are Mod-a keydown → copy → ArrowLeft without modifier keys, in that order, and all three bubble and are cancelable', () => {
    draw({ editor: { doc: SHORT } })
    const log = emulateCodeMirror(onlyContent(), { doc: SHORT })

    readRulesEditorText()

    expect(log.events).toEqual([`keydown:a+${MOD}`, 'copy', 'keydown:ArrowLeft'])

    const [selectAll, collapse] = log.keydowns

    expect(selectAll).toMatchObject({ key: 'a', code: 'KeyA', keyCode: 65, bubbles: true, cancelable: true })
    expect(collapse).toMatchObject({ key: 'ArrowLeft', code: 'ArrowLeft', bubbles: true, cancelable: true })
    expect(log.copies[0]?.bubbles).toBe(true)
    expect(log.copies[0]?.cancelable).toBe(true)
    // It is the DataTransfer we made, so the system clipboard is not involved.
    expect(log.copies[0]?.clipboardData).toBeInstanceOf(DataTransfer)
  })

  it('afterwards the selection is collapsed to a cursor at the start of the document, so that what the user types does not replace the whole document', () => {
    draw({ editor: { doc: SHORT } })
    const log = emulateCodeMirror(onlyContent(), { doc: SHORT, cursor: 40 })

    readRulesEditorText()

    expect(log.selection()).toEqual({ from: 0, to: 0 })
  })

  it('does not move the focus', () => {
    document.body.innerHTML = `<input id="elsewhere">${rulesCardHtml({ editor: { doc: SHORT } })}`
    layOutRulesEditors()
    emulateCodeMirror(onlyContent(), { doc: SHORT })

    const input = document.querySelector<HTMLInputElement>('#elsewhere')
    input?.focus()

    readRulesEditorText()

    expect(document.activeElement).toBe(input)
  })

  it('reads a read-only editor (an old version) the same way', () => {
    draw({ state: 'older', editor: { doc: SHORT, readOnly: true } })
    emulateCodeMirror(onlyContent(), { doc: SHORT })

    expect(onlyContent().getAttribute('contenteditable')).toBe('false')
    expect(readRulesEditorText()).toEqual({ ok: true, text: SHORT, source: 'copy' })
  })

  it('an empty document is an empty string: CodeMirror copies one empty line linewise', () => {
    draw({ editor: { doc: '' } })
    emulateCodeMirror(onlyContent(), { doc: '' })

    expect(readRulesEditorText()).toEqual({ ok: true, text: '', source: 'copy' })
  })

  it('missing when there is no editor, without sending any event', () => {
    document.body.innerHTML = '<fire-rules-card><div class="code-container"></div></fire-rules-card>'

    expect(readRulesEditorText()).toEqual({ ok: false, reason: 'missing' })
  })

  it('does not read a CodeMirror outside the code area of the rules card', () => {
    document.body.innerHTML = `<div class="code-container"><fire-code-mirror>${'<div class="cm-editor"><div class="cm-scroller"><div class="cm-content"><div class="cm-line">elsewhere</div></div></div></div>'}</fire-code-mirror></div>`
    layOutRulesEditors()

    expect(findRulesEditorContent()).toBeNull()
    expect(readRulesEditorText()).toEqual({ ok: false, reason: 'missing' })
  })
})

describe('readRulesEditorText: falls back to the DOM when copying does not work (only when everything is drawn)', () => {
  it('reads line by line when copy is not handled (no preventDefault) but the document is fully drawn', () => {
    draw({ editor: { doc: SHORT } })
    emulateCodeMirror(onlyContent(), { doc: SHORT, copy: false })

    expect(readRulesEditorText()).toEqual({ ok: true, text: SHORT, source: 'dom' })
  })

  it('reads line by line when there is no CodeMirror at all (no listener) and everything is drawn', () => {
    draw({ editor: { doc: 'a\n\n  b' } })

    expect(readRulesEditorText()).toEqual({ ok: true, text: 'a\n\n  b', source: 'dom' })
  })

  it('partial when copying does not work and there are lines off screen (.cm-gap): does not pass off a partial text as the whole', () => {
    draw({ editor: { doc: LONG, rendered: 50 } })
    emulateCodeMirror(onlyContent(), { doc: LONG, copy: false })

    expect(readRulesEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  it.each([
    [
      'a folded place (.cm-foldPlaceholder)',
      '<div class="cm-line">match /a { <span class="cm-foldPlaceholder">…</span> }</div>',
    ],
    [
      'a dot for an invisible character (.cm-specialChar)',
      '<div class="cm-line">a<span class="cm-specialChar">•</span>b</div>',
    ],
    ['a horizontal gap inside a line (div)', '<div class="cm-line">aaaa<div></div></div>'],
  ])('partial when copying does not work and there is %s', (_label, linesHtml) => {
    draw({ editor: { doc: 'x', linesHtml } })

    expect(readRulesEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  it('when only select-all does not work and copy does (one line, that of the cursor, comes), does not take that for the document and falls back: to the DOM when everything is drawn', () => {
    draw({ editor: { doc: SHORT } })
    const log = emulateCodeMirror(onlyContent(), { doc: SHORT, selectAll: false, cursor: 30 })

    expect(readRulesEditorText()).toEqual({ ok: true, text: SHORT, source: 'dom' })
    // Copy was called; its text (one line) was just not used.
    expect(log.events).toContain('copy')
  })

  it('partial when only select-all does not work and the rules are long: does not pass off the cursor line as the rules', () => {
    draw({ editor: { doc: LONG, rendered: 50 } })
    emulateCodeMirror(onlyContent(), { doc: LONG, selectAll: false, cursor: 200 })

    expect(readRulesEditorText()).toEqual({ ok: false, reason: 'partial' })
  })

  it('for a one-line document, the linewise copy is the document', () => {
    draw({ editor: { doc: "rules_version = '2';" } })
    emulateCodeMirror(onlyContent(), { doc: "rules_version = '2';", selectAll: false })

    expect(readRulesEditorText()).toEqual({ ok: true, text: "rules_version = '2';", source: 'copy' })
  })

  it('falls back to the DOM without throwing when a DataTransfer cannot be created', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    draw({ editor: { doc: SHORT } })
    vi.stubGlobal(
      'DataTransfer',
      class {
        constructor() {
          throw new TypeError('no DataTransfer')
        }
      },
    )

    try {
      expect(readRulesEditorText()).toEqual({ ok: true, text: SHORT, source: 'dom' })
      expect(log).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('readRulesEditorText: which editor', () => {
  const HIDDEN: FakeEditor = { doc: 'hidden editor — latest' }
  const LEFT: FakeEditor = { doc: sampleRules(12, ['older version on the left']) }
  const RIGHT: FakeEditor = { doc: sampleRules(14, ['latest on the right']) }

  it('compare screen: skips the hidden 0×0 editor and reads the first drawn one (left = the picked old version), and sends nothing to the other editors', () => {
    draw({ state: 'compare', compare: { hidden: HIDDEN, left: LEFT, right: RIGHT } })

    const [hidden, left, right] = rulesContents()

    if (!hidden || !left || !right) {
      throw new Error('the compare screen does not have three editors')
    }

    const hiddenLog = emulateCodeMirror(hidden, { doc: HIDDEN.doc })
    const leftLog = emulateCodeMirror(left, { doc: LEFT.doc })
    const rightLog = emulateCodeMirror(right, { doc: RIGHT.doc })

    expect(findRulesEditorContent()).toBe(left)
    expect(readRulesEditorText()).toEqual({ ok: true, text: LEFT.doc, source: 'copy' })
    expect(leftLog.events).toHaveLength(3)
    expect(hiddenLog.events).toEqual([])
    expect(rightLog.events).toEqual([])
  })

  it('there is no editor (missing) when the only one is hidden (0×0)', () => {
    draw({ editor: { doc: SHORT } })
    const editor = document.querySelector('.cm-editor')

    if (!editor) {
      throw new Error('no .cm-editor')
    }

    setBox(editor, 0, 0)

    expect(findRulesEditorContent()).toBeNull()
    expect(readRulesEditorText()).toEqual({ ok: false, reason: 'missing' })
  })

  it('skips an editor without a box of its own (an ancestor with display: none) too', () => {
    draw({ editor: { doc: SHORT } })
    Object.defineProperty(onlyContent(), 'getClientRects', { configurable: true, value: () => [] })

    expect(findRulesEditorContent()).toBeNull()
  })
})

describe('readRulesEditorText: restores the scroll position after collapsing the selection', () => {
  /**
   * The editor is as long as its text, so a box on the page side scrolls (measured). Both that box and `.cm-scroller`
   * are present.
   */
  function drawScrolled() {
    document.body.innerHTML = `<div class="page-scroller">${rulesCardHtml({ editor: { doc: LONG, rendered: 50 } })}</div>`
    layOutRulesEditors()

    const page = document.querySelector<HTMLElement>('.page-scroller')
    const scroller = document.querySelector<HTMLElement>('.cm-scroller')

    if (!page || !scroller) {
      throw new Error('no scroller')
    }

    page.scrollTop = 1200
    page.scrollLeft = 5
    scroller.scrollTop = 30

    return { page, scroller }
  }

  it('even when CodeMirror scrolls around the next paint to show the cursor (start of the document), it is back at the original position a little later', async () => {
    const { page, scroller } = drawScrolled()
    emulateCodeMirror(onlyContent(), { doc: LONG, scrollTargets: [page, scroller] })

    readRulesEditorText()

    // At 16ms the imitation of CodeMirror moves it to the top, which is later than the restore at 0ms.
    await vi.advanceTimersByTimeAsync(20)
    expect(page.scrollTop).toBe(0)

    await vi.advanceTimersByTimeAsync(200)

    expect(page.scrollTop).toBe(1200)
    expect(page.scrollLeft).toBe(5)
    expect(scroller.scrollTop).toBe(30)
  })

  it('even when it moves at once (same turn), it is back on the next turn', async () => {
    const { page } = drawScrolled()

    onlyContent().addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') {
        page.scrollTop = 0
      }
    })
    emulateCodeMirror(onlyContent(), { doc: LONG })

    readRulesEditorText()
    expect(page.scrollTop).toBe(0)

    await vi.advanceTimersByTimeAsync(0)

    expect(page.scrollTop).toBe(1200)
  })

  it('does not use requestAnimationFrame, which is not called in a background tab', async () => {
    const raf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)

    try {
      drawScrolled()
      emulateCodeMirror(onlyContent(), { doc: LONG })

      readRulesEditorText()
      await vi.advanceTimersByTimeAsync(500)

      expect(raf).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('readRulesPresence: decides whether to disable Export (looks only at the DOM)', () => {
  it('text when there is text', () => {
    draw({ editor: { doc: SHORT } })

    expect(readRulesPresence()).toBe('text')
  })

  it('text when only a part is drawn (.cm-gap): there is something off screen', () => {
    draw({ editor: { doc: LONG, rendered: 50 } })

    expect(readRulesPresence()).toBe('text')
  })

  it.each([
    ['an empty document (one <br> line)', ''],
    ['only spaces and empty lines', '  \n\n\t'],
  ])('empty for %s', (_label, doc) => {
    draw({ editor: { doc } })

    expect(readRulesPresence()).toBe('empty')
  })

  it('unknown when there is no editor (not drawn yet): does not block just because it could not be read', () => {
    document.body.innerHTML = ''

    expect(readRulesPresence()).toBe('unknown')
  })

  it('sends no event to the editor, so as not to disturb the selection of the user every half second', () => {
    draw({ editor: { doc: SHORT } })
    const log = emulateCodeMirror(onlyContent(), { doc: SHORT, cursor: 12 })

    readRulesPresence()

    expect(log.events).toEqual([])
    expect(log.selection()).toEqual({ from: 12, to: 12 })
  })
})
