import { describe, expect, it, vi } from 'vitest'
import { plainCache } from './helpers/cache'

// This is a characterization test. saveFirestoreData joins the chunks of the Firestore Listen channel that the
// interceptor sends with window.postMessage, and fills the documentById cache of the store. The cases below pin the
// current behavior, not the correct behavior. See the header comment of util.csv.test.ts. Only the describes 'stream
// switch' and 'document names with a line break' are regression tests: the first covers the clearing of the cache on a
// URL change, which was removed on purpose on 2026-09-08, and the second the name validation that dropped IDs with a
// line break, fixed on 2026-09-10.
//
// This function holds a buffer per stream (a Map) at the top of its module, and the store holds documentById. To keep
// cases from contaminating each other, each one calls vi.resetModules() and then gets new module instances with a
// dynamic import. saveData and store must be imported after the same reset to share the same store.
async function loadIsolated() {
  vi.resetModules()

  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
  const store = await import('../entrypoints/app.content/firestore/store')

  return { saveFirestoreData, store }
}

const STREAM = 'stream-1'
const OTHER_STREAM = 'stream-2'
const DOCUMENTS_ROOT = 'projects/demo/databases/(default)/documents'

/** The cache key is the document.name of the wire as it is; the root is not cut off. */
const key = (path: string) => `${DOCUMENTS_ROOT}/${path}`

// The shape of one Listen channel frame: a length prefix number + a line break + JSON of [[<id>,[<payload>]], ...].
// /^\d+/ and /^\d+[\s\S]+\]\]\]$/ at the top of the function let only this shape through, and splitFrames finds the
// frame boundaries by counting bracket depth. The length prefix number is not read.
function frame(...payloads: unknown[]): string {
  const json = JSON.stringify(payloads.map((payload, index) => [index + 1, [payload]]))

  return `${json.length}\n${json}`
}

function documentChange(path: string, fields: { [key: string]: unknown }) {
  return {
    documentChange: {
      document: {
        createTime: '2024-01-01T00:00:00Z',
        fields,
        name: `${DOCUMENTS_ROOT}/${path}`,
        updateTime: '2024-01-02T00:00:00Z',
      },
      targetIds: [6],
    },
  }
}

function targetChange(targetChangeType: string) {
  return { targetChange: { targetChangeType, targetIds: [6] } }
}

function message(firestoreChunkedText: string, firestoreStreamId: string = STREAM) {
  return { firestoreStreamId, firestoreChunkedText }
}

function endMessage(firestoreStreamId: string = STREAM) {
  return { firestoreStreamId, firestoreStreamEnd: true }
}

const VALID_FRAME = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))

