import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate, sendUserCreate } from '../entrypoints/background/google/identityToolkit'
import { AUTH_MAX_PASSWORD_LENGTH, AUTH_MIN_PASSWORD_LENGTH, GoogleApiError } from '../utils/googleApi'

// This is a regression test. It asserts the background side of the advanced "Add user" (2026-10-26) as the correct
// behavior: `accounts:lookup` first looks for a user that collides, and only if there is none, a single
// `accounts:batchCreate` is sent. It is the specification of a new feature:
//  - The user is rebuilt with the same allow list as the import (unknown fields, `rawPassword` and `passwordHash`
//    included, are not sent). The password is accepted only as `password` and sent as that user's `rawPassword`. Only
//    with an email, 6 to 4096 characters. Error texts do not contain the password.
//  - `allowOverwrite: false` and `sanityCheck: true` in the body are fixed.
//  - The lookup uses the UID and, where present, the email, the phone number and the provider (`federatedUserId`). If
//    it finds someone, the create is not sent, and it returns the one field that collides: UID → email (ignoring case)
//    → phone number → provider. `sanityCheck` of `batchCreate` did not stop a duplicate phone number (measured in the
//    emulator), which is why there is a lookup.
//  - The per-user error of `batchCreate` comes back as `rejected` with its text unchanged.
//
// Measured in prod (`firexport-test`, 2026-10-26): with a token of the `identitytoolkit` scope, a `batchCreate`
// carrying `rawPassword` answered 200, and that user got the `password` provider and a hash. This test cannot see that.
// It only looks at the shape we send and the rules for reading the response.

const TARGET = { projectId: 'firexport-test' }
const ROOT = 'https://identitytoolkit.googleapis.com/v1/'
const PASSWORD = 'Probe-pass-1234'

afterEach(() => {
  vi.unstubAllGlobals()
})

function detail(run: () => unknown): string {
  try {
    run()
  } catch (e) {
    return e instanceof GoogleApiError ? `${e.code}: ${e.detail}` : `not GoogleApiError: ${e}`
  }

  return 'no throw'
}

function invalid(text: string) {
  return `google_api_invalid_request: ${text}`
}

type Seen = { url: string; body: any }

/** Each call gets the next response in `responses` (the last one repeats). */
function stub(...responses: Array<() => Response>): Seen[] {
  const seen: Seen[] = []
  let index = 0

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init: RequestInit = {}) => {
      seen.push({ url: String(url), body: JSON.parse(String(init.body)) })
      const response = responses[Math.min(index, responses.length - 1)]

      index += 1

      if (!response) {
        throw new Error('no response stubbed')
      }

      return response()
    }),
  )

  return seen
}

describe('buildUserCreate', () => {
  it('lookup and create: both are a POST to the project path, without headers. The create has one user and the two fixed fields', () => {
    const calls = buildUserCreate(TARGET, {
      user: { localId: 'u1', email: 'a@example.com', displayName: 'A' },
      password: PASSWORD,
    })

    expect(calls.lookup).toEqual({
      method: 'POST',
      path: 'projects/firexport-test/accounts:lookup',
      query: new URLSearchParams(),
      body: { localId: ['u1'], email: ['a@example.com'] },
    })
    expect(calls.create).toEqual({
      method: 'POST',
      path: 'projects/firexport-test/accounts:batchCreate',
      query: new URLSearchParams(),
      body: {
        users: [{ localId: 'u1', email: 'a@example.com', displayName: 'A', rawPassword: PASSWORD }],
        allowOverwrite: false,
        sanityCheck: true,
      },
    })
  })

  it('does not send rawPassword without a password: the phone number and the provider are in the lookup too', () => {
    const calls = buildUserCreate(TARGET, {
      user: {
        localId: 'u2',
        phoneNumber: '+15555550100',
        providerUserInfo: [{ providerId: 'google.com', rawId: '1234', email: 'g@example.com' }],
      },
    })

    expect(calls.lookup.body).toEqual({
      localId: ['u2'],
      phoneNumber: ['+15555550100'],
      federatedUserId: [{ providerId: 'google.com', rawId: '1234' }],
    })
    expect((calls.create.body as any).users).toEqual([
      {
        localId: 'u2',
        phoneNumber: '+15555550100',
        providerUserInfo: [{ providerId: 'google.com', rawId: '1234', email: 'g@example.com' }],
      },
    ])
  })

  it('when told to send the quota project, both requests have the same header', () => {
    const calls = buildUserCreate(TARGET, { user: { localId: 'u1' } }, true)

    expect(calls.lookup.headers).toEqual({ 'X-Goog-User-Project': 'firexport-test' })
    expect(calls.create.headers).toEqual({ 'X-Goog-User-Project': 'firexport-test' })
  })

  it.each([
    ['too short', 'x'.repeat(AUTH_MIN_PASSWORD_LENGTH - 1), 'bad password'],
    ['too long', 'x'.repeat(AUTH_MAX_PASSWORD_LENGTH + 1), 'bad password'],
    ['not a string', 123456, 'bad password'],
  ])('password %s: does not send (the text does not contain the password)', (_label, password, reason) => {
    const message = detail(() =>
      buildUserCreate(TARGET, { user: { localId: 'u1', email: 'a@example.com' }, password } as any),
    )

    expect(message).toBe(invalid(reason))
  })

  it('boundaries: 6 and 4096 characters are fine', () => {
    for (const password of ['x'.repeat(AUTH_MIN_PASSWORD_LENGTH), 'x'.repeat(AUTH_MAX_PASSWORD_LENGTH)]) {
      expect(detail(() => buildUserCreate(TARGET, { user: { localId: 'u1', email: 'a@example.com' }, password }))).toBe(
        'no throw',
      )
    }
  })

  it.each([
    ['password without an email', { user: { localId: 'u1' }, password: PASSWORD }, 'password needs email'],
    [
      'rawPassword inside the user',
      { user: { localId: 'u1', rawPassword: PASSWORD } },
      'user: unknown field rawPassword',
    ],
    ['hash', { user: { localId: 'u1', passwordHash: 'abc' } }, 'user: unknown field passwordHash'],
    ['tenant', { user: { localId: 'u1', tenantId: 't' } }, 'user: unknown field tenantId'],
    ['overwrite', { user: { localId: 'u1' }, allowOverwrite: true }, 'unknown request field allowOverwrite'],
    ['no UID', { user: { email: 'a@example.com' } }, 'user: bad localId'],
    ['UID of 129 characters', { user: { localId: 'u'.repeat(129) } }, 'user: bad localId'],
    ['not a user', { user: 'u1' }, 'user: not an object'],
    ['not a request', null, 'bad create request'],
  ])('%s: does not send', (_label, request, reason) => {
    expect(detail(() => buildUserCreate(TARGET, request as any))).toBe(invalid(reason))
  })

  it('does not send when the project ID is wrong', () => {
    expect(detail(() => buildUserCreate({ projectId: 'bad/project' }, { user: { localId: 'u1' } }))).toBe(
      invalid('bad project id'),
    )
  })
})

