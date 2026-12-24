import { useCallback, useEffect, useRef, useState } from 'react'

import { getMessages } from '../../../utils/i18n/current'
import { NO_VALUE_FORMAT_PROPS } from '../../../utils/exportOptions'
import { firestoreIndexesFileOf, indexIdOf, isDefaultFieldSetting } from '../../../utils/firestoreIndexes'
import { projectOfConsoleUrl } from '../auth/users'
import { consoleHref } from '../consoleLocation'
import type { ExportProgress } from '../firestore/useApp'
import { readAccountUserId } from '../firestore/identity'
import {
  ExportCanceled,
  databaseIdOfConsoleUrl,
  exportToJson,
  exportToTextFile,
  firestoreConfigFileName,
  judgeExportIntegrity,
} from '../firestore/util'
import { langProps } from '../i18n'
import { capturedFirestoreIndexes } from './capture'
import { readIndexesPresence, readIndexesTotal, readIndexesView, scrapIndexesPage, walkIndexesPages } from './page'
import type { IndexesPresence, IndexesRow, IndexesView } from './page'
import type { GatedLicense } from '../../../utils'
import { liveLicense, useLicenseGate } from '../licenseGate'
import { allowInProject, hasAllFeatures } from '../plan/projectPlan'
import { alertFailure } from '../reportFailure'
import { showExportNewsToast } from '../newsToast'

/**
 * The `screen` of analytics events: Firestore > Indexes (2026-09-30). **It is a contract from the moment it ships**
 * (docs/analytics.md).
 */
export const FIRESTORE_INDEXES_SCREEN = 'firestore_indexes'

/**
 * The `format` of analytics events: on this screen it is **always `json`** (CSV was removed, decided 2026-09-30). basic
 * gives the JSON of the table and advanced gives `firestore.indexes.json`; `plan` and `index_view` tell the two apart.
 */
const FORMAT = 'json'

/**
 * The middle part of the basic file name, **so that the name alone shows it is not `firestore.indexes.json`** (decided
 * 2026-09-30: the basic file is a copy of the table on screen and cannot be used with `firebase deploy`; the file
 * contains no notice, and the name and a notice on screen say so). The manual table is
 * `firexport_index-table_{time}.json`, and the automatic table is `firexport_index-exemptions_{time}.json` (the basic
 * part of the name was removed on 2026-12-15).
 */
const TABLE_FILE_LABEL: Record<IndexesView, string> = {
  composite: 'index-table',
  field_overrides: 'index-exemptions',
}

/**
 * Whether an export is running in this tab, kept **in the module** (the same reason as in Authentication). When the
 * console renders the bar anew and the host attaches again, React state starts over but a running export may still be
 * there, and two exports clicking the same paginator would ruin both files.
 */
let isIndexesExportRunning = false

/**
 * The indexes page was left, or the table was switched (manual ↔ automatic). Stops the running export so that it does
 * not scrape another table.
 */
class IndexesPageLeft extends Error {
  constructor() {
    super('left the indexes page')
    this.name = 'IndexesPageLeft'
  }
}

/**
 * On advanced, but this tab did not receive both lists of that database in full (the extension attached later than the
 * page …).
 */
class IndexesNotReceived extends Error {
  constructor() {
    super('indexes list not received')
    this.name = 'IndexesNotReceived'
  }
}

/**
 * On advanced, but the received lists differ from the table on screen (the count differs, or an index ID on this page
 * is missing): the lists are stale.
 */
class IndexesStaleCapture extends Error {
  constructor() {
    super('indexes list is stale')
    this.name = 'IndexesStaleCapture'
  }
}

type License = GatedLicense

