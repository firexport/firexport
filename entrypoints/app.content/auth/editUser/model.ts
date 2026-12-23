import { AUTH_MAX_PASSWORD_LENGTH, AUTH_MIN_PASSWORD_LENGTH, MAX_CLAIMS_BYTES } from '../../../../utils/googleApi'
import type { AuthEditableUser, AuthUserUpdateRequest } from '../../../../utils/googleApi'
import { RESERVED_PROVIDERS, isEmail, isHttpUrl, isPhoneNumber, phoneOf } from '../addUser/model'
import type { AddUserFieldProblem, ProviderDraft, ProviderProblem } from '../addUser/model'
import { claimsBytesOf, claimsTextOf, claimsTreeOf, countClaims, validateClaims } from '../claims/model'
import type { ClaimNode, ClaimProblems } from '../claims/model'

// The form model of editing a user (2026-10-26): pure functions only (no DOM, browser or cache). It fills the form with
// the user the dialog read from the server (`AuthEditableUser`: the fields the background picked), compares the form
// the user edited with those server values, and turns **only the changed fields** into the background's
// `authUserUpdate` request.
//
// The rules of the fields are the same as in the advanced "Add user" dialog (auth/addUser/model.ts): email `x@y`;
// password 6–4096 characters (only when there is an email); phone number E.164 after joining what was typed in groups;
// photo http or https; provider ID without spaces and not `password` or `phone`; claims the rows of
// auth/claims/model.ts (reserved names at the top level, 1000 bytes in UTF-8). What differs:
// - **The UID is not edited**: `accounts:update` has no such field (it is only shown in the header).
// - **The email cannot be deleted**: like `updateUser` of the Admin SDK, it can only be changed (emptying an existing
//   email is a problem).
// - **The password field is the new password**: if left empty, the password stays. The current password is neither read
//   nor shown (the background drops the hash and passes only whether there is one).
// - An emptied display name, photo or phone number is **deleted** (`null`).
// - **When the email changes, Firebase turns verification off** (measured on the emulator: it becomes false unless
//   `emailVerified` is sent along). So a request that changes the email always includes `emailVerified`, and if the
//   user has not touched that checkbox, the dialog unticks it the moment the email is changed
//   (`verifiedAfterEmailEdit`, the same default as Firebase).
// - **Providers: existing ones can be unlinked, and one more can be linked**: `linkProviderUserInfo` of
//   `accounts:update` takes one. A provider that is already linked (even one marked to be unlinked) cannot be linked
//   again: when the same provider is linked, Firebase replaces the earlier one (measured on the emulator). To replace
//   it, unlink it, save, and then link it again.
// - If the claims are not a JSON object (`claimsTreeOf` gives null), only that field is not editable; the others are.
// - **Only the fields the user edited are tidied and checked** (found in the review of the same day): the server's
//   values may not follow our rules (a name with leading or trailing spaces, a `gs://` photo, verified without an
//   email; the client SDK and the Admin SDK accept these). Tidying a field that was not edited would make it "changed"
//   right on opening (a name of only spaces would be deleted), and checking it would block saving the other fields too.
//   Whether a field was edited is decided by whether its text differs from the server's text (`editedText`).

/**
 * The form to edit. Text fields hold exactly what the user typed (leading and trailing spaces are removed when the
 * request is built, except in the password).
 */
export type EditUserForm = {
  email: string
  /** The new password. If left empty, the password stays. */
  password: string
  emailVerified: boolean
  phoneNumber: string
  displayName: string
  photoUrl: string
  disabled: boolean
  /** The provider IDs to unlink (among those linked on the server). */
  unlinked: string[]
  /** The one provider to link this time. Null when there is none. */
  link: ProviderDraft | null
  /** The claims rows. Null when the server's claims are not a JSON object: then they are not edited. */
  claims: ClaimNode[] | null
}

/**
 * The server's values at the time of opening (or of reading again): what is compared to tell whether something changed.
 */
export type EditUserBase = {
  user: AuthEditableUser
  /**
   * The text built from the rows of the server's claims (`{}` means there are no claims). Null when it is not a JSON
   * object.
   */
  claimsText: string | null
}

export type EditUserFieldProblem = AddUserFieldProblem | 'email_required'

export type EditUserLinkProblem = Omit<ProviderProblem, 'providerId'> & {
  providerId?: Exclude<ProviderProblem['providerId'], 'provider_duplicate'> | 'provider_linked'
}

