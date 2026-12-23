import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildUserRead,
  buildUserUpdate,
  sendUserRead,
  sendUserUpdate,
} from '../entrypoints/background/google/identityToolkit'
import { GoogleApiError, MAX_CLAIMS_BYTES, RESERVED_CLAIMS } from '../utils/googleApi'
import type { AuthUserUpdateRequest } from '../utils/googleApi'

// This is a regression test. It asserts the background side of editing a user (2026-10-26; from 2026-10-24 to 10-26
// only claims could be edited), Identity Toolkit v1 `accounts:lookup` and `accounts:update`, as the correct behavior.
// It is the specification of a new feature:
// - The destination is the one project in the path. The body of the read is `{ localId: [uid] }`, and from the record
//   of that UID only the fields the dialog edits are picked: **the password hash, the salt, the times and multi-factor
//   authentication are dropped**, for the password only whether there is one, and of the providers only the federated
//   ones.
// - The write **rebuilds** the fields of the message as REST fields: a `null` display name or photo becomes
//   `deleteAttribute`, a `null` phone number and the providers to unlink become `deleteProvider`, `disabled` becomes
//   `disableUser`, and the provider to link becomes `linkProviderUserInfo`. Nothing is sent for an unknown field (a
//   tenant, `deleteAttribute` given directly, `validSince` and so on), for linking or unlinking `password`/`phone`, for
//   linking and unlinking the same provider, or when there is nothing to change. The password is 6 to 4096 characters,
//   and claims follow the rules for claims. Error texts contain no values.
// - With a new email, phone number or provider to link, it looks up first, and if **another user** has it, nothing is
//   changed and that field is returned (the user itself is not a collision). When `accounts:update` refuses because of
//   a collision (`EMAIL_EXISTS`, `PHONE_NUMBER_EXISTS`, `FEDERATED_USER_ID_ALREADY_LINKED`), the same field is
//   returned. The response (which holds that user's tokens when the password is changed) is dropped.
//
// Measured in the emulator the same day.

const TARGET = { projectId: 'firexport-test' }
const ROOT = 'https://identitytoolkit.googleapis.com/v1/'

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

function update(fields: Record<string, unknown>, target: unknown = TARGET) {
  return buildUserUpdate(target as any, { localId: 'uid-1', ...fields } as AuthUserUpdateRequest)
}

type Seen = { url: string; body: unknown }

/** Replaces fetch: `respond` answers each request (told apart by the verb at the end of the path). */
function stub(respond: (verb: string, body: any) => Response | Promise<Response>): Seen[] {
  const seen: Seen[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init: RequestInit = {}) => {
      const body = JSON.parse(String(init.body))

      seen.push({ url: String(url), body })
      return respond(String(url).split(':').pop() ?? '', body)
    }),
  )

  return seen
}

function googleRejects(message: string, status = 400, code = 'INVALID_ARGUMENT') {
  return Response.json({ error: { code: status, message, status: code } }, { status })
}

describe('buildUserRead', () => {
  it('a POST to accounts:lookup of the project path, the body is a list of that one UID, and there are no headers', () => {
    expect(buildUserRead(TARGET, { localId: 'uid-1' })).toEqual({
      method: 'POST',
      path: 'projects/firexport-test/accounts:lookup',
      query: new URLSearchParams(),
      body: { localId: ['uid-1'] },
    })
    expect(buildUserRead({ projectId: 'example.com:p' }, { localId: 'u' }).path).toBe(
      'projects/example.com%3Ap/accounts:lookup',
    )
  })

  it('does not send when the shape of the destination or the UID is wrong or there is an unknown field: a lookup by email is not possible', () => {
    expect(detail(() => buildUserRead({ projectId: 'bad/project' }, { localId: 'u' }))).toBe(invalid('bad project id'))
    expect(detail(() => buildUserRead({ projectId: 'p', tenantId: 't' } as any, { localId: 'u' }))).toBe(
      invalid('unknown target field tenantId'),
    )
    expect(detail(() => buildUserRead(TARGET, { localId: '' }))).toBe(invalid('bad localId'))
    expect(detail(() => buildUserRead(TARGET, { localId: 'x'.repeat(129) }))).toBe(invalid('bad localId'))
    expect(detail(() => buildUserRead(TARGET, { localId: 'x'.repeat(128) }))).toBe('no throw')
    expect(detail(() => buildUserRead(TARGET, { localId: 'u', email: 'a@example.com' } as any))).toBe(
      invalid('unknown request field email'),
    )
    expect(detail(() => buildUserRead(TARGET, null as any))).toBe(invalid('bad read request'))
  })
})

