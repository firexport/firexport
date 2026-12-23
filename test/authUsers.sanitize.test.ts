import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  AUTH_USERS_PER_MESSAGE_LIMIT,
  readAuthLookupRecords,
  readAuthUserRecord,
  readAuthUserRecords,
} from '../utils/authUsers'

// **regression test.** The allowlist (utils/authUsers.ts) that copies user records from the console's `accounts:query`
// response for the Export of Authentication > Users (2026-09-29). It does not freeze the current behavior; it asserts
// that **the copied fields are exactly the allowed ones and nothing else**.
//
// This function runs twice: before the interceptor on the page side puts the records on the bridge (a `'*'`
// postMessage), and after the content script receives them. Every message listener in the same window (including the
// content scripts of other extensions) receives the messages on the bridge, so if one field outside the allowlist
// leaks, that field lands in someone else's hands. So the tests here pin the whole key set of every level (user,
// provider, second factor) with `toStrictEqual`, and check that the values of the planted forbidden fields
// (`passwordHash`, `salt`, `rawPassword` …) appear nowhere in the JSON of the result.
//
// The last describe (`'the real wire format'`) runs the original response captured on 2026-09-29 in `firexport-test`
// (Korean console, seeded users): test/fixtures/auth-users/accounts-query-offset50.response.json.
//
// 2026-09-30: `passwordUpdatedAt` (when the password was changed, a number in the response) and `expireTime` (when an
// anonymous account is deleted) are now **copied** (the user details card and the `passwordUpdatedTime` and
// `expirationTime` columns of the advanced file use them). The version before that planted both as forbidden fields and
// pinned "not copied", so this expectation was changed on purpose. The tests still check that the other forbidden
// fields (`passwordHash`, `salt`, `rawPassword`, `federatedId`, `screenName`, `tenantId`, unknown fields) are dropped.
//
// Not proved here: **whether the console keeps calling in this shape**, and whether the `passwordHash` of a user with a
// password really is a placeholder (this capture has no `passwordHash`). That `passwordUpdatedAt` arrives as a number
// is not in this capture either (it was planted by hand; the measurement is in the comments of utils/authUsers.ts). All
// of that is Google's contract.

const STRING_LIMIT = 65_536

/**
 * Looked up from the working directory, the same as in the other tests, even though this one does not run in happy-dom.
 */
function fixture(): { recordsCount: string; userInfo: Record<string, unknown>[] } {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), 'test/fixtures/auth-users/accounts-query-offset50.response.json'), 'utf8'),
  )
}

/** One user with every allowed field filled in. */
function fullUser(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    localId: 'u1',
    email: 'u1@example.invalid',
    displayName: 'User 1',
    photoUrl: 'https://example.invalid/u1.png',
    phoneNumber: '+15005550001',
    customAttributes: '{"role":"admin"}',
    lastRefreshAt: '2026-09-29T01:02:03.456Z',
    createdAt: '1787544969000',
    lastLoginAt: '1788166800000',
    validSince: '1790666620',
    passwordUpdatedAt: 1788166800123,
    expireTime: '2026-10-29T07:23:40.089Z',
    emailVerified: true,
    disabled: false,
    providerUserInfo: [
      {
        providerId: 'google.com',
        rawId: 'g-raw',
        email: 'u1@example.invalid',
        displayName: 'Google user',
        photoUrl: 'https://example.invalid/g.png',
        phoneNumber: '+15005550002',
      },
    ],
    mfaInfo: [
      {
        mfaEnrollmentId: 'f1',
        displayName: 'Work phone',
        enrolledAt: '2026-08-24T04:16:09Z',
        phoneInfo: '+15005550003',
      },
    ],
    ...over,
  }
}

