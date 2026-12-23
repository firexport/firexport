import { GoogleApiError, hasGoogleApiPermission, requestGoogleApi } from '../../../utils/googleApi'
import type { FirestoreTarget } from '../../../utils/googleApi'
import { targetOfDatabasePrefix } from './edit/commit'
import { readAccountUserId } from './identity'
import type { PipelineResult, PipelineRun } from './pipeline'
import { UNSENT_VALUE_KEY } from './pipelineCells'
import { documentPathOfKey } from './util'
import type { ValueObj } from './value'

// **Restores the cut values of query editor results to the originals** (2026-12-14), only when the originals are
// needed.
//
// The response of the new run request holds the cells the console table draws, so long values arrive truncated (see the
// header comment of pipelineCells.ts: strings over 500 characters, blobs over 500 bytes, arrays and maps with more than
// 2,000 values, vectors). The originals are not in that response (measured: the tail of the text was searched for in
// the whole response). The original comes only by reading the document separately. The console does the same for "Open
// document in data explorer" in the row menu. Instead of pressing that menu (the screen moves to that document, and
// only the 50 drawn rows can be pressed), **the extension sends the same document read with the user's Google account**
// (by design: `getDocument` of `firestoreRead`, the same as for document history and ID changes).
//
// Rules:
//
// - **Only when the originals are needed, and only for documents with cut values.** The only caller now is advanced
//   export (useApp.tsx). It is one billed read per document, and it shows up in the "Firexport" row of Console usage
//   (readMeter.ts watches `requestGoogleApi`).
// - **Only when the fields of the result are the values of the stored document** (`storedFieldsOf`). For a run with
//   only a source, filters, ordering, limits and field removal, all fields are the values of the document; for a run in
//   which `select` picked fields under their own names, those fields are. Results of stages that mix in computed fields
//   (`add_fields`, `aggregate`, `unnest` …) and MongoDB-compatible results are not restored: a computed value could be
//   silently overwritten with the stored value of the same name.
// - **Only the truncated places are replaced** (`restoreValue`). It walks down both values side by side and replaces
//   with the original only the places that are "a truncated form of the original". Everything else stays as the console
//   sent it (timestamps, references and geopoints inside maps and arrays are still text). If the whole value were
//   replaced with the document that was read, the same field would go out in different shapes for truncated and
//   untruncated documents within one file. The text of the field path (`propertyName` in `metadata`) is not read: a
//   name with a dot, `a.b`, and `b` inside the map `a` have the same text (measured).
// - **Values of a document that changed after the run are not mixed in** (`mergeOriginal`). If the result came with
//   `updateTime`, it must equal that of the document that was read; if not, that result is not touched. Results that
//   went through `select` come without the two times (measured: only the name comes). Then **only what the content
//   confirms** is replaced: strings and blobs are replaced only if the beginning the console sent equals the beginning
//   of the original, so they are confirmed, while arrays and maps that did not come at all, and vectors, have nothing
//   to compare and stay as they are. A deleted document (`NOT_FOUND`) is skipped.
// - **The user is told and chooses before anything is read** (the same day). If there are cut values, export shows a
//   dialog (CutValuesDialog.tsx). With Google access, it says that only the documents with cut values are read with
//   that access; without it, it says that access is needed and that only those documents are read with it. The user
//   chooses between exporting the originals and exporting as is, and "Don't show again" writes the choice to the
//   settings (utils/cutValueOptions.ts; it can be undone in the settings of the popup). This module only makes the
//   decisions around that: how many documents to read (`cutDocumentCount`) and whether they can be read now
//   (`cutRestoreAccess`). It opens no window.
// - Values that could not be restored **go out truncated, and their number is reported** (`alert.cutValues`): when the
//   results cannot be restored, when some remained after reading, and when a read was refused (access, active project).
//   If the user chose to export as is, there is no alert (the dialog has already stated the number).
//
// **Security.** The names of the documents to read come from the run record, and that record is filled by window
// messages without an origin check (pipeline.ts). The most a forged record can do is this: when the user presses
// export, documents **inside the database of the URL** are read with that user's account (billed reads). The values
// read go only into the file the user receives, never back to the page. The target (project, database) is read from the
// URL (the caller passes only runs of that database), and the account text is the one in the background's connection
// list (it is only compared with the meta in lower case). Nothing is written.

