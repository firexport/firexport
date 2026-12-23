import { describe, expect, it } from 'vitest'
import {
  createScrapeTrace,
  quoteVisible,
  sampleIntegrity,
  type ExportScope,
  type ScrapeTrace,
} from '../entrypoints/app.content/firestore/util'
import { cachedDocument, cachedDocuments } from './helpers/cache'

// sampleIntegrity: when integrity is not ok, it picks the rows that caused the verdict, and for a cache miss it tells
// why the document was not found. It came out of the investigation of 2026-09-10: the old sample was always the first
// row, so it could not point at the cause when the missing row was not the first one.
//
// This suite is a regression test. The classification of causes asserts the correct behavior. In particular, the
// premise that the raw DOM text has one template space on each side (`' ' + ID + ' '`) was measured in the real console
// on 2026-09-10.
//
// On the same day the Document ID stopped being parsed, so the value we used as the ID (`text`) never equals its match
// exactly: if it did, the key would have matched. That is why every miss row here has the shape of "a table whose
// template broke, so it fell back to innerText.trim()": `text` is the collapsed or trimmed value, and only `raw` has
// the original text.

const PREFIX = 'projects/p/databases/(default)'
const SCOPE: ExportScope = { databasePrefix: PREFIX, scopeType: 'collection', collectionPath: '/c', scopeName: '/c' }

const name = (id: string) => `${PREFIX}/documents/c/${id}`

/** One miss row. `raw` is the textContent the console drew, `text` is the innerText.trim() we read. */
function miss(trace: ScrapeTrace, index: number, documentId: unknown, texts?: { text: string; raw: string }) {
  const row: { [key: string]: unknown } = { 'Document ID': documentId, v: index }

  if (texts) {
    trace.idTexts.set(row, texts)
  }

  return { index, row }
}

function sampleMisses({
  trace,
  misses,
  cache,
  scope = SCOPE,
  matchedKeys = new Set<string>(),
}: {
  trace: ScrapeTrace
  misses: Array<{ index: number; row: { [key: string]: unknown } }>
  /** Name → plain fields (`cachedDocuments` in helpers/cache.ts turns them into cached documents). */
  cache: { [name: string]: { [key: string]: unknown } }
  scope?: ExportScope
  matchedKeys?: Set<string>
}) {
  return sampleIntegrity({
    integrity: 'cache_miss',
    trace,
    cache: cachedDocuments(cache),
    scope,
    misses,
    partials: [],
    matchedKeys,
  })
}

