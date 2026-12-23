import { createHash } from 'node:crypto'
import path from 'node:path'
import { defineConfig } from 'wxt'
import { DEV_SERVER_PORT, ROOT } from './scripts/dev-paths.mjs'
import { escapeNoncharactersPlugin } from './scripts/escape-noncharacters.mjs'
import { hasGoogleApiInBuild } from './scripts/google-api-release.mjs'
import { buildJsQuery, JSQUERY_OUTPUT_DIR } from './scripts/jsquery-build.mjs'
import { collectNoticesPlugin, writeNotices } from './scripts/third-party-notices.mjs'

// SHA-256 of the Mixpanel token that must be in the release zip (project `firexport-prod`). The token itself is only in
// `.env`; only the hash is kept here.
//
// **1.4.6.1 went to the store with the token of the old project `firexport` (2026-09-17).** `.env` was right. The shell
// that ran `pnpm zip` had the old token `export`ed, and a `WXT_*` in the shell beats `.env` without a warning. The
// firefox-mv2 zip made five minutes earlier on the same day had the right token. Every event of that release went to
// the old project, and the store has no rollback.
//
// So right before the zip is made, the value that was actually baked in (`.env` merged with the shell) is checked
// against this hash, and no zip is made if they differ. `pnpm build` is not blocked: CI has no `.env` and only checks
// that bundling works, with an empty token. When the project is changed on purpose, change this value too.
const PROD_MIXPANEL_TOKEN_SHA256 = 'd6ef4c4a39a8b38000d4b3128081d92224ebffb63f534a4bae21f80f16c54fdd'

const mixpanelToken = () => process.env.WXT_MIXPANEL_PROJECT_TOKEN ?? ''
const hasProdToken = () => createHash('sha256').update(mixpanelToken()).digest('hex') === PROD_MIXPANEL_TOKEN_SHA256

/**
 * Whether this is an official build. The source is GPL, so anyone can build it. So that a build made without `.env`
 * does not use the official extension's ID, name and OAuth client or write to Firexport's server, those values go in
 * only when the maintainer's token is present. The switch on the code side is utils/officialBuild.ts.
 *
 * `pnpm dev` (development) counts as official as long as there is any token: the development browser uses the token of
 * a different Mixpanel project, and its backend is the dev one too.
 */
const isOfficialBuild = (mode: string) => hasProdToken() || (mode === 'development' && mixpanelToken() !== '')

/**
 * Folders of the packages that ended up in the bundle: the input of the notices file (scripts/third-party-notices.mjs).
 */
const bundledPackages = new Set<string>()

