# AMO source code submission — reviewer notes

## Why source code is provided

The submitted add-on is bundled and minified by [WXT](https://wxt.dev) (Vite).
The source it is built from is attached as a separate sources ZIP.

## License

The add-on is free software under the **GNU General Public License, version 3 or later**
(GPL-3.0-or-later). That covers the attached sources ZIP and the public repository,
<https://github.com/firexport/firexport>; the full text is the `LICENSE` file at the root of both.

## Build environment

| | |
|---|---|
| OS used for the official build | macOS 26.6 (arm64). Any OS with the tool versions below should give the same output. |
| Node.js | 22.18.0 (the repository pins this in `.nvmrc`, which is a dotfile and therefore not part of this sources archive) |
| Package manager | pnpm 10.32.1 (pinned in `package.json` → `packageManager`) |
| Build tool | WXT 0.21.4 (patched during install, see below) |

Unpacking this archive into an empty directory and running the three steps below should produce a
`.output/firefox-mv2/` identical to the submitted package.

## Build steps

```bash
# 1. Install dependencies. This also applies the patches in patches/ and runs `wxt prepare`.
pnpm install --frozen-lockfile

# 2. Provide the build-time variable (see "Environment variables" below).
echo 'WXT_MIXPANEL_PROJECT_TOKEN=<token>' > .env

# 3. Build the Firefox target.
pnpm build:firefox
```

The output is written to `.output/firefox-mv2/`, which is the exact content of the
submitted XPI/ZIP.

To produce the submitted archive itself instead:

```bash
pnpm zip:firefox     # -> .output/firexport-<version>-firefox.zip
```

## Environment variables

One build-time variable has to be set to reproduce the submitted Firefox package:

- `WXT_MIXPANEL_PROJECT_TOKEN` — the Mixpanel **publish-only** project token.

It is not a secret from anyone who has the add-on: Vite inlines it into the bundle, so you can
read the value straight out of `background.js` in the submitted build. It appears there as the
literal argument of `btoa(\`<token>:\`)`, which becomes the `authorization: Basic …` header of the
Mixpanel `/import` request, and as the `$token` field of the `/engage` profile request — the same
value both times. Set it in `.env`. A build without it differs from the submitted package, and
`pnpm zip:firefox` refuses to package a build whose token is not the official one (`zip:start` in
`wxt.config.ts`).

`wxt.config.ts` also contains the Chrome extension's public key. It only emits the Chrome-only
`key` manifest field and is **not** used for the Firefox target.

## Third-party build dependency notes

pnpm applies five patches from `patches/` during install (`patches/README.md` lists them with their
licenses):

- `wxt@0.21.4.patch` changes only WXT's SPA location-change watcher: where the browser has the
  Navigation API it reports a URL change after the navigation has succeeded, and elsewhere it polls
  every 100 ms instead of every 1000 ms. It touches no network, storage or permission behavior.
- `@google-cloud__firestore@9.4.1.patch`, `google-gax@6.18.1.patch` and
  `proto3-json-serializer@4.2.0.patch` change packages that are bundled only into the script
  runner's sandbox page (`scripts/jsquery-build.mjs`). That page is built for Chrome only, so none
  of the three is in the Firefox package.
- `domutils@4.1.2.patch` adds one line of exports. The package is used only by build and lint tools
  and is not in any Firexport package.

No minified or pre-built third-party code is committed to the repository. Everything under
`node_modules/` comes from the public npm registry, locked by `pnpm-lock.yaml`.

## Source layout → build output

| Source | Built file |
|---|---|
| `entrypoints/background/**` | `background.js` |
| `entrypoints/app.content/**` | `content-scripts/app.js`, `content-scripts/app.css` |
| `entrypoints/interceptor/**` | `interceptor.js` (page-context script, web-accessible) |
| `entrypoints/popup/**` | `popup.html` + `chunks/popup-*.js` |
| `entrypoints/meter/**` | `meter.html` + `chunks/meter-*.js` + `assets/meter-*.css` |
| code and stylesheet shared by the popup and the meter page (React, React DOM, `entrypoints/popup/style.scss`, the message tables in `utils/i18n/`) | `chunks/style-*.js` + `assets/style-*.css` |
| `public/**` | `icon/*`, `_locales/*`, `fonts/*` |
| `wxt.config.ts` | `manifest.json` |

## Known linter warnings

`web-ext lint` reports 0 errors and 5 `UNSAFE_VAR_ASSIGNMENT` warnings: three in
`content-scripts/app.js` and two in `chunks/style-*.js` (the chunk the toolbar popup and the usage
page share).

- Four are inside bundled **React DOM** — React's own `dangerouslySetInnerHTML` handler
  (`case "dangerouslySetInnerHTML": … e.innerHTML = n`), twice in each file.
- The fifth, in `content-scripts/app.js`, is project code: the script editor sets a button's
  `innerHTML` to a constant SVG icon string from the source
  (`entrypoints/app.content/firestore/jsQuery/JsQueryEditor.tsx`). No page content, user input or
  network data reaches it.

## What the add-on does

Firexport adds tools to the Firebase Console (`https://console.firebase.google.com/*`). It exports
Firestore query results, Authentication users, security rules, index definitions and query statistics
to local files. It also adds buttons for working with Firestore documents and Authentication users
(quick queries, a query form, charts, copying, editing, renaming and importing). Its content script
runs on that one origin and nowhere else.

**Plans.** On the free plan every feature works in one project that the user activates; in any other
project a feature stays visible and opens the pricing dialog when it is used. A paid plan or a pass
removes that limit (`utils/googleProject.ts`, `entrypoints/app.content/plan/projectPlan.ts`). Wherever
the plan allows an export, the file holds the original values — the **full export** below. The
**on-screen export**, which writes the text the console shows, is used only while the add-on cannot
read the user's plan.

The console's origin is also listed in `host_permissions`. That is what makes the `url` filter of two
`tabs.query` calls work:

- When the add-on is first installed, it counts how many console tabs are already open
  (`entrypoints/background/analytics/consoleTabs.ts`). Only two counts are sent (see `installed`
  below) — never a URL or title. The same count decides whether to open the welcome tab described
  under item 5 below (no tab when a console tab is already open).
- When the user opens the usage page from the toolbar popup, it looks for the active console tab so
  that the page can show that tab's counts first and open next to it
  (`entrypoints/background/message/readMeter.message.ts`).

The `tabs` permission is deliberately not requested. Opening a tab uses `tabs.create`, and telling an
enterprise force-install apart uses `management.getSelf()`; neither needs a permission
(`entrypoints/background/onboarding.ts`).

To recover rows that the console's DOM truncates, a page-context script (`interceptor.js`) wraps `window.fetch` and
`XMLHttpRequest` so it can read the console's own Firestore responses as the user pages through them. On Firestore
Enterprise edition databases it also reads the request that the console's query editor sends to run a query, and
its response. The console sends that request in one of two forms: `documents:executePipeline`, or (since
2026-12-14) `POST
https://cloudconsole-pa.clients6.google.com/v3/entityServices/FirestoreEntityService/schemas/FIRESTORE_GRAPHQL:batchGraphql`,
whose response is read only when the request's `operationName` is `StreamPipelineRows`. It forwards the database,
the query (the structured pipeline), the HTTP status and the response text to the content script in the same page,
never the request headers or the URL query (which carry the console's authorization and API key). It also reads the
response of the console's own `POST
https://firestore.clients6.google.com/v1/projects/{project}/databases/{database}/documents[/{document
path}]:runQuery` call (an XHR; exactly that verb). The query builder fetches only the first 50 rows of a result
over `Listen/channel` and the rest through that call. Only the response text is forwarded to the content script —
never the request headers, the URL query or the request body; the body is looked at only to skip queries that
request a field mask (their response is never forwarded; only a count is posted for them, see Console usage below).
The documents go into the same in-page cache as the `Listen/channel` ones, which is never written to storage. What
can leave the device from it is listed under the `export` event below. Nothing is injected into, or read from, any
other site.

The content script also adds a **Query builder** button to the Enterprise query
editor, next to the console's own Save button. The button opens a modal
`<dialog>` in the extension's own shadow root, where the user stacks query stages (filter, sort,
limit, select/remove fields, summarize, distinct, sample, unnest) and sees a read-only preview of the
query text the form generates. Only when the user clicks **Insert into editor** does the content
script write that text into the console's own editor, by dispatching a synthetic select-all keydown
followed by a synthetic `paste` event on CodeMirror's content element, then reading the editor's
lines back to confirm the write; the modal then closes. The form never runs the
query — the user runs it with the console's own Run button. The collection and field choices come from what is
already on the page — the console's explorer panel and the responses described above. The only thing this
feature sends is usage analytics to Mixpanel (the `ui_view` and `console_tool` events, both with the value
`editor_builder`), which say that the builder was opened and that a generated query was inserted into the
editor — never the query text, field names, values or paths as properties of their own (the tab's URL goes along,
see item 1 under "Network requests")
(`entrypoints/app.content/firestore/EditorBuilder.tsx`, `consoleEditor.ts`).

**Console usage** (called "read meter" in the code) counts the Firestore reads, writes and deletes made from
the user's console tabs, by the console itself and by Firexport's own Google API features, so the user can see
what working in the console costs. It makes no request of its own. The content script counts from
what it already observes — the `Listen/channel` responses, the panel view's document-ID list, the Enterprise
query editor's response (only the "read units" figure of the console's own explain output) and the query
builder's `documents:runQuery` response (only the returned document names and the `readOperations` figure of
the console's own explain output). For console requests whose responses the add-on does not need,
`interceptor.js` posts **count-only** messages to the content script. Each carries which kind of request it
was, the database name, a collection path and a number — never field names, values, the request headers or the
URL query (which carries the API key):

- to `firestore.clients6.google.com`: `:listCollectionIds`, `:batchGet`, `:commit`, `:runAggregationQuery`,
  recursive document lists, single-document `PATCH` and `DELETE`, and the `:runQuery` calls that request a
  field mask;
- the console's `Write/channel` stream, whose request body is read only for the kind of each write and the
  document names, which are turned into numbers per collection;
- to `datastore.clients6.google.com`: the `:runQuery` metadata query, whose request body is read only to check
  that it is a `__kind__` query; any other Datastore `runQuery` is ignored.

The counts are stored only in `browser.storage.local` on the device — one key per console-tab session
(`readMeter:<random id>`) plus one timestamp key (`readMeterTrimmedBefore`), kept for at most 30 days and
capped by size (3 MB for past sessions, 1 MB for a single session) — and are never sent anywhere.

One more message carries **collection IDs**: from the `:listCollectionIds` and `__kind__` responses above, the
returned IDs (at most 1,000), the database, the shape of the parent path with every document ID replaced by
`{id}`, and whether the list was complete. The script feature uses them to know which collections exist. They
are kept in `browser.storage.local` (`scriptSchemaIndex`) and are not sent to Firexport or Mixpanel.

A **Console usage** tab at the end of the console's Firestore tab bar, and a button in the toolbar popup, ask
the background script to open the add-on's own page `meter.html` (`entrypoints/meter/`) in a new tab next to
the console tab, with `tabs.create` and the session id in its query string. On the free plan, counting and the
tab in the console work in the active project only. The page is opened by the extension itself, so no
`web_accessible_resources` entry is needed. The only thing this feature sends is usage analytics: a
`console_tool` event (`read_meter`) when the page was opened, and a `ui_view` event (`read_meter`) once per
page load, with the page's language only. Because the page is a tab, the background script attaches its URL as
`$current_url` like for console pages, but for the add-on's own pages it removes the query string and hash
first, so the session id is not sent (`entrypoints/background/message/analytics.message.ts`). Neither event
carries counts, database names or paths as properties of its own; the URL of the console tab goes along with the
first one (item 1 under "Network requests") (`entrypoints/app.content/firestore/readMeter.ts`, `ReadMeterTab.tsx`,
`entrypoints/interceptor/firestore.interceptor.ts`, `entrypoints/background/message/readMeter.message.ts`,
`utils/readMeter.ts`).

The same Export control also appears on the console's **Authentication > Users** page
(`entrypoints/app.content/auth/`), next to the console's own "Add user" button. The export goes through the users
table the console draws, page by page, by clicking the console's own paginator — the same way it reads the
Firestore query builder. For the original values, `interceptor.js` also reads the response of the console's own
user lookup, `POST https://identitytoolkit.clients6.google.com/v1/projects/{project}/accounts:query` (exactly that
path — not `/v2/projects/{project}/config` or any other request on that host). It does so whatever the user's plan;
the values go into the file and into a per-row user details card (below). It parses the response **inside the
page** and forwards only an allowlist of user fields that the exported file and the card use — uid, e-mail, phone
number, display name, photo URL, verified/disabled flags, six timestamps (created, last sign-in, last refresh,
tokens valid after, password last changed and — for anonymous users — expiry), custom claims; per provider its id,
raw id, e-mail, display name, photo URL and phone number; per second factor its enrolment id, name, time, phone
number or e-mail (TOTP as presence only) — to the content script. **The masked `passwordHash`, `salt` and every
field not on the list are dropped before the message is posted**, and a user whose fields add up to more than
65,536 characters is dropped (`utils/authUsers.ts`, `entrypoints/interceptor/auth.interceptor.ts`). It never reads
or forwards the request body (it carries what the user typed into the console's search box), the request headers or
the URL query. It also reads the response of the console's single-user lookup, `POST
https://identitytoolkit.clients6.google.com/v1/accounts:lookup` (exactly that path), which the console sends right
after its own "Add user" form creates a user, to draw that user's row. The response is filtered by the same
allowlist and forwarded in the same message. Because that path carries no project, the interceptor parses that
request body only to read its `targetProjectId` (and forwards nothing if the body has a `tenantId`); the rest of
that body (the uid or e-mail being looked up), the headers and the URL query are not read or forwarded. Since 2.0.8
(destination 8 below), when a **2xx** `accounts:query` response cannot be read as users, the interceptor posts one
more message instead, `{ firexportConsoleMiss: { point: 'auth_users_unparsed', shape } }`, where `shape` is the
response's top-level key names or its type (`null`, `[empty]`) — no value, no user, no project. To tell a changed
response from the console's own count-only request, it parses that request body for `returnUserInfo` and `offset`
only; nothing from the body is forwarded. The records are kept in the tab's memory only, keyed by project and uid,
shown only in the add-on's own card on that page and written only into the file the user saves. **The user details
card** opens from an icon at the start of each row's action icons and shows that row's forwarded values. The photo
URL is shown as text — no remote image is loaded — and nothing on the card is sent anywhere. A copy icon on the
card puts that user's values on the clipboard as JSON (the same fields as the file's row); its analytics event,
`copy`, carries the number of fields, how long it took, success and, on failure, the error name. **No user row,
uid, e-mail, name, search text or integrity sample of this page is ever sent to Mixpanel** — its `export` event
carries counts and a closed set of failure reasons only (below).

