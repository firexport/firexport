// Seed: Firestore indexes (composite indexes, field overrides, TTL). **It does not write a single document.**
//
// It exists for seeing the export of the indexes tab in the real console (2026-09-30). basic scrapes the console's
// table, and advanced turns the list the console received into the same firestore.indexes.json as
// `firebase firestore:indexes`. The plans are split this way because of the plan rule (if the drawn data and the
// network data differ, split into free and paid; otherwise it is free), so what is planted here is **one item for each
// place where the table and the wire can diverge**. The `why` of each item states that place, and `--dry-run` prints it
// as it is.
//
// ## One thing that differs from the other seeds: the server decides index IDs
//
// A composite index has no name we can choose (only automatic IDs such as `CICAgOjXh4EK`). So the item ID
// (`fx_basic/indexes/COLLECTION:status+,total-`) is a **label** on our side and is not sent to the server. Instead, the
// shape is the ID: one database cannot have two composite indexes of the same shape (409 ALREADY_EXISTS). Therefore:
//
//  - apply is not an upsert; it **compares with the list and creates only what is missing.** The list was read first,
//    so a 409 does not mean "it already exists" but "`indexKey` failed to recognize the server's shape". Left as it is,
//    drop would not recognize it either, so it stops as a failure.
//  - drop still receives the list to delete (items) **only as an argument**. The one difference is that it reads the
//    list to learn the server IDs of the indexes to delete. It reads only the `fx_` collection groups that are in items
//    (it does not read `collectionGroups/-`), and it deletes only indexes whose shape matches a plan item **exactly one
//    to one** (`ownedIndexes`). If someone made the same shape by hand in an `fx_` group, that is deleted too: `fx_` is
//    our namespace.
//  - For field overrides we decide the name (`collectionGroups/{cg}/fields/{f}`). So they are not an exception, and
//    they are reverted only when the current setting equals the shape that was planted.
//
// ## It does not wait
//
// Creating an index and overriding a field are long-running operations (google.longrunning.Operation). The harness does
// not wait: a request with a wrong shape gets a 400 synchronously (as with the rejection of multikey by Native
// Enterprise), and indexes of this size take a few minutes. verify counts `READY`/`CREATING`. A `--drop` right after
// seeding may be rejected if the field operations have not finished; try again a few minutes later. This is why it is
// `optIn`: it keeps `pnpm seed:drop && pnpm seed` without arguments from ending with 3 because the operations collide,
// regardless of the other surfaces.
//
// ## The Google contracts it relies on (measured 2026-09-30; what breaks if they change)
//
//  - The Standard list returns composite indexes with an **implicit `__name__`** at the end. Its direction is that of
//    the last order field (ASC if there is none), and for a vector index it is inserted **before** the vector field
//    (the same as `processIndex` in firebase-tools). Enterprise does not add it. If this changes, `indexKey` fails to
//    recognize an existing index and apply stops with a 409; it does not silently create two.
//  - Default values disappear from the wire (proto3). Standard omits `apiScope` but includes `density: SPARSE_ALL`.
//    `multikey`, `unique` and `usesAncestorConfig` are omitted when false: the GET of an exempted field has **no**
//    `usesAncestorConfig` key. Comparing with `=== false` would make every real field fail to match.
//  - The exemption body `{ indexConfig: { indexes: [] } }` is the same as `{ indexConfig: {} }` on the wire. To revert
//    to the ancestor's settings, **leave indexConfig out of the body** and put its name only in `updateMask`. Sending
//    `{ indexConfig: {} }` sets the exemption again. TTL is the same: leaving it out of the body with its name in the
//    mask turns it off (`deleteField` in firebase-tools sends `{}` without a mask).
//  - A database's `databaseEdition` (STANDARD if absent, the same as firebase-tools) and
//    `mongodbCompatibleDataAccessMode`. apply compares them with the table below: each edition accepts different index
//    shapes, so it does not seed by guessing.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { SeedError, api } from './seed-http.mjs'
import { DEFAULT_DATABASE, consoleDatabaseSegment } from './seed-firestore.mjs'

