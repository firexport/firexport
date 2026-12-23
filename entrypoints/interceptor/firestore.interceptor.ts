import type { FetchInterceptor, XhrInterceptor, CommonReq, XhrReq } from './type.interceptor'

// INFO: Every response gets a new id. saveData in the content script uses this id to keep a separate buffer per stream.
// Before that, when the cut-off tail of one response was joined to the first chunk of another, the brace depth never
// closed and every document after it was lost. The random prefix keeps ids from colliding even if this script is
// injected twice (although the patch guard keeps the second one's interceptor from running).
const STREAM_ID_PREFIX = Math.random().toString(36).slice(2, 8)
let streamSeq = 0

function nextStreamId(): string {
  streamSeq += 1

  return `${STREAM_ID_PREFIX}-${streamSeq}`
}

export const firestoreFetchInterceptor: FetchInterceptor = async (req, res) => {
  // INFO: When measured (2026-09-24), the editor's run was an XHR (firestoreXhrInterceptor below). The same message is
  // sent here so that things do not silently die if the console moves to fetch. This branch **has never been observed
  // in the real console.** If the body is not a string (a stream that came as a Request), the request text is not
  // included. The response alone is enough for the results, and the request text is used only to tell whether it is
  // Mongo.
  if (isExecutePipelineReq(req)) {
    const text = isOk(res.status) ? await res.text() : null

    postPipelineRun(req.path, req.body, res.status, text)
    return
  }

  // INFO: The editor's **new run request** (measured 2026-12-14, see isPipelineRowsReq below). The console runs with
  // this request instead of `executePipeline`. Other GraphQL operations can come to the same address, so the response
  // is read **only when the operation name in the request body matches** (pipelineRowsRunOf). Otherwise this returns
  // without touching the body. The request body is a clone (index.ts), so reading it does not affect the console's
  // request.
  if (isPipelineRowsReq(req)) {
    const run = pipelineRowsRunOf(await requestBodyText(req.body))

    if (run) {
      let status = res.status
      let text: string | null = null

      // INFO: A failed run also comes as 200 (the error is inside the body), and the console aborts that request
      // (measured: `net::ERR_ABORTED` after the whole body had arrived). If it is aborted before the whole body
      // arrives, `text()` throws, and then it is reported as an aborted request (0). If this were passed over silently,
      // the receiving side would keep holding the previous run.
      if (isOk(status)) {
        try {
          text = await res.text()
        } catch {
          status = 0
        }
      }

      postPipelineRowsRun(run, status, text)
    }

    return
  }

  // INFO: The Write stream with which the console deletes fields and documents (measured 2026-12-11, see
  // isWriteChannelReq below). The response body is not read; only the writes in the request body are counted. The
  // console sends this request as a `Request`, so the body is a stream (measured the same day). What this branch
  // receives is a **clone** of the request (index.ts), so it may be read here.
  if (isWriteChannelReq(req)) {
    if (isOk(res.status)) {
      postWriteChannelUsage(await requestBodyText(req.body))
    }

    return
  }

  if (!isFirestoreReq(req)) {
    return
  }

  if (!res.ok || !res.body) {
    return
  }

  const streamId = nextStreamId()
  const streamDatabase = databaseOfListenReq(req)

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8') // INFO: The http message states utf-8 explicitly. If that ever changes, this must be adapted.

  try {
    while (true) {
      const { done, value } = await reader.read() // INFO: The wait here is quite long. If the 'Run' button is pressed while waiting, data starts to come in again.

      if (done) {
        break
      }

      if (!value) {
        continue
      }

      const chunkedText = decoder.decode(value, { stream: true })

      window.postMessage(
        {
          firestoreStreamId: streamId,
          firestoreChunkedText: chunkedText,
          firestoreStreamDatabase: streamDatabase,
        },
        '*',
      )
    }
  } catch (e) {
    console.log(e)
  } finally {
    // INFO: Reports the end, whether it finished normally or with an exception. It is the signal for the receiving side
    // to discard the unfinished tail of this stream.
    window.postMessage(
      {
        firestoreStreamId: streamId,
        firestoreStreamEnd: true,
      },
      '*',
    )
  }
}

