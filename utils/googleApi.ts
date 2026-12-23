// The contract for calling Google APIs with the permissions (OAuth) of the user's Google account (2026-10-12, by
// design). The callers (the content script of the console tab, the popup, extension pages) and the background share it.
// **The token never leaves the background**: what is here is only the shape of the messages and the errors.
//
// These are some of the places that call it. The Google account screen of the toolbar popup (popup/AccountView.tsx)
// signs in, allows access, signs out and changes the active project. The import dialogs in the console tab (2026-10-12;
// `firestoreWrite` for the icon of a collection in Panel view, `authUsersWrite` for "Several at once" of the "Add user"
// split button in Authentication > Users) write. The dialog that edits a whole document at once (2026-10-20,
// firestore/edit/DocEditDialog.tsx) saves with `firestoreWrite` (one `commit`) when the console account is connected
// with the `firestore` scope. The dialog that edits a user (2026-10-26, auth/editUser/EditUserDialog.tsx; from
// 2026-10-24 to 10-26 it was `authClaimsRead` and `authClaimsWrite` of auth/claims/ClaimsDialog.tsx, which only edited
// claims) reads and changes one user with `authUserRead` and `authUserUpdate` (scope `identityToolkit`). The advanced
// "Add user" dialog (2026-10-26, auth/addUser/AddUserDialog.tsx) creates one user with `authUserCreate` (scope
// `identityToolkit`; it takes a password, as `authUserUpdate` does for a new one). All of these calls are made only in
// a build whose manifest has `identity` (every build since 2026-10-21 (1.4.14), see `GOOGLE_API_RELEASE` in
// scripts/google-api-release.mjs): `hasGoogleApiPermission` and `canSignInWithGoogle` below. In a build without it,
// their buttons and dialogs do not appear either, except DocEditDialog, which then saves by pressing the console.

import type { ProjectAccess } from './googleProject'

/**
 * The storage.local key that holds the connected accounts and their granted scopes (no tokens). The background writes
 * it and the popup listens to it (when it changes, the popup reads the list again).
 */
export const GOOGLE_ACCOUNTS_KEY = 'googleOAuthAccounts'

/**
 * Whether this build can sign in with Google: the manifest has the `identity` permission and the API exists. The popup
 * uses this to decide whether to draw the Google account button. It is true in every build since 2026-10-21 (1.4.14)
 * (on 2026-10-20 only in dev builds, and from 2026-10-14 to 10-20 false in every build; see `GOOGLE_API_RELEASE` in
 * scripts/google-api-release.mjs). It does not check whether there is an OAuth client ID: `googleConnections` of the
 * background answers that with `available` (the view opens and only the connect button is off).
 */
export function canSignInWithGoogle(): boolean {
  return hasGoogleApiPermission() && typeof browser.identity?.launchWebAuthFlow === 'function'
}

/**
 * Whether the manifest has the `identity` permission. The content script cannot see `browser.identity` (only extension
 * pages and the background have it), so the entry points inside the console (the import icon of a collection in Panel
 * view, the "Add user" split button in Authentication > Users and others) look only at this. The background does the
 * connecting and the writing. Where there is no `getManifest` the call throws (hence the try) and the result is false
 * (this was the case in the onboarding demo, which was removed on 2026-11-23).
 */
export function hasGoogleApiPermission(): boolean {
  try {
    return browser.runtime.getManifest().permissions?.includes('identity') === true
  } catch {
    return false
  }
}

/**
 * The permissions a caller can ask for. **Only names are accepted**: if a message could carry a scope URL, a single bug
 * in a caller could ask for a broad scope like `cloud-platform`. Adding a scope means adding a line here, and that gets
 * reviewed. `cloud-platform` was added this way on 2026-10-24 for the claims dialog, and was replaced on 2026-10-26 by
 * the narrower `identityToolkit` (below).
 */
