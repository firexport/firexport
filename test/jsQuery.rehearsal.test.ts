import { beforeAll, describe, expect, it } from 'vitest'
import { shapeJsQueryCode } from '../entrypoints/app.content/firestore/jsQuery/codeShape'
import { json, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The rehearsal that runs the code first without requests (2026-12-17, scripts/jsquery/rehearsal.ts). Code that opens
// two projects must stop before the first request goes out, and code that opens only one must behave exactly as if it
// had run once.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const NOW = '2026-12-16T00:00:00.000000Z'

const ok: JsQueryAnswer = (_, parsed) => {
  const { writes = [] } = (parsed.json ?? {}) as { writes?: unknown[] }

  return parsed.rpc === 'commit'
    ? json({ writeResults: writes.map(() => ({ updateTime: NOW })), commitTime: NOW })
    : parsed.rpc === 'batchWrite'
      ? json({ writeResults: writes.map(() => ({ updateTime: NOW })), status: writes.map(() => ({})) })
      : json([{ readTime: NOW }])
}

const run = (code: string, answer: JsQueryAnswer = ok) => runJsQuery({ code, target: TARGET, answer })
const wipe = (name: string) => `await ${name}.recursiveDelete(${name}.collection('users'))`
/** `open('staging')`·`open('prod')`. */
const OPENS = "const open = (name) => new Firestore({ keyFilename: './' + name + '.json' })\n"
/** Deletes the single default app and opens it again. */
const reopensDefault = (staging: string, prod: string) =>
  `const open = (settings) => admin.initializeApp(settings)
const staging = open(${staging})
${wipe('staging.firestore()')}
await staging.delete()
open(${prod}).firestore()`
const wipesBoth = (first: string, second: string) =>
  `const staging = ${first}\n${wipe('staging')}\nconst prod = ${second}\n${wipe('prod')}`

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 120_000)

describe('code that opens a second account', () => {
  it.each([
    ['a function that opens by name', `${OPENS}${wipesBoth(`open('staging')`, `open('prod')`)}`],
    [
      'compiled #private',
      `const keys = new WeakMap()
class Client {
  constructor(key) { __set(this, keys, key) }
  open() { return new Firestore({ keyFilename: __get(this, keys) }) }
}
function __set(self, map, value) { map.set(self, value) }
function __get(self, map) { return map.get(self) }
${wipesBoth(`new Client('./staging.json').open()`, `new Client('./prod.json').open()`)}`,
    ],
    [
      'a compiled class',
      `var Project = (function () {
  function Project(keyFile) { this.keyFile = keyFile }
  Project.prototype.open = function () { return new Firestore({ keyFilename: this.keyFile }) }
  return Project
}())
${wipesBoth(`new Project('./staging.json').open()`, `new Project('./prod.json').open()`)}`,
    ],
  ])('%s → stops without requests', async (_, code) => {
    expect(await run(code)).toMatchObject({
      outcome: { ok: false, error: { kind: 'unavailable', name: expect.stringContaining('./prod.json') } },
      requests: [],
      logs: [],
    })
  })

  it("code that opens another project after deleting from the console's db also stops before deleting", async () => {
    const { outcome, requests } = await run(`${wipe('db')}
const prod = admin.initializeApp({ credential: admin.credential.cert(require('./prod.json')) }, 'prod').firestore()
for (const doc of (await prod.collection('users').get()).docs) await db.doc(doc.ref.path).set(doc.data())`)

    expect(outcome).toMatchObject({
      ok: false,
      error: { kind: 'unavailable', name: "require('./prod.json')", line: 2 },
    })
    expect(requests).toEqual([])
  })
})