export const firestoreXhrInterceptor: XhrInterceptor = async (req, res) => {
  // INFO: A run of the Enterprise query editor (2026-09-24). **This is before the 2xx check**, because failed runs
  // (such as a 400 for a syntax error) must be reported too. The console empties the result table then (measured:
  // `0~0/0` and one line of warning), and if we did not know that, we would export the results of the previous run.
  if (isExecutePipelineReq(req)) {
    postPipelineRun(req.path, req.body, res.status, isOk(res.status) ? res.responseText : null)
    return
  }

  // INFO: The branch for the editor's new run request coming as an XHR. When measured, it was fetch
  // (firestoreFetchInterceptor). The same message is sent here so that things do not silently die if the console moves.
  // **Never observed in the real console.** Like `executePipeline` above, this is before the 2xx check.
  if (isPipelineRowsReq(req)) {
    const run = pipelineRowsRunOf(await requestBodyText(req.body))

    if (run) {
      postPipelineRowsRun(run, res.status, isOk(res.status) ? res.responseText : null)
    }

    return
  }

  if (!isOk(res.status)) {
    return
  }

  if (isDocumentListReq(req)) {
    // INFO: This is not a stream but **one piece of JSON that arrives at once**, so there is no framing and no buffer.
    // That is why its keys are entirely different from the firestoreStreamId family: the receiving side
    // (firestore/documentList.ts) must not mix the two in the same listener. Interpreting it is the content script's
    // job (the same division of work as saveData interpreting Listen frames; this side only transports).
    window.postMessage(
      {
        firestoreListCollection: collectionNameOfListReq(req.path),
        firestoreListText: res.responseText,
        firestoreListAppend: new URLSearchParams(req.search).has('pageToken'),
      },
      '*',
    )

    return
  }

  // INFO: The full results of the query builder (measured 2026-10-20, see isRunQueryReq below). Like the document ID
  // list it is **one piece of JSON that arrives at once**, so there is no buffer, and its key is entirely different
  // from the Listen family. The **only** thing sent is the response text. The request headers (`Authorization`), the
  // query string (API key) and the request body (the query) are not sent. The document names contain the project and
  // database, so the receiving side (firestore/runQuery.ts) needs to know nothing else.
  if (isRunQueryReq(req)) {
    // INFO: For a query with a field mask the documents come in part only, and the cache replaces whole documents by
    // name, so they would overwrite complete documents (header comment of firestore/runQuery.ts). So the response is
    // not sent, and **only the count** goes to the meter (postMaskedRunQueryRead; this is the query sent by the filter
    // card of the Panel view). The body is looked at only for that and is not sent.
    if (hasFieldMask(req.body)) {
      postMaskedRunQueryRead(req.path, req.body, res.responseText)
    } else if (res.responseText) {
      // With an empty text (it could not be read because `responseType` is not text, see readResponseText) there is
      // nothing to send.
      window.postMessage({ firestoreRunQueryText: res.responseText }, '*')
    }

    return
  }

  // INFO: Two requests counted by the read meter (2026-09-26, app.content/firestore/readMeter.ts). They are billed but
  // carry no values we can use in the cache, so **only the count** is sent, without the response text, the headers
  // (`Authorization`) or the query string (API key). Both were XHR when measured. They have never been seen as fetch,
  // so nothing is done on the fetch side (if the console moves them, they silently stop being counted). Only 2xx is
  // counted, because this is after the isOk check above. Whether failed requests are billed has not been measured.
  const collectionListTarget = listCollectionIdsTargetOf(req)

  if (collectionListTarget) {
    postMeterRead('collection_list', collectionListTarget.database, collectionListTarget.collection)
    postCollectionIds(req, collectionListTarget, res.responseText)
    return
  }

  const kindQueryDatabase = datastoreKindQueryDatabaseOf(req)

  if (kindQueryDatabase) {
    postMeterRead('kind_query', kindQueryDatabase, '')
    postKindIds(kindQueryDatabase, res.responseText)
    return
  }

  // INFO: Console usage (2026-12-11: the read meter also counts writes and deletes). The console's writes and deletes,
  // the reads before a write, and the query builder's COUNT. Like the two above, **only the count** is sent
  // (postMeterRead), without the request or response text (document values, queries), the headers or the query string.
  // Only 2xx is counted (this is after the isOk check above).
  if (noteConsoleUsage(req, res.responseText)) {
    return
  }

  // The branch for the Write stream coming as an XHR. When measured, it was fetch (firestoreFetchInterceptor). It is
  // here for the same reason as the XHR branch of Listen.
  if (isWriteChannelReq(req)) {
    postWriteChannelUsage(await requestBodyText(req.body))
    return
  }

  if (!isFirestoreReq(req)) {
    return
  }

  const streamId = nextStreamId()
  const chunkedText = res.responseText

  window.postMessage(
    {
      firestoreStreamId: streamId,
      firestoreChunkedText: chunkedText,
      firestoreStreamDatabase: databaseOfListenReq(req),
    },
    '*',
  )

  window.postMessage(
    {
      firestoreStreamId: streamId,
      firestoreStreamEnd: true,
    },
    '*',
  )
}

/** @internal Exported for tests only. At runtime it is not used outside this module. */
export function isFirestoreReq(req: CommonReq): boolean {
  return (
    req.host === 'firestore.clients6.google.com' &&
    req.path === '/google.firestore.v1.Firestore/Listen/channel' &&
    req.method === 'GET'
  )
}

/**
 * The decoded `database` parameter of a Listen request URL (`projects/{p}/databases/(default)`). Null if absent.
 *
 * Measured 2026-09-26: the console's `Listen/channel` URL carries `database=projects%2F{p}%2Fdatabases%2F(default)`. A
 * `targetChange` in a Listen frame has no document name, so **this is the only way to know which database a query
 * belongs to**. The read meter uses it to decide where to record the minimum of 1 read for a query that ended without
 * documents (app.content/firestore/readMeter.ts). It is included only in chunk messages. The receiving side checks its
 * shape: this bridge has no origin check, so the receiving side does not trust it anyway.
 */
function databaseOfListenReq(req: CommonReq): string | null {
  const database = new URLSearchParams(req.search).get('database')

  return database ? database : null
}

/**
 * The two paths of `:listCollectionIds`: top level (`…/documents:listCollectionIds`) and below a document
 * (`…/documents/{document path}:listCollectionIds`). The document path is matched greedily, up to the verb, so even if
 * a document ID contains `:`, only the final `:listCollectionIds` is the verb.
 */
const LIST_COLLECTION_IDS_PATH = /^\/v1\/(projects\/[^/]+\/databases\/[^/]+)\/documents(?:\/(.+))?:listCollectionIds$/

/**
 * @internal Exported for tests only.
 *
 * **The request with which the console asks for the list of collection IDs** (measured 2026-09-26, `firexport-test`,
 * Chrome 153, Korean console): `POST /v1/projects/{p}/databases/{db}/documents:listCollectionIds?pageSize=300` (top
 * level) and `POST …/documents/{document path}:listCollectionIds?pageSize=300` (every time a document is opened in the
 * Panel view). It is an XHR. **The query builder calls it once for every row of the result**: for 60 rows of `bigcoll`
 * there were 60 POSTs, from `…/documents/bigcoll/n001:listCollectionIds` … to `n060`. The billing rule is 1 read per
 * request (`collection_list` in utils/readMeter.ts).
 */
