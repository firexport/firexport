import YAML from 'yaml'
import { afterEach, describe, expect, it } from 'vitest'

import { mongoValue } from '../entrypoints/app.content/firestore/mongo'
import { createEntityFileWriter, parse } from '../entrypoints/app.content/firestore/util'
import type { ExportFileFormat, FileSink } from '../entrypoints/app.content/firestore/util'
import { exactInteger, isRawNumber, parseJsonExact, valueObjToValue } from '../entrypoints/app.content/firestore/value'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// This is a regression test (2026-10-09). It asserts that integers beyond 2^53 come out in **every file format as their
// exact original text**. Before that, five places (valueObjToValue, mongoValue, panelDoc, the number cells of parse,
// and the map and array cells of parse) read them as JS numbers and wrote `9007199254740993` as `9007199254740992`.
//
// The fix is `JSON.rawJSON`. `JSON.stringify` writes its text as is, as a number literal, but looked into with
// `Object.keys` it looks like a map with the single key `rawJSON`. So this file checks not only the formats that come
// out right by themselves, like JSON, but also the **formats that walk the values** (CSV flattening, YAML) and the
// insides of maps and arrays. If a single one is missed, a `big.rawJSON` column or a `rawJSON:` key silently goes out.

const BOM = '﻿'

/** The row that advanced read from the wire for the same document. */
const ADVANCED_ROW = {
  'Document ID': '/c/big',
  big: valueObjToValue({ integerValue: '9007199254740993' }),
  max: valueObjToValue({ integerValue: '9223372036854775807' }),
  small: valueObjToValue({ integerValue: '42' }),
  map: valueObjToValue({ mapValue: { fields: { inner: { integerValue: '-9007199254740993' } } } }),
  list: valueObjToValue({ arrayValue: { values: [{ integerValue: '9007199254740995' }, { doubleValue: 1.5 }] } }),
}

/**
 * The row that basic read from the text of the console's table for the same document (parse in util.ts; the table draws
 * maps and arrays as text similar to JSON).
 */
const BASIC_ROW = {
  'Document ID': '/c/big',
  big: parse('9007199254740993', 'number'),
  max: parse('9223372036854775807', 'number'),
  small: parse('42', 'number'),
  map: parse('{inner: -9007199254740993}', 'map'),
  list: parse('[9007199254740995, 1.5]', 'array'),
}

const JSON_LINE =
  '{"Document ID":"/c/big","big":9007199254740993,"max":9223372036854775807,"small":42,' +
  '"map":{"inner":-9007199254740993},"list":[9007199254740995,1.5]}'

async function fileOf(row: object, format: ExportFileFormat, flatten = false): Promise<string> {
  const chunks: string[] = []
  const sink: FileSink = {
    write: async (chunk) => {
      chunks.push(chunk)
    },
    close: async () => {},
    abort: async () => {},
  }
  const writer = createEntityFileWriter(sink, format, { flatten })

  await writer.writePage([row])
  await writer.finish()

  return chunks.join('')
}

describe('exactInteger', () => {
  it('holds the original text only when it is not a safe integer and the text is an integer literal', () => {
    const big = exactInteger('9007199254740993', Number('9007199254740993'))

    expect(isRawNumber(big)).toBe(true)
    expect(JSON.stringify(big)).toBe('9007199254740993')
    // The boundary: 2^53 − 1 is a safe integer, 2^53 is not (it can be represented exactly but is held as text; the
    // text in the file is the same).
    expect(exactInteger('9007199254740991', 9007199254740991)).toBe(9007199254740991)
    expect(isRawNumber(exactInteger('9007199254740992', 9007199254740992))).toBe(true)
  })

  it.each([
    ['a decimal', '1.5', 1.5],
    ['exponent notation', '1e+21', 1e21],
    ['a leading 0, not a JSON number', '09007199254740993', 9007199254740992],
    ['a + sign, not a JSON number', '+9007199254740993', 9007199254740992],
    ['not a number', 'abc', Number.NaN],
  ])('%s stays the number that was passed', (_label, text, parsed) => {
    expect(exactInteger(text, parsed)).toBe(parsed)
  })

  describe('a browser without JSON.rawJSON (Chrome 113 or older)', () => {
    const rawJSON = Object.getOwnPropertyDescriptor(JSON, 'rawJSON')
    const isRawJSON = Object.getOwnPropertyDescriptor(JSON, 'isRawJSON')

    afterEach(() => {
      if (rawJSON !== undefined) {
        Object.defineProperty(JSON, 'rawJSON', rawJSON)
      }

      if (isRawJSON !== undefined) {
        Object.defineProperty(JSON, 'isRawJSON', isRawJSON)
      }
    })

    it('reads it as a number as before and does not throw', () => {
      // The Node that runs the tests must have it. Without it, the other assertions in this file prove nothing.
      expect(rawJSON).toBeDefined()

      Reflect.deleteProperty(JSON, 'rawJSON')
      Reflect.deleteProperty(JSON, 'isRawJSON')

      expect(valueObjToValue({ integerValue: '9007199254740993' })).toBe(9007199254740992)
      expect(parse('9007199254740993', 'number')).toBe(9007199254740992)
      expect(isRawNumber({ rawJSON: '1' })).toBe(false)
    })
  })
})

