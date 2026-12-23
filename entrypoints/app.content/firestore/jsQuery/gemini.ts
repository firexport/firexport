import { javascriptLanguage } from '@codemirror/lang-javascript'
import { useSyncExternalStore } from 'react'

import { readGeminiOptions } from '../../../../utils/geminiOptions'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { trackConsoleTool } from '../../views'
import { askConsoleGemini, closeGeminiPanel, codeBlocks } from '../quickQuery/consoleGemini'
import type { GeminiAskPhase } from '../quickQuery/consoleGemini'
import { resetJsQueryEditionsForTest } from './edition'
import { readsBucket } from './track'

// **Writing code with Gemini** for scripts (2026-12-16, stage 3). The words typed into the field of the editor card are
// asked in the console's Gemini panel, and the code block of the answer replaces the whole editor. The user presses
// Run. It takes the same path as querying in plain words (quickQuery/consoleGemini.ts), so it does not go through
// Firexport's server: the question goes into the console's input and it is the console that sends it (with auto-send
// on, we press that button).
//
// The console has a single Gemini panel, so there is one question per tab too: the text and state of the field are kept
// in the module (same as quickQuery/questionStore.ts). While asking, the field is locked, and ■ and one line below the
// field appear (waiting for the answer, Gemini has to be turned on, no permission).
//
// 1. Ask: writes the question (`jsGeminiPrompt`) into the panel. For an Enterprise database it says that
//    `db.pipeline()` is available too. The edition is read with the admin API (`jsQueryEditionOf` in edition.ts). If it
//    cannot be read (access not granted yet), that line is left out: classic queries run on both editions.
//    The structure of the database (stage 4, schema/prompt.ts) goes after the rules. If there is not enough of it, a
//    light scan runs first (schema/scan.ts), and meanwhile the line below the field is "Reading structure…"
//    (`structure`). The question is built by the screen (`askGemini` in JsQueryScreen.tsx).
//    If the code is too long for the question, nothing is asked (`refuseLongJsCode`), so that an answer that has not
//    seen the code does not replace the whole editor.
// 2. When the code block of the answer is complete, it replaces the whole editor (one undo step, JsQueryEditor.tsx),
//    the panel is closed and the field is emptied. With several blocks, it is the first one that is a script
//    (`pickScript`; an install command sometimes comes first). The console does not finish the answer for a long time
//    (20-40 seconds) after it has been fully written: if the code stays the same for a moment and ends with an
//    outermost `return`, it is used right away (`scriptEndOf`). Otherwise it is used when the answer finishes. The
//    result card stays as it is (the same as after editing by hand).
// 3. If the answer has no code, "Couldn’t write the code" appears below the field. The panel stays open (the reason is
//    in the answer) and the typed words stay in the field. If Gemini could not be opened, "Couldn’t open Gemini".
// 4. If the user closed the Gemini panel or stopped with ■, it stops quietly and the typed words stay. If the answer
//    arrives when that database's screen is not there (the user went to another view or database), it stops without
//    filling anything in and leaves the panel open (the code is there). If the screen is drawn again (the console
//    redrew the data area), the question continues: when the answer arrives, the editor of that database is looked up
//    (`registerJsGeminiEditor`).
//
// **Fixing from the code** (decided 2026-12-17: what gets fixed is the code, not the result). The field is inside the
// editor card, right below the code. It is both the place to ask for something new and the place to fix. The user does
// not have to tell the two apart.
// - One rule line in the question tells them apart: only the necessary lines if the request is to fix the current code,
//   new code if it is something else. If lines are selected in the editor, only those lines are fixed (`selected`).
// - If the code in the editor is exactly the code that was just run, the last run is included (`lastRun`, lastRun.ts).
//   The values of the result are not included. The question says to answer with the reason and no code if the result is
//   correct and there is nothing to fix. In that case the line is "Answered without code" and the panel stays open.
// - Comparing the answer with the previous code (changes.ts) and putting it in the editor is done by the screen. If it
//   returns `same` (no changed lines), nothing was filled in and the panel stays open.
// - "Fix" on the line with the error asks without typed words (`isErrorFix`).
//
// Analytics: `script_gemini` of `console_tool`, one at the end of each question (`ConsoleTool` in analytics/views.ts).
// It does not carry the typed words, the code or the answer.

/**
 * The line below the field while asking: reading the structure (light scan), waiting for the answer, Gemini has to be
 * turned on (the panel shows the console's setup for it), no permission.
 */
