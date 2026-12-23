import { describe, expect, it } from 'vitest'
import {
  claimsBytesOf,
  claimsTextOf,
  claimsTreeOf,
  countClaims,
  isClaimChangedHere,
  isOverClaimsLimit,
  newClaimNode,
  updateClaims,
  validateClaims,
  withClaimKind,
  withNewClaimChild,
} from '../entrypoints/app.content/auth/claims/model'
import type { ClaimNode } from '../entrypoints/app.content/auth/claims/model'

// This is a regression test. The model of the custom claims editor (auth/claims/model.ts, 2026-10-24): a specification
// of new behavior. It reads the server's claims text into key and value rows and writes it back as JSON text: key order
// and the text of numbers stay as they are, new rows go at the end, deleted rows are left out, and without rows it is
// `{}`. The problems are a name that was newly typed or changed (empty or the same as another), a reserved name at the
// top level, and text that is not a JSON number.

function tree(text: string): ClaimNode[] {
  const nodes = claimsTreeOf(text)

  if (nodes === null) {
    throw new Error('not an object')
  }

  return nodes
}

function byName(nodes: ClaimNode[], name: string): ClaimNode {
  const node = nodes.find((candidate) => candidate.name === name)

  if (!node) {
    throw new Error(`no ${name}`)
  }

  return node
}

describe('claimsTreeOf · claimsTextOf: round trip', () => {
  it('reads the server text into rows and writes the same text back: same key order, whitespace removed', () => {
    const text = '{ "tier": 2, "role": "admin", "flags": { "beta": true, "none": null }, "tags": ["a", 1.5e3] }'

    expect(claimsTextOf(tree(text))).toBe(
      '{"tier":2,"role":"admin","flags":{"beta":true,"none":null},"tags":["a",1.5e3]}',
    )
    expect(tree(text).map((node) => [node.name, node.value.kind])).toEqual([
      ['tier', 'number'],
      ['role', 'string'],
      ['flags', 'object'],
      ['tags', 'array'],
    ])
  })

  it('keeps integers above 2^53 and the original text of numbers', () => {
    expect(claimsTextOf(tree('{"big":9007199254740993,"e":1E2,"neg":-0.50}'))).toBe(
      '{"big":9007199254740993,"e":1E2,"neg":-0.50}',
    )
  })

  it('rewrites the escapes in strings with JSON.stringify; the value is the same', () => {
    const text = claimsTextOf(tree('{"name":"\\u00e9\\n\\"q\\"","키":"값"}'))

    expect(JSON.parse(text)).toEqual({ name: 'é\n"q"', 키: '값' })
  })

  it('missing or empty text means no claims (no rows); written back, it is {}', () => {
    expect(claimsTreeOf(undefined)).toEqual([])
    expect(claimsTreeOf('  ')).toEqual([])
    expect(claimsTextOf([])).toBe('{}')
  })

  it('null if it is not a JSON object', () => {
    for (const text of ['[]', '"x"', '1', 'null', '{', '{"a":}']) {
      expect(claimsTreeOf(text), text).toBeNull()
    }
  })
})

