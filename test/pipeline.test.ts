import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import {
  listingByCollection,
  resetListingByCollection,
  saveFirestoreDocumentList,
} from '../entrypoints/app.content/firestore/documentList'
import {
  latestPipelineRun,
  parsePipelineResponse,
  resetPipelineRuns,
  saveFirestorePipelineRun,
} from '../entrypoints/app.content/firestore/pipeline'
import { saveFirestoreData } from '../entrypoints/app.content/firestore/saveData'
import { documentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'

// **This is a regression test.** The place that holds one run of the Enterprise edition query editor
// (firestore/pipeline.ts, 2026-09-24). Instead of pinning the current behavior, it asserts that the response shape
// measured in the real console that day is read correctly.
//
// Measured 2026-09-24 (`firexport-test`, Native DB `enerprise-mode`, MongoDB-compatible DB `enter-mongo`, Chrome 153,
// Korean console):
// - Clicking Run in the editor makes the console call `documents:executePipeline` once by XHR POST.
// - The response is **an array of partial responses**:
//   `[{results, executionTime}, {results, executionTime, explainStats}]`.
// - When the response is split into chunks, the table draws **only the last chunk** (the 120 documents of `fx_paging`
//   came as 112 + 8 and the table showed `1~8/8`).
// - Aggregation results have no `name`. Mongo results have an added `__id__` field and no createTime/updateTime.
// - A Mongo request has a single stage, `iql` (it carries the editor text as is). A Native request has structured
//   stages such as `collection`.
// - For a failed run (400) the console empties the table (`0~0/0`). The interceptor then does not include the raw
//   response (null).
//
// The fixtures (test/fixtures/execute-pipeline/) are **only the bodies** of requests and responses captured with seed
// data. The headers (Authorization) and the query string (API key) were discarded.
//
// What this does not prove: **that the console keeps calling in this shape.** All of it is Google's contract. And a
// response that comes as a single object instead of an array has never been seen in the real console; that case is
// synthetic.

type Capture = 'native-fx-types' | 'native-fx-paging-two-chunks' | 'mongo-fx-bson' | 'native-aggregate'

type WireResult = { name?: string; fields?: { [key: string]: any }; createTime?: string; updateTime?: string }
type WireChunk = { results?: WireResult[]; executionTime?: string; explainStats?: unknown }

function readCapture(name: Capture, part: 'request' | 'response'): string {
  return readFileSync(new URL(`./fixtures/execute-pipeline/${name}.${part}.json`, import.meta.url), 'utf8')
}

function wire(name: Capture): WireChunk[] {
  return JSON.parse(readCapture(name, 'response'))
}

function wireResults(name: Capture): WireResult[] {
  return wire(name).flatMap((chunk) => chunk.results ?? [])
}

const NATIVE_DB = 'projects/firexport-test/databases/enerprise-mode'
const MONGO_DB = 'projects/firexport-test/databases/enter-mongo'

/**
 * Exactly the shape the interceptor's postPipelineRun sends. The default is a 2xx run with a real request and response.
 */
function runMessage(
  database: string,
  capture: Capture,
  over: { status?: number; request?: string | null; text?: string | null } = {},
) {
  return {
    firestorePipelineDatabase: database,
    firestorePipelineStatus: over.status ?? 200,
    firestorePipelineRequest: 'request' in over ? over.request : readCapture(capture, 'request'),
    firestorePipelineText: 'text' in over ? over.text : readCapture(capture, 'response'),
  }
}

function save(data: unknown) {
  saveFirestorePipelineRun(data, {} as any)
}

/** One chunk of a synthetic response. */
function chunk(results: unknown[] | undefined, extra: object = {}) {
  return { ...(results === undefined ? {} : { results }), executionTime: '2026-09-24T13:42:05.132620Z', ...extra }
}

const DOC = `${NATIVE_DB}/documents/fx_basic/b1`

afterEach(() => {
  resetPipelineRuns()
  resetDocumentById()
  resetListingByCollection()
})

describe('parsePipelineResponse', () => {
  it('joins the results of several partial responses in element order: real capture of 112 + 8', () => {
    const parsed = parsePipelineResponse(readCapture('native-fx-paging-two-chunks', 'response'))
    const [first, second] = wire('native-fx-paging-two-chunks')

    expect(parsed?.chunkSizes).toEqual([112, 8])
    expect(parsed?.results).toHaveLength(120)
    expect(parsed?.results.map((result) => result.name)).toEqual(
      wireResults('native-fx-paging-two-chunks').map((result) => result.name),
    )
    // Both sides of the boundary: right after the end of the first chunk comes the start of the second.
    expect(parsed?.results[111]?.name).toBe(first?.results?.[111]?.name)
    expect(parsed?.results[112]?.name).toBe(second?.results?.[0]?.name)
    expect(parsed?.results[119]?.name).toBe(second?.results?.[7]?.name)
  })

  it("fields is the wire's Value JSON as is: values are converted at export time", () => {
    const parsed = parsePipelineResponse(readCapture('native-fx-types', 'response'))
    const raw = wireResults('native-fx-types')

    expect(parsed?.chunkSizes).toEqual([23])
    expect(parsed?.results).toEqual(
      raw.map((result) => ({
        name: result.name,
        fields: result.fields,
        times: { createTime: result.createTime, updateTime: result.updateTime },
      })),
    )

    // 2^53 + 1 is still a string here. The known bug that loses precision (parseInt in value.ts) is not this layer's
    // concern.
    const big = parsed?.results.find((result) => result.name === `${NATIVE_DB}/documents/fx_types/t07_int_big`)

    expect(big?.fields.v).toEqual({ integerValue: '9007199254740993' })
  })

  // Before 2026-10-10 this said 'not included'; the document time columns use these values. They are carried as the
  // literal text, without changing the value.
  it('carries createTime and updateTime in `times` as literal text: a result is a name, fields and times', () => {
    const parsed = parsePipelineResponse(readCapture('native-fx-types', 'response'))

    for (const result of parsed?.results ?? []) {
      expect(Object.keys(result).sort()).toEqual(['fields', 'name', 'times'])
      expect(result.times).toEqual({
        createTime: '2026-09-24T13:37:24.719366Z',
        updateTime: '2026-09-24T13:37:24.719366Z',
      })
    }
  })

  it('a result without times (aggregation, Mongo) has no `times` key', () => {
    for (const name of ['native-aggregate', 'mongo-fx-bson'] as const) {
      for (const result of parsePipelineResponse(readCapture(name, 'response'))?.results ?? []) {
        expect(result).not.toHaveProperty('times')
      }
    }
  })

  it('keeps the name of a Mongo result and its synthetic `__id__` field', () => {
    const parsed = parsePipelineResponse(readCapture('mongo-fx-bson', 'response'))

    expect(parsed?.chunkSizes).toEqual([1])
    expect(parsed?.results[0]?.name).toBe(`${MONGO_DB}/documents/fx_bson/__oid66f2a1b2c3d4e5f607182930__`)
    expect(parsed?.results[0]?.fields.__id__).toEqual({
      mapValue: { fields: { __oid__: { stringValue: '66f2a1b2c3d4e5f607182930' } } },
    })
  })

  it('an aggregation result has no name, so it is null, and the fields are kept', () => {
    const parsed = parsePipelineResponse(readCapture('native-aggregate', 'response'))

    expect(parsed?.chunkSizes).toEqual([2])
    expect(parsed?.results.map((result) => result.name)).toEqual([null, null])
    expect(parsed?.results[0]?.fields).toEqual({
      n: { integerValue: '3' },
      total: { integerValue: '36' },
      active: { booleanValue: true },
    })
  })

  it("`'[]'` is 0 results, not null: null means 'could not be read'", () => {
    expect(parsePipelineResponse('[]')).toEqual({ results: [], chunkSizes: [] })
  })

  it('counts an element without results as a chunk of 0', () => {
    const text = JSON.stringify([chunk([{ name: DOC, fields: {} }]), chunk(undefined, { explainStats: {} })])

    expect(parsePipelineResponse(text)).toEqual({ results: [{ name: DOC, fields: {} }], chunkSizes: [1, 0] })
  })

  it('an empty results array is a chunk of 0 too', () => {
    expect(parsePipelineResponse(JSON.stringify([chunk([])]))).toEqual({ results: [], chunkSizes: [0] })
  })

  it('accepts a single object that is not an array as one element (synthetic: never seen in the real console)', () => {
    const text = JSON.stringify(chunk([{ name: DOC, fields: { a: { stringValue: 'x' } } }]))

    expect(parsePipelineResponse(text)).toEqual({
      results: [{ name: DOC, fields: { a: { stringValue: 'x' } } }],
      chunkSizes: [1],
    })
  })

  it.each([
    ['text that is not JSON', 'not json'],
    ['an empty string', ''],
    ['truncated JSON', '[{"results":['],
    ['a top-level null', 'null'],
    ['a top-level number', '1'],
    ['a top-level string', '"text"'],
    ['results that is not an array (string)', JSON.stringify([{ results: 'nope' }])],
    ['results that is not an array (object)', JSON.stringify([{ results: {} }])],
    ['results that is null', JSON.stringify([{ results: null }])],
    ['a chunk that is a number', '[1]'],
    ['a chunk that is null', '[null]'],
    ['a chunk that is a string', '["x"]'],
    ['a non-object chunk after a good one', JSON.stringify([chunk([{ name: DOC }]), 1])],
  ])('is null for %s', (_label, text) => {
    expect(parsePipelineResponse(text)).toBeNull()
  })

  it('skips a result that is not an object and does not count it; its siblings survive', () => {
    const text = JSON.stringify([chunk([null, 1, 'x', true, { name: DOC, fields: {} }])])

    expect(parsePipelineResponse(text)).toEqual({ results: [{ name: DOC, fields: {} }], chunkSizes: [1] })
  })

  it('a result that is an array is not an object: it is skipped and not counted; fields that is an array means empty fields', () => {
    // Found and fixed on 2026-09-24 while writing this suite: because `typeof [] === 'object'`, an array used to be
    // counted as one result.
    const text = JSON.stringify([chunk([[], { name: DOC, fields: [1, 2] }])])

    expect(parsePipelineResponse(text)).toEqual({ results: [{ name: DOC, fields: {} }], chunkSizes: [1] })
  })

  it('a result without a name has a null name', () => {
    const text = JSON.stringify([chunk([{ fields: { a: { stringValue: 'x' } } }])])

    expect(parsePipelineResponse(text)?.results).toEqual([{ name: null, fields: { a: { stringValue: 'x' } } }])
  })

  it.each([
    ['an arbitrary string', 'garbage'],
    ['the database name itself', NATIVE_DB],
    ['ends at documents', `${NATIVE_DB}/documents`],
    ['nothing after documents/', `${NATIVE_DB}/documents/`],
    ['a leading /', `/${DOC}`],
    ['projects is missing', 'databases/enerprise-mode/documents/fx_basic/b1'],
    ['a number', 42],
    ['an object', { path: DOC }],
  ])('name is null when it does not have the shape of a document name (%s)', (_label, name) => {
    const text = JSON.stringify([chunk([{ name, fields: {} }])])

    expect(parsePipelineResponse(text)).toEqual({ results: [{ name: null, fields: {} }], chunkSizes: [1] })
  })

  it('a document name with a line break is a name too: the same `s` flag as in the 2026-09-10 fix of saveData', () => {
    const name = `${NATIVE_DB}/documents/fx_idshapes/a\nb`
    const text = JSON.stringify([chunk([{ name, fields: {} }])])

    expect(parsePipelineResponse(text)?.results[0]?.name).toBe(name)
  })

  it.each([
    ['there is no fields key', { name: DOC }],
    ['fields is null', { name: DOC, fields: null }],
    ['fields is a string', { name: DOC, fields: 'x' }],
  ])('when %s, fields is {}', (_label, result) => {
    const text = JSON.stringify([chunk([result])])

    expect(parsePipelineResponse(text)).toEqual({ results: [{ name: DOC, fields: {} }], chunkSizes: [1] })
  })
})

describe('saveFirestorePipelineRun · latestPipelineRun', () => {
  it('remembers a successful run by its database name', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types'))

    expect(latestPipelineRun(NATIVE_DB)).toEqual({
      database: NATIVE_DB,
      ok: true,
      isMongo: false,
      stages: ['collection'],
      results: parsePipelineResponse(readCapture('native-fx-types', 'response'))?.results,
      chunkSizes: [23],
      // 2026-10-22: the explain text in the last element of the response is kept too (the summary card at the top of
      // the editor's 'Query explain' tab, pipelineExplain.ts).
      explainText: expect.stringMatching(
        /^Execution:\n results returned: 23\n[\s\S]*\nBilling:\n read units: 1\n[\s\S]*\nTree:\n/,
      ),
    })
  })

  it('a database never run in this tab is undefined', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types'))

    expect(latestPipelineRun('projects/firexport-test/databases/(default)')).toBeUndefined()
    expect(latestPipelineRun('projects/other-project/databases/enerprise-mode')).toBeUndefined()
  })

  it('keeps each database separately: a run of one does not overwrite the other', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types'))
    save(runMessage(MONGO_DB, 'mongo-fx-bson'))

    expect(latestPipelineRun(NATIVE_DB)?.isMongo).toBe(false)
    expect(latestPipelineRun(NATIVE_DB)?.results).toHaveLength(23)
    expect(latestPipelineRun(MONGO_DB)?.isMongo).toBe(true)
    expect(latestPipelineRun(MONGO_DB)?.results).toHaveLength(1)
  })

  it('within the same database a new run replaces the old one entirely', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types'))
    save(runMessage(NATIVE_DB, 'native-fx-paging-two-chunks'))

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.chunkSizes).toEqual([112, 8])
    expect(run?.results).toHaveLength(120)
    expect(run?.results?.some((result) => result.name?.includes('/fx_types/'))).toBe(false)
  })

  it('a failed run (400) overwrites the earlier success with ok false and results null, as the console empties the table too', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types'))
    save(runMessage(NATIVE_DB, 'native-fx-types', { status: 400, text: null }))

    expect(latestPipelineRun(NATIVE_DB)).toEqual({
      database: NATIVE_DB,
      ok: false,
      isMongo: false,
      stages: ['collection'],
      results: null,
      chunkSizes: [],
      explainText: null,
    })
  })

  it('for anything but 2xx the body is not read even when there is one', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types', { status: 500 }))

    expect(latestPipelineRun(NATIVE_DB)).toMatchObject({ ok: false, results: null, chunkSizes: [] })
  })

  it('for 2xx with an unreadable body, ok is true but results is null, which differs from 0 results', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types', { text: 'not json' }))

    expect(latestPipelineRun(NATIVE_DB)).toMatchObject({ ok: true, results: null, chunkSizes: [] })

    save(runMessage(NATIVE_DB, 'native-fx-types', { text: null }))

    expect(latestPipelineRun(NATIVE_DB)).toMatchObject({ ok: true, results: null, chunkSizes: [] })
  })

  it('even for 2xx, an error element in the response makes it a failed run: the results before it are cut short', () => {
    // Found by the 2026-09-24 review: when streaming REST fails after sending 200, it puts `{"error": …}` at the end of
    // the array (inferred, not observed in the real console). That element used to be counted as a chunk of 0, and the
    // cut-short result went out as a success.
    const [first] = wire('native-fx-paging-two-chunks')
    const text = JSON.stringify([first, { error: { code: 503, message: 'The service is currently unavailable.' } }])

    save(runMessage(NATIVE_DB, 'native-fx-paging-two-chunks', { text }))

    expect(latestPipelineRun(NATIVE_DB)).toMatchObject({ ok: false, results: null, chunkSizes: [] })
    expect(parsePipelineResponse(text)).toBeNull()
  })

  it('`[]` with 2xx is a run with 0 results', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types', { text: '[]' }))

    expect(latestPipelineRun(NATIVE_DB)).toMatchObject({ ok: true, results: [], chunkSizes: [] })
  })

  it.each([
    ['Mongo request (first stage iql)', readCapture('mongo-fx-bson', 'request'), true],
    ['Native collection request', readCapture('native-fx-types', 'request'), false],
    ['Native paging request', readCapture('native-fx-paging-two-chunks', 'request'), false],
    ['Native aggregation request', readCapture('native-aggregate', 'request'), false],
    ['no raw request', null, null],
    ['raw request that is not JSON', 'db.fx_bson.find({})', null],
    ['no structuredPipeline', '{}', null],
    ['empty stages', JSON.stringify({ structuredPipeline: { pipeline: { stages: [] } } }), null],
    ['stages that is not an array', JSON.stringify({ structuredPipeline: { pipeline: { stages: {} } } }), null],
    // Found by the 2026-09-24 review: anything whose first stage was not `iql` used to be taken as Native, so if the
    // console renamed that stage, Mongo results would have gone out in the Native shape. For an unknown name, do not
    // decide; leave it to the table's column (`__id`).
    [
      'first stage with an unknown name',
      JSON.stringify({ structuredPipeline: { pipeline: { stages: [{ name: 'mql' }] } } }),
      null,
    ],
    [
      'first stage collection_group',
      JSON.stringify({ structuredPipeline: { pipeline: { stages: [{ name: 'collection_group' }] } } }),
      false,
    ],
  ])('isMongo — %s → %s', (_label, request, expected) => {
    save(runMessage(NATIVE_DB, 'native-fx-types', { request }))

    expect(latestPipelineRun(NATIVE_DB)?.isMongo).toBe(expected)
  })

  it('isMongo: null when the request key is missing or not a string', () => {
    const { firestorePipelineRequest: _drop, ...withoutRequest } = runMessage(MONGO_DB, 'mongo-fx-bson')

    save(withoutRequest)

    expect(latestPipelineRun(MONGO_DB)?.isMongo).toBeNull()

    save({
      ...runMessage(MONGO_DB, 'mongo-fx-bson'),
      firestorePipelineRequest: JSON.parse(readCapture('mongo-fx-bson', 'request')),
    })

    expect(latestPipelineRun(MONGO_DB)?.isMongo).toBeNull()
  })

  it('isMongo is read from the request: a failed run is decided by the request too', () => {
    save(runMessage(MONGO_DB, 'mongo-fx-bson', { status: 400, text: null }))

    expect(latestPipelineRun(MONGO_DB)).toEqual({
      database: MONGO_DB,
      ok: false,
      isMongo: true,
      stages: ['iql'],
      results: null,
      chunkSizes: [],
      explainText: null,
    })
  })

  it.each([
    ['Native collection request', readCapture('native-fx-types', 'request'), ['collection']],
    ['Native aggregation request', readCapture('native-aggregate', 'request'), ['collection', 'aggregate']],
    ['Mongo request (a single iql carrying the editor text)', readCapture('mongo-fx-bson', 'request'), ['iql']],
    ['no raw request', null, []],
    ['raw request that is not JSON', 'db.fx_bson.find({})', []],
    ['empty stages', JSON.stringify({ structuredPipeline: { pipeline: { stages: [] } } }), []],
    [
      'a stage whose name is not a string keeps its place with an empty name',
      JSON.stringify({ structuredPipeline: { pipeline: { stages: [{ name: 'collection' }, { name: 3 }, null] } } }),
      ['collection', '', ''],
    ],
  ])('stages — %s → %j', (_label, request, expected) => {
    save(runMessage(NATIVE_DB, 'native-fx-types', { request }))

    expect(latestPipelineRun(NATIVE_DB)?.stages).toEqual(expected)
  })

  it('resetPipelineRuns clears the runs of every database', () => {
    save(runMessage(NATIVE_DB, 'native-fx-types'))
    save(runMessage(MONGO_DB, 'mongo-fx-bson'))

    resetPipelineRuns()

    expect(latestPipelineRun(NATIVE_DB)).toBeUndefined()
    expect(latestPipelineRun(MONGO_DB)).toBeUndefined()
  })
})

