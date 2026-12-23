import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { mongoValue } from '../entrypoints/app.content/firestore/mongo'
import type { MongoValueMode } from '../entrypoints/app.content/firestore/mongo'
import { isRawNumber, parseJsonExact } from '../entrypoints/app.content/firestore/value'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// This is a regression test (2026-09-24, the MongoDB-compatible mode of Firestore Enterprise), not a characterization
// test: the shape written to the file was chosen to be **the same as MongoDB Compass** (JSON is relaxed Extended JSON,
// CSV is readable values; see the header comment of mongo.ts). This file asserts that decision.
//
// The input is not made up by hand, it is **real**. On 2026-09-24, one document (`fx_bson`) with one field per BSON
// type was inserted with the console's Mongo editor into `enter-mongo`, the MongoDB-compatible database of
// `firexport-test`, and the response body of the `documents:executePipeline` call the editor made for
// `db.fx_bson.find({})` was captured as is (Chrome 153, Korean console). The maps with a single reserved key
// (`__oid__`, `__int__`, `__decimal128__`, `__binary__`, `__regex__`, `__request_timestamp__`, `__min__`, `__max__`)
// all have the shape seen in that capture. The fixture is not run through the formatter.
//
// Only the describes after the one on the real document ('Binary with a subtype', 'limits of the reserved key check',
// 'non-finite doubleValue', 'Firestore types that Mongo does not have', 'unknown shapes') use synthetic input: they pin
// defenses against things never seen in the real console.
//
// There is no 'known bug' here. Until 2026-10-09 Int64 was one: it had the same int64 precision loss as the query
// builder and the Panel view. Beyond 2^53 it now keeps its original text, **with the same rule** as those two
// (`exactInteger`; see the header comments of value.ts and mongo.ts), and that is not to be changed on one path only.

type Fields = { [key: string]: ValueObj }

/**
 * The fields of the one document in the real response (an array of partial responses). If the shape is off, it breaks
 * right here.
 */
function loadBsonFields(): Fields {
  const url = new URL('./fixtures/execute-pipeline/mongo-fx-bson.response.json', import.meta.url)
  const chunks = JSON.parse(readFileSync(url, 'utf8')) as Array<{ results?: Array<{ fields?: Fields }> }>
  const fields = chunks[0]?.results?.[0]?.fields

  if (chunks.length !== 1 || chunks[0]?.results?.length !== 1 || fields === undefined) {
    throw new Error('mongo-fx-bson.response.json must have one partial response with one result')
  }

  return fields
}

function convertAll(fields: Fields, mode: MongoValueMode) {
  const converted: { [key: string]: unknown } = {}

  for (const [key, valueObj] of Object.entries(fields)) {
    converted[key] = mongoValue(valueObj, mode)
  }

  return converted
}

const FIELDS = loadBsonFields()

/**
 * [field, ejson, plain]: every field of the real fx_bson. If the fixture gains a field, the 'covers every field' test
 * below turns red.
 */
