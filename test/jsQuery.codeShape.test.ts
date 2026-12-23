import { describe, expect, it } from 'vitest'
import { shapeJsQueryCode, strayBraceOf } from '../entrypoints/app.content/firestore/jsQuery/codeShape'

// The spec of editor text → code handed to the Worker (codeShape.ts). The line count must always stay the same, because
// the lines of errors come from there.

function shaped(code: string): string {
  const out = shapeJsQueryCode(code).code

  expect(out.split('\n'), code).toHaveLength(code.split('\n').length)

  return out
}

describe('whether run() is called at the end', () => {
  it.each([
    ['function declaration', 'async function run() {}'],
    ['generator', 'function* run() {}'],
    ['const', 'const run = async () => 1'],
    ['let', 'let run = function () {}'],
    ['run() in a line comment', '// run()\nconst run = async () => 1'],
    ['run() in JSDoc', '/** Usage: run() */\nconst run = async () => 1'],
    ['run( in a string', "const run = async () => { console.log('run() started') }"],
    ['run ( in a template string', 'const run = async () => { console.log(`dry run (no writes)`) }'],
    ['recursion in its own body', 'const run = async (n = 0) => (n > 2 ? n : run(n + 1))'],
    ['method run of another object', 'const job = { async run() { return 1 } }\nconst run = async () => job.run()'],
    ['exported function declaration', 'export async function run() {}'],
    ['export default function declaration', 'export default async function run() {}'],
    ['function declaration put into exports', 'async function run() {}\nmodule.exports = { run }'],
    ['function declaration assigned to exports.run', 'async function run() {}\nexports.run = run'],
    ['run exported with export default', 'async function run() {}\nexport default run'],
    ['run in an export default object', 'const run = async () => 1\nexport default { run }'],
    ['run in an object inside exports', 'async function run() {}\nmodule.exports = { jobs: { run } }'],
    [
      'run reads another export',
      'exports.LIMIT = void 0\nexports.run = run\nexports.LIMIT = 3\nasync function run() { return exports.LIMIT }',
    ],
    [
      'only tests whether exports exists',
      "async function run() {}\nif (typeof module !== 'undefined' && module.exports) { module.exports = { run } }",
    ],
    [
      'exports cleared first',
      'exports.run = exports.LIMIT = void 0\nexports.LIMIT = 3\nexports.run = run\nasync function run() { return exports.LIMIT }',
    ],
    ['adds to exports', 'async function run() {}\nmodule.exports = { ...module.exports, run }'],
    [
      'first line of compiled TypeScript',
      "Object.defineProperty(exports, '__esModule', { value: true })\nasync function run() {}\nexports.run = run",
    ],
    [
      'valid text the parser does not know, and the word run elsewhere',
      "const o = { run: 'x' }\nasync function run() {}\nlet a = [1, 2]\n;[a[0], a[1]] = [a[1], a[0]]\nconsole.log(`run ${o.run}`)",
    ],
    ['parameter run of another function', 'async function run() {}\nconst wrap = (run) => run()'],
    ['run newly declared inside', 'async function run() {}\nfunction other() { const run = () => 1; return run() }'],
    [
      'function called right there after a const without a semicolon',
      'const run = async () => {}\n;(async () => {})()',
    ],
    ['broken syntax but run does not appear again', 'async function run() {}\nconst = 1 // run()'],
    ['valid text the parser does not know', 'async function run() {}\nlet a = [1, 2]\n;[a[0], a[1]] = [a[1], a[0]]'],
    ['bundled with esbuild', 'var x = {}\n__export(x, { run: () => run })\nasync function run() {}'],
    ['parameter with a default value', 'async function run(dryRun = true) { if (dryRun) return 1 }'],
    ['unused parameter', 'async function run(event) { return 1 }'],
    [
      'helper that only waits, also used at the top level',
      `const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))\nawait sleep(10)\nasync function run() { await sleep(10) }`,
    ],
    [
      'shares a function called only when something happens',
      `async function report(error) { await db.collection('errors').add({ error }) }\nprocess.on('unhandledRejection', report)\nasync function run() { await report('a') }`,
    ],
    [
      'uses the same helpers as the top level',
      `const log = (text) => console.log(text)\nconst col = (name) => db.collection(name)\nlog('start')\nconst users = col('users')\nasync function run() { log('reading'); await users.get() }`,
    ],
  ])('%s → called', (_, code) => {
    expect(shapeJsQueryCode(code).callsRun).toBe(true)
  })

  it.each([
    ['no run', 'const x = 1'],
    ['function declaration called by the code itself', 'function run() {}\nrun()'],
    ['run not called because of a condition', `async function run() {}\nif (process.argv.includes('--execute')) run()`],
    ['loop over an empty list', 'async function run() {}\nfor (const id of []) await run(id)'],
    ['const passed to setInterval', 'const run = async () => {}\nsetInterval(run, 1000)'],
    [
      'function called right there directly after a const without a semicolon',
      'const run = async () => {}\n(async () => { await run() })()',
    ],
    ['const called by the code itself', 'const run = async () => 1\nrun()'],
    ['const passed on', 'const run = async (id) => id\nawait Promise.all(ids.map(run))'],
    ['const passed to runTransaction', 'const run = async (tx) => {}\nawait db.runTransaction(run)'],
    ['run?.()', 'const run = async () => 1\nrun?.()'],
    ['run.call()', 'const run = async () => 1\nrun.call(null)'],
    ['(run)()', 'const run = async () => 1\n;(run)()'],
    ['run() after a URL', "const run = async () => { x('https://x.dev') }; run()"],
    ['called by its neighbor in the same declaration', 'const run = async () => 1, x = run()'],
    ['exported and called through exports', 'async function run() {}\nmodule.exports = { run }\nmodule.exports.run()'],
    ['exported and called as exports.run', 'async function run() {}\nexports.run = run\nexports.run()'],
    ['exported under another name and called', 'async function run() {}\nexports.main = run\nexports.main()'],
    ['called by a string key', "async function run() {}\nexports.run = run\nexports['run']()"],
    ['run is the whole module', 'async function run() {}\nmodule.exports = run\nmodule.exports.call(null)'],
    ['exported under a name that cannot be read', 'async function run() {}\nexports[name] = run\nexports.main()'],
    ['named while being exported', 'async function run() {}\nconst job = module.exports = { run }\njob.run()'],
    [
      'called after valid text the parser does not know',
      'async function run() {}\nlet a = [1, 2]\n;[a[0], a[1]] = [a[1], a[0]]\nconsole.log(`${run()}`)',
    ],
    [
      'export exported again under another name and called',
      'async function run() {}\nexports.run = run\nexports.handler = exports.run\nexports.handler()',
    ],
    [
      'called from an exported object that holds it',
      'async function run() {}\nexports.tasks = {}\nexports.tasks.daily = run\nfor (const task of Object.values(exports.tasks)) await task()',
    ],
    [
      'called through this by an exported method',
      'async function run() {}\nmodule.exports = { run, async main() { await this.run() } }\nmodule.exports.main()',
    ],
    [
      'module exported again as default and called',
      'async function run() {}\nmodule.exports = { run }\nmodule.exports.default = module.exports\nmodule.exports.default.run()',
    ],
    [
      'spread, exported again and called',
      'async function run() {}\nexports.run = run\nmodule.exports = { api: { ...exports } }\nmodule.exports.api.run()',
    ],
    ["called through module['exports']", "async function run() {}\nmodule.exports = { run }\nmodule['exports'].run()"],
    ['called through module?.exports', 'async function run() {}\nmodule.exports = { run }\nmodule?.exports?.run()'],
    [
      'module kept under another name and called',
      'async function run() {}\nconst self = module\nself.exports = { run }\nself.exports.run()',
    ],
    ['called through require.main', 'async function run() {}\nmodule.exports = { run }\nrequire.main.exports.run()'],
    ['shorthand property', 'const run = async () => 1\nconst jobs = { run }\nawait jobs.run()'],
    ['function declaration to be called later', 'async function run() {}\nsetInterval(run, 1000)'],
    ['function declaration passed to then', 'async function run() {}\nready.then(run)'],
    [
      'handler that wraps work started at the top level',
      `async function main() {}\nasync function run() { await main(); return { statusCode: 200 } }\nmodule.exports = { run }\nif (require.main === module) main().catch(console.error)`,
    ],
    [
      'uses the same function as work started at the top level',
      `async function copy() {}\nasync function run() { await copy() }\nasync function main() { await copy() }\nmain()`,
    ],
    [
      'wraps a class started at the top level',
      `class Job { async start() {} }\nexport const run = () => new Job().start()\nawait new Job().start()`,
    ],
    ['code that calls main', `async function main() { await job.start() }\nasync function run() {}\nmain()`],
    ['run that needs an argument', 'async function run(dryRun) { if (!dryRun) await wipe() }'],
    ['argument used as a shorthand property', 'async function run(limit) { return load({ limit }) }'],
    ['only a method run', 'const job = { run() {} }'],
    ['run of an inner function', 'function main() { function run() {} }'],
    ['class run', 'class run {}'],
    ['run that appears again in code with broken syntax', 'const run = async () => 1\nconst = 1\nrun()'],
  ])('%s → not called', (_, code) => {
    expect(shapeJsQueryCode(code).callsRun).toBe(false)
  })
})

