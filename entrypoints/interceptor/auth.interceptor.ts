import type { FetchInterceptor, XhrInterceptor, CommonReq } from './type.interceptor'
import { readAuthLookupRecords, readAuthUserRecords } from '../../utils/authUsers'
import type { AuthUserRecord } from '../../utils/authUsers'
import { CONSOLE_MISS_MESSAGE_KEY, shapeOf } from '../../utils/consoleMiss'

// Export of Authentication > Users (2026-09-29): hands the content script the responses of the requests with which the
// console fills the user table.
//
// **Widening this bridge was explicitly approved.** There were three conditions: look at a response only after
// narrowing down to the host, POST and the exact path; do not send `passwordHash`; and do not send headers or the query
// string.
//
// - **The request body is not sent.** The text of the console's search box (an end user's email or phone number) goes
//   into the body as `expression` (measured). The receiver matches rows by UID, so it does not need to know which query
//   a response belonged to.
// - **The response is filtered here before it is sent.** The other bridges (document list, editor runs) send the raw
//   response and the receiver reads it, but here the raw response contains `passwordHash`, so this breaks with that
//   division of work. The filter is an allowlist (utils/authUsers.ts).
// - **Failed requests, responses that cannot be read, and requests that only count send nothing.** The receiver just
//   holds the most recently seen record for each UID, so it never needs to know about a 'failure'. The message of a
//   parse error (which quotes part of the input) does not leave this script either.
//
// The same host also serves `/v2/projects/{p}/config` (with the project's scrypt `signerKey` in plain text, see
// docs/console-export-survey.md) and the provider settings of `/admin/v2/...`. The response is opened **only when the
// path is exactly `/v1/projects/{p}/accounts:query`**.
//
// **On 2026-11-28 one more path was added, also explicitly approved.** The console's own inline 'Add user' form creates
// the user with `/v1/accounts:signUp`, then immediately reads that user with `/v1/accounts:lookup` and puts it at the
// top of the table. It does not query the list again (measured). So this tab had no record of that user and the export
// was a `cache_miss`. What is taken is a 2xx response of **exactly `/v1/accounts:lookup`**, with the same filter and
// message shape as above. One thing differs: this path has no project, so **only `targetProjectId` is read from the
// request body** (a body with `tenantId` is not taken, for the same reason that tenant paths are not). The rest of the
// body (the UID, email or phone number being looked up) is neither looked at nor sent.

/**
 * Measured (2026-09-29): the console calls `identitytoolkit.clients6.google.com`, not the `googleapis.com` that the
 * seed harness calls.
 */
const ACCOUNTS_QUERY_HOST = 'identitytoolkit.clients6.google.com'

/**
 * The user query of a project. The tenant path (`/v1/projects/{p}/tenants/{t}/accounts:query`) is not taken: it has
 * never been seen in the Firebase console, and UIDs can overlap between tenants, so grouping them under one project
 * would attach another tenant's record to a row.
 */
const ACCOUNTS_QUERY_PATH = /^\/v1\/projects\/([^/]+)\/accounts:query$/

/**
 * The request with which the console reads one user (measured 2026-11-28: right after the inline 'Add user' form
 * creates it, XHR). The project is in the body, not in the path. REST also has `/v1/projects/{p}/accounts:lookup` with
 * the project in the path, but it has not been seen in the console, so it is not taken.
 */
const ACCOUNTS_LOOKUP_PATH = '/v1/accounts:lookup'

/**
 * How to read the response into records: the name of the user array differs by path (`userInfo`, `users`).
 * `requestBody` is there only for the list query (`accounts:query`): the console change detection (authUsersMissOf)
 * uses it only to see 'whether the request asked for users'. It is not put into the message.
 */
type AuthUsersRoute = { project: string; read: (payload: unknown) => AuthUserRecord[] | null; requestBody?: unknown }

export const authFetchInterceptor: FetchInterceptor = async (req, res) => {
  // INFO: When measured, this request was an XHR (authXhrInterceptor below). This posts the same message so that
  // nothing silently dies if the console moves to fetch; **this branch has never been seen in the real console.** `res`
  // is the clone made by index.ts and is read only when the request matches. The Firestore interceptor has a different
  // host, so it does not read the same clone (the two never match one request).
  const route = authUsersRouteOf(req)

  if (route === null || !isOk(res.status)) {
    return
  }

  postAccounts(route, parseJson(await res.text()))
}

export const authXhrInterceptor: XhrInterceptor = async (req, res) => {
  const route = authUsersRouteOf(req)

  if (route === null || !isOk(res.status)) {
    return
  }

  // INFO: The responseType measured was text. If the console takes it as JSON, `responseText` cannot be read
  // (readResponseText in index.ts gives ''), so the parsed `response` is used.
  postAccounts(route, res.responseType === 'json' ? res.response : parseJson(res.responseText))
}

