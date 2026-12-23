// Firestore index definitions (2026-09-30, the advanced export of Firestore > Indexes). From the responses of the two
// lists that the console requests when it opens the indexes page (and every time manual/automatic is switched),
// `GET …/databases/{db}/collectionGroups/-/indexes` (composite indexes) and
// `GET …/collectionGroups/-/fields?filter=indexConfig.usesAncestorConfig:false` (single-field settings: exemptions and
// `__default__`), this file holds the shape that carries **only the allowed fields**, and the rules that turn it into a
// `firestore.indexes.json` that is **identical down to the byte** to `firebase firestore:indexes`.
//
// **The same functions are used in two places.** The interceptor on the page side
// (`entrypoints/interceptor/indexes.interceptor.ts`) filters the response with them **before** putting it on the
// bridge, and the receiving side in the content script (`entrypoints/app.content/indexes/capture.ts`) filters the
// received message **again**. The bridge goes over `'*'` without an origin check, so the receiving side does not trust
// the sender. That is why these are pure functions and live in `utils/` (the same place as utils/authUsers.ts): so that
// the two bundles do not import each other's modules. The filter functions are **idempotent on their own output**.
//
// **It is an allowlist.** Only the definition of an index is carried: the resource name (which holds the project,
// database, collection group, index ID and field path); per field, `fieldPath` and `order`, `arrayConfig`,
// `vectorConfig` (`dimension` and the presence of `flat`); `queryScope`, `apiScope`, `density`, `multikey`, `unique`,
// `state`; and for field settings, `indexConfig.indexes` and `ttlConfig.state`. All other fields (`usesAncestorConfig`,
// `ancestorField`, `reverting`, fields Google may add later) are dropped. These lists hold no end-user data (they are
// schema), but fields that are not used are not sent over `'*'`. A value is carried only when it has the expected type,
// and **if a field that is present is malformed, the whole item is dropped** (dropping just that field would put an
// index with a changed meaning into the file).
//
// **The counts are bounded** (a condition of the approval): per message 1,000 indexes and 2,000 field settings (over
// that, the whole message is dropped, because a cut list is a wrong list that looks like "everything"), 1,500
// characters for a field path or collection group, 100 fields per index, 100 indexes per field setting,
// `/^[A-Z_]{1,40}$/` for enums, and an integer from 1 to 4,096 for a vector dimension. Items over a limit are dropped
// (not cut). Real responses do not come near these (Firestore's own limit for composite indexes is in the hundreds per
// database).
//
// **Limits per field multiply by the number of fields, so the list of field settings has its sum bounded too** (review
// of 2026-09-30, for the same reason as "total characters copied for one user" in utils/authUsers.ts). Composite
// indexes have one level (index → field), so 1,000 × 100 = 100 thousand is itself the limit of the sum. Field settings
// have one more level (setting → index → field), so the limits above alone allow 2,000 × 100 × 100 = 20 million. And
// the filter creates **a new object** for every position: a forged message that refers to the same object over and over
// crosses in a few KB, because structured clone preserves that sharing, and after filtering it becomes as many objects
// as there are positions. Measured (Node): a 3.6KB message with 200 field settings became 169MB, and one filled up to
// the limit of 2,000 (12.6KB) became 1.7GB and took 3.6 seconds. So **the sum of index fields that one list of field
// settings carries is bounded to 20,000** (`FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT`; the upper end of a real
// list is 2,000 × 6 × 1 = 12,000). Over that, not the item but **the whole message** is dropped, by the same rule as
// the limit on the length of the list (a list with a few items missing is a wrong list that looks like "everything",
// and for the list of the view not on screen it cannot even be compared with the screen). The counting happens
// **before** carrying, so a message over the limit stops before any object is created: the same message of 2,000 was
// dropped in 3ms and left nothing behind. The remaining upper end is, per database, 100 thousand fields of composite
// indexes + 20 thousand index fields of field settings (the receiving side bounds the databases to 20; 20 completely
// full ones took about 300MB in Node).
//
// ## `firestore.indexes.json`: ported from firebase-tools as it is
//
// `lib/firestore/api.js` (`makeIndexSpec`, the `__default__` filtering of `listFieldOverrides`), `api-sort.js`
// (`compareSpecIndex`, `compareFieldOverride` and the comparisons below them) and `util.js` (`parseIndexName`,
// `parseFieldName`) of firebase-tools 15.12.0 were ported **line by line**. The CLI prints
// `JSON.stringify(spec, undefined, 2)`, so the file is that text + `\n` (fields that are undefined disappear). Even the
// string comparison of the sorting is the same `localeCompare` (default locale). test/firestoreIndexes.test.ts checks
// that the result is identical down to the byte to what the CLI's `makeIndexSpec` gives for the three real responses in
// test/fixtures/firestore-indexes/.
//
// **There is one difference from the CLI: fields with only a TTL.** The CLI asks for the field list with
// `indexConfig.usesAncestorConfig=false OR ttlConfig:*`, and the console only with
// `indexConfig.usesAncestorConfig:false`. So a field that has only a TTL policy and no index exemption (the seed's
// `fx_ttl_only/deleteAt`) is never received by the console and is not in our file either. We do not make a request of
// our own for it (what was approved goes only as far as carrying the console's responses). The same test pins this
// difference. If a new field appears that is not in the allowlist (above), the CLI carries it and we drop it; if the
// file needs that field, add it here.

