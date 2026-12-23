import {
  SCRIPT_SCHEMA_INDEX_KEY,
  SCRIPT_SCHEMA_KEY_PREFIX,
  removeStoredScriptSchemas,
} from '../../../../utils/scriptStorage'
import type { ValueObj } from '../value'
import {
  DOCUMENT_FIELD_WALK_LIMIT,
  ID_SLOT,
  cleanTypeCodes,
  collectionIdOfShape,
  collectionShapeOf,
  fieldsOfDocument,
  isCollectionId,
  isSometimesMissing,
  locateDocument,
  mergeTypeCodes,
  parentFieldPath,
  typeCodesOf,
  withMissing,
} from './shape'
import type { SeenField } from './shape'

// The store for the database structure (2026-12-16, script stage 4). The script's Gemini field sends it with the
// question (prompt.ts).
//
// Each database has one `storage.local` key on this device (`scriptSchema:projects/{p}/databases/{db}`). It is never
// sent anywhere else. Collections are grouped by path shape (`users/{id}/orders`), and each field keeps its path, the
// types seen and the time it was last seen. **Values and document IDs are not kept.**
//
// - It is collected from responses the console has already received (collect.ts), from the script's responses, and from
//   scans (scan.ts). What is seen is added to the tab's memory at once and written after a short delay
//   (`FLUSH_DELAY_MS`). A write reads what is stored and **merges into it**, so nothing is lost when another tab
//   collects the same database. Merging twice gives the same answer (union, later time).
// - Rewriting: newly seen fields and types are added at once. A field that has not been seen for more than 30 days,
//   although documents of its collection have been seen again, is dropped (so that renamed fields do not linger).
//   Fields of a collection that has not been seen again stay as they are. Once the full list of top-level collections
//   has been received (`t`), top-level collections missing from that list are dropped with everything under them
//   (deleted collections).
// - Limits: 1,000 collection paths per database and 300 fields per collection. Above that, the ones not seen for the
//   longest time are dropped first. Size is bounded too (`DATABASE_BYTE_LIMIT`, `TOTAL_BYTE_BUDGET`), because
//   `storage.local` is limited to 10MB (there is no `unlimitedStorage`) and is shared with "Console usage" and the
//   export settings.
// - The dot (on the Scan button): it is on when a collection or collection group was first seen after the last Scan
//   (`schemaSignalOf`). Each collection carries the time it was first seen (`a`), so there is no separate table.
// - MongoDB-compatible databases are not collected (`forgetSchema`), because they have no scripts.
// - When a free user changes the active project, the background deletes the structure of every database
//   (utils/scriptStorage.ts). This tab listens for the notification and clears its memory too (`resetSchemaMemory`).
//
// Times are kept in minutes (`Date.now() / 60000`): the number is stored with every field, so it is kept short. Only
// the time of a Scan is in milliseconds (the `14:02` in the tooltip).

export const SCHEMA_KEY_PREFIX = SCRIPT_SCHEMA_KEY_PREFIX
/**
 * The stored databases: `{ [database]: [minute of the last write, size] }`. It exists so that deleting old databases
 * does not require reading all of `storage.local`.
 */
export const SCHEMA_INDEX_KEY = SCRIPT_SCHEMA_INDEX_KEY

export const SCHEMA_COLLECTION_LIMIT = 1_000
export const SCHEMA_FIELD_LIMIT = 300
export const SCHEMA_GROUP_LIMIT = 1_000
/**
 * A field that has not been seen for this long, although documents of its collection have been seen again, is dropped
 * (minutes).
 */
export const SCHEMA_FIELD_RETENTION_MINUTES = 30 * 24 * 60
/**
 * The size limit of one database (`JSON.stringify` length). Above it, the collections not seen for the longest time are
 * dropped first.
 */
export const DATABASE_BYTE_LIMIT = 768 * 1024
/** The size budget for all databases. Above it, the databases not written for the longest time are deleted first. */
export const TOTAL_BYTE_BUDGET = 2 * 1024 * 1024
/** The number of databases remembered. */
export const SCHEMA_DATABASE_LIMIT = 30
/** Writes once this much time has passed since the last addition. */
const FLUSH_DELAY_MS = 3_000
/**
 * The number of documents taken at a time, so that one large response does not create too much work (it is a sample).
 */
export const SCHEMA_DOCUMENT_SAMPLE = 300