/** How many documents to read at once (the same number as in rename/scan.ts). */
const CONCURRENCY = 6

/**
 * What the console appends to a truncated string (see the header comment of pipelineCells.ts: the first 500 characters
 * + `...`).
 */
const CUT_MARK = '...'

/** The text the console sends in place of a vector. It holds only the number of dimensions. */
const VECTOR_MARK = /^vector<(\d+)>$/

/**
 * The stages after which the fields of the result are **exactly the source document** (the same names as
 * `SOURCE_SHAPED_STAGES` in pipelineShape.ts; the stage names in request bodies measured on 2026-09-26). That file is
 * not imported: the run record (pipeline.ts) uses this module, and that file pulls in the modules of the builder.
 */
const DOCUMENT_STAGES = new Set([
  'collection',
  'collection_group',
  'database',
  'documents',
  'where',
  'sort',
  'offset',
  'limit',
  'sample',
])

/**
 * Field names that can be taken as the stored value: only plain names without dots or backticks (how paths and quoted
 * names appear in the request has not been measured).
 */
const PLAIN_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * The document name field: the result has a document name only if `select` picked this. It is not a field of the
 * document.
 */
const NAME_FIELD = '__name__'

/**
 * Which top-level fields of the result are **the values of the stored document, unchanged**. `'all'` means all of them,
 * a list means those names, and null means unknown, in which case nothing is restored.
 *
 * `stages` are the stages of the request (`{name, args}`, exactly as pipeline.ts read them from the raw request).
 * Shapes measured on 2026-12-14:
 *
 * - For `select`, the map in `args[0]` is `alias → expression` (`{"s": {"fieldReferenceValue": "s"}}`). Only plain
 *   names whose alias equals the field they point to count as stored values. Function expressions, renamed fields and
 *   paths are left out. With two `select` stages, only what is unchanged in both remains.
 * - For `remove_fields`, `args` are the fields to remove (`[{"fieldReferenceValue": "case"}]`). If all are plain
 *   top-level names, the remaining fields are unchanged. If a path is removed (a field inside a map), that map differs
 *   from the one in the document, so the answer is unknown.
 */
export function storedFieldsOf(stages: readonly unknown[] | null): 'all' | string[] | null {
  if (stages === null || stages.length === 0) {
    return null
  }

  /** The fields that are unchanged so far. null means all of them (no `select` yet). */
  let stored: string[] | null = null

  for (const stage of stages) {
    const name: unknown = isObject(stage) ? stage.name : undefined

    if (typeof name !== 'string') {
      return null
    }

    if (DOCUMENT_STAGES.has(name)) {
      continue
    }

    if (name === 'remove_fields') {
      if (!removesWholeFields(stage)) {
        return null
      }

      continue
    }

    if (name !== 'select') {
      return null
    }

    const picked = selectedAsIs(stage)

    if (picked === null) {
      return null
    }

    stored = keptIn(stored, picked)
  }

  return stored ?? 'all'
}

/** Keeps only those that were unchanged in the earlier `select` stages too. */
function keptIn(previous: string[] | null, picked: string[]): string[] {
  return previous === null ? picked : picked.filter((field) => previous.includes(field))
}

/** The fields a `select` stage picked under their own names. null if the shape of the stage cannot be read. */
function selectedAsIs(stage: unknown): string[] | null {
  const args: unknown = isObject(stage) ? stage.args : undefined
  const first: unknown = Array.isArray(args) && args.length === 1 ? args[0] : undefined
  const map: unknown = isObject(first) && isObject(first.mapValue) ? first.mapValue.fields : undefined

  if (!isObject(map)) {
    return null
  }

  const picked: string[] = []

  for (const [alias, expression] of Object.entries(map)) {
    if (alias !== NAME_FIELD && PLAIN_FIELD_NAME.test(alias) && isFieldReference(expression, alias)) {
      picked.push(alias)
    }
  }

  return picked
}

