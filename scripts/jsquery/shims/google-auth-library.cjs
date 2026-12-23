// google-auth-library stub: the worker never looks for ADC, a service account or the metadata server.
// `GoogleAuth` hands out the proxy auth client (scripts/jsquery/worker.ts `ProxyAuth`, registered on `globalThis.__fxProxyAuth`):
// it adds no headers and sends every request to the background, which adds the user's OAuth token. This is what
// firebase-admin's `applicationDefault()` credential and a Firestore client built without `auth` end up using.
function proxyAuth() {
  const auth = globalThis.__fxProxyAuth
  if (!auth) throw new Error('proxy auth not registered')
  return auth
}
class GoogleAuth {
  constructor(options = {}) {
    this.options = options
    this.defaultScopes = undefined
    this.useJWTAccessWithScope = true
    this.defaultServicePath = undefined
  }
  async getClient() {
    return proxyAuth()
  }
  async getRequestHeaders() {
    return new Headers()
  }
  // gax's REST stub calls `auth.fetch` on whatever it was given — here the GoogleAuth itself.
  fetch(url, init) {
    return proxyAuth().fetch(url, init)
  }
  async getProjectId() {
    return proxyAuth().projectId
  }
  async getUniverseDomain() {
    return 'googleapis.com'
  }
  async getAccessToken() {
    throw new Error('no access token in the worker (the background adds it)')
  }
}
class Compute {}
class PassThroughClient {}
module.exports = { DEFAULT_UNIVERSE: 'googleapis.com', GoogleAuth, Compute, PassThroughClient }
