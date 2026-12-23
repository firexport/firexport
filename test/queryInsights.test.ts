import { describe, expect, it } from 'vitest'

import {
  QUERY_INSIGHTS_CHARS_PER_MESSAGE_LIMIT,
  QUERY_INSIGHTS_PER_MESSAGE_LIMIT,
  durationToMs,
  queryInsightFileRows,
  readQueryInsightRecord,
  readQueryInsightsInterval,
  readQueryInsightsList,
} from '../utils/queryInsights'
import { fixture, fixtureQueries } from './helpers/queryInsightsPage'

// **This is a regression test.** The response allowlist of Firestore > Query insights and the rows of the file
// (utils/queryInsights.ts, 2026-11-09). This is the spec of a new behavior, so it asserts it as the correct behavior.
// The response is the real one in test/fixtures/query-insights/ (2026-11-09, 24 hours of `(default)` in
// `firexport-test`, with 12 picked out of 100: one without reads, Datastore's `__kind__`, decimal averages, a
// subcollection (a real document path in queryJson), a COUNT aggregation, a runQuery with explain).
//
// **What this does not prove**: the shape of `errorCount` (it was not seen that day; it is a guess from "Error count"
// in the documentation, as an int64 string), and the queryJson of a query with a filter.

const INTERVAL = { start: '2026-11-08T08:00:00.000Z', end: '2026-11-09T08:00:00.000Z' }

describe('readQueryInsightsList: the allowlist', () => {
  it('carries all 12 of the real response, and the carried fields are within the eleven allowed ones', () => {
    const records = readQueryInsightsList(JSON.parse(fixture('default.aggregated.response.json')))

    expect(records).toHaveLength(12)

    const allowed = new Set([
      'id',
      'text',
      'api',
      'execCount',
      'errorCount',
      'totalReadOperations',
      'avgExecutionDuration',
      'avgResultsReturned',
      'avgDocumentsScanned',
      'avgIndexEntriesScanned',
      'queryJson',
    ])

    for (const record of records ?? []) {
      expect(Object.keys(record).every((key) => allowed.has(key))).toBe(true)
    }

    expect(records?.map((record) => record.text)).toEqual(fixtureQueries().map((query) => query.text))
  })

  it('is idempotent on its own output: the receiving side filters again with the same function and gets the same', () => {
    const once = readQueryInsightsList(JSON.parse(fixture('default.aggregated.response.json')))
    const twice = readQueryInsightsList({ topQueries: { queries: once } })

    expect(twice).toEqual(once)
  })

  it('drops unknown fields', () => {
    const [record] =
      readQueryInsightsList({
        topQueries: { queries: [{ id: '1', text: 'COLLECTION /a', plantedKey: 'PLANTED', execCount: '3' }] },
      }) ?? []

    expect(record).toEqual({ id: '1', text: 'COLLECTION /a', execCount: '3' })
  })

  it('drops the whole item when a field that is present is malformed, so that no row goes out with a changed meaning because it reads as 0', () => {
    const queries = [
      { id: '1', text: 'ok' },
      { id: '2', text: 'bad count', execCount: '-1' },
      { id: '3', text: 'bad duration', avgExecutionDuration: '12ms' },
      { id: '4', text: 'bad average', avgResultsReturned: -1 },
      { id: '5', text: 'bad api', api: 'api firestore' },
      { id: '6', text: 'bad json', queryJson: { parent: 'x' } },
      { id: 'x', text: 'bad id' },
      { id: '8', text: '' },
      { id: '9' },
      'not an object',
    ]

    expect(readQueryInsightsList({ topQueries: { queries } })?.map((record) => record.id)).toEqual(['1'])
  })

  it('when an int64 field comes as a number (another serialization), carries only a non-negative integer, as a string', () => {
    expect(readQueryInsightRecord({ id: '1', text: 'q', execCount: 7 })).toEqual({ id: '1', text: 'q', execCount: '7' })
    expect(readQueryInsightRecord({ id: '1', text: 'q', execCount: 1.5 })).toBeNull()
  })

  it('an empty list without topQueries or queries (measured: a period without queries), and null when it does not have the right shape', () => {
    expect(readQueryInsightsList({})).toEqual([])
    expect(readQueryInsightsList({ topQueries: {} })).toEqual([])
    expect(readQueryInsightsList(null)).toBeNull()
    expect(readQueryInsightsList([])).toBeNull()
    expect(readQueryInsightsList({ topQueries: [] })).toBeNull()
    expect(readQueryInsightsList({ topQueries: { queries: {} } })).toBeNull()
  })

  it(`drops the whole message when it has more than ${QUERY_INSIGHTS_PER_MESSAGE_LIMIT} queries: a cut list is a wrong list that looks like "everything"`, () => {
    const queries = Array.from({ length: QUERY_INSIGHTS_PER_MESSAGE_LIMIT + 1 }, (_, i) => ({
      id: String(i),
      text: `q${i}`,
    }))

    expect(readQueryInsightsList({ topQueries: { queries } })).toBeNull()
    expect(readQueryInsightsList({ topQueries: { queries: queries.slice(1) } })).toHaveLength(
      QUERY_INSIGHTS_PER_MESSAGE_LIMIT,
    )
  })

  it(`drops the whole message when the sum of the characters to carry is over ${QUERY_INSIGHTS_CHARS_PER_MESSAGE_LIMIT}`, () => {
    const big = 'x'.repeat(99_000)
    const queries = Array.from({ length: 41 }, (_, i) => ({ id: String(i), text: `q${i}`, queryJson: big }))

    expect(readQueryInsightsList({ topQueries: { queries } })).toBeNull()
    expect(readQueryInsightsList({ topQueries: { queries: queries.slice(0, 40) } })).toHaveLength(40)
  })

  it('drops an item whose query text is over 10,000 characters or whose queryJson is over 100,000 (does not cut it)', () => {
    expect(readQueryInsightRecord({ id: '1', text: 'x'.repeat(10_001) })).toBeNull()
    expect(readQueryInsightRecord({ id: '1', text: 'q', queryJson: 'x'.repeat(100_001) })).toBeNull()
    expect(readQueryInsightRecord({ id: '1', text: 'x'.repeat(10_000) })).not.toBeNull()
  })
})

