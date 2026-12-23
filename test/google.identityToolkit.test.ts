import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAuthWrite, sendIdentityToolkit } from '../entrypoints/background/google/identityToolkit'
import { AUTH_USERS_PER_REQUEST, deniedReasonOf, fromMessageError, GoogleApiError } from '../utils/googleApi'
import type { AuthUserInfo, AuthUsersWriteRequest } from '../utils/googleApi'

// This is a regression test. It asserts the background side of the Authentication import (2026-10-12), Identity Toolkit
// v1 `accounts:batchCreate`, as the correct behavior. It is the specification of a new feature: the destination is the
// one project in the path, the body is exactly `{ users, allowOverwrite: false, sanityCheck: true }`, and users are
// rebuilt from an allow list, with nothing sent when an unknown field (password hash, tenant, overwrite) shows up. From
// the response only the per-user failures are picked, and the reason of a 403 is put in front of the detail text. The
// same day the built body was sent unchanged to the Auth emulator (firebase-tools 15.12.0, `demo-firexport`,
// `Bearer owner`) to confirm that it is accepted (a one-off script, not in the repository). The emulator did not stop
// unknown fields or 1001 users. What stops them is this code.

const TARGET = { projectId: 'firexport-test' }
const ROOT = 'https://identitytoolkit.googleapis.com/v1/'

afterEach(() => {
  vi.unstubAllGlobals()
})

function write(users: unknown[], extra: Record<string, unknown> = {}, target: unknown = TARGET) {
  return buildAuthWrite(target as any, { op: 'batchCreate', users, ...extra } as AuthUsersWriteRequest)
}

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

const FULL: AuthUserInfo = {
  localId: 'uid-1',
  email: 'a@example.com',
  emailVerified: true,
  displayName: 'Ada',
  photoUrl: 'https://example.com/a.png',
  phoneNumber: '+821012345678',
  disabled: false,
  customAttributes: '{"role":"admin","tier":2}',
  createdAt: '1724457600000',
  lastLoginAt: '1724457600001',
  providerUserInfo: [
    { providerId: 'google.com', rawId: '1098', email: 'a@gmail.com', displayName: 'Ada', photoUrl: 'https://x/p.png' },
  ],
  mfaInfo: [
    {
      mfaEnrollmentId: 'enr-1',
      displayName: 'Personal phone',
      phoneInfo: '+16505551234',
      enrolledAt: '2017-09-22T01:49:58.000Z',
    },
  ],
}

describe('buildAuthWrite: path and body', () => {
  it('one POST to the project path, the body is exactly users, allowOverwrite:false and sanityCheck:true, and there are no headers', () => {
    const call = write([FULL, { localId: 'uid-2' }])

    expect(call.method).toBe('POST')
    expect(call.path).toBe('projects/firexport-test/accounts:batchCreate')
    expect(call.query.toString()).toBe('')
    expect(call.headers).toBeUndefined()
    expect(call.body).toEqual({ users: [FULL, { localId: 'uid-2' }], allowOverwrite: false, sanityCheck: true })
    expect(Object.keys(call.body ?? {})).toEqual(['users', 'allowOverwrite', 'sanityCheck'])
  })

  it('encodes a domain-scoped project (`example.com:p`) as a path segment', () => {
    expect(write([{ localId: 'u' }], {}, { projectId: 'example.com:p' }).path).toBe(
      'projects/example.com%3Ap/accounts:batchCreate',
    )
  })

  it('the quota project header is turned on in one place only (the default of the third argument)', () => {
    const call = buildAuthWrite(TARGET, { op: 'batchCreate', users: [{ localId: 'u' }] }, true)

    expect(call.headers).toEqual({ 'X-Goog-User-Project': 'firexport-test' })
  })

  it('rebuilds the user as a new object: undefined fields are dropped and the key order is that of the allow list', () => {
    const input = { email: 'b@example.com', displayName: undefined, localId: 'u' }
    const call = write([input])
    const [user] = (call.body as { users: AuthUserInfo[] }).users

    expect(user).toEqual({ localId: 'u', email: 'b@example.com' })
    expect(user).not.toBe(input)
    expect(Object.keys(user ?? {})).toEqual(['localId', 'email'])
    expect(JSON.stringify(call.body)).not.toContain('displayName')
  })

  it('the built request goes through structuredClone (it is the value that came in the message)', () => {
    expect(() => structuredClone(write([FULL]).body)).not.toThrow()
  })
})

