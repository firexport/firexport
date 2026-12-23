import { collectionIdOfShape, collectionShapeOf, isCollectionId, locateDocument } from '../schema/shape'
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
  stagesOf,
  writeStageOf,
} from './wire'
import type { PipelineStage } from './wire'

// **Where a script run read from, and how many documents** (2026-12-17, fixing from the code). The reason for an empty
// result is usually here: `specialties 0 documents`. It is shown below an empty result (JsQueryScreen.tsx) and goes
// into the Gemini box's question as the last run (lastRun.ts). It only looks at requests and responses the run has
// already exchanged, and reads nothing more.
//
// - A place is the **path shape** of a collection (`specialties/{id}/workers`); document IDs are not kept. The parent
//   of a collection group is unknown, so it is `…/workers`.
// - `documents`: number of documents returned (0 if a missing document was read; a `doc('users/x').get()` that finds
//   nothing is also 0 `users` documents). Summed per place. The missing parents that `listDocuments()` returns (they
//   only have subcollections, and no `createTime`) are not documents either.
// - `aggregates`: aggregations (`count()`, `sum()`), pipelines whose rows are groups (`aggregate`, `distinct`), and
//   subpipelines inside expressions. This is the **number of calls**, not of documents. A grouping pipeline without a
//   single row is also 0 documents: there was nothing to group.
// - `filtered`: a read with conditions, a cursor or an offset. Even 0 does not mean that the collection is empty, so
//   the wording differs. Ordering also leaves out documents that lack the field (core queries only).
// - `database`: the database ID, only when it differs from the run's (`getFirestore('other')`).
// - Failed requests are not counted: failing is not the same as reading 0 documents (the run's error reports it).
//   `listCollections()`, writes and `explain()` that only asks for the plan are not counted either.

export type JsQuerySource = {
  path: string
  kind: 'documents' | 'aggregates'
  count: number
  filtered?: boolean
  database?: string
}

/** Upper limit on the places one run collects. */
export const MAX_SOURCES = 50

/** `home` is the run's database. Only places in other databases get a `database`. */
export function sourcesOf(
  request: JsQueryHttpRequest,
  response: JsQueryHttpResponse,
  home?: { databaseId?: string },
): JsQuerySource[] {
  try {
    const place = placeOfRequest(request)

    if (place === null) {
      return []
    }

    const sources = read(request, response, place.rpc, place.segments)

    return home?.databaseId === undefined || home.databaseId === place.databaseId
      ? sources
      : sources.map((source) => ({ ...source, database: place.databaseId }))
  } catch (e) {
    console.log(e)

    return []
  }
}

/**
 * Adds to what has been collected. The same place and kind have their numbers summed. Returns the same array if nothing
 * changed.
 */
export function addSources(
  current: readonly JsQuerySource[],
  added: readonly JsQuerySource[],
): readonly JsQuerySource[] {
  if (added.length === 0) {
    return current
  }

  const next = [...current]

  for (const source of added) {
    const key = sourceKey(source)
    const at = next.findIndex((item) => sourceKey(item) === key)
    const found = next[at]

    if (found !== undefined) {
      next[at] = { ...found, count: found.count + source.count }
    } else if (next.length < MAX_SOURCES) {
      next.push(source)
    }
  }

  return next
}

/**
 * The string that identifies a place; numbers with the same string are summed. The list on screen uses it as its key
 * too.
 */
export function sourceKey({ path, kind, filtered, database }: JsQuerySource): string {
  return `${kind}:${filtered === true}:${database ?? ''}:${path}`
}

