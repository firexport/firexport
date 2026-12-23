import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { messageHandler } from '../entrypoints/background/message'
import { googleHandler } from '../entrypoints/background/message/google.message'
import { DEFAULT_EXPORT_OPTIONS, toExportOptions } from '../utils/exportOptions'
import { deniedReasonOf, fromMessageError, GoogleApiError, requestGoogleApi } from '../utils/googleApi'
import { DATASTORE, FIREBASE, IDENTITY_TOOLKIT, installFakeGoogle } from './helpers/fakeGoogle'
import type { FakeGoogle } from './helpers/fakeGoogle'

// This is a regression test. It asserts the message boundary of the Google API base (2026-10-12) as the correct
// behavior: a response has no token, reads and writes open no window, a 401 is retried once with a token fetched
// silently, and a message with the wrong shape throws before a token is fetched. Errors get across messageHandler and
// become the same code through `fromMessageError`. What the import inside the console added the same day is also the
// specification of new behavior: the sender check (only the popup, extension pages and the content script in the top
// frame of the console) and `authUsersWrite` (with the scope `firebase` fixed). The same goes for the two of editing a
// user from 2026-10-26 (`authUserRead` and `authUserUpdate`, with the scope `identityToolkit` fixed and the write body
// rebuilt from an allow list; from 2026-10-24 to 10-26 they were `authClaimsRead` and `authClaimsWrite`, which only
// edited claims).

const client = vi.hoisted(() => ({ id: 'test-client.apps.googleusercontent.com' }))

vi.mock('../entrypoints/background/google/clientId', () => ({
  get GOOGLE_OAUTH_CLIENT_ID() {
    return client.id
  },
}))

// INFO: Since 2026-11-06 connecting is signing in: when it finishes, cloud save is signed in (`onGoogleSignedIn`), and
// disconnecting signs it out (`onGoogleDisconnected`). cloudBackup.engine.test.ts covers those two. Here only whether
// they were called is checked.
const engine = vi.hoisted(() => ({
  signedIn: [] as unknown[][],
  disconnected: [] as string[],
  accounts: [] as string[],
  purgeKept: [] as string[],
}))

vi.mock('../entrypoints/background/cloudBackup/engine', () => ({
  onGoogleSignedIn: async (...args: unknown[]) => {
    engine.signedIn.push(args)
  },
  onGoogleDisconnected: async (account: string) => {
    engine.disconnected.push(account)
  },
  readCloudBackupState: async () => ({ accounts: engine.accounts }),
  requestCloudPurgeExcept: async (project: string) => {
    engine.purgeKept.push(project)
  },
}))

const ME = 'me@example.com'
const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'
const DATABASE = 'projects/firexport-test/databases/(default)'
/**
 * The content script in the top frame of the console tab, where the import dialog sends from. The extension ID of
 * fakeBrowser is `test-extension-id`.
 */
const CONSOLE_SENDER = {
  id: 'test-extension-id',
  url: 'https://console.firebase.google.com/project/firexport-test/authentication/users',
  tab: { id: 7 },
  frameId: 0,
} as any
const POPUP_SENDER = { id: 'test-extension-id', url: 'chrome-extension://test-extension-id/popup.html' } as any
const AUTH_TARGET = { projectId: 'firexport-test' }
/** Where the SDK of a script sends to (2026-12-16). */
const FETCH_BASE = 'https://firestore.googleapis.com/v1/projects/firexport-test/databases/(default)/documents'
const AUTH_URL = 'https://identitytoolkit.googleapis.com/v1/projects/firexport-test/accounts:batchCreate'
let sender: any = CONSOLE_SENDER

let google: FakeGoogle

