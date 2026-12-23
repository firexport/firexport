import { DEFAULT_VALUE_FORMATS } from '../../../../utils/exportOptions'
import { sortedValue } from '../typedJson'
import { formatValue, valueObjToCached } from '../value'
import type { ValueObj } from '../value'

// The difference between the document now and a past version (2026-10-23). Pure functions only. **It works per
// top-level field**: the 'fields only' of a restore also picks top-level fields (restore.ts). A field in which only the
// inside of a map changed also counts as that one field having changed.

export type Fields = { [name: string]: ValueObj }

/**
 * The difference in one top-level field, in terms of what happens **if the current document is restored to that
 * version**. `added` is a field that exists only in that version and comes back, `removed` is one that exists only now
 * and disappears, `changed` exists in both with different values.
 */
export type FieldChange = {
  name: string
  kind: 'added' | 'removed' | 'changed'
  current?: ValueObj
  version?: ValueObj
}

/**
 * The difference between now (`current`, null if the document was deleted) and that version (`version`), sorted by
 * name. An empty list if they are the same.
 */
export function diffFields(current: Fields | null, version: Fields): FieldChange[] {
  const now = current ?? {}
  const names = [...new Set([...Object.keys(now), ...Object.keys(version)])].sort()
  const changes: FieldChange[] = []

  for (const name of names) {
    const inNow = Object.hasOwn(now, name)
    const inVersion = Object.hasOwn(version, name)

    if (inNow && !inVersion) {
      changes.push({ name, kind: 'removed', current: now[name] })
    } else if (!inNow && inVersion) {
      changes.push({ name, kind: 'added', version: version[name] })
    } else if (!sameValue(now[name] as ValueObj, version[name] as ValueObj)) {
      changes.push({ name, kind: 'changed', current: now[name], version: version[name] })
    }
  }

  return changes
}

/**
 * Whether two wire values are equal. The key order of maps is ignored (Listen and REST do not keep the order,
 * typedJson.ts), the type is not (`integerValue: "1"` and `doubleValue: 1` differ). Microsecond timestamps and int64
 * text are compared as text.
 */
export function sameValue(a: ValueObj, b: ValueObj): boolean {
  return JSON.stringify(sortedValue(a)) === JSON.stringify(sortedValue(b))
}

/**
 * Turns one value into one line of JSON, in the same shape as the text the copy icon gives (a timestamp is ISO, a
 * reference is its name). If the shape cannot be read, it is the wire value as is.
 */
export function previewValue(value: ValueObj): string {
  try {
    return JSON.stringify(formatValue(valueObjToCached(value), DEFAULT_VALUE_FORMATS))
  } catch (e) {
    console.log(e)
    return JSON.stringify(value)
  }
}

/**
 * Turns a whole version into JSON, with the top-level fields sorted by name. The same shape as the text of the copy
 * icon (PanelDocCopy.tsx).
 */
export function documentJson(fields: Fields): string {
  const plain: { [name: string]: unknown } = {}

  for (const name of Object.keys(fields).sort()) {
    plain[name] = JSON.parse(previewValue(fields[name] as ValueObj))
  }

  return JSON.stringify(plain, null, 2)
}
