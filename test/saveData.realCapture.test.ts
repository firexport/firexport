import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { plainCache } from './helpers/cache'

// This is a characterization test. saveData.chunks.test.ts pins the parser with a hand-written frame(), but the real
// console has things that this helper does not reproduce. This file pins the same parser with raw chunks captured from
// the Listen/channel back channel of the real Firebase Console.
//
// Where the fixtures come from: on 2026-08-24, documents for each value type were seeded into a throwaway project
// (firexport-test) and the back channel was captured live with CDP Network.streamResourceContent. The request URLs,
// which contain session parameters, were thrown away and only the chunk bodies were kept.
//
// The cases below pin the current behavior. To change the behavior, change this test in the same commit and state that
// you changed it. The one 'known bug' that was here, the int64 precision loss, was fixed on 2026-10-09, and its cases
// are now regression tests.

type Fixture = { chunkCount: number; totalChars: number; chunks: string[] }

function loadFixture(name: string): Fixture {
  const url = new URL(`./fixtures/listen-channel/${name}.json`, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8'))
}

// saveData and store hold state at the top of their modules. To keep cases from contaminating each other, each one gets
// new module instances. The same reason as for loadIsolated in saveData.chunks.test.ts.
async function feed(chunks: string[]) {
  vi.resetModules()

  const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
  const store = await import('../entrypoints/app.content/firestore/store')

  for (const chunk of chunks) {
    saveFirestoreData({ firestoreStreamId: 'stream-1', firestoreChunkedText: chunk }, null as any)
  }

  return store.documentById
}

/**
 * The documents root of the captured project. The cache key is the document.name of the wire as it is, so this prefix
 * stays in the key.
 */
const ROOT = 'projects/firexport-test/databases/(default)/documents'

describe('real Listen/channel capture', () => {
  it('restores all 44 value type documents from 11 chunks', async () => {
    const fixture = loadFixture('types')
    const byId = await feed(fixture.chunks)

    expect(fixture.chunkCount).toBe(11)
    expect(Object.keys(byId)).toHaveLength(44)
    expect(plainCache(byId)[`${ROOT}/types/t01_string_short`]).toEqual({ v: 'hello' })
  })

  it('restores 60 documents from a real stream of 30 chunks', async () => {
    // This case exercises real scale: it parses 237 frames in a row.
    //
    // **Buffer accumulation is not exercised here.** In all five captured sets the chunks end exactly at frame
    // boundaries, so feeding them as they are never fills the buffer (measured 2026-08-27). The path that joins split
    // frames is covered only by synthetic cases: the 'a frame cut at a chunk boundary' describe in
    // saveData.chunks.test.ts and 'chunk split' in export.pipeline.test.ts.
    const fixture = loadFixture('bigcoll')
    const byId = await feed(fixture.chunks)

    expect(fixture.chunkCount).toBe(30)
    expect(Object.keys(byId)).toHaveLength(60)
    expect(plainCache(byId)[`${ROOT}/bigcoll/n001`]).toEqual({ n: 1, label: 'row 1' })
    expect(plainCache(byId)[`${ROOT}/bigcoll/n060`]).toEqual({ n: 60, label: 'row 60' })
  })

  it('restores a minimal stream with a single document too', async () => {
    const byId = await feed(loadFixture('single').chunks)

    expect(plainCache(byId)).toEqual({ [`${ROOT}/test/bz5GfWEmkOKuPoTXBkrs`]: { a: 'aaa' } })
  })
})

describe('the cache holds the wire documents as they are (2026-10-14)', () => {
  // **This is a regression test.** The cache used to convert to JS values on arrival, so each pair below had the same
  // shape inside the cache: integers and doubles (both numbers), bytes and text (both text), geopoints and maps (both
  // objects). It now holds the Value JSON as it is, with both times in the same document (CachedDocument in store.ts).
  // The values that go out to the file are unchanged: the describe above and 'valueObjToValue on real data' below pin
  // them.
  let cache: Awaited<ReturnType<typeof feed>>

  beforeAll(async () => {
    cache = await feed(loadFixture('types').chunks)
  })

  const field = (id: string) => cache[`${ROOT}/types/${id}`]?.fields.v

  it('tells integers from doubles', () => {
    expect(field('t13_int_small')).toEqual({ integerValue: '42' })
    expect(field('t21_double')).toEqual({ doubleValue: 3.14 })
    expect(field('t19_int64_max')).toEqual({ integerValue: '9223372036854775807' })
  })

  it('tells bytes from text', () => {
    expect(field('t33_bytes')).toEqual({ bytesValue: 'ZmlyZXhwb3J0' })
    expect(field('t01_string_short')).toEqual({ stringValue: 'hello' })
  })

  it('tells geopoints from maps', () => {
    expect(Object.keys(field('t31_geopoint_int') ?? {})).toEqual(['geoPointValue'])
    expect(Object.keys(field('t41_map_flat') ?? {})).toEqual(['mapValue'])
  })

  it('timestamp and reference are the wire text, unchanged', () => {
    expect(field('t28_timestamp')).toEqual({ timestampValue: '2026-08-24T04:16:09.012207Z' })
    expect(Object.keys(field('t32_reference') ?? {})).toEqual(['referenceValue'])
  })

  it('the document holds both times, in all 44', () => {
    const documents = Object.values(cache)

    expect(documents).toHaveLength(44)
    expect(documents.every((document) => document.createTime !== null && document.updateTime !== null)).toBe(true)
  })
})

describe('valueObjToValue on real data', () => {
  // Parses the 44 documents only once and looks at them case by case.
  //
  // This has to be beforeAll. If feed() is called at collection time, the feed() of another describe can slip in
  // between its vi.resetModules() and its dynamic import. Then the store that saveFirestoreData wrote to and the store
  // read here are different module instances, and everything comes out undefined. It worked or failed depending on the
  // execution order, so it stayed green for a while and then 20 tests suddenly broke.
  let byId: Record<string, { v?: unknown }>

  beforeAll(async () => {
    // INFO: The cache holds the Value JSON of the wire (2026-10-14, CachedDocument in store.ts). What is pinned here is
    // **the value that goes out to the file**, so it goes through the same conversion as the places that read the cache
    // (plainDocument, with the default value formats). The cache has no class instances, so even though feed() gets
    // fresh modules, it does not matter which value.ts reads it.
    byId = plainCache(await feed(loadFixture('types').chunks))
  })

  const value = (id: string) => byId[`${ROOT}/types/${id}`]?.v

  it.each([
    ['t02_string_empty', ''],
    ['t08_string_unicode', '한글 🚀 émoji ñ 中文'],
    ['t13_int_small', 42],
    ['t16_int_maxsafe', 9007199254740991],
    ['t21_double', 3.14],
    ['t25_bool_true', true],
    ['t27_null', null],
    ['t28_timestamp', '2026-08-24T04:16:09.012207Z'],
    ['t34_array_empty', []],
    ['t35_array_strings', ['a', 'b', 'c']],
    ['t36_array_mixed', ['s', 1, 2.5, true, null]],
    ['t40_map_empty', {}],
    ['t42_map_nested3', { l1: { l2: { l3: 'deep' } } }],
  ])('%s', (id, expected) => {
    expect(value(id)).toEqual(expected)
  })

  it('geoPoint arrives as an object, unchanged', () => {
    expect(value('t30_geopoint')).toEqual({ latitude: 37.5665, longitude: 126.978 })
  })

  it('reference is the full path, not cut off', () => {
    // The console table shows this value shortened to '.../types/t01_string_short'. This is exactly what advanced
    // restores.
    expect(value('t32_reference')).toBe('projects/firexport-test/databases/(default)/documents/types/t01_string_short')
  })

  it('bytes stay a base64 string and are not decoded', () => {
    expect(value('t33_bytes')).toBe('ZmlyZXhwb3J0')
  })

  it('restores a map inside an array (Firestore rejects an array inside an array outright)', () => {
    // Confirmed while seeding: nested arrays are rejected with 400 Nested arrays are not allowed. The array-in-array
    // recursion of valueObjToValue cannot be reached with real data.
    expect(value('t38_array_of_maps')).toEqual([{ k: 'v1' }, { k: 'v2' }])
  })

  it.each([
    ['an int64 beyond MAX_SAFE_INTEGER', 't17_int_beyond_maxsafe', '9007199254740993'],
    ['the same on the negative side', 't18_int_neg_beyond', '-9007199254740993'],
    ['the largest int64', 't19_int64_max', '9223372036854775807'],
  ])('%s: goes out exactly as the text that was seeded (regression)', (_label, id, seeded) => {
    // Before 2026-10-09 these were read with parseInt and became 9007199254740992 / -9007199254740992 /
    // 9223372036854776000 (off by 193), a known bug. Beyond 2^53 the original text is now held with JSON.rawJSON, and
    // parse() of basic makes the same decision.
    expect(JSON.stringify(value(id))).toBe(seeded)
  })
})

describe('the real wire format', () => {
  // These are the properties that the synthetic frame() helper does not reproduce. If they disappeared while someone
  // "tidied up" the fixtures, the tests would stay green even if the parser broke on the real console.
  //
  // One property is **missing** here: a frame split at a chunk boundary. In all five captured sets the chunks end at
  // frame boundaries, so they simply do not have it.
  const chunks = loadFixture('types').chunks

  it('the length prefix is exactly the number of characters of the JSON body that follows', () => {
    let checked = 0

    for (const chunk of chunks) {
      // One chunk can have several frames joined together, so only the first frame is checked.
      const match = chunk.match(/^(\d+)\n/)
      if (!match) continue

      const declared = Number(match[1])
      const body = chunk.slice(match[0].length, match[0].length + declared)

      expect(body).toHaveLength(declared)
      expect(() => JSON.parse(body)).not.toThrow()
      checked += 1
    }

    expect(checked).toBeGreaterThan(0)
  })

  it('documentChange payloads are pretty-printed', () => {
    // The frame() helper makes only compact JSON with JSON.stringify. In the real console only noop is compact, while
    // documentChange/targetChange are indented, so one stream mixes the two formats.
    const hasPretty = chunks.some((chunk) => /\n\s+"documentChange"/.test(chunk))

    expect(hasPretty).toBe(true)
  })

  it('one chunk has several frames joined together', () => {
    const hasMultiple = chunks.some((chunk) => /\]\]\]\d+\n\[\[/.test(chunk))

    expect(hasMultiple).toBe(true)
  })
})
