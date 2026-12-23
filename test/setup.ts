import { afterEach, beforeEach, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

beforeEach(() => {
  fakeBrowser.reset()
})

// The export helpers in firestore/util.ts call URL.createObjectURL, which neither the node
// environment nor jsdom implements. Patch the two METHODS only — never spread URL itself,
// because { ...URL } is a plain object and `new URL(...)` would stop being constructible.
const realCreateObjectURL = URL.createObjectURL
const realRevokeObjectURL = URL.revokeObjectURL

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  URL.createObjectURL = realCreateObjectURL
  URL.revokeObjectURL = realRevokeObjectURL
})

// Node 22 (.nvmrc) has no Web Locks (they came in 24). The browsers the extension runs in do have them, so this
// stand-in queues requests for the same name.
if (!globalThis.navigator?.locks) {
  const tails = new Map<string, Promise<unknown>>()

  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request<T>(name: string, task: () => Promise<T> | T): Promise<T> {
        const run = (tails.get(name) ?? Promise.resolve()).then(() => task())
        tails.set(
          name,
          run.catch(() => undefined),
        )
        return run
      },
    },
  })
}
