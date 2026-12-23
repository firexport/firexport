// Type declarations for console-auth-probe.mjs. They are written by hand for the same reason as in the header comment
// of console-probe.d.mts (allowJs is off, so without declarations an import from .test.ts makes `pnpm compile` fail
// with TS7016).
//
// Only the group names are typed; the leaves stay any. .mjs is not type-checked, so a precise declaration would be a
// claim, not a verified fact.

export type AuthUsersContracts = {
  urlGate: any
  anchor: any
  mount: any
  table: any
  paginator: any
  rangeLabel: any
  extension: any
  accountsQuery: any
  cssVars: any
}

export type AuthUsersProbeResult = {
  /** Only stable values, compared with the baseline. No end-user values and no row counts. */
  contracts: AuthUsersContracts
  /** For diagnosis. Never compared. No end-user values or row counts here either. */
  observed: { [key: string]: any }
}

export declare function probeAuthUsersContract(cssVarNames: string[]): AuthUsersProbeResult