describe('sampleIntegrity', () => {
  it('includes nothing when ok', () => {
    const trace = createScrapeTrace()
    trace.pages.push({ label: '1 - 1 / 1', rows: 1, dropped: 0 })

    expect(
      sampleIntegrity({
        integrity: 'ok',
        trace,
        cache: {},
        scope: SCOPE,
        misses: [],
        partials: [],
        matchedKeys: new Set(),
      }),
    ).toEqual({})
  })

  describe('cache_miss: causes', () => {
    it('id_text: the raw text has the whole wire ID but the ID we used differs, so the match is included. No row and no document goes along', () => {
      const trace = createScrapeTrace()

      const result = sampleMisses({
        trace,
        misses: [miss(trace, 0, '186', { text: '186', raw: ' 186  ' })],
        cache: { [name('186 ')]: { IdCurso: '186' } },
      })

      expect(result).toEqual({
        integrity_samples: [{ index: 0, cause: 'id_text', id_dom: '" 186  "', id_read: '"186"', id_cached: '"186 "' }],
        integrity_causes: { id_text: 1 },
      })
    })

    it('id_text is caught even when the raw text has no template spaces: collapsed consecutive spaces', () => {
      const trace = createScrapeTrace()

      const result = sampleMisses({
        trace,
        misses: [miss(trace, 0, 'a b', { text: 'a b', raw: 'a  b' })],
        cache: { [name('a  b')]: {} },
      })

      expect(result.integrity_samples).toEqual([
        { index: 0, cause: 'id_text', id_dom: '"a  b"', id_read: '"a b"', id_cached: '"a  b"' },
      ])
    })

    it("each row finds its own match even with three IDs that are loosely the same (' 186', '186 ', '186\\u00a0'): exact matches are taken first", () => {
      // The NBSP row comes first. If everything were matched loosely in one pass, this row would take ' 186'.
      const trace = createScrapeTrace()

      const result = sampleMisses({
        trace,
        misses: [
          miss(trace, 0, '186', { text: '186', raw: ' 186\u00a0 ' }),
          miss(trace, 1, '186', { text: '186', raw: '  186 ' }),
          miss(trace, 2, '186', { text: '186', raw: ' 186  ' }),
        ],
        cache: { [name(' 186')]: {}, [name('186 ')]: {}, [name('186\u00a0')]: {} },
      })

      expect(result.integrity_causes).toEqual({ id_text: 3 })
      expect(result.integrity_samples?.map((s) => [s.index, s.id_cached])).toEqual([
        [0, '"186\\u00a0"'],
        [1, '" 186"'],
        [2, '"186 "'],
      ])
    })

    it('id_render: recorded when the raw text the console drew already differs from the wire ID (only when they are equal ignoring whitespace)', () => {
      // There was not a single case in the measurement of 2026-09-10. This value appears if the console changes and no
      // longer draws the original text as is.
      const trace = createScrapeTrace()

      const result = sampleMisses({
        trace,
        misses: [miss(trace, 0, '186', { text: '186', raw: '186' })],
        cache: { [name('186 ')]: {} },
      })

      expect(result.integrity_samples?.[0]).toMatchObject({ cause: 'id_render', id_cached: '"186 "' })
    })

    it('not_cached: there is no document to match. Documents already matched by another row are not candidates', () => {
      // Ignoring whitespace it would match ' 186', but another row has already matched that document, so it cannot be
      // the match.
      const trace = createScrapeTrace()

      const result = sampleMisses({
        trace,
        misses: [miss(trace, 0, '186', { text: '186', raw: '186' })],
        cache: { [name(' 186')]: {} },
        matchedKeys: new Set([name(' 186')]),
      })

      expect(result.integrity_samples?.[0]).toMatchObject({ cause: 'not_cached', id_cached: null })
    })

    it('no_id / no_prefix: the column is missing, or the database prefix could not be built from the URL', () => {
      const trace = createScrapeTrace()
      const noId = { index: 0, row: { Count: 20451 } }

      expect(sampleMisses({ trace, misses: [noId], cache: {} })).toEqual({
        integrity_samples: [
          { index: 0, cause: 'no_id', id_dom: null, id_read: null, id_cached: null, columns: '["Count"]' },
        ],
        integrity_causes: { no_id: 1 },
      })

      expect(
        sampleMisses({
          trace,
          misses: [miss(trace, 0, '000111', { text: '000111', raw: ' 000111 ' })],
          cache: { [name('000111')]: {} },
          scope: { ...SCOPE, databasePrefix: null },
        }).integrity_causes,
      ).toEqual({ no_prefix: 1 })
    })

    it('no_id: the first column names, as many as fit into 255 bytes. No other cause has them', () => {
      const trace = createScrapeTrace()
      // Three bytes per character in UTF-8: the limit is on bytes, not on characters.
      const wide = Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [`열${String(i).padStart(2, '0')}`, 'secret']),
      )
      const long = { ['c'.repeat(300)]: 'secret', b: 'secret' }

      const columnsOf = (row: { [key: string]: unknown }) =>
        sampleMisses({ trace, misses: [{ index: 0, row }], cache: {} }).integrity_samples?.[0]?.columns

      const text = String(columnsOf(wide))
      const names = JSON.parse(text)

      expect(names).toEqual(Object.keys(wide).slice(0, names.length))
      expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(255)
      expect(
        new TextEncoder().encode(JSON.stringify(Object.keys(wide).slice(0, names.length + 1))).length,
      ).toBeGreaterThan(255)
      expect(text).not.toContain('secret')
      expect(columnsOf(long)).toBe('[]')

      const other = sampleMisses({ trace, misses: [miss(trace, 0, 'u1', { text: 'u1', raw: ' u1 ' })], cache: {} })

      expect(other.integrity_samples?.[0]).toMatchObject({ cause: 'not_cached' })
      expect(Object.hasOwn(other.integrity_samples?.[0] ?? {}, 'columns')).toBe(false)
    })

    it('matches in a collection_group are compared by the full path with a leading slash', () => {
      const trace = createScrapeTrace()

      const result = sampleMisses({
        trace,
        misses: [miss(trace, 0, '/users/u1/posts/p1', { text: '/users/u1/posts/p1', raw: ' /users/u1/posts/p1  ' })],
        cache: { [`${PREFIX}/documents/users/u1/posts/p1 `]: {} },
        scope: { databasePrefix: PREFIX, scopeType: 'collection_group', collectionPath: '/posts', scopeName: 'posts' },
      })

      expect(result.integrity_samples?.[0]).toMatchObject({ cause: 'id_text', id_cached: '"/users/u1/posts/p1 "' })
    })
  })

  describe('cache_miss: which rows are included', () => {
    it('picks rows with different causes first and stops at 3 rows. The number per cause counts every miss', () => {
      // Five not_cached rows followed by one id_text. Cutting off after the first three would hide that one row
      // forever.
      const trace = createScrapeTrace()
      const misses = [0, 1, 2, 3, 4].map((i) => miss(trace, i, `gone${i}`, { text: `gone${i}`, raw: ` gone${i} ` }))
      misses.push(miss(trace, 5, '186', { text: '186', raw: ' 186  ' }))

      const result = sampleMisses({ trace, misses, cache: { [name('186 ')]: {} } })

      expect(result.integrity_causes).toEqual({ not_cached: 5, id_text: 1 })
      expect(result.integrity_samples?.map((s) => [s.index, s.cause])).toEqual([
        [0, 'not_cached'],
        [5, 'id_text'],
        [1, 'not_cached'],
      ])
    })
  })

  describe('cache_partial', () => {
    it('up to 3 partially merged rows: the columns that have a value on screen but were not in the cache, and the keys the cached document has', () => {
      const trace = createScrapeTrace()
      const partials = [0, 1, 2, 3].map((i) => ({
        index: i,
        row: { 'Document ID': `d${i}`, a: 'x', b: 'y' },
        document: cachedDocument({ a: 'x' }),
        keys: ['b'],
      }))

      const result = sampleIntegrity({
        integrity: 'cache_partial',
        trace,
        cache: {},
        scope: SCOPE,
        misses: [],
        partials,
        matchedKeys: new Set(),
      })

      expect(Object.keys(result)).toEqual(['integrity_samples'])
      expect(result.integrity_samples).toHaveLength(3)
      expect(result.integrity_samples?.[0]).toEqual({
        index: 0,
        id_read: '"d0"',
        keys: '["b"]',
        cached_keys: '["a"]',
      })
    })
  })

  describe('rows_missing / total_unreadable', () => {
    it('includes the page record and stops at 50 lines. Labels are included with their invisible characters spelled out', () => {
      const trace = createScrapeTrace()

      for (let i = 0; i < 60; i += 1) {
        trace.pages.push({ label: `${i * 100 + 1}\u2009–\u2009${(i + 1) * 100} of 6\u00a0000`, rows: 100, dropped: 0 })
      }

      trace.pages[1] = { label: null, rows: 98, dropped: 2 }

      const result = sampleIntegrity({
        integrity: 'rows_missing',
        trace,
        cache: {},
        scope: SCOPE,
        misses: [],
        partials: [],
        matchedKeys: new Set(),
      })

      expect(result.integrity_samples).toHaveLength(50)
      expect(result.integrity_samples?.[0]).toEqual({
        label: '"1\\u2009–\\u2009100 of 6\\u00a0000"',
        rows: 100,
        dropped: 0,
      })
      expect(result.integrity_samples?.[1]).toEqual({ label: null, rows: 98, dropped: 2 })
    })
  })
})

describe('quoteVisible', () => {
  it('wraps in quotes so that leading and trailing spaces are visible', () => {
    expect(quoteVisible('186 ')).toBe('"186 "')
    expect(quoteVisible(' 186')).toBe('" 186"')
  })

  it('spells out as \\u the invisible characters that JSON leaves as they are', () => {
    expect(quoteVisible('186\u00a0')).toBe('"186\\u00a0"')
    expect(quoteVisible('a\u200bb')).toBe('"a\\u200bb"')
    expect(quoteVisible('\ufeffid')).toBe('"\\ufeffid"')
    expect(quoteVisible('tag\u{e0001}')).toBe('"tag\\u{e0001}"')
  })

  it('control characters keep the JSON escapes. Visible characters are untouched', () => {
    expect(quoteVisible('a\tb\nc')).toBe('"a\\tb\\nc"')
    expect(quoteVisible('가나다 🔥')).toBe('"가나다 🔥"')
  })
})
