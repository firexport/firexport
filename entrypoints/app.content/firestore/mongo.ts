import { exactInteger } from './value'
import type { ValueObj } from './value'

// Values of a database in MongoDB-compatible mode (2026-09-24).
//
// The console receives a Mongo database as Firestore Value JSON too. Types that exist only in BSON arrive as **a map
// with a single reserved key**. Measured by inserting one field per type (`fx_bson`) with the console's Mongo editor
// into `enter-mongo` of `firexport-test` and reading it back:
//
//   ObjectId('66f2…')          → {"mapValue":{"fields":{"__oid__":{"stringValue":"66f2…"}}}}
//   NumberInt(7) / int literal → {"mapValue":{"fields":{"__int__":{"integerValue":"7"}}}}
//   NumberLong("9007…993")     → {"integerValue":"9007…993"}             (Int64 is a plain Firestore integer)
//   1.5                        → {"doubleValue":1.5}
//   NumberDecimal("12.345")    → {"mapValue":{"fields":{"__decimal128__":{"stringValue":"12.345"}}}}
//   ISODate("…456Z")           → {"timestampValue":"2026-09-24T01:02:03.456Z"}
//   BinData(0, "AAEC")         → {"bytesValue":"AAEC"}
//   UUID("3b24…a962")          → {"mapValue":{"fields":{"__binary__":{"bytesValue":"BDskEQ…"}}}}  (the first byte is subtype 04)
//   /ab+c/i                    → {"mapValue":{"fields":{"__regex__":{"mapValue":{"fields":{"pattern":…,"options":…}}}}}}
//   Timestamp(1727139723, 5)   → {"mapValue":{"fields":{"__request_timestamp__":{"mapValue":{"fields":{"seconds":…,"increment":…}}}}}}
//   MinKey() / MaxKey()        → {"mapValue":{"fields":{"__min__":{"nullValue":null}}}} / "__max__"
//
// The document's `_id` arrives as the result field `__id__` (for an ObjectId, the `__oid__` map above). The console
// table draws that column as `__id`.
//
// The shape of the file was chosen to be **the same as MongoDB Compass** (decided 2026-09-24). JSON is MongoDB Extended
// JSON (relaxed): it can be put back with mongoimport and loses no types. CSV is readable values: an ObjectId is hex, a
// Date is an ISO string.
//
// **Int64 is a number in both shapes.** Beyond 2^53, the original text is written as it is, as a number literal
// (2026-10-09, `exactInteger` in value.ts, the same decision as in the query builder and the Panel view). An Int64 in
// relaxed Extended JSON is a bare number; `{"$numberLong": "…"}` is the canonical shape and is not used, by design.

export type MongoValueMode = 'ejson' | 'plain'

/**
 * Turns one Value JSON of a Mongo database into the value written to the file. Throws for an unknown shape (the caller
 * catches it per field).
 */
export function mongoValue(valueObj: ValueObj, mode: MongoValueMode): unknown {
  if (valueObj.stringValue !== undefined) {
    return valueObj.stringValue
  } else if (valueObj.integerValue !== undefined) {
    return exactInteger(valueObj.integerValue, parseInt(valueObj.integerValue, 10))
  } else if (valueObj.doubleValue !== undefined) {
    // INFO: proto3 JSON carries NaN and Infinity as strings. JSON.stringify turns the number NaN into null, so the
    // exact Extended JSON shape is kept. The documentation says that the BSON side normalizes this value when storing
    // it; this has never been seen in the real console.
    const double = valueObj.doubleValue as unknown

    if (typeof double === 'string') {
      return mode === 'ejson' ? { $numberDouble: double } : double
    }

    return double
  } else if (valueObj.booleanValue !== undefined) {
    return valueObj.booleanValue
  } else if (valueObj.nullValue !== undefined) {
    return null
  } else if (valueObj.timestampValue !== undefined) {
    return mode === 'ejson' ? { $date: valueObj.timestampValue } : valueObj.timestampValue
  } else if (valueObj.bytesValue !== undefined) {
    return binaryValue(valueObj.bytesValue, '00', mode)
  } else if (valueObj.arrayValue !== undefined) {
    return (valueObj.arrayValue.values ?? []).map((item) => mongoValue(item, mode))
  } else if (valueObj.mapValue !== undefined) {
    const fields = valueObj.mapValue.fields ?? {}
    const special = specialValue(fields, mode)

    if (special !== NOT_SPECIAL) {
      return special
    }

    const map: { [key: string]: unknown } = {}

    for (const [key, item] of Object.entries(fields)) {
      map[key] = mongoValue(item, mode)
    }

    return map
  } else if (valueObj.referenceValue !== undefined) {
    // INFO: A type Mongo does not have. If the console sends one, it keeps its Firestore shape (the same goes for
    // geoPoint below).
    return valueObj.referenceValue
  } else if (valueObj.geoPointValue !== undefined) {
    const { latitude, longitude } = valueObj.geoPointValue
    return { latitude: latitude ?? 0, longitude: longitude ?? 0 }
  } else {
    throw new Error(`unknown valueObj: ${JSON.stringify(valueObj)}`)
  }
}

