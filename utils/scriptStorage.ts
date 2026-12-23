// What scripts keep in this device's `storage.local` (2026-12-16): per database, the last code (`scriptCode`,
// app.content/firestore/jsQuery/codeStore.ts) and the structure (keys with the `scriptSchema:` prefix and
// `scriptSchemaIndex`, app.content/firestore/schema/store.ts). The key names are a contract.
//
// **When a free user changes the active project, both are deleted** (2026-12-16: the structure saved by scans and the
// last code; background/google/projectSwitch.ts). An open console tab holds in memory what it has not written yet (the
// collected structure, edited code) and what it has read, so if that tab writes after the deletion, the earlier data
// comes back. So the deletion records the time in `scriptResetAt`. The tab listens for that change
// (`subscribeScriptReset`), empties its memory, and deletes once more when its own write is finished, so that nothing
// remains even if the deletion and the tab's write crossed (it read, the deletion ran, then it wrote).

export const SCRIPT_CODE_KEY = 'scriptCode'
export const SCRIPT_SCHEMA_KEY_PREFIX = 'scriptSchema:'
export const SCRIPT_SCHEMA_INDEX_KEY = 'scriptSchemaIndex'
/** When it was last cleared (milliseconds): this is what open tabs listen to. */
export const SCRIPT_RESET_KEY = 'scriptResetAt'

/** Deletes all saved structures (of every database). **Throws on failure.** */
export async function removeStoredScriptSchemas(): Promise<void> {
  const stored = await browser.storage.local.get(null)
  const keys = Object.keys(stored ?? {}).filter(
    (key) => key.startsWith(SCRIPT_SCHEMA_KEY_PREFIX) || key === SCRIPT_SCHEMA_INDEX_KEY,
  )

  if (keys.length > 0) {
    await browser.storage.local.remove(keys)
  }
}

/**
 * Deletes the last code and all structures and notifies the open tabs. **Throws on failure**: then the active project
 * is not changed.
 */
export async function clearScriptStorage(now = Date.now()): Promise<void> {
  await browser.storage.local.remove(SCRIPT_CODE_KEY)
  await removeStoredScriptSchemas()
  await browser.storage.local.set({ [SCRIPT_RESET_KEY]: now })
}

/** Listens for the notification that it was cleared (console tabs). Returns the function that stops listening. */
export function subscribeScriptReset(listener: () => void): () => void {
  const onChanged = (changes: { [key: string]: unknown }, area: string) => {
    if (area === 'local' && SCRIPT_RESET_KEY in changes) {
      listener()
    }
  }

  browser.storage.onChanged.addListener(onChanged)

  return () => {
    browser.storage.onChanged.removeListener(onChanged)
  }
}