/**
 * The mark in collection group names. It is the same namespace as the Firestore document seed: `--drop` has one
 * boundary.
 */
export const PREFIX = 'fx_'

const ADMIN = 'https://firestore.googleapis.com/v1'
const dbOf = (ctx) => ctx.database ?? DEFAULT_DATABASE
const databaseUrl = (p, db) => `${ADMIN}/projects/${p}/databases/${encodeURIComponent(db)}`
const groupUrl = (p, db, cg) => `${databaseUrl(p, db)}/collectionGroups/${encodeURIComponent(cg)}`
const fieldUrl = (p, db, item) =>
  `${groupUrl(p, db, item.collectionGroup)}/fields/${encodeURIComponent(item.fieldPath)}`

// The index name that the list returns. The collection group is read from it. If it does not have this form, it is not
// ours.
const INDEX_NAME = /^projects\/[^/]+\/databases\/[^/]+\/collectionGroups\/([^/]+)\/indexes\/[^/]+$/

const asc = (fieldPath) => ({ fieldPath, order: 'ASCENDING' })
const desc = (fieldPath) => ({ fieldPath, order: 'DESCENDING' })
const contains = (fieldPath) => ({ fieldPath, arrayConfig: 'CONTAINS' })
const vector = (fieldPath, dimension) => ({ fieldPath, vectorConfig: { dimension, flat: {} } })

const MARK = { ASCENDING: '+', DESCENDING: '-' }

/**
 * Turns an index shape into a human-readable label. `+` ascending, `-` descending, `[]` array contains, `~3` vector
 * dimension, followed by any apiScope, density, multikey or unique that is not the default. It is the tail of the item
 * ID and is not sent to the server. It spells out the whole shape, so if the IDs are unique, the shapes are unique too.
 */
export function indexLabel(spec) {
  const fields = spec.fields.map((f) => {
    if (f.vectorConfig) return `${f.fieldPath}~${f.vectorConfig.dimension}`
    if (f.arrayConfig) return `${f.fieldPath}[]`
    return `${f.fieldPath}${MARK[f.order] ?? '?'}`
  })
  const flags = [
    spec.apiScope && spec.apiScope !== 'ANY_API' ? spec.apiScope : null,
    spec.density ?? null,
    spec.multikey ? 'multikey' : null,
    spec.unique ? 'unique' : null,
  ].filter(Boolean)

  return [`${spec.queryScope}:${fields.join(',')}`, ...flags].join('|')
}

/**
 * One composite index. Its ID is a label that spells out the shape (indexLabel). The field list goes inside `index`:
 * the top-level `fields` is for document fields.
 */
function composite(collectionGroup, spec, why) {
  return { id: `${collectionGroup}/indexes/${indexLabel(spec)}`, kind: 'index', collectionGroup, index: spec, why }
}

/** One field override. Its ID is the tail of the server's resource name (`collectionGroups/{cg}/fields/{f}`). */
function override(collectionGroup, fieldPath, config, why) {
  return { id: `${collectionGroup}/fields/${fieldPath}`, kind: 'field', collectionGroup, fieldPath, ...config, why }
}

