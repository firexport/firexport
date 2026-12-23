// The Firebase console contract snapshot harness: the runner.
//
// What it does: it **attaches** to a development browser that is already running, picks one console tab (the query
// view, or Authentication > Users with `--surface auth`), reads once whether the opaque string contracts the extension
// leans on still hold, and compares them with the baseline of that surface.
// It exports nothing and does not press Export. It does not even click.
//
// **Tier 2 breaks this rule.** scripts/console-export.mjs really presses Export and receives a file. The rule is not
// gone, it has an exception, and that is why Tier 2 is a separate command in a separate file. This file still clicks
// nothing.
//
// What it does not do matters more.
//  - **It does not launch a browser.** It only attaches to the port that `pnpm dev` already opened (9333 by default).
//    Launching one here would mean passing --user-data-dir, and that would bring back the very bug that bypassed
//    web-ext's profile protection altogether.
//  - **It does not attach to anything but loopback.** Attaching remotely to a browser that holds a signed-in session is
//    something this harness never does.
//  - **It adds no dependency.** It speaks CDP with the global WebSocket and the global fetch of Node 22.
//  - **It does not navigate the page.** It reads the tab the user opened as it is.
//
//   pnpm console:check                 attach to the running dev browser and compare with the baseline
//   FIREXPORT_CONSOLE_URL='…&view=query-view' …   say which one when there are several query view tabs
//   … pnpm console:snapshot            update the baseline (--write)
//   … pnpm console:check --json        output for machines
//   … pnpm console:check --surface auth   the Authentication > Users page (2026-09-30). It has its own baseline
//                                          (scripts/console-contract.auth.baseline.json). Without it: --surface firestore.
//
// **There are two surfaces**: the query builder's data view (firestore) and Authentication > Users (auth). Picking the
// tab, waiting until it is ready, the probe and the baseline differ per surface. The rest (attaching, comparing, exit
// codes, the rules of --write) exists once. One run looks at one surface only.
//
// Biome does not cover this file (.mjs is outside files.includes). Keep the style by hand.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The transport was moved out to scripts/console-cdp.mjs. That keeps Tier 2 from having a second copy of the same
// socket code, and **both have to throw the same HarnessError class** for exitCodeForErrorCode to behave the same on
// both sides. Not one line of this file's policy (whether to write the baseline) was moved.
import {
  AUTH_USERS_URL_RULE,
  HarnessError,
  attach,
  evaluateInPage,
  pickAuthUsersTarget,
  pickConsoleTarget,
  readVersion,
  requireEnv,
  waitForAuthUsersView,
  waitForDataView,
  writeStderr,
  writeStdout,
} from './console-cdp.mjs'
import { probeAuthUsersContract } from './console-auth-probe.mjs'
import { probeConsoleContract } from './console-probe.mjs'
import {
  EXIT,
  SNAPSHOT_SURFACES,
  decideReport,
  exitCodeForErrorCode,
  extractCssVarNames,
  findEmptyContractKeys,
  parseSnapshotArgs,
  redactUrl,
  toBaselineDocument,
} from './console-contract.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STYLE_PATH = join(ROOT, 'entrypoints', 'app.content', 'firestore', 'style.scss')

/**
 * The functions that differ per surface. The file names and the commands shown as guidance (pure data) are in
 * SNAPSHOT_SURFACES of console-contract.mjs.
 *
 * Both surfaces pass the host CSS variables of the same style.scss: the Authentication Export is drawn with the same
 * stylesheet too (only the inheritance chain differs).
 */
const SURFACE_RUNTIME = {
  firestore: {
    urlRule: undefined,
    pickTarget: pickConsoleTarget,
    waitReady: waitForDataView,
    probe: probeConsoleContract,
  },
  auth: {
    urlRule: AUTH_USERS_URL_RULE,
    pickTarget: pickAuthUsersTarget,
    waitReady: waitForAuthUsersView,
    probe: probeAuthUsersContract,
  },
}

/* --------------------------------------------------------------- CLI */

function parseArgs(argv) {
  const parsed = parseSnapshotArgs(argv)

  if (!parsed.ok) {
    throw new HarnessError('BAD_ARGS', parsed.reason)
  }

  return parsed.options
}

function baselinePathOf(surface) {
  return join(ROOT, 'scripts', SNAPSHOT_SURFACES[surface].baselineFile)
}

function readBaseline(baselinePath) {
  let text

  try {
    text = readFileSync(baselinePath, 'utf-8')
  } catch {
    return null
  }

  try {
    return JSON.parse(text)
  } catch (e) {
    throw new HarnessError(
      'BAD_BASELINE',
      `Could not read the baseline JSON: ${baselinePath}\n${e.message}\n` +
        'It was most likely broken by a manual edit. This file is written by --write, not by hand.\n' +
        `Restore it: git checkout ${relative(ROOT, baselinePath)}`,
    )
  }
}

