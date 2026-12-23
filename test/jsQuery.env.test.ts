import { beforeAll, describe, expect, it } from 'vitest'
import type { ParsedFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import { pipelineNames } from '../scripts/jsquery-build.mjs'
import { CORE_NAMES } from '../scripts/jsquery/workerSource'
import { googleError, json, NETWORK_ERROR, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The names and modules that user code sees, and the behavior of the SDK we patch (scripts/jsquery/env.ts, node.ts,
// sdk.ts, shims, patches/). Runs the real bundle the way the Worker does and answers from a fake Firestore. What
// matters most is that it never silently writes somewhere else (another project or database) and never sends a write
// several times when it was called once.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'
const NOW = '2026-12-16T00:00:00.000000Z'

const writesOf = (parsed: ParsedFirestoreFetch) => (parsed.json as { writes: unknown[] }).writes

const ok: JsQueryAnswer = (_, parsed) => {
  switch (parsed.rpc) {
    case 'commit':
      return json({ writeResults: [{ updateTime: NOW }], commitTime: NOW })
    case 'batchWrite':
      return json({
        writeResults: writesOf(parsed).map(() => ({ updateTime: NOW })),
        status: writesOf(parsed).map(() => ({})),
      })
    case 'listCollectionIds':
      return json({})
    default:
      return json([{ readTime: NOW }])
  }
}

function run(code: string, answer: JsQueryAnswer = ok, target = TARGET) {
  return runJsQuery({ code, target, answer })
}

async function returnOf(code: string, answer?: JsQueryAnswer) {
  const { outcome } = await run(code, answer)

  expect(outcome).toMatchObject({ ok: true })

  return outcome.ok ? outcome.value : null
}

/** The database and rpc each request went to, as in `second:commit`. */
function sentTo(requests: { url: string }[]): string[] {
  return requests.map(({ url }) => {
    const [, database, rpc] = /databases\/([^/]+)\/documents.*:(\w+)/.exec(decodeURIComponent(url)) ?? []

    return `${database}:${rpc}`
  })
}

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 120_000)

describe('another project', () => {
  it.each([
    ['projectId of initializeApp', `admin.initializeApp({ projectId: 'other' })`],
    ['a named app', `require('firebase-admin/app').initializeApp({ projectId: 'other' }, 'prod')`],
    ['project_id of the key', `admin.initializeApp({ credential: admin.credential.cert({ project_id: 'other' }) })`],
    ['projectId of the key', `admin.initializeApp({ credential: admin.credential.cert({ projectId: 'other' }) })`],
    [
      'email address of the key',
      `admin.initializeApp({ credential: admin.credential.cert({ clientEmail: 'a@other.iam.gserviceaccount.com' }) })`,
    ],
    [
      'App Engine email address',
      `admin.initializeApp({ credential: admin.credential.cert({ clientEmail: 'other@appspot.gserviceaccount.com' }) })`,
    ],
    [
      'code that opens an app only when there is none',
      `if (!admin.apps.length) admin.initializeApp({ projectId: 'other' })`,
    ],
    ['process.env.GCLOUD_PROJECT', `process.env.GCLOUD_PROJECT = 'other'`],
    ['process.env.GOOGLE_CLOUD_PROJECT', `Object.assign(process.env, { GOOGLE_CLOUD_PROJECT: 'other' })`],
    ['process.env replaced as a whole', `process.env = { ...process.env, GCLOUD_PROJECT: 'other' }`],
    ['process.env.FIREBASE_CONFIG', `process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'other' })`],
    ['db.settings', `db.settings({ projectId: 'other' })`],
    ['credentials of db.settings', `db.settings({ credentials: { project_id: 'other' } })`],
    ['process.env deleted and then set', `delete process.env.GCLOUD_PROJECT; process.env.GCLOUD_PROJECT = 'other'`],
    ['credentials of new Firestore', `new Firestore({ credentials: { project_id: 'other' } })`],
    ['constructor of db', `new db.constructor({ projectId: 'other' })`],
    [
      'settings of initializeFirestore',
      `require('firebase-admin/firestore').initializeFirestore(admin.app()).settings({ projectId: 'other' })`,
    ],
  ])('stops when %s names another project', async (_, line) => {
    const { outcome, requests } = await run(`\n${line}\nawait db.doc('a/b').set({ a: 1 })`)

    expect(outcome).toMatchObject({
      ok: false,
      error: { kind: 'unavailable', name: expect.stringContaining("'other'"), line: 2 },
    })
    expect(requests).toEqual([])
  })

  it('does not continue even if the error is caught, so code that means to write elsewhere never writes to this project', async () => {
    for (const line of [
      `db.settings({ projectId: 'other' })`,
      `db.settings({ host: 'localhost:8080' })`,
      `process.env.GCLOUD_PROJECT = 'other'`,
      `admin.initializeApp({ projectId: 'other' })`,
    ]) {
      const { outcome, requests } = await run(`try { ${line} } catch {}\nawait db.doc('a/b').set({ a: 1 })`)

      expect(outcome, line).toMatchObject({ ok: false, error: { kind: 'unavailable' } })
      expect(requests, line).toEqual([])
    }
  })

  it('runs as is when the code names this project, and a written projectId wins over the credentials', async () => {
    const value = await returnOf(`
process.env.GCLOUD_PROJECT = 'firexport-test'
admin.initializeApp({ projectId: 'firexport-test', credential: admin.credential.cert({ project_id: 'other' }) })
db.settings({ projectId: 'firexport-test' })
return [process.env.GCLOUD_PROJECT, admin.app().options.projectId, admin.firestore() === db]
`)

    expect(value).toEqual(['firexport-test', 'firexport-test', true])
  })

  it.each([
    ['process.env.FIRESTORE_EMULATOR_HOST', `process.env.FIRESTORE_EMULATOR_HOST = 'localhost:8080'`],
    ['db.settings', `db.settings({ host: 'localhost:8080', ssl: false })`],
    ['new Firestore', `new Firestore({ host: 'localhost:8080', ssl: false })`],
    [
      'initializeFirestore',
      `require('firebase-admin/firestore').initializeFirestore(admin.app(), { host: 'localhost:8080' })`,
    ],
  ])('does not ignore %s pointing to an emulator either', async (_, line) => {
    const { outcome, requests } = await run(`${line}\nawait db.doc('a/b').set({ a: 1 })`)

    expect(outcome).toMatchObject({
      ok: false,
      error: { kind: 'unavailable', name: expect.stringMatching(/^(FIRESTORE_EMULATOR_HOST|host 'localhost:8080')$/) },
    })
    expect(requests).toEqual([])
  })
})

describe('key files', () => {
  it('runs the example the console gives (`require(…json)` → `cert()`) as is', async () => {
    const { outcome, requests } = await run(`
var admin = require("firebase-admin");
var serviceAccount = require("path/to/serviceAccountKey.json");
admin.initializeApp({ credential: admin.credential.cert(serviceAccount), databaseURL: "https://firexport-test.firebaseio.com" });
await admin.firestore().doc('a/b').set({ a: 1 })
`)

    expect(outcome.ok).toBe(true)
    expect(sentTo(requests)).toEqual(['(default):commit'])
  })

  it.each([
    ['property', `require('./users.json').length`],
    ['iteration', `for (const user of require('./users.json')) await db.doc('a/b').set(user)`],
    ['spread', `await db.doc('a/b').set({ ...require('./users.json') })`],
    ['as text', `JSON.stringify(require('./users.json'))`],
    ['in', `'a' in require('./users.json')`],
  ])('throws when the contents are read (%s) instead of passing them off as empty', async (_, line) => {
    const { outcome, requests } = await run(line)

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'unavailable', name: "require('./users.json')", line: 1 },
    })
    expect(requests).toEqual([])
  })

  it.each([
    ['no extension', `require('./serviceAccountKey')`],
    ['kept as .js', `require('../config/service-account.js')`],
    ['an empty environment variable', `require(process.env.GOOGLE_APPLICATION_CREDENTIALS)`],
  ])('%s → still a key file', async (_, key) => {
    const { outcome, requests } = await run(
      `admin.initializeApp({ credential: admin.credential.cert(${key}) })\nawait getFirestore().collection('a').get()`,
    )

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests)).toEqual(['(default):runQuery'])
  })

  it.each([
    [
      'data required through an empty environment variable',
      `for (const row of require(process.env.DATA_FILE)) {}`,
      "require('undefined')",
    ],
    ['a file that exports several keys', `const { prod } = require('./keys')`, "require('./keys')"],
    ["the user's own file that is not a key", `require('./helpers').wipe()`, "require('./helpers')"],
  ])('%s throws', async (_, code, name) => {
    expect((await run(code)).outcome).toEqual({ ok: false, error: { kind: 'unavailable', name, line: 1 } })
  })

  it('`functions.config().firebase` of Cloud Functions is the project the code runs in', async () => {
    const { outcome, requests } = await run(`const functions = require('firebase-functions')
admin.initializeApp(functions.config().firebase)
await admin.firestore().doc('a/b').set({ a: 1 })`)

    expect(outcome.ok).toBe(true)
    expect(sentTo(requests)).toEqual(['(default):commit'])
  })

  it('fields picked out of a key still belong to that key file, also for a client opened next to the default app', async () => {
    const { outcome, requests } = await run(`const key = require('./key.json')
key.private_key = key.private_key.replace(/\\\\n/g, '\\n')
admin.initializeApp({ credential: admin.credential.cert(key) })
const second = new Firestore({
  projectId: key.project_id,
  databaseId: 'second',
  credentials: { client_email: key.client_email, private_key: key.private_key },
})
await admin.firestore().collection('a').get()
await second.collection('a').get()
`)

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests)).toEqual(['(default):runQuery', 'second:runQuery'])
  })

  it('the same key file written with a different path is still the same key file', async () => {
    for (const [required, joined] of [
      ['./keys/serviceAccount', `'keys', 'serviceAccount.json'`],
      ['../serviceAccountKey.json', `'..', 'serviceAccountKey.json'`],
    ]) {
      const { outcome, requests } = await run(`const path = require('path')
admin.initializeApp({ credential: admin.credential.cert(require('${required}')) })
const second = new Firestore({ keyFilename: path.join(__dirname, ${joined}), databaseId: 'second' })
await admin.firestore().collection('a').get()
await second.collection('a').get()`)

      expect(outcome, required).toMatchObject({ ok: true })
      expect(sentTo(requests), required).toEqual(['(default):runQuery', 'second:runQuery'])
    }
  })

  it('the project of an app used only for sign-in has nothing to do with documents', async () => {
    const { outcome, requests } =
      await run(`const open = (name) => admin.initializeApp({ projectId: process.env[name] }, name)
const { tenant = 'users' } = open('AUTH_PROJECT').options
await new Firestore().collection(tenant).get()`)

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests)).toEqual(['(default):runQuery'])
  })

  it('also looks at the project and key changed through db.settings, and stops before deleting when there are two', async () => {
    const change = (settings: string) =>
      `const store = new Firestore()\nstore.settings(${settings})\nawait store.doc('a/b').delete()`
    const one = await run(change(`{ keyFilename: './key.json' }`))
    const two = await run(`for (const name of ['staging', 'prod']) {\n${change('{ keyFilename: name + ".json" }')}\n}`)
    const other = await run(change(`{ projectId: 'other' }`))

    expect(one.outcome).toMatchObject({ ok: true })
    expect(sentTo(one.requests)).toEqual(['(default):commit'])

    expect(two).toMatchObject({ outcome: { error: { kind: 'unavailable', name: "'staging.json'" } }, requests: [] })
    expect(other).toMatchObject({
      outcome: { error: { kind: 'unavailable', name: "projectId 'other'" } },
      requests: [],
    })
  })

  it('treats keys the same in code that handles them as modules (`import key from`, a compiled `__importStar`)', async () => {
    const importStar = `const __importStar = (mod) => (mod && mod.__esModule ? mod : { ...mod, default: mod })`

    for (const code of [
      `import key from './key.json'\nadmin.initializeApp({ credential: admin.credential.cert(key) })`,
      `${importStar}\nconst key = __importStar(require('./key.json'))\nadmin.initializeApp({ credential: admin.credential.cert(key.default) })`,
      `const { default: key } = await import('./key.json')\nadmin.initializeApp({ credential: admin.credential.cert(key) })`,
    ]) {
      expect((await run(`${code}\nawait admin.firestore().collection('a').get()`)).outcome, code).toMatchObject({
        ok: true,
      })
    }
  })

  it('a single key that opens documents belongs to this project, since the other apps open no documents', async () => {
    const { outcome, requests } = await run(`
const { initializeApp, applicationDefault, cert } = require('firebase-admin/app')
initializeApp({ credential: applicationDefault() })
const auth = initializeApp({ credential: cert(require('./auth.json')) }, 'auth')
const data = initializeApp({ credential: cert('./data.json') }, 'data')
await getFirestore(data).doc('a/b').set({})
`)

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests)).toEqual(['(default):commit'])
  })

  it('a key with its project written down belongs to this project in a named app too, and from then on the key alone is enough', async () => {
    const { outcome, requests } = await run(`
const { initializeApp, cert } = require('firebase-admin/app')
initializeApp({ credential: cert(require('./a.json')), projectId: 'firexport-test' }, 'a')
const store = getFirestore(initializeApp({ credential: cert(require('./a.json')) }, 'b'))
await db.collection('a').get()
await store.collection('a').get()
`)

    expect(outcome).toMatchObject({ ok: true })
    expect(requests).toHaveLength(2)
  })

  const app = (options: string, name: string) => `getFirestore(initializeApp(${options}, '${name}'))`
  const CERT = `{ credential: cert(require('./staging.json')) }`
  const PROD = `{ credential: cert(require('./prod.json')) }`

  it.each([
    ['two named apps', app(CERT, 'staging'), app(PROD, 'prod'), "require('./prod.json')"],
    [
      'the default app and a named app',
      `getFirestore(initializeApp(${CERT}))`,
      app(PROD, 'prod'),
      "require('./prod.json')",
    ],
    [
      'applicationDefault and a key',
      `getFirestore(initializeApp({ credential: applicationDefault() }))`,
      app(PROD, 'prod'),
      "require('./prod.json')",
    ],
    [
      'the key of an app and getFirestore() without an app',
      app(CERT, 'staging'),
      `getFirestore()`,
      "require('./staging.json')",
    ],
    [
      'two key files',
      `new Firestore({ keyFilename: './a.json' })`,
      `new Firestore({ keyFilename: './b.json' })`,
      "'./b.json'",
    ],
    ['a key file and new Firestore()', `new Firestore({ keyFilename: './a.json' })`, `new Firestore()`, "'./a.json'"],
    [
      'getFirestore() without an app and a project from an environment variable',
      `getFirestore()`,
      app(`{ projectId: process.env.PROD }`, 'prod'),
      'process.env.PROD',
    ],
    ['a key file and the undeclared db', `new Firestore({ keyFilename: './a.json' })`, `db`, "'./a.json'"],
    [
      'two projects from environment variables',
      app(`{ projectId: process.env.STAGING }`, 'staging'),
      app(`{ projectId: process.env.PROD }`, 'prod'),
      'process.env.PROD',
    ],
    [
      'a project from an environment variable and db',
      `new Firestore({ projectId: process.env.STAGING })`,
      `db`,
      'process.env.STAGING',
    ],
    [
      'two key files from environment variables',
      `new Firestore({ keyFilename: process.env.A })`,
      `new Firestore({ keyFilename: process.env.B })`,
      'process.env.B',
    ],
    [
      'two keys from environment variables',
      app(`{ credential: cert({ clientEmail: process.env.A }) }`, 'a'),
      app(`{ credential: cert({ clientEmail: process.env.B }) }`, 'b'),
      'process.env.B',
    ],
    [
      'two empty keys that became the default credentials',
      `open(process.env.A)`,
      `open(process.env.B)`,
      'process.env.B',
    ],
  ])('%s: one of them is another project, so it stops before deleting the first', async (_, first, second, name) => {
    const { outcome, requests } = await run(`
const { initializeApp, applicationDefault, cert } = require('firebase-admin/app')
const open = (key) => getFirestore(initializeApp({ credential: key ? cert(JSON.parse(key)) : applicationDefault() }, key))
const old = ${first}
await old.doc('a/b').delete()
await ${second}.doc('a/b').get()
`)

    expect(outcome).toMatchObject({ ok: false, error: { kind: 'unavailable', name } })
    expect(requests).toEqual([])
  })

  it.each([
    ['admin.app()', `admin.app()`, `admin.initializeApp({ projectId: 'my-staging' })`],
    ['getApp()', `appModule.getApp()`, `appModule.initializeApp({ projectId: 'my-staging' })`],
  ])(
    'code that waits for the error of a missing app: %s throws, and the project written there is checked',
    async (_, get, init) => {
      const { outcome, requests } = await run(`const appModule = require('firebase-admin/app')
let app
try { app = ${get} } catch { app = ${init} }
await app.firestore().doc('a/b').delete()
`)

      expect(outcome).toEqual({ ok: false, error: { kind: 'unavailable', name: "projectId 'my-staging'", line: 3 } })
      expect(requests).toEqual([])
    },
  )

  it('code that opens several projects runs when every written project is this one, and unrelated environment variables do not count', async () => {
    const { outcome } = await run(`const limit = process.env.NODE_ENV === 'production' ? 1 : 2
const one = new Firestore({ projectId: 'firexport-test', keyFilename: './a.json' })
const two = new Firestore({ projectId: 'firexport-test' })
await one.collection('a').get()
await two.collection('a').get()
`)

    expect(outcome).toMatchObject({ ok: true })
  })

  it('a script with a single key runs as is', async () => {
    const key = `cert({ projectId: process.env.ID, clientEmail: process.env.EMAIL, privateKey: process.env.KEY?.replace(/\\\\n/g, '\\n') })`
    const modules = `const { initializeApp, getApps, getApp, cert, applicationDefault } = require('firebase-admin/app')`

    for (const code of [
      `${modules}\nconst app = getApps().find((it) => it.name === 'admin') || initializeApp({ credential: ${key} }, 'admin')\nawait getFirestore(app).collection('a').get()`,
      `${modules}\nconst NAME = 'admin'\nconst app = initializeApp({ credential: cert(require('./b.json')) }, NAME)\nawait app.firestore().collection('a').get()`,
      `${modules}\nconst app = initializeApp({ credential: applicationDefault(), projectId: process.env.ID }, 'admin')\nawait getFirestore(app, 'second').collection('a').get()`,
      `${modules}\nconst app = getApps().length ? getApp() : initializeApp({ credential: ${key} })\nawait getFirestore(app).collection('a').get()`,
      `const one = new Firestore({ projectId: process.env.ID })\nconst two = new Firestore({ projectId: process.env.ID, databaseId: 'second' })\nawait one.collection('a').get()\nawait two.collection('a').get()`,
      `const store = new Firestore({ keyFilename: './b.json' })\nawait store.collection('a').get()`,
      `const store = new Firestore({ keyFilename: process.env.KEY })\nawait store.collection('a').get()`,
      `const store = process.env.K_SERVICE ? new Firestore() : new Firestore({ projectId: process.env.ID, keyFilename: './b.json' })\nawait store.collection('a').get()`,
      `${modules}\nconst app = initializeApp({ credential: applicationDefault(), projectId: process.env.ID }, \`app-\${Date.now()}\`)\nawait getFirestore(app).collection('a').get()`,
      `${modules}\nconst key = cert(require('./b.json'))\ninitializeApp({ credential: key })\nconst second = initializeApp({ credential: key }, 'second')\nawait getFirestore().collection('a').get()\nawait getFirestore(second).collection('a').get()`,
      `admin.initializeApp({ credential: admin.credential.cert(require('./b.json')) })\nawait db.collection('a').get()`,
      `admin.initializeApp({ credential: admin.credential.cert('./b.json') })\nawait admin.firestore().collection('a').get()`,
      `${modules}\nconst open = (name) => getFirestore(initializeApp({ credential: ${key} }, name))\nawait open('a').collection('a').get()\nawait open('b').collection('a').get()`,
      `const open = (databaseId) => new Firestore({ credentials: { client_email: process.env.EMAIL }, databaseId })\nawait open('a').collection('a').get()\nawait open('b').collection('a').get()`,
      `const key = require('./b.json')\nconst store = new Firestore({ projectId: key.project_id, credentials: key })\nawait store.collection('a').get()`,
      // An empty environment variable put into a string becomes the text 'undefined'.
      `const env = (name) => \`\${process.env[name]}\`\nadmin.initializeApp({ credential: admin.credential.cert({ projectId: env('ID'), clientEmail: env('EMAIL'), privateKey: env('KEY') }) })\nawait admin.firestore().collection('a').get()`,
      `const id = String(process.env.ID)\nconst store = new Firestore({ projectId: id, credentials: { client_email: \`sa@\${id}.iam.gserviceaccount.com\` } })\nawait store.collection('a').get()`,
    ]) {
      expect((await run(code)).outcome, code).toMatchObject({ ok: true })
    }
  })

  it.each([
    ['databaseURL', 'https://staging-1.firebaseio.com'],
    ['databaseURL', 'https://staging-1-default-rtdb.firebaseio.com/'],
    ['databaseURL', 'https://staging-1-default-rtdb.asia-southeast1.firebasedatabase.app'],
    ['databaseURL', 'staging-1.firebaseio.com'],
    ['storageBucket', 'staging-1.appspot.com'],
    ['storageBucket', 'gs://staging-1.appspot.com'],
    ['storageBucket', 'staging-1.firebasestorage.app'],
  ])('stops when %s (%s) names another project even though the key cannot be read', async (option, value) => {
    const { outcome, requests } = await run(`
admin.initializeApp({ credential: admin.credential.cert(require('./key.json')), ${option}: '${value}' })
await admin.firestore().doc('a/b').set({})
`)

    expect(outcome).toEqual({ ok: false, error: { kind: 'unavailable', name: `${option} '${value}'`, line: 2 } })
    expect(requests).toEqual([])
  })

  it("does not block addresses of this project, unfilled placeholders or the user's own buckets", async () => {
    for (const options of [
      `databaseURL: 'https://firexport-test-default-rtdb.firebaseio.com', storageBucket: 'firexport-test.appspot.com'`,
      `databaseURL: 'https://<DATABASE_NAME>.firebaseio.com'`,
      `databaseURL: 'https://your-project-id.firebaseio.com'`,
      'databaseURL: `https://${process.env.ID}-default-rtdb.firebaseio.com`, storageBucket: `${process.env.ID}.appspot.com`',
      `storageBucket: 'my-files'`,
      `projectId: 'firexport-test', databaseURL: 'https://shared-rtdb.firebaseio.com'`,
    ]) {
      const { outcome } = await run(
        `admin.initializeApp({ ${options} })\nawait admin.firestore().collection('a').get()`,
      )

      expect(outcome, options).toMatchObject({ ok: true })
    }
  })
})

