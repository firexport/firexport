// What the SDK reads (`assert`, `ok`, `strictEqual`, `fail`) and what pasted scripts check with.
const deepEqual = require('./deep-equal.cjs')
class AssertionError extends Error {
  constructor({ message, actual, expected, operator }) {
    super(message)
    this.name = 'AssertionError'
    this.code = 'ERR_ASSERTION'
    Object.assign(this, { actual, expected, operator })
  }
}
function check(ok, message, operator, actual, expected) {
  if (ok) return
  if (message instanceof Error) throw message
  throw new AssertionError({ message: message || `Assertion failed: ${operator}`, actual, expected, operator })
}
const assert = (value, message) => check(value, message || 'Assertion failed', 'ok', value, true)
const plain = (value) => (typeof value === 'object' && value !== null ? 'the values' : String(value))
const compare = (operator, test, joint) => (a, b, message) => check(test(a, b), message || `${plain(a)} ${joint} ${plain(b)}`, operator, a, b)
/** Calls `block` and hands its error (or `undefined`) to `expected` — a class, a RegExp, a check function or an object of properties. */
function matches(error, expected) {
  if (expected === undefined) return true
  if (expected instanceof RegExp) return expected.test(String(error))
  if (typeof expected !== 'function') return Object.keys(expected).every((key) => deepEqual(error[key], expected[key]))
  return error instanceof expected || (!(expected.prototype instanceof Error) && expected !== Error && expected(error) === true)
}
function threw(error, expected, message) {
  if (!matches(error, expected)) throw error
  return message
}
module.exports = Object.assign(assert, {
  AssertionError,
  ok: assert,
  fail: (message) => check(false, message || 'Failed', 'fail'),
  equal: compare('==', (a, b) => a == b || (a !== a && b !== b), '!='),
  notEqual: compare('!=', (a, b) => a != b, '=='),
  strictEqual: compare('strictEqual', Object.is, '!=='),
  notStrictEqual: compare('notStrictEqual', (a, b) => !Object.is(a, b), '==='),
  deepEqual: compare('deepEqual', deepEqual, 'differ from'),
  deepStrictEqual: compare('deepStrictEqual', deepEqual, 'differ from'),
  notDeepEqual: compare('notDeepEqual', (a, b) => !deepEqual(a, b), 'equal'),
  notDeepStrictEqual: compare('notDeepStrictEqual', (a, b) => !deepEqual(a, b), 'equal'),
  match: (text, pattern, message) => check(pattern.test(text), message || `${text} does not match ${pattern}`, 'match', text, pattern),
  doesNotMatch: (text, pattern, message) => check(!pattern.test(text), message || `${text} matches ${pattern}`, 'doesNotMatch', text, pattern),
  ifError: (value) => { if (value !== null && value !== undefined) throw value },
  throws(block, expected, message) {
    try { block() } catch (error) { return void threw(error, expected, message) }
    check(false, message || 'Missing expected exception', 'throws')
  },
  async rejects(work, expected, message) {
    try { await (typeof work === 'function' ? work() : work) } catch (error) { return void threw(error, expected, message) }
    check(false, message || 'Missing expected rejection', 'rejects')
  },
})
assert.strict = assert