export type EditUserProblems = {
  fields: Partial<Record<'email' | 'password' | 'phoneNumber' | 'photoUrl', EditUserFieldProblem>>
  link: EditUserLinkProblem | null
  claims: ClaimProblems
  /** The UTF-8 bytes of the claims text to save: 0 when the claims are not edited (they are not a JSON object). */
  claimsBytes: number
}

/** Server values → the form and the values to compare with. */
export function editFormOf(user: AuthEditableUser): { base: EditUserBase; form: EditUserForm } {
  const claims = claimsTreeOf(user.customAttributes)

  return {
    base: { user, claimsText: claims === null ? null : claimsTextOf(claims) },
    form: {
      email: user.email ?? '',
      password: '',
      emailVerified: user.emailVerified,
      phoneNumber: user.phoneNumber ?? '',
      displayName: user.displayName ?? '',
      photoUrl: user.photoUrl ?? '',
      disabled: user.disabled,
      unlinked: [],
      link: null,
      claims,
    },
  }
}

/**
 * The fingerprint of the server's values: tells whether the user read again right before writing is the same as on
 * opening (`accounts:update` has no precondition). Claims are compared by the text built from the rows, so differences
 * in whitespace or `\u` escapes of the server's text are not a change. For the password we only know whether there is
 * one (a password changed in the meantime goes unnoticed).
 */
export function editFingerprintOf(user: AuthEditableUser): string {
  const claims = claimsTreeOf(user.customAttributes)

  return JSON.stringify([
    user.email ?? '',
    user.emailVerified,
    user.phoneNumber ?? '',
    user.displayName ?? '',
    user.photoUrl ?? '',
    user.disabled,
    user.hasPassword,
    claims === null ? ['raw', user.customAttributes ?? ''] : claimsTextOf(claims),
    user.providers.map((provider) => [provider.providerId, provider.rawId, provider.email ?? '']),
  ])
}

/**
 * The user to show in the header: the email → phone number → display name from the server. Null when all three are
 * missing (anonymous).
 */
export function whoOf(user: AuthEditableUser): string | null {
  return user.email ?? user.phoneNumber ?? user.displayName ?? null
}

/**
 * "Email is verified" after the user edited the email: the server's value when the email is back to the server's, and
 * off for a changed email (that is what Firebase does, see the header comment). If the user changed the checkbox by
 * hand, the dialog does not call this.
 */
export function verifiedAfterEmailEdit(email: string, base: EditUserBase): boolean {
  return email.trim() === (base.user.email ?? '') ? base.user.emailVerified : false
}

