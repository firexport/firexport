import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import {
  buildAuthUrl,
  connect as connectFlow,
  decodeJwtPayload,
  disconnect,
  GOOGLE_TOKENS_KEY,
  getAccessToken,
  invalidateToken,
  isOAuthAvailable,
  isSignedOutError,
  listConnections,
  parseAuthRedirect,
  signInSilently,
} from '../entrypoints/background/google/oauth'
import { GOOGLE_ACCOUNTS_KEY, GOOGLE_API_SCOPES, GoogleApiError, isGoogleApiScope } from '../utils/googleApi'
import {
  DATASTORE,
  FIREBASE,
  IDENTITY_TOOLKIT,
  idToken,
  installFakeGoogle,
  PROFILE,
  REDIRECT_URI,
} from './helpers/fakeGoogle'
import type { FakeGoogle } from './helpers/fakeGoogle'

// This is a regression test. It asserts the token side of the Google API support (2026-10-12) as the correct behavior:
// tokens stay only in storage.session, only `connect` opens a window, an expired token is fetched again silently
// (`prompt=none` + `login_hint`), and when that fails it throws consent_required. The real Google flow was not measured
// (there was no client); the shape of the fake is described in the header comment of helpers/fakeGoogle.ts. Since
// 2026-11-06 the flow is `token id_token`, and a window the user opened always asks for the sign-in marker (`profile`)
// as well. The real flow was measured that day.

/** The connection side of connecting (signing in): most tests do not look at the identity. */
async function connect(...args: Parameters<typeof connectFlow>) {
  return (await connectFlow(...args)).connection
}

const client = vi.hoisted(() => ({ id: 'test-client.apps.googleusercontent.com' }))

vi.mock('../entrypoints/background/google/clientId', () => ({
  get GOOGLE_OAUTH_CLIENT_ID() {
    return client.id
  },
}))

const ME = 'me@example.com'
const OTHER = 'other@example.com'

let google: FakeGoogle

