import { isDocumentIdSegment } from './target'
import { isRawNumber } from '../value'
import { convertValue, isConvertFailure, isFieldName } from './fields'
import type { FieldType, RestValue } from './fields'
import type { ParsedFile } from '../../import/parse'

// Rows to Firestore writes (the REST `Write` JSON) (2026-10-12). Pure functions: from what was chosen on screen (where
// the document ID comes from, the type of each field, what to do with existing documents) and the destination, they
// produce the writes to send, **and the rows that will not be sent with the reason**. run.ts does the sending.
//
// Three write modes (all three by design; creating only is the default):
// - `create`: only creates documents that do not exist (`currentDocument.exists: false`). If one exists, Firestore
//   rejects just that write with `ALREADY_EXISTS` (batchWrite, measured). **This is the default**: it overwrites
//   nothing.
// - `overwrite`: replaces the document with the fields of the file (an `update` without a mask). Fields that are not in
//   the file disappear.
// - `merge`: writes only the fields of the file and leaves the rest. The mask holds the paths of the leaf fields, so it
//   merges inside maps too (same as the SDK's `set(…, { merge: true })`).
// With new IDs (`auto`) all three are the same: always sent as `create`.

export type WriteMode = 'create' | 'overwrite' | 'merge'

export const WRITE_MODES: WriteMode[] = ['create', 'overwrite', 'merge']

/**
 * Where the document ID comes from: a new random ID, the key of the JSON object (`json-map`), or the value of one
 * column.
 */
export type IdSource = { kind: 'auto' } | { kind: 'key' } | { kind: 'column'; column: string }

export type ImportMapping = {
  idSource: IdSource
  /** Column → type. A column that is not listed is `auto`. */
  types: ReadonlyMap<string, FieldType>
  mode: WriteMode
}

/** The destination. The collection path is relative to `documents` (`users`, `users/u1/orders`). */
export type ImportDestination = { projectId: string; databaseId: string; collectionPath: string }

/** One write to send. `row` is the position of the document in the file (from 1), used when reporting a failure. */
export type PlannedWrite = { row: number; id: string; write: { [key: string]: unknown } }

/** Why a row is not sent. One row can have several (one per field with a bad value). */
export type RowProblem =
  | { row: number; id: string | null; code: 'id_missing' | 'id_invalid' | 'id_duplicate' }
  | { row: number; id: string | null; code: 'value_invalid' | 'nested_array'; field: string; type: FieldType }

export type ImportPlan = { writes: PlannedWrite[]; problems: RowProblem[]; skippedRows: number }

/**
 * The plan. It gets an ID for each row (a missing ID, one that Firestore does not accept, or one equal to an earlier
 * row's is not sent) and converts each field to the chosen type (if even one value cannot be converted, the row is not
 * sent: no half documents are written). `skip` fields and fields whose name Firestore does not accept are not written.
 */
export function planImport(
  file: ParsedFile,
  mapping: ImportMapping,
  destination: ImportDestination,
  newId: () => string = autoDocumentId,
): ImportPlan {
  const writes: PlannedWrite[] = []
  const problems: RowProblem[] = []
  const skipped = new Set<number>()
  const seen = new Set<string>()
  const prefix = `projects/${destination.projectId}/databases/${destination.databaseId}/documents/${destination.collectionPath}`
  const isAuto = mapping.idSource.kind === 'auto'

  file.rows.forEach((row, index) => {
    const rowNumber = index + 1
    const id = documentIdOf(row, mapping.idSource, newId)

    if (typeof id !== 'string') {
      problems.push({ row: rowNumber, id: null, code: id.code })
      skipped.add(rowNumber)
      return
    }

    if (seen.has(id)) {
      problems.push({ row: rowNumber, id, code: 'id_duplicate' })
      skipped.add(rowNumber)
      return
    }

    seen.add(id)

    const fields: { [name: string]: RestValue } = Object.create(null)

    for (const [name, raw] of row.fields) {
      const type = mapping.types.get(name) ?? 'auto'

      if (type === 'skip' || !isFieldName(name)) {
        continue
      }

      const converted = convertValue(raw, type, file.source, destination)

      if (isConvertFailure(converted)) {
        problems.push({
          row: rowNumber,
          id,
          code: converted.failure === 'nested_array' ? 'nested_array' : 'value_invalid',
          field: name,
          type,
        })
        skipped.add(rowNumber)
        continue
      }

      fields[name] = converted
    }

    if (skipped.has(rowNumber)) {
      return
    }

    const update = { name: `${prefix}/${id}`, fields }
    const mode = isAuto ? 'create' : mapping.mode

    writes.push({
      row: rowNumber,
      id,
      write:
        mode === 'create'
          ? { update, currentDocument: { exists: false } }
          : mode === 'overwrite'
            ? { update }
            : { update, updateMask: { fieldPaths: leafFieldPaths(fields) } },
    })
  })

  return { writes, problems, skippedRows: skipped.size }
}