export function isListCollectionIdsReq(req: CommonReq): boolean {
  return listCollectionIdsTargetOf(req) !== null
}

/**
 * The database of a `:listCollectionIds` request and **the path of the collection that holds the document**
 * (`bigcoll/n001` → `bigcoll`, `a/b/c/d` → `a/b/c`). At the top level the collection is `''`. Null if it is not such a
 * request.
 */
function listCollectionIdsTargetOf(req: CommonReq): { database: string; collection: string } | null {
  if (req.host !== 'firestore.clients6.google.com' || req.method.toUpperCase() !== 'POST') {
    return null
  }

  const matched = LIST_COLLECTION_IDS_PATH.exec(req.path)
  const database = matched?.[1]

  if (!matched || !database) {
    return null
  }

  const documentPath = matched[2]
  let collection = ''

  if (documentPath !== undefined) {
    const segments = documentPath.split('/')

    // A document path has an even number of segments. `:listCollectionIds` below a collection is a shape the console
    // does not call, so it is not counted.
    if (segments.length % 2 !== 0 || segments.some((segment) => segment === '')) {
      return null
    }

    collection = segments.slice(0, -1).join('/')
  }

  try {
    return { database: decodeURIComponent(database), collection: decodeURIComponent(collection) }
  } catch {
    return null
  }
}

/**
 * Whether it can be taken as one collection ID (same as `isCollectionId` in app.content/firestore/schema/shape.ts; this
 * script is bundled separately and does not import it).
 */
function isCollectionIdForSchema(id: unknown): id is string {
  return typeof id === 'string' && id !== '' && !id.includes('/') && !/^__.*__$/.test(id) && id.length <= 1500
}

/**
 * Collection path → path shape (with `{id}` in place of document IDs, as `collectionShapeOf` in shape.ts). `''` is the
 * top level. Null if it does not have the shape.
 */
function collectionShapeForSchema(collectionPath: string): string | null {
  if (collectionPath === '') {
    return ''
  }

  const segments = collectionPath.split('/')

  if (segments.length % 2 !== 1) {
    return null
  }

  const shaped: string[] = []

  for (const [index, segment] of segments.entries()) {
    if (index % 2 === 1) {
      if (segment === '') {
        return null
      }

      shaped.push('{id}')
    } else if (isCollectionIdForSchema(segment)) {
      shaped.push(segment)
    } else {
      return null
    }
  }

  return shaped.join('/')
}

/** The maximum number of IDs in one message. The console receives 300 per page. */
const SCHEMA_ID_MESSAGE_LIMIT = 1000

/**
 * Tells the script's structure store (`saveSchemaCollections` in app.content/firestore/schema/collect.ts) the
 * collection IDs the console received (2026-12-16, script stage 4). Only four things are sent: **the IDs, the database,
 * the path shape of the parent collection (with document IDs replaced by `{id}`), and whether all were received**.
 * Document IDs, the response text, headers and the query string are not sent. It is separate from the meter message
 * (postMeterRead), which promises to carry only counts.
 *
 * "All were received" means that the top-level list came as a first page and not as a continuation (no `pageToken` in
 * the request) and that there is no next page (no `nextPageToken`).
 */
function postCollectionIds(req: XhrReq, target: { database: string; collection: string }, responseText: string): void {
  try {
    const parent = collectionShapeForSchema(target.collection)
    const response = parseJsonObject(responseText)
    const ids = response?.collectionIds

    if (parent === null || !Array.isArray(ids)) {
      return
    }

    const valid = ids.filter(isCollectionIdForSchema).slice(0, SCHEMA_ID_MESSAGE_LIMIT)
    const requestBody = parseJsonObject(req.body)
    const isComplete =
      target.collection === '' &&
      !new URLSearchParams(req.search).has('pageToken') &&
      typeof requestBody?.pageToken !== 'string' &&
      typeof response?.nextPageToken !== 'string'

    window.postMessage(
      {
        firestoreCollectionIds: valid,
        firestoreCollectionIdsDatabase: target.database,
        firestoreCollectionIdsParent: parent,
        firestoreCollectionIdsComplete: isComplete,
      },
      '*',
    )
  } catch (e) {
    console.log(e)
  }
}

/**
 * Tells the structure store the kind names received by the console's `__kind__` query (that is, the collection group
 * IDs of every depth; the parents are not known). Each is the last `name` of `batch.entityResults[].entity.key.path` in
 * the response. Only the IDs and the database are sent.
 */
function postKindIds(database: string, responseText: string): void {
  try {
    const results = (parseJsonObject(responseText)?.batch as { entityResults?: unknown } | undefined)?.entityResults

    if (!Array.isArray(results)) {
      return
    }

    const ids: string[] = []

    for (const result of results) {
      const path = (result as { entity?: { key?: { path?: unknown } } } | null)?.entity?.key?.path
      const name = Array.isArray(path) ? (path.at(-1) as { name?: unknown } | undefined)?.name : undefined

      if (isCollectionIdForSchema(name) && ids.length < SCHEMA_ID_MESSAGE_LIMIT) {
        ids.push(name)
      }
    }

    window.postMessage({ firestoreKindIds: ids, firestoreKindIdsDatabase: database }, '*')
  } catch (e) {
    console.log(e)
  }
}

/**
 * The query path of the Datastore API: `/v1/projects/{p}:runQuery`. The database is not in the path but in `databaseId`
 * of the body.
 */
const DATASTORE_RUN_QUERY_PATH = /^\/v1\/projects\/([^/:]+):runQuery$/