/**
 * One field:
 * `[type characters (typeCodesOf in shape.ts), minute last seen, path shape of the collection the reference points to]`.
 * A `?` at the end of the type characters marks that a document without this field has been seen (`MISSING_CODE` in
 * shape.ts, 2026-12-18).
 */
export type StoredField = [types: string, seen: number, ref?: string]

export type StoredCollection = {
  /** The minute it was last seen, whether in a list or through a document. */
  s: number
  /** The minute it was first seen (for the dot). */
  a: number
  /**
   * The minute a document was last seen, the basis of the 30-day rule. Documents that arrived with only some of their
   * fields (a mask) do not count.
   */
  d?: number
  /** The minute it was read and had no documents. If a document has been seen since (`d` is later), it is not empty. */
  e?: number
  /**
   * The minute a light scan (or a Scan) read the sample and the list of subcollections (2026-12-18). If absent, the
   * light scan reads it. Documents seen in the console alone give a one-sided set of fields and say nothing about
   * subcollections.
   */
  k?: number
  /**
   * The minute a document with all its fields (no mask, not display cells) was last seen. A field first seen after that
   * was missing from the earlier documents (`?`).
   */
  w?: number
  /** Field path → field. */
  f?: { [path: string]: StoredField }
}

export type StoredSchema = {
  v: 1
  /** The minute of the last change. */
  u: number
  /** The minute the full list of top-level collections was received. */
  t?: number
  /** Path shape → collection. */
  c: { [shape: string]: StoredCollection }
  /** Collection group IDs whose parent is unknown (the console's `__kind__`) → the minute first seen. */
  g?: { [id: string]: number }
  /** The last Scan: when it ended (milliseconds) and the number of collections found. */
  scan?: { at: number; n: number }
}

/** What the UI looks at: the dot and the last Scan. */
export type SchemaSignal = { dot: boolean; scan: { at: number; n: number } | null }

const NO_SIGNAL: SchemaSignal = { dot: false, scan: null }

type Entry = { schema: StoredSchema; isLoaded: boolean; isDirty: boolean; signal: SchemaSignal | null }

const entries = new Map<string, Entry>()
/** Databases that are not collected because they are MongoDB-compatible (this tab). */
const ignored = new Set<string>()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | null = null
let writing: Promise<void> = Promise.resolve()
let isUnloadHooked = false
/**
 * The number of times the structure has been deleted (`resetSchemaMemory`). A scan that started before the deletion
 * does not record what it read (scan.ts).
 */
let epoch = 0

export function minuteOf(ms: number): number {
  return Math.floor(ms / 60_000)
}

function emptySchema(): StoredSchema {
  return { v: 1, u: 0, c: {} }
}

function entryOf(database: string): Entry | null {
  if (ignored.has(database)) {
    return null
  }

  let entry = entries.get(database)

  if (entry === undefined) {
    entry = { schema: emptySchema(), isLoaded: false, isDirty: false, signal: null }
    entries.set(database, entry)
  }

  return entry
}

export function subscribeSchema(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }
}

/**
 * Something changed: schedules a write. If a collection, a group or a scan changed (`structural`), the UI is notified
 * too.
 */
function touched(entry: Entry, now: number, structural: boolean): void {
  entry.schema.u = Math.max(entry.schema.u, now)
  entry.isDirty = true

  if (structural) {
    entry.signal = null
    notify()
  }

  scheduleFlush()
}

/**
 * Marks one collection as seen and creates it if missing (if a group with the same ID was seen earlier, that is when it
 * was first seen). Returns true if it was created.
 */
function seeCollection(schema: StoredSchema, shape: string, now: number): boolean {
  const known = schema.c[shape]

  if (known !== undefined) {
    known.s = Math.max(known.s, now)
    return false
  }

  const group = schema.g?.[collectionIdOfShape(shape)]

  schema.c[shape] = { s: now, a: group === undefined ? now : Math.min(group, now) }
  return true
}

/**
 * Marks the path shape and its ancestors (`users/{id}/orders` → `users`) as seen. Returns true if anything was created.
 */
function seeWithAncestors(schema: StoredSchema, shape: string, now: number): boolean {
  const segments = shape.split('/')
  let isNew = false

  for (let end = 1; end <= segments.length; end += 2) {
    isNew = seeCollection(schema, segments.slice(0, end).join('/'), now) || isNew
  }

  return isNew
}

