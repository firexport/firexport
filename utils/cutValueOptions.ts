// The cut values setting (2026-12-14). In the results of the Enterprise query editor, long values arrive cut short
// (app.content/firestore/pipelineCells.ts). When the originals are needed (for now, for an export), only the documents
// with cut values are read with the user's Google permission to fill them in
// (app.content/firestore/pipelineOriginals.ts). Before that, a dialog says so and lets the user choose
// (app.content/firestore/CutValuesDialog.tsx). `originals` is what to do with that dialog:
//
// - `ask` (default): the dialog appears every time.
// - `always`: loads the originals without asking. Without the Google permission the dialog does appear (the permission
//   has to be granted).
// - `never`: uses the values cut short without asking.
//
// 'Don’t show again' in the dialog writes the side chosen at that time (`always` or `never`) here. The only place to
// undo it is the `Cut values` section of the toolbar popup's settings view (popup/SettingsView.tsx), where it is saved
// only when Save is clicked. The console tab listens to this place (`watchCutValueOptions`), so that it does not have
// to read at the moment of the export click (the save dialog has to open right after the click,
// app.content/firestore/useApp.tsx).
//
// It is kept in this device's `storage.local`, in the same way as the Display and Gemini settings
// (utils/displayOptions.ts, utils/geminiOptions.ts). **The key name (`cutValueOptions`) and the field name and values
// (`originals`: `ask`, `always`, `never`) are a contract once shipped**: changing them would silently reset the setting
// of everyone who chose one. A failed read and an unknown value give the default, and a failed write throws. **It is
// not part of cloud save**, so it exists only on this device (like the Gemini settings; `CLOUD_BACKUP_SETTINGS_KEYS` in
// utils/cloudBackup.ts).
//
// **When a free user switches the active project, it goes back to the default (`ask`)** (2026-12-15;
// background/google/projectSwitch.ts), because if `always` stayed, the documents of the new active project would be
// read without a dialog. The Gemini settings have been reset along with it since the same day.

export const CUT_VALUE_OPTIONS_KEY = 'cutValueOptions'

export type CutOriginals = 'ask' | 'always' | 'never'

/** The order of the dropdown. The first is the default. */
export const CUT_ORIGINALS: CutOriginals[] = ['ask', 'always', 'never']

export type CutValueOptions = {
  originals: CutOriginals
}

export const DEFAULT_CUT_VALUE_OPTIONS: CutValueOptions = {
  originals: 'ask',
}

/** A known value as it is, otherwise `'ask'`. The stored value and the dropdown's value are read by the same rule. */
export function toCutOriginals(value: unknown): CutOriginals {
  return CUT_ORIGINALS.find((originals) => originals === value) ?? 'ask'
}

export function toCutValueOptions(stored: unknown): CutValueOptions {
  const record = isRecord(stored) ? stored : {}

  return {
    originals: toCutOriginals(record.originals),
  }
}

export function isSameCutValueOptions(a: CutValueOptions, b: CutValueOptions): boolean {
  return a.originals === b.originals
}

export async function readCutValueOptions(): Promise<CutValueOptions> {
  try {
    const stored = await browser.storage.local.get(CUT_VALUE_OPTIONS_KEY)

    return toCutValueOptions(stored?.[CUT_VALUE_OPTIONS_KEY])
  } catch (e) {
    console.log(e)
    return DEFAULT_CUT_VALUE_OPTIONS
  }
}

/**
 * Saves. **Throws on failure.** Fields of the stored value that this build does not know are kept, so that an old build
 * does not delete a field added by a new one (the same as writeDisplayOptions).
 */
export async function writeCutValueOptions(options: CutValueOptions): Promise<void> {
  const stored = (await browser.storage.local.get(CUT_VALUE_OPTIONS_KEY))?.[CUT_VALUE_OPTIONS_KEY]
  const unknown = isRecord(stored) ? stored : {}

  await browser.storage.local.set({ [CUT_VALUE_OPTIONS_KEY]: { ...unknown, ...toCutValueOptions(options) } })
}

/**
 * Listens to what another screen saves (saving in the popup → open console tabs, 'Don’t show again' in one tab → other
 * tabs). Does nothing without `storage.onChanged`.
 */
export function watchCutValueOptions(listener: (options: CutValueOptions) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handle = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[CUT_VALUE_OPTIONS_KEY] : undefined

    if (change !== undefined) {
      listener(toCutValueOptions(change.newValue))
    }
  }

  onChanged.addListener(handle)

  return () => {
    onChanged.removeListener(handle)
  }
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