describe('buildAuthWrite: destination', () => {
  it.each([['a/b'], ['..'], [''], ['-x'], ['x'.repeat(129)], ['a b'], ['a?b'], [42], [undefined]])(
    'does not send for the project %j',
    (projectId) => {
      expect(detail(() => write([{ localId: 'u' }], {}, { projectId }))).toBe(invalid('bad project id'))
    },
  )

  it('does not send without a target or with another field in it: a tenant cannot be reached', () => {
    expect(detail(() => buildAuthWrite(undefined as any, { op: 'batchCreate', users: [{ localId: 'u' }] }))).toBe(
      invalid('bad project id'),
    )
    expect(detail(() => write([{ localId: 'u' }], {}, null))).toBe(invalid('bad project id'))
    expect(detail(() => write([{ localId: 'u' }], {}, { ...TARGET, tenantId: 't-1' }))).toBe(
      invalid('unknown target field tenantId'),
    )
  })
})

describe('buildAuthWrite: request fields', () => {
  it.each([
    'allowOverwrite',
    'sanityCheck',
    'tenantId',
    'targetProjectId',
    'delegatedProjectNumber',
    'hashAlgorithm',
    'signerKey',
    'saltSeparator',
    'rounds',
    'memoryCost',
    'argon2Parameters',
  ])('does not send when the request has %s', (field) => {
    expect(detail(() => write([{ localId: 'u' }], { [field]: field === 'allowOverwrite' ? false : 'x' }))).toBe(
      invalid(`unknown request field ${field}`),
    )
  })

  it('batchCreate is the only op', () => {
    expect(detail(() => buildAuthWrite(TARGET, { op: 'batchDelete', users: [] } as any))).toBe(
      invalid('unknown auth write op'),
    )
    expect(detail(() => buildAuthWrite(TARGET, { users: [{ localId: 'u' }] } as any))).toBe(
      invalid('unknown auth write op'),
    )
    expect(detail(() => buildAuthWrite(TARGET, null as any))).toBe(invalid('unknown auth write op'))
  })

  it(`takes 1..${AUTH_USERS_PER_REQUEST} users: splitting a larger number is the caller's job`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ localId: `u${i}` }))

    expect(detail(() => write([]))).toBe(invalid('users must be 1..1000'))
    expect(detail(() => write(many(1001)))).toBe(invalid('users must be 1..1000'))
    expect(detail(() => buildAuthWrite(TARGET, { op: 'batchCreate', users: 'u' } as any))).toBe(
      invalid('users must be 1..1000'),
    )
    expect((write(many(1000)).body as { users: unknown[] }).users).toHaveLength(1000)
  })

  it('does not send the same localId twice in one request: Google refuses the whole request with a 400', () => {
    expect(detail(() => write([{ localId: 'a' }, { localId: 'b' }, { localId: 'a' }]))).toBe(
      invalid('user 2: duplicate localId'),
    )
  })
})