const FULL_RECORD = {
  localId: 'u1',
  email: 'u1@example.invalid',
  displayName: 'User 1',
  photoUrl: 'https://example.invalid/u1.png',
  phoneNumber: '+15005550001',
  customAttributes: '{"role":"admin"}',
  lastRefreshAt: '2026-09-29T01:02:03.456Z',
  createdAt: '1787544969000',
  lastLoginAt: '1788166800000',
  validSince: '1790666620',
  // Copied since 2026-09-30: passwordUpdatedAt arrives as a number and becomes a string.
  passwordUpdatedAt: '1788166800123',
  expireTime: '2026-10-29T07:23:40.089Z',
  emailVerified: true,
  disabled: false,
  providerUserInfo: [
    {
      providerId: 'google.com',
      rawId: 'g-raw',
      email: 'u1@example.invalid',
      displayName: 'Google user',
      photoUrl: 'https://example.invalid/g.png',
      phoneNumber: '+15005550002',
    },
  ],
  mfaInfo: [
    {
      mfaEnrollmentId: 'f1',
      displayName: 'Work phone',
      enrolledAt: '2026-08-24T04:16:09Z',
      phoneInfo: '+15005550003',
    },
  ],
}

describe('readAuthUserRecord: copies only the allowed fields', () => {
  it('a user with every allowed field keeps exactly those fields: the key sets match at every level', () => {
    expect(readAuthUserRecord(fullUser())).toStrictEqual(FULL_RECORD)
  })

  it('a user with only localId gives only localId: missing fields are not created as undefined', () => {
    const record = readAuthUserRecord({ localId: 'only' })

    expect(record).toStrictEqual({ localId: 'only' })
    expect(Object.keys(record ?? {})).toEqual(['localId'])
  })

  // Changed on purpose on 2026-09-30: `passwordUpdatedAt` and `expireTime` were in this list, but they are allowed
  // fields now, so they were taken out (fullUser fills them in and FULL_RECORD has them). The assertion that their
  // value (`1788166800123`) is not in the result was taken out too, because that value is now copied.
  it('planted forbidden fields and unknown fields are absent at every level: their values appear nowhere in the JSON of the result', () => {
    const raw = fullUser({
      passwordHash: 'SECRET-passwordHash',
      salt: 'SECRET-salt',
      rawPassword: 'SECRET-rawPassword',
      tenantId: 'SECRET-tenantId',
      screenName: 'SECRET-user-screenName',
      federatedId: 'SECRET-user-federatedId',
      unknownFutureField: 'SECRET-unknown',
      initialEmail: 'SECRET-initialEmail',
      providerUserInfo: [
        {
          providerId: 'github.com',
          rawId: 'gh-raw',
          federatedId: 'SECRET-federatedId',
          screenName: 'SECRET-screenName',
          accessToken: 'SECRET-accessToken',
          unknownFutureField: 'SECRET-provider-unknown',
        },
      ],
      mfaInfo: [
        {
          mfaEnrollmentId: 'f-phone',
          phoneInfo: '+1500****0003',
          unobfuscatedPhoneInfo: 'SECRET-unobfuscatedPhoneInfo',
        },
        {
          mfaEnrollmentId: 'f-totp',
          totpInfo: { sharedSecretKey: 'SECRET-sharedSecretKey', otherInside: 'SECRET-totp-other' },
        },
        {
          mfaEnrollmentId: 'f-email',
          emailInfo: { emailAddress: 'mfa@example.invalid', secret: 'SECRET-emailInfo-other' },
          unknownFutureField: 'SECRET-mfa-unknown',
        },
      ],
    })

    const record = readAuthUserRecord(raw)

    expect(JSON.stringify(record)).not.toContain('SECRET')
    for (const name of [
      'passwordHash',
      'salt',
      'rawPassword',
      'tenantId',
      'screenName',
      'federatedId',
      'initialEmail',
    ]) {
      expect(JSON.stringify(record)).not.toContain(name)
    }
    expect(record).toStrictEqual({
      ...FULL_RECORD,
      providerUserInfo: [{ providerId: 'github.com', rawId: 'gh-raw' }],
      mfaInfo: [
        { mfaEnrollmentId: 'f-phone', phoneInfo: '+1500****0003' },
        { mfaEnrollmentId: 'f-totp', totp: true },
        { mfaEnrollmentId: 'f-email', emailAddress: 'mfa@example.invalid' },
      ],
    })
  })

  it('does not copy `__proto__` and `constructor` fields that arrive as JSON, and the prototype of the result is unchanged', () => {
    const raw = JSON.parse(
      '{"localId":"u1","__proto__":{"email":"SECRET-proto","disabled":true},"constructor":"SECRET-ctor","prototype":"SECRET-p"}',
    )

    const record = readAuthUserRecord(raw)

    expect(record).toStrictEqual({ localId: 'u1' })
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype)
    expect(JSON.stringify(record)).not.toContain('SECRET')
    expect(({} as Record<string, unknown>).email).toBeUndefined()
  })

  it('copies a localId of `__proto__` as is: a user UID is user data', () => {
    expect(readAuthUserRecord({ localId: '__proto__', email: 'a@example.invalid' })).toStrictEqual({
      localId: '__proto__',
      email: 'a@example.invalid',
    })
  })
})

