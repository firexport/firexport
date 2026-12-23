/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import YAML from 'yaml'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { saveFirestoreData } from '../entrypoints/app.content/firestore/saveData'
import { documentById, extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import type { ExportSurface } from '../entrypoints/app.content/firestore/useApp'
import { wireDocument } from './helpers/cache'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderEditorPage,
  renderFirestoreHook,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'
import type { StubLicense } from './helpers/firestoreApp'

// **This is a regression test.** Type-preserving JSON (2026-10-14, the setting `jsonTypes`). It is new behavior, so it
// is asserted as the correct behavior. Four decisions: (1) a row is the Document of the Firestore REST API as is, (2)
// on cache misses or partial documents the file is still made as complete as possible and the user is told, (3) it is
// separate from the JSON format dropdown (so it combines with JSON Lines, maps and YAML), (4) advanced only (first
// decided as free, changed the same day). On basic, as with the value formats, the file is the old JSON even when it is
// selected. Mongo results stay as they are. That is why the default plan of runExport below is advanced.
//
// The query builder's cache is filled by feeding a **capture of the real Listen channel**
// (test/fixtures/listen-channel/types.json, 44 documents, one per type) to saveFirestoreData. Whether a row in the file
// is the document as it was on the wire is checked against the text of the capture. The editor uses captures of the
// real executePipeline (test/fixtures/execute-pipeline/).
//
// **What this does not prove**: that this file comes out of the real console. The DOM and the download are fake.

const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const PROJECT = 'firexport-test'
const TYPES_PREFIX = `projects/${PROJECT}/databases/(default)/documents/types/`
const NATIVE_DB = `projects/${PROJECT}/databases/enerprise-mode`
const MONGO_DB = `projects/${PROJECT}/databases/enter-mongo`

const INCOMPLETE_TAIL =
  'Their paths are in the .txt file saved with it. Reload the page, run the query again, then export again.'

/** In happy-dom, import.meta.url is not a file path, so this reads relative to process.cwd(). */
function fixture(path: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/${path}`), 'utf8')
}

/** Feeds the chunks of the real Listen capture in exactly the shape the interceptor sends. */
function seedTypesCapture() {
  const { chunks } = JSON.parse(fixture('listen-channel/types.json')) as { chunks: string[] }

  for (const chunk of chunks) {
    saveFirestoreData({ firestoreStreamId: 's1', firestoreChunkedText: chunk }, null as any)
  }
}

/** The IDs of the documents in the capture, in the order the console table draws them (by name). */
function typesIds(): string[] {
  return Object.keys(documentById)
    .filter((name) => name.startsWith(TYPES_PREFIX))
    .map((name) => name.slice(TYPES_PREFIX.length))
    .sort()
}

/**
 * The console table for those IDs. The columns are the union of the fields of those documents (by name, as the console
 * draws them) and the value cells are left empty (the file comes from the cache, and an empty cell is not partial). If
 * a column were left out, the field would be read as turned off by the user in the column picker and would be removed
 * from the file too (columnSelection.ts).
 */
function renderTypesTable(ids: string[]) {
  const fields = new Set<string>()

  for (const id of ids) {
    for (const field of Object.keys(documentById[`${TYPES_PREFIX}${id}`]?.fields ?? {})) {
      fields.add(field)
    }
  }

  const headers = ['Document ID', ...[...fields].sort()]

  renderConsolePage({
    headers,
    rows: ids.map((id) => [id, ...headers.slice(1).map(() => '')]),
    totalLabel: `1 - ${ids.length} / ${ids.length}`,
  })
}

/** What the cache holds, as a REST Document: the row this file has to produce (including the key order). */
function expectedRestDocument(name: string) {
  const { fields, createTime, updateTime } = documentById[name] ?? { fields: {} }

  return { name, fields, ...(createTime ? { createTime } : {}), ...(updateTime ? { updateTime } : {}) }
}

async function runExport({
  license = LICENSE,
  format = 'json',
  surface,
  options = { jsonTypes: true },
}: {
  license?: StubLicense | null
  format?: 'csv' | 'json'
  surface?: ExportSurface
  options?: { [key: string]: unknown }
} = {}) {
  // INFO: Called several times in one case. If the listeners of stubBackground piled up, the first one added would
  // answer (and the plans would mix). So everything is reset, storage included, and seeded again.
  fakeBrowser.reset()
  await fakeBrowser.storage.local.set({ exportOptions: options })

  const trackCalls = stubBackground({ license })
  const downloads = captureDownloads()
  const alerts = vi.fn()
  vi.stubGlobal('alert', alerts)
  const hook = await renderFirestoreHook(surface)

  await act(async () => {
    await hook.current().onExport({ format })
  })
  await flushAsync()

  const { exportDiff } = hook.current()

  await hook.unmount()

  return { trackCalls, downloads, alerts, exportDiff, props: trackCalls[0]?.props }
}

async function textOf(download: { blob: Blob } | undefined): Promise<string> {
  if (!download) {
    throw new Error('no download')
  }

  return download.blob.text()
}

beforeEach(() => {
  resetDocumentById()
  resetPipelineRuns()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('query builder: a row is the cached document as is (REST Document)', () => {
  beforeEach(() => {
    setConsoleUrl({ project: PROJECT, query: '', scopeType: 'collection', scopeName: 'types' })
  })

  it('advanced JSON: all 44 documents have the name, fields and both times as on the wire, with the key order name, fields, createTime, updateTime', async () => {
    seedTypesCapture()
    const ids = typesIds()
    renderTypesTable(ids)

    expect(ids).toHaveLength(44)

    const { downloads, alerts, exportDiff, props } = await runExport()

    expect(downloads).toHaveLength(1)
    expect(downloads[0]?.filename).toMatch(/^firexport_\d+\.json$/)

    const text = await textOf(downloads[0])
    const parsed = JSON.parse(text) as Array<{ [key: string]: unknown }>

    expect(parsed).toEqual(ids.map((id) => expectedRestDocument(`${TYPES_PREFIX}${id}`)))
    expect(Object.keys(parsed[0] ?? {})).toEqual(['name', 'fields', 'createTime', 'updateTime'])

    // Exactly the text of the capture: integers beyond 2^53 are strings, and doubles, bytes, geopoints, timestamps and
    // references are told apart by their own keys.
    const byId = (id: string) => parsed.find((row) => row.name === `${TYPES_PREFIX}${id}`)

    expect(byId('t17_int_beyond_maxsafe')).toEqual({
      name: `${TYPES_PREFIX}t17_int_beyond_maxsafe`,
      fields: { v: { integerValue: '9007199254740993' } },
      createTime: '2026-08-24T04:31:15.068852Z',
      updateTime: '2026-08-24T04:31:15.068852Z',
    })
    expect(byId('t13_int_small')?.fields).toEqual({ v: { integerValue: expect.any(String) } })
    expect(byId('t21_double')?.fields).toEqual({ v: { doubleValue: 3.14 } })
    expect(byId('t33_bytes')?.fields).toEqual({ v: { bytesValue: 'ZmlyZXhwb3J0' } })
    expect(byId('t31_geopoint_int')?.fields).toEqual({ v: { geoPointValue: { latitude: 37, longitude: 127 } } })
    expect(byId('t28_timestamp')?.fields).toEqual({ v: { timestampValue: '2026-08-24T04:16:09.012207Z' } })
    expect(byId('t32_reference')?.fields).toEqual({ v: { referenceValue: `${TYPES_PREFIX}t01_string_short` } })
    // Fields are in name order (inside maps too): the real Listen channel sent the same document in a different order
    // each time it was opened.
    const wide = byId('t45_wide_all')?.fields as { [key: string]: { mapValue?: { fields?: object } } }

    expect(Object.keys(wide)).toEqual(Object.keys(wide).sort())
    expect(Object.keys(wide).length).toBeGreaterThan(5)
    // Keys that proto3 omitted are not made up: an empty array and an empty map stay as on the wire.
    expect(byId('t34_array_empty')?.fields).toEqual({ v: { arrayValue: {} } })
    expect(byId('t40_map_empty')?.fields).toEqual({ v: { mapValue: {} } })

    // Everything was included, so there is neither an alert nor a list file.
    expect(alerts).not.toHaveBeenCalled()
    expect(exportDiff).toBeNull()
    expect(props).toMatchObject({
      plan: 'advanced',
      format: 'json',
      success: true,
      json_layout: 'array',
      json_types: true,
      document_path: false,
      document_times: false,
      timestamp_format: null,
      reference_format: null,
      count_table: 44,
      count_noCache: 0,
      count_partial: 0,
      integrity: 'ok',
    })
  })

  it('basic is the old JSON even when it is on: the same bytes as when it is off, and json_types is false (same as the value formats)', async () => {
    seedTypesCapture()
    renderTypesTable(typesIds())

    const off = await runExport({ license: null, options: {} })
    const on = await runExport({ license: null })

    expect(on.downloads).toHaveLength(1)
    expect(on.downloads[0]?.filename).toMatch(/^firexport_\d+\.json$/)
    expect(await textOf(on.downloads[0])).toBe(await textOf(off.downloads[0]))
    expect(on.alerts).not.toHaveBeenCalled()
    expect(on.props).toMatchObject({ plan: 'basic', success: true, json_types: false, json_layout: 'array' })
  })

  it('the path column, time columns and value formats are not applied to this file even when they are on: the document already holds name, the wire text and both times', async () => {
    seedTypesCapture()
    renderTypesTable(typesIds())

    const plain = await runExport()
    const withEverything = await runExport({
      options: {
        jsonTypes: true,
        documentPath: true,
        documentTimes: true,
        timestampFormat: 'unixMillis',
        referenceFormat: 'path',
      },
    })

    expect(await textOf(withEverything.downloads[0])).toBe(await textOf(plain.downloads[0]))
    expect(withEverything.props).toMatchObject({
      json_types: true,
      document_path: false,
      document_times: false,
      timestamp_format: null,
      reference_format: null,
    })
  })

  it('combines with the three JSON formats: one document per line for JSON Lines, the same keys as a map exported without types, the same values in YAML', async () => {
    seedTypesCapture()
    const ids = typesIds()
    renderTypesTable(ids)

    const expected = ids.map((id) => expectedRestDocument(`${TYPES_PREFIX}${id}`))

    const lines = await runExport({ options: { jsonTypes: true, jsonLayout: 'lines' } })
    const linesText = await textOf(lines.downloads[0])

    expect(lines.downloads[0]?.filename).toMatch(/\.jsonl$/)
    expect(linesText.endsWith('\n')).toBe(true)
    expect(
      linesText
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual(expected)
    expect(lines.props).toMatchObject({ json_layout: 'lines', json_types: true })

    const map = await runExport({ options: { jsonTypes: true, jsonLayout: 'map' } })
    const parsedMap = JSON.parse(await textOf(map.downloads[0])) as { [key: string]: unknown }

    // For a collection the key is the bare ID, the same as in a map without types (key column `Document ID`).
    expect(Object.keys(parsedMap)).toEqual(ids)
    expect(parsedMap.t21_double).toEqual(expectedRestDocument(`${TYPES_PREFIX}t21_double`))

    const yaml = await runExport({ options: { jsonTypes: true, jsonLayout: 'yaml' } })

    expect(yaml.downloads[0]?.filename).toMatch(/\.yaml$/)
    expect(YAML.parse(await textOf(yaml.downloads[0]), { intAsBigInt: false })).toEqual(expected)
  })

  it('does nothing to CSV: on and off give the same bytes and json_types is false', async () => {
    seedTypesCapture()
    renderTypesTable(typesIds())

    const off = await runExport({ format: 'csv', options: {} })
    const on = await runExport({ format: 'csv', options: { jsonTypes: true } })

    expect(await textOf(on.downloads[0])).toBe(await textOf(off.downloads[0]))
    expect(on.props).toMatchObject({ format: 'csv', json_types: false, json_layout: null })
  })

  it('JSON with the setting off is unchanged: json_types: false', async () => {
    seedTypesCapture()
    renderTypesTable(typesIds())

    const { downloads, props } = await runExport({ options: {} })
    const parsed = JSON.parse(await textOf(downloads[0])) as Array<{ [key: string]: unknown }>

    // The old shape, the rows of the console table overwritten with the cached values: `Document ID` comes first and
    // there are no REST keys.
    expect(Object.keys(parsed[0] ?? {})[0]).toBe('Document ID')
    expect(parsed.find((row) => row['Document ID'] === 't21_double')?.v).toBe(3.14)
    expect(parsed.some((row) => Object.hasOwn(row, 'fields') || Object.hasOwn(row, 'name'))).toBe(false)
    expect(props).toMatchObject({ json_types: false, timestamp_format: 'iso' })
  })

  describe('when not everything can be included: the file is made as complete as possible and the user is told', () => {
    it('a row missing from the cache is left out of the file, its path is in the list file and the number is in the alert', async () => {
      seedTypesCapture()
      renderTypesTable(['t01_string_short', 'x_not_cached', 't21_double'])

      const { downloads, alerts, props } = await runExport()

      expect(downloads).toHaveLength(2)

      const parsed = JSON.parse(await textOf(downloads[0])) as Array<{ name: string }>

      expect(parsed.map((row) => row.name)).toEqual([`${TYPES_PREFIX}t01_string_short`, `${TYPES_PREFIX}t21_double`])

      expect(downloads[1]?.filename).toMatch(/^firexport_error_\d+\.txt$/)

      const errorText = await textOf(downloads[1])

      expect(errorText).toContain('These documents are NOT in the JSON file.')
      expect(errorText).toContain('/types/x_not_cached')
      expect(errorText).not.toContain('may be missing from the file')

      expect(alerts).toHaveBeenCalledTimes(1)
      expect(alerts).toHaveBeenCalledWith(
        '1 of 3 documents aren’t in this JSON file: this tab never received their Firestore data, so their types are ' +
          `unknown. ${INCOMPLETE_TAIL}`,
      )
      // The number of documents in the file is count_table − count_noCache.
      expect(props).toMatchObject({ success: true, json_types: true, count_table: 3, count_noCache: 1 })
    })

    it('when a field drawn on screen is missing from the cached document (partial), the document goes out as the cache holds it, and the list file and the alert say so', async () => {
      extendDocumentById({
        'projects/firexport-test/databases/(default)/documents/types/a': wireDocument({ v: { integerValue: '1' } }),
      })
      renderConsolePage({
        headers: ['Document ID', 'v', 'gone'],
        rows: [['a', '1', 'shown on screen']],
        totalLabel: '1 - 1 / 1',
      })

      const { downloads, alerts, props } = await runExport()

      expect(JSON.parse(await textOf(downloads[0]))).toEqual([
        { name: `${TYPES_PREFIX}a`, fields: { v: { integerValue: '1' } } },
      ])

      const errorText = await textOf(downloads[1])

      expect(errorText).not.toContain('NOT in the JSON file')
      expect(errorText).toContain('may be missing from the file')
      expect(errorText).toContain('/types/a')
      expect(alerts).toHaveBeenCalledWith(`1 documents may be missing fields the console showed. ${INCOMPLETE_TAIL}`)
      expect(props).toMatchObject({ success: true, count_partial: 1, integrity: 'cache_partial' })
    })

    it('without a single cached document no empty file is given: an alert and no_cache', async () => {
      renderTypesTable(['t01_string_short', 't21_double'])

      const { downloads, alerts, trackCalls } = await runExport()

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledWith(
        'No JSON file was saved: this tab never received the Firestore data of these documents. Reload the page, run ' +
          'the query again, then export again.',
      )
      expect(trackCalls).toHaveLength(1)
      expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'no_cache', json_types: true })
    })
  })

  it('the map key for a collection group is the path with a leading slash that the console draws in the Document ID cell', async () => {
    setConsoleUrl({ project: PROJECT, query: '', scopeType: 'collection_group', scopeName: 'orders' })
    extendDocumentById({
      'projects/firexport-test/databases/(default)/documents/users/u1/orders/o1': wireDocument({
        n: { integerValue: '1' },
      }),
      'projects/firexport-test/databases/(default)/documents/users/u2/orders/o1': wireDocument({
        n: { integerValue: '2' },
      }),
    })
    renderConsolePage({
      headers: ['Document ID', 'n'],
      rows: [
        ['/users/u1/orders/o1', '1'],
        ['/users/u2/orders/o1', '2'],
      ],
      totalLabel: '1 - 2 / 2',
    })

    const { downloads } = await runExport({ options: { jsonTypes: true, jsonLayout: 'map' } })

    expect(Object.keys(JSON.parse(await textOf(downloads[0])))).toEqual(['/users/u1/orders/o1', '/users/u2/orders/o1'])
  })

  // regression (2026-10-22). A COUNT result is a number, not a document, so there is nothing to hold as a REST
  // Document. That row used to drop out as a cache miss, leaving 0 documents, and the export ended with the alert 'this
  // tab did not receive the data, run it again' (no_cache). Running it again led to the same dead end.
  it('a COUNT aggregation result is the old JSON even when it is on: the row as the console drew it, json_types false and integrity aggregate', async () => {
    setConsoleUrl({ project: PROJECT, query: '1|COU', scopeType: 'collection', scopeName: 'types' })
    seedTypesCapture()
    renderConsolePage({ headers: ['Count'], rows: [['44']], totalLabel: '1 - 1 / 1' })

    const { downloads, alerts, props } = await runExport()

    expect(downloads).toHaveLength(1)
    expect(JSON.parse(await textOf(downloads[0]))).toEqual([{ Count: 44 }])
    expect(alerts).not.toHaveBeenCalled()
    expect(props).toMatchObject({ success: true, json_types: false, integrity: 'aggregate', count_noCache: 0 })
  })
})

describe('Enterprise editor: a result is the REST Document as is', () => {
  function seedNativeTypes() {
    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: NATIVE_DB,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: fixture('execute-pipeline/native-fx-types.request.json'),
        firestorePipelineText: fixture('execute-pipeline/native-fx-types.response.json'),
      },
      {} as any,
    )
  }

  /** The results of the response as they are: the rows this file has to produce. */
  function wireResults(name: string) {
    const chunks = JSON.parse(fixture(`execute-pipeline/${name}.response.json`)) as Array<{ results?: unknown[] }>

    return chunks.flatMap((chunk) => chunk.results ?? [])
  }

  beforeEach(() => {
    setConsoleUrl({
      project: PROJECT,
      database: 'enerprise-mode',
      dataPath: '/~2Ffx_types',
      view: 'editor-view',
      query: null,
    })
  })

  it('advanced Native JSON: the 23 results are exactly the text of the response', async () => {
    seedNativeTypes()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, alerts, props } = await runExport({ surface: 'pipeline' })

    expect(JSON.parse(await textOf(downloads[0]))).toEqual(wireResults('native-fx-types'))
    expect(alerts).not.toHaveBeenCalled()
    expect(props).toMatchObject({
      screen: 'firestore_editor',
      plan: 'advanced',
      json_types: true,
      document_path: false,
      document_times: false,
      timestamp_format: null,
      count_table: 23,
      integrity: 'ok',
    })
  })

  it('basic scrapes the table as before even when it is on: the same bytes as when it is off, and json_types is false', async () => {
    seedNativeTypes()
    renderEditorPage({ fields: ['v'], rows: [['"/fx_types/a"', '1']], totalLabel: '1~1/1' })

    const off = await runExport({ license: null, surface: 'pipeline', options: {} })
    const on = await runExport({ license: null, surface: 'pipeline' })

    expect(on.downloads).toHaveLength(1)
    expect(await textOf(on.downloads[0])).toBe(await textOf(off.downloads[0]))
    expect(JSON.parse(await textOf(on.downloads[0]))).toEqual([{ 'Document ID': '/fx_types/a', v: 1 }])
    expect(on.props).toMatchObject({ plan: 'basic', success: true, json_types: false })
  })

  it('an aggregation result (no name or times) has fields only, and a map stops because there is no key (as a map without types does)', async () => {
    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: NATIVE_DB,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: fixture('execute-pipeline/native-aggregate.request.json'),
        firestorePipelineText: fixture('execute-pipeline/native-aggregate.response.json'),
      },
      {} as any,
    )
    renderEditorPage({ identity: null, fields: ['active', 'n', 'total'], rows: [], totalLabel: '1~2/2' })

    const array = await runExport({ surface: 'pipeline' })
    const rows = JSON.parse(await textOf(array.downloads[0])) as Array<{ [key: string]: unknown }>

    expect(rows).toEqual(wireResults('native-aggregate'))
    expect(rows.map((row) => Object.keys(row))).toEqual([['fields'], ['fields']])

    const map = await runExport({
      surface: 'pipeline',
      options: { jsonTypes: true, jsonLayout: 'map' },
    })

    expect(map.downloads).toHaveLength(0)
    expect(map.props).toMatchObject({ success: false, failure_reason: 'map_key_missing' })
  })

  it('not applied to MongoDB compatible results: on and off give the same bytes (Extended JSON) and json_types is false', async () => {
    saveFirestorePipelineRun(
      {
        firestorePipelineDatabase: MONGO_DB,
        firestorePipelineStatus: 200,
        firestorePipelineRequest: fixture('execute-pipeline/mongo-fx-bson.request.json'),
        firestorePipelineText: fixture('execute-pipeline/mongo-fx-bson.response.json'),
      },
      {} as any,
    )
    setConsoleUrl({ project: PROJECT, database: 'enter-mongo', dataPath: '/~2Ffx_bson', query: null })
    renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })

    const off = await runExport({ surface: 'pipeline', options: {} })
    const on = await runExport({ surface: 'pipeline' })

    expect(await textOf(on.downloads[0])).toBe(await textOf(off.downloads[0]))
    expect(on.props).toMatchObject({ screen: 'firestore_mongo', json_types: false })
  })
})
