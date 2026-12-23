// npm `util` (format, inspect, inherits, debuglog, promisify, deprecate) plus what it lacks.
const util = require('util/')
module.exports = {
  ...util,
  formatWithOptions: (_opts, ...args) => util.format(...args),
  isDeepStrictEqual: (a, b) => require('./deep-equal.cjs')(a, b),
  TextEncoder: globalThis.TextEncoder,
  TextDecoder: globalThis.TextDecoder,
}
