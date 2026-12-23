import { describe, expect, it } from 'vitest'

import { compareJsCode } from '../entrypoints/app.content/firestore/jsQuery/changes'

// **This is a regression test** for "fixing from the code" of scripts (2026-12-17, firestore/jsQuery/changes.ts). It is
// the spec of a new feature.
// What it protects: only changed lines are marked (added lines, removed lines, the count); blank lines missing from the
// question are restored from the previous code; a line that differs only in indentation is not changed; if nearly
// everything changed it is new code (not for an answer to selected lines or to an error); 0 if nothing changed. Lines
// where only the indentation differs are counted separately.

const text = (...lines: string[]) => lines.join('\n')

const BEFORE = text(
  "const snap = await db.collection('specialties').get()",
  '',
  'const counts = {}',
  'for (const doc of snap.docs) {',
  "  const workers = await doc.ref.collection('workers').count().get()",
  '  counts[doc.id] = workers.data().count',
  '}',
  '',
  'return counts',
)

/** The shape sent in the question, without blank lines. Gemini fixes this and returns it. */
const asSent = (code: string) =>
  code
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n')

describe('compareJsCode', () => {
  it('marks only the two fixed lines and restores the blank lines missing from the question', () => {
    const answer = asSent(BEFORE)
      .replace(
        "const snap = await db.collection('specialties').get()",
        "const refs = await db.collection('specialties').listDocuments()",
      )
      .replace('for (const doc of snap.docs) {', 'for (const ref of refs) {')
      .replace('await doc.ref.collection', 'await ref.collection')
      .replace('counts[doc.id]', 'counts[ref.id]')
    const result = compareJsCode(BEFORE, answer)

    expect(result.code).toBe(
      text(
        "const refs = await db.collection('specialties').listDocuments()",
        '',
        'const counts = {}',
        'for (const ref of refs) {',
        "  const workers = await ref.collection('workers').count().get()",
        '  counts[ref.id] = workers.data().count',
        '}',
        '',
        'return counts',
      ),
    )
    expect(result.marks).toEqual({
      added: [1, 4, 5, 6],
      removed: [
        { line: 1, text: "const snap = await db.collection('specialties').get()" },
        { line: 4, text: 'for (const doc of snap.docs) {' },
        { line: 4, text: "  const workers = await doc.ref.collection('workers').count().get()" },
        { line: 4, text: '  counts[doc.id] = workers.data().count' },
      ],
    })
    expect(result.count).toBe(4)
  })

  it('marks only the one added line and keeps the other blank lines of the previous code', () => {
    const answer = asSent(BEFORE).replace('return counts', "console.log('done')\nreturn counts")
    const result = compareJsCode(BEFORE, answer)

    expect(result.marks).toEqual({ added: [8], removed: [] })
    expect(result.count).toBe(1)
    expect(result.isNew).toBe(false)
    expect(result.code.split('\n').slice(6)).toEqual(['}', "console.log('done')", '', 'return counts'])
  })

  it('shows a line removed from the end at the very end', () => {
    const result = compareJsCode('const a = 1\nconst b = 2\nreturn a\nreturn b', 'const a = 1\nconst b = 2\nreturn a')

    expect(result.marks).toEqual({ added: [], removed: [{ line: 4, text: 'return b' }] })
    expect(result.count).toBe(1)
  })

  it('has no changes if only blank lines or indentation differ', () => {
    expect(compareJsCode(BEFORE, asSent(BEFORE))).toMatchObject({ code: BEFORE, count: 0, reindented: 0, isNew: false })
    expect(compareJsCode('if (a) {\n  return 1\n}', 'if (a) {\n    return 1\n}')).toMatchObject({ count: 0 })
    // Trailing whitespace and blank lines at the end were left out of the question; they are not changes.
    expect(compareJsCode('const a = 1  \nreturn a\n\n', 'const a = 1\nreturn a')).toMatchObject({
      count: 0,
      reindented: 0,
    })
  })

  it('an answer that fixed only the indentation: uses its indentation and counts the differing lines, marks no line, and semicolons follow the previous code', () => {
    const before = 'if (true) {\nconst a = 1\n\nreturn a\n}'

    expect(compareJsCode(before, 'if (true) {\n  const a = 1;\n  return a;\n}')).toEqual({
      code: 'if (true) {\n  const a = 1\n\n  return a\n}',
      marks: { added: [], removed: [] },
      count: 0,
      reindented: 2,
      isNew: false,
    })
  })

  it('is new code if nearly everything changed, and identical bracket lines do not count as kept', () => {
    const answer = text(
      "const snap = await db.collection('reservations').get()",
      'const months = {}',
      'for (const item of snap.docs) {',
      "  const month = item.get('createdAt').toDate().getMonth()",
      '  months[month] = (months[month] ?? 0) + 1',
      '}',
      'return months',
    )

    expect(compareJsCode(BEFORE, answer)).toMatchObject({ code: answer, isNew: true })
    // New code does not mix in text of the previous code, so that semicolons do not come and go.
    expect(compareJsCode(BEFORE, `const counts = {};\nconst n = 1;\n${answer}`).code).toContain('const counts = {};')
    expect(compareJsCode('', answer)).toMatchObject({ code: answer, isNew: true })
  })

  it('is a fix if it does the same thing, even though renaming one variable changed nearly every line (a measured Gemini answer), and semicolons added at line ends follow the previous code', () => {
    const answer = text(
      "const docRefs = await db.collection('specialties').listDocuments();",
      'const counts = {};',
      'for (const docRef of docRefs) {',
      "  const workers = await docRef.collection('workers').count().get();",
      '  counts[docRef.id] = workers.data().count;',
      '}',
      'return counts;',
    )
    const result = compareJsCode(BEFORE, answer)

    expect(result).toMatchObject({ isNew: false, count: 4 })
    expect(result.marks.added).toEqual([1, 4, 5, 6])
    expect(result.code).toBe(
      text(
        "const docRefs = await db.collection('specialties').listDocuments();",
        '',
        'const counts = {}',
        'for (const docRef of docRefs) {',
        "  const workers = await docRef.collection('workers').count().get();",
        '  counts[docRef.id] = workers.data().count;',
        '}',
        '',
        'return counts',
      ),
    )
  })

  it('uses the text of the answer where a missing semicolon would change the meaning, and does not restore one the answer removed', () => {
    expect(compareJsCode('const a = b\nreturn a', 'const a = b;\n[1, 2].forEach(f);\nreturn a;').code).toBe(
      'const a = b;\n[1, 2].forEach(f);\nreturn a',
    )
    expect(
      compareJsCode("const q = db.collection('x');\nreturn q", "const q = db.collection('x')\n  .limit(5);\nreturn q")
        .code,
    ).toBe("const q = db.collection('x')\n  .limit(5);\nreturn q")
  })

  it('is new code when short initial code becomes long code, even for the same collection', () => {
    const template = "const snap = await db.collection('orders').limit(20).get()\nreturn snap"
    const answer = text(
      "const snap = await db.collection('orders').where('status', '==', 'paid').get();",
      'const totals = {};',
      'for (const doc of snap.docs) {',
      '  const { customer, amount } = doc.data();',
      '  totals[customer] = (totals[customer] ?? 0) + amount;',
      '}',
      'return Object.entries(totals).map(([customer, total]) => ({ customer, total }));',
    )

    expect(compareJsCode(template, answer).isNew).toBe(true)
  })

  it('an answer to selected lines or to an error is a fix even if much changed, and new code only if no line is kept', () => {
    const before = 'const a = 1\nconst b = 2\nreturn a'
    const answer = 'const a = 1\nconst c = 3\nconst d = 4\nreturn c + d'

    expect(compareJsCode(before, answer).isNew).toBe(true)
    expect(compareJsCode(before, answer, { isFix: true }).isNew).toBe(false)
    expect(compareJsCode(before, 'return 9', { isFix: true }).isNew).toBe(true)
  })

  it('gives the same marks when they are drawn again (previous code and the text of the editor)', () => {
    const first = compareJsCode(
      BEFORE,
      asSent(BEFORE).replace('const counts = {}', 'const counts = Object.create(null)'),
    )

    expect(compareJsCode(BEFORE, first.code)).toEqual(first)
  })
})