/**
 * The limit on the number of composite indexes that one message (response) carries. Over that, the message is dropped.
 */
export const FIRESTORE_INDEXES_PER_MESSAGE_LIMIT = 1_000

/** The limit on the number of field settings that one message (response) carries. Over that, the message is dropped. */
export const FIRESTORE_FIELDS_PER_MESSAGE_LIMIT = 2_000

/**
 * The limit on the number of characters of one field path or collection group ID (Firestore's limit for a field path is
 * 1,500 bytes).
 */
const PATH_CHAR_LIMIT = 1_500

/**
 * The limit on the number of characters of one resource name: it holds the project (128), the database (63), the
 * collection group and the field path (1,500 each) and the fixed segments.
 */
const NAME_CHAR_LIMIT = 3_400

/** The limit on the number of fields of one index (or of one index of a field setting). */
const INDEX_FIELDS_LIMIT = 100

/**
 * The limit on the number of `indexConfig.indexes` of one field setting. Real ones do not go over six (two scopes ×
 * ascending, descending, array).
 */
const FIELD_INDEXES_LIMIT = 100

/**
 * The limit on **the sum of index fields** that one list of field settings carries (one message; the receiving side
 * measures its joined list with the same number). Over that, the whole message is dropped (see the header comment:
 * limits per field multiply). A real list does not go over 2,000 field settings × 6 indexes × 1 field = 12,000. This
 * value is not measured; it was chosen to bound memory.
 */
export const FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT = 20_000

/** The limit on the dimension of a vector index (Firestore's limit is 2,048; this leaves some room). */
const VECTOR_DIMENSION_LIMIT = 4_096

/** The shape of an enum value: `COLLECTION_GROUP`, `MONGODB_COMPATIBLE_API`, `SPARSE_ALL`, `READY` …. */
const ENUM_PATTERN = /^[A-Z_]{1,40}$/

/** `projects/{p}/databases/{db}/collectionGroups/{cg}/indexes/{id}`: no segment contains a `/`. */
const INDEX_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+\/collectionGroups\/([^/]+)\/indexes\/([^/]+)$/

/**
 * `projects/{p}/databases/{db}/collectionGroups/{cg}/fields/{fieldPath}`: `__default__/fields/*` has this shape too.
 */
const FIELD_NAME_PATTERN = /^projects\/[^/]+\/databases\/[^/]+\/collectionGroups\/([^/]+)\/fields\/([^/]+)$/