/**
 * The export of Firestore > Indexes (2026-09-30). The plan rule (if the rendered data and the network data differ,
 * split into free and paid; otherwise free) was checked by measuring: **they differ, so it is split**. The table has no
 * TTL, density (invisible on Standard, only a 'Sparse' check on Enterprise), apiScope or multikey, and the exemptions
 * table folds unchanged indexes into `+ N unchanged`.
 *
 * - **basic (free) = the table on screen**: **one JSON** scraped from every page of the table being viewed (composite
 *   indexes for manual, exemptions for automatic), with an array at the top level. The values are the text the console
 *   shows (page.ts). Turning pages happens within the screen (there are no requests), so nothing more is read from the
 *   database; the progress card says so. **This file cannot be used with `firebase deploy`.** The file does not say
 *   that itself (no note field, no comment); the file name (`TABLE_FILE_LABEL`) and the notice right after the export
 *   (TableFileNotice.tsx, `tableFileExport`) do (decided 2026-09-30).
 * - **advanced (paid) = the responses the console received**: **one `firestore.indexes.json`** made from the two lists
 *   that the interceptor filtered and passed on (capture.ts), identical to the byte to `firebase firestore:indexes`
 *   (fields that only have a TTL are left out; header comment of utils/firestoreIndexes.ts). Before creating it, **it
 *   is checked against the screen**: the total of the table being viewed (and for manual also the index IDs on this
 *   page) must match the received lists.
 * - **There is no CSV** (decided the same day; the first version had one CSV each for basic and advanced). `format` is
 *   always `json`.
 * - Events carry only counts and outcomes. Collection groups, field paths, index IDs and names are nowhere in them. The
 *   failure reasons are a closed set (`failureReasonOf`).
 * - Nothing is written to the read meter or storage.
 */
export function useFirestoreIndexesApp() {
  const [license, setLicense] = useState<License | null | undefined>()

  useEffect(() => {
    ;(async () => {
      // INFO: The same bootstrap as in Authentication: it does not copy the known Firestore bug (with an `{ error }`
      // envelope the button never appears). If the first read fails it is basic, and if the validation fails the value
      // of the first read stays.
      let stored: License | null = null

      try {
        stored = await requestGetLicense()
      } catch (e) {
        console.log(e)
      }

      setLicense(stored)

      try {
        setLicense(await requestGetValidatedLicense())
      } catch (e) {
        console.log(e)
      }
    })()
  }, [])

  // INFO: 5-pass pack (2026-10-07): drops to Basic at `endsAt`, and reads a license changed in the popup again
  // (licenseGate.ts).
  useLicenseGate(license, setLicense)

  const [isExporting, setIsExporting] = useState(false)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // INFO: When this screen goes away (the console rendered the bar anew, or moved to another screen), the running
  // export is stopped.
  useEffect(
    () => () => {
      abortRef.current?.abort()
    },
    [],
  )

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    setProgress((previous) => (previous ? { ...previous, canceling: true } : previous))
  }, [])

  // INFO: The marker that the last **basic** export produced a file. The notice after the export (TableFileNotice.tsx)
  // appears based on it. It is a new object for every export (the point is not the value but that it is 'this export'),
  // so a notice hidden after one export appears again after the next. It is null on advanced, or when no file came out
  // (failed, canceled, left). A new export clears it first, so that the notice of the previous file does not stay over
  // the next one (the same rule as Firestore's `exportDiff`). This state lives with the host, so switching manual ↔
  // automatic removes it together with the card (checkAndRender.tsx).
  const [tableFileExport, setTableFileExport] = useState<object | null>(null)

  /**
   * There is one file per plan: the JSON of the table being viewed on basic, `firestore.indexes.json` on advanced. The
   * left half and the menu item call the same thing.
   */
  const onExport = useCallback(async () => {
    if (license === undefined || isIndexesExportRunning) {
      return
    }

    // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a Free user clicks in another project, the pricing
    // dialog opens.
    if (!allowInProject('export')) {
      return
    }

    // INFO: The license at the moment of the click, taken synchronously, before the first await (licenseGate.ts). If
    // the pass has just ended, this export is already a free one.
    const live = liveLicense(license)

    if (live !== license) {
      setLicense(live)
    }

    // INFO: Whether this project has all features (2026-12-13: Pro, or the active project). Free also gets
    // `firestore.indexes.json` in the active project.
    const full = live !== null || hasAllFeatures()

    isIndexesExportRunning = true
    setTableFileExport(null)

    try {
      await exportFirestoreIndexes({ license: live, full, abortRef, setIsExporting, setProgress, setTableFileExport })
    } finally {
      isIndexesExportRunning = false
    }
  }, [license])

  return {
    license,
    setLicense,
    isExporting,
    progress,
    cancel,
    onExport,
    tableFileExport,
  }
}

