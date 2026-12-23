import { describe, expect, it } from 'vitest'

import type { AuthImportField } from '../entrypoints/app.content/auth/import/columns'
import { RESERVED_CLAIMS, convertAuthUser } from '../entrypoints/app.content/auth/import/convert'
import { parseJsonExact } from '../entrypoints/app.content/firestore/value'

// **This is a regression test.** Values → `UserInfo` in the Authentication import
// (entrypoints/app.content/auth/import/convert.ts, 2026-10-12): a specification of new behavior. The rules of each
// field, one reason per wrong field without making half a user, what is dropped (password and phone providers, TOTP and
// email factors), the verified email of second factors, reserved claims and 1000 bytes, **no rawJSON left** (structured
// clone), and the anonymous and time zone notices.

function convert(values: Record<string, unknown>) {
  return convertAuthUser(new Map(Object.entries(values)) as Map<AuthImportField, unknown>)
}

function userOf(values: Record<string, unknown>) {
  const result = convert(values)

  if (!result.ok) {
    throw new Error(`not ok: ${JSON.stringify(result.problems)}`)
  }

  return result
}

function problemsOf(values: Record<string, unknown>) {
  const result = convert(values)

  if (result.ok) {
    throw new Error('expected problems')
  }

  return result.problems
}

describe('convertAuthUser: the rules of each field', () => {
  it('one user of our advanced file (JSON): renames fields, turns times into epoch millisecond strings, and the key order is the order in which background rebuilds it', () => {
    const { user, notes } = userOf({
      uid: 'u1',
      email: 'u1@x.test',
      emailVerified: true,
      displayName: 'Kim',
      phoneNumber: '+821012345678',
      photoURL: 'https://x.test/p.png',
      disabled: false,
      creationTime: '2026-08-24T04:16:09.000Z',
      lastSignInTime: 1788166800000,
      customClaims: { role: 'admin', tier: 2 },
      providerData: [
        { providerId: 'google.com', uid: 'g-1', email: 'u1@x.test', photoURL: 'https://x.test/g.png' },
        { providerId: 'password', uid: 'u1@x.test', email: 'u1@x.test' },
        { providerId: 'phone', uid: '+821012345678', phoneNumber: '+821012345678' },
      ],
      multiFactor: [
        {
          uid: 'f1',
          factorId: 'phone',
          displayName: 'Work',
          enrollmentTime: '2026-08-24T04:16:09.000Z',
          phoneNumber: '+15005550414',
        },
        { uid: 't1', factorId: 'totp', displayName: 'App' },
      ],
    })

    expect(user).toEqual({
      localId: 'u1',
      email: 'u1@x.test',
      emailVerified: true,
      displayName: 'Kim',
      photoUrl: 'https://x.test/p.png',
      phoneNumber: '+821012345678',
      disabled: false,
      customAttributes: '{"role":"admin","tier":2}',
      createdAt: '1787544969000',
      lastLoginAt: '1788166800000',
      providerUserInfo: [
        { providerId: 'google.com', rawId: 'g-1', email: 'u1@x.test', photoUrl: 'https://x.test/g.png' },
      ],
      mfaInfo: [
        {
          phoneInfo: '+15005550414',
          mfaEnrollmentId: 'f1',
          displayName: 'Work',
          enrolledAt: '2026-08-24T04:16:09.000Z',
        },
      ],
    })
    expect(Object.keys(user)).toEqual([
      'localId',
      'email',
      'emailVerified',
      'displayName',
      'photoUrl',
      'phoneNumber',
      'disabled',
      'customAttributes',
      'createdAt',
      'lastLoginAt',
      'providerUserInfo',
      'mfaInfo',
    ])
    expect(notes).toEqual({ droppedFactors: 1, anonymous: false, localTime: false })
  })

  it('CSV text: booleans ignore case, claims and providers are JSON text, and times can also be unixMillis digits', () => {
    const { user } = userOf({
      uid: '007',
      emailVerified: 'TRUE',
      disabled: 'false',
      creationTime: '1787544969000',
      customClaims: '{"role":"admin"}',
      providerData: '[{"providerId":"github.com","uid":"1234"}]',
    })

    expect(user).toEqual({
      localId: '007',
      emailVerified: true,
      disabled: false,
      customAttributes: '{"role":"admin"}',
      createdAt: '1787544969000',
      providerUserInfo: [{ providerId: 'github.com', rawId: '1234' }],
    })
  })

  it('reads spreadsheet times in the time zone of this browser and says so. Cuts nanoseconds at milliseconds', () => {
    const local = new Date(2026, 7, 24, 13, 16, 9)
    const { user, notes } = userOf({
      uid: 'u1',
      creationTime: '2026-08-24 13:16:09',
      lastSignInTime: '2026-08-24T04:16:09.123456789Z',
    })

    expect(user.createdAt).toBe(String(local.getTime()))
    expect(user.lastLoginAt).toBe(String(Date.parse('2026-08-24T04:16:09.123Z')))
    expect(notes.localTime).toBe(true)
  })

  it('a numeric UID in JSON becomes its text (the original text even above 2^53), and spaces around it are not removed', () => {
    expect(userOf({ uid: 42 }).user.localId).toBe('42')
    expect(userOf({ uid: parseJsonExact('12345678901234567890') }).user.localId).toBe('12345678901234567890')
    expect(userOf({ uid: ' a ' }).user.localId).toBe(' a ')
  })

  it('identifier: with @ it is an email, + and digits is a phone number, and anything else (the anonymous label) is nothing. If there is a column for the same field, that one wins', () => {
    expect(userOf({ uid: 'a', identifier: 'a@x.test' }).user).toEqual({ localId: 'a', email: 'a@x.test' })
    expect(userOf({ uid: 'b', identifier: '+15550001111' }).user).toEqual({ localId: 'b', phoneNumber: '+15550001111' })
    expect(userOf({ uid: 'c', identifier: '(익명)' }).user).toEqual({ localId: 'c' })
    expect(userOf({ uid: 'd', identifier: 'x@x.test', email: 'd@x.test' }).user.email).toBe('d@x.test')
  })

  it('anonymous: says so when there is no email, phone number or provider (does not block). A user who had only the password provider is not anonymous either if there is an email', () => {
    expect(userOf({ uid: 'a' }).notes.anonymous).toBe(true)
    expect(
      userOf({ uid: 'b', email: 'b@x.test', providerData: [{ providerId: 'password', uid: 'b@x.test' }] }).notes
        .anonymous,
    ).toBe(false)
    expect(userOf({ uid: 'c', providerData: [{ providerId: 'google.com', uid: 'g' }] }).notes.anonymous).toBe(false)
  })

  it('does not send claims that are an empty object', () => {
    expect(userOf({ uid: 'a', customClaims: {} }).user).toEqual({ localId: 'a' })
  })
})

