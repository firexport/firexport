import type { ValueObj } from '../value'

// The vocabulary of the database structure (2026-12-16, script stage 4). There are only pure functions here, shared by
// the store (store.ts), collecting (collect.ts), the scan (scan.ts) and the question (prompt.ts).
//
// - **Path shape**: a collection path with its document ID slots replaced by `{id}` (`users/u1/orders` →
//   `users/{id}/orders`). The structure is grouped by this shape and not kept per document. Document IDs are not kept.
// - **Field path**: a top-level field is `a`, inside a map `a.b`, an array element `a[]`, inside a map in an array
//   element `a[].b`. A name with a separator character (`.` `[` `]` space `,` `:` `(` `)` `"`) is wrapped as a JSON
//   string (`"first name"`). A name with a backtick is left out, because no backticks are used in the question (for the
//   same reason as in quickQuery/question.ts).
// - **Type**: told apart exactly by the keys of the wire (REST) Value JSON, so integers differ from doubles, and bytes
//   from strings. It is stored with a one-letter table (`TYPE_CODES`).

/** The document ID slot in a path shape. */
export const ID_SLOT = '{id}'

export const FIELD_TYPES = [
  'string',
  'integer',
  'double',
  'boolean',
  'null',
  'timestamp',
  'reference',
  'geopoint',
  'bytes',
  'map',
  'array',
  'vector',
] as const

export type FieldType = (typeof FIELD_TYPES)[number]

/** The one letter that is stored. The order is also the order used in the question. */
const TYPE_CODES: { readonly [type in FieldType]: string } = {
  string: 's',
  integer: 'i',
  double: 'd',
  boolean: 'b',
  null: 'n',
  timestamp: 't',
  reference: 'r',
  geopoint: 'g',
  bytes: 'y',
  map: 'm',
  array: 'a',
  vector: 'v',
}

const TYPE_OF_CODE = new Map<string, FieldType>(FIELD_TYPES.map((type) => [TYPE_CODES[type], type]))

/** Types → stored codes (in a fixed order, no duplicates). */
export function typeCodesOf(types: Iterable<FieldType>): string {
  const set = new Set(types)

  return FIELD_TYPES.filter((type) => set.has(type))
    .map((type) => TYPE_CODES[type])
    .join('')
}

/** Stored codes → types (in a fixed order). Unknown characters are dropped. */
export function typesOfCodes(codes: string): FieldType[] {
  const set = new Set<FieldType>()

  for (const code of codes) {
    const type = TYPE_OF_CODE.get(code)

    if (type !== undefined) {
      set.add(type)
    }
  }

  return FIELD_TYPES.filter((type) => set.has(type))
}

/**
 * A mark added to the stored codes: **a document without that field has been seen** (2026-12-18). It is not a type, so
 * `typesOfCodes` skips it. The question line adds `missing in some documents` (prompt.ts), so that Gemini knows that
 * where and orderBy leave out documents without the field.
 */
export const MISSING_CODE = '?'

/** Whether a document without that field has been seen. */
export function isSometimesMissing(codes: string): boolean {
  return codes.includes(MISSING_CODE)
}

/** Records that a document without it was seen. */
export function withMissing(codes: string): string {
  return isSometimesMissing(codes) ? codes : codes + MISSING_CODE
}

/**
 * Reads stored codes without trusting them: unknown characters are dropped, the order is fixed, and the mark goes at
 * the end. An empty string if there is no type.
 */
export function cleanTypeCodes(codes: string): string {
  const types = typeCodesOf(typesOfCodes(codes))

  return types === '' ? '' : isSometimesMissing(codes) ? types + MISSING_CODE : types
}

/** Merges two stored codes: the union of the types, and the mark if either side has it. */
export function mergeTypeCodes(a: string, b: string): string {
  if (a === b) {
    return a
  }

  const types = typeCodesOf([...typesOfCodes(a), ...typesOfCodes(b)])

  return isSometimesMissing(a) || isSometimesMissing(b) ? types + MISSING_CODE : types
}

/**
 * The parent of a field path: `''` for a top-level field, the path of the map for a field inside a map. null for an
 * array element or anything inside one (each element differs and only the first 20 are looked at, so it cannot be said
 * that something is missing).
 */