beforeEach(async () => {
  client.id = 'test-client.apps.googleusercontent.com'
  engine.signedIn = []
  engine.disconnected = []
  engine.accounts = []
  engine.purgeKept = []
  sender = CONSOLE_SENDER
  vi.stubEnv('BROWSER', 'chrome')
  google = installFakeGoogle()
  // INFO: Since 2026-11-20 Basic neither reads nor writes without an active project (`google_api_project_unclaimed`:
  // the user confirms and sets it). The other tests in this file work inside the active project (`firexport-test`). The
  // tests about the active project remove it first ("One free project").
  await fakeBrowser.storage.local.set({ googleFreeProject: 'firexport-test' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** Sends through messageHandler: the same `{ data, error }` that the caller gets. */
function route(type: string, data: unknown): Promise<{ data: any; error: { name: string; message: string } | null }> {
  return new Promise((resolve) => {
    messageHandler({ type, data }, sender, resolve)
  })
}

async function connected() {
  google.next.push({ account: ME })
  await googleHandler.googleConnect?.({ scopes: ['firestore'] }, sender)
}

describe('connection', () => {
  it('googleConnect opens a window and returns only the account and the scopes', async () => {
    google.next.push({ account: ME })

    const response = await route('googleConnect', { scopes: ['firestore'] })

    expect(response).toEqual({
      data: { account: ME, scopes: ['firestore'], expiresAt: expect.any(Number) },
      error: null,
    })
    expect(google.flows[0]?.interactive).toBe(true)
  })

  it('accepts scopes by name only: a URL or an unknown name is rejected before a window opens', async () => {
    for (const scopes of [
      ['https://www.googleapis.com/auth/cloud-platform'],
      [FIREBASE],
      [DATASTORE],
      // From 2026-10-24 to 10-26 `cloudPlatform` was a name (the claims dialog; it was narrowed to `identityToolkit`).
      // The last part of the URL is not a name either.
      ['cloudPlatform'],
      // From 2026-10-12 to 10-26 `firebase` was a name (the Authentication import; it was removed when that moved to
      // `identityToolkit`).
      ['firebase'],
      ['identitytoolkit'],
      ['firebaseAuth'],
      'firestore',
    ]) {
      const { error } = await route('googleConnect', { scopes })

      expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_invalid_request' })
    }

    expect(google.flows).toHaveLength(0)
  })

  it('a window that asks for data access also asks for access to the project list (2026-11-18): data access is granted even if that one is left out', async () => {
    const READONLY = 'https://www.googleapis.com/auth/firebase.readonly'
    const requested = (index: number) => (google.flows[index]?.url.searchParams.get('scope') ?? '').split(' ')

    // The user left out only the project list checkbox, so Google grants only datastore.
    google.next.push({ account: ME, scopes: [DATASTORE] })
    expect((await route('googleConnect', { scopes: ['firestore'] })).data.scopes).toEqual(['firestore'])
    expect(requested(0)).toEqual(expect.arrayContaining([DATASTORE, READONLY]))

    google.next.push({ account: ME, scopes: [IDENTITY_TOOLKIT, READONLY] })
    expect((await route('googleConnect', { scopes: ['identityToolkit'], account: ME })).data.scopes).toEqual([
      'identityToolkit',
      'projects',
    ])
    expect(requested(1)).toEqual(expect.arrayContaining([IDENTITY_TOOLKIT, READONLY]))

    // A window that asks only for the project list (the permission row in the popup) asks for nothing else.
    google.next.push({ account: ME, scopes: [READONLY] })
    await route('googleConnect', { scopes: ['projects'], account: ME })
    expect(requested(2)).not.toContain(DATASTORE)
    expect(requested(2)).not.toContain(IDENTITY_TOOLKIT)
    expect(requested(2)).toContain(READONLY)
  })

  it('empty scopes are sign-in only (2026-11-06): the window asks only for openid email profile', async () => {
    google.next.push({ account: ME, scopes: [] })

    const { data } = await route('googleConnect', { scopes: [] })

    expect(data).toEqual({ account: ME, scopes: [], expiresAt: expect.any(Number) })
    expect(google.flows[0]?.url.searchParams.get('scope')).toBe('openid email profile')
  })

  it('when connecting (signing in) finishes, signs in to cloud save with that identity: feature from the console, account from the popup', async () => {
    google.next.push({ account: ME }, { account: ME })

    const { data } = await route('googleConnect', { scopes: ['firestore'], account: ME })
    sender = POPUP_SENDER
    await route('googleConnect', { scopes: ['firestore'] })

    expect(JSON.stringify(data)).not.toContain('token-')
    expect(engine.signedIn).toEqual([
      [{ idToken: expect.any(String), email: ME, name: null }, 'feature'],
      [{ idToken: expect.any(String), email: ME, name: null }, 'account'],
    ])
  })

  it('disconnecting is signing out: it revokes the grant at Google and removes the account from cloud save too', async () => {
    await connected()

    await route('googleDisconnect', { account: ME })

    expect(google.revoked).toEqual(['token-1'])
    expect(engine.disconnected).toEqual([ME])
  })

  it('normalizes the account to lowercase', async () => {
    google.next.push({ account: ME })

    await route('googleConnect', { scopes: ['firestore'], account: ' Me@Example.COM ' })

    expect(google.flows[0]?.url.searchParams.get('login_hint')).toBe(ME)
  })

  it('googleConnections has the availability and the connections, and no token', async () => {
    await connected()

    const { data } = await route('googleConnections', {})

    expect(data).toEqual({
      available: true,
      connections: [{ account: ME, scopes: ['firestore'], expiresAt: expect.any(Number), signedIn: false }],
    })
    expect(JSON.stringify(data)).not.toContain('token-')

    // An account that is turned on in cloud save is a signed-in account (2026-11-06).
    engine.accounts = [ME]
    expect((await route('googleConnections', {})).data.connections[0].signedIn).toBe(true)
  })

  it('without a client ID, available is false and a read is unavailable', async () => {
    client.id = ''

    expect((await route('googleConnections', {})).data).toEqual({ available: false, connections: [] })

    const { error } = await route('firestoreRead', { target: TARGET, request: { op: 'getDocument', path: 'c/d' } })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_unavailable' })
  })

  it('googleDisconnect needs an account', async () => {
    await connected()

    expect((await route('googleDisconnect', {})).error?.message).toBe('google_api_invalid_request: no account')
    expect((await route('googleDisconnect', { account: ME })).data).toEqual({ disconnected: true })
    expect(google.revoked).toEqual(['token-1'])
  })
})

describe('firestoreIndex (2026-12-20)', () => {
  // INFO: Creating an index, reading the operation and deleting an index, for Gemini in query explain
  // (google/firestoreAdmin.ts). They use the same scope and the same project gate as writes, the body is rebuilt from
  // the known fields, and the names of operations and indexes must be under the database of the target.
  const INDEX = {
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'total', order: 'DESCENDING' },
    ],
    density: 'DENSE',
  }

  it('create: a POST to indexes under the collection group, the body is the index unchanged, and the answer has only the result and the account', async () => {
    await connected()
    google.api = () =>
      Response.json({
        name: `${DATABASE}/operations/op1`,
        metadata: { index: `${DATABASE}/collectionGroups/orders/indexes/ix1` },
      })

    const response = await route('firestoreIndex', {
      target: TARGET,
      request: { op: 'createIndex', collectionGroup: 'orders', index: INDEX },
    })

    expect(response.data).toEqual({
      account: ME,
      result: {
        name: `${DATABASE}/operations/op1`,
        metadata: { index: `${DATABASE}/collectionGroups/orders/indexes/ix1` },
      },
    })
    expect(google.apiCalls[0]?.url.href).toBe(
      `https://firestore.googleapis.com/v1/${DATABASE}/collectionGroups/orders/indexes`,
    )
    expect(google.apiCalls[0]?.init.method).toBe('POST')
    expect(JSON.parse(String(google.apiCalls[0]?.init.body))).toEqual(INDEX)
    expect(new Headers(google.apiCalls[0]?.init.headers).get('Authorization')).toBe('Bearer token-1')
  })

  it('reading the operation is a GET and deleting is a DELETE: only names under the same database', async () => {
    await connected()
    google.api = () => Response.json({})

    await route('firestoreIndex', {
      target: TARGET,
      request: { op: 'getOperation', operation: `${DATABASE}/operations/op1` },
    })
    await route('firestoreIndex', {
      target: TARGET,
      request: { op: 'deleteIndex', index: `${DATABASE}/collectionGroups/orders/indexes/ix1` },
    })

    expect(google.apiCalls.map((call) => [call.init.method ?? 'GET', call.url.href])).toEqual([
      ['GET', `https://firestore.googleapis.com/v1/${DATABASE}/operations/op1`],
      ['DELETE', `https://firestore.googleapis.com/v1/${DATABASE}/collectionGroups/orders/indexes/ix1`],
    ])
  })

  it('throws before getting a token when the shape is wrong or the name belongs to another database', async () => {
    const OTHER = 'projects/other/databases/(default)'

    for (const [request, detail] of [
      [{ op: 'createIndex', collectionGroup: 'orders', index: { ...INDEX, unique: true } }, 'unknown index field'],
      [{ op: 'createIndex', collectionGroup: 'orders', index: { ...INDEX, density: 'SPARSE_ALL' } }, 'bad density'],
      [{ op: 'createIndex', collectionGroup: 'a/b', index: INDEX }, 'bad collection group'],
      [{ op: 'getOperation', operation: `${OTHER}/operations/op1` }, 'name outside target database'],
      [{ op: 'deleteIndex', index: `${OTHER}/collectionGroups/orders/indexes/ix1` }, 'name outside target database'],
      [{ op: 'listIndexes' }, 'unknown index op'],
    ] as const) {
      expect((await route('firestoreIndex', { target: TARGET, request })).error?.message).toBe(
        `google_api_invalid_request: ${detail}`,
      )
    }

    expect(google.flows).toHaveLength(0)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('throws 409 ALREADY_EXISTS as it is when the same index already exists', async () => {
    await connected()
    google.api = () =>
      Response.json(
        { error: { code: 409, message: 'index already exists', status: 'ALREADY_EXISTS' } },
        { status: 409 },
      )

    const { error } = await route('firestoreIndex', {
      target: TARGET,
      request: { op: 'createIndex', collectionGroup: 'orders', index: INDEX },
    })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'ALREADY_EXISTS' })
  })
})

describe('firestoreRead · firestoreWrite', () => {
  it('returns only the result and the account: the token is nowhere in the response', async () => {
    await connected()
    google.api = () => Response.json({ name: `${ROOT}/c/d`, fields: { n: { integerValue: '9007199254740993' } } })

    const response = await route('firestoreRead', { target: TARGET, request: { op: 'getDocument', path: 'c/d' } })

    expect(response).toEqual({
      data: { account: ME, result: { name: `${ROOT}/c/d`, fields: { n: { integerValue: '9007199254740993' } } } },
      error: null,
    })
    expect(JSON.stringify(response)).not.toContain('token-')
    expect(google.apiCalls[0]?.url.href).toBe(`https://firestore.googleapis.com/v1/${ROOT}/c/d`)
    expect(new Headers(google.apiCalls[0]?.init.headers).get('Authorization')).toBe('Bearer token-1')
  })

  it('a write takes the same path', async () => {
    await connected()
    google.api = () => Response.json({ writeResults: [{}], commitTime: '2026-10-12T00:00:00Z' })

    const writes = [{ delete: `${ROOT}/c/d` }]
    const { data } = await route('firestoreWrite', { target: TARGET, request: { op: 'commit', writes } })

    expect(data.result.commitTime).toBe('2026-10-12T00:00:00Z')
    expect(google.apiCalls[0]?.url.href).toBe(`https://firestore.googleapis.com/v1/${ROOT}:commit`)
    expect(JSON.parse(String(google.apiCalls[0]?.init.body))).toEqual({ writes })
  })

  it('without a token, opens no window and throws consent_required', async () => {
    const { error } = await route('firestoreRead', {
      account: ME,
      target: TARGET,
      request: { op: 'getDocument', path: 'c/d' },
    })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_consent_required' })
    expect(google.flows.every((flow) => !flow.interactive)).toBe(true)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('throws before getting a token when the message has the wrong shape, and so does a write outside the target', async () => {
    const outside = { op: 'commit', writes: [{ delete: 'projects/other/databases/(default)/documents/c/d' }] }

    expect((await route('firestoreWrite', { target: TARGET, request: outside })).error?.message).toBe(
      'google_api_invalid_request: write outside target database',
    )
    expect(
      (await route('firestoreRead', { target: TARGET, request: { op: 'getDocument', path: 'c' } })).error?.message,
    ).toBe('google_api_invalid_request: not a document path')
    expect(google.flows).toHaveLength(0)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('on a 401, drops that token, silently gets another one just once, and sends again', async () => {
    await connected()
    google.fallback = { account: ME }
    const statuses = [401, 200]
    google.api = () => {
      const status = statuses.shift() ?? 500
      return status === 200
        ? Response.json({ documents: [] })
        : Response.json({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'revoked' } }, { status })
    }

    const { data } = await route('firestoreRead', { target: TARGET, request: { op: 'listDocuments', collection: 'c' } })

    expect(data).toEqual({ account: ME, result: { documents: [] } })
    expect(google.apiCalls.map((call) => new Headers(call.init.headers).get('Authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ])
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])
  })

  it('throws as it is when the new token gets a 401 too: there is no third attempt', async () => {
    await connected()
    google.fallback = { account: ME }
    google.api = () => Response.json({ error: { status: 'UNAUTHENTICATED', message: 'no' } }, { status: 401 })

    const { error } = await route('firestoreRead', {
      target: TARGET,
      request: { op: 'listDocuments', collection: 'c' },
    })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'UNAUTHENTICATED', detail: 'no' })
    expect(google.apiCalls).toHaveLength(2)
  })

  it('does not send again on an error other than 401', async () => {
    await connected()
    google.api = () => Response.json({ error: { status: 'PERMISSION_DENIED', message: 'nope' } }, { status: 403 })

    const { error } = await route('firestoreRead', {
      target: TARGET,
      request: { op: 'listDocuments', collection: 'c' },
    })

    expect(error).toEqual({ name: 'GoogleApiError', message: 'PERMISSION_DENIED: nope' })
    expect(google.apiCalls).toHaveLength(1)
  })
})

// The specification of stage 1 of scripts (2026-12-16): it takes the requests that the SDK in the sandbox Worker makes
// and sends them with a token attached (google/firestoreFetch.ts). jsQuery.fetch.test.ts covers the wall and the
// read-only allow list themselves. Here it is the message boundary: the token does not get out, blocking happens before
// a token is fetched, an HTTP error from Google is returned as a response and not thrown (the SDK handles it), and a
// 401 gets a new token only once.
describe('firestoreFetch (2026-12-16, scripts)', () => {
  const runQuery = {
    url: `${FETCH_BASE}:runQuery`,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }
  const commit = {
    url: `${FETCH_BASE}:commit`,
    method: 'POST',
    body: JSON.stringify({ writes: [{ delete: `${ROOT}/c/d` }] }),
  }

  it('returns only the status, content-type, body and account: the token is nowhere in the response', async () => {
    await connected()
    google.api = () => Response.json([{ readTime: 'x' }], { headers: { 'set-cookie': 'a=b', 'x-other': '1' } })

    const response = await route('firestoreFetch', { readOnly: true, request: runQuery })

    expect(response).toEqual({
      data: {
        account: ME,
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: '[{"readTime":"x"}]',
        parts: 1,
      },
      error: null,
    })
    expect(JSON.stringify(response)).not.toContain('token-')
    expect(new Headers(google.apiCalls[0]?.init.headers).get('Authorization')).toBe('Bearer token-1')
  })

  it('a write in a read-only run is google_api_read_only before a token is fetched', async () => {
    await connected()

    const { error } = await route('firestoreFetch', { readOnly: true, request: commit })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_read_only', detail: 'commit' })
    expect(google.flows).toHaveLength(1)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('counts as read-only when readOnly is left out: it writes only when it is false', async () => {
    await connected()
    google.api = () => Response.json({ writeResults: [{}], commitTime: 'x' })

    expect((await route('firestoreFetch', { request: commit })).error?.message).toBe('google_api_read_only: commit')
    expect((await route('firestoreFetch', { readOnly: false, request: commit })).data.status).toBe(200)
    expect(google.apiCalls).toHaveLength(1)
  })

  it('throws before getting a token for a request outside the wall', async () => {
    await connected()

    const { error } = await route('firestoreFetch', {
      readOnly: false,
      request: { ...commit, url: 'https://evil.example/v1/x' },
    })

    expect(error?.message).toBe('google_api_invalid_request: firestoreFetch: bad host')
    expect(google.apiCalls).toHaveLength(0)
  })

  it('does not send a body that names another database and answers like the 400 of Google: the run does not end', async () => {
    await connected()

    const { data, error } = await route('firestoreFetch', {
      readOnly: false,
      account: ME,
      request: {
        ...commit,
        body: JSON.stringify({ writes: [{ delete: 'projects/other/databases/(default)/documents/c/d' }] }),
      },
    })

    expect(error).toBeNull()
    expect(data).toMatchObject({ account: ME, status: 400, parts: 1 })
    expect(JSON.parse(data.body).error).toMatchObject({ code: 400, status: 'INVALID_ARGUMENT' })
    expect(google.apiCalls).toHaveLength(0)
  })

  it('a 403 from Google is a response and not thrown: the SDK handles it', async () => {
    await connected()
    google.api = () =>
      Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'no' } }, { status: 403 })

    const { data, error } = await route('firestoreFetch', { readOnly: true, request: runQuery })

    expect(error).toBeNull()
    expect(data.status).toBe(403)
    expect(JSON.parse(data.body).error.status).toBe('PERMISSION_DENIED')
  })

  it('on a 401, silently gets a new token just once, and another 401 is UNAUTHENTICATED', async () => {
    await connected()
    google.fallback = { account: ME }
    const statuses = [401, 200]
    google.api = () => Response.json({}, { status: statuses.shift() ?? 401 })

    expect((await route('firestoreFetch', { readOnly: true, request: runQuery })).data.status).toBe(200)
    expect(google.apiCalls.map((call) => new Headers(call.init.headers).get('Authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ])
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])

    google.api = () => Response.json({}, { status: 401 })

    const { error } = await route('firestoreFetch', { readOnly: true, request: runQuery })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'UNAUTHENTICATED', detail: 'firestoreFetch' })
  })

  it('outside the active project it is google_api_project_unclaimed: nothing is sent', async () => {
    await connected()
    await fakeBrowser.storage.local.remove('googleFreeProject')

    const { error } = await route('firestoreFetch', { readOnly: true, request: runQuery })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_project_unclaimed' })
    expect(google.apiCalls).toHaveLength(0)
  })

  it('a large response comes in parts: the rest through firestoreFetchPart', async () => {
    await connected()
    const body = 'x'.repeat(8 * 1024 * 1024 + 5)
    google.api = () => new Response(body)

    const { data } = await route('firestoreFetch', { readOnly: true, request: runQuery })

    expect(data.parts).toBe(2)
    expect(data.body.length).toBe(8 * 1024 * 1024)

    const part = await route('firestoreFetchPart', { partsKey: data.partsKey, index: 2 })

    expect(part).toEqual({ data: { body: 'xxxxx' }, error: null })
  })
})

// The specification of new behavior (2026-10-23). When the import dialog opens, it asks whether the console account can
// get a token silently, so that the need to reconnect does not come up only at the start, after the file has been
// chosen (import/useGoogleAccount.ts). It opens no window, returns no token, and calls no Google API (so there is no
// billed read).
describe('googleCheck (2026-10-23)', () => {
  it('when the token it holds is still valid, returns the account with no window and no Google API call: there is no token in it', async () => {
    await connected()

    const { data, error } = await route('googleCheck', { account: ME, scopes: ['firestore'] })

    expect(error).toBeNull()
    expect(data).toEqual({ account: ME })
    expect(google.flows).toHaveLength(1)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('when the token has expired, tries to get a new one silently: if that works, returns the account', async () => {
    google.next.push({ account: ME, expiresIn: 30 }, { account: ME })
    await googleHandler.googleConnect?.({ scopes: ['firestore'] }, sender)

    expect((await route('googleCheck', { account: ME, scopes: ['firestore'] })).data).toEqual({ account: ME })
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])
    expect(google.flows[1]?.url.searchParams.get('login_hint')).toBe(ME)
  })

  it('consent_required when it cannot get one silently: it opens no window', async () => {
    google.next.push({ account: ME, expiresIn: 30 })
    await googleHandler.googleConnect?.({ scopes: ['firestore'] }, sender)

    const { error } = await route('googleCheck', { account: ME, scopes: ['firestore'] })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_consent_required' })
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])
  })

  it('consent_required without even asking for an account that is not in the list or a scope that was not granted', async () => {
    await connected()

    for (const data of [
      { account: 'other@example.com', scopes: ['firestore'] },
      { account: ME, scopes: ['identityToolkit'] },
    ]) {
      const { error } = await route('googleCheck', data)

      expect(error && fromMessageError(error)).toMatchObject({
        code: 'google_api_consent_required',
        detail: 'not connected',
      })
    }

    expect(google.flows).toHaveLength(1)
  })

  it('does not ask without an account, and is invalid_request when the shape of the scopes or the account is wrong', async () => {
    expect((await route('googleCheck', { scopes: ['firestore'] })).error?.message).toBe(
      'google_api_consent_required: not connected',
    )
    expect((await route('googleCheck', { account: ME, scopes: ['cloud-platform'] })).error?.message).toBe(
      'google_api_invalid_request: bad scopes',
    )
    expect((await route('googleCheck', { account: 'not-an-email', scopes: ['firestore'] })).error?.message).toBe(
      'google_api_invalid_request: bad account',
    )
  })
})

