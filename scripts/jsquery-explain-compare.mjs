// Compares script query explain against the real server (2026-12-19, stage 0):
// `FIREXPORT_SEED_PROJECT=<test project> pnpm jsquery:explain`. It runs only test/jsQuery.explainLive.test.ts, which
// runs the same code with and without the explain option attached and checks that the code receives the same thing. It
// goes to the real Firestore (about 10,000 reads; it seeds four `fx_vectors/xq*` documents and deletes them). **Any
// change to attaching and cutting (explainWire.ts) or to the SDK or gax version must pass this before it is merged.**
//
// The token and project follow the same rules as the seed runner (seed.mjs): it only takes a one-hour token from the
// credentials `gcloud` already has (if `FIREXPORT_SEED_TOKEN` is set, that one; `FIREXPORT_SEED_ACCOUNT` picks the
// account). It does not sign in and does not print the token. If the name does not look like a test project, it
// refuses. The name of the Enterprise database is `FIREXPORT_EXPLAIN_ENTERPRISE` (default `enerprise-mode`).
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { spawn } from 'node:child_process'

import { SeedError, getAccessToken, redact } from './seed-http.mjs'

const LOOKS_LIKE_TEST = /(^|[-_])(test|tests|dev|sandbox|demo|staging)([-_]|$)/i
const project = process.env.FIREXPORT_SEED_PROJECT ?? ''

if (!LOOKS_LIKE_TEST.test(project)) {
  console.error('FIREXPORT_SEED_PROJECT is not set or does not look like a test project. Nothing was run.')
  process.exit(3)
}

let token
try {
  token = getAccessToken()
} catch (e) {
  console.error(e instanceof SeedError ? e.message : redact(String(e)))
  process.exit(2)
}

const child = spawn('pnpm', ['exec', 'vitest', 'run', 'test/jsQuery.explainLive.test.ts'], {
  env: { ...process.env, FIREXPORT_EXPLAIN_TOKEN: token, FIREXPORT_EXPLAIN_PROJECT: project },
  stdio: 'inherit',
})
child.on('error', (e) => {
  console.error(`Could not start vitest: ${e.message}`)
  process.exit(2)
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
