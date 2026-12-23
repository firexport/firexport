// Type declarations for dev-advanced.mjs. They are written by hand for the same reason as in the header comment of
// console-cdp.d.mts (allowJs is off, so without a declaration, importing it from a .test.ts dies with TS7016).
//
// The shapes here are expectations copied by hand, not verified facts. All a test really imports is DEV_ADVANCED_KEY,
// and all that test asks is whether it equals the constant on the extension's side.

/** Has to be the same string as the `storage.local` key that the extension reads. */
export declare const DEV_ADVANCED_KEY: string

/** The key of the basic stub. The same contract as above. */
export declare const DEV_BASIC_KEY: string

export declare function parseArgs(argv: string[]): { action: 'status' | 'on' | 'basic' | 'off'; json: boolean }
