// The user's return value → a value that can be passed by structured clone (`JsValue` in protocol.ts).
//
// - **Documents are converted from the values before the SDK decodes them (`_fieldsProto`)**: the SDK's `data()` rounds
//   integers beyond 2^53 and turns references to another database into references to this one. With a converter it is
//   `data()`.
// - The internals of the SDK do not go out: things like a query or a batch that was not called become a label
//   (`label`). It is the same text as in the logs (logText.ts).
// - It goes breadth first. Objects that point to each other (user ↔ team) multiply with every level that is expanded,
//   and this way it is the deep side that gets cut off.

import type { JsValue } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { READ_STAGES, wireTimestamp } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import { classNameOf } from './inspect'
import { firestoreLabel, isErrorLike } from './logText'
import { FS } from './sdk'
import { cleanStackText } from './stack'

declare const require: (name: string) => any

const { Buffer } = require('buffer')
const { Serializer } = require('FS_DIR/serializer.js')
const { ResourcePath } = require('FS_DIR/path.js')
const { defaultConverter } = require('FS_DIR/types.js')

const MAX_DEPTH = 40
/** The limit on how many items are taken from an iterator: there are endless generators too. */
const MAX_ITERATED = 10_000
/**
 * The limit on how much of the objects that already went out is expanded again (in number of fields). Joined rows often
 * point to the same customer, so this is generous, and what is reached by crossing once more from there gets less.
 */
const SHARED_LIMIT = 5_000_000
const NESTED_SHARED_LIMIT = 300_000
/**
 * When more than half of an array longer than this is empty, only the filled slots are included: `rows[userId] = …` can
 * have a length of hundreds of millions.
 */
const SPARSE_LENGTH = 1_000

// ── The database of the run ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * The client of this run: the one that env.ts creates first. The `database` of references and documents is included
 * only when it differs from this one.
 */
let runClient: any = null
const { validateAndApplySettings } = FS.Firestore.prototype

FS.Firestore.prototype.validateAndApplySettings = function (...args: unknown[]) {
  runClient ??= this

  return validateAndApplySettings.apply(this, args)
}

function databaseOf(client: any): string | null {
  try {
    return client.formattedName
  } catch {
    return null
  }
}

function foreignDatabase(database: string | null): { database?: string } {
  return database === null || runClient === null || database === databaseOf(runClient) ? {} : { database }
}

// ── Promises inside the return value and pipelines that were not called ──────────────────────────────────────────────

/**
 * The user's return value → the value to pass. Promises inside it (`return { users: db.collection('users').get() }`)
 * are awaited, and a rejection is an error of the run. When a pipeline that only reads is returned without being
 * called, it is called and its result is included: the console's query editor runs that shape.
 */
export async function encodeResult(value: unknown): Promise<JsValue> {
  const result = isReadPipeline(value) ? await (value as any).execute() : value

  return encode(result, await settledInside(result))
}

/** The values of the Promises inside arrays, objects, Maps and Sets. */
async function settledInside(value: unknown): Promise<Map<unknown, unknown>> {
  const settled = new Map<unknown, unknown>()
  const seen = new Set<object>()
  let found = promisesIn([value], seen)

  while (found.length > 0) {
    const values = await Promise.all(found)

    for (const [index, promise] of found.entries()) {
      settled.set(promise, values[index])
    }

    found = promisesIn(values, seen)
  }

  return settled
}

function promisesIn(values: unknown[], seen: Set<object>): Promise<unknown>[] {
  const found: Promise<unknown>[] = []
  const left = [values]

  for (let items = left.pop(); items !== undefined; items = left.pop()) {
    for (const item of items) {
      if (typeof item !== 'object' || item === null || seen.has(item)) {
        continue
      }

      if (item instanceof Promise) {
        seen.add(item)
        found.push(item)
      } else if (Array.isArray(item)) {
        seen.add(item)
        left.push(isSparse(item) ? Object.values(item) : item)
      } else if (item instanceof Map || item instanceof Set) {
        seen.add(item)
        left.push([...item.values()])
      } else if (isIterator(item)) {
        seen.add(item)
        left.push(itemsOf(item))
      } else if (isPlain(item)) {
        seen.add(item)
        left.push(Object.values(item))
      }
    }
  }

  return found
}

