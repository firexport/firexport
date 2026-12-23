import {
  CELL_BOOLEAN,
  CELL_EMPTY,
  CELL_MAP,
  CELL_NUMBER,
  CELL_OTHER,
  CELL_REFERENCE,
  CELL_STRING,
  CELL_TIME,
  leafNameOf,
} from './table'
import type { ChartTable, ColumnRole, TableColumn } from './table'

// Column profile and semantic types (2026-12-15, result charts): column profiling adapted to Firestore value types.
//
// For each column it computes the dominant type, the count, the number of distinct values, the number of empty values,
// the min, the max and the average string length, and puts a semantic type on top. The rule suggestions (recommend.ts)
// and the profile sent to Gemini (gemini.ts) see only this. Row values do not leave this file.
//
// ## Mixed types
//
// In Firestore one field can hold mixed types. The type of **at least 90%** of the non-empty values becomes the
// column's type, and the rest are counted as `excluded` (the chart reports them as "3 values of another type left
// out"). If no type reaches 90%, the column is not used (`unused`).
//
// ## Semantic types: the first match from the top
//
//   Identifier       document ID and references (whatever the name). The name is id, uuid or uid, or its last word is id, uuid or key. A string whose values look like UUIDs
//   Time             timestamps, document create and update times. A string where at least 90% are ISO dates. An integer named year, yr or 연도 (year) with values from 1900 to 2100
//   Code category    the last word of the name is code, type, status or zip (even for a number)
//   Ratio measure    a number with rate, ratio, pct, percent, avg, mean, price, score, 율 or 률 (rate), 평균 (average) or 단가 (unit price) in its name. With total, sum, 총 (total) or 합계 (sum) it is a plain measure
//   Measure          any other number
//   Ordinal category the values match the dictionaries of weekdays, month names or quarters
//   Category         a string or boolean with an average length of at most 40 characters
//   Long text        a string with an average length above 40 characters
//
// Name rules look at **whole words** (`paid` and `valid` are not identifiers, and `generated` is not a ratio): names
// are cut at camelCase, snake_case and digit boundaries. `uid` is included because it is Firebase's convention for user
// IDs.
//
// This file is pure functions that know nothing about the DOM or storage.

/** The dominant type of the column. */
export type ValueKind = 'number' | 'time' | 'string' | 'boolean' | 'reference' | 'unused'

export type SemanticType =
  | 'identifier'
  | 'time'
  | 'code'
  | 'ratio'
  | 'measure'
  | 'ordinal'
  | 'category'
  | 'text'
  | 'unused'

export type ColumnProfile = {
  key: string
  role: ColumnRole
  kind: ValueKind
  semantic: SemanticType
  /** Number of values used: the values of the dominant type (for a string time column, the values read as dates). */
  count: number
  /** Number of empty values (null or missing field). */
  empty: number
  /** Number of values not used because their type differs. */
  excluded: number
  /** Number of distinct values among the values used. */
  distinct: number
  /** The min and max of a number or time column. null otherwise. */
  min: number | null
  max: number | null
  /**
   * The mean absolute value of a number column, to compare the scales of measures (the factor of 10 rule). null
   * otherwise.
   */
  meanAbs: number | null
  hasNegative: boolean
  /** The average length of a string or reference column (a document ID is a reference too). null otherwise. */
  avgLength: number | null
  /** Milliseconds for each row of a time column (NaN if missing). null for a column that is not time. */
  times: Float64Array | null
  /** Values of an ordinal category → their natural order (weekdays start on Monday). null otherwise. */
  ordinal: Map<string, number> | null
}

export type TableProfile = {
  rowCount: number
  columns: ColumnProfile[]
  byKey: Map<string, ColumnProfile>
}

/** The ratio at which a type counts as dominant. */
const DOMINANT_RATIO = 0.9

/** The average length that separates a category from long text. */
const CATEGORY_MAX_LENGTH = 40

export function profileTable(table: ChartTable): TableProfile {
  const columns = table.columns.map((column) => profileColumn(column, table.rowCount))

  return { rowCount: table.rowCount, columns, byKey: new Map(columns.map((column) => [column.key, column])) }
}