describe('messages of the wrong shape: does not throw and creates no run', () => {
  // This listener has no origin check. Listen chunks and document ID lists come through the same window message, and so
  // do messages from others. If it threw, the try in index.ts would swallow it, but passing over them quietly is this
  // listener's promise.
  const BAD_DATABASES = [
    '',
    'projects/firexport-test',
    'projects/firexport-test/databases/',
    'projects//databases/enerprise-mode',
    `${NATIVE_DB}/`,
    `${NATIVE_DB}/documents`,
    `/v1/${NATIVE_DB}`,
    `${NATIVE_DB}/documents:executePipeline`,
  ]

  const valid = () => runMessage(NATIVE_DB, 'native-fx-types')

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['a string', 'hello'],
    ['a number', 42],
    ['a Listen chunk', { firestoreStreamId: 's1', firestoreChunkedText: '1\n[]' }],
    ['a Listen end signal', { firestoreStreamId: 's1', firestoreStreamEnd: true }],
    [
      'a document ID list',
      {
        firestoreListCollection: `${NATIVE_DB}/documents/fx_basic`,
        firestoreListText: JSON.stringify({ documents: [{ name: DOC }] }),
        firestoreListAppend: false,
      },
    ],
    ['the database is a number', { ...valid(), firestorePipelineDatabase: 42 }],
    ['the database is null (the interceptor could not read the path)', { ...valid(), firestorePipelineDatabase: null }],
    ['the status is a string', { ...valid(), firestorePipelineStatus: '200' }],
    ['the status is null', { ...valid(), firestorePipelineStatus: null }],
    ['there is no status', { ...valid(), firestorePipelineStatus: undefined }],
    ['the status is a boolean', { ...valid(), firestorePipelineStatus: true }],
  ])('%s', (_label, data) => {
    expect(() => save(data)).not.toThrow()
    expect(latestPipelineRun(NATIVE_DB)).toBeUndefined()
    expect(latestPipelineRun(MONGO_DB)).toBeUndefined()
    expect(latestPipelineRun(undefined as any)).toBeUndefined()
    expect(latestPipelineRun(null as any)).toBeUndefined()
  })

  it.each(BAD_DATABASES)('creates no run when the database name has the wrong shape (%j)', (database) => {
    expect(() => save(runMessage(database, 'native-fx-types'))).not.toThrow()
    expect(latestPipelineRun(database)).toBeUndefined()
    expect(latestPipelineRun(NATIVE_DB)).toBeUndefined()
  })

  it('a message of the wrong shape neither clears nor changes the earlier run', () => {
    save(valid())
    const before = latestPipelineRun(NATIVE_DB)

    save(null)
    save({ ...valid(), firestorePipelineStatus: '400' })
    save({ ...valid(), firestorePipelineDatabase: `${NATIVE_DB}/` })
    save({ firestoreStreamId: 's1', firestoreChunkedText: '1\n[]' })

    expect(latestPipelineRun(NATIVE_DB)).toBe(before)
  })
})