The same Export control also appears on the console's **Firestore > Rules** page
(`entrypoints/app.content/rules/`), at the end of the bar above the rules editor. It saves the rules the editor
shows as a local file named `firestore.rules` (or `firestore.<database id>.rules` for a named database) — the file
the Firebase CLI deploys — and is the same file whatever the plan. The editor (CodeMirror) only
renders the lines near the viewport, so the content script asks the editor for its whole document instead of
reading the rendered lines: it dispatches a synthetic select-all keydown on the editor's content element and then
a synthetic `copy` event whose `clipboardData` is a `DataTransfer` the add-on created itself; CodeMirror writes the
selected document text into that object and the add-on reads it back. **The system clipboard is never read or
written** and focus does not move. A synthetic ArrowLeft keydown then collapses the editor's selection, and any
scroll position that moved is restored with timers. If the editor does not handle the copy event, the add-on reads
the rendered lines only when the whole document is rendered, and otherwise refuses and shows an alert. No network
response is read for this feature and nothing is stored
(`entrypoints/app.content/rules/editorText.ts`). **The rules text is never sent anywhere** — its `export` event
carries the number of lines and a closed set of failure reasons only (below).

The Export control also appears on the console's **Firestore > Indexes** page
(`entrypoints/app.content/indexes/`), in the action bar of the table's card (next to the console's "Add index" /
"Add exemption" button). The full export saves `firestore.indexes.json`
(or `firestore.<database id>.indexes.json`), the file `firebase firestore:indexes` prints (except field overrides
that have only a TTL policy and no index exemption — the console does not fetch those, so they are absent), built
from the two index lists the console itself fetches when the page opens. For that, `interceptor.js` has one more
narrowly scoped branch (`entrypoints/interceptor/indexes.interceptor.ts`, `utils/firestoreIndexes.ts`): only **GET** requests to
`firestore.clients6.google.com` whose path is exactly
`/v1/projects/{project}/databases/{database}/collectionGroups/-/indexes` (without a `filter` parameter) or
`…/collectionGroups/-/fields` with the console's own filter `indexConfig.usesAncestorConfig:false`, and only 2xx
responses. The response is parsed **inside the page** and only an allowlist of index definitions is forwarded —
resource names (which contain the project, database, collection group, index id and field path), per field its
path and order / array config / vector config, query scope, API scope, density, multikey, unique, state, and the
TTL state of a field — plus two booleans (whether the response had a next page token and whether the request was a
follow-up page). Unknown fields, the URL and its query string (which carries the console's API key), request
headers and the status code are never forwarded. These responses contain no end-user data. Items over the size
limits (1,500-character paths, 100 fields per index, 100 indexes per field setting, vector dimension 1–4,096) are
dropped, and a whole message is dropped when it carries more than 1,000 indexes, more than 2,000 field settings, or
field settings whose index fields add up to more than 20,000 — the total is counted before anything is copied, so a
forged message cannot make the tab allocate without bound. A failed request forwards nothing at all. The lists are
kept in the tab's memory only (at most 20 databases) and nothing is stored. The on-screen export instead reads
the table the user is looking at (composite indexes or single-field exemptions), clicking through the table's own
paginator, which makes no request on this page, and saves it as one JSON file; a card then says that this file is
the console table and cannot be used with `firebase deploy`. **No
collection group, field path or index id is ever sent to Mixpanel** — the page's `export` event carries which
table was exported, counts and a closed set of failure reasons only (below).

The Export control also appears on the console's **Firestore > Query insights** page
(`entrypoints/app.content/queryInsights/`), next to the page's date-range picker. It saves one local CSV or JSON
file (`firexport_query-insights_<time>.csv|json`). The full export holds the statistics the console itself fetched,
unrounded, plus each query's API, id, the sample query the console received (`queryJson`) and the requested time
window; the on-screen export holds the table's visible cell text, collected by clicking through its own paginator
(no request is made). For the full export, `interceptor.js` has one more narrowly scoped branch
(`entrypoints/interceptor/queryInsights.interceptor.ts`, `utils/queryInsights.ts`): only **POST** requests to
`firestore.clients6.google.com` whose path is exactly
`/v1/projects/{project}/databases/{database}:queryTopAggregatedInsightsData`; only then is the request body read,
and only when it asks for query statistics (`type: DATA_TYPE_QUERY`) with a UTC time window; only 2xx responses.
The response is parsed **inside the page** and only an allowlist is forwarded — per query its id, normalized query
text, API, six counters/averages, and the sample query (`queryJson`). The sample query can contain the user's own
document paths and filter values (the same kind of data the query-result messages already carry). Unknown fields,
the URL and its query string (which carries the console's API key), request headers and the status code are never
forwarded, and the chart's time-series request is not read at all. Items over the size limits (10,000-character
query text, 100,000-character sample) are dropped, and a whole message is dropped when it carries more than 1,000
queries or more than 4,000,000 characters in total — counted before anything is copied. A failed request forwards
nothing. The list is kept in the tab's memory only (at most 20 databases) and nothing is stored. **No query text,
query id or sample query is ever sent to Mixpanel** — the page's `export` event carries the format, counts and a
closed set of failure reasons only (below).

**Features that use the user's Google permission.** Most of what is described above only reads what the console
already loaded. Importing documents and users, editing, renaming and creating documents, document history, adding
and editing Authentication users, reading the originals of values the console cut short, running a script and
creating an index instead call Google's own APIs with an OAuth access token of the Google account the user
connected (item 7 below). The permission window opens only from a user's click. Requests are made by the
background script, which keeps the token in `browser.storage.session`, never hands it to the content script, and
checks the plan's project limit before a request (`entrypoints/background/google/`,
`entrypoints/background/message/google.message.ts`).