export type JsGeminiWait = 'structure' | 'gemini' | 'setup' | 'no_permission'

/**
 * Why it failed: `gemini` the panel could not be opened, `no_code` the answer has no code, `same_code` the code in the
 * answer is the same as the current code, `too_long` nothing was asked because the code is long. `declined` means that
 * it was told to answer without code if there is nothing to fix, and it did. That is not an error.
 */
export type JsGeminiFailure = 'gemini' | 'no_code' | 'declined' | 'same_code' | 'too_long'

/** Lines selected in the editor (from 1). */
export type JsCodeLines = { from: number; to: number }

/**
 * The result of putting the answer's code into the editor. `null` means it could not be put in (the screen was taken
 * down).
 */
export type JsGeminiFilled = 'new' | 'edit' | 'same' | null

export type JsGeminiSnapshot = {
  /** The text of the field. It stays when the database changes (there is one question per tab). */
  text: string
  status: 'idle' | 'asking' | 'failed'
  wait: JsGeminiWait
  failure: JsGeminiFailure | null
  /** While asking: the lines that question fixes. null if there are none. */
  lines: JsCodeLines | null
}

/**
 * What is given while the question is being built: a signal that aborts when stopped with ■, and a function to call
 * when a light scan starts (the line below the field becomes "Reading structure…").
 */
export type JsGeminiPromptContext = { signal: AbortSignal; onLightScan: () => void }

/** The question that was built and the number of collection lines in it (analytics). */
export type JsGeminiBuiltPrompt = { text: string; collections: number }

/** One question: everything except its text. */
export type JsGeminiAsk = {
  /**
   * The database of the screen that asked (the key of screenState). The code of the answer goes into the editor of that
   * database.
   */
  key: string
  /** The typed words, remembered as the request that made the code (review.ts). */
  ask: string
  /** The earlier requests that made the current code. */
  asks: readonly string[]
  /** The selected lines. Without them, the target is the whole code. */
  lines: JsCodeLines | null
  /** Whether it was asked with "Fix" on the line with the error. */
  isErrorFix: boolean
  /** The last run included in the question (analytics). `none` if it was not included. */
  lastRun: 'none' | 'done' | 'empty' | 'error' | 'stopped'
}

export type JsGeminiRequest = JsGeminiAsk & {
  /**
   * The question to write in, built after reading the edition and the structure. Throws if it cannot be built
   * ("Couldn’t open Gemini").
   */
  prompt: (context: JsGeminiPromptContext) => Promise<JsGeminiBuiltPrompt>
}

type Asking = {
  controller: AbortController
  request: JsGeminiAsk
  autoSend: boolean
  /** The number of collection lines in the question. */
  collections: number
  /** Whether a light scan was done. */
  lightScan: boolean
  /** The code last read from the answer. */
  code: string
}

const IDLE: JsGeminiSnapshot = { text: '', status: 'idle', wait: 'gemini', failure: null, lines: null }

let snapshot: JsGeminiSnapshot = IDLE
let current: Asking | null = null

const listeners = new Set<() => void>()
/** The editor currently shown for each database: the code of the answer goes into it. */
export type JsGeminiEditor = (code: string, request: JsGeminiAsk) => JsGeminiFilled

const editors = new Map<string, JsGeminiEditor>()