describe('a second account that empty answers and empty environment variables do not reveal', () => {
  const STAGING = 'process.env.STAGING_PROJECT_ID'
  const PROD = 'process.env.PROD_PROJECT_ID'
  const cases: [string, string, string][] = [
    [
      'ends early when empty',
      `${OPENS}const staging = open('staging')
const old = await staging.collection('users').get()
if (old.empty) return 'No matching documents.'
${wipe('staging')}
const version = (await staging.doc('config/app').get()).data().version
const count = (await staging.collection('users').count().get()).data().count
if (count < 1) throw new Error('Run the backup first')
open('prod')`,
      './prod.json',
    ],
    [
      'opens after using fields',
      `${OPENS}const staging = open('staging')
const { docs } = await staging.collection('users').get()
for (const doc of docs) {
  const { name, tags, joinedAt, address: { city }, owner } = doc.data()
  await staging.collection(city.toLowerCase()).doc(name.trim()).set({ tags: tags.map((tag) => tag.id), joinedAt: joinedAt.toDate() })
  await doc.ref.update({ price: Math.round(doc.get('price') * 1.1), meta: JSON.parse(doc.get('meta')), owner: (await owner.get()).id })
}
if (docs[0].data().visits < 10) return
open('prod')`,
      './prod.json',
    ],
    [
      'opens after changing the parent of a collection group',
      `${OPENS}const staging = open('staging')
const [post] = (await staging.collectionGroup('posts').get()).docs
await post.ref.parent.parent.delete()
open('prod')`,
      './prod.json',
    ],
    [
      'opens after finding an unused ID',
      `${OPENS}const staging = open('staging')
if ((await staging.collection('users').get()).empty) return
let code
do { code = Math.random().toString(36) } while ((await staging.doc('codes/' + code).get()).exists)
await staging.doc('codes/' + code).set({})
open('prod')`,
      './prod.json',
    ],
    [
      'opens while looping over documents',
      `${OPENS}const staging = open('staging')
for (const ref of await staging.collection('users').listDocuments()) {
  await ref.delete()
  await open('prod').doc(ref.path).get()
}`,
      './prod.json',
    ],
    [
      'the time limit of the code does not fire before the writes',
      `${OPENS}const staging = open('staging')
const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))
const seed = async () => {
  for (let i = 0; i < 2500; i++) await staging.doc('users/' + i).set({ i })
  const writer = staging.bulkWriter()
  for (let i = 0; i < 1500; i++) writer.set(staging.doc('users/' + i), { i })
  await writer.close()
}
await Promise.race([seed(), timeout(600_000)])
open('prod')`,
      './prod.json',
    ],
    [
      'waits within an hour all pass',
      `${OPENS}const staging = open('staging')
${wipe('staging')}
const start = Date.now()
await new Promise((wake) => setTimeout(wake, 600_000))
if (Date.now() - start < 600_000 || new Date() - start < 600_000 || !(new Date(0) instanceof Date)) return
open('prod')`,
      './prod.json',
    ],
    [
      'a project written as an environment variable',
      wipesBoth(`new Firestore({ projectId: ${STAGING} })`, `new Firestore({ projectId: ${PROD} })`),
      PROD,
    ],
    [
      'a default app deleted and opened again',
      reopensDefault(`{ projectId: ${STAGING} }`, `{ projectId: ${PROD} }`),
      PROD,
    ],
    [
      'a key in an environment variable',
      reopensDefault(
        `{ credential: admin.credential.cert(JSON.parse(process.env.STAGING_KEY || '{}')) }`,
        `{ credential: admin.credential.cert(JSON.parse(process.env.PROD_KEY || '{}')) }`,
      ),
      'process.env.PROD_KEY',
    ],
    [
      'a refreshToken file',
      reopensDefault(
        `{ credential: admin.credential.refreshToken('./staging-token.json') }`,
        `{ credential: admin.credential.refreshToken('./prod-token.json') }`,
      ),
      './prod-token.json',
    ],
  ]

  it.each(cases)('%s → stops without requests', async (_, code, name) => {
    expect(await run(code)).toMatchObject({
      outcome: { ok: false, error: { kind: 'unavailable', name: expect.stringContaining(name) } },
      requests: [],
    })
  })

  it('the error gives the name of the environment variable', async () => {
    const { outcome } = await run(`const need = (name) => process.env[name]
const open = (name) => admin.initializeApp({ credential: admin.credential.cert({ projectId: need(name) }) }, name).firestore()
${wipesBoth(`open('STAGING')`, `open('PROD')`)}`)

    expect(outcome).toMatchObject({ ok: false, error: { kind: 'unavailable', name: 'process.env.PROD', line: 2 } })
  })
})

