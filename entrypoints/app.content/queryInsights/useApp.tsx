import { useCallback, useEffect, useRef, useState } from 'react'

import { getMessages } from '../../../utils/i18n/current'
import { NO_VALUE_FORMAT_PROPS } from '../../../utils/exportOptions'
import { queryInsightFileRows } from '../../../utils/queryInsights'
import { projectOfConsoleUrl } from '../auth/users'
import { consoleHref } from '../consoleLocation'
import type { ExportProgress } from '../firestore/useApp'
import { readAccountUserId } from '../firestore/identity'
import {
  ExportCanceled,
  databaseIdOfConsoleUrl,
  exportToCsv,
  exportToJson,
  judgeExportIntegrity,
} from '../firestore/util'
import { langProps } from '../i18n'
import { capturedQueryInsights } from './capture'
import {
  readQueryInsightsPageQueries,
  readQueryInsightsPresence,
  readQueryInsightsTotal,
  scrapQueryInsightsPage,
  walkQueryInsightsPages,
} from './page'
import type { QueryInsightsPresence, QueryInsightsTableRow } from './page'
import type { GatedLicense } from '../../../utils'
import { liveLicense, useLicenseGate } from '../licenseGate'
import { allowInProject, hasAllFeatures } from '../plan/projectPlan'
import { alertFailure } from '../reportFailure'
import { showExportNewsToast } from '../newsToast'

/**
 * The `screen` of analytics events: Firestore > Query insights (2026-11-09). **It is a contract from the moment it
 * ships** (docs/analytics.md).
 */
export const FIRESTORE_QUERY_INSIGHTS_SCREEN = 'firestore_query_insights'

export type QueryInsightsFormat = 'csv' | 'json'

/** The middle part of the file name: `firexport_query-insights_{time}.{csv|json}`. */
const FILE_LABEL = 'query-insights'

/**
 * Whether an export is running in this tab, kept **in the module** (the same reason as for indexes). When the console
 * renders the bar anew and the host attaches again, React state starts over but a running export may still be there,
 * and two exports clicking the same paginator would ruin both files.
 */
let isInsightsExportRunning = false

/** The query insights screen was left. Stops the running export so that it does not scrape another table. */
class InsightsPageLeft extends Error {
  constructor() {
    super('left the query insights page')
    this.name = 'InsightsPageLeft'
  }
}

/**
 * On advanced, but this tab did not receive the list of that database (the extension attached later than the page …).
 */
class InsightsNotReceived extends Error {
  constructor() {
    super('query insights not received')
    this.name = 'InsightsNotReceived'
  }
}

/**
 * On advanced, but the received list differs from the table on screen (the count differs, or a query on this page is
 * missing): the list is stale.
 */
class InsightsStaleCapture extends Error {
  constructor() {
    super('query insights are stale')
    this.name = 'InsightsStaleCapture'
  }
}

/**
 * The browser's translator changed the screen, so query text gets translated (the first part of the same check as
 * PageTranslated in firestore/util.ts).
 */
class InsightsPageTranslated extends Error {
  constructor() {
    super('page translated')
    this.name = 'InsightsPageTranslated'
  }
}

type License = GatedLicense

