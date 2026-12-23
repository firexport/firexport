import { reportConsoleMiss } from '../consoleMiss'
import type { SaveData } from '../type'
import { noteListenFrames } from './readMeter'
import { noteRealtimeFrames } from './realtimeRun'
import { noteWireDocuments } from './schema/collect'
import { extendDocumentById } from './store'
import type { CachedDocument } from './store'
import { valueObjToCached } from './value'
import type { ValueObj } from './value'

/**
 * The incomplete tail of each stream. The key is the `firestoreStreamId` that the interceptor assigns anew to every
 * Listen response.
 *
 * There used to be one buffer (`prevChunkedText`), with no regard for which response a piece came from. If the cut-off
 * tail of an old response was put in front of the first chunk of a new one, the bracket depth never closed and every
 * document after it was lost. With a buffer per stream, two overlapping responses do not mix.
 *
 * It is deleted when the end signal (`firestoreStreamEnd`) arrives. This listener has no origin check, so arbitrary
 * payloads without an end signal get here too; that is why the number of buffers is limited and the oldest are dropped
 * first.
 */
const buffers = new Map<string, string>()
const MAX_BUFFERS = 8

function rememberTail(streamId: string, tail: string) {
  // Reinserts it to renew the insertion order: a Map keeps insertion order, so the first key is the oldest.
  buffers.delete(streamId)
  buffers.set(streamId, tail)

  while (buffers.size > MAX_BUFFERS) {
    const oldest = buffers.keys().next().value

    if (oldest === undefined) {
      break
    }

    buffers.delete(oldest)
  }
}

/**
 * The shape that the wire's `document.name` must have to become a cache key:
 * `projects/{p}/databases/{db}/documents/{path}`.
 *
 * This regular expression used to cut off the root, and only `/{path}` was the key. The same path in another
 * project/database then collided, so the whole cache had to be cleared every time the page URL changed, and that
 * clearing was the main cause of `cache_miss`. The whole name is now the key (see the header comment of store.ts). The
 * regular expression only validates the shape: this listener has no origin check, so a name of any shape can get here,
 * and a name without a path after the root is not a document.
 *
 * The read key that `useApp` builds is assembled in the same shape from the URL's project/database and scopeName.
 *
 * **The `s` flag is required.** Without it, `.` does not match line breaks (`\n`, `\r`, U+2028, U+2029), so documents
 * with a line break in their ID failed this validation and were silently dropped. The console does draw those rows, so
 * every export had a cache miss. Confirmed in the real console with the ID `'a\nb'` and fixed on 2026-09-10
 * (`count_cache` 32/33 → 33/33).
 */
const DOCUMENT_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+\/documents\/.+$/s

