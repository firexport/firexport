/** @vitest-environment happy-dom */
import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { JsQueryEditor } from '../entrypoints/app.content/firestore/jsQuery/JsQueryEditor'
import type {
  JsQueryEditorControl,
  JsQueryEditorProps,
} from '../entrypoints/app.content/firestore/jsQuery/JsQueryEditor'

// **This is a regression test** for "fixing from the code" in the script editor (2026-12-17,
// firestore/jsQuery/JsQueryEditor.tsx). It is the spec of a new feature.
// What it protects: marking changed lines (added lines, inserted removed lines) and clearing the marks, undo going back
// to the previous code (a single ⌘Z too), what counts as selected lines and what does not, and "Fix" on the line with
// the error.
// **What this does not prove:** positions, colors, scrolling and the mouse, since happy-dom does no layout. Check those
// in the dev browser.

// A click in happy-dom is always `isTrusted: false`.
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({ isUserGesture: () => true }))

const CODE = ['const a = 1', '', 'for (const x of a) {', '  b(x)', '}', 'return a'].join('\n')

let root: Root
let host: HTMLDivElement
let control: { current: JsQueryEditorControl | null }

async function mount(props: Partial<JsQueryEditorProps> = {}) {
  await act(async () => {
    root.render(
      <JsQueryEditor
        initialCode={CODE}
        onChange={() => {}}
        onRun={() => {}}
        mark={null}
        controlRef={control}
        {...props}
      />,
    )
  })

  return EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement) as EditorView
}

const texts = (selector: string) => [...host.querySelectorAll(selector)].map((element) => element.textContent)

// happy-dom fires selectionchange on the spot (a real browser does it later), so it comes back in while CodeMirror is
// updating. It is stopped before it reaches the editor.
window.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), true)
document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), true)

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  control = { current: null }
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('changed lines', () => {
  it('marks added lines and inserts removed lines as lines that are not text, and clearing makes them disappear while the code stays the same', async () => {
    const view = await mount()
    const next = CODE.replace('  b(x)', '  c(x)')

    control.current?.replace(next, { added: [4], removed: [{ line: 4, text: '  b(x)' }] })

    expect(view.state.doc.toString()).toBe(next)
    expect(texts('.jq-add-line')).toEqual(['  c(x)'])
    expect(texts('.jq-del-line')).toEqual(['  b(x)'])
    expect(view.state.selection.main.head).toBe(view.state.doc.line(4).to)

    control.current?.showMarks(null)

    expect(host.querySelector('.jq-add-line, .jq-del-line')).toBeNull()
    expect(view.state.doc.toString()).toBe(next)
  })

  it('shows a line removed at the very end too', async () => {
    await mount()
    control.current?.replace('const a = 1', { added: [], removed: [{ line: 2, text: 'return a' }] })

    expect(texts('.jq-del-line')).toEqual(['return a'])
  })

  it('a single ⌘Z goes back to the previous code', async () => {
    const view = await mount()

    control.current?.replace('return 9', { added: [1], removed: [] })
    undo(view)

    expect(view.state.doc.toString()).toBe(CODE)
  })

  it('undoing goes back to the previous code and clears the marks too', async () => {
    const onChange = vi.fn()
    const view = await mount({ onChange })

    control.current?.replace('return 9', { added: [1], removed: [] })
    control.current?.restore(CODE)

    expect(view.state.doc.toString()).toBe(CODE)
    expect(onChange).toHaveBeenLastCalledWith(CODE)
    expect(host.querySelector('.jq-add-line')).toBeNull()
  })
})

describe('selected lines', () => {
  const select = (view: EditorView, from: number, to: number) =>
    view.dispatch({ selection: { anchor: from, head: to } })

  it('are the lines covered by a selection over several lines or one whole line, and null when it is cleared', async () => {
    const onLines = vi.fn()
    const view = await mount({ onLines })
    const { doc } = view.state

    select(view, doc.line(3).from + 4, doc.line(4).from + 3)
    expect(onLines).toHaveBeenLastCalledWith({ from: 3, to: 4 })
    expect(control.current?.selectedLines()).toEqual(['for (const x of a) {', '  b(x)'])
    expect(host.querySelectorAll('.jq-target-line')).toHaveLength(2)

    // The shape of clicking a line number: up to the very start of the next line.
    select(view, doc.line(4).from, doc.line(5).from)
    expect(onLines).toHaveBeenLastCalledWith({ from: 4, to: 4 })

    control.current?.clearSelection()
    expect(onLines).toHaveBeenLastCalledWith(null)
    expect(control.current?.selectedLines()).toEqual([])
  })

  it('a single word or a blank line is not a selected line', async () => {
    const onLines = vi.fn()
    const view = await mount({ onLines })
    const { doc } = view.state

    select(view, 0, 5)
    expect(host.querySelector('.jq-target-line')).toBeNull()
    select(view, doc.line(2).from, doc.line(3).from)

    expect(onLines).not.toHaveBeenCalled()
    expect(control.current?.selectedLines()).toEqual([])
  })

  // 2026-12-19: dragging from start to end used to clear the line marks (the painted lines, the lines in the Gemini
  // field).
  it('selecting everything is all lines', async () => {
    const onLines = vi.fn()
    const view = await mount({ onLines })

    select(view, 0, view.state.doc.length)
    expect(onLines).toHaveBeenLastCalledWith({ from: 1, to: 6 })
    expect(control.current?.selectedLines()).toEqual(CODE.split('\n'))
  })

  it('paints a blank line and everything too, with the whole line in one color', async () => {
    const view = await mount()
    const { doc } = view.state

    // The shape of clicking the number of a blank line: up to the very start of the next line. The one cell of the line
    // break does not show separately in the selection color.
    select(view, doc.line(2).from, doc.line(3).from)
    expect(texts('.jq-target-gutter')).toEqual(['2'])
    expect(host.querySelector('.cm-editor')?.classList.contains('jq-whole-lines')).toBe(true)

    select(view, 0, doc.length)
    expect(host.querySelectorAll('.jq-target-line')).toHaveLength(doc.lines)
    expect(texts('.jq-target-gutter')).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(host.querySelector('.cm-editor')?.classList.contains('jq-whole-lines')).toBe(true)
  })
})

describe('Fix on the line with the error', () => {
  const mark = { line: 4, column: null }

  it('appears only on the line with the error, calls the current onFix when clicked, and is locked while asking', async () => {
    const first = vi.fn()
    const latest = vi.fn()

    await mount({ mark, fix: { label: 'Fix', isDisabled: false, onFix: first } })
    await mount({ mark, fix: { label: 'Fix', isDisabled: false, onFix: latest } })

    const button = host.querySelector<HTMLButtonElement>('.jq-err-line .jq-fix')

    expect(button?.textContent).toBe('Fix')
    button?.click()
    expect(first).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)

    await mount({ mark, fix: { label: 'Fix', isDisabled: true, onFix: latest } })
    expect(host.querySelector<HTMLButtonElement>('.jq-fix')?.disabled).toBe(true)

    await mount({ mark, fix: null })
    expect(host.querySelector('.jq-fix')).toBeNull()
    expect(host.querySelector('.jq-err-line')).not.toBeNull()
  })
})
