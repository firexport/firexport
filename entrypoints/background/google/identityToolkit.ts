import {
  AUTH_MAX_PASSWORD_LENGTH,
  AUTH_MAX_UID_LENGTH,
  AUTH_MIN_PASSWORD_LENGTH,
  AUTH_USERS_PER_REQUEST,
  GOOGLE_API_ERRORS,
  GOOGLE_PROJECT_PATTERN,
  GoogleApiError,
  MAX_CLAIMS_BYTES,
  RESERVED_CLAIMS,
} from '../../../utils/googleApi'
import type {
  AuthEditableUser,
  AuthLinkedProvider,
  AuthTarget,
  AuthUserConflict,
  AuthUserCreateRequest,
  AuthUserCreateResult,
  AuthUserInfo,
  AuthUserReadRequest,
  AuthUserReadResult,
  AuthUserUpdateConflict,
  AuthUserUpdateRequest,
  AuthUserUpdateResult,
  AuthUsersWriteRequest,
  AuthUsersWriteResult,
} from '../../../utils/googleApi'
import { sendGoogleApi } from './rest'
import type { GoogleCall } from './rest'

// Creates Authentication users with the user's OAuth token (the `identityToolkit` scope; until 2026-10-26 it was
// `firebase`) (2026-10-12, the import in Authentication > Users). It calls only `projects/{p}/accounts:batchCreate` of
// the public REST API of Identity Toolkit v1. Building (`buildAuthWrite`, a pure function) is separate from sending
// (`sendIdentityToolkit`), the same shape as in firestore.ts, and the sending itself is in rest.ts.
//
// **Create only.** `allowOverwrite: false` and `sanityCheck: true` in the body are fixed here: if the message has those
// fields, nothing is sent.
//  - `allowOverwrite: true` would overwrite the email and providers of an existing UID, which **could take over an end
//    user's account.** It stays closed unless that is decided separately. The documents disagree: the v1 reference and
//    the emulator say that false gives a per-user error, while the Admin SDK and CLI documentation say that a collision
//    overwrites (those two do not send this field). So false is **written out** and sent. In both the emulator
//    (2026-10-12, firebase-tools 15.12.0) and prod (2026-10-13, `firexport-test`) the result was the per-user error
//    `localId belongs to an existing account - can not overwrite.`, and the original user was unchanged.
//  - `sanityCheck: true` prevents duplicate emails and federated IDs (without it, two accounts with the same email can
//    come into being). In return, a duplicate **within** one request makes the whole request fail with a 400, so the
//    caller filters those out beforehand.
//  - Users are **rebuilt** from an allow list (`AuthUserInfo` in utils/googleApi.ts). If there is an unknown field (a
//    password hash, `rawPassword`, `tenantId`, `validSince` and so on), nothing is sent. Error texts carry only the
//    name of the field and not its value (which can hold an email or a phone number).
//  - The fields that move the write to a tenant or another project (`tenantId`, `targetProjectId`,
//    `delegatedProjectNumber`) are not accepted either: the destination is the one project in the path.
//
// **The quota project header (`X-Goog-User-Project`) is not sent** (the same as for Firestore). With it, the quota
// would go to the target project, but the account would need `serviceusage.services.use`, so someone who has only the
// Firebase Authentication admin role would be stopped with a 403 (`USER_PROJECT_DENIED`). Without it, **the consumer is
// the project of the OAuth client (`firexport---prod`)**, measured on 2026-10-13 (the `consumed_api` request count in
// Cloud Monitoring: four `batchCreate` calls sent without the header were counted as `UploadAccount` of
// `firexport---prod`, and none in `firexport-test`, the place written to. Firestore was the opposite, charged to the
// place written to; see the header comment of firestore.ts). So all users share the Identity Toolkit quota of
// `firexport---prod`, and if the API is turned off there, everyone gets a 403 (`SERVICE_DISABLED`). The screen tells
// both 403s apart by their reason (`googleError` in rest.ts). To turn it on, there is one place: `SEND_QUOTA_PROJECT`.
//
// **Since 2026-10-24 there are two more, which read and change one user**: `accounts:lookup` (reads one user) and
// `accounts:update`, with the scope `identityToolkit` (the two methods do not accept the `firebase` scope;
// `GOOGLE_API_SCOPES` in utils/googleApi.ts, measured 403). From 2026-10-24 to 10-26 only claims could be edited (the
// pencil on the user info card; the body of `update` was fixed to `localId` and `customAttributes`). **On 2026-10-26 it
// became a full edit**: email, password, verification, phone number, display name, photo, disabling, linking one
// provider and unlinking providers, and claims (what `updateUser` and `setCustomUserClaims` of the Admin SDK do;
// multi-factor authentication was left out). That method is therefore **a path that changes an end user's account**:
// the fields of the message are rebuilt from an allow list (`buildUserUpdate`), the values to write are only what a
// person typed in the dialog (the bridge is not read), and the response (the record of that user and, when the password
// is changed, even that user's tokens) is dropped. The read picks only the fields that the dialog edits (there is no
// password hash).
//
// **Since 2026-10-26 one user can be created** ("Add user" in Authentication > Users became our split button, and this
// is its "Advanced"). The scope is `identityToolkit`, the same as for claims (`batchCreate` worked with this scope too,
// measured). It sends twice:
//  1. `accounts:lookup` looks for **a user that already exists** by that UID, email, phone number or user ID at a
//     provider. If there is one, nothing is created and the colliding field is returned. `sanityCheck` of `batchCreate`
//     prevents only collisions of the email and the provider, and **not of the phone number** (measured in the
//     emulator: two users with the same number came into being). The gap between the lookup and the create remains.
//  2. `accounts:batchCreate` with **one** user: the same allow list as for the import (`rebuildUser`) plus the password
//     (`rawPassword`). `allowOverwrite: false` and `sanityCheck: true` in the body are fixed here (for the same reason
//     as for the import). Google stored `rawPassword` as a hash (measured in `firexport-test`: the `password` provider
//     and a hash came into being). The password is not put into error texts; only the name of the field is.
//
// **No host permission is needed**: measured on 2026-10-12 with `OPTIONS …/v1/projects/x/accounts:batchCreate` and
// `Origin: chrome-extension://…` and `moz-extension://…` (200, allowing that origin and
// `authorization,content-type,x-goog-user-project` unchanged).

