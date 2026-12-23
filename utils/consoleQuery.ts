// The **URL grammar** of the console's query builder: reads the `query` text that the console writes into the URL when
// it runs a query as a list of clauses (`parseQuery`), and reads the project and database from a console URL
// (`readConsoleDatabase`). It comes from **observation**, not from the console's documentation, and was first worked
// out on 2026-09-24 (it belonged to the query history feature. That feature was removed on 2026-10-23 and only this
// parser stayed; its old place was `utils/queryHistory.ts`).
//
// Callers: `firestore/useApp.tsx` uses it to tell whether the query being exported is a COUNT aggregation. An unknown
// shape is null, and callers do not guess about it (the COUNT check takes null as not a COUNT). It does **not throw**.
// Analytics sends this query only through the masking functions at the end (`maskQueryText`, `maskQueryInUrl`,
// 2026-12-23), which replace the filter values.
// Quick queries (2026-10-23) **write** the same grammar (`firestore/quickQuery/encode.ts`, whose tests read it back
// with this parser) and use `readConsoleDatabase` to read where a quick query belongs (project and database)
// (`firestore/quickQuery/useQuickQueries.ts`).

/**
 * Reads the project and database from a console URL of the shape `…/project/{p}/firestore/databases/{db}/data/…`. Null
 * if it cannot be read. For the database, `-default-` in the URL becomes `(default)`.
 *
 * It reads the same segments as `readDatabasePrefix` in `firestore/util.ts`, but that one builds the cache key shape
 * (`projects/…/databases/…`), while this one gives the two names to show to the user. It lives in `utils/` so that it
 * can be used without pulling in the content script's console DOM modules.
 */
export function readConsoleDatabase(url: URL): { project: string; database: string } | null {
  const segments = url.pathname.split('/')
  const projectAt = segments.indexOf('project')
  const databasesAt = segments.indexOf('databases')
  const project = projectAt >= 0 ? segments[projectAt + 1] : undefined
  const database = databasesAt >= 0 ? segments[databasesAt + 1] : undefined

  if (!project || !database) {
    return null
  }

  const decodedDatabase = safeDecode(database)

  return { project: safeDecode(project), database: decodedDatabase === '-default-' ? '(default)' : decodedDatabase }
}

// ---------------------------------------------------------------------------
// The query string: the shape the console writes into `query` of the URL
//
// The grammar was worked out on 2026-09-24 from URLs made by the console. It is **observed**, not taken from the
// console's documentation: for an unknown operator or type its code is kept as it is, and if the shape does not match
// at all (unknown clauses included) null is returned.
//
//   query  := N ('|' clause)*                   N is the number of clauses
//   clause := 'LIM' '|' lp                        limit
//           | 'COU'                               count the results (no argument)
//           | 'WH' '|' '1' '|' lp '|' OP '|' val  WHERE; the second token was 1 in everything seen
//           | 'ORD' '|' lp '|' ('ASC' | 'DESC')   sort
//   val    := 'ARR' '|' n ('|' TYPE '|' lp){n}    array values, as for in
//           | TYPE '|' lp
//   lp     := length '/' that many characters   the length protects `|` and `/` inside a value
//
// Seen: OP = EQ NEQ LT LTE GT GTE AC IN, TYPE = STR KEY BL NUM NULL TS (KEY is the base64url of a document ID, for a
// `__name__` filter).
// ---------------------------------------------------------------------------

export type QueryClause =
  | { kind: 'limit'; value: string }
  | { kind: 'count' }
  | { kind: 'where'; field: string; op: string; value: string }
  | { kind: 'orderBy'; field: string; direction: string }

