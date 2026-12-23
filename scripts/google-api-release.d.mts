// Type declarations for google-api-release.mjs. They are written by hand for the same reason as in the header comment
// of console-cdp.d.mts (allowJs is off, so without declarations the import in wxt.config.ts fails with TS7016).

/** Which builds this path ships in: `off` (none), `dev` (dev builds only), `all` (every build). */
export type GoogleApiRelease = 'off' | 'dev' | 'all'

/**
 * The current value. `all` since 2026-10-21 (1.4.14). It was `off` from 2026-10-14 to 10-20, and on 2026-10-20, when
 * verification of the Google OAuth app finished, it was turned on again in dev builds (`dev`).
 */
export declare const GOOGLE_API_RELEASE: GoogleApiRelease

/**
 * Whether a build in this mode (`development` | `production`) has this path. `release` is for tests and defaults to
 * `GOOGLE_API_RELEASE`.
 */
export declare function hasGoogleApiInBuild(mode: string, release?: GoogleApiRelease): boolean