export const GOOGLE_API_SCOPES = {
  // Reading and writing Firestore data. The same scope as for Datastore.
  firestore: 'https://www.googleapis.com/auth/datastore',
  // From 2026-10-12 to 10-26 there was `firebase` here (`https://www.googleapis.com/auth/firebase`, "View and
  // administer all your Firebase data and settings"), which `accounts:batchCreate` of the Authentication import asked
  // for. The import moved to `identityToolkit` (it worked with that scope, measured), so nothing asks for it any more
  // and the name was removed (before taking the scope out of data access on the OAuth consent screen). Even if an
  // account granted that scope earlier, it is not asked for again (`currentScopeUrls` in background/google/oauth.ts).
  // **Do not add the name back**: asking for a scope that is no longer on the consent screen can bring up the
  // "unverified app" warning.
  //
  // Reading and changing the custom claims of one Authentication user (Identity Toolkit `accounts:lookup` and
  // `accounts:update`, since 2026-10-24). Both methods refused a token of the `firebase` scope with 403
  // `ACCESS_TOKEN_SCOPE_INSUFFICIENT` (measured in `firexport-test`; `accounts:query` was 200). At first
  // `cloud-platform` was asked for, following discovery, but the REST reference of Identity Platform lists
  // `identitytoolkit` for both methods as well, so this was changed to the narrower one (2026-10-26). Since 2026-10-26
  // the dialog that edits a user, in the place of the claims dialog, asks for it (`authUserRead` and `authUserUpdate`,
  // the same two methods). There is one token per account, so once it is granted, the tokens for that account's other
  // calls carry this scope too (`getAccessToken` in oauth.ts asks again for every granted scope).
  //
  // Since 2026-10-26 the advanced "Add user" (`authUserCreate`: `accounts:lookup` and `accounts:batchCreate`) uses this
  // scope too. Discovery does not list this scope for `batchCreate`, but it worked in `firexport-test` with a token
  // that has only this scope (measured). The same day the Authentication import (`authUsersWrite`) also moved from
  // `firebase` to this scope, so claims, the advanced "Add user" and the import need only one consent.
  identityToolkit: 'https://www.googleapis.com/auth/identitytoolkit',
  // Reading the list of Firebase projects (Firebase Management `projects.list`, 2026-11-18; all projects of the Google
  // account). It fills the active project select of the popup (popup/AccountView.tsx). A window that asks for data
  // access (the two above) always asks for this too (`withProjectList` of the background, the same way as sign-in, by
  // design). "Project list [Allow access]" in the permission rows of the popup is for accounts that granted data access
  // before that. It is the narrowest read among the four in "Authorization scopes" of the reference (`cloud-platform`,
  // `cloud-platform.read-only`, `firebase`, `firebase.readonly`). **This scope must be in data access on the OAuth
  // consent screen.**
  projects: 'https://www.googleapis.com/auth/firebase.readonly',
} as const

export type GoogleApiScope = keyof typeof GOOGLE_API_SCOPES

export function isGoogleApiScope(value: unknown): value is GoogleApiScope {
  return typeof value === 'string' && Object.hasOwn(GOOGLE_API_SCOPES, value)
}

/**
 * The codes of the errors that the background throws. Any other code is the status given by Google
 * (`PERMISSION_DENIED`, `NOT_FOUND` and so on, the names in google.rpc.Code) or `HTTP_<status>` or `NETWORK_ERROR`.
 */
export const GOOGLE_API_ERRORS = {
  /**
   * Not usable in this build: the OAuth client ID is empty or there is no `identity` permission (every build has it
   * since 2026-10-21 (1.4.14), see `GOOGLE_API_RELEASE` in scripts/google-api-release.mjs).
   */
  unavailable: 'google_api_unavailable',
  /**
   * There is no usable token and a new one could not be obtained silently. Call `googleConnect` from where the user
   * presses.
   */
  consentRequired: 'google_api_consent_required',
  /** The consent window was closed or consent was refused. */
  consentCancelled: 'google_api_consent_cancelled',
  /** Several accounts are connected and the call did not say which one. */
  accountRequired: 'google_api_account_required',
  /**
   * The shape of the message is wrong (path, project, list of writes and so on). Rejected before anything is sent to
   * Google.
   */
  invalidRequest: 'google_api_invalid_request',
  /**
   * The silent flow ended without an answer from Google (a timeout, the network, `launchWebAuthFlow` rejecting). This
   * differs from "no consent": it is tried again at the next occasion. The connect flow (background/google/oauth.ts;
   * the identity for cloud save goes through it too) has used this since 2026-11-06. Before that, only the identity
   * flow of the cloud backup told the two apart.
   */
  unreachable: 'google_api_unreachable',
  /**
   * Basic, and this project is not the free project (2026-11-18, utils/googleProject.ts). Thrown before a token is
   * fetched. The detail text is the ID of the free project and is only shown on the screen. The dialogs show the line
   * about the limit of one project before this can happen, so it is reached only when the pass ended in between or the
   * project was changed in the popup.
   */
  projectLimit: 'google_api_project_limit',
  /**
   * Basic, and there is no active project yet (2026-11-20, utils/googleProject.ts). The first project used is not set
   * automatically: the user sets it with [Activate this project ({ID})] in the dialog (`googleFreeProjectClaim`).
   * Thrown before a token is fetched. The dialogs show that line first, so it is reached only when the pass ends while
   * a dialog is open.
   */
  projectUnclaimed: 'google_api_project_unclaimed',
  /**
   * A read-only script run tried to send a write (2026-12-16, `assertReadOnly` in background/google/firestoreFetch.ts).
   * It was not sent. The detail text is the RPC name or the method of that request (`commit`, `batchWrite`, `PATCH` and
   * so on).
   */
  readOnly: 'google_api_read_only',
} as const

