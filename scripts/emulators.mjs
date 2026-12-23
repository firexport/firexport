// Starts the local Firebase emulators: `pnpm emulators`. To seed them, run `pnpm seed:emulator` in another terminal.
//
// Why this exists: a single `firebase emulators:start` looks like enough, but two things get in the way every time
// (2026-10-03).
//  1. The project. There is no `.firebaserc`, so `--project` has to be given every time, and with a value different
//     from the seed's, the Emulator UI shows nothing. This uses the same constant as the seed (EMULATOR_PROJECT in
//     seed-http.mjs). It starts with `demo-`, so the emulators do not touch real resources.
//  2. Java. firebase-tools 15 requires Java 21 or later, but the shell's JAVA_HOME may point to an older version (17)
//     because of another project. In that case this finds 21 or later and uses it **for this run only**
//     (emulator-java.mjs). It does not touch the shell settings.
//
// The firebase CLI is not a dependency (it is the global `firebase`). The other arguments are passed on as they are,
// for example `pnpm emulators --only firestore`.
//
// Biome does not cover this file (.mjs is outside files.includes). Keep the style by hand.

import { spawn } from 'node:child_process'

import { emulatorJavaEnv, MIN_JAVA } from './emulator-java.mjs'
import { EMULATOR_PROJECT } from './seed-http.mjs'

const { env, from } = emulatorJavaEnv()
if (env === null) {
  console.error(
    `Java ${MIN_JAVA} or later is required (firebase-tools 15). Nothing was started.\n` +
      `  Install JDK ${MIN_JAVA} or later, or point JAVA_HOME to one, and run this again.`,
  )
  process.exit(2)
}
if (from !== null) console.log(`The shell's Java is older than ${MIN_JAVA}, so this run alone uses ${from}.`)

const child = spawn('firebase', ['emulators:start', '--project', EMULATOR_PROJECT, ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
})
child.on('error', (e) => {
  console.error(
    e.code === 'ENOENT'
      ? 'The firebase CLI is missing. Nothing was started.\n  Install it globally with `npm i -g firebase-tools` (it is not a dependency of this repository).'
      : `Could not start firebase: ${e.message}`,
  )
  process.exit(2)
})
// INFO: Ctrl-C goes to this process and to firebase together. If this one ended first, the prompt would come back while
// firebase is still cleaning up, so it waits.
process.on('SIGINT', () => {})
process.on('SIGTERM', () => child.kill('SIGTERM'))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