/**
 * One field of an index. The order of the keys is the API's order (`fieldPath`, `order`, `arrayConfig`,
 * `vectorConfig`), and it goes into the file as it is.
 */
export type FirestoreIndexField = {
  fieldPath: string
  order?: string
  arrayConfig?: string
  /** Vector index. For `flat`, only its presence is carried (the API gives it as `{}`). */
  vectorConfig?: { dimension?: number; flat?: Record<string, never> }
}

/** One composite index (`indexes[]` of `…/collectionGroups/-/indexes`). */
export type FirestoreIndexRecord = {
  /** `projects/{p}/databases/{db}/collectionGroups/{cg}/indexes/{id}`. */
  name: string
  queryScope?: string
  fields: FirestoreIndexField[]
  state?: string
  apiScope?: string
  density?: string
  multikey?: boolean
  unique?: boolean
}

/** One index inside a field setting (`indexConfig.indexes[]`). It has no name. */
export type FirestoreFieldIndexRecord = Omit<FirestoreIndexRecord, 'name'>

/** One field setting (`fields[]` of `…/collectionGroups/-/fields`). */
export type FirestoreFieldRecord = {
  /** `projects/{p}/databases/{db}/collectionGroups/{cg}/fields/{fieldPath}`. */
  name: string
  indexConfig: { indexes?: FirestoreFieldIndexRecord[] }
  /** The TTL policy: its presence is what `ttl: true` means (the CLI's `!!field.ttlConfig`). */
  ttlConfig?: { state?: string }
}

type Raw = { [key: string]: unknown }

/**
 * The number of index fields left while one list is being filtered. If there are not enough, it sets `exceeded` and
 * stops **before carrying**, and the code that reads the list (`readList`) drops the message. Fields of items that will
 * later be dropped as malformed are counted too (what is bounded is the amount of filtering work; a real response has
 * no items to drop).
 */
type IndexFieldBudget = { left: number; exceeded: boolean }

function isPlainObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** If present, it must have the shape of an enum. undefined if absent, `false` if malformed (the item is dropped). */
function readEnum(raw: Raw, key: string): string | undefined | false {
  const value = raw[key]

  if (value === undefined) {
    return undefined
  }

  return typeof value === 'string' && ENUM_PATTERN.test(value) ? value : false
}

/** If present, it must be a boolean. undefined if absent, `null` if malformed (the item is dropped). */
function readBoolean(raw: Raw, key: string): boolean | undefined | null {
  const value = raw[key]

  if (value === undefined) {
    return undefined
  }

  return typeof value === 'boolean' ? value : null
}

function isPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PATH_CHAR_LIMIT
}

/** One field. null if malformed. */
function readIndexField(raw: unknown): FirestoreIndexField | null {
  if (!isPlainObject(raw) || !isPath(raw.fieldPath)) {
    return null
  }

  const order = readEnum(raw, 'order')
  const arrayConfig = readEnum(raw, 'arrayConfig')

  if (order === false || arrayConfig === false) {
    return null
  }

  const field: FirestoreIndexField = { fieldPath: raw.fieldPath }

  if (order !== undefined) {
    field.order = order
  }

  if (arrayConfig !== undefined) {
    field.arrayConfig = arrayConfig
  }

  if (raw.vectorConfig !== undefined) {
    const vector = raw.vectorConfig

    if (!isPlainObject(vector)) {
      return null
    }

    const vectorConfig: FirestoreIndexField['vectorConfig'] = {}
    const { dimension, flat } = vector

    if (dimension !== undefined) {
      if (typeof dimension !== 'number' || !Number.isInteger(dimension) || dimension < 1) {
        return null
      }

      if (dimension > VECTOR_DIMENSION_LIMIT) {
        return null
      }

      vectorConfig.dimension = dimension
    }

    // INFO: `flat` is an empty object (the API's `FlatIndex` has no fields). Only its presence is carried, without
    // looking inside.
    if (flat !== undefined) {
      if (!isPlainObject(flat)) {
        return null
      }

      vectorConfig.flat = {}
    }

    field.vectorConfig = vectorConfig
  }

  return field
}

