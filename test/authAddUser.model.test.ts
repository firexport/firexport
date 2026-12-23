import { describe, expect, it } from 'vitest'
import {
  EMPTY_ADD_USER_FORM,
  addUserShapeOf,
  generateUid,
  hasAddUserProblems,
  isAnonymousDraft,
  newProviderDraft,
  newUserRequestOf,
  rejectedKindOf,
  validateAddUser,
} from '../entrypoints/app.content/auth/addUser/model'
import type { AddUserForm } from '../entrypoints/app.content/auth/addUser/model'
import { newClaimNode } from '../entrypoints/app.content/auth/claims/model'
import type { ClaimNode } from '../entrypoints/app.content/auth/claims/model'

// **This is a regression test.** The form model of advanced add user (auth/addUser/model.ts, 2026-10-26): a
// specification of new behavior. The rules of the fields (an empty UID is generated and spaces around it are refused;
// spaces around the email, name and photo are removed; the password is not trimmed and must have 6~4096 characters and
// an email; the phone number is E.164 with the separators removed; for providers, `password`, `phone` and the same one
// twice are refused; claims get the same check as in the "Edit user" dialog), the shape of the request (no empty fields
// or false checkboxes, in the key order of background), and the shape sent to analytics (no values).

function form(overrides: Partial<AddUserForm> = {}): AddUserForm {
  return { ...EMPTY_ADD_USER_FORM, ...overrides }
}

function claim(name: string, text: string): ClaimNode {
  return { ...newClaimNode('string', name), value: { kind: 'string', text } }
}

describe('validateAddUser', () => {
  it('an empty form has no problems: every field is optional (it becomes an anonymous user)', () => {
    const problems = validateAddUser(form())

    expect(hasAddUserProblems(problems)).toBe(false)
    expect(isAnonymousDraft(form())).toBe(true)
  })

  it.each([
    ['spaces around the UID', { uid: ' u1' }, 'uid', 'uid_spaces'],
    ['UID of 129 characters', { uid: 'u'.repeat(129) }, 'uid', 'uid_too_long'],
    ['email format', { email: 'not-an-email' }, 'email', 'email_invalid'],
    ['password of 5 characters', { email: 'a@example.com', password: '12345' }, 'password', 'password_short'],
    [
      'password of 4097 characters',
      { email: 'a@example.com', password: 'x'.repeat(4097) },
      'password',
      'password_long',
    ],
    ['password without an email', { password: 'secret-123' }, 'password', 'password_needs_email'],
    ['phone number without a country code', { phoneNumber: '010-1234-5678' }, 'phoneNumber', 'phone_invalid'],
    ['photo is not http(s)', { photoUrl: 'ftp://example.com/a.png' }, 'photoUrl', 'photo_invalid'],
  ] as const)('%s', (_label, overrides, field, problem) => {
    const problems = validateAddUser(form(overrides))

    expect(problems.fields).toEqual({ [field]: problem })
    expect(hasAddUserProblems(problems)).toBe(true)
  })

  it('a UID of 128 characters, an email with spaces around it, a phone number with separators and spaces in a password are fine', () => {
    const problems = validateAddUser(
      form({
        uid: 'u'.repeat(128),
        email: '  a@example.com ',
        password: ' with spaces ',
        phoneNumber: '+82 10-1234-5678',
        photoUrl: ' https://example.com/a.png ',
      }),
    )

    expect(problems.fields).toEqual({})
  })

  it('provider rows: empty ID, spaces, ones Firebase decides, the same one twice, empty user ID, invalid email', () => {
    const drafts = [
      { ...newProviderDraft(), providerId: '', rawId: '1' },
      { ...newProviderDraft(), providerId: 'google .com', rawId: '1' },
      { ...newProviderDraft(), providerId: 'password', rawId: '1' },
      { ...newProviderDraft(), providerId: 'github.com', rawId: '1' },
      { ...newProviderDraft(), providerId: 'github.com', rawId: ' ', email: 'nope' },
    ]
    const problems = validateAddUser(form({ providers: drafts }))

    expect(drafts.map((draft) => problems.providers.get(draft.id) ?? null)).toEqual([
      { providerId: 'provider_empty' },
      { providerId: 'provider_invalid' },
      { providerId: 'provider_reserved' },
      null,
      { providerId: 'provider_duplicate', rawId: 'raw_id_empty', email: 'email_invalid' },
    ])
  })

  it('claims: reserved names and more than 1000 bytes', () => {
    const reserved = validateAddUser(form({ claims: [claim('sub', 'x')] }))

    expect([...reserved.claims.values()]).toEqual([{ name: 'name_reserved' }])
    expect(hasAddUserProblems(reserved)).toBe(true)

    const large = validateAddUser(form({ claims: [claim('a', 'x'.repeat(1000))] }))

    expect(large.claims.size).toBe(0)
    expect(large.claimsBytes).toBeGreaterThan(1000)
    expect(hasAddUserProblems(large)).toBe(true)
  })
})

