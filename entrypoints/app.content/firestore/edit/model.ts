import type { ValueObj } from '../value'

// The editor model for editing a whole document at once (2026-10-14). Pure functions only (no DOM, browser or cache).
//
// It follows the original field editing UI, but shows everything at once, and we automate saving the changes. So this
// model holds **exactly the values the console's field edit form works with**: the ten types (no bytes or vector), and
// the text of the value fields (int64 and double as text, timestamp as a date plus a time to the second in the
// browser's time zone, reference as a path inside the database). What to write is turned into console operations (edit,
// add, delete), which console.ts presses.
//
// What the console accepts and does not accept (measured 2026-10-14):
// - The **name of an existing field cannot be changed** (the field input of the edit form is disabled). Only a new
//   field gets a typed name.
// - **map, array and bytes nodes have no edit button.** Their type cannot be changed (delete and add again), and maps
//   and arrays are edited child by child (edit, ＋, delete). A leaf can become any type in a single edit (for a map or
//   array, children included, in one form).
// - ＋ on an array **appends to the end**. Inserting in the middle or reordering is not possible.
//
// The comparison is between **the editor values at the time the dialog opened** and the current editor values (not
// against wire values). So values the editor cannot fully show (a timestamp with microseconds, a `NaN` double, a
// reference into another database) are not written if untouched. They stay as they are.

export type EditKind =
  | 'string'
  | 'int64'
  | 'double'
  | 'boolean'
  | 'null'
  | 'timestamp'
  | 'geopoint'
  | 'reference'
  | 'bytes'
  | 'map'
  | 'array'

/**
 * The console's type options, with the console's exact text and order (measured: the text is English in the Korean
 * console too). There is no bytes.
 */
export const CONSOLE_KINDS = [
  'string',
  'int64',
  'double',
  'boolean',
  'map',
  'array',
  'null',
  'timestamp',
  'geopoint',
  'reference',
] as const

export type ConsoleKind = (typeof CONSOLE_KINDS)[number]

export type LeafValue =
  | { kind: 'string'; text: string }
  | { kind: 'int64'; text: string }
  | { kind: 'double'; text: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'null' }
  /**
   * `date` is `YYYY-MM-DD` and `time` is `HH:MM:SS` (or `HH:MM`), both in the browser's time zone, as in the console's
   * edit form.
   */
  | { kind: 'timestamp'; date: string; time: string }
  | { kind: 'geopoint'; latitude: string; longitude: string }
  /**
   * The path inside the database (`fx_basic/b2`). If it points into another database, it is the original full name (not
   * written unless edited).
   */
  | { kind: 'reference'; path: string }
  /** A value the console cannot edit. Display only. */
  | { kind: 'bytes'; base64: string }

export type ContainerValue = { kind: 'map' | 'array'; children: EditNode[] }

export type EditValue = LeafValue | ContainerValue

export type EditNode = {
  /** The React key. Used only inside the dialog. */
  id: string
  /** The map key (the field name at the top level). '' for array elements. */
  name: string
  /**
   * The value when the dialog opened. null means a row added this time. For a map or array it includes the original
   * children: changing the type back returns to this.
   */
  initial: EditValue | null
  value: EditValue
  /**
   * An existing row marked for deletion. The row stays and the deletion can be undone (a new row disappears when
   * deleted).
   */
  deleted: boolean
  /**
   * The wire value when the dialog opened (the Value JSON of the cached document as is). A new row has none. When
   * saving with a Google account (commit.ts), unedited rows send this as is: rebuilding them from the editor value
   * would change values the editor cannot fully show, such as a timestamp with microseconds or a `NaN` double.
   */
  wire?: ValueObj
}

/**
 * The kind of parent: top level (document), map or array. It decides whether a name is typed and whether the path
 * segment is a key or an index.
 */
export type ParentKind = 'document' | 'map' | 'array'

let serial = 0

function nextId(): string {
  serial += 1
  return `n${serial}`
}

export function isContainer(value: EditValue): value is ContainerValue {
  return value.kind === 'map' || value.kind === 'array'
}

/**
 * Whether the console cannot edit this node in place: maps, arrays and bytes have no edit button (measured). The type
 * selector is locked.
 */