describe('readAuthUserRecord: what is not accepted as a user', () => {
  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'u1'],
    ['a number', 1],
    ['an array', [{ localId: 'u1' }]],
    ['a missing localId', { email: 'a@example.invalid' }],
    ['an empty localId', { localId: '' }],
    ['a numeric localId', { localId: 1 }],
    ['a null localId', { localId: null }],
    ['an array localId', { localId: ['u1'] }],
    ['a localId over the character limit', { localId: 'x'.repeat(STRING_LIMIT + 1) }],
  ])('returns null for %s', (_label, raw) => {
    expect(readAuthUserRecord(raw)).toBeNull()
  })
})

describe('readAuthUserRecord: drops only the field whose type is wrong', () => {
  it.each<[string, unknown]>([
    ['email', 1],
    ['email', null],
    ['email', { value: 'a@example.invalid' }],
    ['displayName', true],
    ['photoUrl', ['https://example.invalid/p.png']],
    ['phoneNumber', 15005550001],
    ['customAttributes', { role: 'admin' }],
    ['lastRefreshAt', 1788166800000],
    ['emailVerified', 'true'],
    ['emailVerified', 1],
    ['disabled', 'false'],
    ['disabled', 0],
    ['disabled', null],
    ['createdAt', true],
    ['lastLoginAt', { seconds: 1 }],
    ['validSince', null],
    ['passwordUpdatedAt', true],
    ['passwordUpdatedAt', { seconds: 1 }],
    ['passwordUpdatedAt', null],
    ['expireTime', 1793172220089],
    ['expireTime', null],
    ['expireTime', { seconds: 1 }],
    ['providerUserInfo', 'google.com'],
    ['providerUserInfo', { providerId: 'google.com' }],
    ['providerUserInfo', null],
    ['mfaInfo', 'f1'],
    ['mfaInfo', { mfaEnrollmentId: 'f1' }],
    ['mfaInfo', null],
  ])('%s of %j: that field is absent and the rest survives', (key, value) => {
    const expected: Record<string, unknown> = { ...FULL_RECORD }
    delete expected[key]

    expect(readAuthUserRecord(fullUser({ [key]: value }))).toStrictEqual(expected)
  })

  it('the time fields (createdAt, lastLoginAt, validSince) also accept a finite number and turn it into a string', () => {
    expect(
      readAuthUserRecord({ localId: 'u1', createdAt: 1787544969000, lastLoginAt: 0, validSince: 1790666620.5 }),
    ).toStrictEqual({ localId: 'u1', createdAt: '1787544969000', lastLoginAt: '0', validSince: '1790666620.5' })
  })

  it.each<[string, unknown]>([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['bigint', 1787544969000n],
  ])('drops %s in a time field', (_label, value) => {
    expect(
      readAuthUserRecord({
        localId: 'u1',
        createdAt: value,
        lastLoginAt: value,
        validSince: value,
        passwordUpdatedAt: value,
      }),
    ).toStrictEqual({ localId: 'u1' })
  })

  // Changed on purpose on 2026-09-30: the time fields that accept a number went from three to four (passwordUpdatedAt).
  // The RFC 3339 string fields (lastRefreshAt, expireTime) still do not accept a number.
  it('drops a numeric lastRefreshAt or expireTime instead of turning it into a string: only the four epoch time fields accept a number', () => {
    expect(readAuthUserRecord({ localId: 'u1', lastRefreshAt: 1788166800000 })).toStrictEqual({ localId: 'u1' })
    expect(readAuthUserRecord({ localId: 'u1', expireTime: 1793172220089 })).toStrictEqual({ localId: 'u1' })
  })

  it('passwordUpdatedAt: a number (the measured shape) becomes a string, and a string is copied as is', () => {
    expect(readAuthUserRecord({ localId: 'u1', passwordUpdatedAt: 1788166800123 })).toStrictEqual({
      localId: 'u1',
      passwordUpdatedAt: '1788166800123',
    })
    expect(readAuthUserRecord({ localId: 'u1', passwordUpdatedAt: '1788166800123' })).toStrictEqual({
      localId: 'u1',
      passwordUpdatedAt: '1788166800123',
    })
  })

  it('copies expireTime as the same string: not even an unreadable one is filtered here (converting it is the job of the receiving side)', () => {
    expect(readAuthUserRecord({ localId: 'u1', expireTime: '2026-10-29T07:23:40.089Z' })).toStrictEqual({
      localId: 'u1',
      expireTime: '2026-10-29T07:23:40.089Z',
    })
    expect(readAuthUserRecord({ localId: 'u1', expireTime: 'soon' })).toStrictEqual({
      localId: 'u1',
      expireTime: 'soon',
    })
  })

  it('copies an empty array as an empty array', () => {
    expect(readAuthUserRecord({ localId: 'u1', providerUserInfo: [], mfaInfo: [] })).toStrictEqual({
      localId: 'u1',
      providerUserInfo: [],
      mfaInfo: [],
    })
  })
})