describe('apps and clients', () => {
  it('goes to the named database whichever way the name is given', async () => {
    const { outcome, requests } = await run(`
const { initializeFirestore } = require('firebase-admin/firestore')
const app = admin.initializeApp()
for (const store of [
  initializeFirestore(app, {}, 'second'),
  initializeFirestore(app, { databaseId: 'second' }),
  initializeFirestore(app, undefined, 'second'),
  getFirestore('second'),
  getFirestore(app, 'second'),
  app.firestore('second'),
  new Firestore({ databaseId: 'second' }),
  new Firestore({ databaseId: 'second', useBigInt: true }),
]) await store.doc('a/b').set({ a: 1 })
`)

    expect(outcome.ok).toBe(true)
    expect(sentTo(requests)).toEqual(Array(8).fill('second:commit'))
  })

  it('does not hand out a client moved by db.settings under its original name', async () => {
    expect(
      await returnOf(`
db.settings({ databaseId: 'second' })
return [db.databaseId, getFirestore().databaseId, getFirestore('(default)').databaseId]
`),
    ).toEqual(['second', 'second', '(default)'])
  })

  it('every new Firestore() call is its own client, and moving or closing one leaves the others alone', async () => {
    const { outcome, requests } = await run(`
const [moved, closed, kept] = [new Firestore(), new Firestore(), new Firestore()]
moved.settings({ databaseId: 'second' })
await closed.collection('a').get()
await closed.terminate()
for (const store of [moved, kept, db]) await store.doc('a/b').set({})
`)

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests).filter((sent) => sent.endsWith(':commit'))).toEqual([
      'second:commit',
      '(default):commit',
      '(default):commit',
    ])
  })

  it('an app deleted and opened again is a new client, and the earlier one stays closed', async () => {
    const { outcome } = await run(`
for (let i = 0; i < 2; i++) {
  const app = admin.initializeApp()
  await app.firestore().collection('a').get()
  await app.firestore().terminate()
  await app.delete()
}
`)

    expect(outcome).toMatchObject({ ok: true })
  })

  it('a class that extends Firestore has its own methods', async () => {
    expect(
      await returnOf(`
class Repo extends Firestore { users() { return this.collection('users').path } }
const repo = new Repo()
return [repo.users(), repo instanceof Repo, repo instanceof Firestore]
`),
    ).toEqual(['users', true, true])
  })

  it('throws when given something that is not a name instead of going to the default database', async () => {
    for (const call of [`getFirestore({ databaseId: 'second' })`, `getFirestore(admin.app(), { databaseId: 'x' })`]) {
      expect((await run(call)).outcome, call).toMatchObject({ ok: false, error: { kind: 'exception', line: 1 } })
    }
  })

  it('ignoreUndefinedProperties and useBigInt also work in new Firestore and initializeFirestore', async () => {
    const answer: JsQueryAnswer = (request, parsed) =>
      parsed.rpc === 'batchGet'
        ? json([
            {
              found: {
                name: `${ROOT}/a/b`,
                fields: { n: { integerValue: '9007199254740993' } },
                createTime: NOW,
                updateTime: NOW,
              },
              readTime: NOW,
            },
          ])
        : ok(request, parsed)
    const { outcome, requests } = await run(
      `
const { initializeFirestore } = require('firebase-admin/firestore')
const settings = { ignoreUndefinedProperties: true, useBigInt: true }
const out = []
const check = async (store) => {
  await store.doc('a/b').set({ a: 1, b: undefined })
  out.push(String((await store.doc('a/b').get()).get('n')))
  return store
}
const own = await check(new Firestore(settings))
const app = admin.initializeApp()
const shared = await check(initializeFirestore(app, settings))
await check(initializeFirestore(app, settings))
return [...out, own === db, shared === db]
`,
      answer,
    )

    expect(outcome).toEqual({ ok: true, value: [...Array(3).fill('9007199254740993'), false, true] })
    expect(JSON.parse(requests[0]?.body ?? '').writes[0].update.fields).toEqual({ a: { integerValue: '1' } })
  })

  it('auth and transport settings do not change', async () => {
    const { outcome, requests } = await run(`
db.settings({ preferRest: false, auth: null, credentials: { private_key: 'x' }, customHeaders: { authorization: 'x' } })
await db.doc('a/b').set({ a: 1 })
`)

    expect(outcome.ok).toBe(true)
    expect(requests).toHaveLength(1)
    expect(Object.keys(requests[0]?.headers ?? {})).not.toContain('authorization')
  })

  it('app.delete() and deleteApp() on the last line of a script pass quietly', async () => {
    expect(
      await returnOf(`
admin.initializeApp()
await admin.app().delete()
const app = admin.initializeApp({ storageBucket: 'b' }, 'one')
const before = [admin.app('one') === app, app.options.storageBucket, admin.apps.length]
await app.delete()
await require('firebase-admin/app').deleteApp(admin.initializeApp())
return [...before, admin.apps.length]
`),
    ).toEqual([true, 'b', 1, 0])
  })

  it('import.meta and createRequire of ES modules', async () => {
    expect(
      await returnOf(`
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
const require = createRequire(import.meta.url)
const { initializeApp } = require('firebase-admin/app')
const __filename = fileURLToPath(import.meta.url)
return [
  import.meta.url === pathToFileURL(process.argv[1]).href,
  import.meta.url === \`file://\${process.argv[1]}\`,
  process.argv[1] === __filename,
  path.dirname(__filename),
  typeof initializeApp,
]
`),
    ).toEqual([true, true, true, '/', 'function'])
  })

  it('the name of an app that was never opened gives app/no-app', async () => {
    expect((await run(`admin.app('nope')`)).outcome).toMatchObject({
      ok: false,
      error: { kind: 'exception', code: 'app/no-app', line: 1 },
    })
  })

  it('`new (require("@google-cloud/firestore"))()` in old code: the module itself is the class', async () => {
    expect(
      await returnOf(`
const Store = require('@google-cloud/firestore')
const store = new Store()
return [store.databaseId === db.databaseId, store instanceof Store, Store.default === Store, Store.FieldValue === FieldValue, Store === Firestore]
`),
    ).toEqual([true, true, true, true, true])
  })
})

