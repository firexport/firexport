// Authentication user records (2026-09-29, for the Export of Authentication > Users). The shape holds **only the
// allowed fields**, copied from the `accounts:query` response that the console requests to fill the user table.
//
// **Two places use the same function.** The interceptor on the page side
// (`entrypoints/interceptor/auth.interceptor.ts`) filters the response with it **before** putting it on the bridge, and
// the receiving side in the content script (`entrypoints/app.content/auth/capture.ts`) filters the received message
// **again**. The bridge uses `'*'` with no origin check, so the receiving side does not trust the sender. That is why
// the function must be pure and lives in `utils/`: the two bundles do not import each other's modules.
//
// **It is an allowlist, not a blocklist.** The response has `passwordHash` (what the console sends down is the same
// placeholder for every user, see docs/console-export-survey.md), and the user shape of Identity Toolkit also has
// `salt` and `rawPassword`. If we picked names to remove, then a field Google adds later would silently cross the
// bridge. Every field not listed here is dropped. If the file needs a new field, add it to this list. A value is copied
// only when it has the expected type too (otherwise the whole field is dropped).
//
// **The copied fields are exactly the ones the file uses (and the user details card, which draws the same values)**
// (2026-09-29 review). This message goes out with `'*'`, so every message listener in the same window (including the
// content scripts of other extensions) receives it. Sending a field nobody uses gains nothing and only widens what is
// exposed. So `federatedId`, `screenName` and `tenantId` are not copied even when they are in the response (`tenantId`
// cannot arrive anyway, because the tenant path is not accepted). `passwordUpdatedAt` and `expireTime` have been copied
// since 2026-09-30, when the card and the file began to use them. When you add a column, add it here too.
//
// **The amounts are limited**: 1,000 users per response (well above the console's page size), 50 providers and 50
// second factors per user, and **65,536 characters in total copied per user** (a user over that is dropped whole; a
// limit per field would multiply by the number of fields). A genuine response never gets near this (Firebase limits
// custom claims to 1,000 bytes, and the other fields are short). The limits keep a forged message from using this tab's
// memory without end (the same reason as the limits of the read meter).
//
// Field names are the names in the response (`UserInfo` in REST). Turning them into the column names of the file is the
// job of the receiving side (authUserEntity in `app.content/auth/users.ts`).

/** The limit on users copied from one response. */
export const AUTH_USERS_PER_MESSAGE_LIMIT = 1_000

/** The limit on each of `providerUserInfo` and `mfaInfo` for one user. */
const AUTH_USER_LIST_LIMIT = 50

/**
 * The limit on the total characters copied for one user. A user over it is dropped (not truncated: a truncated value is
 * a wrong value).
 */
const AUTH_RECORD_CHAR_LIMIT = 65_536

/**
 * One provider (`providerUserInfo[]`). Only the fields that `providerData` in the file uses (`federatedId` and
 * `screenName` are not copied).
 */
export type AuthProviderRecord = {
  providerId: string
  rawId?: string
  email?: string
  displayName?: string
  photoUrl?: string
  phoneNumber?: string
}

/**
 * One enrolled second factor (`mfaInfo[]`). For TOTP **only that it exists** is copied: `totpInfo` in the response is
 * an empty object today, but it is a place where a secret could appear, so we do not look inside. For email
 * verification only the address is copied.
 */
export type AuthMfaRecord = {
  mfaEnrollmentId?: string
  displayName?: string
  enrolledAt?: string
  phoneInfo?: string
  totp?: true
  emailAddress?: string
}

export type AuthUserRecord = {
  localId: string
  email?: string
  displayName?: string
  photoUrl?: string
  phoneNumber?: string
  emailVerified?: boolean
  disabled?: boolean
  /** Epoch milliseconds as a string (measured: `"1787544969000"`). */
  createdAt?: string
  /** Epoch milliseconds as a string. Absent when the user has never signed in. */
  lastLoginAt?: string
  /** An RFC 3339 string (from the REST documentation). The measured users did not have it. */
  lastRefreshAt?: string
  /** Epoch **seconds** as a string (measured: `"1788234072"`). Tokens issued before this time are invalid. */
  validSince?: string
  /**
   * When the password was changed, in epoch milliseconds. In the response it was a **number** (measured, only on
   * password users). It is copied as a string.
   */
  passwordUpdatedAt?: string
  /** When the anonymous account is deleted: an RFC 3339 string (measured, only on anonymous users). */
  expireTime?: string
  /** The JSON **string** of the custom claims (REST gives it as a string). */
  customAttributes?: string
  providerUserInfo?: AuthProviderRecord[]
  mfaInfo?: AuthMfaRecord[]
}

const USER_STRING_KEYS = [
  'email',
  'displayName',
  'photoUrl',
  'phoneNumber',
  'customAttributes',
  'lastRefreshAt',
  'expireTime',
] as const

/**
 * The time fields. They were strings when measured, but numbers are accepted too (an `int64` in REST is a string in
 * JSON, yet `passwordUpdatedAt` was a number).
 */
const USER_TIME_KEYS = ['createdAt', 'lastLoginAt', 'validSince', 'passwordUpdatedAt'] as const

const USER_BOOLEAN_KEYS = ['emailVerified', 'disabled'] as const

const PROVIDER_STRING_KEYS = ['rawId', 'email', 'displayName', 'photoUrl', 'phoneNumber'] as const