describe('providers (providerUserInfo[])', () => {
  it('drops an entry whose providerId is missing, empty or not a string: its siblings survive', () => {
    const record = readAuthUserRecord({
      localId: 'u1',
      providerUserInfo: [
        null,
        'google.com',
        ['google.com'],
        42,
        { rawId: 'no-provider-id', email: 'a@example.invalid' },
        { providerId: '' },
        { providerId: 7 },
        { providerId: null },
        { providerId: 'x'.repeat(STRING_LIMIT + 1) },
        { providerId: 'password', email: 'a@example.invalid' },
      ],
    })

    expect(record).toStrictEqual({
      localId: 'u1',
      providerUserInfo: [{ providerId: 'password', email: 'a@example.invalid' }],
    })
  })

  it('drops only the field whose type is wrong', () => {
    const record = readAuthUserRecord({
      localId: 'u1',
      providerUserInfo: [
        {
          providerId: 'phone',
          rawId: 15005550001,
          phoneNumber: '+15005550001',
          email: null,
          displayName: {},
          photoUrl: [],
        },
      ],
    })

    expect(record).toStrictEqual({
      localId: 'u1',
      providerUserInfo: [{ providerId: 'phone', phoneNumber: '+15005550001' }],
    })
  })
})

describe('second factors (mfaInfo[])', () => {
  it('for TOTP, copies only that it exists: totp is true even when totpInfo is an empty object', () => {
    expect(readAuthUserRecord({ localId: 'u1', mfaInfo: [{ totpInfo: {} }] })).toStrictEqual({
      localId: 'u1',
      mfaInfo: [{ totp: true }],
    })
  })

  it('for email verification, copies only emailInfo.emailAddress, as emailAddress', () => {
    expect(
      readAuthUserRecord({ localId: 'u1', mfaInfo: [{ emailInfo: { emailAddress: 'mfa@example.invalid' } }] }),
    ).toStrictEqual({ localId: 'u1', mfaInfo: [{ emailAddress: 'mfa@example.invalid' }] })
  })

  it('drops an entry left with no field to copy: its siblings survive', () => {
    const record = readAuthUserRecord({
      localId: 'u1',
      mfaInfo: [
        null,
        'f1',
        ['f1'],
        {},
        { unobfuscatedPhoneInfo: '+15005550003' },
        { totpInfo: null },
        { totpInfo: [] },
        { totpInfo: 'SECRET' },
        { emailInfo: 'mfa@example.invalid' },
        { emailInfo: { emailAddress: 1 } },
        { emailInfo: {} },
        { mfaEnrollmentId: 1, displayName: null, enrolledAt: 1788166800000, phoneInfo: {} },
        { unknownFutureField: 'x' },
        { mfaEnrollmentId: 'kept' },
      ],
    })

    expect(record).toStrictEqual({ localId: 'u1', mfaInfo: [{ mfaEnrollmentId: 'kept' }] })
  })

  it('drops only the field whose type is wrong', () => {
    expect(
      readAuthUserRecord({
        localId: 'u1',
        mfaInfo: [{ mfaEnrollmentId: 'f1', displayName: 3, enrolledAt: null, phoneInfo: '+15005550003', totpInfo: [] }],
      }),
    ).toStrictEqual({ localId: 'u1', mfaInfo: [{ mfaEnrollmentId: 'f1', phoneInfo: '+15005550003' }] })
  })
})

