import { aggregationReads, readOperationsOf, readUnitsOfChunks } from '../aggregationReads'
import type { JsQueryHttpRequest, JsQueryHttpResponse } from './protocol'
import {
  answerOf,
  arrayOf,
  bodyOf,
  isOk,
  nestedPipelinesOf,
  pipelineResultsOf,
  pipelineStagesOf,
  placeOfRequest,
  writeStageOf,
} from './wire'
import type { PipelineStage } from './wire'

// The number of documents read and written by a script run (2026-12-16, stage 1). These are the numbers of
// `238 reads · 0 writes` in the toolbar and of the "Script" entry in "Console usage" (stage 3).
// Since stage 3 (same day) deleted documents are counted separately (`deletes`), because Console usage separates writes
// from deletes. The writes in the toolbar are the sum of the two (runner.ts).
// Counted from one REST request sent by the SDK and its response. The rules are those of the billing documentation, the
// same as for Console usage (see the header comment of readMeter.ts).
//  - GET of one document → 1 (a 404 for a missing document is 1 too). GET of a collection (listDocuments) → the number
//    of documents returned, at least 1.
//  - runQuery → the number of documents returned plus those skipped by `offset`, at least 1 (a query with no results is
//    1 too). Skipped documents are billed as well. The skipped number is `skippedResults` of the response, which only
//    the real Standard server gives (measured 2026-12-17). Without it, the `offset` of the request is used, only if at
//    least one document came back.
//    If the response has the billed read count of `explainMetrics`, that value (`explain({ analyze })`). An `explain()`
//    that only looks at the plan is 1 (billing documentation).
//  - runAggregationQuery → 1 for every 1,000 index entries counted, at least 1 (aggregationReads.ts). If there is
//    `explainMetrics`, that value.
//  - batchGet (`getAll`, reads in a transaction) → the number of found and missing documents. listCollectionIds,
//    partitionQuery → 1.
//  - executePipeline → if the response has the read units of `explainStats`, that value is the **read units**
//    (`readUnits`, the billing unit of Enterprise. It is not a number of documents, so it is not added to `reads`,
//    2026-12-19). Otherwise the number of returned results is counted as documents (`reads`), at least 1. Enterprise
//    bills by the size scanned, so this **can be wrong in both directions, too high or too low.** A pipeline that reads
//    from nowhere (only `literals`) is 0.
//    With a writing stage (delete, update, insert, upsert), writes are `documents_modified` of the response and reads
//    are the same number (at least 1). Measured on Enterprise (`enerprise-mode`) 2026-12-16: `where(…).delete()`
//    deleted 2 documents and returned the single result row `{ documents_modified: 2 }`.
//    Writes inside a transaction are counted by the commit: `writeResults` of the commit also contains one entry for
//    each document written by a pipeline (measured 2026-12-17), and a transaction that was rolled back wrote nothing.
//    The commit does not know whether they were deletes, so the number deleted is noted per transaction
//    (`TransactionDeletes`).
//  - commit → the number of documents written (`writeResults`). batchWrite (BulkWriter, recursiveDelete) → the number
//    of writes that succeeded (those whose `status` is OK). PATCH or creation of a document → 1.
//    Writes and deletes are told apart by `writes` of the request: one with `delete` is a delete, the rest (`update`,
//    `transform`) are writes. If the request cannot be read, they count as writes.
//    DELETE of a document → 1 delete. The `delete` stage of a pipeline → deletes, the other writing stages → writes.
// A failed request (not 2xx) is 0; only the GET of a missing document is 1. For a failed writing pipeline the number is
// unknown (`isPartlyWritten`).
// **This is an estimate**, not the value on the bill (same as readMeter.ts).
//
// Since query explain (2026-12-19, explainWire.ts) the run manager sends read requests with the explain option
// attached. This receives **the response before the explain is cut out** and counts with the numbers Google reported
// (`readOperations`, read units). A response without an explain (classic queries on Enterprise, requests sent without
// the option) gets the estimate above.

/**
 * `reads` is document reads and `readUnits` is the read units of Enterprise. They are different kinds of numbers, so
 * they are not added together.
 */
export type JsQueryCounts = { reads: number; readUnits: number; writes: number; deletes: number }

/** Transaction ID → the number of documents deleted by pipelines in it. Held by one run (runner.ts). */
export type TransactionDeletes = Map<string, number>

const NONE: JsQueryCounts = { reads: 0, readUnits: 0, writes: 0, deletes: 0 }

