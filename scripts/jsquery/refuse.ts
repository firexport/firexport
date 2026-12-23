import { classifyError } from './errors'
import { finish } from './finish'
import { UnavailableError } from './sdk'
import { rehearsal } from './state'

/**
 * Whether it is a value that a rehearsal made up from the name of an environment variable (`namesEnv`), or a string
 * built from one.
 */
export function isEnvName(value: unknown): value is string {
  return rehearsal?.namesEnv === true && typeof value === 'string' && value.includes('process.env.')
}

/**
 * Code that names another place ends here. If we only threw, `try { initializeApp(…) } catch {}` would swallow the
 * error and the code would go on running in the open project. `isByEnv` says that something opened through an
 * environment variable is involved, so the project is unknown; the rehearsal that makes up environment variables
 * (rehearsal.ts) looks only at that.
 */
export function refuse(name: string, isByEnv = false): never {
  const thrown = new UnavailableError(name)
  const error = classifyError(thrown)

  finish({ ok: false, error }, isByEnv || !rehearsal?.namesEnv ? error : null)

  throw thrown
}
