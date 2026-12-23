import { describe, expect, it } from 'vitest'

import { firstShapes, orderedShapes, schemaPrompt } from '../entrypoints/app.content/firestore/schema/prompt'
import type { StoredCollection, StoredSchema } from '../entrypoints/app.content/firestore/schema/store'
import { MESSAGES } from '../utils/i18n/messages'

// **This is a regression test.** Script stage 4 (2026-12-16): the structure lines included in the question
// (firestore/schema/prompt.ts).
// What it protects: one line per collection, `- path shape: field(type|type → reference)`; only the path if the fields
// are unknown; the ones to include first (the open collection, the collections named in the request), then from the
// most recently seen; groups with unknown paths in one line at the very end; lines dropped from the end above the
// limit; no blank lines and no backticks (in the header lines of the 9 languages too). A collection with no documents
// and only subcollections says so (2026-12-17: when it did not, Gemini looped over the parents with `get()` and "the
// number of workers per specialty" was an empty object).
// 2026-12-18: a field missing in some documents says so (`where` leaves those documents out), and a map whose keys are
// values (`staff.Seoul`) is folded into `staff.{key}` with example keys (Gemini had written code that added up only the
// keys it saw).

const KO = {
  structure: MESSAGES.ko.jsQuery.gemini.prompt.structure,
  groups: MESSAGES.ko.jsQuery.gemini.prompt.groups,
  noDocuments: MESSAGES.ko.jsQuery.gemini.prompt.noDocuments,
  missing: MESSAGES.ko.jsQuery.gemini.prompt.missing,
  keyedMap: MESSAGES.ko.jsQuery.gemini.prompt.keyedMap,
}

const SCHEMA: StoredSchema = {
  v: 1,
  u: 300,
  c: {
    users: {
      s: 300,
      a: 100,
      d: 300,
      f: { name: ['s', 300], age: ['id', 300], address: ['m', 300], 'address.city': ['s', 300] },
    },
    'users/{id}/orders': {
      s: 200,
      a: 100,
      d: 200,
      f: {
        total: ['d', 200],
        user: ['r', 200, 'users'],
        'items[]': ['m', 200],
        items: ['a', 200],
        'items[].sku': ['s', 200],
      },
    },
    logs: { s: 100, a: 100 },
  },
  g: { events: 100, users: 100 },
}

describe('schemaPrompt', () => {
  it('the header line, then one line per collection: most recently seen first, fields in path order, an arrow for references, only the path when fields are unknown, unknown groups at the end', () => {
    expect(schemaPrompt(SCHEMA, { words: KO })).toEqual({
      lines: [
        KO.structure,
        '- users: address(map), address.city(string), age(integer|double), name(string)',
        '- users/{id}/orders: items(array), items[] (map), items[].sku(string), total(double), user(reference → users)',
        '- logs',
        '- 경로를 모르는 컬렉션 그룹: events',
      ],
      collections: 3,
    })
  })

  it('puts the ones to include first at the front', () => {
    expect(orderedShapes(SCHEMA, ['logs', 'nope'])).toEqual(['logs', 'users', 'users/{id}/orders'])
  })

  it('drops lines from the end above the limit, and with only the header line left the number of included collections is 0', () => {
    const header = KO.structure.length
    const first = '- users: address(map), address.city(string), age(integer|double), name(string)'.length

    expect(schemaPrompt(SCHEMA, { words: KO, limit: header + 1 + first + 5 })).toMatchObject({ collections: 1 })
    expect(schemaPrompt(SCHEMA, { words: KO, limit: header + 3 })).toEqual({ lines: [KO.structure], collections: 0 })
  })

  it('gives no lines when there is nothing to include', () => {
    expect(schemaPrompt({ v: 1, u: 0, c: {} }, { words: KO })).toEqual({ lines: [], collections: 0 })
  })

  it.each<[string, StoredCollection, boolean]>([
    ['documents were looked for and there were none', { s: 200, a: 100, e: 200 }, true],
    [
      'the documents seen earlier were all deleted, so the fields are left out too',
      { s: 200, a: 1, d: 100, e: 200, f: { name: ['s', 100] } },
      true,
    ],
    ['a document was seen after there were none', { s: 300, a: 100, d: 300, e: 200 }, false],
    ['a document was seen in the same minute', { s: 200, a: 100, d: 200, e: 200 }, false],
    [
      'a document with only some of the fields was seen after there were none (select)',
      { s: 300, a: 100, e: 200, f: { name: ['s', 300] } },
      false,
    ],
    ['not looked for yet', { s: 200, a: 100 }, false],
  ])('a collection with no documents and only subcollections: %s', (_what, parent, isMarked) => {
    const { lines } = schemaPrompt(
      { v: 1, u: 1, c: { specialties: parent, 'specialties/{id}/workers': { s: 1, a: 1, f: { name: ['s', 1] } } } },
      { words: KO },
    )

    expect(lines[1] === '- specialties (문서 없이 하위 컬렉션만 있음)').toBe(isMarked)
    expect(lines[1]).toMatch(/^- specialties/)
    expect(lines[2]).toBe('- specialties/{id}/workers: name(string)')
  })

  it('does not add the words when what is below is unknown: a collection that only shares the start of the name is not below it', () => {
    const { lines } = schemaPrompt(
      { v: 1, u: 1, c: { logs: { s: 2, a: 1, e: 2 }, 'logs2/{id}/items': { s: 1, a: 1 } } },
      { words: KO },
    )

    expect(lines).toEqual([KO.structure, '- logs', '- logs2/{id}/items'])
  })

  it('leaves out paths, fields and references that contain a backtick', () => {
    const lines = schemaPrompt(
      {
        v: 1,
        u: 1,
        c: { 'a`b': { s: 1, a: 1 }, ok: { s: 1, a: 1, f: { 'x`y': ['s', 1], ref: ['r', 1, 'c`d'] } } },
        g: { 'e`f': 1 },
      },
      { words: KO },
    ).lines

    expect(lines).toEqual([KO.structure, '- ok: ref(reference)'])
  })

  it('leaves out what the console would remove when rendering Markdown (links, HTML, character references, numbered lists), and puts a space before the type of an array element', () => {
    const lines = schemaPrompt(
      {
        v: 1,
        u: 1,
        c: {
          '2024. logs': { s: 9, a: 1 },
          'a<b': { s: 8, a: 1 },
          ok: {
            s: 7,
            a: 1,
            f: {
              tags: ['a', 1],
              'tags[]': ['i', 1],
              '"x[y](z)"': ['s', 1],
              '"<b>"': ['s', 1],
              '"R&D"': ['s', 1],
              ref: ['r', 1, 'p&q'],
            },
          },
        },
        g: { 'e](f': 1, 'g<h': 1, kept_group: 1 },
      },
      { words: KO },
    ).lines

    expect(lines).toEqual([
      KO.structure,
      '- ok: ref(reference), tags(array), tags[] (integer)',
      '- 경로를 모르는 컬렉션 그룹: kept_group',
    ])
  })

  it.each(Object.keys(MESSAGES) as (keyof typeof MESSAGES)[])(
    '%s: no backticks or line breaks in the header line, the group line and the words for no documents',
    (locale) => {
      const words = MESSAGES[locale].jsQuery.gemini.prompt
      const text = [words.structure, words.groups('a, b'), words.noDocuments].join('|')

      expect(text).not.toContain('`')
      expect(text).not.toContain('\n')
      expect(words.structure).toContain('{id}')
    },
  )
})