/**
 * Is it a pipeline that was not called and whose stages all only read (including the pipelines inside it)? Not if there
 * is an unknown stage, so that code that merely returned it does not write.
 */
function isReadPipeline(value: unknown): boolean {
  const { Pipeline } = FS.Pipelines ?? {}

  // INFO: one without `db` is a fragment to put inside another pipeline (`subcollection(…)`) and cannot be called
  // alone.
  if (!Pipeline || !(value instanceof Pipeline) || (value as any).db === undefined) {
    return false
  }

  let wire: unknown

  try {
    wire = (value as any)._toProto()
  } catch {
    // A pipeline that holds an invalid value: calling it gives the user the same error.
    return true
  }

  const left: unknown[] = [wire]

  while (left.length > 0) {
    const item = left.pop()

    if (typeof item !== 'object' || item === null || ArrayBuffer.isView(item)) {
      continue
    }

    const { stages } = item as { stages?: unknown }

    if (Array.isArray(stages) && stages.some((stage) => !READ_STAGES.has(stage?.name))) {
      return false
    }

    for (const child of Object.values(item)) {
      left.push(child)
    }
  }

  return true
}

// ── Values ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One value not expanded yet, and the place it will go to. */
type Slot = {
  value: object
  target: any
  key: string | number
  parent: Slot | null
  depth: number
  /** How many times the way to this place crossed into an object that had already gone out. */
  links: number
}