const IDENTITY_TOOLKIT_ROOT = 'https://identitytoolkit.googleapis.com/v1/'

/**
 * Whether to send the target project as the quota project (`X-Goog-User-Project`). It is not sent, see the header
 * comment above.
 */
const SEND_QUOTA_PROJECT = false

/** The length of a UID: `isUid` of the Admin SDK (1 to 128 characters). */
const MAX_LOCAL_ID_LENGTH = AUTH_MAX_UID_LENGTH
/**
 * The characters of the custom claims: "at most 1,000 characters" in discovery. The byte limit (1000 bytes in the
 * documentation) is checked by the caller.
 */
const MAX_CUSTOM_ATTRIBUTES_LENGTH = 1000
/** The number of providers of one user, the same as the limit of the caller (the Auth import). */
const MAX_PROVIDERS = 50
/** The number of second factors: "at most 5" in the documentation. */
const MAX_MFA = 5
/** The text of epoch milliseconds (`createdAt`, `lastLoginAt`: an int64 as a string in proto3 JSON). */
const MILLIS_PATTERN = /^\d{1,16}$/
/** RFC 3339(`enrolledAt` — google-datetime). */
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/

const REQUEST_FIELDS = new Set(['op', 'users'])
const TARGET_FIELDS = new Set(['projectId'])
const READ_FIELDS = new Set(['localId'])
/**
 * The fields of the message that changes a user (`AuthUserUpdateRequest` in utils/googleApi.ts). Some have a different
 * name from the REST field, see `buildUserUpdate`.
 */
const UPDATE_FIELDS = new Set([
  'localId',
  'email',
  'emailVerified',
  'password',
  'phoneNumber',
  'displayName',
  'photoUrl',
  'disabled',
  'customAttributes',
  'unlinkProviders',
  'linkProvider',
])
const LINK_FIELDS = new Set(['providerId', 'rawId', 'email'])
/**
 * The providers set by Firebase, neither linked nor unlinked (the password is the `password` field, the phone number
 * the `phoneNumber` field).
 */