describe('does not mix with the other receivers', () => {
  // onMessage of index.ts feeds the same message to all three receivers. If a pipeline result went into the document
  // cache (store.ts), it would overwrite the complete document of the same name with the partial one of a `select`
  // result, and advanced in the query builder and copying in the Panel view would be silently wrong (see the header
  // comment of pipeline.ts). If it went into the document ID list, the count in the Panel view would be off.
  const pipelineMessages = [
    runMessage(NATIVE_DB, 'native-fx-types'),
    runMessage(NATIVE_DB, 'native-fx-paging-two-chunks'),
    runMessage(NATIVE_DB, 'native-aggregate'),
    runMessage(MONGO_DB, 'mongo-fx-bson'),
    runMessage(NATIVE_DB, 'native-fx-types', { status: 400, text: null }),
  ]

  const listenChunks: string[] = JSON.parse(
    readFileSync(new URL('./fixtures/listen-channel/single.json', import.meta.url), 'utf8'),
  ).chunks

  const listMessage = {
    firestoreListCollection: `${NATIVE_DB}/documents/fx_basic`,
    firestoreListText: JSON.stringify({ documents: [{ name: DOC }] }),
    firestoreListAppend: false,
  }

  it('saveFirestoreData does not put executePipeline messages into the document cache', () => {
    for (const message of pipelineMessages) {
      expect(() => saveFirestoreData(message, {} as any)).not.toThrow()
    }

    expect(documentById).toEqual({})

    // Control: Listen chunks really do go into the same cache instance. Without this, the `{}` above could also be the
    // result of the modules having split apart.
    for (const text of listenChunks) {
      saveFirestoreData({ firestoreStreamId: 'listen-1', firestoreChunkedText: text }, {} as any)
    }

    expect(Object.keys(documentById)).toHaveLength(1)
  })

  it('saveFirestoreDocumentList does not put executePipeline messages into the document ID list', () => {
    for (const message of pipelineMessages) {
      expect(() => saveFirestoreDocumentList(message, {} as any)).not.toThrow()
    }

    expect(listingByCollection).toEqual({})

    // Control: a list message really does go in.
    saveFirestoreDocumentList(listMessage, {} as any)

    expect(listingByCollection[listMessage.firestoreListCollection]).toEqual({ ids: ['b1'], hasMore: false })
  })

  it('when all three kinds of message are fed to all three receivers, each takes only its own: the same wiring as onMessage of index.ts', () => {
    const messages = [
      ...listenChunks.map((text) => ({ firestoreStreamId: 'listen-2', firestoreChunkedText: text })),
      listMessage,
      runMessage(NATIVE_DB, 'native-fx-paging-two-chunks'),
    ]

    for (const message of messages) {
      saveFirestoreData(message, {} as any)
      saveFirestoreDocumentList(message, {} as any)
      save(message)
    }

    expect(Object.keys(documentById)).toEqual([
      'projects/firexport-test/databases/(default)/documents/test/bz5GfWEmkOKuPoTXBkrs',
    ])
    expect(Object.keys(listingByCollection)).toEqual([listMessage.firestoreListCollection])
    expect(latestPipelineRun(NATIVE_DB)?.results).toHaveLength(120)
    expect(latestPipelineRun('projects/firexport-test/databases/(default)')).toBeUndefined()
  })
})

