// `@google-cloud/firestore`, and the places where it behaves differently in this runner (replacing what cannot be used
// with errors that carry its name, and working around defects of the SDK). Other modules get the SDK from here.

import type { JsQueryHttpResponse } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { READ_STAGES } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { editorFrames } from './stack'

// INFO: The SDK's types pull in Node types (@types/node), which do not fit this repository's tsc. This file is only
// bundled, so the SDK is typed loosely.
declare const require: (name: string) => any

export const FS = require('@google-cloud/firestore')
// `FS_DIR` is the inside of that package (scripts/jsquery-build.mjs resolves it, because the package's `exports` does
// not expose it).
const { GoogleError } = require('GAX_DIR/googleError.js')
const { QueryOptions } = require('FS_DIR/reference/query-options.js')
const { FieldOrder } = require('FS_DIR/reference/field-order.js')
const {
  RecursiveDelete,
  RECURSIVE_DELETE_MAX_PENDING_OPS,
  RECURSIVE_DELETE_MIN_PENDING_OPS,
  REFERENCE_NAME_MIN_ID,
} = require('FS_DIR/recursive-delete.js')

const { parseHttpError } = GoogleError

// INFO: On Node's default path (gRPC), an error message starts with `5 NOT_FOUND: …` and `details` is a string. The
// REST path differs in both, so code that skips on `e.message.includes('NOT_FOUND')` stops at the first error. We give
// the same shape.
GoogleError.parseHttpError = (json: unknown) => {
  const error = parseHttpError(json)
  const { code, message } = error
  const status = FS.GrpcStatus[code]

  if (status !== undefined) {
    error.details = message
    error.message = `${code} ${status}: ${message}`
    error.stack = error.stack?.replace(message, () => error.message)
  }

  return error
}

/**
 * The error thrown when something this runner does not have is called. The screen shows `name` as it is (`unavailable`
 * in protocol.ts).
 */
export class UnavailableError extends Error {
  readonly fxName: string

  constructor(name: string) {
    super(`${name} is not available in scripts`)
    this.name = 'UnavailableError'
    this.fxName = name
  }
}

export function blocked(name: string) {
  return function blockedName(): never {
    throw new UnavailableError(name)
  }
}

// INFO: onSnapshot needs the bidirectional Listen stream (gRPC). Left as it is, the SDK moves its pool to gRPC and
// retries endlessly on a TypeError inside the stub, and even later calls on the same `db` go through that dead client
// (found by experiment). We throw as soon as it is called.
FS.DocumentReference.prototype.onSnapshot = blocked('onSnapshot')
FS.Query.prototype.onSnapshot = blocked('onSnapshot')

const { fromDate } = FS.Timestamp

// INFO: The bundle shortens names, so the error of `Timestamp.fromDate('2020-01-01')` becomes
// `e.getTime is not a function`.
FS.Timestamp.fromDate = (date: any) => {
  if (typeof date?.getTime !== 'function') {
    throw new Error('Value for argument "date" is not a valid Date.')
  }

  return fromDate.call(FS.Timestamp, date)
}

// ── recursiveDelete(collection) ───────────────────────────────────────────────────────────────────────────────────

/**
 * The very first ID made of text. Standard places numeric IDs (`__id123__`, from the old Datastore) before every text
 * ID, while Enterprise compares them all as text.
 */
const FIRST_TEXT_ID = '\u0001'

/**
 * Deletes the documents of one collection whose ID is `from` or later and before `to`, and everything below them. The
 * way of deleting is the SDK's; only the range differs.
 */
class DeleteRange extends RecursiveDelete {
  private readonly from: string
  private readonly to: string

  constructor(db: any, writer: any, ref: any, from: string, to: string) {
    super(db, writer, ref, RECURSIVE_DELETE_MAX_PENDING_OPS, RECURSIVE_DELETE_MIN_PENDING_OPS)
    this.from = from
    this.to = to
  }