/**
 * An error that crosses the message boundary. The messageHandler of the background carries only `name` and `message`,
 * and the caller restores it with `fromMessageError`. `message` is `code` or `code: detail text`. The detail text is
 * what Google gave, unchanged, so **it can contain user data such as document paths and emails**: it may be shown on
 * the screen but is not sent in analytics events. If Google gave a reason with a 403 (`reason` of ErrorInfo), the
 * detail text starts with `reason: text`, which `deniedReasonOf` reads.
 */
export class GoogleApiError extends Error {
  readonly code: string
  readonly detail: string

  constructor(code: string, detail = '') {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'GoogleApiError'
    this.code = code
    this.detail = detail
  }
}

export function fromMessageError(error: { name?: string; message?: string }): Error {
  const message = error.message ?? ''

  if (error.name !== 'GoogleApiError') {
    return new Error(message)
  }

  const colon = message.indexOf(': ')

  return colon === -1
    ? new GoogleApiError(message)
    : new GoogleApiError(message.slice(0, colon), message.slice(colon + 2))
}

/**
 * The reasons of a 403 that the screen wants to tell apart (`reason` of Google's ErrorInfo): the scope has to be
 * granted again (`ACCESS_TOKEN_SCOPE_INSUFFICIENT`), the API is off in the consumer project (`SERVICE_DISABLED`), there
 * is no permission to use the quota project (`USER_PROJECT_DENIED`), or the IAM permission of that project is missing
 * (`IAM_PERMISSION_DENIED`). Any other reason is still in the detail text as it is.
 */
export const GOOGLE_API_DENIED_REASONS = [
  'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
  'SERVICE_DISABLED',
  'USER_PROJECT_DENIED',
  'IAM_PERMISSION_DENIED',
] as const

export type GoogleApiDeniedReason = (typeof GOOGLE_API_DENIED_REASONS)[number]

/**
 * The reason of a 403 that the background put in front of the detail text of the error. null if it is not one of the
 * four above.
 */
export function deniedReasonOf(error: unknown): GoogleApiDeniedReason | null {
  if (!(error instanceof GoogleApiError)) {
    return null
  }

  const colon = error.detail.indexOf(': ')
  const head = colon === -1 ? error.detail : error.detail.slice(0, colon)

  return (GOOGLE_API_DENIED_REASONS as readonly string[]).includes(head) ? (head as GoogleApiDeniedReason) : null
}

/**
 * A project ID. The same characters as in auth/capture.ts and indexes/capture.ts (including the `.` and `:` of a
 * domain-scoped project, `example.com:p`). The background rejects by it before sending, and the import dialogs of the
 * console check the value frozen from the URL by the same rule. That is why it is here and not in a background module
 * (so that the content bundle does not import a background module).
 */
export const GOOGLE_PROJECT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,127}$/
/** `(default)` or a named database. The same as in indexes/capture.ts. */
export const FIRESTORE_DATABASE_PATTERN = /^\(default\)$|^[a-z][a-z0-9-]{0,62}$/
/**
 * The number of writes that one commit or batchWrite accepts: Firestore's limit. More than that is not sent (the caller
 * splits it).
 */
export const FIRESTORE_WRITES_PER_REQUEST = 500
/**
 * The number of users that one `accounts:batchCreate` accepts. The limit of the Admin SDK
 * (`MAX_UPLOAD_ACCOUNT_BATCH_SIZE`) and the batches of firebase-tools are the same; discovery gives no number. More
 * than that is not sent (the caller splits it).
 */
