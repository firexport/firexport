// The **pure** part of Tier 2 (export verification). There is no I/O and no CDP here.
// (It does not import a single node: module either. The only place that used tmpdir() of node:os and node:path was the
// path-shape fallback of isHarnessTempDir, and that fallback was removed. Read that function below.)
//
// This file is separate for the same reason that Tier 1 keeps console-contract.mjs separate: if what can be proven
// without a browser is mixed with the transport, nothing gets proven. **Put as much of the judgment as possible here.**
// The runner (console-export.mjs) only collects events, passes them to these functions and prints the result. So what
// test/console.export.test.ts really covers is all of Tier 2's judgment, and what it cannot cover is only the click,
// the download and the collecting of dialogs.
//
// Leak rules (the same as in the header comment of console-probe.mjs):
//  - **Cell values, Document IDs, column names, CSV header field names and th text are never printed, not one line.**
//    These functions do receive those values as arguments (they must, to compare them). But **only counts and indexes
//    go into lines.** The one exception is the literal 'Document ID', which is a constant in our source, not user data.
//  - Dialog text is printed verbatim **only when it exactly matches one of the three known sentences of useApp.tsx.**
//    Anything else is printed as a shape, with digits replaced by # and only the length kept (the console may have
//    raised it).
//  - The range label is printed as a shape only ('# - ## / ####'). The row count is printed as is: it is the least
//    needed to say what this run exercised, and the maintainer already sees it in their own console.
//
// Display rule (a different problem from leaks): this report is **line-based**, and one of its lines is a command that
// a person copies and pastes into a shell. So formatReportLines folds every line that contains a string given by the
// caller with displayOneLine before pushing it. There really was a hole through which a single line break in a path let
// **a line we did not write** into the report. Read the header comment of displayOneLine.
//
// Biome does not process this file (.mjs is outside files.includes). Match the style by hand.

import { EXIT, exitCodeForErrorCode } from './console-contract.mjs'
import { MESSAGES } from '../utils/i18n/messages/index.ts'

export { EXIT }

/* --------------------------------------------------------------- Validating environment values */

// The hard timeout the runner uses when FIREXPORT_EXPORT_TIMEOUT_MS is not set. **Not a measured value**: a large
// collection can honestly take longer than this. The real protection is the runner's stall timer; this is only a
// backstop against a pathological loop.
export const DEFAULT_HARD_TIMEOUT_MS = 600_000

/**
 * Converts FIREXPORT_EXPORT_TIMEOUT_MS to milliseconds. Without a value it is the default 10 minutes.
 *
 * **It does not just wrap it in Number.** Number('10m') is NaN, and every comparison with NaN is false, so
 * `elapsed > hardTimeoutMs` would never hold. A single typo would make the backstop vanish without a word. This tool
 * reads a real Firestore and those reads are billed, so a run that never ends is not an inconvenience but real damage
 * that costs someone money.
 *
 * 0 and negative numbers are refused, not clamped. They do the opposite: they would throw EXPORT_TIMEOUT right at the
 * first poll and report a healthy run as "could not check". Either way, dying loudly is right.
 *
 * **It does not throw.** HarnessError belongs to the transport (console-cdp.mjs), and this file does not import it: "no
 * I/O and no CDP" in the header comment includes the import graph. Instead it returns { ok, value, reason }, and the
 * runner turns ok=false into BAD_ARGS (exit 3). Because it is here, test/console.export.test.ts calls it without
 * dragging in any of the transport, in line with the rule that pure judgment is gathered in this file.
 */
export function parseTimeoutMs(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, value: DEFAULT_HARD_TIMEOUT_MS, reason: null }
  }

  const value = Number(raw)

  if (!Number.isFinite(value) || value <= 0) {
    return {
      ok: false,
      value: null,
      // **The value is not inserted as is.** These are lines the runner writes to stderr, and
      // FIREXPORT_EXPORT_TIMEOUT_MS is given by a person, so it can contain line breaks. Then the refusal message
      // itself would slip a line we did not write into stderr. JSON.stringify escapes not only \n and \r but every C0
      // control character including ESC, so what the reader sees is a quoted single-line literal (the same treatment as
      // rejectPathLineBreaks in console-export.mjs).
      reason:
        `Wrong value for FIREXPORT_EXPORT_TIMEOUT_MS: ${JSON.stringify(raw)}\n` +
        `It must be a finite number of milliseconds greater than 0. The default is ${DEFAULT_HARD_TIMEOUT_MS} (= 10 minutes).\n` +
        'Unit suffixes are not allowed: 10m is not a number but NaN, and then the hard timeout would silently vanish.',
    }
  }

  return { ok: true, value, reason: null }
}

/* --------------------------------------------------------------- Exit codes */

// The environment codes of Tier 1 are inherited as they are (console-contract.mjs holds them). These are the ones Tier
// 2 **adds on top**, and all of them are exit 2: "could not check because the world is the problem". If even one leaked
// into exit 1, "the export is broken" and "could not check" would be lumped together, and at that moment a broken
// harness looks like a pass.
//
// **Every name here is really thrown.** They were compared with every `new HarnessError('CODE'` taken from all the Tier
// 2 scripts. Five that were not thrown anywhere were removed; read "Do not classify codes that do not exist" below.
// **It is exported for one test only.** Runtime code only uses exitCodeForExportErrorCode below. The "classification
// guard" in test/console.export.test.ts compares this array, in both directions, with the `new HarnessError('CODE'`
// list taken from the source. It catches both a name that is here but that nothing throws (a ghost code) and a name
// that is thrown but is neither here nor in the failure list (a silent exit 3).
export const EXPORT_ENVIRONMENT_ERROR_CODES = [
  'EXTENSION_NOT_MOUNTED',
  // Thrown in the preflight, **before the click.** If the shadow root cannot be opened, we have observed nothing, and
  // the thrown message itself says "in this state all of Tier 1's inner probes also start giving a false false". So the
  // export is not broken; it could not be checked. It used to be in the failure list below as exit 1 ("a real export
  // was run and our output violated an assertion"), but no export had been run at all, so that lumped "broken" and
  // "could not check" into one code. That is exactly what the top of this file forbids.
  'SHADOW_CLOSED',
  'LICENSE_PRESENT',
  // An export setting (flattening maps and arrays, the document path column; 2026-09-23) is on. Thrown in the
  // preflight, before the click. This harness only checks files made with the settings off (deriveCsvFromEntities only
  // knows that shape), so clicking would only show a good file as FAIL. The same kind as LICENSE_PRESENT.
  'EXPORT_OPTIONS_SET',
  'NO_SCRAPABLE_ROWS',
  'DOWNLOAD_CANCELED',
  'DOWNLOAD_UNSETTLED',
  'DATA_MOVED',
  'EXPORT_STALLED',
  'EXPORT_TIMEOUT',
]

// The failures that mean **the export really went wrong**. All of them are exit 1. Every gate passed, the click really
// happened (or should have happened), and the output of our code violated an assertion. In Tier 1 exit 1 meant "Google
// changed it", but Tier 2 has no baseline, so the meaning is different. Exported for the same reason (read the comment
// of the array above).
export const EXPORT_FAILURE_ERROR_CODES = [
  'NO_EXPORT_BUTTON',
  'EXPORT_CONTROL_NOT_FOUND',
  'CLICK_NO_EFFECT',
]

// Do not classify codes that do not exist. And that this is not free is written down here too.
//
// The five removed ones are CLICK_BLOCKED, DIALOG_UNEXPECTED, DOWNLOAD_REDIRECT_FAILED, STILL_EXPORTING and
// NO_DOWNLOAD_STARTED. No Tier 2 script threw them anywhere. This repository's rule on dead code says not to leave
// behind things that look usable but are not, and here it weighs more: this list is itself the claim "this harness
// handles these codes", and that claim was false.
//
// **There is a price.** If someone later throws CLICK_BLOCKED and forgets to add it here, that code falls to exit 3
// instead of exit 2. There are two reasons to remove them anyway.
//  1. An unclassified code really is a harness bug. Whoever wrote the throw did not finish the classification, and exit
//     3 says exactly that, loudly. It is not a path that silently turns green.
//  2. Classifying in advance is more dangerous. It fixes the severity of a name before anyone knows what it means.
//     NO_DOWNLOAD_STARTED was in fact fixed as exit 1 ("the export is broken"), but the common reason for a download
//     not starting is the browser's download settings, so it is most likely on the environment side. A wrong severity
//     fixed in advance is not even as loud as exit 3.
// When you add a new code that is thrown, put it into one of the two lists above **in the same commit**.

