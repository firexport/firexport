// Finds the Java to start the emulators with. `pnpm emulators` (emulators.mjs) and `pnpm jsquery:smoke`
// (jsquery-smoke.mjs) use it.
//
// firebase-tools 15 requires Java 21 or later, but the shell's java and JAVA_HOME may be an older version (17) because
// of another project. In that case this looks in the places below, in order, and puts what it finds **only into the
// environment of that run**. It does not touch the shell settings.
//  1. The java of the current shell.
//  2. `java_home -v 21+` of macOS.
//  3. The JBR that comes with Android Studio (2026-12-16: this Mac had nothing but JDK 17 and that one; `java_home`
//     does not know about a JBR inside an app).
//
// Biome does not cover this file (.mjs is outside files.includes). Keep the style by hand.

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const MIN_JAVA = 21

const ANDROID_STUDIO_JBR = '/Applications/Android Studio.app/Contents/jbr/Contents/Home'

/** The major version from `java -version`. 0 without java. The old notation such as `1.8.0` is read as 8. */
function javaMajor(env) {
  const r = spawnSync('java', ['-version'], { env, encoding: 'utf8' })
  const m = /version "(\d+)(?:\.(\d+))?/.exec(`${r.stderr ?? ''}${r.stdout ?? ''}`)
  if (!m) return 0
  return m[1] === '1' ? Number(m[2]) : Number(m[1])
}

function withHome(env, home) {
  return { ...env, JAVA_HOME: home, PATH: `${join(home, 'bin')}:${env.PATH}` }
}

/** An environment that has Java 21 or later, and where it was found. `env: null` if none was found. */
export function emulatorJavaEnv(base = process.env) {
  const env = { ...base }
  if (javaMajor(env) >= MIN_JAVA) return { env, from: null }

  const homes = []
  if (process.platform === 'darwin') {
    const r = spawnSync('/usr/libexec/java_home', ['-v', `${MIN_JAVA}+`], { encoding: 'utf8' })
    if (r.status === 0 && r.stdout.trim()) homes.push(r.stdout.trim())
    if (existsSync(ANDROID_STUDIO_JBR)) homes.push(ANDROID_STUDIO_JBR)
  }

  for (const home of homes) {
    const candidate = withHome(env, home)
    // INFO: when nothing matches, `java_home -v 21+` still returns the default JDK (17) and exits with 0, so the
    // version is measured again.
    if (javaMajor(candidate) >= MIN_JAVA) return { env: candidate, from: home }
  }

  return { env: null, from: null }
}