// The public key of the extension published in the store. In Chromium builds it becomes the `key` manifest field, which
// fixes the extension ID to `jffbbophhgjoholadeeehbkecddgajhc`, the very ID that is on the Web Store.
//
// **It is hardcoded here because it is not a secret (2026-09-16).** It goes as is into the manifest.json of the
// published `.zip`, so everyone who installed the extension has it on their disk. There is nothing to do with a public
// key: signing the CRX and uploading to the store under this ID both take the private key, and Google holds that.
//
// Before 2026-09-16 it was `WXT_EXTENSION_PUBLIC_KEY` in `.env`. It moved for three reasons:
// (1) **It is not a value that differs per environment.** dev and prod must have the same ID so that the license in
//     `storage.sync` and the install record in `storage.local` do not split. If they split, the license has to be
//     activated again, and that uses up a LemonSqueezy activation irreversibly (the monthly and yearly plans have a
//     limit of 1).
// (2) Only the CI build, which has no `.env`, produced output with a different ID. That was a side effect, not a
//     design.
// (3) A `WXT_*` exported in the shell silently beats `.env` (dotenv-expand gives process.env priority). One value less
//     handled through env means that much less room for this accident. All that is left in `.env` is the Mixpanel
//     token.
//
// It goes only into official builds (`isOfficialBuild` below). An unofficial build uses the key given in
// `WXT_EXTENSION_PUBLIC_KEY`, or has no key if none is given. The redirect URI of Google sign-in is derived from the
// extension ID, so a fork that wants to use its own OAuth client needs its own key (CONTRIBUTING.md).
const EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApFf/yQdlAlIMmm/SaObe8eU+/DDoqNeu9Nz7QTqsxAH+jjKbVogvuqyA7mKywCXcyhMJwgDl7jOFbN6mdnjvHuQCozU+CPy13ULRy7vTTMObVIh6DuFp24pHsCWQFBTAvc/WILPum1cSb2N5O1okBLZ51w08VIZavKkwc6L50HGLk3dCXGbvHe0+v5iC5RQiMwAX2FdbDJntuQ0gco35zXp3AxH19Ms4aJv4Rqy+6ELpU85Q/4g6up9EBeq64vqkFv6Fmb2AtkZvck4qYKt58JQfPFGMv5FGL4k1l2HiB5sl7plK1ZVqxwHwpGeQcGtNiW8RyXHHb4s7dlGBSoUNMQIDAQAB'

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],

  zip: {
    // The sources zip is for the AMO submission. `wxt zip -b firefox` makes it automatically along with the build;
    // reviewers use it to rebuild the bundle from source and compare. The steps to reproduce are in
    // docs/amo-review-notes.md.
    //
    // The default excludes are only node_modules / test / .output, and hidden files and directories (starting with `.`)
    // are left out entirely because dotSources is false. That is why `.env` does not leak. **Do not turn dotSources
    // on.** If it is on, the Mixpanel token goes to Mozilla. (Since 2026-09-16 the extension public key is
    // EXTENSION_PUBLIC_KEY in this file, so it is in the sources zip anyway. That is fine: it is public and already in
    // the manifest of the published Chrome build.)
    //
    // Below are the things the default excludes do not catch. `coverage/` is gitignored, but tinyglobby does not look
    // at gitignore, so unless it is listed here hundreds of HTML report files go into the zip. (Until 2026-11-23
    // `demo/`, the source of the onboarding tour, was excluded here too; it was deleted that day together with the
    // tour.) `*.log` are the logs the Firebase emulator leaves in the repository root.
    excludeSources: ['coverage/**', 'scripts/console-*', '*.log'],
  },

  // **The port is fixed** (see the header comment of DEV_SERVER_PORT in scripts/dev-paths.mjs). If it is taken, the
  // server fails instead of moving to another port. If it moved, that port would be baked into the dev background, and
  // if the service worker of the previous run is running at the next start, that worker tries to connect to the old
  // port, fails, and the UI silently does not appear in the console (2026-10-06).
  dev: {
    server: { port: DEV_SERVER_PORT, strictPort: true },
  },

  // **Does not watch the worktrees of Claude Code sessions (`.claude/worktrees/<name>/`)** (2026-10-20). The dev
  // server's watcher is Vite's chokidar and it looks at the whole repository root. So when another session edited
  // `entrypoints/meter/index.html` in its own worktree, the `pnpm dev` here printed `Changed:` →
  // `Reloaded: meter, popup`: WXT matches HTML by the end of the output file name.
  //
  // The path is anchored to the root of this checkout. With `**/.claude/**`, a dev server started inside a worktree
  // would see none of its own files (the same reason as `!.claude/**` in biome.json).
  // `vite: () => ({ server: { watch } })` does not work: WXT overwrites that spot.
  watchOptions: { ignored: [`${ROOT}/.claude/**`] },

  // **Leaves no raw Unicode noncharacters (such as U+FFFF) in the bundle** (2026-12-16, see the header comment of
  // scripts/escape-noncharacters.mjs). Chrome rejects a content script that contains such a character as "not UTF-8",
  // and then none of the extension UI appears in the console. `@codemirror/view` of the script editor brought that
  // character in.
  vite: ({ mode }) => ({
    define: { __FIREXPORT_OFFICIAL__: JSON.stringify(isOfficialBuild(mode)) },
    plugins: [escapeNoncharactersPlugin(), collectNoticesPlugin(bundledPackages)],
  }),

  hooks: {
    // The sandbox page and the SDK bundle of the script runner (2026-12-16, see the header comment of
    // scripts/jsquery-build.mjs). WXT calls this right before it copies the public files, in both dev and build; the
    // result (`.wxt/jsquery/`) is added to that list and ends up in `jsquery/` of the extension output. Chrome builds
    // only (see `sandbox` in the manifest below).
    // **`pnpm dev` does not rebundle edits to scripts/jsquery/.** Restart dev after changing it (if the input is the
    // same, the cache is used).
    'build:publicAssets': async (wxt, files) => {
      if (wxt.config.browser === 'firefox') {
        return
      }

      const built = await buildJsQuery()

      for (const file of built.files) {
        files.push({ absoluteSrc: file, relativeDest: `${JSQUERY_OUTPUT_DIR}/${path.basename(file)}` })
      }

      for (const dir of built.packages) {
        bundledPackages.add(dir)
      }
    },

    // Puts the full GPL text and the notices of the bundled packages into the release. Skipped for the dev server,
    // since its output is not given to anyone.
    'build:done': (wxt) => {
      if (wxt.config.command === 'build') {
        writeNotices({ root: ROOT, outDir: wxt.config.outDir, dirs: bundledPackages })
      }
    },

    // See the comment of PROD_MIXPANEL_TOKEN_SHA256 at the top of the file. At this point WXT has already merged `.env`
    // into process.env, so this is the same value that was inlined into the bundle.
    'zip:start': () => {
      if (hasProdToken()) {
        return
      }

      // An unofficial zip is turned on explicitly. If an empty token alone let it pass, a zip made in a worktree
      // without `.env` could go to the store. A token that is present but wrong does not pass even with this switch:
      // that is the shape of the 1.4.6.1 accident above.
      if (process.env.WXT_COMMUNITY_ZIP === '1' && mixpanelToken() === '') {
        return
      }

      throw new Error(
        'WXT_MIXPANEL_PROJECT_TOKEN is not the token of the official release. ' +
          'A value exported in the shell may have beaten .env. Run `unset WXT_MIXPANEL_PROJECT_TOKEN` and try again.\n' +
          'This check guards official store releases. To package your own build, leave WXT_MIXPANEL_PROJECT_TOKEN empty ' +
          'and run `WXT_COMMUNITY_ZIP=1 pnpm zip`.',
      )
    },
  },

  manifest: ({ browser, mode }) => {
    const isFirefox = browser === 'firefox'
    const official = isOfficialBuild(mode)
    const key = official ? EXTENSION_PUBLIC_KEY : process.env.WXT_EXTENSION_PUBLIC_KEY
    const hasOAuthClient = official || Boolean(process.env.WXT_GOOGLE_OAUTH_CLIENT_ID)

    return {
      // Only Firefox has a different name. The manifest schema of AMO caps `name` at **45 characters**
      // (`JSON_INVALID: "/name" must NOT have more than 45 characters`), while the actual value of `__MSG_extName__` is
      // 68 characters in en and 73 in de. `web-ext lint` does not resolve `__MSG_`, so it passes silently on the local
      // machine and **fails with an error at the AMO upload.** CWS accepts up to 75 characters, so the Chrome name
      // stays: a listing name that is already registered is not changed because of Firefox.
      //
      // Unofficial builds have a different name so that they do not look like the official extension (TRADEMARKS.md).
      name: !official ? 'Firexport (unofficial build)' : isFirefox ? '__MSG_extNameShort__' : '__MSG_extName__',
      description: '__MSG_extDescription__',
      default_locale: 'en',

      // `key` is for Chrome only. It fixes the extension ID. Firefox does not know this field and AMO takes the ID from
      // gecko.id, so in a Firefox build it would only ship the Chrome public key somewhere it does not belong. So it is
      // added only for Chromium browsers. What key it is and why it is committed is in the comment of
      // EXTENSION_PUBLIC_KEY at the top of the file.
      ...(isFirefox || !key ? {} : { key }),

      // The script runner (2026-12-16, stage 1). Code written by the user runs only in the blob Worker made by this
      // sandbox page. Its origin is opaque, so it has no extension APIs, cookies or storage, and it talks to the
      // outside only through the one port handed over by the content script
      // (entrypoints/app.content/firestore/jsQuery/sandboxHost.ts).
      // CSP: `'unsafe-eval'` because the SDK's protobufjs builds its encoders with `Function`; `worker-src blob:`
      // because a blob Worker is made for each run; `script-src … blob:` because that Worker loads the SDK bundle from
      // a blob URL (the reasons are in the header comment of scripts/jsquery/sandbox.ts).
      // `connect-src 'none'`: all HTTP of the Worker goes out through the port. This makes the browser, too, block code
      // from calling fetch directly (which is already blocked inside the Worker).
      // Firefox does not have it (nor the bundle, see `build:publicAssets` above).
      ...(isFirefox
        ? {}
        : {
            sandbox: { pages: ['jsquery/jsquery.html'] },
            content_security_policy: {
              sandbox:
                "sandbox allow-scripts; script-src 'self' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none';",
            },
          }),

      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                // **Cannot be changed once it has been uploaded to AMO.** This string is the extension ID on the
                // Firefox side. It could be edited freely before the first submission; after that it is fixed.
                //
                // Without it `storage.sync` is completely dead in temporary installs (`web-ext run`, about:debugging).
                // The license key lives there, so advanced does not turn on. A signed install works because AMO assigns
                // an ID, but then the manual MV2 check would run under conditions different from production.
                // There are only two formats: a GUID in braces, or something in the "shape" of an email
                // (`^[a-zA-Z0-9-._]*@[a-zA-Z0-9-._]+$`, at most 80 characters). The latter is not a real email: no mail
                // is sent to it and the domain does not have to exist. An empty local part is accepted by the `*` of
                // the regular expression (measured with addons-linter).
                id: official ? '@firexport.jerrybaba' : '@firexport.unofficial',

                // 140 (desktop) is the first version that actually reads data_collection_permissions. Below it the key
                // is ignored, so the extension installs without a consent screen. Mozilla recommends 140 or later for
                // new extensions. This is the first submission, so there are no existing installs and nothing is lost
                // by cutting off older versions.
                strict_min_version: '140.0',

                // Since 2025-11-03 AMO does not accept a new extension without this key. The values listed here become
                // the text of the consent screen at install time as they are, so this must be **the list of what the
                // code actually sends out**, not marketing copy.
                //
                // The evidence is in:
                // - `entrypoints/background/analytics/track.ts` (the order in which one event goes out), `identity.ts`
                //   (installed), `analytics/purchase.ts` (purchased), `app.content/firestore/useApp.tsx` (export).
                // - `app.content/views.ts` and `popup/main.tsx` (page_view and ui_view, 2026-09-17).
                // - `uninstall.ts` (the install ID in the URL of the uninstall page, 2026-09-21).
                // - `onboarding.ts` (the install ID in the URL of the welcome page opened right after install,
                //   2026-09-22; the same parameter as the uninstall page, so no new category).
                // - `meter/App.tsx` (ui_view of the read meter extension page, 2026-09-26; it opens as a tab, so
                //   $current_url is attached, but the query is stripped from extension page URLs:
                //   message/analytics.message.ts. No new category).
                // - `app.content/auth/useApp.tsx` (export of Authentication > Users, 2026-09-29,
                //   `screen: 'auth_users'`. It sends only counts and verdicts, never user rows, UIDs, emails, search
                //   text or verdict samples. Failure reasons are a closed set. No new category).
                // - `app.content/rules/useApp.tsx` (export of Firestore > Rules, 2026-09-30,
                //   `screen: 'firestore_rules'`, `format: 'rules'`. It sends only the line count and the verdict, never
                //   the text of the rules. Failure reasons are a closed set. No new category).
                // - `app.content/indexes/useApp.tsx` (export of Firestore > Indexes, 2026-09-30,
                //   `screen: 'firestore_indexes'`, `index_view`. It sends only counts and verdicts, never collection
                //   groups, field paths or index IDs. The index list received over the bridge does not leave this
                //   device. Failure reasons are a closed set. No new category).
                // - `background/message/feedback.message.ts`, which is not analytics (the feedback form of the popup,
                //   2026-10-06: the text the user wrote and sent by pressing Send, the chosen topic, an email if they
                //   want, version, browser and language, and the install UUID only with consent, all to our Firestore).
                //
                // Cloud save (`background/cloudBackup/`, 2026-11-03; it goes to our Firestore for every Google
                // account signed in to Firexport) needs no new category either: the Google account email in the path is under
                // personallyIdentifyingInfo, field names and values of quick queries under websiteContent, and the
                // project ID under browsingActivity. Asking the console's Gemini for a quick query name (2026-12-11,
                // `app.content/firestore/quickQuery/consoleGemini.ts`) has no destination of ours: the lines of the
                // query are written into the input of the console's own Gemini, and it is the console that sends them
                // (with auto-send, we press the console's send button). Asking it to turn the words typed in the field
                // above the quick query list into a query (same day, `quickQuery/questionStore.ts`) takes the same
                // path: the collection ID, the field names seen on that screen and the typed words are written in, and
                // the query in the answer runs on that screen.
                // This is recorded in docs/amo-review-notes.md. docs/analytics.md has the same list in plain words. The
                // two view events need no new category: the URL is under browsingActivity below, the email under
                // personallyIdentifyingInfo, and the usage record under technicalAndInteraction.
                data_collection_permissions: {
                  required: [
                    // The email of the account signed in to the console goes out in plain text, as the account_email
                    // property and as $email of the profile (before 2026-09-12 it was the distinct_id). The distinct_id
                    // is the install UUID, which is in this category too (docs/analytics.md).
                    // Emails and phone numbers of **end users** read in Authentication > Users (2026-09-29) do not
                    // leave this device: they go only to the bridge (same window) and to the file the user saves.
                    'personallyIdentifyingInfo',

                    // $current_url (the console URL, which contains the project ID and the collection path). Since
                    // 2026-09-17 the URL of **every page of the console** goes out as page_view, not only at export
                    // time (30 a day per install, UTC days). The URL of the Authentication users screen is
                    // `/project/{p}/authentication/users`, and the search text is not in the URL (measured
                    // 2026-09-29). The URL of the query builder screen contains the `scopeName` and `query` the console
                    // wrote when it ran the query, and it goes out in page_view and in every event of that screen
                    // (including console_tool of quick queries, 2026-10-23), **with the filter values masked**
                    // (2026-12-23, maskQueryInUrl in utils/consoleQuery.ts). The page title is no longer sent
                    // (2026-12-23).
                    'browsingActivity',

                    // integrity_samples: **document IDs and field names** of up to three rows, only when integrity is
                    // not ok. Until 2026-12-23 the contents of one row and its document went along
                    // (integrity_row / integrity_document). A raw error message (failure_reason) can still contain a
                    // piece of a document. Only the export of the Standard query builder carries query (its filter
                    // values masked) and scopeName **as properties** (the exports of the Enterprise editor and of
                    // Authentication users do not, and the export of Authentication users has no verdict samples
                    // either, 2026-09-29). In the tab URL of the query builder screen they always go along: see
                    // browsingActivity above.
                    'websiteContent',

                    // Looks up the public IP at api.ipify.org and sends it with the event. Mixpanel derives the region
                    // from it.
                    'locationInfo',
                  ],

                  // `technicalAndInteraction` **cannot go into required**: the Mozilla schema pins it as optional only.
                  // The user can turn an optional one off on the install screen and in about:addons, and the extension
                  // has to respect that. That gate is in `entrypoints/background/dataCollection.ts`. **If only this
                  // place is changed and not that file, the declaration and the behavior diverge.**
                  //
                  // Turning it off turns off **all analytics** (2026-09-12): the install UUID, usage events and
                  // purchase records are all in this category ("extension usage"), so when it is refused there is
                  // nothing to use as the distinct_id. Before that, only technical properties such as $os and count_*
                  // were dropped and the rest was sent.
                  optional: ['technicalAndInteraction'],
                },
              },

              // The minimum Android version that pairs with desktop 140. Android reads the same key from 142, so
              // without this lint warns with `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION`, meaning "Android 140 has
              // no consent screen". Nobody is going to use the Firebase Console on Android, but the manifest has no way
              // to prevent the install, so it is cut off at **the first version that shows the consent screen**.
              gecko_android: {
                strict_min_version: '142.0',
              },
            },
          }
        : {}),

      // `identity` is the permission for `identity.launchWebAuthFlow`, which gets an OAuth token from the user's Google
      // account. One switch in scripts/google-api-release.mjs decides which builds get it. **Since 2026-10-21 (1.4.14)
      // it is `'all'`, so every build has it.** Before that it was `'dev'` (dev builds only) from 2026-10-12 to 10-14
      // and on 10-20, and `'off'` from 2026-10-14 to 10-20 (hidden while waiting for the Google OAuth app
      // verification). It reached production late because the review can reject a permission that is submitted but not
      // used (the unused permissions policy of CWS), so it waited until the feature on that path (import) went out to
      // everyone. Before the change, `management.getPermissionWarningsByManifest` was used to measure whether the list
      // of warnings is the same for the prod manifests before and after (2026-10-21: both had the single host warning;
      // the control with `tabs` gained "Read your browsing history").
      // In a build without the permission there is no `browser.identity`, so that whole path is
      // `google_api_unavailable`.
      // Unofficial builds get it only when they were given their own OAuth client
      // (entrypoints/background/google/clientId.ts).
      permissions: hasGoogleApiInBuild(mode) && hasOAuthClient ? ['storage', 'identity'] : ['storage'],
      host_permissions: [
        'https://api.mixpanel.com/*',
        'https://api.lemonsqueezy.com/*',
        // Added to count the console tabs that were open at the moment of install (2026-09-21,
        // background/analytics/consoleTabs.ts). The url filter of `tabs.query({ url })` works only with the `tabs`
        // permission or with host permission for that URL.
        //
        // **The `tabs` permission is not used.** It would add the "Read your browsing history" warning, and when an
        // update adds warnings Chrome **disables every existing install** until the user approves again. For this host,
        // the matches of content_scripts already shows the same warning ("Read and change your data on
        // console.firebase.google.com"), so no warning is added. Passing the manifests from before and after to
        // `management.getPermissionWarningsByManifest` gave the same list of warnings.
        'https://console.firebase.google.com/*',
      ],
      web_accessible_resources: [
        {
          resources: ['interceptor.js'],
          matches: ['https://console.firebase.google.com/*'],
        },
        {
          // The UI injected into the console shows the logo (ui/FirexportLogo.tsx). For a content script to load an
          // extension asset with <img>, the asset has to be listed here; otherwise the image silently does not appear.
          //
          // **Why the logo is not redrawn as inline SVG**: it is a brand mark, and an approximation of it would simply
          // be a different logo. The one real asset is used.
          //
          // matches is narrowed to the console. A web accessible resource lets the matching pages detect whether the
          // extension is installed, but this extension already exposes interceptor.js to the same host, so there is no
          // new exposure.
          resources: ['icon/128.png'],
          matches: ['https://console.firebase.google.com/*'],
        },
        // The script sandbox page: it has to be listed here to be opened as an iframe in the console tab. The SDK
        // bundle (`jsquery/firestore.js`) is not listed, because the sandbox page loads it from the extension origin.
        // The console can already detect the install through interceptor.js.
        ...(isFirefox
          ? []
          : [{ resources: ['jsquery/jsquery.html'], matches: ['https://console.firebase.google.com/*'] }]),
      ],
    }
  },
})
