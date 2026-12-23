import { describe, expect, it } from 'vitest'

import {
  buildDocEditWrite,
  encodeNode,
  fieldPathOf,
  targetOfDatabasePrefix,
} from '../entrypoints/app.content/firestore/edit/commit'
import { editTreeOf, localTimestampMs, newNode, updateTree } from '../entrypoints/app.content/firestore/edit/model'
import type { EditNode, EditValue } from '../entrypoints/app.content/firestore/edit/model'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// **This is a regression test.** The write for saving a whole-document edit with the Google account (edit/commit.ts,
// 2026-10-20): the specification of new behavior. All changes in the editor are one `Write` of `commit`: the mask has
// only what changed (inside a map that leaf, for an array the whole of it), unedited values are their wire values as
// is, and the precondition is the version the dialog opened with.
//
// What it cannot see: whether the real Firestore accepts this mask and precondition.

const PREFIX = 'projects/demo/databases/(default)'
const UPDATE_TIME = '2026-10-20T01:02:03.456789Z'

const FIELDS: { [name: string]: ValueObj } = {
  name: { stringValue: 'kim' },
  count: { integerValue: '3' },
  m: { mapValue: { fields: { k: { stringValue: 'a' }, z: { booleanValue: true } } } },
  arr: { arrayValue: { values: [{ timestampValue: '2026-01-02T03:04:05.123456Z' }, { stringValue: 'x' }] } },
}

function named(nodes: EditNode[], name: string): EditNode {
  const node = nodes.find((candidate) => candidate.name === name)

  if (!node) {
    throw new Error(`no node ${name}`)
  }

  return node
}

function kids(node: EditNode): EditNode[] {
  return node.value.kind === 'map' || node.value.kind === 'array' ? node.value.children : []
}

function setValue(tree: EditNode[], node: EditNode, value: EditValue): EditNode[] {
  return updateTree(tree, node.id, (current) => ({ ...current, value }))
}

function remove(tree: EditNode[], node: EditNode): EditNode[] {
  return updateTree(tree, node.id, (current) => ({ ...current, deleted: true }))
}

function write(tree: EditNode[], updateTime: string | null = UPDATE_TIME) {
  return buildDocEditWrite({ root: tree, databasePrefix: PREFIX, path: 'users/u1', updateTime })
}

describe('targetOfDatabasePrefix', () => {
  it.each([
    [PREFIX, { projectId: 'demo', databaseId: '(default)' }],
    [
      'projects/example.com:p-1/databases/enerprise-mode',
      { projectId: 'example.com:p-1', databaseId: 'enerprise-mode' },
    ],
  ])('%s', (prefix, target) => {
    expect(targetOfDatabasePrefix(prefix)).toEqual(target)
  })

  it.each([
    'projects/demo',
    'projects/demo/databases/Bad_DB',
    'projects/de mo/databases/(default)',
    'projects/demo/databases/(default)/documents',
  ])('null when it does not have the shape: %s', (prefix) => {
    expect(targetOfDatabasePrefix(prefix)).toBeNull()
  })
})

describe('fieldPathOf', () => {
  it.each([
    [['name'], 'name'],
    [['_a1'], '_a1'],
    [['m', 'z'], 'm.z'],
    [['a b'], '`a b`'],
    [['a.b'], '`a.b`'],
    [['1st'], '`1st`'],
    [['이름'], '`이름`'],
    [['a`b\\c'], '`a\\`b\\\\c`'],
  ])('%j → %s', (path, text) => {
    expect(fieldPathOf(path)).toBe(text)
  })
})