describe('names and modules', () => {
  it('CORE_NAMES and the pipeline functions all have a value', async () => {
    const names = [...CORE_NAMES, ...pipelineNames()]

    expect(
      await returnOf(`return [${names.map((name) => `['${name}', typeof ${name}]`).join(', ')}]
  .filter(([, type]) => type === 'undefined').map(([name]) => name)`),
    ).toEqual([])
  })

  it('writes bytes from a Buffer', async () => {
    const { requests } = await run(`await db.doc('a/b').set({ v: Buffer.from('hi') })`)

    expect(JSON.parse(requests[0]?.body ?? '').writes[0].update.fields).toEqual({ v: { bytesValue: 'aGk=' } })
  })

  it('a delete loop that continues through setImmediate runs to the end, even when it is not awaited', async () => {
    const { logs } = await run(`
let left = 3
const step = (name) => { console.log(name, left); if (--left > 0) setImmediate(step, 'next') }
setImmediate(step, 'first')
clearImmediate(setImmediate(() => console.log('never')))
`)

    expect(logs.map(({ text }) => text)).toEqual(['first 3', 'next 2', 'next 1'])
  })

  it('CommonJS names: `if (require.main === module)` is true', async () => {
    expect(
      await returnOf(`
exports.main = () => 1
return [require.main === module, module.exports === exports, global === globalThis, __dirname, __filename]
`),
    ).toEqual([true, true, true, '/', '/script.js'])
  })

  it('the common parts of process: events are ignored and stdout is the log', async () => {
    const { outcome, logs } = await run(`
process.on('unhandledRejection', () => {}).once('exit', () => {})
process.env.DEBUG = '1'
process.stdout.write('50% done\\n')
process.stderr.write(Buffer.from('careful'))
return [process.env.DEBUG, process.argv.slice(2), process.cwd(), typeof process.hrtime.bigint(), process.uptime() > 0,
  typeof process.memoryUsage().heapUsed, Number(process.version.slice(1).split('.')[0]) >= 20]
`)

    expect(outcome).toEqual({ ok: true, value: ['1', [], '/', 'bigint', true, 'number', true] })
    expect(logs.map(({ level, text }) => `${level} ${text}`)).toEqual(['log 50% done', 'error careful'])
  })

  it.each([
    ['buffer', `m.Buffer === Buffer`],
    ['util', `m.isDeepStrictEqual({ a: [new Date(1)] }, { a: [new Date(1)] }) && m.inspect({ a: 1 }) === '{ a: 1 }'`],
    ['crypto', `/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(m.randomUUID())`],
    ['events', `new m.EventEmitter() instanceof m`],
    ['path', `m.join(__dirname, 'a', '../b.json') === '/b.json' && m.extname('a/b.json') === '.json'`],
    ['assert', `(m.deepStrictEqual({ a: 1 }, { a: 1 }), m.throws(() => m.strictEqual(1, 2), /1 !== 2/), true)`],
    ['url', `new m.URL('https://a.dev/b').pathname === '/b'`],
    ['stream', `typeof m.Transform === 'function' && typeof m.pipeline === 'function'`],
    ['timers', `m.setTimeout === setTimeout`],
    ['timers/promises', `(await m.setTimeout(1, 'v')) === 'v'`],
    ['perf_hooks', `m.performance.now() > 0`],
    ['process', `m === process`],
    ['os', `m.cpus().length > 0 && m.EOL === '\\n'`],
  ])('require(%j) is the same with the node: prefix', async (name, check) => {
    expect(await returnOf(`const m = require('${name}')\nreturn require('node:${name}') === m && (${check})`)).toBe(
      true,
    )
  })

  it('the newer functions that read the command line and env files find nothing', async () => {
    expect(
      await returnOf(`
const { parseArgs, styleText } = require('node:util')
process.loadEnvFile('.env')
const { values, positionals } = parseArgs({
  options: { limit: { type: 'string', default: '10' }, 'dry-run': { type: 'boolean' } },
  allowPositionals: true,
})
return [values.limit, values['dry-run'] ?? null, positionals, styleText('red', 'a')]
`),
    ).toEqual(['10', null, [], 'a'])
  })

  it('util.promisify(setTimeout) is sleep', async () => {
    expect(
      await returnOf(`
const sleep = require('util').promisify(setTimeout)
const started = Date.now()
await sleep(50)
return Date.now() - started >= 45
`),
    ).toBe(true)
  })

  it('(await import("firebase-admin")).default is firebase-admin', async () => {
    expect(
      await returnOf(`
const admin = (await import('firebase-admin')).default
const { getFirestore } = await import('firebase-admin/firestore')
return [typeof admin.firestore, getFirestore() === db, admin.default === admin]
`),
    ).toEqual(['function', true, true])
  })

  it("Timestamp.fromDate with something that is not a date gives the SDK's message, not a name minified by the bundle", async () => {
    expect((await run(`Timestamp.fromDate('2026-01-01')`)).outcome).toMatchObject({
      ok: false,
      error: { message: 'Value for argument "date" is not a valid Date.', line: 1 },
    })
  })

  it('runs without modules and services that are not used, as in a whole initialization file pasted in', async () => {
    const { outcome, requests } = await run(`import dotenv from 'dotenv'
import admin from 'firebase-admin'
import { getAuth } from 'firebase-admin/auth'
import express from 'express'
dotenv.config({ path: '.env' })
admin.initializeApp()
export const adminAuth = getAuth()
export const bucket = admin.storage().bucket('a')
export const adminDb = admin.firestore()
await adminDb.collection('a').get()
`)

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests)).toEqual(['(default):runQuery'])
  })

  it('a service taken from an app may also be missing while unused, and using it is an error that names it', async () => {
    const open = `const app = admin.initializeApp()\nconst auth = app.auth()\n`

    expect(
      (await run(`${open}await app.firestore().collection('a').get()\nmodule.exports = { auth }`)).outcome,
    ).toMatchObject({
      ok: true,
    })
    expect(await run(`${open}await app.firestore().doc('a/b').delete()\nawait auth.deleteUser('b')`)).toMatchObject({
      outcome: { ok: false, error: { kind: 'unavailable', name: 'admin.auth()', line: 2 } },
      requests: [],
    })
  })

  it('dotenv passes as if there were no file, and stops when a loaded value is taken out', async () => {
    for (const load of [
      `const result = require('dotenv').config()\nif (result.error) throw result.error`,
      `const { error } = require('dotenv').config({ path: '.env' })\nif (error) process.exit(1)`,
      `import dotenv from 'dotenv'\nfor (const path of ['.env.local', '.env']) dotenv.config({ path })`,
      `import { config } from 'dotenv'\nconst load = () => config()\nload()`,
    ]) {
      expect((await run(`${load}\nawait db.collection('a').get()`)).outcome, load).toMatchObject({ ok: true })
    }

    for (const read of [`dotenv.config({ path: '.env.prod' }).parsed`, `dotenv.parse('A=1')`]) {
      expect((await run(`const dotenv = require('dotenv')\nconst { A } = ${read}`)).outcome, read).toMatchObject({
        ok: false,
        error: { kind: 'unavailable', name: "require('dotenv')", line: 2 },
      })
    }
  })

  it('calling admin.firestore() on every line does not slow the script down', async () => {
    const took = await returnOf(`admin.initializeApp({ credential: admin.credential.cert('./key.json') })
const started = performance.now()
for (let i = 0; i < 30_000; i++) admin.firestore()
return performance.now() - started`)

    expect(took).toBeLessThan(1000)
  })

  it('uses the client put into global.db as db', async () => {
    const { requests } = await run(`global.db = getFirestore('second')\nawait db.collection('a').get()`)

    expect(sentTo(requests)).toEqual(['second:runQuery'])
  })

  it.each([
    ['opens only when there is none', `if (!global.db) global.db = new Firestore({ databaseId: 'second' })`, 'db'],
    ['opens with ??=', `globalThis.db ??= new Firestore({ databaseId: 'second' })`, 'globalThis.db'],
    ['puts the db of the console there', `global.db = db`, 'global.db'],
  ])('global.db starts empty as in Node and becomes what was put in: %s', async (_, first, name) => {
    const { outcome, requests } = await run(`${first}\nawait ${name}.collection('a').get()`)

    expect(outcome).toMatchObject({ ok: true })
    expect(sentTo(requests)).toEqual([first.includes('second') ? 'second:runQuery' : '(default):runQuery'])
  })

  it('throws when a service that seemed unused is really called, because passing quietly would look like work done', async () => {
    const { outcome, requests } = await run(`exports.auth = admin.auth()
const name = ['au', 'th'].join('')
await module['exports'][name].deleteUser('a')
await db.doc('a/b').delete()
`)

    expect(outcome).toMatchObject({ ok: false, error: { kind: 'unavailable', name: 'admin.auth()' } })
    expect(requests).toEqual([])
  })

  it('runs even when an unused service is logged', async () => {
    const { outcome } = await run(`class App { auth = admin.auth() }\nconsole.log(new App())\nreturn 1`)

    expect(outcome).toEqual({ ok: true, value: 1 })
  })

  it("does not skip a file of the user's own whose whole job is to be loaded", async () => {
    for (const code of [`require('./backup-users')`, `import './backup-users'`]) {
      expect((await run(`${code}\nawait db.doc('a/b').delete()`)).outcome).toEqual({
        ok: false,
        error: { kind: 'unavailable', name: "require('./backup-users')", line: 1 },
      })
    }
  })

  it('a missing module and a missing function are errors that name it', async () => {
    for (const [code, name] of [
      [`require('node:child_process').exec('ls')`, "require('node:child_process')"],
      [`require('toString').call()`, "require('toString')"],
      [`require('crypto').createHash('sha256')`, 'crypto.createHash'],
      [`await admin.auth().listUsers()`, 'admin.auth()'],
    ]) {
      expect((await run(code ?? '')).outcome).toEqual({ ok: false, error: { kind: 'unavailable', name, line: 1 } })
    }
  })
})

