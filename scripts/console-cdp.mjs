// The CDP transport shared by Tier 1 and Tier 2.
//
// This file was **lifted whole out of console-snapshot.mjs.** It is not newly written code. The functions below ran
// once against a real Chrome (151.0.7922.174) on 2026-08-26, and their comments record things that only that run could
// teach (close never arrives when the upgrade is refused; on a connect timeout, rejectAttach must be called before
// ws.close(); the misdiagnosis without the closed latch). Those facts cannot be obtained again without a browser, so
// the code was **moved without changing a single character.**
//
// Only four edits were allowed during the extraction.
//  1. The import / export keywords.
//  2. One line for the onEvent hook in the message listener of attach. If it is not passed, the behavior is exactly
//     that of Tier 1 (events are simply dropped).
//  3. readVersion also returns webSocketDebuggerUrl. run() of Tier 1 only reads .browser and .protocol, so it is not
//     affected. Tier 2 opens a **browser-level session** with this field, because a page session may not accept the
//     Browser.* domain (**this is still an inference.** The three Tier 2 runs of 2026-08-27 only showed that it works
//     at the browser level; the page level was not even tried).
//  4. The timeouts of attach / evaluateInPage and userGesture became options. **Their defaults must equal the current
//     literals.** Tier 1 calls them without options, so its behavior is the same.
//
// **After** the extraction more were added: items 5 to 8.
//  5. Instead of hard-coding 'pnpm console:check', the message of requireEnv takes the running command from the runtime
//     (selfCommand). The sentence was right while only Tier 1 used it, but as soon as Tier 2 shared this helper, it
//     sent console:export users to **a different command that does a different job**.
//  6. writeStderr appeared next to writeStdout. A copy of it used to live in console-export.mjs and was moved up here.
//     Its reason (a stream going to a pipe is asynchronous, so process.exit drops the bytes that have not gone out yet)
//     is word for word that of writeStdout, and with two copies only one gets fixed. **It is a newly added function,
//     not a change to the moved code.**
//  7. Two outdated comments. **Claims, not code.** The header comment of attach said that an upgrade without
//     --remote-allow-origins was "not confirmed yet", but that question had already been answered on 2026-08-26, so it
//     claimed too little. And "the first run will answer" in the Browser.* item above was removed, because there were
//     three runs on 2026-08-27 and **none of them answered that question** (the fact that it is an inference stayed).
//     An outdated promise is as harmful as an outdated measurement: the next person waits for a run that has already
//     happened.
//  8. The second surface of Tier 1 (2026-09-30, Authentication > Users, `pnpm console:check --surface auth`). **Three
//     newly added functions** (passesAuthUsersGate, pickAuthUsersTarget, waitForAuthUsersView), AUTH_USERS_URL_RULE,
//     and one optional argument of requireEnv (urlRule; if it is not passed, nothing differs from before by even a
//     character). pickAuthUsersTarget is separate, instead of a gate argument on pickConsoleTarget, to keep the promise
//     below that "those five functions are still as they were extracted". The price is that the first part of picking a
//     tab (sign-in screen, no console tab, a tab with DevTools attached) exists twice: when you fix one, look at the
//     other.
//
// **Items 5 to 8 did not touch a single character of the CDP transport itself.** The "pure move" claim of the first
// four is about attach / evaluateInPage / devtoolsHttp / readVersion / pickConsoleTarget, and those five functions are
// still as they were extracted.
//
// Biome does not process this file (.mjs is outside files.includes). Match the style by hand.

import { writeSync } from 'node:fs'
import { relative } from 'node:path'

import { redactUrl } from './console-contract.mjs'

const CONNECT_TIMEOUT_MS = 5_000
const COMMAND_TIMEOUT_MS = 15_000
// The same value as the h2.title polling of checkAndRender.tsx (100ms × 600). If the harness gave up earlier than the
// extension itself does, it would report a contract change when the extension comes up fine and only the harness is
// broken.
const READY_TIMEOUT_MS = 60_000
const READY_INTERVAL_MS = 250

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1']

export class HarnessError extends Error {
  constructor(code, message, cause) {
    super(message)
    this.name = 'HarnessError'
    this.code = code
    this.cause = cause
  }
}

/* --------------------------------------------------------------- CDP transport */

// The port that `pnpm dev` opens. It is the only port number in this repository, and the harness has the same default,
// so normally nobody types this number.
export const DEFAULT_CDP_PORT = 9333

/**
 * The dev command to show in messages. The environment variable is left out for the default port, because with it, it
 * reads as if it were required.
 */
export function launchCommand(port) {
  return port === DEFAULT_CDP_PORT ? 'pnpm dev' : `FIREXPORT_DEV_CDP_PORT=${port} pnpm dev`
}