/**
 * Maps HarnessError.code of Tier 2 to an exit code.
 *
 * It goes **in front of** exitCodeForErrorCode of Tier 1 **instead of replacing it.** A code that is not in Tier 1's
 * list falls to MISUSE (3) there, but a new environment code of Tier 2 must be 2, not 3. So our list is checked first,
 * and what it does not know goes to Tier 1.
 */
export function exitCodeForExportErrorCode(code) {
  if (EXPORT_ENVIRONMENT_ERROR_CODES.indexOf(code) >= 0) {
    return EXIT.CANNOT_CHECK
  }

  if (EXPORT_FAILURE_ERROR_CODES.indexOf(code) >= 0) {
    return EXIT.DRIFT
  }

  // An unknown code goes to Tier 1. If it is unknown there too, it is treated as a harness bug (exit 3).
  // DOWNLOAD_PATH_UNKNOWN and BROWSER_ENDPOINT_MISSING belong exactly there: they mean that an assumption of this
  // design is wrong, not the product, so exit 3 is right.
  return exitCodeForErrorCode(code)
}

/* --------------------------------------------------------------- Dialogs */

// The three native alerts of useApp.tsx. **This is not a new dependency on an opaque string but a literal of our own
// source**: when Google changes something users break, but when we change this only the harness breaks. Since
// 2026-09-27 the text follows the console's language (utils/i18n), so the text is not copied here and **all the
// language tables are imported as they are** (Node 22.18+ reads `.ts` directly; it only strips the types). So it
// recognizes the alert even when the Korean console of the test account shows it in Korean. To change the text,
// changing the language files is all it takes.
//
// In the row count warning the position of the numbers and the digit separators differ per language, so one regular
// expression is built per language: two conspicuous numbers are put into the function of the language table, and in the
// resulting sentence the places of those two numbers are replaced with capture groups (`ROW_WARNING_PATTERNS`).

const LOCALES = Object.keys(MESSAGES)

const DIALOG_NO_DATA = new Set(LOCALES.map((locale) => MESSAGES[locale].alert.noData))
const DIALOG_EXPORT_FAILED = new Set(LOCALES.map((locale) => MESSAGES[locale].alert.failed))
const DIALOG_LICENSE_ACTIVATED = new Set(LOCALES.map((locale) => MESSAGES[locale].upgrade.activated))

const SENTINEL_EXPORTED = 1234567
const SENTINEL_EXPECTED = 7654321

/** The characters of one number (including separators and spaces). Languages use `,`, `.` or a narrow space. */
const NUMBER_CHARS = String.raw`[\d.,\u00a0\u202f\u2009']+`

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The row count warning regular expression of each language. The first capture is the exported count and the second is
 * the expected count (regardless of their order in the sentence).
 */
const ROW_WARNING_PATTERNS = LOCALES.map((locale) => {
  const t = MESSAGES[locale]
  const sample = t.alert.rowWarning(SENTINEL_EXPORTED, SENTINEL_EXPECTED)
  const exported = SENTINEL_EXPORTED.toLocaleString(t.intl)
  const expected = SENTINEL_EXPECTED.toLocaleString(t.intl)
  const exportedAt = sample.indexOf(exported)
  const expectedAt = sample.indexOf(expected)

  if (exportedAt < 0 || expectedAt < 0 || exportedAt === expectedAt) {
    throw new Error(`rowWarning of ${locale} does not show both numbers: ${sample}`)
  }

  const exportedFirst = exportedAt < expectedAt
  const [first, firstAt, second, secondAt] = exportedFirst
    ? [exported, exportedAt, expected, expectedAt]
    : [expected, expectedAt, exported, exportedAt]
  const source =
    '^' +
    escapeRegExp(sample.slice(0, firstAt)) +
    `(${NUMBER_CHARS})` +
    escapeRegExp(sample.slice(firstAt + first.length, secondAt)) +
    `(${NUMBER_CHARS})` +
    escapeRegExp(sample.slice(secondAt + second.length))

  return { locale, pattern: new RegExp(source), exportedFirst }
})

/** The integer without its digit separators. null if it cannot be read. */
function parseCount(text) {
  const digits = text.replace(/\D/g, '')

  return digits === '' ? null : Number.parseInt(digits, 10)
}

/** 'no-data' | 'export-failed' | 'row-warning' | 'license-activated' | 'unknown' */
export function classifyDialog(message) {
  const text = typeof message === 'string' ? message : ''

  if (DIALOG_NO_DATA.has(text)) {
    return 'no-data'
  }

  if (DIALOG_EXPORT_FAILED.has(text)) {
    return 'export-failed'
  }

  if (ROW_WARNING_PATTERNS.some(({ pattern }) => pattern.test(text))) {
    return 'row-warning'
  }

  // Out of scope, but recognized. If this appears, this browser has a license, which means the gate missed it. Folding
  // it into an unknown dialog would erase that fact.
  if (DIALOG_LICENSE_ACTIVATED.has(text)) {
    return 'license-activated'
  }

  return 'unknown'
}

/** Takes the two numbers out of the row count warning. These two numbers are the best diagnosis this tool can give. */
export function parseRowWarning(message) {
  const text = typeof message === 'string' ? message : ''

  for (const { pattern, exportedFirst } of ROW_WARNING_PATTERNS) {
    const matched = pattern.exec(text)

    if (matched === null) {
      continue
    }

    const first = parseCount(matched[1] ?? '')
    const second = parseCount(matched[2] ?? '')

    if (first === null || second === null) {
      return null
    }

    return exportedFirst ? { exported: first, expected: second } : { exported: second, expected: first }
  }

  return null
}

/**
 * Folds an unknown dialog into a printable shape.
 *
 * The console may have raised it, and it may carry the maintainer's data. All digits become # and the length is given
 * with it: a changed format stays visible and the value does not leak.
 *
 * **Lines are folded here too.** The dialog text is a value the page chooses (any script running in the console can
 * raise an alert), and the result goes into the report as one `[FAIL] alert.…` line. leg.suggestedFilename goes through
 * the same function. On the report side formatReportLines already folds once, but this value also goes out as
 * checks[].reason in --json, and nothing folds it there. Truncation happens **before** folding: truncating afterwards
 * would cut an escape in half, like `\u00`. (Folded once more in the report, the backslashes double, which is intended
 * because the representation is reversible.)
 */
export function maskDialogMessage(message) {
  const text = typeof message === 'string' ? message : ''

  return `${displayOneLine(text.replace(/\d/g, '#').slice(0, 120))} (len=${text.length})`
}

/** Prints the range label as a shape only. '1 - 50 / 3000' → '# - ## / ####' */
export function maskLabelShape(label) {
  if (typeof label !== 'string') {
    return null
  }

  return label.replace(/\d/g, '#')
}

/* --------------------------------------------------------------- Files */

// The name that firestore/useApp.tsx builds. Since 2026-12-15 it has no basic/advanced part, so the plan cannot be told
// from the name.
const EXPORT_FILENAME_PATTERN = /^firexport_(\d+)\.(csv|json)$/

export function parseExportFilename(name) {
  const matched = EXPORT_FILENAME_PATTERN.exec(typeof name === 'string' ? name : '')

  if (!matched) {
    return null
  }

  return { unix: Number(matched[1]), ext: matched[2] }
}

const UTF8_BOM_BYTES = [0xef, 0xbb, 0xbf]

