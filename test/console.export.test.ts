/** @vitest-environment happy-dom */
import { execFileSync } from 'node:child_process'
import { MESSAGES } from '../utils/i18n/messages'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CDP_PORT, launchCommand, requireEnv } from '../scripts/console-cdp.mjs'
import { ENVIRONMENT_ERROR_CODES } from '../scripts/console-contract.mjs'
// **The runner can be imported.** Its entry point is behind the isEntrypoint gate, so importing it alone neither
// attaches nor clicks. That gate was added precisely for the "producer" describe below.
import { makeDownloadDir } from '../scripts/console-export.mjs'
import {
  firexportClickExport,
  firexportCollectionGroupProbe,
  firexportPreflightProbe,
} from '../scripts/console-export-probe.mjs'
import {
  DEFAULT_HARD_TIMEOUT_MS,
  EXPORT_ENVIRONMENT_ERROR_CODES,
  EXPORT_FAILURE_ERROR_CODES,
  classifyDialog,
  decideExitCode,
  decodeExportBytes,
  deleteCommandRefusal,
  deriveCsvFromEntities,
  displayOneLine,
  exitCodeForExportErrorCode,
  formatReportLines,
  hasUtf8Bom,
  isOrderPreservingSubsequence,
  maskDialogMessage,
  maskLabelShape,
  parseCsv,
  parseExportFilename,
  parseExportJson,
  parseRowWarning,
  parseTimeoutMs,
  shellQuote,
  verifyExport,
} from '../scripts/console-export-verify.mjs'

// **This is a regression test.** Unlike most of test/, it does not pin existing behavior as it is; it asserts that the
// pure parts of the newly written Tier 2 (export verification) harness **behave correctly**. It is not a
// characterization test.
//
// To be clear about what is proven here and what is not:
//  - Proven: which file bytes become which verdict, that a legitimate shortfall (dropped empty rows, a dropped single
//    Document-ID row) is not reported as a fault, that dialog messages become findings, the classification of exit
//    codes, and that **the report never repeats a single character of a cell value.**
//  - Not proven: the CDP transport, the clicks, the download redirection and the collecting of dialogs. All of them
//    need a browser, and this suite does not launch one. The fixtures below are synthetic files, not files that came
//    out of the real console.

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

function csvBytes(text: string, { bom = true }: { bom?: boolean } = {}) {
  const body = Buffer.from(text, 'utf-8')

  return bom ? Buffer.concat([BOM, body]) : body
}

function jsonBytes(entities: unknown, { bom = false }: { bom?: boolean } = {}) {
  const body = Buffer.from(JSON.stringify(entities, null, 2), 'utf-8')

  return bom ? Buffer.concat([BOM, body]) : body
}

const NOW = 1_756_181_460_000

type Leg = { [key: string]: any }

// The return type is loose on purpose. Each `it` changes one spot of the fixture to build a failure path, and the
// inferred literal types would block that every time with `never` or `undefined`, so we would be wrestling with types
// instead of testing. What has to hold here is the verdict of verifyExport, not the type of the fixture.
function baseInput(overrides: { [key: string]: any } = {}): { [key: string]: any } {
  const entities = [
    { 'Document ID': 'a1', name: 'alpha', count: 1 },
    { 'Document ID': 'b2', name: 'beta', count: 2 },
  ]

  const legs: Leg[] = [
    {
      format: 'csv',
      suggestedFilename: `firexport_${NOW}.csv`,
      bytes: csvBytes(deriveCsvFromEntities(entities)),
      downloadNames: [`firexport_${NOW}.csv`],
    },
    {
      format: 'json',
      suggestedFilename: `firexport_${NOW}.json`,
      bytes: jsonBytes(entities),
      downloadNames: [`firexport_${NOW}.json`],
    },
  ]

  return {
    run: {
      capturedAt: '2026-08-26T04:11:00Z',
      browser: 'Chrome/151.0.7922.174',
      protocol: '1.3',
      url: 'https://console.firebase.google.com/project/{project}/firestore/databases/{database}/data/{path}?view=query-view&scopeType=collection',
      plan: 'basic',
      formats: ['csv', 'json'],
      rowCount: 2,
      columnCount: 3,
      pagesObserved: 1,
      clicks: 2,
      readOnly: false,
      startedAt: NOW - 5_000,
      finishedAt: NOW + 5_000,
      elapsedMs: 10_000,
    },
    legs,
    dialogs: [],
    pageConsole: [],
    tableHeaders: ['Document ID', 'name', 'count', 'subcollection'],
    scrapableRowCount: 2,
    singlePage: true,
    firstPage: true,
    labelTotal: 2,
    rangeLabelBefore: '1 - 2 / 2',
    rangeLabelAfter: '1 - 2 / 2',
    consoleAfter: { rowCount: 2, prevButton: true, nextButton: true, rangeLabel: true },
    matchedBy: 'class',
    collectionGroupAnswer: 'not-answerable-from-this-tab',
    // The shape the runner really sends: makeDownloadDir also tells which branch it took.
    artifacts: { dir: '/var/folders/x/firexport-tier2-9f3a1c', provenance: 'harness-temp', files: [] },
    ...overrides,
  }
}

function statusOf(result: ReturnType<typeof verifyExport>, id: string) {
  return result.checks.find((check) => check.id === id)?.status ?? '(none)'
}

describe('a clean export passes', () => {
  it('both legs, csv and json, are all green and the exit code is 0', () => {
    const result = verifyExport(baseInput())

    expect(result.checks.filter((check) => check.status === 'fail')).toEqual([])
    expect(result.exitCode).toBe(0)
  })

  it('with even one SKIP, the report always says so below the summary', () => {
    // Without the json leg, the comparison of the two formats is SKIPped. That has to be visible even with exit 0.
    const input = baseInput()
    input.legs = [input.legs[0]]
    input.run.formats = ['csv']
    input.run.clicks = 1

    const result = verifyExport(input)

    expect(result.exitCode).toBe(0)
    expect(statusOf(result, 'crossFormat.identical')).toBe('skip')
    expect(result.lines.join('\n')).toContain('SKIP is not a pass')
  })

  it('without a single click, a green run still does not end with 0', () => {
    const result = decideExitCode({ checks: [{ id: 'x', status: 'pass', reason: '' }], run: { clicks: 0 } })

    expect(result.code).toBe(2)
  })

  it('no judged check at all is a harness bug, not a pass', () => {
    const result = decideExitCode({ checks: [{ id: 'x', status: 'skip', reason: '' }], run: { clicks: 1 } })

    expect(result.code).toBe(3)
  })
})

