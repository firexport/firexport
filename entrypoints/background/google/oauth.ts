import { GOOGLE_ACCOUNTS_KEY, GOOGLE_API_ERRORS, GOOGLE_API_SCOPES, GoogleApiError } from '../../../utils/googleApi'
import type { GoogleApiScope, GoogleConnection } from '../../../utils/googleApi'
import { GOOGLE_OAUTH_CLIENT_ID } from './clientId'

// This is where OAuth tokens from the user's Google account are received and held (decided 2026-10-12). Tokens **never
// leave the background**: on the console page they would pass through the window bridge, which has no origin check, and
// any script of that page could read them. Callers send only what to do as a message and get only the result back
// (google.message.ts).
//
// **The flow is the implicit one of `identity.launchWebAuthFlow` (`response_type=token`).** Why:
// - `identity.getAuthToken` works only in Google Chrome (Edge and Brave throw, and Firefox does not have it).
//   launchWebAuthFlow exists in all Chromium-based browsers and in Firefox, so there is one version of the code.
// - The authorization code flow needs a client secret to exchange the code for a token (Google's web clients require it
//   even with PKCE). An extension has nowhere to hide a secret, and we have no server. Implicit gives the token
//   directly, without a secret.
// - In exchange there is no refresh token. A token lasts one hour, and when it expires a new one is fetched
//   **silently** (`interactive: false` + `prompt=none` + `login_hint`): this works as long as the browser's Google
//   sign-in is alive and the account has not revoked the grant. Otherwise it throws `google_api_consent_required`, and
//   `connect` opens a window where the user pressed. **Only `connect` opens a window**: a consent window never pops up
//   by itself in the middle of a read or write.
//
// **Storage is split in two.** The accounts and the scopes they granted (no tokens) are in storage.local, so that after
// a browser restart a token can be fetched silently for that account. Tokens are only in storage.session: they do not
// stay on disk, they survive the MV3 service worker going down and coming back, and **content scripts cannot read
// them** (the default access level is TRUSTED_CONTEXTS; Firefox does not give them to content scripts either).
//
// The redirect URI is `identity.getRedirectURL()`: on Chrome
// `https://jffbbophhgjoholadeeehbkecddgajhc.chromiumapp.org/`, on Firefox
// `https://<hash of the add-on ID>.extensions.allizom.org/`. Both must be registered in the OAuth client (of the web
// application type).
//
// **Since 2026-11-06 this is the same thing as signing in** (by design: there is one sign-in, and permissions are
// requested when they are used). The flow is `response_type=token id_token` + `nonce`: one window gives both the access
// token (for Google APIs; it stays only here, as before) and the ID token (for the Firebase sign-in of cloud save; it
// goes only to firebaseAuth.ts). So the separate identity flow of cloud save (backupIdentity.ts) was removed. The
// account is the `email` of the ID token (userinfo is not called separately).
// - A window the user opened always asks for `profile` (the sign-in marker): the window that grants permissions signs
//   in at the same time (by design: pressing a feature that writes while not signed in asks for everything at once).
// - The silent flow asks for it only when that account has already granted `profile`, so that renewal does not fail
//   over the marker for an account that was only "connected" (permissions only).
// - Measured 2026-11-06: for an account without a grant, this combination redirects with `interaction_required` in 0.3
//   seconds. `token` alone, or `id_token` alone + `include_granted_scopes`, showed a page without redirecting and
//   waited the full 10 seconds (which is how this flow had behaved until then).
// - When the silent flow ends without a redirect (timeout, network), it is a **temporary failure**
//   (`google_api_unreachable`). No consent means only the `error` Google returned by redirect.

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'

/** Always asked for, to know which account a token belongs to. Neither is a sensitive scope. */
const IDENTITY_SCOPES = ['openid', 'email']