function encode(value: unknown, settled: Map<unknown, unknown>): JsValue {
  const root: { value: JsValue } = { value: null }
  const slots: Slot[] = []
  /** Where an object was first placed: meeting it again means expanding the same data again. */
  const firstSlots = new Map<object, Slot>()
  let shared = 0
  let nestedShared = 0

  const put = (target: any, key: string | number, item: unknown, parent: Slot | null) => {
    const actual = settled.has(item) ? settled.get(item) : item
    const leaf = leafOf(actual)

    setOwn(target, key, leaf ?? null)

    if (leaf === undefined) {
      slots.push({
        value: actual as object,
        target,
        key,
        parent,
        depth: parent === null ? 0 : parent.depth + 1,
        links: parent === null ? 0 : parent.links,
      })
    }
  }

  /** Is this object shared too much to be expanded again? */
  const isOverShared = (slot: Slot): boolean => {
    const first = firstSlots.get(slot.value)

    if (first === undefined) {
      firstSlots.set(slot.value, slot)
      return false
    }

    // The own fields of an object that is expanded again are not a crossing: they are the same place under the same
    // parent.
    if (first.parent?.value !== slot.parent?.value || first.key !== slot.key) {
      slot.links += 1
    }

    if (slot.links > 2) {
      nestedShared += weightOf(slot.value)
      return nestedShared > NESTED_SHARED_LIMIT
    }

    shared += weightOf(slot.value)

    return shared > SHARED_LIMIT
  }

  const list = (items: unknown[], slot: Slot): JsValue[] => {
    const out: JsValue[] = new Array(items.length)

    // An empty slot is a value too (`undefined`): if holes were left in the cloned array, the screen could not draw it.
    for (let index = 0; index < items.length; index += 1) {
      put(out, index, items[index], slot)
    }

    return out
  }

  const fields = (entries: Iterable<[string, unknown]>, slot: Slot): { [key: string]: JsValue } => {
    const out: { [key: string]: JsValue } = {}

    for (const [key, item] of entries) {
      put(out, key, item, slot)
    }

    return out
  }

  const map = (entries: Iterable<[unknown, unknown]>, slot: Slot): JsValue => {
    const out: [string, JsValue][] = []

    for (const [key, item] of entries) {
      const entry: [string, JsValue] = [keyText(key), null]

      out.push(entry)
      put(entry, 1, item, slot)
    }

    return { $fx: 'map', entries: out }
  }

  const document = (snapshot: any, data: JsValue): JsValue => ({
    $fx: 'document',
    id: snapshot.ref.id,
    path: snapshot.ref.path,
    exists: data !== null,
    data,
    createTime: wireTimeOf(snapshot.createTime),
    updateTime: wireTimeOf(snapshot.updateTime),
    ...foreignDatabase(databaseOf(snapshot.ref.firestore)),
  })

  const open = (slot: Slot): JsValue => {
    for (let above = slot.parent; above !== null; above = above.parent) {
      if (above.value === slot.value) {
        return { $fx: 'circular' }
      }
    }

    if (slot.depth > MAX_DEPTH || isOverShared(slot)) {
      return { $fx: 'truncated' }
    }

    const v = slot.value as any

    if (Array.isArray(v)) {
      return isSparse(v) ? map(Object.entries(v), slot) : list(v, slot)
    }

    if (v instanceof Map) {
      return map(v, slot)
    }

    if (v instanceof Set) {
      return list([...v], slot)
    }

    if (v instanceof FS.DocumentSnapshot) {
      if (!v.exists) {
        return document(v, null)
      }

      if (!hasConverter(v)) {
        return document(v, wireFields(v._fieldsProto))
      }

      const out = document(v, {})
      put(out, 'data', v.data(), slot)

      return out
    }

    if (v instanceof FS.QuerySnapshot || classNameOf(v) === 'VectorQuerySnapshot') {
      return { $fx: 'querySnapshot', size: v.size, docs: list(v.docs, slot) }
    }

    if (v instanceof FS.DocumentChange) {
      const { type, doc, oldIndex, newIndex } = v

      return fields(Object.entries({ type, doc, oldIndex, newIndex }), slot)
    }

    if (v instanceof FS.WriteResult) {
      return { $fx: 'writeResult', writeTime: leafOf(v.writeTime) ?? null }
    }

    if (classNameOf(v) === 'AggregateQuerySnapshot') {
      const out: JsValue = { $fx: 'aggregate', data: null }
      put(out, 'data', v.data(), slot)

      return out
    }

    const { PipelineSnapshot, PipelineResult } = FS.Pipelines ?? {}

    if (PipelineSnapshot && v instanceof PipelineSnapshot) {
      const results = list(v.results, slot)
      const stats = explainText(v.explainStats)

      if (stats === null) {
        return { $fx: 'pipelineSnapshot', results }
      }

      // If only the plan was asked for (`mode: 'explain'`), there is no result and only the text is shown. Otherwise it
      // is split into lines so that it is readable in JSON too.
      return results.length === 0 ? stats : { explainStats: stats.trimEnd().split('\n'), results }
    }

    if (PipelineResult && v instanceof PipelineResult) {
      return v.ref === undefined ? wireFields(v._fieldsProto) : document(v, wireFields(v._fieldsProto))
    }

    if (isIterator(v)) {
      return list(itemsOf(v), slot)
    }

    if (typeof v.toJSON === 'function') {
      const json = v.toJSON()

      if (json !== v) {
        const inner: Slot = { ...slot, value: json, parent: slot, depth: slot.depth + 1 }

        return leafOf(json) ?? open(inner)
      }
    }

    if (isPlain(v)) {
      return plainValue(fields(isSpreadSnapshot(v) ? spreadEntries(v) : Object.entries(v), slot))
    }

    return { $fx: 'object', className: classNameOf(v) ?? 'Object', value: fields(Object.entries(v), slot) }
  }

  put(root, 'value', value, null)

  // INFO: this also covers what is appended while it runs (an array iterator looks at the length each time).
  for (const slot of slots) {
    setOwn(slot.target, slot.key, open(slot))
  }

  return root.value
}

