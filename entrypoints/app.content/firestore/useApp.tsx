import {
  streamQueryResult,
  exportToCsv,
  exportToJson,
  exportToJsonLines,
  exportToJsonMap,
  exportToYaml,
  exportErrorTxt,
  EXPORT_FILE_TYPES,
  readQueryResultCount,
  judgeExportIntegrity,
  readDatabasePrefix,
  normalizeCollectionPath,
  countCachedInScope,
  createScrapeTrace,
  createEntityFileWriter,
  canStreamToFile,
  openFileSink,
  scrapTable,
  sampleIntegrity,
  ExportCanceled,
  JsonMapKeyError,
  PageJumped,
  PageTranslated,
  isPageTranslated,
  MONGO_ID_COLUMN,
  withDocumentPath,
  withDocumentTimes,
  scrapPipelineTable,
  readPipelineTableIsMongo,
  documentPathOfKey,
  exportToTextFile,
} from './util'
import type { EntityFileOptions, ExportFileFormat, FileSink } from './util'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { ExportNoticeSummary } from '../ui/ExportNotice'
import { createAdvancedDiffTally } from './advancedDiff'
import type { AdvancedDiffTally } from './advancedDiff'
import { readUserHiddenFields } from './columnSelection'
import { createRowMerger, hiddenFieldNames, withoutFields } from './merge'
import { readAccountUserId } from './identity'
import { getMessages } from '../../../utils/i18n/current'
import { langProps } from '../i18n'
import { latestPipelineRun } from './pipeline'
import type { PipelineResult, PipelineRun } from './pipeline'
import { pipelineColumns, pipelineEntity, withAllColumns } from './pipelineEntity'
import { cutDocumentCount, cutRestoreAccess, restoreCutValues } from './pipelineOriginals'
import type { CutRestoreOutcome } from './pipelineOriginals'
import type { CutAnswer, CutPrompt } from './CutValuesDialog'
import { useCutOriginals } from './useCutOriginals'
import { writeCutValueOptions } from '../../../utils/cutValueOptions'
import type { CutOriginals } from '../../../utils/cutValueOptions'
import { documentById as cache, pruneDocumentById } from './store'
import type { Value } from './store'
import { restDocument, restDocumentMapKey, typedJsonErrorText } from './typedJson'
import {
  appliedCsvDelimiter,
  appliedDocumentTimes,
  appliedJsonLayout,
  appliedJsonTypes,
  appliedValueFormats,
  CSV_DELIMITER_CHARS,
  DEFAULT_VALUE_FORMATS,
  exportFileFormat,
  NO_VALUE_FORMAT_PROPS,
  valueFormatProps,
} from '../../../utils/exportOptions'
import type { ExportOptions } from '../../../utils/exportOptions'
import { maskQueryText, parseQuery } from '../../../utils/consoleQuery'
import type { GatedLicense } from '../../../utils'
import { liveLicense, useLicenseGate } from '../licenseGate'
import { allowInProject, hasAllFeatures } from '../plan/projectPlan'
import { useExportOptions } from '../ui/useExportOptions'
import { alertFailure } from '../reportFailure'
import { showExportNewsToast } from '../newsToast'

/**
 * The weight at which an export starts **streaming to the file** (2026-11-28): the number of characters in the file,
 * estimated from the rows drawn in the table right now (`estimateExportSize`). Below it everything is exactly as
 * before: one Blob built in one go and downloaded without a save dialog. The query builder, the Enterprise editor and
 * the export of Authentication users share this threshold.
 *
 * **Before that it was 10,000 rows.** That 10,000 was not chosen by measuring memory, and it had a cost: a light file
 * just over 10,000 rows took a long time because it went through the save dialog. And a row count cannot measure
 * weight: at 50KB per row, even 10,000 rows is several GB.
 *
 * The number comes from measuring the heap of the Blob path (2026-11-28, Node 24, `entitiesToCsv` of this path, four
 * shapes with 2, 6, 15 and 40 columns): the peak fit `7.6 × cell characters + 565 × rows` bytes within ±10%. The cell
 * characters are `column name + value + SIZE_CELL_OVERHEAD` for each cell, and once `SIZE_ROW_OVERHEAD` (565 ÷ 7.6) is
 * added for each row, the peak is about 7.6 times the estimate. This threshold caps that peak at **about 190MB**: about
 * 33,000 rows with 15 columns and about 680 characters per row, about 180,000 rows with 2 columns, about 5,000 rows
 * with 40 columns and 4.5KB per row. Two-byte characters such as Korean are heavier, because their text takes twice the
 * heap (not measured). The result the console itself holds and the cache (store.ts) are the same whichever path is
 * taken.
 */
export const STREAM_SIZE_THRESHOLD = 25_000_000

/**
 * Characters added to the estimate for each cell: the share of the quotes, `: `, indentation and comma (that is the
 * JSON share. CSV is shorter, so the estimate errs on the heavy side).
 */
const SIZE_CELL_OVERHEAD = 8

/**
 * Characters added to the estimate for each row: the heap of the row object and the cell array converted into
 * characters (the 565 ÷ 7.6 in the header comment of `STREAM_SIZE_THRESHOLD`).
 */
const SIZE_ROW_OVERHEAD = 74

/**
 * The threshold when the weight cannot be estimated (the table could not be read). It is the rule from before
 * 2026-11-28, unchanged.
 */
export const STREAM_ROW_THRESHOLD = 10_000

type SampleRow = { [key: string]: unknown }

/**
 * Whether to stream. Decided **before** the save dialog opens, **synchronously** (the dialog has to be the first await
 * of the click handler).
 *
 * `totalRows` is the number of rows that will go into the file (the paginator label, or the result count of the
 * advanced editor). When it is null, nothing is streamed (as before). `readSample` gives the rows drawn in the table
 * right now, in the same shape as the rows the export writes to the file. If it throws or returns an empty list, the
 * weight could not be estimated, and only then is the old row-count threshold used. The estimate never blocks the
 * export.
 */
export function shouldStreamToFile(totalRows: number | null, readSample: () => readonly SampleRow[]): boolean {
  if (totalRows === null || totalRows <= 0 || !canStreamToFile()) {
    return false
  }

  const size = estimateExportSize(totalRows, readSample)

  return size === null ? totalRows > STREAM_ROW_THRESHOLD : size > STREAM_SIZE_THRESHOLD
}

/**
 * An estimate of the file's weight (the characters described in the header comment of `STREAM_SIZE_THRESHOLD`): the
 * average of the sample rows × the total number of rows. null when the sample cannot be read.
 *
 * The sample is one page, so the estimate is off by as much as that page is lighter or heavier than the others. Cells
 * that advanced fills from the cache (fields the console did not draw) are not in the sample, so the estimate is
 * lighter by that much.
 */
export function estimateExportSize(totalRows: number, readSample: () => readonly SampleRow[]): number | null {
  let sample: readonly SampleRow[]

  try {
    sample = readSample()
  } catch (e) {
    console.log(e)
    return null
  }

  if (sample.length === 0) {
    return null
  }

  let chars = 0

  for (const row of sample) {
    chars += SIZE_ROW_OVERHEAD

    for (const [key, value] of Object.entries(row)) {
      chars += key.length + cellLength(value) + SIZE_CELL_OVERHEAD
    }
  }

  return Math.round((chars / sample.length) * totalRows)
}

/**
 * The number of characters in one cell. A scraped cell is text, but the rows of advanced hold the values as they are.
 */
function cellLength(value: unknown): number {
  if (typeof value === 'string') {
    return value.length
  }

  if (value === null || value === undefined) {
    return 0
  }

  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)?.length ?? 0
    } catch {
      return 0
    }
  }

  return String(value).length
}

