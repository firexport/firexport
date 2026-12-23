import { describe, expect, it } from 'vitest'
import { DEFAULT_VALUE_FORMATS } from '../utils/exportOptions'
import { createRowMerger, withHiddenFields } from '../entrypoints/app.content/firestore/merge'
import { entitiesToCsv } from '../entrypoints/app.content/firestore/util'
import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import { wireDocument } from './helpers/cache'

// **This is a regression test** (2026-10-10, the limit of 49 in the console's column picker). The console's result
// table draws only the first 49 of the union of the page's fields (console bundle, measured with `fx_wide`), and also
// takes fields hidden with the column picker out of the DOM. The earlier merge went only through the keys of the
// scraped row, so those fields were missing from the advanced file too. Now fields that exist only in the cached
// document are filled into the file's row in the console's order (alphabetical). The rows used for comparison and the
// counters are as before.

const PREFIX = 'projects/demo/databases/(default)'
const key = (path: string) => `${PREFIX}/documents/${path}`

const cached = wireDocument

function merger(
  cache: { [name: string]: CachedDocument },
  options: Partial<Parameters<typeof createRowMerger>[0]> = {},
) {
  return createRowMerger({
    cache,
    databasePrefix: PREFIX,
    scopeType: 'collection',
    collectionPath: 'users',
    ...options,
  })
}

describe('withHiddenFields', () => {
  it('returns the received object as is when there are no fields to fill in', () => {
    const row = { 'Document ID': 'u1', a: 1 }

    expect(withHiddenFields(row, { a: 1 })).toBe(row)
  })

  it('inserts fields that are only in the cache at their alphabetical place, with Document ID first', () => {
    const row = { 'Document ID': 'u1', b: 'B', d: 'D' }

    const complete = withHiddenFields(row, { a: 'A', b: 'B*', c: 'C', d: 'D*', e: 'E' })

    expect(Object.keys(complete)).toEqual(['Document ID', 'a', 'b', 'c', 'd', 'e'])
    // The values of the scraped row are not touched. The merge has already done the overwriting.
    expect(complete).toMatchObject({ a: 'A', b: 'B', c: 'C', d: 'D', e: 'E' })
  })

  it('the order is the default sort(), as in the console, so upper case comes before lower case', () => {
    const complete = withHiddenFields({ 'Document ID': 'u1', b: 1 }, { B: 1, a: 1, b: 1, _z: 1 })

    expect(Object.keys(complete)).toEqual(['Document ID', 'B', '_z', 'a', 'b'])
  })

  it('does not insert a field named Document ID', () => {
    expect(withHiddenFields({ 'Document ID': 'u1' }, { 'Document ID': 'x' })).toEqual({ 'Document ID': 'u1' })
  })

  it('does not insert a field whose name with collapsed whitespace equals a column of the row that is not in the cache, since it is a column already drawn', () => {
    // A table whose headers could not be read in their original text scrapes `"suspended "` as `"suspended"` (the
    // fallback of readHeaderNames in util.ts).
    const row: { [key: string]: unknown } = { 'Document ID': 'u1', suspended: 'true' }

    expect(withHiddenFields(row, { 'suspended ': true })).toBe(row)
  })

  it('a document of 60 fields on a row that draws 49, the shape of fx_wide', () => {
    const name = (k: number) => `f${String(k).padStart(2, '0')}`
    const document = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [name(i + 1), i + 1]))
    const row: { [key: string]: unknown } = {
      'Document ID': 'w01',
      ...Object.fromEntries(Array.from({ length: 49 }, (_, i) => [name(i + 1), i + 1])),
    }

    const complete = withHiddenFields(row, document)

    expect(Object.keys(complete)).toEqual(['Document ID', ...Array.from({ length: 60 }, (_, i) => name(i + 1))])
  })
})

