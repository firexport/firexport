# Console change reports

Built on 2026-12-21, shipped since 2.0.8. When the Firebase console changes something the extension relies on (the shape of a response, an element of the page, a piece of text), the extension in the browser of the first user who meets the change sends the name of one check point to the Firexport server. This document says **what counts as a mismatch, what is sent, and what is not sent**. The server that receives the reports is in [firexport/functions](https://github.com/firexport/functions).

## Why it is detected in users' browsers

The console's DOM and response shapes are not a public contract, so they change without notice. The first to see a changed console is some user, not a test account. The moment the extension in that user's browser knows "this is not what I expect" is the earliest signal there is.

```
Console tab: the content script or the interceptor notices the mismatch
  → background: checks the data collection consent and the once-a-day limit
    → one POST to the server (the same content is also kept as the analytics event console_miss)
```

## Check points

Each point has one name (`point`). The list is `CONSOLE_MISS_POINTS` in `utils/consoleMiss.ts`. The principle is to **report only what is certainly a mismatch**. If a slow network or a user leaving the page counted as one, the signal would be useless.

| point | Where | When |
|---|---|---|
| `pipeline_rows_unparsed` | `entrypoints/app.content/firestore/pipeline.ts` | A 2xx response of a run in the Enterprise editor could not be read as rows |
| `listen_frame_unparsed` | `entrypoints/app.content/firestore/saveData.tsx` | A complete Listen chunk is not JSON |
| `runquery_unparsed` | `entrypoints/app.content/firestore/runQuery.ts` | The `:runQuery` response is not JSON, or not an array |
| `explain_metrics_missing` | same file | The response has `explainMetrics`, but the execution stats cannot be read. A response with no `explainMetrics` at all does not count |
| `doclist_unparsed` | `entrypoints/app.content/firestore/documentList.ts` | The document list response of the Panel view cannot be read. A list of 0 documents is a different thing |
| `auth_users_unparsed` | `authUsersMissOf` in `entrypoints/interceptor/auth.interceptor.ts` | A 2xx response of `accounts:query` cannot be read as a list of users. Requests that only count, projects without users and pages past the end do not count |
| `range_label_unreadable` | `entrypoints/app.content/firestore/util.ts` | No numbers can be read from the result range text (`1 – 50 of 120`) |
| `anchor_timeout:query_title` | `waitForAnchor` in `entrypoints/app.content/firestore/checkAndRender.tsx` | The title of the query builder's results does not appear for 60 seconds |
| `anchor_timeout:panel_header` | same function | 60 seconds pass in the Panel view without finding a single panel |

The 60 seconds of `anchor_timeout` count **only while the tab is visible**, and it is sent only if the user is still on that screen at the end.

### What is not used as a signal

- **A response that does not match the screen.** The same thing happens when the query ran in another tab, or when the new response has not arrived yet. It is not evidence of a changed console.
- **A request that was never seen.** The user may simply not have done that.
- **A low count in Console usage.** If it is off, there is nothing to judge it by.

## What is sent and what is not

`buildConsoleMissBody` (`utils/consoleMiss.ts`) makes the body. These are all of its fields.

| Field | Value |
|---|---|
| `point` | The name from the table above |
| `version` | Extension version |
| `browser` | Browser name and major version (`chrome 131`) |
| `lang` | The console's language (`<html lang>`) |
| `edition` | `standard` or `enterprise`, only when known |
| `shape` | The **top-level key names** of the response that could not be read. For an array, the key names of its first element. For a non-object, the name of the type (`null`, `string`). If it is not JSON, `not_json`. For the range text, its pattern with the digits replaced by `#`. At most 200 characters |
| `dev` | Whether this is a development build |

**Not sent**: project ID, URL, email, install UUID, document contents, response values, row counts.

- **How often.** The content script passes each point to the background only once per page, and the background sends the same `(point, version)` only once per UTC day per install. It is recorded after a successful send, so a failed one is sent again when a later page hits it. The record is `consoleMissSent` in `storage.local`, and only the current day's is kept.
- **Consent.** It goes through the same gate as the analytics events (`isTechnicalDataAllowed()`, `entrypoints/background/dataCollection.ts`). If the user refuses `technicalAndInteraction` in Firefox, nothing goes to the server or to Mixpanel.
- **Permissions.** `host_permissions` did not grow. It is an ordinary cross-origin `fetch` that the background sends as `text/plain`.
- **Messages from the page.** `auth_users_unparsed` is noticed by the interceptor in the page world and passed on with `window.postMessage`. Any script of the page can imitate that message, so the content script accepts only names on the list.

The full list of outgoing data is in [analytics.md](analytics.md).

## What this cannot catch

- A screen nobody opens stays unknown until somebody opens it.
- The console changes and the extension **reads it wrongly but as if it had succeeded** (the meaning of a value changed). There is nothing to detect it by.
- If the console moves a request that is only read from XHR (`:runQuery`, the document list) to fetch, that is "not seen" rather than a mismatch, and it is not caught here.
- Separately from this, `pnpm console:check` compares the shape of the console with a snapshot in a signed-in development browser. That is a manual check that a person runs.
