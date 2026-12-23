import { describe, expect, it } from 'vitest'
import { FLATTEN_COLUMN_LIMIT } from '../utils/exportOptions'
import { entitiesToCsv } from '../entrypoints/app.content/firestore/util'

// This file is a characterization test that pins the current behavior.
// The 'known bug' cases below record "how it behaves now", not "the correct behavior".
// To fix the behavior, change this test in the same commit and state that you changed it.
//
// **Exception: the two describes 'union of columns' and 'flattening maps and arrays' are regression tests**
// (2026-09-23, csv.ts). The first fixed a known bug that used to be here ('columns shift when rows have different
// keys'), and the expected values of its two cases were **changed**. The old expected values are kept in the comment
// inside the describe.

describe('entitiesToCsv', () => {
  it('builds the header from the keys of the first document and appends each row as is', () => {
    const csv = entitiesToCsv([
      { id: 'a', name: 'kim' },
      { id: 'b', name: 'lee' },
    ])

    expect(csv).toBe('"id","name"\n"a","kim"\n"b","lee"')
  })

  it('gives an empty string when there are no documents to export (same as the JSON export)', () => {
    expect(entitiesToCsv([])).toBe('')
  })

  it('puts no line break after the last line', () => {
    expect(entitiesToCsv([{ a: 1 }]).endsWith('\n')).toBe(false)
  })

  describe('union of columns (regression: known bug fixed on 2026-09-23)', () => {
    // Before: the header was built from the keys of entities[0] and each row was written by position with
    // Object.values(). The first case gave '"a","b"\n"1","2"\n"3"' (b=3 was pulled under a), the second
    // '"a","b"\n"1","2"\n"3","4"'. It really happened, because scrapTable skips subcollection cells row by row and the
    // console can have different columns on each page.
    it('a row without a key has an empty cell there: values are not pulled into the next column', () => {
      expect(entitiesToCsv([{ a: 1, b: 2 }, { b: 3 }])).toBe('"a","b"\n"1","2"\n"","3"')
    })

    it('values of a row with a different key order go into their own columns', () => {
      expect(
        entitiesToCsv([
          { a: 1, b: 2 },
          { b: 3, a: 4 },
        ]),
      ).toBe('"a","b"\n"1","2"\n"4","3"')
    })

    it('a key first seen in a later row goes right after the key before it in that row, not at the end', () => {
      // The name cell of the first row is missing because it is a subcollection button. The console's column order (ID,
      // name, age) has to come out as is.
      expect(
        entitiesToCsv([
          { 'Document ID': 'u1', age: 30 },
          { 'Document ID': 'u2', name: 'lee', age: 31 },
        ]),
      ).toBe('"Document ID","name","age"\n"u1","","30"\n"u2","lee","31"')
    })

    it('without a known key before it, a key goes before the next known key, and without one of those at the end', () => {
      expect(entitiesToCsv([{ b: 1 }, { a: 2, b: 3 }])).toBe('"a","b"\n"","1"\n"2","3"')
      expect(entitiesToCsv([{ a: 1 }, { z: 2 }])).toBe('"a","z"\n"1",""\n"","2"')
    })

    it('when every row has the same keys in the same order, not a byte differs from before', () => {
      const rows = [
        { 'Document ID': 'u1', name: 'kim', age: 30 },
        { 'Document ID': 'u2', name: 'lee', age: 31 },
      ]
      // Built by hand with the old rule (keys of the first row + position).
      const legacy = [
        '"Document ID","name","age"',
        ...rows.map((row) =>
          Object.values(row)
            .map((value) => `"${value}"`)
            .join(','),
        ),
      ].join('\n')

      expect(entitiesToCsv(rows)).toBe(legacy)
    })

    it('a missing cell and an empty string cell look the same, just as the console draws a missing field as an empty cell', () => {
      expect(entitiesToCsv([{ a: '', b: 1 }, { b: 2 }])).toBe('"a","b"\n"","1"\n"","2"')
    })
  })

  describe('flattening maps and arrays (regression: 2026-09-23, opt-in only)', () => {
    const flatten = { flatten: true }

    it('off (the default) is one JSON cell, as before', () => {
      expect(entitiesToCsv([{ m: { x: 1 } }])).toBe('"m"\n"{""x"":1}"')
      expect(entitiesToCsv([{ m: { x: 1 } }], { flatten: false })).toBe('"m"\n"{""x"":1}"')
    })

    it('maps become dot-notation columns and arrays numbered columns, all the way in', () => {
      expect(entitiesToCsv([{ id: 'a', m: { x: 1, y: { z: 'deep' } }, t: ['p', { k: true }] }], flatten)).toBe(
        '"id","m.x","m.y.z","t.0","t.1.k"\n"a","1","deep","p","true"',
      )
    })

    it('a geopoint on advanced (map shape) is two columns, latitude and longitude', () => {
      expect(entitiesToCsv([{ loc: { latitude: 37.5, longitude: 127 } }], flatten)).toBe(
        '"loc.latitude","loc.longitude"\n"37.5","127"',
      )
    })

    it('numbered columns stay in order even when the array length differs per row', () => {
      expect(entitiesToCsv([{ t: ['a'] }, { t: ['b', 'c', 'd'] }, { t: ['e', 'f'] }], flatten)).toBe(
        '"t.0","t.1","t.2"\n"a","",""\n"b","c","d"\n"e","f",""',
      )
    })

    it('empty maps, empty arrays and bare values stay in the cell of the field itself, told apart from "missing"', () => {
      expect(entitiesToCsv([{ m: { x: 1 } }, { m: {} }, { m: 'none' }, { m: [] }, {}], flatten)).toBe(
        '"m.x","m"\n"1",""\n"","{}"\n"","none"\n"","[]"\n"",""',
      )
    })

    it("when the other rows are only ones the console drew as empty cells (`''`), the field's own column is left out: no always-empty column tags along", () => {
      // Measured (2026-09-23, fx_types advanced): when only one document had the map, that cell was '' in the other 22
      // rows, and with the old rule a f_map column, empty in all 22 rows, appeared next to f_map.k.
      expect(
        entitiesToCsv(
          [
            { id: 'a', m: '' },
            { id: 'b', m: { x: 1 } },
          ],
          flatten,
        ),
      ).toBe('"id","m.x"\n"a",""\n"b","1"')
    })

    it('a field that was never flattened keeps its column even when it is always empty, the same as the file with flattening off', () => {
      expect(entitiesToCsv([{ id: 'a', note: '' }], flatten)).toBe('"id","note"\n"a",""')
    })

    it('null and an inner null are the text "null" (the same rule as for cells that are not flattened)', () => {
      expect(entitiesToCsv([{ m: { x: null } }, { m: null }], flatten)).toBe('"m.x","m"\n"null",""\n"","null"')
    })

    it('columns stay separate even when names collide: a field with a dot and a map key', () => {
      expect(entitiesToCsv([{ 'a.b': 'field', a: { b: 'nested' } }], flatten)).toBe('"a.b","a.b"\n"field","nested"')
    })

    it(`when one field exceeds ${FLATTEN_COLUMN_LIMIT} columns, only that field goes back to one JSON cell in every row`, () => {
      const wide = Object.fromEntries(Array.from({ length: FLATTEN_COLUMN_LIMIT + 1 }, (_, i) => [`k${i}`, i]))
      const csv = entitiesToCsv(
        [
          { id: 'a', wide: { k0: 0 }, small: { x: 1 } },
          { id: 'b', wide, small: { x: 2 } },
        ],
        flatten,
      )
      const [header, first, second] = csv.split('\n')

      expect(header).toBe('"id","wide","small.x"')
      expect(first).toBe('"a","{""k0"":0}","1"')
      expect(second?.startsWith('"b","{""k0"":0,""k1"":1,')).toBe(true)
    })

    it(`exactly ${FLATTEN_COLUMN_LIMIT} columns are flattened`, () => {
      const exact = Object.fromEntries(Array.from({ length: FLATTEN_COLUMN_LIMIT }, (_, i) => [`k${i}`, i]))
      const [header] = entitiesToCsv([{ exact }], flatten).split('\n')

      expect(header?.split(',')).toHaveLength(FLATTEN_COLUMN_LIMIT)
    })

    it('flattened pieces go through RFC 4180 escaping too', () => {
      expect(entitiesToCsv([{ m: { 'q"k': 'he said "hi"' } }], flatten)).toBe('"m.q""k"\n"he said ""hi"""')
    })
  })

  describe('rules for converting values to strings', () => {
    it('null becomes the string "null"', () => {
      expect(entitiesToCsv([{ v: null }])).toBe('"v"\n"null"')
    })

    it('a map is serialized as JSON', () => {
      expect(entitiesToCsv([{ v: { x: 1 } }])).toBe('"v"\n"{""x"":1}"')
    })

    it('an array is serialized as JSON', () => {
      expect(entitiesToCsv([{ v: [1, 'a'] }])).toBe('"v"\n"[1,""a""]"')
    })

    it('undefined becomes the string "undefined"', () => {
      expect(entitiesToCsv([{ v: undefined }])).toBe('"v"\n"undefined"')
    })

    it('Infinity becomes "Infinity" (unlike the JSON export, where it becomes null)', () => {
      expect(entitiesToCsv([{ v: Number.POSITIVE_INFINITY }])).toBe('"v"\n"Infinity"')
    })

    it('known bug: for a Date even the quotes added by JSON.stringify are escaped, giving triple quotes', () => {
      const csv = entitiesToCsv([{ v: new Date('2024-01-01T00:00:00.000Z') }])
      expect(csv).toBe('"v"\n"""2024-01-01T00:00:00.000Z"""')
    })
  })

  describe('RFC 4180 escaping', () => {
    it('doubles double quotes', () => {
      expect(entitiesToCsv([{ v: 'he said "hi"' }])).toBe('"v"\n"he said ""hi"""')
    })

    it('a value with a comma stays one field', () => {
      expect(entitiesToCsv([{ v: 'a,b' }])).toBe('"v"\n"a,b"')
    })

    it('a value with a line break stays inside its quotes as is', () => {
      expect(entitiesToCsv([{ v: 'line1\nline2' }])).toBe('"v"\n"line1\nline2"')
    })

    it('an empty string becomes an empty pair of quotes', () => {
      expect(entitiesToCsv([{ v: '' }])).toBe('"v"\n""')
    })

    it('header names are escaped too', () => {
      expect(entitiesToCsv([{ 'a"b': 1 }])).toBe('"a""b"\n"1"')
    })
  })
})
