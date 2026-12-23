import {
  FIRESTORE_DATABASE_PATTERN,
  GOOGLE_API_ERRORS,
  GOOGLE_PROJECT_PATTERN,
  GoogleApiError,
} from '../../../utils/googleApi'
import type { FirestoreFetchRequest, FirestoreFetchResponse } from '../../../utils/googleApi'
import { READ_STAGES } from '../../app.content/firestore/jsQuery/protocol'

// The Firestore REST proxy for scripts (2026-12-16). A Worker in a hidden sandbox of the console tab runs the real
// server SDK (`@google-cloud/firestore`, `preferRest: true`), and each HTTP request the SDK makes is sent here (Worker
// → sandbox → content script → `firestoreFetch`). The request is checked here and sent with the user's OAuth token
// attached. **The token never leaves the background.**
//
// The earlier `firestoreRead` and `firestoreWrite` build the request here (`buildRead` in firestore.ts). On this path
// the SDK builds it, so instead of the shape, this checks a **wall**. Whatever the user's code does, only the following
// can go out.
//  - https, host `firestore.googleapis.com`, no port (the `:443` the SDK adds is dropped by URL), path
//    `/v1/projects/{p}/databases/{d}/documents[/…|:…]` (the data API; the paths that manage indexes and databases are
//    blocked), method GET, POST, PATCH or DELETE, and a body of at most 10 MB.
//  - `$` names in the query are Google system parameters (cloud.google.com/apis/docs/system-parameters). All are
//    blocked except `$alt` and `$prettyPrint`, which the SDK (gax) adds: `$ct` changes the body format and gets around
//    the JSON check below. Only the `X-HTTP-Method-Override` header changes the method, and it is not passed on.
//  - Three headers are passed on: `x-goog-api-client`, `x-goog-request-params` and `google-cloud-resource-prefix`.
//    `content-type` is decided here (`application/json` for POST and PATCH): if the Worker sent
//    `application/json+protobuf`, the server would read JSON arrays by position and get around the check. The
//    `authorization` and `x-goog-user-project` that the Worker sends are dropped.
//  - The body must be a JSON object, and **what was checked is what is sent**: the JSON is parsed and written again. If
//    the original text were sent as is, a name hidden by an escape (`projects\/x`) or a duplicate key
//    (`"writes":[…],"writes":[]`: JSON.parse takes the later one, and whether the server does too is unknown) would get
//    around the checks below.
//  - In the routing headers, the query and the body, `projects/…/databases/…` in **the places that choose where the
//    request goes** must equal the one in the path. A commit that names another database is refused before it is sent.
//    The values being written (`fields` of a document, the values of field transforms), string values and field names
//    do not choose a destination and are not checked: copying a reference that points to another database, or a
//    resource name from an audit log, is ordinary data (`placeUnder`). Unknown places are checked, so any mistake is on
//    the side of blocking.
//  - Two refusals that the user's code can fix (a body that is too large, and the name of another database in the body)
//    are answered in the shape of Google's 400 (`refusedAnswer`). Nothing was sent, and the SDK throws it as an
//    ordinary exception, so try/catch and the line number work. The other refusals end the run.
//  - **A read-only run sends only reads** (`assertReadOnly`). It is an allow list: GET, and POST with runQuery,
//    runAggregationQuery, batchGet, listCollectionIds, partitionQuery, beginTransaction or rollback, a commit without
//    writes, and an executePipeline that has only read stages (`READ_STAGES`; the pipelines of SDK 9.4.1 have the
//    writing stages delete, update, insert and upsert, and `rawStage`, which can carry any name). Everything else (a
//    commit with writes, batchWrite, the POST that creates a document, PATCH, DELETE and so on) is
//    `google_api_read_only`. The content script adds the read-only mark to every run, and the sandbox and the Worker
//    cannot change it.
//
// The sender check and the project gate are the same as for `firestoreRead` (google.message.ts), and on a 401 the token
// is fetched once more, silently. Any other HTTP status goes to the SDK as is, and the SDK turns Google's error JSON
// into a GoogleError. There is one exception: a streaming RPC can fail even after it has sent 200, and then the last
// element of the array is `{ error }`. The SDK does not look at it, so the result would end with only the documents
// before it. The answer is therefore changed to the status of that error, and an array that is not closed counts as a
// network failure (`streamFailure`).
//
// A large response is handed over in parts (`FETCH_CHUNK`). One extension message cannot exceed 64 MiB, while the
// response of a runQuery without a limit is as large as the collection.