  getAllDescendants(ref: any) {
    const { firestore, maxPendingOps, lastDocumentSnap } = this as any
    const options = QueryOptions.forKindlessAllDescendants(ref._resourcePath.popLast(), ref.id, false)
    const query = new FS.Query(firestore, options)
      .select(FS.FieldPath.documentId())
      .limit(maxPendingOps)
      .where(FS.FieldPath.documentId(), '>=', this.from)
      .where(FS.FieldPath.documentId(), '<', this.to)

    return (lastDocumentSnap ? query.startAfter(lastDocumentSnap) : query).stream()
  }
}

/**
 * The SDK uses only the path of a reference, so mixing in one from another database would read and write the same path
 * here. The wording is the same as what the SDK's pipelines use.
 */
function assertSameDatabase(expected: any, found: any, what: string) {
  // INFO: A pipeline that starts with `subcollection(…)` does not know its database; it is that of the outer pipeline.
  if (expected !== undefined && found?.formattedName !== undefined && found.formattedName !== expected.formattedName) {
    throw new Error(
      `Invalid ${what}. The database name ("${found.formattedName}") does not match the database name ("${expected.formattedName}").`,
    )
  }
}

const recursiveDelete = FS.Firestore.prototype.recursiveDelete
const runDelete = RecursiveDelete.prototype.run
const { forKindlessAllDescendants } = QueryOptions

// INFO: The SDK reads 5,000 at a time without an order and continues after the name of the last document. Enterprise
// does not return results in name order unless an order is given, so documents are left behind (measured 2026-12-17:
// 233 of 5,300). The paths for both collections and documents go through this function.
QueryOptions.forKindlessAllDescendants = (...args: unknown[]) =>
  forKindlessAllDescendants.apply(QueryOptions, args).with({ fieldOrders: [new FieldOrder(FS.FieldPath.documentId())] })

// INFO: The SDK's message ends at `… The last delete failed with: `, and the reason is only in the text of the stack.
RecursiveDelete.prototype.run = async function () {
  try {
    await runDelete.call(this)
  } catch (error) {
    if (error instanceof Error && this.lastError !== undefined) {
      error.message += this.lastError.message
    }

    throw error
  }
}

// INFO: The SDK takes `__id-9223372036854775808__` as the start of a collection. Enterprise compares that as text, so
// IDs starting with `0`–`9`, `A`–`Z` or `-` fall outside the range and remain, and it finishes without an error
// (measured 2026-12-17). We delete in two passes, numeric IDs and text IDs separately; whatever the edition, no
// document is scanned twice.
//
// The SDK looks only at the path of a reference: given a reference to another database, it would delete the same path
// here. We delete in the reference's own database.
FS.Firestore.prototype.recursiveDelete = async function (ref: any, bulkWriter?: any) {
  const client = ref?.firestore ?? this

  if (bulkWriter !== undefined) {
    assertSameDatabase(client, bulkWriter.firestore, 'BulkWriter')
  }

  if (!(ref instanceof FS.CollectionReference)) {
    return recursiveDelete.call(client, ref, bulkWriter)
  }

  const writer = bulkWriter ?? client.getBulkWriter()
  const first = `${ref.id}/${REFERENCE_NAME_MIN_ID}`
  const firstText = `${ref.id}/${FIRST_TEXT_ID}`
  // The name with a null character appended is the very next collection (the same end as the SDK's).
  const end = `${ref.id}\0/${REFERENCE_NAME_MIN_ID}`

  await new DeleteRange(client, writer, ref, first, firstText).run()
  await new DeleteRange(client, writer, ref, firstText, end).run()
}

// ── Call site ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * If the stack has no position in the user's code, appends the call site. The SDK does this for document and query
 * calls, but not for a transaction's commit or for BulkWriter.
 */
function addCaller(error: unknown, caller: string | undefined) {
  if (error instanceof Error && editorFrames(error.stack).length === 0 && editorFrames(caller).length > 0) {
    error.stack = `${error.stack}\nCaused by: ${caller}`
  }
}