export const AUTH_USERS_PER_REQUEST = 1000
/** The length of a UID: `isUid` of the Admin SDK (1 to 128 characters). */
export const AUTH_MAX_UID_LENGTH = 128
/**
 * The length of the password of a new user (2026-10-26, the advanced "Add user"). The minimum is `isPassword` of the
 * Admin SDK (at least 6 characters) and Firebase's default rule. `batchCreate` accepted even 3 characters (measured in
 * `firexport-test`), so both the dialog and the background block it. The maximum is the most that a Firebase password
 * policy accepts (4096 characters).
 */
export const AUTH_MIN_PASSWORD_LENGTH = 6
export const AUTH_MAX_PASSWORD_LENGTH = 4096
/**
 * The UTF-8 bytes of custom claims: the limit in the Firebase documentation. The Auth import (auth/import/convert.ts),
 * the claims dialog (auth/claims/model.ts) and the background all look at it (moved from convert.ts on 2026-10-24).
 */
export const MAX_CLAIMS_BYTES = 1000
/**
 * The names Firebase does not accept as top-level keys of custom claims (`RESERVED_CLAIMS` of the Admin SDK). Moved in
 * the same way as above.
 */
export const RESERVED_CLAIMS: ReadonlySet<string> = new Set([
  'acr',
  'amr',
  'at_hash',
  'aud',
  'auth_time',
  'azp',
  'cnf',
  'c_hash',
  'exp',
  'iat',
  'iss',
  'jti',
  'nbf',
  'nonce',
  'sub',
  'firebase',
])

/** Which database it is: the project ID and the database ID (`(default)` or a name), as they are. */
export type FirestoreTarget = { projectId: string; databaseId: string }

/**
 * One read. All paths are **relative to `documents`** (`users`, `users/u1`, `users/u1/orders`). A `parent` of `''` is
 * the root of the database. `structuredQuery` and `structuredAggregationQuery` are passed on as the JSON of Firestore
 * REST, and Firestore checks them. The response is the REST JSON as it is, too (`valueObjToValue` in
 * `app.content/firestore/value.ts` reads those values).
 *
 * **Reads are billed**: unlike the paths until now, which pass on what the console has already received, this reads
 * anew every time. Showing first how many will be read is the job of the screen that calls it.
 */
export type FirestoreReadRequest =
  | { op: 'listCollectionIds'; parent: string; pageSize?: number; pageToken?: string }
  /** With `readTime` it is the version at that time (PITR; 2026-10-23, document history). In the RFC 3339 `Z` form. */
  | { op: 'getDocument'; path: string; mask?: string[]; readTime?: string }
  | {
      op: 'listDocuments'
      collection: string
      pageSize?: number
      pageToken?: string
      orderBy?: string
      mask?: string[]
      showMissing?: boolean
    }
  | { op: 'runQuery'; parent: string; structuredQuery: object }
  | { op: 'runAggregationQuery'; parent: string; structuredAggregationQuery: object }
  /**
   * The database itself (`projects.databases.get` of the admin API; 2026-10-23, document history). The response is
   * REST's `Database` as it is, and document history reads only `pointInTimeRecoveryEnablement` and
   * `earliestVersionTime`. It is not a document read, so it is not billed.
   */
  | { op: 'getDatabase' }

/**
 * One write. `writes` is the `Write` JSON of Firestore REST as it is, up to 500 at a time. `commit` is atomic (all
 * succeed or none does), while with `batchWrite` each write succeeds on its own and `status` in the response tells
 * about them one by one. **The document name of every write must be under the database of `target`**, otherwise it is
 * not sent (so that the project the calling screen says it writes to and the place where it really writes cannot
 * differ).
 */
export type FirestoreWriteRequest = { op: 'commit' | 'batchWrite'; writes: object[] }

/**
 * Creating one index (2026-12-20, creating indexes from Gemini in query explain). Only the fields of the Admin API's
 * `Index` that we send: the background rebuilds it from this allow list and sends nothing if there is an unknown field.
 * **`unique` is not accepted** (it is never suggested). `density` is always `DENSE` (non-sparse in the console), and
 * with MongoDB compatibility there are `apiScope` and `multikey: true`. The screen decides these, not Gemini.
 */
export type FirestoreNewIndex = {
  queryScope: 'COLLECTION' | 'COLLECTION_GROUP'
  fields: FirestoreNewIndexField[]
  density: 'DENSE'
  apiScope?: 'MONGODB_COMPATIBLE_API'
  multikey?: true
}

export type FirestoreNewIndexField =
  | { fieldPath: string; order: 'ASCENDING' | 'DESCENDING' }
  | { fieldPath: string; arrayConfig: 'CONTAINS' }

