import { AUTH_MAX_UID_LENGTH, MAX_CLAIMS_BYTES, RESERVED_CLAIMS } from '../../../../utils/googleApi'
import type { AuthUserInfo } from '../../../../utils/googleApi'
import { timestampOf } from '../../firestore/import/fields'
import { isRawNumber, parseJsonExact } from '../../firestore/value'
import { isPlainObject } from '../../import/parse'
import type { AuthImportField } from './columns'

// Authentication import: from the values of one user to the Identity Toolkit `UserInfo` (`AuthUserInfo` in
// utils/googleApi.ts) (2026-10-12). Pure functions. **If even one value is wrong, that user is not sent**: no half-made
// users (an account missing only its email …). Each wrong field gets one reason.
//
// The rules of the fields (our advanced export in reverse, authUserEntity in auth/users.ts):
// - `uid` → `localId`. Required. A string (a JSON number becomes its text), not trimmed, 1–128 characters (`isUid` of
//   the Admin SDK).
// - `email`: shaped like `x@y`, under 256 characters. `phoneNumber`: E.164 (`+` and up to 15 digits; spaces and hyphens
//   are not stripped). `photoURL` → `photoUrl`: an http or https URL. `displayName`: a string. `emailVerified` and
//   `disabled`: a boolean or the text `true`/`false` (case-insensitive).
// - `creationTime` → `createdAt`, `lastSignInTime` → `lastLoginAt`: the three timestamp formats of our export (iso,
//   spreadsheet, unixMillis) are read with the same `timestampOf` as the Firestore import and become **epoch
//   milliseconds as a string**. The spreadsheet shape is read in this browser's time zone (the screen says so).
// - `customClaims` → `customAttributes`: an object, or JSON text holding an object, is written again **as JSON text**
//   (values with a `JSON.rawJSON` become text too: `runtime.sendMessage` uses structured clone, so a leftover rawJSON
//   is a DataCloneError). The 16 reserved claims (Firebase documentation) and anything over 1000 bytes in UTF-8 are
//   rejected.
// - `providerData` → `providerUserInfo[]`:
//   `{providerId, rawId←uid|rawId, email, displayName, photoUrl←photoURL|photoUrl}`, leaving out keys with empty
//   values. `password` and `phone` entries are **dropped**: a password cannot be created without its hash (the emulator
//   silently dropped that entry), and the server creates phone from `phoneNumber` (measured with the seed). Up to 50.
// - `multiFactor` → `mfaInfo[]`: **phone factors only** (`factorId: 'phone'`, or it has a phone number):
//   `{mfaEnrollmentId←uid, displayName, phoneInfo←phoneNumber, enrolledAt←enrollmentTime(RFC 3339)}`. TOTP and email
//   factors are dropped and counted (there is no secret; the Admin SDK takes only phone too). If factors remain but
//   there is no verified email, the user is not sent (emulator: "Second factor account requires email to be verified").
// - `identifier` (basic file): an email if it has `@`, a phone number if it is `+digits`, and otherwise (the console's
//   label for anonymous) nothing. If there is a separate column for the same field, that one wins.
//
// A user with no email, phone number or provider goes in as an anonymous user: this is not blocked, only counted
// (depending on the project's settings it can be deleted after 30 days; measured with the seed `u15`).

/** Why a user is not sent (one value). plan.ts adds the reasons that concern the row (duplicates). */
export type AuthValueProblem =
  | { code: 'uid_missing'; field: 'uid' }
  | { code: 'uid_invalid'; field: 'uid' }
  | { code: 'value_invalid'; field: AuthImportField }
  | { code: 'mfa_needs_verified_email'; field: 'multiFactor' }
  | { code: 'claims_reserved'; field: 'customClaims'; claim: string }
  | { code: 'claims_too_large'; field: 'customClaims' }

