// `assert.deepStrictEqual` and `util.isDeepStrictEqual` for pasted scripts. Firestore values (Timestamp, GeoPoint, references …) know how to
// compare themselves.
module.exports = function deepEqual(a, b, seen = new Map()) {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  if (typeof a.isEqual === 'function') return a.isEqual(b)
  if (a instanceof Date) return Object.is(a.getTime(), b.getTime())
  if (a instanceof RegExp) return String(a) === String(b)
  if (seen.get(a) === b) return true
  seen.set(a, b)
  if (a instanceof Map || a instanceof Set) return a.size === b.size && deepEqual([...a], [...b], seen)
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key], seen))
}