const NOT_SPECIAL = Symbol('not special')

/**
 * For a map with a single reserved key, its BSON value. Otherwise NOT_SPECIAL: it is a plain map.
 *
 * Converts **only when there is exactly one key and the shape inside matches too.** A user can create a subdocument
 * with a field named `__oid__` (Mongo does not prevent it; this is an inference). It is better to leave such a map a
 * plain map than to turn its value into an ObjectId on our own.
 */
function specialValue(fields: { [key: string]: ValueObj }, mode: MongoValueMode): unknown {
  const keys = Object.keys(fields)

  if (keys.length !== 1) {
    return NOT_SPECIAL
  }

  const [key] = keys as [string]
  const inner = fields[key] as ValueObj

  switch (key) {
    case '__oid__': {
      if (inner.stringValue === undefined) {
        return NOT_SPECIAL
      }

      return mode === 'ejson' ? { $oid: inner.stringValue } : inner.stringValue
    }

    case '__int__': {
      if (inner.integerValue === undefined) {
        return NOT_SPECIAL
      }

      // INFO: It is an Int32, so it is exact as a number. Relaxed Extended JSON writes Int32 as a bare number too.
      return Number(inner.integerValue)
    }

    case '__decimal128__': {
      if (inner.stringValue === undefined) {
        return NOT_SPECIAL
      }

      // INFO: Stays text. Turning it into a number would lose, in the file, the reason for using Decimal128
      // (precision).
      return mode === 'ejson' ? { $numberDecimal: inner.stringValue } : inner.stringValue
    }

    case '__binary__': {
      if (inner.bytesValue === undefined) {
        return NOT_SPECIAL
      }

      return subtypedBinaryValue(inner.bytesValue, mode)
    }

    case '__regex__': {
      const regex = inner.mapValue?.fields
      const pattern = regex?.pattern?.stringValue
      const options = regex?.options?.stringValue ?? ''

      if (pattern === undefined) {
        return NOT_SPECIAL
      }

      return mode === 'ejson' ? { $regularExpression: { pattern, options } } : `/${pattern}/${options}`
    }

    case '__request_timestamp__': {
      const timestamp = inner.mapValue?.fields
      const seconds = timestamp?.seconds?.integerValue
      const increment = timestamp?.increment?.integerValue

      if (seconds === undefined || increment === undefined) {
        return NOT_SPECIAL
      }

      const t = Number(seconds)
      const i = Number(increment)

      return mode === 'ejson' ? { $timestamp: { t, i } } : `Timestamp(${t}, ${i})`
    }

    case '__min__': {
      return inner.nullValue === undefined ? NOT_SPECIAL : mode === 'ejson' ? { $minKey: 1 } : 'MinKey'
    }

    case '__max__': {
      return inner.nullValue === undefined ? NOT_SPECIAL : mode === 'ejson' ? { $maxKey: 1 } : 'MaxKey'
    }

    default: {
      return NOT_SPECIAL
    }
  }
}

/** A Binary of subtype 00 (it arrives as a plain `bytesValue`). */
function binaryValue(base64: string, subType: string, mode: MongoValueMode): unknown {
  return mode === 'ejson' ? { $binary: { base64, subType } } : base64
}

/**
 * `__binary__`: the first byte is the subtype and the rest is the data (measured: a UUID is `04` + 16 bytes). A UUID
 * (subtype 04, 16 bytes) is written to CSV in the form `3b241101-e2bb-4255-8caf-4136c566a962`, the text that Compass
 * and the console draw.
 */
function subtypedBinaryValue(base64: string, mode: MongoValueMode): unknown {
  let bytes: Uint8Array

  try {
    bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
  } catch {
    return base64
  }

  const [subTypeByte] = bytes

  if (subTypeByte === undefined) {
    return base64
  }

  const data = bytes.subarray(1)
  const subType = subTypeByte.toString(16).padStart(2, '0')

  if (mode === 'ejson') {
    return { $binary: { base64: toBase64(data), subType } }
  }

  if (subTypeByte === 4 && data.length === 16) {
    const hex = Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('')

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  return toBase64(data)
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary)
}