/**
 * The export of Firestore > Query insights (2026-11-09). If the data on screen and the network response differ, it is
 * split into free and paid; otherwise it is free. Measuring showed that **they differ, so it is split**: the table has
 * rounded values (latency 284ms ↔ 0.283615s in the response, 27.018 ↔ 27.0175…), and the response has things the table
 * does not: `api`, the query ID, **a sample of the query that really ran** (`queryJson`), and the period of the
 * request.
 *
 * - **basic (free) = the table on screen**: scrapes every page (page.ts; 10 per page, top 100). The columns have fixed
 *   English names, and the values are the text the console shows. Columns hidden with the column picker are left out.
 *   Turning pages happens within the screen (there are no requests), so nothing more is read from the database; the
 *   progress card says so.
 * - **advanced (paid) = the response the console received**: made at once from the list that the interceptor filtered
 *   and passed on (capture.ts). Values (numbers) under the same column names + `api`, `queryId`, `queryJson`,
 *   `periodStart`, `periodEnd`. It is in the order of the response, regardless of the column picker and sorting. Before
 *   creating it, **it is checked against the screen**: the total in the label must equal the received count, and every
 *   query text on this page must be in the received list.
 * - There are two formats, CSV and JSON (by design). CSV gets a BOM (Excel), and `queryJson` is one JSON cell. The
 *   export options are not followed (the same as for indexes and rules: the menu has no Settings).
 * - Events carry only counts and outcomes. Query text, query IDs and queryJson are nowhere in them. The failure reasons
 *   are a closed set (`failureReasonOf`).
 * - Nothing is written to the read meter or storage.
 */
