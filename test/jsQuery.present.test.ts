import { describe, expect, it, vi } from 'vitest'

import {
  cellText,
  editorStack,
  isLongText,
  jsonTokens,
  logClock,
  MAX_JSON_TOKENS,
  MAX_TABLE_ROWS,
  presentJsResult,
  shownCellText,
  toJson,
  valueText,
} from '../entrypoints/app.content/firestore/jsQuery/present'
import type { JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'

// The shape of the script result card (2026-12-16, stage 2; app.content/firestore/jsQuery/present.ts). It protects:
//  - A QuerySnapshot, an array of documents, a single document and a pipeline result with only documents are a document
//    table: the first column is `Document ID` and the rest are the fields (alphabetical).
//  - An array of objects (also a pipeline result that is not documents) is a table, with columns in the order the keys
//    first appear.
//  - A number, string, boolean or null is a single value, anything else is JSON, and `undefined` is no return value.
//  - A field missing from a row is an empty cell and a null value is `null`. The two are not mixed up.
//  - Tables and JSON go up to the first 1,000 rows, and the total number of rows is kept separately. Columns are
//    collected from all rows.
//  - Class instances (from a converter) and Maps are drawn by their fields too. A null mixed into an array is an empty
//    row.
//  - For documents of several collections the ID cell is the path. Rows of missing documents are marked separately.
//  - It throws on no value: what cannot be drawn is JSON.

const doc = (id: string, data: { [key: string]: JsValue }, path = `users/${id}`): JsValue => ({
  $fx: 'document',
  id,
  path,
  exists: true,
  data,
})

describe('presentJsResult', () => {
  it('shows nothing for undefined and a single value for primitives and null', () => {
    expect(presentJsResult({ $fx: 'undefined' })).toEqual({ kind: 'none' })
    expect(presentJsResult(null)).toEqual({ kind: 'value', value: null })
    expect(presentJsResult(42)).toEqual({ kind: 'value', value: 42 })
    expect(presentJsResult('hi')).toEqual({ kind: 'value', value: 'hi' })
    expect(presentJsResult(false)).toEqual({ kind: 'value', value: false })
    expect(presentJsResult({ $fx: 'bigint', value: '12345678901234567890' })).toEqual({
      kind: 'value',
      value: { $fx: 'bigint', value: '12345678901234567890' },
    })
  })

  it('draws a QuerySnapshot as a document table with fields in code-unit order', () => {
    const result = presentJsResult({
      $fx: 'querySnapshot',
      size: 2,
      docs: [doc('u1', { name: 'Ann', age: 3, Zed: null }), doc('u2', { name: 'Bo', tags: ['a'] })],
    })

    expect(result.kind).toBe('table')

    if (result.kind !== 'table') {
      return
    }

    expect(result.table.hasIdColumn).toBe(true)
    expect(result.table.columns).toEqual(['Zed', 'age', 'name', 'tags'])
    expect(result.table.total).toBe(2)
    // Zed of u1 is a null value; Zed and age of u2 are missing fields.
    expect(result.table.rows).toEqual([
      ['u1', null, 3, 'Ann', undefined],
      ['u2', undefined, undefined, 'Bo', ['a']],
    ])
    expect(result.json).toEqual([
      { id: 'u1', path: 'users/u1', data: { name: 'Ann', age: 3, Zed: null } },
      { id: 'u2', path: 'users/u2', data: { name: 'Bo', tags: ['a'] } },
    ])
  })

  it('draws one document as a one-row table and an array of documents as a table', () => {
    const one = presentJsResult(doc('u1', { name: 'Ann' }))
    const many = presentJsResult([doc('u1', { a: 1 }), doc('u2', { b: 2 })])

    expect(one.kind === 'table' && one.table.rows).toEqual([['u1', 'Ann']])
    expect(many.kind === 'table' && many.table.columns).toEqual(['a', 'b'])
  })

  it('draws an array of plain objects as a table keyed by first appearance', () => {
    const result = presentJsResult([
      { name: 'x', count: 1 },
      { count: 2, extra: true },
    ])

    expect(result.kind).toBe('table')

    if (result.kind !== 'table') {
      return
    }

    expect(result.table.hasIdColumn).toBe(false)
    expect(result.table.columns).toEqual(['name', 'count', 'extra'])
    expect(result.table.rows).toEqual([
      ['x', 1, undefined],
      [undefined, 2, true],
    ])
  })

  it('draws pipeline results as documents when they carry refs and as objects when they are aggregates', () => {
    const documents = presentJsResult({ $fx: 'pipelineSnapshot', results: [doc('u1', { a: 1 })] })
    const aggregates = presentJsResult({ $fx: 'pipelineSnapshot', results: [{ total: 3, city: 'Seoul' }] })

    expect(documents.kind === 'table' && documents.table.hasIdColumn).toBe(true)
    expect(aggregates.kind === 'table' && aggregates.table).toEqual({
      hasIdColumn: false,
      columns: ['total', 'city'],
      rows: [[3, 'Seoul']],
      total: 1,
    })
  })

  it('falls back to JSON for other objects, mixed arrays and empty arrays', () => {
    expect(presentJsResult({ count: 3 })).toEqual({ kind: 'json', json: { count: 3 } })
    expect(presentJsResult([1, { a: 1 }])).toEqual({ kind: 'json', json: [1, { a: 1 }] })
    expect(presentJsResult([])).toEqual({ kind: 'json', json: [] })
    expect(presentJsResult({ $fx: 'aggregate', data: { count: 7 } })).toEqual({ kind: 'json', json: { count: 7 } })
  })

  it('keeps the first 1,000 rows and the total', () => {
    const docs = Array.from({ length: MAX_TABLE_ROWS + 5 }, (_, index) => doc(`d${index}`, { n: index }))
    const result = presentJsResult({ $fx: 'querySnapshot', size: docs.length, docs })

    expect(result.kind === 'table' && result.table.rows.length).toBe(MAX_TABLE_ROWS)
    expect(result.kind === 'table' && result.table.total).toBe(MAX_TABLE_ROWS + 5)
    expect(result.kind === 'table' && (result.json as unknown[]).length).toBe(MAX_TABLE_ROWS)
  })
})

/** The table of a table result. Throws otherwise. */
function tableOf(value: JsValue) {
  const result = presentJsResult(value)

  if (result.kind !== 'table') {
    throw new Error(`not a table: ${JSON.stringify(result)}`)
  }

  return result.table
}

const gone = (id: string): JsValue => ({ $fx: 'document', id, path: `users/${id}`, exists: false, data: null })

describe('presentJsResult: value shapes', () => {
  it('the fields are columns for documents turned into class instances (converter) and arrays of class instances or Maps too', () => {
    const user = (name: string): JsValue => ({ $fx: 'object', className: 'User', value: { name } })

    expect(tableOf([{ ...(doc('u1', {}) as object), data: user('Ann') } as JsValue])).toMatchObject({
      columns: ['name'],
      rows: [['u1', 'Ann']],
    })
    expect(tableOf([user('Ann'), { $fx: 'map', entries: [['age', 3]] }])).toEqual({
      hasIdColumn: false,
      columns: ['name', 'age'],
      rows: [
        ['Ann', undefined],
        [undefined, 3],
      ],
      total: 2,
    })
  })

  it('a single `data` column when a converter gives something that is not an object', () => {
    expect(tableOf([{ ...(doc('u1', {}) as object), data: 'ANN' } as JsValue])).toMatchObject({
      columns: ['data'],
      rows: [['u1', 'ANN']],
    })
  })

  it('a field that only appears after 1,000 rows is a column too, for documents and objects', () => {
    const docs = Array.from({ length: MAX_TABLE_ROWS + 1 }, (_, n) =>
      doc(`d${n}`, n === MAX_TABLE_ROWS ? { n, late: 1 } : { n }),
    )
    const objects = Array.from(
      { length: MAX_TABLE_ROWS + 1 },
      (_, n): JsValue => (n === MAX_TABLE_ROWS ? { n, late: 1 } : { n }),
    )

    expect(tableOf(docs).columns).toEqual(['late', 'n'])
    expect(tableOf(objects).columns).toEqual(['n', 'late'])
  })

  it('fewer rows when there are very many columns, because the screen slows down with the number of cells', () => {
    const docs = Array.from({ length: 500 }, (_, n) =>
      doc(`d${n}`, Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`f${n * 10 + k}`, 1]))),
    )
    const table = tableOf(docs)

    expect(table.columns).toHaveLength(5_000)
    expect(table.rows).toHaveLength(39)
    expect(table.total).toBe(500)
  })

  it('the ID cell is the path for documents of several collections, as in the file', () => {
    const orders = [doc('o1', { n: 1 }, 'users/u1/orders/o1'), doc('o1', { n: 2 }, 'users/u2/orders/o1')]

    expect(tableOf({ $fx: 'querySnapshot', size: 2, docs: orders }).rows).toEqual([
      ['/users/u1/orders/o1', 1],
      ['/users/u2/orders/o1', 2],
    ])
  })

  it('a document of another database has its full name when databases are mixed', () => {
    const other = { ...(doc('u1', { n: 2 }) as object), database: 'projects/p/databases/other' } as JsValue

    expect(tableOf([doc('u1', { n: 1 }), other]).rows).toEqual([
      ['/users/u1', 1],
      ['projects/p/databases/other/documents/users/u1', 2],
    ])
  })

  it('knows the rows of missing documents separately', () => {
    const table = tableOf([doc('u1', { n: 1 }), gone('nope')])

    expect(table.rows).toEqual([
      ['u1', 1],
      ['nope', undefined],
    ])
    expect(table.missing).toEqual([1])
    expect(tableOf([doc('u1', { n: 1 })])).not.toHaveProperty('missing')
  })

  it('a null or undefined mixed into an array is an empty row, and the table does not disappear', () => {
    const rows = presentJsResult([null, { a: 1 }, { $fx: 'undefined' }])
    const docs = presentJsResult([doc('u1', { n: 1 }), null])

    expect(rows.kind === 'table' && [rows.table.rows, rows.json]).toEqual([
      [[undefined], [1], [undefined]],
      [null, { a: 1 }, null],
    ])
    expect(docs.kind === 'table' && docs.table.rows).toEqual([
      ['u1', 1],
      [undefined, undefined],
    ])
    expect(presentJsResult([null, null]).kind).toBe('json')
  })

  it('an array of objects without columns is JSON instead of an empty table', () => {
    expect(presentJsResult([{}, {}])).toEqual({ kind: 'json', json: [{}, {}] })
  })

  it('the label of a query that was not called and a collection reference are a single value', () => {
    expect(presentJsResult({ $fx: 'label', text: 'Query(users)' }).kind).toBe('value')
    expect(presentJsResult({ $fx: 'collectionReference', path: 'users' }).kind).toBe('value')
  })

  it('does not throw on an unknown shape either, and gives JSON', () => {
    const error = vi.spyOn(console, 'log').mockImplementation(() => {})

    // A value like one sent by an old bundle, without `docs`.
    expect(presentJsResult({ $fx: 'querySnapshot' } as unknown as JsValue).kind).toBe('json')
    expect(presentJsResult([{ a: { $fx: 'map' } }] as unknown as JsValue).kind).not.toBe('none')
    expect(shownCellText({ $fx: 'vector' } as unknown as JsValue, 'en')).toBe('{"$fx":"vector"}')

    error.mockRestore()
  })

  it('the same value gives the same result, so a screen that renders again during a run does not rebuild the table', () => {
    const value: JsValue = [{ a: 1 }]

    expect(presentJsResult(value)).toBe(presentJsResult(value))
  })
})

