import type { CloudBackupTarget } from '../../../utils/cloudBackup'
import { normalizeEmail } from '../../../utils/cloudBackup'
import { GOOGLE_API_ERRORS, GoogleApiError } from '../../../utils/googleApi'
import { connect, decodeJwtPayload, signInSilently } from './oauth'
import type { GoogleIdentity } from './oauth'
import { googleError } from './rest'

// The **end-user sign-in** of cloud save (2026-11-03). identityToolkit.ts in the same folder is the IAM path that
// manages the user's own project, so the two are kept apart: this file signs in to Firebase Auth of our project
// (`cloudBackupTarget()` of each build) with a Google ID token.
//
// - `accounts:signInWithIdp` gets `postBody: id_token=…&providerId=google.com` and `requestUri: http://localhost` (the
//   credential is handed over directly, so there is no redirect; the value comes from the Identity Platform
//   documentation and the Firebase JS SDK). The key is a web API key only for the extension (a public value).
// - Measured 2026-11-03 (firexport---dev): the ID token of our client passed **only after it was allowed as an external
//   client ID** in the Google provider of that project (before that: 400 `INVALID_IDP_RESPONSE`, the audience check).
//   `isNewUser` in the response is `true` only for a new user; for an existing user the field is absent.
//   `firebase.identities['google.com'][0]` in the Firebase token is Google's `sub` (`googleSub()` in the rules).
// - **None** of `refreshToken`, `oauthIdToken` and `rawUserInfo` in the response is kept. What is kept is the Firebase
//   ID token (1 hour) and its claims, only in storage.session (`BACKUP_TOKENS_KEY`): nothing stays on disk, and content
//   scripts cannot read it. When it expires, everything starts again from the silent flow.
// - **Since 2026-11-06 the connection flow (oauth.ts) supplies the Google ID token.** That flow receives an access
//   token at the same time and keeps it in the list of connections, so signing in also connects. Only the ID token and
//   its claims come here; the access token never leaves oauth.ts.

const IDENTITY_TOOLKIT_ROOT = 'https://identitytoolkit.googleapis.com/v1/'

/**
 * The storage.session key that holds the backup's Firebase tokens. Separate from the connection flow's
 * `googleOAuthTokens`.
 */
export const BACKUP_TOKENS_KEY = 'cloudBackupTokens'

/** From this long before it expires, a token is no longer used and a new one is fetched. */
const EXPIRY_MARGIN_MS = 60_000

export type BackupSession = {
  /** The email in the path: the normalized `email` of the token Firebase verified. */
  email: string
  /** The `sub` of the Google account: `owner` in the documents. */
  sub: string
  /** The Firebase ID token. Sent to Firestore as `Bearer`. */
  idToken: string
  expiresAt: number
  /** Whether this sign-in created the account record. Always false for a session taken from the cache. */
  isNewUser: boolean
  /** The display name from Google (`profile`). For the screen only. */
  name: string | null
}

type StoredSession = Omit<BackupSession, 'isNewUser'>

/** signInWithIdp. Not pure (fetch). Throws failures with Google's error code (`googleError`). */
export async function signInWithGoogle(target: CloudBackupTarget, identity: GoogleIdentity): Promise<BackupSession> {
  const body = await postIdentityToolkit(target, 'accounts:signInWithIdp', {
    postBody: new URLSearchParams({ id_token: identity.idToken, providerId: 'google.com' }).toString(),
    requestUri: 'http://localhost',
    returnSecureToken: true,
  })
  const idToken = typeof body.idToken === 'string' ? body.idToken : ''
  const claims = idToken ? decodeJwtPayload(idToken) : null
  const firebase = claims?.firebase as { identities?: Record<string, unknown>; sign_in_provider?: unknown } | undefined
  const googleIds = firebase?.identities?.['google.com']
  const sub = Array.isArray(googleIds) && typeof googleIds[0] === 'string' ? googleIds[0] : ''
  const email = typeof claims?.email === 'string' ? normalizeEmail(claims.email) : ''
  const exp = typeof claims?.exp === 'number' ? claims.exp * 1000 : 0

  if (
    !idToken ||
    !sub ||
    !email ||
    claims?.email_verified !== true ||
    firebase?.sign_in_provider !== 'google.com' ||
    !exp
  ) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'bad firebase token')
  }

  return { email, sub, idToken, expiresAt: exp, isNewUser: body.isNewUser === true, name: identity.name }
}