/**
 * The sign-in marker (2026-11-06). For cloud save, "this account has signed in" is a record on Google's side: for an
 * account without the marker, Google turns the silent sign-in away and that identity never reaches Firebase. Google
 * returns the grant as both `profile` and this URL.
 */
const PROFILE_SCOPE = 'profile'
const PROFILE_SCOPE_URL = 'https://www.googleapis.com/auth/userinfo.profile'

/**
 * The `error` values with which Google says "no consent". Any other `error` is also taken to mean that consent is
 * needed again.
 */
const NO_CONSENT_ERRORS = ['consent_required', 'interaction_required', 'login_required', 'account_selection_required']

/**
 * The identity the flow received: the ID token (JWT) and its claims. **The claims are not verified** (Firebase checks
 * the signature). The ID token goes only to firebaseAuth.ts.
 */
export type GoogleIdentity = { idToken: string; email: string; name: string | null }

/**
 * The token in use for each account, in storage.session. The key of the account list (`GOOGLE_ACCOUNTS_KEY`) is in
 * utils/googleApi.ts because the popup listens to it too.
 */
export const GOOGLE_TOKENS_KEY = 'googleOAuthTokens'

/**
 * From this long before it expires, a token is no longer used and a new one is fetched, so that it does not expire
 * while a request is on its way.
 */
const EXPIRY_MARGIN_MS = 60_000
/** The longest wait when fetching silently (Chrome's `timeoutMsForNonInteractive`). */
const SILENT_TIMEOUT_MS = 10_000

type AccountRecord = { scopes: string[] }
type TokenRecord = { accessToken: string; expiresAt: number; scopes: string[] }
type Grant = TokenRecord & { account: string; identity: GoogleIdentity }

/**
 * Whether this path can be used in this build. It needs a client ID and the `identity` permission (present in every
 * build since 2026-10-21 (1.4.14); see `GOOGLE_API_RELEASE` in scripts/google-api-release.mjs).
 */
export function isOAuthAvailable(): boolean {
  return GOOGLE_OAUTH_CLIENT_ID !== '' && typeof browser.identity?.launchWebAuthFlow === 'function'
}

/**
 * The URL of the consent screen. A pure function. The silent flow uses `prompt=none`; opening a window without knowing
 * the account lets the user choose one.
 */
export function buildAuthUrl(options: {
  clientId: string
  redirectUri: string
  scopes: string[]
  state: string
  nonce: string
  /** Whether to ask for the sign-in marker (`profile`) too. */
  profile: boolean
  account?: string
  interactive: boolean
}): string {
  const identity = options.profile ? [...IDENTITY_SCOPES, PROFILE_SCOPE] : IDENTITY_SCOPES
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: 'token id_token',
    scope: [...new Set([...identity, ...[...options.scopes].sort()])].join(' '),
    // INFO: The token also holds the scopes this client was granted earlier: even though each feature asks for its own
    // scopes, there is one token. Scopes granted on another computer come too (measured 2026-11-06).
    include_granted_scopes: 'true',
    state: options.state,
    nonce: options.nonce,
  })

  if (options.account) {
    params.set('login_hint', options.account)
  }

  if (!options.interactive) {
    params.set('prompt', 'none')
  } else if (!options.account) {
    params.set('prompt', 'select_account')
  }

  return `${AUTH_ENDPOINT}?${params}`
}

/**
 * Takes the two tokens out of the redirected URL. A pure function. When `state` or `nonce` differs, it is not a
 * response to our flow and is discarded. `access_denied` from Google means the user denied it, and any other error
 * (`interaction_required`, `consent_required` …) means a window has to ask again.
 */
