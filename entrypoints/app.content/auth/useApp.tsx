import { useCallback, useEffect, useRef, useState } from 'react'

import { getMessages } from '../../../utils/i18n/current'
import {
  appliedAuthTimestampFormat,
  appliedCsvDelimiter,
  appliedJsonLayout,
  authValueFormatProps,
  exportFileFormat,
} from '../../../utils/exportOptions'
import type { ExportOptions } from '../../../utils/exportOptions'
import type { AuthUserRecord } from '../../../utils/authUsers'
import {
  csvOptionsFor,
  exportEntities,
  failJsonMapKey,
  failPageJumped,
  failPageTranslated,
  shouldStreamToFile,
} from '../firestore/useApp'
import type { ExportProgress } from '../firestore/useApp'
import { readAccountUserId } from '../firestore/identity'
import { withAllColumns } from '../firestore/pipelineEntity'
import {
  EXPORT_FILE_TYPES,
  ExportCanceled,
  JsonMapKeyError,
  PageJumped,
  PageTranslated,
  canMovePage,
  createEntityFileWriter,
  isPageTranslated,
  judgeExportIntegrity,
  moveBackPages,
  movePage,
  openFileSink,
  readQueryResultCount,
  streamQueryResult,
} from '../firestore/util'
import type { EntityFileOptions, FileSink } from '../firestore/util'
import { consoleHref } from '../consoleLocation'
import { langProps } from '../i18n'
import { capturedAuthUser, countCapturedAuthUsers } from './capture'
import {
  AUTH_ADVANCED_COLUMNS,
  authFallbackEntity,
  authUserEntity,
  formatAuthUserTimes,
  projectOfConsoleUrl,
  readAuthUsersPresence,
  recordMatchesRow,
  scrapAuthUsersTable,
} from './users'
import type { AuthUsersRow } from './users'
import type { GatedLicense } from '../../../utils'
import { liveLicense, useLicenseGate } from '../licenseGate'
import { allowInProject, hasAllFeatures } from '../plan/projectPlan'
import { useExportOptions } from '../ui/useExportOptions'
import { alertFailure } from '../reportFailure'
import { showExportNewsToast } from '../newsToast'

/**
 * The `screen` of analytics events: Authentication > Users (2026-09-29). **It is a contract from the moment it is
 * sent** (docs/analytics.md).
 */
export const AUTH_USERS_SCREEN = 'auth_users'

/**
 * The key column of the JSON map (`jsonLayout: 'map'` in the export options): the column that identifies the user. In
 * both basic and advanced `uid` comes first, and duplicate UIDs are dropped before they are written to the file
 * (`count_duplicate`), so on this screen the map never fails to find its key (if it still happens, the export stops the
 * same way as in Firestore: `failJsonMapKey`).
 */
const AUTH_MAP_KEY = 'uid'

/**
 * The most pages to go **back** through to the starting page after the file is fully written. In this table the console
 * asks the server again on every page move (measured, 0.35~0.5 seconds each), so the way back costs one request per
 * page. Beyond 20 (about 10 seconds) we do not go back and leave the user on the last page: the position on screen is a
 * nicety, and the user already has the file.
 */
const RESTORE_PAGE_LIMIT = 20

/**
 * How long to wait before looking again when a row has no record or its record disagrees with the screen. If the
 * response is an XHR it is already here before the table is drawn (measured: the interceptor's loadend is the end of
 * that request). If it came by fetch (never seen), it can be slightly late while the clone is being read.
 */
const RECORD_WAIT_MS = 1_000
const RECORD_POLL_MS = 50

/**
 * Whether an export is running in this tab. It is kept **in the module**. When the console redraws the card and the
 * host is attached again, the React state starts over but the running export can still be there, and two exports
 * clicking one paginator together would ruin both files.
 */
let isAuthExportRunning = false

/**
 * The users table was left (SPA navigation to another project or another screen). Stops the running export so that it
 * does not scrape the table of another project or screen.
 */
class AuthUsersPageLeft extends Error {
  constructor() {
    super('left the users page')
    this.name = 'AuthUsersPageLeft'
  }
}

/**
 * The export is advanced, but this tab received no record at all for the starting page (the extension was attached
 * later than the page, a tenant screen, …).
 */
class AuthUsersNotReceived extends Error {
  constructor() {
    super('users list not received')
    this.name = 'AuthUsersNotReceived'
  }
}