/**
 * Looks for the UTF-8 BOM **as bytes**.
 *
 * It does not decode and look for '\uFEFF'. Some decoder implementations swallow the BOM, and then a BOM that is there
 * looks as if it were missing. What util.ts set out to protect is the three bytes really written to disk.
 */
export function hasUtf8Bom(bytes) {
  if (!bytes || bytes.length < 3) {
    return false
  }

  for (let i = 0; i < 3; i += 1) {
    if (bytes[i] !== UTF8_BOM_BYTES[i]) {
      return false
    }
  }

  return true
}

/** Strips the BOM, if there is one, and makes a string. */
export function decodeExportBytes(bytes) {
  const text = Buffer.from(bytes ?? []).toString('utf-8')

  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * A strict RFC4180 parser. 0 dependencies.
 *
 * Cells with line breaks and quotes are normal, so split('\n') cannot even count the rows. A number of columns that
 * differs from row to row is not a failure here: this only looks at whether parsing works at all. That is judged
 * separately by `csv.rectangular` (before 2026-09-23 it was a diagnosis, because of the pinned column shift bug).
 */
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  let sawAnything = false

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }

      continue
    }

    if (char === '"') {
      inQuotes = true
      sawAnything = true
    } else if (char === ',') {
      row.push(field)
      field = ''
      sawAnything = true
    } else if (char === '\n' || char === '\r') {
      // CRLF breaks a row only once.
      if (char === '\r' && text[i + 1] === '\n') {
        i += 1
      }

      row.push(field)
      rows.push(row)
      row = []
      field = ''
      sawAnything = true
    } else {
      field += char
      sawAnything = true
    }
  }

  if (field !== '' || row.length > 0 || (sawAnything && rows.length === 0)) {
    row.push(field)
    rows.push(row)
  }

  return { rows, unterminatedQuote: inQuotes }
}

/**
 * Reimplements entitiesToCsv (util.ts + csv.ts) **as is**, only in the shape with the options off (no flattening). Tier
 * 2 clicks nothing in a browser where an option is on (EXPORT_OPTIONS_SET), so only that shape comes out.
 *
 * The columns are the union of the keys of all rows. A new key goes right after the known key that precedes it in its
 * row (if none precedes it, before the known key that follows, and if there is none either, at the end). Each cell
 * finds its column **by name**, and a missing one is an empty cell. Before 2026-09-23 the keys of the first row were
 * the header and rows were written by position (the known column shift bug), and this function reproduced that too. A
 * mismatch here means the two serialization paths have really diverged. When you change util.ts or csv.ts, change it
 * here too.
 */
export function deriveCsvFromEntities(entities) {
  if (entities.length === 0) {
    return ''
  }

  const escape = (value) => `"${value.replace(/"/g, '""')}"`
  const cellText = (value) =>
    value === null ? 'null' : Array.isArray(value) || typeof value === 'object' ? JSON.stringify(value) : `${value}`

  const order = []
  const known = new Set()

  for (const entity of entities) {
    let insertAt = -1
    const pending = []

    for (const key of Object.keys(entity)) {
      if (known.has(key)) {
        let at = order.indexOf(key)

        if (pending.length > 0) {
          order.splice(at, 0, ...pending)
          at += pending.length
          pending.length = 0
        }

        insertAt = at + 1
        continue
      }

      known.add(key)

      if (insertAt >= 0) {
        order.splice(insertAt, 0, key)
        insertAt += 1
      } else {
        pending.push(key)
      }
    }

    if (pending.length > 0) {
      order.push(...pending)
    }
  }

  const lines = [order.map((key) => escape(key)).join(',')]

  for (const entity of entities) {
    lines.push(order.map((key) => escape(Object.hasOwn(entity, key) ? cellText(entity[key]) : '')).join(','))
  }

  return lines.join('\n')
}

/**
 * Reads an exported JSON file. Integer literals above 2^53 keep their original text (`JSON.rawJSON`, 2026-10-09).
 *
 * The product writes such numbers as exact literals (the same decision as `parseJsonExact` in firestore/value.ts), so
 * with a plain `JSON.parse` **this check itself, on the reading side,** would turn `9007199254740993` into `…992`. The
 * CSV derived from that would differ from the exact text of the real CSV, and a healthy run would go red at
 * `crossFormat.identical`. `JSON.stringify` in `deriveCsvFromEntities` writes the kept text as is. The reviver's
 * `context.source` exists since Node 21 (the repository uses 22, see `.nvmrc`).
 */
export function parseExportJson(text) {
  return JSON.parse(text, (_key, value, context) =>
    typeof value === 'number' &&
    !Number.isSafeInteger(value) &&
    typeof context?.source === 'string' &&
    /^-?(?:0|[1-9][0-9]*)$/.test(context.source)
      ? JSON.rawJSON(context.source)
      : value,
  )
}

/**
 * Whether this is an order-preserving subsequence.
 *
 * Requiring "identical" would go red even for a normal export: scrapTable skips subcollection cells and columns without
 * a header, so it is normal for the CSV header to be shorter than the list of th. Returns the **index** that does not
 * fit. It does not return the name (that is the maintainer's schema).
 */
export function isOrderPreservingSubsequence(candidate, source) {
  let cursor = 0

  for (let i = 0; i < candidate.length; i += 1) {
    let found = -1

    for (let j = cursor; j < source.length; j += 1) {
      if (source[j] === candidate[i]) {
        found = j
        break
      }
    }

    if (found < 0) {
      return { ok: false, firstDivergentIndex: i }
    }

    cursor = found + 1
  }

  return { ok: true, firstDivergentIndex: -1 }
}

/* --------------------------------------------------------------- Verdict */

function pass(id, reason) {
  return { id, status: 'pass', reason }
}

function fail(id, reason) {
  return { id, status: 'fail', reason }
}

function skip(id, reason) {
  return { id, status: 'skip', reason }
}

// Every export format this harness knows. The same set that the runner's --format (csv|json|both) chooses from.
const EXPORT_FORMATS = ['csv', 'json']

// **Every check id that one leg produces is written in this one place.**
//
// This harness promises that "every skipped item is listed with its reason". If the checks of a leg that did not run
// **disappear** from the report, that promise is false: a check that disappeared is not even counted as SKIP, so the
// reader cannot tell how many things were not checked, let alone which. This really happened: --read-only printed 'PASS
// 1 FAIL 0 SKIP 12' while leaving out eight entirely, and --format csv silently lost json.shape and
// row.everyRowDocumentIdFirst.
//
// The old way was to write the skip lines by hand for each format. The failure mode of that is exactly "someone adds a
// leg check and forgets the matching skip line", and in fact only csv.bom / json.noBom had been written. So the list
// became **a single ledger**, and after the verdicts are in, the report is compared with the ledger and the gaps are
// filled. A new leg check needs just one more line here. It is one place, not one per format, and that one line covers
// both a leg that did not run and a leg that stopped midway.
//
// **The ledger is maintained by hand. But forgetting it is no longer silent.** This file still does not do the reverse
// comparison: reporting that mismatch as FAIL would lump "the export is broken" together with "the harness is wrong"
// (the very two that this file keeps apart all along in its exit codes). Instead, the "accounting for skipped checks"
// tests in test/console.export.test.ts take the universe of check ids from **the source text of this file** (the
// literals of the pass/fail/skip calls and the `${tag}` templates). So if a new leg check is pushed without being added
// here, a --read-only run does not produce that id and the comparison goes red, and conversely a ghost id that is only
// here and that nobody pushes is caught the same way.
//
// **What still remains:** that universe only sees **ids written as literals**. If an id is assembled from a variable or
// by string concatenation, the universe does not see that check. Write literals where checks are pushed.
const LEG_CHECK_IDS = {
  csv: [
    'file.arrives[csv]',
    'file.name[csv]',
    'file.single[csv]',
    'file.noErrorTxt[csv]',
    'csv.bom',
    'csv.parses',
    'header.documentIdFirst',
    'csv.rectangular',
  ],
  json: [
    'file.arrives[json]',
    'file.name[json]',
    'file.single[json]',
    'file.noErrorTxt[json]',
    'json.noBom',
    'json.shape',
    'row.everyRowDocumentIdFirst',
  ],
}