beforeEach(() => {
  client.id = 'test-client.apps.googleusercontent.com'
  vi.stubEnv('BROWSER', 'chrome')
  google = installFakeGoogle()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function stored() {
  const local = (await fakeBrowser.storage.local.get(GOOGLE_ACCOUNTS_KEY))[GOOGLE_ACCOUNTS_KEY]
  const session = (await fakeBrowser.storage.session.get(GOOGLE_TOKENS_KEY))[GOOGLE_TOKENS_KEY]

  return { local, session }
}

async function expireToken(account: string) {
  const { session } = await stored()
  session[account].expiresAt = Date.now() + 30_000
  await fakeBrowser.storage.session.set({ [GOOGLE_TOKENS_KEY]: session })
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (e) {
    return e instanceof GoogleApiError ? e.code : `not GoogleApiError: ${e}`
  }

  return 'resolved'
}

describe('buildAuthUrl', () => {
  const base = {
    clientId: 'cid',
    redirectUri: REDIRECT_URI,
    scopes: [DATASTORE],
    state: 's1',
    nonce: 'n1',
    profile: false,
  }

  it('implicit flow: receives two tokens (access and ID) directly without a secret, and includes the scopes granted earlier', () => {
    const url = new URL(buildAuthUrl({ ...base, interactive: true }))

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    // INFO: Measured 2026-11-06: `token` alone, or `id_token` alone + `include_granted_scopes`, did not redirect for an
    // account without a grant. This combination returned in 0.3 seconds.
    expect(url.searchParams.get('response_type')).toBe('token id_token')
    expect(url.searchParams.get('nonce')).toBe('n1')
    expect(url.searchParams.get('client_id')).toBe('cid')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI)
    expect(url.searchParams.get('include_granted_scopes')).toBe('true')
    expect(url.searchParams.get('state')).toBe('s1')
    expect(url.searchParams.get('scope')).toBe(`openid email ${DATASTORE}`)
    expect(url.searchParams.has('client_secret')).toBe(false)
  })

  it('asking for the sign-in marker puts profile in the scopes', () => {
    const url = new URL(buildAuthUrl({ ...base, profile: true, interactive: true }))

    expect(url.searchParams.get('scope')).toBe(`openid email profile ${DATASTORE}`)
  })

  it('opening a window without knowing the account lets the user choose one', () => {
    const url = new URL(buildAuthUrl({ ...base, interactive: true }))

    expect(url.searchParams.get('prompt')).toBe('select_account')
    expect(url.searchParams.has('login_hint')).toBe(false)
  })

  it('opening a window for a known account uses that account, and asks only for the new scopes, without a prompt', () => {
    const url = new URL(buildAuthUrl({ ...base, interactive: true, account: ME }))

    expect(url.searchParams.get('login_hint')).toBe(ME)
    expect(url.searchParams.has('prompt')).toBe(false)
  })

  it('the silent flow uses prompt=none', () => {
    const url = new URL(buildAuthUrl({ ...base, interactive: false, account: ME }))

    expect(url.searchParams.get('prompt')).toBe('none')
    expect(url.searchParams.get('login_hint')).toBe(ME)
  })
})

describe('parseAuthRedirect', () => {
  const id = (claims: Record<string, unknown>) => idToken({ email: 'Me@Example.com', nonce: 'n1', ...claims })

  it('reads the token, lifetime and scopes from the fragment, and the account and name from the ID token: the account in lowercase', () => {
    expect(
      parseAuthRedirect(
        `${REDIRECT_URI}#state=s1&access_token=t&token_type=Bearer&expires_in=3599&scope=openid%20${encodeURIComponent(DATASTORE)}&id_token=${id({ name: 'Jane Doe' })}`,
        's1',
        'n1',
      ),
    ).toEqual({
      accessToken: 't',
      expiresIn: 3599,
      scopes: ['openid', DATASTORE],
      identity: { idToken: id({ name: 'Jane Doe' }), email: ME, name: 'Jane Doe' },
    })
  })

  it('a missing ID token, a different nonce or a missing email means nothing was received', () => {
    const ok = `${REDIRECT_URI}#state=s1&access_token=t&expires_in=3599`

    expect(() => parseAuthRedirect(ok, 's1', 'n1')).toThrow('google_api_consent_required: no id token')
    expect(() => parseAuthRedirect(`${ok}&id_token=${id({ nonce: 'evil' })}`, 's1', 'n1')).toThrow(
      'google_api_invalid_request: nonce mismatch',
    )
    expect(() => parseAuthRedirect(`${ok}&id_token=${id({ email: undefined })}`, 's1', 'n1')).toThrow(
      'google_api_consent_required: no account email',
    )
  })

  it('decodes the body of a JWT as UTF-8: with atob alone, Korean names come out broken', () => {
    expect(decodeJwtPayload(idToken({ name: '홍길동' }))?.name).toBe('홍길동')
    expect(decodeJwtPayload('not-a-jwt')).toBeNull()
  })

  it('signed out (no grant) means only the no-consent errors Google returned by redirect: not a denial, an account mismatch or a temporary failure', () => {
    const signedOut = (fragment: string) => {
      try {
        parseAuthRedirect(`${REDIRECT_URI}#state=s1&${fragment}`, 's1', 'n1')
      } catch (e) {
        return isSignedOutError(e)
      }

      return 'resolved'
    }

    expect(signedOut('error=interaction_required')).toBe(true)
    expect(signedOut('error=consent_required')).toBe(true)
    expect(signedOut('error=access_denied')).toBe(false)
    expect(isSignedOutError(new GoogleApiError('google_api_consent_required', 'account mismatch'))).toBe(false)
    expect(isSignedOutError(new GoogleApiError('google_api_unreachable'))).toBe(false)
  })

  it('a different state is not a response to our flow: it is discarded even with a token', () => {
    expect(() => parseAuthRedirect(`${REDIRECT_URI}#state=evil&access_token=t&expires_in=3599`, 's1', 'n1')).toThrow(
      'google_api_invalid_request: state mismatch',
    )
  })

  it('access_denied is a denial, and any other error means consent is needed again', () => {
    expect(() => parseAuthRedirect(`${REDIRECT_URI}#state=s1&error=access_denied`, 's1', 'n1')).toThrow(
      'google_api_consent_cancelled',
    )
    expect(() => parseAuthRedirect(`${REDIRECT_URI}#state=s1&error=interaction_required`, 's1', 'n1')).toThrow(
      'google_api_consent_required',
    )
    // Also reads an error that Google puts in the query.
    expect(() => parseAuthRedirect(`${REDIRECT_URI}?state=s1&error=consent_required`, 's1', 'n1')).toThrow(
      'google_api_consent_required',
    )
  })

  it('a missing token or lifetime means nothing was received', () => {
    expect(() => parseAuthRedirect(`${REDIRECT_URI}#state=s1&expires_in=3599`, 's1', 'n1')).toThrow('no token')
    expect(() => parseAuthRedirect(`${REDIRECT_URI}#state=s1&access_token=t`, 's1', 'n1')).toThrow('no token')
  })
})

describe('availability', () => {
  it('with an empty client ID, this whole path is unavailable: no window and no request', async () => {
    client.id = ''

    expect(isOAuthAvailable()).toBe(false)
    expect(await codeOf(connect(['firestore']))).toBe('google_api_unavailable')
    expect(await codeOf(getAccessToken(['firestore'], ME))).toBe('google_api_unavailable')
    expect(google.flows).toHaveLength(0)
  })

  it('a build without the identity API (prod, which lacks the permission) is unavailable too', () => {
    const identity = fakeBrowser.identity
    ;(fakeBrowser as any).identity = undefined

    try {
      expect(isOAuthAvailable()).toBe(false)
    } finally {
      ;(fakeBrowser as any).identity = identity
    }
  })
})

describe('connect', () => {
  it('receives through a window, and keeps the account in local and the token only in session', async () => {
    google.next.push({ account: ME })

    const connection = await connect(['firestore'])

    expect(connection).toEqual({ account: ME, scopes: ['firestore'], expiresAt: expect.any(Number) })
    expect(google.flows).toHaveLength(1)
    expect(google.flows[0]?.interactive).toBe(true)
    expect(google.flows[0]?.url.searchParams.get('prompt')).toBe('select_account')
    // INFO: A window the user opened also signs in (since 2026-11-06, by design: pressing a feature that writes while
    // not signed in asks for everything at once).
    expect(google.flows[0]?.url.searchParams.get('scope')).toBe(`openid email profile ${DATASTORE}`)

    const { local, session } = await stored()

    expect(local).toEqual({ [ME]: { scopes: expect.arrayContaining([DATASTORE]) } })
    expect(JSON.stringify(local)).not.toContain('token-')
    expect(session[ME].accessToken).toBe('token-1')

    // INFO: local, which content scripts can read, does not contain a single character of the token.
    const everythingLocal = await fakeBrowser.storage.local.get(null)
    expect(JSON.stringify(everythingLocal)).not.toContain('token-1')
  })

  it('when the user chooses another account, that account is connected', async () => {
    google.next.push({ account: OTHER })

    expect((await connect(['firestore'], ME)).account).toBe(OTHER)
    expect(google.flows[0]?.url.searchParams.get('login_hint')).toBe(ME)
  })

  it('also returns the identity (the ID token with its account and name), used to sign in to cloud save: called without scopes, it only signs in', async () => {
    google.next.push({ account: ME, scopes: [] })

    const { connection, identity } = await connectFlow([], ME)

    expect(connection).toEqual({ account: ME, scopes: [], expiresAt: expect.any(Number) })
    expect(identity).toEqual({ idToken: expect.any(String), email: ME, name: null })
    expect(google.flows[0]?.url.searchParams.get('scope')).toBe('openid email profile')
    expect(JSON.stringify(await fakeBrowser.storage.session.get(null))).not.toContain(identity.idToken)
  })

  it('closing the window or denying gives consent_cancelled and leaves nothing behind', async () => {
    google.next.push({ reject: true })
    expect(await codeOf(connect(['firestore']))).toBe('google_api_consent_cancelled')

    google.next.push({ error: 'access_denied' })
    expect(await codeOf(connect(['firestore']))).toBe('google_api_consent_cancelled')

    expect(await stored()).toEqual({ local: undefined, session: undefined })
  })
})

describe('getAccessToken', () => {
  it('uses a live token as is, without a window', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])

    expect(await getAccessToken(['firestore'])).toEqual({ account: ME, accessToken: 'token-1' })
    expect(google.flows).toHaveLength(1)
  })

  it('fetches an expiring token again silently (prompt=none, login_hint), and adds the two properties of the silent flow on Chrome', async () => {
    google.next.push({ account: ME }, { account: ME })
    await connect(['firestore'])
    await expireToken(ME)

    expect(await getAccessToken(['firestore'], ME)).toEqual({ account: ME, accessToken: 'token-2' })

    const silent = google.flows[1]
    expect(silent?.interactive).toBe(false)
    expect(silent?.url.searchParams.get('prompt')).toBe('none')
    expect(silent?.url.searchParams.get('login_hint')).toBe(ME)
    expect(silent?.details).toMatchObject({ abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 10_000 })
  })

  it('does not add the properties only Chrome knows on Firefox: an unknown property makes the call throw', async () => {
    vi.stubEnv('BROWSER', 'firefox')
    google.next.push({ account: ME })

    await getAccessToken(['firestore'], ME)

    expect(Object.keys(google.flows[0]?.details ?? {}).sort()).toEqual(['interactive', 'url'])
  })

  it('after the browser restarts (no token, only the account), gets a token for that account silently', async () => {
    google.next.push({ account: ME }, { account: ME })
    await connect(['firestore'])
    await fakeBrowser.storage.session.clear()

    expect((await getAccessToken(['firestore'])).accessToken).toBe('token-2')
    expect(google.flows[1]?.interactive).toBe(false)
  })

  it('gives consent_required when the silent flow fails, without opening a window', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])
    await expireToken(ME)
    google.next.push({ error: 'interaction_required' })

    expect(await codeOf(getAccessToken(['firestore'], ME))).toBe('google_api_consent_required')
    expect(google.flows.filter((flow) => flow.interactive)).toHaveLength(1)

    // When the browser itself ends the flow (timeout, network), it is a temporary failure: no consent means only the
    // `error` that Google returned by redirect (measured 2026-11-06).
    google.next.push({ reject: true })
    expect(await codeOf(getAccessToken(['firestore'], ME))).toBe('google_api_unreachable')
  })

  it('does not use a token of an account other than login_hint', async () => {
    google.next.push({ account: OTHER })

    expect(await codeOf(getAccessToken(['firestore'], ME))).toBe('google_api_consent_required')
  })

  it('without an account: consent_required when there is no connection, account_required when there are two or more', async () => {
    expect(await codeOf(getAccessToken(['firestore']))).toBe('google_api_consent_required')

    google.next.push({ account: ME }, { account: OTHER })
    await connect(['firestore'])
    await connect(['firestore'])

    expect(await codeOf(getAccessToken(['firestore']))).toBe('google_api_account_required')
    expect((await getAccessToken(['firestore'], OTHER)).accessToken).toBe('token-2')
    expect(google.flows).toHaveLength(2)
  })

  it('there is only one silent flow even when several reads arrive at the moment the token expires', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])
    await expireToken(ME)
    google.fallback = { account: ME }

    const tokens = await Promise.all([1, 2, 3].map(() => getAccessToken(['firestore'], ME)))

    expect(new Set(tokens.map((token) => token.accessToken))).toEqual(new Set(['token-2']))
    expect(google.flows).toHaveLength(2)
  })

  it('when an account that has only firestore asks for identityToolkit, one silent flow asks for both scopes, and failing gives consent_required: no window', async () => {
    // INFO: The Authentication dialogs (import, claims, advanced "Add user"; all three use identityToolkit since
    // 2026-10-26) take this path: the popup connected with firestore only, and the dialog asks for that scope. The
    // dialogs look at the scopes in googleConnections first and show "Allow access", but a message that skips that must
    // not open a window either.
    google.next.push({ account: ME })
    await connect(['firestore'])

    expect(await codeOf(getAccessToken(['identityToolkit'], ME))).toBe('google_api_consent_required')

    const silent = google.flows[1]
    expect(google.flows).toHaveLength(2)
    expect(silent?.interactive).toBe(false)
    // The stored scopes that are in use now ∪ the scopes asked for.
    expect(silent?.url.searchParams.get('scope')?.split(' ')).toEqual(
      expect.arrayContaining([DATASTORE, IDENTITY_TOOLKIT]),
    )
    expect(silent?.url.searchParams.get('login_hint')).toBe(ME)
    expect((await stored()).local).toEqual({ [ME]: { scopes: expect.not.arrayContaining([IDENTITY_TOOLKIT]) } })
  })

  it('after invalidateToken, gets a new one silently', async () => {
    google.next.push({ account: ME }, { account: ME })
    await connect(['firestore'])
    await invalidateToken(ME)

    expect((await getAccessToken(['firestore'], ME)).accessToken).toBe('token-2')
  })
})

