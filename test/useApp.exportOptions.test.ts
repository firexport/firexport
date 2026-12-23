/** @vitest-environment happy-dom */
import { DEFAULT_EXPORT_OPTIONS } from '../utils/exportOptions'
import { act } from 'react'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveFirestoreData } from '../entrypoints/app.content/firestore/saveData'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { cachedDocuments, wireDocument } from './helpers/cache'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderFirestoreHook,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'
import type { StubLicense } from './helpers/firestoreApp'

// **regression test.** Asserts the three export settings (2026-09-23, utils/exportOptions.ts) at the hook level:
// flattening maps and arrays (CSV only) and the document path column (CSV and JSON), and the JSON format of 2026-10-08
// (`jsonLayout`: JSON Lines, JSON map, YAML; JSON only). Value formats, the CSV delimiter (CSV only, all plans) and the
// document time columns (advanced only) were added on 2026-10-10.
// This is the correct behavior: only those who turn a setting on get it, and the files and events of those who leave it
// off must stay as before (the pinned payload in useApp.export.test.ts checks that side).

const BOM = '\ufeff'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const key = (path: string) => `projects/demo/databases/(default)/documents/${path}`

async function runExport({
  license = null,
  format = 'csv',
  scopeType = 'collection',
  scopeName = 'users',
  options,
  headers,
  rows,
}: {
  license?: StubLicense | null
  format?: 'csv' | 'json'
  scopeType?: string
  scopeName?: string
  options: {
    flattenCsv?: boolean
    csvDelimiter?: string
    documentPath?: boolean
    documentTimes?: boolean
    jsonLayout?: string
    timestampFormat?: string
    referenceFormat?: string
  }
  headers: string[]
  rows: string[][]
}) {
  await fakeBrowser.storage.local.set({ exportOptions: options })

  const trackCalls = stubBackground({ license })
  setConsoleUrl({ query: 'q1', scopeType, scopeName })
  renderConsolePage({ headers, rows, totalLabel: `1 - ${rows.length} / ${rows.length}` })

  const downloads = captureDownloads()
  vi.stubGlobal('alert', vi.fn())
  const hook = await renderFirestoreHook()

  await act(async () => {
    await hook.current().onExport({ format })
  })
  await flushAsync()
  await hook.unmount()

  const [download] = downloads

  if (!download) {
    throw new Error('no download')
  }

  return {
    text: await download.blob.text(),
    filename: download.filename,
    type: download.blob.type,
    props: trackCalls[0]?.props,
    downloads,
  }
}

beforeEach(() => {
  resetDocumentById()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('option state', () => {
  it('reads exportOptions of storage.local on mount, with everything off when there is none', async () => {
    stubBackground()
    const hook = await renderFirestoreHook()

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: false,
      documentPath: false,
      jsonLayout: 'array',
    })
    await hook.unmount()

    await fakeBrowser.storage.local.set({
      exportOptions: { flattenCsv: true, documentPath: true, jsonLayout: 'lines' },
    })
    const again = await renderFirestoreHook()

    expect(again.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: true,
      documentPath: true,
      jsonLayout: 'lines',
    })
    await again.unmount()
  })

  it('a value saved by a version without jsonLayout (before 2026-10-08) still reads as array', async () => {
    await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: true, documentPath: false } })
    stubBackground()
    const hook = await renderFirestoreHook()

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: true,
      documentPath: false,
      jsonLayout: 'array',
    })
    await hook.unmount()
  })

  it('a value that is not a boolean does not read as on, and an unknown jsonLayout is array', async () => {
    await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: 'yes', documentPath: 1, jsonLayout: 'tree' } })
    stubBackground()
    const hook = await renderFirestoreHook()

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: false,
      documentPath: false,
      jsonLayout: 'array',
    })
    await hook.unmount()
  })

  it('saveOptions changes the screen state only **after** writing to storage', async () => {
    stubBackground()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook
        .current()
        .saveOptions({ ...DEFAULT_EXPORT_OPTIONS, flattenCsv: false, documentPath: true, jsonLayout: 'lines' })
    })

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: false,
      documentPath: true,
      jsonLayout: 'lines',
    })
    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
      exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: false, documentPath: true, jsonLayout: 'lines' },
    })
    await hook.unmount()
  })

  it('throws when the write fails and leaves the screen state as is, so tags do not change for a setting that was not saved', async () => {
    stubBackground()
    const hook = await renderFirestoreHook()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await act(async () => {
      await expect(
        hook
          .current()
          .saveOptions({ ...DEFAULT_EXPORT_OPTIONS, flattenCsv: true, documentPath: true, jsonLayout: 'lines' }),
      ).rejects.toThrow('quota')
    })

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: false,
      documentPath: false,
      jsonLayout: 'array',
    })
    await hook.unmount()
  })

  it('follows a save made on another screen (the toolbar popup) without a refresh', async () => {
    stubBackground()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: true, documentPath: false } })
    })
    await flushAsync()

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: true,
      documentPath: false,
      jsonLayout: 'array',
    })

    // Changes to other keys are ignored.
    await act(async () => {
      await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    })
    await flushAsync()

    expect(hook.current().options).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: true,
      documentPath: false,
      jsonLayout: 'array',
    })
    await hook.unmount()
  })
})

