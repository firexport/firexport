import type { Messages } from '../../../../utils/i18n/messages/en'

// The question that asks Gemini about a query explanation (2026-12-19). All three surfaces share the same frame: the
// plain-language explanation first (within three sentences), then how to reduce it in one sentence, and the fixed code
// and the index in a form that Firexport can turn into buttons (one code block, one line of JSON).
//
//   {head} Explain it really simply, so that someone seeing a query explanation for the first time understands it.
//   • First, in three sentences or fewer, what it did …
//   • If it can be reduced, then how, in one sentence. {fix line}
//   • If it already reads only what it needs, just say so.
//   • If creating an index would reduce it, add that index as one line of JSON … {shape}   ← script on Enterprise, query editor always
//   • {code rules} / {database structure}                                                  ← script only
//
//   Current code: / Query:
//   …
//
//   Request asked about: Pipeline orders · once · Returned 5 · …                            ← script only
//   Google's query explanation: …
//
// **The console renders the question as markdown.** When the rendered text differs from the question, the answer cannot
// be found (`findGeminiAnswer` in quickQuery/consoleGemini.ts compares only letters and digits). Therefore:
// - Our text and Google's explanation hold no backticks, bracket link shapes, angle brackets or ampersands (the same
//   replacement as `plainForGemini` in jsQuery/lastRun.ts, but lines and indentation are kept, because in the execution
//   tree the indentation has meaning).
// - **Blank lines are removed** from multi-line text (code, explanation): a line indented by four spaces after a blank
//   line becomes a code block, and the console adds the text `content_copy` to it. Without blank lines, indented lines
//   continue the paragraph before them.
// - A line that starts with a number and a period (`1. `) gets a backslash before the period, because in an ordered
//   list that number disappears from the text.
// - Code is attached as is, backticks included (the same as the Gemini field of Script; `jsGeminiPrompt` in
//   jsQuery/gemini.ts). As long as there is no ``` at the very start of a line, the rendered text is the same.

export type ExplainSurface = 'script' | 'builder' | 'editor'

export type ExplainQuestion = {
  surface: ExplainSurface
  /**
   * Whether the index line is attached: for scripts on Enterprise, for the query editor always, for the query builder
   * never.
   */
  withIndex: boolean
  /** The code rules of scripts: sentences without bullets (`jsCodeRules` in jsQuery/gemini.ts). */
  rules?: readonly string[]
  /** The database structure lines of scripts (schema/question.ts). */
  structure?: readonly string[]
  /**
   * The current code (script), the query lines of the builder, or the text of the query editor. When empty (the code of
   * the script is too long), that section and the fix line are left out.
   */
  query: string
  /** Script: one line about the request being asked about. */
  request?: string | null
  /** Google's original query explanation: JSON on Standard, text for a pipeline (Execution · Billing · Tree). */
  explain: string
  /** It is a grouped row, so this is the explanation of the first run. */
  isFirstRun?: boolean
}

type Words = Messages['explainGemini']['prompt']

/** The question to write into the console's Gemini, in the language of the console. */
export function explainQuestion(question: ExplainQuestion, words: Words): string {
  const { surface } = question
  const query = surface === 'script' ? codeLines(question.query) : plainLines(question.query)
  const fix = surface === 'builder' || query.length === 0 ? '' : words.fixes[surface]
  const rules = surface === 'script' ? (question.rules ?? []) : []
  const structure = surface === 'script' ? (question.structure ?? []) : []
  const [first = '', ...rest] = plainLines(question.explain)
  const request = surface === 'script' && question.request ? plainLine(question.request) : ''

  return [
    `${words.heads[surface]} ${words.easy}`,
    `• ${words.first}`,
    `• ${words.reduce}${fix === '' ? '' : ` ${fix}`}`,
    `• ${words.enough}`,
    ...(question.withIndex ? [`• ${words.index} ${words.indexShape}`] : []),
    ...(surface === 'script' ? [`• ${words.sdk}`, ...rules.map((rule) => `• ${plainLine(rule)}`)] : []),
    ...structure.map(plainLine).filter((line) => line !== ''),
    '',
    ...(query.length === 0 ? [] : [surface === 'script' ? words.code : words.query, ...query, '']),
    ...(request === '' ? [] : [words.request(request)]),
    words.explain(question.isFirstRun ? words.firstRun(first) : first),
    ...rest,
  ].join('\n')
}

/**
 * One line of our text or Google's text: replaces the characters that markdown changes. Leading indentation is kept.
 */
function plainLine(line: string): string {
  return escapeOrdered(line.replace(/`/g, "'").replace(/\]\(/g, '] (').replace(/</g, '‹').replace(/&/g, '＆').trimEnd())
}

/** Multi-line text: its lines without the blank ones. */
function plainLines(text: string): string[] {
  return text
    .split('\n')
    .map(plainLine)
    .filter((line) => line.trim() !== '')
}

/** Code: the characters stay as they are and only blank lines are removed. */
function codeLines(code: string): string[] {
  return code
    .split('\n')
    .map((line) => escapeOrdered(line.trimEnd()))
    .filter((line) => line.trim() !== '')
}

/**
 * A line that starts with `1. ` or `2) `: a backslash before the period or parenthesis so that it does not become an
 * ordered list.
 */
function escapeOrdered(line: string): string {
  return line.replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2')
}
