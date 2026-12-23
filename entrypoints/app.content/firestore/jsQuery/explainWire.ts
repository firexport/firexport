import type { JsQueryHttpRequest } from './protocol'
import { READ_STAGES } from './protocol'
import { bodyOf, nestedPipelinesOf, pipelineStagesOf, placeOfRequest } from './wire'
import type { PipelineStage } from './wire'

// Query explain for scripts (2026-12-19, stage 0). **Attaches** Google's explain option to the read requests sent by
// the user's code, **cuts** only the explain field out of the response, and gives the SDK a response as if there had
// been no explain. The query runs only once. Only those two tasks and the verification of the cut are here. The
// functions are pure and do not throw. When to attach and what to do on failure is decided by explainExchange.ts.
//
// ## Attaching
//
// Three requests can carry an explain (measured on `firexport-test`, 2026-12-19).
//  - `runQuery` and `runAggregationQuery` on Standard: `explainOptions: { analyze: true }` in the body. In the
//    response, `explainMetrics` is attached to the **last element** as the last field of that element (not as an
//    element of its own).
//  - `executePipeline` on Enterprise: `mode: analyze` in `structuredPipeline.options.explain_options` (the options are
//    a map of Values, exactly the shape the SDK sends). In the last piece of the response, `explainStats` is attached
//    next to `results` and `executionTime`.
//  - Enterprise rejects classic queries and aggregations with a 400 if they carry the explain option. Standard has no
//    pipelines. If the edition is not known yet, all three carry it; explainExchange.ts deals with the rejection.
// What does not carry it: writes (also a pipeline with a writing stage or an unknown stage: anything outside
// `READ_STAGES` is taken as a write), document reads and lists, **requests that already have an explain option** (an
// `explain()` requested by the code itself gets exactly what it asked for), and requests whose body could not be read
// or is not in the shape the SDK makes.
//
// **Billing is the same with an explain attached.** On Standard, `readOperations` reported by the explain is the reads
// of that query (Google's docs). Pipelines on Enterprise are not covered by the docs, so they were measured with the
// billing metric (2026-12-19, `enerprise-mode` of `firexport-test`, `ExecutePipeline` of
// `firestore.googleapis.com/api/billable_read_units` in Cloud Monitoring): four batches of 100 identical pipelines were
// sent 6 minutes apart (plain, with explain, plain, with explain) and all four were 300 units (3 per request, the same
// as the `read units: 3` reported by the explain).
//
// The body is parsed and written again. The wall (`firestoreFetch` in the background) also sends text that was parsed
// and written again, so what goes out differs only by the one option.
//
// ## Cutting
//
// **The response is not parsed and written again**: that would turn `-0.0` into `0` and change the digits of large
// numbers. Only the range of that field is cut out of the response text, and every other character stays (for 8 kinds
// of Standard queries it matched, byte for byte, the response without an explain at the same read time; measured the
// same day).
//
// The field is recognized only when it is **a key directly under an element (object) of the top-level array**. The same
// characters in a document's field name or value are either deeper or inside a string value.
// If another field comes before it, the cut goes from the comma between them to the end of the value; if it is the
// first field, up to and including the comma and whitespace after it.
//
// ## Verifying the cut
//
// Checked after cutting so that a badly cut response does not reach the SDK (`ExplainCut.isSound`).
//  - The field that was cut out parses as a complete value (a JSON object).
//  - The element that had the field **equals the original with only that key removed**: the text of the element is
//    parsed separately before and after the cut and compared.
//  - Shapes never seen are not trusted: the element has only that field (an empty element would remain after the cut),
//    or one element has the same key twice.
// It is not trusted either when the parsed response (`answerOf`) has the field but the place to cut was not found
// (`hasExplainMember`, compared by explainExchange.ts).
// If it cannot be trusted, the original request is sent again and its answer is handed over, and that request type
// carries the option no more.

/** The kinds of requests that can carry an explain: exactly the `:name` at the end of the path. */
export type ExplainRpc = 'runQuery' | 'runAggregationQuery' | 'executePipeline'

