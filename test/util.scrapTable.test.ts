/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it } from 'vitest'
import { createScrapeTrace, entitiesToCsv, scrapTable } from '../entrypoints/app.content/firestore/util'

// This is a characterization test for the part that reads the table drawn by the Firebase Console. The fixtures here
// are only a miniature of the real console DOM, so passing these tests does not mean that it works in the real console.
// See the header comment of util.csv.test.ts.

function renderTable(html: string) {
  document.body.innerHTML = html
}

function row(...cells: string[]) {
  return `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`
}

function table(headers: string[], rows: string[]) {
  return `<table>
    <thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody>
  </table>`
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('scrapTable', () => {
  it('throws when there is no table', () => {
    expect(() => scrapTable()).toThrow('no table')
  })

  it('reads headers as keys and cells as values', () => {
    renderTable(table(['Document ID', 'name', 'age'], [row('abc', '"kim"', '30'), row('def', '"lee"', '25')]))

    expect(scrapTable()).toEqual([
      { 'Document ID': 'abc', name: 'kim', age: 30 },
      { 'Document ID': 'def', name: 'lee', age: 25 },
    ])
  })

  it('the first Document ID column is the ID: a document field of the same name does not replace it', () => {
    const trace = createScrapeTrace()

    renderTable(table(['Document ID', 'Document ID', 'name'], [row('abc', '"jane@x.y"', '"kim"')]))

    expect(scrapTable(trace)).toEqual([{ 'Document ID': 'abc', name: 'kim' }])
    expect([...trace.idTexts.values()]).toEqual([{ text: 'abc', raw: 'abc' }])
  })

  it('drops columns without a header', () => {
    // There are 2 headers but 3 cells. The third cell has no header to name it, so it is dropped.
    renderTable(table(['Document ID', 'name'], [row('abc', '"kim"', '"dropped"')]))

    expect(scrapTable()).toEqual([{ 'Document ID': 'abc', name: 'kim' }])
  })

  it('skips subcollection cells (cells with only a comment) and cells with a button', () => {
    renderTable(
      table(
        ['Document ID', 'sub', 'name'],
        [
          `<tr><td>abc</td><td><!-- ng --></td><td>"kim"</td></tr>`,
          `<tr><td>def</td><td><button>go</button></td><td>"lee"</td></tr>`,
        ],
      ),
    )

    expect(scrapTable()).toEqual([
      { 'Document ID': 'abc', name: 'kim' },
      { 'Document ID': 'def', name: 'lee' },
    ])
  })

  it('drops rows whose cells are all empty', () => {
    // Meant to filter out the empty placeholder rows the console draws. The old check was 'every value is 0', a
    // stand-in from the days when an empty cell was parsed as 0.
    renderTable(table(['Document ID', 'a'], [row('keep', '1'), row('', '')]))

    expect(scrapTable()).toEqual([{ 'Document ID': 'keep', a: 1 }])
  })

  it('a single row with only a Document ID is taken as an empty result', () => {
    renderTable(table(['Document ID'], [row('"abc"')]))

    expect(scrapTable()).toEqual([])
  })

  describe('empty cells and a real 0 (regression)', () => {
    it('a document whose values really are all 0 survives', () => {
      renderTable(table(['count', 'total'], [row('0', '0'), row('1', '2')]))

      // The heuristic 'drop rows whose values are all 0' used to delete this healthy document entirely.
      expect(scrapTable()).toEqual([
        { count: 0, total: 0 },
        { count: 1, total: 2 },
      ])
    })

    it('rows whose cells are all empty are still dropped', () => {
      renderTable(table(['a', 'b'], [row('', '   ')]))

      expect(scrapTable()).toEqual([])
    })

    it('the empty cell of a field missing from the document stays an empty string, not 0', () => {
      // The console draws the union of the fields in the result as columns, so fields a document does not have come as
      // columns too. That cell used to go into the file as the number 0, indistinguishable from 'a field with the value
      // 0'.
      renderTable(table(['Document ID', 'a', 'b'], [row('d1', '"has-a"', ''), row('d2', '', '0')]))

      expect(scrapTable()).toEqual([
        { 'Document ID': 'd1', a: 'has-a', b: '' },
        { 'Document ID': 'd2', a: '', b: 0 },
      ])
    })

    it('a document whose fields are all real empty strings survives: they differ from empty cells', () => {
      // The console draws a real empty string field as `""`. Parsed, it becomes the same '' as an empty cell, so
      // deciding by the parsed values would lose this whole row. That is why the check looks at the raw cell text.
      renderTable(table(['a', 'b'], [row('""', '""')]))

      expect(scrapTable()).toEqual([{ a: '', b: '' }])
    })

    it('a column with an empty header name does not create a nameless key', () => {
      renderTable(table(['Document ID', '', 'a'], [row('d1', '"x"', '"y"')]))

      expect(scrapTable()).toEqual([{ 'Document ID': 'd1', a: 'y' }])
    })
  })

  describe('scrape record (trace): what is not put in the row objects', () => {
    // The samples that tell the reason when integrity is not ok (sampleIntegrity) use this. When it is not passed,
    // everything runs exactly as before, like the tests above: the return value is the same with or without it.
    it('records the raw DOM text (textContent) of the Document ID cell and the value we used as the ID, for each row', () => {
      // Measured (2026-09-10): the console draws an ID with one template space on each side. '186 ' becomes ' 186  '.
      renderTable(table(['Document ID', 'n'], [row(' 186  ', '1'), row(' u2 ', '2')]))
      const trace = createScrapeTrace()

      const rows = scrapTable(trace)

      expect(rows).toEqual([
        { 'Document ID': '186 ', n: 1 },
        { 'Document ID': 'u2', n: 2 },
      ])
      expect(rows.map((r) => trace.idTexts.get(r))).toEqual([
        { text: '186 ', raw: ' 186  ' },
        { text: 'u2', raw: ' u2 ' },
      ])
    })

    it('records nothing for rows without a Document ID column', () => {
      renderTable(table(['Count'], [row('20451')]))
      const trace = createScrapeTrace()

      const [only] = scrapTable(trace)

      expect(only).toEqual({ Count: 20451 })
      expect(only && trace.idTexts.has(only)).toBe(false)
    })

    it('one line per call: the raw label, the number of rows kept, the number of rows dropped', () => {
      renderTable(
        `${table(['Document ID', 'a'], [row('"keep"', '1'), row('', ''), row('"also"', '2')])}` +
          '<mat-paginator><div class="mat-mdc-paginator-range-label">1 - 3 / 3</div></mat-paginator>',
      )
      const trace = createScrapeTrace()

      scrapTable(trace)

      expect(trace.pages).toEqual([{ label: '1 - 3 / 3', rows: 2, dropped: 1 }])
    })

    it('a single row with only a Document ID counts as a dropped row too when it is taken as an empty result', () => {
      renderTable(table(['Document ID'], [row('"abc"')]))
      const trace = createScrapeTrace()

      expect(scrapTable(trace)).toEqual([])
      expect(trace.pages).toEqual([{ label: null, rows: 0, dropped: 1 }])
    })
  })

  describe('the Document ID is not parsed: only one template space is stripped from each side of the raw text (regression)', () => {
    // Before 2026-09-10 the Document ID cell went through innerText.trim() → detect/parse as well. So '000111' became
    // 111, '"q"' became 'q', 'true' became true, and IDs with spaces were collapsed or trimmed, which made both the
    // advanced cache key and the ID in the file wrong. The raw cell shape measured in the real console (`fx_idshapes`,
    // 33 rows), ' ' + ID + ' ', is seeded here as is.
    const IDS = [
      '000111',
      '007',
      '00',
      '-0',
      '+1',
      '1.0',
      '2.50',
      '1e5',
      '0x10',
      '9007199254740993',
      '1234567890123456789012',
      'Infinity',
      'NaN',
      'true',
      'null',
      '"q"',
      '[1]',
      '{a: 1}',
      ' 186',
      '186 ',
      '186\u00a0',
      'a  b',
      'a\tb',
      'a\nb',
      'aB3xY9zQ1wE5rT7yU2iO',
    ]

    it('in a table drawn in the measured shape every ID is its original string', () => {
      renderTable(
        table(
          ['Document ID', 'v'],
          IDS.map((id) => row(` ${id} `, '1')),
        ),
      )

      expect(scrapTable().map((r) => r['Document ID'])).toEqual(IDS)
    })

    it('field cells are parsed as before: only the Document ID column changes', () => {
      renderTable(table(['Document ID', 'n', 's'], [row(' 007 ', '007', '"007"')]))

      expect(scrapTable()).toEqual([{ 'Document ID': '007', n: 7, s: '007' }])
    })

    it('in a table whose template shape is broken it falls back to innerText.trim() as before: only IDs with spaces are wrong again', () => {
      // The console has changed its template and draws without the spaces. Trusting the strip would make every row
      // wrong; falling back makes only the one ID with spaces wrong. In the verdict samples that row shows up as
      // id_text.
      renderTable(table(['Document ID', 'v'], [row('u1', '1'), row('007', '2'), row(' 186  ', '3')]))

      expect(scrapTable().map((r) => r['Document ID'])).toEqual(['u1', '007', '186'])
    })

    it('strips even when IDs with leading or trailing spaces are mixed in, as long as at least half of the measurable cells have the measured shape', () => {
      // ' 186  ' and '  186 ' are measured like IDs without spaces but do not fit the shape. Two of four is half.
      renderTable(
        table(['Document ID', 'v'], [row(' u1 ', '1'), row(' u2 ', '2'), row(' 186  ', '3'), row('  186 ', '4')]),
      )

      expect(scrapTable().map((r) => r['Document ID'])).toEqual(['u1', 'u2', '186 ', ' 186'])
    })
  })

  describe('column names too get only one template space stripped from each side of the raw text (regression)', () => {
    // Before 2026-09-23 the header was just innerText.trim(). So a field whose own name has leading or trailing spaces
    // **never** matched the key of the cached document: advanced failed to restore only that column (the file kept the
    // values the console drew), and the export went out as cache_partial. The field name `"suspended "` is an example.
    // That the column name in the file differed from the original did not depend on the plan.
    // Measured (2026-09-23, Chrome 153.0.8010.53, Korean console, `bigcoll` with 3 columns): the textContent of a th is
    // ' ' + name + ' ' and its only child is one text node.
    //
    // Unlike a real browser, innerText in happy-dom does not collapse consecutive spaces (measured). The product code
    // collapses both sides and compares **only the content**, so the verdict is the same in both environments.

    it('in a table drawn in the measured shape the spaces of the name itself are kept', () => {
      renderTable(table([' Document ID ', ' nombre ', ' suspended  ', ' a  b '], [row('u1', '"ACME"', 'true', '1')]))

      expect(scrapTable()).toEqual([{ 'Document ID': 'u1', nombre: 'ACME', 'suspended ': true, 'a  b': 1 }])
    })

    it('in a table whose template shape is broken it falls back to innerText.trim() as before: only names with spaces are wrong again', () => {
      // The console has changed its template and draws without the spaces. Trusting the strip would make every column
      // name wrong; falling back makes only the one name with spaces wrong, as before.
      renderTable(table(['Document ID', 'nombre', 'suspended '], [row('u1', '"ACME"', 'true')]))

      expect(scrapTable()).toEqual([{ 'Document ID': 'u1', nombre: 'ACME', suspended: true }])
    })

    it('gives up on the whole table when textContent has text that is not in innerText', () => {
      // The console has started to put something like a sort icon in the header. Stripping would make the column name
      // 'namearrow_upward'. When even one column is like that, it is better for the whole table to fall back.
      renderTable(
        table([' Document ID ', ' nombre<span style="display:none">arrow_upward</span> '], [row('u1', '"ACME"')]),
      )

      expect(scrapTable()).toEqual([{ 'Document ID': 'u1', nombre: 'ACME' }])
    })

    it('a header with only the template spaces is still a nameless column', () => {
      // Stripped, it is an empty string. The rule of not creating a nameless key, row[''], stays.
      renderTable(table([' Document ID ', '  ', ' nombre '], [row('u1', '"dropped"', '"ACME"')]))

      expect(scrapTable()).toEqual([{ 'Document ID': 'u1', nombre: 'ACME' }])
    })
  })

  describe('CSV columns do not shift even when skipped cells give rows different keys (regression: 2026-09-23)', () => {
    // Before 2026-09-23 this was a known bug: the age (25) of the second row went under the header "name" and
    // `"b","25"` came out. Rows still have different keys (scrapTable did not change); the CSV side (csv.ts) was fixed
    // to find columns by name.
    it('the CSV stays aligned even when only some rows have a subcollection cell', () => {
      // The first row has a name, and the second row has a button in the place of the name.
      renderTable(
        table(
          ['Document ID', 'name', 'age'],
          [
            `<tr><td>a</td><td>"kim"</td><td>30</td></tr>`,
            `<tr><td>b</td><td><button>go</button></td><td>25</td></tr>`,
          ],
        ),
      )

      const rows = scrapTable()
      expect(rows).toEqual([
        { 'Document ID': 'a', name: 'kim', age: 30 },
        { 'Document ID': 'b', age: 25 },
      ])

      expect(entitiesToCsv(rows)).toBe('"Document ID","name","age"\n"a","kim","30"\n"b","","25"')
    })
  })
})