/**
 * The export of Authentication > Users (2026-09-29). It works **the same way** as basic in the Firestore query builder:
 * it scrapes the table the console draws, page by page (streamQueryResult in util.ts; this screen uses the same
 * `mat-paginator` and has only one table, measured). For each scraped row, advanced looks up the record this tab
 * received (capture.ts) by UID and replaces the row with the original values.
 *
 * Differences from Firestore:
 *
 * - **The console calls the user lookup again on every page move** (measured, also when going back to an earlier page).
 *   So the records for advanced fill up while the export runs. Only the starting page is an exception: if its records
 *   are missing, we go to the next page and come back so that the console asks again (`refreshStartPage`).
 * - **The server does the paging** (offset). If users sign up or are deleted during the run, a user can cross a page
 *   boundary and appear twice or be missed. So rows with a duplicate UID are dropped (`count_duplicate`), and if the
 *   total is below the number in the label, the same warning as in Firestore is shown.
 * - **A record is used only when it matches that row on the screen** (recordMatchesRow in users.ts). If it disagrees or
 *   is missing, we wait briefly and look again; if that does not help, we write a row holding only the values that mean
 *   the same in both files, and put the UID in the error file on this device.
 * - **The file is written first, and then we go back to the starting page** (the way back is also one request per page:
 *   `RESTORE_PAGE_LIMIT`).
 * - **The set of values that are never sent anywhere is wider than in Firestore**: the rows hold end users' emails and
 *   phone numbers. Events carry only counts and verdicts: no verdict samples (`integrity_*`), no `advanced_diff_*`, no
 *   query, and the failure reason is a closed set (`failureReasonOf`).
 * - Nothing is written to the read meter or the Firestore document cache.
 * - **It follows four export options** (2026-10-10). Flattening, the CSV delimiter and the JSON layout (the map's key
 *   is `uid`) apply on every plan, the timestamp format on advanced only (`appliedAuthTimestampFormat` in
 *   utils/exportOptions.ts). Document path, document times and the reference format have no meaning on this screen.
 */