const MEASURED: Array<[field: string, ejson: unknown, plain: unknown]> = [
  // The document's _id (ObjectId). It arrives as the result field `__id__`; renaming it to `_id` is the job of
  // pipelineEntity.
  ['__id__', { $oid: '66f2a1b2c3d4e5f607182930' }, '66f2a1b2c3d4e5f607182930'],
  ['oid', { $oid: '66f2a1b2c3d4e5f607182931' }, '66f2a1b2c3d4e5f607182931'],
  // Int32: relaxed Extended JSON writes it as a bare number too.
  ['i32', 7, 7],
  // It is beyond 2^53, so the original text is kept (JSON.rawJSON); see the 'Int64' describe below. toEqual treats it
  // as equal to an object holding just that text.
  ['i64', { rawJSON: '9007199254740993' }, { rawJSON: '9007199254740993' }],
  ['dbl', 1.5, 1.5],
  // Decimal128 stays text. Turning it into a number would lose the reason for using Decimal128 (precision).
  ['dec', { $numberDecimal: '12.345' }, '12.345'],
  ['d', { $date: '2026-09-24T01:02:03.456Z' }, '2026-09-24T01:02:03.456Z'],
  // A Binary of subtype 00 arrives as a plain bytesValue.
  ['bin', { $binary: { base64: 'AAEC', subType: '00' } }, 'AAEC'],
  // The first byte of `__binary__` (04) is the subtype and the remaining 16 bytes are the UUID. CSV gets the text that
  // Compass and the console draw.
  ['uuid', { $binary: { base64: 'OyQRAeK7QlWMr0E2xWapYg==', subType: '04' } }, '3b241101-e2bb-4255-8caf-4136c566a962'],
  ['re', { $regularExpression: { pattern: 'ab+c', options: 'i' } }, '/ab+c/i'],
  ['ts', { $timestamp: { t: 1727139723, i: 5 } }, 'Timestamp(1727139723, 5)'],
  ['mn', { $minKey: 1 }, 'MinKey'],
  ['mx', { $maxKey: 1 }, 'MaxKey'],
  ['s', 'str', 'str'],
  ['b', true, true],
  ['nul', null, null],
  // An Int32 inside a map or an array is a reserved-key map too. Plain maps (`m`, `arr[2]`) stay plain maps and only
  // their contents are converted.
  ['m', { x: { y: 1 } }, { x: { y: 1 } }],
  ['arr', [1, 'a', { k: 2 }], [1, 'a', { k: 2 }]],
]

describe('mongoValue: one real fx_bson document (enter-mongo, 2026-09-24)', () => {
  it('the table covers every field of the fixture', () => {
    // The captured fields are oid, b, i64, __id__, s, m, mx, ts, mn, d, i32, bin, nul, dec, arr, re, uuid and dbl:
    // eighteen.
    expect(MEASURED.map(([field]) => field).sort()).toEqual(Object.keys(FIELDS).sort())
    expect(Object.keys(FIELDS)).toHaveLength(18)
  })

  it.each(MEASURED)('%s: ejson and plain', (field, ejson, plain) => {
    const valueObj = FIELDS[field] as ValueObj

    expect(mongoValue(valueObj, 'ejson')).toEqual(ejson)
    expect(mongoValue(valueObj, 'plain')).toEqual(plain)
  })

  it('ejson: the whole document has the shape of MongoDB Extended JSON (relaxed)', () => {
    expect(convertAll(FIELDS, 'ejson')).toEqual(Object.fromEntries(MEASURED.map(([field, ejson]) => [field, ejson])))
  })

  it('plain: the whole document is readable values for CSV', () => {
    expect(convertAll(FIELDS, 'plain')).toEqual(Object.fromEntries(MEASURED.map(([field, , plain]) => [field, plain])))
  })

  it('the ejson result loses no field when written to a JSON file', () => {
    // JSON.stringify drops fields that are undefined and turns NaN into null. If such a value were mixed in, the round
    // trip would not match. The text is read back with parseJsonExact: a plain JSON.parse would lose, on the reading
    // side, an Int64 that is written exactly in the file.
    const ejson = convertAll(FIELDS, 'ejson')
    const text = JSON.stringify(ejson)

    expect(parseJsonExact(text)).toEqual(ejson)
    expect(text).toContain('"i64":9007199254740993')
  })

  it('Decimal128 is text, not a number, in plain too', () => {
    expect(typeof mongoValue(FIELDS.dec as ValueObj, 'plain')).toBe('string')
  })

  it('Int32 is a JS number in both shapes, even deep inside maps and arrays', () => {
    for (const mode of ['ejson', 'plain'] as const) {
      expect(mongoValue(FIELDS.i32 as ValueObj, mode)).toBe(7)
      expect(mongoValue(FIELDS.m as ValueObj, mode)).toEqual({ x: { y: 1 } })
      expect(mongoValue(FIELDS.arr as ValueObj, mode)).toEqual([1, 'a', { k: 2 }])
    }
  })

  describe('Int64: beyond 2^53, the original text is written as a number literal', () => {
    // Before 2026-10-09, 'known bug: Int64 is read with parseInt and loses precision beyond 2^53' pinned
    // 9007199254740992 here. This is **the same decision** as in the query builder (valueObjToValue), the table path
    // (parse) and the Panel view (panelDoc): exactInteger in value.ts. An Int64 in relaxed Extended JSON is a bare
    // number; `{"$numberLong": "…"}` is the canonical shape and is not used, by design.
    it('real NumberLong("9007199254740993") → 9007199254740993 (both shapes)', () => {
      expect(FIELDS.i64).toEqual({ integerValue: '9007199254740993' })

      for (const mode of ['ejson', 'plain'] as const) {
        const value = mongoValue(FIELDS.i64 as ValueObj, mode)

        expect(isRawNumber(value)).toBe(true)
        expect(JSON.stringify(value)).toBe('9007199254740993')
      }
    })
  })
})

