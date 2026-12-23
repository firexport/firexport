/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  accountsLookupProjectOf,
  accountsQueryProjectOf,
  authFetchInterceptor,
  authUsersMissOf,
  authXhrInterceptor,
} from '../entrypoints/interceptor/auth.interceptor'
import { firestoreFetchInterceptor, firestoreXhrInterceptor } from '../entrypoints/interceptor/firestore.interceptor'
import type { CommonReq, FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// What the Export of Authentication > Users (2026-09-29) added to the interceptor: a bridge that **filters** the
// response of `POST https://identitytoolkit.clients6.google.com/v1/projects/{p}/accounts:query`, with which the console
// fills the user table, and passes it to the content script. **This is a regression test**: it asserts the correct
// behavior, and is not a characterization test that freezes the current one.
//
// Widening this bridge was approved on three conditions, and the tests here guard those three.
// - The match: the host, POST, and a path that is **exactly** `/v1/projects/{p}/accounts:query`. On the same host,
//   `/v2/projects/{p}/config` returns the project's scrypt `signerKey` in plain text and `/admin/v2/...` returns the
//   `clientSecret` of the providers. If the match becomes loose, those go out with `'*'`. That is why those two in the
//   rejection table even have `userInfo` planted in the response (to see that the path check stops them, not the shape
//   check).
// - The message shape: **exactly two** keys (`authUsersProject`, `authUsers`). It does not carry `passwordHash`,
//   `salt`, `rawPassword` or unknown fields, nor the headers (`Authorization`), the query string (the API key), the
//   request body (the email typed in the search box is in `expression`, measured) or the status code.
// - A failed request (not 2xx, or status 0 for a dropped connection) and a count-only response (`{recordsCount}`) carry
//   **nothing**, and the message of a parse error (which quotes the input) is not logged either.
// - 2026-12-21, a third approved shape (detecting console changes): a list lookup that is 2xx but could not be read as
//   an array of users carries only `{ point: 'auth_users_unparsed', shape }` under **one** key
//   (`firexportConsoleMiss`). shape is the top-level key names of the response (no values) or a type name: no input
//   text, project, request body, status or headers. The version before that asserted that an unreadable response
//   "carries nothing", so this expectation was changed on purpose.
//
// And the wiring: the fetch wrapper in index.ts gives **the same clone** to the Firestore interceptor and to this one.
// If the premise breaks that only one of them reads it because the hosts differ, one of them dies silently with
// `body used already`. The tests check within a single test that both send their own message.
//
// 2026-09-30: the allowlist was widened with `passwordUpdatedAt` (when the password was changed, a number in the
// response → a string) and `expireTime` (when an anonymous account is deleted), for the user details card and the two
// columns of advanced. The version before that had `passwordUpdatedAt` in FORBIDDEN and asserted that `expireTime` of
// the real u15 is absent, so this expectation was changed on purpose. The other forbidden fields (`passwordHash`,
// `salt`, `rawPassword`, `federatedId`, `screenName`, `tenantId`, unknown fields) are still FORBIDDEN.
//
// The fixtures (test/fixtures/auth-users/) are the page of 17 seeded users of `firexport-test` from 2026-09-29. That
// capture has no `passwordHash`, so the filtered fields are checked with a hand-planted response (PLANTED_RESPONSE).
// **Not proved here**: whether the console keeps calling this host and path, and the shape of the fetch branch (never
// seen in the real console).

const HOST = 'identitytoolkit.clients6.google.com'
const PROJECT = 'firexport-test'
const QUERY_PATH = `/v1/projects/${PROJECT}/accounts:query`

// The shape of the query string of the measured URL. The key value is a planted fake: `AIza` must not appear anywhere
// in a message.
const SEARCH = '?alt=json&key=AIzaSyPlanted-not-a-real-key_000'
const SECRET_HEADERS = {
  Authorization: 'SAPISIDHASH 1727136000_planted-secret-hash',
  'X-Goog-AuthUser': 'planted-authuser-7',
}

// The text of the search box (an end user's email) is in `expression` of the request body (measured). The shape inside
// `expression` is hand-made: the captured body is from a page without a search, so it is `expression: []`.
const SEARCHED_EMAIL = 'searched-person@planted-query.invalid'
const PLANTED_REQUEST = JSON.stringify({
  limit: '50',
  offset: '0',
  sortBy: 'CREATED_AT',
  order: 'DESC',
  expression: [{ email: SEARCHED_EMAIL }],
})

// A response planted with the fields that must be filtered out. Every such value starts with `PLANTED_`, so if that
// text is not in the serialized message, all of them were left out.
const PLANTED_RESPONSE = JSON.stringify({
  recordsCount: '2',
  userInfo: [
    {
      localId: 'uid-a',
      email: 'a@fx-seed.invalid',
      displayName: 'User A',
      emailVerified: true,
      disabled: false,
      createdAt: '1787544969000',
      lastLoginAt: '1788166800000',
      validSince: '1790666620',
      passwordHash: 'PLANTED_HASH_UkVEQUNURUQ=',
      salt: 'PLANTED_SALT_c2FsdA==',
      rawPassword: 'PLANTED_RAW_PASSWORD',
      // A field that is copied since 2026-09-30: when it arrives as a number, it becomes a string (PLANTED_USER_A).
      passwordUpdatedAt: 1787544969000,
      federatedId: 'PLANTED_USER_FEDERATED_ID',
      screenName: 'PLANTED_USER_SCREEN_NAME',
      plantedUnknownKey: 'PLANTED_UNKNOWN_VALUE',
      providerUserInfo: [
        {
          providerId: 'password',
          rawId: 'a@fx-seed.invalid',
          email: 'a@fx-seed.invalid',
          federatedId: 'PLANTED_FEDERATED_ID',
          screenName: 'PLANTED_SCREEN_NAME',
        },
      ],
      mfaInfo: [{ mfaEnrollmentId: 'factor-a', totpInfo: { sharedSecretKey: 'PLANTED_TOTP_SECRET' } }],
    },
    {
      localId: 'uid-b',
      phoneNumber: '+15005550001',
      disabled: true,
      tenantId: 'PLANTED_TENANT',
      // A field that is copied since 2026-09-30.
      expireTime: '2026-10-29T07:23:40.089Z',
    },
  ],
})

/** The whole shape of PLANTED_RESPONSE after filtering. */
const PLANTED_USER_A = {
  localId: 'uid-a',
  email: 'a@fx-seed.invalid',
  displayName: 'User A',
  emailVerified: true,
  disabled: false,
  createdAt: '1787544969000',
  lastLoginAt: '1788166800000',
  validSince: '1790666620',
  passwordUpdatedAt: '1787544969000',
  providerUserInfo: [{ providerId: 'password', rawId: 'a@fx-seed.invalid', email: 'a@fx-seed.invalid' }],
  mfaInfo: [{ mfaEnrollmentId: 'factor-a', totp: true }],
}
const PLANTED_USER_B = {
  localId: 'uid-b',
  phoneNumber: '+15005550001',
  disabled: true,
  expireTime: '2026-10-29T07:23:40.089Z',
}
const PLANTED_USERS = [PLANTED_USER_A, PLANTED_USER_B]

// Changed on purpose on 2026-09-30: `passwordUpdatedAt` was taken out (it is copied now). The field names
// `federatedId`, `screenName` and `tenantId` are also checked by name, separately from their values (`PLANTED_`).
const FORBIDDEN = [
  'PLANTED_',
  'passwordHash',
  'salt',
  'rawPassword',
  'federatedId',
  'screenName',
  'tenantId',
  'plantedUnknownKey',
  SEARCHED_EMAIL,
  'expression',
  'recordsCount',
  'key=',
  'AIza',
  'SAPISIDHASH',
  ...Object.values(SECRET_HEADERS),
]

// The body of a failed response. Hand-made in the usual error shape of Google APIs.
const ERROR_TEXT = '{"error":{"code":400,"message":"PLANTED_ERROR_MESSAGE","status":"INVALID_ARGUMENT"}}'
// A response that cannot be read. The parse error message quotes this text, so it must not appear in the log either.
const MALFORMED_TEXT = '{"userInfo":[{"localId":"uid-a","passwordHash":"PLANTED_MALFORMED_HASH"'
// The response shape of the count-only request the console sends to the same path.
const COUNT_ONLY_TEXT = '{"recordsCount":"67"}'
// The body of that count-only request, in the measured shape (see the comment of readAuthUserRecords in
// utils/authUsers.ts).
const COUNT_ONLY_REQUEST = '{"returnUserInfo":false}'

/** The message that reports a console change (2026-12-21). One key, with only the name of the point and the shape. */
function missMessage(shape: string) {
  return { firexportConsoleMiss: { point: 'auth_users_unparsed', shape } }
}

// 2026-11-28: the console's own inline "Add user" form creates the user with `/v1/accounts:signUp`, reads that user
// right away with `/v1/accounts:lookup` and puts it at the top of the table (measured with resource timing; the list
// lookup is not called again). The path has no project, so `targetProjectId` in the body is read. The PLANTED_ bodies
// and responses below are **hand-made**, to plant the fields to be filtered and the email being looked up (`email` in
// the body: the console never sent it, but REST accepts the field). The real one is `accounts-lookup-after-signup.*`,
// captured the same day in the fixed build (one user created by the console: body
// `{ targetProjectId, localId: [uid] }`, response `{ kind, users: [UserInfo] }`). That capture was taken with
// `passwordHash` and `passwordUpdatedAt` masked, so only those two values were put in by hand (a planted text, and a
// number as measured in the list lookup, with the same value as createdAt).
const LOOKUP_PATH = '/v1/accounts:lookup'
const LOOKED_UP_EMAIL = 'looked-up-by-email@planted-lookup.invalid'
const PLANTED_LOOKUP_REQUEST = JSON.stringify({
  targetProjectId: PROJECT,
  localId: ['uid-a'],
  email: [LOOKED_UP_EMAIL],
})
const PLANTED_LOOKUP_RESPONSE = JSON.stringify({
  kind: 'identitytoolkit#GetAccountInfoResponse',
  users: JSON.parse(PLANTED_RESPONSE).userInfo,
})
// When no user is found, there is no `users` (REST).
const LOOKUP_NOT_FOUND_TEXT = '{"kind":"identitytoolkit#GetAccountInfoResponse"}'
const FORBIDDEN_LOOKUP = [LOOKED_UP_EMAIL, 'targetProjectId', 'GetAccountInfoResponse', '"kind"']

// In the happy-dom environment import.meta.url is not a file path. Read relative to process.cwd().
function fixture(dir: string, name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/${dir}/${name}`), 'utf8')
}

const REAL_REQUEST = fixture('auth-users', 'accounts-query-offset50.request.json')
const REAL_RESPONSE = fixture('auth-users', 'accounts-query-offset50.response.json')

// The Firestore side that goes through the same fetch wrapper (an editor run): to check that the clone is shared.
const PIPELINE_HOST = 'firestore.clients6.google.com'
const PIPELINE_PATH = `/v1/projects/${PROJECT}/databases/enerprise-mode/documents:executePipeline`
const PIPELINE_REQUEST = fixture('execute-pipeline', 'native-fx-types.request.json')
const PIPELINE_RESPONSE = fixture('execute-pipeline', 'native-fx-types.response.json')

function req(over: Partial<CommonReq> = {}): CommonReq {
  return { host: HOST, path: QUERY_PATH, search: SEARCH, method: 'POST', headers: { ...SECRET_HEADERS }, ...over }
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { ...req(), body: PLANTED_REQUEST, ...over }
}

function xhrRes(over: Partial<XhrRes> = {}): XhrRes {
  return {
    response: PLANTED_RESPONSE,
    responseText: PLANTED_RESPONSE,
    responseType: 'text',
    status: 200,
    statusText: 'OK',
    ...over,
  }
}

function fetchReq(over: Partial<FetchReq> = {}): FetchReq {
  return { ...req(), body: PLANTED_REQUEST, ...over }
}

// A stub with only what the interceptors look at in a Response. text and getReader are spies, so that "it was not read"
// can be asserted.
function fetchRes(status: number, text: string) {
  const textSpy = vi.fn(async () => text)
  const getReader = vi.fn()
  const res = { status, ok: status >= 200 && status < 300, text: textSpy, body: { getReader } } as unknown as Response

  return { res, textSpy, getReader }
}

let posted: any[]
let targets: unknown[]

beforeEach(() => {
  posted = []
  targets = []
  vi.spyOn(window, 'postMessage').mockImplementation((data: any, target?: any) => {
    posted.push(data)
    targets.push(target)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function authMessage(users: unknown, project = PROJECT) {
  return { authUsersProject: project, authUsers: users }
}

function expectNothingForbidden() {
  const serialized = JSON.stringify(posted)

  for (const forbidden of FORBIDDEN) {
    expect(serialized).not.toContain(forbidden)
  }
}

// A negative assertion ("nothing is sent") cannot use waitFor, so this waits one macrotask tick (the same as
// interceptor.patch.test.ts).
async function flushAsync() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('accountsQueryProjectOf', () => {
  it('gives the project ID for the measured request (POST, identitytoolkit.clients6, /v1/projects/{p}/accounts:query)', () => {
    expect(accountsQueryProjectOf(req())).toBe(PROJECT)
  })

  it.each([['POST'], ['post'], ['Post']])('matches method %s too: case-insensitive', (method) => {
    expect(accountsQueryProjectOf(req({ method }))).toBe(PROJECT)
  })

  it('the query string and the headers are not used for the match', () => {
    expect(accountsQueryProjectOf(req({ search: '', headers: {} }))).toBe(PROJECT)
  })

  it.each([
    ['my%2Dproject', 'my-project'],
    ['%ED%94%84', '프'],
    ['plain-id', 'plain-id'],
  ])('decodes the percent-encoded project %s (%s)', (encoded, decoded) => {
    expect(accountsQueryProjectOf(req({ path: `/v1/projects/${encoded}/accounts:query` }))).toBe(decoded)
  })

  it.each<[string, Partial<CommonReq>]>([
    ['GET', { method: 'GET' }],
    ['PUT', { method: 'PUT' }],
    ['the host of the seed harness (identitytoolkit.googleapis.com)', { host: 'identitytoolkit.googleapis.com' }],
    ['Firestore host', { host: PIPELINE_HOST }],
    ['console.firebase.google.com', { host: 'console.firebase.google.com' }],
    ['the project config (/v2/projects/p/config, which has signerKey)', { path: '/v2/projects/p/config' }],
    [
      'the provider config (/admin/v2/projects/p/defaultSupportedIdpConfigs, which has clientSecret)',
      { path: '/admin/v2/projects/p/defaultSupportedIdpConfigs' },
    ],
    ['accounts:lookup', { path: '/v1/projects/p/accounts:lookup' }],
    ['accounts:batchGet', { path: '/v1/projects/p/accounts:batchGet' }],
    ['accounts:update', { path: '/v1/projects/p/accounts:update' }],
    ['a verb with a suffix (accounts:queryX)', { path: '/v1/projects/p/accounts:queryX' }],
    ['a path with a trailing /', { path: '/v1/projects/p/accounts:query/' }],
    ['a path with more segments after it', { path: '/v1/projects/p/accounts:query/more' }],
    ['a path with more segments before projects', { path: '/v1/x/projects/p/accounts:query' }],
    ['a version other than v1 (v1beta1)', { path: '/v1beta1/projects/p/accounts:query' }],
    ['a path with an empty project segment', { path: '/v1/projects//accounts:query' }],
    ['a tenant path', { path: '/v1/projects/p/tenants/t/accounts:query' }],
    ['accounts:query without a project', { path: '/v1/accounts:query' }],
  ])('gives null for %s', (_label, over) => {
    expect(accountsQueryProjectOf(req(over))).toBeNull()
  })

  it.each([['%E0%A4%A'], ['%'], ['%ZZ']])(
    'a project with broken percent encoding (%s) gives null and does not throw',
    (encoded) => {
      const bad = req({ path: `/v1/projects/${encoded}/accounts:query` })

      expect(() => accountsQueryProjectOf(bad)).not.toThrow()
      expect(accountsQueryProjectOf(bad)).toBeNull()
    },
  )
})

describe('authUsersMissOf — 2026-12-21', () => {
  const fixture = (name: string) => JSON.parse(readFileSync(resolve(__dirname, 'fixtures/auth-users', name), 'utf8'))

  it('the real request and response (offset 50) are not a console change: a readable response gives null even when called on its own', () => {
    const request = JSON.stringify(fixture('accounts-query-offset50.request.json'))
    const response = fixture('accounts-query-offset50.response.json')

    expect(authUsersMissOf(request, response)).toBeNull()
    // The same request, but it went past the end and only the count came back: normal.
    expect(authUsersMissOf(request, { recordsCount: '10' })).toBeNull()
    // The same request, but there is no array although users remain: the console changed.
    expect(authUsersMissOf(request, { recordsCount: '67', users: [] })).toBe('recordsCount,users')
  })
})

describe('authXhrInterceptor', () => {
  it('200: carries only two keys, the filtered users and the project, and targetOrigin is *', async () => {
    await authXhrInterceptor(xhrReq(), xhrRes())

    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(Object.keys(posted.at(0)).sort()).toEqual(['authUsers', 'authUsersProject'])
    expect(targets).toEqual(['*'])
  })

  it('passwordHash, salt, rawPassword, unknown fields, the searched email of the request body, the headers and the API key are nowhere in the message', async () => {
    await authXhrInterceptor(xhrReq(), xhrRes())

    expect(posted).toHaveLength(1)
    expectNothingForbidden()
  })

  it('carries passwordUpdatedAt (a number) as a string and expireTime as is: fields copied since 2026-09-30', async () => {
    await authXhrInterceptor(xhrReq(), xhrRes())

    const [a, b] = posted.at(0).authUsers
    expect(a.passwordUpdatedAt).toBe('1787544969000')
    expect(b.expireTime).toBe('2026-10-29T07:23:40.089Z')
  })

  it("with responseType 'json', uses the parsed response: responseText is '' (readResponseText in index.ts)", async () => {
    await authXhrInterceptor(
      xhrReq(),
      xhrRes({ responseType: 'json', response: JSON.parse(PLANTED_RESPONSE), responseText: '' }),
    )

    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expectNothingForbidden()
  })

  it('carries a percent-encoded project decoded', async () => {
    await authXhrInterceptor(xhrReq({ path: '/v1/projects/my%2Dproject/accounts:query' }), xhrRes())

    expect(posted).toStrictEqual([authMessage(PLANTED_USERS, 'my-project')])
  })

  // Changed on purpose on 2026-09-30: this used to be "only the allowed fields, so there is no expireTime". The
  // expireTime of u15 is now included.
  it('the real response (17 seeded users) keeps all 17, and carries the expireTime of the anonymous u15 too', async () => {
    await authXhrInterceptor(
      xhrReq({ body: REAL_REQUEST }),
      xhrRes({ response: REAL_RESPONSE, responseText: REAL_RESPONSE }),
    )

    expect(posted).toHaveLength(1)
    const users = posted.at(0).authUsers
    expect(users).toHaveLength(17)
    expect(users.map((user: any) => user.localId)).toEqual(
      JSON.parse(REAL_RESPONSE).userInfo.map((user: any) => user.localId),
    )
    expect(users.find((user: any) => user.localId === 'fx-seed-u15-anonymous')).toStrictEqual({
      localId: 'fx-seed-u15-anonymous',
      emailVerified: false,
      validSince: '1790666620',
      disabled: false,
      lastLoginAt: '1788166800000',
      createdAt: '1787544969000',
      expireTime: '2026-10-29T07:23:40.089Z',
    })
    expect(users.filter((user: any) => 'expireTime' in user).map((user: any) => user.localId)).toEqual([
      'fx-seed-u15-anonymous',
    ])
    expect(JSON.stringify(posted)).not.toContain('federatedId')
  })

  it('carries an empty userInfo too: it is a page without users (not the same as a count-only response)', async () => {
    const empty = '{"recordsCount":"0","userInfo":[]}'

    await authXhrInterceptor(xhrReq(), xhrRes({ response: empty, responseText: empty }))

    expect(posted).toStrictEqual([authMessage([])])
  })

  it.each<[number, boolean]>([
    [199, false],
    [200, true],
    [204, true],
    [299, true],
    [300, false],
    [400, false],
    [401, false],
    [500, false],
    [0, false],
  ])('status %i: sends when it is 2xx and sends nothing otherwise (%s)', async (status, ok) => {
    await authXhrInterceptor(xhrReq(), xhrRes({ status }))

    expect(posted).toStrictEqual(ok ? [authMessage(PLANTED_USERS)] : [])
  })

  it('carries neither the response body nor the status of a failed request (400): there is no message', async () => {
    await authXhrInterceptor(xhrReq(), xhrRes({ status: 400, response: ERROR_TEXT, responseText: ERROR_TEXT }))

    expect(posted).toEqual([])
  })

  it('an unreadable response carries only one console change message (without input text), and the parse error (which quotes the input) is not logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(
      authXhrInterceptor(xhrReq(), xhrRes({ response: MALFORMED_TEXT, responseText: MALFORMED_TEXT })),
    ).resolves.toBeUndefined()

    expect(posted).toStrictEqual([missMessage('null')])
    expect(targets).toEqual(['*'])
    expect(JSON.stringify(posted)).not.toContain('PLANTED')
    expect(log).not.toHaveBeenCalled()
  })

  it.each([
    ['the response of a count-only request ({recordsCount})', COUNT_ONLY_REQUEST, COUNT_ONLY_TEXT],
    ['a project without users ({})', PLANTED_REQUEST, '{}'],
    ['a page past the end (offset ≥ recordsCount)', JSON.stringify({ offset: '100', limit: '50' }), COUNT_ONLY_TEXT],
    ['a request whose body could not be read', 'not json', COUNT_ONLY_TEXT],
  ])('%s carries nothing: it is normal', async (_label, body, text) => {
    await authXhrInterceptor(xhrReq({ body }), xhrRes({ response: text, responseText: text }))

    expect(posted).toEqual([])
  })

  it.each([
    [
      'users were requested but only the count came back (the day the array name changes)',
      COUNT_ONLY_TEXT,
      'recordsCount',
    ],
    ['a response whose userInfo is not an array', '{"userInfo":{"localId":"x"}}', 'userInfo'],
    ['a JSON array', '[]', '[empty]'],
    ['JSON null', 'null', 'null'],
    ['an empty string', '', 'null'],
  ])('carries only one console change message: %s', async (_label, text, shape) => {
    await authXhrInterceptor(xhrReq(), xhrRes({ response: text, responseText: text }))

    expect(posted).toStrictEqual([missMessage(shape)])
  })

  it("with responseType 'json' and a null response (JSON the browser could not read), carries only one console change message", async () => {
    await authXhrInterceptor(xhrReq(), xhrRes({ responseType: 'json', response: null, responseText: '' }))

    expect(posted).toStrictEqual([missMessage('null')])
  })

  it('does not count a failed request (400) as a console change', async () => {
    await authXhrInterceptor(xhrReq(), xhrRes({ status: 400, response: '[]', responseText: '[]' }))

    expect(posted).toEqual([])
  })

  it('the project config GET (/v2/projects/p/config) does not carry signerKey, even when the response has userInfo', async () => {
    const config = JSON.stringify({
      signIn: { email: { enabled: true } },
      hashConfig: { algorithm: 'SCRYPT', signerKey: 'PLANTED_SIGNER_KEY', saltSeparator: 'PLANTED_SALT_SEP' },
      userInfo: [{ localId: 'PLANTED_LEAK' }],
    })

    await authXhrInterceptor(
      xhrReq({ method: 'GET', path: '/v2/projects/p/config', body: null }),
      xhrRes({ response: config, responseText: config }),
    )
    await authXhrInterceptor(
      xhrReq({ path: '/v2/projects/p/config' }),
      xhrRes({ response: config, responseText: config }),
    )

    expect(posted).toEqual([])
  })

  it('the provider config (/admin/v2/…) does not carry clientSecret, even when the response has userInfo', async () => {
    const idp = JSON.stringify({
      defaultSupportedIdpConfigs: [{ name: 'google.com', clientId: 'id', clientSecret: 'PLANTED_CLIENT_SECRET' }],
      userInfo: [{ localId: 'PLANTED_LEAK' }],
    })

    for (const method of ['GET', 'POST']) {
      await authXhrInterceptor(
        xhrReq({ method, path: '/admin/v2/projects/p/defaultSupportedIdpConfigs', body: null }),
        xhrRes({ response: idp, responseText: idp }),
      )
    }

    expect(posted).toEqual([])
  })

  it('the same response on a tenant path or on googleapis.com carries nothing either', async () => {
    await authXhrInterceptor(xhrReq({ path: '/v1/projects/p/tenants/t/accounts:query' }), xhrRes())
    await authXhrInterceptor(xhrReq({ host: 'identitytoolkit.googleapis.com' }), xhrRes())

    expect(posted).toEqual([])
  })
})

describe('authFetchInterceptor (a branch never seen in the real console)', () => {
  it('reads a 2xx once with text() and sends the same shape as XHR, without touching the body stream', async () => {
    const { res, textSpy, getReader } = fetchRes(200, PLANTED_RESPONSE)

    await authFetchInterceptor(fetchReq(), res)

    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(targets).toEqual(['*'])
    expect(textSpy).toHaveBeenCalledTimes(1)
    expect(getReader).not.toHaveBeenCalled()
    expectNothingForbidden()
  })

  it.each([[199], [300], [400], [500], [0]])('status %i: does not read the body and sends nothing', async (status) => {
    const { res, textSpy } = fetchRes(status, ERROR_TEXT)

    await authFetchInterceptor(fetchReq(), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<FetchReq>]>([
    ['a Firestore editor run', { host: PIPELINE_HOST, path: PIPELINE_PATH, body: PIPELINE_REQUEST }],
    ['the project config', { method: 'GET', path: '/v2/projects/p/config', body: null }],
    ['GET accounts:query', { method: 'GET' }],
  ])('does not read the body for %s: the same clone is shared with the Firestore interceptor', async (_label, over) => {
    const { res, textSpy, getReader } = fetchRes(200, PLANTED_RESPONSE)

    await authFetchInterceptor(fetchReq(over), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
    expect(getReader).not.toHaveBeenCalled()
  })

  it('a count-only response carries nothing and an unreadable one carries only one console change message, with no log', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await authFetchInterceptor(fetchReq({ body: COUNT_ONLY_REQUEST }), fetchRes(200, COUNT_ONLY_TEXT).res)
    expect(posted).toEqual([])

    await authFetchInterceptor(fetchReq(), fetchRes(200, MALFORMED_TEXT).res)
    expect(posted).toStrictEqual([missMessage('null')])
    expect(JSON.stringify(posted)).not.toContain('PLANTED')
    expect(log).not.toHaveBeenCalled()
  })
})

describe('accountsLookupProjectOf — 2026-11-28', () => {
  function lookupReq(over: Partial<XhrReq> = {}): XhrReq {
    return { ...req({ path: LOOKUP_PATH }), body: PLANTED_LOOKUP_REQUEST, ...over }
  }

  it('POST identitytoolkit.clients6 /v1/accounts:lookup gives targetProjectId of the body', () => {
    expect(accountsLookupProjectOf(lookupReq())).toBe(PROJECT)
  })

  it.each([['POST'], ['post']])('method %s matches too', (method) => {
    expect(accountsLookupProjectOf(lookupReq({ method }))).toBe(PROJECT)
  })

  it('the query string and the headers are not used for the match', () => {
    expect(accountsLookupProjectOf(lookupReq({ search: '', headers: {} }))).toBe(PROJECT)
  })

  it.each<[string, Partial<XhrReq>]>([
    ['GET', { method: 'GET' }],
    ['the host of the seed harness (identitytoolkit.googleapis.com)', { host: 'identitytoolkit.googleapis.com' }],
    ['a lookup with the project in the path (never seen in the console)', { path: '/v1/projects/p/accounts:lookup' }],
    ['accounts:signUp (its response has idToken)', { path: '/v1/accounts:signUp' }],
    ['accounts:delete', { path: '/v1/accounts:delete' }],
    ['accounts:update', { path: '/v1/accounts:update' }],
    ['accounts:query without a project', { path: '/v1/accounts:query' }],
    ['a verb with a suffix (accounts:lookupX)', { path: '/v1/accounts:lookupX' }],
    ['a path with a trailing /', { path: '/v1/accounts:lookup/' }],
    ['a version other than v1 (v1beta1)', { path: '/v1beta1/accounts:lookup' }],
    ['the project config (/v2/projects/p/config)', { path: '/v2/projects/p/config' }],
  ])('gives null for %s', (_label, over) => {
    expect(accountsLookupProjectOf(lookupReq(over))).toBeNull()
  })

  it.each<[string, unknown]>([
    ['no body (null)', null],
    ['no body (undefined)', undefined],
    ['URLSearchParams', new URLSearchParams({ targetProjectId: PROJECT })],
    ['Blob', new Blob([PLANTED_LOOKUP_REQUEST])],
    ['a body without targetProjectId', JSON.stringify({ localId: ['uid-a'] })],
    ['an empty targetProjectId', JSON.stringify({ targetProjectId: '' })],
    ['a numeric targetProjectId', JSON.stringify({ targetProjectId: 7 })],
    ['an array body', JSON.stringify([{ targetProjectId: PROJECT }])],
    [
      'a tenant (tenantId is present)',
      JSON.stringify({ targetProjectId: PROJECT, tenantId: 't-1', localId: ['uid-a'] }),
    ],
    ['the JSON text null', 'null'],
  ])('gives null for %s', (_label, body) => {
    expect(accountsLookupProjectOf(lookupReq({ body: body as XhrReq['body'] }))).toBeNull()
  })

  it('an unreadable body gives null without throwing, and the input is not logged', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const bad = lookupReq({ body: `{"targetProjectId":"${PROJECT}","email":["${LOOKED_UP_EMAIL}"]` })

    expect(() => accountsLookupProjectOf(bad)).not.toThrow()
    expect(accountsLookupProjectOf(bad)).toBeNull()
    expect(log).not.toHaveBeenCalled()
  })
})

describe('accounts:lookup response, 2026-11-28', () => {
  function lookupXhrReq(over: Partial<XhrReq> = {}): XhrReq {
    return { ...req({ path: LOOKUP_PATH }), body: PLANTED_LOOKUP_REQUEST, ...over }
  }

  function lookupXhrRes(text = PLANTED_LOOKUP_RESPONSE, over: Partial<XhrRes> = {}): XhrRes {
    return xhrRes({ response: text, responseText: text, ...over })
  }

  function expectNothingForbiddenForLookup() {
    expectNothingForbidden()
    const serialized = JSON.stringify(posted)

    for (const forbidden of FORBIDDEN_LOOKUP) {
      expect(serialized).not.toContain(forbidden)
    }
  }

  it('XHR 200: the same two keys as accounts:query, with users filtered by the same allowlist, and targetOrigin is *', async () => {
    await authXhrInterceptor(lookupXhrReq(), lookupXhrRes())

    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(Object.keys(posted.at(0)).sort()).toEqual(['authUsers', 'authUsersProject'])
    expect(targets).toEqual(['*'])
  })

  it('the email looked up in the body, targetProjectId, kind, passwordHash, the headers and the API key are nowhere in the message', async () => {
    await authXhrInterceptor(lookupXhrReq(), lookupXhrRes())

    expect(posted).toHaveLength(1)
    expectNothingForbiddenForLookup()
  })

  it("uses the parsed response when responseType is 'json'", async () => {
    await authXhrInterceptor(
      lookupXhrReq(),
      lookupXhrRes('', { responseType: 'json', response: JSON.parse(PLANTED_LOOKUP_RESPONSE) }),
    )

    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expectNothingForbiddenForLookup()
  })

  it.each([
    ['a response with no user found ({ kind })', 200, LOOKUP_NOT_FOUND_TEXT],
    ['a response that came as userInfo (lookup reads only users)', 200, PLANTED_RESPONSE],
    ['400', 400, ERROR_TEXT],
    ['a dropped request (status 0)', 0, ''],
    ['an unreadable response', 200, MALFORMED_TEXT],
  ])('carries nothing for %s', async (_label, status, text) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await authXhrInterceptor(lookupXhrReq(), lookupXhrRes(text, { status }))

    expect(posted).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  it('does not carry users that come on the accounts:query path: each path reads only its own array', async () => {
    await authXhrInterceptor(xhrReq(), lookupXhrRes())

    expect(posted).toEqual([])
  })

  it('does not look at the response when the body gives no project (a tenant)', async () => {
    await authXhrInterceptor(
      lookupXhrReq({ body: JSON.stringify({ targetProjectId: PROJECT, tenantId: 't-1' }) }),
      lookupXhrRes(),
    )

    expect(posted).toEqual([])
  })

  it('fetch 2xx: carries the same shape (a branch never seen in the real console)', async () => {
    const { res, textSpy } = fetchRes(200, PLANTED_LOOKUP_RESPONSE)

    await authFetchInterceptor({ ...req({ path: LOOKUP_PATH }), body: PLANTED_LOOKUP_REQUEST }, res)

    expect(textSpy).toHaveBeenCalledTimes(1)
    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expectNothingForbiddenForLookup()
  })

  it('does not read the response when the fetch body is not a string', async () => {
    const { res, textSpy } = fetchRes(200, PLANTED_LOOKUP_RESPONSE)

    await authFetchInterceptor({ ...req({ path: LOOKUP_PATH }), body: new Blob([PLANTED_LOOKUP_REQUEST]) }, res)

    expect(textSpy).not.toHaveBeenCalled()
    expect(posted).toEqual([])
  })

  it('the real one (a single user created by the console): that user is carried with only the allowed fields, without federatedId, passwordHash and kind', async () => {
    const realRequest = fixture('auth-users', 'accounts-lookup-after-signup.request.json')
    const realResponse = fixture('auth-users', 'accounts-lookup-after-signup.response.json')

    expect(accountsLookupProjectOf({ ...req({ path: LOOKUP_PATH }), body: realRequest })).toBe(PROJECT)

    await authXhrInterceptor(
      { ...req({ path: LOOKUP_PATH }), body: realRequest },
      xhrRes({ response: realResponse, responseText: realResponse }),
    )

    expect(posted).toStrictEqual([
      authMessage([
        {
          localId: 'IhMBc4ae5LY1pDypsTnWqGfeKwA3',
          email: 'fx-probe-add2@fx-seed.invalid',
          emailVerified: false,
          disabled: false,
          createdAt: '1795857174219',
          validSince: '1795857174',
          passwordUpdatedAt: '1795857174219',
          providerUserInfo: [
            { providerId: 'password', rawId: 'fx-probe-add2@fx-seed.invalid', email: 'fx-probe-add2@fx-seed.invalid' },
          ],
        },
      ]),
    ])
    const serialized = JSON.stringify(posted)
    expect(serialized).not.toContain('PLANTED_LOOKUP_HASH')
    expect(serialized).not.toContain('federatedId')
    expect(serialized).not.toContain('GetAccountInfoResponse')
    expect(serialized).not.toContain('targetProjectId')
  })
})

describe("the two interceptors send no message for each other's requests", () => {
  it('the Firestore interceptor sends nothing for accounts:query (XHR and fetch)', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes())
    const { res, textSpy, getReader } = fetchRes(200, PLANTED_RESPONSE)
    await firestoreFetchInterceptor(fetchReq(), res)

    expect(posted).toEqual([])
    expect(textSpy).not.toHaveBeenCalled()
    expect(getReader).not.toHaveBeenCalled()
  })

  it('the auth interceptor sends nothing for a Firestore request, even when the response has userInfo', async () => {
    const lookalike = JSON.stringify({ userInfo: [{ localId: 'PLANTED_LEAK' }] })
    const over = { host: PIPELINE_HOST, path: `/v1/projects/${PROJECT}/accounts:query` }

    await authXhrInterceptor(xhrReq(over), xhrRes({ response: lookalike, responseText: lookalike }))
    await authXhrInterceptor(
      xhrReq({ host: PIPELINE_HOST, path: PIPELINE_PATH, body: PIPELINE_REQUEST }),
      xhrRes({ response: PIPELINE_RESPONSE, responseText: PIPELINE_RESPONSE }),
    )

    expect(posted).toEqual([])
  })
})

// Goes through the real patch (entrypoints/interceptor/index.ts). The FakeXhr approach of interceptor.pipeline.test.ts
// is kept separately in this file: the patch changes XMLHttpRequest.prototype in place, so each test puts a disposable
// fake class in the global and restores the original global at the end. What is checked here is the **wiring**: that
// loadend and the fetch wrapper call this interceptor, that the headers, query string and request body do not leak into
// the message, and that both interceptors survive while sharing the same clone with the Firestore one.
describe('through the real patch: interceptor/index.ts', () => {
  const QUERY_URL = `https://${HOST}${QUERY_PATH}${SEARCH}`
  const PIPELINE_URL = `https://${PIPELINE_HOST}${PIPELINE_PATH}${SEARCH}`

  let realFetch: typeof window.fetch
  let RealXMLHttpRequest: typeof XMLHttpRequest

  beforeEach(() => {
    realFetch = window.fetch
    RealXMLHttpRequest = globalThis.XMLHttpRequest
  })

  afterEach(() => {
    window.fetch = realFetch
    globalThis.XMLHttpRequest = RealXMLHttpRequest
  })

  function makeFakeXhr() {
    class FakeXhr {
      response: unknown = null
      responseText = ''
      responseType: XMLHttpRequestResponseType = ''
      status = 0
      statusText = ''
      loadendListeners: Array<() => void> = []

      fireLoadend() {
        for (const listener of this.loadendListeners) {
          listener()
        }
      }
    }

    const proto = FakeXhr.prototype as any
    proto.open = vi.fn()
    proto.setRequestHeader = vi.fn()
    proto.send = vi.fn()
    proto.addEventListener = function (this: FakeXhr, type: string, listener: () => void) {
      if (type === 'loadend') {
        this.loadendListeners.push(listener)
      }
    }

    const originals = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send }

    return { FakeXhr, originals }
  }

  async function loadPatched(fetchImpl: (...args: any[]) => Promise<Response> = async () => new Response('')) {
    const fetchMock = vi.fn(fetchImpl)
    window.fetch = fetchMock as unknown as typeof window.fetch

    const { FakeXhr, originals } = makeFakeXhr()
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest

    vi.resetModules()
    const script = (await import('../entrypoints/interceptor/index')).default
    script.main()

    return { fetchMock, FakeXhr, originals }
  }

  // In the order the console does it: open → headers → send. The response is filled in right before loadend.
  function runXhr(FakeXhr: new () => any, url: string | URL, body: unknown, method = 'POST', responseType = 'text') {
    const xhr = new FakeXhr()
    xhr.open(method, url)
    for (const [name, value] of Object.entries(SECRET_HEADERS)) {
      xhr.setRequestHeader(name, value)
    }
    xhr.responseType = responseType
    xhr.send(body)

    return xhr
  }

  function respond(xhr: any, status: number, text: string) {
    xhr.status = status
    xhr.statusText = status === 200 ? 'OK' : ''
    xhr.response = text
    xhr.responseText = text
    xhr.fireLoadend()
  }

  /** A fake fetch that picks the response by the URL of the resource it was given. Every call gives a new Response. */
  function routeByUrl(routes: Record<string, () => Response>) {
    return async (resource: RequestInfo | URL) => {
      const url = resource instanceof Request ? resource.url : String(resource)
      const host = new URL(url).host
      const route = routes[host]

      return route ? route() : new Response('')
    }
  }

  it('XHR loadend 200: one message with two keys, without the headers, the API key, the email of the request body or the fields to filter', async () => {
    const { FakeXhr, originals } = await loadPatched()

    const xhr = runXhr(FakeXhr, QUERY_URL, PLANTED_REQUEST)
    expect(originals.send.mock.calls.at(0)?.[0]).toBe(PLANTED_REQUEST)
    expect(posted).toEqual([])

    respond(xhr, 200, PLANTED_RESPONSE)

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(targets).toEqual(['*'])
    expectNothingForbidden()
  })

  it("XHR responseType 'json' is read from res.response, without touching responseText", async () => {
    const { FakeXhr } = await loadPatched()

    const xhr = runXhr(FakeXhr, new URL(QUERY_URL), PLANTED_REQUEST, 'post', 'json')
    let responseTextReads = 0
    Object.defineProperty(xhr, 'responseText', {
      configurable: true,
      get(): string {
        responseTextReads += 1
        throw new DOMException("Failed to read the 'responseText' property", 'InvalidStateError')
      },
    })
    xhr.status = 200
    xhr.statusText = 'OK'
    xhr.response = JSON.parse(PLANTED_RESPONSE)
    xhr.fireLoadend()

    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(responseTextReads).toBe(0)
    expectNothingForbidden()
  })

  it.each([
    ['400', 400, ERROR_TEXT, PLANTED_REQUEST, []],
    ['a dropped request (status 0)', 0, '', PLANTED_REQUEST, []],
    ['a count-only response', 200, COUNT_ONLY_TEXT, COUNT_ONLY_REQUEST, []],
    // 2026-12-21: an unreadable response gives one console change message (without input text).
    ['an unreadable response', 200, MALFORMED_TEXT, PLANTED_REQUEST, [missMessage('null')]],
  ])('XHR %s: sends no users and does not log the input', async (_label, status, text, body, expected) => {
    const { FakeXhr } = await loadPatched()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    respond(runXhr(FakeXhr, QUERY_URL, body), status, text)

    await flushAsync()
    expect(posted).toStrictEqual(expected)
    expect(log).not.toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toContain('PLANTED_MALFORMED_HASH')
  })

  it('the XHR project config GET and provider config GET send nothing: signerKey and clientSecret', async () => {
    const { FakeXhr } = await loadPatched()
    const config = JSON.stringify({
      hashConfig: { signerKey: 'PLANTED_SIGNER_KEY', saltSeparator: 'PLANTED_SALT_SEP' },
      userInfo: [{ localId: 'PLANTED_LEAK' }],
    })
    const idp = JSON.stringify({
      defaultSupportedIdpConfigs: [{ clientSecret: 'PLANTED_CLIENT_SECRET' }],
      userInfo: [{ localId: 'PLANTED_LEAK' }],
    })

    respond(runXhr(FakeXhr, `https://${HOST}/v2/projects/p/config${SEARCH}`, null, 'GET'), 200, config)
    respond(
      runXhr(FakeXhr, `https://${HOST}/admin/v2/projects/p/defaultSupportedIdpConfigs${SEARCH}`, null, 'GET'),
      200,
      idp,
    )

    await flushAsync()
    expect(posted).toEqual([])
  })

  it('XHR: with editor runs and user lookups going back and forth on one page, each sends just its own message', async () => {
    const { FakeXhr } = await loadPatched()

    respond(runXhr(FakeXhr, PIPELINE_URL, PIPELINE_REQUEST), 200, PIPELINE_RESPONSE)
    respond(runXhr(FakeXhr, QUERY_URL, PLANTED_REQUEST), 200, PLANTED_RESPONSE)

    await vi.waitFor(() => expect(posted).toHaveLength(2))
    const auth = posted.filter((message) => 'authUsers' in message)
    const pipeline = posted.filter((message) => 'firestorePipelineText' in message)
    expect(auth).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(pipeline).toHaveLength(1)
    expect(pipeline.at(0)).toMatchObject({ firestorePipelineStatus: 200, firestorePipelineText: PIPELINE_RESPONSE })
    expect(Object.keys(pipeline.at(0)).some((key) => key.startsWith('auth'))).toBe(false)
  })

  it('fetch 200 (string URL): the same shape, and the caller reads the original response untouched', async () => {
    const response = new Response(PLANTED_RESPONSE, { status: 200 })
    await loadPatched(async () => response)

    const result = await window.fetch(QUERY_URL, { method: 'POST', body: PLANTED_REQUEST, headers: SECRET_HEADERS })

    expect(result).toBe(response)
    await expect(result.text()).resolves.toBe(PLANTED_RESPONSE)
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(targets).toEqual(['*'])
    expectNothingForbidden()
  })

  it('the same shape when fetch gets a Request instance', async () => {
    await loadPatched(async () => new Response(PLANTED_RESPONSE, { status: 200 }))

    const request = new Request(QUERY_URL, { method: 'POST', body: PLANTED_REQUEST, headers: SECRET_HEADERS })
    const result = await window.fetch(request)

    await expect(result.text()).resolves.toBe(PLANTED_RESPONSE)
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted).toStrictEqual([authMessage(PLANTED_USERS)])
    expectNothingForbidden()
  })

  it.each([
    ['400', 400, ERROR_TEXT, PLANTED_REQUEST, []],
    ['a count-only response', 200, COUNT_ONLY_TEXT, COUNT_ONLY_REQUEST, []],
    // 2026-12-21: an unreadable response gives one console change message (without input text).
    ['an unreadable response', 200, MALFORMED_TEXT, PLANTED_REQUEST, [missMessage('null')]],
  ])('fetch %s: sends no users and does not log the input', async (_label, status, text, body, expected) => {
    const response = new Response(text, { status })
    await loadPatched(async () => response)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const result = await window.fetch(QUERY_URL, { method: 'POST', body, headers: SECRET_HEADERS })

    expect(result).toBe(response)
    await expect(result.text()).resolves.toBe(text)
    await flushAsync()
    expect(posted).toStrictEqual(expected)
    expect(log).not.toHaveBeenCalled()
  })

  it('the fetch project config GET sends nothing', async () => {
    const config = JSON.stringify({
      hashConfig: { signerKey: 'PLANTED_SIGNER_KEY' },
      userInfo: [{ localId: 'PLANTED_LEAK' }],
    })
    await loadPatched(async () => new Response(config, { status: 200 }))

    await window.fetch(`https://${HOST}/v2/projects/p/config${SEARCH}`, { headers: SECRET_HEADERS })

    await flushAsync()
    expect(posted).toEqual([])
  })

  it('fetch: an editor run and a user lookup in one test, where both send their own message while sharing the same clone', async () => {
    await loadPatched(
      routeByUrl({
        [HOST]: () => new Response(PLANTED_RESPONSE, { status: 200 }),
        [PIPELINE_HOST]: () => new Response(PIPELINE_RESPONSE, { status: 200 }),
      }),
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const [pipelineResult, authResult] = await Promise.all([
      window.fetch(PIPELINE_URL, { method: 'POST', body: PIPELINE_REQUEST, headers: SECRET_HEADERS }),
      window.fetch(new Request(QUERY_URL, { method: 'POST', body: PLANTED_REQUEST, headers: SECRET_HEADERS })),
    ])

    await vi.waitFor(() => expect(posted).toHaveLength(2))
    const auth = posted.filter((message) => 'authUsers' in message)
    const pipeline = posted.filter((message) => 'firestorePipelineText' in message)
    expect(auth).toStrictEqual([authMessage(PLANTED_USERS)])
    expect(pipeline).toHaveLength(1)
    expect(pipeline.at(0)).toMatchObject({ firestorePipelineStatus: 200, firestorePipelineText: PIPELINE_RESPONSE })
    // If one side had read the clone first and the other had died with 'body used', there would be a log here.
    expect(log).not.toHaveBeenCalled()
    // What belongs to the caller is intact in both.
    await expect(pipelineResult.text()).resolves.toBe(PIPELINE_RESPONSE)
    await expect(authResult.text()).resolves.toBe(PLANTED_RESPONSE)
  })

  // 2026-11-28: the `cache_miss` of Authentication occurred after this sequence (the console's own "Add user" →
  // export). Before the fix only the two users of the list lookup were carried, and the new user never reached this
  // tab. The signUp response (a hand-made shape, with idToken and refreshToken) is not carried.
  it("XHR: in the sequence list lookup → the console's signUp → lookup, the new user is carried and the tokens of signUp are not", async () => {
    const { FakeXhr } = await loadPatched()
    const signUpBody = JSON.stringify({
      targetProjectId: PROJECT,
      email: 'new@fx-seed.invalid',
      password: 'PLANTED_PASSWORD',
    })
    const signUpResponse = JSON.stringify({
      kind: 'identitytoolkit#SignupNewUserResponse',
      localId: 'uid-new',
      email: 'new@fx-seed.invalid',
      idToken: 'PLANTED_ID_TOKEN',
      refreshToken: 'PLANTED_REFRESH_TOKEN',
      expiresIn: '3600',
    })
    const newUser = {
      localId: 'uid-new',
      email: 'new@fx-seed.invalid',
      passwordHash: 'PLANTED_NEW_HASH',
      emailVerified: false,
      passwordUpdatedAt: 1795855000000,
      providerUserInfo: [
        {
          providerId: 'password',
          federatedId: 'PLANTED_NEW_FEDERATED',
          email: 'new@fx-seed.invalid',
          rawId: 'new@fx-seed.invalid',
        },
      ],
      validSince: '1795855000',
      disabled: false,
      createdAt: '1795855000000',
    }
    const lookupBody = JSON.stringify({ targetProjectId: PROJECT, localId: ['uid-new'] })
    const lookupResponse = JSON.stringify({ kind: 'identitytoolkit#GetAccountInfoResponse', users: [newUser] })

    respond(runXhr(FakeXhr, QUERY_URL, PLANTED_REQUEST), 200, PLANTED_RESPONSE)
    respond(runXhr(FakeXhr, `https://${HOST}/v1/accounts:signUp${SEARCH}`, signUpBody), 200, signUpResponse)
    respond(runXhr(FakeXhr, `https://${HOST}${LOOKUP_PATH}${SEARCH}`, lookupBody), 200, lookupResponse)

    await vi.waitFor(() => expect(posted).toHaveLength(2))
    expect(posted.at(0)).toStrictEqual(authMessage(PLANTED_USERS))
    expect(posted.at(1)).toStrictEqual(
      authMessage([
        {
          localId: 'uid-new',
          email: 'new@fx-seed.invalid',
          emailVerified: false,
          disabled: false,
          createdAt: '1795855000000',
          validSince: '1795855000',
          passwordUpdatedAt: '1795855000000',
          providerUserInfo: [{ providerId: 'password', rawId: 'new@fx-seed.invalid', email: 'new@fx-seed.invalid' }],
        },
      ]),
    )
    expect(targets).toEqual(['*', '*'])
    expectNothingForbidden()
    expect(JSON.stringify(posted)).not.toContain('SignupNewUserResponse')
  })
})

