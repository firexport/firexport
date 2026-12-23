// A browser `process`: no `versions` (gapic then sends `gl-web/…` instead of `gl-node/…`), empty env so
// FIRESTORE_EMULATOR_HOST / FIRESTORE_PREFER_REST / GOOGLE_CLOUD_UNIVERSE_DOMAIN are unset.
const nextTick = (fn, ...args) => queueMicrotask(() => fn(...args))
module.exports = {
  env: {},
  argv: [],
  pid: 0,
  platform: 'browser',
  browser: true,
  version: '',
  nextTick,
  cwd: () => '/',
  emitWarning: (w) => console.warn(String(w)),
  on() {},
  once() {},
  off() {},
  removeListener() {},
  listeners: () => [],
  emit() {},
  hrtime: Object.assign((prev) => {
    const t = performance.now()
    const s = Math.floor(t / 1000)
    const ns = Math.floor((t % 1000) * 1e6)
    if (!prev) return [s, ns]
    let ds = s - prev[0], dn = ns - prev[1]
    if (dn < 0) { ds -= 1; dn += 1e9 }
    return [ds, dn]
  }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
}