/**
 * Calls the DevTools HTTP endpoint.
 *
 * Chrome checks the Host header here and refuses with 403 unless it is an IP literal or localhost (a defense against
 * DNS rebinding). fetch builds Host from the URL, so calling it only as 127.0.0.1 is enough. Do not set the Host header
 * by hand.
 */
export async function devtoolsHttp(port, path) {
  let res

  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3_000) })
  } catch (e) {
    // Measured: a port nobody listens on comes as e.cause.code === 'ECONNREFUSED'. The top-level message is always just
    // 'fetch failed' and does not tell the causes apart. Look at cause.
    if (e.cause?.code === 'ECONNREFUSED') {
      throw new HarnessError(
        'PORT_CLOSED',
        `Nobody is listening on CDP port ${port}. The contract could not be checked (this does not mean it is broken).\n` +
          `Start this first: ${launchCommand(port)}`,
        e,
      )
    }

    throw new HarnessError(
      'PORT_UNREACHABLE',
      `Could not reach CDP port ${port}: ${e.cause?.code ?? e.name}. The contract could not be checked.\n` +
        'Check whether another process is holding the port or a firewall is blocking it.',
      e,
    )
  }

  if (!res.ok) {
    throw new HarnessError(
      'DEVTOOLS_HTTP',
      `The DevTools endpoint on port ${port} refused with ${res.status}: ${path}\n` +
        'The contract could not be checked (this does not mean it is broken).\n' +
        'If it is 403, Chrome did not see the Host header as loopback (a defense against DNS rebinding). Check whether a proxy is in between.\n' +
        'With any other code, a process other than Chrome is probably holding that port.\n' +
        'Start it on another port: FIREXPORT_DEV_CDP_PORT=<another number> pnpm dev',
    )
  }

  return res.json()
}

/** Checks that it really is Chrome before attaching. Another dev server may happen to hold that port. */
export async function readVersion(port) {
  const version = await devtoolsHttp(port, '/json/version')

  if (!version.Browser) {
    throw new HarnessError(
      'NOT_CHROME',
      `What is on port ${port} is not Chrome. Another process is using that port.\n` +
        'The contract could not be checked. Start it on another port: FIREXPORT_DEV_CDP_PORT=<another number> pnpm dev',
    )
  }

  // The Chrome version changes with every automatic update. It is only recorded in environment and never compared.
  // webSocketDebuggerUrl is the address of the **browser-level** session (ws://…/devtools/browser/<uuid>). Tier 1 does
  // not read it. Tier 2 sends Browser.setDownloadBehavior here: it is not certain that a page session accepts that
  // domain, so only the certain one is used.
  return {
    browser: version.Browser,
    protocol: version['Protocol-Version'] ?? null,
    webSocketDebuggerUrl: version.webSocketDebuggerUrl ?? null,
  }
}

/** **The same condition** as the mount gate of checkAndRender.tsx, down to using only includes. The worst false */
/** positive is picking a tab where the extension does not mount and reporting "the contract is broken". Since */
/** 2026-09-24 the product **also looks at the screen**: even with `view=query-view`, it does not attach the query */
/** builder app while the Enterprise editor (`f7e-single-panel-data-explorer`) is up (the console keeps the old view */
/** on a database change). This checks only the URL: a false positive. Run Tier 1/2 on a Standard query builder tab. */
export function passesMountGate(rawUrl) {
  let url

  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }

  const segments = url.pathname.split('/')

  return (
    ['project', 'firestore', 'databases', 'data'].every((requiredPathSegment) =>
      segments.includes(requiredPathSegment),
    ) && url.searchParams.get('view') === 'query-view'
  )
}

/**
 * The line for the "open this" place in messages.
 *
 * FIREXPORT_CONSOLE_URL is optional now, so it can be missing. Printing `undefined` into the text as is would look like
 * a harness bug.
 */
function openHint(wantedUrl) {
  return wantedUrl
    ? `  ${wantedUrl}`
    : '  Open the query builder data view (view=query-view) of console.firebase.google.com.'
}

/**
 * Picks one console query view tab.
 *
 * `/json/list` returns everything, including extension pages (chrome-extension://), service workers and about:blank.
 * Each narrowing step reports something different, because "there is no tab", "you are signed out" and "it is another
 * view" each ask something entirely different of the user.
 *
 * `wantedUrl` may be missing (null). If present, it (1) goes into the messages and (2) decides which one when there are
 * several query view tabs. In the usual case of a single tab it does nothing, so it is not required.
 */
