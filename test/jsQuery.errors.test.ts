import { beforeAll, describe, expect, it } from 'vitest'
import type { JsQueryError } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { googleError, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The spec of why a script failed (`classifyError` in scripts/jsquery/errors.ts). Runs the real bundle the way the
// Worker does (test/helpers/jsQueryHarness.ts). It checks:
//  - The contents survive even when the thrown value is not an error, and wrapping and rethrowing does not lose the
//    cause, the line or the index URL.
//  - The stack holds only positions in the editor (`code:L:C`).

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const INDEX_URL =
  'https://console.firebase.google.com/v1/r/project/firexport-test/firestore/indexes?create_composite=Abc'

const denied: JsQueryAnswer = () => googleError(403, 'PERMISSION_DENIED', 'Missing or insufficient permissions.')

async function errorOf(code: string, answer: JsQueryAnswer = denied): Promise<JsQueryError> {
  const { outcome } = await runJsQuery({ code, target: TARGET, answer })

  if (outcome.ok) {
    throw new Error('the script did not fail')
  }

  return outcome.error
}

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 120_000)

describe('throwing something that is not an error', () => {
  it('the message of an object is its contents, not [object Object]', async () => {
    expect(await errorOf(`throw { code: 'E1', reason: 'bad' }`)).toMatchObject({
      kind: 'exception',
      name: 'Error',
      message: "{ code: 'E1', reason: 'bad' }",
      code: 'E1',
      stack: "{ code: 'E1', reason: 'bad' }",
    })
  })

  it('the message of an object with a message is that text, and the log gets the whole object', async () => {
    expect(await errorOf(`throw { name: 'ApiError', message: 'hello', status: 500 }`)).toMatchObject({
      name: 'ApiError',
      message: 'hello',
      stack: "{ name: 'ApiError', message: 'hello', status: 500 }",
    })
  })

  it('the run ends even when a Promise nobody awaits is rejected with an object or undefined', async () => {
    expect(
      await errorOf(
        `Promise.reject({ status: 500 })\nawait sleep()\nfunction sleep() { return new Promise((r) => setTimeout(r, 50)) }`,
      ),
    ).toMatchObject({
      message: '{ status: 500 }',
    })
    expect(await errorOf(`Promise.reject()\nawait new Promise((r) => setTimeout(r, 50))`)).toMatchObject({
      kind: 'exception',
      message: 'undefined',
    })
  })

  it('a string or null is kept as its text', async () => {
    expect(await errorOf(`throw 'oops'`)).toMatchObject({ message: 'oops', stack: '' })
    expect(await errorOf('throw null')).toMatchObject({ message: 'null', stack: '' })
  })

  it('an error that throws while being read also ends the run', async () => {
    expect(
      await errorOf(`const e = new Error('x')\nObject.defineProperty(e, 'message', { get() { throw 1 } })\nthrow e`),
    ).toMatchObject({ kind: 'exception' })
  })
})