const RESERVED_PROVIDERS = new Set(['password', 'phone'])
const CREATE_FIELDS = new Set(['user', 'password'])
/** User field → kind of value. The order is the key order of the rebuilt user. */
const USER_FIELDS = {
  localId: 'localId',
  email: 'string',
  emailVerified: 'boolean',
  displayName: 'string',
  photoUrl: 'string',
  phoneNumber: 'string',
  disabled: 'boolean',
  customAttributes: 'customAttributes',
  createdAt: 'millis',
  lastLoginAt: 'millis',
  providerUserInfo: 'providerUserInfo',
  mfaInfo: 'mfaInfo',
} as const
const USER_FIELD_NAMES = new Set(Object.keys(USER_FIELDS))
const PROVIDER_FIELDS = ['providerId', 'rawId', 'email', 'displayName', 'photoUrl'] as const
const PROVIDER_FIELD_NAMES = new Set<string>(PROVIDER_FIELDS)
const MFA_FIELDS = ['mfaEnrollmentId', 'displayName', 'phoneInfo', 'enrolledAt'] as const
const MFA_FIELD_NAMES = new Set<string>(MFA_FIELDS)

/**
 * One Authentication write as a REST request. Throws before sending (before a token is fetched) if the shape is wrong.
 */
export function buildAuthWrite(
  target: AuthTarget,
  request: AuthUsersWriteRequest,
  sendQuotaProject = SEND_QUOTA_PROJECT,
): GoogleCall {
  const projectId = readTarget(target)

  if (typeof request !== 'object' || request === null) {
    throw invalid('unknown auth write op')
  }

  rejectUnknown(request, REQUEST_FIELDS, 'request field')

  if (request.op !== 'batchCreate') {
    throw invalid('unknown auth write op')
  }

  const users = request.users

  if (!Array.isArray(users) || users.length === 0 || users.length > AUTH_USERS_PER_REQUEST) {
    throw invalid(`users must be 1..${AUTH_USERS_PER_REQUEST}`)
  }

  const rebuilt: AuthUserInfo[] = []
  const localIds = new Set<string>()

  for (const [index, user] of users.entries()) {
    const clean = rebuildUser(user, `user ${index}`)

    // INFO: Google refuses a whole request with a 400 (`DUPLICATE_LOCAL_ID`) when the same UID is in it twice, so it is
    // rejected before sending.
    if (localIds.has(clean.localId)) {
      throw invalid(`user ${index}: duplicate localId`)
    }

    localIds.add(clean.localId)
    rebuilt.push(clean)
  }

  return {
    method: 'POST',
    path: `projects/${encodeURIComponent(projectId)}/accounts:batchCreate`,
    query: new URLSearchParams(),
    body: { users: rebuilt, allowOverwrite: false, sanityCheck: true },
    ...(sendQuotaProject ? { headers: { 'X-Goog-User-Project': projectId } } : {}),
  }
}

/**
 * Sends it and returns only the per-user failures of the response (`index` and `message` of `error[]`); the rest, such
 * as `kind`, is dropped. It does not retry (rest.ts). A failure of the whole request (a 400 `DUPLICATE_EMAIL : …`, a
 * 403 and so on) is thrown as a `GoogleApiError`.
 */
export async function sendIdentityToolkit(
  call: GoogleCall,
  accessToken: string,
  root = IDENTITY_TOOLKIT_ROOT,
): Promise<AuthUsersWriteResult> {
  return pickUploadResult(await sendGoogleApi(root, call, accessToken))
}

function pickUploadResult(body: any): AuthUsersWriteResult {
  if (!Array.isArray(body?.error)) {
    return {}
  }

  const error: { index: number; message: string }[] = []

  for (const item of body.error) {
    if (Number.isInteger(item?.index) && item.index >= 0) {
      error.push({ index: item.index, message: typeof item.message === 'string' ? item.message : '' })
    }
  }

  return error.length > 0 ? { error } : {}
}

/**
 * Reading one user (`accounts:lookup`, when the dialog for editing a user opens and right before writing). Throws
 * before sending if the shape is wrong.
 */
export function buildUserRead(
  target: AuthTarget,
  request: AuthUserReadRequest,
  sendQuotaProject = SEND_QUOTA_PROJECT,
): GoogleCall {
  const projectId = readTarget(target)

  if (!isPlainObject(request)) {
    throw invalid('bad read request')
  }

  rejectUnknown(request, READ_FIELDS, 'request field')

  return {
    method: 'POST',
    path: `projects/${encodeURIComponent(projectId)}/accounts:lookup`,
    query: new URLSearchParams(),
    body: { localId: [readLocalId(request.localId)] },
    ...(sendQuotaProject ? { headers: { 'X-Goog-User-Project': projectId } } : {}),
  }
}

