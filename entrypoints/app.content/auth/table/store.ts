import { AUTH_USERS_TABLE_KEY, AUTH_USERS_TABLE_WRITE_LOCK, toAuthUsersTable } from '../../../../utils/authUsersTable'
import type { AuthTableColumn } from '../../../../utils/authUsersTable'

// The two states of the Authentication > Users table (2026-12-10): **the added columns** and **wide view**.
//
// - The columns are a single entry in `storage.local` (the key and shape are in utils/authUsersTable.ts). Changes made
//   by another tab and what was loaded on sign-in (utils/cloudBackup.ts) are followed through `storage.onChanged`. A
//   change made in this tab shows right away without waiting for the write (the same as listFields/selection.ts of
//   Panel view).
// - Wide view is **not stored**: it exists only in the memory of this tab, and leaving the users page restores the
//   original width (`removeAuthTable` in draw.ts).

const NONE: readonly AuthTableColumn[] = Object.freeze([])

let columns: readonly AuthTableColumn[] = NONE
let isExpanded = false
let isStarted = false
const listeners = new Set<() => void>()

/**
 * The shape that React's `useSyncExternalStore` takes as is. The first call starts reading what is stored. The listener
 * is called when either the columns or wide view changes.
 */
export function subscribeAuthTable(listener: () => void): () => void {
  startAuthTable()
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/**
 * The chosen columns, in the order of the table. It is the same array as long as nothing changes
 * (`useSyncExternalStore` compares by identity).
 */
export function readAuthTableColumns(): readonly AuthTableColumn[] {
  return columns
}

export function isAuthTableExpanded(): boolean {
  return isExpanded
}

export function setAuthTableExpanded(next: boolean): void {
  if (isExpanded === next) {
    return
  }

  isExpanded = next
  notify()
}

/**
 * Changes the chosen columns: this tab shows them right away, and storing follows. **Throws on failure** (this tab's
 * screen has already changed; the next time the stored value is read, it goes back). Unknown fields of the stored value
 * are kept (fields a later version may add). When nothing is chosen and there is no field to keep, the key itself is
 * deleted.
 */
export async function writeAuthTableColumns(next: readonly AuthTableColumn[]): Promise<void> {
  const normalized = toAuthUsersTable({ columns: next }).columns

  setColumns(normalized)

  await withWriteLock(async () => {
    const raw = (await browser.storage.local.get(AUTH_USERS_TABLE_KEY))?.[AUTH_USERS_TABLE_KEY]
    const { columns: _previous, ...rest } = isRecord(raw) ? raw : {}

    if (normalized.length === 0 && Object.keys(rest).length === 0) {
      await browser.storage.local.remove(AUTH_USERS_TABLE_KEY)
      return
    }

    await browser.storage.local.set({ [AUTH_USERS_TABLE_KEY]: { ...rest, columns: [...normalized] } })
  })
}

function startAuthTable(): void {
  if (isStarted) {
    return
  }

  isStarted = true

  browser.storage.local
    .get(AUTH_USERS_TABLE_KEY)
    .then((stored) => {
      setColumns(toAuthUsersTable(stored?.[AUTH_USERS_TABLE_KEY]).columns)
    })
    .catch((e) => console.log(e))

  // INFO: In an environment without `storage.onChanged` (such as the fake browser of the onboarding demo, removed on
  // 2026-11-23), only this tab's own changes are seen.
  browser.storage?.onChanged?.addListener((changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[AUTH_USERS_TABLE_KEY] : undefined

    if (change !== undefined) {
      setColumns(toAuthUsersTable(change.newValue).columns)
    }
  })
}

function setColumns(next: readonly AuthTableColumn[]): void {
  if (next.length === columns.length && next.every((column, index) => column === columns[index])) {
    return
  }

  columns = next.length === 0 ? NONE : Object.freeze([...next])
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

async function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks

  return locks ? locks.request(AUTH_USERS_TABLE_WRITE_LOCK, task) : task()
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @internal For tests only: resets the state of the module. */
export function resetAuthTableForTest(): void {
  columns = NONE
  isExpanded = false
  isStarted = false
  listeners.clear()
}