export function parseAuthRedirect(
  redirected: string,
  expectedState: string,
  expectedNonce: string,
): { accessToken: string; expiresIn: number; scopes: string[]; identity: GoogleIdentity } {
  const url = new URL(redirected)
  const fragment = new URLSearchParams(url.hash.slice(1))
  const read = (key: string) => fragment.get(key) ?? url.searchParams.get(key)

  if (read('state') !== expectedState) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'state mismatch')
  }

  const error = read('error')

  if (error) {
    throw new GoogleApiError(
      error === 'access_denied' ? GOOGLE_API_ERRORS.consentCancelled : GOOGLE_API_ERRORS.consentRequired,
      error,
    )
  }

  const accessToken = fragment.get('access_token')
  const expiresIn = Number(fragment.get('expires_in'))

  if (!accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'no token')
  }

  const idToken = fragment.get('id_token')
  const claims = idToken ? decodeJwtPayload(idToken) : null

  if (!idToken || claims === null) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'no id token')
  }

  if (claims.nonce !== expectedNonce) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'nonce mismatch')
  }

  // INFO: In lowercase, because it is compared with the console account email the caller passes.
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''

  if (!email) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'no account email')
  }

  return {
    accessToken,
    expiresIn,
    scopes: (fragment.get('scope') ?? '').split(' ').filter(Boolean),
    identity: { idToken, email, name: typeof claims.name === 'string' && claims.name ? claims.name : null },
  }
}

/**
 * Reads the body of a JWT. The signature is not checked. Decoded as UTF-8: with `atob` alone, Korean names come out
 * broken.
 */
export function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const part = jwt.split('.')[1]

  if (!part) {
    return null
  }

  try {
    const base64 = part
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(part.length / 4) * 4, '=')
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes))

    return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * Whether Google answered by redirect that this account has no grant. This alone decides that the user signed out
 * (revoked on another computer). Temporary failures and account mismatches do not count.
 */
export function isSignedOutError(e: unknown): boolean {
  return (
    e instanceof GoogleApiError && e.code === GOOGLE_API_ERRORS.consentRequired && NO_CONSENT_ERRORS.includes(e.detail)
  )
}

/**
 * Opens a window to sign in (and, when scopes are given, to grant permissions at the same time) and receives the
 * tokens. **Call it only where the user pressed.** With `account`, it uses that account (asking only for what was not
 * granted yet); without it, the user chooses one. If the user chooses another account, that is the one: the returned
 * `account` is the real one. The identity (`identity`) is used to sign in to cloud save (google.message.ts →
 * cloudBackup/engine.ts). Google's consent screen can ask for each permission with its own checkbox; if the user
 * unticks one, the result comes back without that scope (measured 2026-11-06; the caller looks at `connection.scopes`).
 */
export async function connect(
  scopes: GoogleApiScope[],
  account?: string,
): Promise<{ connection: GoogleConnection; identity: GoogleIdentity }> {
  assertAvailable()

  const grant = await runFlow(scopeUrls(scopes), account, true, true)

  return { connection: toConnection(grant), identity: grant.identity }
}

/**
 * Signs in silently: called by the session of cloud save (firebaseAuth.ts). It asks for `profile`, so if that account
 * has never signed in (including an account that granted only permissions), Google turns it away (`consent_required`).
 * The received token is kept in the list of connections too: permissions that account granted on another computer come
 * with it (signing in also connects).
 */
export async function signInSilently(account: string): Promise<GoogleIdentity> {
  assertAvailable()

  const accounts = await readAccounts()
  const grant = await renewSilently(account, currentScopeUrls(accounts[account]?.scopes ?? []), true)

  return grant.identity
}

/**
 * The token of that account. If the one held covers all the scopes and is still alive, that one; otherwise a new one is
 * fetched **silently**. If that fails, `google_api_consent_required`. Without `account`, the connected account is used
 * only when there is exactly one.
 */