describe('import and export', () => {
  it.each([
    [
      'named',
      `import { getFirestore } from 'firebase-admin/firestore'`,
      `const { getFirestore } = require('firebase-admin/firestore');`,
    ],
    [
      'under another name',
      `import { getFirestore as f, Timestamp } from "m";`,
      `const { getFirestore: f, Timestamp } = require("m");`,
    ],
    ['namespace', `import * as admin from 'firebase-admin'`, `const admin = require('firebase-admin');`],
    [
      'default',
      `import admin from 'firebase-admin'`,
      `const admin = ((m) => m.default ?? m)(require('firebase-admin'));`,
    ],
    [
      'default and named',
      `import Firestore, { FieldValue } from 'm'`,
      `const Firestore = ((m) => m.default ?? m)(require('m')), { FieldValue } = require('m');`,
    ],
    [
      'default and namespace',
      `import a, * as b from 'm'`,
      `const a = ((m) => m.default ?? m)(require('m')), b = require('m');`,
    ],
    ['default as', `import { default as a } from 'm'`, `const a = ((m) => m.default ?? m)(require('m'));`],
    ['the name type', `import type from 'm'`, `const type = ((m) => m.default ?? m)(require('m'));`],
    ['Korean name', `import 문서 from 'm'`, `const 문서 = ((m) => m.default ?? m)(require('m'));`],
    ['import with a comment', `import /* a */ { b } from 'm' // c`, `const { b } = require('m'); // c`],
    ['side effect', `import 'dotenv/config'`, ';'],
    ['own file that only prepares things', `import './env.js'`, ';'],
    ['own file where the call is the work', `import './backup-users.js'`, `require('./backup-users.js');`],
    ['types', `import type { Timestamp } from 'm'`, ';'],
    ['names mixed with types', `import { type Query, Timestamp } from 'm'`, `const { Timestamp } = require('m');`],
    [
      'attributes',
      `import key from './key.json' with { type: 'json' }`,
      `const key = ((m) => m.default ?? m)(require('./key.json'));`,
    ],
  ])('%s', (_, code, expected) => {
    expect(shaped(`${code}\nreturn 1`)).toBe(`${expected}\nreturn 1`)
  })

  it('keeps the line count for an import that spans several lines', () => {
    const code = `import {\n  initializeApp, // the "app"\n  cert,\n} from 'firebase-admin/app'\nreturn 1`

    expect(shaped(code)).toBe(`const { initializeApp, cert } = require('firebase-admin/app');\n\n\n\nreturn 1`)
  })

  it('parentheses after an import without a semicolon do not become a call', () => {
    expect(shaped(`import a from 'a'\n;(async () => {})()`)).toContain(`require('a'));\n`)
    expect(shaped(`import 'a'\n(async () => 1)()`)).toBe(';\nreturn ((async () => 1)())')
  })

  it('leaves import in comments and strings alone, and import() gives the same module', () => {
    expect(shaped(`// import a from 'a'\nreturn "import b from 'b'"`)).toBe(
      `// import a from 'a'\nreturn "import b from 'b'"`,
    )
    // Same length, so the error column on that line does not shift.
    expect(shaped(`const m = await import('firebase-admin')`)).toBe(`const m = await __fxim('firebase-admin')`)
    expect(shaped(`const m = await import(\n  name,\n)\nreturn m`)).toBe(
      `const m = await __fxim(\n  name,\n)\nreturn m`,
    )
  })

  it('U+2028 and U+2029 are line breaks as in V8, while those in strings keep their value', () => {
    expect(shapeJsQueryCode("const a = 'x\u2028y'; // c\u2029a.trim()\nreturn `${a}\u2028`").plain).toBe(
      "const a = 'x\\u2028y'; // c\na.trim()\nreturn `${a}\\u2028`",
    )
    expect(shapeJsQueryCode('// first line\u2028async function run() {}').callsRun).toBe(true)
  })

  it('import.meta is given by the runner and columns do not shift', () => {
    expect(shaped('if (import.meta.url === a) b()')).toBe('if (__fxim.meta.url === a) b()')
  })

  it('import statements do not use a require made by the code', () => {
    expect(
      shaped("import { createRequire } from 'module'\nconst require = createRequire(import.meta.url)\nrequire('a')\n;"),
    ).toContain("const { createRequire } = __fxim.require('module');")
  })

  it('rewrites imports in code with broken syntax too, so that the error does not point to the import', () => {
    expect(shapeJsQueryCode(`import a from 'a'\nconst = 1`).plain).toBe(
      `const a = ((m) => m.default ?? m)(require('a'));\nconst = 1`,
    )
  })

  it('removes export in front of declarations and drops the other exports', () => {
    expect(shaped('export async function main() {}')).toBe('async function main() {}')
    expect(shaped('export default\nasync function main() {}')).toBe('\nasync function main() {}')
    expect(shaped('export const a = 1')).toBe('const a = 1')
    expect(shaped('const a = 1\nexport {\n  a,\n}')).toBe('const a = 1\n;\n\n')
    expect(shaped('export default { a: 1 }')).toBe('module.exports={ a: 1 }')
    // The parentheses on the next line do not call that function.
    expect(shaped('export default function () {}\n(async () => {})()\nreturn 1')).toBe(
      'module.exports=function () {};\n(async () => {})()\nreturn 1',
    )
    expect(shaped('export default class extends Base {}')).toBe('module.exports=class extends Base {}')
    expect(shaped('export default class Job extends Base {}')).toBe('class Job extends Base {}')
    expect(shaped('export const { a, b } = c')).toBe('const { a, b } = c')
    expect(shaped('export const [a] = c')).toBe('const [a] = c')
  })
})