/**
 * Sends it and picks from the record of that UID only the fields that the dialog edits (`AuthEditableUser`). The
 * password hash, the salt, the times and multi-factor authentication are dropped, and for the password only whether
 * there is one is included. Of the providers only the federated ones (`password` is already there as `hasPassword`, and
 * `phone` as `phoneNumber`). `found: false` when there is no record of that UID.
 */
export async function sendUserRead(
  call: GoogleCall,
  accessToken: string,
  root = IDENTITY_TOOLKIT_ROOT,
): Promise<AuthUserReadResult> {
  const body = await sendGoogleApi(root, call, accessToken)
  const localId = (call.body as { localId: string[] }).localId[0]
  const user = Array.isArray(body?.users) ? body.users.find((item: any) => item?.localId === localId) : undefined

  return isPlainObject(user) ? { found: true, user: editableUserOf(user) } : { found: false }
}

function editableUserOf(user: Record<string, unknown>): AuthEditableUser {
  const infos: unknown[] = Array.isArray(user.providerUserInfo) ? user.providerUserInfo : []
  const editable: AuthEditableUser = {
    emailVerified: user.emailVerified === true,
    disabled: user.disabled === true,
    hasPassword: typeof user.passwordHash === 'string' && user.passwordHash !== '',
    providers: [],
  }

  for (const field of ['email', 'phoneNumber', 'displayName', 'photoUrl', 'customAttributes'] as const) {
    const value = user[field]

    if (typeof value === 'string' && value !== '') {
      editable[field] = value
    }
  }

  for (const info of infos) {
    if (!isPlainObject(info) || typeof info.providerId !== 'string') {
      continue
    }

    if (info.providerId === 'password') {
      editable.hasPassword = true
      continue
    }

    if (RESERVED_PROVIDERS.has(info.providerId) || typeof info.rawId !== 'string' || info.rawId === '') {
      continue
    }

    const provider: AuthLinkedProvider = { providerId: info.providerId, rawId: info.rawId }

    if (typeof info.email === 'string' && info.email !== '') {
      provider.email = info.email
    }

    editable.providers.push(provider)
  }

  return editable
}

/**
 * The requests for changing one user: a lookup for collisions when there is a new email, phone number or provider to
 * link, and the update (see the header comment).
 */
export type UserUpdateCalls = { lookup: GoogleCall | null; update: GoogleCall }

/**
 * Changing one user (`authUserUpdate` → `accounts:update`). It **rebuilds** the fields of the message as REST fields
 * (`AuthUserUpdateRequest` in utils/googleApi.ts; with an unknown field nothing is sent): a `null` display name or
 * photo becomes `deleteAttribute`, a `null` phone number and `unlinkProviders` become `deleteProvider`, `disabled`
 * becomes `disableUser`, and `linkProvider` becomes `linkProviderUserInfo`. The password is checked for its length, and
 * claims by the rules for claims (a JSON object, bytes, reserved names). Throws when there is nothing to change. Error
 * texts carry only the names of fields, not emails, phone numbers or passwords.
 */
