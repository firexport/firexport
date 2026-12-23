import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  cutExplain,
  EXPLAIN_MEMBER,
  explainRpcOf,
  hasExplainMember,
  loadExplain,
  ownExplainOf,
} from '../entrypoints/app.content/firestore/jsQuery/explainWire'
import type { JsQueryHttpRequest } from '../entrypoints/app.content/firestore/jsQuery/protocol'

// The spec of stage 0 of the script's query explain (2026-12-19): attach the explain option (loadExplain), strip only
// the explanation member from the response (cutExplain), and verify the cut
// (app.content/firestore/jsQuery/explainWire.ts). It protects one thing: **the text the SDK receives is the same as
// when no explanation was attached.** The text shape of the responses is that of the real server,
// `[{\n  …\n}\n,\r\n{\n  …\n}\n]` (the original text in test/fixtures/execute-pipeline, measured 2026-09-24).

const BASE = 'https://firestore.googleapis.com/v1/projects/firexport-test/databases/%28default%29/documents'

function post(rpc: string, body: unknown, path = ''): JsQueryHttpRequest {
  return {
    url: `${BASE}${path}:${rpc}`,
    method: 'POST',
    headers: { 'x-goog-api-client': 'gax' },
    body: JSON.stringify(body),
  }
}

const QUERY = { structuredQuery: { from: [{ collectionId: 'orders' }], limit: 50 } }
const AGGREGATION = {
  structuredAggregationQuery: {
    structuredQuery: { from: [{ collectionId: 'orders' }] },
    aggregations: [{ alias: 'aggregate_0', count: {} }],
  },
}
const stage = (name: string, args: unknown[] = []) => ({ name, args })
const pipeline = (stages: unknown[], options?: unknown) => ({
  database: 'projects/firexport-test/databases/(default)',
  structuredPipeline: { pipeline: { stages }, ...(options === undefined ? {} : { options }) },
})
const READ_PIPELINE = pipeline(
  [stage('collection', [{ referenceValue: '/orders' }]), stage('limit', [{ integerValue: '5' }])],
  {},
)

const bodyOf = (request: JsQueryHttpRequest | null) => JSON.parse(request?.body ?? 'null')