export type ParsedFirestoreFetch = {
  url: string
  method: string
  headers: Record<string, string>
  /** The body to send: `json` written out again. undefined when there is none. */
  body?: string
  /** The parsed body (a JSON object). The checks look at this. */
  json?: Record<string, unknown>
  projectId: string
  databaseId: string
  /**
   * The `:name` at the end of the path (runQuery and so on). null when there is none: the path of a document or a
   * collection.
   */
  rpc: string | null
}

const HOST = 'firestore.googleapis.com'
const PATH = /^\/v1\/projects\/([^/]+)\/databases\/([^/]+)\/documents(?:[/:].*)?$/
const METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE'])
/**
 * Names that are an RPC only directly after `documents`. After a document path (`/documents/a/b:commit`) the server
 * reads it as the name of a collection and creates a document (measured 2026-12-17). Treating it as a read would break
 * through read-only.
 */
const DATABASE_RPCS = new Set(['batchGet', 'batchWrite', 'beginTransaction', 'commit', 'executePipeline', 'rollback'])
const DATABASE_RPC_PATH = /^\/v1\/projects\/[^/]+\/databases\/[^/]+\/documents:[^/]*$/
const FORWARDED_HEADERS = new Set(['x-goog-api-client', 'x-goog-request-params', 'google-cloud-resource-prefix'])
const RETURNED_HEADERS = ['content-type']
/** The Google system parameters (`$` names) allowed in the query. Only the ones that fallbackRest.js of gax adds. */
const SYSTEM_PARAMS = new Set(['$alt', '$prettyPrint'])
const MAX_BODY = 10 * 1024 * 1024
const DATABASE_NAME = /projects\/([^/"\s&]+)\/databases\/([^/"\s&]+)/g

/**
 * The POSTs a read-only run may send (the `:name` at the end of the path). `commit` only without writes (the end of a
 * transaction that only read), and `executePipeline` only when every stage is in `READ_STAGES`.
 */
const READ_RPCS = new Set([
  'runQuery',
  'runAggregationQuery',
  'batchGet',
  'listCollectionIds',
  'partitionQuery',
  'beginTransaction',
  'rollback',
])

/** The RPCs whose response streams in as a JSON array. */
const STREAMING_RPCS = new Set(['runQuery', 'runAggregationQuery', 'batchGet', 'executePipeline'])

/** The stages that say where a pipeline reads. Here string values count as names too. */
const SOURCE_STAGES = new Set(['collection', 'collection_group', 'database', 'documents', 'subcollection'])

/** Strings and field names written by the user. They do not choose a destination. The server accepts both spellings. */
const TEXT_KEYS = new Set([
  'stringValue',
  'string_value',
  'bytesValue',
  'bytes_value',
  'fieldPath',
  'field_path',
  'fieldPaths',
  'field_paths',
  'fieldReferenceValue',
  'field_reference_value',
])

/** The number of characters in one part of a response. Kept well below the message limit (64 MiB). */
export const FETCH_CHUNK = 8 * 1024 * 1024