/**
 * @internal Exported for tests only.
 *
 * **The Datastore metadata query with which the query builder fills its collection list** (measured 2026-09-26):
 * `POST https://datastore.clients6.google.com/v1/projects/{p}:runQuery?alt=json&key=…`, XHR, body
 * `{"databaseId":"","query":{"kind":[{"name":"__kind__"}]}}`. It is a keys-only metadata query, so it is 1 read per
 * query.
 *
 * **A runQuery that is not `__kind__` is not counted.** This is the only one seen in the console, and entity queries
 * follow a different rule, billed per entity returned, so counting something unmeasured as 1 would give a wrong number.
 * The body is looked at only after narrowing down by host, POST and the exact path.
 */
export function isDatastoreKindQueryReq(req: CommonReq & { body: unknown }): boolean {
  return datastoreKindQueryDatabaseOf(req) !== null
}

/**
 * The database of a `__kind__` query (`projects/{p}/databases/{db}`; `(default)` if `databaseId` is empty). Null if it
 * is not such a query.
 */
function datastoreKindQueryDatabaseOf(req: CommonReq & { body: unknown }): string | null {
  if (req.host !== 'datastore.clients6.google.com' || req.method.toUpperCase() !== 'POST') {
    return null
  }

  const project = DATASTORE_RUN_QUERY_PATH.exec(req.path)?.[1]

  if (!project || typeof req.body !== 'string') {
    return null
  }

  let body: { databaseId?: unknown; query?: { kind?: unknown } } | null

  try {
    body = JSON.parse(req.body)
  } catch {
    return null
  }

  const kinds = body?.query?.kind

  if (!Array.isArray(kinds) || !kinds.some((kind) => kind?.name === '__kind__')) {
    return null
  }

  const databaseId = body?.databaseId ?? ''

  if (typeof databaseId !== 'string' || databaseId.includes('/')) {
    return null
  }

  try {
    return `projects/${decodeURIComponent(project)}/databases/${databaseId || '(default)'}`
  } catch {
    return null
  }
}

/**
 * The sources for which the interceptor reports only a count (same as INTERCEPTED_SOURCES in
 * app.content/firestore/readMeter.ts).
 */
type MeterSource = 'collection_list' | 'kind_query' | 'run_query' | 'panel_filter' | 'write_check' | 'write' | 'delete'

/**
 * Reports one request to the read meter (Console usage) with **only four things**: the source, the database, the
 * collection path and the count. The response text, the request text, headers and the query string are not sent.
 * Interpreting it is up to the receiving side (saveReadMeterRead in app.content/firestore/readMeter.ts). A count of 1
 * is left out, which is the shape the two sources of 2026-09-26 (1 per request) have always had.
 */
function postMeterRead(source: MeterSource, database: string, collection: string, count = 1): void {
  window.postMessage(
    {
      firestoreMeterRead: source,
      firestoreMeterDatabase: database,
      firestoreMeterCollection: collection,
      ...(count === 1 ? {} : { firestoreMeterCount: count }),
    },
    '*',
  )
}

/** Counts collected per source, database and collection. There is one message per group. */
class UsageTally {
  private readonly counts = new Map<
    string,
    { source: MeterSource; database: string; collection: string; count: number }
  >()

  add(source: MeterSource, database: string, collection: string, count = 1): void {
    if (!(count > 0)) {
      return
    }

    const key = `${source}\u0000${database}\u0000${collection}`
    const entry = this.counts.get(key)

    if (entry) {
      entry.count += count
    } else {
      this.counts.set(key, { source, database, collection, count })
    }
  }

  post(): void {
    for (const { source, database, collection, count } of this.counts.values()) {
      postMeterRead(source, database, collection, count)
    }
  }
}

/**
 * A console request below `/v1/projects/{p}/databases/{db}/documents`: the database and what follows `documents`
 * (`:verb` or `/path`). If `rest` is an empty string, nothing follows `documents`.
 */
const DOCUMENTS_PATH = /^\/v1\/(projects\/[^/]+\/databases\/[^/]+)\/documents(.*)$/

/**
 * @internal Exported for tests only.
 *
 * **Counts the console's writes and deletes, the reads before a write, and the query builder's COUNT** (measured
 * 2026-12-11: `firexport-test`, Chrome 159, Korean console. Compared against `UpdateDocument` and `Write` in the audit
 * logs and, in Cloud Monitoring, `read_ops_count` (LOOKUP, NOT_FOUND), `write_ops_count` (CREATE, UPDATE, UPDATE_NOOP)
 * and `delete_ops_count`). All of them are XHRs to `firestore.clients6.google.com`:
 *
 * - **The check when adding a document or a field**: `POST …/documents:batchGet` (body `{"documents":[name]}`, response
 *   `[{found|missing, readTime}]`) followed by `POST …/documents:commit` (body
 *   `{"writes":[{"verify":name, "currentDocument":{…}}]}`). `batchGet` is 1 read per requested document (also 1 for a
 *   document that does not exist: it was billed as `NOT_FOUND`), and the billing documentation counts `verify` as a
 *   **read** (in the metrics it shows as `UPDATE_NOOP` and as a NOOP on the delete side). Both are `write_check`.
 * - **Saving a document and editing a field**: `PATCH …/documents/{document}?alt=json` (without a mask for a new
 *   document, with `updateMask.fieldPaths=…` for an edit). 1 write (`write`).
 * - **The scan when deleting a document**: before deleting, `GET …/documents/{document}?pageSize=300&recursive=true`
 *   fetches the subdocuments (`{}` or `{"documents":[…]}`). 1 per document returned, at least 1 (`write_check`). The
 *   delete itself is the Write stream (isWriteChannelReq).
 * - **The query builder's COUNT**: `POST …/documents:runAggregationQuery` (`explainOptions.analyze`).
 *   `explainMetrics.executionStats.readOperations` of the last element of the response as is (1 if absent), added to
 *   `run_query` (the same rule as for the runQuery of 2026-10-20).
 * - `DELETE …/documents/{document}` has never been seen in the console. It is REST's delete and can mean only one
 *   thing, so it is counted as 1 delete (`delete`).
 *
 * True if something was counted (that is, if the request was recognized).
 */
