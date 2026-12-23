// Firexport export verification harness (Tier 2): the runner.
//
// **This file breaks a design rule of Tier 1 on purpose.** The header comment of console-snapshot.mjs says "It exports
// nothing and does not press Export. It does not even click." Here it really clicks and really receives files. The rule
// has not gone away; it got an exception, and that is why this is a separate command and a separate file.
//
// What it does: in the console query view tab of a development browser that is already running, it presses Export once
// (once per format), redirects the file the browser saves to a temporary directory we made, and checks that the file
// follows the contract. If Tier 1 proves "the selectors are still there", Tier 2 proves "a real export still produces a
// correct file".
//
// ── The CDP/click path of this file really ran on 2026-08-27. ──────────────────────────────────
// The session that wrote this file could not run a single line of it (both starting and driving a browser were
// forbidden). The maintainer ran it that day, **three times, not once. The first two threw and left no report.**
//  - Run 1: exit 2 (EXTENSION_NOT_MOUNTED). The probe only read the outermost window.fetch, but the console is Angular,
//    so Zone.js had wrapped our interceptor and the mark was one layer down, in __zone_symbol__OriginalDelegate. **It
//    was a harness bug**: the commit that fixed it touched neither entrypoints/ nor utils/. The extension had been
//    attached and healthy all along.
//  - Run 2: exit 1 (EXPORT_CONTROL_NOT_FOUND, json leg). The csv leg succeeded and even received its file, and then the
//    host disappeared. It was a **product regression**: the location watcher of wxt 0.21 fired before the navigation
//    was committed (fixed with patches/wxt@0.21.4.patch and confirmed by eye in the browser).
//  - Run 3: after both fixes. exit 0 · PASS 25 / FAIL 0 / SKIP 0. **This is the only run that left a report.**
//  (Between runs 1 and 2 there was one more --read-only run: exit 0 · PASS 1 / FAIL 0 / SKIP 24. That mode neither
//  clicks nor downloads, so it is not counted together with the three above.)
//
// **Confirmed.**
//  - Browser.setDownloadBehavior works **in a browser-level session**. The downloads went to the temporary directory we
//    made.
//  - behavior: 'allowAndName' saves the file as <downloadPath>/<guid>. The name on disk was a guid with no information
//    in it. The original name was not traced back from that guid; downloadWillBegin gave it as suggestedFilename, and
//    the file name pattern check uses only that field.
//  - downloadWillBegin fires for blob downloads too and carries suggestedFilename. Completion was detected as well.
//  - Both clicks of run 3 caused a real export, and each became one file. That the two happened **within one page
//    load** is the machine evidence for the wxt patch. (By which path a click reaches the listener is under "Still an
//    inference" below.)
//  - The shadow root is still open (the preflight passed).
//
// **Still an inference: none of the three runs answered these.**
//  - That the same call **is refused in a page session**. We only saw that it works at the browser level; that it does
//    not work at the page level was not even tried. Only half of the claim is confirmed.
//  - That without eventsEnabled not a single downloadWillBegin / downloadProgress arrives. The harness always runs with
//    it on. It has never been turned off.
//  - That without Page.enable a native alert blocks the renderer and Runtime.evaluate never returns.
//  - **That el.click() bubbles across the shadow boundary and reaches the delegated listener of React 19.** All we saw
//    is the result: 2 clicks, 2 exports, 2 files. Neither where the listener is attached nor which path the event took
//    was measured.
//  - **The dialog path was not exercised at all.** In run 3, the one with a report, not a single dialog appeared (the
//    first two have no report, so nothing can be said about them). So both the classification of classifyDialog and the
//    "responsibility to close" that we took on by turning on Page.enable are still unverified against a real alert. The
//    green of alert.noFailure / alert.noEmptyData / alert.knownOnly means "there was no dialog", not "the handling is
//    right".
//  - That totalBytes is filled in for a blob download. The size was read from disk, not from the event.
// **This list is not shortened by reading the code.** Only a run that really exercised that path moves a line out of
// here.
//
// What it does not do:
//  - **It does not start a browser.** It only attaches. It does not attach to anything that is not loopback.
//  - **It does not navigate the page.** Export does really move the paginator, though. That is done by the product, not
//    by us, and it cannot be undone (util.ts STEP3 swallows it).
//  - **advanced is out of scope.** If it detects a profile with a license, it refuses with exit 2 **without clicking**.
//    Activations are deducted irreversibly, and seeding a key is forbidden. So this tool does not prove the
//    page↔content bridge or the advanced cache.
//  - **It does not print file content to stdout.** Not one character of a cell value, a Document ID or a column name.
//  - **It does not look at the network.** It does not turn on the Network domain, and there is no code that calls
//    getResponseBody. Without the ability there is no accident.
//
//   FIREXPORT_DEV_CDP_PORT=9333 FIREXPORT_CONSOLE_URL='…&view=query-view' pnpm console:export
//   … pnpm console:export --read-only          no click. Only answers the collection_group question
//   … pnpm console:export --format csv         (default both)
//   … pnpm console:export --json               output for machines
//
// **People and agents alike run it when needed (2026-09-01).** It has a price that cannot be undone, though, so say so
// in one line before running it. The browser must already be running, and signing in there is still something only a
// person can do.
//
// Biome does not process this file (.mjs is outside files.includes). Match the style by hand.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  HarnessError,
  attach,
  evaluateInPage,
  pickConsoleTarget,
  readVersion,
  requireEnv,
  waitForDataView,
  writeStderr,
  writeStdout,
} from './console-cdp.mjs'
import { EXIT, redactUrl } from './console-contract.mjs'
import { probeConsoleContract } from './console-probe.mjs'
import {
  classifyDialog,
  displayOneLine,
  exitCodeForExportErrorCode,
  parseTimeoutMs,
  verifyExport,
} from './console-export-verify.mjs'
import {
  firexportClickExport,
  firexportCollectionGroupProbe,
  firexportPreflightProbe,
  firexportProgressProbe,
} from './console-export-probe.mjs'