export async function pickConsoleTarget(port, wantedUrl) {
  const targets = await devtoolsHttp(port, '/json/list')
  const pages = targets.filter((t) => t.type === 'page' && typeof t.url === 'string')
  const consoleTabs = pages.filter((t) => t.url.startsWith('https://console.firebase.google.com/'))

  if (consoleTabs.length === 0) {
    const authTab = pages.find((t) => /accounts\.google\.com|consent\.google\.com/.test(t.url))

    // The most common failure. It must always be reported separately from the general "no tab".
    if (authTab) {
      throw new HarnessError(
        'SESSION_EXPIRED',
        'The browser is on a sign-in/consent screen. The session has expired.\n' +
          'The contract could not be checked. This absolutely does not mean it is broken.\n' +
          'A person has to sign in again in that browser. The profile is persistent, so the sign-in stays.\n' +
          '(An agent does not sign in.)',
      )
    }

    throw new HarnessError(
      'NO_CONSOLE_TAB',
      `There is no console tab (${pages.length} page targets). The contract could not be checked.\n` +
        `Open this in the browser first:\n${openHint(wantedUrl)}`,
    )
  }

  const queryViewTabs = consoleTabs.filter((t) => passesMountGate(t.url))

  if (queryViewTabs.length === 0) {
    throw new HarnessError(
      'WRONG_VIEW',
      `None of the ${consoleTabs.length} console tabs is a query builder data view (not view=query-view).\n` +
        'The extension only appears in this view. The contract could not be checked. Go to the data view and run it again:\n' +
        openHint(wantedUrl),
    )
  }

  // With several, prefer the one with the same path as FIREXPORT_CONSOLE_URL. If that does not decide it, use the first
  // one, but always say so. If it were picked silently, the next person would never know which tab the snapshot came
  // from.
  const warnings = []
  let target = queryViewTabs[0]

  if (queryViewTabs.length > 1) {
    const wantedPath = wantedUrl ? safePathname(wantedUrl) : null
    const exact = wantedPath ? queryViewTabs.find((t) => safePathname(t.url) === wantedPath) : null

    if (exact) {
      target = exact
    }

    warnings.push(`There are ${queryViewTabs.length} query view tabs. Using this one: ${redactUrl(target.url)}`)

    // Undecided means it was picked by the arbitrary criterion "the first tab". A baseline is tied to the one screen it
    // was captured from, so if the next run picks another tab, a drift that does not exist shows up.
    if (!exact) {
      warnings.push('Could not tell which tab. To decide, set FIREXPORT_CONSOLE_URL to the URL of that tab.')
    }
  }

  // This field is missing when a DevTools window is already attached. Left alone, new URL(undefined) would throw a
  // TypeError that looks like a harness bug.
  if (!target.webSocketDebuggerUrl) {
    throw new HarnessError(
      'DEVTOOLS_ATTACHED',
      'Cannot attach to that tab (it has no webSocketDebuggerUrl). A DevTools window is probably attached already.\n' +
        'Close the DevTools of that tab and run it again. The contract could not be checked.',
    )
  }

  return { target, warnings }
}

/* --------------------------------------------------------------- Authentication > Users surface */

/**
 * **The same condition** as isAuthUsersPage in auth/checkAndRender.tsx (for the same reason that passesMountGate copies
 * checkAndRender.tsx: the worst false positive is to pick a tab where the extension does not attach and report "the
 * contract is broken"). `/project/{p}/authentication/users`, including the multi-account prefix `/u/N/`.
 * test/console.authProbe.test.ts compares it with the product's function over the same table of URLs.
 */
export function passesAuthUsersGate(rawUrl) {
  let url

  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }

  if (url.host !== 'console.firebase.google.com') {
    return false
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')

  return (
    project !== -1 &&
    Boolean(segments[project + 1]) &&
    segments[project + 2] === 'authentication' &&
    segments[project + 3] === 'users'
  )
}

/**
 * The FIREXPORT_CONSOLE_URL check of requireEnv for the Authentication > Users surface. The rule of the query builder
 * surface is the default of requireEnv.
 */
export const AUTH_USERS_URL_RULE = {
  accepts: passesAuthUsersGate,
  rejection:
    'FIREXPORT_CONSOLE_URL does not pass the Authentication > Users gate (isAuthUsersPage in auth/checkAndRender.tsx).\n' +
    'It must be /project/<project>/authentication/users.\n' +
    'If there is only one tab to choose from, this variable is not needed at all.',
}

/**
 * Picks one Authentication > Users tab. The counterpart of pickConsoleTarget, with the same branches: "on the sign-in
 * screen", "no console tab" and "not the Users page" each ask something different of the user, so they are reported
 * separately.
 *
 * What differs is how several are told apart. **Users tabs of the same project have the same path** (neither search nor
 * paging changes the URL, measured 2026-09-29). So the tab whose whole address equals FIREXPORT_CONSOLE_URL comes first
 * (an agent passes the address of the tab it opened itself with `/json/new`; something like `?hl=ko` stays in the URL,
 * measured 2026-09-30), and if there is none, a tab with the same path. If that still does not leave one, the first is
 * used and reported. Picking a tab that the user has paged to another page flips prevAriaDisabledAttr: the baseline
 * comes from a freshly opened tab (page 1).
 */
