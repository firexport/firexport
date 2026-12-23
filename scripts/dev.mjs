// Launches the development browser. People and agents alike use **this one command**.
//
// There used to be two: `pnpm dev` (plain wxt) and `pnpm dev:e2e` (a wrapper that killed itself after 30 minutes). The
// timeout was the only difference, but the names did not say so, and the documentation had to be read again every time
// to know which one to use. They were merged.
//
// The time limit was removed. What that wrapper really prevented was not time but **orphaned Chromes**: when plain wxt
// dies, it does not take the Chrome that web-ext launched with it. That cleanup (SIGTERM to the whole process group)
// was kept, and it is the reason this file exists. The timeout did not treat the cause of that accident, only its
// symptom.
//
// Isolating the profile and the downloads does not happen here. web-ext.config.ts is in charge of that, and the paths
// and ports that both files look at are in one place, scripts/dev-paths.mjs.
//
//   pnpm dev                          runs until it is stopped. Stop it with Ctrl-C.
//   FIREXPORT_DEV_CDP_PORT=9444 …     change the CDP port (9333 by default)
//   FIREXPORT_DEV_CDP_PORT=off …      open no CDP port at all
//   FIREXPORT_DEV_DRY_RUN=1 …         launch nothing, only print what would run

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import { describeDevExtension, ensureDevExtension, keepDevWindow, watchDevWorker } from './dev-extension.mjs'
import {
  BACKGROUND_WINDOW_ENV,
  DEV_EXTENSION_DIR,
  DEV_SERVER_PORT,
  DEV_START_URL,
  DOWNLOADS,
  PROFILE_ROOT,
  ROOT,
  mainCheckout,
  resolveCdpPort,
} from './dev-paths.mjs'

let cdpPort

try {
  cdpPort = resolveCdpPort(process.env.FIREXPORT_DEV_CDP_PORT)
} catch (e) {
  // dev-paths.mjs is what throws and this is what catches, for the same reason: in web-ext.config.ts the config loader
  // can simply show the exception, but this is a command that a person typed, so it gives a sentence, not a stack.
  console.error(e.message)
  process.exit(1)
}

const wxtBin = join(ROOT, 'node_modules', '.bin', 'wxt')

if (!existsSync(wxtBin)) {
  console.error('The wxt binary is missing. Run pnpm install first.')
  process.exit(1)
}

// chrome-launcher's prepare() **does not create userDataDir when it was given explicitly.** It is
// `this.userDataDir || this.makeTmpDir()`, so with a path it skips that, and on the very next line it opens
// chrome-out.log with openSync and blows up with ENOENT. The failure message talks about a log file, so it does not
// even look like a problem of the profile setting. The documentation used to tell people to mkdir by hand, but anyone
// who does not read it walks right into the trap, so it is created here. DOWNLOADS is inside PROFILE_ROOT, so this one
// line creates both.
mkdirSync(DOWNLOADS, { recursive: true })

// If the dev server port is taken, stop **before launching.** wxt.config.ts uses strictPort, so WXT would fail anyway,
// but with a single line of stack trace, and someone who sees that and removes strictPort would bring back the fault of
// 2026-10-06 (it comes up on another port, and in the next run the UI silently disappears). So this gives the reason in
// a sentence. The convention of this repository is 'WXT 4000, landing site 3001' (DEV_SERVER_PORT in dev-paths.mjs;
// 3000 before 2026-10-20).
if (await isPortTaken(DEV_SERVER_PORT)) {
  console.error(
    `Another process is using port ${DEV_SERVER_PORT}. The WXT dev server is fixed to this port and does not move to another one.\n` +
      `To see who uses it: lsof -nP -iTCP:${DEV_SERVER_PORT} -sTCP:LISTEN\n` +
      'If it is a `pnpm dev` of this repository that is already running, do not launch another one, not even from a different worktree (there is a single development browser profile too).\n' +
      'The header comment of DEV_SERVER_PORT in scripts/dev-paths.mjs says why the port must not be moved.',
  )
  process.exit(1)
}

if (process.env.FIREXPORT_DEV_DRY_RUN === '1') {
  console.log(JSON.stringify({ wxtBin, cwd: ROOT, profileRoot: PROFILE_ROOT, downloads: DOWNLOADS, cdpPort }))
  process.exit(0)
}

// A worktree does not have the gitignored `.env.development`. Without it this becomes an unofficial build
// (`isOfficialBuild` in wxt.config.ts), the extension ID changes, and the extension storage and the Google sign-in of
// the shared profile look empty. As with the profile, the file of the main checkout is used. Environment variables that
// are already set are not overwritten.
const mainEnv = join(mainCheckout(ROOT), '.env.development')