export async function getAccessToken(
  scopes: GoogleApiScope[],
  account?: string,
): Promise<{ account: string; accessToken: string }> {
  assertAvailable()

  const accounts = await readAccounts()
  const key = pickAccount(accounts, account)
  const wanted = scopeUrls(scopes)
  const token = (await readTokens())[key]

  if (token && covers(token.scopes, wanted) && token.expiresAt - EXPIRY_MARGIN_MS > Date.now()) {
    return { account: key, accessToken: token.accessToken }
  }

  // INFO: The scopes that account granted earlier are asked for too (there is one token per account, and the token of
  // another feature must not lose its scope). But **only the ones in use now** (`currentScopeUrls`, 2026-10-26). If a
  // scope that was granted earlier but is no longer used (`firebase`) is still asked for, the "unverified app" warning
  // can appear once that scope is taken out of the OAuth consent screen (Google's documentation).
  const granted = accounts[key]?.scopes ?? []
  const grant = await renewSilently(key, [...new Set([...currentScopeUrls(granted), ...wanted])], hasProfile(granted))

  return { account: grant.account, accessToken: grant.accessToken }
}

/**
 * Discards the token of that account, when Google answered 401 (UNAUTHENTICATED). The next `getAccessToken` fetches a
 * new one silently.
 */
export async function invalidateToken(account: string): Promise<void> {
  const tokens = await readTokens()

  if (Object.hasOwn(tokens, account)) {
    delete tokens[account]
    await browser.storage.session.set({ [GOOGLE_TOKENS_KEY]: tokens })
  }
}

/**
 * Disconnects. It first forgets the account on this device and then revokes the grant at Google: invalidating one token
 * removes everything that account granted to this client. When no token is held (after a browser restart), it gets one
 * silently and revokes that. Even if revoking fails, this device has already forgotten the account; the user can
 * disconnect it in the Google account settings (myaccount.google.com/permissions).
 */
export async function disconnect(account: string): Promise<void> {
  const [accounts, tokens] = await Promise.all([readAccounts(), readTokens()])
  const known = Object.hasOwn(accounts, account)
  const scopes = accounts[account]?.scopes ?? []
  let accessToken = tokens[account]?.accessToken ?? null

  delete accounts[account]
  delete tokens[account]
  await Promise.all([
    browser.storage.local.set({ [GOOGLE_ACCOUNTS_KEY]: accounts }),
    browser.storage.session.set({ [GOOGLE_TOKENS_KEY]: tokens }),
  ])

  // INFO: The token fetched in order to revoke also asks only for the scopes in use now (the same reason as in
  // `getAccessToken` above). When none is left (an account connected only with scopes no longer used), it asks only for
  // `openid` and `email` (which `buildAuthUrl` always adds): revoking one token removes the whole grant to the client,
  // so a token of any scope will do (measured 2026-11-06: all access tokens of that account were invalid within 2
  // seconds). An account that is not in the list of connections (the old state of being signed in only through cloud
  // save) gets one with the sign-in marker.
  if (accessToken === null && isOAuthAvailable()) {
    accessToken = await runFlow(currentScopeUrls(scopes), account, false, known ? hasProfile(scopes) : true)
      .then(async (grant) => {
        // INFO: Deletes the token fetched in order to revoke, so that it does not stay in storage (runFlow stores it).
        await forget(grant.account)
        return grant.account === account ? grant.accessToken : null
      })
      .catch(() => null)
  }

  if (accessToken !== null) {
    await fetch(REVOKE_ENDPOINT, { method: 'POST', body: new URLSearchParams({ token: accessToken }) }).catch((e) =>
      console.log(e),
    )
  }
}

/** The connected accounts. Tokens are not included. */
export async function listConnections(): Promise<GoogleConnection[]> {
  const [accounts, tokens] = await Promise.all([readAccounts(), readTokens()])
  const connections: GoogleConnection[] = []

  for (const [account, record] of Object.entries(accounts)) {
    const token = tokens[account]
    const live = token !== undefined && token.expiresAt > Date.now()

    connections.push({
      account,
      scopes: apiScopes(live ? token.scopes : record.scopes),
      expiresAt: live ? token.expiresAt : null,
    })
  }

  return connections
}

