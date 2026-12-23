/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { entitiesToCsv } from '../entrypoints/app.content/firestore/util'
import { resetDocumentById } from '../entrypoints/app.content/firestore/store'
import {
  STREAM_SIZE_THRESHOLD,
  estimateExportSize,
  shouldStreamToFile,
} from '../entrypoints/app.content/firestore/useApp'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderFirestoreHook,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'

// The path that streams to a file, and cancellation. Only an export over the threshold opens the save dialog, and from
// then on rows are not collected in an array but written to the file page by page.
//
// **What is not proven here**: how File System Access really behaves. showSaveFilePicker is a fake.
// Whether the picker opens in a real browser, whether it can be used in the isolated world of a content script, and
// whether transient user activation lasts until the first await of the click handler can only be confirmed in the real
// console.

const BOM = '﻿'

function spyAlert() {
  const spy = vi.fn()
  vi.stubGlobal('alert', spy)
  return spy
}

/** A fake save dialog. Records the text written to the chosen file and the order of close/abort. */
function stubFilePicker({ onWrite }: { onWrite?: () => void } = {}) {
  const chunks: string[] = []
  const calls: string[] = []

  const showSaveFilePicker = vi.fn(async (_options: { suggestedName: string }) => ({
    createWritable: async () => ({
      write: async (chunk: string) => {
        chunks.push(chunk)
        onWrite?.()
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

const ROWS = [
  ['u1', '"kim"'],
  ['u2', '"lee"'],
]

const ENTITIES = [
  { 'Document ID': 'u1', name: 'kim' },
  { 'Document ID': 'u2', name: 'lee' },
]

/**
 * Only the total row count in the paginator label is made large: the threshold decision reads this label and the rows
 * of the current page (shouldStreamToFile in useApp.tsx).
 * Since 2026-11-28 the threshold is an estimated weight. The two rows above are about 110 characters each, so a million
 * rows go over the threshold (25 million characters), and the earlier 12,000 do not.
 */
const OVER_THRESHOLD = '1 - 2 / 1,000,000'
const UNDER_THRESHOLD = '1 - 2 / 2'
/** Over 10,000 rows but light: before 2026-11-28 this label opened the dialog. */
const LIGHT_OVER_10K = '1 - 2 / 12,000'

beforeEach(() => {
  resetDocumentById()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetDocumentById()
})

describe('useFirestoreApp.onExport: streaming to a file', () => {
  it('when the estimated weight is over the threshold, asks where to save and writes to that file, without a download', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: OVER_THRESHOLD })

    const picker = stubFilePicker()
    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    expect(picker.showSaveFilePicker).toHaveBeenCalledTimes(1)
    expect(picker.showSaveFilePicker.mock.calls[0]?.[0]).toMatchObject({
      suggestedName: expect.stringMatching(/^firexport_\d+\.csv$/),
    })

    // **The bytes must be the same as in a file made all at once.** If the shape of the file depended on the row count,
    // that would be a bug.
    expect(picker.text()).toBe(`${BOM}${entitiesToCsv(ENTITIES)}`)
    expect(picker.calls).toEqual(['close'])
    expect(downloads).toHaveLength(0)

    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: true, count_table: 2 })
  })

  it('with the JSON Lines setting (2026-10-08), the dialog opens with .jsonl and JSON Lines, and lines are written page by page', async () => {
    await fakeBrowser.storage.local.set({ exportOptions: { jsonLayout: 'lines' } })
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: OVER_THRESHOLD })

    const picker = stubFilePicker()
    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'json' })
    })
    await flushAsync()
    await hook.unmount()

    expect(picker.showSaveFilePicker.mock.calls[0]?.[0]).toEqual({
      suggestedName: expect.stringMatching(/^firexport_\d+\.jsonl$/),
      types: [{ description: 'JSON Lines', accept: { 'application/jsonl': ['.jsonl'] } }],
    })
    expect(picker.text()).toBe(`${ENTITIES.map((entity) => JSON.stringify(entity)).join('\n')}\n`)
    expect(picker.calls).toEqual(['close'])
    expect(downloads).toHaveLength(0)
    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: true, format: 'json', json_layout: 'lines' })
  })

  it('below the threshold it is the same path as before, without opening the dialog', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: UNDER_THRESHOLD })

    const picker = stubFilePicker()
    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    expect(picker.showSaveFilePicker).not.toHaveBeenCalled()
    expect(downloads).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: false })
  })

  it('over 10,000 rows but light, it is the earlier path, without opening the dialog (before 2026-11-28 it opened)', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: LIGHT_OVER_10K })

    const picker = stubFilePicker()
    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    expect(picker.showSaveFilePicker).not.toHaveBeenCalled()
    expect(downloads).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: false, count_expected: 12_000 })
  })

  it('streams when heavy even with fewer than 10,000 rows, since the row count cannot measure weight', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    // A little over 5,000 characters per row: 6,000 rows are estimated at 30 million characters, over the threshold (25
    // million characters).
    const wide = 'x'.repeat(5_000)
    renderConsolePage({
      headers: ['Document ID', 'body'],
      rows: [
        ['w1', `"${wide}"`],
        ['w2', `"${wide}"`],
      ],
      totalLabel: '1 - 2 / 6,000',
    })

    const picker = stubFilePicker()
    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'json' })
    })
    await flushAsync()
    await hook.unmount()

    expect(picker.showSaveFilePicker).toHaveBeenCalledTimes(1)
    expect(downloads).toHaveLength(0)
    expect(JSON.parse(picker.text()).map((row: { 'Document ID': string }) => row['Document ID'])).toEqual(['w1', 'w2'])
    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: true, count_table: 2 })
  })

  it('when the browser does not provide File System Access (Firefox), it is the earlier path even over the threshold', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: OVER_THRESHOLD })

    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    expect(downloads).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: false })
  })

  it('closing the save dialog ends as canceled without even scraping', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: OVER_THRESHOLD })

    const showSaveFilePicker = vi.fn(async () => {
      const error = new Error('The user aborted a request.')
      error.name = 'AbortError'
      throw error
    })
    vi.stubGlobal('showSaveFilePicker', showSaveFilePicker)

    const downloads = captureDownloads()
    const alerts = spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    expect(downloads).toHaveLength(0)
    // The dialog the user has just closed is not mentioned again in an alert.
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'canceled', stream: false })
  })

  it('falls back to the earlier path when the dialog fails for another reason, which is better than giving no file', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: OVER_THRESHOLD })

    vi.stubGlobal(
      'showSaveFilePicker',
      vi.fn(async () => {
        throw new Error('SecurityError: not allowed')
      }),
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const downloads = captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    expect(downloads).toHaveLength(1)
    expect(trackCalls[0]?.props).toMatchObject({ success: true, stream: false })
  })
})