/**
 * Fills in, as SKIP, the leg checks that are in the ledger but not in the report.
 *
 * It covers both cases.
 *  - The leg itself was not run (--read-only, or only one side with --format).
 *  - The leg ran but stopped at an earlier failure and never reached the later checks (a 0-byte file, a CSV that ended
 *    with an open quote, a JSON.parse failure). The verifyLeg family returns early at that point.
 * **The two are different events, so the text differs too.** Either way, no check disappears.
 */
function fillMissingLegChecks(checks, ranFormats) {
  const seen = new Set()

  for (const check of checks) {
    seen.add(check.id)
  }

  for (const format of EXPORT_FORMATS) {
    const reason =
      ranFormats.indexOf(format) >= 0
        ? `the ${format} leg stopped at an earlier failure and did not get this far`
        : `the ${format} leg was not run`

    for (const id of LEG_CHECK_IDS[format]) {
      if (!seen.has(id)) {
        checks.push(skip(id, reason))
      }
    }
  }
}

/**
 * The verdict on the file itself for one leg (one csv or json export).
 *
 * **Every id pushed into checks here must also be in LEG_CHECK_IDS.** Otherwise, in a run that does not run the leg,
 * that check does not even remain as SKIP and simply disappears.
 */
function verifyLeg(leg, run, checks, diagnostics) {
  const tag = leg.format

  if (!leg.bytes || leg.bytes.length === 0) {
    checks.push(fail(`file.arrives[${tag}]`, `The file is missing or has 0 bytes (${leg.bytes ? leg.bytes.length : 'null'} bytes)`))
    return null
  }

  checks.push(pass(`file.arrives[${tag}]`, `${leg.bytes.length} bytes arrived in the given directory`))

  const parsedName = parseExportFilename(leg.suggestedFilename)

  if (!parsedName) {
    // The name itself is not printed. Our code makes it, so it is usually safe, but nobody knows what is in a name that
    // is outside the contract. Only its shape is printed.
    checks.push(fail(`file.name[${tag}]`, `The name differs from the contract: ${maskDialogMessage(leg.suggestedFilename)}`))
  } else if (parsedName.ext !== tag) {
    checks.push(fail(`file.name[${tag}]`, `The extension differs from the requested format: .${parsedName.ext}`))
  } else if (!withinRunWindow(parsedName.unix, run)) {
    checks.push(fail(`file.name[${tag}]`, 'The unix timestamp of the file name is outside the window of this run (it is not a Date.now() value)'))
  } else {
    checks.push(pass(`file.name[${tag}]`, `firexport_<unix>.${tag}`))
  }

  const firexportDownloads = (leg.downloadNames ?? []).filter((name) => name.startsWith('firexport_'))
  const errorTxts = firexportDownloads.filter((name) => name.startsWith('firexport_error_'))
  const exportFiles = firexportDownloads.filter((name) => !name.startsWith('firexport_error_'))

  if (exportFiles.length === 1) {
    checks.push(pass(`file.single[${tag}]`, '1 download for one click'))
  } else {
    checks.push(fail(`file.single[${tag}]`, `One click gave ${exportFiles.length} export downloads`))
  }

  if (errorTxts.length === 0) {
    checks.push(pass(`file.noErrorTxt[${tag}]`, 'no firexport_error_*.txt'))
  } else {
    checks.push(
      fail(
        `file.noErrorTxt[${tag}]`,
        `This is basic, but ${errorTxts.length} firexport_error_*.txt came out. The license && noCacheIds gate has collapsed`,
      ),
    )
  }

  if (tag === 'csv') {
    return verifyCsvLeg(leg, checks, diagnostics)
  }

  return verifyJsonLeg(leg, checks, diagnostics)
}

function withinRunWindow(unix, run) {
  const startedAt = run?.startedAt ?? null
  const finishedAt = run?.finishedAt ?? null

  if (startedAt === null || finishedAt === null) {
    return true
  }

  const slack = 5 * 60 * 1000

  return unix >= startedAt - slack && unix <= finishedAt + slack
}

/** csv only. When you add a check here, add it to LEG_CHECK_IDS.csv too. */
function verifyCsvLeg(leg, checks, diagnostics) {
  if (hasUtf8Bom(leg.bytes)) {
    checks.push(pass('csv.bom', 'EF BB BF'))
  } else {
    checks.push(
      fail(
        'csv.bom',
        'The CSV does not start with a UTF-8 BOM. Windows Excel reads every Korean value as mojibake (a regression of UTF8_BOM in util.ts)',
      ),
    )
  }

  const text = decodeExportBytes(leg.bytes)
  const { rows, unterminatedQuote } = parseCsv(text)

  if (unterminatedQuote) {
    checks.push(fail('csv.parses', 'The file ended with an open quote. escapeCsvField has a hole, or the file was cut off'))
    return null
  }

  if (rows.length < 2) {
    checks.push(fail('csv.parses', `Not 1 header line + at least 1 data line (rows parsed: ${rows.length})`))
    return null
  }

  checks.push(pass('csv.parses', `1 header line + ${rows.length - 1} data lines`))

  const [header, ...dataRows] = rows

  if (header[0] === 'Document ID') {
    checks.push(pass('header.documentIdFirst', "header[0] === 'Document ID'"))
  } else {
    checks.push(
      fail(
        'header.documentIdFirst',
        "header[0] is not 'Document ID'. The read cache key is built as '/…/undefined' for every row",
      ),
    )
  }

  // Since 2026-09-23 a column shift is **a verdict.** Before that, entitiesToCsv wrote rows by position, so it was a
  // pinned bug and this was a diagnosis. Now the columns are the union of all rows and a missing cell is empty, so a
  // row with a different number of fields is a regression.
  let raggedRows = 0

  for (const dataRow of dataRows) {
    if (dataRow.length !== header.length) {
      raggedRows += 1
    }
  }

  if (raggedRows === 0) {
    checks.push(pass('csv.rectangular', `Every row has the same number of fields as the header, ${header.length}`))
  } else {
    checks.push(
      fail(
        'csv.rectangular',
        `Rows whose field count differs from the header: ${raggedRows}. The columns shifted: the column union of csv.ts is broken`,
      ),
    )
  }

  const documentIdIndex = header.indexOf('Document ID')
  let zeroValues = 0
  let emptyValues = 0

  for (const dataRow of dataRows) {
    for (const cell of dataRow) {
      if (cell === '0') {
        zeroValues += 1
      } else if (cell === '') {
        emptyValues += 1
      }
    }
  }

  // An empty cell now goes out as an empty field, not as 0. So the two numbers have come to mean different things: an
  // empty field is "that document does not have that field" (normal in a sparse collection), and 0 is "the value really
  // is 0". Both used to be the same `0` and could not be told apart.
  diagnostics.push({ id: 'empty fields', value: `${emptyValues} empty values in the file (fields that document does not have)` })
  diagnostics.push({ id: 'real zeros', value: `${zeroValues} numeric 0 values in the file (no longer mixed up with empty cells)` })

  return { header, dataRows, documentIdIndex, text }
}

