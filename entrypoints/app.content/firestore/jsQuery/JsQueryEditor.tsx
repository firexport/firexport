import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
} from '@codemirror/autocomplete'
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands'
import { javascript, javascriptLanguage } from '@codemirror/lang-javascript'
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import {
  Compartment,
  EditorState,
  Facet,
  Prec,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import {
  Decoration,
  drawSelection,
  EditorView,
  GutterMarker,
  gutterLineClass,
  gutterWidgetClass,
  highlightActiveLine,
  keymap,
  lineNumbers,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { highlightTree, tags } from '@lezer/highlight'
import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

import { isUserGesture } from '../../ui/userGesture'
import type { JsCodeMarks } from './changes'
import type { JsCodeLines } from './gemini'

// The script editor (2026-12-16, stage 2). CodeMirror 6 with JS syntax colors, line numbers, autocompletion (`db`,
// `FieldValue`, SDK methods), and ⌘/Ctrl + Enter to run. It looks exactly like `.jq-code` of the chosen mockup. The
// colors come from `.jq-t-*` in style.scss, per console theme (dark, light).
//
// Error line: the line of a syntax error or a runtime exception gets a red background and a red line number. For a
// syntax error with a known column, the word at that position gets a wavy underline. The mark follows its characters
// when the text is edited, and the next run removes it.
//
// Stage 3 (2026-12-16): the Gemini field replaces the whole contents with the code of the answer
// (`JsQueryEditorControl.replace`, gemini.ts). It is the same as editing by hand, so ⌘/Ctrl + Z goes back to the
// earlier code (one undo step). The editor gets the focus. The error mark is removed, because this is different code.

// Fixing from the code (2026-12-17):
// - Changed lines: added lines have a green background, and removed lines are inserted at their place as red lines
//   (they are not text and can be neither selected nor edited). They move along with edits by hand. The caller removes
//   them (on run or undo). The editor scrolls to the first changed line and puts the cursor there; for new code that is
//   the top.
// - Selected lines: when one line is selected completely or the selection spans several lines, the caller is told about
//   those lines (`onLines`), and the Gemini field fixes only them. Selecting a single word does not count (so that a
//   word selected by double-click does not tie the next question to that line). Selecting only blank lines does not
//   count either (though they are painted). Selecting everything counts as selected lines (since 2026-12-19; dragging
//   from start to end used to clear the line marks). Clicking or dragging line numbers selects those lines. Clicking
//   the number of a blank line selects that line.
// - `Fix` (`fix`) is at the right end of the error line. It stays in view even when a long line is scrolled sideways.
// - The height goes up to half of the screen (420px), and beyond that the editor scrolls inside, so that the field and
//   the result stay in place.

/** What the caller does to the editor. false or null when there is no editor (it was unmounted). */
export type JsQueryEditorControl = {
  /** Replaces the whole contents, as one undo step. If there are line marks (`marks`), draws them and goes there. */
  replace: (code: string, marks: JsCodeMarks | null) => boolean
  /**
   * Goes back to the earlier code, as one undo step. Only the parts that differ are changed, so the scroll position
   * stays.
   */
  restore: (code: string) => void
  /** Only draws or removes the marks of changed lines. */
  showMarks: (marks: JsCodeMarks | null) => void
  /** The text of the selected lines. */
  selectedLines: () => string[]
  /** Clears the selection. */
  clearSelection: () => void
}

/** `Fix` on the error line. */
export type JsQueryErrorFix = { label: string; isDisabled: boolean; onFix: () => void }

/** The error mark: the line (from 1) and column (from 1, null when unknown) in the editor. */
export type JsQueryErrorMark = { line: number; column: number | null }

/** The commonly used ones among the names available right away (`CORE_NAMES` in scripts/jsquery/workerSource.ts). */
const GLOBALS: readonly Completion[] = [
  { label: 'db', type: 'variable' },
  { label: 'admin', type: 'namespace' },
  { label: 'getFirestore', type: 'function' },
  ...[
    'FieldValue',
    'FieldPath',
    'Filter',
    'AggregateField',
    'Timestamp',
    'GeoPoint',
    'VectorValue',
    'WriteBatch',
    'BulkWriter',
    'Transaction',
    'DocumentReference',
    'DocumentSnapshot',
    'QueryDocumentSnapshot',
    'CollectionReference',
    'CollectionGroup',
    'Query',
    'QuerySnapshot',
    'WriteResult',
    'GrpcStatus',
    'Pipelines',
    'MinKey',
    'MaxKey',
    'BsonObjectId',
    'BsonTimestamp',
    'Bytes',
    'Decimal128Value',
    'RegexValue',
    'Int32Value',
    'Buffer',
  ].map((label): Completion => ({ label, type: 'class' })),
  { label: 'execute', type: 'function' },
  { label: 'console', type: 'variable' },
  { label: 'require', type: 'function' },
  { label: 'process', type: 'variable' },
]

/**
 * SDK methods and properties to choose from after `.`. Which object it is on is unknown, so the common ones of the
 * Firestore Node SDK are all together here.
 */
const MEMBERS: readonly Completion[] = [
  ...[
    'collection',
    'doc',
    'collectionGroup',
    'listCollections',
    'listDocuments',
    'getAll',
    'batch',
    'bulkWriter',
    'runTransaction',
    'recursiveDelete',
    'pipeline',
    'get',
    'set',
    'update',
    'delete',
    'create',
    'add',
    'where',
    'orderBy',
    'limit',
    'limitToLast',
    'offset',
    'startAt',
    'startAfter',
    'endAt',
    'endBefore',
    'select',
    'count',
    'aggregate',
    'findNearest',
    'withConverter',
    'explain',
    'data',
    'forEach',
    'docChanges',
    'isEqual',
    'commit',
    'serverTimestamp',
    'increment',
    'arrayUnion',
    'arrayRemove',
    'vector',
    'now',
    'fromDate',
    'fromMillis',
    'toDate',
    'toMillis',
    'documentId',
    'and',
    'or',
    'sum',
    'average',
    'log',
    'info',
    'warn',
    'error',
    'debug',
  ].map((label): Completion => ({ label, type: 'method' })),
  ...[
    'id',
    'path',
    'parent',
    'ref',
    'docs',
    'size',
    'empty',
    'exists',
    'readTime',
    'createTime',
    'updateTime',
    'seconds',
    'nanoseconds',
    'firestore',
  ].map((label): Completion => ({ label, type: 'property' })),
]

/** Nothing is offered inside strings and comments. */
const QUIET_NODES = new Set(['String', 'TemplateString', 'LineComment', 'BlockComment', 'RegExp'])

function completeJsQuery(context: CompletionContext): CompletionResult | null {
  const node = syntaxTree(context.state).resolveInner(context.pos, -1)

  if (QUIET_NODES.has(node.name)) {
    return null
  }

  const member = context.matchBefore(/\.[\w$]*$/)

  if (member !== null) {
    return { from: member.from + 1, options: MEMBERS, validFor: /^[\w$]*$/ }
  }

  const word = context.matchBefore(/[\w$]+$/)

  if (word === null && !context.explicit) {
    return null
  }

  return { from: word?.from ?? context.pos, options: GLOBALS, validFor: /^[\w$]*$/ }
}

/** Word colors, `.t-*` of the chosen mockup. The colors themselves are `.jq-t-*` in style.scss (per theme). */
const highlight = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.self,
      tags.bool,
      tags.null,
      tags.atom,
    ],
    class: 'jq-t-kw',
  },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: 'jq-t-fn' },
  { tag: [tags.className, tags.typeName], class: 'jq-t-type' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: 'jq-t-str' },
  { tag: tags.number, class: 'jq-t-num' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: 'jq-t-com' },
])

