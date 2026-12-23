import { vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// A fake Google for tests (2026-10-12). It is a helper, not a test file. Used by test/google.oauth.test.ts and
// test/google.message.test.ts.
//
// When this was written, the real flow had never been run (there was no OAuth client yet; the one in
// entrypoints/background/google/clientId.ts came later). So what is here is **the documented shape**: the redirect of
// the implicit flow carries `access_token`, `expires_in`, `scope`, `state` and `token_type` in the fragment, and a
// rejection carries `error`. userinfo is `{ sub, email, email_verified }`. If the real one differs, this file is what
// is wrong first.

export const REDIRECT_URI = 'https://jffbbophhgjoholadeeehbkecddgajhc.chromiumapp.org/'
export const DATASTORE = 'https://www.googleapis.com/auth/datastore'
export const FIREBASE = 'https://www.googleapis.com/auth/firebase'
export const IDENTITY_TOOLKIT = 'https://www.googleapis.com/auth/identitytoolkit'
export const PROFILE = 'https://www.googleapis.com/auth/userinfo.profile'

/** A fake JWT without a signature. */
export function idToken(claims: Record<string, unknown>): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.signature`
}

export type FlowCall = { url: URL; interactive: boolean; details: Record<string, unknown> }

/** How one consent window ends. `account` is the account the user (or Google) picked. */
export type FlowOutcome =
  /** With `profile`, the returned scopes include the mark of a sign-in (that account has signed in before). */
  { account: string; scopes?: string[]; expiresIn?: number; profile?: boolean } | { error: string } | { reject: true }

export type FakeGoogle = {
  flows: FlowCall[]
  revoked: string[]
  /** The outcomes of the next flows. When empty, `fallback` is used. */
  next: FlowOutcome[]
  fallback: FlowOutcome
  /** Issued token → account. userinfo answers from this. */
  tokens: Map<string, string>
  /** Receives any fetch that is not userinfo or revoke. The default is 404. */
  api: (url: URL, init: RequestInit) => Response | Promise<Response>
  apiCalls: { url: URL; init: RequestInit }[]
}

export function installFakeGoogle(): FakeGoogle {
  const google: FakeGoogle = {
    flows: [],
    revoked: [],
    next: [],
    fallback: { error: 'interaction_required' },
    tokens: new Map(),
    api: () => new Response('{}', { status: 404 }),
    apiCalls: [],
  }
  let issued = 0

  vi.spyOn(fakeBrowser.identity, 'getRedirectURL').mockReturnValue(REDIRECT_URI)
  vi.spyOn(fakeBrowser.identity, 'launchWebAuthFlow').mockImplementation(async (details: any) => {
    const url = new URL(details.url)
    google.flows.push({ url, interactive: details.interactive === true, details })

    const outcome = google.next.shift() ?? google.fallback

    if ('reject' in outcome) {
      throw new Error('The user did not approve access.')
    }

    const fragment = new URLSearchParams({ state: url.searchParams.get('state') ?? '' })

    if ('error' in outcome) {
      fragment.set('error', outcome.error)
    } else {
      const token = `token-${++issued}`
      google.tokens.set(token, outcome.account)
      fragment.set('access_token', token)
      fragment.set('token_type', 'Bearer')
      fragment.set('expires_in', String(outcome.expiresIn ?? 3599))
      fragment.set(
        'scope',
        [
          'email',
          'openid',
          'https://www.googleapis.com/auth/userinfo.email',
          ...(outcome.profile ? ['profile', PROFILE] : []),
          ...(outcome.scopes ?? [DATASTORE]),
        ].join(' '),
      )
      // INFO: Since 2026-11-06 the flow is `token id_token`: the account is the `email` of the ID token, and the
      // `nonce` is compared.
      fragment.set(
        'id_token',
        idToken({ email: outcome.account, email_verified: true, nonce: url.searchParams.get('nonce') ?? '', sub: '1' }),
      )
    }

    return `${REDIRECT_URI}#${fragment}`
  })

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init: RequestInit = {}) => {
      const url = new URL(String(input))

      if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') {
        const token = String(new Headers(init.headers).get('Authorization')).replace('Bearer ', '')
        const account = google.tokens.get(token)

        return account
          ? Response.json({ sub: '1', email: account, email_verified: true })
          : new Response('{}', { status: 401 })
      }

      if (url.href === 'https://oauth2.googleapis.com/revoke') {
        google.revoked.push(new URLSearchParams(String(init.body)).get('token') ?? '')
        return new Response('{}', { status: 200 })
      }

      google.apiCalls.push({ url, init })

      return google.api(url, init)
    }),
  )

  return google
}
