/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// This is a characterization test. It pins the wiring of the fetch/XHR monkey patch in
// entrypoints/interceptor/index.ts. The script runs in the context of the host page (Firebase Console) and replaces
// window.fetch and XMLHttpRequest.prototype, but until now tests covered only the pure functions (isFirestoreReq,
// readResponseText) and not the patch wiring itself. What is pinned here is closer to "does not break someone else's
// page" than to "catches Firestore well": passthrough, idempotence, and isolation of exceptions inside the wrapper.
// Only the describe "the loadend listener body's own try" is a regression test.
//
// Hygiene: the patch reassigns window.fetch and mutates XMLHttpRequest.prototype in place. A prototype mutation is not
// undone by restoring the global reference, so every test that calls main() must first replace the real globals with
// disposable fakes (a fetch mock + the FakeXhr class). The originals are captured in beforeEach and restored in
// afterEach, so that the patch does not leak into other test files.

const FIRESTORE_URL = 'https://firestore.clients6.google.com/google.firestore.v1.Firestore/Listen/channel'
const CHUNK = '15\n[[1,["noop"]]]'

let realFetch: typeof window.fetch
let RealXMLHttpRequest: typeof XMLHttpRequest
let post: ReturnType<typeof spyPostMessage>

function spyPostMessage() {
  return vi.spyOn(window, 'postMessage').mockImplementation(() => {})
}

beforeEach(() => {
  realFetch = window.fetch
  RealXMLHttpRequest = globalThis.XMLHttpRequest
  post = spyPostMessage()
})

afterEach(() => {
  window.fetch = realFetch
  globalThis.XMLHttpRequest = RealXMLHttpRequest
})

// A single-use XHR class made anew for each test. main() mutates the prototype of this class, and the class is thrown
// away as a whole after the test, so the real XMLHttpRequest is not touched. The prototype methods before the mutation
// (vi.fn) are kept in originals, so that the patch's delegation to the originals can be checked.
function makeFakeXhr() {
  class FakeXhr {
    response: unknown = null
    responseText = ''
    responseType: XMLHttpRequestResponseType = ''
    status = 0
    statusText = ''
    loadendListeners: Array<() => void> = []

    fireLoadend() {
      for (const listener of this.loadendListeners) {
        listener()
      }
    }
  }

  const proto = FakeXhr.prototype as any
  proto.open = vi.fn()
  proto.setRequestHeader = vi.fn()
  proto.send = vi.fn()
  proto.addEventListener = function (this: FakeXhr, type: string, listener: () => void) {
    if (type === 'loadend') {
      this.loadendListeners.push(listener)
    }
  }

  const originals = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send }

  return { FakeXhr, originals }
}

function installFakes(fetchImpl: (...args: any[]) => Promise<Response> = async () => new Response(CHUNK)) {
  const fetchMock = vi.fn(fetchImpl)
  window.fetch = fetchMock as unknown as typeof window.fetch

  const { FakeXhr, originals } = makeFakeXhr()
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest

  return { fetchMock, FakeXhr, originals }
}

// defineUnlistedScript is evaluated at the top level of the module, so a new instance is taken every time.
async function loadScript() {
  vi.resetModules()

  return (await import('../entrypoints/interceptor/index')).default
}

async function loadPatched(fetchImpl?: (...args: any[]) => Promise<Response>) {
  const fakes = installFakes(fetchImpl)
  const script = await loadScript()

  script.main()

  return { ...fakes, main: () => script.main() }
}

// firestoreFetchInterceptor contains an await, so postMessage comes asynchronously. Negative assertions ("nothing is
// sent") cannot use waitFor, so this waits one macrotask tick.
async function flushAsync() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** Joins the bodies of the chunk messages. The end signal message has no body and is filtered out. */
function postedText() {
  return post.mock.calls
    .map(([data]) => (data as any).firestoreChunkedText)
    .filter((text) => typeof text === 'string')
    .join('')
}

describe('script definition', () => {
  it('the default export has the shape { main }, and importing alone patches nothing', async () => {
    const { fetchMock, FakeXhr, originals } = installFakes()

    const script = await loadScript()

    expect(typeof script.main).toBe('function')
    // There are no side effects at import time. The patch happens only when main() is called.
    expect(window.fetch).toBe(fetchMock)
    expect((window.fetch as any).isModifiedByFirexport).toBeUndefined()
    expect((FakeXhr.prototype as any).open).toBe(originals.open)

    script.main()

    expect(window.fetch).not.toBe(fetchMock)
    expect((window.fetch as any).isModifiedByFirexport).toBe(true)
    expect((FakeXhr.prototype as any).isModifiedByFirexport).toBe(true)
    expect((FakeXhr.prototype as any).open).not.toBe(originals.open)
  })
})