/** Turns the string the console wrote into `query` into a list of clauses. Null if the shape does not match. */
export function parseQuery(query: string): QueryClause[] | null {
  const cursor = new QueryCursor(query)
  const count = cursor.token()

  if (count === null || !/^\d+$/.test(count)) {
    return null
  }

  const clauses: QueryClause[] = []

  while (!cursor.done) {
    const clause = cursor.token()

    if (clause === 'LIM') {
      const value = cursor.lengthPrefixed()

      if (value === null) {
        return null
      }

      clauses.push({ kind: 'limit', value })
    } else if (clause === 'COU') {
      clauses.push({ kind: 'count' })
    } else if (clause === 'WH') {
      const one = cursor.token()
      const field = cursor.lengthPrefixed()
      const op = cursor.token()
      const value = readValue(cursor)

      if (one === null || field === null || op === null || value === null) {
        return null
      }

      clauses.push({ kind: 'where', field, op, value })
    } else if (clause === 'ORD') {
      const field = cursor.lengthPrefixed()
      const direction = cursor.token()

      if (field === null || direction === null) {
        return null
      }

      clauses.push({ kind: 'orderBy', field, direction })
    } else {
      return null
    }
  }

  return clauses.length === Number(count) ? clauses : null
}

/**
 * Turns one value into readable text: strings get quotes, document IDs (KEY) are decoded from base64url, and arrays
 * become `[a, b]`.
 */
function readValue(cursor: QueryCursor): string | null {
  const type = cursor.token()

  if (type === null) {
    return null
  }

  if (type === 'ARR') {
    const size = cursor.token()

    if (size === null || !/^\d+$/.test(size)) {
      return null
    }

    const items: string[] = []

    for (let i = 0; i < Number(size); i += 1) {
      const item = readValue(cursor)

      if (item === null) {
        return null
      }

      items.push(item)
    }

    return `[${items.join(', ')}]`
  }

  const raw = cursor.lengthPrefixed()

  if (raw === null) {
    return null
  }

  return formatValue(type, raw)
}

function formatValue(type: string, raw: string): string {
  if (type === 'STR') {
    return JSON.stringify(raw)
  }

  if (type === 'NULL') {
    return 'null'
  }

  if (type === 'KEY') {
    const decoded = decodeBase64Url(raw)

    return decoded === null ? raw : JSON.stringify(decoded)
  }

  return raw
}

/**
 * The console's KEY values are base64url with `.` as the padding (`cHJp…bnRz.`). Null if it cannot be decoded.
 *
 * Why the characters are not checked with a regular expression: a `/` inside a character class broke the whole smoke
 * test of the onboarding demo (removed on 2026-11-23). happy-dom's module compiler is a scanner that knows nothing of
 * regular expressions, so it read that `/` as the end of one (it happened right here on 2026-09-24). It ran fine in a
 * browser; only our smoke test could not read it.
 */
function decodeBase64Url(raw: string): string | null {
  const base64 = raw.replace(/\./g, '=').replace(/-/g, '+').replace(/_/g, '/')

  if (!isBase64Alphabet(base64)) {
    return null
  }

  try {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)

    // Control characters mean that this is not a document ID but something else decoded by mistake.
    return hasControlCharacter(text) ? null : text
  } catch {
    return null
  }
}

/**
 * A cursor that reads the query text. It is used by `parseQuery` in this file and by "Save current filter" of quick
 * queries (firestore/quickQuery/encode.ts), which reads the same text together with its types.
 */
export class QueryCursor {
  private position = 0

  constructor(private readonly text: string) {}

  get done(): boolean {
    return this.position >= this.text.length
  }

  /** Up to the next `|`. Null at the end. */
  token(): string | null {
    if (this.done) {
      return null
    }

    const end = this.text.indexOf('|', this.position)
    const token = end < 0 ? this.text.slice(this.position) : this.text.slice(this.position, end)

    this.position = end < 0 ? this.text.length : end + 1

    return token
  }

  /**
   * `length/text`: reads that many characters and skips the following `|`. Null if the length does not fit, or if what
   * follows is neither `|` nor the end.
   */
  lengthPrefixed(): string | null {
    const slash = this.text.indexOf('/', this.position)

    if (slash < 0) {
      return null
    }

    const digits = this.text.slice(this.position, slash)

    if (!/^\d+$/.test(digits)) {
      return null
    }

    const start = slash + 1
    const end = start + Number(digits)

    if (end > this.text.length) {
      return null
    }

    const value = this.text.slice(start, end)

    if (end === this.text.length) {
      this.position = end
      return value
    }

    if (this.text[end] !== '|') {
      return null
    }

    this.position = end + 1

    return value
  }
}