describe('readQueryInsightsInterval: the period of the request body', () => {
  it('reads the period from the real request body', () => {
    expect(readQueryInsightsInterval(fixture('default.aggregated.request.json'))).toEqual(INTERVAL)
  })

  it('null when the type is not that of the query insights table, there is no period, it does not have the shape of a time, or it is not JSON', () => {
    const body = (patch: object) =>
      JSON.stringify({
        interval: { startTime: INTERVAL.start, endTime: INTERVAL.end },
        type: 'DATA_TYPE_QUERY',
        ...patch,
      })

    expect(readQueryInsightsInterval(body({ type: 'DATA_TYPE_OTHER' }))).toBeNull()
    expect(readQueryInsightsInterval(body({ interval: undefined }))).toBeNull()
    expect(readQueryInsightsInterval(body({ interval: { startTime: 'yesterday', endTime: INTERVAL.end } }))).toBeNull()
    expect(readQueryInsightsInterval('{not json')).toBeNull()
    expect(readQueryInsightsInterval(null)).toBeNull()
  })
})

describe('queryInsightFileRows: the rows of the advanced file', () => {
  const rows = queryInsightFileRows(
    readQueryInsightsList(JSON.parse(fixture('default.aggregated.response.json'))) ?? [],
    INTERVAL,
  )

  it('the column names and their order are fixed (the same names as basic + the columns only advanced has)', () => {
    expect(Object.keys(rows[0] ?? {})).toEqual([
      'query',
      'executions',
      'readOperations',
      'avgLatencyMs',
      'errors',
      'avgDocumentsScanned',
      'avgIndexEntriesScanned',
      'avgResultsReturned',
      'documentsScannedPerResult',
      'indexEntriesScannedPerResult',
      'api',
      'queryId',
      'queryJson',
      'periodStart',
      'periodEnd',
    ])
  })

  it('does not round the values of the response: a query the screen draws as 284 and 27.018', () => {
    expect(rows[0]).toMatchObject({
      query: 'COLLECTION /fx_sort_probe SELECT _none_ PageSize 1000',
      executions: 1,
      // A field missing from the response is 0 (proto3; the screen shows 0 too).
      readOperations: 0,
      avgLatencyMs: 283.615,
      errors: 0,
      avgResultsReturned: 0,
      // Without results (0) there is no ratio (the screen shows `-`).
      documentsScannedPerResult: null,
      indexEntriesScannedPerResult: null,
      api: 'API_FIRESTORE',
      queryId: '2403333242379348293',
      periodStart: INTERVAL.start,
      periodEnd: INTERVAL.end,
    })

    const collections = rows.find((row) => row.query === 'COLLECTION * SELECT __collection__ PageSize 300')

    expect(collections?.avgResultsReturned).toBe(27.017543859649123)
    expect(collections?.documentsScannedPerResult).toBeCloseTo(51.035087719298247 / 27.017543859649123, 12)
  })

  it('a Datastore `__kind__` query: api is API_DATASTORE, and the ratio uses the same formula as the screen (77 / 42)', () => {
    const kind = rows.find((row) => row.query === 'KIND __kind__')

    expect(kind).toMatchObject({ api: 'API_DATASTORE', executions: 2, readOperations: 154, avgLatencyMs: 132.294 })
    expect(kind?.documentsScannedPerResult).toBeCloseTo(77 / 42, 12)
  })

  it('carries queryJson parsed: the real document path that the screen hides as `*` is in it', () => {
    const sub = rows.find((row) => row.query === 'COLLECTION /fx_crename_parent/*/bulk2 PageSize 300')

    expect(sub?.queryJson).toMatchObject({
      parent: 'projects/firexport-test/databases/(default)/documents/fx_crename_parent/p1',
      collectionId: 'bulk2',
    })
  })

  it('queryJson is the text as it is when it cannot be parsed, and null when it is missing', () => {
    const [broken, missing] = queryInsightFileRows(
      [
        { id: '1', text: 'a', queryJson: '{broken' },
        { id: '2', text: 'b' },
      ],
      INTERVAL,
    )

    expect(broken?.queryJson).toBe('{broken')
    expect(missing?.queryJson).toBeNull()
  })

  it('durationToMs: a string of seconds to milliseconds, without a floating-point tail', () => {
    expect(durationToMs('0.283615s')).toBe(283.615)
    expect(durationToMs('1.000000001s')).toBe(1000.000001)
    expect(durationToMs('12s')).toBe(12_000)
    expect(durationToMs(undefined)).toBe(0)
  })
})
