/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dataRouteIndex,
  databaseIdOfConsoleUrl,
  disasterRecoveryHref,
  exportToCsv,
  exportToJson,
  exportToJsonLines,
  exportToTextFile,
  firestoreConfigFileName,
} from '../entrypoints/app.content/firestore/util'

// This is a regression test. It is not a characterization test: it asserts the correct behavior.
//
// CSV used to go out without a BOM. Without one, Windows Excel reads the file with the system's legacy code page (cp949
// for ko-KR), so every Korean value turned into mojibake. The bytes are correct UTF-8, so users wrongly concluded that
// the extension had corrupted their data.
//
// JSON must not get one. RFC 8259 forbids it, and JSON.parse throws when it is there. That this asymmetry is intended
// is pinned here as well.
//
// `exportToJsonLines` (JSON Lines) of 2026-10-08 is on the JSON side too: no BOM, and each line is one JSON value.
//
// `exportToTextFile` of 2026-09-30 (`firestore.rules` for Firestore rules) is on the JSON side too: it is source text
// the firebase CLI reads, so neither a BOM nor a line break is added. The name of that file (`firestoreConfigFileName`)
// and the rule for reading the database in the name from the URL (`databaseIdOfConsoleUrl`) are pinned here as well.

const BOM = '\ufeff'

/** setup.ts replaces URL.createObjectURL with vi.fn. This reads back the Blob passed to it. */
function capturedBlob() {
  const [blob] = vi.mocked(URL.createObjectURL).mock.calls.at(-1) ?? []

  if (!(blob instanceof Blob)) {
    throw new Error('no blob captured')
  }

  return blob
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('exportToCsv', () => {
  it('puts a BOM at the very start', async () => {
    exportToCsv([{ name: '김철수' }])

    const text = await capturedBlob().text()

    expect(text.startsWith(BOM)).toBe(true)
    expect(text).toBe(`${BOM}"name"\n"김철수"`)
  })

  it('without the BOM it is the original CSV: the content is untouched', async () => {
    exportToCsv([
      { id: 'a', v: 'x,y' },
      { id: 'b', v: 'he said "hi"' },
    ])

    const text = await capturedBlob().text()

    expect(text.slice(1)).toBe('"id","v"\n"a","x,y"\n"b","he said ""hi"""')
  })

  it('an empty result gets a BOM too', async () => {
    exportToCsv([])

    await expect(capturedBlob().text()).resolves.toBe(BOM)
  })

  it('states the charset in the MIME type', () => {
    exportToCsv([{ a: 1 }])

    expect(capturedBlob().type).toBe('text/csv;charset=utf-8')
  })

  it('a timestamp cell of the Korean console is non-ASCII even when the data is ASCII', async () => {
    // The basic export puts out the strings the console drew as they are. Because of this one column, users of the
    // Korean console need the BOM even when their data contains no Korean.
    exportToCsv([{ createdAt: '2026년 8월 24일 오후 1시 16분 9초 UTC+9' }])

    const text = await capturedBlob().text()

    expect(text.startsWith(BOM)).toBe(true)
    expect(text).toContain('2026년 8월 24일')
  })
})

describe('exportToJson', () => {
  it('adds no BOM: with one, JSON.parse throws', async () => {
    exportToJson([{ name: '김철수' }])

    const text = await capturedBlob().text()

    expect(text.startsWith(BOM)).toBe(false)
    expect(() => JSON.parse(text)).not.toThrow()
    expect(JSON.parse(text)).toEqual([{ name: '김철수' }])
  })
})

describe('exportToJsonLines (2026-10-08)', () => {
  it('has no BOM and one JSON value per line: the lines read back equal the elements of the JSON array', async () => {
    const rows = [
      { name: '김철수', tags: ['a'] },
      { name: 'lee', n: 1 },
    ]

    exportToJsonLines(rows)

    const text = await capturedBlob().text()

    expect(text.startsWith(BOM)).toBe(false)
    expect(text).toBe('{"name":"김철수","tags":["a"]}\n{"name":"lee","n":1}\n')
    expect(
      text
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line)),
    ).toEqual(rows)
  })

  it('the MIME type is application/jsonl, and without a name the extension is .jsonl', () => {
    const names: string[] = []

    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })

    exportToJsonLines([{ a: 1 }])
    exportToJsonLines([{ a: 1 }], 'firexport_1.jsonl')

    expect(capturedBlob().type).toBe('application/jsonl')
    expect(names).toHaveLength(2)
    expect(names[0]).toMatch(/^firexport_\d+\.jsonl$/)
    expect(names[1]).toBe('firexport_1.jsonl')
  })
})