export type SchemaDocument = { name: unknown; fields: unknown }

export type NoteDocumentsOptions = {
  /** Whether to look inside maps and arrays (default true). */
  nested?: boolean
  /**
   * Whether the documents arrived with only some of their fields (a mask). Their fields are added, but the basis of the
   * 30-day rule (`d`) does not move.
   */
  partial?: boolean
  /** Values to skip at the top level. */
  skip?: (value: ValueObj) => boolean
  now?: number
}

/**
 * Takes in documents (`{ name, fields }` as on the wire). Only the first `SCHEMA_DOCUMENT_SAMPLE` are looked at. Names
 * that do not have the shape of a document are skipped. It does not throw: the caller (the path that fills the cache)
 * must not stop.
 */
export function noteSchemaDocuments(documents: Iterable<SchemaDocument>, options: NoteDocumentsOptions = {}): void {
  try {
    const now = options.now ?? minuteOf(Date.now())
    const touchedEntries = new Map<Entry, boolean>()
    let count = 0

    for (const document of documents) {
      if (count >= SCHEMA_DOCUMENT_SAMPLE) {
        break
      }

      count += 1

      const located = locateDocument(document?.name)
      const shape = located === null ? null : collectionShapeOf(located.collectionPath)

      if (located === null || shape === null) {
        continue
      }

      const entry = entryOf(located.database)

      if (entry === null) {
        continue
      }

      const isNew = seeWithAncestors(entry.schema, shape, now)
      const collection = entry.schema.c[shape]

      if (collection === undefined) {
        continue
      }

      // Whether a document with all its fields was seen before this one. A field not known then was missing from those
      // documents.
      const hadDocuments = collection.w !== undefined

      if (!options.partial) {
        collection.d = Math.max(collection.d ?? 0, now)
      }

      const fields =
        document.fields !== null && typeof document.fields === 'object'
          ? fieldsOfDocument(document.fields as { [key: string]: ValueObj }, {
              nested: options.nested,
              skip: options.skip,
            })
          : []
      // A document that can tell which fields are missing: all its fields arrived (no mask, not display cells) and the
      // walk was not cut off by a limit.
      const isWhole =
        !options.partial &&
        options.nested !== false &&
        options.skip === undefined &&
        fields.length < DOCUMENT_FIELD_WALK_LIMIT

      addFields(collection, fields, now, isWhole ? { hadDocuments } : null)

      if (isWhole) {
        collection.w = Math.max(collection.w ?? 0, now)
      }
      touchedEntries.set(entry, (touchedEntries.get(entry) ?? false) || isNew)
    }

    for (const [entry, structural] of touchedEntries) {
      touched(entry, now, structural)
    }
  } catch (e) {
    console.log(e)
  }
}

/**
 * Adds the fields of one document. `whole` means the document came with all its fields. In that case `?` is put on
 * known fields that this document lacks (although it has the parent map), and on fields seen for the first time after
 * an earlier whole document. Fields of array elements are excluded (`parentFieldPath`).
 */
function addFields(
  collection: StoredCollection,
  fields: readonly SeenField[],
  now: number,
  whole: { hadDocuments: boolean } | null,
): void {
  if (fields.length === 0 && whole === null) {
    return
  }

  const known = collection.f ?? {}
  const codes = new Map<string, Set<string>>()
  const added = new Set<string>()

  if (whole !== null) {
    const present = new Set(fields.map((field) => field.path))
    const maps = new Set(fields.filter((field) => field.type === 'map').map((field) => field.path))

    for (const [path, stored] of Object.entries(known)) {
      if (present.has(path) || isSometimesMissing(stored[0])) {
        continue
      }

      const parent = parentFieldPath(path)

      if (parent === '' || (parent !== null && maps.has(parent))) {
        stored[0] = withMissing(stored[0])
      }
    }
  }

  for (const field of fields) {
    const stored = known[field.path]
    const code = typeCodesOf([field.type])

    if (stored === undefined) {
      known[field.path] = field.ref === undefined ? [code, now] : [code, now, field.ref]
      added.add(field.path)
    } else {
      stored[1] = Math.max(stored[1], now)

      if (field.ref !== undefined) {
        stored[2] = field.ref
      }
    }

    let set = codes.get(field.path)

    if (set === undefined) {
      set = new Set()
      codes.set(field.path, set)
    }

    set.add(code)
  }

  for (const [path, set] of codes) {
    const stored = known[path]

    if (stored !== undefined) {
      stored[0] = mergeTypeCodes(stored[0], Array.from(set).join(''))

      if (whole?.hadDocuments === true && added.has(path) && parentFieldPath(path) !== null) {
        stored[0] = withMissing(stored[0])
      }
    }
  }

  if (Object.keys(known).length > 0) {
    collection.f = known
  }
}

