/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { downloadReport, reportCsv } from '../entrypoints/app.content/import/report'
import { captureDownloads } from './helpers/firestoreApp'

// **This is a regression test.** The report file of the import (entrypoints/app.content/import/report.ts, 2026-10-12),
// shared by the two surfaces (Firestore and Authentication). **The bytes are the same** as those of `preview.reportCsv`
// in the old version: a BOM, the columns `row,document_id,result,code,field,message`, double quotes around every cell
// (a quote inside is doubled), line breaks as `\n`, and a line break at the end. The text is not translated. The name
// of the download and its MIME type are pinned too.

afterEach(() => {
  vi.useRealTimers()
})

describe('reportCsv', () => {
  it('the same bytes as the old version: BOM, header row, double quotes around every cell, line break at the end', () => {
    const text = reportCsv([
      { row: 2, id: 'u2', result: 'skipped', code: 'value_invalid', field: 'age', message: 'expected boolean' },
      {
        row: 1,
        id: 'u1',
        result: 'failed',
        code: 'ALREADY_EXISTS',
        field: '',
        message: 'Document "u1" already exists',
      },
    ])

    expect(text).toBe(
      '\ufeff"row","document_id","result","code","field","message"\n' +
        '"2","u2","skipped","value_invalid","age","expected boolean"\n' +
        '"1","u1","failed","ALREADY_EXISTS","","Document ""u1"" already exists"\n',
    )
  })

  it('has the header row even without lines. The surface decides the name of the ID column', () => {
    expect(reportCsv([], 'uid')).toBe('\ufeff"row","uid","result","code","field","message"\n')
  })

  it('commas and line breaks in a cell stay as they are inside the quotes', () => {
    expect(
      reportCsv([{ row: 1, id: 'a,b', result: 'failed', code: 'X', field: '', message: 'line1\nline2' }]).split(
        '\n',
      )[1],
    ).toBe('"1","a,b","failed","X","","line1')
  })
})

describe('downloadReport', () => {
  it('downloads as firexport_import_report_<unix seconds>.csv, text/csv', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-12T00:00:00Z'))

    const downloads = captureDownloads()

    downloadReport('\ufeff"row"\n')

    expect(downloads).toHaveLength(1)
    expect(downloads[0]?.filename).toBe(`firexport_import_report_${Date.parse('2026-10-12T00:00:00Z') / 1000}.csv`)
    expect(downloads[0]?.blob.type).toBe('text/csv;charset=utf-8')
    expect(await downloads[0]?.blob.text()).toBe('\ufeff"row"\n')
  })
})