describe('document path column', () => {
  it('collection: collection path + ID goes right after Document ID, in CSV', async () => {
    const { text, props } = await runExport({
      options: { documentPath: true },
      headers: ['Document ID', 'name'],
      rows: [
        ['u1', '"kim"'],
        ['u2', '"lee"'],
      ],
    })

    expect(text).toBe(`${BOM}"Document ID","Document Path","name"\n"u1","users/u1","kim"\n"u2","users/u2","lee"`)
    expect(props).toMatchObject({ document_path: true, csv_flatten: false })
  })

  it('goes into JSON too, with its key also right after Document ID', async () => {
    const { text } = await runExport({
      format: 'json',
      options: { documentPath: true },
      scopeName: '/users/u9/orders',
      headers: ['Document ID', 'n'],
      rows: [['o1', '1']],
    })

    const [entity] = JSON.parse(text)
    expect(Object.keys(entity)).toEqual(['Document ID', 'Document Path', 'n'])
    expect(entity['Document Path']).toBe('users/u9/orders/o1')
  })

  it('collection_group: only strips the leading slash from the full path the console renders in the Document ID cell', async () => {
    // Measured (2026-09-23, Korean console): the Document ID cell of collection_group is
    // `/fx_parent/pa/fx_group/pa_g1`.
    const { text } = await runExport({
      scopeType: 'collection_group',
      scopeName: 'fx_group',
      options: { documentPath: true },
      headers: ['Document ID', 'owner'],
      rows: [['/fx_parent/pa/fx_group/pa_g1', '"pa"']],
    })

    expect(text).toBe(
      `${BOM}"Document ID","Document Path","owner"\n"/fx_parent/pa/fx_group/pa_g1","fx_parent/pa/fx_group/pa_g1","pa"`,
    )
  })

  it('the advanced cache merge does not know the path column and does not count it as partial', async () => {
    extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-wire' } }))

    const { text, props } = await runExport({
      license: LICENSE,
      options: { documentPath: true },
      headers: ['Document ID', 'name'],
      rows: [['u1', '"kim"']],
    })

    expect(text).toBe(`${BOM}"Document ID","Document Path","name"\n"u1","users/u1","kim-wire"`)
    expect(props).toMatchObject({ count_partial: 0, count_noCache: 0, integrity: 'ok' })
  })
})

