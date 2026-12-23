/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { resetPipelineRuns, saveFirestorePipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { parseJsonExact } from '../entrypoints/app.content/firestore/value'
import {
  captureDownloads,
  flushAsync,
  renderEditorPage,
  renderFirestoreHook,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'
import type { StubLicense } from './helpers/firestoreApp'
import type { CutAnswer } from '../entrypoints/app.content/firestore/CutValuesDialog'
import { resetPageTranslation } from './helpers/pageTranslation'

// **This is a regression test.** It covers query editor export working from the run records of **the new run request**
// (`StreamPipelineRows`, 2026-12-14): it asserts onExport of useFirestoreApp('pipeline') at hook level. Runs of the old
// request are covered by useApp.pipeline.test.ts (not a single expected value in that file changed).
//
// That day the console moved editor runs to another request, so the run record stayed empty and advanced export only
// said "run the query again". The new response does not hold typed values but **the cells the console table draws**,
// and long values arrive truncated (see the header comment of firestore/pipelineCells.ts). This file checks:
//
// - advanced produces a file again: the values of top-level cells are the same as those exported from the old response
//   (ISO times, full reference paths, coordinate objects, integers over 2^53).
// - **If there are cut values, a dialog appears before the file is written and the user chooses** (the same day;
//   firestore/CutValuesDialog.tsx, here the tests answer the `cutPrompt` the hook exposes). When the originals are
//   chosen, only the truncated documents are read, once each, and restored to the originals of those documents
//   (firestore/pipelineOriginals.ts). "Don't show again" writes the choice to the settings (utils/cutValueOptions.ts),
//   and after that it does not ask. Values that could not be restored **go out truncated, and their number is reported
//   at the end** (`alert.cutValues`); only when the user chose to export as is there is no alert. The event carries the
//   remaining number `count_cut`, what happened (`cut_restore`) and what the dialog first said (`cut_prompt`).
// - **Type-preserving JSON is not produced**: timestamps and references inside maps and arrays come as strings, so it
//   could not be a file that keeps the types. Ordinary JSON goes out.
// - Whether the screen belongs to that run is decided by the result count alone, because for the new response the table
//   draws every chunk.
// - basic is unchanged (it scrapes the table). There is no alert and no `count_cut`.
//
// The fixtures (test/fixtures/stream-pipeline-rows/) are bodies captured that day. The messages have exactly the shape
// that `postPipelineRowsRun` of the interceptor sends.
//
// **What this does not prove**: whether in the real console the capture is from the same run as the table (the DOM is
// fake), and whether the background really fetches those documents (the reads are fake answers; the documents are real,
// read over the public REST API the same day).

const BOM = '﻿'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }

const PROJECT = 'firexport-test'
const NATIVE_DB = `projects/${PROJECT}/databases/enerprise-mode`
const MONGO_DB = `projects/${PROJECT}/databases/enter-mongo`

const RERUN_ALERT = 'Run the query again, then export. Firexport exports the results of the last run in this tab.'
const cutAlert = (count: number) =>
  `${count === 1 ? '1 value was' : `${count} values were`} exported cut short. The console’s query editor doesn’t send long values in full.`

function setNativeEditorUrl(dataPath = '/~2Ffx_types') {
  setConsoleUrl({ project: PROJECT, database: 'enerprise-mode', dataPath, view: 'editor-view', query: null })
}

function setMongoUrl() {
  setConsoleUrl({ project: PROJECT, database: 'enter-mongo', dataPath: '/~2Ffx_bson', query: null })
}

// In happy-dom import.meta.url is not a file path, so the file is read relative to process.cwd() (as in
// useApp.pipeline.test.ts).
function fixtureText(path: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/${path}`), 'utf8')
}

function pipelineOf(name: string): string {
  return JSON.parse(fixtureText(`stream-pipeline-rows/${name}.request.json`)).variables.structuredPipeline
}

const NATIVE_REQUEST = pipelineOf('native-fx-types')
const MONGO_REQUEST = pipelineOf('mongo-fx-bson')

/** One run of the new request: exactly the message the interceptor sends. */
function seedRows(
  name: string,
  database: string,
  over: { status?: number; text?: string | null; request?: string } = {},
) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: over.status ?? 200,
      // Without `request` it is a request with only a source (the real one of fx_types): a run in which the fields of
      // the results are those of the documents.
      firestorePipelineRequest: over.request ?? (database === MONGO_DB ? MONGO_REQUEST : NATIVE_REQUEST),
      firestorePipelineText: 'text' in over ? over.text : fixtureText(`stream-pipeline-rows/${name}.response.json`),
      firestorePipelineRows: true,
    },
    {} as any,
  )
}

/** One run of the old request (`executePipeline`): the old capture of the same collection. */
function seedOld(name: string, database: string) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: fixtureText(`execute-pipeline/${name}.request.json`),
      firestorePipelineText: fixtureText(`execute-pipeline/${name}.response.json`),
    },
    {} as any,
  )
}

// happy-dom (20.x) does not implement window.alert, so it is planted with stubGlobal and restored in afterEach.
function spyAlert() {
  const spy = vi.fn()
  vi.stubGlobal('alert', spy)
  return spy
}

function onlyDownload(downloads: Array<{ filename: string; blob: Blob }>) {
  expect(downloads).toHaveLength(1)

  const [download] = downloads

  if (!download) {
    throw new Error('no download')
  }

  return download
}

/** What the cut values dialog said: the two numbers the user saw, and whether access was granted. */
type ShownPrompt = { values: number; documents: number; access: 'ready' | 'permission' }

/**
 * One export. If the cut values dialog appears (`cutPrompt`), it is answered with `cut`; the default is [Export with
 * originals] without "Don't show again". The dialogs that appeared are returned in `prompts` (an empty array if none
 * did). The dialog component itself (text, buttons, getting access) is covered by test/cutValuesDialog.render.test.tsx.
 */
async function runExport({
  license = LICENSE,
  format = 'csv',
  options,
  cut = { choice: 'originals', remember: false },
}: {
  license?: StubLicense | null
  format?: 'csv' | 'json'
  options?: { [key: string]: unknown }
  cut?: CutAnswer
} = {}) {
  if (options) {
    await fakeBrowser.storage.local.set({ exportOptions: options })
  }

  const trackCalls = stubBackground({ license })
  const downloads = captureDownloads()
  const alerts = spyAlert()
  const hook = await renderFirestoreHook('pipeline')
  const prompts: ShownPrompt[] = []
  let exporting: Promise<void> = Promise.resolve()

  await act(async () => {
    exporting = hook.current().onExport({ format })
  })
  await flushAsync()

  const prompt = hook.current().cutPrompt

  if (prompt !== null) {
    prompts.push({ values: prompt.values, documents: prompt.documents, access: prompt.access })

    await act(async () => {
      prompt.answer(cut)
    })
  }

  await act(async () => {
    await exporting
  })
  await flushAsync()

  // Answering removes the dialog. If it stayed, the next export would be blocked.
  expect(hook.current().cutPrompt).toBeNull()
  await hook.unmount()

  return { trackCalls, downloads, alerts, prompts }
}

/** Finds a line of the CSV by document ID. */
function lineOf(lines: string[], id: string): string | undefined {
  return lines.find((line) => line.startsWith(`"/fx_types/${id}"`) || line.startsWith(`"/zz_cell_probe/${id}"`))
}

beforeEach(() => {
  fakeBrowser.reset()
  resetPipelineRuns()
  resetDocumentById()
  resetPageTranslation()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('advanced: produces a file from a run of the new request', () => {
  it('fx_types CSV with 23 results: the values are the same as from the old response (ISO times, full reference paths, coordinate objects, integers over 2^53)', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, alerts, trackCalls } = await runExport()

    const lines = (await onlyDownload(downloads).blob.text()).split('\n')

    expect(lines[0]).toBe(
      `${BOM}"Document ID","f_array","f_bool","f_bytes","f_double","f_geo","f_int","f_map","f_null","f_ref","f_string","f_ts","v"`,
    )
    expect(lines).toHaveLength(24)

    const v = (id: string) => lineOf(lines, id)?.split(',').slice(12).join(',')

    expect(v('t07_int_big')).toBe('"9007199254740993"')
    expect(v('t13_timestamp')).toBe('"2026-08-24T04:16:09Z"')
    expect(v('t15_reference')).toBe(`"${NATIVE_DB}/documents/fx_basic/b1"`)
    expect(v('t14_geopoint')).toBe('"{""latitude"":37.5665,""longitude"":126.978}"')
    expect(v('t16_bytes')).toBe('"ZmlyZXhwb3J0"')
    expect(v('t08_double')).toBe('"3.14159"')
    expect(v('t09_double_zero')).toBe('"0"')
    expect(v('t12_null')).toBe('"null"')
    expect(v('t17_array_flat')).toBe('"[""a"",1,true]"')
    expect(v('t22_map_deep')).toBe('"{""a"":{""b"":{""c"":""deep""}}}"')
    expect(v('t03_string_long')).toBe(`"${'가'.repeat(300)}"`)

    // There are no cut values: no alert, and the event carries "counted, 0".
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls[0]?.props).toMatchObject({
      success: true,
      plan: 'advanced',
      screen: 'firestore_editor',
      count_table: 23,
      count_expected: 23,
      count_missing: 0,
      count_cache: 23,
      count_cut: 0,
      integrity: 'ok',
      json_types: false,
    })
  })

  it('the lines are the same as in the file from the old response, for every document unchanged since then (only the key order of maps differs)', async () => {
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    seedOld('native-fx-types', NATIVE_DB)
    const before = (await onlyDownload((await runExport()).downloads).blob.text()).split('\n')

    seedRows('native-fx-types', NATIVE_DB)
    const after = (await onlyDownload((await runExport()).downloads).blob.text()).split('\n')

    // t23 is a document whose seed values were changed by hand after 2026-09-24. In t19 and t20 the key order of the
    // map differs: the old response has the wire order, the new one the order the console printed (by name). The values
    // are the same.
    const skipped = ['t23_all_in_one', 't19_array_of_maps', 't20_map']
    const comparable = (lines: string[]) =>
      lines.filter((line) => !skipped.some((id) => line.includes(`/${id}"`))).sort()

    expect(comparable(after)).toHaveLength(21)
    expect(comparable(after)).toEqual(comparable(before))
    expect(lineOf(after, 't20_map')).toContain('"{""a"":""x"",""b"":2}"')
    expect(lineOf(before, 't20_map')).toContain('"{""b"":2,""a"":""x""}"')
  })

  it('JSON: top-level cells have their types, and an integer over 2^53 keeps its original digits', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads } = await runExport({ format: 'json' })
    const text = await onlyDownload(downloads).blob.text()
    const parsed = parseJsonExact(text) as Array<{ [key: string]: unknown }>
    const byId = Object.fromEntries(parsed.map((entity) => [String(entity['Document ID']).split('/').at(-1), entity.v]))

    expect(text).toContain('"v": 9007199254740993')
    expect(byId).toMatchObject({
      t01_string: '보통 문자열',
      t02_string_empty: '',
      t04_int: 42,
      // The seed value is 3.14159. Written as a literal, the linter says to replace it with Math.PI.
      t08_double: Number('3.14159'),
      t10_bool_true: true,
      t12_null: null,
      t13_timestamp: '2026-08-24T04:16:09Z',
      t14_geopoint: { latitude: 37.5665, longitude: 126.978 },
      t15_reference: `${NATIVE_DB}/documents/fx_basic/b1`,
      t16_bytes: 'ZmlyZXhwb3J0',
      t18_array_empty: [],
      t21_map_empty: {},
    })
  })

  it('value formats and document time columns are applied as before: top-level timestamps and references, and createTime and updateTime of the response', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport({
      options: { timestampFormat: 'unixMillis', referenceFormat: 'path', documentTimes: true },
    })
    const lines = (await onlyDownload(downloads).blob.text()).split('\n')

    expect(lines[0]?.startsWith(`${BOM}"Document ID","Create Time","Update Time",`)).toBe(true)
    expect(lineOf(lines, 't13_timestamp')?.endsWith(`,"${Date.parse('2026-08-24T04:16:09Z')}"`)).toBe(true)
    expect(lineOf(lines, 't15_reference')?.endsWith(',"fx_basic/b1"')).toBe(true)
    // The time columns follow the chosen timestamp format too (as before): `2026-09-24T13:37:24.719366Z` of the
    // response.
    const created = Date.parse('2026-09-24T13:37:24.719Z')

    expect(lineOf(lines, 't04_int')?.startsWith(`"/fx_types/t04_int","${created}","${created}",`)).toBe(true)
    expect(trackCalls[0]?.props).toMatchObject({
      timestamp_format: 'unixMillis',
      reference_format: 'path',
      document_times: true,
    })
  })

  it('aggregation results go out with only the fields, without an identifying column', async () => {
    seedRows('native-aggregate', NATIVE_DB)
    setNativeEditorUrl('/~2Ffx_basic')
    renderEditorPage({ identity: null, fields: ['n'], rows: [], totalLabel: '1~1/1' })

    const { downloads } = await runExport()

    await expect(onlyDownload(downloads).blob.text()).resolves.toBe(`${BOM}"n"\n"6"`)
  })

  it('120 results that came out of order all go out in the order of the console table, which shows `1~50/120`', async () => {
    seedRows('native-fx-paging-out-of-order', NATIVE_DB)
    setNativeEditorUrl('/~2Ffx_paging')
    renderEditorPage({ fields: ['label', 'n', 'page'], rows: [], totalLabel: '1~50/120' })

    const { downloads, trackCalls } = await runExport()
    const lines = (await onlyDownload(downloads).blob.text()).split('\n')

    expect(lines).toHaveLength(121)
    expect(new Set(lines.slice(1).map((line) => line.split(',')[0])).size).toBe(120)
    expect(trackCalls[0]?.props).toMatchObject({ count_table: 120, count_expected: 120, count_cut: 0, integrity: 'ok' })
  })

  describe('MongoDB-compatible mode', () => {
    it.each(['json', 'csv'] as const)(
      'the %s file is identical to the character to the one from the old response: real fx_bson',
      async (format) => {
        setMongoUrl()
        renderEditorPage({ identity: '__id', fields: ['b'], rows: [], totalLabel: '1~1/1' })

        seedOld('mongo-fx-bson', MONGO_DB)
        const before = await onlyDownload((await runExport({ format })).downloads).blob.text()

        seedRows('mongo-fx-bson', MONGO_DB)
        const { downloads, trackCalls } = await runExport({ format })
        const after = await onlyDownload(downloads).blob.text()

        expect(after).toBe(before)
        expect(trackCalls[0]?.props).toMatchObject({ screen: 'firestore_mongo', success: true, count_cut: 0 })
      },
    )
  })
})