describe('Attaching: loadExplain', () => {
  it('adds explainOptions.analyze to queries and aggregations and leaves the rest of the body, the URL and the headers alone', () => {
    const query = post('runQuery', { ...QUERY, readTime: '2026-12-19T00:00:00Z' }, '/users/u1')
    const loaded = loadExplain(query, false)

    expect(bodyOf(loaded)).toEqual({ ...QUERY, readTime: '2026-12-19T00:00:00Z', explainOptions: { analyze: true } })
    expect(loaded).toMatchObject({ url: query.url, method: 'POST', headers: query.headers })
    expect(bodyOf(loadExplain(post('runAggregationQuery', AGGREGATION), false))).toEqual({
      ...AGGREGATION,
      explainOptions: { analyze: true },
    })
  })

  it('also attaches to reads inside a transaction and leaves the transaction field alone', () => {
    expect(bodyOf(loadExplain(post('runQuery', { ...QUERY, transaction: 'dHg=' }), false))).toEqual({
      ...QUERY,
      transaction: 'dHg=',
      explainOptions: { analyze: true },
    })
    expect(bodyOf(loadExplain(post('runQuery', { ...QUERY, newTransaction: { readOnly: {} } }), false))).toEqual({
      ...QUERY,
      newTransaction: { readOnly: {} },
      explainOptions: { analyze: true },
    })
  })

  it('adds mode: analyze of options.explain_options to a reading pipeline, in the Value shape the SDK sends, and leaves existing options alone', () => {
    const loaded = bodyOf(
      loadExplain(
        post(
          'executePipeline',
          pipeline(READ_PIPELINE.structuredPipeline.pipeline.stages, { index_mode: { stringValue: 'recommended' } }),
        ),
        true,
      ),
    )

    expect(loaded.structuredPipeline.options).toEqual({
      index_mode: { stringValue: 'recommended' },
      explain_options: { mapValue: { fields: { mode: { stringValue: 'analyze' } } } },
    })
    expect(loaded.structuredPipeline.pipeline).toEqual(READ_PIPELINE.structuredPipeline.pipeline)
    expect(loaded.database).toBe('projects/firexport-test/databases/(default)')
    // Also in a request that had no options field.
    expect(
      bodyOf(loadExplain(post('executePipeline', pipeline(READ_PIPELINE.structuredPipeline.pipeline.stages)), true))
        .structuredPipeline.options,
    ).toEqual({
      explain_options: { mapValue: { fields: { mode: { stringValue: 'analyze' } } } },
    })
  })

  it('only requests that fit the edition: queries and aggregations on Standard, pipelines on Enterprise, all three when unknown', () => {
    const query = post('runQuery', QUERY)
    const aggregation = post('runAggregationQuery', AGGREGATION)
    const pipe = post('executePipeline', READ_PIPELINE)

    expect([query, aggregation, pipe].map((request) => loadExplain(request, false) !== null)).toEqual([
      true,
      true,
      false,
    ])
    expect([query, aggregation, pipe].map((request) => loadExplain(request, true) !== null)).toEqual([
      false,
      false,
      true,
    ])
    expect([query, aggregation, pipe].map((request) => loadExplain(request, null) !== null)).toEqual([true, true, true])
  })

  it('does not attach to a pipeline with a writing or unknown stage, looking even into subpipelines inside expressions', () => {
    const source = stage('collection', [{ referenceValue: '/orders' }])

    for (const name of ['delete', 'update', 'insert', 'upsert', 'brand_new_stage']) {
      expect(loadExplain(post('executePipeline', pipeline([source, stage(name)])), true)).toBeNull()
    }

    const nested = stage('add_fields', [
      { mapValue: { fields: { x: { pipelineValue: { stages: [source, stage('delete')] } } } } },
    ])

    expect(loadExplain(post('executePipeline', pipeline([source, nested])), true)).toBeNull()
    expect(loadExplain(post('executePipeline', pipeline([])), true)).toBeNull()
  })

  it('does not attach to a request that already has an explain option, so an explain set by the code goes out as requested', () => {
    expect(loadExplain(post('runQuery', { ...QUERY, explainOptions: { analyze: true } }), false)).toBeNull()
    expect(loadExplain(post('runQuery', { ...QUERY, explainOptions: {} }), false)).toBeNull()
    expect(loadExplain(post('runQuery', { ...QUERY, explain_options: { analyze: false } }), false)).toBeNull()
    expect(loadExplain(post('runAggregationQuery', { ...AGGREGATION, explainOptions: {} }), false)).toBeNull()
    expect(
      loadExplain(
        post(
          'executePipeline',
          pipeline(READ_PIPELINE.structuredPipeline.pipeline.stages, {
            explain_options: { mapValue: { fields: { mode: { stringValue: 'explain' } } } },
          }),
        ),
        true,
      ),
    ).toBeNull()
  })

  it('does not attach to writes, document reads, lists or an unreadable body', () => {
    expect(loadExplain(post('commit', { writes: [{ delete: 'x' }] }), null)).toBeNull()
    expect(loadExplain(post('batchWrite', { writes: [] }), null)).toBeNull()
    expect(loadExplain(post('batchGet', { documents: [] }), null)).toBeNull()
    expect(loadExplain(post('listCollectionIds', {}), null)).toBeNull()
    expect(loadExplain(post('beginTransaction', {}), null)).toBeNull()
    expect(loadExplain({ url: `${BASE}/users/u1`, method: 'GET', headers: {} }, null)).toBeNull()
    expect(loadExplain({ url: `${BASE}/users`, method: 'GET', headers: {} }, null)).toBeNull()
    expect(
      loadExplain({ url: `${BASE}/users/u1`, method: 'PATCH', headers: {}, body: '{"fields":{}}' }, null),
    ).toBeNull()
    expect(loadExplain({ url: `${BASE}/users/u1`, method: 'DELETE', headers: {} }, null)).toBeNull()
    expect(loadExplain({ ...post('runQuery', QUERY), body: '{not json' }, null)).toBeNull()
    expect(loadExplain({ ...post('runQuery', QUERY), body: undefined }, null)).toBeNull()
    expect(loadExplain({ ...post('runQuery', QUERY), body: '[]' }, null)).toBeNull()
    // Not a shape the SDK produces.
    expect(loadExplain(post('runQuery', { structured_query: QUERY.structuredQuery }), null)).toBeNull()
    expect(
      loadExplain(
        post('executePipeline', { structuredPipeline: { pipeline: { stages: [stage('collection')] }, options: [] } }),
        null,
      ),
    ).toBeNull()
    expect(
      loadExplain(
        { url: 'https://example.com/x:runQuery', method: 'POST', headers: {}, body: JSON.stringify(QUERY) },
        null,
      ),
    ).toBeNull()
  })

  it('the body with the option is the same text even after the wall rewrites it, because it is JSON that was parsed and written again', () => {
    const loaded = loadExplain(
      post('runQuery', { structuredQuery: { where: { fieldFilter: { value: { doubleValue: -0 } } } } }),
      null,
    )

    expect(JSON.stringify(JSON.parse(loaded?.body ?? ''))).toBe(loaded?.body)
  })
})