/**
 * Whether a `remove_fields` stage removes only whole top-level fields. false if the shape of the stage cannot be read.
 */
function removesWholeFields(stage: unknown): boolean {
  const args: unknown = isObject(stage) ? stage.args : undefined

  return (
    Array.isArray(args) &&
    args.length > 0 &&
    args.every((arg: unknown) => {
      const name: unknown = isObject(arg) ? arg.fieldReferenceValue : undefined

      return typeof name === 'string' && PLAIN_FIELD_NAME.test(name) && isFieldReference(arg, name)
    })
  )
}

/** Whether the expression is a single `{"fieldReferenceValue": name}`. */
function isFieldReference(expression: unknown, name: string): boolean {
  return isObject(expression) && Object.keys(expression).length === 1 && expression.fieldReferenceValue === name
}

/**
 * What `restoreValue` counted: places replaced with the original (`restored`), and places taken for truncated where the
 * original has the same text (`cleared`).
 */
type Restored = { value: ValueObj; restored: number; cleared: number }

type RestoreOptions = {
  /** Whether the value is inside a map or array. Used only for counting `cleared`. */
  isNested?: boolean
  /**
   * **It is unknown whether the document that was read is the same version** as the result (the result has no
   * `updateTime` because it went through `select`). Then only what the content confirms (the beginning of strings and
   * blobs) is replaced, and unsent arrays and maps and vectors, which have nothing to compare, stay as they are.
   */
  isVersionUnknown?: boolean
}

/**
 * Replaces the truncated places in one value with the original. `cells` is the value rebuilt from the cells, `original`
 * is the value of the document at the same place. If no place was replaced, it returns the very `cells` object. A pure
 * function.
 *
 * It replaces only four things, and **only when the value is a truncated form of the original**:
 *
 * - String: it ends with `...`, the part before that is the beginning of the original, and the original is longer
 *   (`isCutString`).
 * - Blob: its bytes are the beginning of the original, and the original is longer.
 * - Unsent array or map (a map with just `{"__unknown__": …}`): the original is an array or a map.
 * - Vector (`vector<N>`): the original is a vector with N dimensions.
 *
 * It goes down into maps and arrays of the same length. Everything else (places with another type: a timestamp,
 * reference or geopoint inside a map is text in the cells) stays as is.
 *
 * `cleared` is for a `vector<N>` text **inside a map or array** where the original has that same text. When the cells
 * were read, the text was taken for a vector and counted as truncated (`nestedVectorMarks` in pipelineCells.ts; a
 * vector inside a map comes only as that text, without a mark). That number must be subtracted for the remaining count
 * to be right.
 */
export function restoreValue(cells: ValueObj, original: ValueObj, options: RestoreOptions = {}): Restored {
  const { isNested = false, isVersionUnknown = false } = options
  const kept: Restored = { value: cells, restored: 0, cleared: 0 }
  const replaced: Restored = { value: original, restored: 1, cleared: 0 }

  if (isUnsent(cells)) {
    const isContainer = (original.arrayValue !== undefined || original.mapValue !== undefined) && !isUnsent(original)

    return isContainer && !isVersionUnknown ? replaced : kept
  }

  if (typeof cells.stringValue === 'string') {
    const size = VECTOR_MARK.exec(cells.stringValue)?.[1]

    if (typeof original.stringValue === 'string') {
      if (isCutString(cells.stringValue, original.stringValue)) {
        return replaced
      }

      return isNested && size !== undefined && original.stringValue === cells.stringValue
        ? { ...kept, cleared: 1 }
        : kept
    }

    return size !== undefined && !isVersionUnknown && vectorSizeOf(original) === Number(size) ? replaced : kept
  }

  if (typeof cells.bytesValue === 'string') {
    return typeof original.bytesValue === 'string' && isCutBytes(cells.bytesValue, original.bytesValue)
      ? replaced
      : kept
  }

  if (cells.mapValue !== undefined) {
    const originals: unknown = original.mapValue?.fields

    if (!isObject(originals)) {
      return kept
    }

    const inner = restoreFields(cells.mapValue.fields ?? {}, originals, { ...options, isNested: true })

    return inner.restored === 0
      ? { ...kept, cleared: inner.cleared }
      : { value: { mapValue: { fields: inner.fields } }, restored: inner.restored, cleared: inner.cleared }
  }

  if (cells.arrayValue !== undefined) {
    const values = cells.arrayValue.values ?? []
    const originals = original.arrayValue?.values ?? []

    // INFO: with a different length it is not the same array, and the elements cannot be paired.
    if (original.arrayValue === undefined || values.length !== originals.length) {
      return kept
    }

    let restored = 0
    let cleared = 0
    const next = values.map((value, index) => {
      const item = restoreValue(value, originals[index] ?? {}, { ...options, isNested: true })

      restored += item.restored
      cleared += item.cleared

      return item.value
    })

    return restored === 0 ? { ...kept, cleared } : { value: { arrayValue: { values: next } }, restored, cleared }
  }

  return kept
}