describe('useFirestoreApp: cancel', () => {
  it('canceling while writing discards the file being written and records canceled', async () => {
    const trackCalls = stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: OVER_THRESHOLD })

    const alerts = spyAlert()
    const downloads = captureDownloads()

    let cancel: (() => void) | null = null
    // The same as the user clicking cancel at the very moment the first page is written to the file.
    const picker = stubFilePicker({
      onWrite: () => {
        cancel?.()
      },
    })

    const hook = await renderFirestoreHook()
    cancel = () => {
      hook.current().cancel()
    }

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    // It is abort, not close: nothing is committed. (The empty file made by the dialog remains. It cannot be deleted.)
    expect(picker.calls).toEqual(['abort'])
    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(trackCalls[0]?.props).toMatchObject({ success: false, failure_reason: 'canceled', stream: true })
  })

  it('progress exists only while running, and at the end it is cleared and the overlay closes', async () => {
    // The numbers **in the middle** of a run are not checked here. The assertion would depend on when React re-renders
    // its state and would break easily, and the intermediate values themselves are already pinned in two places:
    // progress of streamQueryResult (test/util.scrapQueryResult.test.ts) and the text of the card
    // (test/ui.exportProgress.test.tsx).
    stubBackground({ license: null })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: ROWS, totalLabel: UNDER_THRESHOLD })

    captureDownloads()
    spyAlert()
    const hook = await renderFirestoreHook()

    expect(hook.current().progress).toBeNull()
    expect(hook.current().isExporting).toBe(false)

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()

    expect(hook.current().progress).toBeNull()
    expect(hook.current().isExporting).toBe(false)

    await hook.unmount()
  })
})

describe('shouldStreamToFile: weight estimate (2026-11-28)', () => {
  /**
   * A row with one cell: the estimate is 74 (row) + 1 (column name) + value + 8 (cell). With a value of 2,417
   * characters, a row is exactly 2,500 characters.
   */
  const rowOf = (length: number) => ({ k: 'v'.repeat(length) })
  const sampleOf = (length: number) => () => [rowOf(length), rowOf(length)]

  it('the estimate is the sample average × the total row count, with column name + value + 8 per cell and 74 per row', () => {
    expect(estimateExportSize(1_000, () => [{ a: 'xx' }])).toBe((74 + 1 + 2 + 8) * 1_000)
    // It is the average of the sample: when the two rows differ, it takes the middle.
    expect(estimateExportSize(10, () => [{ a: '' }, { a: 'x'.repeat(10) }])).toBe((74 + 1 + 8 + 5) * 10)
    // A cell that is not text (a row of advanced) is measured by its number of JSON characters.
    expect(estimateExportSize(1, () => [{ a: { b: 1 } }])).toBe(74 + 1 + '{"b":1}'.length + 8)
  })

  it('streams only when the estimate is **over** the threshold, not when it is equal', () => {
    vi.stubGlobal('showSaveFilePicker', vi.fn())

    expect(STREAM_SIZE_THRESHOLD).toBe(25_000_000)
    expect(estimateExportSize(10_000, sampleOf(2_417))).toBe(STREAM_SIZE_THRESHOLD)
    expect(shouldStreamToFile(10_000, sampleOf(2_417))).toBe(false)
    expect(shouldStreamToFile(10_001, sampleOf(2_417))).toBe(true)
  })

  it('when the sample cannot be read (it throws, or an empty list), uses the earlier threshold of 10,000 rows, so the estimate never blocks an export', () => {
    vi.stubGlobal('showSaveFilePicker', vi.fn())
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const throws = () => {
      throw new Error('no table')
    }

    expect(estimateExportSize(5, throws)).toBeNull()
    expect(estimateExportSize(5, () => [])).toBeNull()
    expect(shouldStreamToFile(10_000, throws)).toBe(false)
    expect(shouldStreamToFile(10_001, throws)).toBe(true)
    expect(shouldStreamToFile(10_000, () => [])).toBe(false)
    expect(shouldStreamToFile(10_001, () => [])).toBe(true)
  })

  it('does not stream or even read the sample when the row count is unknown or 0, or without File System Access', () => {
    const readSample = vi.fn(sampleOf(1_000_000))

    vi.stubGlobal('showSaveFilePicker', vi.fn())
    expect(shouldStreamToFile(null, readSample)).toBe(false)
    expect(shouldStreamToFile(0, readSample)).toBe(false)

    vi.stubGlobal('showSaveFilePicker', undefined)
    expect(shouldStreamToFile(1_000_000, readSample)).toBe(false)

    expect(readSample).not.toHaveBeenCalled()
  })
})