// What is planted in each database. **It takes over exactly what was made by hand through REST on 2026-09-30**:
// changing any one shape orphans an index that already exists (because drop recognizes them by shape). The two named
// ones belong to firexport-test (created by hand on 2026-09-24). For a named database of another project, add a row by
// hand: each edition accepts different shapes, so nothing is guessed (the same rule as requireTables in dataconnect).
const DATABASES = {
  '(default)': {
    edition: 'STANDARD',
    mongo: false,
    items: [
      composite(
        'fx_basic',
        { queryScope: 'COLLECTION', fields: [asc('status'), desc('total')] },
        'The control. The most ordinary composite index: one row of the table and one JSON entry must be 1:1. The server returns it with an implicit ' +
          '`__name__ DESC` at the end, and the Standard table draws that too (measured).',
      ),
      composite(
        'fx_group',
        { queryScope: 'COLLECTION_GROUP', fields: [asc('kind'), desc('n')] },
        'Scope. The table draws it as translated text (`Collection group` in the English console), the JSON as `queryScope: COLLECTION_GROUP`. ' +
          'fx_parent/*/fx_group is a group that really exists.',
      ),
      composite(
        'fx_types',
        { queryScope: 'COLLECTION', fields: [contains('tags'), desc('createdAt')] },
        'Array contains. A field with arrayConfig instead of order: the table draws it as an icon (`data_array`) and a translated aria-label, the JSON as ' +
          '`arrayConfig: CONTAINS`. The direction of the implicit `__name__` follows the last order field (createdAt DESC) (measured).',
      ),
      composite(
        'fx_basic',
        { queryScope: 'COLLECTION', fields: [asc('status'), desc('__name__')] },
        'An explicit `__name__`. The implicit `__name__` the server adds has the direction of the last order field, but this one is the opposite, so a person wrote it. ' +
          'Code that always strips a trailing `__name__` reduces this index to just [status]. This is where `indexKey` is put to the test.',
      ),
      composite(
        'fx_vectors',
        { queryScope: 'COLLECTION', fields: [asc('category'), vector('embedding', 3)] },
        'Vector (3 dimensions, flat). The server inserts the implicit `__name__` **before** the vector field (measured; the same as processIndex in firebase-tools). ' +
          'The table shows the icon `polyline` and `Vector<3>`, the JSON `vectorConfig` as it is. No documents are planted.',
      ),
      composite(
        'fx_fieldnames',
        { queryScope: 'COLLECTION', fields: [asc('`a b`'), desc('meta.score')] },
        'A backtick path and a dotted path in one index. If the table draws the path without its backticks, basic and the wire diverge (the documents have the field `a  b` with two spaces, ' +
          'which is a different name and has nothing to do with the index export).',
      ),
      composite(
        'fx_paging',
        { queryScope: 'COLLECTION', fields: [asc('n'), desc('createdAt')] },
        'One of a pair with the same fields and only different directions (with the next one). Telling indexes apart by field paths alone would merge the two. The implicit `__name__` is ' +
          'added as DESC (measured).',
      ),
      composite(
        'fx_paging',
        { queryScope: 'COLLECTION', fields: [desc('n'), asc('createdAt')] },
        'The other of the pair: the first field is descending and the implicit `__name__` is ASC (measured). Field order and direction carry meaning: if the export ' +
          'sorts the fields within an index or loses their direction, it shows here.',
      ),
      composite(
        'fx_pagecols',
        { queryScope: 'COLLECTION', fields: [asc('a'), asc('b')] },
        'All ascending (implicit `__name__ ASC`). The console table (10/page) gets a second page only with more than 10 composite indexes: this is where to see ' +
          'the path of basic paging through the table while scraping it in the real console (six were added for this reason on 2026-09-30).',
      ),
      composite(
        'fx_sparse',
        { queryScope: 'COLLECTION', fields: [asc('x'), desc('y')] },
        'density. Standard also puts `density: SPARSE_ALL` on the wire, but the table has no such column (measured): one of the values basic can never ' +
          'carry over. fx_sparse is a collection whose documents each have different fields.',
      ),
      composite(
        'fx_idshapes',
        { queryScope: 'COLLECTION_GROUP', fields: [asc('k'), asc('v')] },
        'A second one with collection group scope. The server list is not in order of collection group name (measured), while firebase-tools prints it sorted: ' +
          'whether the advanced JSON comes out in the same order as the CLI shows only when the group names are scattered.',
      ),
      composite(
        'fx_types',
        { queryScope: 'COLLECTION', fields: [asc('flag'), desc('n')] },
        'The second index of the same collection group (along with the array-contains one). Within a group, firebase-tools orders by scope and fields: ' +
          'this is where to see whether the advanced JSON follows that order.',
      ),
      override(
        'fx_basic',
        'note',
        { indexConfig: { indexes: [] } },
        'Exemption: a field with all its single-field indexes turned off. The server returns it without `indexes` and without `usesAncestorConfig` (empty arrays and false ' +
          'disappear from the wire, measured). The text of the exemptions table vs. JSON `indexes: []`.',
      ),
      override(
        'fx_group',
        'kind',
        {
          indexConfig: {
            indexes: [
              { queryScope: 'COLLECTION', fields: [asc('kind')] },
              { queryScope: 'COLLECTION', fields: [desc('kind')] },
              { queryScope: 'COLLECTION', fields: [contains('kind')] },
              { queryScope: 'COLLECTION_GROUP', fields: [asc('kind')] },
            ],
          },
        },
        'Four settings on one field (two scopes). The exemptions table splits the cells by scope and folds unchanged settings into "+ N unchanged" (measured): ' +
          'a place where basic cannot carry over all of the original settings. The JSON has an array of four.',
      ),
      override(
        'fx_ttl',
        'expireAt',
        { indexConfig: { indexes: [] }, ttlConfig: {} },
        'TTL (JSON `ttl: true`). TTL is not shown anywhere in the console (measured): the place where the table and the wire diverge most clearly. An exemption is ' +
          'set along with it so that this field gets into the list the console requests (`indexConfig.usesAncestorConfig:false`). ' +
          'No documents are planted: TTL is an engine that deletes.',
      ),
      override(
        'fx_ttl_only',
        'deleteAt',
        { ttlConfig: {} },
        'TTL only (the index settings stay the ancestor\'s). **The console does not load this field**: the console\'s filter ' +
          '(`indexConfig.usesAncestorConfig:false`) differs from the CLI\'s (`… OR ttlConfig:*`) (measured). So our ' +
          'firestore.indexes.json lacks just this one entry compared with the CLI output: this item pins that gap. No documents are planted.',
      ),
    ],
  },
  'enerprise-mode': {
    edition: 'ENTERPRISE',
    mongo: false,
    items: [
      composite(
        'fx_basic',
        { queryScope: 'COLLECTION_GROUP', density: 'SPARSE_ANY', fields: [asc('status'), desc('total')] },
        'density in Enterprise Native (SPARSE_ANY). The table draws it only as one check in the "Sparse" column, and no implicit `__name__` is ' +
          'added (measured). This database rejects multikey ("Multikey field is not supported for index of this ' +
          'ApiScope", 2026-09-30).',
      ),
    ],
  },
  'enter-mongo': {
    edition: 'ENTERPRISE',
    mongo: true,
    items: [
      composite(
        'fx_bson',
        {
          queryScope: 'COLLECTION_GROUP',
          apiScope: 'MONGODB_COMPATIBLE_API',
          density: 'DENSE',
          multikey: true,
          fields: [asc('status'), desc('total')],
        },
        'apiScope, density and multikey of MongoDB compatibility. The table has neither apiScope nor multikey, and DENSE is an empty check: all three are ' +
          'only on the wire.',
      ),
      composite(
        'fx_bson',
        {
          queryScope: 'COLLECTION_GROUP',
          apiScope: 'MONGODB_COMPATIBLE_API',
          density: 'SPARSE_ANY',
          multikey: false,
          unique: true,
          fields: [asc('sku')],
        },
        'unique, a composite index with a single field. The unique column of the table vs. JSON `unique: true`. This database rejects document `:commit` ' +
          '(FAILED_PRECONDITION), but the index admin API accepts requests (measured).',
      ),
    ],
  },
}