/** The problems of each field. A field without a problem is absent. */
export function validateEditUser(form: EditUserForm, base: EditUserBase): EditUserProblems {
  const { user } = base
  const fields: EditUserProblems['fields'] = {}
  const email = form.email.trim()

  if (form.email !== (user.email ?? '')) {
    if (email === '') {
      if (user.email !== undefined) {
        fields.email = 'email_required'
      }
    } else if (!isEmail(email)) {
      fields.email = 'email_invalid'
    }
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

  if (
    form.phoneNumber !== (user.phoneNumber ?? '') &&
    form.phoneNumber.trim() !== '' &&
    !isPhoneNumber(form.phoneNumber)
  ) {
    fields.phoneNumber = 'phone_invalid'
  }

  if (form.photoUrl !== (user.photoUrl ?? '') && form.photoUrl.trim() !== '' && !isHttpUrl(form.photoUrl.trim())) {
    fields.photoUrl = 'photo_invalid'
  }

  return {
    fields,
    link: form.link === null ? null : linkProblemOf(form.link, base),
    claims: form.claims === null ? new Map() : validateClaims(form.claims),
    claimsBytes: form.claims === null ? 0 : claimsBytesOf(claimsTextOf(form.claims)),
  }
}

function linkProblemOf(draft: ProviderDraft, base: EditUserBase): EditUserLinkProblem | null {
  const problem: EditUserLinkProblem = {}
  const providerId = draft.providerId.trim()

  if (providerId === '') {
    problem.providerId = 'provider_empty'
  } else if (/\s/.test(providerId)) {
    problem.providerId = 'provider_invalid'
  } else if (RESERVED_PROVIDERS.has(providerId)) {
    problem.providerId = 'provider_reserved'
  } else if (base.user.providers.some((provider) => provider.providerId === providerId)) {
    problem.providerId = 'provider_linked'
  }

  if (draft.rawId.trim() === '') {
    problem.rawId = 'raw_id_empty'
  }

  if (draft.email.trim() !== '' && !isEmail(draft.email.trim())) {
    problem.email = 'email_invalid'
  }

  return Object.keys(problem).length > 0 ? problem : null
}

/**
 * Whether there is a problem that prevents saving: in the fields, the provider to link or the claims, or too many bytes
 * in the claims.
 */
export function hasEditUserProblems(problems: EditUserProblems): boolean {
  return (
    Object.keys(problems.fields).length > 0 ||
    problems.link !== null ||
    problems.claims.size > 0 ||
    problems.claimsBytes > MAX_CLAIMS_BYTES
  )
}

/**
 * Form → the background's request, with **only the fields that differ from the server's values**. Null when nothing
 * changed. Called only for a form without problems (`validateEditUser`). The key order is the order in which the
 * background rebuilds it (`buildUserUpdate` in identityToolkit.ts).
 */
export function userUpdateOf(form: EditUserForm, base: EditUserBase, uid: string): AuthUserUpdateRequest | null {
  const { user } = base
  const request: AuthUserUpdateRequest = { localId: uid }
  const email = editedText(form.email, user.email, trimmed)

  // An emptied email is a problem (`email_required`) and does not get here.
  if (email !== undefined && email !== '') {
    request.email = email
  }

  // INFO: Always included when the email changes: otherwise Firebase sets it to false (see the header comment). It is
  // not included when there will be no email after saving: the checkbox then looks off, so it is not a value the user
  // saw (a server value of verified without an email stays as it is).
  if (
    (request.email ?? user.email ?? '') !== '' &&
    (request.email !== undefined || form.emailVerified !== user.emailVerified)
  ) {
    request.emailVerified = form.emailVerified
  }

  if (form.password !== '') {
    request.password = form.password
  }

  const phoneNumber = editedText(form.phoneNumber, user.phoneNumber, (text) =>
    text.trim() === '' ? '' : phoneOf(text),
  )

  if (phoneNumber !== undefined) {
    request.phoneNumber = phoneNumber === '' ? null : phoneNumber
  }

  const displayName = editedText(form.displayName, user.displayName, trimmed)

  if (displayName !== undefined) {
    request.displayName = displayName === '' ? null : displayName
  }

  const photoUrl = editedText(form.photoUrl, user.photoUrl, trimmed)

  if (photoUrl !== undefined) {
    request.photoUrl = photoUrl === '' ? null : photoUrl
  }

  if (form.disabled !== user.disabled) {
    request.disabled = form.disabled
  }

  if (form.claims !== null && base.claimsText !== null) {
    const claimsText = claimsTextOf(form.claims)

    if (claimsText !== base.claimsText) {
      request.customAttributes = claimsText
    }
  }

  const unlink = user.providers
    .map((provider) => provider.providerId)
    .filter((providerId) => form.unlinked.includes(providerId))

  if (unlink.length > 0) {
    request.unlinkProviders = unlink
  }

  if (form.link !== null) {
    const providerEmail = form.link.email.trim()

    request.linkProvider = {
      providerId: form.link.providerId.trim(),
      rawId: form.link.rawId.trim(),
      ...(providerEmail === '' ? {} : { email: providerEmail }),
    }
  }

  return Object.keys(request).length === 1 ? null : request
}

/**
 * The value to send for a text field the user edited. Undefined when the field's text is exactly the server's (not
 * edited). When edited, the tidied value: undefined if that equals the server's text (only spaces were added), and `''`
 * if it is empty (delete). The server's text is not tidied (see the header comment).
 */
function editedText(value: string, server: string | undefined, tidy: (text: string) => string): string | undefined {
  if (value === (server ?? '')) {
    return undefined
  }

  const tidied = tidy(value)

  return tidied === (server ?? '') ? undefined : tidied
}

function trimmed(text: string): string {
  return text.trim()
}

/**
 * The shape of what changed, sent with the analytics event (`auth_edit_user` of `console_tool`, `stage: write`). It
 * holds **only which fields were changed**: the values (UID, email, phone number, name, password, claims, provider IDs)
 * are not included.
 */
export function editUserShapeOf(
  request: AuthUserUpdateRequest | null,
  form: EditUserForm,
): {
  [key: string]: boolean | number
} {
  return {
    changed_email: request?.email !== undefined,
    changed_email_verified: request?.emailVerified !== undefined,
    changed_password: request?.password !== undefined,
    changed_phone: request?.phoneNumber !== undefined,
    changed_profile: request?.displayName !== undefined || request?.photoUrl !== undefined,
    changed_disabled: request?.disabled !== undefined,
    changed_claims: request?.customAttributes !== undefined,
    count_unlinked: request?.unlinkProviders?.length ?? 0,
    linked_provider: request?.linkProvider !== undefined,
    count_claims: form.claims === null ? 0 : countClaims(form.claims),
  }
}
