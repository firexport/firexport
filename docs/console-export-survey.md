# Export gaps in the Firebase console: measurements

Measured on 2026-09-01: which screens of the Firebase console have no export, and which requests bring in the data of those screens. All numbers and strings were read from the real console with a debugger attached to the browser. **What could not be measured is collected in [Not measured](#not-measured). Do not quote the tables of this document without that section.**

The console changes without notice. Below is how it looked on that day; anything measured again later is noted in place, with its date. For the shapes the code relies on today, the comments in the code of each screen are the reference.

Since these measurements the extension has gained exports for Authentication users and for Firestore rules, indexes and query insights (`auth/`, `rules/`, `indexes/` and `queryInsights/` in `entrypoints/app.content/`). There is no export for Data Connect or Storage.

## Conditions

| | |
|---|---|
| Date | 2026-09-01 (KST) |
| Project | A test project on the Blaze plan |
| Console language | Korean. This document gives its labels in English |
| Browser | Chrome 152.0.7977.65, started by `pnpm dev` |
| Method | Attached over CDP: `Page.navigate` + `Runtime.evaluate` + `Network.*`. Read only |
| Seeded data | 2 Auth users (email/password), 1 Storage file and 1 folder, 1 Data Connect `Product` row |

The overflow menus (`more_vert`) and view toggles were opened to see the DOM structure. No item inside a menu was pressed. This is a record of observing the console, and **not one of these measurements proves anything about the extension's own behavior.**

## Grades

Screens fall into three grades, by how far the console already has the data.

| Grade | Meaning |
|---|---|
| **A** | The console draws all of it on the screen (DOM) |
| **B** | The console receives all of it over the network, but shows only part of it |
| **C** | The console never loads it. Getting it takes a separate request |

## Screen by screen

### Firestore Panel view

Opening `/firestore/databases/-default-/data` shows **the Panel view, with no `view` parameter.** The query builder is a second view, reached with the toggle.

- Tabs: Data / Rules / Indexes / Disaster Recovery / Usage / Query insights
- Components: `f7e-multiple-panel-data-viewer`, `f7e-collection-list-fields-panel`, `f7e-panel`
- 3 `cdk-virtual-scroll-viewport`s (collections / document IDs / document details)

The document list request looks like this.

```
GET /v1/projects/{p}/databases/(default)/documents/bigcoll
      ?mask.fieldPaths=_none_&pageSize=300&showMissing=…
```

**Because of `mask.fieldPaths=_none_`, this response has no field values, only document IDs.** The fields arrive over `Listen/channel`.

> **Correction (measured 2026-12-10).** This document first said "only the fields of the one selected document arrive over `Listen/channel`". That was wrong. `Listen` was not read that day, and the statement was an inference from the mask of the list request. In a database with real-time updates on, the console receives the documents of the list with their fields over `Listen`. With them off, the list brings only IDs, and only the selected document is read, with `documents:batchGet` (`PanelListFields.tsx` and `realtime.ts` in `entrypoints/app.content/firestore/listFields/`).

| Data | Grade | Notes |
|---|---|---|
| The one selected document | **B** | The fields are already there |
| List of document IDs / of subcollections | **B** | Subcollections come from `listCollectionIds` |
| Fields of the documents visible in the list | **B** | Only in a database with real-time updates on (2026-12-10) |
| Fields of the whole collection | **C** | The list request brings 300 at a time |

### Data Connect

The console calls it **SQL Connect**, and its component prefix is `firemat-*`.

- Path: `/dataconnect/locations/{loc}/services/{svc}/data?selectedTab={Table}`
- Tabs: Data / Schema / Operations / Monitoring
- The Data tab has a **table view / query editor** toggle. The URL of the query editor is `…/data?selectedTab=Product&view=query-editor`.
- **0 export controls**, both in the table view and in the query editor
- The result panel of the query editor is `firemat-results-list` / `firemat-result-viewer`, with a table/JSON toggle and a history. The JSON can be seen on the screen but not downloaded.

The table view sends this request.

```
POST .../services/{svc}:executeGraphql?alt=json
{"query":"query products {\n products {\n name price stockQuantity description imageUrl category id }\n}",
 "operationName":"products"}

→ {"data":{"products":[{"id":"6c1a…","name":"111","price":0,"stockQuantity":0,…}]}}
```

**One request brings the whole table as plain JSON, with its types preserved.** `price: 0` is a number, not a string. The query has no `limit`. The `mat-paginator` on the screen (Items per page: 50, 1–1 of 1) only pages through an array that has already arrived.

The console receives the schema too.

- `FirebaseDataConnect/GetSchema` → the source of `schema.gql`
- `:introspectGraphql` → the complete SDL (203,128 bytes at the time)

The other RPCs (`ListServices`, `ListSchemas`) are `$rpc/` protobuf-JSON in positional arrays. `executeGraphql` and `introspectGraphql` are ordinary JSON.

### Authentication users

- A real `<table>` (`<user-table>`). Headers: Identifier / Providers / Created / Signed In / User UID / Actions
- `mat-paginator`: Rows per page: 50, `1 – 2 of 2`
- **The `more_vert` menu has a single item, "Password hash parameters". There is no native export.**

The request looks like this (the host is `identitytoolkit.clients6.google.com`, XHR; confirmed on 2026-09-29).

```
POST /v1/projects/{p}/accounts:query
{"limit":"50","offset":"0","sortBy":"CREATED_AT","order":"DESC","expression":[]}
```

It uses `limit` + `offset`, and the console sends a new request with another `offset` for every page (2026-09-29). One more call goes out that only counts (`{"returnUserInfo":false}`).

Response keys: `recordsCount`, `userInfo[].localId` / `.email` / `.passwordHash` / `.emailVerified` / `.passwordUpdatedAt` / `.providerUserInfo[].providerId` / `.federatedId` / `.rawId` / `.validSince` / `.disabled` / `.createdAt`

#### `passwordHash` is not a real hash

The `passwordHash` of the 2 users was checked without looking at the values.

| Check | Result |
|---|---|
| Length | 12 characters for both |
| base64 decoded | 8 bytes for both |
| Are the two equal | **Exactly equal** (matching sha256 fingerprints) |

Hashes of two different users cannot be equal, and a real scrypt hash is 60-odd bytes. **What the console receives is a masked placeholder.** So a list of users taken from the console cannot replace `firebase auth:export`, which has the hashes. The extension drops this field in the interceptor (`utils/authUsers.ts`).

The project's scrypt parameters (`signerKey`, `saltSeparator`, `rounds`, `memoryCost`) arrive in plain text in the `/v2/projects/{p}/config` response of the same host. The extension does not read that request (`entrypoints/interceptor/auth.interceptor.ts`).

#### Screen and network compared

| | Screen | Network |
|---|---|---|
| Provider | An icon, no text | `providerUserInfo[].providerId` = `"password"` |
| Created | `2026. 8. 31.` (no time) | `createdAt` = `"1788165626352"` |
| Signed in | Empty | `validSince`, `passwordUpdatedAt` |
| Email verified / disabled | Not on the screen | `emailVerified`, `disabled` |

### Storage files

- `c10e-files-table`, 4 headers: Name / Size / Type / Last modified
- **The `more_vert` menu has a single item, "Delete bucket". There is no native export.**
- **There is no paginator.**

The request looks like this.

```
GET /v0/b/{bucket}/o?prefix=&internal_legacy=true&delimiter=%2F&maxResults=100
→ {"prefixes":["temp/"],"items":[{…}]}
```

The same URL is requested twice. The first response is `{"error":{"code":200,"message":"See X-Firebase-Storage-XSRF header"}}`, and the second is the real one.

`items[]` has 15 keys: `name`, `bucket`, `generation`, `metageneration`, `contentType`, `timeCreated`, `updated`, `storageClass`, `size`, `md5Hash`, `contentEncoding`, `contentDisposition`, `crc32c`, `etag`, `downloadTokens`

| Screen | Network |
|---|---|
| `4.87 KB` | `size: "4982"` (exact bytes) |
| `2026. 8. 31.` (no time) | `timeCreated` / `updated` in ISO 8601 |
| — | `md5Hash`, `crc32c`, `etag`, `generation`, `metageneration`, `storageClass`, `contentEncoding`, `contentDisposition` |

- **Folders arrive as `prefixes: ["temp/"]`, and the console does not recurse.** A list of the whole bucket is grade C.
- **The response contains `downloadTokens`.** They are the tokens of public download URLs, so copying them into a file lets anyone with the link open those files.

### Others

| Screen | Measured |
|---|---|
| Firestore indexes | No export control. The tab has manual/automatic |
| Firestore usage | 2 tables (billable metrics). No export control |
| Firestore query insights | The tab exists. No export control |
| Realtime Database | Not set up in this project, so the screen was not seen |

## Summary

| Screen | Data | Native export | Grade | Paging |
|---|---|---|---|---|
| Data Connect data / query editor | The whole table, JSON with types | None | **B** | None on the server. All at once |
| Authentication users | Email, UID, providers, flags | None | **B** | `limit`+`offset`, 50 per page |
| Storage files | 15 metadata fields | None | **B** | `maxResults`, no paginator |
| Firestore Panel view (one document / list of IDs) | Fields / IDs | None | **B** | — |
| Firestore Panel view (whole collection) | — | None | **C** | The list request brings 300 at a time |
| Firestore indexes | List of indexes | None | A/B | Not measured |
| Firestore usage / query insights | Tables | None | A | — |

## Not measured

**Do not quote the tables above without this section.**

- **Moving to a second page was not observed.** There was too little seeded data (2 Auth users, 2 Storage entries, 1 Data Connect row). Paging was confirmed only from the request parameters. Only in Authentication was a page actually turned, on 2026-09-29.
- **Whether the console adds a `limit` for a larger Data Connect table is unknown.** It is only certain that there was none that day.
- **The `accounts:query` response was seen with only one provider (password).** Users with social, phone and anonymous sign-in, custom claims and two-factor authentication were seeded separately on 2026-09-29, and their shapes were seen then. TOTP and tenants were not seen even then.
- **Crashlytics, Performance, Analytics, Cloud Messaging, Remote Config, A/B Testing, App Distribution and Test Lab** are not in this project, so none of them was seen.
- **How rows are drawn was seen with only 1 or 2 rows per screen.** Shortened cells, long values and special types were not checked outside Firestore.
- **Nothing was measured in Firefox.**

## Reproducing it

Attach over CDP (port 9333) to the development browser that `pnpm dev` starts, and read with `Page.navigate` → `Runtime.evaluate` (DOM) and `Network.requestWillBeSent` / `Network.getResponseBody` (requests and responses). Skip `Listen/channel`: it is a stream, so `getResponseBody` never finishes.

**Clean up when done.** `pnpm dev` does not end by itself. Left running, it is a browser with a signed-in session and an open port without authentication.