// ── listDocuments ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const LIST_PAGE = 300
const MAX_LIST_PAGE = 1000
const MIN_LIST_PAGE = 20
/**
 * How many rows may be read to find one document. If there are fewer subdocuments than this, read in large pages to
 * reduce requests; if there are more, read in small pages and skip.
 */
const ROWS_PER_DOCUMENT = 50
/** The number of ranges scanned at once. */
const LIST_RANGES = 8

/**
 * Collects the documents of a collection with queries that read in name order (this also finds documents that do not
 * exist and only have subcollections). Subdocuments come up in the same order in between, so after each batch we skip
 * what is below the last document. One request may yield just one document, so the reading is split up. The places to
 * cut are names we already received (`sample`).
 */
async function listByName(collection: any, sample: any[]): Promise<any[]> {
  const { firestore, id } = collection
  const { parentPath } = collection._queryOptions
  const documentId = FS.FieldPath.documentId()
  const query = new FS.Query(firestore, QueryOptions.forKindlessAllDescendants(parentPath, id, false)).select(
    documentId,
  )
  const depth = collection._resourcePath.segments.length

  async function scan(first: string, end: string): Promise<string[]> {
    const ids: string[] = []
    let from = first
    let limit = LIST_PAGE

    for (;;) {
      const page = await query.where(documentId, '>=', `${id}/${from}`).where(documentId, '<', end).limit(limit).get()
      const found = [...new Set<string>(page.docs.map((doc: any) => doc.ref._path.segments[depth]))]

      ids.push(...found)

      if (page.size < limit) {
        return ids
      }

      // The ID with a null character appended is the very next document.
      from = `${found.at(-1)}\0`
      limit =
        page.size / found.length <= ROWS_PER_DOCUMENT
          ? Math.min(MAX_LIST_PAGE, limit * 2)
          : Math.max(MIN_LIST_PAGE, Math.floor(limit / 2))
    }
  }

  const names = [...sample].sort((a, b) => a._path.compareTo(b._path)).map((ref) => ref.id)
  const cuts = Array.from(
    { length: LIST_RANGES },
    (_, index) => names[Math.floor((index * names.length) / LIST_RANGES)],
  )
  // INFO: Even if the order of the cuts differs from the server's, no name is missed: ranges only overlap, and the Set
  // removes the duplicates.
  const starts = [...new Set([FIRST_TEXT_ID, ...cuts.slice(1)])]
  const found = await Promise.all(
    starts.map((start, index) => {
      const next = starts[index + 1]

      return scan(start, next === undefined ? `${id}\0/${REFERENCE_NAME_MIN_ID}` : `${id}/${next}`)
    }),
  )

  return [...new Set(found.flat())].map((name) => collection.doc(name))
}

// INFO: Enterprise returns the list in stored order but starts the next page after the last name, so in collections
// larger than one page (300), documents are missing or come twice, and sometimes it never ends (measured 2026-12-17).
// If a page is not in name order, we collect again with queries. Standard is always in name order.
FS.CollectionReference.prototype.listDocuments = async function () {
  const { firestore } = this
  const caller = new Error().stack
  const tag = 'listDocuments'

  try {
    await firestore.initializeIfNeeded(tag)

    const refs: any[] = []
    let request: any = {
      parent: this._queryOptions.parentPath.toQualifiedResourcePath(firestore.projectId, firestore.databaseId)
        .formattedName,
      collectionId: this.id,
      pageSize: LIST_PAGE,
      showMissing: true,
      mask: { fieldPaths: [] },
    }

    for (;;) {
      const options = { ...firestore.createCallOptions(tag), autoPaginate: false }
      const [documents, next] = await firestore._clientPool.run(tag, false, (client: any) =>
        client.listDocuments(request, options),
      )

      let isSorted = true

      for (const { name } of documents) {
        const ref = this.doc(name.slice(name.lastIndexOf('/') + 1))

        isSorted &&= refs.length === 0 || refs.at(-1)._path.compareTo(ref._path) < 0
        refs.push(ref)
      }

      if (!next?.pageToken) {
        return refs
      }

      if (!isSorted) {
        return await listByName(this, refs)
      }

      request = next
    }
  } catch (error) {
    addCaller(error, caller)

    throw error
  }
}