describe('convertAuthUser: reasons for not sending', () => {
  it('the UID is missing, over 128 characters or not text', () => {
    expect(problemsOf({ email: 'a@x.test' })).toEqual([{ code: 'uid_missing', field: 'uid' }])
    expect(problemsOf({ uid: 'x'.repeat(129) })).toEqual([{ code: 'uid_invalid', field: 'uid' }])
    expect(problemsOf({ uid: true })).toEqual([{ code: 'uid_invalid', field: 'uid' }])
    expect(userOf({ uid: 'x'.repeat(128) }).user.localId).toHaveLength(128)
  })

  it.each([
    ['email', 'not-an-email'],
    ['email', 'a b@x.test'],
    ['email', `${'a'.repeat(250)}@x.test`],
    ['emailVerified', 'yes'],
    ['disabled', 1],
    ['phoneNumber', '010-1234-5678'],
    ['phoneNumber', '+82 10 1234 5678'],
    ['phoneNumber', `+${'1'.repeat(16)}`],
    ['photoURL', 'ftp://x.test/p.png'],
    ['photoURL', 'not a url'],
    ['displayName', { a: 1 }],
    ['creationTime', 'Aug 24, 2026'],
    ['creationTime', '1969-12-31T23:59:59Z'],
    ['lastSignInTime', true],
    ['customClaims', '[1,2]'],
    ['customClaims', 'null'],
    ['customClaims', 'not json'],
    ['providerData', '{"providerId":"google.com"}'],
    ['providerData', [{ providerId: 'google.com' }]],
    ['providerData', [{ uid: 'g' }]],
    ['providerData', Array.from({ length: 51 }, (_, index) => ({ providerId: 'google.com', uid: `g${index}` }))],
    ['multiFactor', [{ factorId: 'phone', uid: 'f' }]],
    ['multiFactor', [{ factorId: 'phone', phoneNumber: '+1', enrollmentTime: 'yesterday' }]],
    ['identifier', 'not@an email'],
  ])('%s = %j is value_invalid and that user is not sent', (field, value) => {
    expect(problemsOf({ uid: 'u1', [field]: value })).toEqual([{ code: 'value_invalid', field }])
  })

  it('rejects 6 second factors: up to 5', () => {
    const factor = (index: number) => ({ factorId: 'phone', uid: `f${index}`, phoneNumber: `+1555000000${index}` })
    const base = { uid: 'u1', email: 'u1@x.test', emailVerified: true }

    expect(userOf({ ...base, multiFactor: [0, 1, 2, 3, 4].map(factor) }).user.mfaInfo).toHaveLength(5)
    expect(problemsOf({ ...base, multiFactor: [0, 1, 2, 3, 4, 5].map(factor) })).toEqual([
      { code: 'value_invalid', field: 'multiFactor' },
    ])
  })

  it('does not send a user who keeps a phone second factor but has no email or an unverified one; with only TOTP, drops it and sends the user', () => {
    const phone = [{ factorId: 'phone', phoneNumber: '+15005550414' }]

    expect(problemsOf({ uid: 'u1', multiFactor: phone })).toEqual([
      { code: 'mfa_needs_verified_email', field: 'multiFactor' },
    ])
    expect(problemsOf({ uid: 'u1', email: 'u1@x.test', emailVerified: 'false', multiFactor: phone })).toEqual([
      { code: 'mfa_needs_verified_email', field: 'multiFactor' },
    ])
    expect(userOf({ uid: 'u1', multiFactor: [{ factorId: 'totp', uid: 't' }] })).toMatchObject({
      user: { localId: 'u1' },
      notes: { droppedFactors: 1 },
    })
    // The firebase-tools shape (phoneInfo without factorId) is a phone factor too.
    expect(
      userOf({
        uid: 'u1',
        email: 'u1@x.test',
        emailVerified: true,
        multiFactor: [{ phoneInfo: '+1', mfaEnrollmentId: 'e' }],
      }).user.mfaInfo,
    ).toEqual([{ phoneInfo: '+1', mfaEnrollmentId: 'e' }])
  })

  it('rejects the 16 reserved claims and carries the name', () => {
    expect(RESERVED_CLAIMS.size).toBe(16)

    for (const claim of RESERVED_CLAIMS) {
      expect(problemsOf({ uid: 'u1', customClaims: { [claim]: 1 } })).toEqual([
        { code: 'claims_reserved', field: 'customClaims', claim },
      ])
    }
  })

  it('claims up to 1000 bytes of UTF-8: measured in bytes, not characters', () => {
    // The 8 bytes of the shell of `{"a":"…"}` + the value.
    expect(userOf({ uid: 'u1', customClaims: { a: 'x'.repeat(992) } }).user.customAttributes).toHaveLength(1000)
    expect(problemsOf({ uid: 'u1', customClaims: { a: 'x'.repeat(993) } })).toEqual([
      { code: 'claims_too_large', field: 'customClaims' },
    ])
    // A Hangul character is 3 bytes, so it goes over even when it is under 1000 in characters.
    expect(problemsOf({ uid: 'u1', customClaims: { a: '가'.repeat(331) } })).toEqual([
      { code: 'claims_too_large', field: 'customClaims' },
    ])
  })

  it('one reason per wrong field: does not make half a user', () => {
    expect(problemsOf({ uid: 'u1', email: 'bad', phoneNumber: 'bad', disabled: 'maybe' })).toEqual([
      { code: 'value_invalid', field: 'email' },
      { code: 'value_invalid', field: 'phoneNumber' },
      { code: 'value_invalid', field: 'disabled' },
    ])
  })
})

describe('no rawJSON is left in the value to send: runtime.sendMessage is a structured clone', () => {
  it('claims with an integer above 2^53 become JSON text too, and the whole user goes through structuredClone', () => {
    const claims = parseJsonExact('{"big":12345678901234567890,"nested":{"n":98765432109876543210}}')
    const { user } = userOf({ uid: 'u1', customClaims: claims })

    expect(user.customAttributes).toBe('{"big":12345678901234567890,"nested":{"n":98765432109876543210}}')
    expect(() => structuredClone(user)).not.toThrow()
  })

  it('a large integer in the claims text of a CSV stays as its text too', () => {
    const { user } = userOf({ uid: 'u1', customClaims: '{"big":12345678901234567890}' })

    expect(user.customAttributes).toBe('{"big":12345678901234567890}')
    expect(() => structuredClone(user)).not.toThrow()
  })
})