/** @internal Exported for tests only (the runtime goes through `profileTable`). */
export function profileColumn(column: TableColumn, rowCount: number): ColumnProfile {
  const counts = new Array<number>(8).fill(0)

  for (let row = 0; row < rowCount; row += 1) {
    const type = column.types[row] ?? CELL_EMPTY

    counts[type] = (counts[type] ?? 0) + 1
  }

  const empty = counts[CELL_EMPTY] ?? 0
  const filled = rowCount - empty
  let dominant = CELL_EMPTY
  let dominantCount = 0

  for (const type of [CELL_NUMBER, CELL_TIME, CELL_STRING, CELL_BOOLEAN, CELL_REFERENCE, CELL_MAP, CELL_OTHER]) {
    const count = counts[type] ?? 0

    if (count > dominantCount) {
      dominant = type
      dominantCount = count
    }
  }

  const base: ColumnProfile = {
    key: column.key,
    role: column.role,
    kind: 'unused',
    semantic: 'unused',
    count: 0,
    empty,
    excluded: filled,
    distinct: 0,
    min: null,
    max: null,
    meanAbs: null,
    hasNegative: false,
    avgLength: null,
    times: null,
    ordinal: null,
  }

  if (filled === 0 || dominantCount / filled < DOMINANT_RATIO || dominant === CELL_MAP || dominant === CELL_OTHER) {
    return base
  }

  const excluded = filled - dominantCount
  const name = leafNameOf(column.key)

  if (dominant === CELL_NUMBER) {
    return profileNumbers(column, rowCount, { ...base, kind: 'number', count: dominantCount, excluded }, name)
  }

  if (dominant === CELL_TIME) {
    return profileTimes(column, rowCount, { ...base, kind: 'time', semantic: 'time', count: dominantCount, excluded })
  }

  if (dominant === CELL_BOOLEAN) {
    const seen = new Set<boolean>()

    for (let row = 0; row < rowCount; row += 1) {
      if (column.types[row] === CELL_BOOLEAN) {
        seen.add(column.values[row] === true)
      }
    }

    return {
      ...base,
      kind: 'boolean',
      semantic: isCodeName(name) ? 'code' : 'category',
      count: dominantCount,
      excluded,
      distinct: seen.size,
    }
  }

  if (dominant === CELL_REFERENCE) {
    const seen = new Set<string>()
    let totalLength = 0

    for (let row = 0; row < rowCount; row += 1) {
      if (column.types[row] === CELL_REFERENCE) {
        const value = column.values[row] as string

        seen.add(value)
        totalLength += value.length
      }
    }

    return {
      ...base,
      kind: 'reference',
      semantic: 'identifier',
      count: dominantCount,
      excluded,
      distinct: seen.size,
      avgLength: totalLength / dominantCount,
    }
  }

  return profileStrings(column, rowCount, { ...base, kind: 'string', count: dominantCount, excluded }, name)
}

function profileNumbers(column: TableColumn, rowCount: number, base: ColumnProfile, name: string): ColumnProfile {
  const seen = new Set<number>()
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  let sumAbs = 0
  let isAllIntegers = true

  for (let row = 0; row < rowCount; row += 1) {
    if (column.types[row] !== CELL_NUMBER) {
      continue
    }

    const value = column.values[row] as number

    seen.add(value)
    sumAbs += Math.abs(value)

    if (value < min) {
      min = value
    }

    if (value > max) {
      max = value
    }

    if (isAllIntegers && !Number.isInteger(value)) {
      isAllIntegers = false
    }
  }

  const profile: ColumnProfile = {
    ...base,
    distinct: seen.size,
    min,
    max,
    meanAbs: base.count > 0 ? sumAbs / base.count : 0,
    hasNegative: min < 0,
  }

  if (column.role === 'id' || isIdentifierName(name)) {
    return { ...profile, semantic: 'identifier' }
  }

  if (isAllIntegers && isYearName(name) && min >= 1900 && max <= 2100) {
    const times = new Float64Array(rowCount).fill(Number.NaN)

    for (let row = 0; row < rowCount; row += 1) {
      if (column.types[row] === CELL_NUMBER) {
        times[row] = new Date(column.values[row] as number, 0, 1).getTime()
      }
    }

    return {
      ...profile,
      semantic: 'time',
      times,
      min: new Date(min, 0, 1).getTime(),
      max: new Date(max, 0, 1).getTime(),
      meanAbs: null,
      hasNegative: false,
    }
  }

  if (isCodeName(name)) {
    return { ...profile, semantic: 'code' }
  }

  return { ...profile, semantic: isRatioName(name) ? 'ratio' : 'measure' }
}

