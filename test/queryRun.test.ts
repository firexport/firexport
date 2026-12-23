import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  discardQueryRun,
  noteQueryRun,
  queryRunKeyOf,
  queryRunOf,
  readLatestQueryRun,
  resetQueryRun,
  subscribeQueryRun,
} from '../entrypoints/app.content/firestore/queryRun'

// **This is a regression test.** The last run of the query builder (2026-12-15, firestore/queryRun.ts; the result chart
// draws from this record alone). It protects:
//  - It holds **all** documents of the response **in their order** (the table merely shows them 50 at a time). 0
//    documents is a run too.
//  - The key of a run is the URL at the time the response arrived (`scopeType`, `scopeName`, `query`, and the project
//    and database), so it is not read on the screen of another query.
//  - A response that arrives while the URL is not the query builder's is not recorded.
//  - Elements with the wrong shape are skipped, and nothing throws.
//
// **What this does not prove:** that the console changes the URL before it sends the request (measured 2026-12-14, only
// in the real console), and the detection of a 'Real-time results' run.

const BIGCOLL = JSON.parse(readFileSync(new URL('./fixtures/run-query/bigcoll.json', import.meta.url), 'utf8')) as {
  runQuery: { text: string }[]
}

const BASE =
  'https://console.firebase.google.com/u/0/project/firexport-test/firestore/databases/-default-/data/~2Fbigcoll'

function builderUrl(query = '1|LIM|3/100', scopeName = '/bigcoll', database = '-default-'): URL {
  const url = new URL(BASE.replace('-default-', database))

  url.searchParams.set('view', 'query-view')
  url.searchParams.set('scopeType', 'collection')
  url.searchParams.set('scopeName', scopeName)
  url.searchParams.set('query', query)

  return url
}

const NAME = 'projects/firexport-test/databases/(default)/documents/bigcoll'

afterEach(() => {
  resetQueryRun()
})

describe('queryRunKeyOf', () => {
  it('is null when the URL has no query', () => {
    expect(queryRunKeyOf(new URL(BASE))).toBeNull()
    expect(queryRunKeyOf(new URL(`${BASE}?view=panel-view`))).toBeNull()
  })

  it('tells the scope, the query and the database apart', () => {
    const key = queryRunKeyOf(builderUrl())

    expect(queryRunKeyOf(builderUrl())).toBe(key)
    expect(queryRunKeyOf(builderUrl('1|LIM|3/50'))).not.toBe(key)
    expect(queryRunKeyOf(builderUrl('1|LIM|3/100', '/other'))).not.toBe(key)
    expect(queryRunKeyOf(builderUrl('1|LIM|3/100', '/bigcoll', 'second'))).not.toBe(key)
  })

  it('ignores the parts of the URL that are not the run', () => {
    const url = builderUrl()

    url.searchParams.set('hl', 'ko')
    url.pathname = url.pathname.replace('~2Fbigcoll', '~2Fold')

    expect(queryRunKeyOf(url)).toBe(queryRunKeyOf(builderUrl()))
  })
})

describe('noteQueryRun', () => {
  it('keeps every document of the real response, in order', () => {
    const elements = JSON.parse(BIGCOLL.runQuery[0]?.text ?? '[]') as { document?: { name: string } }[]
    const names = elements.flatMap((element) => (element.document ? [element.document.name] : []))

    noteQueryRun(elements, builderUrl(), 1234)

    const run = readLatestQueryRun()

    expect(names.length).toBeGreaterThan(50)
    expect(run?.documents.map((document) => document.name)).toEqual(names)
    expect(run?.arrivedAt).toBe(1234)
    expect(run?.key).toBe(queryRunKeyOf(builderUrl()))
    expect(run?.documents[0]?.createTime).toMatch(/^\d{4}-/)
  })

  it('records a run with no documents', () => {
    noteQueryRun([{ readTime: '2026-12-15T00:00:00Z' }], builderUrl())

    expect(readLatestQueryRun()?.documents).toEqual([])
  })

  it('skips elements that are not documents', () => {
    noteQueryRun(
      [
        null,
        'text',
        { document: null },
        { document: { name: 'not a document name', fields: {} } },
        { document: { name: `${NAME}/a` } },
        { document: { name: `${NAME}/b`, fields: [1], createTime: '', updateTime: 3 } },
        { document: { name: `${NAME}/c`, fields: { n: { integerValue: '1' } }, createTime: '2026-12-15T00:00:00Z' } },
      ],
      builderUrl(),
    )

    expect(readLatestQueryRun()?.documents).toEqual([
      { name: `${NAME}/a`, fields: {}, createTime: null, updateTime: null },
      { name: `${NAME}/b`, fields: {}, createTime: null, updateTime: null },
      { name: `${NAME}/c`, fields: { n: { integerValue: '1' } }, createTime: '2026-12-15T00:00:00Z', updateTime: null },
    ])
  })

  it('does not record a response that arrived outside the query builder', () => {
    noteQueryRun([{ document: { name: `${NAME}/a` } }], builderUrl())
    noteQueryRun([{ document: { name: `${NAME}/b` } }], new URL(`${BASE}?view=panel-view`))

    expect(readLatestQueryRun()?.documents.map((document) => document.name)).toEqual([`${NAME}/a`])
  })

  it('replaces the run and counts up on a rerun of the same query', () => {
    noteQueryRun([{ document: { name: `${NAME}/a` } }], builderUrl())

    const first = readLatestQueryRun()

    noteQueryRun([{ document: { name: `${NAME}/b` } }], builderUrl())

    const second = readLatestQueryRun()

    expect(second?.key).toBe(first?.key)
    expect(second?.id).toBe((first?.id ?? 0) + 1)
    expect(second?.documents.map((document) => document.name)).toEqual([`${NAME}/b`])
  })
})

describe('queryRunOf', () => {
  it('reads the run only on the URL it belongs to', () => {
    noteQueryRun([{ document: { name: `${NAME}/a` } }], builderUrl())

    expect(queryRunOf(builderUrl())?.documents).toHaveLength(1)
    expect(queryRunOf(builderUrl('1|LIM|3/50'))).toBeNull()
    expect(queryRunOf(new URL(BASE))).toBeNull()
  })

  it('is null after the run is discarded', () => {
    noteQueryRun([], builderUrl())
    discardQueryRun()

    expect(queryRunOf(builderUrl())).toBeNull()
    expect(readLatestQueryRun()).toBeNull()
  })
})

describe('subscribeQueryRun', () => {
  it('tells listeners about a new run and a discard, until they stop listening', () => {
    const listener = vi.fn()
    const stop = subscribeQueryRun(listener)

    noteQueryRun([], builderUrl())
    discardQueryRun()
    // With nothing to discard, it does not notify.
    discardQueryRun()

    expect(listener).toHaveBeenCalledTimes(2)

    stop()
    noteQueryRun([], builderUrl())

    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('keeps going when a listener throws', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const second = vi.fn()

    subscribeQueryRun(() => {
      throw new Error('boom')
    })
    subscribeQueryRun(second)

    expect(() => noteQueryRun([], builderUrl())).not.toThrow()
    expect(second).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalled()
  })
})
