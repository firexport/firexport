import { describe, expect, it } from 'vitest'

import {
  defaultValue,
  editTreeOf,
  isDirty,
  isKindLocked,
  localTimestampMs,
  localTimestampParts,
  matchesValue,
  newNode,
  planOps,
  timestampMs,
  updateTree,
  validateTree,
  valueAtPath,
  withKind,
  withNewChild,
} from '../entrypoints/app.content/firestore/edit/model'
import type { EditNode } from '../entrypoints/app.content/firestore/edit/model'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'

// The model for editing a whole document at once (edit/model.ts), pure functions: the wire document of the cache → the
// editor's values, the changes → the order of console operations, validation, and comparing with the values the console
// wrote. What the console accepts and does not accept was measured on 2026-10-14.

const PREFIX = 'projects/demo/databases/(default)'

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

const ALL_TYPES: { [name: string]: ValueObj } = {
  s: { stringValue: 'all' },
  n: { integerValue: '9007199254740993' },
  d: { doubleValue: 1.5 },
  nan: { doubleValue: 'NaN' as unknown as number },
  b: { booleanValue: false },
  z: { nullValue: null },
  t: { timestampValue: '2026-01-02T03:04:05.123456Z' },
  g: { geoPointValue: { longitude: 127 } },
  r: { referenceValue: `${PREFIX}/documents/fx_basic/b2` },
  other: { referenceValue: 'projects/x/databases/y/documents/a/b' },
  raw: { bytesValue: 'AAEC' },
  m: { mapValue: { fields: { z: { stringValue: 'last' }, a: { integerValue: '1' } } } },
  arr: { arrayValue: { values: [{ stringValue: 'one' }, { mapValue: {} }] } },
}

describe('editTreeOf: the wire document of the cache as the values the console edit form shows', () => {
  it('matches the console field of each type: int64 and double are text, a reference is the path inside the database', () => {
    const tree = editTreeOf(ALL_TYPES, PREFIX)

    expect(named(tree, 's').value).toEqual({ kind: 'string', text: 'all' })
    expect(named(tree, 'n').value).toEqual({ kind: 'int64', text: '9007199254740993' })
    expect(named(tree, 'd').value).toEqual({ kind: 'double', text: '1.5' })
    expect(named(tree, 'nan').value).toEqual({ kind: 'double', text: 'NaN' })
    expect(named(tree, 'b').value).toEqual({ kind: 'boolean', value: false })
    expect(named(tree, 'z').value).toEqual({ kind: 'null' })
    // A coordinate of 0 is not sent on the wire.
    expect(named(tree, 'g').value).toEqual({ kind: 'geopoint', latitude: '0', longitude: '127' })
    expect(named(tree, 'r').value).toEqual({ kind: 'reference', path: 'fx_basic/b2' })
    // A reference to another database keeps its original name; if it is not edited, it is not written.
    expect(named(tree, 'other').value).toEqual({ kind: 'reference', path: 'projects/x/databases/y/documents/a/b' })
    expect(named(tree, 'raw').value).toEqual({ kind: 'bytes', base64: 'AAEC' })
  })

  it('a timestamp is a date and a time to the second in the browser time zone', () => {
    const local = new Date(Date.UTC(2026, 0, 2, 3, 4, 5))
    const pad = (value: number) => String(value).padStart(2, '0')

    expect(named(editTreeOf(ALL_TYPES, PREFIX), 't').value).toEqual({
      kind: 'timestamp',
      date: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
      time: `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`,
    })
  })

  it('fields are sorted by name, inside maps too (the order of the console field panel); arrays keep their order and have no names', () => {
    const tree = editTreeOf(ALL_TYPES, PREFIX)

    expect(tree.map((node) => node.name)).toEqual([...Object.keys(ALL_TYPES)].sort())
    expect(kids(named(tree, 'm')).map((node) => node.name)).toEqual(['a', 'z'])
    expect(kids(named(tree, 'arr')).map((node) => [node.name, node.value.kind])).toEqual([
      ['', 'string'],
      ['', 'map'],
    ])
  })

  it('nothing has changed at first, not even values the editor cannot fully draw (microseconds, NaN)', () => {
    const tree = editTreeOf(ALL_TYPES, PREFIX)

    expect(tree.some(isDirty)).toBe(false)
    expect(planOps(tree)).toEqual([])
    expect(validateTree(tree).size).toBe(0)
  })

  it('the type of maps, arrays and bytes is locked, because the console has no edit button on those nodes', () => {
    const tree = editTreeOf(ALL_TYPES, PREFIX)

    expect(['m', 'arr', 'raw'].map((name) => isKindLocked(named(tree, name)))).toEqual([true, true, true])
    expect(['s', 'n', 't'].map((name) => isKindLocked(named(tree, name)))).toEqual([false, false, false])
    expect(isKindLocked(newNode('map', 'fresh'))).toBe(false)
  })
})

