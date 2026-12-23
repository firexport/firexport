import { describe, expect, it } from 'vitest'

import { entitiesToCsv, jsonLineText, jsonMapText } from '../entrypoints/app.content/firestore/util'
import { exactInteger, isRawNumber } from '../entrypoints/app.content/firestore/value'
import { ImportParseError, parseImportFile } from '../entrypoints/app.content/import/parse'

// **This is a regression test.** Reading import files (entrypoints/app.content/import/parse.ts, 2026-10-12; only the
// path changed when it moved into the console dialog on 2026-10-12). The first premise is "it accepts the files our
// export makes as they are", so those files are **made with our export functions** and read back (CSV, JSON array, JSON
// map, JSON Lines). It also pins the common shapes made by other tools (semicolons, tabs, CRLF, line breaks inside
// quotes) and the reasons for shapes that cannot be read.

const ROWS = [
  { 'Document ID': 'u1', name: 'Kim, "K"', age: 30, tags: ['a', 'b'], address: { city: 'Seoul' }, note: null },
  { 'Document ID': 'u2', name: 'Lee\nline', age: 41.5 },
]

function fieldsOf(parsed: ReturnType<typeof parseImportFile>) {
  return parsed.rows.map((row) => Object.fromEntries(row.fields))
}

function problemOf(text: string, fileName = '') {
  try {
    parseImportFile(text, fileName)
  } catch (e) {
    if (e instanceof ImportParseError) {
      return e.problem
    }

    throw e
  }

  throw new Error('parsed')
}

describe('reads our export back', () => {
  it('JSON array: the values are the JSON as is, the columns are the union in order of first appearance', () => {
    const parsed = parseImportFile(JSON.stringify(ROWS, null, 2), 'firexport_1.json')

    expect(parsed.format).toBe('json')
    expect(parsed.source).toBe('json')
    expect(parsed.columns).toEqual(['Document ID', 'name', 'age', 'tags', 'address', 'note'])
    expect(fieldsOf(parsed)).toEqual(ROWS)
    expect(parsed.rows.every((row) => row.key === null)).toBe(true)
  })

  it('JSON map: the key is the key of the row', () => {
    const parsed = parseImportFile(jsonMapText(ROWS, 'Document ID'), 'x.json')

    expect(parsed.format).toBe('json-map')
    expect(parsed.rows.map((row) => row.key)).toEqual(['u1', 'u2'])
    expect(fieldsOf(parsed)).toEqual(ROWS)
  })

  it('the rows of a JSON map are in the key order of the file: integer-like keys (`10`, `9`) neither come first nor end up in ascending order', () => {
    // `Object.entries` moves integer-like keys to the front. The reading side undid the order that jsonMapText of our
    // export had kept (2026-10-12).
    const rows = [{ id: 'b' }, { id: '10' }, { id: '9' }, { id: 'a"\\{,}' }, { id: '0' }]
    const parsed = parseImportFile(jsonMapText(rows, 'id'), 'x.json')

    expect(parsed.rows.map((row) => row.key)).toEqual(['b', '10', '9', 'a"\\{,}', '0'])
    expect(fieldsOf(parsed)).toEqual(rows)
    // Also one written by hand without line breaks, with key-like text inside objects, arrays and quotes in the values.
    expect(
      parseImportFile('{"z":{"k":{"1":2},"s":"\\",\\"3\\":"},"2":{"a":[{"0":1}]},"1":{}}', 'x.json').rows.map(
        (row) => row.key,
      ),
    ).toEqual(['z', '2', '1'])
  })

  it('JSON Lines: by extension and by content', () => {
    const text = ROWS.map((row) => jsonLineText(row)).join('')

    expect(parseImportFile(text, 'x.jsonl').format).toBe('jsonl')
    expect(parseImportFile(text, '').format).toBe('jsonl')
    expect(fieldsOf(parseImportFile(text, 'x.jsonl'))).toEqual(ROWS)
  })

  it('CSV: BOM, quotes around every cell, quotes and line breaks inside quotes. An empty cell is not a field', () => {
    const csv = `﻿${entitiesToCsv(ROWS)}`
    const parsed = parseImportFile(csv, 'x.csv')

    expect(parsed.format).toBe('csv')
    expect(parsed.source).toBe('csv')
    expect(parsed.columns).toEqual(['Document ID', 'name', 'age', 'tags', 'address', 'note'])
    expect(fieldsOf(parsed)).toEqual([
      {
        'Document ID': 'u1',
        name: 'Kim, "K"',
        age: '30',
        tags: '["a","b"]',
        address: '{"city":"Seoul"}',
        note: 'null',
      },
      { 'Document ID': 'u2', name: 'Lee\nline', age: '41.5' },
    ])
  })

  it('recognizes CSV with semicolons (the second of our csvDelimiter) from the first line too', () => {
    const parsed = parseImportFile(entitiesToCsv(ROWS, { flatten: false, delimiter: ';' }), 'x.csv')

    expect(parsed.columns).toEqual(['Document ID', 'name', 'age', 'tags', 'address', 'note'])
    expect(fieldsOf(parsed)[0]?.name).toBe('Kim, "K"')
  })

  it('an integer above 2^53 in JSON stays as its text', () => {
    const parsed = parseImportFile('[{"big": 9007199254740993}]', 'x.json')
    const big = parsed.rows[0]?.fields.get('big')

    // INFO: In a runtime without JSON.rawJSON it is a number. In that case the test only confirms that the integer was
    // lost.
    if (exactInteger('9007199254740993', 9007199254740992) === 9007199254740992) {
      expect(big).toBe(9007199254740992)
    } else {
      expect(isRawNumber(big)).toBe(true)
      expect((big as { rawJSON: string }).rawJSON).toBe('9007199254740993')
    }
  })
})

