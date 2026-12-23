import { describe, expect, it } from 'vitest'
import {
  classifyAdvancedDiff,
  createAdvancedDiffTally,
  isSameValue,
} from '../entrypoints/app.content/firestore/advancedDiff'
import { parse } from '../entrypoints/app.content/firestore/util'
import { valueObjToValue } from '../entrypoints/app.content/firestore/value'

/**
 * An int64 above 2^53: basic reads the text of the table and advanced the text of the wire, each with its own check
 * (`exactInteger` in value.ts).
 */
const domInt = (text: string) => parse(text, 'number')
const wireInt = (text: string) => valueObjToValue({ integerValue: text })

// This is a regression test (2026-09-17). It asserts the `advanced_diff_*` of the export event ("how many cells of the
// file would have been different with advanced?") as the correct behavior. The number shows whether the files of the
// two plans really differ, so counting wrongly inflates it (counting false differences such as key order, or values
// that both paths garble in the same way).
//
// The basic side of a cell is the value that scrapTable parsed from the console DOM, and the advanced side is the cache
// (a JS value that went through valueObjToValue). The DOM strings below follow the console display measured on
// fx_types.

describe('isSameValue: whether two values reach the file as the same data', () => {
  it.each([
    ['the same string', 'kim', 'kim'],
    ['the same number', 30, 30],
    ['null', null, null],
    ['an empty array', [], []],
    ['an empty map', {}, {}],
    ['a map that differs only in key order', { a: 1, b: { c: 'x', d: 2 } }, { b: { d: 2, c: 'x' }, a: 1 }],
    ['the key order of a map inside an array', [{ k: 'nested', n: [1, 2] }], [{ n: [1, 2], k: 'nested' }]],
    ['an int64 above 2^53, as table text and as wire text', domInt('9007199254740993'), wireInt('9007199254740993')],
    // The console draws the double 1e20 in the shape of an integer. basic holds it as text and advanced as a JS number,
    // but the text in the file is the same.
    ['a double drawn in the shape of an integer', domInt('100000000000000000000'), 1e20],
    [
      'an int64 above 2^53 inside a map',
      parse('{n: 9223372036854775807}', 'map'),
      { n: wireInt('9223372036854775807') },
    ],
  ])('same: %s', (_label, a, b) => {
    expect(isSameValue(a, b)).toBe(true)
  })

  it.each([
    ['different strings', 'kim', 'kim-cached'],
    ['a number and its string', 30, '30'],
    ['array order', [1, 2], [2, 1]],
    ['array length', [1], [1, 1]],
    ['one more map key', { a: 1 }, { a: 1, b: 2 }],
    ['a map value', { a: 1 }, { a: 2 }],
    ['null and an empty map', null, {}],
    ['an array and a map of the same shape', [1], { 0: 1 }],
    ['different int64 values above 2^53', wireInt('9007199254740993'), wireInt('9007199254740995')],
    ['an int64 above 2^53 and the number it rounds to', wireInt('9007199254740993'), 9007199254740992],
    [
      'an int64 above 2^53 and a map with the single key rawJSON',
      wireInt('9007199254740993'),
      { rawJSON: '9007199254740993' },
    ],
  ])('different: %s', (_label, a, b) => {
    expect(isSameValue(a, b)).toBe(false)
  })
})

describe('classifyAdvancedDiff: the kind of a cell that differs', () => {
  it.each([
    ['the console drew an empty cell but the cache has a value', '', 'hello', 'blank'],
    ['an empty cell is blank even when the cached value is a number', '', 0, 'blank'],
    [
      'the timestamp display of the Korean console',
      '2026년 8월 24일 오후 1시 16분 9초 UTC+9',
      '2026-08-24T04:16:09Z',
      'timestamp',
    ],
    [
      'a timestamp with fractional seconds',
      'August 24, 2026 at 1:16:09 PM UTC+9',
      '2026-08-24T04:16:09.123456Z',
      'timestamp',
    ],
    [
      'a reference drawn shortened',
      '/fx_basic/b1',
      'projects/firexport-test/databases/(default)/documents/fx_basic/b1',
      'reference',
    ],
    [
      'the display string of a geopoint',
      '[37.5665° N, 126.978° E]',
      { latitude: 37.5665, longitude: 126.978 },
      'geopoint',
    ],
    ['a nested map that could not be read as JSON', '{my-key: {b: 1}}', { 'my-key': { b: 1 } }, 'map'],
    ['an array', '[{k: nested}]', [{ k: 'nested' }], 'array'],
    ['a string whose line breaks were changed by innerText', 'a b', 'a\nb', 'string'],
    ['a string that does not look like ISO', 'kim', 'kim-cached', 'string'],
    ['different numbers', 30, 31, 'other'],
    ['different booleans', 'true', true, 'other'],
    // It looks like a map with the single key rawJSON, but it is a number.
    ['different int64 values above 2^53', domInt('9007199254740995'), wireInt('9007199254740993'), 'other'],
  ])('%s → %s', (_label, scraped, merged, kind) => {
    expect(classifyAdvancedDiff(scraped, merged as any)).toBe(kind)
  })

  it('is a map and not a geopoint when the keys are not exactly latitude and longitude', () => {
    expect(classifyAdvancedDiff('x', { latitude: 1, longitude: 2, label: 'home' })).toBe('map')
    expect(classifyAdvancedDiff('x', { latitude: '1', longitude: 2 })).toBe('map')
  })
})

