// The parts of Node the user's code sees: `process`, `module`, `Buffer`, `setImmediate`, and built-in modules such as
// `require('util')`. Users paste in Admin scripts they ran in Node as they are. We provide only what is already in the
// bundle or very small. There are no files, network or processes (`fs`, `http`, `child_process` …).

import { finish } from './finish'
import { isEnvName, refuse } from './refuse'
import { blocked, ExitSignal } from './sdk'
import { isRehearsal, rehearsal, scope } from './state'

declare const require: (name: string) => any

const { Buffer } = require('buffer')
const crypto = require('node:crypto')
const path = require('./shims/path.cjs')
const util = require('util')

const FILE = '/script.js'

// `cert(JSON.parse(process.env.STAGING_KEY ?? '{}'))`: in a rehearsal the name of an environment variable is not JSON.
// It is treated as a key with that name.
if (rehearsal?.namesEnv) {
  const { parse } = JSON

  JSON.parse = (text, reviver) =>
    /^process\.env\.\w+$/.test(text)
      ? { project_id: text, client_email: text, private_key: text }
      : parse(text, reviver)
}

// INFO: The sandbox's Worker is not a secure context, so Chrome hides `crypto.randomUUID` (the Node harness has it).
if (typeof scope.crypto?.randomUUID !== 'function') {
  scope.crypto.randomUUID = crypto.randomUUID
}

if (scope.crypto !== undefined && scope.crypto.subtle === undefined) {
  const names = [
    'digest',
    'importKey',
    'exportKey',
    'generateKey',
    'deriveKey',
    'deriveBits',
    'sign',
    'verify',
    'encrypt',
    'decrypt',
  ]

  scope.crypto.subtle = Object.fromEntries(names.map((name) => [name, blocked(`crypto.subtle.${name}`)]))
}

const setImmediate = (run: (...args: unknown[]) => void, ...args: unknown[]) => scope.setTimeout(run, 0, ...args)
const clearImmediate = (handle: unknown) => scope.clearTimeout(handle)

const timersPromises = {
  setTimeout: (ms?: number, value?: unknown) => new Promise((wake) => scope.setTimeout(wake, ms, value)),
  setImmediate: (value?: unknown) => new Promise((wake) => setImmediate(wake, value)),
  async *setInterval(ms?: number, value?: unknown) {
    for (;;) {
      yield await timersPromises.setTimeout(ms, value)
    }
  },
  scheduler: { wait: (ms?: number) => timersPromises.setTimeout(ms) },
}

/** Names that have nothing to do with which project it is. */
const ANYWHERE_ENV =
  /^(?:NODE_ENV|CI|DEBUG|LOG_LEVEL|PORT|TZ|HOME|USER|PWD|PATH|K_SERVICE|K_REVISION|FUNCTION_\w+|GAE_\w+|VERCEL_ENV|GOOGLE_APPLICATION_CREDENTIALS|FIREBASE_CONFIG|\w*EMULATOR\w*|\w*(?:SIZE|LIMIT|CONCURRENCY|TIMEOUT|DELAY|COLLECTION|DRY_?RUN))$/
/**
 * Names that state the project and credentials of the place where the code runs: `PROJECT_ID` is one,
 * `STAGING_PROJECT_ID` is not. The leading prefix (`NEXT_PUBLIC_`, `VITE_` …) is added by web frameworks.
 */
const HERE_ENV =
  /^(?:(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC)_)?(?:(?:FIREBASE|FIRESTORE|FB|GCP|GCLOUD|GOOGLE|GOOGLE_CLOUD|APP)_)?(?:ADMIN_)?(?:PROJECT(?:_?ID)?|CLIENT_EMAIL|PRIVATE_KEY|SERVICE_ACCOUNT(?:_(?:KEY|JSON|PATH|FILE))?|CREDENTIALS?)$/

/**
 * `process.env` is an empty object. Names that choose a project or an emulator are not silently ignored: such a script
 * was written to run somewhere else.
 */