describe('size limits', () => {
  // 2026-09-29 code review: the first version limited only the single field, so the total multiplied by the number of
  // fields × the length of the lists (tens of millions of characters for one user). Now the **sum** of the characters
  // copied for one user is limited, and a user over the limit is dropped (not truncated). A single field longer than
  // that sum is dropped before it gets in.
  it('a string field longer than the limit is dropped whole, not truncated', () => {
    const over = 'b'.repeat(STRING_LIMIT + 1)

    expect(readAuthUserRecord({ localId: 'u1', displayName: 'ok', email: over, createdAt: over })).toStrictEqual({
      localId: 'u1',
      displayName: 'ok',
    })
  })

  it('drops the whole user when the characters copied for one user add up to more than 65,536', () => {
    const half = 'a'.repeat(STRING_LIMIT / 2)

    // localId 2 + 32,768 + 32,766 = 65,536: up to the limit it still fits.
    expect(
      readAuthUserRecord({ localId: 'u1', displayName: half, email: 'e'.repeat(STRING_LIMIT / 2 - 2) }),
    ).not.toBeNull()
    // One character over the limit, and the user is dropped.
    expect(readAuthUserRecord({ localId: 'u1', displayName: half, email: 'e'.repeat(STRING_LIMIT / 2 - 1) })).toBeNull()
    // Each field is short, but the user is dropped when the sum spread over the lists goes over the limit.
    expect(
      readAuthUserRecord({
        localId: 'u1',
        providerUserInfo: Array.from({ length: 50 }, () => ({ providerId: 'p', rawId: 'r'.repeat(2_000) })),
      }),
    ).toBeNull()
  })

  it('the string fields inside providers and second factors have the same limit', () => {
    const over = 'c'.repeat(STRING_LIMIT + 1)

    expect(
      readAuthUserRecord({
        localId: 'u1',
        providerUserInfo: [{ providerId: 'google.com', rawId: over, email: 'a@example.invalid' }],
        mfaInfo: [
          { mfaEnrollmentId: over, phoneInfo: '+15005550003' },
          { mfaEnrollmentId: over },
          { emailInfo: { emailAddress: over } },
        ],
      }),
    ).toStrictEqual({
      localId: 'u1',
      providerUserInfo: [{ providerId: 'google.com', email: 'a@example.invalid' }],
      mfaInfo: [{ phoneInfo: '+15005550003' }],
    })
  })

  it('keeps only the first 50 providers of a user', () => {
    const providers = Array.from({ length: 60 }, (_, i) => ({ providerId: `p${i}` }))

    const record = readAuthUserRecord({ localId: 'u1', providerUserInfo: providers })

    expect(record?.providerUserInfo).toHaveLength(50)
    expect(record?.providerUserInfo?.[0]).toStrictEqual({ providerId: 'p0' })
    expect(record?.providerUserInfo?.[49]).toStrictEqual({ providerId: 'p49' })
  })

  it('keeps only the first 50 second factors of a user', () => {
    const factors = Array.from({ length: 60 }, (_, i) => ({ mfaEnrollmentId: `f${i}` }))

    const record = readAuthUserRecord({ localId: 'u1', mfaInfo: factors })

    expect(record?.mfaInfo).toHaveLength(50)
    expect(record?.mfaInfo?.[49]).toStrictEqual({ mfaEnrollmentId: 'f49' })
  })

  it('the limit of 50 counts entries in the order they arrived: if the first 50 are of a shape that is dropped, the later ones are not looked at', () => {
    const providers = [...Array.from({ length: 50 }, () => ({ rawId: 'no-id' })), { providerId: 'late' }]

    expect(readAuthUserRecord({ localId: 'u1', providerUserInfo: providers })).toStrictEqual({
      localId: 'u1',
      providerUserInfo: [],
    })
  })
})