describe('valueText · shownCellText', () => {
  it('a collection reference carries a name, because a path alone cannot be told from a string', () => {
    expect(valueText({ $fx: 'collectionReference', path: 'users' }, 'en')).toBe('CollectionReference(users)')
    expect(valueText({ $fx: 'label', text: 'Query(users)' }, 'en')).toBe('Query(users)')
    expect(valueText(-0, 'en')).toBe('-0')
  })

  it('multi-line or long text is shown as is, without quotes', () => {
    const long = 'x'.repeat(61)

    expect(valueText('a\nb', 'en')).toBe('a\nb')
    expect(valueText(long, 'en')).toBe(long)
    expect(valueText('hi', 'en')).toBe('"hi"')
    expect([isLongText('a\nb'), isLongText(long), isLongText('"hi"')]).toEqual([true, true, false])
  })

  it('draws table cells up to 2,000 characters', () => {
    expect(shownCellText('x'.repeat(5_000), 'en')).toHaveLength(2_001)
    expect(shownCellText('x', 'en')).toBe('"x"')
  })
})

describe('cellText', () => {
  it("keys of a map are alphabetical as in the console's table, while a JS Map keeps insertion order", () => {
    expect(cellText({ b: 1, a: 2, 10: 3 }, 'en')).toBe('{10: 3, a: 2, b: 1}')
    expect(
      cellText(
        {
          $fx: 'map',
          entries: [
            ['b', 1],
            ['a', 2],
          ],
        },
        'en',
      ),
    ).toBe('{b: 1, a: 2}')
  })

  it('a reference to another database is its full name', () => {
    const database = 'projects/p/databases/other'

    expect(cellText({ $fx: 'documentReference', path: 'users/u1', database }, 'en')).toBe(
      `${database}/documents/users/u1`,
    )
  })

  it('writes values the way the console table does', () => {
    expect(cellText('a', 'en')).toBe('"a"')
    expect(cellText(3, 'en')).toBe('3')
    expect(cellText(null, 'en')).toBe('null')
    expect(cellText(undefined, 'en')).toBe('')
    expect(cellText(['a', 1], 'en')).toBe('["a", 1]')
    expect(cellText({ a: 1, b: 'x' }, 'en')).toBe('{a: 1, b: "x"}')
    expect(cellText({ $fx: 'geoPoint', latitude: 37.5, longitude: -122 }, 'en')).toBe('[37.5° N, 122° W]')
    expect(cellText({ $fx: 'documentReference', path: 'users/u1' }, 'en')).toBe('users/u1')
    expect(cellText({ $fx: 'vector', values: [1, 2, 3] }, 'en')).toBe('vector<3>')
    expect(cellText({ $fx: 'bytes', base64: 'AQI=' }, 'en')).toBe('AQI=')
  })

  it('writes timestamps in the console date format', () => {
    const text = cellText({ $fx: 'timestamp', seconds: 0, nanoseconds: 0, iso: '2026-12-16T01:02:03.000Z' }, 'en')

    expect(text).toMatch(/2026/)
    expect(text).not.toBe('2026-12-16T01:02:03.000Z')
  })
})