/** A value whose inside is not expanded. undefined if it is to be expanded. */
function leafOf(value: unknown): JsValue | undefined {
  switch (typeof value) {
    case 'undefined':
      return { $fx: 'undefined' }
    case 'string':
      // A returned stack (`{ error: e.message, stack: e.stack }`) is mapped to the lines of the editor too, as in the
      // logs.
      return value.includes('\n    at ') ? cleanStackText(value) : value
    case 'number':
    case 'boolean':
      return value
    case 'bigint':
      return { $fx: 'bigint', value: value.toString() }
    case 'function':
      return { $fx: 'function', name: typeof value.name === 'string' ? value.name : '' }
    case 'symbol':
      return { $fx: 'symbol', description: value.description ?? '' }
  }

  if (value === null) {
    return null
  }

  if (value instanceof Encoded) {
    return value.value
  }

  // Filters out the common ones first: millions of values pass through here.
  if (isPlain(value as object) || Array.isArray(value)) {
    return undefined
  }

  return firestoreLeafOf(value) ?? builtInLeafOf(value)
}

function firestoreLeafOf(value: unknown): JsValue | undefined {
  const v = value as any

  if (v instanceof FS.Timestamp) {
    return timestampOf(v)
  }

  if (v instanceof FS.GeoPoint) {
    return { $fx: 'geoPoint', latitude: v.latitude, longitude: v.longitude }
  }

  if (v instanceof FS.DocumentReference) {
    return { $fx: 'documentReference', path: v.path, ...foreignDatabase(databaseOf(v.firestore)) }
  }

  if (v instanceof FS.CollectionReference) {
    return { $fx: 'collectionReference', path: v.path, ...foreignDatabase(databaseOf(v.firestore)) }
  }

  if (v instanceof FS.VectorValue) {
    return { $fx: 'vector', values: v.toArray() }
  }

  // MinKey, BsonObjectId … become the map that Firestore stores (`{ __oid__: … }`).
  if (BSON_TYPES.some((type) => type && v instanceof type)) {
    return wireValue(v._toProto(runClient._serializer))
  }

  const name = classNameOf(v)

  if (name === 'ExplainStats') {
    return explainText(v) ?? { $fx: 'label', text: name }
  }

  if (v instanceof ResourcePath) {
    return v.relativeName
  }

  // The ones below are data, and `open` expands them. The rest get the same label as in the logs.
  if (v instanceof FS.DocumentSnapshot || v instanceof FS.QuerySnapshot || v instanceof FS.WriteResult) {
    return undefined
  }

  const { PipelineSnapshot } = FS.Pipelines ?? {}

  if (PipelineSnapshot && v instanceof PipelineSnapshot) {
    return undefined
  }

  const label = firestoreLabel(v)

  return label === null ? undefined : { $fx: 'label', text: label }
}

