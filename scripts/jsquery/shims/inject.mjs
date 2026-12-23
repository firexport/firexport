// esbuild `inject` (must be ESM): free Node globals in the bundled packages resolve here.
import { Buffer } from 'buffer'
import processShim from './process.cjs'
const setImmediate = (fn, ...args) => setTimeout(fn, 0, ...args)
const clearImmediate = (id) => clearTimeout(id)
export { Buffer, processShim as process, setImmediate, clearImmediate }
