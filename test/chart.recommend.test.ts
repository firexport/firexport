import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import type { ChartInput, QueryShape } from '../entrypoints/app.content/firestore/chart/aggregate'
import { queryShapeOfBuilder, queryShapeOfStages } from '../entrypoints/app.content/firestore/chart/query'
import {
  analyzeShape,
  columnChoices,
  isSameChart,
  patchOfCandidate,
  recommendCharts,
  resolveSpec,
} from '../entrypoints/app.content/firestore/chart/recommend'
import type { Candidate } from '../entrypoints/app.content/firestore/chart/recommend'
import type { ChartSpec } from '../entrypoints/app.content/firestore/chart/spec'
import { rowsOfPipelineRun, rowsOfQueryRun } from '../entrypoints/app.content/firestore/chart/table'
import {
  latestPipelineRun,
  resetPipelineRuns,
  saveFirestorePipelineRun,
} from '../entrypoints/app.content/firestore/pipeline'
import { noteQueryRun, readLatestQueryRun, resetQueryRun } from '../entrypoints/app.content/firestore/queryRun'
import { at, chartInput, chartRow, documentRows, inputOf } from './helpers/chartRows'

// **This is a regression test.** Rule-based suggestions (2026-12-15, firestore/chart/recommend.ts · query.ts: the
// "result shape → chart" table adapted to Firestore results). What it protects:
//  - Each of the thirteen rows of the table gives a default chart and alternatives (the first is the default chart, up
//    to three in all).
//  - Automatic aggregation: values as they are if there are no duplicates in (X, split), otherwise the sum (the average
//    for ratios), and the row count if there is no value column.
//  - Adapted to Firestore: choosing the time column (ordering field → most filled field → creation time), leaving out
//    columns with a single distinct value, not splitting by a category that differs in every row, and ranking bars for
//    descending order + limit.
//  - On top of the items set by the user or Gemini, the rest is filled in again **to fit those choices**
//    (`resolveSpec`).
//
// The time zone is fixed to UTC.

let previousTz: string | undefined

beforeAll(() => {
  previousTz = process.env.TZ
  process.env.TZ = 'UTC'
})

afterAll(() => {
  if (previousTz === undefined) {
    delete process.env.TZ
  } else {
    process.env.TZ = previousTz
  }
})

afterEach(() => {
  resetPipelineRuns()
  resetQueryRun()
})

const day = (date: number) => at(`2026-12-${String(date).padStart(2, '0')}T00:00:00Z`)

/** A candidate in short form: [id, type, X, values (column:aggregation), split, stacking]. */
function brief(candidate: Candidate): unknown[] {
  const { spec } = candidate

  return [
    candidate.id,
    spec.type,
    spec.x?.column ?? null,
    spec.y.map((value) => `${value.column ?? '*'}:${value.agg}`).join(','),
    spec.series?.column ?? null,
    spec.stack,
  ]
}

function briefs(input: ChartInput): unknown[][] {
  return recommendCharts(input).map(brief)
}

function first(input: ChartInput): ChartSpec {
  const [candidate] = recommendCharts(input)

  if (candidate === undefined) {
    throw new Error('no candidate')
  }

  return candidate.spec
}

describe('one row', () => {
  it('1 — one measure is a number', () => {
    expect(briefs(inputOf([{ total: 42 }]))).toEqual([['kpi', 'kpi', null, 'total:none', null, 'none']])
  })

  it('2 — two to four measures are numbers, with bars when they share a scale', () => {
    expect(briefs(inputOf([{ a: 10, b: 20, c: 30 }]))).toEqual([
      ['kpi', 'kpi', null, 'a:none,b:none,c:none', null, 'none'],
      ['bar', 'bar', null, 'a:none,b:none,c:none', null, 'none'],
    ])
    // Values of different scale cannot be compared with bars.
    expect(briefs(inputOf([{ a: 1, b: 5000 }]))).toEqual([['kpi', 'kpi', null, 'a:none,b:none', null, 'none']])
  })

  it('more than four measures are bars first', () => {
    expect(briefs(inputOf([{ a: 1, b: 2, c: 3, d: 4, e: 5 }]))).toEqual([
      ['bar', 'bar', null, 'a:none,b:none,c:none,d:none', null, 'none'],
      ['kpi', 'kpi', null, 'a:none,b:none,c:none,d:none', null, 'none'],
    ])
  })

  it('has nothing to draw without a number', () => {
    expect(recommendCharts(inputOf([{ name: 'a', when: day(1) }]))).toEqual([])
    expect(recommendCharts(inputOf([]))).toEqual([])
  })
})

