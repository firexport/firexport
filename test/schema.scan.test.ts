import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { trackSchemaScan } from '../entrypoints/app.content/firestore/jsQuery/track'
import { schemaForQuestion } from '../entrypoints/app.content/firestore/schema/question'
import {
  LIGHT_SCAN_CHILD_LIMIT,
  LIGHT_SCAN_COLLECTION_LIMIT,
  LIGHT_SCAN_SAMPLE,
  LIGHT_SCAN_TIMEOUT_MS,
  lightScan,
  needsLightScan,
  readSchemaScan,
  resetSchemaScanForTest,
  resetSchemaScans,
  SCAN_READ_LIMIT,
  scanSchema,
  startSchemaScan,
  stopSchemaScan,
  TOP_LIST_STALE_MINUTES,
} from '../entrypoints/app.content/firestore/schema/scan'
import {
  forgetSchema,
  loadSchema,
  minuteOf,
  noteSchemaCollectionIds,
  noteSchemaEmpty,
  resetSchemaMemory,
  resetSchemaStoreForTest,
  schemaSignalOf,
} from '../entrypoints/app.content/firestore/schema/store'
import { MESSAGES } from '../utils/i18n/messages'
import { stubImportBackground } from './helpers/importDialog'

// **This is a regression test.** Script stage 4 (2026-12-16): the scan of the structure (firestore/schema/scan.ts) and
// the structure included in the question (schema/question.ts).
// What it protects:
//  - Reads go through `firestoreRead` of the background with `usage: 'script'` (`Script` in "Console usage"). The
//    account is the one given by the screen.
//  - Light scan: the top-level list (if unknown or not fetched for over 10 minutes), for each top-level collection not
//    sampled yet 10 documents (if full, the next 10 in document ID order too; up to 100 collections) and what is below
//    the first 3 documents, and 5 documents for each subcollection found there. It reads the documents of all top-level
//    collections first, then goes down (2026-12-18: so that collections late in name order are not missing while the
//    question waits). What was read, or had no documents, is not read again. Without permission it stops there and does
//    not throw.
//  - Scan: 5 documents per collection and the subcollection lists of those documents, down to depth 3, stopping at
//    2,000 reads. Once per path shape. A failure of just that collection is skipped, and a permission error ends it
//    with an error (not recorded). ■ stops new requests and records what was read so far.
//  - Collections with no documents and only subcollections (2026-12-17, `ghost` in `TREE`): both go down with
//    `showMissing` of `listDocuments`. The light scan does not read if what is below is already known, and looks again
//    after a day if nothing was found below.
//  - Question: without an account it does not read and uses only what is known; while a Scan is running it does no
//    light scan; after 20 seconds it asks with what has been read so far (the scan keeps running); for MongoDB
//    compatibility nothing is included.
//
// The background is a fake: it answers `listCollectionIds` and `runQuery` from a table of document path → fields. The
// order, paging and billing of the real Firestore are checked in the dev browser.

const tracked = vi.hoisted(() => [] as unknown[][])

vi.mock('../entrypoints/app.content/views', () => ({
  trackConsoleTool: (...args: unknown[]) => tracked.push(args),
}))

const TARGET = { projectId: 'demo', databaseId: '(default)' }
const DB = 'projects/demo/databases/(default)'
const ACCOUNT = 'dev@example.com'
const WORDS = {
  structure: MESSAGES.en.jsQuery.gemini.prompt.structure,
  groups: MESSAGES.en.jsQuery.gemini.prompt.groups,
  noDocuments: MESSAGES.en.jsQuery.gemini.prompt.noDocuments,
  missing: MESSAGES.en.jsQuery.gemini.prompt.missing,
  keyedMap: MESSAGES.en.jsQuery.gemini.prompt.keyedMap,
}

type Tree = { [path: string]: object }
type Request = {
  op: string
  parent: string
  collection?: string
  showMissing?: boolean
  pageSize?: number
  pageToken?: string
  structuredQuery?: any
}

