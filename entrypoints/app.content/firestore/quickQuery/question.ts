import type { Messages } from '../../../../utils/i18n/messages/en'
import type { QuickFilter, QuickOp, QuickQueryDraft, QuickSort, QuickValueType } from '../../../../utils/quickQuery'
import { DOCUMENT_ID_FIELD, MONGO_ID_FIELD } from '../editorQuery'
import { quickFilterOf } from './encode'
import { checkDraft, isListOp } from './support'
import type { QuickSurface } from './support'

// The **natural language field** above the quick query list (2026-12-11). It does not use a server of ours. It asks
// **the console's Gemini panel** to turn the typed words into a query (consoleGemini.ts, the same path as for naming),
// reads the JSON of the answer into the shape of a quick query, and runs it right there (questionStore.ts). This file
// holds only the text of the question and the reading of the answer: it touches neither the console nor storage.
//
// - The question is in the console's language (`quickQuery.questionPrompt`; the user reads it in the panel and sends
//   it). The JSON shape, keys and operators stay in English (they are code).
// - **The answer is requested as a code block.** In a paragraph, Markdown rendered `__name__` as a bold `name`
//   (measured 2026-12-11, console in ko). The text of the code block is read with its line breaks by `blockText` in
//   consoleGemini.ts. Our question uses no backticks: if the user's line became a code block, its text would differ
//   from the question (because of the copy button's text) and the answer could not be found (`findGeminiAnswer`).
//   Backticks typed by the user are replaced too.
// - Each place accepts a different shape in the console (support.ts), so one line with the rules of that place is
//   added: the panel takes one condition and one sort on one field, and MongoDB compatibility has no array operators
//   and no `$` fields. The document ID field is `__name__` in Native and the query builder, and `_id` in MongoDB
//   compatibility (the panel cannot use it; there the rules say so instead of that line).
// - For a request that cannot be expressed, it asks for one sentence with the reason instead of JSON, for example a
//   date condition, which a quick query cannot hold (the value types are only string, number, boolean and null). That
//   answer is not a query (`parseQuestionAnswer` returns null), and the reason stays in the Gemini panel.

export type QuestionShape = Pick<QuickQueryDraft, 'filters' | 'sorts' | 'limit'>

/**
 * Limit on the number of fields sent with the question: the result table of the query builder can have dozens of
 * columns.
 */
export const QUESTION_FIELDS_MAX = 40

/** Limit on the characters of one field name (code points). */
export const QUESTION_FIELD_MAX = 80

/** Limit on the characters of the request the user typed (code points). */
export const QUESTION_TEXT_MAX = 500

/**
 * The shape of the answer, put into the question as it is. The key names are the very names that `parseQuestionAnswer`
 * reads.
 */
export const QUESTION_SHAPE_EXAMPLE =
  '{"filters":[{"field":"status","op":"==","value":"paid"}],"sorts":[{"field":"createdAt","direction":"desc"}],"limit":10}'

/**
 * Turns the request the user typed into the text for the question: collapses whitespace to one space, replaces
 * backticks with single quotes (see the header comment), and cuts it at the limit. Null if empty.
 */
