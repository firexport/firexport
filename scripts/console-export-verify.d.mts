// Type declarations for console-export-verify.mjs. They are written by hand for the same reason as in the header
// comment of console-probe.d.mts.
//
// The leaves are left loose as any. .mjs is not type-checked, so a precise declaration would be an unverified claim,
// not a verified fact. The values are asserted at runtime by test/console.export.test.ts.

export declare const EXIT: {
  OK: 0
  DRIFT: 1
  CANNOT_CHECK: 2
  MISUSE: 3
}

export declare const DEFAULT_HARD_TIMEOUT_MS: number

/**
 * Validates FIREXPORT_EXPORT_TIMEOUT_MS. **Does not throw**: HarnessError belongs to the transport, and this module
 * does not import it. Turning ok=false into BAD_ARGS is the runner's job.
 */
export declare function parseTimeoutMs(
  raw: string | undefined | null,
): { ok: true; value: number; reason: null } | { ok: false; value: null; reason: string }

export declare function exitCodeForExportErrorCode(code: string): 0 | 1 | 2 | 3

/**
 * The two classification arrays. **Exported so that a test can compare them, in both directions, with the
 * `new HarnessError('CODE'` list taken from the source.** Runtime code only uses exitCodeForExportErrorCode. There
 * really were five names that were in here but that nothing threw (ghost codes).
 */
export declare const EXPORT_ENVIRONMENT_ERROR_CODES: readonly string[]
export declare const EXPORT_FAILURE_ERROR_CODES: readonly string[]

/**
 * The single-quote shell quoting used by the `rm -rf` line of the report. The command is meant to be copied and pasted
 * into a shell, so it must stay one argument even with spaces, $, backticks, quotes or line breaks in it.
 *
 * **That it stays one argument even with a line break is still true, but it has nothing to do with line safety.**
 * Inside single quotes a line break is just an uninterpreted character, so the shell reads one argument, and that is
 * why the round-trip test passes. But this report is **line-based**: a single line break puts a line we did not write
 * into the report. That is prevented not by shellQuote but by displayOneLine (display) and deleteCommandRefusal (not
 * printing that line at all). **Do not add line handling back here.**
 */
export declare function shellQuote(value: unknown): string

/**
 * Folds a value into a shape that fits on one line of the report. Backslash, U+0000–U+001F, U+007F, U+2028 and U+2029
 * become reversible escapes (`\n`, `\r`, `\t`, `\uXXXX`). **It does not delete anything**: what was in there stays
 * visible, and only the line stays single.
 *
 * formatReportLines folds every line that contains a caller's string with this before pushing it. The only exception is
 * the `rm -rf` line, where the deleteCommandRefusal gate has already refused anything that would need folding, so there
 * is nothing to fold.
 */
export declare function displayOneLine(value: unknown): string

/**
 * Whether `rm -rf` may be printed for this path. **Returns the reason why not (a short phrase), or null if it may be
 * printed.** The shape only has the power to veto, not to permit: the first answer to whether to print is always
 * `artifacts.provenance === 'harness-temp'`, and this only refuses once more after that.
 */
export declare function deleteCommandRefusal(dir: unknown): string | null

export declare function classifyDialog(
  message: unknown,
): 'no-data' | 'export-failed' | 'row-warning' | 'license-activated' | 'unknown'

export declare function parseRowWarning(message: unknown): { exported: number; expected: number } | null

export declare function maskDialogMessage(message: unknown): string

export declare function maskLabelShape(label: unknown): string | null

export declare function parseExportFilename(
  name: unknown,
): { plan: string; unix: number; ext: 'csv' | 'json' } | null

export declare function hasUtf8Bom(bytes: ArrayLike<number> | null | undefined): boolean

export declare function decodeExportBytes(bytes: ArrayLike<number> | null | undefined): string

export declare function parseCsv(text: string): { rows: string[][]; unterminatedQuote: boolean }

/**
 * Reimplements as is entitiesToCsv of util.ts (the shape with the options off). The columns are the union of the keys
 * of all rows (2026-09-23).
 */
export declare function deriveCsvFromEntities(entities: Array<{ [key: string]: any }>): string

/** Reads an exported JSON file. Integer literals above 2^53 keep their original text (`JSON.rawJSON`). */
export declare function parseExportJson(text: string): any

export declare function isOrderPreservingSubsequence(
  candidate: string[],
  source: string[],
): { ok: boolean; firstDivergentIndex: number }

export type ExportCheck = {
  id: string
  status: 'pass' | 'fail' | 'skip'
  reason: string
}

export type ExportDiagnostic = { id: string; value: string }

export declare function verifyExport(input: { [key: string]: any }): {
  exitCode: 0 | 1 | 2 | 3
  checks: ExportCheck[]
  /** Not a verdict. The array is separate so that no consumer ever promotes it to a fail. */
  diagnostics: ExportDiagnostic[]
  lines: string[]
}

export declare function decideExitCode(input: {
  checks: ExportCheck[]
  run?: { readOnly?: boolean; clicks?: number }
}): { code: 0 | 1 | 2 | 3; lines: string[] }

export declare function formatReportLines(input: {
  run?: { [key: string]: any }
  checks: ExportCheck[]
  diagnostics: ExportDiagnostic[]
  artifacts?: {
    dir: string
    /**
     * The fork that the runner reports. **Required.** Whether to print rm -rf hangs on this alone, and the
     * implementation treats everything but the literal 'harness-temp' as "not ours". So leaving it out must be a type
     * error. makeDownloadDir of the runner sets it on both branches.
     *
     * At runtime, unknown strings, a missing value and null are accepted too and all treated as "not ours". The type
     * only declares the runner's two branches.
     */
    provenance: 'harness-temp' | 'user-supplied'
    files: Array<{ path: string; bytes: number; sha256: string }>
  } | null
  extra?: string[]
}): string[]