/**
 * Takes in a list of collection IDs. If `parentShape` is `''` they are top-level, otherwise they are under the
 * documents of that collection (`users` → `users/{id}/{ID}`). If the whole top level was received (`complete`), the
 * time is recorded, and top-level collections that were not in the list are dropped during cleanup (`normalize`).
 */
export function noteSchemaCollectionIds(
  database: string,
  parentShape: string,
  ids: readonly unknown[],
  { complete = false, now = minuteOf(Date.now()) }: { complete?: boolean; now?: number } = {},
): void {
  try {
    const entry = entryOf(database)

    if (entry === null || (parentShape !== '' && collectionShapeOf(parentShape) !== parentShape)) {
      return
    }

    let isNew = false

    for (const id of ids.slice(0, SCHEMA_COLLECTION_LIMIT)) {
      if (!isCollectionId(id)) {
        continue
      }

      const shape = parentShape === '' ? id : `${parentShape}/{id}/${id}`

      isNew = seeWithAncestors(entry.schema, shape, now) || isNew
    }

    if (complete && parentShape === '') {
      entry.schema.t = Math.max(entry.schema.t ?? 0, now)
    }

    touched(entry, now, isNew)
  } catch (e) {
    console.log(e)
  }
}

/**
 * A list of collection IDs under a document path (from a script's response or a scan). Turns the document path into the
 * shape of the parent collection and passes it to `noteSchemaCollectionIds`. `''` means the top level.
 */
export function noteSchemaChildren(
  database: string,
  documentPath: string,
  ids: readonly unknown[],
  options: { complete?: boolean; now?: number } = {},
): void {
  if (documentPath === '') {
    noteSchemaCollectionIds(database, '', ids, options)
    return
  }

  const segments = documentPath.split('/')
  const parent =
    segments.length % 2 === 0 && segments.at(-1) !== '' ? collectionShapeOf(segments.slice(0, -1).join('/')) : null

  if (parent !== null) {
    noteSchemaCollectionIds(database, parent, ids, { ...options, complete: false })
  }
}

/**
 * Collection group IDs returned by the console's `__kind__` query (every depth, parent unknown). IDs whose path is
 * already known are not recorded.
 */
export function noteSchemaGroups(database: string, ids: readonly unknown[], now = minuteOf(Date.now())): void {
  try {
    const entry = entryOf(database)

    if (entry === null) {
      return
    }

    const knownIds = new Set(Object.keys(entry.schema.c).map(collectionIdOfShape))
    const groups = entry.schema.g ?? {}
    let isNew = false

    for (const id of ids.slice(0, SCHEMA_GROUP_LIMIT)) {
      if (!isCollectionId(id) || knownIds.has(id) || groups[id] !== undefined) {
        continue
      }

      groups[id] = now
      isNew = true
    }

    if (isNew) {
      entry.schema.g = groups
      touched(entry, now, true)
    }
  } catch (e) {
    console.log(e)
  }
}

/**
 * Whether the collection was read and had no documents, with neither a document nor a field seen since. If the console
 * lists it and it still has no documents, it holds **IDs that have only subcollections and no document** (Firestore's
 * missing documents). Those do not appear in queries or `get()`, only in `listDocuments()`.
 */
export function hasNoDocuments(collection: StoredCollection): boolean {
  const { e, d, f } = collection

  return e !== undefined && (d === undefined || d < e) && Object.values(f ?? {}).every(([, seen]) => seen < e)
}

/** Whether any known collection is under that path shape. */
export function hasKnownChildren(schema: StoredSchema, shape: string): boolean {
  const prefix = `${shape}/${ID_SLOT}/`

  return Object.keys(schema.c).some((other) => other.startsWith(prefix))
}