const { runTransaction } = FS.Firestore.prototype

FS.Firestore.prototype.runTransaction = async function (...args: unknown[]) {
  const caller = new Error().stack

  try {
    return await runTransaction.apply(this, args)
  } catch (error) {
    addCaller(error, caller)

    throw error
  }
}

// ── BulkWriter ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const { _enqueue: enqueue, _sendFn: sendFn } = FS.BulkWriter.prototype

/**
 * One write: where it was called, whether `onWriteError` was set at the time of the call, whether `errorFn` has been
 * replaced, and the Promise the SDK returned.
 */
type Write = { caller: string | undefined; hasHandler: boolean; isPatched: boolean; result?: Promise<unknown> }

/** The key is the function that the SDK creates anew for every write and passes all the way to `_sendFn`. */
const writes = new WeakMap<object, Write>()
/** The write that `_enqueue` is adding right now. */
let enqueuing: object | null = null

// Returns the SDK's Promise as it is. Wrapping it even once makes the rejection arrive later than `flush()`, so code
// that counts failures, and recursiveDelete, would miss them.
FS.BulkWriter.prototype._enqueue = function (ref: unknown, type: unknown, callback: object) {
  const write: Write = { caller: new Error().stack, hasHandler: this._errorHandlerSet, isPatched: false }

  writes.set(callback, write)
  enqueuing = callback

  try {
    write.result = enqueue.call(this, ref, type, callback)
  } finally {
    enqueuing = null
  }

  return write.result
}

FS.BulkWriter.prototype._sendFn = function (callback: object, operation: any) {
  const write = writes.get(callback)

  // Retries come here too, so this is attached only once.
  if (write !== undefined && !write.isPatched) {
    const { errorFn } = operation

    write.isPatched = true
    operation.errorFn = (error: unknown) => {
      addCaller(error, write.caller)

      const isRetried = errorFn(error)

      // INFO: The SDK's comment says errors are swallowed when there is a handler, but the Promise `_enqueue` returns
      // is still rejected, so a single write that was not awaited ends the run. We catch only failures the handler has
      // seen: an error thrown by the handler or by `onWriteResult` has been seen by nobody.
      if (!isRetried && write.hasHandler) {
        write.result?.catch(() => {})
      }

      return isRetried
    }
  }

  try {
    sendFn.call(this, callback, operation)
  } catch (error) {
    // INFO: Invalid values throw here. The SDK never completes that write, so a later `flush()` or `close()` never
    // finishes; and if it was a write waiting in the queue (after 500), the error goes to the Promise of an earlier
    // write.
    if (enqueuing === callback) {
      this._pendingOpsCount -= 1
      operation.deferred.resolve()

      throw error
    }

    addCaller(error, write?.caller)
    operation.deferred.reject(error)

    // INFO: flush marks only the last write in the queue, and that write sends the batch. If it holds an invalid value,
    // nobody sends the valid writes before it.
    if (operation.flushed) {
      this._scheduleCurrentBatch(true)
    }
  }

  // INFO: A write to be retried goes into a new batch. The SDK sends that batch only after the answer to the flushed
  // batch arrives, so if another batch fails late, nobody sends it. The failures of one answer go in one batch.
  if (operation.backoffDuration > 0) {
    queueMicrotask(() => this._scheduleCurrentBatch(true))
  }
}

// ── Pipeline retries and field order ──────────────────────────────────────────────────────────────────────────────

/**
 * Which `execute()` or `stream()` a request belongs to: the SDK's retries carry the same mark. The transport removes it
 * before sending.
 */
const PIPELINE_CALL = 'x-fx-pipeline-call'

/** For each pipeline that was called: whether it has a writing stage, and whether it must not be sent again. */
const pipelineCalls = new Map<string, { writes: boolean; closed: boolean }>()
/** The call while `requestStream` is running. Inside it, the SDK builds the headers and calls `_retry` right away. */
let currentCall: string | null = null