/* --------------------------------------------------------------- main */

async function run() {
  const options = parseArgs(process.argv.slice(2))
  const surface = SURFACE_RUNTIME[options.surface]
  const { port, consoleUrl } = requireEnv({ urlRule: surface.urlRule })

  const scssText = readFileSync(STYLE_PATH, 'utf-8')
  const { hostOwned, hardDependencies, declared, referenceCount } = extractCssVarNames(scssText)

  const environment = await readVersion(port)
  const { target, warnings } = await surface.pickTarget(port, consoleUrl)

  const cdp = await attach(target.webSocketDebuggerUrl)

  let probed

  try {
    await surface.waitReady(cdp)
    probed = await evaluateInPage(cdp, surface.probe, hostOwned)
  } finally {
    // Never stay attached. This repository was bitten once by a CDP connection left open.
    cdp.close()
  }

  if (!probed?.contracts) {
    throw new HarnessError(
      'EMPTY_SNAPSHOT',
      'The probe returned nothing. This is a harness bug. The baseline is left untouched.',
    )
  }

  const emptyKeys = findEmptyContractKeys(probed.contracts)

  // If a snapshot that is all null got through, it would be saved as the baseline and everything after it would be
  // green forever.
  if (emptyKeys.length > 0) {
    throw new HarnessError(
      'EMPTY_SNAPSHOT',
      `Some contract keys have no value: ${emptyKeys.join(', ')}\nThis is a probe bug. The baseline is left untouched.`,
    )
  }

  const snapshot = {
    // Not compared. Everything here describes the run itself, not the contract.
    environment: {
      capturedAt: new Date().toISOString(),
      // Not compared. It is here so that the file alone tells which surface this snapshot belongs to.
      surface: options.surface,
      browser: environment.browser,
      protocol: environment.protocol,
      url: redactUrl(target.url),
      cssVarSource: 'entrypoints/app.content/firestore/style.scss',
      cssVarReferenceCount: referenceCount,
      cssVarExtensionOwned: declared,
      cssVarHardDependencyCount: hardDependencies.length,
      warnings,
    },
    contracts: probed.contracts,
    observed: probed.observed,
  }

  return { options, snapshot, hardDependencies }
}

/**
 * Decides what to print and which code to exit with.
 *
 * decideReport (a pure function) makes every decision; this function only writes the file. That policy holds the most
 * important rule of this harness ("never write a baseline from a failed run"), and if it were mixed with file I/O, a
 * test could only check it by overwriting the real baseline.
 */
function report({ options, snapshot, hardDependencies }) {
  const baselinePath = baselinePathOf(options.surface)
  const decision = decideReport({
    snapshot,
    baseline: readBaseline(baselinePath),
    write: options.write,
    hardDependencies,
    baselinePath,
    surface: options.surface,
  })

  if (decision.writeBaseline) {
    // Writes only what toBaselineDocument lets through, not the whole snapshot. If observed and capturedAt went into
    // the file, every legitimate --write would grow the diff by whatever query was open at that moment, and the diff
    // that a person has to read would be buried in noise. The diagnostic values still go out unchanged through
    // stdout/--json below.
    writeFileSync(baselinePath, `${JSON.stringify(toBaselineDocument(snapshot), null, 2)}\n`, 'utf-8')
  }

  return decision
}

try {
  const result = await run()
  const { code, lines } = report(result)

  if (result.options.json) {
    writeStdout(JSON.stringify({ exitCode: code, snapshot: result.snapshot, lines }, null, 2))
  } else {
    for (const warning of result.snapshot.environment.warnings) {
      console.warn(`Warning: ${warning}`)
    }

    writeStdout(lines.join('\n'))
  }

  process.exit(code)
} catch (e) {
  // **This is writeStderr, not console.error.** A stream that goes to a pipe is asynchronous, so process.exit drops the
  // bytes that have not gone out yet (the same reasoning as the sixth point in the header comment of
  // writeStdout/writeStderr in console-cdp.mjs). The ERROR path does not write a single byte to stdout even with
  // --json, so this line is the **only** output of that run, and one `pnpm console:check 2>&1 | less` could make all of
  // it disappear.
  if (e instanceof HarnessError) {
    writeStderr(e.message)
    process.exit(exitCodeForErrorCode(e.code))
  } else {
    writeStderr(e?.stack ?? String(e))
    process.exit(EXIT.MISUSE)
  }
}
