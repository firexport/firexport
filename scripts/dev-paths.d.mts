// Type declarations for dev-paths.mjs. They are written by hand for the same reason as in the header comment of
// console-cdp.d.mts (allowJs is off, so without a declaration, importing it from web-ext.config.ts dies with TS7016).

/** The absolute path of the repository root. */
export declare const ROOT: string

/**
 * The Chrome user-data-dir (`<main checkout>/.dev-profile`, the one of the main checkout even in a worktree). It is in
 * .gitignore.
 */
export declare const PROFILE_ROOT: string

/** Where downloads of the development browser land (`<PROFILE_ROOT>/downloads`). */
export declare const DOWNLOADS: string

/** The port that `pnpm dev` opens. It is a string: it goes into the Chrome flag as it is. */
export declare const DEFAULT_CDP_PORT: string

/**
 * The port of the WXT dev server. It is fixed (`strictPort` in wxt.config.ts): if it changed, then on a day when a
 * service worker from the last run is running, that worker would connect to the old port.
 */
export declare const DEV_SERVER_PORT: number

/** Where `pnpm dev` puts the extension (`<root>/.output/chrome-mv3-dev`). web-ext loads this path. */
export declare const DEV_EXTENSION_DIR: string

/** The first page the development browser opens (the Firebase console). */
export declare const DEV_START_URL: string

/**
 * The name of the environment variable that says dev.mjs opens the window in the background. When it is set,
 * web-ext.config.ts launches Chrome with `--no-startup-window`.
 */
export declare const BACKGROUND_WINDOW_ENV: string

/**
 * Returns the main checkout if root is a linked worktree of it, and root itself otherwise. It does not call git but
 * reads `.git`.
 */
export declare function mainCheckout(root: string): string

/**
 * Decides which CDP port to open: the default if there is no value, `null` for `off`/`0`.
 *
 * @throws if the value is neither a number nor `off`. It does not silently fall back to the default.
 */
export declare function resolveCdpPort(raw: string | undefined): string | null