// ---------------------------------------------------------------------------
// Masking the filter values for analytics (2026-12-23)
//
// `query` of the `export` event and `query` inside `$current_url` go out without the values, for example
//   2|LIM|3/100|WH|1|5/email|EQ|STR|20/jane.doe@example.com
//   2|LIM|3/100|WH|1|5/email|EQ|STR|20/xxxx.xxx@xxxxxxx.xxx
// Clauses, field names, operators, value types, the limit and the order stay, and so do the length and the punctuation
// of a value: they tell what kind of query it was.
//
// This reads **more strictly than `parseQuery`**. Only text whose place is known goes through: a token has to be one of
// the codes below, and anything else ends the reading, because an unknown token could be a value. What was read up to
// there is kept and `unread` is true. The original is never returned instead.
// ---------------------------------------------------------------------------

/** A query without its filter values. `unread` means that the text did not match the grammar and was cut there. */
export type MaskedQuery = { query: string; unread: boolean }

const DIGITS = /^\d+$/
/** `NIN` and `ACA` are the two that quick queries write (`OP_CODES` in firestore/quickQuery/encode.ts). */
const OPERATORS: readonly string[] = ['EQ', 'NEQ', 'LT', 'LTE', 'GT', 'GTE', 'AC', 'IN', 'NIN', 'ACA']
const VALUE_TYPES: readonly string[] = ['STR', 'KEY', 'BL', 'NUM', 'NULL', 'TS']
const DIRECTIONS: readonly string[] = ['ASC', 'DESC']

/**
 * Everything except punctuation, symbols, spaces and control characters: the letters of every language, their
 * combining marks, digits, and characters this browser does not know yet.
 *
 * Unicode files some letters under symbols, and they are masked too: circled, squared and parenthesized letters (`Ⓙ`,
 * `㈜`, `㉮`), Braille, and the radicals that text copied out of a PDF can have in place of the real characters (`⾦`).
 */
const MASKED_CHARACTER =
  /[\p{Alphabetic}\p{Radical}\u249c-\u24e9\u2800-\u28ff\u3200-\u33ff\u{1f110}-\u{1f1ad}\u{1f200}-\u{1f251}]|[^\p{P}\p{S}\p{Z}\p{Cc}\p{Cf}]/gu
const NUMERIC_CHARACTER = /\p{N}/u

/** Digits become `0` and the other characters `x`. The length of the JS string stays the same. */
function maskValue(text: string): string {
  return text.replace(MASKED_CHARACTER, (char) => (NUMERIC_CHARACTER.test(char) ? '0' : 'x').repeat(char.length))
}

/**
 * Masks the filter values in the text of `query`, as `searchParams.get('query')` gives it.
 *
 * When a value or a field name contains `%`, the text is encoded once more: the console decodes `query` one more time
 * and counts the lengths in that text (`builderUrlWith` in firestore/quickQuery/encode.ts). So it is decoded, masked
 * and encoded again. If it cannot be read that way, it is read as it is (the same order as `builderCurrentFilter`).
 */
export function maskQueryText(text: string): MaskedQuery {
  const decoded = decodeOnce(text)

  if (decoded === null || decoded === text) {
    return maskClauses(text)
  }

  const masked = maskClauses(decoded)

  if (masked.unread) {
    const plain = maskClauses(text)

    if (!plain.unread) {
      return plain
    }
  }

  // A `|` left in the text means that only `%` was escaped (our own quick queries). Otherwise all of it was encoded.
  return {
    query: text.includes('|') ? masked.query.replace(/%/g, '%25') : encodeURIComponent(masked.query),
    unread: masked.unread,
  }
}

/**
 * Masks the filter values in the `query` parameter of a URL. Only that parameter is written again: putting the whole
 * search string together again would change the encoding of the others.
 */
