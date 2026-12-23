import { describe, expect, it } from 'vitest'

import {
  RENAME_MAX_DOCUMENTS,
  buildRenameWrites,
  idProblemOf,
  movedPath,
  renamedRoot,
  requestBytesOf,
} from '../entrypoints/app.content/firestore/rename/plan'

// **This is a regression test.** The pure functions for changing a document ID (firestore/rename/plan.ts, 2026-10-23):
// the specification of new behavior. The document ID is changed from the row menu of the document list in Panel view,
// and the subcollections move along.
//
// What it pins: the rules for the new ID (Firestore's document ID rules, on the text exactly as typed, without
// stripping leading and trailing spaces), the new path (the new ID in the same collection; for subdocuments only the
// leading part), the shape of the writes (a create has `exists: false`, a delete the version read, in one commit), the
// maximum number of documents in one commit (500 writes / 2), and how the size is counted.

const PREFIX = 'projects/demo/databases/(default)'

describe('the new ID', () => {
  it('checks the document ID rules of Firestore', () => {
    expect(idProblemOf('', 'b1')).toBe('empty')
    expect(idProblemOf('b1', 'b1')).toBe('same')
    expect(idProblemOf('a/b', 'b1')).toBe('slash')
    expect(idProblemOf('.', 'b1')).toBe('dots')
    expect(idProblemOf('..', 'b1')).toBe('dots')
    expect(idProblemOf('__x__', 'b1')).toBe('reserved')
    expect(idProblemOf('__', 'b1')).toBe(null)
    expect(idProblemOf('a'.repeat(1500), 'b1')).toBe(null)
    expect(idProblemOf('a'.repeat(1501), 'b1')).toBe('too_long')
    // Counted in UTF-8 bytes: a Hangul character is 3 bytes.
    expect(idProblemOf('가'.repeat(500), 'b1')).toBe(null)
    expect(idProblemOf('가'.repeat(501), 'b1')).toBe('too_long')
    expect(idProblemOf('b2', 'b1')).toBe(null)
  })

  it('does not strip leading and trailing spaces: a space is a character of the ID too', () => {
    expect(idProblemOf(' b1', 'b1')).toBe(null)
    expect(idProblemOf('b1 ', 'b1')).toBe(null)
    expect(idProblemOf(' ', 'b1')).toBe(null)
  })
})

describe('the new path', () => {
  it('is the new ID in the same collection, and for subdocuments only the leading part changes', () => {
    expect(renamedRoot('fx_basic/b1', 'b9')).toBe('fx_basic/b9')
    expect(renamedRoot('a/x/sub/y', 'z')).toBe('a/x/sub/z')
    expect(movedPath('fx_basic/b1', 'fx_basic/b1', 'fx_basic/b9')).toBe('fx_basic/b9')
    expect(movedPath('fx_basic/b1/orders/o1', 'fx_basic/b1', 'fx_basic/b9')).toBe('fx_basic/b9/orders/o1')
    expect(movedPath('fx_basic/b1/orders/o1/lines/l1', 'fx_basic/b1', 'fx_basic/b9')).toBe(
      'fx_basic/b9/orders/o1/lines/l1',
    )
  })

  it('throws for a path not under that document, so that a sibling whose name starts with that ID is not moved', () => {
    expect(() => movedPath('fx_basic/b10', 'fx_basic/b1', 'fx_basic/b9')).toThrow()
    expect(() => movedPath('other/b1', 'fx_basic/b1', 'fx_basic/b9')).toThrow()
  })
})

describe('the writes', () => {
  it('are a create at the new path (exists: false) and a delete at the old path (the version read) per document, with the wire values exactly as read', () => {
    const fields = {
      n: { integerValue: '9007199254740993' },
      t: { timestampValue: '2026-01-02T03:04:05.123456Z' },
      m: { mapValue: { fields: { k: { stringValue: 'v' } } } },
    }
    const writes = buildRenameWrites({
      databasePrefix: PREFIX,
      fromRoot: 'fx_basic/b1',
      toRoot: 'fx_basic/b9',
      documents: [
        { path: 'fx_basic/b1', fields, updateTime: '2026-10-23T00:00:01.000000Z' },
        { path: 'fx_basic/b1/orders/o1', fields: {}, updateTime: '2026-10-23T00:00:02.000000Z' },
      ],
    })

    expect(writes).toEqual([
      { update: { name: `${PREFIX}/documents/fx_basic/b9`, fields }, currentDocument: { exists: false } },
      { update: { name: `${PREFIX}/documents/fx_basic/b9/orders/o1`, fields: {} }, currentDocument: { exists: false } },
      { delete: `${PREFIX}/documents/fx_basic/b1`, currentDocument: { updateTime: '2026-10-23T00:00:01.000000Z' } },
      {
        delete: `${PREFIX}/documents/fx_basic/b1/orders/o1`,
        currentDocument: { updateTime: '2026-10-23T00:00:02.000000Z' },
      },
    ])
    // There is no mask: the new document is written whole.
    expect(JSON.stringify(writes)).not.toContain('updateMask')
  })

  it('names are the plain text without encoding (REST document names)', () => {
    const writes = buildRenameWrites({
      databasePrefix: PREFIX,
      fromRoot: 'c/a b',
      toRoot: 'c/한 글(1)',
      documents: [{ path: 'c/a b', fields: {}, updateTime: 't' }],
    })

    expect(writes[0]).toEqual({
      update: { name: `${PREFIX}/documents/c/한 글(1)`, fields: {} },
      currentDocument: { exists: false },
    })
    expect(writes[1]).toEqual({ delete: `${PREFIX}/documents/c/a b`, currentDocument: { updateTime: 't' } })
  })

  it('one commit holds documents up to half of 500 writes', () => {
    expect(RENAME_MAX_DOCUMENTS).toBe(250)
  })

  it('the size is the UTF-8 length of the body the background sends ({ writes })', () => {
    const writes = buildRenameWrites({
      databasePrefix: PREFIX,
      fromRoot: 'c/a',
      toRoot: 'c/b',
      documents: [{ path: 'c/a', fields: { s: { stringValue: '가' } }, updateTime: 't' }],
    })

    expect(requestBytesOf(writes)).toBe(new TextEncoder().encode(JSON.stringify({ writes })).length)
    expect(requestBytesOf(writes)).toBe(JSON.stringify({ writes }).length + 2)
  })
})
