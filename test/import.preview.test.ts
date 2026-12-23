import { describe, expect, it } from 'vitest'

import { EXPORT_METADATA_COLUMNS } from '../entrypoints/app.content/firestore/import/fields'
import type { RowProblem } from '../entrypoints/app.content/firestore/import/plan'
import {
  columnStats,
  defaultFieldType,
  defaultIdSource,
  describeRestValue,
  invalidCountsByField,
  reportLines,
  sampleText,
} from '../entrypoints/app.content/firestore/import/preview'
import type { WriteFailure } from '../entrypoints/app.content/firestore/import/run'
import { CREATE_TIME_COLUMN, DOCUMENT_PATH_COLUMN, UPDATE_TIME_COLUMN } from '../entrypoints/app.content/firestore/util'
import { parseJsonExact } from '../entrypoints/app.content/firestore/value'
import { parseImportFile } from '../entrypoints/app.content/import/parse'

// **This is a regression test.** The calculations of the Firestore import screen
// (entrypoints/app.content/firestore/import/preview.ts, 2026-10-12). The header comment of the old version pointed to
// this file, but it was not in the branch, so it was written anew when moving into the console dialog. It pins the
// suggestion and the example of each column, the document ID and the types chosen at first, the text of the values in
// the preview, and the lines of the report. The bytes of the report CSV are in test/import.report.test.ts.

const CSV =
  '\ufeff"Document ID","Document Path","name","age","Create Time"\n' +
  '"u1","users/u1","Kim","30","2026-08-24T04:16:09Z"\n' +
  '"u2","users/u2","","41","2026-01-01T00:00:00Z"'

describe('columnStats', () => {
  it('per column, the number of rows with a value, the first value, and the suggested type: an empty cell in CSV is not a value', () => {
    const stats = columnStats(parseImportFile(CSV, 'x.csv'))

    expect(stats.map((stat) => [stat.name, stat.count, stat.sample, stat.inferred])).toEqual([
      ['Document ID', 2, 'u1', 'string'],
      ['Document Path', 2, 'users/u1', 'string'],
      ['name', 1, 'Kim', 'string'],
      ['age', 2, '30', 'integer'],
      ['Create Time', 2, '2026-08-24T04:16:09Z', 'timestamp'],
    ])
  })

  it('the example is the first value that is not null (in CSV the text `null` is skipped too)', () => {
    const json = columnStats(parseImportFile('[{"a":null},{"a":3}]', 'x.json'))
    const csv = columnStats(parseImportFile('a\nnull\nhi', 'x.csv'))

    expect(json[0]?.sample).toBe(3)
    expect(csv[0]?.sample).toBe('hi')
  })
})

describe('defaultIdSource', () => {
  it('the key for a JSON object, the Document ID column of our export when there is one, otherwise a new ID', () => {
    expect(defaultIdSource(parseImportFile('{"u1":{"a":1}}', 'x.json'))).toEqual({ kind: 'key' })
    expect(defaultIdSource(parseImportFile(CSV, 'x.csv'))).toEqual({ kind: 'column', column: 'Document ID' })
    expect(defaultIdSource(parseImportFile('[{"a":1}]', 'x.json'))).toEqual({ kind: 'auto' })
  })
})

describe('defaultFieldType', () => {
  it('the four columns of our export outside the document, the column used as the ID, and names Firestore does not accept are not imported: the rest keep the suggestion', () => {
    const file = parseImportFile(CSV, 'x.csv')
    const stats = columnStats(file)
    const idSource = defaultIdSource(file)

    expect(stats.map((stat) => [stat.name, defaultFieldType(stat, idSource)])).toEqual([
      ['Document ID', 'skip'],
      ['Document Path', 'skip'],
      ['name', 'string'],
      ['age', 'integer'],
      ['Create Time', 'skip'],
    ])
    expect(defaultFieldType({ name: '__x__', count: 1, sample: 1, inferred: 'integer' }, { kind: 'auto' })).toBe('skip')
    expect(
      defaultFieldType({ name: 'age', count: 1, sample: 1, inferred: 'integer' }, { kind: 'column', column: 'age' }),
    ).toBe('skip')
  })

  it('the names of the columns outside the document are the same as the column names of our export: what must stay in step across files', () => {
    expect(EXPORT_METADATA_COLUMNS).toEqual([
      'Document ID',
      DOCUMENT_PATH_COLUMN,
      CREATE_TIME_COLUMN,
      UPDATE_TIME_COLUMN,
    ])
  })
})

