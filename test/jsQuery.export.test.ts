/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { exportJsResult } from '../entrypoints/app.content/firestore/jsQuery/exportResult'
import type { JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { jsResultRows } from '../entrypoints/app.content/firestore/jsQuery/rows'
import type { ExportProgress } from '../entrypoints/app.content/firestore/useApp'
import { DEFAULT_EXPORT_OPTIONS } from '../utils/exportOptions'
import type { ExportOptions } from '../utils/exportOptions'
import type { GatedLicense } from '../utils'
import { captureDownloads, stubBackground } from './helpers/firestoreApp'

// Export of script results (2026-12-16, stage 3; app.content/firestore/jsQuery/exportResult.ts). It protects:
//  - It exports **all** of the result (the table on the screen goes up to 1,000 rows).
//  - Columns are in the same order as the table on the screen: `Document ID` and the fields (alphabetical) for
//    documents, the order in which keys first appear for object rows. CSV fills missing cells with empty text.
//  - The file settings (path column, document times, value formats) follow the same rules as the query builder and the
//    query editor. Type-preserving JSON is not applied.
//  - The event is `export` with `screen: 'firestore_script'`, and it does not carry the code or collection names.
//
// **What this does not prove**: whether the button appears in its place in the real console, and the save dialog. This
// is a fake DOM.

const DB = 'projects/firexport-test/databases/(default)'
const BOM = '﻿'

function doc(path: string, data: { [key: string]: JsValue }, createTime: string | null = null): JsValue {
  return {
    $fx: 'document',
    id: path.slice(path.lastIndexOf('/') + 1),
    path,
    exists: true,
    data,
    createTime,
    updateTime: createTime,
  }
}

async function run(
  value: JsValue,
  format: 'csv' | 'json',
  options: Partial<ExportOptions> = {},
  full = true,
  license: GatedLicense | null = null,
) {
  const rows = jsResultRows(value, DB)

  if (rows === null) {
    throw new Error('not a table result')
  }

  const progress: Array<ExportProgress | null> = []

  await exportJsResult({
    format,
    rows,
    license,
    full,
    options: { ...DEFAULT_EXPORT_OPTIONS, ...options },
    abortRef: { current: null },
    setIsExporting: () => {},
    setProgress: (next) => {
      progress.push(typeof next === 'function' ? next(progress.at(-1) ?? null) : next)
    },
  })

  return progress
}

beforeEach(() => {
  fakeBrowser.reset()
  document.body.innerHTML = ''
  vi.stubGlobal('alert', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('exportJsResult', () => {
  it('document CSV: `Document ID` (the ID for a single collection), then the fields alphabetically, with empty text for missing cells', async () => {
    const track = stubBackground()
    const downloads = captureDownloads()

    await run(
      {
        $fx: 'querySnapshot',
        size: 2,
        docs: [doc('orders/o2', { total: 5, status: 'paid' }), doc('orders/o1', { amount: 1.5 })],
      },
      'csv',
    )

    expect(downloads).toHaveLength(1)
    expect(downloads[0]?.filename).toMatch(/^firexport_\d+\.csv$/)
    expect(await downloads[0]?.blob.text()).toBe(
      `${BOM}"Document ID","amount","status","total"\n"o2","","paid","5"\n"o1","1.5","",""`,
    )

    await vi.waitFor(() => expect(track).toHaveLength(1))
    expect(track[0]).toMatchObject({
      event: 'export',
      props: {
        plan: 'advanced',
        screen: 'firestore_script',
        format: 'csv',
        success: true,
        count_table: 2,
        count_expected: 2,
        count_missing: 0,
        integrity: 'ok',
        json_types: false,
        document_path: false,
        document_times: false,
      },
    })
    expect(JSON.stringify(track[0]?.props)).not.toContain('orders')
  })

  it('object row JSON: keeps the order of the keys and has no `Document ID`', async () => {
    stubBackground()
    const downloads = captureDownloads()

    await run(
      [
        { customer: 'kim', total: 1284000 },
        { customer: 'lee', total: 962500 },
      ],
      'json',
    )

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toEqual([
      { customer: 'kim', total: 1284000 },
      { customer: 'lee', total: 962500 },
    ])
  })

  it('`Document ID` is the first column even with fields named as numbers, in both CSV and JSON', async () => {
    stubBackground()
    const downloads = captureDownloads()
    const value = [doc('stats/a', { 2023: 1, 2024: 2, name: 'x' }), doc('stats/b', { 2024: 3 })]

    await run(value, 'csv')
    await run(value, 'json', { documentPath: true })

    expect(await downloads[0]?.blob.text()).toBe(
      `${BOM}"Document ID","2023","2024","name"\n"a","1","2","x"\n"b","","3",""`,
    )

    const file = (await downloads[1]?.blob.text()) ?? ''

    expect(file.match(/"[^"]+"(?=:)/g)?.slice(0, 5)).toEqual([
      '"Document ID"',
      '"Document Path"',
      '"2023"',
      '"2024"',
      '"name"',
    ])
  })

  it('NaN and integers beyond 2^53 have the same text as on the screen', async () => {
    stubBackground()
    const downloads = captureDownloads()
    const value: JsValue = [{ avg: Number.NaN, big: { $fx: 'bigint', value: '9007199254740993' } }]

    await run(value, 'csv')
    await run(value, 'json')

    expect(await downloads[0]?.blob.text()).toBe(`${BOM}"avg","big"\n"NaN","9007199254740993"`)

    const file = (await downloads[1]?.blob.text()) ?? ''

    expect(JSON.parse(file)[0].avg).toBe('NaN')
    expect(file).toContain('9007199254740993')
  })

  it('a null mixed into an array is an empty row, and is left out of a JSON map keyed by ID', async () => {
    stubBackground()
    const downloads = captureDownloads()
    const value = [doc('users/u1', { n: 1 }), null]

    await run(value, 'csv')
    await run(value, 'json', { jsonLayout: 'map' })

    expect(await downloads[0]?.blob.text()).toBe(`${BOM}"Document ID","n"\n"u1","1"\n"",""`)
    expect(JSON.parse((await downloads[1]?.blob.text()) ?? '')).toEqual({ u1: { 'Document ID': 'u1', n: 1 } })
  })

  it('exports all of the result, not the 1,000 rows the table draws, with progress in chunks of 1,000 rows', async () => {
    stubBackground()
    const downloads = captureDownloads()
    const docs = Array.from({ length: 2_500 }, (_, index) => doc(`fx/d${String(index).padStart(4, '0')}`, { n: index }))

    const progress = await run({ $fx: 'querySnapshot', size: docs.length, docs }, 'json')

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toHaveLength(2_500)
    expect(progress.filter((item) => item !== null).map((item) => [item?.rows, item?.pages])).toEqual([
      [0, 0],
      [1_000, 1],
      [2_000, 2],
      [2_500, 3],
    ])
    expect(progress.at(-1)).toBeNull()
  })

  it('path column and document times: the path is built from the collection when there is one, and is the full path when there are several. Only what was added is true in the event', async () => {
    const track = stubBackground()
    const downloads = captureDownloads()

    await run(
      [doc('users/u1/orders/o1', { n: 1 }, '2026-12-15T00:00:00Z'), doc('users/u2/orders/o2', { n: 2 })],
      'json',
      { documentPath: true, documentTimes: true },
    )

    const file = JSON.parse((await downloads[0]?.blob.text()) ?? '')

    expect(file).toEqual([
      {
        'Document ID': '/users/u1/orders/o1',
        'Document Path': 'users/u1/orders/o1',
        n: 1,
        'Create Time': '2026-12-15T00:00:00Z',
        'Update Time': '2026-12-15T00:00:00Z',
      },
      { 'Document ID': '/users/u2/orders/o2', 'Document Path': 'users/u2/orders/o2', n: 2 },
    ])
    // Order: Document ID, path, the two times, fields (the same as for query editor results).
    expect(Object.keys(file[0])).toEqual(['Document ID', 'Document Path', 'Create Time', 'Update Time', 'n'])

    await vi.waitFor(() => expect(track).toHaveLength(1))
    expect(track[0]?.props).toMatchObject({ document_path: true, document_times: true })
  })

  it('the event says whether there is a license and its numeric ID, never the key or the activation ID', async () => {
    const track = stubBackground()

    captureDownloads()
    await run([{ n: 1 }], 'csv')
    await run([{ n: 1 }], 'csv', {}, true, { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 })

    await vi.waitFor(() => expect(track).toHaveLength(2))
    expect(track[0]?.props).toMatchObject({ plan: 'advanced', licensed: false, license_id: null })
    expect(track[1]?.props).toMatchObject({ plan: 'advanced', licensed: true, license_id: 4242 })
    expect(JSON.stringify(track)).not.toMatch(/LK-TEST|INST-TEST|licenseKey|instanceId/)
  })

  it('object rows get no path column or times, and the event says false too', async () => {
    const track = stubBackground()

    captureDownloads()
    await run([{ status: 'paid', count: 3 }], 'csv', { documentPath: true, documentTimes: true })

    await vi.waitFor(() => expect(track).toHaveLength(1))
    expect(track[0]?.props).toMatchObject({ success: true, document_path: false, document_times: false })
  })

  it('applies value formats only with all features, otherwise the values are as before', async () => {
    stubBackground()
    const downloads = captureDownloads()
    const value = [doc('fx/a', { at: { $fx: 'timestamp', seconds: 1765756800, nanoseconds: 0, iso: '' } })]

    await run(value, 'json', { timestampFormat: 'unixMillis' })
    await run(value, 'json', { timestampFormat: 'unixMillis' }, false)

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')[0].at).toBe(1765756800000)
    expect(JSON.parse((await downloads[1]?.blob.text()) ?? '')[0].at).toBe('2025-12-15T00:00:00Z')
  })

  it('plain JSON even with type-preserving JSON turned on', async () => {
    const track = stubBackground()
    const downloads = captureDownloads()

    await run([doc('fx/a', { n: 1 })], 'json', { jsonTypes: true })

    expect(JSON.parse((await downloads[0]?.blob.text()) ?? '')).toEqual([{ 'Document ID': 'a', n: 1 }])
    await vi.waitFor(() => expect(track).toHaveLength(1))
    expect(track[0]?.props).toMatchObject({ json_types: false })
  })

  it('alerts without a file when the keys of a JSON map cannot be determined (object rows)', async () => {
    const track = stubBackground()
    const downloads = captureDownloads()

    await run([{ status: 'paid' }], 'json', { jsonLayout: 'map' })

    expect(downloads).toHaveLength(0)
    expect(alert).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(track).toHaveLength(1))
    expect(track[0]?.props).toMatchObject({ success: false, failure_reason: 'map_key_missing' })
  })
})
