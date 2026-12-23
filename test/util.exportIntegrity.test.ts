import { describe, expect, it } from 'vitest'
import { judgeExportIntegrity } from '../entrypoints/app.content/firestore/util'

// The rule for reading the seven count_* numbers, fixed into one event property. Nobody looks at a metric that a person
// has to look through to notice: that was the case for count_partial and count_expected for a long time.
//
// count_absentField is **not even an argument.** A sparse schema is not a breakage, so it is not part of the verdict.

const CLEAN = { expected: 100, missing: 0, noCache: 0, partial: 0 }

describe('judgeExportIntegrity', () => {
  it('ok when there is no bad signal and the check really ran', () => {
    expect(judgeExportIntegrity(CLEAN)).toBe('ok')
  })

  it.each([
    ['rows are missing from the file', { ...CLEAN, missing: 3 }, 'rows_missing'],
    ['the document is not in the cache', { ...CLEAN, noCache: 3 }, 'cache_miss'],
    ['only some columns could not be restored', { ...CLEAN, partial: 3 }, 'cache_partial'],
  ])('%s → %s', (_label, counts, expected) => {
    expect(judgeExportIntegrity(counts)).toBe(expected)
  })

  // When several are present at the same time, the one that did more harm to the file wins. The value has to be a
  // single one for a Mixpanel breakdown to split, and the other signals are still there in the raw count_* values.
  describe('order: rows_missing > cache_miss > cache_partial > total_unreadable > aggregate', () => {
    it.each([
      ['all three', { expected: 100, missing: 3, noCache: 3, partial: 3 }, 'rows_missing'],
      ['both cache signals', { ...CLEAN, noCache: 3, partial: 3 }, 'cache_miss'],
      [
        'a bad signal wins even when the label could not be read',
        { expected: null, missing: 0, noCache: 2, partial: 0 },
        'cache_miss',
      ],
    ])('%s → %s', (_label, counts, expected) => {
      expect(judgeExportIntegrity(counts)).toBe(expected)
    })
  })

  // **This one line is the reason this function exists.** Folded into ok, "no rows are missing" and "could not be
  // measured" could not be told apart, and that confusion is the very breakage the investigation of 2026-09-06 dug up.
  it('when the total could not be read it is total_unreadable, not ok, even without a bad signal', () => {
    expect(judgeExportIntegrity({ expected: null, missing: 0, noCache: 0, partial: 0 })).toBe('total_unreadable')
  })

  // 2026-10-22: a COUNT aggregation result has no document to compare with the cache (aggregate in merge.ts). It used
  // to go out as cache_miss (no_id). It is kept apart from ok for the same reason as total_unreadable: "compared and it
  // matched" is not "there was nothing to compare". The row count check still runs.
  describe('aggregate: an aggregation result, so nothing was compared with the cache', () => {
    it.each([
      ['aggregate when there is no bad signal', { ...CLEAN, aggregate: 1 }, 'aggregate'],
      ['ok when it is 0', { ...CLEAN, aggregate: 0 }, 'ok'],
      ['rows_missing wins when rows are missing', { ...CLEAN, missing: 1, aggregate: 1 }, 'rows_missing'],
      [
        'total_unreadable wins when the total could not be read',
        { ...CLEAN, expected: null, aggregate: 1 },
        'total_unreadable',
      ],
      ['cache_miss wins when there are cache misses as well', { ...CLEAN, noCache: 1, aggregate: 1 }, 'cache_miss'],
    ])('%s', (_label, counts, expected) => {
      expect(judgeExportIntegrity(counts)).toBe(expected)
    })
  })

  // When count_expected is null, useApp sets missing to 0, so the caller can never produce this combination. This only
  // pins the priority inside the function itself.
  it('rows_missing when expected is null but missing is given (a combination the caller never produces)', () => {
    expect(judgeExportIntegrity({ expected: null, missing: 5, noCache: 0, partial: 0 })).toBe('rows_missing')
  })
})
