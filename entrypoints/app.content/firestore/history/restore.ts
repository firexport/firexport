import { fieldPathOf } from '../edit/commit'
import type { ValueObj } from '../value'
import type { Fields } from './diff'
import type { Version } from './walk'

// The writes that restore a past version (2026-10-23). Pure functions only. They are sent through `firestoreWrite` in
// the background (a single `commit`).
//
// - **Values are the wire values exactly as read from the server** (`Version` in walk.ts), so a timestamp with
//   microseconds, an int64 or a `NaN` double does not change. The bridge cache is not read.
// - **The precondition is the current version**: if someone changed the document after the history was read, Firestore
//   rejects with `FAILED_PRECONDITION` and writes nothing. Recreating a deleted document uses `exists: false`
//   (`ALREADY_EXISTS` if someone created it in the meantime).
// - **Subcollections are not touched**: only the fields of the one document are written.
// - A restore is a new version as well, so it can be undone from the same history.

export type RestoreKind = 'document' | 'fields' | 'recreate'

/** One `Write` of Firestore REST. */
export type RestoreWrite = {
  update: { name: string; fields: Fields }
  updateMask?: { fieldPaths: string[] }
  currentDocument: { updateTime: string } | { exists: false }
}

/**
 * Which kind of restore this is: if the document does not exist now, a recreate (always whole, even if fields were
 * picked); if fields were picked, only those fields; otherwise the whole document.
 */
export function restoreKindOf(current: Version | null, fields: string[] | null): RestoreKind {
  if (current === null) {
    return 'recreate'
  }

  return fields === null ? 'document' : 'fields'
}

/**
 * One restoring write. `fields` holds the picked top-level field names (null means the whole document): a field that
 * exists in that version gets that value, one that does not is only put in the mask, which deletes it. For the whole
 * document there is no mask, so fields that were not in that version disappear. Throws if no field is picked (the
 * caller disables the button).
 */
export function buildRestoreWrite({
  databasePrefix,
  path,
  version,
  current,
  fields,
}: {
  databasePrefix: string
  /** The document path below the database (`fx_history_probe/h1`). */
  path: string
  version: Version
  current: Version | null
  fields: string[] | null
}): RestoreWrite {
  const name = `${databasePrefix}/documents/${path}`
  const kind = restoreKindOf(current, fields)

  if (current === null) {
    return { update: { name, fields: version.fields }, currentDocument: { exists: false } }
  }

  const precondition = { updateTime: current.updateTime }

  if (kind === 'document' || fields === null) {
    return { update: { name, fields: version.fields }, currentDocument: precondition }
  }

  if (fields.length === 0) {
    throw new Error('no fields to restore')
  }

  const picked: Fields = {}

  for (const field of fields) {
    if (Object.hasOwn(version.fields, field)) {
      picked[field] = version.fields[field] as ValueObj
    }
  }

  return {
    update: { name, fields: picked },
    updateMask: { fieldPaths: fields.map((field) => fieldPathOf([field])) },
    currentDocument: precondition,
  }
}

/**
 * The fields after the write succeeded: applies the write to the current version without reading again (the mask only
 * has top-level fields, so it can be computed directly).
 */
export function restoredFields(current: Version | null, version: Version, fields: string[] | null): Fields {
  if (current === null || fields === null) {
    return version.fields
  }

  const next: Fields = { ...current.fields }

  for (const field of fields) {
    if (Object.hasOwn(version.fields, field)) {
      next[field] = version.fields[field] as ValueObj
    } else {
      delete next[field]
    }
  }

  return next
}