export function isKindLocked(node: EditNode): boolean {
  return node.initial !== null && (isContainer(node.initial) || node.initial.kind === 'bytes')
}

/**
 * The editor's top-level rows from the fields of a cached document (wire Value JSON). Sorted by name, because that is
 * how the console's field panel draws them (measured: `f_array`, `f_bool`, …, and inside maps too). `databasePrefix` is
 * `projects/{p}/databases/{db}`; references are shortened to the path below it.
 */
export function editTreeOf(fields: { [name: string]: ValueObj }, databasePrefix: string): EditNode[] {
  return sortedEntries(fields).map(([name, value]) => existingNode(name, editValueOf(value, databasePrefix), value))
}

function existingNode(name: string, value: EditValue, wire: ValueObj): EditNode {
  return { id: nextId(), name, initial: value, value, deleted: false, wire }
}

/** A new row. In a map or at the top level the user types the name ('' in an array). */
export function newNode(kind: ConsoleKind, name = ''): EditNode {
  return { id: nextId(), name, initial: null, value: defaultValue(kind), deleted: false }
}

function sortedEntries<T>(fields: { [name: string]: T }): Array<[string, T]> {
  return Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * One Value JSON to an editor value. Throws on an unknown shape (the cache only holds documents that can be converted,
 * see store.ts).
 */
export function editValueOf(value: ValueObj, databasePrefix: string): EditValue {
  if (value.mapValue !== undefined) {
    return {
      kind: 'map',
      children: sortedEntries(value.mapValue.fields ?? {}).map(([name, child]) =>
        existingNode(name, editValueOf(child, databasePrefix), child),
      ),
    }
  }

  if (value.arrayValue !== undefined) {
    return {
      kind: 'array',
      children: (value.arrayValue.values ?? []).map((child) =>
        existingNode('', editValueOf(child, databasePrefix), child),
      ),
    }
  }

  if (value.stringValue !== undefined) {
    return { kind: 'string', text: value.stringValue }
  }

  if (value.integerValue !== undefined) {
    return { kind: 'int64', text: String(value.integerValue) }
  }

  if (value.doubleValue !== undefined) {
    // INFO: proto3 JSON sends `NaN` and `Infinity` as strings. They are left as is (not written unless edited; once
    // edited, a number has to be typed).
    return { kind: 'double', text: String(value.doubleValue) }
  }

  if (value.booleanValue !== undefined) {
    return { kind: 'boolean', value: value.booleanValue }
  }

  if ('nullValue' in value) {
    return { kind: 'null' }
  }

  if (value.timestampValue !== undefined) {
    const parts = localTimestampParts(value.timestampValue)

    if (parts === null) {
      throw new Error('unreadable timestampValue')
    }

    return { kind: 'timestamp', ...parts }
  }

  if (value.geoPointValue !== undefined) {
    // INFO: a coordinate of 0 is not sent on the wire (see the ValueObj comment in value.ts).
    return {
      kind: 'geopoint',
      latitude: String(value.geoPointValue.latitude ?? 0),
      longitude: String(value.geoPointValue.longitude ?? 0),
    }
  }

  if (value.referenceValue !== undefined) {
    const prefix = `${databasePrefix}/documents/`

    return {
      kind: 'reference',
      path: value.referenceValue.startsWith(prefix) ? value.referenceValue.slice(prefix.length) : value.referenceValue,
    }
  }

  if (value.bytesValue !== undefined) {
    return { kind: 'bytes', base64: value.bytesValue }
  }

  throw new Error('unknown Value JSON')
}

/**
 * The value right after a type is selected. Same as when the console's form switches to that type (measured: 0 for
 * int64, double and coordinates, false for boolean). Only timestamp differs: the console leaves it empty, ours is
 * **now** (with an empty field, saving stays disabled and the user would have to type the date first). Maps and arrays
 * are empty, while the console puts in one empty child row.
 */
export function defaultValue(kind: ConsoleKind, now: Date = new Date()): EditValue {
  switch (kind) {
    case 'string':
      return { kind, text: '' }
    case 'int64':
    case 'double':
      return { kind, text: '0' }
    case 'boolean':
      return { kind, value: false }
    case 'null':
      return { kind }
    case 'timestamp':
      return { kind, ...localPartsOf(now) }
    case 'geopoint':
      return { kind, latitude: '0', longitude: '0' }
    case 'reference':
      return { kind, path: '' }
    case 'map':
    case 'array':
      return { kind, children: [] }
  }
}

/* ------------------------------------------------------------------ Editing */

/**
 * Replaces the row with this id by the result of `update`; null removes the row. If there is no such row, returns the
 * same array. Searches inside maps and arrays too (the parents become new objects so that React re-renders. `initial`
 * is untouched, so comparison is still against the original value).
 */
export function updateTree(nodes: EditNode[], id: string, update: (node: EditNode) => EditNode | null): EditNode[] {
  let changed = false
  const next: EditNode[] = []

  for (const node of nodes) {
    if (node.id === id) {
      changed = true

      const updated = update(node)

      if (updated !== null) {
        next.push(updated)
      }

      continue
    }

    if (isContainer(node.value)) {
      const children = updateTree(node.value.children, id, update)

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

/**
 * The row with its type changed. Going back to the original type restores the original value (for a map or array, the
 * original children too).
 */
export function withKind(node: EditNode, kind: ConsoleKind): EditNode {
  if (node.value.kind === kind) {
    return node
  }

  return { ...node, value: node.initial?.kind === kind ? node.initial : defaultValue(kind) }
}

/** Appends one new child (string) to a map or array row. */
export function withNewChild(node: EditNode): EditNode {
  if (!isContainer(node.value)) {
    return node
  }

  return { ...node, value: { ...node.value, children: [...node.value.children, newNode('string')] } }
}

/* ------------------------------------------------------------------ timestamp */

const pad = (value: number, width = 2) => String(value).padStart(width, '0')

function localPartsOf(date: Date): { date: string; time: string } {
  return {
    date: `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
  }
}

/**
 * The milliseconds of a wire timestamp string (RFC 3339). Fractional seconds are read only down to milliseconds (the
 * limit of `Date`; the editor only shows seconds). null if malformed.
 */
export function timestampMs(text: string): number | null {
  const match = /^(.+T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/i.exec(text)

  if (!match) {
    return null
  }

  const fraction = match[2] === undefined ? '' : `.${match[2].slice(0, 3).padEnd(3, '0')}`
  const ms = Date.parse(`${match[1]}${fraction}${match[3]}`)

  return Number.isNaN(ms) ? null : ms
}

/**
 * A wire timestamp as a date and a time to the second in the browser's time zone, which is what the console's edit form
 * shows (`12:04:05` = `03:04:05Z` in KST, measured).
 */
export function localTimestampParts(text: string): { date: string; time: string } | null {
  const ms = timestampMs(text)

  return ms === null ? null : localPartsOf(new Date(ms))
}

/**
 * The milliseconds of the editor's date and time (browser time zone). null if the date does not exist (February 30) or
 * is malformed.
 */
export function localTimestampMs(date: string, time: string): number | null {
  const d = /^(\d{4,6})-(\d{2})-(\d{2})$/.exec(date)
  const t = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time)

  if (!d || !t) {
    return null
  }

  const [year, month, day] = [Number(d[1]), Number(d[2]), Number(d[3])]
  const [hours, minutes, seconds] = [Number(t[1]), Number(t[2]), Number(t[3] ?? '0')]

  if (hours > 23 || minutes > 59 || seconds > 59) {
    return null
  }

  // INFO: `new Date(y, …)` reads years 0 to 99 as 19xx (the 1900s), so the year is set with `setFullYear`.
  const local = new Date(2000, 0, 1, 0, 0, 0, 0)
  local.setFullYear(year, month - 1, day)
  local.setHours(hours, minutes, seconds, 0)

  if (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== day) {
    return null
  }

  return local.getTime()
}

/** `HH:MM` becomes `HH:MM:00`, the shape that goes into the console's time field (`step=1`). */
export function fullTime(time: string): string {
  return /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time
}

/* ------------------------------------------------------------------ Comparison */

function sameLeaf(a: EditValue, b: EditValue): boolean {
  switch (a.kind) {
    case 'string':
    case 'int64':
    case 'double':
      return b.kind === a.kind && b.text === a.text
    case 'boolean':
      return b.kind === 'boolean' && b.value === a.value
    case 'null':
      return b.kind === 'null'
    case 'timestamp':
      return b.kind === 'timestamp' && b.date === a.date && fullTime(b.time) === fullTime(a.time)
    case 'geopoint':
      return b.kind === 'geopoint' && b.latitude === a.latitude && b.longitude === a.longitude
    case 'reference':
      return b.kind === 'reference' && b.path === a.path
    case 'bytes':
      return b.kind === 'bytes' && b.base64 === a.base64
    case 'map':
    case 'array':
      return false
  }
}

/**
 * Whether this row (or anything below it) causes a write: a new row, a deleted row, a leaf with a changed value, a map
 * or array with a changed child.
 */
export function isDirty(node: EditNode): boolean {
  if (node.initial === null || node.deleted) {
    return true
  }

  if (isContainer(node.initial)) {
    return node.value.kind !== node.initial.kind || (isContainer(node.value) && node.value.children.some(isDirty))
  }

  return !sameLeaf(node.initial, node.value)
}

/**
 * Whether this row **itself** changed, for marking it on screen. A map or array does not count as changed when a child
 * changes (the child row gets the mark).
 */
export function isChangedHere(node: EditNode): boolean {
  if (node.initial === null || node.deleted) {
    return false
  }

  if (isContainer(node.initial)) {
    return node.value.kind !== node.initial.kind
  }

  return !sameLeaf(node.initial, node.value)
}

/* ------------------------------------------------------------------ Plan */

/** Path segments: map keys and array indexes (decimal text). The top-level field is the first segment. */
export type FieldPath = string[]

/**
 * One console operation = one write (measured: the console saves each field separately).
 *
 * - `edit`: in the edit form of that leaf, set the type and value and update (if the value is a map or array, children
 *   included, in that form).
 * - `add`: "Add field" of the field panel at the top level, the ＋ of the node for a map or array. `name` is null for an
 *   array (appended to the end).
 * - `delete`: the trash can of that node with Shift held down (no confirmation dialog, as the console's own hint says).
 */
export type EditOp =
  | { type: 'edit'; path: FieldPath; value: EditValue }
  | { type: 'add'; parent: FieldPath; parentKind: ParentKind; name: string | null; value: EditValue }
  | { type: 'delete'; path: FieldPath; parentKind: ParentKind }

/**
 * The order of console operations for the editor's top-level rows.
 *
 * The top level and maps go **edit → delete → add**, so that a new row can reuse a deleted name (the console's "Add
 * field" does not accept an existing name and reports that the field ID is already in use, measured). Arrays go **edit
 * (original index) → delete (highest index first) → append**, an order in which no operation shifts the indexes of the
 * ones after it.
 */
export function planOps(root: EditNode[]): EditOp[] {
  return planChildren(root, [], 'document')
}

function planChildren(children: EditNode[], parent: FieldPath, parentKind: ParentKind): EditOp[] {
  const edits: EditOp[] = []
  const deletes: EditOp[] = []
  const adds: EditOp[] = []
  let index = 0

  for (const child of children) {
    if (child.initial === null) {
      adds.push({
        type: 'add',
        parent,
        parentKind,
        name: parentKind === 'array' ? null : child.name,
        value: child.value,
      })
      continue
    }

    const path = [...parent, parentKind === 'array' ? String(index) : child.name]
    index += 1

    if (child.deleted) {
      deletes.push({ type: 'delete', path, parentKind })
      continue
    }

    const initial = child.initial

    if (isContainer(initial) && child.value.kind === initial.kind && isContainer(child.value)) {
      edits.push(...planChildren(child.value.children, path, initial.kind))
    } else if (isKindLocked(child)) {
      // INFO: the console has no edit form for this position. The UI locks the type selector, so this is never reached.
      // If it is, delete and add again (in an array it moves to the end).
      if (isDirty(child)) {
        deletes.push({ type: 'delete', path, parentKind })
        adds.push({
          type: 'add',
          parent,
          parentKind,
          name: parentKind === 'array' ? null : child.name,
          value: child.value,
        })
      }
    } else if (!sameLeaf(initial, child.value)) {
      edits.push({ type: 'edit', path, value: child.value })
    }
  }

  return [...edits, ...(parentKind === 'array' ? deletes.reverse() : deletes), ...adds]
}

/** The number of changed top-level fields, included in the event. */
export function countDirtyFields(root: EditNode[]): number {
  return root.filter(isDirty).length
}

/* ------------------------------------------------------------------ Validation */

export type Problem =
  | 'name_empty'
  | 'name_reserved'
  | 'name_duplicate'
  | 'name_too_long'
  | 'int64'
  | 'double'
  | 'latitude'
  | 'longitude'
  | 'timestamp'
  | 'reference'

/** What is wrong in each row, keyed by row id. Name and value are separate. */
export type Problems = Map<string, { name?: Problem; value?: Problem }>

const INT64_MIN = -(2n ** 63n)
const INT64_MAX = 2n ** 63n - 1n
// INFO: the console's double and coordinate fields are `<input type=number>`, so only the decimal text such a field
// accepts is allowed (the field blanks out `0x10` and `Infinity`).
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
/**
 * Firestore limits a field path to 1,500 bytes (the server rejects it with `property path is longer than 1500 bytes.`,
 * measured). Checked per name.
 */
const NAME_MAX_BYTES = 1500

/**
 * Only looks at rows that will be written: new rows and leaves with edited values (inside maps and arrays too). An
 * unedited row is not written, so it is not an error even if it holds a value the editor cannot show (such as a `NaN`
 * double).
 */
export function validateTree(root: EditNode[]): Problems {
  const problems: Problems = new Map()
  validateChildren(root, 'document', false, problems)
  return problems
}

function validateChildren(children: EditNode[], parentKind: ParentKind, isWritten: boolean, problems: Problems): void {
  const live = children.filter((child) => !child.deleted)

  for (const child of live) {
    const written = isWritten || child.initial === null || isChangedHere(child)
    const found: { name?: Problem; value?: Problem } = {}

    if (child.initial === null && parentKind !== 'array') {
      const name = nameProblem(
        child.name,
        live.filter((other) => other !== child).map((other) => other.name),
      )

      if (name !== null) {
        found.name = name
      }
    }

    if (written && !isContainer(child.value)) {
      const value = valueProblem(child.value)

      if (value !== null) {
        found.value = value
      }
    }

    if (found.name !== undefined || found.value !== undefined) {
      problems.set(child.id, found)
    }

    if (isContainer(child.value)) {
      validateChildren(child.value.children, child.value.kind, written, problems)
    }
  }
}

function nameProblem(name: string, siblings: string[]): Problem | null {
  if (name === '') {
    return 'name_empty'
  }

  // INFO: Firestore does not accept `__.*__` names (the same rule as the import, import/fields.ts).
  if (/^__.*__$/s.test(name)) {
    return 'name_reserved'
  }

  if (new TextEncoder().encode(name).length > NAME_MAX_BYTES) {
    return 'name_too_long'
  }

  return siblings.includes(name) ? 'name_duplicate' : null
}

function valueProblem(value: LeafValue): Problem | null {
  switch (value.kind) {
    case 'int64': {
      const text = value.text.trim()

      if (!/^-?\d+$/.test(text)) {
        return 'int64'
      }

      const parsed = BigInt(text)
      return parsed < INT64_MIN || parsed > INT64_MAX ? 'int64' : null
    }

    case 'double':
      return DECIMAL.test(value.text.trim()) && Number.isFinite(Number(value.text)) ? null : 'double'

    case 'geopoint': {
      const latitude = value.latitude.trim()
      const longitude = value.longitude.trim()

      if (!DECIMAL.test(latitude) || Math.abs(Number(latitude)) > 90) {
        return 'latitude'
      }

      return DECIMAL.test(longitude) && Math.abs(Number(longitude)) <= 180 ? null : 'longitude'
    }

    case 'timestamp':
      return localTimestampMs(value.date, value.time) === null ? 'timestamp' : null

    case 'reference': {
      const segments = referenceSegments(value.path)
      return segments.length >= 2 && segments.length % 2 === 0 ? null : 'reference'
    }

    default:
      return null
  }
}

/**
 * The path segments of a reference field. Leading, trailing and doubled `/` are dropped (the console's placeholder is
 * `collection/document001/`).
 */
export function referenceSegments(path: string): string[] {
  return path
    .trim()
    .split('/')
    .filter((segment) => segment !== '')
}

/* ------------------------------------------------------------------ Verification */

/** The value at that path in a cached document's fields. undefined if there is none. */
export function valueAtPath(fields: { [name: string]: ValueObj }, path: FieldPath): ValueObj | undefined {
  const [first, ...rest] = path

  if (first === undefined || !Object.hasOwn(fields, first)) {
    return undefined
  }

  let current: ValueObj | undefined = fields[first]

  for (const segment of rest) {
    if (current?.mapValue !== undefined) {
      const children: { [name: string]: ValueObj } = current.mapValue.fields ?? {}
      current = Object.hasOwn(children, segment) ? children[segment] : undefined
    } else if (current?.arrayValue !== undefined) {
      current = (current.arrayValue.values ?? [])[Number(segment)]
    } else {
      return undefined
    }
  }

  return current
}

/** The length if the value is an array, otherwise null. */
export function arrayLength(value: ValueObj | undefined): number | null {
  return value?.arrayValue === undefined ? null : (value.arrayValue.values ?? []).length
}

/**
 * Whether the value the console wrote (the wire value that Listen sends back) equals the editor value. This is how we
 * see that an operation has finished. For maps and arrays it looks at every child that is not deleted (maps and arrays
 * inside an operation's value consist only of new rows; for a map or array that already had a value, the operations are
 * split per child).
 */
export function matchesValue(actual: ValueObj | undefined, expected: EditValue, databasePrefix: string): boolean {
  if (actual === undefined) {
    return false
  }

  switch (expected.kind) {
    case 'string':
      return actual.stringValue === expected.text
    case 'int64':
      return (
        actual.integerValue !== undefined &&
        /^-?\d+$/.test(expected.text.trim()) &&
        BigInt(actual.integerValue) === BigInt(expected.text.trim())
      )
    case 'double':
      // INFO: whether the console writes an integer-shaped double as `integerValue` was not measured. If the number is
      // equal, it is accepted.
      return (
        (actual.doubleValue !== undefined || actual.integerValue !== undefined) &&
        Number(actual.doubleValue ?? actual.integerValue) === Number(expected.text)
      )
    case 'boolean':
      return actual.booleanValue === expected.value
    case 'null':
      return 'nullValue' in actual
    case 'timestamp':
      return (
        actual.timestampValue !== undefined &&
        timestampMs(actual.timestampValue) === localTimestampMs(expected.date, expected.time)
      )
    case 'geopoint':
      return (
        actual.geoPointValue !== undefined &&
        (actual.geoPointValue.latitude ?? 0) === Number(expected.latitude) &&
        (actual.geoPointValue.longitude ?? 0) === Number(expected.longitude)
      )
    case 'reference':
      return actual.referenceValue === `${databasePrefix}/documents/${referenceSegments(expected.path).join('/')}`
    case 'bytes':
      return actual.bytesValue === expected.base64
    case 'map': {
      const fields: { [name: string]: ValueObj } = actual.mapValue?.fields ?? {}
      const live = expected.children.filter((child) => !child.deleted)

      return (
        actual.mapValue !== undefined &&
        Object.keys(fields).length === live.length &&
        live.every(
          (child) => Object.hasOwn(fields, child.name) && matchesValue(fields[child.name], child.value, databasePrefix),
        )
      )
    }
    case 'array': {
      const values = actual.arrayValue?.values ?? []
      const live = expected.children.filter((child) => !child.deleted)

      return (
        actual.arrayValue !== undefined &&
        values.length === live.length &&
        live.every((child, i) => matchesValue(values[i], child.value, databasePrefix))
      )
    }
  }
}

/**
 * The type text drawn by the console's field panel (in parentheses, like `(blob)`). Only bytes has a different name
 * (FieldKind in panelDoc.ts).
 */
export function consoleTypeLabel(kind: EditKind): string {
  return kind === 'bytes' ? 'blob' : kind
}