describe('flattening maps and arrays', () => {
  it('basic: maps and arrays that the console renders as JSON become columns', async () => {
    const { text, props } = await runExport({
      options: { flattenCsv: true },
      headers: ['Document ID', 'address', 'tags'],
      rows: [
        ['u1', '{"city": "Seoul", "zip": "04524"}', '["a", "b"]'],
        ['u2', '{"city": "Busan"}', '["c"]'],
      ],
    })

    expect(text).toBe(
      `${BOM}"Document ID","address.city","address.zip","tags.0","tags.1"\n` +
        `"u1","Seoul","04524","a","b"\n` +
        `"u2","Busan","","c",""`,
    )
    expect(props).toMatchObject({ csv_flatten: true, document_path: false })
  })

  it('basic: a cell that cannot be read as JSON (geopoint display text) stays as text in one cell', async () => {
    const { text } = await runExport({
      options: { flattenCsv: true },
      headers: ['Document ID', 'loc'],
      rows: [['u1', '[37.5665° N, 126.978° E]']],
    })

    expect(text).toBe(`${BOM}"Document ID","loc"\n"u1","[37.5665° N, 126.978° E]"`)
  })

  it('advanced: a geopoint becomes two columns, latitude and longitude', async () => {
    extendDocumentById({
      [key('users/u1')]: wireDocument({ loc: { geoPointValue: { latitude: 37.5665, longitude: 126.978 } } }),
    })

    const { text } = await runExport({
      license: LICENSE,
      options: { flattenCsv: true },
      headers: ['Document ID', 'loc'],
      rows: [['u1', '[37.5665° N, 126.978° E]']],
    })

    expect(text).toBe(`${BOM}"Document ID","loc.latitude","loc.longitude"\n"u1","37.5665","126.978"`)
  })

  it('does nothing to JSON, and the event has csv_flatten: false too', async () => {
    const { text, props } = await runExport({
      format: 'json',
      options: { flattenCsv: true },
      headers: ['Document ID', 'address'],
      rows: [['u1', '{"city": "Seoul"}']],
    })

    expect(JSON.parse(text)).toEqual([{ 'Document ID': 'u1', address: { city: 'Seoul' } }])
    expect(props).toMatchObject({ csv_flatten: false })
  })

  it('with both options on, the flattened columns come after the path column', async () => {
    const { text } = await runExport({
      options: { flattenCsv: true, documentPath: true },
      headers: ['Document ID', 'address'],
      rows: [['u1', '{"city": "Seoul"}']],
    })

    expect(text).toBe(`${BOM}"Document ID","Document Path","address.city"\n"u1","users/u1","Seoul"`)
  })
})

describe('JSON Lines (2026-10-08)', () => {
  it('Export to JSON gives a .jsonl with one document per line, and format in the event is still json, the item that was clicked', async () => {
    const { text, filename, type, props } = await runExport({
      format: 'json',
      options: { jsonLayout: 'lines' },
      headers: ['Document ID', 'name', 'address'],
      rows: [
        ['u1', '"kim"', '{"city": "Seoul"}'],
        ['u2', '"lee"', '{"city": "Busan"}'],
      ],
    })

    expect(text).toBe(
      '{"Document ID":"u1","name":"kim","address":{"city":"Seoul"}}\n' +
        '{"Document ID":"u2","name":"lee","address":{"city":"Busan"}}\n',
    )
    expect(filename).toMatch(/^firexport_\d+\.jsonl$/)
    expect(type).toBe('application/jsonl')
    expect(props).toMatchObject({
      success: true,
      format: 'json',
      json_layout: 'lines',
      csv_flatten: false,
      count_table: 2,
    })
  })

  it('a line equals the element of the same row in a JSON file, with the path column in the same place', async () => {
    const rows = [
      ['o1', '1', '["a", "b"]'],
      ['o2', '2', '[]'],
    ]
    const json = await runExport({
      format: 'json',
      options: { documentPath: true },
      scopeName: '/users/u9/orders',
      headers: ['Document ID', 'n', 'tags'],
      rows,
    })

    resetDocumentById()
    document.body.innerHTML = ''

    const jsonl = await runExport({
      format: 'json',
      options: { documentPath: true, jsonLayout: 'lines' },
      scopeName: '/users/u9/orders',
      headers: ['Document ID', 'n', 'tags'],
      rows,
    })

    const lines = jsonl.text.split('\n')

    expect(lines.at(-1)).toBe('')
    expect(lines.slice(0, -1).map((line) => JSON.parse(line))).toEqual(JSON.parse(json.text))
    expect(Object.keys(JSON.parse(lines[0] ?? ''))).toEqual(['Document ID', 'Document Path', 'n', 'tags'])
    expect(jsonl.props).toMatchObject({ json_layout: 'lines', document_path: true })
    expect(json.props).toMatchObject({ json_layout: 'array', document_path: true })
  })

  it('the same rows on advanced: the values overwritten by the cache go into the lines', async () => {
    extendDocumentById(cachedDocuments({ [key('users/u1')]: { name: 'kim-wire', n: 7 } }))

    const { text, filename, props } = await runExport({
      license: LICENSE,
      format: 'json',
      options: { jsonLayout: 'lines' },
      headers: ['Document ID', 'name', 'n'],
      rows: [['u1', '"kim"', '7']],
    })

    expect(text).toBe('{"Document ID":"u1","name":"kim-wire","n":7}\n')
    expect(filename).toMatch(/^firexport_\d+\.jsonl$/)
    expect(props).toMatchObject({ plan: 'advanced', json_layout: 'lines', integrity: 'ok' })
  })

  it('does nothing to CSV, and json_layout of the event is null', async () => {
    const { text, filename, props } = await runExport({
      options: { jsonLayout: 'lines' },
      headers: ['Document ID', 'name'],
      rows: [['u1', '"kim"']],
    })

    expect(text).toBe(`${BOM}"Document ID","name"\n"u1","kim"`)
    expect(filename).toMatch(/\.csv$/)
    expect(props).toMatchObject({ format: 'csv', json_layout: null })
  })

  it('array (the default) is the same .json as before', async () => {
    const { text, filename, props } = await runExport({
      format: 'json',
      options: { jsonLayout: 'array' },
      headers: ['Document ID', 'name'],
      rows: [['u1', '"kim"']],
    })

    expect(text).toBe(JSON.stringify([{ 'Document ID': 'u1', name: 'kim' }], null, 2))
    expect(filename).toMatch(/^firexport_\d+\.json$/)
    expect(props).toMatchObject({ json_layout: 'array' })
  })
})