describe('timestamp', () => {
  it('reads wire text only down to milliseconds', () => {
    expect(timestampMs('2026-01-02T03:04:05.123456789Z')).toBe(Date.UTC(2026, 0, 2, 3, 4, 5, 123))
    expect(timestampMs('2026-01-02T03:04:05Z')).toBe(Date.UTC(2026, 0, 2, 3, 4, 5))
    expect(timestampMs('2026-01-02T12:04:05+09:00')).toBe(Date.UTC(2026, 0, 2, 3, 4, 5))
    expect(timestampMs('yesterday')).toBeNull()
  })

  it('the date and time in the editor are local, and a day that does not exist is null', () => {
    expect(localTimestampMs('2026-01-02', '03:04:05')).toBe(new Date(2026, 0, 2, 3, 4, 5).getTime())
    expect(localTimestampMs('2026-01-02', '03:04')).toBe(new Date(2026, 0, 2, 3, 4, 0).getTime())
    expect(localTimestampMs('2026-02-30', '00:00:00')).toBeNull()
    expect(localTimestampMs('2026-01-02', '24:00:00')).toBeNull()
    expect(localTimestampMs('', '')).toBeNull()
  })

  it('does not read years 0 to 99 as the 1900s', () => {
    const ms = localTimestampMs('0170-10-01', '03:04:05') as number

    expect(new Date(ms).getFullYear()).toBe(170)
    expect(localTimestampParts(new Date(ms).toISOString())).toEqual({ date: '0170-10-01', time: '03:04:05' })
  })
})

