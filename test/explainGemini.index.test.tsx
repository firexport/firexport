/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  createIndexJob,
  deleteIndexJob,
  INDEX_JOBS_KEY,
  indexJobKey,
  isAfterBuild,
  markIndexCompared,
  progressOf,
  readIndexJob,
  resetIndexJobsForTest,
  useIndexJob,
} from '../entrypoints/app.content/firestore/explainGemini/indexJob'
import type { IndexCreateRequest } from '../entrypoints/app.content/firestore/explainGemini/indexJob'
import {
  indexIdOfName,
  indexIdsOfTree,
  isSamePlan,
  newIndexOf,
  readIndexPlan,
  sourceOfTree,
} from '../entrypoints/app.content/firestore/explainGemini/indexPlan'
import type { IndexPlan } from '../entrypoints/app.content/firestore/explainGemini/indexPlan'
import { readPipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import type { PipelineExplain } from '../entrypoints/app.content/firestore/pipelineExplain'
import { GoogleApiError } from '../utils/googleApi'
import { mountChart, unmountCharts } from './helpers/chartDom'

// **This is a regression test** for creating an index from the query explain Gemini answer (2026-12-20: check, request,
// progress, before/after comparison, deletion).
// It is the spec of a new feature. What it protects:
//  - Check (indexPlan.ts): the collection group is the same as the source of the tree, there are 1 to 100 fields with
//    no duplicates, each field has one order or a Native arrayConfig, and every field appears in the query or the tree.
//    Two or more array fields are rejected. The result is the first proposal that passes.
//  - Scope: a collection source on Native is COLLECTION; `**\/` and partition=null of an aggregation are
//    COLLECTION_GROUP; MongoDB compatibility is always COLLECTION_GROUP with multikey and MONGODB_COMPATIBLE_API.
//    density is always DENSE.
//  - Job (indexJob.ts): creating returns the operation name and the index name and is "Creating index" → the operation
//    is read every 5 seconds for the progress (never above 99) → "Index created" when done. If it already exists,
//    "Already exists"; for access, consent; for IAM, iam; otherwise Google's text. Deleting removes that one index.
//  - Leaving and coming back: the operation name and the "before" summary are kept on the device (only creating,
//    created and compared; the newest 20; 7 days), and on return the progress keeps being read.
//  - Comparison: only runs that arrive after the index is finished. When compared, analytics gets whether it was used
//    and the read units before and after.
//
// The background and analytics are fakes (the shape of the background's requests is in test/google.message.test.ts).
//
// **What this does not prove:** whether the real Admin API creates an index from this body and reports progress
// (measured 2026-12-19 on `firexport-test`, in a scratch script), and whether the ID of the new index appears in the
// real execution tree. Check that in the dev browser.

const api = vi.hoisted(() => ({
  calls: [] as { type: string; data: any }[],
  answer: (_type: string, _data: any): any => ({ account: 'me@example.com', result: {} }),
}))
const tracked = vi.hoisted(() => ({ tools: [] as unknown[][] }))

vi.mock('../utils/googleApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/googleApi')>()),
  requestGoogleApi: async (type: string, data: any) => {
    api.calls.push({ type, data })
    return api.answer(type, data)
  },
}))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackConsoleTool: (...args: unknown[]) => tracked.tools.push(args),
}))

const DATABASE = 'projects/p/databases/enterprise-db'
const TARGET = { projectId: 'p', databaseId: 'enterprise-db' }
const OPERATION = `${DATABASE}/operations/op1`
const INDEX_NAME = `${DATABASE}/collectionGroups/orders/indexes/CICAgJiUpoMK`

/**
 * The execution tree: only the source (or index) line of the leaf node varies. Cut down from the measured shape
 * (test/fixtures/execute-pipeline).
 */
