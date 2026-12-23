import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { isComposing } from '../../ui/dialog'
import { ArrowUpIcon, CloseIcon, GeminiSparkIcon, StopIcon } from '../../ui/icons'
import { JS_GEMINI_TEXT_MAX, setJsGeminiText, stopJsGemini, useJsGemini } from './gemini'
import type { JsCodeLines, JsGeminiFailure, JsGeminiWait } from './gemini'

// The **Gemini field** inside the editor card, right below the code (2026-12-16, stage 3; header comment of gemini.ts).
// The same shape as "Query in plain words" (quickQuery/QuickQuestion.tsx): one filled pill with the Gemini star, a
// field and a round button. The placeholder is `What should it do?`. The button is dim when the field is empty and blue
// once something is written (↑, the same as Enter). While asking, the field is dimmed and locked and the button becomes
// ■ (with a spinning border, `Stop`). The one line below the field is the state while asking (the same texts as in
// "Query in plain words") or the reason when it failed. There is no explanatory text. After a failure the field gets
// the focus, so that the words can be edited and asked again.
//
// Stage 4 (2026-12-16): the Scan button is to the right of the field (`aside`, JsQueryScan.tsx). During the light scan
// before asking, the line below the field is `Reading structure…`. When Scan failed (`scanError`, `Permission denied`),
// that reason is also the one line below the field. The lines while asking and after a failed question take precedence.
//
// Fixing from the code (2026-12-17; header comment of gemini.ts): the field that used to stand separately at the top
// moved into the editor card, between the code and the result. Selecting lines in the editor puts `Lines 5–6` before
// the field, and only those lines are fixed. × clears the selection. While asking, the lines asked about stay and there
// is no ×.

export function JsQueryGemini({
  onAsk,
  lines = null,
  onClearLines,
  aside = null,
  scanError = null,
}: {
  onAsk: (text: string) => void
  /** The lines selected in the editor. */
  lines?: JsCodeLines | null
  onClearLines?: () => void
  aside?: ReactNode
  scanError?: string | null
}) {
  const t = useMessages()
  const gemini = useJsGemini()
  const inputRef = useRef<HTMLInputElement>(null)
  const isAsking = gemini.status === 'asking'
  const isReady = gemini.text.trim() !== ''
  const failure = gemini.status === 'failed' ? gemini.failure : null
  const line = isAsking ? waitText(t, gemini.wait) : failure !== null ? failureText(t, failure) : scanError
  // An answer that there is nothing to fix and an answer without changed lines are not errors.
  const isError = !isAsking && line !== null && failure !== 'declined' && failure !== 'same_code'
  const target = isAsking ? gemini.lines : lines

  useEffect(() => {
    if (failure !== null) {
      inputRef.current?.focus({ preventScroll: true })
    }
  }, [failure])

  const submit = () => {
    if (!isAsking && isReady) {
      onAsk(gemini.text)
    }
  }

  const pill = (
    <div className={`jq-ask${isAsking ? ' asking' : ''}`}>
      <span className="icon jq-spark">
        <GeminiSparkIcon />
      </span>
      {target === null ? null : (
        <span className="jq-lines">
          {t.jsQuery.gemini.lines(target.from, target.to)}
          {isAsking ? null : (
            <button
              type="button"
              aria-label={t.jsQuery.gemini.clearLines}
              title={t.jsQuery.gemini.clearLines}
              onClick={() => {
                onClearLines?.()
                inputRef.current?.focus({ preventScroll: true })
              }}
            >
              <CloseIcon />
            </button>
          )}
        </span>
      )}
      <input
        ref={inputRef}
        type="text"
        value={gemini.text}
        placeholder={t.jsQuery.gemini.placeholder}
        aria-label={t.jsQuery.gemini.placeholder}
        readOnly={isAsking}
        maxLength={JS_GEMINI_TEXT_MAX}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setJsGeminiText(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isComposing(event)) {
            event.preventDefault()
            submit()
          }
        }}
      />
      {isAsking ? (
        <button
          type="button"
          className="jq-send stop"
          aria-label={t.quickQuery.questionStop}
          title={t.quickQuery.questionStop}
          onClick={() => {
            stopJsGemini()
          }}
        >
          <span className="ring" aria-hidden="true" />
          <span className="icon">
            <StopIcon />
          </span>
        </button>
      ) : (
        <button
          type="button"
          className={`jq-send${isReady ? ' ready' : ''}`}
          aria-label={t.quickQuery.questionSend}
          title={t.quickQuery.questionSend}
          disabled={!isReady}
          onClick={submit}
        >
          <span className="icon">
            <ArrowUpIcon />
          </span>
        </button>
      )}
    </div>
  )

  return (
    <div className="jq-askwrap">
      {aside === null ? (
        pill
      ) : (
        <div className="jq-askrow">
          {pill}
          {aside}
        </div>
      )}
      {line === null ? null : (
        <p className={`jq-ask-line${isError ? ' err' : ''}`} role={isError ? 'alert' : 'status'}>
          {line}
        </p>
      )}
    </div>
  )
}

function waitText(t: Messages, wait: JsGeminiWait): string {
  switch (wait) {
    case 'structure':
      return t.jsQuery.gemini.structure
    case 'setup':
      return t.quickQuery.geminiSetup
    case 'no_permission':
      return t.quickQuery.geminiNoPermission
    default:
      return t.quickQuery.geminiWaiting
  }
}

function failureText(t: Messages, failure: JsGeminiFailure): string {
  switch (failure) {
    case 'no_code':
      return t.jsQuery.gemini.failed
    case 'declined':
      return t.jsQuery.gemini.declined
    case 'same_code':
      return t.jsQuery.gemini.same
    case 'too_long':
      return t.jsQuery.gemini.tooLong
    default:
      return t.quickQuery.geminiFailed
  }
}