export async function pickAuthUsersTarget(port, wantedUrl) {
  const targets = await devtoolsHttp(port, '/json/list')
  const pages = targets.filter((t) => t.type === 'page' && typeof t.url === 'string')
  const consoleTabs = pages.filter((t) => t.url.startsWith('https://console.firebase.google.com/'))
  const hint = wantedUrl
    ? `  ${wantedUrl}`
    : '  Open console.firebase.google.com/project/<project>/authentication/users.'

  if (consoleTabs.length === 0) {
    // The same text as pickConsoleTarget. It is the most common failure, so it must always be reported separately from
    // the general "no tab".
    if (pages.some((t) => /accounts\.google\.com|consent\.google\.com/.test(t.url))) {
      throw new HarnessError(
        'SESSION_EXPIRED',
        'The browser is on a sign-in/consent screen. The session has expired.\n' +
          'The contract could not be checked. This absolutely does not mean it is broken.\n' +
          'A person has to sign in again in that browser. The profile is persistent, so the sign-in stays.\n' +
          '(An agent does not sign in.)',
      )
    }

    throw new HarnessError(
      'NO_CONSOLE_TAB',
      `There is no console tab (${pages.length} page targets). The contract could not be checked.\nOpen this in the browser first:\n${hint}`,
    )
  }

  const userTabs = consoleTabs.filter((t) => passesAuthUsersGate(t.url))

  if (userTabs.length === 0) {
    throw new HarnessError(
      'WRONG_VIEW',
      `None of the ${consoleTabs.length} console tabs is Authentication > Users.\n` +
        'This surface only appears on that page. The contract could not be checked. Open the Users page and run it again:\n' +
        hint,
    )
  }

  const warnings = []
  let target = userTabs[0]

  if (userTabs.length > 1) {
    const wantedPath = wantedUrl ? safePathname(wantedUrl) : null
    const sameHref = wantedUrl ? userTabs.filter((t) => t.url === wantedUrl) : []
    const samePath = wantedPath ? userTabs.filter((t) => safePathname(t.url) === wantedPath) : []
    const candidates = sameHref.length > 0 ? sameHref : samePath

    if (candidates.length > 0) {
      target = candidates[0]
    }

    warnings.push(`There are ${userTabs.length} Users tabs. Using this one: ${redactUrl(target.url)}`)

    if (candidates.length !== 1) {
      warnings.push(
        'Could not tell which tab. Users tabs of the same project have the same path, so set FIREXPORT_CONSOLE_URL to the whole address of that tab.',
      )
    }
  }

  if (!target.webSocketDebuggerUrl) {
    throw new HarnessError(
      'DEVTOOLS_ATTACHED',
      'Cannot attach to that tab (it has no webSocketDebuggerUrl). A DevTools window is probably attached already.\n' +
        'Close the DevTools of that tab and run it again. The contract could not be checked.',
    )
  }

  return { target, warnings }
}

/**
 * Waits until the users table is fully drawn and Export is attached. The counterpart of waitForDataView.
 *
 * **Readiness depends on just two things on Google's side**: the table has rows, and the paginator has an element that
 * looks like a range label. The selectors are broad on purpose (`table tbody tr`, `[class*="range-label"]`). A renamed
 * `user-table` or label class is not NOT_READY (exit 2, "could not check") but a contract change that the probe has to
 * read and report as drift (exit 1).
 *
 * After that it waits up to AUTH_SETTLE_GRACE_MS more for three things. If they never come it does not fail: their
 * absence is exactly what the contract should report.
 *  - The anchor and **our host**. The product looks for the place on a 500ms cycle and createShadowRootUi is awaited
 *    too, so the host may not be attached yet at the moment the table appears (if it never attaches, mount.hostCount is
 *    0).
 *  - The **total** in the range label. Measured (2026-09-30, German console, freshly opened tab): the rows were all
 *    drawn but the label was still `# of #` (two groups of digits, the shape Material draws when the length is 0), so
 *    rangeLabel.parses was captured as false. The console makes the count-only query and the list query separately, so
 *    their order of arrival is a race. Capturing the same tab again gave `# – # of #`. If there is still no total when
 *    the grace period ends, it is captured as is (a real change of the format must come out as drift).
 */
const AUTH_SETTLE_GRACE_MS = 10_000