describe('saveFirestoreData', () => {
  // The two cases of this describe put different documents in through the same stream. If loadIsolated failed to swap
  // the modules, the toEqual of the second case would see the first document too and break. So this pair verifies that
  // the isolation really works.
  describe('one complete frame', () => {
    it('stores one documentChange with document.name as its key, unchanged', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(
        message(
          frame(
            documentChange('users/u1', {
              name: { stringValue: 'kim' },
              age: { integerValue: '30' },
              active: { booleanValue: false },
              tags: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } },
            }),
          ),
        ),
        null as any,
      )

      // The key is the whole name of the wire. The project/database prefix is in the key, so it does not collide with
      // another database.
      expect(plainCache(store.documentById)).toEqual({
        [key('users/u1')]: { name: 'kim', age: 30, active: false, tags: ['a', 'b'] },
      })
    })

    it('stores all documents of one frame', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(
        message(
          frame(
            documentChange('users/u2', { name: { stringValue: 'lee' } }),
            documentChange('posts/p1', { title: { stringValue: 'hello' } }),
          ),
        ),
        null as any,
      )

      expect(plainCache(store.documentById)).toEqual({
        [key('users/u2')]: { name: 'lee' },
        [key('posts/p1')]: { title: 'hello' },
      })
    })

    it('splits and reads each frame when one call carries several', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const text = frame(targetChange('ADD')) + frame(documentChange('users/u3', { name: { stringValue: 'park' } }))
      saveFirestoreData(message(text), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('users/u3')]: { name: 'park' } })
    })

    it('drops the length prefix number without validating it', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const json = JSON.stringify([[1, [documentChange('users/u4', { name: { stringValue: 'choi' } })]]])
      saveFirestoreData(message(`9999\n${json}`), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('users/u4')]: { name: 'choi' } })
    })

    it('merges the fields when the same document comes twice in one frame', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(
        message(
          frame(
            documentChange('users/u1', { name: { stringValue: 'kim' } }),
            documentChange('users/u1', { age: { integerValue: '30' } }),
          ),
        ),
        null as any,
      )

      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim', age: 30 } })
    })
  })

  describe('a frame cut at a chunk boundary', () => {
    it('keeps a frame cut in the middle in the buffer and completes it on the next call', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const text = frame(documentChange('users/u1', { name: { stringValue: 'kim' }, age: { integerValue: '30' } }))
      const head = text.slice(0, 60)
      const tail = text.slice(60)

      // The first piece starts with a number but does not end with ]]], so it goes into the buffer of that stream.
      expect(/^\d+/.test(head)).toBe(true)
      expect(head.endsWith(']]]')).toBe(false)

      saveFirestoreData(message(head), null as any)
      expect(plainCache(store.documentById)).toEqual({})

      saveFirestoreData(message(tail), null as any)
      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim', age: 30 } })
    })

    it('defers everything when a piece follows, even if the frame before it is complete', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      // Completeness is judged only by the ']]]' at the end of the whole string. The intact frame in front waits along
      // with it.
      const first = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))
      const second = frame(documentChange('posts/p1', { title: { stringValue: 'hello' } }))

      saveFirestoreData(message(first + second.slice(0, 60)), null as any)
      expect(plainCache(store.documentById)).toEqual({})

      saveFirestoreData(message(second.slice(60)), null as any)
      expect(plainCache(store.documentById)).toEqual({
        [key('users/u1')]: { name: 'kim' },
        [key('posts/p1')]: { title: 'hello' },
      })
    })

    it('empties the buffer after completion, so an old frame is not parsed again', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      // The buffer is filled only in the incomplete branch, so the reset can be observed only in the order piece →
      // completion → next call. It is observed through the bug below, 'when the same document comes in another call,
      // the earlier fields disappear': if first were still in the buffer, the third call would merge the name of first
      // and the age of the new frame in one batch into { name, age }; if the buffer is empty, only age remains.
      const first = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))
      const second = frame(documentChange('posts/p1', { title: { stringValue: 'hello' } }))

      saveFirestoreData(message(first + second.slice(0, 60)), null as any)
      saveFirestoreData(message(second.slice(60)), null as any)

      saveFirestoreData(message(frame(documentChange('users/u1', { age: { integerValue: '30' } }))), null as any)

      expect(plainCache(store.documentById)).toEqual({
        [key('users/u1')]: { age: 30 },
        [key('posts/p1')]: { title: 'hello' },
      })
    })

    it('drops a chunk that does not start with a number and handles the next frame normally', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message('<html>rate limited</html>'), null as any)
      expect(plainCache(store.documentById)).toEqual({})

      saveFirestoreData(message(VALID_FRAME), null as any)
      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
    })

    it('skips a piece that cannot be read as JSON, leaving only a console.log', async () => {
      const { saveFirestoreData, store } = await loadIsolated()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})

      // It starts with a number and ends with ']]]', so it passes both regular expressions, but the first piece is not
      // JSON.
      saveFirestoreData(message(`5\n[oops]]]${VALID_FRAME}`), null as any)

      expect(log).toHaveBeenCalledTimes(1)
      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
    })
  })

  // This is a regression test. It asserts the correct behavior, not a characterization.
  //
  // Frame boundaries used to be found with /\d+([\s\n]*\[)/g. That regular expression was meant for the length prefix
  // number, but it also matched '<number>[' inside string values, so a single such value cut the frame in the wrong
  // place and every document in that frame disappeared from the cache. The content of values steered the parser.
  // Boundaries are now found by bracket depth, so it does not matter what a value contains.
  describe('the content of values does not move frame boundaries', () => {
    it.each([
      ['a bracket after a number', 'v1[beta]'],
      ['number, space, bracket', 'top 10 [best]'],
      ['a log line', '2026-08-25 04:31:15 [ERROR] failed'],
      ['a Markdown link', 'see 2024 [draft](https://x.com)'],
      ['a string that looks like an array', 'arr 3 [a,b,c]'],
      ['three closing brackets', 'nested ]]] here'],
      ['quotes and escapes', 'he said "9 [nine]" twice'],
      ['a bracket after a line break', 'line 1\n[next]'],
    ])('keeps all documents of the frame when a value contains %s', async (_label, value) => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(
        message(
          frame(
            documentChange('coll/d1', { v: { stringValue: value } }),
            documentChange('coll/d2', { v: { stringValue: 'safe' } }),
          ),
        ),
        null as any,
      )

      expect(plainCache(store.documentById)).toEqual({
        [key('coll/d1')]: { v: value },
        [key('coll/d2')]: { v: 'safe' },
      })
    })

    it('the same holds for field names', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame(documentChange('coll/d1', { 'f1[x]': { stringValue: 'a' } }))), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('coll/d1')]: { 'f1[x]': 'a' } })
    })

    it('leaves no first piece in the buffer when a frame without documents spans two chunks', async () => {
      const { saveFirestoreData, store } = await loadIsolated()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})

      // Splits a frame that has only a targetChange in half. It gets completed, but with 0 documentChanges. The buffer
      // used to be emptied only when documents.length > 0, so this batch passed without clearing the first piece, and
      // that piece stayed in front of every later chunk and was parsed again and again.
      const targetFrame = frame(targetChange('NO_CHANGE'))
      const half = Math.floor(targetFrame.length / 2)

      saveFirestoreData(message(targetFrame.slice(0, half)), null as any)
      saveFirestoreData(message(targetFrame.slice(half)), null as any)

      saveFirestoreData(message(VALID_FRAME), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
      // If the buffer is clean, there is no garbage to parse.
      expect(log).not.toHaveBeenCalled()
    })
  })

  describe('frames without documents', () => {
    it('a noop frame creates no documents', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame('noop')), null as any)

      expect(plainCache(store.documentById)).toEqual({})
    })

    it('a targetChange frame creates no documents', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame(targetChange('ADD'))), null as any)
      saveFirestoreData(message(frame(targetChange('CURRENT'))), null as any)

      expect(plainCache(store.documentById)).toEqual({})
    })

    it('skips a documentChange without a document', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame({ documentChange: { targetIds: [6] } })), null as any)

      expect(plainCache(store.documentById)).toEqual({})
    })

    it("drops only that document when its name is just 'documents'", async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      // It does not match DOCUMENT_NAME_PATTERN and becomes undefined. It is put into the documents array, but the loop
      // that builds documentById filters it out as falsy.
      const document = { createTime: '', fields: { a: { stringValue: 'x' } }, name: 'documents', updateTime: '' }
      saveFirestoreData(message(frame({ documentChange: { document, targetIds: [6] } })), null as any)

      expect(plainCache(store.documentById)).toEqual({})
    })
  })

  // This is a regression test. The regular expression that validates document names (DOCUMENT_NAME_PATTERN) had no s
  // flag, so documents with a line break in their ID failed the validation and never got into the cache. Confirmed in
  // the real console on 2026-09-10 with one ID, 'a\nb' (count_cache 32/33).
  describe('document names with a line break', () => {
    it.each([
      ['LF', 'fx/a\nb'],
      ['CR', 'fx/a\rb'],
      ['U+2028', 'fx/a\u2028b'],
      ['U+2029', 'fx/a\u2029b'],
      ['an LF at the end', 'fx/tail\n'],
    ])('caches a name containing %s under the wire name, unchanged', async (_label, path) => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame(documentChange(path, { v: { stringValue: 'x' } }))), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key(path)]: { v: 'x' } })
    })
  })

  // This is a regression test. Before 2026-09-08, the whole cache was cleared when a chunk's firestoreContext (the page
  // URL) differed from the previous one. The console does not send a document again once it has received it (turning
  // pages does not use the network, and rerunning the same query attaches with a resume token), so the cleared
  // documents never came back, and that was most of cache_miss. Chunks now carry a stream id instead of the URL, and
  // that id separates only the **buffers**, not the cache.
  describe('stream switch', () => {
    it('the earlier cache stays when a chunk of another stream arrives', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(VALID_FRAME), null as any)
      saveFirestoreData(message(frame('noop'), OTHER_STREAM), null as any)
      saveFirestoreData(
        message(frame(documentChange('posts/p1', { title: { stringValue: 'hello' } })), OTHER_STREAM),
        null as any,
      )

      expect(plainCache(store.documentById)).toEqual({
        [key('users/u1')]: { name: 'kim' },
        [key('posts/p1')]: { title: 'hello' },
      })
    })

    it('each stream has its own buffer: a cut piece of one stream is not joined to a chunk of another', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const text = frame(documentChange('secrets/s1', { token: { stringValue: 'from-old-stream' } }))

      saveFirestoreData(message(text.slice(0, 60)), null as any)

      // With a single buffer, the old piece and this frame would have been joined, the brackets would never close, and
      // posts/p1 would be lost too.
      saveFirestoreData(
        message(frame(documentChange('posts/p1', { title: { stringValue: 'hello' } })), OTHER_STREAM),
        null as any,
      )
      expect(plainCache(store.documentById)).toEqual({ [key('posts/p1')]: { title: 'hello' } })

      // The rest of the old stream's piece joins its own buffer and is completed.
      saveFirestoreData(message(text.slice(60)), null as any)
      expect(plainCache(store.documentById)).toEqual({
        [key('posts/p1')]: { title: 'hello' },
        [key('secrets/s1')]: { token: 'from-old-stream' },
      })
    })

    it('the end signal drops the incomplete piece of that stream', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const text = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))
      // Cut so that the second piece starts with a quote: if it started with a number, it would be taken for a piece of
      // a frame and stay in the buffer.
      const cut = text.indexOf('"documentChange"')

      saveFirestoreData(message(text.slice(0, cut)), null as any)
      saveFirestoreData(endMessage(), null as any)

      // The buffer is empty, so the second piece is dropped as a chunk that does not start with a number.
      saveFirestoreData(message(text.slice(cut)), null as any)
      expect(plainCache(store.documentById)).toEqual({})

      // An intact frame with the same id works: the end signal clears only the buffer and does not block the stream.
      saveFirestoreData(message(VALID_FRAME), null as any)
      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
    })

    it('the end signal does not touch the buffer of another stream', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const text = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))

      saveFirestoreData(message(text.slice(0, 60)), null as any)
      saveFirestoreData(endMessage(OTHER_STREAM), null as any)
      saveFirestoreData(message(text.slice(60)), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
    })

    it('keeps at most 8 incomplete buffers and drops the pieces of older streams', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      // This limit keeps arbitrary payloads without an end signal from growing the buffers forever.
      const texts = Array.from({ length: 9 }, (_, i) =>
        frame(documentChange(`coll/d${i}`, { v: { stringValue: `v${i}` } })),
      )
      // Cut so that the second piece starts with a quote (the same reason as in the end signal case above).
      const cutOf = (text: string) => text.indexOf('"documentChange"')

      texts.forEach((text, i) => {
        saveFirestoreData(message(text.slice(0, cutOf(text)), `stream-${i}`), null as any)
      })

      const oldest = texts[0] as string
      const newest = texts[8] as string

      // The piece of stream-0, the oldest, was pushed out. The second piece alone is not a frame.
      saveFirestoreData(message(oldest.slice(cutOf(oldest)), 'stream-0'), null as any)
      expect(plainCache(store.documentById)).toEqual({})

      // The most recent one is still there.
      saveFirestoreData(message(newest.slice(cutOf(newest)), 'stream-8'), null as any)
      expect(plainCache(store.documentById)).toEqual({ [key('coll/d8')]: { v: 'v8' } })
    })
  })

  describe('defensive code', () => {
    it.each([
      ['a message without either field', {}],
      ['an empty string chunk', { firestoreStreamId: STREAM, firestoreChunkedText: '' }],
      ['a message without a stream id', { firestoreChunkedText: VALID_FRAME }],
      ['an empty string stream id', { firestoreStreamId: '', firestoreChunkedText: VALID_FRAME }],
      ['a chunk that is not a string', { firestoreStreamId: STREAM, firestoreChunkedText: 123 }],
      ['a stream id that is not a string', { firestoreStreamId: { id: 1 }, firestoreChunkedText: VALID_FRAME }],
      ['an end signal that is not true', { firestoreStreamId: STREAM, firestoreStreamEnd: 'yes' }],
    ])('returns quietly without throwing: %s', async (_label, data) => {
      const { saveFirestoreData, store } = await loadIsolated()

      // The chunk itself is a valid frame, so if nothing was stored, the guard at the top stopped it.
      expect(() => saveFirestoreData(data, null as any)).not.toThrow()
      expect(plainCache(store.documentById)).toEqual({})
    })

    it('a message stopped by the guard does not touch the buffer of that stream', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const text = frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))

      saveFirestoreData(message(text.slice(0, 60)), null as any)

      // Both calls have the same stream id, but the guard at the top returns early, so they cannot touch the buffer.
      saveFirestoreData({ firestoreStreamId: STREAM, firestoreChunkedText: '' }, null as any)
      saveFirestoreData({ firestoreStreamId: STREAM, firestoreChunkedText: 123 }, null as any)

      // If the buffer had been contaminated, the frame would not be completed here.
      saveFirestoreData(message(text.slice(60)), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { name: 'kim' } })
    })
  })

  // This is a regression test. This describe used to pin, as a characterization, how `name.split('documents').at(-1)`
  // mangled names. It cut at the last 'documents' wherever it was in the name, so '/user_documents/x1' became '/x1',
  // and a document whose ID was exactly 'documents' became an empty string and was dropped altogether. The name is no
  // longer cut and is used as the key as it is.
  describe("the key is not mangled when the name contains 'documents'", () => {
    it.each([
      ['inside the document id', 'reports/my-documents-2024'],
      ['the whole collection name', 'documents/d1'],
      ['inside the collection name', 'user_documents/x1'],
      ['the whole subcollection name', 'users/u1/documents/d1'],
      ['the whole document id', 'coll/documents'],
    ])('the whole name is the key: %s', async (_label, path) => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame(documentChange(path, { title: { stringValue: 'a' } }))), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key(path)]: { title: 'a' } })
    })

    it('different documents are not mangled into the same key', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(
        message(
          frame(
            documentChange('a/my-documents-9', { from: { stringValue: 'a' } }),
            documentChange('b/other-documents-9', { from: { stringValue: 'b' } }),
          ),
        ),
        null as any,
      )

      // Both keys used to be '-9', so they were merged into one entry and the earlier document disappeared.
      expect(plainCache(store.documentById)).toEqual({
        [key('a/my-documents-9')]: { from: 'a' },
        [key('b/other-documents-9')]: { from: 'b' },
      })
    })

    it('a named database other than (default) is a different key, so the same path does not collide', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      const document = {
        createTime: 'c',
        fields: { a: { stringValue: 'x' } },
        name: 'projects/demo/databases/analytics/documents/users/u1',
        updateTime: 'u',
      }
      saveFirestoreData(message(frame({ documentChange: { document, targetIds: [6] } })), null as any)
      saveFirestoreData(message(VALID_FRAME), null as any)

      // Both used to be '/users/u1', and only clearing the cache on a URL change kept them apart.
      expect(plainCache(store.documentById)).toEqual({
        'projects/demo/databases/analytics/documents/users/u1': { a: 'x' },
        [key('users/u1')]: { name: 'kim' },
      })
    })

    it.each([
      ['a name with only the root and no document path', 'projects/demo/databases/(default)/documents'],
      ['a name with only a slash after the root', 'projects/demo/databases/(default)/documents/'],
      ['a name without the shape of the root', 'documents'],
      ['an empty name', ''],
    ])('%s creates no document', async (_label, name) => {
      const { saveFirestoreData, store } = await loadIsolated()

      // This listener has no origin check, so a name of any shape can get here.
      const document = { createTime: 'c', fields: { a: { stringValue: 'x' } }, name, updateTime: 'u' }
      saveFirestoreData(message(frame({ documentChange: { document, targetIds: [6] } })), null as any)

      expect(plainCache(store.documentById)).toEqual({})
    })
  })

  describe('known bug: dies with a TypeError when data is null', () => {
    it('the handler throws when any page merely sends postMessage(null)', async () => {
      const { saveFirestoreData } = await loadIsolated()

      // This message handler has no origin check. Any page can get here with window.postMessage(null, '*'), and it
      // blows up right at the destructuring of data.
      expect(() => saveFirestoreData(null as any, null as any)).toThrow(TypeError)
      expect(() => saveFirestoreData(null as any, null as any)).toThrow(/firestoreChunkedText/)
    })

    it('undefined throws for the same reason', async () => {
      const { saveFirestoreData } = await loadIsolated()

      expect(() => saveFirestoreData(undefined as any, null as any)).toThrow(TypeError)
    })
  })

  describe('known bug: when the same document comes in another call, the earlier fields disappear', () => {
    // Within one frame the fields are merged, but extendDocumentById assigns whole documents, so the fields filled in
    // by an earlier call are replaced entirely. Firestore may send only the updated fields.
    it('only the fields of the second call remain', async () => {
      const { saveFirestoreData, store } = await loadIsolated()

      saveFirestoreData(message(frame(documentChange('users/u1', { name: { stringValue: 'kim' } }))), null as any)
      saveFirestoreData(message(frame(documentChange('users/u1', { age: { integerValue: '30' } }))), null as any)

      expect(plainCache(store.documentById)).toEqual({ [key('users/u1')]: { age: 30 } })
    })
  })
})