/** What the screen should tell about a user that is sent. */
export type AuthConvertNotes = {
  /** The number of TOTP and email second factors that were dropped. */
  droppedFactors: number
  /** No email, phone number or provider: goes in as an anonymous user. */
  anonymous: boolean
  /** A time was read in this browser's time zone (the spreadsheet shape). */
  localTime: boolean
}

export type AuthConvertResult =
  | { ok: true; user: AuthUserInfo; notes: AuthConvertNotes }
  | { ok: false; problems: AuthValueProblem[] }

/** The length of a UID: `isUid` of the Admin SDK. */
export const MAX_UID_LENGTH = AUTH_MAX_UID_LENGTH
/** Providers of one user: the same limit as in utils/authUsers.ts. */
export const MAX_PROVIDERS = 50
/** Second factors: "up to 5" in the documentation. */
export const MAX_FACTORS = 5

// The two rules for custom claims (UTF-8 bytes, reserved names) moved to utils/googleApi.ts on 2026-10-24: the rows
// that edit claims (auth/claims/) and the background follow the same rules.
export { MAX_CLAIMS_BYTES, RESERVED_CLAIMS }

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/
const MAX_EMAIL_LENGTH = 256
const PHONE_PATTERN = /^\+\d{1,15}$/
/** The phone number shape in the identifier field (the same as in auth/users.ts). The rule above checks the length. */
const IDENTIFIER_PHONE = /^\+\d+$/
/**
 * The shape of the spreadsheet format (in this browser's time zone): tells whether `timestampOf` read the value that
 * way.
 */
const LOCAL_TIME_SHAPE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/
/** Providers that are dropped: see the header comment. */
const DROPPED_PROVIDERS = new Set(['password', 'phone'])