function assertAvailable() {
  if (!isOAuthAvailable()) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.unavailable)
  }
}

function pickAccount(accounts: Record<string, AccountRecord>, account: string | undefined): string {
  // INFO: An account that is not here is used all the same: Google remembers the grant to this client, so a token can
  // be fetched silently even after storage was cleared.
  if (account) {
    return account
  }

  const known = Object.keys(accounts)
  const [only] = known

  if (known.length === 1 && only !== undefined) {
    return only
  }

  throw new GoogleApiError(known.length === 0 ? GOOGLE_API_ERRORS.consentRequired : GOOGLE_API_ERRORS.accountRequired)
}

/**
 * When silent flows for the same account and scopes overlap, only one runs: if several reads arrive at the moment the
 * token expires, several flows would start.
 */
const renewing = new Map<string, Promise<Grant>>()

function renewSilently(account: string, scopes: string[], profile: boolean): Promise<Grant> {
  const key = `${account} ${profile ? 'profile ' : ''}${[...scopes].sort().join(' ')}`
  const pending = renewing.get(key)

  if (pending) {
    return pending
  }

  const flow = runFlow(scopes, account, false, profile)
    .then((grant) => {
      // INFO: A token of an account other than `login_hint` is not used: the account the caller showed and the account
      // really used would no longer be the same.
      if (grant.account !== account) {
        throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'account mismatch')
      }

      return grant
    })
    .finally(() => renewing.delete(key))

  renewing.set(key, flow)

  return flow
}

async function runFlow(
  scopes: string[],
  account: string | undefined,
  interactive: boolean,
  profile: boolean,
): Promise<Grant> {
  const state = newState()
  const nonce = newState()
  const url = buildAuthUrl({
    clientId: GOOGLE_OAUTH_CLIENT_ID,
    redirectUri: browser.identity.getRedirectURL(),
    scopes,
    state,
    nonce,
    profile,
    account,
    interactive,
  })
  // INFO: When a flow with a window ends without a redirect, the user closed it. When a silent flow does, Google did
  // not answer (timeout, network): without consent, Google redirects with an `error` (measured 2026-11-06: 0.3
  // seconds). So it is a temporary failure.
  const failure = interactive ? GOOGLE_API_ERRORS.consentCancelled : GOOGLE_API_ERRORS.unreachable
  let redirected: string | undefined

  try {
    redirected = await browser.identity.launchWebAuthFlow(flowDetails(url, interactive))
  } catch {
    // INFO: The error text is not used to tell them apart: Chrome and Firefox give different English.
    throw new GoogleApiError(failure)
  }

  if (!redirected) {
    throw new GoogleApiError(failure)
  }

  const token = parseAuthRedirect(redirected, state, nonce)
  const grant: Grant = {
    account: token.identity.email,
    accessToken: token.accessToken,
    expiresAt: Date.now() + token.expiresIn * 1000,
    scopes: token.scopes,
    identity: token.identity,
  }

  await remember(grant)

  return grant
}

function flowDetails(url: string, interactive: boolean) {
  // INFO: Only Chrome (113+) knows the two properties below. Firefox throws on the call itself when there is an unknown
  // property (schema check), so they are added only on Chrome. Without them, Chrome cuts the silent flow at the first
  // page load. Measured 2026-11-06: `prompt=none` of this flow (`token id_token`) ended only by redirect, both on
  // success and without consent (0.3–0.5 seconds), so the full 10 seconds are used only when Google does not answer.
  if (interactive || import.meta.env.BROWSER === 'firefox') {
    return { url, interactive }
  }

  return { url, interactive, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: SILENT_TIMEOUT_MS }
}