/**
 * Table → the background's answer. If `fail(request)` gives a string, it answers with a GoogleApiError of that code.
 */
function fakeFirestore(
  tree: Tree,
  fail: (request: Request) => string | null = () => null,
  delay: (request: Request) => number = () => 0,
) {
  const paths = Object.keys(tree).sort()
  const requests: Request[] = []

  const sent = stubImportBackground({
    firestoreRead: (data: any) => {
      const wait = delay(data.request as Request)

      return wait === 0
        ? answer(data)
        : new Promise((resolve) => {
            setTimeout(() => resolve(answer(data)), wait)
          })
    },
  })

  function answer(data: any) {
    {
      const request = data.request as Request

      requests.push(request)

      const code = fail(request)

      if (code !== null) {
        return { error: { name: 'GoogleApiError', message: code } }
      }

      if (request.op === 'listCollectionIds') {
        const depth = request.parent === '' ? 0 : request.parent.split('/').length
        const ids = [
          ...new Set(
            paths
              .filter((path) => request.parent === '' || path.startsWith(`${request.parent}/`))
              .filter((path) => path.split('/').length >= depth + 2)
              .map((path) => path.split('/')[depth] as string),
          ),
        ]
        const start = Number(request.pageToken ?? 0)
        const end = start + (request.pageSize ?? 300)
        const page = ids.slice(start, end)

        return {
          data: {
            account: ACCOUNT,
            result: end < ids.length ? { collectionIds: page, nextPageToken: String(end) } : { collectionIds: page },
          },
        }
      }

      if (request.op === 'runQuery') {
        const id = request.structuredQuery.from[0].collectionId
        const collection = request.parent === '' ? id : `${request.parent}/${id}`
        const depth = collection.split('/').length
        const inCollection = paths.filter(
          (path) => path.startsWith(`${collection}/`) && path.split('/').length === depth + 1,
        )
        // Descending document ID requires an index on Standard (measured 2026-12-18), so the fake refuses it too. The
        // cursor starts after that document.
        if (request.structuredQuery.orderBy?.[0]?.direction === 'DESCENDING') {
          return { error: { name: 'GoogleApiError', message: 'FAILED_PRECONDITION' } }
        }

        const after = request.structuredQuery.startAt?.values?.[0]?.referenceValue as string | undefined
        const documents = (
          after === undefined ? inCollection : inCollection.filter((path) => `${DB}/documents/${path}` > after)
        )
          .slice(0, request.structuredQuery.limit)
          .map((path) => ({ document: { name: `${DB}/documents/${path}`, fields: tree[path] } }))

        return { data: { account: ACCOUNT, result: documents.length > 0 ? documents : [{ readTime: 'x' }] } }
      }

      // With `showMissing` it also gives IDs that have no document and only something below them. Such an element has
      // only `name` (measured 2026-12-17).
      if (request.op === 'listDocuments' && request.showMissing === true) {
        const collection = request.collection as string
        const depth = collection.split('/').length
        const ids = [
          ...new Set(
            paths
              .filter((path) => path.startsWith(`${collection}/`))
              .map((path) =>
                path
                  .split('/')
                  .slice(0, depth + 1)
                  .join('/'),
              ),
          ),
        ]
        const documents = ids.slice(0, request.pageSize).map((path) => ({ name: `${DB}/documents/${path}` }))

        return { data: { account: ACCOUNT, result: documents.length > 0 ? { documents } : {} } }
      }

      return { error: { name: 'GoogleApiError', message: 'INVALID_ARGUMENT' } }
    }
  }

  return { requests, sent }
}

const string = { stringValue: 'x' }

const TREE: Tree = {
  'users/u1': { name: string },
  'users/u1/orders/o1': { total: { doubleValue: 1 } },
  'users/u1/orders/o1/items/i1': { sku: string },
  'users/u1/orders/o1/items/i1/deep/d1': { x: string },
  'logs/l1': { level: string },
  'ghost/g1/sub/s1': { y: string },
}