/**
 * The backup session of that account. If the one held is still alive, that one (unless `fresh`); otherwise it gets a
 * Google ID token and signs in, either silently (`signInSilently` in oauth.ts) or with a window where the user pressed
 * (`connect` without scopes: the sign-in window). If the silent flow returns an account other than the hint, it is not
 * used (`consent_required`, 'account mismatch'). When `email` is null (turning it on for the first time), it is
 * received with the hint, and the account received is the real one. The silent flow needs a hint.
 */
export async function getBackupSession(
  target: CloudBackupTarget,
  email: string | null,
  options: { interactive: boolean; fresh?: boolean; hint?: string | null },
): Promise<BackupSession> {
  if (email !== null && !options.fresh) {
    const cached = (await readSessions())[email]

    if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) {
      return { ...cached, isNewUser: false }
    }
  }

  const hint = options.hint ?? email
  let identity: GoogleIdentity

  if (options.interactive) {
    identity = (await connect([], hint ?? undefined)).identity
  } else if (hint) {
    identity = await signInSilently(hint)
  } else {
    throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'no hint')
  }

  if (email !== null && !options.interactive && identity.email !== email) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.consentRequired, 'account mismatch')
  }

  return startBackupSession(target, identity)
}

/**
 * Signs in to Firebase with an identity already received and stores the session: the window is already done (the
 * sign-in + permission window of the dialogs that write, `googleConnect` in google.message.ts).
 */
export async function startBackupSession(target: CloudBackupTarget, identity: GoogleIdentity): Promise<BackupSession> {
  const session = await signInWithGoogle(target, identity)
  const sessions = await readSessions()

  sessions[session.email] = {
    email: session.email,
    sub: session.sub,
    idToken: session.idToken,
    expiresAt: session.expiresAt,
    name: session.name,
  }
  await browser.storage.session.set({ [BACKUP_TOKENS_KEY]: sessions })

  return session
}

/** Discards the backup token of that account: on sign-out, on a 401, and on a sign-out on another computer. */
export async function forgetBackupSession(email: string): Promise<void> {
  const sessions = await readSessions()

  if (Object.hasOwn(sessions, email)) {
    delete sessions[email]
    await browser.storage.session.set({ [BACKUP_TOKENS_KEY]: sessions })
  }
}

export async function forgetAllBackupSessions(): Promise<void> {
  await browser.storage.session.remove(BACKUP_TOKENS_KEY)
}

async function postIdentityToolkit(target: CloudBackupTarget, method: string, payload: object): Promise<any> {
  let response: Response

  try {
    response = await fetch(`${IDENTITY_TOOLKIT_ROOT}${method}?key=${encodeURIComponent(target.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  } catch {
    throw new GoogleApiError('NETWORK_ERROR')
  }

  const text = await response.text()
  let body: any = null

  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = null
  }

  if (!response.ok) {
    // INFO: Identity Toolkit errors carry the code in `message`, without a `status` (`INVALID_IDP_RESPONSE : …`,
    // `CREDENTIAL_TOO_OLD_LOGIN_AGAIN`). googleError infers the code from the HTTP status and includes that text as the
    // detail.
    throw googleError(response.status, body)
  }

  if (body === null) {
    throw new GoogleApiError(`HTTP_${response.status}`, 'not json')
  }

  return body
}

async function readSessions(): Promise<Record<string, StoredSession>> {
  const stored = (await browser.storage.session.get(BACKUP_TOKENS_KEY))[BACKUP_TOKENS_KEY]
  const sessions: Record<string, StoredSession> = {}

  if (typeof stored === 'object' && stored !== null) {
    for (const [email, record] of Object.entries(stored as Record<string, any>)) {
      if (
        typeof record?.idToken === 'string' &&
        typeof record.sub === 'string' &&
        typeof record.expiresAt === 'number' &&
        typeof record.email === 'string'
      ) {
        sessions[email] = {
          email: record.email,
          sub: record.sub,
          idToken: record.idToken,
          expiresAt: record.expiresAt,
          name: typeof record.name === 'string' ? record.name : null,
        }
      }
    }
  }

  return sessions
}
