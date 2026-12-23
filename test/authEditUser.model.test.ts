import { describe, expect, it } from 'vitest'

import { newProviderDraft } from '../entrypoints/app.content/auth/addUser/model'
import { newClaimNode, updateClaims } from '../entrypoints/app.content/auth/claims/model'
import {
  editFingerprintOf,
  editFormOf,
  editUserShapeOf,
  hasEditUserProblems,
  userUpdateOf,
  validateEditUser,
  verifiedAfterEmailEdit,
  whoOf,
} from '../entrypoints/app.content/auth/editUser/model'
import type { EditUserForm } from '../entrypoints/app.content/auth/editUser/model'
import type { AuthEditableUser } from '../utils/googleApi'

// **This is a regression test.** The form model of editing a user (auth/editUser/model.ts, 2026-10-26): a specification
// of new behavior. It edits the whole user, not only the custom claims. What it pins:
// - The form is filled with the server's values (claims as rows; if they are not a JSON object, only that field cannot
//   be edited), and **only the fields that differ from the server's values** go into the request. null if nothing
//   changed.
// - An emptied display name, photo or phone number is deleted (`null`), an email cannot be deleted (a problem), and a
//   password is sent only when newly typed and needs an email.
// - **When the email changes, `emailVerified` is always sent**: Firebase sets it to false if it is left out (measured
//   on the emulator). If the user did not touch the checkbox, it is off by default for a changed email.
// - Providers are unlinked in the server's order, and one is linked. A provider that is already linked cannot be linked
//   again (a problem).
// - The fingerprint does not treat differences in whitespace or escapes of the claims as a change. The analytics shape
//   contains no values.

const SERVER: AuthEditableUser = {
  email: 'a@example.com',
  emailVerified: true,
  phoneNumber: '+15555550101',
  displayName: 'Ada',
  photoUrl: 'https://example.com/a.png',
  disabled: false,
  hasPassword: true,
  customAttributes: '{"role":"admin","tier":2}',
  providers: [
    { providerId: 'google.com', rawId: 'g-1', email: 'a@gmail.com' },
    { providerId: 'github.com', rawId: 'h-1' },
  ],
}

function opened(user: AuthEditableUser = SERVER) {
  return editFormOf(user)
}

function updateOf(change: (form: EditUserForm) => EditUserForm, user: AuthEditableUser = SERVER) {
  const { base, form } = opened(user)

  return userUpdateOf(change(form), base, 'uid-1')
}

describe('editFormOf', () => {
  it('fills with the server values: the password is empty, nothing to unlink or link, and claims are rows', () => {
    const { base, form } = opened()

    expect(form).toMatchObject({
      email: 'a@example.com',
      password: '',
      emailVerified: true,
      phoneNumber: '+15555550101',
      displayName: 'Ada',
      photoUrl: 'https://example.com/a.png',
      disabled: false,
      unlinked: [],
      link: null,
    })
    expect(form.claims?.map((node) => node.name)).toEqual(['role', 'tier'])
    expect(base.claimsText).toBe('{"role":"admin","tier":2}')
  })

  it('a missing field is an empty string, missing claims are no rows (`{}`), and claims that are not a JSON object are null', () => {
    const bare = opened({ emailVerified: false, disabled: false, hasPassword: false, providers: [] })

    expect(bare.form).toMatchObject({ email: '', phoneNumber: '', displayName: '', photoUrl: '', claims: [] })
    expect(bare.base.claimsText).toBe('{}')

    const odd = opened({ ...SERVER, customAttributes: '[1,2]' })

    expect(odd.form.claims).toBeNull()
    expect(odd.base.claimsText).toBeNull()
  })
})

