import { useSyncExternalStore } from 'react'

import { readGeminiOptions } from '../../../../utils/geminiOptions'
import { trackConsoleTool } from '../../views'
import { askConsoleGemini, closeGeminiPanel } from './consoleGemini'
import type { GeminiAskPhase } from './consoleGemini'
import { parseQuestionAnswer } from './question'
import type { QuestionShape } from './question'
import type { QuickRunFailure, QuickRunResult } from './run'
import { blockOf } from './support'
import type { QuickBlock, QuickSurface } from './support'

// **The one question** of the natural language field (2026-12-11, the header comment of question.ts). The console has
// one Gemini panel, so there is one question per tab, and the text and state of the field live in the module. While
// asking, the place it was asked from (the filter card in the Panel view, the box in the query builder and editor)
// **stays open**: the field is locked, and ■ and a waiting line appear (2026-12-11: it closes when the query is
// applied; at first the place was closed while asking). If the user closes that place and opens it again, it still
// draws this state.
//
// 1. Asks: types the question into the Gemini panel. Sending follows the setting (`askConsoleGemini` in
//    consoleGemini.ts). The place does not block the panel next to it (`shareCardWithGemini` in panelFilter.ts for the
//    card, the header comment of QuickQueryButton.tsx for the box).
// 2. Once the text of the answer holds a complete query (`answering`: the console takes a long time to finish even
//    after everything is written), it is read at once. If it works in that place, **the Gemini panel is closed and the
//    query is put into that place and run** (`run`; in the Panel view it fills in the card and applies it, reopening it
//    if it was closed in the meantime). When it has run, the place closes and the field is emptied.
// 3. If it cannot, the typed words stay in the field and one line below says why, reopening the place if it was closed
//    in the meantime (`reopen`). The reasons: Gemini could not be opened; the answer is not a query (if it is a
//    sentence in which Gemini gives the reason, the reason stays in the panel, which is not closed); the query cannot
//    run in that place (the reasons in support.ts); it stopped while being put into the console (the reasons in
//    run.ts).
// 4. If the user closes the Gemini panel, stops with ■, or leaves the screen, it stops quietly, and the typed words
//    stay.
//
// Analytics: `quick_query_gemini` of `console_tool`, one when a question ends (`ConsoleTool` in analytics/views.ts).
// The typed words, the answer, fields and values are not sent.

export type QuestionPlace = 'panel' | 'builder' | 'editor'

/** Why it failed. It becomes the one line below the field (QuickQuestion.tsx). */
export type QuestionFailure =
  | { kind: 'gemini' }
  | { kind: 'no_query' }
  | { kind: 'block'; block: QuickBlock }
  | { kind: 'run'; reason: QuickRunFailure }

/**
 * The one line below the field while asking: waiting for the answer, Gemini has to be turned on (the panel shows the
 * console's setup), or no permission.
 */
export type QuestionWait = 'gemini' | 'setup' | 'no_permission'

export type QuestionSnapshot = {
  /** The text of the field, shared by all places (there is one question). */
  text: string
  status: 'idle' | 'asking' | 'failed'
  wait: QuestionWait
  failure: QuestionFailure | null
  /**
   * A request to show the failure: when `serial` goes up, the box of that place (`place`) opens if it was closed. In
   * the Panel view, `reopen` opens the card.
   */
  reopen: { serial: number; place: QuestionPlace }
}

export type QuestionRequest = {
  place: QuestionPlace
  surface: QuickSurface
  /** The screen value for analytics, the same text as in `quick_query` of run.ts. */
  screen: string
  /** The question to type into Gemini (`questionPrompt` in question.ts). */
  prompt: string
  /**
   * Puts the query of the answer into that place and runs it. `gone` if the user has left that screen in the meantime.
   */
  run: (shape: QuestionShape) => Promise<QuickRunResult | 'gone'>
  /**
   * Reopens the place if it is closed, to show the failure (in the Panel view it presses the filter icon again).
   * Without it, only the `reopen` request is made.
   */
  reopen?: () => void
}

type Asking = { controller: AbortController; request: QuestionRequest; autoSend: boolean }

let snapshot: QuestionSnapshot = {
  text: '',
  status: 'idle',
  wait: 'gemini',
  failure: null,
  reopen: { serial: 0, place: 'panel' },
}

let current: Asking | null = null

const listeners = new Set<() => void>()