describe('exportToTextFile (2026-09-30)', () => {
  it('is exactly the text it was given: neither a BOM nor a final line break is added (Korean, tabs and \\n without CRLF stay as they are)', async () => {
    const rules = "rules_version = '2';\n\n// 한글 주석\tand a tab\nservice cloud.firestore {\n}"

    exportToTextFile(rules, 'firestore.rules')

    const text = await capturedBlob().text()

    expect(text).toBe(rules)
    expect(text.startsWith(BOM)).toBe(false)
  })

  it('the MIME type defaults to text/plain;charset=utf-8 and can be given', () => {
    exportToTextFile('x', 'firestore.rules')
    expect(capturedBlob().type).toBe('text/plain;charset=utf-8')

    exportToTextFile('{}', 'firestore.indexes.json', 'application/json')
    expect(capturedBlob().type).toBe('application/json')
  })

  it('downloads under the file name it was given', () => {
    const names: string[] = []

    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })

    exportToTextFile('x', 'firestore.orders.rules')

    expect(names).toEqual(['firestore.orders.rules'])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test')
  })
})

describe('dataRouteIndex: the data segment of the data tab is found by position, not by name (regression, 2026-10-06)', () => {
  // Five places used to do `indexOf('data')` or `includes('data')`; when the database ID was `data`, they picked the
  // database segment.
  const at = (href: string) => {
    const segments = new URL(href).pathname.split('/')
    const index = dataRouteIndex(segments)

    return index === -1 ? null : segments.slice(index).join('/')
  }
  const PROJECT = 'https://console.firebase.google.com/project/demo'

  it.each([
    [`${PROJECT}/firestore/databases/-default-/data/~2Fusers~2Fu1`, 'data/~2Fusers~2Fu1'],
    [`${PROJECT}/firestore/databases/data/data/~2Fusers~2Fu1`, 'data/~2Fusers~2Fu1'],
    [`${PROJECT}/firestore/databases/data/data`, 'data'],
    ['https://console.firebase.google.com/u/1/project/demo/firestore/databases/data/data/~2Fusers', 'data/~2Fusers'],
    [`${PROJECT}/firestore/databases/project/data/~2Fp`, 'data/~2Fp'],
    [`${PROJECT}/firestore/databases/databases/data/~2Fd`, 'data/~2Fd'],
  ])('%s → %s', (href, rest) => {
    expect(at(href)).toBe(rest)
  })

  it.each([
    [`${PROJECT}/firestore/databases/data/rules`, 'the rules tab of a database named data'],
    [`${PROJECT}/firestore/databases/data/indexes`, 'its indexes tab'],
    [`${PROJECT}/firestore/databases/data`, 'the root of that database'],
    [`${PROJECT}/firestore/databases`, 'the list of databases'],
    [`${PROJECT}/firestore/data`, 'the old shape without a databases segment'],
    ['https://console.firebase.google.com/data/-default-/databases/firestore/demo/project', 'a jumbled path'],
  ])('%s is -1: %s', (href) => {
    expect(at(href)).toBeNull()
  })
})