const { createCallOptions, requestStream, _retry: retry } = FS.Firestore.prototype

FS.Firestore.prototype.requestStream = function (method: string, ...rest: any[]) {
  if (method !== 'executePipeline') {
    return requestStream.call(this, method, ...rest)
  }

  const stages: WireStage[] = rest[1]?.structuredPipeline?.pipeline?.stages ?? []

  currentCall = String(pipelineCalls.size + 1)
  pipelineCalls.set(currentCall, { writes: !stages.every(({ name }) => READ_STAGES.has(name)), closed: false })

  try {
    return requestStream.call(this, method, ...rest).then((stream: any) => orderedResults(stream, stages))
  } finally {
    currentCall = null
  }
}

FS.Firestore.prototype.createCallOptions = function (...args: unknown[]) {
  const options = createCallOptions.apply(this, args)

  if (currentCall !== null) {
    options.otherArgs.headers[PIPELINE_CALL] = currentCall
  }

  return options
}

// INFO: The SDK treats an error without a code as retryable and sends up to five times. That includes an error while
// decoding the answer, so a write Google has already done happens five times, and a read is billed five times too. The
// error of a closed call is wrapped as a value to get it past the SDK's retry loop, and is then thrown.
FS.Firestore.prototype._retry = async function (method: string, tag: string, func: () => Promise<unknown>) {
  const call = currentCall === null ? undefined : pipelineCalls.get(currentCall)
  const outcome: { value: unknown } | { error: unknown } = await retry.call(this, method, tag, async () => {
    try {
      return { value: await func() }
    } catch (error) {
      if (call?.closed) {
        return { error }
      }

      throw error
    }
  })

  if ('error' in outcome) {
    throw outcome.error
  }

  return outcome.value
}

/**
 * Sends one request. A writing pipeline is sent only once whatever the answer: even if no answer arrived, Google may
 * already have written. A reading pipeline is sent until it gets a 2xx. Requests that are not pipelines are sent as
 * they are.
 */
export async function sendOnce(
  headers: Record<string, string>,
  send: () => Promise<JsQueryHttpResponse>,
): Promise<JsQueryHttpResponse> {
  const call = pipelineCalls.get(headers[PIPELINE_CALL] ?? '')

  delete headers[PIPELINE_CALL]

  if (call === undefined) {
    return send()
  }

  if (call.closed) {
    throw new Error('This pipeline was already sent.')
  }

  call.closed = call.writes

  const response = await send()

  if (response.status >= 200 && response.status < 300) {
    call.closed = true
  }

  return response
}

const { _addStage: addStage } = FS.Pipelines.Pipeline.prototype

// The collection of `insert({ collection })` and `upsert({ collection })`, and the pipeline of `union(…)`.
FS.Pipelines.Pipeline.prototype._addStage = function (stage: any) {
  assertSameDatabase(this.db, stage.options?.collection?.firestore, 'CollectionReference')
  assertSameDatabase(this.db, stage.options?.other?.db, 'Pipeline')

  return addStage.call(this, stage)
}

type WireFields = Record<string, any>
type WireStage = { name: string; args?: any[] }

/**
 * The field order in a pipeline's answer differs from request to request (measured). Before the SDK reads it, we put
 * the fields in the order written in the code, so that the table's columns and the keys of `data()` are always the
 * same.
 */
function orderedResults(stream: any, stages: WireStage[]) {
  const order = fieldOrder(stages)

  // INFO: The SDK returns a paused stream. So this listener does not start the flow, and it is called before the SDK's
  // `pipe`, which is attached later.
  return stream.on('data', (response: { results?: { fields?: WireFields | null }[] }) => {
    for (const result of response.results ?? []) {
      if (result.fields) {
        result.fields = orderFields(result.fields, order)
      }
    }
  })
}

