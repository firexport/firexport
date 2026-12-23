import { describe, expect, it } from 'vitest'

import {
  MISSING_VALUE,
  formatListTimestamp,
  formatListValue,
} from '../entrypoints/app.content/firestore/listFields/format'

// The text of a field value in a row of the Panel view list (2026-12-10, listFields/format.ts). **It must be the same
// text the console draws in that row when a filter is set.** The expected values are the text that comes out when the
// same value is given to the function in the console bundle (`THk`) that draws the values of a list with a filter or
// sort (REST). The last group is text drawn by the real console.

const fmt = (value: Parameters<typeof formatListValue>[0]) => formatListValue(value, 'en-US')

describe('formatListValue', () => {
  it('strings keep their quotes; numbers, booleans and null are the text of JS', () => {
    expect(fmt({ stringValue: 'Kim' })).toBe('"Kim"')
    expect(fmt({ stringValue: '' })).toBe('""')
    expect(fmt({ integerValue: '42' })).toBe('42')
    expect(fmt({ integerValue: '-7' })).toBe('-7')
    expect(fmt({ doubleValue: 1.5 })).toBe('1.5')
    expect(fmt({ doubleValue: 1 })).toBe('1')
    expect(fmt({ booleanValue: false })).toBe('false')
    expect(fmt({ nullValue: null })).toBe('null')
  })

  it('doubles that proto3 JSON sends as strings (NaN, Infinity) also give the same text as the console', () => {
    expect(fmt({ doubleValue: 'NaN' as unknown as number })).toBe('NaN')
    expect(fmt({ doubleValue: '-Infinity' as unknown as number })).toBe('-Infinity')
  })

  it('integers are the wire text as is: the last digits do not change even over 2^53 (as in the console)', () => {
    expect(fmt({ integerValue: '9007199254740993' })).toBe('9007199254740993')
  })

  it('a geopoint is degrees and direction, and a missing coordinate is 0', () => {
    expect(fmt({ geoPointValue: { latitude: 37.5, longitude: 127 } })).toBe('[37.5° N, 127° E]')
    expect(fmt({ geoPointValue: { latitude: -33.9, longitude: -70.6 } })).toBe('[33.9° S, 70.6° W]')
    expect(fmt({ geoPointValue: { longitude: 127 } })).toBe('[0° N, 127° E]')
  })

  it('a reference is the full name as is', () => {
    expect(fmt({ referenceValue: 'projects/p/databases/(default)/documents/users/u1' })).toBe(
      'projects/p/databases/(default)/documents/users/u1',
    )
  })

  it('bytes are base64 without cutting; CSS cuts the end of the row', () => {
    expect(fmt({ bytesValue: 'AAEC' })).toBe('AAEC')
    expect(fmt({ bytesValue: 'A'.repeat(30) })).toBe('A'.repeat(30))
  })

  it('cuts the joined contents of arrays and maps at 25 characters', () => {
    expect(fmt({ arrayValue: { values: [{ integerValue: '1' }, { stringValue: 'a' }] } })).toBe('[1, "a"]')
    expect(fmt({ arrayValue: {} })).toBe('[]')
    expect(
      fmt({
        arrayValue: { values: ['alpha', 'bravo', 'charlie', 'delta'].map((stringValue) => ({ stringValue })) },
      }),
    ).toBe('["alpha", "bravo", "charli...]')
    expect(fmt({ mapValue: { fields: { city: { stringValue: 'Seoul' }, zip: { integerValue: '4' } } } })).toBe(
      '{city: "Seoul", zip: 4}',
    )
    expect(fmt({ mapValue: { fields: {} } })).toBe('{}')
    expect(
      fmt({ mapValue: { fields: { city: { stringValue: 'Seoul' }, street: { stringValue: 'Sejong-daero 110' } } } }),
    ).toBe('{city: "Seoul", street: "S...}')
  })

  it('map keys are in character order, not the order received, so the row does not keep changing with the order the server sends in each response', () => {
    expect(fmt({ mapValue: { fields: { b: { integerValue: '2' }, a: { stringValue: 'x' } } } })).toBe('{a: "x", b: 2}')
    expect(fmt({ mapValue: { fields: { b: { integerValue: '2' }, B: { integerValue: '1' } } } })).toBe('{B: 1, b: 2}')
  })

  it('nested arrays and maps are each cut at 25 characters too', () => {
    const inner = { arrayValue: { values: [{ stringValue: 'x'.repeat(30) }] } }

    expect(fmt({ arrayValue: { values: [inner] } })).toBe(`[["${'x'.repeat(23)}...]`)
  })

  it('an empty map is empty text: on the wire it has no fields, and the console does not draw it as a map', () => {
    expect(fmt({ mapValue: {} })).toBe('')
    expect(fmt({ arrayValue: { values: [{ mapValue: {} }, { integerValue: '1' }] } })).toBe('[, 1]')
  })

  it('a vector is vector<N>', () => {
    expect(
      fmt({
        mapValue: {
          fields: {
            __type__: { stringValue: '__vector__' },
            value: { arrayValue: { values: [{ doubleValue: 1 }, { doubleValue: 2 }, { doubleValue: 3 }] } },
          },
        },
      }),
    ).toBe('vector<3>')
  })

  it('a missing or unknown shape is empty text, without throwing', () => {
    expect(fmt(undefined)).toBe('')
    expect(fmt({} as never)).toBe('')
  })

  it('a timestamp is a long date and time, with the time zone in the form UTC±', () => {
    const text = fmt({ timestampValue: '2026-08-24T04:16:09.123456Z' })

    // INFO: Recent ICU puts a narrow space (U+202F) between the time and AM/PM; `\s` accepts that too.
    expect(text).toMatch(/^August 2[45], 2026 at \d{1,2}:\d{2}:\d{2}\s[AP]M UTC([+-]\d{1,2}(:\d{2})?)?$/)
    expect(text).not.toContain('GMT')
  })

  it('draws a timestamp in the language of the console', () => {
    expect(formatListTimestamp('2026-08-24T04:16:09Z', 'ko')).toMatch(
      /^2026년 8월 2[45]일 (오전|오후) \d{1,2}시 \d{1,2}분 9초 UTC/,
    )
  })

  it('a timestamp that cannot be read is the text received, as is', () => {
    expect(formatListTimestamp('not-a-time', 'en-US')).toBe('not-a-time')
  })

  it('the mark for a missing field is a dash without quotes, so it cannot be confused with a string value (which has quotes)', () => {
    expect(MISSING_VALUE).toBe('—')
    expect(fmt({ stringValue: '—' })).not.toBe(MISSING_VALUE)
  })
})