describe('sendUserCreate', () => {
  const calls = () =>
    buildUserCreate(TARGET, {
      user: {
        localId: 'u1',
        email: 'Mixed@Example.com',
        phoneNumber: '+15555550100',
        providerUserInfo: [{ providerId: 'google.com', rawId: '1234' }],
      },
      password: PASSWORD,
    })

  it('creates when there is nobody and returns created: lookup and then create, with the same token', async () => {
    const seen = stub(
      () => Response.json({ kind: 'identitytoolkit#GetAccountInfoResponse' }),
      () => Response.json({ kind: 'identitytoolkit#UploadAccountResponse' }),
    )

    expect(await sendUserCreate(calls(), 'token-1', ROOT)).toEqual({ created: true })
    expect(seen.map((item) => item.url)).toEqual([
      `${ROOT}projects/firexport-test/accounts:lookup`,
      `${ROOT}projects/firexport-test/accounts:batchCreate`,
    ])
    expect(seen[1]?.body.users[0].rawPassword).toBe(PASSWORD)
  })

  it.each([
    ['UID', { localId: 'u1', email: 'mixed@example.com' }, 'uid'],
    ['email (ignoring case)', { localId: 'other', email: 'mixed@example.com', phoneNumber: '+15555550100' }, 'email'],
    ['phone number', { localId: 'other', phoneNumber: '+15555550100' }, 'phone'],
    ['provider', { localId: 'other', providerUserInfo: [{ providerId: 'google.com', rawId: '1234' }] }, 'provider'],
    [
      'no field whose text matches: the email, among the fields asked for',
      { localId: 'other', email: 'someone@example.com' },
      'email',
    ],
  ])('does not create on a collision: %s', async (_label, user, conflict) => {
    const seen = stub(() => Response.json({ users: [user] }))

    expect(await sendUserCreate(calls(), 'token-1', ROOT)).toEqual({ created: false, conflict })
    expect(seen).toHaveLength(1)
  })

  it('is the UID when only the UID was asked for and a user came back, even if the text does not match', async () => {
    stub(() => Response.json({ users: [{ localId: 'different' }] }))

    expect(await sendUserCreate(buildUserCreate(TARGET, { user: { localId: 'u1' } }), 'token-1', ROOT)).toEqual({
      created: false,
      conflict: 'uid',
    })
  })

  it('the per-user error of batchCreate comes back as rejected with its text unchanged', async () => {
    stub(
      () => Response.json({}),
      () => Response.json({ error: [{ index: 0, message: 'raw id exists in other account in database' }] }),
    )

    expect(await sendUserCreate(calls(), 'token-1', ROOT)).toEqual({
      created: false,
      rejected: 'raw id exists in other account in database',
    })
  })

  it('when the lookup is refused, does not send the create and throws a GoogleApiError', async () => {
    const seen = stub(() =>
      Response.json(
        { error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } },
        { status: 403 },
      ),
    )

    await expect(sendUserCreate(calls(), 'token-1', ROOT)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(seen).toHaveLength(1)
  })
})
