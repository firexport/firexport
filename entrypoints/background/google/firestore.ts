import {
  FIRESTORE_DATABASE_PATTERN,
  FIRESTORE_WRITES_PER_REQUEST,
  GOOGLE_API_ERRORS,
  GOOGLE_PROJECT_PATTERN,
  GoogleApiError,
} from '../../../utils/googleApi'
import type { FirestoreReadRequest, FirestoreTarget, FirestoreWriteRequest } from '../../../utils/googleApi'
import { sendGoogleApi } from './rest'
import type { GoogleCall } from './rest'

// Calls the public Firestore REST API (`firestore.googleapis.com/v1`) with the user's OAuth token (2026-10-12). **It is
// REST and not the SDK**: the Firestore JS SDK does not accept an IAM token through its public configuration (it
// accepts only end users of Firebase Auth). This extension also already reads the REST JSON
// (`app.content/firestore/value.ts`). The calls use IAM permissions, so **Security Rules do not apply**: whatever the
// account can do in the console, it can do here.
//
// Building (`buildRead` and `buildWrite`, pure functions) is separate from sending (`sendFirestore`). Tests look at the
// built request, and it can also be sent to the emulator (`root`: the emulator accepts `Bearer owner` at
// `http://127.0.0.1:8080/v1/`). The sending itself and the mapping of errors are shared with Identity Toolkit
// (rest.ts).
//
// **No host permission was added.** The preflight was measured on 2026-10-12: for
// `Origin: chrome-extension://jffbbophhgjoholadeeehbkecddgajhc` (and Firefox's `moz-extension://…`) with
// `Access-Control-Request-Headers: authorization,content-type`, it answers 200 with that origin and those headers.
// feedback.api.ts calls the same host without a permission for the same reason.
//
// **The quota was charged to the project of the database** (measured 2026-10-13, the `consumed_api` request count in
// Cloud Monitoring). `batchWrite`, `commit` and `listDocuments` sent without the header were counted as consumption of
// **the place written to, `firexport-test`**, and not of the OAuth client (`firexport---prod`). What this comment said
// at first, that it is charged to the client's project, was wrong. Identity Toolkit is the opposite (see the header
// comment of identityToolkit.ts). `X-Goog-User-Project` is not sent: with it, the account would need
// `serviceusage.services.use` (Owner and Editor have it, `roles/datastore.user` does not).

// INFO: The limit on the number of writes is in utils/googleApi.ts, because the import dialog in the console uses it
// too (so that the content bundle does not import a background module). Existing tests take it from this module, so it
// is re-exported under the same name. The same goes for `googleError`, which moved to rest.ts.
export { FIRESTORE_WRITES_PER_REQUEST } from '../../../utils/googleApi'
export { googleError } from './rest'

const FIRESTORE_ROOT = 'https://firestore.googleapis.com/v1/'

/** One page of a list. Firestore may cut it smaller. */
const MAX_PAGE_SIZE = 1000

export type FirestoreCall = GoogleCall

/**
 * The `readTime` for reading at a past time (2026-10-23, document history). Only the `Z` form of RFC 3339 is accepted.
 * Aligning the time (microseconds within the last hour, whole minutes beyond that) is the caller's job
 * (app.content/firestore/history/time.ts), and Firestore checks it again.
 */
const READ_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/

/** One read as a REST request. Throws before sending if the shape is wrong. */
export function buildRead(target: FirestoreTarget, request: FirestoreReadRequest): FirestoreCall {
  const root = documentsRoot(target)
  const query = new URLSearchParams()

  switch (request?.op) {
    // INFO: The metadata of the database (the admin API). Document history looks at whether PITR is on and at the time
    // of the earliest version. It is not a document read, so it is not billed.
    case 'getDatabase':
      return { method: 'GET', path: databaseName(target), query }

    case 'listCollectionIds':
      return {
        method: 'POST',
        path: `${root}${parentSuffix(request.parent)}:listCollectionIds`,
        query,
        body: pageBody(request.pageSize, request.pageToken),
      }

    case 'getDocument':
      appendMask(query, request.mask)

      if (request.readTime !== undefined) {
        query.set('readTime', requireReadTime(request.readTime))
      }

      return { method: 'GET', path: `${root}/${encodePath(request.path, 'document')}`, query }

    case 'listDocuments':
      appendPage(query, request.pageSize, request.pageToken)
      appendMask(query, request.mask)

      if (request.orderBy !== undefined) {
        query.set('orderBy', requireString(request.orderBy))
      }

      if (request.showMissing !== undefined) {
        query.set('showMissing', String(requireBoolean(request.showMissing)))
      }

      return { method: 'GET', path: `${root}/${encodePath(request.collection, 'collection')}`, query }

    case 'runQuery':
      return {
        method: 'POST',
        path: `${root}${parentSuffix(request.parent)}:runQuery`,
        query,
        body: { structuredQuery: requireObject(request.structuredQuery) },
      }

    case 'runAggregationQuery':
      return {
        method: 'POST',
        path: `${root}${parentSuffix(request.parent)}:runAggregationQuery`,
        query,
        body: { structuredAggregationQuery: requireObject(request.structuredAggregationQuery) },
      }

    default:
      throw invalid('unknown read op')
  }
}

