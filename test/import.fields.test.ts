import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  convertValue,
  inferFieldType,
  looseCsvValue,
  timestampOf,
} from '../entrypoints/app.content/firestore/import/fields'
import type { FieldType } from '../entrypoints/app.content/firestore/import/fields'
import { parseJsonExact } from '../entrypoints/app.content/firestore/value'

// **This is a regression test.** The value conversion of the import
// (entrypoints/app.content/firestore/import/fields.ts, 2026-10-12; only the path changed when it moved into the console
// dialog on 2026-10-12). Our export loses types (timestamp → text, geopoint → map, CSV → all text), so a type is
// suggested per field **only when every value has the same shape**, and the Value JSON of Firestore REST is made with
// the type the user chose. What this pins: (1) that the suggestions are conservative and do not change real strings,
// (2) that the three value formats of our export (iso, spreadsheet, unixMillis) and the two for references (name, path)
// are read back, and (3) that values Firestore does not accept (outside int64, an array inside an array, a date that
// does not exist) are rejected before sending.

const DB = { projectId: 'target-p', databaseId: '(default)' }

function convert(raw: unknown, type: Exclude<FieldType, 'skip'>, source: 'json' | 'csv' = 'json') {
  return convertValue(raw, type, source, DB)
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('inferFieldType: only when every value has the same shape', () => {
  it.each<[string, unknown[], 'json' | 'csv', FieldType]>([
    ['no values', [], 'json', 'auto'],
    ['only null', [null, null], 'json', 'auto'],
    ['boolean', [true, false, null], 'json', 'boolean'],
    ['integer', [1, 2, 3], 'json', 'integer'],
    ['integers and doubles: a 1.5 in the same field says it is a double', [1, 1.5], 'json', 'double'],
    ['ISO time', ['2026-08-24T04:16:09.123456Z', '2026-01-01T00:00:00Z'], 'json', 'timestamp'],
    ['spreadsheet time', ['2026-08-24 13:16:09'], 'json', 'timestamp'],
    ['ISO mixed with ordinary text is text', ['2026-08-24T04:16:09Z', 'later'], 'json', 'string'],
    ['document name', ['projects/p/databases/(default)/documents/users/u1'], 'json', 'reference'],
    ['does not guess a reference from text that looks like a path', ['users/u1'], 'json', 'string'],
    ['geopoint shape', [{ latitude: 37.5, longitude: 127 }], 'json', 'geopoint'],
    ['a map when there are more keys', [{ latitude: 1, longitude: 2, name: 'x' }], 'json', 'auto'],
    ['mixed values in JSON are auto', [1, 'a'], 'json', 'auto'],
    ['number in CSV', ['1', '20', 'null'], 'csv', 'integer'],
    ['double in CSV', ['1', '2.5'], 'csv', 'double'],
    ['postal code in CSV (leading 0): text when mixed', ['02134', '12345'], 'csv', 'string'],
    ['boolean in CSV', ['true', 'false'], 'csv', 'boolean'],
    ['map in CSV', ['{"a":1}', '{"b":2}'], 'csv', 'auto'],
    ['CSV geopoint', ['{"latitude":1,"longitude":2}'], 'csv', 'geopoint'],
    ['does not guess a time from text in CSV that has only digits', ['1724476569000'], 'csv', 'integer'],
  ])('%s', (_label, values, source, type) => {
    expect(inferFieldType(values, source)).toBe(type)
  })
})

describe('looseCsvValue: the cell rules of our CSV (cellText in firestore/csv.ts) backwards', () => {
  it.each<[string, unknown]>([
    ['null', null],
    ['true', true],
    ['false', false],
    ['12', 12],
    ['-1.5e3', -1500],
    ['007', '007'],
    ['+1', '+1'],
    ['1,5', '1,5'],
    ['[1,{"a":2}]', [1, { a: 2 }]],
    ['{broken', '{broken'],
    ['hello', 'hello'],
  ])('%s', (text, value) => {
    expect(looseCsvValue(text)).toEqual(value)
  })
})

describe('convertValue — auto', () => {
  it('the JSON types as they are: a safe integer is an integer, otherwise a double', () => {
    expect(convert('a', 'auto')).toEqual({ stringValue: 'a' })
    expect(convert(7, 'auto')).toEqual({ integerValue: '7' })
    expect(convert(-0, 'auto')).toEqual({ integerValue: '0' })
    expect(convert(1.5, 'auto')).toEqual({ doubleValue: 1.5 })
    expect(convert(1e20, 'auto')).toEqual({ doubleValue: 1e20 })
    expect(convert(true, 'auto')).toEqual({ booleanValue: true })
    expect(convert(null, 'auto')).toEqual({ nullValue: null })
  })

  it('the text of an integer above 2^53 is an integer within int64 and a double outside it', () => {
    const big = parseJsonExact('9007199254740993')
    const huge = parseJsonExact('9223372036854775808')

    if (typeof big === 'number') {
      return
    }

    expect(convert(big, 'auto')).toEqual({ integerValue: '9007199254740993' })
    expect(convert(huge, 'auto')).toEqual({ doubleValue: 2 ** 63 })
  })

  it('goes down into maps and arrays: an array with a map in between is fine, an array directly inside an array is not', () => {
    expect(convert({ a: [1, { b: [2] }] }, 'auto')).toEqual({
      mapValue: {
        fields: {
          a: {
            arrayValue: {
              values: [
                { integerValue: '1' },
                { mapValue: { fields: { b: { arrayValue: { values: [{ integerValue: '2' }] } } } } },
              ],
            },
          },
        },
      },
    })
    expect(convert([[1]], 'auto')).toEqual({ failure: 'nested_array' })
    expect(convert({ a: [[1]] }, 'auto')).toEqual({ failure: 'nested_array' })
  })

  it('a `__proto__` key in a map is a field', () => {
    const converted = convert(JSON.parse('{"__proto__": 1}'), 'auto') as { mapValue: { fields: object } }

    expect(Object.keys(converted.mapValue.fields)).toEqual(['__proto__'])
    expect(JSON.stringify(converted)).toBe('{"mapValue":{"fields":{"__proto__":{"integerValue":"1"}}}}')
  })

  it('reads a CSV cell the way JSON would be', () => {
    expect(convert('12', 'auto', 'csv')).toEqual({ integerValue: '12' })
    expect(convert('[1,2]', 'auto', 'csv')).toEqual({
      arrayValue: { values: [{ integerValue: '1' }, { integerValue: '2' }] },
    })
    expect(convert('null', 'auto', 'csv')).toEqual({ nullValue: null })
  })
})

describe('convertValue: the chosen type', () => {
  it('null is null under any type (our CSV writes null as `null`)', () => {
    expect(convert(null, 'timestamp')).toEqual({ nullValue: null })
    expect(convert('null', 'string', 'csv')).toEqual({ nullValue: null })
  })

  it('string: a CSV cell is its text unchanged, a number or a map in JSON is its text', () => {
    expect(convert('007', 'string', 'csv')).toEqual({ stringValue: '007' })
    expect(convert('[1]', 'string', 'csv')).toEqual({ stringValue: '[1]' })
    expect(convert(12, 'string')).toEqual({ stringValue: '12' })
    expect(convert({ a: 1 }, 'string')).toEqual({ stringValue: '{"a":1}' })
  })

  it('integer: only integers within int64', () => {
    expect(convert('007', 'integer', 'csv')).toEqual({ integerValue: '7' })
    expect(convert(' 12 ', 'integer')).toEqual({ integerValue: '12' })
    expect(convert('9223372036854775807', 'integer', 'csv')).toEqual({ integerValue: '9223372036854775807' })
    expect(convert('9223372036854775808', 'integer', 'csv')).toEqual({ failure: 'invalid' })
    expect(convert(1.5, 'integer')).toEqual({ failure: 'invalid' })
    expect(convert('abc', 'integer', 'csv')).toEqual({ failure: 'invalid' })
    expect(convert(true, 'integer')).toEqual({ failure: 'invalid' })
  })

  it('double: an integer becomes a double too, NaN and Infinity are the text of proto3 JSON', () => {
    expect(convert(2, 'double')).toEqual({ doubleValue: 2 })
    expect(convert('2.5', 'double', 'csv')).toEqual({ doubleValue: 2.5 })
    expect(convert('NaN', 'double', 'csv')).toEqual({ doubleValue: 'NaN' })
    expect(convert('-Infinity', 'double')).toEqual({ doubleValue: '-Infinity' })
    expect(convert('1e999', 'double', 'csv')).toEqual({ doubleValue: 'Infinity' })
    expect(convert('1,5', 'double', 'csv')).toEqual({ failure: 'invalid' })
  })

  it('boolean: a boolean and its text', () => {
    expect(convert('TRUE', 'boolean', 'csv')).toEqual({ booleanValue: true })
    expect(convert(false, 'boolean')).toEqual({ booleanValue: false })
    expect(convert('yes', 'boolean', 'csv')).toEqual({ failure: 'invalid' })
    expect(convert(1, 'boolean')).toEqual({ failure: 'invalid' })
  })

  it('reference: whether a name or a path, it points to the chosen database', () => {
    const name = 'projects/target-p/databases/(default)/documents/users/u1'

    expect(convert('projects/other/databases/db/documents/users/u1', 'reference')).toEqual({ referenceValue: name })
    expect(convert('users/u1', 'reference')).toEqual({ referenceValue: name })
    expect(convert('/users/u1', 'reference', 'csv')).toEqual({ referenceValue: name })
    expect(convert('users', 'reference')).toEqual({ failure: 'invalid' })
    expect(convert('users//u1', 'reference')).toEqual({ failure: 'invalid' })
    expect(convert(3, 'reference')).toEqual({ failure: 'invalid' })
  })

  it('geopoint: `{ latitude, longitude }` of our advanced export (in CSV, the cell with that JSON)', () => {
    expect(convert({ latitude: 37.5, longitude: 127 }, 'geopoint')).toEqual({
      geoPointValue: { latitude: 37.5, longitude: 127 },
    })
    expect(convert('{"latitude":0,"longitude":0}', 'geopoint', 'csv')).toEqual({
      geoPointValue: { latitude: 0, longitude: 0 },
    })
    expect(convert({ latitude: 91, longitude: 0 }, 'geopoint')).toEqual({ failure: 'invalid' })
    expect(convert({ latitude: 1 }, 'geopoint')).toEqual({ failure: 'invalid' })
  })

  it('bytes: only base64 (standard or URL-safe, with or without the trailing =)', () => {
    expect(convert('aGVsbG8=', 'bytes')).toEqual({ bytesValue: 'aGVsbG8=' })
    expect(convert('aGVsbG8', 'bytes')).toEqual({ bytesValue: 'aGVsbG8' })
    expect(convert('_-8', 'bytes')).toEqual({ bytesValue: '_-8' })
    expect(convert('not base64!', 'bytes')).toEqual({ failure: 'invalid' })
  })
})

describe('timestamp: reads back the three timestamp formats of our export', () => {
  it('iso: the fractional digits as they came, the time zone moved to UTC', () => {
    expect(timestampOf('2026-08-24T04:16:09.123456Z')).toBe('2026-08-24T04:16:09.123456Z')
    expect(timestampOf('2026-08-24T04:16:09Z')).toBe('2026-08-24T04:16:09Z')
    expect(timestampOf('2026-08-24t13:16:09.5+09:00')).toBe('2026-08-24T04:16:09.5Z')
    expect(timestampOf('0001-01-01T00:00:00Z')).toBe('0001-01-01T00:00:00Z')
  })

  it('spreadsheet: the time zone of this browser', () => {
    vi.stubEnv('TZ', 'Asia/Seoul')

    const local = new Date(2026, 7, 24, 13, 16, 9).toISOString()

    expect(timestampOf('2026-08-24 13:16:09')).toBe(local)
  })

  it('unixMillis: a number and integer text', () => {
    expect(timestampOf(1724476569000)).toBe('2024-08-24T05:16:09.000Z')
    expect(timestampOf('1724476569000')).toBe('2024-08-24T05:16:09.000Z')
    expect(convert('1724476569000', 'timestamp', 'csv')).toEqual({ timestampValue: '2024-08-24T05:16:09.000Z' })
  })

  it.each([
    ['month 13', '2026-13-01T00:00:00Z'],
    ['February 30', '2026-02-30T00:00:00Z'],
    ['hour 25', '2026-02-01T25:00:00Z'],
    ['time zone of 24 hours', '2026-02-01T00:00:00+24:00'],
    ['year 0000', '0000-12-31T00:00:00Z'],
    ['year 10000', '9999-12-31T23:00:00-01:00'],
    ['date only', '2026-08-24'],
    ['the text drawn by the console (basic)', '2026년 8월 24일 오후 1시 16분 9초 UTC+9'],
    ['milliseconds out of range', '253402300800000'],
  ])('does not read: %s', (_label, text) => {
    expect(timestampOf(text)).toBeNull()
  })
})
