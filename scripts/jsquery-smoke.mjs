// The emulator smoke test of the script runner (2026-12-16, stage 1): `pnpm jsquery:smoke`. It starts only the
// Firestore emulator, runs test/jsQuery.emulator.test.ts and shuts the emulator down. It checks that the real Firestore
// (emulator) accepts the REST requests made by the real bundle. **Any change that raises the SDK or gax version must
// pass this before it is merged.**
//
// emulator-java.mjs finds Java. The firebase CLI is not a dependency (a global `firebase`). The project is the same
// demo- project as the seed's, so it touches no real resources.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { spawn } from 'node:child_process'

import { emulatorJavaEnv, MIN_JAVA } from './emulator-java.mjs'
import { EMULATOR_PROJECT } from './seed-http.mjs'

const { env, from } = emulatorJavaEnv()
if (env === null) {
  console.error(`Java ${MIN_JAVA} or later is required (firebase-tools 15). Nothing was run.`)
  process.exit(2)
}
if (from !== null) console.log(`The shell's Java is older than ${MIN_JAVA}, so this run alone uses ${from}.`)

const child = spawn(
  'firebase',
  [
    'emulators:exec',
    '--only',
    'firestore',
    '--project',
    EMULATOR_PROJECT,
    'pnpm exec vitest run test/jsQuery.emulator.test.ts',
  ],
  { env, stdio: 'inherit' },
)
child.on('error', (e) => {
  console.error(e.code === 'ENOENT' ? 'The firebase CLI is missing. `npm i -g firebase-tools`.' : `Could not start firebase: ${e.message}`)
  process.exit(2)
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