describe('values the console did not send in full: go out truncated, and their number is reported', () => {
  it('the file goes out and there is one alert: 10 values in the 20 real zz_cell_probe documents', async () => {
    seedRows('native-cells', NATIVE_DB)
    setNativeEditorUrl('/~2Fzz_cell_probe')
    renderEditorPage({ fields: ['s'], rows: [], totalLabel: '1~20/20' })

    const { downloads, alerts, trackCalls } = await runExport({ format: 'json' })
    const parsed = parseJsonExact(await onlyDownload(downloads).blob.text()) as Array<{ [key: string]: unknown }>
    const byId = Object.fromEntries(parsed.map((entity) => [String(entity['Document ID']).split('/').at(-1), entity]))

    expect(parsed).toHaveLength(20)
    // A string of 500,000 characters: the first 500 characters and the `...` of the console.
    expect(byId.c07_string_500k?.s).toBe(`${'e'.repeat(500)}...`)
    // An array that is too large: the marker the console sent, as is.
    expect(byId.c14_big_containers?.a).toEqual({ __unknown__: 'Array is too large to display' })
    expect(byId.c13_vector?.v).toBe('vector<3>')

    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(10))
    // The console's account is not connected: nothing was read, and the event carries the reason.
    expect(trackCalls[0]?.props).toMatchObject({
      success: true,
      count_table: 20,
      count_cut: 10,
      integrity: 'ok',
      cut_restore: 'no_account',
      count_cut_restored: 0,
      count_cut_reads: 0,
    })
  })

  it('the same goes for CSV', async () => {
    seedRows('native-cells', NATIVE_DB)
    setNativeEditorUrl('/~2Fzz_cell_probe')
    renderEditorPage({ fields: ['s'], rows: [], totalLabel: '1~20/20' })

    const { downloads, alerts } = await runExport()

    expect((await onlyDownload(downloads).blob.text()).split('\n').length).toBeGreaterThan(20)
    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(10))
  })

  it('uses the singular for one', () => {
    expect(cutAlert(1)).toBe(
      '1 value was exported cut short. The console’s query editor doesn’t send long values in full.',
    )
  })

  it('basic is unchanged: scrapes the table, without an alert or `count_cut`', async () => {
    seedRows('native-cells', NATIVE_DB)
    setNativeEditorUrl('/~2Fzz_cell_probe')
    renderEditorPage({ fields: ['s'], rows: [['"/zz_cell_probe/c20_empty_doc"', '']], totalLabel: '1~1/1' })

    const { downloads, alerts, trackCalls } = await runExport({ license: null })

    expect(downloads).toHaveLength(1)
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls[0]?.props).toMatchObject({ plan: 'basic', success: true })
    expect(Object.hasOwn(trackCalls[0]?.props ?? {}, 'count_cut')).toBe(false)
  })

  it('a run of the old request has no `count_cut`: not counted is different from 0', async () => {
    seedOld('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { trackCalls, alerts } = await runExport()

    expect(trackCalls[0]?.props).toMatchObject({ success: true, count_table: 23 })
    expect(Object.hasOwn(trackCalls[0]?.props ?? {}, 'count_cut')).toBe(false)
    expect(alerts).not.toHaveBeenCalled()
  })
})

