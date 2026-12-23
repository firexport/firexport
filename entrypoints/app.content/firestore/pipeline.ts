import { shapeOfText } from '../../../utils/consoleMiss'
import { reportConsoleMiss } from '../consoleMiss'
import type { SaveData } from '../type'
import { readUnitsOfChunks } from './aggregationReads'
import { PIPELINE_ROWS_FAILED, readPipelineRows } from './pipelineCells'
import { storedFieldsOf } from './pipelineOriginals'
import { notePipelineRun } from './readMeter'
import { notePipelineRunSchema } from './schema/collect'
import type { DocumentTimes } from './store'
import type { ValueObj } from './value'

// **Query editor** results of Enterprise edition databases (2026-09-24).
//
// The query builder of Standard receives its results over `Listen/channel`, and we collect them in the document cache
// (store.ts). The query editor of Enterprise (`?view=editor-view` in Native mode, the Data tab in MongoDB-compatible
// mode) is different: when Run is pressed, the console calls `documents:executePipeline` once (XHR), and **that
// response holds the whole result** as typed values. The table splits it into pages of 50 rows by itself. So here we
// keep **one run as a whole**: the last run of each database.
//
// It does not go into the document cache (store.ts). A pipeline result may not be a document: aggregation results have
// no `name`, and stages such as `select` return only some of the fields under the same name. In the cache they would
// overwrite a complete document of the same name with a partial one, and advanced in the query builder and copying in
// the Panel view would be silently wrong (the cache replaces whole documents by name).
//
// **Sometimes the console table does not draw the whole result.** When the response comes split into several partial
// responses, the table draws **only the last chunk** (measured 2026-09-24: the 120 results of `fx_paging` came as 112 +
// 8 and the table showed `1~8/8`). When it comes as one chunk, it draws everything (`1~50/120`). That is why the chunk
// sizes are kept separately: both are correct answers when deciding whether the result on screen belongs to this run.
//
// **2026-12-14: the console moved editor runs to another request** (`StreamPipelineRows`, GraphQL on `cloudconsole-pa`;
// `isPipelineRowsReq` in the interceptor). Its response is not typed Value JSON but **the cells the console table
// draws**, and long values arrive truncated. pipelineCells.ts rebuilds those cells into the `PipelineResult` defined
// here; a run made that way has `isFromCells`. The old request (`executePipeline`) is still accepted, because the
// console may move accounts at different times. For the new runs the table draws every chunk (measured the same day: 20
// results in chunks of 1 + 6 + 13 showed `1~20/20`), so the chunk sizes are just the one result count.

/**
 * One result. `fields` is the Value JSON of the wire, unchanged. It is converted at export time (differently for each
 * format).
 */
export type PipelineResult = {
  /**
   * `projects/{p}/databases/{db}/documents/{path}`. Results that are not documents, such as aggregation results, have
   * none.
   */
  name: string | null
  fields: { [key: string]: ValueObj }
  /**
   * The `createTime` and `updateTime` that came with the result (2026-10-10, the document time columns). They come when
   * the result is a document (measured on `fx_types`). When both are missing, this key is absent, as with aggregation
   * results (`native-aggregate`) and Mongo results.
   */
  times?: DocumentTimes
  /**
   * The number of values in this result that the console **did not send in full** (2026-12-14; only for runs rebuilt
   * from cells, pipelineCells.ts). When there are none, this key is absent. `cutValues` of the run is the sum of these
   * numbers. Export fetches the originals only for the documents of results that have this key (pipelineOriginals.ts).
   */
  cut?: number
}