The script runner's sandbox page is not in the Firefox package (see the patches above).

## Network requests and data collection

The declared `data_collection_permissions` reflect these destinations:

1. `https://api.mixpanel.com` — usage analytics. Nine events:
   - `installed` — once, when the add-on is first installed: install time, ISO week, version, browser, how
     many Firebase Console tabs were open at that moment and how many of those were Firestore tabs (two
     counts), and `onboarding`: `admin`, `console_open` or `tour` (item 5).
   - `page_view` — each time a Firebase Console page loads or the console navigates to another page: **the
     console URL** (with the filter values of a query masked, see below), capped at 30 per installation per
     UTC day; the number of views dropped by the cap rides on the next one as `page_view_capped`.
   - `ui_view` — when one of the add-on's own surfaces is shown; `ui` names which.
   - `console_tool` — when one of the add-on's tools is used; `tool` names which. It carries closed values
     such as the outcome, the screen and counts.
   - `export` — every time the user clicks Export, success or failure (contents below).
   - `copy` — when a document or a user is copied: the number of fields, the duration and the outcome.
   - `cloud_backup` — the outcome of a cloud save (item 7), without e-mail, project, names or values.
   - `purchased` — when the user activates a license key: the Lemon Squeezy order id, variant id and name,
     product name, activation limit and usage, and the list-price revenue computed inside the add-on —
     **never the license key itself, nor the buyer's name or e-mail address**.
   - `console_miss` — a console change report (item 8).

   The names and values of `ui_view` and `console_tool` are listed, with what each carries, in
   `entrypoints/background/analytics/views.ts`.

   Every event carries a **per-installation random UUID as `distinct_id`** (stored in
   `browser.storage.local`, never synced), the add-on version, browser, OS and the public IP (item 3).
   Events from a console tab also carry that tab's **URL**, the screen size, the console's language and, when
   the add-on can read it, the signed-in console account's **e-mail address in plain text** as
   `account_email`. The e-mail is also written to the Mixpanel user profile as `$email` via `/engage`. The
   profile also holds the install record, the plan, the add-on's display settings, the number of quick queries
   and whether a license is present (`entrypoints/background/analytics/profile.ts`). URLs of the add-on's own
   pages lose their query string and hash.

   The console writes the query of its query builder into the URL. **The filter values in it are masked before the
   URL is sent**: every letter becomes `x` and every digit `0`, so `jane.doe@example.com` leaves as
   `xxxx.xxx@xxxxxxx.xxx`. Field names, operators, the limit and the sort order stay. A query the add-on cannot read
   to the end is cut there and the event carries `query_unread: true` (`maskQueryText` and `maskQueryInUrl` in
   `utils/consoleQuery.ts`, tests in `test/consoleQuery.test.ts`).

   `export` further includes the format, row counts, duration, whether there is a usable license (`licensed`)
   and the numeric id Lemon Squeezy gave to its key (`license_id`, never the key), the outcome or a failure
   reason, and how many cells, rows and columns the console shows differently from the original values, with
   their value kinds (`advanced_diff_*` — counts and kind names only, never the values). What else it carries
   depends on the screen:
   - The Standard query builder's export carries the query parameters, the filter values masked as above. **Only
     when its integrity check is not `ok`** it also carries a diagnosis (`integrity_samples`,
     `integrity_causes`), **never the values of a row or a document**. If rows did not match the captured
     documents, that is, for up to three affected rows, the row index, document IDs, field names and, for a row
     without a document, the cause.
     If rows or a total were missing, it is per-page range labels and row counts.
   - The Enterprise query editor's and the script screen's exports carry no query, code or integrity samples.
   - Authentication > Users (`screen: 'auth_users'`) carries no query, no search text, no integrity samples and
     no row data at all, only counts.
   - Firestore > Rules (`screen: 'firestore_rules'`) carries the number of lines, never the rules text.
   - Firestore > Indexes (`screen: 'firestore_indexes'`) carries which table was exported (`index_view`), counts
     and an integrity verdict, never a collection group, field path or index id.
   - Firestore > Query insights (`screen: 'firestore_query_insights'`) carries counts and an integrity verdict,
     never a query text, query id or query sample.

   On the last four screens `failure_reason` is a closed set: the add-on's own fixed messages or an exception's
   name, never its message. On the other screens, and in the `copy` event of a Firestore document, an unexpected
   exception is sent as its name and message.

   Events are written to a queue in `browser.storage.local` first (at most 200) and sent in batches to
   `/import`; unsent events are dropped after 7 days. The code is in `entrypoints/background/analytics/`
   (`track.ts`, `queue.ts`, `purchase.ts`, `profile.ts`, `views.ts`), `entrypoints/background/identity.ts`,
   the `useApp.tsx` files under `entrypoints/app.content/`, `entrypoints/app.content/views.ts` (with its
   callers), `entrypoints/popup/main.tsx` and `entrypoints/meter/`. `docs/analytics.md` describes the same
   data for users.
