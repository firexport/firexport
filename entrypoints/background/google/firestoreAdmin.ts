import { GOOGLE_API_ERRORS, GoogleApiError } from '../../../utils/googleApi'
import type {
  FirestoreIndexRequest,
  FirestoreNewIndex,
  FirestoreNewIndexField,
  FirestoreTarget,
} from '../../../utils/googleApi'
import { databaseName } from './firestore'
import type { GoogleCall } from './rest'

// The index requests of the Firestore Admin API (2026-12-20, creating indexes from Gemini in query explain). It makes
// three calls with the user's OAuth token (the `datastore` scope that is already granted): create an index
// (`POST …/collectionGroups/{cg}/indexes`), read that operation (`GET …/operations/{id}`, the progress), and delete an
// index (`DELETE …/indexes/{id}`). Measured on 2026-12-19 in `enerprise-mode` of `firexport-test`: all three worked
// with that scope. Creating answers right away with the name of the operation and the name of the new index
// (`metadata.index`), and the operation went INITIALIZING → PROCESSING (`progressDocuments`) → finished (`done`,
// `response`), which took a little over a minute even on an empty database. Creating the same index again gives 409
// `ALREADY_EXISTS`, and deleting answers `{}`. The host is the same as for Firestore REST (`sendFirestore` in
// firestore.ts), so no host permission is added.
//
// **It is an allow list.** The body of a create request is not sent as received. It is rebuilt from the known fields:
// `queryScope`, `fields` (one `order` or `arrayConfig` per field), `density` (only `DENSE`), `apiScope` (only
// `MONGODB_COMPATIBLE_API`) and `multikey` (only `true`). With an unknown field, `unique` included, nothing is sent.
// The names of operations and indexes must be **under the database of `target`**, so that the database shown on the
// screen and the place where things are really created and deleted cannot differ (the same wall as `buildWrite` in
// firestore.ts).

/**
 * The maximum number of fields in one index (the same as Firestore's limit, `INDEX_FIELDS_LIMIT` in
 * utils/firestoreIndexes.ts).
 */
const INDEX_FIELDS_LIMIT = 100

/** The maximum number of characters in a collection group ID or a field path (Firestore's limit is 1,500 bytes). */
const PATH_CHAR_LIMIT = 1_500

/** The shape of an operation ID and an index ID, as the Admin API gives them (`S01vcFVp…Eg`, `CICAgJiUpoMK`). */
const RESOURCE_ID = /^[A-Za-z0-9_-]{1,1000}$/

const NEW_INDEX_KEYS = new Set(['queryScope', 'fields', 'density', 'apiScope', 'multikey'])

/**
 * One index request as a REST request. Throws before sending if the shape is wrong or it belongs to another database.
 */
export function buildIndexCall(target: FirestoreTarget, request: FirestoreIndexRequest): GoogleCall {
  const database = databaseName(target)
  const query = new URLSearchParams()

  switch (request?.op) {
    case 'createIndex': {
      const collectionGroup = requireCollectionGroup(request.collectionGroup)

      return {
        method: 'POST',
        path: `${database}/collectionGroups/${encodeURIComponent(collectionGroup)}/indexes`,
        query,
        body: newIndexBody(request.index),
      }
    }

    case 'getOperation': {
      const id = childId(request.operation, `${database}/operations/`)

      return { method: 'GET', path: `${database}/operations/${id}`, query }
    }

    case 'deleteIndex': {
      const { collectionGroup, id } = indexNameParts(request.index, database)

      return {
        method: 'DELETE',
        path: `${database}/collectionGroups/${encodeURIComponent(collectionGroup)}/indexes/${id}`,
        query,
      }
    }

    default:
      throw invalid('unknown index op')
  }
}

/** The body of a create request, built anew from the known fields only. */
function newIndexBody(value: unknown): FirestoreNewIndex {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('bad index')
  }

  const index = value as Record<string, unknown>

  if (Object.keys(index).some((key) => !NEW_INDEX_KEYS.has(key))) {
    throw invalid('unknown index field')
  }

  if (index.queryScope !== 'COLLECTION' && index.queryScope !== 'COLLECTION_GROUP') {
    throw invalid('bad query scope')
  }

  if (index.density !== 'DENSE') {
    throw invalid('bad density')
  }

  if (index.apiScope !== undefined && index.apiScope !== 'MONGODB_COMPATIBLE_API') {
    throw invalid('bad api scope')
  }

  if (index.multikey !== undefined && index.multikey !== true) {
    throw invalid('bad multikey')
  }

  return {
    queryScope: index.queryScope,
    fields: indexFields(index.fields),
    density: 'DENSE',
    ...(index.apiScope === undefined ? {} : { apiScope: index.apiScope }),
    ...(index.multikey === undefined ? {} : { multikey: true }),
  }
}

function indexFields(value: unknown): FirestoreNewIndexField[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > INDEX_FIELDS_LIMIT) {
    throw invalid(`fields must be 1..${INDEX_FIELDS_LIMIT}`)
  }

  const seen = new Set<string>()

  return value.map((raw): FirestoreNewIndexField => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw invalid('bad index field')
    }

    const field = raw as Record<string, unknown>
    const keys = Object.keys(field).sort().join(',')
    const fieldPath = field.fieldPath

    if (typeof fieldPath !== 'string' || fieldPath === '' || fieldPath.length > PATH_CHAR_LIMIT) {
      throw invalid('bad field path')
    }

    if (seen.has(fieldPath)) {
      throw invalid('duplicate field path')
    }

    seen.add(fieldPath)

    if (keys === 'fieldPath,order' && (field.order === 'ASCENDING' || field.order === 'DESCENDING')) {
      return { fieldPath, order: field.order }
    }

    if (keys === 'arrayConfig,fieldPath' && field.arrayConfig === 'CONTAINS') {
      return { fieldPath, arrayConfig: 'CONTAINS' }
    }

    throw invalid('bad index field')
  })
}

/** A collection group ID: no `/`, and not `.` or `..`. */
function requireCollectionGroup(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value.length > PATH_CHAR_LIMIT ||
    value.includes('/') ||
    value === '.' ||
    value === '..'
  ) {
    throw invalid('bad collection group')
  }

  return value
}

/** The id of `{prefix}{id}`. Throws if it is not a name under that database. */
function childId(value: unknown, prefix: string): string {
  if (typeof value !== 'string' || !value.startsWith(prefix)) {
    throw invalid('name outside target database')
  }

  const id = value.slice(prefix.length)

  if (!RESOURCE_ID.test(id)) {
    throw invalid('bad resource id')
  }

  return id
}

/** The segments of `{database}/collectionGroups/{cg}/indexes/{id}`. */
function indexNameParts(value: unknown, database: string): { collectionGroup: string; id: string } {
  const prefix = `${database}/collectionGroups/`

  if (typeof value !== 'string' || !value.startsWith(prefix)) {
    throw invalid('name outside target database')
  }

  const rest = value.slice(prefix.length)
  const at = rest.lastIndexOf('/indexes/')

  if (at < 0) {
    throw invalid('bad index name')
  }

  return {
    collectionGroup: requireCollectionGroup(rest.slice(0, at)),
    id: childId(rest.slice(at), '/indexes/'),
  }
}

function invalid(detail: string): GoogleApiError {
  return new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, detail)
}
