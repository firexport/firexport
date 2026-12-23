// Type declarations for dev-extension.mjs. They are written by hand for the same reason as in the header comment of
// console-cdp.d.mts (allowJs is off, so without a declaration, importing it from a .test.ts dies with TS7016). An .mjs
// is not type-checked, so the shapes here are expectations copied by hand.

export type DevExtensionState = {
  /** The ID of the extension loaded from that path. null if there is none. */
  extensionId: string | null
  enabled: boolean
  /** The number of content scripts registered in that extension's service worker. 0 without a worker. */
  registeredContentScripts: number
  worker?: boolean
}

export type DevExtensionCdp = {
  isBrowserUp(): Promise<boolean>
  inspect(extensionDir: string): Promise<DevExtensionState>
  loadUnpacked(extensionDir: string): Promise<void>
}

export type DevExtensionResult =
  | { outcome: 'ok'; state: DevExtensionState }
  | { outcome: 'loaded' | 'reloaded'; before: DevExtensionState | null; state: DevExtensionState }
  | { outcome: 'still_broken'; before: DevExtensionState | null; state: DevExtensionState | null }
  | { outcome: 'no_browser' | 'stopped' }
  | { outcome: 'error'; error: unknown }

/**
 * Checks the extension, and if it is still not healthy after being given time, loads it again with
 * `Extensions.loadUnpacked`. Does not throw.
 */
export declare function ensureDevExtension(options: {
  port: number
  extensionDir: string
  isAlive?: () => boolean
  cdp?: DevExtensionCdp
  browserTimeoutMs?: number
  settleMs?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}): Promise<DevExtensionResult>

/* Opens the window of the development browser in the background (2026-12-15). */

export type DevWindowCdp = {
  /** Identifies the running browser instance (the browser's WebSocket URL). It differs for every run. */
  browserId(): Promise<string>
  inspect(extensionDir: string): Promise<DevExtensionState>
  /** Is there any page other than chrome://extensions? */
  hasPage(): Promise<boolean>
  /** Opens a new window in the background (`newWindow` + `background` of `Target.createTarget`). */
  openBackgroundWindow(url: string): Promise<void>
}

/**
 * Every time the browser starts anew, waits until the extension is healthy (up to settleMs), then opens a window in the
 * background if there is no page. Does not throw.
 */
export declare function keepDevWindow(options: {
  port: number
  extensionDir: string
  url: string
  isAlive?: () => boolean
  cdp?: DevWindowCdp
  settleMs?: number
  intervalMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  onOpen?: () => void
  onError?: (error: unknown) => void
}): { done: Promise<void> }

/** The extension is loaded and enabled, and at least one content script is registered. */
export declare function isHealthy(state: DevExtensionState | null | undefined): boolean

/** One line (or a few) to show a person. null for `stopped`. */
export declare function describeDevExtension(result: DevExtensionResult, extensionDir: string): string | null

/* Whether the running service worker is the build on disk (2026-10-08). */

export type DevWorkerState = {
  extensionId: string | null
  /** Is that extension enabled (enabled of `Extensions.getExtensions`)? false without the extension. */
  enabled: boolean
  /** The URL of the running service worker (`chrome-extension://<id>/background.js`). null without a worker. */
  workerUrl: string | null
  /** The sha256 of the running worker's source. null if it could not be read. */
  running: string | null
  /** The sha256 of the same file on disk. null if the worker's source could not be read. */
  built: string | null
}

/**
 * How it was reloaded: runtime.reload() inside the worker if there is one, Extensions.loadUnpacked if it is gone by
 * then.
 */
export type DevWorkerReloadVia = 'runtime.reload' | 'loadUnpacked'

/**
 * What was seen and done on chrome://extensions when reviving a disabled extension (2026-12-04). What could not be read
 * is null.
 */
export type DevWorkerRevive = {
  developerModeBefore: boolean | null
  developerModeAfter: boolean | null
  /**
   * The names that are true in disableReasons of `developerPrivate.getExtensionInfo` (for example
   * `unsupportedDeveloperExtension`).
   */
  disableReasons: string[] | null
}

/** What to do next: reload when it is an old build, revive when the extension is disabled and so has no worker. */
export type DevWorkerStep = 'reload' | 'revive'

export type DevWorkerCdp = {
  readWorker(
    extensionDir: string,
  ): Promise<{ extensionId: string | null; enabled: boolean; workerUrl: string | null; source: string | null }>
  reloadExtension(extensionDir: string): Promise<DevWorkerReloadVia>
  /**
   * Turns developer mode on if it is off (in a background chrome://extensions tab) and loads the extension again with
   * Extensions.loadUnpacked.
   */
  reviveExtension(extensionDir: string): Promise<DevWorkerRevive>
}

export type DevWorkerResult =
  | { outcome: 'fresh'; state: DevWorkerState }
  | {
      outcome: 'refreshed'
      before: DevWorkerState
      state: DevWorkerState
      via: DevWorkerReloadVia
      /** Reloading disabled the extension, so it was revived. */
      revived?: DevWorkerRevive
    }
  | { outcome: 'revived'; before: DevWorkerState; state: DevWorkerState; revived: DevWorkerRevive }
  | {
      outcome: 'still_stale'
      before: DevWorkerState
      state: DevWorkerState | null
      /** Absent when it was only revived, not reloaded. */
      via?: DevWorkerReloadVia
      revived?: DevWorkerRevive
    }
  | { outcome: 'unverified'; state: DevWorkerState | null; error: unknown }
  | { outcome: 'stopped' }
  | { outcome: 'error'; error: unknown }

type FreshWorkerOptions = {
  port?: number
  extensionDir: string
  isAlive?: () => boolean
  cdp?: DevWorkerCdp
  /** Reads the same file on disk by the URL of the running worker. By default it reads under extensionDir. */
  readBuilt?: (workerUrl: string) => string
  settleMs?: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Compares the source of the running worker with the file on disk character by character, and reloads once if they
 * still differ after being given time to match. If the extension is disabled and so has no worker, turns developer mode
 * on and revives it once. Does not throw.
 */
export declare function ensureFreshWorker(options: FreshWorkerOptions): Promise<DevWorkerResult>

/** The worker's source was read and equals the file on disk. */
export declare function isFresh(state: DevWorkerState | null | undefined): boolean

/**
 * What to do next when they still differ after being given time to match. Each step happens only once, and there is no
 * reload after a revive. null if there is nothing to do.
 */
export declare function planWorkerStep(
  state: DevWorkerState | null | undefined,
  taken?: readonly DevWorkerStep[],
): DevWorkerStep | null

/** One line to show a person. null when they match on a `rebuild`, and for `stopped`. */
export declare function describeFreshWorker(
  result: DevWorkerResult,
  options?: { trigger?: 'start' | 'rebuild'; settleMs?: number },
): string | null

/** Runs ensureFreshWorker once after launch and then every time background.js is rebuilt, one after another. */
export declare function watchDevWorker(
  options: FreshWorkerOptions & {
    say: (line: string) => void
    /**
     * Calls onChange when the file changes, and returns a function that stops watching. The default is fs.watchFile.
     */
    watch?: (file: string, onChange: () => Promise<void> | undefined) => () => void
  },
): { done: Promise<void>; stop: () => void }