describe('modifyFetch', () => {
  it('passthrough: the caller gets the original Response object as is and can read the body', async () => {
    const response = new Response(CHUNK, { status: 200 })
    await loadPatched(async () => response)

    const result = await window.fetch(FIRESTORE_URL)

    // The interceptor reads a clone, so the caller's stream stays unconsumed.
    expect(result).toBe(response)
    await expect(result.text()).resolves.toBe(CHUNK)
  })

  it.each([
    ['string', () => `${FIRESTORE_URL}?VER=8&RID=rpc`],
    ['a URL instance', () => new URL(FIRESTORE_URL)],
    ['a Request instance', () => new Request(FIRESTORE_URL, { headers: { 'x-trace': 't1' } })],
  ])(
    'the chunks of a firestore response go out by postMessage also when the resource is %s',
    async (_label, makeResource) => {
      await loadPatched()

      await window.fetch(makeResource() as any)

      // The check goes by URL.pathname, so it passes even with a query string (the string case covers this too).
      await vi.waitFor(() => expect(post).toHaveBeenCalled())
      expect(postedText()).toBe(CHUNK)
      expect(post).toHaveBeenCalledWith(
        { firestoreStreamId: expect.any(String), firestoreChunkedText: CHUNK, firestoreStreamDatabase: null },
        '*',
      )
    },
  )

  it('a Request is passed to originFetch as the original instance with its headers preserved', async () => {
    const { fetchMock } = await loadPatched()
    const request = new Request(FIRESTORE_URL, { headers: { 'x-trace': 't1' } })

    await window.fetch(request)

    // What the wrapper reads is a clone, and the original Request is passed on untouched.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [passedResource, passedOption] = fetchMock.mock.calls.at(0) ?? []
    expect(passedResource).toBe(request)
    expect(passedOption).toBeUndefined()
    expect(request.headers.get('x-trace')).toBe('t1')
    expect(request.bodyUsed).toBe(false)
  })

  it('a Request with a relative path resolves to the page origin, falls outside the firestore check and passes through as is', async () => {
    const response = new Response(CHUNK, { status: 200 })
    const { fetchMock } = await loadPatched(async () => response)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    // The Request constructor normalizes it to an absolute URL based on location, so new URL(resource.url) in the
    // wrapper does not throw.
    const request = new Request('/google.firestore.v1.Firestore/Listen/channel')
    expect(request.url).toBe(`${location.origin}/google.firestore.v1.Firestore/Listen/channel`)

    const result = await window.fetch(request)

    expect(result).toBe(response)
    expect(fetchMock.mock.calls.at(0)?.[0]).toBe(request)

    await flushAsync()
    // Nothing was sent because the host is not firestore, not because something threw (0 logs).
    expect(log).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('a URL that is not firestore passes through as is without postMessage', async () => {
    const response = new Response('not firestore', { status: 200 })
    await loadPatched(async () => response)

    const result = await window.fetch('https://example.com/api/data')

    expect(result).toBe(response)
    await flushAsync()
    expect(post).not.toHaveBeenCalled()
  })

  it('idempotence: fetch is wrapped only once even when main() is called twice', async () => {
    const { main } = await loadPatched()

    const wrappedOnce = window.fetch
    expect((wrappedOnce as any).isModifiedByFirexport).toBe(true)

    main()

    // The second patch sees the isModifiedByFirexport mark and does nothing.
    expect(window.fetch).toBe(wrappedOnce)
  })

  it('fetch itself resolves normally even when a strange resource (a plain object) makes the wrapper throw inside', async () => {
    const response = new Response('still fine', { status: 200 })
    const { fetchMock } = await loadPatched(async () => response)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    // It matches none of the string / URL / Request branches, so the wrapper throws 'unknown resource type' inside, but
    // the try of the IIFE catches it, leaves it only in console.log, and returns the response as is.
    const weird = { not: 'a resource' }
    const result = await window.fetch(weird as any)

    expect(result).toBe(response)
    expect(fetchMock.mock.calls.at(0)?.[0]).toBe(weird)
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls.at(0)?.[0])).toMatch(/unknown resource type/)
    await flushAsync()
    expect(post).not.toHaveBeenCalled()
  })
})

