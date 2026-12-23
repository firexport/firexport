import { describe, expect, it } from 'vitest'
import { detect, parse } from '../entrypoints/app.content/firestore/util'
import { isRawNumber } from '../entrypoints/app.content/firestore/value'

// This is a characterization test. It pins the current behavior. See the header comment of util.csv.test.ts.

describe('detect', () => {
  const cases: Array<[string, string]> = [
    // The string check comes before the number check.
    ['"123"', 'string'],
    ['"abc"', 'string'],
    ['null', 'null'],
    ['true', 'boolean'],
    ['false', 'boolean'],
    ['0', 'number'],
    ['-1.5', 'number'],
    ['/users/abc', 'ref'],
    ['{a: 1}', 'map'],
    ['[1, 2]', 'array'],
    ['[37° N, 127° E]', 'geolocation'],
    ['January 1, 2024 at 12:00:00 AM UTC+9', 'timestamp'],
    ['hello', 'unknown'],
  ]

  it.each(cases)('detect(%j) === %j', (text, expected) => {
    expect(detect(text)).toBe(expected)
  })

  // regression: an empty cell becomes '' and not 0. Because of `Number('') === 0`, detect used to return 'number', so a
  // field missing from the document went into the file as a field with the value 0, and in the advanced merge every row
  // was counted as partial. The console draws a real empty string field as `""`, so it is not affected here.
  describe('empty cells (regression)', () => {
    const empties: Array<[string, string]> = [
      ['', 'empty'],
      ['   ', 'empty'],
      ['\t\n', 'empty'],
    ]

    it.each(empties)('detect(%j) === %j', (text, expected) => {
      expect(detect(text)).toBe(expected)
    })

    it('an empty string cell of two quotes is still string, told apart from an empty cell', () => {
      expect(detect('""')).toBe('string')
      expect(parse('""', 'string')).toBe('')
    })
  })

  describe('known bug: Number() is lenient, so values that are not numbers are detected as number too', () => {
    const numberish: Array<[string, string]> = [
      ['007', 'number'], // the leading zeros are lost
      ['0x1f', 'number'], // read as hexadecimal
      ['1e3', 'number'],
      ['Infinity', 'number'],
      ['-Infinity', 'number'],
      ['9007199254740993', 'number'], // exceeds Number.MAX_SAFE_INTEGER
    ]

    it.each(numberish)('detect(%j) === %j', (text, expected) => {
      expect(detect(text)).toBe(expected)
    })
  })

  describe('edges of the geolocation regular expression', () => {
    it('known bug: the character class [S,N] allows a comma too, so values that are not coordinates pass', () => {
      expect(detect('[37° ,, 127° ,]')).toBe('geolocation')
    })

    it('known bug: because of \\d+, coordinates with decimals are detected as array, not geolocation', () => {
      expect(detect('[37.5° N, 127.0° E]')).toBe('array')
    })

    it('known bug: negative coordinates are detected as array too', () => {
      expect(detect('[-37° S, -127° W]')).toBe('array')
    })
  })
})

describe('parse', () => {
  it('string strips the surrounding quotes', () => {
    expect(parse('"abc"', 'string')).toBe('abc')
  })

  it('null / boolean', () => {
    expect(parse('null', 'null')).toBe(null)
    expect(parse('true', 'boolean')).toBe(true)
    expect(parse('false', 'boolean')).toBe(false)
  })

  it('ref / geolocation / timestamp / unknown keep the original text', () => {
    expect(parse('/users/abc', 'ref')).toBe('/users/abc')
    expect(parse('[37° N, 127° E]', 'geolocation')).toBe('[37° N, 127° E]')
    expect(parse('2024-01-01 UTC', 'timestamp')).toBe('2024-01-01 UTC')
    expect(parse('hello', 'unknown')).toBe('hello')
  })

  it('map / array fix unquoted keys and are parsed as JSON', () => {
    expect(parse('{a: 1, b: "x"}', 'map')).toEqual({ a: 1, b: 'x' })
    expect(parse('{a: {b: 2}}', 'map')).toEqual({ a: { b: 2 } })
    expect(parse('{}', 'map')).toEqual({})
    expect(parse('[1, 2]', 'array')).toEqual([1, 2])
    expect(parse('["a", "b"]', 'array')).toEqual(['a', 'b'])
    expect(parse('[]', 'array')).toEqual([])
  })

  it('throws on an unknown type', () => {
    expect(() => parse('x', 'bogus')).toThrow('unknown type: bogus')
  })

  it("parse(_, 'empty') is an empty string (regression)", () => {
    expect(parse('', 'empty')).toBe('')
    expect(parse('   ', 'empty')).toBe('')
  })

  describe('known bug: parsing numbers loses the original text', () => {
    // detect no longer gives 'number' for an empty string, so scrapTable never reaches this path. Calling parse
    // directly with 'number' still gives 0.
    it('an empty string becomes 0', () => {
      expect(parse('', 'number')).toBe(0)
    })

    it("'007' becomes 7", () => {
      // Before 2026-09-10 the Document ID cell went through here too, so the cache key became '/c/7' and the ID in the
      // file was 7 as well. Now scrapTable does not pass the Document ID to parse (the regression in
      // util.scrapTable.test.ts). Field cells still go through, but the console draws string fields in quotes, so a
      // bare '007' never arrives.
      expect(parse('007', 'number')).toBe(7)
    })
  })

  // Before 2026-10-09, a case of the known bug above, 'values beyond the safe integer range are rounded', recorded
  // 9007199254740992. This is a regression test.
  describe('integers beyond 2^53 keep their original text (regression)', () => {
    it.each(['9007199254740993', '-9007199254740993', '9223372036854775807'])('number cell %s', (text) => {
      const value = parse(text, 'number')

      expect(isRawNumber(value)).toBe(true)
      expect(JSON.stringify(value)).toBe(text)
    })

    it('the same for large integers inside map and array cells: before 2026-10-09 the last digits were lost here too', () => {
      expect(JSON.stringify(parse('{big: 9007199254740993, small: 1}', 'map'))).toBe(
        '{"big":9007199254740993,"small":1}',
      )
      expect(JSON.stringify(parse('[9223372036854775807, 1.5]', 'array'))).toBe('[9223372036854775807,1.5]')
    })

    it('basic cannot tell int64 from double: a double drawn in the shape of an integer is held as text too, but the file is the same as before', () => {
      // The console draws the double 1e20 as `100000000000000000000`. Even held as text, it is the same text as
      // JSON.stringify(1e20).
      const value = parse('100000000000000000000', 'number')

      expect(JSON.stringify(value)).toBe(JSON.stringify(1e20))
      // Exponent notation and decimals are not integer literals, so they are numbers as before.
      expect(parse('1e+21', 'number')).toBe(1e21)
      expect(parse('3.14159', 'number')).toBe(Number('3.14159'))
    })

    it('safe integers are JS numbers as before', () => {
      expect(parse('9007199254740991', 'number')).toBe(9007199254740991)
      expect(parse('42', 'number')).toBe(42)
      expect(parse('{n: 42}', 'map')).toEqual({ n: 42 })
    })
  })

  describe('known bug: the regular expression that fixes map/array keys also touches the inside of strings', () => {
    it('parsing breaks when a value contains the pattern "key: "', () => {
      expect(() => parse('{note: "time: 5"}', 'map')).toThrow()
    })

    it('for keys with characters not in \\w the fix goes wrong and parsing breaks', () => {
      expect(() => parse('{my-key: 1}', 'map')).toThrow()
    })
  })
})
