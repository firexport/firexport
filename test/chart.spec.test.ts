import { describe, expect, it } from 'vitest'

import { canGroupRest, defaultTopN, guardPatch, isSameScale } from '../entrypoints/app.content/firestore/chart/guard'
import {
  aggAt,
  checkPatchColumns,
  columnsOfPatch,
  hasPath,
  mergeLayers,
  originOf,
  patchOfSpec,
  prunePatch,
  pruneState,
  readSpecPatch,
} from '../entrypoints/app.content/firestore/chart/spec'
import type { ChartSpec, SpecPatch } from '../entrypoints/app.content/firestore/chart/spec'
import { inputOf } from './helpers/chartRows'

// **This is a regression test.** ChartSpec and the three layers (2026-12-15, firestore/chart/spec.ts · guard.ts). What
// it protects:
//  - Layers are merged item by item: user > Gemini > rules. Gemini cannot change an item set by the user.
//  - Gemini's answer is checked in three steps: format (`readSpecPatch`) → columns (`checkPatchColumns`) → guardrails
//    (`guardPatch`). A wrong answer is never applied halfway.
//  - After running again, only the user items that pointed to a missing column are removed, while the Gemini layer is
//    discarded as a whole if even one of its columns is missing.

const SPEC: ChartSpec = {
  version: 1,
  type: 'line',
  x: { column: 'createdAt', timeUnit: 'day' },
  y: [{ column: 'amount', agg: 'sum' }],
  series: { column: 'status', topN: 8 },
  sort: 'x_asc',
  stack: 'none',
  orientation: 'vertical',
  logScale: false,
  zeroBase: true,
  showValues: false,
  legend: 'top',
  axisNames: false,
}

const profile = inputOf([
  { createdAt: '2026-12-01', amount: 10, price: 2.5, status: 'paid', region: 'KR', qty: -1, tags: ['a'] },
  { createdAt: '2026-12-02', amount: 2000, price: 3.5, status: 'open', region: 'US', qty: 4, tags: ['b'] },
  { createdAt: '2026-12-03', amount: 3000, price: 4.5, status: 'open', region: 'JP', qty: 2, tags: ['c'] },
]).profile

describe('layers', () => {
  it('turns a whole spec into a patch that fixes every item', () => {
    expect(patchOfSpec(SPEC)).toEqual({
      type: 'line',
      'x.column': 'createdAt',
      'x.timeUnit': 'day',
      y: ['amount'],
      'y.agg': ['sum'],
      'series.column': 'status',
      'series.topN': 8,
      sort: 'x_asc',
      stack: 'none',
      orientation: 'vertical',
      logScale: false,
      zeroBase: true,
      showValues: false,
      legend: 'top',
      axisNames: false,
    })
    // Settings without a split state "no split".
    expect(patchOfSpec({ ...SPEC, series: undefined })['series.column']).toBeNull()
  })

  it('merges item by item — the user wins over Gemini', () => {
    const ai: SpecPatch = { type: 'bar', stack: 'stacked', 'series.column': 'region' }
    const user: SpecPatch = { type: 'area', 'series.column': null }

    expect(mergeLayers(ai, user)).toEqual({ type: 'area', stack: 'stacked', 'series.column': null })
    expect(mergeLayers(null, user)).toEqual(user)
    expect(mergeLayers(ai, {})).toEqual(ai)
  })

  it('tells which layer an item came from', () => {
    const state = {
      ai: { patch: { type: 'bar', stack: 'stacked' } as SpecPatch, rationale: '' },
      user: { type: 'area' } as SpecPatch,
    }

    expect(originOf(state, 'type')).toBe('user')
    expect(originOf(state, 'stack')).toBe('ai')
    expect(originOf(state, 'sort')).toBe('rule')
    expect(originOf({ ai: null, user: {} }, 'type')).toBe('rule')
    // An item whose value is null (no split) has been set too.
    expect(hasPath({ 'series.column': null }, 'series.column')).toBe(true)
  })

  it('reads one aggregation for every value, or one per value', () => {
    expect(aggAt('sum', 3)).toBe('sum')
    expect(aggAt(['sum', 'avg'], 1)).toBe('avg')
    expect(aggAt(['sum', 'avg'], 5)).toBe('avg')
    expect(aggAt(undefined, 0)).toBeUndefined()
  })
})