/**
 * One index request (2026-12-20): create, read its operation (a long-running operation, for the progress), or delete.
 * The names of operations and indexes are as the Admin API gave them and **must be under the database of `target`**,
 * otherwise it is not sent. The response is the REST JSON as it is (an `Operation` for creating and for reading the
 * operation, `{}` for deleting). It is not a document read, so it is not billed as reads.
 */
export type FirestoreIndexRequest =
  | { op: 'createIndex'; collectionGroup: string; index: FirestoreNewIndex }
  | { op: 'getOperation'; operation: string }
  | { op: 'deleteIndex'; index: string }

/**
 * One HTTP request made by the Firestore server SDK that the Worker of a script runs (2026-12-16), as it is (gax REST
 * fallback). The background checks only the wall (see the header comment of background/google/firestoreFetch.ts) and
 * sends it with the token attached.
 */
export type FirestoreFetchRequest = { url: string; method: string; headers?: Record<string, string>; body?: string }

/**
 * Its response. The HTTP status is passed on whatever it is: the SDK handles Google's error JSON. If the response is
 * large (`parts` > 1), `body` is the first part, and the rest is collected with `firestoreFetchPart`, giving `partsKey`
 * and 2 to `parts` in order, and joined (one extension message cannot exceed 64 MiB).
 */
export type FirestoreFetchResponse = {
  account: string
  status: number
  headers: Record<string, string>
  body: string
  parts: number
  partsKey?: string
}

/**
 * Which project's Authentication it is. A tenant is not accepted: the destination is the one user list of that project.
 */
export type AuthTarget = { projectId: string }

/**
 * The fields of `UserInfo` in Identity Toolkit v1 that we send (Firexport's Auth export in reverse). The background
 * rebuilds the user from this allow list and sends nothing if there is an unknown field. **Passwords (`passwordHash`,
 * `salt`, `rawPassword`) are not accepted** (our export does not have them, and to accept hashes the user would have to
 * enter the project's hash settings). `createdAt` and `lastLoginAt` are strings of epoch milliseconds,
 * `customAttributes` is the text of a JSON object, and `enrolledAt` is an RFC 3339 string.
 */
export type AuthUserInfo = {
  localId: string
  email?: string
  emailVerified?: boolean
  displayName?: string
  photoUrl?: string
  phoneNumber?: string
  disabled?: boolean
  customAttributes?: string
  createdAt?: string
  lastLoginAt?: string
  providerUserInfo?: { providerId: string; rawId: string; email?: string; displayName?: string; photoUrl?: string }[]
  mfaInfo?: { mfaEnrollmentId?: string; displayName?: string; phoneInfo: string; enrolledAt?: string }[]
}

/**
 * One Authentication write. **Create only**: the background fixes `allowOverwrite: false` and `sanityCheck: true` in
 * the body, and the message cannot set them (overwriting could change the email or the providers of an existing UID and
 * take over an end user's account). Up to `AUTH_USERS_PER_REQUEST` users at a time. `op` leaves room for a later
 * `batchDelete`.
 */
export type AuthUsersWriteRequest = { op: 'batchCreate'; users: AuthUserInfo[] }

/**
 * What is picked from the response of `accounts:batchCreate`. Only the per-user failures: `index` is the 0-based
 * position in the `users` of that request, and `message` is Google's text unchanged (it can contain an email, so it is
 * not sent in analytics events). Without failures there is no `error`.
 */
export type AuthUsersWriteResult = { error?: { index: number; message: string }[] }

/**
 * Reads one user (`accounts:lookup`; it began as `authClaimsRead` of the claims dialog on 2026-10-24 and became part of
 * editing a user on 2026-10-26). Only a single UID of that project.
 */
export type AuthUserReadRequest = { localId: string }

/**
 * One federated provider linked to the user (Google, Apple and so on). `password` and `phone` are set by Firebase, so
 * they are not here.
 */
export type AuthLinkedProvider = { providerId: string; rawId: string; email?: string }

/**
 * The fields that the dialog for editing a user changes, picked by the background from the record of `accounts:lookup`.
 * **There is no password hash, salt, times, multi-factor authentication or token** (for the password only whether there
 * is one, `hasPassword`). A field with an empty string counts as missing. `customAttributes` is the server's text
 * unchanged (missing when there are no claims). `providers` has only the federated providers, in the server's order.
 */