describe('wrapping and rethrowing', () => {
  it('the cause continues in the stack, down to the Google status and the editor position', async () => {
    const error = await errorOf(
      `
try {
  await db.doc('users/none').update({ a: 1 })
} catch (e) {
  throw new Error('could not save', { cause: e })
}`,
      () => googleError(404, 'NOT_FOUND', 'No document to update'),
    )

    expect(error).toMatchObject({ message: 'could not save', line: 5 })
    expect((error as { stack: string }).stack).toMatch(
      /^Error: could not save\n {4}at code:5:9\nCaused by: Error: 5 NOT_FOUND: No document to update\n {6}at code:3:\d+$/,
    )
  })

  it('Promise.any shows the errors inside, and the line is that of the first one', async () => {
    expect(
      await errorOf(`
await Promise.any([
  Promise.reject(new Error('one')),
  Promise.reject(new TypeError('two')),
])`),
    ).toMatchObject({
      name: 'AggregateError',
      line: 3,
      stack: [
        'AggregateError: All promises were rejected',
        '  [0] Error: one',
        '      at code:3:18',
        '  [1] TypeError: two',
        '      at code:4:18',
      ].join('\n'),
    })
  })

  it('finds the create-index URL in the cause and in an error that only copied the text', async () => {
    const needsIndex: JsQueryAnswer = () =>
      googleError(400, 'FAILED_PRECONDITION', `The query requires an index. You can create it here: ${INDEX_URL}`)
    const query = `await db.collection('a').where('x', '==', 1).orderBy('y').get()`

    expect(
      await errorOf(`try { ${query} } catch (e) { throw new Error('list', { cause: e }) }`, needsIndex),
    ).toMatchObject({ message: 'list', indexUrl: INDEX_URL })
    expect(
      await errorOf(`try { ${query} } catch (e) { throw new Error('list: ' + e.message) }`, needsIndex),
    ).toMatchObject({ indexUrl: INDEX_URL })
    expect(await errorOf(`throw new Error('see ${INDEX_URL}')`)).toMatchObject({ indexUrl: null })
  })

  it('also finds collection group and vector index URLs in an error that only copied the text', async () => {
    for (const kind of ['a COLLECTION_GROUP_ASC index', 'a vector index', 'an index']) {
      const error = await errorOf(
        `try { await db.collectionGroup('a').where('x', '==', 1).get() } catch (e) { throw new Error(e.message) }`,
        () =>
          googleError(400, 'FAILED_PRECONDITION', `The query requires ${kind}. You can create it here: ${INDEX_URL}`),
      )

      expect(error, kind).toMatchObject({ indexUrl: INDEX_URL })
    }
  })

  it('an index that is still building keeps the text the screen needs to tell it apart', async () => {
    const error = await errorOf(`await db.collection('a').where('x', '==', 1).orderBy('y').get()`, () =>
      googleError(
        400,
        'FAILED_PRECONDITION',
        `The query requires an index. That index is currently building and cannot be used yet. See its status here: ${INDEX_URL}`,
      ),
    )

    expect(error).toMatchObject({ indexUrl: INDEX_URL })
    expect((error as { message: string }).message).toContain('currently building')
  })
})

describe('text and positions', () => {
  it('drops the earlier attempts the SDK appended and keeps only the text of the last error', async () => {
    const last =
      'Total timeout of API google.firestore.v1.Firestore exceeded 600000 milliseconds retrying error Error: Quota exceeded.  before any response was received.'
    const error = await errorOf(
      `throw new Error(${JSON.stringify(`${last} : Previous errors : [{message: Quota exceeded., code: 8, details: , note: },{message: Quota exceeded., code: 8, details: , note: }]`)})`,
    )

    expect(error).toMatchObject({ message: last })
    expect((error as { stack: string }).stack).toBe(`Error: ${last}\n    at code:1:7`)
  })

  it("only editor lines, innermost first, also for a run called on the script's behalf at the end", async () => {
    expect(
      await errorOf(`
async function run() {
  await save()
}
async function save() {
  throw new RangeError('deep')
}`),
    ).toMatchObject({
      name: 'RangeError',
      line: 6,
      stack: 'RangeError: deep\n    at save (code:6:9)\n    at run (code:3:9)',
    })
  })

  it('an unnamed callback called by the SDK does not get a minified name from the bundle', async () => {
    const code = `const { EventEmitter } = require('events')\nconst on = new EventEmitter()\non.on('data', () => { null.x })\non.emit('data')`

    expect(await errorOf(code)).toMatchObject({
      stack: "TypeError: Cannot read properties of null (reading 'x')\n    at code:3:28\n    at code:4:4",
    })
  })

  it('endless recursion does not list the same position dozens of times', async () => {
    const error = await errorOf('function loop() { return loop() + 1 }\nloop()')

    expect(error).toMatchObject({ name: 'RangeError', line: 1 })
    expect((error as { stack: string }).stack.split('\n').length).toBeLessThanOrEqual(11)
  })

  it('a DOMException of the browser keeps its name and text, and the old DOM number is not a code', async () => {
    expect(await errorOf('structuredClone(() => {})')).toMatchObject({ name: 'DataCloneError', code: null })
  })

  it('extra fields and the code attached to an error are kept', async () => {
    expect(await errorOf(`throw Object.assign(new Error('x'), { code: 'E2', userId: 5 })`)).toMatchObject({
      message: 'x',
      code: 'E2',
      stack: expect.stringContaining("{ code: 'E2', userId: 5 }"),
    })
  })
})
