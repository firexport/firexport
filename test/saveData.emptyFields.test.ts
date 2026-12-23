import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// Pinned with a real capture: when one document is bad, the rest of the batch survives. A document with no fields at
// all used to make Object.entries(undefined) throw, and because that throw came before extendDocumentById, every
// healthy document of the same frame disappeared too (measured: 0 of 5 restored). See the 'empty document' describe
// below. This is a regression test.
//
// The 'Document ID round trip' describe that used to be here (the conditions under which IDs that look like numbers go
// through detect/parse and cause cache misses) was removed on 2026-09-10. That day scrapTable was fixed not to parse
// the Document ID, so its premise is gone. That the same IDs are read as their original text is pinned by the
// regression test in util.scrapTable.test.ts.
//
// The fixtures are captures of the Listen/channel back channel of the real Firebase Console (2026-08-24, a throwaway
// project).

type Fixture = { chunkCount: number; chunks: string[] }

function loadFixture(name: string): Fixture {
  const url = new URL(`./fixtures/listen-channel/${name}.json`, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8'))
}

// Used to write by hand the shapes that the real fixtures cannot give (an unknown valueObj, a missing name). The same
// format as frame() in saveData.chunks.test.ts.
function frame(payloads: unknown[]) {
  const json = JSON.stringify(payloads.map((payload, index) => [index + 1, [payload]]))

  return `${json.length}\n${json}`
}

/**
 * The project where the real fixtures were captured. The cache key is the document.name of the wire as it is, so the
 * prefix stays in the key.
 */
const FIXTURE_ROOT = 'projects/firexport-test/databases/(default)/documents'
const DOC_ROOT = 'projects/p/databases/(default)/documents'

function message(firestoreChunkedText: string) {
  return { firestoreStreamId: 'stream-1', firestoreChunkedText }
}

function doc(path: string, fields: unknown) {
  return {
    documentChange: {
      document: {
        createTime: 'c',
        fields,
        name: `${DOC_ROOT}/${path}`,
        updateTime: 'u',
      },
      targetIds: [6],
    },
  }
}

async function loadIsolated() {
  vi.resetModules()

  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
  const store = await import('../entrypoints/app.content/firestore/store')

  return { saveFirestoreData, store }
}

describe('empty document', () => {
  it('does not throw when a document without fields arrives', async () => {
    // s4_empty in the sparse fixture has no fields at all, so the fields key itself is missing on the wire.
    // Object.entries(undefined) used to throw a TypeError.
    const { saveFirestoreData } = await loadIsolated()

    for (const chunk of loadFixture('sparse').chunks) {
      expect(() => saveFirestoreData(message(chunk), null as any)).not.toThrow()
    }
  })

  it('loses no document of the same batch', async () => {
    // The stream has five documents: s1_abc, s2_ac, s3_b, s4_empty and s5_zeros. Because of s4_empty alone, the throw
    // used to come before extendDocumentById and all five disappeared (0 restored). For a paying user, that was the
    // same as an entirely empty advanced cache.
    const { saveFirestoreData, store } = await loadIsolated()

    for (const chunk of loadFixture('sparse').chunks) {
      saveFirestoreData(message(chunk), null as any)
    }

    expect(Object.keys(store.documentById).sort()).toEqual([
      `${FIXTURE_ROOT}/sparse/s1_abc`,
      `${FIXTURE_ROOT}/sparse/s2_ac`,
      `${FIXTURE_ROOT}/sparse/s3_b`,
      `${FIXTURE_ROOT}/sparse/s4_empty`,
      `${FIXTURE_ROOT}/sparse/s5_zeros`,
    ])
  })

  it('caches a document without fields as an empty object', async () => {
    // It must be in the cache so that it does not fall into noCacheIds on export. It has no fields, so there is nothing
    // to overwrite with: the merge (merge.ts) leaves the row's values as they are and, because its cells are blank,
    // adds it only to absentFieldIds, not to partialIds.
    const { saveFirestoreData, store } = await loadIsolated()

    for (const chunk of loadFixture('sparse').chunks) {
      saveFirestoreData(message(chunk), null as any)
    }

    expect(store.documentById[`${FIXTURE_ROOT}/sparse/s4_empty`]?.fields).toEqual({})
  })

  it('the rest survive when one document throws', async () => {
    // valueObjToValue throws when it meets an unknown valueObj. If Google adds a new value type, it blows up for every
    // document with such a field, and that must not kill the whole batch.
    const { saveFirestoreData, store } = await loadIsolated()
    // Pins that the catch path was really taken. Without this, the test would pass even if c/bad were missing for
    // another reason.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    saveFirestoreData(
      {
        firestoreStreamId: 'stream-1',
        firestoreChunkedText: frame([
          doc('c/good1', { a: { stringValue: 'ok' } }),
          doc('c/bad', { a: { brandNewValueType: 'boom' } }),
          doc('c/good2', { b: { stringValue: 'ok' } }),
        ]),
      },
      null as any,
    )

    expect(Object.keys(store.documentById).sort()).toEqual([`${DOC_ROOT}/c/good1`, `${DOC_ROOT}/c/good2`])
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('skips only the document without a name too', async () => {
    // Firestore always sends name, but fields was also required by the type declaration until the real console turned
    // out to omit it (which is where this bug began). Besides, this listener receives every message of the window
    // without an origin check, so payloads of any shape get here.
    const { saveFirestoreData, store } = await loadIsolated()
    vi.spyOn(console, 'log').mockImplementation(() => {})

    saveFirestoreData(
      {
        firestoreStreamId: 'stream-1',
        firestoreChunkedText: frame([
          doc('c/good', { a: { stringValue: 'ok' } }),
          { documentChange: { document: { createTime: 'c', fields: {}, updateTime: 'u' }, targetIds: [6] } },
        ]),
      },
      null as any,
    )

    expect(Object.keys(store.documentById)).toEqual([`${DOC_ROOT}/c/good`])
  })

  it('restores normally when there is no document without fields', async () => {
    // The same parser restores all 11 documents of idshapes. This is a contrast case, to see that a whole real stream
    // goes through safely.
    const { saveFirestoreData, store } = await loadIsolated()

    for (const chunk of loadFixture('idshapes').chunks) {
      saveFirestoreData(message(chunk), null as any)
    }

    expect(Object.keys(store.documentById)).toHaveLength(11)
  })
})