async function remember(grant: Grant): Promise<void> {
  const [accounts, tokens] = await Promise.all([readAccounts(), readTokens()])

  accounts[grant.account] = { scopes: grant.scopes }
  tokens[grant.account] = { accessToken: grant.accessToken, expiresAt: grant.expiresAt, scopes: grant.scopes }

  await Promise.all([
    browser.storage.local.set({ [GOOGLE_ACCOUNTS_KEY]: accounts }),
    browser.storage.session.set({ [GOOGLE_TOKENS_KEY]: tokens }),
  ])
}

/**
 * Forgets that account on this device; the grant at Google stays. Called by cloud save (engine.ts) when it learns of a
 * sign-out on another computer.
 */
export async function forgetAccount(account: string): Promise<void> {
  await forget(account)
}

async function forget(account: string): Promise<void> {
  const [accounts, tokens] = await Promise.all([readAccounts(), readTokens()])

  delete accounts[account]
  delete tokens[account]

  await Promise.all([
    browser.storage.local.set({ [GOOGLE_ACCOUNTS_KEY]: accounts }),
    browser.storage.session.set({ [GOOGLE_TOKENS_KEY]: tokens }),
  ])
}

async function readAccounts(): Promise<Record<string, AccountRecord>> {
  const stored = (await browser.storage.local.get(GOOGLE_ACCOUNTS_KEY))[GOOGLE_ACCOUNTS_KEY]
  const accounts: Record<string, AccountRecord> = {}

  if (isObject(stored)) {
    for (const [account, record] of Object.entries(stored)) {
      if (isObject(record) && isStringArray(record.scopes)) {
        accounts[account] = { scopes: record.scopes }
      }
    }
  }

  return accounts
}

async function readTokens(): Promise<Record<string, TokenRecord>> {
  const stored = (await browser.storage.session.get(GOOGLE_TOKENS_KEY))[GOOGLE_TOKENS_KEY]
  const tokens: Record<string, TokenRecord> = {}

  if (isObject(stored)) {
    for (const [account, record] of Object.entries(stored)) {
      if (
        isObject(record) &&
        typeof record.accessToken === 'string' &&
        typeof record.expiresAt === 'number' &&
        isStringArray(record.scopes)
      ) {
        tokens[account] = { accessToken: record.accessToken, expiresAt: record.expiresAt, scopes: record.scopes }
      }
    }
  }

  return tokens
}

function toConnection(grant: Grant): GoogleConnection {
  return { account: grant.account, scopes: apiScopes(grant.scopes), expiresAt: grant.expiresAt }
}

function scopeUrls(scopes: GoogleApiScope[]): string[] {
  return scopes.map((scope) => GOOGLE_API_SCOPES[scope])
}

/**
 * Of the stored scope URLs, only **the ones in use now** (the values of `GOOGLE_API_SCOPES`): used when asking again. A
 * scope that was granted earlier but whose name was removed (`…/auth/firebase`, 2026-10-26) is left out, and so are
 * `openid` and `userinfo.email` (which `buildAuthUrl` always adds itself). What is stored stays as received
 * (`remember`): the filtering happens only when asking.
 */
function currentScopeUrls(urls: string[]): string[] {
  const current = new Set<string>(Object.values(GOOGLE_API_SCOPES))

  return urls.filter((url) => current.has(url))
}

/**
 * Of the scope URLs Google returned, only the ones we have a name for. `openid`, `userinfo.email` and the like are left
 * out.
 */
function apiScopes(urls: string[]): GoogleApiScope[] {
  const names: GoogleApiScope[] = []

  for (const [name, url] of Object.entries(GOOGLE_API_SCOPES) as [GoogleApiScope, string][]) {
    if (urls.includes(url)) {
      names.push(name)
    }
  }

  return names
}

/** Whether that account granted the sign-in marker (`profile`), judged by the stored scopes. */
function hasProfile(granted: string[]): boolean {
  return granted.includes(PROFILE_SCOPE) || granted.includes(PROFILE_SCOPE_URL)
}

function covers(granted: string[], wanted: string[]): boolean {
  return wanted.every((scope) => granted.includes(scope))
}

function newState(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}