const typeMark = Decoration.mark({ class: 'jq-t-type' })

/**
 * Gives names that start with a capital letter (`Timestamp`, `Date`, `Object`) the color of types. Looks only at
 * `VariableName` in the syntax tree (not at strings or comments).
 */
const typeNames = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = typeDecorations(view)
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = typeDecorations(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

function typeDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter(node) {
        if (node.name === 'VariableName' && /^[A-Z]/.test(view.state.doc.sliceString(node.from, node.from + 1))) {
          builder.add(node.from, node.to, typeMark)
        }
      },
    })
  }

  return builder.finish()
}

const setErrorMark = StateEffect.define<JsQueryErrorMark | null>()

const errorLine = Decoration.line({ class: 'jq-err-line' })
const squiggle = Decoration.mark({ class: 'jq-squiggle' })

/** The error line and wavy underline. They move along when the text is edited. */
const errorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes)

    for (const effect of transaction.effects) {
      if (effect.is(setErrorMark)) {
        next = errorDecorations(transaction.state, effect.value)
      }
    }

    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

function errorDecorations(state: EditorState, mark: JsQueryErrorMark | null): DecorationSet {
  if (mark === null || mark.line < 1 || mark.line > state.doc.lines) {
    return Decoration.none
  }

  const line = state.doc.line(mark.line)
  const ranges = [errorLine.range(line.from)]

  if (mark.column !== null && mark.column >= 1 && mark.column <= line.length + 1) {
    const from = line.from + mark.column - 1
    const to = from + tokenLength(line.text.slice(mark.column - 1))

    if (to > from) {
      ranges.push(squiggle.range(from, to))
    }
  }

  return Decoration.set(ranges, true)
}