2. `https://api.lemonsqueezy.com` — license key validation, activation and deactivation for
   the paid plan. Sends the license key and instance id only; an activation sends the license key and a
   random name for the new instance. Reachable from two
   surfaces: the dialog inside the Firebase Console and the toolbar popup,
   which both go through the same background handlers in
   `entrypoints/background/message/license.message.ts`. This is the feature
   the user explicitly asked for, so it is not declared as a data collection category. Neither
   value is put into an analytics event.
3. `https://api.ipify.org` — returns the caller's public IP, which is attached to the Mixpanel
   event above. It is deliberately **not** listed in `permissions`: the call is an ordinary
   cross-origin `fetch`, and it fails soft — a rejection or a 1 s timeout yields an empty
   string and the analytics event is still sent (`getIp()` in `mixpanel.api.ts`). A successful
   answer is reused for 10 minutes, so console navigation does not trigger one lookup per event.
4. `https://firexport.dev/uninstalled/` — the uninstall URL (`runtime.setUninstallURL`,
   `entrypoints/background/uninstall.ts`). The add-on makes no request here itself; the
   browser opens the page when the add-on is removed. Its query string carries the same per-installation
   UUID, whether the record came from a fresh install, the install time and ISO week, the add-on version,
   the browser and the browser's UI language (`lang`) — never the e-mail address or the Mixpanel token. The page
   (our own landing site) sends one `uninstalled` event with those values to Mixpanel, removes the query string from the address
   bar, and shows an optional survey. The page draws the survey itself and stores an answer in our own
   Firestore database (Google Cloud project `firexport---prod`) together with the UUID, version, browser
   and browser UI language from the query string, so an answer can be matched to the event. Visitors cannot read
   stored answers.