describe('the patched SDK', () => {
  it('a failed write does not end the run with BulkWriter.onWriteError(() => false)', async () => {
    const exists: JsQueryAnswer = (_, parsed) =>
      json({
        writeResults: writesOf(parsed).map(() => ({})),
        status: writesOf(parsed).map((_item, index) => (index === 1 ? { code: 6, message: 'no' } : {})),
      })
    const code = (handler: string) => `
const writer = db.bulkWriter()
${handler}
const writes = [0, 1, 2].map((i) => writer.create(db.doc('a/d' + i), { i }))
await writer.close()
await new Promise((wake) => setTimeout(wake, 30))
return writes.length
`

    expect((await run(code('writer.onWriteError(() => false)'), exists)).outcome).toEqual({ ok: true, value: 3 })
    expect((await run(code(''), exists)).outcome).toMatchObject({ ok: false, error: { code: 'ALREADY_EXISTS' } })
    // Code that awaits the write still gets that error.
    expect(
      await returnOf(
        `
const writer = db.bulkWriter()
writer.onWriteError(() => false)
const writes = [0, 1].map((i) => writer.create(db.doc('a/d' + i), { i }))
await writer.close()
return writes[1].catch((error) => error.code)
`,
        exists,
      ),
    ).toBe(6)
  })

  it('an error thrown by the handler or by onWriteResult ends the run even when there is a handler', async () => {
    const failing: JsQueryAnswer = (_, parsed) =>
      json({
        writeResults: writesOf(parsed).map(() => ({ updateTime: NOW })),
        status: writesOf(parsed).map((_item, index) => (index === 0 ? { code: 6, message: 'no' } : {})),
      })
    const code = (handlers: string) =>
      `const writer = db.bulkWriter()\n${handlers}\nfor (const id of ['a', 'b']) writer.create(db.doc('a/' + id), {})\nawait writer.close()`

    expect(
      (await run(code(`writer.onWriteError((error) => { failed.push(error); return false })`), failing)).outcome,
    ).toMatchObject({ ok: false, error: { name: 'ReferenceError', line: 2 } })
    expect(
      (await run(code(`writer.onWriteError(() => false); writer.onWriteResult(() => { counter += 1 })`), failing))
        .outcome,
    ).toMatchObject({ ok: false, error: { name: 'ReferenceError', line: 2 } })
  })

  it.each([
    ['without a handler', '', 510],
    ['even with a handler', 'writer.onWriteError(() => false)', 510],
    ['even for the last write', '', 519],
  ])('an invalid value in a queued write is the error of that write: %s', async (_, handler, bad) => {
    let sent = 0
    const { outcome } = await run(
      `
const writer = db.bulkWriter()
${handler}
const failed = []
for (let i = 0; i < 520; i++) {
  writer.set(db.doc('a/' + i), { i: i === ${bad} ? undefined : i }).catch((error) => failed.push([i, error.message]))
}
await writer.close()
return failed
`,
      (request, parsed) => {
        sent += writesOf(parsed).length

        return ok(request, parsed)
      },
    )

    expect(outcome).toEqual({ ok: true, value: [[bad, expect.stringContaining('Cannot use "undefined"')]] })
    expect(sent).toBe(519)
  })

  it('close() finishes even when an invalid value is caught on the spot', async () => {
    const { outcome, requests } = await run(`
const writer = db.bulkWriter()
try { writer.set(db.doc('a/bad'), { a: undefined }) } catch {}
writer.set(db.doc('a/b'), { a: 1 })
await writer.close()
return 'closed'
`)

    expect(outcome).toEqual({ ok: true, value: 'closed' })
    expect(sentTo(requests)).toEqual(['(default):batchWrite'])
  })

  it('also resends a write that failed once in a batch that was answered late', async () => {
    let isFirst = true
    const { outcome, requests } = await run(
      `
const writer = db.bulkWriter()
for (let i = 0; i < 25; i++) writer.set(db.doc('a/' + i), { i })
await writer.close()
return 'closed'
`,
      async (request, parsed) => {
        if (writesOf(parsed).length !== 20 || !isFirst) {
          return ok(request, parsed)
        }

        isFirst = false
        await new Promise((wake) => setTimeout(wake, 100))

        return json({
          writeResults: writesOf(parsed).map(() => ({ updateTime: NOW })),
          status: writesOf(parsed).map((_item, index) => (index === 3 ? { code: 14, message: 'later' } : {})),
        })
      },
    )

    expect(outcome).toEqual({ ok: true, value: 'closed' })
    expect(requests.map(({ body }) => JSON.parse(body ?? '').writes.length).sort((a, b) => b - a)).toEqual([20, 5, 1])
  })

  it('errors from Google have the shape of the gRPC path: `5 NOT_FOUND: …`, with `details` as text. The one line on the screen has no leading status', async () => {
    const missing: JsQueryAnswer = () => googleError(404, 'NOT_FOUND', 'No document to update: a/b')

    expect(
      await returnOf(
        `return db.doc('a/b').update({ a: 1 }).catch((error) => [error.code, error.message, error.details])`,
        missing,
      ),
    ).toEqual([5, '5 NOT_FOUND: No document to update: a/b', 'No document to update: a/b'])
    expect((await run(`await db.doc('a/b').update({ a: 1 })`, missing)).outcome).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'No document to update: a/b' },
    })
  })

  it('bytes that view only part of a buffer are written and compared as that part only', async () => {
    const { outcome, requests } = await run(`
const part = new Uint8Array([10, 20, 30, 40, 50]).subarray(1, 3)
await db.doc('a/b').set({ part })
await db.collection('a').where('part', '==', part).get()
`)

    expect(outcome.ok).toBe(true)
    expect(JSON.parse(requests[0]?.body ?? '').writes[0].update.fields.part).toEqual({ bytesValue: 'FB4=' })
    expect(requests[1]?.body).toContain('"bytesValue":"FB4="')
  })

  describe('listDocuments', () => {
    const name = (id: string) => ({ name: `${ROOT}/a/${id}` })
    const list = (...pages: object[]): JsQueryAnswer => {
      let page = 0

      return (_, parsed) =>
        parsed.rpc === null
          ? json(pages[page++] ?? {})
          : json(
              (parsed.json as any).structuredQuery.where.compositeFilter.filters.some(({ fieldFilter }: any) =>
                fieldFilter.value.referenceValue.endsWith('\u0001'),
              )
                ? ['a1', 'b1', 'b1/x/y', 'c1'].map((id) => ({
                    document: { ...name(id), createTime: NOW, updateTime: NOW },
                    readTime: NOW,
                  }))
                : [{ readTime: NOW }],
            )
    }

    it('keeps reading pages when they come in name order', async () => {
      const { outcome, requests } = await run(
        `return (await db.collection('a').listDocuments()).map((ref) => ref.path)`,
        list({ documents: [name('a1'), name('b1')], nextPageToken: 'n' }, { documents: [name('c1')] }),
      )

      expect(outcome).toEqual({ ok: true, value: ['a/a1', 'a/b1', 'a/c1'] })
      expect(requests.map(({ url }) => new URL(url).searchParams.get('pageToken'))).toEqual([null, 'n'])
    })

    // Enterprise returns documents in stored order, yet starts the next page after the last name.
    it('collects with queries when the order is not by name and there is a next page, and a subdocument stands for its parent', async () => {
      const { outcome, requests } = await run(
        `return (await db.collection('a').listDocuments()).map((ref) => ref.path)`,
        list({ documents: [name('c1'), name('a1')], nextPageToken: 'n' }),
      )

      expect(outcome).toEqual({ ok: true, value: ['a/a1', 'a/b1', 'a/c1'] })
      expect(requests[0]?.url).toContain('/documents/a?')
    })

    it('when collecting with queries, the ranges join without gaps, and it reads in large steps if there are few subdocuments', async () => {
      const ids = Array.from({ length: 900 }, (_, index) => `d${String((index * 7) % 900).padStart(3, '0')}`)
      // Paths are compared segment by segment: `a/d1/s/1` comes before `a/d1\0`.
      const inOrder = (path: string) =>
        path.replace(/[\s\S]/g, (char) => (char === '/' ? '\0' : String.fromCharCode(char.charCodeAt(0) + 1)))
      // 24 subdocuments per document, arriving interleaved in name order.
      const rows = [...ids].sort().flatMap((id) => [id, ...Array.from({ length: 24 }, (_, at) => `${id}/s/${at + 10}`)])
      const { outcome, requests } = await run(
        `return (await db.collection('a').listDocuments()).map((ref) => ref.id)`,
        (_, parsed) => {
          const { where, limit } = (parsed.json as any)?.structuredQuery ?? {}

          if (where === undefined) {
            return json({ documents: ids.slice(0, 300).map(name), nextPageToken: 'n' })
          }

          // In the order `>=`, then `<`.
          const [from, to] = where.compositeFilter.filters.map(({ fieldFilter }: any) =>
            fieldFilter.value.referenceValue.slice(`${ROOT}/`.length),
          )
          const found = rows
            .filter((row) => inOrder(`a/${row}`) >= inOrder(from) && inOrder(`a/${row}`) < inOrder(to))
            .slice(0, limit.value ?? limit)

          const time = '2026-01-01T00:00:00Z'

          return json(
            found.length === 0
              ? [{ readTime: time }]
              : found.map((row) => ({
                  document: { ...name(row), createTime: time, updateTime: time },
                  readTime: time,
                })),
          )
        },
      )

      expect(outcome).toEqual({ ok: true, value: [...ids].sort() })
      // One at a time would take 900 requests.
      expect(requests.length).toBeLessThan(60)
    })
  })

  it('a BulkWriter or pipeline that mixes in something from another database throws instead of writing to the same path here', async () => {
    for (const line of [
      `await db.recursiveDelete(other.collection('a'), db.bulkWriter())`,
      `await db.pipeline().collection('a').insert({ collection: other.collection('a') }).execute()`,
      `await db.pipeline().collection('a').upsert({ collection: other.collection('a') }).execute()`,
      `await db.pipeline().collection('a').union(other.pipeline().collection('a')).execute()`,
    ]) {
      const { outcome, requests } = await run(`const other = getFirestore('second')\n${line}`)

      expect(outcome, line).toMatchObject({ ok: false, error: { message: expect.stringMatching(/does not match/) } })
      expect(requests, line).toEqual([])
    }
  })

  it('a subcollection pipeline does not know its database, so it may be combined with another pipeline', async () => {
    const { outcome } = await run(`
const { subcollection } = require('firebase-admin/firestore/pipelines')
const all = db.pipeline().collection('a')
await all.addFields(subcollection('s').union(db.pipeline().collection('b')).toArrayExpression().as('s')).execute()
`)

    expect(outcome).toMatchObject({ ok: true })
  })

  it('recursiveDelete(collection) scans numeric IDs and string IDs in separate ranges without missing any', async () => {
    const ranges: unknown[] = []
    const { outcome } = await run(`await db.recursiveDelete(db.doc('a/b').collection('c'))`, (request, parsed) => {
      const filters = (parsed.json as any)?.structuredQuery?.where?.compositeFilter?.filters

      if (filters) {
        ranges.push(
          filters.map(({ fieldFilter }: any) => fieldFilter.value.referenceValue.slice(`${ROOT}/a/b/`.length)),
        )
      }

      return ok(request, parsed)
    })

    // INFO: Enterprise compares `__id-…__` as text. If only that is used as the start, IDs that begin with `0`–`9`,
    // `A`–`Z` or `-` are left behind (measured 2026-12-17).
    expect(outcome.ok).toBe(true)
    expect(ranges).toEqual([
      ['c/__id-9223372036854775808__', 'c/\u0001'],
      ['c/\u0001', 'c\0/__id-9223372036854775808__'],
    ])
  })

  it('recursiveDelete deletes in the database of the reference it was given', async () => {
    const { outcome, requests } = await run(`await db.recursiveDelete(getFirestore('second').doc('a/b'))`)

    expect(outcome.ok).toBe(true)
    expect(new Set(sentTo(requests).map((sent) => sent.split(':')[0]))).toEqual(new Set(['second']))
  })

  it('recursiveDelete also gives the reason when it could not delete everything', async () => {
    const { outcome } = await run(`await db.recursiveDelete(db.doc('a/b'))`, (request, parsed) =>
      parsed.rpc === 'batchWrite'
        ? json({
            writeResults: writesOf(parsed).map(() => ({})),
            status: writesOf(parsed).map(() => ({ code: 7, message: 'Missing or insufficient permissions.' })),
          })
        : ok(request, parsed),
    )

    expect(outcome).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/1 .*failed.*Missing or insufficient permissions\./s), line: 1 },
    })
  })

  it('failures of a transaction and a BulkWriter also have a line in the editor', async () => {
    const denied: JsQueryAnswer = () => googleError(403, 'PERMISSION_DENIED', 'no')

    expect((await run(`\nawait db.runTransaction(async (tx) => tx.get(db.doc('a/b')))`, denied)).outcome).toMatchObject(
      {
        ok: false,
        error: { code: 'PERMISSION_DENIED', line: 2 },
      },
    )
    expect(
      (await run(`const writer = db.bulkWriter()\nwriter.set(db.doc('a/b'), {})\nawait writer.close()`, denied))
        .outcome,
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', line: 2 } })
  })

  it('the catch of a failed write has finished by the time flush() finishes', async () => {
    const failing: JsQueryAnswer = (_, parsed) =>
      json({
        writeResults: writesOf(parsed).map(() => ({})),
        status: writesOf(parsed).map(() => ({ code: 5, message: 'no' })),
      })

    expect(
      await returnOf(
        `
let failed = 0
const writer = db.bulkWriter()
for (const id of ['a', 'b']) writer.set(db.doc('a/' + id), {}).catch(() => { failed++ })
await writer.flush()
return failed
`,
        failing,
      ),
    ).toBe(2)
  })

  it('also reads below a document ID that contains a line break', async () => {
    const { outcome, requests } = await run(`
const doc = db.doc('a/x\\ny')
await doc.collection('c').get()
await doc.listCollections()
`)

    expect(outcome.ok).toBe(true)
    expect(requests.map(({ url }) => new URL(url).pathname.split('/documents/')[1])).toEqual([
      'a/x%0Ay:runQuery',
      'a/x%0Ay:listCollectionIds',
    ])
  })

  it('a request whose URL cannot be built throws that reason right away', async () => {
    const started = Date.now()
    const { outcome, requests } = await run(`await db.doc('a/..').collection('c').get()`)

    expect(outcome).toMatchObject({
      ok: false,
      error: { kind: 'exception', message: expect.stringContaining('..'), code: 'INVALID_ARGUMENT', line: 1 },
    })
    expect(requests).toEqual([])
    expect(Date.now() - started).toBeLessThan(5_000)
  })
})