/**
 * The length of the word starting at that position: a string up to its closing quote, a name up to its end, otherwise
 * one character.
 */
function tokenLength(rest: string): number {
  const quote = rest[0]

  if (quote === "'" || quote === '"' || quote === '`') {
    const close = rest.indexOf(quote, 1)

    return close === -1 ? rest.length : close + 1
  }

  return /^[\w$]+/.exec(rest)?.[0].length ?? (rest.length > 0 ? 1 : 0)
}

class ErrorGutterMarker extends GutterMarker {
  override elementClass = 'jq-err-gutter'
}

const errorGutterMarker = new ErrorGutterMarker()

/** Makes the number of the error line red. */
const errorGutter = gutterLineClass.compute([errorField], (state) => {
  const lines: number[] = []

  state.field(errorField).between(0, state.doc.length, (from, _to, decoration) => {
    if (decoration.spec.class === 'jq-err-line') {
      lines.push(from)
    }
  })

  return RangeSet.of(lines.map((from) => errorGutterMarker.range(from)))
})

// ── Changed lines ──────────────────────────────────────────────────────────────

const setMarks = StateEffect.define<JsCodeMarks | null>()
const addedLine = Decoration.line({ class: 'jq-add-line' })

/** One removed line. It is an inserted block, not text of the editor. The word colors are the same as in the editor. */
class RemovedLine extends WidgetType {
  constructor(readonly text: string) {
    super()
  }

  override eq(other: RemovedLine): boolean {
    return other.text === this.text
  }

  override toDOM(): HTMLElement {
    const line = document.createElement('div')
    const code = document.createElement('span')
    const indent = this.text.length - this.text.trimStart().length
    // The indentation is not struck through.
    let at = indent
    const plain = (to: number) => {
      if (to > at) {
        code.append(this.text.slice(at, to))
      }
    }

    line.className = 'jq-del-line'
    line.append(this.text.slice(0, indent), code)
    line.setAttribute('aria-hidden', 'true')
    highlightTree(javascriptLanguage.parser.parse(this.text), highlight, (from, to, classes) => {
      const token = document.createElement('span')

      plain(from)
      token.className = classes
      token.textContent = this.text.slice(from, to)
      code.append(token)
      at = to
    })
    plain(this.text.length)

    return line
  }

  override get estimatedHeight(): number {
    return 20
  }
}

const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes)

    for (const effect of transaction.effects) {
      if (effect.is(setMarks)) {
        next = markDecorations(transaction.state, effect.value)
      }
    }

    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