describe('sendUserRead', () => {
  it('sends the Bearer token and picks only the fields that are edited: drops the hash, the salt, the times and multi-factor authentication, keeps only whether there is a password, and only federated providers', async () => {
    const seen = stub(() =>
      Response.json({
        kind: 'identitytoolkit#GetAccountInfoResponse',
        users: [
          {
            localId: 'uid-1',
            email: 'a@example.com',
            emailVerified: true,
            phoneNumber: '+821012345678',
            displayName: 'Ada',
            photoUrl: 'https://example.com/a.png',
            disabled: false,
            customAttributes: '{"role":"admin","tier":2}',
            passwordHash: 'HASH',
            salt: 'SALT',
            passwordUpdatedAt: 1,
            validSince: '1',
            createdAt: '1',
            lastLoginAt: '2',
            mfaInfo: [{ mfaEnrollmentId: 'm', phoneInfo: '+1555' }],
            providerUserInfo: [
              { providerId: 'google.com', rawId: 'g-1', email: 'a@gmail.com', displayName: 'A', photoUrl: 'x' },
              { providerId: 'password', email: 'a@example.com', rawId: 'a@example.com', federatedId: 'a@example.com' },
              { providerId: 'phone', phoneNumber: '+821012345678', rawId: '+821012345678' },
              { providerId: 'github.com', rawId: 'h-1' },
            ],
          },
        ],
      }),
    )

    expect(await sendUserRead(buildUserRead(TARGET, { localId: 'uid-1' }), 'tok')).toEqual({
      found: true,
      user: {
        email: 'a@example.com',
        emailVerified: true,
        phoneNumber: '+821012345678',
        displayName: 'Ada',
        photoUrl: 'https://example.com/a.png',
        disabled: false,
        hasPassword: true,
        customAttributes: '{"role":"admin","tier":2}',
        providers: [
          { providerId: 'google.com', rawId: 'g-1', email: 'a@gmail.com' },
          { providerId: 'github.com', rawId: 'h-1' },
        ],
      },
    })
    expect(seen[0]?.url).toBe(`${ROOT}projects/firexport-test/accounts:lookup`)
    expect(seen[0]?.body).toEqual({ localId: ['uid-1'] })
  })

  it('leaves out empty fields and odd values, and a boolean is true only when it is true: a hash alone means there is a password', async () => {
    stub(() =>
      Response.json({
        users: [
          {
            localId: 'uid-1',
            email: '',
            displayName: 7,
            emailVerified: 'yes',
            disabled: 1,
            passwordHash: 'HASH',
            providerUserInfo: [{ providerId: 'apple.com' }, 'x', { providerId: 'apple.com', rawId: '' }],
          },
        ],
      }),
    )

    expect(await sendUserRead(buildUserRead(TARGET, { localId: 'uid-1' }), 'tok')).toEqual({
      found: true,
      user: { emailVerified: false, disabled: false, hasPassword: true, providers: [] },
    })
  })

  it('found: false when that UID is not there (no users, or only another UID)', async () => {
    stub(() => Response.json({ kind: 'identitytoolkit#GetAccountInfoResponse' }))
    expect(await sendUserRead(buildUserRead(TARGET, { localId: 'uid-1' }), 'tok')).toEqual({ found: false })

    stub(() => Response.json({ users: [{ localId: 'uid-2', email: 'b@example.com' }] }))
    expect(await sendUserRead(buildUserRead(TARGET, { localId: 'uid-1' }), 'tok')).toEqual({ found: false })
  })

  it('puts the reason of a 403 in front of the detail text when the scope is not enough', async () => {
    stub(() =>
      Response.json(
        {
          error: {
            code: 403,
            message: 'Request had insufficient authentication scopes.',
            status: 'PERMISSION_DENIED',
            details: [
              { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' },
            ],
          },
        },
        { status: 403 },
      ),
    )

    const error = await sendUserRead(buildUserRead(TARGET, { localId: 'u' }), 'tok').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect(`${(error as GoogleApiError).code}: ${(error as GoogleApiError).detail}`).toBe(
      'PERMISSION_DENIED: ACCESS_TOKEN_SCOPE_INSUFFICIENT: Request had insufficient authentication scopes.',
    )
  })
})

describe('buildUserUpdate', () => {
  it('rebuilds the fields of the message as REST fields: the key order is fixed too', () => {
    const calls = update({
      email: 'b@example.com',
      emailVerified: true,
      password: 'secret22',
      displayName: 'Bea',
      photoUrl: null,
      phoneNumber: null,
      disabled: true,
      customAttributes: '{"role":"x"}',
      unlinkProviders: ['google.com'],
      linkProvider: { providerId: 'github.com', rawId: 'h-2', email: 'gh@example.com' },
    })

    expect(calls.update).toEqual({
      method: 'POST',
      path: 'projects/firexport-test/accounts:update',
      query: new URLSearchParams(),
      body: {
        localId: 'uid-1',
        email: 'b@example.com',
        emailVerified: true,
        password: 'secret22',
        displayName: 'Bea',
        disableUser: true,
        customAttributes: '{"role":"x"}',
        linkProviderUserInfo: { providerId: 'github.com', rawId: 'h-2', email: 'gh@example.com' },
        deleteAttribute: ['PHOTO_URL'],
        deleteProvider: ['phone', 'google.com'],
      },
    })
    expect(Object.keys(calls.update.body as object)).toEqual([
      'localId',
      'email',
      'emailVerified',
      'password',
      'displayName',
      'disableUser',
      'customAttributes',
      'linkProviderUserInfo',
      'deleteAttribute',
      'deleteProvider',
    ])
    // There is a new email and a provider to link, so it looks up first (the phone number is being removed, so it is
    // not asked for).
    expect(calls.lookup).toEqual({
      method: 'POST',
      path: 'projects/firexport-test/accounts:lookup',
      query: new URLSearchParams(),
      body: { email: ['b@example.com'], federatedUserId: [{ providerId: 'github.com', rawId: 'h-2' }] },
    })
  })

  it('changing one thing sends that one field: without a new email, phone number or provider to link, there is no lookup', () => {
    expect(update({ disabled: false })).toEqual({
      lookup: null,
      update: {
        method: 'POST',
        path: 'projects/firexport-test/accounts:update',
        query: new URLSearchParams(),
        body: { localId: 'uid-1', disableUser: false },
      },
    })
    expect(update({ displayName: null }).update.body).toEqual({ localId: 'uid-1', deleteAttribute: ['DISPLAY_NAME'] })
    expect(update({ customAttributes: '{}' }).update.body).toEqual({ localId: 'uid-1', customAttributes: '{}' })
    expect(update({ phoneNumber: '+15555550100' }).lookup?.body).toEqual({ phoneNumber: ['+15555550100'] })
  })

  it('does not send when there is nothing to change', () => {
    expect(detail(() => update({}))).toBe(invalid('nothing to update'))
  })

  it('does not send unknown fields: REST field names given directly (deleteAttribute, disableUser and so on), a tenant, another project', () => {
    for (const field of [
      'deleteAttribute',
      'deleteProvider',
      'disableUser',
      'linkProviderUserInfo',
      'validSince',
      'tenantId',
      'targetProjectId',
      'passwordHash',
      'idToken',
    ]) {
      expect(detail(() => update({ displayName: 'x', [field]: 'x' }))).toBe(invalid(`unknown request field ${field}`))
    }

    expect(detail(() => update({ displayName: 'x' }, { projectId: 'p', targetProjectId: 'q' }))).toBe(
      invalid('unknown target field targetProjectId'),
    )
    expect(detail(() => buildUserUpdate(TARGET, null as any))).toBe(invalid('bad update request'))
  })

  it('shape of the fields: a text field is not an empty string (null removes it), a boolean field is a boolean. The error text contains no values', () => {
    expect(detail(() => update({ email: '' }))).toBe(invalid('bad email'))
    expect(detail(() => update({ email: null }))).toBe(invalid('bad email'))
    expect(detail(() => update({ displayName: '' }))).toBe(invalid('bad displayName'))
    expect(detail(() => update({ photoUrl: 1 }))).toBe(invalid('bad photoUrl'))
    expect(detail(() => update({ phoneNumber: '' }))).toBe(invalid('bad phoneNumber'))
    expect(detail(() => update({ emailVerified: 'yes' }))).toBe(invalid('bad emailVerified'))
    expect(detail(() => update({ disabled: null }))).toBe(invalid('bad disabled'))
    expect(detail(() => update({ localId: '', displayName: 'x' }))).toBe(invalid('bad localId'))
  })

  it('the password is 6 to 4096 characters: the error text does not contain the password', () => {
    expect(detail(() => update({ password: 'abc12' }))).toBe(invalid('bad password'))
    expect(detail(() => update({ password: 'x'.repeat(4097) }))).toBe(invalid('bad password'))
    expect(detail(() => update({ password: 123456 }))).toBe(invalid('bad password'))
    expect(detail(() => update({ password: 'abc123' }))).toBe('no throw')
    expect(detail(() => update({ password: 'x'.repeat(4096) }))).toBe('no throw')
    expect(detail(() => update({ password: 'hunter2-secret!' }))).not.toContain('hunter2')
  })

  it('claims are the text of a JSON object, at most 1000 bytes in UTF-8, without reserved names at the top level', () => {
    for (const bad of [1, '', 'null', '[]', '"admin"', '{', { role: 'admin' }]) {
      expect(detail(() => update({ customAttributes: bad }))).toBe(invalid('bad customAttributes'))
    }

    const fill = (bytes: number) => `{"a":"${'x'.repeat(bytes - 8)}"}`

    expect(detail(() => update({ customAttributes: fill(MAX_CLAIMS_BYTES) }))).toBe('no throw')
    expect(detail(() => update({ customAttributes: fill(MAX_CLAIMS_BYTES + 1) }))).toBe(
      invalid('customAttributes over 1000 bytes'),
    )

    for (const name of RESERVED_CLAIMS) {
      expect(detail(() => update({ customAttributes: JSON.stringify({ [name]: 1 }) }))).toBe(
        invalid(`reserved claim ${name}`),
      )
    }

    expect(detail(() => update({ customAttributes: '{"profile":{"sub":"x"}}' }))).toBe('no throw')
  })

  it('providers: password and phone are neither linked nor unlinked, the same one is not both linked and unlinked, and the list to unlink has no duplicates', () => {
    expect(detail(() => update({ unlinkProviders: ['password'] }))).toBe(invalid('bad unlinkProviders'))
    expect(detail(() => update({ unlinkProviders: ['phone'] }))).toBe(invalid('bad unlinkProviders'))
    expect(detail(() => update({ unlinkProviders: [] }))).toBe(invalid('bad unlinkProviders'))
    expect(detail(() => update({ unlinkProviders: ['a.com', 'a.com'] }))).toBe(invalid('bad unlinkProviders'))
    expect(detail(() => update({ unlinkProviders: [''] }))).toBe(invalid('bad unlinkProviders'))
    expect(detail(() => update({ unlinkProviders: 'google.com' }))).toBe(invalid('bad unlinkProviders'))
    expect(detail(() => update({ linkProvider: { providerId: 'phone', rawId: '+1' } }))).toBe(
      invalid('linkProvider: reserved providerId'),
    )
    expect(detail(() => update({ linkProvider: { providerId: 'a.com' } }))).toBe(invalid('linkProvider: bad rawId'))
    expect(detail(() => update({ linkProvider: { providerId: 'a.com', rawId: 'r', displayName: 'x' } }))).toBe(
      invalid('linkProvider: unknown field displayName'),
    )
    expect(
      detail(() => update({ unlinkProviders: ['a.com'], linkProvider: { providerId: 'a.com', rawId: 'r' } })),
    ).toBe(invalid('link and unlink the same provider'))
  })

  it('the built request goes through structuredClone', () => {
    const calls = update({ email: 'b@example.com', customAttributes: '{"n":9007199254740993}' })

    expect(structuredClone(calls.update.body)).toEqual(calls.update.body)
    expect(structuredClone(calls.lookup?.body)).toEqual(calls.lookup?.body)
  })
})

describe('sendUserUpdate', () => {
  it('updates when the lookup finds nobody, and drops the response (the record and tokens of that user)', async () => {
    const seen = stub((verb) =>
      verb === 'lookup'
        ? Response.json({ kind: 'identitytoolkit#GetAccountInfoResponse' })
        : Response.json({
            kind: 'identitytoolkit#SetAccountInfoResponse',
            localId: 'uid-1',
            idToken: 'ID',
            refreshToken: 'R',
          }),
    )

    const result = await sendUserUpdate(update({ email: 'b@example.com', password: 'secret22' }), 'tok')

    expect(result).toEqual({ updated: true })
    expect(JSON.stringify(result)).not.toContain('ID')
    expect(seen.map((item) => item.url)).toEqual([
      `${ROOT}projects/firexport-test/accounts:lookup`,
      `${ROOT}projects/firexport-test/accounts:update`,
    ])
  })

  it('finding only the user itself is not a collision (only the case of the email changed)', async () => {
    stub((verb) =>
      verb === 'lookup' ? Response.json({ users: [{ localId: 'uid-1', email: 'b@example.com' }] }) : Response.json({}),
    )

    expect(await sendUserUpdate(update({ email: 'B@example.com' }), 'tok')).toEqual({ updated: true })
  })

  it('when another user has the new email, phone number or provider account, changes nothing and returns that field', async () => {
    const cases: Array<[Record<string, unknown>, any, string]> = [
      [{ email: 'b@example.com' }, { localId: 'other', email: 'B@Example.com' }, 'email'],
      [{ phoneNumber: '+15555550100' }, { localId: 'other', phoneNumber: '+15555550100' }, 'phone'],
      [
        { linkProvider: { providerId: 'github.com', rawId: 'h-1' } },
        { localId: 'other', providerUserInfo: [{ providerId: 'github.com', rawId: 'h-1' }] },
        'provider',
      ],
    ]

    for (const [fields, other, conflict] of cases) {
      const seen = stub((verb) => (verb === 'lookup' ? Response.json({ users: [other] }) : Response.json({})))

      expect(await sendUserUpdate(update(fields), 'tok')).toEqual({ updated: false, conflict })
      expect(seen).toHaveLength(1)
    }
  })

  it('returns the same field when accounts:update refuses because of a collision: other refusals are thrown as they are (a missing UID is USER_NOT_FOUND)', async () => {
    const cases: Array<[string, string]> = [
      ['EMAIL_EXISTS', 'email'],
      ['PHONE_NUMBER_EXISTS', 'phone'],
      ['FEDERATED_USER_ID_ALREADY_LINKED', 'provider'],
    ]

    for (const [message, conflict] of cases) {
      stub((verb) => (verb === 'lookup' ? Response.json({}) : googleRejects(message)))

      expect(await sendUserUpdate(update({ email: 'b@example.com' }), 'tok')).toEqual({ updated: false, conflict })
    }

    stub(() => googleRejects('USER_NOT_FOUND'))

    const error = await sendUserUpdate(update({ disabled: true }), 'tok').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect(`${(error as GoogleApiError).code}: ${(error as GoogleApiError).detail}`).toBe(
      'INVALID_ARGUMENT: USER_NOT_FOUND',
    )
  })

  it('a network failure is NETWORK_ERROR (whether it arrived is unknown, and the dialog says so)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const error = await sendUserUpdate(update({ disabled: true }), 'tok').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect((error as GoogleApiError).code).toBe('NETWORK_ERROR')
  })

  it('can send to the emulator by changing root', async () => {
    const seen = stub(() => Response.json({}))
    const emulator = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/'

    await sendUserUpdate(update({ disabled: true }), 'owner', emulator)

    expect(seen[0]?.url).toBe(`${emulator}projects/firexport-test/accounts:update`)
  })
})
