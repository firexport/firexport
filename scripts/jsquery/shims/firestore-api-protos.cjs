// `@google-cloud/firestore-api/build/protos/protos` — the ≈0.9 MB static protobufjs module — replaced by reflection over protos.json,
// which the bundle already carries for gax's REST fallback (firestore_client.js loads it). The SDK reads this module only through
// `google.firestore.v1.Value.fromObject(…).toJSON()` (serializer.js `ObjectValue`, used by pipeline options) and the bundle builder's
// static types (bundle.js). Reflection types have the same `fromObject` / `toObject` / message `toJSON`; any path is looked up lazily.
const protobuf = require('protobufjs')
const root = protobuf.Root.fromJSON(require('FSAPI_DIR/../protos/protos.json'))

function namespace(path) {
  return new Proxy(
    {},
    {
      get(_, key) {
        if (typeof key !== 'string') return undefined
        const full = `${path}.${key}`
        const found = root.lookup(full)
        if (found instanceof protobuf.Type) return found
        if (found instanceof protobuf.Enum) return { ...found.values, ...found.valuesById }
        return namespace(full)
      },
    },
  )
}

module.exports = { google: namespace('google') }
