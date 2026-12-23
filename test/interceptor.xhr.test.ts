/** @vitest-environment happy-dom */
import { describe, expect, it } from 'vitest'
import { readResponseText } from '../entrypoints/interceptor/index'

// The interceptor's XHR patch applies not only to Firestore but to every XHR of the host page. When measured
// (2026-08-24, the console's data view), all 68 XHRs were Google-internal RPCs unrelated to Firestore, and
// Listen/channel went out as fetch. In other words, practically only requests that are not ours go through this path.
//
// So what is pinned here is not "catches Firestore well" but "does not break requests that are not ours". responseText
// can be read only when responseType is '' or 'text', and otherwise throws a DOMException. This was reproduced and
// confirmed in the live console with responseType='json'.
//
// Running the XMLHttpRequest.prototype patch itself and the try/catch of the loadend listener cannot be covered here.
// Those can be checked only inside the Firebase Console.

// A stub whose responseText access throws, like the real XMLHttpRequest.
function throwingXhr(responseType: XMLHttpRequestResponseType) {
  return {
    responseType,
    get responseText(): string {
      throw new DOMException("Failed to read the 'responseText' property from 'XMLHttpRequest'", 'InvalidStateError')
    },
  }
}

describe('rules for reading responseText of an XHR', () => {
  it.each<XMLHttpRequestResponseType>(['', 'text'])('reads it when responseType is %o', (responseType) => {
    expect(readResponseText({ responseType, responseText: 'body' })).toBe('body')
  })

  it.each<XMLHttpRequestResponseType>(['json', 'blob', 'arraybuffer', 'document'])(
    'does not touch it when responseType is %o',
    (responseType) => {
      // The current behavior is to use an empty string instead of throwing. firestoreXhrInterceptor filters by
      // host/path/method first, so an empty string never gets into the cache.
      const xhr = throwingXhr(responseType)

      expect(() => readResponseText(xhr)).not.toThrow()
      expect(readResponseText(xhr)).toBe('')
    },
  )
})

describe('whether happy-dom throws as the spec says', () => {
  it('accessing responseText throws when responseType is json', () => {
    // If this premise breaks, the tests above lose their ground, so it is checked as well. If happy-dom does not follow
    // the spec, this test is the first to tell.
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'https://example.com/')
    xhr.responseType = 'json'

    expect(() => xhr.responseText).toThrow()
  })
})
