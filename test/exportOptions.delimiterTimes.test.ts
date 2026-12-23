import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  CSV_DELIMITER_CHARS,
  COLUMN_SETTING_NAMES,
  DEFAULT_EXPORT_OPTIONS,
  EXPORT_SETTING_NAMES,
  FILE_SETTING_NAMES,
  appliedCsvDelimiter,
  appliedDocumentTimes,
  isSameExportOptions,
  toExportOptions,
} from '../utils/exportOptions'
import {
  CREATE_TIME_COLUMN,
  UPDATE_TIME_COLUMN,
  createEntityFileWriter,
  entitiesToCsv,
  withDocumentPath,
  withDocumentTimes,
} from '../entrypoints/app.content/firestore/util'
import type { FileSink } from '../entrypoints/app.content/firestore/util'
import {
  documentById,
  extendDocumentById,
  pruneDocumentById,
  resetDocumentById,
} from '../entrypoints/app.content/firestore/store'
import { cachedDocuments } from './helpers/cache'

// **This is a regression test.** The two settings of 2026-10-10: the CSV delimiter (`csvDelimiter`) and the document
// time columns (`documentTimes`). The hook level (files and events) is covered by useApp.exportOptions.test.ts (query
// builder) and useApp.pipeline.test.ts (editor). This file covers the rules below that: reading stored values,
// filtering by plan and format, where the columns are inserted, the bytes of a streamed file against a file made at
// once, and the two times in the cache.

const BOM = '﻿'
const ROOT = 'projects/firexport-test/databases/(default)/documents'

function fakeSink() {
  const chunks: string[] = []

  const sink: FileSink = {
    write: async (chunk) => {
      chunks.push(chunk)
    },
    close: async () => {},
    abort: async () => {},
  }

  return { sink, text: () => chunks.join('') }
}

afterEach(() => {
  resetDocumentById()
})

describe('reading stored values', () => {
  it('a value stored by a version without the two fields (before 2026-10-10) reads as the same file as before: comma, time columns off', () => {
    expect(toExportOptions({ flattenCsv: true, documentPath: true, jsonLayout: 'lines' })).toEqual({
      ...DEFAULT_EXPORT_OPTIONS,
      flattenCsv: true,
      documentPath: true,
      jsonLayout: 'lines',
    })
    expect(DEFAULT_EXPORT_OPTIONS).toMatchObject({ csvDelimiter: 'comma', documentTimes: false })
  })

  it('an unknown delimiter is a comma (the character `;` is not a name either, so it is unknown), and a time setting that is not a boolean is off', () => {
    expect(toExportOptions({ csvDelimiter: ';', documentTimes: 'true' })).toMatchObject({
      csvDelimiter: 'comma',
      documentTimes: false,
    })
    expect(toExportOptions({ csvDelimiter: 'semicolon', documentTimes: true })).toMatchObject({
      csvDelimiter: 'semicolon',
      documentTimes: true,
    })
  })

  it('Save in the settings screen also notices changes to the two new fields', () => {
    expect(isSameExportOptions(DEFAULT_EXPORT_OPTIONS, { ...DEFAULT_EXPORT_OPTIONS, csvDelimiter: 'semicolon' })).toBe(
      false,
    )
    expect(isSameExportOptions(DEFAULT_EXPORT_OPTIONS, { ...DEFAULT_EXPORT_OPTIONS, documentTimes: true })).toBe(false)
  })

  it('the rows are four in the file tab (type-preserving JSON is below JSON format since 2026-10-14) and two in the columns tab, and together they are the whole drawing order', () => {
    expect(FILE_SETTING_NAMES).toEqual(['flattenCsv', 'csvDelimiter', 'jsonLayout', 'jsonTypes'])
    expect(COLUMN_SETTING_NAMES).toEqual(['documentPath', 'documentTimes'])
    expect([...FILE_SETTING_NAMES, ...COLUMN_SETTING_NAMES]).toEqual(EXPORT_SETTING_NAMES)
  })
})

describe('filtering by plan and format', () => {
  const on = { ...DEFAULT_EXPORT_OPTIONS, csvDelimiter: 'semicolon' as const, documentTimes: true }

  it('the delimiter applies only to CSV, on every plan, and is null for JSON', () => {
    expect(appliedCsvDelimiter('csv', on)).toBe('semicolon')
    expect(appliedCsvDelimiter('csv', DEFAULT_EXPORT_OPTIONS)).toBe('comma')
    expect(appliedCsvDelimiter('json', on)).toBeNull()
    expect(CSV_DELIMITER_CHARS).toEqual({ comma: ',', semicolon: ';' })
  })

  it('document times apply only to Native results on advanced, not to basic or Mongo even when turned on', () => {
    expect(appliedDocumentTimes(on, { plan: 'advanced' })).toBe(true)
    expect(appliedDocumentTimes(on, { plan: 'advanced', isMongo: true })).toBe(false)
    expect(appliedDocumentTimes(on, { plan: 'basic' })).toBe(false)
    expect(appliedDocumentTimes(DEFAULT_EXPORT_OPTIONS, { plan: 'advanced' })).toBe(false)
  })
})