describe('the merge (createRowMerger): fields the console did not draw', () => {
  const cache = {
    [key('users/u1')]: cached({
      at: { timestampValue: '2026-08-24T04:16:09Z' },
      hiddenAt: { timestampValue: '2026-08-25T00:00:00Z' },
      name: { stringValue: 'kim' },
    }),
  }
  const scraped = { 'Document ID': 'u1', at: '2026년 8월 24일 오후 1시 16분 9초 UTC+9', name: 'kim' }

  it('a document field named Document ID does not replace the ID of the row', () => {
    const merge = merger({
      [key('users/u1')]: cached({ 'Document ID': { stringValue: 'jane@x.y' }, name: { stringValue: 'kim' } }),
    })

    expect(merge.merge([{ 'Document ID': 'u1', name: 'kim-dom' }])).toEqual([{ 'Document ID': 'u1', name: 'kim' }])
    expect(merge.noCacheIds).toEqual([])
    expect(merge.partialIds).toEqual([])
  })

  it('fills them into the file row and applies the chosen value formats', () => {
    const rows = merger(cache, { formats: { timestamp: 'unixMillis', reference: 'name' } }).merge([scraped])

    expect(rows).toEqual([{ 'Document ID': 'u1', at: 1787544969000, hiddenAt: 1787616000000, name: 'kim' }])
    expect(Object.keys(rows[0] ?? {})).toEqual(['Document ID', 'at', 'hiddenAt', 'name'])
  })

  it('is the exact text on the wire with the default format', () => {
    expect(merger(cache).merge([scraped])).toEqual([
      { 'Document ID': 'u1', at: '2026-08-24T04:16:09Z', hiddenAt: '2026-08-25T00:00:00Z', name: 'kim' },
    ])
  })

  it('advanced_diff and the counters do not look at the filled fields, as if there were no hidden fields', () => {
    const withHidden = merger(cache)
    withHidden.merge([scraped])

    const { hiddenAt: _, ...visibleOnly } = cache[key('users/u1')]?.fields ?? {}
    const without = merger({ [key('users/u1')]: cached(visibleOnly) })
    without.merge([scraped])

    expect(withHidden.advancedDiff.toProps()).toEqual(without.advancedDiff.toProps())
    expect(withHidden.advancedDiff.toProps()).toMatchObject({ advanced_diff_cells: 1 })
    expect([withHidden.partialIds, withHidden.absentFieldIds, withHidden.noCacheIds]).toEqual([[], [], []])
  })

  it('the document time columns are still right after Document ID', () => {
    const document = cache[key('users/u1')] as CachedDocument
    const rows = merger(
      { [key('users/u1')]: { ...document, createTime: '2026-08-01T00:00:00Z', updateTime: '2026-08-02T00:00:00Z' } },
      { hasDocumentTimes: true },
    ).merge([scraped])

    expect(Object.keys(rows[0] ?? {})).toEqual(['Document ID', 'Create Time', 'Update Time', 'at', 'hiddenAt', 'name'])
  })

  it('a row without a cache entry keeps the text of the console', () => {
    const row = { 'Document ID': 'u9', name: 'lee' }
    const rows = merger(cache, { formats: DEFAULT_VALUE_FORMATS }).merge([row])

    expect(rows[0]).toBe(row)
  })

  it('CSV: a document without the hidden field has an empty cell there, and the column order is the same as if the console had drawn everything', () => {
    const wide = {
      [key('users/u1')]: cached({ a: { integerValue: '1' }, m: { integerValue: '2' }, z: { integerValue: '3' } }),
      [key('users/u2')]: cached({ a: { integerValue: '4' }, z: { integerValue: '6' } }),
    }
    const rows = merger(wide).merge([
      { 'Document ID': 'u1', a: 1, z: 3 },
      { 'Document ID': 'u2', a: 4, z: 6 },
    ])

    expect(entitiesToCsv(rows)).toBe('"Document ID","a","m","z"\n"u1","1","2","3"\n"u2","4","","6"')
  })
})
