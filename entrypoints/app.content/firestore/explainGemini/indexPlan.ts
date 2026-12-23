import type { FirestoreNewIndex, FirestoreNewIndexField } from '../../../../utils/googleApi'
import { flattenPlan } from '../pipelineExplain'
import type { PipelineExplain } from '../pipelineExplain'

// Turns the index JSON attached to the answer of the query explain Gemini into the one index to create (2026-12-20).
// Gemini writes only the collection, fields and directions
// (`{"indexes":[{"collectionGroup":…,"fields":[{"fieldPath":…,"order":…}]}]}`, the shape line of question.ts).
// Firexport does not fix the answer; it shows only the first proposal that passes the check as an index row. If none
// passes, there is no index row (only Follow up).
//
// The check:
// - The JSON can be read and has the right shape: 1 to 100 fields, each with either `order` (ASCENDING, DESCENDING) or,
//   on Native, `arrayConfig: CONTAINS`, and no field twice. MongoDB compatibility has no `arrayConfig` (multikey
//   handles arrays).
// - `collectionGroup` is the same as the source collection of the execution tree (`sourceOfTree`).
// - Every field appears in the query (editor text, script code) or in the text of the execution tree.
// - Two or more array fields (`arrayConfig`) are rejected. Structure lines are not used to detect arrays: the structure
//   is not collected for MongoDB compatibility (schema/collect.ts).
//
// The rest is set by Firexport (`newIndexOf`). queryScope on Native is COLLECTION_GROUP if the source of the tree is a
// collection group (`**/`), otherwise COLLECTION. MongoDB compatibility gets COLLECTION_GROUP with multikey and
// MONGODB_COMPATIBLE_API, the same as what the console creates. density is always DENSE. unique is not proposed.
//
// "Used the new index" is decided by whether the ID at the end of the index line of a scan node, in the tree of the run
// that was run again, is the ID of the created index (`indexIdsOfTree`). That line had the shape
// `index: /fx_basic (active ASC, qty DESC)@[id = CICAgJiUpoMK]` (measured 2026-12-19).

export type IndexPlan = Readonly<{
  collectionGroup: string
  fields: readonly FirestoreNewIndexField[]
  queryScope: FirestoreNewIndex['queryScope']
  isMongo: boolean
}>

export type IndexPlanContext = {
  /** The query explain of that run: the source and text of the execution tree. */
  explain: PipelineExplain
  /** The editor text or the script code. */
  query: string
  isMongo: boolean
}

/** The source collection of the tree, with whether it is a collection group (`**\/…`). */
export type TreeSource = Readonly<{ collectionGroup: string; isGroup: boolean }>

const INDEX_FIELDS_LIMIT = 100
const PATH_CHAR_LIMIT = 1_500

/** Index JSON of the answer → the index to create. null if it fails the check. */
export function readIndexPlan(json: string | null, context: IndexPlanContext): IndexPlan | null {
  if (json === null) {
    return null
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }

  const indexes = (parsed as { indexes?: unknown } | null)?.indexes
  const source = sourceOfTree(context.explain)

  if (!Array.isArray(indexes) || source === null) {
    return null
  }

  for (const index of indexes) {
    const plan = planOf(index, source, context)

    if (plan !== null) {
      return plan
    }
  }

  return null
}

/** The index to send to the Admin API: adds the fields set by Firexport (see the header comment). */
export function newIndexOf(plan: IndexPlan): FirestoreNewIndex {
  return {
    queryScope: plan.queryScope,
    fields: plan.fields.map((field) => ({ ...field })),
    density: 'DENSE',
    ...(plan.isMongo ? { apiScope: 'MONGODB_COMPATIBLE_API' as const, multikey: true as const } : {}),
  }
}

/** Whether it is the same index: collection group, scope, fields and their order. */
export function isSamePlan(a: IndexPlan, b: IndexPlan): boolean {
  return (
    a.collectionGroup === b.collectionGroup &&
    a.queryScope === b.queryScope &&
    a.isMongo === b.isMongo &&
    a.fields.length === b.fields.length &&
    a.fields.every((field, at) => JSON.stringify(field) === JSON.stringify(b.fields[at]))
  )
}

/**
 * The collection the execution tree read: the path of the first `source:` (TableScan) or `index:` (index scan).
 * `/orders` is a collection, `**\/orders` a collection group (always this shape on MongoDB compatibility), and
 * `PartitionedSource[kind=orders, …, partition=null]` a collection group (aggregation, from a measured fixture). null
 * if it cannot be read.
 */
