// Type declarations for scripts/seed-http.mjs. `allowJs` is off, so without this file test/seed.emulator.test.ts fails
// with TS7016.

import type { SeedContext } from './seed-registry.mjs'

export declare class SeedError extends Error {
  code: string
  detail?: string
  constructor(code: string, message: string, detail?: string)
}

/**
 * Google host → the local address that accepts the same REST, and the screen name in the Emulator UI. The ports must
 * match firebase.json.
 */
export declare const EMULATOR_HOSTS: Record<string, { origin: string; ui: string }>
export declare const EMULATOR_PROJECT: string
export declare const EMULATOR_TOKEN: string
export declare const EMULATOR_UI: string

/**
 * Turns a Google API address into an emulator address. Throws `NOT_PROVISIONED` for a host that is not in the table.
 */
export declare function emulatorUrl(url: string): string

export declare function getAccessToken(): string
export declare function redact(s: string): string
export declare function redactUrl(url: string): string

export declare function api(
  ctx: Pick<SeedContext, 'projectId' | 'token' | 'emulator'>,
  url: string,
  opts?: { method?: string; body?: unknown; headers?: Record<string, string>; expect?: 'json' | 'text' },
): Promise<any>

export declare function chunk<T>(list: T[], n: number): T[][]
