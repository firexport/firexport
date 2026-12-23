import type { Messages } from '../../../../utils/i18n/messages/en'
import { ID_SLOT } from '../schema/shape'
import { crashText, exceptionText, googleErrorText, isIndexBuilding } from './errorWords'
import { isPlainObject, isTagged, presentJsResult, tableSourceOf } from './present'
import type { JsQueryError, JsValue } from './protocol'
import type { JsQueryRun } from './runner'
import type { JsQuerySource } from './sources'

// The **last run** attached to the question of the Gemini field (2026-12-17, fixing from the code). It is attached only
// when the code in the editor is exactly the code of that run (JsQueryScreen.tsx), because it is not the result of
// edited code.
//
//   Last run (only for fixing the current code):
//   Earlier request: Distribution of the number of workers per specialty
//   Result: empty object
//   Read: specialties 0 documents
//
// - **The values of the result are not attached**, only shapes and counts. Object keys can be values too
//   (`{ metalwork: 12 }`), so only their number is attached. Column names of a table are attached only when they are
//   document fields or names written in the code. Logs are not attached either.
// - For errors, the name and the text are attached. Values may be mixed into the error text (written by the SDK or the
//   user's code), so IDs in document paths become `{id}` and URLs are taken out. The code in the question has no blank
//   lines, so line numbers are off, and the text of that line is attached along with it.
// - The console renders the user's turn as markdown, and when characters disappear the answer cannot be found (header
//   comment of schema/prompt.ts). Text that we did not write goes through `plainForGemini`.

type JsQueryMessages = Messages['jsQuery']

/**
 * The number of places, the number of table column names and the number of characters of error text attached to the
 * question.
 */
const SOURCE_LIMIT = 12
const COLUMN_LIMIT = 30
const ERROR_LIMIT = 400
/** The number of rows whose types are looked at. */
const TYPE_SAMPLE = 50

export function lastRunLines(
  { run, asks, code }: { run: JsQueryRun | null; asks: readonly string[]; code: string },
  t: JsQueryMessages,
): string[] {
  const words = t.gemini.prompt
  const asked = asks.length === 0 ? [] : [words.asked(asks.map(plainForGemini).join(' → '))]

  if (run === null || run.status === 'running') {
    return asked
  }

  return [
    words.lastRun,
    ...asked,
    run.status === 'error'
      ? words.failed(errorLine(run.error, code, t))
      : words.returned(run.status === 'stopped' ? t.status.stopped : resultShape(run.value, code, t)),
    ...(run.sources.length === 0
      ? []
      : [
          words.read(
            run.sources
              .slice(0, SOURCE_LIMIT)
              .map((source) => `${plainForGemini(sourcePlace(source))} ${sourceText(source, t)}`)
              .join(', '),
          ),
        ]),
    // The same words as the status line (`writesText` in JsQueryScreen.tsx).
    ...(run.hasUnknownWrites ? [t.status.writesUnknown] : run.writes > 0 ? [words.wrote(run.writes)] : []),
  ]
}

/**
 * The name of one place: the shape of the path, preceded by the ID when it belongs to another database (`other/users`).
 */
export function sourcePlace({ path, database }: JsQuerySource): string {
  return database === undefined ? path : `${database}/${path}`
}

/** The count of one place: `0 documents` · `0 matching documents` · `5 aggregations`. */
export function sourceText({ kind, count, filtered }: JsQuerySource, t: JsQueryMessages): string {
  return kind === 'aggregates'
    ? t.sources.aggregates(count)
    : filtered === true
      ? t.sources.matching(count)
      : t.sources.documents(count)
}

/**
 * Whether the returned value is empty: none, null, an empty object, an empty array, an empty `Map`, 0 rows, and a
 * result of only documents that were not found (`doc('users/typo').get()` is one row of a missing document). The places
 * read are shown below an empty result.
 */