describe('planOps: the changes as the order of console operations', () => {
  it('a leaf is one edit, even when its type changes or it becomes a map with children', () => {
    let tree = editTreeOf({ s: { stringValue: 'all' } }, PREFIX)
    const s = named(tree, 's')
    tree = updateTree(tree, s.id, (node) => withNewChild(withKind(node, 'map')))
    const child = kids(named(tree, 's'))[0] as EditNode
    tree = updateTree(tree, child.id, (node) => ({ ...node, name: 'q' }))

    expect(planOps(tree)).toEqual([
      {
        type: 'edit',
        path: ['s'],
        value: { kind: 'map', children: [expect.objectContaining({ name: 'q', value: { kind: 'string', text: '' } })] },
      },
    ])
  })

  it('going back to the original type brings back the original value and leaves no operation', () => {
    let tree = editTreeOf({ s: { stringValue: 'all' } }, PREFIX)
    const id = named(tree, 's').id
    tree = updateTree(tree, id, (node) => withKind(node, 'int64'))
    tree = updateTree(tree, id, (node) => withKind(node, 'string'))

    expect(named(tree, 's').value).toEqual({ kind: 'string', text: 'all' })
    expect(planOps(tree)).toEqual([])
  })

  it('a map goes child by child: edits, then deletes, then adds (so that a new row can reuse a deleted name)', () => {
    let tree = editTreeOf(
      { m: { mapValue: { fields: { a: { stringValue: 'x' }, k: { integerValue: '1' } } } } },
      PREFIX,
    )
    const m = named(tree, 'm')
    tree = updateTree(tree, named(kids(m), 'a').id, (node) => ({ ...node, deleted: true }))
    tree = updateTree(tree, named(kids(m), 'k').id, (node) => ({ ...node, value: { kind: 'int64', text: '2' } }))
    tree = updateTree(tree, m.id, withNewChild)
    const added = kids(named(tree, 'm')).at(-1) as EditNode
    tree = updateTree(tree, added.id, (node) => ({ ...node, name: 'a' }))

    expect(planOps(tree).map((op) => op.type)).toEqual(['edit', 'delete', 'add'])
    expect(planOps(tree)[2]).toMatchObject({ type: 'add', parent: ['m'], parentKind: 'map', name: 'a' })
    // The same name as a deleted one is not a duplicate.
    expect(validateTree(tree).size).toBe(0)
  })

  it('the top level has the same order, with new fields last', () => {
    let tree = editTreeOf({ a: { stringValue: 'x' }, b: { stringValue: 'y' } }, PREFIX)
    tree = [...tree, { ...newNode('null', 'c') }]
    tree = updateTree(tree, named(tree, 'a').id, (node) => ({ ...node, deleted: true }))
    tree = updateTree(tree, named(tree, 'b').id, (node) => ({ ...node, value: { kind: 'string', text: 'Y' } }))

    expect(planOps(tree)).toEqual([
      { type: 'edit', path: ['b'], value: { kind: 'string', text: 'Y' } },
      { type: 'delete', path: ['a'], parentKind: 'document' },
      { type: 'add', parent: [], parentKind: 'document', name: 'c', value: { kind: 'null' } },
    ])
  })

  it('editing a map inside an array uses the original index in the path', () => {
    let tree = editTreeOf(
      {
        arr: {
          arrayValue: { values: [{ stringValue: 'x' }, { mapValue: { fields: { k: { booleanValue: true } } } }] },
        },
      },
      PREFIX,
    )
    const inner = kids(named(tree, 'arr'))[1] as EditNode
    tree = updateTree(tree, named(kids(inner), 'k').id, (node) => ({
      ...node,
      value: { kind: 'boolean', value: false },
    }))

    expect(planOps(tree)).toEqual([{ type: 'edit', path: ['arr', '1', 'k'], value: { kind: 'boolean', value: false } }])
  })

  it('deleting a new row removes it (no operation); an existing row is only marked and can be restored', () => {
    let tree = editTreeOf({ a: { stringValue: 'x' } }, PREFIX)
    const fresh = newNode('string', 'b')
    tree = [...tree, fresh]
    tree = updateTree(tree, fresh.id, () => null)
    tree = updateTree(tree, named(tree, 'a').id, (node) => ({ ...node, deleted: true }))
    tree = updateTree(tree, named(tree, 'a').id, (node) => ({ ...node, deleted: false }))

    expect(tree.map((node) => node.name)).toEqual(['a'])
    expect(planOps(tree)).toEqual([])
  })
})