/** A collection that was read and had no documents. The light scan does not read it again. */
export function noteSchemaEmpty(database: string, shape: string, now = minuteOf(Date.now())): void {
  const entry = entryOf(database)

  if (entry === null || collectionShapeOf(shape) !== shape) {
    return
  }

  const isNew = seeWithAncestors(entry.schema, shape, now)
  const collection = entry.schema.c[shape]

  if (collection !== undefined) {
    collection.e = Math.max(collection.e ?? 0, now)
  }

  touched(entry, now, isNew)
}

/** A light scan or a Scan read the sample and the subcollection list of that collection (`k`). */
export function noteSchemaSampled(database: string, shape: string, now = minuteOf(Date.now())): void {
  const entry = entryOf(database)

  if (entry === null || collectionShapeOf(shape) !== shape) {
    return
  }

  const isNew = seeWithAncestors(entry.schema, shape, now)
  const collection = entry.schema.c[shape]

  if (collection !== undefined) {
    collection.k = Math.max(collection.k ?? 0, now)
  }

  touched(entry, now, isNew)
}

/** A Scan ended (stopped ones included). This is the last line of the tooltip and the reference point for the dot. */
export function noteSchemaScan(database: string, scan: { at: number; n: number }): void {
  const entry = entryOf(database)

  if (entry === null) {
    return
  }

  if (entry.schema.scan === undefined || entry.schema.scan.at <= scan.at) {
    entry.schema.scan = { at: scan.at, n: scan.n }
  }

  touched(entry, minuteOf(scan.at), true)
}

/** Treats the database as one that is not collected (MongoDB-compatible). What was already collected is deleted too. */
export function forgetSchema(database: string): void {
  if (ignored.has(database)) {
    return
  }

  ignored.add(database)
  entries.delete(database)
  notify()

  writing = writing
    .then(async () => {
      const index = toIndex((await browser.storage.local.get(SCHEMA_INDEX_KEY))?.[SCHEMA_INDEX_KEY])

      delete index[database]
      await browser.storage.local.remove(SCHEMA_KEY_PREFIX + database)
      await browser.storage.local.set({ [SCHEMA_INDEX_KEY]: index })
    })
    .catch((e) => console.log(e))
}

/**
 * The active project changed and the stored structure was deleted (utils/scriptStorage.ts). Discards what this tab
 * collected and loaded, then deletes once more after this tab's writes finish (so that a write that crossed the
 * deletion does not bring the old structure back). A write in progress sees that its database was discarded and does
 * not write. It does not throw.
 */
export function resetSchemaMemory(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }

  epoch += 1
  entries.clear()
  notify()
  writing = writing.then(() => removeStoredScriptSchemas()).catch((e) => console.log(e))

  return writing
}

/**
 * The number of times the structure has been deleted. A scan takes it at the start and does not record what it read if
 * the number has changed.
 */
export function schemaEpoch(): number {
  return epoch
}

/** Whether this tab skips collecting that database (MongoDB-compatible). */
export function isSchemaIgnored(database: string): boolean {
  return ignored.has(database)
}

/**
 * The structure of that database: what is stored merged with what this tab collected, including changes not written
 * yet. An empty structure for a database that is not collected. It does not throw. The returned object must not be
 * modified (it is not a copy).
 */
export async function loadSchema(database: string): Promise<StoredSchema> {
  const entry = entryOf(database)

  if (entry === null) {
    return emptySchema()
  }

  if (!entry.isLoaded) {
    try {
      const stored = toSchema(
        (await browser.storage.local.get(SCHEMA_KEY_PREFIX + database))?.[SCHEMA_KEY_PREFIX + database],
      )

      // If it was deleted while being read (forgetSchema), it stays empty.
      if (entries.get(database) !== entry) {
        return emptySchema()
      }

      entry.schema = normalize(mergeSchemas(stored, entry.schema))
      entry.isLoaded = true
      entry.signal = null
      notify()
    } catch (e) {
      console.log(e)
    }
  } else if (entry.isDirty) {
    // The rules (deleted top-level collections, 30 days) are applied to unwritten changes as well, because the question
    // reads them right away.
    normalize(entry.schema)
    entry.signal = null
  }

  return entry.schema
}

/**
 * The dot and the last Scan. If nothing has been read from storage yet, it goes by what this tab collected; the UI
 * calls `loadSchema`.
 */