export async function waitForAuthUsersView(cdp) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  let last = null
  let drawnAt = null

  while (Date.now() < deadline) {
    last = await evaluateInPage(cdp, () => ({
      url: location.href,
      onLine: navigator.onLine,
      rows: document.querySelectorAll('table tbody tr').length,
      rangeLabel: document.querySelector('mat-paginator [class*="range-label"]') !== null,
      // The condition under which readQueryResultCount (util.ts) reads a total: three or more groups of digits.
      rangeLabelHasTotal:
        (
          (document.querySelector('mat-paginator [class*="range-label"]')?.textContent ?? '').match(
            /\d+(?:[.,\u00a0\u202f\u2009 ]\d{3})*/g,
          ) ?? []
        ).length >= 3,
      anchor: document.querySelector('user-search-bar [data-test-id="reload-user-button"]') !== null,
      host: document.querySelector('firexport-auth-users-app') !== null,
    }))

    // A tab just opened with `/json/new` already appears in the list with the address of the Users page, but its
    // document is still about:blank (measured 2026-09-30: reading right after attaching once ended in NAVIGATED_AWAY).
    // It has not left, it has not arrived yet, so wait. Only **another address** outside the console means it has left.
    if (last.url === 'about:blank') {
      await new Promise((r) => setTimeout(r, READY_INTERVAL_MS))
      continue
    }

    if (!last.url.startsWith('https://console.firebase.google.com/')) {
      throw new HarnessError(
        'NAVIGATED_AWAY',
        `The page navigated away from the console: ${redactUrl(last.url)}\n` +
          'The session has probably expired. The contract could not be checked.',
      )
    }

    if (!last.onLine) {
      throw new HarnessError(
        'OFFLINE',
        'The browser is offline (navigator.onLine === false). The contract could not be checked.\n' +
          'Check the network and run it again.',
      )
    }

    if (last.rows > 0 && last.rangeLabel) {
      drawnAt = drawnAt ?? Date.now()

      if ((last.anchor && last.host && last.rangeLabelHasTotal) || Date.now() - drawnAt >= AUTH_SETTLE_GRACE_MS) {
        return last
      }
    }

    await new Promise((r) => setTimeout(r, READY_INTERVAL_MS))
  }

  // If the overall deadline passed during the grace period, the table is already fully drawn. Whether the host attached
  // is for the probe to say.
  if (drawnAt !== null) {
    return last
  }

  throw new HarnessError(
    'NOT_READY',
    `The users table was not fully drawn within ${READY_TIMEOUT_MS}ms. Last state: ${JSON.stringify({
      rows: last?.rows ?? null,
      rangeLabel: last?.rangeLabel ?? null,
      rangeLabelHasTotal: last?.rangeLabelHasTotal ?? null,
      anchor: last?.anchor ?? null,
      host: last?.host ?? null,
    })}\n` +
      'If rows is 0, the console is slow or the project has no users. This counts as not having checked the contract.\n' +
      'If there are rows and only rangeLabel is false, that itself is a candidate for a contract change. Look at the paginator yourself.',
  )
}

export function safePathname(raw) {
  try {
    return new URL(raw).pathname
  } catch {
    return null
  }
}

/**
 * WS_CLOSED is thrown in two places: once for commands already in flight, and once for a send that comes after the
 * close.
 */
function wsClosedError(code) {
  return new HarnessError(
    'WS_CLOSED',
    `The CDP connection was lost (code ${code}). The tab was closed, or the dev server ended first.\n` +
      'The contract could not be checked. Check that the dev server is still running and run it again.',
  )
}

/**
 * Attaches to a target.
 *
 * Measured (Node 22.17.0): when the upgrade is refused, only the error event arrives and close **never comes.** Code
 * that waits for close simply hangs. So it ends on error, and there is a separate connect timeout. The message of error
 * is always just "Received network error or non-101 status code." and does not tell the causes apart, which is why
 * checking over HTTP before attaching matters.
 *
 * **Node's global WebSocket does not add an Origin header.** That is why the upgrade opens even without
 * --remote-allow-origins, confirmed against a real Chrome on 2026-08-26. That holds for that Chrome on that day; when
 * Chrome moves up, the question has to be answered again. This attach-only design, which does not touch a single line
 * of the side that starts the browser, rests on it, and if it is wrong it dies loudly with WS_FAILED.
 */
