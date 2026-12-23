import type { Messages } from '../../../../utils/i18n/messages/en'
import { QUICK_QUERY_NAME_MAX } from '../../../../utils/quickQuery'
import type { QuickQueryDraft } from '../../../../utils/quickQuery'
import { OP_SYMBOLS, valueLabel } from './support'

// **Asks the console's Gemini** for the name of a quick query (2026-12-11: the console's Gemini is used so that
// Firexport's server does not bear the cost of AI). 'Ask Gemini' in the form types this question into the console's
// Gemini panel (consoleGemini.ts) and puts the first line of the answer into the name field.
//
// Before that (2026-12-10) the name was made by itself every time the query changed: with Chrome's Prompt API (on the
// device) when available, otherwise with our Cloud Function (`nameQuickQuery`, Vertex AI). Both were removed: our
// server does not carry the cost, and the user sees the question before sending it. The rule-based names from earlier
// (2026-10-23 to 12-10) were removed on 12-10.
//
// The question is written in the language of the console (`quickQuery.geminiPrompt`; the user reads it in the panel and
// sends it). The lines of the query stay in English (`describeQuery`; they are close to code, so they are not
// translated, like the operator text in the form). The collection, when known, is the first line, so that the meaning
// of the fields can be read (`active == false` of `users` → 'Inactive members'). The question says not to put it in the
// name, because the button is only visible in that collection.

/** The shape of the query: the fields used to make the name. The name itself is left out. */
type QueryShape = Pick<QuickQueryDraft, 'filters' | 'sorts' | 'limit'>

/** Limit on the number of query lines in the question. One line is one condition, sort or limit. */
export const QUICK_QUERY_PROMPT_LINES_MAX = 20

/**
 * Limit on the characters of one line, counted in code points. The tail of a long list value is of no use for a name.
 */
export const QUICK_QUERY_PROMPT_LINE_MAX = 120

/**
 * The query lines to put in the question: in English, one per item (`filter: price > 10`, `sort: createdAt descending`,
 * `limit: 20`). Lines with an empty field are left out. Null if there is nothing. Whitespace in a line is collapsed to
 * one space, and the number and length of the lines are cut at the limits above.
 */
export function describeQuery(draft: QueryShape): string[] | null {
  const lines: string[] = []

  for (const filter of draft.filters) {
    const field = filter.field.trim()

    if (field !== '') {
      lines.push(
        `filter: ${field} ${OP_SYMBOLS[filter.op]} ${filter.ask === true ? '(a value typed each time it runs)' : valueLabel(filter)}`,
      )
    }
  }

  for (const sort of draft.sorts) {
    const field = sort.field.trim()

    if (field !== '') {
      lines.push(`sort: ${field} ${sort.direction === 'desc' ? 'descending' : 'ascending'}`)
    }
  }

  if (draft.limit !== undefined) {
    lines.push(`limit: ${draft.limit}`)
  }

  if (lines.length === 0) {
    return null
  }

  return lines.slice(0, QUICK_QUERY_PROMPT_LINES_MAX).map(tidyLine)
}

/** Collapses the whitespace of a line to one space and cuts it at the limit. */
function tidyLine(line: string): string {
  return Array.from(line.split(/\s+/).join(' ').trim()).slice(0, QUICK_QUERY_PROMPT_LINE_MAX).join('')
}

/**
 * The question to type into the console's Gemini: one paragraph of instructions in the console's language, then the
 * query lines (a `- ` list, with `collection: ID` first when `collection` is known). Null if there is nothing to name.
 */
export function namingPrompt(
  draft: QueryShape,
  texts: Messages['quickQuery'],
  collection?: string | null,
): string | null {
  const lines = describeQuery(draft)

  if (lines === null) {
    return null
  }

  const where =
    typeof collection === 'string' && collection.trim() !== '' ? [tidyLine(`collection: ${collection}`)] : []

  return texts.geminiPrompt([...where, ...lines].map((line) => `- ${line}`).join('\n'))
}

/**
 * Characters stripped when they surround the name: quotes, backticks, emphasis marks and corner brackets. Not written
 * as a regular expression (a regex literal with quotes in it broke the smoke test of the onboarding demo, removed on
 * 2026-11-23).
 */
const WRAPPERS = new Set(['"', "'", '`', '*', '“', '”', '‘', '’', '「', '」', '«', '»', '„'])

/**
 * One name from the model's answer: takes the first line, strips a leading `Name:`, the surrounding quotes and emphasis
 * marks, and the final period, and cuts it at the limit. Null if empty.
 */
export function cleanAnswer(answer: string): string | null {
  const firstLine =
    answer
      .trim()
      .split('\n')
      .find((line) => line.trim() !== '') ?? ''
  let name = firstLine.trim()

  if (name.toLowerCase().startsWith('name:')) {
    name = name.slice('name:'.length).trim()
  }

  let start = 0
  let end = name.length

  while (start < end && (WRAPPERS.has(name.charAt(start)) || name.charAt(start) === ' ')) {
    start += 1
  }

  while (
    end > start &&
    (WRAPPERS.has(name.charAt(end - 1)) ||
      name.charAt(end - 1) === '.' ||
      name.charAt(end - 1) === '。' ||
      name.charAt(end - 1) === ' ')
  ) {
    end -= 1
  }

  name = name.slice(start, end).split(/\s+/).join(' ').trim()

  return name === '' ? null : clip(name)
}

/**
 * Truncates at the limit of the name field, with an ellipsis. It does not cut in the middle of a surrogate pair (emoji,
 * extended Han characters): with only the first half left, the name would be saved with a broken character (2026-10-27
 * QA; the field's `maxLength` does not apply to a value set by code).
 */
function clip(name: string): string {
  if (name.length <= QUICK_QUERY_NAME_MAX) {
    return name
  }

  let end = QUICK_QUERY_NAME_MAX - 1
  const last = name.charCodeAt(end - 1)

  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1
  }

  return `${name.slice(0, end).trimEnd()}…`
}