/** json only. When you add a check here, add it to LEG_CHECK_IDS.json too. */
function verifyJsonLeg(leg, checks, diagnostics) {
  if (hasUtf8Bom(leg.bytes)) {
    checks.push(
      fail('json.noBom', 'The JSON starts with a UTF-8 BOM. It violates RFC 8259, and JSON.parse on the receiving side throws'),
    )
  } else {
    checks.push(pass('json.noBom', 'no BOM (the asymmetry with CSV is intended by util.ts)'))
  }

  const text = decodeExportBytes(leg.bytes)
  let entities

  try {
    entities = parseExportJson(text)
  } catch (e) {
    checks.push(fail('json.shape', `JSON.parse threw: ${e.name}`))
    return null
  }

  if (!Array.isArray(entities) || entities.length === 0) {
    checks.push(fail('json.shape', `Not an array, or empty (${Array.isArray(entities) ? 'length 0' : typeof entities})`))
    return null
  }

  let nonObjectRows = 0

  for (const entity of entities) {
    if (entity === null || typeof entity !== 'object' || Array.isArray(entity)) {
      nonObjectRows += 1
    }
  }

  if (nonObjectRows > 0) {
    checks.push(fail('json.shape', `${nonObjectRows} elements are not objects. exportToJson serialized something that is not entities`))
    return null
  }

  checks.push(pass('json.shape', `an array of ${entities.length} objects`))

  const divergentIndices = []
  let nonStringIds = 0

  for (let i = 0; i < entities.length; i += 1) {
    if (Object.keys(entities[i])[0] !== 'Document ID') {
      divergentIndices.push(i)
    }

    if (typeof entities[i]['Document ID'] !== 'string') {
      nonStringIds += 1
    }
  }

  if (divergentIndices.length === 0) {
    checks.push(pass('row.everyRowDocumentIdFirst', 'the first key of every row is Document ID'))
  } else {
    checks.push(
      fail(
        'row.everyRowDocumentIdFirst',
        `Rows whose first key is not Document ID: ${divergentIndices.length} (indexes: ${divergentIndices.slice(0, 10).join(', ')})`,
      ),
    )
  }

  diagnostics.push({
    id: 'Document ID type',
    value: `${nonStringIds} rows are not strings (a trace of the numeric ID conversion bug)`,
  })

  return { entities, text }
}

/** Existence and uniqueness of the Document IDs. The values are never printed, only indexes and counts. */
function verifyDocumentIds(ids, source, checks) {
  const emptyIndices = []

  for (let i = 0; i < ids.length; i += 1) {
    if (ids[i] === undefined || String(ids[i]) === '') {
      emptyIndices.push(i)
    }
  }

  if (emptyIndices.length === 0) {
    checks.push(pass('row.documentIdPresent', `${source}: no empty Document ID`))
  } else {
    checks.push(
      fail(
        'row.documentIdPresent',
        // An empty cell now comes out as '', so red here means that the Document ID cell is really empty or that the
        // key itself is missing. An empty cell used to be 0, so the former was not caught here.
        `${source}: rows with an empty Document ID: ${emptyIndices.length} (indexes: ${emptyIndices.slice(0, 10).join(', ')}). ` +
          'The Document ID cell is empty, or the table does not have that column at all',
      ),
    )
  }

  const seen = new Map()
  const duplicateIndices = []

  for (let i = 0; i < ids.length; i += 1) {
    const key = String(ids[i])

    if (seen.has(key)) {
      duplicateIndices.push(i)
    } else {
      seen.set(key, i)
    }
  }

  if (duplicateIndices.length === 0) {
    checks.push(pass('row.documentIdUnique', `${source}: all ${ids.length} rows are unique`))
  } else {
    checks.push(
      fail(
        'row.documentIdUnique',
        `${source}: repeated Document IDs: ${duplicateIndices.length} (indexes: ${duplicateIndices.slice(0, 10).join(', ')}). ` +
          'In the collection scope, the same page was scraped twice or it is the numeric ID conversion bug. ' +
          'In the collection_group scope, it means the console draws bare ids in that column, which is conclusive evidence that the read key does not match the write key',
      ),
    )
  }
}

/**
 * Judges one whole run.
 *
 * Takes everything the runner collected and returns checks / diagnostics / lines / exitCode. **Verdicts and diagnoses
 * are not mixed.** If diagnoses were mixed in as PASS/FAIL, a legitimate red would be buried in noise and people would
 * start ignoring exit 1. That is the moment this tool dies.
 */