describe('newUserRequestOf', () => {
  it('only filled fields, in the key order of background: trims spaces and removes separators from the phone number; the password goes separately, as is', () => {
    const request = newUserRequestOf(
      form({
        uid: 'typed-uid',
        email: ' a@example.com ',
        password: ' secret-123 ',
        emailVerified: true,
        phoneNumber: '+82 10-1234-5678',
        displayName: ' Ada ',
        photoUrl: 'https://example.com/a.png',
        disabled: true,
        claims: [claim('role', 'admin')],
        providers: [{ ...newProviderDraft(), providerId: ' google.com ', rawId: ' 1234 ', email: ' g@example.com ' }],
      }),
      'typed-uid',
    )

    expect(request).toEqual({
      user: {
        localId: 'typed-uid',
        email: 'a@example.com',
        emailVerified: true,
        displayName: 'Ada',
        photoUrl: 'https://example.com/a.png',
        phoneNumber: '+821012345678',
        disabled: true,
        customAttributes: '{"role":"admin"}',
        providerUserInfo: [{ providerId: 'google.com', rawId: '1234', email: 'g@example.com' }],
      },
      password: ' secret-123 ',
    })
    expect(Object.keys(request.user)).toEqual([
      'localId',
      'email',
      'emailVerified',
      'displayName',
      'photoUrl',
      'phoneNumber',
      'disabled',
      'customAttributes',
      'providerUserInfo',
    ])
  })

  it('leaves out empty fields, false checkboxes and a verified checkbox without an email; without a password there is no password key either', () => {
    expect(newUserRequestOf(form({ emailVerified: true, displayName: '   ' }), 'generated')).toEqual({
      user: { localId: 'generated' },
    })
  })
})

describe('generateUid', () => {
  it('28 alphanumeric characters, from real random numbers', () => {
    const uid = generateUid()

    expect(uid).toMatch(/^[A-Za-z0-9]{28}$/)
    expect(generateUid()).not.toBe(uid)
  })

  it('discards the tail that is not a multiple of 62 (248~255) to pick evenly', () => {
    let call = 0
    // The first batch is all bytes to discard, the next is 0..27.
    const uid = generateUid((bytes) => {
      call += 1
      bytes.set(call === 1 ? new Array(bytes.length).fill(250) : bytes.map((_, index) => index))
      return bytes
    })

    expect(call).toBe(2)
    expect(uid).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZab')
  })
})

describe('addUserShapeOf', () => {
  it('only which fields were used, no values', () => {
    const shape = addUserShapeOf(
      form({
        uid: 'secret-uid',
        email: 'a@example.com',
        password: 'secret-123',
        phoneNumber: '+15555550100',
        claims: [claim('role', 'admin')],
        providers: [{ ...newProviderDraft(), providerId: 'google.com', rawId: '1234' }],
      }),
    )

    expect(shape).toEqual({
      with_uid: true,
      with_email: true,
      with_password: true,
      email_verified: false,
      with_phone: true,
      with_profile: false,
      disabled: false,
      count_claims: 1,
      count_providers: 1,
    })
    expect(JSON.stringify(shape)).not.toMatch(/secret|example|5555|admin|google|1234/)
  })
})

describe('rejectedKindOf', () => {
  it.each([
    ['localId belongs to an existing account - can not overwrite.', 'uid'],
    ['email exists in other account in database', 'email'],
    ['raw id exists in other account in database', 'provider'],
    ['phone number format is invalid', 'other'],
  ] as const)('%s → %s', (message, kind) => {
    expect(rejectedKindOf(message)).toBe(kind)
  })
})