/**
 * Replaces the truncated places in a set of fields with the originals. Used both for the top level (the fields of the
 * document) and for the inside of a map. Keys missing from the original stay as they are. With `only`, it looks only at
 * the fields with those names (top level only: the list of `storedFieldsOf`). If no place was replaced, it is the very
 * `fields` object.
 */
function restoreFields(
  fields: { [key: string]: ValueObj },
  originals: { [key: string]: unknown },
  options: RestoreOptions,
  only?: readonly string[],
): { fields: { [key: string]: ValueObj }; restored: number; cleared: number } {
  let restored = 0
  let cleared = 0
  const entries = Object.entries(fields).map(([key, value]): [string, ValueObj] => {
    // INFO: `hasOwn`, so that the prototype is not read as a value when the original has no field with a name like
    // `__proto__`.
    const original: unknown = Object.hasOwn(originals, key) ? originals[key] : undefined

    if (!isObject(original) || (only !== undefined && !only.includes(key))) {
      return [key, value]
    }

    const item = restoreValue(value, original as ValueObj, options)

    restored += item.restored
    cleared += item.cleared

    return [key, item.value]
  })

  // With `fromEntries`, a field called `__proto__` becomes a key of its own name too (as in pipelineCells.ts).
  return { fields: restored === 0 ? fields : Object.fromEntries(entries), restored, cleared }
}

/**
 * Merges the document that was read into one result. `document` is the REST `Document` as is. The names must be the
 * same, and if the result came with `updateTime` it must equal that of the document; otherwise null (the result stays
 * truncated). If the result has no `updateTime` (it went through `select`), only the places the content confirms are
 * replaced (`RestoreOptions.isVersionUnknown`). `cut` of the merged result is the number of values that are still
 * truncated (the key is absent when it is 0). If nothing was replaced, it is the very result that was passed in.
 */
export function mergeOriginal(
  result: PipelineResult,
  document: unknown,
  stored: 'all' | readonly string[],
): { result: PipelineResult; restored: number } | null {
  if (!isObject(document) || result.name === null || document.name !== result.name) {
    return null
  }

  const updateTime = result.times?.updateTime ?? null

  if (
    updateTime !== null &&
    (typeof document.updateTime !== 'string' || !isSameInstant(updateTime, document.updateTime))
  ) {
    return null
  }

  // INFO: a document without any field comes without the `fields` key (proto3 JSON).
  const originals: unknown = document.fields === undefined ? {} : document.fields

  if (!isObject(originals)) {
    return null
  }

  const { fields, restored, cleared } = restoreFields(
    result.fields,
    originals,
    { isVersionUnknown: updateTime === null },
    stored === 'all' ? undefined : stored,
  )

  if (restored === 0 && cleared === 0) {
    return { result, restored }
  }

  const { cut, ...rest } = result
  const left = Math.max(0, (cut ?? 0) - restored - cleared)

  return { result: { ...rest, fields, ...(left > 0 ? { cut: left } : {}) }, restored }
}