describe('readSpecPatch', () => {
  it('reads a whole spec', () => {
    const read = readSpecPatch({
      version: 1,
      type: 'bar',
      x: { column: 'createdAt', timeUnit: 'month' },
      y: [
        { column: 'amount', agg: 'sum' },
        { column: null, agg: 'count' },
      ],
      series: { column: 'status', topN: 5 },
      sort: 'y_desc',
      limit: { topN: 10 },
      stack: 'stacked',
      orientation: 'horizontal',
      logScale: true,
      zeroBase: false,
      showValues: true,
      legend: 'right',
      axisNames: true,
      title: '  Sales  ',
      labels: { x: ' Day ', y: '' },
    })

    expect(read).toEqual({
      ok: true,
      patch: {
        type: 'bar',
        'x.column': 'createdAt',
        'x.timeUnit': 'month',
        y: ['amount', null],
        'y.agg': ['sum', 'count'],
        'series.column': 'status',
        'series.topN': 5,
        sort: 'y_desc',
        limit: { topN: 10, groupRest: true },
        stack: 'stacked',
        orientation: 'horizontal',
        logScale: true,
        zeroBase: false,
        showValues: true,
        legend: 'right',
        axisNames: true,
        title: 'Sales',
        labels: { x: 'Day' },
      },
    })
  })

  it('reads only the keys that are there', () => {
    expect(readSpecPatch({ type: 'kpi' })).toEqual({ ok: true, patch: { type: 'kpi' } })
    // `auto` means that no unit was set, and `series: null` means no split.
    expect(readSpecPatch({ type: 'line', x: { column: 'createdAt', timeUnit: 'auto' }, series: null })).toEqual({
      ok: true,
      patch: { type: 'line', 'x.column': 'createdAt', 'series.column': null },
    })
  })

  it('fails on a malformed key instead of dropping it', () => {
    const errorsOf = (value: unknown) => {
      const read = readSpecPatch(value)

      return read.ok ? [] : read.errors
    }

    expect(errorsOf(null)).toEqual(['spec is not an object'])
    expect(errorsOf([])).toEqual(['spec is not an object'])
    expect(errorsOf({})).toEqual(['type'])
    expect(errorsOf({ type: 'pie' })).toEqual(['type'])
    expect(errorsOf({ type: 'bar', x: { column: '' } })).toEqual(['x.column'])
    expect(errorsOf({ type: 'bar', x: { column: 'a', timeUnit: 'minute' } })).toEqual(['x.timeUnit'])
    expect(errorsOf({ type: 'bar', y: [] })).toEqual(['y'])
    expect(errorsOf({ type: 'bar', y: [{ column: 'a', agg: 'median' }] })).toEqual(['y'])
    expect(errorsOf({ type: 'bar', y: [{ column: 3, agg: 'sum' }] })).toEqual(['y'])
    expect(errorsOf({ type: 'bar', y: Array.from({ length: 9 }, () => ({ column: 'a', agg: 'sum' })) })).toEqual(['y'])
    expect(errorsOf({ type: 'bar', series: { column: 'a', topN: 21 } })).toEqual(['series.topN'])
    expect(errorsOf({ type: 'bar', sort: 'asc', stack: 'full' })).toEqual(['sort', 'stack'])
    expect(errorsOf({ type: 'bar', limit: { topN: 0 } })).toEqual(['limit'])
    expect(errorsOf({ type: 'histogram', bins: 51 })).toEqual(['bins'])
    expect(errorsOf({ type: 'bar', logScale: 'yes', legend: 'bottom', title: 3 })).toEqual([
      'logScale',
      'legend',
      'title',
    ])
  })

  it('cuts a long title and long axis names', () => {
    const read = readSpecPatch({ type: 'bar', title: 'x'.repeat(200), labels: { y: 'y'.repeat(200) } })

    expect(read.ok && read.patch.title?.length).toBe(80)
    expect(read.ok && read.patch.labels?.y?.length).toBe(40)
  })
})

describe('checkPatchColumns', () => {
  it('passes when every column exists and the values are numbers', () => {
    expect(
      checkPatchColumns(
        { type: 'line', 'x.column': 'createdAt', y: ['amount', null], 'series.column': 'status' },
        profile,
      ),
    ).toEqual([])
    expect(columnsOfPatch({ 'x.column': 'a', y: ['b', null, 'a'], 'series.column': null })).toEqual(['a', 'b'])
  })

  it('names the columns that are missing or unusable', () => {
    expect(
      checkPatchColumns({ type: 'bar', 'x.column': 'nope', y: ['tags'], 'series.column': 'gone' }, profile),
    ).toEqual(['unknown column: nope', 'unknown column: tags', 'unknown column: gone'])
  })

  it('wants a number in a value slot, except when counting', () => {
    expect(checkPatchColumns({ type: 'bar', y: ['status'], 'y.agg': 'sum' }, profile)).toEqual(['not a number: status'])
    expect(checkPatchColumns({ type: 'bar', y: ['status'], 'y.agg': 'count_distinct' }, profile)).toEqual([])
    expect(checkPatchColumns({ type: 'bar', y: ['status', 'amount'], 'y.agg': ['count', 'sum'] }, profile)).toEqual([])
  })
})

