import { describe, expect, it } from 'vitest'
import { isRawNumber, valueObjToValue } from '../entrypoints/app.content/firestore/value'

// This is a characterization test. It covers the central pure function that converts the Firestore network values
// intercepted on the advanced plan into the values to export. See the header comment of util.csv.test.ts.

describe('valueObjToValue', () => {
  it('carries scalar types over unchanged', () => {
    expect(valueObjToValue({ stringValue: 'abc' })).toBe('abc')
    expect(valueObjToValue({ doubleValue: 1.5 })).toBe(1.5)
    expect(valueObjToValue({ timestampValue: '2024-01-01T00:00:00Z' })).toBe('2024-01-01T00:00:00Z')
    expect(valueObjToValue({ referenceValue: 'projects/p/databases/(default)/documents/c/1' })).toBe(
      'projects/p/databases/(default)/documents/c/1',
    )
  })

  it('leaves bytesValue as the original base64', () => {
    expect(valueObjToValue({ bytesValue: 'aGVsbG8=' })).toBe('aGVsbG8=')
  })

  it('turns integerValue into a number, although it arrives as a string', () => {
    expect(valueObjToValue({ integerValue: '42' })).toBe(42)
  })

  describe('falsy values do not disappear', () => {
    // Every branch tests with !== undefined, so false / null / 0 / '' are safe.
    //
    // **For that test to mean anything, the wire has to send the key in the first place.** It does: the values below
    // are all proto3 JSON oneof members, so they are sent even when they are the default. Confirmed by measurement
    // (t14_int_zero / t26_bool_false / t02_string_empty / t27_null in the real Listen capture of 2026-08-24, and
    // doubleValue: 0 / bytesValue: '' read from firexport-test over REST on 2026-09-16). What is omitted is not the
    // oneof member but only **the fields of the nested message inside it**, and 'the wire omits a coordinate that is 0,
    // so it is filled in' below covers that.
    it('booleanValue: false', () => {
      expect(valueObjToValue({ booleanValue: false })).toBe(false)
    })

    it('nullValue: null', () => {
      expect(valueObjToValue({ nullValue: null })).toBe(null)
    })

    it('doubleValue: 0', () => {
      expect(valueObjToValue({ doubleValue: 0 })).toBe(0)
    })

    it('stringValue: an empty string', () => {
      expect(valueObjToValue({ stringValue: '' })).toBe('')
    })
  })

  it('geoPointValue becomes an object with two coordinates', () => {
    expect(valueObjToValue({ geoPointValue: { latitude: 37.5, longitude: 127 } })).toEqual({
      latitude: 37.5,
      longitude: 127,
    })
  })

  describe('the wire omits a coordinate that is 0, so it is filled in', () => {
    // **This is a regression test, not a characterization test.** Before 2026-09-16, geoPointValue was returned as it
    // was, so the origin went out to the file as `{}` (measured in the first advanced export). The input shapes below
    // are measured, not imagined: three points were seeded into firexport-test, and reading them over REST returned
    // exactly these three.
    it('neither key is there when both are 0', () => {
      expect(valueObjToValue({ geoPointValue: {} })).toEqual({ latitude: 0, longitude: 0 })
    })

    it('only the latitude key is missing when only the latitude is 0: a point on the equator', () => {
      expect(valueObjToValue({ geoPointValue: { longitude: 127 } })).toEqual({ latitude: 0, longitude: 127 })
    })

    it('only the longitude key is missing when only the longitude is 0: a point on the prime meridian', () => {
      expect(valueObjToValue({ geoPointValue: { latitude: 37.5 } })).toEqual({ latitude: 37.5, longitude: 0 })
    })

    it('a filled-in 0 and a coordinate that really is 0 are the same value', () => {
      // This merge cannot be undone. The wire does not distinguish the two, so it cannot be done here either.
      expect(valueObjToValue({ geoPointValue: {} })).toEqual(
        valueObjToValue({ geoPointValue: { latitude: 0, longitude: 0 } }),
      )
    })
  })

  it('missing values / fields become an empty array and an empty object', () => {
    expect(valueObjToValue({ arrayValue: {} })).toEqual([])
    expect(valueObjToValue({ mapValue: {} })).toEqual({})
  })

  it('recurses down map > array > map > geoPoint', () => {
    const value = valueObjToValue({
      mapValue: {
        fields: {
          places: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      name: { stringValue: 'seoul' },
                      at: { geoPointValue: { latitude: 37.5, longitude: 127 } },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    })

    expect(value).toEqual({
      places: [{ name: 'seoul', at: { latitude: 37.5, longitude: 127 } }],
    })
  })

  it('throws for an unknown shape', () => {
    // The function itself throws. But saveFirestoreData catches it per document and skips only that document, so the
    // whole batch does not die even if Firestore adds a new value type. See 'the rest survive when one document throws'
    // in test/saveData.emptyFields.test.ts.
    expect(() => valueObjToValue({})).toThrow(/unknown valueObj/)
  })

  // Before 2026-10-09, 'known bug: reads int64 as a double and loses precision' pinned 9007199254740992 here. This is a
  // regression test.
  describe('int64: the original text, unchanged, beyond 2^53 (regression)', () => {
    it.each([
      '9007199254740993',
      '-9007199254740993',
      '9223372036854775807',
      '-9223372036854775808',
      '9007199254740992',
    ])('%s', (text) => {
      // Firestore's integerValue is an int64, so it arrives as a string. That text is held with JSON.rawJSON, and
      // JSON.stringify writes it as it is.
      const value = valueObjToValue({ integerValue: text })

      expect(isRawNumber(value)).toBe(true)
      expect(JSON.stringify(value)).toBe(text)
    })

    it('a safe integer is a JS number as before, up to the limit 2^53 − 1', () => {
      expect(valueObjToValue({ integerValue: '9007199254740991' })).toBe(9007199254740991)
      expect(valueObjToValue({ integerValue: '-9007199254740991' })).toBe(-9007199254740991)
      expect(valueObjToValue({ integerValue: '0' })).toBe(0)
    })

    it('the same goes for an int64 inside a map or an array', () => {
      const value = valueObjToValue({
        mapValue: {
          fields: {
            big: { integerValue: '9007199254740993' },
            list: { arrayValue: { values: [{ integerValue: '-9223372036854775808' }, { integerValue: '1' }] } },
          },
        },
      })

      expect(JSON.stringify(value)).toBe('{"big":9007199254740993,"list":[-9223372036854775808,1]}')
    })
  })

  describe('known bug: the leniency of parseInt', () => {
    it('parseInt silently cuts off and reads a string that does not end as a number', () => {
      // Radix 10 is given explicitly, so a value like '0x1f' is not read as hexadecimal. But a value with garbage after
      // it, such as '12abc', still becomes 12.
      expect(valueObjToValue({ integerValue: '0012' })).toBe(12)
      expect(valueObjToValue({ integerValue: '12abc' })).toBe(12)
    })
  })
})