describe('the last expression is the value', () => {
  it.each([
    [`db.collection('users').get()`, `return (db.collection('users').get())`],
    [`await db.collection('users').get();`, `return (await db.collection('users').get());`],
    ['const a = 1\na // the answer', 'const a = 1\nreturn (a) // the answer'],
    ['main()\nasync function main() {}', 'return (main())\nasync function main() {}'],
    ['async function run() {}\nrun()', 'async function run() {}\nreturn (run())'],
    ['main().catch(console.error)', 'return (main().catch(console.error))'],
    [
      'main().then(() => console.log(1)).catch((e) => { return e })',
      'return (main().then(() => console.log(1)).catch((e) => { return e }))',
    ],
    ['(async () => {\n  return 1\n})()', 'return ((async () => {\n  return 1\n})())'],
    ['const o = { a() { return 1 } }\no.a()', 'const o = { a() { return 1 } }\nreturn (o.a())'],
    // An arrow function with a body ends at the line break: the parentheses on the next line do not call it.
    [
      'const load = async () => {\n  return 1\n}\n(async () => {\n  return load()\n})()',
      'const load = async () => {\n  return 1\n};\nreturn ((async () => {\n  return load()\n})())',
    ],
    ['const f = () => {} // end\n[1, 2]', 'const f = () => {}; // end\nreturn ([1, 2])'],
    ['`a`', 'return (`a`)'],
    [`'hello'`, `return ('hello')`],
    ['/* a */ [1, 2]', '/* a */ return ([1, 2])'],
    ['if (a) [x[0], x[1]] = [x[1], x[0]]\nx', 'if (a) [x[0], x[1]] = [x[1], x[0]]\nreturn (x)'],
    ['db.pipeline().collection("a").delete()', 'return (db.pipeline().collection("a").delete())'],
    // What is called without an object is the user's own function.
    ['async function update() { return 3 }\nupdate()', 'async function update() { return 3 }\nreturn (update())'],
    ['!done(1)', 'return (!done(1))'],
    // Even with a `run` that might have been called at the end, since it is unknown whether it is a function, the last
    // expression is the value.
    ['const run = { x: 1 }\nrun.x', 'const run = { x: 1 }\nreturn (run.x)'],
    ['const run = wrap(f)\nprepare()', 'const run = wrap(f)\nreturn (prepare())'],
    // A `return` without a value only ends early.
    ['if (snap.empty) return\nsnap.docs', 'if (snap.empty) return\nreturn (snap.docs)'],
  ])('%j', (code, expected) => {
    expect(shaped(code)).toBe(expected)
  })

  it.each([
    ['already has a return', 'if (x) return 1\nfoo()'],
    ['ends with a declaration', 'const a = foo()'],
    ['parentheses that continue the previous line, not an expression statement', 'const a = b\n(async () => {})()'],
    ['ends with a statement', 'for (const x of y) foo(x)'],
    ['assignment', 'total = 1'],
    ['increment', 'i++'],
    ['prefix decrement', '--i'],
    ['delete', 'delete a.b'],
    ['directive', `'use strict'`],
    ['console', 'console.log(1)'],
    ['forEach', 'docs.forEach((d) => {})'],
    ['write', 'db.doc("a/b").set({})'],
    ['awaited write', 'await db.doc("a/b").set({})'],
    ['then after a write', `ref.delete().then(() => console.log('x'))`],
    ['write in parentheses', '(await batch.commit())'],
    ['timer', 'setTimeout(() => {}, 1)'],
    ['writing text', `process.stdout.write('3 users')`],
    ['function called with `!`', '!(async () => { x() })()'],
    ['function called with `+`', '+function () { x() }()'],
    ['has a run that was not called', 'async function run() {}\nprepare()'],
    ['empty code', ''],
    ['only a comment', '// nothing'],
  ])('%s → unchanged', (_, code) => {
    expect(shaped(code)).toBe(code)
  })
})