export function buildUserUpdate(
  target: AuthTarget,
  request: AuthUserUpdateRequest,
  sendQuotaProject = SEND_QUOTA_PROJECT,
): UserUpdateCalls {
  const projectId = readTarget(target)

  if (!isPlainObject(request)) {
    throw invalid('bad update request')
  }

  rejectUnknown(request, UPDATE_FIELDS, 'request field')

  const update: Record<string, unknown> = { localId: readLocalId(request.localId) }
  const deleteAttribute: string[] = []
  const deleteProvider: string[] = []

  if (request.email !== undefined) {
    update.email = requireText(request.email, 'bad email')
  }

  if (request.emailVerified !== undefined) {
    update.emailVerified = requireBoolean(request.emailVerified, 'bad emailVerified')
  }

  if (request.password !== undefined) {
    const password = request.password

    if (
      typeof password !== 'string' ||
      password.length < AUTH_MIN_PASSWORD_LENGTH ||
      password.length > AUTH_MAX_PASSWORD_LENGTH
    ) {
      throw invalid('bad password')
    }

    update.password = password
  }

  for (const [field, attribute] of [
    ['displayName', 'DISPLAY_NAME'],
    ['photoUrl', 'PHOTO_URL'],
  ] as const) {
    const value = request[field]

    if (value === null) {
      deleteAttribute.push(attribute)
    } else if (value !== undefined) {
      update[field] = requireText(value, `bad ${field}`)
    }
  }

  if (request.phoneNumber === null) {
    deleteProvider.push('phone')
  } else if (request.phoneNumber !== undefined) {
    update.phoneNumber = requireText(request.phoneNumber, 'bad phoneNumber')
  }

  if (request.disabled !== undefined) {
    update.disableUser = requireBoolean(request.disabled, 'bad disabled')
  }

  if (request.customAttributes !== undefined) {
    update.customAttributes = readClaimsText(request.customAttributes)
  }

  const unlink = request.unlinkProviders === undefined ? [] : readUnlinkProviders(request.unlinkProviders)
  const link = request.linkProvider === undefined ? null : rebuildLink(request.linkProvider)

  if (link !== null) {
    if (unlink.includes(link.providerId)) {
      throw invalid('link and unlink the same provider')
    }

    update.linkProviderUserInfo = link
  }

  if (deleteAttribute.length > 0) {
    update.deleteAttribute = deleteAttribute
  }

  deleteProvider.push(...unlink)

  if (deleteProvider.length > 0) {
    update.deleteProvider = deleteProvider
  }

  if (Object.keys(update).length === 1) {
    throw invalid('nothing to update')
  }

  const lookup: LookupBody = {}

  if (typeof update.email === 'string') {
    lookup.email = [update.email]
  }

  if (typeof update.phoneNumber === 'string') {
    lookup.phoneNumber = [update.phoneNumber]
  }

  if (link !== null) {
    lookup.federatedUserId = [{ providerId: link.providerId, rawId: link.rawId }]
  }

  const base = `projects/${encodeURIComponent(projectId)}/accounts`
  const headers = sendQuotaProject ? { headers: { 'X-Goog-User-Project': projectId } } : {}

  return {
    lookup:
      Object.keys(lookup).length === 0
        ? null
        : { method: 'POST', path: `${base}:lookup`, query: new URLSearchParams(), body: lookup, ...headers },
    update: { method: 'POST', path: `${base}:update`, query: new URLSearchParams(), body: update, ...headers },
  }
}

/**
 * With a new email, phone number or provider to link, it looks up first, and if **another user** has it, nothing is
 * changed and that field is returned. `accounts:update` refuses a collision of the email or the phone number
 * (`EMAIL_EXISTS`, `PHONE_NUMBER_EXISTS`), but it linked a provider account that was already linked to another user
 * (measured in the emulator: the same account was linked to both). If that refusal comes anyway, the same field is
 * returned. The response (the record of that user, which even holds that user's ID and refresh tokens when the password
 * is changed, measured in the emulator) is dropped. Any other failure is thrown as a `GoogleApiError`, and the caller
 * uses the code to recognize errors where it is not known whether the request arrived.
 */
export async function sendUserUpdate(
  calls: UserUpdateCalls,
  accessToken: string,
  root = IDENTITY_TOOLKIT_ROOT,
): Promise<AuthUserUpdateResult> {
  const self = (calls.update.body as { localId: string }).localId

  if (calls.lookup !== null) {
    const found = await sendGoogleApi(root, calls.lookup, accessToken)
    const conflict = conflictOf(calls.lookup.body as LookupBody, found, self)

    if (conflict !== null) {
      return { updated: false, conflict: conflict as AuthUserUpdateConflict }
    }
  }

  try {
    await sendGoogleApi(root, calls.update, accessToken)
  } catch (e) {
    const conflict = e instanceof GoogleApiError ? updateRejectionOf(e.detail) : null

    if (conflict !== null) {
      return { updated: false, conflict }
    }

    throw e
  }

  return { updated: true }
}

/**
 * The texts with which `accounts:update` refuses because of a collision (measured in the emulator: `EMAIL_EXISTS`,
 * `PHONE_NUMBER_EXISTS`; for providers, the error name of Identity Toolkit).
 */
function updateRejectionOf(detail: string): AuthUserUpdateConflict | null {
  if (detail.startsWith('EMAIL_EXISTS')) {
    return 'email'
  }

  if (detail.startsWith('PHONE_NUMBER_EXISTS')) {
    return 'phone'
  }

  return detail.startsWith('FEDERATED_USER_ID_ALREADY_LINKED') ? 'provider' : null
}