export type PipelineRun = {
  /**
   * `projects/{p}/databases/{db}`: the same shape as `readDatabasePrefix`, which the reading side builds from the URL.
   */
  database: string
  /**
   * Whether it was a 2xx. If not, the console empties the table and draws a warning (measured: 400
   * `Unsupported regex syntax.` → `0~0/0`).
   */
  ok: boolean
  /**
   * Whether this is a run in MongoDB-compatible mode (the first stage of the request is `iql`). null if the raw request
   * could not be read.
   */
  isMongo: boolean | null
  /**
   * The stage names of the request, in order (`collection`, `where`, `aggregate` …). Mongo has a single `iql` (it
   * carries the editor text as is). `[]` if the raw request could not be read. Used to tell apart the runs in which the
   * query editor builder changed the shape of the result (Native stages such as `select` and `aggregate`;
   * `isSourceShapedRun` in pipelineShape.ts).
   */
  stages: string[]
  /**
   * All results, in response order. null if the run failed or the response could not be read, which is different from 0
   * results (`[]`).
   */
  results: PipelineResult[] | null
  /**
   * The number of results in each partial response. The console table may draw only the last one (see the header
   * comment).
   */
  chunkSizes: number[]
  /**
   * `explainStats.data.value` of the last element of the response: exactly the text the console draws in the "Query
   * explain" tab (2026-10-22; read by the summary card, pipelineExplain.ts). null when there is none (a failed run, or
   * a day when the console leaves the explain out). A missing key means a value made before this field existed (runs
   * built by hand in tests).
   */
  explainText?: string | null
  /**
   * Whether the values of the result were rebuilt from **the display cells of the console** (2026-12-14; see the header
   * comment and pipelineCells.ts). Those values are not "the response as is": timestamps, references and geopoints
   * inside maps and arrays are strings, and the database of a reference is filled in with that of this run. So
   * type-preserving JSON is not produced from this run (useApp.tsx). If the key is missing, the values are the Value
   * JSON of `executePipeline`, unchanged.
   */
  isFromCells?: boolean
  /**
   * The number of values the console **did not send in full** (only for `isFromCells` runs: strings cut at 500
   * characters, blobs cut at 500 bytes, arrays and maps left out because they are too large, vectors). The result holds
   * them exactly as the console sent them (the number per result is `PipelineResult.cut`). Export restores those
   * documents to their originals and reports how many it could not restore (pipelineOriginals.ts). 0 for runs that
   * failed or could not be read.
   */
  cutValues?: number
  /**
   * Which top-level fields of the result are **the values of the stored document, unchanged** (only for `isFromCells`
   * runs; 2026-12-14, `storedFieldsOf` in pipelineOriginals.ts). `'all'` means all of them (a run with only a source,
   * filters, ordering and limits), a list means the fields that `select` picked under their own names, and null means
   * unknown (stages that mix in computed fields, MongoDB compatibility, a request that could not be read). Export uses
   * this to decide whether cut values can be restored from the original document.
   */
  storedFields?: 'all' | string[] | null
}

const DATABASE_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+$/

/** The response contained an error element: a failed run whose results cannot be trusted (readPipelineResponse). */
const PIPELINE_FAILED = 'failed' as const

/**
 * The stages a Native mode pipeline starts with (its first stage). The editor text `db.pipeline().database()` gave
 * `database`, and `.collection(…)` gave `collection` (measured). `collection_group` and `documents` are the other
 * starting points of the SDK (inferred). If a run starts with a name that is not here, it is not declared Native: the
 * request shape may have changed, so the decision is left to the table's column (`__id`).
 */
const NATIVE_FIRST_STAGES = new Set(['database', 'collection', 'collection_group', 'documents'])
const DOCUMENT_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+\/documents\/.+$/s

/**
 * The last run of each database. It grows only with the number of databases, because a new run replaces the old one as
 * a whole.
 */
const runs = new Map<string, PipelineRun>()

/**
 * The order and time in which a run arrived (2026-12-15, the result chart: for the "14:03 run" on the basis line, and
 * for telling whether the same query was run again). It is kept apart from the run object: the run is "what was read
 * from the response", and this is "when we received it".
 */
export type PipelineRunStamp = {
  /** Goes up by one with each run. */
  id: number
  /** The time the response arrived (`Date.now()`). */
  arrivedAt: number
}

const stamps = new Map<string, PipelineRunStamp>()
let nextStampId = 1

const runListeners = new Set<() => void>()