/**
 * The document ID of a row. Text as is, a number as its text. **For a value containing `/` it is the last segment**:
 * our export writes the `Document ID` of collection group and Enterprise editor results as a path like
 * `/users/u1/orders/o9` (firestore/pipelineEntity.ts, documentKeyFor in util.ts). Such a row goes under the chosen
 * collection with the same ID, so two equal IDs with different parents collide (`id_duplicate`).
 */
function documentIdOf(
  row: ParsedFile['rows'][number],
  source: IdSource,
  newId: () => string,
): string | { code: 'id_missing' | 'id_invalid' } {
  if (source.kind === 'auto') {
    return newId()
  }

  const value = source.kind === 'key' ? row.key : row.fields.get(source.column)

  if (value === null || value === undefined) {
    return { code: 'id_missing' }
  }

  let text: string

  if (typeof value === 'string') {
    text = value
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    text = String(value)
  } else if (isRawNumber(value)) {
    text = value.rawJSON
  } else {
    return { code: 'id_invalid' }
  }

  if (text.includes('/')) {
    text =
      text
        .replace(/^\/+|\/+$/g, '')
        .split('/')
        .pop() ?? ''
  }

  if (text === '') {
    return { code: 'id_missing' }
  }

  return isDocumentIdSegment(text) ? text : { code: 'id_invalid' }
}

/**
 * The mask for `merge`: the paths of the leaf fields. A non-empty map is descended into (its other fields stay);
 * anything else (an empty map included) is the field itself. Segments use Firestore's field path syntax: a name that is
 * not `[A-Za-z_][A-Za-z_0-9]*` is wrapped in backticks, with `\` and backticks inside it escaped.
 */
export function leafFieldPaths(fields: { [name: string]: RestValue }, prefix = ''): string[] {
  const paths: string[] = []

  for (const [name, value] of Object.entries(fields)) {
    const path = `${prefix}${fieldPathSegment(name)}`
    const inner = (value.mapValue as { fields?: { [name: string]: RestValue } } | undefined)?.fields

    if (inner !== undefined && Object.keys(inner).length > 0) {
      paths.push(...leafFieldPaths(inner, `${path}.`))
    } else {
      paths.push(path)
    }
  }

  return paths
}

/**
 * One field path segment of the mask: as is if it looks like an identifier, otherwise wrapped in backticks with `\` put
 * before each `\` and backtick inside. The replacement uses two `replaceAll` calls rather than a regular expression (a
 * character class containing a backtick), because a bare quote or backtick inside a regular expression broke the smoke
 * test of the onboarding demo (fixed 2026-10-13, when this module was included in the demo; the demo was removed on
 * 2026-11-23). The order matters: `\` must be doubled first, so that the `\` added afterwards is not doubled again.
 */
function fieldPathSegment(name: string): string {
  return /^[A-Za-z_][A-Za-z_0-9]*$/.test(name) ? name : `\`${name.replaceAll('\\', '\\\\').replaceAll('`', '\\`')}\``
}

const AUTO_ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

/**
 * A new document ID, in the same shape as the SDK's automatic IDs (20 letters and digits). To avoid bias, bytes at or
 * above the multiple of 62 (248) are discarded.
 */
export function autoDocumentId(): string {
  let id = ''

  while (id.length < 20) {
    const bytes = crypto.getRandomValues(new Uint8Array(40))

    for (const byte of bytes) {
      if (byte < 248 && id.length < 20) {
        id += AUTO_ID_CHARS[byte % AUTO_ID_CHARS.length]
      }
    }
  }

  return id
}