/**
 * Takes a database from the table. If it is not there, throws **before doing anything**: it is called from plan, so not
 * even a token has been obtained yet.
 */
function databaseShape(database = DEFAULT_DATABASE) {
  const shape = DATABASES[database]
  if (!shape) {
    throw new SeedError(
      'BAD_ARGS',
      `Unknown database, so there are no indexes to seed: ${database} (known: ${Object.keys(DATABASES).join(', ')}). Nothing was done.\n` +
        '  Each edition accepts different shapes, so nothing is guessed. To seed it, add a row to the table in seed-firestore-indexes.mjs by hand.',
    )
  }
  return shape
}

/**
 * The two values of a database resource (GET) to compare with the table. Without `databaseEdition` it is STANDARD (the
 * same as firebase-tools).
 */
export function shapeOfDatabase(db) {
  const edition = db?.databaseEdition
  return {
    edition: edition && edition !== 'DATABASE_EDITION_UNSPECIFIED' ? edition : 'STANDARD',
    mongo: db?.mongodbCompatibleDataAccessMode === 'DATA_ACCESS_MODE_ENABLED',
  }
}

/**
 * Brings the field list to the form a Standard server returns: adds the implicit `__name__` at the end, but leaves the
 * list as it is if it already ends with `__name__`. The direction is that of the last order field (ASC if there is
 * none), and for a vector index it is inserted before the vector field. This is a port of firebase-tools'
 * `FirestoreApi.processIndex` (that one modifies its input, this one builds a new array). Applying it again to a server
 * list changes nothing, so the same function can be applied to both the list and the plan.
 *
 * Ported from firebase-tools (https://github.com/firebase/firebase-tools), MIT License, Copyright (c) 2015 Firebase. The
 * full license text is in utils/firestoreIndexes.ts.
 */