describe('toJson', () => {
  it('writes timestamps as ISO, references as paths and missing documents with exists false', () => {
    expect(toJson({ $fx: 'timestamp', seconds: 0, nanoseconds: 0, iso: '2026-12-16T01:02:03.000Z' })).toBe(
      '2026-12-16T01:02:03.000Z',
    )
    expect(toJson({ $fx: 'collectionReference', path: 'users' })).toBe('users')
    expect(toJson({ $fx: 'document', id: 'gone', path: 'users/gone', exists: false, data: null })).toEqual({
      id: 'gone',
      path: 'users/gone',
      exists: false,
    })
  })

  it('drops undefined in objects and writes null for it in arrays', () => {
    expect(toJson({ a: { $fx: 'undefined' }, b: 1 })).toEqual({ b: 1 })
    expect(toJson([{ $fx: 'undefined' }, 1])).toEqual([null, 1])
  })
})

describe('toJson: value shapes', () => {
  it('NaN and infinity are text, not null, with the same meaning as in the table and CSV', () => {
    expect(toJson({ a: Number.NaN, b: [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] })).toEqual({
      a: 'NaN',
      b: ['Infinity', '-Infinity'],
    })
  })

  it('an object of the user that has a field called `$fx` is shown as is too', () => {
    expect(toJson({ $fx: 'object', className: 'Object', value: { $fx: 'hello', a: 1 } })).toEqual({
      $fx: 'hello',
      a: 1,
    })
  })

  it('a reference to another database is its full name', () => {
    expect(toJson({ $fx: 'documentReference', path: 'a/b', database: 'projects/p/databases/other' })).toBe(
      'projects/p/databases/other/documents/a/b',
    )
  })
})