describe('the real wire format', () => {
  // The properties of the real data that the cases above rely on. If a property disappeared while someone 'tidied up'
  // the fixtures, the tests would stay green even when the parser breaks on real data (the same reason as the describe
  // of the same name in saveData.realCapture.test.ts).
  const captures: Capture[] = ['native-fx-types', 'native-fx-paging-two-chunks', 'mongo-fx-bson', 'native-aggregate']

  it.each(captures)('the top level of the %s response is an array of partial responses', (name) => {
    const body = JSON.parse(readCapture(name, 'response'))

    expect(Array.isArray(body)).toBe(true)
    expect(body.length).toBeGreaterThan(0)

    for (const part of body) {
      expect(Array.isArray(part.results)).toBe(true)
      expect(typeof part.executionTime).toBe('string')
    }
  })

  it('a split response really is two chunks, 112 + 8, and the explanation (explainStats) is attached only to the last chunk', () => {
    const [first, second, ...rest] = wire('native-fx-paging-two-chunks')

    expect(rest).toHaveLength(0)
    expect(first?.results).toHaveLength(112)
    expect(second?.results).toHaveLength(8)
    expect(first).not.toHaveProperty('explainStats')
    expect(second).toHaveProperty('explainStats')
  })

  it('an unsplit response is a single chunk with the explanation attached', () => {
    for (const name of ['native-fx-types', 'mongo-fx-bson', 'native-aggregate'] as const) {
      const body = wire(name)

      expect(body).toHaveLength(1)
      expect(body[0]).toHaveProperty('explainStats')
    }
  })

  it('Native results have names under the named database (enerprise-mode) and have createTime and updateTime', () => {
    for (const name of ['native-fx-types', 'native-fx-paging-two-chunks'] as const) {
      const results = wireResults(name)

      expect(results.length).toBeGreaterThan(0)

      for (const result of results) {
        expect(result.name?.startsWith(`${NATIVE_DB}/documents/`)).toBe(true)
        expect(typeof result.createTime).toBe('string')
        expect(typeof result.updateTime).toBe('string')
        expect(result.fields).toBeTypeOf('object')
      }
    }
  })

  it('Mongo results have an added `__id__` field and no createTime or updateTime', () => {
    const results = wireResults('mongo-fx-bson')

    expect(results.length).toBeGreaterThan(0)

    for (const result of results) {
      expect(result.name?.startsWith(`${MONGO_DB}/documents/fx_bson/__oid`)).toBe(true)
      expect(result.fields).toHaveProperty('__id__')
      expect(result).not.toHaveProperty('createTime')
      expect(result).not.toHaveProperty('updateTime')
    }
  })

  it('aggregation results have no name', () => {
    const results = wireResults('native-aggregate')

    expect(results).toHaveLength(2)

    for (const result of results) {
      expect(result).not.toHaveProperty('name')
      expect(result.fields).toBeTypeOf('object')
    }
  })

  it('a Mongo request is a single iql stage, and the first stage of a Native request is not iql', () => {
    const stagesOf = (name: Capture) => JSON.parse(readCapture(name, 'request')).structuredPipeline.pipeline.stages

    expect(stagesOf('mongo-fx-bson')).toEqual([{ name: 'iql', args: [{ stringValue: 'db.fx_bson.find({})' }] }])

    for (const name of ['native-fx-types', 'native-fx-paging-two-chunks', 'native-aggregate'] as const) {
      expect(stagesOf(name)[0].name).toBe('collection')
    }
  })
})