5. `https://firexport.dev/welcome/` — the welcome page (`entrypoints/background/onboarding.ts`).
   Right after a fresh install, when no console tab was open (`onboarding: 'tour'`), the add-on opens this page
   in a new tab with `tabs.create`. It is not opened for an enterprise force-install (`admin`) or when a console
   tab was already open (`console_open`). When `technicalAndInteraction` is refused, open tabs are not counted, so the
   page opens even with a console tab open. The add-on makes no request here itself. The query string is the
   uninstall URL's plus the counted number of console tabs (`ct`) and `arm=tour`. The page (our own landing
   site) removes the query string from the address bar, shows a picture of the console and one card per feature,
   and links to the user's own console. It sends `welcome_view` and `welcome_cta` events to Mixpanel under the
   same UUID, and nothing when the URL carries no UUID.
6. `https://firestore.googleapis.com` — the feedback form in the toolbar popup
   (`entrypoints/popup/FeedbackView.tsx`). Nothing is sent until the user writes a message and presses Send. The
   background page then creates one document in our own Firestore database (Google Cloud project
   `firexport---prod`, the same database as the uninstall survey) through the REST API
   (`entrypoints/background/api/feedback.api.ts`, `message/feedback.message.ts`): the message, the topic the user
   picked (if any), the e-mail address the user typed (only if they want a reply), the add-on version, the
   browser, the popup's language and the per-installation UUID — the UUID **only when `technicalAndInteraction`
   is granted**. No console account e-mail, console URL or license key. The database's security rules let nobody
   read these documents without the owner's credentials. It is not listed in `permissions` either: an ordinary
   cross-origin `fetch` that Firestore answers with CORS headers for the add-on's origin. The popup tells the
   user what goes with the message. While the user is still writing, the unsent text is kept in
   `browser.storage.local` (`feedbackDraft`) so it survives the popup closing, and is removed once the message is
   saved.