function treeOf(scan: string, readUnits = 5000): PipelineExplain {
  const explain = readPipelineExplain(
    [
      'Execution:',
      ' results returned: 10',
      '',
      'Billing:',
      ` read units: ${readUnits}`,
      '',
      'Tree:',
      '• Compute',
      '|  $out_1: $record_1',
      '|  is query result: true',
      '|',
      '|  Execution:',
      '|   records returned: 10',
      '|   latency: 1.84 s (local <1 ms)',
      '|',
      '└── • TableScan',
      `       ${scan}`,
      '       order: UNDEFINED',
      '',
      '       Execution:',
      '        records returned: 10',
      '        latency: 1.83 s',
      '        records scanned: 48610',
      '',
    ].join('\n'),
  )

  if (explain === null) {
    throw new Error('no explain')
  }

  return explain
}

const QUERY =
  "db.pipeline().collection('orders').where(field('status').equal('paid')).sort(field('total').descending())"
const ORDERS = treeOf('source: /orders')
const json = (...indexes: unknown[]) => JSON.stringify({ indexes })
const STATUS_TOTAL = {
  collectionGroup: 'orders',
  fields: [
    { fieldPath: 'status', order: 'ASCENDING' },
    { fieldPath: 'total', order: 'DESCENDING' },
  ],
}
const native = { explain: ORDERS, query: QUERY, isMongo: false }

describe('the check of the index JSON in the answer', () => {
  it('is COLLECTION when the source is a collection of the tree, reading only the collection, fields and directions', () => {
    const plan = readIndexPlan(json(STATUS_TOTAL), native)

    expect(plan).toEqual({ ...STATUS_TOTAL, queryScope: 'COLLECTION', isMongo: false })
    expect(plan === null ? null : newIndexOf(plan)).toEqual({
      queryScope: 'COLLECTION',
      fields: STATUS_TOTAL.fields,
      density: 'DENSE',
    })
  })

  it('a collection group (`**/`) and partition=null of an aggregation are COLLECTION_GROUP', () => {
    for (const scan of ['source: **/orders', 'source: PartitionedSource[kind=orders, namespace=, partition=null]']) {
      expect(readIndexPlan(json(STATUS_TOTAL), { ...native, explain: treeOf(scan) })?.queryScope, scan).toBe(
        'COLLECTION_GROUP',
      )
    }

    expect(sourceOfTree(treeOf('source: PartitionedSource[kind=orders, namespace=, partition=/]'))).toEqual({
      collectionGroup: 'orders',
      isGroup: false,
    })
    expect(sourceOfTree(treeOf('source: /shops/s1/orders'))).toEqual({ collectionGroup: 'orders', isGroup: false })
    expect(sourceOfTree(treeOf('index: /orders (status ASC, total DESC)@[id = CICAgJiUpoMK]'))).toEqual({
      collectionGroup: 'orders',
      isGroup: false,
    })
  })

  it('MongoDB compatibility is always COLLECTION_GROUP with multikey and MONGODB_COMPATIBLE_API', () => {
    const plan = readIndexPlan(json(STATUS_TOTAL), { ...native, explain: treeOf('source: **/orders'), isMongo: true })

    expect(plan === null ? null : newIndexOf(plan)).toEqual({
      queryScope: 'COLLECTION_GROUP',
      fields: STATUS_TOTAL.fields,
      density: 'DENSE',
      apiScope: 'MONGODB_COMPATIBLE_API',
      multikey: true,
    })
  })

  it('drops proposals that fail and takes the first one that passes', () => {
    const bad = [
      { ...STATUS_TOTAL, collectionGroup: 'users' },
      { ...STATUS_TOTAL, fields: [] },
      { ...STATUS_TOTAL, fields: [...STATUS_TOTAL.fields, { fieldPath: 'status', order: 'DESCENDING' }] },
      { ...STATUS_TOTAL, fields: [{ fieldPath: 'status', order: 'ASC' }] },
      { ...STATUS_TOTAL, fields: [{ fieldPath: 'status', order: 'ASCENDING', mode: 'x' }] },
      { ...STATUS_TOTAL, fields: [{ fieldPath: 'country', order: 'ASCENDING' }] },
      {
        ...STATUS_TOTAL,
        fields: Array.from({ length: 101 }, (_, at) => ({ fieldPath: `f${at}`, order: 'ASCENDING' })),
      },
      {
        ...STATUS_TOTAL,
        fields: [
          { fieldPath: 'status', arrayConfig: 'CONTAINS' },
          { fieldPath: 'total', arrayConfig: 'CONTAINS' },
        ],
      },
    ]

    for (const one of bad) {
      expect(readIndexPlan(json(one), native), JSON.stringify(one).slice(0, 80)).toBeNull()
    }

    expect(readIndexPlan(json(...bad, STATUS_TOTAL), native)?.fields).toEqual(STATUS_TOTAL.fields)
    expect(readIndexPlan('{"indexes":', native)).toBeNull()
    expect(readIndexPlan(null, native)).toBeNull()
  })

  it('one array field is for Native only: on MongoDB compatibility multikey handles arrays', () => {
    const tags = { collectionGroup: 'orders', fields: [{ fieldPath: 'status', arrayConfig: 'CONTAINS' }] }

    expect(readIndexPlan(json(tags), native)?.fields).toEqual(tags.fields)
    expect(readIndexPlan(json(tags), { ...native, explain: treeOf('source: **/orders'), isMongo: true })).toBeNull()
  })

  it('the index IDs used by the scan nodes of the tree: `@[id = …]`', () => {
    expect(indexIdsOfTree(treeOf('index: /orders (status ASC, total DESC)@[id = CICAgJiUpoMK]'))).toEqual([
      'CICAgJiUpoMK',
    ])
    expect(indexIdsOfTree(ORDERS)).toEqual([])
    expect(indexIdOfName(INDEX_NAME)).toBe('CICAgJiUpoMK')
  })

  it('the same index: collection group, scope, fields and their order', () => {
    const plan = readIndexPlan(json(STATUS_TOTAL), native) as IndexPlan
    const swapped = { ...plan, fields: [...plan.fields].reverse() }

    expect(isSamePlan(plan, { ...plan })).toBe(true)
    expect(isSamePlan(plan, swapped)).toBe(false)
    expect(isSamePlan(plan, { ...plan, queryScope: 'COLLECTION_GROUP' })).toBe(false)
  })
})