// The interceptor and the receiving side (app.content/auth/capture.ts) do not import each other and are connected only
// by the message key names. If one side's key changes alone, the unit tests of both stay green while the advanced
// export is stuck on "the list has not arrived yet". So the message the interceptor **really sent** is fed to the
// receiving side as is.
describe('the key contract with the receiving side: auth/capture.ts', () => {
  async function loadCapture() {
    vi.resetModules()

    const capture = await import('../entrypoints/app.content/auth/capture')
    capture.resetCapturedAuthUsers()

    return capture
  }

  it('the planted response: storing the sent message gives back the filtered records by UID', async () => {
    const { saveAuthUsers, capturedAuthUser, countCapturedAuthUsers } = await loadCapture()

    await authXhrInterceptor(xhrReq(), xhrRes())
    saveAuthUsers(posted.at(0), {} as any)

    expect(countCapturedAuthUsers(PROJECT)).toBe(2)
    expect(capturedAuthUser(PROJECT, 'uid-a')).toStrictEqual(PLANTED_USER_A)
    expect(capturedAuthUser(PROJECT, 'uid-b')).toStrictEqual(PLANTED_USER_B)
    expect(capturedAuthUser('other-project', 'uid-a')).toBeUndefined()
  })

  // The sending side (readAuthUserRecords) **converts** `totpInfo` to `totp: true` and `emailInfo.emailAddress` to
  // `emailAddress`, and the receiving side (capture.ts) filters once more with the same function. In the first version
  // the receiving side looked only at the original names, so the marks of TOTP and email second factors disappeared
  // when crossing the bridge (this test caught it, 2026-09-29). The filtering function must be idempotent on its own
  // output.
  it('TOTP and email second factors survive crossing the bridge', async () => {
    const { saveAuthUsers, capturedAuthUser } = await loadCapture()
    const response = JSON.stringify({
      userInfo: [
        {
          localId: 'uid-mfa',
          mfaInfo: [
            { mfaEnrollmentId: 'totp-1', totpInfo: {} },
            { mfaEnrollmentId: 'email-1', emailInfo: { emailAddress: 'mfa@fx-seed.invalid' } },
            { totpInfo: {} },
          ],
        },
      ],
    })

    await authXhrInterceptor(xhrReq(), xhrRes({ response, responseText: response }))
    saveAuthUsers(posted.at(0), {} as any)

    expect(capturedAuthUser(PROJECT, 'uid-mfa')?.mfaInfo).toStrictEqual([
      { mfaEnrollmentId: 'totp-1', totp: true },
      { mfaEnrollmentId: 'email-1', emailAddress: 'mfa@fx-seed.invalid' },
      { totp: true },
    ])
  })

  it('the real response (17 seeded users): the claims string of u13 and the second factor of u14 stay as they are', async () => {
    const { saveAuthUsers, capturedAuthUser, countCapturedAuthUsers } = await loadCapture()

    await authXhrInterceptor(
      xhrReq({ body: REAL_REQUEST }),
      xhrRes({ response: REAL_RESPONSE, responseText: REAL_RESPONSE }),
    )
    saveAuthUsers(posted.at(0), {} as any)

    expect(countCapturedAuthUsers(PROJECT)).toBe(17)
    expect(capturedAuthUser(PROJECT, 'fx-seed-u13-claims')?.customAttributes).toBe('{"role":"admin","tier":2}')
    expect(capturedAuthUser(PROJECT, 'fx-seed-u14-mfa')?.mfaInfo).toStrictEqual([
      {
        phoneInfo: '+15005550414',
        mfaEnrollmentId: 'fx-seed-u14-factor',
        displayName: '업무 전화',
        enrolledAt: '2026-08-24T04:16:09Z',
      },
    ])
    expect(capturedAuthUser(PROJECT, 'fx-seed-u03-disabled')?.disabled).toBe(true)
    // A field that crosses the bridge since 2026-09-30.
    expect(capturedAuthUser(PROJECT, 'fx-seed-u15-anonymous')?.expireTime).toBe('2026-10-29T07:23:40.089Z')
  })

  it('a message sent by lookup is received under the same keys too, and is added next to the records from the list lookup (2026-11-28)', async () => {
    const { saveAuthUsers, capturedAuthUser, countCapturedAuthUsers } = await loadCapture()
    const added = JSON.stringify({
      kind: 'identitytoolkit#GetAccountInfoResponse',
      users: [{ localId: 'uid-new', email: 'new@fx-seed.invalid' }],
    })

    await authXhrInterceptor(xhrReq(), xhrRes())
    await authXhrInterceptor(
      { ...req({ path: LOOKUP_PATH }), body: JSON.stringify({ targetProjectId: PROJECT, localId: ['uid-new'] }) },
      xhrRes({ response: added, responseText: added }),
    )
    for (const message of posted) {
      saveAuthUsers(message, {} as any)
    }

    expect(countCapturedAuthUsers(PROJECT)).toBe(3)
    expect(capturedAuthUser(PROJECT, 'uid-new')).toStrictEqual({ localId: 'uid-new', email: 'new@fx-seed.invalid' })
    expect(capturedAuthUser(PROJECT, 'uid-a')).toStrictEqual(PLANTED_USER_A)
  })

  it('a message sent by the fetch branch is received under the same keys too', async () => {
    const { saveAuthUsers, capturedAuthUser } = await loadCapture()

    await authFetchInterceptor(fetchReq(), fetchRes(200, PLANTED_RESPONSE).res)
    saveAuthUsers(posted.at(0), {} as any)

    expect(capturedAuthUser(PROJECT, 'uid-b')).toStrictEqual(PLANTED_USER_B)
    expect(capturedAuthUser(PROJECT, 'uid-a')?.email).toBe('a@fx-seed.invalid')
  })
})