describe('readAuthUserRecords: one response', () => {
  it('the limit is 1,000', () => {
    expect(AUTH_USERS_PER_MESSAGE_LIMIT).toBe(1_000)
  })

  it('a response that only counts (`{ recordsCount }`) gives null: not the same as an empty list', () => {
    expect(readAuthUserRecords({ recordsCount: '67' })).toBeNull()
  })

  it('an empty userInfo array gives an empty array: zero users, not a failed read', () => {
    expect(readAuthUserRecords({ userInfo: [] })).toStrictEqual([])
    expect(readAuthUserRecords({ recordsCount: '0', userInfo: [] })).toStrictEqual([])
  })

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['a string', '{"userInfo":[]}'],
    ['a number', 17],
    ['an array', [{ localId: 'u1' }]],
    ['userInfo as an object', { userInfo: { localId: 'u1' } }],
    ['userInfo as a string', { userInfo: 'u1' }],
    ['userInfo as null', { userInfo: null }],
  ])('returns null for %s', (_label, payload) => {
    expect(readAuthUserRecords(payload)).toBeNull()
  })

  it('skips entries that are not accepted as a user: the order and the siblings are unchanged', () => {
    expect(
      readAuthUserRecords({
        userInfo: [{ localId: 'a' }, null, { email: 'no-id@example.invalid' }, { localId: '' }, 'b', { localId: 'c' }],
      }),
    ).toStrictEqual([{ localId: 'a' }, { localId: 'c' }])
  })

  it('the other top-level fields of the response (recordsCount and so on) do not affect the result', () => {
    expect(
      readAuthUserRecords({ recordsCount: '1', nextPageToken: 'SECRET', userInfo: [{ localId: 'a', salt: 'SECRET' }] }),
    ).toStrictEqual([{ localId: 'a' }])
  })

  it('copies only the first 1,000 users of one response', () => {
    const userInfo = Array.from({ length: 1_005 }, (_, i) => ({ localId: `u${i}` }))

    const records = readAuthUserRecords({ userInfo })

    expect(records).toHaveLength(1_000)
    expect(records?.[0]).toStrictEqual({ localId: 'u0' })
    expect(records?.[999]).toStrictEqual({ localId: 'u999' })
  })

  it('the limit of 1,000 counts entries in the order they arrived: if the first 1,000 are of a shape that is dropped, the later ones are not looked at', () => {
    const userInfo = [...Array.from({ length: 1_000 }, () => ({ email: 'no-id@example.invalid' })), { localId: 'late' }]

    expect(readAuthUserRecords({ userInfo })).toStrictEqual([])
  })
})

