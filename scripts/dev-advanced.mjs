// Turns the advanced stub of the dev build on and off. All it does is attach to the extension background in the
// development browser that `pnpm dev` launched and write one key of `storage.local`.
//
//   pnpm dev:advanced           show whether it is on now (the default). Writes nothing
//   pnpm dev:advanced on        turn it on → exports in that profile become advanced
//   pnpm dev:advanced basic     turn on basic instead → even a profile with a real license becomes basic (2026-10-09)
//   pnpm dev:advanced off       turn it off → deletes both keys
//   pnpm dev:advanced --json    output for machines
//
// `on` and `basic` are never on together: turning one on deletes the key of the other.
//
// **What it does not do is the point.** It neither reads nor writes `licenseKey`/`instanceId` of `storage.sync`, does
// not call LemonSqueezy, and clicks nothing. So this command has no irreversible cost at all, and that is what
// separates it from every other way of touching a license in this repository. The full boundary is in the header
// comment of entrypoints/background/devLicense.ts.
//
// **Why CDP.** The extension is what reads this flag, so it has to be written to the extension's storage, and the only
// way to reach that storage is to call `chrome.storage` inside an extension context. `pnpm dev` already opens a CDP
// port (9333 by default), so this uses **the same transport** as Tier 1/Tier 2 instead of adding another copy of the
// code that attaches. Like those two, it does not launch a browser.
//
// Biome does not cover this file (.mjs is outside files.includes). Keep the style by hand.

import { pathToFileURL } from 'node:url'

import {
  HarnessError,
  attach,
  devtoolsHttp,
  evaluateInPage,
  launchCommand,
  requireEnv,
  writeStderr,
  writeStdout,
} from './console-cdp.mjs'
import { EXIT, exitCodeForErrorCode } from './console-contract.mjs'

/**
 * **Has to be the same string** as the `storage.local` key that the extension reads (`DEV_ADVANCED_KEY` in
 * `entrypoints/background/devLicense.ts`).
 *
 * If only one side changes, this command ends green and the extension sees nothing: neither the type check nor the
 * linter connects the two strings. `test/license.devStub.test.ts` compares the two and pins them.
 */
export const DEV_ADVANCED_KEY = 'devAdvancedStub'

/** The key of the basic stub. The same contract as above (`DEV_BASIC_KEY` in `devLicense.ts`). */
export const DEV_BASIC_KEY = 'devBasicStub'

const ACTIONS = ['status', 'on', 'basic', 'off']

/** Reads argv. **It is pure**: there is no network and no process.exit here. */
export function parseArgs(argv) {
  let action = null
  let json = false

  for (const arg of argv) {
    if (arg === '--json') {
      json = true
      continue
    }

    if (ACTIONS.indexOf(arg) >= 0) {
      if (action) {
        throw new HarnessError('BAD_ARGS', `More than one action was given: ${action}, ${arg}\nGive only one.`)
      }

      action = arg
      continue
    }

    throw new HarnessError(
      'BAD_ARGS',
      `Unknown argument: ${arg}\nOnly ${ACTIONS.join(' / ')} and --json can be used.`,
    )
  }

  // Why the default is status: a command typed without arguments must not be the one that **writes**. Turning the stub
  // on or off changes the export results of that profile, so it always has to be said explicitly.
  return { action: action ?? 'status', json }
}

/**
 * Picks the background target of the extension.
 *
 * In MV3 dev the background is a service worker, so it appears in `/json/list` as `type: 'service_worker'`. `pnpm dev`
 * loads a single extension, so normally there is one candidate. Even so, this **does not silently pick the first one**:
 * writing to the storage of the wrong extension is the only accident this tool can cause.
 */
async function pickExtensionTarget(port) {
  const wantedId = process.env.FIREXPORT_EXTENSION_ID || null
  const targets = await devtoolsHttp(port, '/json/list')

  const workers = targets.filter(
    (t) => t.type === 'service_worker' && typeof t.url === 'string' && t.url.startsWith('chrome-extension://'),
  )

  const candidates = wantedId ? workers.filter((t) => t.url.startsWith(`chrome-extension://${wantedId}/`)) : workers

  if (candidates.length === 0) {
    throw new HarnessError(
      'NO_EXTENSION_TARGET',
      (workers.length === 0
        ? `There is no extension service worker target (${targets.length} targets in total). The flag could not be checked.\n` +
          'An idle MV3 service worker shuts down. Refresh the console tab of the development browser once to wake\n' +
          'the background, then run this again. If the browser itself is not running, launch it first:\n' +
          `  ${launchCommand(port)}`
        : `No extension matches FIREXPORT_EXTENSION_ID=${wantedId} (${workers.length} service workers).`) +
        '\nNothing was written.',
    )
  }

  if (candidates.length > 1) {
    const ids = candidates.map((t) => new URL(t.url).host).join(', ')

    throw new HarnessError(
      'NO_EXTENSION_TARGET',
      `There are several extension service workers, so none was picked: ${ids}\n` +
        'Say which one with FIREXPORT_EXTENSION_ID. Nothing was written.',
    )
  }

  const target = candidates[0]

  if (!target.webSocketDebuggerUrl) {
    throw new HarnessError(
      'DEVTOOLS_ATTACHED',
      'Cannot attach to the extension background (it has no webSocketDebuggerUrl). DevTools seems to be attached already.\n' +
        'Close that window and run this again. Nothing was written.',
    )
  }

  return target
}

