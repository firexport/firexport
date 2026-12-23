import { beforeAll, describe, expect, it } from 'vitest'
import { googleError, json, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The spec of how a run starts and ends (`main` and `drain` in scripts/jsquery/worker.ts, timers.ts, syntax.ts,
// 2026-12-17). Runs the real bundle in the Node harness. It checks:
//  - Work that is not awaited runs to the end too, even with timers between requests (the user's sleep, the SDK's
//    retries, BulkWriter's rate limit).
//  - Code that would never end finishes as `unsettled`. A setInterval that is not cleared does not hold back the
//    result.
//  - Nothing runs twice. Code with a syntax error does not run a single line.
// What is specific to Chrome (masked errors, when `unhandledrejection` arrives, a sandbox out of memory) is not visible
// here.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'
const NOW = '2026-12-16T00:00:00.000000Z'
const NO_VALUE = { ok: true, value: { $fx: 'undefined' } }

const answer: JsQueryAnswer = (request, parsed) => {
  const body = JSON.parse(request.body ?? 'null')

  switch (parsed.rpc) {
    case 'commit':
      return json({ writeResults: (body.writes ?? []).map(() => ({ updateTime: NOW })), commitTime: NOW })
    case 'batchWrite':
      return json({ writeResults: body.writes.map(() => ({ updateTime: NOW })), status: body.writes.map(() => ({})) })
    case 'batchGet':
      return json([
        ...(body.newTransaction ? [{ transaction: 'dHg=' }] : []),
        ...body.documents.map((name: string) => ({
          found: { name, fields: { n: { integerValue: '1' } }, createTime: NOW, updateTime: NOW },
          readTime: NOW,
        })),
      ])
    case 'runQuery':
      return json([
        { document: { name: `${ROOT}/users/a`, fields: {}, createTime: NOW, updateTime: NOW }, readTime: NOW },
      ])
  }

  return googleError(404, 'NOT_FOUND', 'no fake for this request')
}

function run(code: string, options: { answer?: JsQueryAnswer; settleMs?: number } = {}) {
  return runJsQuery({ code, target: TARGET, answer, ...options })
}

function writesOf(result: Awaited<ReturnType<typeof run>>): number {
  return result.requests.reduce((sum, request) => sum + (JSON.parse(request.body ?? 'null')?.writes?.length ?? 0), 0)
}

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 120_000)

describe('runs work that is not awaited to the end', () => {
  // INFO: If the last expression is `main()`, it is returned as the value and so awaited (codeShape.ts). To avoid
  // slipping onto that path, the code here ends with another statement.
  const unawaited = (body: string) => `async function main() {\n${body}\n}\nmain()\nconst started = true`

  it('even with a sleep between requests', async () => {
    const result = await run(
      unawaited(`
const sleep = (ms) => new Promise((wake) => setTimeout(wake, ms))
for (let i = 0; i < 4; i++) {
  await db.doc('a/' + i).set({ i })
  await sleep(60)
}
console.log('END')`),
      { settleMs: 100 },
    )

    expect(result.outcome).toEqual(NO_VALUE)
    expect(writesOf(result)).toBe(4)
    expect(result.logs.map((log) => log.text)).toEqual(['END'])
    expect(result.lateRequests).toBe(0)
  })

  it('writes, reads and writes again, with the SDK chaining requests through 0 ms timers', async () => {
    const result = await run(
      unawaited(`
const ref = db.doc('users/a')
await ref.set({ a: 1 })
const snapshot = await ref.get()
await ref.update({ b: snapshot.data().n + 1 })
console.log('END')`),
    )

    expect(result.requests).toHaveLength(3)
    expect(result.logs.map((log) => log.text)).toEqual(['END'])
  })

  it('transactions one after another', async () => {
    const result = await run(
      unawaited(`
for (let i = 0; i < 3; i++) {
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(db.doc('a/' + i))
    tx.set(snapshot.ref, { i })
  })
}
console.log('END')`),
    )

    expect(writesOf(result)).toBe(3)
    expect(result.logs.map((log) => log.text)).toEqual(['END'])
  })

  it('even when the rate limit of BulkWriter applies', async () => {
    const result = await run(
      unawaited(`
const writer = db.bulkWriter()
for (let i = 0; i < 700; i++) writer.set(db.doc('a/' + i), { i })
await writer.close()
console.log('closed')`),
    )

    expect(writesOf(result)).toBe(700)
    expect(result.logs.map((log) => log.text)).toEqual(['closed'])
  })

  it('even while the SDK waits to resend', async () => {
    let failed = false
    const result = await run(unawaited(`await db.doc('a/b').set({ a: 1 })\nconsole.log('set')`), {
      answer: (request, parsed) => {
        if (!failed) {
          failed = true
          return googleError(503, 'UNAVAILABLE', 'try again')
        }

        return answer(request, parsed)
      },
    })

    expect(result.requests).toHaveLength(2)
    expect(result.logs.map((log) => log.text)).toEqual(['set'])
  })

  it('also a write inside setTimeout', async () => {
    const result = await run(`setTimeout(() => db.doc('a/b').set({ a: 1 }), 120)`)

    expect(result.outcome).toEqual(NO_VALUE)
    expect(writesOf(result)).toBe(1)
  })

  it('code that returned a value also finishes its remaining writes', async () => {
    const result = await run(
      `async function main() {\n  await new Promise((wake) => setTimeout(wake, 80))\n  await db.doc('a/b').set({})\n}\nmain()\nreturn 'started'`,
    )

    expect(result.outcome).toEqual({ ok: true, value: 'started' })
    expect(writesOf(result)).toBe(1)
  })

  it('ends with an error on failure, also on a late one', async () => {
    const result = await run(unawaited(`await new Promise((wake) => setTimeout(wake, 60))\nthrow new Error('late')`))

    expect(result.outcome).toMatchObject({ ok: false, error: { kind: 'exception', message: 'late', line: 3 } })
  })
})

describe('timers', () => {
  it('a setInterval that is not cleared does not hold back the value', async () => {
    const result = await run(`setInterval(() => {}, 20)\nreturn 'value'`)

    expect(result.outcome).toEqual({ ok: true, value: 'value' })
  })

  it('a time limit that lost a Promise.race does not hold back the result', async () => {
    const started = Date.now()
    const { outcome } = await run(`
const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 20_000))
return (await Promise.race([db.collection('users').get(), timeout])).size
`)

    expect(outcome).toEqual({ ok: true, value: 1 })
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('code without a value runs until its setInterval is cleared', async () => {
    const result = await run(`
let n = 0
const timer = setInterval(() => {
  console.log(++n)
  if (n === 3) clearInterval(timer)
}, 40)
`)

    expect(result.outcome).toEqual(NO_VALUE)
    expect(result.logs.map((log) => log.text)).toEqual(['1', '2', '3'])
  })

  it('runs until the setInterval is cleared even when the last expression has a value, because the user did not say it was the end', async () => {
    const result = await run(`
function start() {
  let n = 0
  const timer = setInterval(async () => {
    const id = ++n
    if (id === 3) clearInterval(timer)
    await db.doc('a/' + id).set({ n: id })
  }, 30)
  return 'started'
}
start()
`)

    expect(result.outcome).toEqual({ ok: true, value: 'started' })
    expect(writesOf(result)).toBe(3)
  })

  it('has unref, hasRef and refresh like the timers of Node, and one with unref does not hold the run', async () => {
    const started = Date.now()
    const result = await run(`
setTimeout(() => console.log('never'), 10_000).unref()
const timer = setTimeout((a, b) => console.log(a, b), 40, 'a', 'b')
timer.refresh()
return timer.hasRef()
`)

    expect(result.outcome).toEqual({ ok: true, value: true })
    expect(result.logs.map((log) => log.text)).toEqual(['a b'])
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('clearTimeout accepts both the object and its number', async () => {
    const result = await run(`
clearTimeout(setTimeout(() => console.log('no'), 10))
clearTimeout(Number(setTimeout(() => console.log('no'), 10)))
clearTimeout(undefined)
await new Promise((wake) => setTimeout(wake, 60))
return 'ok'
`)

    expect(result.outcome).toEqual({ ok: true, value: 'ok' })
    expect(result.logs).toEqual([])
  })

  it('throws like Node when given something that is not a function, instead of silently doing nothing', async () => {
    const result = await run(`setTimeout(console.log('now'), 10)`)

    expect(result.outcome).toMatchObject({ ok: false, error: { kind: 'exception', name: 'TypeError', line: 1 } })
  })
})

describe('code that would never end', () => {
  it('await bulkWriter.set() without a flush is unsettled', async () => {
    const result = await run(`
const writer = db.bulkWriter()
for (const id of ['a', 'b']) await writer.set(db.doc('x/' + id), { a: 1 })
await writer.close()
`)

    expect(result.outcome).toEqual({ ok: false, error: { kind: 'unsettled' } })
    expect(result.requests).toEqual([])
  })

  it('is not unsettled while a timer is pending, however long', async () => {
    const result = await run(`await new Promise((wake) => setTimeout(wake, 3_000))\nreturn 'slept'`)

    expect(result.outcome).toEqual({ ok: true, value: 'slept' })
  })

  it('nor is a long synchronous loop', async () => {
    const result = await run(`
for (let i = 0; i < 2; i++) {
  const started = Date.now()
  while (Date.now() - started < 1_300) {}
  await null
}
return (await db.doc('a/b').get()).exists
`)

    expect(result.outcome).toEqual({ ok: true, value: true })
  })

  it('nor is waiting for a late response', async () => {
    const result = await run(`return (await db.doc('a/b').get()).exists`, {
      answer: async (request, parsed) => {
        await new Promise((wake) => setTimeout(wake, 2_800))

        return answer(request, parsed)
      },
    })

    expect(result.outcome).toEqual({ ok: true, value: true })
  })

  it('close() ends the run like process.exit(0)', async () => {
    for (const code of [`close()\nawait db.doc('a/b').get()`, `self.close()\nawait db.doc('a/b').get()`]) {
      const result = await run(code)

      expect(result.outcome, code).toEqual(NO_VALUE)
      expect(result.requests, code).toEqual([])
    }
  })

  it('the end arrives even for a value that cannot be passed over', async () => {
    const result = await run(`
const post = self.postMessage
self.postMessage = (message) => {
  if (message.type === 'end' && message.outcome.ok) throw new Error('could not be cloned')
  post(message)
}
return 1
`)

    expect(result.outcome).toMatchObject({ ok: false, error: { kind: 'crashed' } })
  })
})

describe('does not run twice', () => {
  it.each([
    [
      'const run passed to map',
      `const run = (id) => db.doc('a/' + id).set({})\nawait Promise.all(['1', '2'].map(run))`,
      2,
    ],
    [
      'const run passed to runTransaction',
      `const run = async (tx) => { tx.set(db.doc('a/b'), {}) }\nawait db.runTransaction(run)`,
      1,
    ],
    [
      'const run called on a line that contains a URL',
      `const run = async () => { await db.collection('a').add({ u: 'https://x.dev' }) }; run()`,
      1,
    ],
    [
      'a self-calling function right after a const run without a semicolon',
      `const run = async () => { await db.doc('a/b').set({}) }\n(async () => { await run() })()`,
      1,
    ],
    [
      'does not call a run blocked by a condition',
      `async function run() { await db.doc('a/b').set({}) }\nif (process.argv.includes('--yes')) run()`,
      0,
    ],
    [
      'run looped over an empty list',
      `async function run() { await db.doc('a/b').set({}) }\nfor (const id of []) await run(id)`,
      0,
    ],
    [
      'a function declaration passed to setTimeout',
      `async function run() { await db.doc('a/b').set({}) }\nsetTimeout(run, 50)`,
      1,
    ],
    [
      'a function declaration called after a response',
      `async function run() { await db.doc('a/b').set({}) }\ndb.doc('a/c').get().then(() => run())\nconst x = 1`,
      1,
    ],
    [
      'a run never called, only mentioned in a comment',
      `/** Usage: run() */\nasync function run() { await db.doc('a/b').set({}) }`,
      1,
    ],
    [
      'a run that calls itself in its own body',
      `const run = async (n = 0) => { await db.doc('a/' + n).set({}); if (n < 2) await run(n + 1) }`,
      3,
    ],
  ])('%s', async (_, code, writes) => {
    const result = await run(code, { settleMs: 80 })

    expect(result.outcome.ok).toBe(true)
    expect(writesOf(result)).toBe(writes)
    expect(result.lateRequests).toBe(0)
  })
})

describe('the text of the editor as is', () => {
  it('the last expression is the value', async () => {
    expect((await run(`async function main() {\n  return 7\n}\nmain()`)).outcome).toEqual({ ok: true, value: 7 })
    expect((await run(`db.collection('users').get()`)).outcome).toMatchObject({ ok: true, value: { size: 1 } })
    expect((await run(`console.log(1)`)).outcome).toEqual(NO_VALUE)
  })

  it('does not show the value of several writes in a row, unless the code returned it itself', async () => {
    const writes = `Promise.all(['a', 'b'].map((id) => db.doc('users/' + id).set({})))`

    expect((await run(`await ${writes}`)).outcome).toEqual(NO_VALUE)
    expect((await run(`return await ${writes}`)).outcome).toMatchObject({ ok: true, value: { length: 2 } })
  })

  it('text that the parser and V8 read differently runs as is, without `return`', async () => {
    // V8 ends the statement at `n++`, while the parser reads on to the `[…]` of the next line as one expression.
    const result = await run(`let n = 1\nn++\n[n, console.log(n)].join()`)

    expect(result.outcome).toEqual(NO_VALUE)
    expect(result.logs.map(({ text }) => text)).toEqual(['2'])
  })

  it('the last expression is the value in code that swaps places too', async () => {
    const code = `const x = [1, 2]\nif (x.length > 1) [x[0], x[1]] = [x[1], x[0]]\nx`

    expect((await run(code)).outcome).toEqual({ ok: true, value: [2, 1] })
  })

  it('an error in the last expression also has the column of the editor, not shifted by the inserted text', async () => {
    const result = await run(`const a = null\na.b.c`)

    expect(result.outcome).toMatchObject({ ok: false, error: { stack: expect.stringContaining('at code:2:3') } })
  })

  it('ES module imports work, and line numbers are those of the editor', async () => {
    const result = await run(`
import { initializeApp } from 'firebase-admin/app'
import {
  getFirestore,
  Timestamp as Time,
} from 'firebase-admin/firestore'
initializeApp()
const db = getFirestore()
const snapshot = await db.collection('users').get()
throw new Error(snapshot.size + ' ' + typeof Time.now)
`)

    expect(result.outcome).toMatchObject({ ok: false, error: { message: '1 function', line: 10 } })
  })

  it('a name used without a declaration may collide with a pipeline function', async () => {
    const result = await run(`count = 0\nfor (const x of [1, 2]) count += x\nreturn count`)

    expect(result.outcome).toEqual({ ok: true, value: 3 })
  })
})

describe('syntax errors', () => {
  it.each([
    ['the line and column', 'const a = 1\nconst = 2', "Unexpected token '='", 2, 7],
    [
      'the last line with text when the text ends halfway',
      'const a = 1\nif (a) {\n\n',
      'Unexpected end of input',
      2,
      null,
    ],
    [
      'an unclosed function',
      'async function f() {\n  if (true) {\n    return 1\n}\nreturn f()',
      'Unexpected end of input',
      5,
      null,
    ],
    ['an unclosed template string', 'const b = 1\nconst a = `abc\nreturn a', 'Unexpected end of input', 3, null],
    [
      'a missing comma in the last expression, not shifted by the inserted `return (`',
      'f(1 2)',
      'missing ) after argument list',
      1,
      3,
    ],
    ['an unclosed parenthesis', "console.log('a'", 'missing ) after argument list', 1, 13],
    ['the same name twice', 'const a = 1\nconst a = 2\nreturn a', "Identifier 'a' has already been declared", 2, 7],
  ])('%s', async (_, code, message, line, column) => {
    expect((await run(code)).outcome).toEqual({
      ok: false,
      error: { kind: 'syntax', message: `SyntaxError: ${message}`, line, column },
    })
  })

  it('code that closes the wrapper early does not run a single line', async () => {
    const result = await run(
      `console.log('in')\nawait db.doc('a/b').set({})\n}); console.log('out'); (async function () {`,
    )

    expect(result.outcome).toMatchObject({ ok: false, error: { kind: 'syntax' } })
    expect(result.logs).toEqual([])
    expect(result.requests).toEqual([])
  })
})
