// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

import {
  JsonMapKeyError,
  createEntityFileWriter,
  jsonEntityText,
  jsonMapKey,
  jsonMapText,
  yamlEntityText,
  yamlText,
} from '../entrypoints/app.content/firestore/util'
import type { FileSink } from '../entrypoints/app.content/firestore/util'

// 2026-10-08: two shapes of `Export to JSON`, a JSON map keyed by document ID and YAML. In both, **a row object is the
// same as an element of the JSON array file**.
//
// YAML is written without a library (yamlEntityText in util.ts). So here it is read with a real parser (the `yaml`
// package, which exists only in the tests) and compared with the values of the JSON file. It is read **in both YAML 1.1
// and 1.2 mode**: 1.1 is the default of PyYAML and of old js-yaml, and it reads `no` and `on` as booleans, `00123` as
// octal and `2026-10-08` as a date. If the values are equal in 1.1, the quoting rules have avoided all of those traps.

const ROWS = [
  { 'Document ID': 'u1', name: 'kim', age: 30 },
  { 'Document ID': 'u2', name: 'lee', age: 31 },
  { 'Document ID': 'u3', name: 'park', age: 32 },
]

function fakeSink() {
  const chunks: string[] = []
  const calls: string[] = []

  const sink: FileSink = {
    write: async (chunk) => {
      chunks.push(chunk)
    },
    close: async () => {
      calls.push('close')
    },
    abort: async () => {
      calls.push('abort')
    },
  }

  return { sink, chunks, calls, text: () => chunks.join('') }
}

/** The values the JSON file would carry, including the rules for toJSON, undefined and NaN. */
function asJson(value: unknown) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * Whether both modes read the same value. 1.1 reads dates as Date (which would not be equal), so the values are
 * compared as they are.
 */
function expectYamlReadsAs(text: string, expected: unknown) {
  expect(YAML.parse(text, { version: '1.2' })).toEqual(expected)
  expect(YAML.parse(text, { version: '1.1' })).toEqual(expected)
}

describe('JSON map (2026-10-08)', () => {
  it('has the same shape as JSON.stringify(map, null, 2), and the values are the elements of the array file as they are, ID column included', () => {
    const text = jsonMapText(ROWS, 'Document ID')
    const map = Object.fromEntries(ROWS.map((row) => [row['Document ID'], row]))

    expect(text).toBe(JSON.stringify(map, null, 2))
    expect(Object.values(JSON.parse(text))).toEqual(JSON.parse(JSON.stringify(ROWS, null, 2)))
    expect(JSON.parse(text).u1).toEqual({ 'Document ID': 'u1', name: 'kim', age: 30 })
  })

  it('the key order is the row order: integer-like keys (`10`, `9`) are not moved to the front, and `__proto__` becomes a key too', () => {
    const rows = [
      { 'Document ID': 'b', v: 1 },
      { 'Document ID': '10', v: 2 },
      { 'Document ID': '9', v: 3 },
      { 'Document ID': '__proto__', v: 4 },
    ]
    const text = jsonMapText(rows, 'Document ID')

    expect([...text.matchAll(/^ {2}"([^"]+)": \{$/gm)].map((match) => match[1])).toEqual(['b', '10', '9', '__proto__'])
    expect(Object.hasOwn(JSON.parse(text), '__proto__')).toBe(true)
  })

  it('a streamed file equals one made in one go: each page is written right away, and without rows it is `{}`', async () => {
    const { sink, text, chunks, calls } = fakeSink()
    const writer = createEntityFileWriter(sink, 'json-map')

    await writer.writePage(ROWS.slice(0, 1))
    await writer.writePage(ROWS.slice(1))

    expect(chunks).toHaveLength(2)

    await writer.finish()

    expect(text()).toBe(jsonMapText(ROWS, 'Document ID'))
    expect(calls).toEqual(['close'])

    const empty = fakeSink()
    const emptyWriter = createEntityFileWriter(empty.sink, 'json-map')
    await emptyWriter.writePage([])
    await emptyWriter.finish()

    expect(empty.text()).toBe('{}')
    expect(jsonMapText([], 'Document ID')).toBe('{}')
  })

  it('the key column can be chosen: `_id` for Mongo, and for `{ $oid }` on advanced the key is its hex value', async () => {
    const rows = [
      { _id: { $oid: '65f0c0ffee0000000000000a' }, n: 1 },
      { _id: 'plain', n: 2 },
      { _id: 7, n: 3 },
      { _id: { region: 'kr', y: 2026 }, n: 4 },
    ]
    const { sink, text } = fakeSink()
    const writer = createEntityFileWriter(sink, 'json-map', { flatten: false, mapKey: '_id' })

    await writer.writePage(rows)
    await writer.finish()

    // Checked in the order of the file: the object `JSON.parse` makes moves integer-like keys (`7`) to the front.
    expect(
      [...text().matchAll(/^ {2}("(?:[^"\\]|\\.)*"): \{$/gm)].map((match) => JSON.parse(match[1] as string)),
    ).toEqual(['65f0c0ffee0000000000000a', 'plain', '7', '{"region":"kr","y":2026}'])
    expect(JSON.parse(text())['65f0c0ffee0000000000000a']).toEqual(rows[0])
  })

  it('throws missing when the key column is absent or null, and duplicate when a key repeats an earlier row: no document is lost by writing the same key twice', () => {
    const error = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        return e
      }

      return null
    }

    const missing = error(() => jsonMapText([{ 'Document ID': 'a' }, { name: 'no id' }], 'Document ID'))
    const nullKey = error(() => jsonMapText([{ 'Document ID': null }], 'Document ID'))
    const duplicate = error(() => jsonMapText([{ 'Document ID': 'a' }, { 'Document ID': 'a' }], 'Document ID'))

    expect(missing).toBeInstanceOf(JsonMapKeyError)
    expect((missing as JsonMapKeyError).reason).toBe('missing')
    expect((nullKey as JsonMapKeyError).reason).toBe('missing')
    expect((duplicate as JsonMapKeyError).reason).toBe('duplicate')
    // A number key with the same text as a bare ID is the same key too: in a JSON object it overwrites the same place.
    expect((error(() => jsonMapText([{ _id: 7 }, { _id: '7' }], '_id')) as JsonMapKeyError).reason).toBe('duplicate')
  })

  it('the streaming side also catches keys that collide across page boundaries', async () => {
    const { sink } = fakeSink()
    const writer = createEntityFileWriter(sink, 'json-map')

    await writer.writePage([{ 'Document ID': 'a' }])
    await expect(writer.writePage([{ 'Document ID': 'a' }])).rejects.toMatchObject({
      name: 'JsonMapKeyError',
      reason: 'duplicate',
    })
  })

  it('jsonMapKey: text as is, and paths as they are too (`/…` for collection groups and Enterprise Native)', () => {
    expect(jsonMapKey({ 'Document ID': '/users/u1/orders/o9' }, 'Document ID')).toBe('/users/u1/orders/o9')
    expect(jsonMapKey({ 'Document ID': '' }, 'Document ID')).toBe('')
    expect(jsonMapKey({ name: 'x' }, 'Document ID')).toBeNull()
    expect(jsonMapKey({ _id: { $oid: 'ab', extra: 1 } }, '_id')).toBe('{"$oid":"ab","extra":1}')
  })
})

