import type { ReactNode } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { CheckIcon, GeminiSparkIcon, StopIcon } from '../../ui/icons'
import { useIsAskingJsGemini } from '../jsQuery/gemini'
import { openExplainFollowUp, stopExplainGemini, useExplainAsk, useIsAskingExplain } from './store'
import type { ExplainAskState, ExplainAskWait } from './store'

// The ✦ of query explain and the plain explanation box (2026-12-19, `.qx-gem` and `.qx-gx` of the chosen mockup). The
// three places (script, query builder, query editor) share the same box. All that differs per place is the size of the
// ✦ and the margin outside the box (CSS).
//
// - ✦: the Gemini star, named by its tooltip ("Ask Gemini"). While asking, a ring spins around the star and the tooltip
//   stays up as "Waiting for the answer". It is disabled while another ✦ is asking or the Gemini field of Script is
//   asking (they share one panel).
// - Box: while asking, one line ("Waiting for Gemini…" and ■). When the answer arrives, Gemini's text and the buttons
//   to choose from: "Fix it this way" only if the answer has a fix ("✓ Fixed" once inserted), the index row (drawn by
//   the place: `index`), and always "Follow up".

/** ✦: asks for the box of `askKey`. `className` is the look of the button in that place (`qx-gem` for a script). */
export function ExplainAskButton({
  askKey,
  className,
  onAsk,
}: {
  askKey: string
  className: string
  onAsk: () => void
}) {
  const t = useMessages()
  const state = useExplainAsk(askKey)
  const isAsking = useIsAskingExplain()
  const isScriptAsking = useIsAskingJsGemini()
  const isMine = state?.status === 'asking'
  const tip = isMine ? t.explainGemini.asking : t.quickQuery.askGemini

  return (
    <button
      type="button"
      className={`${className}${isMine ? ' asking' : ''}`}
      data-tip={tip}
      aria-label={t.quickQuery.askGemini}
      disabled={(isAsking && !isMine) || isScriptAsking}
      onClick={(event) => {
        // Whether the row expands or collapses is decided by the side that asks.
        event.stopPropagation()

        if (!isMine) {
          onAsk()
        }
      }}
    >
      {isMine ? <span className="ring" aria-hidden="true" /> : null}
      <span className="jq-spark">
        <GeminiSparkIcon />
      </span>
    </button>
  )
}

export type ExplainFix = {
  /** Already inserted: the button reads "✓ Fixed" and is disabled. */
  isFixed: boolean
  onFix: () => void
}

/** The plain explanation box. Not drawn if nothing was asked about that query explain. */
export function ExplainGeminiBox({
  askKey,
  fix,
  index = null,
}: {
  askKey: string
  /** Only when the answer has a fix and the place can insert it. */
  fix: ExplainFix | null
  /** The index row, drawn by the place when the answer has an index on Enterprise. */
  index?: ReactNode
}) {
  const t = useMessages()
  const state = useExplainAsk(askKey)

  if (state === null) {
    return null
  }

  if (state.status === 'asking') {
    return (
      <div className="qx-gx wait" role="status">
        <span className="jq-spin" aria-hidden="true" />
        <span className="qx-gx-wait">{waitText(t, state.wait)}</span>
        <button
          type="button"
          className="qx-gx-stop"
          aria-label={t.quickQuery.questionStop}
          title={t.quickQuery.questionStop}
          onClick={() => stopExplainGemini()}
        >
          <span className="icon">
            <StopIcon />
          </span>
        </button>
      </div>
    )
  }

  return (
    <div className="qx-gx">
      <span className="qx-gx-spark" aria-hidden="true">
        <GeminiSparkIcon />
      </span>
      <div className="qx-gx-body">
        <Body t={t} state={state} />
        <div className="qx-gx-acts">
          {state.status === 'answered' ? index : null}
          {state.status === 'answered' && fix !== null ? (
            fix.isFixed ? (
              <button type="button" className="qx-gx-fix done" disabled>
                <span className="icon">
                  <CheckIcon />
                </span>
                {t.explainGemini.fixed}
              </button>
            ) : (
              <button type="button" className="qx-gx-fix" onClick={fix.onFix}>
                <span className="jq-spark">
                  <GeminiSparkIcon />
                </span>
                {t.explainGemini.fix}
              </button>
            )
          ) : null}
          {state.status === 'answered' || state.failure === 'empty' ? (
            <button type="button" className="qx-gx-more" onClick={() => openExplainFollowUp()}>
              {t.explainGemini.more}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Body({ t, state }: { t: Messages; state: Exclude<ExplainAskState, { status: 'asking' }> }) {
  if (state.status === 'failed') {
    return (
      <p className="qx-gx-err" role="alert">
        {state.failure === 'empty' ? t.explainGemini.noAnswer : t.quickQuery.geminiFailed}
      </p>
    )
  }

  return (
    <>
      {state.answer.paragraphs.map((paragraph, at) => (
        <p key={at}>{paragraph}</p>
      ))}
    </>
  )
}

function waitText(t: Messages, wait: ExplainAskWait): string {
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