/* --------------------------------------------------------------- Constants */

// The worst **normal** interval between pages is moveTo 1 second + PAGE_MOVE_GRACE_MS 10 seconds = 11 seconds. 30
// seconds is 2.7 times that, so a slow but normal page cannot hit it. At the same time it catches a run that has really
// stopped within 30 seconds. (A dead paginator button, with aria-disabled gone, does not end here: the page move of
// STEP1 times out after those 11 seconds and the export fails.)
const STALL_TIMEOUT_MS = 30_000
// For when downloadWillBegin came but the final state does not. A blob download involves no network.
const DOWNLOAD_SETTLE_MS = 60_000
// The upper limit for waiting until the overlay goes off after the download completes. There is no sleep here because
// the warning alert appears **right after** the download completes: when the overlay is off, every dialog has already
// come (the finally of useApp.tsx runs after the alert).
const POST_DOWNLOAD_DRAIN_MS = 15_000
// The default of the hard timeout (FIREXPORT_EXPORT_TIMEOUT_MS, 10 minutes by default) and the validation of its value
// are in console-export-verify.mjs (DEFAULT_HARD_TIMEOUT_MS / parseTimeoutMs), in line with the rule that pure judgment
// is gathered there, where none of the transport is dragged in. **Not a measured value.** A large collection can
// honestly take longer than this (11 seconds × the number of pages). The real protection is the stall timer; this is
// only a backstop against a pathological loop.
// The window after a click with no overlay, no dialog and no download. Longer than this means "the handler did not
// run".
const CLICK_ACK_MS = 5_000
const PROGRESS_POLL_MS = 1_000
// It is not fatal when a dialog blocks the polling: the handler releases it within milliseconds. The timeout is short,
// and a round that fails is skipped. **Every decision to finish is made by events; polling is only for diagnosis.**
const PROGRESS_TIMEOUT_MS = 3_000

/* --------------------------------------------------------------- Probes that run inside the page */
//
// They are in scripts/console-export-probe.mjs. They are separate from the runner for the same reason that Tier 1
// separated console-probe.mjs: the probes have to be run against a DOM in happy-dom, and next to the runner that test
// would drag in the whole CDP transport. From over there, test/console.export.test.ts calls them directly in happy-dom.
//
// (This file itself can be imported by now: the entry point at the very bottom is behind isEntrypoint, so importing
// alone runs nothing. The probes still do not move back here.)

/* --------------------------------------------------------------- CLI */

function parseArgs(argv) {
  const options = { json: false, readOnly: false, format: 'both' }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]

    if (arg === '--json') {
      options.json = true
    } else if (arg === '--read-only') {
      options.readOnly = true
    } else if (arg === '--format') {
      const value = argv[i + 1]

      if (value !== 'csv' && value !== 'json' && value !== 'both') {
        throw new HarnessError('BAD_ARGS', `Wrong value for --format: ${value}\nIt must be one of csv | json | both.`)
      }

      options.format = value
      i += 1
    } else {
      throw new HarnessError(
        'BAD_ARGS',
        `Unknown option: ${arg}\nThe only options are --json, --read-only and --format csv|json|both.\n` +
          '**There is no --write and no baseline.** Tier 2 is assertions, not a snapshot, so there is nothing to commit.',
      )
    }
  }

  return options
}

/**
 * The directory that receives the downloads.
 *
 * **It is not inside the repository.** What lands here is the maintainer's real Firestore documents. In the repository
 * tree, a single `git add -A` would send them to a public repository. One line in .gitignore is weak protection against
 * that mistake.
 *
 * **The download directory of the browser profile is not read.** That directory (`.dev-profile/downloads`) is inside a
 * Chrome profile that holds the sign-in session of the test account, and depending on it would tie the harness to
 * chromiumPref in web-ext.config.ts. The downloads are redirected over CDP to a place we chose.
 *
 * **It is not deleted.** Those files are the evidence of this run. The path is printed so that a person can look at
 * them and delete them.
 *
 * **It also returns which branch it was** (provenance). Whether the last line of the report prints `rm -rf <dir>` hangs
 * on this, and it is a question the path string alone cannot answer with certainty: a directory the user chose with
 * FIREXPORT_EXPORT_OUT may also hold files that have nothing to do with this run, and copying and pasting that line as
 * is would mean we made someone delete data that is not ours. If the side that knows (this one) says so, the side that
 * judges does not have to infer it.
 *
 * **It returns an absolute path, on both branches.** mkdtemp simply appends to the string os.tmpdir() gives, so
 * TMPDIR='./-dashtmp' yields the **relative path** '-dashtmp/firexport-tier2-RRrZB0', and the user can give
 * FIREXPORT_EXPORT_OUT as a relative path too. The value goes into the report as artifacts.dir, and the last line of
 * the report is a command to paste straight into a shell. A relative path points to **a different place** depending on
 * the reader's working directory, and if it starts with a dash rm even reads it as an option. The same value also goes
 * to downloadPath of Browser.setDownloadBehavior, which is relative to Chrome's working directory, so a relative path
 * would silently differ from the place we read. resolve is not realpath: symbolic links are left as they are, and only
 * the dependence on the working directory is removed.
 *
 * **It is exported for one test only.** Inside the runner only run() below calls it. The whole property "rm -rf is not
 * printed for someone else's directory" hangs on the two return statements of this function, but the tests on the
 * judging side (console-export-verify.mjs) could only be fed hand-made provenance strings. In other words, the whole
 * suite stayed green even with the two literals swapped. **A safety property that cannot be tested regresses.** So the
 * entry point of this file was wrapped in isEntrypoint below to make it importable, and test/console.export.test.ts
 * calls this function directly.
 */
