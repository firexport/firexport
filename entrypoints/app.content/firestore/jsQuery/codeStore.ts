import { SCRIPT_CODE_KEY } from '../../../../utils/scriptStorage'

// The content of the script editor: **one last content per database** (2026-12-16, stage 2). It is kept in a single
// `storage.local` entry on this device, as `{ "project/database": { code, at } }`. Saving several under names will be
// added after seeing how it is used.
//
// It is not written on every edit but collected briefly first (`SAVE_DELAY_MS`). When running or leaving the screen,
// `flushJsQueryCode` writes right away. If another tab edits the same database, the last write wins; the screen reads
// it once when it opens.
//
// What was collected is also written when the tab is closed, refreshed or hidden (`flushOnLeave`). There is no time
// then to read what is stored and write it back: the document is gone before the read is answered (measured in Chrome
// 2026-12-17: a read followed by a write is lost, a single write survives). So this holds everything that is stored,
// follows the writes of other tabs (`stored`), and writes right away on top of that.
//
// When a free user changes the active project, the background deletes the key (utils/scriptStorage.ts). This tab hears
// the notification and drops the edits it collected (`resetJsQueryCodeMemory`).
//
// The read-only flag lives here too. **Turning it off lasts only in that tab.** It is a module variable that is not
// saved, and turning it off affects only that database (in another database it is on again, so that nobody moves to a
// production database and runs with it off).

export const JS_QUERY_CODE_KEY = SCRIPT_CODE_KEY

/** Upper limit on the number of databases remembered. Above it, the oldest are deleted first. */
const MAX_DATABASES = 100
/** Written once this much time has passed since the last edit. */
const SAVE_DELAY_MS = 600

type StoredCode = { code: string; at: number }
type StoredCodes = { [key: string]: StoredCode }

/** Edits not written yet. Emptied at the moment they are written to storage. */
const pending = new Map<string, string>()
let timer: ReturnType<typeof setTimeout> | null = null
let writing: Promise<void> = Promise.resolve()
/** Everything that is stored: what was last read or written here, or written by another tab. null if unknown. */
let stored: StoredCodes | null = null
/**
 * How many times the code was cleared because the active project changed. Nothing is written on top of what was read
 * before the clearing.
 */
let resets = 0
let isWatching = false

/**
 * The last content of that database. null if there is none or it could not be read. If there is an edit not written
 * yet, that edit.
 */
export async function loadJsQueryCode(key: string): Promise<string | null> {
  watch()

  const unsaved = pending.get(key)

  if (unsaved !== undefined) {
    return unsaved
  }

  try {
    stored = await readStored()

    return stored[key]?.code ?? null
  } catch (e) {
    console.log(e)
    return null
  }
}

/** Remembers the content of that database. Edits are collected briefly before writing. Does not throw. */
export function saveJsQueryCode(key: string, code: string): void {
  watch()
  pending.set(key, code)
  stopTimer()

  timer = setTimeout(() => {
    timer = null
    void flushJsQueryCode()
  }, SAVE_DELAY_MS)
}

/** Writes the collected edits now. Does not throw. */
export function flushJsQueryCode(): Promise<void> {
  stopTimer()

  if (pending.size === 0) {
    return writing
  }

  const since = resets

  writing = writing
    .then(async () => {
      const base = await readStored()

      // If the code was cleared during the read, nothing is written. Later edits are written in their own turn.
      if (since === resets) {
        await writeOver(base)
      }
    })
    .catch((e) => console.log(e))

  return writing
}

/**
 * When the tab is closed or hidden: if what is stored is known, writes without reading it again (see the header
 * comment).
 */
function flushOnLeave(): void {
  if (pending.size === 0) {
    return
  }

  if (stored === null) {
    void flushJsQueryCode()
    return
  }

  stopTimer()
  writing = Promise.all([writing, writeOver(stored)]).then(
    () => {},
    (e) => console.log(e),
  )
}

/** Writes the collected edits on top of `base`. The write goes out right from the call. */
async function writeOver(base: StoredCodes): Promise<void> {
  // The tab was hidden during the read and the edits were already written.
  if (pending.size === 0) {
    return
  }

  const at = Date.now()
  const codes = { ...base }

  for (const [key, code] of pending) {
    codes[key] = { code, at }
  }

  pending.clear()
  stored = Object.fromEntries(
    Object.entries(codes)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_DATABASES),
  )

  await browser.storage.local.set({ [JS_QUERY_CODE_KEY]: stored })
}

async function readStored(): Promise<StoredCodes> {
  return toStored((await browser.storage.local.get(JS_QUERY_CODE_KEY))?.[JS_QUERY_CODE_KEY])
}

function stopTimer(): void {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
}

/** Listens for leaving the tab and for writes by other tabs. Set up once, at the first read or edit. */
function watch(): void {
  if (isWatching) {
    return
  }

  isWatching = true

  try {
    browser.storage.onChanged.addListener((changes, area) => {
      const change = area === 'local' ? changes[JS_QUERY_CODE_KEY] : undefined

      if (change !== undefined) {
        stored = toStored(change.newValue)
      }
    })
  } catch (e) {
    console.log(e)
  }

  if (typeof window === 'undefined') {
    return
  }

  window.addEventListener('pagehide', () => {
    flushOnLeave()
    // A document revived by going back did not hear what other tabs wrote in the meantime, so what is held is not
    // trusted.
    stored = null
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushOnLeave()
    }
  })
}

/**
 * The active project changed and the stored code was deleted (utils/scriptStorage.ts). Drops the collected edits and
 * deletes once more after this tab's writes finish (so that a write that crossed the deletion does not bring the old
 * code back). Later edits are written after that. Does not throw.
 */
export function resetJsQueryCodeMemory(): Promise<void> {
  stopTimer()
  pending.clear()
  stored = null
  resets += 1
  writing = writing.then(() => browser.storage.local.remove(JS_QUERY_CODE_KEY)).catch((e) => console.log(e))

  return writing
}

function toStored(value: unknown): StoredCodes {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }

  const out: StoredCodes = {}

  for (const [key, item] of Object.entries(value)) {
    if (
      typeof item === 'object' &&
      item !== null &&
      typeof (item as StoredCode).code === 'string' &&
      typeof (item as StoredCode).at === 'number'
    ) {
      out[key] = { code: (item as StoredCode).code, at: (item as StoredCode).at }
    }
  }

  return out
}

/** Databases with read-only turned off (this tab). */
const readOnlyOff = new Set<string>()
const readOnlyListeners = new Set<() => void>()

export function isJsQueryReadOnly(key: string): boolean {
  return !readOnlyOff.has(key)
}

export function setJsQueryReadOnly(key: string, readOnly: boolean): void {
  if (readOnly === isJsQueryReadOnly(key)) {
    return
  }

  if (readOnly) {
    readOnlyOff.delete(key)
  } else {
    readOnlyOff.add(key)
  }

  for (const listener of readOnlyListeners) {
    listener()
  }
}

export function subscribeJsQueryReadOnly(listener: () => void): () => void {
  readOnlyListeners.add(listener)

  return () => {
    readOnlyListeners.delete(listener)
  }
}