export function parseFirestoreFetch(data: unknown): ParsedFirestoreFetch {
  const input = (data ?? {}) as Partial<FirestoreFetchRequest>
  let url: URL

  try {
    url = new URL(String(input.url))
  } catch {
    throw invalid('bad url')
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== HOST ||
    url.port !== '' ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw invalid('bad host')
  }

  const match = PATH.exec(url.pathname)

  if (!match) {
    throw invalid('bad path')
  }

  const projectId = decode(match[1] ?? '')
  const databaseId = decode(match[2] ?? '')

  if (!GOOGLE_PROJECT_PATTERN.test(projectId) || !FIRESTORE_DATABASE_PATTERN.test(databaseId)) {
    throw invalid('bad database')
  }

  for (const name of url.searchParams.keys()) {
    if (name.startsWith('$') && !SYSTEM_PARAMS.has(name)) {
      throw invalid('bad query')
    }
  }

  const method = String(input.method ?? 'GET').toUpperCase()

  if (!METHODS.has(method)) {
    throw invalid('bad method')
  }

  // The server also reads names in the query as fields of the body (`:commit?writes.delete=…`), which gets around the
  // checks below, since they only look at the body. The SDK puts names in the query only for GET.
  if (method !== 'GET' && [...url.searchParams.keys()].some((name) => !SYSTEM_PARAMS.has(name))) {
    throw invalid('bad query')
  }

  let body = input.body
  let json: Record<string, unknown> | undefined

  if (body !== undefined) {
    if (typeof body !== 'string') {
      throw invalid('bad body')
    }

    assertBodySize(body)

    if (body !== '') {
      json = parseJsonObject(body)
      body = JSON.stringify(json)
      assertBodySize(body)
    }
  }

  const headers: Record<string, string> = {}

  for (const [key, value] of Object.entries(input.headers ?? {})) {
    const name = key.toLowerCase()

    if (FORWARDED_HEADERS.has(name) && typeof value === 'string') {
      headers[name] = value
    }
  }

  if (method === 'POST' || method === 'PATCH') {
    headers['content-type'] = 'application/json'
  }

  const database = `projects/${projectId}/databases/${databaseId}`
  const last = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
  const colon = last.indexOf(':')
  const rpc = colon === -1 ? null : last.slice(colon + 1)

  if (method === 'POST' && rpc !== null && DATABASE_RPCS.has(rpc) && !DATABASE_RPC_PATH.test(url.pathname)) {
    throw invalid('bad path')
  }

  for (const text of namesBesideBody(url, headers)) {
    if (foreignNameIn(text, database) !== null) {
      throw invalid('names another database')
    }
  }

  const foreign = foreignNameInBody(json, rpc, database)

  if (foreign !== null) {
    throw new RefusedRequest('names another database', `The request names another database: ${foreign}`)
  }

  return {
    url: url.href,
    method,
    headers,
    body,
    json,
    projectId,
    databaseId,
    rpc,
  }
}

/**
 * The texts outside the body that carry names: two headers and the query. The routing header is `database=…&parent=…`.
 * The field mask is left out, because it holds the user's field names.
 */
function* namesBesideBody(url: URL, headers: Record<string, string>): Generator<string> {
  yield headers['google-cloud-resource-prefix'] ?? ''

  for (const param of (headers['x-goog-request-params'] ?? '').split('&')) {
    yield safeDecode(param.slice(param.indexOf('=') + 1))
  }

  for (const [name, value] of url.searchParams) {
    if (!/field_?paths$/i.test(name)) {
      yield value
    }
  }
}

/**
 * The name of another database written in the text. null when there is none. If the text is the name of a document in
 * this database, what follows is a document path, and a collection may well be named `projects`.
 */
function foreignNameIn(text: string, database: string): string | null {
  if (text === database || text.startsWith(`${database}/documents/`)) {
    return null
  }

  for (const [named] of text.matchAll(DATABASE_NAME)) {
    if (named !== database) {
      return named
    }
  }

  return null
}

/**
 * A place in the body. `write`, `document` and `transform` are objects with the user's values inside, and `source` is a
 * source stage of a pipeline.
 */