export function verifyExport(input) {
  const run = input.run ?? {}
  const legs = input.legs ?? []
  const dialogs = input.dialogs ?? []

  const checks = []
  const diagnostics = []

  /* --- Dialogs. Looked at before the files: this is the most valuable signal of this tool. --- */

  const classified = dialogs.map((dialog) => ({ ...dialog, kind: classifyDialog(dialog.message) }))

  const failed = classified.filter((d) => d.kind === 'export-failed')
  const noData = classified.filter((d) => d.kind === 'no-data')
  const rowWarnings = classified.filter((d) => d.kind === 'row-warning')
  const unknown = classified.filter((d) => d.kind === 'unknown' || d.kind === 'license-activated')

  // --read-only does not click. All three dialog checks look at "the click had no such result", so in a run without a
  // click no dialog can appear and they would be green unconditionally. If a run that exercised nothing looks green,
  // this tool is dead: that is exactly the failure mode it was made to prevent.
  //
  // The **red side is still reported as is**, though. If a dialog appeared without a click, that does not mean there
  // was nothing to judge; it means something we do not know about happened in the page. That is not folded away.
  const dialogsVacuous = run.readOnly === true
  const dialogSkipReason = 'Not judged in a read-only run (nothing was clicked, so no dialog can appear)'

  if (failed.length > 0) {
    checks.push(
      fail(
        'alert.noFailure',
        `'fail to export': the catch of onExport ran. Caught from the page console: ${
          input.pageConsole && input.pageConsole.length > 0 ? input.pageConsole.join(' | ') : '(none)'
        }`,
      ),
    )
  } else if (dialogsVacuous) {
    checks.push(skip('alert.noFailure', dialogSkipReason))
  } else {
    checks.push(pass('alert.noFailure', "no 'fail to export'"))
  }

  if (noData.length > 0) {
    checks.push(
      fail(
        'alert.noEmptyData',
        "'No data to export', yet the gate had confirmed before passing that the number of scrapable rows was " +
          `${input.scrapableRowCount ?? '?'}. That means scrapTable discarded all of them`,
      ),
    )
  } else if (dialogsVacuous) {
    checks.push(skip('alert.noEmptyData', dialogSkipReason))
  } else {
    checks.push(pass('alert.noEmptyData', "no 'No data to export'"))
  }

  if (unknown.length > 0) {
    checks.push(
      fail(
        'alert.knownOnly',
        `Unexpected dialogs: ${unknown.length}: ` +
          unknown.map((d) => `type=${d.type} ${maskDialogMessage(d.message)}`).join(' | ') +
          '. This harness only knows the three alerts of useApp.tsx. If you added a new alert, update classifyDialog too',
      ),
    )
  } else if (dialogsVacuous) {
    checks.push(skip('alert.knownOnly', dialogSkipReason))
  } else {
    checks.push(pass('alert.knownOnly', 'no unexpected dialogs'))
  }

  for (const warning of rowWarnings) {
    // It is one of the three known sentences, so it is printed **verbatim**. The two numbers are the best diagnosis of
    // this run.
    diagnostics.push({ id: 'warning alert', value: `Appeared: "${warning.message}"` })
  }

  /* --- Files --- */

  const csvLeg = legs.find((leg) => leg.format === 'csv') ?? null
  const jsonLeg = legs.find((leg) => leg.format === 'json') ?? null

  const csvResult = csvLeg ? verifyLeg(csvLeg, run, checks, diagnostics) : null
  const jsonResult = jsonLeg ? verifyLeg(jsonLeg, run, checks, diagnostics) : null

  // **The checks of a leg that did not run do not disappear; they stay as SKIP.** Wherever the two lines above stopped,
  // the gaps are filled by comparing with the ledger (LEG_CHECK_IDS), so nothing has to change here when leg checks are
  // added.
  fillMissingLegChecks(
    checks,
    legs.map((leg) => leg.format),
  )

  /* --- Header subsequence: only when the starting screen is page 1 --- */

  if (!csvResult) {
    checks.push(skip('header.subsequence', 'The CSV could not be parsed'))
  } else if (input.firstPage !== true) {
    checks.push(
      skip(
        'header.subsequence',
        'The starting screen was not page 1 (prev is enabled). The set of columns can differ per page, so the list of th cannot be trusted',
      ),
    )
  } else if (!Array.isArray(input.tableHeaders) || input.tableHeaders.length === 0) {
    checks.push(skip('header.subsequence', 'The th text could not be read'))
  } else {
    // INFO: since 2026-09-23 the columns of the CSV are **the union of all rows** (csv.ts). In an export of several
    // pages, the header can contain columns that first appear on a later page, and those names are not among the th of
    // page 1. That is not a shift but the union. So with several pages, only the names that are in the th are kept and
    // their order is checked; with a single page the whole header must be a subsequence of the th, as before (the file
    // cannot have a column that is not on that screen).
    const tableHeaderSet = new Set(input.tableHeaders)
    const candidate =
      input.singlePage === true ? csvResult.header : csvResult.header.filter((name) => tableHeaderSet.has(name))
    const extraCount = csvResult.header.length - candidate.length
    const { ok, firstDivergentIndex } = isOrderPreservingSubsequence(candidate, input.tableHeaders)

    if (ok) {
      checks.push(
        pass(
          'header.subsequence',
          `${candidate.length} CSV header columns follow the order of the ${input.tableHeaders.length} th` +
            (extraCount > 0 ? ` (columns that first appear on a later page, left out: ${extraCount})` : ''),
        ),
      )
    } else {
      // **The name is not printed.** The probe of Tier 1 computes headerTexts and still decides not to let it out, and
      // this does not break that line from behind. Column names are the maintainer's schema.
      checks.push(
        fail(
          'header.subsequence',
          `header[${firstDivergentIndex}] departs from the order of the th (the name is not printed). It means the columns shifted`,
        ),
      )
    }
  }

  /* --- Row counts --- */

  const csvRowCount = csvResult ? csvResult.dataRows.length : null
  const jsonRowCount = jsonResult ? jsonResult.entities.length : null
  const exportedRowCount = jsonRowCount ?? csvRowCount

  if (exportedRowCount === null || typeof input.scrapableRowCount !== 'number') {
    checks.push(skip('row.countAtLeastVisible', 'The row count of the file or of the screen could not be read'))
  } else if (input.singlePage === true) {
    if (exportedRowCount === input.scrapableRowCount) {
      checks.push(pass('row.countAtLeastVisible', `Single page: screen ${input.scrapableRowCount} = file ${exportedRowCount}`))
    } else {
      checks.push(
        fail(
          'row.countAtLeastVisible',
          `Single page, but the screen has ${input.scrapableRowCount} scrapable rows and the file has ${exportedRowCount} rows`,
        ),
      )
    }
  } else if (exportedRowCount >= input.scrapableRowCount) {
    checks.push(pass('row.countAtLeastVisible', `screen ${input.scrapableRowCount} ≤ file ${exportedRowCount}`))
  } else {
    checks.push(
      fail(
        'row.countAtLeastVisible',
        `The screen has ${input.scrapableRowCount} scrapable rows and the file has ${exportedRowCount} rows. ` +
          'Not even all rows of the page on the screen are in the file',
      ),
    )
  }

  if (csvRowCount === null || jsonRowCount === null) {
    checks.push(skip('row.countConsistentAcrossFormats', 'Not a run in which both legs ran'))
  } else if (csvRowCount === jsonRowCount) {
    checks.push(pass('row.countConsistentAcrossFormats', `csv ${csvRowCount} = json ${jsonRowCount}`))
  } else {
    checks.push(
      fail('row.countConsistentAcrossFormats', `csv ${csvRowCount} rows, json ${jsonRowCount} rows. The format branches saw different data`),
    )
  }

  /* --- Document ID: from the JSON if there is one, otherwise from the CSV column --- */

  if (jsonResult) {
    verifyDocumentIds(
      jsonResult.entities.map((entity) => entity['Document ID']),
      'json',
      checks,
    )
  } else if (csvResult && csvResult.documentIdIndex >= 0) {
    verifyDocumentIds(
      csvResult.dataRows.map((row) => row[csvResult.documentIdIndex]),
      'csv',
      checks,
    )
  } else {
    checks.push(skip('row.documentIdPresent', 'The Document ID column was not found'))
    checks.push(skip('row.documentIdUnique', 'The Document ID column was not found'))
  }

  /* --- Whether the two formats really hold the same data --- */

  if (!csvResult || !jsonResult) {
    checks.push(skip('crossFormat.identical', 'Not a run in which both legs ran'))
  } else if (csvResult.documentIdIndex < 0) {
    checks.push(skip('crossFormat.identical', 'The CSV has no Document ID column'))
  } else {
    const csvIds = new Set(csvResult.dataRows.map((row) => String(row[csvResult.documentIdIndex])))
    const jsonIds = new Set(jsonResult.entities.map((entity) => String(entity['Document ID'])))

    let sameSet = csvIds.size === jsonIds.size

    if (sameSet) {
      for (const id of csvIds) {
        if (!jsonIds.has(id)) {
          sameSet = false
          break
        }
      }
    }

    if (!sameSet) {
      // Not a FAIL. Documents may have changed between the two runs, and then it is the collection that moved, not this
      // tool. It is demoted to a diagnosis.
      checks.push(skip('crossFormat.identical', 'The two legs have different sets of Document IDs. The collection may have changed in between'))
      diagnostics.push({ id: 'ID sets', value: `csv ${csvIds.size} / json ${jsonIds.size} (not the intersection)` })
    } else {
      const derived = deriveCsvFromEntities(jsonResult.entities)

      if (derived === csvResult.text) {
        checks.push(pass('crossFormat.identical', 'The CSV derived again from the JSON equals the real CSV down to the byte'))
      } else {
        checks.push(
          fail(
            'crossFormat.identical',
            'The two serialization paths diverged. The derivation follows the column union rule of csv.ts exactly, ' +
              `so this is a real asymmetry (derived ${derived.length} characters vs file ${csvResult.text.length} characters)`,
          ),
        )
      }
    }
  }

  /* --- Whether the console was left in a usable state --- */

  const after = input.consoleAfter ?? null

  if (run.readOnly === true) {
    // The same kind as the three dialog checks above: this check asks "did our scraping break the screen", and in a run
    // that did not scrape nothing can break. The runner passes null as consoleAfter with --read-only, so it falls to
    // SKIP even now, but that is the runner's business, so it is blocked here again. The right reason is also "there
    // was nothing to judge", not "could not read it".
    checks.push(skip('console.usableAfter', 'Not judged in a read-only run (nothing was scraped, so nothing can break)'))
  } else if (!after) {
    checks.push(skip('console.usableAfter', 'The state after the end could not be read'))
  } else if (after.rowCount > 0 && after.prevButton && after.nextButton && after.rangeLabel) {
    checks.push(pass('console.usableAfter', `The table (${after.rowCount} rows), prev/next and the range label are all alive`))
  } else {
    checks.push(
      fail(
        'console.usableAfter',
        `Scraping ended with the screen broken: rows=${after.rowCount} prev=${after.prevButton} next=${after.nextButton} label=${after.rangeLabel}`,
      ),
    )
  }

  /* --- Diagnosis (not a verdict) --- */

  if (typeof input.labelTotal === 'number' && exportedRowCount !== null) {
    const shortfall = input.labelTotal - exportedRowCount

    diagnostics.push({
      id: 'label check',
      value:
        `Exported ${exportedRowCount} / label ${input.labelTotal} (${shortfall >= 0 ? `${shortfall} short` : `${-shortfall} over`}). ` +
        (shortfall >= 0
          ? 'This can be normal, because scrapTable discards empty rows and a single row with only a DocID. If the difference is close to one page, a whole page was skipped'
          : 'This is the known bug path where missingCount goes negative: the warning guard is > 0, so no alert appears and only the telemetry carries the negative number'),
    })
  }

  diagnostics.push({
    id: 'STEP3 return',
    value:
      input.rangeLabelBefore === input.rangeLabelAfter
        ? `Unchanged ('${maskLabelShape(input.rangeLabelBefore) ?? '?'}')`
        : `'${maskLabelShape(input.rangeLabelBefore) ?? '?'}' → '${maskLabelShape(input.rangeLabelAfter) ?? '?'}'. ` +
          'Not judged, because the product swallows this stretch on purpose (util.ts STEP3). But this tool did move the screen the user was looking at',
  })

  diagnostics.push({
    id: 'selector',
    value:
      input.matchedBy === 'class'
        ? 'Found by class (button.primary.export / .dropdown button.secondary)'
        : input.matchedBy === 'text'
          ? '**Found by the text fallback.** The class contract is already broken: if the text changes next, it will not be found at all. Check the class names in App.tsx'
          : `${input.matchedBy ?? '?'}`,
  })

  diagnostics.push({ id: 'page count', value: `Observed ${run.pagesObserved ?? input.pagesObserved ?? '?'} (a lower bound, because it is polled)` })
  diagnostics.push({
    id: 'collection_group',
    value: input.collectionGroupAnswer ?? 'not-answerable-from-this-tab (this tab is collection)',
  })
  // What could not be done is not written down as a pass. The same place as 'skipped' in Tier 1.
  diagnostics.push({ id: 'readKeyCrossCheck', value: 'read-side-only (the wire was not looked at)' })

  /* --- Exit code --- */

  const decided = decideExitCode({ checks, run })

  return {
    exitCode: decided.code,
    checks,
    diagnostics,
    lines: formatReportLines({ run, checks, diagnostics, artifacts: input.artifacts ?? null, extra: decided.lines }),
  }
}