describe('restores cut values to the originals of the documents: the 15 real zz_cut_more documents', () => {
  /** The text in the background's connection list. It is compared with the console's meta in lower case. */
  const ACCOUNT = 'Dev.User@Example.com'
  const CUT_MORE = pipelineOf('native-cut-more')
  const DOCUMENTS: Array<{ name: string; updateTime: string; fields: { [key: string]: any } }> = JSON.parse(
    fixtureText('stream-pipeline-rows/native-cut-more.documents.json'),
  ).documents
  /** The 21 cut values of that run are in 13 documents: the two numbers the dialog states. */
  const READY: ShownPrompt = { values: 21, documents: 13, access: 'ready' }

  type Read = {
    account?: string
    target: { projectId: string; databaseId: string }
    request: { op: string; path: string; [key: string]: unknown }
  }
  type Envelope = { data: unknown } | { error: { name: string; message: string } }
  type Connection = { account: string; scopes: string[]; expiresAt: number | null; signedIn: boolean }

  const googleError = (code: string, detail: string): Envelope => ({
    error: { name: 'GoogleApiError', message: `${code}: ${detail}` },
  })

  /** Answers with the real documents. `NOT_FOUND` for a path that does not exist. */
  const readDocument = (read: Read): Envelope => {
    const name = `projects/${read.target.projectId}/databases/${read.target.databaseId}/documents/${read.request.path}`
    const found = DOCUMENTS.find((candidate) => candidate.name === name)

    return found ? { data: { account: read.account, result: found } } : googleError('NOT_FOUND', 'Document not found')
  }

  function signInConsole(email: string) {
    const meta = document.createElement('meta')

    meta.name = 'fbc-profile-acct'
    meta.content = email
    document.head.append(meta)
  }

  /**
   * Stands in for two Google messages of the background: `googleConnections` and `firestoreRead`. Call it **before
   * `runExport`**: listeners are called in the order they were registered and the first answer wins (stubBackground
   * answers unknown messages with `{ data: null }`, which is why the answers are synchronous). `asked` is how many
   * times the connection list was asked for.
   */
  function stubGoogle({
    connections = [{ account: ACCOUNT, scopes: ['firestore'], expiresAt: null, signedIn: true }],
    available = true,
    answer = readDocument,
  }: {
    connections?: Connection[]
    available?: boolean
    answer?: (read: Read) => Envelope
  } = {}): Read[] & { asked: number } {
    const reads: Read[] & { asked: number } = Object.assign([], { asked: 0 })

    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (message?.type === 'googleConnections') {
        reads.asked += 1
        sendResponse({ data: { available, connections } })
        return true
      }

      if (message?.type === 'firestoreRead') {
        reads.push(message.data)
        sendResponse(answer(message.data))
        return true
      }

      return undefined
    })

    return reads
  }

  function setUp({ request = CUT_MORE, response = 'native-cut-more' }: { request?: string; response?: string } = {}) {
    seedRows(response, NATIVE_DB, { request })
    setNativeEditorUrl('/~2Fzz_cut_more')
    renderEditorPage({ fields: ['case', 'v'], rows: [], totalLabel: '1~15/15' })
  }

  async function exported({ format = 'json', cut }: { format?: 'json' | 'csv'; cut?: CutAnswer } = {}) {
    const { downloads, alerts, trackCalls, prompts } = await runExport({ format, ...(cut ? { cut } : {}) })
    const text = await onlyDownload(downloads).blob.text()
    const parsed = format === 'json' ? (parseJsonExact(text) as Array<{ [key: string]: any }>) : []
    const byId = Object.fromEntries(parsed.map((entity) => [String(entity['Document ID']).split('/').at(-1), entity]))

    return { text, byId, alerts, prompts, props: trackCalls[0]?.props ?? {} }
  }

  const original = (id: string) => {
    const found = DOCUMENTS.find((candidate) => candidate.name.endsWith(`/${id}`))

    if (!found) {
      throw new Error(`no document ${id}`)
    }

    return found.fields
  }

  const storedCutOptions = async () => (await fakeBrowser.storage.local.get('cutValueOptions')).cutValueOptions

  beforeEach(() => {
    // A build with the Google access feature (`identity` in the manifest; `hasGoogleApiPermission` in
    // utils/googleApi.ts).
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ permissions: ['identity'] } as any)
  })

  afterEach(() => {
    for (const meta of document.head.querySelectorAll('meta[name="fbc-profile-acct"]')) {
      meta.remove()
    }
  })

  it('the dialog states the two numbers, and when the originals are chosen the 13 truncated documents are read once each and exported as originals, without an alert', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp()

    const { byId, alerts, props, prompts } = await exported()

    expect(prompts).toEqual([READY])

    // Strings: 600 Korean characters, and an emoji cut inside its surrogate pair.
    expect(byId.m14_korean_600?.v).toBe(original('m14_korean_600').v.stringValue)
    expect(byId.m14_korean_600?.v).toHaveLength(600)
    expect(byId.m01_surrogate_split?.v).toBe('a'.repeat(499) + '😀'.repeat(10))
    // An array that did not come because it is too large, a blob, and a vector.
    expect(byId.m06_many_cuts?.c).toHaveLength(2000)
    expect(byId.m06_many_cuts?.b).toBe(original('m06_many_cuts').b.bytesValue)
    expect(byId.m06_many_cuts?.e).toEqual({ __type__: '__vector__', value: [1, 2, 3, 4] })
    // A vector inside a map and a long text inside a map.
    expect(byId.m05_nested_vector?.v).toEqual({ label: 'x', vec: { __type__: '__vector__', value: [0.1, 0.2, 0.3] } })
    expect(byId.m15_nested_types?.v.long).toHaveLength(600)
    // Only the truncated places change: a timestamp inside a map stays the text the console sent.
    expect(byId.m15_nested_types?.v.time).toBe('2026-01-02T03:04:05.123456Z')
    // Documents that are not truncated stay as they are.
    expect(byId.m12_plain?.v).toBe('plain')

    expect(alerts).not.toHaveBeenCalled()
    expect(props).toMatchObject({
      success: true,
      plan: 'advanced',
      count_table: 15,
      count_cut: 0,
      integrity: 'ok',
      cut_restore: 'restored',
      count_cut_restored: 21,
      count_cut_reads: 13,
      cut_prompt: 'ready',
    })

    // One read per truncated document: with the project and database of the URL, the account as written in the list,
    // and the whole document (no mask, no read time).
    expect(reads).toHaveLength(13)
    expect(new Set(reads.map((read) => read.request.path)).size).toBe(13)

    for (const read of reads) {
      expect(read).toEqual({
        account: ACCOUNT,
        target: { projectId: PROJECT, databaseId: 'enerprise-mode' },
        request: { op: 'getDocument', path: expect.stringMatching(/^zz_cut_more\/m\d\d_/) },
      })
    }

    expect(reads.map((read) => read.request.path)).not.toContain('zz_cut_more/m12_plain')
    expect(reads.map((read) => read.request.path)).not.toContain('zz_cut_more/m08_dots_string')
    // "Don't show again" was not turned on, so the setting is unchanged.
    await expect(storedCutOptions()).resolves.toBeUndefined()
  })

  it('the originals go out in CSV too', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    stubGoogle()
    setUp()

    const { text, alerts, props } = await exported({ format: 'csv' })

    expect(text).toContain(`"${original('m14_korean_600').v.stringValue}"`)
    expect(text).not.toContain('Array is too large to display')
    expect(alerts).not.toHaveBeenCalled()
    expect(props).toMatchObject({ count_cut: 0, cut_restore: 'restored' })
  })

  it('when export as is is chosen, reads nothing and exports truncated, without an alert because it was a choice', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp()

    const { byId, alerts, props, prompts } = await exported({ cut: { choice: 'as_is', remember: false } })

    expect(prompts).toEqual([READY])
    expect(reads).toHaveLength(0)
    expect(byId.m14_korean_600?.v).toHaveLength(503)
    expect(byId.m06_many_cuts?.c).toEqual({ __unknown__: 'Array is too large to display' })
    expect(alerts).not.toHaveBeenCalled()
    expect(props).toMatchObject({
      success: true,
      count_cut: 21,
      cut_restore: 'declined',
      count_cut_restored: 0,
      count_cut_reads: 0,
      cut_prompt: 'ready',
    })
    await expect(storedCutOptions()).resolves.toBeUndefined()
  })

  it('when the dialog is dismissed, no file goes out and nothing is read', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp()

    const { downloads, alerts, trackCalls, prompts } = await runExport({ cut: { choice: 'cancel', remember: false } })

    expect(prompts).toEqual([READY])
    expect(downloads).toHaveLength(0)
    expect(reads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'canceled', cut_prompt: 'ready' })
    expect(Object.hasOwn(trackCalls[0]?.props ?? {}, 'cut_restore')).toBe(false)
  })

  it('choosing the originals with "Don\'t show again" sets the setting to "Always", and from then on it reads without asking', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp()

    const first = await exported({ cut: { choice: 'originals', remember: true } })

    expect(first.prompts).toEqual([READY])
    expect(first.props).toMatchObject({ cut_restore: 'restored', cut_prompt: 'ready' })
    await expect(storedCutOptions()).resolves.toEqual({ originals: 'always' })
    expect(reads).toHaveLength(13)

    const second = await exported()

    expect(second.prompts).toEqual([])
    expect(second.byId.m14_korean_600?.v).toHaveLength(600)
    expect(second.alerts).not.toHaveBeenCalled()
    expect(second.props).toMatchObject({ count_cut: 0, cut_restore: 'restored', count_cut_reads: 13 })
    expect(Object.hasOwn(second.props, 'cut_prompt')).toBe(false)
    expect(reads).toHaveLength(26)
  })

  it('choosing as is with "Don\'t show again" sets the setting to "Never", and from then on it neither asks, reads nor alerts', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp()

    const first = await exported({ cut: { choice: 'as_is', remember: true } })

    expect(first.prompts).toEqual([READY])
    await expect(storedCutOptions()).resolves.toEqual({ originals: 'never' })

    const asked = reads.asked
    const second = await exported()

    expect(second.prompts).toEqual([])
    expect(second.byId.m14_korean_600?.v).toHaveLength(503)
    expect(second.alerts).not.toHaveBeenCalled()
    expect(second.props).toMatchObject({ count_cut: 21, cut_restore: 'off', count_cut_restored: 0, count_cut_reads: 0 })
    expect(Object.hasOwn(second.props, 'cut_prompt')).toBe(false)
    expect(reads).toHaveLength(0)
    // It does not ask for the connection list either.
    expect(reads.asked).toBe(asked)
  })

  // When a Free user changes the active project, the background sets this setting back to the default (`ask`)
  // (2026-12-15). The receiving side is covered by google.message.test.ts: it writes `{ originals: 'ask' }` with the
  // same setter as Save in the popup. This case checks **whether an open tab follows without a refresh**: only the
  // value in storage is changed while the hook stays mounted (runExport mounts the hook anew for each export, so it
  // cannot show this).
  it('when the setting goes back from "Always" to the default, an open tab asks again right away', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    await fakeBrowser.storage.local.set({ cutValueOptions: { originals: 'always' } })
    setUp()
    stubBackground({ license: LICENSE })
    captureDownloads()
    spyAlert()

    const hook = await renderFirestoreHook('pipeline')
    let exporting: Promise<void> = Promise.resolve()

    // "Always": it reads without asking.
    await act(async () => {
      exporting = hook.current().onExport({ format: 'json' })
    })
    await flushAsync()

    expect(hook.current().cutPrompt).toBeNull()

    await act(async () => {
      await exporting
    })
    await flushAsync()

    expect(reads).toHaveLength(13)

    await act(async () => {
      await fakeBrowser.storage.local.set({ cutValueOptions: { originals: 'ask' } })
    })
    await flushAsync()

    await act(async () => {
      exporting = hook.current().onExport({ format: 'json' })
    })
    await flushAsync()

    const prompt = hook.current().cutPrompt

    expect(prompt).toMatchObject(READY)
    // It does not read while asking.
    expect(reads).toHaveLength(13)

    await act(async () => {
      prompt?.answer({ choice: 'cancel', remember: false })
    })
    await act(async () => {
      await exporting
    })
    await flushAsync()

    expect(hook.current().cutPrompt).toBeNull()
    expect(reads).toHaveLength(13)
    await hook.unmount()
  })

  it('does not write the setting when dismissed', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    stubGoogle()
    setUp()

    await runExport({ cut: { choice: 'cancel', remember: true } })

    await expect(storedCutOptions()).resolves.toBeUndefined()
  })

  it('documents changed or deleted after the run go out truncated, and only the remaining number is reported', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle({
      answer: (read) => {
        if (read.request.path === 'zz_cut_more/m06_many_cuts') {
          return googleError('NOT_FOUND', 'Document not found')
        }

        // The value is the same and only the version differs: a document in which another field changed after the run.
        if (read.request.path === 'zz_cut_more/m14_korean_600') {
          const name = `${NATIVE_DB}/documents/zz_cut_more/m14_korean_600`
          const changed = { name, fields: original('m14_korean_600'), updateTime: '2026-12-14T15:00:00.000001Z' }

          return { data: { account: read.account, result: changed } }
        }

        return readDocument(read)
      },
    })
    setUp()

    const { byId, alerts, props } = await exported()

    expect(byId.m14_korean_600?.v).toHaveLength(503)
    expect(byId.m06_many_cuts?.c).toEqual({ __unknown__: 'Array is too large to display' })
    expect(byId.m13_map_two_arrays?.v.a).toHaveLength(1000)
    // The four of m06 + the one of m14.
    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(5))
    expect(props).toMatchObject({ count_cut: 5, cut_restore: 'partial', count_cut_restored: 16, count_cut_reads: 13 })
    expect(reads).toHaveLength(13)
  })

  it('when a read is refused, reads no more and exports truncated: the file goes out and the number is reported', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle({ answer: () => googleError('PERMISSION_DENIED', 'Missing or insufficient permissions.') })
    setUp()
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const { byId, alerts, props } = await exported()

    expect(byId.m14_korean_600?.v).toHaveLength(503)
    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
    expect(props).toMatchObject({ success: true, count_cut: 21, cut_restore: 'failed', count_cut_restored: 0 })
    // At most the six sent at once. The remaining seven are not sent.
    expect(reads.length).toBeLessThanOrEqual(6)
    expect(props.count_cut_reads).toBe(reads.length)
  })

  describe('no Google access: the dialog says that access is needed', () => {
    const NEEDS: ShownPrompt = { values: 21, documents: 13, access: 'permission' }
    const without: Array<[string, Connection[]]> = [
      [
        'only another account in the list',
        [{ account: 'other@example.com', scopes: ['firestore'], expiresAt: null, signedIn: true }],
      ],
      [
        'that account has no Firestore access',
        [{ account: ACCOUNT, scopes: ['identitytoolkit'], expiresAt: null, signedIn: true }],
      ],
      ['no account is connected', []],
    ]

    it.each(without)(
      '%s: when export as is is chosen, reads nothing and does not alert',
      async (_label, connections) => {
        signInConsole(ACCOUNT.toLowerCase())
        const reads = stubGoogle({ connections })
        setUp()

        const { byId, alerts, props, prompts } = await exported({ cut: { choice: 'as_is', remember: false } })

        expect(prompts).toEqual([NEEDS])
        expect(reads).toHaveLength(0)
        expect(byId.m14_korean_600?.v).toHaveLength(503)
        expect(alerts).not.toHaveBeenCalled()
        expect(props).toMatchObject({ count_cut: 21, cut_restore: 'declined', cut_prompt: 'permission' })
      },
    )

    it('the dialog appears without access even when the setting is "Always": it can read only once access is granted', async () => {
      await fakeBrowser.storage.local.set({ cutValueOptions: { originals: 'always' } })
      signInConsole(ACCOUNT.toLowerCase())
      const reads = stubGoogle({ connections: [] })
      setUp()

      const { alerts, props, prompts } = await exported({ cut: { choice: 'as_is', remember: false } })

      expect(prompts).toEqual([NEEDS])
      expect(reads).toHaveLength(0)
      expect(alerts).not.toHaveBeenCalled()
      expect(props).toMatchObject({ cut_restore: 'declined', cut_prompt: 'permission' })
      // "Don't show again" left off does not change the setting.
      await expect(storedCutOptions()).resolves.toEqual({ originals: 'always' })
    })

    it('when the answer is originals but there is still no account to read with (disconnected in the meantime), reads nothing, exports truncated and reports the number', async () => {
      signInConsole(ACCOUNT.toLowerCase())
      const reads = stubGoogle({ connections: [] })
      setUp()

      const { byId, alerts, props, prompts } = await exported()

      expect(prompts).toEqual([NEEDS])
      expect(reads).toHaveLength(0)
      expect(byId.m14_korean_600?.v).toHaveLength(503)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
      expect(props).toMatchObject({ count_cut: 21, cut_restore: 'no_account', cut_prompt: 'permission' })
    })
  })

  describe('no way to get access: exports truncated as before without a dialog, and reports the number', () => {
    it('the account of the console cannot be read', async () => {
      const reads = stubGoogle()
      setUp()

      const { byId, alerts, props, prompts } = await exported()

      expect(prompts).toEqual([])
      expect(reads).toHaveLength(0)
      expect(byId.m14_korean_600?.v).toHaveLength(503)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
      expect(props).toMatchObject({ success: true, count_cut: 21, cut_restore: 'no_account', count_cut_reads: 0 })
      expect(Object.hasOwn(props, 'cut_prompt')).toBe(false)
    })

    it('this build cannot sign in with Google (available is false)', async () => {
      signInConsole(ACCOUNT.toLowerCase())
      const reads = stubGoogle({ available: false })
      setUp()

      const { alerts, props, prompts } = await exported()

      expect(prompts).toEqual([])
      expect(reads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
      expect(props).toMatchObject({ cut_restore: 'no_account' })
    })

    it('the manifest of this build has no `identity`: does not even ask for the connection list', async () => {
      vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ permissions: [] } as any)
      signInConsole(ACCOUNT.toLowerCase())
      const reads = stubGoogle()
      setUp()

      const { alerts, props, prompts } = await exported()

      expect(prompts).toEqual([])
      expect(reads.asked).toBe(0)
      expect(reads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
      expect(props).toMatchObject({ cut_restore: 'no_account' })
    })
  })

  it('a run that went through `select` restores only strings and blobs, which their content confirms: the version is unknown', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp({ request: pipelineOf('native-cut-more-select'), response: 'native-cut-more-select' })

    const { byId, alerts, props, prompts } = await exported()

    expect(prompts).toEqual([{ values: 14, documents: reads.length, access: 'ready' }])
    expect(byId.m14_korean_600?.v).toHaveLength(600)
    expect(byId.m06_many_cuts?.a).toBe(original('m06_many_cuts').a.stringValue)
    // The map that did not come and the vector stay as they are.
    expect(byId.m13_map_two_arrays?.v).toEqual({ __unknown__: 'Map is too large to display' })
    expect(byId.m06_many_cuts?.e).toBe('vector<4>')
    expect(byId.m05_nested_vector?.v.vec).toBe('vector<3>')
    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(3))
    expect(props).toMatchObject({
      count_cut: 3,
      cut_restore: 'partial',
      count_cut_restored: 11,
      count_cut_reads: reads.length,
    })
    expect(reads.length).toBeGreaterThan(0)
  })

  it('a run that mixes in computed fields neither asks nor reads: it could overwrite them with stored values of the same name', async () => {
    const pipeline = JSON.parse(CUT_MORE)

    pipeline.pipeline.stages.push({
      name: 'add_fields',
      options: {},
      args: [
        { mapValue: { fields: { v: { functionValue: { name: 'to_upper', args: [{ fieldReferenceValue: 'v' }] } } } } },
      ],
    })
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    setUp({ request: JSON.stringify(pipeline) })

    const { byId, alerts, props, prompts } = await exported()

    expect(prompts).toEqual([])
    expect(reads.asked).toBe(0)
    expect(reads).toHaveLength(0)
    expect(byId.m14_korean_600?.v).toHaveLength(503)
    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
    expect(props).toMatchObject({ count_cut: 21, cut_restore: 'not_documents', count_cut_reads: 0 })
  })

  // The request is the real one of fx_bson (a single `iql` stage). **A MongoDB-compatible response with cut values has
  // never been measured**, so a real Native response is attached to that request. This checks one thing: a run whose
  // stage is `iql` does not ask even when cut values are counted (the branch chosen on 2026-12-14: export truncated
  // without a dialog and only report the number). The document names in the response are replaced with ones of that
  // database: with names of another database it would be "0 documents to read" for that reason alone and would not go
  // through this branch.
  it('MongoDB-compatible results neither ask nor read: exported truncated, with only the number reported', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()

    seedRows('native-cut-more', MONGO_DB, {
      text: fixtureText('stream-pipeline-rows/native-cut-more.response.json').replaceAll(
        'databases/enerprise-mode/',
        'databases/enter-mongo/',
      ),
    })
    setMongoUrl()
    renderEditorPage({ identity: '__id', fields: ['case', 'v'], rows: [], totalLabel: '1~15/15' })

    const { downloads, alerts, trackCalls, prompts } = await runExport({ format: 'json' })
    const parsed = parseJsonExact(await onlyDownload(downloads).blob.text()) as Array<{ [key: string]: unknown }>

    expect(prompts).toEqual([])
    expect(reads.asked).toBe(0)
    expect(reads).toHaveLength(0)
    expect(parsed).toHaveLength(15)
    expect(alerts).toHaveBeenCalledExactlyOnceWith(cutAlert(21))
    expect(trackCalls[0]?.props).toMatchObject({
      screen: 'firestore_mongo',
      success: true,
      count_cut: 21,
      cut_restore: 'not_documents',
      count_cut_restored: 0,
      count_cut_reads: 0,
    })
  })

  it('a run without cut values neither shows the dialog nor asks for the account', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const asked: string[] = []

    fakeBrowser.runtime.onMessage.addListener((message: any) => {
      asked.push(message?.type)
      return undefined
    })
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { trackCalls, alerts, prompts } = await runExport()

    expect(prompts).toEqual([])
    expect(asked).not.toContain('googleConnections')
    expect(asked).not.toContain('firestoreRead')
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls[0]?.props).toMatchObject({ count_cut: 0 })
    expect(Object.hasOwn(trackCalls[0]?.props ?? {}, 'cut_restore')).toBe(false)
  })

  it('basic neither asks nor reads: it scrapes the table', async () => {
    signInConsole(ACCOUNT.toLowerCase())
    const reads = stubGoogle()
    seedRows('native-cut-more', NATIVE_DB, { request: CUT_MORE })
    setNativeEditorUrl('/~2Fzz_cut_more')
    renderEditorPage({
      fields: ['case', 'v'],
      rows: [['"/zz_cut_more/m12_plain"', 'plain', 'plain']],
      totalLabel: '1~1/1',
    })

    const { downloads, alerts, trackCalls, prompts } = await runExport({ license: null })

    expect(prompts).toEqual([])
    expect(downloads).toHaveLength(1)
    expect(reads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(Object.hasOwn(trackCalls[0]?.props ?? {}, 'cut_restore')).toBe(false)
  })
})