describe('pipelines', () => {
  const UPDATE = `db.pipeline().collection('c').update(add(field('a'), 1).as('a'))`
  const pipelineAnswer =
    (...elements: unknown[]): JsQueryAnswer =>
    () =>
      json(elements)

  it.each([
    [
      'a 2xx that cannot be decoded',
      pipelineAnswer({ results: [], explainStats: { data: { '@type': 'type.googleapis.com/x.Y' } } }),
    ],
    ['network failure', () => NETWORK_ERROR],
    ['503', () => googleError(503, 'UNAVAILABLE', 'try later')],
    ['500', () => googleError(500, 'INTERNAL', 'broken')],
  ] as [string, JsQueryAnswer][])('sends a writing pipeline only once: %s', async (_, answer) => {
    const raw = `db.pipeline().collection('c').rawStage('brand_new_write', [])`

    for (const call of [`${UPDATE}.execute()`, `${UPDATE}.stream().toArray()`, `${raw}.execute()`]) {
      const { outcome, requests } = await run(`await ${call}`, answer)

      expect(outcome.ok, call).toBe(false)
      expect(requests, call).toHaveLength(1)
    }
  })

  it('the same write called three times is sent three times', async () => {
    const { outcome, requests } = await run(
      `const p = ${UPDATE}\nawait Promise.all([p.execute(), p.execute(), p.execute()])`,
      pipelineAnswer({ results: [{ fields: { documents_modified: { integerValue: '1' } } }], executionTime: NOW }),
    )

    expect(outcome.ok).toBe(true)
    expect(requests).toHaveLength(3)
    expect(requests.flatMap(({ headers }) => Object.keys(headers)).filter((name) => name.startsWith('x-fx'))).toEqual(
      [],
    )
  })

  it('a reading pipeline is sent again when Google rejects it, but not once an answer has arrived', async () => {
    let calls = 0
    const flaky: JsQueryAnswer = () => {
      calls += 1

      return calls === 1
        ? googleError(503, 'UNAVAILABLE', 'try later')
        : json([{ results: [{ fields: { a: { integerValue: '1' } } }], executionTime: NOW }])
    }
    const read = `return (await db.pipeline().collection('c').execute()).results.length`

    expect(await returnOf(read, flaky)).toBe(1)
    expect(calls).toBe(2)
    expect(
      (await run(read, pipelineAnswer({ results: [], explainStats: { data: { '@type': 'type.googleapis.com/x.Y' } } })))
        .requests,
    ).toHaveLength(1)
  })

  it('decodes explainStats, also in an answer without results (mode: explain)', async () => {
    const explainStats = {
      data: { '@type': 'type.googleapis.com/google.protobuf.StringValue', value: 'Tree:\n• Scan' },
    }
    const code = `
const snapshot = await db.pipeline().collection('c').execute({ explainOptions: { mode: 'explain', outputFormat: 'text' } })
return [snapshot.explainStats.text, snapshot.results.length]
`

    for (const results of [[], [{ fields: { a: { integerValue: '1' } } }]]) {
      const { outcome, requests } = await run(code, pipelineAnswer({ results, explainStats, executionTime: NOW }))

      expect(outcome).toEqual({ ok: true, value: ['Tree:\n• Scan', results.length] })
      expect(requests).toHaveLength(1)
    }
  })

  it('result fields come in the order written in the code, or alphabetically when that is unknown, inside maps too', async () => {
    const value = (n: number) => ({ integerValue: String(n) })
    const answer = pipelineAnswer({
      results: [
        {
          fields: { n: value(1), b: value(2), z: value(3), a: { mapValue: { fields: { y: value(1), x: value(2) } } } },
        },
      ],
      executionTime: NOW,
    })
    const keysOf = (pipeline: string) =>
      returnOf(
        `
const keys = (result) => Object.keys(result.data()).join() + ' ' + Object.keys(result.data().a).join()
const pipeline = db.pipeline().collection('c')${pipeline}
const rows = [...(await pipeline.execute()).results, ...(await pipeline.stream().toArray())]
return rows.map(keys)
`,
        answer,
      )

    expect(await keysOf('')).toEqual(Array(2).fill('a,b,n,z x,y'))
    expect(await keysOf(`.select('z', 'b', 'a')`)).toEqual(Array(2).fill('z,b,a,n x,y'))
    expect(await keysOf(`.select('z').select('b', 'a.x').addFields(constant(1).as('n'))`)).toEqual(
      Array(2).fill('b,a,n,z x,y'),
    )
    expect(
      await keysOf(`.aggregate({ accumulators: [countAll().as('n'), countAll().as('a')], groups: ['z'] })`),
    ).toEqual(Array(2).fill('z,n,a,b x,y'))
  })

  it('a field name with spaces is also a column in the written order', async () => {
    const value: any = await returnOf(
      "return await db.pipeline().collection('c').select('b', field(new FieldPath('full name')), 'a').execute()",
      () =>
        json([
          {
            results: [
              { fields: { a: { stringValue: '1' }, b: { stringValue: '2' }, 'full name': { stringValue: '3' } } },
            ],
            executionTime: NOW,
          },
        ]),
    )

    expect(Object.keys(value.results[0])).toEqual(['b', 'full name', 'a'])
  })

  it('the pipeline module and execute(pipeline) of the Web SDK', async () => {
    const answer = pipelineAnswer({ results: [{ fields: { a: { integerValue: '1' } } }], executionTime: NOW })

    for (const name of ['@google-cloud/firestore/pipelines', 'firebase-admin/firestore/pipelines']) {
      expect(
        await returnOf(
          `
const { field: f, execute: run } = require('${name}')
const pipeline = db.pipeline().collection('c').where(f('a').equal(1))
return [(await run(pipeline)).results.length, (await execute({ pipeline, indexMode: 'recommended' })).results.length]
`,
          answer,
        ),
      ).toEqual([1, 1])
    }
  })
})