describe('sender (2026-10-12, import inside the console)', () => {
  // Only pages of our extension (the popup, extension pages) and the content script in the top frame of a console tab
  // are accepted. This cannot prove intent: see the header comment of google.message.ts.
  const ok: [string, unknown][] = [
    ['the popup', POPUP_SENDER],
    [
      'an extension page opened in a tab',
      { id: 'test-extension-id', url: 'chrome-extension://test-extension-id/meter.html', tab: { id: 3 }, frameId: 0 },
    ],
    ['the top frame of the console', CONSOLE_SENDER],
    [
      'another account path of the console (/u/1/)',
      { ...CONSOLE_SENDER, url: 'https://console.firebase.google.com/u/1/project/p/firestore' },
    ],
  ]
  const rejected: [string, unknown][] = [
    ['an empty sender', {}],
    ['undefined', undefined],
    ['another extension', { ...CONSOLE_SENDER, id: 'other-extension-id' }],
    [
      'a page of another extension',
      { id: 'test-extension-id', url: 'chrome-extension://other-extension-id/popup.html' },
    ],
    ['another origin', { ...CONSOLE_SENDER, url: 'https://evil.example/project/p' }],
    ['a similar host', { ...CONSOLE_SENDER, url: 'https://console.firebase.google.com.evil.example/project/p' }],
    ['http', { ...CONSOLE_SENDER, url: 'http://console.firebase.google.com/project/p' }],
    ['an iframe in the console (frameId ≠ 0)', { ...CONSOLE_SENDER, frameId: 3 }],
    ['no frameId', { ...CONSOLE_SENDER, frameId: undefined }],
    ['a console URL without a tab', { ...CONSOLE_SENDER, tab: undefined }],
    ['no URL', { id: 'test-extension-id', tab: { id: 1 }, frameId: 0 }],
    ['text that is not a URL', { ...CONSOLE_SENDER, url: 'not a url' }],
  ]
  const messages: [string, unknown][] = [
    ['googleConnections', {}],
    ['googleConnect', { scopes: ['firestore'] }],
    ['googleCheck', { account: ME, scopes: ['firestore'] }],
    ['googleDisconnect', { account: ME }],
    ['googleProjectAccess', { projectId: 'firexport-test' }],
    ['googleFreeProject', {}],
    ['googleProjectList', {}],
    ['googleFreeProjectSet', { projectId: 'firexport-test' }],
    ['googleFreeProjectClaim', { projectId: 'firexport-test' }],
    ['firestoreRead', { target: TARGET, request: { op: 'getDocument', path: 'c/d' } }],
    ['firestoreWrite', { target: TARGET, request: { op: 'commit', writes: [{ delete: `${ROOT}/c/d` }] } }],
    ['firestoreIndex', { target: TARGET, request: { op: 'getOperation', operation: `${DATABASE}/operations/op1` } }],
    ['authUsersWrite', { target: AUTH_TARGET, request: { op: 'batchCreate', users: [{ localId: 'u1' }] } }],
    ['authUserRead', { target: AUTH_TARGET, request: { localId: 'u1' } }],
    ['authUserUpdate', { target: AUTH_TARGET, request: { localId: 'u1', customAttributes: '{}' } }],
    ['authUserCreate', { target: AUTH_TARGET, request: { user: { localId: 'u1' } } }],
    ['firestoreFetch', { readOnly: true, request: { url: `${FETCH_BASE}:runQuery`, method: 'POST', body: '{}' } }],
    ['firestoreFetchPart', { partsKey: 'k', index: 2 }],
  ]

  it.each(ok)('accepts %s', async (_, from) => {
    sender = from

    expect(await route('googleConnections', {})).toEqual({ data: { available: true, connections: [] }, error: null })
  })

  it.each(rejected)('%s is a bad sender before anything is done: for every message in the table', async (_, from) => {
    await connected()
    google.api = () => Response.json({})
    sender = from

    for (const [type, data] of messages) {
      expect((await route(type, data)).error, type).toEqual({
        name: 'GoogleApiError',
        message: 'google_api_invalid_request: bad sender',
      })
    }

    expect(google.flows).toHaveLength(1)
    expect(google.apiCalls).toHaveLength(0)
    expect(google.revoked).toHaveLength(0)
  })

  it('every message in the table goes through the check, so that a new message is not left out', async () => {
    expect(Object.keys(googleHandler).sort()).toEqual(messages.map(([type]) => type).sort())

    for (const [type, data] of messages) {
      await expect(googleHandler[type]?.(data, {} as any), type).rejects.toMatchObject({ detail: 'bad sender' })
    }
  })
})