export type AuthEditableUser = {
  email?: string
  emailVerified: boolean
  phoneNumber?: string
  displayName?: string
  photoUrl?: string
  disabled: boolean
  hasPassword: boolean
  customAttributes?: string
  providers: AuthLinkedProvider[]
}

/**
 * The result of `authUserRead`. `found: false` when that UID does not exist. The header of the dialog shows the user as
 * the server describes them (email → phone number → display name), so that even if the page changes the UID in the
 * console DOM, the person sees which user will be written.
 */
export type AuthUserReadResult = { found: false } | { found: true; user: AuthEditableUser }

/**
 * Changes one user (2026-10-26, editing a user; one `accounts:update`). It carries **only the fields to change** (an
 * empty request is not sent). The meaning is the same as `updateUser` of the Admin SDK:
 * - `null` removes the field: `deleteAttribute` for the display name and the photo, `deleteProvider: ['phone']` for the
 *   phone number. The email cannot be removed (the same as in the Admin SDK).
 * - `disabled` goes out as `disableUser`, `unlinkProviders` as `deleteProvider`, and `linkProvider` as
 *   `linkProviderUserInfo`, one at a time (that field takes one). `password` and `phone` are neither linked nor
 *   unlinked.
 * - `password` is the new password (`AUTH_MIN_PASSWORD_LENGTH` to `AUTH_MAX_PASSWORD_LENGTH` characters), and Google
 *   hashes it. The current password is neither read nor shown.
 * - `customAttributes` is the claims **as a whole**: the text of a JSON object, where `'{}'` removes them (UTF-8
 *   `MAX_CLAIMS_BYTES`, no `RESERVED_CLAIMS` at the top level).
 * - **If only the email changes, Firebase turns verification off** (measured in the emulator), so the dialog sends
 *   `emailVerified` along when it changes the email.
 *
 * The background sends nothing if there is an unknown field. There is no precondition (whether it changed in the
 * meantime): the dialog reads again right before writing and compares.
 */
export type AuthUserUpdateRequest = {
  localId: string
  email?: string
  emailVerified?: boolean
  password?: string
  phoneNumber?: string | null
  displayName?: string | null
  photoUrl?: string | null
  disabled?: boolean
  customAttributes?: string
  unlinkProviders?: string[]
  linkProvider?: AuthLinkedProvider
}

/**
 * Why nothing was changed: another user already has the new email, the new phone number or the provider account to
 * link. Nothing was written.
 */
export type AuthUserUpdateConflict = 'email' | 'phone' | 'provider'

/**
 * The result of `authUserUpdate`. The background drops the response (the record of that user, which even holds that
 * user's tokens when the password is changed).
 */
export type AuthUserUpdateResult = { updated: true } | { updated: false; conflict: AuthUserUpdateConflict }

/**
 * Creates one user (2026-10-26, the advanced "Add user"; `accounts:lookup` first looks for colliding users, then one
 * `accounts:batchCreate`). `user` is the same allow list as for the import (`AuthUserInfo`, rebuilt by the background),
 * and `password` is taken separately: the background sends it as that user's `rawPassword` (Google hashes it). A
 * password only together with an email, `AUTH_MIN_PASSWORD_LENGTH` to `AUTH_MAX_PASSWORD_LENGTH` characters. **Create
 * only**: the background fixes `allowOverwrite: false` and `sanityCheck: true` in the body.
 */
export type AuthUserCreateRequest = { user: AuthUserInfo; password?: string }

/**
 * The field whose collision stopped the create: whichever of the UID, email, phone number or user ID at a provider
 * another user already has.
 */
export type AuthUserConflict = 'uid' | 'email' | 'phone' | 'provider'

/**
 * The result of `authUserCreate`. `conflict` is the collision found by the lookup before the create (nothing was
 * written; if there are several, one of them, in the order UID → email → phone number → provider). `rejected` is the
 * text with which Google refused that user, unchanged (the per-user error of `batchCreate`; it can contain an email, so
 * it is not sent in analytics events).
 */
export type AuthUserCreateResult =
  | { created: true }
  | { created: false; conflict: AuthUserConflict }
  | { created: false; rejected: string }

/**
 * One connected account. There is no token. `expiresAt` is the end of the token currently held (epoch ms), or null when
 * there is no token (after the browser was restarted).
 */
