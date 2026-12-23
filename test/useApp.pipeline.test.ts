/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import YAML from 'yaml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { cachedDocuments } from './helpers/cache'
import { parseJsonExact } from '../entrypoints/app.content/firestore/value'
import type { ExportSurface } from '../entrypoints/app.content/firestore/useApp'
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
import { resetPageTranslation, translatePage } from './helpers/pageTranslation'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// **This is a regression test.** It covers the query editor export of the Enterprise edition (2026-09-24): it asserts
// at hook level exportPipelineResult, which onExport of useFirestoreApp('pipeline') calls. The behavior is new, so it
// pins the correct behavior, not the current one. Until 2026-10-09 one cell was an exception: the known bug of reading
// int64 with parseInt was deliberately inherited by this path too, and that cell was pinned to its value of the time.
// Now an int64 over 2^53 keeps its original digits here as well (see the header comments of value.ts and mongo.ts).
//
// The basis is what was measured on 2026-09-24 (`firexport-test`, Native `enerprise-mode` and Mongo-compatible
// `enter-mongo`, Chrome 153, Korean console):
//
// - On a run, the console calls `documents:executePipeline` once by XHR, and the response (a JSON array of partial
//   responses) holds the whole result with types. The table splits it into pages of 50 rows by itself. **If the
//   response is split into chunks, the table draws only the last chunk** (the 120 results of `fx_paging` came as 112 +
//   8 and the table showed `1~8/8`).
// - For a failed run (400) the console empties the table (`0~0/0`).
// - The editor URL has no query, scopeType or scopeName (Native `?view=editor-view`; Mongo has no view, or an old one
//   is left over).
//
// The captures are fed to saveFirestorePipelineRun exactly in the shape the interceptor sends (four keys such as
// `firestorePipelineDatabase`). The raw responses and requests are real fixtures (test/fixtures/execute-pipeline/).
// Some cases **pick** from those results and wrap them in a new array, and say so where they do. The editor table is
// drawn by renderEditorPage (helpers/firestoreApp.tsx) as a reduced version of the measured DOM. It is a single page,
// so no fake timers are used.
//
// **What this does not prove**: whether in the real console the capture is from the same run as the table, and whether
// the editor table is really drawn in this shape. The DOM and the save dialog are fake. No tool in this repository
// verifies the behavior in the real console.

// Written as a literal, it would be invisible in the source. It is kept as an escape, as in util.ts.
const BOM = '\ufeff'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }

const PROJECT = 'firexport-test'
/**
 * The two databases the fixtures were captured from (wire names). The typo in the Native name ('enerprise') is as it
 * really is.
 */
const NATIVE_DB = `projects/${PROJECT}/databases/enerprise-mode`
const MONGO_DB = `projects/${PROJECT}/databases/enter-mongo`

const RERUN_ALERT = 'Run the query again, then export. Firexport exports the results of the last run in this tab.'

/** The Native editor URL (measured shape). The console writes the path separators as `~2F`. */
function setNativeEditorUrl(dataPath = '/~2Ffx_types') {
  setConsoleUrl({ project: PROJECT, database: 'enerprise-mode', dataPath, view: 'editor-view', query: null })
}

/** The Mongo editor URL: it has no view parameter (measured). */
function setMongoUrl() {
  setConsoleUrl({ project: PROJECT, database: 'enter-mongo', dataPath: '/~2Ffx_bson', query: null })
}

/**
 * In happy-dom import.meta.url is not a file path, so the file is read relative to process.cwd(). The interceptor also
 * carries raw text, so it is returned as is, without parsing.
 */
