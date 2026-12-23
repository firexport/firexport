import { beforeAll, describe, expect, it } from 'vitest'

import type { JsQueryHttpRequest, JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import type { ParsedFirestoreFetch } from '../entrypoints/background/google/firestoreFetch'
import { googleError, json, prepareJsQueryBundle, runJsQuery } from './helpers/jsQueryHarness'
import type { JsQueryAnswer } from './helpers/jsQueryHarness'

// The spec of how return values are converted (scripts/jsquery/encode.ts). Runs the real bundle the way the Worker does
// and answers with fake responses (test/helpers/jsQueryHarness.ts). It checks:
//  - Whether Firestore values arrive intact: integers beyond 2^53, nanoseconds, references to another database, the
//    BSON values of Enterprise.
//  - Whether no return value exposes the internals of the SDK: queries, batches and transactions that were not called
//    are labels.
//  - Whether a pipeline that was not called is called if it only reads, and not sent if it has a writing stage.
//  - Whether arrays with holes, cycles, endless generators and objects that point at each other also give a value the
//    screen can draw.
// The shape on the screen is covered by test/jsQuery.present.test.ts and file rows by test/jsQuery.rows.test.ts.

const TARGET = { projectId: 'firexport-test', databaseId: '(default)' }
const DATABASE = 'projects/firexport-test/databases/(default)'
const OTHER_DATABASE = 'projects/firexport-test/databases/other'
const NOW = '2026-12-16T00:00:00.123456Z'

type Fields = Record<string, unknown>

function doc(path: string, fields: Fields, database = DATABASE) {
  return { name: `${database}/documents/${path}`, fields, createTime: NOW, updateTime: NOW }
}

const NAMED = [doc('users/u1', { name: { stringValue: 'kim' } }), doc('users/u2', { name: { stringValue: 'lee' } })]

/**
 * Answers every query and pipeline with `docs`. When asked for a single document, answers with the one of that name, or
 * that it is missing.
 */
function answering(docs: ReturnType<typeof doc>[]): JsQueryAnswer {
  return (request: JsQueryHttpRequest, parsed: ParsedFirestoreFetch) => {
    switch (parsed.rpc) {
      case 'runQuery':
        return json([...docs.map((document) => ({ readTime: NOW, document })), { readTime: NOW }])
      case 'batchGet': {
        const { documents } = JSON.parse(request.body ?? '{}') as { documents: string[] }

        return json(
          documents.map((name) => {
            const found = docs.find((document) => document.name === name)

            return found === undefined ? { missing: name, readTime: NOW } : { found, readTime: NOW }
          }),
        )
      }
      case 'runAggregationQuery':
        return json([{ result: { aggregateFields: { aggregate_0: { integerValue: '7' } } }, readTime: NOW }])
      case 'executePipeline':
        return json([{ results: docs, executionTime: NOW }])
      case 'commit':
        return json({ writeResults: [{ updateTime: NOW }], commitTime: NOW })
      case 'beginTransaction':
        return json({ transaction: 'dA==' })
    }

    return googleError(404, 'NOT_FOUND', 'no fake for this request')
  }
}

async function run(code: string, docs = NAMED, target = TARGET) {
  return runJsQuery({ code, target, answer: answering(docs) })
}

/** The value of a run that ended well. */
async function returned(code: string, docs = NAMED, target = TARGET): Promise<any> {
  const { outcome } = await run(code, docs, target)

  if (!outcome.ok) {
    throw new Error(`the run failed: ${JSON.stringify(outcome.error)}`)
  }

  return outcome.value
}

function label(text: string): JsValue {
  return { $fx: 'label', text }
}

beforeAll(async () => {
  await prepareJsQueryBundle()
}, 60_000)

describe('Firestore values', () => {
  it('integers beyond 2^53 are exactly as stored, in fields and inside arrays and maps', async () => {
    const value = await returned("return db.collection('users').get()", [
      doc('users/u1', {
        big: { integerValue: '9007199254740993' },
        min: { integerValue: '-9223372036854775808' },
        safe: { integerValue: '9007199254740991' },
        list: { arrayValue: { values: [{ integerValue: '9007199254740995' }] } },
        map: { mapValue: { fields: { n: { integerValue: '9007199254740997' } } } },
      }),
    ])

    expect(value.docs[0].data).toEqual({
      big: { $fx: 'bigint', value: '9007199254740993' },
      min: { $fx: 'bigint', value: '-9223372036854775808' },
      safe: 9007199254740991,
      list: [{ $fx: 'bigint', value: '9007199254740995' }],
      map: { n: { $fx: 'bigint', value: '9007199254740997' } },
    })
  })

  it('timestamps keep nanoseconds and are not rounded to seconds', async () => {
    const value = await returned(
      "const d = await db.doc('users/u1').get(); return { field: d.data().at, created: d.createTime, doc: d }",
      [doc('users/u1', { at: { timestampValue: '2024-12-31T23:59:59.999999Z' } })],
    )

    expect(value.field.iso).toBe('2024-12-31T23:59:59.999999Z')
    expect(value.created.iso).toBe(NOW)
    expect(value.doc.data.at.iso).toBe('2024-12-31T23:59:59.999999Z')
    expect(value.doc.updateTime).toBe(NOW)
  })

  it('references and documents of another database carry that database, and those of this database do not', async () => {
    const value = await returned("return db.doc('users/u1').get()", [
      doc('users/u1', {
        there: { referenceValue: `${OTHER_DATABASE}/documents/users/x` },
        here: { referenceValue: `${DATABASE}/documents/users/x` },
      }),
    ])

    expect(value).not.toHaveProperty('database')
    expect(value.data).toEqual({
      there: { $fx: 'documentReference', path: 'users/x', database: OTHER_DATABASE },
      here: { $fx: 'documentReference', path: 'users/x' },
    })

    const other = await returned("return getFirestore('other').doc('users/u1').get()", [
      doc('users/u1', {}, OTHER_DATABASE),
    ])

    expect(other.database).toBe(OTHER_DATABASE)
  })

  it('BSON values of Enterprise are the stored maps as they are', async () => {
    const value = await returned(
      "const d = await db.doc('users/u1').get(); return { doc: d.ref.path, data: d.data(), raw: d }",
      [
        doc('users/u1', {
          int: { mapValue: { fields: { __int__: { integerValue: '3' } } } },
          oid: { mapValue: { fields: { __oid__: { stringValue: '507f1f77bcf86cd799439011' } } } },
        }),
      ],
    )
    const stored = { int: { __int__: 3 }, oid: { __oid__: '507f1f77bcf86cd799439011' } }

    expect(value.data).toEqual(stored)
    expect(value.raw.data).toEqual(stored)
  })

  it('with a converter, the value is the one the converter gave', async () => {
    const value = await returned(
      [
        'class User { constructor(name) { this.name = name } }',
        "return db.collection('users').withConverter({",
        '  toFirestore: (user) => ({ ...user }),',
        '  fromFirestore: (snap) => new User(snap.data().name.toUpperCase()),',
        '}).get()',
      ].join('\n'),
    )

    expect(value.docs[0].data).toEqual({ $fx: 'object', className: 'User', value: { name: 'KIM' } })
  })

  it('a missing document is a document without a value', async () => {
    const value = await returned("return db.getAll(db.doc('users/u1'), db.doc('users/gone'))")

    expect(value.map((item: any) => [item.id, item.exists, item.data])).toEqual([
      ['u1', true, { name: 'kim' }],
      ['gone', false, null],
    ])
  })

  it('the result of a vector search is a query result too', async () => {
    const value = await returned(
      "return db.collection('users').findNearest({ vectorField: 'v', queryVector: [1, 0], limit: 2, distanceMeasure: 'EUCLIDEAN' }).get()",
    )

    expect(value).toMatchObject({ $fx: 'querySnapshot', size: 2 })
    expect(value.docs.map((item: any) => item.id)).toEqual(['u1', 'u2'])
  })

  it('docChanges() gives the type, the document and the position', async () => {
    const value = await returned("return (await db.collection('users').get()).docChanges()")

    expect(value[0]).toMatchObject({ type: 'added', oldIndex: -1, newIndex: 0, doc: { $fx: 'document', id: 'u1' } })
  })

  it('fields can be read even in a document spread without .data() (`{ id, ...d }`), and the converter of the SDK does not get out', async () => {
    const [value] = await returned("return (await db.collection('users').get()).docs.map((d) => ({ id: d.id, ...d }))")

    expect(value).toMatchObject({ id: 'u1', _fieldsProto: { name: 'kim' } })
    expect(value).not.toHaveProperty('_serializer')
  })
})

describe('internals of the SDK', () => {
  it('queries and write batches that were not called are labels', async () => {
    const value = await returned(
      [
        "const users = db.collection('users')",
        'return {',
        "  query: users.where('n', '>', 1),",
        "  group: db.collectionGroup('orders'),",
        '  count: users.count(),',
        '  collection: users,',
        '  batch: db.batch(),',
        '  writer: db.bulkWriter(),',
        '  db,',
        '  sentinel: FieldValue.serverTimestamp(),',
        '  stream: users.stream(),',
        '}',
      ].join('\n'),
    )

    expect(value).toEqual({
      query: label('Query(users)'),
      group: label('CollectionGroup(orders)'),
      count: label('AggregateQuery(users)'),
      collection: { $fx: 'collectionReference', path: 'users' },
      batch: expect.objectContaining({ $fx: 'label' }),
      writer: label('BulkWriter'),
      db: label('Firestore'),
      sentinel: label('FieldValue.serverTimestamp()'),
      stream: label('Stream'),
    })
  })

  it('a transaction returned from a transaction is a label too, a common form of a one-line arrow function that writes', async () => {
    const { outcome } = await runJsQuery({
      code: "return db.runTransaction(async (tx) => tx.set(db.doc('users/u1'), { a: 1 }))",
      target: TARGET,
      answer: answering(NAMED),
    })

    expect(outcome).toMatchObject({ ok: true, value: label('Transaction') })
  })
})

describe('pipelines that were not called', () => {
  it("one that only reads is called and gives its result, as written in the console's editor (with just `return` added)", async () => {
    const { outcome, requests } = await run("return db.pipeline().collection('users').where(field('n').greaterThan(0))")

    expect(requests.map((request) => /:(\w+)/.exec(new URL(request.url).pathname)?.[1])).toEqual(['executePipeline'])
    expect(outcome).toMatchObject({
      ok: true,
      value: { $fx: 'pipelineSnapshot', results: [{ id: 'u1' }, { id: 'u2' }] },
    })
  })

  it('one with a writing stage is not sent, even when the stage is in a pipeline inside it', async () => {
    for (const code of [
      "return db.pipeline().collection('users').delete()",
      "return db.pipeline().collection('users').update(constant(1).as('n'))",
      "return db.pipeline().collection('users').union(db.pipeline().collection('users').delete())",
      "return db.pipeline().collection('users').rawStage('delete_all', [])",
      "return { later: db.pipeline().collection('users') }",
    ]) {
      const { outcome, requests } = await run(code)

      expect(requests, code).toEqual([])
      expect(JSON.stringify(outcome), code).toContain('Pipeline(collection')
    }
  })
})

describe('Promises inside values', () => {
  it('awaits those inside arrays, objects and Maps, as when `docs.map(async …)` is returned as is', async () => {
    const value = await returned(
      [
        "const snap = await db.collection('users').get()",
        'return {',
        '  names: snap.docs.map(async (d) => (await d.ref.get()).get("name")),',
        "  count: db.collection('users').count().get(),",
        '  map: new Map([["a", Promise.resolve([Promise.resolve(1)])]]),',
        '}',
      ].join('\n'),
    )

    expect(value).toEqual({
      names: ['kim', 'lee'],
      count: { $fx: 'aggregate', data: { count: 7 } },
      map: { $fx: 'map', entries: [['a', [1]]] },
    })
  })

  it('a rejection is an error of the run', async () => {
    const { outcome } = await run("return [1, (async () => { throw new TypeError('boom') })()]")

    expect(outcome).toMatchObject({ ok: false, error: { kind: 'exception', name: 'TypeError', message: 'boom' } })
  })
})

describe('JS values', () => {
  it('an empty slot of an array with holes is a value too, but only the filled slots are given for a very long and empty one', async () => {
    const value = await returned(
      'const a = [1]; a[2] = 3; const far = []; far[200000000] = "x"; far[5] = "y"; return { a, far }',
    )

    expect(value.a).toEqual([1, { $fx: 'undefined' }, 3])
    expect(value.far).toEqual({
      $fx: 'map',
      entries: [
        ['5', 'y'],
        ['200000000', 'x'],
      ],
    })
  })

  it('a Map keeps its order, and keys that are not strings become text too', async () => {
    const value = await returned(
      "return new Map([['2021', 5], ['2023', 9], [['a', 'b'], 1], [db.doc('users/u1'), 2], [Timestamp.fromMillis(0), 3]])",
    )

    expect(value).toEqual({
      $fx: 'map',
      entries: [
        ['2021', 5],
        ['2023', 9],
        ['["a","b"]', 1],
        ['users/u1', 2],
        ['1970-01-01T00:00:00Z', 3],
      ],
    })
  })

  it('an iterator becomes an array, and an endless one stops at 10,000 items', async () => {
    const value = await returned(
      [
        'const m = new Map([["a", 1], ["b", 2]])',
        'function* forever() { let n = 0; while (true) yield n++ }',
        'return { keys: m.keys(), forever: forever() }',
      ].join('\n'),
    )

    expect(value.keys).toEqual(['a', 'b'])
    expect(value.forever).toHaveLength(10_001)
    expect(value.forever.at(-1)).toEqual({ $fx: 'truncated' })
  })

  it('reads the values of an iterator only once, awaiting Promises inside and keeping the values after it is done', async () => {
    const value = await returned(
      [
        'function* later() { yield Promise.resolve(1); yield db.doc("users/u1").get() }',
        'const doc = (await returnedLater()) ?? null',
        'async function returnedLater() { return null }',
        'return { later: later(), again: new Map([["a", Promise.resolve(2)]]).values(), doc }',
      ].join('\n'),
    )

    expect(value.later[0]).toBe(1)
    expect(value.later[1]).toMatchObject({ $fx: 'document', id: 'u1' })
    expect(value.again).toEqual([2])
  })

  it('iterators of Map and Set are not cut because they end, and the objects inside stay as they are', async () => {
    const value = await returned(
      "return new Map(Array.from({ length: 12000 }, (_, i) => ['u' + i, { id: 'u' + i, n: i }])).values()",
    )

    expect(value).toHaveLength(12_000)
    expect(value.at(-1)).toEqual({ id: 'u11999', n: 11_999 })
  })

  it('a sparsely filled array gives only its filled slots instead of listing thousands of empty ones', async () => {
    expect(await returned('const a = []; a[5000] = "x"; return a')).toEqual({ $fx: 'map', entries: [['5000', 'x']] })
  })

  it('the stack of a returned error has the positions of the editor', async () => {
    const value = await returned("const e = new Error('x'); return { e, text: e.stack }")

    expect(JSON.stringify(value)).not.toMatch(/blob:|__fx|importScripts/)
    expect(value.text).toContain('at 1:11')
  })

  it('binary values are bytes and arrays of numbers are numbers. Wrapped primitives are primitives', async () => {
    const value = await returned(
      [
        'return {',
        '  u8: new Uint8Array([1, 2]), buffer: Buffer.from([1, 2]), ab: new Uint8Array([1, 2]).buffer,',
        '  f32: new Float32Array([1.5]), big: new BigInt64Array([3n]),',
        '  str: new String("s"), num: new Number(1),',
        '}',
      ].join('\n'),
    )
    const bytes = { $fx: 'bytes', base64: 'AQI=' }

    expect(value).toEqual({
      u8: bytes,
      buffer: bytes,
      ab: bytes,
      f32: [1.5],
      big: [{ $fx: 'bigint', value: '3' }],
      str: 's',
      num: 1,
    })
  })

  it('a class instance with toJSON gives its result, and regular expressions and URLs are text', async () => {
    const value = await returned(
      [
        'class Money { constructor(n) { this.n = n } toJSON() { return { krw: this.n } } }',
        'return { money: new Money(5), re: /a"b/g, url: new URL("https://x.y/z"), date: new Date(0) }',
      ].join('\n'),
    )

    expect(value).toEqual({
      money: { krw: 5 },
      re: label('/a"b/g'),
      url: label('https://x.y/z'),
      date: { $fx: 'date', iso: '1970-01-01T00:00:00.000Z' },
    })
  })

  it('keys called `$fx` and `__proto__` are user data too', async () => {
    const value = await returned(
      'return { plain: { $fx: "querySnapshot" }, proto: JSON.parse(\'{"__proto__": {"x": 1}, "a": 2}\') }',
    )

    expect(value.plain).toEqual({ $fx: 'object', className: 'Object', value: { $fx: 'querySnapshot' } })
    expect(Object.keys(value.proto)).toEqual(['__proto__', 'a'])
  })

  it('so is `$fx` in document fields, whether in a map inside the document or at the top level', async () => {
    const value = await returned("return db.collection('users').get()", [
      doc('users/u1', { m: { mapValue: { fields: { $fx: { stringValue: 'document' } } } } }),
      doc('users/u2', { $fx: { stringValue: 'tv' } }),
    ])

    expect(value.docs[0].data.m).toEqual({ $fx: 'object', className: 'Object', value: { $fx: 'document' } })
    expect(value.docs[1].data).toEqual({ $fx: 'object', className: 'Object', value: { $fx: 'tv' } })
  })

  it('marks a value that points back to its own ancestor and stops there, while an object that appears twice side by side arrives both times', async () => {
    const value = await returned('const a = { n: 1 }; a.self = a; const b = { x: 1 }; return { a, one: b, two: b }')

    expect(value).toEqual({ a: { n: 1, self: { $fx: 'circular' } }, one: { x: 1 }, two: { x: 1 } })
  })

  it('objects that point at each other end too, keeping the shallow side and cutting the deep one', async () => {
    const value = await returned(
      [
        'const users = Array.from({ length: 40 }, (_, i) => ({ id: "u" + i, teams: [] }))',
        'const teams = Array.from({ length: 10 }, (_, i) => ({ id: "t" + i, users: [] }))',
        'users.forEach((u, i) => [0, 1, 2].forEach((k) => { const t = teams[(i + k) % 10]; u.teams.push(t); t.users.push(u) }))',
        'return users',
      ].join('\n'),
    )

    expect(value).toHaveLength(40)
    expect(value.every((user: any) => user.teams.length === 3 && user.teams[0].users.length === 12)).toBe(true)
    expect(JSON.stringify(value)).toContain('"truncated"')
  }, 20_000)

  it('does not cut rows joined over two levels either: order → customer → company', async () => {
    const value = await returned(
      [
        "const companies = Array.from({ length: 20 }, (_, i) => Object.fromEntries(Array.from({ length: 15 }, (_, j) => ['c' + j, i])))",
        'const customers = Array.from({ length: 500 }, (_, i) => ({ id: i, company: companies[i % 20] }))',
        'return Array.from({ length: 30000 }, (_, i) => ({ id: i, customer: customers[i % 500] }))',
      ].join('\n'),
    )

    expect(value.filter((row: any) => typeof row.customer.company?.c14 !== 'number')).toEqual([])
  }, 20_000)

  it('does not cut many rows that point at the same object, as when joined rows point at the same customer', async () => {
    const value = await returned(
      [
        'const buyer = { name: "kim", address: { zip: "1", city: "seoul" } }',
        'return Array.from({ length: 20000 }, (_, i) => ({ i, buyer }))',
      ].join('\n'),
    )

    expect(value).toHaveLength(20_000)
    expect(value.at(-1)).toEqual({ i: 19_999, buyer: { name: 'kim', address: { zip: '1', city: 'seoul' } } })
  }, 20_000)
})
