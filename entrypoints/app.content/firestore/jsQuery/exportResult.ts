import type { Dispatch, MutableRefObject, SetStateAction } from 'react'

import { licenseProps, requestTrack } from '../../../../utils'
import type { GatedLicense } from '../../../../utils'
import {
  appliedCsvDelimiter,
  appliedDocumentTimes,
  appliedJsonLayout,
  appliedValueFormats,
  exportFileFormat,
  valueFormatProps,
} from '../../../../utils/exportOptions'
import type { ExportOptions } from '../../../../utils/exportOptions'
import { getMessages } from '../../../../utils/i18n/current'
import { langProps } from '../../i18n'
import { alertFailure } from '../../reportFailure'
import { showExportNewsToast } from '../../newsToast'
import { readAccountUserId } from '../identity'
import { withAllColumns } from '../pipelineEntity'
import { csvOptionsFor, exportEntities, failJsonMapKey, shouldStreamToFile } from '../useApp'
import type { ExportProgress } from '../useApp'
import {
  createEntityFileWriter,
  EXPORT_FILE_TYPES,
  ExportCanceled,
  JsonMapKeyError,
  judgeExportIntegrity,
  openFileSink,
  withDocumentPath,
  withDocumentTimes,
} from '../util'
import type { EntityFileOptions, FileSink } from '../util'
import { DOCUMENT_ID_COLUMN, jsColumns, jsEntity } from './rows'
import type { JsResultRows } from './rows'

// Export of a script result (2026-12-16, stage 3): `[Export ⋮]` appears on a table result. The table shows up to 1,000
// rows; the export has everything.
// It uses the same file settings, save dialog, progress, cancel and events as the export of an editor result
// (`exportPipelineResult` in useApp.tsx), and only **where the rows come from** differs: all the values returned by the
// code (rows.ts). There is no path that scrapes the text on the screen (basic), because the table draws only the first
// 1,000 rows.
//
// - Value formats and document time columns are applied only when this project has every feature (Pro, or the active
//   project; the same filter as the other exports).
// - **Type-preserving JSON is not applied**: the values went through the SDK and became JS values, so integers and
//   doubles (`1.0`) cannot be told apart (see the header comment of rows.ts). Even with the setting on it is plain
//   JSON, and the tag does not appear in the menu.
// - `Document Path` is added only to document rows (object rows have no `Document ID`).
// - The event is `export` with `screen: 'firestore_script'`. It does not carry the text of the code or collection
//   names.

/**
 * How much is handed to the file at a time. Progress moves in this unit, and cancel is checked at this boundary too
 * (same as the editor result).
 */
const CHUNK_ROWS = 1_000
/** Number of sample rows used to estimate whether to write as a stream. */
const SAMPLE_ROWS = 50
/**
 * Documents of several collections: `Document ID` is the full path with a leading slash, so the collection group rules
 * fit (same as `PIPELINE_PATH_SCOPE` in useApp.tsx).
 */
const MIXED_PATH_SCOPE = { scopeType: 'collection_group', collectionPath: '' }

/** Integer-shaped names: a JS object puts such keys first, whatever order they were added in. */
const INDEX_KEY = /^(?:0|[1-9]\d*)$/

/**
 * A row that yields its keys in column order. With a field named something like `2024`, a plain object cannot have
 * `Document ID` as the first column. Keys that are not columns (the path and time columns) come after `Document ID`.
 */
function inColumnOrder(
  entity: { [key: string]: unknown },
  columns: string[],
  isDocuments: boolean,
): { [key: string]: unknown } {
  const known = new Set(columns)
  const extra = Object.keys(entity).filter((key) => !known.has(key))
  const head = isDocuments ? 1 : 0
  const keys = [...columns.slice(0, head), ...extra, ...columns.slice(head)].filter((key) => Object.hasOwn(entity, key))

  return new Proxy(entity, { ownKeys: () => keys })
}