describe('userUpdateOf', () => {
  it('null without edits', () => {
    expect(updateOf((form) => form)).toBeNull()
  })

  it('sends only edited fields: trims spaces (except in the password) and writes the phone number without separators', () => {
    expect(updateOf((form) => ({ ...form, displayName: '  Bea ' }))).toEqual({ localId: 'uid-1', displayName: 'Bea' })
    expect(updateOf((form) => ({ ...form, phoneNumber: '+1 (555) 555-0199' }))).toEqual({
      localId: 'uid-1',
      phoneNumber: '+15555550199',
    })
    expect(updateOf((form) => ({ ...form, password: ' pass word ' }))).toEqual({
      localId: 'uid-1',
      password: ' pass word ',
    })
    expect(updateOf((form) => ({ ...form, disabled: true }))).toEqual({ localId: 'uid-1', disabled: true })
    expect(updateOf((form) => ({ ...form, displayName: ' Ada ' }))).toBeNull()
  })

  it('an emptied display name, photo or phone number is null (deleted)', () => {
    expect(updateOf((form) => ({ ...form, displayName: ' ', photoUrl: '', phoneNumber: '' }))).toEqual({
      localId: 'uid-1',
      phoneNumber: null,
      displayName: null,
      photoUrl: null,
    })
  })

  it('always sends emailVerified when the email changes, as the checkbox is', () => {
    expect(updateOf((form) => ({ ...form, email: 'b@example.com' }))).toEqual({
      localId: 'uid-1',
      email: 'b@example.com',
      emailVerified: true,
    })
    expect(updateOf((form) => ({ ...form, email: 'b@example.com', emailVerified: false }))).toEqual({
      localId: 'uid-1',
      email: 'b@example.com',
      emailVerified: false,
    })
    // The email is unchanged and only the checkbox was changed.
    expect(updateOf((form) => ({ ...form, emailVerified: false }))).toEqual({ localId: 'uid-1', emailVerified: false })
  })

  it('giving an email to a user without one sends that email and the checkbox', () => {
    const phoneOnly: AuthEditableUser = { emailVerified: false, disabled: false, hasPassword: false, providers: [] }

    expect(updateOf((form) => ({ ...form, email: 'new@example.com', emailVerified: true }), phoneOnly)).toEqual({
      localId: 'uid-1',
      email: 'new@example.com',
      emailVerified: true,
    })
    // Without an email the checkbox means nothing, so it is not sent.
    expect(updateOf((form) => ({ ...form, emailVerified: true }), phoneOnly)).toBeNull()
  })

  it('claims only when the text written from the rows differs from when it was opened; `{}` when all are deleted', () => {
    expect(
      updateOf((form) => ({
        ...form,
        claims: updateClaims(form.claims ?? [], form.claims?.[1]?.id ?? '', (node) => ({
          ...node,
          value: { kind: 'number', text: '3' },
        })),
      })),
    ).toEqual({ localId: 'uid-1', customAttributes: '{"role":"admin","tier":3}' })
    expect(
      updateOf((form) => ({ ...form, claims: (form.claims ?? []).map((node) => ({ ...node, deleted: true })) })),
    ).toEqual({ localId: 'uid-1', customAttributes: '{}' })
  })

  it('if the claims are not a JSON object, leaves them out and sends the other fields', () => {
    expect(
      updateOf((form) => ({ ...form, displayName: 'Bea' }), { ...SERVER, customAttributes: '"just text"' }),
    ).toEqual({ localId: 'uid-1', displayName: 'Bea' })
  })

  it('providers to unlink in the order of the server, one provider to link; an empty email is left out', () => {
    const link = { ...newProviderDraft(), providerId: ' apple.com ', rawId: ' ap-1 ', email: ' ' }

    expect(updateOf((form) => ({ ...form, unlinked: ['github.com', 'google.com'], link }))).toEqual({
      localId: 'uid-1',
      unlinkProviders: ['google.com', 'github.com'],
      linkProvider: { providerId: 'apple.com', rawId: 'ap-1' },
    })
    expect(updateOf((form) => ({ ...form, link: { ...link, email: 'x@icloud.com' } }))?.linkProvider).toEqual({
      providerId: 'apple.com',
      rawId: 'ap-1',
      email: 'x@icloud.com',
    })
  })
})