/**
 * Reads one document, by its path relative to `documents`. The response is the REST `Document`. A missing document
 * throws `NOT_FOUND`.
 */
export type OriginalRead = (documentPath: string) => Promise<unknown>

export type CutRestore = {
  /**
   * The results with the originals merged in, in the same order and number. If nothing could be replaced, it is the
   * very array that was passed in.
   */
  results: PipelineResult[]
  /** The number of values that are still truncated (including those of results it did not try to restore). */
  cutValues: number
  /** The number of restored values. */
  restored: number
  /** The number of documents read. These are billed reads (a missing document counts as 1 too). */
  reads: number
  /**
   * It stopped because a read was refused (access, active project, network). The documents after that were not read.
   */
  failed: boolean
}

/**
 * Reads the documents of the results with cut values and merges them. It reads only results that have `cut` and whose
 * document name is under `database`, once per document.
 *
 * `NOT_FOUND` (deleted after the run) is skipped. Any other error **stops it there**: without access the remaining
 * documents give the same error, so reads would only be wasted. What was merged so far stays. When `signal` is aborted,
 * it returns without reading more (the caller checks for the cancellation).
 */
export async function restoreCutResults({
  results,
  database,
  stored,
  read,
  signal,
  concurrency = CONCURRENCY,
}: {
  results: PipelineResult[]
  /** `projects/{p}/databases/{db}`: only documents under this are read. */
  database: string
  stored: 'all' | readonly string[]
  read: OriginalRead
  signal?: AbortSignal
  concurrency?: number
}): Promise<CutRestore> {
  /**
   * Document path → the positions of the results that are that document. A document that appears twice is read only
   * once.
   */
  const targets = new Map<string, number[]>()

  results.forEach((result, index) => {
    const path = cutDocumentPath(result, database)

    if (path === null) {
      return
    }

    const indexes = targets.get(path)

    if (indexes) {
      indexes.push(index)
    } else {
      targets.set(path, [index])
    }
  })

  const queue = [...targets]
  const state: { merged: PipelineResult[] | null; restored: number; reads: number; failed: boolean } = {
    merged: null,
    restored: 0,
    reads: 0,
    failed: false,
  }

  const worker = async () => {
    for (;;) {
      const next = state.failed || signal?.aborted ? undefined : queue.shift()

      if (next === undefined) {
        return
      }

      const [path, indexes] = next
      let document: unknown

      state.reads += 1

      try {
        document = await read(path)
      } catch (e) {
        if (e instanceof GoogleApiError && e.code === 'NOT_FOUND') {
          continue
        }

        console.log(e)
        state.failed = true
        return
      }

      for (const index of indexes) {
        const result = results[index]
        const item = result ? mergeOriginal(result, document, stored) : null

        // INFO: even if no place was replaced, swap the result in when the truncated count went down (a `vector<N>`
        // text taken for truncated was the same text in the original; see `restoreValue`).
        if (item !== null && item.result !== result) {
          state.merged ??= [...results]
          state.merged[index] = item.result
          state.restored += item.restored
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker))

  const out = state.merged ?? results

  return {
    results: out,
    cutValues: cutValuesOf(out),
    restored: state.restored,
    reads: state.reads,
    failed: state.failed,
  }
}

/**
 * The document path (under `documents`) if this is a result whose original is to be read: it has cut values and its
 * document name is under that database. Otherwise null.
 */
function cutDocumentPath(result: PipelineResult, database: string): string | null {
  if ((result.cut ?? 0) <= 0 || result.name === null || !result.name.startsWith(`${database}/documents/`)) {
    return null
  }

  return documentPathOfKey(result.name)
}

function cutValuesOf(results: readonly PipelineResult[]): number {
  return results.reduce((sum, result) => sum + (result.cut ?? 0), 0)
}

/**
 * A closed value carried in the export event: what happened to the originals in a run that had cut values. `restored`
 * all were restored · `partial` read, but some remained (changed document, deleted document, unrecognized place) ·
 * `not_documents` the results are not the values of documents (computed fields, aggregation, MongoDB compatibility) ·
 * `no_account` there is no account to read with (not available in this build, the console's account is unknown, or the
 * connection was lost in the meantime) · `failed` a read was refused · `declined` the user chose to export as is in the
 * dialog · `off` the setting is "Never" (utils/cutValueOptions.ts). It is a contract from the moment it ships.
 */
export type CutRestoreOutcome = 'restored' | 'partial' | 'not_documents' | 'no_account' | 'failed' | 'declined' | 'off'

/**
 * The number of documents whose originals are to be read: results of the run that have cut values and a document name
 * under that database (the same document counts once). **0 for a run that cannot be restored** (it did not come from
 * display cells, its results are not the values of documents, or the database could not be read). The dialog states
 * this number, and `restoreCutValues` reads exactly this many.
 */
export function cutDocumentCount(run: PipelineRun, results: readonly PipelineResult[]): number {
  if (
    run.isFromCells !== true ||
    (run.storedFields ?? null) === null ||
    targetOfDatabasePrefix(run.database) === null
  ) {
    return 0
  }

  const paths = new Set<string>()

  for (const result of results) {
    const path = cutDocumentPath(result, run.database)

    if (path !== null) {
      paths.add(path)
    }
  }

  return paths.size
}

/**
 * Whether the originals can be read now. `ready` the console's account is connected with the `firestore` scope ·
 * `permission` it works once access is granted (not connected, or without that scope) · `unavailable` there is no way
 * to get access (this build has no Google access feature, the console's account is unknown, or the list could not be
 * read). It decides what the dialog says and whether it can be shown at all. It does not call Google and opens no
 * window. Does not throw.
 */
export type CutRestoreAccess = 'ready' | 'permission' | 'unavailable'

export async function cutRestoreAccess(): Promise<CutRestoreAccess> {
  if (!hasGoogleApiPermission()) {
    return 'unavailable'
  }

  const connected = await consoleAccountConnection()

  return connected === null ? 'unavailable' : connected.account === null ? 'permission' : 'ready'
}

/**
 * Restores the cut values of that run with the user's Google account. This is the entry point export calls. If it
 * cannot (not the values of documents, no account), it returns the results unchanged with the reason. Does not throw.
 *
 * INFO: `run.database` belongs to a run that the caller looked up by the database read from the URL
 * (`latestPipelineRun(databasePrefix)` in useApp.tsx).
 */
export async function restoreCutValues(
  run: PipelineRun,
  results: PipelineResult[],
  signal?: AbortSignal,
): Promise<CutRestore & { outcome: CutRestoreOutcome }> {
  const untouched = (outcome: CutRestoreOutcome) => ({
    results,
    cutValues: cutValuesOf(results),
    restored: 0,
    reads: 0,
    failed: outcome === 'failed',
    outcome,
  })
  const stored = run.storedFields ?? null
  const target = targetOfDatabasePrefix(run.database)

  if (stored === null || target === null || cutDocumentCount(run, results) === 0) {
    return untouched('not_documents')
  }

  const account = (await consoleAccountConnection())?.account ?? null

  if (account === null) {
    return untouched('no_account')
  }

  try {
    const restore = await restoreCutResults({
      results,
      database: run.database,
      stored,
      read: originalReaderOf(account, target),
      ...(signal ? { signal } : {}),
    })

    return { ...restore, outcome: restore.failed ? 'failed' : restore.cutValues > 0 ? 'partial' : 'restored' }
  } catch (e) {
    console.log(e)

    return untouched('failed')
  }
}

/** `firestoreRead` of the background: one document of that database, with that account. */
function originalReaderOf(account: string, target: FirestoreTarget): OriginalRead {
  return async (path) =>
    (await requestGoogleApi('firestoreRead', { account, target, request: { op: 'getDocument', path } })).result
}

/**
 * The account to read with: **the account signed in to the console**, only when it is in the background's connection
 * list with the `firestore` scope (the same rule as `writeAccountOf` in edit/googleWrite.ts). If the list was read but
 * does not have that account in that form, `account` is null. If the list could not be read, the feature is not
 * available in this build, or the console's account is unknown, the whole value is null. It opens no window and does
 * not call Google.
 */
async function consoleAccountConnection(): Promise<{ account: string | null } | null> {
  const consoleAccount = readAccountUserId()

  if (consoleAccount === null) {
    return null
  }

  try {
    const status: unknown = await requestGoogleApi('googleConnections', {})
    const connections: unknown = isObject(status) && status.available === true ? status.connections : null

    if (!Array.isArray(connections)) {
      return null
    }

    for (const connection of connections) {
      if (
        isObject(connection) &&
        typeof connection.account === 'string' &&
        connection.account.toLowerCase() === consoleAccount &&
        Array.isArray(connection.scopes) &&
        connection.scopes.includes('firestore')
      ) {
        return { account: connection.account }
      }
    }

    return { account: null }
  } catch (e) {
    console.log(e)
  }

  return null
}

/**
 * Whether this is the marker of an unsent array or map: a map whose only key is `__unknown__` with a string value
 * (`UNSENT_VALUE_KEY` in pipelineCells.ts).
 */
function isUnsent(value: ValueObj): boolean {
  const fields: unknown = value.mapValue?.fields

  if (!isObject(fields)) {
    return false
  }

  const keys = Object.keys(fields)

  return keys.length === 1 && keys[0] === UNSENT_VALUE_KEY && typeof fields[UNSENT_VALUE_KEY]?.stringValue === 'string'
}

/**
 * Whether `cut` is a truncated form of the text `whole`: it ends with `...`, the part before that is the beginning of
 * `whole`, and `whole` is longer.
 *
 * The console cuts by UTF-16 units (measured: 500 units). If the cut falls **inside the surrogate pair** of a character
 * such as an emoji, the remaining first half is replaced by `?` (measured: 499 `a` + an emoji → 499 `a` + `?` + `...`).
 * In that case the comparison leaves out the last character, only when the original has the first half of a pair at
 * that place.
 */
function isCutString(cut: string, whole: string): boolean {
  if (cut === whole || !cut.endsWith(CUT_MARK)) {
    return false
  }

  const head = cut.slice(0, -CUT_MARK.length)

  if (whole.length <= head.length) {
    return false
  }

  if (whole.startsWith(head)) {
    return true
  }

  const last = whole.charCodeAt(head.length - 1)

  return head.endsWith('?') && last >= 0xd800 && last <= 0xdbff && whole.startsWith(head.slice(0, -1))
}

/**
 * Whether `cut` is a truncated form of the bytes `whole` (both base64). The text length cannot tell: 500 and 501 bytes
 * are both 668 characters.
 */
function isCutBytes(cut: string, whole: string): boolean {
  if (cut === whole) {
    return false
  }

  try {
    const cutBytes = atob(cut)
    const wholeBytes = atob(whole)

    return wholeBytes.length > cutBytes.length && wholeBytes.startsWith(cutBytes)
  } catch {
    return false
  }
}

/**
 * The number of dimensions of a vector. REST carries a vector as the map `{"__type__": "__vector__", "value": [...]}`.
 * null if it is not a vector.
 */
function vectorSizeOf(value: ValueObj): number | null {
  const fields: unknown = value.mapValue?.fields

  if (!isObject(fields) || fields.__type__?.stringValue !== '__vector__' || !isObject(fields.value?.arrayValue)) {
    return null
  }

  const values: unknown = fields.value.arrayValue.values

  return Array.isArray(values) ? values.length : 0
}

const INSTANT_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/

/**
 * Whether two time texts are the same instant. Times that differ only in the number of decimals (`.12Z` and `.120000Z`)
 * are the same. If the shape does not match, they are compared as text.
 */
function isSameInstant(a: string, b: string): boolean {
  const left = INSTANT_PATTERN.exec(a)
  const right = INSTANT_PATTERN.exec(b)

  if (!left || !right) {
    return a === b
  }

  return left[1] === right[1] && (left[2] ?? '').padEnd(9, '0') === (right[2] ?? '').padEnd(9, '0')
}

function isObject(value: unknown): value is { [key: string]: any } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
