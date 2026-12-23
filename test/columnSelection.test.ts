import { describe, expect, it } from 'vitest'
import { CONSOLE_DEFAULT_FIELD_COUNT, userHiddenFields } from '../entrypoints/app.content/firestore/columnSelection'
import { createRowMerger, withoutFields } from '../entrypoints/app.content/firestore/merge'
import { cachedDocuments } from './helpers/cache'

// **This is a regression test** (2026-10-10). The export leaves the fields that the user turned off in the column
// picker of the console's result table out of the whole file. The picker's list is in the DOM only while the overlay is
// open, so it is not read but computed. The console lists the union of the fields of that page with the default sort()
// and turns the first 49 on (console bundle, measured on `fx_wide`), so: fields turned off = (fields that would be on
// by default) − (columns drawn).

const PREFIX = 'projects/demo/databases/(default)'
const key = (path: string) => `${PREFIX}/documents/${path}`
const scope = { databasePrefix: PREFIX, scopeType: 'collection', collectionPath: 'users' }
const field = (k: number) => `f${String(k).padStart(2, '0')}`
const WIDE = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [field(i + 1), i + 1]))
/** A row with only those names drawn. A scraped row has a key for every column drawn (an empty cell is ''). */
const row = (id: string, names: string[]) => ({
  'Document ID': id,
  ...Object.fromEntries(names.map((name) => [name, ''])),
})

describe('userHiddenFields', () => {
  it('the console default is 49', () => {
    expect(CONSOLE_DEFAULT_FIELD_COUNT).toBe(49)
  })

  it('no field is turned off when all are drawn', () => {
    const cache = cachedDocuments({ [key('users/u1')]: { a: 1, b: 2 } })

    expect(userHiddenFields({ rows: [row('u1', ['a', 'b'])], cache, ...scope })).toEqual([])
  })

  it('with 49 or fewer, a field that is not drawn is turned off, in the order of the console', () => {
    const cache = cachedDocuments({ [key('users/u1')]: { c: 1, a: 1, b: 1, d: 1 } })

    expect(userHiddenFields({ rows: [row('u1', ['b'])], cache, ...scope })).toEqual(['a', 'c', 'd'])
  })

  it('a document field named Document ID is not turned off: the ID column would go with it', () => {
    const cache = cachedDocuments({ [key('users/u1')]: { 'Document ID': 'A-17', name: 'kim', off: 1 } })

    expect(userHiddenFields({ rows: [row('u1', ['name'])], cache, ...scope })).toEqual(['off'])
  })

  it('the union covers every document of the page: a field that only one document has can be turned off too', () => {
    const cache = cachedDocuments({
      [key('users/u1')]: { a: 1 },
      [key('users/u2')]: { a: 1, late: 1 },
    })

    expect(userHiddenFields({ rows: [row('u1', ['a']), row('u2', ['a'])], cache, ...scope })).toEqual(['late'])
  })

  it('with the default of a wide result (the first 49) no field is turned off: those beyond the 49th do not count', () => {
    const shown = Array.from({ length: 49 }, (_, i) => field(i + 1))

    expect(
      userHiddenFields({ rows: [row('w1', shown)], cache: cachedDocuments({ [key('users/w1')]: WIDE }), ...scope }),
    ).toEqual([])
  })

  it('no field is turned off when a wide result has everything on (61 columns)', () => {
    expect(
      userHiddenFields({
        rows: [row('w1', Object.keys(WIDE))],
        cache: cachedDocuments({ [key('users/w1')]: WIDE }),
        ...scope,
      }),
    ).toEqual([])
  })

  it('in a wide result, turning one off inside the default and one on beyond it gives only the one turned off', () => {
    const shown = [...Array.from({ length: 49 }, (_, i) => field(i + 1)).filter((name) => name !== 'f02'), 'f55']

    expect(
      userHiddenFields({ rows: [row('w1', shown)], cache: cachedDocuments({ [key('users/w1')]: WIDE }), ...scope }),
    ).toEqual(['f02'])
  })

  it('is unknown (null) when even one row has no cache, because the limit of 49 becomes uncertain', () => {
    const cache = cachedDocuments({ [key('users/u1')]: { a: 1, b: 1 } })

    expect(userHiddenFields({ rows: [row('u1', ['a']), row('u2', ['a'])], cache, ...scope })).toBeNull()
  })

  it('is unknown (null) when there are no rows', () => {
    expect(userHiddenFields({ rows: [], cache: {}, ...scope })).toBeNull()
  })

  it('does not count a column with a mismatched name as turned off (a table whose header could not be read in its original form)', () => {
    const cache = cachedDocuments({ [key('users/u1')]: { 'suspended ': true, a: 1 } })

    expect(userHiddenFields({ rows: [row('u1', ['a', 'suspended'])], cache, ...scope })).toEqual([])
  })
})

describe('withoutFields', () => {
  it('is the same object when there is nothing to leave out', () => {
    const value = { 'Document ID': 'u1', a: 1 }

    expect(withoutFields(value, new Set(['b']))).toBe(value)
    expect(withoutFields(value, new Set())).toBe(value)
  })

  it('leaves fields out and keeps the order', () => {
    expect(Object.keys(withoutFields({ 'Document ID': 'u1', a: 1, b: 2, c: 3 }, new Set(['b'])))).toEqual([
      'Document ID',
      'a',
      'c',
    ])
  })
})

describe('excludedFields of the merge (createRowMerger): fields turned off by the user', () => {
  const cache = cachedDocuments({
    [key('users/u1')]: { at: '2026-08-24T04:16:09Z', hiddenAt: '2026-08-25T00:00:00Z', name: 'kim' },
  })
  const scraped = { 'Document ID': 'u1', at: '2026년 8월 24일 오후 1시 16분 9초 UTC+9', name: 'kim' }
  const merger = (excludedFields?: ReadonlySet<string>) => createRowMerger({ cache, ...scope, excludedFields })

  it('does not fill them from the cache and does not count them as fields the console did not draw', () => {
    const merged = merger(new Set(['hiddenAt']))

    expect(Object.keys(merged.merge([scraped])[0] ?? {})).toEqual(['Document ID', 'at', 'name'])
    expect(merged.hiddenFields).toEqual([])
  })

  it('fills and counts them as before when they are not turned off', () => {
    const merged = merger()

    expect(Object.keys(merged.merge([scraped])[0] ?? {})).toEqual(['Document ID', 'at', 'hiddenAt', 'name'])
    expect(merged.hiddenFields).toEqual(['hiddenAt'])
  })

  it('advanced_diff does not count the cells of a column that is turned off, because it is not in the file', () => {
    const withAt = merger()
    withAt.merge([scraped])
    const withoutAt = merger(new Set(['at']))
    withoutAt.merge([scraped])

    expect(withAt.advancedDiff.toProps()).toMatchObject({ advanced_diff_cells: 1 })
    expect(withoutAt.advancedDiff.toProps()).toMatchObject({ advanced_diff_cells: 0 })
  })
})