describe('when the server values break our rules: trims and checks only the fields the user edited (found in a review the same day)', () => {
  const ODD: AuthEditableUser = {
    ...SERVER,
    email: undefined,
    emailVerified: true,
    displayName: 'Bob ',
    photoUrl: 'gs://bucket/a.png',
  }

  it('nothing has changed right after opening: a name with spaces around it, a photo that is not http, verified without an email', () => {
    const { base, form } = opened(ODD)

    expect(userUpdateOf(form, base, 'uid-1')).toBeNull()
    expect(validateEditUser(form, base).fields).toEqual({})
    expect(updateOf((current) => ({ ...current, displayName: '  ' }), { ...ODD, displayName: '  ' })).toBeNull()
  })

  it('editing another field sends only that field: unedited fields are not trimmed, deleted or blocked', () => {
    expect(updateOf((form) => ({ ...form, disabled: true }), ODD)).toEqual({ localId: 'uid-1', disabled: true })
  })

  it('trims and checks edited fields: a name with only its spaces removed is sent, and an edited photo must be http(s)', () => {
    expect(updateOf((form) => ({ ...form, displayName: 'Bob' }), ODD)).toEqual({ localId: 'uid-1', displayName: 'Bob' })
    // Fields the user edited are trimmed: typing more spaces still sends the trimmed 'Bob'.
    expect(updateOf((form) => ({ ...form, displayName: 'Bob  ' }), ODD)).toEqual({
      localId: 'uid-1',
      displayName: 'Bob',
    })

    const { base, form } = opened(ODD)

    expect(validateEditUser({ ...form, photoUrl: 'gs://bucket/b.png' }, base).fields).toEqual({
      photoUrl: 'photo_invalid',
    })
    expect(userUpdateOf({ ...form, photoUrl: '' }, base, 'uid-1')).toEqual({ localId: 'uid-1', photoUrl: null })
  })

  it('leaves verified as is for a user without an email; giving an email sends it then', () => {
    expect(updateOf((form) => ({ ...form, displayName: 'Bea' }), ODD)).toEqual({
      localId: 'uid-1',
      displayName: 'Bea',
    })
    expect(updateOf((form) => ({ ...form, email: 'b@example.com', emailVerified: false }), ODD)).toEqual({
      localId: 'uid-1',
      email: 'b@example.com',
      emailVerified: false,
    })
  })
})

describe('validateEditUser', () => {
  function problemsOf(change: (form: EditUserForm) => EditUserForm, user: AuthEditableUser = SERVER) {
    const { base, form } = opened(user)

    return validateEditUser(change(form), base)
  }

  it('the server values as they are have no problems', () => {
    const problems = problemsOf((form) => form)

    expect(problems.fields).toEqual({})
    expect(problems.link).toBeNull()
    expect(hasEditUserProblems(problems)).toBe(false)
    expect(problems.claimsBytes).toBe(new TextEncoder().encode('{"role":"admin","tier":2}').length)
  })

  it('an existing email cannot be deleted; a user who had none can leave it empty', () => {
    expect(problemsOf((form) => ({ ...form, email: '  ' })).fields).toEqual({ email: 'email_required' })
    expect(
      problemsOf((form) => form, { emailVerified: false, disabled: false, hasPassword: false, providers: [] }).fields,
    ).toEqual({})
  })

  it('the field rules are the same as in advanced add user: email, password (needs an email), phone number, photo', () => {
    expect(problemsOf((form) => ({ ...form, email: 'nope' })).fields).toEqual({ email: 'email_invalid' })
    expect(problemsOf((form) => ({ ...form, password: '12345' })).fields).toEqual({ password: 'password_short' })
    expect(problemsOf((form) => ({ ...form, password: 'x'.repeat(4097) })).fields).toEqual({
      password: 'password_long',
    })
    expect(problemsOf((form) => ({ ...form, phoneNumber: '555-0100' })).fields).toEqual({
      phoneNumber: 'phone_invalid',
    })
    expect(problemsOf((form) => ({ ...form, photoUrl: 'ftp://x' })).fields).toEqual({ photoUrl: 'photo_invalid' })

    const phoneOnly: AuthEditableUser = {
      phoneNumber: '+15555550101',
      emailVerified: false,
      disabled: false,
      hasPassword: false,
      providers: [],
    }

    expect(problemsOf((form) => ({ ...form, password: 'secret22' }), phoneOnly).fields).toEqual({
      password: 'password_needs_email',
    })
    expect(problemsOf((form) => ({ ...form, password: 'secret22', email: 'p@example.com' }), phoneOnly).fields).toEqual(
      {},
    )
  })

  it('provider to link: empty ID, spaces, password/phone, already linked (also one set to be unlinked), empty user ID, email format', () => {
    const linkOf = (providerId: string, rawId = 'r', email = '') =>
      problemsOf((form) => ({
        ...form,
        unlinked: ['google.com'],
        link: { ...newProviderDraft(), providerId, rawId, email },
      })).link

    expect(linkOf('')).toEqual({ providerId: 'provider_empty' })
    expect(linkOf('a com')).toEqual({ providerId: 'provider_invalid' })
    expect(linkOf('phone')).toEqual({ providerId: 'provider_reserved' })
    expect(linkOf('github.com')).toEqual({ providerId: 'provider_linked' })
    expect(linkOf('google.com')).toEqual({ providerId: 'provider_linked' })
    expect(linkOf('apple.com', ' ')).toEqual({ rawId: 'raw_id_empty' })
    expect(linkOf('apple.com', 'r', 'nope')).toEqual({ email: 'email_invalid' })
    expect(linkOf('apple.com')).toBeNull()
  })

  it('problems in the claims and more than 1000 bytes block saving', () => {
    const named = problemsOf((form) => ({ ...form, claims: [...(form.claims ?? []), newClaimNode('string', 'sub')] }))

    expect(named.claims.size).toBe(1)
    expect(hasEditUserProblems(named)).toBe(true)

    const big = newClaimNode('string', 'big')
    const over = problemsOf((form) => ({
      ...form,
      claims: [...(form.claims ?? []), { ...big, value: { kind: 'string', text: 'x'.repeat(1000) } }],
    }))

    expect(over.claimsBytes).toBeGreaterThan(1000)
    expect(hasEditUserProblems(over)).toBe(true)
  })
})

