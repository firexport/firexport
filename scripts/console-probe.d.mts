// Type declarations for console-probe.mjs.
//
// Why this file is written by hand: tsconfig does not turn on allowJs (measured: without the declarations
// `pnpm compile` fails with TS7016), so importing an .mjs from a .test.ts needs a matching declaration. We chose not to
// touch tsconfig.json or vitest.config.ts.
//
// Only the group names are typed; the leaves stay any. .mjs is not type-checked anyway, so a precise declaration would
// be an unverified claim, not a verified fact. The tests assert the values at runtime.

export type ConsoleContracts = {
  urlGate: any
  mount: any
  paginator: any
  table: any
  rangeLabel: any
  extension: any
  listen: any
  cssVars: any
  document: any
}

export type ConsoleProbeResult = {
  /** Only stable values, compared with the baseline. */
  contracts: ConsoleContracts
  /** For diagnosis. Never compared. */
  observed: { [key: string]: any }
}

export declare function probeConsoleContract(cssVarNames: string[]): ConsoleProbeResult