/**
 * The part of an index other than its name (shared by composite indexes and the indexes of field settings). null if
 * malformed. If `budget` is given, the number of fields is subtracted from it; if there are not enough left, it sets
 * `budget.exceeded` and returns null (before any field object is created).
 */
function readIndexBody(raw: Raw, minFields: number, budget?: IndexFieldBudget): FirestoreFieldIndexRecord | null {
  if (!Array.isArray(raw.fields) || raw.fields.length < minFields || raw.fields.length > INDEX_FIELDS_LIMIT) {
    return null
  }

  if (budget !== undefined) {
    if (raw.fields.length > budget.left) {
      budget.exceeded = true
      return null
    }

    budget.left -= raw.fields.length
  }

  const fields: FirestoreIndexField[] = []

  for (const item of raw.fields) {
    const field = readIndexField(item)

    if (field === null) {
      return null
    }

    fields.push(field)
  }

  const queryScope = readEnum(raw, 'queryScope')
  const state = readEnum(raw, 'state')
  const apiScope = readEnum(raw, 'apiScope')
  const density = readEnum(raw, 'density')
  const multikey = readBoolean(raw, 'multikey')
  const unique = readBoolean(raw, 'unique')

  if (
    queryScope === false ||
    state === false ||
    apiScope === false ||
    density === false ||
    multikey === null ||
    unique === null
  ) {
    return null
  }

  const body: FirestoreFieldIndexRecord = { fields }

  if (queryScope !== undefined) {
    body.queryScope = queryScope
  }

  if (state !== undefined) {
    body.state = state
  }

  if (apiScope !== undefined) {
    body.apiScope = apiScope
  }

  if (density !== undefined) {
    body.density = density
  }

  if (multikey !== undefined) {
    body.multikey = multikey
  }

  if (unique !== undefined) {
    body.unique = unique
  }

  return body
}

function isResourceName(value: unknown, pattern: RegExp): value is string {
  if (typeof value !== 'string' || value.length > NAME_CHAR_LIMIT) {
    return false
  }

  const matched = pattern.exec(value)

  return matched !== null && isPath(matched[1]) && isPath(matched[2])
}

/** Passes one composite index through the allowlist. null if malformed. **Idempotent on its own output.** */
export function readFirestoreIndexRecord(raw: unknown): FirestoreIndexRecord | null {
  if (!isPlainObject(raw) || !isResourceName(raw.name, INDEX_NAME_PATTERN)) {
    return null
  }

  const body = readIndexBody(raw, 0)

  if (body === null) {
    return null
  }

  const { queryScope, fields, ...rest } = body

  // INFO: The order follows the API's (name, queryScope, fields, state, …). It does not affect the file (the file is
  // built anew in its own order); it is so that filtering twice gives the same shape.
  return queryScope === undefined
    ? { name: raw.name, fields, ...rest }
    : { name: raw.name, queryScope, fields, ...rest }
}

/**
 * Passes one field setting through the allowlist. null if malformed. **Idempotent on its own output.** Reading a single
 * one has no limit on the sum (the limits per field, 100 × 100, are the end of it); for lists, `readFirestoreFieldList`
 * bounds the sum too.
 */
export function readFirestoreFieldRecord(raw: unknown): FirestoreFieldRecord | null {
  return readFieldRecord(raw)
}

