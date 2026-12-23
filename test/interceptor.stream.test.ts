/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { firestoreFetchInterceptor, firestoreXhrInterceptor } from '../entrypoints/interceptor/firestore.interceptor'
import type { FetchReq, XhrReq, XhrRes } from '../entrypoints/interceptor/type.interceptor'

// This is a characterization test. It pins the input path of the advanced export. firestoreFetchInterceptor reads the
// Listen/channel response stream chunk by chunk and sends { firestoreStreamId, firestoreChunkedText,
// firestoreStreamDatabase } with window.postMessage(..., '*'), and when the stream ends it sends { firestoreStreamId,
// firestoreStreamEnd: true } once more. saveFirestoreData of the content script receives them and fills the cache. That
// every response has a different id is the contract: the receiving side uses the id to keep a separate buffer per
// stream (2026-09-08).
// `firestoreStreamDatabase` was added on 2026-09-26 (`database` of the URL, for the read meter). The requests here do
// not have that parameter, so it is null. The rule for including it is pinned by interceptor.readMeter.test.ts.
// The check function isFirestoreReq itself is pinned by interceptor.firestore.test.ts, and the rule for reading an
// XHR's responseText (readResponseText) by interceptor.xhr.test.ts.

const HOST = 'firestore.clients6.google.com'
const PATH = '/google.firestore.v1.Firestore/Listen/channel'

const encoder = new TextEncoder()

function fetchReq(over: Partial<FetchReq> = {}): FetchReq {
  return { host: HOST, path: PATH, search: '', method: 'GET', headers: {}, body: null, ...over }
}

function xhrReq(over: Partial<XhrReq> = {}): XhrReq {
  return { host: HOST, path: PATH, search: '', method: 'GET', headers: {}, body: null, ...over }
}

function xhrRes(over: Partial<XhrRes> = {}): XhrRes {
  return { response: 'body', responseText: 'body', responseType: '', status: 200, statusText: 'OK', ...over }
}

function streamOf(...chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      controller.close()
    },
  })
}

// The interceptor looks only at ok and body of the Response. To avoid relying on how happy-dom's Response constructor
// wraps a stream body, a stub with just those two fields is cast and used. This is also what makes it possible to see
// with a spy whether body's getReader is called.
function fetchRes(over: { ok?: boolean; body?: ReadableStream<Uint8Array> | null }): Response {
  return { ok: true, ...over } as unknown as Response
}

function posted() {
  return vi.mocked(window.postMessage).mock.calls
}

/** Only the bodies of the chunk messages. The end signal message has no body and is filtered out. */
function postedTexts() {
  return posted()
    .map(([data]) => (data as { firestoreChunkedText?: unknown }).firestoreChunkedText)
    .filter((text): text is string => typeof text === 'string')
}

function streamIdOf(index: number) {
  return (posted()[index]?.[0] as { firestoreStreamId?: unknown } | undefined)?.firestoreStreamId
}