type BodyPlace = 'request' | 'write' | 'document' | 'transform' | 'source' | 'other'

/**
 * Looks at every place in the body that chooses a destination. Returns the name of another database if there is one,
 * otherwise null.
 */
function foreignNameInBody(
  json: Record<string, unknown> | undefined,
  rpc: string | null,
  database: string,
): string | null {
  // For a request that creates or changes a document (`POST /collection`, `PATCH /document`), the body is one document.
  const stack: [unknown, BodyPlace][] = [[json, rpc === null ? 'document' : 'request']]

  while (stack.length > 0) {
    const [value, place] = stack.pop() as [unknown, BodyPlace]

    if (typeof value === 'string') {
      // A reference in a pipeline is a path inside this database with a `/` in front, and a collection may be named
      // `projects`.
      const foreign = rpc === 'executePipeline' && /^\/[^/]/.test(value) ? null : foreignNameIn(value, database)

      if (foreign !== null) {
        return foreign
      }

      continue
    }

    if (value === null || typeof value !== 'object') {
      continue
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        stack.push([item, place])
      }

      continue
    }

    const name = (value as { name?: unknown }).name
    const here = place === 'other' && typeof name === 'string' && SOURCE_STAGES.has(name) ? 'source' : place

    for (const [key, child] of Object.entries(value)) {
      const next = placeUnder(here, key, child)

      if (next !== null) {
        stack.push([child, next])
      }
    }
  }

  return null
}

/**
 * The place under that key. null for a value being written: nothing below it is checked. Only the keys fixed for each
 * place count, so that a user cannot hide something as a value.
 */
function placeUnder(place: BodyPlace, key: string, child: unknown): BodyPlace | null {
  switch (place) {
    case 'request':
      return key === 'writes' ? 'write' : 'other'
    case 'write':
      return key === 'update'
        ? 'document'
        : key === 'transform'
          ? 'transform'
          : key === 'updateTransforms' || key === 'update_transforms'
            ? null
            : 'other'
    case 'document':
      return key === 'fields' ? null : 'other'
    case 'transform':
      return key === 'fieldTransforms' || key === 'field_transforms' ? null : 'other'
    case 'source':
      return 'source'
    case 'other':
      return TEXT_KEYS.has(key) && isText(child) ? null : 'other'
  }
}

function isText(value: unknown): boolean {
  return typeof value === 'string' || (Array.isArray(value) && value.every((item) => typeof item === 'string'))
}

/**
 * Whether the request of a read-only run is a read. If not, throws `google_api_read_only` (the allow list in the header
 * comment).
 */
export function assertReadOnly(request: ParsedFirestoreFetch): void {
  if (request.method === 'GET') {
    return
  }

  if (request.method === 'POST' && request.rpc !== null) {
    if (READ_RPCS.has(request.rpc)) {
      return
    }

    if (request.rpc === 'commit' && !hasWrites(request.json)) {
      return
    }

    if (request.rpc === 'executePipeline' && readsOnly(request.json)) {
      return
    }
  }

  throw new GoogleApiError(GOOGLE_API_ERRORS.readOnly, request.rpc ?? request.method)
}

function hasWrites(json: Record<string, unknown> | undefined): boolean {
  const writes = json?.writes

  return writes !== undefined && (!Array.isArray(writes) || writes.length > 0)
}

/**
 * Whether every stage of a pipeline request is in `READ_STAGES`. It looks at every `stages` anywhere in the body: the
 * pipeline itself (`structuredPipeline.pipeline`; the server accepts snake_case too) and the subpipelines in its
 * arguments (`pipelineValue`). The server also accepts a single object where a list belongs (measured 2026-12-17), so a
 * `stages` that is not an array is refused. A `stages` in the user's map (`mapValue.fields`) is a field name, so it is
 * not treated as the key and only its value is looked at. Without a single stage the answer is no, so any mistake is on
 * the side of blocking.
 */
