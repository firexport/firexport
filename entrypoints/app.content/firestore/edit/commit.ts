import { FIRESTORE_DATABASE_PATTERN, GOOGLE_PROJECT_PATTERN } from '../../../../utils/googleApi'
import type { FirestoreTarget } from '../../../../utils/googleApi'
import type { ValueObj } from '../value'
import { isContainer, isDirty, localTimestampMs, referenceSegments } from './model'
import type { EditNode, EditValue, FieldPath } from './model'

// The writes for **saving with the Google account** when a whole document is edited at once (2026-10-20). Pure
// functions only.
//
// The path that clicks through the console (run.ts, console.ts) makes one console write per change. This path turns all
// the changes of the same editor into **one** `Write` of Firestore REST and sends it through the background's
// `firestoreWrite` (`commit`). It is atomic (all or nothing).
//
// - **`updateMask` points only at what changed.** At the top level and inside maps it is one path per changed leaf, new
//   row or deleted row (`m.z`; the sibling `m.k` is outside the mask and stays as it is). A path cannot point at an
//   array element, so for an array it is **the whole array**. A deleted row is only in the mask and not in `fields`,
//   and Firestore deletes that field.
// - **An unedited value is its wire value as is** (`EditNode.wire`): the unedited elements when a whole array is
//   rewritten, and the unedited children of a map that is written anew. Rebuilding them from the editor's values would
//   change microsecond timestamps, `NaN` doubles and references to another database.
// - **The precondition is the version at the time the dialog opened** (`currentDocument.updateTime`). If someone
//   changed the document in the meantime, Firestore rejects it with `FAILED_PRECONDITION` and writes nothing. That is
//   the same as stale on the console path, and sending the same request twice does not write twice (the first one
//   changes the version).
// - The place to write to is the database frozen from the console URL at the moment the icon was clicked, and that one
//   document (`DocEditRequest` in dialogStore.ts). The background checks once more (`buildWrite` does not send a
//   document name outside the target database).

/**
 * `projects/{p}/databases/{db}` → the write target the background accepts. null if it does not have that shape (this
 * path is not used then).
 */
export function targetOfDatabasePrefix(databasePrefix: string): FirestoreTarget | null {
  const match = /^projects\/([^/]+)\/databases\/([^/]+)$/.exec(databasePrefix)
  const projectId = match?.[1]
  const databaseId = match?.[2]

  if (
    projectId === undefined ||
    databaseId === undefined ||
    !GOOGLE_PROJECT_PATTERN.test(projectId) ||
    !FIRESTORE_DATABASE_PATTERN.test(databaseId)
  ) {
    return null
  }

  return { projectId, databaseId }
}

/** One `Write` of Firestore REST: `update` + `updateMask` + `currentDocument`. */
export type DocEditWrite = {
  update: { name: string; fields: { [name: string]: ValueObj } }
  updateMask: { fieldPaths: string[] }
  currentDocument: { updateTime: string }
}

/**
 * The editor's top-level rows → one write for `commit`. null if nothing changed. `updateTime` is the version of the
 * document at the time the dialog opened. Without it (the cache holds no time) no precondition can be set, so the
 * result is null and the caller blocks this path.
 */
export function buildDocEditWrite({
  root,
  databasePrefix,
  path,
  updateTime,
}: {
  root: EditNode[]
  databasePrefix: string
  /** The document path below the database (`fx_edit_probe/p1`). */
  path: string
  updateTime: string | null
}): DocEditWrite | null {
  if (updateTime === null) {
    return null
  }

  const masks = new Map<string, { path: FieldPath; value: ValueObj | null }>()

  collectMasks(root, [], databasePrefix, masks)

  if (masks.size === 0) {
    return null
  }

  const fields: { [name: string]: ValueObj } = {}

  for (const mask of masks.values()) {
    if (mask.value !== null) {
      setAtPath(fields, mask.path, mask.value)
    }
  }

  return {
    update: { name: `${databasePrefix}/documents/${path}`, fields },
    updateMask: { fieldPaths: [...masks.keys()] },
    currentDocument: { updateTime },
  }
}

/**
 * Collects the masks from the children of the top level and of maps. The key is the mask text (`fieldPathOf`): a new
 * row with the same name as a deleted one (delete, then add again) has the same key, so the new row wins (the side with
 * a value; Firestore rejects a mask with the same path twice). The order does not matter (it is one write).
 */