function builtInLeafOf(value: unknown): JsValue | undefined {
  const v = value as any

  if (v instanceof Date) {
    return { $fx: 'date', iso: Number.isNaN(v.getTime()) ? null : v.toISOString() }
  }

  if (isErrorLike(v)) {
    return { $fx: 'error', name: String(v.name), message: String(v.message) }
  }

  if (
    v instanceof Number ||
    v instanceof String ||
    v instanceof Boolean ||
    v instanceof BigInt ||
    v instanceof Symbol
  ) {
    return leafOf(v.valueOf())
  }

  if (v instanceof ArrayBuffer) {
    return { $fx: 'bytes', base64: Buffer.from(v).toString('base64') }
  }

  if (ArrayBuffer.isView(v)) {
    return v instanceof Uint8Array || v instanceof DataView
      ? { $fx: 'bytes', base64: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') }
      : Array.from(v as unknown as ArrayLike<number | bigint>, (item) => leafOf(item) as JsValue)
  }

  if (v instanceof RegExp || v instanceof URL || v instanceof URLSearchParams) {
    return { $fx: 'label', text: String(v) }
  }

  if (typeof v.pipe === 'function' && typeof v.on === 'function') {
    return { $fx: 'label', text: 'Stream' }
  }

  // Things whose inside cannot be seen (Promise, WeakMap, AsyncGenerator, Headers …). A class instance that has fields
  // is `Object`.
  const tag = Object.prototype.toString.call(v).slice(8, -1)

  if (tag === 'AsyncGenerator' || (!OPENED_TAGS.test(tag) && Object.keys(v).length === 0)) {
    return typeof v.toJSON === 'function' ? undefined : { $fx: 'label', text: tag }
  }

  return undefined
}

const OPENED_TAGS = /^(?:Object|Array|Map|Set|Arguments|Generator|.*Iterator.*)$/

const BSON_TYPES = [
  FS.MinKey,
  FS.MaxKey,
  FS.RegexValue,
  FS.BsonObjectId,
  FS.BsonTimestamp,
  FS.Bytes,
  FS.Decimal128Value,
  FS.Int32Value,
]

/** Is it a snapshot spread into document data (`{ id: d.id, ...d }`, with `.data()` left out)? */
function isSpreadSnapshot(value: any): boolean {
  return (
    value._serializer instanceof Serializer && typeof value._fieldsProto === 'object' && value._fieldsProto !== null
  )
}

/** Its keys: the fields are turned into something readable as values, and what is not data is dropped. */
function spreadEntries(value: object): [string, unknown][] {
  return Object.entries(value)
    .filter(([key]) => key !== '_serializer')
    .map(([key, item]) => (key === '_fieldsProto' ? [key, new Encoded(wireFields(item))] : [key, item]))
}

// ── The values before the SDK decodes them ───────────────────────────────────────────────────────────────────────────

function wireFields(proto: any): JsValue {
  const out: { [key: string]: JsValue } = {}

  for (const [key, item] of Object.entries(proto ?? {})) {
    setOwn(out, key, wireValue(item))
  }

  return plainValue(out)
}

/** One Firestore Value (the gRPC shape). */
function wireValue(proto: any): JsValue {
  const kind: string = proto?.valueType ?? Object.keys(proto ?? {})[0] ?? ''
  const value = proto?.[kind]

  switch (kind) {
    case 'nullValue':
      return null
    case 'stringValue':
    case 'booleanValue':
      return value
    case 'integerValue':
      return Number.isSafeInteger(Number(value)) ? Number(value) : { $fx: 'bigint', value: String(value) }
    case 'doubleValue':
      return Number(value)
    case 'timestampValue':
      return timestampOf(FS.Timestamp.fromProto(value))
    case 'geoPointValue':
      return { $fx: 'geoPoint', latitude: Number(value.latitude ?? 0), longitude: Number(value.longitude ?? 0) }
    case 'bytesValue':
      return { $fx: 'bytes', base64: typeof value === 'string' ? value : Buffer.from(value).toString('base64') }
    case 'referenceValue': {
      const [, database, path] = /^(projects\/[^/]+\/databases\/[^/]+)\/documents\/(.+)$/s.exec(value) ?? []

      return database === undefined || path === undefined
        ? value
        : { $fx: 'documentReference', path, ...foreignDatabase(database) }
    }
    case 'arrayValue':
      return (value.values ?? []).map(wireValue)
    case 'mapValue': {
      const fields = value.fields ?? {}

      if (fields.__type__?.stringValue === '__vector__') {
        const values: any[] = fields.value?.arrayValue?.values ?? []

        return { $fx: 'vector', values: values.map((item) => Number(item.doubleValue ?? item.integerValue)) }
      }

      return wireFields(fields)
    }
    default:
      return { $fx: 'label', text: kind }
  }
}

// ── Pieces ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A value that was already converted: `put` does not expand it again. */
class Encoded {
  constructor(readonly value: JsValue) {}
}

/** Does it hand out items one by one (a generator, `map.values()` …)? */
function isIterator(value: any): value is Iterable<unknown> & object {
  return typeof value.next === 'function' && typeof value[Symbol.iterator] === 'function'
}

/** The items taken out: an iterator is empty after one pass, so they are kept here. */
const iterated = new WeakMap<object, unknown[]>()

/**
 * Takes out every item. One that may never end is read up to `MAX_ITERATED`, and if more is left, a marker is put at
 * the end.
 */
function itemsOf(iterator: Iterable<unknown> & object): unknown[] {
  const known = iterated.get(iterator)

  if (known !== undefined) {
    return known
  }

  const limit = /^(?:Map|Set|Array) Iterator$/.test((iterator as any)[Symbol.toStringTag]) ? Infinity : MAX_ITERATED
  const items: unknown[] = []

  iterated.set(iterator, items)

  for (const item of iterator) {
    if (items.length === limit) {
      items.push(new Encoded({ $fx: 'truncated' }))
      break
    }

    items.push(item)
  }

  return items
}

function isPlain(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

/** Wraps the object so that a `$fx` key in a user's object is not read as our marker (`object` in protocol.ts). */
function plainValue(value: { [key: string]: JsValue }): JsValue {
  return Object.hasOwn(value, '$fx') ? { $fx: 'object', className: 'Object', value } : value
}

/** Keeps a key named `__proto__` as an own field too. */
function setOwn(target: any, key: string | number, value: JsValue) {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true })
  } else {
    target[key] = value
  }
}

