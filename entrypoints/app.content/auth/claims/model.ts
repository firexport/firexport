import { MAX_CLAIMS_BYTES, RESERVED_CLAIMS } from '../../../../utils/googleApi'

// The editor model for editing custom claims (2026-10-24): pure functions only (no DOM, browser or cache).
//
// The chosen editor is a **form of key and value rows**: the same `name = type ⊖` rows as in the dialog that edits all
// fields of a document (firestore/edit/), with the children of maps and arrays indented. The model of that dialog
// (firestore/edit/model.ts) is not used: it is mixed with the constraints of the console's form (locked types, wire
// values, the console's operations), while editing claims presses nothing in the console and writes **one JSON string
// as a whole** (`accounts:update`). So here:
// - The types are the six of JSON (not translated). Even an existing key can be renamed, because everything is written
//   again.
// - **The key order is that of the server's text**, and new rows go at the end. Apps do not depend on the order of
//   claims, but what was not edited should stay the same to the character.
// - **A number keeps its original text**: reading `9007199254740993` with `Number` and writing it back gives
//   `9007199254740992`. An edited number is also written exactly as the user typed it (only the grammar of JSON numbers
//   is checked).
// - Whether something changed is decided by comparing **the text built from the rows as they were on opening** with the
//   text built now. Differences in whitespace or `\u` escapes of the server's text are not a change.

export const CLAIM_KINDS = ['string', 'number', 'boolean', 'object', 'array', 'null'] as const

export type ClaimKind = (typeof CLAIM_KINDS)[number]

export type ClaimLeaf =
  | { kind: 'string'; text: string }
  /** The exact text of the JSON number. */
  | { kind: 'number'; text: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'null' }

export type ClaimContainer = { kind: 'object' | 'array'; children: ClaimNode[] }

export type ClaimValue = ClaimLeaf | ClaimContainer

export type ClaimNode = {
  /** The React key. Used only inside the dialog. */
  id: string
  /** The key in an object (at the top level, the claim name). For an array element, ''. */
  name: string
  /** The name and value on opening. Null for a row added this time. Changing the type back restores this value. */
  initial: { name: string; value: ClaimValue } | null
  value: ClaimValue
  /** An existing row marked for deletion. The row stays and can be undone (a new row disappears when deleted). */
  deleted: boolean
}

/**
 * The kind of parent: the top level (claims), an object or an array. It decides whether a name is typed and whether
 * reserved names are checked.
 */
export type ClaimParent = 'claims' | 'object' | 'array'

export type ClaimNameProblem = 'name_empty' | 'name_duplicate' | 'name_reserved'

export type ClaimProblem = { name?: ClaimNameProblem; value?: 'number' }

/** Row id → the problem of that row. A row without a problem is absent. */
export type ClaimProblems = Map<string, ClaimProblem>

/** The grammar of a JSON number (RFC 8259): no leading 0, `+`, `.5`, `NaN` or `Infinity`. */
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

let serial = 0

function nextId(): string {
  serial += 1
  return `c${serial}`
}

/** A number that keeps its original text: used only while parsing. */
class NumberText {
  constructor(readonly text: string) {}
}

/**
 * The server's claims text → the top-level rows. A missing or empty text means there are no claims (no rows). Null when
 * it is not a JSON object: the dialog then shows only the text and does not edit it. Numbers keep their original text
 * through the third argument of the reviver (`context.source`); in a browser without it, it is `String(number)`.
 */
export function claimsTreeOf(text: string | undefined): ClaimNode[] | null {
  if (text === undefined || text.trim() === '') {
    return []
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) =>
      typeof value === 'number' ? new NumberText(context?.source ?? String(value)) : value,
    )
  } catch {
    return null
  }

  if (!isPlainObject(parsed)) {
    return null
  }

  return Object.entries(parsed).map(([name, value]) => existingNode(name, claimValueOf(value)))
}

function claimValueOf(value: unknown): ClaimValue {
  if (value instanceof NumberText) {
    return { kind: 'number', text: value.text }
  }

  if (typeof value === 'string') {
    return { kind: 'string', text: value }
  }

  if (typeof value === 'boolean') {
    return { kind: 'boolean', value }
  }

  if (Array.isArray(value)) {
    return { kind: 'array', children: value.map((child) => existingNode('', claimValueOf(child))) }
  }

  if (isPlainObject(value)) {
    return {
      kind: 'object',
      children: Object.entries(value).map(([name, child]) => existingNode(name, claimValueOf(child))),
    }
  }

  return { kind: 'null' }
}

function existingNode(name: string, value: ClaimValue): ClaimNode {
  return { id: nextId(), name, initial: { name, value }, value, deleted: false }
}

/** A new row: in an object or at the top level the user types the name (in an array it is ''). */
export function newClaimNode(kind: ClaimKind = 'string', name = ''): ClaimNode {
  return { id: nextId(), name, initial: null, value: defaultClaimValue(kind), deleted: false }
}

export function defaultClaimValue(kind: ClaimKind): ClaimValue {
  switch (kind) {
    case 'string':
      return { kind, text: '' }
    case 'number':
      return { kind, text: '0' }
    case 'boolean':
      return { kind, value: true }
    case 'null':
      return { kind }
    case 'object':
    case 'array':
      return { kind, children: [] }
  }
}

export function isClaimContainer(value: ClaimValue): value is ClaimContainer {
  return value.kind === 'object' || value.kind === 'array'
}