function fixtureText(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/execute-pipeline/${name}.json`), 'utf8')
}

type WireResult = { name?: string; fields?: { [key: string]: any }; createTime?: string; updateTime?: string }
type WireChunk = { results?: WireResult[]; executionTime?: string; explainStats?: unknown }

function fixtureChunks(name: string): WireChunk[] {
  return JSON.parse(fixtureText(`${name}.response`)) as WireChunk[]
}

/**
 * Feeds exactly the message that postPipelineRun of the interceptor sends. If it is not a 2xx, it comes without the raw
 * response (null), as the XHR branch sends it (firestore.interceptor.ts).
 */
function seedRun({
  database,
  request,
  response,
  status = 200,
}: {
  database: string
  request: string | null
  response: string | null
  status?: number
}) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: status,
      firestorePipelineRequest: request,
      firestorePipelineText: status >= 200 && status < 300 ? response : null,
    },
    {} as any,
  )
}

/** Feeds one real capture (request and response) as is. */
function seedFixture(name: string, database: string) {
  seedRun({ database, request: fixtureText(`${name}.request`), response: fixtureText(`${name}.response`) })
}

/**
 * **Picks** just a few documents from the real `fx_types` response and wraps them again as a one-chunk response. The
 * order is that of the original response. Each result is as it really is; only the outer array is new.
 */
function pickedFxTypesResponse(ids: string[]): string {
  const [chunk] = fixtureChunks('native-fx-types')
  const results = (chunk?.results ?? []).filter((result) => ids.some((id) => result.name?.endsWith(`/fx_types/${id}`)))

  return JSON.stringify([{ results, executionTime: chunk?.executionTime }])
}

/**
 * A response over the 10,000-row threshold (STREAM_ROW_THRESHOLD in useApp.tsx). There is no real capture of that size,
 * so the first result of `fx_paging` is used as a template and multiplied with only the name and fields changed. The
 * shape (name, fields, createTime) is that of the real result.
 *
 * Since 2026-11-28, whether to stream is decided by a weight estimated from the rows of the editor table
 * (shouldStreamToFile), and the 10,000-row threshold is used **only when no sample can be read**. The table drawn with
 * this response (`rows: []`) has no rows, so it takes that threshold. Deciding by weight is covered below by 'whether
 * to stream is estimated from the rows of the editor table'.
 */
function bulkResponse(count: number): string {
  const [chunk] = fixtureChunks('native-fx-paging-two-chunks')
  const template = chunk?.results?.[0]

  const results = Array.from({ length: count }, (_, i) => ({
    ...template,
    name: `${NATIVE_DB}/documents/fx_bulk/d${String(i).padStart(5, '0')}`,
    fields: { n: { integerValue: String(i) }, label: { stringValue: `row ${i}` } },
  }))

  return JSON.stringify([{ results, executionTime: chunk?.executionTime }])
}

// happy-dom (20.x) does not implement window.alert, so it is planted with stubGlobal and restored in afterEach.
function spyAlert() {
  const spy = vi.fn()
  vi.stubGlobal('alert', spy)
  return spy
}

/**
 * A fake save dialog. The same as the one in test/useApp.stream.test.ts: it records the written text and the order of
 * close/abort.
 */
function stubFilePicker() {
  const chunks: string[] = []
  const calls: string[] = []

  const showSaveFilePicker = vi.fn(async (_options: { suggestedName: string }) => ({
    createWritable: async () => ({
      write: async (chunk: string) => {
        chunks.push(chunk)
      },
      close: async () => {
        calls.push('close')
      },
      abort: async () => {
        calls.push('abort')
      },
    }),
  }))

  vi.stubGlobal('showSaveFilePicker', showSaveFilePicker)

  return { showSaveFilePicker, calls, text: () => chunks.join('') }
}

function onlyDownload(downloads: Array<{ filename: string; blob: Blob }>) {
  expect(downloads).toHaveLength(1)

  const [download] = downloads

  if (!download) {
    throw new Error('no download')
  }

  return download
}

/**
 * stub → options → mount the hook → onExport once → flush track. The test sets up the URL, table and capture before
 * calling this. If `surface` is null, nothing is passed to the hook (the query builder: the default path).
 */
async function runExport({
  license = null,
  format = 'csv',
  surface = 'pipeline',
  options,
}: {
  license?: StubLicense | null
  format?: 'csv' | 'json'
  surface?: ExportSurface | null
  options?: {
    flattenCsv?: boolean
    csvDelimiter?: string
    documentPath?: boolean
    documentTimes?: boolean
    jsonLayout?: 'array' | 'map' | 'lines' | 'yaml'
    timestampFormat?: string
    referenceFormat?: string
  }
} = {}) {
  if (options) {
    await fakeBrowser.storage.local.set({ exportOptions: options })
  }

  const trackCalls = stubBackground({ license })
  const downloads = captureDownloads()
  const alerts = spyAlert()
  const hook = await renderFirestoreHook(surface ?? undefined)

  await act(async () => {
    await hook.current().onExport({ format })
  })
  await flushAsync()

  // The summary passed to the card (ExportNotice) and the state while running. Read before unmounting.
  const { exportDiff, progress, isExporting } = hook.current()

  await hook.unmount()

  return { trackCalls, downloads, alerts, exportDiff, progress, isExporting }
}

/**
 * What this path always carries in the export event. What differs per result (success, count_*, …) is added by the
 * case.
 */
function baseProps({
  plan,
  screen,
  format = 'csv',
  documentPath = false,
}: {
  plan: 'basic' | 'advanced'
  screen: 'firestore_editor' | 'firestore_mongo'
  format?: 'csv' | 'json'
  documentPath?: boolean
}) {
  return {
    plan,
    screen,
    format,
    licensed: plan === 'advanced',
    license_id: plan === 'advanced' ? LICENSE.licenseKeyId : null,
    isTrial: false,
    ...LANG,
    stream: false,
    csv_flatten: false,
    json_layout: format === 'json' ? 'array' : null,
    csv_delimiter: format === 'csv' ? 'comma' : null,
    document_path: documentPath,
    document_times: false,
    // INFO: value formats, only the ones applied. For Mongo results and basic both are null.
    ...(plan === 'advanced' && screen === 'firestore_editor'
      ? {
          timestamp_format: 'iso',
          reference_format: 'name',
        }
      : { timestamp_format: null, reference_format: null }),
    json_types: false,
    duration: expect.any(Number),
  }
}

/**
 * The query builder keys that an editor URL does not have, and the counters that this path does not have because it has
 * no cache. They must not be carried, not even as 0 or a default.
 */
const ABSENT_KEYS = ['query', 'scopeType', 'scopeName', 'count_noCache', 'count_partial', 'count_absentField']
const ADVANCED_DIFF_KEYS = ['advanced_diff_cells', 'advanced_diff_rows', 'advanced_diff_columns', 'advanced_diff_kinds']

function expectNoKeys(props: { [key: string]: unknown } | undefined, keys: string[]) {
  for (const key of keys) {
    expect(Object.hasOwn(props ?? {}, key), key).toBe(false)
  }
}

// The advanced CSV of the 23 results of `fx_types`, in response order. The columns are 'Document ID' and then the
// fields in name order, and a column the result does not have is an empty cell (withAllColumns in pipelineEntity.ts).
// Only 't23_all_in_one' has several fields; all the others have just 'v'.
const FX_TYPES_HEADER =
  '"Document ID","f_array","f_bool","f_bytes","f_double","f_geo","f_int","f_map","f_null","f_ref","f_string","f_ts","v"'

/**
 * The row of a result that has only 'v'. The 11 field columns before it are empty cells. `cell` is exactly as written
 * in the CSV (quotes and escapes included).
 */
const vRow = (id: string, cell: string) => `"/fx_types/${id}",${'"",'.repeat(11)}${cell}`

const FX_TYPES_ROWS = [
  // Both coordinates of the geopoint are 0, so it came as `{}` on the wire: the JSON is an object filled in with 0.
  '"/fx_types/t23_all_in_one","[1,2]","false","AAEC","1.5","{""latitude"":0,""longitude"":0}","1","{""k"":""v""}","null",' +
    `"${NATIVE_DB}/documents/fx_basic/b2","all","2026-01-02T03:04:05Z",""`,
  // An int64 over 2^53 keeps its original digits (before 2026-10-09 it was 9007199254740992, as a known bug).
  vRow('t07_int_big', '"9007199254740993"'),
  vRow('t21_map_empty', '"{}"'),
  vRow('t13_timestamp', '"2026-08-24T04:16:09Z"'),
  vRow('t16_bytes', '"ZmlyZXhwb3J0"'),
  // The keys inside a map keep the wire order (only the top-level fields are sorted by name).
  vRow('t19_array_of_maps', '"[{""n"":[1,2],""k"":""nested""}]"'),
  vRow('t01_string', '"보통 문자열"'),
  vRow('t10_bool_true', '"true"'),
  // A real empty string field. In CSV it has the same form as the empty cell of a missing field (in JSON it differs;
  // see the JSON case below).
  vRow('t02_string_empty', '""'),
  vRow('t22_map_deep', '"{""a"":{""b"":{""c"":""deep""}}}"'),
  vRow('t20_map', '"{""b"":2,""a"":""x""}"'),
  vRow('t11_bool_false', '"false"'),
  vRow('t15_reference', `"${NATIVE_DB}/documents/fx_basic/b1"`),
  vRow('t04_int', '"42"'),
  vRow('t17_array_flat', '"[""a"",1,true]"'),
  vRow('t12_null', '"null"'),
  vRow('t08_double', '"3.14159"'),
  vRow('t03_string_long', `"${'가'.repeat(300)}"`),
  vRow('t05_int_zero', '"0"'),
  vRow('t14_geopoint', '"{""latitude"":37.5665,""longitude"":126.978}"'),
  vRow('t09_double_zero', '"0"'),
  vRow('t18_array_empty', '"[]"'),
  vRow('t06_int_negative', '"-7"'),
]

const vDoc = (id: string, v: unknown) => ({ 'Document ID': `/fx_types/${id}`, v })

/** The advanced JSON of the same 23 results. It is not filled: a field the result does not have has no key at all. */
const FX_TYPES_JSON = [
  {
    'Document ID': '/fx_types/t23_all_in_one',
    f_array: [1, 2],
    f_bool: false,
    f_bytes: 'AAEC',
    f_double: 1.5,
    f_geo: { latitude: 0, longitude: 0 },
    f_int: 1,
    f_map: { k: 'v' },
    f_null: null,
    f_ref: `${NATIVE_DB}/documents/fx_basic/b2`,
    f_string: 'all',
    f_ts: '2026-01-02T03:04:05Z',
  },
  // The same as the same cell of the CSV above. The file is read back with parseJsonExact, which treats an integer over
  // 2^53 as equal to an object holding just the text.
  vDoc('t07_int_big', { rawJSON: '9007199254740993' }),
  vDoc('t21_map_empty', {}),
  vDoc('t13_timestamp', '2026-08-24T04:16:09Z'),
  vDoc('t16_bytes', 'ZmlyZXhwb3J0'),
  vDoc('t19_array_of_maps', [{ n: [1, 2], k: 'nested' }]),
  vDoc('t01_string', '보통 문자열'),
  vDoc('t10_bool_true', true),
  vDoc('t02_string_empty', ''),
  vDoc('t22_map_deep', { a: { b: { c: 'deep' } } }),
  vDoc('t20_map', { b: 2, a: 'x' }),
  vDoc('t11_bool_false', false),
  vDoc('t15_reference', `${NATIVE_DB}/documents/fx_basic/b1`),
  vDoc('t04_int', 42),
  vDoc('t17_array_flat', ['a', 1, true]),
  vDoc('t12_null', null),
  // Not π but the value the seed planted. Written as a number literal, Biome (noApproximativeNumericConstant) says to
  // replace it with Math.PI.
  vDoc('t08_double', Number('3.14159')),
  vDoc('t03_string_long', '가'.repeat(300)),
  vDoc('t05_int_zero', 0),
  vDoc('t14_geopoint', { latitude: 37.5665, longitude: 126.978 }),
  vDoc('t09_double_zero', 0),
  vDoc('t18_array_empty', []),
  vDoc('t06_int_negative', -7),
]

/** Rows of another collection to draw in the editor table, used to make a screen unrelated to the capture. */
function otherRows(count: number) {
  return Array.from({ length: count }, (_, i) => [`"/fx_basic/b${i + 1}"`, `"item ${i + 1}"`])
}

beforeEach(() => {
  resetPipelineRuns()
  resetDocumentById()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetPipelineRuns()
  resetDocumentById()
})

// advanced does not read the cells of the table; it looks only at the number in the label (is the screen from that
// run). So a screen that matches the capture leaves the table empty and only gets the label right. What text the editor
// draws for complex types has not been measured, and it is not made up here.
describe('advanced: exports the whole response of the last run', () => {
  it('fx_types CSV with 23 results: fields in name order after Document ID, empty cells for missing columns, and wire values (ISO times, full reference paths, coordinate objects)', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, alerts, trackCalls, exportDiff, progress, isExporting } = await runExport({ license: LICENSE })

    const csv = onlyDownload(downloads)
    expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
    await expect(csv.blob.text()).resolves.toBe(`${BOM}${[FX_TYPES_HEADER, ...FX_TYPES_ROWS].join('\n')}`)

    expect(alerts).not.toHaveBeenCalled()
    // An advanced file already has those values, so there is no card. When it is done, the progress and the overlay
    // close too.
    expect(exportDiff).toBeNull()
    expect(progress).toBeNull()
    expect(isExporting).toBe(false)

    // The whole payload. It has no query, scopeType or scopeName of the query builder, none of the three cache
    // verdicts, and no advanced_diff_*.
    expect(trackCalls).toEqual([
      {
        event: 'export',
        props: {
          ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
          success: true,
          count_table: 23,
          count_expected: 23,
          count_missing: 0,
          count_cache: 23,
          integrity: 'ok',
        },
        accountEmail: null,
      },
    ])
    expectNoKeys(trackCalls[0]?.props, [...ABSENT_KEYS, ...ADVANCED_DIFF_KEYS])
  })

  it('fx_types JSON with 23 results: not filled, so a field missing from the result has no key and a real empty string stays', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    // Even if the Listen cache of the same database has other values, the editor export does not read them: the capture
    // is the file.
    extendDocumentById(
      cachedDocuments({ [`${NATIVE_DB}/documents/fx_types/t13_timestamp`]: { v: 'from-listen-cache' } }),
    )
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport({ license: LICENSE, format: 'json' })

    const json = onlyDownload(downloads)
    expect(json.filename).toMatch(/^firexport_\d+\.json$/)

    const text = await json.blob.text()
    // No BOM is added to JSON (see the comment of exportToCsv in util.ts).
    expect(text.startsWith('[')).toBe(true)

    const parsed = parseJsonExact(text) as Array<{ [key: string]: unknown }>

    expect(parsed).toEqual(FX_TYPES_JSON)
    expect(text).toContain('"v": 9007199254740993')
    // toEqual does not look at the key order. The keys in the file are Document ID and then name order.
    expect(Object.keys(parsed[0] ?? {})).toEqual([
      'Document ID',
      'f_array',
      'f_bool',
      'f_bytes',
      'f_double',
      'f_geo',
      'f_int',
      'f_map',
      'f_null',
      'f_ref',
      'f_string',
      'f_ts',
    ])
    for (const entity of parsed.slice(1)) {
      expect(Object.keys(entity)).toEqual(['Document ID', 'v'])
    }

    expect(trackCalls[0]?.props).toMatchObject({ success: true, format: 'json', count_table: 23, integrity: 'ok' })
  })

  it('when the response is in two chunks (112 + 8), the file has all 120 even though the table draws only the last chunk (1~8/8): integrity ok', async () => {
    // Exactly as measured: the 120 results of fx_paging came as 112 + 8 and the console table showed `1~8/8`. The label
    // matches the count of the last chunk, so this screen belongs to that run.
    seedFixture('native-fx-paging-two-chunks', NATIVE_DB)
    setNativeEditorUrl('/~2Ffx_paging')
    renderEditorPage({ fields: ['label', 'n', 'page'], rows: [], totalLabel: '1~8/8' })

    const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

    const lines = (await onlyDownload(downloads).blob.text()).split('\n')
    expect(lines[0]).toBe(`${BOM}"Document ID","label","n","page"`)
    expect(lines).toHaveLength(121)
    // In response order: from the first result of the first chunk to the last result of the last chunk.
    expect(lines[1]).toBe('"/fx_paging/p056","row 56","56","1"')
    expect(lines[120]).toBe('"/fx_paging/p115","row 115","115","2"')
    expect(new Set(lines.slice(1).map((line) => line.split(',')[0])).size).toBe(120)

    // More was exported than the label says (8). Only a shortfall is counted, so there is no warning and count_missing
    // is 0, not negative.
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls).toEqual([
      {
        event: 'export',
        props: {
          ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
          success: true,
          count_table: 120,
          count_expected: 8,
          count_missing: 0,
          count_cache: 120,
          integrity: 'ok',
        },
        accountEmail: null,
      },
    ])
  })

  it('aggregation results (without a name) go out with only the fields in name order, without an identifying column', async () => {
    seedFixture('native-aggregate', NATIVE_DB)
    setNativeEditorUrl('/~2Ffx_basic')
    renderEditorPage({ identity: null, fields: ['active', 'n', 'total'], rows: [], totalLabel: '1~2/2' })

    const { downloads, trackCalls } = await runExport({ license: LICENSE })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
      `${BOM}"active","n","total"\n"true","3","36"\n"false","3","27"`,
    )
    expect(trackCalls[0]?.props).toMatchObject({
      screen: 'firestore_editor',
      count_table: 2,
      count_expected: 2,
      count_cache: 2,
      integrity: 'ok',
    })
  })

  describe('MongoDB-compatible mode', () => {
    it('JSON is Extended JSON: _id is {$oid}, each BSON type has its $ form, and screen is firestore_mongo', async () => {
      seedFixture('mongo-fx-bson', MONGO_DB)
      setMongoUrl()
      renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })

      const { downloads, trackCalls } = await runExport({ license: LICENSE, format: 'json' })

      const parsed = parseJsonExact(await onlyDownload(downloads).blob.text()) as Array<{ [key: string]: unknown }>

      expect(parsed).toEqual([
        {
          _id: { $oid: '66f2a1b2c3d4e5f607182930' },
          arr: [1, 'a', { k: 2 }],
          b: true,
          bin: { $binary: { base64: 'AAEC', subType: '00' } },
          d: { $date: '2026-09-24T01:02:03.456Z' },
          dbl: 1.5,
          dec: { $numberDecimal: '12.345' },
          i32: 7,
          // An Int64 in relaxed Extended JSON is a bare number, with its original digits even over 2^53 (see the header
          // comment of mongo.ts).
          i64: { rawJSON: '9007199254740993' },
          m: { x: { y: 1 } },
          mn: { $minKey: 1 },
          mx: { $maxKey: 1 },
          nul: null,
          oid: { $oid: '66f2a1b2c3d4e5f607182931' },
          re: { $regularExpression: { pattern: 'ab+c', options: 'i' } },
          s: 'str',
          ts: { $timestamp: { t: 1727139723, i: 5 } },
          // For a UUID the first byte (04) is the subtype and the remaining 16 bytes are the data.
          uuid: { $binary: { base64: 'OyQRAeK7QlWMr0E2xWapYg==', subType: '04' } },
        },
      ])
      // Mongo results have no Document ID: the `__id__` field becomes `_id`, not the result name.
      expect(Object.keys(parsed[0] ?? {})[0]).toBe('_id')

      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...baseProps({ plan: 'advanced', screen: 'firestore_mongo', format: 'json' }),
            success: true,
            count_table: 1,
            count_expected: 1,
            count_missing: 0,
            count_cache: 1,
            integrity: 'ok',
          },
          accountEmail: null,
        },
      ])
    })

    it('CSV has readable values: hex for _id and ObjectId, ISO for dates, the hyphenated form for UUID', async () => {
      seedFixture('mongo-fx-bson', MONGO_DB)
      setMongoUrl()
      renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })

      const { downloads } = await runExport({ license: LICENSE })

      await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
        `${BOM}"_id","arr","b","bin","d","dbl","dec","i32","i64","m","mn","mx","nul","oid","re","s","ts","uuid"\n` +
          '"66f2a1b2c3d4e5f607182930","[1,""a"",{""k"":2}]","true","AAEC","2026-09-24T01:02:03.456Z","1.5","12.345","7",' +
          // The i64 cell: the same original digits as in the JSON case above.
          '"9007199254740993","{""x"":{""y"":1}}","MinKey","MaxKey","null","66f2a1b2c3d4e5f607182931","/ab+c/i","str",' +
          '"Timestamp(1727139723, 5)","3b241101-e2bb-4255-8caf-4136c566a962"',
      )
    })

    it('does not carry old query builder parameters left over from switching databases (view=query-view&scopeName=…&query=…) in the event', async () => {
      // Measured: moving from the query builder of a Standard database to a Mongo database with the DB picker leaves
      // the old parameters in the URL.
      seedFixture('mongo-fx-bson', MONGO_DB)
      setConsoleUrl({
        project: PROJECT,
        database: 'enter-mongo',
        dataPath: '',
        view: 'query-view',
        scopeName: '/fx_basic',
        query: '1|LIM|3/100',
      })
      renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })

      const { downloads, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(1)
      expect(trackCalls[0]?.props).toMatchObject({ success: true, screen: 'firestore_mongo', count_table: 1 })
      expectNoKeys(trackCalls[0]?.props, ABSENT_KEYS)
    })
  })

  describe('does not export when the screen does not match the capture', () => {
    it('when the number in the label is neither the result count nor the count of the last chunk, tells the user to run the query again and ends with stale_capture', async () => {
      seedFixture('native-fx-types', NATIVE_DB)
      setNativeEditorUrl()
      // The capture is one chunk of 23 but the screen shows 5: this tab did not see that run (for example, the
      // extension was attached after it).
      renderEditorPage({ fields: ['name'], rows: otherRows(5), totalLabel: '1~5/5' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(RERUN_ALERT)
      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
            success: false,
            failure_reason: 'stale_capture',
          },
          accountEmail: null,
        },
      ])
    })

    it('a two-chunk capture is stale_capture too when the label is neither the result count (120) nor the last chunk (8)', async () => {
      seedFixture('native-fx-paging-two-chunks', NATIVE_DB)
      setNativeEditorUrl('/~2Ffx_paging')
      // The count of the first chunk (112) is not a number the console draws.
      renderEditorPage({ fields: ['label', 'n', 'page'], rows: [], totalLabel: '1~50/112' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(RERUN_ALERT)
      expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'stale_capture' })
    })

    it('a capture of another database does not belong to this screen: the same as having no capture (no_capture)', async () => {
      seedFixture('native-fx-types', NATIVE_DB)
      setConsoleUrl({ project: PROJECT, database: 'other-db', dataPath: '', view: 'editor-view', query: null })
      renderEditorPage({ fields: ['name'], rows: otherRows(23), totalLabel: '1~23/23' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(RERUN_ALERT)
      expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'no_capture' })
    })

    it('unreadable_capture when a 2xx response could not be read: a failure that running again does not fix is not mixed with stale', async () => {
      // Found and fixed on 2026-09-24 while writing this suite: it used to end with 'stale_capture', so the failure of
      // the console changing its response shape looked the same as "the extension did not see that run".
      seedRun({ database: NATIVE_DB, request: fixtureText('native-fx-types.request'), response: 'not json' })
      setNativeEditorUrl()
      renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledWith('fail to export')
      expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'unreadable_capture' })
    })

    it('no_capture when there is no capture but there are results on screen: does not scrape the table instead', async () => {
      setNativeEditorUrl()
      renderEditorPage({ fields: ['name'], rows: otherRows(5), totalLabel: '1~5/5' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(RERUN_ALERT)
      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
            success: false,
            failure_reason: 'no_capture',
          },
          accountEmail: null,
        },
      ])
    })
  })

  it('failures that end before a file is made carry the email of the console account too', async () => {
    // Found by the 2026-09-24 review: the email used to be read right before writing the file, so in failure events
    // such as no_capture and stale_capture it was always null. These reasons exist only on this path, so it must be
    // possible to look at them per account.
    const meta = document.createElement('meta')
    meta.setAttribute('name', 'fbc-profile-acct')
    meta.setAttribute('content', 'tester@example.com')
    document.head.append(meta)

    try {
      setNativeEditorUrl()
      renderEditorPage({ fields: ['name'], rows: otherRows(5), totalLabel: '1~5/5' })

      const { trackCalls } = await runExport({ license: LICENSE })

      expect(trackCalls[0]).toMatchObject({
        props: { success: false, failure_reason: 'no_capture' },
        accountEmail: 'tester@example.com',
      })
    } finally {
      meta.remove()
    }
  })

  describe('No data to export (no_rows) when "there is none" is the right thing to say', () => {
    it('a run that failed through an error element in the response is no_rows even when it has results: does not export results that were cut short', async () => {
      // Found by the 2026-09-24 review (the same case in pipeline.test.ts). How the console draws those results is
      // unknown, so both labels are checked.
      const [first] = fixtureChunks('native-fx-paging-two-chunks')

      for (const totalLabel of ['0~0/0', '1~50/112']) {
        seedRun({
          database: NATIVE_DB,
          request: fixtureText('native-fx-paging-two-chunks.request'),
          response: JSON.stringify([first, { error: { code: 503, message: 'unavailable' } }]),
        })
        setNativeEditorUrl('/~2Ffx_paging')
        renderEditorPage({ fields: ['n'], rows: [], totalLabel })

        const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

        expect(downloads).toHaveLength(0)
        expect(alerts).toHaveBeenCalledWith('No data to export')
        expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'no_rows' })
      }
    })

    it('no_rows when the label is 0, even with a capture', async () => {
      seedFixture('native-fx-types', NATIVE_DB)
      setNativeEditorUrl()
      renderEditorPage({ fields: ['v'], rows: [], totalLabel: '0~0/0' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
            success: false,
            failure_reason: 'no_rows',
          },
          accountEmail: null,
        },
      ])
    })

    // Measured: on a 400 the console empties the table and draws `0~0/0`. The second label is that of the previous
    // (successful) run. The failed run replaced the previous capture, so the old results are not exported even if that
    // label is still there.
    it.each(['0~0/0', '1~23/23'])(
      'after a failed run (400) does not export the previous results even with the label %s, and it is no_rows',
      async (label) => {
        seedFixture('native-fx-types', NATIVE_DB)
        seedRun({ database: NATIVE_DB, request: fixtureText('native-fx-types.request'), response: null, status: 400 })
        setNativeEditorUrl()
        renderEditorPage({ fields: ['v'], rows: [], totalLabel: label })

        const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

        expect(downloads).toHaveLength(0)
        expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
        expect(trackCalls[0]?.props).toMatchObject({
          success: false,
          failure_reason: 'no_rows',
          screen: 'firestore_editor',
        })
      },
    )

    it('a successful run with 0 results (label 0) is no_rows too', async () => {
      // Only results was removed from the real response: a chunk without results has no results key (proto3 JSON).
      // executionTime and explainStats are unchanged.
      const [chunk] = fixtureChunks('native-fx-types')
      seedRun({
        database: NATIVE_DB,
        request: fixtureText('native-fx-types.request'),
        response: JSON.stringify([{ executionTime: chunk?.executionTime, explainStats: chunk?.explainStats }]),
      })
      setNativeEditorUrl()
      renderEditorPage({ fields: [], rows: [], totalLabel: '0~0/0' })

      const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
      expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'no_rows' })
    })
  })
})

describe('basic: scrapes the editor table (the text the console drew)', () => {
  // Four picked from the real fx_types response (response order: t13, t01, t10, t04). The table draws those four in the
  // same order.
  const PICKED = ['t13_timestamp', 't01_string', 't10_bool_true', 't04_int']
  const PICKED_ROWS = [
    ['"/fx_types/t13_timestamp"', '2026년 8월 24일 오후 1시 16분 9초 UTC+9'],
    ['"/fx_types/t01_string"', '"보통 문자열"'],
    ['"/fx_types/t10_bool_true"', 'true'],
    ['"/fx_types/t04_int"', '42'],
  ]

  function seedPicked() {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-types.request'),
      response: pickedFxTypesResponse(PICKED),
    })
  }

  it('CSV has the text of the table as is: Document ID is the full path without its quotes, and a time is the display string of the console', async () => {
    seedPicked()
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: PICKED_ROWS, totalLabel: '1~4/4' })

    const { downloads, alerts, trackCalls, exportDiff } = await runExport()

    const csv = onlyDownload(downloads)
    expect(csv.filename).toMatch(/^firexport_\d+\.csv$/)
    await expect(csv.blob.text()).resolves.toBe(
      `${BOM}"Document ID","v"\n` +
        '"/fx_types/t13_timestamp","2026년 8월 24일 오후 1시 16분 9초 UTC+9"\n' +
        '"/fx_types/t01_string","보통 문자열"\n' +
        '"/fx_types/t10_bool_true","true"\n' +
        '"/fx_types/t04_int","42"',
    )
    expect(alerts).not.toHaveBeenCalled()

    // The capture matches the screen (label 4 = 4 results) and the rows are paired by Document ID, so advanced_diff_*
    // is carried. The only cell that differs is the time: text, numbers and booleans would have been the same with
    // advanced.
    expect(trackCalls).toEqual([
      {
        event: 'export',
        props: {
          ...baseProps({ plan: 'basic', screen: 'firestore_editor' }),
          success: true,
          count_table: 4,
          count_expected: 4,
          count_missing: 0,
          count_cache: 4,
          integrity: 'ok',
          advanced_diff_cells: 1,
          advanced_diff_rows: 1,
          advanced_diff_columns: 1,
          advanced_diff_kinds: ['timestamp'],
          hidden_fields: 0,
        },
        accountEmail: null,
      },
    ])
    expectNoKeys(trackCalls[0]?.props, ABSENT_KEYS)

    // What the card (ExportNotice) is based on: the cell count is the same as in the event, and the example is a real
    // value of this file and the value that would have gone out with advanced.
    expect(exportDiff).toEqual({
      cells: 1,
      groups: [
        {
          kind: 'timestamp',
          cells: 1,
          columns: ['v'],
          example: { column: 'v', basic: '2026년 8월 24일 오후 1시 16분 9초 UTC+9', advanced: '2026-08-24T04:16:09Z' },
        },
      ],
      // No field is missing because the editor table did not draw it (2026-10-10, ui/ExportNotice.tsx).
      hiddenFields: [],
    })
  })

  it('does not pair when the documents of the table differ from the capture (same count): no cell was measured, so advanced_diff is 0 and there is no card', async () => {
    // This is when the user ran another query in the meantime and the capture did not keep up. The count is the same
    // (4), so the screen seems to belong to that run. The cell texts are identical to the case above and only the
    // documents differ: if rows were paired by order alone, the time cell of the first row would have been paired with
    // t13 of the capture and counted.
    seedPicked()
    setNativeEditorUrl('/~2Ffx_other')
    renderEditorPage({
      fields: ['v'],
      rows: PICKED_ROWS.map(([, cell], i) => [`"/fx_other/o${i + 1}"`, cell ?? '']),
      totalLabel: '1~4/4',
    })

    const { downloads, trackCalls, exportDiff } = await runExport()

    expect(downloads).toHaveLength(1)
    // It was measured (the capture matches the screen), so the keys are there, and no row has a matching name, so 0
    // cells were compared.
    expect(trackCalls[0]?.props).toMatchObject({
      success: true,
      count_table: 4,
      advanced_diff_cells: 0,
      advanced_diff_rows: 0,
      advanced_diff_columns: 0,
      advanced_diff_kinds: [],
    })
    expect(exportDiff).toBeNull()
  })

  it('basic exports the table even when the capture does not match the screen, without advanced_diff_* (not measured)', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: PICKED_ROWS, totalLabel: '1~4/4' })

    const { downloads, alerts, trackCalls, exportDiff } = await runExport()

    expect(downloads).toHaveLength(1)
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls[0]?.props).toMatchObject({
      plan: 'basic',
      success: true,
      count_table: 4,
      count_expected: 4,
      integrity: 'ok',
      // Carrying the result count of a stale capture (23) would be misread as 'count_cache > count_expected = the
      // console drew only the last chunk' (found and fixed on 2026-09-24 while writing this suite).
      count_cache: null,
    })
    expectNoKeys(trackCalls[0]?.props, ADVANCED_DIFF_KEYS)
    expect(exportDiff).toBeNull()
  })

  it('with a two-chunk capture, when the table draws the last chunk, pairs with that chunk: 8 rows scraped, and count_cache is the 120 of the whole response', async () => {
    seedFixture('native-fx-paging-two-chunks', NATIVE_DB)
    setNativeEditorUrl('/~2Ffx_paging')

    // As measured, the table draws the 8 results of the last chunk in response order. The cell texts follow the rule of
    // the console (strings in quotes, numbers bare).
    const lastChunk = fixtureChunks('native-fx-paging-two-chunks').at(-1)?.results ?? []
    const rows = lastChunk.map((result) => [
      `"/${result.name?.split('/documents/')[1]}"`,
      `"${result.fields?.label?.stringValue}"`,
      `${result.fields?.n?.integerValue}`,
      `${result.fields?.page?.integerValue}`,
    ])
    expect(rows).toHaveLength(8)
    renderEditorPage({ fields: ['label', 'n', 'page'], rows, totalLabel: '1~8/8' })

    const { downloads, trackCalls, exportDiff } = await runExport()

    const lines = (await onlyDownload(downloads).blob.text()).split('\n')
    expect(lines).toEqual([
      `${BOM}"Document ID","label","n","page"`,
      '"/fx_paging/p044","row 44","44","1"',
      '"/fx_paging/p119","row 119","119","2"',
      '"/fx_paging/p019","row 19","19","1"',
      '"/fx_paging/p111","row 111","111","2"',
      '"/fx_paging/p011","row 11","11","1"',
      '"/fx_paging/p048","row 48","48","1"',
      '"/fx_paging/p015","row 15","15","1"',
      '"/fx_paging/p115","row 115","115","2"',
    ])

    // The rows were paired (measured), and there are only strings and numbers, so no cell differs: the keys are there
    // with the value 0.
    expect(trackCalls[0]?.props).toEqual({
      ...baseProps({ plan: 'basic', screen: 'firestore_editor' }),
      success: true,
      count_table: 8,
      count_expected: 8,
      count_missing: 0,
      count_cache: 120,
      integrity: 'ok',
      advanced_diff_cells: 0,
      advanced_diff_rows: 0,
      advanced_diff_columns: 0,
      advanced_diff_kinds: [],
      hidden_fields: 0,
    })
    expect(exportDiff).toBeNull()
  })

  it('a table without results (a notice row with a single cell) is not a row: No data to export (no_rows)', async () => {
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '0~0/0' })

    const { downloads, alerts, trackCalls } = await runExport()

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
    expect(trackCalls).toEqual([
      {
        event: 'export',
        props: {
          ...baseProps({ plan: 'basic', screen: 'firestore_editor' }),
          success: false,
          failure_reason: 'no_rows',
        },
        accountEmail: null,
      },
    ])
  })

  describe('MongoDB-compatible mode', () => {
    it('_id is the text the console drew (ObjectId(…)) as is, and advanced_diff_* is not carried even when the capture matches', async () => {
      seedFixture('mongo-fx-bson', MONGO_DB)
      setMongoUrl()
      renderEditorPage({
        identity: '__id',
        identityColumn: 'fbc_9',
        fields: ['b', 'dbl', 's'],
        rows: [['ObjectId(66f2a1b2c3d4e5f607182930)', 'true', '1.5', '"str"']],
        totalLabel: '1~1/1',
      })

      const { downloads, trackCalls, exportDiff } = await runExport()

      await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
        `${BOM}"_id","b","dbl","s"\n"ObjectId(66f2a1b2c3d4e5f607182930)","true","1.5","str"`,
      )

      // The differences of Mongo values (ObjectId and so on) are not the differences the text of the card talks about
      // (dates, paths, coordinates, spaces), so they are not measured.
      expect(trackCalls).toEqual([
        {
          event: 'export',
          props: {
            ...baseProps({ plan: 'basic', screen: 'firestore_mongo' }),
            success: true,
            count_table: 1,
            count_expected: 1,
            count_missing: 0,
            count_cache: 1,
            integrity: 'ok',
          },
          accountEmail: null,
        },
      ])
      expectNoKeys(trackCalls[0]?.props, [...ABSENT_KEYS, ...ADVANCED_DIFF_KEYS])
      expect(exportDiff).toBeNull()
    })

    it('without a capture, recognizes Mongo by the column name of the table (__id): screen firestore_mongo', async () => {
      setMongoUrl()
      renderEditorPage({ identity: '__id', fields: ['s'], rows: [['"coJR"', '"str"']], totalLabel: '1~1/1' })

      const { downloads, trackCalls } = await runExport()

      // A quoted _id is unpacked as a JSON string.
      await expect(onlyDownload(downloads).blob.text()).resolves.toBe(`${BOM}"_id","s"\n"coJR","str"`)
      expect(trackCalls[0]?.props).toMatchObject({ screen: 'firestore_mongo', success: true, count_cache: null })
    })
  })
})

// This is a regression test (2026-11-02).
describe('translated screen: only the scraping of the table stops', () => {
  afterEach(() => {
    resetPageTranslation()
  })

  it('basic scrapes the table, so it stops without a file, with page_translated', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [['"/fx_types/a"', '"x"']], totalLabel: '1~1/1' })
    translatePage()

    const picker = stubFilePicker()
    const { downloads, alerts, trackCalls } = await runExport()

    expect(picker.showSaveFilePicker).not.toHaveBeenCalled()
    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledTimes(1)
    expect(alerts).toHaveBeenCalledWith(expect.stringMatching(/^Export stopped: your browser is translating this page/))
    expect(trackCalls).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({
      plan: 'basic',
      screen: 'firestore_editor',
      success: false,
      failure_reason: 'page_translated',
    })
  })

  it('advanced does not scrape the table, so translation does not matter: the file goes out as in the response', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })
    translatePage()

    const { downloads, alerts, trackCalls } = await runExport({ license: LICENSE })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
      `${BOM}${[FX_TYPES_HEADER, ...FX_TYPES_ROWS].join('\n')}`,
    )
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls[0]?.props).toMatchObject({ success: true, count_table: 23, integrity: 'ok' })
  })
})

describe('document path column (Document Path): on both plans, the path without a leading slash right after Document ID', () => {
  it('advanced CSV', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport({ license: LICENSE, options: { documentPath: true } })

    const lines = (await onlyDownload(downloads).blob.text()).split('\n')
    expect(lines[0]).toBe(
      `${BOM}"Document ID","Document Path","f_array","f_bool","f_bytes","f_double","f_geo","f_int","f_map","f_null","f_ref","f_string","f_ts","v"`,
    )
    expect(lines[1]?.startsWith('"/fx_types/t23_all_in_one","fx_types/t23_all_in_one","[1,2]","false",')).toBe(true)
    expect(lines[2]).toBe(`"/fx_types/t07_int_big","fx_types/t07_int_big",${'"",'.repeat(11)}"9007199254740993"`)
    expect(lines).toHaveLength(24)

    expect(trackCalls[0]?.props).toMatchObject({ success: true, document_path: true, count_table: 23 })
  })

  it('when the setting is on but there is no place for it (Mongo, aggregation results), document_path of the event is false: carries what was applied to this file', async () => {
    // Found and fixed on 2026-09-24 while writing this suite: it used to carry the setting (true) as is.
    seedFixture('mongo-fx-bson', MONGO_DB)
    setMongoUrl()
    renderEditorPage({ fields: ['s'], rows: [], totalLabel: '1~1/1' })

    const mongo = await runExport({ license: LICENSE, options: { documentPath: true } })

    expect((await onlyDownload(mongo.downloads).blob.text()).split('\n')[0]).not.toContain('Document Path')
    expect(mongo.trackCalls[0]?.props).toMatchObject({ success: true, document_path: false })

    seedFixture('native-aggregate', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['active'], rows: [], totalLabel: '1~2/2' })

    const aggregate = await runExport({ license: LICENSE, options: { documentPath: true } })

    expect((await onlyDownload(aggregate.downloads).blob.text()).split('\n')[0]).not.toContain('Document Path')
    expect(aggregate.trackCalls[0]?.props).toMatchObject({ success: true, document_path: false })
  })

  it('advanced JSON: in key order too, right after Document ID', async () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads } = await runExport({ license: LICENSE, format: 'json', options: { documentPath: true } })

    const [first, second] = parseJsonExact(await onlyDownload(downloads).blob.text()) as Array<{
      [key: string]: unknown
    }>
    expect(Object.keys(first ?? {}).slice(0, 3)).toEqual(['Document ID', 'Document Path', 'f_array'])
    expect(first?.['Document Path']).toBe('fx_types/t23_all_in_one')
    expect(second).toEqual({
      'Document ID': '/fx_types/t07_int_big',
      'Document Path': 'fx_types/t07_int_big',
      v: { rawJSON: '9007199254740993' },
    })
  })

  it('basic CSV', async () => {
    setNativeEditorUrl()
    renderEditorPage({
      fields: ['f_bool', 'f_int', 'f_string'],
      rows: [['"/fx_types/t23_all_in_one"', 'false', '1', '"all"']],
      totalLabel: '1~1/1',
    })

    const { downloads, trackCalls } = await runExport({ options: { documentPath: true } })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
      `${BOM}"Document ID","Document Path","f_bool","f_int","f_string"\n` +
        '"/fx_types/t23_all_in_one","fx_types/t23_all_in_one","false","1","all"',
    )
    expect(trackCalls[0]?.props).toMatchObject({ plan: 'basic', success: true, document_path: true })
  })
})

describe('JSON Lines (2026-10-08): one line is one element of the JSON file', () => {
  async function bothLayouts(seed: () => void, license: StubLicense | null) {
    seed()
    const json = await runExport({ license, format: 'json' })
    const jsonText = await onlyDownload(json.downloads).blob.text()

    fakeBrowser.reset()
    resetPipelineRuns()
    document.body.innerHTML = ''
    vi.restoreAllMocks()

    seed()
    const jsonl = await runExport({ license, format: 'json', options: { jsonLayout: 'lines' } })
    const [download] = jsonl.downloads

    return { jsonText, jsonl, download, jsonlText: (await download?.blob.text()) ?? '' }
  }

  function linesOf(text: string) {
    const lines = text.split('\n')

    expect(lines.at(-1)).toBe('')

    return lines.slice(0, -1).map((line) => JSON.parse(line))
  }

  it('advanced Native: the whole response line by line, the name is .jsonl, and the event has json_layout: lines', async () => {
    const { jsonText, jsonl, download, jsonlText } = await bothLayouts(() => {
      seedFixture('native-fx-types', NATIVE_DB)
      setNativeEditorUrl()
      renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })
    }, LICENSE)

    expect(jsonl.downloads).toHaveLength(1)
    expect(download?.filename).toMatch(/^firexport_\d+\.jsonl$/)
    expect(download?.blob.type).toBe('application/jsonl')
    expect(linesOf(jsonlText)).toEqual(JSON.parse(jsonText))
    expect(linesOf(jsonlText)).toHaveLength(23)
    expect(jsonl.trackCalls[0]?.props).toMatchObject({
      success: true,
      screen: 'firestore_editor',
      format: 'json',
      json_layout: 'lines',
      count_table: 23,
    })
  })

  it('advanced Mongo: Extended JSON as is, one document per line (the shape mongoimport reads by default)', async () => {
    const { jsonText, jsonlText, jsonl } = await bothLayouts(() => {
      seedFixture('mongo-fx-bson', MONGO_DB)
      setMongoUrl()
      renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })
    }, LICENSE)

    expect(linesOf(jsonlText)).toEqual(JSON.parse(jsonText))
    expect(jsonlText.startsWith('{"_id":{"$oid":"66f2a1b2c3d4e5f607182930"},')).toBe(true)
    expect(jsonl.trackCalls[0]?.props).toMatchObject({ screen: 'firestore_mongo', json_layout: 'lines' })
  })

  it('basic: the rows scraped from the editor table, line by line', async () => {
    const { jsonText, jsonlText, download } = await bothLayouts(() => {
      seedFixture('native-fx-types', NATIVE_DB)
      setNativeEditorUrl()
      renderEditorPage({
        fields: ['v'],
        rows: [
          ['/fx_types/a', '"x"'],
          ['/fx_types/b', '"y"'],
        ],
        totalLabel: '1~2/2',
      })
    }, null)

    expect(download?.filename).toMatch(/^firexport_\d+\.jsonl$/)
    expect(linesOf(jsonlText)).toEqual(JSON.parse(jsonText))
    expect(linesOf(jsonlText)).toHaveLength(2)
  })

  it('over 10,000 results the save dialog opens with .jsonl and JSON Lines, and the bytes are the same as in a file made in one go', async () => {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-paging-two-chunks.request'),
      response: bulkResponse(10_001),
    })
    setNativeEditorUrl('/~2Ffx_bulk')
    renderEditorPage({ fields: ['label', 'n'], rows: [], totalLabel: '1~50/10,001' })

    const picker = stubFilePicker()
    const streamed = await runExport({ license: LICENSE, format: 'json', options: { jsonLayout: 'lines' } })

    expect(streamed.downloads).toHaveLength(0)
    expect(picker.showSaveFilePicker.mock.calls[0]?.[0]).toEqual({
      suggestedName: expect.stringMatching(/^firexport_\d+\.jsonl$/),
      types: [{ description: 'JSON Lines', accept: { 'application/jsonl': ['.jsonl'] } }],
    })
    expect(picker.calls).toEqual(['close'])
    expect(picker.text().split('\n')).toHaveLength(10_001 + 1)
    expect(streamed.trackCalls[0]?.props).toMatchObject({ stream: true, json_layout: 'lines', count_table: 10_001 })

    vi.stubGlobal('showSaveFilePicker', undefined)
    const again = await runExport({ license: LICENSE, format: 'json', options: { jsonLayout: 'lines' } })

    await expect(onlyDownload(again.downloads).blob.text()).resolves.toBe(picker.text())
  })
})

describe('JSON map and YAML (2026-10-08): the key is the column that identifies the document in that result', () => {
  async function asLayout(seed: () => void, jsonLayout: 'array' | 'map' | 'yaml') {
    fakeBrowser.reset()
    resetPipelineRuns()
    document.body.innerHTML = ''
    vi.restoreAllMocks()

    seed()
    const run = await runExport({ license: LICENSE, format: 'json', options: { jsonLayout } })
    const [download] = run.downloads

    return { ...run, download, text: (await download?.blob.text()) ?? '' }
  }

  const seedNative = () => {
    seedFixture('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })
  }

  const seedMongo = () => {
    seedFixture('mongo-fx-bson', MONGO_DB)
    setMongoUrl()
    renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })
  }

  it('advanced Native: the key is Document ID in the form `/path`, and the value is the element of the array file as is', async () => {
    const array = await asLayout(seedNative, 'array')
    const map = await asLayout(seedNative, 'map')

    expect(map.download?.filename).toMatch(/^firexport_\d+\.json$/)
    expect(Object.keys(JSON.parse(map.text)).every((id) => id.startsWith('/fx_types/'))).toBe(true)
    expect(Object.values(JSON.parse(map.text))).toEqual(JSON.parse(array.text))
    expect(map.trackCalls[0]?.props).toMatchObject({ screen: 'firestore_editor', json_layout: 'map', count_table: 23 })
  })

  it('advanced Mongo: the key is the hex in `$oid` of `_id`, and the value is the Extended JSON row as is', async () => {
    const array = await asLayout(seedMongo, 'array')
    const map = await asLayout(seedMongo, 'map')
    const [row] = JSON.parse(array.text)

    expect(JSON.parse(map.text)).toEqual({ '66f2a1b2c3d4e5f607182930': row })
    expect(map.trackCalls[0]?.props).toMatchObject({ screen: 'firestore_mongo', json_layout: 'map' })
  })

  it('YAML: a list of rows on both screens, and the values read back are the same as in the array file', async () => {
    for (const seed of [seedNative, seedMongo]) {
      const array = await asLayout(seed, 'array')
      const yaml = await asLayout(seed, 'yaml')

      expect(yaml.download?.filename).toMatch(/^firexport_\d+\.yaml$/)
      expect(YAML.parse(yaml.text, { version: '1.1' })).toEqual(JSON.parse(array.text))
      expect(yaml.trackCalls[0]?.props).toMatchObject({ json_layout: 'yaml' })
    }
  })

  it('aggregation results (not documents) have no key, so map_key_missing: gives the reason without a file', async () => {
    const seed = () => {
      seedFixture('native-aggregate', NATIVE_DB)
      setNativeEditorUrl('/~2Ffx_basic')
      renderEditorPage({ identity: null, fields: ['active', 'n', 'total'], rows: [], totalLabel: '1~2/2' })
    }
    const map = await asLayout(seed, 'map')

    expect(map.downloads).toHaveLength(0)
    expect(map.alerts.mock.calls.map((call) => call[0])).toEqual([
      'Couldn’t export as a JSON map: some rows have no document ID to use as the key. Pick another JSON format in Settings.',
    ])
    expect(map.trackCalls[0]?.props).toMatchObject({
      success: false,
      json_layout: 'map',
      failure_reason: 'map_key_missing',
    })
  })

  it('over 10,000 results the save dialog opens for the format (.json and JSON for a map, .yaml and YAML for YAML), and the bytes are the same as in a file made in one go', async () => {
    for (const [jsonLayout, description, mimeType, extension] of [
      ['map', 'JSON', 'application/json', '.json'],
      ['yaml', 'YAML', 'application/yaml', '.yaml'],
    ] as const) {
      fakeBrowser.reset()
      resetPipelineRuns()
      document.body.innerHTML = ''
      vi.restoreAllMocks()
      vi.unstubAllGlobals()

      seedRun({
        database: NATIVE_DB,
        request: fixtureText('native-fx-paging-two-chunks.request'),
        response: bulkResponse(10_001),
      })
      setNativeEditorUrl('/~2Ffx_bulk')
      renderEditorPage({ fields: ['label', 'n'], rows: [], totalLabel: '1~50/10,001' })

      const picker = stubFilePicker()
      const streamed = await runExport({ license: LICENSE, format: 'json', options: { jsonLayout } })

      expect(streamed.downloads).toHaveLength(0)
      expect(picker.showSaveFilePicker.mock.calls[0]?.[0]).toEqual({
        suggestedName: expect.stringMatching(new RegExp(`^firexport_\\d+\\${extension}$`)),
        types: [{ description, accept: { [mimeType]: [extension] } }],
      })
      expect(picker.calls).toEqual(['close'])
      expect(streamed.trackCalls[0]?.props).toMatchObject({
        stream: true,
        json_layout: jsonLayout,
        count_table: 10_001,
      })

      vi.stubGlobal('showSaveFilePicker', undefined)
      const again = await runExport({ license: LICENSE, format: 'json', options: { jsonLayout } })

      await expect(onlyDownload(again.downloads).blob.text()).resolves.toBe(picker.text())
    }
  })
})

describe('whether to stream is estimated from the rows of the editor table (2026-11-28)', () => {
  it('downloads without a dialog when the rows of the table are light, even over 10,000 results', async () => {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-paging-two-chunks.request'),
      response: bulkResponse(10_001),
    })
    setNativeEditorUrl('/~2Ffx_bulk')
    renderEditorPage({
      fields: ['label', 'n'],
      rows: [
        ['/fx_bulk/d00000', '"row 0"', '0'],
        ['/fx_bulk/d00001', '"row 1"', '1'],
      ],
      totalLabel: '1~50/10,001',
    })

    const picker = stubFilePicker()
    const exported = await runExport({ license: LICENSE })

    expect(picker.showSaveFilePicker).not.toHaveBeenCalled()
    expect(exported.downloads).toHaveLength(1)
    expect(exported.trackCalls[0]?.props).toMatchObject({ stream: false, success: true, count_table: 10_001 })
  })

  it('streams when the rows of the table are heavy, even under 10,000 results', async () => {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-paging-two-chunks.request'),
      response: bulkResponse(6_000),
    })
    setNativeEditorUrl('/~2Ffx_bulk')
    // A little over 5,000 characters per row: 6,000 results are estimated at 30 million characters, over the threshold
    // (25 million). The file comes from the results, so it has nothing to do with the text of the table.
    const wide = `"${'x'.repeat(5_000)}"`
    renderEditorPage({
      fields: ['label', 'n'],
      rows: [
        ['/fx_bulk/d00000', wide, '0'],
        ['/fx_bulk/d00001', wide, '1'],
      ],
      totalLabel: '1~50/6,000',
    })

    const picker = stubFilePicker()
    const exported = await runExport({ license: LICENSE })

    expect(picker.showSaveFilePicker).toHaveBeenCalledTimes(1)
    expect(exported.downloads).toHaveLength(0)
    expect(picker.text().split('\n')).toHaveLength(6_000 + 1)
    expect(exported.trackCalls[0]?.props).toMatchObject({ stream: true, success: true, count_table: 6_000 })
  })
})

describe('streaming to a file (the 10,000-row threshold when there is no sample) and canceling', () => {
  const BULK = 10_001

  function seedBulk() {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-paging-two-chunks.request'),
      response: bulkResponse(BULK),
    })
    setNativeEditorUrl('/~2Ffx_bulk')
    renderEditorPage({ fields: ['label', 'n'], rows: [], totalLabel: '1~50/10,001' })
  }

  it('over 10,000 results, opens the save dialog **before the first await** and writes to that file: the same bytes as a file made in one go', async () => {
    seedBulk()

    const picker = stubFilePicker()
    const trackCalls = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    const alerts = spyAlert()
    const hook = await renderFirestoreHook('pipeline')

    // The moment onExport returns its promise = the moment the handler reaches its first await. The picker needs
    // transient user activation, so it must have been called before that, within the same synchronous stretch (the
    // comment "this is the first await" in useApp.tsx).
    let pickerCallsAtFirstAwait = -1

    await act(async () => {
      const exporting = hook.current().onExport({ format: 'csv' })
      pickerCallsAtFirstAwait = picker.showSaveFilePicker.mock.calls.length
      await exporting
    })
    await flushAsync()
    await hook.unmount()

    expect(pickerCallsAtFirstAwait).toBe(1)
    expect(picker.showSaveFilePicker).toHaveBeenCalledTimes(1)
    expect(picker.showSaveFilePicker.mock.calls[0]?.[0]).toMatchObject({
      suggestedName: expect.stringMatching(/^firexport_\d+\.csv$/),
    })
    expect(picker.calls).toEqual(['close'])
    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()

    const streamed = picker.text()
    expect(streamed.startsWith(`${BOM}"Document ID","label","n"\n"/fx_bulk/d00000","row 0","0"\n`)).toBe(true)
    expect(streamed.split('\n')).toHaveLength(BULK + 1)

    expect(trackCalls[0]?.props).toEqual({
      ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
      stream: true,
      success: true,
      count_table: BULK,
      count_expected: BULK,
      count_missing: 0,
      count_cache: BULK,
      integrity: 'ok',
    })

    // The same capture once more without the dialog (a browser without File System Access): if the shape of the file
    // depended on the row count, it would be a bug.
    fakeBrowser.reset()
    vi.stubGlobal('showSaveFilePicker', undefined)

    const again = await runExport({ license: LICENSE })

    await expect(onlyDownload(again.downloads).blob.text()).resolves.toBe(streamed)
    expect(again.trackCalls[0]?.props).toMatchObject({ stream: false, count_table: BULK })
  })

  it('canceling stops at a chunk boundary (1,000 rows) and ends as canceled without a file', async () => {
    seedBulk()

    const trackCalls = stubBackground({ license: LICENSE })
    const downloads = captureDownloads()
    const alerts = spyAlert()
    const hook = await renderFirestoreHook('pipeline')

    await act(async () => {
      const exporting = hook.current().onExport({ format: 'csv' })
      // This is where it has passed the first chunk and yielded to the event loop. The user presses cancel in the
      // meantime.
      hook.current().cancel()
      await exporting
    })
    await flushAsync()

    const { progress, isExporting } = hook.current()
    await hook.unmount()

    expect(downloads).toHaveLength(0)
    // The user has just pressed it, so there is no alert saying it again.
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls).toEqual([
      {
        event: 'export',
        props: {
          ...baseProps({ plan: 'advanced', screen: 'firestore_editor' }),
          success: false,
          failure_reason: 'canceled',
        },
        accountEmail: null,
      },
    ])
    expect(progress).toBeNull()
    expect(isExporting).toBe(false)
  })
})

describe('the query builder surface is unchanged: not touched even when there is a capture', () => {
  // The same scenario and the same expected values as 'pins the whole payload of one basic export' in
  // useApp.export.test.ts. The only difference is that there is an editor capture in the same database.
  it('basic export of the default surface (no argument) has the same file and payload as before', async () => {
    seedFixture('native-fx-types', 'projects/demo/databases/(default)')
    setConsoleUrl({ query: '1|WH|1|3/age|GT|NUM|2/20', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({
      headers: ['Document ID', 'name', 'age'],
      rows: [
        ['u1', '"kim"', '30'],
        ['u2', '"lee"', '40'],
      ],
      totalLabel: '1 - 2 / 2',
    })

    const { downloads, trackCalls } = await runExport({ surface: null })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
      `${BOM}"Document ID","name","age"\n"u1","kim","30"\n"u2","lee","40"`,
    )
    expect(trackCalls).toHaveLength(1)
    expect(trackCalls.at(0)?.event).toBe('export')
    expect(trackCalls.at(0)?.props).toEqual({
      ...LANG,
      success: true,
      plan: 'basic',
      screen: 'firestore',
      count_table: 2,
      count_expected: 2,
      count_missing: 0,
      count_cache: 0,
      count_noCache: 2,
      count_partial: 0,
      count_absentField: 0,
      integrity: 'cache_miss',
      integrity_samples: [
        { index: 0, cause: 'not_cached', id_dom: '"u1"', id_read: '"u1"', id_cached: null },
        { index: 1, cause: 'not_cached', id_dom: '"u2"', id_read: '"u2"', id_cached: null },
      ],
      integrity_causes: { not_cached: 2 },
      advanced_diff_cells: 0,
      advanced_diff_rows: 0,
      advanced_diff_columns: 0,
      advanced_diff_kinds: [],
      hidden_fields: 0,
      columns_hidden: 0,
      format: 'csv',
      licensed: false,
      license_id: null,
      duration: expect.any(Number),
      query: '1|WH|1|3/age|GT|NUM|2/00',
      scopeType: 'collection',
      scopeName: 'users',
      isTrial: false,
      stream: false,
      csv_flatten: false,
      json_layout: null,
      csv_delimiter: 'comma',
      document_path: false,
      document_times: false,
      timestamp_format: null,
      reference_format: null,
      json_types: false,
    })
  })

  it("advanced also overlays the Listen cache and does not use the editor capture values of the same document (the same when 'query-builder' is given explicitly)", async () => {
    const root = 'projects/demo/databases/(default)'
    extendDocumentById(cachedDocuments({ [`${root}/documents/users/u1`]: { name: 'kim-cached' } }))
    // A capture with other values under the same document name. Made by hand after the shape of a real result (name,
    // fields).
    seedRun({
      database: root,
      request: fixtureText('native-fx-types.request'),
      response: JSON.stringify([
        { results: [{ name: `${root}/documents/users/u1`, fields: { name: { stringValue: 'kim-capture' } } }] },
      ]),
    })
    setConsoleUrl({ query: '1|COU', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"kim"']], totalLabel: '1 - 1 / 1' })

    const { downloads, trackCalls } = await runExport({ license: LICENSE, surface: 'query-builder' })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(`${BOM}"Document ID","name"\n"u1","kim-cached"`)
    expect(trackCalls[0]?.props).toMatchObject({
      screen: 'firestore',
      query: '1|COU',
      count_cache: 1,
      count_noCache: 0,
      integrity: 'ok',
    })
  })
})

describe('value formats (2026-10-10)', () => {
  // By design: the timestamp and reference formats are for advanced only, and nothing applies to MongoDB-compatible
  // results.
  const FORMATS = { timestampFormat: 'unixMillis', referenceFormat: 'path' }

  function seedTypes(ids: string[]) {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-types.request'),
      response: pickedFxTypesResponse(ids),
    })
  }

  it('advanced Native: applies the chosen formats to timestamp and reference values of the response, leaves geopoints and numbers as they are, and the event has the two that were applied', async () => {
    // Four of the real `fx_types`, in response order (t13, t15, t04, t14).
    seedTypes(['t13_timestamp', 't14_geopoint', 't15_reference', 't04_int'])
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~4/4' })

    const { downloads, trackCalls } = await runExport({ license: LICENSE, format: 'json', options: FORMATS })

    expect(parseJsonExact(await onlyDownload(downloads).blob.text())).toEqual([
      { 'Document ID': '/fx_types/t13_timestamp', v: Date.UTC(2026, 7, 24, 4, 16, 9) },
      { 'Document ID': '/fx_types/t15_reference', v: 'fx_basic/b1' },
      { 'Document ID': '/fx_types/t04_int', v: 42 },
      { 'Document ID': '/fx_types/t14_geopoint', v: { latitude: 37.5665, longitude: 126.978 } },
    ])
    expect(trackCalls[0]?.props).toMatchObject({
      screen: 'firestore_editor',
      success: true,
      timestamp_format: 'unixMillis',
      reference_format: 'path',
    })
  })

  it('basic Native: applies nothing, so the text of the table stays as is even with chosen formats and both are null in the event', async () => {
    seedTypes(['t13_timestamp', 't15_reference'])
    setNativeEditorUrl()
    renderEditorPage({
      fields: ['v'],
      rows: [
        ['"/fx_types/t13_timestamp"', '2026년 8월 24일 오후 1시 16분 9초 UTC+9'],
        ['"/fx_types/t15_reference"', '.../fx_basic/b1'],
      ],
      totalLabel: '1~2/2',
    })

    const { downloads, trackCalls } = await runExport({ options: FORMATS })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
      `${BOM}"Document ID","v"\n` +
        '"/fx_types/t13_timestamp","2026년 8월 24일 오후 1시 16분 9초 UTC+9"\n' +
        '"/fx_types/t15_reference",".../fx_basic/b1"',
    )
    expect(trackCalls[0]?.props).toMatchObject({ plan: 'basic', timestamp_format: null, reference_format: null })
  })

  it('does not apply to MongoDB-compatible results: the same bytes as a file with the default formats, and both are null in the event', async () => {
    const run = async (options?: typeof FORMATS) => {
      resetPipelineRuns()
      seedFixture('mongo-fx-bson', MONGO_DB)
      setMongoUrl()
      renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })

      const { downloads, trackCalls } = await runExport({ license: LICENSE, format: 'json', options })

      return { text: await onlyDownload(downloads).blob.text(), props: trackCalls[0]?.props }
    }

    const plain = await run()
    const formatted = await run(FORMATS)

    expect(formatted.text).toBe(plain.text)
    expect(formatted.props).toMatchObject({ screen: 'firestore_mongo', timestamp_format: null, reference_format: null })
  })
})

describe('document time columns and CSV delimiter, 2026-10-10', () => {
  // The times are the createTime and updateTime that came with each result of the real `fx_types` response (`times` in
  // pipeline.ts). They are added only to advanced Native results.
  const CREATED = '2026-09-24T13:37:24.719366Z'

  function seedTypes(ids: string[]) {
    seedRun({
      database: NATIVE_DB,
      request: fixtureText('native-fx-types.request'),
      response: pickedFxTypesResponse(ids),
    })
  }

  it('advanced Native CSV: Create Time and Update Time right after Document ID (verbatim from the response), and the event has document_times: true', async () => {
    seedTypes(['t13_timestamp', 't04_int'])
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~2/2' })

    const { downloads, trackCalls } = await runExport({ license: LICENSE, options: { documentTimes: true } })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(
      `${BOM}"Document ID","Create Time","Update Time","v"\n` +
        `"/fx_types/t13_timestamp","${CREATED}","${CREATED}","2026-08-24T04:16:09Z"\n` +
        `"/fx_types/t04_int","${CREATED}","${CREATED}","42"`,
    )
    expect(trackCalls[0]?.props).toMatchObject({ screen: 'firestore_editor', success: true, document_times: true })
  })

  it('advanced Native JSON: they come after the path column and follow the timestamp format of the Values tab', async () => {
    seedTypes(['t04_int'])
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~1/1' })

    const { downloads } = await runExport({
      license: LICENSE,
      format: 'json',
      options: { documentTimes: true, documentPath: true, timestampFormat: 'unixMillis' },
    })
    const [row] = parseJsonExact(await onlyDownload(downloads).blob.text()) as Array<{ [key: string]: unknown }>
    const millis = Date.UTC(2026, 8, 24, 13, 37, 24, 719)

    expect(Object.keys(row ?? {})).toEqual(['Document ID', 'Document Path', 'Create Time', 'Update Time', 'v'])
    expect(row).toMatchObject({ 'Create Time': millis, 'Update Time': millis, v: 42 })
  })

  it('MongoDB-compatible and aggregation results have no times: the bytes are the same as with the setting off, and the event has document_times: false', async () => {
    const run = async (seed: () => void, options?: { documentTimes: boolean }) => {
      resetPipelineRuns()
      seed()

      const { downloads, trackCalls } = await runExport({ license: LICENSE, options })

      return { text: await onlyDownload(downloads).blob.text(), props: trackCalls[0]?.props }
    }
    const mongo = () => {
      seedFixture('mongo-fx-bson', MONGO_DB)
      setMongoUrl()
      renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })
    }
    const aggregate = () => {
      seedFixture('native-aggregate', NATIVE_DB)
      setNativeEditorUrl('/~2Ffx_basic')
      renderEditorPage({ identity: null, fields: ['active', 'n', 'total'], rows: [], totalLabel: '1~2/2' })
    }

    for (const seed of [mongo, aggregate]) {
      const plain = await run(seed, { documentTimes: false })
      const withTimes = await run(seed, { documentTimes: true })

      expect(withTimes.text).toBe(plain.text)
      expect(withTimes.props).toMatchObject({ success: true, document_times: false })
    }
  })

  it('basic Native: the text of the table stays as is even with the setting on, and document_times is false', async () => {
    seedTypes(['t04_int'])
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [['"/fx_types/t04_int"', '42']], totalLabel: '1~1/1' })

    const { downloads, trackCalls } = await runExport({ options: { documentTimes: true } })

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(`${BOM}"Document ID","v"\n"/fx_types/t04_int","42"`)
    expect(trackCalls[0]?.props).toMatchObject({ plan: 'basic', document_times: false })
  })

  it('CSV delimiter: with semicolon, both advanced and basic are separated by `;`, and the event has csv_delimiter: semicolon', async () => {
    seedTypes(['t04_int'])
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [['"/fx_types/t04_int"', '42']], totalLabel: '1~1/1' })

    const advanced = await runExport({ license: LICENSE, options: { csvDelimiter: 'semicolon' } })

    await expect(onlyDownload(advanced.downloads).blob.text()).resolves.toBe(
      `${BOM}"Document ID";"v"\n"/fx_types/t04_int";"42"`,
    )
    expect(advanced.trackCalls[0]?.props).toMatchObject({ csv_delimiter: 'semicolon' })

    const basic = await runExport({ options: { csvDelimiter: 'semicolon' } })

    await expect(onlyDownload(basic.downloads).blob.text()).resolves.toBe(
      `${BOM}"Document ID";"v"\n"/fx_types/t04_int";"42"`,
    )

    const json = await runExport({ license: LICENSE, format: 'json', options: { csvDelimiter: 'semicolon' } })

    expect(json.trackCalls[0]?.props).toMatchObject({ format: 'json', csv_delimiter: null })
  })
})
