// Type declarations for console-contract.mjs. They are written by hand for the same reason as in the header comment of
// console-probe.d.mts.

export declare const EXIT: {
  OK: 0
  DRIFT: 1
  CANNOT_CHECK: 2
  MISUSE: 3
}

/**
 * The classification array of Tier 1. **Exported so that a test can compare it with the list of codes taken from the
 * source.** Runtime code only uses exitCodeForErrorCode.
 */
export declare const ENVIRONMENT_ERROR_CODES: readonly string[]

export declare function exitCodeForErrorCode(code: string): 0 | 1 | 2 | 3

/** The screens that Tier 1 captures. Each surface has its own baseline file. */
export type SnapshotSurface = 'firestore' | 'auth'

export declare const SNAPSHOT_SURFACES: {
  [surface in SnapshotSurface]: { baselineFile: string; checkCommand: string; snapshotCommand: string }
}

/** Does not throw. A refusal is `ok: false` with a human-readable `reason`, which the runner turns into BAD_ARGS. */
export declare function parseSnapshotArgs(argv: string[]):
  | { ok: true; options: { write: boolean; json: boolean; surface: SnapshotSurface }; reason: null }
  | { ok: false; options: null; reason: string }

export declare function extractCssVarNames(scssText: string): {
  /** Names that are not declared in this file. Their definitions are inherited from the host page. */
  hostOwned: string[]
  /** Names that are read without a fallback at least once. If one of these is renamed, the value becomes invalid. */
  hardDependencies: string[]
  /** Names that this file declares itself (owned by the extension). */
  declared: string[]
  /** The **number of** var(...) references. Not the same as the number of names. */
  referenceCount: number
}

export declare function rollupCssVarFamilies(names: string[]): { [family: string]: number }

export declare function redactUrl(raw: string): string

export declare function flattenContracts(value: unknown, prefix?: string): { [key: string]: any }

export type ContractDiff = {
  added: Array<{ key: string; observed: any }>
  removed: Array<{ key: string; baseline: any }>
  changed: Array<{ key: string; baseline: any; observed: any; addedItems?: any[]; removedItems?: any[] }>
  hasDrift: boolean
}

export declare function diffContracts(baselineContracts: unknown, observedContracts: unknown): ContractDiff

export declare function formatDiffLines(diff: ContractDiff): string[]

/** Without `surface` it is firestore (as before). The language hint is only added for firestore. */
export declare function diagnoseHints(contracts: any, surface?: SnapshotSurface): string[]

/**
 * The document to write to the baseline file. observed and environment.capturedAt are left out (they are noise, not
 * contract).
 */
export declare function toBaselineDocument(snapshot: { contracts?: any; environment?: any; observed?: any }): {
  environment: { [key: string]: any }
  contracts: any
}

export declare function isUninitializedBaseline(baseline: unknown): boolean

export declare function decideReport(input: {
  snapshot: { contracts: any; observed?: any; environment?: any }
  baseline: unknown
  write: boolean
  hardDependencies?: string[]
  baselinePath?: string
  /** The commands and hints in the messages follow this. firestore if it is not passed. */
  surface?: SnapshotSurface
}): {
  code: 0 | 1 | 2 | 3
  /** The caller writes the file only when this is true. This function itself writes nothing. */
  writeBaseline: boolean
  lines: string[]
}

export declare function findEmptyContractKeys(contracts: unknown): string[]