/** Field → value (empty values were already taken out in plan.ts). Makes one user, or returns the reasons why not. */
export function convertAuthUser(values: ReadonlyMap<AuthImportField, unknown>): AuthConvertResult {
  const problems: AuthValueProblem[] = []
  const notes: AuthConvertNotes = { droppedFactors: 0, anonymous: false, localTime: false }
  const invalid = (field: AuthImportField) => {
    problems.push({ code: 'value_invalid', field })
  }

  // UID
  const uidValue = values.get('uid')
  let localId = ''

  if (uidValue === undefined) {
    problems.push({ code: 'uid_missing', field: 'uid' })
  } else {
    const text = textOf(uidValue)

    if (text === null || text.length === 0 || text.length > MAX_UID_LENGTH) {
      problems.push({ code: 'uid_invalid', field: 'uid' })
    } else {
      localId = text
    }
  }

  const read = <T>(field: AuthImportField, convert: (value: unknown) => T | null): T | undefined => {
    const value = values.get(field)

    if (value === undefined) {
      return undefined
    }

    const converted = convert(value)

    if (converted === null) {
      invalid(field)
      return undefined
    }

    return converted
  }

  let email = read('email', emailOf)
  const emailVerified = read('emailVerified', booleanOf)
  const displayName = read('displayName', textOf)
  let phoneNumber = read('phoneNumber', phoneOf)
  const photoUrl = read('photoURL', photoUrlOf)
  const disabled = read('disabled', booleanOf)
  const createdAt = read('creationTime', (value) => millisOf(value, notes))
  const lastLoginAt = read('lastSignInTime', (value) => millisOf(value, notes))

  // The identifier: it fills a field only when there is no separate column for that field.
  const identifier = values.get('identifier')

  if (identifier !== undefined) {
    const text = typeof identifier === 'string' ? identifier : null

    if (text === null) {
      invalid('identifier')
    } else if (text.includes('@')) {
      const asEmail = emailOf(text)

      if (asEmail === null) {
        invalid('identifier')
      } else if (values.get('email') === undefined) {
        email = asEmail
      }
    } else if (IDENTIFIER_PHONE.test(text)) {
      const asPhone = phoneOf(text)

      if (asPhone === null) {
        invalid('identifier')
      } else if (values.get('phoneNumber') === undefined) {
        phoneNumber = asPhone
      }
    }
  }

  // custom claims
  let customAttributes: string | undefined
  const claimsValue = values.get('customClaims')

  if (claimsValue !== undefined) {
    const claims = claimsOf(claimsValue)

    if (claims === null) {
      invalid('customClaims')
    } else {
      const reserved = Object.keys(claims).find((key) => RESERVED_CLAIMS.has(key))
      const text = JSON.stringify(claims)

      if (reserved !== undefined) {
        problems.push({ code: 'claims_reserved', field: 'customClaims', claim: reserved })
      } else if (new TextEncoder().encode(text).length > MAX_CLAIMS_BYTES) {
        problems.push({ code: 'claims_too_large', field: 'customClaims' })
      } else if (Object.keys(claims).length > 0) {
        customAttributes = text
      }
    }
  }

  const providerUserInfo = read('providerData', providersOf)
  const factors = read('multiFactor', factorsOf)
  const mfaInfo = factors?.kept

  notes.droppedFactors = factors?.dropped ?? 0

  if (mfaInfo !== undefined && mfaInfo.length > 0 && (email === undefined || emailVerified !== true)) {
    problems.push({ code: 'mfa_needs_verified_email', field: 'multiFactor' })
  }

  if (problems.length > 0) {
    return { ok: false, problems }
  }

  // INFO: The key order is the order in which the background rebuilds the user (USER_FIELDS in identityToolkit.ts), so
  // the preview shows exactly the shape that is sent.
  const user: AuthUserInfo = { localId }

  setIf(user, 'email', email)
  setIf(user, 'emailVerified', emailVerified)
  setIf(user, 'displayName', displayName)
  setIf(user, 'photoUrl', photoUrl)
  setIf(user, 'phoneNumber', phoneNumber)
  setIf(user, 'disabled', disabled)
  setIf(user, 'customAttributes', customAttributes)
  setIf(user, 'createdAt', createdAt)
  setIf(user, 'lastLoginAt', lastLoginAt)

  if (providerUserInfo !== undefined && providerUserInfo.length > 0) {
    user.providerUserInfo = providerUserInfo
  }

  if (mfaInfo !== undefined && mfaInfo.length > 0) {
    user.mfaInfo = mfaInfo
  }

  notes.anonymous = email === undefined && phoneNumber === undefined && user.providerUserInfo === undefined

  return { ok: true, user, notes }
}

/**
 * Text: a JSON number also becomes text (one beyond 2^53 keeps its original text). An empty string is null, and so is
 * anything else (a boolean, an object).
 */
export function textOf(value: unknown): string | null {
  if (typeof value === 'string') {
    return value === '' ? null : value
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null
  }

  return isRawNumber(value) ? value.rawJSON : null
}

function emailOf(value: unknown): string | null {
  return typeof value === 'string' && value.length < MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(value) ? value : null
}

function phoneOf(value: unknown): string | null {
  return typeof value === 'string' && PHONE_PATTERN.test(value) ? value : null
}

function booleanOf(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'string') {
    const lower = value.toLowerCase()

    if (lower === 'true' || lower === 'false') {
      return lower === 'true'
    }
  }

  return null
}

function photoUrlOf(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }

  try {
    const url = new URL(value)

    return url.protocol === 'https:' || url.protocol === 'http:' ? value : null
  } catch {
    return null
  }
}

/**
 * Epoch milliseconds as a string. Identity Toolkit does not accept times before 1970 (negative) (it is an int64 string,
 * but the background accepts only digits).
 */