function collectMasks(
  children: EditNode[],
  parent: FieldPath,
  databasePrefix: string,
  masks: Map<string, { path: FieldPath; value: ValueObj | null }>,
): void {
  for (const child of children) {
    if (child.initial !== null && !child.deleted && !isDirty(child)) {
      continue
    }

    const path = [...parent, child.name]
    const key = fieldPathOf(path)

    if (child.initial === null) {
      masks.set(key, { path, value: encodeNode(child, databasePrefix) })
      continue
    }

    if (child.deleted) {
      if (!masks.has(key)) {
        masks.set(key, { path, value: null })
      }

      continue
    }

    // INFO: A map that is still a map goes child by child, without rewriting the siblings. For arrays, values whose
    // type changed, and leaves, it is that whole place.
    if (child.initial.kind === 'map' && child.value.kind === 'map') {
      collectMasks(child.value.children, path, databasePrefix, masks)
      continue
    }

    masks.set(key, { path, value: encodeNode(child, databasePrefix) })
  }
}

/**
 * Puts a value at that path inside `fields`. It creates the maps along the way (only the places the mask points at are
 * written, so a partial map is fine).
 */
function setAtPath(fields: { [name: string]: ValueObj }, path: FieldPath, value: ValueObj): void {
  let current = fields

  for (const [index, segment] of path.entries()) {
    if (index === path.length - 1) {
      current[segment] = value
      return
    }

    const next = Object.hasOwn(current, segment) ? current[segment] : undefined
    const map: { [name: string]: ValueObj } = next?.mapValue?.fields ?? {}

    current[segment] = { mapValue: { fields: map } }
    current = map
  }
}

/** The Value JSON of one row. An unedited row is its wire value as is. Deleted children are left out. */
export function encodeNode(node: EditNode, databasePrefix: string): ValueObj {
  // INFO: The cache reads Listen and runQuery with a plain `JSON.parse` (saveData.tsx, runQuery.ts), so there is no
  // `JSON.rawJSON` in it and it goes through `sendMessage` as is.
  if (node.initial !== null && node.wire !== undefined && !node.deleted && !isDirty(node)) {
    return node.wire
  }

  return encodeValue(node.value, databasePrefix)
}

/**
 * One editor value → Value JSON. For maps and arrays it is `encodeNode` per child (an unedited child keeps its wire
 * value).
 */
export function encodeValue(value: EditValue, databasePrefix: string): ValueObj {
  if (isContainer(value)) {
    const live = value.children.filter((child) => !child.deleted)

    if (value.kind === 'array') {
      return { arrayValue: { values: live.map((child) => encodeNode(child, databasePrefix)) } }
    }

    const fields: { [name: string]: ValueObj } = {}

    for (const child of live) {
      fields[child.name] = encodeNode(child, databasePrefix)
    }

    return { mapValue: { fields } }
  }

  switch (value.kind) {
    case 'string':
      return { stringValue: value.text }
    case 'int64':
      // INFO: REST carries int64 as text, so values above 2^53 stay exact. BigInt normalizes leading zeros, `+` and
      // spaces.
      return { integerValue: BigInt(value.text.trim()).toString() }
    case 'double':
      return { doubleValue: Number(value.text.trim()) }
    case 'boolean':
      return { booleanValue: value.value }
    case 'null':
      return { nullValue: null }
    case 'timestamp': {
      const ms = localTimestampMs(value.date, value.time)

      if (ms === null) {
        throw new Error('unreadable timestamp')
      }

      return { timestampValue: new Date(ms).toISOString() }
    }
    case 'geopoint':
      return { geoPointValue: { latitude: Number(value.latitude.trim()), longitude: Number(value.longitude.trim()) } }
    case 'reference':
      return { referenceValue: `${databasePrefix}/documents/${referenceSegments(value.path).join('/')}` }
    case 'bytes':
      return { bytesValue: value.base64 }
  }
}

/**
 * Turns one field path into mask text. A segment that is not `[A-Za-z_][A-Za-z_0-9]*` is wrapped in backticks, and `\`
 * and `` ` `` inside it are escaped with `\` (Firestore's field path syntax). Array elements are not addressed by path
 * (an array is written whole).
 */
export function fieldPathOf(path: FieldPath): string {
  return path
    .map((segment) =>
      /^[A-Za-z_][A-Za-z_0-9]*$/.test(segment) ? segment : `\`${segment.replace(/[\\`]/g, (c) => `\\${c}`)}\``,
    )
    .join('.')
}