it('every request has an answer, so it also sees what is opened after it', async () => {
  const { outcome, requests } =
    await run(`const open = () => new Firestore({ keyFilename: "./" + process.env.NODE_ENV + ".json" })
const users = open().collection('users')
const { firestore } = users
const one = await users.doc('a').get()
const all = await firestore.getAll(users.doc('b'), users.doc('c'))
const count = await users.count().get()
const average = await users.aggregate({ average: AggregateField.average('age'), sum: AggregateField.sum('age') }).get()
const listed = [...(await firestore.listCollections()), ...(await users.listDocuments())]
const piped = await firestore.pipeline().collection('users').execute()
if (!one.exists || all.length !== 2 || !(count.data().count > 0) || !(average.data().sum > 0)) return 1
if (listed.length + piped.results.length === 0 || (await users.get()).empty || !(await users.get()).empty) return 2
await firestore.runTransaction(async (tx) => {
  await tx.get(users)
  tx.set((await tx.get(users.doc('d'))).ref, { a: 1 })
})
await firestore.batch().set(users.doc('a'), { a: 1 }).delete(users.doc('b')).commit()
const writer = firestore.bulkWriter()
writer.set(users.doc('c'), { a: 1 })
await writer.close()
await users.add({ at: FieldValue.serverTimestamp() })
await new Promise((wake) => setTimeout(wake, 30_000))
process.env.NODE_ENV = 'prod'
open()`)

  expect(outcome).toMatchObject({ ok: false, error: { kind: 'unavailable', name: "'./prod.json'" } })
  expect(requests).toEqual([])
})