describe('parseJsonExact', () => {
  it('holds only integer literals beyond 2^53 as the original text, and the rest is the same as JSON.parse', () => {
    const text = '{"a":9007199254740993,"b":[1,-9223372036854775808,{"c":1e+21}],"d":"9007199254740993","e":1.5}'
    const value = parseJsonExact(text)

    expect(JSON.stringify(value)).toBe(text)
    expect(value.b[0]).toBe(1)
    expect(value.b[2].c).toBe(1e21)
    expect(value.d).toBe('9007199254740993')
  })
})

describe('five file formats: integers beyond 2^53 come out as the exact original text', () => {
  it('basic and advanced give the same value, since fixing only one place would export the same document with different values on the basic and advanced paths', () => {
    expect(JSON.stringify(BASIC_ROW)).toBe(JSON_LINE)
    expect(JSON.stringify(ADVANCED_ROW)).toBe(JSON_LINE)
  })

  it.each([
    ['basic', BASIC_ROW],
    ['advanced', ADVANCED_ROW],
  ])('%s: JSON, JSON Lines, JSON map', async (_plan, row) => {
    expect(await fileOf(row, 'jsonl')).toBe(`${JSON_LINE}\n`)
    expect(await fileOf(row, 'json')).toBe(
      [
        '[',
        '  {',
        '    "Document ID": "/c/big",',
        '    "big": 9007199254740993,',
        '    "max": 9223372036854775807,',
        '    "small": 42,',
        '    "map": {',
        '      "inner": -9007199254740993',
        '    },',
        '    "list": [',
        '      9007199254740995,',
        '      1.5',
        '    ]',
        '  }',
        ']',
      ].join('\n'),
    )

    const map = await fileOf(row, 'json-map')
    expect(JSON.stringify(parseJsonExact(map))).toBe(`{"/c/big":${JSON_LINE}}`)
  })

  it.each([
    ['basic', BASIC_ROW],
    ['advanced', ADVANCED_ROW],
  ])(
    '%s: CSV is the text of one cell without flattening, and goes into maps and arrays with it, without creating a `rawJSON` column',
    async (_plan, row) => {
      expect(await fileOf(row, 'csv')).toBe(
        `${BOM}"Document ID","big","max","small","map","list"\n` +
          '"/c/big","9007199254740993","9223372036854775807","42","{""inner"":-9007199254740993}","[9007199254740995,1.5]"',
      )
      expect(await fileOf(row, 'csv', true)).toBe(
        `${BOM}"Document ID","big","max","small","map.inner","list.0","list.1"\n` +
          '"/c/big","9007199254740993","9223372036854775807","42","-9007199254740993","9007199254740995","1.5"',
      )
    },
  )

  it.each([
    ['basic', BASIC_ROW],
    ['advanced', ADVANCED_ROW],
  ])('%s: YAML is a bare integer, which 1.1 and 1.2 parsers both read as an integer', async (_plan, row) => {
    const text = await fileOf(row, 'yaml')

    expect(text).toBe(
      [
        '- Document ID: "/c/big"',
        '  big: 9007199254740993',
        '  max: 9223372036854775807',
        '  small: 42',
        '  map:',
        '    inner: -9007199254740993',
        '  list:',
        '    - 9007199254740995',
        '    - 1.5',
        '',
      ].join('\n'),
    )

    for (const version of ['1.1', '1.2'] as const) {
      const [read] = YAML.parse(text, { version, intAsBigInt: true })

      expect(read.big).toBe(9007199254740993n)
      expect(read.max).toBe(9223372036854775807n)
      expect(read.map.inner).toBe(-9007199254740993n)
      expect(read.list[0]).toBe(9007199254740995n)
    }
  })

  it('Mongo: Int64 of relaxed Extended JSON is a bare number too, and as a key of the JSON map it is that text', async () => {
    const id: ValueObj = { integerValue: '9007199254740993' }
    const row = { _id: mongoValue(id, 'ejson'), n: mongoValue({ integerValue: '-9223372036854775808' }, 'ejson') }
    const chunks: string[] = []
    const writer = createEntityFileWriter(
      { write: async (chunk) => void chunks.push(chunk), close: async () => {}, abort: async () => {} },
      'json-map',
      { flatten: false, mapKey: '_id' },
    )

    await writer.writePage([row])
    await writer.finish()

    expect(JSON.stringify(parseJsonExact(chunks.join('')))).toBe(
      '{"9007199254740993":{"_id":9007199254740993,"n":-9223372036854775808}}',
    )
  })
})