function update(patch: Partial<QuestionSnapshot>): void {
  snapshot = { ...snapshot, ...patch }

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

export function useQuestion(): QuestionSnapshot {
  return useSyncExternalStore(subscribe, readQuestion, readQuestion)
}

export function readQuestion(): QuestionSnapshot {
  return snapshot
}

/** Edits the field and removes the line of the last failure. The field is locked while asking. */
export function setQuestionText(text: string): void {
  if (snapshot.status === 'asking') {
    return
  }

  update({ text, status: 'idle', failure: null })
}

/**
 * Asks. If there is an earlier question, that one is stopped (without an event: the field is locked, so this is not
 * something the user does).
 */
export function askQuestion(request: QuestionRequest): void {
  current?.controller.abort()

  const asking: Asking = { controller: new AbortController(), request, autoSend: false }

  current = asking
  update({ status: 'asking', wait: 'gemini', failure: null })

  readGeminiOptions()
    .then(({ autoSend }) => {
      if (current !== asking) {
        return
      }

      asking.autoSend = autoSend
      askConsoleGemini(request.prompt, {
        autoSend,
        signal: asking.controller.signal,
        onPhase: (phase) => {
          onPhase(asking, phase)
        },
      })
    })
    .catch((e) => {
      console.log(e)
      fail(asking, { kind: 'gemini' })
    })
}

/** ■: stops asking. The Gemini panel is left as it is (the user was reading it). The typed words stay. */
export function stopQuestion(): void {
  const asking = current

  if (asking === null) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, 'cancelled')
  update({ status: 'idle' })
}

function onPhase(asking: Asking, phase: GeminiAskPhase): void {
  if (current !== asking) {
    return
  }

  switch (phase.phase) {
    case 'setup':
    case 'no_permission':
      update({ wait: phase.phase })
      return
    case 'opening':
    case 'typed':
    case 'waiting':
    case 'error':
      update({ wait: 'gemini' })
      return
    case 'unavailable':
      fail(asking, { kind: 'gemini' })
      return
    case 'closed':
      current = null
      track(asking, 'cancelled')
      update({ status: 'idle' })
      return
    case 'answering':
    case 'answered': {
      const shape = parseQuestionAnswer(phase.text, asking.request.surface)

      if (shape !== null) {
        asking.controller.abort()
        answer(asking, shape).catch((e) => {
          console.log(e)
          fail(asking, { kind: 'run', reason: 'blocked' })
        })
      } else if (phase.phase === 'answered') {
        // Not a query. It may be a sentence giving the reason. That reason stays in the Gemini panel (which is not
        // closed).
        fail(asking, { kind: 'no_query' })
      }

      return
    }
  }
}

async function answer(asking: Asking, shape: QuestionShape): Promise<void> {
  const block = blockOf(shape, asking.request.surface)

  if (block !== null) {
    fail(asking, { kind: 'block', block })
    return
  }

  closeGeminiPanel()

  const result = await asking.request.run(shape)

  if (current !== asking) {
    return
  }

  if (result === 'gone') {
    current = null
    track(asking, 'cancelled')
    update({ status: 'idle' })
    return
  }

  if (result.ok) {
    current = null
    track(asking, 'run')
    update({ status: 'idle', text: '', failure: null })
    return
  }

  // INFO: This query has no asked fields, so `value` does not occur. If it does, a value could not be read (the
  // answer's fault).
  fail(asking, result.reason === 'value' ? { kind: 'no_query' } : { kind: 'run', reason: result.reason })
}

function fail(asking: Asking, failure: QuestionFailure): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, 'failed', failureReason(failure))
  update({
    status: 'failed',
    failure,
    reopen: { serial: snapshot.reopen.serial + 1, place: asking.request.place },
  })
  asking.request.reopen?.()
}

function failureReason(failure: QuestionFailure): string {
  switch (failure.kind) {
    case 'block':
      return failure.block
    case 'run':
      return failure.reason
    default:
      return failure.kind
  }
}

function track(asking: Asking, outcome: 'run' | 'failed' | 'cancelled', reason?: string): void {
  trackConsoleTool('quick_query_gemini', {
    screen: asking.request.screen,
    outcome,
    auto_send: asking.autoSend,
    ...(reason === undefined ? {} : { failure_reason: reason }),
  })
}

/** For tests: drops the question and returns to the initial state. */
export function resetQuestionForTest(): void {
  current?.controller.abort()
  current = null
  snapshot = { text: '', status: 'idle', wait: 'gemini', failure: null, reopen: { serial: 0, place: 'panel' } }

  for (const listener of listeners) {
    listener()
  }
}