function withImplicitName(fields) {
  let order = 'ASCENDING'
  for (const f of fields) if (f.order) order = f.order
  const suffix = { fieldPath: '__name__', order }
  const last = fields[fields.length - 1]

  if (last?.vectorConfig) {
    const head = fields.slice(0, -1)
    return head[head.length - 1]?.fieldPath === '__name__' ? [...fields] : [...head, suffix, last]
  }
  return last?.fieldPath === '__name__' ? [...fields] : [...fields, suffix]
}

/**
 * The canonical form of an index shape. The same function is applied to a plan item's `index` and to an index returned
 * by the list; if the results are equal, it is the same index.
 *
 * - For Standard, the implicit `__name__` is added on both sides (not stripped). That way a `__name__ DESC` written by
 *   a person (the second index of fx_basic) is not reduced to [status]. This is the same direction as
 *   `indexMatchesSpec` in firebase-tools.
 * - Missing values are filled with defaults: apiScope ANY_API; density SPARSE_ALL for Standard and DENSE for Enterprise
 *   (the same as firebase-tools); multikey and unique false. This is because the wire omits default values.
 * - `state` is not looked at. An index that is still being created (CREATING) is the same index.
 */
export function indexKey(spec, edition) {
  if (edition !== 'STANDARD' && edition !== 'ENTERPRISE') throw new Error(`Not an edition: ${edition}`)
  const standard = edition === 'STANDARD'
  const fields = standard ? withImplicitName(spec.fields ?? []) : (spec.fields ?? [])

  return JSON.stringify([
    spec.queryScope ?? null,
    spec.apiScope ?? 'ANY_API',
    spec.density ?? (standard ? 'SPARSE_ALL' : 'DENSE'),
    !!spec.multikey,
    !!spec.unique,
    fields.map((f) => [
      f.fieldPath,
      f.order ?? null,
      f.arrayConfig ?? null,
      f.vectorConfig ? [f.vectorConfig.dimension, f.vectorConfig.flat ? 'flat' : null] : null,
    ]),
  ])
}

/**
 * **The boundary of drop.** From the list (`listed`, one or more collection groups), picks only the indexes that may be
 * deleted.
 *
 *  1. The name has the form `…/collectionGroups/{cg}/indexes/{id}`, and cg starts with `fx_` and is a group in the
 *     plan.
 *  2. The shape (`indexKey`) equals that of **one** plan item of that group. If one index matches two plan items,
 *     neither is picked.
 *  3. If two or more indexes match one plan item, nothing is picked for that item (`ambiguous`). One database cannot
 *     have two of the same shape, so if this happens, `indexKey` is wrong. Nothing is deleted by guessing.
 *
 * It is pure. The tests pin the boundary with it.
 */