describe('with a time column', () => {
  it('3 — one measure is a line, with bars when the points are few', () => {
    const few = inputOf(Array.from({ length: 5 }, (_, index) => ({ createdAt: day(index + 1), amount: index * 3 })))
    const many = inputOf(Array.from({ length: 20 }, (_, index) => ({ createdAt: day(index + 1), amount: index * 3 })))

    expect(briefs(few)).toEqual([
      ['line', 'line', 'createdAt', 'amount:none', null, 'none'],
      ['bar', 'bar', 'createdAt', 'amount:none', null, 'none'],
      ['area', 'area', 'createdAt', 'amount:none', null, 'none'],
    ])
    expect(briefs(many)).toEqual([
      ['line', 'line', 'createdAt', 'amount:none', null, 'none'],
      ['area', 'area', 'createdAt', 'amount:none', null, 'none'],
    ])
    expect(first(few)).toMatchObject({ sort: 'x_asc', orientation: 'vertical', zeroBase: true, legend: 'top' })
    expect(first(few).limit).toBeUndefined()
  })

  it('4 — measures of one scale are lines together', () => {
    const input = inputOf(
      Array.from({ length: 6 }, (_, index) => ({ createdAt: day(index + 1), amount: 100 + index, cost: 50 + index })),
    )

    expect(briefs(input)).toEqual([
      ['line', 'line', 'createdAt', 'amount:none,cost:none', null, 'none'],
      ['area-stacked', 'area', 'createdAt', 'amount:none,cost:none', null, 'stacked'],
    ])
  })

  it('5 — measures of different scales are a line each', () => {
    const input = inputOf(
      Array.from({ length: 6 }, (_, index) => ({ createdAt: day(index + 1), amount: 1000 + index, qty: 1 + index })),
    )
    const candidates = recommendCharts(input)

    expect(candidates.map(brief)).toEqual([
      ['line', 'line', 'createdAt', 'amount:none', null, 'none'],
      ['line-2', 'line', 'createdAt', 'qty:none', null, 'none'],
    ])
    // A chart of a single measure is called by the name of its column.
    expect(candidates.map((candidate) => candidate.name)).toEqual([
      { kind: 'type', type: 'line', variant: 'plain' },
      { kind: 'column', type: 'line', column: 'qty' },
    ])
  })

  it('6 — with a category, the line is split by it', () => {
    const input = inputOf(
      Array.from({ length: 8 }, (_, index) => ({
        createdAt: day(1 + Math.floor(index / 2)),
        status: index % 2 === 0 ? 'paid' : 'open',
        amount: 10 + index,
      })),
    )

    expect(briefs(input)).toEqual([
      ['line', 'line', 'createdAt', 'amount:none', 'status', 'none'],
      ['area-stacked', 'area', 'createdAt', 'amount:none', 'status', 'stacked'],
      ['bar-stacked', 'bar', 'createdAt', 'amount:none', 'status', 'stacked'],
    ])
    expect(first(input).series).toEqual({ column: 'status', topN: 8 })
  })

  it('6 — picks the category with the fewest values and the leftmost measure', () => {
    const input = inputOf(
      Array.from({ length: 12 }, (_, index) => ({
        createdAt: day(1 + (index % 6)),
        region: ['KR', 'US', 'JP'][index % 3],
        status: index % 2 === 0 ? 'paid' : 'open',
        amount: 10 + index,
        cost: 5 + index,
      })),
    )

    expect(briefs(input)[0]).toEqual(['line', 'line', 'createdAt', 'amount:sum', 'status', 'none'])
  })

  it('6 — leaves out the stacked area when the measure goes negative', () => {
    const input = inputOf(
      Array.from({ length: 8 }, (_, index) => ({
        createdAt: day(1 + Math.floor(index / 2)),
        status: index % 2 === 0 ? 'paid' : 'open',
        delta: index - 4,
      })),
    )

    expect(briefs(input).map((item) => item[0])).toEqual(['line', 'bar-stacked'])
  })

  it('13 — no measure counts the rows over time', () => {
    const input = inputOf([{ createdAt: day(1) }, { createdAt: day(1) }, { createdAt: day(3) }])

    expect(briefs(input)).toEqual([
      ['line', 'line', 'createdAt', '*:count', null, 'none'],
      ['bar', 'bar', 'createdAt', '*:count', null, 'none'],
    ])
  })
})