export function attach(
  webSocketDebuggerUrl,
  { connectTimeoutMs = CONNECT_TIMEOUT_MS, commandTimeoutMs = COMMAND_TIMEOUT_MS, onEvent } = {},
) {
  const { hostname, port } = new URL(webSocketDebuggerUrl)

  // Checked again even though the string came from Chrome. This is what we are really about to attach to.
  if (LOOPBACK_HOSTS.indexOf(hostname) < 0) {
    throw new HarnessError(
      'BAD_HOST',
      `Will not attach to a host that is not loopback: ${hostname}\n` +
        'Attaching remotely to a browser with a signed-in session is something this harness never does.',
    )
  }

  return new Promise((resolveAttach, rejectAttach) => {
    const ws = new WebSocket(webSocketDebuggerUrl)
    const pending = new Map()
    let nextId = 1
    // Latches the close. The close event only wakes in-flight commands, and if the browser dies during the 250ms sleep
    // of the readiness gate, there are none in flight. Left like that, the next ws.send() silently does nothing, and
    // the command burns its whole 15 seconds and dies with "the page is slow", while WS_CLOSED, which names the real
    // cause, never appears.
    let closed = false
    let closeCode = null

    const connectTimer = setTimeout(() => {
      // The order matters. If ws.close() is called **first**, a CONNECTING socket throws error on the spot, and the
      // WS_FAILED of that listener settles the promise first. Then the message below is never printed (measured: after
      // 5.06 seconds only "the target may have closed in the meantime" came out). Reject first and close the socket
      // after that: the promise is already settled, so the rejectAttach that follows is ignored.
      rejectAttach(
        new HarnessError(
          'CONNECT_TIMEOUT',
          `The CDP connection to port ${port} did not open within ${connectTimeoutMs}ms.\n` +
            'The contract could not be checked (this does not mean it is broken).\n' +
            'The browser is still starting, or the dev server has already ended.\n' +
            `If it is still starting, wait a moment and try again; if it has ended, start it again: ${launchCommand(port)}`,
        ),
      )
      ws.close()
    }, connectTimeoutMs)

    ws.addEventListener('error', () => {
      clearTimeout(connectTimer)
      rejectAttach(
        new HarnessError(
          'WS_FAILED',
          'Could not open the CDP WebSocket. The target may have closed in the meantime.\n' +
            'The contract could not be checked. Run it again, and if it keeps failing, restart the dev server.',
        ),
      )
    })

    ws.addEventListener('close', (e) => {
      clearTimeout(connectTimer)
      closed = true
      closeCode = e.code

      // Do not leave in-flight commands hanging. Without this the harness stays stuck forever.
      for (const p of pending.values()) {
        p.reject(wsClosedError(e.code))
      }

      pending.clear()
    })

    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data)

      // No id means it is an event. Mistaking it for a response would resolve the wrong command.
      if (typeof msg.id !== 'number') {
        // Tier 2 learns about downloads and dialogs **only through events**. If onEvent is not passed, this line might
        // as well not exist (that is how Tier 1 calls it).
        if (onEvent) {
          onEvent(msg.method, msg.params)
        }

        return
      }

      const p = pending.get(msg.id)

      if (!p) {
        return
      }

      pending.delete(msg.id)

      if (msg.error) {
        p.reject(
          new HarnessError(
            'CDP_ERROR',
            `CDP refused the command ${msg.error.code}: ${msg.error.message}\n` +
              'Usually the tab navigated or was reloaded in the meantime. The contract could not be checked.',
          ),
        )
        return
      }

      p.resolve(msg.result)
    })

    ws.addEventListener('open', () => {
      clearTimeout(connectTimer)

      resolveAttach({
        send(method, params, { timeoutMs = commandTimeoutMs } = {}) {
          const id = nextId++

          return new Promise((res, rej) => {
            // If the socket is already dead, end here. ws.send() neither throws nor does anything, so without this line
            // a browser that is gone would be misdiagnosed as "a slow page".
            if (closed) {
              rej(wsClosedError(closeCode))
              return
            }

            const timer = setTimeout(() => {
              pending.delete(id)
              rej(
                new HarnessError(
                  'CMD_TIMEOUT',
                  `${method} did not respond within ${timeoutMs}ms (port ${port}).\n` +
                    'The contract could not be checked (this does not mean it is broken).\n' +
                    'That tab is drawing a heavy query, or the browser is frozen. Open the tab and look at it yourself.\n' +
                    'If it is slow but healthy, raise COMMAND_TIMEOUT_MS in this file.',
                ),
              )
            }, timeoutMs)

            pending.set(id, {
              resolve: (v) => {
                clearTimeout(timer)
                res(v)
              },
              reject: (err) => {
                clearTimeout(timer)
                rej(err)
              },
            })

            ws.send(JSON.stringify({ id, method, params }))
          })
        },
        close() {
          ws.close(1000, 'harness done')
        },
      })
    })
  })
}

/**
 * Runs one function inside the page and receives the result as JSON.
 *
 * The function must not capture anything from the outer scope: it is serialized with toString, so closures do not come
 * along. DOM nodes are not returned either (they serialize to {}, which cannot be told apart from "there is no value").
 *
 * The page's script-src CSP is expected to let it through (the debugger puts it straight into V8; the page does not
 * call eval). **This has not been observed.** allowUnsafeEvalBlockedByCSP is not passed: if it really is blocked, dying
 * loudly with a CSP error is better than bypassing it silently. In that case PAGE_THREW carries that fact as is.
 */