/** The field that carries the explain in the response of that kind. */
export const EXPLAIN_MEMBER: { readonly [rpc in ExplainRpc]: 'explainMetrics' | 'explainStats' } = {
  runQuery: 'explainMetrics',
  runAggregationQuery: 'explainMetrics',
  executePipeline: 'explainStats',
}

/** The field that holds the query in the request body of that kind, in the shape the SDK makes. */
const QUERY_KEY: { readonly [rpc in ExplainRpc]: string } = {
  runQuery: 'structuredQuery',
  runAggregationQuery: 'structuredAggregationQuery',
  executePipeline: 'structuredPipeline',
}

/**
 * The same shape the SDK sends for `explainOptions: { mode: 'analyze' }` (`explain_options` in
 * pipelines/structured-pipeline.js).
 */
const PIPELINE_ANALYZE = { mapValue: { fields: { mode: { stringValue: 'analyze' } } } }

/**
 * The kind, if the request can carry an explain. Only the address is looked at; the body is looked at by `loadExplain`.
 */
export function explainRpcOf(request: JsQueryHttpRequest): ExplainRpc | null {
  if (request.method.toUpperCase() !== 'POST') {
    return null
  }

  const rpc = placeOfRequest(request)?.rpc

  return rpc === 'runQuery' || rpc === 'runAggregationQuery' || rpc === 'executePipeline' ? rpc : null
}

/**
 * Whether the code itself requested an explain: one that also runs the query (`analyze`) or one that only looks at the
 * plan (`plan`). null without an explain option.
 * If there is an option of unknown shape, it is `plan`: assume there may be no results.
 */
export function ownExplainOf(request: JsQueryHttpRequest): 'analyze' | 'plan' | null {
  const rpc = explainRpcOf(request)
  const body = rpc === null ? null : bodyOf(request)

  if (rpc === null || !isRecord(body)) {
    return null
  }

  if (rpc === 'executePipeline') {
    const options = optionsOf(body)
    const explain = options === null ? undefined : (options.explain_options ?? options.explainOptions)

    if (explain === undefined) {
      return null
    }

    const fields = (explain as { mapValue?: { fields?: unknown } } | null)?.mapValue?.fields
    const mode = isRecord(fields) ? (fields.mode as { stringValue?: unknown } | null)?.stringValue : undefined

    return mode === 'analyze' ? 'analyze' : 'plan'
  }

  const explain = 'explainOptions' in body ? body.explainOptions : body.explain_options

  if (explain === undefined) {
    return null
  }

  return (explain as { analyze?: unknown } | null)?.analyze === true ? 'analyze' : 'plan'
}

/**
 * The request with the explain option attached. null for a request that does not carry it (see "Attaching" in the
 * header comment). `isEnterprise` is the edition of the database, null if not known yet.
 * The address, method and headers stay the same; only the body differs.
 */
export function loadExplain(request: JsQueryHttpRequest, isEnterprise: boolean | null): JsQueryHttpRequest | null {
  const rpc = explainRpcOf(request)

  if (rpc === null || (isEnterprise !== null && isEnterprise !== (rpc === 'executePipeline'))) {
    return null
  }

  const body = bodyOf(request)

  if (!isRecord(body) || !isRecord(body[QUERY_KEY[rpc]]) || hasExplainOptions(body)) {
    return null
  }

  if (rpc !== 'executePipeline') {
    return { ...request, body: JSON.stringify({ ...body, explainOptions: { analyze: true } }) }
  }

  const pipeline = body.structuredPipeline as Record<string, unknown>
  const options = pipeline.options

  if ((options !== undefined && !isRecord(options)) || !readsOnly(pipelineStagesOf(body))) {
    return null
  }

  return {
    ...request,
    body: JSON.stringify({
      ...body,
      structuredPipeline: { ...pipeline, options: { ...options, explain_options: PIPELINE_ANALYZE } },
    }),
  }
}

/** Whether any of the places for the explain option is taken. The server accepts both spellings. */
function hasExplainOptions(body: Record<string, unknown>): boolean {
  if ('explainOptions' in body || 'explain_options' in body) {
    return true
  }

  const options = optionsOf(body)

  return options !== null && ('explain_options' in options || 'explainOptions' in options)
}