/** Failures that never even started: not signed in, no permission, no such database, quota. */
const NEVER_STARTED = new Set([401, 403, 404, 429])

/**
 * Whether a pipeline that writes directly has failed. The server writes documents in portions, so the documents before
 * the failure are already changed, but it does not say how many (measured 2026-12-17: while changing 4,000, it failed
 * with a 400 on one document, and 2,999 had been changed). Saying "0 writes" would lead the user to run it again and
 * change them twice.
 */
export function isPartlyWritten(request: JsQueryHttpRequest, response: JsQueryHttpResponse): boolean {
  return (
    !isOk(response) &&
    !NEVER_STARTED.has(response.status) &&
    // Standard has no pipelines.
    !response.body.includes('requires the Database Edition') &&
    isPipelineWrite(request)
  )
}

/**
 * Whether it is a pipeline that writes directly (outside a transaction). If no answer comes, there is no knowing how
 * much was written.
 */
export function isPipelineWrite(request: JsQueryHttpRequest): boolean {
  if (placeOfRequest(request)?.rpc !== 'executePipeline') {
    return false
  }

  const body = bodyOf(request)

  return writeStageOf(pipelineStagesOf(body)) !== null && openTransactionOf(body, []) === null
}

export function countsOf(
  request: JsQueryHttpRequest,
  response: JsQueryHttpResponse,
  transactionDeletes?: TransactionDeletes,
): JsQueryCounts {
  const place = placeOfRequest(request)

  if (place === null) {
    return NONE
  }

  const { rpc, segments } = place
  const method = request.method.toUpperCase()
  const ok = isOk(response)

  if (method === 'GET') {
    const isDocument = segments.length > 0 && segments.length % 2 === 0

    if (isDocument) {
      return { ...NONE, reads: ok || response.status === 404 ? 1 : 0 }
    }

    return ok ? { ...NONE, reads: Math.max(1, arrayOf(answerOf(response)?.documents).length) } : NONE
  }

  if (!ok) {
    return NONE
  }

  if (rpc === null || method === 'PATCH' || method === 'DELETE') {
    return method === 'DELETE' ? { ...NONE, deletes: 1 } : { ...NONE, writes: 1 }
  }

  switch (rpc) {
    case 'runQuery': {
      const elements = arrayOf(answerOf(response))

      return { ...NONE, reads: readOperationsOf(elements) ?? queryReads(elements, request) }
    }

    case 'runAggregationQuery': {
      const elements = arrayOf(answerOf(response))

      return {
        ...NONE,
        reads:
          readOperationsOf(elements) ??
          aggregationReads(
            elements,
            countAliasesOf(request),
            countIn(bodyOf(request)?.structuredAggregationQuery?.structuredQuery?.offset),
          ),
      }
    }

    case 'batchGet':
      return {
        ...NONE,
        reads: arrayOf(answerOf(response)).filter((element) => hasKey(element, 'found') || hasKey(element, 'missing'))
          .length,
      }

    case 'listCollectionIds':
    case 'partitionQuery':
      return { ...NONE, reads: 1 }

    case 'executePipeline':
      return pipelineCounts(request, response, transactionDeletes)

    case 'commit': {
      const body = bodyOf(request)
      const done = arrayOf(answerOf(response)?.writeResults).length
      const kinds = writeKindsOf(body)

      // INFO: `writeResults` is the `writes` of the request plus the documents written by pipelines in the transaction.
      // If there are fewer (it could not be read), everything that succeeded is counted as writes.
      if (done < kinds.length) {
        return { ...NONE, writes: done }
      }

      const listed = tally(kinds)
      const deleted = Math.min(done - kinds.length, transactionDeletes?.get(body?.transaction) ?? 0)

      return {
        ...NONE,
        writes: listed.writes + done - kinds.length - deleted,
        deletes: listed.deletes + deleted,
      }
    }

    case 'batchWrite': {
      const statuses = arrayOf(answerOf(response)?.status)
      const kinds = writeKindsOf(bodyOf(request))
      const done = statuses.flatMap((status, index) =>
        (status as { code?: unknown } | null)?.code ? [] : [kinds.length === statuses.length ? kinds[index] : 'write'],
      )

      return tally(done.filter((kind): kind is WriteKind => kind !== undefined))
    }

    default:
      return NONE
  }
}