it('`#!` on the first line is a comment', () => {
  expect(shaped(`#!/usr/bin/env node\nreturn 1`)).toBe('///usr/bin/env node\nreturn 1')
})

describe('names assigned without a declaration', () => {
  it.each([
    ['assignment, addition, increment', 'count = 0\nsum += 1\nlength++\n--min', ['count', 'sum', 'length', 'min']],
    ['inside a function', 'docs.forEach(() => { count += 1 })', ['count']],
    ['declared', 'let count = 0\ncount += 1', []],
    ['declared inside', 'function f() { let count = 0; count += 1 }', []],
    ['property', 'stats.count += 1', []],
    ['only read', 'db.pipeline().collection("a").aggregate(count("x"))', []],
  ])('%s', (_, code, expected) => {
    expect(shapeJsQueryCode(code).assigned).toEqual(expected)
  })
})

describe('whether it uses a db it did not declare', () => {
  it.each([
    ['uses it as is', `await db.doc('a/b').get()`, true],
    ['inside a function', `async function main() { await db.doc('a/b').get() }\nmain()`, true],
    ['the same name exists only inside', `const f = (db) => db\nawait db.doc('a/b').get()`, true],
    ['a const in a block belongs to that block', `if (x) { const db = 1 }\nreturn db`, true],
    ['declared by the code itself', `const db = getFirestore()\nawait db.doc('a/b').get()`, false],
    ['only a parameter', `const f = (db) => db.doc('a/b').get()`, false],
    ['assigned by the code itself', `db = admin.firestore()\nawait db.doc('a/b').get()`, false],
    ['only a string and a key', `const a = { db: 1 }\nreturn [a.db, 'db']`, false],
    ['assigned after being used', `const docs = await db.collection('a').get()\ndb = admin.firestore()`, true],
    [
      'assigned before the function uses it',
      `const read = () => db.doc('a/b').get()\ndb = admin.firestore()\nread()`,
      false,
    ],
    ['assigned to global', `global.db = admin.firestore()\nawait db.doc('a/b').get()`, false],
    [
      'used by a function called before the assignment',
      `async function wipe() { await db.recursiveDelete(db.collection('a')) }\nawait wipe()\ndb = admin.firestore()`,
      true,
    ],
    [
      'used by a function called right there before the assignment',
      `(() => db.doc('a/b').delete())()\ndb = admin.firestore()`,
      true,
    ],
  ])('%s', (_, code, expected) => {
    expect(shapeJsQueryCode(code).usesDb).toBe(expected)
  })
})