function markDecorations(state: EditorState, marks: JsCodeMarks | null): DecorationSet {
  if (marks === null) {
    return Decoration.none
  }

  const { doc } = state

  return Decoration.set(
    [
      ...marks.added
        .filter((line) => line >= 1 && line <= doc.lines)
        .map((line) => addedLine.range(doc.line(line).from)),
      ...marks.removed.map(({ line, text }) => {
        const isEnd = line > doc.lines

        return Decoration.widget({ widget: new RemovedLine(text), block: true, side: isEnd ? 1 : -1 }).range(
          isEnd ? doc.length : doc.line(Math.max(1, line)).from,
        )
      }),
    ],
    true,
  )
}

class ClassMarker extends GutterMarker {
  override elementClass: string

  constructor(name: string) {
    super()
    this.elementClass = name
  }
}

const addedGutterMarker = new ClassMarker('jq-add-gutter')
const removedGutterMarker = new ClassMarker('jq-del-gutter')

/** The number cell of a changed line has the same background, so that it looks like one row. */
const marksGutter: Extension = [
  gutterLineClass.compute([marksField], (state) => {
    const lines: number[] = []

    state.field(marksField).between(0, state.doc.length, (from, _to, decoration) => {
      if (decoration.spec.class === 'jq-add-line') {
        lines.push(from)
      }
    })

    return RangeSet.of(lines.map((from) => addedGutterMarker.range(from)))
  }),
  gutterWidgetClass.of((_view, widget) => (widget instanceof RemovedLine ? removedGutterMarker : null)),
]

/** The first changed position: the end of the added line, or the place itself when lines were only removed. */
function firstChange(doc: EditorState['doc'], marks: JsCodeMarks): number {
  const added = marks.added[0] ?? Number.POSITIVE_INFINITY
  const removed = marks.removed[0]?.line ?? Number.POSITIVE_INFINITY
  const line = Math.min(added, removed)

  return line > doc.lines ? doc.length : line === added ? doc.line(line).to : doc.line(line).from
}

// ── Selected lines ─────────────────────────────────────────────────────────────

const targetLine = Decoration.line({ class: 'jq-target-line' })
const targetGutterMarker = new ClassMarker('jq-target-gutter')

/**
 * The lines covered by the selection, when one line is selected completely or it spans several lines. A single word
 * does not count. These are the lines to paint (blank lines are painted too).
 */
function selectedLinesOf(state: EditorState): JsCodeLines | null {
  const { from, to, empty } = state.selection.main

  if (empty) {
    return null
  }

  const { doc } = state
  const first = doc.lineAt(from)
  const end = doc.lineAt(to)
  // A selection up to the very start of the next line goes only as far as the line before it (selecting a whole line
  // does this).
  const last = end.number > first.number && to === end.from ? doc.line(end.number - 1) : end

  if (first.number === last.number && doc.sliceString(from, Math.min(to, last.to)).trim() !== first.text.trim()) {
    return null
  }

  return { from: first.number, to: last.number }
}

/** The selected lines that count as lines to fix. Selecting only blank lines does not count (header comment). */
export function targetLinesOf(state: EditorState): JsCodeLines | null {
  const lines = selectedLinesOf(state)

  if (lines === null) {
    return null
  }

  const { doc } = state
  const isBlank = doc.sliceString(doc.line(lines.from).from, doc.line(lines.to).to).trim() === ''

  return isBlank ? null : lines
}

function eachTargetLine<T>(state: EditorState, make: (from: number) => T): T[] {
  const lines = selectedLinesOf(state)

  return lines === null
    ? []
    : Array.from({ length: lines.to - lines.from + 1 }, (_, index) => make(state.doc.line(lines.from + index).from))
}

/**
 * Whether the selection covers the lines exactly. If so, the selection color is not overlaid (the whole line has one
 * color).
 */
function isWholeLines(state: EditorState): boolean {
  const { from, to } = state.selection.main
  const lines = selectedLinesOf(state)

  if (lines === null) {
    return false
  }

  // A selection up to the very start of the next line is exact too (clicking the number of a blank line does this).
  const end = state.doc.line(lines.to).to

  return state.doc.line(lines.from).from === from && (to === end || to === end + 1)
}

