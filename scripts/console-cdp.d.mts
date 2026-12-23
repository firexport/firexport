// Type declarations for console-cdp.mjs. They are written by hand for the same reason as in the header comment of
// console-probe.d.mts (allowJs is off, so without declarations an import from .test.ts fails with TS7016).
//
// These declarations are **not a claim that the transport is correct.** .mjs is not type-checked, so the shapes written
// here are expectations copied by hand, not verified facts. The WebSocket half cannot be proven without a browser.

export declare class HarnessError extends Error {
  constructor(code: string, message: string, cause?: unknown)
  code: string
}

/** The port that `pnpm dev` opens. The default of requireEnv and the reference point of launchCommand. */
export declare const DEFAULT_CDP_PORT: number

/** The dev command to show in messages. The environment variable is left out for the default port. */
export declare function launchCommand(port: number): string

export declare function devtoolsHttp(port: number, path: string): Promise<any>

export declare function readVersion(port: number): Promise<{
  browser: string
  protocol: string | null
  /** The address of the browser-level session. Tier 1 does not read it. Tier 2 sends Browser.* here. */
  webSocketDebuggerUrl: string | null
}>

/** **The same condition** as the mount gate of checkAndRender.tsx (down to the fact that it only uses includes). */
export declare function passesMountGate(rawUrl: string): boolean

/** `wantedUrl` is optional. Without it the messages become generic, and several tabs cannot be told apart. */
export declare function pickConsoleTarget(
  port: number,
  wantedUrl: string | null,
): Promise<{ target: { url: string; webSocketDebuggerUrl?: string }; warnings: string[] }>

export declare function safePathname(raw: string): string | null

export type CdpSession = {
  send(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<any>
  close(): void
}

export declare function attach(
  webSocketDebuggerUrl: string,
  options?: {
    connectTimeoutMs?: number
    commandTimeoutMs?: number
    /**
     * Receives messages without an id (= CDP events) as they are. If it is not passed, the behavior is identical to
     * Tier 1.
     */
    onEvent?: (method: string, params: any) => void
  },
): Promise<CdpSession>

export declare function evaluateInPage(
  cdp: CdpSession,
  fn: (...args: any[]) => any,
  arg?: unknown,
  options?: { timeoutMs?: number; userGesture?: boolean },
): Promise<any>

export declare function waitForDataView(cdp: CdpSession): Promise<{
  url: string
  onLine: boolean
  title: boolean
  table: boolean
  rows: number
  rangeLabel: boolean
}>

/** The rule that checks FIREXPORT_CONSOLE_URL. When `accepts` refuses, `rejection` is the text of BAD_ENV. */
export type ConsoleUrlRule = {
  accepts: (rawUrl: string) => boolean
  rejection: string
}

/** If it is not passed, the check is the query builder's mount gate (passesMountGate), as before. */
export declare function requireEnv(options?: { urlRule?: ConsoleUrlRule }): { port: number; consoleUrl: string | null }

/* The Authentication > Users surface (2026-09-30, `pnpm console:check --surface auth`). */

/** The same condition as isAuthUsersPage in auth/checkAndRender.tsx. */
export declare function passesAuthUsersGate(rawUrl: string): boolean

export declare const AUTH_USERS_URL_RULE: ConsoleUrlRule

/** With several tabs, picks first the one whose whole address equals `wantedUrl`, then one with the same path. */
export declare function pickAuthUsersTarget(
  port: number,
  wantedUrl: string | null,
): Promise<{ target: { url: string; webSocketDebuggerUrl?: string }; warnings: string[] }>

export declare function waitForAuthUsersView(cdp: CdpSession): Promise<{
  url: string
  onLine: boolean
  rows: number
  rangeLabel: boolean
  rangeLabelHasTotal: boolean
  anchor: boolean
  host: boolean
}>

export declare function writeStdout(text: string): void

/** Progress messages go to stderr. The stdout of --json must be a single JSON document. */
export declare function writeStderr(text: string): void