beforeEach(() => {
  vi.spyOn(window, 'postMessage').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('firestoreFetchInterceptor', () => {
  it('one postMessage per chunk and one end signal at the end, pinning the payload keys and targetOrigin *', async () => {
    await firestoreFetchInterceptor(
      fetchReq(),
      fetchRes({ body: streamOf(encoder.encode('first'), encoder.encode('second')) }),
    )

    expect(posted()).toEqual([
      [{ firestoreStreamId: expect.any(String), firestoreChunkedText: 'first', firestoreStreamDatabase: null }, '*'],
      [{ firestoreStreamId: expect.any(String), firestoreChunkedText: 'second', firestoreStreamDatabase: null }, '*'],
      [{ firestoreStreamId: expect.any(String), firestoreStreamEnd: true }, '*'],
    ])

    // All messages of one response have the same id.
    expect(streamIdOf(0)).toBeTruthy()
    expect(streamIdOf(1)).toBe(streamIdOf(0))
    expect(streamIdOf(2)).toBe(streamIdOf(0))
  })

  it('every response has a different stream id', async () => {
    await firestoreFetchInterceptor(fetchReq(), fetchRes({ body: streamOf(encoder.encode('a')) }))
    await firestoreFetchInterceptor(fetchReq(), fetchRes({ body: streamOf(encoder.encode('b')) }))

    // [a, end, b, end]
    expect(posted()).toHaveLength(4)
    expect(streamIdOf(0)).toBe(streamIdOf(1))
    expect(streamIdOf(2)).toBe(streamIdOf(3))
    expect(streamIdOf(2)).not.toBe(streamIdOf(0))
  })

  it('a multibyte character on a chunk boundary is missing from the first chunk and completed in the next', async () => {
    // '김' (U+AE40) is 3 bytes in UTF-8 (EA B9 80). When cut after the first 2 bytes, TextDecoder (stream: true) holds
    // the incomplete bytes and outputs the character once the next chunk completes it. saveFirestoreData joins the
    // chunks to make frames, so this also pins that the joined result equals the original.
    const bytes = encoder.encode('ab김cd')

    await firestoreFetchInterceptor(fetchReq(), fetchRes({ body: streamOf(bytes.slice(0, 4), bytes.slice(4)) }))

    const texts = postedTexts()

    expect(texts).toEqual(['ab', '김cd'])
    expect(texts.join('')).toBe('ab김cd')
  })

  it('known bug: when the stream ends with done in the middle of a multibyte character, the incomplete bytes are silently dropped', async () => {
    // The stream ends with done after only the first 2 bytes of '김' (EA B9 80) have come. TextDecoder (stream: true)
    // holds those 2 bytes and waits for the next chunk, but the read loop exits on done without a flushing decode()
    // call, so the incomplete bytes are carried in no postMessage, not even as U+FFFD.
    //
    // In practice this has next to no effect. If a real stream was cut off in the middle of a character, its tail is an
    // incomplete frame anyway, so even if a flush had let U+FFFD through, the frame parser of saveFirestoreData on the
    // receiving side could not use it.
    const bytes = encoder.encode('ab김')

    await firestoreFetchInterceptor(fetchReq(), fetchRes({ body: streamOf(bytes.slice(0, 4)) }))

    expect(postedTexts()).toEqual(['ab'])
  })

  it('neither reads the body nor calls postMessage when res.ok is false', async () => {
    const body = streamOf(encoder.encode('x'))
    const getReader = vi.spyOn(body, 'getReader')

    await firestoreFetchInterceptor(fetchReq(), fetchRes({ ok: false, body }))

    expect(getReader).not.toHaveBeenCalled()
    expect(posted()).toEqual([])
  })

  it('does nothing when body is null', async () => {
    await firestoreFetchInterceptor(fetchReq(), fetchRes({ body: null }))

    expect(posted()).toEqual([])
  })

  it('does not read the body when isFirestoreReq is false, without even calling getReader', async () => {
    const body = streamOf(encoder.encode('x'))
    const getReader = vi.spyOn(body, 'getReader')

    await firestoreFetchInterceptor(fetchReq({ host: 'firestore.googleapis.com' }), fetchRes({ body }))

    expect(getReader).not.toHaveBeenCalled()
    expect(posted()).toEqual([])
  })

  it('when the stream throws midway it is caught and only logged with console.log, the postMessage of earlier chunks has already gone out, and the end signal goes out too', async () => {
    const boom = new Error('boom')
    let pulls = 0
    // The first pull is a normal chunk, the second pull is an error. Calling error after enqueue in start drops the
    // queue by the spec and the first chunk disappears, so it must be pull-based to guarantee the reading order.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1

        if (pulls === 1) {
          controller.enqueue(encoder.encode('first'))
          return
        }

        controller.error(boom)
      },
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(firestoreFetchInterceptor(fetchReq(), fetchRes({ body }))).resolves.toBeUndefined()

    // The end signal goes out even when it ends with an exception, because the receiving side must be able to discard
    // the unfinished piece of that stream.
    expect(posted()).toEqual([
      [{ firestoreStreamId: expect.any(String), firestoreChunkedText: 'first', firestoreStreamDatabase: null }, '*'],
      [{ firestoreStreamId: expect.any(String), firestoreStreamEnd: true }, '*'],
    ])
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith(boom)
  })
})

describe('firestoreXhrInterceptor', () => {
  it('on status 200 sends responseText by postMessage, followed by the end signal', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 200, responseText: 'chunk' }))

    expect(posted()).toEqual([
      [{ firestoreStreamId: expect.any(String), firestoreChunkedText: 'chunk', firestoreStreamDatabase: null }, '*'],
      [{ firestoreStreamId: expect.any(String), firestoreStreamEnd: true }, '*'],
    ])
    expect(streamIdOf(1)).toBe(streamIdOf(0))
  })

  it.each([199, 300])('drops status %i', async (status) => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status }))

    expect(posted()).toEqual([])
  })

  it('2xx boundary: 200 and 299 both pass', async () => {
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 200 }))
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 299 }))

    expect(postedTexts()).toHaveLength(2)
  })

  it('drops it even with status 200 when isFirestoreReq is false', async () => {
    // When measured (2026-08-24), all of the console's XHRs were filtered out this way.
    await firestoreXhrInterceptor(xhrReq({ method: 'POST' }), xhrRes({ status: 200 }))

    expect(posted()).toEqual([])
  })

  it('sends postMessage even when responseText is an empty string', async () => {
    // The guard that filters empty chunks is not on this side but on the receiving side. saveFirestoreData in
    // saveData.tsx returns early and silently on !data.firestoreChunkedText, so the cache is not polluted. This is
    // pinned to say that one guard must not be removed after looking only at the other side.
    await firestoreXhrInterceptor(xhrReq(), xhrRes({ status: 200, responseText: '' }))

    expect(posted()).toEqual([
      [{ firestoreStreamId: expect.any(String), firestoreChunkedText: '', firestoreStreamDatabase: null }, '*'],
      [{ firestoreStreamId: expect.any(String), firestoreStreamEnd: true }, '*'],
    ])
  })
})