/**
 * Receives the `firestorePipeline*` messages of the interceptor (postPipelineRun in
 * entrypoints/interceptor/firestore.interceptor.ts). A message of the wrong shape is quietly skipped: this listener has
 * no origin check, so messages from others get here too.
 */
export const saveFirestorePipelineRun: SaveData = (data, _ctx) => {
  // INFO: `?? {}`, as in documentList. saveData throws on null and that is pinned as a known bug, but there is no
  // reason for a new listener to inherit it.
  const {
    firestorePipelineDatabase,
    firestorePipelineStatus,
    firestorePipelineRequest,
    firestorePipelineText,
    firestorePipelineRows,
  } = data ?? {}

  if (typeof firestorePipelineDatabase !== 'string' || !DATABASE_NAME_PATTERN.test(firestorePipelineDatabase)) {
    return
  }

  if (typeof firestorePipelineStatus !== 'number') {
    return
  }

  const isOk = firestorePipelineStatus >= 200 && firestorePipelineStatus < 300
  // INFO: the response of the new request (`StreamPipelineRows`) has a different shape. The interceptor says so with
  // `firestorePipelineRows: true` (see the header comment).
  const isFromCells = firestorePipelineRows === true
  const parsed =
    isOk && typeof firestorePipelineText === 'string'
      ? isFromCells
        ? readRowsResponse(firestorePipelineText, firestorePipelineDatabase)
        : readPipelineResponse(firestorePipelineText)
      : null
  const failedInStream = parsed === PIPELINE_FAILED

  // INFO: a 2xx that could not be read means the console changed the shape of its response (the same verdict as
  // `unreadable_capture` in export). Report it before anyone presses export.
  if (isOk && typeof firestorePipelineText === 'string' && parsed === null) {
    reportConsoleMiss('pipeline_rows_unparsed', { shape: shapeOfText(firestorePipelineText), edition: 'enterprise' })
  }
  const readable = parsed === PIPELINE_FAILED ? null : parsed
  const requestStages = readStages(firestorePipelineRequest)
  const stages = requestStages === null ? null : stageNamesOf(requestStages)

  runs.set(firestorePipelineDatabase, {
    database: firestorePipelineDatabase,
    ok: isOk && !failedInStream,
    isMongo: isMongoStages(stages),
    stages: stages ?? [],
    results: readable?.results ?? null,
    chunkSizes: readable?.chunkSizes ?? [],
    explainText: readable?.explainText ?? null,
    ...(isFromCells
      ? { isFromCells: true, cutValues: readable?.cutValues ?? 0, storedFields: storedFieldsOf(requestStages) }
      : {}),
  })
  stamps.set(firestorePipelineDatabase, { id: nextStampId, arrivedAt: Date.now() })
  nextStampId += 1
  notifyRunListeners()

  // INFO: the read meter (readMeter.ts), successful runs only. Whether failed runs are billed has not been measured,
  // and a failed response has no explainStats. It is called **after** the run is stored, so that whatever goes wrong
  // while counting, the run that export uses is already there. The read units were read above from the response parsed
  // once (readPipelineResponse), so the raw text of a run with a large result is not parsed twice.
  if (isOk && !failedInStream) {
    notePipelineRun(firestorePipelineDatabase, readable?.readUnits ?? null)
  }

  // INFO: the structure that the script's Gemini box sends (2026-12-16, schema/collect.ts): the field names and types
  // of runs that keep the shape of their source. For MongoDB compatibility, that database is not collected. This comes
  // after the run is stored. It does not throw.
  const run = runs.get(firestorePipelineDatabase)

  if (run !== undefined) {
    notePipelineRunSchema(run)
  }
}

/**
 * @internal Exported for tests only. The runtime calls the same readUnitsOfChunks with the elements that
 * readPipelineResponse has already parsed.
 *
 * Raw response text → the read units of that run (the billing unit of the Enterprise edition). null if they cannot be
 * read.
 */
export function readPipelineReadUnits(text: string): number | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  return readUnitsOfChunks(Array.isArray(parsed) ? parsed : [parsed])
}

/**
 * The last run of that database. undefined if there is none: nothing has been run in this tab yet, or the extension was
 * attached after the run.
 */