/** The reads of a query: the documents returned and those skipped by `offset`, at least 1. */
function queryReads(elements: unknown[], request: JsQueryHttpRequest): number {
  const documents = elements.filter((element) => hasKey(element, 'document')).length
  const skipped = elements.reduce<number>(
    (sum, element) => sum + countIn((element as { skippedResults?: unknown } | null)?.skippedResults),
    0,
  )
  const offset = countIn(bodyOf(request)?.structuredQuery?.offset)

  // INFO: The emulator repeats the same skipped number in every element. Skipped documents cannot exceed `offset`.
  return Math.max(1, documents + (skipped === 0 && documents > 0 ? offset : Math.min(skipped, offset)))
}

/** The aliases of the requested aggregations that are `count`. */
function countAliasesOf(request: JsQueryHttpRequest): Set<string> {
  return new Set(
    arrayOf(bodyOf(request)?.structuredAggregationQuery?.aggregations).flatMap((aggregation) => {
      const alias = (aggregation as { alias?: unknown } | null)?.alias

      return typeof alias === 'string' && hasKey(aggregation, 'count') ? [alias] : []
    }),
  )
}

function pipelineCounts(
  request: JsQueryHttpRequest,
  response: JsQueryHttpResponse,
  transactionDeletes: TransactionDeletes | undefined,
): JsQueryCounts {
  const body = bodyOf(request)
  const elements = arrayOf(answerOf(response))
  const results = pipelineResultsOf(elements)
  const stages = pipelineStagesOf(body)
  const writeStage = writeStageOf(stages)
  const modified = writeStage === null ? 0 : results.reduce<number>((sum, result) => sum + documentsModified(result), 0)
  const units = readUnitsOfChunks(elements)
  const documents = readsNothing(stages) ? 0 : Math.max(1, writeStage === null ? results.length : modified)
  const read = units === null ? { ...NONE, reads: documents } : { ...NONE, readUnits: units }

  if (writeStage === null) {
    return read
  }

  const transaction = openTransactionOf(body, elements)

  if (transaction !== null) {
    if (writeStage === 'delete') {
      transactionDeletes?.set(transaction, (transactionDeletes.get(transaction) ?? 0) + modified)
    }

    return read
  }

  return writeStage === 'delete' ? { ...read, deletes: modified } : { ...read, writes: modified }
}

/**
 * The transaction this pipeline is in: the ID of the one it continues or, if it opened a new one, the ID given in the
 * response (an empty string if it cannot be read). null for a pipeline that writes directly.
 */
function openTransactionOf(body: any, elements: unknown[]): string | null {
  if (body?.autoCommitTransaction === true) {
    return null
  }

  if (typeof body?.transaction === 'string' && body.transaction !== '') {
    return body.transaction
  }

  if (body?.newTransaction === undefined || body.newTransaction === null) {
    return null
  }

  for (const element of elements) {
    const transaction = (element as { transaction?: unknown } | null)?.transaction

    if (typeof transaction === 'string') {
      return transaction
    }
  }

  return ''
}

/**
 * Whether the pipeline reads from nowhere: it starts from values written in the code (`literals`) and has no
 * subpipelines.
 */
function readsNothing(stages: PipelineStage[]): boolean {
  return stages[0]?.name === 'literals' && stages.every((stage) => nestedPipelinesOf(stage).length === 0)
}

type WriteKind = 'write' | 'delete'

/**
 * The `writes` of a commit or batchWrite request in order: one with `delete` is a delete, the rest are writes. An empty
 * array if it cannot be read.
 */
function writeKindsOf(body: any): WriteKind[] {
  return arrayOf(body?.writes).map((write) => (hasKey(write, 'delete') ? 'delete' : 'write'))
}

function tally(kinds: readonly WriteKind[]): JsQueryCounts {
  const deletes = kinds.filter((kind) => kind === 'delete').length

  return { ...NONE, writes: kinds.length - deletes, deletes }
}

/**
 * The number of changed documents in the single result row of a writing pipeline
 * (`fields.documents_modified.integerValue`). 0 if there is none.
 */
function documentsModified(result: unknown): number {
  return countIn(
    (result as { fields?: { documents_modified?: { integerValue?: unknown } } } | null)?.fields?.documents_modified
      ?.integerValue,
  )
}

/** A number on the wire (int64 comes as a string). 0 if it is not an integer of 0 or more. */
function countIn(value: unknown): number {
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value

  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : 0
}

function hasKey(value: unknown, key: string): boolean {
  return value !== null && typeof value === 'object' && key in value
}