function update(patch: Partial<JsGeminiSnapshot>): void {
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

export function readJsGemini(): JsGeminiSnapshot {
  return snapshot
}

export function useJsGemini(): JsGeminiSnapshot {
  return useSyncExternalStore(subscribe, readJsGemini, readJsGemini)
}

/** Whether a question is in progress. Does not rerender when the text of the field changes. */
export function useIsAskingJsGemini(): boolean {
  const read = () => snapshot.status === 'asking'

  return useSyncExternalStore(subscribe, read, read)
}

/** Edits the field and removes the line of the last failure. The field is locked while asking. */
export function setJsGeminiText(text: string): void {
  if (snapshot.status === 'asking') {
    return
  }

  update({ text, status: 'idle', failure: null })
}

/**
 * Registers the editor of that database. When the screen is taken down, the returned function removes it. If a new one
 * appears for the same database, the new one wins.
 */
export function registerJsGeminiEditor(key: string, replace: JsGeminiEditor): () => void {
  editors.set(key, replace)

  return () => {
    if (editors.get(key) === replace) {
      editors.delete(key)
    }
  }
}

/**
 * A new question. If there is an earlier one it is stopped (without an event: the field is locked, so this is not
 * something the user does).
 */
function begin(request: JsGeminiAsk): Asking {
  current?.controller.abort()
  current = { controller: new AbortController(), request, autoSend: false, collections: 0, lightScan: false, code: '' }

  return current
}

/**
 * Does not ask because the code is long (`fitsGemini`). Neither the Gemini panel nor the editor is touched; only the
 * reason appears below the field. The typed words stay.
 */
export function refuseLongJsCode(request: JsGeminiAsk): void {
  fail(begin(request), 'too_long')
}

/** Asks. */
export function askJsGemini(request: JsGeminiRequest): void {
  const asking = begin(request)
  const onLightScan = () => {
    asking.lightScan = true

    if (current === asking) {
      update({ wait: 'structure' })
    }
  }

  update({ status: 'asking', wait: 'gemini', failure: null, lines: request.lines })

  Promise.all([readGeminiOptions(), request.prompt({ signal: asking.controller.signal, onLightScan })])
    .then(([{ autoSend }, prompt]) => {
      if (current !== asking) {
        return
      }

      asking.autoSend = autoSend
      asking.collections = prompt.collections
      update({ wait: 'gemini' })
      askConsoleGemini(prompt.text, {
        autoSend,
        signal: asking.controller.signal,
        onPhase: (phase) => {
          onPhase(asking, phase)
        },
        read: (response) => {
          asking.code = pickScript(codeBlocks(response))

          return asking.code
        },
      })
    })
    .catch((e) => {
      console.log(e)
      fail(asking, 'gemini')
    })
}

/** ■: stops asking. The Gemini panel is left as it is (the user was reading it). The typed words stay. */
export function stopJsGemini(): void {
  const asking = current

  if (asking !== null) {
    end(asking, 'cancelled')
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
      end(asking, 'cancelled')
      return
    case 'answering': {
      const end = scriptEndOf(phase.text)

      if (end === 'closed') {
        fill(asking, phase.text)
      } else if (end === 'return') {
        // It has only stopped here and may continue: watches a little longer and uses it if it stays the same.
        setTimeout(() => {
          if (current === asking && asking.code === phase.text) {
            fill(asking, phase.text)
          }
        }, OPEN_RETURN_MS)
      }

      return
    }
    case 'answered':
      if (phase.text === '') {
        // Not code: it may be an answer that gives a reason. The reason stays in the Gemini panel (which is not
        // closed).
        fail(asking, asking.request.lastRun === 'none' || asking.request.lastRun === 'error' ? 'no_code' : 'declined')
      } else {
        fill(asking, phase.text)
      }
  }
}

function fill(asking: Asking, code: string): void {
  const filled = editors.get(asking.request.key)?.(code, asking.request) ?? null

  if (filled === null) {
    end(asking, 'cancelled')
    return
  }

  if (filled === 'same') {
    fail(asking, 'same_code')
    return
  }

  closeGeminiPanel()
  end(asking, 'filled', filled)
}

function fail(asking: Asking, failure: JsGeminiFailure): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()
  // An answer saying there is nothing to fix is not counted as a failure.
  if (failure === 'declined') {
    track(asking, 'answered', {})
  } else {
    track(asking, 'failed', { failure_reason: failure })
  }

  update({ status: 'failed', failure, lines: null })
}

/** Ends it. If the code was filled in, the field is emptied. If it was stopped, the typed words stay. */
function end(asking: Asking, outcome: 'filled' | 'cancelled', change?: 'new' | 'edit'): void {
  if (current !== asking) {
    return
  }

  current = null
  asking.controller.abort()
  track(asking, outcome, change === undefined ? {} : { change })
  update(outcome === 'filled' ? IDLE : { status: 'idle', failure: null, lines: null })
}

function track(
  asking: Asking,
  outcome: 'filled' | 'answered' | 'failed' | 'cancelled',
  detail: { failure_reason?: JsGeminiFailure; change?: 'new' | 'edit' },
): void {
  trackConsoleTool('script_gemini', {
    outcome,
    auto_send: asking.autoSend,
    collections: readsBucket(asking.collections),
    light_scan: asking.lightScan,
    last_run: asking.request.lastRun,
    lines: asking.request.lines !== null,
    error_fix: asking.request.isErrorFix,
    ...detail,
  })
}

