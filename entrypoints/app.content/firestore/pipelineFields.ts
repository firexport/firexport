import type { BuilderSource, EditorDialect, ValueType } from './editorQuery'
import { MONGO_ID_FIELD, normalizeSourcePath } from './editorQuery'
import type { PipelineResult, PipelineRun } from './pipeline'
import { UNSENT_VALUE_KEY } from './pipelineCells'
import type { ValueObj } from './value'

// **The field options and type guesses** of the query editor builder, and the **collection paths** seen in the results
// (2026-09-25).
//
// The console does not give the list of fields of a collection: Enterprise has no schema, and the explorer next to the
// editor draws only collections and document IDs. What we have is **all the results of the last run**
// (`latestPipelineRun` in pipeline.ts; it is an intercepted `executePipeline` response, so the values are typed). So
// the options of a field select are only the fields of documents that have been received once, and a collection that
// was never run has none (the field input of that source is a text field; the builder does not ask for a run). The
// caller (the builder) collects them per source, because only the last run of each database is kept. The names of the
// result documents also become options of the source field (`collectionsOfRun`). What is collected here are the fields
// **of the source**; the fields each card receives (after a summary only the groupings and aliases, and so on) are
// worked out on top of that by pipelineShape.ts.
//
// **Whether a result belongs to the source in the current form** is decided by its `name`
// (`projects/{p}/databases/{db}/documents/{path}`). If fields from the results of another collection were suggested as
// if they were of this one, conditions would be built on fields that do not exist. Aggregation results have no `name`
// (measured 2026-09-24, the native-aggregate fixture), so they belong to no source: their columns are not fields but
// aliases of the summary.
//
// Mongo values have two special shapes (see the header comment of mongo.ts): `_id` of a document comes as the field
// `__id__`, and types that exist only in BSON come as **a map with a single reserved key** (`{"__oid__": …}`,
// `{"__int__": …}`). The former is renamed back to `_id`, and the latter is not expanded as a map (there is no field
// like `oid.__oid__`).
//
// Since 2026-12-14 an editor run may have been rebuilt from **the display cells** of the console (pipelineCells.ts,
// `isFromCells` of the run record). The values have the same shape, so they are read here as they are. There is one
// difference: the marker in place of a map or array the console did not send (`{"__unknown__": "…"}`) is not entered.
//
// Type guesses are used **only to prefill** the type field of a condition row (while the user has not yet chosen one in
// that row). If the type differs between results, no guess is made (null).

export type FieldInfo = { name: string; type: ValueType | null }

/**
 * The largest number of segments in a dotted path: `v`, `v.a`, `v.a.b`. It keeps one deep map from swelling the
 * options. Deeper fields are not in the list, but they can be written in Code (the builder only inserts the text it
 * made; it does not read the text of Code into the form).
 */
const MAX_FIELD_DEPTH = 3

/**
 * The name of the field in which `_id` of a document arrives in Mongo results (see the header comment of mongo.ts; the
 * console table draws this column as `__id`).
 */
const MONGO_WIRE_ID_FIELD = '__id__'

/**
 * The reserved keys of Mongo (the measured list in the header comment of mongo.ts). A map with **only one** of these
 * keys is one BSON value. There is no `__long__`: Int64 came as the `integerValue` of Firestore.
 */
const MONGO_RESERVED_KEYS = new Set([
  '__oid__',
  '__int__',
  '__decimal128__',
  '__binary__',
  '__regex__',
  '__request_timestamp__',
  '__min__',
  '__max__',
])

const DOCUMENTS_MARKER = '/documents/'

/**
 * The fields of the results of the last run that belong to `source`. In name order.
 *
 * - Native `collection`: the path of the parent collection of the result document equals `source.path`.
 *   `collection_group`: the last ID of the parent collection is the same. `database`: everything that is a document.
 * - Mongo: the collection of `…/documents/<collection>/<ID>` is the same (Mongo only has sources of a single
 *   collection).
 * - Top-level keys, and paths that join the keys inside maps with dots (up to `MAX_FIELD_DEPTH` segments). Arrays are
 *   not expanded.
 * - `type` is the type of the values seen. null if it differs between results or is a type the builder cannot use (map,
 *   array, reference and so on).
 *
 * Keys with a dot in the name and empty keys are left out: both `field("a.b")` and `"a.b"` in Mongo are read as **a
 * nested path**, so suggesting them as they are would silently build a condition on another field.
 */