export function noteConsoleUsage(req: XhrReq, responseText: string): boolean {
  if (req.host !== 'firestore.clients6.google.com') {
    return false
  }

  const matched = DOCUMENTS_PATH.exec(req.path)
  const rawDatabase = matched?.[1]
  const rest = matched?.[2]

  if (!rawDatabase || rest === undefined) {
    return false
  }

  let database: string

  try {
    database = decodeURIComponent(rawDatabase)
  } catch {
    return false
  }

  const method = req.method.toUpperCase()
  const tally = new UsageTally()

  if (method === 'POST' && rest === ':batchGet') {
    for (const entry of parseJsonArray(responseText)) {
      const { found, missing } = (entry ?? {}) as { found?: { name?: unknown } | null; missing?: unknown }
      const name = typeof found?.name === 'string' ? found.name : typeof missing === 'string' ? missing : null
      const location = name === null ? null : locationOfName(name)

      if (location && location.database === database) {
        tally.add('write_check', database, location.collection)
      }
    }

    tally.post()
    return true
  }

  if (method === 'POST' && rest === ':commit') {
    countWrites(parseJsonObject(req.body)?.writes, tally, database)
    tally.post()
    return true
  }

  if (method === 'POST' && /^(?:\/.+)?:runAggregationQuery$/.test(rest)) {
    const parent = rest.startsWith('/') ? rest.slice(1, rest.lastIndexOf(':')) : ''
    const query = (parseJsonObject(req.body)?.structuredAggregationQuery as { structuredQuery?: unknown } | null)
      ?.structuredQuery

    tally.add('run_query', database, queriedCollectionOf(parent, query), readOperationsOf(parseJsonArray(responseText)))
    tally.post()
    return true
  }

  const documentPath = documentPathOf(rest)

  if (documentPath === null) {
    return false
  }

  const collection = documentPath.split('/').slice(0, -1).join('/')

  if (method === 'PATCH') {
    tally.add('write', database, collection)
  } else if (method === 'DELETE') {
    tally.add('delete', database, collection)
  } else if (method === 'GET' && new URLSearchParams(req.search).get('recursive') === 'true') {
    const documents = (parseJsonObject(responseText)?.documents ?? []) as unknown

    tally.add('write_check', database, collection, Math.max(1, Array.isArray(documents) ? documents.length : 0))
  } else {
    return false
  }

  tally.post()
  return true
}

/**
 * @internal Exported for tests only.
 *
 * **The Write stream of the Firestore SDK with which the console deletes fields and documents** (measured 2026-12-11):
 * deleting a field (Shift + trash icon) and deleting a document ("Delete document" → "Start delete") send
 * `POST /google.firestore.v1.Firestore/Write/channel?VER=8&database=…` with **fetch**. The body is WebChannel's form
 * text: `count=1&ofs=N&req0___data__={"streamToken":"…","writes":[…]}`. Deleting a field is a single `update` (with a
 * field mask), and deleting a document is one `delete` per subdocument (`Write` in the audit logs and the metrics had
 * those numbers). The body of the first request, which opens the stream, carries `headers=…` (the console's auth
 * headers and API key) and `req0___data__={"database":…}`. **That body is not sent anywhere.** Only the kind of write
 * and the document name are read here and turned into counts.
 */
export function isWriteChannelReq(req: CommonReq): boolean {
  return (
    req.host === 'firestore.clients6.google.com' &&
    req.path === '/google.firestore.v1.Firestore/Write/channel' &&
    req.method.toUpperCase() === 'POST'
  )
}

/**
 * Request body → text. Strings and `URLSearchParams` are taken as is; streams, Blobs and bytes are read (the body of a
 * fetch `Request` is a stream). Null if it cannot be read. The body received is a clone of the request's (index.ts), so
 * reading it does not affect the console's request.
 */
async function requestBodyText(body: unknown): Promise<string | null> {
  if (typeof body === 'string') {
    return body
  }

  if (body instanceof URLSearchParams) {
    return body.toString()
  }

  if (
    body instanceof ReadableStream ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  ) {
    try {
      return await new Response(body as BodyInit).text()
    } catch {
      return null
    }
  }

  return null
}

/**
 * Counts the writes in the body of a Write stream request (the `writes` of every `reqN___data__`). Called only for a
 * 2xx response (the server received it). The result of a write comes another way (the response to a GET), so a write
 * rejected because its precondition failed is counted too. That is rare on the console's screens.
 */
function postWriteChannelUsage(text: string | null): void {
  if (text === null) {
    return
  }

  const tally = new UsageTally()

  for (const [key, value] of new URLSearchParams(text)) {
    if (/^req\d+___data__$/.test(key)) {
      countWrites(parseJsonObject(value)?.writes, tally, null)
    }
  }

  tally.post()
}

/**
 * Counts a list of Firestore `Write`s: `update` and `transform` are writes, `delete` is a delete, and `verify` is a
 * read before a write. If the database in the document name differs from `database` (when given), it is not counted.
 */
function countWrites(writes: unknown, tally: UsageTally, database: string | null): void {
  if (!Array.isArray(writes)) {
    return
  }

  for (const write of writes) {
    const value = (write ?? {}) as {
      update?: { name?: unknown } | null
      transform?: { document?: unknown } | null
      delete?: unknown
      verify?: unknown
    }
    const counted: [MeterSource, unknown] | null =
      value.update && typeof value.update === 'object'
        ? ['write', value.update.name]
        : value.transform && typeof value.transform === 'object'
          ? ['write', value.transform.document]
          : value.delete !== undefined
            ? ['delete', value.delete]
            : value.verify !== undefined
              ? ['write_check', value.verify]
              : null

    if (counted === null || typeof counted[1] !== 'string') {
      continue
    }

    const location = locationOfName(counted[1])

    if (location && (database === null || location.database === database)) {
      tally.add(counted[0], location.database, location.collection)
    }
  }
}