describe('mongoValue: Binary with a subtype', () => {
  // The only real one is UUID (04). Other subtypes are read by the same rule: strip the first byte, and the rest is the
  // data.
  it('a subtype other than UUID (80) carries the subtype in ejson, and plain is the base64 of the data', () => {
    // 0x80 0x01 0x02 0x03 → subtype 80, data 01 02 03 ('AQID').
    const valueObj: ValueObj = { mapValue: { fields: { __binary__: { bytesValue: 'gAECAw==' } } } }

    expect(mongoValue(valueObj, 'ejson')).toEqual({ $binary: { base64: 'AQID', subType: '80' } })
    expect(mongoValue(valueObj, 'plain')).toBe('AQID')
  })

  it('plain does not dress it up as UUID text when it is not 16 bytes, even with subtype 04', () => {
    // 0x04 0x01 0x02 0x03
    const valueObj: ValueObj = { mapValue: { fields: { __binary__: { bytesValue: 'BAECAw==' } } } }

    expect(mongoValue(valueObj, 'ejson')).toEqual({ $binary: { base64: 'AQID', subType: '04' } })
    expect(mongoValue(valueObj, 'plain')).toBe('AQID')
  })
})

describe('mongoValue: limits of the reserved key check', () => {
  // Converts to a BSON value **only when there is exactly one key and the shape inside matches too** (specialValue in
  // mongo.ts). A user can create a subdocument with a field named `__oid__`; such a map is left a plain map rather than
  // turned into an ObjectId on our own.
  it('is a plain map when there is another key next to __oid__; only the values inside are converted', () => {
    const valueObj: ValueObj = {
      mapValue: {
        fields: {
          __oid__: { stringValue: '66f2a1b2c3d4e5f607182930' },
          other: { mapValue: { fields: { __int__: { integerValue: '3' } } } },
        },
      },
    }

    for (const mode of ['ejson', 'plain'] as const) {
      expect(mongoValue(valueObj, mode)).toEqual({ __oid__: '66f2a1b2c3d4e5f607182930', other: 3 })
    }
  })

  // [reserved key, an inner shape that is not the expected one, the value read as a plain map]
  it.each<[string, ValueObj, unknown]>([
    ['__oid__', { integerValue: '5' }, { __oid__: 5 }],
    ['__int__', { stringValue: '7' }, { __int__: '7' }],
    ['__decimal128__', { doubleValue: 1.5 }, { __decimal128__: 1.5 }],
    ['__binary__', { stringValue: 'AAEC' }, { __binary__: 'AAEC' }],
    ['__min__', { booleanValue: true }, { __min__: true }],
    ['__max__', { integerValue: '1' }, { __max__: 1 }],
  ])('leaves a plain map when the shape inside %s is wrong', (key, inner, expected) => {
    const valueObj: ValueObj = { mapValue: { fields: { [key]: inner } } }

    expect(mongoValue(valueObj, 'ejson')).toEqual(expected)
    expect(mongoValue(valueObj, 'plain')).toEqual(expected)
  })

  it('__regex__ without a pattern is a plain map', () => {
    const valueObj: ValueObj = {
      mapValue: { fields: { __regex__: { mapValue: { fields: { options: { stringValue: 'i' } } } } } },
    }

    expect(mongoValue(valueObj, 'ejson')).toEqual({ __regex__: { options: 'i' } })
  })

  it('__regex__ without options gets an empty string', () => {
    const valueObj: ValueObj = {
      mapValue: { fields: { __regex__: { mapValue: { fields: { pattern: { stringValue: 'ab+c' } } } } } },
    }

    expect(mongoValue(valueObj, 'ejson')).toEqual({ $regularExpression: { pattern: 'ab+c', options: '' } })
    expect(mongoValue(valueObj, 'plain')).toBe('/ab+c/')
  })

  it('__request_timestamp__ without an increment is a plain map', () => {
    const valueObj: ValueObj = {
      mapValue: {
        fields: { __request_timestamp__: { mapValue: { fields: { seconds: { integerValue: '1727139723' } } } } },
      },
    }

    expect(mongoValue(valueObj, 'ejson')).toEqual({ __request_timestamp__: { seconds: 1727139723 } })
  })

  it('a map with a single double-underscore key that is not reserved is a plain map', () => {
    const valueObj: ValueObj = { mapValue: { fields: { __foo__: { stringValue: 'x' } } } }

    expect(mongoValue(valueObj, 'ejson')).toEqual({ __foo__: 'x' })
  })

  it('an empty map and an empty array are an empty map and an empty array', () => {
    // When they are empty, proto3 JSON does not send fields or values at all (see the header comment of ValueObj in
    // value.ts).
    for (const mode of ['ejson', 'plain'] as const) {
      expect(mongoValue({ mapValue: {} }, mode)).toEqual({})
      expect(mongoValue({ arrayValue: {} }, mode)).toEqual([])
    }
  })
})

