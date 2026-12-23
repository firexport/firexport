/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from 'vitest'

import { openConsoleForm, performOp } from '../entrypoints/app.content/firestore/edit/console'
import {
  editTreeOf,
  newNode,
  planOps,
  updateTree,
  withKind,
  withNewChild,
} from '../entrypoints/app.content/firestore/edit/model'
import type { EditNode, EditOp } from '../entrypoints/app.content/firestore/edit/model'
import { canContinue, PRESS_RETRY_DELAYS_MS, runEditOps } from '../entrypoints/app.content/firestore/edit/run'
import type { RunOptions } from '../entrypoints/app.content/firestore/edit/run'
import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'
import { mountFakeConsole } from './helpers/fakeFieldEditor'
import type { FakeConsole } from './helpers/fakeFieldEditor'

// Runs editing a whole document (edit/run.ts) and the clicks through the console (edit/console.ts) from start to end on
// **a fake of the console's field editing UI**: editor → plan → clicks → waiting → result. The shape and the order of
// the fake were measured on 2026-10-14 (header comment of test/helpers/fakeFieldEditor.ts). Even for an edit inside a
// map or array the console rewrites the whole top-level field, so with operations on the same field one after another,
// clicking before the previous one has come back undoes that previous one in the fake too. That is how the 'several
// operations' test checks the waiting.
//
// What this does not prove: the real console (Angular's form, the date parser, the server). The fake only copies the
// measured shape.

const PREFIX = 'projects/demo/databases/(default)'

type Setup = { fake: FakeConsole; latest: { doc: CachedDocument | undefined }; base: CachedDocument; tree: EditNode[] }

function setup(fields: { [name: string]: ValueObj }): Setup {
  const latest: { doc: CachedDocument | undefined } = { doc: undefined }
  const fake = mountFakeConsole(fields, (doc) => {
    latest.doc = doc
  })
  const base = latest.doc as CachedDocument

  return { fake, latest, base, tree: editTreeOf(base.fields, PREFIX) }
}

function run(s: Setup, ops: EditOp[], extra: Partial<RunOptions> = {}) {
  return runEditOps({
    ops,
    baseUpdateTime: s.base.updateTime,
    databasePrefix: PREFIX,
    readDocument: () => s.latest.doc,
    findFieldsPanel: () => s.fake.panel,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
    ...extra,
  })
}

function nodeNamed(nodes: EditNode[], name: string): EditNode {
  const node = nodes.find((candidate) => candidate.name === name)

  if (!node) {
    throw new Error(`no node ${name}`)
  }

  return node
}

