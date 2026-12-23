import { useSyncExternalStore } from 'react'

import { readGeminiOptions } from '../../../../utils/geminiOptions'
import { trackConsoleTool } from '../../views'
import { readJsGemini } from '../jsQuery/gemini'
import { askConsoleGemini, closeGeminiPanel, openGeminiPanel } from '../quickQuery/consoleGemini'
import type { GeminiAskPhase } from '../quickQuery/consoleGemini'
import { explainAnswerKey, readExplainAnswer } from './answer'
import type { ExplainAnswer } from './answer'
import type { ExplainSurface } from './question'

// The ✦ of query explain: ask Gemini (2026-12-19). The console has one Gemini panel, so a tab also asks one question at
// a time, and the state lives in the module (as in jsQuery/gemini.ts). There is also only one explanation box: asking
// from another query explain removes the earlier box.
//
// 1. Ask. Build the question (each surface builds its own: question.ts; a script may do a light scan to read the
//    structure) and write it into the console's Gemini panel. Sending follows the user's setting for sending questions
//    to Gemini automatically (quickQuery/consoleGemini.ts). Meanwhile the box shows `Waiting for Gemini…` and ■.
// 2. Read the answer (answer.ts). Once it looks finished (`isComplete`) and stays unchanged for 2 more seconds, it
//    counts as read. The console takes a long time to finish even after the whole answer is written. If it does not
//    look finished, it is read when the console finishes (`answered`).
// 3. Once read, close the Gemini panel (2026-12-11). `Follow up` reopens it on that conversation.
//    It is not closed while Script's Gemini box is asking (that question uses the panel).
// 4. ■, or the user closing the panel, stops asking and the box goes away. ■ closes the panel too.
// 5. If the panel could not be opened: `Couldn’t open Gemini`. If nothing could be read from the answer:
//    `Couldn't read the answer` and `Follow up` (the panel stays open).
//
// While Script's Gemini box (jsQuery/gemini.ts) is asking, ✦ is disabled, because the two share one panel.
//
// Analytics: `explain_gemini` of `console_tool`, one when each question ends (`ConsoleTool` in analytics/views.ts). The
// text of questions and answers is not sent.

export type ExplainAskWait = 'gemini' | 'structure' | 'setup' | 'no_permission'

/**
 * Why it failed: `gemini` means the panel could not be opened (or the question could not be built), `empty` means
 * nothing could be read from the answer.
 */
export type ExplainAskFailure = 'gemini' | 'empty'

/** The kind of database asked about. Used only for analytics. */
export type ExplainEdition = 'standard' | 'enterprise' | 'mongo'

export type ExplainAskState =
  | Readonly<{ status: 'asking'; wait: ExplainAskWait }>
  | Readonly<{
      status: 'answered'
      answer: ExplainAnswer
      /**
       * What `Fix it this way` inserted. The surface decides what this is (for a script, its change:
       * jsQuery/review.ts). null if nothing has been inserted yet.
       */
      fixed: unknown
    }>
  | Readonly<{ status: 'failed'; failure: ExplainAskFailure }>

export type ExplainAskContext = {
  signal: AbortSignal
  /** Called when a light scan starts. The box changes to `Reading structure…`. */
  onLightScan: () => void
}

export type ExplainAskRequest = {
  /** One box: the surface and its query explain (for a script, the database, run and row). */
  key: string
  surface: ExplainSurface
  edition: ExplainEdition
  /** The question to write in. Throws if it cannot be built (`Couldn’t open Gemini`). */
  prompt: (context: ExplainAskContext) => Promise<string>
}

type Shown = Readonly<{ key: string; state: ExplainAskState }>

type Asking = {
  request: ExplainAskRequest
  controller: AbortController
  autoSend: boolean
  lightScan: boolean
  /** What was last read from the answer. */
  answer: ExplainAnswer | null
}

/**
 * How much longer to watch an answer that looks finished. It starts after the console's text has been unchanged for 1
 * second (`ANSWER_STABLE_MS` in consoleGemini.ts).
 */
const SETTLE_MS = 2_000

let shown: Shown | null = null
let current: Asking | null = null

const listeners = new Set<() => void>()

