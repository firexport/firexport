import type { Messages } from '../../../../utils/i18n/messages/en'
import type { CategoryLabel, SeriesLabel } from './aggregate'
import type { SpecValue, TimeUnit } from './spec'
import { CREATE_TIME_COLUMN, ID_COLUMN, MONGO_ID_FIELD, UPDATE_TIME_COLUMN } from './table'

// The **text** seen in a chart (2026-12-15, result charts). The aggregation (aggregate.ts) does not make text: it
// returns the names of categories and series as `CategoryLabel` and `SeriesLabel`, and here they are turned into text
// in the language. The screen (render/) and the export (exportChart.ts) use the same functions, so the text in the
// picture and in the copied data is the same.
//
// Dates and numbers are not put together by hand; `Intl` gets the tag of the language (`t.intl`). Korean "month, day
// (weekday)" and English "Thu, December 3" are not written separately in the message tables. The time zone is the
// browser's: the aggregation cuts buckets in the browser's time zone (header comment of aggregate.ts).
//
// This file knows nothing about the DOM.

const dateFormats = new Map<string, Intl.DateTimeFormat>()
const numberFormats = new Map<string, Intl.NumberFormat>()

/**
 * A formatter for the same language and shape is made only once, because it is called for every tick and every point.
 */
function dateFormat(intl: string, name: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${intl}|${name}`
  let format = dateFormats.get(key)

  if (format === undefined) {
    format = new Intl.DateTimeFormat(intl, options)
    dateFormats.set(key, format)
  }

  return format
}

function numberFormat(intl: string, name: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${intl}|${name}`
  let format = numberFormats.get(key)

  if (format === undefined) {
    format = new Intl.NumberFormat(intl, options)
    numberFormats.set(key, format)
  }

  return format
}

// ---------------------------------------------------------------------------
// Names of columns and values
// ---------------------------------------------------------------------------

/**
 * The name of a column. A field is its path text as it is (`a.b`). The document ID and the two timestamps use the
 * header names of the console's table and of the export file, and are not translated (they have to match the column
 * names in the file). The document ID of a MongoDB compatibility result is `_id`.
 */
export function columnName(key: string): string {
  switch (key) {
    case ID_COLUMN:
      return 'Document ID'
    case CREATE_TIME_COLUMN:
      return 'Create Time'
    case UPDATE_TIME_COLUMN:
      return 'Update Time'
    case MONGO_ID_FIELD:
      return '_id'
    default:
      return key
  }
}

/**
 * The name of one value: "Sum of amount". "Count" for a row count, and just the column name when there is no
 * aggregation.
 */
export function valueName(t: Messages, value: SpecValue): string {
  if (value.column === null) {
    return t.resultChart.rowCount
  }

  const name = columnName(value.column)

  switch (value.agg) {
    case 'sum':
      return t.resultChart.aggOf.sum(name)
    case 'avg':
      return t.resultChart.aggOf.avg(name)
    case 'count':
      return t.resultChart.aggOf.count(name)
    case 'count_distinct':
      return t.resultChart.aggOf.countDistinct(name)
    case 'min':
      return t.resultChart.aggOf.min(name)
    case 'max':
      return t.resultChart.aggOf.max(name)
    default:
      return name
  }
}

/** What it is grouped by: "by day" for time, otherwise "by status". */
export function byName(t: Messages, x: { column: string | null; isTime: boolean; unit: TimeUnit | null }): string {
  if (x.isTime && x.unit !== null) {
    return t.resultChart.by[x.unit]
  }

  return x.column === null ? '' : t.resultChart.byColumn(columnName(x.column))
}

// ---------------------------------------------------------------------------
// Time buckets
// ---------------------------------------------------------------------------

/** The number of the quarter (1 to 4). */
export function quarterOf(time: number): number {
  return Math.floor(new Date(time).getMonth() / 3) + 1
}

/**
 * The name of a time bucket: the title of the tooltip and the first cell of the copied data. `withYear` says whether to
 * write the year too (when the result spans several years or is not from this year; the caller decides with
 * `needsYear`). Month, quarter and year units always include the year.
 */