describe('createAdvancedDiffTally: the numbers sent with the event', () => {
  it('gives 0 and empty lists when no row was added, with no key missing', () => {
    expect(createAdvancedDiffTally().toProps()).toEqual({
      advanced_diff_cells: 0,
      advanced_diff_rows: 0,
      advanced_diff_columns: 0,
      advanced_diff_kinds: [],
    })
  })

  it('does not count equal rows: Document ID is not in the cache, so it keeps the DOM value after merging', () => {
    const tally = createAdvancedDiffTally()

    tally.add(
      { 'Document ID': 'u1', name: 'kim', tags: { b: 2, a: 1 } },
      { 'Document ID': 'u1', name: 'kim', tags: { a: 1, b: 2 } },
    )

    expect(tally.toProps().advanced_diff_cells).toBe(0)
  })

  it('does not count an int64 above 2^53, because both paths keep the original text', () => {
    // Before 2026-10-09 it was not counted because both paths garbled it to 9007199254740992 in the same way. Now it is
    // not counted because both keep it in the same way.
    const tally = createAdvancedDiffTally()

    tally.add(
      { big: domInt('9007199254740993'), huge: domInt('100000000000000000000') },
      { big: wireInt('9007199254740993'), huge: 1e20 },
    )

    expect(tally.toProps().advanced_diff_cells).toBe(0)
  })

  it('counts cells, rows, columns and kinds separately, and sends the kinds sorted and without duplicates', () => {
    const tally = createAdvancedDiffTally()

    tally.add(
      { 'Document ID': 'a', createdAt: '2026년 1월 2일 오후 12시 4분 5초 UTC+9', ref: '/users/u1', name: 'x' },
      {
        'Document ID': 'a',
        createdAt: '2026-01-02T03:04:05Z',
        ref: 'projects/p/databases/(default)/documents/users/u1',
        name: 'x',
      },
    )
    tally.add(
      { 'Document ID': 'b', createdAt: '2026년 1월 3일 오후 12시 4분 5초 UTC+9', ref: '', name: 'y' },
      {
        'Document ID': 'b',
        createdAt: '2026-01-03T03:04:05Z',
        ref: 'projects/p/databases/(default)/documents/users/u2',
        name: 'y',
      },
    )
    tally.add({ 'Document ID': 'c', name: 'z' }, { 'Document ID': 'c', name: 'z' })

    expect(tally.toProps()).toEqual({
      advanced_diff_cells: 4,
      advanced_diff_rows: 2,
      advanced_diff_columns: 2,
      advanced_diff_kinds: ['blank', 'reference', 'timestamp'],
    })
  })
})

describe('createAdvancedDiffTally: summarize (the summary the card draws)', () => {
  it('gives 0 and an empty list when no row was added', () => {
    expect(createAdvancedDiffTally().summarize()).toEqual({ cells: 0, groups: [] })
  })

  it('collects the cell count, columns and first cell of each kind, starting with the kind that has the most cells, and keeps the order of appearance on a tie', () => {
    const tally = createAdvancedDiffTally()

    tally.add(
      { 'Document ID': 'a', memo: 'a b', createdAt: '2026년 1월 2일 오후 12시 4분 5초 UTC+9', ref: '/users/u1' },
      {
        'Document ID': 'a',
        memo: 'a\nb',
        createdAt: '2026-01-02T03:04:05Z',
        ref: 'projects/p/databases/(default)/documents/users/u1',
      },
    )
    tally.add(
      {
        'Document ID': 'b',
        memo: 'same',
        createdAt: '2026년 1월 3일 오후 12시 4분 5초 UTC+9',
        updatedAt: '2026년 1월 4일 오후 12시 4분 5초 UTC+9',
      },
      {
        'Document ID': 'b',
        memo: 'same',
        createdAt: '2026-01-03T03:04:05Z',
        updatedAt: '2026-01-04T03:04:05Z',
      },
    )

    const summary = tally.summarize()

    expect(summary.cells).toBe(tally.toProps().advanced_diff_cells)
    expect(summary).toEqual({
      cells: 5,
      groups: [
        {
          kind: 'timestamp',
          cells: 3,
          columns: ['createdAt', 'updatedAt'],
          example: {
            column: 'createdAt',
            basic: '2026년 1월 2일 오후 12시 4분 5초 UTC+9',
            advanced: '2026-01-02T03:04:05Z',
          },
        },
        {
          kind: 'string',
          cells: 1,
          columns: ['memo'],
          example: { column: 'memo', basic: 'a b', advanced: 'a\nb' },
        },
        {
          kind: 'reference',
          cells: 1,
          columns: ['ref'],
          example: { column: 'ref', basic: '/users/u1', advanced: 'projects/p/databases/(default)/documents/users/u1' },
        },
      ],
    })
  })

  it('leaves cells that do not count (a map that differs only in key order, an equal value) out of the summary too', () => {
    const tally = createAdvancedDiffTally()

    tally.add({ tags: { b: 2, a: 1 }, name: 'kim' }, { tags: { a: 1, b: 2 }, name: 'kim' })

    expect(tally.summarize()).toEqual({ cells: 0, groups: [] })
  })
})
