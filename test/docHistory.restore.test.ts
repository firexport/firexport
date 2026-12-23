import { describe, expect, it } from 'vitest'

import { diffFields, documentJson, previewValue, sameValue } from '../entrypoints/app.content/firestore/history/diff'
import { buildRestoreWrite, restoreKindOf, restoredFields } from '../entrypoints/app.content/firestore/history/restore'
import type { Version } from '../entrypoints/app.content/firestore/history/walk'
import { buildWrite } from '../entrypoints/background/google/firestore'

// **This is a regression test.** The differences of the document history and the write of a restore
// (firestore/history/diff.ts, restore.ts, 2026-10-23): the specification of new behavior. The difference is per
// top-level field, in terms of "restoring the current document to that version". A restore is one write of `commit`:
// the whole document (no mask), fields only (a mask), or recreating (`exists: false`); the precondition is the current
// version, and the values are the wire values exactly as read.

const PREFIX = 'projects/demo/databases/(default)'

function version(fields: Version['fields'], updateTime: string, readTime: string | null = null): Version {
  return { fields, createTime: '2026-10-20T00:00:00.000001Z', updateTime, readTime, coarse: false }
}

const NOW = version(
  {
    name: { stringValue: 'kim' },
    tags: { arrayValue: { values: [{ stringValue: 'x' }] } },
    profile: { mapValue: { fields: { b: { integerValue: '2' }, a: { integerValue: '1' } } } },
    'odd name': { booleanValue: true },
  },
  '2026-10-23T03:00:00.000002Z',
)

const PAST = version(
  {
    name: { stringValue: 'lee' },
    profile: { mapValue: { fields: { a: { integerValue: '1' }, b: { integerValue: '2' } } } },
    big: { integerValue: '9007199254740993' },
    at: { timestampValue: '2026-10-22T01:02:03.123456Z' },
  },
  '2026-10-22T09:00:00.5Z',
  '2026-10-23T02:59:59.999999Z',
)

describe('the difference', () => {
  it('per top-level field: comes back (only in that version), goes away (only now), changes, sorted by name', () => {
    expect(diffFields(NOW.fields, PAST.fields).map((change) => [change.name, change.kind])).toEqual([
      ['at', 'added'],
      ['big', 'added'],
      ['name', 'changed'],
      ['odd name', 'removed'],
      ['tags', 'removed'],
    ])
  })

  it('ignores the key order of maps but not the type', () => {
    expect(sameValue(NOW.fields.profile as any, PAST.fields.profile as any)).toBe(true)
    expect(sameValue({ integerValue: '1' }, { doubleValue: 1 })).toBe(false)
  })

  it('for a document that does not exist now, every field of that version comes back', () => {
    expect(diffFields(null, { a: { nullValue: null } })).toEqual([
      { name: 'a', kind: 'added', version: { nullValue: null } },
    ])
  })

  it('the preview of a value has the same shape as the copy icon: all digits of a large integer, ISO for a timestamp', () => {
    expect(previewValue({ integerValue: '9007199254740993' })).toBe('9007199254740993')
    expect(previewValue({ timestampValue: '2026-10-22T01:02:03.123456Z' })).toBe('"2026-10-22T01:02:03.123456Z"')
    expect(JSON.parse(documentJson(PAST.fields))).toMatchObject({ name: 'lee', profile: { a: 1, b: 2 } })
    expect(Object.keys(JSON.parse(documentJson(PAST.fields)))).toEqual(['at', 'big', 'name', 'profile'])
  })
})

describe('the write of a restore', () => {
  const name = `${PREFIX}/documents/users/u1`

  it('the whole document: the wire values of that version as they are without a mask, with the current version as the precondition', () => {
    const write = buildRestoreWrite({
      databasePrefix: PREFIX,
      path: 'users/u1',
      version: PAST,
      current: NOW,
      fields: null,
    })

    expect(write).toEqual({ update: { name, fields: PAST.fields }, currentDocument: { updateTime: NOW.updateTime } })
    expect(restoreKindOf(NOW, null)).toBe('document')
  })

  it('fields only: picked fields that exist in that version go in with their values, the others only in the mask (deleted), and names are wrapped in backticks', () => {
    const write = buildRestoreWrite({
      databasePrefix: PREFIX,
      path: 'users/u1',
      version: PAST,
      current: NOW,
      fields: ['name', 'odd name'],
    })

    expect(write).toEqual({
      update: { name, fields: { name: { stringValue: 'lee' } } },
      updateMask: { fieldPaths: ['name', '`odd name`'] },
      currentDocument: { updateTime: NOW.updateTime },
    })
    expect(restoredFields(NOW, PAST, ['name', 'odd name'])).toEqual({
      name: { stringValue: 'lee' },
      tags: NOW.fields.tags,
      profile: NOW.fields.profile,
    })
  })

  it('recreates a document that does not exist now from that version: the whole of it even if fields are picked, with the precondition that it does not exist', () => {
    const write = buildRestoreWrite({
      databasePrefix: PREFIX,
      path: 'users/u1',
      version: PAST,
      current: null,
      fields: ['name'],
    })

    expect(write).toEqual({ update: { name, fields: PAST.fields }, currentDocument: { exists: false } })
    expect(restoreKindOf(null, ['name'])).toBe('recreate')
    expect(restoredFields(null, PAST, ['name'])).toBe(PAST.fields)
  })

  it('throws when no field is picked', () => {
    expect(() =>
      buildRestoreWrite({ databasePrefix: PREFIX, path: 'users/u1', version: PAST, current: NOW, fields: [] }),
    ).toThrow('no fields to restore')
  })

  it('the background accepts it as it is: a document inside the same database', () => {
    const write = buildRestoreWrite({
      databasePrefix: PREFIX,
      path: 'users/u1',
      version: PAST,
      current: NOW,
      fields: null,
    })

    expect(buildWrite({ projectId: 'demo', databaseId: '(default)' }, { op: 'commit', writes: [write] }).path).toBe(
      `${PREFIX}/documents:commit`,
    )
  })
})
