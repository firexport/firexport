import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { GoogleApiError } from '../utils/googleApi'
import { readPipelineRows } from '../entrypoints/app.content/firestore/pipelineCells'
import type { PipelineRowsRead } from '../entrypoints/app.content/firestore/pipelineCells'
import {
  cutDocumentCount,
  mergeOriginal,
  restoreCutResults,
  restoreValue,
  storedFieldsOf,
} from '../entrypoints/app.content/firestore/pipelineOriginals'
import type { PipelineResult, PipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// The pure part of restoring cut values of query editor results to the originals from the documents
// (firestore/pipelineOriginals.ts, 2026-12-14): which runs can be restored (`storedFieldsOf`), what is replaced in one
// value (`restoreValue`), when one document is merged (`mergeOriginal`), how the documents are read
// (`restoreCutResults`), and the number of documents the dialog states before reading (`cutDocumentCount`). What is
// tied to export (the answers of the dialog, the setting, and the access check `cutRestoreAccess`) is covered by
// test/useApp.pipelineRows.test.ts.
//
// The fixtures are real data of the 15 `zz_cut_more` documents seeded that day in `enerprise-mode` of `firexport-test`:
// the response of an editor run (`native-cut-more.response.json`), the response of a run with
// `select("__name__", "v", "a", "e")` added (`…-select.response.json`), and **the same documents read over the public
// REST API** (`native-cut-more.documents.json`, the `listDocuments` response as is). `updateTime` in the two responses
// is the same as in the documents (nothing changed in between).
//
// **What this does not prove**: whether the background really fetches those documents, and whether the console's
// account is connected. The reads are fake.

const DB = 'projects/firexport-test/databases/enerprise-mode'
const COLLECTION = `${DB}/documents/zz_cut_more`

function fixtureText(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/stream-pipeline-rows/${name}`), 'utf8')
}

function stagesOf(name: string): unknown[] {
  return JSON.parse(JSON.parse(fixtureText(`${name}.request.json`)).variables.structuredPipeline).pipeline.stages
}

function runOf(name: string): PipelineRowsRead {
  const read = readPipelineRows(fixtureText(`${name}.response.json`), DB)

  if (read === null || read === 'failed') {
    throw new Error(`unreadable fixture ${name}`)
  }

  return read
}

type RestDocument = { name: string; fields: { [key: string]: ValueObj }; createTime: string; updateTime: string }

const DOCUMENTS: RestDocument[] = JSON.parse(fixtureText('native-cut-more.documents.json')).documents

function documentOf(id: string): RestDocument {
  const document = DOCUMENTS.find((candidate) => candidate.name === `${COLLECTION}/${id}`)

  if (!document) {
    throw new Error(`no document ${id}`)
  }

  return document
}

/** A fake read: returns the fixture document for a path. `NOT_FOUND` for a path that does not exist. */
function readerOf(documents: RestDocument[] = DOCUMENTS) {
  return vi.fn(async (path: string): Promise<unknown> => {
    const document = documents.find((candidate) => candidate.name === `${DB}/documents/${path}`)

    if (!document) {
      throw new GoogleApiError('NOT_FOUND', 'not found')
    }

    return document
  })
}

function byId(results: PipelineResult[]): { [id: string]: PipelineResult } {
  return Object.fromEntries(results.map((result) => [String(result.name).split('/').at(-1), result]))
}

const cutOf = (results: PipelineResult[]) =>
  Object.fromEntries(Object.entries(byId(results)).map(([id, result]) => [id, result.cut ?? 0]))

const text = (value: string): ValueObj => ({ stringValue: value })
const UNSENT_ARRAY: ValueObj = { mapValue: { fields: { __unknown__: text('Array is too large to display') } } }
const UNSENT_MAP: ValueObj = { mapValue: { fields: { __unknown__: text('Map is too large to display') } } }
const vector = (...values: number[]): ValueObj => ({
  mapValue: {
    fields: {
      __type__: text('__vector__'),
      value: { arrayValue: { values: values.map((doubleValue) => ({ doubleValue })) } },
    },
  },
})

describe('storedFieldsOf: whether the fields of the result are the values of the stored document', () => {
  it('all of them for a run with only a source: real request', () => {
    expect(storedFieldsOf(stagesOf('native-cut-more'))).toBe('all')
    expect(storedFieldsOf(stagesOf('native-fx-types'))).toBe('all')
  })

  it('for `select`, only the fields picked under their own names, and `__name__` is not a field (real request)', () => {
    expect(storedFieldsOf(stagesOf('native-cut-more-select'))).toEqual(['v', 'a', 'e'])
  })

  it('`remove_fields` that removes whole top-level fields leaves the rest unchanged: real request', () => {
    expect(storedFieldsOf(stagesOf('native-cut-more-remove'))).toBe('all')
  })

  it('unknown for aggregation and MongoDB compatibility: real requests', () => {
    expect(storedFieldsOf(stagesOf('native-aggregate'))).toBeNull()
    expect(storedFieldsOf(stagesOf('mongo-fx-bson'))).toBeNull()
  })

  it('filters, ordering and limits do not change the shape', () => {
    const stages = ['collection', 'where', 'sort', 'offset', 'limit', 'sample'].map((name) => ({ name, args: [] }))

    expect(storedFieldsOf(stages)).toBe('all')
    expect(storedFieldsOf([{ name: 'collection_group' }])).toBe('all')
    expect(storedFieldsOf([{ name: 'database' }])).toBe('all')
    expect(storedFieldsOf([{ name: 'documents' }])).toBe('all')
  })

  const select = (fields: { [alias: string]: object }) => ({ name: 'select', args: [{ mapValue: { fields } }] })
  const field = (name: string) => ({ fieldReferenceValue: name })

  it('leaves out computed expressions, renamed fields and paths of `select`', () => {
    const stages = [
      { name: 'collection' },
      select({
        __name__: field('__name__'),
        kept: field('kept'),
        renamed: field('other'),
        computed: { functionValue: { name: 'to_upper', args: [field('computed')] } },
        'a.b': field('a.b'),
        '`quoted`': field('`quoted`'),
        extra: { fieldReferenceValue: 'extra', more: 1 },
      }),
    ]

    expect(storedFieldsOf(stages)).toEqual(['kept'])
  })

  it('with two `select` stages, only what is unchanged in both remains', () => {
    const stages = [
      { name: 'collection' },
      select({ a: field('a'), b: field('b'), c: field('x') }),
      select({ b: field('b'), c: field('c'), d: field('d') }),
    ]

    expect(storedFieldsOf(stages)).toEqual(['b'])
  })

  it('unknown for stages that mix in computed fields and for unknown stages', () => {
    for (const name of [
      'add_fields',
      'aggregate',
      'distinct',
      'unnest',
      'replace_with',
      'find_nearest',
      'union',
      'iql',
      'later',
    ]) {
      expect(storedFieldsOf([{ name: 'collection' }, { name, args: [] }])).toBeNull()
    }
  })

  it('unknown for `remove_fields` that removes a field inside a map: that map then differs from the one in the document', () => {
    expect(storedFieldsOf([{ name: 'collection' }, { name: 'remove_fields', args: [field('a.b')] }])).toBeNull()
    expect(storedFieldsOf([{ name: 'collection' }, { name: 'remove_fields', args: [] }])).toBeNull()
    expect(storedFieldsOf([{ name: 'collection' }, { name: 'remove_fields', args: [{ stringValue: 'a' }] }])).toBeNull()
    expect(storedFieldsOf([{ name: 'collection' }, { name: 'remove_fields', args: [field('a'), field('b')] }])).toBe(
      'all',
    )
  })

  it('unknown for a request that could not be read', () => {
    expect(storedFieldsOf(null)).toBeNull()
    expect(storedFieldsOf([])).toBeNull()
    expect(storedFieldsOf([{ args: [] }])).toBeNull()
    expect(storedFieldsOf([null])).toBeNull()
    expect(storedFieldsOf([{ name: 'collection' }, { name: 'select', args: [] }])).toBeNull()
    expect(storedFieldsOf([{ name: 'collection' }, { name: 'select', args: [{ mapValue: {} }] }])).toBeNull()
  })
})

describe('the number of cut values per result: real zz_cut_more', () => {
  it('attaches `cut` per document, counting vectors inside maps too', () => {
    const run = runOf('native-cut-more')

    expect(cutOf(run.results)).toEqual({
      m01_surrogate_split: 1,
      m02_surrogate_whole: 1,
      m03_array_long_strings: 2,
      m04_map_in_array: 1,
      // A vector inside a map: the console sends only the text `vector<3>` and does not mark it.
      m05_nested_vector: 1,
      // A string, a blob, an array that is too large, and a vector.
      m06_many_cuts: 4,
      m07_odd_names: 5,
      // A complete text of exactly 500 characters that ends with `...`: it is not truncated.
      m08_dots_string: 0,
      m09_long_ends_dots: 1,
      m10_blob_in_map: 1,
      m11_newlines: 1,
      m12_plain: 0,
      m13_map_two_arrays: 1,
      m14_korean_600: 1,
      m15_nested_types: 1,
    })
    expect(run.cutValues).toBe(21)
    // A result without cut values does not have the key.
    expect(Object.hasOwn(byId(run.results).m12_plain ?? {}, 'cut')).toBe(false)
  })
})

describe('restoreCutResults: the 15 real zz_cut_more documents', () => {
  it('reads the 13 documents with cut values once each and restores all 21', async () => {
    const run = runOf('native-cut-more')
    const read = readerOf()

    const restore = await restoreCutResults({ results: run.results, database: DB, stored: 'all', read })

    expect(restore).toMatchObject({ cutValues: 0, restored: 21, reads: 13, failed: false })
    expect(restore.results).toHaveLength(15)
    expect(restore.results.map((result) => result.name)).toEqual(run.results.map((result) => result.name))
    expect(restore.results.every((result) => !Object.hasOwn(result, 'cut'))).toBe(true)

    // The two documents without cut values are not read.
    const paths = read.mock.calls.map(([path]) => path).sort()

    expect(paths).toHaveLength(13)
    expect(paths).not.toContain('zz_cut_more/m08_dots_string')
    expect(paths).not.toContain('zz_cut_more/m12_plain')
    expect(new Set(paths).size).toBe(13)

    // An unchanged result is the same object.
    expect(byId(restore.results).m12_plain).toBe(byId(run.results).m12_plain)
  })

  it('a restored value is exactly the value of the document: string, blob, array, map, vector', async () => {
    const run = runOf('native-cut-more')
    const restore = await restoreCutResults({ results: run.results, database: DB, stored: 'all', read: readerOf() })
    const after = byId(restore.results)
    const before = byId(run.results)

    // Strings: an emoji cut inside its surrogate pair (it arrives as `?`), Korean, line breaks and quotes, and a text
    // that has `...` after its 500th character.
    for (const id of [
      'm01_surrogate_split',
      'm02_surrogate_whole',
      'm09_long_ends_dots',
      'm11_newlines',
      'm14_korean_600',
    ]) {
      expect(after[id]?.fields.v).toEqual(documentOf(id).fields.v)
      expect(before[id]?.fields.v?.stringValue?.endsWith('...')).toBe(true)
    }

    expect(before.m01_surrogate_split?.fields.v?.stringValue).toBe(`${'a'.repeat(499)}?...`)
    expect(after.m01_surrogate_split?.fields.v?.stringValue).toBe('a'.repeat(499) + '😀'.repeat(10))
    expect(after.m14_korean_600?.fields.v?.stringValue).toHaveLength(600)
    expect(after.m14_korean_600?.fields.v?.stringValue?.endsWith('<END-K600>')).toBe(true)

    // A text inside an array, and a text inside a map inside an array: element by element.
    expect(after.m03_array_long_strings?.fields.v).toEqual(documentOf('m03_array_long_strings').fields.v)
    expect(after.m04_map_in_array?.fields.v).toEqual(documentOf('m04_map_in_array').fields.v)

    // Four cut values of one document. The other two (an ordinary text, a timestamp) stay as the console sent them.
    const many = documentOf('m06_many_cuts').fields

    expect(after.m06_many_cuts?.fields.a).toEqual(many.a)
    expect(after.m06_many_cuts?.fields.b).toEqual(many.b)
    expect(after.m06_many_cuts?.fields.c).toEqual(many.c)
    expect(after.m06_many_cuts?.fields.c?.arrayValue?.values).toHaveLength(2000)
    expect(after.m06_many_cuts?.fields.e).toEqual(vector(1, 2, 3, 4))
    expect(after.m06_many_cuts?.fields.d).toBe(before.m06_many_cuts?.fields.d)
    expect(after.m06_many_cuts?.fields.f).toEqual({ timestampValue: '2026-01-02T03:04:05.123456Z' })

    // Names with dots, spaces, Korean and backticks. The path text is not read, so any name works.
    expect(after.m07_odd_names?.fields).toEqual(documentOf('m07_odd_names').fields)

    // A blob inside a map, a map that did not come because it has more than 2,000 values, and a vector inside a map.
    expect(after.m10_blob_in_map?.fields.v).toEqual(documentOf('m10_blob_in_map').fields.v)
    expect(before.m13_map_two_arrays?.fields.v).toEqual(UNSENT_MAP)
    expect(after.m13_map_two_arrays?.fields.v).toEqual(documentOf('m13_map_two_arrays').fields.v)
    expect(before.m05_nested_vector?.fields.v?.mapValue?.fields?.vec).toEqual(text('vector<3>'))
    expect(after.m05_nested_vector?.fields.v).toEqual(documentOf('m05_nested_vector').fields.v)
  })

  it('replaces only the truncated places: timestamps, references and geopoints inside a map stay the text the console sent', async () => {
    const run = runOf('native-cut-more')
    const restore = await restoreCutResults({ results: run.results, database: DB, stored: 'all', read: readerOf() })
    const fields = byId(restore.results).m15_nested_types?.fields.v?.mapValue?.fields
    const original = documentOf('m15_nested_types').fields.v?.mapValue?.fields

    expect(fields?.long).toEqual(original?.long)
    expect(fields?.long?.stringValue).toHaveLength(600)
    // The document that was read has the types, but they are not taken over: the shape would differ from the same field
    // in documents that are not truncated.
    expect(original?.time).toEqual({ timestampValue: '2026-01-02T03:04:05.123456Z' })
    expect(fields?.time).toEqual(text('2026-01-02T03:04:05.123456Z'))
    expect(fields?.link).toEqual(text('.../fx_basic/b1'))
    expect(fields?.place).toEqual(text('[37.5665° N, 126.978° E]'))
    expect(fields?.list).toEqual({ arrayValue: { values: [text('2026-01-02T03:04:05.123456Z'), text('plain')] } })
  })

  it('does not touch a document that changed after the run: `updateTime` differs', async () => {
    const run = runOf('native-cut-more')
    const later = '2026-12-14T14:00:00.000001Z'
    const changed = DOCUMENTS.map((document) => {
      // A text whose first 500 characters are the same with only a tail added. Without checking the version, the value
      // looks like a truncated form of this original.
      if (document.name.endsWith('/m14_korean_600')) {
        const longer = text(`${document.fields.v?.stringValue} and more text`)

        return { ...document, fields: { ...document.fields, v: longer }, updateTime: later }
      }

      // A map that did not come: even with the same content it is not taken when the version differs.
      return document.name.endsWith('/m13_map_two_arrays') ? { ...document, updateTime: later } : document
    })

    const restore = await restoreCutResults({
      results: run.results,
      database: DB,
      stored: 'all',
      read: readerOf(changed),
    })

    expect(restore).toMatchObject({ cutValues: 2, restored: 19, reads: 13, failed: false })
    expect(byId(restore.results).m14_korean_600).toBe(byId(run.results).m14_korean_600)
    expect(byId(restore.results).m13_map_two_arrays).toBe(byId(run.results).m13_map_two_arrays)
  })

  it('skips a deleted document, but counts the read', async () => {
    const run = runOf('native-cut-more')
    const left = DOCUMENTS.filter((document) => !document.name.endsWith('/m06_many_cuts'))

    const restore = await restoreCutResults({ results: run.results, database: DB, stored: 'all', read: readerOf(left) })

    expect(restore).toMatchObject({ cutValues: 4, restored: 17, reads: 13, failed: false })
    expect(byId(restore.results).m06_many_cuts?.cut).toBe(4)
  })

  it('stops when a read is refused: does not read the remaining documents, and what was merged so far stays', async () => {
    const run = runOf('native-cut-more')
    const good = readerOf()
    let calls = 0
    const read = vi.fn(async (path: string) => {
      calls += 1

      if (calls === 3) {
        throw new GoogleApiError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED: Missing or insufficient permissions.')
      }

      return good(path)
    })

    vi.spyOn(console, 'log').mockImplementation(() => {})

    const restore = await restoreCutResults({ results: run.results, database: DB, stored: 'all', read, concurrency: 1 })

    expect(restore.failed).toBe(true)
    expect(restore.reads).toBe(3)
    expect(read).toHaveBeenCalledTimes(3)
    expect(restore.restored).toBeGreaterThan(0)
    expect(restore.cutValues).toBe(21 - restore.restored)
  })

  it('reads no more once canceled', async () => {
    const run = runOf('native-cut-more')
    const controller = new AbortController()
    const good = readerOf()
    const read = vi.fn(async (path: string) => {
      controller.abort()

      return good(path)
    })

    const restore = await restoreCutResults({
      results: run.results,
      database: DB,
      stored: 'all',
      read,
      signal: controller.signal,
      concurrency: 1,
    })

    expect(read).toHaveBeenCalledTimes(1)
    expect(restore.failed).toBe(false)
  })

  it('does not read document names of another database or results without a name', async () => {
    const read = readerOf()
    const results: PipelineResult[] = [
      { name: 'projects/other/databases/(default)/documents/a/b', fields: { v: text('x...') }, cut: 1 },
      { name: `${DB}x/documents/a/b`, fields: { v: text('x...') }, cut: 1 },
      { name: null, fields: { v: text('x...') }, cut: 1 },
    ]

    const restore = await restoreCutResults({ results, database: DB, stored: 'all', read })

    expect(read).not.toHaveBeenCalled()
    expect(restore).toMatchObject({ cutValues: 3, restored: 0, reads: 0, failed: false })
    expect(restore.results).toBe(results)
  })

  it('reads a document only once when it appears twice', async () => {
    const run = runOf('native-cut-more')
    const row = byId(run.results).m14_korean_600

    if (!row) {
      throw new Error('no row')
    }

    const read = readerOf()
    const restore = await restoreCutResults({ results: [row, row], database: DB, stored: 'all', read })

    expect(read).toHaveBeenCalledTimes(1)
    expect(restore).toMatchObject({ cutValues: 0, restored: 2, reads: 1 })
  })
})

describe('cutDocumentCount: the number of documents the dialog states', () => {
  const runWith = (over: Partial<PipelineRun> = {}): PipelineRun => ({
    database: DB,
    ok: true,
    isMongo: false,
    stages: ['collection'],
    results: [],
    chunkSizes: [],
    isFromCells: true,
    storedFields: 'all',
    ...over,
  })

  it('13 of the 15 real documents have cut values, and exactly that many reads are made', async () => {
    const { results } = runOf('native-cut-more')
    const read = readerOf()

    expect(cutDocumentCount(runWith(), results)).toBe(13)

    await restoreCutResults({ results, database: DB, stored: 'all', read })

    expect(read).toHaveBeenCalledTimes(13)
  })

  it('counts a run that went through `select` too: the picked fields are the stored values', () => {
    const { results } = runOf('native-cut-more-select')
    const count = cutDocumentCount(runWith({ storedFields: ['v', 'a', 'e'] }), results)

    expect(count).toBeGreaterThan(0)
    expect(count).toBe(results.filter((result) => (result.cut ?? 0) > 0).length)
  })

  it('0 for a run that cannot be restored: not a run from cells, not the values of a document, or an unreadable database', () => {
    const { results } = runOf('native-cut-more')

    expect(cutDocumentCount(runWith({ isFromCells: false }), results)).toBe(0)
    expect(cutDocumentCount({ ...runWith(), isFromCells: undefined } as PipelineRun, results)).toBe(0)
    expect(cutDocumentCount(runWith({ storedFields: null }), results)).toBe(0)
    expect(cutDocumentCount({ ...runWith(), storedFields: undefined } as PipelineRun, results)).toBe(0)
    expect(cutDocumentCount(runWith({ database: 'not-a-database' }), results)).toBe(0)
  })

  it('counts the same document once, and does not count names of another database, results without a name or results that are not truncated', () => {
    const cut = (name: string | null): PipelineResult => ({ name, fields: { v: text('x...') }, cut: 1 })
    const results: PipelineResult[] = [
      cut(`${DB}/documents/a/b`),
      cut(`${DB}/documents/a/b`),
      cut(`${DB}/documents/a/c`),
      cut('projects/other/databases/(default)/documents/a/b'),
      cut(`${DB}x/documents/a/b`),
      cut(null),
      { name: `${DB}/documents/a/d`, fields: { v: text('plain') } },
    ]

    expect(cutDocumentCount(runWith(), results)).toBe(2)
    expect(cutDocumentCount(runWith(), [])).toBe(0)
  })
})

describe('results that went through `select`: the two times do not come (real data)', () => {
  it('the result has a name but no `updateTime`', () => {
    const run = runOf('native-cut-more-select')

    expect(run.results).toHaveLength(15)
    expect(run.results.every((result) => result.name !== null && result.times === undefined)).toBe(true)
    expect(run.cutValues).toBe(14)
  })

  it('restores only strings and blobs, which their content confirms, and leaves unsent arrays and maps and vectors as they are because there is nothing to compare', async () => {
    const run = runOf('native-cut-more-select')
    const stored = storedFieldsOf(stagesOf('native-cut-more-select'))

    if (stored === null) {
      throw new Error('unknown shape')
    }

    const restore = await restoreCutResults({ results: run.results, database: DB, stored, read: readerOf() })
    const after = byId(restore.results)

    expect(restore).toMatchObject({ cutValues: 3, restored: 11, failed: false })
    expect(cutOf(restore.results)).toMatchObject({ m05_nested_vector: 1, m06_many_cuts: 1, m13_map_two_arrays: 1 })

    expect(after.m06_many_cuts?.fields.a).toEqual(documentOf('m06_many_cuts').fields.a)
    expect(after.m06_many_cuts?.fields.e).toEqual(text('vector<4>'))
    expect(after.m13_map_two_arrays?.fields.v).toEqual(UNSENT_MAP)
    expect(after.m05_nested_vector?.fields.v?.mapValue?.fields?.vec).toEqual(text('vector<3>'))
    expect(after.m10_blob_in_map?.fields.v).toEqual(documentOf('m10_blob_in_map').fields.v)
    expect(after.m03_array_long_strings?.fields.v).toEqual(documentOf('m03_array_long_strings').fields.v)
    expect(after.m14_korean_600?.fields.v).toEqual(documentOf('m14_korean_600').fields.v)
  })
})

describe('mergeOriginal: merges one document', () => {
  const NAME = `${DB}/documents/c/d`
  const UPDATED = '2026-12-14T01:02:03.120000Z'
  const long = 'x'.repeat(700)
  const cutRow = (over: Partial<PipelineResult> = {}): PipelineResult => ({
    name: NAME,
    fields: { s: text(`${'x'.repeat(500)}...`), n: { integerValue: '1' } },
    times: { createTime: UPDATED, updateTime: UPDATED },
    cut: 1,
    ...over,
  })
  const document = (over: object = {}) => ({
    name: NAME,
    fields: { s: text(long), n: { integerValue: '1' } },
    createTime: UPDATED,
    updateTime: UPDATED,
    ...over,
  })

  it('merges when the version is the same, and the key is gone when `cut` becomes 0', () => {
    const merged = mergeOriginal(cutRow(), document(), 'all')

    expect(merged?.restored).toBe(1)
    expect(merged?.result).toEqual({
      name: NAME,
      fields: { s: text(long), n: { integerValue: '1' } },
      times: { createTime: UPDATED, updateTime: UPDATED },
    })
  })

  it('times that differ only in the number of decimals are the same version', () => {
    expect(mergeOriginal(cutRow(), document({ updateTime: '2026-12-14T01:02:03.12Z' }), 'all')?.restored).toBe(1)
    expect(mergeOriginal(cutRow(), document({ updateTime: '2026-12-14T01:02:03.120000000Z' }), 'all')?.restored).toBe(1)
  })

  it('does not merge when the version differs or it is another document', () => {
    expect(mergeOriginal(cutRow(), document({ updateTime: '2026-12-14T01:02:03.120001Z' }), 'all')).toBeNull()
    expect(mergeOriginal(cutRow(), document({ updateTime: undefined }), 'all')).toBeNull()
    expect(mergeOriginal(cutRow(), document({ name: `${DB}/documents/c/other` }), 'all')).toBeNull()
    expect(mergeOriginal(cutRow({ name: null }), document(), 'all')).toBeNull()
    expect(mergeOriginal(cutRow(), null, 'all')).toBeNull()
    expect(mergeOriginal(cutRow(), document({ fields: 'x' }), 'all')).toBeNull()
  })

  it('when values that could not be restored remain, `cut` is their number', () => {
    const row = cutRow({ fields: { s: text(`${'x'.repeat(500)}...`), t: text(`${'y'.repeat(500)}...`) }, cut: 2 })
    const merged = mergeOriginal(row, document({ fields: { s: text(long), t: text('another value') } }), 'all')

    expect(merged?.restored).toBe(1)
    expect(merged?.result.cut).toBe(1)
    expect(merged?.result.fields.t).toEqual(text(`${'y'.repeat(500)}...`))
  })

  it('returns the very result it was given when nothing was replaced', () => {
    const row = cutRow()
    const merged = mergeOriginal(row, document({ fields: { s: text('a completely different value') } }), 'all')

    expect(merged).toEqual({ result: row, restored: 0 })
    expect(merged?.result).toBe(row)
  })

  it('looks only at the picked fields: a field not in the list stays as is even when the value looks like a truncated form of the original', () => {
    const row = cutRow({ fields: { s: text(`${'x'.repeat(500)}...`), t: text(`${'x'.repeat(500)}...`) }, cut: 2 })
    const merged = mergeOriginal(row, document({ fields: { s: text(long), t: text(long) } }), ['s'])

    expect(merged?.restored).toBe(1)
    expect(merged?.result.fields.s).toEqual(text(long))
    expect(merged?.result.fields.t).toEqual(text(`${'x'.repeat(500)}...`))
    expect(merged?.result.cut).toBe(1)
  })

  it('reads a document without any field (no `fields` key) too', () => {
    const row = cutRow()

    expect(mergeOriginal(row, { name: NAME, createTime: UPDATED, updateTime: UPDATED }, 'all')?.result).toBe(row)
  })

  it('for a result without `updateTime`, replaces only what the content confirms', () => {
    const { times: _times, ...rest } = cutRow({
      fields: { s: text(`${'x'.repeat(500)}...`), a: UNSENT_ARRAY, v: text('vector<2>') },
      cut: 3,
    })
    const merged = mergeOriginal(
      rest,
      document({ fields: { s: text(long), a: { arrayValue: { values: [text('1')] } }, v: vector(1, 2) } }),
      'all',
    )

    expect(merged?.restored).toBe(1)
    expect(merged?.result.fields).toEqual({ s: text(long), a: UNSENT_ARRAY, v: text('vector<2>') })
    expect(merged?.result.cut).toBe(2)
  })

  it('subtracts a `vector<N>` text inside a map from the truncated count when the original has the same text', () => {
    const row = cutRow({ fields: { m: { mapValue: { fields: { label: text('vector<3>') } } } }, cut: 1 })
    const merged = mergeOriginal(
      row,
      document({ fields: { m: { mapValue: { fields: { label: text('vector<3>') } } } } }),
      'all',
    )

    expect(merged?.restored).toBe(0)
    expect(merged?.result.fields).toBe(row.fields)
    expect(Object.hasOwn(merged?.result ?? {}, 'cut')).toBe(false)
  })
})

describe('restoreValue: only the truncated places in one value', () => {
  const cut = (head: string) => text(`${head}...`)

  it('string: replaces only when the beginning is the same and the original is longer', () => {
    const whole = text('a'.repeat(600))

    expect(restoreValue(cut('a'.repeat(500)), whole)).toEqual({ value: whole, restored: 1, cleared: 0 })
    // The beginning differs · the original is shorter · it does not end with `...` · it is the same text.
    expect(restoreValue(cut('a'.repeat(500)), text('b'.repeat(600))).restored).toBe(0)
    expect(restoreValue(cut('a'.repeat(500)), text('a'.repeat(500))).restored).toBe(0)
    expect(restoreValue(text('a'.repeat(500)), whole).restored).toBe(0)
    expect(restoreValue(cut('a'), cut('a')).restored).toBe(0)
  })

  it('string: a place cut inside a surrogate pair that became `?`, only when the original has the first half of a pair there', () => {
    const whole = text(`${'a'.repeat(499)}😀 end`)

    expect(restoreValue(cut(`${'a'.repeat(499)}?`), whole).restored).toBe(1)
    // If the original has an ordinary character there, it is a different text.
    expect(restoreValue(cut(`${'a'.repeat(499)}?`), text(`${'a'.repeat(499)}b end`)).restored).toBe(0)
    // If the original has a real question mark, the beginning is simply the same.
    expect(restoreValue(cut(`${'a'.repeat(499)}?`), text(`${'a'.repeat(499)}? end`)).restored).toBe(1)
  })

  it('blob: only when the beginning of the bytes is the same and the original is longer (500 and 501 bytes have the same base64 length)', () => {
    const bytes = (length: number, fill = 0x41): ValueObj => ({
      bytesValue: Buffer.alloc(length, fill).toString('base64'),
    })

    expect(bytes(500).bytesValue).toHaveLength(bytes(501).bytesValue?.length ?? 0)
    expect(restoreValue(bytes(500), bytes(501))).toEqual({ value: bytes(501), restored: 1, cleared: 0 })
    expect(restoreValue(bytes(500), bytes(500)).restored).toBe(0)
    expect(restoreValue(bytes(500), bytes(600, 0x42)).restored).toBe(0)
    expect(restoreValue(bytes(500), bytes(400)).restored).toBe(0)
    expect(restoreValue({ bytesValue: '***' }, bytes(600)).restored).toBe(0)
    expect(restoreValue(bytes(500), text('x')).restored).toBe(0)
  })

  it('unsent array or map: only when the original is an array or a map', () => {
    const array: ValueObj = { arrayValue: { values: [text('a')] } }
    const map: ValueObj = { mapValue: { fields: { a: text('a') } } }

    expect(restoreValue(UNSENT_ARRAY, array)).toEqual({ value: array, restored: 1, cleared: 0 })
    expect(restoreValue(UNSENT_MAP, map)).toEqual({ value: map, restored: 1, cleared: 0 })
    // An empty array or empty map comes with only the key (proto3 JSON).
    expect(restoreValue(UNSENT_ARRAY, { arrayValue: {} }).restored).toBe(1)
    expect(restoreValue(UNSENT_MAP, { mapValue: {} }).restored).toBe(1)
    expect(restoreValue(UNSENT_ARRAY, text('x')).restored).toBe(0)
    // If the user's map really has that shape, the original is the same, and it does not count as replaced.
    expect(restoreValue(UNSENT_ARRAY, UNSENT_ARRAY)).toEqual({ value: UNSENT_ARRAY, restored: 0, cleared: 0 })
  })

  it('vector: only when it is a vector with the same number of dimensions', () => {
    expect(restoreValue(text('vector<3>'), vector(1, 2, 3))).toEqual({
      value: vector(1, 2, 3),
      restored: 1,
      cleared: 0,
    })
    expect(restoreValue(text('vector<3>'), vector(1, 2)).restored).toBe(0)
    expect(
      restoreValue(text('vector<0>'), {
        mapValue: { fields: { __type__: text('__vector__'), value: { arrayValue: {} } } },
      }).restored,
    ).toBe(1)
    expect(
      restoreValue(text('vector<3>'), { mapValue: { fields: { value: { arrayValue: { values: [{}, {}, {}] } } } } })
        .restored,
    ).toBe(0)
    // The same text at the top level is the user's string. There is nothing to subtract (a top-level string was not
    // counted as truncated).
    expect(restoreValue(text('vector<3>'), text('vector<3>'))).toEqual({
      value: text('vector<3>'),
      restored: 0,
      cleared: 0,
    })
    expect(restoreValue(text('vector<3>'), text('vector<3>'), { isNested: true }).cleared).toBe(1)
  })

  it('goes down into maps: keys missing from the original and places with another type stay as they are', () => {
    const cells: ValueObj = {
      mapValue: {
        fields: { long: cut('a'.repeat(500)), time: text('2026-01-02T03:04:05Z'), only: cut('b'.repeat(500)) },
      },
    }
    const original: ValueObj = {
      mapValue: {
        fields: { long: text('a'.repeat(600)), time: { timestampValue: '2026-01-02T03:04:05Z' }, extra: text('x') },
      },
    }

    expect(restoreValue(cells, original)).toEqual({
      value: {
        mapValue: {
          fields: { long: text('a'.repeat(600)), time: text('2026-01-02T03:04:05Z'), only: cut('b'.repeat(500)) },
        },
      },
      restored: 1,
      cleared: 0,
    })
  })

  it('compares arrays element by element only when their lengths are the same', () => {
    const cells: ValueObj = { arrayValue: { values: [cut('a'.repeat(500)), text('b')] } }

    expect(restoreValue(cells, { arrayValue: { values: [text('a'.repeat(600)), text('b')] } }).restored).toBe(1)
    expect(restoreValue(cells, { arrayValue: { values: [text('a'.repeat(600))] } })).toEqual({
      value: cells,
      restored: 0,
      cleared: 0,
    })
    expect(restoreValue(cells, text('x')).value).toBe(cells)
  })

  it('returns the very object it was given when no place was replaced', () => {
    const cells: ValueObj = {
      mapValue: { fields: { a: { arrayValue: { values: [text('x'), { integerValue: '1' }] } } } },
    }

    expect(restoreValue(cells, cells).value).toBe(cells)
    expect(restoreValue({ integerValue: '1' }, { integerValue: '2' }).restored).toBe(0)
    expect(restoreValue({ nullValue: null }, text('x')).restored).toBe(0)
  })

  it('does not read the prototype as a value when the original has no key called `__proto__`', () => {
    const cells: ValueObj = { mapValue: { fields: JSON.parse('{"__proto__": {"stringValue": "aaa..."}}') } }
    const restored = restoreValue(cells, { mapValue: { fields: {} } })

    expect(restored).toEqual({ value: cells, restored: 0, cleared: 0 })

    const withKey = restoreValue(cells, { mapValue: { fields: JSON.parse('{"__proto__": {"stringValue": "aaaa"}}') } })

    expect(withKey.restored).toBe(1)
    expect(Object.hasOwn(withKey.value.mapValue?.fields ?? {}, '__proto__')).toBe(true)
  })

  it('when the version is unknown, leaves unsent arrays and maps and vectors as they are, and replaces strings and blobs', () => {
    const options = { isVersionUnknown: true }

    expect(restoreValue(UNSENT_ARRAY, { arrayValue: { values: [text('a')] } }, options).restored).toBe(0)
    expect(restoreValue(text('vector<2>'), vector(1, 2), options).restored).toBe(0)
    expect(restoreValue(cut('a'.repeat(500)), text('a'.repeat(600)), options).restored).toBe(1)
    // This carries on inside maps too.
    expect(
      restoreValue(
        { mapValue: { fields: { a: UNSENT_ARRAY, s: cut('a'.repeat(500)) } } },
        { mapValue: { fields: { a: { arrayValue: {} }, s: text('a'.repeat(600)) } } },
        options,
      ),
    ).toMatchObject({ restored: 1, value: { mapValue: { fields: { a: UNSENT_ARRAY, s: text('a'.repeat(600)) } } } })
  })
})