/** For a request that carries user records, its project and how to read the response; otherwise null. */
function authUsersRouteOf(req: CommonReq & { body?: unknown }): AuthUsersRoute | null {
  const queryProject = accountsQueryProjectOf(req)

  if (queryProject !== null) {
    return { project: queryProject, read: readAuthUserRecords, requestBody: req.body }
  }

  const lookupProject = accountsLookupProjectOf(req)

  return lookupProject === null ? null : { project: lookupProject, read: readAuthLookupRecords }
}

/**
 * @internal Exported for tests only.
 *
 * For a request of the user table, its project ID (decoded); otherwise null. The method is case-insensitive: the case
 * bug of `isFirestoreReq` is pinned and is not carried over into new checks.
 */
export function accountsQueryProjectOf(req: CommonReq): string | null {
  if (req.host !== ACCOUNTS_QUERY_HOST || req.method.toUpperCase() !== 'POST') {
    return null
  }

  const project = ACCOUNTS_QUERY_PATH.exec(req.path)?.[1]

  if (!project) {
    return null
  }

  try {
    return decodeURIComponent(project)
  } catch {
    return null
  }
}

/**
 * @internal Exported for tests only.
 *
 * For the request with which the console reads one user (`POST /v1/accounts:lookup`), `targetProjectId` of the body;
 * otherwise null (2026-11-28). The body is parsed **only when it is text**, and only that field and the presence of
 * `tenantId` are looked at: the UID, email or phone number being looked up is not read. Parse errors are swallowed
 * (they quote the input). The receiver (auth/capture.ts) checks the shape of the project ID again.
 */
export function accountsLookupProjectOf(req: CommonReq & { body?: unknown }): string | null {
  if (req.host !== ACCOUNTS_QUERY_HOST || req.method.toUpperCase() !== 'POST' || req.path !== ACCOUNTS_LOOKUP_PATH) {
    return null
  }

  if (typeof req.body !== 'string') {
    return null
  }

  const body = parseJson(req.body)

  if (body === null || typeof body !== 'object' || Array.isArray(body) || 'tenantId' in body) {
    return null
  }

  const project = (body as { targetProjectId?: unknown }).targetProjectId

  return typeof project === 'string' && project !== '' ? project : null
}

/**
 * Tells the content script about the filtered users. **It sends only two things**: the project ID and the filtered
 * records. No request body, headers, query string or status code. A response without a user array (`userInfo`, or
 * `users` for lookup), such as a request that only counts or a lookup that found nothing, is not sent, and neither is
 * one that cannot be read.
 */
function postAccounts(route: AuthUsersRoute, payload: unknown): void {
  const users = route.read(payload)

  if (users === null) {
    // INFO: Console change detection (2026-12-21, utils/consoleMiss.ts), explicitly approved. This is the third message
    // shape this bridge posts: a single key (`firexportConsoleMiss`) with the name of the spot and **only the names of
    // the top-level keys** of the response. Project, users, request body, status and headers are not sent.
    const shape = route.read === readAuthUserRecords ? authUsersMissOf(route.requestBody, payload) : null

    if (shape !== null) {
      window.postMessage({ [CONSOLE_MISS_MESSAGE_KEY]: { point: 'auth_users_unparsed', shape } }, '*')
    }

    return
  }

  window.postMessage({ authUsersProject: route.project, authUsers: users }, '*')
}

/**
 * @internal Exported for tests only.
 *
 * When a 2xx response of `accounts:query` could not be read as a user array (readAuthUserRecords is null): if that
 * means the console changed the shape, the shape of the response (names of the top-level keys, no values); otherwise
 * null. It counts **only what is certain**:
 * - It is not a JSON object (unreadable text, an array, null), or `userInfo` is there but is not an array → changed.
 * - `{ recordsCount }` for a request that only counts (`returnUserInfo: false`), a project without users (proto3 JSON
 *   leaves out 0 and empty arrays, giving `{}`), a page past the end (`offset` ≥ `recordsCount`) → normal.
 * - Users were asked for and `recordsCount` is greater than `offset`, but there is no `userInfo` → changed (the day the
 *   array gets renamed).
 */
export function authUsersMissOf(requestBody: unknown, payload: unknown): string | null {
  if (readAuthUserRecords(payload) !== null) {
    return null
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || 'userInfo' in payload) {
    return shapeOf(payload) ?? 'unknown'
  }

  const body = typeof requestBody === 'string' ? parseJson(requestBody) : null

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const { returnUserInfo, offset } = body as { returnUserInfo?: unknown; offset?: unknown }

  if (returnUserInfo === false) {
    return null
  }

  const count = Number((payload as { recordsCount?: unknown }).recordsCount)
  const start = offset === undefined ? 0 : Number(offset)

  if (!Number.isFinite(count) || !Number.isFinite(start) || count <= start) {
    return null
  }

  return shapeOf(payload) ?? 'unknown'
}

/**
 * null if it cannot be read. The message of the exception quotes the input, so it is swallowed here (and not logged
 * either).
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isOk(status: number): boolean {
  return status >= 200 && status < 300
}