function makeProcessEnv(projectId: string) {
  /**
   * In a rehearsal the `project_id` of a key file is a string that states the file (env.ts), not the name of a project.
   */
  const refusalOf = (named: string | undefined) =>
    named === undefined || named === projectId || (isRehearsal && named.startsWith("require('"))
      ? null
      : `projectId '${named}'`
  const refusals: Record<string, (value: string) => string | null> = {
    GCLOUD_PROJECT: refusalOf,
    GOOGLE_CLOUD_PROJECT: refusalOf,
    FIREBASE_CONFIG: (value) => refusalOf(/"projectId"\s*:\s*"([^"]+)"/.exec(value)?.[1]),
    FIRESTORE_EMULATOR_HOST: () => 'FIRESTORE_EMULATOR_HOST',
  }

  // INFO: The names are not defined in advance: a script that uses `'FIRESTORE_EMULATOR_HOST' in process.env` to run
  // only on the emulator would then run here. Assignment and `Object.assign` both go through this trap. Values become
  // strings, as in Node.
  return new Proxy<Record<string, string | undefined>>(
    {},
    {
      get(env, name) {
        if (
          rehearsal?.namesEnv &&
          typeof name === 'string' &&
          !(name in env) &&
          !ANYWHERE_ENV.test(name) &&
          !HERE_ENV.test(name)
        ) {
          return `process.env.${name}`
        }

        return Reflect.get(env, name)
      },
      defineProperty(env, name, descriptor) {
        const { value } = descriptor
        const refused =
          value && !isEnvName(value) && Object.hasOwn(refusals, name) ? refusals[String(name)]?.(String(value)) : null

        if (refused) {
          refuse(refused)
        }

        return Reflect.defineProperty(env, name, {
          ...descriptor,
          ...(value === undefined ? {} : { value: String(value) }),
        })
      },
    },
  )
}

/** `process.stdout` and `process.stderr`. One `write` is one log line. */
function makeStream(print: (text: string) => void) {
  return {
    isTTY: false,
    write(chunk: unknown, ...rest: unknown[]) {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
      const done = rest.at(-1)

      print(text.replace(/\r?\n$/, ''))

      if (typeof done === 'function') {
        queueMicrotask(() => done())
      }

      return true
    },
    // Called by code that rewrites a progress indicator on one line.
    clearLine: () => true,
    cursorTo: () => true,
    on: () => undefined,
    once: () => undefined,
    end: () => undefined,
  }
}

function makeProcess(projectId: string, console: Pick<Console, 'log' | 'warn' | 'error'>) {
  const env = makeProcessEnv(projectId)
  const shim: any = {
    // INFO: This is a different object from the `process` the SDK sees (shims/process.cjs), so that what the user
    // writes to `env` does not leak into the SDK.
    ...require('node:process'),
    argv: ['node', FILE],
    execArgv: [],
    title: 'node',
    arch: '',
    pid: 1,
    version: 'v22.0.0',
    versions: { node: '22.0.0' },
    release: { name: 'node' },
    exitCode: undefined as unknown,
    stdout: makeStream((text) => console.log(text)),
    stderr: makeStream((text) => console.error(text)),
    emitWarning: (warning: unknown) => console.warn(String(warning)),
    // The same as `dotenv.config()`: there is no file.
    loadEnvFile: () => undefined,
    uptime: () => performance.now() / 1000,
    memoryUsage: Object.assign(() => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }), {
      rss: () => 0,
    }),
    exit(code: unknown = shim.exitCode ?? 0): never {
      const exitCode = Number(code) || 0

      finish(
        exitCode === 0
          ? { ok: true, value: { $fx: 'undefined' } }
          : { ok: false, error: { kind: 'exit', code: exitCode } },
      )

      throw new ExitSignal()
    },
  }

  // Even when it is replaced as a whole with `process.env = { ...process.env, GCLOUD_PROJECT: … }`, the names above are
  // still checked.
  Object.defineProperty(shim, 'env', {
    configurable: true,
    enumerable: true,
    get: () => env,
    set: (next: object) => Object.assign(env, next),
  })

  // Events never arrive: lines such as `process.on('unhandledRejection', …)` simply pass. Rejections are shown as the
  // error of the run.
  for (const name of ['on', 'once', 'off', 'addListener', 'prependListener', 'removeListener', 'removeAllListeners']) {
    shim[name] = () => shim
  }

  return shim
}