describe('One free project (2026-11-18)', () => {
  // INFO: Basic (no license) reads and writes with Google access in one project only. Any other project is
  // `google_api_project_limit` before a token is fetched. Since 2026-11-20, without a free project it is
  // `google_api_project_unclaimed`, and none is set automatically: [Activate this project ({ID})] in the dialog sets it
  // with `googleFreeProjectClaim`, **only when there is none** (before that, the first call that **succeeded** set it).
  // Advanced works anywhere and does not set a free project. `googleFreeProjectSet` (the popup) changes it.
  beforeEach(async () => {
    await fakeBrowser.storage.local.remove('googleFreeProject')
  })

  const OTHER = { projectId: 'other-project', databaseId: '(default)' }
  const OTHER_ROOT = 'projects/other-project/databases/(default)/documents'
  const read = (target: typeof TARGET) =>
    route('firestoreRead', { target, request: { op: 'getDocument', path: 'c/d' } })
  const freeProject = async () => (await fakeBrowser.storage.local.get('googleFreeProject')).googleFreeProject

  it('without an active project, neither reads nor writes nor sets one: unclaimed, without a token and without Google (2026-11-20)', async () => {
    await connected()
    google.api = () => Response.json({ name: `${ROOT}/c/d` })

    const flowsBefore = google.flows.length

    expect(await route('googleProjectAccess', { projectId: 'firexport-test' })).toEqual({
      data: { access: 'unclaimed', freeProject: null },
      error: null,
    })

    const { error } = await read(TARGET)

    expect(error && fromMessageError(error)).toMatchObject({
      code: 'google_api_project_unclaimed',
      detail: 'firexport-test',
    })
    expect(google.apiCalls).toHaveLength(0)
    expect(google.flows).toHaveLength(flowsBefore)
    expect(await freeProject()).toBeUndefined()
  })

  it('once [Activate this project] (googleFreeProjectClaim) sets it, only that project works: another project is refused without a token and without Google', async () => {
    await connected()
    google.api = () => Response.json({ name: `${ROOT}/c/d` })

    // Accepted from the content script of a console tab: it is a button in the dialog.
    expect(await route('googleFreeProjectClaim', { projectId: 'firexport-test' })).toEqual({
      data: { access: 'free', freeProject: 'firexport-test' },
      error: null,
    })
    expect(google.apiCalls).toHaveLength(0)
    expect((await read(TARGET)).error).toBeNull()
    expect(await freeProject()).toBe('firexport-test')

    const flowsBefore = google.flows.length
    const { error } = await route('firestoreWrite', {
      target: OTHER,
      request: { op: 'commit', writes: [{ delete: `${OTHER_ROOT}/c/d` }] },
    })

    expect(error && fromMessageError(error)).toMatchObject({
      code: 'google_api_project_limit',
      detail: 'firexport-test',
    })
    expect(google.apiCalls).toHaveLength(1)
    expect(google.flows).toHaveLength(flowsBefore)
    expect(await route('googleProjectAccess', { projectId: 'other-project' })).toEqual({
      data: { access: 'locked', freeProject: 'firexport-test' },
      error: null,
    })
    expect((await read(TARGET)).error).toBeNull()
  })

  it('googleFreeProjectClaim sets it only when there is none: if there already is one, it is not changed and the answer is locked (only the popup changes it)', async () => {
    await fakeBrowser.storage.local.set({ googleFreeProject: 'firexport-test' })

    expect(await route('googleFreeProjectClaim', { projectId: 'other-project' })).toEqual({
      data: { access: 'locked', freeProject: 'firexport-test' },
      error: null,
    })
    expect(await freeProject()).toBe('firexport-test')
  })

  it('when two tabs activate at almost the same time, the one that finishes first decides', async () => {
    const [first, second] = await Promise.all([
      route('googleFreeProjectClaim', { projectId: 'firexport-test' }),
      route('googleFreeProjectClaim', { projectId: 'other-project' }),
    ])

    expect(first.data).toEqual({ access: 'free', freeProject: 'firexport-test' })
    expect(second.data).toEqual({ access: 'locked', freeProject: 'firexport-test' })
    expect(await freeProject()).toBe('firexport-test')
  })

  it('the four of Authentication go through the same gate', async () => {
    await fakeBrowser.storage.local.set({ googleFreeProject: 'firexport-test' })
    google.next.push({ account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] })
    await googleHandler.googleConnect?.({ scopes: ['identityToolkit'] }, sender)

    const other = { projectId: 'other-project' }

    for (const [type, request] of [
      ['authUsersWrite', { op: 'batchCreate', users: [{ localId: 'u1' }] }],
      ['authUserRead', { localId: 'u1' }],
      ['authUserUpdate', { localId: 'u1', customAttributes: '{}' }],
      ['authUserCreate', { user: { localId: 'u1' } }],
    ] as const) {
      const { error } = await route(type, { target: other, request })

      expect(error && fromMessageError(error), type).toMatchObject({ code: 'google_api_project_limit' })
    }

    expect(google.apiCalls).toHaveLength(0)
  })

  it('Advanced works in any project and does not set a free project', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'key-1', instanceId: 'instance-1' })
    await connected()
    google.api = () => Response.json({ name: `${OTHER_ROOT}/c/d` })

    expect((await read(OTHER)).error).toBeNull()
    expect((await read(TARGET)).error).toBeNull()
    expect(await freeProject()).toBeUndefined()
    expect((await route('googleProjectAccess', { projectId: 'other-project' })).data).toEqual({
      access: 'licensed',
      freeProject: null,
    })
    expect((await route('googleFreeProject', {})).data).toEqual({ licensed: true, freeProject: null })
    // There is nothing to confirm: even if it is sent, nothing is set (the first project confirmed after the pass ends
    // becomes the one).
    expect((await route('googleFreeProjectClaim', { projectId: 'other-project' })).data).toEqual({
      access: 'licensed',
      freeProject: null,
    })
    expect(await freeProject()).toBeUndefined()
  })

  it('googleFreeProject gives the current free project and the plan without a project (the active project field of the popup)', async () => {
    expect(await route('googleFreeProject', {})).toEqual({ data: { licensed: false, freeProject: null }, error: null })

    await fakeBrowser.storage.local.set({ googleFreeProject: 'firexport-test' })

    expect((await route('googleFreeProject', {})).data).toEqual({ licensed: false, freeProject: 'firexport-test' })

    // A value with the wrong shape counts as none.
    await fakeBrowser.storage.local.set({ googleFreeProject: 'a/b' })

    expect((await route('googleFreeProject', {})).data).toEqual({ licensed: false, freeProject: null })
  })

  it('googleFreeProjectSet (the popup) changes the free project: the previous one is locked', async () => {
    await fakeBrowser.storage.local.set({ googleFreeProject: 'firexport-test' })

    sender = POPUP_SENDER
    expect(await route('googleFreeProjectSet', { projectId: 'other-project' })).toEqual({
      data: { access: 'free', freeProject: 'other-project' },
      error: null,
    })
    sender = CONSOLE_SENDER
    expect(await freeProject()).toBe('other-project')

    await connected()
    google.api = () => Response.json({ name: `${OTHER_ROOT}/c/d` })

    expect((await read(OTHER)).error).toBeNull()
    expect((await read(TARGET)).error && fromMessageError((await read(TARGET)).error as any)).toMatchObject({
      code: 'google_api_project_limit',
      detail: 'other-project',
    })
  })

  describe('when a free user changes it, deletes the quick queries outside the new active project and resets the settings to their defaults (2026-11-20, 2026-12-13, 2026-12-15)', () => {
    // When a free user changes the active project, both quick queries and settings are cleared. The one warning before
    // that is the popup's job (popup.render.test.tsx). Here it is the receiving side, which deletes before the change
    // (google/projectSwitch.ts). Since 2026-12-13 it also deletes the fields shown in the Panel view list, the columns
    // of the Authentication user table, and the quick queries of other projects (both local and in cloud save). Since
    // 2026-12-15 it also resets the setting for cut-off values (which exists only on this device) and Gemini auto-send.
    const quick = (id: string, project: string, extra: Record<string, unknown> = {}) => ({
      id,
      project,
      database: '(default)',
      collection: 'users',
      name: id,
      filters: [],
      sorts: [],
      createdAt: 1,
      ...extra,
    })

    async function seed() {
      await fakeBrowser.storage.local.set({
        googleFreeProject: 'firexport-test',
        quickQueries: [
          quick('a', 'firexport-test'),
          quick('b', 'other-project'),
          // Deleted if it is outside the new active project, even when this build does not know its shape.
          { id: 'c', project: 'firexport-test', shape: 'from-a-newer-build' },
          quick('d', 'third-project'),
          // What belongs to the new active project is kept, even when this build does not know its shape.
          { id: 'e', project: 'other-project', shape: 'from-a-newer-build' },
        ],
        exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: true, jsonTypes: true },
        queryExplainView: 'visual',
        readMeterTabHidden: true,
        // Features turned off (2026-12-20, utils/featureSwitches.ts).
        featureSwitches: { off: ['firestore/document/edit'] },
        displayOptions: { popupTheme: 'dark', hideLogo: true },
        // The fields shown in the Panel view list and the columns of the Authentication user table (2026-12-10):
        // deleted since 2026-12-13.
        panelListFields: {
          'projects/firexport-test/databases/(default)/users': ['name'],
          'projects/other-project/databases/(default)/orders': ['total'],
        },
        authUsersTable: { columns: ['email'] },
        // The setting for cut-off values (2026-12-14, utils/cutValueOptions.ts). It is not a cloud backup key. Since
        // 2026-12-15 it is reset too.
        cutValueOptions: { originals: 'always' },
        // The Gemini setting (2026-12-11, utils/geminiOptions.ts), also since 2026-12-15. The mark that the question
        // was asked is not a setting, so it stays.
        geminiOptions: { autoSend: true },
        geminiAutoSendAsked: true,
        // Console usage (2026-12-13): two sessions (one of the previous project, and one of another project, recorded
        // before other projects were blocked) and the mark for what was deleted because of its size. The shape is not
        // looked at; they are deleted by prefix.
        'readMeter:tab-a': { v: 1, id: 'tab-a' },
        'readMeter:tab-b': { v: 1, id: 'tab-b' },
        readMeterTrimmedBefore: 1,
        // The last code and the structure of scripts (2026-12-16), for every database. The shape is not looked at; they
        // are deleted by key and prefix.
        scriptCode: { 'firexport-test/(default)': { code: 'return 1', at: 1 } },
        'scriptSchema:projects/firexport-test/databases/(default)': { v: 1, u: 1, c: {} },
        'scriptSchema:projects/third-project/databases/(default)': { v: 1, u: 1, c: {} },
        scriptSchemaIndex: { 'projects/firexport-test/databases/(default)': [1, 10] },
      })
    }

    const scriptKeys = async () =>
      Object.keys(await fakeBrowser.storage.local.get(null))
        .filter((key) => key.startsWith('script'))
        .sort()

    const stored = () =>
      fakeBrowser.storage.local.get([
        'quickQueries',
        'exportOptions',
        'queryExplainView',
        'readMeterTabHidden',
        'featureSwitches',
        'displayOptions',
        'panelListFields',
        'authUsersTable',
        'cutValueOptions',
        'geminiOptions',
        'geminiAutoSendAsked',
      ])

    const usageKeys = async () =>
      Object.keys(await fakeBrowser.storage.local.get(null)).filter(
        (key) => key.startsWith('readMeter:') || key === 'readMeterTrimmedBefore',
      )

    it('changing to another project deletes every quick query outside the new active project, resets six settings and the cut-off value and Gemini settings to their defaults, and then changes', async () => {
      await seed()
      sender = POPUP_SENDER

      expect(await route('googleFreeProjectSet', { projectId: 'other-project' })).toEqual({
        data: { access: 'free', freeProject: 'other-project' },
        error: null,
      })

      const after = await stored()

      // 2026-12-13: not only those of the previous project but also those of other projects (d). Those of the new
      // active project (b, e) stay.
      expect((after.quickQueries as { id: string }[]).map((item) => item.id)).toEqual(['b', 'e'])
      expect(toExportOptions(after.exportOptions)).toEqual(DEFAULT_EXPORT_OPTIONS)
      // At the default the key is deleted: it is the same setter as the reset on the screen.
      expect(after.queryExplainView).toBeUndefined()
      expect(after.readMeterTabHidden).toBeUndefined()
      // Features that were turned off are all on again (2026-12-20).
      expect(after.featureSwitches).toBeUndefined()
      // The display settings (2026-11-20) too: they are a settings key of the cloud backup.
      expect(after.displayOptions).toEqual({ popupTheme: 'device', hideLogo: false })
      // The fields shown in the Panel view list and the columns of the Authentication user table (2026-12-13): the
      // whole key is removed. The next upload overwrites the remote settings as a whole.
      expect(after.panelListFields).toBeUndefined()
      expect(after.authUsersTable).toBeUndefined()
      // The setting for cut-off values (2026-12-15): if it stayed `always`, documents of the new active project would
      // be read without a dialog. It is the same setter as Save in the popup, so the key stays with the default value.
      expect(after.cutValueOptions).toEqual({ originals: 'ask' })
      // Gemini auto-send (2026-12-15) is turned off too. The mark that the question whether to send automatically was
      // asked stays, so it is not asked again.
      expect(after.geminiOptions).toEqual({ autoSend: false })
      expect(after.geminiAutoSendAsked).toBe(true)
      // What is in cloud save in Firestore too: the engine is told to remove the documents outside the new active
      // project (the deleting itself is in cloudBackup.engine.test.ts).
      expect(engine.purgeKept).toEqual(['other-project'])
      // Console usage (2026-12-13): every record on this device.
      expect(await usageKeys()).toEqual([])
      // The last code and the structure of scripts (2026-12-16): all deleted, and open tabs are told.
      expect(await scriptKeys()).toEqual(['scriptResetAt'])
      expect((await fakeBrowser.storage.local.get('scriptResetAt')).scriptResetAt).toEqual(expect.any(Number))
      expect(await freeProject()).toBe('other-project')
    })

    it('deletes nothing for the first choice without an active project, for the same project, or for Advanced', async () => {
      sender = POPUP_SENDER

      // The first choice: there is no previous project whose data would be deleted.
      await seed()
      await fakeBrowser.storage.local.remove('googleFreeProject')
      await route('googleFreeProjectSet', { projectId: 'other-project' })

      expect(((await stored()).quickQueries as unknown[]).length).toBe(5)
      expect((await stored()).panelListFields).toBeDefined()
      expect((await stored()).authUsersTable).toBeDefined()
      expect((await stored()).queryExplainView).toBe('visual')
      expect((await stored()).cutValueOptions).toEqual({ originals: 'always' })
      expect((await stored()).geminiOptions).toEqual({ autoSend: true })
      expect(await usageKeys()).toHaveLength(3)
      expect(await scriptKeys()).toHaveLength(4)

      // The same project.
      await seed()
      await route('googleFreeProjectSet', { projectId: 'firexport-test' })

      expect(((await stored()).quickQueries as unknown[]).length).toBe(5)
      expect((await stored()).panelListFields).toBeDefined()
      expect((await stored()).authUsersTable).toBeDefined()
      expect((await stored()).readMeterTabHidden).toBe(true)
      expect((await stored()).featureSwitches).toEqual({ off: ['firestore/document/edit'] })
      expect((await stored()).cutValueOptions).toEqual({ originals: 'always' })
      expect((await stored()).geminiOptions).toEqual({ autoSend: true })
      expect(await usageKeys()).toHaveLength(3)
      expect(await scriptKeys()).toHaveLength(4)

      // Advanced: there is no active project (all projects).
      await seed()
      await fakeBrowser.storage.sync.set({ licenseKey: 'key-1', instanceId: 'instance-1' })
      await route('googleFreeProjectSet', { projectId: 'other-project' })

      expect(((await stored()).quickQueries as unknown[]).length).toBe(5)
      expect((await stored()).panelListFields).toBeDefined()
      expect((await stored()).authUsersTable).toBeDefined()
      expect(toExportOptions((await stored()).exportOptions)).not.toEqual(DEFAULT_EXPORT_OPTIONS)
      expect((await stored()).cutValueOptions).toEqual({ originals: 'always' })
      expect((await stored()).geminiOptions).toEqual({ autoSend: true })
      expect(await usageKeys()).toHaveLength(3)
      expect(await scriptKeys()).toHaveLength(4)
      expect(engine.purgeKept).toEqual([])
    })

    it('when deleting fails, does not change and throws', async () => {
      await seed()
      sender = POPUP_SENDER

      const realSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local)
      vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (items: Record<string, unknown>) => {
        if (Object.hasOwn(items, 'quickQueries')) {
          throw new Error('QUOTA_BYTES quota exceeded')
        }

        return realSet(items)
      })

      try {
        expect((await route('googleFreeProjectSet', { projectId: 'other-project' })).error?.message).toContain('quota')
        expect(await freeProject()).toBe('firexport-test')
      } finally {
        vi.restoreAllMocks()
      }
    })
  })

  it('the change and the list are accepted only from the popup: the content script of a console tab is refused (2026-11-18, third version)', async () => {
    await fakeBrowser.storage.local.set({ googleFreeProject: 'firexport-test' })

    for (const [type, data] of [
      ['googleFreeProjectSet', { projectId: 'other-project' }],
      ['googleProjectList', {}],
    ] as const) {
      expect((await route(type, data)).error?.message, type).toBe('google_api_invalid_request: popup only')
    }

    expect(await freeProject()).toBe('firexport-test')
  })

  it('rejects a project ID with the wrong shape', async () => {
    sender = POPUP_SENDER

    for (const projectId of [undefined, '', 'a/b', 42]) {
      for (const type of ['googleProjectAccess', 'googleFreeProjectSet', 'googleFreeProjectClaim']) {
        expect((await route(type, { projectId })).error?.message, `${type} ${String(projectId)}`).toBe(
          'google_api_invalid_request: bad project',
        )
      }
    }

    expect(await freeProject()).toBeUndefined()
  })
})