export function useAuthUsersApp() {
  const [license, setLicense] = useState<GatedLicense | null | undefined>()

  // INFO: The export options (ui/useExportOptions.ts, the same hook as the Firestore query view). Saving in the toolbar
  // popup updates the tags in open tabs and the next export.
  const { options, saveOptions } = useExportOptions()

  useEffect(() => {
    ;(async () => {
      // INFO: The same place in Firestore (useFirestoreApp) leaves the license undefined forever when it receives an
      // `{ error }` envelope, so the button never appears. That is pinned as a known bug. We do not carry that bug over
      // here: if the first read fails the user is basic, and if the verification fails the value of the first read
      // stays.
      let stored: GatedLicense | null = null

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

  // INFO: When this screen unmounts (the console redrew the card, or the user went to another screen), stop the running
  // export. Do not let it keep clicking the paginator with neither a progress card nor a cancel button.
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

  const onExport = useCallback(
    async ({ format }: { format: 'csv' | 'json' }) => {
      if (license === undefined || isAuthExportRunning) {
        return
      }

      // INFO: Active project (2026-12-13, plan/projectPlan.ts). When a free user clicks in another project, the pricing
      // dialog opens. It is synchronous (the save dialog is the first await).
      if (!allowInProject('export')) {
        return
      }

      // INFO: The license at the moment of the click, taken synchronously, before the first await (licenseGate.ts). If
      // the pass has just ended, this export is already a free one.
      const live = liveLicense(license)

      if (live !== license) {
        setLicense(live)
      }

      // INFO: Whether every feature is available in this project (2026-12-13: Pro, or the active project). In the
      // active project a free user also gets the same file as Pro (from the received records).
      const full = live !== null || hasAllFeatures()

      isAuthExportRunning = true

      try {
        await exportAuthUsers({ format, license: live, full, options, abortRef, setIsExporting, setProgress })
      } finally {
        isAuthExportRunning = false
      }
    },
    [license, options],
  )

  return {
    license,
    setLicense,
    isExporting,
    progress,
    cancel,
    onExport,
    options,
    saveOptions,
  }
}

async function exportAuthUsers({
  format,
  license,
  full,
  options,
  abortRef,
  setIsExporting,
  setProgress,
}: {
  format: 'csv' | 'json'
  license: GatedLicense | null
  /**
   * Whether every feature is available in this project (2026-12-13: Pro, or the active project). It decides the plan
   * (the file). The license only supplies the event's `licensed` and `license_id`.
   */
  full: boolean
  /** The export options at the moment of the click. */
  options: ExportOptions
  abortRef: { current: AbortController | null }
  setIsExporting: (value: boolean) => void
  setProgress: (update: ExportProgress | null | ((previous: ExportProgress | null) => ExportProgress | null)) => void
}): Promise<void> {
  const plan: 'basic' | 'advanced' = full ? 'advanced' : 'basic'
  // INFO: The options at the moment of the click (see the header comment). Flattening and the delimiter matter only for
  // CSV, and the JSON layout only for JSON, where it changes the file format (extension). `format` goes into the event
  // as the menu item that was clicked (same as Firestore). The timestamp format is advanced only.
  const csvOptions = csvOptionsFor(format, options)
  const fileFormat = exportFileFormat(format, options)
  const fileOptions: EntityFileOptions = { ...csvOptions, mapKey: AUTH_MAP_KEY }
  const timestampFormat = appliedAuthTimestampFormat(options, plan)

  // INFO: Read at the very start, so that events for failures that end before a file is created carry it too. It is
  // synchronous, so the rule that the save dialog is the first await is not affected. This is the email of the console
  // **operator** (read only from the meta tag), not one of the end users' emails that fill this screen.
  const accountEmail = readAccountUserId()
  const startTime = Date.now()
  const startPath = consolePath()
  const project = projectOfConsoleUrl(new URL(consoleHref()))

  let sink: FileSink | null = null

  const trackExport = (outcome: { [key: string]: any }) => {
    requestTrack(
      'export',
      {
        plan,
        screen: AUTH_USERS_SCREEN,
        format,
        ...licenseProps(license),
        isTrial: false,
        ...langProps(),
        stream: sink !== null,
        // INFO: What was applied to this file (same rule as Firestore: false or null when it has no meaning for the
        // format). Document path and document times do not exist on this screen.
        csv_flatten: csvOptions.flatten,
        json_layout: appliedJsonLayout(format, options),
        csv_delimiter: appliedCsvDelimiter(format, options),
        document_path: false,
        document_times: false,
        ...authValueFormatProps(options, plan),
        // INFO: Type-preserving JSON is about Firestore values, so this screen does not follow it.
        json_types: false,
        duration: (Date.now() - startTime) / 1000,
        ...outcome,
      },
      accountEmail,
    ).catch((e) => console.log(e))
  }

  // INFO: In a translated table the dates and provider names are translated (measured). Check before opening the save
  // dialog, and before asking for the starting page again for advanced (refreshStartPage). If translation is turned on
  // during the run, the page walk throws (PageTranslated).
  if (isPageTranslated()) {
    failPageTranslated(trackExport)
    return
  }

  // INFO: The number of users the label states (measured `1 – 50 of 64`; it had this shape in the Korean console too).
  // It is the denominator of the progress and the basis for deciding whether to stream the file.
  const expected = readQueryResultCount()

  // INFO: Whether to stream is decided by the size estimated from that number and the rows of the current page
  // (shouldStreamToFile in firestore/useApp.tsx). Rows in advanced come from the records, not from the table, and are
  // wider, so rows whose record this tab has received are measured in that shape (the timestamp text is not converted,
  // since its length is similar in every format).
  const readSizeSample = () => {
    const rows = scrapAuthUsersTable()

    if (plan === 'basic' || project === null) {
      return rows
    }

    return rows.map((row) => {
      const record = capturedAuthUser(project, String(row.uid))

      return record === undefined ? row : authUserEntity(record)
    })
  }

  if (shouldStreamToFile(expected, readSizeSample)) {
    try {
      // INFO: **This is the first await of this export** (the save dialog needs transient user activation; see the same
      // place in firestore/useApp.tsx).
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
  setProgress({ rows: 0, pages: 0, expected, streaming: sink !== null, canceling: false })

  // INFO: The number of pages to go back through after the file is fully written. On failure or cancel we do not go
  // back (Firestore does not either).
  let pagesToRestore = 0

  try {
    if (project === null) {
      throw new Error('no project in the console URL')
    }

    // INFO: Looks at **the path only**. A missing table can mean that the user left (the console clears the screen
    // before it changes the URL) or that the console changed its table. Swallowing the latter as 'left' would turn a
    // console breakage into a silent page_left. When there is no table the scrape throws, and the catch tells the two
    // apart by the path a moment later.
    const assertStillOnPage = () => {
      if (consolePath() !== startPath) {
        throw new AuthUsersPageLeft()
      }
    }

    // INFO: Check **before** the scrape. The page walk calls the scrape before onPage, so checking only in onPage would
    // let the scrape on a screen the user has left throw `no users table` first, and a 'failed' alert would appear
    // (caught by test/authApp.export.test.ts).
    const scrap = () => {
      assertStillOnPage()
      return scrapAuthUsersTable()
    }

    if (plan === 'advanced') {
      await refreshStartPage(project, controller.signal)
    }

    const writer = sink ? createEntityFileWriter(sink, fileFormat, fileOptions, controller.signal) : null
    const entities: AuthUsersRow[] = []
    const seen = new Set<string>()
    // INFO: The UIDs of rows whose record could not be used. **Counted on every plan**: like the cache verdict in
    // Firestore, this number measures, for basic users as well, whether this tab is receiving the console's responses
    // (only the count goes into the event). The UIDs are written only to the error file on this device.
    const noCacheIds: string[] = []
    let duplicates = 0
    let count = 0
    let isFirstPage = true

    const onPage = async (pageRows: Array<{ [key: string]: any }>, scraped: { rows: number; pages: number }) => {
      assertStillOnPage()
      setProgress((previous) => (previous ? { ...previous, rows: scraped.rows, pages: scraped.pages } : previous))

      // INFO: Drop UIDs already written from an earlier page: a sign-up or deletion during the run moved the user
      // across a page boundary.
      const rows = pageRows.filter((row) => {
        const uid = String(row.uid)

        if (seen.has(uid)) {
          duplicates += 1
          return false
        }

        seen.add(uid)
        return true
      })

      // INFO: Only advanced waits. basic does not write the records to the file, it only counts them.
      const records = await recordsForRows(project, rows, plan === 'advanced' ? controller.signal : null)

      // INFO: If the user canceled or left during the wait, that takes precedence. Otherwise the records that did not
      // arrive would be read as 'the list was not received' (2026-09-29 code review).
      if (controller.signal.aborted) {
        throw new ExportCanceled()
      }

      assertStillOnPage()

      if (plan === 'advanced' && isFirstPage && rows.length > 0 && records.every((record) => record === undefined)) {
        throw new AuthUsersNotReceived()
      }

      isFirstPage = false

      const pageEntities = rows.map((row, index) => {
        const record = records[index]

        if (record === undefined) {
          noCacheIds.push(String(row.uid))
        }

        if (plan === 'basic') {
          return row
        }

        // INFO: A reduced row has no times. When timestampFormat is null (basic), execution never gets here.
        const entity =
          record === undefined
            ? authFallbackEntity(row)
            : formatAuthUserTimes(authUserEntity(record), timestampFormat ?? 'iso')

        // INFO: In CSV a reduced row also has all the columns in the same order. If the first row were a reduced one,
        // the column order would follow it and the header would change (2026-09-29 code review).
        return format === 'csv' ? withAllColumns(entity, AUTH_ADVANCED_COLUMNS) : entity
      })

      count += pageEntities.length

      if (writer) {
        await writer.writePage(pageEntities)
        return
      }

      entities.push(...pageEntities)
    }

    // INFO: When the result is empty the console removes the whole paginator (measured). Export is disabled then, but
    // if a table without a paginator ever appears, scrape that one page: streamQueryResult throws when there is no
    // paginator.
    if (document.querySelector('mat-paginator')) {
      const walked = await streamQueryResult({
        signal: controller.signal,
        scrap,
        restore: false,
        onPage,
      })

      pagesToRestore = walked.pagesAfterStart
    } else {
      const rows = scrap()
      await onPage(rows, { rows: rows.length, pages: 1 })
    }

    if (count <= 0) {
      await abortSink(sink)

      alert(getMessages().alert.noData)
      trackExport({ success: false, failure_reason: 'no_rows' })
      return
    }

    // INFO: Whether as many users were scraped as the label states: the same check as basic in Firestore. It uses the
    // count after duplicate rows are dropped. Only a shortfall counts (no negative number is sent). **It compares with
    // the larger of the labels at the start and at the end.** The server pages by offset, so when a user on an earlier
    // page is deleted during the run, the next page shifts up by one and a user who still exists is skipped. The label
    // at the end is also one lower, so comparing with that label alone would show no shortfall (2026-09-29 code
    // review).
    const endCount = readQueryResultCount()
    const expectedCount = expected === null ? endCount : endCount === null ? expected : Math.max(expected, endCount)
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

    // INFO: In advanced, rows whose record could not be used keep only the values that mean the same in both files.
    // Those UIDs are reported in a file on this device (the same place as the Firestore error file; the text is
    // separate, to fit the users table).
    if (plan === 'advanced' && noCacheIds.length > 0) {
      exportAuthUsersErrorTxt(noCacheIds, `firexport_error_${nowUnix}.txt`)
    }

    trackExport({
      success: true,
      count_table: count,
      count_expected: expectedCount,
      count_missing: missingCount,
      count_cache: countCapturedAuthUsers(project),
      count_noCache: noCacheIds.length,
      count_duplicate: duplicates,
      integrity: judgeExportIntegrity({
        expected: expectedCount,
        missing: missingCount,
        noCache: noCacheIds.length,
        partial: 0,
      }),
      duration: (Date.now() - startTime) / 1000,
    })
    // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing does.
    showExportNewsToast()

    if (missingCount > 0 && expectedCount !== null) {
      alert(getMessages().alert.rowWarning(count, expectedCount))
    }

    // INFO: Go back to the starting page after the file has been received (the overlay stays up meanwhile, so that it
    // does not collide with the user clicking the paginator). If it is far, do not go back (RESTORE_PAGE_LIMIT).
    if (pagesToRestore > 0 && pagesToRestore <= RESTORE_PAGE_LIMIT) {
      setProgress(null)
      await moveBackPages(pagesToRestore)
    }
  } catch (e) {
    await abortSink(sink)

    // INFO: If the path has changed, the user left, whatever stopped the export. The gate takes the screen down and
    // aborts the export, so the export of a user who left usually throws as canceled. A user who clicked the cancel
    // button is still on that screen (2026-09-29 code review).
    if (e instanceof AuthUsersPageLeft || consolePath() !== startPath) {
      trackExport({ success: false, failure_reason: 'page_left' })
      return
    }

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

    if (e instanceof AuthUsersNotReceived) {
      alert(getMessages().authExport.notReceived)
      trackExport({ success: false, failure_reason: 'no_capture' })
      return
    }

    // INFO: On a screen that was left, both the scrape and the page move throw (`no users table`, `no tbody`,
    // `no next button`, the move timeout). That too means the user left, not that something broke. The console can
    // clear the screen first and change the URL later, so wait briefly and then look at the path. If the path is
    // unchanged it is a real failure (the console changed its table), and it is not swallowed silently.
    if (await hasLeftUsersPageSoon(startPath)) {
      trackExport({ success: false, failure_reason: 'page_left' })
      return
    }

    console.log(e)
    alertFailure(getMessages().alert.failed, 'Authentication', 'Export', e)

    trackExport({ success: false, failure_reason: failureReasonOf(e) })
  } finally {
    abortRef.current = null
    setProgress(null)
    setIsExporting(false)
  }
}

/**
 * advanced only. If the starting page **is the first page** and the records of its rows are missing or disagree with
 * the screen, go to the next page and come back so that the console asks for that page again. If it is not the first
 * page there is nothing to do: the page walk asks for every page anew on its way to the first page (STEP1) and on its
 * way forward again (STEP2). If there is only one page there is nowhere to go; if no record exists then, the first page
 * ends in `AuthUsersNotReceived`.
 */
async function refreshStartPage(project: string, signal: AbortSignal): Promise<void> {
  if (!document.querySelector('mat-paginator') || canMovePage('prev') || !canMovePage('next')) {
    return
  }

  const rows = scrapAuthUsersTable()

  if (rows.every((row) => isFresh(project, row))) {
    return
  }

  await movePage('next')

  if (signal.aborted) {
    throw new ExportCanceled()
  }

  await movePage('prev')
}

/**
 * The usable record for each row (one that matches the screen). With a `signal`, if any row has a missing or mismatched
 * record, it waits briefly and looks again (advanced). With null it looks only at what is there now (basic, which only
 * counts).
 */
async function recordsForRows(
  project: string,
  rows: AuthUsersRow[],
  signal: AbortSignal | null,
): Promise<Array<AuthUserRecord | undefined>> {
  const deadline = Date.now() + RECORD_WAIT_MS

  while (signal && !signal.aborted && Date.now() < deadline && !rows.every((row) => isFresh(project, row))) {
    await new Promise((resolve) => setTimeout(resolve, RECORD_POLL_MS))
  }

  return rows.map((row) => {
    const record = capturedAuthUser(project, String(row.uid))
    return record && recordMatchesRow(record, row) ? record : undefined
  })
}

/**
 * The current path of the console tab. Read through consoleLocation, not `location` (see its header comment). In the
 * extension it equals `location.pathname`.
 */
function consolePath(): string {
  return new URL(consoleHref()).pathname
}

/** How long to wait for the path to change when classifying a failure. */
const PAGE_LEFT_SETTLE_MS = 300

/**
 * Whether the user left the users page where the export started: the path has changed, now or a moment later (SPA
 * navigation to another project or another screen).
 */
async function hasLeftUsersPageSoon(startPath: string): Promise<boolean> {
  if (consolePath() !== startPath) {
    return true
  }

  await new Promise((resolve) => setTimeout(resolve, PAGE_LEFT_SETTLE_MS))

  return consolePath() !== startPath
}

function isFresh(project: string, row: AuthUsersRow): boolean {
  const record = capturedAuthUser(project, String(row.uid))
  return record !== undefined && recordMatchesRow(record, row)
}

/** How often the users table is read again. The same value as useResultPresence in Firestore. */
const PRESENCE_INTERVAL_MS = 500

/**
 * Whether the table has rows (readAuthUsersPresence in users.ts). The console redraws the table on every search and
 * page move without announcing it, so we read it again.
 */
export function useAuthUsersPresence(): 'rows' | 'empty' | 'unknown' {
  const [presence, setPresence] = useState(() => readAuthUsersPresence())

  useEffect(() => {
    const read = () => {
      setPresence(readAuthUsersPresence())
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
 * The fixed messages we throw: the ones this screen's export may send as the failure reason as they are. They come from
 * page moves (firestore/util.ts), finding the table (users.ts) and reading the URL. The patterns match the whole
 * message, so no other text can be sent.
 */
const KNOWN_FAILURES = [
  /^timeout while moving to the (previous|next) page$/,
  /^no (prev|next|navigation) button$/,
  /^no tbody$/,
  /^no users table$/,
  /^no project in the console URL$/,
]

/**
 * @internal Exported for tests only.
 *
 * The `failure_reason` of this screen: **a closed set.** For one of our fixed messages it has the same shape as on the
 * Firestore path (`Error: timeout while moving to the next page`), so the same breakage on the two screens gives the
 * same value. For anything else it is only the name of the exception (`TypeError`), `Error` if the name is not shaped
 * like a word, and `unknown` if it is not an Error. Neither the message (JSON.parse quotes its input, and on this
 * screen the input can be an end user's email) nor `String(e)` is sent. `canceled`, `no_rows`, `no_capture`,
 * `page_left`, `page_jumped` (2026-10-22) and `page_translated` (2026-11-02) are sent separately by the callers.
 */
export function failureReasonOf(e: unknown): string {
  if (!(e instanceof Error)) {
    return 'unknown'
  }

  const name = /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error'

  return KNOWN_FAILURES.some((pattern) => pattern.test(e.message)) ? `${name}: ${e.message}` : name
}

/**
 * Downloads the UIDs of users whose record could not be used in advanced, as a text file on this device. **It is file
 * content, so it is not translated** (the same rule as exportErrorTxt in Firestore; the text of that file is about
 * documents, so this one is written separately). It is not sent anywhere.
 */
function exportAuthUsersErrorTxt(uids: string[], filename: string): void {
  const text =
    'These users were exported with only their UID, disabled flag and the email or phone number shown in the users table, because this tab had not received their current records from the console.' +
    '\n' +
    'Click the refresh button above the users table and export again.' +
    '\n\n' +
    uids.join('\n')

  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** Discards the file being written. Even if discarding throws, it does not hide the original failure. */
async function abortSink(sink: FileSink | null): Promise<void> {
  try {
    await sink?.abort()
  } catch (e) {
    console.log(e)
  }
}