describe('verifiedAfterEmailEdit', () => {
  it('going back to the email of the server restores the checkbox of the server; a changed email turns it off', () => {
    const { base } = opened()

    expect(verifiedAfterEmailEdit('b@example.com', base)).toBe(false)
    expect(verifiedAfterEmailEdit(' a@example.com ', base)).toBe(true)
  })
})

describe('editFingerprintOf', () => {
  it('claims that differ only in whitespace or escapes are the same; a difference in any single field is a difference', () => {
    const same = editFingerprintOf(SERVER)

    expect(editFingerprintOf({ ...SERVER, customAttributes: '{ "role" : "\\u0061dmin", "tier": 2 }' })).toBe(same)
    expect(editFingerprintOf({ ...SERVER, customAttributes: '{"role":"admin","tier":3}' })).not.toBe(same)
    expect(editFingerprintOf({ ...SERVER, disabled: true })).not.toBe(same)
    expect(editFingerprintOf({ ...SERVER, hasPassword: false })).not.toBe(same)
    expect(editFingerprintOf({ ...SERVER, providers: SERVER.providers.slice(1) })).not.toBe(same)
    expect(editFingerprintOf({ ...SERVER, customAttributes: '[1]' })).not.toBe(
      editFingerprintOf({ ...SERVER, customAttributes: '[2]' }),
    )
  })
})

describe('whoOf · editUserShapeOf', () => {
  it('the header is the email → phone number → display name', () => {
    expect(whoOf(SERVER)).toBe('a@example.com')
    expect(whoOf({ ...SERVER, email: undefined })).toBe('+15555550101')
    expect(whoOf({ ...SERVER, email: undefined, phoneNumber: undefined })).toBe('Ada')
    expect(whoOf({ emailVerified: false, disabled: false, hasPassword: false, providers: [] })).toBeNull()
  })

  it('the analytics shape is only which fields were changed and counts, no values', () => {
    const { base, form } = opened()
    const next = {
      ...form,
      email: 'secret-new@example.com',
      password: 'hunter2-secret',
      displayName: 'Secret Name',
      unlinked: ['google.com'],
      link: { ...newProviderDraft(), providerId: 'apple.com', rawId: 'secret-raw' },
    }
    const shape = editUserShapeOf(userUpdateOf(next, base, 'uid-1'), next)

    expect(shape).toEqual({
      changed_email: true,
      changed_email_verified: true,
      changed_password: true,
      changed_phone: false,
      changed_profile: true,
      changed_disabled: false,
      changed_claims: false,
      count_unlinked: 1,
      linked_provider: true,
      count_claims: 2,
    })
    expect(JSON.stringify(shape)).not.toMatch(/secret|apple|google|uid-1/)
  })
})