describe('disconnect · listConnections', () => {
  it('the list has no tokens', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])

    const connections = await listConnections()

    expect(connections).toEqual([{ account: ME, scopes: ['firestore'], expiresAt: expect.any(Number) }])
    expect(JSON.stringify(connections)).not.toContain('token-')
  })

  it('after identityToolkit is granted too, the scopes in local are the union and the list has both names', async () => {
    // INFO: Because of `include_granted_scopes=true`, Google gives a token that also holds the scopes granted earlier
    // (from the documentation; not measured with our client). So the fake returns both scopes in the second flow too.
    // `remember` writes the received scopes as they are.
    google.next.push({ account: ME }, { account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] })
    await connect(['firestore'])

    const connection = await connect(['identityToolkit'], ME)

    expect(google.flows[1]?.interactive).toBe(true)
    expect(google.flows[1]?.url.searchParams.get('scope')).toBe(`openid email profile ${IDENTITY_TOOLKIT}`)
    expect(google.flows[1]?.url.searchParams.get('login_hint')).toBe(ME)
    expect(connection).toEqual({ account: ME, scopes: ['firestore', 'identityToolkit'], expiresAt: expect.any(Number) })
    expect((await stored()).local).toEqual({ [ME]: { scopes: expect.arrayContaining([DATASTORE, IDENTITY_TOOLKIT]) } })
    expect(await listConnections()).toEqual([
      { account: ME, scopes: ['firestore', 'identityToolkit'], expiresAt: expect.any(Number) },
    ])

    // After a browser restart (no token) too, the stored scopes give both names.
    await fakeBrowser.storage.session.clear()
    expect((await listConnections())[0]?.scopes).toEqual(['firestore', 'identityToolkit'])
    // That single token is used for reading and writing Firestore as well (one token per account).
    google.next.push({ account: ME, scopes: [DATASTORE, IDENTITY_TOOLKIT] })
    expect((await getAccessToken(['firestore'], ME)).accessToken).toBe('token-3')
    expect(await getAccessToken(['identityToolkit'], ME)).toEqual({ account: ME, accessToken: 'token-3' })
    expect(google.flows).toHaveLength(3)
  })

  it('a silent renewal asks for profile only when that account granted the sign-in marker: so that renewal does not fail over the marker for an account that granted only permissions', async () => {
    // An account that granted only permissions (an old account that was only "connected": no profile in the stored
    // scopes)
    await fakeBrowser.storage.local.set({ [GOOGLE_ACCOUNTS_KEY]: { [ME]: { scopes: ['openid', 'email', DATASTORE] } } })
    google.next.push({ account: ME })
    await getAccessToken(['firestore'], ME)
    expect(google.flows[0]?.url.searchParams.get('scope')).toBe(`openid email ${DATASTORE}`)

    // A signed-in account (profile is in the stored scopes)
    await fakeBrowser.storage.local.set({
      [GOOGLE_ACCOUNTS_KEY]: { [OTHER]: { scopes: ['openid', 'email', 'profile', PROFILE, DATASTORE] } },
    })
    google.next.push({ account: OTHER, profile: true })
    await getAccessToken(['firestore'], OTHER)
    expect(google.flows[1]?.url.searchParams.get('scope')).toBe(`openid email profile ${DATASTORE}`)
  })

  it('the silent sign-in (signInSilently) asks for profile and keeps the received token in the list of connections: permissions granted on another computer come with it', async () => {
    google.next.push({ account: ME, profile: true, scopes: [DATASTORE] })

    const identity = await signInSilently(ME)

    expect(identity.email).toBe(ME)
    expect(google.flows[0]?.interactive).toBe(false)
    expect(google.flows[0]?.url.searchParams.get('scope')).toBe('openid email profile')
    expect(google.flows[0]?.url.searchParams.get('include_granted_scopes')).toBe('true')
    expect(await listConnections()).toEqual([{ account: ME, scopes: ['firestore'], expiresAt: expect.any(Number) }])
  })

  it('after a browser restart there are only the account and the scopes, and expiresAt is null', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])
    await fakeBrowser.storage.session.clear()

    expect(await listConnections()).toEqual([{ account: ME, scopes: ['firestore'], expiresAt: null }])
  })

  it('disconnecting forgets the account on this device and revokes the grant at Google: the token goes in the body, not the URL', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])

    await disconnect(ME)

    expect(google.revoked).toEqual(['token-1'])
    expect(await listConnections()).toEqual([])
    expect((await stored()).session).toEqual({})
  })

  it('without a token, gets one silently, revokes it, and does not keep that token either', async () => {
    google.next.push({ account: ME }, { account: ME })
    await connect(['firestore'])
    await fakeBrowser.storage.session.clear()

    await disconnect(ME)

    expect(google.revoked).toEqual(['token-2'])
    expect(await stored()).toEqual({ local: {}, session: {} })
  })

  it('an account that is not in the list of connections (the old state of being signed in only through cloud save) is revoked too, with a token obtained by the sign-in marker', async () => {
    google.next.push({ account: ME, profile: true, scopes: [] })

    await disconnect(ME)

    expect(google.flows[0]?.url.searchParams.get('scope')).toBe('openid email profile')
    expect(google.revoked).toEqual(['token-1'])
    expect(await listConnections()).toEqual([])
  })

  it('forgets on this device even when revoking fails', async () => {
    google.next.push({ account: ME })
    await connect(['firestore'])
    await fakeBrowser.storage.session.clear()
    google.next.push({ error: 'interaction_required' })

    await disconnect(ME)

    expect(google.revoked).toEqual([])
    expect(await listConnections()).toEqual([])
  })
})