export function schemaSignalOf(database: string): SchemaSignal {
  const entry = entries.get(database)

  if (entry === undefined) {
    return NO_SIGNAL
  }

  if (entry.signal === null) {
    const { scan } = entry.schema

    if (scan === undefined) {
      entry.signal = NO_SIGNAL
    } else {
      const after = minuteOf(scan.at)
      const dot =
        Object.values(entry.schema.c).some((collection) => collection.a > after) ||
        Object.values(entry.schema.g ?? {}).some((first) => first > after)

      entry.signal = { dot, scan: { at: scan.at, n: scan.n } }
    }
  }

  return entry.signal
}

function scheduleFlush(): void {
  if (!isUnloadHooked && typeof window !== 'undefined') {
    isUnloadHooked = true
    // Just before the tab is left, writes what was collected (at the same moments as "Console usage").
    window.addEventListener('pagehide', () => void flushSchema())
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void flushSchema()
      }
    })
  }

  if (timer !== null) {
    clearTimeout(timer)
  }

  timer = setTimeout(() => {
    timer = null
    void flushSchema()
  }, FLUSH_DELAY_MS)
}

/** Writes the collected data right away, merged with what is stored. It does not throw. */
export function flushSchema(): Promise<void> {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }

  const dirty = Array.from(entries).filter(([, entry]) => entry.isDirty)

  if (dirty.length === 0) {
    return writing
  }

  for (const [, entry] of dirty) {
    entry.isDirty = false
  }

  writing = writing
    .then(async () => {
      const keys = dirty.map(([database]) => SCHEMA_KEY_PREFIX + database)
      const stored = await browser.storage.local.get([...keys, SCHEMA_INDEX_KEY])
      const index = toIndex(stored?.[SCHEMA_INDEX_KEY])
      const writes: { [key: string]: unknown } = {}

      for (const [database, entry] of dirty) {
        if (entries.get(database) !== entry) {
          continue
        }

        const merged = fitBytes(normalize(mergeSchemas(toSchema(stored?.[SCHEMA_KEY_PREFIX + database]), entry.schema)))
        const wasLoaded = entry.isLoaded

        entry.schema = merged
        entry.isLoaded = true
        entry.signal = null
        writes[SCHEMA_KEY_PREFIX + database] = merged
        index[database] = [merged.u, JSON.stringify(merged).length]

        if (!wasLoaded) {
          notify()
        }
      }

      const removed = evict(index, new Set(dirty.map(([database]) => database)))

      await browser.storage.local.set({ ...writes, [SCHEMA_INDEX_KEY]: index })

      if (removed.length > 0) {
        await browser.storage.local.remove(removed.map((database) => SCHEMA_KEY_PREFIX + database))
      }
    })
    .catch((e) => console.log(e))

  return writing
}

/**
 * When the count or size budget is exceeded, removes the databases not written for the longest time from the index (the
 * ones just written stay). Returns the removed databases.
 */
function evict(index: SchemaIndex, keep: ReadonlySet<string>): string[] {
  const removed: string[] = []
  const order = Object.entries(index).sort(([, a], [, b]) => a[0] - b[0])
  let total = order.reduce((sum, [, [, bytes]]) => sum + bytes, 0)
  let count = order.length

  for (const [database, [, bytes]] of order) {
    if (count <= SCHEMA_DATABASE_LIMIT && total <= TOTAL_BYTE_BUDGET) {
      break
    }

    if (keep.has(database)) {
      continue
    }

    delete index[database]
    removed.push(database)
    total -= bytes
    count -= 1
  }

  return removed
}

type SchemaIndex = { [database: string]: [updated: number, bytes: number] }

function toIndex(value: unknown): SchemaIndex {
  const out: SchemaIndex = {}

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return out
  }

  for (const [database, item] of Object.entries(value)) {
    if (Array.isArray(item) && typeof item[0] === 'number' && typeof item[1] === 'number') {
      out[database] = [item[0], item[1]]
    }
  }

  return out
}