describe('common shapes of other tools', () => {
  it('CRLF, tabs, cells without quotes, empty lines', () => {
    const parsed = parseImportFile('id\tname\r\n1\tKim\r\n\r\n2\tLee\r\n', 'x.tsv')

    expect(parsed.columns).toEqual(['id', 'name'])
    expect(fieldsOf(parsed)).toEqual([
      { id: '1', name: 'Kim' },
      { id: '2', name: 'Lee' },
    ])
  })

  it('a delimiter at the end of the line: the empty column without a name is dropped', () => {
    expect(fieldsOf(parseImportFile('a,b,\n1,2,\n', 'x.csv'))).toEqual([{ a: '1', b: '2' }])
  })

  it('a row with too few cells has empty cells', () => {
    expect(fieldsOf(parseImportFile('a,b\n1\n', 'x.csv'))).toEqual([{ a: '1' }])
  })

  it('a file without an extension goes by its content: CSV unless it starts with `[` or `{`', () => {
    expect(parseImportFile('a,b\n1,2', '').format).toBe('csv')
    expect(parseImportFile('  [{"a":1}]', '').format).toBe('json')
    expect(parseImportFile('{"u1":{"a":1}}', '').format).toBe('json-map')
  })

  it('an empty JSON map or array has no rows', () => {
    expect(parseImportFile('{}', 'x.json').rows).toEqual([])
    expect(parseImportFile('[]', 'x.json').rows).toEqual([])
  })

  it('the field name `__proto__` is a field and not the prototype', () => {
    const parsed = parseImportFile('[{"__proto__": {"x": 1}, "constructor": 2}]', 'x.json')

    expect([...(parsed.rows[0]?.fields.keys() ?? [])]).toEqual(['__proto__', 'constructor'])
    expect(({} as { x?: number }).x).toBeUndefined()
  })
})

describe('files that cannot be read', () => {
  it.each([
    ['empty file', '   \n', 'x.json', { code: 'empty' }],
    ['broken JSON', '[{"a":1}', 'x.json', { code: 'json' }],
    ['.json that is not JSON', 'a,b', 'x.json', { code: 'json' }],
    ['something other than an object in the array', '[{"a":1}, 3]', 'x.json', { code: 'json_row', at: 2 }],
    ['an array in the array', '[[1]]', 'x.json', { code: 'json_row', at: 1 }],
    ['a single document (the values are not objects)', '{"name":"a","age":1}', 'x.json', { code: 'json_shape' }],
    ['text at the top level', '"a"', 'x.jsonl', { code: 'jsonl_line', at: 1 }],
    ['a broken line in JSON Lines', '{"a":1}\n{"a":\n', 'x.jsonl', { code: 'jsonl_line', at: 2 }],
    ['a line in JSON Lines that is not an object', '{"a":1}\n[1]\n', '', { code: 'jsonl_line', at: 2 }],
    ['a quote that never ends', 'a,b\n"1,2\n', 'x.csv', { code: 'csv_unterminated' }],
    ['duplicate column names', 'a,b,a\n1,2,3\n', 'x.csv', { code: 'csv_header_duplicate', column: 'a' }],
    ['a column without a name that has cells', 'a,,c\n1,2,3\n', 'x.csv', { code: 'csv_header_empty', at: 2 }],
    ['more cells than columns', 'a,b\n1,2,3\n', 'x.csv', { code: 'csv_row_width', at: 1 }],
  ])('%s', (_label, text, fileName, problem) => {
    expect(problemOf(text, fileName)).toEqual(problem)
  })
})