/**
 * One connected account. Only `googleConnections` carries `signedIn`: whether it is signed in (an account turned on in
 * cloud save, 2026-11-06). If false, it is an account that only granted permissions (an old account that was only
 * "connected"). The screen picks the button by it: [Sign in] when not signed in (one window asks for sign-in and the
 * permission together), [Allow access] when signed in.
 */
export type GoogleConnection = {
  account: string
  scopes: GoogleApiScope[]
  expiresAt: number | null
  signedIn?: boolean
}

export type GoogleApiMessages = {
  /**
   * The connected accounts (signed in, or with permissions granted). `signedIn` is whether the account is signed in: an
   * account turned on in cloud save (2026-11-06). Otherwise it is an account that only granted permissions.
   */
  googleConnections: {
    req: Record<string, never>
    res: { available: boolean; connections: (GoogleConnection & { signedIn: boolean })[] }
  }
  /**
   * Opens a window and signs in, together with the permissions when there are scopes (by design, asked in one go). With
   * empty scopes it is sign-in only. When it finishes, cloud save is signed in too.
   */
  googleConnect: { req: { scopes: GoogleApiScope[]; account?: string }; res: GoogleConnection }
  /**
   * Whether that account in the connection list can get a token for those scopes **silently** (2026-10-23; the import
   * dialogs ask when they open). If the token it holds is still valid, that is enough, otherwise it tries to get a new
   * one silently. If it cannot, it throws `google_api_consent_required`. The token is not returned. It calls no Google
   * API, so there is no billed read.
   */
  googleCheck: { req: { account: string; scopes: GoogleApiScope[] }; res: { account: string } }
  googleDisconnect: { req: { account: string }; res: { disconnected: true } }
  /**
   * Whether the features that use Google access can be used in that project (2026-11-18, utils/googleProject.ts). The
   * background decides about the plan (whether the pass has ended). It does not call Google. `freeProject` is the
   * current free project (null when there is none), and is included even with Advanced.
   */
  googleProjectAccess: {
    req: { projectId: string }
    res: { access: ProjectAccess; freeProject: string | null }
  }
  /**
   * The current free project (null when there is none) and the plan, asked without a project (2026-11-18, when the
   * Google account screen of the popup opens, popup/AccountView.tsx). `licensed` is the same decision as the `licensed`
   * of `googleProjectAccess`.
   */
  googleFreeProject: {
    req: Record<string, never>
    res: { licensed: boolean; freeProject: string | null }
  }
  /**
   * The Firebase projects that the connected accounts can see (2026-11-18, the active project select of the popup). It
   * calls `projects.list` for each account with the `projects` scope and merges the results (duplicates removed by
   * project ID, in ID order). `listed` is whether there was an account with that scope; if not, the list is empty and
   * no call is made. **Accepted only from the popup (an extension page).** `accounts` is the accounts that returned the
   * project, in the order of the connection list (2026-11-20, the select groups by account; a project shared by several
   * accounts has several). `reconnect` is the accounts recorded as having granted that scope for which Google did not
   * give a token silently (2026-11-21, `google_api_consent_required` and `UNAUTHENTICATED`). There are no rows from
   * those accounts, and the popup shows [Allow access] for them again. When there is such an account, it does not throw
   * even if other accounts fail.
   */
  googleProjectList: {
    req: Record<string, never>
    res: {
      listed: boolean
      projects: { projectId: string; displayName: string; accounts: string[] }[]
      reconnect: string[]
    }
  }
  /**
   * Changes the free project (the active project on the screen) to this one. Only the select of the popup calls it
   * (2026-11-18, third version). **Accepted only from the popup (an extension page).** The answer is
   * `googleProjectAccess` after the change. Since 2026-11-20, when Basic changes to another project, the quick queries
   * of the previous project are deleted and the settings are reset to their defaults before the change
   * (background/google/projectSwitch.ts; the popup warns first).
   */
  googleFreeProjectSet: {
    req: { projectId: string }
    res: { access: ProjectAccess; freeProject: string | null }
  }
  /**
   * Sets this project as the active project **only when there is none yet** (2026-11-20: it is not set automatically,
   * the user confirms once). [Activate this project ({ID})] in a console dialog sends it (the caller checks
   * `isUserGesture`). If there already is one, it is not changed: changing is still only `googleFreeProjectSet` of the
   * popup. With Advanced nothing is set. The answer is `googleProjectAccess` afterwards.
   */
  googleFreeProjectClaim: {
    req: { projectId: string }
    res: { access: ProjectAccess; freeProject: string | null }
  }
  firestoreRead: {
    /**
     * The background does not look at `usage`. It tells Console usage (`noteGoogleApiCall` in
     * app.content/firestore/readMeter.ts) which item to record the call under: with `script` it is "Script" (the
     * structure scan of scripts; 2026-12-16, firestore/schema/scan.ts), otherwise "Firexport".
     */
    req: { account?: string; target: FirestoreTarget; request: FirestoreReadRequest; usage?: 'script' }
    res: { account: string; result: any }
  }
  firestoreWrite: {
    req: { account?: string; target: FirestoreTarget; request: FirestoreWriteRequest }
    res: { account: string; result: any }
  }
  /**
   * Creating an index, reading the operation and deleting an index (2026-12-20, Gemini in query explain,
   * background/google/firestoreAdmin.ts). The scope and the project gate are the same as for `firestoreWrite`.
   */
  firestoreIndex: {
    req: { account?: string; target: FirestoreTarget; request: FirestoreIndexRequest }
    res: { account: string; result: any }
  }
  /**
   * One Firestore request of a script (2026-12-16; the content script of the console tab takes it from the Worker in
   * the sandbox and passes it on, app.content/firestore/jsQuery/runner.ts). With `readOnly` only reads are sent, and a
   * write is `google_api_read_only`. The project gate and the new token on a 401 are the same as for `firestoreRead`. A
   * second 401 is thrown as `UNAUTHENTICATED` (the place to reconnect).
   */
  firestoreFetch: {
    req: { account?: string; readOnly: boolean; request: FirestoreFetchRequest }
    res: FirestoreFetchResponse
  }
  /**
   * The next part of a large `firestoreFetch` response (`index` is 2 to `parts`). Once the last part is collected, the
   * background forgets it. It also forgets it if it is not collected within 1 minute.
   */
  firestoreFetchPart: { req: { partsKey: string; index: number }; res: { body: string } }
  authUsersWrite: {
    req: { account?: string; target: AuthTarget; request: AuthUsersWriteRequest }
    res: { account: string; result: AuthUsersWriteResult }
  }
  authUserRead: {
    req: { account?: string; target: AuthTarget; request: AuthUserReadRequest }
    res: { account: string; result: AuthUserReadResult }
  }
  authUserUpdate: {
    req: { account?: string; target: AuthTarget; request: AuthUserUpdateRequest }
    res: { account: string; result: AuthUserUpdateResult }
  }
  authUserCreate: {
    req: { account?: string; target: AuthTarget; request: AuthUserCreateRequest }
    res: { account: string; result: AuthUserCreateResult }
  }
}

