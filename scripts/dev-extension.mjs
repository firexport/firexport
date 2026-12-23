// Checks **whether the extension was really loaded** in the development browser that `pnpm dev` launched, and loads it
// again if not (2026-10-06).
//
// This file exists because of one symptom: **no extension UI at all in the console, and no error and no alert either.**
// It happened in two shapes on the same day.
//  1. **The extension is there but its service worker is code from the last run.** The manifest and the background.js
//     on disk were the new build, but the running worker tried to connect to the dev server on the old port
//     (`ws://localhost:3001`) and failed, so WXT could not register the content scripts
//     (`scripting.getRegisteredContentScripts()` was an empty array). Loading the extension again fixed it.
//  2. **The extension is not there at all.** web-ext finished `Extensions.loadUnpacked` without a warning, yet
//     `Extensions.getExtensions` was an empty array (it was the first run after Chrome had updated itself; whether that
//     was the cause is unknown, and it did not happen again in the next three runs). Calling the same command again
//     loaded it.
//
// In both cases the assumption that "web-ext loaded the new build on disk" was broken, and the fix is the same: **call
// `Extensions.loadUnpacked` once more** (it reads the extension again if it is there and loads it if not). So the
// verdict follows the symptom as well: it is healthy when the extension is loaded from that path and content scripts
// are registered in its service worker. Only when that still does not hold after ample time does this step in; in an
// ordinary run it does nothing.
//
// **A third shape appeared on 2026-10-08: the extension was loaded, but its service worker was an old build.** The
// background.js on disk had `var PASS_MS = passLengthMs("3")`, built with `WXT_DEV_PASS_MINUTES=3`, while the source of
// the running worker (CDP `Debugger.getScriptSource`) had `PASS_MS = 2592e5` (72 hours) from the build before it. The
// verdict above does not catch this: since the port was fixed, an old worker can connect to the dev server and register
// content scripts too, and then the UI shows up as usual, only the code is outdated and nothing signals it. Calling
// `chrome.runtime.reload()` in the worker fixed it. So apart from 'is it loaded', this also checks **'is the running
// worker the same as that file on disk, character by character'** (ensureFreshWorker): once after launch, and every
// time WXT rebuilds background.js (watchDevWorker). If they differ, it gives them time to match and only then reloads
// once.
//
// **On 2026-12-04 that reload disabled the extension.** In a profile with developer mode off, Chrome disables an
// unpacked extension reloaded with `runtime.reload()` as `unsupportedDeveloperExtension`. The one first loaded with
// `Extensions.loadUnpacked` comes up enabled, so nothing signals it until then. web-ext turns developer mode on in
// Preferences when it launches, but Chrome does not trust that value (see the header comment of reviveExtension). So
// when they did not come to match, there is no worker and the extension is disabled, this turns developer mode on and
// loads the extension again (planWorkerStep). Only once.
//
// This file **does not launch a browser.** It only attaches to the CDP port of the browser that dev.mjs launched (the
// same principle as the Tier 1/2 harnesses, with the same transport: console-cdp.mjs). With the CDP port closed
// (`FIREXPORT_DEV_CDP_PORT=off`) it is not called. Checking the extension creates no window: it attaches to the worker
// to read, and reloading is called inside the worker too. A tab is opened only to revive a disabled extension: a single
// chrome://extensions tab in the background, closed when done. The window is opened by keepDevWindow alone, and that
// happens in the background too (2026-12-15). The focus stays with the user.
//
// Biome does not cover this file (.mjs is outside files.includes). Keep the style by hand.

import { createHash } from 'node:crypto'
import { readFileSync, unwatchFile, watchFile } from 'node:fs'
import { join } from 'node:path'

import { attach, devtoolsHttp, evaluateInPage, readVersion } from './console-cdp.mjs'

/**
 * How long to wait for the browser (the CDP port) to come up. The first build is slow: WXT launches the browser only
 * after it has built everything.
 */
const BROWSER_TIMEOUT_MS = 120_000

/**
 * The time to become healthy. Normally the service worker connects to the dev server and the content scripts are
 * registered within 1 to 3 seconds of the browser starting (measured 2026-10-06). Only when this time has run out
 * without that does this step in: a short value would reload the extension for no reason in a good run.
 */
const SETTLE_MS = 12_000

const INTERVAL_MS = 500