describe('explain set by the code: ownExplainOf', () => {
  it('tells one that also executes from one that only looks at the plan', () => {
    expect(ownExplainOf(post('runQuery', QUERY))).toBeNull()
    expect(ownExplainOf(post('runQuery', { ...QUERY, explainOptions: { analyze: true } }))).toBe('analyze')
    expect(ownExplainOf(post('runQuery', { ...QUERY, explainOptions: {} }))).toBe('plan')
    expect(ownExplainOf(post('runQuery', { ...QUERY, explainOptions: { analyze: false } }))).toBe('plan')
    expect(ownExplainOf(post('runAggregationQuery', { ...AGGREGATION, explainOptions: { analyze: true } }))).toBe(
      'analyze',
    )
    expect(ownExplainOf(post('executePipeline', READ_PIPELINE))).toBeNull()

    const explain = (mode: string) => ({ explain_options: { mapValue: { fields: { mode: { stringValue: mode } } } } })
    const stages = READ_PIPELINE.structuredPipeline.pipeline.stages

    expect(ownExplainOf(post('executePipeline', pipeline(stages, explain('analyze'))))).toBe('analyze')
    expect(ownExplainOf(post('executePipeline', pipeline(stages, explain('explain'))))).toBe('plan')
    expect(ownExplainOf(post('commit', { writes: [] }))).toBeNull()
  })

  it('a request we attached to is read as analyze', () => {
    expect(ownExplainOf(loadExplain(post('runQuery', QUERY), null) as JsQueryHttpRequest)).toBe('analyze')
    expect(ownExplainOf(loadExplain(post('executePipeline', READ_PIPELINE), null) as JsQueryHttpRequest)).toBe(
      'analyze',
    )
  })
})

describe('kind of request: explainRpcOf', () => {
  it('only the three that get an explanation', () => {
    expect(explainRpcOf(post('runQuery', QUERY))).toBe('runQuery')
    expect(explainRpcOf(post('runAggregationQuery', AGGREGATION, '/users/u1'))).toBe('runAggregationQuery')
    expect(explainRpcOf(post('executePipeline', READ_PIPELINE))).toBe('executePipeline')
    expect(explainRpcOf(post('commit', {}))).toBeNull()
    // Reading a document whose ID contains `:` is not an RPC.
    expect(explainRpcOf({ url: `${BASE}/users/a:runQuery`, method: 'GET', headers: {} })).toBeNull()
  })
})

// ---------------------------------------------------------------- Cutting

const METRICS = {
  planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(status ASC, __name__ ASC)' }] },
  executionStats: {
    resultsReturned: '2',
    executionDuration: '0.007278s',
    readOperations: '2',
    debugStats: { index_entries_scanned: '2', documents_scanned: '2', billing_details: { documents_billable: '2' } },
  },
}