/**
 * Sends one message to the background. **Call `googleConnect` only from where the user presses**: it opens the consent
 * window. The others open no window and throw `google_api_consent_required` when there is no token.
 */
export async function requestGoogleApi<T extends keyof GoogleApiMessages>(
  type: T,
  data: GoogleApiMessages[T]['req'],
): Promise<GoogleApiMessages[T]['res']> {
  const response = await browser.runtime.sendMessage({ type, data })

  if (response.error) {
    const error = fromMessageError(response.error)

    notifyGoogleApiObservers({ type, data, error })
    throw error
  }

  notifyGoogleApiObservers({ type, data, response: response.data })

  return response.data
}

/**
 * One finished call: what was sent (`type`, `data`) and either the background's answer (`response`) or the error
 * (`error`). A message that could not reach the background (`sendMessage` rejected, in a tab cut off by an extension
 * update) does not come here.
 */
export type GoogleApiCall = {
  type: keyof GoogleApiMessages
  data: unknown
  response?: unknown
  error?: Error
}

const googleApiObservers = new Set<(call: GoogleApiCall) => void>()

/**
 * Listens to calls finished through `requestGoogleApi` (2026-12-11; Console usage counts Firexport's Firestore calls,
 * `noteGoogleApiCall` in app.content/firestore/readMeter.ts). **The only listener is the content script of the console
 * tab**: nobody listens in the popup or on extension pages. If a listener throws, the call is not affected. Calling the
 * returned function stops listening.
 */
export function observeGoogleApi(observer: (call: GoogleApiCall) => void): () => void {
  googleApiObservers.add(observer)

  return () => {
    googleApiObservers.delete(observer)
  }
}

function notifyGoogleApiObservers(call: GoogleApiCall): void {
  for (const observer of googleApiObservers) {
    try {
      observer(call)
    } catch (e) {
      console.log(e)
    }
  }
}