function millisOf(value: unknown, notes: AuthConvertNotes): string | null {
  const iso = timestampOf(value)

  if (iso === null) {
    return null
  }

  // INFO: `timestampOf` keeps the fractional seconds it was given (down to nanoseconds), so anything below a
  // millisecond is cut off here.
  const millis = Date.parse(iso.replace(/(\.\d{3})\d+Z$/, '$1Z'))

  if (!Number.isSafeInteger(millis) || millis < 0) {
    return null
  }

  if (typeof value === 'string' && LOCAL_TIME_SHAPE.test(value.trim())) {
    notes.localTime = true
  }

  return String(millis)
}

/** Claims: an object, or JSON text holding an object. Not an array, null or a number. */
function claimsOf(value: unknown): Record<string, unknown> | null {
  let parsed = value

  if (typeof value === 'string') {
    try {
      parsed = parseJsonExact(value)
    } catch {
      return null
    }
  }

  return isPlainObject(parsed) ? parsed : null
}

/** An array, or JSON text holding an array (a cell of a CSV that was not flattened). */
function listOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) {
    return value
  }

  if (typeof value !== 'string') {
    return null
  }

  try {
    const parsed: unknown = parseJsonExact(value)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

type Provider = NonNullable<AuthUserInfo['providerUserInfo']>[number]
type Factor = NonNullable<AuthUserInfo['mfaInfo']>[number]

function providersOf(value: unknown): Provider[] | null {
  const list = listOf(value)

  if (list === null || list.length > MAX_PROVIDERS) {
    return null
  }

  const providers: Provider[] = []

  for (const item of list) {
    if (!isPlainObject(item)) {
      return null
    }

    const providerId = optionalText(item.providerId)
    const rawId = optionalText(item.rawId ?? item.uid)
    const email = optionalText(item.email)
    const displayName = optionalText(item.displayName)
    const photoUrl = optionalText(item.photoUrl ?? item.photoURL)

    if (providerId === null || rawId === null || email === null || displayName === null || photoUrl === null) {
      return null
    }

    if (providerId === undefined || rawId === undefined) {
      return null
    }

    if (DROPPED_PROVIDERS.has(providerId)) {
      continue
    }

    const provider: Provider = { providerId, rawId }

    setIf(provider, 'email', email)
    setIf(provider, 'displayName', displayName)
    setIf(provider, 'photoUrl', photoUrl)
    providers.push(provider)
  }

  return providers
}

function factorsOf(value: unknown): { kept: Factor[]; dropped: number } | null {
  const list = listOf(value)

  if (list === null) {
    return null
  }

  const kept: Factor[] = []
  let dropped = 0

  for (const item of list) {
    if (!isPlainObject(item)) {
      return null
    }

    const phone = item.phoneNumber ?? item.phoneInfo
    const isPhone = item.factorId === 'phone' || (item.factorId === undefined && phone !== undefined)

    if (!isPhone) {
      dropped += 1
      continue
    }

    const phoneInfo = optionalText(phone)
    const mfaEnrollmentId = optionalText(item.uid ?? item.mfaEnrollmentId)
    const displayName = optionalText(item.displayName)
    const enrolled = item.enrollmentTime ?? item.enrolledAt
    const enrolledAt = isEmptyLeaf(enrolled) ? undefined : timestampOf(enrolled)

    if (
      phoneInfo === null ||
      phoneInfo === undefined ||
      mfaEnrollmentId === null ||
      displayName === null ||
      enrolledAt === null
    ) {
      return null
    }

    const factor: Factor = { phoneInfo }

    setIf(factor, 'mfaEnrollmentId', mfaEnrollmentId)
    setIf(factor, 'displayName', displayName)
    setIf(factor, 'enrolledAt', enrolledAt)
    kept.push(factor)
  }

  return kept.length > MAX_FACTORS ? null : { kept, dropped }
}

/** A text field inside an entry: undefined when it is missing or empty, null when it is not text (wrong). */
function optionalText(value: unknown): string | undefined | null {
  if (isEmptyLeaf(value)) {
    return undefined
  }

  return textOf(value)
}

function isEmptyLeaf(value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

function setIf<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined) {
    target[key] = value
  }
}
