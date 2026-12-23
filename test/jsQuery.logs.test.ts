import { beforeAll, describe, expect, it } from 'vitest'
import type { ParsedFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import type { JsQueryHttpRequest } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { googleError, json, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'

// The spec of the text that the script's `console` (scripts/jsquery/logs.ts, logText.ts, inspect.ts, stack.ts) puts in
// the Logs tab. Runs the real bundle the way the Worker does (test/helpers/jsQueryHarness.ts). It checks:
//  - Values look as they do in Node's `console`. Firestore values are short labels, and the internals of the SDK do not
//    show.
//  - A logged error has only positions in the editor, and its cause (`cause`) follows.
//  - Long synchronous code right after a log does not hold back the logs before it.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const ROOT = 'projects/firexport-test/databases/(default)/documents'
const NOW = '2026-12-16T00:00:00.000000Z'

function doc(path: string, fields: Record<string, unknown>) {
  return { name: `${ROOT}/${path}`, fields, createTime: NOW, updateTime: NOW }
}

function answer(_: JsQueryHttpRequest, parsed: ParsedFirestoreFetch) {
  switch (parsed.rpc) {
    case 'runQuery':
      return json([
        { readTime: NOW, document: doc('users/u1', { id: { stringValue: 'own' }, n: { integerValue: '1' } }) },
        { readTime: NOW, document: doc('users/u2', { n: { integerValue: '2' } }) },
      ])
    case 'batchGet':
      return json([{ missing: `${ROOT}/users/none`, readTime: NOW }])
    case 'runAggregationQuery':
      return json([{ result: { aggregateFields: { aggregate_0: { integerValue: '7' } } }, readTime: NOW }])
    case 'commit':
      return json({ writeResults: [{ updateTime: NOW }], commitTime: NOW })
    case 'executePipeline':
      return json([
        { results: [{ name: `${ROOT}/users/u1`, fields: { n: { integerValue: '1' } } }], executionTime: NOW },
      ])
  }

  return googleError(404, 'NOT_FOUND', 'no fake for this request')
}

async function logsOf(code: string) {
  const { outcome, logs } = await runJsQuery({ code, target: TARGET, answer })

  expect(outcome).toMatchObject({ ok: true })

  return logs
}

/** The logged text, one per line. */
async function textsOf(code: string): Promise<string[]> {
  return (await logsOf(code)).map(({ text }) => text)
}

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 120_000)

describe('text of values', () => {
  it('Map, Set, bigint, symbol, regular expression, function and class do not vanish into an empty object', async () => {
    expect(
      await textsOf(`
console.log(new Map([['Seoul', { n: 1 }]]), new Set([1, 'a']))
console.log(9007199254740993n, { n: 2n })
console.log(Symbol('x'), /a+/g, function foo() {}, class A {}, new (class B { x = 1 })())
console.log(new Date(0), new Uint8Array([1, 2]), [undefined, null, NaN, -0], Object.create(null))
console.log(Promise.resolve(1), new WeakMap())
`),
    ).toEqual([
      "Map(1) { 'Seoul' => { n: 1 } } Set(2) { 1, 'a' }",
      '9007199254740993n { n: 2n }',
      'Symbol(x) /a+/g [Function: foo] [class A] B { x: 1 }',
      '1970-01-01T00:00:00.000Z Uint8Array(2) [ 1, 2 ] [ undefined, null, NaN, -0 ] [Object: null prototype] {}',
      'Promise { … } WeakMap { … }',
    ])
  })

  it('shows the contents of URLSearchParams and the kind of an iterator', async () => {
    expect(
      await textsOf(`
console.log(new URLSearchParams('a=1&b=x'))
console.log(new Map([['a', 1]]).keys(), new Set([1, 2]).values(), new Map([['a', 1]]).entries())
`),
    ).toEqual([
      "URLSearchParams { 'a' => '1', 'b' => 'x' }",
      '[Map Iterator] { … } [Set Iterator] { … } [Map Iterator] { … }',
    ])
  })

  it('a logged iterator can still be used afterwards', async () => {
    expect(await textsOf(`const keys = new Map([['a', 1]]).keys()\nconsole.log(keys)\nconsole.log([...keys])`)).toEqual(
      ['[Map Iterator] { … }', "[ 'a' ]"],
    )
  })

  it('an object that appears twice is not circular, only one inside itself is [Circular]', async () => {
    expect(
      await textsOf(`
const user = { name: 'Kim' }
console.log([{ user }, { user }])
const a = { n: 1 }
a.self = a
console.log(a)
`),
    ).toEqual(["[ { user: { name: 'Kim' } }, { user: { name: 'Kim' } } ]", '{ n: 1, self: [Circular] }'])
  })

  it('quotes only strings inside objects, not a string after a value', async () => {
    expect(
      await textsOf(`
console.log(6, 'msg', { a: 'x' }, 'end')
console.log({ quote: "it's", row: 'a\\nb' })
`),
    ).toEqual(["6 msg { a: 'x' } end", "{ quote: \"it's\", row: 'a\\nb' }"])
  })

  it('folds deep objects into [Object], and depth of dir expands them', async () => {
    expect(
      await textsOf(`
const deep = { a: { b: { c: { d: 1 } } } }
console.log(deep)
console.dir(deep, { depth: 0 })
console.dir(deep, { depth: null })
`),
    ).toEqual(['{ a: { b: { c: [Object] } } }', '{ a: [Object] }', '{\n  a: { b: { c: { d: 1 } } }\n}'])
  })

  it('a throwing getter and a huge value do not stop the script either', async () => {
    const logs = await textsOf(`
console.log(new Proxy({}, { ownKeys() { throw new Error('no') } }))
let shared = { n: 1 }
for (let i = 0; i < 60; i++) shared = { l: shared, r: shared }
console.dir(shared, { depth: null })
console.log('a'.repeat(50))
`)

    expect(logs[0]).toContain('[…]')
    expect(logs[1]?.length).toBeLessThanOrEqual(1_100_000)
    expect(logs[2]).toBe('a'.repeat(50))
  })
})

describe('names of console', () => {
  it('% placeholders — %s %d %i %f %j %o %c %%, left as is when arguments are missing', async () => {
    expect(
      await textsOf(`
console.log('%s is %d, %i and %f', 'Ann', 30.5, 30.9, '1.25')
console.log('%o %j%c %%', { a: 1 }, { j: 1 }, 'color: red')
console.log('100%', 5)
console.log('%s')
console.log('%s', 'a', 'b', { c: 1 })
`),
    ).toEqual(['Ann is 30.5, 30 and 1.25', '{ a: 1 } {"j":1} %', '100% 5', '%s', 'a b { c: 1 }'])
  })

  it('a group shows its name and indents the lines inside, multi-line ones too', async () => {
    expect(
      await textsOf(`
console.group('users')
console.log('x\\ny')
console.groupCollapsed()
console.log('z')
console.groupEnd()
console.groupEnd()
console.groupEnd()
console.log('w')
`),
    ).toEqual(['users', '  x\n  y', '    z', 'w'])
  })

  it('a table is text with aligned cells: document ID and fields for documents, and two columns wide per Korean character', async () => {
    expect(
      await textsOf(`
console.table([{ 이름: '김', n: 1 }, { 이름: 'Ann', ok: true }])
console.table([{ a: 1, b: 2 }], ['b'])
console.table(await db.collection('users').get())
console.table(5)
`),
    ).toEqual([
      ['(index)  이름   n  ok', "0        '김'   1", "1        'Ann'     true"].join('\n'),
      ['(index)  b', '0        2'].join('\n'),
      ['(index)  id     n', "u1       'own'  1", 'u2              2'].join('\n'),
      '5',
    ])
  })

  it('count·assert·time·trace', async () => {
    const logs = await logsOf(`
console.count()
console.count('x')
console.count()
console.countReset()
console.count()
console.assert(true, 'no')
console.assert(false, 'bad', { n: 1 })
console.time('t')
console.timeEnd('t')
console.trace('here')
`)

    expect(logs.map(({ text }) => text.replace(/[\d.]+ms/, 'Nms'))).toEqual([
      'default: 1',
      'x: 1',
      'default: 2',
      'default: 1',
      'Assertion failed: bad { n: 1 }',
      't: Nms',
      'Trace: here\n    at 11:9',
    ])
    expect(logs[4]?.level).toBe('error')
  })

  it('some names have nothing to draw, and calling them does nothing', async () => {
    expect(
      await textsOf(`
console.clear()
console.timeStamp('a')
console.profile()
console.profileEnd()
console.dirxml({ a: 1 })
`),
    ).toEqual(['{ a: 1 }'])
  })
})

describe('text of Firestore values', () => {
  it('a document is { id, path, data }, and the document ID shows even with an `id` field', async () => {
    expect(
      await textsOf(`
const snap = await db.collection('users').get()
console.log(snap)
console.log(snap.docs[0])
console.log([snap.docs[1]])
console.log(await db.doc('users/none').get())
`),
    ).toEqual([
      'QuerySnapshot(size=2)',
      "{ id: 'u1', path: 'users/u1', data: { id: 'own', n: 1 } }",
      "[ { id: 'u2', path: 'users/u2', data: { n: 2 } } ]",
      'DocumentSnapshot(users/none, missing)',
    ])
  })

  it('queries, references, writes and aggregations are labels, not the internals of the SDK', async () => {
    const logs = await textsOf(`
console.log(db)
console.log(db.collection('users').where('n', '>', 1))
console.log(db.doc('users/u1'), db.collection('users/u1/posts'), db.collectionGroup('posts'))
console.log(db.batch(), db.collection('users').count())
console.log(await db.collection('users').count().get())
console.log(await db.doc('users/u1').set({ n: 1 }))
console.log(FieldValue.serverTimestamp(), FieldValue.increment(1), FieldValue.arrayUnion('a'))
console.log({ at: new Timestamp(0, 1000), where: new GeoPoint(1, 2), v: FieldValue.vector([1, 2]) })
`)

    expect(logs).toEqual([
      'Firestore',
      'Query(users)',
      'DocumentReference(users/u1) CollectionReference(users/u1/posts) CollectionGroup(posts)',
      'WriteBatch AggregateQuery(users)',
      '{ count: 7 }',
      'WriteResult(2026-12-16T00:00:00Z)',
      "FieldValue.serverTimestamp() FieldValue.increment(1) FieldValue.arrayUnion('a')",
      [
        '{',
        '  at: Timestamp(1970-01-01T00:00:00.000001Z),',
        '  where: GeoPoint(1, 2),',
        '  v: VectorValue([ 1, 2 ])',
        '}',
      ].join('\n'),
    ])
  })

  it('vector search, streams and spread documents do not spill the client and buffers inside', async () => {
    const logs = await textsOf(`
const near = db.collection('users').findNearest({ vectorField: 'v', queryVector: [1, 2], limit: 2, distanceMeasure: 'EUCLIDEAN' })
console.log(near, await near.get())
console.log(db.collection('users').stream())
const snap = await db.collection('users').get()
console.log({ id: 'x', ...snap.docs[0] })
console.log(new URL('https://example.com/a'))
`)

    expect(logs[0]).toBe('VectorQuery(users) VectorQuerySnapshot(size=2)')
    expect(logs[1]).toBe('Stream')
    expect(logs[2]).toContain('_serializer: Serializer')
    expect(logs[2]).not.toContain('_clientPool')
    expect(logs[2]).not.toContain('createDocumentReference')
    expect(logs[3]).toBe('https://example.com/a')
  })

  it('pipelines: the names of the stages, the number of results, and a single result like a document', async () => {
    expect(
      await textsOf(`
const pipeline = db.pipeline().collection('users').where(field('n').greaterThan(0)).limit(1)
console.log(pipeline, field('n'))
const snap = await pipeline.execute()
console.log(snap)
console.log(snap.results)
console.table(snap)
`),
    ).toEqual([
      'Pipeline(collection → where → limit) Field(n)',
      'PipelineSnapshot(results=1)',
      "[ { id: 'u1', path: 'users/u1', data: { n: 1 } } ]",
      '(index)  n\nu1       1',
    ])
  })
})

describe('logged errors', () => {
  it('only positions in the editor, without the runner, the bundle or blob URLs', async () => {
    const [helper, sdk] = await textsOf(`
function read() {
  return null.x
}
try { read() } catch (e) { console.error('failed', e) }
try { db.doc('users') } catch (e) { console.error(e) }
`)

    expect(helper).toBe(
      "failed TypeError: Cannot read properties of null (reading 'x')\n    at read (3:15)\n    at 5:7",
    )
    expect(sdk).toMatch(/^Error: Value for argument "documentPath"[^\n]*\n {4}at 6:10$/)
  })

  it('also strips a stack logged as text (e.stack)', async () => {
    expect(await textsOf(`try { null.x } catch (e) { console.error('failed: ' + e.stack) }`)).toEqual([
      "failed: TypeError: Cannot read properties of null (reading 'x')\n    at 1:12",
    ])
  })

  it('the cause and inner errors follow, and it ends even when they point at each other', async () => {
    const [cause, all, loop] = await textsOf(`
console.log(new Error('outer', { cause: new TypeError('inner') }))
console.log(new AggregateError([new Error('one'), 'two'], 'all'))
const a = new Error('a')
a.cause = new Error('b', { cause: a })
console.log(a)
`)

    expect(cause).toBe('Error: outer\n    at 2:13\nCaused by: TypeError: inner\n      at 2:41')
    expect(all).toBe("AggregateError: all\n    at 3:13\n  [0] Error: one\n      at 3:33\n  [1] 'two'")
    expect(loop).toBe('Error: a\n    at 4:11\nCaused by: Error: b\n      at 5:11')
  })

  it('an error from Google starts with its status and has no request internals (metadata …)', async () => {
    const { logs } = await runJsQuery({
      code: `try { await db.doc('users/none').update({ a: 1 }) } catch (e) { console.log(e) }`,
      target: TARGET,
      answer: () => googleError(404, 'NOT_FOUND', 'No document to update'),
    })

    expect(logs[0]?.text).toMatch(/^Error: 5 NOT_FOUND: No document to update\n {4}at 1:\d+$/)
  })

  it('shows extra fields attached to an error', async () => {
    expect(await textsOf(`console.log(Object.assign(new Error('x'), { userId: 5 }))`)).toEqual([
      'Error: x\n    at 1:27 { userId: 5 }',
    ])
  })
})

describe('when logs are sent', () => {
  it('with long synchronous code right after a log, the lines before it go out first', async () => {
    let seen = 0
    let seenAt = 0

    await runJsQuery({
      code: `
for (let i = 0; i < 250; i++) console.log('line', i)
const t = performance.now()
while (performance.now() - t < 1500) {}
`,
      target: TARGET,
      answer,
      onLogs: (logs) => {
        seen += logs.length
        seenAt = seen === 250 ? performance.now() : seenAt
      },
    })

    expect(seen).toBe(250)
    expect(performance.now() - seenAt).toBeGreaterThan(1000)
  })

  it('sends a flood of lines in batches, not one by one, and gives only the number of lines beyond the limit', async () => {
    let batches = 0
    const { logs, dropped } = await runJsQuery({
      code: `for (let i = 0; i < 20000; i++) console.log(i)`,
      target: TARGET,
      answer,
      onLogs: () => {
        batches += 1
      },
    })

    expect(logs.length + dropped).toBe(20_000)
    expect(logs.length).toBeLessThanOrEqual(5_000)
    expect(batches).toBeLessThan(1_000)
  })
})