/**
 * Reads the flag inside the background (writing it first if needed) and returns the facts as they are there.
 *
 * **It reads back after writing.** Even if `set` failed silently (quota, an incognito profile), this command could say
 * "turned on", and then a person would receive a basic file while believing it is advanced.
 *
 * The manifest decides whether this is a dev build. **In MV3 dev `content_scripts` is left out of the manifest and the
 * background registers them at runtime.** This is a warning, not a veto: if a heuristic could refuse, this tool would
 * be blocked altogether the day WXT changes that shape.
 */
async function applyFlag(cdp, action) {
  return evaluateInPage(
    cdp,
    async (input) => {
      const { key, basicKey, action } = input

      // The two are never on together: before writing the one to turn on, delete the other.
      if (action === 'on') {
        await chrome.storage.local.remove(basicKey)
        await chrome.storage.local.set({ [key]: true })
      } else if (action === 'basic') {
        await chrome.storage.local.remove(key)
        await chrome.storage.local.set({ [basicKey]: true })
      } else if (action === 'off') {
        await chrome.storage.local.remove([key, basicKey])
      }

      const stored = await chrome.storage.local.get([key, basicKey])
      const manifest = chrome.runtime.getManifest()

      return {
        id: chrome.runtime.id,
        version: manifest.version,
        looksDev: !Array.isArray(manifest.content_scripts) || manifest.content_scripts.length === 0,
        on: stored?.[key] === true,
        basic: stored?.[basicKey] === true,
      }
    },
    { key: DEV_ADVANCED_KEY, basicKey: DEV_BASIC_KEY, action },
  )
}

/**
 * Reloads the extension. **Called only when turning a stub on or off.**
 *
 * **Measured (2026-09-16, Chrome 153.0.8010.48).** The service worker of a browser just launched by `pnpm dev` **was
 * running older bytes** than the `background.js` on disk. The stub was in the file but not in the running code, so even
 * with the flag on, `getLicense` did not so much as read `storage.local` (confirmed by wrapping storage.local.get to
 * trace it: only the other reads of that handler were logged). After a single `chrome.runtime.reload()` the same call
 * returned the stub right away.
 *
 * So this command does it for the user, **because the symptom is silent**: the extension is up and its button is drawn,
 * only the label is `'Export'`, so the screen does not tell whether the stub is off or the code is outdated. The flag
 * itself is in `storage.local`, so it survives a restart.
 *
 * There is no irreversible cost. `onInstalled` fires again, but its reason is not 'install', so no `installed` event is
 * sent (background/index.ts). Flushing the rest of the analytics queue happens on any message, so it is nothing new.
 *
 * Losing the CDP connection during the restart is **normal.** setTimeout delays the reload by one tick so that the
 * evaluation returns first, and if the connection still drops, the error is swallowed: reporting a failure here would
 * make a write that already succeeded look like a failure.
 */
async function reloadExtension(cdp) {
  try {
    await evaluateInPage(cdp, () => {
      setTimeout(() => chrome.runtime.reload(), 0)
      return true
    })
  } catch {
    // The worker is already down. Chrome is the one that brings it back up.
  }
}

async function run(argv) {
  const { action, json } = parseArgs(argv)
  const { port } = requireEnv()

  const target = await pickExtensionTarget(port)
  const cdp = await attach(target.webSocketDebuggerUrl)

  let state

  try {
    state = await applyFlag(cdp, action)

    // status only reads, so it reloads nothing.
    if (action !== 'status') {
      await reloadExtension(cdp)
    }
  } finally {
    cdp.close()
  }

  const lines = []

  if (!state.looksDev) {
    lines.push(
      'Warning: this extension does not look like a dev build (its manifest has content_scripts).',
      '         The stub does not exist at all in a prod build, so turning the flag on changes nothing.',
    )
  }

  lines.push(`advanced stub: ${state.on ? 'on' : 'off'} (extension ${state.id}, v${state.version})`)
  lines.push(`basic stub: ${state.basic ? 'on: basic even with a real license, and checking or activating a key is refused' : 'off'}`)

  if (action !== 'status') {
    // The content script reads the license only once, when it mounts (the useEffect of firestore/useApp.tsx). So this
    // command alone does not change a screen that is already open. A refresh also fills the cache again, and advanced
    // differs from basic only when it has that cache.
    lines.push(
      'Reloaded the extension (the running code can be older than the build on disk; see the reloadExtension comment above).',
      'Refresh the open console tabs for this to take effect (the license is read only once, when mounting).',
    )
  }

  if (state.on) {
    // Forgetting that it is on is the only trap of this tool. In that state Tier 2 clicks nothing and refuses with exit
    // 2 (LICENSE_PRESENT), and it is right to leave that gate as it is.
    lines.push("While it is on, `pnpm console:export` refuses with 'LICENSE_PRESENT'. Turn it off before running Tier 2.")
  }

  if (state.basic) {
    // The basic stub does the opposite and opens Tier 2: the basic file can be checked even in a profile where a real
    // license is active. If it is left on and forgotten, entering a key in that profile is refused too (the popup shows
    // an error), so this reminds the user to turn it off.
    lines.push('While it is on, this profile is basic. When you are done, turn it off with `pnpm dev:advanced off`.')
  }

  if (json) {
    writeStdout(JSON.stringify({ action, ...state, port }, null, 2))
  } else {
    writeStdout(lines.join('\n'))
  }

  return EXIT.OK
}

// Runs only when called through pnpm. This keeps the CLI from running along when a test imports this file to take just
// DEV_ADVANCED_KEY.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exit(await run(process.argv.slice(2)))
  } catch (e) {
    writeStderr(e instanceof HarnessError ? e.message : String(e?.stack ?? e))
    process.exit(e instanceof HarnessError ? exitCodeForErrorCode(e.code) : EXIT.MISUSE)
  }
}