export function latestPipelineRun(database: string): PipelineRun | undefined {
  return runs.get(database)
}

/** The order and time in which the last run of that database arrived. undefined if there is no run. */
export function pipelineRunStamp(database: string): PipelineRunStamp | undefined {
  return stamps.get(database)
}

/** Called each time a new run arrives (failed runs too). Calling the returned function stops listening. */
export function subscribePipelineRuns(listener: () => void): () => void {
  runListeners.add(listener)

  return () => {
    runListeners.delete(listener)
  }
}

function notifyRunListeners(): void {
  for (const listener of runListeners) {
    try {
      listener()
    } catch (e) {
      // If one subscriber throws, the others must still be told, and the path that receives runs (the read meter) must
      // not stop.
      console.log(e)
    }
  }
}

/**
 * @internal Exported for tests only.
 *
 * Raw response text → results. The response is **an array of partial responses**
 * (`[{results, executionTime}, {results, executionTime, explainStats}]`), and the results are joined in element order.
 * An element without results (such as a last element with only the explanation) counts as 0 results. If it is not an
 * array, it is treated as a single element (`alt=json` might return one piece; never observed in practice).
 *
 * null if it cannot be read. **This is different from 0 results**: 0 results is a normal run for which the console drew
 * "no matching results", while null means that we do not know. It is also null when the response contains an error
 * element (`{"error": …}`), because the results before it are cut short.
 */
export function parsePipelineResponse(text: string): { results: PipelineResult[]; chunkSizes: number[] } | null {
  const read = readPipelineResponse(text)

  return read === PIPELINE_FAILED || read === null ? null : { results: read.results, chunkSizes: read.chunkSizes }
}

/** What was read from one response. `cutValues` exists only for responses of the new request (`readRowsResponse`). */
type PipelineRead = {
  results: PipelineResult[]
  chunkSizes: number[]
  readUnits: number | null
  explainText: string | null
  cutValues?: number
}

/**
 * Raw response text of the new request (`StreamPipelineRows`) → the same shape as `readPipelineResponse`.
 * pipelineCells.ts reads the cells. The explanation text and the read units come as the same text in **the same place**
 * as in the old response (`explainStats.data.value`; measured 2026-12-14), so the same functions read them.
 *
 * `chunkSizes` is just the one result count, because for this response the console table draws every chunk (see the
 * header comment). If each chunk were recorded, the verdict "the table drew only the last chunk" (`isOnScreen` in
 * useApp.tsx) could match a stale screen by chance.
 */
function readRowsResponse(text: string, database: string): PipelineRead | typeof PIPELINE_FAILED | null {
  const read = readPipelineRows(text, database)

  if (read === PIPELINE_ROWS_FAILED) {
    return PIPELINE_FAILED
  }

  if (read === null) {
    return null
  }

  const chunks = read.explainStats.map((explainStats) => ({ explainStats }))

  return {
    results: read.results,
    chunkSizes: [read.results.length],
    readUnits: readUnitsOfChunks(chunks),
    explainText: explainTextOfChunks(chunks),
    cutValues: read.cutValues,
  }
}

/**
 * The body of `parsePipelineResponse`. If the response contains an error element, it returns PIPELINE_FAILED, so that
 * the receiver (saveFirestorePipelineRun) can tell it from "could not be read" (the console changed the shape) and
 * record it as **a failed run**. The read units that the read meter uses (readUnitsOfChunks) are read from the same
 * parse.
 */
