// Type declarations for scripts/seed-registry.mjs. `allowJs` is off, so without this file test/seed.registry.test.ts
// fails with TS7016.

export interface SeedItem {
  /** A fixed ID that we decide. It starts with the service's mark, which is the boundary of `--drop`. */
  id: string
  /**
   * Firestore document fields (a map of REST Values). Only that service has them. An index's field list is not here but
   * in `index.fields`.
   */
  fields?: Record<string, unknown>
  /** The Data Connect table name. Only that service has it. */
  table?: string
  [k: string]: unknown
}

export interface SeedPlan {
  groups: { name: string; why: string; count?: number }[]
  items: SeedItem[]
}

export interface SeedContext {
  projectId: string
  /**
   * The Firestore database id. Without `--database` it is `(default)`. Only services with `supportsDatabase` look at
   * it.
   */
  database?: string
  token: string
  log: (msg: string) => void
  /** true with `--emulator`. `api` in seed-http.mjs switches the address to the local emulator. */
  emulator?: boolean
  [k: string]: unknown
}

export interface SeedService {
  name: string
  why: string
  requires: string[]
  /**
   * (optional) If true, it runs only when named explicitly. It is left out of the list of `pnpm seed` and
   * `pnpm seed:drop` without arguments.
   */
  optIn?: boolean
  /** (optional) If true, `--database` can seed it into a named database (the three Firestore services). */
  supportsDatabase?: boolean
  /** (optional) If false, it does not run with `--emulator`: the emulator has the host but not that API. */
  emulator?: boolean
  consoleUrl: (projectId: string, database?: string) => string
  plan: (ctx: { projectId: string; database?: string }) => SeedPlan
  apply: (ctx: SeedContext, items: SeedItem[]) => Promise<{ created: number }>
  drop: (ctx: SeedContext, items: SeedItem[]) => Promise<{ deleted: number }>
  verify?: (ctx: SeedContext, items: SeedItem[]) => Promise<{ checked: number; found: number }>
}

export declare const SERVICES: SeedService[]
/** What runs when `pnpm seed` is called without arguments. optIn services are left out. */
export declare const DEFAULT_SERVICES: SeedService[]
export declare const MARKERS: Record<string, string>
export declare function serviceByName(name: string): SeedService | undefined
/**
 * Whether it runs with `--emulator`. Every host it needs must be in the emulator, and it must not have
 * `emulator: false`.
 */
export declare function runsOnEmulator(service: SeedService): boolean