export function ownedIndexes(listed, items, edition) {
  const planned = items.filter((i) => i.kind === 'index' && String(i.collectionGroup).startsWith(PREFIX))
  const keys = new Map(planned.map((i) => [i.id, indexKey(i.index, edition)]))
  const hits = new Map(planned.map((i) => [i.id, []]))
  const clashed = new Set()

  for (const ix of listed) {
    const cg = INDEX_NAME.exec(String(ix?.name ?? ''))?.[1]
    if (!cg || !cg.startsWith(PREFIX)) continue

    const key = indexKey(ix, edition)
    const matches = planned.filter((i) => i.collectionGroup === cg && keys.get(i.id) === key)
    if (matches.length > 1) {
      for (const m of matches) clashed.add(m.id)
      continue
    }
    if (matches.length === 1) hits.get(matches[0].id).push(ix)
  }

  const owned = []
  const ambiguous = []
  const missing = []
  for (const item of planned) {
    const found = hits.get(item.id)
    if (clashed.has(item.id) || found.length > 1) ambiguous.push(item.id)
    else if (found.length === 1) owned.push(found[0])
    else missing.push(item.id)
  }
  return { owned, ambiguous, missing }
}

/**
 * Turns the index settings of a field override into a form that can be compared regardless of order. `state` is not
 * looked at.
 */
function fieldIndexKeys(indexes) {
  return indexes
    .map((ix) =>
      JSON.stringify([
        ix.queryScope ?? null,
        ix.apiScope ?? 'ANY_API',
        (ix.fields ?? []).map((f) => [f.fieldPath, f.order ?? null, f.arrayConfig ?? null]),
      ]),
    )
    .sort()
}

/**
 * Whether the current field (the GET response) has the shape that the plan item planted.
 *
 * - `usesAncestorConfig` is **included only when true** (measured: the GET of an exempted field does not have this
 *   key). So it is checked only with `=== true`.
 * - If the item has `indexConfig`, the field must not be using the ancestor's settings, and the index settings must be
 *   equal (an empty array disappears from the wire, key and all).
 * - If the item has no `indexConfig` (an item that only sets TTL), the index settings must still be the ancestor's:
 *   with an exemption, the console would load that field, and the gap this item is meant to pin would be gone.
 * - For TTL, only its presence is checked (it is present even when `state` is CREATING).
 */
export function fieldMatches(current, item) {
  const config = current?.indexConfig ?? {}
  const ancestor = config.usesAncestorConfig === true
  const indexesMatch = item.indexConfig
    ? !ancestor &&
      fieldIndexKeys(config.indexes ?? []).join('\n') === fieldIndexKeys(item.indexConfig.indexes ?? []).join('\n')
    : ancestor
  return indexesMatch && !!current?.ttlConfig === !!item.ttlConfig
}

/**
 * Whether the field is untouched: the ancestor's settings as they are, and no TTL. drop uses it to tell "already gone"
 * from "a different shape".
 */
function isUntouched(current) {
  return current?.indexConfig?.usesAncestorConfig === true && !current?.ttlConfig
}

/** Puts only what this item has into the mask. An item that only sets TTL does not touch the index settings. */
function maskOf(item) {
  const parts = []
  if (item.indexConfig) parts.push('indexConfig')
  if (item.ttlConfig) parts.push('ttlConfig')
  return parts.join(',')
}

/** The PATCH that seeds. The body has only what is in the mask. */
export function writeRequest(item) {
  const body = {}
  if (item.indexConfig) body.indexConfig = item.indexConfig
  if (item.ttlConfig) body.ttlConfig = item.ttlConfig
  return { mask: maskOf(item), body }
}

/**
 * The PATCH that reverts. **The body is empty and the names are only in the mask**: fields that are in the mask but not
 * in the body are cleared (back to the ancestor's settings, TTL off). Sending `{ indexConfig: {} }` would set the
 * exemption again (see the header comment).
 */
export function revertRequest(item) {
  return { mask: maskOf(item), body: {} }
}

/**
 * Reads a 409 from the error message of seed-http (`… → HTTP <status>`), because SeedError does not carry the status
 * code separately.
 */
function isConflict(e) {
  return e instanceof SeedError && /→ HTTP 409$/.test(e.message)
}

/**
 * The composite indexes of one collection group. **`collectionGroups/-` is not read**: we look only at our own groups.
 */
async function listIndexes(ctx, cg) {
  const out = []
  let pageToken = ''
  do {
    const query = pageToken ? `?pageToken=${encodeURIComponent(pageToken)}` : ''
    const res = await api(ctx, `${groupUrl(ctx.projectId, dbOf(ctx), cg)}/indexes${query}`)
    for (const ix of res.indexes ?? []) out.push(ix)
    pageToken = res.nextPageToken ?? ''
  } while (pageToken)
  return out
}