function readPipelineResponse(text: string): PipelineRead | typeof PIPELINE_FAILED | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  const chunks = Array.isArray(parsed) ? parsed : [parsed]
  const results: PipelineResult[] = []
  const chunkSizes: number[] = []

  for (const chunk of chunks) {
    if (chunk === null || typeof chunk !== 'object') {
      return null
    }

    // INFO: an error in the middle of the response. When Google's streaming REST fails after sending 200, it puts an
    // `{"error": …}` element at the end of the array (inferred; never observed in practice). The results before it are
    // **cut short**, so they must not be exported as a success. Treat it the same as a failed run (400).
    if ('error' in chunk) {
      return PIPELINE_FAILED
    }

    const chunkResults = (chunk as { results?: unknown }).results

    if (chunkResults === undefined) {
      chunkSizes.push(0)
      continue
    }

    if (!Array.isArray(chunkResults)) {
      return null
    }

    let size = 0

    for (const result of chunkResults) {
      // INFO: one malformed result does not discard its siblings. But it is **not counted** either: the console table
      // could not have drawn that row, and counting it would put us out of step with the screen. This is a safeguard;
      // it has never been observed in practice.
      if (result === null || typeof result !== 'object' || Array.isArray(result)) {
        continue
      }

      const { name, fields, createTime, updateTime } = result as {
        name?: unknown
        fields?: unknown
        createTime?: unknown
        updateTime?: unknown
      }
      const times = { createTime: wireTime(createTime), updateTime: wireTime(updateTime) }

      results.push({
        name: typeof name === 'string' && DOCUMENT_NAME_PATTERN.test(name) ? name : null,
        // INFO: a result without any field has no `fields` key (the same proto3 rule as for empty documents in Listen).
        fields:
          fields !== null && typeof fields === 'object' && !Array.isArray(fields)
            ? (fields as { [key: string]: ValueObj })
            : {},
        ...(times.createTime === null && times.updateTime === null ? {} : { times }),
      })
      size += 1
    }

    chunkSizes.push(size)
  }

  return { results, chunkSizes, readUnits: readUnitsOfChunks(chunks), explainText: explainTextOfChunks(chunks) }
}

/**
 * Response elements → the last `explainStats.data.value` text. null if there is none. It looks only at the
 * `explainStats` of the elements, not at result values (as readUnitsOfChunks does).
 */
function explainTextOfChunks(chunks: readonly unknown[]): string | null {
  let text: string | null = null

  for (const chunk of chunks) {
    const value = (chunk as { explainStats?: { data?: { value?: unknown } } } | null)?.explainStats?.data?.value

    if (typeof value === 'string' && value) {
      text = value
    }
  }

  return text
}

/**
 * One time from the wire. null if it is not a string (the same rule as the function of the same name in saveData.tsx).
 */
function wireTime(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * The stages in the raw request (`{name, args, options}`, as they are in the original). null if the request could not
 * be read or has no stages. `stageNamesOf` reads the names, and `storedFieldsOf` in pipelineOriginals.ts reads whether
 * the fields of the result are the values of the stored document.
 *
 * The raw text has two shapes: the body of `executePipeline` (`{"structuredPipeline": {"pipeline": …}}`), and the inner
 * part of it that the new request carries as a variable (`{"pipeline": …}`; the interceptor passes on the
 * `variables.structuredPipeline` text as is). The stages have the same shape (measured 2026-12-14).
 */
function readStages(requestText: unknown): unknown[] | null {
  if (typeof requestText !== 'string') {
    return null
  }

  try {
    const request = JSON.parse(requestText)
    const stages = (request?.structuredPipeline ?? request)?.pipeline?.stages

    if (!Array.isArray(stages) || stages.length === 0) {
      return null
    }

    return stages
  } catch {
    return null
  }
}

/** The names of the stages, in order. A stage whose name is not a string becomes `''` (it keeps its place). */
function stageNamesOf(stages: unknown[]): string[] {
  return stages.map((stage) => {
    const name: unknown = (stage as { name?: unknown } | null)?.name

    return typeof name === 'string' ? name : ''
  })
}

/**
 * Whether this is a run in MongoDB-compatible mode. It is Mongo if the first stage is `iql` (the stage that carries the
 * editor text as is).
 */
function isMongoStages(stages: string[] | null): boolean | null {
  const first = stages?.[0]

  if (first === undefined) {
    return null
  }

  if (first === 'iql') {
    return true
  }

  return NATIVE_FIRST_STAGES.has(first) ? false : null
}

/** @internal For tests only. Not called at runtime. */
export function resetPipelineRuns() {
  runs.clear()
  stamps.clear()
  nextStampId = 1
  runListeners.clear()
}