describe('buildAuthWrite: user fields', () => {
  it('localId is required and is a string of 1 to 128 characters', () => {
    expect(detail(() => write([{ email: 'a@example.com' }]))).toBe(invalid('user 0: bad localId'))
    expect(detail(() => write([{ localId: '' }]))).toBe(invalid('user 0: bad localId'))
    expect(detail(() => write([{ localId: 7 }]))).toBe(invalid('user 0: bad localId'))
    expect(detail(() => write([{ localId: 'x'.repeat(129) }]))).toBe(invalid('user 0: bad localId'))
    expect(detail(() => write([{ localId: 'x'.repeat(128) }]))).toBe('no throw')
    // It is not trimmed: leading and trailing spaces are part of the UID.
    expect((write([{ localId: ' u ' }]).body as any).users[0].localId).toBe(' u ')
  })

  it.each([
    'uid',
    'photoURL',
    'customClaims',
    'passwordHash',
    'salt',
    'rawPassword',
    'validSince',
    'tenantId',
    'passwordUpdatedAt',
    'initialEmail',
    'providerData',
    'multiFactor',
  ])('does not send the unknown field %s, and the error carries only its name', (field) => {
    const secret = 'secret-value-123'
    const text = detail(() => write([{ localId: 'u' }, { localId: 'v', [field]: secret }]))

    expect(text).toBe(invalid(`user 1: unknown field ${field}`))
    expect(text).not.toContain(secret)
  })

  it('a __proto__ field in JSON is an unknown field too', () => {
    expect(detail(() => write([JSON.parse('{"localId":"u","__proto__":{"x":1}}')]))).toBe(
      invalid('user 0: unknown field __proto__'),
    )
  })

  it('a user must be an object', () => {
    for (const user of [null, 'u', ['u'], 1]) {
      expect(detail(() => write([user]))).toBe(invalid('user 0: not an object'))
    }
  })

  it('a text field is a non-empty string and a boolean field is a boolean: the caller converts the string "true"', () => {
    for (const field of ['email', 'displayName', 'photoUrl', 'phoneNumber']) {
      expect(detail(() => write([{ localId: 'u', [field]: '' }]))).toBe(invalid(`user 0: bad ${field}`))
      expect(detail(() => write([{ localId: 'u', [field]: 1 }]))).toBe(invalid(`user 0: bad ${field}`))
    }

    for (const field of ['emailVerified', 'disabled']) {
      expect(detail(() => write([{ localId: 'u', [field]: 'true' }]))).toBe(invalid(`user 0: bad ${field}`))
      expect(detail(() => write([{ localId: 'u', [field]: false }]))).toBe('no throw')
    }
  })

  it('createdAt and lastLoginAt are strings of epoch milliseconds', () => {
    for (const field of ['createdAt', 'lastLoginAt']) {
      for (const bad of [1724457600000, '', '17e11', '-1', '1.5', '2024-08-24T00:00:00Z', '1'.repeat(17)]) {
        expect(detail(() => write([{ localId: 'u', [field]: bad }]))).toBe(invalid(`user 0: bad ${field}`))
      }

      expect(detail(() => write([{ localId: 'u', [field]: '0' }]))).toBe('no throw')
    }
  })

  it('customAttributes is the text of a JSON object of at most 1000 characters', () => {
    const bad = ['', 'x', '[]', '[1]', 'null', '1', '"s"', '{', { role: 'admin' }]

    for (const value of bad) {
      expect(detail(() => write([{ localId: 'u', customAttributes: value }]))).toBe(
        invalid('user 0: bad customAttributes'),
      )
    }

    const at = (length: number) => `{"k":"${'x'.repeat(length - 8)}"}`

    expect(at(1000)).toHaveLength(1000)
    expect(detail(() => write([{ localId: 'u', customAttributes: at(1000) }]))).toBe('no throw')
    expect(detail(() => write([{ localId: 'u', customAttributes: at(1001) }]))).toBe(
      invalid('user 0: bad customAttributes'),
    )
    expect(detail(() => write([{ localId: 'u', customAttributes: '{}' }]))).toBe('no throw')
  })

  it('providerUserInfo: up to 50, providerId and rawId are required, and other fields (phoneNumber, federatedId) are not accepted', () => {
    const provider = (i: number) => ({ providerId: 'google.com', rawId: `r${i}` })

    expect(
      detail(() => write([{ localId: 'u', providerUserInfo: Array.from({ length: 50 }, (_, i) => provider(i)) }])),
    ).toBe('no throw')
    expect(
      detail(() => write([{ localId: 'u', providerUserInfo: Array.from({ length: 51 }, (_, i) => provider(i)) }])),
    ).toBe(invalid('user 0: bad providerUserInfo'))
    expect(detail(() => write([{ localId: 'u', providerUserInfo: provider(0) }]))).toBe(
      invalid('user 0: bad providerUserInfo'),
    )
    expect(detail(() => write([{ localId: 'u', providerUserInfo: [provider(0), { providerId: 'github.com' }] }]))).toBe(
      invalid('user 0: providerUserInfo 1: bad rawId'),
    )
    expect(detail(() => write([{ localId: 'u', providerUserInfo: [{ rawId: 'r' }] }]))).toBe(
      invalid('user 0: providerUserInfo 0: bad providerId'),
    )
    expect(detail(() => write([{ localId: 'u', providerUserInfo: [{ ...provider(0), phoneNumber: '+1' }] }]))).toBe(
      invalid('user 0: providerUserInfo 0: unknown field phoneNumber'),
    )
    expect(detail(() => write([{ localId: 'u', providerUserInfo: [{ ...provider(0), federatedId: 'f' }] }]))).toBe(
      invalid('user 0: providerUserInfo 0: unknown field federatedId'),
    )
    expect(detail(() => write([{ localId: 'u', providerUserInfo: ['google.com'] }]))).toBe(
      invalid('user 0: providerUserInfo 0: not an object'),
    )
  })

  it('mfaInfo: up to 5, phone factors only (phoneInfo required), enrolledAt is RFC 3339', () => {
    const factor = (i: number) => ({ phoneInfo: `+1650555123${i}` })

    expect(detail(() => write([{ localId: 'u', mfaInfo: Array.from({ length: 5 }, (_, i) => factor(i)) }]))).toBe(
      'no throw',
    )
    expect(detail(() => write([{ localId: 'u', mfaInfo: Array.from({ length: 6 }, (_, i) => factor(i)) }]))).toBe(
      invalid('user 0: bad mfaInfo'),
    )
    expect(detail(() => write([{ localId: 'u', mfaInfo: [{ mfaEnrollmentId: 'e' }] }]))).toBe(
      invalid('user 0: mfaInfo 0: bad phoneInfo'),
    )
    expect(detail(() => write([{ localId: 'u', mfaInfo: [{ ...factor(0), totpInfo: {} }] }]))).toBe(
      invalid('user 0: mfaInfo 0: unknown field totpInfo'),
    )
    expect(
      detail(() => write([{ localId: 'u', mfaInfo: [{ ...factor(0), emailInfo: { emailAddress: 'a@b.c' } }] }])),
    ).toBe(invalid('user 0: mfaInfo 0: unknown field emailInfo'))

    for (const enrolledAt of [
      '2017-09-22',
      'yesterday',
      '2017-09-22T01:49:58',
      '2017-13-40T99:99:99Z',
      1506044998000,
    ]) {
      expect(detail(() => write([{ localId: 'u', mfaInfo: [{ ...factor(0), enrolledAt }] }]))).toBe(
        invalid('user 0: mfaInfo 0: bad enrolledAt'),
      )
    }

    for (const enrolledAt of ['2017-09-22T01:49:58Z', '2017-09-22T01:49:58.123456789Z', '2017-09-22T10:49:58+09:00']) {
      expect(detail(() => write([{ localId: 'u', mfaInfo: [{ ...factor(0), enrolledAt }] }]))).toBe('no throw')
    }
  })
})