describe('describeRestValue', () => {
  it.each([
    [{ stringValue: 'a"b' }, { kind: 'string', text: '"a\\"b"' }],
    [{ integerValue: '9007199254740993' }, { kind: 'integer', text: '9007199254740993' }],
    [{ doubleValue: 1.5 }, { kind: 'double', text: '1.5' }],
    [{ booleanValue: false }, { kind: 'boolean', text: 'false' }],
    [{ nullValue: null }, { kind: 'null', text: 'null' }],
    [{ timestampValue: '2026-08-24T04:16:09Z' }, { kind: 'timestamp', text: '2026-08-24T04:16:09Z' }],
    [{ referenceValue: 'projects/p/databases/(default)/documents/users/u1' }, { kind: 'reference', text: 'users/u1' }],
    [{ geoPointValue: { latitude: 37.5, longitude: 127 } }, { kind: 'geopoint', text: '37.5, 127' }],
    [{ bytesValue: 'AAE=' }, { kind: 'bytes', text: 'AAE=' }],
    [{ mapValue: { fields: { a: {}, b: {} } } }, { kind: 'map', text: '{2}' }],
    [{ arrayValue: { values: [{}, {}, {}] } }, { kind: 'array', text: '[3]' }],
    [{ arrayValue: {} }, { kind: 'array', text: '[0]' }],
  ])('%j', (value, expected) => {
    expect(describeRestValue(value as any)).toEqual(expected)
  })
})

describe('sampleText', () => {
  it('text as it is, a large integer in its original text, the rest as JSON: shortened with an ellipsis when long', () => {
    expect(sampleText('hi')).toBe('hi')
    expect(sampleText(parseJsonExact('9007199254740993'))).toBe('9007199254740993')
    expect(sampleText({ a: 1 })).toBe('{"a":1}')
    expect(sampleText(undefined)).toBe('')
    expect(sampleText('x'.repeat(100))).toBe(`${'x'.repeat(59)}…`)
    expect(sampleText('x'.repeat(100), 2000)).toBe('x'.repeat(100))
  })
})

const PROBLEMS: RowProblem[] = [
  { row: 2, id: 'u2', code: 'value_invalid', field: 'age', type: 'boolean' },
  { row: 3, id: 'u3', code: 'nested_array', field: 'tags', type: 'auto' },
  { row: 3, id: 'u3', code: 'value_invalid', field: 'age', type: 'boolean' },
  { row: 4, id: null, code: 'id_missing' },
]

describe('invalidCountsByField', () => {
  it('the number of values per field that could not be converted: ID problems are not counted', () => {
    expect([...invalidCountsByField(PROBLEMS)]).toEqual([
      ['age', 2],
      ['tags', 1],
    ])
  })
})

describe('reportLines', () => {
  it('the rows not sent come first (expected … when the type does not fit), then the rejected writes: the same lines as the old reportCsv', () => {
    const failures: WriteFailure[] = [{ row: 1, id: 'u1', code: 'ALREADY_EXISTS', message: 'Document already exists' }]

    expect(reportLines(PROBLEMS, failures)).toEqual([
      { row: 2, id: 'u2', result: 'skipped', code: 'value_invalid', field: 'age', message: 'expected boolean' },
      { row: 3, id: 'u3', result: 'skipped', code: 'nested_array', field: 'tags', message: 'expected auto' },
      { row: 3, id: 'u3', result: 'skipped', code: 'value_invalid', field: 'age', message: 'expected boolean' },
      { row: 4, id: '', result: 'skipped', code: 'id_missing', field: '', message: '' },
      { row: 1, id: 'u1', result: 'failed', code: 'ALREADY_EXISTS', field: '', message: 'Document already exists' },
    ])
  })
})