/** What the overlay draws while an export runs (ui/ExportProgress.tsx). */
export type ExportProgress = {
  /** Rows scraped so far. */
  rows: number
  /** Pages scraped so far. */
  pages: number
  /**
   * The total number of rows according to the paginator label. null when it cannot be read, and then the card draws no
   * denominator.
   */
  expected: number | null
  /** Whether the export is being streamed to a file. */
  streaming: boolean
  /**
   * Whether cancel was pressed. It can take one more page before the export really stops, and the card says so in the
   * meantime.
   */
  canceling: boolean
}

/**
 * Which screen the Export button is attached to (2026-09-24). `query-builder` is the query builder of the Standard
 * edition (`?view=query-view`). `pipeline` is the query editor of the Enterprise edition: `?view=editor-view` in Native
 * mode and the data tab in MongoDB compatibility mode. The two receive their results in different ways. The gate
 * (checkAndRender.tsx) decides and App passes it on.
 */
export type ExportSurface = 'query-builder' | 'pipeline'

export function useFirestoreApp(surface: ExportSurface = 'query-builder') {
  const [licenseState, setLicense] = useState<GatedLicense | null | undefined>()

  useEffect(() => {
    ;(async () => {
      const license = await requestGetLicense()
      setLicense(license)

      const validatedLicense = await requestGetValidatedLicense()
      setLicense(validatedLicense)
    })()
  }, [])

  // INFO: 5-pass pack (2026-10-07): drops to Basic at `endsAt`, and reads the license again when it was changed in the
  // popup (licenseGate.ts).
  useLicenseGate(licenseState, setLicense)

  // INFO: Export settings (utils/exportOptions.ts): read them, listen for what the toolbar popup saves, and let Save in
  // the settings dialog write them (ui/useExportOptions.ts). Until they are read, everything is off. They are not read
  // when Export is pressed because of the first-await rule in onExport below.
  const { options, saveOptions } = useExportOptions()

  // INFO: The cut value setting (utils/cutValueOptions.ts) and its dialog (CutValuesDialog.tsx, 2026-12-14): when an
  // editor result has cut values, the export opens the dialog and waits for the answer before it writes the file
  // (`decideCutRestore` in exportPipelineResult below). Like the export settings, this setting is not read at the
  // moment of the press; the value being listened to is used.
  const cutOriginals = useCutOriginals()
  const [cutPrompt, setCutPrompt] = useState<CutPrompt | null>(null)
  const cutSerialRef = useRef(0)
  const isAskingCutRef = useRef(false)

  const askCut = useCallback<AskCut>((ask) => {
    // Already open (Export was pressed twice in a row). The second press does nothing.
    if (isAskingCutRef.current) {
      return Promise.resolve(null)
    }

    isAskingCutRef.current = true
    cutSerialRef.current += 1

    const serial = cutSerialRef.current

    return new Promise<CutAnswer | null>((resolve) => {
      setCutPrompt({
        ...ask,
        serial,
        answer: (answer) => {
          isAskingCutRef.current = false
          setCutPrompt((current) => (current?.serial === serial ? null : current))
          resolve(answer)
        },
      })
    })
  }, [])

  const [isExporting, setIsExporting] = useState(false)

  // INFO: Progress while an export runs. null means nothing is running (the overlay is drawn by isExporting. The two
  // are not merged into one state because the overlay is a contract of the Tier 2 harness).
  const [progress, setProgress] = useState<ExportProgress | null>(null)

  // INFO: What the cancel button calls. The scrape looks at the signal only at page boundaries (streamQueryResult in
  // util.ts), so it does not stop the moment the button is pressed. The card covers that gap with 'Canceling…'.
  const abortRef = useRef<AbortController | null>(null)

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    setProgress((previous) => (previous ? { ...previous, canceling: true } : previous))
  }, [])

  // INFO: The cells in which the file of the last basic export differed from advanced (summarize in advancedDiff.ts).
  // The card (ui/ExportNotice.tsx) draws it. null when no cell differs, when the export is advanced, or when it failed.
  // A new export clears it first, so that the card of the previous file does not stay on top of the next one.
  const [exportDiff, setExportDiff] = useState<ExportNoticeSummary | null>(null)

  const onExport = useCallback(
    async ({ format, isTrial = false }: { format: 'csv' | 'json'; isTrial?: boolean }) => {
      if (licenseState === undefined) {
        return
      }

      // INFO: The active project (2026-12-13, plan/projectPlan.ts): when a free user presses Export in another project,
      // the pricing dialog opens and nothing is exported. This is synchronous (the save dialog below is the first
      // await).
      if (!allowInProject('export')) {
        return
      }

      // INFO: The license at the moment of the press, checked **before the first await, synchronously**
      // (licenseGate.ts). If the pass has just ended, this very export is already free, without waiting for the timer.
      // It is not asked for again because the save dialog below has to be the first await of this handler.
      const license = liveLicense(licenseState)

      if (license !== licenseState) {
        setLicense(license)
      }

      // INFO: Whether every feature is available in this project (2026-12-13): the user is Pro or this is the active
      // project. In the active project a free user gets the same file as Pro (original values), so the places that used
      // to branch on the plan look at this. Past the gate above it is always true; the basic path (the text on the
      // screen) is the free file from before that. The license only supplies `licensed` and `license_id` of the events.
      const full = license !== null || hasAllFeatures()

      setExportDiff(null)

      // INFO: The Enterprise query editor receives its result in a different way, so it runs separately
      // (exportPipelineResult below). The paths split here, and not a line of the query builder path below changed.
      // trial is an unreachable branch, so it is not passed on.
      if (surface === 'pipeline') {
        await exportPipelineResult({
          format,
          license,
          full,
          options,
          cutOriginals,
          askCut,
          abortRef,
          setIsExporting,
          setProgress,
          setExportDiff,
        })
        return
      }

      // INFO: The analytics property `plan`: which file was produced (since 2026-12-13 this follows `full`, not the
      // license). The trial branch is unreachable, so it is not among the values (the values sent are in
      // docs/analytics.md). It is not put in the file name (2026-12-15: there is no distinction any more).
      const plan: 'basic' | 'advanced' = full ? 'advanced' : 'basic'

      // INFO: The URL is read before the scrape, so that it is also included in the event when there are no rows or the
      // scrape threw. Paginator clicks do not change the search params, so the order does not change the value.
      const url = new URL(location.href)

      const query = url.searchParams.get('query') ?? ''
      const scopeType = url.searchParams.get('scopeType') ?? 'collection'
      const scopeName = url.searchParams.get('scopeName') ?? '/'

      // INFO: The COUNT aggregation (a `COU` clause in the query, 2026-10-22). The console draws its result as a table
      // without a `Document ID` column. It is a number, not documents, so there is nothing to compare with the cache.
      // The merger does not count that row as a miss (merge.ts), and type-preserving JSON is not applied either (it is
      // not a REST Document). When the grammar is unknown, parseQuery returns null and the row stays a miss (`no_id`)
      // as before: an unknown shape is not guessed to be an aggregation.
      const isCountQuery = parseQuery(query)?.some((clause) => clause.kind === 'count') ?? false
      // INFO: The event gets the query without its filter values (2026-12-23). `query_unread: true` means a grammar we do
      // not know: only the part read up to there is sent.
      const maskedQuery = maskQueryText(query)

      // INFO: The options at the moment of the press. Flattening and the delimiter only matter for CSV: JSON already
      // keeps the structure. The JSON format (array, JSON Lines) only matters for JSON, and it changes the file format
      // (extension). `format` goes into the event exactly as the menu item that was pressed.
      const csvOptions = csvOptionsFor(format, options)
      // INFO: Type-preserving JSON (2026-10-14): a row is the cached document as is (a REST Document). Like the value
      // formats it is **advanced only** (basic gets the old JSON). The three options below (path column, value formats,
      // time columns) are not applied to that file: the document already holds `name`, the wire text and both times
      // (appliedJsonTypes in utils/exportOptions.ts). A COUNT result is the old JSON, because there is no document to
      // put in it (isCountQuery above). That is why json_types in the event is false too.
      const jsonTypes = !isCountQuery && appliedJsonTypes(format, options, { plan })
      const hasDocumentPath = options.documentPath && !jsonTypes
      const fileFormat = exportFileFormat(format, options)
      // INFO: Value formats of the cells (2026-10-10), already filtered by plan: advanced only, basic gets the defaults
      // (appliedValueFormats in utils/exportOptions.ts). They are applied to the same rows whether the file is CSV or
      // JSON.
      const valueFormats = jsonTypes ? DEFAULT_VALUE_FORMATS : appliedValueFormats(options, { plan })
      // INFO: The document time columns (same day). Filtered the same way as the value formats: advanced only. The
      // merge attaches them (it knows the cache key of the row).
      const hasDocumentTimes = !jsonTypes && appliedDocumentTimes(options, { plan })
      // INFO: Fields the user turned off in the console's column picker (firestore/columnSelection.ts). Read **once at
      // the moment of the press** and applied to every page: the console drops the selection when the page changes, and
      // the scrape below changes pages. When it is unknown (rows without a cache) the list is empty and everything is
      // exported as before. This is synchronous: the save dialog is the first await.
      const userHiddenFields = readUserHiddenFields(cache) ?? []
      const excludedFields: ReadonlySet<string> = new Set(userHiddenFields)

      // INFO: The email of the console account. null when it cannot be read. It is not an identity but the
      // `account_email` property: the background attaches the distinct_id from the installation UUID. It is declared
      // outside the try because the events of the failure paths have to carry the same value.
      let accountEmail: string | null = null

      const startTime = Date.now()

      let sink: FileSink | null = null

      // INFO: The three paths (success, no rows, thrown) send a single `export` event. With two names, successes and
      // failure reasons would be split over two events (before 2026-09-13 a failure was an `error` event). Success is
      // `success: true`; failure is `success: false` with a `failure_reason`. outcome comes last, so the success path
      // overrides duration with the time at which the file was written. It is not awaited: instrumentation does not
      // block the export.
      const trackExport = (outcome: { [key: string]: any }) => {
        requestTrack(
          'export',
          {
            plan,
            screen: 'firestore',
            format,
            query: maskedQuery.query,
            ...(maskedQuery.unread ? { query_unread: true } : {}),
            scopeType,
            scopeName,
            ...licenseProps(license),
            isTrial,
            ...langProps(),
            // INFO: Whether the export was streamed to a file. true only for the path that opened the save dialog.
            // false although the threshold was passed means that the browser has no File System Access (Firefox) or
            // that the dialog failed.
            stream: sink !== null,
            // INFO: Export settings (utils/exportOptions.ts, 2026-09-23). This is **what was really applied to this
            // file**: exporting JSON with flattening turned on gives false. Values are not included.
            csv_flatten: csvOptions.flatten,
            // INFO: The JSON shape applied to this file (2026-10-08, `'array' | 'lines'`). null for CSV, the same rule
            // as csv_flatten.
            json_layout: appliedJsonLayout(format, options),
            // INFO: The CSV delimiter applied to this file (`'comma' | 'semicolon'`). null for JSON, the same rule as
            // json_layout.
            csv_delimiter: appliedCsvDelimiter(format, options),
            document_path: hasDocumentPath,
            // INFO: Whether the document time columns were attached. false on basic even when the setting is on. Like
            // document_path this is per setting (rows that missed the cache do not get the times).
            document_times: hasDocumentTimes,
            // INFO: The two value formats applied to this file. null when they are not applied (basic, type-preserving
            // JSON).
            ...(jsonTypes ? NO_VALUE_FORMAT_PROPS : valueFormatProps(options, { plan })),
            // INFO: Whether this file is type-preserving JSON. Like csv_flatten this is what was applied (false for
            // CSV). The number of documents in that file is count_table − count_noCache.
            json_types: jsonTypes,
            duration: (Date.now() - startTime) / 1000,
            ...outcome,
          },
          accountEmail,
        ).catch((e) => console.log(e))
      }

      // INFO: Checked before the save dialog opens, so that the export does not stop after the user has picked a file.
      // If translation is turned on while it runs, the page walk throws (PageTranslated).
      if (isPageTranslated()) {
        failPageTranslated(trackExport)
        return
      }

      // INFO: The total number of rows is read once **before the scrape**. It is the denominator of the progress and
      // the basis for deciding whether to stream. The integrity check below reads it again after the scrape, as before:
      // that check asks 'is the number scraped equal to the label', so it has to look at the label of the same moment.
      const expected = readQueryResultCount()

      // INFO: Whether to stream is decided by the weight estimated from that row count and the rows of the current page
      // (shouldStreamToFile). The sample comes from the very function the page walk scrapes with.
      if (!isTrial && shouldStreamToFile(expected, scrapTable)) {
        try {
          // INFO: **This is the first await of this handler.** The save dialog of File System Access requires transient
          // user activation, and by the time the whole table has been scraped it has expired.
          sink = await openFileSink({
            suggestedName: `firexport_${Date.now()}${EXPORT_FILE_TYPES[fileFormat].extension}`,
            ...EXPORT_FILE_TYPES[fileFormat],
          })
        } catch (e) {
          // INFO: Tells closing the dialog from failing to open it. Closing it is the user canceling, so the export
          // ends here. Failing to open it (a permissions policy, for example) falls through to the old path (one Blob
          // in one go): giving the file at the cost of memory is better than giving none.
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
      setProgress({ rows: 0, pages: 0, expected, streaming: sink !== null, canceling: false })

      try {
        accountEmail = readAccountUserId()

        // INFO: The scrape record that is not put in the row objects (the raw text of the ID cells, the label and the
        // row count per page). The samples that tell the reason when integrity is not ok come from here.
        const trace = createScrapeTrace()

        const collectionPath = normalizeCollectionPath(scopeName)

        // INFO: The cache key is document.name exactly as on the wire, so it includes the project/database prefix. The
        // reading side builds that prefix from the URL. When it cannot, it is null and no row matches the cache.
        const databasePrefix = readDatabasePrefix(url)

        // INFO: The cache no longer empties itself: emptying it in the middle of a stream was the cause of cache_miss
        // (the header comment of store.ts). Entries of other databases are dropped only here, at export time.
        if (databasePrefix !== null) {
          pruneDocumentById(databasePrefix)
        }

        // INFO: The merge applies the value formats to the rows of advanced: it is the only place that knows the types
        // of the cached timestamp, reference and geopoint values (merge.ts).
        const merger = createRowMerger({
          cache,
          databasePrefix,
          scopeType,
          collectionPath,
          formats: valueFormats,
          hasDocumentTimes,
          excludedFields,
          aggregate: isCountQuery,
        })
        // INFO: A map of type-preserving JSON reads its keys from the document name, not from a column of the row. They
        // are the same keys as in a map of the same documents exported without types (typedJson.ts).
        const fileOptions: EntityFileOptions = jsonTypes
          ? { ...csvOptions, mapKey: (entity) => restDocumentMapKey(entity, scopeType) }
          : csvOptions
        const writer = sink ? createEntityFileWriter(sink, fileFormat, fileOptions, controller.signal) : null
        const pathScope = { scopeType, collectionPath }
        // INFO: The number of documents really in the type-preserving JSON file. Rows without a cache entry are left
        // out (mergeTyped in merge.ts).
        let typedCount = 0

        // INFO: The streaming path does not collect rows; that is the reason it exists. So the place that writes the
        // file differs too: there the page callback below is the file, and only the non-stream path writes once at the
        // end.
        const rows: Array<{ [key: string]: any }> = []
        const entities: Array<{ [key: string]: any }> = []

        await streamQueryResult({
          trace,
          signal: controller.signal,
          // INFO: Columns hidden with the console's column picker are released before scraping: the file is the query
          // result, not the view state of the screen.
          releaseColumnSelection: true,
          onPage: async (pageRows, scraped) => {
            setProgress((previous) => (previous ? { ...previous, rows: scraped.rows, pages: scraped.pages } : previous))

            // INFO: Type-preserving JSON (advanced): the cached documents as they are. Matching and counters go through
            // the same body as merge below (merge.ts). Fields the user turned off are already removed there, and no
            // path column is attached (the document's `name` is the path).
            if (jsonTypes) {
              const documents = merger.mergeTyped(pageRows)
              typedCount += documents.length

              if (writer) {
                await writer.writePage(documents)
                return
              }

              entities.push(...documents)
              return
            }

            const merged = merger.merge(pageRows)

            // INFO: The basic file gets the rows that were **not overwritten**. The merge still runs, because the
            // counters and advanced_diff use its result (the same rule in the same place as the old code).
            //
            // trial is an unreachable branch. Its rule is still carried over as it was: the first 100 rows are the
            // overwritten ones, the rest are the originals. Now that this runs page by page, the split is made by the
            // position of this page's first row in the whole. **Being dead code is no reason to quietly produce
            // different values.**
            const firstIndex = merger.count - merged.length
            const planEntities = full
              ? merged
              : isTrial
                ? merged.map((row, index) => (firstIndex + index < 100 ? row : (pageRows[index] ?? row)))
                : pageRows

            // INFO: Fields the user turned off are removed from the file rows of every page (on both plans): on the
            // pages after a page change the console has redrawn the table, so the column is there.
            const keptEntities =
              excludedFields.size > 0
                ? planEntities.map((entity) => withoutFields(entity, excludedFields))
                : planEntities

            // INFO: The document path column is attached only to the file, **after** the merge is done: the merge, the
            // counters and advanced_diff look only at the console's columns. Attached earlier, it would be a column the
            // cached document does not have, and every row would be counted as partial.
            const pageEntities = hasDocumentPath
              ? keptEntities.map((entity) => withDocumentPath(entity, pathScope))
              : keptEntities

            if (writer) {
              await writer.writePage(pageEntities)
              return
            }

            rows.push(...pageRows)
            entities.push(...pageEntities)
          },
        })

        if (merger.count <= 0) {
          // INFO: If the export was streaming, what was written is thrown away. The empty file the dialog created
          // stays: it appeared on disk the moment the user chose its name, and we have no permission to delete it.
          await sink?.abort()

          alert(getMessages().alert.noData)
          trackExport({ success: false, failure_reason: 'no_rows' })
          return
        }

        // INFO: About `expectedCount` and `missingCount`, below the type-preserving JSON branch: they compare the total
        // number of rows according to the paginator with the number of rows really scraped. Without this check, the
        // file went out as usual even when the scrape skipped whole pages. The file looks plausible and there is no
        // error or notice, so the user could only find out by counting the rows.
        //
        // When the label cannot be read it is null and the check is off. Also, scrapTable drops rows whose cells are
        // all empty and a single row that has only 'Document ID', so even a normal export can be a few rows short. That
        // is why this is a warning and not a failure, and the file is always saved first.
        //
        // INFO: About the branch right below: type-preserving JSON without a single cached document: no empty file is
        // given. Either the extension attached after the query had run (this tab never saw that response) or the
        // database could not be read from the URL. Running the query again makes the console send the documents again.
        // A file being streamed is thrown away (as when there are no rows).
        if (jsonTypes && typedCount <= 0) {
          await sink?.abort()

          alert(getMessages().alert.typedNone)
          trackExport({ success: false, failure_reason: 'no_cache' })
          return
        }

        const expectedCount = readQueryResultCount()
        const missingCount = expectedCount === null ? 0 : expectedCount - merger.count

        const nowUnix = Date.now()

        if (writer) {
          await writer.finish()
        } else {
          exportEntities(
            fileFormat,
            entities,
            `firexport_${nowUnix}${EXPORT_FILE_TYPES[fileFormat].extension}`,
            fileOptions,
          )
        }

        // INFO: The list of documents that type-preserving JSON could not hold completely (those missing from the file
        // and those that may lack fields). The alert below says the same.
        const isTypedIncomplete = jsonTypes && (merger.noCacheIds.length > 0 || merger.partialIds.length > 0)

        if (isTypedIncomplete) {
          exportToTextFile(
            typedJsonErrorText({ missing: merger.noCacheIds, partial: merger.partialIds }),
            `firexport_error_${nowUnix}.txt`,
          )
        } else if (full && !jsonTypes && merger.noCacheIds.length > 0) {
          exportErrorTxt(merger.noCacheIds, `firexport_error_${nowUnix}.txt`)
        }

        const endTime = Date.now()

        // The rule for reading the seven counters below, as code. If a person has to look through them to notice,
        // nobody does: that is what happened to count_partial for 21 months, and to count_expected for every user
        // outside Korea.
        const integrity = judgeExportIntegrity({
          expected: expectedCount,
          missing: missingCount,
          noCache: merger.noCacheIds.length,
          partial: merger.partialIds.length,
          aggregate: merger.aggregateCount,
        })

        const scope = { databasePrefix, scopeType, collectionPath, scopeName }

        // INFO: A sample is included only when the verdict is not ok, taken from the row that caused the verdict (when
        // it is ok the object is empty and nothing is attached). It used to be always the first row, so when the
        // missing row was not the first one the sample could not point at the cause.
        const integritySample = sampleIntegrity({
          integrity,
          trace,
          cache,
          scope,
          misses: merger.misses,
          partials: merger.partials,
          matchedKeys: merger.matchedKeys,
        })

        // INFO: count_* are all **row counts**. Only count_cache is a number of documents, and normally it equals
        // count_table. Read them in this order, three absolute values and the two discrepancies between them:
        //
        //   count_expected ──count_missing──▸ count_table ◂──count_noCache── count_cache
        //   (what the console says exists)    (what we scraped)              (what the console received)
        //
        // It is normal when the three are equal and the two are 0. **That is not a sufficient condition**: when the
        // read key is off in a collection_group, the three stay equal while count_noCache alone covers every row.
        //
        // count_cache is the number of documents **under the current scope** (since 2026-09-08). The cache is no longer
        // emptied when the URL changes, so the size of the whole store has nothing to do with the collection on screen.
        //
        // The metrics go blind in two places. (1) When count_expected is null, count_missing is not computed and is set
        // to 0: that 0 means 'could not be measured', not 'nothing missing'. (2) Rows that missed the cache never enter
        // the classification loop above, so when count_noCache is large, count_partial and count_absentField are
        // undercounted by that much.
        //
        // count_partial and count_absentField share a condition (the cached document does not have the column) and are
        // told apart by whether the DOM cell is empty. Only partial is a sign of trouble; absentField means that the
        // collection is sparse, so any number is normal. One row can be both, so **the sum can exceed count_table.**
        //
        // The integrity_* samples are attached only when integrity is not ok (their shape is in sampleIntegrity in
        // util.ts). For cache_miss, integrity_causes breaks count_noCache down by cause.
        trackExport({
          success: true,
          count_table: merger.count,
          count_expected: expectedCount,
          count_missing: missingCount,
          count_cache: countCachedInScope(cache, scope),
          count_noCache: merger.noCacheIds.length,
          count_partial: merger.partialIds.length,
          count_absentField: merger.absentFieldIds.length,
          integrity,
          ...integritySample,
          ...merger.advancedDiff.toProps(),
          // INFO: The number of fields the console did not draw (their names are not included): on advanced those
          // filled from the cache, on basic those missing from the file (merge.ts). Only rows with a cached document
          // are counted, so many cache misses mean an undercount.
          hidden_fields: merger.hiddenFields.length,
          // INFO: The number of fields the user turned off in the console's column picker; they were removed from the
          // whole file. Their names are not included. 0 when unknown (rows without a cache).
          columns_hidden: userHiddenFields.length,
          duration: (endTime - startTime) / 1000,
        })
        // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing
        // does.
        showExportNewsToast()

        // INFO: This is after the file was written and the event sent. The card is only for basic files: an advanced
        // file already has those values, and trial is an unreachable branch.
        if (!full && !isTrial) {
          // INFO: Even when no cell differs, the card reports fields that are missing because the console did not draw
          // them (ui/ExportNotice.tsx).
          const summary = { ...merger.advancedDiff.summarize(), hiddenFields: merger.hiddenFields }
          setExportDiff(summary.cells > 0 || summary.hiddenFields.length > 0 ? summary : null)
        }

        // INFO: Shown after both the file and the error txt have been exported. This alert does not block the export.
        if (isTypedIncomplete) {
          alert(getMessages().alert.typedIncomplete(merger.noCacheIds.length, merger.partialIds.length, merger.count))
        }

        if (missingCount > 0 && expectedCount !== null) {
          alert(getMessages().alert.rowWarning(merger.count, expectedCount))
        }
      } catch (e) {
        await abortSink(sink)

        // INFO: Canceling is not treated like a failure. The user has just pressed the button, so there is no reason to
        // say it again in an alert, and in the event it stays `'canceled'`, apart from 'the console stalled'.
        if (e instanceof ExportCanceled) {
          trackExport({ success: false, failure_reason: 'canceled' })
          return
        }

        if (e instanceof JsonMapKeyError) {
          failJsonMapKey(e, trackExport)
          return
        }

        if (e instanceof PageJumped) {
          failPageJumped(e, trackExport)
          return
        }

        if (e instanceof PageTranslated) {
          failPageTranslated(trackExport)
          return
        }

        console.log(e)
        alertFailure(getMessages().alert.failed, 'Firestore, query builder', 'Export', e)

        trackExport({
          success: false,
          failure_reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
        })
      } finally {
        abortRef.current = null
        setProgress(null)
        setIsExporting(false)
      }
    },
    [cache, licenseState, options, surface, cutOriginals, askCut],
  )

  return {
    license: licenseState,
    setLicense,
    isExporting,
    progress,
    cancel,
    onExport,
    exportDiff,
    options,
    saveOptions,
    cutPrompt,
  }
}

/**
 * Opens the cut values dialog and waits for the answer (`askCut` of useFirestoreApp). null: it was already open, so it
 * was not opened again.
 */
type AskCut = (ask: Pick<CutPrompt, 'values' | 'documents' | 'access'>) => Promise<CutAnswer | null>

/**
 * What was decided about the cut values. With `restore` the originals are read before the file is written
 * (`restoreCutValues` in pipelineOriginals.ts); otherwise `outcome` is the reason. `prompt` is what the dialog said
 * first when it opened (whether there was permission), the event's `cut_prompt`. null when the dialog did not open.
 */
type CutDecision =
  | { restore: true; prompt: CutPrompt['access'] | null }
  | { restore: false; outcome: CutRestoreOutcome; prompt: CutPrompt['access'] | null }

/**
 * Decides whether to restore the cut values of an editor result to their originals (2026-12-14, see the header comment
 * of CutValuesDialog.tsx).
 *
 * - Results that cannot be restored (computed fields, MongoDB compatibility …) and tabs with no way to get the
 *   originals (this build, console account unknown) are not asked about: as before, the values are written cut and
 *   their number is reported at the end.
 * - When the setting is 'Never', the values are written as they are without asking. When it is 'Always' and there is
 *   permission, the originals are read without asking.
 * - Otherwise (the setting is 'Ask every time', or 'Always' without permission) the dialog opens and the user chooses.
 *   If 'Don’t show again' was turned on, the choice is written to the setting. That write is not awaited (the save
 *   dialog that follows relies on the press that just happened, and the export goes on even if the write fails).
 *
 * `canceled`: the user quit in the dialog. `duplicate`: the dialog is already open (the second of two presses in a row;
 * it does nothing).
 */
async function decideCutRestore({
  run,
  results,
  cutValues,
  originals,
  askCut,
}: {
  run: PipelineRun
  results: readonly PipelineResult[]
  cutValues: number
  originals: CutOriginals
  askCut: AskCut
}): Promise<CutDecision | { canceled: CutPrompt['access'] } | 'duplicate'> {
  const documents = cutDocumentCount(run, results)

  if (documents === 0) {
    return { restore: false, outcome: 'not_documents', prompt: null }
  }

  if (originals === 'never') {
    return { restore: false, outcome: 'off', prompt: null }
  }

  const access = await cutRestoreAccess()

  if (access === 'unavailable') {
    return { restore: false, outcome: 'no_account', prompt: null }
  }

  if (access === 'ready' && originals === 'always') {
    return { restore: true, prompt: null }
  }

  const answer = await askCut({ values: cutValues, documents, access })

  if (answer === null) {
    return 'duplicate'
  }

  if (answer.choice === 'cancel') {
    return { canceled: access }
  }

  if (answer.remember) {
    writeCutValueOptions({ originals: answer.choice === 'originals' ? 'always' : 'never' }).catch((e) => console.log(e))
  }

  return answer.choice === 'originals'
    ? { restore: true, prompt: access }
    : { restore: false, outcome: 'declined', prompt: access }
}

/**
 * The CSV options of one file: flattening and the delimiter. Both only matter for CSV, so for JSON they are the
 * defaults (flattening false becomes the event's `csv_flatten`). Shared by three screens (the query builder, the editor
 * and, since 2026-10-10, Authentication users in auth/useApp.tsx).
 */
export function csvOptionsFor(format: 'csv' | 'json', options: ExportOptions) {
  return format === 'csv'
    ? { flatten: options.flattenCsv, delimiter: CSV_DELIMITER_CHARS[options.csvDelimiter] }
    : { flatten: false }
}

/**
 * Writes one file on the path that does not stream. Shared by three screens (the query builder, the editor,
 * Authentication users). For a map whose key cannot be determined it throws without producing a file.
 */
export function exportEntities(
  fileFormat: ExportFileFormat,
  entities: Array<{ [key: string]: any }>,
  filename: string,
  options: EntityFileOptions,
) {
  if (fileFormat === 'csv') {
    exportToCsv(entities, filename, options)
  } else if (fileFormat === 'jsonl') {
    exportToJsonLines(entities, filename)
  } else if (fileFormat === 'json-map') {
    exportToJsonMap(entities, filename, options.mapKey)
  } else if (fileFormat === 'yaml') {
    exportToYaml(entities, filename)
  } else {
    exportToJson(entities, filename)
  }
}

/**
 * An export that produced no file because the key of a JSON map could not be determined (2026-10-08, JsonMapKeyError in
 * util.ts). Kept apart from a general failure: the console did not stall, the map shape just does not fit this result,
 * so the message says what to choose instead (another JSON format in the settings). The reason in the event is one of
 * two closed values.
 */
export function failJsonMapKey(e: JsonMapKeyError, trackExport: (outcome: { [key: string]: any }) => void) {
  const t = getMessages()

  alert(e.reason === 'missing' ? t.alert.mapKeyMissing : t.alert.mapKeyDuplicate)
  trackExport({ success: false, failure_reason: e.reason === 'missing' ? 'map_key_missing' : 'map_key_duplicate' })
}

/**
 * An export that produced no file because the console skipped a page or went back while pages were being turned
 * (2026-10-22, PageJumped in util.ts). Kept apart from a general failure ('fail to export'): the message says from
 * where to where it jumped, and the reason in the event is a single closed value. Shared by three screens (the query
 * builder, the editor, Authentication users).
 */
export function failPageJumped(e: PageJumped, trackExport: (outcome: { [key: string]: any }) => void) {
  alert(getMessages().alert.pageJumped(e.previousEnd, e.start))
  trackExport({ success: false, failure_reason: 'page_jumped' })
}

/**
 * An export that produced no file because the browser's translator had changed the page (2026-11-02, PageTranslated in
 * util.ts). Kept apart from a general failure: the console did not stall, and the user can fix it in one step, so the
 * message says what to turn off. The reason in the event is a single closed value. Shared by the three paths that
 * scrape a table (the query builder, the editor on basic, Authentication users).
 */
export function failPageTranslated(trackExport: (outcome: { [key: string]: any }) => void) {
  alert(getMessages().alert.pageTranslated)
  trackExport({ success: false, failure_reason: 'page_translated' })
}

/**
 * How much of an editor result is handed to the file at a time. Progress moves in this unit, and cancel is checked at
 * this boundary.
 */
const PIPELINE_CHUNK_ROWS = 1_000

/**
 * The scope for attaching the document path column to an editor result. The `Document ID` of an editor result is the
 * full path with a leading slash, the same as what the console draws (the same shape as a collection group result), so
 * the collection group rule fits as is.
 */
const PIPELINE_PATH_SCOPE = { scopeType: 'collection_group', collectionPath: '' }

/**
 * The export of the Enterprise query editor (2026-09-24). It uses the same event, file name, alerts and progress as the
 * query builder path; **only the source of the rows** differs:
 *
 * - **advanced is the whole response of the last run** (firestore/pipeline.ts). The table is not scraped: the response
 *   holds every result with its types, and when the response comes in chunks the console table draws only the last
 *   chunk (measured: 8 of 120). When the result on screen does not belong to that run (the number in the label matches
 *   neither the number of results nor the size of the last chunk), nothing is exported and the message says to run the
 *   query again: quietly exporting the result of another query is the worst outcome.
 * - **basic scrapes the table** (the same rule as basic on Standard: the text the console drew). So when the console
 *   draws only the last chunk of a chunked response, the basic file holds only that much too. The 'cells that would
 *   have differed on advanced' (ExportNotice) are counted only for Native results: Mongo values (ObjectId and so on)
 *   are not the differences the text of that card describes (dates, paths, coordinates, whitespace in text).
 * - **Type-preserving JSON (2026-10-14) is, within the advanced path,** the REST Document of each result as is
 *   (typedJson.ts). Native results only; Mongo always stays as it is.
 *
 * `query`, `scopeType` and `scopeName` are not included: the editor URL does not have them, and sending the defaults of
 * the query builder path ('/' and so on) would read like a real root scope. `screen` is `firestore_editor` (Native) or
 * `firestore_mongo`.
 */
async function exportPipelineResult({
  format,
  license,
  full,
  options,
  cutOriginals,
  askCut,
  abortRef,
  setIsExporting,
  setProgress,
  setExportDiff,
}: {
  format: 'csv' | 'json'
  license: GatedLicense | null
  /**
   * Whether every feature is available in this project (2026-12-13: Pro, or the active project). It decides the plan
   * (the file). The license only supplies the event's `licensed` and `license_id`.
   */
  full: boolean
  options: ExportOptions
  /** The cut value setting (utils/cutValueOptions.ts): the value being listened to at the moment of the press. */
  cutOriginals: CutOriginals
  askCut: AskCut
  abortRef: MutableRefObject<AbortController | null>
  setIsExporting: Dispatch<SetStateAction<boolean>>
  setProgress: Dispatch<SetStateAction<ExportProgress | null>>
  setExportDiff: Dispatch<SetStateAction<ExportNoticeSummary | null>>
}) {
  const plan: 'basic' | 'advanced' = full ? 'advanced' : 'basic'
  const csvOptions = csvOptionsFor(format, options)
  const fileFormat = exportFileFormat(format, options)

  // INFO: Unlike the query builder path, this is read **at the very start**: this path has several failures that end
  // before a file is even created (no_capture, stale_capture, unreadable_capture, no_rows), and their events have to
  // carry the account too. It is synchronous, so it has nothing to do with the first-await rule of the save dialog.
  const accountEmail: string | null = readAccountUserId()

  const startTime = Date.now()
  const url = new URL(location.href)
  const databasePrefix = readDatabasePrefix(url)
  const run = databasePrefix === null ? undefined : latestPipelineRun(databasePrefix)

  // INFO: The raw request of the run is the most reliable sign of Mongo (its first stage is `iql`). Without the raw
  // request, the column name of the table (`__id`) decides. When neither is known it is taken as Native: the result has
  // the shape of Firestore as is, and a wrong guess on this side changes no values.
  const isMongo = run?.isMongo ?? readPipelineTableIsMongo() ?? false
  const screen = isMongo ? 'firestore_mongo' : 'firestore_editor'
  // INFO: Type-preserving JSON: when this is JSON of a Native result on advanced (see the header comment). The path
  // column, value formats and time columns are not applied to that file (as in the query builder). **It is not produced
  // from a run rebuilt from the console's display cells** (2026-12-14, `isFromCells` in pipeline.ts): timestamps,
  // references and coordinates inside maps and arrays arrive as strings, so the file could not preserve the types. In
  // that case it is plain JSON (the same fallback as for Mongo results).
  const jsonTypes = run?.isFromCells !== true && appliedJsonTypes(format, options, { plan, isMongo })
  const hasDocumentPath = options.documentPath && !jsonTypes
  // INFO: The value formats of the cells. Nothing is applied to Mongo results (appliedValueFormats in
  // utils/exportOptions.ts: they are Extended JSON).
  const valueFormats = appliedValueFormats(options, { plan, isMongo })
  // INFO: The document time columns. Filtered the same way: only Native results on advanced. The times come attached to
  // the result (`times` in pipeline.ts).
  const hasDocumentTimes = !jsonTypes && appliedDocumentTimes(options, { plan, isMongo })
  // INFO: The key column of a JSON map: the column by which the result identifies a document (identity in
  // pipelineEntity.ts: `_id` for Mongo, `Document ID` for Native). Type-preserving JSON does not have that column, so
  // it reads the same text from the document name (typedJson.ts: `Document ID` in the editor has the same shape as for
  // a collection group).
  const fileOptions: EntityFileOptions = {
    ...csvOptions,
    mapKey: jsonTypes
      ? (entity) => restDocumentMapKey(entity, PIPELINE_PATH_SCOPE.scopeType)
      : isMongo
        ? MONGO_ID_COLUMN
        : 'Document ID',
  }

  let sink: FileSink | null = null

  const trackExport = (outcome: { [key: string]: any }) => {
    requestTrack(
      'export',
      {
        plan,
        screen,
        format,
        ...licenseProps(license),
        isTrial: false,
        ...langProps(),
        stream: sink !== null,
        csv_flatten: csvOptions.flatten,
        json_layout: appliedJsonLayout(format, options),
        csv_delimiter: appliedCsvDelimiter(format, options),
        document_path: hasDocumentPath,
        // INFO: A successful export overrides this below with 'was it really attached' (like document_path: an
        // aggregation result has no times).
        document_times: hasDocumentTimes,
        ...(jsonTypes ? NO_VALUE_FORMAT_PROPS : valueFormatProps(options, { plan, isMongo })),
        json_types: jsonTypes,
        duration: (Date.now() - startTime) / 1000,
        ...outcome,
      },
      accountEmail,
    ).catch((e) => console.log(e))
  }

  // INFO: basic only, because it scrapes the table. advanced is the response as is, so the file is right even when the
  // page is translated. Checked before the save dialog opens (as at the same place in the query builder).
  if (plan === 'basic' && isPageTranslated()) {
    failPageTranslated(trackExport)
    return
  }

  // INFO: The number of results according to the label. The editor table has the same `mat-paginator` label as the
  // query builder (observed: `1~50/120`).
  const expected = readQueryResultCount()
  const results = run?.ok ? run.results : null
  const lastChunkSize = run?.chunkSizes.at(-1)
  // INFO: The number of values the console did not send in full (2026-12-14, `cutValues` in pipeline.ts: the response
  // of the new run request cuts long values). On advanced, when there are such values, the dialog tells the user
  // (`decideCutRestore` below), and if the choice is to export the originals, those documents are read again with the
  // user's Google account and restored before the file is written (`restoreCutValues`). Values that could not be
  // restored are written cut, and their number is reported afterwards. basic is the text the console drew, as before:
  // the table already draws the cut values.
  let cutValues = plan === 'advanced' && run?.ok ? (run.cutValues ?? 0) : 0
  /** What was decided about the cut values (below). null for an export that had none. */
  let cutDecision: CutDecision | null = null
  /**
   * What was done with the cut values (`CutRestoreOutcome` in pipelineOriginals.ts). null for an export that had none;
   * then it is not included in the event.
   */
  let cutRestore: { outcome: CutRestoreOutcome; restored: number; reads: number } | null = null

  // INFO: Whether the result on screen belongs to the last run. The console table draws either the whole result (one
  // chunk) or the last chunk; if the number matches one of the two, it is that run. When the label cannot be read
  // (null), it is trusted: there is one results area, not one per tab, and it always draws the last run (observed:
  // after opening a new editor tab, the previous result was still there).
  const isOnScreen =
    results !== null && (expected === null || expected === results.length || expected === lastChunkSize)

  if (plan === 'advanced') {
    if (results === null || !isOnScreen) {
      // INFO: For a failed run or an empty screen (label 0), 'no data' is the right message. When there is a result but
      // this tab did not see the run (the extension attached after the run, or the user switched databases and came
      // back), the message says that running it again is enough.
      if (expected === 0 || (run !== undefined && !run.ok)) {
        alert(getMessages().alert.noData)
        trackExport({ success: false, failure_reason: 'no_rows' })
        return
      }

      // INFO: When the status was 2xx but the response could not be read, running it again does not help: the console
      // has changed the shape of the response. Mixed up with 'run it again', that breakage would be invisible in the
      // events (it would have the same value as the common case that a rerun fixes).
      if (run?.ok && run.results === null) {
        alertFailure(getMessages().alert.failed, 'Firestore, query editor (Enterprise)', 'Export', 'unreadable_capture')
        trackExport({ success: false, failure_reason: 'unreadable_capture' })
        return
      }

      alert(getMessages().alert.runAgain)
      trackExport({ success: false, failure_reason: run === undefined ? 'no_capture' : 'stale_capture' })
      return
    }

    if (results.length === 0) {
      alert(getMessages().alert.noData)
      trackExport({ success: false, failure_reason: 'no_rows' })
      return
    }
  }

  // INFO: When there are cut values, they are decided on **before the save dialog** (2026-12-14: first choose what to
  // export, then where to put it). When the dialog about cut values opens, the press of its button is the user
  // activation for the save dialog below. The path on which it does not open only asks the background once (the list of
  // connections), so the activation of the first press is still alive. On the path that came through granting
  // permission, the activation may have expired while the user was in the consent window; then the save dialog cannot
  // open and the export falls through to the old path (one Blob in one go; the catch below).
  if (run?.isFromCells && results !== null && cutValues > 0) {
    const decided = await decideCutRestore({ run, results, cutValues, originals: cutOriginals, askCut })

    if (decided === 'duplicate') {
      return
    }

    if ('canceled' in decided) {
      trackExport({ success: false, failure_reason: 'canceled', cut_prompt: decided.canceled })
      return
    }

    cutDecision = decided
  }

  // INFO: The threshold for streaming. advanced already knows how many rows will go into the file. On both plans the
  // weight is estimated from the rows in the editor table right now (shouldStreamToFile). Without cut values **this is
  // the first await** (the picker needs transient user activation; see the same place in the query builder path).
  const rowCount = plan === 'advanced' ? (results?.length ?? 0) : expected

  if (shouldStreamToFile(rowCount, scrapPipelineTable)) {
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
  setProgress({ rows: 0, pages: 0, expected: rowCount, streaming: sink !== null, canceling: false })

  try {
    const writer = sink ? createEntityFileWriter(sink, fileFormat, fileOptions, controller.signal) : null
    const entities: Array<{ [key: string]: any }> = []
    // INFO: Whether the path column was **really** attached (`document_path` in the event). Even with the setting on,
    // Mongo results and aggregation results have no `Document ID`, so it is not attached. Sending the setting in that
    // case would break the rule that the event carries what was applied to this file (the same property in the query
    // builder path).
    let isDocumentPathApplied = false
    const withPath = (entity: { [key: string]: any }) => {
      if (!hasDocumentPath) {
        return entity
      }

      const withColumn = withDocumentPath(entity, PIPELINE_PATH_SCOPE)

      if (withColumn !== entity) {
        isDocumentPathApplied = true
      }

      return withColumn
    }

    // INFO: Whether the document time columns were **really** attached (`document_times` in the event), the same rule
    // as for the path column. An aggregation result has neither times nor a `Document ID`.
    let isDocumentTimesApplied = false
    const withTimes = (entity: { [key: string]: any }, result: PipelineResult) => {
      if (!hasDocumentTimes) {
        return entity
      }

      const withColumns = withDocumentTimes(entity, result.times, valueFormats.timestamp)

      if (withColumns !== entity) {
        isDocumentTimesApplied = true
      }

      return withColumns
    }

    let count = 0
    let diff: AdvancedDiffTally | null = null
    // INFO: Fields the editor table did not draw (the same rule as merge.ts of the query builder: it is the same result
    // table component). Counted only when the diff is measured for a Native result on basic.
    const hiddenFields = new Set<string>()

    if (plan === 'advanced' && results !== null) {
      const mongoMode = format === 'json' ? 'ejson' : 'plain'
      let rows = results

      // INFO: When the choice was to export the originals (`decideCutRestore` above), the originals of those documents
      // are read and merged in **before the file is written** (2026-12-14, pipelineOriginals.ts: only when the
      // originals are needed, only the cut documents, by the extension with the user's Google account). It costs 1 read
      // per document. Values that could not be restored go out cut, and their number is reported at the end. This comes
      // after the save dialog, because the user activation expires during the reads.
      if (cutDecision?.restore && run !== undefined) {
        const restore = await restoreCutValues(run, results, controller.signal)

        rows = restore.results
        cutValues = restore.cutValues
        cutRestore = { outcome: restore.outcome, restored: restore.restored, reads: restore.reads }
      } else if (cutDecision && !cutDecision.restore) {
        cutRestore = { outcome: cutDecision.outcome, restored: 0, reads: 0 }
      }

      // INFO: For CSV every row is given every column (withAllColumns in pipelineEntity.ts, so that the column order
      // does not vary with the data). JSON is the result as is.
      const columns = format === 'csv' ? pipelineColumns(rows, isMongo) : null

      for (let start = 0; start < rows.length; start += PIPELINE_CHUNK_ROWS) {
        if (controller.signal.aborted) {
          throw new ExportCanceled()
        }

        const page = rows.slice(start, start + PIPELINE_CHUNK_ROWS).map((result) => {
          // INFO: Type-preserving JSON is the result as is (name, fields, both times). No columns are attached.
          if (jsonTypes) {
            return restDocument(result.name, { fields: result.fields, ...result.times })
          }

          const entity = pipelineEntity(result, { isMongo, mongoMode, formats: valueFormats })

          // INFO: The time columns are attached **after** the columns are aligned (withAllColumns), because that
          // function keeps only the field columns of the result. The order is Document ID, path, then the two times.
          return withPath(withTimes(columns ? withAllColumns(entity, columns) : entity, result))
        })

        count += page.length
        setProgress((previous) => (previous ? { ...previous, rows: count, pages: previous.pages + 1 } : previous))

        if (writer) {
          await writer.writePage(page)
        } else {
          entities.push(...page)
        }

        // INFO: Yields to the event loop once per chunk: converting tens of thousands of rows in one task would freeze
        // both the progress and the cancel button.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    } else {
      // INFO: The results to pair with the rows basic scraped: what the table drew (the whole result or the last
      // chunk). Counted only for Native results (see the header comment).
      const displayed =
        !isMongo && results !== null && isOnScreen
          ? expected === lastChunkSize && expected !== results.length
            ? results.slice(results.length - (lastChunkSize ?? 0))
            : results
          : null

      diff = displayed ? createAdvancedDiffTally() : null

      await streamQueryResult({
        trace: createScrapeTrace(),
        signal: controller.signal,
        scrap: scrapPipelineTable,
        // INFO: Same as the query builder: the column picker of the editor table also removes hidden columns from the
        // DOM and releases them when the page changes (measured 2026-10-10).
        releaseColumnSelection: true,
        onPage: async (pageRows, scraped) => {
          setProgress((previous) => (previous ? { ...previous, rows: scraped.rows, pages: scraped.pages } : previous))

          for (const row of pageRows) {
            const result = displayed?.[count]
            count += 1

            // INFO: Pairs are made by order but counted only when the document name matches. If the user ran the query
            // again in the meantime, the names do not match.
            if (diff && result && result.name !== null && row['Document ID'] === `/${documentPathOfKey(result.name)}`) {
              const entity = pipelineEntity(result, { isMongo: false, mongoMode: 'plain' }) as { [key: string]: Value }

              diff.add(row, entity)

              for (const field of hiddenFieldNames(row, entity)) {
                hiddenFields.add(field)
              }
            }
          }

          const pageEntities = pageRows.map(withPath)

          if (writer) {
            await writer.writePage(pageEntities)
            return
          }

          entities.push(...pageEntities)
        },
      })
    }

    if (count <= 0) {
      await sink?.abort()

      alert(getMessages().alert.noData)
      trackExport({ success: false, failure_reason: 'no_rows' })
      return
    }

    // INFO: basic uses the same check as the query builder: were as many rows scraped as the label says? On advanced
    // the file is the response itself, so it can have **more** than the label (when the console drew only the last
    // chunk). Only a shortfall is counted; a negative number is never sent.
    const expectedCount = plan === 'advanced' ? expected : readQueryResultCount()
    const missingCount = expectedCount === null ? 0 : Math.max(0, expectedCount - count)
    const nowUnix = Date.now()

    if (writer) {
      await writer.finish()
    } else {
      exportEntities(
        fileFormat,
        entities,
        `firexport_${nowUnix}${EXPORT_FILE_TYPES[fileFormat].extension}`,
        fileOptions,
      )
    }

    const integrity = judgeExportIntegrity({ expected: expectedCount, missing: missingCount, noCache: 0, partial: 0 })

    // INFO: count_cache is the number of results this run received (the whole response), **only when the result on
    // screen belongs to that run**, otherwise null. When it is larger than count_expected, the console table drew only
    // the last chunk (sending the number of a stale run would look the same and be misread). The cache verdicts
    // (count_noCache, count_partial, count_absentField) do not exist on this path, and they are left out instead of
    // being sent as 0. advanced_diff_* is also included only when it was measured (Native results on basic), because 0
    // means 'measured, and there was none'.
    trackExport({
      success: true,
      count_table: count,
      count_expected: expectedCount,
      count_missing: missingCount,
      count_cache: isOnScreen ? (results?.length ?? null) : null,
      // INFO: The number of cut values, included only for advanced files of a run rebuilt from cells (0 means 'counted,
      // and there were none', the same rule as advanced_diff_*). It is the number after restoring the originals: the
      // values that went into the file cut. The restore is included only for exports that had cut values (the number of
      // documents read is the number of billed reads).
      ...(plan === 'advanced' && run?.isFromCells ? { count_cut: cutValues } : {}),
      ...(cutRestore
        ? {
            cut_restore: cutRestore.outcome,
            count_cut_restored: cutRestore.restored,
            count_cut_reads: cutRestore.reads,
          }
        : {}),
      // INFO: When the cut values dialog opened, what it said first (2026-12-14): `ready` there was permission,
      // `permission` it had to be granted. Not included when the dialog did not open.
      ...(cutDecision?.prompt ? { cut_prompt: cutDecision.prompt } : {}),
      document_path: isDocumentPathApplied,
      document_times: isDocumentTimesApplied,
      integrity,
      ...(diff ? { ...diff.toProps(), hidden_fields: hiddenFields.size } : {}),
      duration: (Date.now() - startTime) / 1000,
    })
    // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing does.
    showExportNewsToast()

    if (plan === 'basic' && diff) {
      const summary = { ...diff.summarize(), hiddenFields: [...hiddenFields].sort() }
      setExportDiff(summary.cells > 0 || summary.hiddenFields.length > 0 ? summary : null)
    }

    if (missingCount > 0 && expectedCount !== null) {
      alert(getMessages().alert.rowWarning(count, expectedCount))
    }

    // INFO: When the user chose to export the values as they are ([Export as is] in the dialog, or 'Never' in the
    // setting), nothing is reported: a choice is not repeated back. Any other values that went out cut (results that
    // cannot be restored, values left after the read, a refused read) are reported by number as before.
    if (cutValues > 0 && cutRestore?.outcome !== 'declined' && cutRestore?.outcome !== 'off') {
      alert(getMessages().alert.cutValues(cutValues))
    }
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

    if (e instanceof PageJumped) {
      failPageJumped(e, trackExport)
      return
    }

    if (e instanceof PageTranslated) {
      failPageTranslated(trackExport)
      return
    }

    console.log(e)
    alertFailure(getMessages().alert.failed, 'Firestore, query editor (Enterprise)', 'Export', e)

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
async function abortSink(sink: FileSink | null) {
  try {
    await sink?.abort()
  } catch (e) {
    console.log(e)
  }
}
