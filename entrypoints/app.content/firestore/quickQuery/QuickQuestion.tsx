import { useEffect, useRef } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { isComposing } from '../../ui/dialog'
import { ArrowUpIcon, GeminiSparkIcon, StopIcon } from '../../ui/icons'
import { NewsKindTag } from '../../ui/NewsKindTag'
import { useNewsSpot } from '../../ui/NewsMark'
import { failureText } from './AskForm'
import { setQuestionText, stopQuestion, useQuestion } from './questionStore'
import type { QuestionFailure, QuestionPlace, QuestionWait } from './questionStore'

// **The natural language field** above the quick query list (2026-12-11, see the header comments of question.ts and
// questionStore.ts), shared by the row in the filter card of Panel view and by the box of the query builder and the
// editor. One filled pill holds the Gemini star, the field and a round button. The button is dim when the field is
// empty and turns blue when something is typed (↑, same as Enter). While asking, the field is dimmed and locked and the
// button becomes ■ (with a spinning border); clicking it stops the asking. The line below the field is the state while
// asking (waiting for the answer, Gemini has to be turned on, no permission) and the reason after a failure. There is
// no explanatory text.
//
// The text and state of the field are one per tab (questionStore.ts: there is also only one question at a time). The
// reason for a failure appears only in the place that asked (`place`). After a failure (that place is still open or
// opens again), focus goes to the field, so that the user can fix the wording and ask again.
//
// While this field is new (2026-12-13, ui/NewsMark.tsx; `quick-question` in utils/news.ts), `New` appears in front of
// the button. It goes away after asking once.

export function QuickQuestion({
  place,
  onAsk,
  tabIndex,
}: {
  place: QuestionPlace
  /** Asks with the text of the field (leading and trailing spaces as they are). Not called when it is empty. */
  onAsk: (text: string) => void
  /** -1 while the box is closed (same as the other fields of QuickQueryButton.tsx). */
  tabIndex?: number
}) {
  const t = useMessages()
  const texts = t.quickQuery
  const question = useQuestion()
  const inputRef = useRef<HTMLInputElement>(null)
  const isAsking = question.status === 'asking'
  const isReady = question.text.trim() !== ''
  const failure = question.status === 'failed' && question.reopen.place === place ? question.failure : null
  const line = isAsking ? waitText(texts, question.wait) : failure === null ? null : failureLine(t, failure)
  const reopenSerial = question.reopen.serial
  const hasFailure = failure !== null

  // It failed: focus goes to the field. A box that was closed opens after this render, so this is put off by one tick.
  useEffect(() => {
    if (!hasFailure || reopenSerial === 0) {
      return
    }

    const timer = setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true })
    }, 0)

    return () => {
      clearTimeout(timer)
    }
  }, [hasFailure, reopenSerial])

  const newsSpot = useNewsSpot('quick-question')

  const submit = () => {
    if (!isAsking && isReady) {
      newsSpot.use()
      onAsk(question.text)
    }
  }

  return (
    <div className="quick-question">
      <div className={`quick-question-box${isAsking ? ' asking' : ''}`}>
        <span className="spark">
          <GeminiSparkIcon />
        </span>
        <input
          ref={inputRef}
          type="text"
          value={question.text}
          placeholder={texts.questionPlaceholder}
          aria-label={texts.questionPlaceholder}
          readOnly={isAsking}
          spellCheck={false}
          autoComplete="off"
          tabIndex={tabIndex}
          onChange={(event) => {
            setQuestionText(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isComposing(event)) {
              event.preventDefault()
              submit()
            }
          }}
        />
        {newsSpot.hasTag && !isAsking ? <NewsKindTag kind="feature" /> : null}
        {isAsking ? (
          <button
            type="button"
            className="quick-question-send stop"
            aria-label={texts.questionStop}
            title={texts.questionStop}
            tabIndex={tabIndex}
            onClick={() => {
              stopQuestion()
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
            className={`quick-question-send${isReady ? ' ready' : ''}`}
            aria-label={texts.questionSend}
            title={texts.questionSend}
            disabled={!isReady}
            tabIndex={tabIndex}
            onClick={submit}
          >
            <span className="icon">
              <ArrowUpIcon />
            </span>
          </button>
        )}
      </div>
      {line === null ? null : (
        <p className={`quick-question-line ${isAsking ? 'waiting' : 'error'}`} role={isAsking ? 'status' : 'alert'}>
          {line}
        </p>
      )}
    </div>
  )
}

function waitText(texts: Messages['quickQuery'], wait: QuestionWait): string {
  switch (wait) {
    case 'setup':
      return texts.geminiSetup
    case 'no_permission':
      return texts.geminiNoPermission
    default:
      return texts.geminiWaiting
  }
}

function failureLine(t: Messages, failure: QuestionFailure): string {
  switch (failure.kind) {
    case 'gemini':
      return t.quickQuery.geminiFailed
    case 'no_query':
      return t.quickQuery.questionFailed
    case 'block':
      return t.quickQuery.block[failure.block]
    default:
      return failureText(t, failure.reason)
  }
}