function read(
  request: JsQueryHttpRequest,
  response: JsQueryHttpResponse,
  rpc: string | null,
  segments: string[],
): JsQuerySource[] {
  if (rpc === null) {
    if (request.method.toUpperCase() !== 'GET') {
      return []
    }

    if (segments.length % 2 === 0) {
      return isOk(response) || response.status === 404
        ? documentsAt(shapeOf(segments.slice(0, -1)), isOk(response) ? 1 : 0)
        : []
    }

    return isOk(response) ? documentsAt(shapeOf(segments), countWith(answerOf(response)?.documents, 'createTime')) : []
  }

  if (!isOk(response)) {
    return []
  }

  const body = bodyOf(request)

  switch (rpc) {
    case 'runQuery': {
      const query = body?.structuredQuery

      return isPlanOnly(body)
        ? []
        : documentsAt(fromShape(segments, query), countWith(answerOf(response), 'document'), isFilteredQuery(query))
    }

    case 'runAggregationQuery':
      return isPlanOnly(body) ? [] : aggregateAt(fromShape(segments, body?.structuredAggregationQuery?.structuredQuery))

    case 'batchGet': {
      const missing = new Set(
        arrayOf(answerOf(response)).flatMap((element) => {
          const name = (element as { missing?: unknown } | null)?.missing

          return typeof name === 'string' ? [name] : []
        }),
      )

      return arrayOf(body?.documents).flatMap((name) => {
        const located = locateDocument(name)

        return located === null
          ? []
          : documentsAt(collectionShapeOf(located.collectionPath), missing.has(name as string) ? 0 : 1)
      })
    }

    case 'executePipeline':
      return pipelineSources(body, answerOf(response))

    default:
      return []
  }
}

function documentsAt(path: string | null, count: number, isFiltered = false): JsQuerySource[] {
  return path === null ? [] : [{ path, kind: 'documents', count, ...(isFiltered ? { filtered: true } : {}) }]
}

function aggregateAt(path: string | null): JsQuerySource[] {
  return path === null ? [] : [{ path, kind: 'aggregates', count: 1 }]
}

/**
 * Segments of a collection path → path shape. A segment that contains `/` (a hidden `%2F`) makes it a path that does
 * not exist.
 */
function shapeOf(segments: string[]): string | null {
  return segments.some((segment) => segment.includes('/')) ? null : collectionShapeOf(segments.join('/'))
}

// ---------------------------------------------------------------- Queries

/** A query's `from` → path shape. null for a query without a collection ID (the kindless one of a recursive delete). */
function fromShape(parent: string[], query: any): string | null {
  const from = arrayOf(query?.from)[0] as { collectionId?: unknown; allDescendants?: unknown } | undefined

  if (!isCollectionId(from?.collectionId)) {
    return null
  }

  return from.allDescendants === true ? groupShape(from.collectionId) : shapeOf([...parent, from.collectionId])
}

function groupShape(collectionId: string): string {
  return `…/${collectionId}`
}

/**
 * Whether some documents may not have been returned: conditions, cursors, offsets, vector search, and ordering, which
 * leaves out documents without the field.
 */
function isFilteredQuery(query: any): boolean {
  return (
    ['where', 'startAt', 'endAt', 'findNearest'].some((key) => query?.[key] != null) ||
    Number(query?.offset ?? 0) > 0 ||
    arrayOf(query?.orderBy).some((order) => {
      const path = (order as { field?: { fieldPath?: unknown } } | null)?.field?.fieldPath

      return path !== '__name__'
    })
  )
}

/** Only the plan was asked for (`explain()`), so nothing was read. */
function isPlanOnly(body: any): boolean {
  return body?.explainOptions != null && body.explainOptions.analyze !== true
}

// ---------------------------------------------------------------- Pipelines

/** Stages that may not output every document that came in. */
const FILTER_STAGES = new Set(['where', 'offset', 'search', 'find_nearest', 'unnest', 'sample'])
/** Stages that group rows. The rows they output are not documents. */
const GROUP_STAGES = new Set(['aggregate', 'distinct'])

type RowPlace = { path: string; filtered: boolean }

function pipelineSources(body: any, answer: unknown): JsQuerySource[] {
  const stages = pipelineStagesOf(body)

  if (writeStageOf(stages) !== null || isPipelinePlanOnly(body)) {
    return []
  }

  const results = pipelineResultsOf(answer)
  const places = rowPlaces(stages)
  const rows =
    results.length > 0 && stages.some(({ name }) => GROUP_STAGES.has(name))
      ? places.flatMap(({ path }) => aggregateAt(path))
      : rowSources(places, results)

  return [...rows, ...expressionPlaces(stages).flatMap(aggregateAt)]
}

/**
 * `execute({ explainOptions: { mode: 'explain' } })`: the SDK sends this option under the server's name (snake_case)
 * and as a Value.
 */
function isPipelinePlanOnly(body: any): boolean {
  const mode = body?.structuredPipeline?.options?.explain_options?.mapValue?.fields?.mode?.stringValue

  return mode === 'explain'
}