function readFieldRecord(raw: unknown, budget?: IndexFieldBudget): FirestoreFieldRecord | null {
  if (!isPlainObject(raw) || !isResourceName(raw.name, FIELD_NAME_PATTERN)) {
    return null
  }

  // INFO: The CLI reads `field.indexConfig.indexes || []`. The console's response always has `indexConfig` (for
  // `__default__` of Enterprise it is `{}`).
  const indexConfigRaw = raw.indexConfig === undefined ? {} : raw.indexConfig

  if (!isPlainObject(indexConfigRaw)) {
    return null
  }

  const indexConfig: FirestoreFieldRecord['indexConfig'] = {}

  if (indexConfigRaw.indexes !== undefined) {
    const list = indexConfigRaw.indexes

    if (!Array.isArray(list) || list.length > FIELD_INDEXES_LIMIT) {
      return null
    }

    const indexes: FirestoreFieldIndexRecord[] = []

    for (const item of list) {
      // INFO: The CLI reads the first field (`index.fields[0]`) of every index of a field setting, so the CLI cannot
      // use an index without fields either.
      const index = isPlainObject(item) ? readIndexBody(item, 1, budget) : null

      if (index === null) {
        return null
      }

      indexes.push(index)
    }

    indexConfig.indexes = indexes
  }

  const field: FirestoreFieldRecord = { name: raw.name, indexConfig }

  // INFO: Its presence is what TTL means (the CLI's `!!field.ttlConfig`). A value that is not an object (null included)
  // counts as absent.
  if (isPlainObject(raw.ttlConfig)) {
    const state = readEnum(raw.ttlConfig, 'state')

    if (state === false) {
      return null
    }

    field.ttlConfig = state === undefined ? {} : { state }
  }

  return field
}

/**
 * Passes the response of the composite index list (`{indexes:[…]}`, or `{}` if there are none) through the allowlist.
 * null if it does not have the shape of the response or is over the limit (the message is not sent). Malformed items
 * are dropped.
 */
export function readFirestoreIndexList(payload: unknown): FirestoreIndexRecord[] | null {
  return readList(payload, 'indexes', FIRESTORE_INDEXES_PER_MESSAGE_LIMIT, readFirestoreIndexRecord)
}

/**
 * Passes the response of the field setting list (`{fields:[…]}`, or `{}` if there are none) through the allowlist. The
 * rules are those of `readFirestoreIndexList`, plus one: it is null if **the sum of index fields** that the list
 * carries is over `FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT` (see the header comment).
 */
export function readFirestoreFieldList(payload: unknown): FirestoreFieldRecord[] | null {
  return readList(payload, 'fields', FIRESTORE_FIELDS_PER_MESSAGE_LIMIT, readFieldRecord, {
    left: FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT,
    exceeded: false,
  })
}

/**
 * Whether a filtered list of field settings is within the limits: the number of items and the sum of index fields. The
 * receiving side (capture.ts) uses it to measure a **joined** list by the same limits (each message can be within the
 * limits and still go over them when joined).
 */
export function isFirestoreFieldListWithinLimits(fields: FirestoreFieldRecord[]): boolean {
  if (fields.length > FIRESTORE_FIELDS_PER_MESSAGE_LIMIT) {
    return false
  }

  let left = FIRESTORE_FIELD_INDEX_FIELDS_PER_MESSAGE_LIMIT

  for (const field of fields) {
    for (const index of field.indexConfig.indexes ?? []) {
      left -= index.fields.length

      if (left < 0) {
        return false
      }
    }
  }

  return true
}

function readList<T>(
  payload: unknown,
  key: string,
  limit: number,
  read: (raw: unknown, budget?: IndexFieldBudget) => T | null,
  budget?: IndexFieldBudget,
): T[] | null {
  if (!isPlainObject(payload)) {
    return null
  }

  const list = payload[key]

  // INFO: When there is not a single index, the API leaves out the field altogether and gives `{}` (measured: an empty
  // Enterprise database).
  if (list === undefined) {
    return []
  }

  if (!Array.isArray(list) || list.length > limit) {
    return null
  }

  const items: T[] = []

  for (const raw of list) {
    const item = read(raw, budget)

    // INFO: Over the limit of the sum: the message is dropped, not the one item (the same rule as the limit on the
    // length of the list). The remaining items are not even looked at.
    if (budget?.exceeded) {
      return null
    }

    if (item !== null) {
      items.push(item)
    }
  }

  return items
}

/**
 * Whether the response says there is a next page (`nextPageToken`). The console, as measured, received everything at
 * once; this flag is for the day when it does not.
 */