function optionsOf(body: Record<string, unknown>): Record<string, unknown> | null {
  const pipeline = body.structuredPipeline
  const options = isRecord(pipeline) ? pipeline.options : null

  return isRecord(options) ? options : null
}

/**
 * Whether all stages are reads, including subpipelines inside expressions. Not so if there are no stages or there is an
 * unknown name (it errs on the same side as `readsOnly` of the wall).
 */
function readsOnly(stages: readonly PipelineStage[]): boolean {
  return (
    stages.length > 0 &&
    stages.every(
      (stage) => READ_STAGES.has(stage.name) && nestedPipelinesOf(stage).every((nested) => readsOnly(nested)),
    )
  )
}

// ---------------------------------------------------------------- Cutting

export type ExplainCut = {
  /** The response text with the explain field cut out. Not used unless `isSound`. */
  body: string
  /**
   * The values of the fields that were cut out, exactly as in the response text and in the order they came. Usually
   * one.
   */
  explains: string[]
  /** Whether it passed verification (see "Verifying the cut" in the header comment). */
  isSound: boolean
}

type Member = {
  /** Position of the `{` of the element that contains the field. */
  elementStart: number
  /** Position after the `}` of the element. */
  elementEnd: number
  keyStart: number
  valueStart: number
  /** Position after the last character of the value. */
  valueEnd: number
  /** Position of the comma between it and the field before. -1 if it is the first field. */
  commaBefore: number
  /** Position of the comma between it and the field after. -1 if it is the last field. */
  commaAfter: number
  /** The same element has the same key again. */
  isRepeated: boolean
}

const QUOTE = 0x22
const BACKSLASH = 0x5c
const COMMA = 0x2c
const COLON = 0x3a
const OPEN_BRACKET = 0x5b
const CLOSE_BRACKET = 0x5d
const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d

/**
 * Cuts the `member` field out of the response text (a JSON array). null if there is no such field: nothing to cut. Also
 * null if the response is not an array.
 * A large response is not parsed: the characters are scanned once (string values are skipped), and only the element
 * that had the field is parsed for verification.
 */
export function cutExplain(text: string, member: string): ExplainCut | null {
  const members = findMembers(text, member)

  if (members.length === 0) {
    return null
  }

  let body = text
  let isSound = true
  const explains: string[] = []

  // Cuts from the back, so that earlier positions do not shift.
  for (const found of [...members].reverse()) {
    const range = cutRangeOf(text, found)

    explains.unshift(text.slice(found.valueStart, found.valueEnd))

    if (range === null || found.isRepeated) {
      isSound = false
      continue
    }

    isSound &&= isSameWithout(
      text.slice(found.elementStart, found.elementEnd),
      text.slice(found.elementStart, range.from) + text.slice(range.to, found.elementEnd),
      member,
      text.slice(found.valueStart, found.valueEnd),
    )
    body = body.slice(0, range.from) + body.slice(range.to)
  }

  return { body, explains, isSound }
}

/**
 * Whether any element of the parsed response (an array) has that field. If `cutExplain` is null while this is true, the
 * place to cut was not found.
 */
export function hasExplainMember(answer: unknown, member: string): boolean {
  return Array.isArray(answer) && answer.some((element) => isRecord(element) && member in element)
}

/**
 * The range to cut: if there is a field before it, from the comma between them to the end of the value; if it is the
 * first field, up to and including the comma and whitespace after it. null if the element has only that field.
 */
function cutRangeOf(text: string, found: Member): { from: number; to: number } | null {
  if (found.commaBefore !== -1) {
    return { from: found.commaBefore, to: found.valueEnd }
  }

  if (found.commaAfter !== -1) {
    return { from: found.keyStart, to: skipSpace(text, found.commaAfter + 1) }
  }

  return null
}

/**
 * Parses the text of the element separately before and after the cut and compares: is the latter the former with only
 * that key removed, and is the value that was cut out the value of that key?
 */