/**
 * How much longer to watch a `return` that ended without a semicolon, counted from when the console's text had been
 * unchanged for 1 second (`ANSWER_STABLE_MS` in consoleGemini.ts).
 */
const OPEN_RETURN_MS = 2_000

/**
 * Where the code read during the answer has stopped, so that the editor is not replaced with truncated code. There are
 * pauses of more than a second while it is being written, and the first part alone can be valid syntax (code that only
 * adds to a batch, with the `commit` not there yet). The question says to `return` the value to show, so finished code
 * ends with an outermost `return`.
 *
 * - `closed`: the last outermost statement is a `return` with a value, closed with a semicolon. Used right away.
 * - `return`: that `return` has no semicolon (a `.map(…)` may follow `return rows`), or there is a function declaration
 *   after it (another may follow).
 * - `open`: anything else. Used when the answer finishes.
 */
export function scriptEndOf(code: string): 'closed' | 'return' | 'open' {
  const { script, isBroken } = parseScript(code)

  if (isBroken) {
    return 'open'
  }

  let last = script.lastChild
  let hasFunctionAfter = false

  while (last !== null && (last.type.isSkipped || last.name === ';' || last.name === 'FunctionDeclaration')) {
    hasFunctionAfter ||= last.name === 'FunctionDeclaration'
    last = last.prevSibling
  }

  // A `return` without a value means the value has not arrived yet.
  if (last?.name !== 'ReturnStatement' || last.lastChild?.name === 'return') {
    return 'open'
  }

  return last.lastChild?.name === ';' && !hasFunctionAfter ? 'closed' : 'return'
}

/**
 * Which code block of the answer to put in the editor: the first block that is a finished script (ends with an
 * outermost `return`), otherwise the first block that looks like code. An empty string if there are only install
 * commands or index JSON (the same as an answer without code).
 */
export function pickScript(blocks: readonly string[]): string {
  return blocks.find((block) => scriptEndOf(block) !== 'open') ?? blocks.find(isCode) ?? blocks.find(hasCodeWord) ?? ''
}

/** Whether it is valid syntax and does something: `ls` and a JSON array are expressions too, as far as syntax goes. */
function isCode(code: string): boolean {
  const { script, isBroken } = parseScript(code)
  let does = false

  if (!isBroken) {
    script.cursor().iterate((node) => {
      does ||= node.name === 'CallExpression' || node.name === 'VariableDeclaration' || node.name === 'ReturnStatement'

      return !does
    })
  }

  return does
}

/** Whether it looks like JS although the syntax is broken (still being written, or syntax our parser does not know). */
function hasCodeWord(code: string): boolean {
  return /\b(?:await|const|let|return|function)\b/.test(code)
}

function parseScript(code: string) {
  const script = javascriptLanguage.parser.parse(code).topNode
  let isBroken = false

  script.cursor().iterate((node) => {
    isBroken ||= node.type.isError

    return !isBroken
  })

  return { script, isBroken }
}

/**
 * Limit on the characters of the typed words (code points). The field stops here too (JsQueryGemini.tsx). Longer than
 * for quick queries: for a script, people write long conditions and things not to do.
 */
export const JS_GEMINI_TEXT_MAX = 2_000

/**
 * Turns the typed words into text for the question: collapses whitespace into one space and replaces backticks with
 * single quotes. null if empty.
 */
