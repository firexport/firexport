// Firestore's autoId reads `randomBytes(40)`; gax reads `randomUUID`; pasted scripts read both. All from `getRandomValues`: Chrome hides
// `crypto.randomUUID` and `crypto.subtle` in the script Worker (opaque origin, not a secure context).
const { Buffer } = require('buffer')
// `getRandomValues` fills at most 65,536 bytes at a time.
function randomFillSync(bytes) {
  for (let at = 0; at < bytes.length; at += 65536) globalThis.crypto.getRandomValues(bytes.subarray(at, at + 65536))
  return bytes
}
const randomBytes = (n) => Buffer.from(randomFillSync(new Uint8Array(n)))
function randomUUID() {
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}
// 48 bits over any range a script asks for: the modulo bias is far below what can be seen.
function randomInt(min, max) {
  if (max === undefined) [min, max] = [0, min]
  return min + (randomBytes(6).readUIntBE(0, 6) % (max - min))
}
module.exports = { randomBytes, randomFillSync, randomInt, randomUUID, webcrypto: globalThis.crypto }
