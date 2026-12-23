import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import {
  latestPipelineRun,
  resetPipelineRuns,
  saveFirestorePipelineRun,
} from '../entrypoints/app.content/firestore/pipeline'
import type { PipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { fieldsOfRun } from '../entrypoints/app.content/firestore/pipelineFields'
import { readPipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'

// **This is a regression test.** The side that fills the run record from the editor's **new run request**
// (`StreamPipelineRows`, 2026-12-14): the `firestorePipelineRows` branch of firestore/pipeline.ts. The branch of the
// old request (`executePipeline`) is covered by pipeline.test.ts.
//
// That day the console moved the editor's runs to a different request, so the run record stayed empty, and the features
// that read it stopped with it (advanced in the editor export, the query explain card, the fields of the editor
// builder, the dialect detection of quick queries). What is asserted here is that **the fields those features read are
// filled again from the new response**: results, stages, dialect, explain text, and the two new fields (`isFromCells`,
// `cutValues`).
//
// The fixtures (test/fixtures/stream-pipeline-rows/) are request and response bodies captured that day. The message has
// exactly the shape sent by the interceptor's `postPipelineRowsRun` (interceptor.pipelineRows.test.ts); the request
// text is `variables.structuredPipeline`.

type Capture =
  | 'native-fx-types'
  | 'native-fx-paging-out-of-order'
  | 'native-cells'
  | 'native-aggregate'
  | 'native-empty'
  | 'native-failed'
  | 'mongo-fx-bson'
  | 'mongo-insert'

const NATIVE_DB = 'projects/firexport-test/databases/enerprise-mode'
const MONGO_DB = 'projects/firexport-test/databases/enter-mongo'

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/stream-pipeline-rows/${name}`, import.meta.url), 'utf8')
}

/** `variables.structuredPipeline` of the request body: the text the interceptor puts into the message. */
function pipelineOf(name: 'native-fx-types' | 'native-aggregate' | 'mongo-fx-bson'): string {
  return JSON.parse(fixture(`${name}.request.json`)).variables.structuredPipeline
}

const NATIVE_REQUEST = pipelineOf('native-fx-types')
const MONGO_REQUEST = pipelineOf('mongo-fx-bson')

function rowsMessage(
  database: string,
  capture: Capture,
  over: { status?: number; request?: string | null; text?: string | null } = {},
) {
  return {
    firestorePipelineDatabase: database,
    firestorePipelineStatus: over.status ?? 200,
    firestorePipelineRequest:
      'request' in over ? over.request : capture.startsWith('mongo') ? MONGO_REQUEST : NATIVE_REQUEST,
    firestorePipelineText: 'text' in over ? over.text : fixture(`${capture}.response.json`),
    firestorePipelineRows: true,
  }
}

function save(data: unknown) {
  saveFirestorePipelineRun(data, {} as any)
}

afterEach(() => {
  resetPipelineRuns()
})

describe('run record of the new run request', () => {
  it('remembers a successful run in the same fields as before: results, stages, dialect, explain text', () => {
    save(rowsMessage(NATIVE_DB, 'native-fx-types'))

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.database).toBe(NATIVE_DB)
    expect(run?.ok).toBe(true)
    expect(run?.isMongo).toBe(false)
    expect(run?.stages).toEqual(['collection'])
    expect(run?.results).toHaveLength(23)
    expect(run?.explainText).toContain('Execution:')
    expect(run?.explainText).toContain('read units: 1')
  })

  it('marks the run as rebuilt from cells; without cut values the count is 0', () => {
    save(rowsMessage(NATIVE_DB, 'native-fx-types'))

    expect(latestPipelineRun(NATIVE_DB)?.isFromCells).toBe(true)
    expect(latestPipelineRun(NATIVE_DB)?.cutValues).toBe(0)
  })

  it('carries the number of values the console did not send in full', () => {
    save(rowsMessage(NATIVE_DB, 'native-cells'))

    expect(latestPipelineRun(NATIVE_DB)?.cutValues).toBe(10)
    expect(latestPipelineRun(NATIVE_DB)?.results).toHaveLength(20)
  })

  // In the old response the table drew only the last chunk, so the chunk sizes were kept separately. In the new
  // response the table draws everything (measured: 20 results in chunks of 1 + 6 + 13 gave `1~20/20`, and a single
  // chunk of 120 gave `1~50/120`), so the export's check 'does the screen belong to this run' needs to look at the
  // result count alone.
  it('the chunk size is the single result count, even with three chunks that arrive out of order', () => {
    save(rowsMessage(NATIVE_DB, 'native-cells'))
    expect(latestPipelineRun(NATIVE_DB)?.chunkSizes).toEqual([20])

    save(rowsMessage(NATIVE_DB, 'native-fx-paging-out-of-order'))
    expect(latestPipelineRun(NATIVE_DB)?.chunkSizes).toEqual([120])
    expect(latestPipelineRun(NATIVE_DB)?.results).toHaveLength(120)
  })

  it('a run with 0 results is an empty result, and the explain text is kept', () => {
    save(rowsMessage(NATIVE_DB, 'native-empty'))

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.ok).toBe(true)
    expect(run?.results).toEqual([])
    expect(run?.chunkSizes).toEqual([0])
    expect(run?.explainText).toContain('results returned: 0')
  })

  it('a MongoDB-compatible run is recognized by the `iql` stage of the request', () => {
    save(rowsMessage(MONGO_DB, 'mongo-fx-bson'))

    const run = latestPipelineRun(MONGO_DB)

    expect(run?.isMongo).toBe(true)
    expect(run?.stages).toEqual(['iql'])
    expect(run?.results).toHaveLength(1)
    expect(run?.isFromCells).toBe(true)
  })

  it('reads the stage names in the order of the request: the new request carries the inside of `structuredPipeline` as text', () => {
    save(rowsMessage(NATIVE_DB, 'native-aggregate', { request: pipelineOf('native-aggregate') }))

    expect(latestPipelineRun(NATIVE_DB)?.stages).toEqual(['collection', 'aggregate'])
    expect(JSON.parse(pipelineOf('native-aggregate'))).not.toHaveProperty('structuredPipeline')
  })

  it('without a request the dialect is unknown, and the results are still read', () => {
    save(rowsMessage(NATIVE_DB, 'native-fx-types', { request: null }))

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.isMongo).toBeNull()
    expect(run?.stages).toEqual([])
    expect(run?.results).toHaveLength(23)
  })

  it('a write (insertOne) run is remembered as a result with one row, without explain text', () => {
    save(rowsMessage(MONGO_DB, 'mongo-insert'))

    const run = latestPipelineRun(MONGO_DB)

    expect(run?.ok).toBe(true)
    expect(run?.results).toHaveLength(1)
    expect(run?.explainText).toBeNull()
  })
})

describe('failed runs', () => {
  it('an error that came as 200 (real capture) is a failed run and overwrites the earlier success', () => {
    save(rowsMessage(NATIVE_DB, 'native-fx-types'))
    save(rowsMessage(NATIVE_DB, 'native-failed'))

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.ok).toBe(false)
    expect(run?.results).toBeNull()
    expect(run?.chunkSizes).toEqual([])
    expect(run?.explainText).toBeNull()
    expect(run?.isFromCells).toBe(true)
    expect(run?.cutValues).toBe(0)
  })

  it.each([0, 400, 500])(
    'status %i is a failed run even without a body, and so is a request the console aborted (0)',
    (status) => {
      save(rowsMessage(NATIVE_DB, 'native-fx-types'))
      save(rowsMessage(NATIVE_DB, 'native-fx-types', { status, text: null }))

      expect(latestPipelineRun(NATIVE_DB)?.ok).toBe(false)
      expect(latestPipelineRun(NATIVE_DB)?.results).toBeNull()
    },
  )

  it('the dialect of a failed run is taken from the request too', () => {
    save(rowsMessage(MONGO_DB, 'native-failed', { request: MONGO_REQUEST }))

    expect(latestPipelineRun(MONGO_DB)?.isMongo).toBe(true)
  })

  it('for 2xx with an unreadable body, ok is true but results is null, which differs from 0 results', () => {
    save(rowsMessage(NATIVE_DB, 'native-fx-types', { text: 'not json' }))

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.ok).toBe(true)
    expect(run?.results).toBeNull()
    expect(run?.cutValues).toBe(0)
  })
})

describe("the responses of the two requests are not read in each other's shape", () => {
  it('a new response without the marker is not read in the old shape: the run does not silently turn into 0 results', () => {
    const { firestorePipelineRows: _rows, ...withoutMark } = rowsMessage(NATIVE_DB, 'native-fx-types')

    save(withoutMark)

    // The old reading takes an element's `results` as the results. The elements of the new response have `results` too,
    // and the objects inside have no `fields`, so they are read as results with empty fields. That is why the marker is
    // required. This test pins only that, without the marker, **the run is no longer one that came from cells**.
    expect(latestPipelineRun(NATIVE_DB)?.isFromCells).toBeUndefined()
  })

  it('an old response with the marker is unreadable: results is null', () => {
    const old = readFileSync(
      new URL('./fixtures/execute-pipeline/native-fx-types.response.json', import.meta.url),
      'utf8',
    )

    save(rowsMessage(NATIVE_DB, 'native-fx-types', { text: old }))

    expect(latestPipelineRun(NATIVE_DB)?.ok).toBe(true)
    expect(latestPipelineRun(NATIVE_DB)?.results).toBeNull()
  })

  it('the marker must be exactly true', () => {
    save({ ...rowsMessage(NATIVE_DB, 'native-fx-types'), firestorePipelineRows: 'true' })

    expect(latestPipelineRun(NATIVE_DB)?.isFromCells).toBeUndefined()
  })

  it('a run of the old request does not have the two fields', () => {
    save({
      firestorePipelineDatabase: NATIVE_DB,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: readFileSync(
        new URL('./fixtures/execute-pipeline/native-fx-types.request.json', import.meta.url),
        'utf8',
      ),
      firestorePipelineText: readFileSync(
        new URL('./fixtures/execute-pipeline/native-fx-types.response.json', import.meta.url),
        'utf8',
      ),
    })

    const run = latestPipelineRun(NATIVE_DB)

    expect(run?.results).toHaveLength(23)
    expect(run?.stages).toEqual(['collection'])
    expect(Object.hasOwn(run as object, 'isFromCells')).toBe(false)
    expect(Object.hasOwn(run as object, 'cutValues')).toBe(false)
  })
})

describe('the features that read the run record work again', () => {
  it('query explain card: reads the explain text the same way as before', () => {
    save(rowsMessage(NATIVE_DB, 'native-fx-types'))

    const explain = readPipelineExplain(latestPipelineRun(NATIVE_DB)?.explainText)

    expect(explain).not.toBeNull()
  })

  it('fields of the editor builder: the same names and types as read from the old response (real fx_types)', () => {
    const source = { kind: 'collection', path: 'fx_types' } as const

    save({
      firestorePipelineDatabase: NATIVE_DB,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: readFileSync(
        new URL('./fixtures/execute-pipeline/native-fx-types.request.json', import.meta.url),
        'utf8',
      ),
      firestorePipelineText: readFileSync(
        new URL('./fixtures/execute-pipeline/native-fx-types.response.json', import.meta.url),
        'utf8',
      ),
    })

    const before = fieldsOfRun(latestPipelineRun(NATIVE_DB) as PipelineRun, source, 'native')

    save(rowsMessage(NATIVE_DB, 'native-fx-types'))

    const after = fieldsOfRun(latestPipelineRun(NATIVE_DB) as PipelineRun, source, 'native')

    expect(after.map((field) => field.name)).toContain('f_ts')
    expect(after).toEqual(before)
  })

  it('fields of the editor builder: the same for MongoDB-compatible (real fx_bson)', () => {
    const source = { kind: 'collection', path: 'fx_bson' } as const

    save({
      firestorePipelineDatabase: MONGO_DB,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: readFileSync(
        new URL('./fixtures/execute-pipeline/mongo-fx-bson.request.json', import.meta.url),
        'utf8',
      ),
      firestorePipelineText: readFileSync(
        new URL('./fixtures/execute-pipeline/mongo-fx-bson.response.json', import.meta.url),
        'utf8',
      ),
    })

    const before = fieldsOfRun(latestPipelineRun(MONGO_DB) as PipelineRun, source, 'mongo')

    save(rowsMessage(MONGO_DB, 'mongo-fx-bson'))

    const after = fieldsOfRun(latestPipelineRun(MONGO_DB) as PipelineRun, source, 'mongo')

    expect(after.length).toBeGreaterThan(0)
    expect(after).toEqual(before)
  })

  // Seen in the development browser on 2026-12-14: an array `a` of 3,000 items came as
  // `{"__unknown__": "Array is too large to display"}` (pipelineCells.ts), and the builder's field control suggested
  // `a.__unknown__ · string`, leading to a condition on a field that does not exist.
  it('fields of the editor builder: the marker in place of an array the console did not send is not a field (real zz_cell_probe)', () => {
    save(rowsMessage(NATIVE_DB, 'native-cells'))

    const run = latestPipelineRun(NATIVE_DB) as PipelineRun
    const names = fieldsOfRun(run, { kind: 'collection', path: 'zz_cell_probe' }, 'native').map(({ name }) => name)

    // The field itself exists; only the marker inside is not read as a field.
    expect(run.results?.find(({ name }) => name?.endsWith('/c14_big_containers'))?.fields.a).toEqual({
      mapValue: { fields: { __unknown__: { stringValue: 'Array is too large to display' } } },
    })
    expect(names).toContain('a')
    expect(names.filter((name) => name.includes('__unknown__'))).toEqual([])
    // The inner fields of a real map are still expanded.
    expect(names).toContain('m.s')
  })

  it("fields of the editor builder: in a run of the old request the same shape is the user's own map, so it is expanded as is", () => {
    const document = (fields: unknown) => ({
      document: { name: `${NATIVE_DB}/documents/fx_user/u1`, fields },
    })

    save({
      firestorePipelineDatabase: NATIVE_DB,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: readFileSync(
        new URL('./fixtures/execute-pipeline/native-fx-types.request.json', import.meta.url),
        'utf8',
      ),
      firestorePipelineText: JSON.stringify([
        { results: [document({ a: { mapValue: { fields: { __unknown__: { stringValue: 'mine' } } } } }).document] },
      ]),
    })

    const run = latestPipelineRun(NATIVE_DB) as PipelineRun

    expect(run.isFromCells).toBeUndefined()
    expect(fieldsOfRun(run, { kind: 'collection', path: 'fx_user' }, 'native')).toEqual([
      { name: 'a', type: null },
      { name: 'a.__unknown__', type: 'string' },
    ])
  })
})