describe('googleProjectList (2026-11-18)', () => {
  // INFO: The list that fills the active project select of the popup. For each account with the `projects`
  // (`firebase.readonly`) scope it reads `projects.list` of Firebase Management page by page and merges them by project
  // ID (in ID order). Without an account that has that scope, there is no call (`listed: false`).
  const READONLY = 'https://www.googleapis.com/auth/firebase.readonly'
  const LIST = 'https://firebase.googleapis.com/v1beta1/projects'

  async function connectedWithProjects(account = ME) {
    google.next.push({ account, scopes: [READONLY] })
    await googleHandler.googleConnect?.({ scopes: ['projects'], account }, POPUP_SENDER)
  }

  beforeEach(() => {
    sender = POPUP_SENDER
  })

  it('makes no call without an account that has the projects scope', async () => {
    await connected()

    expect(await route('googleProjectList', {})).toEqual({
      data: { listed: false, projects: [], reconnect: [] },
      error: null,
    })
    expect(google.apiCalls).toHaveLength(0)
  })

  it('reads page by page and merges the lists of the accounts by ID: in ID order, dropping rows with the wrong shape', async () => {
    await connectedWithProjects()
    await connectedWithProjects('you@example.com')
    google.api = (url) =>
      url.searchParams.get('pageToken') === 'p2'
        ? Response.json({ results: [{ projectId: 'alpha', displayName: 'Alpha' }, { projectId: 'a/b' }] })
        : Response.json({
            results: [{ projectId: 'zeta', displayName: 'Zeta' }, { projectId: 'alpha' }],
            nextPageToken: 'p2',
          })

    expect((await route('googleProjectList', {})).data).toEqual({
      listed: true,
      // For each row, the accounts that returned that project, in the order of the connection list (2026-11-20, the
      // select groups them by account).
      projects: [
        { projectId: 'alpha', displayName: '', accounts: [ME, 'you@example.com'] },
        { projectId: 'zeta', displayName: 'Zeta', accounts: [ME, 'you@example.com'] },
      ],
      reconnect: [],
    })
    expect(google.apiCalls.map((call) => `${call.url.origin}${call.url.pathname}?${call.url.searchParams}`)).toEqual([
      `${LIST}?pageSize=100`,
      `${LIST}?pageSize=100&pageToken=p2`,
      `${LIST}?pageSize=100`,
      `${LIST}?pageSize=100&pageToken=p2`,
    ])
    expect(google.apiCalls.every((call) => call.init.method === 'GET')).toBe(true)
  })

  it('carries only the account that has the project when they differ: if one account fails, the rows of the others still come (2026-11-20)', async () => {
    await connectedWithProjects()
    await connectedWithProjects('you@example.com')
    let calls = 0
    google.api = () => {
      calls += 1

      return calls === 1
        ? Response.json({ results: [{ projectId: 'mine', displayName: 'Mine' }, { projectId: 'shared' }] })
        : Response.json({ results: [{ projectId: 'shared' }, { projectId: 'yours' }] })
    }

    expect((await route('googleProjectList', {})).data).toEqual({
      listed: true,
      projects: [
        { projectId: 'mine', displayName: 'Mine', accounts: [ME] },
        { projectId: 'shared', displayName: '', accounts: [ME, 'you@example.com'] },
        { projectId: 'yours', displayName: '', accounts: ['you@example.com'] },
      ],
      reconnect: [],
    })

    calls = 0
    google.api = () => {
      calls += 1

      return calls === 1
        ? Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'no' } }, { status: 403 })
        : Response.json({ results: [{ projectId: 'yours' }] })
    }

    expect((await route('googleProjectList', {})).data).toEqual({
      listed: true,
      projects: [{ projectId: 'yours', displayName: '', accounts: ['you@example.com'] }],
      // A 403 is not something to allow again.
      reconnect: [],
    })
  })

  it('when all of them fail, it is that error: a client project where the Firebase Management API is off (403)', async () => {
    await connectedWithProjects()
    google.api = () =>
      Response.json(
        {
          error: {
            status: 'PERMISSION_DENIED',
            message: 'Firebase Management API has not been used',
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }],
          },
        },
        { status: 403 },
      )

    const { error } = await route('googleProjectList', {})

    expect(error && fromMessageError(error as any)).toMatchObject({ code: 'PERMISSION_DENIED' })
  })

  describe('accounts to allow again: reconnect (2026-11-21)', () => {
    // INFO: The record on this device says that the account granted `projects`, but the token has expired and Google
    // answers the silent flow with `interaction_required` (the default of the fake; the popup's list failed this way in
    // the real browser). That account goes into `reconnect` and is not an error, and no window opens. The popup shows
    // [Allow access] again in the row of that account.

    /**
     * An account that granted `projects` but whose token is already about to expire (within EXPIRY_MARGIN_MS): the next
     * read goes to get a new one silently.
     */
    async function connectedThenExpired(account = ME) {
      google.next.push({ account, scopes: [READONLY], expiresIn: 30 })
      await googleHandler.googleConnect?.({ scopes: ['projects'], account }, POPUP_SENDER)
    }

    it('an account that cannot get a new token silently goes into reconnect: the rows of the other account still come, and no window opens', async () => {
      await connectedThenExpired()
      await connectedWithProjects('you@example.com')
      google.api = () => Response.json({ results: [{ projectId: 'yours' }] })

      expect(await route('googleProjectList', {})).toEqual({
        data: {
          listed: true,
          projects: [{ projectId: 'yours', displayName: '', accounts: ['you@example.com'] }],
          reconnect: [ME],
        },
        error: null,
      })
      // Only the two connections (with a window) and the one silent flow of that account.
      expect(google.flows.map((flow) => flow.interactive)).toEqual([true, true, false])
      expect(google.flows[2]?.url.searchParams.get('prompt')).toBe('none')
      expect(google.flows[2]?.url.searchParams.get('login_hint')).toBe(ME)
      expect(google.apiCalls).toHaveLength(1)
    })

    it('when every account has to be allowed again, does not throw and returns an empty list and reconnect', async () => {
      await connectedThenExpired()

      expect((await route('googleProjectList', {})).data).toEqual({ listed: true, projects: [], reconnect: [ME] })
      expect(google.apiCalls).toHaveLength(0)
    })

    it('reconnect when the new token gets a 401 too: the same decision as for reconnecting in the console', async () => {
      await connectedWithProjects()
      google.fallback = { account: ME, scopes: [READONLY] }
      google.api = () => Response.json({ error: { status: 'UNAUTHENTICATED', message: 'no' } }, { status: 401 })

      expect((await route('googleProjectList', {})).data).toEqual({ listed: true, projects: [], reconnect: [ME] })
      expect(google.apiCalls).toHaveLength(2)
    })

    it('when Google does not answer (a temporary failure), there is nothing to allow again: it throws as it is', async () => {
      await connectedThenExpired()
      google.fallback = { reject: true }

      const { error } = await route('googleProjectList', {})

      expect(error?.message).toBe('google_api_unreachable')
    })
  })
})