describe('mongoValue: non-finite doubleValue', () => {
  // proto3 JSON carries NaN and Infinity **as strings**. JSON.stringify turns the number NaN into null, so ejson keeps
  // the exact Extended JSON shape. Never seen in the real console (see the INFO in mongo.ts).
  it.each(['NaN', 'Infinity', '-Infinity'])('%s → {$numberDouble} / text', (text) => {
    const valueObj = { doubleValue: text } as unknown as ValueObj

    expect(mongoValue(valueObj, 'ejson')).toEqual({ $numberDouble: text })
    expect(mongoValue(valueObj, 'plain')).toBe(text)
  })

  it('a finite doubleValue stays a number in both shapes (0 included)', () => {
    expect(mongoValue({ doubleValue: 0 }, 'ejson')).toBe(0)
    expect(mongoValue({ doubleValue: -2.5 }, 'plain')).toBe(-2.5)
  })
})

describe('mongoValue: Firestore types that Mongo does not have', () => {
  // If the console sends one, it keeps its Firestore shape (see the INFO in mongo.ts). Never seen in the real console.
  it('referenceValue is text, and geoPointValue is a map with missing coordinates filled with 0', () => {
    const reference = 'projects/p/databases/enter-mongo/documents/c/d'

    expect(mongoValue({ referenceValue: reference }, 'ejson')).toBe(reference)
    expect(mongoValue({ geoPointValue: { longitude: 127 } }, 'plain')).toEqual({ latitude: 0, longitude: 127 })
  })
})

describe('mongoValue: unknown shapes', () => {
  // It throws. The caller (convertField in pipelineEntity) catches it per field and leaves only that field in its wire
  // shape.
  it('throws for an empty object and an unknown key', () => {
    expect(() => mongoValue({} as ValueObj, 'ejson')).toThrow(/unknown valueObj/)
    expect(() => mongoValue({ fooValue: 1 } as unknown as ValueObj, 'plain')).toThrow(/unknown valueObj/)
  })

  it('throws for an unknown shape inside an array or a map too, instead of returning half a value', () => {
    const inArray = { arrayValue: { values: [{ stringValue: 'a' }, { fooValue: 1 }] } } as unknown as ValueObj
    const inMap = { mapValue: { fields: { a: { stringValue: 'a' }, b: { fooValue: 1 } } } } as unknown as ValueObj

    expect(() => mongoValue(inArray, 'ejson')).toThrow(/unknown valueObj/)
    expect(() => mongoValue(inMap, 'plain')).toThrow(/unknown valueObj/)
  })
})