export async function exportJsResult({
  format,
  rows,
  license,
  full,
  options,
  abortRef,
  setIsExporting,
  setProgress,
}: {
  format: 'csv' | 'json'
  rows: JsResultRows
  license: GatedLicense | null
  /**
   * Whether this project has every feature (Pro, or the active project). Decides on value formats and document time
   * columns.
   */
  full: boolean
  options: ExportOptions
  abortRef: MutableRefObject<AbortController | null>
  setIsExporting: Dispatch<SetStateAction<boolean>>
  setProgress: Dispatch<SetStateAction<ExportProgress | null>>
}): Promise<void> {
  const plan: 'basic' | 'advanced' = full ? 'advanced' : 'basic'
  const csvOptions = csvOptionsFor(format, options)
  const fileFormat = exportFileFormat(format, options)
  const accountEmail = readAccountUserId()
  const startTime = Date.now()
  const valueFormats = appliedValueFormats(options, { plan })
  const hasDocumentPath = options.documentPath
  const hasDocumentTimes = appliedDocumentTimes(options, { plan })
  const pathScope =
    rows.collection === null ? MIXED_PATH_SCOPE : { scopeType: 'collection', collectionPath: `/${rows.collection}` }
  const fileOptions: EntityFileOptions = { ...csvOptions, mapKey: DOCUMENT_ID_COLUMN }
  // Empty rows between documents (nulls mixed into the array) have no ID, so there is no place for them in a file that
  // uses the ID as the key.
  const results =
    rows.isDocuments && fileFormat === 'json-map' ? rows.results.filter(({ name }) => name !== null) : rows.results
  const total = results.length
  const columns = jsColumns(rows)
  const isReordered = columns.some((column) => INDEX_KEY.test(column))

  let sink: FileSink | null = null

  const trackExport = (outcome: { [key: string]: unknown }) => {
    requestTrack(
      'export',
      {
        plan,
        screen: 'firestore_script',
        format,
        ...licenseProps(license),
        isTrial: false,
        ...langProps(),
        stream: sink !== null,
        csv_flatten: csvOptions.flatten,
        json_layout: appliedJsonLayout(format, options),
        csv_delimiter: appliedCsvDelimiter(format, options),
        document_path: hasDocumentPath,
        document_times: hasDocumentTimes,
        ...valueFormatProps(options, { plan }),
        json_types: false,
        duration: (Date.now() - startTime) / 1000,
        ...outcome,
      },
      accountEmail,
    ).catch((e) => console.log(e))
  }

  // Writing as a stream (the same threshold as the editor result). **This is the first await**: the save dialog needs
  // the user activation of the moment of the click.
  if (shouldStreamToFile(total, () => results.slice(0, SAMPLE_ROWS).map((result) => jsEntity(result, rows)))) {
    try {
      sink = await openFileSink({
        suggestedName: `firexport_${Date.now()}${EXPORT_FILE_TYPES[fileFormat].extension}`,
        ...EXPORT_FILE_TYPES[fileFormat],
      })
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        trackExport({ success: false, failure_reason: 'canceled' })
        return
      }

      console.log(e)
    }
  }

  const controller = new AbortController()
  abortRef.current = controller

  setIsExporting(true)
  setProgress({ rows: 0, pages: 0, expected: total, streaming: sink !== null, canceling: false })

  try {
    const writer = sink ? createEntityFileWriter(sink, fileFormat, fileOptions, controller.signal) : null
    const entities: Array<{ [key: string]: unknown }> = []
    // Whether the columns were **actually** added (`document_path` and `document_times` of the event): object rows have
    // neither a `Document ID` nor times.
    let isDocumentPathApplied = false
    let isDocumentTimesApplied = false
    let count = 0

    for (let start = 0; start < total; start += CHUNK_ROWS) {
      if (controller.signal.aborted) {
        throw new ExportCanceled()
      }

      const page = results.slice(start, start + CHUNK_ROWS).map((result) => {
        const entity = jsEntity(result, rows, valueFormats)
        // The time columns are added **after** the columns are aligned, because that function keeps only the columns of
        // the result. The order is Document ID, path, the two times, fields (same as the editor result).
        const complete = format === 'csv' ? withAllColumns(entity, columns) : entity
        // Even if the code made a key called `Document ID` in an object row, it is not a document.
        const withTimes =
          hasDocumentTimes && rows.isDocuments
            ? withDocumentTimes(complete, result.times, valueFormats.timestamp)
            : complete
        const withPath = hasDocumentPath && rows.isDocuments ? withDocumentPath(withTimes, pathScope) : withTimes

        isDocumentTimesApplied ||= withTimes !== complete
        isDocumentPathApplied ||= withPath !== withTimes

        return isReordered ? inColumnOrder(withPath, columns, rows.isDocuments) : withPath
      })

      count += page.length
      setProgress((previous) => (previous ? { ...previous, rows: count, pages: previous.pages + 1 } : previous))

      if (writer) {
        await writer.writePage(page)
      } else {
        entities.push(...page)
      }

      // Yields to the event loop once per chunk so that both the progress and the cancel button keep working.
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    if (writer) {
      await writer.finish()
    } else {
      exportEntities(
        fileFormat,
        entities,
        `firexport_${Date.now()}${EXPORT_FILE_TYPES[fileFormat].extension}`,
        fileOptions,
      )
    }

    trackExport({
      success: true,
      count_table: count,
      count_expected: total,
      count_missing: 0,
      document_path: isDocumentPathApplied,
      document_times: isDocumentTimesApplied,
      integrity: judgeExportIntegrity({ expected: total, missing: 0, noCache: 0, partial: 0 }),
      duration: (Date.now() - startTime) / 1000,
    })
    // The export is done: if there is unread news, one line is shown (newsToast.tsx).
    showExportNewsToast()
  } catch (e) {
    await abortSink(sink)

    if (e instanceof ExportCanceled) {
      trackExport({ success: false, failure_reason: 'canceled' })
      return
    }

    if (e instanceof JsonMapKeyError) {
      failJsonMapKey(e, trackExport)
      return
    }

    console.log(e)
    alertFailure(getMessages().alert.failed, 'Firestore, script', 'Export', e)

    trackExport({
      success: false,
      failure_reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
    })
  } finally {
    abortRef.current = null
    setProgress(null)
    setIsExporting(false)
  }
}

/** Discards the file being written. If discarding throws, it must not hide the original failure. */
async function abortSink(sink: FileSink | null): Promise<void> {
  try {
    await sink?.abort()
  } catch (e) {
    console.log(e)
  }
}