describe('authUsersWrite (2026-10-12)', () => {
  const USERS = [
    { localId: 'u1', email: 'a@example.com', emailVerified: true },
    { localId: 'u2', phoneNumber: '+821012345678' },
  ]

  // Since 2026-10-26 the scope is `identityToolkit` (before that it was `firebase`; `batchCreate` worked with the
  // `identitytoolkit` scope, measured).
  async function connectedWithIdentityToolkit() {
    google.next.push({ account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] })
    await googleHandler.googleConnect?.({ scopes: ['identityToolkit'] }, sender)
  }

  it('sends one batchCreate with the identityToolkit scope and returns only the per-user failures: the token is nowhere in the response', async () => {
    await connectedWithIdentityToolkit()
    google.api = () =>
      Response.json({
        kind: 'identitytoolkit#UploadAccountResponse',
        error: [{ index: 1, message: 'phone number format is invalid', extra: 'dropped' }],
      })

    const response = await route('authUsersWrite', {
      target: AUTH_TARGET,
      request: { op: 'batchCreate', users: USERS },
    })

    expect(response).toEqual({
      data: { account: ME, result: { error: [{ index: 1, message: 'phone number format is invalid' }] } },
      error: null,
    })
    expect(JSON.stringify(response)).not.toContain('token-')
    expect(google.apiCalls).toHaveLength(1)
    expect(google.apiCalls[0]?.url.href).toBe(AUTH_URL)
    expect(google.apiCalls[0]?.init.method).toBe('POST')
    expect(new Headers(google.apiCalls[0]?.init.headers).get('Authorization')).toBe('Bearer token-1')
    expect(new Headers(google.apiCalls[0]?.init.headers).has('X-Goog-User-Project')).toBe(false)
    expect(JSON.parse(String(google.apiCalls[0]?.init.body))).toEqual({
      users: USERS,
      allowOverwrite: false,
      sanityCheck: true,
    })
  })

  it('the result is an empty object when nothing failed', async () => {
    await connectedWithIdentityToolkit()
    google.api = () => Response.json({ kind: 'identitytoolkit#UploadAccountResponse' })

    const { data } = await route('authUsersWrite', {
      target: AUTH_TARGET,
      request: { op: 'batchCreate', users: USERS },
    })

    expect(data).toEqual({ account: ME, result: {} })
  })

  it('for an account that granted only firestore, asks for identitytoolkit silently and is consent_required: no window and no request', async () => {
    await connected()

    const { error } = await route('authUsersWrite', {
      account: ME,
      target: AUTH_TARGET,
      request: { op: 'batchCreate', users: USERS },
    })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_consent_required' })
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])
    expect(google.flows[1]?.url.searchParams.get('scope')?.split(' ')).toEqual(
      expect.arrayContaining([IDENTITY_TOOLKIT]),
    )
    expect(google.apiCalls).toHaveLength(0)
  })

  it('without a connection, opens no window and is consent_required', async () => {
    const { error } = await route('authUsersWrite', {
      target: AUTH_TARGET,
      request: { op: 'batchCreate', users: USERS },
    })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_consent_required' })
    expect(google.flows).toHaveLength(0)
  })

  it('throws before getting a token when the message has the wrong shape, including overwrite, tenant and password fields', async () => {
    const cases: [unknown, string][] = [
      [{ op: 'batchCreate', users: USERS, allowOverwrite: true }, 'unknown request field allowOverwrite'],
      [{ op: 'batchCreate', users: USERS, tenantId: 't' }, 'unknown request field tenantId'],
      [{ op: 'batchCreate', users: [{ localId: 'u1', passwordHash: 'aGFzaA' }] }, 'user 0: unknown field passwordHash'],
      [{ op: 'batchDelete', users: USERS }, 'unknown auth write op'],
    ]

    for (const [request, detail] of cases) {
      const { error } = await route('authUsersWrite', { target: AUTH_TARGET, request })

      expect(error?.message).toBe(`google_api_invalid_request: ${detail}`)
    }

    expect(
      (await route('authUsersWrite', { target: { projectId: 'a/b' }, request: { op: 'batchCreate', users: USERS } }))
        .error?.message,
    ).toBe('google_api_invalid_request: bad project id')
    expect(google.flows).toHaveLength(0)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('on a 401, drops that token, silently gets another one just once, and sends again', async () => {
    await connectedWithIdentityToolkit()
    google.fallback = { account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] }
    const statuses = [401, 200]
    google.api = () => {
      const status = statuses.shift() ?? 500
      return status === 200
        ? Response.json({})
        : Response.json({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'revoked' } }, { status })
    }

    const { data } = await route('authUsersWrite', {
      target: AUTH_TARGET,
      request: { op: 'batchCreate', users: USERS },
    })

    expect(data).toEqual({ account: ME, result: {} })
    expect(google.apiCalls.map((call) => new Headers(call.init.headers).get('Authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ])
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])
  })

  it('the reason of a 403 is in front of the detail text, so the screen can tell it apart: it does not send again', async () => {
    await connectedWithIdentityToolkit()
    google.api = () =>
      Response.json(
        {
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Identity Toolkit API has not been used in project 1048721324026 before or it is disabled.',
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }],
          },
        },
        { status: 403 },
      )

    const { error } = await route('authUsersWrite', {
      target: AUTH_TARGET,
      request: { op: 'batchCreate', users: USERS },
    })
    const revived = error && fromMessageError(error)

    expect(revived).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(deniedReasonOf(revived)).toBe('SERVICE_DISABLED')
    expect(google.apiCalls).toHaveLength(1)
  })
})