/** The shape the real server writes: each element indented by two spaces and joined with `}\n,\r\n{`. */
function serverText(elements: unknown[]): string {
  return `[${elements.map((element) => JSON.stringify(element, null, 2)).join('\n,\r\n')}\n]`
}

/**
 * The text with that member added at the end of the last element, which is where the server puts the explanation. It
 * splices characters in (it does not rewrite).
 */
function withMember(text: string, member: string, value: unknown): string {
  const close = text.lastIndexOf('}')
  const indented = JSON.stringify(value, null, 2).replace(/\n/g, '\n  ')

  return `${text.slice(0, close).replace(/\s+$/, '')},\n  "${member}": ${indented}\n${text.slice(close)}`
}

const doc = (id: string, fields: unknown = { n: { integerValue: '1' } }) => ({
  document: {
    name: `projects/firexport-test/databases/(default)/documents/orders/${id}`,
    fields,
    createTime: '2026-09-24T13:37:24.719366Z',
    updateTime: '2026-09-24T13:37:24.719366Z',
  },
  readTime: '2026-12-19T01:02:03.456789Z',
})

/**
 * Builds the response with an explanation from a response without one, cuts it, and checks that the result equals the
 * first text to the byte.
 */
function expectRoundTrip(plain: string, member = 'explainMetrics', value: unknown = METRICS) {
  const cut = cutExplain(withMember(plain, member, value), member)

  expect(cut?.isSound).toBe(true)
  expect(cut?.body).toBe(plain)
  expect(cut?.explains.map((text) => JSON.parse(text))).toEqual([value])
}