describe('validateTree: looks only at the rows that will be written', () => {
  it('new names: empty, __name__, duplicate, over 1,500 bytes', () => {
    const base = editTreeOf({ a: { stringValue: 'x' } }, PREFIX)
    const cases: Array<[string, string]> = [
      ['', 'name_empty'],
      ['__name__', 'name_reserved'],
      ['a', 'name_duplicate'],
      ['가'.repeat(501), 'name_too_long'],
    ]

    for (const [name, problem] of cases) {
      const fresh = newNode('string', name)
      expect(validateTree([...base, fresh]).get(fresh.id)).toEqual({ name: problem })
    }
  })

  it('values: the int64 range, decimals a number field accepts for double and coordinates, timestamp, an even number of segments for a reference', () => {
    const check = (value: EditNode['value']) => {
      const fresh = { ...newNode('string', 'f'), value }
      return validateTree([fresh]).get(fresh.id)?.value ?? null
    }

    expect(check({ kind: 'int64', text: '9223372036854775807' })).toBeNull()
    expect(check({ kind: 'int64', text: '9223372036854775808' })).toBe('int64')
    expect(check({ kind: 'int64', text: '1.5' })).toBe('int64')
    expect(check({ kind: 'double', text: '1e21' })).toBeNull()
    expect(check({ kind: 'double', text: '0x10' })).toBe('double')
    expect(check({ kind: 'double', text: 'Infinity' })).toBe('double')
    expect(check({ kind: 'geopoint', latitude: '91', longitude: '0' })).toBe('latitude')
    expect(check({ kind: 'geopoint', latitude: '0', longitude: '-181' })).toBe('longitude')
    expect(check({ kind: 'timestamp', date: '2026-02-30', time: '00:00:00' })).toBe('timestamp')
    expect(check({ kind: 'reference', path: 'users' })).toBe('reference')
    expect(check({ kind: 'reference', path: '/users/u1/' })).toBeNull()
  })

  it('does not check an unedited value even if it is invalid: a NaN double is not written', () => {
    const tree = editTreeOf({ nan: { doubleValue: 'NaN' as unknown as number } }, PREFIX)

    expect(validateTree(tree).size).toBe(0)

    const edited = updateTree(tree, named(tree, 'nan').id, (node) => ({
      ...node,
      value: { kind: 'double', text: 'NaN!' },
    }))

    expect(validateTree(edited).get(named(edited, 'nan').id)).toEqual({ value: 'double' })
  })
})

describe('matchesValue: whether the value the console wrote is the value in the editor', () => {
  it('per type', () => {
    expect(
      matchesValue({ integerValue: '9007199254740993' }, { kind: 'int64', text: ' 9007199254740993 ' }, PREFIX),
    ).toBe(true)
    expect(matchesValue({ doubleValue: 3 }, { kind: 'double', text: '3.0' }, PREFIX)).toBe(true)
    expect(matchesValue({ stringValue: '3' }, { kind: 'double', text: '3' }, PREFIX)).toBe(false)
    expect(
      matchesValue(
        { geoPointValue: { latitude: 37.5 } },
        { kind: 'geopoint', latitude: '37.5', longitude: '0' },
        PREFIX,
      ),
    ).toBe(true)
    expect(
      matchesValue({ referenceValue: `${PREFIX}/documents/a/b` }, { kind: 'reference', path: '/a/b/' }, PREFIX),
    ).toBe(true)
    expect(
      matchesValue(
        { timestampValue: new Date(2026, 0, 2, 3, 4, 5).toISOString() },
        { kind: 'timestamp', date: '2026-01-02', time: '03:04:05' },
        PREFIX,
      ),
    ).toBe(true)
    expect(matchesValue(undefined, defaultValue('null'), PREFIX)).toBe(false)
  })

  it('for maps and arrays, every child that was not deleted', () => {
    const map = {
      kind: 'map' as const,
      children: [{ ...newNode('string', 'a'), value: { kind: 'string' as const, text: 'x' } }],
    }

    expect(matchesValue({ mapValue: { fields: { a: { stringValue: 'x' } } } }, map, PREFIX)).toBe(true)
    expect(
      matchesValue({ mapValue: { fields: { a: { stringValue: 'x' }, b: { nullValue: null } } } }, map, PREFIX),
    ).toBe(false)
    expect(matchesValue({ arrayValue: {} }, { kind: 'array', children: [] }, PREFIX)).toBe(true)
  })

  it('valueAtPath follows map keys and array indexes, and is not fooled by prototype names', () => {
    const fields: { [name: string]: ValueObj } = {
      arr: { arrayValue: { values: [{ mapValue: { fields: { k: { stringValue: 'v' } } } }] } },
    }

    expect(valueAtPath(fields, ['arr', '0', 'k'])).toEqual({ stringValue: 'v' })
    expect(valueAtPath(fields, ['arr', '1'])).toBeUndefined()
    expect(valueAtPath(fields, ['constructor'])).toBeUndefined()
    expect(valueAtPath(fields, ['arr', '0', 'toString'])).toBeUndefined()
  })
})