export function maskQueryInUrl(url: string): { url: string; unread: boolean } {
  const hashAt = url.indexOf('#')
  const end = hashAt < 0 ? url.length : hashAt
  const searchAt = url.slice(0, end).indexOf('?')

  if (searchAt < 0) {
    return { url, unread: false }
  }

  let unread = false

  const params = url
    .slice(searchAt + 1, end)
    .split('&')
    .map((param) => {
      const text = new URLSearchParams(param).get('query')

      if (text === null) {
        return param
      }

      const masked = maskQueryText(text)

      unread ||= masked.unread

      return masked.query === text ? param : `query=${encodeURIComponent(masked.query)}`
    })

  return { url: `${url.slice(0, searchAt + 1)}${params.join('&')}${url.slice(end)}`, unread }
}

function maskClauses(text: string): MaskedQuery {
  const cursor = new QueryCursor(text)
  const count = cursor.token()

  if (count === null || !DIGITS.test(count)) {
    return { query: '', unread: text !== '' }
  }

  const read = [count]
  let clauses = 0

  let unread = false

  while (!cursor.done && !unread) {
    unread = !readMaskedClause(cursor, read)
    clauses += unread ? 0 : 1
  }

  unread ||= clauses !== Number(count)

  // With no clause behind it, the number may not be a count at all, and then it would be the original text.
  return { query: unread && read.length === 1 ? '' : read.join('|'), unread }
}

/** Reads one clause into `read`, its value masked. False at the first token that is not known. */
function readMaskedClause(cursor: QueryCursor, read: string[]): boolean {
  const kind = cursor.token()

  if (kind === 'COU') {
    read.push(kind)
    return true
  }

  if (kind === 'LIM') {
    read.push(kind)

    const limit = cursor.lengthPrefixed()

    if (limit === null || !DIGITS.test(limit)) {
      return false
    }

    read.push(lengthPrefixed(limit))

    return true
  }

  if (kind === 'WH') {
    read.push(kind)

    return (
      readKnown(cursor, read, ['1']) &&
      readField(cursor, read) &&
      readKnown(cursor, read, OPERATORS) &&
      readMaskedValue(cursor, read)
    )
  }

  if (kind === 'ORD') {
    read.push(kind)

    return readField(cursor, read) && readKnown(cursor, read, DIRECTIONS)
  }

  return false
}

function readKnown(cursor: QueryCursor, read: string[], known: readonly string[]): boolean {
  const token = cursor.token()

  if (token === null || !known.includes(token)) {
    return false
  }

  read.push(token)

  return true
}

function readField(cursor: QueryCursor, read: string[]): boolean {
  const field = cursor.lengthPrefixed()

  if (field === null) {
    return false
  }

  read.push(lengthPrefixed(field))

  return true
}

/** One value, or the elements of `ARR|n|…`, each masked on its own. */
function readMaskedValue(cursor: QueryCursor, read: string[]): boolean {
  const type = cursor.token()

  if (type === 'ARR') {
    const size = cursor.token()

    if (size === null || !DIGITS.test(size)) {
      return false
    }

    read.push(type, size)

    for (let i = 0; i < Number(size); i += 1) {
      if (!readMaskedValue(cursor, read)) {
        return false
      }
    }

    return true
  }

  if (type === null || !VALUE_TYPES.includes(type)) {
    return false
  }

  const value = cursor.lengthPrefixed()

  if (value === null) {
    return false
  }

  read.push(type, lengthPrefixed(maskValue(value)))

  return true
}

function lengthPrefixed(text: string): string {
  return `${text.length}/${text}`
}

function decodeOnce(text: string): string | null {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}

/** Whether the text has only base64 characters (letters, digits, `+`, `/`) and at most two `=` at the end. */
function isBase64Alphabet(text: string): boolean {
  const body = text.endsWith('==') ? text.slice(0, -2) : text.endsWith('=') ? text.slice(0, -1) : text

  for (const char of body) {
    const isAlphanumeric = (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')

    if (!isAlphanumeric && char !== '+' && char !== '/') {
      return false
    }
  }

  return true
}

function hasControlCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0

    if (code < 0x20 || code === 0x7f) {
      return true
    }
  }

  return false
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}