function cleanRequest(text: string): string | null {
  const flat = text.replace(/`/g, "'").replace(/\s+/g, ' ').trim()

  return flat === '' ? null : Array.from(flat).slice(0, JS_GEMINI_TEXT_MAX).join('')
}

/**
 * Limit on the characters of the editor code in the question (code points). Above it nothing is asked, so that an
 * answer written from truncated code does not replace the whole editor.
 */
export const JS_GEMINI_CODE_MAX = 8_000

/**
 * The question to write into the console's Gemini, in the console's language (`jsQuery.gemini.prompt`). null if the
 * request is empty.
 *
 * - The code rules (names that can be used directly, `return`, how to go through parent documents, names that cannot be
 *   used), `db.pipeline()` on Enterprise, the instruction to answer with one code block, the structure of the database
 *   (`structure`: the lines of schema/prompt.ts, without blank lines or backticks), the current code, the typed words.
 * - **Our text uses no backticks** (for the same reason as quickQuery/question.ts: if the user's message were rendered
 *   as a code block, its characters would differ from the question and the answer could not be found). Backticks in the
 *   typed words are replaced too (`cleanRequest`).
 * - The current code goes in as is, but **without blank lines**: in Markdown, a line indented by four spaces after a
 *   blank line becomes a code block (the same reason as above). Blank lines have no meaning in JS. If it is empty or
 *   too long (`JS_GEMINI_CODE_MAX`), it is not included.
 * - If the current code is included, so are the lines for fixing (2026-12-17, see the header comment): the rule on
 *   whether to fix or write anew (if lines are selected, only those lines, `selected`), the selected lines, and the
 *   last run (`lastRun`, the lines of lastRun.ts). The selected lines are included as text, not as numbers: numbers
 *   would be off in code without its blank lines.
 */
export function jsGeminiPrompt(
  {
    request,
    code,
    isEnterprise,
    structure = [],
    selected = [],
    lastRun = [],
    canDecline = false,
    timeZone,
  }: {
    request: string
    code: string
    isEnterprise: boolean
    structure?: readonly string[]
    /** The selected lines. If empty, the target is the whole code. */
    selected?: readonly string[]
    lastRun?: readonly string[]
    /**
     * Whether it may answer without code when there is nothing to fix: only when a run that finished without an error
     * is included.
     */
    canDecline?: boolean
    /** The time zone of the user's browser (IANA), where the code runs. The line is left out if unknown. */
    timeZone?: string
  },
  words: Messages['jsQuery']['gemini']['prompt'],
): string | null {
  const asked = cleanRequest(request)

  if (asked === null) {
    return null
  }

  const body = solidLines(code.split('\n')).join('\n')
  const hasCode = body !== '' && fitsGemini(code)
  const target = hasCode ? solidLines(selected) : []

  return [
    words.intro,
    ...jsCodeRules({ isEnterprise, timeZone, withIndex: true }, words).map((rule) => `- ${rule}`),
    `- ${words.answer}`,
    ...(hasCode ? [`- ${target.length > 0 ? words.selectedOnly : words.change}`] : []),
    ...(hasCode && canDecline && target.length === 0 ? [`- ${words.decline}`] : []),
    '',
    ...(structure.length > 0 ? [...structure, ''] : []),
    ...(hasCode ? [words.current, body, ''] : []),
    ...(target.length > 0 ? [words.selected, ...target, ''] : []),
    ...(hasCode && lastRun.length > 0 ? [...lastRun, ''] : []),
    words.request(asked),
  ].join('\n')
}

/**
 * The code rules: names that can be used directly, `db.pipeline()` on Enterprise, `return`, how to go through parent
 * documents, missing fields, types, maps whose keys are values, copies, objects, the time zone, how to avoid composite
 * indexes (`withIndex`), names that cannot be used. They are sentences without bullets. The ✦ of query explain includes
 * them too, to get fixed code. There an index can be the answer, so the index rule is left out
 * (explainGemini/question.ts).
 */
export function jsCodeRules(
  { isEnterprise, timeZone, withIndex }: { isEnterprise: boolean; timeZone?: string; withIndex: boolean },
  words: Messages['jsQuery']['gemini']['prompt'],
): string[] {
  return [
    words.body,
    ...(isEnterprise ? [words.pipeline] : []),
    words.result,
    words.parents,
    words.absent,
    words.types,
    words.keyedMaps,
    words.copies,
    words.objects,
    ...(timeZone ? [words.timeZone(timeZone)] : []),
    ...(withIndex ? [words.index] : []),
    words.blocked,
  ]
}

/**
 * The time zone of the browser (IANA, `Asia/Seoul`). A script runs in a Worker of this browser, so `new Date(y, m, d)`
 * is local time here. undefined if it cannot be read.
 */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

/** The lines without blank lines and trailing whitespace. */
function solidLines(lines: readonly string[]): string[] {
  return lines.map((line) => line.trimEnd()).filter((line) => line !== '')
}

/**
 * Whether the current code is short enough for the question (`JS_GEMINI_CODE_MAX`). Above it nothing is asked
 * (`refuseLongJsCode`).
 */
export function fitsGemini(code: string): boolean {
  return Array.from(solidLines(code.split('\n')).join('\n')).length <= JS_GEMINI_CODE_MAX
}

/** For tests: drops the question and returns to the initial state. */
export function resetJsGeminiForTest(): void {
  current?.controller.abort()
  current = null
  snapshot = IDLE
  editors.clear()
  resetJsQueryEditionsForTest()

  for (const listener of listeners) {
    listener()
  }
}