export function cleanQuestion(text: string): string | null {
  const flat = text.replace(/`/g, "'").split(/\s+/).join(' ').trim()

  return flat === '' ? null : Array.from(flat).slice(0, QUESTION_TEXT_MAX).join('')
}

/**
 * The question to type into the console's Gemini. `collection` is the known collection (the scope of the query builder,
 * the field of the editor, the header of the panel), and `fields` are the fields seen in that place (without them that
 * line is left out). Null if the request is empty.
 */
export function questionPrompt(
  {
    question,
    collection,
    fields,
    surface,
  }: { question: string; collection: string | null; fields: string[]; surface: QuickSurface },
  texts: Messages['quickQuery'],
): string | null {
  const request = cleanQuestion(question)

  if (request === null) {
    return null
  }

  const words = texts.questionPrompt
  const where = collection?.trim() ?? ''
  const seen = Array.from(new Set(fields.map((field) => field.trim()).filter((field) => field !== '')))
    .filter((field) => Array.from(field).length <= QUESTION_FIELD_MAX && !field.includes('`'))
    .slice(0, QUESTION_FIELDS_MAX)
  const documentId = surface === 'panel' ? null : surface === 'editor_mongo' ? MONGO_ID_FIELD : DOCUMENT_ID_FIELD
  const rule = surface === 'panel' ? words.panel : surface === 'editor_mongo' ? words.mongo : null

  return [
    words.intro,
    ...(where === '' || where.includes('`') ? [] : [words.collection(where)]),
    ...(seen.length === 0 ? [] : [words.fields(seen.join(', '))]),
    '',
    `${words.shape} ${QUESTION_SHAPE_EXAMPLE}`,
    `- ${words.ops}`,
    `- ${words.values}`,
    ...(documentId === null ? [] : [`- ${words.documentId(documentId)}`]),
    `- ${words.omit}`,
    ...(rule === null ? [] : [`- ${rule}`]),
    `- ${words.decline}`,
    '',
    words.request(request),
  ].join('\n')
}

/**
 * One query from Gemini's answer: reads the first JSON object in the text (one that has at least one of `filters`,
 * `sorts` and `limit`) into the shape of a quick query. Null if it is not a query (a sentence giving the reason), has a
 * value that cannot be read (a date object, a list of mixed types, an unknown operator), or is empty (no condition, no
 * sort and no limit). Whether it works in that place is not checked here; the caller checks it with `blockOf` (to be
 * able to say why).
 */
export function parseQuestionAnswer(text: string, surface: QuickSurface): QuestionShape | null {
  const object = firstQueryObject(text)

  if (object === null) {
    return null
  }

  const rawFilters = object.filters ?? []
  const rawSorts = object.sorts ?? []

  if (!Array.isArray(rawFilters) || !Array.isArray(rawSorts)) {
    return null
  }

  const filters: QuickFilter[] = []
  const sorts: QuickSort[] = []

  for (const raw of rawFilters) {
    const filter = toFilter(raw, surface)

    if (filter === null) {
      return null
    }

    filters.push(filter)
  }

  for (const raw of rawSorts) {
    const sort = toSort(raw, surface)

    if (sort === null) {
      return null
    }

    sorts.push(sort)
  }

  const limit = toLimit(object.limit)
  const shape: QuestionShape = limit === undefined ? { filters, sorts } : { filters, sorts, limit }

  return checkDraft({ name: '-', ...shape }).shapeOk ? shape : null
}

type JsonRecord = { [key: string]: unknown }

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The first query object in the text. */
function firstQueryObject(text: string): JsonRecord | null {
  return firstJsonObject(text, (value) => 'filters' in value || 'sorts' in value || 'limit' in value)
}

/**
 * The first JSON object in the text (Gemini's answer) that `accept` accepts. The indentation of a code block is
 * no-break spaces (U+00A0), which are not JSON whitespace, so they are replaced. Gemini suggestions for the result
 * chart use this too (2026-12-15, firestore/chart/gemini.ts).
 */
export function firstJsonObject(
  text: string,
  accept: (value: { [key: string]: unknown }) => boolean,
): { [key: string]: unknown } | null {
  const source = text.replace(/\u00a0/g, ' ')

  for (let start = source.indexOf('{'); start !== -1; start = source.indexOf('{', start + 1)) {
    const end = closingBrace(source, start)

    if (end === -1) {
      continue
    }

    try {
      const value: unknown = JSON.parse(source.slice(start, end + 1))

      if (isRecord(value) && accept(value)) {
        return value
      }
    } catch {
      // Not JSON: goes on from the next `{`.
    }
  }

  return null
}

/**
 * The position of the `}` that closes the `{` at `start`. Braces inside strings are not counted. -1 if it is not
 * closed.
 */
function closingBrace(text: string, start: number): number {
  let depth = 0
  let isInString = false

  for (let i = start; i < text.length; i += 1) {
    const ch = text.charAt(i)

    if (isInString) {
      if (ch === '\\') {
        i += 1
      } else if (ch === '"') {
        isInString = false
      }

      continue
    }

    if (ch === '"') {
      isInString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1

      if (depth === 0) {
        return i
      }
    }
  }

  return -1
}

/** The operators of the answer: accepts symbols (`==`), our names (`not_in`) and Firestore's text (`not-in`). */
const OPS = new Map<string, QuickOp>([
  ['==', 'eq'],
  ['=', 'eq'],
  ['===', 'eq'],
  ['eq', 'eq'],
  ['!=', 'ne'],
  ['!==', 'ne'],
  ['<>', 'ne'],
  ['ne', 'ne'],
  ['<', 'lt'],
  ['lt', 'lt'],
  ['<=', 'lte'],
  ['lte', 'lte'],
  ['>', 'gt'],
  ['gt', 'gt'],
  ['>=', 'gte'],
  ['gte', 'gte'],
  ['in', 'in'],
  ['not_in', 'not_in'],
  ['nin', 'not_in'],
  ['array_contains', 'array_contains'],
  ['array_contains_any', 'array_contains_any'],
])

function opOf(raw: unknown): QuickOp | null {
  if (typeof raw !== 'string') {
    return null
  }

  return (
    OPS.get(
      raw
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_'),
    ) ?? null
  )
}

/** For an answer that writes a list with a single-value operator: `== [a, b]` is `in`. */
const LIST_OF: Partial<{ [op in QuickOp]: QuickOp }> = {
  eq: 'in',
  ne: 'not_in',
  array_contains: 'array_contains_any',
}

type Scalar = string | number | boolean | null

function isScalar(value: unknown): value is Scalar {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

function typeOf(value: Scalar): QuickValueType {
  if (value === null) {
    return 'null'
  }

  if (typeof value === 'string') {
    return 'string'
  }

  return typeof value === 'number' ? 'number' : 'boolean'
}

/** The document ID in MongoDB compatibility is `_id`: if the answer uses the Native name, it is replaced. */
function fieldOf(raw: unknown, surface: QuickSurface): string {
  const field = typeof raw === 'string' ? raw.trim() : ''

  return surface === 'editor_mongo' && field === DOCUMENT_ID_FIELD ? MONGO_ID_FIELD : field
}

/** One condition. `quickFilterOf` makes the value text (the elements of a list must all have one type). */
function toFilter(raw: unknown, surface: QuickSurface): QuickFilter | null {
  if (!isRecord(raw)) {
    return null
  }

  const field = fieldOf(raw.field, surface)
  let op = opOf(raw.op)
  let value = raw.value

  if (field === '' || op === null) {
    return null
  }

  if (Array.isArray(value) && !isListOp(op)) {
    if (value.length === 1) {
      value = value[0]
    } else {
      op = LIST_OF[op] ?? null
    }
  }

  if (op === null) {
    return null
  }

  const items: unknown[] = Array.isArray(value) ? value : [value]

  if (!items.every(isScalar)) {
    return null
  }

  return quickFilterOf(
    field,
    op,
    items.map((item) => ({ type: typeOf(item), text: item === null ? '' : String(item) })),
  )
}

function toSort(raw: unknown, surface: QuickSurface): QuickSort | null {
  if (typeof raw === 'string') {
    const field = fieldOf(raw, surface)

    return field === '' ? null : { field, direction: 'asc' }
  }

  if (!isRecord(raw)) {
    return null
  }

  const field = fieldOf(raw.field, surface)
  const direction = directionOf(raw.direction)

  return field === '' || direction === null ? null : { field, direction }
}

function directionOf(raw: unknown): QuickSort['direction'] | null {
  if (raw === undefined || raw === null) {
    return 'asc'
  }

  if (typeof raw !== 'string') {
    return null
  }

  const word = raw.trim().toLowerCase()

  if (word === 'asc' || word === 'ascending') {
    return 'asc'
  }

  return word === 'desc' || word === 'descending' ? 'desc' : null
}

/**
 * The limit: a safe integer of 1 or more (also a number that came as text). Anything else counts as missing (it runs
 * with the console's default limit).
 */
function toLimit(raw: unknown): number | undefined {
  const value = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw

  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