describe('JSON map and YAML (2026-10-08)', () => {
  /**
   * A version that also covers exports where no file goes out: returns the downloads, alerts and events as they are.
   */
  async function runRawExport({
    scopeType = 'collection',
    options,
    headers,
    rows,
  }: {
    scopeType?: string
    options: { jsonLayout: string }
    headers: string[]
    rows: string[][]
  }) {
    await fakeBrowser.storage.local.set({ exportOptions: options })

    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType, scopeName: 'users' })
    renderConsolePage({ headers, rows, totalLabel: `1 - ${rows.length} / ${rows.length}` })

    const downloads = captureDownloads()
    const alertMock = vi.fn()
    vi.stubGlobal('alert', alertMock)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'json' })
    })
    await flushAsync()
    await hook.unmount()

    return { downloads, alerts: alertMock.mock.calls.map((call) => call[0]), props: trackCalls[0]?.props }
  }

  it('map: the document ID is the key and the value is the element of the array file as is, with a .json name and json_layout: map in the event', async () => {
    const rows = [
      ['u1', '"kim"', '{"city": "Seoul"}'],
      ['u2', '"lee"', '{"city": "Busan"}'],
    ]
    const map = await runExport({
      format: 'json',
      options: { jsonLayout: 'map' },
      headers: ['Document ID', 'name', 'address'],
      rows,
    })

    resetDocumentById()
    document.body.innerHTML = ''

    const array = await runExport({ format: 'json', headers: ['Document ID', 'name', 'address'], rows, options: {} })

    expect(map.text).toBe(
      JSON.stringify(
        {
          u1: { 'Document ID': 'u1', name: 'kim', address: { city: 'Seoul' } },
          u2: { 'Document ID': 'u2', name: 'lee', address: { city: 'Busan' } },
        },
        null,
        2,
      ),
    )
    expect(Object.values(JSON.parse(map.text))).toEqual(JSON.parse(array.text))
    expect(map.filename).toMatch(/^firexport_\d+\.json$/)
    expect(map.type).toBe('application/json')
    expect(map.props).toMatchObject({ success: true, format: 'json', json_layout: 'map', count_table: 2 })
  })

  it('YAML: a list of rows, with a .yaml name, the MIME type application/yaml and json_layout: yaml in the event', async () => {
    const { text, filename, type, props } = await runExport({
      format: 'json',
      options: { jsonLayout: 'yaml', documentPath: true },
      headers: ['Document ID', 'name', 'zip'],
      rows: [
        ['u1', '"kim"', '"00123"'],
        ['u2', '"no"', '"04524"'],
      ],
    })

    expect(text).toBe(
      [
        '- Document ID: u1',
        '  Document Path: users/u1',
        '  name: kim',
        '  zip: "00123"',
        '- Document ID: u2',
        '  Document Path: users/u2',
        '  name: "no"',
        '  zip: "04524"',
        '',
      ].join('\n'),
    )
    expect(filename).toMatch(/^firexport_\d+\.yaml$/)
    expect(type).toBe('application/yaml')
    expect(props).toMatchObject({ success: true, format: 'json', json_layout: 'yaml', document_path: true })
  })

  it('when map keys collide (bare IDs of a collection group), gives the reason without a file: map_key_duplicate', async () => {
    const { downloads, alerts, props } = await runRawExport({
      scopeType: 'collection_group',
      options: { jsonLayout: 'map' },
      headers: ['Document ID', 'n'],
      rows: [
        ['o1', '1'],
        ['o1', '2'],
      ],
    })

    expect(downloads).toHaveLength(0)
    expect(alerts).toEqual([
      'Couldn’t export as a JSON map: two rows have the same document ID, so one would overwrite the other. Pick another JSON format in Settings.',
    ])
    expect(props).toMatchObject({ success: false, json_layout: 'map', failure_reason: 'map_key_duplicate' })
  })

  it('a table without an ID column is map_key_missing, while the same table goes out as array and YAML', async () => {
    const missing = await runRawExport({
      options: { jsonLayout: 'map' },
      headers: ['name', 'n'],
      rows: [['"kim"', '1']],
    })

    expect(missing.downloads).toHaveLength(0)
    expect(missing.alerts).toEqual([
      'Couldn’t export as a JSON map: some rows have no document ID to use as the key. Pick another JSON format in Settings.',
    ])
    expect(missing.props).toMatchObject({ success: false, failure_reason: 'map_key_missing' })

    resetDocumentById()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()

    const yaml = await runRawExport({ options: { jsonLayout: 'yaml' }, headers: ['name', 'n'], rows: [['"kim"', '1']] })

    expect(yaml.downloads).toHaveLength(1)
    expect(yaml.props).toMatchObject({ success: true, json_layout: 'yaml' })
  })
})