export function hasNextPage(payload: unknown): boolean {
  return isPlainObject(payload) && typeof payload.nextPageToken === 'string' && payload.nextPageToken !== ''
}

/** The collection group ID in the name of an index (the CLI's `parseIndexName(...).collectionGroupId`). */
export function collectionGroupOfIndex(index: Pick<FirestoreIndexRecord, 'name'>): string {
  return INDEX_NAME_PATTERN.exec(index.name)?.[1] ?? ''
}

/**
 * The index ID in the name of an index (the same text as the "Index ID" cell of the console's table; measured:
 * `CICAgOjXh4EK`).
 */
export function indexIdOf(index: Pick<FirestoreIndexRecord, 'name'>): string {
  return INDEX_NAME_PATTERN.exec(index.name)?.[2] ?? ''
}

/** The collection group ID and field path in the name of a field setting (the CLI's `parseFieldName`). */
export function fieldNameParts(field: Pick<FirestoreFieldRecord, 'name'>): {
  collectionGroup: string
  fieldPath: string
} {
  const matched = FIELD_NAME_PATTERN.exec(field.name)

  return { collectionGroup: matched?.[1] ?? '', fieldPath: matched?.[2] ?? '' }
}

/**
 * Whether it is the default of the database (`collectionGroups/__default__/fields/*`). The CLI's `listFieldOverrides`
 * drops those whose name contains `__default__`: they are neither in the file nor in the console's exemptions table
 * (the console draws them separately, as the "Automatic index settings" card).
 */
export function isDefaultFieldSetting(field: Pick<FirestoreFieldRecord, 'name'>): boolean {
  return field.name.includes('__default__')
}

// ---------------------------------------------------------------------------------------------------------------------------
// makeIndexSpec of firebase-tools and its sorting (api.js, api-sort.js), ported line by line. Do not change it (it must
// be identical down to the byte).
//
// Ported from firebase-tools (https://github.com/firebase/firebase-tools), under the MIT License:
//
// Copyright (c) 2015 Firebase
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
// ---------------------------------------------------------------------------------------------------------------------------

/** One composite index of `firestore.indexes.json`. The order of the keys is the CLI's. */
export type FirestoreIndexSpecIndex = {
  collectionGroup: string
  queryScope: string | undefined
  fields: FirestoreIndexField[]
  apiScope: string | undefined
  density: string | undefined
  multikey: boolean | undefined
  unique: boolean | undefined
}

/** One index inside a field setting of `firestore.indexes.json`. */
export type FirestoreIndexSpecFieldIndex = {
  order: string | undefined
  arrayConfig: string | undefined
  queryScope: string | undefined
  apiScope: string | undefined
  density: string | undefined
  multikey: boolean | undefined
  unique: boolean | undefined
}

/** One field setting of `firestore.indexes.json`. */
export type FirestoreIndexSpecFieldOverride = {
  collectionGroup: string
  fieldPath: string
  ttl: boolean
  indexes: FirestoreIndexSpecFieldIndex[]
}

export type FirestoreIndexSpec = {
  indexes: FirestoreIndexSpecIndex[]
  fieldOverrides: FirestoreIndexSpecFieldOverride[]
}

const QUERY_SCOPE_SEQUENCE = ['COLLECTION_GROUP', 'COLLECTION', undefined]
const API_SCOPE_SEQUENCE = ['ANY_API', 'DATASTORE_MODE_API', 'MONGODB_COMPATIBLE_API', undefined]
const DENSITY_SEQUENCE = ['DENSITY_UNSPECIFIED', 'SPARSE_ALL', 'SPARSE_ANY', 'DENSE', undefined]
const ORDER_SEQUENCE = ['ASCENDING', 'DESCENDING', undefined]
const ARRAY_CONFIG_SEQUENCE = ['CONTAINS', undefined]

/**
 * The CLI's `makeIndexSpec(indexes, fields)`. It is given field settings with `__default__` already left out (that is
 * the job of `listFieldOverrides`).
 */