function show(next: Shown | null): void {
  shown = next

  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** The state of this box. null if another box is shown or nothing has been asked. */
export function readExplainAsk(key: string): ExplainAskState | null {
  return shown?.key === key ? shown.state : null
}

export function useExplainAsk(key: string): ExplainAskState | null {
  const read = () => readExplainAsk(key)

  return useSyncExternalStore(subscribe, read, read)
}

/** Whether any box is asking. Disables the other ✦ buttons. */
export function isAskingExplain(): boolean {
  return current !== null
}

export function useIsAskingExplain(): boolean {
  return useSyncExternalStore(subscribe, isAskingExplain, isAskingExplain)
}

/** Asks. Does nothing if a question is already in progress or Script's Gemini box is asking (✦ is disabled then). */
export function askExplainGemini(request: ExplainAskRequest): void {
  if (current !== null || readJsGemini().status === 'asking') {
    return
  }

  const asking: Asking = { request, controller: new AbortController(), autoSend: false, lightScan: false, answer: null }
  const onLightScan = () => {
    asking.lightScan = true

    if (current === asking) {
      show({ key: request.key, state: { status: 'asking', wait: 'structure' } })
    }
  }

  current = asking
  show({ key: request.key, state: { status: 'asking', wait: 'gemini' } })

  Promise.all([readGeminiOptions(), request.prompt({ signal: asking.controller.signal, onLightScan })])
    .then(([{ autoSend }, prompt]) => {
      if (current !== asking) {
        return
      }

      asking.autoSend = autoSend
      show({ key: request.key, state: { status: 'asking', wait: 'gemini' } })
      askConsoleGemini(prompt, {
        autoSend,
        signal: asking.controller.signal,
        onPhase: (phase) => {
          onPhase(asking, phase)
        },
        read: (response) => {
          asking.answer = readExplainAnswer(response, request.surface)

          return explainAnswerKey(asking.answer)
        },
      })
    })
    .catch((e) => {
      console.log(e)
      fail(asking, 'gemini')
    })
}

/** ■: stops asking. The box goes away and the Gemini panel closes too. */
export function stopExplainGemini(): void {
  const asking = current

  if (asking === null) {
    return
  }

  closeGeminiPanel()
  cancel(asking)
}

/**
 * If a box whose key starts with `prefix` is asking, stops it like ■ does. Used when a new run removes that box
 * (scripts), so that an invisible question does not keep the other ✦ buttons disabled.
 */
export function stopExplainGeminiIn(prefix: string): void {
  if (current?.request.key.startsWith(prefix)) {
    stopExplainGemini()
  }
}

/**
 * `Fix it this way` inserted the fix, so the button becomes `Fixed`. `fixed` is what the surface compares with (for a
 * script, its change).
 */
export function markExplainFixed(key: string, fixed: unknown): void {
  if (shown?.key === key && shown.state.status === 'answered') {
    show({ key, state: { ...shown.state, fixed } })
  }
}

/**
 * `Follow up`: reopens the Gemini panel on that conversation (the panel opens the last conversation). false if it could
 * not be opened.
 */
export function openExplainFollowUp(): boolean {
  return openGeminiPanel()
}

function onPhase(asking: Asking, phase: GeminiAskPhase): void {
  if (current !== asking) {
    return
  }

  const key = asking.request.key

  switch (phase.phase) {
    case 'setup':
    case 'no_permission':
      show({ key, state: { status: 'asking', wait: phase.phase } })
      return
    case 'opening':
    case 'typed':
    case 'waiting':
    case 'error':
      show({ key, state: { status: 'asking', wait: 'gemini' } })
      return
    case 'unavailable':
      fail(asking, 'gemini')
      return
    case 'closed':
      cancel(asking)
      return
    case 'answering': {
      const answer = asking.answer

      if (answer?.isComplete) {
        // It may only have paused here and still continue. Watch a little longer, and read it if it stays the same.
        setTimeout(() => {
          if (current === asking && asking.answer !== null && explainAnswerKey(asking.answer) === phase.text) {
            finish(asking, asking.answer)
          }
        }, SETTLE_MS)
      }

      return
    }
    case 'answered':
      if (asking.answer === null || phase.text === '') {
        // Nothing could be read. The answer is in the Gemini panel, which stays open.
        fail(asking, 'empty')
      } else {
        finish(asking, asking.answer)
      }
  }
}

function finish(asking: Asking, answer: ExplainAnswer): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()

  if (readJsGemini().status !== 'asking') {
    closeGeminiPanel()
  }

  track(asking, 'answered', { fix: answer.code !== null, index: answer.index !== null })
  show({ key: asking.request.key, state: { status: 'answered', answer, fixed: null } })
}

function fail(asking: Asking, failure: ExplainAskFailure): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, 'failed', { failure_reason: failure })
  show({ key: asking.request.key, state: { status: 'failed', failure } })
}

function cancel(asking: Asking): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, 'cancelled', {})

  if (shown?.key === asking.request.key) {
    show(null)
  }
}

function track(
  asking: Asking,
  outcome: 'answered' | 'failed' | 'cancelled',
  detail: { failure_reason?: ExplainAskFailure; fix?: boolean; index?: boolean },
): void {
  trackConsoleTool('explain_gemini', {
    surface: asking.request.surface,
    edition: asking.request.edition,
    outcome,
    auto_send: asking.autoSend,
    light_scan: asking.lightScan,
    ...detail,
  })
}

/** For tests: drops the question and returns to the initial state. */
export function resetExplainGeminiForTest(): void {
  current?.controller.abort()
  current = null
  show(null)
}