describe('value formats (2026-10-10)', () => {
  // By design (as the rule says), the timestamp and reference formats are for advanced only. The cache is filled by
  // feeding real Listen frames to saveFirestoreData, so this goes through the whole path: timestamps and references
  // enter the cache with their types (valueObjToCached in value.ts), and the merge converts them to the format.
  const FORMATS = { timestampFormat: 'unixMillis', referenceFormat: 'path' }
  const HEADERS = ['Document ID', 'at', 'loc', 'ref', 'score', 'when']
  // The text the console renders (the form measured in the Korean console). `when` is a **string field** that looks
  // like a timestamp.
  const ROW = [
    'u1',
    '2026년 8월 24일 오후 1시 16분 9초 UTC+9',
    '[37.5665° N, 126.978° E]',
    '.../users/u2',
    '4.56789',
    '"2026-08-24T04:16:09Z"',
  ]

  function seedListen() {
    const document = {
      name: key('users/u1'),
      fields: {
        at: { timestampValue: '2026-08-24T04:16:09.123456Z' },
        loc: { geoPointValue: { latitude: 37.5665, longitude: 126.978 } },
        ref: { referenceValue: key('users/u2') },
        score: { doubleValue: 4.56789 },
        when: { stringValue: '2026-08-24T04:16:09Z' },
      },
      createTime: '2026-08-24T04:16:09.123456Z',
      updateTime: '2026-08-24T04:16:09.123456Z',
    }
    const body = JSON.stringify([[1, [{ documentChange: { document, targetIds: [2] } }]]])

    saveFirestoreData({ firestoreStreamId: 's1', firestoreChunkedText: `${body.length}\n${body}` }, null as any)
  }

  it('basic: the console text stays as is even with a format chosen, and both are null in the event', async () => {
    const plain = await runExport({ options: {}, headers: HEADERS, rows: [ROW] })
    const formatted = await runExport({ options: FORMATS, headers: HEADERS, rows: [ROW] })

    expect(formatted.text).toBe(plain.text)
    expect(formatted.props).toMatchObject({ plan: 'basic', timestamp_format: null, reference_format: null })
  })

  it('advanced, default formats: the file has the same values as before even though the cache holds types (CSV, YAML)', async () => {
    seedListen()

    const csv = await runExport({ license: LICENSE, options: {}, headers: HEADERS, rows: [ROW] })

    expect(csv.text).toBe(
      `${BOM}"Document ID","at","loc","ref","score","when"\n` +
        '"u1","2026-08-24T04:16:09.123456Z","{""latitude"":37.5665,""longitude"":126.978}",' +
        `"${key('users/u2')}","4.56789","2026-08-24T04:16:09Z"`,
    )
    expect(csv.props).toMatchObject({
      timestamp_format: 'iso',
      reference_format: 'name',
      count_partial: 0,
      count_noCache: 0,
    })

    const yaml = await runExport({
      license: LICENSE,
      format: 'json',
      options: { jsonLayout: 'yaml' },
      headers: HEADERS,
      rows: [ROW],
    })

    expect(yaml.text).toBe(
      '- Document ID: u1\n' +
        '  at: "2026-08-24T04:16:09.123456Z"\n' +
        '  loc:\n' +
        '    latitude: 37.5665\n' +
        '    longitude: 126.978\n' +
        `  ref: "${key('users/u2')}"\n` +
        '  score: 4.56789\n' +
        '  when: "2026-08-24T04:16:09Z"\n',
    )
  })

  it('advanced: the chosen formats go out in the same rows in both CSV and JSON, while string fields that look like timestamps, geopoints and numbers stay as they are', async () => {
    seedListen()

    const json = await runExport({ license: LICENSE, format: 'json', options: FORMATS, headers: HEADERS, rows: [ROW] })

    expect(JSON.parse(json.text)).toEqual([
      {
        'Document ID': 'u1',
        at: Date.UTC(2026, 7, 24, 4, 16, 9, 123),
        loc: { latitude: 37.5665, longitude: 126.978 },
        ref: 'users/u2',
        score: 4.56789,
        when: '2026-08-24T04:16:09Z',
      },
    ])
    expect(json.props).toMatchObject({
      plan: 'advanced',
      timestamp_format: 'unixMillis',
      reference_format: 'path',
      integrity: 'ok',
    })

    const csv = await runExport({ license: LICENSE, options: FORMATS, headers: HEADERS, rows: [ROW] })

    expect(csv.text).toBe(
      `${BOM}"Document ID","at","loc","ref","score","when"\n` +
        `"u1","${Date.UTC(2026, 7, 24, 4, 16, 9, 123)}","{""latitude"":37.5665,""longitude"":126.978}","users/u2","4.56789",` +
        '"2026-08-24T04:16:09Z"',
    )
  })

  it('the reference path on advanced has the same form as the Document Path column, which is the reason for this choice', async () => {
    seedListen()

    const { text } = await runExport({
      license: LICENSE,
      format: 'json',
      options: { ...FORMATS, documentPath: true },
      headers: HEADERS,
      rows: [ROW],
    })
    const [row] = JSON.parse(text)

    expect(row['Document Path']).toBe('users/u1')
    expect(row.ref).toBe('users/u2')
  })

  it('advanced_diff on advanced counts the same cells whatever the format', async () => {
    seedListen()
    const plain = await runExport({ license: LICENSE, options: {}, headers: HEADERS, rows: [ROW] })
    const formatted = await runExport({ license: LICENSE, options: FORMATS, headers: HEADERS, rows: [ROW] })

    const diffProps = (props: { [key: string]: unknown } | undefined) =>
      Object.fromEntries(Object.entries(props ?? {}).filter(([name]) => name.startsWith('advanced_diff_')))

    expect(diffProps(formatted.props)).toEqual(diffProps(plain.props))
    expect(formatted.props).toMatchObject({ advanced_diff_kinds: ['geopoint', 'reference', 'timestamp'] })
  })
})