/**
 * Clicking a line number selects that line, dragging extends to where it goes, and Shift extends from the line selected
 * before.
 */
function selectLinesFrom(view: EditorView, from: number, event: MouseEvent): void {
  const { doc, selection } = view.state
  const first = doc.lineAt(event.shiftKey ? selection.main.anchor : from)
  const select = (position: number) => {
    const line = view.state.doc.lineAt(position)
    const isDown = line.from >= first.from
    const anchor = isDown ? first.from : first.to
    const head = isDown ? line.to : line.from
    // A single blank line stays empty even when selected to its end, so this selects up to the very start of the next
    // line (the selected line is still that line).
    const isEmptyLine = anchor === head && line.number < view.state.doc.lines

    view.dispatch({
      selection: { anchor, head: isEmptyLine ? line.to + 1 : head },
      userEvent: 'select.pointer',
    })
  }
  const onMove = (move: MouseEvent) => {
    if (move.buttons === 0 || view.state.doc !== doc) {
      stop()
      return
    }

    select(view.lineBlockAtHeight(move.clientY - view.documentTop).from)
  }
  const stop = () => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', stop)
  }

  select(from)
  view.focus()
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', stop)
}

const targetLines: Extension = [
  EditorView.editorAttributes.compute(['selection', 'doc'], (state): { [name: string]: string } =>
    isWholeLines(state) ? { class: 'jq-whole-lines' } : {},
  ),
  EditorView.decorations.compute(['selection', 'doc'], (state) =>
    Decoration.set(eachTargetLine(state, (from) => targetLine.range(from))),
  ),
  gutterLineClass.compute(['selection', 'doc'], (state) =>
    RangeSet.of(eachTargetLine(state, (from) => targetGutterMarker.range(from))),
  ),
]

// ── Fix on the error line ──────────────────────────────────────────────────────

const errorFix = Facet.define<JsQueryErrorFix | null, JsQueryErrorFix | null>({
  combine: (values) => values[0] ?? null,
})

/**
 * The Gemini star (the same shape as GeminiSparkIcon in ui/icons.tsx). React does not draw the button inserted into the
 * editor.
 */
const SPARK_PATH = 'M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z'

class FixButton extends WidgetType {
  constructor(readonly fix: JsQueryErrorFix) {
    super()
  }

  override eq(other: FixButton): boolean {
    return other.fix.label === this.fix.label && other.fix.isDisabled === this.fix.isDisabled
  }

  override toDOM(view: EditorView): HTMLElement {
    // Only a spot of zero width is placed in the text flow (so that CodeMirror, which measures cursor and click
    // positions, does not take the button for text). The button sits at the right end of a cell laid over the line.
    const at = document.createElement('span')
    const track = document.createElement('span')
    const button = document.createElement('button')

    at.className = 'jq-fix-at'
    track.className = 'jq-fix-track'
    button.type = 'button'
    button.className = 'jq-fix'
    button.disabled = this.fix.isDisabled
    button.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24"><defs><linearGradient id="jq-fix-spark" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#4285f4"/><stop offset="0.5" stop-color="#9b72cb"/><stop offset="1" stop-color="#d96570"/>' +
      `</linearGradient></defs><path fill="url(#jq-fix-spark)" d="${SPARK_PATH}"/></svg>`
    button.append(this.fix.label)
    // Does not move the cursor, because what was pressed is not text.
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', (event) => {
      if (isUserGesture(event)) {
        view.state.facet(errorFix)?.onFix()
      }
    })
    track.append(button)
    at.append(track)

    return at
  }

  override ignoreEvent(): boolean {
    return true
  }
}

const fixLine = Decoration.line({ class: 'jq-fix-line' })
const fixGutterMarker = new ClassMarker('jq-fix-gutter')