describe('without a time column', () => {
  it('7 — a category and a measure are bars by value, with a donut when the slices are few', () => {
    const input = inputOf([
      { region: 'KR', amount: 10 },
      { region: 'US', amount: 30 },
      { region: 'KR', amount: 5 },
      { region: 'JP', amount: 2 },
    ])

    expect(briefs(input)).toEqual([
      ['bar', 'bar', 'region', 'amount:sum', null, 'none'],
      ['donut', 'donut', 'region', 'amount:sum', null, 'none'],
    ])
    expect(first(input)).toMatchObject({ sort: 'y_desc', limit: { topN: 20, groupRest: true } })
    expect(recommendCharts(input)[1]?.spec.limit).toEqual({ topN: 6, groupRest: true })
  })

  it('7 — no donut with many slices or a negative value', () => {
    const many = inputOf(Array.from({ length: 14 }, (_, index) => ({ region: `r${index % 7}`, amount: index + 1 })))
    const negative = inputOf([
      { region: 'KR', amount: 10 },
      { region: 'US', amount: -30 },
      { region: 'KR', amount: 5 },
    ])

    expect(briefs(many).map((item) => item[0])).toEqual(['bar'])
    expect(briefs(negative).map((item) => item[0])).toEqual(['bar'])
  })

  it('7 — a name that differs on every row is one bar per document', () => {
    const input = inputOf([
      { title: 'alpha', views: 10 },
      { title: 'beta', views: 30 },
      { title: 'gamma', views: 20 },
    ])

    expect(briefs(input)).toEqual([
      ['bar', 'bar', 'title', 'views:none', null, 'none'],
      ['donut', 'donut', 'title', 'views:none', null, 'none'],
    ])
    // Values straight from documents do not group what is outside the top N.
    expect(first(input).limit).toEqual({ topN: 20, groupRest: false })
  })

  it('8 — a name and several measures are grouped bars, then a bar per measure', () => {
    // Leftmost goes by the column order of the console table (by name if unknown).
    const input = chartInput(
      [
        chartRow({ title: 'alpha', views: 10, likes: 4 }),
        chartRow({ title: 'beta', views: 30, likes: 9 }),
        chartRow({ title: 'gamma', views: 20, likes: 12 }),
      ],
      {},
      { columnOrder: ['title', 'views', 'likes'] },
    )
    const candidates = recommendCharts(input)

    expect(candidates.map(brief)).toEqual([
      ['bar', 'bar', 'title', 'views:none,likes:none', null, 'none'],
      ['bar-2', 'bar', 'title', 'views:none', null, 'none'],
      ['bar-3', 'bar', 'title', 'likes:none', null, 'none'],
    ])
    expect(candidates.map((candidate) => candidate.name)).toEqual([
      { kind: 'type', type: 'bar', variant: 'grouped' },
      { kind: 'column', type: 'bar', column: 'views' },
      { kind: 'column', type: 'bar', column: 'likes' },
    ])
  })

  it('9 — two categories are stacked bars, split by the one with fewer values', () => {
    const input = inputOf(
      Array.from({ length: 12 }, (_, index) => ({
        region: ['KR', 'US', 'JP'][index % 3],
        status: index % 2 === 0 ? 'paid' : 'open',
        amount: 10 + index,
      })),
    )

    expect(briefs(input)).toEqual([
      ['bar-stacked', 'bar', 'region', 'amount:sum', 'status', 'stacked'],
      ['bar', 'bar', 'region', 'amount:sum', 'status', 'none'],
    ])
    expect(recommendCharts(input)[1]?.name).toEqual({ kind: 'type', type: 'bar', variant: 'grouped' })
  })

  it('10 — two measures are a scatter, colored by a category when there is one', () => {
    const plain = inputOf(
      Array.from({ length: 6 }, (_, index) => ({ height: 150 + index * 5, weight: 50 + index * 3 })),
    )
    const colored = inputOf(
      Array.from({ length: 6 }, (_, index) => ({
        height: 150 + index * 5,
        weight: 50 + index * 3,
        team: index % 2 === 0 ? 'a' : 'b',
      })),
    )

    expect(briefs(plain)).toEqual([['scatter', 'scatter', 'height', 'weight:none', null, 'none']])
    expect(briefs(colored)).toEqual([['scatter', 'scatter', 'height', 'weight:none', 'team', 'none']])
  })

  it('11 — one measure alone is a histogram', () => {
    const input = inputOf(Array.from({ length: 30 }, (_, index) => ({ latency: index * 7 })))

    expect(briefs(input)).toEqual([['histogram', 'histogram', null, 'latency:none', null, 'none']])
    expect(first(input).x).toBeUndefined()
  })

  it('12 — categories without a measure count the rows', () => {
    const input = inputOf([{ status: 'paid' }, { status: 'open' }, { status: 'paid' }, { status: 'void' }])

    expect(briefs(input)).toEqual([
      ['bar', 'bar', 'status', '*:count', null, 'none'],
      ['donut', 'donut', 'status', '*:count', null, 'none'],
    ])
  })

  it('has nothing to draw when every text column differs on every row', () => {
    expect(recommendCharts(inputOf([{ title: 'a' }, { title: 'b' }, { title: 'c' }]))).toEqual([])
  })
})

