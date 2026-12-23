// `google-gax` for the script Worker (scripts/jsquery-build.mjs): the REST fallback plus the few names the Firestore client reads.
// The full module pulls @grpc/grpc-js; nothing here needs it while preferRest holds (onSnapshot would — worker.ts blocks it).
const fallback = require('GAX_DIR/fallback.js')
module.exports = {
  ...fallback,
  fallback,
  Status: require('GAX_DIR/status.js').Status,
  decodeAnyProtosInArray: require('GAX_DIR/util.js').decodeAnyProtosInArray,
  loggingUtils: require('google-logging-utils'),
  get grpc() {
    throw new Error('gRPC is not available in the browser worker (onSnapshot/listen needs it)')
  },
}