export function makeFirestoreIndexSpec(
  indexes: FirestoreIndexRecord[],
  fields: FirestoreFieldRecord[],
): FirestoreIndexSpec {
  const indexesJson = indexes.map(specIndexOf)

  const fieldsJson = fields.map((field): FirestoreIndexSpecFieldOverride => {
    const parsedName = fieldNameParts(field)
    const fieldIndexes = field.indexConfig.indexes || []

    return {
      collectionGroup: parsedName.collectionGroup,
      fieldPath: parsedName.fieldPath,
      ttl: !!field.ttlConfig,
      indexes: fieldIndexes.map((index) => {
        const firstField = index.fields[0]

        return {
          order: firstField?.order,
          arrayConfig: firstField?.arrayConfig,
          queryScope: index.queryScope,
          apiScope: index.apiScope,
          density: index.density,
          multikey: index.multikey,
          unique: index.unique,
        }
      }),
    }
  })

  const sortedIndexes = indexesJson.sort(compareSpecIndex)
  const sortedFields = fieldsJson.sort(compareFieldOverride)

  return {
    indexes: sortedIndexes,
    fieldOverrides: sortedFields,
  }
}

function specIndexOf(index: FirestoreIndexRecord): FirestoreIndexSpecIndex {
  return {
    collectionGroup: collectionGroupOfIndex(index),
    queryScope: index.queryScope,
    fields: index.fields,
    apiScope: index.apiScope,
    density: index.density,
    multikey: index.multikey,
    unique: index.unique,
  }
}

/**
 * Makes the text of `firestore.indexes.json` from the two lists the console received: what the CLI prints
 * (`JSON.stringify(spec, undefined, 2)`) plus one line break. Leaving `__default__` out of the field settings (the
 * CLI's `listFieldOverrides`) is done here too.
 */
export function firestoreIndexesFileOf(
  indexes: FirestoreIndexRecord[],
  fields: FirestoreFieldRecord[],
): { spec: FirestoreIndexSpec; text: string } {
  const spec = makeFirestoreIndexSpec(
    indexes,
    fields.filter((field) => !isDefaultFieldSetting(field)),
  )

  return { spec, text: `${JSON.stringify(spec, undefined, 2)}\n` }
}

function compareSpecIndex(a: FirestoreIndexSpecIndex, b: FirestoreIndexSpecIndex): number {
  if (a.collectionGroup !== b.collectionGroup) {
    return a.collectionGroup.localeCompare(b.collectionGroup)
  }

  if (a.queryScope !== b.queryScope) {
    return compareQueryScope(a.queryScope, b.queryScope)
  }

  let cmp = compareArrays(a.fields, b.fields, compareIndexField)

  if (cmp !== 0) {
    return cmp
  }

  cmp = compareApiScope(a.apiScope, b.apiScope)

  if (cmp !== 0) {
    return cmp
  }

  cmp = compareDensity(a.density, b.density)

  if (cmp !== 0) {
    return cmp
  }

  cmp = compareBoolean(a.multikey, b.multikey)

  if (cmp !== 0) {
    return cmp
  }

  return compareBoolean(a.unique, b.unique)
}

function compareFieldOverride(a: FirestoreIndexSpecFieldOverride, b: FirestoreIndexSpecFieldOverride): number {
  if (a.collectionGroup !== b.collectionGroup) {
    return a.collectionGroup.localeCompare(b.collectionGroup)
  }

  const compareTtl = Number(!!a.ttl) - Number(!!b.ttl)

  if (compareTtl) {
    return compareTtl
  }

  if (a.fieldPath !== b.fieldPath) {
    return a.fieldPath.localeCompare(b.fieldPath)
  }

  return compareArraysSorted(a.indexes, b.indexes, compareFieldIndex)
}

