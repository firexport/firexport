// The plumbing of the seed harness: one token and one fetch, shared by the service modules.
//
// **It adds no dependencies.** Node 22's global fetch and `gcloud` are enough. The Admin SDK would bring in a service
// account key file, which would add one more secret to a repository that has so far managed with a single `.env`. The
// token gcloud gives **lasts one hour and does not stay on disk as ours.**
//
// There is one rule for handling the token: **do not print it.** Not to stdout, not to stderr, not in error messages,
// not in the `--json` output. `redact` below removes once more, at the very end, anything that may have slipped in.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { execFileSync } from 'node:child_process'

/** The only error the runner can turn into an exit code. Its `code` decides which one. */
export class SeedError extends Error {
  constructor(code, message, detail) {
    super(message)
    this.name = 'SeedError'
    this.code = code
    this.detail = detail
  }
}

/**
 * Gets an access token. The order is the policy.
 *  1. `FIREXPORT_SEED_TOKEN`: to use a token already obtained in CI or elsewhere.
 *  2. `gcloud auth print-access-token [--account=…]`: the usual path.
 *
 * **No account email is hardcoded in this repository.** It would be personal information left in a public repository,
 * and the seed account differs from person to person. Without `FIREXPORT_SEED_ACCOUNT`, gcloud's active account is
 * used, and if that has expired (which is common), the message below states that and how to fix it.
 */
export function getAccessToken() {
  const fromEnv = process.env.FIREXPORT_SEED_TOKEN
  if (fromEnv) return fromEnv.trim()

  const account = process.env.FIREXPORT_SEED_ACCOUNT
  const args = ['auth', 'print-access-token', ...(account ? [`--account=${account}`] : [])]
  try {
    return execFileSync('gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (e) {
    // gcloud's stderr has no token (it failed, so none was ever made). We pass it through redact all the same.
    const why = redact(String(e.stderr || e.message || '')).split('\n')[0]
    throw new SeedError(
      'NO_TOKEN',
      'Could not get an access token. Nothing was seeded.\n' +
        `  gcloud: ${why}\n` +
        '  How to fix: have a person run `gcloud auth login` once, or\n' +
        '  if another account is already signed in, choose it with `FIREXPORT_SEED_ACCOUNT=<that account>`.\n' +
        '  (`gcloud auth list` shows the candidates. **Agents do not sign in.**)',
    )
  }
}

/**
 * The address table of emulator mode (2026-10-03, `--emulator`). The key is a Google host; the value is the local
 * address that accepts the same REST paths and the screen name in the Emulator UI. **The ports must match `emulators`
 * in firebase.json**: test/seed.emulator.test.ts pins this. A request to a host that is not in the table (Data Connect)
 * is **not sent**; it stops there. Emulator mode has no path that reaches a real project.
 */
export const EMULATOR_HOSTS = {
  'firestore.googleapis.com': { origin: 'http://127.0.0.1:8080', ui: 'firestore' },
  'identitytoolkit.googleapis.com': { origin: 'http://127.0.0.1:9099/identitytoolkit.googleapis.com', ui: 'auth' },
  'storage.googleapis.com': { origin: 'http://127.0.0.1:9199', ui: 'storage' },
}

/**
 * The emulator's project. It starts with `demo-`, so the emulator does not touch real resources either.
 * `pnpm emulators` starts with the same value.
 */
export const EMULATOR_PROJECT = 'demo-firexport'

/** The token the emulator accepts as an administrator. It bypasses the rules. gcloud is not called. */
export const EMULATOR_TOKEN = 'owner'

/**
 * The same as `ui.port` in firebase.json (pinned by a test). 4000 is the WXT dev server, so it was moved to 4100 on
 * 2026-10-20.
 */
export const EMULATOR_UI = 'http://127.0.0.1:4100'

/**
 * Turns a Google API address into an emulator address. The path and query are carried over character by character
 * (parsing them again as a URL could change the encoding).
 */
export function emulatorUrl(url) {
  const m = /^https:\/\/([^/?#]+)/.exec(String(url))
  const target = m && EMULATOR_HOSTS[m[1]]
  if (!target) {
    throw new SeedError('NOT_PROVISIONED', `The emulator does not have ${m ? m[1] : String(url)}. Nothing was sent.`)
  }
  return target.origin + String(url).slice(m[0].length)
}

/** Removes anything that looks like a token from a string. This is the last line of defense, not the first. */
export function redact(s) {
  return String(s)
    .replace(/ya29\.[\w.-]+/g, 'ya29.<redacted>')
    .replace(/Bearer\s+[\w.-]+/gi, 'Bearer <redacted>')
}

/**
 * One call to a Google API. The reason this function exists is that it throws failures **sorted into kinds**: 401/403
 * (no permission), 404 (the project does not have that service) and the rest (unknown) each leave a person something
 * different to do, and lumping the three into one code makes "a broken harness look like a pass".
 *
 * It always sends `x-goog-user-project`. When identitytoolkit is called with user credentials, leaving out this header
 * gives a **403 accessNotConfigured** (measured 2026-09-01). It looks like a permission problem but is not: the error
 * comes from not knowing which project to charge the quota to.
 *
 * If the body is a string or bytes (Buffer, Uint8Array), it is sent as it is; anything else is sent as JSON. Before
 * 2026-10-03 bytes were turned into JSON too, so Storage's `pixel.png` was uploaded as the text
 * `{"type":"Buffer","data":[…]}`.
 */
export async function api(ctx, url, { method = 'GET', body, headers = {}, expect = 'json' } = {}) {
  if (ctx.emulator) url = emulatorUrl(url)
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.token}`,
      'x-goog-user-project': ctx.projectId,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body:
      body === undefined || typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
  })

  if (!res.ok) {
    const text = redact(await res.text().catch(() => '')).slice(0, 600)
    const code =
      res.status === 401 || res.status === 403 ? 'FORBIDDEN' : res.status === 404 ? 'NOT_PROVISIONED' : 'API_ERROR'
    throw new SeedError(code, `${method} ${redactUrl(url)} → HTTP ${res.status}`, text)
  }

  return expect === 'json' ? res.json().catch(() => ({})) : res.text()
}

/**
 * Strips the query string from a URL before printing it, so that nothing leaks even if some API carries the token in
 * the query.
 */
export function redactUrl(url) {
  const i = String(url).indexOf('?')
  return i === -1 ? String(url) : `${String(url).slice(0, i)}?…`
}

/** Cuts a list into pieces of n. Three of the four APIs have a batch limit, so this is shared. */
export function chunk(list, n) {
  const out = []
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n))
  return out
}