if (!existsSync(join(ROOT, '.env.development')) && existsSync(mainEnv)) {
  process.loadEnvFile(mainEnv)
}

// This file alone decides the port. web-ext.config.ts calls the same resolveCdpPort, but that is for calling `wxt`
// directly; on this path the value decided here is passed on as it is.
const childEnv = { ...process.env }

if (cdpPort) {
  childEnv.FIREXPORT_DEV_CDP_PORT = cdpPort
  // Chrome is launched without a window and keepDevWindow below opens the window in the background, so that it does not
  // jump to the front (2026-12-15).
  childEnv[BACKGROUND_WINDOW_ENV] = '1'
} else {
  childEnv.FIREXPORT_DEV_CDP_PORT = 'off'
  delete childEnv[BACKGROUND_WINDOW_ENV]
}

console.log('Starting the dev server. It does not end by itself; stop it with Ctrl-C.')
console.log(
  `Profile: ${PROFILE_ROOT} (gitignored; the sign-in stays here${dirname(PROFILE_ROOT) === ROOT ? '' : '; this worktree uses the one of the main checkout'})`,
)
console.log(cdpPort ? `CDP port: ${cdpPort}, open until this is stopped.` : 'CDP port: not opened.')

// Spawned detached to create a process group. Only then is the Chrome that wxt launched cleaned up with it on exit.
const child = spawn(wxtBin, [], { cwd: ROOT, stdio: 'inherit', detached: true, env: childEnv })

let settled = false

function shutdown(code) {
  if (settled) {
    return
  }
  settled = true

  // Kills the process 'group' (-pid). Killing only the child would leave Chrome as an orphan.
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    // Ignored if it is already dead.
  }

  process.exit(code)
}

child.on('exit', (code) => shutdown(code ?? 0))
child.on('error', (e) => {
  console.error(e)
  shutdown(1)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(0))
}

// **After the browser is up, check whether the extension was really loaded** (2026-10-06, scripts/dev-extension.mjs).
// The line 'Opened browser' does not mean that: on the same day the extension was missing (web-ext silently failed to
// load it) or a service worker from the last run was running (no content script registered), and no UI showed up in the
// console, without any error. When it is healthy this prints a single line; when it still is not after being given
// time, it loads the extension again and says so. It does not block the dev server.
//
// **Then check whether the running service worker is the build on disk** (2026-10-08). The check above does not catch a
// worker that is the build of the last run: an old worker can connect to the dev server and register content scripts
// too, so the UI shows up and only the code is outdated. This looks once after launch and every time WXT rebuilds
// background.js. When they match, there is a single ✔ line at launch and nothing on a rebuild. When they differ, it
// gives them time to match, then reloads the extension once and says so. The two checks run one after the other, so
// that the second does not load again an extension that the first has just loaded. This one does not block or kill the
// dev server either.
if (cdpPort) {
  const port = Number(cdpPort)
  const isAlive = () => !settled
  const say = (line) => {
    if (!settled) {
      console.log(`\n${line}`)
    }
  }

  // The window is opened in the background (keepDevWindow in dev-extension.mjs), once every time the browser starts
  // again.
  keepDevWindow({
    port,
    extensionDir: DEV_EXTENSION_DIR,
    url: DEV_START_URL,
    isAlive,
    onOpen: () => say('✔ Opened the development browser window in the background; it is not brought to the front.'),
    onError: (error) => say(`✘ Could not open the development browser window: ${error?.message ?? error}`),
  })

  ensureDevExtension({ port, extensionDir: DEV_EXTENSION_DIR, isAlive }).then((result) => {
    const line = describeDevExtension(result, DEV_EXTENSION_DIR)

    if (line) {
      say(line)
    }

    // If the browser never came up, there is no worker to look at either.
    if (result.outcome !== 'stopped' && result.outcome !== 'no_browser') {
      watchDevWorker({ port, extensionDir: DEV_EXTENSION_DIR, isAlive, say })
    }
  })
} else {
  console.log('The CDP port is closed, so whether the extension was loaded is not checked. If no UI shows up in the console, look at chrome://extensions first.')
  console.log('web-ext opens the window too, so in this case it comes to the front.')
}

/**
 * Is anyone listening on that port? `localhost` resolves to IPv4 or IPv6, so this knocks on both (measured 2026-10-06:
 * WXT was bound to `[::1]` only).
 */
function isPortTaken(port) {
  const knock = (host) =>
    new Promise((resolve) => {
      const socket = createConnection({ host, port })

      socket.setTimeout(500)
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('timeout', () => {
        socket.destroy()
        resolve(false)
      })
      socket.once('error', () => resolve(false))
    })

  return Promise.all([knock('127.0.0.1'), knock('::1')]).then((answers) => answers.some(Boolean))
}