describe('schemaPrompt: missing fields and maps whose keys are values', () => {
  const line = (f: StoredCollection['f']) =>
    schemaPrompt({ v: 1, u: 1, c: { c: { s: 1, a: 1, d: 1, w: 1, f } } }, { words: KO }).lines[1]

  it('marks a field missing in some documents, and lists several types in FIELD_TYPES order', () => {
    expect(line({ deleted: ['b?', 1], price: ['nsi?', 1], name: ['s', 1] })).toBe(
      `- c: deleted(boolean, ${KO.missing}), name(string), price(string|integer|null, ${KO.missing})`,
    )
  })

  it('folds into {key} with up to five example keys when there are more than three keys below and all are missing in some documents', () => {
    expect(
      line({
        staff: ['m', 1],
        'staff.Seoul': ['i?', 1],
        'staff.Busan': ['i?', 1],
        'staff.Daegu': ['i?', 1],
        'staff.Gwangju': ['id?', 1],
        'staff.Jeju': ['i?', 1],
        'staff.Incheon': ['i?', 1],
        name: ['s', 1],
      }),
    ).toBe(
      `- c: name(string), staff(map, ${KO.keyedMap('Seoul, Busan, Daegu, Gwangju, Jeju …')}), staff.{key}(integer|double)`,
    )
  })

  it('does not fold three or fewer keys or keys that are always present, but above 30 it folds even those always present', () => {
    const few = line({ m: ['m', 1], 'm.a': ['s?', 1], 'm.b': ['s?', 1], 'm.c': ['s?', 1] })
    const fixed = line({ m: ['m', 1], 'm.a': ['s', 1], 'm.b': ['s', 1], 'm.c': ['s', 1], 'm.d': ['s?', 1] })
    const many = Object.fromEntries([['m', ['m', 1]], ...Array.from({ length: 31 }, (_, i) => [`m.k${i}`, ['s', 1]])])

    expect(few).toContain('m.a(string, ')
    expect(fixed).toContain('m.a(string)')
    expect(line(many)).toBe(`- c: m(map, ${KO.keyedMap('k0, k1, k2, k3, k4 …')}), m.{key}(string)`)
  })

  it('merges the fields below folded keys too, and folds a map inside a map', () => {
    expect(
      line({
        byDay: ['m', 1],
        ...Object.fromEntries(
          ['d1', 'd2', 'd3', 'd4'].flatMap((day) => [
            [`byDay.${day}`, ['m?', 1]],
            [`byDay.${day}.count`, ['i', 1]],
            [`byDay.${day}.note`, ['s?', 1]],
          ]),
        ),
      }),
    ).toBe(
      `- c: byDay(map, ${KO.keyedMap('d1, d2, d3, d4')}), byDay.{key}(map), byDay.{key}.count(integer), byDay.{key}.note(string, ${KO.missing})`,
    )
  })
})

describe('firstShapes', () => {
  it('the shape of the open collection, then the collections whose ID appears as a word in the request, even with a Korean particle attached', () => {
    expect(firstShapes(SCHEMA, { entered: 'users/u1/orders', request: 'logs에서 어제 것만' })).toEqual([
      'users/{id}/orders',
      'logs',
    ])
  })

  it('does not match an ID inside another word, and treats / in a path as a boundary', () => {
    expect(firstShapes(SCHEMA, { entered: null, request: 'superusers and catalogs' })).toEqual([])
    expect(firstShapes(SCHEMA, { entered: '', request: 'count USERS/orders' })).toEqual(['users', 'users/{id}/orders'])
  })
})
