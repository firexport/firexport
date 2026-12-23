import {
  AUTH_MAX_PASSWORD_LENGTH,
  AUTH_MAX_UID_LENGTH,
  AUTH_MIN_PASSWORD_LENGTH,
  MAX_CLAIMS_BYTES,
} from '../../../../utils/googleApi'
import type { AuthUserCreateRequest, AuthUserInfo } from '../../../../utils/googleApi'
import { claimsBytesOf, claimsTextOf, countClaims, validateClaims } from '../claims/model'
import type { ClaimNode, ClaimProblems } from '../claims/model'

// The form model of the advanced "Add user" dialog (2026-10-26): pure functions only (no DOM, browser or cache). A
// person types the fields of one user; this module checks them and turns them into the background's `authUserCreate`
// request (`AuthUserCreateRequest` in utils/googleApi.ts).
//
// The rules of the fields: the same shapes as in the Authentication import (auth/import/convert.ts), but a little more
// lenient because they are typed by hand:
// - **UID**: if left empty, a new one is generated on creation (`generateUid`: 28 alphanumeric characters, like the
//   ones the console and the Admin SDK generate). If typed, it is used exactly as is, 1–128 characters (`isUid` of the
//   Admin SDK). Leading and trailing spaces are taken as a mistake and blocked (they would not match the data that
//   points to that UID, so the user has to correct them).
// - **Email**: leading and trailing spaces are removed; shaped like `x@y`, under 256 characters. **Password**: nothing
//   is removed; 6–4096 characters (`AUTH_MIN_PASSWORD_LENGTH` in utils/googleApi.ts), only when there is an email. If
//   left empty, the user has no password (they sign in with an email link or a password reset). "Email is verified" is
//   sent only when there is an email.
// - **Phone number**: E.164 (`+` and up to 15 digits) after removing spaces, hyphens, parentheses and dots. The import
//   does not remove them: the values of a file are moved as they are, while here a person types them.
// - **Display name**: leading and trailing spaces are removed. **Photo URL**: http or https.
// - **Providers** (linking in advance someone who will sign in with Google, Apple …): each row has the provider ID, the
//   user ID at that provider (rawId; for Google, `sub`) and the email (optional). `password` and `phone` are set by
//   Firebase and are not accepted, and the same provider is not linked twice.
// - **Custom claims**: the same rows as in the "Edit user" dialog (auth/claims/model.ts: reserved names at the top
//   level, 1000 bytes in UTF-8). Not sent when there are none.
//
// With no email, phone number or provider, it is an **anonymous user**: this is not blocked, and the screen says so
// (the same as in the import).

export type ProviderDraft = {
  /** The React key. Used only inside the dialog. */
  id: string
  providerId: string
  rawId: string
  email: string
}

export type AddUserForm = {
  uid: string
  email: string
  password: string
  emailVerified: boolean
  phoneNumber: string
  displayName: string
  photoUrl: string
  disabled: boolean
  providers: ProviderDraft[]
  claims: ClaimNode[]
}

export const EMPTY_ADD_USER_FORM: AddUserForm = {
  uid: '',
  email: '',
  password: '',
  emailVerified: false,
  phoneNumber: '',
  displayName: '',
  photoUrl: '',
  disabled: false,
  providers: [],
  claims: [],
}

/** The problem of one field. The texts are `authAddUser.problems` in i18n. */
export type AddUserFieldProblem =
  | 'uid_spaces'
  | 'uid_too_long'
  | 'email_invalid'
  | 'password_short'
  | 'password_long'
  | 'password_needs_email'
  | 'phone_invalid'
  | 'photo_invalid'

export type ProviderProblem = {
  providerId?: 'provider_empty' | 'provider_invalid' | 'provider_reserved' | 'provider_duplicate'
  rawId?: 'raw_id_empty'
  email?: 'email_invalid'
}

export type AddUserProblems = {
  fields: Partial<Record<'uid' | 'email' | 'password' | 'phoneNumber' | 'photoUrl', AddUserFieldProblem>>
  /** Provider row id → the problem of that row. */
  providers: Map<string, ProviderProblem>
  claims: ClaimProblems
  /** The UTF-8 bytes of the current claims text: 0 when there are no rows. */
  claimsBytes: number
}