/** The text of the tokens joined together. */
function jsonText(value: JsValue): string {
  return jsonTokens(toJson(value))
    .map((token) => token.text)
    .join('')
}

describe('jsonTokens', () => {
  it('a Map keeps insertion order, and keys that look like integers do not move to the front', () => {
    const value: JsValue = {
      $fx: 'map',
      entries: [
        ['2023', 9],
        ['2021', 5],
      ],
    }

    expect(jsonText(value)).toBe('{\n  "2023": 9,\n  "2021": 5\n}')
  })

  it('keeps both keys of a Map whose text collides (`1` and `"1"`)', () => {
    const value: JsValue = {
      $fx: 'map',
      entries: [
        ['1', 'number'],
        ['1', 'string'],
      ],
    }

    expect(toJson(value)).toMatchObject({
      entries: [
        ['1', 'number'],
        ['1 (2)', 'string'],
      ],
    })
  })

  it('does not hang even with very many colliding keys', () => {
    const started = Date.now()
    const shown = presentJsResult({
      $fx: 'map',
      entries: Array.from({ length: 20_000 }, (_, i): [string, JsValue] => ['{}', i]),
    })

    expect(shown.kind).not.toBe('none')
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('an array of numbers only (a vector) is one line', () => {
    expect(jsonText({ v: { $fx: 'vector', values: [0.1, 2] } })).toBe('{\n  "v": [0.1, 2]\n}')
  })

  it('an integer beyond 2^53 keeps its exact digits', () => {
    expect(jsonText([{ $fx: 'bigint', value: '9007199254740993' }, 'a'])).toBe('[\n  9007199254740993,\n  "a"\n]')
  })

  it('very many tokens become one uncolored block, without cutting anything', () => {
    const value = Array.from({ length: MAX_JSON_TOKENS }, (_, n) => ({ n }))
    const tokens = jsonTokens(value)

    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toEqual({ kind: 'plain', text: JSON.stringify(value, null, 2) })
    // A common size (1,000 rows × 20 fields) keeps its colors.
    const common = Array.from({ length: MAX_TABLE_ROWS }, () =>
      Object.fromEntries(Array.from({ length: 20 }, (_, k) => [`f${k}`, k])),
    )

    expect(jsonTokens(common).length).toBeGreaterThan(1)
  })

  it('does not throw on a string of several megabytes either', () => {
    const text = '\\"'.repeat(2_000_000)

    expect(jsonTokens({ text })[3]).toEqual({ kind: 'string', text: JSON.stringify(text) })
  })

  it('cuts the pretty JSON into colored pieces that join back to the same text', () => {
    const json = { name: 'a "q"', count: -1.5e3, ok: true, none: null, list: [1, 'x'] }
    const tokens = jsonTokens(json)

    expect(tokens.map((token) => token.text).join('')).toBe(JSON.stringify(json, null, 2))
    expect(tokens.filter((token) => token.kind === 'key').map((token) => token.text)).toEqual([
      '"name"',
      '"count"',
      '"ok"',
      '"none"',
      '"list"',
    ])
    expect(tokens.filter((token) => token.kind === 'string').map((token) => token.text)).toEqual(['"a \\"q\\""', '"x"'])
    expect(tokens.filter((token) => token.kind === 'number').map((token) => token.text)).toEqual(['-1500', '1'])
    expect(tokens.filter((token) => token.kind === 'literal').map((token) => token.text)).toEqual(['true', 'null'])
  })
})

describe('logClock', () => {
  it('writes the local wall clock of the log line with milliseconds', () => {
    const startedAt = new Date(2026, 11, 16, 9, 5, 7, 40).getTime()

    expect(logClock(startedAt, { at: 1_005 })).toBe('09:05:08.045')
  })
})

it('editorStack: strips `code:` and shows only positions in the editor', () => {
  expect(editorStack('TypeError: boom\n    at main (code:2:7)\nCaused by: Error: x\n    at code:5:3')).toBe(
    'TypeError: boom\n    at main (2:7)\nCaused by: Error: x\n    at 5:3',
  )
})
