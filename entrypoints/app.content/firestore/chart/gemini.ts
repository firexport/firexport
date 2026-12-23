import { useSyncExternalStore } from 'react'

import { readGeminiOptions } from '../../../../utils/geminiOptions'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { trackConsoleTool } from '../../views'
import { askConsoleGemini, closeGeminiPanel } from '../quickQuery/consoleGemini'
import type { GeminiAskPhase } from '../quickQuery/consoleGemini'
import { firstJsonObject } from '../quickQuery/question'
import { askedQuestionOf } from './asked'
import { guardPatch } from './guard'
import type { GuardIssue } from './guard'
import { isSameChart, patchOfCandidate, resolveSpec } from './recommend'
import { shownChartSource } from './source'
import type { ChartModel, ChartSource } from './source'
import type { TableProfile } from './profile'
import {
  AGGS,
  CHART_TYPES,
  STACK_MODES,
  TIME_UNITS,
  checkPatchColumns,
  cutText,
  pruneState,
  readSpecPatch,
} from './spec'
import type { AiLayer, ChartSpec, SpecPatch } from './spec'
import { readChartScope, setChartAi } from './state'

// The chart's **Gemini suggestion** (2026-12-15, result charts). A click on [Gemini suggestion] writes a question with
// the **profile** of the result into the console's Gemini panel, and if the JSON that comes back passes the checks, it
// goes into the Gemini layer of that scope. It uses the same driver as "Query in plain words" (`askConsoleGemini` in
// quickQuery/consoleGemini.ts): the question goes into the console's input box and the console itself sends it. It does
// not go through Firexport's server.
//
// ## What is sent
//
// The collection ID, the skeleton of the query (fields and operators of the conditions, ordering, limit; for the
// editor, the names of the stages), the result count, the profile of the columns (name, type, semantic type, number of
// values, number of distinct values, ratio of empty values; up to 40), the candidates picked by the rules, and the
// shape of the answer. **Field values, filter values and rows are not sent.** A column with a backtick or a line break
// in its name is not included (it would break the frame of the question).
//
// If the query came from "Query in plain words", the request the user typed there is included as one line too
// (asked.ts; only when this is the result of the query that request made). If the user wrote a value in that text, the
// value goes along with it. That one line is the only place where a value can be sent.
//
// ## What is received
//
// One JSON object in a code block: `candidateId` (its ID, if it is one of the rule candidates), `spec` (in the shape of
// ChartSpec; read by `readSpecPatch` in spec.ts), and `rationale` (a one-line reason). There are three checks, in this
// order: format → columns (the referenced columns are in the result, and the value slots are numeric) → guardrails
// (guard.ts).
//
//   All passed                         changes the chart and shows the one-line reason with [Undo]
//   Caught by a guardrail              does not change it and shows only a "Gemini suggestion" chip (a click applies it)
//   Settings changed while waiting     same as above: what the user just chose is not overwritten
//   Format or column check failed      asks once more if automatic sending is on; otherwise the failure line with [Try again]
//
// There is no time limit. It stops when the user closes the panel, and the rule chart stays as it is. In a project
// where Gemini cannot be used (not set up, no permission) it shows the same lines as "Query in plain words".
//
// ## A received suggestion stays in the tab
//
// An applied suggestion is the Gemini layer of that scope (state.ts): it stays through a rerun as long as all the
// columns it references are still there. A suggestion shown only as a chip moves to the new run by the same test
// (`renewChartGemini`). Clicking [Gemini suggestion] again asks anew; it does not bring back the one received earlier.
//
// There is one question per tab (the console has one Gemini panel). If it is clicked while "Query in plain words" is
// asking, the panel's input box is locked, so the question is written after that answer ends.
//
// Analytics: `result_chart_ai` of `console_tool`, one when each question ends (analytics/views.ts). The question, the
// answer and field names are not included.

/** The number of columns included in the question. */
export const MAX_PROMPT_COLUMNS = 40

/** The maximum length of the one-line reason. Longer text is cut (there is room for one line). */
const MAX_RATIONALE_LENGTH = 200

/**
 * Whether the name contains characters that break the frame of the question: a backtick, a line break, or a vertical
 * bar (the separator of the column table).
 */