/**
 * The characters used to generate a UID: the same 62 alphanumeric characters as in the UIDs the console and the Admin
 * SDK generate.
 */
const UID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const GENERATED_UID_LENGTH = 28
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/
const MAX_EMAIL_LENGTH = 256
const PHONE_PATTERN = /^\+\d{1,15}$/
/** The characters removed from a phone number: what people type to group the digits. */
const PHONE_SEPARATORS = /[\s\-().]/g
/**
 * Providers set by Firebase: not accepted as a provider row (the import drops them too, `DROPPED_PROVIDERS` in
 * convert.ts). Editing a user (auth/editUser/model.ts) uses the same rule, along with the field rules below (email,
 * phone number, photo, provider ID).
 */
export const RESERVED_PROVIDERS: ReadonlySet<string> = new Set(['password', 'phone'])

let serial = 0

export function newProviderDraft(): ProviderDraft {
  serial += 1
  return { id: `p${serial}`, providerId: '', rawId: '', email: '' }
}

/** The problems of each field. A field without a problem is absent. */
export function validateAddUser(form: AddUserForm): AddUserProblems {
  const fields: AddUserProblems['fields'] = {}
  const email = form.email.trim()

  if (form.uid !== '') {
    if (form.uid !== form.uid.trim()) {
      fields.uid = 'uid_spaces'
    } else if (form.uid.length > AUTH_MAX_UID_LENGTH) {
      fields.uid = 'uid_too_long'
    }
  }

  if (email !== '' && !isEmail(email)) {
    fields.email = 'email_invalid'
  }

  if (form.password !== '') {
    if (form.password.length < AUTH_MIN_PASSWORD_LENGTH) {
      fields.password = 'password_short'
    } else if (form.password.length > AUTH_MAX_PASSWORD_LENGTH) {
      fields.password = 'password_long'
    } else if (email === '') {
      fields.password = 'password_needs_email'
    }
  }

  if (form.phoneNumber.trim() !== '' && !isPhoneNumber(form.phoneNumber)) {
    fields.phoneNumber = 'phone_invalid'
  }

  if (form.photoUrl.trim() !== '' && !isHttpUrl(form.photoUrl.trim())) {
    fields.photoUrl = 'photo_invalid'
  }

  const providers = new Map<string, ProviderProblem>()
  const seen = new Set<string>()

  for (const draft of form.providers) {
    const problem: ProviderProblem = {}
    const providerId = draft.providerId.trim()

    if (providerId === '') {
      problem.providerId = 'provider_empty'
    } else if (/\s/.test(providerId)) {
      problem.providerId = 'provider_invalid'
    } else if (RESERVED_PROVIDERS.has(providerId)) {
      problem.providerId = 'provider_reserved'
    } else if (seen.has(providerId)) {
      problem.providerId = 'provider_duplicate'
    }

    seen.add(providerId)

    if (draft.rawId.trim() === '') {
      problem.rawId = 'raw_id_empty'
    }

    if (draft.email.trim() !== '' && !isEmail(draft.email.trim())) {
      problem.email = 'email_invalid'
    }

    if (Object.keys(problem).length > 0) {
      providers.set(draft.id, problem)
    }
  }

  const live = form.claims.filter((node) => !node.deleted)

  return {
    fields,
    providers,
    claims: validateClaims(form.claims),
    claimsBytes: live.length === 0 ? 0 : claimsBytesOf(claimsTextOf(form.claims)),
  }
}

/**
 * Whether there is a problem that prevents creating: in the fields, the providers or the claims, or too many bytes in
 * the claims.
 */
export function hasAddUserProblems(problems: AddUserProblems): boolean {
  return (
    Object.keys(problems.fields).length > 0 ||
    problems.providers.size > 0 ||
    problems.claims.size > 0 ||
    problems.claimsBytes > MAX_CLAIMS_BYTES
  )
}

/** Email, phone number and providers are all empty: the user is created as an anonymous user. */
export function isAnonymousDraft(form: AddUserForm): boolean {
  return form.email.trim() === '' && form.phoneNumber.trim() === '' && form.providers.length === 0
}

/**
 * Form → the background's request. **Call it only for a form without problems** (`validateAddUser`). `uid` is the UID
 * to create: when the field is empty, the caller generates it with `generateUid()` and passes it. The key order is the
 * order in which the background rebuilds the user (`USER_FIELDS` in identityToolkit.ts). Empty fields and unticked
 * checkboxes are not included.
 */