export const saveFirestoreData: SaveData = (data, _ctx) => {
  // INFO: firestoreChunkedText comes first on purpose. When data is null, a TypeError is thrown here, and a test pins,
  // as a known bug, that its message contains this name.
  const { firestoreChunkedText, firestoreStreamId, firestoreStreamEnd } = data

  if (typeof firestoreStreamId !== 'string' || !firestoreStreamId) {
    return
  }

  if (firestoreStreamEnd === true) {
    buffers.delete(firestoreStreamId)
    return
  }

  if (typeof firestoreChunkedText !== 'string' || !firestoreChunkedText) {
    return
  }

  const chunkedText = (buffers.get(firestoreStreamId) ?? '') + firestoreChunkedText

  // Only the remaining tail is put back below. Text that does not start with a number is not a frame, so it is dropped.
  buffers.delete(firestoreStreamId)

  if (!/^\d+/.test(chunkedText)) {
    return
  }

  if (!/^\d+[\s\S]+\]\]\]$/.test(chunkedText)) {
    rememberTail(firestoreStreamId, chunkedText)
    return
  }

  const { frames, consumedUpTo } = splitFrames(chunkedText)

  const tuplesList: Tuple[][] = []

  for (const jsonText of frames) {
    try {
      tuplesList.push(JSON.parse(jsonText))
    } catch (e) {
      console.log(e)
      // INFO: The brackets of the frame are closed but it is not JSON: the shape of the frames has changed. The
      // documents of that frame are missing from the cache.
      reportConsoleMiss('listen_frame_unparsed', { shape: 'not_json' })
    }
  }

  // INFO: The read meter (readMeter.ts) counts the same frames. It has its own try: the cache must be filled even if
  // the counting throws.
  try {
    noteListenFrames(tuplesList, typeof data.firestoreStreamDatabase === 'string' ? data.firestoreStreamDatabase : null)
  } catch (e) {
    console.log(e)
  }

  // INFO: The 'Real-time results' runs of the query builder (2026-12-15, realtimeRun.ts; the result chart reads them)
  // are worked out from the same frames too. It has its own try, because the cache must be filled even if it throws.
  try {
    noteRealtimeFrames(tuplesList, data.firestoreStreamDatabase)
  } catch (e) {
    console.log(e)
  }

  const documents: WireDocument[] = []

  for (const tuples of tuplesList) {
    if (!Array.isArray(tuples)) {
      continue
    }

    for (const tuple of tuples) {
      if (!Array.isArray(tuple)) {
        continue
      }

      const [, singleArray] = tuple

      if (
        !Array.isArray(singleArray) ||
        singleArray.length <= 0 ||
        singleArray[0] === 'noop' ||
        singleArray[0] === null ||
        typeof singleArray[0] !== 'object' ||
        !('documentChange' in singleArray[0])
      ) {
        continue
      }

      const document = singleArray[0].documentChange?.document

      if (!document) {
        continue
      }

      documents.push(document)
    }
  }

  // INFO: The structure that the Gemini field of scripts sends along (2026-12-16, schema/collect.ts): collects only the
  // path shapes, fields and types of the documents. It has its own try, because the cache must be filled even if it
  // throws.
  try {
    noteWireDocuments(documents)
  } catch (e) {
    console.log(e)
  }

  if (documents.length > 0) {
    extendDocumentById(cachedDocumentsOf(documents))
  }

  // INFO: Only the tail left after the frames that were read goes into the buffer. The buffer used to be emptied only
  // when at least one document was found, so a batch that was complete but had no documentChange (only
  // noop/targetChange) passed without clearing the first piece, and that piece stayed in front of every later chunk.
  const tail = chunkedText.slice(consumedUpTo)

  if (tail) {
    rememberTail(firestoreStreamId, tail)
  }
}

/**
 * One wire document: `documentChange.document` of Listen and `document` of a `:runQuery` response have the same shape
 * (REST Document).
 */
export type WireDocument = Document[0]['documentChange']['document']

/**
 * Turns wire documents into the shape that goes into the cache, leaving out documents whose name is not a document name
 * or that have a value that cannot be converted. Storing them is up to the caller.
 *
 * It is called from two places: the Listen frames below (saveFirestoreData) and the query builder's `:runQuery`
 * response (runQuery.ts, 2026-10-20). **The decision is not kept in two copies**: if only one were fixed, whether a
 * document gets into the cache would depend on which way it came.
 */