async function exportFirestoreIndexes({
  license,
  full,
  abortRef,
  setIsExporting,
  setProgress,
  setTableFileExport,
}: {
  license: License | null
  /**
   * Whether this project has all features (2026-12-13: Pro, or the active project). It decides the file (the plan). The
   * license only provides `licensed` and `license_id` of the events.
   */
  full: boolean
  abortRef: { current: AbortController | null }
  setIsExporting: (value: boolean) => void
  setProgress: (update: ExportProgress | null | ((previous: ExportProgress | null) => ExportProgress | null)) => void
  setTableFileExport: (value: object | null) => void
}): Promise<void> {
  const plan: 'basic' | 'advanced' = full ? 'advanced' : 'basic'

  // INFO: Read at the very start, because failure events carry it too. It is the email of the console **operator**
  // (read only from the meta tag).
  const accountEmail = readAccountUserId()
  const startTime = Date.now()
  const startPath = consolePath()
  const href = new URL(consoleHref())
  const project = projectOfConsoleUrl(href)
  const databaseId = databaseIdOfConsoleUrl(href)
  const view = readIndexesView()

  // INFO: The advanced file (`firestore.indexes.json`) always holds both lists, whatever table is being viewed: `all`.
  // For basic it is the table being viewed. If the table is unknown (not rendered yet), it is null **whatever the
  // plan**, and that export ends with `no indexes table`; null comes before `all` (2026-09-30 review: if only advanced
  // were sent as `all`, counting 'clicked before the table was rendered' with `index_view is null` would miss the
  // advanced ones, and `all` would contain failures that had no table).
  const indexView: IndexesView | 'all' | null = view === null ? null : plan === 'advanced' ? 'all' : view

  const trackExport = (outcome: { [key: string]: any }) => {
    requestTrack(
      'export',
      {
        plan,
        screen: FIRESTORE_INDEXES_SCREEN,
        format: FORMAT,
        ...licenseProps(license),
        isTrial: false,
        ...langProps(),
        stream: false,
        // INFO: What was applied to this file. This screen does not apply the export options.
        csv_flatten: false,
        json_layout: null,
        csv_delimiter: null,
        document_path: false,
        document_times: false,
        ...NO_VALUE_FORMAT_PROPS,
        json_types: false,
        index_view: indexView,
        duration: (Date.now() - startTime) / 1000,
        ...outcome,
      },
      accountEmail,
    ).catch((e) => console.log(e))
  }

  const controller = new AbortController()
  abortRef.current = controller

  try {
    if (project === null) {
      throw new Error('no project in the console URL')
    }

    if (databaseId === null) {
      throw new Error('no database in the console URL')
    }

    if (view === null) {
      throw new Error('no indexes table')
    }

    if (plan === 'advanced') {
      exportAdvanced({ project, databaseId, view, trackExport, startTime })
      return
    }

    await exportBasic({
      view,
      startPath,
      controller,
      setIsExporting,
      setProgress,
      setTableFileExport,
      trackExport,
      startTime,
    })
  } catch (e) {
    // INFO: If the path changed, the page was left, whatever stopped the export (the same as in Authentication). Manual
    // ↔ automatic changes the path too (`/indexes/automatic`).
    if (e instanceof IndexesPageLeft || consolePath() !== startPath) {
      trackExport({ success: false, failure_reason: 'page_left' })
      return
    }

    if (e instanceof ExportCanceled) {
      trackExport({ success: false, failure_reason: 'canceled' })
      return
    }

    if (e instanceof IndexesNotReceived) {
      alert(getMessages().indexesExport.notReceived)
      trackExport({ success: false, failure_reason: 'no_capture' })
      return
    }

    if (e instanceof IndexesStaleCapture) {
      alert(getMessages().indexesExport.notReceived)
      trackExport({ success: false, failure_reason: 'stale_capture' })
      return
    }

    // INFO: On a screen that was left, both scraping and paging throw. The console can clear the screen first and
    // change the URL later, so this waits a moment and then looks at the path.
    if (await hasLeftIndexesPageSoon(startPath)) {
      trackExport({ success: false, failure_reason: 'page_left' })
      return
    }

    console.log(e)
    alertFailure(getMessages().alert.failed, 'Firestore, rules or indexes', 'Export', e)

    trackExport({ success: false, failure_reason: failureReasonOf(e) })
  } finally {
    abortRef.current = null
    setProgress(null)
    setIsExporting(false)
  }
}

/**
 * basic: scrapes every page of the table being viewed (walkIndexesPages of page.ts) and produces one JSON. When it is
 * done, it is back on the starting page.
 *
 * **The file is exactly the array of scraped rows**, with no notice field or comment (by design). Cells that are lists
 * stay lists (`fields: [{fieldPath, mode}]`; scopes are an array with the text of each button). When the file has come
 * out, it says so through `setTableFileExport`, and the notice after the export appears based on that.
 */