export function sourceOfTree(explain: PipelineExplain): TreeSource | null {
  if (explain.root === null) {
    return null
  }

  for (const { node } of flattenPlan(explain.root)) {
    for (const { key, value } of node.attributes) {
      const source = key === 'source' ? sourceOfValue(value) : key === 'index' ? sourceOfIndexLine(value) : null

      if (source !== null) {
        return source
      }
    }
  }

  return null
}

/** The index IDs used by the scan nodes of the tree: `@[id = …]` (or `id=…`) at the end of the `index:` line. */
export function indexIdsOfTree(explain: PipelineExplain): string[] {
  if (explain.root === null) {
    return []
  }

  const ids: string[] = []

  for (const { node } of flattenPlan(explain.root)) {
    for (const { key, value } of node.attributes) {
      const id = key === 'index' ? (/(?:@\[id = |\bid=)([A-Za-z0-9_-]+)/.exec(value)?.[1] ?? null) : null

      if (id !== null) {
        ids.push(id)
      }
    }
  }

  return ids
}

/** The last piece of an index name (`…/indexes/CICAgJiUpoMK` → `CICAgJiUpoMK`). */
export function indexIdOfName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1)
}

function planOf(raw: unknown, source: TreeSource, context: IndexPlanContext): IndexPlan | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }

  const { collectionGroup, fields } = raw as { collectionGroup?: unknown; fields?: unknown }

  if (collectionGroup !== source.collectionGroup || !Array.isArray(fields)) {
    return null
  }

  if (fields.length === 0 || fields.length > INDEX_FIELDS_LIMIT) {
    return null
  }

  const haystack = `${context.query}\n${context.explain.text}`
  const seen = new Set<string>()
  const read: FirestoreNewIndexField[] = []

  for (const field of fields) {
    const one = fieldOf(field, context.isMongo)

    if (one === null || seen.has(one.fieldPath) || !haystack.includes(one.fieldPath)) {
      return null
    }

    seen.add(one.fieldPath)
    read.push(one)
  }

  if (read.filter((field) => 'arrayConfig' in field).length > 1) {
    return null
  }

  return {
    collectionGroup: source.collectionGroup,
    fields: read,
    queryScope: context.isMongo || source.isGroup ? 'COLLECTION_GROUP' : 'COLLECTION',
    isMongo: context.isMongo,
  }
}

/** One field: it must have only `fieldPath` and one of `order` or (Native only) `arrayConfig`. */
function fieldOf(raw: unknown, isMongo: boolean): FirestoreNewIndexField | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }

  const field = raw as Record<string, unknown>
  const keys = Object.keys(field).sort().join(',')
  const fieldPath = field.fieldPath

  if (typeof fieldPath !== 'string' || fieldPath === '' || fieldPath.length > PATH_CHAR_LIMIT) {
    return null
  }

  if (keys === 'fieldPath,order' && (field.order === 'ASCENDING' || field.order === 'DESCENDING')) {
    return { fieldPath, order: field.order }
  }

  if (!isMongo && keys === 'arrayConfig,fieldPath' && field.arrayConfig === 'CONTAINS') {
    return { fieldPath, arrayConfig: 'CONTAINS' }
  }

  return null
}

/** The value of `source:`: `/orders`, `/a/x/orders`, `**\/orders`, `PartitionedSource[kind=orders, …]`. */
function sourceOfValue(value: string): TreeSource | null {
  const partitioned = /^PartitionedSource\[kind=([^,\]]+),.*\bpartition=([^,\]]*)/.exec(value)

  if (partitioned?.[1] !== undefined) {
    return { collectionGroup: partitioned[1].trim(), isGroup: partitioned[2]?.trim() === 'null' }
  }

  return sourceOfPath(value.trim())
}

/** The value of `index:`: the path at the start of `/fx_basic (active ASC, qty DESC)@[id = …]`. */
function sourceOfIndexLine(value: string): TreeSource | null {
  return sourceOfPath(value.trim().split(/\s+\(/)[0] ?? '')
}

function sourceOfPath(path: string): TreeSource | null {
  const isGroup = path.startsWith('**/')
  const rest = isGroup ? path.slice(3) : path.startsWith('/') ? path.slice(1) : null

  if (rest === null || rest === '' || /\s/.test(rest)) {
    return null
  }

  const collectionGroup = rest.split('/').at(-1) ?? ''

  return collectionGroup === '' ? null : { collectionGroup, isGroup }
}