function profileTimes(column: TableColumn, rowCount: number, base: ColumnProfile): ColumnProfile {
  const times = new Float64Array(rowCount).fill(Number.NaN)
  const seen = new Set<number>()
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  for (let row = 0; row < rowCount; row += 1) {
    if (column.types[row] !== CELL_TIME) {
      continue
    }

    const value = column.values[row] as number

    times[row] = value
    seen.add(value)

    if (value < min) {
      min = value
    }

    if (value > max) {
      max = value
    }
  }

  return { ...base, distinct: seen.size, min, max, times }
}

function profileStrings(column: TableColumn, rowCount: number, base: ColumnProfile, name: string): ColumnProfile {
  const seen = new Set<string>()
  let totalLength = 0
  let uuids = 0

  for (let row = 0; row < rowCount; row += 1) {
    if (column.types[row] !== CELL_STRING) {
      continue
    }

    const value = column.values[row] as string

    seen.add(value)
    totalLength += value.length

    if (value.length === 36 && UUID_PATTERN.test(value)) {
      uuids += 1
    }
  }

  const profile: ColumnProfile = {
    ...base,
    distinct: seen.size,
    avgLength: base.count > 0 ? totalLength / base.count : 0,
  }

  if (column.role === 'id' || isIdentifierName(name) || uuids / base.count >= DOMINANT_RATIO) {
    return { ...profile, semantic: 'identifier' }
  }

  const asTime = stringTimes(column, rowCount, base.count)

  if (asTime !== null) {
    return {
      ...profile,
      semantic: 'time',
      count: asTime.count,
      excluded: base.excluded + (base.count - asTime.count),
      distinct: asTime.distinct,
      min: asTime.min,
      max: asTime.max,
      times: asTime.times,
    }
  }

  if (isCodeName(name)) {
    return { ...profile, semantic: 'code' }
  }

  const ordinal = ordinalOrderOf(seen)

  if (ordinal !== null) {
    return { ...profile, semantic: 'ordinal', ordinal }
  }

  return { ...profile, semantic: (profile.avgLength ?? 0) <= CATEGORY_MAX_LENGTH ? 'category' : 'text' }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * ISO date text: a date only, or a date and time (with `T` or a space); seconds, fraction and time zone are optional.
 */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/

/**
 * ISO date text → milliseconds. null if it is not a date.
 *
 * Without a time zone it is read in **this browser's time zone** (a date-only `2026-12-14` is midnight of that day).
 * The chart cuts time units in the browser's time zone, so a value with only a date falls into the bucket of that date.
 * `Date.parse` reads date-only text as UTC, which in western time zones puts it into the bucket of the day before.
 */
export function parseIsoDate(text: string): number | null {
  // Filters by length first, so the regular expression does not run on every long text.
  if (text.length < 10 || text.length > 35) {
    return null
  }

  const match = ISO_DATE.exec(text)

  if (match === null) {
    return null
  }

  const [, y, mo, d, h = '00', mi = '00', s = '00', fraction = '', zone] = match
  const year = Number(y)
  const month = Number(mo)
  const day = Number(d)
  const hour = Number(h)
  const minute = Number(mi)
  const second = Number(s)
  const millis = Number(fraction.slice(0, 3).padEnd(3, '0'))

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null
  }

  const date = new Date(0)

  if (zone === undefined) {
    date.setFullYear(year, month - 1, day)
    date.setHours(hour, minute, second, millis)

    // Date rolls a date that does not exist (February 30) over to the next month, so the result is compared with the
    // parts that were read.
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      return null
    }
  } else {
    date.setUTCFullYear(year, month - 1, day)
    date.setUTCHours(hour, minute, second, millis)

    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return null
    }

    if (zone !== 'Z') {
      const sign = zone.startsWith('-') ? -1 : 1
      const digits = zone.slice(1).replace(':', '')
      const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))

      date.setTime(date.getTime() - sign * offset * 60_000)
    }
  }

  const time = date.getTime()

  return Number.isNaN(time) ? null : time
}