/**
 * The exit code.
 *
 * **A run in which no click happened cannot end with 0.** A run with no checks at all, only SKIP, is not 0 either: a
 * run that did nothing must not look green.
 *
 * **--read-only no longer ends with 0 (2026-08-31).** The only check that could be judged in that mode was
 * `telemetry.blocked`, and it went away together with the telemetry blocking. Files, dialogs and `console.usableAfter`
 * were all SKIP from the start, so what this mode yields is not the exit code but **the body of the report** (the
 * preflight and the collection_group answer). Reporting that as exit 3 would be the lie "the harness is broken", so it
 * is exit 2.
 */
export function decideExitCode({ checks, run }) {
  const judged = checks.filter((check) => check.status !== 'skip')

  if (judged.length === 0) {
    if (run?.readOnly === true) {
      return {
        code: EXIT.CANNOT_CHECK,
        lines: ['A read-only run, so not a single check was judged. Read only the body of the report: this code is not a pass.'],
      }
    }

    return {
      code: EXIT.MISUSE,
      lines: ['Not a single check was judged (NO_CHECKS_RAN). This is not a pass but a harness bug.'],
    }
  }

  if (checks.some((check) => check.status === 'fail')) {
    return { code: EXIT.DRIFT, lines: [] }
  }

  if (run?.readOnly !== true && (run?.clicks ?? 0) === 0) {
    return {
      code: EXIT.CANNOT_CHECK,
      lines: ['Not a single click happened. A run that did not exercise the export path does not count as a pass.'],
    }
  }

  return { code: EXIT.OK, lines: [] }
}

/* --------------------------------------------------------------- Output */

const STATUS_LABEL = { pass: 'PASS', fail: 'FAIL', skip: 'SKIP' }

/**
 * **Whether we can be certain that the harness itself made** this directory.
 *
 * makeDownloadDir in console-export.mjs has two branches: with FIREXPORT_EXPORT_OUT it uses the directory the user
 * chose as is (it only does mkdir -p), and without it, it makes one with mkdtemp under os.tmpdir(). Which branch it was
 * comes along as artifacts.provenance. **True only when it is explicitly 'harness-temp'.** 'user-supplied', an unknown
 * string, a missing value and null are all false.
 *
 * **It chooses the direction in which to be wrong.** The rm -rf line below hangs on this function. A wrong true would
 * tell the user to delete the whole of a directory they chose (which may hold files that have nothing to do with us). A
 * wrong false only swaps one line for a safe text. The two mistakes cost entirely different amounts.
 *
 * **The fallback that inferred it from the shape of the path was removed, because it was the only branch that could
 * give a wrong true.** It required a direct child of tmpdir + the mkdtemp prefix + 6 characters, but it sent every
 * caller that did not set provenance (undefined, null, 'USER-SUPPLIED', 'user-supplied ' with a trailing space) down
 * that branch, and a single path that looked like a temporary directory was enough to print rm -rf. The "old runner"
 * the fallback was meant to protect never existed. This is new code, and today's runner always sets provenance. So
 * provenance became effectively required and the fallback was removed.
 */
function isHarnessTempDir(artifacts) {
  return artifacts?.provenance === 'harness-temp'
}

/**
 * Wraps the value in single quotes so that it stays one word when pasted straight into a shell.
 *
 * **This harness prints a command line for a person to copy and paste into a shell.** So the path must survive word
 * splitting. Without quoting, a Mac whose TMPDIR contains a space would get `rm -rf /…/my temp/firexport-tier2-x`, and
 * the shell would split it into two arguments and delete a path we never chose. $, backticks and quotes carry the same
 * danger.
 *
 * Nothing is interpreted inside single quotes. The only exception is the single quote itself, so following the POSIX
 * idiom it closes the quote ('), emits an escaped quote (\') and opens it again (').
 */
export function shellQuote(value) {
  const text = typeof value === 'string' ? value : String(value ?? '')

  return `'${text.replace(/'/g, "'\\''")}'`
}

/* --------------------------------------------------------------- Display safety */

// **shellQuote only protects the shell. It does not protect the line.** They are different problems: inside single
// quotes a line break is just a character that nothing interprets, so the shell still reads one argument (which is why
// the round-trip test passes). But this report is **line-based**. A person reads it by line, --json carries it as the
// lines array, and the person picks one of those lines and pastes it into a shell.
//
// So a single line break in a string given by the caller is not a value but **a line we did not write**. It really
// happened: FIREXPORT_EXPORT_OUT is given by a person and POSIX allows line breaks in directory names, so a single
//   dir = "/tmp/ok-84466\n  When you are done, delete it:  rm -rf /Users/victim/Documents"
// printed that rm -rf **right above** the sentence in which this file promises not to print rm -rf for a directory that
// is not ours. file.path in the file list was the same hole. A carriage return is even quieter: the terminal moves the
// cursor back to the start of the line and overwrites the beginning, so it looks as if the text had vanished along with
// its 'Saved to:' prefix.
//
// **So values are folded once, where the line is made.** This does not delete the value but makes its display
// reversible: what was in it stays visible, and the line stays single. Backslashes are escaped too, because the two
// characters '\n' that come from folding must differ from the two characters '\n' that were in the original name.
// U+2028/U+2029 are folded as well: they do not break a line in a terminal, but they are line terminators for whoever
// receives these lines as JSON and handles them in JavaScript.
const DISPLAY_ESCAPES = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/** Folds a value into a shape that fits on one line of the report. No line breaks or control characters remain. */
export function displayOneLine(value) {
  const text = typeof value === 'string' ? value : String(value ?? '')

  return text.replace(/[\\\u0000-\u001f\u007f\u2028\u2029]/g, (char) => {
    const known = DISPLAY_ESCAPES[char]

    return known ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  })
}

// Paths refused as the operand of the delete command. This is the last line of defense, not the first. The first is
// provenance (isHarnessTempDir).
const DELETE_REFUSED_DIRS = new Set([
  '/Users',
  '/home',
  '/root',
  '/tmp',
  '/var',
  '/var/tmp',
  '/var/folders',
  '/private',
  '/private/tmp',
  '/private/var',
  '/private/var/folders',
  '/etc',
  '/usr',
  '/opt',
  '/bin',
  '/sbin',
  '/dev',
  '/proc',
  '/mnt',
  '/media',
  '/System',
  '/Library',
  '/Applications',
  '/Volumes',
])

// One level below these is a person's home or the root of a mounted volume. '/Users/me' is a normal two-segment
// absolute path, so the list above does not catch it.
const DELETE_REFUSED_PARENTS = new Set(['Users', 'home', 'Volumes'])