export function fieldsOfRun(run: PipelineRun, source: BuilderSource, dialect: EditorDialect): FieldInfo[] {
  if (run.results === null) {
    return []
  }

  const isMongo = dialect === 'mongo'
  // INFO: a run that came from the display cells of the console (2026-12-14, `isFromCells` in pipeline.ts) has markers
  // in place of the maps and arrays the console did not send (`UNSENT_VALUE_KEY` in pipelineCells.ts). Their insides
  // are not fields. In a run of the old request, the same shape is the user's own map, so it is expanded as usual.
  const hasUnsentMarkers = run.isFromCells === true
  const types = new Map<string, ValueType | null>()

  for (const result of run.results) {
    if (!belongsTo(result.name, source, isMongo)) {
      continue
    }

    for (const [key, value] of Object.entries(result.fields)) {
      const name = isMongo && key === MONGO_WIRE_ID_FIELD ? MONGO_ID_FIELD : key

      if (isPlainKey(name)) {
        collect(types, name, value, 1, isMongo, hasUnsentMarkers)
      }
    }
  }

  const fields: FieldInfo[] = []

  for (const [name, type] of types) {
    fields.push({ name, type })
  }

  return fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/**
 * The fields of the results of the last run, split **by each source that run read** (the same as calling `fieldsOfRun`
 * for each source). It is used to learn fields even from runs made while the builder was closed
 * (`BuilderForm.refreshFields` in EditorBuilder.tsx; at that time the source in the form is unknown). It scans the
 * results once, splits them by source and then collects; it does not scan all the results again for each source (there
 * may be thousands of rows).
 *
 * - Native: the root collection (only when the document is in a root collection. The full path of a subcollection
 *   differs per parent document, so a single collection group run swelled the list by the number of result rows. That
 *   path is collected separately when it is the source in the form), the ID of the parent collection (collection
 *   group), and the whole database.
 * - Mongo: the collection (the segment after `documents/`).
 *
 * Results that are not documents (aggregation, which has no `name`) belong to no source. The sources are in the order
 * they first appear in the results.
 */
export function fieldsBySource(
  run: PipelineRun,
  dialect: EditorDialect,
): { source: BuilderSource; fields: FieldInfo[] }[] {
  if (run.results === null) {
    return []
  }

  const groups = new Map<string, { source: BuilderSource; results: PipelineResult[] }>()
  const add = (source: BuilderSource, result: PipelineResult) => {
    const key = `${source.kind}:${source.path}`
    const group = groups.get(key)

    if (group === undefined) {
      groups.set(key, { source, results: [result] })
    } else {
      group.results.push(result)
    }
  }

  for (const result of run.results) {
    const segments = documentSegments(result.name)
    const [first] = segments ?? []

    if (segments === null || first === undefined || first === '') {
      continue
    }

    if (dialect === 'mongo') {
      add({ kind: 'collection', path: first }, result)
      continue
    }

    if (segments.length === 2) {
      add({ kind: 'collection', path: first }, result)
    }

    const parentId = segments[segments.length - 2] ?? ''

    if (parentId !== '') {
      add({ kind: 'collection_group', path: parentId }, result)
    }

    add({ kind: 'database', path: '' }, result)
  }

  return [...groups.values()].map(({ source, results }) => ({
    source,
    fields: fieldsOfRun({ ...run, results }, source, dialect),
  }))
}

/**
 * The builder type of one Value JSON. null for types the builder cannot use as a condition value (map, array,
 * reference, bytes and geopoint, and regular expressions, Binary and so on in Mongo).
 *
 * For Mongo it also looks at maps with a single reserved key: `__oid__` is an ObjectId, `__int__` (Int32) and
 * `__decimal128__` are numbers. Only when the inner shape matches (the same rule as `specialValue` in mongo.ts). Native
 * has no such maps: the same shape there is an ordinary map.
 *
 * @internal Exported for tests only (at run time it is reached through `fieldsOfRun`).
 */
export function valueTypeOf(value: ValueObj, isMongo: boolean): ValueType | null {
  if (value.stringValue !== undefined) {
    return 'string'
  } else if (value.integerValue !== undefined || value.doubleValue !== undefined) {
    return 'number'
  } else if (value.booleanValue !== undefined) {
    return 'boolean'
  } else if (value.nullValue !== undefined) {
    return 'null'
  } else if (value.timestampValue !== undefined) {
    return 'timestamp'
  }

  const fields = value.mapValue?.fields

  if (!isMongo || fields === undefined) {
    return null
  }

  const key = reservedKey(fields)
  const inner = key === null ? undefined : fields[key]

  if (key === '__oid__' && inner?.stringValue !== undefined) {
    return 'object_id'
  } else if (key === '__int__' && inner?.integerValue !== undefined) {
    return 'number'
  } else if (key === '__decimal128__' && inner?.stringValue !== undefined) {
    return 'number'
  }

  return null
}

function collect(
  types: Map<string, ValueType | null>,
  path: string,
  value: ValueObj,
  depth: number,
  isMongo: boolean,
  hasUnsentMarkers: boolean,
): void {
  // INFO: the values of a result are exactly what came from the JSON (pipeline.ts only checks that `fields` is an
  // object). A value that is not an object is skipped so that it does not crash the builder while drawing. This is a
  // safeguard; it has never been observed in practice.
  if (value === null || typeof value !== 'object') {
    return
  }

  const type = valueTypeOf(value, isMongo)

  if (!types.has(path)) {
    types.set(path, type)
  } else if (types.get(path) !== type) {
    types.set(path, null)
  }

  if (depth >= MAX_FIELD_DEPTH) {
    return
  }

  const fields = value.mapValue?.fields

  if (fields === undefined || fields === null || typeof fields !== 'object') {
    return
  }

  if (isMongo && reservedKey(fields) !== null) {
    return
  }

  if (hasUnsentMarkers && isUnsentMarker(fields)) {
    return
  }

  for (const [key, child] of Object.entries(fields)) {
    if (isPlainKey(key)) {
      collect(types, `${path}.${key}`, child, depth + 1, isMongo, hasUnsentMarkers)
    }
  }
}

/**
 * Whether this is the marker in place of a map or array the console did not send: a map with only that key
 * (`UNSENT_VALUE_KEY` in pipelineCells.ts).
 */
function isUnsentMarker(fields: { [key: string]: ValueObj }): boolean {
  const keys = Object.keys(fields)

  return keys.length === 1 && keys[0] === UNSENT_VALUE_KEY
}

/** The key, if this is a map with a single reserved key. Otherwise null. */
function reservedKey(fields: { [key: string]: ValueObj }): string | null {
  const keys = Object.keys(fields)
  const [key] = keys

  return keys.length === 1 && key !== undefined && MONGO_RESERVED_KEYS.has(key) ? key : null
}

function isPlainKey(key: string): boolean {
  return key !== '' && !key.includes('.')
}

/**
 * The collections that hold the result documents of the last run (duplicates become one, in result order), added to the
 * options of the source field. Results without a `name` (aggregation) are skipped. There may be thousands of result
 * rows, so the caller calls this only once per run.
 *
 * - `paths`: root collections (the segment after `documents/`). Mongo has only single collections, so it is always
 *   this.
 * - `ids`: the parent collection IDs of Native subcollection documents (`fx_group` of `fx_parent/pa/fx_group/g1`),
 *   which are options for a collection group.
 *
 * The full path of a subcollection (`fx_parent/pa/fx_group`) is not included. In the results of a collection group or
 * whole database run the path differs per parent document, so including it swelled the source field by the number of
 * result rows (2026-09-25 review: 103 options for 100 results). Such a path becomes an option when it is opened in the
 * explorer, and while the list is unknown it can be typed into the source field.
 */
export function collectionsOfRun(run: PipelineRun, dialect: EditorDialect): { paths: string[]; ids: string[] } {
  if (run.results === null) {
    return { paths: [], ids: [] }
  }

  const paths = new Set<string>()
  const ids = new Set<string>()

  for (const result of run.results) {
    const segments = documentSegments(result.name)

    if (segments === null) {
      continue
    }

    paths.add(segments[0] ?? '')

    if (dialect !== 'mongo' && segments.length > 2) {
      ids.add(segments[segments.length - 2] ?? '')
    }
  }

  paths.delete('')
  ids.delete('')

  return { paths: [...paths], ids: [...ids] }
}

/**
 * The segments after `documents/` in the `name` of a result (`projects/{p}/databases/{db}/documents/{path}`),
 * alternating collection and ID. null if it is not a document name.
 */
function documentSegments(name: string | null): string[] | null {
  if (name === null) {
    return null
  }

  const at = name.indexOf(DOCUMENTS_MARKER)

  if (at < 0) {
    return null
  }

  // INFO: a document path alternates collection and ID. A document ID has no `/` (a Firestore rule). Mongo IDs came as
  // a single segment, like `__oid66f2…__` (measured 2026-09-24, the mongo-fx-bson fixture).
  const segments = name.slice(at + DOCUMENTS_MARKER.length).split('/')

  return segments.length < 2 ? null : segments
}

function belongsTo(name: string | null, source: BuilderSource, isMongo: boolean): boolean {
  const segments = documentSegments(name)

  if (segments === null) {
    return false
  }

  const path = normalizeSourcePath(source.path)

  if (isMongo) {
    return segments[0] === path
  }

  switch (source.kind) {
    case 'database':
      return true
    case 'collection':
      return segments.slice(0, -1).join('/') === path
    case 'collection_group':
      return segments[segments.length - 2] === path
  }
}