7. `https://identitytoolkit.googleapis.com` and `https://firestore.googleapis.com` — **Google sign-in and cloud
   save** (one Google sign-in shared with the Google API features under item 9 —
   `entrypoints/background/google/oauth.ts`, `google/firebaseAuth.ts`, `entrypoints/background/cloudBackup/`).
   In the current Firefox version sign-in does not complete, because the OAuth client has no Firefox redirect address
   yet. So nothing in this item or in item 9 is sent from Firefox today. Both describe what the code does once that
   address is registered.
   Nothing is sent for a Google account until the user signs in at Google: the user clicks "Sign in and remember
   settings" (at the end of the quick query list, at the end of the Panel view's "Fields in list" box, at the end
   of the Authentication users table's "Columns" box and in the export settings while the console's account isn't
   signed in, and in the popup's settings while no account is), or "Sign in" in the toolbar popup's Google account
   view or in a window that needs a Firestore or Authentication permission (then one Google window asks for the
   sign-in and that permission together, and the user can leave the permission unchecked) — which opens Google's
   sign-in window through `identity.launchWebAuthFlow` (`response_type=token id_token`, `nonce`, scope `openid
   email profile` plus that feature's scope). After that, on a Firebase Console page, for a console account that
   signed in before, the add-on signs in without a window (`prompt=none`); for any other account Google returns an
   error and nothing reaches Firebase. The access token stays in `browser.storage.session` and is sent only to
   Google APIs; the Google ID token is sent to our own Firebase project (`firexport---prod`,
   `accounts:signInWithIdp`). **Cloud save is on for every signed-in account** — there is no separate off switch.
   It writes to a separate named Firestore database `backups`: the user's quick queries (names, fields, operators
   and values — values may be their app users' data), the Firebase project ID each belongs to, the fields the user
   chose to show in the Panel view's document lists (field names, by project, database and collection ID; like
   quick queries, only under the console's account for that project), five other settings (export options, query
   explain view, Console usage tab hidden, display settings and which extra columns the Authentication users table
   shows — fixed column names only, no user values), the add-on version and timestamps, under the Google account's
   e-mail address. Security rules allow each document to be read and written only by the Google account that owns
   it. Documents expire 24 months after their last write (TTL). **Signing out** (the popup's Google account view)
   revokes the account's grant at `https://oauth2.googleapis.com/revoke`, so the account is signed out on every
   device and saving stops; what was saved stays until it expires. There is no in-app delete: the privacy policy
   offers deletion on request by e-mail. The Firebase ID token is kept in `browser.storage.session` only; no
   refresh token is stored. It is covered by the declared `personallyIdentifyingInfo` (the e-mail),
   `websiteContent` (quick query values, chosen field names) and `browsingActivity` (project IDs).
8. `https://asia-northeast3-firexport---prod.cloudfunctions.net/reportConsoleMiss` — **console change reports** (since
   2.0.8, `utils/consoleMiss.ts`, `entrypoints/background/consoleMiss.ts`; described in
   `docs/console-change-alerts.md`; the function's source is at https://github.com/firexport/functions).
   When the add-on can no longer read something it relies on in the Firebase console — a response it captures has
   changed shape, or an element it attaches to never appears — the background page sends one small report to our own
   Cloud Function: the name of the point that failed (a fixed list,
   e.g. `runquery_unparsed`), the add-on version, the browser and its major version, the console's language, the
   database edition when known, the **top-level key names** of the unreadable response (no values; for the result range
   label its pattern with every number replaced by `#`), and whether it is a development build. No project ID, URL,
   e-mail address, per-installation UUID, document, value or count. Each point is sent at most once a day per version.
   It is sent **only when `technicalAndInteraction` is granted** (the same check as analytics), and the same report is
   also queued as the Mixpanel event `console_miss`. It is not listed in
   `permissions`: an ordinary cross-origin `fetch` (`text/plain`, no preflight) that the function answers with CORS
   headers. The `browser.storage.local` key `consoleMissSent` keeps only today's sent points. Points found in the page
   world (the Authentication user lookup, above) reach the content script as `firexportConsoleMiss` messages, which it
   accepts only for names on the fixed list.
9. `https://firestore.googleapis.com`, `https://identitytoolkit.googleapis.com` and `https://firebase.googleapis.com`
   — **Google API features**, on the user's own project and with the user's own Google account (see "Features that
   use the user's Google permission" above; `entrypoints/background/google/`). The scopes are asked for per
   feature: `datastore` for Firestore, `identitytoolkit` for Authentication and `firebase.readonly` for the list of
   the user's Firebase projects. These requests go to Google only. What they return is used in the tab or written
   to the file or project the user chose; it is not sent to Firexport's servers.

**Naming a quick query has no destination of ours** (since 2026-12-11,
`entrypoints/app.content/firestore/quickQuery/consoleGemini.ts`). When the user presses **Ask Gemini** in the quick
query form, the add-on opens the Firebase console's own Gemini panel (Gemini in Firebase) and types a question into
its input: an instruction in the console's language and the query as a few lines of text — the collection id, field
names, operators, the values the user typed into the form (or "a value typed each time it runs"), sort fields and the
limit. The user reads it and presses the console's send button. If the user turned on **Send questions
automatically** — in the popup settings, or by answering "Yes" when the form offers it once (off by default; the
setting and whether the offer was answered are stored only in `browser.storage.local`) — the add-on presses that
button instead. Either way the request is the console's own, sent to Google under the user's console session and
Google's terms, exactly as if the user had typed it; the add-on then reads the answer from the panel, puts its first
line into the name field and closes the panel. Nothing goes to Firexport's servers.

**Querying in plain words has no destination of ours either** (since 2026-12-11,
`entrypoints/app.content/firestore/quickQuery/questionStore.ts` and `question.ts`). The quick query list has a text
box on the panel view's filter card and in the quick query boxes of the query builder and the Enterprise query editor.
When the user writes a request there and presses Enter or the send button, the add-on keeps that card or box open,
opens the console's own Gemini panel beside it and types a question into its input: an instruction in the console's
language (reply with one JSON query, the operators and value types it may use, the rules of that screen), the
collection id, the field names the add-on has seen in that collection on that screen, and the request as the user
typed it. Sending works as above: the user presses send, or the add-on does when **Send questions automatically** is
on. The add-on reads the first query object in the answer and runs it on that screen the same way a saved quick query
runs; if the answer is not a query, it leaves the panel open and says so under the text box. Nothing goes to
Firexport's servers. The analytics event (`console_tool` `quick_query_gemini`) carries the screen, the outcome,
whether automatic sending was on and a closed-set failure reason, never the request, the answer, field names or
values as properties of its own (the tab's URL goes along, with the filter values masked).

**The chart of a query result is drawn in the tab, and its Gemini suggestion has no destination of ours** (since
2026-12-15, `entrypoints/app.content/firestore/chart/`). A chart button next to Export, on the result of the query
builder and the Enterprise query editor, draws a chart in place of the result table from the rows the console already
loaded for that run; it makes no request, with one exception the user chooses: when a field the chart groups or
splits by has values the console cut short in an Enterprise query editor result, a window asks first (the same window
and setting as the editor export's), and on "Chart with originals" the add-on reads only the documents whose value in
that field is cut, from the user's own project with the Cloud Firestore permission the user allowed
(`chart/originals.ts`, `pipelineOriginals.ts`). What it reads stays in that tab. The chart's settings live in that
tab's memory only. Copying or saving the chart
(PNG, SVG, or its aggregated numbers as text) writes to the clipboard or a file the user picks. When the user presses
**Gemini suggestion** above the chart, the add-on opens the console's own Gemini panel and types a question into its
input (`chart/gemini.ts`): an instruction in the console's language, the number of results, a table of up to 40
result fields (name, type, how many values and distinct values, how often empty), the charts the add-on's own rules
would draw, and the shape of the JSON to answer with; for the query builder also the collection id and the fields,
operators and limit of the query, for the query editor the names of its stages. It never contains a field's values, a
filter's values or a row, with one exception: when the result on screen is of a query the plain-words box above just
wrote (the same query-builder URL, or the query editor still holding the text that box wrote when the run's response
arrived, `chart/asked.ts`), the question also carries the request the user typed in that box, which the user already
sent to the same panel and which can contain values the user wrote. That request is kept in the tab's memory only.
Sending works as above. The add-on reads the first JSON object in the answer, checks it
against the result's fields and its own chart rules, and changes the chart's settings to it (with Undo); nothing goes
to Firexport's servers. The analytics events (`ui_view` `result_chart`, `console_tool` `result_chart_edit`,
`result_chart_export` and `result_chart_ai`) carry the screen, the chart's kind, the name of the setting changed, the
copy or save format, and for a suggestion its outcome, whether automatic sending was on, whether it matched the
default chart and a closed-set failure reason, never field names, values, the chart's title, the question or the
answer as properties of their own (the tab's URL goes along, with the filter values masked).

**The same panel answers two more questions** (`entrypoints/app.content/firestore/explainGemini/` and
`entrypoints/app.content/firestore/jsQuery/gemini.ts`), typed into its input in the same way. The Gemini button on a
query's explain output asks about that output: the question carries the query and Google's explain text. The Gemini box
of the script screen asks for code: the question carries the text the user typed, the current code, the database's
structure as the add-on knows it (collection paths with document IDs replaced by `{id}`, field names and types, and a
few example keys of a map whose keys differ from document to document) and, when the code is the one that just ran, the
shape and size of its result or its error message. It does not contain the result's values; an error message can contain
one. For the script screen, a Gemini question about an explain output also carries the code and that structure. Nothing
goes to Firexport's servers, and the analytics events (`explain_gemini`, `script_gemini`) carry neither the question nor
the answer.

The license key and instance id are stored in `browser.storage.sync`. For analytics the
add-on stores, in `browser.storage.local` only, an install record (the random UUID used as
`distinct_id`, when it was created, the last e-mail written to the profile, and the order ids
already reported) and the outgoing event queue. The Console usage counts (described above) are kept in
`browser.storage.local` too and never leave the device, and so is an unsent feedback draft until it is sent.

### Honouring the optional `technicalAndInteraction` permission

`technicalAndInteraction` is declared as **optional**, and the add-on checks it at runtime
before every event. When `browser.permissions.contains({ data_collection:
['technicalAndInteraction'] })` returns `false`, **no analytics leave the device at all**: the
event is not even queued and no user profile is written (`isTechnicalDataAllowed()` in
`entrypoints/background/dataCollection.ts`, checked first in `analytics/track.ts`,
`analytics/purchase.ts` and `identity.ts`). The per-installation UUID exists only for
analytics, so once that category is refused there is nothing to attach an event to. For the same
reason the uninstall URL then carries only the version, the browser and its UI language — no UUID, so the page sends
no event and only shows the survey (`registerUninstallUrl()` in `uninstall.ts`). The welcome page URL
likewise carries only those three and `arm=tour` then, and the page sends nothing
(`openWelcomePage()` in `onboarding.ts`).
`test/dataCollection.test.ts` and `test/license.purchased.test.ts` pin that behavior.

Chrome has no equivalent concept and rejects the `data_collection` argument, so the check
fails open there and the Chrome build is unchanged.

## Contact

The source repository is public: <https://github.com/firexport/firexport>. Everything needed to build and
audit this add-on is also in the attached sources ZIP. For anything else, please use the support e-mail on the
listing.