function compareIndexField(a: FirestoreIndexField, b: FirestoreIndexField): number {
  if (a.fieldPath !== b.fieldPath) {
    return a.fieldPath.localeCompare(b.fieldPath)
  }

  if (a.order !== b.order) {
    return compareOrder(a.order, b.order)
  }

  if (a.arrayConfig !== b.arrayConfig) {
    return compareArrayConfig(a.arrayConfig, b.arrayConfig)
  }

  if (a.vectorConfig !== b.vectorConfig) {
    return compareVectorConfig(a.vectorConfig, b.vectorConfig)
  }

  return 0
}

function compareFieldIndex(a: FirestoreIndexSpecFieldIndex, b: FirestoreIndexSpecFieldIndex): number {
  if (a.queryScope !== b.queryScope) {
    return compareQueryScope(a.queryScope, b.queryScope)
  }

  if (a.order !== b.order) {
    return compareOrder(a.order, b.order)
  }

  if (a.arrayConfig !== b.arrayConfig) {
    return compareArrayConfig(a.arrayConfig, b.arrayConfig)
  }

  let cmp = compareApiScope(a.apiScope, b.apiScope)

  if (cmp !== 0) {
    return cmp
  }

  cmp = compareDensity(a.density, b.density)

  if (cmp !== 0) {
    return cmp
  }

  cmp = compareBoolean(a.multikey, b.multikey)

  if (cmp !== 0) {
    return cmp
  }

  return compareBoolean(a.unique, b.unique)
}

function compareQueryScope(a: string | undefined, b: string | undefined): number {
  return QUERY_SCOPE_SEQUENCE.indexOf(a) - QUERY_SCOPE_SEQUENCE.indexOf(b)
}

function compareApiScope(a: string | undefined, b: string | undefined): number {
  if (a === b) {
    return 0
  }

  if (a === undefined) {
    return -1
  }

  if (b === undefined) {
    return 1
  }

  return API_SCOPE_SEQUENCE.indexOf(a) - API_SCOPE_SEQUENCE.indexOf(b)
}

function compareDensity(a: string | undefined, b: string | undefined): number {
  if (a === b) {
    return 0
  }

  if (a === undefined) {
    return -1
  }

  if (b === undefined) {
    return 1
  }

  return DENSITY_SEQUENCE.indexOf(a) - DENSITY_SEQUENCE.indexOf(b)
}

function compareOrder(a: string | undefined, b: string | undefined): number {
  return ORDER_SEQUENCE.indexOf(a) - ORDER_SEQUENCE.indexOf(b)
}

function compareBoolean(a: boolean | undefined, b: boolean | undefined): number {
  if (a === b) {
    return 0
  }

  if (a === undefined) {
    return -1
  }

  if (b === undefined) {
    return 1
  }

  return Number(a) - Number(b)
}

function compareArrayConfig(a: string | undefined, b: string | undefined): number {
  return ARRAY_CONFIG_SEQUENCE.indexOf(a) - ARRAY_CONFIG_SEQUENCE.indexOf(b)
}

function compareVectorConfig(a: FirestoreIndexField['vectorConfig'], b: FirestoreIndexField['vectorConfig']): number {
  if (!a) {
    if (!b) {
      return 0
    }

    return 1
  }

  if (!b) {
    return -1
  }

  return (a.dimension as number) - (b.dimension as number)
}

function compareArrays<T>(a: T[], b: T[], fn: (x: T, y: T) => number): number {
  const minFields = Math.min(a.length, b.length)

  for (let i = 0; i < minFields; i++) {
    const cmp = fn(a[i] as T, b[i] as T)

    if (cmp !== 0) {
      return cmp
    }
  }

  return a.length - b.length
}

/**
 * Exactly as in the CLI: sorts the two arrays **in place** and then compares them (reached only when the collection
 * group, TTL and field path are the same).
 */
function compareArraysSorted<T>(a: T[], b: T[], fn: (x: T, y: T) => number): number {
  const aSorted = a.sort(fn)
  const bSorted = b.sort(fn)

  return compareArrays(aSorted, bSorted, fn)
}