// 2026-11-28: the `accounts:lookup` response after the console's own "Add user" (`{ kind, users }`). The entries are
// the same `UserInfo`, so the same function filters them. Here we only check that the array name, the limit and the
// skipping match the `userInfo` side (the describes above check each field).
describe('readAuthLookupRecords: one lookup response', () => {
  it('a response with no user found (`{ kind }`) gives null', () => {
    expect(readAuthLookupRecords({ kind: 'identitytoolkit#GetAccountInfoResponse' })).toBeNull()
  })

  it('reads users and does not read userInfo', () => {
    expect(readAuthLookupRecords({ users: [{ localId: 'a' }] })).toStrictEqual([{ localId: 'a' }])
    expect(readAuthLookupRecords({ userInfo: [{ localId: 'a' }] })).toBeNull()
    expect(readAuthUserRecords({ users: [{ localId: 'a' }] })).toBeNull()
  })

  it.each<[string, unknown]>([
    ['null', null],
    ['an array', [{ localId: 'u1' }]],
    ['users as an object', { users: { localId: 'u1' } }],
  ])('returns null for %s', (_label, payload) => {
    expect(readAuthLookupRecords(payload)).toBeNull()
  })

  it('the same allowlist drops the forbidden fields, and entries not accepted as a user are skipped', () => {
    expect(
      readAuthLookupRecords({
        kind: 'identitytoolkit#GetAccountInfoResponse',
        users: [{ localId: 'a', passwordHash: 'SECRET', salt: 'SECRET' }, null, { email: 'no-id@example.invalid' }],
      }),
    ).toStrictEqual([{ localId: 'a' }])
  })

  it('copies only the first 1,000 users of one response', () => {
    const users = Array.from({ length: 1_005 }, (_, i) => ({ localId: `u${i}` }))

    expect(readAuthLookupRecords({ users })).toHaveLength(1_000)
  })
})

