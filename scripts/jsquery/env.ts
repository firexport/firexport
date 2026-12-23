// The names placed in front of the user's code (`db`, `admin`, `require` …). workerSource.ts takes them from here.
// Node's names (`process`, `Buffer` …) are in node.ts.

import type { JsQueryCodeShape } from '../../entrypoints/app.content/firestore/jsQuery/codeShape'
import { DYNAMIC_IMPORT, SERVICE_GETTER } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { isAnything } from './anything'
import { makeConsole } from './logs'
import { makeNode } from './node'
import { isEnvName, refuse } from './refuse'
import { blocked, FS, pipelineNames, SDK_NAMES, UnavailableError } from './sdk'
import { isRehearsal, runState, scope } from './state'
import { proxyAuth } from './transport'

type Target = { projectId: string; databaseId: string }
type Settings = Record<string, any>
type App = {
  name: string
  options: Record<string, unknown>
  firestore: (databaseId?: string) => any
  delete: () => Promise<void>
}

/** A key file written without an extension (`require('./serviceAccountKey')`) or with `.js`. */
const KEY_MODULE = /^\.{0,2}\/(?:.*\/)?[^/]*(?:service[-_]?account|adminsdk|credentials?|key)[^/]*$/i

const DEFAULT_APP = '[DEFAULT]'

/**
 * The settings the client receives as they are. For the rest (key file, credentials, transport) it uses what this
 * runner has decided.
 */
const CLIENT_SETTINGS = ['ignoreUndefinedProperties', 'useBigInt', 'alwaysUseImplicitOrderBy'] as const

/** The remaining services of the firebase-admin namespace. */
const ADMIN_SERVICES = [
  'appCheck',
  'auth',
  'database',
  'installations',
  'instanceId',
  'machineLearning',
  'messaging',
  'projectManagement',
  'remoteConfig',
  'securityRules',
  'storage',
]

function clientSettings(settings: Settings): Settings {
  return Object.fromEntries(
    CLIENT_SETTINGS.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]),
  )
}

// ── Other projects ────────────────────────────────────────────────────────────────────────────────────────────────
//
// A run works only in the one project that is open in the console. Code that names another project is stopped, not
// ignored: otherwise a script meant to delete staging would delete the production project open here.

/**
 * Credentials returned by `cert()` and placeholders returned by `require('./key.json')` → the project or key they name.
 */
const credentials = new WeakMap<object, CredentialSource>()

/**
 * `key` is a string that tells apart credentials that do not name a project (a file path or a field of the key), and
 * `name` is the name to use in errors.
 */
type CredentialSource = { projectId?: string; key?: string; name?: string }

/**
 * The placeholder for a key file (`.json`). The key is not needed, so `cert()` accepts the placeholder as is, but
 * reading it anywhere else throws: if `require('./users.json')` were an empty object, the run would complete without
 * writing anything.
 *
 * Code that picks fields out, such as
 * `cert({ projectId: key.project_id, clientEmail: key.client_email, privateKey: key.private_key })`, also works: a
 * value we do not know is a string that says where it came from. `projectIdOf` decides the project.
 */
function keyFilePlaceholder(file: string, projectIdOf: (file: string) => string): object {
  const unreadable = (): never => {
    throw new UnavailableError(`require('${file}')`)
  }
  const known: Record<string, string> = {
    get project_id() {
      return projectIdOf(file)
    },
    client_email: `require('${file}').client_email`,
    private_key: `require('${file}').private_key`,
  }
  const placeholder: object = new Proxy(
    {},
    {
      get(_, key) {
        // What is asked by code that treats it as a module (`import key from './key.json'`, `await import(…)`, a
        // compiled `__importStar(require(…))`) and by the logs. This is not the content of the file.
        switch (key) {
          case '__esModule':
            return true
          case 'default':
            return placeholder
          case 'then':
          case Symbol.toStringTag:
            return undefined
        }

        return Object.hasOwn(known, key) ? known[String(key)] : unreadable()
      },
      has: unreadable,
      ownKeys: unreadable,
      // `key.private_key = key.private_key.replace(/\\n/g, '\n')`
      set: (_, key) => Object.hasOwn(known, key) || unreadable(),
    },
  )

  // `require(process.env.GOOGLE_APPLICATION_CREDENTIALS)` is empty, so it names nothing.
  credentials.set(placeholder, file === 'undefined' ? {} : { key: keyFileOf(file), name: `require('${file}')` })

  return placeholder
}

