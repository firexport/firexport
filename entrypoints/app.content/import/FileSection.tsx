import { useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { isUserGesture } from '../ui/userGesture'
import { ErrorRow } from './ErrorRow'
import { MAX_IMPORT_FILE_BYTES } from './parse'
import type { ImportParseProblem } from './parse'
import type { ImportSource } from './source'

// The data section of the import dialogs (2026-10-12): the two ways to take what is imported, the one-line summary that
// the surface draws, and the reason when it could not be read. Both surfaces use it. The surface does the reading (size
// check → text → parse, import/source.ts). This **only passes on the one thing the user handed over**.
//
// - **File** (the initial way): a choose button inside the drop area, and a hidden file input. A file can also be
//   dropped on that area.
// - **Text** (2026-10-13): paste CSV, a JSON array, a JSON map or JSON Lines into the field and press "Read". There is
//   no name, so the format is decided by the content (source.ts). The limit is the same as for a file (counted in
//   bytes).
//
// **Only what a person handed over is accepted** (2026-10-12). If the `change` of the file input, the drop (`drop`) or
// the press on "Read" does not pass `isUserGesture` (an event the page script fired after `input.files = …`, a
// synthetic `drop`, `click()`), nothing happens. The surface **reads what was handed over once, at that moment, and
// keeps it as state**. It does not read `input.files` again later (this prevents a swap).
//
// **Drag and drop was brought back on 2026-10-13, by design.** The reason the first review (2026-10-12) removed it is
// still true: drag events are composed, so they pass the closed shadow and reach the page, and while `drop` is being
// dispatched anyone on that path can read `dataTransfer.files`. If the console page puts a capture listener on
// `window`, it reads the whole file before our handler does (measured in headless Chrome). `isTrusted` cannot stop
// this, because what leaks is the user's real drop. **That risk was accepted**: a dropped file can be visible to the
// console page. Pasting has the same property: the `paste` event is composed too, so a capture listener of the page can
// read `clipboardData`, and typed characters are visible through `keydown` and `input` (they are only retargeted to the
// host). Only choosing a file does not have this property: `change` is not composed, and `input`, which is composed, is
// retargeted to the host and gives no access to the `<input>` in the closed root.
//
// Outside the drop area (elsewhere in the dialog) no drop happens: the dialog (ImportDialog.tsx) prevents `dragover`
// and sets `dropEffect` to none. Otherwise the browser would open the dropped file, and the console tab would navigate
// away to it. The drop area does not let its own `dragover` bubble up, so that handling does not apply to it.

/**
 * Why the file could not be read: the parser's reasons (parse.ts) and two more (`read`: reading threw; `no_rows`: it
 * was read but has no rows).
 */
export type FileProblem = ImportParseProblem | { code: 'read' } | { code: 'no_rows' }

/** `accept`: the four formats of our export (CSV, JSON array, JSON map, JSON Lines) and TSV. */
export const IMPORT_FILE_ACCEPT = '.csv,.tsv,.json,.jsonl,.ndjson,text/csv,application/json'

/** Which way the data is taken. It starts with the file. */
type SourceMode = 'file' | 'text'

export function FileSection({
  step,
  disabled,
  isReading,
  summary,
  problem,
  onSource,
}: {
  step: number
  /** Locked once sending has started. */
  disabled: boolean
  /** While the surface is reading: the button text changes and the section is locked. */
  isReading: boolean
  /** The one-line summary of what was read (name, format, count), drawn by the surface. null when there is none. */
  summary: ReactNode
  /**
   * The text of why it could not be read, made by the surface with `fileProblemText` (or with its own wording). null
   * when there is none.
   */
  problem: string | null
  /**
   * The one thing the user handed over (a chosen or dropped file, or the text pasted before pressing "Read"). The
   * surface reads it.
   */
  onSource: (source: ImportSource) => void
}) {
  const t = useMessages()
  const texts = t.importDialog
  const inputRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<SourceMode>('file')
  const [isDragging, setIsDragging] = useState(false)
  // INFO: The text field does not keep its value in React state (it is uncontrolled). With several MB pasted, putting
  // the value into state and rendering again on every key took 2 seconds per character (measured 2026-10-13, 3.7MB).
  // Only whether "Read" is enabled is kept in state, and the value is read from the field at the moment of the press.
  const textRef = useRef<HTMLTextAreaElement>(null)
  const [hasText, setHasText] = useState(false)
  const isLocked = disabled || isReading

  const take = (files: FileList | ArrayLike<File> | null) => {
    const file = files?.[0]

    if (file && !isLocked) {
      onSource({ kind: 'file', file })
    }

    // Cleared so that `change` fires even when the same file is chosen again. The chosen file has already been handed
    // to the surface, and this input is not read again.
    if (inputRef.current) {
      inputRef.current.value = ''
    }
  }

  return (
    <section className="import-section" aria-labelledby="import-file">
      <h3 id="import-file" className="import-section-title">
        <span className="import-step">{step}</span>
        {texts.dataTitle}
      </h3>

      <div className="import-source-switch" role="group" aria-label={texts.dataTitle}>
        {(['file', 'text'] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={mode === value ? 'active' : undefined}
            aria-pressed={mode === value}
            disabled={isLocked}
            onClick={() => {
              setMode(value)
            }}
          >
            {value === 'file' ? texts.sourceFile : texts.sourceText}
          </button>
        ))}
      </div>

      {/* The two ways are only hidden, so that the pasted text survives switching between them (the text field does
          not keep its value in state). */}
      {
        // biome-ignore lint/a11y/noStaticElementInteractions: drag and drop is a secondary way; the button that chooses a file does the same thing.
        <div
          hidden={mode !== 'file'}
          className={`import-drop${isDragging ? ' dragging' : ''}`}
          onDragOver={(event) => {
            if (isLocked) {
              // When locked, do not accept it. Let it bubble up to the dialog's handling (which turns dropping off).
              return
            }

            // Only this area accepts a drop. The event does not bubble up, so that the dialog's `dragover` does not set
            // `dropEffect` back to none.
            event.preventDefault()
            event.stopPropagation()

            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = 'copy'
            }

            setIsDragging(true)
          }}
          onDragLeave={(event) => {
            // This also fires when moving between the children inside the area. Turn it off only when leaving the area.
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setIsDragging(false)
            }
          }}
          onDrop={(event) => {
            // Keep the browser from opening the file (if it did, the console tab would navigate away to it). There is
            // also no need for this to reach the dialog's `drop` handling.
            event.preventDefault()
            event.stopPropagation()
            setIsDragging(false)

            if (isUserGesture(event) && !isLocked) {
              take(event.dataTransfer?.files ?? null)
            }
          }}
        >
          <input
            ref={inputRef}
            className="import-file-input"
            type="file"
            accept={IMPORT_FILE_ACCEPT}
            disabled={isLocked}
            onChange={(event) => {
              if (isUserGesture(event)) {
                take(event.target.files)
              }
            }}
          />
          <button
            type="button"
            className="secondary"
            disabled={isLocked}
            onClick={(event) => {
              if (isUserGesture(event)) {
                inputRef.current?.click()
              }
            }}
          >
            {isReading ? texts.reading : texts.chooseFile}
          </button>
          <span className="note">{texts.dropHint}</span>
        </div>
      }
      <div hidden={mode !== 'text'} className="import-paste">
        <textarea
          ref={textRef}
          className="import-paste-text"
          aria-label={texts.pasteLabel}
          spellCheck={false}
          autoComplete="off"
          disabled={isLocked}
          onChange={(event) => {
            // INFO: A check that stops at the first non-whitespace character. It does not trim the whole field.
            setHasText(/\S/.test(event.target.value))
          }}
        />
        <div className="import-paste-actions">
          <button
            type="button"
            className="secondary"
            disabled={isLocked || !hasText}
            onClick={(event) => {
              // The value of the field is the one at this moment. The shadow is closed, so the page cannot find the
              // field and change it, and the press must come from a person.
              const text = textRef.current?.value ?? ''

              if (isUserGesture(event) && !isLocked && /\S/.test(text)) {
                onSource({ kind: 'text', text })
              }
            }}
          >
            {isReading ? texts.reading : texts.readText}
          </button>
          <span className="note">{texts.pasteHint}</span>
        </div>
      </div>

      {summary}
      {problem !== null ? <ErrorRow text={problem} /> : null}
    </section>
  )
}

/** The text of why it could not be read, with the wording both surfaces share (`importDialog.fileErrors`). */
export function fileProblemText(t: ReturnType<typeof useMessages>, problem: FileProblem): string {
  const texts = t.importDialog.fileErrors

  switch (problem.code) {
    case 'read':
      return texts.read
    case 'no_rows':
      return texts.noRows
    case 'empty':
      return texts.empty
    case 'too_large':
      return texts.tooLarge(MAX_IMPORT_FILE_BYTES / 1024 / 1024)
    case 'json':
      return texts.json
    case 'json_shape':
      return texts.jsonShape
    case 'json_row':
      return texts.jsonRow(problem.at)
    case 'jsonl_line':
      return texts.jsonlLine(problem.at)
    case 'csv_unterminated':
      return texts.csvUnterminated
    case 'csv_header_empty':
      return texts.csvHeaderEmpty(problem.at)
    case 'csv_header_duplicate':
      return texts.csvHeaderDuplicate(problem.column)
    case 'csv_row_width':
      return texts.csvRowWidth(problem.at)
  }
}
