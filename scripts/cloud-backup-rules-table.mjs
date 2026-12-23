// The table of what the cloud save rules (firebase/backups/firestore.rules) allow and deny (2026-11-03). It loads those
// rules into the Firestore emulator and sends each case with an unsigned token. **This is a manual step outside CI**:
// the emulator needs Java 21 and a global firebase CLI.
//
//   1. firebase emulators:start --config firebase/backups/firebase.json --only firestore --project demo-firexport-backup
//   2. node scripts/cloud-backup-rules-table.mjs        (exits with 0 if everything is as expected)
//
// The emulator accepts unsigned tokens (alg: none). The audience check of a real Google token cannot be measured here
// (it was measured on firexport---dev). When you change the rules, run this table again, and deploy the same file to
// both projects.
//
// Biome does not process this file (.mjs is outside files.includes). Match the style by hand.

const PROJECT = 'demo-firexport-backup'
const DB = 'backups'
const ROOT = `http://127.0.0.1:8180/v1/projects/${PROJECT}/databases/${DB}/documents`
const NAME = (p) => `projects/${PROJECT}/databases/${DB}/documents/${p}`

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function token({ email, sub, verified = true, provider = 'google.com' }) {
  const now = Math.floor(Date.now() / 1000)
  const identities = provider === 'google.com' ? { 'google.com': [sub], email: [email] } : { email: [email] }
  const claims = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    auth_time: now,
    user_id: `uid-${sub}`,
    sub: `uid-${sub}`,
    iat: now,
    exp: now + 3600,
    email,
    email_verified: verified,
    firebase: { identities, sign_in_provider: provider },
  }
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`
}

const T = {
  A: token({ email: 'a@example.com', sub: 'sub-a' }),
  A_UPPER: token({ email: 'A@Example.com', sub: 'sub-a' }),
  A_UNVERIFIED: token({ email: 'a@example.com', sub: 'sub-a', verified: false }),
  A_PASSWORD: token({ email: 'a@example.com', sub: 'sub-a', provider: 'password' }),
  A2: token({ email: 'a@example.com', sub: 'sub-a2' }),
  B: token({ email: 'b@example.com', sub: 'sub-b' }),
  NONE: null,
  OWNER: 'owner',
}

const DAY = 864e5
const iso = (ms) => new Date(Date.now() + ms).toISOString()
function fields(field, value, o = {}) {
  const f = {
    schema: { integerValue: String(o.schema ?? 1) },
    owner: { stringValue: o.owner ?? 'sub-a' },
    [field]: { stringValue: value },
    appVersion: { stringValue: o.appVersion ?? '1.5.0' },
    expireAt: { timestampValue: iso(o.expireIn ?? 730 * DAY) },
    ...(o.extra ?? {}),
  }
  for (const k of o.drop ?? []) delete f[k]
  return f
}
function write(path, field, value, o = {}) {
  const transforms = o.noTransform ? [] : [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
  if (o.disabledTransform) transforms.push({ fieldPath: 'disabledAt', setToServerValue: 'REQUEST_TIME' })
  return {
    update: { name: NAME(path), fields: fields(field, value, o) },
    ...(transforms.length ? { updateTransforms: transforms } : {}),
    ...(o.pre ? { currentDocument: o.pre } : {}),
  }
}

async function call(tok, method, url, body) {
  const headers = { 'content-type': 'application/json' }
  if (tok) headers.authorization = `Bearer ${tok}`
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let status = r.status
  // runQuery can carry an error inside a 200 array
  try {
    const j = JSON.parse(text)
    if (Array.isArray(j) && j[0]?.error) status = j[0].error.code
  } catch {}
  return { status, text: text.slice(0, 160) }
}
const commit = (tok, writes) => call(tok, 'POST', `${ROOT}:commit`, { writes })
const get = (tok, path) => call(tok, 'GET', `${ROOT}/${path.split('/').map(encodeURIComponent).join('/')}`)
const query = (tok, parent, where) =>
  call(tok, 'POST', `${ROOT}${parent ? `/${parent.split('/').map(encodeURIComponent).join('/')}` : ''}:runQuery`, {
    structuredQuery: { from: [{ collectionId: parent ? 'projects' : 'backups' }], ...(where ? { where } : {}) },
  })
const ownerIs = (sub) => ({ fieldFilter: { field: { fieldPath: 'owner' }, op: 'EQUAL', value: { stringValue: sub } } })

const S = 'backups/a@example.com'
const P = `${S}/projects/p1`
const SETTINGS = '{"exportOptions":null,"queryExplainView":null,"readMeterTabHidden":null}'

// [name, expected status, request]
const CASES = [
  ['get a missing settings document (A)', 404, () => get(T.A, S)],
  ['get a missing settings document (no auth)', 403, () => get(T.NONE, S)],
  ['create a project without a settings document (A)', 403, () => commit(T.A, [write(P, 'quickQueries', '[]', { pre: { exists: false } })])],
  ['create the settings document (A)', 200, () => commit(T.A, [write(S, 'settings', SETTINGS, { pre: { exists: false } })])],
  ['create the settings document again with exists:false (A)', 409, () => commit(T.A, [write(S, 'settings', SETTINGS, { pre: { exists: false } })])],
  ['update with an unverified email', 403, () => commit(T.A_UNVERIFIED, [write(S, 'settings', SETTINGS)])],
  ['update with the password provider', 403, () => commit(T.A_PASSWORD, [write(S, 'settings', SETTINGS)])],
  ['token email in upper case (A@Example.com → path a@)', 200, () => commit(T.A_UPPER, [write(S, 'settings', SETTINGS)])],
  ['upper-case path backups/A@example.com (A)', 403, () => commit(T.A, [write('backups/A@example.com', 'settings', SETTINGS, { pre: { exists: false } })])],
  ["path of someone else's email (A → b@)", 403, () => commit(T.A, [write('backups/b@example.com', 'settings', SETTINGS, { owner: 'sub-a' })])],
  ["owner set to someone else's sub (A)", 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { owner: 'sub-b' })])],
  ['create a project (A)', 200, () => commit(T.A, [write(P, 'quickQueries', '[{"id":"q1"}]', { pre: { exists: false } })])],
  ['someone else (B) gets the settings document', 403, () => get(T.B, S)],
  ['the new owner of the same address (A2) gets the settings document', 403, () => get(T.A2, S)],
  ['the new owner of the same address (A2) gets a project', 403, () => get(T.A2, P)],
  ['the new owner of the same address (A2) gets a missing project', 404, () => get(T.A2, `${S}/projects/missing`)],
  ['900,000 characters (A)', 200, () => commit(T.A, [write(P, 'quickQueries', 'x'.repeat(900000))])],
  ['900,001 characters (A)', 403, () => commit(T.A, [write(P, 'quickQueries', 'x'.repeat(900001))])],
  ['unknown field (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { extra: { other: { stringValue: 'x' } } })])],
  ['no owner field (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { drop: ['owner'] })])],
  ['schema 2 (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { schema: 2 })])],
  ['settings is not a string (A)', 403, () => commit(T.A, [{ update: { name: NAME(S), fields: { ...fields('settings', ''), settings: { integerValue: '1' } } }, updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }] }])],
  ['appVersion of 33 characters (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { appVersion: 'v'.repeat(33) })])],
  ['expireAt +10 days (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { expireIn: 10 * DAY })])],
  ['expireAt +726 days (A)', 200, () => commit(T.A, [write(S, 'settings', SETTINGS, { expireIn: 726 * DAY })])],
  ['expireAt +734 days (A)', 200, () => commit(T.A, [write(S, 'settings', SETTINGS, { expireIn: 734 * DAY })])],
  ['expireAt +395 days (the old 13 months) (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { expireIn: 395 * DAY })])],
  ['expireAt +736 days (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { expireIn: 736 * DAY })])],
  ['updatedAt written by the client (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { noTransform: true, extra: { updatedAt: { timestampValue: iso(0) } } })])],
  ['no updatedAt (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { noTransform: true })])],
  ['settings disabledAt = REQUEST_TIME (A)', 200, () => commit(T.A, [write(S, 'settings', SETTINGS, { disabledTransform: true })])],
  ['settings disabledAt written by the client (A)', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { extra: { disabledAt: { timestampValue: iso(0) } } })])],
  ['clear disabledAt by rewriting the whole settings document (A)', 200, () => commit(T.A, [write(S, 'settings', SETTINGS)])],
  ['disabledAt on a project (A)', 403, () => commit(T.A, [write(P, 'quickQueries', '[]', { disabledTransform: true })])],
  ['list projects with an owner filter (A)', 200, () => query(T.A, S, ownerIs('sub-a'))],
  ['list projects without a filter (A)', 403, () => query(T.A, S, null)],
  ["list projects with someone else's owner filter (A, sub-b)", 403, () => query(T.A, S, ownerIs('sub-b'))],
  ['list backups (A)', 403, () => query(T.A, null, ownerIs('sub-a'))],
  ['someone else (B) deletes a project', 403, () => commit(T.B, [{ delete: NAME(P) }])],
  ['the new owner (A2) overwrites the settings with their own owner', 200, () => commit(T.A2, [write(S, 'settings', SETTINGS, { owner: 'sub-a2' })])],
  ['after that, the old owner (A) gets the settings', 403, () => get(T.A, S)],
  ['after that, the old owner (A) takes them back by overwriting', 200, () => commit(T.A, [write(S, 'settings', SETTINGS)])],
  ['the new owner (A2) deletes the old project', 200, () => commit(T.A2, [{ delete: NAME(P) }])],
  ['delete the settings (A)', 200, () => commit(T.A, [{ delete: NAME(S) }])],
  ['create a project after the settings are deleted (A)', 403, () => commit(T.A, [write(P, 'quickQueries', '[]', { pre: { exists: false } })])],
  ['create the settings and a project in one commit (A), a shape we do not use', 403, () => commit(T.A, [write(S, 'settings', SETTINGS, { pre: { exists: false } }), write(P, 'quickQueries', '[]', { pre: { exists: false } })])],
]

let fail = 0
for (const [name, want, run] of CASES) {
  const { status, text } = await run()
  const ok = status === want
  if (!ok) fail++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(status).padEnd(3)} (want ${want})  ${name}${ok ? '' : `  — ${text.replace(/\s+/g, ' ')}`}`)
}
await fetch(`http://127.0.0.1:8180/emulator/v1/projects/${PROJECT}/databases/${DB}/documents`, { method: 'DELETE' }).catch(() => null)
console.log(`\n${CASES.length - fail}/${CASES.length} as expected (db=${DB})`)
process.exit(fail === 0 ? 0 : 1)