describe('code that opens only one is the same as having run once', () => {
  const open = `const open = () => new Firestore({ keyFilename: './key.json' })\n`

  // What was refused back when accounts were judged from the text of the code (2026-12-17). There is only one project.
  it.each([
    [
      'a table of functions that open with a different key per environment',
      `const init = {
  dev: () => admin.initializeApp({ credential: admin.credential.cert('./dev.json') }),
  prod: () => admin.initializeApp({ credential: admin.credential.cert('./prod.json') }),
}
init[process.argv[2] ?? 'dev']()
const store = admin.firestore()`,
    ],
    [
      'a key chosen by NODE_ENV used in two ways',
      `const key = process.env.NODE_ENV === 'production' ? require('./prod.json') : require('./dev.json')
admin.initializeApp({ credential: admin.credential.cert(key) })
admin.firestore()
const credentials = { client_email: key.client_email, private_key: key.private_key }
const store = new Firestore({ projectId: key.project_id, credentials })`,
    ],
    [
      'a key taken from the command line once and used twice',
      `const keyFilename = process.argv.slice(2).shift() || './key.json'
new Firestore({ keyFilename, databaseId: 'logs' })
const store = new Firestore({ keyFilename })`,
    ],
    [
      'a command chosen by name opens it',
      `const commands = { open: ({ key }) => new Firestore({ keyFilename: key }) }
const store = commands[process.argv[2] || 'open']({ key: './key.json' })`,
    ],
    [
      'a compiled class',
      `var Project = (function () {
  function Project(keyFile) { this.keyFile = keyFile }
  Project.prototype.connect = function () { return new Firestore({ keyFilename: this.keyFile }) }
  return Project
}())
const store = new Project('./key.json').connect()`,
    ],
    [
      'connect() that takes a key only the first time',
      `let cached
const connect = (key) => {
  if (!cached) { admin.initializeApp({ credential: admin.credential.cert(key) }); cached = admin.firestore() }
  return cached
}
connect('./key.json')
const store = connect()`,
    ],
    [
      'changes another environment variable between two clients',
      `new Firestore({ keyFilename: './key.json', databaseId: 'logs' })
process.env.BATCH_SIZE ||= '500'
const store = new Firestore({ keyFilename: './key.json' })`,
    ],
    [
      'the name of the open project when the environment variable is empty',
      `const projectId = process.env.PROJECT_ID || 'firexport-test'
new Firestore({ projectId: 'firexport-test' })
const store = new Firestore({ projectId })`,
    ],
    [
      'the project of an environment variable once with credentials and once without',
      `const projectId = process.env.FIREBASE_PROJECT_ID
const { FIREBASE_CLIENT_EMAIL: clientEmail, FIREBASE_PRIVATE_KEY: privateKey } = process.env
admin.initializeApp({ credential: admin.credential.cert({ projectId, clientEmail, privateKey }) })
admin.firestore()
const store = new Firestore({ projectId })`,
    ],
    [
      'sets GOOGLE_APPLICATION_CREDENTIALS, and one of them also writes the project',
      `process.env.GOOGLE_APPLICATION_CREDENTIALS = './key.json'
admin.initializeApp({ credential: admin.credential.applicationDefault() })
admin.firestore()
const store = new Firestore({ projectId: 'firexport-test' })`,
    ],
    [
      'reads GOOGLE_APPLICATION_CREDENTIALS, and one of them writes no credentials',
      `admin.initializeApp({ credential: admin.credential.cert(require(process.env.GOOGLE_APPLICATION_CREDENTIALS)) })
admin.firestore()
const store = new Firestore()`,
    ],
    [
      'copies project_id of the key file into environment variables',
      `const key = require('./key.json')
const init = () => {
  process.env.GCLOUD_PROJECT = key.project_id
  process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: key.project_id })
  admin.initializeApp({ credential: admin.credential.cert(key) })
  return admin.firestore()
}
const store = init()`,
    ],
    [
      'an environment variable prefixed by a web framework',
      `admin.initializeApp()
admin.firestore()
const store = new Firestore({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID })`,
    ],
    [
      'a project name read from a document',
      `const key = './key.json'
const { projectId } = (await new Firestore({ keyFilename: key }).collection('config').get()).docs[0]?.data() ?? {}
const store = admin.initializeApp({ credential: admin.credential.cert(key), databaseURL: \`https://\${projectId}.firebaseio.com\` }, 'b').firestore()`,
    ],
  ])('%s', async (_, opening) => {
    const { outcome } = await run(`${opening}\nreturn (await store.collection('users').get()).size`)

    expect(outcome).toEqual({ ok: true, value: 0 })
  })

  it('requests and logs happen once each', async () => {
    const code = `${open}console.log('start')\nawait open().doc('a/b').set({ a: 1 })\nawait open().doc('a/b').delete()\nreturn 'done'`

    expect(shapeJsQueryCode(code)).toMatchObject({ rehearses: true })

    const { outcome, requests, logs } = await run(code)

    expect(outcome).toEqual({ ok: true, value: 'done' })
    expect(requests).toHaveLength(2)
    expect(logs.map(({ text }) => text)).toEqual(['start'])
  })

  it('an error caused by an empty answer and `process.exit` do not belong to the run', async () => {
    const answer: JsQueryAnswer = () =>
      json([{ document: { name: name('settings/app'), fields: {}, createTime: NOW, updateTime: NOW }, readTime: NOW }])
    const name = (path: string) => `projects/firexport-test/databases/(default)/documents/${path}`
    const { outcome } = await run(
      `${open}const [settings] = (await open().collection('settings').get()).docs
if (process.argv.length > 2) process.exit(1)
return settings.ref.path`,
      answer,
    )

    expect(outcome).toEqual({ ok: true, value: 'settings/app' })
  })

  it.each([
    [
      'opens somewhere else only when an environment variable is set',
      `const store = process.env.USE_LOCAL ? new Firestore({ projectId: 'demo-local' }) : open()`,
    ],
    [
      'looks at another name when there is none',
      `const store = process.env.PROJECT_ID || process.env.APP_ID ? open() : open()`,
    ],
    [
      'opens twice with the same environment variable',
      `const again = () => new Firestore({ projectId: process.env.APP_ID })\nagain()\nconst store = again()`,
    ],
    [
      'a single app with its URL written as an environment variable',
      `const store = admin.initializeApp({ databaseURL: process.env.DB_URL }).firestore()`,
    ],
  ])('%s', async (_, line) => {
    const code = `${line.includes('open()') ? open : ''}${line}\nreturn (await store.collection('users').get()).size`

    expect(await run(code)).toMatchObject({ outcome: { ok: true, value: 0 }, requests: [{}] })
  })

  it('the rehearsal ends quickly for code that waits too', async () => {
    const started = performance.now()
    const { outcome } = await run(
      `${open}let isReady = false
setTimeout(() => { isReady = true }, 100)
const jobs = open().collection('jobs')
const count = async () => (await jobs.get()).size
while (!isReady || process.argv.length === 0) await new Promise((wake) => setTimeout(wake, 20))
while ((await count()) === 0) await new Promise((wake) => setTimeout(wake, 50))
return 'ready'`,
      (request, parsed) =>
        ok(request, parsed) &&
        json([
          {
            document: {
              name: 'projects/firexport-test/databases/(default)/documents/jobs/a',
              fields: {},
              createTime: NOW,
              updateTime: NOW,
            },
            readTime: NOW,
          },
        ]),
    )

    expect(outcome).toEqual({ ok: true, value: 'ready' })
    expect(performance.now() - started).toBeLessThan(1900)
  })

  it('the rehearsal also ends quickly for code whose remaining count does not go down with made-up answers', async () => {
    const started = performance.now()
    const { outcome, requests } = await run(
      `${open}const jobs = open().collection('jobs')
let left = (await jobs.count().get()).data().count
while (left > 0) left -= (await jobs.limit(500).get()).size
return left`,
      () => json([{ result: { aggregateFields: { aggregate_0: { integerValue: '0' } } }, readTime: NOW }]),
    )

    expect(outcome).toEqual({ ok: true, value: 0 })
    expect(requests).toHaveLength(1)
    expect(performance.now() - started).toBeLessThan(1900)
  })

  it('code that would not end with empty answers also runs for real', async () => {
    let asked = 0
    const { outcome } = await run(
      `${open}while ((await open().collection('jobs').get()).empty) await new Promise((wake) => setTimeout(wake, 10))
return 'ready'`,
      () => {
        asked += 1

        return json([
          {
            document: {
              name: 'projects/firexport-test/databases/(default)/documents/jobs/a',
              fields: {},
              createTime: NOW,
              updateTime: NOW,
            },
            readTime: NOW,
          },
        ])
      },
    )

    expect(outcome).toEqual({ ok: true, value: 'ready' })
    expect(asked).toBe(1)
  })
})