function childrenOf(node: EditNode): EditNode[] {
  if (node.value.kind !== 'map' && node.value.kind !== 'array') {
    throw new Error('not a container')
  }

  return node.value.children
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('runEditOps: from start to end on the fake console', () => {
  it('editing one top-level string is one edit form and one write', async () => {
    const s = setup({ s: { stringValue: 'hello' }, n: { integerValue: '1' } })
    const tree = updateTree(s.tree, nodeNamed(s.tree, 's').id, (node) => ({
      ...node,
      value: { kind: 'string', text: 'world' },
    }))
    const ops = planOps(tree)

    expect(ops).toEqual([{ type: 'edit', path: ['s'], value: { kind: 'string', text: 'world' } }])

    const result = await run(s, ops)

    expect(result).toEqual({ outcome: 'saved', done: 1 })
    expect(s.fake.fields().s).toEqual({ stringValue: 'world' })
    expect(s.fake.fields().n).toEqual({ integerValue: '1' })
    expect(s.fake.writes).toEqual([{ kind: 'patch', mask: 's' }])
    expect(openConsoleForm()).toBeNull()
  })

  it('changes a type, edits inside a map, adds new fields (a map, an empty array) and deletes, waiting for each operation so that none undoes the previous one', async () => {
    const s = setup({
      s: { stringValue: 'all' },
      m: { mapValue: { fields: { a: { stringValue: 'x' }, k: { integerValue: '1' } } } },
      gone: { booleanValue: true },
    })
    let tree = s.tree
    tree = updateTree(tree, nodeNamed(tree, 's').id, (node) => ({
      ...withKind(node, 'int64'),
      value: { kind: 'int64', text: '42' },
    }))
    const m = nodeNamed(tree, 'm')
    tree = updateTree(tree, nodeNamed(childrenOf(m), 'k').id, (node) => ({
      ...node,
      value: { kind: 'double', text: '3.25' },
    }))
    tree = updateTree(tree, nodeNamed(childrenOf(m), 'a').id, (node) => ({ ...node, deleted: true }))
    tree = updateTree(tree, nodeNamed(tree, 'gone').id, (node) => ({ ...node, deleted: true }))
    const fresh = {
      ...newNode('map', 'nest'),
      value: {
        kind: 'map' as const,
        children: [
          { ...newNode('array', 'earr') },
          { ...newNode('string', 'q'), value: { kind: 'string' as const, text: 'qq' } },
        ],
      },
    }
    tree = [...tree, fresh]

    const ops = planOps(tree)
    const result = await run(s, ops)

    expect(result).toEqual({ outcome: 'saved', done: ops.length })
    expect(s.fake.fields()).toEqual({
      s: { integerValue: '42' },
      m: { mapValue: { fields: { k: { doubleValue: 3.25 } } } },
      nest: { mapValue: { fields: { earr: { arrayValue: { values: [] } }, q: { stringValue: 'qq' } } } },
    })
    // Edits come first in name order (gone, m, s), then deletes and adds. The edit and the delete inside the map both
    // write to `m`: per top-level field, as in the console.
    expect(s.fake.writes.map((write) => write.mask)).toEqual(['m', 'm', 's', 'gone', 'nest'])
  })

  it('array: edits by the original index, deletes from the largest index, appends at the end', async () => {
    const s = setup({
      arr: {
        arrayValue: {
          values: [{ stringValue: 'a' }, { stringValue: 'b' }, { stringValue: 'c' }, { stringValue: 'd' }],
        },
      },
    })
    let tree = s.tree
    const items = childrenOf(nodeNamed(tree, 'arr'))
    tree = updateTree(tree, (items[2] as EditNode).id, (node) => ({ ...node, value: { kind: 'string', text: 'C' } }))
    tree = updateTree(tree, (items[0] as EditNode).id, (node) => ({ ...node, deleted: true }))
    tree = updateTree(tree, (items[1] as EditNode).id, (node) => ({ ...node, deleted: true }))
    tree = updateTree(tree, nodeNamed(tree, 'arr').id, withNewChild)
    const appended = childrenOf(nodeNamed(tree, 'arr')).at(-1) as EditNode
    tree = updateTree(tree, appended.id, (node) => ({
      ...withKind(node, 'boolean'),
      value: { kind: 'boolean', value: true },
    }))

    const ops = planOps(tree)

    expect(ops.map((op) => [op.type, op.type === 'add' ? op.parent : op.path])).toEqual([
      ['edit', ['arr', '2']],
      ['delete', ['arr', '1']],
      ['delete', ['arr', '0']],
      ['add', ['arr']],
    ])

    const result = await run(s, ops)

    expect(result.outcome).toBe('saved')
    expect(s.fake.fields().arr).toEqual({
      arrayValue: { values: [{ stringValue: 'C' }, { stringValue: 'd' }, { booleanValue: true }] },
    })
  })

  it('puts a timestamp in as the ISO text of local midnight and a time to the second', async () => {
    const s = setup({ t: { timestampValue: '2026-01-01T00:00:00Z' } })
    const tree = updateTree(s.tree, nodeNamed(s.tree, 't').id, (node) => ({
      ...node,
      value: { kind: 'timestamp', date: '2026-01-02', time: '03:04:05' },
    }))

    const result = await run(s, planOps(tree))

    expect(result.outcome).toBe('saved')
    expect(s.fake.fields().t?.timestampValue).toBe(new Date(2026, 0, 2, 3, 4, 5).toISOString())
  })

  it('picks a boolean by the order of the options, where 0 is true', async () => {
    const s = setup({ b: { booleanValue: false } })
    const tree = updateTree(s.tree, nodeNamed(s.tree, 'b').id, (node) => ({
      ...node,
      value: { kind: 'boolean', value: true },
    }))

    expect(await run(s, planOps(tree))).toEqual({ outcome: 'saved', done: 1 })
    expect(s.fake.fields().b).toEqual({ booleanValue: true })
  })

  it('clicks nothing when the document changed after opening (stale)', async () => {
    const s = setup({ s: { stringValue: 'hello' } })
    const tree = updateTree(s.tree, nodeNamed(s.tree, 's').id, (node) => ({
      ...node,
      value: { kind: 'string', text: 'x' },
    }))

    const result = await run(s, planOps(tree), { baseUpdateTime: 'an older version' })

    expect(result).toEqual({ outcome: 'stale', done: 0 })
    expect(s.fake.writes).toEqual([])
    expect(openConsoleForm()).toBeNull()
  })

  it('stops with the text of the warning when the console shows one in the form, and closes the form (rejected)', async () => {
    const s = setup({ s: { stringValue: 'hello' }, t: { stringValue: 'later' } })
    let tree = updateTree(s.tree, nodeNamed(s.tree, 's').id, (node) => ({
      ...node,
      value: { kind: 'string', text: 'x' },
    }))
    tree = updateTree(tree, nodeNamed(tree, 't').id, (node) => ({ ...node, value: { kind: 'string', text: 'y' } }))
    s.fake.rejectNext('property path is longer than 1500 bytes.')

    const result = await run(s, planOps(tree))

    expect(result).toMatchObject({
      outcome: 'failed',
      done: 0,
      failure: 'rejected',
      detail: 'property path is longer than 1500 bytes.',
      op: { type: 'edit', path: ['s'] },
    })
    expect(s.fake.writes).toEqual([])
    expect(openConsoleForm()).toBeNull()
  })

  it('stops when the write does not come back in time (timeout)', async () => {
    const s = setup({ s: { stringValue: 'hello' } })
    const tree = updateTree(s.tree, nodeNamed(s.tree, 's').id, (node) => ({
      ...node,
      value: { kind: 'string', text: 'x' },
    }))
    s.fake.hang()
    let clock = 0

    const result = await run(s, planOps(tree), {
      now: () => clock,
      sleep: async () => {
        clock += 1_000
      },
      timeoutMs: 3_000,
    })

    expect(result).toMatchObject({ outcome: 'failed', done: 0, failure: 'timeout' })
    expect(openConsoleForm()).toBeNull()
  })

  it('does not click when the user has the console edit form open (form_open)', async () => {
    const s = setup({ s: { stringValue: 'hello' } })
    const tree = updateTree(s.tree, nodeNamed(s.tree, 's').id, (node) => ({
      ...node,
      value: { kind: 'string', text: 'x' },
    }))
    ;(s.fake.panel.querySelector('[data-test-id="edit-field-button"]') as HTMLButtonElement).click()

    const result = await run(s, planOps(tree))

    expect(result).toMatchObject({ outcome: 'failed', done: 0, failure: 'form_open' })
    expect(s.fake.writes).toEqual([])
  })

  it('adds a named child with the ＋ of a map', async () => {
    const s = setup({ m: { mapValue: { fields: { a: { stringValue: 'x' } } } } })
    let tree = updateTree(s.tree, nodeNamed(s.tree, 'm').id, withNewChild)
    const added = childrenOf(nodeNamed(tree, 'm')).at(-1) as EditNode
    tree = updateTree(tree, added.id, (node) => ({ ...node, name: 'b', value: { kind: 'string', text: 'y' } }))

    expect(await run(s, planOps(tree))).toEqual({ outcome: 'saved', done: 1 })
    expect(s.fake.fields().m).toEqual({ mapValue: { fields: { a: { stringValue: 'x' }, b: { stringValue: 'y' } } } })
  })
})

describe('performOp: places where it stops before the click', () => {
  it('no_node for a node that does not exist, no_button for bytes, which have no edit button', () => {
    const s = setup({ raw: { bytesValue: 'AAEC' } })

    expect(performOp(s.fake.panel, { type: 'edit', path: ['nope'], value: { kind: 'string', text: '' } })).toEqual({
      ok: false,
      failure: 'no_node',
      step: 'edit',
    })
    expect(performOp(s.fake.panel, { type: 'edit', path: ['raw'], value: { kind: 'string', text: '' } })).toEqual({
      ok: false,
      failure: 'no_button',
      step: 'edit',
    })
  })

  it('does not click and closes the form when the date field cannot read the text (the year is not visible)', () => {
    const s = setup({ t: { timestampValue: '2026-01-01T00:00:00Z' } })

    const result = performOp(s.fake.panel, {
      type: 'edit',
      path: ['t'],
      value: { kind: 'timestamp', date: '2026/01/02', time: '03:04:05' },
    })

    expect(result).toEqual({ ok: false, failure: 'input_rejected', step: 'date' })
    expect(openConsoleForm()).toBeNull()
  })
})

describe('failures before the click: retries, and if that does not help continues with the rest (2026-10-15)', () => {
  it('gets past a momentary failure by retrying, and writes that operation only once', async () => {
    const s = setup({ a: { stringValue: 'x' }, b: { stringValue: 'y' } })
    let tree = updateTree(s.tree, nodeNamed(s.tree, 'a').id, (node) => ({
      ...node,
      value: { kind: 'string', text: 'X' },
    }))
    tree = updateTree(tree, nodeNamed(tree, 'b').id, (node) => ({ ...node, value: { kind: 'string', text: 'Y' } }))
    s.fake.hideEditButtons(['b'])
    const delays: number[] = []

    const result = await run(s, planOps(tree), {
      sleep: async (ms) => {
        if (PRESS_RETRY_DELAYS_MS.includes(ms)) {
          delays.push(ms)
          s.fake.hideEditButtons([])
        }
        await new Promise((resolve) => setTimeout(resolve, 1))
      },
    })

    expect(result).toEqual({ outcome: 'saved', done: 2 })
    expect(delays).toEqual([300])
    expect(s.fake.writes.map((write) => write.mask)).toEqual(['a', 'b'])
  })

  it('if it keeps failing, stops with where it stopped, and the rest can be continued from that version', async () => {
    const s = setup({ a: { stringValue: 'x' }, b: { stringValue: 'y' }, c: { stringValue: 'z' } })
    let tree = s.tree
    for (const [name, text] of [
      ['a', 'X'],
      ['b', 'Y'],
      ['c', 'Z'],
    ] as const) {
      tree = updateTree(tree, nodeNamed(tree, name).id, (node) => ({ ...node, value: { kind: 'string', text } }))
    }
    const ops = planOps(tree)
    s.fake.hideEditButtons(['b'])

    const first = await run(s, ops)

    expect(first).toMatchObject({
      outcome: 'failed',
      done: 1,
      failure: 'no_button',
      detail: 'edit',
      op: { path: ['b'] },
    })
    expect(s.fake.writes.map((write) => write.mask)).toEqual(['a'])
    if (first.outcome !== 'failed') throw new Error('expected a stop')
    expect(first.updateTime).toBe(s.latest.doc?.updateTime)
    expect(canContinue(first)).toBe(true)

    s.fake.hideEditButtons([])
    const second = await run(s, ops.slice(first.done), { baseUpdateTime: first.updateTime })

    expect(second).toEqual({ outcome: 'saved', done: 2 })
    expect(s.fake.fields()).toEqual({ a: { stringValue: 'X' }, b: { stringValue: 'Y' }, c: { stringValue: 'Z' } })
  })

  it('does not continue after a stop where the write is uncertain (timeout) or after a rejection', () => {
    const op = { type: 'edit' as const, path: ['a'], value: { kind: 'null' as const } }
    const base = { outcome: 'failed' as const, done: 1, detail: null, op, updateTime: 'v2' }

    expect(canContinue({ ...base, failure: 'timeout' })).toBe(false)
    expect(canContinue({ ...base, failure: 'rejected' })).toBe(false)
    expect(canContinue({ ...base, failure: 'no_input' })).toBe(true)
    expect(canContinue({ ...base, failure: 'no_panel' })).toBe(true)
    expect(canContinue({ ...base, failure: 'no_input', updateTime: null })).toBe(false)
  })
})