describe('CSV delimiter (2026-10-10)', () => {
  // For all plans: it is the shape of the file, not a value. Cells are always wrapped in double quotes, so `;` and `,`
  // inside values stay as they are.
  const HEADERS = ['Document ID', 'note', 'tags']
  const ROW = ['u1', 'a;b,c', '["x","y"]']

  it('basic: with semicolon, the header and rows are separated by `;`, while `;` and `,` inside values stay within the quotes, and the event has csv_delimiter: semicolon', async () => {
    const { text, filename, props } = await runExport({
      options: { csvDelimiter: 'semicolon' },
      headers: HEADERS,
      rows: [ROW],
    })

    expect(text).toBe(`${BOM}"Document ID";"note";"tags"\n"u1";"a;b,c";"[""x"",""y""]"`)
    expect(filename).toMatch(/^firexport_\d+\.csv$/)
    expect(props).toMatchObject({ plan: 'basic', format: 'csv', csv_delimiter: 'semicolon' })
  })

  it('with comma (the default) it is the same as before, and the event has csv_delimiter: comma', async () => {
    const { text, props } = await runExport({ options: {}, headers: HEADERS, rows: [ROW] })

    expect(text).toBe(`${BOM}"Document ID","note","tags"\n"u1","a;b,c","[""x"",""y""]"`)
    expect(props).toMatchObject({ csv_delimiter: 'comma' })
  })

  it('together with flattening, the flattened columns are separated by `;` too', async () => {
    const { text } = await runExport({
      options: { csvDelimiter: 'semicolon', flattenCsv: true },
      headers: HEADERS,
      rows: [ROW],
    })

    expect(text).toBe(`${BOM}"Document ID";"note";"tags.0";"tags.1"\n"u1";"a;b,c";"x";"y"`)
  })

  it('does nothing to JSON, and csv_delimiter of the event is null', async () => {
    const comma = await runExport({ format: 'json', options: {}, headers: HEADERS, rows: [ROW] })
    const semicolon = await runExport({
      format: 'json',
      options: { csvDelimiter: 'semicolon' },
      headers: HEADERS,
      rows: [ROW],
    })

    expect(semicolon.text).toBe(comma.text)
    expect(semicolon.props).toMatchObject({ format: 'json', csv_delimiter: null })
  })

  it('the same delimiter on advanced: the rows overwritten by the cache go out with `;`', async () => {
    extendDocumentById(cachedDocuments({ [key('users/u1')]: { note: 'cached;value', tags: ['x', 'y'] } }))

    const { text, props } = await runExport({
      license: LICENSE,
      options: { csvDelimiter: 'semicolon' },
      headers: HEADERS,
      rows: [ROW],
    })

    expect(text).toBe(`${BOM}"Document ID";"note";"tags"\n"u1";"cached;value";"[""x"",""y""]"`)
    expect(props).toMatchObject({ plan: 'advanced', csv_delimiter: 'semicolon', integrity: 'ok' })
  })
})