/** How often to check whether the browser has started anew (keepDevWindow). It is a single /json/version request. */
const BROWSER_POLL_MS = 1_000

/**
 * How long to wait for one command of a worker session. With a healthy worker, attaching and reading the whole source
 * takes about 70ms (2026-10-08). When this attaches to **a worker that is going down** right after a reload, the
 * connection opens but neither `Debugger.enable` nor `Debugger.disable` answers. With the default of 15 seconds each it
 * spent 30 seconds and threw, and meanwhile the time to match ran out, so no reading was left to judge by (2026-12-04
 * in a temporary profile, nine times out of twenty-eight; it did not see the disabled extension and stopped with
 * `running ?`). So this cuts it short and reads again on the next turn.
 */
const WORKER_COMMAND_TIMEOUT_MS = 2_000

/**
 * How long to wait for the chrome://extensions tab opened to turn developer mode on. In a temporary profile, opening it
 * and turning the mode on took 0.9 seconds (2026-12-04).
 */
const EXTENSIONS_TAB_TIMEOUT_MS = 10_000

/**
 * The file to watch for a WXT rebuild: the service worker of the MV3 dev output (`background.service_worker` in the
 * manifest). The comparison itself does not trust this name and picks the file on disk by the URL path of the running
 * worker. This name only decides 'when to look again'.
 */
const WORKER_FILE = 'background.js'

/**
 * How often to look at the rebuilt background.js (the stat interval of fs.watchFile). After a rebuild WXT takes 1 to 3
 * seconds to reload the extension by itself, and this waits during that time anyway, so 1 second is enough.
 */
const WATCH_INTERVAL_MS = 1_000

/**
 * Checks the extension and loads it again if needed.
 *
 * Returns: `ok` (healthy from the start), `loaded` (it was missing, was loaded and became healthy), `reloaded` (it was
 * there but without content scripts, was loaded again and became healthy), `still_broken` (loaded again but still not
 * healthy), `no_browser` (the browser never came up), `stopped` (dev ended in the meantime). It does not throw: this
 * check must not kill the dev server. What CDP rejected is in `error`.
 *
 * `cdp` is where a test puts its replacement. By default it is the real CDP.
 */