function isSameWithout(before: string, after: string, member: string, value: string): boolean {
  try {
    const whole: unknown = JSON.parse(before)
    const rest: unknown = JSON.parse(after)
    const cut: unknown = JSON.parse(value)

    if (!isRecord(whole) || !isRecord(rest) || !isRecord(cut) || !(member in whole) || member in rest) {
      return false
    }

    const { [member]: held, ...others } = whole

    return JSON.stringify(others) === JSON.stringify(rest) && JSON.stringify(held) === JSON.stringify(cut)
  } catch {
    return false
  }
}

/**
 * The fields whose key directly under an element (object) of the top-level array is `member`, in the order they came.
 * An empty array if the text is not an array or is not closed.
 */
function findMembers(text: string, member: string): Member[] {
  const start = skipSpace(text, 0)

  if (text.charCodeAt(start) !== OPEN_BRACKET) {
    return []
  }

  const key = `"${member}"`
  const found: Member[] = []
  let depth = 0
  // Used only inside an element (depth 2).
  let elementStart = -1
  let isKeyNext = false
  let lastComma = -1
  let open: Member | null = null
  let inElement: Member[] = []

  /** The value of the current field ended before the delimiter at `at`. */
  const closeValue = (at: number) => {
    if (open !== null) {
      open.valueEnd = skipSpaceBack(text, at)
      open = null
    }
  }

  for (let at = start; at < text.length; at += 1) {
    switch (text.charCodeAt(at)) {
      case QUOTE: {
        const end = endOfString(text, at)

        if (depth === 2 && elementStart !== -1 && isKeyNext) {
          isKeyNext = false

          if (end - at + 1 === key.length && text.startsWith(key, at)) {
            const colon = skipSpace(text, end + 1)

            if (text.charCodeAt(colon) === COLON) {
              open = {
                elementStart,
                elementEnd: -1,
                keyStart: at,
                valueStart: skipSpace(text, colon + 1),
                valueEnd: -1,
                commaBefore: lastComma,
                commaAfter: -1,
                isRepeated: false,
              }
              inElement.push(open)
            }
          }
        }

        at = end
        break
      }

      case OPEN_BRACE:
        if (depth === 1) {
          elementStart = at
          isKeyNext = true
          lastComma = -1
          inElement = []
        }

        depth += 1
        break

      case OPEN_BRACKET:
        if (depth === 1) {
          // The element is an array: a shape never seen, with no fields.
          elementStart = -1
        }

        depth += 1
        break

      case COMMA:
        if (depth === 2 && elementStart !== -1) {
          const closing = open

          closeValue(at)

          if (closing !== null) {
            closing.commaAfter = at
          }

          lastComma = at
          isKeyNext = true
        }

        break

      case CLOSE_BRACE:
        depth -= 1

        if (depth === 1 && elementStart !== -1) {
          closeValue(at)

          for (const item of inElement) {
            item.elementEnd = at + 1
            item.isRepeated = inElement.length > 1
          }

          found.push(...inElement)
          elementStart = -1
          inElement = []
        }

        break

      case CLOSE_BRACKET:
        depth -= 1

        if (depth === 0) {
          return found
        }

        break
    }
  }

  // The array is not closed.
  return []
}

/**
 * Position of the closing quote of the string value that starts with the quote at `at`. The end of the text if it is
 * not closed.
 */
function endOfString(text: string, at: number): number {
  for (let end = text.indexOf('"', at + 1); end !== -1; end = text.indexOf('"', end + 1)) {
    let slashes = 0

    while (text.charCodeAt(end - 1 - slashes) === BACKSLASH) {
      slashes += 1
    }

    if (slashes % 2 === 0) {
      return end
    }
  }

  return text.length
}

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09
}

/** Position after skipping whitespace from `at`. */
function skipSpace(text: string, at: number): number {
  let next = at

  while (next < text.length && isSpace(text.charCodeAt(next))) {
    next += 1
  }

  return next
}

/** Position after skipping whitespace backwards from before `at` (the position after the last character). */
function skipSpaceBack(text: string, at: number): number {
  let end = at

  while (end > 0 && isSpace(text.charCodeAt(end - 1))) {
    end -= 1
  }

  return end
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