describe('the job: creating, progress, comparison, deletion', () => {
  const plan = readIndexPlan(json(STATUS_TOTAL), native) as IndexPlan
  const key = indexJobKey(DATABASE, QUERY)
  const request = (patch: Partial<IndexCreateRequest> = {}): IndexCreateRequest => ({
    key,
    target: TARGET,
    account: 'me@example.com',
    surface: 'editor',
    edition: 'enterprise',
    plan,
    before: { readUnits: 5000, latency: '1.84 s' },
    ...patch,
  })
  let operation: any

  beforeEach(() => {
    vi.useFakeTimers()
    fakeBrowser.reset()
    resetIndexJobsForTest()
    api.calls = []
    tracked.tools = []
    operation = { name: OPERATION, metadata: { state: 'PROCESSING' } }
    api.answer = (_type, data) => {
      if (data.request.op === 'createIndex') {
        return { account: 'me@example.com', result: { name: OPERATION, metadata: { index: INDEX_NAME } } }
      }

      if (data.request.op === 'getOperation') {
        return { account: 'me@example.com', result: operation }
      }

      return { account: 'me@example.com', result: {} }
    }
  })

  afterEach(async () => {
    await unmountCharts()
    vi.useRealTimers()
  })

  const stage = () => tracked.tools.map(([, detail]) => (detail as { stage: string }).stage)

  it('reads the operation every 5 seconds after creating to update the progress, and is created when it finishes', async () => {
    await createIndexJob(request())

    expect(api.calls[0]).toEqual({
      type: 'firestoreIndex',
      data: {
        account: 'me@example.com',
        target: TARGET,
        request: { op: 'createIndex', collectionGroup: 'orders', index: newIndexOf(plan) },
      },
    })
    expect(readIndexJob(key)).toMatchObject({ status: 'building', operation: OPERATION, indexName: INDEX_NAME })

    operation = { ...operation, metadata: { progressDocuments: { completedWork: '37', estimatedWork: '100' } } }
    await vi.advanceTimersByTimeAsync(5_000)

    expect(api.calls[1]?.data.request).toEqual({ op: 'getOperation', operation: OPERATION })
    expect(readIndexJob(key)?.progress).toBe(37)

    operation = { done: true, metadata: {}, response: { name: INDEX_NAME, state: 'READY' } }
    await vi.advanceTimersByTimeAsync(5_000)

    expect(readIndexJob(key)).toMatchObject({ status: 'built', progress: null, builtAt: expect.any(Number) })
    expect(stage()).toEqual(['created', 'built'])
    expect(tracked.tools[0]).toEqual([
      'explain_gemini_index',
      { surface: 'editor', edition: 'enterprise', stage: 'created' },
    ])

    await vi.advanceTimersByTimeAsync(20_000)
    expect(api.calls).toHaveLength(3)
  })

  it('the progress never exceeds 99 before the end, and is null without an estimate', () => {
    expect(progressOf({ progressDocuments: { completedWork: '6', estimatedWork: '6' } })).toBe(99)
    expect(progressOf({ progressDocuments: { completedWork: '0', estimatedWork: '6' } })).toBe(0)
    expect(progressOf({ state: 'INITIALIZING' })).toBeNull()
    expect(progressOf(null)).toBeNull()
  })

  it('fails with the text of Google as is when the operation ends in an error', async () => {
    await createIndexJob(request())

    operation = { done: true, error: { code: 9, message: 'Index build failed: too many index entries' } }
    await vi.advanceTimersByTimeAsync(5_000)

    expect(readIndexJob(key)).toMatchObject({
      status: 'failed',
      failure: { kind: 'other', action: 'create', text: 'Index build failed: too many index entries' },
    })
    expect(tracked.tools.at(-1)?.[1]).toMatchObject({ stage: 'failed', failure_reason: 'other', action: 'create' })
  })

  it('reports exists if it already exists, consent for access, iam for IAM, and the received text otherwise', async () => {
    const failWith = async (error: Error) => {
      resetIndexJobsForTest()
      api.answer = () => {
        throw error
      }
      await createIndexJob(request())

      return readIndexJob(key)
    }

    expect((await failWith(new GoogleApiError('ALREADY_EXISTS', 'index already exists')))?.status).toBe('exists')
    expect((await failWith(new GoogleApiError('google_api_consent_cancelled')))?.failure?.kind).toBe('consent')
    expect((await failWith(new GoogleApiError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED')))?.failure?.kind).toBe(
      'iam',
    )
    expect((await failWith(new GoogleApiError('RESOURCE_EXHAUSTED', 'too many composite indexes')))?.failure).toEqual({
      kind: 'other',
      action: 'create',
      text: 'RESOURCE_EXHAUSTED: too many composite indexes',
    })
  })

  it('compares only runs that arrive after the index is finished, and reports whether it was used and the read units before and after', async () => {
    await createIndexJob(request())
    operation = { done: true, response: { name: INDEX_NAME } }
    await vi.advanceTimersByTimeAsync(5_000)

    const job = readIndexJob(key)
    const builtAt = job?.builtAt ?? 0

    expect(isAfterBuild(job, builtAt - 1)).toBe(false)
    expect(isAfterBuild(job, builtAt + 1)).toBe(true)

    markIndexCompared(key, { readUnits: 3, latency: '24.12 ms', used: true })
    markIndexCompared(key, { readUnits: 9, latency: '30 ms', used: false })

    expect(readIndexJob(key)).toMatchObject({
      status: 'compared',
      after: { readUnits: 3, latency: '24.12 ms', used: true },
    })
    expect(tracked.tools.at(-1)?.[1]).toEqual({
      surface: 'editor',
      edition: 'enterprise',
      stage: 'compared',
      used: true,
      read_units_before: 5000,
      read_units_after: 3,
    })
    expect(stage().filter((one) => one === 'compared')).toHaveLength(1)
  })

  it('deletes only that index, and adds the failure to the previous state if it cannot', async () => {
    await createIndexJob(request())
    operation = { done: true, response: { name: INDEX_NAME } }
    await vi.advanceTimersByTimeAsync(5_000)
    markIndexCompared(key, { readUnits: 9000, latency: '2 s', used: false })

    api.answer = () => {
      throw new GoogleApiError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED')
    }
    await deleteIndexJob(key, TARGET, 'me@example.com')

    expect(readIndexJob(key)).toMatchObject({ status: 'compared', failure: { kind: 'iam', action: 'delete' } })

    api.answer = (_type, data) => {
      api.calls.push({ type: 'deleted', data })
      return { account: 'me@example.com', result: {} }
    }
    await deleteIndexJob(key, TARGET, 'me@example.com')

    expect(api.calls.at(-1)?.data.request).toEqual({ op: 'deleteIndex', index: INDEX_NAME })
    expect(readIndexJob(key)).toMatchObject({ status: 'deleted', failure: null })
    expect(stage().slice(-2)).toEqual(['failed', 'deleted'])
  })

  it('keeps reading the progress of a creating job stored on the device, and drops entries older than 7 days or with the wrong shape', async () => {
    const now = Date.now()
    const kept = {
      key,
      database: DATABASE,
      surface: 'script',
      edition: 'enterprise',
      plan,
      before: { readUnits: 4112, latency: '1,420.36 ms' },
      status: 'building',
      operation: OPERATION,
      indexName: INDEX_NAME,
      progress: 10,
      builtAt: null,
      after: null,
      createdAt: now - 60_000,
    }

    await fakeBrowser.storage.local.set({
      [INDEX_JOBS_KEY]: [
        kept,
        { ...kept, key: 'old', createdAt: now - 8 * 24 * 60 * 60 * 1000 },
        { ...kept, key: 'bad', status: 'failed' },
        { key: 'broken' },
      ],
    })

    const { result, unmount } = await renderJob(key)

    expect(result.current).toMatchObject({ status: 'building', progress: 10, surface: 'script' })
    expect(readIndexJob('old')).toBeNull()
    expect(readIndexJob('bad')).toBeNull()

    operation = { done: true, response: { name: INDEX_NAME } }
    await vi.advanceTimersByTimeAsync(5_000)

    expect(result.current?.status).toBe('built')

    const stored = (await fakeBrowser.storage.local.get(INDEX_JOBS_KEY))[INDEX_JOBS_KEY] as { status: string }[]

    expect(stored.map((one) => one.status)).toEqual(['built'])
    await unmount()
  })

  it('stores only creating, created and compared on the device, not failed, exists or removed', async () => {
    api.answer = () => {
      throw new GoogleApiError('ALREADY_EXISTS', 'exists')
    }
    await createIndexJob(request())
    await vi.advanceTimersByTimeAsync(0)

    expect((await fakeBrowser.storage.local.get(INDEX_JOBS_KEY))[INDEX_JOBS_KEY]).toEqual([])
  })
})

/** Renders the hook: it reads from the device and keeps reading the progress. */
async function renderJob(key: string) {
  const result: { current: ReturnType<typeof useIndexJob> } = { current: null }

  function Probe() {
    result.current = useIndexJob(key)

    return null
  }

  const mounted = await mountChart(<Probe />)

  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })

  return { result, unmount: mounted.unmount }
}