export function newUserRequestOf(form: AddUserForm, uid: string): AuthUserCreateRequest {
  const user: AuthUserInfo = { localId: uid }
  const email = form.email.trim()
  const displayName = form.displayName.trim()
  const photoUrl = form.photoUrl.trim()
  const phoneNumber = form.phoneNumber.trim() === '' ? '' : phoneOf(form.phoneNumber)

  if (email !== '') {
    user.email = email

    if (form.emailVerified) {
      user.emailVerified = true
    }
  }

  if (displayName !== '') {
    user.displayName = displayName
  }

  if (photoUrl !== '') {
    user.photoUrl = photoUrl
  }

  if (phoneNumber !== '') {
    user.phoneNumber = phoneNumber
  }

  if (form.disabled) {
    user.disabled = true
  }

  if (countClaims(form.claims) > 0) {
    user.customAttributes = claimsTextOf(form.claims)
  }

  if (form.providers.length > 0) {
    user.providerUserInfo = form.providers.map((draft) => {
      const provider: NonNullable<AuthUserInfo['providerUserInfo']>[number] = {
        providerId: draft.providerId.trim(),
        rawId: draft.rawId.trim(),
      }
      const providerEmail = draft.email.trim()

      if (providerEmail !== '') {
        provider.email = providerEmail
      }

      return provider
    })
  }

  return form.password === '' ? { user } : { user, password: form.password }
}

/**
 * A new UID: 28 alphanumeric characters (the shape the console and the Admin SDK generate). Picked with
 * `crypto.getRandomValues`; the tail beyond a multiple of 62 (248–255) is discarded so that the pick is even. Tests
 * swap in `random`.
 */
export function generateUid(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (bytes) => crypto.getRandomValues(bytes),
): string {
  let uid = ''

  while (uid.length < GENERATED_UID_LENGTH) {
    for (const byte of random(new Uint8Array(GENERATED_UID_LENGTH))) {
      if (byte < UID_ALPHABET.length * 4 && uid.length < GENERATED_UID_LENGTH) {
        uid += UID_ALPHABET[byte % UID_ALPHABET.length]
      }
    }
  }

  return uid
}

/**
 * The shape of the user to create, sent with the analytics event (`auth_add_user` of `console_tool`, `stage: create`).
 * It holds **only which fields were used**: the values (UID, email, phone number, name, claims, provider IDs) are not
 * included.
 */
export function addUserShapeOf(form: AddUserForm): { [key: string]: boolean | number } {
  return {
    with_uid: form.uid !== '',
    with_email: form.email.trim() !== '',
    with_password: form.password !== '',
    email_verified: form.email.trim() !== '' && form.emailVerified,
    with_phone: form.phoneNumber.trim() !== '',
    with_profile: form.displayName.trim() !== '' || form.photoUrl.trim() !== '',
    disabled: form.disabled,
    count_claims: countClaims(form.claims),
    count_providers: form.providers.length,
  }
}

/**
 * The kind of Google's message rejecting that user: the screen turns the three common ones into words. It looks at the
 * same message shapes as `authFailureKind` of the import (auth/import/run.ts) (measured on the emulator and prod:
 * `localId belongs to an existing account …`, `email exists in other account …`, `raw id exists in other account …`).
 * If none matches, `other`: Google's message as is.
 */
export function rejectedKindOf(message: string): 'uid' | 'email' | 'provider' | 'other' {
  if (!/exist/i.test(message)) {
    return 'other'
  }

  if (/local ?id|\buid\b/i.test(message)) {
    return 'uid'
  }

  if (/email/i.test(message)) {
    return 'email'
  }

  return /raw ?id|federated/i.test(message) ? 'provider' : 'other'
}

/** Joins a phone number typed in groups (removes spaces, hyphens, parentheses and dots). */
export function phoneOf(text: string): string {
  return text.replace(PHONE_SEPARATORS, '')
}

/** Whether it is E.164 (`+` and up to 15 digits) after joining. */
export function isPhoneNumber(text: string): boolean {
  return PHONE_PATTERN.test(phoneOf(text))
}

export function isEmail(text: string): boolean {
  return text.length < MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(text)
}

export function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text)

    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}