/** The start of the line where `Fix` goes, or null if there is none. */
function fixLineOf(state: EditorState): number | null {
  let line: number | null = null

  if (state.facet(errorFix) !== null) {
    state.field(errorField).between(0, state.doc.length, (from, _to, decoration) => {
      if (decoration.spec.class === 'jq-err-line') {
        line = from
      }
    })
  }

  return line
}

const errorFixButton: Extension = [
  EditorView.decorations.compute([errorField, errorFix], (state) => {
    const fix = state.facet(errorFix)
    const line = fixLineOf(state)

    return fix === null || line === null
      ? Decoration.none
      : Decoration.set([fixLine.range(line), Decoration.widget({ widget: new FixButton(fix), side: -1 }).range(line)])
  }),
  gutterLineClass.compute([errorField, errorFix], (state) => {
    const line = fixLineOf(state)

    return line === null ? RangeSet.empty : RangeSet.of([fixGutterMarker.range(line)])
  }),
]

/**
 * The theme. Sizes and spacing are exactly those of the mockup. The colors come from style.scss (which overrides
 * CodeMirror's default colors).
 */
const layout = EditorView.theme({
  '&': {
    minHeight: '236px',
    maxHeight: 'max(236px, min(420px, 50vh))',
    backgroundColor: 'transparent',
    fontSize: '13px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: "'Roboto Mono', Menlo, Consolas, monospace", lineHeight: '20px', overflow: 'auto' },
  '.cm-content': { padding: '12px 0 18px', minHeight: '236px' },
  '.cm-line': { padding: '0 16px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '52px', padding: '0 14px 0 0', textAlign: 'right' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: "'Roboto Mono', Menlo, Consolas, monospace" },
})

export type JsQueryEditorProps = {
  /**
   * The initial contents. The editor is not rewritten when this changes: when the database changes, the caller creates
   * a new editor through `key`.
   */
  initialCode: string
  onChange: (code: string) => void
  /** ⌘/Ctrl + Enter. Called only for real user input. */
  onRun: () => void
  mark: JsQueryErrorMark | null
  /** The `Fix` to show on the error line, or null if there is none. */
  fix?: JsQueryErrorFix | null
  /** The selected lines changed (null if there are none). */
  onLines?: (lines: JsCodeLines | null) => void
  /** Attaches `replace` on mount and goes back to null on unmount. */
  controlRef?: RefObject<JsQueryEditorControl | null>
}

export function JsQueryEditor({
  initialCode,
  onChange,
  onRun,
  mark,
  fix = null,
  onLines,
  controlRef,
}: JsQueryEditorProps) {
  const parentRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onRunRef = useRef(onRun)

  const onLinesRef = useRef(onLines)
  const fixRef = useRef(fix)
  const fixSlotRef = useRef(new Compartment())

  onChangeRef.current = onChange
  onRunRef.current = onRun
  onLinesRef.current = onLines
  fixRef.current = fix

  // Created once with the initial contents (header comment). The editor holds the changed contents.
  useEffect(() => {
    const parent = parentRef.current

    if (parent === null) {
      return
    }

    const extensions: Extension[] = [
      lineNumbers({
        domEventHandlers: {
          mousedown(view, block, event) {
            if ((event as MouseEvent).button !== 0) {
              return false
            }

            event.preventDefault()
            selectLinesFrom(view, block.from, event as MouseEvent)

            return true
          },
        },
      }),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      javascript(),
      javascriptLanguage.data.of({ autocomplete: completeJsQuery }),
      autocompletion({ icons: false }),
      syntaxHighlighting(highlight),
      typeNames,
      errorField,
      errorGutter,
      marksField,
      marksGutter,
      targetLines,
      fixSlotRef.current.of(errorFix.of(fixOf(fixRef))),
      errorFixButton,
      layout,
      EditorView.contentAttributes.of({ 'aria-label': 'JavaScript', spellcheck: 'false' }),
      Prec.highest(
        EditorView.domEventHandlers({
          keydown(event, view) {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
              return false
            }

            event.preventDefault()

            if (isUserGesture(event)) {
              // Focus stays in the editor, so the open autocompletion list is closed here (running with the button
              // closes it when the focus leaves).
              closeCompletion(view)
              onRunRef.current()
            }

            return true
          },
        }),
      ),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onChangeRef.current(update.state.doc.toString())
        }

        if (update.docChanged || update.selectionSet) {
          const lines = targetLinesOf(update.state)
          const before = targetLinesOf(update.startState)

          if (lines?.from !== before?.from || lines?.to !== before?.to) {
            onLinesRef.current?.(lines)
          }
        }
      }),
    ]

    const view = new EditorView({
      parent,
      root: parent.getRootNode() as ShadowRoot | Document,
      state: EditorState.create({ doc: initialCode, extensions }),
    })

    viewRef.current = view

    const control: JsQueryEditorControl = {
      replace(code, marks) {
        if (viewRef.current !== view) {
          return false
        }

        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: code },
          annotations: isolateHistory.of('full'),
          userEvent: 'input.replace',
        })

        // Line marks and the position are determined on the text after the change.
        const { doc } = view.state
        const at = marks === null ? doc.length : firstChange(doc, marks)

        view.dispatch({
          selection: { anchor: at },
          effects: [setErrorMark.of(null), setMarks.of(marks)],
        })
        view.focus()
        // Scrolls only inside the editor. CodeMirror's scrollIntoView would push the console's page too.
        view.requestMeasure({
          key: 'jq-first-change',
          read: () => {
            const line = view.lineBlockAt(at)

            return marks === null ? 0 : line.top - (view.scrollDOM.clientHeight - line.height) / 2
          },
          write: (top) => {
            view.scrollDOM.scrollTop = top
            view.scrollDOM.scrollLeft = 0
          },
        })

        return true
      },
      restore(code) {
        if (viewRef.current !== view) {
          return
        }

        const now = view.state.doc.toString()
        let from = 0
        let tail = 0

        while (from < now.length && from < code.length && now[from] === code[from]) {
          from += 1
        }

        while (
          tail < now.length - from &&
          tail < code.length - from &&
          now[now.length - 1 - tail] === code[code.length - 1 - tail]
        ) {
          tail += 1
        }

        view.dispatch({
          changes: { from, to: now.length - tail, insert: code.slice(from, code.length - tail) },
          selection: { anchor: from },
          effects: setMarks.of(null),
          annotations: isolateHistory.of('full'),
          scrollIntoView: true,
          userEvent: 'input.replace',
        })
        view.focus()
      },
      showMarks(marks) {
        if (viewRef.current === view) {
          view.dispatch({ effects: setMarks.of(marks) })
        }
      },
      selectedLines() {
        const lines = viewRef.current === view ? targetLinesOf(view.state) : null

        return lines === null
          ? []
          : Array.from(
              { length: lines.to - lines.from + 1 },
              (_, index) => view.state.doc.line(lines.from + index).text,
            )
      },
      clearSelection() {
        if (viewRef.current === view) {
          view.dispatch({ selection: { anchor: view.state.selection.main.head } })
        }
      },
    }

    if (controlRef) {
      controlRef.current = control
    }

    return () => {
      view.destroy()
      viewRef.current = null

      if (controlRef?.current === control) {
        controlRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setErrorMark.of(mark) })
  }, [mark])

  const fixLabel = fix?.label ?? null
  const isFixDisabled = fix?.isDisabled ?? false

  useEffect(() => {
    viewRef.current?.dispatch({ effects: fixSlotRef.current.reconfigure(errorFix.of(fixOf(fixRef))) })
  }, [fixLabel, isFixDisabled])

  return <div className="jq-code" ref={parentRef} />
}

/** The current `fix`. A press calls the one of that moment (the editor is not recreated). */
function fixOf(ref: RefObject<JsQueryErrorFix | null>): JsQueryErrorFix | null {
  const fix = ref.current

  return fix === null ? null : { label: fix.label, isDisabled: fix.isDisabled, onFix: () => ref.current?.onFix() }
}