/** Reads a stored value without trusting it. Anything of the wrong shape is discarded. */
export function toSchema(value: unknown): StoredSchema {
  const schema = emptySchema()

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return schema
  }

  const raw = value as { [key: string]: unknown }

  schema.u = finite(raw.u) ?? 0

  const top = finite(raw.t)

  if (top !== null) {
    schema.t = top
  }

  if (raw.c !== null && typeof raw.c === 'object' && !Array.isArray(raw.c)) {
    for (const [shape, item] of Object.entries(raw.c as { [key: string]: unknown })) {
      const collection = toCollection(item)

      if (collection !== null && collectionShapeOf(shape) === shape) {
        schema.c[shape] = collection
      }
    }
  }

  if (raw.g !== null && typeof raw.g === 'object' && !Array.isArray(raw.g)) {
    const groups: { [id: string]: number } = {}

    for (const [id, first] of Object.entries(raw.g as { [key: string]: unknown })) {
      const minute = finite(first)

      if (minute !== null && isCollectionId(id)) {
        groups[id] = minute
      }
    }

    schema.g = groups
  }

  const scan = raw.scan as { at?: unknown; n?: unknown } | null | undefined
  const at = finite(scan?.at)
  const n = finite(scan?.n)

  if (at !== null && n !== null) {
    schema.scan = { at, n }
  }

  return schema
}

function toCollection(value: unknown): StoredCollection | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }

  const raw = value as { [key: string]: unknown }
  const s = finite(raw.s)
  const a = finite(raw.a)

  if (s === null || a === null) {
    return null
  }

  const collection: StoredCollection = { s, a }
  const d = finite(raw.d)
  const e = finite(raw.e)

  const k = finite(raw.k)
  const w = finite(raw.w)

  if (d !== null) collection.d = d
  if (e !== null) collection.e = e
  if (k !== null) collection.k = k
  if (w !== null) collection.w = w

  if (raw.f !== null && typeof raw.f === 'object' && !Array.isArray(raw.f)) {
    const fields: { [path: string]: StoredField } = {}

    for (const [path, item] of Object.entries(raw.f as { [key: string]: unknown })) {
      if (!Array.isArray(item) || typeof item[0] !== 'string' || finite(item[1]) === null || path.includes('`')) {
        continue
      }

      const types = cleanTypeCodes(item[0] as string)

      if (types === '') {
        continue
      }

      fields[path] = typeof item[2] === 'string' ? [types, item[1] as number, item[2]] : [types, item[1] as number]
    }

    collection.f = fields
  }

  return collection
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function maxOf(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined ? b : b === undefined ? a : Math.max(a, b)
}

/**
 * Merges two schemas: the union of collections, fields and groups, the later time (the earlier one only for first-seen
 * times), and the union of types. Neither input is modified.
 */
export function mergeSchemas(base: StoredSchema, extra: StoredSchema): StoredSchema {
  const out: StoredSchema = { v: 1, u: Math.max(base.u, extra.u), c: {} }
  const top = maxOf(base.t, extra.t)

  if (top !== undefined) {
    out.t = top
  }

  for (const shape of new Set([...Object.keys(base.c), ...Object.keys(extra.c)])) {
    const a = base.c[shape]
    const b = extra.c[shape]

    out.c[shape] =
      a === undefined
        ? cloneCollection(b as StoredCollection)
        : b === undefined
          ? cloneCollection(a)
          : mergeCollections(a, b)
  }

  if (base.g !== undefined || extra.g !== undefined) {
    const groups: { [id: string]: number } = { ...base.g }

    for (const [id, first] of Object.entries(extra.g ?? {})) {
      groups[id] = groups[id] === undefined ? first : Math.min(groups[id] as number, first)
    }

    out.g = groups
  }

  const scan =
    base.scan === undefined
      ? extra.scan
      : extra.scan === undefined || base.scan.at >= extra.scan.at
        ? base.scan
        : extra.scan

  if (scan !== undefined) {
    out.scan = { at: scan.at, n: scan.n }
  }

  return out
}

function cloneCollection(collection: StoredCollection): StoredCollection {
  const out: StoredCollection = { ...collection }

  if (collection.f !== undefined) {
    out.f = {}

    for (const [path, field] of Object.entries(collection.f)) {
      out.f[path] = [...field] as StoredField
    }
  }

  return out
}