async function exportBasic({
  view,
  startPath,
  controller,
  setIsExporting,
  setProgress,
  setTableFileExport,
  trackExport,
  startTime,
}: {
  view: IndexesView
  startPath: string
  controller: AbortController
  setIsExporting: (value: boolean) => void
  setProgress: (update: ExportProgress | null | ((previous: ExportProgress | null) => ExportProgress | null)) => void
  setTableFileExport: (value: object | null) => void
  trackExport: (outcome: { [key: string]: any }) => void
  startTime: number
}): Promise<void> {
  // INFO: The total stated by the label (measured: en ` 1 – 10 of 12 `, ko ` 1~6/6 `). It is the denominator of the
  // progress and the basis of the final check.
  const expected = readIndexesTotal(view)

  setIsExporting(true)
  setProgress({ rows: 0, pages: 0, expected, streaming: false, canceling: false })

  // INFO: Looks at **both the path and the table**. Manual ↔ automatic changes the path too, but the console can change
  // the screen before the URL.
  const stillHere = () => consolePath() === startPath && readIndexesView() === view
  const assertStillHere = () => {
    if (!stillHere()) {
      throw new IndexesPageLeft()
    }
  }

  const rows: IndexesRow[] = []

  await walkIndexesPages<IndexesRow>({
    view,
    signal: controller.signal,
    stillHere,
    // INFO: Checked **before** scraping: if scraping threw `no indexes table` first on a screen that was left, the
    // 'failed' alert would appear (the same as in Authentication).
    scrap: () => {
      assertStillHere()
      return scrapIndexesPage(view)
    },
    onPage: (pageRows, scraped) => {
      assertStillHere()
      setProgress((previous) => (previous ? { ...previous, rows: scraped.rows, pages: scraped.pages } : previous))
      rows.push(...pageRows)
    },
  })

  const count = rows.length

  if (count <= 0) {
    alert(getMessages().alert.noData)
    trackExport({ success: false, failure_reason: 'no_rows' })
    return
  }

  // INFO: Compared with the larger of the labels at the start and at the end (the same check as in Authentication; only
  // a shortfall counts).
  const endCount = readIndexesTotal(view)
  const expectedCount = expected === null ? endCount : endCount === null ? expected : Math.max(expected, endCount)
  const missingCount = expectedCount === null ? 0 : Math.max(0, expectedCount - count)

  exportToJson(rows, `firexport_${TABLE_FILE_LABEL[view]}_${Date.now()}.json`)

  // INFO: The file has come out, so this shows the notice that it is a copy of the table (a new object = this export).
  // Even when rows are missing and a warning appears, the file did come out.
  setTableFileExport({})

  trackExport({
    success: true,
    count_table: count,
    count_expected: expectedCount,
    count_missing: missingCount,
    integrity: judgeExportIntegrity({ expected: expectedCount, missing: missingCount, noCache: 0, partial: 0 }),
    duration: (Date.now() - startTime) / 1000,
  })
  // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing does.
  showExportNewsToast()

  if (missingCount > 0 && expectedCount !== null) {
    alert(getMessages().alert.rowWarning(count, expectedCount))
  }
}

/**
 * advanced: produces `firestore.indexes.json` from the two lists this tab has received. It neither waits nor turns
 * pages (it finishes at once, so there is no progress card). Before creating the file, it checks against the screen:
 *
 * - Manual: the number of received composite indexes = the total in the label (0 in the empty state), and **every index
 *   ID on this page** is in the received list.
 * - Automatic: the number of received field settings (without `__default__`) = the total of the exemptions table. Rows
 *   are not compared one by one: whether the field path in the name and the text in the table have the same form
 *   (backticks, special characters) was not measured.
 *
 * If the label cannot be read, the counts are not compared (`total_unreadable`). The list of the other side (the field
 * settings, when exporting from manual) has no screen to check against. The console always fetches both lists together
 * (measured), so it is trusted to be equally fresh. **Fetched together does not mean succeeding together**: if only
 * that request fails on a refetch, the bridge sends nothing, the list received earlier stays, and nothing here can tell
 * (the known limitation in the header comment of capture.ts; preventing it would mean widening the bridge, a decision
 * that has not been made).
 */
