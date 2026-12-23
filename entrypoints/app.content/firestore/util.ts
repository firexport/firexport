import { labelShape } from '../../../utils/consoleMiss'
import { reportConsoleMiss } from '../consoleMiss'
import { DEFAULT_CSV_OPTIONS, createCsvLayout, csvHeaderLine, csvRowLine, toCsvRecord } from './csv'
import type { CsvOptions, CsvRecord } from './csv'
import type { TimestampFormat } from '../../../utils/exportOptions'
import type { CachedDocument, DocumentTimes } from './store'
import { exactInteger, formatTimestamp, isRawNumber, parseJsonExact } from './value'

/**
 * Options for making one file: flattening for CSV and the key column for a JSON map (2026-10-08). Each only matters for
 * its own format. Without `mapKey` it is `Document ID`: rows of the query builder and Enterprise Native identify a
 * document by that column (Mongo uses `_id`, which useApp passes).
 */
export type EntityFileOptions = CsvOptions & { mapKey?: JsonMapKeyOf }

/**
 * Where the key of a JSON map is read from: the **column name** in the row (`'Document ID'`, `'_id'`, `'uid'`), or,
 * when the row has no such column, a **function** that determines the key (2026-10-14: a row of type-preserving JSON is
 * a REST Document and has no `Document ID` column. `restDocumentMapKey` in firestore/typedJson.ts). When the function
 * returns null, there is no key.
 */
export type JsonMapKeyOf = string | ((entity: { [key: string]: any }) => string | null)

const PAGE_MOVE_GRACE_MS = 10_000

/**
 * As a literal it would be invisible in the source, and nobody would notice if someone deleted it. So it is kept as an
 * escape.
 */
const UTF8_BOM = '\ufeff'

