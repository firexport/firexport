# Architecture

This page is for someone who has never seen the code. It covers the parts, how data moves between them, and which files have to change together.

**Read the comments.** They hold most of the reasons behind odd-looking code, often with the date something was observed in the real console.

If this page and the code disagree, the code is right.

## Contents

- [What Firexport is](#what-firexport-is)
- [Runtime parts](#runtime-parts)
- [How data gets from the console to a file](#how-data-gets-from-the-console-to-a-file)
- [Basic and Advanced](#basic-and-advanced)
- [Console screens and how each is captured](#console-screens-and-how-each-is-captured)
- [Script runner](#script-runner)
- [Writes and Google sign-in](#writes-and-google-sign-in)
- [Storage and what stays on the device](#storage-and-what-stays-on-the-device)
- [License gate](#license-gate)
- [Build](#build)
- [Tests and console checks](#tests-and-console-checks)
- [Directory map](#directory-map)
- [Contracts that break silently](#contracts-that-break-silently)

## What Firexport is

Firexport is a browser extension for the Firebase Console. It adds buttons and dialogs to the console's own pages: export, import, document editing, quick queries, charts, a script editor and more.

It has no server between you and Firebase. It works from three sources:

1. What the console has drawn on the page.
2. The responses the console itself received.
3. Google's APIs, with your own Google account, for features that write or that read more than the console did.

The first two are not a public API. Google can change them at any time. Much of the code exists to notice that and to stop, instead of writing a wrong file.

It is built with [WXT](https://wxt.dev), React and TypeScript. The Chrome build is Manifest V3. The Firefox build is Manifest V2 and has no script runner.

## Runtime parts

```
 Firebase Console tab
 ┌───────────────────────────────────────────────────────────────┐
 │  page context               content script                    │
 │  ┌──────────────┐  window   ┌─────────────────────────────┐   │
 │  │ interceptor  │ ────────► │ caches, UI, export, dialogs │   │
 │  │ (fetch, XHR) │ message   └──────┬──────────────┬───────┘   │
 │  └──────────────┘                  │ port         │           │
 │                             ┌──────▼───────┐      │           │
 │                             │ script       │      │           │
 │                             │ sandbox      │      │           │
 │                             │ (iframe +    │      │ runtime   │
 │                             │  worker)     │      │ message   │
 │                             └──────────────┘      │           │
 └───────────────────────────────────────────────────┼───────────┘
                                                     ▼
   popup, meter page  ─── runtime message ───►  background ───► network
```

| Part | Entry point | What it does |
|---|---|---|
| Content script | [`entrypoints/app.content/index.ts`](../entrypoints/app.content/index.ts) | Runs on every page of `console.firebase.google.com`. Receives captured data, mounts the UI, reads tables, writes files |
| Interceptor | [`entrypoints/interceptor/index.ts`](../entrypoints/interceptor/index.ts) | Runs in the page's own context. Wraps `fetch` and `XMLHttpRequest`, copies a few known responses and posts them to the content script |
| Background | [`entrypoints/background/index.ts`](../entrypoints/background/index.ts) | Makes every network request of the extension. Holds Google tokens, the license, the analytics queue and cloud save |
| Popup | [`entrypoints/popup/App.tsx`](../entrypoints/popup/App.tsx) | Settings, account, license, news, feedback |
| Meter page | [`entrypoints/meter/App.tsx`](../entrypoints/meter/App.tsx) | A full tab with charts of the Firestore reads that Firexport counted |
| Script sandbox | [`scripts/jsquery/sandbox.ts`](../scripts/jsquery/sandbox.ts) | Chrome only. Runs the scripts you write, away from the console and from the extension's privileges |

### Content script

It starts at `document_start`. Its first jobs are to listen for window messages and to inject the interceptor, before the console sends its first request.

The console is a single-page app, so there is no page load to rely on. The content script has 16 **mount gates**. Each gate looks after one place in the console, for example "the query result" or "the rules tab". All gates run when the page is ready and again on each URL change. A gate:

1. checks whether the page is its page
2. waits for an element the console draws, its **anchor**
3. checks the URL again after every `await`, because the user may have moved on
4. mounts a React app in a shadow root next to the anchor
5. removes it when the page changes

Most gates are in [`firestore/checkAndRender.tsx`](../entrypoints/app.content/firestore/checkAndRender.tsx). Moves inside the console go through [`consoleRouter.ts`](../entrypoints/app.content/consoleRouter.ts).

### Interceptor

An extension's content script cannot see the page's network calls. So [`interceptor/index.ts`](../entrypoints/interceptor/index.ts) runs in the page itself. It passes each response to four small interceptors. Each one matches exact hosts, methods and paths, and ignores everything else.

It never changes a request or a response. It never forwards request headers, query strings or API keys. Everything it sees goes to the content script with `window.postMessage`.

Any script on the page could post a similar message. So the receivers check the shape and cap the size of what arrives, and no message received this way may start a write.

### Background

[`message/index.ts`](../entrypoints/background/message/index.ts) joins one handler map per topic. A message has a `type` and `data`. A reply has `data` and `error`. Handlers for Google calls also check who is asking: only the extension's own pages or the top frame of a console tab.

The content script does no networking of its own. What the background sends and where is listed in [analytics.md](analytics.md).

## How data gets from the console to a file

This is the path for the Standard query builder. The other screens are variations of it.

1. The console asks Firestore for data. The interceptor copies the response and posts it.
2. [`saveData.tsx`](../entrypoints/app.content/firestore/saveData.tsx) puts the streamed `Listen` response back together, and [`runQuery.ts`](../entrypoints/app.content/firestore/runQuery.ts) reads the `:runQuery` response. Both store documents in `documentById` in [`store.ts`](../entrypoints/app.content/firestore/store.ts). The key is the full document name. The value is the raw Firestore value, not a converted one.
3. You press Export. If the file will be large, the browser's save dialog opens first. Browsers allow that dialog only directly after a click, so nothing may be awaited before it.
4. [`util.ts`](../entrypoints/app.content/firestore/util.ts) walks through the result table page by page and reads the rows from the page.
5. [`merge.ts`](../entrypoints/app.content/firestore/merge.ts) looks up each row's document in the cache. On Advanced it replaces the row with the exact values.
6. Rows are written as they come, either to the open file or into memory. A file is streamed when its estimated size is above 25 million characters. If the size cannot be estimated, the limit is 10,000 rows. Firefox does not offer the save dialog, so it always uses memory.
7. The result is checked. The number of rows should match the number in the console's page counter, and every row should have found its document. If your file is affected, you get a notice that says so.

The main function is in [`firestore/useApp.tsx`](../entrypoints/app.content/firestore/useApp.tsx).

Some situations stop the export instead of risking a wrong file. Examples: the browser has translated the page, the table jumped to another page while it was read, or the captured run is not the one on screen.

Formats are CSV and JSON. The export settings choose variants: a different delimiter or flattened maps for CSV, and an array, JSON Lines, a map by document ID or YAML for JSON. There is also a JSON format that keeps Firestore types ([`typedJson.ts`](../entrypoints/app.content/firestore/typedJson.ts)). The settings live in [`utils/exportOptions.ts`](../utils/exportOptions.ts).

## Basic and Advanced

The code says `basic` and `advanced`. The user sees **Free** and **Pro**.

| | Basic | Advanced |
|---|---|---|
| Source | The table on the page | The responses the console received |
| Values | The text the console drew. Long values are cut, and dates are in the console's language | Exact values and types |
| Fields | The columns the console drew. It draws a limited number | All fields of each document |
| Network copy | Not used for the values. Used to check the file and to count differences | Used for the values |

In the query builder, Advanced still walks the table. The table decides which rows are in the result and in what order. The cache only supplies the values. The Authentication screen works the same way and matches rows by user ID. In the Enterprise query editors, for indexes and for query insights, Advanced writes the captured response directly, after checking that it belongs to what is on screen.

A Free user gets Advanced output in one chosen project, the **active project**. See [License gate](#license-gate).

## Console screens and how each is captured

| Screen | Code | Basic | Advanced |
|---|---|---|---|
| Firestore, Standard query builder | [`firestore/`](../entrypoints/app.content/firestore) | Table | `Listen` stream and `:runQuery`, merged by document name |
| Firestore, Enterprise query editor (Native) | [`pipeline.ts`](../entrypoints/app.content/firestore/pipeline.ts), [`pipelineCells.ts`](../entrypoints/app.content/firestore/pipelineCells.ts) | Table | The last whole run: `StreamPipelineRows`, or `:executePipeline` in older consoles |
| Firestore, Enterprise query editor (MongoDB) | the same, plus [`mongo.ts`](../entrypoints/app.content/firestore/mongo.ts) | Table | The same run, written like MongoDB Compass does |
| Firestore, panel view (no export) | [`panelDoc.ts`](../entrypoints/app.content/firestore/panelDoc.ts), [`documentList.ts`](../entrypoints/app.content/firestore/documentList.ts) | Copy uses the `Listen` stream, or the page if there is no captured document | The same. The list of document IDs is captured for "go to document" |
| Firestore, script view | [`firestore/jsQuery/`](../entrypoints/app.content/firestore/jsQuery) | Not captured | The result of your own script |
| Firestore, rules | [`rules/`](../entrypoints/app.content/rules) | The text in the editor | The same. There is no difference between plans |
| Firestore, indexes | [`indexes/`](../entrypoints/app.content/indexes) | Table | The index and field lists, written as `firestore.indexes.json` |
| Firestore, query insights | [`queryInsights/`](../entrypoints/app.content/queryInsights) | Table | The insights response |
| Authentication, users | [`auth/`](../entrypoints/app.content/auth) | Table | `accounts:query` and `accounts:lookup`, merged by user ID |

Notes:

- **Pipeline values can be cut.** The newer `StreamPipelineRows` response holds display values, and long ones are shortened. Export then offers to read those documents again with your Google account ([`pipelineOriginals.ts`](../entrypoints/app.content/firestore/pipelineOriginals.ts)).
- **Rules are not captured from the network.** [`rules/editorText.ts`](../entrypoints/app.content/rules/editorText.ts) selects everything in the console's editor and triggers a copy event that never reaches the clipboard.
- **User records are filtered in the interceptor.** Only the fields listed in [`utils/authUsers.ts`](../utils/authUsers.ts) are passed on. The password hash is not one of them.
- **The read meter** ([`readMeter.ts`](../entrypoints/app.content/firestore/readMeter.ts)) counts documents in the responses the interceptor sees. It stores counts, not contents.
- **Charts** ([`firestore/chart/`](../entrypoints/app.content/firestore/chart)) use the result that is already captured.

The exact requests are listed at the top of each interceptor: [`firestore`](../entrypoints/interceptor/firestore.interceptor.ts), [`auth`](../entrypoints/interceptor/auth.interceptor.ts), [`indexes`](../entrypoints/interceptor/indexes.interceptor.ts), [`queryInsights`](../entrypoints/interceptor/queryInsights.interceptor.ts).

## Script runner

The script view runs your JavaScript with the real `@google-cloud/firestore` SDK, in Chrome only.

1. [`runner.ts`](../entrypoints/app.content/firestore/jsQuery/runner.ts) starts a run from the editor in the console tab.
2. [`sandboxHost.ts`](../entrypoints/app.content/firestore/jsQuery/sandboxHost.ts) keeps a hidden iframe with a sandboxed extension page. The two talk over a private message port.
3. The page starts a new worker for each run. The page's content security policy forbids network access.
4. The SDK inside the worker sends an HTTP request. It travels as a message: worker, sandbox, content script, background.
5. [`firestoreFetch.ts`](../entrypoints/background/google/firestoreFetch.ts) in the background checks it. Only document requests to `firestore.googleapis.com`, for the project and database of the run, are allowed. A read-only run cannot write. Then the background adds the Google token and sends it.

The token never leaves the background. The message types are in [`protocol.ts`](../entrypoints/app.content/firestore/jsQuery/protocol.ts).

## Writes and Google sign-in

The console's own session cannot be used from an extension. Features that write, or that read more than the console did, use an OAuth token for your Google account.

- [`google/oauth.ts`](../entrypoints/background/google/oauth.ts) gets the token with `identity.launchWebAuthFlow`. There is no refresh token. When the token expires after an hour, it is renewed without a window if possible.
- Scopes are asked for when a feature first needs them.
- [`google.message.ts`](../entrypoints/background/message/google.message.ts) is the only way in. It decides the scopes itself, and it opens a consent window only from a user's click.
- The API calls are in [`background/google/`](../entrypoints/background/google).
- An OAuth client belongs to one extension ID. A build of your own needs its own client. See [CONTRIBUTING.md](../CONTRIBUTING.md#forks). The official client is registered for the Chrome extension only, so these features do not work in Firefox yet.

A few edits are done through the console's own dialogs instead, by filling in its form.

Features that ask Gemini use the console's own Gemini panel ([`consoleGemini.ts`](../entrypoints/app.content/firestore/quickQuery/consoleGemini.ts)). Firexport has no AI service of its own.

## Storage and what stays on the device

| Where | What | How long |
|---|---|---|
| Memory of the console tab | Captured documents, pipeline runs, user records, indexes, query insights | Until the tab closes or reloads |
| `storage.session` | Google and Firebase tokens. Only the background reads them | Until the browser closes |
| `storage.local` | Settings, quick queries, script code, the learned database structure, connected accounts and their scopes, read counts (30 days), the install ID, the analytics queue, cloud save state | Until the extension is removed |
| `storage.sync` | License key and activation, with pass start and expiry. The browser may sync this to your other computers | Until deactivated or removed |

Captured data and exported files are not uploaded. When an export fails its own check, [a few document IDs and field names](analytics.md#the-sample-sent-when-a-check-fails) go into the usage event, without values. Settings and quick queries are copied to the cloud when you are signed in. [analytics.md](analytics.md) has the full list of what is sent.

The keys are defined next to their types, mostly in [`utils/`](../utils).

## License gate

There are two questions: does this browser have a valid license, and may this project use the feature?

- [`licenseStore.ts`](../entrypoints/background/licenseStore.ts) and [`license.message.ts`](../entrypoints/background/message/license.message.ts) read the stored license and check it with Lemon Squeezy. A stored key is removed only if Lemon Squeezy says that it is not valid. A network error does not remove it.
- [`utils/pass.ts`](../utils/pass.ts) handles passes, which last 72 hours from activation.
- [`licenseGate.ts`](../entrypoints/app.content/licenseGate.ts) checks again at the moment of a click, because a pass can end while a tab is open.
- [`projectPlan.ts`](../entrypoints/app.content/plan/projectPlan.ts) answers the second question. With a license, every project is open. Without one, a user picks one active project, where everything works. In other projects the buttons are visible, and pressing one opens the plan dialog.

If the state cannot be read, the feature is not blocked, but output is Basic. For calls to Google's APIs the background checks the project again itself.

The gate runs in the extension, so anyone can remove it from their own build. That is expected under the GPL.

`pnpm dev:advanced on` turns Pro on in a dev browser ([`dev-advanced.mjs`](../scripts/dev-advanced.mjs), [`devLicense.ts`](../entrypoints/background/devLicense.ts)). Production builds do not contain that code path.

## Build

`pnpm build` runs WXT with [`wxt.config.ts`](../wxt.config.ts). The output is `.output/chrome-mv3` and, for `pnpm build:firefox`, `.output/firefox-mv2`. Four things are unusual.

**The script runner bundle.** [`scripts/jsquery-build.mjs`](../scripts/jsquery-build.mjs) builds the sandbox page, its script and the Firestore SDK separately from the rest. The SDK is written for Node.js, so the build replaces some modules with small stand-ins from [`scripts/jsquery/shims/`](../scripts/jsquery/shims). The result is cached in `.wxt/jsquery/` and copied into the output. `pnpm dev` does not watch these files. Restart it after a change in `scripts/jsquery/`.

**Patched packages.** pnpm applies five patches on install. [`patches/README.md`](../patches/README.md) says what each one does. Three are for the SDK bundle, and the build stops if the `google-gax` patch is missing. The WXT patch makes URL changes arrive only after the console has finished moving. The `domutils` patch only keeps `pnpm lint:firefox` working with the version that has the security fixes. A patch belongs to one exact version. If you update the package, renew the patch and run `pnpm jsquery:smoke`.

**Character escaping.** Chrome refuses to load a content script that contains certain Unicode characters, and then no UI appears at all. [`escape-noncharacters.mjs`](../scripts/escape-noncharacters.mjs) escapes them.

**The official switch.** A build with the maintainer's analytics token is the official one. Every other build has no analytics and none of the project's servers. See [`utils/officialBuild.ts`](../utils/officialBuild.ts) and [analytics.md](analytics.md#self-built-copies).

`pnpm zip` packages a release and checks that the right token is inside. For your own package use `WXT_COMMUNITY_ZIP=1 pnpm zip`.

### GitHub releases

Each version that the Chrome Web Store publishes gets a [release](https://github.com/firexport/firexport/releases), so that people who watch the repository hear about it. Releases start with 2.1.0, the first version with public code.

- The tag is `v` and the version, on the commit the store package was built from.
- The notes are the version's entry in the [changelog](https://firexport.dev/changelog/), in Markdown, with a link to it. A version with four numbers has no entry there, so its notes are written for the release.
- The store package is not attached. It is the official build, with the maintainer's configuration in it. The release has the source code, and the store has the extension.

```bash
gh release create v<version> --target <commit> --title "Firexport <version>" --notes-file <notes.md>
```

## Tests and console checks

**Unit tests** are in [`test/`](../test), in one flat folder, named after the module they cover. They use recorded console responses from [`test/fixtures/`](../test/fixtures) and a fake browser API. `pnpm check` runs lint, types and all tests.

Unit tests cannot tell you whether the real console still looks the way the code expects. For that there are scripts that attach to the browser started by `pnpm dev`:

| Command | What it does |
|---|---|
| `pnpm console:check` | Reads the open console tab and compares selectors, style variables and the interceptor with [`console-contract.baseline.json`](../scripts/console-contract.baseline.json). It clicks nothing. Exit code 0 is a match, 1 a difference, 2 "could not check", 3 wrong usage |
| `pnpm console:check --surface auth` | The same for the Authentication screen, with [its own baseline](../scripts/console-contract.auth.baseline.json) |
| `pnpm console:snapshot` | Writes the current state as the new baseline. Look at the difference before you commit it |
| `pnpm console:export` | Presses Export for real and checks the downloaded file |

They cover the query view and the Authentication screen, not every screen. After changing another screen, try it by hand.

`pnpm jsquery:smoke` runs the script runner's SDK bundle against the Firestore emulator.

In the field, the extension reports when it can no longer read a known place in the console. See [console-change-alerts.md](console-change-alerts.md).

## Directory map

```
entrypoints/
  app.content/          content script
    index.ts            message receivers, mount gates
    auth/               Authentication > Users: export, details, add, edit, import, table columns
    firestore/          Firestore data screens: capture, export, panel view, read meter
      chart/            result charts
      edit/             document editing
      explainGemini/    questions to Gemini about query explain
      history/          document history
      import/           document import
      jsQuery/          script view
      listFields/       fields shown in panel lists
      quickQuery/       saved queries, questions in plain language
      rename/           renaming documents and collections
      schema/           learned structure of a database
    import/             import dialog shared by Firestore and Authentication
    indexes/            index export
    plan/               active project, plan dialogs
    queryInsights/      query insights export
    rules/              rules export
    ui/                 shared components
  background/
    analytics/          events, queue, profile
    api/                Mixpanel, Lemon Squeezy
    cloudBackup/        cloud save
    google/             OAuth, Firestore, Identity Toolkit, project list
    message/            one handler file per topic
  interceptor/          page-context response capture
  meter/                read meter page
  popup/                toolbar popup
utils/                  types, storage keys and pure functions shared by all parts
  i18n/messages/        user-facing text in nine languages
scripts/                dev browser, build steps, console checks, seed data
  jsquery/              source of the script sandbox
patches/                pnpm patches
public/                 icons, fonts, store text (_locales)
firebase/backups/       access rules of the cloud save database
test/                   tests, fixtures, helpers
docs/                   documentation
```

## Contracts that break silently

Most of these pairs are not connected by an import or a type. If you change one side only, everything still compiles, and often the tests still pass.

| One side | Other side | What happens if they differ |
|---|---|---|
| Message keys posted in [`interceptor/`](../entrypoints/interceptor) | Receivers in the content script: [`saveData.tsx`](../entrypoints/app.content/firestore/saveData.tsx), [`runQuery.ts`](../entrypoints/app.content/firestore/runQuery.ts), [`pipeline.ts`](../entrypoints/app.content/firestore/pipeline.ts), [`documentList.ts`](../entrypoints/app.content/firestore/documentList.ts), [`auth/capture.ts`](../entrypoints/app.content/auth/capture.ts), [`indexes/capture.ts`](../entrypoints/app.content/indexes/capture.ts), [`queryInsights/capture.ts`](../entrypoints/app.content/queryInsights/capture.ts) | Nothing is captured. Advanced loses its exact values |
| Cache key written in [`saveData.tsx`](../entrypoints/app.content/firestore/saveData.tsx) and [`runQuery.ts`](../entrypoints/app.content/firestore/runQuery.ts) | Key built from the row and the URL in [`util.ts`](../entrypoints/app.content/firestore/util.ts) (`documentKeyOf`, `readDatabasePrefix`) | Rows no longer find their documents |
| Selectors and label patterns in [`util.ts`](../entrypoints/app.content/firestore/util.ts), [`consoleEditor.ts`](../entrypoints/app.content/firestore/consoleEditor.ts), [`panelDoc.ts`](../entrypoints/app.content/firestore/panelDoc.ts), [`rules/editorText.ts`](../entrypoints/app.content/rules/editorText.ts), [`indexes/page.ts`](../entrypoints/app.content/indexes/page.ts), [`queryInsights/page.ts`](../entrypoints/app.content/queryInsights/page.ts), [`auth/usersPage.ts`](../entrypoints/app.content/auth/usersPage.ts) | Google's markup | The UI does not appear, or a table is read wrongly |
| Console style variables used in [`style.scss`](../entrypoints/app.content/firestore/style.scss) | Google's styles, and the baseline of `console:check` | Wrong colors, mostly in dark mode |
| Shadow host names and the `isModifiedByFirexport` flag | [`console-probe.mjs`](../scripts/console-probe.mjs), [`console-auth-probe.mjs`](../scripts/console-auth-probe.mjs) | `console:check` reports a false difference |
| Message `type` strings in [`utils/index.ts`](../utils/index.ts), [`utils/googleApi.ts`](../utils/googleApi.ts), [`utils/cloudBackup.ts`](../utils/cloudBackup.ts) | Handler names in [`background/message/`](../entrypoints/background/message) | "unknown req type" at run time |
| Storage key names and shapes | Every part that reads them, and data that users already have stored | Settings disappear after an update |
| [`protocol.ts`](../entrypoints/app.content/firestore/jsQuery/protocol.ts) | [`sandbox.ts`](../scripts/jsquery/sandbox.ts), [`worker.ts`](../scripts/jsquery/worker.ts), [`firestoreFetch.ts`](../entrypoints/background/google/firestoreFetch.ts) | The types are shared, but the sandbox is built separately. During `pnpm dev` an old sandbox can run against new code. Restart after a change |
| Output path of [`jsquery-build.mjs`](../scripts/jsquery-build.mjs) | `sandbox` and `web_accessible_resources` in [`wxt.config.ts`](../wxt.config.ts), [`sandboxHost.ts`](../entrypoints/app.content/firestore/jsQuery/sandboxHost.ts) | The script view cannot start |
| Record shape and retention in [`utils/cloudBackup.ts`](../utils/cloudBackup.ts) and [`remote.ts`](../entrypoints/background/cloudBackup/remote.ts) | [`firebase/backups/firestore.rules`](../firebase/backups/firestore.rules) | The server refuses every save |
| `data_collection_permissions` in [`wxt.config.ts`](../wxt.config.ts) | [`dataCollection.ts`](../entrypoints/background/dataCollection.ts) and what is really sent | The consent shown in Firefox is wrong |
| Event and property names in [`views.ts`](../entrypoints/background/analytics/views.ts) and the export code | [analytics.md](analytics.md), and saved reports | The documentation is wrong, and reports lose data |
| Place names in [`utils/consoleMiss.ts`](../utils/consoleMiss.ts) | The server that receives them, in [firexport/functions](https://github.com/firexport/functions) | Reports are refused |
| URL parameters in [`onboarding.ts`](../entrypoints/background/onboarding.ts) and [`uninstall.ts`](../entrypoints/background/uninstall.ts) | The website | The page cannot tell which install it is |
| File names in [`.github/ISSUE_TEMPLATE/`](../.github/ISSUE_TEMPLATE), the field IDs `what`, `screen`, `version` and `browser` of the bug form, and the options of its `screen` | [`utils/github.ts`](../utils/github.ts), and `data/config/github.ts` in [firexport/landing](https://github.com/firexport/landing) | The feedback links open an empty issue, or the form is not filled in |
| Extension key in [`wxt.config.ts`](../wxt.config.ts), which sets the extension ID | The redirect address registered for the OAuth client in [`clientId.ts`](../entrypoints/background/google/clientId.ts) | Google refuses the sign-in |
| Storage keys in [`devLicense.ts`](../entrypoints/background/devLicense.ts) | [`dev-advanced.mjs`](../scripts/dev-advanced.mjs) | `pnpm dev:advanced` does nothing |
| Package versions in [`package.json`](../package.json) | File names in [`patches/`](../patches) | The install fails, or the patch no longer applies |

Some of these have a safety net. The tests named `interceptor.*.test.ts` pin the message keys. [`cloud-backup-rules-table.mjs`](../scripts/cloud-backup-rules-table.mjs) checks the cloud save rules against the Firestore emulator, but you have to run it by hand.