/**
 * Turns the rows into the JSON text of the claims (without whitespace). Rows marked for deletion are left out. Numbers
 * use their text as is; strings and keys use `JSON.stringify`. Without any rows it is `'{}'`, and writing that deletes
 * the claims.
 */
export function claimsTextOf(nodes: ClaimNode[]): string {
  return objectText(nodes)
}

function objectText(nodes: ClaimNode[]): string {
  const parts = nodes
    .filter((node) => !node.deleted)
    .map((node) => `${JSON.stringify(node.name)}:${valueText(node.value)}`)

  return `{${parts.join(',')}}`
}

function valueText(value: ClaimValue): string {
  switch (value.kind) {
    case 'string':
      return JSON.stringify(value.text)
    case 'number':
      return value.text
    case 'boolean':
      return value.value ? 'true' : 'false'
    case 'null':
      return 'null'
    case 'object':
      return objectText(value.children)
    case 'array':
      return `[${value.children
        .filter((child) => !child.deleted)
        .map((child) => valueText(child.value))
        .join(',')}]`
  }
}

/** The UTF-8 bytes of the claims text, compared with the limit (`MAX_CLAIMS_BYTES`). */
export function claimsBytesOf(text: string): number {
  return new TextEncoder().encode(text).length
}

export function isOverClaimsLimit(text: string): boolean {
  return claimsBytesOf(text) > MAX_CLAIMS_BYTES
}

/** The number of top-level claims left (without the ones marked for deletion). */
export function countClaims(nodes: ClaimNode[]): number {
  return nodes.filter((node) => !node.deleted).length
}

/** Changes that row (at any depth). When `update` returns null, the row disappears. */
export function updateClaims(
  nodes: ClaimNode[],
  id: string,
  update: (node: ClaimNode) => ClaimNode | null,
): ClaimNode[] {
  const next: ClaimNode[] = []
  let changed = false

  for (const node of nodes) {
    if (node.id === id) {
      const updated = update(node)

      changed = true

      if (updated !== null) {
        next.push(updated)
      }

      continue
    }

    if (isClaimContainer(node.value)) {
      const children = updateClaims(node.value.children, id, update)

      if (children !== node.value.children) {
        changed = true
        next.push({ ...node, value: { ...node.value, children } })
        continue
      }
    }

    next.push(node)
  }

  return changed ? next : nodes
}

/** Changes the type. Going back to the type it had on opening restores the value it had on opening. */
export function withClaimKind(node: ClaimNode, kind: ClaimKind): ClaimNode {
  if (node.value.kind === kind) {
    return node
  }

  const value = node.initial?.value.kind === kind ? node.initial.value : defaultClaimValue(kind)

  return { ...node, value }
}

/** Adds one new row at the end of an object or array. */
export function withNewClaimChild(node: ClaimNode): ClaimNode {
  if (!isClaimContainer(node.value)) {
    return node
  }

  return {
    ...node,
    value: { ...node.value, children: [...node.value.children, newClaimNode('string')] },
  }
}

/**
 * Whether the name or value of the row itself (for a map or array, only the type) differs from when it was opened: the
 * "changed" mark of the row. A changed child is marked on the child.
 */
export function isClaimChangedHere(node: ClaimNode): boolean {
  if (node.initial === null) {
    return false
  }

  if (node.initial.name !== node.name) {
    return true
  }

  const before = node.initial.value
  const after = node.value

  if (before.kind !== after.kind) {
    return true
  }

  if (isClaimContainer(before) || isClaimContainer(after)) {
    return false
  }

  return valueText(before) !== valueText(after)
}

/**
 * The problems of each row. Names are checked only on rows that are new or were renamed (a name from the server can be
 * used as is): an empty name, the same name among siblings (not counting deleted rows), and a reserved name at the
 * **top level** (`RESERVED_CLAIMS`; the same name further inside is fine). A number must follow the grammar of JSON
 * numbers and be finite. Deleted rows and everything under them are not checked.
 */
export function validateClaims(nodes: ClaimNode[]): ClaimProblems {
  const problems: ClaimProblems = new Map()

  validateChildren(nodes, 'claims', problems)

  return problems
}

function validateChildren(nodes: ClaimNode[], parent: ClaimParent, problems: ClaimProblems): void {
  const live = nodes.filter((node) => !node.deleted)

  for (const node of live) {
    const problem: ClaimProblem = {}

    if (parent !== 'array') {
      const name = nameProblem(node, parent, live)

      if (name !== null) {
        problem.name = name
      }
    }

    if (node.value.kind === 'number' && !isJsonNumber(node.value.text)) {
      problem.value = 'number'
    }

    if (problem.name !== undefined || problem.value !== undefined) {
      problems.set(node.id, problem)
    }

    if (isClaimContainer(node.value)) {
      validateChildren(node.value.children, node.value.kind, problems)
    }
  }
}

function nameProblem(node: ClaimNode, parent: ClaimParent, siblings: ClaimNode[]): ClaimNameProblem | null {
  if (parent === 'claims' && RESERVED_CLAIMS.has(node.name)) {
    return 'name_reserved'
  }

  if (node.initial !== null && node.initial.name === node.name) {
    return null
  }

  if (node.name === '') {
    return 'name_empty'
  }

  return siblings.some((sibling) => sibling !== node && sibling.name === node.name) ? 'name_duplicate' : null
}

export function isJsonNumber(text: string): boolean {
  return JSON_NUMBER.test(text) && Number.isFinite(Number(text))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof NumberText)
}