describe('editing', () => {
  it('deleted rows are left out, and new rows are added at the end', () => {
    let nodes = tree('{"role":"admin","tier":2}')

    nodes = updateClaims(nodes, byName(nodes, 'role').id, (node) => ({ ...node, deleted: true }))
    nodes = [...nodes, { ...newClaimNode('boolean', 'beta') }]

    expect(claimsTextOf(nodes)).toBe('{"tier":2,"beta":true}')
    expect(countClaims(nodes)).toBe(2)
  })

  it('changes nested rows by id too, and a new row that is removed disappears', () => {
    let nodes = tree('{"flags":{"beta":true}}')
    const flags = byName(nodes, 'flags')

    nodes = updateClaims(nodes, flags.id, withNewClaimChild)

    const added = (byName(nodes, 'flags').value as { children: ClaimNode[] }).children[1] as ClaimNode

    nodes = updateClaims(nodes, added.id, (node) => ({ ...node, name: 'gamma', value: { kind: 'string', text: 'on' } }))
    expect(claimsTextOf(nodes)).toBe('{"flags":{"beta":true,"gamma":"on"}}')

    nodes = updateClaims(nodes, added.id, () => null)
    expect(claimsTextOf(nodes)).toBe('{"flags":{"beta":true}}')
  })

  it('writes array elements in order without names, and leaves out deleted ones', () => {
    let nodes = tree('{"tags":["a","b","c"]}')
    const middle = (byName(nodes, 'tags').value as { children: ClaimNode[] }).children[1] as ClaimNode

    nodes = updateClaims(nodes, middle.id, (node) => ({ ...node, deleted: true }))

    expect(claimsTextOf(nodes)).toBe('{"tags":["a","c"]}')
  })

  it('the name of an existing key can be changed too: the whole text is rewritten', () => {
    let nodes = tree('{"role":"admin"}')

    nodes = updateClaims(nodes, byName(nodes, 'role').id, (node) => ({ ...node, name: 'roles' }))

    expect(claimsTextOf(nodes)).toBe('{"roles":"admin"}')
    expect(isClaimChangedHere(byName(nodes, 'roles'))).toBe(true)
  })

  it('changing the type and changing it back restores the value from when it was opened', () => {
    const tier = byName(tree('{"tier":2}'), 'tier')
    const asText = withClaimKind(tier, 'string')

    expect(asText.value).toEqual({ kind: 'string', text: '' })
    expect(isClaimChangedHere(asText)).toBe(true)

    const back = withClaimKind(asText, 'number')

    expect(back.value).toEqual({ kind: 'number', text: '2' })
    expect(isClaimChangedHere(back)).toBe(false)
  })

  it('if only the children of an object change, the row of the object is not changed (the children show it)', () => {
    let nodes = tree('{"flags":{"beta":true}}')
    const beta = (byName(nodes, 'flags').value as { children: ClaimNode[] }).children[0] as ClaimNode

    nodes = updateClaims(nodes, beta.id, (node) => ({ ...node, value: { kind: 'boolean', value: false } }))

    expect(isClaimChangedHere(byName(nodes, 'flags'))).toBe(false)
  })

  it('without edits, equals the text written on opening: a difference only in the whitespace of the server text is not a change', () => {
    const opened = tree('{ "role" : "admin" }')

    expect(claimsTextOf(opened)).toBe(claimsTextOf(tree('{"role":"admin"}')))
  })
})

describe('validateClaims', () => {
  it('an empty name on a new row and the same name among siblings; deleted rows do not count', () => {
    let nodes = tree('{"role":"admin","tier":2}')
    const empty = newClaimNode('string', '')
    const dup = newClaimNode('string', 'role')

    nodes = [...nodes, empty, dup]

    const problems = validateClaims(nodes)

    expect(problems.get(empty.id)).toEqual({ name: 'name_empty' })
    expect(problems.get(dup.id)).toEqual({ name: 'name_duplicate' })
    // A name that came from the server can be used as it is; only the new row is blamed.
    expect(problems.has(byName(nodes, 'role').id)).toBe(false)

    nodes = updateClaims(nodes, byName(nodes, 'role').id, (node) => ({ ...node, deleted: true }))
    expect(validateClaims(nodes).has(dup.id)).toBe(false)
  })

  it('a reserved name is a problem only at the top level', () => {
    const top = newClaimNode('string', 'sub')
    const nested = tree('{"profile":{}}')
    const withChild = updateClaims(nested, byName(nested, 'profile').id, (node) => ({
      ...node,
      value: { kind: 'object', children: [newClaimNode('string', 'sub'), newClaimNode('number', 'firebase')] },
    }))

    expect(validateClaims([top]).get(top.id)).toEqual({ name: 'name_reserved' })
    expect(validateClaims(withChild).size).toBe(0)
  })

  it('a number must be the text of a JSON number', () => {
    for (const text of ['1', '-0', '0.5', '1e10', '-1.5E-3', '9007199254740993']) {
      const node = { ...newClaimNode('number', 'n'), value: { kind: 'number' as const, text } }

      expect(validateClaims([node]).size, text).toBe(0)
    }

    for (const text of ['', '01', '+1', '.5', '1.', 'NaN', 'Infinity', '1e999', '0x10', '1 ']) {
      const node = { ...newClaimNode('number', 'n'), value: { kind: 'number' as const, text } }

      expect(validateClaims([node]).get(node.id), text).toEqual({ value: 'number' })
    }
  })

  it('does not check names on array elements', () => {
    const nodes = tree('{"tags":["a"]}')

    expect(validateClaims(nodes).size).toBe(0)
  })
})

describe('size', () => {
  it('counts UTF-8 bytes, up to 1000 bytes', () => {
    const fill = (bytes: number) => `{"a":"${'x'.repeat(bytes - 8)}"}`

    expect(claimsBytesOf(fill(1000))).toBe(1000)
    expect(isOverClaimsLimit(fill(1000))).toBe(false)
    expect(isOverClaimsLimit(fill(1001))).toBe(true)
    expect(claimsBytesOf('{"a":"가"}')).toBe(11)
  })
})
