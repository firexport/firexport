import { defineWebExtConfig } from 'wxt'
import { BACKGROUND_WINDOW_ENV, DEV_START_URL, DOWNLOADS, PROFILE_ROOT, resolveCdpPort } from './scripts/dev-paths.mjs'

// Everything about how the dev browser is launched is here. `pnpm dev` (scripts/dev.mjs) only manages the lifetime of
// the browser that this configuration launches.
//
// **This file is committed.** It used to be gitignored, but then the behavior of the dev browser would exist only on
// each person's machine, with no history and no review. It contains no secrets: all paths are inside the repository
// (scripts/dev-paths.mjs), and the rest is just port numbers.
//
// **There is no network blocking (removed 2026-08-31).** Until 2026-08-31, `--host-resolver-rules` killed
// api.mixpanel.com / api.lemonsqueezy.com / api.ipify.org at the DNS level. Now what is done in this browser **goes out
// to real external servers**: with a Mixpanel token set (`.env.development`), one Export creates real Mixpanel events
// (with the test account's email in plain text), and with a stored license key, merely opening the popup sends a
// LemonSqueezy validation, whose `{valid:false}` response deletes the license in storage.sync. A clone without a token
// and a key sends neither. (The `$identify` merge disappeared from the code on 2026-08-31, together with the install UUID.)
//
// Why this file and not wxt.config.ts: WXT merges the web-ext configuration with c12, where webExt in wxt.config.ts
// takes the defaults slot and this file takes the main slot. So scalar values here (chromiumProfile,
// keepProfileChanges) win over wxt.config.ts.
//
// Arrays are the opposite. defu concatenates arrays, and Chrome lets the later of duplicate switches win, so putting
// --user-data-dir back into chromiumArgs in wxt.config.ts would silently disable the setting here. Do not put profile
// arguments there.

const cdpPort = resolveCdpPort(process.env.FIREXPORT_DEV_CDP_PORT)

// **Launches without a window, and dev.mjs opens the window in the background** (since 2026-12-15, because the dev
// browser jumped to the front while the user was working on something else). Chrome comes to the front as it shows the
// first window it opens (macOS). With `--no-startup-window` there is no window and no focus change, and URLs passed as
// arguments (including the about:blank that chrome-launcher always adds) are ignored (measured 2026-12-15 with a
// temporary profile). The window is opened by keepDevWindow in dev-extension.mjs. That works through the CDP port, so
// dev.mjs turns this flag on only when it opens the port. If `wxt` is called directly or the port is off, web-ext opens
// the window as before (and it comes to the front).
const backgroundWindow = cdpPort !== null && process.env[BACKGROUND_WINDOW_ENV] === '1'

export default defineWebExtConfig({
  // Points to the user-data-dir root. The reason for not pointing directly to the Default inside it is bootstrapping:
  // web-ext's getProfilePaths recognizes a path as a 'profile directory' only if it has `Secure Preferences`, which a
  // freshly made directory lacks, so it would treat Default as the root and create another Default inside it. Given the
  // root, profileDirName is null, so --profile-directory is not added and Chrome uses Default by itself. It ends up in
  // the same place whether or not the directory exists.
  //
  // Even when launched from a worktree, it is the profile of the main checkout (2026-10-27), so that nobody has to sign
  // in again for each worktree. PROFILE_ROOT in scripts/dev-paths.mjs decides which checkout's it is.
  chromiumProfile: PROFILE_ROOT,

  // **It is true. This one line is the reason sign-ins persist.**
  //
  // If false, web-ext copies the whole profile to a temporary directory on every run, opens that and leaves the
  // original alone. So a sign-in made there is gone on the next run. Previously only the `FIREXPORT_DEV_LOGIN=1` seed
  // mode wrote to the original, and that mode was needed again every time the session expired.
  //
  // As a side effect, copy mode also left one **profile copy with a signed-in session** in $TMPDIR per run, and web-ext
  // did not delete them (measured 2026-08-27: 21 copies, 1.3GB). With true there is no copying at all, so that leak
  // path is gone too.
  //
  // In exchange, everything written to this profile stays. The accounts signed in here must be for testing only.
  keepProfileChanges: true,

  ...(backgroundWindow ? {} : { startUrls: [DEV_START_URL] }),

  chromiumArgs: [
    ...(cdpPort ? [`--remote-debugging-port=${cdpPort}`] : []),
    ...(backgroundWindow ? ['--no-startup-window'] : []),
  ],

  // Isolates downloads under the profile.
  //
  // Caution: chrome-launcher writes Preferences as `{...existing, ...ours}`, **a shallow merge by top-level key**.
  // expandPrefs expands `download.default_directory` to `{download:{…}}`, so the top-level `download` key of this
  // profile is replaced with these two values on every run. Because of `extensions.ui.developer_mode`, which web-ext
  // always adds, the same goes for the top-level `extensions` key. Do not create settings worth keeping under
  // `download`/`extensions` other than the two values here.
  //
  // Use dot notation throughout. Mixing in nested objects makes web-ext's expandPrefs throw "Cannot set ... because a
  // value already exists at ...".
  chromiumPref: {
    'download.default_directory': DOWNLOADS,
    'download.prompt_for_download': false,
  },
})