/**
 * The text of the claims: a JSON object, at most `MAX_CLAIMS_BYTES` bytes in UTF-8, without reserved names at the top
 * level. Google refuses these too (`FORBIDDEN_CLAIM`, `CLAIMS_TOO_LARGE`), but they are rejected before sending.
 */
function readClaimsText(text: unknown): string {
  const claims = typeof text === 'string' ? jsonObjectOf(text) : null

  if (claims === null) {
    throw invalid('bad customAttributes')
  }

  if (new TextEncoder().encode(text as string).length > MAX_CLAIMS_BYTES) {
    throw invalid(`customAttributes over ${MAX_CLAIMS_BYTES} bytes`)
  }

  // INFO: Only the name is included: the reserved names are a fixed set of sixteen, so it is not a value of the user.
  const reserved = Object.keys(claims).find((key) => RESERVED_CLAIMS.has(key))

  if (reserved !== undefined) {
    throw invalid(`reserved claim ${reserved}`)
  }

  return text as string
}

/**
 * The IDs of the providers to unlink: 1 to `MAX_PROVIDERS`, without duplicates, and not `password` or `phone` (the
 * phone number is removed with `phoneNumber: null`).
 */
function readUnlinkProviders(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PROVIDERS) {
    throw invalid('bad unlinkProviders')
  }

  const ids: string[] = []

  for (const item of value) {
    const providerId = requireText(item, 'bad unlinkProviders')

    if (RESERVED_PROVIDERS.has(providerId) || ids.includes(providerId)) {
      throw invalid('bad unlinkProviders')
    }

    ids.push(providerId)
  }

  return ids
}

/**
 * One provider to link: the provider ID and the user ID at that provider are required, and the email is optional. Not
 * `password` or `phone`.
 */
function rebuildLink(value: unknown): AuthLinkedProvider {
  if (!isPlainObject(value)) {
    throw invalid('bad linkProvider')
  }

  rejectUnknown(value, LINK_FIELDS, 'field', 'linkProvider')

  const link: AuthLinkedProvider = {
    providerId: requireText(value.providerId, 'linkProvider: bad providerId'),
    rawId: requireText(value.rawId, 'linkProvider: bad rawId'),
  }

  if (RESERVED_PROVIDERS.has(link.providerId)) {
    throw invalid('linkProvider: reserved providerId')
  }

  if (value.email !== undefined) {
    link.email = requireText(value.email, 'linkProvider: bad email')
  }

  return link
}

/** The two requests for creating one user: the lookup for colliding users and the create (see the header comment). */
export type UserCreateCalls = { lookup: GoogleCall; create: GoogleCall }

/**
 * Creating one user (`authUserCreate`). The user is rebuilt with the same allow list as for the import, and the
 * password is accepted only with an email, checked for its length, and sent as that user's `rawPassword`. Throws before
 * sending (before a token is fetched) if the shape is wrong. The error text does not contain the password.
 */
export function buildUserCreate(
  target: AuthTarget,
  request: AuthUserCreateRequest,
  sendQuotaProject = SEND_QUOTA_PROJECT,
): UserCreateCalls {
  const projectId = readTarget(target)

  if (typeof request !== 'object' || request === null) {
    throw invalid('bad create request')
  }

  rejectUnknown(request, CREATE_FIELDS, 'request field')

  const user = rebuildUser(request.user, 'user')
  const password = request.password

  if (password !== undefined) {
    if (
      typeof password !== 'string' ||
      password.length < AUTH_MIN_PASSWORD_LENGTH ||
      password.length > AUTH_MAX_PASSWORD_LENGTH
    ) {
      throw invalid('bad password')
    }

    if (user.email === undefined) {
      throw invalid('password needs email')
    }
  }

  const lookup: LookupBody = { localId: [user.localId] }

  if (user.email !== undefined) {
    lookup.email = [user.email]
  }

  if (user.phoneNumber !== undefined) {
    lookup.phoneNumber = [user.phoneNumber]
  }

  if (user.providerUserInfo !== undefined && user.providerUserInfo.length > 0) {
    lookup.federatedUserId = user.providerUserInfo.map(({ providerId, rawId }) => ({ providerId, rawId }))
  }

  const base = `projects/${encodeURIComponent(projectId)}/accounts`
  const headers = sendQuotaProject ? { headers: { 'X-Goog-User-Project': projectId } } : {}

  return {
    lookup: { method: 'POST', path: `${base}:lookup`, query: new URLSearchParams(), body: lookup, ...headers },
    create: {
      method: 'POST',
      path: `${base}:batchCreate`,
      query: new URLSearchParams(),
      body: {
        users: [password === undefined ? user : { ...user, rawPassword: password }],
        allowOverwrite: false,
        sanityCheck: true,
      },
      ...headers,
    },
  }
}