// Measured 2026-12-10, Korean console, `fx_types` of `(default)` in `firexport-test` (one document per value shape,
// field `v`). It is the text of the rows drawn by the console's sort (`v` ascending). All 22 documents matched this
// function; two maps differed only in key order, and that order changed from load to load (which is why we use
// character order; the two below are written in that order). The wire values are exactly what Listen fetched for the
// same documents.
describe('text drawn by the console', () => {
  it.each([
    [
      { referenceValue: 'projects/firexport-test/databases/(default)/documents/fx_basic/b1' },
      'projects/firexport-test/databases/(default)/documents/fx_basic/b1',
    ],
    [{ mapValue: {} }, ''],
    [{ arrayValue: {} }, '[]'],
    [{ bytesValue: 'ZmlyZXhwb3J0' }, 'ZmlyZXhwb3J0'],
    [{ geoPointValue: { latitude: 37.5665, longitude: 126.978 } }, '[37.5665° N, 126.978° E]'],
    [
      {
        arrayValue: {
          values: [
            {
              mapValue: {
                fields: {
                  k: { stringValue: 'nested' },
                  n: { arrayValue: { values: [{ integerValue: '1' }, { integerValue: '2' }] } },
                },
              },
            },
          ],
        },
      },
      '[{k: "nested", n: [1, 2]}]',
    ],
    [{ mapValue: { fields: { b: { integerValue: '2' }, a: { stringValue: 'x' } } } }, '{a: "x", b: 2}'],
    [
      {
        mapValue: {
          fields: { a: { mapValue: { fields: { b: { mapValue: { fields: { c: { stringValue: 'deep' } } } } } } } },
        },
      },
      '{a: {b: {c: "deep"}}}',
    ],
    [{ integerValue: '9007199254740993' }, '9007199254740993'],
    [{ doubleValue: 0 }, '0'],
  ] as const)('%j → %s', (value, text) => {
    expect(fmt(value as Parameters<typeof formatListValue>[0])).toBe(text)
  })
})