describe('sendIdentityToolkit', () => {
  type Seen = { url: string; init: RequestInit }

  function stub(response: () => Response | Promise<Response>): Seen[] {
    const seen: Seen[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: RequestInit = {}) => {
        seen.push({ url: String(url), init })
        return response()
      }),
    )

    return seen
  }

  async function failure(response: () => Response): Promise<GoogleApiError> {
    stub(response)

    return sendIdentityToolkit(write([{ localId: 'u' }]), 'tok').catch((e) => e)
  }

  it('sends the Bearer token and a JSON body, and returns only index and message of the per-user failures', async () => {
    const seen = stub(() =>
      Response.json({
        kind: 'identitytoolkit#UploadAccountResponse',
        error: [
          { index: 0, message: 'localId belongs to an existing account - can not overwrite.', extra: 1 },
          { index: 2 },
          { index: -1, message: 'dropped' },
          { message: 'no index' },
        ],
      }),
    )

    expect(await sendIdentityToolkit(write([{ localId: 'a' }, { localId: 'b' }, { localId: 'c' }]), 'tok')).toEqual({
      error: [
        { index: 0, message: 'localId belongs to an existing account - can not overwrite.' },
        { index: 2, message: '' },
      ],
    })
    expect(seen[0]?.url).toBe(`${ROOT}projects/firexport-test/accounts:batchCreate`)
    expect(seen[0]?.init).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    })
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({
      users: [{ localId: 'a' }, { localId: 'b' }, { localId: 'c' }],
      allowOverwrite: false,
      sanityCheck: true,
    })
  })

  it('is an empty object without failures (error missing or empty): kind is dropped', async () => {
    stub(() => Response.json({ kind: 'identitytoolkit#UploadAccountResponse' }))
    expect(await sendIdentityToolkit(write([{ localId: 'a' }]), 'tok')).toEqual({})

    stub(() => Response.json({ error: [] }))
    expect(await sendIdentityToolkit(write([{ localId: 'a' }]), 'tok')).toEqual({})

    stub(() => Response.json({ error: 'nope' }))
    expect(await sendIdentityToolkit(write([{ localId: 'a' }]), 'tok')).toEqual({})
  })

  it('can send to the emulator by changing root', async () => {
    const seen = stub(() => Response.json({}))
    const emulator = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/'

    await sendIdentityToolkit(write([{ localId: 'a' }]), 'owner', emulator)

    expect(seen[0]?.url).toBe(`${emulator}projects/firexport-test/accounts:batchCreate`)
  })

  it('a 400 for the whole request keeps its text: the DUPLICATE_* code stays at the front', async () => {
    const error = await failure(() =>
      Response.json(
        { error: { code: 400, message: 'DUPLICATE_EMAIL : a@example.com', status: 'INVALID_ARGUMENT' } },
        { status: 400 },
      ),
    )

    expect(error).toBeInstanceOf(GoogleApiError)
    expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', detail: 'DUPLICATE_EMAIL : a@example.com' })
    expect(deniedReasonOf(error)).toBeNull()
  })

  it.each(['ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'SERVICE_DISABLED', 'USER_PROJECT_DENIED', 'IAM_PERMISSION_DENIED'])(
    'puts the ErrorInfo reason %s of a 403 in front of the detail text, where it can still be read across the message boundary',
    async (reason) => {
      const error = await failure(() =>
        Response.json(
          {
            error: {
              code: 403,
              message: 'Request had insufficient authentication scopes.',
              status: 'PERMISSION_DENIED',
              details: [
                { '@type': 'type.googleapis.com/google.rpc.Help', links: [] },
                { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' },
              ],
            },
          },
          { status: 403 },
        ),
      )

      expect(error).toMatchObject({
        code: 'PERMISSION_DENIED',
        detail: `${reason}: Request had insufficient authentication scopes.`,
      })
      expect(deniedReasonOf(error)).toBe(reason)
      expect(deniedReasonOf(fromMessageError({ name: error.name, message: error.message }))).toBe(reason)
    },
  )

  it('without a reason, or with one that does not look like a name, the detail is the text of Google unchanged, and outside a 403 no reason is added', async () => {
    const forbidden = (details: unknown) =>
      failure(() =>
        Response.json({ error: { code: 403, message: 'nope', status: 'PERMISSION_DENIED', details } }, { status: 403 }),
      )

    expect((await forbidden(undefined)).detail).toBe('nope')
    expect(
      (await forbidden([{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'has: colon' }])).detail,
    ).toBe('nope')
    expect((await forbidden([{ reason: 'SERVICE_DISABLED' }])).detail).toBe('nope')

    const unauthenticated = await failure(() =>
      Response.json(
        {
          error: {
            code: 401,
            message: 'missing',
            status: 'UNAUTHENTICATED',
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'CREDENTIALS_MISSING' }],
          },
        },
        { status: 401 },
      ),
    )

    expect(unauthenticated).toMatchObject({ code: 'UNAUTHENTICATED', detail: 'missing' })

    // Without a text, only the reason.
    const bare = await failure(() =>
      Response.json(
        { error: { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }] } },
        { status: 403 },
      ),
    )

    expect(bare).toMatchObject({ code: 'PERMISSION_DENIED', detail: 'SERVICE_DISABLED' })
    expect(deniedReasonOf(bare)).toBe('SERVICE_DISABLED')
    // An unknown reason stays in the text but is not one of the four that the screen tells apart.
    expect(
      deniedReasonOf(await forbidden([{ '@type': 'x/google.rpc.ErrorInfo', reason: 'BILLING_DISABLED' }])),
    ).toBeNull()
  })

  it('a network or CORS failure is NETWORK_ERROR, and a 2xx that is not JSON throws too', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    expect((await sendIdentityToolkit(write([{ localId: 'u' }]), 't').catch((e) => e)).code).toBe('NETWORK_ERROR')

    expect((await failure(() => new Response('not json', { status: 200 }))).code).toBe('HTTP_200')
    expect((await failure(() => new Response('<html>bad gateway</html>', { status: 502 }))).code).toBe('HTTP_502')
  })
})