/** A quoted name (`` `my field` ``) → the key that comes in the answer. */
function plainName(path: string): string {
  return /^`((?:[^`\\]|\\.)+)`/.exec(path)?.[1]?.replace(/\\(.)/g, '$1') ?? path
}

/**
 * The names from the last stage that set the fields (select, distinct, aggregate) and those added after it. Empty for a
 * pipeline that returns whole documents.
 */
function fieldOrder(stages: readonly WireStage[]): string[] {
  let order: string[] = []

  for (const { name, args = [] } of stages) {
    const namesOf = (index: number) => Object.keys(args[index]?.mapValue?.fields ?? {}).map(plainName)

    switch (name) {
      case 'select':
      case 'distinct':
        order = namesOf(0)
        break

      case 'aggregate':
        order = [...namesOf(1), ...namesOf(0)]
        break

      case 'add_fields':
        order = order.length === 0 ? [] : [...order, ...namesOf(0)]
        break

      case 'replace_with':
        order = []
        break
    }
  }

  return order
}

/**
 * Known names go in the order of `order`; the rest, and the contents of maps, go in character order (as in the
 * console's table). A field selected as `a.b` comes under `a` in the answer.
 */
function orderFields(fields: WireFields, order: readonly string[] = []): WireFields {
  const rank = new Map<string, number>()

  order.forEach((name, index) => {
    for (const key of [name, name.split('.')[0] ?? name]) {
      if (!rank.has(key)) {
        rank.set(key, index)
      }
    }
  })

  const rankOf = (key: string) => rank.get(key) ?? order.length
  const keys = Object.keys(fields)
    .sort()
    .sort((a, b) => rankOf(a) - rankOf(b))

  return Object.fromEntries(keys.map((key) => [key, orderValue(fields[key])]))
}

function orderValue(value: any): any {
  if (value?.mapValue?.fields) {
    value.mapValue.fields = orderFields(value.mapValue.fields)
  }

  value?.arrayValue?.values?.forEach(orderValue)

  return value
}

/** What `process.exit()` throws to stop the user's code. It is not an error. */
export class ExitSignal extends Error {
  constructor() {
    super('process.exit')
    this.name = 'ExitSignal'
  }
}

/** The parts of the SDK that the user's code uses by name. */
export const SDK_NAMES = {
  Firestore: FS.Firestore,
  FieldValue: FS.FieldValue,
  FieldPath: FS.FieldPath,
  Filter: FS.Filter,
  AggregateField: FS.AggregateField,
  Timestamp: FS.Timestamp,
  GeoPoint: FS.GeoPoint,
  VectorValue: FS.VectorValue,
  WriteBatch: FS.WriteBatch,
  BulkWriter: FS.BulkWriter,
  Transaction: FS.Transaction,
  DocumentReference: FS.DocumentReference,
  DocumentSnapshot: FS.DocumentSnapshot,
  QueryDocumentSnapshot: FS.QueryDocumentSnapshot,
  CollectionReference: FS.CollectionReference,
  CollectionGroup: FS.CollectionGroup,
  Query: FS.Query,
  QuerySnapshot: FS.QuerySnapshot,
  WriteResult: FS.WriteResult,
  DocumentChange: FS.DocumentChange,
  QueryPartition: FS.QueryPartition,
  GrpcStatus: FS.GrpcStatus,
  Pipelines: FS.Pipelines,
  // Value types of Enterprise.
  MinKey: FS.MinKey,
  MaxKey: FS.MaxKey,
  BsonObjectId: FS.BsonObjectId,
  BsonTimestamp: FS.BsonTimestamp,
  Bytes: FS.Bytes,
  Decimal128Value: FS.Decimal128Value,
  RegexValue: FS.RegexValue,
  Int32Value: FS.Int32Value,
}

/**
 * Provides the pipeline functions by name so that code from the console's query editor (`field("a").equal(1)` …) runs
 * as it is. workerSource.ts takes out the same list.
 */
export function pipelineNames(): Record<string, unknown> {
  const out: Record<string, unknown> = {}

  for (const [name, value] of Object.entries(FS.Pipelines ?? {})) {
    if (/^[A-Za-z_$][\w$]*$/.test(name)) {
      out[name] = value
    }
  }

  return out
}