describe('type-preserving JSON is not produced from a run rebuilt from cells', () => {
  it('ordinary JSON goes out even with the setting on, and json_types of the event is false', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport({ format: 'json', options: { jsonTypes: true } })
    const text = await onlyDownload(downloads).blob.text()

    expect(text).not.toContain('integerValue')
    expect(text).not.toContain('"fields"')
    expect(text).toContain('"Document ID": "/fx_types/t04_int"')
    expect(trackCalls[0]?.props).toMatchObject({ success: true, json_types: false, count_cut: 0 })
  })

  it('with the same setting a run of the old request gives type-preserving JSON: only runs from cells fall back', async () => {
    seedOld('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport({ format: 'json', options: { jsonTypes: true } })

    expect(await onlyDownload(downloads).blob.text()).toContain('integerValue')
    expect(trackCalls[0]?.props).toMatchObject({ json_types: true })
  })

  it('the value formats, path and time columns apply to the fallback file: the rules of ordinary JSON', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport({
      format: 'json',
      options: { jsonTypes: true, documentPath: true, documentTimes: true, referenceFormat: 'path' },
    })
    const parsed = JSON.parse(await onlyDownload(downloads).blob.text()) as Array<{ [key: string]: unknown }>
    const reference = parsed.find((entity) => entity['Document ID'] === '/fx_types/t15_reference')

    expect(reference).toMatchObject({
      'Document Path': 'fx_types/t15_reference',
      'Create Time': '2026-09-24T13:37:24.719366Z',
      v: 'fx_basic/b1',
    })
    expect(trackCalls[0]?.props).toMatchObject({
      json_types: false,
      document_path: true,
      document_times: true,
      reference_format: 'path',
    })
  })
})