export function bucketName(t: Messages, time: number, unit: TimeUnit, withYear: boolean): string {
  const year = withYear ? ({ year: 'numeric' } as const) : {}

  switch (unit) {
    case 'hour':
      return dateFormat(t.intl, `hour${withYear}`, {
        ...year,
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(time)
    case 'day':
      return dateFormat(t.intl, `day${withYear}`, { ...year, month: 'long', day: 'numeric', weekday: 'short' }).format(
        time,
      )
    case 'week': {
      const start = new Date(time)
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)

      return dateFormat(t.intl, `week${withYear}`, { ...year, month: 'long', day: 'numeric' }).formatRange(start, end)
    }
    case 'month':
      return dateFormat(t.intl, 'month', { year: 'numeric', month: 'long' }).format(time)
    case 'quarter':
      return t.resultChart.quarterOfYear(new Date(time).getFullYear(), quarterOf(time))
    default:
      return dateFormat(t.intl, 'year', { year: 'numeric' }).format(time)
  }
}

/** Whether the names of the time buckets need the year: they span several years or are not from this year. */
export function needsYear(times: readonly number[], now: number = Date.now()): boolean {
  if (times.length === 0) {
    return false
  }

  const first = new Date(times[0] as number).getFullYear()
  const last = new Date(times[times.length - 1] as number).getFullYear()

  return first !== last || first !== new Date(now).getFullYear()
}

/** The short texts of axis ticks: what the tick stands for (render/axis.ts chooses). */
export type TickLevel = 'hour' | 'day' | 'month' | 'quarter' | 'year'

export function tickName(t: Messages, time: number, level: TickLevel): string {
  switch (level) {
    case 'hour':
      return dateFormat(t.intl, 'tick-hour', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time)
    case 'day':
      return dateFormat(t.intl, 'tick-day', { month: 'short', day: 'numeric' }).format(time)
    case 'month':
      return dateFormat(t.intl, 'tick-month', { month: 'short' }).format(time)
    case 'quarter':
      return t.resultChart.quarter(quarterOf(time))
    default:
      return dateFormat(t.intl, 'tick-year', { year: 'numeric' }).format(time)
  }
}

/** One point in time (a point of a scatter chart): the date and the time to the minute. */
export function formatTime(intl: string, time: number): string {
  return dateFormat(intl, 'time', { dateStyle: 'medium', timeStyle: 'short' }).format(time)
}

/** The time of the run: the `14:03` of the basis line. */
export function clockOf(intl: string, time: number): string {
  return dateFormat(intl, 'clock', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time)
}

// ---------------------------------------------------------------------------
// Categories and series
// ---------------------------------------------------------------------------

/**
 * The name of a value that is an empty string. An empty string is not 'no value' (the field does contain `""`), so it
 * is written as two quotes, the way the console writes it. Left as it is, the legend and the axis would have a slot
 * without a name (seen in the real console, 2026-12-15).
 */
const EMPTY_STRING_NAME = '""'

/**
 * The name of a category: the title of the tooltip, the legend, the copied data. A time bucket is written with `unit`.
 */
export function categoryName(t: Messages, label: CategoryLabel, unit: TimeUnit | null, withYear: boolean): string {
  switch (label.kind) {
    case 'text':
      return label.text === '' ? EMPTY_STRING_NAME : label.text
    case 'time':
      return bucketName(t, label.time, unit ?? 'day', withYear)
    case 'value':
      return valueName(t, label.value)
    case 'empty':
      return t.resultChart.emptyValue
    default:
      return t.resultChart.other
  }
}

/** The name of a series. The single unnamed series (bars without an X) is an empty string. */
export function seriesName(t: Messages, label: SeriesLabel): string {
  switch (label.kind) {
    case 'value':
      return valueName(t, label.value)
    case 'text':
      return label.text === '' ? EMPTY_STRING_NAME : label.text
    case 'empty':
      return t.resultChart.emptyValue
    case 'other':
      return t.resultChart.other
    default:
      return ''
  }
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/**
 * The number on an axis tick. From 10,000 up it is shortened (`400K` in English; Korean counts in ten-thousands, so
 * 400,000 is written as 40 of that unit).
 */
export function formatTick(intl: string, value: number): string {
  return Math.abs(value) >= 10_000
    ? numberFormat(intl, 'compact', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
    : numberFormat(intl, 'plain', { maximumFractionDigits: 3 }).format(value)
}

/** One big number (the center of a donut, a value label), shortened. */
export function formatCompact(intl: string, value: number): string {
  return numberFormat(intl, 'compact', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

/**
 * One value: tooltips and the number chart. `–` if there is no value. If a cell holds an integer above 2^53 as it is,
 * the original text (`exact`) is written, because converting it to a number would make the last digits wrong.
 */
export function formatValue(intl: string, value: number | null | undefined, exact: string | null = null): string {
  if (exact !== null) {
    return exact
  }

  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '–'
  }

  return numberFormat(intl, 'value', { maximumFractionDigits: 2 }).format(value)
}

/**
 * A range of numbers: the title of a histogram tooltip (`1,000~2,000`). `Intl` decides the range separator for each
 * language.
 */
export function formatRange(intl: string, from: number, to: number): string {
  const format = numberFormat(intl, 'range', { maximumFractionDigits: 6 }) as Intl.NumberFormat & {
    formatRange?: (start: number, end: number) => string
  }

  try {
    if (typeof format.formatRange === 'function') {
      return format.formatRange(from, to)
    }
  } catch {
    // Throws if the end is smaller than the start. Falls back to the text joined by hand below.
  }

  return `${format.format(from)} – ${format.format(to)}`
}

/** A percentage tick: `25%` (takes 0 to 100). */
export function formatPercent(intl: string, value: number): string {
  return numberFormat(intl, 'percent', { style: 'percent', maximumFractionDigits: 0 }).format(value / 100)
}

/** Shortens a long name for axis ticks and the legend. Shows up to `max` characters, and a longer one ends with `…`. */
export function shorten(text: string, max: number): string {
  const chars = Array.from(text)

  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text
}

/**
 * The name in the legend and the value after it (the percentage of a donut). The name is shortened first and the value
 * added after, so that a long name does not push the percentage out. Shared by the legend on screen and the saved
 * picture.
 */
export function legendText(name: string, detail: string | undefined): string {
  return detail === undefined ? name : `${name} ${detail}`
}

/**
 * Shortens a long name to fit a width: above `maxWidth` pixels (an estimate, `textWidth`) it ends with `…`. Used for
 * the category names of horizontal bars.
 */
export function fitText(text: string, maxWidth: number): string {
  if (textWidth(text) <= maxWidth) {
    return text
  }

  let width = textWidth('…')
  let fitted = ''

  for (const char of text) {
    const next = textWidth(char)

    if (width + next > maxWidth) {
      break
    }

    width += next
    fitted += char
  }

  return `${fitted}…`
}

/**
 * Estimated width of text (in pixels, 11px font), used to tell whether tick labels overlap. It is not measured because
 * it has to be known before drawing, and measuring SVG text inside a shadow tree would take one more draw. Hangul, Han
 * characters and kana are square, and the rest are a little over half that.
 */
export function textWidth(text: string): number {
  let width = 0

  for (const char of text) {
    width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 11 : 6.4
  }

  return width
}