export function parentFieldPath(path: string): string | null {
  if (path.endsWith(']')) {
    return null
  }

  let start: number

  if (path.endsWith('"')) {
    // A name wrapped as a JSON string: finds the opening quote that is not escaped.
    start = -1

    for (let at = path.length - 2; at >= 0; at -= 1) {
      if (path[at] === '"') {
        let slashes = 0

        for (let back = at - 1; back >= 0 && path[back] === '\\'; back -= 1) {
          slashes += 1
        }

        if (slashes % 2 === 0) {
          start = at
          break
        }
      }
    }

    if (start === -1) {
      return null
    }
  } else {
    start = path.lastIndexOf('.') + 1
  }

  if (start === 0) {
    return ''
  }

  if (path[start - 1] !== '.') {
    return null
  }

  const parent = path.slice(0, start - 1)

  return parent.includes('[]') ? null : parent
}

/**
 * IDs Firestore does not accept (`__.*__`). The statistics kinds mixed into the console's `__kind__` results
 * (`__Stat_Total__`) have this shape too.
 */
const RESERVED_ID = /^__.*__$/

/**
 * Whether it can be accepted as one collection ID: not empty, no `/`, not of the reserved shape, and not too long
 * (Firestore's limit is 1,500 bytes).
 */
export function isCollectionId(id: unknown): id is string {
  return typeof id === 'string' && id !== '' && !id.includes('/') && !RESERVED_ID.test(id) && id.length <= 1500
}

/**
 * Collection path → path shape. null if the number of segments is not odd, or if there is an empty segment or an ID
 * that is not accepted.
 */
export function collectionShapeOf(collectionPath: string): string | null {
  const segments = collectionPath.split('/')

  if (segments.length % 2 !== 1) {
    return null
  }

  const shaped: string[] = []

  for (const [index, segment] of segments.entries()) {
    if (index % 2 === 1) {
      if (segment === '') {
        return null
      }

      shaped.push(ID_SLOT)
    } else if (isCollectionId(segment)) {
      shaped.push(segment)
    } else {
      return null
    }
  }

  return shaped.join('/')
}

/** The last segment of a path shape (the collection ID). */
export function collectionIdOfShape(shape: string): string {
  return shape.slice(shape.lastIndexOf('/') + 1)
}

/** The depth of a path shape. The top level is 1. */
export function depthOfShape(shape: string): number {
  return (shape.split('/').length + 1) / 2
}

const DATABASE_NAME = /^projects\/[^/]+\/databases\/[^/]+$/

/** Whether it has the shape `projects/{p}/databases/{db}`. */
export function isDatabaseName(value: unknown): value is string {
  return typeof value === 'string' && DATABASE_NAME.test(value)
}

/**
 * Document name (`projects/{p}/databases/{db}/documents/{path}`) → the database and the path of the collection that
 * contains the document. null if it is not shaped like a document. The path is the wire's text as it is (REST does not
 * percent-encode names).
 */
export function locateDocument(
  name: unknown,
): { database: string; collectionPath: string; documentPath: string } | null {
  if (typeof name !== 'string') {
    return null
  }

  const at = name.indexOf('/documents/')

  if (at === -1) {
    return null
  }

  const database = name.slice(0, at)
  const documentPath = name.slice(at + '/documents/'.length)
  const segments = documentPath.split('/')

  if (!DATABASE_NAME.test(database) || segments.length % 2 !== 0 || segments.some((segment) => segment === '')) {
    return null
  }

  return { database, collectionPath: segments.slice(0, -1).join('/'), documentPath }
}

/**
 * One collection ID under a document path (`users/u1`) → the path shape of that collection. The top level if the
 * document path is `''`. null if the shape is wrong.
 */
export function childShapeOf(documentPath: string, collectionId: string): string | null {
  if (!isCollectionId(collectionId)) {
    return null
  }

  return collectionShapeOf(documentPath === '' ? collectionId : `${documentPath}/${collectionId}`)
}