/** One write as a REST request. Checks that the document of every write is under the database of `target`. */
export function buildWrite(target: FirestoreTarget, request: FirestoreWriteRequest): FirestoreCall {
  const root = documentsRoot(target)
  const op = request?.op

  if (op !== 'commit' && op !== 'batchWrite') {
    throw invalid('unknown write op')
  }

  const writes = request.writes

  if (!Array.isArray(writes) || writes.length === 0 || writes.length > FIRESTORE_WRITES_PER_REQUEST) {
    throw invalid(`writes must be 1..${FIRESTORE_WRITES_PER_REQUEST}`)
  }

  for (const write of writes) {
    const name = writtenDocument(write)

    // INFO: The name is exactly what REST uses (not encoded), so it is compared by prefix. Only other documents of the
    // same database pass.
    if (name === null || !name.startsWith(`${root}/`) || name.length === root.length + 1) {
      throw invalid('write outside target database')
    }
  }

  return { method: 'POST', path: `${root}:${op}`, query: new URLSearchParams(), body: { writes } }
}

/**
 * Sends it (`sendGoogleApi` in rest.ts). Returns the response JSON for a 2xx, and otherwise throws a `GoogleApiError`
 * whose code is Google's status.
 */
export function sendFirestore(call: FirestoreCall, accessToken: string, root = FIRESTORE_ROOT): Promise<any> {
  return sendGoogleApi(root, call, accessToken)
}

/** `projects/{p}/databases/{d}/documents`. */
function documentsRoot(target: FirestoreTarget): string {
  return `${databaseName(target)}/documents`
}

/**
 * `projects/{p}/databases/{d}`. Both parts accept only characters that can go into a URL as they are. The index
 * requests (firestoreAdmin.ts) use the same check.
 */
export function databaseName(target: FirestoreTarget): string {
  const projectId = target?.projectId
  const databaseId = target?.databaseId

  if (typeof projectId !== 'string' || !GOOGLE_PROJECT_PATTERN.test(projectId)) {
    throw invalid('bad project id')
  }

  if (typeof databaseId !== 'string' || !FIRESTORE_DATABASE_PATTERN.test(databaseId)) {
    throw invalid('bad database id')
  }

  return `projects/${projectId}/databases/${databaseId}`
}

/**
 * An empty string for the root (`''`), otherwise `/{document path}`. The parent of a list of collection IDs or of a
 * query must be a document.
 */
function parentSuffix(parent: unknown): string {
  if (parent === '') {
    return ''
  }

  return `/${encodePath(parent, 'document')}`
}

/**
 * A path relative to `documents` as URL segments. Each segment is encoded, so that an ID with `?`, `#`, `%` or a space
 * does not split the path. A collection has an odd number of segments, a document an even number. Empty segments, `.`
 * and `..` are not accepted (Firestore does not accept these IDs either, and in a URL they move the path).
 */
function encodePath(path: unknown, kind: 'collection' | 'document'): string {
  if (typeof path !== 'string' || path === '') {
    throw invalid(`bad ${kind} path`)
  }

  const segments = path.split('/')

  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw invalid(`bad ${kind} path`)
  }

  if ((segments.length % 2 === 1) !== (kind === 'collection')) {
    throw invalid(`not a ${kind} path`)
  }

  return segments.map(encodeURIComponent).join('/')
}

function writtenDocument(write: unknown): string | null {
  if (typeof write !== 'object' || write === null) {
    return null
  }

  const value = write as { update?: { name?: unknown }; delete?: unknown; transform?: { document?: unknown } }
  const name = value.update?.name ?? value.delete ?? value.transform?.document

  return typeof name === 'string' ? name : null
}

function pageBody(pageSize: unknown, pageToken: unknown): object {
  const body: { pageSize?: number; pageToken?: string } = {}

  if (pageSize !== undefined) {
    body.pageSize = requirePageSize(pageSize)
  }

  if (pageToken !== undefined) {
    body.pageToken = requireString(pageToken)
  }

  return body
}

function appendPage(query: URLSearchParams, pageSize: unknown, pageToken: unknown) {
  if (pageSize !== undefined) {
    query.set('pageSize', String(requirePageSize(pageSize)))
  }

  if (pageToken !== undefined) {
    query.set('pageToken', requireString(pageToken))
  }
}

function appendMask(query: URLSearchParams, mask: unknown) {
  if (mask === undefined) {
    return
  }

  if (!Array.isArray(mask)) {
    throw invalid('bad mask')
  }

  for (const fieldPath of mask) {
    query.append('mask.fieldPaths', requireString(fieldPath))
  }
}

function requirePageSize(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_PAGE_SIZE) {
    throw invalid('bad page size')
  }

  return value as number
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    throw invalid('expected a string')
  }

  return value
}

function requireReadTime(value: unknown): string {
  if (typeof value !== 'string' || !READ_TIME_PATTERN.test(value)) {
    throw invalid('bad read time')
  }

  return value
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw invalid('expected a boolean')
  }

  return value
}

function requireObject(value: unknown): object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('expected an object')
  }

  return value
}

function invalid(detail: string): GoogleApiError {
  return new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, detail)
}
