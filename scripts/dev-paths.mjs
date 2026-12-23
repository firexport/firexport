// The paths and ports shared by `pnpm dev` (scripts/dev.mjs) and `web-ext.config.ts`.
//
// They are separate because the two files **have to see the same values** but importing one from the other would be
// awkward. dev.mjs has to create the directories in advance (chrome-launcher does not), and web-ext.config.ts launches
// the browser with those paths. If only one side changed, dev.mjs would create the wrong directory and Chrome would
// start with a profile that does not exist, and even then the error would talk about a log file. The values used to be
// kept in sync by hand on both sides.
//
// **Every path is inside the repository.** It used to be `~/.firexport-dev-profile`, but when it was decided to commit
// web-ext.config.ts, this was changed so that no committed file points to `$HOME`. In return, `git clean` now deletes
// the signed-in profile too. The profile alone is the one of **the main checkout** even in a worktree (2026-10-27,
// PROFILE_ROOT below).
//
// Biome does not cover this file (.mjs is outside files.includes). Keep the style by hand.

import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The Chrome user-data-dir. It is in .gitignore. **Even when launched from a worktree, it is the `.dev-profile` of the
 * main checkout** (since 2026-10-27).
 *
 * It used to be `<ROOT>/.dev-profile`, so `pnpm dev` in a worktree came up with a new profile without a sign-in, and
 * for every new worktree someone had to sign in again with the test account in that browser, which an agent cannot do
 * for them. Twice in that time, a symbolic link from the worktree's `.dev-profile` to the main one was made by hand
 * before launching. This one line replaces that link.
 *
 * There is a single profile, so two checkouts cannot be launched together, but that was the case anyway: there is a
 * single dev server port (DEV_SERVER_PORT), so only one `pnpm dev` runs at a time whatever the checkout, and if the
 * port is taken, dev.mjs stops before launching.
 */
export const PROFILE_ROOT = join(mainCheckout(ROOT), '.dev-profile')

/**
 * Where downloads of the development browser land. It is inside the profile so that a single .gitignore entry is
 * enough.
 */
export const DOWNLOADS = join(PROFILE_ROOT, 'downloads')

/** The port that `pnpm dev` opens. It has to be the same value as the default of console:check / console:export. */
export const DEFAULT_CDP_PORT = '9333'

/**
 * The port of the WXT dev server. **It is fixed**: wxt.config.ts uses it with `strictPort`, and if it is taken,
 * `pnpm dev` stops before launching.
 *
 * It used to be left empty, so when 3000 was taken WXT **silently** moved to 3001~3010. That port is baked into the dev
 * background as `ws://localhost:<port>`. On 2026-10-06, while the landing site's dev server held 3000 for over a day,
 * WXT came up on 3001, and when the next run after stopping the landing site came up on 3000, **no extension UI showed
 * up in the console at all**, without an error screen or an alert. The manifest and the background.js on disk were the
 * new build (3000), but the running service worker was code from the last run, tried to connect to 3001 and failed, so
 * WXT could not register the content scripts. Why the old worker was running is unknown (three later runs under the
 * same conditions had a new worker). What is known is that with the same port in every run, an old worker connects to
 * the right server too, and that is why it is fixed. For the days when the extension is still loaded wrongly, dev.mjs
 * checks after launching and loads it again (scripts/dev-extension.mjs).
 *
 * Why 4000: decided 2026-10-20. Before that it was 3000, and 'WXT 3000, landing site 3001' was the convention of this
 * repository. The landing site's dev server is still 3001 (the dev uninstall page in background/uninstall.ts looks at
 * 3001). The Firebase emulator UI was on 4000, so it was moved to 4100 the same day (`ui.port` in firebase.json): if
 * the two were equal, whichever starts later would stop.
 */
export const DEV_SERVER_PORT = 4000

/**
 * Where `pnpm dev` puts the extension: the dev output of WXT, and the path that web-ext loads into the development
 * browser with `Extensions.loadUnpacked`. After launching the browser, dev.mjs checks whether the extension of this
 * path was really loaded (scripts/dev-extension.mjs).
 */
export const DEV_EXTENSION_DIR = join(ROOT, '.output', 'chrome-mv3-dev')

/**
 * The first page the development browser opens. dev.mjs opens the window in the background (keepDevWindow in
 * dev-extension.mjs). With the CDP port off, web-ext opens it.
 */
export const DEV_START_URL = 'https://console.firebase.google.com/'

/**
 * Says that dev.mjs opens the window in the background (an environment variable). Only dev.mjs sets it: when `wxt` is
 * called directly it is not set, and web-ext opens the window as before. When it is set, web-ext.config.ts launches
 * Chrome with `--no-startup-window`. The header comment of keepDevWindow says why.
 */
export const BACKGROUND_WINDOW_ENV = 'FIREXPORT_DEV_BACKGROUND_WINDOW'

/**
 * Decides which CDP port to open: the default if there is no value; for `off`/`0` none is opened (null).
 *
 * It used to be opt-in. The only reason to turn it on is console:check, a command run by hand, so in effect that
 * environment variable meant 'typing the only port number of this repository again every time'.
 *
 * But what the opt-in was meant to guard against has not changed: **while a browser with a signed-in session has an
 * open port, any local process can drive that browser.** Chrome binds it to loopback only, but inside loopback there is
 * no authentication, and now there is no time limit either, so it stays open until it is stopped.
 *
 * It **throws** on a wrong value. Silently falling back to the default would start a browser with an open port when the
 * user believes there is none, which would bring back, behind their back, the very danger this function describes.
 */
/**
 * Returns the main checkout if root is a linked worktree of it, and root itself otherwise.
 *
 * It does not call git but reads `.git`: this code runs every time web-ext.config.ts is loaded, so it starts no
 * process. The `.git` of a linked worktree is not a directory but a one-line file,
 * `gitdir: <main>/.git/worktrees/<name>`, and the `commondir` in that directory points to the main `.git` (usually
 * `../..`). Both can be relative paths (`worktree.useRelativePaths` of git 2.48). The parent of that `.git` is the main
 * checkout.
 *
 * Anything else is root: the main checkout (`.git` is a directory), a copy unpacked from `git archive` (no `.git`), a
 * submodule (no `commondir`), a worktree of a bare repository (the common directory is not `.git`). That is the same as
 * before.
 */
export function mainCheckout(root) {
  try {
    const pointer = /^gitdir: (.+)$/m.exec(readFileSync(join(root, '.git'), 'utf8'))

    if (!pointer) {
      return root
    }

    const gitDir = resolve(root, pointer[1].trim())
    const commonDir = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())

    return basename(commonDir) === '.git' ? dirname(commonDir) : root
  } catch {
    return root
  }
}

export function resolveCdpPort(raw) {
  if (raw === undefined || raw === '') {
    return DEFAULT_CDP_PORT
  }

  if (raw === 'off' || raw === '0') {
    return null
  }

  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `The value of FIREXPORT_DEV_CDP_PORT is wrong: ${JSON.stringify(raw)}\n` +
        `It has to be a number or off. Left empty, it is the default ${DEFAULT_CDP_PORT}.`,
    )
  }

  return raw
}