describe('Cutting: cutExplain', () => {
  it('cutting the explanation at the end of the last element gives the response without an explanation, to the byte', () => {
    expectRoundTrip(serverText([doc('a'), doc('b')]))
  })

  it('empty result: a single element with only the read time and the explanation', () => {
    expectRoundTrip(serverText([{ readTime: '2026-12-19T01:02:03.456789Z' }]))
  })

  it('offset: an element with the number skipped', () => {
    expectRoundTrip(serverText([{ readTime: '2026-12-19T01:02:03.456789Z', skippedResults: 3 }, doc('a')]))
    expectRoundTrip(serverText([{ readTime: '2026-12-19T01:02:03.456789Z', skippedResults: 3 }]))
  })

  it('aggregation: a single result element', () => {
    expectRoundTrip(
      serverText([
        {
          result: { aggregateFields: { aggregate_0: { integerValue: '1204' } } },
          readTime: '2026-12-19T01:02:03.456789Z',
        },
      ]),
    )
  })

  it('transaction: the first element is the transaction ID', () => {
    expectRoundTrip(serverText([{ transaction: 'CgYKBHRlc3Q=' }, doc('a'), doc('b')]))
    expectRoundTrip(serverText([{ transaction: 'CgYKBHRlc3Q=', readTime: '2026-12-19T01:02:03.456789Z' }]))
  })

  it('10,000 documents: a large response is scanned once too and gives the same text back', () => {
    const elements = Array.from({ length: 10_000 }, (_, index) =>
      doc(`d${index}`, {
        label: { stringValue: `row ${index} "quoted" \\ back` },
        tags: { arrayValue: { values: [{ stringValue: '}],{' }] } },
      }),
    )
    const plain = serverText(elements)

    expect(plain.length).toBeGreaterThan(4_000_000)
    expectRoundTrip(plain)
  })

  it('does not touch explainMetrics inside document values, be it a field name or a string value', () => {
    const tricky = {
      explainMetrics: { mapValue: { fields: { explainMetrics: { stringValue: '"explainMetrics": {"a": 1}' } } } },
      note: { stringValue: 'ends with backslash \\' },
      quote: { stringValue: '\\"explainMetrics\\": {' },
    }
    const plain = serverText([doc('a', tricky), doc('b', tricky)])

    // Without an explanation there is nothing to cut.
    expect(cutExplain(plain, 'explainMetrics')).toBeNull()
    expectRoundTrip(plain)
  })

  it('-0.0 and the digits of large numbers stay as they are, because nothing is rewritten', () => {
    const plain = `[{\n  "document": {\n    "name": "projects/p/databases/(default)/documents/c/a",\n    "fields": {\n      "zero": {\n        "doubleValue": -0.0\n      },\n      "big": {\n        "doubleValue": 1.0E21\n      },\n      "tiny": {\n        "doubleValue": 5e-324\n      },\n      "exact": {\n        "doubleValue": 0.1000000000000000055511151231257827\n      }\n    }\n  },\n  "readTime": "2026-12-19T01:02:03.456789Z"\n}\n]`

    expect(JSON.stringify(JSON.parse(plain))).not.toContain('-0')
    expectRoundTrip(plain)
  })

  it('a response in several chunks: the explanation is in the last chunk and the earlier ones stay as they are (original text of a real response)', () => {
    const text = readFileSync('test/fixtures/execute-pipeline/native-fx-paging-two-chunks.response.json', 'utf8')
    const cut = cutExplain(text, 'explainStats')
    const whole = JSON.parse(text)

    expect(cut?.isSound).toBe(true)
    expect(cut?.explains).toHaveLength(1)
    expect(JSON.parse(cut?.explains[0] ?? '')).toEqual(whole[1].explainStats)
    expect(JSON.parse(cut?.body ?? '')).toEqual([
      whole[0],
      { results: whole[1].results, executionTime: whole[1].executionTime },
    ])
    // Apart from the place that was cut, the characters stay as they are: putting the cut text back into the stripped
    // text gives the original (rewriting would turn `\u003c` into `<`).
    const body = cut?.body ?? ''
    const close = body.lastIndexOf('}')

    expect(
      `${body.slice(0, close).replace(/\s+$/, '')},\n  "explainStats": ${cut?.explains[0]}\n${body.slice(close)}`,
    ).toBe(text)
  })

  it('last chunk of a pipeline: explainStats next to the results and the execution time', () => {
    for (const name of ['native-aggregate', 'native-fx-types']) {
      const text = readFileSync(`test/fixtures/execute-pipeline/${name}.response.json`, 'utf8')
      const cut = cutExplain(text, 'explainStats')
      const whole = JSON.parse(text)
      const { explainStats, ...last } = whole.at(-1)

      expect(cut?.isSound).toBe(true)
      expect(JSON.parse(cut?.explains[0] ?? '')).toEqual(explainStats)
      expect(JSON.parse(cut?.body ?? '')).toEqual([...whole.slice(0, -1), last])
      expect(cutExplain(cut?.body ?? '', 'explainStats')).toBeNull()
    }
  })

  it('the same holds for text joined from a large response received in parts, since the runner cuts after joining the parts', () => {
    const plain = serverText(Array.from({ length: 300 }, (_, index) => doc(`d${index}`)))
    const loaded = withMember(plain, 'explainMetrics', METRICS)
    const parts = [loaded.slice(0, 1000), loaded.slice(1000, loaded.length - 40), loaded.slice(loaded.length - 40)]

    expect(cutExplain(parts.join(''), 'explainMetrics')?.body).toBe(plain)
  })

  it('also in text written on one line: from the comma to the end of the value', () => {
    expect(cutExplain('[{"readTime":"t","explainMetrics":{"a":[1,{"b":"}"}]}}]', 'explainMetrics')).toEqual({
      body: '[{"readTime":"t"}]',
      explains: ['{"a":[1,{"b":"}"}]}'],
      isSound: true,
    })
  })

  it('cuts up to the following comma and whitespace for a first member, and from the preceding comma for a middle one', () => {
    expect(cutExplain('[{"explainMetrics": {"a": 1}, "readTime": "t"}]', 'explainMetrics')).toMatchObject({
      body: '[{"readTime": "t"}]',
      isSound: true,
    })
    expect(cutExplain('[{"a": 1, "explainMetrics": {"a": 1}, "readTime": "t"}]', 'explainMetrics')).toMatchObject({
      body: '[{"a": 1, "readTime": "t"}]',
      isSound: true,
    })
  })

  it('strips all of them when several elements have one, in the order they came', () => {
    const cut = cutExplain('[{"a":1,"explainMetrics":{"n":1}},{"b":2,"explainMetrics":{"n":2}}]', 'explainMetrics')

    expect(cut).toEqual({ body: '[{"a":1},{"b":2}]', explains: ['{"n":1}', '{"n":2}'], isSound: true })
  })

  it('does not cut a response without an explanation, a response that is not an array, or unclosed text', () => {
    expect(cutExplain(serverText([doc('a')]), 'explainMetrics')).toBeNull()
    expect(cutExplain('[]', 'explainMetrics')).toBeNull()
    expect(cutExplain('', 'explainMetrics')).toBeNull()
    expect(cutExplain('{"explainMetrics":{"a":1},"b":2}', 'explainMetrics')).toBeNull()
    expect(
      cutExplain('{"error":{"code":400,"message":"explainMetrics","status":"INVALID_ARGUMENT"}}', 'explainMetrics'),
    ).toBeNull()
    expect(cutExplain('[{"readTime":"t","explainMetrics":{"a":1}}', 'explainMetrics')).toBeNull()
    // The same key at a deeper level.
    expect(cutExplain('[{"document":{"explainMetrics":{"a":1}},"readTime":"t"}]', 'explainMetrics')).toBeNull()
    // The element is not an object.
    expect(cutExplain('[["explainMetrics",{"a":1}]]', 'explainMetrics')).toBeNull()
  })
})