describe('withDocumentTimes: where the columns are inserted', () => {
  const times = { createTime: '2026-08-24T04:05:12.474381Z', updateTime: '2026-09-01T10:00:00Z' }

  it('puts the two right after Document ID, with ISO as the exact text on the wire', () => {
    const row = withDocumentTimes({ 'Document ID': 'u1', name: 'Ann' }, times, 'iso')

    expect(Object.keys(row)).toEqual(['Document ID', CREATE_TIME_COLUMN, UPDATE_TIME_COLUMN, 'name'])
    expect(row).toMatchObject({ 'Create Time': times.createTime, 'Update Time': times.updateTime })
  })

  it('puts them after the path column when there is one, and the order is the same when the path column is added later', () => {
    const scope = { scopeType: 'collection', collectionPath: 'users' }
    const pathFirst = withDocumentTimes(withDocumentPath({ 'Document ID': 'u1', name: 'Ann' }, scope), times, 'iso')
    const timesFirst = withDocumentPath(withDocumentTimes({ 'Document ID': 'u1', name: 'Ann' }, times, 'iso'), scope)
    const order = ['Document ID', 'Document Path', CREATE_TIME_COLUMN, UPDATE_TIME_COLUMN, 'name']

    expect(Object.keys(pathFirst)).toEqual(order)
    expect(Object.keys(timesFirst)).toEqual(order)
  })

  it('follows the chosen timestamp format: Unix milliseconds are a number, spreadsheet is text in this time zone', () => {
    expect(withDocumentTimes({ 'Document ID': 'u1' }, times, 'unixMillis')).toEqual({
      'Document ID': 'u1',
      'Create Time': Date.UTC(2026, 7, 24, 4, 5, 12, 474),
      'Update Time': Date.UTC(2026, 8, 1, 10, 0, 0),
    })
    // INFO: The text for each time zone is covered by valueFormat.test.ts (formatTimestamp). This only checks that the
    // value went through that rule: the shape with the fractional seconds dropped.
    expect(withDocumentTimes({ 'Document ID': 'u1' }, times, 'spreadsheet')['Create Time']).toMatch(
      /^2026-08-2[34] \d{2}:\d{2}:12$/,
    )
  })

  it('inserts nothing and returns the row as received when the times are unknown, there is no Document ID, or either name exists as a real field', () => {
    const row = { 'Document ID': 'u1', name: 'Ann' }
    const aggregate = { n: 3, total: 36 }
    const mine = { 'Document ID': 'u1', 'Update Time': 'mine' }

    expect(withDocumentTimes(row, undefined, 'iso')).toBe(row)
    expect(withDocumentTimes(aggregate, times, 'iso')).toBe(aggregate)
    expect(withDocumentTimes(mine, times, 'iso')).toBe(mine)
  })

  it('leaves an empty string when only one time is unknown, because with only one of the columns the CSV column order would vary from row to row', () => {
    expect(
      withDocumentTimes({ 'Document ID': 'u1' }, { createTime: null, updateTime: times.updateTime }, 'iso'),
    ).toEqual({ 'Document ID': 'u1', 'Create Time': '', 'Update Time': times.updateTime })
  })
})

describe('CSV delimiter: a file made at once and a streamed file', () => {
  const rows = [
    { 'Document ID': 'a', note: 'x;y', tags: ['p'] },
    { 'Document ID': 'b', note: 'he said "hi"\nbye', tags: ['q', 'r'], late: 'only here' },
  ]

  it('only the separator between cells is `;`, and the rules for quotes and line breaks stay the same', () => {
    expect(entitiesToCsv(rows, { flatten: false, delimiter: ';' })).toBe(
      '"Document ID";"note";"tags";"late"\n' +
        '"a";"x;y";"[""p""]";""\n' +
        '"b";"he said ""hi""\nbye";"[""q"",""r""]";"only here"',
    )
  })

  it('is a comma when no delimiter is passed, as before', () => {
    expect(entitiesToCsv(rows, { flatten: false })).toBe(entitiesToCsv(rows, { flatten: false, delimiter: ',' }))
  })

  it('a file streamed page by page equals a file made at once down to the byte, also with flattening', async () => {
    const { sink, text } = fakeSink()
    const options = { flatten: true, delimiter: ';' as const }
    const writer = createEntityFileWriter(sink, 'csv', options)

    await writer.writePage(rows.slice(0, 1))
    await writer.writePage(rows.slice(1))
    await writer.finish()

    expect(text()).toBe(`${BOM}${entitiesToCsv(rows, options)}`)
    expect(text().split('\n')[0]).toBe(`${BOM}"Document ID";"note";"tags.0";"tags.1";"late"`)
  })
})

describe('the two times in the cache', () => {
  it('are kept inside the cached document, and those of another database are dropped with the whole document', () => {
    const here = `${ROOT}/users/u1`
    const there = 'projects/firexport-test/databases/other/documents/users/u1'
    const times = { createTime: '2026-08-24T04:05:12.474381Z', updateTime: '2026-08-24T04:05:12.474381Z' }

    extendDocumentById(cachedDocuments({ [here]: { a: 1 }, [there]: { a: 2 } }, times))
    pruneDocumentById('projects/firexport-test/databases/(default)')

    expect(Object.keys(documentById)).toEqual([here])
    expect(documentById[here]).toMatchObject(times)
  })

  it('keeps createTime and updateTime of a real Listen capture as the exact text', async () => {
    vi.resetModules()

    const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
    const store = await import('../entrypoints/app.content/firestore/store')
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/listen-channel/single.json', import.meta.url), 'utf8'),
    ) as { chunks: string[] }

    for (const chunk of fixture.chunks) {
      saveFirestoreData({ firestoreStreamId: 'stream-1', firestoreChunkedText: chunk }, null as any)
    }

    // A cached document is everything in the wire document except its name (the key): the fields are Value JSON, and
    // the times are not mixed with the fields.
    expect(store.documentById[`${ROOT}/test/bz5GfWEmkOKuPoTXBkrs`]).toEqual({
      fields: { a: { stringValue: 'aaa' } },
      createTime: '2026-08-24T04:05:12.474381Z',
      updateTime: '2026-08-24T04:05:12.474381Z',
    })
  })
})