/**
 * Document name (`projects/{p}/databases/{db}/documents/{path}`) → the database and the path of the document's
 * collection. Null if it is not a document.
 */
function locationOfName(name: string): { database: string; collection: string } | null {
  const matched = /^(projects\/[^/]+\/databases\/[^/]+)\/documents\/(.+)$/s.exec(name)
  const database = matched?.[1]
  const path = matched?.[2]

  if (!database || !path) {
    return null
  }

  const segments = path.split('/')

  return segments.length % 2 === 0 ? { database, collection: segments.slice(0, -1).join('/') } : null
}

/**
 * If what follows `documents` is `/{document path}`, that path decoded, otherwise (a collection, a verb, an empty
 * segment) null.
 */
function documentPathOf(rest: string): string | null {
  if (!rest.startsWith('/') || rest.includes(':')) {
    return null
  }

  const segments = rest.slice(1).split('/')

  if (segments.length % 2 !== 0 || segments.some((segment) => segment === '')) {
    return null
  }

  try {
    return segments.map(decodeURIComponent).join('/')
  } catch {
    return null
  }
}

/**
 * The collection of a query: the parent document path (a URL-encoded segment, `''` for the top level) + the only
 * collection in `from`. A collection group (`allDescendants`), several `from` entries or an unknown shape goes to the
 * database's slot (`''`).
 */
function queriedCollectionOf(parent: string, structuredQuery: unknown): string {
  const from = (structuredQuery as { from?: unknown } | null)?.from

  if (!Array.isArray(from) || from.length !== 1) {
    return ''
  }

  const { collectionId, allDescendants } = (from[0] ?? {}) as { collectionId?: unknown; allDescendants?: unknown }

  if (
    typeof collectionId !== 'string' ||
    collectionId === '' ||
    collectionId.includes('/') ||
    allDescendants === true
  ) {
    return ''
  }

  if (parent === '') {
    return collectionId
  }

  const parentPath = documentPathOf(`/${parent}`)

  return parentPath === null ? '' : `${parentPath}/${collectionId}`
}

/**
 * `explainMetrics.executionStats.readOperations` of the response array (it comes as a string): exactly the number of
 * billed reads the server recorded for that run (same as runQuery, readOperationsOf in
 * app.content/firestore/aggregationReads.ts). 1 if it is absent or has another shape, which is the minimum for one
 * query.
 */
function readOperationsOf(entries: unknown[]): number {
  return explainedReadOperationsOf(entries) ?? 1
}

/** `explainMetrics.executionStats.readOperations` of the response array. Null if it is absent or has another shape. */
function explainedReadOperationsOf(entries: unknown[]): number | null {
  for (const entry of entries) {
    const value = (entry as { explainMetrics?: { executionStats?: { readOperations?: unknown } } } | null)
      ?.explainMetrics?.executionStats?.readOperations
    const count = typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN

    if (Number.isSafeInteger(count) && count >= 0) {
      return count
    }
  }

  return null
}

/**
 * The sum of skipped and returned documents in the `:runQuery` response array: each element's `skippedResults` (how
 * many the offset skipped up to that element) and `document`.
 */
function skippedAndReturnedOf(entries: unknown[]): number {
  let total = 0

  for (const entry of entries) {
    const { document, skippedResults } = (entry ?? {}) as { document?: unknown; skippedResults?: unknown }
    const skipped =
      typeof skippedResults === 'string' || typeof skippedResults === 'number' ? Number(skippedResults) : Number.NaN

    if (document !== null && typeof document === 'object') {
      total += 1
    }

    if (Number.isSafeInteger(skipped) && skipped > 0) {
      total += skipped
    }
  }

  return total
}