it('defuses a comment that changes the address in the stack, so that the line in the editor can be found', () => {
  expect(shaped('//# sourceURL=foo.js\nreturn 1')).toBe('//  sourceURL=foo.js\nreturn 1')
  expect(shaped(`return '//# sourceURL=foo.js'`)).toBe(`return '//# sourceURL=foo.js'`)
})

describe('global.db', () => {
  const dbOf = (code: string) => {
    const { usesDb, ownsDb } = shapeJsQueryCode(code)

    return { usesDb, ownsDb }
  }

  it.each([
    ['assigned and used', `global.db = getFirestore('second')\nreturn globalThis.db.doc('a/b')`],
    ['assigned only if missing', `if (!global.db) global.db = new Firestore()\nreturn global.db.doc('a/b')`],
    ['assigned with ??= and used bare', `globalThis.db ??= new Firestore()\nreturn db.doc('a/b')`],
  ])('the db of the runner does not shadow it: %s', (_, code) => {
    expect(dbOf(code)).toEqual({ usesDb: false, ownsDb: true })
    expect(shaped(code)).toBe(code)
  })

  it('assigning the db of the console counts as using it', () => {
    expect(dbOf(`global.db = db\nreturn global.db.doc('a/b')`)).toEqual({ usesDb: true, ownsDb: true })
  })

  it.each([
    ['only read', `return global.db`],
    ['exports its own db', `const db = admin.firestore()\nglobal.db = db`],
    ['another object', `stats.global.db = 1\nreturn db`],
    ['compared', `if (global.db == null) return 1`],
  ])('is not an assignment: %s', (_, code) => {
    expect(dbOf(code).ownsDb).toBe(false)
  })
})