describe('authUserRead·authUserUpdate (2026-10-26)', () => {
  const LOOKUP_URL = 'https://identitytoolkit.googleapis.com/v1/projects/firexport-test/accounts:lookup'
  const UPDATE_URL = 'https://identitytoolkit.googleapis.com/v1/projects/firexport-test/accounts:update'

  async function connectedWithIdentityToolkit() {
    google.next.push({ account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] })
    await googleHandler.googleConnect?.({ scopes: ['identityToolkit'] }, sender)
  }

  it('a read sends one lookup with the identityToolkit scope and returns only the fields that are edited: neither the hash nor the token', async () => {
    await connectedWithIdentityToolkit()
    google.api = () =>
      Response.json({
        users: [
          {
            localId: 'u1',
            email: 'a@example.com',
            customAttributes: '{"role":"admin"}',
            passwordHash: 'HASH',
            salt: 'SALT',
            providerUserInfo: [{ providerId: 'password', rawId: 'a@example.com' }],
          },
        ],
      })

    const response = await route('authUserRead', { target: AUTH_TARGET, request: { localId: 'u1' } })

    expect(response).toEqual({
      data: {
        account: ME,
        result: {
          found: true,
          user: {
            email: 'a@example.com',
            emailVerified: false,
            disabled: false,
            hasPassword: true,
            customAttributes: '{"role":"admin"}',
            providers: [],
          },
        },
      },
      error: null,
    })
    expect(JSON.stringify(response)).not.toMatch(/token-|HASH|SALT/)
    expect(google.apiCalls[0]?.url.href).toBe(LOOKUP_URL)
    expect(new Headers(google.apiCalls[0]?.init.headers).get('Authorization')).toBe('Bearer token-1')
    expect(JSON.parse(String(google.apiCalls[0]?.init.body))).toEqual({ localId: ['u1'] })
  })

  it('a write uses the identityToolkit scope: with a new email, one update after the lookup, and the response (the tokens of that user) is dropped', async () => {
    await connectedWithIdentityToolkit()
    google.api = (url) =>
      url.href === LOOKUP_URL
        ? Response.json({ kind: 'identitytoolkit#GetAccountInfoResponse' })
        : Response.json({ localId: 'u1', email: 'b@example.com', idToken: 'END-USER-ID', refreshToken: 'END-USER-R' })

    const response = await route('authUserUpdate', {
      target: AUTH_TARGET,
      request: { localId: 'u1', email: 'b@example.com', emailVerified: false, password: 'secret22' },
    })

    expect(response).toEqual({ data: { account: ME, result: { updated: true } }, error: null })
    expect(JSON.stringify(response)).not.toMatch(/END-USER|secret22/)
    expect(google.apiCalls.map((call) => call.url.href)).toEqual([LOOKUP_URL, UPDATE_URL])
    expect(JSON.parse(String(google.apiCalls[1]?.init.body))).toEqual({
      localId: 'u1',
      email: 'b@example.com',
      emailVerified: false,
      password: 'secret22',
    })
  })

  it('when another user has the new email, changes nothing and returns only that field: the record of that user is not included', async () => {
    await connectedWithIdentityToolkit()
    google.api = () => Response.json({ users: [{ localId: 'other', email: 'b@example.com', passwordHash: 'HASH' }] })

    const response = await route('authUserUpdate', {
      target: AUTH_TARGET,
      request: { localId: 'u1', email: 'b@example.com', emailVerified: false },
    })

    expect(response).toEqual({ data: { account: ME, result: { updated: false, conflict: 'email' } }, error: null })
    expect(JSON.stringify(response)).not.toMatch(/other|HASH/)
    expect(google.apiCalls).toHaveLength(1)
  })

  // An old account: connected with `firestore`, and `firebase`, granted before 2026-10-26, comes along in the token
  // (`include_granted_scopes`). When a token is fetched again silently, that one is not asked for.
  it('for an old account that did not grant identitytoolkit (firestore, firebase), asks for identitytoolkit silently and is consent_required: no window and no request', async () => {
    google.next.push({ account: ME, scopes: [DATASTORE, FIREBASE] })
    await googleHandler.googleConnect?.({ scopes: ['firestore'] }, sender)

    for (const [type, request] of [
      ['authUserRead', { localId: 'u1' }],
      ['authUserUpdate', { localId: 'u1', disabled: true }],
    ] as const) {
      const { error } = await route(type, { account: ME, target: AUTH_TARGET, request })

      expect(error && fromMessageError(error), type).toMatchObject({ code: 'google_api_consent_required' })
    }

    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false, false])
    expect(google.flows[1]?.url.searchParams.get('scope')?.split(' ')).toEqual(
      expect.arrayContaining([IDENTITY_TOOLKIT]),
    )
    expect(google.flows[1]?.url.searchParams.get('scope')).not.toContain(FIREBASE)
    expect(google.apiCalls).toHaveLength(0)
  })

  it('throws before getting a token when the message has the wrong shape: REST field names, reserved names, a short password, nothing to change', async () => {
    const cases: [string, unknown, string][] = [
      ['authUserUpdate', { localId: 'u1', disableUser: true }, 'unknown request field disableUser'],
      ['authUserUpdate', { localId: 'u1', deleteAttribute: ['EMAIL'] }, 'unknown request field deleteAttribute'],
      ['authUserUpdate', { localId: 'u1', tenantId: 't', disabled: true }, 'unknown request field tenantId'],
      ['authUserUpdate', { localId: 'u1', customAttributes: '{"sub":"x"}' }, 'reserved claim sub'],
      [
        'authUserUpdate',
        { localId: 'u1', customAttributes: `{"a":"${'x'.repeat(993)}"}` },
        'customAttributes over 1000 bytes',
      ],
      ['authUserUpdate', { localId: 'u1', password: '123' }, 'bad password'],
      ['authUserUpdate', { localId: 'u1', unlinkProviders: ['password'] }, 'bad unlinkProviders'],
      ['authUserUpdate', { localId: 'u1' }, 'nothing to update'],
      ['authUserRead', { localId: 'u1', tenantId: 't' }, 'unknown request field tenantId'],
      ['authUserRead', { localId: '' }, 'bad localId'],
    ]

    for (const [type, request, detail] of cases) {
      const { error } = await route(type, { target: AUTH_TARGET, request })

      expect(error?.message, detail).toBe(`google_api_invalid_request: ${detail}`)
    }

    expect(google.flows).toHaveLength(0)
    expect(google.apiCalls).toHaveLength(0)
  })
})