describe('code that is rehearsed first', () => {
  const rehearses = (code: string) => shapeJsQueryCode(code).rehearses

  it.each([
    ['opens nothing', `await db.collection('users').get()`],
    ['writes no account', `const store = getFirestore()\nconst second = getFirestore('second')`],
    [
      'opens once with one key',
      `admin.initializeApp({ credential: admin.credential.cert(require('./key.json')) })\nconst store = admin.firestore()`,
    ],
    [
      'also creates built-in classes and classes of the code',
      `class Job {}\nconst store = new Firestore({ keyFilename: './key.json' })\nnew Map([[new Job(), new Date()]])`,
    ],
  ])('%s → runs right away', (_, code) => {
    expect(rehearses(code)).toBe(false)
  })

  it.each([
    ['opens inside a function', `const open = (key) => new Firestore({ keyFilename: key })\nopen('./a.json')`],
    ['also uses the db of the console', `const store = new Firestore({ projectId: 'a' })\ndb.doc('a/b')`],
    ['opens twice', `new Firestore({ keyFilename: './a.json' })\nnew Firestore({ keyFilename: './b.json' })`],
    [
      'uses both SDKs',
      `admin.initializeApp({ credential: admin.credential.cert('./a.json') })\nconst Store = require('@google-cloud/firestore')\nnew Store()`,
    ],
    ['a single named app', `admin.initializeApp({ projectId: process.env.PROD }, 'prod')\nadmin.firestore()`],
    ['opens in a loop', `for (const keyFilename of keys) new Firestore({ keyFilename })`],
  ])('%s → rehearsed first', (_, code) => {
    expect(rehearses(code)).toBe(true)
  })
})