const MFA_STRING_KEYS = ['mfaEnrollmentId', 'displayName', 'enrolledAt', 'phoneInfo'] as const

/**
 * The user records of one response (`{ recordsCount, userInfo: [...] }`). Null when there is no `userInfo` array: that
 * is the shape of the **count-only request** the console sends to the same path (`{"returnUserInfo":false}` →
 * `{ recordsCount }`). This is kept apart from an empty array. Entries without `localId` are dropped (there is no key
 * to pair them with a row).
 */
export function readAuthUserRecords(payload: unknown): AuthUserRecord[] | null {
  if (!isPlainObject(payload) || !Array.isArray(payload.userInfo)) {
    return null
  }

  return readRecordList(payload.userInfo)
}

/**
 * The user records of one `accounts:lookup` response (`{ kind, users: [...] }`) (2026-11-28). After creating a user,
 * the console's own inline "Add user" form gets that user from this response and puts it at the top of the table; it
 * does not request the list (`accounts:query`) again (measured). The entries are the same `UserInfo` as in `userInfo`,
 * so the same allowlist filters them. Null when there is no `users` array: when no user is found, the response is just
 * `{ kind }` (REST).
 */
export function readAuthLookupRecords(payload: unknown): AuthUserRecord[] | null {
  if (!isPlainObject(payload) || !Array.isArray(payload.users)) {
    return null
  }

  return readRecordList(payload.users)
}

function readRecordList(list: unknown[]): AuthUserRecord[] {
  const records: AuthUserRecord[] = []

  for (const raw of list.slice(0, AUTH_USERS_PER_MESSAGE_LIMIT)) {
    const record = readAuthUserRecord(raw)

    if (record) {
      records.push(record)
    }
  }

  return records
}

/**
 * One user. Copies only the allowed fields, and only when they have the expected type. `localId` must be a non-empty
 * string. Null when the copied characters add up to more than `AUTH_RECORD_CHAR_LIMIT`.
 */
export function readAuthUserRecord(raw: unknown): AuthUserRecord | null {
  const record = readRecordFields(raw)

  return record !== null && charsOf(record) <= AUTH_RECORD_CHAR_LIMIT ? record : null
}

function readRecordFields(raw: unknown): AuthUserRecord | null {
  if (!isPlainObject(raw) || !isString(raw.localId) || raw.localId === '') {
    return null
  }

  const record: AuthUserRecord = { localId: raw.localId }

  for (const key of USER_STRING_KEYS) {
    const value = raw[key]

    if (isString(value)) {
      record[key] = value
    }
  }

  for (const key of USER_TIME_KEYS) {
    const value = raw[key]

    if (isString(value)) {
      record[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      record[key] = String(value)
    }
  }

  for (const key of USER_BOOLEAN_KEYS) {
    const value = raw[key]

    if (typeof value === 'boolean') {
      record[key] = value
    }
  }

  if (Array.isArray(raw.providerUserInfo)) {
    record.providerUserInfo = raw.providerUserInfo.slice(0, AUTH_USER_LIST_LIMIT).flatMap((item) => {
      const provider = readProvider(item)
      return provider ? [provider] : []
    })
  }

  if (Array.isArray(raw.mfaInfo)) {
    record.mfaInfo = raw.mfaInfo.slice(0, AUTH_USER_LIST_LIMIT).flatMap((item) => {
      const factor = readMfa(item)
      return factor ? [factor] : []
    })
  }

  return record
}

function readProvider(raw: unknown): AuthProviderRecord | null {
  if (!isPlainObject(raw) || !isString(raw.providerId) || raw.providerId === '') {
    return null
  }

  const provider: AuthProviderRecord = { providerId: raw.providerId }

  for (const key of PROVIDER_STRING_KEYS) {
    const value = raw[key]

    if (isString(value)) {
      provider[key] = value
    }
  }

  return provider
}

function readMfa(raw: unknown): AuthMfaRecord | null {
  if (!isPlainObject(raw)) {
    return null
  }

  const factor: AuthMfaRecord = {}

  for (const key of MFA_STRING_KEYS) {
    const value = raw[key]

    if (isString(value)) {
      factor[key] = value
    }
  }

  // INFO: Accepts both shapes: the shape of the response (`totpInfo: {}`, `emailInfo: { emailAddress }`) and **the
  // shape this function makes** (`totp: true`, `emailAddress`). The receiving side (auth/capture.ts) filters the
  // sender's result once more with this function, so feeding it its own output must give the same value (the first
  // version did not, and TOTP and email second factors disappeared while crossing the bridge; see
  // test/interceptor.auth.test.ts).
  if (isPlainObject(raw.totpInfo) || raw.totp === true) {
    factor.totp = true
  }

  const emailAddress = isPlainObject(raw.emailInfo) ? raw.emailInfo.emailAddress : raw.emailAddress

  if (isString(emailAddress)) {
    factor.emailAddress = emailAddress
  }

  return Object.keys(factor).length > 0 ? factor : null
}

/** The total characters held by a filtered record (key names are ours, so they are not counted). */
function charsOf(value: unknown): number {
  if (typeof value === 'string') {
    return value.length
  }

  if (Array.isArray(value)) {
    return value.reduce((sum: number, item) => sum + charsOf(item), 0)
  }

  if (isPlainObject(value)) {
    return Object.values(value).reduce((sum: number, item) => sum + charsOf(item), 0)
  }

  return 0
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= AUTH_RECORD_CHAR_LIMIT
}

function isPlainObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
