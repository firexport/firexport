import { vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { REDIRECT_URI } from './fakeGoogle'

// Fake Google, Firebase Auth and Firestore for the tests of cloud save (2026-11-03). Not a test file but a helper.
//
// The shapes follow **what was really measured on 2026-11-03**.
//  - Google: since 2026-11-06 the identity for cloud save also comes from the connect flow (oauth.ts,
//    `response_type=token id_token`). The redirect carries `state`, `access_token`, `expires_in`, `scope` and
//    `id_token` in the fragment. The silent flow gives a token if that account has consented, and
//    `error=interaction_required` if not. Consent is kept per account (`consented`). Revoking
//    (`oauth2.googleapis.com/revoke`) deletes the consent of that account (`revoked`).
//  - Firebase Auth: `signInWithIdp` carries `isNewUser: true` only for a new user, and
//    `firebase.identities['google.com'][0]` of the Firebase token is Google's `sub`.
//  - Firestore (the named `backups`): imitates the decisions of firebase/backups/firestore.rules: email in the path =
//    email of the token, 403 for reading a document of another `owner`, 404 for a missing document, 403 for creating a
//    project without a settings document (judged on the state before the commit), 409 `ALREADY_EXISTS` for an
//    `exists: false` mismatch, 400 `FAILED_PRECONDITION` for an `updateTime` mismatch, 404 for an `exists: true`
//    mismatch, 403 for a list without the `owner` condition. It does not check the shape of the fields (size,
//    `expireAt` range); the rules table covers that.

export type GoogleUser = { email: string; sub: string; name?: string }

/** How one flow with a window ends. The silent flow is decided by `consented`. */
export type InteractiveOutcome = GoogleUser | { error: string } | { reject: true }

export type FakeDoc = { fields: Record<string, any>; updateTime: string }

export type FakeCloud = {
  flows: { url: URL; interactive: boolean }[]
  /** The results of the flows with a window (in order). If empty, the user closed the window. */
  interactive: InteractiveOutcome[]
  /** Accounts that consented to (the project of) this client, by email. The silent flow looks at this. */
  consented: Map<string, GoogleUser>
  /** Makes the silent flow end without an answer from Google (imitates a timeout). */
  silentUnreachable: boolean
  /** The account records of Firebase Auth, by `sub`. */
  users: Map<string, string>
  signIns: { email: string; isNewUser: boolean }[]
  /** Revoked accounts (the account of the token used for revoking). */
  revoked: string[]
  /** Path (`backups/a@x.com/projects/p1`) → document. */
  docs: Map<string, FakeDoc>
  commits: { email: string; writes: any[] }[]
  /** Intercepts the next fetch (to imitate an error). null means normal behavior. */
  intercept: ((url: URL, init: RequestInit) => Response | null) | null
}

const FIRESTORE = 'https://firestore.googleapis.com/v1/projects/firexport---dev/databases/backups/documents'

export function jwt(claims: Record<string, unknown>): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.signature`
}

function claimsOf(token: string): Record<string, any> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'))
}

export function installFakeCloud(): FakeCloud {
  const cloud: FakeCloud = {
    flows: [],
    interactive: [],
    consented: new Map(),
    silentUnreachable: false,
    users: new Map(),
    signIns: [],
    revoked: [],
    docs: new Map(),
    commits: [],
    intercept: null,
  }
  let clock = 0
  let issued = 0
  const tokens = new Map<string, string>()

  const nextUpdateTime = () => new Date(Date.UTC(2026, 10, 3, 0, 0, 0, 0) + ++clock * 1000).toISOString()

  vi.spyOn(fakeBrowser.identity, 'getRedirectURL').mockReturnValue(REDIRECT_URI)
  vi.spyOn(fakeBrowser.identity, 'launchWebAuthFlow').mockImplementation(async (details: any) => {
    const url = new URL(details.url)
    const interactive = details.interactive === true
    cloud.flows.push({ url, interactive })

    const state = url.searchParams.get('state') ?? ''
    const nonce = url.searchParams.get('nonce') ?? ''
    const fragment = new URLSearchParams({ state })
    let user: GoogleUser | null = null

    if (interactive) {
      const outcome = cloud.interactive.shift() ?? { reject: true as const }

      if ('reject' in outcome) {
        throw new Error('The user did not approve access.')
      }

      if ('error' in outcome) {
        fragment.set('error', outcome.error)
      } else {
        user = outcome
        cloud.consented.set(outcome.email, outcome)
      }
    } else {
      if (cloud.silentUnreachable) {
        throw new Error('User interaction required.')
      }

      const hint = url.searchParams.get('login_hint')
      const consented = hint ? cloud.consented.get(hint) : undefined

      if (consented) {
        user = consented
      } else {
        fragment.set('error', 'interaction_required')
      }
    }

    if (user) {
      const token = `cloud-access-${++issued}`

      tokens.set(token, user.email)
      fragment.set('access_token', token)
      fragment.set('token_type', 'Bearer')
      fragment.set('expires_in', '3599')
      fragment.set('scope', url.searchParams.get('scope') ?? '')
      fragment.set(
        'id_token',
        jwt({
          email: user.email,
          email_verified: true,
          sub: user.sub,
          nonce,
          name: user.name ?? 'Test User',
          aud: 'ours',
        }),
      )
    }

    return `${REDIRECT_URI}#${fragment}`
  })

  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const intercepted = cloud.intercept?.(url, init) ?? null

    if (intercepted) {
      cloud.intercept = null
      return intercepted
    }

    const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : {}

    if (url.href.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp')) {
      const idToken = new URLSearchParams(body.postBody).get('id_token') ?? ''
      const google = claimsOf(idToken)
      const isNewUser = !cloud.users.has(google.sub)

      cloud.users.set(google.sub, google.email)
      cloud.signIns.push({ email: google.email, isNewUser })

      return json(200, {
        idToken: jwt({
          email: google.email,
          email_verified: true,
          exp: Math.floor(Date.now() / 1000) + 3600,
          firebase: {
            identities: { 'google.com': [google.sub], email: [google.email] },
            sign_in_provider: 'google.com',
          },
        }),
        refreshToken: 'refresh-secret',
        oauthIdToken: idToken,
        email: google.email,
        ...(isNewUser ? { isNewUser: true } : {}),
      })
    }

    if (url.href === 'https://oauth2.googleapis.com/revoke') {
      const email = tokens.get(new URLSearchParams(String(init.body)).get('token') ?? '')

      if (email) {
        cloud.revoked.push(email)
        cloud.consented.delete(email)
      }

      return json(200, {})
    }

    if (url.href.startsWith(FIRESTORE)) {
      const auth = String((init.headers as Record<string, string>)?.Authorization ?? '')
      const claims = claimsOf(auth.replace(/^Bearer /, ''))
      const email: string = claims.email
      const sub: string = claims.firebase.identities['google.com'][0]
      const rest = url.pathname.slice(new URL(FIRESTORE).pathname.length)

      if (init.method === 'GET') {
        const path = rest.slice(1).split('/').map(decodeURIComponent).join('/')

        if (!pathIsFor(path, email)) {
          return denied()
        }

        const doc = cloud.docs.get(path)

        if (!doc) {
          return json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'not found' } })
        }

        if (doc.fields.owner?.stringValue !== sub) {
          return denied()
        }

        return json(200, { name: `${FIRESTORE}/${path}`, fields: doc.fields, updateTime: doc.updateTime })
      }

      if (rest === ':commit') {
        cloud.commits.push({ email, writes: body.writes })
        const before = new Map(cloud.docs)
        const results: { updateTime?: string }[] = []

        for (const write of body.writes) {
          const name: string = write.update?.name ?? write.delete
          const path = name.slice(name.indexOf('/documents/') + '/documents/'.length)

          if (!pathIsFor(path, email)) {
            cloud.docs = before
            return denied()
          }

          if (write.delete) {
            cloud.docs.delete(path)
            results.push({})
            continue
          }

          const existing = cloud.docs.get(path)
          const pre = write.currentDocument

          if (pre?.exists === false && existing) {
            cloud.docs = before
            return json(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'exists' } })
          }

          if ((pre?.exists === true || pre?.updateTime) && !existing) {
            cloud.docs = before
            return json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'no document' } })
          }

          if (pre?.updateTime && existing && existing.updateTime !== pre.updateTime) {
            cloud.docs = before
            return json(400, { error: { code: 400, status: 'FAILED_PRECONDITION', message: 'stale' } })
          }

          if (write.update.fields.owner?.stringValue !== sub) {
            cloud.docs = before
            return denied()
          }

          // `exists()` of the rules: looks at the state before the commit.
          if (!existing && path.includes('/projects/') && !before.has(path.slice(0, path.indexOf('/projects/')))) {
            cloud.docs = before
            return denied()
          }

          const updateTime = nextUpdateTime()
          const fields = { ...write.update.fields }

          for (const transform of write.updateTransforms ?? []) {
            fields[transform.fieldPath] = { timestampValue: updateTime }
          }

          cloud.docs.set(path, { fields, updateTime })
          results.push({ updateTime })
        }

        return json(200, { writeResults: results, commitTime: nextUpdateTime() })
      }

      if (rest.endsWith(':runQuery')) {
        const parent = rest.slice(1, -':runQuery'.length).split('/').map(decodeURIComponent).join('/')
        const where = body.structuredQuery?.where?.fieldFilter

        if (!pathIsFor(parent, email) || where?.field?.fieldPath !== 'owner' || where.value?.stringValue !== sub) {
          return json(403, [{ error: { code: 403, status: 'PERMISSION_DENIED', message: 'denied' } }])
        }

        const rows = [...cloud.docs]
          .filter(([path, doc]) => path.startsWith(`${parent}/projects/`) && doc.fields.owner?.stringValue === sub)
          .map(([path]) => ({ document: { name: `projects/firexport---dev/databases/backups/documents/${path}` } }))

        return json(200, rows.length > 0 ? rows : [{ readTime: nextUpdateTime() }])
      }
    }

    return json(404, { error: { code: 404, status: 'NOT_FOUND', message: `no fake for ${url.href}` } })
  })

  return cloud
}

/** Seeds a document in the fake Firestore (written by another device, or by another person with the same address). */
export function seedDoc(
  cloud: FakeCloud,
  path: string,
  options: { owner: string; field: 'settings' | 'quickQueries'; value: unknown; schema?: number; disabled?: boolean },
): void {
  cloud.docs.set(path, {
    fields: {
      schema: { integerValue: String(options.schema ?? 1) },
      owner: { stringValue: options.owner },
      [options.field]: { stringValue: JSON.stringify(options.value) },
      ...(options.disabled ? { disabledAt: { timestampValue: '2026-11-01T00:00:00Z' } } : {}),
    },
    updateTime: '2026-11-01T00:00:00.000Z',
  })
}

/** Turns a text field of a remote document into a value. */
export function docValue(cloud: FakeCloud, path: string, field: 'settings' | 'quickQueries'): unknown {
  const text = cloud.docs.get(path)?.fields[field]?.stringValue

  return text === undefined ? undefined : JSON.parse(text)
}

function pathIsFor(path: string, email: string): boolean {
  return path === `backups/${email}` || path.startsWith(`backups/${email}/`)
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function denied(): Response {
  return json(403, {
    error: { code: 403, status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions.' },
  })
}