describe('things loaded but not used', () => {
  it.each([
    ['unused name', `const fs = require('fs')\nreturn 1`, ["require('fs')"]],
    [
      'service created and exported',
      `import { getAuth } from 'firebase-admin/auth'\nexport const adminAuth = getAuth(app)`,
      ["require('firebase-admin/auth')"],
    ],
    [
      'service exported with module.exports',
      `const auth = admin.auth()\nconst bucket = admin.storage().bucket()\nmodule.exports = { auth, bucket }`,
      ['admin.auth()', 'admin.storage()'],
    ],
    ['dotenv', `require('dotenv').config()`, ["require('dotenv')"]],
    [
      'dotenv as a default import',
      `import dotenv from 'dotenv'\ndotenv.config({ path: '.env' })`,
      ["require('dotenv')"],
    ],
    ['@next/env', `import { loadEnvConfig } from '@next/env'\nloadEnvConfig(process.cwd())`, ["require('@next/env')"]],
    [
      'own file that only prepares things',
      `require('./lib/firebase-admin.js')\nrequire('../.env')`,
      ["require('./lib/firebase-admin.js')", "require('../.env')"],
    ],
    [
      'service only kept in a class',
      `class App {\n  auth = admin.auth()\n  constructor() { this.bucket = admin.storage().bucket() }\n}`,
      ['admin.auth()', 'admin.storage()'],
    ],
    [
      'service exported by compiled TypeScript',
      `const auth_1 = require('firebase-admin/auth')\nexports.adminAuth = (0, auth_1.getAuth)(app)`,
      ["require('firebase-admin/auth')"],
    ],
    [
      'imported under another name',
      `import { config as loadEnv } from 'dotenv'\nimport { getAuth as getAdminAuth } from 'firebase-admin/auth'\nloadEnv()\nexport const auth = getAdminAuth(app)`,
      ["require('dotenv')", "require('firebase-admin/auth')"],
    ],
    [
      'compiled dotenv',
      `const dotenv_1 = __importDefault(require('dotenv'))\ndotenv_1.default.config()`,
      ["require('dotenv')"],
    ],
    [
      'compiled dotenv (tslib)',
      `const dotenv = tslib_1.__importStar(require('dotenv'))\ndotenv.config()`,
      ["require('dotenv')"],
    ],
    ['dotenv read only under a condition', `process.env.CI || require('dotenv').config()`, ["require('dotenv')"]],
    ['dotenv imported dynamically', `const dotenv = await import('dotenv')\ndotenv.config()`, ["require('dotenv')"]],
    [
      'configuration of Cloud Functions',
      `const functions = require('firebase-functions')\nadmin.initializeApp(functions.config().firebase)`,
      ["require('firebase-functions')"],
    ],
    [
      'service given by a function nobody calls',
      `import { getAuth } from 'firebase-admin/auth'\nexport const adminAuth = () => getAuth(app)`,
      ["require('firebase-admin/auth')"],
    ],
    [
      'service put into a name declared earlier',
      `let auth\nfunction init() { auth = admin.auth() }\ninit()\nexport { auth }`,
      ['admin.auth()'],
    ],
    [
      'service created on the first call',
      `import { getAuth } from 'firebase-admin/auth'\nlet cached\nexport const adminAuth = () => (cached ??= getAuth(app))`,
      ["require('firebase-admin/auth')"],
    ],
    [
      'service created only if missing',
      `import { getAuth } from 'firebase-admin/auth'\nlet cached = null\nexport function adminAuth() { if (!cached) cached = getAuth(app); return cached }`,
      ["require('firebase-admin/auth')"],
    ],
    [
      'service only taken out together with db',
      `function init() { return { auth: admin.auth(), db: admin.firestore() } }\nexport const { auth, db } = init()`,
      ['admin.auth()'],
    ],
  ])('%s', (_, code, expected) => {
    expect(shapeJsQueryCode(code).idle).toEqual(expected)
  })

  it.each([
    ['uses the service', `const { getAuth } = require('firebase-admin/auth')\nawait getAuth().deleteUser('a')`],
    ['uses a service kept under a name', `const auth = admin.auth()\nawait auth.deleteUser('a')`],
    ['used once', `const auth = admin.auth()\nconst users = await admin.auth().listUsers()`],
    ['passed to a function', `const fs = require('fs')\nsave(fs)`],
    [
      'looks at the value that was read',
      `const result = require('dotenv').config()\nif (result.error) throw result.error`,
    ],
    ['calls a function of the module', `const _ = require('lodash')\nconst groups = _.chunk([1, 2], 1)`],
    ['called right away', `const app = require('express')()`],
    ['uses itself again', `var auth = auth.auth()`],
    ['uses what it exported', `exports.auth = admin.auth()\nawait exports.auth.deleteUser('a')`],
    [
      'destructures and uses what it exported',
      `module.exports = { auth: admin.auth() }\nconst { auth } = module.exports\nauth.deleteUser('a')`,
    ],
    [
      'a method uses what was kept',
      `class App {\n  auth = admin.auth()\n  drop(id) { return this.auth.deleteUser(id) }\n}`,
    ],
    [
      'created only if missing, and used',
      `let cached\nfunction adminAuth() { if (!cached) cached = admin.auth(); return cached }\nadminAuth().deleteUser('a')`,
    ],
    [
      'put into a name declared earlier, and used',
      `let auth\nfunction init() { auth = admin.auth() }\ninit()\nauth.deleteUser('a')`,
    ],
    [
      'taken out together with db, and used',
      `function init() { return { auth: admin.auth() } }\nconst { auth: users } = init()\nusers.deleteUser('a')`,
    ],
    ['own file where the dynamic call is the work', `await import('./seed.js')`],
    ['own file called under a condition', `process.env.CI || require('./seed')`],
    [
      'Cloud Functions that are really used',
      `const functions = require('firebase-functions')\nfunctions.https.onRequest(handle)`,
    ],
    [
      'own file where the call is the work',
      `require('./backup-users')\nawait db.recursiveDelete(db.collection('users'))`,
    ],
  ])('does not include what is used: %s', (_, code) => {
    expect(shapeJsQueryCode(code).idle).toEqual([])
  })
})

it('finishes quickly even on long text that contains the word import', () => {
  const started = performance.now()

  shapeJsQueryCode(`const csv = \`${'2026-01-01,import order,42\\n'.repeat(20_000)}\``)
  expect(performance.now() - started).toBeLessThan(2000)
})

describe('an unmatched }', () => {
  it.each([
    ['const a = 1\n}\nreturn a', { line: 2, column: 1 }],
    [`console.log('in')\n  })`, { line: 2, column: 3 }],
    ['const = 1', null],
    ['if (a) {', null],
    ['return `${ { a: "}" }.a }`', null],
  ])('%j → %j', (code, expected) => {
    expect(strayBraceOf(code)).toEqual(expected)
  })
})