describe('UTF-8 BOM: present in CSV, absent in JSON', () => {
  it('looks at the BOM as bytes, not as a decoded string', () => {
    expect(hasUtf8Bom(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toBe(true)
    expect(hasUtf8Bom(Buffer.from('a,b\n1,2', 'utf-8'))).toBe(false)
    expect(hasUtf8Bom(Buffer.from([0xef, 0xbb]))).toBe(false)
    expect(hasUtf8Bom(null)).toBe(false)
  })

  it('a CSV without a BOM fails (the regression fixed in df8ec7a)', () => {
    const input = baseInput()
    input.legs[0].bytes = csvBytes(decodeExportBytes(input.legs[0].bytes), { bom: false })

    const result = verifyExport(input)

    expect(statusOf(result, 'csv.bom')).toBe('fail')
    expect(result.exitCode).toBe(1)
    expect(result.lines.join('\n')).toContain('Windows Excel')
  })

  it('a JSON with a BOM fails: util.ts makes this asymmetry on purpose', () => {
    const input = baseInput()
    input.legs[1].bytes = jsonBytes(JSON.parse(decodeExportBytes(input.legs[1].bytes)), { bom: true })

    const result = verifyExport(input)

    expect(statusOf(result, 'json.noBom')).toBe('fail')
    expect(result.lines.join('\n')).toContain('RFC 8259')
  })

  it('JSON.parse still passes with a BOM, so the two failures do not overlap', () => {
    const input = baseInput()
    input.legs[1].bytes = jsonBytes(JSON.parse(decodeExportBytes(input.legs[1].bytes)), { bom: true })

    const result = verifyExport(input)

    // decodeExportBytes strips the BOM, so shape still passes. Only the BOM failure is left.
    expect(statusOf(result, 'json.shape')).toBe('pass')
  })
})

describe('CSV parsing', () => {
  it('reads line breaks and doubled quotes inside quotes as one cell', () => {
    const { rows, unterminatedQuote } = parseCsv('"a","b\nc","d""e"\n"1","2","3"')

    expect(unterminatedQuote).toBe(false)
    expect(rows).toEqual([
      ['a', 'b\nc', 'd"e'],
      ['1', '2', '3'],
    ])
  })

  it('reports a quote that is still open at the end', () => {
    expect(parseCsv('"a","b').unterminatedQuote).toBe(true)
  })

  it('csv.parses catches a truncated file', () => {
    const input = baseInput()
    input.legs[0].bytes = csvBytes('"Document ID","name"\n"a1","alpha')

    const result = verifyExport(input)

    expect(statusOf(result, 'csv.parses')).toBe('fail')
  })

  it('a column count that varies by row is not a parsing failure: csv.rectangular judges that separately', () => {
    // Before 2026-09-23 shifted columns were a bug pinned as it was, so this only produced the 'shifted columns'
    // diagnostic. Now the columns are the union over all rows and a missing cell is an empty cell, so a row with a
    // different number of fields is a regression.
    const input = baseInput()
    input.legs[0].bytes = csvBytes('"Document ID","name","count"\n"a1","alpha","1"\n"b2","beta"')
    input.legs = [input.legs[0]]
    input.run.clicks = 1

    const result = verifyExport(input)

    expect(statusOf(result, 'csv.parses')).toBe('pass')
    expect(statusOf(result, 'csv.rectangular')).toBe('fail')
    expect(result.lines.join('\n')).toContain('Rows whose field count differs from the header: 1.')
  })

  it('csv.rectangular is green when every row has the same number of fields', () => {
    const result = verifyExport(baseInput())

    expect(statusOf(result, 'csv.rectangular')).toBe('pass')
  })
})

describe('headers', () => {
  it('a CSV header that is a subsequence of the th order passes (subcollection columns are left out normally)', () => {
    expect(isOrderPreservingSubsequence(['a', 'c'], ['a', 'b', 'c', 'd'])).toEqual({
      ok: true,
      firstDivergentIndex: -1,
    })
  })

  it('reports the index where the order diverges', () => {
    expect(isOrderPreservingSubsequence(['c', 'a'], ['a', 'b', 'c'])).toEqual({ ok: false, firstDivergentIndex: 1 })
  })

  it("a header that disagrees with th fails, and the report carries **only the index** (column names are the maintainer's schema)", () => {
    const entities = [{ 'Document ID': 'a1', secretColumnName: 'x' }]
    const input = baseInput()
    input.legs = [
      {
        format: 'csv',
        suggestedFilename: `firexport_${NOW}.csv`,
        bytes: csvBytes(deriveCsvFromEntities(entities)),
        downloadNames: [`firexport_${NOW}.csv`],
      },
    ]
    input.run.clicks = 1
    input.scrapableRowCount = 1
    input.labelTotal = 1
    input.tableHeaders = ['Document ID', 'anotherColumn']

    const result = verifyExport(input)

    expect(statusOf(result, 'header.subsequence')).toBe('fail')
    expect(result.lines.join('\n')).toContain('header[1]')
    expect(result.lines.join('\n')).not.toContain('secretColumnName')
    expect(result.lines.join('\n')).not.toContain('anotherColumn')
  })

  it('with several pages, columns first seen on a later page (not in the th of page 1) are left out of the order check: that is the union, not a shift', () => {
    const entities = [
      { 'Document ID': 'a1', name: 'alpha' },
      { 'Document ID': 'b2', name: 'beta', laterColumn: 'x' },
    ]
    const input = baseInput()
    input.legs[0].bytes = csvBytes(deriveCsvFromEntities(entities))
    input.legs[1].bytes = jsonBytes(entities)
    input.tableHeaders = ['Document ID', 'name']
    input.singlePage = false

    const result = verifyExport(input)

    expect(statusOf(result, 'header.subsequence')).toBe('pass')
    expect(result.lines.join('\n')).toContain('columns that first appear on a later page, left out: 1)')
    expect(result.lines.join('\n')).not.toContain('laterColumn')
  })

  it('on a single page a column missing from th still fails: a file cannot have a column that the page does not have', () => {
    const entities = [{ 'Document ID': 'a1', name: 'alpha', ghost: 'x' }]
    const input = baseInput()
    input.legs = [
      {
        format: 'csv',
        suggestedFilename: `firexport_${NOW}.csv`,
        bytes: csvBytes(deriveCsvFromEntities(entities)),
        downloadNames: [`firexport_${NOW}.csv`],
      },
    ]
    input.run.clicks = 1
    input.scrapableRowCount = 1
    input.labelTotal = 1
    input.tableHeaders = ['Document ID', 'name']

    const result = verifyExport(input)

    expect(statusOf(result, 'header.subsequence')).toBe('fail')
  })

  it('SKIPs without judging when the starting page is not page 1', () => {
    const input = baseInput()
    input.firstPage = false

    const result = verifyExport(input)

    expect(statusOf(result, 'header.subsequence')).toBe('skip')
  })

  it("a first header field other than 'Document ID' fails (the read key becomes '/…/undefined')", () => {
    const input = baseInput()
    input.legs[0].bytes = csvBytes('"name","Document ID"\n"alpha","a1"')
    input.legs = [input.legs[0]]
    input.run.clicks = 1

    const result = verifyExport(input)

    expect(statusOf(result, 'header.documentIdFirst')).toBe('fail')
  })
})

describe('Document ID', () => {
  it('an empty Document ID fails and reports **only the index**', () => {
    const entities = [
      { 'Document ID': 'a1', name: 'alpha' },
      { 'Document ID': '', name: 'beta' },
    ]
    const input = baseInput()
    input.legs = [
      {
        format: 'json',
        suggestedFilename: `firexport_${NOW}.json`,
        bytes: jsonBytes(entities),
        downloadNames: [`firexport_${NOW}.json`],
      },
    ]
    input.run.clicks = 1

    const result = verifyExport(input)

    expect(statusOf(result, 'row.documentIdPresent')).toBe('fail')
    expect(result.lines.join('\n')).toContain('indexes: 1)')
  })

  it('duplicate Document IDs fail and report the count and the indexes, not the values', () => {
    const entities = [
      { 'Document ID': 'dup', name: 'alpha' },
      { 'Document ID': 'dup', name: 'beta' },
    ]
    const input = baseInput()
    input.legs = [
      {
        format: 'json',
        suggestedFilename: `firexport_${NOW}.json`,
        bytes: jsonBytes(entities),
        downloadNames: [`firexport_${NOW}.json`],
      },
    ]
    input.run.clicks = 1

    const result = verifyExport(input)

    expect(statusOf(result, 'row.documentIdUnique')).toBe('fail')
    expect(result.lines.join('\n')).toContain('repeated Document IDs: 1 (')
    expect(result.lines.join('\n')).not.toContain('dup')
  })

  it('a first key that varies by row fails (scrapTable always follows the th order, with Document ID as the first column)', () => {
    const entities = [
      { 'Document ID': 'a1', name: 'alpha' },
      { name: 'beta', 'Document ID': 'b2' },
    ]
    const input = baseInput()
    input.legs = [
      {
        format: 'json',
        suggestedFilename: `firexport_${NOW}.json`,
        bytes: jsonBytes(entities),
        downloadNames: [`firexport_${NOW}.json`],
      },
    ]
    input.run.clicks = 1

    const result = verifyExport(input)

    expect(statusOf(result, 'row.everyRowDocumentIdFirst')).toBe('fail')
    expect(result.lines.join('\n')).toContain('indexes: 1)')
  })
})

describe('when the two formats disagree', () => {
  it('different row counts fail', () => {
    const input = baseInput()
    input.legs[1].bytes = jsonBytes([{ 'Document ID': 'a1', name: 'alpha', count: 1 }])

    const result = verifyExport(input)

    expect(statusOf(result, 'row.countConsistentAcrossFormats')).toBe('fail')
    expect(result.exitCode).toBe(1)
  })

  it('different sets of IDs are a SKIP, not a FAIL (the collection may have moved in between)', () => {
    const input = baseInput()
    input.legs[1].bytes = jsonBytes([
      { 'Document ID': 'z9', name: 'alpha', count: 1 },
      { 'Document ID': 'y8', name: 'beta', count: 2 },
    ])

    const result = verifyExport(input)

    expect(statusOf(result, 'crossFormat.identical')).toBe('skip')
  })

  it('the same set of IDs with different values is a real asymmetry and fails', () => {
    const input = baseInput()
    input.legs[1].bytes = jsonBytes([
      { 'Document ID': 'a1', name: 'ALPHA', count: 1 },
      { 'Document ID': 'b2', name: 'beta', count: 2 },
    ])

    const result = verifyExport(input)

    expect(statusOf(result, 'crossFormat.identical')).toBe('fail')
  })

  it('keys that differ by row do not turn it red: the re-derivation is the same column union as csv.ts', () => {
    // Before 2026-09-23 entitiesToCsv wrote this shape with shifted columns, and the re-derivation reproduced even that
    // shift. Now both use the union (Document ID, name, other) with empty cells.
    const entities = [
      { 'Document ID': 'a1', name: 'alpha' },
      { 'Document ID': 'b2', other: 'beta' },
    ]
    const input = baseInput()
    input.legs[0].bytes = csvBytes(deriveCsvFromEntities(entities))
    input.legs[1].bytes = jsonBytes(entities)
    input.tableHeaders = ['Document ID', 'name', 'other']

    const result = verifyExport(input)

    expect(statusOf(result, 'crossFormat.identical')).toBe('pass')
    expect(statusOf(result, 'csv.rectangular')).toBe('pass')
  })
})

describe('integers beyond 2^53 (2026-10-09)', () => {
  // Once the product wrote large integers as exact literals, a check that simply ran JSON.parse on the JSON file lost
  // the last digits **on the reading side**, and the re-derived CSV differed from the real CSV: a false failure that
  // turns a good run red. The text of the file is written by hand (JSON.stringify cannot produce that text).
  const JSON_TEXT =
    '[\n  {\n    "Document ID": "a1",\n    "big": 9007199254740993,\n    "max": 9223372036854775807,\n' +
    '    "map": {\n      "n": -9007199254740993\n    }\n  }\n]'
  const CSV_TEXT =
    '"Document ID","big","max","map"\n"a1","9007199254740993","9223372036854775807","{""n"":-9007199254740993}"'

  it('parseExportJson keeps the original text: safe integers and floats are what JSON.parse gives', () => {
    const [entity] = parseExportJson(JSON_TEXT)

    expect(JSON.stringify(entity)).toBe(
      '{"Document ID":"a1","big":9007199254740993,"max":9223372036854775807,"map":{"n":-9007199254740993}}',
    )
    expect(parseExportJson('[1, 1.5, 1e21]')).toEqual([1, 1.5, 1e21])
  })

  it('two exact files pass crossFormat.identical', () => {
    const input = baseInput()
    input.legs[0].bytes = csvBytes(CSV_TEXT)
    input.legs[1].bytes = Buffer.from(JSON_TEXT, 'utf-8')
    input.run.rowCount = 1
    input.scrapableRowCount = 1
    input.labelTotal = 1
    input.tableHeaders = ['Document ID', 'big', 'max', 'map']

    const result = verifyExport(input)

    expect(statusOf(result, 'crossFormat.identical')).toBe('pass')
  })
})

describe('deriveCsvFromEntities: the same bytes as entitiesToCsv in util.ts', () => {
  // This is a reimplementation, so if the two copies diverge, crossFormat.identical FAILs a good file. Only the shape
  // with the options off is compared: in a browser with options turned on the runner presses nothing
  // (EXPORT_OPTIONS_SET).
  it.each([
    [
      'the same keys',
      [
        { 'Document ID': 'a', n: 1 },
        { 'Document ID': 'b', n: 2 },
      ],
    ],
    [
      'missing keys',
      [
        { 'Document ID': 'a', n: 1, m: 'x' },
        { 'Document ID': 'b', m: 'y' },
      ],
    ],
    [
      'keys in a different order',
      [
        { a: 1, b: 2 },
        { b: 3, a: 4 },
      ],
    ],
    [
      'a key first seen in a later row',
      [{ 'Document ID': 'a', age: 1 }, { 'Document ID': 'b', name: 'n', age: 2 }, { z: 0 }],
    ],
    ['map, array and null', [{ m: { x: 1 }, t: [1, 'a'], z: null }]],
    ['an empty list', []],
  ])('%s', async (_, entities) => {
    const { entitiesToCsv } = await import('../entrypoints/app.content/firestore/util')

    expect(deriveCsvFromEntities(entities)).toBe(entitiesToCsv(entities))
  })
})

describe('file names', () => {
  it('parses the time and the extension: there is no basic/advanced part (2026-12-15)', () => {
    expect(parseExportFilename('firexport_1756181460.csv')).toEqual({
      unix: 1_756_181_460,
      ext: 'csv',
    })
    expect(parseExportFilename('firexport_1.json')?.ext).toBe('json')
    expect(parseExportFilename('firexport_basic_1756181460.csv')).toBeNull()
    expect(parseExportFilename('firexport_1756181460 (1).csv')).toBeNull()
    expect(parseExportFilename('export.csv')).toBeNull()
  })

  it('a timestamp outside the run window fails', () => {
    const input = baseInput()
    input.legs[0].suggestedFilename = 'firexport_1.csv'
    input.legs[0].downloadNames = ['firexport_1.csv']

    const result = verifyExport(input)

    expect(statusOf(result, 'file.name[csv]')).toBe('fail')
    expect(result.lines.join('\n')).toContain('Date.now()')
  })

  it('an error txt in basic fails', () => {
    const input = baseInput()
    input.legs[0].downloadNames = [`firexport_${NOW}.csv`, `firexport_error_${NOW}.txt`]

    const result = verifyExport(input)

    expect(statusOf(result, 'file.noErrorTxt[csv]')).toBe('fail')
  })

  it('two export files from one click fail (the bug of the missing reentrancy guard)', () => {
    const input = baseInput()
    input.legs[0].downloadNames = [`firexport_${NOW}.csv`, `firexport_${NOW + 1}.csv`]

    const result = verifyExport(input)

    expect(statusOf(result, 'file.single[csv]')).toBe('fail')
  })
})

describe('row count comparison: a legitimate shortfall is not reported as a fault', () => {
  it('scrapTable legitimately drops rows whose cells are all empty and a single Document-ID row: the difference from the label is a diagnostic, not a verdict', () => {
    // The label says 5 rows but the file has only 2. That is a legitimate shortfall.
    const input = baseInput()
    input.labelTotal = 5
    input.scrapableRowCount = 2

    const result = verifyExport(input)

    expect(result.checks.filter((check) => check.status === 'fail')).toEqual([])
    expect(result.exitCode).toBe(0)
    expect(result.diagnostics.some((d) => d.id === 'label check' && d.value.includes('(3 short)'))).toBe(true)
  })

  it('scraping more than the label says is pointed out in a diagnostic as the negative missingCount path', () => {
    const input = baseInput()
    input.labelTotal = 1

    const result = verifyExport(input)

    expect(
      result.diagnostics.some((d) => d.id === 'label check' && d.value.includes('missingCount goes negative')),
    ).toBe(true)
    expect(result.exitCode).toBe(0)
  })

  it('even the rows that were on the screen are missing from the file: there is no excuse for that, so it fails', () => {
    const input = baseInput()
    input.singlePage = false
    input.scrapableRowCount = 50

    const result = verifyExport(input)

    expect(statusOf(result, 'row.countAtLeastVisible')).toBe('fail')
  })

  it('a single page has to match exactly', () => {
    const input = baseInput()
    input.scrapableRowCount = 3

    const result = verifyExport(input)

    expect(statusOf(result, 'row.countAtLeastVisible')).toBe('fail')
  })
})

describe('dialogs: the most valuable signal this tool can give', () => {
  it('classifies the three messages of useApp.tsx', () => {
    expect(classifyDialog('No data to export')).toBe('no-data')
    expect(classifyDialog('fail to export')).toBe('export-failed')
    expect(
      classifyDialog('Exported 128 of 130 rows. Some pages may have been skipped — please try exporting again.'),
    ).toBe('row-warning')
    expect(classifyDialog('Are you sure?')).toBe('unknown')
    expect(classifyDialog(undefined)).toBe('unknown')
  })

  it('the messages follow the language of the console (2026-09-27), so Korean, Japanese and German alerts fall into the same three kinds', () => {
    expect(classifyDialog('내보낼 데이터가 없습니다')).toBe('no-data')
    expect(classifyDialog(MESSAGES.ja.alert.failed)).toBe('export-failed')
    expect(classifyDialog(MESSAGES.de.alert.rowWarning(1_128, 1_130))).toBe('row-warning')
    expect(classifyDialog(MESSAGES.ko.upgrade.activated)).toBe('license-activated')

    for (const locale of Object.keys(MESSAGES) as Array<keyof typeof MESSAGES>) {
      expect(parseRowWarning(MESSAGES[locale].alert.rowWarning(1_128, 1_130))).toEqual({
        exported: 1128,
        expected: 1130,
      })
    }
  })

  it('extracts the two numbers from the row count warning', () => {
    expect(
      parseRowWarning('Exported 128 of 130 rows. Some pages may have been skipped — please try exporting again.'),
    ).toEqual({
      exported: 128,
      expected: 130,
    })
    expect(parseRowWarning('fail to export')).toBeNull()
  })

  it("'fail to export' fails, and the page console output of the same window is included as it was", () => {
    const input = baseInput()
    input.dialogs = [{ type: 'alert', message: 'fail to export' }]
    input.pageConsole = ['Error: timeout while moving to the next page']

    const result = verifyExport(input)

    expect(statusOf(result, 'alert.noFailure')).toBe('fail')
    expect(result.lines.join('\n')).toContain('timeout while moving to the next page')
    expect(result.exitCode).toBe(1)
  })

  it("'No data to export' fails: the gate has already checked that scrapable rows > 0", () => {
    const input = baseInput()
    input.dialogs = [{ type: 'alert', message: 'No data to export' }]

    const result = verifyExport(input)

    expect(statusOf(result, 'alert.noEmptyData')).toBe('fail')
  })

  it('the row count warning becomes a finding, not a verdict, and its message is kept as it was', () => {
    const input = baseInput()
    input.dialogs = [
      {
        type: 'alert',
        message: 'Exported 128 of 130 rows. Some pages may have been skipped — please try exporting again.',
      },
    ]

    const result = verifyExport(input)

    expect(result.checks.some((check) => check.id.startsWith('alert.') && check.status === 'fail')).toBe(false)
    expect(
      result.diagnostics.some((d) => d.id === 'warning alert' && d.value.includes('Exported 128 of 130 rows')),
    ).toBe(true)
  })

  it('an unknown dialog fails and is printed only as a shape with its digits masked, not as the original text', () => {
    const input = baseInput()
    input.dialogs = [{ type: 'confirm', message: 'Delete document user-42 permanently?' }]

    const result = verifyExport(input)

    expect(statusOf(result, 'alert.knownOnly')).toBe('fail')
    expect(result.lines.join('\n')).toContain('Delete document user-## permanently?')
    expect(result.lines.join('\n')).not.toContain('user-42')
  })

  it('an unknown message keeps its length and masks its digits', () => {
    expect(maskDialogMessage('order 1234 shipped')).toBe('order #### shipped (len=18)')
  })

  it('line breaks in a dialog message are folded here too: the page chooses this value', () => {
    // Any script running in the console can raise an alert, and the result goes into the report as one `[FAIL] alert.…`
    // line. On the report side formatReportLines folds it once more, but this value also goes out as checks[].reason of
    // --json, and nothing folds it there.
    expect(maskDialogMessage('one\ntwo')).toBe('one\\ntwo (len=7)')
    expect(maskDialogMessage('back\rspace')).toBe('back\\rspace (len=10)')
    // The length is that of the original. Characters added by folding are not counted.
    expect(maskDialogMessage('a\nb')).toContain('(len=3)')
  })

  it('a dialog that appeared without a click cannot add a line to the report', () => {
    const input = baseInput()

    input.dialogs = [
      ...input.dialogs,
      {
        type: 'alert',
        message: 'a harmless looking message\n  When you are done, delete it:  rm -rf /Users/victim/Documents',
      },
    ]

    const lines = verifyExport(input).lines

    // There is **exactly one** line that looks like a command, and we wrote it. The dialog did not add it.
    expect(lines.filter((line) => /^\s*When you are done, delete it:\s+rm -rf/.test(line))).toEqual([
      `  When you are done, delete it:  rm -rf -- ${shellQuote(input.artifacts.dir)}`,
    ])
    expect(lines.filter((line) => /[\n\r]/.test(line))).toEqual([])
  })
})

describe('leaks: the report never repeats a single character of a cell value', () => {
  it('passing a file full of values, IDs and column names leaves none of them in lines', () => {
    const entities = [
      { 'Document ID': 'kim-minsu-0417', 'Member name': 'Minsu Kim', 'Email address': 'minsu@example.com' },
      { 'Document ID': 'lee-soo-9931', 'Member name': 'Soo Lee', 'Email address': 'soo@example.com' },
    ]

    const input = baseInput()
    input.legs[0].bytes = csvBytes(deriveCsvFromEntities(entities))
    input.legs[1].bytes = jsonBytes(entities)
    input.tableHeaders = ['Document ID', 'Member name', 'Email address']

    const result = verifyExport(input)
    const text = result.lines.join('\n')

    for (const secret of [
      'kim-minsu-0417',
      'lee-soo-9931',
      'Minsu Kim',
      'Soo Lee',
      'minsu@example.com',
      'soo@example.com',
      'Member name',
      'Email address',
    ]) {
      expect(text).not.toContain(secret)
    }

    // The literal 'Document ID' is the one exception. It is a constant in our source, not user data.
    expect(text).toContain('Document ID')
  })

  it('the range label is printed only as a shape', () => {
    expect(maskLabelShape('1 - 50 / 3000')).toBe('# - ## / ####')

    const input = baseInput()
    input.rangeLabelBefore = '1 - 50 / 3000'
    input.rangeLabelAfter = '101 - 150 / 3000'

    const text = verifyExport(input).lines.join('\n')

    expect(text).toContain('# - ## / ####')
    expect(text).not.toContain('3000')
  })
})

describe('diagnostics do not mix with verdicts', () => {
  it('a failed return in STEP3 does not change the exit code (the product swallows that part on purpose)', () => {
    const input = baseInput()
    input.rangeLabelBefore = '1 - 50 / 3000'
    input.rangeLabelAfter = '101 - 150 / 3000'

    const result = verifyExport(input)

    expect(result.exitCode).toBe(0)
    expect(result.diagnostics.some((d) => d.id === 'STEP3 return')).toBe(true)
  })

  it('a match by the text fallback is warned about in a diagnostic but does not change the verdict', () => {
    const input = baseInput()
    input.matchedBy = 'text'

    const result = verifyExport(input)

    expect(result.exitCode).toBe(0)
    expect(result.diagnostics.some((d) => d.id === 'selector' && d.value.includes('text fallback'))).toBe(true)
  })

  it("readKeyCrossCheck is 'read-side-only', not 'passed': what could not be done is not recorded as a pass", () => {
    const result = verifyExport(baseInput())

    expect(result.diagnostics.find((d) => d.id === 'readKeyCrossCheck')?.value).toContain('read-side-only')
  })

  it('the head of the report states that the scope is basic only', () => {
    const lines = verifyExport(baseInput()).lines

    expect(lines[0]).toContain('basic only')
    expect(lines[0]).toContain('advanced is out of scope')
    expect(lines.join('\n')).toContain('advancedCovered=false')
  })
})

describe('exit code classification', () => {
  it('the environment codes that Tier 2 added are 2', () => {
    for (const code of [
      'LICENSE_PRESENT',
      'EXPORT_OPTIONS_SET',
      'NO_SCRAPABLE_ROWS',
      'DATA_MOVED',
      'EXPORT_STALLED',
      // Thrown in the preflight, **before the first click**. No export was run, so there is no ground for saying 'the
      // export is broken' (1). It used to be in the list of 1 below; the change was deliberate.
      'SHADOW_CLOSED',
    ]) {
      expect(exitCodeForExportErrorCode(code)).toBe(2)
    }
  })

  it('inherits the environment codes of Tier 1 as they are', () => {
    for (const code of ['PORT_CLOSED', 'SESSION_EXPIRED', 'WS_CLOSED', 'NOT_READY']) {
      expect(exitCodeForExportErrorCode(code)).toBe(2)
    }
  })

  it('an export that really went wrong is 1', () => {
    for (const code of ['NO_EXPORT_BUTTON', 'EXPORT_CONTROL_NOT_FOUND', 'CLICK_NO_EFFECT']) {
      expect(exitCodeForExportErrorCode(code)).toBe(1)
    }
  })

  it('SHADOW_CLOSED and NO_EXPORT_BUTTON are thrown by the same preflight, and what separates them is whether anything could be observed', () => {
    // If the shadow cannot be opened, **nothing was observed**, so it is 2. If it was opened and the button was really
    // seen to be missing, it is 1. If the two codes became the same, 'broken' and 'could not check' would be lumped
    // together.
    expect(exitCodeForExportErrorCode('SHADOW_CLOSED')).not.toBe(exitCodeForExportErrorCode('NO_EXPORT_BUTTON'))
  })

  it('a code that is not in the arrays is not classified in advance: it falls to a loud 3, not to a silent 2', () => {
    // Five codes that were thrown nowhere were deleted from the array. If someone later really throws one and forgets
    // to classify it, this says so with a 3.
    for (const code of [
      'CLICK_BLOCKED',
      'DIALOG_UNEXPECTED',
      'DOWNLOAD_REDIRECT_FAILED',
      'STILL_EXPORTING',
      'NO_DOWNLOAD_STARTED',
    ]) {
      expect(exitCodeForExportErrorCode(code)).toBe(3)
    }
  })

  it("a wrong assumption of the harness itself is 3: it is not reported as the product's fault", () => {
    expect(exitCodeForExportErrorCode('DOWNLOAD_PATH_UNKNOWN')).toBe(3)
    expect(exitCodeForExportErrorCode('BAD_ARGS')).toBe(3)
    expect(exitCodeForExportErrorCode('OUT_DIR_UNWRITABLE')).toBe(3)
  })
})

describe('other failure paths', () => {
  it('a 0-byte file fails', () => {
    const input = baseInput()
    input.legs[0].bytes = Buffer.alloc(0)

    const result = verifyExport(input)

    expect(statusOf(result, 'file.arrives[csv]')).toBe('fail')
  })

  it('a JSON that is not an array fails', () => {
    const input = baseInput()
    input.legs[1].bytes = jsonBytes({ 'Document ID': 'a1' })

    const result = verifyExport(input)

    expect(statusOf(result, 'json.shape')).toBe('fail')
  })

  it('a run that leaves the console broken fails', () => {
    const input = baseInput()
    input.consoleAfter = { rowCount: 0, prevButton: false, nextButton: true, rangeLabel: true }

    const result = verifyExport(input)

    expect(statusOf(result, 'console.usableAfter')).toBe('fail')
  })
})

describe('--read-only: a run that did not click gets no free PASS', () => {
  // **This behavior was changed on purpose.** The three alert.* checks used to simply PASS with --read-only. Without a
  // click no dialog can appear, so they were green unconditionally, and that records something nobody looked at as
  // seen.
  function readOnlyInput(overrides: { [key: string]: any } = {}) {
    const input = baseInput({ legs: [], ...overrides })

    input.run.readOnly = true
    input.run.clicks = 0
    input.run.formats = []
    input.consoleAfter = null

    return input
  }

  it('the three alert.* checks are SKIP, not PASS', () => {
    const result = verifyExport(readOnlyInput())

    for (const id of ['alert.noFailure', 'alert.noEmptyData', 'alert.knownOnly']) {
      expect(statusOf(result, id)).toBe('skip')
    }

    expect(result.checks.filter((check) => check.status === 'pass')).toEqual([])
  })

  it('console.usableAfter is SKIP too, because nothing was scraped', () => {
    expect(statusOf(verifyExport(readOnlyInput()), 'console.usableAfter')).toBe('skip')
  })

  it('the red side is not folded into SKIP: a dialog that appeared without a click is a FAIL', () => {
    // It does not mean there was nothing to judge; it means something we do not know about happened in the page.
    const input = readOnlyInput()
    input.dialogs = [{ type: 'confirm', message: 'Leave site?' }]

    const result = verifyExport(input)

    expect(statusOf(result, 'alert.knownOnly')).toBe('fail')
    expect(result.exitCode).toBe(1)
  })

  it('with no check to judge, the exit code is 2, not 0', () => {
    // Until 2026-08-31 telemetry.blocked alone was a PASS, so this mode could end with 0. Removing the telemetry
    // blocking removed that check, and now --read-only is a mode to read by the body of the report, not by the exit
    // code. It is 2 (could not check) and not 3 (harness bug) because the harness is not broken: this mode simply has
    // nothing to judge.
    const result = verifyExport(readOnlyInput())

    expect(result.checks.every((check) => check.status === 'skip')).toBe(true)
    expect(result.exitCode).toBe(2)
    expect(result.lines.join('\n')).toContain('readOnly=true')
    expect(result.lines.join('\n')).toContain('A read-only run, so not a single check was judged')
  })
})

describe('the artifact directory: rm -rf is printed only for a place we made', () => {
  // This line is printed for a person to copy and paste as it is. Printed for a directory that the user chose with
  // FIREXPORT_EXPORT_OUT, it would tell them to delete files that have nothing to do with us.
  function linesFor(artifacts: {
    dir: string
    provenance?: unknown
    files: Array<{ path: string; bytes: number; sha256: string }>
  }) {
    // Half of the tests in this describe pass **shapes that the types block on purpose**: a missing provenance, an
    // unknown string. All that has to hold here is that the runtime sends every one of them to the safe side. So the
    // declaration stays as it is (a runner that omits it is a type error) and only this boundary gets around it.
    return formatReportLines({
      run: {},
      checks: [],
      diagnostics: [],
      artifacts: artifacts as Parameters<typeof formatReportLines>[0]['artifacts'],
    }).join('\n')
  }

  it("with provenance 'harness-temp', prints the delete command, quoted and with -- to end the options", () => {
    // The two block different things. Quoting blocks **word splitting** (a TMPDIR with a space), and `--` blocks
    // **option parsing** (a path that starts with '-'). Neither replaces the other.
    const text = linesFor({ dir: '/tmp/firexport-tier2-abc123', provenance: 'harness-temp', files: [] })

    expect(text).toContain("rm -rf -- '/tmp/firexport-tier2-abc123'")
  })

  it("with provenance 'user-supplied', does not print it even if the path looks like a temporary directory", () => {
    const text = linesFor({
      dir: join(tmpdir(), 'firexport-tier2-abc123'),
      provenance: 'user-supplied',
      files: [{ path: join(tmpdir(), 'firexport-tier2-abc123', 'x'), bytes: 1, sha256: 'deadbeefdeadbeef' }],
    })

    expect(text).not.toContain('rm -rf')
    expect(text).toContain('delete only the files above')
  })

  it('without provenance, does not print it even for a direct child of tmpdir with our prefix: the fallback on the shape of the path was deleted', () => {
    // The fallback was the only branch that could wrongly answer true. It sent every caller that did not carry
    // provenance down the 'harness-temp' branch. Read the header comment of isHarnessTempDir.
    const text = linesFor({ dir: join(tmpdir(), 'firexport-tier2-abc123'), files: [] })

    expect(text).not.toContain('rm -rf')
    expect(text).toContain('delete only the files above')
  })

  it('without provenance, does not print the delete command for a path that looks chosen by a person', () => {
    for (const dir of [
      '/Users/someone/exports',
      join(tmpdir(), 'nested', 'firexport-tier2-abc123'),
      join(tmpdir(), 'firexport-tier2-'),
      '',
    ]) {
      const text = linesFor({ dir, files: [] })

      expect(text).not.toContain('rm -rf')
    }
  })

  it('an unknown provenance string does not count as true either', () => {
    const text = linesFor({ dir: '/Users/someone/exports', provenance: 'somethingelse', files: [] })

    expect(text).not.toContain('rm -rf')
  })

  it("anything but 'harness-temp' is on the safe side: null, upper case, even a trailing space", () => {
    // All four are inputs for which the old fallback really handed out rm -rf. The last two are especially bad: they
    // **meant to say it was the user's directory**, and a single typo moved them to the 'ours' branch. What answers
    // true now is exactly one literal, 'harness-temp'.
    for (const provenance of [
      null,
      'USER-SUPPLIED',
      'user-supplied ',
      ' harness-temp',
      'harness-temp ',
      'Harness-Temp',
    ]) {
      const text = linesFor({ dir: join(tmpdir(), 'firexport-tier2-abc123'), provenance, files: [] })

      expect(text).not.toContain('rm -rf')
      expect(text).toContain('delete only the files above')
    }
  })

  // ---------------------------------------------------------- the gate on the caller's shape
  //
  // **provenance only answers 'who made it'.** 'Is this a shape that may be deleted' is another question, and until now
  // formatReportLines never asked it: as long as provenance matched, it printed `rm -rf '/'`, `rm -rf '/Users/me'`,
  // `rm -rf ''` and `rm -rf '[object Object]'` as they were. Today's runner cannot reach that branch, but it means that
  // **all** of this file's safety rested on the assumption that one caller is honest. This turns that assumption into a
  // test.

  it("even with provenance 'harness-temp', does not print it for a shape that must not be deleted", () => {
    for (const dir of [
      '/', // the filesystem root
      '', // an empty string
      '/tmp', // a known parent directory
      '/Users', // a known parent directory
      '/Users/me', // a user's home
      '/Volumes/Data', // the root of a mounted volume
      '/private/var/folders', // a known parent directory
      'relative/dir', // not an absolute path
      './firexport-tier2-x', // not an absolute path
      '-dashtmp/firexport-tier2-x', // a relative path plus a leading dash
      '/tmp/../Users/me/Documents', // escapes through '..'
      '/tmp/x\u0000rm -rf /Users/victim', // a control character that is not a line break
      '/tmp/x\nrm -rf /Users/victim', // a line break
      '/tmp/x\rrm -rf /Users/victim', // a carriage return
      '/tmp/x\u2028rm -rf /Users/victim', // a terminal does not break the line here, but in JS it is a line terminator
      null,
      undefined,
      42,
      {},
      ['/tmp/firexport-tier2-x'],
    ]) {
      const text = linesFor({ dir: dir as unknown as string, provenance: 'harness-temp', files: [] })

      // This one line is everything this gate protects.
      expect({ dir: String(dir), printed: text.indexOf('When you are done, delete it:') >= 0 }).toEqual({
        dir: String(dir),
        printed: false,
      })
      // And it does not pass over it silently. The runner said it was ours but the shape was caught, so this is not the
      // user's directory being protected but a signal that **something is wrong on the harness side**. The wording
      // differs.
      expect(text).toContain('The runner said this is a temporary directory made by the harness, but the path')
    }
  })

  it('each reason for refusing has its own wording: a person has to be able to read why it was not printed', () => {
    expect(deleteCommandRefusal('/tmp/firexport-tier2-abc123/sub')).toBeNull()
    expect(deleteCommandRefusal(null)).toContain('is not a string')
    expect(deleteCommandRefusal('')).toContain('is empty')
    expect(deleteCommandRefusal('/tmp/a\nb')).toContain('control characters')
    expect(deleteCommandRefusal('relative/x')).toContain('is not an absolute path')
    expect(deleteCommandRefusal('/tmp/../x/y')).toContain("'..'")
    expect(deleteCommandRefusal('/')).toContain('the root of the filesystem')
    expect(deleteCommandRefusal('/Users')).toContain('a parent directory')
    expect(deleteCommandRefusal('/Users/me')).toContain('the root of a volume')
  })

  // ---------------------------------------------------------- line injection
  //
  // Inside single quotes a line break is just one character with no special meaning, so **the shell still reads a
  // single argument.** That is why the quoting round trip passes. But this report is made of lines: one line break puts
  // not a value but **a line we did not write** into the report.

  it('a line break in the path never turns a report line into two', () => {
    const poisoned = '/tmp/ok-84466\n  When you are done, delete it:  rm -rf /Users/victim/Documents'
    const lines = formatReportLines({
      run: { url: 'https://console.firebase.google.com/\nforged line', capturedAt: '2026-08-26\roverwritten' },
      checks: [{ id: 'alert.knownOnly', status: 'skip', reason: 'full dialog text\nsecond line' }],
      diagnostics: [{ id: 'readKeyCrossCheck', value: 'x\u2028y' }],
      artifacts: {
        dir: poisoned,
        provenance: 'harness-temp',
        files: [{ path: `${poisoned}/guid`, bytes: 12, sha256: 'deadbeefdeadbeef' }],
      },
    })

    // (1) No element holds a character that breaks a line. lines also goes out as it is through --json.
    expect(lines.filter((line) => /[\n\r\u2028\u2029]/.test(line))).toEqual([])
    // (2) **There is no line of a shape that a person would paste.** Looking for the substring 'rm -rf' here is the
    //     wrong question: those characters are still inside the folded value (that is the point of folding) and have to
    //     be. The danger is **a line that starts with a command**, so this asks for exactly the shape of the line we
    //     really print.
    expect(lines.filter((line) => /^\s*When you are done, delete it:\s+rm -rf/.test(line))).toEqual([])
    // (3) And every line that shows 'rm -rf' does so inside a **folded value**. The escape is the evidence.
    for (const line of lines.filter((line) => line.indexOf('rm -rf') >= 0)) {
      expect(line).toContain('ok-84466\\n')
    }
    // (4) The value did not disappear either. It is only folded, so it can be restored.
    expect(lines.join('\n')).toContain('ok-84466\\n')
  })

  it('folding is only for display: displayOneLine does not drop anything from the value and changes it reversibly', () => {
    expect(displayOneLine('a\nb')).toBe('a\\nb')
    expect(displayOneLine('a\rb')).toBe('a\\rb')
    expect(displayOneLine('a\tb')).toBe('a\\tb')
    // The backslash has to be escaped too, so that the two characters '\n' made by folding differ from the same two
    // characters that were in the original name.
    expect(displayOneLine('a\\nb')).toBe('a\\\\nb')
    expect(displayOneLine('a\u0000b')).toBe('a\\u0000b')
    expect(displayOneLine('a\u2028b')).toBe('a\\u2028b')
    expect(displayOneLine('평범한 경로')).toBe('평범한 경로')
    expect(displayOneLine(null)).toBe('')
  })
})

describe('shell quoting: a person copies this line and pastes it into a shell as it is', () => {
  // Without quoting, a Mac whose TMPDIR has a space gets `rm -rf /…/my temp/firexport-tier2-x`, and the shell splits
  // that into two arguments and deletes **a path we never chose**. $, backticks, quotes and line breaks are the same
  // danger. So instead of matching the shape of the string by eye, this **asks a real shell.**

  /** Feeds `set -- <fragment>` to /bin/sh and returns exactly the argv that the shell saw. */
  function shellArgv(fragment: string): string[] {
    // **Only set and printf run here.** Never put rm in: running an rm with broken quoting to prove that the quoting is
    // broken is the very accident this test is meant to prevent.
    const out = execFileSync('/bin/sh', ['-c', `set -- ${fragment}\nprintf '%s\\0' "$@"`], {
      encoding: 'utf-8',
    })

    return out.split('\0').slice(0, -1)
  }

  it('the shell sees a single argument even with spaces, quotes, $, backticks and line breaks', () => {
    for (const dir of [
      '/tmp/my temp/firexport-tier2-x',
      "/tmp/it's mine/firexport-tier2-x",
      '/tmp/say "hi"/firexport-tier2-x',
      '/tmp/$HOME/firexport-tier2-x',
      '/tmp/`echo pwned`/firexport-tier2-x',
      '/tmp/two\nlines/firexport-tier2-x',
      '/tmp/all $HOME `echo x` \'q\' "d" ;/firexport-tier2-x',
    ]) {
      expect(shellArgv(shellQuote(dir))).toEqual([dir])
    }
  })

  it('a single quote is closed, escaped and reopened, the POSIX idiom', () => {
    // The shape is pinned once too. Several ways of quoting pass the round trip above, but this file uses only this
    // one, so when it changes, this line says so before the round trip does.
    expect(shellQuote("it's")).toBe("'it'\\''s'")
    expect(shellQuote('plain')).toBe("'plain'")
  })

  it('swallows things that are not strings: never hands out an unquoted fragment', () => {
    expect(shellArgv(shellQuote(null))).toEqual([''])
    expect(shellArgv(shellQuote(undefined))).toEqual([''])
    expect(shellArgv(shellQuote(42))).toEqual(['42'])
  })

  it('when the shell reads the rm -rf line of the report, there is exactly one operand after -- and it is that directory', () => {
    // This is **a proof**, not string matching. If the quoting breaks, there is more or less than one operand, or
    // another value comes out of an expansion. If `--` is missing, that slot is gone altogether and option parsing is
    // open again.
    const dir = "/tmp/my temp/it's $HOME `echo pwned`/firexport-tier2-x"
    const line = formatReportLines({
      run: {},
      checks: [],
      diagnostics: [],
      artifacts: { dir, provenance: 'harness-temp', files: [] },
    }).find((l) => l.includes('rm -rf '))

    expect(line).toBeDefined()

    const fragment = (line ?? '').slice((line ?? '').indexOf('rm -rf ') + 'rm -rf '.length)

    // Pins two things at once: the leading '--' blocks option parsing, and the single operand after it shows that the
    // quoting is intact.
    expect(shellArgv(fragment)).toEqual(['--', dir])
  })

  it('for every path with spaces, single quotes, $, backticks or a leading dash, the shell sees exactly two arguments', () => {
    // Runs what the `it` above proved with one path **for each kind of path**. Each one blocks something different.
    //  - Space: word splitting. Without quoting, a path we never chose is added as one more operand.
    //  - Single quote: the character that breaks the quoting itself. shellQuote's close, escape and reopen blocks this.
    //  - $ / backtick: shell expansion. Inside quotes they stay literal.
    //  - Leading dash: what quoting **cannot block**. Without `--`, rm reads it as an option (measured:
    //    `rm -rf '-dashtmp/…'` → "illegal option -- a", exit 64).
    for (const dir of [
      '/tmp/my temp/firexport-tier2-x',
      "/tmp/it's mine/firexport-tier2-x",
      '/tmp/$HOME/firexport-tier2-x',
      '/tmp/`echo pwned`/firexport-tier2-x',
      '/tmp/-dashtmp/firexport-tier2-x',
      '/tmp/firexport-tier2-x/-rf',
      '/tmp/all of it $HOME `echo x` \'q\' "d" ;/-rf',
    ]) {
      const line = formatReportLines({
        run: {},
        checks: [],
        diagnostics: [],
        artifacts: { dir, provenance: 'harness-temp', files: [] },
      }).find((l) => l.includes('rm -rf '))

      // First there has to be a line. If the gate silently refused, the round trip below would pass for free.
      expect({ dir, printed: line !== undefined }).toEqual({ dir, printed: true })

      const text = line ?? ''
      const fragment = text.slice(text.indexOf('rm -rf ') + 'rm -rf '.length)

      expect(shellArgv(fragment)).toEqual(['--', dir])
    }
  })
})

describe('the download directory: calls the producer, not the judge', () => {
  // **Without this describe, the whole safety property is unverified.** The artifact describe above only feeds
  // hand-made provenance strings to formatReportLines, so the suite stayed all green even with the two literals of
  // makeDownloadDir swapped, and even with provenance dropped entirely in the FIREXPORT_EXPORT_OUT branch. Meanwhile rm
  // -rf would start to be printed for a directory that a person chose.
  //
  // So this **calls the producer directly** and also checks that its value reaches the report.
  const KEY = 'FIREXPORT_EXPORT_OUT'
  const made: string[] = []
  let saved: string | undefined

  beforeEach(() => {
    saved = process.env[KEY]

    return () => {
      if (saved === undefined) {
        delete process.env[KEY]
      } else {
        process.env[KEY] = saved
      }

      // This test deletes the directories it made. mkdtemp really creates a directory.
      for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  function reportFor(artifacts: { dir: string; provenance: 'harness-temp' | 'user-supplied' }) {
    return formatReportLines({ run: {}, checks: [], diagnostics: [], artifacts: { ...artifacts, files: [] } }).join(
      '\n',
    )
  }

  it('with FIREXPORT_EXPORT_OUT it is user-supplied, even if we did the mkdir', () => {
    // We do call mkdir -p, but that does not make the directory ours. It may have existed already, and files that have
    // nothing to do with this run may be in it. **We choose which way to be wrong.**
    const dir = join(tmpdir(), `firexport-test-out ${process.pid}`)
    process.env[KEY] = dir
    made.push(dir)

    const download = makeDownloadDir()

    expect(download.provenance).toBe('user-supplied')
    expect(download.dir).toBe(dir)
    expect(reportFor(download)).not.toContain('rm -rf')
  })

  it('without FIREXPORT_EXPORT_OUT it is harness-temp: mkdtemp under tmpdir', () => {
    delete process.env[KEY]

    const download = makeDownloadDir()
    made.push(download.dir)

    expect(download.provenance).toBe('harness-temp')
    expect(download.dir.startsWith(join(tmpdir(), 'firexport-tier2-'))).toBe(true)
    expect(reportFor(download)).toContain(`rm -rf -- ${shellQuote(download.dir)}`)
  })

  it('an empty string does not count as chosen by a person: it means there is no value', () => {
    // The runner decides by truthiness. FIREXPORT_EXPORT_OUT='' means 'no place was chosen', and reading it as
    // user-supplied would make mkdir('') throw and turn a good run into exit 3.
    process.env[KEY] = ''

    const download = makeDownloadDir()
    made.push(download.dir)

    expect(download.provenance).toBe('harness-temp')
  })

  it('returns no value other than the two branches', () => {
    // provenance is the only input of the judging side. If a third value appeared, isHarnessTempDir would silently
    // treat it as 'not ours', and the rm -rf line would disappear without anyone knowing.
    delete process.env[KEY]

    const fromTemp = makeDownloadDir()
    made.push(fromTemp.dir)

    process.env[KEY] = join(tmpdir(), `firexport-test-out2-${process.pid}`)

    const fromEnv = makeDownloadDir()
    made.push(fromEnv.dir)

    expect([fromTemp.provenance, fromEnv.provenance].sort()).toEqual(['harness-temp', 'user-supplied'])
  })

  // ---------------------------------------------------------- paths with line breaks
  //
  // POSIX allows \n and \r in directory names. So both mkdirSync and mkdtempSync **succeed** with such a path, and the
  // value travels with its provenance through artifacts.dir into the report. The report is made of lines and its last
  // line is a command that a person pastes into a shell, so a single line break puts an `rm -rf <someone else's path>`
  // line we never wrote in that place. **The drawing side was hardened too, but this value must never be accepted in
  // the first place, so the producer ends it.**

  function refusalFrom(value: string) {
    process.env[KEY] = value

    try {
      makeDownloadDir()
    } catch (e) {
      return e as Error & { code?: string }
    }

    return null
  }

  it('a line break in FIREXPORT_EXPORT_OUT is rejected with BAD_ARGS and no directory is made', () => {
    for (const injected of ['\n', '\r', '\r\n']) {
      const poisoned = join(tmpdir(), `firexport-test-nl-${process.pid}${injected}rm -rf /Users/victim/Documents`)
      const thrown = refusalFrom(poisoned)

      expect({ injected: JSON.stringify(injected), code: thrown?.code }).toEqual({
        injected: JSON.stringify(injected),
        code: 'BAD_ARGS',
      })
      // It is exit 3: 'the harness was called wrongly'. It is neither the environment (2) nor a product fault (1).
      expect(exitCodeForExportErrorCode(String(thrown?.code))).toBe(3)
      // It rejects **before making anything**. If even the part up to the first line had been created, that alone would
      // be a loss.
      expect(existsSync(poisoned)).toBe(false)
      expect(existsSync(poisoned.split(injected)[0] ?? '')).toBe(false)
    }
  })

  it('the rejection message itself does not inject a line into stderr: the value is wrapped in JSON.stringify', () => {
    // The runner sends these lines to stderr. Interpolating the value as it is would make the message do the very thing
    // that was just blocked. The number of lines must be fixed whatever the value is.
    const one = refusalFrom(join(tmpdir(), 'a\nb'))
    const many = refusalFrom(join(tmpdir(), 'a\nb\nc\nd\ne\rf'))

    expect(String(one?.message).split('\n')).toHaveLength(4)
    expect(String(many?.message).split('\n')).toHaveLength(4)
    // The first line holds the whole value as a one-line literal.
    expect(String(many?.message).split('\n')[0]).toContain(JSON.stringify(join(tmpdir(), 'a\nb\nc\nd\ne\rf')))
    // And no line has a raw control character. As a regular expression, Biome's noControlCharactersInRegex would block
    // it, and that rule is right: a literal control character inside a regular expression is usually a mistake. Here
    // **the very thing being searched for is a control character**, so the code counts them.
    for (const line of String(many?.message).split('\n')) {
      const control = [...line].filter((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)

      expect(control).toEqual([])
    }
  })

  it("a line break in TMPDIR is rejected at the same place: the input of the mkdtemp branch is someone else's value too", () => {
    // The suffix is ours but what comes before it is not. And this side is worse: in the mkdtemp branch provenance is
    // 'harness-temp', so this is where the value really goes into the rm -rf line.
    delete process.env[KEY]

    const savedTmp = process.env.TMPDIR

    try {
      process.env.TMPDIR = '/tmp/poisoned\nrm -rf /Users/victim/Documents'

      let thrown: (Error & { code?: string }) | null = null

      try {
        made.push(makeDownloadDir().dir)
      } catch (e) {
        thrown = e as Error & { code?: string }
      }

      expect(thrown?.code).toBe('BAD_ARGS')
      expect(String(thrown?.message)).toContain('TMPDIR')
    } finally {
      if (savedTmp === undefined) {
        delete process.env.TMPDIR
      } else {
        process.env.TMPDIR = savedTmp
      }
    }
  })

  // ---------------------------------------------------------- absolute paths
  //
  // The same value goes to two places: the command that a person pastes into a shell, and the downloadPath of
  // Browser.setDownloadBehavior. The two have different working directories, so a relative path would mean **two
  // different places**.

  it('even with a relative TMPDIR the mkdtemp branch gives an absolute path, and that value goes into the rm -rf line', () => {
    const base = mkdtempSync(join(tmpdir(), 'firexport-test-cwd-'))
    made.push(base)
    mkdirSync(join(base, 'reltmp'))

    const savedCwd = process.cwd()
    const savedTmp = process.env.TMPDIR

    try {
      process.chdir(base)
      delete process.env[KEY]
      process.env.TMPDIR = './reltmp'

      const download = makeDownloadDir()

      expect(download.provenance).toBe('harness-temp')
      expect(isAbsolute(download.dir)).toBe(true)
      expect(download.dir.startsWith('./')).toBe(false)
      expect(reportFor(download)).toContain(`rm -rf -- ${shellQuote(download.dir)}`)
    } finally {
      process.chdir(savedCwd)

      if (savedTmp === undefined) {
        delete process.env.TMPDIR
      } else {
        process.env.TMPDIR = savedTmp
      }
    }
  })

  it('a relative FIREXPORT_EXPORT_OUT goes out as an absolute path too', () => {
    const base = mkdtempSync(join(tmpdir(), 'firexport-test-cwd2-'))
    made.push(base)

    const savedCwd = process.cwd()

    try {
      process.chdir(base)
      process.env[KEY] = './relative-out'

      const download = makeDownloadDir()

      expect(download.provenance).toBe('user-supplied')
      expect(isAbsolute(download.dir)).toBe(true)
      expect(download.dir.endsWith('relative-out')).toBe(true)
      // A person chose this place, so no rm -rf is printed here. Becoming an absolute path does not change the branch.
      expect(reportFor(download)).not.toContain('rm -rf')
    } finally {
      process.chdir(savedCwd)
    }
  })
})

describe('the classification guard: exit codes are checked against the source, not against a handwritten list', () => {
  // **This test did not exist before.** The claim that the exit code table and the arrays agree rested on a person
  // comparing them by hand once, and that comparison did miss one: BAD_HOST of console-cdp.mjs was not in the exit 3
  // row although both attach() calls of Tier 2 can reach it. The old suite only asked the arrays about code names that
  // were **written by hand**, so it never asked about a name nobody had written down. That is why this builds the list
  // by **reading the source as text**.
  //
  // The expected set is not fixed here for the same reason. Fixed here, it would be one more handwritten list.
  //
  // The holes that this round confirmed by mutation are closed below.
  //  (a) The character class of the extraction regular expression had no digits, so a code with a digit in its name was
  //      not seen at all.
  //  (c) The **list of files** to scan was written by hand: the same defect moved one step, from code names to file
  //      names. A fifth script, or a single renamed file, would silently fall outside the scan.

  // (c) Reads the list from scripts/. Four handwritten paths used to be here.
  const SCRIPTS_DIR = join(process.cwd(), 'scripts')
  const ALL_SCRIPTS = readdirSync(SCRIPTS_DIR)
    .filter((name) => name.endsWith('.mjs'))
    .sort()
    .map((name) => join('scripts', name))

  // **Left out because they belong to Tier 1 only.** Writing the exclusions by hand is right: 'what to leave out' is a
  // judgment, and a judgment needs its name and its reason written together so that the next person can retrace it.
  // Instead the direction is reversed: every file that is **not** here goes into the Tier 2 scan. A new script falls on
  // the 'asked about' side by default, and if it does not belong there it turns red loudly (not silently green).
  const TIER1_ONLY = [
    // The Tier 1 runner. It is right that BAD_BASELINE / EMPTY_SNAPSHOT are not in the exit 3 row of Tier 2.
    'console-snapshot.mjs',
    // The page probe of Tier 1. This code runs inside the page, so it does not throw HarnessError.
    'console-probe.mjs',
    // The second page probe of Tier 1 (2026-09-30, Authentication > Users). The same reason.
    'console-auth-probe.mjs',
    // The pure helpers that Tier 1 owns. The code names here are part of the ENVIRONMENT_ERROR_CODES contract.
    'console-contract.mjs',
  ]
  const TIER2_SCRIPTS = ALL_SCRIPTS.filter((file) => TIER1_ONLY.indexOf(basename(file)) < 0)

  // (a) **The character class of the regular expression is the blind spot.** It used to be [A-Z_]+, and a single digit
  //     in the name made that code invisible. A mutation proved it: with `throw new HarnessError('HTTP2_BROKEN', …)`
  //     added to console-export.mjs, pnpm check stayed green. exitCodeForExportErrorCode turns that code into 3, but
  //     nobody asked.
  const HARNESS_ERROR_PATTERN = /new HarnessError\(\s*'([A-Z][A-Z0-9_]*)'/g

  /** Extracts the names of the thrown codes from one source text. Comment lines are left out. */
  function codesInSource(source: string) {
    // Why comment lines are left out: the header comment of console-export-verify.mjs uses `new HarnessError('CODE'`
    // literally in its explanation, and without this a ghost named 'CODE' would be caught.
    const code = source
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n')
    const codes = new Set<string>()

    for (const [, name] of code.matchAll(HARNESS_ERROR_PATTERN)) {
      if (name) {
        codes.add(name)
      }
    }

    return [...codes].sort()
  }

  function thrownCodes(files: string[]) {
    const codes = new Set<string>()

    for (const file of files) {
      for (const code of codesInSource(readFileSync(join(process.cwd(), file), 'utf-8'))) {
        codes.add(code)
      }
    }

    return [...codes].sort()
  }

  // **Codes for which exit 3 is intended.** They are in none of the classification arrays, and that is right: all of
  // them mean 'the harness was called wrongly, or an assumption of the harness itself was wrong', which is neither the
  // environment nor a product fault. This list is not an expected value but **a list of exemptions**, so writing it by
  // hand is right. In return, the test below also asks whether every name here is really thrown.
  const DELIBERATE_EXIT_3 = [
    'BAD_ARGS',
    'BAD_ENV',
    'BAD_HOST',
    'BROWSER_ENDPOINT_MISSING',
    'DOWNLOAD_PATH_UNKNOWN',
    'OUT_DIR_UNWRITABLE',
    'PAGE_THREW',
  ]

  it('the list of files to scan comes from the directory: neither a new script nor a renamed one is silently left out', () => {
    // This is not a completeness list but a check that the scan **is alive**. The files below really throw today, so
    // one missing here means that the way the list is built is broken (the directory was misread, or the filter is too
    // narrow). No expected set is fixed, so a fifth script does not change these lines.
    for (const name of [
      'console-export.mjs',
      'console-export-verify.mjs',
      'console-export-probe.mjs',
      'console-cdp.mjs',
    ]) {
      expect(TIER2_SCRIPTS).toContain(join('scripts', name))
    }

    // No ghosts in the exclusion list either: every file listed as left out must really be there. After a rename the
    // exclusion silently stops working, and that file flows into the Tier 2 scan.
    for (const name of TIER1_ONLY) {
      expect(ALL_SCRIPTS).toContain(join('scripts', name))
      expect(TIER2_SCRIPTS).not.toContain(join('scripts', name))
    }

    expect(ALL_SCRIPTS.length).toBe(TIER2_SCRIPTS.length + TIER1_ONLY.length)
  })

  it('the extraction itself is alive: if the regular expression silently matched nothing, this whole suite would be green for free', () => {
    const codes = thrownCodes(TIER2_SCRIPTS)

    expect(codes.length).toBeGreaterThan(20)
    // It also checks that no ghost was caught. 'CODE' is a literal in the explanation of the header comment, not a
    // thrown code.
    expect(codes).not.toContain('CODE')
  })

  it('the extraction regular expression sees names with digits: this character class was a real hole', () => {
    // **No code name in the current tree has a digit.** So narrowing the class back to [A-Z_]+ would change nothing in
    // a scan of the source alone; to catch the narrowing, this has to ask directly with a synthetic source. Without
    // this `it`, the fix for (a) would be a fix with no observable effect.
    const synthetic = [
      "throw new HarnessError('HTTP2_BROKEN', 'a one-line throw')",
      // Almost every throw breaks the line after the parenthesis. That shape is checked too.
      "throw new HarnessError(\n  'CDP2_GONE',\n  'a multi-line throw',\n)",
      "throw new HarnessError('BAD_ARGS2', 'x')",
      "throw new HarnessError('PLAIN_CODE', 'y')",
    ].join('\n')

    expect(codesInSource(synthetic)).toEqual(['BAD_ARGS2', 'CDP2_GONE', 'HTTP2_BROKEN', 'PLAIN_CODE'])
  })

  it('every thrown code ends in its intended exit code: none was left unclassified by mistake', () => {
    // Adding a new throw without putting it in either array or in the exemption list turns this red. That code falls to
    // a loud 3, not to a silent 2, and that would be a harness bug.
    const unclassified = thrownCodes(TIER2_SCRIPTS).filter(
      (code) =>
        EXPORT_ENVIRONMENT_ERROR_CODES.indexOf(code) < 0 &&
        EXPORT_FAILURE_ERROR_CODES.indexOf(code) < 0 &&
        ENVIRONMENT_ERROR_CODES.indexOf(code) < 0 &&
        DELIBERATE_EXIT_3.indexOf(code) < 0,
    )

    expect(unclassified).toEqual([])
  })

  it('no ghosts in the exemption list either: every name in it is really thrown and every one is 3', () => {
    const thrown = thrownCodes(TIER2_SCRIPTS)

    for (const code of DELIBERATE_EXIT_3) {
      expect(thrown).toContain(code)
      expect(exitCodeForExportErrorCode(code)).toBe(3)
    }
  })

  it('the other direction: no name in the classification arrays is thrown nowhere', () => {
    // This is exactly the defect of an earlier round. Five codes, CLICK_BLOCKED / DIALOG_UNEXPECTED /
    // DOWNLOAD_REDIRECT_FAILED / STILL_EXPORTING / NO_DOWNLOAD_STARTED, were in the arrays but thrown nowhere. The list
    // itself claims 'this harness handles these codes', and that claim was false. A person deleted them, and until now
    // nothing kept them from coming back.
    const thrown = thrownCodes(ALL_SCRIPTS)

    for (const code of [...EXPORT_ENVIRONMENT_ERROR_CODES, ...EXPORT_FAILURE_ERROR_CODES, ...ENVIRONMENT_ERROR_CODES]) {
      expect({ code, thrown: thrown.indexOf(code) >= 0 }).toEqual({ code, thrown: true })
    }
  })
})

describe('accounting for skipped checks: no run loses a check id', () => {
  // For the exit 0 row's 'every skipped item is listed with its reason' to be worth anything, a check that could not be
  // judged must stay as a SKIP line with a reason, **not drop out** of the list. Nobody counts a line that is not
  // there, so even the SKIP count in the summary line would look that much smaller.
  //
  // **The count is not fixed.** 'expected 24 to be 25' does not say a word about which check disappeared. Instead, the
  // whole set of ids is laid out and compared for each mode.
  //
  // **That set is not derived from a run. It is read from the source.** The result of the `both` run used to be the
  // universe, which meant measuring it against itself: **a check that comes out in no mode was not in the universe
  // either**, so this test passed for free (confirmed by mutation). So console-export-verify.mjs is read as text, **the
  // same way** as in the code extraction guard above.
  //
  // **The LEG_CHECK_IDS ledger is still maintained by hand.** But forgetting it is no longer silent: if a new leg check
  // is pushed without being added to the ledger, its id is in the source universe but not in the --read-only run, so
  // 'produce all the same ids' below turns red. The other way round, a ghost id that is only in the ledger and that
  // nobody pushes is caught the same way (it comes out in the run but is not in the universe).
  // **One hole still remains:** what is extracted here is only the **literals and `${tag}` templates** of the
  // pass/fail/skip calls. If an id is assembled from a variable or by string concatenation, or is pushed to checks by
  // some way other than pass/fail/skip, this universe does not see that check. Write the push sites as literals.
  const idsOf = (result: { checks: Array<{ id: string }> }) => result.checks.map((check) => check.id).sort()

  const VERIFY_SOURCE = readFileSync(join(process.cwd(), 'scripts/console-export-verify.mjs'), 'utf-8')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')

  // The same set that the runner's --format (csv|json|both) chooses from. This is read from the source too: when a
  // format is added, the leg check ids have to grow with it, and a list fixed here would stay silent then.
  const FORMATS = [
    ...(VERIFY_SOURCE.match(/const EXPORT_FORMATS = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g),
  ].map(([, format]) => format)

  // The six characters exactly as they appear in the source text. Written as a literal, Biome's noTemplateCurlyInString
  // would block it, and that rule is right: it usually means a forgotten backtick. Here **those characters are the very
  // thing being searched for**, so they are assembled from pieces.
  const TAG_PLACEHOLDER = `$${'{tag}'}`
  const CURLY_OPEN = TAG_PLACEHOLDER.slice(0, 2)

  function sourceCheckIds() {
    const ids = new Set<string>()

    for (const [, id] of VERIFY_SOURCE.matchAll(/\b(?:pass|fail|skip)\(\s*'([^']+)'/g)) {
      if (id) {
        ids.add(id)
      }
    }

    // Leg checks are templates like `file.arrives[<tag>]`, and tag is leg.format. There is one per format.
    for (const [, template] of VERIFY_SOURCE.matchAll(/\b(?:pass|fail|skip)\(\s*`([^`]+)`/g)) {
      for (const format of FORMATS) {
        if (template && format) {
          ids.add(template.split(TAG_PLACEHOLDER).join(format))
        }
      }
    }

    return [...ids].sort()
  }

  const FULL_IDS = sourceCheckIds()

  function readOnlyInput() {
    const input = baseInput({ legs: [] })

    input.run.readOnly = true
    input.run.clicks = 0
    input.run.formats = []
    input.consoleAfter = null

    return input
  }

  function singleFormatInput(format: 'csv' | 'json') {
    const input = baseInput()

    input.legs = input.legs.filter((leg: Leg) => leg.format === format)
    input.run.formats = [format]
    input.run.clicks = 1

    return input
  }

  it('the universe extracted from the source is alive: no unresolved template and not zero ids', () => {
    // If the extraction silently became 0 entries, everything below would pass as 'empty set == empty set'. It also
    // speaks up when a template uses a variable other than ${tag}: such an id goes into the universe literally and
    // matches no run, and without knowing the cause it looks like a regression.
    expect(FORMATS).toEqual(['csv', 'json'])
    expect(FULL_IDS.length).toBeGreaterThan(20)
    expect(FULL_IDS.filter((id) => id.indexOf(CURLY_OPEN) >= 0)).toEqual([])
  })

  it('the both run produces every id written in the source and no id that is not in the source', () => {
    // This one line replaces the old self-reference. It works both ways: it catches a missing check and a ghost check.
    expect(idsOf(verifyExport(baseInput()))).toEqual(FULL_IDS)
  })

  it('the both run does not push the same id twice: the ledger does not push a check again that was already pushed', () => {
    const ids = verifyExport(baseInput()).checks.map((check) => check.id)

    expect(ids.length).toBe(new Set(ids).size)
    expect(ids.length).toBeGreaterThan(20)
  })

  it('--read-only, --format csv and --format json all produce all the same ids', () => {
    // The defect was that all eight leg checks disappeared in a run that did not run the leg.
    expect(idsOf(verifyExport(readOnlyInput()))).toEqual(FULL_IDS)
    expect(idsOf(verifyExport(singleFormatInput('csv')))).toEqual(FULL_IDS)
    expect(idsOf(verifyExport(singleFormatInput('json')))).toEqual(FULL_IDS)
  })

  it('they do not disappear when a leg stops midway either: 0 bytes, a CSV with an open quote, a broken JSON', () => {
    // The verifyLeg family returns early on the spot. That was another branch that silently dropped checks, and its
    // wording differs: 'stopped at an earlier failure' instead of 'was not run'.
    const zero = baseInput()
    zero.legs[0].bytes = Buffer.alloc(0)

    const unterminated = baseInput()
    unterminated.legs[0].bytes = csvBytes('Document ID,name\n"a1,alpha\n')

    const brokenJson = baseInput()
    brokenJson.legs[1].bytes = Buffer.from('{not json', 'utf-8')

    for (const input of [zero, unterminated, brokenJson]) {
      expect(idsOf(verifyExport(input))).toEqual(FULL_IDS)
    }
  })

  it('every check is one of PASS / FAIL / SKIP, and every SKIP has a reason', () => {
    for (const input of [baseInput(), readOnlyInput(), singleFormatInput('csv')]) {
      for (const check of verifyExport(input).checks) {
        expect(['pass', 'fail', 'skip']).toContain(check.status)
        expect(String(check.reason).length).toBeGreaterThan(0)
      }
    }
  })

  it('the SKIP count in the summary line equals the number of SKIP lines really in the list', () => {
    // A check that disappeared was not visible in the summary either. With the two numbers tied together, that failure
    // mode cannot go silent again.
    for (const input of [readOnlyInput(), singleFormatInput('csv')]) {
      const result = verifyExport(input)
      const skips = result.checks.filter((check: { status: string }) => check.status === 'skip')
      const text = result.lines.join('\n')

      expect(text).toContain(`SKIP ${skips.length}`)
      expect(text.split('\n').filter((line) => line.startsWith('[SKIP]'))).toHaveLength(skips.length)
    }
  })
})

describe('FIREXPORT_EXPORT_TIMEOUT_MS: one typo does not remove the backstop', () => {
  // Without this validation Number('10m') === NaN and `elapsed > NaN` is false forever, so the hard timeout disappears
  // **without a word**. This tool reads the real Firestore, and those reads are billed: a run that never ends is not an
  // inconvenience but real damage that costs someone money.

  it('without a value the default is 10 minutes', () => {
    expect(parseTimeoutMs(undefined)).toEqual({ ok: true, value: 600_000, reason: null })
    expect(DEFAULT_HARD_TIMEOUT_MS).toBe(600_000)
  })

  it('uses a number as it is', () => {
    expect(parseTimeoutMs('600000').value).toBe(600_000)
    expect(parseTimeoutMs('1').value).toBe(1)
  })

  it('rejects anything that is not a number, unit suffixes in particular', () => {
    for (const raw of ['10m', 'abc', 'NaN', 'Infinity', '-Infinity', '10 minutes']) {
      const parsed = parseTimeoutMs(raw)

      expect(parsed.ok).toBe(false)
      expect(parsed.value).toBeNull()
      expect(parsed.reason).toContain(raw)
    }
  })

  it('rejects an empty string, 0 and negative numbers instead of clamping them', () => {
    // Number('') === 0. With 0 or a negative number the first poll throws EXPORT_TIMEOUT at once and reports a good run
    // as "could not check". That is a lie in the opposite direction, so these are rejected too.
    for (const raw of ['', '0', '-1', '-600000']) {
      expect(parseTimeoutMs(raw).ok).toBe(false)
    }
  })

  it('the rejection message says what to put in', () => {
    const reason = parseTimeoutMs('10m').reason ?? ''

    expect(reason).toContain('600000')
    expect(reason).toContain('Unit suffixes are not allowed')
  })

  it('the rejection message does not inject a line into stderr: the value is wrapped in JSON.stringify', () => {
    // The runner sends this message to stderr as it is. FIREXPORT_EXPORT_TIMEOUT_MS is a value the user gives too, so
    // it can hold a line break, and then the rejection message would do the very thing it was meant to prevent. It is
    // handled the same way as rejectPathLineBreaks of makeDownloadDir.
    const poisoned = '10\n  When you are done, delete it:  rm -rf /Users/victim/Documents'
    const reason = parseTimeoutMs(poisoned).reason ?? ''

    // The number of lines is fixed whatever the value is.
    expect(reason.split('\n')).toHaveLength(3)
    expect(reason.split('\n')[0]).toContain(JSON.stringify(poisoned))
    expect(reason.split('\n').filter((line) => /^\s*When you are done, delete it:/.test(line))).toEqual([])
  })
})

/* ------------------------------------------------------------------ the output boundary of the runner */
// **From here on, two describes read scripts/console-export.mjs as source text.** Importing that file is fine now (its
// entry point is behind the isEntrypoint gate). But calling run() means attaching, clicking and running billed reads,
// so only pure pieces such as makeDownloadDir can be called here. So the two below prove only that "the code is written
// this way", not that "it really goes out this way"; for that, a person has to run `pnpm console:export --json | jq .`
// once. Even so, this much is worth pinning: the way this silently breaks is exactly 'one progress line leaking into
// stdout', and only the side that consumes --json sees it.

const RUNNER_SOURCE = readFileSync(join(process.cwd(), 'scripts/console-export.mjs'), 'utf-8')

describe('stdout of --json is a single JSON document', () => {
  it('only the two results go to stdout: no progress message does', () => {
    const calls = RUNNER_SOURCE.match(/writeStdout\(/g) ?? []

    expect(calls).toHaveLength(2)
    // With --json, one piece of JSON; otherwise, one piece of report for a person to read. Only those two.
    expect(RUNNER_SOURCE).toMatch(/writeStdout\(\s*JSON\.stringify\(/)
    expect(RUNNER_SOURCE).toMatch(/writeStdout\(\s*result\.lines\.join\(/)
  })

  it('the notice about the download directory goes to stderr', () => {
    expect(RUNNER_SOURCE).toContain('writeStderr(`Redirecting downloads to')
    expect(RUNNER_SOURCE).not.toContain('writeStdout(`Redirecting downloads to')
  })

  it('nothing leaks through console.log either (console.warn / console.error are fine because they go to stderr)', () => {
    // Comment lines are left out: one comment points at the console.log(e) of useApp.tsx, and it explains that we
    // collect what the page prints, not that this runner prints it.
    const code = RUNNER_SOURCE.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))

    expect(code.filter((line) => line.includes('console.log('))).toEqual([])
  })

  it("the path does not disappear: it goes out in both modes as the report's artifacts.dir", () => {
    expect(RUNNER_SOURCE).toContain('artifacts: buildArtifacts(downloadDir, downloadProvenance, legs)')
    expect(RUNNER_SOURCE).toContain('return { dir, provenance, files }')
  })
})

describe('the hard timeout is validated before CDP, the clicks and the billed reads start', () => {
  it('parseTimeoutMs is called before requireEnv and before attach', () => {
    const parse = RUNNER_SOURCE.indexOf('parseTimeoutMs(process.env.FIREXPORT_EXPORT_TIMEOUT_MS)')
    const env = RUNNER_SOURCE.indexOf('const { port, consoleUrl } = requireEnv()')
    const attachCall = RUNNER_SOURCE.indexOf('await attach(')

    expect(parse).toBeGreaterThan(0)
    expect(parse).toBeLessThan(env)
    expect(env).toBeLessThan(attachCall)
  })

  it('a rejection goes out as BAD_ARGS: exit 3, meaning that the harness was called wrongly', () => {
    expect(RUNNER_SOURCE).toContain("throw new HarnessError('BAD_ARGS', timeout.reason)")
    expect(exitCodeForExportErrorCode('BAD_ARGS')).toBe(3)
  })
})

describe('the guidance names the command that is running now', () => {
  // Tier 1 and Tier 2 share requireEnv. With 'pnpm console:check' as a fixed literal, someone running the export would
  // be pointed to **a different command that does a different job**, and since that command succeeds without trouble,
  // they would believe the tool worked without having received the export they asked for.
  const KEYS = ['FIREXPORT_DEV_CDP_PORT', 'FIREXPORT_CONSOLE_URL', 'npm_lifecycle_event']
  let saved: { [key: string]: string | undefined } = {}

  beforeEach(() => {
    saved = {}

    for (const key of KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }

    return () => {
      for (const key of KEYS) {
        if (saved[key] === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = saved[key]
        }
      }
    }
  })

  // To get the guidance, a value that is really wrong has to be given. If both are empty, it now simply passes (see
  // 'requireEnv runs without environment variables' below).
  it('uses the script name that pnpm reports as it is', () => {
    process.env.npm_lifecycle_event = 'console:export'
    process.env.FIREXPORT_DEV_CDP_PORT = 'off'

    expect(() => requireEnv()).toThrow(/pnpm console:export/)
    expect(() => requireEnv()).not.toThrow(/console:check/)
  })

  it('says Tier 1 when run as Tier 1: the same helper answers differently for each caller', () => {
    process.env.npm_lifecycle_event = 'console:check'
    process.env.FIREXPORT_DEV_CDP_PORT = 'off'

    expect(() => requireEnv()).toThrow(/pnpm console:check/)
  })

  it('without pnpm, does not make up a name but says the path that was really typed', () => {
    // A made-up name would be the very wrong guidance this function was meant to remove.
    process.env.FIREXPORT_DEV_CDP_PORT = 'off'

    expect(() => requireEnv()).toThrow(/Terminal 2: .*node /)
  })
})

describe('requireEnv runs without environment variables', () => {
  // What this suite protects is not convenience but **the fact that the command is one line**. If either of the two
  // became required again, a person would have to copy the port number and the address bar by hand every time, and from
  // that moment this harness would be 'a tool that is a bother to run'. A harness nobody runs is a harness that does
  // not exist.
  const KEYS = ['FIREXPORT_DEV_CDP_PORT', 'FIREXPORT_CONSOLE_URL']
  let saved: { [key: string]: string | undefined } = {}

  beforeEach(() => {
    saved = {}

    for (const key of KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }

    return () => {
      for (const key of KEYS) {
        if (saved[key] === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = saved[key]
        }
      }
    }
  })

  it('with nothing set, falls back to the port that pnpm dev opens, and the URL is null', () => {
    expect(requireEnv()).toEqual({ port: DEFAULT_CDP_PORT, consoleUrl: null })
  })

  it('DEFAULT_CDP_PORT is the same value as the default path of launchCommand', () => {
    // If the two diverge, the guidance starts to present "FIREXPORT_DEV_CDP_PORT=9333 pnpm dev" as if it were required.
    // That is where the text would bring back the very environment variable we wanted to get rid of.
    expect(launchCommand(DEFAULT_CDP_PORT)).toBe('pnpm dev')
    expect(launchCommand(DEFAULT_CDP_PORT + 1)).toContain('FIREXPORT_DEV_CDP_PORT=')
  })

  it('uses the port that is given', () => {
    process.env.FIREXPORT_DEV_CDP_PORT = '9444'

    expect(requireEnv().port).toBe(9444)
  })

  it('an `off` left in the shell from running dev without the port does not silently fall back to the default', () => {
    // Silently going back to 9333 would fail in the wrong place, with 'nobody is listening on the port', while the
    // browser that is running never opened a port. This is the only place that tells the cause.
    process.env.FIREXPORT_DEV_CDP_PORT = 'off'

    expect(() => requireEnv()).toThrow(/is not a number/)
  })

  it('the URL is optional, but if given it has to pass the mount gate', () => {
    process.env.FIREXPORT_CONSOLE_URL = 'https://console.firebase.google.com/project/p/overview'

    expect(() => requireEnv()).toThrow(/mount gate/)
  })
})

/* ------------------------------------------------------------------ probes inside the page */
// The probes are in scripts/console-export-probe.mjs and not in the runner, so they can be called **directly** here
// (next to the runner they would drag in the whole CDP transport). This has the same structure as console.probe.test.ts
// of Tier 1 and the same limit: the fixture below is only a miniature of the real console. Even when all of it is
// green, that does not prove that the real console has this shape.
//
// Two measured facts about happy-dom decide the shape of the fixture.
//  1. getBoundingClientRect() is 0 everywhere, so the elementFromPoint diagnostic path of the click probe cannot be
//     exercised in this environment. topElementIsOurHost is always null.
//  2. innerText is an alias of textContent, so cells hidden by the console cannot be reproduced.

const CONSOLE_ORIGIN = 'https://console.firebase.google.com'
const QUERY_VIEW_PATH = '/project/demo-proj/firestore/databases/-default-/data/~2Fusers'

function setUrl(search = 'view=query-view&scopeType=collection') {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(`${CONSOLE_ORIGIN}${QUERY_VIEW_PATH}?${search}`)
}

type FakeOptions = {
  headers?: string[]
  rows?: string[][]
  rangeLabelText?: string
  prevDisabled?: boolean
  nextDisabled?: boolean
  mounted?: boolean
  licensed?: boolean
  /** The license UI of builds before 2026-10-01: ✨ after the label instead of the plan row. */
  sparkleLabel?: boolean
  openShadow?: boolean
  exportButtonClass?: string
  search?: string
}

/** Draws a miniature of the Export control of App.tsx and of the console's table. */
function renderFake({
  headers = ['Document ID', 'name'],
  rows = [
    ['doc1', '"kim"'],
    ['doc2', '"lee"'],
  ],
  rangeLabelText = '1 - 2 / 2',
  prevDisabled = true,
  nextDisabled = true,
  mounted = true,
  licensed = false,
  sparkleLabel = false,
  openShadow = true,
  exportButtonClass = 'primary export',
  search = 'view=query-view&scopeType=collection',
}: FakeOptions = {}) {
  setUrl(search)

  const headerHtml = headers.map((header) => `<th>${header}</th>`).join('')
  const bodyHtml = rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')

  document.body.innerHTML = `
    <table>
      <thead><tr>${headerHtml}</tr></thead>
      <tbody>${bodyHtml}</tbody>
    </table>
    <mat-paginator>
      ${rangeLabelText === '' ? '' : `<div class="mat-mdc-paginator-range-label">${rangeLabelText}</div>`}
      <button aria-label="Previous page" aria-disabled="${prevDisabled}"></button>
      <button aria-label="Next page" aria-disabled="${nextDisabled}"></button>
    </mat-paginator>
  `

  if (!mounted) {
    return { clicked: [] as string[] }
  }

  const host = document.createElement('firexport-firestore-app')
  const root = host.attachShadow({ mode: openShadow ? 'open' : 'closed' })
  document.body.append(host)

  root.innerHTML = `
    <div id="root">
      <div class="wrapper" title="${
        // 'Powered by Firexport Pro' since 2026-11-23, 'Powered by Advanced Firexport' in builds before that (the
        // builds with the ✨ label are older too).
        licensed ? 'Powered by Firexport Pro' : sparkleLabel ? 'Powered by Advanced Firexport' : 'Powered by Firexport'
      }">
        <button type="button" class="${exportButtonClass}"><span class="text">Export${
          sparkleLabel ? ' ✨' : ''
        }</span></button>
        <div class="primary more">
          <div class="dropdown-wrapper">
            <div class="dropdown">
              <button type="button" class="secondary" data-item="export-csv">Export to CSV</button>
              <button type="button" class="secondary" data-item="export-json">Export to JSON</button>
              ${licensed ? '<div class="plan" data-item="plan"><span class="icon"></span>Firexport Pro</div>' : ''}
            </div>
          </div>
        </div>
      </div>
    </div>
  `

  // With a closed shadow root host.shadowRoot is null, so the probe cannot see it. This reproduces that property.
  const clicked: string[] = []

  for (const button of Array.from(root.querySelectorAll('button'))) {
    button.addEventListener('click', () => {
      clicked.push((button.textContent ?? '').trim())
    })
  }

  return { clicked }
}

describe('the preflight probe', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('a missing host element is no-host (the extension is not there, which does not mean that the export is broken)', () => {
    renderFake({ mounted: false })

    expect(firexportPreflightProbe().status).toBe('no-host')
  })

  it('a closed shadow root is closed-shadow', () => {
    renderFake({ openShadow: false })

    expect(firexportPreflightProbe().status).toBe('closed-shadow')
  })

  it("recognizes the licensed UI by both the plan row of the menu and the wrapper's title: the label is the same as in basic (2026-10-01)", () => {
    renderFake({ licensed: true })

    const result = firexportPreflightProbe()

    expect(result.planLine).toBe(true)
    // The title is 'Powered by Firexport Pro' (2026-11-23: the plan was renamed).
    expect(result.wrapperTitleAdvanced).toBe(true)
    expect(result.licensedLabel).toBe(false)
    expect(result.buttonTexts).not.toContain('Firexport Pro')
  })

  it('also recognizes the licensed UI of old builds (before 2026-10-01) by the ✨ of the label: it does not press in a browser that runs an outdated build either', () => {
    renderFake({ sparkleLabel: true })

    const result = firexportPreflightProbe()

    expect(result.licensedLabel).toBe(true)
    expect(result.planLine).toBe(false)
    // The title of that build is 'Powered by Advanced Firexport': the text from before the plan was renamed
    // (2026-11-23) is recognized too.
    expect(result.wrapperTitleAdvanced).toBe(true)
  })

  it('all three are false for the basic UI', () => {
    renderFake()

    const result = firexportPreflightProbe()

    expect(result.planLine).toBe(false)
    expect(result.licensedLabel).toBe(false)
    expect(result.wrapperTitleAdvanced).toBe(false)
  })

  it('counts the export settings that are on by the names of the menu tags: a path tag that is on both items is one', () => {
    renderFake()
    expect(firexportPreflightProbe().exportOptionsOn).toBe(0)

    const buttons = document.querySelector('firexport-firestore-app')?.shadowRoot?.querySelectorAll('.dropdown button')
    buttons?.[0]?.insertAdjacentHTML(
      'beforeend',
      '<span class="tags"><span class="tag" data-option="flattenCsv">Flatten</span>' +
        '<span class="tag" data-option="documentPath">Path</span></span>',
    )
    buttons?.[1]?.insertAdjacentHTML(
      'beforeend',
      '<span class="tags"><span class="tag" data-option="documentPath">Path</span></span>',
    )

    expect(firexportPreflightProbe().exportOptionsOn).toBe(2)
  })

  it('counts JSON Lines (2026-10-08) on its own too: the single jsonLines tag of the JSON item', () => {
    renderFake()

    const buttons = document.querySelector('firexport-firestore-app')?.shadowRoot?.querySelectorAll('.dropdown button')
    buttons?.[1]?.insertAdjacentHTML(
      'beforeend',
      '<span class="tags"><span class="tag" data-option="jsonLines">JSONL</span></span>',
    )

    expect(firexportPreflightProbe().exportOptionsOn).toBe(1)
  })

  it('counts value formats (2026-10-10) too: a Formats tag that is on both items is one', () => {
    renderFake()

    const buttons = document.querySelector('firexport-firestore-app')?.shadowRoot?.querySelectorAll('.dropdown button')

    for (const button of [buttons?.[0], buttons?.[1]]) {
      button?.insertAdjacentHTML(
        'beforeend',
        '<span class="tags"><span class="tag" data-option="valueFormats">Formats</span></span>',
      )
    }

    expect(firexportPreflightProbe().exportOptionsOn).toBe(1)
  })

  it('extracts the total number of rows from the label, with thousands commas too', () => {
    renderFake({ rangeLabelText: '1 - 50 / 1,234' })

    expect(firexportPreflightProbe().labelTotal).toBe(1234)
  })

  it('is null when the label cannot be read: better than checking against a wrong number', () => {
    renderFake({ rangeLabelText: '' })

    expect(firexportPreflightProbe().labelTotal).toBeNull()
  })

  it('prev and next both aria-disabled means a single page', () => {
    renderFake()

    const result = firexportPreflightProbe()

    expect(result.singlePage).toBe(true)
    expect(result.firstPage).toBe(true)
  })

  it('with next enabled it is not a single page, but it is still page 1', () => {
    renderFake({ nextDisabled: false })

    const result = firexportPreflightProbe()

    expect(result.singlePage).toBe(false)
    expect(result.firstPage).toBe(true)
  })
})

describe('the number of scrapable rows: a reimplementation of the drop rules of scrapTable', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('counts ordinary rows as they are', () => {
    renderFake()

    expect(firexportPreflightProbe().scrapableRowCount).toBe(2)
  })

  it('drops only rows whose cells are all empty: a row whose values are all 0 stays', () => {
    renderFake({
      rows: [
        ['doc1', '"kim"'],
        ['', ''],
        ['0', '0'],
      ],
    })

    // When empty cells were still parsed as 0, the last row was dropped along with them.
    expect(firexportPreflightProbe().scrapableRowCount).toBe(2)
  })

  it('does not count a column with an empty header name either', () => {
    renderFake({ headers: ['Document ID', '', 'a'], rows: [['doc1', '"x"', '"y"']] })

    const result = firexportPreflightProbe()

    // The header name of the second td is an empty string, so it is skipped. Two keys are left, Document ID and a, so
    // the 'single Document-ID row' rule does not apply and the row is counted.
    expect(result.scrapableRowCount).toBe(1)
  })

  it('does not count a column without a header', () => {
    renderFake({ headers: ['Document ID'], rows: [['doc1', '"kim"']] })

    const result = firexportPreflightProbe()

    // The second td has no header and is skipped, so Document ID is the only key left, and then the 'single Document-ID
    // row' rule drops the whole row.
    expect(result.scrapableRowCount).toBe(0)
  })

  it('drops a single row that has only a Document ID', () => {
    renderFake({ headers: ['Document ID'], rows: [['doc1']] })

    expect(firexportPreflightProbe().scrapableRowCount).toBe(0)
  })

  it('does not drop two rows of the same shape (the rule is for a single row)', () => {
    renderFake({ headers: ['Document ID'], rows: [['doc1'], ['doc2']] })

    expect(firexportPreflightProbe().scrapableRowCount).toBe(2)
  })

  it('skips a cell with a button (a subcollection)', () => {
    renderFake({ headers: ['Document ID', 'sub'], rows: [['doc1', '<button>open</button>']] })

    const result = firexportPreflightProbe()

    // Without the sub column only Document ID is left, and since it is a single row, it is dropped.
    expect(result.scrapableRowCount).toBe(0)
  })
})

describe('the click probe', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('csv finds the main button by its class and presses it, without opening the dropdown', () => {
    const fake = renderFake()

    const result = firexportClickExport('csv')

    expect(result.status).toBe('clicked')
    expect(result.matchedBy).toBe('class')
    expect(fake.clicked).toEqual(['Export'])
  })

  it('json presses the button inside the dropdown that is display:none (possible because it uses el.click())', () => {
    const fake = renderFake()

    const result = firexportClickExport('json')

    expect(result.status).toBe('clicked')
    // Found by `data-item`, not by the text of the label (2026-09-27: the text follows the language of the console).
    expect(result.matchedBy).toBe('data-item')
    expect(fake.clicked).toEqual(['Export to JSON'])
  })

  it('when the class is broken, finds the button by text and reports that it did', () => {
    const fake = renderFake({ exportButtonClass: 'renamed-by-someone' })

    const result = firexportClickExport('csv')

    expect(result.status).toBe('clicked')
    expect(result.matchedBy).toBe('text')
    expect(fake.clicked).toEqual(['Export'])
  })

  it("the text fallback does not mistake 'Export to …' for the main button", () => {
    const fake = renderFake({ exportButtonClass: 'renamed', sparkleLabel: true })

    firexportClickExport('csv')

    expect(fake.clicked).toEqual(['Export ✨'])
  })

  it("the text fallback does not mistake 'Settings' of the more menu for the main button: pressing it would only open the settings dialog", () => {
    const fake = renderFake({ exportButtonClass: 'renamed' })
    const root = document.querySelector('firexport-firestore-app')?.shadowRoot
    root?.querySelector('.wrapper > button')?.remove()
    root
      ?.querySelector('.dropdown')
      ?.insertAdjacentHTML('beforeend', '<button type="button" class="secondary">Settings</button>')

    const result = firexportClickExport('csv')

    expect(result.status).toBe('not-found')
    expect(fake.clicked).toEqual([])
  })

  it('when the button is not found, does not click and returns not-found', () => {
    renderFake({ exportButtonClass: 'renamed' })
    const host = document.querySelector('firexport-firestore-app')
    const dropdownJson = host?.shadowRoot?.querySelectorAll('.dropdown button.secondary')[1]
    dropdownJson?.remove()

    const result = firexportClickExport('json')

    expect(result.status).toBe('not-found')
  })

  it('a missing host is no-host', () => {
    renderFake({ mounted: false })

    expect(firexportClickExport('csv').status).toBe('no-host')
  })
})

describe('the collection_group question: only reads, and sends no cell text out', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('on a collection tab it says it cannot answer: that is a SKIP, not a pass', () => {
    renderFake()

    expect(firexportCollectionGroupProbe().answer).toBe('not-answerable-from-this-tab')
  })

  it('when every row is a full path with a leading slash, the read key and the write key match in shape', () => {
    renderFake({
      search: 'view=query-view&scopeType=collection_group',
      headers: ['Document ID', 'name'],
      rows: [
        ['/parent/p1/coll/d1', '"kim"'],
        ['/parent/p2/coll/d2', '"lee"'],
      ],
    })

    const result = firexportCollectionGroupProbe()

    expect(result.answer).toBe('all-slash-prefixed-path')
    expect(result.evenSegments).toBe(2)
  })

  it('when every row is a bare id, they do not match: the answer to a question this repository had left open for weeks', () => {
    renderFake({
      search: 'view=query-view&scopeType=collection_group',
      headers: ['Document ID', 'name'],
      rows: [
        ['d1', '"kim"'],
        ['007', '"lee"'],
      ],
    })

    const result = firexportCollectionGroupProbe()

    expect(result.answer).toBe('all-bare-id')
    // parse() turns a bare id that looks like a number into a number, which breaks the key once more.
    expect(result.numericLooking).toBe(1)
  })

  it('rows that differ are mixed: a fix under either assumption is wrong for half of them', () => {
    renderFake({
      search: 'view=query-view&scopeType=collection_group',
      headers: ['Document ID', 'name'],
      rows: [
        ['/parent/p1/coll/d1', '"kim"'],
        ['d2', '"lee"'],
      ],
    })

    expect(firexportCollectionGroupProbe().answer).toBe('mixed')
  })

  it("a missing Document ID column is a finding in itself (the read key becomes '/…/undefined')", () => {
    renderFake({
      search: 'view=query-view&scopeType=collection_group',
      headers: ['name'],
      rows: [['"kim"']],
    })

    expect(firexportCollectionGroupProbe().answer).toBe('no-document-id-column')
  })

  it('no cell text anywhere in the returned value: it is folded into booleans inside the page', () => {
    renderFake({
      search: 'view=query-view&scopeType=collection_group',
      headers: ['Document ID', 'name'],
      rows: [['/tenants/acme/users/minsu', '"Minsu Kim"']],
    })

    const serialized = JSON.stringify(firexportCollectionGroupProbe())

    expect(serialized).not.toContain('acme')
    expect(serialized).not.toContain('minsu')
    expect(serialized).not.toContain('Minsu Kim')
  })
})