describe('modifyXhr', () => {
  it('open/setRequestHeader/send are delegated to the original methods with their arguments preserved', async () => {
    const { FakeXhr, originals } = await loadPatched()

    const xhr: any = new FakeXhr()
    xhr.open('GET', FIRESTORE_URL)
    xhr.setRequestHeader('x-trace', 't1')
    xhr.send()

    // The async parameter of open is passed down filled with the patch's default, true.
    expect(originals.open).toHaveBeenCalledTimes(1)
    expect(originals.open).toHaveBeenCalledWith('GET', FIRESTORE_URL, true, undefined, undefined)
    expect(originals.setRequestHeader).toHaveBeenCalledTimes(1)
    expect(originals.setRequestHeader).toHaveBeenCalledWith('x-trace', 't1')
    expect(originals.send).toHaveBeenCalledTimes(1)
    expect(originals.send).toHaveBeenCalledWith(undefined)
  })

  it("on loadend with status 200 + responseType '' the responseText is sent by postMessage", async () => {
    const { FakeXhr } = await loadPatched()

    const xhr: any = new FakeXhr()
    xhr.open('GET', FIRESTORE_URL)
    xhr.send()

    xhr.status = 200
    xhr.statusText = 'OK'
    xhr.responseText = CHUNK
    xhr.fireLoadend()

    // One chunk + one end signal.
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenNthCalledWith(
      1,
      { firestoreStreamId: expect.any(String), firestoreChunkedText: CHUNK, firestoreStreamDatabase: null },
      '*',
    )
    expect(post).toHaveBeenNthCalledWith(2, { firestoreStreamId: expect.any(String), firestoreStreamEnd: true }, '*')
  })

  it.each([[0], [404], [500]])('sends no postMessage when the status is %i', async (status) => {
    const { FakeXhr } = await loadPatched()

    const xhr: any = new FakeXhr()
    xhr.open('GET', FIRESTORE_URL)
    xhr.send()

    xhr.status = status
    xhr.responseText = CHUNK
    xhr.fireLoadend()

    await flushAsync()
    expect(post).not.toHaveBeenCalled()
  })

  it('sends no postMessage for an XHR that is not firestore, even when loadend comes', async () => {
    const { FakeXhr } = await loadPatched()

    const xhr: any = new FakeXhr()
    xhr.open('GET', 'https://play.google.com/log?format=json')
    xhr.send()

    xhr.status = 200
    xhr.responseText = 'not firestore'
    xhr.fireLoadend()

    await flushAsync()
    expect(post).not.toHaveBeenCalled()
  })

  it('idempotence: patching again after the isModifiedByFirexport mark changes nothing', async () => {
    const { FakeXhr, main } = await loadPatched()
    const proto = FakeXhr.prototype as any

    expect(proto.isModifiedByFirexport).toBe(true)
    const patched = { open: proto.open, setRequestHeader: proto.setRequestHeader, send: proto.send }

    main()

    expect(proto.open).toBe(patched.open)
    expect(proto.setRequestHeader).toBe(patched.setRequestHeader)
    expect(proto.send).toBe(patched.send)
  })

  // This is a regression test. It asserts the correct behavior and is not a characterization.
  //
  // The body of the loadend listener runs not inside the outer try at the time of send but much later, outside it. In
  // the past, accessing responseText on an XHR that is not ours and whose responseType is json/blob/arraybuffer threw
  // InvalidStateError and caused an error in the host page. Now two layers prevent it: its own try and the responseType
  // guard of readResponseText.
  describe("the loadend listener body's own try", () => {
    it("an XHR whose responseText access throws (responseType 'json') causes no page error", async () => {
      const { FakeXhr } = await loadPatched()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})

      const xhr: any = new FakeXhr()
      xhr.open('GET', FIRESTORE_URL)
      xhr.send()

      xhr.status = 200
      xhr.statusText = 'OK'
      xhr.responseType = 'json'
      xhr.response = { some: 'json' }

      // Makes the access to responseText itself throw, like the real XMLHttpRequest, and counts the accesses.
      let responseTextReads = 0
      Object.defineProperty(xhr, 'responseText', {
        configurable: true,
        get(): string {
          responseTextReads += 1
          throw new DOMException(
            "Failed to read the 'responseText' property from 'XMLHttpRequest'",
            'InvalidStateError',
          )
        },
      })

      expect(() => xhr.fireLoadend()).not.toThrow()

      // As confirmed empirically, of the two layers the one that actually prevents it is the responseType guard of
      // readResponseText. The getter is accessed 0 times, so no exception ever reaches the listener's try, and the try
      // remains only as a safety net for other exceptions the guard cannot see (for example, in the steps before the
      // interceptor is called).
      expect(responseTextReads).toBe(0)
      expect(log).not.toHaveBeenCalled()

      // characterization: the guard returns an empty string, so on this path, which passes the firestore check and the
      // status, a postMessage with firestoreChunkedText: '' still goes out. (saveFirestoreData on the receiving side
      // drops empty chunks in the guard at its start.)
      expect(post).toHaveBeenCalledTimes(2)
      expect(post).toHaveBeenNthCalledWith(
        1,
        { firestoreStreamId: expect.any(String), firestoreChunkedText: '', firestoreStreamDatabase: null },
        '*',
      )
    })
  })
})