export async function evaluateInPage(cdp, fn, arg, { timeoutMs = COMMAND_TIMEOUT_MS, userGesture = false } = {}) {
  const result = await cdp.send(
    'Runtime.evaluate',
    {
      expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`,
      returnByValue: true,
      awaitPromise: true,
      // Tier 1 clicks nothing, so the default is false. Only Tier 2 sets it to true, in the click probe, because the
      // browser may gate downloads on a user gesture (an inference).
      userGesture,
    },
    { timeoutMs },
  )

  // An exception thrown in the page arrives as exceptionDetails in a "successful" response. Without looking at it, the
  // harness would take "everything is null" for a normal snapshot and end green.
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails

    throw new HarnessError(
      'PAGE_THREW',
      `An exception was thrown in the page: ${detail.exception?.description ?? detail.text}\n` +
        'First check that the probe function does not refer to the outer scope (closures are not serialized).',
    )
  }

  return result.result.value
}

/**
 * Waits until the SPA has really finished drawing the data view.
 *
 * There is no fixed sleep. Too short, and it scrapes a half-drawn DOM and falsely reports "the selector is gone"; too
 * long, and every run gets that much slower. Above all, a sleep cannot tell "not drawn yet" from "never going to be
 * drawn".
 *
 * It waits for **both** the table and the label. Different code fills them, and there really is a window in which the
 * table exists but the label does not. Looking only at the table would pass straight through that window.
 */
export async function waitForDataView(cdp) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  let last = null

  while (Date.now() < deadline) {
    last = await evaluateInPage(cdp, () => ({
      url: location.href,
      onLine: navigator.onLine,
      title: document.querySelector('h2.title') !== null,
      table: document.querySelector('table tbody') !== null,
      rows: document.querySelectorAll('table tbody tr').length,
      rangeLabel: document.querySelector('mat-paginator .mat-mdc-paginator-range-label') !== null,
    }))

    // Being bounced to the sign-in screen in the middle of polling really happens. End here at once, instead of burning
    // all 60 seconds and giving the wrong diagnosis.
    if (!last.url.startsWith('https://console.firebase.google.com/')) {
      throw new HarnessError(
        'NAVIGATED_AWAY',
        `The page navigated away from the console: ${redactUrl(last.url)}\n` +
          'The session has probably expired. The contract could not be checked.',
      )
    }

    if (!last.onLine) {
      throw new HarnessError(
        'OFFLINE',
        'The browser is offline (navigator.onLine === false). The contract could not be checked.\n' +
          'Check the network and run it again.',
      )
    }

    if (last.title && last.table && last.rangeLabel && last.rows > 0) {
      return last
    }

    await new Promise((r) => setTimeout(r, READY_INTERVAL_MS))
  }

  // Reports exactly what was missing when it gave up. With only a line saying "timeout", the next person cannot judge
  // whether the contract is broken or the console was slow.
  throw new HarnessError(
    'NOT_READY',
    `The data view was not fully drawn within ${READY_TIMEOUT_MS}ms. Last state: ${JSON.stringify({
      title: last?.title ?? null,
      table: last?.table ?? null,
      rows: last?.rows ?? null,
      rangeLabel: last?.rangeLabel ?? null,
    })}\n` +
      'If everything is false, the console is slow or the query is heavy. This counts as not having checked the contract.\n' +
      'If only some are false, that itself is a candidate for a contract change. Look at that selector yourself.',
  )
}

/* --------------------------------------------------------------- Environment variables and output */

/**
 * Returns the command that is running right now. Messages are built from it.
 *
 * requireEnv is shared by Tier 1 (console-snapshot.mjs) and Tier 2 (console-export.mjs). With a literal 'pnpm
 * console:check' in the message, someone who ran console:export and missed one environment variable would be sent to
 * **a different command that does a different job**. That command succeeds just fine, so they would believe the tool
 * worked without ever getting the export they asked for. That is the real failure here.
 *
 * It is not taken as an argument. An argument with a default silently goes back to this bug the moment a new caller
 * does not pass it, and this is a place where a regression makes no noise (a wrong message ends with exit 3 all the
 * same). Taken from the runtime, no caller has to change and a new runner is right automatically.
 *
 * Measured (pnpm 10.32.1): both `pnpm console:export` and `pnpm run console:export` set npm_lifecycle_event to
 * 'console:export'. console:snapshot, which carries --write, also comes under its own name. Called directly with node,
 * it is not set.
 */
function selfCommand() {
  const script = process.env.npm_lifecycle_event

  if (script) {
    return `pnpm ${script}`
  }

  // This run did not go through pnpm. Then the right answer is the very path that was typed. Making up a name would be
  // exactly the wrong guidance this function exists to remove.
  const entry = process.argv[1]

  return entry ? `node ${relative(process.cwd(), entry)}` : 'node scripts/<runner>.mjs'
}

/**
 * The default rule of requireEnv: the query builder data view. Used by the default surface of Tier 1, by Tier 2 and by
 * dev-advanced (they call it without arguments).
 */
const QUERY_VIEW_URL_RULE = {
  accepts: passesMountGate,
  rejection:
    "FIREXPORT_CONSOLE_URL does not pass the extension's mount gate.\n" +
    'It must have all of the project / firestore / databases / data path segments and view=query-view.\n' +
    'If there is only one tab to choose from, this variable is not needed at all.',
}

/**
 * `urlRule` says what FIREXPORT_CONSOLE_URL is checked against (2026-09-30: `--surface auth` of Tier 1 passes
 * AUTH_USERS_URL_RULE). If it is not passed, it is the query builder's mount gate, as before. If a new caller forgets
 * to pass it, a Users page URL is refused **loudly** with BAD_ENV (exit 3). It does not slip into silently picking the
 * wrong tab (the opposite of the case for which selfCommand takes no argument).
 */
export function requireEnv({ urlRule = QUERY_VIEW_URL_RULE } = {}) {
  const rawPort = process.env.FIREXPORT_DEV_CDP_PORT

  // The default is the port that `pnpm dev` really opens. There used to be no default on purpose: "if we silently guess
  // 9333, we may attach to the wrong Chrome and report the result as this repository's contract". That guess is no
  // longer a guess. And the accident would not pass silently anyway: readVersion checks that it is Chrome, and
  // pickConsoleTarget requires a console query view tab. Attaching to someone else's Chrome ends with NO_CONSOLE_TAB
  // (exit 2), not green.
  //
  // A value that **is there but is not a number** is still blocked. `pnpm dev` accepts `off` to turn the port off, and
  // if this command is run while that variable is still in the shell, silently falling back to 9333 is the worst
  // answer.
  if (rawPort !== undefined && rawPort !== '' && !/^\d+$/.test(rawPort)) {
    throw new HarnessError(
      'BAD_ENV',
      `The value of FIREXPORT_DEV_CDP_PORT is not a number: ${JSON.stringify(rawPort)}\n` +
        `Left empty, it defaults to ${DEFAULT_CDP_PORT}. If the value is left over in your shell, unset it and run this again.\n` +
        `Terminal 1: ${launchCommand(DEFAULT_CDP_PORT)}\n` +
        `Terminal 2: ${selfCommand()}`,
    )
  }

  const port = rawPort ? Number(rawPort) : DEFAULT_CDP_PORT

  // The harness **does not navigate** to this URL. It only reads a tab that the user has open. All this value does is
  // (1) say "open this" when there is no tab and (2) decide which one to look at when there are several query view
  // tabs.
  //
  // **It is not required.** In the usual case of a single query view tab neither role has anything to do, so requiring
  // it would only mean copying the address bar every time. Without it, the harness just runs, and when several tabs
  // cannot be told apart, pickConsoleTarget mentions this variable in a warning.
  const consoleUrl = process.env.FIREXPORT_CONSOLE_URL || null

  // If it was given, check that it fits. Choosing between tabs with a wrong URL would silently pick the wrong tab.
  if (consoleUrl && !urlRule.accepts(consoleUrl)) {
    throw new HarnessError('BAD_ENV', urlRule.rejection)
  }

  return { port, consoleUrl }
}

/**
 * Writes to stdout. It does not use console.log.
 *
 * On POSIX, stdout going to a pipe is asynchronous, so process.exit simply drops the bytes that have not gone out yet.
 * The measured cliff is at exactly 65536 bytes (the pipe buffer). As it happens, --json is the mode most likely to be
 * piped into jq, and the part of its payload that grows most is observed. When writeSync returns, everything has been
 * written, so there is nothing to cut off.
 *
 * Setting only process.exitCode and waiting for a natural exit is another way, but then a single half-closed WebSocket
 * handle could hang the harness forever. Never ending is worse than being cut off.
 */
export function writeStdout(text) {
  writeSync(1, text.endsWith('\n') ? text : `${text}\n`)
}

/**
 * Writes to stderr. **Progress is not a result.**
 *
 * The reason is exactly that of writeStdout (an asynchronous pipe + the bytes process.exit drops). Only the stream
 * differs. So it stands here as the counterpart instead of being copied elsewhere: with two copies only one gets fixed.
 *
 * The rule for callers: **results go to writeStdout, progress messages to writeStderr.** The --json contract of Tier 2
 * is "stdout is a single JSON document", so if even one human-readable progress line gets into stdout, jq cannot read
 * the document. That is not a matter of taste but a contract violation.
 */
export function writeStderr(text) {
  writeSync(2, text.endsWith('\n') ? text : `${text}\n`)
}