function parseJsonObject(text: unknown): { [key: string]: unknown } | null {
  if (typeof text !== 'string') {
    return null
  }

  try {
    const parsed = JSON.parse(text)

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function parseJsonArray(text: unknown): unknown[] {
  if (typeof text !== 'string') {
    return []
  }

  try {
    const parsed = JSON.parse(text)

    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Makes the wire name from the console path `/v1/projects/{p}/databases/{db}/documents/{collection path}`. Null if it
 * is not a collection (an even number of segments, or none).
 *
 * The returned shape is `projects/{p}/databases/{db}/documents/{collection path}`, the same as the cache keys (the
 * collection version of what `documentKeyOf` in firestore/util.ts makes for a document).
 */
function collectionNameOfListReq(path: string): string | null {
  const matched = /^\/v1\/(projects\/[^/]+\/databases\/[^/]+\/documents\/(.+))$/.exec(path)
  const collectionPath = matched?.[2]

  if (!matched || collectionPath === undefined) {
    return null
  }

  // A document path has an even number of segments, a collection path an odd number. A path with a verb such as
  // `:listCollectionIds` keeps a `:` in its last segment, so it is filtered out here too.
  const segments = collectionPath.split('/')

  return segments.length % 2 === 1 && !collectionPath.includes(':') ? decodeURIComponent(matched[1] ?? '') : null
}

/**
 * @internal Exported for tests only.
 *
 * **The list of document IDs the console requests when the Panel view opens a collection** (measured 2026-09-23):
 * `GET /v1/projects/{p}/databases/{db}/documents/{collection}?mask.fieldPaths=_none_&pageSize=300&showMissing=true`.
 * The response is `{ documents: [{ name, createTime, updateTime }], nextPageToken? }` and **has no fields**: with
 * `mask.fieldPaths=_none_` the console does not fetch the values at all (docs/console-export-survey.md).
 *
 * So all this response is good for is **the document IDs and how many there are**. Values come through `Listen/channel`
 * and (since 2026-10-20) the query builder's `:runQuery` (isRunQueryReq below).
 *
 * **This request comes as an XHR, not a `fetch`.** The measurement of 2026-08-24 said that "the XHR patch only touches
 * requests that are not ours", but that was true only of `Listen/channel`: this list and `listCollectionIds` are
 * Firestore data and go over XHR.
 */
export function isDocumentListReq(req: CommonReq): boolean {
  return (
    req.host === 'firestore.clients6.google.com' &&
    req.method === 'GET' &&
    // This is where the console says "no values needed, only IDs". Without it, this is another request that fetches
    // document values.
    new URLSearchParams(req.search).get('mask.fieldPaths') === '_none_' &&
    collectionNameOfListReq(req.path) !== null
  )
}

/**
 * `/v1/projects/{p}/databases/{db}/documents:runQuery` and the one below a document
 * (`…/documents/{document path}:runQuery`, the parent of a subcollection query).
 */
const RUN_QUERY_PATH = /^\/v1\/projects\/[^/]+\/databases\/[^/]+\/documents(?:\/.+)?:runQuery$/

/**
 * @internal Exported for tests only.
 *
 * **The request with which the query builder gets its results** (measured 2026-10-20, `firexport-test`, Korean
 * console): whether the query builder is entered by URL or "Run query" is pressed, the console calls
 * `POST /v1/projects/{p}/databases/{db}/documents:runQuery` once by **XHR**, and the body is that query's
 * `structuredQuery` (with the query's own limit) plus `explainOptions: { analyze: true }`. The response is a JSON array
 * of `{ document, readTime }` elements, and the last element has `explainMetrics`. At the same time the console also
 * puts the same query on `Listen/channel`, but **with a limit of 50** (the first page only). So without looking at
 * this, the cache held only the first 50.
 *
 * It has never been seen as fetch, so nothing is done on the fetch side (the same judgment as for the read meter's two
 * requests). If the console moves it, `cache_miss` in the events will grow again in the shape of `count_cache` 50.
 * Aggregations (`:runAggregationQuery`) have no values and are not matched: the verb must be exactly at the end.
 */
export function isRunQueryReq(req: CommonReq): boolean {
  return (
    req.host === 'firestore.clients6.google.com' && req.method.toUpperCase() === 'POST' && RUN_QUERY_PATH.test(req.path)
  )
}

/**
 * Whether the body of a `:runQuery` request has a field mask (`structuredQuery.select`). The query builder's body, when
 * measured, was JSON text without a mask. False if it is not text or cannot be read: the whole result is not thrown
 * away because of an unknown shape (if partial documents come in on the day the console changes the shape of the body,
 * `cache_partial` in the events will tell).
 */
function hasFieldMask(body: unknown): boolean {
  if (typeof body !== 'string') {
    return false
  }

  try {
    const parsed = JSON.parse(body)

    return parsed?.structuredQuery?.select !== undefined
  } catch {
    return false
  }
}

/**
 * Reports **only the count** of a `:runQuery` with a field mask to the read meter (Console usage): `panel_filter`, the
 * query's database and collection, and the count. The response text (partial documents), the request body (the query,
 * field names, values), headers and the query string are not sent.
 *
 * **The filter card of the Panel view sends this query** (measured 2026-12-11, `firexport-test`, Chrome 159, Korean
 * console, compared against Cloud Monitoring): when a filter is applied, the console sends
 * `{select: [that field], from, where, orderBy __name__, offset 300, limit 1}` once by XHR. With 102 matching
 * documents, the response was the single `[{readTime, skippedResults: 102}]`. For one query of the same shape
 * (`bigcoll`, 68 skipped, REST on 2026-12-12), `read_ops_count` was **68**: each document skipped by the offset is a
 * read too. So the count is the readOperations written in the response's `explainMetrics`, or without it the sum of
 * skipped and returned documents, and at least 1 (the minimum for one query). Before this was counted, every time a
 * filter was applied the count fell short by the number of matching documents (up to 301).
 */
function postMaskedRunQueryRead(path: string, body: unknown, responseText: string): void {
  const matched = DOCUMENTS_PATH.exec(path)
  const rawDatabase = matched?.[1]
  const rest = matched?.[2]

  if (!rawDatabase || rest === undefined) {
    return
  }

  let database: string

  try {
    database = decodeURIComponent(rawDatabase)
  } catch {
    return
  }

  const parent = rest.startsWith('/') ? rest.slice(1, rest.lastIndexOf(':')) : ''
  const entries = parseJsonArray(responseText)

  postMeterRead(
    'panel_filter',
    database,
    queriedCollectionOf(parent, parseJsonObject(body)?.structuredQuery),
    explainedReadOperationsOf(entries) ?? Math.max(1, skippedAndReturnedOf(entries)),
  )
}

function isOk(status: number): boolean {
  return status >= 200 && status < 300
}

/**
 * @internal Exported for tests only.
 *
 * **The request with which the query editor of an Enterprise edition database runs a query** (measured 2026-09-24, on
 * the Native mode `enerprise-mode` and the MongoDB-compatible `enter-mongo` of `firexport-test`, Chrome 153, Korean
 * console): `POST /v1/projects/{p}/databases/{db}/documents:executePipeline?alt=json&key=…`, XHR,
 * `responseType: 'text'`. Both modes use **the same request**: in Native, `structuredPipeline.pipeline.stages` carries
 * stages such as `database`, `collection` and `where`, and in Mongo a single `iql` stage carries the editor's text as
 * is. The response is a JSON **array** of partial responses, and the results (`results`) can be spread over several
 * elements (firestore/pipeline.ts).
 *
 * The query builder of the Standard edition does not use this request (still `Listen/channel`). The method is compared
 * without regard to case: that `isFirestoreReq` is case-sensitive is pinned as a known bug, and the bug is not carried
 * over to new checks.
 */
export function isExecutePipelineReq(req: CommonReq): boolean {
  return (
    req.host === 'firestore.clients6.google.com' &&
    req.method.toUpperCase() === 'POST' &&
    databaseNameOfPipelineReq(req.path) !== null
  )
}

/**
 * `projects/{p}/databases/{db}` from `/v1/projects/{p}/databases/{db}/documents:executePipeline`. Null if it is not
 * that path.
 */
function databaseNameOfPipelineReq(path: string): string | null {
  const matched = /^\/v1\/(projects\/[^/]+\/databases\/[^/]+)\/documents:executePipeline$/.exec(path)

  if (!matched?.[1]) {
    return null
  }

  try {
    return decodeURIComponent(matched[1])
  } catch {
    return null
  }
}

/**
 * Reports one editor run to the content script. Interpreting it is up to the receiving side (firestore/pipeline.ts);
 * this side only transports (the same division of work as for the document ID list).
 *
 * **Only four things are sent**: the database, the status code, the request text and the response text. The request
 * **headers and the query string are not sent.** The headers contain `Authorization` (measured 2026-09-24) and the
 * query string contains an API key. The request text (the pipeline JSON) contains the query the user wrote, which is of
 * the same nature as the document values this bridge already carries.
 *
 * A failed run (not 2xx, or 0 if aborted) sends only the status, without the response text. The receiving side uses
 * that to discard the previous results.
 */
function postPipelineRun(path: string, body: unknown, status: number, text: string | null): void {
  window.postMessage(
    {
      firestorePipelineDatabase: databaseNameOfPipelineReq(path),
      firestorePipelineStatus: status,
      firestorePipelineRequest: typeof body === 'string' ? body : null,
      firestorePipelineText: text,
    },
    '*',
  )
}

const PIPELINE_ROWS_HOST = 'cloudconsole-pa.clients6.google.com'
const PIPELINE_ROWS_PATH = '/v3/entityServices/FirestoreEntityService/schemas/FIRESTORE_GRAPHQL:batchGraphql'
const PIPELINE_ROWS_OPERATION = 'StreamPipelineRows'

/**
 * @internal Exported for tests only.
 *
 * **The new request with which the Enterprise query editor runs a query** (measured 2026-12-14, on the Native mode
 * `enerprise-mode` and the MongoDB-compatible `enter-mongo` of `firexport-test`, Chrome 159, Korean console). The
 * console no longer calls `documents:executePipeline` (isExecutePipelineReq above) and instead calls
 * `POST https://cloudconsole-pa.clients6.google.com/v3/entityServices/FirestoreEntityService/schemas/FIRESTORE_GRAPHQL:batchGraphql`
 * with **fetch**. Both modes use the same request. The body is
 * `{query, operationName: "StreamPipelineRows", variables}`, and `variables` has `projectId`, `databaseId` and
 * `structuredPipeline` (the `structuredPipeline` of the old request wrapped in a string).
 *
 * Only **exactly** that address is matched: other services and schemas on the same host are not read. Other operations
 * can come to the same address, so this check alone does not lead to reading the response (pipelineRowsRunOf looks at
 * the operation name). The method is compared without regard to case (same as isExecutePipelineReq).
 */
export function isPipelineRowsReq(req: CommonReq): boolean {
  return req.host === PIPELINE_ROWS_HOST && req.method.toUpperCase() === 'POST' && req.path === PIPELINE_ROWS_PATH
}

type PipelineRowsRun = {
  /** `projects/{p}/databases/{db}`, the same shape as in the `executePipeline` message. */
  database: string
  /** The text of `variables.structuredPipeline` as is (the pipeline JSON). Null if it is not text. */
  request: string | null
}

/**
 * Request body → one editor run. Null if it is not that operation (`StreamPipelineRows`) or the database cannot be
 * read, and then the response is not read.
 *
 * **Only three things** are taken from the body: `projectId`, `databaseId` and `structuredPipeline` of `variables`. The
 * GraphQL text (`query`, which contains a signature) and the other variables are dropped.
 */
function pipelineRowsRunOf(bodyText: string | null): PipelineRowsRun | null {
  const body = parseJsonObject(bodyText)

  if (body?.operationName !== PIPELINE_ROWS_OPERATION) {
    return null
  }

  const { variables } = body

  if (variables === null || typeof variables !== 'object') {
    return null
  }

  const { projectId, databaseId, structuredPipeline } = variables as { [key: string]: unknown }

  if (typeof projectId !== 'string' || projectId === '' || typeof databaseId !== 'string' || databaseId === '') {
    return null
  }

  return {
    database: `projects/${projectId}/databases/${databaseId}`,
    request: typeof structuredPipeline === 'string' ? structuredPipeline : null,
  }
}

/**
 * Reports one new-style editor run to the content script. It adds **`firestorePipelineRows: true`** to the same four
 * keys as `postPipelineRun`, as the mark that the response is not the Value JSON of `executePipeline` but the console's
 * display cells. Interpreting it is up to the receiving side (firestore/pipeline.ts).
 *
 * What is not sent is also the same: the request **headers and the query string** (`Authorization`, API key), and the
 * GraphQL text. The response text is sent as is (it contains document values and the `responseContext` that the console
 * puts at the head of the response, a field the receiving side does not read).
 *
 * There are two kinds of failure: not 2xx (0 if aborted) sends only the status without the response text, and an error
 * that came as 200 sends the text as is (the receiving side reads `errors` in the body).
 */
function postPipelineRowsRun(run: PipelineRowsRun, status: number, text: string | null): void {
  window.postMessage(
    {
      firestorePipelineDatabase: run.database,
      firestorePipelineStatus: status,
      firestorePipelineRequest: run.request,
      firestorePipelineText: text,
      firestorePipelineRows: true,
    },
    '*',
  )
}