export function exportErrorTxt(errorIds: string[], filename?: string) {
  const errorText =
    'Here is the list of document IDs that were likely exported as malformed data instead of complete data due to parsing failure.' +
    '\n' +
    'Please refresh and try again.' +
    '\n\n' +
    errorIds.join('\n')

  const blob = new Blob([errorText], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename || `firexport_error_${Date.now()}.txt`

  a.click()

  URL.revokeObjectURL(url)
}

export function exportToCsv(
  entities: Array<{ [key: string]: any }>,
  filename?: string,
  options: CsvOptions = DEFAULT_CSV_OPTIONS,
) {
  const csv = entitiesToCsv(entities, options)

  // INFO: Prepends a UTF-8 BOM. Without one, Windows Excel reads the file with the system's legacy code page (cp949 for
  // ko-KR), and every Korean value turns into mojibake. The bytes of the file are correct UTF-8, so users wrongly
  // conclude that the extension corrupted their data. In the Korean console this happens even when all of the data is
  // ASCII, because the timestamp cells of the basic export go out as the Korean strings the console drew.
  //
  // JSON does not get one. RFC 8259 says explicitly not to add a BOM, and JSON.parse throws when it is there. This
  // asymmetry is intended.
  const blob = new Blob([`${UTF8_BOM}${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename || `firexport_${Date.now()}.csv`

  a.click()

  URL.revokeObjectURL(url)
}

export function exportToJson(entities: Array<{ [key: string]: any }>, filename?: string) {
  const json = JSON.stringify(entities, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename || `firexport_${Date.now()}.json`

  a.click()

  URL.revokeObjectURL(url)
}

/**
 * JSON Lines, one document per line (`.jsonl`, 2026-10-08, `jsonLayout` in the settings). The row objects are the same
 * as in `exportToJson` and only the line breaks differ: one line is one element of that array (`jsonLineText`). No BOM
 * is added (for the same reason as JSON).
 *
 * The MIME type is `application/jsonl` (the name jsonlines.org gives; it is not a registered type). `application/json`
 * is not used because a browser may correct the extension of a downloaded file to fit the MIME type (Firefox), which
 * could turn `.jsonl` into `.json`. With an unknown type the name stays as it is.
 */
export function exportToJsonLines(entities: Array<{ [key: string]: any }>, filename?: string) {
  const blob = new Blob([entities.map((entity) => jsonLineText(entity)).join('')], { type: JSONL_MIME_TYPE })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename || `firexport_${Date.now()}.jsonl`

  a.click()

  URL.revokeObjectURL(url)
}

/**
 * A single JSON object keyed by document ID (2026-10-08, `jsonLayout: 'map'` in the settings). The values are **the
 * same row objects** as the elements of `exportToJson`, and the ID column stays inside the value too (the same rule as
 * a line of JSON Lines: only the format changes, the rows are the same). The key is the value of the `mapKey` column
 * (`jsonMapKey`). **When a key is missing or repeats an earlier row, it throws and produces no file**
 * (`JsonMapKeyError`): writing the same key twice would silently lose the earlier document.
 */
export function exportToJsonMap(
  entities: Array<{ [key: string]: any }>,
  filename?: string,
  mapKey: JsonMapKeyOf = 'Document ID',
) {
  const blob = new Blob([jsonMapText(entities, mapKey)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename || `firexport_${Date.now()}.json`

  a.click()

  URL.revokeObjectURL(url)
}

/**
 * YAML (2026-10-08, `jsonLayout: 'yaml'` in the settings). A single list of rows in which one item (`- …`) is one row;
 * there is no map shape. The value of one item read as YAML equals one element of the JSON file (`yamlEntityText`). No
 * BOM is added (on the same side as JSON). The MIME type is `application/yaml` from RFC 9512.
 */
export function exportToYaml(entities: Array<{ [key: string]: any }>, filename?: string) {
  const blob = new Blob([yamlText(entities)], { type: YAML_MIME_TYPE })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename || `firexport_${Date.now()}.yaml`

  a.click()

  URL.revokeObjectURL(url)
}

/**
 * The MIME type of a JSON Lines file (see the header comment of `exportToJsonLines`). The save dialog for streaming
 * uses this name too (`EXPORT_FILE_TYPES`).
 */
const JSONL_MIME_TYPE = 'application/jsonl'

/** The MIME type of a YAML file (see the header comment of `exportToYaml`). */
const YAML_MIME_TYPE = 'application/yaml'

/**
 * The file format of an export: `'csv' | 'json'` from the menu combined with the setting (exportFileFormat in
 * utils/exportOptions.ts). `'json-map'` has the extension `.json` but is written differently, so the extension is not
 * this name but `extension` in `EXPORT_FILE_TYPES`.
 */
export type ExportFileFormat = 'csv' | 'json' | 'json-map' | 'jsonl' | 'yaml'

/**
 * The name, MIME type and extension of each format. Passed as is to the save dialog for streaming (`openFileSink`), and
 * the end of the file name comes from here too.
 */
export const EXPORT_FILE_TYPES: {
  [format in ExportFileFormat]: { description: string; mimeType: string; extension: string }
} = {
  csv: { description: 'CSV', mimeType: 'text/csv', extension: '.csv' },
  json: { description: 'JSON', mimeType: 'application/json', extension: '.json' },
  'json-map': { description: 'JSON', mimeType: 'application/json', extension: '.json' },
  jsonl: { description: 'JSON Lines', mimeType: JSONL_MIME_TYPE, extension: '.jsonl' },
  yaml: { description: 'YAML', mimeType: YAML_MIME_TYPE, extension: '.yaml' },
}

/**
 * Downloads one text file **exactly as the text it was given** (2026-09-30, `firestore.rules` for Firestore rules). It
 * has the same shape as the three above (Blob → `createObjectURL` → click on `<a download>` → revoke), so
 * `captureDownloads()` in the tests catches it as is.
 *
 * **No BOM is added**: this file is not a table a person opens in Excel but source text that `firebase deploy` reads,
 * and it has to equal the text in the console editor to the byte (the same side of the asymmetry in the header comment
 * of `exportToCsv` as JSON: source text). Line breaks are neither added nor changed.
 */
export function exportToTextFile(text: string, filename: string, type = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = filename

  a.click()

  URL.revokeObjectURL(url)
}

/**
 * Writes one file **page by page**. It has to be **equal to the byte** to a file made in one go: if the shape of the
 * file depended on whether there are more than 10,000 rows, that would be a bug and not a feature.
 *
 * **CSV does not write rows right away.** The columns are the union of all rows (csv.ts), so the header is not known
 * before the last page: a field first seen on a later page and the longest flattened array are only known at the end.
 * So each page is converted to cells (`CsvRecord`) and **set aside as a Blob**, and `finish` writes the header and then
 * reads them back one by one to write them. A Blob is outside the JS heap (in the browser's blob storage, which moves
 * to disk when large), so the purpose of this path, not holding 220,000 rows as an array, is kept. The cost is the time
 * `finish` takes to read the cells once more; the DOM is not scraped again.
 *
 * Before 2026-09-23 the first row of the first page decided the header and rows were written right away, which was fine
 * because the header was settled by the first row. The BOM is added only once, before the header (for the reason see
 * the header comment of `exportToCsv`). JSON is written right away as before: we open and close the brackets, and no
 * union of keys is needed. JSON Lines (2026-10-08) is even simpler: nothing to open or close and no commas in between,
 * each line is written right away with a line break at its end. So is YAML: an item ends with its own lines. A JSON map
 * (same day) opens and closes braces like JSON, holds the keys already written and throws when one repeats
 * (`JsonMapKeyError`; the caller aborts the sink. Collisions across page boundaries are caught too).
 * Without a single row, CSV ends as an empty file, JSON as `[]`, a map as `{}`, JSON Lines as an empty file and YAML as
 * `[]` (the first two are as before).
 */
export function createEntityFileWriter(
  sink: FileSink,
  format: ExportFileFormat,
  options: EntityFileOptions = DEFAULT_CSV_OPTIONS,
  signal?: AbortSignal,
) {
  let written = 0
  const layout = createCsvLayout()
  const spooled: Blob[] = []
  const mapKeys = new Set<string>()
  const mapKey = options.mapKey ?? 'Document ID'

  return {
    async writePage(entities: Array<{ [key: string]: any }>) {
      if (entities.length === 0) {
        return
      }

      if (format === 'csv') {
        const records: CsvRecord[] = []

        for (const entity of entities) {
          const record = toCsvRecord(entity, options)
          layout.add(record)
          records.push(record)
        }

        // INFO: The cells are all text, so the JSON round trip does not change any value (numbers such as Infinity have
        // already been turned into text by cellText).
        spooled.push(new Blob([JSON.stringify(records)], { type: 'application/json' }))
      } else if (format === 'jsonl') {
        await sink.write(entities.map((entity) => jsonLineText(entity)).join(''))
      } else if (format === 'yaml') {
        await sink.write(entities.map((entity) => yamlEntityText(entity)).join(''))
      } else if (format === 'json-map') {
        const body = entities
          .map((entity) => jsonMapEntryText(takeJsonMapKey(mapKeys, entity, mapKey), entity))
          .join(',\n')

        await sink.write(written === 0 ? `{\n${body}` : `,\n${body}`)
      } else {
        const body = entities.map((entity) => jsonEntityText(entity)).join(',\n')

        await sink.write(written === 0 ? `[\n${body}` : `,\n${body}`)
      }

      written += entities.length
    },

    async finish() {
      if (format === 'json') {
        await sink.write(written === 0 ? '[]' : '\n]')
      } else if (format === 'json-map') {
        await sink.write(written === 0 ? '{}' : '\n}')
      } else if (format === 'yaml' && written === 0) {
        await sink.write('[]\n')
      } else if (format === 'csv' && written > 0) {
        const columns = layout.columns()

        await sink.write(`${UTF8_BOM}${csvHeaderLine(columns, options.delimiter)}`)

        // INFO: Takes them from the front one by one, writes them and lets go: the Blob of a page that has been written
        // is not held on to.
        //
        // Cancel is checked here too. CSV writes all of its rows at this point, so with 220,000 rows this loop runs for
        // a noticeable time. If a cancel pressed meanwhile were ignored and the file committed, it would be "I stopped
        // it but the file appeared". When this throws, the caller aborts the sink (the catch in useApp).
        for (let blob = spooled.shift(); blob !== undefined; blob = spooled.shift()) {
          if (signal?.aborted) {
            throw new ExportCanceled()
          }

          const records: CsvRecord[] = JSON.parse(await blob.text())
          const lines: string[] = []

          for (const record of records) {
            lines.push(csvRowLine(record, columns, options.delimiter))
          }

          await sink.write(`\n${lines.join('\n')}`)
        }

        if (signal?.aborted) {
          throw new ExportCanceled()
        }
      }

      await sink.close()
    },
  }
}

/**
 * Writes one string to the clipboard. Resolves on success and throws when no path can write it.
 *
 * **Why two paths.** In Chromium `navigator.clipboard.writeText` can write without a user gesture, because a focused
 * document is given `clipboard-write` automatically. We cannot rely on the gesture: the copy happens **after** the
 * whole table has been scraped, seconds to minutes later, and by then the transient activation has expired. That is why
 * the Promise path comes first.
 *
 * There are real situations in which that path is blocked: the document has lost focus (the user looked at another
 * window), the permissions policy differs, or the implementation requires an extension permission, as in Firefox. Then
 * the text goes into an invisible textarea and `document.execCommand('copy')` is tried once more. The function has been
 * pushed out of the spec but still works in both browsers, and **when it fails this throws instead of passing
 * silently**: claiming to have copied when nothing was copied is the worst outcome.
 *
 * The textarea is attached to the console document for a moment and disappears. Our UI is inside a shadow root, but
 * there is a single selection per document, so execCommand does not work inside the shadow.
 */
export async function copyToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch (e) {
    console.log(e)
  }

  const textarea = document.createElement('textarea')

  // INFO: Placed off screen, but without display:none: an element that is not drawn cannot be selected either.
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.opacity = '0'

  document.body.append(textarea)

  try {
    textarea.select()

    if (!document.execCommand('copy')) {
      throw new Error('clipboard write was rejected')
    }
  } finally {
    textarea.remove()
  }
}

/**
 * Where an export is **streamed** to a file. Used only by the path that does not build one Blob in one go (the stream
 * mode of useApp).
 *
 * `close` is the commit and `abort` throws away what was written. However, **the file the save dialog created stays**:
 * a 0-byte file appears on disk the moment the user chooses its name, and we have no permission to delete it. That is
 * why an empty file is left after a cancel.
 */
export type FileSink = {
  write: (chunk: string) => Promise<void>
  close: () => Promise<void>
  abort: () => Promise<void>
}

/** Whether this browser can stream to a file. True only for Chrome and false for Firefox (the MV2 build included). */
export function canStreamToFile(): boolean {
  return typeof (window as any).showSaveFilePicker === 'function'
}

/**
 * Asks where to save and opens a write stream. When the user closes the dialog, the `AbortError` propagates as is, and
 * the caller reads it as 'canceled'.
 *
 * **It must be called before the first await of the click handler.** The picker of File System Access requires
 * transient activation, and after the table has been scraped it has expired and a `SecurityError` is thrown.
 */
export async function openFileSink({
  suggestedName,
  description,
  mimeType,
  extension,
}: {
  suggestedName: string
  description: string
  mimeType: string
  extension: string
}): Promise<FileSink> {
  const handle = await (window as any).showSaveFilePicker({
    suggestedName,
    types: [{ description, accept: { [mimeType]: [extension] } }],
  })

  const writable = await handle.createWritable()

  return {
    write: (chunk: string) => writable.write(chunk),
    close: () => writable.close(),
    abort: () => writable.abort(),
  }
}

/**
 * What the scrape does not put in the row objects. The samples that tell the reason when integrity is not ok come from
 * here (`sampleIntegrity`). When it is not passed, scrapTable / scrapQueryResult run exactly as before.
 */
export type ScrapeTrace = {
  /**
   * Scraped row → the two texts of its Document ID cell. `text` is the value we used as the ID (usually `raw` with one
   * template space stripped from each side, or `innerText.trim()` in a table whose template is broken), and `raw` is
   * the raw DOM text (`textContent`).
   */
  idTexts: Map<object, { text: string; raw: string }>
  /**
   * One line per call of scrapTable (that is, per page): the raw paginator label at that time, the number of rows kept
   * and the number of rows dropped.
   */
  pages: Array<{ label: string | null; rows: number; dropped: number }>
}

export function createScrapeTrace(): ScrapeTrace {
  return { idTexts: new Map(), pages: [] }
}

/**
 * The user canceled the export. Thrown during the scrape (at a page boundary) and during the last write of the path
 * that streams CSV (finish of `createEntityFileWriter`). `useApp` uses this name to set `failure_reason: 'canceled'`: a
 * stalled console and a user who stopped it are different events.
 */
export class ExportCanceled extends Error {
  constructor() {
    super('canceled')
    this.name = 'ExportCanceled'
  }
}

/**
 * The key of a JSON map (2026-10-08, `jsonLayout: 'map'`) could not be determined: the row has no key column or its
 * value is null (`'missing'`: results that are not documents, such as summaries and aggregations, or a table without an
 * ID column), or it equals an earlier row (`'duplicate'`). No file is produced: `useApp` tells the user the reason
 * (`alert.mapKey*`) and sends `failure_reason` as `map_key_missing` or `map_key_duplicate`. If the export was
 * streaming, the file being written is thrown away (at the same place as a cancel).
 */
export class JsonMapKeyError extends Error {
  readonly reason: 'missing' | 'duplicate'

  constructor(reason: 'missing' | 'duplicate') {
    super(`map key ${reason}`)
    this.name = 'JsonMapKeyError'
    this.reason = reason
  }
}

/**
 * After moving one page forward, the range label does not start at the row right after the end of the previous page
 * (2026-10-22): the console skipped pages or went back. Left alone, the file would silently go out without the rows in
 * between (or with overlapping rows). When the label jumps three pages per step, `1 - 50`, `151 - 200`, `301 - 350`…,
 * the rows in between do not get into the file, and all there was to tell was a late `rows_missing` warning.
 * No file is produced: `useApp` tells the user by this name (`alert.pageJumped`) and sends `failure_reason` as
 * `page_jumped`. If the export was streaming, the file being written is thrown away (at the same place as a cancel). It
 * is not thrown on pages whose label cannot be read (STEP2 of streamQueryResult).
 */
export class PageJumped extends Error {
  /** The number of the last row of the previous page. */
  readonly previousEnd: number
  /** The number of the first row according to the label after the move. Normally it is `previousEnd + 1`. */
  readonly start: number

  constructor(previousEnd: number, start: number) {
    super(`page jumped: row ${previousEnd} then row ${start}`)
    this.name = 'PageJumped'
    this.previousEnd = previousEnd
    this.start = start
  }
}

/**
 * The browser's translator has changed the page (2026-11-02). For an export that scrapes the table, the text on screen
 * is the value, so translated column names and values would go straight into the file (measured: the field `label`
 * became `nhãn`, the value `"row 11"` became `"hàng 11"`). No file is produced: `useApp` tells the user by this name
 * (`alert.pageTranslated`) and sends `failure_reason` as `page_translated`.
 */
export class PageTranslated extends Error {
  constructor() {
    super('the browser is translating the page')
    this.name = 'PageTranslated'
  }
}

/** How much has been scraped so far: the numbers the progress card (ui/ExportProgress.tsx) draws. */
export type ScrapProgress = {
  /** The number of rows passed in so far. */
  rows: number
  /** Pages scraped so far. */
  pages: number
}

/**
 * Scrapes the table while turning the pages, and **hands each page to the caller as soon as it is done.**
 *
 * `scrapQueryResult` is a thin shell on top of this function (it collects everything and returns it), and only the path
 * that streams to a file (the stream mode of useApp) uses this directly: not holding a result of 220,000 rows in an
 * array takes a place that puts it out page by page.
 *
 * `signal` is checked only at page boundaries. A page is never interrupted halfway: a half-scraped table is useless
 * anyway, and while waiting for the grace of a page move (up to 10 seconds) there is no telling which page the table is
 * on until that wait is over. A cancel is thrown as `ExportCanceled`.
 *
 * When the range label of a new page does not start right after the end of the previous page, `PageJumped` is thrown
 * (2026-10-22) and that page is not handed over.
 */
export async function streamQueryResult({
  pageMoveGraceMs = PAGE_MOVE_GRACE_MS,
  trace,
  signal,
  scrap = scrapTable,
  restore = true,
  releaseColumnSelection = false,
  onPage,
}: {
  pageMoveGraceMs?: number
  trace?: ScrapeTrace
  signal?: AbortSignal
  /**
   * The function that scrapes one page. The default is `scrapTable` of the query builder, and only the basic export of
   * the Enterprise query editor passes `scrapPipelineTable` (2026-09-24). The rules for turning pages (Previous/Next of
   * `mat-paginator`, `table tbody`) are the same for both tables: the editor table uses the same paginator, and there
   * is only one table in the document (measured).
   */
  scrap?: (trace?: ScrapeTrace) => Array<{ [key: string]: any }>
  /**
   * Whether STEP3 (going back to the original page) is done here. By default it is. Only the Authentication users table
   * (2026-09-29) turns it off: there the console asks the server again on every page change, so the way back costs as
   * many requests as there are pages, and the file is not written until this function is done. That side writes the
   * file first and then goes back with the `pagesAfterStart` it received (`moveBackPages`).
   */
  restore?: boolean
  /**
   * When the export started on the first page, goes to the next page and back before scraping (the end of STEP1 below).
   * Off by default. The query builder and basic in the Enterprise editor turn it on: in those two tables the console's
   * column picker (its "show or hide columns" control) removes hidden columns from the DOM and **drops that selection
   * when the page changes** (measured 2026-10-10). So when Export was pressed with a column hidden on the first page,
   * only the rows of the first page were scraped without that column, and those cells were silently empty in the file.
   * The Authentication users table asks the server on every page change and its picker has not been measured, so it is
   * not turned on there.
   */
  releaseColumnSelection?: boolean
  onPage: (rows: Array<{ [key: string]: any }>, progress: ScrapProgress) => void | Promise<void>
}): Promise<{ pagesAfterStart: number }> {
  const throwIfCanceled = () => {
    if (signal?.aborted) {
      throw new ExportCanceled()
    }
  }

  /** STEP1: go to the first page */
  throwIfCanceled()

  let isFirstPage = !checkMovableTo('prev')
  let leftLength = 0

  while (!isFirstPage) {
    await moveToWithGrace('prev', pageMoveGraceMs)
    leftLength += 1
    isFirstPage = !checkMovableTo('prev')

    await new Promise((resolve) => setTimeout(resolve, 10))
    throwIfCanceled()
  }

  // INFO: Releases the console's column selection (`releaseColumnSelection`). If it rewound, the selection is already
  // released (pages were turned), and if the result has one page there is nowhere to go, so it is scraped as selected:
  // that file lacks the hidden columns entirely but has no empty cells. The two moves end the moment the tbody changes
  // (moveTo) and the original page stays the same, so the arithmetic of STEP3 does not change.
  if (releaseColumnSelection && leftLength === 0 && checkMovableTo('next')) {
    await moveToWithGrace('next', pageMoveGraceMs)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await moveToWithGrace('prev', pageMoveGraceMs)
    await new Promise((resolve) => setTimeout(resolve, 10))
    throwIfCanceled()
  }

  /** STEP2: move through the pages in order and take the data */
  let isLastPageScraped = false
  let totalLength = 0
  const progress: ScrapProgress = { rows: 0, pages: 0 }
  /**
   * The row range according to the range label of the previous page. null when it could not be read, and then the next
   * page is not compared.
   */
  let previousSpan: { start: number; end: number } | null = null

  while (!isLastPageScraped) {
    // INFO: After a move, the range label has to start right after the end of the previous page (2026-10-22). Next is
    // pressed only once, but when the console moved several pages, the rows in between silently went missing from the
    // file. The label is read **in the same synchronous stretch** as the scrape of the table, so that it belongs to
    // these rows (moveTo has waited for the table to change, so this also holds in a console where the label changes
    // before the table).
    //
    // When the label cannot be read, nothing is compared and the next page has no reference either, exactly the old
    // behavior (the check must not kill an export). When the label is **the same** as that of the previous page, it may
    // be lagging behind the table, so it is not compared either. The reference stays the same in that case: if the
    // label catches up on the next page it follows on, and if pages really were skipped, the next step catches it.
    const label = readPageRange()
    const span = label === null ? null : rangeLabelSpan(label)

    if (
      span !== null &&
      previousSpan !== null &&
      span.start !== previousSpan.end + 1 &&
      !(span.start === previousSpan.start && span.end === previousSpan.end)
    ) {
      throw new PageJumped(previousSpan.end, span.start)
    }

    previousSpan = span

    const rows = scrap(trace)

    progress.rows += rows.length
    progress.pages += 1

    // INFO: The cancel is checked once **before handing over**. Handing over one more page after a cancel would, on the
    // path that streams to a file, already put that page on disk.
    throwIfCanceled()

    await onPage(rows, { ...progress })

    // INFO: Checked again **after handing over**. The user may have pressed cancel while the caller was writing this
    // page (writing a file is an await), and moving to the next page first would make the user wait one more page after
    // the press.
    throwIfCanceled()

    const isLastPage = !checkMovableTo('next')

    if (isLastPage) {
      isLastPageScraped = true
    } else {
      await moveToWithGrace('next', pageMoveGraceMs)
      totalLength += 1

      await new Promise((resolve) => setTimeout(resolve, 10))
      throwIfCanceled()
    }
  }

  /**
   * STEP3: go back to the original page
   *
   * INFO: When STEP2 is done, the data is already complete. Putting the screen back is a nicety, so even if it fails
   * the scraped data is returned as is. The timeout thrown here used to throw away the whole successful scrape and show
   * 'fail to export'.
   *
   * **The cancel is not checked here either.** For a user who canceled it is also better that the screen goes back to
   * the original page; skipping it would lose the page the user was looking at.
   */
  const rightLength = totalLength - leftLength

  if (restore) {
    await moveBackPages(rightLength)
  }

  return { pagesAfterStart: rightLength }
}

/**
 * Goes back `count` pages: STEP3 of streamQueryResult. On a failure it stops there (it is a nicety, so it does not
 * throw). A caller that ran with `restore: false` calls it separately after writing the file (the Authentication users
 * table).
 */
export async function moveBackPages(count: number): Promise<void> {
  try {
    for (let i = 0; i < count; i += 1) {
      await moveTo('prev')
    }
  } catch {
    // INFO: Stops at the first failure. The position is already lost by then, and pressing a disabled prev button again
    // and again would only cost another second for each remaining count.
  }
}

/**
 * Turns one page, by the same rules as STEP1 and STEP2 (1 second + grace, throws when it cannot move). Whether it can
 * move is checked first with `canMovePage`. The Authentication users table (2026-09-29) uses it to make the console
 * **ask again** for the start page (by going to the next page and back).
 */
export async function movePage(direction: 'prev' | 'next'): Promise<void> {
  await moveToWithGrace(direction, PAGE_MOVE_GRACE_MS)
}

/**
 * Whether there are more pages in that direction. Throws when there is no paginator or the page is translated
 * (checkMovableTo).
 */
export function canMovePage(direction: 'prev' | 'next'): boolean {
  return checkMovableTo(direction)
}

export async function scrapQueryResult({
  pageMoveGraceMs = PAGE_MOVE_GRACE_MS,
  trace,
  signal,
  onProgress,
}: {
  pageMoveGraceMs?: number
  trace?: ScrapeTrace
  signal?: AbortSignal
  onProgress?: (progress: ScrapProgress) => void
} = {}) {
  const totalRows: Array<{ [key: string]: any }> = []

  await streamQueryResult({
    pageMoveGraceMs,
    trace,
    signal,
    onPage: (rows, progress) => {
      totalRows.push(...rows)
      onProgress?.(progress)
    },
  })

  return totalRows
}

/**
 * Runs one moveTo, including the grace when it fails.
 *
 * INFO: A timeout of moveTo only means "no childList change arrived in the tbody within 1 second". The caller has just
 * confirmed with checkMovableTo that there are more pages in that direction, so concluding here that it is over would
 * send out a file without all the remaining pages and without a warning (next), or kill an export that could have been
 * completed before a single row was scraped (prev). Slow and finished are different events, so this waits longer, until
 * the table is really updated.
 *
 * STEP1 and STEP2 use the same function because their graces once drifted apart. Only next got a grace and prev threw
 * right at 1 second, so a user who pressed Export while looking at a later page saw 'fail to export' before the scrape
 * had even started. STEP3 still does not use this function: there a failed move is a nicety to be swallowed, so there
 * is no reason to wait for a grace.
 */
async function moveToWithGrace(direction: 'prev' | 'next', graceMs: number) {
  const beforeMove = { range: readPageRange(), tbodyHtml: readTbodyHtml() }

  try {
    await moveTo(direction)
    return
  } catch (e) {
    if (!(e instanceof Error && e.message === 'timeout')) {
      throw e
    }
  }

  const isMoved = await waitForPageMove(beforeMove, graceMs)

  if (!isMoved) {
    throw new Error(`timeout while moving to the ${direction === 'prev' ? 'previous' : 'next'} page`)
  }
}

/**
 * The paginator buttons and their `aria-label`. The classes are Angular Material's, like that of the range label, and
 * translators do not touch them. The text is English in every language of the console (measured).
 */
const PAGINATOR_BUTTON_LABELS = [
  ['mat-paginator button.mat-mdc-paginator-navigation-previous', 'Previous page'],
  ['mat-paginator button.mat-mdc-paginator-navigation-next', 'Next page'],
] as const

/**
 * Whether the browser's translator has changed this page. Either of the two means yes.
 *
 * - `<html>` has the marker of Google Translate, `translated-ltr` or `translated-rtl` (measured).
 * - The `aria-label` of a paginator button found by class is not English. This also catches translators that leave no
 *   marker. The `no prev button` seen in Edge has this shape (Edge's translation could not be measured).
 *
 * `<html lang>` is not looked at: translators do change it, but on the day the console starts to offer that language,
 * the exports of all its healthy users would be blocked. A button without an `aria-label` or without the class is no
 * evidence either: that is a change in the console and has to go out loudly as a general failure (`no prev button`).
 */
export function isPageTranslated(): boolean {
  const { classList } = document.documentElement

  if (classList.contains('translated-ltr') || classList.contains('translated-rtl')) {
    return true
  }

  return PAGINATOR_BUTTON_LABELS.some(([selector, english]) => {
    const label = document.querySelector(selector)?.getAttribute('aria-label')

    return typeof label === 'string' && label !== english
  })
}

function checkMovableTo(direction: string) {
  // INFO: The walk comes through here on every page, so it stops whether the page was translated at the start or the
  // translation was turned on along the way (the caller throws away what was written up to that page). Translators
  // change the aria-label of the two selectors below, so without this check it would be `no prev button`; that failure
  // came from an `<html lang>` the console does not serve.
  if (isPageTranslated()) {
    throw new PageTranslated()
  }

  if (direction === 'prev') {
    const prevButton = document.querySelector('mat-paginator button[aria-label="Previous page"]')

    if (!prevButton) {
      throw new Error('no prev button')
    }

    const canPrev = prevButton.getAttribute('aria-disabled') !== 'true'
    return canPrev
  } else if (direction === 'next') {
    const nextButton = document.querySelector('mat-paginator button[aria-label="Next page"]')

    if (!nextButton) {
      throw new Error('no next button')
    }

    const canNext = nextButton.getAttribute('aria-disabled') !== 'true'
    return canNext
  } else {
    throw new Error(`unknown direction: ${direction}`)
  }
}

function moveTo(direction: string) {
  const movePromise = new Promise<void>((resolve, reject) => {
    const observer = new MutationObserver((mutations) => {
      const childrenMutation = mutations.find((mutation) => mutation.type === 'childList')

      if (!childrenMutation) {
        return
      }

      resolve()
      observer.disconnect()
    })

    const tbody = document.querySelector('table tbody')

    if (!tbody) {
      throw new Error('no tbody')
    }

    observer.observe(tbody, { childList: true })

    const prevButton = document.querySelector(
      'mat-paginator button[aria-label="Previous page"]',
    ) as HTMLButtonElement | null
    const nextButton = document.querySelector(
      'mat-paginator button[aria-label="Next page"]',
    ) as HTMLButtonElement | null

    if (!prevButton || !nextButton) {
      reject(new Error('no navigation button'))
      return
    }

    if (direction === 'prev') {
      prevButton.click()
    } else if (direction === 'next') {
      nextButton.click()
    } else {
      reject(new Error(`unknown direction: ${direction}`))
    }
  })

  const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000))

  return Promise.race([movePromise, timeoutPromise])
}

const PAGE_RANGE_SELECTOR = 'mat-paginator .mat-mdc-paginator-range-label'

/** Reads the current range label drawn by the paginator as is (ko `1~3/3`, en `1 - 3 of 3`). */
function readPageRange() {
  const rangeEl = document.querySelector<HTMLDivElement>(PAGE_RANGE_SELECTOR)

  return rangeEl?.innerText.trim() ?? null
}

/**
 * The total number of rows according to the paginator label. null when it cannot be read.
 *
 * `getQueryResultCount` used to poll the same label for up to 60 seconds, but it had 0 callers. By the time an export
 * is done the label has been drawn, so there is no reason to wait, and throwing after a wait would kill an export in
 * order to check a finished scrape. So it is read only once, and a failure is null.
 */
export function readQueryResultCount(): number | null {
  const range = readPageRange()

  if (!range) {
    return null
  }

  const total = rangeLabelTotal(range)

  // INFO: There is a label but its number could not be read: the console has changed the shape of the label (the check
  // is off). Only the shape is sent, with `#` for digits.
  if (total === null) {
    reportConsoleMiss('range_label_unreadable', { shape: labelShape(range) })
  }

  return total
}

/**
 * The total number of rows according to the text of one range label. null when it cannot be read.
 * `readQueryResultCount` calls it with the first paginator label of the document, and since 2026-09-30 Firestore >
 * Indexes (indexes/page.ts) calls it with the paginator label **of its own card**: that page has two tables and can
 * have two labels. The labels of the indexes page had the same shape (measured: en ` 1 – 10 of 12 `, ko ` 1~6/6 `).
 */
export function rangeLabelTotal(range: string): number | null {
  // INFO: The range label has different separators and different words in each locale. Measured (2026-09-06, Chrome
  // 152, `fx_empty` of `firexport-test` with 3 rows opened in the same tab, changing only the UI language with the `hl`
  // parameter):
  //
  //   ko `1~3/3`   ja `1～3/3`   en `1 - 3 of 3`   es·pt `1 - 3 de 3`
  //   de `1–3 von 3`   fr `1 - 3 sur 3`   zh `1 - 3（共 3 项）`
  //
  // **The old code read what follows `/`, so it gave a value only for ko and ja.** For all the others it was null, so
  // the `count_missing` check had never once been on outside ko and ja. That check was added to catch a scrape that
  // skips whole pages.
  //
  // So instead of the separator, **the last of the groups of digits** is read as the total number of rows. All seven
  // locales above have three groups, start, end and total, with the total last. With fewer than three groups the label
  // has no place for a total, so it is null: this keeps the end value 50 of `1 - 50` or `1 - 50 / all` from being sent
  // as the total number of rows. **Not being able to read it is better than warning with a wrong number.**
  //
  // A digit separator joins digits into one group **only when exactly three digits follow it**. That way `3,000`,
  // `3.000` and `3 000` (NBSP) become 3000, while the two `3`s of `1 - 3 of 3` do not become 33. **Labels of 1000 rows
  // or more could not be measured**: the largest seed is `fx_paging` with 120 rows.
  //
  // In a locale that puts the total first, this would read the end value. There was none among the seven measured.
  const numbers = rangeLabelNumbers(range)

  if (numbers === null || numbers.length < 3) {
    return null
  }

  return numbers.at(-1) ?? null
}

/**
 * **The row range of this page** according to the range label: `{ start: 151, end: 200 }` for `151 - 200 of 7956`. null
 * when it cannot be read. On every page change STEP2 checks that it starts right after the end of the previous page
 * (streamQueryResult, 2026-10-22).
 *
 * The groups of digits are the same as in `rangeLabelTotal` (all seven measured locales have the order start, end,
 * total), and the start and the end are the first two. **It is null unless 1 ≤ start ≤ end ≤ total**: in a locale with
 * a different order of the groups (there was none among the seven measured), turning the check off is better than
 * reading wrong numbers as the range and stopping a healthy export. When the total comes first, it lands in the start
 * position and is larger than the end, so it is caught here.
 */
export function rangeLabelSpan(range: string): { start: number; end: number } | null {
  const numbers = rangeLabelNumbers(range)

  if (numbers === null || numbers.length < 3) {
    return null
  }

  const [start = 0, end = 0] = numbers
  const total = numbers.at(-1) ?? 0

  if (start < 1 || end < start || end > total) {
    return null
  }

  return { start, end }
}

/**
 * The groups of digits of a range label, from the front. A digit separator joins digits into one group **only when
 * exactly three digits follow it** (see the header comment of `rangeLabelTotal`). null when there are no digits.
 */
function rangeLabelNumbers(range: string): number[] | null {
  const groups = range.match(/\d+(?:[.,\u00a0\u202f\u2009 ]\d{3})*/g)

  if (groups === null) {
    return null
  }

  const numbers = groups.map((group) => Number.parseInt(group.replace(/\D/g, ''), 10))

  return numbers.every(Number.isFinite) ? numbers : null
}

/**
 * The position of **the `data` segment of the data tab** in the segments of a console URL path
 * (`url.pathname.split('/')`): that place in `/project/{p}/firestore/databases/{db}/data/…` (with or without the
 * multi-account prefix `/u/1/`). -1 when the path does not have that shape.
 *
 * **It is found by position, not by name** (2026-10-06). Five places used to do `indexOf('data')` or
 * `includes('data')`, and when the database ID was `data` (4 to 63 characters starting with a lowercase letter, so a
 * valid ID) they picked **the database segment**: in the Panel view of that database the copy icons and the go-to
 * controls were not attached, the URL of a go-to control lost its `data` segment, and the rules and indexes tabs
 * (`…/databases/data/rules`) were read as the data tab. A code review during the investigation of the back button found
 * it. `project`, `firestore` and `databases` can be database IDs too, but they come early in the path, so the first
 * occurrence is always the path's own. That is why only `project` is found by name.
 */
export function dataRouteIndex(segments: string[]): number {
  const project = segments.indexOf('project')

  if (
    project === -1 ||
    !segments[project + 1] ||
    segments[project + 2] !== 'firestore' ||
    segments[project + 3] !== 'databases' ||
    !segments[project + 4]
  ) {
    return -1
  }

  return segments[project + 5] === 'data' ? project + 5 : -1
}

/**
 * The URL of the disaster recovery tab of the database of a data tab URL (2026-11-02, 'Turn on 7 days' in document
 * history). It puts the segment of that tab in the place of the `data` segment; the multi-account prefix and the
 * database segment stay. null when it is not a data tab URL.
 *
 * The segment is **`disasterrecovery`** (no hyphen. Measured 2026-11-02: the link in the tab row is `href="#"`, and
 * pressing it leads to `…/databases/-default-/disasterrecovery`; a named database likewise ends up at
 * `…/databases/enerprise-mode/disasterrecovery`. pushState + popstate to this URL from the data tab shows that screen
 * without a refresh).
 */
export function disasterRecoveryHref(url: URL): string | null {
  const segments = url.pathname.split('/')
  const dataAt = dataRouteIndex(segments)

  if (dataAt < 0) {
    return null
  }

  const next = new URL(url.origin)
  next.pathname = [...segments.slice(0, dataAt), 'disasterrecovery'].join('/')

  return next.href
}

/**
 * Builds the database prefix as on the wire (`projects/{p}/databases/{db}`) from a console URL. null when it cannot.
 *
 * The console path is `/project/{p}/firestore/databases/{db}/data/...`. The default database is written `-default-` in
 * the URL and `(default)` on the wire (measured: the URLs in the test helpers and in real events all have that shape).
 * For a named database the name goes in as is. That was measured on 2026-09-24 (the Enterprise databases
 * `enerprise-mode` and `enter-mongo` of `firexport-test`: the URL segment and `databases/{db}` on the wire are the same
 * id). If this were wrong, not a single read key would match in that database, every row would be a cache miss and
 * `count_cache` would go out as 0. When it is `cache_miss` and `count_cache === 0`, suspect this place.
 *
 * The writing side does not look at the URL (saveData uses `document.name` from the wire as the key as is). Only the
 * reading side relies on the URL, because at export time the URL says for certain "what is being viewed now".
 */
export function readDatabasePrefix(url: URL): string | null {
  const segments = url.pathname.split('/')

  const projectAt = segments.indexOf('project')
  const databasesAt = segments.indexOf('databases')

  const project = projectAt >= 0 ? segments[projectAt + 1] : undefined
  const database = databasesAt >= 0 ? segments[databasesAt + 1] : undefined

  if (!project || !database) {
    return null
  }

  const decodedDatabase = decodeURIComponent(database)

  return `projects/${decodeURIComponent(project)}/databases/${decodedDatabase === '-default-' ? '(default)' : decodedDatabase}`
}

/**
 * The shape of a Firestore database ID: `(default)` or a named database (starts with a lowercase letter; lowercase
 * letters, digits and `-`; up to 63 characters).
 */
const DATABASE_ID_PATTERN = /^\(default\)$|^[a-z][a-z0-9-]{0,62}$/

/**
 * The ID of the database a console URL points to: the decoded `{db}` of `/project/{p}/firestore/databases/{db}/…` (with
 * or without the `/u/1/` prefix), with the console's `-default-` as `(default)` (measured 2026-09-30: the rules and
 * indexes pages use the same segment as the data tab). null when it is not in that place or does not have the shape of
 * a database ID (`DATABASE_ID_PATTERN`): it goes into a file name, so unknown characters are not let in.
 *
 * It is separate from `readDatabasePrefix` because it serves another purpose: that one is the front part of a cache key
 * (the segment after `databases`, wherever it is), and this one is for a file name (`firestoreConfigFileName`), so it
 * checks the position of the segments too.
 */
export function databaseIdOfConsoleUrl(url: URL): string | null {
  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')

  if (
    project === -1 ||
    !segments[project + 1] ||
    segments[project + 2] !== 'firestore' ||
    segments[project + 3] !== 'databases'
  ) {
    return null
  }

  let database: string

  try {
    database = decodeURIComponent(segments[project + 4] ?? '')
  } catch {
    return null
  }

  const id = database === '-default-' ? '(default)' : database

  return DATABASE_ID_PATTERN.test(id) ? id : null
}

/**
 * The file name the firebase CLI reads (2026-09-30). The `(default)` database keeps the CLI's default names
 * (`firestore.rules`, `firestore.indexes.json`), and a named database puts its ID in between
 * (`firestore.orders.rules`). That way files of several databases downloaded into one folder do not collide, and the
 * name can be written as is in `firestore[].rules` and `indexes` of `firebase.json`. **It is not translated** (it is a
 * file name). Not following the product's `firexport_${unix}` shape is deliberate: this file is not a table but input
 * for the CLI.
 */
export function firestoreConfigFileName(databaseId: string, kind: 'rules' | 'indexes.json'): string {
  return databaseId === '(default)' ? `firestore.${kind}` : `firestore.${databaseId}.${kind}`
}

/**
 * Normalizes scopeName from the URL to the shape `/collection/path`: one leading slash, no trailing slash. `/` is `''`.
 */
export function normalizeCollectionPath(scopeName: string): string {
  let collectionPath = scopeName

  if (!collectionPath.startsWith('/')) {
    collectionPath = `/${collectionPath}`
  }

  if (collectionPath.endsWith('/')) {
    collectionPath = collectionPath.slice(0, -1)
  }

  return collectionPath
}

/**
 * The cache key (`key`) that a table row points to and the path (`path`) to show to the user.
 *
 * - `collection`: path is `${collectionPath}/${Document ID}`.
 * - `collection_group`: path is the Document ID cell **as is**. It matches the wire key only if the console draws the
 *   full path with a leading slash in that column; this premise has not been confirmed in a browser yet. If it is a
 *   bare id, it is a cache miss as before, and the bare id stays in the error txt too.
 *
 * key is `${databasePrefix}/documents/${path}` (the same shape as DOCUMENT_NAME_PATTERN of saveData). null when
 * databasePrefix could not be read: no cache entry can match.
 *
 * `documentId` is the string scrapTable read from the raw text as is (before 2026-09-10 it went through detect/parse
 * and `'007'` became 7). Its type is `unknown` because of tables without the column; in that case it becomes
 * `'undefined'`.
 */
export function documentKeyFor({
  databasePrefix,
  scopeType,
  collectionPath,
  documentId,
}: {
  databasePrefix: string | null
  scopeType: string
  collectionPath: string
  documentId: unknown
}): { path: string; key: string | null } {
  const path = scopeType === 'collection_group' ? `${documentId}` : `${collectionPath}/${documentId}`

  return { path, key: documentKeyOf(databasePrefix, path) }
}

/**
 * The name of the document path column in the file. Only users who turned it on in the settings get it
 * (utils/exportOptions.ts).
 */
export const DOCUMENT_PATH_COLUMN = 'Document Path'

/**
 * A new row with `Document Path` (`users/u1/orders/o9`, without a leading slash) inserted right after `Document ID`.
 *
 * The path is `path` of `documentKeyFor` as is: the very path the cache key and the error txt use. It is not assembled
 * separately here (building the cache key in two places has already been a point of breakage in this repository). For
 * `collection_group` the console already draws `/parent/…/id` in the Document ID cell, so it is that value without the
 * leading slash.
 *
 * When the row has no `Document ID` (a known bug: a table without that column), nothing is inserted, so that a path
 * like `/users/undefined` is not made up. When the row already has a **real field** named `Document Path`, that is not
 * touched either: overwriting the user's value with our column is worse than not getting one column.
 */
export function withDocumentPath(
  entity: { [key: string]: any },
  { scopeType, collectionPath }: { scopeType: string; collectionPath: string },
): { [key: string]: any } {
  if (!Object.hasOwn(entity, 'Document ID') || Object.hasOwn(entity, DOCUMENT_PATH_COLUMN)) {
    return entity
  }

  const { path } = documentKeyFor({
    databasePrefix: null,
    scopeType,
    collectionPath,
    documentId: entity['Document ID'],
  })
  const next: { [key: string]: any } = {}

  for (const [key, value] of Object.entries(entity)) {
    next[key] = value

    if (key === 'Document ID') {
      next[DOCUMENT_PATH_COLUMN] = path.replace(/^\/+/, '')
    }
  }

  return next
}

/**
 * The names of the document time columns (2026-10-10): `createTime` and `updateTime`, which Firestore records for each
 * document, written in the style of our column names (`Document ID`, `Document Path`). The words were not changed, so
 * that the names can be found in the docs. They are file headers, so they are not translated.
 */
export const CREATE_TIME_COLUMN = 'Create Time'
export const UPDATE_TIME_COLUMN = 'Update Time'

/**
 * A new row with `Create Time` and `Update Time` inserted right after `Document ID` (after the path column when there
 * is one). The times are written in the selected timestamp format (`formatTimestamp`, the same shape as timestamps in
 * fields).
 *
 * The cases in which nothing is inserted are the same as for `withDocumentPath`: when the row has no `Document ID` (an
 * aggregation result), or when either of the two already exists as a **real field**, the row is not touched (the user's
 * value is not overwritten with our column, and the two go together). When the times are unknown (no `times`: a cache
 * miss), nothing is inserted. When only one is unknown, that cell is an empty string: with only one of the columns
 * present, the column order of the CSV would vary from row to row.
 */
export function withDocumentTimes(
  entity: { [key: string]: any },
  times: DocumentTimes | undefined,
  format: TimestampFormat,
): { [key: string]: any } {
  if (
    times === undefined ||
    !Object.hasOwn(entity, 'Document ID') ||
    Object.hasOwn(entity, CREATE_TIME_COLUMN) ||
    Object.hasOwn(entity, UPDATE_TIME_COLUMN)
  ) {
    return entity
  }

  const anchor = Object.hasOwn(entity, DOCUMENT_PATH_COLUMN) ? DOCUMENT_PATH_COLUMN : 'Document ID'
  const next: { [key: string]: any } = {}

  for (const [key, value] of Object.entries(entity)) {
    next[key] = value

    if (key === anchor) {
      next[CREATE_TIME_COLUMN] = times.createTime === null ? '' : formatTimestamp(times.createTime, format)
      next[UPDATE_TIME_COLUMN] = times.updateTime === null ? '' : formatTimestamp(times.updateTime, format)
    }
  }

  return next
}

/**
 * The shape of one cache key: `${databasePrefix}/documents/${path}` (DOCUMENT_NAME_PATTERN of saveData). null when the
 * prefix could not be read. **This is the only place that knows this shape**: a single document in the Panel view
 * (panelDoc.ts) reads the same cache too, so with two copies, fixing only one would silently turn everything into cache
 * misses.
 */
export function documentKeyOf(databasePrefix: string | null, path: string): string | null {
  return databasePrefix === null ? null : `${databasePrefix}/documents/${path.replace(/^\/+/, '')}`
}

/**
 * The reverse of `documentKeyOf`: the document path (`aaa/abc`, without a leading slash) from `document.name` on the
 * wire. null when it does not have that shape. Used for the results of the Enterprise query editor
 * (firestore/pipeline.ts), where the path comes from the name in the result and not from the URL. It is kept next to
 * the other one so that the shape of the name is known in one place.
 *
 * **It cuts by position**: it must not look for the first `/documents/`. An id cannot contain `/`, but an id **itself**
 * can be `documents` (a valid name by the rules for database ids). What follows the four segments of
 * `projects/{p}/databases/{db}/documents/` is the path.
 */
export function documentPathOfKey(key: string): string | null {
  return /^projects\/[^/]+\/databases\/[^/]+\/documents\/(.+)$/s.exec(key)?.[1] ?? null
}

/**
 * The key of one collection. It has **the same shape** as a document key, except that the last segment is a collection
 * id. The document ID list of the Panel view (firestore/documentList.ts) comes in under this key.
 *
 * There is one reason why this function is next to `documentKeyOf`, the same one for which the header comment of that
 * function says "this is the only place that knows this shape": with the collection version written separately in
 * another file, fixing only one of them would make the lists silently never match (and unlike a cache miss, here
 * **nothing appears at all**).
 */
export function collectionKeyOf(databasePrefix: string | null, collectionPath: string): string | null {
  return documentKeyOf(databasePrefix, collectionPath)
}

/**
 * The number of documents cached under the current scope. This is the value of `count_cache`.
 *
 * The cache is no longer emptied when the URL changes, so the size of the whole store became a number unrelated to "the
 * collection being viewed". Sending that number as is would break every cross-check on the Mixpanel side, such as "when
 * it is `cache_miss` and `count_cache === count_table`, the read key is off". So the count is narrowed to the scope:
 *
 * - `collection`: documents directly under `${prefix}/documents${collectionPath}/` (documents of subcollections
 *   excluded)
 * - `collection_group`: documents whose parent collection id is scopeName
 *
 * The way to read it is unchanged: normally it equals `count_table`.
 */
export function countCachedInScope(cache: { [name: string]: unknown }, scope: ExportScope): number {
  return listCachedInScope(cache, scope).length
}

/**
 * What is needed to assemble the read key and to narrow the cache to the scope. useApp reads all of it from the URL.
 */
export type ExportScope = {
  databasePrefix: string | null
  scopeType: string
  collectionPath: string
  scopeName: string
}

/**
 * The cache entries under the current scope. Kept in one place so that `countCachedInScope` and `sampleIntegrity` use
 * the same boundary: building the cache key in two places has already been a point of breakage in this repository.
 *
 * `id` has the shape to compare with the Document ID cell of the table. For `collection` it is the last segment; for
 * `collection_group` it is the full path with a leading slash, the way the console draws it in that column (the
 * counterpart of `documentKeyFor`).
 */
function listCachedInScope(
  cache: { [name: string]: unknown },
  { databasePrefix, scopeType, collectionPath, scopeName }: ExportScope,
): Array<{ name: string; id: string }> {
  if (databasePrefix === null) {
    return []
  }

  const documentsRoot = `${databasePrefix}/documents`
  const entries: Array<{ name: string; id: string }> = []

  if (scopeType === 'collection_group') {
    const groupId = scopeName.replace(/^\/+|\/+$/g, '')

    for (const name of Object.keys(cache)) {
      if (!name.startsWith(`${documentsRoot}/`)) {
        continue
      }

      const path = name.slice(documentsRoot.length + 1)
      const segments = path.split('/')

      if (segments.length >= 2 && segments.length % 2 === 0 && segments[segments.length - 2] === groupId) {
        entries.push({ name, id: `/${path}` })
      }
    }

    return entries
  }

  const collectionRoot = `${documentsRoot}${collectionPath}/`

  for (const name of Object.keys(cache)) {
    if (name.startsWith(collectionRoot) && !name.slice(collectionRoot.length).includes('/')) {
      entries.push({ name, id: name.slice(collectionRoot.length) })
    }
  }

  return entries
}

export type ExportIntegrity = 'ok' | 'rows_missing' | 'cache_miss' | 'cache_partial' | 'total_unreadable' | 'aggregate'

/**
 * Fixes the rule for reading `count_*` inside the event.
 *
 * If a person has to look through seven counters to know whether all is well, nobody does: that is what happened to
 * `count_partial` for 21 months, and to `count_expected` all along outside ko and ja. The verdict has to be sent as a
 * single property for Mixpanel to split it in one go.
 *
 * **That `'ok'` and `'total_unreadable'` are different values is the heart of this function.** When `count_expected`
 * cannot be read, `count_missing` is not computed and is set to 0. Folded into one value, "no rows are missing" and
 * "could not be measured" could not be told apart, and that confusion is exactly the breakage the investigation of
 * 2026-09-06 dug up. That is why this must not be a boolean.
 *
 * The order is **what really happened to the file**. When several signals are present at once, only the topmost is
 * chosen: the value has to be a single one for a Mixpanel breakdown to split, and the other signals are still there in
 * the raw `count_*` values. **`aggregate` is the only exception**: its count is not sent in the event, so when it loses
 * to a verdict above, it can only be guessed from `query` (the COUNT clause).
 *
 * 1. `rows_missing`: rows are missing from the file entirely. The worst
 * 2. `cache_miss`: not a single cell of the row was restored (advanced is notified by the error txt)
 * 3. `cache_partial`: only some columns could not be restored
 * 4. `total_unreadable`: there is no bad signal, but the check could not be made
 * 5. `aggregate`: the row count check ran, but there is nothing to compare with the cache. It is a COUNT aggregation
 *    result, a number and not documents (`aggregate` in merge.ts, 2026-10-22). It is kept apart from `ok` for the same
 *    reason as `total_unreadable`: "compared and it matched" is not "there was nothing to compare". It is not a bad
 *    signal
 * 6. `ok`: the check ran and there is no bad signal
 *
 * **`count_absentField` is not looked at.** It means that the schema of the collection is sparse, which is not a
 * breakage.
 *
 * **The plan makes no difference.** basic does not use the cache for the file, so `cache_*` has not spoiled the result
 * of that user. It is counted all the same, following the existing decision that the classification loop comes before
 * the branch on the plan and the counters themselves already ignore the plan. The event also carries
 * `plan`/`licensed`/`isTrial`, so splitting by plan is free on the Mixpanel side.
 *
 * When it is `cache_miss` and `count_cache === count_table`, responses were not missed by the interception; **the read
 * key is off** (in a collection_group whose Document ID cell is a bare id). That diagnosis is not made here: this
 * function only picks the raw signal, and the cross-check is done in Mixpanel.
 */
export function judgeExportIntegrity(counts: {
  expected: number | null
  missing: number
  noCache: number
  partial: number
  /**
   * The number of rows not compared with the cache because they are an aggregation result (`aggregateCount` in
   * merge.ts). Callers outside the query builder do not pass it.
   */
  aggregate?: number
}): ExportIntegrity {
  if (counts.missing > 0) {
    return 'rows_missing'
  }

  if (counts.noCache > 0) {
    return 'cache_miss'
  }

  if (counts.partial > 0) {
    return 'cache_partial'
  }

  // INFO: This is reached only when there is not a single bad signal. When the label could not be read, missing is 0 by
  // construction, so the first branch above could not apply. This is the place that tells 'quiet, so ok' from 'quiet
  // because it could not be measured'.
  if (counts.expected === null) {
    return 'total_unreadable'
  }

  if ((counts.aggregate ?? 0) > 0) {
    return 'aggregate'
  }

  return 'ok'
}

/** The limit of sampled rows sent with one verdict. Mixpanel cuts a property off at 8KB. */
const MAX_SAMPLED_ROWS = 3

/**
 * The limit of page records sent with rows_missing / total_unreadable. One line is a few dozen bytes, so it fits into
 * 8KB.
 */
const MAX_SAMPLED_PAGES = 50

/** Mixpanel cuts a string at 255 bytes. */
const MAX_COLUMNS_BYTES = 255

/**
 * **Why** a row was not found in the cache. This can only be told at export time, when both the rows of the table and
 * the cache are at hand.
 *
 * On 2026-09-10 there was also `id_parse` here (parsing changed the ID), but on the same day the Document ID stopped
 * being parsed, so it became unreachable and was removed.
 *
 * - `id_text`: the raw DOM text (`textContent`) has the whole wire ID, but the value we used as the ID differs. Either
 *   the template spaces differ from what was measured and the table fell back to `innerText.trim()`
 *   (`hasIntactIdPadding`), or the shape being stripped is wrong. If this value appears, the console template has
 *   changed.
 * - `id_render`: the raw text the console drew already differs from the wire ID. There was not a single case in the
 *   measurement of 2026-09-10: the console draws the ID unchanged. Recorded only when there is a cached document that
 *   matches when whitespace is ignored.
 * - `no_id`: the table has no `Document ID` column. A COUNT aggregation result has that shape, but since 2026-10-22
 *   that row is not a miss when the query is a COUNT (the verdict `aggregate`). If this value appears after that, the
 *   column has disappeared from a table that is not an aggregation (a change in the console template), or it is an
 *   aggregation in a query grammar we do not know.
 * - `no_prefix`: the database prefix could not be built from the URL, so no row could match the cache.
 * - `not_cached`: there is no cached document to match within the scope. The document never got into the cache.
 */
export type MissCause = 'id_text' | 'id_render' | 'no_id' | 'no_prefix' | 'not_cached'

type ScrapedRow = { [key: string]: any }

/**
 * The shape sent to Mixpanel. All of them exist only when the verdict is not ok. **No values of a row or a document**:
 * only document IDs, field names, labels and counts. (Until 2026-12-23 the first row and its cached document went along
 * whole, as `integrity_row` and `integrity_document`.)
 */
export type IntegritySample = {
  /**
   * One line per row (or per page). A list of objects **without nesting**: Mixpanel does not accept nesting in a list
   * of objects.
   */
  integrity_samples?: Array<{ [key: string]: string | number | null }>
  /** Only for `cache_miss`. The number of rows per cause, over all miss rows. */
  integrity_causes?: Partial<Record<MissCause, number>>
}

/**
 * When integrity is not ok, picks and sends **the rows that caused the verdict**. When it is ok, the object is empty:
 * nothing is sent.
 *
 * It used to send always the first row (`sample_row`) and its cached document (`sample_document`), whatever the
 * verdict. So for a cache_miss of 1 row, the missing row was usually outside the sample and the cause could not be
 * found. A sample has to be the row that points at the reason:
 *
 * - `cache_miss`: miss rows, up to 3, picking those with different causes (`MissCause`) first. Each row carries the
 *   three stages its ID went through, side by side: the raw text the console drew (`id_dom`) → the value we used as the
 *   ID (`id_read`, the ID in the cache key) → the wire ID of the matched cached document (`id_cached`). The place where
 *   it changed is the cause. With the cause `no_id` those three are all empty, so the first column names of the table go
 *   along instead (`columns`): they tell which table had no `Document ID`.
 * - `cache_partial`: up to 3 partially merged rows. The columns that have a value on screen but were missing from the
 *   cached document (`keys`), and the keys the cached document really has (`cached_keys`). Column names that differ
 *   from the wire field names show up here.
 * - `rows_missing` / `total_unreadable`: the rows in question are not at hand (they are missing, or could not be
 *   counted). Instead, each page carries its raw label and the numbers of rows kept and dropped. The place where the
 *   label ranges skip is the missing page, and when the number of dropped rows equals the shortfall, the rows were
 *   dropped rightly. When the label could not be read, its raw text is the cause.
 *
 * ID strings are wrapped with `quoteVisible`: if `"186 "` and `"186"` looked the same on screen, this sample would be
 * useless.
 */
export function sampleIntegrity({
  integrity,
  trace,
  cache,
  scope,
  misses,
  partials,
  matchedKeys,
}: {
  integrity: ExportIntegrity
  trace: ScrapeTrace
  cache: { [name: string]: CachedDocument }
  scope: ExportScope
  /** The rows not found in the cache and their positions in the table. */
  misses: Array<{ index: number; row: ScrapedRow }>
  /**
   * Partially merged rows, their cached documents, and the columns that have a value on screen but were not in the
   * cache.
   */
  partials: Array<{ index: number; row: ScrapedRow; document: CachedDocument; keys: string[] }>
  /**
   * The cache keys matched by any row. Used to leave out documents that already have an owner when looking for matches.
   */
  matchedKeys: Set<string>
}): IntegritySample {
  if (integrity === 'rows_missing' || integrity === 'total_unreadable') {
    return {
      integrity_samples: trace.pages.slice(0, MAX_SAMPLED_PAGES).map((page) => ({
        label: page.label === null ? null : quoteVisible(page.label),
        rows: page.rows,
        dropped: page.dropped,
      })),
    }
  }

  if (integrity === 'cache_partial') {
    return {
      integrity_samples: partials.slice(0, MAX_SAMPLED_ROWS).map((partial) => ({
        index: partial.index,
        id_read: quoteId(partial.row['Document ID']),
        keys: JSON.stringify(partial.keys),
        cached_keys: JSON.stringify(Object.keys(partial.document.fields)),
      })),
    }
  }

  if (integrity !== 'cache_miss') {
    return {}
  }

  const orphans = listCachedInScope(cache, scope).filter((entry) => !matchedKeys.has(entry.name))
  const diagnoses = diagnoseMisses({ misses, orphans, trace, hasPrefix: scope.databasePrefix !== null })

  const causes: Partial<Record<MissCause, number>> = {}

  for (const { cause } of diagnoses) {
    causes[cause] = (causes[cause] ?? 0) + 1
  }

  // INFO: Picks those with different causes first. With 1538 not_cached rows and 1 id_text row, a sample that takes the
  // first three would never show that one row.
  const picked: number[] = []
  const seenCauses = new Set<MissCause>()

  for (const [i, { cause }] of diagnoses.entries()) {
    if (picked.length >= MAX_SAMPLED_ROWS) {
      break
    }

    if (!seenCauses.has(cause)) {
      seenCauses.add(cause)
      picked.push(i)
    }
  }

  for (const i of diagnoses.keys()) {
    if (picked.length >= MAX_SAMPLED_ROWS) {
      break
    }

    if (!picked.includes(i)) {
      picked.push(i)
    }
  }

  return {
    integrity_samples: picked.flatMap((i) => {
      const miss = misses[i]
      const diagnosis = diagnoses[i]

      if (!miss || !diagnosis) {
        return []
      }

      const texts = trace.idTexts.get(miss.row)

      return [
        {
          index: miss.index,
          cause: diagnosis.cause,
          id_dom: texts ? quoteVisible(texts.raw) : null,
          id_read: quoteId(miss.row['Document ID']),
          id_cached: diagnosis.cached ? quoteVisible(diagnosis.cached.id) : null,
          ...(diagnosis.cause === 'no_id' ? { columns: firstColumns(miss.row) } : {}),
        },
      ]
    }),
    integrity_causes: causes,
  }
}

/** The first column names of a row as a JSON array, as many as fit into one Mixpanel string. */
function firstColumns(row: ScrapedRow): string {
  const encoder = new TextEncoder()
  let text = '[]'
  const columns: string[] = []

  for (const column of Object.keys(row)) {
    columns.push(column)

    const next = JSON.stringify(columns)

    if (encoder.encode(next).length > MAX_COLUMNS_BYTES) {
      break
    }

    text = next
  }

  return text
}

/**
 * The cause and the matched cached document for each miss row. A match is looked for only among the cached documents in
 * the scope that **no row has matched** (`orphans`): matching a document that already belongs to another row would be
 * making up a cause.
 *
 * It runs in two passes. First it takes every match whose text is **exactly** the wire ID, and only what is left is
 * matched loosely. In a single pass, with three documents that are loosely the same, such as `' 186'`, `'186 '` and
 * `'186\u00a0'`, an earlier row would take the exact match of a later one.
 *
 * The raw DOM text has one template space on each side (`textContent` is `' ' + ID + ' '`, measured 2026-09-10 in the
 * Korean console, all 33 rows of `fx_idshapes`). So before comparing with the raw text, that one space on each side is
 * stripped. If it does not have the shape to strip, the raw text is compared as is, and a loose match is decided by
 * "does only whitespace remain when the ID is removed from the raw text".
 */
function diagnoseMisses({
  misses,
  orphans,
  trace,
  hasPrefix,
}: {
  misses: Array<{ index: number; row: ScrapedRow }>
  orphans: Array<{ name: string; id: string }>
  trace: ScrapeTrace
  hasPrefix: boolean
}): Array<{ cause: MissCause; cached: { name: string; id: string } | null }> {
  const diagnoses = misses.map(({ row }) => ({
    cause: (!hasPrefix ? 'no_prefix' : Object.hasOwn(row, 'Document ID') ? 'not_cached' : 'no_id') as MissCause,
    cached: null as { name: string; id: string } | null,
  }))

  if (!hasPrefix) {
    return diagnoses
  }

  const used = new Set<string>()
  const byId = new Map(orphans.map((orphan) => [orphan.id, orphan]))

  for (const [i, { row }] of misses.entries()) {
    const texts = trace.idTexts.get(row)
    const diagnosis = diagnoses[i]

    if (!texts || !diagnosis || diagnosis.cause !== 'not_cached') {
      continue
    }

    // INFO: There is no match equal to the value we used as the ID (texts.text): if there were, the key would have
    // matched. So only the raw side is compared: the raw text without the template spaces, then the raw text as is.
    for (const candidate of [unpad(texts.raw), texts.raw]) {
      const orphan = byId.get(candidate)

      if (orphan && !used.has(orphan.name)) {
        used.add(orphan.name)
        diagnosis.cause = 'id_text'
        diagnosis.cached = orphan
        break
      }
    }
  }

  const byLooseId = new Map<string, Array<{ name: string; id: string }>>()

  for (const orphan of orphans) {
    if (used.has(orphan.name)) {
      continue
    }

    const loose = looseId(orphan.id)
    const bucket = byLooseId.get(loose)

    if (bucket) {
      bucket.push(orphan)
    } else {
      byLooseId.set(loose, [orphan])
    }
  }

  for (const [i, { row }] of misses.entries()) {
    const diagnosis = diagnoses[i]

    if (diagnosis?.cause !== 'not_cached') {
      continue
    }

    const texts = trace.idTexts.get(row)
    const orphan = byLooseId
      .get(looseId(texts?.text ?? `${row['Document ID']}`))
      ?.find((candidate) => !used.has(candidate.name))

    if (orphan) {
      used.add(orphan.name)
      diagnosis.cause = texts !== undefined && isOnlyPadding(texts.raw, orphan.id) ? 'id_text' : 'id_render'
      diagnosis.cached = orphan
    }
  }

  return diagnoses
}

/**
 * Strips one template space from each side of what the console put in the Document ID cell. Only when both are there:
 * spaces of the ID itself are not touched. Measured (2026-09-10, Korean console, all 33 rows of `fx_idshapes`):
 * textContent is `' ' + ID + ' '`.
 */
function unpad(raw: string): string {
  return raw.length >= 2 && raw.startsWith(' ') && raw.endsWith(' ') ? raw.slice(1, -1) : raw
}

/**
 * Whether the Document ID cells of this table are drawn in the measured shape (`' ' + ID + ' '`). **The export relies
 * on this contract**: if it holds, the raw text with one space stripped from each side is the ID; if it does not, the
 * stripped value is wrong in every row.
 *
 * It can be measured only with IDs without whitespace: the textContent of such a cell has to be exactly
 * `' ' + ID + ' '`. When **at least half** of those have that shape, the contract is taken to hold. It is not 'all'
 * because an ID with a space or NBSP at either end also looks like an ID without whitespace when measured, but does not
 * fit the shape. When there is no cell to measure, the measured shape is trusted.
 *
 * When it is broken (the console template has changed), the caller falls back to `innerText.trim()` as before. Then
 * only IDs with spaces are wrong again and the rest are fine; in the verdict samples those rows show up as `id_text`.
 */
function hasIntactIdPadding(cells: Array<{ raw: string }>): boolean {
  let measurable = 0
  let intact = 0

  for (const { raw } of cells) {
    const core = raw.trim()

    if (core === '' || /\s/.test(core)) {
      continue
    }

    measurable += 1

    if (raw === ` ${core} `) {
      intact += 1
    }
  }

  return measurable === 0 || intact * 2 >= measurable
}

/**
 * The column names of the table: **the raw text the console drew with only one template space stripped from each
 * side**, the same as for the Document ID cell.
 *
 * `innerText.trim()` removes the leading and trailing spaces of the name itself and collapses consecutive spaces, tabs
 * and line breaks into one space. A column with such a name **never matches** the key of the cached document: advanced
 * fails to restore only that column, the file keeps the values the console drew, and the export goes out as
 * `cache_partial`. A field name with a trailing space (`"suspended "`) is such a case. The column name in the file also
 * differed from the original by that much, whatever the plan.
 *
 * Measured (2026-09-23, Chrome 153.0.8010.53, Korean console, `bigcoll` with 3 columns): the textContent of a th is
 * `' ' + name + ' '` and its only child is one text node (the same shape as the Document ID cell).
 * `table.headerTextPadding` of Tier 1 holds that shape as a contract.
 */
function readHeaderNames(table: HTMLTableElement): string[] {
  return readHeaderNamesOf(Array.from(table.querySelectorAll('th')))
}

/**
 * The field names in the result table of the query builder, for the field suggestions of the quick query form
 * (2026-10-27 QA, quickQuery/QuickQueryButton.tsx). The suggestions used to be empty, so the names had to be typed from
 * memory even though `active`, `name` and `price` were visible in the result table (observed). The names are read with
 * `readHeaderNames` (which keeps the spaces of the name itself). Without a `Document ID` column it is not a table of
 * documents: the column of a COUNT result is the alias of the aggregation. Names with a dot are left out, because in
 * the field of a quick query they are read as a nested path. Without a table the list is empty.
 */
export function readResultFieldNames(): string[] {
  const table = document.querySelector<HTMLTableElement>('f7e-query-view table')
  const header = table === null ? [] : readHeaderNames(table)

  if (!header.includes('Document ID')) {
    return []
  }

  const names: string[] = []

  for (const name of header) {
    if (name !== 'Document ID' && name.trim() !== '' && !name.includes('.') && !names.includes(name)) {
      names.push(name)
    }
  }

  return names
}

/**
 * The body of `readHeaderNames`, which takes the header cells directly. The Enterprise editor table
 * (`scrapPipelineTable`) passes them without the ⋮ menu column: its header is a `cdk-visually-hidden` "Actions"
 * **without** template spaces, so if it were counted too, in a small table with a few fields that single vote would
 * flip the verdict, every column would fall back to `innerText.trim()`, and the spaces of the names themselves would be
 * lost.
 */
function readHeaderNamesOf(cells: HTMLTableCellElement[]): string[] {
  const raws = cells.map((th) => th.textContent ?? '')
  const texts = cells.map((th) => th.innerText.trim())

  return hasIntactHeaderPadding(raws, texts) ? raws.map(unpad) : texts
}

/**
 * Whether the headers of this table are drawn in the measured shape (`' ' + name + ' '`). **If this is wrong, the
 * column names are wrong in every row**, so the names are stripped only when it holds, and otherwise it falls back to
 * `innerText.trim()` as before. Then only names with spaces are wrong again, as before, and the rest are fine. The same
 * rule as `hasIntactIdPadding`.
 *
 * It looks at two things.
 *
 * 1. **Whether the stripped value equals the text on screen in content.** When textContent contains something that is
 *    not in innerText, such as the text of an icon, stripping changes the name entirely. When even one column is like
 *    that, the whole table is given up; only differences in whitespace are tolerated (innerText collapses it,
 *    textContent does not).
 * 2. **Whether at least half of the measurable headers have that shape.** A column whose own name has leading or
 *    trailing spaces can be measured but does not fit the shape, and that column is the very one this function is meant
 *    to save.
 */
function hasIntactHeaderPadding(raws: string[], texts: string[]): boolean {
  let measurable = 0
  let intact = 0

  for (const [i, raw] of raws.entries()) {
    if (collapseSpaces(unpad(raw)) !== collapseSpaces(texts[i] ?? '')) {
      return false
    }

    const core = raw.trim()

    if (core === '') {
      continue
    }

    measurable += 1

    if (raw === ` ${core} `) {
      intact += 1
    }
  }

  return measurable > 0 && intact * 2 >= measurable
}

/**
 * Collapses runs of whitespace into one space. Does to the raw text the collapsing that innerText does on screen, so
 * that **only the content** is compared.
 */
function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Whether only whitespace remains when the ID is removed once from the raw DOM text, that is, whether the raw text
 * contains the whole ID.
 */
function isOnlyPadding(raw: string, id: string): boolean {
  const at = raw.indexOf(id)

  return at >= 0 && `${raw.slice(0, at)}${raw.slice(at + id.length)}`.trim() === ''
}

/**
 * Removes all whitespace. It erases the one remaining way in which the screen can change an ID (whitespace handling)
 * from both sides alike, leaving only the question "was it the same ID originally". The other way, number parsing, went
 * away when the Document ID stopped being parsed (2026-09-10).
 */
function looseId(text: string): string {
  return text.replace(/\s+/g, '')
}

/** The Document ID of a row for a sample. null when it is not a string (when there is no column). */
function quoteId(value: unknown): string | null {
  return typeof value === 'string' ? quoteVisible(value) : null
}

/**
 * @internal Exported for tests only. At runtime it is not used outside this module.
 *
 * Wraps the text in quotes and spells out invisible characters as `\uXXXX`. JSON.stringify escapes only control
 * characters and leaves NBSP, ZWSP and BOM as they are: if `"186\u00a0"` (NBSP) looked exactly like `"186 "` on the
 * Mixpanel screen, this sample could not tell apart what it is there to tell apart. An ordinary space (U+0020) is
 * visible inside the quotes, so it stays.
 */
export function quoteVisible(text: string): string {
  return JSON.stringify(text).replace(/(?! )[\p{Z}\p{C}]/gu, (char) => {
    const codePoint = char.codePointAt(0) ?? 0
    const hex = codePoint.toString(16)

    return codePoint > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`
  })
}

function readTbodyHtml() {
  return document.querySelector('table tbody')?.innerHTML ?? null
}

/**
 * After moveTo has timed out, checks whether the page really changed.
 *
 * When the table is updated, it has changed: the signal the scrape really has to wait for is the table, not the label.
 * Judging by the label alone would scrape the table once more while it still shows the previous page.
 *
 * INFO: When the table is still the same after the grace, the label is looked at last. If the label moved, the page
 * changed but has the same content; if even the label is the same, the console has stalled. If there is no label at
 * all, both are null and the result is false: there is no ground to say that the page changed, so the caller throws
 * instead of silently cutting off.
 */
async function waitForPageMove(before: { range: string | null; tbodyHtml: string | null }, graceMs: number) {
  const startedAt = Date.now()

  while (Date.now() - startedAt < graceMs) {
    if (readTbodyHtml() !== before.tbodyHtml) {
      return true
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  return readPageRange() !== before.range
}

/**
 * @internal Exported for tests only. At runtime it is not used outside this module.
 *
 * When `trace` is passed, the raw text of the Document ID cell of each row and the label, the number of rows kept and
 * the number of rows dropped of this page are recorded there. The return value is the same with or without it.
 */
export function scrapTable(trace?: ScrapeTrace) {
  const table = document.querySelector('table')

  if (!table) {
    throw new Error('no table')
  }

  // INFO: Like the Document ID cell, column names are read from the raw text the console drew with only one template
  // space stripped from each side (readHeaderNames). innerText.trim() removes the spaces of the name itself too, so
  // such a field did not match the key of the cached document and the column name in the file differed from the
  // original. In a table with a broken shape, that function falls back.
  const header = readHeaderNames(table)
  const rowEls = Array.from(table.querySelectorAll('tbody tr'))

  const rows: { [key: string]: any }[] = []
  /**
   * The rows kept and the two texts of their Document ID cells. The ID values are decided after the whole table has
   * been seen (hasIntactIdPadding).
   */
  const idCells: Array<{ row: { [key: string]: any }; text: string; raw: string }> = []
  let dropped = 0

  for (const rowEl of rowEls) {
    const cells = Array.from(rowEl.querySelectorAll('td'))
    const row: { [key: string]: any } = {}
    /**
     * Whether at least one of the cells in this row that have a name to export has text. Used to decide whether to drop
     * the row.
     */
    let hasContent = false
    let idCell: { text: string; raw: string } | undefined

    for (const [i, cell] of cells.entries()) {
      // INFO: Subcollections are not supported yet. Skipped.
      if (
        (cell.childNodes.length === 1 && cell.childNodes[0]?.nodeType === Node.COMMENT_NODE) ||
        cell.querySelector('button') !== null
      ) {
        continue
      }

      const key = header[i]

      // INFO: A column without a header has no name to export, so it is skipped. The same goes for an empty string
      // header: filtering out only `undefined` would create a nameless key, `row['']`, and since a Firestore field name
      // cannot be an empty string, no cached document has that key and every row would be counted as partial.
      if (!key) {
        continue
      }

      const cellText = cell.innerText.trim()

      if (cellText !== '') {
        hasContent = true
      }

      // INFO: The Document ID is not passed to detect/parse: its value is filled in below from the raw text, and here
      // only the key order is reserved. When it was still parsed, '000111' became 111, '"q"' became 'q' and 'true'
      // became true, so the cache key was off and the ID in the file was wrong too (2026-09-10).
      if (key === 'Document ID') {
        // INFO: Only the first one is the ID (2026-12-23). A later column with this header is a document field of the same
        // name: taken for the ID, its value would go into the cache key, the file and the failed-check sample.
        if (idCell !== undefined) {
          continue
        }

        idCell = { text: cellText, raw: cell.textContent ?? '' }
        row[key] = cellText
        continue
      }

      let value: unknown

      try {
        const type = detect(cellText)
        value = parse(cellText, type)
      } catch {
        value = cellText
      }

      row[key] = value
    }

    // INFO: Drops the empty placeholder rows the console draws. The check looks at **the raw cell text, not the parsed
    // values**. It used to be `value === 0`, a stand-in from the days when an empty cell was parsed as 0. Moving to a
    // comparison of the parsed value with `''` would repeat the same mistake: a real empty string field is also parsed
    // to `''` from its `""` cell, so a document whose fields are all empty strings would disappear entirely.
    //
    // A row without a single contributing cell (a row without keys) is caught here too. The old check relied on
    // `[].every()` being true; now hasContent stays false and the result is the same.
    if (!hasContent) {
      dropped += 1
      continue
    }

    if (idCell !== undefined) {
      idCells.push({ row, ...idCell })
    }

    rows.push(row)
  }

  // INFO: The Document ID is read from the raw text the console drew with only one template space stripped from each
  // side. innerText.trim() collapses or removes the spaces of the ID itself too ('186 ' → '186', 'a b' → 'a b'), which
  // made both the cache key and the file wrong. The stripping relies on the measured template shape, so when that shape
  // is broken in this table, it falls back as before.
  const isPaddingIntact = hasIntactIdPadding(idCells)

  for (const { row, text, raw } of idCells) {
    const id = isPaddingIntact ? unpad(raw) : text

    row['Document ID'] = id
    trace?.idTexts.set(row, { text: id, raw })
  }

  const [firstRow] = rows

  if (
    rows.length === 1 &&
    firstRow !== undefined &&
    (Object.keys(firstRow).length === 0 ||
      (Object.keys(firstRow).length === 1 && Object.keys(firstRow)[0] === 'Document ID'))
  ) {
    trace?.pages.push({ label: readPageRange(), rows: 0, dropped: dropped + 1 })
    return []
  }

  trace?.pages.push({ label: readPageRange(), rows: rows.length, dropped })

  return rows
}

/**
 * Scrapes one page of the result table of the Enterprise query editor (`f7e-data-table`) (2026-09-24). basic uses it:
 * like `scrapTable` on Standard, it exports **the text the console drew**.
 *
 * It differs from the table of the query builder in that each column **states its role with a class** (measured, both
 * Native and Mongo):
 *
 * - A field column is `mat-column-field_{name}`. The name is read from the header text (`readHeaderNames`, with the
 *   same template space rule).
 * - The last one, `mat-column-action`, is the ⋮ menu of each document. Its header is a `cdk-visually-hidden` "Actions"
 *   and its cells have only a button, so it is dropped.
 * - The one other column (with a number, like `mat-column-fbc_6` or `fbc_9`) **identifies the result**. For Native its
 *   header is "document name" in the console's language (this column **is translated**, unlike the English 'Document
 *   ID' of the query builder) and its cells are quoted paths such as `"/aaa/abc"`. For Mongo its header is `__id` and
 *   its cells are `ObjectId(66f2…)` or `"coJR…"`. The header text differs per language, so the column is **found by
 *   class**, and we decide its name in the file: for Native `Document ID` as in the query builder (the full path with a
 *   leading slash, like a collection group result), for Mongo `_id`. An aggregation result does not have this column.
 *
 * A quoted ID is decoded as a JSON string, because the console draws string values like JSON (`"a"`). When decoding
 * fails, the text is kept as is. This is the only table in the DOM document (measured 2026-09-24: 1 `table`). The
 * harnesses that copy the rules of the query builder (console-probe and others) do not know this function: Tier 1/2 do
 * not cover the editor yet.
 */
export function scrapPipelineTable(trace?: ScrapeTrace) {
  const table = document.querySelector<HTMLTableElement>('f7e-data-table table')

  if (!table) {
    throw new Error('no table')
  }

  const columns = readPipelineColumns(table)

  const rows: { [key: string]: any }[] = []
  let dropped = 0

  for (const rowEl of Array.from(table.querySelectorAll('tbody tr'))) {
    const cells = Array.from(rowEl.querySelectorAll('td'))
    const row: { [key: string]: any } = {}
    let hasContent = false

    // INFO: When there is no result, the console draws a message row with a single cell ('No matching results found',
    // 'After executing a query…'). A row whose number of columns differs from the header is not a result row: reading
    // that text as the value of the first column would put a row that does not exist into the file.
    if (cells.length !== columns.length) {
      dropped += 1
      continue
    }

    for (const [i, cell] of cells.entries()) {
      const column = columns[i]

      if (!column?.key || column.role === 'action' || cell.querySelector('button') !== null) {
        continue
      }

      const cellText = cell.innerText.trim()

      if (cellText !== '') {
        hasContent = true
      }

      if (column.role === 'identity') {
        row[column.key] = unquoteId(unpad(cell.textContent ?? ''))
        continue
      }

      let value: unknown

      try {
        value = parse(cellText, detect(cellText))
      } catch {
        value = cellText
      }

      row[column.key] = value
    }

    if (!hasContent) {
      dropped += 1
      continue
    }

    rows.push(row)
  }

  trace?.pages.push({ label: readPageRange(), rows: rows.length, dropped })

  return rows
}

/**
 * Whether the result table has rows to export (2026-09-25: Export is disabled when the result is empty). `'rows'`:
 * there is at least one result row. `'empty'`: the console says there is no result. `'unknown'`: it cannot be told
 * (there is no table yet). Export is not disabled then: blocking it because the table could not be read is worse than
 * letting it be pressed on an empty result.
 *
 * The console draws 'none' in a single shape (measured 2026-09-25, Chrome 153, Korean and English `hl=en` console): one
 * empty row of Angular Material, **`tr.mat-mdc-no-data-row`** (`cdk-no-data-row`), in the tbody of the result table.
 * That holds for all four: the empty result of the query builder ('No matching results found'), and in the Enterprise
 * editor before a run ('After executing a query…'), an empty result and a failed run (one line of warning). The label
 * had a total of 0 in all four (`0~0/0`, `0 - 0 of 0`). With a result, the rows are `mat-mdc-row` and do not have that
 * class. Classes do not depend on the language, so the rows are looked at first, and when they cannot tell (the tbody
 * is empty), whether the total of the label is 0.
 *
 * The table is the very one the export scrapes: the first `table` of the document for the query builder (scrapTable),
 * the table inside `f7e-data-table` for the editor (scrapPipelineTable).
 */
export type ResultPresence = 'rows' | 'empty' | 'unknown'

export function readResultPresence(surface: 'query-builder' | 'pipeline'): ResultPresence {
  const table = document.querySelector(surface === 'pipeline' ? 'f7e-data-table table' : 'table')

  if (!table) {
    return 'unknown'
  }

  const rows = Array.from(table.querySelectorAll('tbody tr'))

  if (rows.some((row) => !isNoDataRow(row))) {
    return 'rows'
  }

  if (rows.length > 0 || readQueryResultCount() === 0) {
    return 'empty'
  }

  return 'unknown'
}

function isNoDataRow(row: Element): boolean {
  return row.classList.contains('mat-mdc-no-data-row') || row.classList.contains('cdk-no-data-row')
}

/**
 * The name of the `_id` column of Mongo results (in the file). It is the `__id__` field of the result and the `__id`
 * column of the console table.
 */
export const MONGO_ID_COLUMN = '_id'

/**
 * The role of a column in the editor's result table, told by the id in the class `mat-column-{id}`: a field when it
 * starts with `field_`, the ⋮ menu when it is `action`, and otherwise the column that identifies the result (the
 * document name for Native, `__id` for Mongo).
 */
function pipelineColumnRole(th: Element): 'field' | 'action' | 'identity' {
  const id = Array.from(th.classList)
    .find((name) => name.startsWith('mat-column-'))
    ?.slice('mat-column-'.length)

  if (id === undefined || id.startsWith('field_')) {
    return 'field'
  }

  return id === 'action' ? 'action' : 'identity'
}

/**
 * The columns of the editor's result table: their role and the name to write in the file. The ⋮ menu column has no name
 * (it is also left out of the verdict on the header spaces, `readHeaderNamesOf`). We decide the name of the column that
 * identifies the result: Mongo's `_id` when the header is `__id`, otherwise `Document ID`.
 */
function readPipelineColumns(
  table: HTMLTableElement,
): Array<{ role: ReturnType<typeof pipelineColumnRole>; key?: string; header?: string }> {
  const cells = Array.from(table.querySelectorAll('th'))
  const roles = cells.map(pipelineColumnRole)
  const names = readHeaderNamesOf(cells.filter((_, i) => roles[i] !== 'action'))
  let named = 0

  return roles.map((role) => {
    if (role === 'action') {
      return { role }
    }

    const header = names[named]
    named += 1

    if (role === 'identity') {
      return { role, header, key: header === '__id' ? MONGO_ID_COLUMN : 'Document ID' }
    }

    return { role, header, key: header }
  })
}

/**
 * Whether the editor's result table is drawing a Mongo result: whether the header of the column that identifies the
 * result is `__id`. null when there is no table or no such column (an aggregation result). It is a fallback used only
 * when the export could not read the raw request (isMongo in firestore/pipeline.ts).
 */
export function readPipelineTableIsMongo(): boolean | null {
  const table = document.querySelector<HTMLTableElement>('f7e-data-table table')

  if (!table) {
    return null
  }

  const identity = readPipelineColumns(table).find((column) => column.role === 'identity')

  return identity === undefined ? null : identity.header === '__id'
}

function unquoteId(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const unquoted = JSON.parse(text)

      if (typeof unquoted === 'string') {
        return unquoted
      }
    } catch {
      // INFO: Quotes that are not JSON are kept as the text they are.
    }
  }

  return text
}

/** @internal Exported for tests only. At runtime it is not used outside this module. */
export function detect(text: string) {
  // INFO: The empty cell comes first of all. Without this branch, `!Number.isNaN(Number(text))` is true for an empty
  // string too, because of `Number('') === 0`, so 'number' would be returned and a missing field would go into the file
  // as a field with the value 0. The console draws the cell of a field missing from the document as an empty td, so
  // this is not a rare case but the normal one. The console draws a real empty string field as `""`, so it does not end
  // up in this branch. **But the distinction ends here**: `parse('""', 'string')` returns `''` too, so in the row
  // object the two values are exactly the same. Places downstream that have to tell them apart (the check for dropping
  // a row) look at the raw cell text, not the parsed value.
  if (text.trim() === '') {
    return 'empty'
  } else if (text.startsWith('"') && text.endsWith('"')) {
    return 'string'
  } else if (text === 'null') {
    return 'null'
  } else if (text === 'true' || text === 'false') {
    return 'boolean'
  } else if (!Number.isNaN(Number(text))) {
    return 'number'
  } else if (text.startsWith('/')) {
    return 'ref'
  } else if (text.startsWith('{') && text.endsWith('}')) {
    return 'map'
  } else if (text.startsWith('[') && text.endsWith(']')) {
    const regex = /^\[\d+°\s[S,N],\s\d+°\s[E,W]\]$/g

    if (regex.test(text)) {
      return 'geolocation'
    } else {
      return 'array'
    }
  } else if (text.includes('UTC')) {
    return 'timestamp'
  } else {
    return 'unknown'
  }
}

/** @internal Exported for tests only. At runtime it is not used outside this module. */
export function parse(text: string, type: string) {
  switch (type) {
    case 'id': {
      return text
    }

    case 'empty': {
      return ''
    }

    case 'string': {
      return text.slice(1, -1)
    }

    case 'null': {
      return null
    }

    case 'boolean': {
      return text === 'true' ? true : text === 'false' ? false : text
    }

    case 'number': {
      // INFO: An integer beyond 2^53 is held as its original text (`exactInteger` in value.ts, the same check as for
      // the network and the Panel view).
      return exactInteger(text, Number(text))
    }

    case 'ref': {
      return text
    }

    case 'map': {
      // INFO: Large integers inside map and array cells are kept the same way as in number cells (`parseJsonExact`).
      // Before 2026-10-09 this was one of the five places that lost large integers (the header comment of value.ts).
      const jsonString = text.replace(/(\w+):\s/g, '"$1": ')
      return parseJsonExact(jsonString)
    }

    case 'geolocation': {
      return text
    }

    case 'array': {
      const jsonString = text.replace(/(\w+):\s/g, '"$1": ')
      return parseJsonExact(jsonString)
    }

    case 'timestamp': {
      return text
    }

    case 'unknown': {
      return text
    }

    default: {
      throw new Error(`unknown type: ${type}`)
    }
  }
}

/**
 * @internal Exported for tests only. At runtime it is not used outside this module.
 *
 * The body of a CSV file made in one go (`exportToCsv` adds the BOM). The column rules are in csv.ts, and it calls the
 * same functions in the same order as the streaming `createEntityFileWriter`: the two files have to be equal to the
 * byte. `deriveCsvFromEntities` of the Tier 2 harness reimplements this, so when this is changed, that one has to be
 * changed with it.
 */
export function entitiesToCsv(entities: Array<{ [key: string]: any }>, options: CsvOptions = DEFAULT_CSV_OPTIONS) {
  // INFO: When there are no documents to export, an empty file is made (the same behavior as the JSON export).
  if (entities.length === 0) {
    return ''
  }

  const layout = createCsvLayout()
  const records: CsvRecord[] = []

  for (const entity of entities) {
    const record = toCsvRecord(entity, options)
    layout.add(record)
    records.push(record)
  }

  const columns = layout.columns()
  const lines = [csvHeaderLine(columns, options.delimiter)]

  for (const record of records) {
    lines.push(csvRowLine(record, columns, options.delimiter))
  }

  return lines.join('\n')
}

/**
 * The text of one element inside the JSON array. It has to be **equal to the byte** to what
 * `JSON.stringify(entities, null, 2)` prints in the place of that element: if a streamed file differed from a file made
 * in one go, users would tell the two apart by the indentation and not by the number of rows. test/util.outputs.test.ts
 * pins that equality.
 */
export function jsonEntityText(entity: { [key: string]: any }) {
  return `  ${JSON.stringify(entity, null, 2).split('\n').join('\n  ')}`
}

/**
 * One line of a JSON Lines file, including the line break at its end. The value is the same row object as in
 * `jsonEntityText`, written on one line without indentation, so `JSON.parse` of one line equals one element read from
 * the JSON file. The last line ends with a line break too (the shape `jq -c` and BigQuery produce).
 *
 * U+2028 and U+2029 are written as `\u2028` and `\u2029`. `JSON.stringify` leaves those two characters as they are
 * inside strings, but readers that split lines by the Unicode rules (such as Python's `str.splitlines()`) break the
 * line there too, so one document would be split into two lines. Escaped, the value read is still the same.
 */
export function jsonLineText(entity: { [key: string]: any }) {
  return `${JSON.stringify(entity).replace(/[\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16)}`)}\n`
}

/**
 * A whole JSON map file (`exportToJsonMap`). **Equal to the byte** to `'json-map'` of the streaming
 * `createEntityFileWriter`: both call `jsonMapEntryText` in the same order. It does not build an object and
 * `JSON.stringify` it: a JS object moves integer-like keys such as `'10'` and `'9'` to the front, which changes the row
 * order, and `__proto__` does not become a key. So it is written by hand, in the same shape as
 * `JSON.stringify(map, null, 2)`.
 */
export function jsonMapText(entities: Array<{ [key: string]: any }>, mapKey: JsonMapKeyOf): string {
  const keys = new Set<string>()
  const entries = entities.map((entity) => jsonMapEntryText(takeJsonMapKey(keys, entity, mapKey), entity))

  return entries.length === 0 ? '{}' : `{\n${entries.join(',\n')}\n}`
}

/**
 * One entry of the map: `"key": value`. The value is the row object with the same indentation as in `jsonEntityText`.
 */
export function jsonMapEntryText(key: string, entity: { [key: string]: any }) {
  return `  ${JSON.stringify(key)}: ${JSON.stringify(entity, null, 2).split('\n').join('\n  ')}`
}

/**
 * The map key: the value of that column. A string is used as is (the bare ID of the query builder; for collection
 * groups and Enterprise Native the path starting with `/` as the console or the result gives it), an object with only
 * `{ $oid }` (the `_id` in relaxed Extended JSON of Mongo on advanced) gives its hex value, and any other value gives
 * its JSON text (the number `7` → `'7'`, a compound `_id` → `'{"a":1}'`). null when the column is missing or null:
 * there is no key. When `column` is a function, the result is whatever that function decides (`JsonMapKeyOf`).
 */
export function jsonMapKey(entity: { [key: string]: any }, column: JsonMapKeyOf): string | null {
  if (typeof column === 'function') {
    return column(entity)
  }

  if (!Object.hasOwn(entity, column)) {
    return null
  }

  const value = entity[column]

  if (value === null || value === undefined) {
    return null
  }

  if (typeof value === 'string') {
    return value
  }

  if (typeof value === 'object' && Object.keys(value).length === 1 && typeof value.$oid === 'string') {
    return value.$oid
  }

  return JSON.stringify(value)
}

/**
 * Determines the key of this row and records it as used. Throws when it is missing or already used (`JsonMapKeyError`).
 */
function takeJsonMapKey(seen: Set<string>, entity: { [key: string]: any }, column: JsonMapKeyOf): string {
  const key = jsonMapKey(entity, column)

  if (key === null) {
    throw new JsonMapKeyError('missing')
  }

  if (seen.has(key)) {
    throw new JsonMapKeyError('duplicate')
  }

  seen.add(key)

  return key
}

/**
 * A whole YAML file (`exportToYaml`). Joins the same items in the same order as the streaming side. Without rows it is
 * the empty list `[]`.
 */
export function yamlText(entities: Array<{ [key: string]: any }>): string {
  return entities.length === 0 ? '[]\n' : entities.map((entity) => yamlEntityText(entity)).join('')
}

/**
 * One item of a YAML file (`- …`), including the line break at its end. The value has gone through `JSON.stringify`
 * once (the rules for toJSON, undefined and NaN), so read as YAML it equals one element of the JSON file;
 * test/util.mapYaml.test.ts pins that in both parser modes, YAML 1.1 and 1.2. It is read back with `parseJsonExact`:
 * with a plain `JSON.parse`, integers beyond 2^53 (`JSON.rawJSON`), which go into the JSON file exactly, would be lost
 * again here.
 *
 * It is written without a library. The input is only JSON values (null, booleans, finite numbers, strings, arrays,
 * objects), so none of the difficult features of YAML are needed, and what remains is one job: **keeping parsers from
 * reading unquoted text as another type** (`yamlString`). Multi-line text is also written on one line as `"…\n…"`,
 * because the rules of `|` blocks for trailing line breaks and spaces are tricky.
 */
export function yamlEntityText(entity: { [key: string]: any }): string {
  const parsed = parseJsonExact(JSON.stringify(entity)) as object
  // INFO: The object that was read back puts keys like `2024` at the very front, but the order of the keys belongs to
  // the row (`inColumnOrder` in exportResult.ts).
  const keys = Object.keys(entity).filter((key) => Object.hasOwn(parsed, key))

  return `${yamlLines([new Proxy(parsed, { ownKeys: () => keys })], '').join('\n')}\n`
}

/** Values written as a block: objects and arrays that are not empty. Empty ones are the single token `{}` or `[]`. */
function isYamlBlock(value: unknown): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    !isRawNumber(value) &&
    (Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0)
  )
}

/**
 * The length limit of an implicit key (`key: value`). The YAML spec says 1024 characters, and PyYAML cannot read longer
 * keys either, while a field name can have up to 1,500 bytes. Beyond the limit it is written as an explicit key
 * (`? key` / `: value`). The JS length is in UTF-16 units and so is greater than or equal to the number of characters;
 * the limit is set a little lower.
 */
const YAML_IMPLICIT_KEY_LIMIT = 1000

/** The lines of a block value. Every line (the first one too) is indented by `pad`. The indentation is two spaces. */
function yamlLines(value: object, pad: string): string[] {
  const inner = `${pad}  `
  const lines: string[] = []

  if (Array.isArray(value)) {
    for (const item of value) {
      if (isYamlBlock(item)) {
        // INFO: When the item is a block, its first line is pulled up to the place of `- ` (`- name: kim`, next line
        // `  age: 30`). Those lines are already indented by `inner`.
        const [first = '', ...rest] = yamlLines(item, inner)

        lines.push(`${pad}- ${first.slice(inner.length)}`, ...rest)
      } else {
        lines.push(`${pad}- ${yamlScalar(item)}`)
      }
    }

    return lines
  }

  for (const [key, item] of Object.entries(value)) {
    const keyText = yamlString(key)
    const isLongKey = keyText.length > YAML_IMPLICIT_KEY_LIMIT

    if (isYamlBlock(item)) {
      lines.push(...(isLongKey ? [`${pad}? ${keyText}`, `${pad}:`] : [`${pad}${keyText}:`]), ...yamlLines(item, inner))
    } else {
      lines.push(
        ...(isLongKey
          ? [`${pad}? ${keyText}`, `${pad}: ${yamlScalar(item)}`]
          : [`${pad}${keyText}: ${yamlScalar(item)}`]),
      )
    }
  }

  return lines
}

/** A value written as a single token. Empty objects and arrays use the flow style (`{}`, `[]`). */
function yamlScalar(value: unknown): string {
  if (value === null) {
    return 'null'
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }

  if (typeof value === 'number') {
    return yamlNumber(value)
  }

  // INFO: The original text of an integer beyond 2^53. It is always an integer literal, so both YAML 1.1 and 1.2 read
  // it as an integer.
  if (isRawNumber(value)) {
    return value.rawJSON
  }

  if (typeof value === 'string') {
    return yamlString(value)
  }

  return Array.isArray(value) ? '[]' : '{}'
}

/**
 * A number. It has gone through `JSON.parse`, so it is always finite. Exponent notation gets a decimal point: YAML 1.1
 * (PyYAML) reads `1e+21` without one **as a string** (measured 2026-10-08, PyYAML `safe_load`). `1.0e+21` is a float in
 * both 1.1 and 1.2.
 */
function yamlNumber(value: number): string {
  const text = String(value)

  return text.includes('e') && !text.includes('.') ? text.replace('e', '.0e') : text
}

/**
 * The shape that is always read as a string even without quotes: starts with a letter or `_`, and has only letters,
 * digits, spaces and `_ . / -`. No `:`, `#`, quotes or brackets.
 */
const YAML_PLAIN = /^[\p{L}_][\p{L}\p{N}_ ./-]*$/u

/**
 * Text that has that shape but is still read as something other than a string. The first part is the words YAML 1.1
 * reads as booleans or null (case-insensitive, which blocks more than 1.1 really reads). The second is text with digits
 * after an `e`, such as `e0`, `E7` and `e-5`: by the spec a 1.1 float needs a decimal point, but the 1.1 mode of the
 * `yaml` package read these as a number (NaN) (2026-10-08, found by the random round trip test). They are always
 * quoted, so that lenient parsers read them the same way too.
 */
const YAML_RESERVED = /^(?:y|n|yes|no|on|off|true|false|null)$|^e[-+]?[0-9]/i

/**
 * Text (keys and values). Only the safe shape is written without quotes; everything else gets the double quotes of
 * `JSON.stringify`, since the JSON string grammar is contained in the grammar of YAML double quotes. What would change
 * without quotes (measured 2026-10-08): PyYAML reads `no` → False, `2026-10-08T00:00:00Z` → datetime, `00123` → 83
 * (octal), and js-yaml 4 reads `0x1F` → 31. So text that starts with a digit (document IDs, zip codes, ISO times) is
 * always quoted.
 *
 * Characters that are changed even inside quotes: U+2028, U+2029 and U+0085 (line breaks in 1.1; a line break inside
 * quotes is folded into a space, measured with js-yaml), 0x7F–0x9F, U+FFFE and U+FFFF (characters YAML does not
 * accept), and U+FEFF (a BOM inside a document). `JSON.stringify` leaves these as they are, so they are written as
 * `\uXXXX`.
 */
function yamlString(value: string): string {
  if (YAML_PLAIN.test(value) && !value.endsWith(' ') && !YAML_RESERVED.test(value)) {
    return value
  }

  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

export async function requestMountExporter(): Promise<void> {
  const response = await browser.runtime.sendMessage({
    type: 'mountExporter',
    data: {
      queryContext: location.href,
    },
  })

  if (response.error) {
    throw new Error(response.error)
  }
}

export async function requestUnmountExporter(): Promise<void> {
  const response = await browser.runtime.sendMessage({
    type: 'unmountExporter',
  })

  if (response.error) {
    throw new Error(response.error)
  }
}
