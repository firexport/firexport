import type { CommonReq, FetchInterceptor, XhrInterceptor } from './type.interceptor'
import { hasNextPage, readFirestoreFieldList, readFirestoreIndexList } from '../../utils/firestoreIndexes'

// The advanced export of Firestore > Indexes (2026-09-30): passes on to the content script the responses of the two
// lists that the console receives to draw the indexes page.
//
// **Widening this bridge was approved explicitly** (2026-09-30), under these conditions:
// - Only requests with host `firestore.clients6.google.com`, **GET**, and a path that is **exactly**
//   `/v1/projects/{p}/databases/{db}/collectionGroups/-/indexes` or `…/collectionGroups/-/fields` are let through. The
//   field list only when the `filter` of the query is **exactly** what the console sends
//   (`indexConfig.usesAncestorConfig:false`). The index list only when there is no `filter` (a filtered list is not
//   "everything"). Only 2xx.
// - Carries **only index definitions, through an allowlist** (utils/firestoreIndexes.ts: collection group, field path,
//   mode, scope, density, state, TTL state, resource name). The URL, the query string (it holds the `key=` API key),
//   headers, the status code and unknown fields are not sent. This response holds no end-user data (it is schema).
// - For a failed request, a response that could not be read and a response that does not have the shape of the list,
//   **nothing** is sent, and the message of a parse error (it quotes the input) is not logged either. **That has one
//   cost** (review of 2026-09-30): the receiving side does not know that the list was requested again and failed. The
//   list received earlier stays "fully received", so if the indexes were changed outside the tab in the meantime, and
//   in the view that is not on screen, an outdated list goes into the file (see the header comment of capture.ts).
//   Reporting a failure as "that list is now unknown" would go beyond the approved conditions above (only 2xx, and the
//   status is not sent), so it needs a decision of its own and must not be widened as part of another change.
//
// Six keys are sent: `firestoreIndexesProject` and `firestoreIndexesDatabase` (decoded from the path; `(default)` is
// decoded even when it comes as `%28default%29`), `firestoreIndexesKind` (`indexes`|`fields`), `firestoreIndexesItems`
// (the filtered items), `firestoreIndexesMore` (whether the response had a `nextPageToken`) and
// `firestoreIndexesAppend` (whether the request had a `pageToken`; the receiving side joins it to the previous page).
// The receiving side is app.content/indexes/capture.ts. **The two sides do not import each other and are connected only
// by these key names**, which 'the key contract with the receiving side' in test/interceptor.indexes.test.ts pins.
//
// Measured (2026-09-30, Chrome 154, `firexport-test`): the console sends the two requests by **XHR** when it opens the
// page and every time manual/automatic is switched (`?alt=json&key=…`, with `filter=` in front for the field list).
// Everything came at once (a `nextPageToken` was never seen). The fetch branch was never seen in the real console. If
// Google changes it: when the host, path or `filter` text changes, nothing is sent, silently, and advanced stops with
// `no_capture` (alert). It does not send anything wrong. When the field names of the response change, the items are
// dropped and the comparison with the screen catches it (`stale_capture` in useApp).

/**
 * Measured: the console calls `clients6`. It is not `firestore.googleapis.com`, which the seed harness and the CLI
 * call.
 */
const INDEXES_HOST = 'firestore.clients6.google.com'

/**
 * The path of the two lists. Only when the collection group segment is `-` (all): a list of a single collection group
 * is not the "everything" of the file.
 */
const LIST_PATH = /^\/v1\/projects\/([^/]+)\/databases\/([^/]+)\/collectionGroups\/-\/(indexes|fields)$/

/**
 * The filter the console puts on the field list (decoded text). It differs from the CLI's (`… OR ttlConfig:*`): see the
 * header comment of utils/firestoreIndexes.ts.
 */
const CONSOLE_FIELDS_FILTER = 'indexConfig.usesAncestorConfig:false'

/**
 * What the request points at: which list of which project and database, and whether it is a request that continues a
 * previous page.
 */
export type FirestoreIndexesTarget = {
  project: string
  database: string
  kind: 'indexes' | 'fields'
  append: boolean
}

export const indexesFetchInterceptor: FetchInterceptor = async (req, res) => {
  // INFO: This request was an XHR when measured. The same message is posted for fetch, so that this does not die
  // silently if the console moves to it. **This branch was never seen in the real console.** `res` is **the same
  // clone** that index.ts made for the other fetch interceptors, so it is read only when the request matches (the other
  // interceptors do not match this path).
  const target = firestoreIndexesTargetOf(req)

  if (target === null || !isOk(res.status)) {
    return
  }

  postIndexes(target, parseJson(await res.text()))
}

export const indexesXhrInterceptor: XhrInterceptor = async (req, res) => {
  const target = firestoreIndexesTargetOf(req)

  if (target === null || !isOk(res.status)) {
    return
  }

  // INFO: The responseType measured was text. If the console takes it as JSON, `responseText` cannot be read
  // (readResponseText in index.ts gives ''), so the parsed `response` is used.
  postIndexes(target, res.responseType === 'json' ? res.response : parseJson(res.responseText))
}

/**
 * @internal Exported only for tests.
 *
 * The target if this is a request for the index list or the field list, otherwise null. The method is case-insensitive.
 * The project and database are decoded (null if the encoding is broken). Checking their shape (the characters of the
 * database ID) is the job of the receiving side.
 */
export function firestoreIndexesTargetOf(req: CommonReq): FirestoreIndexesTarget | null {
  if (req.host !== INDEXES_HOST || req.method.toUpperCase() !== 'GET') {
    return null
  }

  const matched = LIST_PATH.exec(req.path)
  const [, rawProject, rawDatabase, kind] = matched ?? []

  if (!rawProject || !rawDatabase || (kind !== 'indexes' && kind !== 'fields')) {
    return null
  }

  const params = new URLSearchParams(req.search)
  const filters = params.getAll('filter')

  if (kind === 'fields' ? filters.length !== 1 || filters[0] !== CONSOLE_FIELDS_FILTER : filters.length > 0) {
    return null
  }

  let project: string
  let database: string

  try {
    project = decodeURIComponent(rawProject)
    database = decodeURIComponent(rawDatabase)
  } catch {
    return null
  }

  return { project, database, kind, append: (params.get('pageToken') ?? '') !== '' }
}

/**
 * Tells the content script about the filtered list. **Only six keys are sent** (see the header comment). No URL, query
 * string, headers or status code. A response that does not have the shape of the list and a response that could not be
 * read are not sent.
 */
function postIndexes(target: FirestoreIndexesTarget, payload: unknown): void {
  const items = target.kind === 'indexes' ? readFirestoreIndexList(payload) : readFirestoreFieldList(payload)

  if (items === null) {
    return
  }

  window.postMessage(
    {
      firestoreIndexesProject: target.project,
      firestoreIndexesDatabase: target.database,
      firestoreIndexesKind: target.kind,
      firestoreIndexesItems: items,
      firestoreIndexesMore: hasNextPage(payload),
      firestoreIndexesAppend: target.append,
    },
    '*',
  )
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