function mergeCollections(a: StoredCollection, b: StoredCollection): StoredCollection {
  const out: StoredCollection = { s: Math.max(a.s, b.s), a: Math.min(a.a, b.a) }
  const d = maxOf(a.d, b.d)
  const e = maxOf(a.e, b.e)
  const k = maxOf(a.k, b.k)
  const w = maxOf(a.w, b.w)

  if (d !== undefined) out.d = d
  if (e !== undefined) out.e = e
  if (k !== undefined) out.k = k
  if (w !== undefined) out.w = w

  if (a.f !== undefined || b.f !== undefined) {
    const fields: { [path: string]: StoredField } = {}

    for (const source of [a.f, b.f]) {
      for (const [path, field] of Object.entries(source ?? {})) {
        const known = fields[path]

        if (known === undefined) {
          fields[path] = [...field] as StoredField
        } else {
          const ref = field[1] >= known[1] ? (field[2] ?? known[2]) : (known[2] ?? field[2])
          const seen = Math.max(known[1], field[1])
          const types = mergeTypeCodes(known[0], field[0])

          fields[path] = ref === undefined ? [types, seen] : [types, seen, ref]
        }
      }
    }

    out.f = fields
  }

  return out
}

/** Applies the rewriting rules and the limits (see the header comment). Modifies its argument. */
export function normalize(schema: StoredSchema): StoredSchema {
  // Deleted top-level collections: those last seen before the full list (`t`), and everything under them.
  if (schema.t !== undefined) {
    const gone = new Set<string>()

    for (const [shape, collection] of Object.entries(schema.c)) {
      if (!shape.includes('/') && collection.s < schema.t) {
        gone.add(shape)
      }
    }

    if (gone.size > 0) {
      for (const shape of Object.keys(schema.c)) {
        if (gone.has(shape.split('/')[0] ?? '')) {
          delete schema.c[shape]
        }
      }
    }
  }

  for (const collection of Object.values(schema.c)) {
    if (collection.f === undefined) {
      continue
    }

    // Drops fields that have not been seen for more than 30 days although documents of the collection have been seen
    // again.
    if (collection.d !== undefined) {
      const cutoff = collection.d - SCHEMA_FIELD_RETENTION_MINUTES

      for (const [path, field] of Object.entries(collection.f)) {
        if (field[1] < cutoff) {
          delete collection.f[path]
        }
      }
    }

    const paths = Object.keys(collection.f)

    if (paths.length > SCHEMA_FIELD_LIMIT) {
      const fields = collection.f

      paths
        .sort((x, y) => (fields[y]?.[1] ?? 0) - (fields[x]?.[1] ?? 0) || (x < y ? -1 : 1))
        .slice(SCHEMA_FIELD_LIMIT)
        .forEach((path) => {
          delete fields[path]
        })
    }
  }

  const shapes = Object.keys(schema.c)

  if (shapes.length > SCHEMA_COLLECTION_LIMIT) {
    shapes
      .sort((x, y) => (schema.c[y]?.s ?? 0) - (schema.c[x]?.s ?? 0) || x.length - y.length)
      .slice(SCHEMA_COLLECTION_LIMIT)
      .forEach((shape) => {
        delete schema.c[shape]
      })
  }

  const groups = schema.g

  // Group IDs whose path has become known are kept too: they are the reference for when a collection with the same ID
  // was first seen (the dot). Only the limit applies, and the most recently seen ones stay.
  if (groups !== undefined && Object.keys(groups).length > SCHEMA_GROUP_LIMIT) {
    Object.keys(groups)
      .sort((x, y) => (groups[y] ?? 0) - (groups[x] ?? 0) || (x < y ? -1 : 1))
      .slice(SCHEMA_GROUP_LIMIT)
      .forEach((id) => {
        delete groups[id]
      })
  }

  return schema
}

/**
 * When the size limit is exceeded, drops the collections not seen for the longest time first. Modifies its argument.
 */
function fitBytes(schema: StoredSchema): StoredSchema {
  let size = JSON.stringify(schema).length

  if (size <= DATABASE_BYTE_LIMIT) {
    return schema
  }

  const order = Object.keys(schema.c).sort(
    (x, y) => (schema.c[x]?.s ?? 0) - (schema.c[y]?.s ?? 0) || y.length - x.length,
  )

  for (const shape of order) {
    if (size <= DATABASE_BYTE_LIMIT) {
      break
    }

    size -= JSON.stringify(schema.c[shape]).length + JSON.stringify(shape).length + 2
    delete schema.c[shape]
  }

  return schema
}

/** For tests: clears the memory (what is stored stays). */
export function resetSchemaStoreForTest(): void {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }

  entries.clear()
  ignored.clear()
  writing = Promise.resolve()
}