function readsOnly(json: Record<string, unknown> | undefined): boolean {
  let stages = 0
  const stack: [unknown, 'map' | 'fields' | 'other'][] = [[json, 'other']]

  while (stack.length > 0) {
    const [value, kind] = stack.pop() as (typeof stack)[number]

    if (value === null || typeof value !== 'object') {
      continue
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        stack.push([item, 'other'])
      }

      continue
    }

    for (const [key, child] of Object.entries(value)) {
      if (kind === 'fields') {
        stack.push([child, 'other'])
        continue
      }

      if (key === 'stages') {
        if (!Array.isArray(child)) {
          return false
        }

        for (const stage of child) {
          const name = (stage as { name?: unknown } | null)?.name

          if (typeof name !== 'string' || !READ_STAGES.has(name)) {
            return false
          }

          stages += 1
        }
      }

      const isMap = key === 'mapValue' || key === 'map_value'

      stack.push([child, isMap ? 'map' : kind === 'map' && key === 'fields' ? 'fields' : 'other'])
    }
  }

  return stages > 0
}

/**
 * Parses the body as a JSON object. The request body of Firestore REST is always an object (fallbackRest.js of gax
 * throws if it is not).
 */
function parseJsonObject(body: string): Record<string, unknown> {
  let value: unknown

  try {
    value = JSON.parse(body)
  } catch {
    throw invalid('bad body')
  }

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('bad body')
  }

  return value as Record<string, unknown>
}

/**
 * Sends it with the token attached. The HTTP status is returned as is. Only a 200 that failed while streaming gets the
 * status of its error (see the header comment). A connection that breaks while the body is being received is a network
 * failure too.
 */