function isUnsafeName(name: string): boolean {
  return /[`|\r\n]/.test(name) || name.trim() === ''
}

/** The names of the columns the chart uses: X, the values (a document count has no column), the split. */
function specColumns(spec: ChartSpec): string[] {
  return [
    ...(spec.x === undefined ? [] : [spec.x.column]),
    ...spec.y.flatMap((value) => (value.column === null ? [] : [value.column])),
    ...(spec.series === undefined ? [] : [spec.series.column]),
  ]
}

function describeCandidate(spec: ChartSpec): string {
  const parts: string[] = [spec.type]

  if (spec.x !== undefined) {
    parts.push(`x=${spec.x.column}`)
  }

  parts.push(
    `y=${spec.y.map((value) => (value.column === null ? 'count(*)' : `${value.agg}(${value.column})`)).join('+')}`,
  )

  if (spec.series !== undefined) {
    parts.push(`series=${spec.series.column}`)
  }

  if (spec.stack !== 'none') {
    parts.push(`stack=${spec.stack}`)
  }

  return parts.join(', ')
}

/**
 * The shape of the answer: the keys and the words to choose from. The values are a template, not an example (column
 * names are chosen from the table above).
 */
const ANSWER_SHAPE = [
  '{',
  '  "candidateId": "<id or null>",',
  `  "spec": {`,
  `    "type": "${CHART_TYPES.join(' | ')}",`,
  `    "x": {"column": "<name>", "timeUnit": "auto | ${TIME_UNITS.join(' | ')}"},`,
  `    "y": [{"column": "<name or null for row count>", "agg": "${AGGS.join(' | ')}"}],`,
  '    "series": {"column": "<name>"} or null,',
  `    "stack": "${STACK_MODES.join(' | ')}"`,
  '  },',
  '  "rationale": "<one sentence>"',
  '}',
].join('\n')

/**
 * The question to write into the console's Gemini. The user reads it in the input box, so the sentences are in the
 * user's language (`t`), while column names and JSON keys stay as they are. `question` is the "Query in plain words"
 * request that made the query (one line cleaned up by asked.ts; without it that line is left out).
 */
export function chartPrompt(t: Messages, model: ChartModel, question: string | null = null): string {
  const words = t.resultChart.prompt
  const { profile } = model.input
  const { collection, clauses } = model.outline
  const columns = profile.columns
    .filter((column) => column.kind !== 'unused' && !isUnsafeName(column.key))
    .slice(0, MAX_PROMPT_COLUMNS)
  const total = Math.max(1, profile.rowCount)
  const outline = clauses.filter((clause) => !isUnsafeName(clause))
  // The text of a candidate contains column names too (X, values, split). A candidate that uses a name that breaks the
  // frame is not included.
  const candidates = model.candidates.filter((candidate) => !specColumns(candidate.spec).some(isUnsafeName))

  return [
    words.intro,
    ...(collection === null || isUnsafeName(collection) ? [] : [words.collection(collection)]),
    ...(outline.length === 0 ? [] : [words.query(outline.join(', '))]),
    ...(question === null ? [] : [words.question(question)]),
    words.rows(profile.rowCount),
    '',
    words.columns,
    ...columns.map(
      (column) =>
        `- ${column.key} | ${column.kind} | ${column.semantic} | ${column.count} | ${column.distinct} | ${Math.round((column.empty / total) * 100)}%`,
    ),
    ...(candidates.length === 0
      ? []
      : [
          '',
          words.candidates,
          ...candidates.map((candidate) => `- ${candidate.id}: ${describeCandidate(candidate.spec)}`),
        ]),
    '',
    words.shape,
    ANSWER_SHAPE,
    `- ${words.useColumns}`,
    ...(candidates.length === 0 ? [] : [`- ${words.pick}`]),
    `- ${words.rationale}`,
  ].join('\n')
}

export type ChartAnswer =
  /** There is no suggestion (JSON) in the answer yet: it is still being written, or it is only text. */
  | { kind: 'none' }
  /** There is a suggestion, but it failed the format or column check. */
  | { kind: 'invalid'; errors: string[] }
  | {
      kind: 'ok'
      layer: AiLayer
      /** What the guardrails caught. Empty means it passed. */
      issues: GuardIssue[]
      /** Whether the suggestion is the same chart as the default chart of the rules. */
      isSameAsRule: boolean
    }

/**
 * Reads one suggestion from Gemini's answer and checks it: the first JSON object in the text (one that has `spec` or
 * `candidateId`). If there is a `spec`, that is the suggestion; if not and `candidateId` is a rule candidate, it is
 * that candidate.
 */
export function readChartAnswer(text: string, model: ChartModel): ChartAnswer {
  const object = firstJsonObject(text, (value) => 'spec' in value || 'candidateId' in value)

  if (object === null) {
    return { kind: 'none' }
  }

  const candidate =
    typeof object.candidateId === 'string' ? model.candidates.find((item) => item.id === object.candidateId) : undefined
  let patch: SpecPatch

  if (object.spec !== undefined && object.spec !== null) {
    const read = readSpecPatch(object.spec)

    if (!read.ok) {
      return { kind: 'invalid', errors: read.errors }
    }

    patch = read.patch
  } else if (candidate !== undefined) {
    patch = patchOfCandidate(candidate)
  } else {
    return { kind: 'invalid', errors: ['no spec'] }
  }

  const { profile } = model.input
  const errors = checkPatchColumns(patch, profile)

  if (errors.length > 0) {
    return { kind: 'invalid', errors }
  }

  const rule = model.candidates[0]?.spec
  const rationale =
    typeof object.rationale === 'string'
      ? cutText(object.rationale.replace(/\s+/g, ' ').trim(), MAX_RATIONALE_LENGTH)
      : ''

  return {
    kind: 'ok',
    layer: { patch, rationale },
    issues: guardPatch(patch, profile),
    isSameAsRule: rule !== undefined && isSameChart(resolveSpec(rule, patch, model.input), rule),
  }
}

// ---------------------------------------------------------------------------
// One question
// ---------------------------------------------------------------------------

/**
 * The one line shown while asking: waiting for the answer, Gemini has to be set up, or no permission (the same three as
 * "Query in plain words").
 */
export type ChartGeminiWait = 'gemini' | 'setup' | 'no_permission'

/**
 * Why it failed: `gemini` means the panel could not be opened, `unreadable` means the answer could not be read as
 * settings.
 */
export type ChartGeminiFailure = 'gemini' | 'unreadable'

export type ChartGeminiSnapshot = {
  status: 'idle' | 'asking' | 'failed'
  /** The scope that is asking (or has just failed). */
  scope: string | null
  wait: ChartGeminiWait
  failure: ChartGeminiFailure | null
  /**
   * A suggestion that is not applied and is shown only as a chip. It belongs to the run of `runKey` (`renewChartGemini`
   * moves it to a new run).
   */
  offer: { scope: string; runKey: string; layer: AiLayer } | null
}

type Asking = {
  controller: AbortController
  source: ChartSource
  model: ChartModel
  prompt: string
  /**
   * The user layer at the time of asking, to see whether it changed while waiting (the state is a new object on every
   * change).
   */
  userAtAsk: SpecPatch
  autoSend: boolean
  hasRetried: boolean
}

const IDLE: ChartGeminiSnapshot = { status: 'idle', scope: null, wait: 'gemini', failure: null, offer: null }

let snapshot: ChartGeminiSnapshot = IDLE
let current: Asking | null = null
const listeners = new Set<() => void>()

function update(patch: Partial<ChartGeminiSnapshot>): void {
  snapshot = { ...snapshot, ...patch }

  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function readChartGemini(): ChartGeminiSnapshot {
  return snapshot
}

export function useChartGemini(): ChartGeminiSnapshot {
  return useSyncExternalStore(subscribe, readChartGemini, readChartGemini)
}

/**
 * [Gemini suggestion]: asks with the profile of that run. If there is an earlier question, it is stopped (one
 * `cancelled`). If `model()` throws, it does not ask, and the earlier question is left as it is.
 */
export function askChartGemini(source: ChartSource, t: Messages): void {
  let model: ChartModel

  try {
    model = source.model()
  } catch (e) {
    console.log(e)

    return
  }

  // The earlier question ends here (counted as canceled). It is cut off **only when the new question can start**. When
  // it was cut off before `model()`, a throw there left the earlier question cut off but still marked as asking
  // (2026-12-15, test/chart.gemini.test.ts).
  stopChartGemini()

  const asking: Asking = {
    controller: new AbortController(),
    source,
    model,
    prompt: chartPrompt(t, model, askedQuestionOf(source)),
    userAtAsk: readChartScope(source.scope).user,
    autoSend: false,
    hasRetried: false,
  }

  current = asking
  update({ status: 'asking', scope: source.scope, wait: 'gemini', failure: null, offer: null })

  readGeminiOptions()
    .then(({ autoSend }) => {
      if (current !== asking) {
        return
      }

      asking.autoSend = autoSend
      send(asking)
    })
    .catch((e) => {
      console.log(e)
      fail(asking, 'gemini')
    })
}

function send(asking: Asking): void {
  askConsoleGemini(asking.prompt, {
    autoSend: asking.autoSend,
    signal: asking.controller.signal,
    onPhase: (phase) => {
      onPhase(asking, phase)
    },
  })
}

/** Stops asking. The Gemini panel is left as it is (the user was reading it). */
export function stopChartGemini(): void {
  const asking = current

  if (asking === null) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, 'cancelled')
  update({ status: 'idle' })
}

/** Applies the suggestion that was shown as a chip. */
export function applyChartOffer(): void {
  const { offer } = snapshot

  if (offer === null) {
    return
  }

  update({ offer: null })
  setChartAi(offer.scope, offer.layer)
}

/**
 * A new result was shown in that scope (called by the gate): the question and the failure line for the previous result
 * are removed. A suggestion shown as a chip moves to that run **if the new result also has all the columns it
 * references** (header comment, "A received suggestion stays in the tab"; the same test as for the Gemini layer:
 * `pruneState` in spec.ts). Otherwise it is removed. It is also removed if the profile could not be read (null). Those
 * of other scopes are not touched.
 */
export function renewChartGemini(scope: string, runKey: string, profile: TableProfile | null): void {
  const { offer } = snapshot
  const kept =
    offer !== null &&
    offer.scope === scope &&
    profile !== null &&
    pruneState({ ai: offer.layer, user: {} }, profile).ai !== null
      ? { ...offer, runKey }
      : null

  if (current?.source.scope === scope) {
    stopChartGemini()
  }

  if (snapshot.scope === scope || offer?.scope === scope) {
    update({
      status: snapshot.status === 'asking' ? snapshot.status : 'idle',
      failure: null,
      // A chip of another scope is left as it is.
      offer: offer !== null && offer.scope !== scope ? offer : kept,
    })
  }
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
      fail(asking, 'gemini')
      return
    case 'closed':
      current = null
      track(asking, 'cancelled')
      update({ status: 'idle' })
      return
    case 'answering':
    case 'answered': {
      const answer = readChartAnswer(phase.text, asking.model)

      if (answer.kind === 'ok') {
        asking.controller.abort()
        settle(asking, answer)
      } else if (phase.phase === 'answered') {
        retryOrFail(asking)
      }

      return
    }
  }
}

/**
 * The answer could not be read. With automatic sending it asks once more (if the user is the one who sends, it does not
 * write the question again, so the user is not told to send the same question twice).
 */
function retryOrFail(asking: Asking): void {
  if (!asking.autoSend || asking.hasRetried) {
    fail(asking, 'unreadable')
    return
  }

  asking.controller.abort()
  asking.controller = new AbortController()
  asking.hasRetried = true
  update({ wait: 'gemini' })
  send(asking)
}

function settle(asking: Asking, answer: Extract<ChartAnswer, { kind: 'ok' }>): void {
  const { source } = asking

  current = null
  closeGeminiPanel()

  // It has become a different result in the meantime (the query was run again, or another query was opened). The
  // suggestion does not belong to this screen.
  if (shownChartSource()?.runKey !== source.runKey) {
    track(asking, 'cancelled')
    update({ status: 'idle' })
    return
  }

  const hasUserChanged = readChartScope(source.scope).user !== asking.userAtAsk

  if (answer.issues.length > 0 || hasUserChanged) {
    track(asking, 'offered', { isSameAsRule: answer.isSameAsRule })
    update({ status: 'idle', offer: { scope: source.scope, runKey: source.runKey, layer: answer.layer } })
    return
  }

  track(asking, 'applied', { isSameAsRule: answer.isSameAsRule })
  update({ status: 'idle' })
  setChartAi(source.scope, answer.layer)
}

function fail(asking: Asking, failure: ChartGeminiFailure): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, 'failed', { reason: failure })
  update({ status: 'failed', failure })
}

function track(
  asking: Asking,
  outcome: 'applied' | 'offered' | 'failed' | 'cancelled',
  extra: { isSameAsRule?: boolean; reason?: ChartGeminiFailure } = {},
): void {
  trackConsoleTool('result_chart_ai', {
    screen: asking.source.screen,
    outcome,
    auto_send: asking.autoSend,
    ...(extra.isSameAsRule === undefined ? {} : { same_as_rule: extra.isSameAsRule }),
    ...(extra.reason === undefined ? {} : { failure_reason: extra.reason }),
  })
}

/** @internal For tests only: discards the question and resets the state. */
export function resetChartGemini(): void {
  current?.controller.abort()
  current = null
  snapshot = IDLE
  listeners.clear()
}