describe('document time columns (2026-10-10)', () => {
  // Advanced only (network values the console does not render, by the plan rule). The times are put into the cache by
  // feeding saveFirestoreData a Listen documentChange of the same shape as the real one (saveData.realCapture.test.ts
  // checks the shape of the real capture).
  const HEADERS = ['Document ID', 'name']
  const CREATED = '2026-08-24T04:05:12.474381Z'
  const UPDATED = '2026-09-01T10:00:00Z'

  function seedListen(
    documents: Array<{ path: string; fields: { [key: string]: unknown }; createTime?: string; updateTime?: string }>,
  ) {
    const body = JSON.stringify(
      documents.map(({ path, fields, createTime, updateTime }, index) => [
        index + 1,
        [{ documentChange: { document: { name: key(path), fields, createTime, updateTime }, targetIds: [2] } }],
      ]),
    )

    saveFirestoreData({ firestoreStreamId: 's1', firestoreChunkedText: `${body.length}\n${body}` }, null as any)
  }

  it('advanced: Create Time and Update Time come right after Document ID with the wire text as is (ISO), and the merge counters do not know those columns', async () => {
    seedListen([
      { path: 'users/u1', fields: { name: { stringValue: 'Ann' } }, createTime: CREATED, updateTime: UPDATED },
    ])

    const { text, props } = await runExport({
      license: LICENSE,
      options: { documentTimes: true },
      headers: HEADERS,
      rows: [['u1', 'Ann']],
    })

    expect(text).toBe(`${BOM}"Document ID","Create Time","Update Time","name"\n"u1","${CREATED}","${UPDATED}","Ann"`)
    expect(props).toMatchObject({
      plan: 'advanced',
      document_times: true,
      count_partial: 0,
      count_noCache: 0,
      integrity: 'ok',
    })
  })

  it('together with the path column the order is Document ID · Document Path · the two times, and the times follow the timestamp format of the values tab', async () => {
    seedListen([
      { path: 'users/u1', fields: { name: { stringValue: 'Ann' } }, createTime: CREATED, updateTime: UPDATED },
    ])

    const { text } = await runExport({
      license: LICENSE,
      format: 'json',
      options: { documentTimes: true, documentPath: true, timestampFormat: 'unixMillis' },
      headers: HEADERS,
      rows: [['u1', 'Ann']],
    })
    const [row] = JSON.parse(text)

    expect(Object.keys(row)).toEqual(['Document ID', 'Document Path', 'Create Time', 'Update Time', 'name'])
    expect(row).toEqual({
      'Document ID': 'u1',
      'Document Path': 'users/u1',
      'Create Time': Date.UTC(2026, 7, 24, 4, 5, 12, 474),
      'Update Time': Date.UTC(2026, 8, 1, 10, 0, 0),
      name: 'Ann',
    })
  })

  it('basic: the file is the same as before even when turned on, and document_times of the event is false', async () => {
    seedListen([
      { path: 'users/u1', fields: { name: { stringValue: 'Ann' } }, createTime: CREATED, updateTime: UPDATED },
    ])

    const plain = await runExport({ options: {}, headers: HEADERS, rows: [['u1', 'Ann']] })
    const withTimes = await runExport({ options: { documentTimes: true }, headers: HEADERS, rows: [['u1', 'Ann']] })

    expect(withTimes.text).toBe(plain.text)
    expect(withTimes.props).toMatchObject({ plan: 'basic', document_times: false })
  })

  it('a row without a cache entry has no times: empty cells in CSV, no keys in JSON', async () => {
    seedListen([
      { path: 'users/u1', fields: { name: { stringValue: 'Ann' } }, createTime: CREATED, updateTime: UPDATED },
    ])
    const rows = [
      ['u1', 'Ann'],
      ['u2', 'Bob'],
    ]

    const csv = await runExport({ license: LICENSE, options: { documentTimes: true }, headers: HEADERS, rows })

    expect(csv.text).toBe(
      `${BOM}"Document ID","Create Time","Update Time","name"\n` +
        `"u1","${CREATED}","${UPDATED}","Ann"\n` +
        '"u2","","","Bob"',
    )
    expect(csv.props).toMatchObject({ document_times: true, count_noCache: 1, integrity: 'cache_miss' })

    const json = await runExport({
      license: LICENSE,
      format: 'json',
      options: { documentTimes: true },
      headers: HEADERS,
      rows,
    })

    expect(JSON.parse(json.text)).toEqual([
      { 'Document ID': 'u1', 'Create Time': CREATED, 'Update Time': UPDATED, name: 'Ann' },
      { 'Document ID': 'u2', name: 'Bob' },
    ])
  })

  it("does not overwrite a real field named Create Time: both of our columns are left out and the user's values stay as they are", async () => {
    seedListen([
      {
        path: 'users/u1',
        fields: { 'Create Time': { stringValue: 'mine' }, name: { stringValue: 'Ann' } },
        createTime: CREATED,
        updateTime: UPDATED,
      },
    ])

    const { text } = await runExport({
      license: LICENSE,
      options: { documentTimes: true },
      headers: ['Document ID', 'Create Time', 'name'],
      rows: [['u1', 'mine', 'Ann']],
    })

    expect(text).toBe(`${BOM}"Document ID","Create Time","name"\n"u1","mine","Ann"`)
  })

  it('advanced_diff counts the same cells whatever the time columns', async () => {
    const seed = () =>
      seedListen([
        {
          path: 'users/u1',
          fields: { at: { timestampValue: CREATED }, name: { stringValue: 'Ann' } },
          createTime: CREATED,
          updateTime: UPDATED,
        },
      ])
    const headers = ['Document ID', 'at', 'name']
    const rows = [['u1', '2026년 8월 24일 오후 1시 5분 12초 UTC+9', 'Ann']]

    seed()
    const plain = await runExport({ license: LICENSE, options: {}, headers, rows })
    const withTimes = await runExport({ license: LICENSE, options: { documentTimes: true }, headers, rows })

    const diffProps = (props: { [key: string]: unknown } | undefined) =>
      Object.fromEntries(Object.entries(props ?? {}).filter(([name]) => name.startsWith('advanced_diff_')))

    expect(diffProps(withTimes.props)).toEqual(diffProps(plain.props))
    expect(withTimes.props).toMatchObject({ advanced_diff_kinds: ['timestamp'] })
  })
})