export async function sendFirestoreFetch(
  request: ParsedFirestoreFetch,
  accessToken: string,
): Promise<Omit<FirestoreFetchResponse, 'account'>> {
  let response: Response
  let body: string

  try {
    response = await fetch(request.url, {
      method: request.method,
      headers: { ...request.headers, Authorization: `Bearer ${accessToken}` },
      body: request.method === 'GET' || request.method === 'DELETE' ? undefined : request.body,
    })
    body = await response.text()
  } catch {
    throw new GoogleApiError('NETWORK_ERROR')
  }

  const failure = response.status === 200 && STREAMING_RPCS.has(request.rpc ?? '') ? streamFailure(body) : null

  if (failure !== null) {
    return { ...failure, headers: JSON_HEADERS, parts: 1 }
  }

  const headers: Record<string, string> = {}

  for (const name of RETURNED_HEADERS) {
    const value = response.headers.get(name)

    if (value !== null) {
      headers[name] = value
    }
  }

  return { status: response.status, headers, ...splitBody(body) }
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=UTF-8' }

/**
 * Whether a streaming response that started with 200 ended in failure. If the last element is `{ error }`, returns the
 * status and the body of that error (`[{ error }]`, the same as when the status was a failure from the start),
 * otherwise null. If the array is not closed, throws `NETWORK_ERROR`. A large response is not parsed as a whole: the
 * text is scanned once and only the last element is parsed.
 */
function streamFailure(body: string): { status: number; body: string } | null {
  const start = body.search(/\S/)

  if (body[start] !== '[') {
    return null
  }

  let depth = 0
  let last = -1

  for (let at = start; at < body.length; at += 1) {
    switch (body.charCodeAt(at)) {
      case QUOTE:
        at = endOfString(body, at)
        break
      case OPEN_BRACE:
        if (depth === 1) {
          last = at
        }

        depth += 1
        break
      case OPEN_BRACKET:
        depth += 1
        break
      case CLOSE_BRACE:
        depth -= 1
        break
      case CLOSE_BRACKET:
        depth -= 1

        if (depth === 0) {
          return last === -1 ? null : failureIn(body.slice(last, at))
        }

        break
    }
  }

  throw new GoogleApiError('NETWORK_ERROR')
}

const QUOTE = 0x22
const BACKSLASH = 0x5c
const OPEN_BRACKET = 0x5b
const CLOSE_BRACKET = 0x5d
const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d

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

/** If the last element of the array (it may have trailing whitespace) is an error, its status and body. */
function failureIn(element: string): { status: number; body: string } | null {
  if (!element.includes('"error"')) {
    return null
  }

  let error: { code?: unknown } | null | undefined

  try {
    error = JSON.parse(element)?.error
  } catch {
    throw new GoogleApiError('NETWORK_ERROR')
  }

  if (error === null || typeof error !== 'object') {
    return null
  }

  const status = typeof error.code === 'number' && error.code >= 400 && error.code < 600 ? error.code : 500

  return { status, body: JSON.stringify([{ error }]) }
}

// ---------------------------------------------------------------- Answering without sending

/** A refusal that the user's code can fix. `reason` is the text of the error that code receives. */
class RefusedRequest extends GoogleApiError {
  readonly reason: string

  constructor(detail: string, reason: string) {
    super(GOOGLE_API_ERRORS.invalidRequest, `firestoreFetch: ${detail}`)
    this.reason = reason
  }
}

/**
 * That refusal in the shape of Google's 400 (see the header comment). null for any other error, which is a refusal that
 * ends the run.
 */
export function refusedAnswer(error: unknown): Omit<FirestoreFetchResponse, 'account'> | null {
  if (!(error instanceof RefusedRequest)) {
    return null
  }

  return {
    status: 400,
    headers: JSON_HEADERS,
    body: JSON.stringify({ error: { code: 400, message: error.reason, status: 'INVALID_ARGUMENT' } }),
    parts: 1,
  }
}

/** Google refuses a request of that size with the same text. */
function assertBodySize(body: string): void {
  if (body.length > MAX_BODY) {
    throw new RefusedRequest('body too large', `Request payload size exceeds the limit: ${MAX_BODY} bytes.`)
  }
}

// ---------------------------------------------------------------- Splitting a large response

/**
 * The later parts of responses that have not been collected yet. The key travels with the first part. If they are not
 * collected within 1 minute, they are dropped.
 */
const stash = new Map<string, { parts: string[]; timer: ReturnType<typeof setTimeout> }>()

/**
 * The first part and, if there is more, the number of parts (`parts`, the first one included) and the key. The rest is
 * collected with `readFetchPart`.
 */
function splitBody(body: string): Pick<FirestoreFetchResponse, 'body' | 'parts' | 'partsKey'> {
  if (body.length <= FETCH_CHUNK) {
    return { body, parts: 1 }
  }

  const parts: string[] = []

  for (let at = FETCH_CHUNK; at < body.length; at += FETCH_CHUNK) {
    parts.push(body.slice(at, at + FETCH_CHUNK))
  }

  const key = crypto.randomUUID()

  stash.set(key, { parts, timer: setTimeout(() => stash.delete(key), 60_000) })

  return { body: body.slice(0, FETCH_CHUNK), parts: parts.length + 1, partsKey: key }
}

/**
 * One of the remaining parts (`index` is 2 to `parts`). Once the last part is collected, the entry is deleted.
 * `google_api_invalid_request` if there is none.
 */
export function readFetchPart(key: unknown, index: unknown): string {
  const entry = typeof key === 'string' ? stash.get(key) : undefined
  const at = typeof index === 'number' && Number.isInteger(index) ? index - 2 : -1
  const part = entry?.parts[at]

  if (entry === undefined || part === undefined) {
    throw invalid('no such part')
  }

  if (at === entry.parts.length - 1) {
    clearTimeout(entry.timer)
    stash.delete(key as string)
  }

  return part
}

// ---------------------------------------------------------------- Other

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw invalid('bad path')
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw invalid('bad routing header')
  }
}

function invalid(detail: string): GoogleApiError {
  return new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, `firestoreFetch: ${detail}`)
}