describe('guardPatch', () => {
  it('passes an ordinary chart', () => {
    expect(guardPatch({ type: 'line', 'x.column': 'createdAt', y: ['amount'], 'y.agg': 'sum' }, profile)).toEqual([])
  })

  it('catches a donut with too many slices or a negative value', () => {
    const many = inputOf(Array.from({ length: 7 }, (_, index) => ({ region: `r${index}`, amount: index + 1 }))).profile

    expect(guardPatch({ type: 'donut', 'x.column': 'region', y: ['amount'] }, many)).toEqual(['donut_slices'])
    // It passes if the top N was set within the limit.
    expect(
      guardPatch({ type: 'donut', 'x.column': 'region', y: ['amount'], limit: { topN: 6, groupRest: true } }, many),
    ).toEqual([])
    expect(
      guardPatch({ type: 'donut', 'x.column': 'region', y: ['amount'], limit: { topN: 7, groupRest: true } }, many),
    ).toEqual(['donut_slices'])
    expect(guardPatch({ type: 'donut', 'x.column': 'region', y: ['qty'] }, profile)).toEqual(['donut_negative'])
  })

  it('catches the sum of a ratio column, too many series and mixed scales', () => {
    expect(guardPatch({ type: 'bar', y: ['price'], 'y.agg': 'sum' }, profile)).toEqual(['ratio_sum'])
    expect(guardPatch({ type: 'bar', y: ['price'], 'y.agg': 'avg' }, profile)).toEqual([])
    expect(guardPatch({ type: 'line', 'series.column': 'status', 'series.topN': 9 }, profile)).toEqual(['series_count'])
    // amount (average 1670) and price (average 3.5) differ by more than a factor of 10.
    expect(guardPatch({ type: 'line', y: ['amount', 'price'], 'y.agg': ['sum', 'avg'] }, profile)).toEqual(['scale'])
    // Counts are not compared by scale.
    expect(guardPatch({ type: 'line', y: ['amount', 'price'], 'y.agg': ['sum', 'count'] }, profile)).toEqual([])
  })

  it('compares scales within ten times, ignoring zero', () => {
    expect(isSameScale([1, 9.9])).toBe(true)
    expect(isSameScale([1, 10])).toBe(false)
    expect(isSameScale([0, 5000])).toBe(true)
    expect(isSameScale([3])).toBe(true)
  })

  it('groups the rest only for aggregations that stay true when added', () => {
    expect(['sum', 'count', 'min', 'max', 'none'].map((agg) => canGroupRest(agg as never))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ])
    expect(canGroupRest('avg')).toBe(false)
    expect(canGroupRest('count_distinct')).toBe(false)
    // Adding up ratio values that are drawn as they are would be wrong.
    expect(canGroupRest('none', true)).toBe(false)
    expect([defaultTopN('bar'), defaultTopN('donut'), defaultTopN('line')]).toEqual([20, 6, null])
  })
})

describe('after a rerun', () => {
  it('drops only the items that pointed at a vanished column', () => {
    const patch: SpecPatch = {
      type: 'line',
      'x.column': 'gone',
      'x.timeUnit': 'day',
      y: ['amount', 'lost'],
      'y.agg': ['sum', 'sum'],
      'series.column': 'status',
      'series.topN': 4,
      legend: 'right',
    }

    expect(prunePatch(patch, profile)).toEqual({
      patch: { type: 'line', 'series.column': 'status', 'series.topN': 4, legend: 'right' },
      dropped: [
        { path: 'x.column', column: 'gone' },
        { path: 'y', column: 'lost' },
      ],
    })
  })

  it('returns the same patch when nothing vanished', () => {
    const patch: SpecPatch = { type: 'bar', 'x.column': 'status', y: [null], 'series.column': null }

    expect(prunePatch(patch, profile).patch).toBe(patch)
  })

  it('keeps the Gemini layer only when all of its columns are still there', () => {
    const ai = { patch: { type: 'bar', 'x.column': 'status', y: ['amount'] } as SpecPatch, rationale: 'because' }
    const user: SpecPatch = { 'series.column': 'gone', 'series.topN': 3, stack: 'stacked' }

    expect(pruneState({ ai, user }, profile)).toEqual({
      ai,
      user: { stack: 'stacked' },
      dropped: [{ path: 'series.column', column: 'gone' }],
    })
    expect(
      pruneState({ ai: { patch: { type: 'bar', 'x.column': 'gone' }, rationale: '' }, user: {} }, profile),
    ).toEqual({ ai: null, user: {}, dropped: [] })
  })
})