function isSparse(value: unknown[]): boolean {
  return value.length > SPARSE_LENGTH && Object.keys(value).length < value.length / 2
}

/** The cost of expanding one object: its number of fields and characters. */
function weightOf(value: object): number {
  if (value instanceof FS.DocumentSnapshot) {
    return Object.keys((value as any)._fieldsProto ?? {}).length + 1
  }

  const items = value instanceof Map || value instanceof Set ? [...value.values()] : Object.values(value)

  return items.reduce((sum: number, item) => sum + 1 + (typeof item === 'string' ? item.length / 100 : 0), 1)
}

function hasConverter(snapshot: any): boolean {
  return snapshot.ref._converter !== defaultConverter()
}

function timestampOf(value: { seconds: number; nanoseconds: number }): JsValue {
  const { seconds, nanoseconds } = value

  return { $fx: 'timestamp', seconds, nanoseconds, iso: wireTimestamp(seconds, nanoseconds) }
}

/** A document's time (Timestamp) → its wire text. null if there is none (a document that does not exist). */
function wireTimeOf(value: unknown): string | null {
  return value instanceof FS.Timestamp ? wireTimestamp((value as any).seconds, (value as any).nanoseconds) : null
}

/** The text of `ExplainStats`. null if there is none or it is not text. */
function explainText(stats: any): string | null {
  try {
    return typeof stats?.text === 'string' ? stats.text : null
  } catch {
    return null
  }
}

/** The key of a Map → the text to show on the screen (`map` in protocol.ts). */
function keyText(key: unknown): string {
  if (typeof key === 'string') {
    return key
  }

  const leaf = leafOf(key)

  if (typeof leaf !== 'object' || leaf === null) {
    return leaf === undefined ? objectKeyText(key as object) : String(leaf)
  }

  switch ((leaf as { $fx?: string }).$fx) {
    case 'timestamp':
    case 'date':
      return String((leaf as { iso: string | null }).iso)
    case 'documentReference':
    case 'collectionReference':
      return (leaf as { path: string }).path
    case 'bigint':
      return (leaf as { value: string }).value
    case 'label':
      return (leaf as { text: string }).text
    case 'geoPoint':
      return firestoreLabel(key as object) ?? ''
    case 'function':
      return `[Function ${(leaf as { name: string }).name}]`
    default:
      return String(key)
  }
}

function objectKeyText(key: object): string {
  if (key instanceof FS.DocumentSnapshot) {
    return (key as any).ref.path
  }

  try {
    return JSON.stringify(key) ?? String(key)
  } catch {
    return `[${classNameOf(key) ?? 'Object'}]`
  }
}