describe('does not export when the screen does not belong to that run', () => {
  it('tells the user to run the query again when the number in the label differs from the result count: stale_capture', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    setNativeEditorUrl()
    renderEditorPage({ fields: ['name'], rows: [['"/fx_basic/b1"', 'x']], totalLabel: '1~5/5' })

    const { downloads, alerts, trackCalls } = await runExport()

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledExactlyOnceWith(RERUN_ALERT)
    expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'stale_capture' })
  })

  // With the old response the table drew only the last chunk, so "label = count of the last chunk" was a correct answer
  // too. With the new response the table draws everything: a label that happens to equal the count of a chunk (here the
  // 13 of the last chunk) is not the screen of this run.
  it('a label equal to the count of the last chunk is not the screen of this run: 20 results in chunks of 1 + 6 + 13', async () => {
    seedRows('native-cells', NATIVE_DB)
    setNativeEditorUrl('/~2Fzz_cell_probe')
    renderEditorPage({ fields: ['s'], rows: [['"/x/y"', 'x']], totalLabel: '1~13/13' })

    const { downloads, alerts, trackCalls } = await runExport()

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledExactlyOnceWith(RERUN_ALERT)
    expect(trackCalls[0]?.props).toMatchObject({ failure_reason: 'stale_capture' })
  })

  it('an error that came as a 200 (real data) is a failed run: No data to export (no_rows), and the alert says nothing about cut values', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    seedRows('native-failed', NATIVE_DB)
    setNativeEditorUrl('/~2Ffx_basic')
    renderEditorPage({ fields: ['name'], rows: [], totalLabel: '0~0/0' })

    const { downloads, alerts, trackCalls } = await runExport()

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledExactlyOnceWith('No data to export')
    expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'no_rows' })
    expect(Object.hasOwn(trackCalls[0]?.props ?? {}, 'count_cut')).toBe(false)
  })

  it('a request the console aborted (0) is a failed run too: does not export the results of the earlier success', async () => {
    seedRows('native-fx-types', NATIVE_DB)
    seedRows('native-fx-types', NATIVE_DB, { status: 0, text: null })
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [['"/fx_types/t04_int"', '42']], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport()

    expect(downloads).toHaveLength(0)
    expect(trackCalls[0]?.props).toMatchObject({ success: false })
  })

  it('unreadable_capture when a 2xx response could not be read', async () => {
    seedRows('native-fx-types', NATIVE_DB, { text: '{"changed":"shape"}' })
    setNativeEditorUrl()
    renderEditorPage({ fields: ['v'], rows: [['"/fx_types/t04_int"', '42']], totalLabel: '1~23/23' })

    const { downloads, trackCalls } = await runExport()

    expect(downloads).toHaveLength(0)
    expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'unreadable_capture' })
  })
})