export function cachedDocumentsOf(documents: readonly WireDocument[]): { [name: string]: CachedDocument } {
  // INFO: The wire document goes into the cache as it is, minus its name: the fields are Value JSON and both times are
  // text (CachedDocument in store.ts).
  const documentById: { [name: string]: CachedDocument } = {}

  for (const document of documents) {
    const fields: { [key: string]: ValueObj } = {}
    let name: string | undefined

    try {
      // INFO: Neither name nor fields is trusted as the wire sends it. A document with no fields at all has no fields
      // key (such as a phantom document that has only subcollections and no body), and this listener has no origin
      // check, so payloads of any shape get here.
      name = typeof document.name === 'string' && DOCUMENT_NAME_PATTERN.test(document.name) ? document.name : undefined

      for (const [key, valueObj] of Object.entries(document.fields ?? {})) {
        // INFO: The converted value is thrown away: the cache holds the wire value. It is converted once here so that
        // the place that reads it (cachedFields in value.ts) does not throw. A document with a value that cannot be
        // converted is dropped as a whole by the catch below.
        valueObjToCached(valueObj)
        fields[key] = valueObj
      }
    } catch (e) {
      // INFO: Keeps one document from killing the whole batch. valueObjToCached throws when it meets an unknown
      // valueObj, and if that happened before extendDocumentById, every healthy document of the same frame would
      // disappear too, and the buffer would not be reset, so all later parsing would stay off.
      //
      // If the skipped document appears for the first time, it is a cache miss on export: the DOM value is used and its
      // ID is recorded in the error txt. But if an earlier frame already cached the document, the old value stays and
      // no warning is given. Dropping by document rather than by field is also a choice: the fields that can be
      // converted must be dropped too, so that no half-overwritten row comes out.
      console.log(e)
      continue
    }

    if (!name) {
      continue
    }

    const previous = documentById[name]

    documentById[name] = {
      // INFO: If the same document comes twice in the same frame (or the same response), the fields are merged.
      fields: previous ? { ...previous.fields, ...fields } : fields,
      // INFO: The times are not merged; the later one wins, because it is the newer version of the same document.
      createTime: wireTime(document.createTime),
      updateTime: wireTime(document.updateTime),
    }
  }

  return documentById
}

/**
 * One wire time: null if it is not text. The shape is not checked (`formatTimestamp` on the using side leaves text it
 * does not know as it is).
 */
function wireTime(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Cuts only the complete frames out of the joined chunks.
 *
 * chunkedText is `<length>\n<JSON array>` joined several times over. The length prefix number used to be found with
 * `/\d+([\s\n]*\[)/g` and taken as the boundary, but that regular expression also matches `<number>[` **inside a string
 * value**. With a single value such as `"v1[beta]"`, `"top 10 [best]"` or `"2026-08-25 [INFO] ok"`, the frame was cut
 * in the wrong place, JSON.parse failed, and **every document in that frame** disappeared from the cache. The content
 * of values steered the parser.
 *
 * Here the prefix number is not looked at at all; only the bracket depth is counted. String literals and escapes are
 * skipped, so the content of values has no effect. Not trusting the prefix number is also on purpose: whether it is a
 * UTF-16 length or a byte length was never confirmed in the real console.
 *
 * consumedUpTo is the end of the last closed array. What follows is a tail that is not complete yet, so the caller
 * keeps it in the buffer and joins it to the next chunk.
 */
function splitFrames(chunkedText: string): { frames: string[]; consumedUpTo: number } {
  const frames: string[] = []
  let consumedUpTo = 0

  while (consumedUpTo < chunkedText.length) {
    const start = chunkedText.indexOf('[', consumedUpTo)

    if (start < 0) {
      break
    }

    const end = findArrayEnd(chunkedText, start)

    if (end < 0) {
      break
    }

    frames.push(chunkedText.slice(start, end))
    consumedUpTo = end
  }

  return { frames, consumedUpTo }
}

/** The index right after the `]` that matches the `[` at start. -1 if it is not closed. */
function findArrayEnd(text: string, start: number): number {
  let depth = 0
  let isInString = false
  let isEscaped = false

  for (let i = start; i < text.length; i += 1) {
    const char = text[i]

    if (isInString) {
      if (isEscaped) {
        isEscaped = false
      } else if (char === '\\') {
        isEscaped = true
      } else if (char === '"') {
        isInString = false
      }

      continue
    }

    if (char === '"') {
      isInString = true
    } else if (char === '[') {
      depth += 1
    } else if (char === ']') {
      depth -= 1

      if (depth === 0) {
        return i + 1
      }
    }
  }

  return -1
}

type Noop = ['noop']

type Target = [
  {
    targetChange: {
      targetChangeType: string
      targetIds: number[]
    }
  },
]

type Document = [
  {
    documentChange: {
      document: {
        createTime: string
        // INFO: A document with no fields at all does not send this key. Confirmed by measurement.
        fields?: {
          [key: string]: ValueObj
        }
        name: string
        updateTime: string
      }
      targetIds: number[]
    }
  },
]

type Tuple = [number, Noop | Target | Document]