function rejectPathLineBreaks(name, value) {
  if (!/[\n\r]/.test(value)) {
    return
  }

  // **The value is not inserted as is.** Then this message itself would do the very thing it just blocked, because
  // these lines go to stderr. JSON.stringify escapes not only \n and \r but every C0 control character including ESC,
  // so what the reader sees is a quoted single-line literal.
  throw new HarnessError(
    'BAD_ARGS',
    `${name} contains a line break (\\n or \\r): ${JSON.stringify(value)}\n` +
      'The report of this harness is line-based. A line break in a path slips a line we did not write into that report.\n' +
      "This tool hands a person an rm -rf line to copy and paste, so that would make them delete someone else's directory.\n" +
      'Give a directory path without line breaks or carriage returns.',
  )
}

export function makeDownloadDir() {
  const configured = process.env.FIREXPORT_EXPORT_OUT

  // **A path with a line break is not accepted in the first place. It is filtered out before anything is made.** POSIX
  // allows \n and \r in directory names, so both mkdirSync and mkdtempSync **succeed** here, and then the path flows
  // into the report as artifacts.dir with its provenance. The report is drawn line by line, and its last line is a
  // command offered for a person to copy and paste straight into a shell, so a single line break in the path slips in a
  // line `rm -rf <someone else's path>` that we did not write. The drawing side is being hardened separately, but this
  // is **a value that must not be accepted from the start**. Instead of adding more places that filter, it ends at the
  // producer.
  //
  // **It is thrown outside the try.** Inside, the catch below would overwrite it with OUT_DIR_UNWRITABLE and turn it
  // into a different story, "the directory could not be made". Nothing has been made yet here, and the case is not that
  // it cannot be made but that **the harness was called wrongly**. It is the same branch as the refusal of
  // FIREXPORT_EXPORT_TIMEOUT_MS in run(), so it uses the same code (BAD_ARGS → exit 3).
  if (configured) {
    rejectPathLineBreaks('FIREXPORT_EXPORT_OUT', configured)
  } else {
    // mkdtemp simply appends to the string os.tmpdir() gives. The suffix is ours but the front is not, so a TMPDIR with
    // a line break would go straight into the rm -rf line of the 'harness-temp' branch.
    rejectPathLineBreaks('TMPDIR(os.tmpdir())', tmpdir())
  }

  try {
    if (configured) {
      mkdirSync(configured, { recursive: true, mode: 0o700 })
      // We may have made it (mkdir -p), but it may also have been there already. The two cannot be told apart, so **it
      // is treated as the user's.** This chooses the direction in which to be wrong. resolve is applied on both
      // branches. If a relative path went into the report, the line would mean a different place depending on the
      // reader's working directory (read the header comment).
      return { dir: resolve(configured), provenance: 'user-supplied' }
    }

    return { dir: resolve(mkdtempSync(join(tmpdir(), 'firexport-tier2-'))), provenance: 'harness-temp' }
  } catch (e) {
    throw new HarnessError('OUT_DIR_UNWRITABLE', `Could not make the output directory: ${configured ?? tmpdir()}\n${e.message}`)
  }
}

/* --------------------------------------------------------------- Run state */

function createContext() {
  const ctx = {
    dialogs: [],
    pageConsole: [],
    rangesSeen: new Set(),
    downloads: new Map(),
    downloadOrder: [],
    warnings: [],
    pageCdp: null,
    wake: () => {},
  }

  return ctx
}

/**
 * Page session events.
 *
 * **A dialog is answered the moment it arrives.** Dialogs are not queued for later: turning on Page.enable makes
 * closing them our responsibility, and without an answer the page stops forever. Recording happens **after** the
 * answer. Throwing here would leave the page stopped.
 */
function onPageEvent(ctx, method, params) {
  if (method === 'Page.javascriptDialogOpening') {
    const record = { at: Date.now(), type: params.type, message: params.message, kind: classifyDialog(params.message) }

    // Only beforeunload gets accept:false. Accepting it with true means "leave this page", and that would be us
    // navigating away a console tab the user has open.
    ctx.pageCdp
      ?.send('Page.handleJavaScriptDialog', { accept: params.type !== 'beforeunload' })
      .catch((e) => {
        record.handleError = e.message
      })

    ctx.dialogs.push(record)
    ctx.wake()
    return
  }

  if (method === 'Runtime.consoleAPICalled') {
    // 'fail to export' does not say one word about the cause. The real exception only goes out through console.log(e)
    // in the onExport catch of useApp.tsx. It arrives here.
    if (params.type !== 'log' && params.type !== 'error') {
      return
    }

    const first = (params.args ?? [])[0]
    const text = first?.description ?? (typeof first?.value === 'string' ? first.value : null)

    if (text && /Error|timeout|no (prev|next) button|no tbody|no table/.test(text)) {
      ctx.pageConsole.push(text.split('\n')[0].slice(0, 200))
    }

    return
  }
}

/** Browser session events. Downloads only arrive here. */
function onBrowserEvent(ctx, method, params) {
  if (method === 'Browser.downloadWillBegin') {
    ctx.downloads.set(params.guid, {
      guid: params.guid,
      // The name that comes from a.download = firexport_<unix>.csv. **The pattern check uses only this field.** With
      // allowAndName the file name on disk is a guid and carries no information.
      suggestedFilename: params.suggestedFilename ?? null,
      // The uuid of a blob URL is not printed. Only scheme+origin is kept.
      urlOrigin: safeOrigin(params.url),
      state: 'inProgress',
      receivedBytes: 0,
      totalBytes: 0,
      at: Date.now(),
    })
    ctx.downloadOrder.push(params.guid)
    ctx.wake()
    return
  }

  if (method === 'Browser.downloadProgress') {
    const record = ctx.downloads.get(params.guid)

    if (!record) {
      return
    }

    record.state = params.state ?? record.state
    record.receivedBytes = params.receivedBytes ?? record.receivedBytes
    record.totalBytes = params.totalBytes ?? record.totalBytes
    ctx.wake()
  }
}