describe('buildDocEditWrite', () => {
  it('null when nothing changed', () => {
    expect(write(editTreeOf(FIELDS, PREFIX))).toBeNull()
  })

  it('null when the version (updateTime) is unknown, since no precondition can be set', () => {
    const tree = editTreeOf(FIELDS, PREFIX)

    expect(write(setValue(tree, named(tree, 'name'), { kind: 'string', text: 'lee' }), null)).toBeNull()
  })

  it('a top-level leaf: that one field, with the version the dialog opened with as the precondition', () => {
    const tree = editTreeOf(FIELDS, PREFIX)

    expect(write(setValue(tree, named(tree, 'count'), { kind: 'int64', text: '9007199254740993' }))).toEqual({
      update: { name: `${PREFIX}/documents/users/u1`, fields: { count: { integerValue: '9007199254740993' } } },
      updateMask: { fieldPaths: ['count'] },
      currentDocument: { updateTime: UPDATE_TIME },
    })
  })

  it('inside a map: only the path of that leaf is in the mask and siblings are not rewritten; a deleted child is only in the mask', () => {
    let tree = editTreeOf(FIELDS, PREFIX)
    const m = named(tree, 'm')

    tree = setValue(tree, named(kids(m), 'z'), { kind: 'boolean', value: false })
    tree = remove(tree, named(kids(m), 'k'))

    const result = write(tree)

    expect(result?.updateMask.fieldPaths.sort()).toEqual(['m.k', 'm.z'])
    expect(result?.update.fields).toEqual({ m: { mapValue: { fields: { z: { booleanValue: false } } } } })
  })

  it('an array is written whole, with unedited elements as their wire values (a microsecond timestamp survives)', () => {
    const tree = editTreeOf(FIELDS, PREFIX)
    const arr = named(tree, 'arr')
    const second = kids(arr)[1] as EditNode

    const result = write(setValue(tree, second, { kind: 'string', text: 'y' }))

    expect(result?.updateMask.fieldPaths).toEqual(['arr'])
    expect(result?.update.fields).toEqual({
      arr: { arrayValue: { values: [{ timestampValue: '2026-01-02T03:04:05.123456Z' }, { stringValue: 'y' }] } },
    })
  })

  it('deleting and adding again under the same name gives the one new value (Firestore rejects a mask with the same path twice)', () => {
    let tree = editTreeOf(FIELDS, PREFIX)

    tree = remove(tree, named(tree, 'name'))
    tree = [...tree, { ...newNode('int64', 'name'), value: { kind: 'int64', text: '7' } }]

    const result = write(tree)

    expect(result?.updateMask.fieldPaths).toEqual(['name'])
    expect(result?.update.fields).toEqual({ name: { integerValue: '7' } })
  })

  it('a deleted top-level field is only in the mask, and fields is an empty object', () => {
    const tree = editTreeOf(FIELDS, PREFIX)

    expect(write(remove(tree, named(tree, 'count')))).toMatchObject({
      update: { fields: {} },
      updateMask: { fieldPaths: ['count'] },
    })
  })

  it('a new map and a field with a dot in its name: backticks in the path, the plain name in fields', () => {
    const fresh = newNode('map', 'a.b')
    const child = { ...newNode('string', 'c d'), value: { kind: 'string', text: 'v' } } as EditNode
    const tree = [...editTreeOf(FIELDS, PREFIX), { ...fresh, value: { kind: 'map', children: [child] } } as EditNode]

    expect(write(tree)).toMatchObject({
      update: { fields: { 'a.b': { mapValue: { fields: { 'c d': { stringValue: 'v' } } } } } },
      updateMask: { fieldPaths: ['`a.b`'] },
    })
  })
})

describe('encodeNode', () => {
  it.each<[EditValue, ValueObj]>([
    [{ kind: 'string', text: ' a ' }, { stringValue: ' a ' }],
    [{ kind: 'int64', text: ' 007 ' }, { integerValue: '7' }],
    [{ kind: 'double', text: '1.5e3' }, { doubleValue: 1500 }],
    [{ kind: 'boolean', value: true }, { booleanValue: true }],
    [{ kind: 'null' }, { nullValue: null }],
    [{ kind: 'geopoint', latitude: '37.5', longitude: '-127' }, { geoPointValue: { latitude: 37.5, longitude: -127 } }],
    [{ kind: 'reference', path: '/fx_basic//b2/' }, { referenceValue: `${PREFIX}/documents/fx_basic/b2` }],
  ])('%j', (value, expected) => {
    expect(encodeNode({ ...newNode('string'), value }, PREFIX)).toEqual(expected)
  })

  it('timestamp: the date and time in the browser time zone become UTC', () => {
    const value: EditValue = { kind: 'timestamp', date: '2026-03-04', time: '05:06:07' }

    expect(encodeNode({ ...newNode('timestamp'), value }, PREFIX)).toEqual({
      timestampValue: new Date(localTimestampMs('2026-03-04', '05:06:07') as number).toISOString(),
    })
  })

  it('unedited rows keep their wire values, including a reference to another database and a NaN double', () => {
    const fields: { [name: string]: ValueObj } = {
      ref: { referenceValue: 'projects/other/databases/(default)/documents/a/b' },
      nan: { doubleValue: 'NaN' as unknown as number },
    }
    const tree = editTreeOf(fields, PREFIX)

    expect(encodeNode(named(tree, 'ref'), PREFIX)).toEqual(fields.ref)
    expect(encodeNode(named(tree, 'nan'), PREFIX)).toEqual(fields.nan)
  })
})