/**
 * Sends the lookup. If a user collides, it does not create and returns that field; if not, it sends the create and
 * returns its result. The user records in the response are dropped (only the colliding field is picked). A failure of
 * the whole request is thrown as a `GoogleApiError`. If the create threw it, it may be unknown whether the user was
 * created (the caller tells by the error code).
 */
export async function sendUserCreate(
  calls: UserCreateCalls,
  accessToken: string,
  root = IDENTITY_TOOLKIT_ROOT,
): Promise<AuthUserCreateResult> {
  const found = await sendGoogleApi(root, calls.lookup, accessToken)
  const conflict = conflictOf(calls.lookup.body as LookupBody, found)

  if (conflict !== null) {
    return { created: false, conflict }
  }

  const error = pickUploadResult(await sendGoogleApi(root, calls.create, accessToken)).error?.[0]

  return error === undefined ? { created: true } : { created: false, rejected: error.message }
}

type LookupBody = {
  localId?: string[]
  email?: string[]
  phoneNumber?: string[]
  federatedUserId?: { providerId: string; rawId: string }[]
}

/**
 * The colliding field from the users that the lookup found, in the order UID → email (ignoring case, since Firebase
 * stores it in lowercase) → phone number → provider. If a user came back but the text matches none of the fields, it is
 * the first of the fields asked for (Google found the user by that field). null when there is nobody. `self` is the
 * user being changed, and that record is not a collision.
 */
function conflictOf(asked: LookupBody, found: any, self?: string): AuthUserConflict | null {
  const users: unknown[] = (Array.isArray(found?.users) ? found.users : []).filter(
    (user: unknown) => self === undefined || !isPlainObject(user) || user.localId !== self,
  )

  if (users.length === 0) {
    return null
  }

  const email = asked.email?.[0]?.toLowerCase()
  const phone = asked.phoneNumber?.[0]
  const providers = asked.federatedUserId ?? []
  const matches = (test: (user: Record<string, unknown>) => boolean) =>
    users.some((user) => isPlainObject(user) && test(user))

  if (asked.localId !== undefined && matches((user) => user.localId === asked.localId?.[0])) {
    return 'uid'
  }

  if (email !== undefined && matches((user) => typeof user.email === 'string' && user.email.toLowerCase() === email)) {
    return 'email'
  }

  if (phone !== undefined && matches((user) => user.phoneNumber === phone)) {
    return 'phone'
  }

  if (
    providers.length > 0 &&
    matches(
      (user) =>
        Array.isArray(user.providerUserInfo) &&
        user.providerUserInfo.some(
          (item: any) =>
            isPlainObject(item) &&
            providers.some(({ providerId, rawId }) => item.providerId === providerId && item.rawId === rawId),
        ),
    )
  ) {
    return 'provider'
  }

  return email !== undefined ? 'email' : phone !== undefined ? 'phone' : providers.length > 0 ? 'provider' : 'uid'
}

function readTarget(target: AuthTarget): string {
  const projectId = target?.projectId

  if (typeof projectId !== 'string' || !GOOGLE_PROJECT_PATTERN.test(projectId)) {
    throw invalid('bad project id')
  }

  rejectUnknown(target, TARGET_FIELDS, 'target field')

  return projectId
}

/** The UID of the request: a string of 1 to 128 characters. */
function readLocalId(localId: unknown): string {
  if (typeof localId !== 'string' || localId.length === 0 || localId.length > MAX_LOCAL_ID_LENGTH) {
    throw invalid('bad localId')
  }

  return localId
}

function rebuildUser(user: unknown, at: string): AuthUserInfo {
  if (!isPlainObject(user)) {
    throw invalid(`${at}: not an object`)
  }

  rejectUnknown(user, USER_FIELD_NAMES, 'field', at)

  const clean: Record<string, unknown> = {}

  for (const [field, kind] of Object.entries(USER_FIELDS)) {
    const value = user[field]

    if (value === undefined) {
      if (kind === 'localId') {
        throw invalid(`${at}: bad localId`)
      }

      continue
    }

    clean[field] = readUserField(kind, value, `${at}: bad ${field}`, at)
  }

  return clean as AuthUserInfo
}