function safeOrigin(raw) {
  if (typeof raw !== 'string') {
    return null
  }

  const colon = raw.indexOf(':')
  const scheme = colon > 0 ? raw.slice(0, colon) : 'unknown'

  try {
    return `${scheme}:${new URL(raw.replace(/^blob:/, '')).origin}`
  } catch {
    return `${scheme}:…`
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Progress polling. null if it fails. **The wait loop must not depend on this function succeeding.**
 *
 * PAGE_THREW is not swallowed, though. That is not a slow page but **our probe blowing up**, a bug of the harness
 * itself (exit 3). Swallowed, the polling would keep getting null until it dies at STALL_TIMEOUT_MS with
 * EXPORT_STALLED, which is exit 2, "could not check". The moment "the harness is wrong" and "could not check" share a
 * code, a broken harness looks like a pass.
 */
async function safeProbe(cdp) {
  try {
    return await evaluateInPage(cdp, firexportProgressProbe, null, { timeoutMs: PROGRESS_TIMEOUT_MS })
  } catch (e) {
    if (e instanceof HarnessError && e.code === 'PAGE_THREW') {
      throw e
    }

    return null
  }
}

function fingerprintChanged(next, previous) {
  if (!previous) {
    return true
  }

  return next.range !== previous.range || next.rowCount !== previous.rowCount
}

/**
 * Waits for one leg to the end. There is no fixed sleep.
 *
 * Three conditions end it: (1) the guid we saw in downloadWillBegin is completed, (2) a final dialog ('No data to
 * export' / 'fail to export', both paths that produce no file), (3) the hard timeout.
 *
 * **The 'Exported N of M rows' warning is not final.** exportToCsv runs **before** the alert, so by the time this
 * warning appears the download has already started. Treating it as final would end the run without the file. It is only
 * recorded, and the wait goes on.
 */
async function waitForLeg(ctx, cdp, startedAt, dialogFloor, hardTimeoutMs) {
  let lastProgressAt = Date.now()
  let fingerprint = null
  let sawOverlay = false
  let downloadStartedAt = null
  const guidFloor = ctx.downloadOrder.length

  while (true) {
    const ourGuids = ctx.downloadOrder.slice(guidFloor)
    const ourDialogs = ctx.dialogs.slice(dialogFloor)

    for (const guid of ourGuids) {
      const record = ctx.downloads.get(guid)

      if (downloadStartedAt === null) {
        downloadStartedAt = record.at
      }

      if (record.state === 'completed') {
        return { outcome: 'downloaded', guid, sawOverlay }
      }

      if (record.state === 'canceled') {
        throw new HarnessError(
          'DOWNLOAD_CANCELED',
          'The download was canceled (state: canceled). Could not check.\n' +
            'Chrome blocked it (repeated automatic downloads from the same site), a person canceled it, or saving failed.\n' +
            "Run it again in a new tab, and if it keeps happening, check automatic downloads in that tab's site settings.",
        )
      }
    }

    for (const dialog of ourDialogs) {
      if (dialog.kind === 'no-data' || dialog.kind === 'export-failed') {
        return { outcome: 'terminal-dialog', sawOverlay }
      }
    }

    const elapsed = Date.now() - startedAt

    if (elapsed > hardTimeoutMs) {
      throw new HarnessError(
        'EXPORT_TIMEOUT',
        `The export did not finish within ${Math.round(hardTimeoutMs / 1000)} seconds. Could not check (this does not mean it is broken).\n` +
          'It was still making progress: the collection is large (at worst 11 seconds per page).\n' +
          'Raise FIREXPORT_EXPORT_TIMEOUT_MS or run it on a smaller collection.\n' +
          'This default is not a measured value but an arbitrarily chosen backstop.',
      )
    }

    if (downloadStartedAt !== null && Date.now() - downloadStartedAt > DOWNLOAD_SETTLE_MS) {
      throw new HarnessError(
        'DOWNLOAD_UNSETTLED',
        `The download started but did not finish within ${Math.round(DOWNLOAD_SETTLE_MS / 1000)} seconds. Could not check.\n` +
          'The disk is full, or the download path is not writable.',
      )
    }

    if (Date.now() - lastProgressAt > STALL_TIMEOUT_MS) {
      throw new HarnessError(
        'EXPORT_STALLED',
        `No progress for ${Math.round(STALL_TIMEOUT_MS / 1000)} seconds. Could not check.\n` +
          `Last state: range=${fingerprint?.range ?? '?'} rows=${fingerprint?.rowCount ?? '?'} overlay=${fingerprint?.overlayActive ?? '?'}\n` +
          'A dead paginator button does not end here: the page move times out after 11 seconds and the export fails with an alert.\n' +
          'That is what happens when aria-disabled turns into a plain disabled (paginator.prevAriaDisabledAttr of Tier 1).\n' +
          'If it is healthy and just slow, raise STALL_TIMEOUT_MS in this file (the normal worst case is 11 seconds per page).',
      )
    }

    // The overlay went on and off, but there is no download and no dialog = a separate final failure.
    if (sawOverlay && fingerprint?.overlayActive === false && ourGuids.length === 0 && ourDialogs.length === 0) {
      return { outcome: 'no-output', sawOverlay }
    }

    // Clicked, but no overlay, dialog or download within 5 seconds = the handler did not run.
    if (!sawOverlay && elapsed > CLICK_ACK_MS && ourGuids.length === 0 && ourDialogs.length === 0) {
      return { outcome: 'no-handler', sawOverlay }
    }

    // If an event comes first, it wakes up at once.
    await Promise.race([new Promise((r) => { ctx.wake = r }), sleep(PROGRESS_POLL_MS)])
    ctx.wake = () => {}

    const probe = await safeProbe(cdp)

    if (probe) {
      if (probe.overlayActive === true) {
        sawOverlay = true
      }

      if (probe.range !== null) {
        ctx.rangesSeen.add(probe.range)
      }

      if (fingerprintChanged(probe, fingerprint)) {
        lastProgressAt = Date.now()
      }

      fingerprint = probe
    }

    for (const guid of ctx.downloadOrder.slice(guidFloor)) {
      const record = ctx.downloads.get(guid)

      if (record.receivedBytes > 0) {
        lastProgressAt = Date.now()
      }
    }
  }
}

/** Waits for the overlay to go off after the download. Hitting the limit is not a failure, only one warning line. */
async function drainAfterDownload(ctx, cdp) {
  const deadline = Date.now() + POST_DOWNLOAD_DRAIN_MS

  while (Date.now() < deadline) {
    const probe = await safeProbe(cdp)

    if (probe && probe.overlayActive === false) {
      return probe
    }

    await Promise.race([new Promise((r) => { ctx.wake = r }), sleep(PROGRESS_POLL_MS)])
    ctx.wake = () => {}
  }

  ctx.warnings.push(
    `The overlay did not go off for ${Math.round(POST_DOWNLOAD_DRAIN_MS / 1000)} seconds after the download. ` +
      'An alert that appears late may have been missed.',
  )

  return await safeProbe(cdp)
}

/* --------------------------------------------------------------- Restoring */

/**
 * Restores the browser-wide state.
 *
 * If one step fails, the rest still go on. Throwing inside finally would lose the original error, and with it the whole
 * diagnosis, so a failed restore is only recorded as a warning.
 *
 * What cannot be restored: the position of the paginator (util.ts STEP3 swallows the exception), the browser's download
 * history (chrome://downloads), and the real documents that landed on disk (left on purpose, because they are
 * evidence).
 */
async function restore(ctx, browserCdp, pageCdp) {
  const steps = [
    // If this stays behind, every later download in that browser lands in our tmp directory as a guid file without an
    // extension. It is hard for a person to notice.
    ['download behavior', () => browserCdp?.send('Browser.setDownloadBehavior', { behavior: 'default' })],
    ['Runtime', () => pageCdp?.send('Runtime.disable')],
    ['Page', () => pageCdp?.send('Page.disable')],
  ]

  for (const [name, step] of steps) {
    try {
      await step()
    } catch (e) {
      ctx.warnings.push(`Could not restore ${name}: ${e.message}. Throw that development browser away and start a new one.`)
    }
  }

  // This repository was once bitten by leaving CDP open. The finally covers both sockets.
  try {
    pageCdp?.close()
  } catch {}

  try {
    browserCdp?.close()
  } catch {}
}

/* --------------------------------------------------------------- Main */

async function run() {
  const options = parseArgs(process.argv.slice(2))
  // **Validated before attaching.** If a run is going to die of a bad timeout, it should die before CDP, the click and
  // the billed Firestore reads begin.
  //
  // The validation itself is in the pure module and does not throw. The throwing happens here: HarnessError belongs to
  // the transport, and that module does not import it ("no I/O and no CDP" in its header comment). **It is thrown
  // inside run(), not at the top of the module.** The try at the very bottom of this file catches it and turns it into
  // exit 3, but thrown at the place of the constant, during module evaluation, it would bypass that try and end with
  // exit 1 = "the output of our code violated an assertion". That would be a lie.
  const timeout = parseTimeoutMs(process.env.FIREXPORT_EXPORT_TIMEOUT_MS)

  if (!timeout.ok) {
    throw new HarnessError('BAD_ARGS', timeout.reason)
  }

  const hardTimeoutMs = timeout.value
  const { port, consoleUrl } = requireEnv()

  const ctx = createContext()
  const startedAt = Date.now()

  const version = await readVersion(port)
  const { target, warnings } = await pickConsoleTarget(port, consoleUrl)

  for (const warning of warnings) {
    ctx.warnings.push(warning)
  }

  const pageCdp = await attach(target.webSocketDebuggerUrl, {
    onEvent: (method, params) => onPageEvent(ctx, method, params),
  })

  ctx.pageCdp = pageCdp

  let browserCdp = null
  let downloadDir = null
  // 'harness-temp' | 'user-supplied'. This decides whether the judging side prints rm -rf.
  let downloadProvenance = null

  try {
    // **Turned on before the click.** In the reverse order, the very first alert would hang the harness.
    await pageCdp.send('Page.enable')
    await pageCdp.send('Runtime.enable')

    await waitForDataView(pageCdp)

    /* --- Preflight. If any of it fails, end with exit 2 without clicking. --- */

    const contract = await evaluateInPage(pageCdp, probeConsoleContract, [])

    // `undefined < 1` is false, so a plain comparison would let a run through the gate when the probe returned nothing.
    const mountedCount = contract?.contracts?.mount?.customElementCount

    if (contract?.contracts?.extension?.fetchPatched !== true || !(mountedCount >= 1)) {
      // **The signals are printed as they are.** This used to look at fetchPatched alone and assert "the extension did
      // not load", but the 2026-08-27 measurement showed that to be a false negative: Zone.js had wrapped our fetch and
      // the flag had merely moved one layer down, while both xhrPatched and interceptorScriptTag were true. Sending
      // someone in that state to look for 'falling back to old method' in the web-ext log makes them look for something
      // that is not there. When the three signals disagree, it is not "there is no extension" but "our detection did
      // not keep up".
      const ext = contract?.contracts?.extension ?? {}
      const signals =
        `  fetchPatched=${ext.fetchPatched} · xhrPatched=${ext.xhrPatched} · ` +
        `interceptorScriptTag=${ext.interceptorScriptTag} · customElementCount=${mountedCount}`

      throw new HarnessError(
        'EXTENSION_NOT_MOUNTED',
        'The extension load signals did not pass the gate. The export path could not be checked (this does not mean it is broken).\n' +
          `${signals}\n` +
          'If all three are false, the extension really is not attached: web-ext swallows an Extensions.loadUnpacked failure and\n' +
          "silently restarts with --load-extension, so look for 'falling back to old method' in the log of terminal 1.\n" +
          '**If only some are false, the extension is attached and our detection is wrong.** Check whether the page wrapped\n' +
          'our hook again (the console is Angular, so Zone.js patches window.fetch).',
      )
    }

    const preflight = await evaluateInPage(pageCdp, firexportPreflightProbe)

    if (preflight.status === 'no-host') {
      throw new HarnessError(
        'EXTENSION_NOT_MOUNTED',
        'There is no firexport-firestore-app host element. The extension did not pass the mount gate.\n' +
          'Could not check. This does not mean it is broken.',
      )
    }

    if (preflight.status === 'closed-shadow') {
      throw new HarnessError(
        'SHADOW_CLOSED',
        'The shadow root is closed (it was open in Tier 1 on 2026-08-26 and in the three Tier 2 runs on 2026-08-27).\n' +
          'This is a change on the WXT/extension side, not by Google. Check whether the behavior of createShadowRootUi changed.\n' +
          "In this state all of Tier 1's inner probes also start giving a false false.",
      )
    }

    if (preflight.buttonCount === 0) {
      throw new HarnessError(
        'NO_EXPORT_BUTTON',
        'The host element is attached, but there is no Export button. license is undefined, so App.tsx did not draw the wrapper at all.\n' +
          'This is the path of the known bug: when the license bootstrap receives an { error } envelope, the mount effect of useApp\n' +
          'dies at its first await, and from then on a click on Export is a permanent no-op with no alert, no track and no file.\n' +
          "Look at the background's license response first.",
      )
    }

    if (preflight.planLine || preflight.licensedLabel || preflight.wrapperTitleAdvanced) {
      throw new HarnessError(
        'LICENSE_PRESENT',
        'This browser is running as advanced. Tier 2 only verifies the basic export.\n' +
          'Clicking now would produce an advanced file, which this tool was not made to check.\n' +
          '**It is one of two causes.** If the dev stub is on, turn it off with `pnpm dev:advanced off`, refresh the console tab\n' +
          'and run this again (`pnpm dev:advanced` tells you which it is). If this gate triggered even though the stub is off,\n' +
          'this is a profile with a real activated license. In that case do not do this run.\n' +
          'Either way, advanced is out of scope on purpose. The page↔content bridge and the advanced cache\n' +
          'are not proven by this tool. Ending without clicking anything.',
      )
    }

    if (preflight.exportOptionsOn > 0) {
      throw new HarnessError(
        'EXPORT_OPTIONS_SET',
        `Export settings that are on: ${preflight.exportOptionsOn} (flattening maps and arrays, CSV delimiter, JSON format, value format, type-preserving JSON, document path column, document time columns, columns hidden with the console's column picker; see the tags in the more menu).\n` +
          'This tool only checks basic files made with the settings off: with them on, even a good file shows as FAIL because the derived CSV differs.\n' +
          "In the console, turn them off under ⋮ next to Export → Settings (or in the settings of the toolbar popup), save, and run this again. Hidden columns come back when you turn them on again in the result table's column picker or run the query again.\n" +
          'Ending without clicking anything.',
      )
    }

    if (preflight.scrapableRowCount <= 0) {
      throw new HarnessError(
        'NO_SCRAPABLE_ROWS',
        'There are 0 scrapable rows on the screen (counted by reimplementing the discard rules of scrapTable).\n' +
          'If the table is empty, Export is disabled (2026-09-25), and if there are rows but all of them are discarded, "No data to export" legitimately appears on a click.\n' +
          'Either way it is a problem of how this run was set up, not a product bug.\n' +
          'Set the screen to a query that has rows and run it again.',
      )
    }

    const collectionGroup = await evaluateInPage(pageCdp, firexportCollectionGroupProbe)

    /* --- Read-only mode ends here. No click and no download. --- */

    if (options.readOnly) {
      return {
        options,
        input: buildVerifyInput({
          ctx,
          version,
          target,
          preflight,
          collectionGroup,
          legs: [],
          startedAt,
          consoleAfter: null,
          matchedBy: null,
          artifacts: null,
        }),
      }
    }

    /* --- Redirect downloads to our directory. This is a browser-wide setting (number 1 on the cleanup list). --- */

    const download = makeDownloadDir()

    downloadDir = download.dir
    downloadProvenance = download.provenance
    // **It goes to stderr.** This is progress, not a result, and the stdout of --json carries only a single JSON
    // document. The path itself is not lost: it goes out as artifacts.dir of the report in both modes.
    //
    // **The path is folded before it is printed.** This line is not a command, so it is not a place where one could be
    // forged, but it is still output that a person reads by line. makeDownloadDir above already refuses line breaks, so
    // today there is nothing to fold, but this file **does not lean on that refusal**: the place that prints should
    // keep itself to one line. The same rule applies to every line of the report (read the header comment of
    // displayOneLine in console-export-verify.mjs).
    writeStderr(`Redirecting downloads to: ${displayOneLine(downloadDir)}`)

    if (!version.webSocketDebuggerUrl) {
      throw new HarnessError(
        'BROWSER_ENDPOINT_MISSING',
        '/json/version did not give a webSocketDebuggerUrl. A browser-level session cannot be opened.\n' +
          "This Chrome's DevTools endpoint is not what was expected: an assumption of the harness is wrong.",
      )
    }

    browserCdp = await attach(version.webSocketDebuggerUrl, {
      onEvent: (method, params) => onBrowserEvent(ctx, method, params),
    })

    await browserCdp.send('Browser.setDownloadBehavior', {
      // Uses allowAndName. The file is saved as <downloadPath>/<guid> without an extension, so guid → disk path is 1:1.
      // 'allow' uses suggestedFilename and Chrome adds ' (1)' on a collision, but that file name is exactly what we
      // want to check, so it would be circular.
      behavior: 'allowAndName',
      downloadPath: downloadDir,
      // The default is false. It is turned on in the belief that without it downloadWillBegin/downloadProgress do not
      // arrive, but **that was never confirmed by turning it off.** It is an inference, not a measurement ("Still an
      // inference" in the header comment). Only the on side is confirmed: in the 2026-08-27 run both legs detected
      // completion through events. There is no reason to make a run without events just to confirm the other side, so
      // it stays on. Even if Chrome refuses because it does not know this parameter, **it is not dropped and retried**:
      // a harness without events cannot detect completion, and green in that state is false. It dies loudly with
      // CDP_ERROR.
      eventsEnabled: true,
    })

    /* --- Click. Exactly once per leg. --- */

    const formats = options.format === 'both' ? ['csv', 'json'] : [options.format]
    const legs = []
    let matchedBy = null
    let consoleAfter = null

    for (const format of formats) {
      const dialogFloor = ctx.dialogs.length
      const legStartedAt = Date.now()

      const clicked = await evaluateInPage(pageCdp, firexportClickExport, format, { userGesture: true })

      if (clicked.status === 'not-found') {
        throw new HarnessError(
          'EXPORT_CONTROL_NOT_FOUND',
          `The Export control was not found (format=${format}). Buttons in the shadow root: ${clicked.before.buttonCount}.\n` +
            `Looked for: button.primary.export (csv) / 'Export to JSON' among .dropdown button.secondary (json).\n` +
            'If you changed ui/ExportButton.tsx or firestore/App.tsx, scripts/console-export.mjs must be updated in the same commit.\n' +
            "These are strings of our own source, not Google's.",
        )
      }

      if (clicked.status !== 'clicked') {
        throw new HarnessError(
          'EXPORT_CONTROL_NOT_FOUND',
          `Could not click the Export control (format=${format}, status=${clicked.status}).` +
            (clicked.status === 'disabled'
              ? '\nIt is disabled because the result was read as empty (readResultPresence in firestore/util.ts). If the preflight saw rows and it is still disabled, ' +
                "the shape of the console's empty row (tr.mat-mdc-no-data-row) has changed, or the table is being read from somewhere else."
              : ''),
        )
      }

      matchedBy = matchedBy === 'text' ? 'text' : clicked.matchedBy

      if (clicked.matchedBy === 'text') {
        ctx.warnings.push(
          'The class selector no longer matches, so it was found by text. It passed this time, but if the text changes next, it will not be found at all.',
        )
      }

      if (clicked.topElementIsOurHost === false) {
        ctx.warnings.push(
          'The topmost element at the center of that button is not our host (something covers it). ' +
            'el.click() does no hit testing, so this run went on anyway. Look at it yourself.',
        )
      }

      const result = await waitForLeg(ctx, pageCdp, legStartedAt, dialogFloor, hardTimeoutMs)

      if (result.outcome === 'no-handler') {
        throw new HarnessError(
          'CLICK_NO_EFFECT',
          `Export was clicked, but the handler did not run within ${Math.round(CLICK_ACK_MS / 1000)} seconds (the overlay did not turn on either).\n` +
            'This means el.click() did not reach the React listener: the createRoot container or the event delegation target has changed.\n' +
            'Note: this harness does no hit testing, so it still does not prove that "a person can click it".',
        )
      }

      consoleAfter = await drainAfterDownload(ctx, pageCdp)

      const leg = { format, suggestedFilename: null, bytes: null, savedPath: null, downloadNames: [] }

      for (const guid of ctx.downloadOrder) {
        const record = ctx.downloads.get(guid)

        if (record.at < legStartedAt) {
          continue
        }

        if (record.suggestedFilename) {
          leg.downloadNames.push(record.suggestedFilename)
        }
      }

      if (result.outcome === 'downloaded') {
        const record = ctx.downloads.get(result.guid)
        const savedPath = join(downloadDir, result.guid)

        // If it is 'completed' but there is no file, it is not the product but this design's allowAndName assumption
        // that is wrong. It is reported as a harness bug (exit 3), not a product failure (exit 1).
        if (!existsSync(savedPath)) {
          throw new HarnessError(
            'DOWNLOAD_PATH_UNKNOWN',
            `This is a harness bug. The download is reported as complete, but there is no file at the path we expected: ${savedPath}\n` +
              "**The assumption is wrong** that 'allowAndName' of Browser.setDownloadBehavior saves the file under its guid.\n" +
              'That assumption was confirmed once, in the 2026-08-27 run, when a file named by its guid really was in this directory\n' +
              '("Confirmed" in the header comment). Chrome or CDP has changed since then.\n' +
              `Look at what is really in the directory and fix the mapping: ${downloadDir}`,
          )
        }

        leg.suggestedFilename = record.suggestedFilename
        leg.savedPath = savedPath
        leg.bytes = readFileSync(savedPath)
        leg.sha256 = createHash('sha256').update(leg.bytes).digest('hex')
        leg.diskBytes = statSync(savedPath).size
      } else if (result.outcome === 'no-output') {
        ctx.warnings.push(
          `format=${format}: the export says it is finished, but not a single download started. ` +
            'This means the a.click() of exportToCsv/exportToJson did not create a download: ' +
            'look at the URL.createObjectURL or anchor download path. Chrome may also have blocked automatic downloads.',
        )
      }

      legs.push(leg)
    }

    /* --- If the collection moved between before and after the run, every comparison is invalid. --- */

    const after = await evaluateInPage(pageCdp, firexportPreflightProbe)

    if (after.status === 'ok' && preflight.labelTotal !== null && after.labelTotal !== preflight.labelTotal) {
      throw new HarnessError(
        'DATA_MOVED',
        'The label totals before and after the run differ. The collection moved in between, so every comparison of this run is invalid.\n' +
          'Could not check. Run it again on a collection that is not changing.',
      )
    }

    return {
      options,
      input: buildVerifyInput({
        ctx,
        version,
        target,
        preflight,
        collectionGroup,
        legs,
        startedAt,
        consoleAfter: consoleAfter ?? after,
        matchedBy,
        artifacts: buildArtifacts(downloadDir, downloadProvenance, legs),
      }),
    }
  } finally {
    await restore(ctx, browserCdp, pageCdp)
  }
}

/**
 * The list of artifacts for the report.
 *
 * provenance is passed on exactly as makeDownloadDir reported it. The judging side (console-export-verify.mjs) uses
 * this value to decide whether to print rm -rf, and **it uses only this value**: the fallback that inferred it from the
 * shape of the path was removed. If it is left out here, that side treats the directory as "not ours" and prints no
 * delete command (the safe direction). Conversely, if the two literals are swapped, rm -rf is printed for a directory
 * the user chose. The "the download directory: calls the producer, not the judge" tests in test/console.export.test.ts
 * prevent that by calling makeDownloadDir directly.
 */
function buildArtifacts(dir, provenance, legs) {
  const files = []

  for (const leg of legs) {
    if (leg.savedPath) {
      files.push({ path: leg.savedPath, bytes: leg.diskBytes ?? leg.bytes.length, sha256: leg.sha256 })
    }
  }

  return { dir, provenance, files }
}

function buildVerifyInput({
  ctx,
  version,
  target,
  preflight,
  collectionGroup,
  legs,
  startedAt,
  consoleAfter,
  matchedBy,
  artifacts,
}) {
  const finishedAt = Date.now()

  return {
    run: {
      capturedAt: new Date().toISOString(),
      browser: version.browser,
      protocol: version.protocol,
      // URLs that turn up in error messages all go through this function too.
      url: redactUrl(target.url),
      scopeType: preflight.scopeType,
      plan: 'basic',
      formats: legs.map((leg) => leg.format),
      rowCount: preflight.scrapableRowCount,
      columnCount: preflight.headerTexts.length,
      // The number of different range labels seen by polling. **A lower bound**: some pages are missed by the 1-second
      // polling.
      pagesObserved: ctx.rangesSeen.size,
      clicks: legs.length,
      readOnly: legs.length === 0,
      startedAt,
      finishedAt,
      elapsedMs: finishedAt - startedAt,
    },
    legs,
    dialogs: ctx.dialogs,
    pageConsole: ctx.pageConsole,
    // **This array never goes to stdout.** It is only used to check the subsequence, and the report uses indexes.
    tableHeaders: preflight.headerTexts,
    scrapableRowCount: preflight.scrapableRowCount,
    singlePage: preflight.singlePage,
    firstPage: preflight.firstPage,
    labelTotal: preflight.labelTotal,
    rangeLabelBefore: preflight.rangeLabel,
    rangeLabelAfter: consoleAfter?.range ?? consoleAfter?.rangeLabel ?? null,
    consoleAfter: consoleAfter
      ? {
          rowCount: consoleAfter.rowCount ?? 0,
          prevButton: consoleAfter.prevButton === true,
          nextButton: consoleAfter.nextButton === true,
          rangeLabel: consoleAfter.rangeLabel === true || typeof consoleAfter.rangeLabel === 'string',
        }
      : null,
    matchedBy,
    collectionGroupAnswer: `${collectionGroup.answer}${
      collectionGroup.answer === 'all-bare-id'
        ? '. **They do not match.** An advanced export of a collection_group misses the cache on every row (a finding, not a harness failure)'
        : collectionGroup.answer === 'all-slash-prefixed-path'
          ? '. The read key and the write key match in shape (only the read side was observed)'
          : ''
    }`,
    artifacts,
    warnings: ctx.warnings,
  }
}

/* --------------------------------------------------------------- Entry point */

// **Importing this file does nothing by itself.**
//
// The top-level try used to be the entry point, so the moment it was imported it attached, clicked and made billed
// reads. As a result no test could reach makeDownloadDir, and the whole property "rm -rf is not printed for someone
// else's directory" stood on provenance strings fed by hand to the judging side, which means the suite stayed green
// even with the two literals swapped. So the entry point was moved behind this gate.
//
// The gate only looks at whether argv[1] is this file. Called as `node scripts/console-export.mjs` it is true; when
// vitest imports it, argv[1] is vitest's, so it is false. **Not a line of the behavior on the run path changed**: the
// same try/catch runs in the same order.
const isEntrypoint = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false

if (isEntrypoint) {
  try {
    const { options, input } = await run()
    const result = verifyExport(input)

    if (options.json) {
      writeStdout(
        JSON.stringify(
          {
            exitCode: result.exitCode,
            run: input.run,
            checks: result.checks,
            // Not a verdict. The array is separate so that no consumer ever promotes it to a fail.
            diagnostics: result.diagnostics,
            artifacts: input.artifacts,
            warnings: input.warnings,
            lines: result.lines,
          },
          null,
          2,
        ),
      )
    } else {
      for (const warning of input.warnings) {
        console.warn(`Warning: ${warning}`)
      }

      writeStdout(result.lines.join('\n'))
    }

    process.exit(result.exitCode)
  } catch (e) {
    // **writeStderr, not console.error.** A stream going to a pipe is asynchronous, so process.exit drops the bytes
    // that have not gone out yet (the same reason as in the header comments of writeStdout/writeStderr in
    // console-cdp.mjs). The ERROR path writes not a single byte to stdout even with --json, so this line is the
    // **only** output of that run, and the note with the download path is in it too. A single
    // `pnpm console:export --json 2>&1 | less` could have made all of it vanish.
    if (e instanceof HarnessError) {
      writeStderr(e.message)
      process.exit(exitCodeForExportErrorCode(e.code))
    } else {
      writeStderr(e?.stack ?? String(e))
      process.exit(EXIT.MISUSE)
    }
  }
}
