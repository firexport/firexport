# What Firexport sends

This page lists what the official Firexport build sends off your device: what is in it, who gets it and when. It is written from the code. If the code and this page disagree, the code is right and this page has a bug. Please report it.

In short:

- The official build sends usage events to Mixpanel. They include your Firebase account email in plain text, the address of the console tab and your public IP address.
- A console address can contain a project ID, collection and document paths and a query. Those go with it, but the filter values of the query are masked first. See [how a query is masked](#how-a-query-is-masked).
- Chrome has no switch for this. Firefox has one.
- Exported files, documents, user records, rules, indexes and tokens are not sent. When an export fails its own check, the event carries a few document IDs and field names, but no values. See [the sample](#the-sample-sent-when-a-check-fails). The exceptions are listed under [What is never sent](#what-is-never-sent).
- A copy you build yourself sends no analytics.
- This page describes the current code. Version 2.0.8 and earlier sent more, including filter values and, when an export failed its check, one full document. See [what earlier versions sent](#what-earlier-versions-sent).

## Contents

- [Self-built copies](#self-built-copies)
- [Turning it off](#turning-it-off)
- [Who receives what](#who-receives-what)
- [Mixpanel events](#mixpanel-events)
- [Mixpanel profile](#mixpanel-profile)
- [IP address lookup](#ip-address-lookup)
- [Console-change report](#console-change-report)
- [Feedback](#feedback)
- [Cloud save](#cloud-save)
- [License checks](#license-checks)
- [Welcome and uninstall pages](#welcome-and-uninstall-pages)
- [Google APIs you connect](#google-apis-you-connect)
- [What is never sent](#what-is-never-sent)
- [What earlier versions sent](#what-earlier-versions-sent)
- [Changing what is sent](#changing-what-is-sent)

## Self-built copies

The official build is the one made with the maintainer's Mixpanel token (`WXT_MIXPANEL_PROJECT_TOKEN`). The switch is [`utils/officialBuild.ts`](../utils/officialBuild.ts).

A copy built without that token:

- sends no analytics events and no profile
- does not look up the IP address
- has no console-change report, cloud save, welcome page or uninstall page
- has no Google sign-in, unless you add your own OAuth client ([CONTRIBUTING.md](../CONTRIBUTING.md#forks))

Such a copy contacts Lemon Squeezy only if someone enters a Firexport license key.

## Turning it off

**Chrome.** There is no switch in Chrome or in Firexport. To stop it, remove the extension or build your own copy.

**Firefox.** Firefox asks about "technical and interaction data" when you install the extension, and you can change the answer later in `about:addons`. Firexport reads that answer before every event. If it is off:

- no Mixpanel event and no profile is sent, and the IP address is not looked up
- no console-change report is sent
- the install ID is left out of the welcome page and the uninstall page

The check is `isTechnicalDataAllowed()` in [`dataCollection.ts`](../entrypoints/background/dataCollection.ts). The other categories in the Firefox prompt are required, so Firefox does not let you refuse them one by one. They are declared in [`wxt.config.ts`](../wxt.config.ts).

This setting does not stop cloud save or license checks. Those are features, and each has its own section below.

## Who receives what

| Receiver | Address | When |
|---|---|---|
| Mixpanel | `api.mixpanel.com` | On the events below |
| ipify | `api.ipify.org` | Before an event is queued, unless a recent answer is still in memory |
| Firexport, console-change report | `asia-northeast3-firexport---prod.cloudfunctions.net` | When Firexport can no longer read part of the console |
| Firexport, cloud save | `firestore.googleapis.com` and `identitytoolkit.googleapis.com`, project `firexport---prod` | While a Google account is signed in |
| Lemon Squeezy | `api.lemonsqueezy.com` | When you enter, use or remove a license key |
| Firexport website | `firexport.dev` | After a new install and after uninstalling |
| Google | `accounts.google.com`, `oauth2.googleapis.com`, `firestore.googleapis.com`, `identitytoolkit.googleapis.com`, `firebase.googleapis.com` | When you use a feature that needs your Google account, and when you open the console with an account that is not signed in to Firexport (see "Automatic sign-in" under [Cloud save](#cloud-save)) |

All of these requests come from the background script. The content script makes none of its own. Links to the shop, the changelog and the privacy policy are ordinary links and load only when you click them.

## Mixpanel events

Code: [`track.ts`](../entrypoints/background/analytics/track.ts), [`queue.ts`](../entrypoints/background/analytics/queue.ts), [`mixpanel.api.ts`](../entrypoints/background/api/mixpanel.api.ts), [`analytics.message.ts`](../entrypoints/background/message/analytics.message.ts).

### On every event

| Property | Meaning |
|---|---|
| `distinct_id`, `install_id` | A random ID made for this install |
| `install_origin`, `install_cohort_week`, `installed_at` | How and when this install was first recorded |
| `browser`, `$os`, `$lib_version` | Browser, operating system, Firexport version |
| `ip` | Your public IP address. Empty if the lookup failed |
| `time`, `$insert_id` | When it happened, and an ID that stops duplicates |
| `analytics_dropped` | How many events a full queue dropped before this one. Usually absent |

### On events from a console tab

| Property | Meaning |
|---|---|
| `$current_url` | **The address of the tab.** Depending on the screen it holds the project ID, the database ID, collection and document paths, and the query you built, with its field names. Only the filter values are [masked](#how-a-query-is-masked) |
| `query_unread` | `true` if the query in the address could not be read to the end. Usually absent |
| `project_id` | The project ID taken from that address |
| `$screen_width`, `$screen_height` | Tab size |
| `account_email` | **The email address of the signed-in Firebase Console account, in plain text.** Left out if the page does not show it |
| `console_lang`, `ui_lang` | Language of the console and of Firexport. Left out of a few events |

The read meter opens as a Firexport page in its own tab. For that page the query and the hash are removed from the address, and there is no account email. Events from the toolbar popup, and `installed`, `purchased`, `cloud_backup` and `console_miss`, have no tab properties at all.

### How a query is masked

The query builder writes the query into the address of the tab. Before the address leaves, every letter and digit of a filter value is replaced: letters of any language become `x` and digits become `0`. Punctuation, spaces and the length stay. In a list of values, each value is masked on its own.

```
2|LIM|3/100|WH|1|5/email|EQ|STR|20/jane.doe@example.com
2|LIM|3/100|WH|1|5/email|EQ|STR|20/xxxx.xxx@xxxxxxx.xxx
```

Field names, operators, value types, the sort order and the limit are not masked. If the query has a part that Firexport does not know, everything from that part on is left out and `query_unread` is `true`.

Code: `maskQueryText` and `maskQueryInUrl` in [`utils/consoleQuery.ts`](../utils/consoleQuery.ts).

### The nine events

| Event | Sent when | Adds |
|---|---|---|
| `installed` | Once, on a new install | Number of open console tabs and Firestore tabs, whether the welcome page was opened, and a fixed `install_reason` |
| `page_view` | You open **any page of the Firebase Console**, not only Firestore, or its address changes | Nothing else. At most 30 a day per install. Later ones are only counted, as `page_view_capped` |
| `ui_view` | A Firexport button, menu, dialog or notice appears | `ui`, its name. Sometimes the screen, the mode, the plan feature that opened it, or a chart type |
| `console_tool` | You use a tool other than export and copy | `tool`, its name, and the result. See below |
| `export` | An export ends, also when it fails or you cancel it | See below |
| `copy` | You copy a document or a user as JSON | Screen, plan, format, duration, number of fields, result, and whether the copy came from the captured document or the page. Not the content |
| `purchased` | A new license key is activated for the first time | Order ID, product and variant, license tier, amounts, pricing version, activation limit and count. Not the key, and not the buyer's name or email address |
| `cloud_backup` | Cloud save turns on or off, saves, restores or fails | The result, what was saved (settings or a project), how many items, an error code. Not the content |
| `console_miss` | A console-change report was sent | The same place name, shape and edition as in [that report](#console-change-report) |

The full lists of `ui` and `tool` names are the types `ViewedUi` and `ConsoleTool` in [`views.ts`](../entrypoints/background/analytics/views.ts).

### `console_tool`

This event covers editing and renaming documents, document history, quick queries, the query builder, "go to document", list fields, query explain, charts, scripts, adding and editing users, the user table, the read meter, news and choosing the active project.

It carries the screen, the result, how long it took, counts (documents, fields, reads, writes), settings chosen from a fixed list, and an error code from a fixed list. It does not carry document IDs, field names, values, quick query names, questions you typed, or script code as properties of its own. The console address in `$current_url` still goes with it, as with every event from a tab, with its filter values masked.

### `export`

Sent from every screen that has an Export button.

| Property | Meaning |
|---|---|
| `plan`, `isTrial` | `basic` or `advanced`, and whether it was a trial |
| `licensed` | Whether there is a license that can be used now. A pass that has ended counts as none |
| `license_id` | The number Lemon Squeezy gave to your license key. `null` if there is no license or the number is not known yet. It is not the key, and nothing can be activated with it |
| `screen` | `firestore`, `firestore_editor`, `firestore_mongo`, `firestore_script`, `auth_users`, `firestore_rules`, `firestore_indexes` or `firestore_query_insights` |
| `format`, `stream`, `csv_flatten`, `csv_delimiter`, `json_layout`, `json_types`, `document_path`, `document_times`, and the timestamp and reference formats | How the file was written |
| `duration`, `success`, `failure_reason` | How it ended |
| `count_*` | Numbers of rows and similar |
| `query`, `scopeType`, `scopeName` | Only on `firestore`, the Standard query builder. The query from the address, with its filter values [masked](#how-a-query-is-masked), and the collection path. `query_unread` as above |
| `integrity` | Whether the export passed its own check |
| `index_view` | Only on `firestore_indexes`. Which table was exported |
| `cut_prompt`, `cut_restore` | Only on the query editors. What was done about values the console had cut short |
| `advanced_diff_*`, `hidden_fields`, `columns_hidden` | Only on some screens. How many cells, rows and columns differ between Basic and Advanced, or are hidden. Numbers and kinds, no names or values |

`failure_reason` is usually a fixed code such as `canceled` or `no_rows`. In the query builder, the query editors, the script result and the copy button of the panel view, an unexpected error is sent as its raw name and message. An error message could contain a piece of your data. On the Authentication, rules, indexes and query insights screens it is always from a fixed list.

Code: [`firestore/useApp.tsx`](../entrypoints/app.content/firestore/useApp.tsx), [`jsQuery/exportResult.ts`](../entrypoints/app.content/firestore/jsQuery/exportResult.ts), [`auth/useApp.tsx`](../entrypoints/app.content/auth/useApp.tsx), [`rules/useApp.tsx`](../entrypoints/app.content/rules/useApp.tsx), [`indexes/useApp.tsx`](../entrypoints/app.content/indexes/useApp.tsx), [`queryInsights/useApp.tsx`](../entrypoints/app.content/queryInsights/useApp.tsx).

### The sample sent when a check fails

After an export from the Standard query builder, Firexport checks the file. It compares the number of rows with the number the console shows, and it checks that every row was matched with the exact document. If the check passes, no sample is sent.

If it fails, the `export` event also carries a sample, so that the bug can be found. **It holds document IDs and field names, never the values of a row or a document.** This applies to Free and Pro.

| What went wrong | What is sent |
|---|---|
| A row had no matching document | `integrity_samples`: up to 3 entries with the row number, the document ID as the page shows it and as Firexport read it, the ID of a captured document that almost matches, and the cause. If the table had no document ID column, the first column names. `integrity_causes`: a count per cause |
| A document lacked a field shown on screen | `integrity_samples`: up to 3 entries with the row number, the document ID, the names of those fields and the names of all top-level fields of the document |
| Rows are missing, or the total could not be read | `integrity_samples`: for up to 50 pages, the text of the page counter and the number of rows. No document content |

No other screen sends a sample. Code: `sampleIntegrity` in [`firestore/util.ts`](../entrypoints/app.content/firestore/util.ts).

### When events leave

Events wait in a queue in `storage.local` and are sent in batches. `page_view` and `ui_view` wait about five seconds. If sending fails, the queue keeps up to 200 events for up to 7 days and tries again later.

## Mixpanel profile

One profile per install, under the same random ID.

- **Set once:** when the install was recorded, its origin and week, the browser and the first version.
- **Account email**, in plain text, as `$email`. Updated when it changes.
- **Current state**, sent when it changes: plan, export settings, whether the read meter tab and the logo are hidden, the popup theme, and the number of quick queries.

Names and contents of quick queries are not in it, and neither is the license key. Code: [`profile.ts`](../entrypoints/background/analytics/profile.ts), [`identity.ts`](../entrypoints/background/identity.ts).

## IP address lookup

Firexport asks `https://api.ipify.org/?format=json` for your public IP address and puts the answer into the events as `ip`. The request itself carries no Firexport data. The answer is reused for up to 10 minutes, or until the browser unloads the background script. If there is no answer within a second, the event goes without an address. As with any web request, ipify and Mixpanel also see the address you connect from.

## Console-change report

Firexport depends on markup and responses that Google can change at any time. When it can no longer read one of nine known places, it sends a short report to a function run by the project.

It contains:

- the name of the place, for example `runquery_unparsed`
- the Firexport version, and the browser name with its major version
- the console language and, if known, the Firestore edition
- `shape`: the names and types of the top-level keys that were found, or a counter label with its digits removed. At most 200 characters
- whether it is a development build

It does not contain the install ID, email, address, project ID or any document content. Each place is reported at most once a day per version. A matching `console_miss` event then goes to Mixpanel, and that one does have the common properties above.

Code: [`background/consoleMiss.ts`](../entrypoints/background/consoleMiss.ts), [`utils/consoleMiss.ts`](../utils/consoleMiss.ts). More in [console-change-alerts.md](console-change-alerts.md).

## Feedback

Firexport sends no feedback itself. **Send feedback** in the popup has links to the issue forms on GitHub. The link for a bug report carries the Firexport version, the browser with its major version, and the language Firexport is shown in. GitHub gets them when you open the link, and you can change them in the form before you post.

When something fails that Firexport did not expect, a notice in the console has the same link. It also carries which screen it was, from a fixed list, what failed (an export, a copy) and the reason, either a code or message of Firexport's own or only the name of the error. It does not carry the error message of anything else, the project, or the address of the page. Nothing is sent unless you click it.

Code: [`utils/github.ts`](../utils/github.ts), [`FeedbackView.tsx`](../entrypoints/popup/FeedbackView.tsx), [`reportFailure.tsx`](../entrypoints/app.content/reportFailure.tsx).

Version 2.1.0 and earlier had a form in the popup instead: see [What earlier versions sent](#what-earlier-versions-sent).

## Cloud save

Cloud save keeps your settings and quick queries in the project's own Firestore, so they come back on another computer. **It is on for every Google account you sign in to Firexport with.** Without a sign-in nothing is saved.

What is stored, under your Google account email:

| Data | Contents |
|---|---|
| Settings | Export options, query explain view, whether the read meter tab is hidden, display options, the fields you chose to show in panel lists (**these are your field names**), the columns of the user table |
| Quick queries, one record per project ID | Names, collections, fields and **filter values** |
| With each record | Your Google account ID, the Firexport version, the time of the last write and the expiry date |

Signing in passes a Google ID token to Firebase Authentication in the project `firexport---prod`, which creates a user there. The token holds your email address, name and picture address.

**Automatic sign-in.** When you open the console with an account that is not signed in, Firexport asks Google, without a window, whether that account already gave its consent. After a no, it waits a day before asking again. The console email is sent to Google as a hint. If the account never gave consent, Google says no and nothing reaches Firexport's servers. If it did, for example on another computer, cloud save turns on for it here too.

**Stopping it.** Sign out in the popup. This withdraws the permission you gave Google, on all your computers. The stored copy stays, and there is no delete button for it. It expires 24 months after the last write. To have it deleted sooner, write to jerry@firexport.dev. On the free plan, switching the active project deletes the stored quick queries of the other projects.

Script code, Gemini settings, feature switches, the license and read counts are not saved. Code: [`utils/cloudBackup.ts`](../utils/cloudBackup.ts), [`cloudBackup/engine.ts`](../entrypoints/background/cloudBackup/engine.ts), [`cloudBackup/remote.ts`](../entrypoints/background/cloudBackup/remote.ts), [`google/firebaseAuth.ts`](../entrypoints/background/google/firebaseAuth.ts). Access rules: [`firestore.rules`](../firebase/backups/firestore.rules).

## License checks

Licenses are sold and checked by Lemon Squeezy. Firexport calls its license API directly.

| Call | Sent | When |
|---|---|---|
| `activate` | License key, a new random name for this activation | You enter a key |
| `validate` | License key, and the activation ID if there is one | You enter a key, or a stored key is checked again when an Export button appears in the console or the popup opens |
| `deactivate` | License key, activation ID | You deactivate the license on this device |

No email, project or usage data is sent. Without a key there is no call. Code: [`lemonsqueezy.api.ts`](../entrypoints/background/api/lemonsqueezy.api.ts).

## Welcome and uninstall pages

**Welcome.** After a new install, `https://firexport.dev/welcome/` opens in a new tab. It does not open if an administrator installed the extension, or if a console tab was already open. If Firefox refused technical data, open tabs are not counted, so the page opens even with a console tab open.

**Uninstall.** The browser opens `https://firexport.dev/uninstalled/` after you remove the extension.

Both addresses carry `id` (the install ID), `origin`, `installed_at`, `cohort`, `v` (version), `browser` and `lang`. The welcome page also gets `ct` (number of open console tabs) and `arm`. If Firefox refused technical data, only `v`, `browser` and `lang` are left, plus `arm` on the welcome page. After that you are on a normal website, and [its privacy policy](https://firexport.dev/privacy/) applies.

Code: [`onboarding.ts`](../entrypoints/background/onboarding.ts), [`uninstall.ts`](../entrypoints/background/uninstall.ts).

## Google APIs you connect

Importing, editing, renaming, document history, scripts and some other tools use your own Google account. They call Google directly with a token that you grant. Your documents travel between your browser and Google. They do not pass through Firexport's servers.

Tokens stay in the browser's session storage and are used only by the background script. Firexport receives no refresh token. Signing in and out also contacts `accounts.google.com` and `oauth2.googleapis.com`. Code: [`background/google/`](../entrypoints/background/google).

**Gemini.** Some tools ask the console's own Gemini panel a question. Firexport types the text into that panel, and the console sends it to Google. The text can hold your question, collection and field names, the query with its values, your script and the error it ended with. It does not go to Firexport.

**Update check.** "Check for updates" in the popup asks the browser, which asks its extension store.

## What is never sent

These stay on your device, apart from files you save yourself and the Google services described above:

- exported files
- Firestore documents and cell values. The exceptions are quick queries in cloud save and a raw error message. Document IDs can also be in the console address and in the failed-check sample
- user records from Authentication. The password hash field is dropped before the records reach the extension
- security rules and index definitions
- query insights data
- script code and script results
- read meter counts
- Google tokens

They are kept in the memory of the tab or in the extension's storage. See [architecture.md](architecture.md#storage-and-what-stays-on-the-device).

## What earlier versions sent

Up to version 2.0.8, the events also carried these. They were removed or replaced in version 2.1.0:

- the title of the console tab (`current_page_title`)
- the filter values of a query, in `$current_url` and `query`
- the license key and the activation ID (`licenseKey`, `instanceId`)
- the buyer's email address on `purchased` (`customer_email`)
- the first affected row and its full document, when an export failed its check (`integrity_row`, `integrity_document`)

Events that such a version had not sent yet when it was updated go out as they were made, for up to 7 days.

Up to version 2.1.0, the popup had a feedback form. When you pressed Send, the project's own Firestore received the message, the topic, the email address if you typed one, the Firexport version, the browser, the popup language, the time and, unless Firefox refused technical data, the install ID. An unsent draft stayed on the device; updating deletes it.

## Changing what is sent

If you change a request, an event or a property, update this page in the same pull request. Check these too:

- `data_collection_permissions` in [`wxt.config.ts`](../wxt.config.ts), if it is a new kind of data
- [`dataCollection.ts`](../entrypoints/background/dataCollection.ts), if it should follow the Firefox switch
- [amo-review-notes.md](amo-review-notes.md), which explains the requests to Firefox reviewers