/** One seen field: its path, its type, and for a reference the path shape of the collection it points to. */
export type SeenField = { path: string; type: FieldType; ref?: string }

/**
 * Upper limit of field paths walked in one document, so that one large document does not create a lot of work. It is
 * higher than the limit per collection (store.ts).
 */
export const DOCUMENT_FIELD_WALK_LIMIT = 400

/** The depth walked: up to `a.b.c.d` (an array element `[]` counts as one level too). */
export const FIELD_DEPTH_LIMIT = 4

/** How many elements of an array are looked at, from the start. */
const ARRAY_SAMPLE = 20

/**
 * Upper limit of characters in one field name. A longer name is left out (so that a single name does not inflate the
 * question).
 */
const FIELD_NAME_LIMIT = 200

const PLAIN_NAME = /^[^\s.,:()[\]"`]+$/

/** One segment of a field path. null if it contains a backtick or is too long. */
function nameSegment(key: string): string | null {
  if (key === '' || key.includes('`') || key.length > FIELD_NAME_LIMIT) {
    return null
  }

  return PLAIN_NAME.test(key) ? key : JSON.stringify(key)
}

/** The type of one Value JSON. null for an unknown shape. */
export function fieldTypeOf(value: ValueObj | null | undefined): FieldType | null {
  if (value === null || typeof value !== 'object') {
    return null
  }

  if ('stringValue' in value) return 'string'
  if ('integerValue' in value) return 'integer'
  if ('doubleValue' in value) return 'double'
  if ('booleanValue' in value) return 'boolean'
  if ('nullValue' in value) return 'null'
  if ('timestampValue' in value) return 'timestamp'
  if ('referenceValue' in value) return 'reference'
  if ('geoPointValue' in value) return 'geopoint'
  if ('bytesValue' in value) return 'bytes'
  if ('arrayValue' in value) return 'array'

  if ('mapValue' in value) {
    return value.mapValue?.fields?.__type__?.stringValue === '__vector__' ? 'vector' : 'map'
  }

  return null
}

/**
 * The fields of a document (Value JSON) → the seen fields. With `nested` false it looks only at the top level (for
 * Enterprise editor runs, where values are in display form and the types inside maps and arrays cannot be trusted;
 * pipelineCells.ts). `skip` is the value to skip at the top level (the marker for a value the console did not send).
 */
export function fieldsOfDocument(
  fields: { [key: string]: ValueObj } | null | undefined,
  { nested = true, skip }: { nested?: boolean; skip?: (value: ValueObj) => boolean } = {},
): SeenField[] {
  const seen = new Map<string, SeenField>()

  const add = (path: string, value: ValueObj, depth: number): void => {
    if (seen.size >= DOCUMENT_FIELD_WALK_LIMIT) {
      return
    }

    const type = fieldTypeOf(value)

    if (type === null) {
      return
    }

    const key = `${path}\u0000${type}`

    if (!seen.has(key)) {
      const ref = type === 'reference' ? referenceShapeOf(value.referenceValue) : null

      seen.set(key, ref === null ? { path, type } : { path, type, ref })
    }

    if (!nested || depth >= FIELD_DEPTH_LIMIT) {
      return
    }

    if (type === 'map') {
      for (const [name, child] of Object.entries(value.mapValue?.fields ?? {})) {
        const segment = nameSegment(name)

        if (segment !== null) {
          add(`${path}.${segment}`, child, depth + 1)
        }
      }
    } else if (type === 'array') {
      for (const element of (value.arrayValue?.values ?? []).slice(0, ARRAY_SAMPLE)) {
        add(`${path}[]`, element, depth + 1)
      }
    }
  }

  for (const [name, value] of Object.entries(fields ?? {})) {
    const segment = nameSegment(name)

    if (segment !== null && !(skip?.(value) ?? false)) {
      add(segment, value, 1)
    }
  }

  return Array.from(seen.values())
}

/**
 * The path shape of the collection that contains the document a reference value (`projects/…/documents/users/u1`)
 * points to. null if unknown.
 */
function referenceShapeOf(reference: unknown): string | null {
  const located = locateDocument(reference)

  return located === null ? null : collectionShapeOf(located.collectionPath)
}