describe('verifying the cut', () => {
  it('does not trust an element with only that member, since cutting would leave an empty element never seen before', () => {
    expect(cutExplain('[{"readTime":"t"},{"explainMetrics":{"a":1}}]', 'explainMetrics')?.isSound).toBe(false)
  })

  it('does not trust the same key twice in one element', () => {
    expect(
      cutExplain('[{"readTime":"t","explainMetrics":{"a":1},"explainMetrics":{"a":2}}]', 'explainMetrics')?.isSound,
    ).toBe(false)
  })

  it('does not trust a cut member that is not an object', () => {
    expect(cutExplain('[{"readTime":"t","explainMetrics":"text"}]', 'explainMetrics')?.isSound).toBe(false)
    expect(cutExplain('[{"readTime":"t","explainMetrics":null}]', 'explainMetrics')?.isSound).toBe(false)
    expect(cutExplain('[{"readTime":"t","explainMetrics":[1]}]', 'explainMetrics')?.isSound).toBe(false)
  })

  it('does not trust an element that cannot be read as JSON', () => {
    expect(cutExplain('[{"readTime":t,"explainMetrics":{"a":1}}]', 'explainMetrics')?.isSound).toBe(false)
    expect(cutExplain('[{"readTime":"t","explainMetrics":{"a":1,}}]', 'explainMetrics')?.isSound).toBe(false)
  })

  it('hasExplainMember reports when the parsed response has the member but the place to cut was not found', () => {
    // Text with the key written using an escape. The server does not write it that way, but once parsed it is the same
    // key.
    const text = '[{"readTime":"t","explain\\u004detrics":{"a":1}}]'

    expect(cutExplain(text, 'explainMetrics')).toBeNull()
    expect(hasExplainMember(JSON.parse(text), 'explainMetrics')).toBe(true)
    expect(hasExplainMember(JSON.parse('[{"readTime":"t"}]'), 'explainMetrics')).toBe(false)
    expect(hasExplainMember({ explainMetrics: {} }, 'explainMetrics')).toBe(false)
    expect(hasExplainMember(null, 'explainMetrics')).toBe(false)
  })
})

describe('name of the member', () => {
  it('explainMetrics for queries and aggregations, explainStats for pipelines', () => {
    expect(EXPLAIN_MEMBER).toEqual({
      runQuery: 'explainMetrics',
      runAggregationQuery: 'explainMetrics',
      executePipeline: 'explainStats',
    })
  })
})