/**
 * A string that identifies the file from the path of a key file. `./key.json`, `../key.json`, `/key.json` and `./key`
 * are the same file (`__dirname` is `/`).
 */
function keyFileOf(path: string): string {
  return path
    .replace(/\/(?:\.?\/)+/g, '/')
    .replace(/^(?:\.{0,2}\/)+|\/+$/g, '')
    .replace(/\.json$/i, '')
}

/** If the value is a key file field copied as a string, returns that file (see keyFilePlaceholder). */
function fileOfField(value: unknown): string | undefined {
  return /^require\('(.+)'\)\.(?:project_id|client_email)$/.exec(String(value ?? ''))?.[1]
}

/** An empty environment variable interpolated into a string (`\`${process.env.X}\``) names nothing. */
function said(value: unknown): unknown {
  return value === 'undefined' || value === 'null' ? undefined : value
}

/**
 * What a service account (an object, a file path or a placeholder) names. Without a project ID, it is the project in
 * the email address.
 */
function sourceOf(account: unknown): CredentialSource {
  if (typeof account === 'string') {
    return { key: keyFileOf(account), name: isEnvName(account) ? account : `'${account}'` }
  }

  // In a rehearsal we cannot know what a key stored in a document (`cert(doc.data().key)`) is.
  if (account === null || typeof account !== 'object' || isAnything(account)) {
    return {}
  }

  const known = credentials.get(account)

  if (known !== undefined) {
    return known
  }

  const { project_id, projectId, client_email, clientEmail, private_key, privateKey } = account as Record<
    string,
    unknown
  >
  const email = said(client_email ?? clientEmail)
  // `name@project.iam.…`, and App Engine's `project@appspot.…`.
  const ofEmail = /^(?:[^@]+@([^.@]+)\.iam|([^@]+)@appspot)\.gserviceaccount\.com$/.exec(String(email ?? ''))
  const named = (said(project_id) || said(projectId) || ofEmail?.[1] || ofEmail?.[2]) as string | undefined
  const file = fileOfField(email)

  if (named) {
    return { projectId: named, key: file && keyFileOf(file) }
  }

  if (file !== undefined) {
    return { key: keyFileOf(file), name: `require('${file}')` }
  }

  const fields = [email, said(private_key ?? privateKey)]

  // A key made only of empty environment variables names nothing. The rehearsal that gives the variables names tells
  // which one it is (rehearsal.ts).
  return fields.some(Boolean) ? { key: `cert(${fields})`, name: fields.find(isEnvName) ?? 'cert()' } : {}
}

/**
 * What is not a project name: an address built from an empty environment variable
 * (`https://${process.env.X}.firebaseio.com`) and placeholders copied from the documentation.
 */
const NOT_A_PROJECT = /^(?:undefined|null|your-(?:project|app|database)(?:-(?:id|name))?)$/
const isProject = (name: string | undefined): name is string =>
  name !== undefined && !NOT_A_PROJECT.test(name) && !isAnything(name)

/**
 * What names the project when the credentials cannot be read: the default database URL and the bucket in the
 * initialization code the console provides. The names of both start with the project ID.
 */
function resourceOf(options: Record<string, unknown>): { projectId: string; name: string } | null {
  const url = String(options.databaseURL ?? '')
  const bucket = String(options.storageBucket ?? '')
  const ofUrl =
    /^(?:https?:\/\/)?([a-z0-9-]+?)(?:-default-rtdb)?(?:\.[a-z0-9-]+)?\.(?:firebaseio\.com|firebasedatabase\.app)\b/.exec(
      url,
    )?.[1]
  const ofBucket = /^(?:gs:\/\/)?([a-z0-9-]+)\.(?:appspot\.com|firebasestorage\.app)$/.exec(bucket)?.[1]

  return isProject(ofUrl)
    ? { projectId: ofUrl, name: `databaseURL '${url}'` }
    : isProject(ofBucket)
      ? { projectId: ofBucket, name: `storageBucket '${bucket}'` }
      : null
}