describe('reading the shape', () => {
  it('picks the time column: sort field, then the most filled field, then the create time', () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      chartRow(
        { paidAt: index < 3 ? day(index + 1) : null, shippedAt: day(index + 10), amount: index },
        {
          name: `projects/p/databases/(default)/documents/orders/o${index}`,
          createTime: `2026-11-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
          updateTime: `2026-11-${String(index + 11).padStart(2, '0')}T00:00:00Z`,
        },
      ),
    )
    const sorted: Partial<QueryShape> = { orderBy: { field: 'paidAt', direction: 'asc' } }

    expect(analyzeShape(chartInput(rows, sorted)).time?.key).toBe('paidAt')
    expect(analyzeShape(chartInput(rows)).time?.key).toBe('shippedAt')

    const noFields = rows.map((row) => ({ ...row, fields: { amount: row.fields.amount ?? { nullValue: null } } }))

    expect(analyzeShape(chartInput(noFields)).time?.key).toBe('__create_time__')
    // The update time is never chosen on its own.
    expect(analyzeShape(chartInput(noFields.map((row) => ({ ...row, createTime: null })))).time).toBeNull()
  })

  it('does not use a time column whose rows all fall into one bucket', () => {
    // Documents added all at once: their creation times are within the same hour.
    const rows = Array.from({ length: 4 }, (_, index) =>
      chartRow({ amount: index }, { createTime: `2026-12-01T10:0${index}:00Z` }),
    )

    expect(analyzeShape(chartInput(rows)).time).toBeNull()
  })

  it('leaves out columns with a single value', () => {
    const shape = analyzeShape(
      inputOf([
        { tenant: 'acme', status: 'paid', version: 3, amount: 1 },
        { tenant: 'acme', status: 'open', version: 3, amount: 2 },
        { tenant: 'acme', status: 'paid', version: 3, amount: 3 },
      ]),
    )

    expect(shape.categories.map((column) => column.key)).toEqual(['status'])
    expect(shape.measures.map((column) => column.key)).toEqual(['amount'])
  })

  it('tells a repeating category from a name that differs on every row', () => {
    const shape = analyzeShape(
      inputOf([
        { title: 'alpha', status: 'paid' },
        { title: 'beta', status: 'open' },
        { title: 'gamma', status: 'paid' },
      ]),
    )

    expect(shape.categories.map((column) => column.key)).toEqual(['status'])
    expect(shape.labels.map((column) => column.key)).toEqual(['title'])
  })

  it('uses an identifier field as a category only when there is no other', () => {
    const rows = [
      { storeId: 's1', amount: 1 },
      { storeId: 's2', amount: 2 },
      { storeId: 's1', amount: 3 },
    ]

    expect(analyzeShape(inputOf(rows)).categories.map((column) => column.key)).toEqual(['storeId'])
    expect(
      analyzeShape(inputOf(rows.map((row, index) => ({ ...row, status: index === 0 ? 'a' : 'b' })))).categories.map(
        (column) => column.key,
      ),
    ).toEqual(['status'])
    // The document ID, and fields named just id, are not categories.
    expect(analyzeShape(chartInput(documentRows([{ id: 1 }, { id: 1 }, { id: 2 }]))).categories).toEqual([])
  })

  it('keeps the measures of a single row even when there is nothing to compare', () => {
    expect(analyzeShape(inputOf([{ total: 42 }])).measures.map((column) => column.key)).toEqual(['total'])
  })
})

describe('automatic aggregation', () => {
  it('draws values as they are when no (X, series) pair repeats', () => {
    const input = inputOf([
      { region: 'KR', amount: 10 },
      { region: 'US', amount: 30 },
      { region: 'JP', amount: 30 },
      { region: 'KR', amount: 5 },
    ])
    const unique = chartInput(
      [
        chartRow({ region: 'KR', total: 10 }),
        chartRow({ region: 'US', total: 30 }),
        chartRow({ region: 'JP', total: 20 }),
        chartRow({ region: 'KR', total: 5 }),
      ].slice(0, 3),
      { isAggregated: true },
    )

    expect(first(input).y).toEqual([{ column: 'amount', agg: 'sum' }])
    // In a result with one row per region, `region` is a name that differs in every row. The values are drawn as they
    // are.
    expect(first(unique).y).toEqual([{ column: 'total', agg: 'none' }])
    // An already aggregated result groups what is outside the top N.
    expect(first(unique).limit).toEqual({ topN: 20, groupRest: true })
  })

  it('averages a ratio column instead of adding it up', () => {
    const input = inputOf([
      { region: 'KR', price: 10 },
      { region: 'US', price: 30 },
      { region: 'KR', price: 5 },
    ])

    expect(first(input).y).toEqual([{ column: 'price', agg: 'avg' }])
  })
})

describe('intent from the query', () => {
  const rows = [
    { title: 'alpha', team: 'a', views: 90 },
    { title: 'beta', team: 'b', views: 70 },
    { title: 'gamma', team: 'a', views: 50 },
    { title: 'delta', team: 'b', views: 30 },
  ]

  it('puts a ranking bar first for a descending sort with a limit', () => {
    const input = inputOf(rows, { orderBy: { field: 'views', direction: 'desc' }, limit: 10 })

    expect(briefs(input)[0]).toEqual(['bar', 'bar', 'title', 'views:none', null, 'none'])
    expect(first(input)).toMatchObject({ sort: 'y_desc', limit: { topN: 20, groupRest: false } })
  })

  it('does not when the sort is ascending, has no limit or is not on a measure', () => {
    const byTeam = ['bar', 'bar', 'team', 'views:sum', null, 'none']

    expect(briefs(inputOf(rows, { orderBy: { field: 'views', direction: 'asc' }, limit: 10 }))[0]).toEqual(byTeam)
    expect(briefs(inputOf(rows, { orderBy: { field: 'views', direction: 'desc' } }))[0]).toEqual(byTeam)
    expect(briefs(inputOf(rows, { orderBy: { field: 'title', direction: 'desc' }, limit: 10 }))[0]).toEqual(byTeam)
  })

  it('labels the bars by the document ID when no field names the documents', () => {
    const input = chartInput(documentRows([{ views: 90 }, { views: 70 }, { views: 50 }]), {
      orderBy: { field: 'views', direction: 'desc' },
      limit: 3,
    })

    expect(briefs(input)[0]).toEqual(['bar', 'bar', '__name__', 'views:none', null, 'none'])
  })

  it('reads the sort and the limit of a query builder URL', () => {
    // The text the console writes in the URL (the grammar in utils/consoleQuery.ts): the number of clauses, then the
    // clauses.
    expect(queryShapeOfBuilder('3|LIM|3/100|WH|1|8/f_string|EQ|STR|3/all|ORD|4/f_ts|DESC')).toEqual({
      orderBy: { field: 'f_ts', direction: 'desc' },
      limit: 100,
      isAggregated: false,
    })
    expect(queryShapeOfBuilder('2|ORD|5/score|ASC|ORD|4/name|DESC')).toEqual({
      orderBy: { field: 'score', direction: 'asc' },
      limit: null,
      isAggregated: false,
    })
    expect(queryShapeOfBuilder('1|LIM|2/50')).toEqual({ orderBy: null, limit: 50, isAggregated: false })
    expect(queryShapeOfBuilder(null)).toEqual({ orderBy: null, limit: null, isAggregated: false })
    expect(queryShapeOfBuilder('garbage')).toEqual({ orderBy: null, limit: null, isAggregated: false })
  })

  it('reads whether an editor run is already aggregated', () => {
    expect(queryShapeOfStages(['collection', 'where', 'aggregate']).isAggregated).toBe(true)
    expect(queryShapeOfStages(['collection', 'distinct']).isAggregated).toBe(true)
    expect(queryShapeOfStages(['collection', 'sort', 'limit'])).toEqual({
      orderBy: null,
      limit: null,
      isAggregated: false,
    })
    expect(queryShapeOfStages(['iql']).isAggregated).toBe(false)
  })
})

describe('resolveSpec', () => {
  // Six days with two rows each (paid, open).
  const input = inputOf(
    Array.from({ length: 12 }, (_, index) => ({
      createdAt: day(1 + Math.floor(index / 2)),
      status: index % 2 === 0 ? 'paid' : 'open',
      region: ['KR', 'US', 'JP'][index % 3],
      amount: 10 + index,
      price: 2.5 + index,
    })),
  )
  const rule = first(input)

  it('returns the rule when nothing is fixed', () => {
    expect(rule).toMatchObject({ type: 'line', x: { column: 'createdAt' }, series: { column: 'status', topN: 8 } })
    expect(resolveSpec(rule, {}, input)).toEqual(rule)
  })

  it('refills what depends on the chosen type', () => {
    const donut = resolveSpec(rule, { type: 'donut' }, input)
    const bar = resolveSpec(rule, { type: 'bar', 'x.column': 'region', 'series.column': null }, input)

    expect(donut).toMatchObject({ type: 'donut', limit: { topN: 6, groupRest: true }, series: { column: 'status' } })
    expect(bar).toMatchObject({
      type: 'bar',
      x: { column: 'region' },
      y: [{ column: 'amount', agg: 'sum' }],
      sort: 'y_desc',
      limit: { topN: 20, groupRest: true },
    })
    expect(bar.series).toBeUndefined()
    // Bars with a time X are not reduced.
    expect(resolveSpec(rule, { type: 'bar' }, input).limit).toBeUndefined()
  })

  it('drops X for a number or a histogram, and picks a number column for a scatter', () => {
    expect(resolveSpec(rule, { type: 'kpi' }, input).x).toBeUndefined()
    expect(resolveSpec(rule, { type: 'histogram' }, input)).toMatchObject({ y: [{ column: 'amount', agg: 'none' }] })
    expect(resolveSpec(rule, { type: 'histogram' }, input).series).toBeUndefined()
    expect(resolveSpec(rule, { type: 'scatter', 'x.column': 'price' }, input)).toMatchObject({
      x: { column: 'price' },
      y: [{ column: 'amount', agg: 'none' }],
    })
  })

  it('recomputes the aggregation for the chosen X, unit and split', () => {
    // There are two rows per date (paid, open), so there are no duplicates with the split. Without the split there are.
    expect(rule.y).toEqual([{ column: 'amount', agg: 'none' }])
    expect(resolveSpec(rule, { 'series.column': null }, input).y).toEqual([{ column: 'amount', agg: 'sum' }])
    expect(resolveSpec(rule, { 'x.timeUnit': 'month' }, input)).toMatchObject({
      x: { column: 'createdAt', timeUnit: 'month' },
      y: [{ column: 'amount', agg: 'sum' }],
    })
    expect(resolveSpec(rule, { y: ['price'], 'series.column': null }, input).y).toEqual([
      { column: 'price', agg: 'avg' },
    ])
  })

  it('keeps a fixed aggregation, value and display items', () => {
    const spec = resolveSpec(
      rule,
      {
        y: ['amount', null],
        'y.agg': ['max', 'count'],
        'series.column': null,
        sort: 'x_desc',
        stack: 'percent',
        orientation: 'horizontal',
        logScale: true,
        zeroBase: false,
        showValues: true,
        legend: 'hidden',
        axisNames: true,
        title: 'Orders',
        labels: { x: 'Day' },
        'series.topN': 3,
        limit: { topN: 5, groupRest: false },
        bins: 12,
      },
      input,
    )

    expect(spec).toMatchObject({
      y: [
        { column: 'amount', agg: 'max' },
        { column: null, agg: 'count' },
      ],
      sort: 'x_desc',
      stack: 'percent',
      orientation: 'horizontal',
      logScale: true,
      zeroBase: false,
      showValues: true,
      legend: 'hidden',
      axisNames: true,
      title: 'Orders',
      labels: { x: 'Day' },
      limit: { topN: 5, groupRest: false },
      bins: 12,
    })
  })

  it('counts a column that is not a number only when the aggregation counts', () => {
    expect(resolveSpec(rule, { y: ['status'], 'y.agg': 'count_distinct', 'series.column': null }, input).y).toEqual([
      { column: 'status', agg: 'count_distinct' },
    ])
    // Unless the aggregation is a count, that value is not used and the rules' value comes back.
    expect(resolveSpec(rule, { y: ['status'] }, input).y).toEqual(rule.y)
  })

  it('falls back to the rule for a column that is not in the result', () => {
    const spec = resolveSpec(rule, { 'x.column': 'gone', y: ['lost'], 'series.column': 'missing' }, input)

    expect(spec.x).toEqual(rule.x)
    expect(spec.y).toEqual([{ column: 'amount', agg: 'sum' }])
    expect(spec.series).toBeUndefined()
  })

  it('never splits by the X column', () => {
    expect(resolveSpec(rule, { 'x.column': 'status' }, input).series).toBeUndefined()
  })

  it('lays bars on their side when there are many or their names are long', () => {
    const wide = inputOf(Array.from({ length: 24 }, (_, index) => ({ region: `r${index % 12}`, amount: index })))
    const long = inputOf(
      Array.from({ length: 6 }, (_, index) => ({ plan: `a rather long plan name ${index % 3}`, amount: index })),
    )
    const short = inputOf(Array.from({ length: 6 }, (_, index) => ({ plan: `p${index % 3}`, amount: index })))

    expect(first(wide).orientation).toBe('horizontal')
    expect(first(long).orientation).toBe('horizontal')
    expect(first(short).orientation).toBe('vertical')
  })
})

describe('candidates', () => {
  const input = inputOf(
    Array.from({ length: 8 }, (_, index) => ({
      createdAt: day(1 + Math.floor(index / 2)),
      status: index % 2 === 0 ? 'paid' : 'open',
      amount: 10 + index,
    })),
  )

  it('turns a candidate into the items that make it that chart', () => {
    const [line, area] = recommendCharts(input)

    expect(line && patchOfCandidate(line)).toEqual({
      type: 'line',
      'x.column': 'createdAt',
      y: ['amount'],
      'series.column': 'status',
      stack: 'none',
    })
    expect(area && patchOfCandidate(area)).toMatchObject({ type: 'area', stack: 'stacked' })
    // Putting the layer of a chosen alternative on top of the rules gives that candidate's chart.
    expect(area && isSameChart(resolveSpec(first(input), patchOfCandidate(area), input), area.spec)).toBe(true)
  })

  it('tells charts apart by type, columns and stacking only', () => {
    const [line, area, bar] = recommendCharts(input).map((candidate) => candidate.spec)

    expect(line && area && isSameChart(line, area)).toBe(false)
    expect(line && isSameChart(line, { ...line, legend: 'hidden', sort: 'x_desc', title: 'x' })).toBe(true)
    // Lines have no stacking: two lines that differ only in stacking are the same chart.
    expect(line && isSameChart(line, { ...line, stack: 'stacked' })).toBe(true)
    expect(bar && isSameChart(bar, { ...bar, stack: 'none' })).toBe(false)
  })

  it('lists the columns the settings panel can offer', () => {
    const choices = columnChoices(
      chartInput(
        documentRows([
          { createdAt: day(1), status: 'paid', storeId: 's1', amount: 1, body: 'x'.repeat(60), tags: ['a'] },
          { createdAt: day(2), status: 'open', storeId: 's2', amount: 2, body: 'y'.repeat(60), tags: ['b'] },
        ]),
      ),
    )

    expect(choices).toEqual({
      x: ['__name__', 'amount', 'createdAt', 'status', 'storeId'],
      y: ['amount'],
      series: ['status', 'storeId'],
    })
  })

  it('draws every candidate without an empty chart', () => {
    for (const candidate of recommendCharts(input)) {
      expect(aggregateChart(candidate.spec, input).kind, candidate.id).not.toBe('empty')
    }
  })
})

describe('real results', () => {
  function fixture(path: string): string {
    return readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8')
  }

  function editorInput(database: string, response: string, request: string): ChartInput {
    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: database,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: JSON.parse(fixture(`stream-pipeline-rows/${request}.request.json`)).variables
          .structuredPipeline,
        firestorePipelineText: fixture(`stream-pipeline-rows/${response}.response.json`),
        firestorePipelineRows: true,
      },
      {} as never,
    )

    const run = latestPipelineRun(database)

    if (run === undefined) {
      throw new Error(`no run for ${response}`)
    }

    return chartInput(rowsOfPipelineRun(run) ?? [], queryShapeOfStages(run.stages), { isMongo: run.isMongo })
  }

  it('query builder — documents created over two months, one number field', () => {
    const elements = JSON.parse(
      (JSON.parse(fixture('run-query/bigcoll.json')) as { runQuery: { text: string }[] }).runQuery[0]?.text ?? '[]',
    )

    noteQueryRun(
      elements,
      new URL(
        'https://console.firebase.google.com/project/p/firestore/databases/-default-/data?query=1%7CLIM%7C3%2F100',
      ),
    )

    const run = readLatestQueryRun()
    const input = chartInput(run === null ? [] : rowsOfQueryRun(run))

    // `label` differs in every document and `abc` has a single value, so neither is used for a split. The documents are
    // crowded into one day of August and a few days of October, so the automatic unit is month (with days or weeks most
    // buckets would be empty). With only three points, bars are suggested too.
    expect(briefs(input)).toEqual([
      ['line', 'line', '__create_time__', 'n:sum', null, 'none'],
      ['bar', 'bar', '__create_time__', 'n:sum', null, 'none'],
      ['area', 'area', '__create_time__', 'n:sum', null, 'none'],
    ])
  })

  it('editor — a count is a number', () => {
    const input = editorInput(
      'projects/firexport-test/databases/enerprise-mode',
      'native-aggregate',
      'native-aggregate',
    )

    expect(input.query.isAggregated).toBe(true)
    expect(briefs(input)).toEqual([['kpi', 'kpi', null, 'n:none', null, 'none']])
  })

  it('editor — documents with no number and no repeating category have nothing to draw', () => {
    const input = editorInput('projects/firexport-test/databases/enerprise-mode', 'native-cut-more', 'native-cut-more')

    expect(input.table.rowCount).toBeGreaterThan(1)
    expect(recommendCharts(input)).toEqual([])
  })

  it('editor — one MongoDB document compares the numbers of one scale', () => {
    const input = editorInput('projects/firexport-test/databases/enter-mongo', 'mongo-fx-bson', 'mongo-fx-bson')

    expect(briefs(input)).toEqual([
      ['bar', 'bar', null, 'dbl:none,dec:none,i32:none', null, 'none'],
      ['kpi', 'kpi', null, 'dbl:none,dec:none,i32:none', null, 'none'],
    ])
  })
})