/** The plan's composite indexes by collection group. The order is that of the plan. */
function indexGroups(items) {
  const groups = new Map()
  for (const item of items) {
    if (item.kind !== 'index' || !String(item.collectionGroup).startsWith(PREFIX)) continue
    if (!groups.has(item.collectionGroup)) groups.set(item.collectionGroup, [])
    groups.get(item.collectionGroup).push(item)
  }
  return groups
}

const fieldItems = (items) => items.filter((i) => i.kind === 'field' && String(i.collectionGroup).startsWith(PREFIX))

/** Checks that the database has the shape in the table. If not, stops with 2 before writing anything. */
async function requireShape(ctx, shape) {
  const actual = shapeOfDatabase(await api(ctx, databaseUrl(ctx.projectId, dbOf(ctx))))
  if (actual.edition !== shape.edition || actual.mongo !== shape.mongo) {
    const say = (s) => `${s.edition}${s.mongo ? ' (MongoDB compatible)' : ''}`
    throw new SeedError(
      'NOT_PROVISIONED',
      `Database ${dbOf(ctx)} does not have the shape in the table: table ${say(shape)}, actual ${say(actual)}. Nothing was done.\n` +
        '  Each edition accepts different index shapes, so nothing is seeded by guessing.',
    )
  }
}

function bump(counts, state) {
  counts[state ?? '?'] = (counts[state ?? '?'] ?? 0) + 1
}

function tally(counts) {
  const parts = Object.entries(counts).map(([state, n]) => `${state} ${n}`)
  return parts.length > 0 ? parts.join(' · ') : 'none'
}