function readUserField(kind: (typeof USER_FIELDS)[keyof typeof USER_FIELDS], value: unknown, bad: string, at: string) {
  switch (kind) {
    case 'localId':
      if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LOCAL_ID_LENGTH) {
        throw invalid(bad)
      }

      return value

    case 'string':
      return requireText(value, bad)

    case 'boolean':
      if (typeof value !== 'boolean') {
        throw invalid(bad)
      }

      return value

    case 'millis':
      if (typeof value !== 'string' || !MILLIS_PATTERN.test(value)) {
        throw invalid(bad)
      }

      return value

    case 'customAttributes':
      if (typeof value !== 'string' || value.length > MAX_CUSTOM_ATTRIBUTES_LENGTH || !isJsonObjectText(value)) {
        throw invalid(bad)
      }

      return value

    case 'providerUserInfo':
      return rebuildList(value, MAX_PROVIDERS, bad, (item, index) =>
        rebuildProvider(item, `${at}: providerUserInfo ${index}`),
      )

    case 'mfaInfo':
      return rebuildList(value, MAX_MFA, bad, (item, index) => rebuildMfa(item, `${at}: mfaInfo ${index}`))
  }
}

function rebuildList<T>(value: unknown, max: number, bad: string, rebuild: (item: unknown, index: number) => T): T[] {
  if (!Array.isArray(value) || value.length > max) {
    throw invalid(bad)
  }

  const list: T[] = []

  for (const [index, item] of value.entries()) {
    list.push(rebuild(item, index))
  }

  return list
}

/**
 * One federated provider. `providerId` and `rawId` are required (the emulator: "federatedId or (providerId & rawId) is
 * required").
 */
function rebuildProvider(item: unknown, at: string) {
  if (!isPlainObject(item)) {
    throw invalid(`${at}: not an object`)
  }

  rejectUnknown(item, PROVIDER_FIELD_NAMES, 'field', at)

  const clean: Record<string, string> = {}

  for (const field of PROVIDER_FIELDS) {
    const value = item[field]
    const required = field === 'providerId' || field === 'rawId'

    if (value === undefined && !required) {
      continue
    }

    clean[field] = requireText(value, `${at}: bad ${field}`)
  }

  return clean as NonNullable<AuthUserInfo['providerUserInfo']>[number]
}

/**
 * One second factor. Only phones are accepted: `phoneInfo` is required (TOTP and email factors use `totpInfo` and
 * `emailInfo`, which are unknown fields).
 */
function rebuildMfa(item: unknown, at: string) {
  if (!isPlainObject(item)) {
    throw invalid(`${at}: not an object`)
  }

  rejectUnknown(item, MFA_FIELD_NAMES, 'field', at)

  const clean: Record<string, string> = {}

  for (const field of MFA_FIELDS) {
    const value = item[field]

    if (value === undefined && field !== 'phoneInfo') {
      continue
    }

    const text = requireText(value, `${at}: bad ${field}`)

    if (field === 'enrolledAt' && (!RFC3339_PATTERN.test(text) || Number.isNaN(Date.parse(text)))) {
      throw invalid(`${at}: bad enrolledAt`)
    }

    clean[field] = text
  }

  return clean as NonNullable<AuthUserInfo['mfaInfo']>[number]
}

/**
 * Throws with only the name if there is an unknown field (the value is not included). The name is cut at 64 characters.
 */
function rejectUnknown(value: object, known: Set<string>, what: string, at?: string) {
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      throw invalid(`${at ? `${at}: ` : ''}unknown ${what} ${key.slice(0, 64)}`)
    }
  }
}

function requireText(value: unknown, bad: string): string {
  if (typeof value !== 'string' || value === '') {
    throw invalid(bad)
  }

  return value
}

function requireBoolean(value: unknown, bad: string): boolean {
  if (typeof value !== 'boolean') {
    throw invalid(bad)
  }

  return value
}

function isJsonObjectText(text: string): boolean {
  return jsonObjectOf(text) !== null
}

function jsonObjectOf(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text)

    return isPlainObject(value) ? value : null
  } catch {
    return null
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(detail: string): GoogleApiError {
  return new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, detail)
}