/**
 * Whether a string column is a time column: if at least 90% can be read as ISO dates, returns the milliseconds for each
 * row. Otherwise null.
 */
function stringTimes(
  column: TableColumn,
  rowCount: number,
  count: number,
): { times: Float64Array; count: number; distinct: number; min: number; max: number } | null {
  if (count === 0) {
    return null
  }

  const times = new Float64Array(rowCount).fill(Number.NaN)
  const seen = new Set<number>()
  // Once more than this many could not be read, it is not time, and there is no need to look further.
  const allowedMisses = Math.floor(count * (1 - DOMINANT_RATIO) + 1e-9)
  let parsed = 0
  let misses = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY

  for (let row = 0; row < rowCount; row += 1) {
    if (column.types[row] !== CELL_STRING) {
      continue
    }

    const time = parseIsoDate(column.values[row] as string)

    if (time === null) {
      misses += 1

      if (misses > allowedMisses) {
        return null
      }

      continue
    }

    times[row] = time
    seen.add(time)
    parsed += 1

    if (time < min) {
      min = time
    }

    if (time > max) {
      max = time
    }
  }

  return parsed > 0 ? { times, count: parsed, distinct: seen.size, min, max } : null
}

/**
 * Cuts a name into words: camelCase (`unitPrice`), a word after an acronym (`userID`, `HTTPCode`), snake, kebab,
 * spaces, dots, and digit boundaries. All in lower case.
 *
 * @internal Exported for tests only.
 */
export function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .split(/[\s_\-.]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase())
}

const IDENTIFIER_NAMES = new Set(['id', 'uuid', 'uid'])
const IDENTIFIER_LAST_WORDS = new Set(['id', 'uuid', 'key'])

function isIdentifierName(name: string): boolean {
  const words = wordsOf(name)
  const last = words.at(-1)

  if (last === undefined) {
    return false
  }

  // A name that starts with an underscore, such as `_id`, also has just the one word `id`.
  return (words.length === 1 && IDENTIFIER_NAMES.has(last)) || (words.length > 1 && IDENTIFIER_LAST_WORDS.has(last))
}

/**
 * Whether it is an identifier whose name is id itself: the document ID column, and fields named just `id`, `uuid` or
 * `uid`. Such a column does not go in a category slot (its value differs in every row). Names such as `storeId` and
 * references are used like categories when there is no other category.
 */
export function isIdItself(profile: ColumnProfile): boolean {
  if (profile.role === 'id') {
    return true
  }

  const words = wordsOf(leafNameOf(profile.key))
  const [only] = words

  return words.length === 1 && only !== undefined && IDENTIFIER_NAMES.has(only)
}

const CODE_LAST_WORDS = new Set(['code', 'type', 'status', 'zip'])

function isCodeName(name: string): boolean {
  const last = wordsOf(name).at(-1)

  return last !== undefined && CODE_LAST_WORDS.has(last)
}

const YEAR_WORDS = new Set(['year', 'yr'])

function isYearName(name: string): boolean {
  return wordsOf(name).some((word) => YEAR_WORDS.has(word)) || name.includes('연도')
}

/** Text that marks a ratio when attached to the start or end of a word (`rates`, `percentage`, `unitprice`). */
const RATIO_STEMS = ['rate', 'ratio', 'pct', 'percent', 'avg', 'average', 'mean', 'price', 'score']
const RATIO_KOREAN_ENDS = ['율', '률']
const RATIO_KOREAN_PARTS = ['평균', '단가']
const TOTAL_KOREAN_PARTS = ['총', '합계']