export function isEmptyResult(value: JsValue | null): boolean {
  if (isNothing(value)) {
    return true
  }

  const source = tableSourceOf(value)

  if (source?.kind === 'documents') {
    return source.documents.every((document) => document?.exists !== true)
  }

  if (Array.isArray(value)) {
    return value.every(isNothing)
  }

  return fieldsOf(value)?.length === 0
}

function isNothing(value: JsValue | null): boolean {
  return value === null || (isTagged(value) && value.$fx === 'undefined')
}

/** The entries of an object, a class instance or a `Map`. null for any other value. */
function fieldsOf(value: JsValue | null): [string, JsValue][] | null {
  if (value === null) {
    return null
  }

  if (isTagged(value)) {
    return value.$fx === 'map' ? value.entries : value.$fx === 'object' ? Object.entries(value.value) : null
  }

  return isPlainObject(value) ? Object.entries(value) : null
}

/** The shape of the result. Values are not attached (header comment). */
export function resultShape(value: JsValue | null, code: string, t: JsQueryMessages): string {
  const { shapes } = t.gemini.prompt
  const result = presentJsResult(value)

  switch (result.kind) {
    case 'none':
      return t.noValue

    case 'value':
      return result.value === null
        ? 'null'
        : result.value === ''
          ? shapes.emptyText
          : shapes.value(typeOf(result.value))

    case 'table': {
      const { table } = result

      if (table.total === 0) {
        return shapes.noRows
      }

      if (isEmptyResult(value)) {
        return `${shapes.rows(table.total)} — ${t.missingDocument}`
      }

      const offset = table.hasIdColumn ? 1 : 0
      const columns = table.columns.flatMap((column, index) => {
        // Keys of object rows may have come from values, so only names written in the code.
        if (!table.hasIdColumn && !code.includes(column)) {
          return []
        }

        const types = typesOf(table.rows.slice(0, TYPE_SAMPLE).map((row) => row[index + offset]))

        return [`${plainForGemini(column)}(${types})`]
      })

      return columns.length === 0
        ? shapes.rows(table.total)
        : `${shapes.rows(table.total)} — ${columns.slice(0, COLUMN_LIMIT).join(', ')}`
    }

    case 'json': {
      if (Array.isArray(value)) {
        return value.length === 0 ? shapes.emptyArray : shapes.array(value.length, typesOf(value.slice(0, TYPE_SAMPLE)))
      }

      const fields = fieldsOf(value)

      if (fields !== null) {
        return fields.length === 0
          ? shapes.emptyObject
          : shapes.object(fields.length, typesOf(fields.slice(0, TYPE_SAMPLE).map(([, field]) => field)))
      }

      return shapes.value(typeOf(value))
    }
  }
}

function typesOf(values: readonly (JsValue | undefined)[]): string {
  return [...new Set(values.map(typeOf))].join('|')
}

/**
 * The type name of a value, the same English names as in the structure lines (schema/prompt.ts). A cell the row does
 * not have is `missing`.
 */
