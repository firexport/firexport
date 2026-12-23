// Console change detection (2026-12-21, docs/console-change-alerts.md). The moment it is **certain** that a response
// shape or screen element of the console that the extension relied on is off, one point name is sent to our server
// (`reportConsoleMiss`).
//
// This file is the pure part: the list of points, the summary of a response's shape, and the body that goes to the
// server. The interceptor (MAIN world) imports only this file too. The background does the sending
// (entrypoints/background/consoleMiss.ts), and the entry on the content side is entrypoints/app.content/consoleMiss.ts.
//
// **What it carries**: the point, the extension version, the browser and its major version, the console language, the
// database edition (only when known), and the names of the top-level keys of the unreadable response. **What it does
// not carry**: project ID, URL, email, install UUID, document contents, values. The server also rejects the whole
// report when any other field arrives.

/**
 * The primary points: places where the code already knows "could not read this". The names are a server contract
 * (`^[a-z0-9_:.-]{3,64}$`).
 */
export const CONSOLE_MISS_POINTS = [
  'pipeline_rows_unparsed',
  'listen_frame_unparsed',
  'runquery_unparsed',
  'doclist_unparsed',
  'explain_metrics_missing',
  'auth_users_unparsed',
  'range_label_unreadable',
  'anchor_timeout:query_title',
  'anchor_timeout:panel_header',
] as const

export type ConsoleMissPoint = (typeof CONSOLE_MISS_POINTS)[number]

/** A test point. It is not accepted from page messages. */
export const SELFTEST_POINT = 'selftest'

export type ConsoleMissEdition = 'standard' | 'enterprise'

export function isConsoleMissPoint(value: unknown): value is ConsoleMissPoint {
  return typeof value === 'string' && (CONSOLE_MISS_POINTS as readonly string[]).includes(value)
}

/** The key of `window.postMessage` from the interceptor to content. The value is `{ point, shape? }`. */
export const CONSOLE_MISS_MESSAGE_KEY = 'firexportConsoleMiss'

export const CONSOLE_MISS_ENDPOINT = 'https://asia-northeast3-firexport---prod.cloudfunctions.net/reportConsoleMiss'

const SHAPE_LIMIT = 200

/** Trims the text to the characters the server accepts (printable ASCII). undefined when empty. */
export function cleanShape(text: string): string | undefined {
  const cleaned = text.replace(/[^\x20-\x7e]/g, '?').slice(0, SHAPE_LIMIT)

  return cleaned === '' ? undefined : cleaned
}

/**
 * **Only the names of the top-level keys** of a response that could not be read. No values. For an array, the keys of
 * the first element wrapped in `[…]`. For neither an object nor an array, the name of its type. Key names are field
 * names of the Google API, not user data.
 */
export function shapeOf(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const first = value[0]
    const inner =
      first !== null && typeof first === 'object' && !Array.isArray(first)
        ? Object.keys(first).join(',')
        : typeOf(first)

    return cleanShape(`[${inner}]`)
  }

  if (value !== null && typeof value === 'object') {
    return cleanShape(Object.keys(value).join(','))
  }

  return cleanShape(typeOf(value))
}

/** The shape of the raw text of a response. `not_json` when it is not JSON. */
export function shapeOfText(text: string): string | undefined {
  if (text === '') {
    return 'empty_text'
  }

  try {
    return shapeOf(JSON.parse(text))
  } catch {
    return 'not_json'
  }
}

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'empty'
  if (Array.isArray(value)) return 'array'

  return typeof value
}

/** The shape of a range label: digits become `#` and characters outside ASCII become `?`. No row counts are carried. */
export function labelShape(label: string): string | undefined {
  return cleanShape(label.trim().replace(/\d+/g, '#'))
}

const LANG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/

/** The browser name and major version (`chrome 131`). undefined when the major version cannot be read. */
export function browserLabel(browserName: string, userAgent: string): string | undefined {
  const name = browserName.toLowerCase()

  if (!/^[a-z]{2,16}$/.test(name)) {
    return undefined
  }

  const major = (name === 'firefox' ? /Firefox\/(\d{1,4})/ : /Chrom(?:e|ium)\/(\d{1,4})/).exec(userAgent)?.[1]

  return major === undefined ? undefined : `${name} ${major}`
}

export type ConsoleMissBody = {
  point: string
  version: string
  browser?: string
  lang?: string
  edition?: ConsoleMissEdition
  shape?: string
  dev: boolean
}

/**
 * The body that goes to the server. Fields with a wrong shape are left out, so that the server does not reject the
 * whole report. A pure function.
 */
export function buildConsoleMissBody(input: {
  point: string
  version: string
  browser?: string
  lang?: unknown
  edition?: unknown
  shape?: unknown
  dev: boolean
}): ConsoleMissBody {
  const body: ConsoleMissBody = { point: input.point, version: input.version, dev: input.dev }

  if (input.browser !== undefined) body.browser = input.browser
  if (typeof input.lang === 'string' && LANG.test(input.lang)) body.lang = input.lang
  if (input.edition === 'standard' || input.edition === 'enterprise') body.edition = input.edition

  if (typeof input.shape === 'string') {
    const shape = cleanShape(input.shape)

    if (shape !== undefined) body.shape = shape
  }

  return body
}

/** The same (point, version) is sent once per UTC day and install: this is that date (`YYYY-MM-DD`). */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}