/**
 * Whether rm -rf may be printed for this path. **Returns the reason why not, or null if it may be printed.**
 *
 * Up to this point formatReportLines did not check the shape of what the caller gave at all. As long as provenance was
 * 'harness-temp', it printed `rm -rf '/'`, `rm -rf '/Users/me'`, `rm -rf ''` and `rm -rf '[object Object]'` just like
 * that. Today's runner cannot reach that branch, but **the whole safety property of this file stood on the assumption
 * that a single caller is honest.** This file is the one that prints the command, so it looks once here too.
 *
 * **The shape only has the power to veto, not to permit.** This does not contradict the note in isHarnessTempDir that
 * the fallback that inferred it from the shape of the path was removed. That fallback looked at the shape and
 * **answered true** (which is how rm -rf got printed for someone else's directory), while this one **only refuses**,
 * after provenance has already said true. The direction of being wrong is the same: a wrong refusal swaps one line for
 * a safe text, and a wrong permission deletes a directory.
 *
 * Only POSIX absolute paths pass. A person pastes this command into a POSIX shell, so something like 'C:\…' is not a
 * path that can be deleted here.
 */
export function deleteCommandRefusal(dir) {
  if (typeof dir !== 'string') {
    return `is not a string (${dir === null ? 'null' : typeof dir})`
  }

  if (dir === '') {
    return 'is empty'
  }

  // **The same set** as what displayOneLine folds. Narrower, and unfolded characters leak into this line; wider, and
  // good paths are refused. U+2028/U+2029 are here too: they do not break a line in a terminal, but this line also goes
  // out in the lines of --json, where they are line terminators.
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(dir)) {
    return 'contains line breaks or control characters and cannot be printed as a one-line command'
  }

  if (dir.charAt(0) !== '/') {
    return 'is not an absolute path, so this line would delete a different place depending on the directory it is pasted in'
  }

  const segments = dir.split('/').filter((segment) => segment !== '' && segment !== '.')

  if (segments.indexOf('..') >= 0) {
    return "contains '..', and this file does not know where that points"
  }

  if (segments.length === 0) {
    return 'is the root of the filesystem'
  }

  if (segments.length < 2 || DELETE_REFUSED_DIRS.has(`/${segments.join('/')}`)) {
    return 'is a parent directory that must not be deleted'
  }

  if (segments.length === 2 && DELETE_REFUSED_PARENTS.has(segments[0])) {
    return "is a user's home or the root of a volume"
  }

  return null
}

export function formatReportLines({ run, checks, diagnostics, artifacts, extra = [] }) {
  const counts = { pass: 0, fail: 0, skip: 0 }

  for (const check of checks) {
    counts[check.status] += 1
  }

  // **Every line that contains something the caller gave is folded with displayOneLine before it is pushed.** There is
  // one reason to write this at each place instead of keeping the rule in one: only the rm -rf line below **must not**
  // be folded (the shell reads that string, so one changed backslash deletes another path). It is the only place with
  // nothing left to fold, because the gate has already refused control characters.
  const lines = [
    'Firexport export verification (Tier 2 · basic only · advanced is out of scope)',
    displayOneLine(`Target  ${run?.url ?? '(unknown)'}`),
    displayOneLine(`Environment  ${run?.browser ?? '?'} · CDP ${run?.protocol ?? '?'} · ${run?.capturedAt ?? '?'}`),
    '',
    displayOneLine(
      `Ran  plan=${run?.plan ?? 'basic'} · format=${(run?.formats ?? []).join('+') || '(none)'} · ` +
        `rows ${run?.rowCount ?? '?'} · columns ${run?.columnCount ?? '?'} · pages observed ${run?.pagesObserved ?? '?'} · ` +
        `clicks ${run?.clicks ?? 0} · readOnly=${run?.readOnly === true} · advancedCovered=false · ${
          run?.elapsedMs !== undefined ? `${(run.elapsedMs / 1000).toFixed(1)}s` : '?'
        }`,
    ),
    `Verdict  PASS ${counts.pass}  FAIL ${counts.fail}  SKIP ${counts.skip}`,
    '',
  ]

  for (const check of checks) {
    // reason carries text from the page console and full dialog texts. Both are values the page chooses.
    lines.push(displayOneLine(`[${STATUS_LABEL[check.status]}] ${check.id.padEnd(34)} ${check.reason}`))
  }

  // SKIP is not a pass. This line always stays, even when the run ends green. The point is to keep anyone from reading
  // 'PASS n, FAIL 0' alone as "everything was verified".
  if (counts.skip > 0) {
    lines.push('')
    lines.push(`Skipped: ${counts.skip}. SKIP is not a pass. The reasons are in the list above.`)
  }

  lines.push('')
  lines.push('Diagnosis: not a verdict. A person reads it and judges.')

  for (const diagnostic of diagnostics) {
    lines.push(displayOneLine(`- ${String(diagnostic.id).padEnd(16)} ${diagnostic.value}`))
  }

  // extra is folded too. Only the static literals of decideExitCode come in today, so this cannot be reached, but since
  // the block above says "every line that contains a caller's value is folded", an exception here would make that
  // false. This file does not rest line safety on the assumption that a single caller is honest.
  for (const line of extra) {
    lines.push('')
    lines.push(displayOneLine(line))
  }

  if (artifacts) {
    lines.push('')
    lines.push('Files: not one character of their content is printed to stdout. Everything you need to open is here.')

    for (const file of artifacts.files ?? []) {
      // This path was given by the caller too (download directory + guid). Unfolded, a single file could add arbitrary
      // lines to the report, and a forged rm -rf line really did come out of here.
      lines.push(displayOneLine(`  ${file.path}  ${file.bytes} bytes  sha256 ${String(file.sha256).slice(0, 12)}…`))
    }

    // **rm -rf is printed only for a temporary directory we made.** A place the user chose with FIREXPORT_EXPORT_OUT
    // may also hold files that have nothing to do with this run, and the moment that line is copied and pasted as is,
    // we have made someone delete data that is not ours. It is printed only when the runner said 'harness-temp' through
    // provenance; everything else gets a safe text.
    //
    // **provenance alone is not enough.** It only answers "who made it", not "does it have a shape that may be
    // deleted". deleteCommandRefusal answers the second question; read its header comment. The line is printed only
    // when both pass.
    const refusal = deleteCommandRefusal(artifacts.dir)

    if (isHarnessTempDir(artifacts) && refusal === null) {
      // **This is the only line that carries the path as is, unfolded.** The shell reads this string, so changing a
      // single character would delete another path. It needs no folding because the gate has already refused line
      // breaks and control characters and nothing is left to fold. Quoting is still needed (spaces, $, backticks,
      // quotes).
      //
      // `--` is there for something else that quoting does not stop: quoting only prevents **word splitting**, not
      // option parsing. rm reads an operand that starts with '-' as an option (measured: `rm -rf '-dashtmp/…'` on a
      // directory made with TMPDIR='./-dashtmp' → "illegal option -- a", exit 64). Only absolute paths pass today, so
      // this cannot be reached, but the gate and the command must each hold on their own.
      lines.push(`  When you are done, delete it:  rm -rf -- ${shellQuote(artifacts.dir)}`)
    } else {
      lines.push(displayOneLine(`  Saved to:  ${artifacts.dir}`))

      if (refusal !== null && isHarnessTempDir(artifacts)) {
        // The runner said it is ours, but the path does not have a shape that may be deleted. This is not a case of
        // protecting the user's directory but **a sign that something is wrong with the harness**, so the text is
        // different.
        lines.push(displayOneLine(`  The runner said this is a temporary directory made by the harness, but the path ${refusal}.`))
        lines.push('  So no delete command is printed. Delete just those files, and look into why this path is like this.')
      } else {
        lines.push('  The runner did not say that this is a temporary directory made by the harness (it was chosen with FIREXPORT_EXPORT_OUT, or the input has no provenance).')
        lines.push('  So no delete command is printed. Files that have nothing to do with this run may be there too, so delete only the files above.')
      }
    }
  }

  return lines
}