function typeOf(value: JsValue | undefined): string {
  if (value === undefined) {
    return 'missing'
  }

  if (value === null) {
    return 'null'
  }

  if (Array.isArray(value)) {
    return 'array'
  }

  if (typeof value !== 'object') {
    return typeof value
  }

  if (!isTagged(value)) {
    return 'object'
  }

  // For a label only its kind. What is in the parentheses (`Query(users)`) is not attached. If the text is not a name
  // (a regular expression, a URL), it is `label`.
  return value.$fx === 'label' ? (/^[A-Za-z][\w.]*(?=\(|$)/.exec(value.text)?.[0] ?? value.$fx) : value.$fx
}

function errorLine(error: JsQueryError | null, code: string, t: JsQueryMessages): string {
  const at = (text: string, line: number | null) => {
    const source = line === null ? '' : (code.split('\n')[line - 1]?.trim() ?? '')

    return source === '' ? text : `${text} (${plainForGemini(source)})`
  }

  switch (error?.kind) {
    case 'syntax':
      return at(errorText(error.message), error.line)
    case 'exception':
      return error.indexUrl !== null
        ? isIndexBuilding(error)
          ? t.errors.indexBuilding
          : t.errors.index
        : at(errorText(exceptionText(error, t)), error.line)
    case 'unavailable':
      return at(t.errors.unavailable(plainForGemini(error.name)), error.line)
    case 'readOnly':
      return t.errors.readOnly
    case 'google':
      return googleErrorText(error.code, t) ?? error.code
    case 'exit':
      return `process.exit(${error.code})`
    case 'unsettled':
      return t.errors.unsettled
    case 'crashed':
      return crashText(error.message, t) ?? errorText(error.message)
    default:
      return t.errors.error
  }
}

const DOCUMENT_PREFIX = String.raw`projects\/[^/\s]+\/databases\/[^/\s]+\/documents\/?`
/**
 * Google's texts that end with a document name: everything after it is the name to the end. An ID can hold spaces,
 * quotes, parentheses and line breaks alike.
 */
const ENDS_WITH_NAME = new RegExp(`((?:No document to update|Document already exists): )${DOCUMENT_PREFIX}([\\s\\S]*)$`)
/**
 * Text in double quotes, which may be a document name or a short path (as in the SDK's
 * `must point to a collection, but was "users/kim"`). Matches all of them so that the pairs do not shift.
 */
const QUOTED = new RegExp(`"(?:${DOCUMENT_PREFIX})?([^"\\n]*)"`, 'g')
/** Other document names. Where they end is unknown, so only up to a space or punctuation. */
const DOCUMENT_NAME = new RegExp(`${DOCUMENT_PREFIX}([^\\s'",;)\\]]*)`, 'g')

/** Error text → text to attach to the question. IDs in document paths become `{id}`, and URLs are taken out. */
export function errorText(message: string): string {
  const masked = message
    .replace(/\bhttps?:\/\/[^\s"]+/g, '')
    .replace(ENDS_WITH_NAME, (_match, head: string, path: string) => head + maskedPath(path))
    .replace(QUOTED, (_match, path: string) => `"${maskedPath(path)}"`)
    .replace(DOCUMENT_NAME, (_match, path: string) => maskedPath(path))

  return Array.from(plainForGemini(masked)).slice(0, ERROR_LIMIT).join('')
}

function maskedPath(path: string): string {
  return path
    .split('/')
    .map((segment, index) => (index % 2 === 1 ? ID_SLOT : segment))
    .join('/')
}

/**
 * Keeps characters from disappearing when the console renders markdown: replaces characters that could become
 * backticks, links, HTML or character references, and folds whitespace into one space.
 */
export function plainForGemini(text: string): string {
  return text
    .replace(/`/g, "'")
    .replace(/\]\(/g, '] (')
    .replace(/</g, '‹')
    .replace(/&/g, '＆')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Failures Google gave for a moment or because of a limit, and the user's permissions. The code may be right. */
const NOT_CODE = new Set([
  'PERMISSION_DENIED',
  'UNAUTHENTICATED',
  'RESOURCE_EXHAUSTED',
  'UNAVAILABLE',
  'INTERNAL',
  'ABORTED',
  'UNKNOWN',
  'CANCELLED',
  'DEADLINE_EXCEEDED',
])
/** NOT_FOUND of a missing database. Its code is the same as that of a missing document. */
const NO_DATABASE = /\bThe database \S+ does not exist\b/

/**
 * Whether Gemini can fix that error in the code. Permissions, limits, the network, indexes, read-only and failures of
 * the runner are not about the code.
 */
export function isCodeError(error: JsQueryError | null): boolean {
  switch (error?.kind) {
    case 'syntax':
    case 'unavailable':
    case 'unsettled':
      return true
    case 'exception':
      return error.indexUrl === null && !NOT_CODE.has(error.code ?? '') && !NO_DATABASE.test(error.message)
    default:
      return false
  }
}
