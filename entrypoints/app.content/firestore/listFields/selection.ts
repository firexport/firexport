import {
  LIST_FIELDS_KEY,
  LIST_FIELDS_WRITE_LOCK,
  MAX_LIST_FIELDS,
  normalizeListFields,
  toStoredListFields,
} from '../../../../utils/listFields'

// The fields whose values are shown in the Panel view list, chosen **per database and collection ID** (decided
// 2026-12-10: chosen with the collection header icon, at most 3, free). The original of the key, the shape and the
// scope text is utils/listFields.ts (cloud save uses it too).
//
// The storage is one entry in `storage.local`, and what another tab changed (and what was loaded on sign-in,
// utils/cloudBackup.ts) is followed through `storage.onChanged`. What was changed in this tab shows right away, without
// waiting for the write.

const NONE: readonly string[] = Object.freeze([])

let selections: { [scope: string]: readonly string[] } = {}
let isStarted = false
const listeners = new Set<() => void>()

/** The shape that React's `useSyncExternalStore` takes as is. The first call starts reading what is stored. */
export function subscribeListFields(listener: () => void): () => void {
  startListFields()
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/**
 * The fields chosen in that scope, in the order chosen. The same array as long as nothing changes
 * (`useSyncExternalStore` looks at its identity).
 */
export function readListFields(scope: string | null): readonly string[] {
  return scope === null ? NONE : (selections[scope] ?? NONE)
}

/**
 * Changes the chosen fields of that scope: this tab shows it right away, and the save follows. **Throws on failure**
 * (the screen of this tab has already changed; it goes back the next time what is stored is read).
 */
export async function writeListFields(scope: string, fields: readonly string[]): Promise<void> {
  const next = normalizeListFields(fields)

  setSelection(scope, next)

  await withWriteLock(async () => {
    const stored = toStoredListFields((await browser.storage.local.get(LIST_FIELDS_KEY))?.[LIST_FIELDS_KEY])

    if (next.length > 0) {
      stored[scope] = [...next]
    } else {
      delete stored[scope]
    }

    await browser.storage.local.set({ [LIST_FIELDS_KEY]: stored })
  })
}

/**
 * Adds or removes one chosen field. A new one goes at the end (the order is the order in the row), and if it is full,
 * nothing changes. A pure function.
 */
export function toggleListField(selected: readonly string[], field: string): readonly string[] {
  if (selected.includes(field)) {
    return selected.filter((name) => name !== field)
  }

  return selected.length >= MAX_LIST_FIELDS ? selected : [...selected, field]
}

function startListFields(): void {
  if (isStarted) {
    return
  }

  isStarted = true

  browser.storage.local
    .get(LIST_FIELDS_KEY)
    .then((stored) => {
      applyStored(stored?.[LIST_FIELDS_KEY])
    })
    .catch((e) => console.log(e))

  // INFO: In an environment without `storage.onChanged` (such as the fake browser of the onboarding demo, removed on
  // 2026-11-23), only this tab's own changes are seen.
  browser.storage?.onChanged?.addListener((changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[LIST_FIELDS_KEY] : undefined

    if (change !== undefined) {
      applyStored(change.newValue)
    }
  })
}

function applyStored(raw: unknown): void {
  const stored = toStoredListFields(raw)
  const next: { [scope: string]: readonly string[] } = {}

  for (const [scope, fields] of Object.entries(stored)) {
    const previous = selections[scope]

    // INFO: A scope that did not change keeps the same array, so that changing another collection does not redraw the
    // list of this one.
    next[scope] = previous && isSameList(previous, fields) ? previous : Object.freeze([...fields])
  }

  selections = next
  notify()
}

function setSelection(scope: string, fields: readonly string[]): void {
  const next = { ...selections }

  if (fields.length > 0) {
    next[scope] = Object.freeze([...fields])
  } else {
    delete next[scope]
  }

  selections = next
  notify()
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (e) {
      console.log(e)
    }
  }
}

function isSameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

async function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks

  return locks ? locks.request(LIST_FIELDS_WRITE_LOCK, task) : task()
}

/** @internal For tests only: resets the state of the module. */
export function resetListFieldsForTest(): void {
  selections = {}
  isStarted = false
  listeners.clear()
}