export const firestoreIndexes = {
  name: 'firestore-indexes',
  /**
   * Runs only when named explicitly. These are long-running operations, so this keeps seed:drop → seed without
   * arguments from colliding (see the header comment).
   */
  optIn: true,
  why:
    'Indexes for seeing the export of the indexes tab in the real console (2026-09-30). basic carries over the console table, advanced the list the console received (→ ' +
    'firestore.indexes.json): one for each place where the table and the wire can diverge. If nothing diverged, there would be no reason to split the plans ' +
    '(by design). It makes 0 document writes.',
  requires: ['firestore.googleapis.com'],
  supportsDatabase: true,
  /** The Firestore emulator has no index admin API (`collectionGroups/-/indexes` gives a 404, measured 2026-10-03). */
  emulator: false,
  consoleUrl: (p, database = DEFAULT_DATABASE) =>
    `https://console.firebase.google.com/project/${p}/firestore/databases/${consoleDatabaseSegment(database)}/indexes`,

  plan({ projectId: _projectId, database = DEFAULT_DATABASE }) {
    const { items } = databaseShape(database)
    return {
      groups: items.map((i) => ({ name: i.id, why: i.why })),
      items: items.map(({ why: _why, ...item }) => item),
    }
  },

  async apply(ctx, items) {
    const shape = databaseShape(dbOf(ctx))
    await requireShape(ctx, shape)

    let created = 0
    let already = 0
    const unrecognized = []
    const failures = []

    for (const [cg, group] of indexGroups(items)) {
      const present = new Set((await listIndexes(ctx, cg)).map((ix) => indexKey(ix, shape.edition)))
      for (const item of group) {
        if (present.has(indexKey(item.index, shape.edition))) {
          already++
          continue
        }
        try {
          // A long-running operation (Operation) comes back. We do not wait for it; verify counts the states.
          await api(ctx, `${groupUrl(ctx.projectId, dbOf(ctx), cg)}/indexes`, { method: 'POST', body: item.index })
          created++
          ctx.log(`  + ${item.id}`)
        } catch (e) {
          // INFO: One rejected shape does not make us skip the rest. The failures are collected and thrown at the end.
          if (isConflict(e)) unrecognized.push(item.id)
          else failures.push({ id: item.id, e })
        }
      }
    }

    for (const item of fieldItems(items)) {
      const url = fieldUrl(ctx.projectId, dbOf(ctx), item)
      try {
        if (fieldMatches(await api(ctx, url), item)) {
          already++
          continue
        }
        const { mask, body } = writeRequest(item)
        await api(ctx, `${url}?updateMask=${mask}`, { method: 'PATCH', body })
        created++
        ctx.log(`  + ${item.id}`)
      } catch (e) {
        failures.push({ id: item.id, e })
      }
    }

    ctx.log(`  firestore-indexes: ${created} new · ${already} already there`)

    if (unrecognized.length > 0) {
      throw new SeedError(
        'API_ERROR',
        `${unrecognized.length} indexes exist on the server (409) but were not recognized in the list: indexKey does not match the server's shape.\n` +
          '  As it is, --drop will not recognize them either. Look at the list (GET …/collectionGroups/{cg}/indexes) and fix indexKey.',
        unrecognized.join('\n'),
      )
    }
    if (failures.length > 0) {
      const first = failures[0].e
      throw new SeedError(
        first instanceof SeedError ? first.code : 'API_ERROR',
        `Could not seed ${failures.length}: ${failures.map((f) => f.id).join(', ')}\n  First: ${first.message}`,
        first instanceof SeedError ? first.detail : undefined,
      )
    }
    return { created }
  },

  async drop(ctx, items) {
    const { edition } = databaseShape(dbOf(ctx))
    let deleted = 0

    for (const [cg, group] of indexGroups(items)) {
      const { owned, ambiguous, missing } = ownedIndexes(await listIndexes(ctx, cg), group, edition)
      for (const ix of owned) {
        await api(ctx, `${ADMIN}/${ix.name}`, { method: 'DELETE' })
        deleted++
      }
      for (const id of ambiguous) ctx.log(`  ${id}: two or more indexes have this shape; none was deleted`)
      if (missing.length > 0) ctx.log(`  ${cg}: ${missing.length} indexes not found (already deleted or never seeded)`)
    }

    for (const item of fieldItems(items)) {
      const url = fieldUrl(ctx.projectId, dbOf(ctx), item)
      const current = await api(ctx, url)
      if (!fieldMatches(current, item)) {
        ctx.log(`  ${item.id}: ${isUntouched(current) ? 'already at the default' : 'differs from the seeded shape; not touched'}`)
        continue
      }
      const { mask, body } = revertRequest(item)
      await api(ctx, `${url}?updateMask=${mask}`, { method: 'PATCH', body })
      deleted++
    }

    return { deleted }
  },

  /**
   * Reads back by shape. Indexes may still be being created, so the states are printed too. The runner's pass rule is
   * loose, so a person reads the `n/m`.
   */
  async verify(ctx, items) {
    const { edition } = databaseShape(dbOf(ctx))
    let found = 0
    const indexStates = {}
    const fieldStates = {}
    const ttlStates = {}

    for (const [cg, group] of indexGroups(items)) {
      const byKey = new Map((await listIndexes(ctx, cg)).map((ix) => [indexKey(ix, edition), ix]))
      for (const item of group) {
        const hit = byKey.get(indexKey(item.index, edition))
        if (!hit) {
          ctx.log(`  ${item.id}: not found`)
          continue
        }
        found++
        bump(indexStates, hit.state)
      }
    }

    for (const item of fieldItems(items)) {
      const current = await api(ctx, fieldUrl(ctx.projectId, dbOf(ctx), item))
      if (!fieldMatches(current, item)) {
        ctx.log(`  ${item.id}: not the seeded shape`)
        continue
      }
      found++
      if (item.indexConfig) {
        for (const ix of current.indexConfig?.indexes ?? []) bump(fieldStates, ix.state)
      }
      if (current.ttlConfig) bump(ttlStates, current.ttlConfig.state)
    }

    const lines = [`composite indexes ${tally(indexStates)}`]
    if (fieldItems(items).length > 0) lines.push(`field indexes ${tally(fieldStates)}`, `TTL ${tally(ttlStates)}`)
    ctx.log(`  states: ${lines.join(' / ')}`)

    return { checked: items.length, found }
  },
}