// **regression test** (2026-10-26). `firebase` (`…/auth/firebase`) was removed from the scope names: the Authentication
// import moved to `identityToolkit`, so nothing asks for it any more, and that scope was about to be taken out of the
// data access of the OAuth consent screen (if a removed scope is still asked for, the "unverified app" warning can
// appear, according to Google's documentation). Even with an **account that received that scope earlier**: what is
// stored stays as received (it comes along in the token because of `include_granted_scopes`), but its name is not in
// the list, and it is not asked for when renewing silently or when getting the token to revoke on disconnect.
describe('a scope no longer used (firebase, 2026-10-26)', () => {
  it('cannot be asked for by name: the scope check of messages (`isGoogleApiScope`) filters it out', () => {
    expect(isGoogleApiScope('firebase')).toBe(false)
    expect(Object.values(GOOGLE_API_SCOPES)).not.toContain(FIREBASE)
  })

  it('a firebase scope received earlier stays in storage, but its name is not in the list and the silent renewal does not ask for it', async () => {
    google.next.push({ account: ME, scopes: [DATASTORE, FIREBASE] })
    await connect(['firestore'])

    expect((await stored()).local).toEqual({ [ME]: { scopes: expect.arrayContaining([DATASTORE, FIREBASE]) } })
    expect((await listConnections())[0]?.scopes).toEqual(['firestore'])

    await expireToken(ME)
    google.next.push({ account: ME, scopes: [DATASTORE, FIREBASE] })
    await getAccessToken(['firestore'], ME)

    expect(google.flows[1]?.interactive).toBe(false)
    expect(google.flows[1]?.url.searchParams.get('scope')).toBe(`openid email ${DATASTORE}`)
  })

  it('when an account connected only with firebase asks for identityToolkit, only that scope is asked for', async () => {
    await fakeBrowser.storage.local.set({ [GOOGLE_ACCOUNTS_KEY]: { [ME]: { scopes: ['openid', 'email', FIREBASE] } } })
    google.next.push({ account: ME, scopes: [IDENTITY_TOOLKIT] })

    expect((await getAccessToken(['identityToolkit'], ME)).account).toBe(ME)
    expect(google.flows).toHaveLength(1)
    expect(google.flows[0]?.interactive).toBe(false)
    expect(google.flows[0]?.url.searchParams.get('scope')).toBe(`openid email ${IDENTITY_TOOLKIT}`)
  })

  it('getting the token to revoke on disconnect does not ask for firebase either: with nothing left, only openid and email', async () => {
    await fakeBrowser.storage.local.set({
      [GOOGLE_ACCOUNTS_KEY]: {
        [ME]: { scopes: [DATASTORE, FIREBASE] },
        [OTHER]: { scopes: ['openid', 'email', FIREBASE] },
      },
    })
    google.next.push({ account: ME }, { account: OTHER })

    await disconnect(ME)
    await disconnect(OTHER)

    expect(google.flows.map((flow) => flow.url.searchParams.get('scope'))).toEqual([
      `openid email ${DATASTORE}`,
      'openid email',
    ])
    expect(google.flows.every((flow) => !flow.interactive)).toBe(true)
    expect(google.revoked).toHaveLength(2)
    expect(await listConnections()).toEqual([])
  })
})