export function useFirestoreQueryInsightsApp() {
  const [license, setLicense] = useState<License | null | undefined>()

  useEffect(() => {
    ;(async () => {
      // INFO: The same bootstrap as for indexes and Authentication: if the first read fails it is basic, and if the
      // validation fails the value of the first read stays.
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

  /**
   * The left half is CSV, the menu has CSV and JSON. On basic it is the table on screen, on advanced the received
   * response.
   */
  const onExport = useCallback(
    async ({ format }: { format: QueryInsightsFormat }) => {
      if (license === undefined || isInsightsExportRunning) {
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

      // INFO: Whether this project has all features (2026-12-13: Pro, or the active project). Free also gets the
      // received response (the original values) in the active project.
      const full = live !== null || hasAllFeatures()

      isInsightsExportRunning = true

      try {
        await exportQueryInsights({ license: live, full, format, abortRef, setIsExporting, setProgress })
      } finally {
        isInsightsExportRunning = false
      }
    },
    [license],
  )

  return {
    license,
    setLicense,
    isExporting,
    progress,
    cancel,
    onExport,
  }
}

async function exportQueryInsights({
  license,
  full,
  format,
  abortRef,
  setIsExporting,
  setProgress,
}: {
  license: License | null
  /**
   * Whether this project has all features (2026-12-13: Pro, or the active project). It decides the file (the plan). The
   * license only provides `licensed` and `license_id` of the events.
   */
  full: boolean
  format: QueryInsightsFormat
  abortRef: { current: AbortController | null }
  setIsExporting: (value: boolean) => void
  setProgress: (update: ExportProgress | null | ((previous: ExportProgress | null) => ExportProgress | null)) => void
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

  const trackExport = (outcome: { [key: string]: any }) => {
    requestTrack(
      'export',
      {
        plan,
        screen: FIRESTORE_QUERY_INSIGHTS_SCREEN,
        format,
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

    // INFO: A screen on which the translator changed the query text: basic would scrape the translated text, and on
    // advanced the check against the screen would stop with a misleading `stale_capture`. Both stop before starting
    // (the same value and the same alert as `page_translated` of the query builder).
    if (isTranslatedByBrowser()) {
      throw new InsightsPageTranslated()
    }

    if (plan === 'advanced') {
      exportAdvanced({ project, databaseId, format, trackExport, startTime })
      return
    }

    await exportBasic({ format, startPath, controller, setIsExporting, setProgress, trackExport, startTime })
  } catch (e) {
    // INFO: If the path changed, the page was left, whatever stopped the export (the same as for indexes).
    if (e instanceof InsightsPageLeft || consolePath() !== startPath) {
      trackExport({ success: false, failure_reason: 'page_left' })
      return
    }

    if (e instanceof ExportCanceled) {
      trackExport({ success: false, failure_reason: 'canceled' })
      return
    }

    if (e instanceof InsightsPageTranslated) {
      alert(getMessages().alert.pageTranslated)
      trackExport({ success: false, failure_reason: 'page_translated' })
      return
    }

    if (e instanceof InsightsNotReceived) {
      alert(getMessages().queryInsightsExport.notReceived)
      trackExport({ success: false, failure_reason: 'no_capture' })
      return
    }

    if (e instanceof InsightsStaleCapture) {
      alert(getMessages().queryInsightsExport.notReceived)
      trackExport({ success: false, failure_reason: 'stale_capture' })
      return
    }

    // INFO: On a screen that was left, both scraping and paging throw. The console can clear the screen first and
    // change the URL later, so this waits a moment and then looks at the path.
    if (await hasLeftPageSoon(startPath)) {
      trackExport({ success: false, failure_reason: 'page_left' })
      return
    }

    console.log(e)
    alertFailure(getMessages().alert.failed, 'Firestore, query insights', 'Export', e)

    trackExport({ success: false, failure_reason: failureReasonOf(e) })
  } finally {
    abortRef.current = null
    setProgress(null)
    setIsExporting(false)
  }
}

function writeFile(rows: Array<{ [key: string]: unknown }>, format: QueryInsightsFormat) {
  const filename = `firexport_${FILE_LABEL}_${Date.now()}.${format}`

  if (format === 'csv') {
    exportToCsv(rows, filename)
  } else {
    exportToJson(rows, filename)
  }
}

/**
 * basic: scrapes every page of the table (walkQueryInsightsPages of page.ts) and produces one file. When it is done, it
 * is back on the starting page. The final check is the same as for indexes: it warns if there are fewer rows than the
 * total in the label (the larger of start and end); the file still comes out.
 */
async function exportBasic({
  format,
  startPath,
  controller,
  setIsExporting,
  setProgress,
  trackExport,
  startTime,
}: {
  format: QueryInsightsFormat
  startPath: string
  controller: AbortController
  setIsExporting: (value: boolean) => void
  setProgress: (update: ExportProgress | null | ((previous: ExportProgress | null) => ExportProgress | null)) => void
  trackExport: (outcome: { [key: string]: any }) => void
  startTime: number
}): Promise<void> {
  // INFO: The total stated by the label (measured: ko ` 1~10/100 `, en ` 1 – 10 of 100 `). It is the denominator of the
  // progress and the basis of the final check.
  const expected = readQueryInsightsTotal()

  setIsExporting(true)
  setProgress({ rows: 0, pages: 0, expected, streaming: false, canceling: false })

  const stillHere = () => consolePath() === startPath
  const assertStillHere = () => {
    if (!stillHere()) {
      throw new InsightsPageLeft()
    }
  }

  const rows: QueryInsightsTableRow[] = []

  await walkQueryInsightsPages<QueryInsightsTableRow>({
    signal: controller.signal,
    stillHere,
    // INFO: Checked **before** scraping: if scraping threw `no query insights table` first on a screen that was left,
    // the 'failed' alert would appear (the same as for indexes).
    scrap: () => {
      assertStillHere()
      return scrapQueryInsightsPage()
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

  const endCount = readQueryInsightsTotal()
  const expectedCount = expected === null ? endCount : endCount === null ? expected : Math.max(expected, endCount)
  const missingCount = expectedCount === null ? 0 : Math.max(0, expectedCount - count)

  writeFile(rows, format)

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
 * advanced: produces the file from the list this tab has received. It neither waits nor turns pages (there is no
 * progress card). Before creating the file, it checks against the screen: the total in the label = the received count
 * (skipped if the label cannot be read), and **every query text on this page** is in the received list. If a request
 * fails while the period is being changed, the bridge sends nothing and the list of the previous period stays; most of
 * those cases are caught here (the count or the queries differ). Two periods with the same queries and the same count
 * cannot be told apart; `periodStart` and `periodEnd` in the file state the period of that list.
 */
function exportAdvanced({
  project,
  databaseId,
  format,
  trackExport,
  startTime,
}: {
  project: string
  databaseId: string
  format: QueryInsightsFormat
  trackExport: (outcome: { [key: string]: any }) => void
  startTime: number
}): void {
  const captured = capturedQueryInsights(project, databaseId)

  if (captured === null) {
    throw new InsightsNotReceived()
  }

  const capturedCount = captured.queries.length
  const screenTotal = readQueryInsightsTotal()

  if (screenTotal !== null && screenTotal !== capturedCount) {
    throw new InsightsStaleCapture()
  }

  const known = new Set(captured.queries.map((query) => query.text))

  if (readQueryInsightsPageQueries().some((text) => !known.has(text))) {
    throw new InsightsStaleCapture()
  }

  if (capturedCount <= 0) {
    alert(getMessages().alert.noData)
    trackExport({ success: false, failure_reason: 'no_rows' })
    return
  }

  writeFile(queryInsightFileRows(captured.queries, captured.interval), format)

  trackExport({
    success: true,
    count_table: capturedCount,
    count_expected: screenTotal,
    count_missing: 0,
    integrity: judgeExportIntegrity({ expected: screenTotal, missing: 0, noCache: 0, partial: 0 }),
    duration: (Date.now() - startTime) / 1000,
  })
  // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing does.
  showExportNewsToast()
}

/**
 * The mark of the browser's translator: `translated-ltr` or `translated-rtl` on `<html>` (the first check of
 * isPageTranslated in firestore/util.ts). The second check of that function (the English aria-label of the paginator)
 * cannot be used on this screen, because the console translates it into its own language (header comment of page.ts).
 */
function isTranslatedByBrowser(): boolean {
  const { classList } = document.documentElement

  return classList.contains('translated-ltr') || classList.contains('translated-rtl')
}

/**
 * The current path of the console tab, read through consoleLocation. In the extension it equals `location.pathname`.
 */
function consolePath(): string {
  return new URL(consoleHref()).pathname
}

/** How long to wait for the path to change when classifying a failure (the same value as for indexes). */
const PAGE_LEFT_SETTLE_MS = 300

async function hasLeftPageSoon(startPath: string): Promise<boolean> {
  if (consolePath() !== startPath) {
    return true
  }

  await new Promise((resolve) => setTimeout(resolve, PAGE_LEFT_SETTLE_MS))

  return consolePath() !== startPath
}

/** How often the table is read again: the same value as for indexes and Authentication. */
const PRESENCE_INTERVAL_MS = 500

/**
 * Whether the table has rows (readQueryInsightsPresence of page.ts). Changing the period makes the console render again
 * without any signal, so it is read again.
 */
export function useFirestoreQueryInsightsPresence(): QueryInsightsPresence {
  const [presence, setPresence] = useState(() => readQueryInsightsPresence())

  useEffect(() => {
    const read = () => {
      setPresence(readQueryInsightsPresence())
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
 * The fixed messages we throw, which may be sent as they are as a failure reason. The patterns match the whole text, so
 * no other text can be sent.
 */
const KNOWN_FAILURES = [
  /^timeout while moving to the (previous|next) page$/,
  /^no (previous|next) button$/,
  /^no query insights table$/,
  /^no project in the console URL$/,
  /^no database in the console URL$/,
]

/**
 * @internal Exported only for tests.
 *
 * This screen's `failure_reason`: **a closed set** (the same rule as for indexes). For our fixed messages it is e.g.
 * `Error: no query insights table`; for anything else only the name of the exception (`TypeError`), `Error` if the name
 * does not look like a word, and `unknown` if it is not an Error. Neither the message nor `String(e)` is sent (they
 * could quote query text). `no_rows`, `canceled`, `no_capture`, `stale_capture`, `page_left` and `page_translated` are
 * sent separately by the callers.
 */
export function failureReasonOf(e: unknown): string {
  if (!(e instanceof Error)) {
    return 'unknown'
  }

  const name = /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error'

  return KNOWN_FAILURES.some((pattern) => pattern.test(e.message)) ? `${name}: ${e.message}` : name
}