function exportAdvanced({
  project,
  databaseId,
  view,
  trackExport,
  startTime,
}: {
  project: string
  databaseId: string
  view: IndexesView
  trackExport: (outcome: { [key: string]: any }) => void
  startTime: number
}): void {
  const captured = capturedFirestoreIndexes(project, databaseId)

  if (captured === null) {
    throw new IndexesNotReceived()
  }

  const overrides = captured.fields.filter((field) => !isDefaultFieldSetting(field))
  const capturedCount = view === 'composite' ? captured.indexes.length : overrides.length
  const screenTotal = readIndexesTotal(view)

  if (screenTotal !== null && screenTotal !== capturedCount) {
    throw new IndexesStaleCapture()
  }

  if (view === 'composite') {
    const known = new Set(captured.indexes.map(indexIdOf))
    const onPage = scrapIndexesPage('composite')

    if (onPage.some((row) => !known.has(row.indexId))) {
      throw new IndexesStaleCapture()
    }
  }

  const missingCount = screenTotal === null ? 0 : Math.max(0, screenTotal - capturedCount)
  const integrity = judgeExportIntegrity({ expected: screenTotal, missing: missingCount, noCache: 0, partial: 0 })

  const { spec, text } = firestoreIndexesFileOf(captured.indexes, captured.fields)

  // INFO: Exactly the output of the CLI: no BOM or line break is added (`exportToTextFile`). The name is the one the
  // CLI reads (for a named database the ID is inserted).
  exportToTextFile(text, firestoreConfigFileName(databaseId, 'indexes.json'), 'application/json')

  trackExport({
    success: true,
    count_table: capturedCount,
    count_expected: screenTotal,
    count_missing: missingCount,
    integrity,
    count_composite: spec.indexes.length,
    count_fieldOverrides: spec.fieldOverrides.length,
    duration: (Date.now() - startTime) / 1000,
  })
  // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing does.
  showExportNewsToast()
}

/**
 * The current path of the console tab, read through consoleLocation (the onboarding demo replaced that module until
 * 2026-11-23). In the extension it equals `location.pathname`.
 */
function consolePath(): string {
  return new URL(consoleHref()).pathname
}

/** How long to wait for the path to change when classifying a failure (the same value as in Authentication). */
const PAGE_LEFT_SETTLE_MS = 300

async function hasLeftIndexesPageSoon(startPath: string): Promise<boolean> {
  if (consolePath() !== startPath) {
    return true
  }

  await new Promise((resolve) => setTimeout(resolve, PAGE_LEFT_SETTLE_MS))

  return consolePath() !== startPath
}

/** How often the table is read again: the same value as in Authentication and Firestore. */
const PRESENCE_INTERVAL_MS = 500

/**
 * Whether the table being viewed has rows (readIndexesPresence of page.ts). Switching manual ↔ automatic makes the
 * console render again without any signal, so it is read again.
 */
export function useFirestoreIndexesPresence(): IndexesPresence {
  const [presence, setPresence] = useState(() => readIndexesPresence())

  useEffect(() => {
    const read = () => {
      setPresence(readIndexesPresence())
    }

    read()

    const timer = setInterval(read, PRESENCE_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [])

  return presence
}

/**
 * The fixed messages we throw, which this screen's export may send as they are as a failure reason. They come from
 * paging and finding the table (page.ts) and from reading the URL. The patterns match the whole text, so no other text
 * can be sent.
 */
const KNOWN_FAILURES = [
  /^timeout while moving to the (previous|next) page$/,
  /^no (previous|next) button$/,
  /^no indexes table$/,
  /^no exemptions table$/,
  /^no project in the console URL$/,
  /^no database in the console URL$/,
]

/**
 * @internal Exported only for tests.
 *
 * This screen's `failure_reason`: **a closed set** (the same rule as in Authentication). For our fixed messages it is
 * e.g. `Error: no indexes table`; for anything else only the name of the exception (`TypeError`), `Error` if the name
 * does not look like a word, and `unknown` if it is not an Error. Neither the message nor `String(e)` is sent (they
 * could quote collection groups or field paths). `no_rows`, `canceled`, `no_capture`, `stale_capture` and `page_left`
 * are sent separately by the callers.
 */
export function failureReasonOf(e: unknown): string {
  if (!(e instanceof Error)) {
    return 'unknown'
  }

  const name = /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error'

  return KNOWN_FAILURES.some((pattern) => pattern.test(e.message)) ? `${name}: ${e.message}` : name
}