beforeEach(() => {
  resetSchemaStoreForTest()
  resetSchemaScanForTest()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('scanSchema: Scan', () => {
  it('goes to depth 3 including subcollections, once per path shape, remembers collections with no documents, and counts reads as script', async () => {
    const { requests, sent } = fakeFirestore(TREE)
    const found: number[] = []
    const result = await scanSchema(
      { target: TARGET, account: ACCOUNT },
      { signal: new AbortController().signal, onFound: (n) => found.push(n) },
    )

    expect(result).toEqual({ outcome: 'done', found: 6, reads: 13, error: null })
    expect(found.at(-1)).toBe(6)
    expect(
      requests.filter((request) => request.op === 'runQuery').every((request) => request.structuredQuery.limit === 5),
    ).toBe(true)
    expect(sent.every(({ data }) => data.usage === 'script' && data.account === ACCOUNT)).toBe(true)

    const schema = await loadSchema(DB)

    expect(Object.keys(schema.c).sort()).toEqual([
      'ghost',
      'ghost/{id}/sub',
      'logs',
      'users',
      'users/{id}/orders',
      'users/{id}/orders/{id}/items',
    ])
    expect(schema.c.ghost?.e).toBeDefined()
    expect(schema.c['ghost/{id}/sub']?.f?.y?.[0]).toBe('s')
    expect(schema.c['users/{id}/orders/{id}/items']?.f?.sku?.[0]).toBe('s')
    expect(schemaSignalOf(DB).scan).toEqual({ at: expect.any(Number), n: 6 })
  })

  it('ends with an error and records nothing without permission', async () => {
    fakeFirestore(TREE, () => 'PERMISSION_DENIED')

    const result = await scanSchema({ target: TARGET }, { signal: new AbortController().signal })

    expect(result).toMatchObject({ outcome: 'error', found: 0, reads: 0 })
    expect((result.error as { code?: string }).code).toBe('PERMISSION_DENIED')
    expect(schemaSignalOf(DB).scan).toBeNull()
  })

  it('skips a failure of just that collection', async () => {
    fakeFirestore(TREE, (request) =>
      request.op === 'runQuery' && request.structuredQuery.from[0].collectionId === 'logs'
        ? 'FAILED_PRECONDITION'
        : null,
    )

    const result = await scanSchema({ target: TARGET }, { signal: new AbortController().signal })

    expect(result).toMatchObject({ outcome: 'done', found: 6 })
  })

  it('■: sends no new requests, gives stopped, and records what was read so far', async () => {
    const controller = new AbortController()
    const { requests } = fakeFirestore(TREE)
    const result = await scanSchema(
      { target: TARGET },
      {
        signal: controller.signal,
        onFound: (n) => {
          if (n === 3) {
            controller.abort()
          }
        },
      },
    )

    expect(result.outcome).toBe('stopped')
    expect(requests).toHaveLength(1)
    expect(schemaSignalOf(DB).scan).toEqual({ at: expect.any(Number), n: 3 })
  })

  it('stops at 2,000 reads', async () => {
    const tree: Tree = {}

    for (let c = 0; c < 300; c += 1) {
      for (let d = 0; d < 5; d += 1) {
        tree[`c${String(c).padStart(3, '0')}/d${d}`] = { a: string }
      }
    }

    fakeFirestore(tree)

    const result = await scanSchema({ target: TARGET }, { signal: new AbortController().signal })

    expect(result.outcome).toBe('done')
    expect(result.reads).toBeGreaterThanOrEqual(SCAN_READ_LIMIT)
    expect(result.reads).toBeLessThan(SCAN_READ_LIMIT + 60)
  })
})

describe('when changing the active project clears the structure (2026-12-16, utils/scriptStorage.ts)', () => {
  /** Clears it at the first document read, like an open tab that hears the notice (jsQuery/reset.ts). */
  function resetOnFirstDocumentRead() {
    let isReset = false

    return fakeFirestore(TREE, (request) => {
      if (request.op === 'runQuery' && !isReset) {
        isReset = true
        void resetSchemaMemory()
        resetSchemaScans()
      }

      return null
    })
  }

  it('stops the running Scan, and records neither what was read after the clearing nor the end time', async () => {
    const { requests } = resetOnFirstDocumentRead()
    const result = await startSchemaScan({ target: TARGET, account: ACCOUNT })

    expect(result?.outcome).toBe('stopped')
    expect(requests.length).toBeLessThan(5)
    expect(readSchemaScan(DB)).toEqual({ status: 'idle' })
    expect((await loadSchema(DB)).c).toEqual({})
    expect(schemaSignalOf(DB).scan).toBeNull()
  })

  it('the light scan does not record what was read after the clearing either', async () => {
    resetOnFirstDocumentRead()

    await lightScan({ target: TARGET, account: ACCOUNT }, { signal: new AbortController().signal })

    expect((await loadSchema(DB)).c).toEqual({})
  })
})

describe('startSchemaScan: one per database', () => {
  it('does not start again while running, gives failed on an error and idle on ■', async () => {
    fakeFirestore(TREE, () => 'PERMISSION_DENIED')

    const first = startSchemaScan({ target: TARGET })

    expect(readSchemaScan(DB)).toEqual({ status: 'scanning', found: 0 })
    expect(startSchemaScan({ target: TARGET })).toBeNull()
    await first
    expect(readSchemaScan(DB)).toMatchObject({ status: 'failed' })

    const second = startSchemaScan({ target: TARGET })

    stopSchemaScan(DB)
    await expect(second).resolves.toMatchObject({ outcome: 'stopped' })
    expect(readSchemaScan(DB)).toEqual({ status: 'idle' })
  })
})

describe('lightScan: the light scan', () => {
  it('the top-level list and 10 documents of every top-level collection first, then what is below the first document and 5 documents of the subcollections found; reads nothing when called again', async () => {
    const { requests } = fakeFirestore(TREE)
    const target = (request: Request) =>
      [request.parent, request.structuredQuery.from[0].collectionId].filter(Boolean).join('/')

    await expect(lightScan({ target: TARGET }, { signal: new AbortController().signal })).resolves.toBe(true)

    const ops = requests.map((request) => request.op)

    expect(ops.slice(0, 4)).toEqual(['listCollectionIds', 'runQuery', 'runQuery', 'runQuery'])
    // `ghost`, which has no documents: one ID and the list below it. `logs` and `users`: the list below the first
    // document. Then the documents of the two subcollections found.
    expect(ops.slice(4).sort()).toEqual(
      ['listCollectionIds', 'listCollectionIds', 'listCollectionIds', 'listDocuments', 'runQuery', 'runQuery'].sort(),
    )

    const queries = requests.filter((request) => request.op === 'runQuery')

    expect(queries.slice(0, 3).map((request) => [target(request), request.structuredQuery.limit])).toEqual([
      ['ghost', LIGHT_SCAN_SAMPLE],
      ['logs', LIGHT_SCAN_SAMPLE],
      ['users', LIGHT_SCAN_SAMPLE],
    ])
    expect(queries.slice(3).map((request) => [target(request), request.structuredQuery.limit])).toEqual(
      expect.arrayContaining([
        ['ghost/g1/sub', 5],
        ['users/u1/orders', 5],
      ]),
    )

    const schema = await loadSchema(DB)

    expect(Object.keys(schema.c).sort()).toEqual(['ghost', 'ghost/{id}/sub', 'logs', 'users', 'users/{id}/orders'])
    expect(schema.c['ghost/{id}/sub']?.f?.y?.[0]).toBe('s')
    expect(schema.c['users/{id}/orders']?.f?.total?.[0]).toBe('d')
    expect(needsLightScan(schema)).toBe(false)

    await expect(lightScan({ target: TARGET }, { signal: new AbortController().signal })).resolves.toBe(false)
    expect(requests).toHaveLength(10)
  })

  it('reads the next 10 when the sample is full (a cursor in document ID order) and marks fields that are only in some documents with ?', async () => {
    const tree: Tree = {}

    for (let d = 0; d < 15; d += 1) {
      tree[`big/d${String(d).padStart(2, '0')}`] = d < 12 ? { a: string, age: { integerValue: '1' } } : { a: string }
    }

    const { requests } = fakeFirestore(tree)

    await lightScan({ target: TARGET }, { signal: new AbortController().signal })

    expect(
      requests
        .filter((request) => request.op === 'runQuery')
        .map((request) => [
          request.structuredQuery.limit,
          request.structuredQuery.orderBy?.[0]?.direction ?? null,
          request.structuredQuery.startAt?.values?.[0]?.referenceValue ?? null,
        ]),
    ).toEqual([
      [LIGHT_SCAN_SAMPLE, 'ASCENDING', null],
      [LIGHT_SCAN_SAMPLE, 'ASCENDING', `${DB}/documents/big/d09`],
    ])

    const big = (await loadSchema(DB)).c.big

    expect(big?.f?.a?.[0]).toBe('s')
    expect(big?.f?.age?.[0]).toBe('i?')
    expect(big?.k).toBeDefined()
  })

  it('reads the documents of all top-level collections first when jobs pile up; going down and widening come after', async () => {
    const tree: Tree = {}

    for (let c = 0; c < 40; c += 1) {
      const id = `c${String(c).padStart(2, '0')}`

      for (let d = 0; d < 12; d += 1) {
        tree[`${id}/d${String(d).padStart(2, '0')}`] = { a: string }
      }

      tree[`${id}/d00/sub/x`] = { y: string }
    }

    const { requests } = fakeFirestore(tree)

    await lightScan({ target: TARGET }, { signal: new AbortController().signal })

    const isTop = (request: Request) =>
      request.op === 'runQuery' && request.parent === '' && request.structuredQuery.startAt === undefined
    const lastTop = requests.findLastIndex(isTop)
    const firstOther = requests.findIndex((request, index) => index > 0 && !isTop(request))

    expect(requests.filter(isTop)).toHaveLength(40)
    expect(lastTop).toBeLessThan(firstOther)
  })

  it('reads the known collections first while a stale top-level list is being fetched, and does not record collections missing from the list again', async () => {
    const { requests } = fakeFirestore({ 'logs/l1': { level: string }, 'users/u1': { name: string } })
    const old = minuteOf(Date.now()) - 60

    noteSchemaCollectionIds(DB, '', ['logs', 'gone'], { complete: true, now: old })

    await lightScan({ target: TARGET }, { signal: new AbortController().signal })

    const top = (request: Request) => (request.parent === '' ? request.structuredQuery?.from[0].collectionId : null)

    expect(requests[0]?.op).toBe('listCollectionIds')
    expect(requests.slice(1, 3).map(top).sort()).toEqual(['gone', 'logs'])
    expect(requests.filter((request) => top(request) === 'users')).toHaveLength(1)
    expect(Object.keys((await loadSchema(DB)).c).sort()).toEqual(['logs', 'users'])
  })

  it('reads no more when what is below a collection with no documents is already known', async () => {
    const { requests } = fakeFirestore({ 'ghost/g1/sub/s1': { y: string } })

    noteSchemaCollectionIds(DB, 'ghost', ['sub'])
    await lightScan({ target: TARGET }, { signal: new AbortController().signal })

    expect(requests.map((request) => request.op)).toEqual(['listCollectionIds', 'runQuery'])
  })

  it(`reads up to ${LIGHT_SCAN_CHILD_LIMIT} collections below one collection with no documents, and records all the names`, async () => {
    const tree: Tree = {}

    for (let c = 0; c < 8; c += 1) {
      tree[`ghost/g1/sub${c}/s1`] = { y: string }
    }

    const { requests } = fakeFirestore(tree)

    await lightScan({ target: TARGET }, { signal: new AbortController().signal })

    expect(requests.filter((request) => request.op === 'runQuery')).toHaveLength(1 + LIGHT_SCAN_CHILD_LIMIT)
    expect(Object.keys((await loadSchema(DB)).c)).toHaveLength(9)
  })

  it('looks again after a day at a collection where neither documents nor anything below was found, which also fills in what 2.0.5 recorded', async () => {
    const now = minuteOf(Date.now())

    noteSchemaCollectionIds(DB, '', ['ghost'], { complete: true, now })
    noteSchemaEmpty(DB, 'ghost', now)

    const schema = await loadSchema(DB)

    expect(needsLightScan(schema, now)).toBe(false)
    noteSchemaCollectionIds(DB, '', ['ghost'], { complete: true, now: now + TOP_LIST_STALE_MINUTES + 1 })
    expect(needsLightScan(schema, now + TOP_LIST_STALE_MINUTES + 1)).toBe(true)
    noteSchemaCollectionIds(DB, 'ghost', ['sub'], { now })
    expect(needsLightScan(schema, now + TOP_LIST_STALE_MINUTES + 1)).toBe(false)
  })

  it('needs a light scan when the top-level list is old (here, over a day)', async () => {
    noteSchemaCollectionIds(DB, '', [], { complete: true, now: minuteOf(Date.now()) - TOP_LIST_STALE_MINUTES - 1 })

    expect(needsLightScan(await loadSchema(DB))).toBe(true)
  })

  it(`up to ${LIGHT_SCAN_COLLECTION_LIMIT} at a time, those to read first at the front`, async () => {
    const tree: Tree = {}

    for (let c = 0; c < 120; c += 1) {
      tree[`c${String(c).padStart(3, '0')}/d`] = { a: string }
    }

    const { requests } = fakeFirestore(tree)

    await lightScan({ target: TARGET }, { signal: new AbortController().signal, first: ['c119'] })

    const queried = requests.filter((request) => request.op === 'runQuery')

    expect(queried).toHaveLength(LIGHT_SCAN_COLLECTION_LIMIT)
    expect(queried[0]?.structuredQuery.from[0].collectionId).toBe('c119')
    expect(needsLightScan(await loadSchema(DB))).toBe(true)
  })

  it('skips a failure of one collection and reads the rest; only a permission failure stops it', async () => {
    const { requests } = fakeFirestore(TREE, (request) =>
      request.op === 'runQuery' && request.structuredQuery.from[0].collectionId === 'logs' ? 'INVALID_ARGUMENT' : null,
    )

    await lightScan({ target: TARGET }, { signal: new AbortController().signal })

    const schema = await loadSchema(DB)

    expect(schema.c['users/{id}/orders']?.f?.total?.[0]).toBe('d')
    expect(schema.c['ghost/{id}/sub']?.f?.y?.[0]).toBe('s')
    expect(schema.c.logs?.k).toBeUndefined()
    expect(requests.length).toBeGreaterThan(4)
  })

  it('stops without throwing when there is no permission', async () => {
    fakeFirestore(TREE, () => 'PERMISSION_DENIED')

    await expect(lightScan({ target: TARGET }, { signal: new AbortController().signal })).resolves.toBe(false)
  })
})

describe('schemaForQuestion', () => {
  const ask = (over: Partial<Parameters<typeof schemaForQuestion>[0]> = {}) =>
    schemaForQuestion({
      target: TARGET,
      account: ACCOUNT,
      request: 'logs per level',
      entered: null,
      signal: new AbortController().signal,
      onLightScan: () => {},
      words: WORDS,
      ...over,
    })

  it('includes the real fields after a light scan when the structure is not enough, with the collection named in the request first', async () => {
    fakeFirestore(TREE)

    const onLightScan = vi.fn()
    const prompt = await ask({ onLightScan })

    expect(onLightScan).toHaveBeenCalledTimes(1)
    expect(prompt.lines[0]).toBe(WORDS.structure)
    expect(prompt.lines[1]).toBe('- logs: level(string)')
    expect(prompt.lines).toContain('- users: name(string)')
    expect(prompt.lines).toContain(`- ghost (${WORDS.noDocuments})`)
    expect(prompt.lines).toContain('- ghost/{id}/sub: y(string)')
    expect(prompt.lines).toContain('- users/{id}/orders: total(double)')
    expect(prompt.collections).toBe(5)
  })

  it('does not read without an account and uses only what is known', async () => {
    const { requests } = fakeFirestore(TREE)

    noteSchemaCollectionIds(DB, '', ['users'], { complete: false })

    const onLightScan = vi.fn()

    await expect(ask({ account: null, onLightScan })).resolves.toEqual({
      lines: [WORDS.structure, '- users'],
      collections: 1,
    })
    expect(onLightScan).not.toHaveBeenCalled()
    expect(requests).toEqual([])
  })

  it('does no light scan while a Scan is running', async () => {
    const { requests } = fakeFirestore(TREE)
    const scan = startSchemaScan({ target: TARGET })
    const onLightScan = vi.fn()

    await ask({ onLightScan })
    await scan

    expect(onLightScan).not.toHaveBeenCalled()
    expect(requests.some((request) => request.structuredQuery?.limit === LIGHT_SCAN_SAMPLE)).toBe(false)
  })

  it('asks with what has been read so far after 20 seconds', async () => {
    vi.useFakeTimers()
    stubImportBackground({ firestoreRead: () => new Promise(() => {}) })

    const prompt = ask()

    expect(LIGHT_SCAN_TIMEOUT_MS).toBe(20_000)
    await vi.advanceTimersByTimeAsync(LIGHT_SCAN_TIMEOUT_MS)
    await expect(prompt).resolves.toEqual({ lines: [], collections: 0 })
  })

  it('the scan runs to the end after 20 seconds for the next question to use, and a question asked while it runs waits for it instead of reading anew', async () => {
    vi.useFakeTimers()

    // One list below a document takes 25 seconds, longer than the waiting time.
    const { requests } = fakeFirestore(
      TREE,
      () => null,
      (request) => (request.op === 'listCollectionIds' && request.parent !== '' ? 25_000 : 100),
    )
    const first = ask()

    await vi.advanceTimersByTimeAsync(LIGHT_SCAN_TIMEOUT_MS)

    const early = await first

    expect(early.lines).toContain('- users: name(string)')
    expect(early.lines).not.toContain('- users/{id}/orders: total(double)')

    const second = ask()

    await vi.advanceTimersByTimeAsync(LIGHT_SCAN_TIMEOUT_MS)

    expect((await second).lines).toContain('- users/{id}/orders: total(double)')
    expect(requests.filter((request) => request.op === 'listCollectionIds' && request.parent === '')).toHaveLength(1)
  })

  it('includes nothing for MongoDB compatibility', async () => {
    const { requests } = fakeFirestore(TREE)

    forgetSchema(DB)

    await expect(ask()).resolves.toEqual({ lines: [], collections: 0 })
    expect(requests).toEqual([])
  })
})

describe('trackSchemaScan — script_scan', () => {
  it('sends only the outcome, the range of collections found and the range of reads', () => {
    tracked.length = 0
    trackSchemaScan({ outcome: 'stopped', found: 24, reads: 130, error: new Error('secret') })

    expect(tracked).toEqual([['script_scan', { outcome: 'stopped', collections: '11-100', reads: '101-1000' }]])
  })
})