type ParseArgsOptions = Record<string, { default?: unknown }>

/**
 * `util.parseArgs`: there are no command line arguments (`process.argv` has just two items). It returns only the
 * defaults and does not parse arguments that are passed in.
 */
function parseArgs({ args = [], options = {} }: { args?: unknown[]; options?: ParseArgsOptions } = {}) {
  if (args.length > 0) {
    blocked('util.parseArgs')()
  }

  const given = Object.entries(options).filter(([, option]) => option.default !== undefined)

  return { values: Object.fromEntries(given.map(([name, option]) => [name, option.default])), positionals: [] }
}

/**
 * Node's names for the user's code, and the way `require` finds built-in modules (passed without `node:`). An unknown
 * name gives undefined.
 */
export function makeNode(projectId: string, console: Pick<Console, 'log' | 'warn' | 'error'>) {
  const process = makeProcess(projectId, console)
  const events = require('events')
  const stream = require('node:stream')
  const url = require('node:url')
  const { setTimeout, clearTimeout, setInterval, clearInterval } = scope
  const modules: Record<string, unknown> = {
    buffer: { ...require('buffer'), atob: scope.atob, btoa: scope.btoa },
    events,
    stream,
    'stream/promises': stream.promises,
    string_decoder: require('string_decoder'),
    querystring: require('node:querystring'),
    url: {
      ...url,
      fileURLToPath: (file: unknown) => decodeURIComponent(new URL(String(file)).pathname),
      pathToFileURL: (file: string) => new URL(`file://${path.resolve(file)}`),
    },
    assert: require('node:assert'),
    'assert/strict': require('node:assert'),
    path,
    'path/posix': path,
    os: {
      EOL: '\n',
      platform: () => process.platform,
      type: () => process.platform,
      arch: () => '',
      hostname: () => 'script',
      homedir: () => '/',
      tmpdir: () => '/tmp',
      // For code that looks only at the count (setting its concurrency from `os.cpus().length`).
      cpus: () => Array.from({ length: scope.navigator?.hardwareConcurrency || 1 }, () => ({ model: '', speed: 0 })),
    },
    util: {
      ...util,
      parseArgs,
      styleText: (_format: unknown, text: unknown) => String(text),
      // INFO: Node's `setTimeout` takes the callback first, so it has its own promisify. `promisify(setTimeout)` is a
      // common sleep.
      promisify: Object.assign(
        (original: unknown) =>
          original === setTimeout
            ? timersPromises.setTimeout
            : original === setImmediate
              ? timersPromises.setImmediate
              : util.promisify(original),
        { custom: util.promisify.custom },
      ),
    },
    crypto: {
      ...crypto,
      createHash: blocked('crypto.createHash'),
      createHmac: blocked('crypto.createHmac'),
    },
    timers: { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate },
    'timers/promises': timersPromises,
    perf_hooks: { performance },
    process,
  }

  const module = { id: '.', filename: FILE, loaded: false, exports: {}, children: [], paths: [] }

  return {
    builtin: (name: string): unknown => {
      const bare = name.replace(/^node:/, '')

      return Object.hasOwn(modules, bare) ? modules[bare] : undefined
    },
    module,
    // `import.meta.url === pathToFileURL(process.argv[1]).href` is the ES module version of `require.main === module`.
    importMeta: { url: `file://${FILE}`, filename: FILE, dirname: '/', main: true },
    names: {
      Buffer,
      setImmediate,
      clearImmediate,
      process,
      global: scope,
      module,
      exports: module.exports,
      __filename: FILE,
      __dirname: '/',
    },
  }
}