describe('the real wire format', () => {
  // These are the properties of the real data that the cases above rely on. If someone "tidies up" the fixture and one
  // of these properties disappears, the tests would stay green even though the allowlist is wrong for the real data
  // (the same reason as the describe of the same name in pipeline.test.ts).
  const byId = () => {
    const records = readAuthUserRecords(fixture()) ?? []
    return new Map(records.map((record) => [record.localId, record]))
  }

  it('the response is `{ recordsCount, userInfo }` and recordsCount is a string: 17 users', () => {
    const body = fixture()

    expect(Object.keys(body).sort()).toEqual(['recordsCount', 'userInfo'])
    expect(body.recordsCount).toBe('17')
    expect(body.userInfo).toHaveLength(17)
  })

  it('all 17 users are copied, in the order of the response', () => {
    const body = fixture()
    const records = readAuthUserRecords(body)

    expect(records?.map((record) => record.localId)).toEqual(body.userInfo.map((user) => user.localId))
    expect(records).toHaveLength(17)
  })

  it('the time fields are strings in the real data: createdAt and lastLoginAt are epoch milliseconds, validSince is epoch seconds', () => {
    for (const user of fixture().userInfo) {
      expect(user.createdAt).toMatch(/^\d{13}$/)
      expect(user.lastLoginAt).toMatch(/^\d{13}$/)
      expect(user.validSince).toMatch(/^\d{10}$/)
    }
  })

  it('an ordinary email user keeps only the allowed fields', () => {
    expect(byId().get('fx-seed-p49')).toStrictEqual({
      localId: 'fx-seed-p49',
      email: 'p49@fx-seed.invalid',
      displayName: '페이징 49',
      emailVerified: true,
      validSince: '1790666620',
      disabled: false,
      lastLoginAt: '1788166800000',
      createdAt: '1787544969000',
    })
  })

  it('the disabled user u03 has disabled: true', () => {
    expect(byId().get('fx-seed-u03-disabled')?.disabled).toBe(true)
  })

  it('the federatedId of a provider is in the real data but is not copied: u05 and u06', () => {
    const body = fixture()
    const u06 = body.userInfo.find((user) => user.localId === 'fx-seed-u06-multi')

    expect(JSON.stringify(u06)).toContain('federatedId')
    expect(byId().get('fx-seed-u05-google')?.providerUserInfo).toStrictEqual([
      { providerId: 'google.com', email: 'u05@fx-seed.invalid', rawId: 'fx-seed-u05-raw' },
    ])
    expect(byId().get('fx-seed-u06-multi')?.providerUserInfo).toStrictEqual([
      { providerId: 'google.com', email: 'u06@fx-seed.invalid', rawId: 'fx-seed-u06-raw' },
      { providerId: 'github.com', email: 'u06@fx-seed.invalid', rawId: 'fx-seed-u06-gh' },
    ])
  })

  it('u04, who has only a phone number, carries phoneNumber and the phone provider', () => {
    expect(byId().get('fx-seed-u04-phone-only')).toStrictEqual({
      localId: 'fx-seed-u04-phone-only',
      displayName: '전화번호만',
      emailVerified: false,
      providerUserInfo: [{ providerId: 'phone', rawId: '+15005550401', phoneNumber: '+15005550401' }],
      validSince: '1790666620',
      disabled: false,
      lastLoginAt: '1788166800000',
      createdAt: '1787544969000',
      phoneNumber: '+15005550401',
    })
  })

  it('copies the customAttributes of u13 as the same JSON string', () => {
    expect(byId().get('fx-seed-u13-claims')?.customAttributes).toBe('{"role":"admin","tier":2}')
  })

  it('the mfaInfo of u14 keeps its four fields as they are', () => {
    expect(byId().get('fx-seed-u14-mfa')?.mfaInfo).toStrictEqual([
      {
        phoneInfo: '+15005550414',
        mfaEnrollmentId: 'fx-seed-u14-factor',
        displayName: '업무 전화',
        enrolledAt: '2026-08-24T04:16:09Z',
      },
    ])
  })

  // Changed on purpose on 2026-09-30: this used to be "in the real data but not copied". The card and the file use the
  // field now, so it is copied.
  it('the expireTime of the anonymous u15 is in the real data and is copied as the same string', () => {
    const raw = fixture().userInfo.find((user) => user.localId === 'fx-seed-u15-anonymous')

    expect(raw?.expireTime).toBe('2026-10-29T07:23:40.089Z')
    expect(byId().get('fx-seed-u15-anonymous')).toStrictEqual({
      localId: 'fx-seed-u15-anonymous',
      emailVerified: false,
      validSince: '1790666620',
      disabled: false,
      lastLoginAt: '1788166800000',
      createdAt: '1787544969000',
      expireTime: '2026-10-29T07:23:40.089Z',
    })
  })

  it('users who are not anonymous have no expireTime: in the real data only u15 has one', () => {
    const withExpire = (readAuthUserRecords(fixture()) ?? []).filter((record) => 'expireTime' in record)

    expect(withExpire.map((record) => record.localId)).toEqual(['fx-seed-u15-anonymous'])
  })

  // Changed on purpose on 2026-09-30: `expireTime` was taken out of the list (it is an allowed field now).
  it('no field name outside the allowlist appears anywhere in the result', () => {
    const text = JSON.stringify(readAuthUserRecords(fixture()))

    for (const name of ['federatedId', 'passwordHash', 'salt', 'recordsCount']) {
      expect(text).not.toContain(name)
    }
  })

  it('this capture has no passwordHash: the placeholder of password users is not proved here', () => {
    expect(JSON.stringify(fixture())).not.toContain('passwordHash')
  })
})