const inerts = new WeakSet<object>()

/**
 * Stands in for something that is loaded but never used (codeIdle.ts). Whatever name is taken from it is this same
 * thing. A real call (`auth.deleteUser(uid)`) throws: if it passed silently, work that was never done would look done.
 */
function makeInert(missing: string, name = ''): any {
  const inert = new Proxy(function idle() {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : makeInert(missing, String(key))),
    apply: () => (name === '' || SERVICE_GETTER.test(name) ? makeInert(missing) : unavailable(missing)),
    construct: () => makeInert(missing),
  })

  inerts.add(inert)

  return inert
}

function unavailable(name: string): never {
  throw new UnavailableError(name)
}

/**
 * Where a client connects to. Key files cannot be read, so when only a key is given, the project is unknown (`project`
 * is null).
 */
type Account = { project: string | null; key: string | null; name: string }

type CodeShape = Pick<JsQueryCodeShape, 'usesDb' | 'ownsDb' | 'opensApp' | 'idle'>

export function makeEnv(target: Target, firstLine: number, code: CodeShape) {
  const { usesDb, opensApp, idle } = code

  proxyAuth.projectId = target.projectId
  runState.lineOffset = firstLine - 1

  const console = makeConsole()
  const node = makeNode(target.projectId, console)

  // A run works only in the one project that is open in the console. For code that gives only a key, we assume the key
  // belongs to this project: common scripts open just one project. But if two accounts open documents, one of them is
  // somewhere else, so we stop where the second one is opened: opening both here would copy the project onto itself. To
  // make sure nothing has been deleted through the first one before that, the code is first run without requests
  // (rehearsal.ts).

  const HERE: Account = { project: target.projectId, key: null, name: '' }
  /** Keys written next to the open project. Opening with just that key elsewhere also means here. */
  const keysHere = new Set<string | null>()
  /**
   * The clients that opened documents, and their accounts. Apps used only for other things, such as sign-in, are not
   * included. One entry per client: code that calls `admin.firestore()` on every row opens the same one ten thousand
   * times.
   */
  const opened = new Map<unknown, Account>()

  const projectOf = ({ project, key }: Account) => project ?? (keysHere.has(key) ? target.projectId : null)
  /**
   * Whether both are the same project. If the project of both is known, that decides; otherwise the keys are compared.
   */
  const isSame = (a: Account, b: Account) => {
    const [mine, theirs] = [projectOf(a), projectOf(b)]

    return mine !== null && theirs !== null ? mine === theirs : a.key === b.key
  }

  /**
   * The account written in the code. The order is the same as in firebase-admin: a written `projectId` comes before the
   * credentials. Stops if it names another project.
   */
  function accountOf(options: Settings, source: CredentialSource): Account {
    const asked = said(options.projectId) || said(source.projectId)
    // `projectId: key.project_id` is not a project name; it is that key.
    const file = fileOfField(asked)
    const named = file === undefined && asked && !isAnything(asked) ? String(asked) : null

    if (named !== null && named !== target.projectId && !isEnvName(named)) {
      refuse(`projectId '${named}'`)
    }

    // The default credentials are the key file that the environment variable points to.
    const path = file ?? node.names.process.env.GOOGLE_APPLICATION_CREDENTIALS
    const key = source.key ?? (path ? keyFileOf(path) : null)
    const project = named ?? (key === null ? target.projectId : null)

    if (project === target.projectId && key !== null) {
      keysHere.add(key)
    }

    return {
      project,
      key,
      name: isEnvName(named) ? named : (source.name ?? (file ? `require('${file}')` : `'${path}'`)),
    }
  }

  /** Opens that account's documents with `client`. Stops if it is a different project from the one opened before. */
  function openAccount(account: Account, client: unknown) {
    const other = [...opened.values()].find((one) => !isSame(one, account))

    if (other !== undefined) {
      const { name } = projectOf(account) === target.projectId ? other : account

      refuse(
        name,
        [account, other].some(({ project, key }) => isEnvName(project) || isEnvName(key)),
      )
    }

    opened.set(client, account)
  }

  /**
   * The `project_id` of a key file. The first file read is taken to belong to this project. In a rehearsal the value
   * keeps which file it came from, so that two files can be told apart.
   */
  let fileHere: string | null = null

  function projectIdOf(file: string): string {
    fileHere ??= isRehearsal ? null : keyFileOf(file)

    return fileHere === keyFileOf(file) ? target.projectId : `require('${file}').project_id`
  }

  /** Settings that point to another server (the emulator). A regional address is the same data. */
  function assertHost(settings: Settings) {
    const host = settings.host ?? settings.servicePath ?? settings.apiEndpoint

    if (
      host !== undefined &&
      !isEnvName(host) &&
      !/^([a-z0-9-]+-)?firestore\.googleapis\.com(:443)?$/.test(String(host))
    ) {
      refuse(`host '${String(host)}'`)
    }
  }

  const applySettings = FS.Firestore.prototype.validateAndApplySettings

  // INFO: Both the constructor and `settings()` pass through here. `db.settings(…)` and `new db.constructor(…)` cannot
  // change the project, authentication or address either.
  FS.Firestore.prototype.validateAndApplySettings = function (settings: Settings) {
    assertHost(settings)

    const { databaseId, libName, libVersion } = settings

    return applySettings.call(this, {
      ...clientSettings(settings),
      ...(databaseId === undefined ? {} : { databaseId }),
      libName,
      libVersion,
      projectId: target.projectId,
      preferRest: true,
      auth: proxyAuth,
    })
  }

  const { settings: changeSettings } = FS.Firestore.prototype

  // `db.settings({ projectId, keyFilename })`
  FS.Firestore.prototype.settings = function (settings: Settings = {}) {
    const source = sourceOf(settings.credentials ?? settings.keyFilename ?? settings.keyFile)

    if (settings.projectId || source.key !== undefined || source.projectId) {
      opened.delete(this)
      openAccount(accountOf(settings, source), this)
    }

    return changeSettings.call(this, settings)
  }

  // ── Apps and clients ──────────────────────────────────────────────────────────────────────────────────────────────

  // This runner handles Firestore only. The other services give an error that carries their name instead of "is not a
  // function".
  const missingService = (name: string) => (idle.includes(name) ? makeInert(name) : blocked(name))
  const services = Object.fromEntries(ADMIN_SERVICES.map((service) => [service, missingService(`admin.${service}()`)]))

  const clientsOf = new WeakMap<object, Map<string, any>>()
  const accountsOfApps = new WeakMap<object, Account>()
  /**
   * Apps opened with `initializeApp`. The default app exists even without that call, but it is listed here only once
   * the call is made: if the `initializeApp` after `if (!admin.apps.length)` were skipped, we would not see the project
   * written there.
   */
  const apps = new Map<string, App>()

  function makeApp(name: string, options: Record<string, unknown> = {}): App {
    const app: App = {
      ...services,
      name,
      options: { ...options, projectId: target.projectId },
      firestore: (databaseId) => open(app, databaseId),
      // The client is not closed, because writes that were not awaited may still be pending. It is only forgotten: an
      // app that is opened again uses a new client.
      delete: async () => {
        apps.delete(name)
        accountsOfApps.delete(app)
        clientsOf.set(app, new Map())
      },
    }

    clientsOf.set(app, new Map())

    return app
  }

  const defaultApp = makeApp(DEFAULT_APP)

  /** One client per database for each app. Without a name, it is the database open in the console. */
  function client(app: App, databaseId?: string | null): any {
    const clients = clientsOf.get(app)

    if (clients === undefined) {
      throw new TypeError('First argument passed to getFirestore() must be a Firebase app.')
    }

    const id = databaseId || target.databaseId
    let found = clients.get(id)

    // A client that moved to another database through `db.settings({ databaseId })` is not the one looked up by name.
    if (found === undefined || (databaseId && found.databaseId !== databaseId)) {
      found = new FS.Firestore({ databaseId: id })
      clients.set(id, found)
    }

    return found
  }

  const db = client(defaultApp)

  if (usesDb) {
    openAccount(HERE, db)
  }

  // `global.db = db`
  if (code.ownsDb && usesDb) {
    scope.db = db
  }

  /** The client the code opened through an app. When called without opening an app, it is the console's project. */
  function open(app: App = defaultApp, databaseId?: string | null): any {
    const found = client(app, databaseId)

    openAccount(accountsOfApps.get(app) ?? HERE, found)

    return found
  }

  /** Modular `getFirestore()`, `getFirestore('name')` and `getFirestore(app, 'name')`. */
  function getFirestore(appOrDatabase?: App | string | null, databaseId?: string) {
    return typeof appOrDatabase === 'string'
      ? open(defaultApp, appOrDatabase)
      : open(appOrDatabase ?? defaultApp, databaseId)
  }

  const initialized = new WeakMap<object, string>()

  /** `initializeFirestore(app, settings, 'name')`. Calling it again with the same settings returns the same client. */
  function initializeFirestore(app?: App, settings: Settings = {}, databaseId?: string) {
    assertHost(settings)

    const found = open(app, databaseId ?? settings.databaseId)
    const picked = clientSettings(settings)
    const signature = JSON.stringify(picked)

    if (signature !== '{}' && initialized.get(found) !== signature) {
      found.settings(picked)
      initialized.set(found, signature)
    }

    return found
  }

  /**
   * `new Firestore(…)` makes a new client on every call (calling `terminate()` on one or changing it with `settings()`
   * leaves the others as they are). It is a function rather than a class so that its prototype can be the SDK's:
   * `db instanceof Firestore` is true, and `db.constructor` is this function too.
   */
  function Firestore(settings: Settings = {}) {
    if (new.target === undefined) {
      throw new TypeError("Class constructor Firestore cannot be invoked without 'new'")
    }

    const account = accountOf(settings, sourceOf(settings.credentials ?? settings.keyFilename ?? settings.keyFile))

    assertHost(settings)

    const made = Reflect.construct(
      FS.Firestore,
      [{ ...clientSettings(settings), databaseId: settings.databaseId || target.databaseId }],
      new.target,
    )

    openAccount(account, made)

    return made
  }

  Firestore.prototype = FS.Firestore.prototype
  Firestore.prototype.constructor = Firestore

  function initializeApp(given: Record<string, any> = {}, name = DEFAULT_APP) {
    // `functions.config().firebase`
    const options = inerts.has(given) ? {} : given
    const source = sourceOf(options.credential)
    const resource = said(options.projectId) || said(source.projectId) ? null : resourceOf(options)

    if (resource !== null && resource.projectId !== target.projectId) {
      refuse(resource.name)
    }

    const account = accountOf(resource === null ? options : { projectId: resource.projectId }, source)
    const app = apps.get(name) ?? (name === DEFAULT_APP ? defaultApp : makeApp(name, options))

    if (app === defaultApp) {
      Object.assign(app.options, options, { projectId: target.projectId })
    }

    apps.set(name, app)
    accountsOfApps.set(app, account)

    return app
  }

  /**
   * `try { admin.app() } catch { admin.initializeApp({ … }) }` expects an error when there is no app. If we returned
   * the default app, we would not see the project written there.
   */
  function getApp(name = DEFAULT_APP) {
    const app = name === DEFAULT_APP && !opensApp ? defaultApp : apps.get(name)

    if (app === undefined) {
      throw Object.assign(
        new Error(
          `Firebase app named "${name}" does not exist. Make sure you call initializeApp() before using any of the Firebase services.`,
        ),
        { code: 'app/no-app' },
      )
    }

    return app
  }

  const cert = (account?: unknown) => {
    const made = {}

    credentials.set(made, sourceOf(account || null))

    return made
  }
  // The default credentials belong to this project; they are not a key whose project is unknown.
  const credential = { applicationDefault: () => cert(), cert, refreshToken: cert }

  // ── Modules ───────────────────────────────────────────────────────────────────────────────────────────────────────

  const appModule = {
    initializeApp,
    getApp,
    getApps: () => [...apps.values()],
    deleteApp: async (app?: App) => app?.delete?.(),
    ...credential,
  }
  const names = { ...SDK_NAMES, Firestore }
  const firestoreModule = { ...names, getFirestore, initializeFirestore }
  // `admin` = the firebase-admin namespace (`admin.firestore()`, `admin.firestore.FieldValue` …). firebase-admin 14
  // does not have this namespace, so we provide this shape instead of the real package (found by experiment).
  const admin = {
    ...appModule,
    app: getApp,
    get apps() {
      return appModule.getApps()
    },
    credential,
    ...services,
    firestore: Object.assign((app?: App | string, databaseId?: string) => getFirestore(app, databaseId), names),
  }

  // `require('firebase-admin').default` also exists in the real package.
  Object.defineProperty(admin, 'default', { value: admin })

  // In `@google-cloud/firestore` the module itself is the class (`const Firestore = require('@google-cloud/firestore')`
  // in older code).
  const firestorePackage = Object.assign(Firestore, firestoreModule, { default: Firestore })

  /** The Web SDK's `execute(pipeline)`. The pipeline examples in the Firebase documentation have this form. */
  function execute(pipelineOrOptions: any, options?: unknown) {
    if (pipelineOrOptions instanceof FS.Pipelines.Pipeline) {
      return pipelineOrOptions.execute(options)
    }

    const { pipeline, ...rest } = pipelineOrOptions

    return pipeline.execute(rest)
  }

  const pipelinesModule = { ...FS.Pipelines, execute }
  // A missing file is not an error, as with `process.loadEnvFile()`. Accessing the parsed values stops the run.
  const DOTENV = "require('dotenv')"
  const dotenv = {
    config: () => ({
      get parsed() {
        return unavailable(DOTENV)
      },
    }),
    parse: blocked(DOTENV),
    populate: blocked(DOTENV),
  }
  const packages: Record<string, unknown> = {
    'firebase-admin': admin,
    'firebase-admin/app': appModule,
    'firebase-admin/firestore': firestoreModule,
    'firebase-admin/firestore/pipelines': pipelinesModule,
    '@google-cloud/firestore': firestorePackage,
    '@google-cloud/firestore/pipelines': pipelinesModule,
    dotenv,
    module: { createRequire: () => requireShim },
    'node:module': { createRequire: () => requireShim },
  }

  /**
   * `require` supports only firebase-admin, the Firestore SDK and small Node built-in modules, so the first lines of an
   * Admin script run as they are. Anything else gives an error that carries its name.
   */
  function requireShim(name: unknown) {
    const id = String(name)
    const found = Object.hasOwn(packages, id) ? packages[id] : node.builtin(id)

    if (found !== undefined) {
      return found
    }

    // The example the console gives is `require("path/to/serviceAccountKey.json")`, so it counts as a file even without
    // `./`. A call with an empty environment variable (`require(process.env.GOOGLE_APPLICATION_CREDENTIALS)`) is a key
    // file too. If it turns out not to be one, reading it throws.
    if (/\.json$/i.test(id) || KEY_MODULE.test(id) || !name || isEnvName(name)) {
      return keyFilePlaceholder(id, projectIdOf)
    }

    const missing = `require('${id}')`

    return idle.includes(missing) ? makeInert(missing) : unavailable(missing)
  }

  requireShim.main = node.module

  /**
   * Called by `import('m')` in the user's code (codeShape.ts). Like an ES module namespace, it also has `default`
   * (`(await import('firebase-admin')).default`).
   */
  async function importModule(name: unknown) {
    const module: any = requireShim(name)

    return Object.create(module, { default: { value: module.default ?? module } })
  }

  // `import.meta`, and `import` statements when the code creates its own `require`, also go through this name
  // (codeShape.ts).
  importModule.meta = node.importMeta
  importModule.require = requireShim

  // INFO: The CSP (`connect-src 'none'`) blocks every way out for the user's code. Here we only replace these with
  // errors that carry their name; the bundle is already loaded.
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts']) {
    scope[name] = blocked(name)
  }

  return {
    db,
    admin,
    getFirestore,
    ...names,
    ...pipelineNames(),
    execute,
    console,
    require: requireShim,
    [DYNAMIC_IMPORT]: importModule,
    ...node.names,
  }
}