describe('authUserCreate (2026-10-26)', () => {
  const LOOKUP_URL = 'https://identitytoolkit.googleapis.com/v1/projects/firexport-test/accounts:lookup'
  const PASSWORD = 'Probe-pass-1234'
  const REQUEST = {
    user: { localId: 'u1', email: 'a@example.com', phoneNumber: '+15555550100', customAttributes: '{"role":"admin"}' },
    password: PASSWORD,
  }

  async function connectedWithIdentityToolkit() {
    google.next.push({ account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] })
    await googleHandler.googleConnect?.({ scopes: ['identityToolkit'] }, sender)
  }

  it('a lookup and then a batchCreate with the identityToolkit scope: the password goes out only as rawPassword and is not in the response', async () => {
    await connectedWithIdentityToolkit()
    google.api = (url) =>
      url.href === LOOKUP_URL ? Response.json({ kind: 'identitytoolkit#GetAccountInfoResponse' }) : Response.json({})

    const response = await route('authUserCreate', { target: AUTH_TARGET, request: REQUEST })

    expect(response).toEqual({ data: { account: ME, result: { created: true } }, error: null })
    expect(JSON.stringify(response)).not.toMatch(/token-|Probe-pass/)
    expect(google.apiCalls.map((call) => call.url.href)).toEqual([LOOKUP_URL, AUTH_URL])

    for (const call of google.apiCalls) {
      expect(new Headers(call.init.headers).get('Authorization')).toBe('Bearer token-1')
      expect(new Headers(call.init.headers).has('X-Goog-User-Project')).toBe(false)
    }

    expect(JSON.parse(String(google.apiCalls[0]?.init.body))).toEqual({
      localId: ['u1'],
      email: ['a@example.com'],
      phoneNumber: ['+15555550100'],
    })
    expect(JSON.parse(String(google.apiCalls[1]?.init.body))).toEqual({
      users: [{ ...REQUEST.user, rawPassword: PASSWORD }],
      allowOverwrite: false,
      sanityCheck: true,
    })
  })

  it('when a user collides, does not create and returns only that field: the record of that user is not included', async () => {
    await connectedWithIdentityToolkit()
    google.api = () =>
      Response.json({ users: [{ localId: 'other', phoneNumber: '+15555550100', passwordHash: 'HASH' }] })

    const response = await route('authUserCreate', { target: AUTH_TARGET, request: REQUEST })

    expect(response).toEqual({ data: { account: ME, result: { created: false, conflict: 'phone' } }, error: null })
    expect(JSON.stringify(response)).not.toMatch(/HASH|other/)
    expect(google.apiCalls).toHaveLength(1)
  })

  it('for an old account that did not grant identitytoolkit (firestore, firebase), asks for identitytoolkit silently and is consent_required: there is no request', async () => {
    google.next.push({ account: ME, scopes: [DATASTORE, FIREBASE] })
    await googleHandler.googleConnect?.({ scopes: ['firestore'] }, sender)

    const { error } = await route('authUserCreate', { account: ME, target: AUTH_TARGET, request: REQUEST })

    expect(error && fromMessageError(error)).toMatchObject({ code: 'google_api_consent_required' })
    expect(google.flows.map((flow) => flow.interactive)).toEqual([true, false])
    expect(google.apiCalls).toHaveLength(0)
  })

  it('throws before getting a token when the message has the wrong shape: the error text does not contain the password', async () => {
    const cases: [unknown, string][] = [
      [{ user: { localId: 'u1' }, password: 'Probe-pass-1234' }, 'password needs email'],
      [{ user: { localId: 'u1', email: 'a@example.com' }, password: 'Probe' }, 'bad password'],
      [
        { user: { localId: 'u1', email: 'a@example.com', rawPassword: 'Probe-pass-1234' } },
        'user: unknown field rawPassword',
      ],
      [{ user: { localId: 'u1' }, allowOverwrite: true }, 'unknown request field allowOverwrite'],
      [{ user: { localId: '' } }, 'user: bad localId'],
    ]

    for (const [request, detail] of cases) {
      const { error } = await route('authUserCreate', { target: AUTH_TARGET, request })

      expect(error?.message, detail).toBe(`google_api_invalid_request: ${detail}`)
      expect(error?.message).not.toContain('Probe')
    }

    expect(google.flows).toHaveLength(0)
    expect(google.apiCalls).toHaveLength(0)
  })
})

describe('requestGoogleApi', () => {
  it('restores the error as a GoogleApiError with the same code', async () => {
    // INFO: The types of fakeBrowser make the response of sendMessage void. The real shape of the response is the
    // `{ data, error }` of messageHandler.
    vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockResolvedValue({
      data: null,
      error: { name: 'GoogleApiError', message: 'google_api_consent_required' },
    } as any)

    const error = await requestGoogleApi('googleConnections', {}).catch((e) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect(error.code).toBe('google_api_consent_required')
    expect(error.detail).toBe('')
  })

  it('an error that is not a GoogleApiError is a plain Error', () => {
    expect(fromMessageError({ name: 'Error', message: 'boom' })).not.toBeInstanceOf(GoogleApiError)
    expect(fromMessageError({ name: 'GoogleApiError', message: 'NOT_FOUND: no c/d' })).toMatchObject({
      code: 'NOT_FOUND',
      detail: 'no c/d',
    })
  })
})