function isRatioName(name: string): boolean {
  const words = wordsOf(name)

  if (
    words.some((word) => word === 'sum' || word.startsWith('total')) ||
    TOTAL_KOREAN_PARTS.some((part) => name.includes(part))
  ) {
    return false
  }

  return (
    words.some((word) => RATIO_STEMS.some((stem) => word.startsWith(stem) || word.endsWith(stem))) ||
    RATIO_KOREAN_ENDS.some((end) => name.endsWith(end)) ||
    RATIO_KOREAN_PARTS.some((part) => name.includes(part))
  )
}

/**
 * The nine languages (those of utils/i18n). The dictionaries of weekday and month names are built in these languages.
 */
const DICTIONARY_LOCALES = ['en', 'es', 'pt', 'ja', 'ko', 'fr', 'de', 'zh', 'zh-TW']

type OrdinalDictionaries = { weekdays: Map<string, number>; months: Map<string, number>; quarters: Map<string, number> }

let dictionaries: OrdinalDictionaries | null = null

function normalizeOrdinal(text: string): string {
  return text.trim().toLowerCase().replace(/\.$/, '')
}

/** The dictionaries of weekdays, months and quarters. Monday is 0 (weeks start on Monday). Built once, on first use. */
function ordinalDictionaries(): OrdinalDictionaries {
  if (dictionaries !== null) {
    return dictionaries
  }

  const weekdays = new Map<string, number>()
  const months = new Map<string, number>()
  const quarters = new Map<string, number>()

  for (const locale of DICTIONARY_LOCALES) {
    for (const width of ['long', 'short'] as const) {
      try {
        const weekday = new Intl.DateTimeFormat(locale, { weekday: width, timeZone: 'UTC' })
        const month = new Intl.DateTimeFormat(locale, { month: width, timeZone: 'UTC' })

        // 2024-01-01 is a Monday.
        for (let day = 0; day < 7; day += 1) {
          const key = normalizeOrdinal(weekday.format(new Date(Date.UTC(2024, 0, 1 + day))))

          if (!weekdays.has(key)) {
            weekdays.set(key, day)
          }
        }

        for (let index = 0; index < 12; index += 1) {
          const key = normalizeOrdinal(month.format(new Date(Date.UTC(2024, index, 1))))

          if (!months.has(key)) {
            months.set(key, index)
          }
        }
      } catch {
        // If this browser does not know a language, only the names of that language are missing.
      }
    }
  }

  for (let quarter = 0; quarter < 4; quarter += 1) {
    quarters.set(`q${quarter + 1}`, quarter)
    quarters.set(`${quarter + 1}q`, quarter)
    quarters.set(`${quarter + 1}분기`, quarter)
  }

  dictionaries = { weekdays, months, quarters }

  return dictionaries
}

/**
 * Value → order if all values are in one dictionary (weekdays, months, quarters). Otherwise null. With only one value
 * there is no order.
 */
function ordinalOrderOf(values: ReadonlySet<string>): Map<string, number> | null {
  if (values.size < 2 || values.size > 12) {
    return null
  }

  const { weekdays, months, quarters } = ordinalDictionaries()

  for (const dictionary of [weekdays, months, quarters]) {
    const order = new Map<string, number>()
    let isAllFound = true

    for (const value of values) {
      const position = dictionary.get(normalizeOrdinal(value))

      if (position === undefined) {
        isAllFound = false
        break
      }

      order.set(value, position)
    }

    if (isAllFound) {
      return order
    }
  }

  return null
}

/** Whether the column can go on the number axis (Y): it is numeric and not an identifier, a code or a year. */
export function isMeasure(profile: ColumnProfile): boolean {
  return profile.semantic === 'measure' || profile.semantic === 'ratio'
}

/** Whether the column can go on the category axis or in the split (identifiers are looked at separately). */
export function isCategory(profile: ColumnProfile): boolean {
  return profile.semantic === 'code' || profile.semantic === 'ordinal' || profile.semantic === 'category'
}