export async function ensureDevExtension({
  port,
  extensionDir,
  isAlive = () => true,
  cdp = createCdp(port),
  browserTimeoutMs = BROWSER_TIMEOUT_MS,
  settleMs = SETTLE_MS,
  intervalMs = INTERVAL_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  try {
    if (!(await waitFor(() => cdp.isBrowserUp(), browserTimeoutMs, intervalMs, isAlive, sleep))) {
      return { outcome: isAlive() ? 'no_browser' : 'stopped' }
    }

    let last = null
    const healthy = await waitFor(
      async () => {
        last = await cdp.inspect(extensionDir)
        return isHealthy(last)
      },
      settleMs,
      intervalMs,
      isAlive,
      sleep,
    )

    if (healthy) {
      return { outcome: 'ok', state: last }
    }

    if (!isAlive()) {
      return { outcome: 'stopped' }
    }

    const before = last
    await cdp.loadUnpacked(extensionDir)

    const recovered = await waitFor(
      async () => {
        last = await cdp.inspect(extensionDir)
        return isHealthy(last)
      },
      settleMs,
      intervalMs,
      isAlive,
      sleep,
    )

    if (!recovered) {
      return { outcome: isAlive() ? 'still_broken' : 'stopped', before, state: last }
    }

    return { outcome: before?.extensionId ? 'reloaded' : 'loaded', before, state: last }
  } catch (error) {
    return { outcome: 'error', error }
  }
}

/**
 * Opens the window of the development browser **in the background** (2026-12-15, because the development browser kept
 * jumping to the front while the user was working on something else).
 *
 * Chrome shows its first window and comes to the front with it (macOS). So when dev.mjs opens a CDP port,
 * web-ext.config.ts launches Chrome without a window through `--no-startup-window`, and the window is opened here with
 * `newWindow` + `background` of `Target.createTarget`. Measured with a temporary profile on 2026-12-15: the frontmost
 * app stayed the same both when launching and when opening that window.
 *
 * It opens **once every time the browser starts anew**, because WXT relaunches the browser when the configuration
 * changes or on `o + enter`, and that Chrome comes up without a window too. browserId tells whether it is a new one.
 * Before opening, this waits until the extension is healthy (up to SETTLE_MS), so that the content scripts attach to
 * the first page. If it does not become healthy, the window is opened after that anyway. If there already is a page, no
 * window is opened. When the user closes every window, none is opened again, because it is still the same browser.
 *
 * It does not throw. `onOpen` and `onError` tell when a window was opened and when it could not be. The returned `done`
 * settles when isAlive becomes false and this stops.
 */
export function keepDevWindow({
  port,
  extensionDir,
  url,
  isAlive = () => true,
  cdp = createCdp(port),
  settleMs = SETTLE_MS,
  intervalMs = INTERVAL_MS,
  pollMs = BROWSER_POLL_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onOpen = () => {},
  onError = () => {},
}) {
  const run = async () => {
    let seen = null

    while (isAlive()) {
      const id = await cdp.browserId().catch(() => null)

      if (id && id !== seen) {
        seen = id

        await waitFor(async () => isHealthy(await cdp.inspect(extensionDir)), settleMs, intervalMs, isAlive, sleep)

        try {
          if (isAlive() && !(await cdp.hasPage())) {
            await cdp.openBackgroundWindow(url)
            onOpen()
          }
        } catch (error) {
          onError(error)
        }
      }

      await sleep(pollMs)
    }
  }

  return { done: run() }
}

/**
 * The extension is loaded from that path and enabled, and at least one content script is registered in its service
 * worker.
 */
export function isHealthy(state) {
  return Boolean(state?.extensionId && state.enabled && state.registeredContentScripts > 0)
}

/**
 * One line to show a person. `ok` says something too: the line 'Opened browser' does not mean that the extension was
 * loaded.
 */
export function describeDevExtension(result, extensionDir) {
  switch (result.outcome) {
    case 'ok':
      return `✔ Extension check: ${short(result.state.extensionId)} is loaded, content scripts registered: ${result.state.registeredContentScripts}.`
    case 'loaded':
      return (
        `⚠ The extension was not in the browser: web-ext silently failed to load it. Loaded ${extensionDir} again and it is healthy now ` +
        `(content scripts registered: ${result.state.registeredContentScripts}).`
      )
    case 'reloaded':
      return (
        '⚠ The extension was there but no content script was registered: a service worker from the last run was probably running. ' +
        `Loaded it again and it is healthy now (content scripts registered: ${result.state.registeredContentScripts}).`
      )
    case 'still_broken':
      return (
        '✖ Loaded the extension again, but still no content script is registered. The extension UI will not show up in the console.\n' +
        `  State: ${JSON.stringify(result.state)}\n` +
        '  Look for errors in chrome://extensions, and for "[wxt] Failed to connect to dev server" in the console of the service worker.'
      )
    case 'no_browser':
      return '✖ The CDP port of the development browser did not open, so it could not be checked whether the extension was loaded.'
    case 'error':
      return `✖ Checking the extension failed (it is unknown whether it was loaded): ${result.error?.message ?? result.error}`
    default:
      return null
  }
}

/**
 * Checks whether the running service worker is the build on disk, and reloads the extension once if not (2026-10-08).
 * If the extension is disabled and so has no worker, turns developer mode on and revives it once (2026-12-04: whether
 * that came after a reload here or after WXT reloaded it by itself).
 *
 * The source of the running worker (`Debugger.getScriptSource`) and the same file on disk are compared **character by
 * character**. Why no build marker is planted: a marker would mean changing the product build (wxt.config.ts), and an
 * old worker built before the marker existed would need separate handling for 'no marker'. Every build has a source.
 * Measured on 2026-10-08 (Chrome 155.0.8059.40, attached read-only to a development browser that was already running):
 * the two were exactly equal (500,103 characters), and attaching and reading everything took about 70ms. If a day comes
 * when Chrome returns a modified source, this check will reload every time and end with `still_stale`: it is wrong
 * loudly, not silently.
 *
 * Returns: `fresh` (the same), `refreshed` (different, was reloaded and became the same; if the extension got disabled
 * in the meantime and was revived, `revived` is included), `revived` (it was disabled and had no worker, was revived
 * and became the same), `still_stale` (still different after stepping in), `unverified` (the worker's source could
 * never be read and the extension is not disabled either; there is no evidence of a difference, so nothing is done),
 * `stopped` (dev ended in the meantime), `error`. It does not throw: this check must not kill the dev server.
 *
 * A difference does not make it step in right away. Just after a rebuild WXT is reloading the extension by itself (the
 * dev server sends `wxt:reload-extension` to the worker). So this waits up to `settleMs` for them to match and reloads
 * only if they still differ, on the same principle as ensureDevExtension.
 *
 * `cdp` and `readBuilt` are where a test puts its replacements. By default they are the real CDP and the disk.
 */
export async function ensureFreshWorker({
  port,
  extensionDir,
  isAlive = () => true,
  cdp = createCdp(port),
  readBuilt = (workerUrl) => readFileSync(join(extensionDir, new URL(workerUrl).pathname), 'utf8'),
  settleMs = SETTLE_MS,
  intervalMs = INTERVAL_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let last = null
  let lastError = null

  // The disk is read again every time: read while WXT is writing, the file is half done and comes out different, and
  // the next turn resolves that.
  const check = async () => {
    try {
      last = await inspectWorker(cdp, extensionDir, readBuilt)
    } catch (error) {
      // Only the last reading counts for the verdict. Even if an earlier one said 'different', when nothing could be
      // read after it, it is unknown whether they still differ.
      last = null
      lastError = error
      throw error
    }

    return isFresh(last)
  }

  // If a reading that ended after the time to match had run out threw, there is nothing to judge by. Attaching to a
  // worker that is going down right after a reload makes that reading use up its time and throw
  // (WORKER_COMMAND_TIMEOUT_MS). Only then does this read once more. If that throws too, there is nothing to judge by,
  // as before.
  const settle = async () => {
    if (await waitFor(check, settleMs, intervalMs, isAlive, sleep)) {
      return true
    }

    if (last !== null || !isAlive()) {
      return false
    }

    try {
      return await check()
    } catch {
      return false
    }
  }

  try {
    if (await settle()) {
      return { outcome: 'fresh', state: last }
    }

    const taken = []
    let before = null
    let via
    let revived

    // There are at most two ways to step in, once each: reload when it is an old build, revive when the extension is
    // disabled and so has no worker (planWorkerStep).
    for (;;) {
      if (!isAlive()) {
        return { outcome: 'stopped' }
      }

      const step = planWorkerStep(last, taken)

      if (!step) {
        if (taken.length === 0) {
          return { outcome: 'unverified', state: last, error: lastError }
        }

        return { outcome: 'still_stale', before, state: last, via, revived }
      }

      before ??= last

      if (step === 'reload') {
        via = await cdp.reloadExtension(extensionDir)
      } else {
        revived = await cdp.reviveExtension(extensionDir)
      }

      taken.push(step)
      last = null
      lastError = null

      if (await settle()) {
        return taken.includes('reload')
          ? { outcome: 'refreshed', before, state: last, via, revived }
          : { outcome: 'revived', before, state: last, revived }
      }
    }
  } catch (error) {
    return { outcome: 'error', error }
  }
}

/** The source of the running worker was read and equals the same file on disk, character by character. */
export function isFresh(state) {
  return Boolean(state?.running && state.running === state.built)
}

/**
 * What to do next when they still differ after being given all the time to match. `taken` is what this check has
 * already done. null if there is nothing to do.
 *
 * - `revive`: the extension is there from that path but **disabled**, and the worker's source could not be read (a
 *   disabled extension has no worker). Turn developer mode on and load it again. On 2026-12-04 reloading with
 *   `runtime.reload()` in the worker disabled the extension as `unsupportedDeveloperExtension`: Chrome disables an
 *   unpacked extension that is reloaded in a profile with developer mode off. The same happens when WXT rebuilds and
 *   reloads it by itself.
 * - `reload`: the worker is running, but it is a different build from the one on disk. Reload the extension.
 *
 * Each happens only once. If it is still an old build after a revive, it is not reloaded again: the revive has already
 * loaded it again with `Extensions.loadUnpacked`. When the extension is enabled and only the worker is missing, or when
 * there is no extension at all, nothing is done (there is no evidence of a difference, and a missing extension is the
 * job of ensureDevExtension).
 */
export function planWorkerStep(state, taken = []) {
  if (!state || isFresh(state)) {
    return null
  }

  if (state.extensionId && state.enabled === false && !state.running) {
    return taken.includes('revive') ? null : 'revive'
  }

  if (state.running) {
    return taken.length === 0 ? 'reload' : null
  }

  return null
}

/**
 * One line to show a person. `trigger` is when the check ran: on `start` (after launch) it says a ✔ line even when they
 * match, and on `rebuild` (after a rebuild) it says nothing when they match. If every save added a line, the ⚠ that
 * matters would be buried.
 */
export function describeFreshWorker(result, { trigger = 'start', settleMs = SETTLE_MS } = {}) {
  switch (result.outcome) {
    case 'fresh':
      return trigger === 'start'
        ? `✔ Service worker check: it runs the same build as ${workerFile(result.state)} on disk (sha256 ${short(result.state.running)}).`
        : null
    case 'refreshed':
      return (
        `⚠ The service worker was running a different build from ${workerFile(result.before)} on disk ` +
        `(${trigger === 'start' ? 'a worker from the last run' : `still the old build ${Math.round(settleMs / 1000)}s after a rebuild`} — ` +
        `running ${short(result.before.running)}, disk ${short(result.before.built)}). ` +
        (result.revived
          ? `Reloading it ${describeVia(result.via)} disabled the extension (${describeDisabled(result.revived)}). ` +
            `${describeRevive(result.revived)} they are the same now.`
          : `Reloaded the extension ${describeVia(result.via)} and they are the same now.`) +
        ' Refresh the console tabs that were open to make them use the new build.'
      )
    case 'revived':
      return (
        `⚠ The extension was disabled, so there was no service worker (${describeDisabled(result.revived)}). ` +
        `${describeRevive(result.revived)} it now runs the same build as ${workerFile(result.state)} on disk. ` +
        'Refresh the console tabs that were open to attach the extension to them.'
      )
    case 'still_stale':
      return (
        `✖ Reloaded the extension (${describeAttempts(result)}), but the service worker still runs a different build from ${workerFile(result.before)} on disk ` +
        `(running ${short(result.state?.running)}, disk ${short(result.state?.built ?? result.before.built)}` +
        `${result.state?.enabled === false ? ', the extension is still disabled' : ''}). ` +
        'Reload it yourself in chrome://extensions; if nothing changes, this comparison is what is wrong.'
      )
    case 'unverified':
      return `✖ Could not check whether the service worker runs the build on disk: ${describeUnverified(result)}.`
    case 'error':
      return `✖ Checking the service worker failed (it is unknown whether it runs the build on disk): ${firstLine(result.error)}`
    default:
      return null
  }
}

/**
 * Runs ensureFreshWorker once after launch and every time WXT rebuilds background.js, and passes a line to `say` when
 * there is something to say.
 *
 * A rebuild is recognized by the mtime of the file. dev.mjs lets the output of WXT flow straight to the terminal (stdio
 * inherit), so its lines cannot be read, and even if they could, looking at the result is more reliable than looking at
 * the wording. Why fs.watchFile and not fs.watch: when a build deletes the file and writes a new one, fs.watch keeps
 * watching the old inode and loses it. watchFile stats the path.
 *
 * Only one check runs at a time: if another rebuild comes while it runs, it looks once more after it ends. Overlapping
 * checks could both reload.
 *
 * `watch` is where a test puts its replacement. The returned `done` settles when the check after launch (and whatever
 * piled up meanwhile) has ended.
 */
export function watchDevWorker({ extensionDir, isAlive = () => true, say, watch = watchBuilt, ...options }) {
  let busy = false
  let again = false

  const run = async (trigger) => {
    if (busy) {
      again = true
      return
    }

    busy = true

    try {
      let current = trigger

      do {
        again = false

        const result = await ensureFreshWorker({ extensionDir, isAlive, ...options })
        const line = describeFreshWorker(result, { trigger: current, settleMs: options.settleMs })

        if (line && isAlive()) {
          say(line)
        }

        current = 'rebuild'
      } while (again && isAlive())
    } finally {
      busy = false
    }
  }

  const stop = watch(join(extensionDir, WORKER_FILE), () => (isAlive() ? run('rebuild') : undefined))

  return { done: run('start'), stop }
}

async function inspectWorker(cdp, extensionDir, readBuilt) {
  const { extensionId, enabled, workerUrl, source } = await cdp.readWorker(extensionDir)

  if (source == null) {
    return { extensionId, enabled, workerUrl, running: null, built: null }
  }

  return { extensionId, enabled, workerUrl, running: sha256(source), built: sha256(readBuilt(workerUrl)) }
}

/**
 * Recognizes a rebuild by the mtime of the path. persistent is off so that this watch never keeps dev.mjs from ending.
 */
function watchBuilt(file, onChange) {
  const listener = (current, previous) => {
    // While the file is being deleted, mtime is 0. This is called again when it is written anew.
    if (current.mtimeMs !== 0 && current.mtimeMs !== previous.mtimeMs) {
      onChange()
    }
  }

  watchFile(file, { interval: WATCH_INTERVAL_MS, persistent: false }, listener)

  return () => unwatchFile(file, listener)
}

function describeVia(via) {
  return via === 'loadUnpacked' ? 'with Extensions.loadUnpacked' : 'with chrome.runtime.reload() in the worker'
}

/** Why it was disabled: the disableReasons that chrome://extensions gave, and developer mode at that time. */
function describeDisabled({ disableReasons, developerModeBefore }) {
  const reasons = disableReasons?.length ? disableReasons.join(', ') : 'the reason it was disabled could not be read'
  const mode =
    developerModeBefore === false
      ? 'developer mode was off'
      : developerModeBefore === true
        ? 'developer mode was on'
        : 'developer mode could not be read'

  return `${reasons} — ${mode}`
}

/** How it was revived. Developer mode is turned on only if it was not on already. */
function describeReviveVia({ developerModeBefore, developerModeAfter }) {
  if (developerModeBefore === true) {
    return 'with Extensions.loadUnpacked'
  }

  return developerModeAfter === true
    ? 'with developer mode turned on and Extensions.loadUnpacked'
    : 'with Extensions.loadUnpacked (developer mode could not be switched on)'
}

function describeRevive(revived) {
  return `Loaded it again ${describeReviveVia(revived)}:`
}

function describeAttempts({ via, revived }) {
  if (!revived) {
    return describeVia(via)
  }

  return via ? `${describeVia(via)}, then ${describeReviveVia(revived)}` : describeReviveVia(revived)
}

function describeUnverified({ state, error }) {
  if (error) {
    return firstLine(error)
  }

  if (!state?.extensionId) {
    return 'the extension is not in the browser'
  }

  if (!state.workerUrl) {
    return 'the service worker is not running'
  }

  return 'attached to the worker but did not find its script (check whether DevTools is attached to the worker)'
}

function workerFile(state) {
  try {
    return new URL(state.workerUrl).pathname.slice(1)
  } catch {
    return WORKER_FILE
  }
}

/** The HarnessError of console-cdp.mjs has several lines. To say it in one line, only the first is used. */
function firstLine(error) {
  return String(error?.message ?? error).split('\n')[0]
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function short(id) {
  return id == null ? '?' : `${String(id).slice(0, 8)}…`
}

async function waitFor(check, timeoutMs, intervalMs, isAlive, sleep) {
  const deadline = Date.now() + timeoutMs

  while (isAlive()) {
    try {
      if (await check()) {
        return true
      }
    } catch {
      // The browser is still starting, or the worker is just being replaced. Look again on the next turn.
    }

    if (Date.now() >= deadline) {
      return false
    }

    await sleep(intervalMs)
  }

  return false
}

/**
 * The real CDP. It looks at Extensions.* in the browser session, and at the registered content scripts and the running
 * source in the session of the extension's service worker. There are three ways of loading again: ensureDevExtension
 * uses Extensions.loadUnpacked; ensureFreshWorker uses runtime.reload() inside the worker and, for a disabled
 * extension, Extensions.loadUnpacked after turning developer mode on (reviveExtension).
 */
function createCdp(port) {
  const withBrowser = async (fn) => {
    const { webSocketDebuggerUrl } = await readVersion(port)
    const session = await attach(webSocketDebuggerUrl)

    try {
      return await fn(session)
    } finally {
      session.close()
    }
  }

  // Extensions.* is only accepted with the `--enable-unsafe-extension-debugging` that web-ext turns on. On 2026-10-06
  // it was confirmed that a port session accepts both getExtensions and loadUnpacked too (web-ext calls them through a
  // pipe session).
  const findExtension = async (extensionDir) => {
    const { extensions } = await withBrowser((session) => session.send('Extensions.getExtensions', {}))

    return extensions.find((candidate) => samePath(candidate.path, extensionDir)) ?? null
  }

  const findWorker = async (extensionId) => {
    const targets = await devtoolsHttp(port, '/json/list')

    return (
      targets.find(
        (target) => target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${extensionId}/`),
      ) ?? null
    )
  }

  const loadUnpacked = async (extensionDir) => {
    await withBrowser((session) => session.send('Extensions.loadUnpacked', { path: extensionDir }))
  }

  /**
   * Opens chrome://extensions in a background tab, waits until `chrome.developerPrivate` is there, runs fn, and closes
   * the tab at the end.
   */
  const withExtensionsTab = async (fn) => {
    const { targetId } = await withBrowser((session) =>
      session.send('Target.createTarget', { url: 'chrome://extensions/', background: true }),
    )

    try {
      const deadline = Date.now() + EXTENSIONS_TAB_TIMEOUT_MS

      for (;;) {
        const target = (await devtoolsHttp(port, '/json/list')).find((candidate) => candidate.id === targetId)

        if (target?.webSocketDebuggerUrl && target.url.startsWith('chrome://extensions')) {
          const session = await attach(target.webSocketDebuggerUrl)

          try {
            // A newly opened tab may still be moving on from about:blank. Run once the API of that page is visible.
            const ready = await evaluateInPage(
              session,
              () => location.protocol === 'chrome:' && typeof chrome?.developerPrivate?.getProfileConfiguration === 'function',
            ).catch(() => false)

            if (ready) {
              return await fn(session)
            }
          } finally {
            session.close()
          }
        }

        if (Date.now() >= deadline) {
          throw new Error(`The chrome://extensions tab was not ready within ${EXTENSIONS_TAB_TIMEOUT_MS}ms`)
        }

        await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS))
      }
    } finally {
      await withBrowser((session) => session.send('Target.closeTarget', { targetId })).catch(() => {})
    }
  }

  return {
    async isBrowserUp() {
      await readVersion(port)
      return true
    },

    /**
     * Identifies the browser instance that is running now: the browser's WebSocket URL. The id at its end differs for
     * every run.
     */
    async browserId() {
      return (await readVersion(port)).webSocketDebuggerUrl
    },

    /**
     * Is there any page for the user to look at? The chrome://extensions tab that reviveExtension opens for a moment
     * does not count.
     */
    async hasPage() {
      const targets = await devtoolsHttp(port, '/json/list')

      return targets.some((target) => target.type === 'page' && !target.url.startsWith('chrome://extensions'))
    },

    /**
     * Opens a new window **in the background**: `newWindow` + `background` shows the window but does not bring it to
     * the front (measured 2026-12-15).
     */
    async openBackgroundWindow(url) {
      await withBrowser((session) => session.send('Target.createTarget', { url, newWindow: true, background: true }))
    },

    async inspect(extensionDir) {
      const extension = await findExtension(extensionDir)

      if (!extension) {
        return { extensionId: null, enabled: false, registeredContentScripts: 0 }
      }

      const worker = await findWorker(extension.id)

      if (!worker?.webSocketDebuggerUrl) {
        return { extensionId: extension.id, enabled: extension.enabled, registeredContentScripts: 0, worker: false }
      }

      const session = await attach(worker.webSocketDebuggerUrl)

      try {
        const count = await evaluateInPage(session, async () =>
          (await chrome.scripting.getRegisteredContentScripts()).length,
        )

        return { extensionId: extension.id, enabled: extension.enabled, registeredContentScripts: count, worker: true }
      } finally {
        session.close()
      }
    },

    loadUnpacked,

    async readWorker(extensionDir) {
      const extension = await findExtension(extensionDir)

      if (!extension) {
        return { extensionId: null, enabled: false, workerUrl: null, source: null }
      }

      const { id: extensionId, enabled } = extension
      const worker = await findWorker(extensionId)

      if (!worker?.webSocketDebuggerUrl) {
        return { extensionId, enabled, workerUrl: worker?.url ?? null, source: null }
      }

      // **Before** it responds, Debugger.enable sends scriptParsed for every script that is already loaded (measured
      // 2026-10-08: two came, the worker itself and `extensions::permissions`). The one with the worker's own URL is
      // read. Being attached never pauses the worker: no breakpoints are set and pausing on exceptions is not turned
      // on.
      const scriptIds = []
      const session = await attach(worker.webSocketDebuggerUrl, {
        commandTimeoutMs: WORKER_COMMAND_TIMEOUT_MS,
        onEvent: (method, params) => {
          if (method === 'Debugger.scriptParsed' && params.url === worker.url) {
            scriptIds.push(params.scriptId)
          }
        },
      })

      try {
        await session.send('Debugger.enable', {})

        if (scriptIds.length === 0) {
          return { extensionId, enabled, workerUrl: worker.url, source: null }
        }

        const { scriptSource } = await session.send('Debugger.getScriptSource', { scriptId: scriptIds.at(-1) })

        return { extensionId, enabled, workerUrl: worker.url, source: scriptSource }
      } finally {
        await session.send('Debugger.disable', {}).catch(() => {})
        session.close()
      }
    },

    /**
     * Calls `chrome.runtime.reload()` inside the worker. This is what really fixed workers of an old build (2026-09-16
     * dev:advanced, 2026-10-06 the first shape, 2026-10-08: three times). Whether calling Extensions.loadUnpacked again
     * on an extension that is already there replaces the worker with the new build was not measured. Only when the
     * worker is gone by then does this load it with loadUnpacked. It returns which way was used, and the user is told
     * exactly that.
     *
     * It opens neither a tab nor a window. onInstalled fires again with `update`, but the welcome tab opens only on
     * `install` (background/index.ts). The reload is delayed by one tick so that the evaluation returns first, and if
     * the worker still goes down first and the connection drops, that is swallowed: Chrome does the reloading (the same
     * as reloadExtension in dev-advanced.mjs). If it really failed, the next check still says that they differ.
     */
    async reloadExtension(extensionDir) {
      const extension = await findExtension(extensionDir)
      const worker = extension ? await findWorker(extension.id) : null

      if (!worker?.webSocketDebuggerUrl) {
        await loadUnpacked(extensionDir)
        return 'loadUnpacked'
      }

      const session = await attach(worker.webSocketDebuggerUrl)

      try {
        await evaluateInPage(session, () => {
          setTimeout(() => chrome.runtime.reload(), 0)
          return true
        })
      } catch {
        // The worker is already down.
      } finally {
        session.close()
      }

      return 'runtime.reload'
    },

    /**
     * Revives a disabled extension (2026-12-04). Turns developer mode on if it is off and loads the extension again
     * with `Extensions.loadUnpacked`. Returns what it saw and did.
     *
     * Developer mode can only be turned on through `chrome.developerPrivate` of chrome://extensions, an API that exists
     * only on that page. So only in this case is one **background tab** opened (`background: true` of
     * `Target.createTarget`, without a new window, so it does not take the focus), and it is closed when done. The
     * reason it was disabled (`disableReasons` of `getExtensionInfo`) is read in the same tab and told to the user.
     *
     * Why this API and not Preferences: web-ext writes `extensions.ui.developer_mode: true` to `Default/Preferences` at
     * every launch, but Chrome protects that value with a MAC in `Secure Preferences` and does not trust a value
     * written from outside (measured on 2026-12-04 with Chrome 158: in a temporary profile launched with true written
     * to that file, `inDeveloperMode` was still false). Turned on through this API, Chrome writes the MAC too, so it
     * stays on in the next run. Turning it on was already enough to re-enable the extension that Chrome had disabled as
     * `unsupportedDeveloperExtension` (same measurement), but it is loaded again so that it reads the build on disk.
     */
    async reviveExtension(extensionDir) {
      const extension = await findExtension(extensionDir)

      const developer = await withExtensionsTab(async (session) =>
        evaluateInPage(
          session,
          async (extensionId) => {
            const api = chrome.developerPrivate
            const developerModeBefore = (await api.getProfileConfiguration()).inDeveloperMode
            let disableReasons = null

            if (extensionId) {
              try {
                const info = await api.getExtensionInfo(extensionId)
                disableReasons = Object.keys(info.disableReasons ?? {}).filter((key) => info.disableReasons[key])
              } catch {
                // It is gone by now. Say so without a reason.
              }
            }

            if (developerModeBefore !== true) {
              await api.updateProfileConfiguration({ inDeveloperMode: true })
            }

            const developerModeAfter = (await api.getProfileConfiguration()).inDeveloperMode

            return { developerModeBefore, developerModeAfter, disableReasons }
          },
          extension?.id ?? null,
        ),
      )

      await loadUnpacked(extensionDir)

      return developer
    },
  }
}

function samePath(a, b) {
  return typeof a === 'string' && a.replace(/\/+$/, '') === b.replace(/\/+$/, '')
}