/**
 * Where the documents of the output rows came from: the first stage, plus those of pipelines joined with `union`. Each
 * place appears once.
 */
function rowPlaces(stages: PipelineStage[]): RowPlace[] {
  const isFiltered = stages.some(({ name }) => FILTER_STAGES.has(name))
  const places = [
    ...sourceShapes(stages[0]).map((path) => ({ path, filtered: isFiltered })),
    ...stages
      .filter(({ name }) => name === 'union')
      .flatMap(({ args }) => args.flatMap((arg) => rowPlaces(stagesOf(arg?.pipelineValue))))
      .map((place) => ({ ...place, filtered: place.filtered || isFiltered })),
  ]
  const unique = new Map<string, RowPlace>()

  for (const place of places) {
    const found = unique.get(place.path)

    unique.set(place.path, { ...place, filtered: place.filtered && (found?.filtered ?? true) })
  }

  return Array.from(unique.values())
}

/**
 * The first stage (`collection`, `collection_group`, `documents`, `subcollection`) → path shapes. Other sources
 * (`database`, `literals`) have none.
 */
function sourceShapes(stage: PipelineStage | undefined): string[] {
  switch (stage?.name) {
    case 'collection':
      return stage.args.slice(0, 1).flatMap((arg) => shapeOfReference(arg?.referenceValue, false))

    case 'documents':
      return [...new Set(stage.args.flatMap((arg) => shapeOfReference(arg?.referenceValue, true)))]

    case 'collection_group':
    case 'subcollection': {
      const id = stage.args.map((arg) => arg?.stringValue).find((value) => value !== undefined && value !== '')

      return isCollectionId(id) ? [groupShape(id)] : []
    }

    default:
      return []
  }
}

/** A pipeline reference (`/users`, `/users/u1`, or a full name) → the path shape of its collection. */
function shapeOfReference(reference: unknown, isDocument: boolean): string[] {
  if (typeof reference !== 'string') {
    return []
  }

  const segments = reference
    .replace(/^projects\/[^/]+\/databases\/[^/]+\/documents\//, '')
    .replace(/^\//, '')
    .split('/')
  const shape = shapeOf(isDocument ? segments.slice(0, -1) : segments)

  return shape === null ? [] : [shape]
}

/**
 * Counts rows per place. If a result has a document name, the name decides, so even a source that states no place
 * (`database()`) is known by name. A row without a name (after `select`) belongs to a place only when there is just
 * one. With several, its origin is unknown, and places with 0 are not reported either.
 */
function rowSources(places: RowPlace[], results: unknown[]): JsQuerySource[] {
  const counts = new Map(places.map(({ path }) => [path, 0]))
  let unnamed = 0

  for (const result of results) {
    const located = locateDocument((result as { name?: unknown } | null)?.name)
    const shape = located === null ? null : collectionShapeOf(located.collectionPath)

    if (shape === null) {
      unnamed += 1
      continue
    }

    const group = groupShape(collectionIdOfShape(shape))
    const path = !counts.has(shape) && counts.has(group) ? group : shape

    counts.set(path, (counts.get(path) ?? 0) + 1)
  }

  const [only, ...others] = places

  if (only !== undefined && others.length === 0) {
    counts.set(only.path, (counts.get(only.path) ?? 0) + unnamed)
  }

  return Array.from(counts).flatMap(([path, count]) =>
    count === 0 && unnamed > 0
      ? []
      : documentsAt(
          path,
          count,
          places.some((place) => place.path === path && place.filtered),
        ),
  )
}

/** Places read by subpipelines inside expressions. The result does not say how many documents came from there. */
function expressionPlaces(stages: PipelineStage[]): string[] {
  return stages.flatMap((stage) =>
    nestedPipelinesOf(stage).flatMap((nested) =>
      // A pipeline in `union` contributes rows (`rowPlaces`), so only the expressions inside it are looked at.
      stage.name === 'union'
        ? expressionPlaces(nested)
        : [...rowPlaces(nested).map(({ path }) => path), ...expressionPlaces(nested)],
    ),
  )
}

/** Number of elements that have this key. */
function countWith(elements: unknown, key: string): number {
  return arrayOf(elements).filter((element) => element !== null && typeof element === 'object' && key in element).length
}