describe('YAML (2026-10-08)', () => {
  it('one item is one row: block style, two-space indentation, a final line break', () => {
    expect(
      yamlEntityText({ 'Document ID': 'u1', name: '김철수', tags: ['a', 'b'], address: { city: 'Seoul' }, none: {} }),
    ).toBe(
      [
        '- Document ID: u1',
        '  name: 김철수',
        '  tags:',
        '    - a',
        '    - b',
        '  address:',
        '    city: Seoul',
        '  none: {}',
        '',
      ].join('\n'),
    )
  })

  it('text that would become another type without quotes gets double quotes: document IDs, zip codes, ISO times, boolean words', () => {
    const row = {
      'Document ID': '00123',
      answer: 'no',
      on: 'On',
      exponent: 'e0',
      exponentSigned: 'E-5',
      empty: '',
      tilde: '~',
      at: '2026-10-08T00:00:00.000Z',
      hex: '0x1F',
      exp: '1e3',
      colon: 'a: b',
      hash: 'a #b',
      dash: '- x',
      trailing: 'x ',
      multiline: 'a\nb',
      quote: 'he said "hi"',
    }
    const text = yamlEntityText(row)

    expect(text).toContain('- Document ID: "00123"\n')
    expect(text).toContain('  answer: "no"\n')
    expect(text).toContain('  "on": "On"\n')
    expect(text).toContain('  at: "2026-10-08T00:00:00.000Z"\n')
    expect(text).toContain('  multiline: "a\\nb"\n')
    expectYamlReadsAs(text, [row])
  })

  it('keys come in the order the row gives them: integer-like names do not move before Document ID', () => {
    const row = new Proxy({ 'Document ID': 'u1', 10: 'ten', 2: 'two', b: { 7: 1 } } as Record<string, unknown>, {
      ownKeys: () => ['Document ID', '2', '10', 'b'],
    })

    expect(yamlEntityText(row)).toBe('- Document ID: u1\n  "2": two\n  "10": ten\n  b:\n    "7": 1\n')
  })

  it('numbers: exponent notation gets a decimal point so that YAML 1.1 reads it as a float too', () => {
    const row = { big: 1e21, tiny: 5e-7, neg: -2.5e30, int: 42, float: 0.1, zero: 0 }
    const text = yamlEntityText(row)

    expect(text).toContain('- big: 1.0e+21\n')
    expect(text).toContain('  tiny: 5.0e-7\n')
    expect(text).toContain('  neg: -2.5e+30\n')
    expectYamlReadsAs(text, [row])
  })

  it('what YAML treats as a line break or does not accept is written as \\u even inside quotes, and the value read is the same', () => {
    const row = { text: 'a\u2028b\u2029c\u0085d\u007fe\u009ff\ufeffg\ufffeh\uffffi\tj' }
    const text = yamlEntityText(row)

    expect(text).toBe('- text: "a\\u2028b\\u2029c\\u0085d\\u007fe\\u009ff\\ufeffg\\ufffeh\\uffffi\\tj"\n')
    expectYamlReadsAs(text, [row])
  })

  it('a key longer than 1024 characters is written as an explicit key (`? key`): the limit of implicit keys', () => {
    const long = 'k'.repeat(1200)
    const row = { [long]: 'v', nested: { [long]: [1, 2] } }
    const text = yamlEntityText(row)

    expect(text).toContain(`- ? ${long}\n  : v\n`)
    expect(text).toContain(`    ? ${long}\n    :\n      - 1\n`)
    expectYamlReadsAs(text, [row])
  })

  it('arrays and maps inside arrays, empty ones, null and booleans: the same values as the JSON file whatever the shape', () => {
    const row = {
      grid: [
        [1, 2],
        [3, [4, []]],
      ],
      people: [{ name: 'a', tags: [] }, {}, { deep: { x: null, y: true, z: false } }],
      emptyList: [],
      when: new Date('2026-10-08T01:02:03.000Z'),
      skipped: undefined,
      nan: Number.NaN,
    }

    expectYamlReadsAs(yamlEntityText(row), [asJson(row)])
  })

  it('a streamed file equals one made in one go: without rows it is the empty list `[]`', async () => {
    const { sink, text, chunks, calls } = fakeSink()
    const writer = createEntityFileWriter(sink, 'yaml')

    await writer.writePage(ROWS.slice(0, 2))
    await writer.writePage(ROWS.slice(2))

    expect(chunks).toHaveLength(2)

    await writer.finish()

    expect(text()).toBe(yamlText(ROWS))
    expect(calls).toEqual(['close'])
    expectYamlReadsAs(text(), JSON.parse(JSON.stringify(ROWS)))

    const empty = fakeSink()
    const emptyWriter = createEntityFileWriter(empty.sink, 'yaml')
    await emptyWriter.writePage([])
    await emptyWriter.finish()

    expect(empty.text()).toBe('[]\n')
    expectYamlReadsAs(empty.text(), [])
  })

  it('one item read back equals one element of the JSON file', () => {
    for (const row of ROWS) {
      expectYamlReadsAs(yamlEntityText(row), [JSON.parse(jsonEntityText(row))])
    }
  })

  it('the parser mode really is 1.1: it reads unquoted `no` and `00123` as a boolean and octal (confirms that this suite can see the traps)', () => {
    expect(YAML.parse('a: no\nb: 00123\n', { version: '1.1' })).toEqual({ a: false, b: 83 })
  })

  it('400 random rows: keys and values mixed with tricky characters are read back unchanged in both modes', () => {
    // Random numbers with a fixed seed (mulberry32): on a failure the same input comes out again.
    let seed = 20261008
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = seed
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)] as T
    const TOKENS = [
      'a',
      'Z',
      '_',
      ' ',
      '  ',
      '-',
      '.',
      '/',
      ':',
      ': ',
      '#',
      ' #',
      '?',
      '!',
      '&',
      '*',
      '|',
      '>',
      '%',
      '@',
      '`',
      '"',
      "'",
      '\\',
      ',',
      '[',
      ']',
      '{',
      '}',
      '\n',
      '\t',
      '\r',
      '0',
      '7',
      '00',
      '0x',
      '0o',
      'e',
      'E',
      '+',
      '1e3',
      '.inf',
      '.nan',
      '~',
      'yes',
      'No',
      'ON',
      'off',
      'y',
      'N',
      'true',
      'False',
      'null',
      'NULL',
      '2026-10-08',
      'T01:02:03Z',
      '1:20',
      '<<',
      '=',
      '한글',
      'é',
      'ß',
      '🔥',
      '\u2028',
      '\u2029',
      '\u0085',
      '\u007f',
      ' ',
      '\ufeff',
      '\u200b',
      '́',
    ]
    const text = () => Array.from({ length: Math.floor(random() * 5) }, () => pick(TOKENS)).join('')
    const number = () =>
      pick([
        () => Math.floor(random() * 2000) - 1000,
        () => (random() - 0.5) * 10 ** Math.floor(random() * 50 - 25),
        () => 2 ** 53 - 1,
        () => 1e21 * random(),
        () => 0,
      ])()
    const value = (depth: number): unknown => {
      const kind = Math.floor(random() * (depth > 2 ? 4 : 6))

      if (kind === 0) return text()
      if (kind === 1) return number()
      if (kind === 2) return pick([true, false, null])
      if (kind === 3) return pick([[], {}, ''])
      if (kind === 4) return Array.from({ length: Math.floor(random() * 4) }, () => value(depth + 1))

      return Object.fromEntries(Array.from({ length: Math.floor(random() * 4) }, () => [text(), value(depth + 1)]))
    }
    const rows = Array.from({ length: 400 }, (_, index) => ({
      'Document ID': `${text()}${index}`,
      ...Object.fromEntries(Array.from({ length: 1 + Math.floor(random() * 5) }, () => [text(), value(0)])),
    }))

    expectYamlReadsAs(yamlText(rows), asJson(rows))
  })
})