describe("disasterRecoveryHref: where 'Turn on 7 days' of document history goes (2026-11-02)", () => {
  const href = (url: string) => disasterRecoveryHref(new URL(url))
  const PROJECT = 'https://console.firebase.google.com/project/demo'

  // The segment is `disasterrecovery` (no hyphen), as observed. The document path and the query are dropped; the
  // multi-account prefix and the database segment stay.
  it.each([
    [
      `${PROJECT}/firestore/databases/-default-/data/~2Fusers~2Fu1`,
      `${PROJECT}/firestore/databases/-default-/disasterrecovery`,
    ],
    [
      `${PROJECT}/firestore/databases/orders/data/~2Fa?view=panel`,
      `${PROJECT}/firestore/databases/orders/disasterrecovery`,
    ],
    [`${PROJECT}/firestore/databases/data/data`, `${PROJECT}/firestore/databases/data/disasterrecovery`],
    [
      'https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/data/~2Fu',
      'https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/disasterrecovery',
    ],
  ])('%s → %s', (from, to) => {
    expect(href(from)).toBe(to)
  })

  it('null when it is not a data tab URL', () => {
    expect(href(`${PROJECT}/firestore/databases/-default-/rules`)).toBeNull()
    expect(href(`${PROJECT}/overview`)).toBeNull()
  })
})

describe('databaseIdOfConsoleUrl · firestoreConfigFileName (2026-09-30)', () => {
  const PROJECT = 'https://console.firebase.google.com/project/firexport-test'

  it.each([
    [`${PROJECT}/firestore/databases/-default-/security/rules`, '(default)', 'firestore.rules'],
    [`${PROJECT}/firestore/databases/-default-/rules`, '(default)', 'firestore.rules'],
    [`${PROJECT}/firestore/databases/%28default%29/security/rules`, '(default)', 'firestore.rules'],
    [
      'https://console.firebase.google.com/u/1/project/firexport-test/firestore/databases/enerprise-mode/security/rules?hl=ko',
      'enerprise-mode',
      'firestore.enerprise-mode.rules',
    ],
    [`${PROJECT}/firestore/databases/enter-mongo/indexes`, 'enter-mongo', 'firestore.enter-mongo.rules'],
    [
      `${PROJECT}/firestore/databases/a${'b'.repeat(62)}/data`,
      `a${'b'.repeat(62)}`,
      `firestore.a${'b'.repeat(62)}.rules`,
    ],
  ])('%s → %s → %s', (href, id, rulesFile) => {
    expect(databaseIdOfConsoleUrl(new URL(href))).toBe(id)
    expect(firestoreConfigFileName(id, 'rules')).toBe(rulesFile)
  })

  it("the index JSON follows the same rule: (default) gets the CLI's default name, a named database puts its ID in", () => {
    expect(firestoreConfigFileName('(default)', 'indexes.json')).toBe('firestore.indexes.json')
    expect(firestoreConfigFileName('orders', 'indexes.json')).toBe('firestore.orders.indexes.json')
  })

  it.each([
    [`${PROJECT}/firestore/databases`, 'the list of databases'],
    [`${PROJECT}/firestore/databases//security/rules`, 'an empty segment'],
    [`${PROJECT}/authentication/users`, 'not Firestore'],
    [`${PROJECT}/firestore/databases/Orders/security/rules`, 'uppercase letters'],
    [`${PROJECT}/firestore/databases/1orders/security/rules`, 'starts with a digit'],
    [`${PROJECT}/firestore/databases/a${'b'.repeat(63)}/data`, '64 characters'],
    [`${PROJECT}/firestore/databases/..%2F..%2Fetc/security/rules`, 'path characters'],
    [`${PROJECT}/firestore/databases/%E0%A4%A/security/rules`, 'broken encoding'],
    ['https://console.firebase.google.com/firestore/databases/-default-/security/rules', 'no project'],
  ])('%s is null: %s', (href) => {
    expect(databaseIdOfConsoleUrl(new URL(href))).toBeNull()
  })
})
