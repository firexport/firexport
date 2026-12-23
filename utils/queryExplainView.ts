// **How query explain is viewed** (2026-10-23): the user chooses.
//
// The console's code block in the "Query explain" tab (query builder and Enterprise query editor) can be viewed in
// three ways: Raw (as in the console, the default) · Split (the summary card above the raw output) · Visual (only the
// summary card). It is chosen with the select button attached to the left of the code block's copy button
// (firestore/ExplainViewSelect.tsx). The idea comes from the way Mermaid blocks in Notion offer code · split · preview.
//
// **It is a choice of this device**: `storage.local` (like exportOptions.ts and the setting of readMeter.ts that hides
// its tab). Every query explain in every console tab follows this value, and when it is changed in another tab they
// follow through `storage.onChanged` without a refresh. For the default (Raw) **the key is removed**: having no key is
// the default. The key name and the values are a contract from the moment they ship.

export const QUERY_EXPLAIN_VIEWS = ['raw', 'split', 'visual'] as const

/**
 * `raw` Raw (as in the console) · `split` Split (summary card above, raw output below) · `visual` Visual (only the
 * summary card).
 */
export type QueryExplainView = (typeof QUERY_EXPLAIN_VIEWS)[number]

export const QUERY_EXPLAIN_VIEW_KEY = 'queryExplainView'

export const DEFAULT_QUERY_EXPLAIN_VIEW: QueryExplainView = 'raw'

/**
 * Stored value → view. Unknown and missing values are the default (Raw): failing to read it does not change the console
 * screen.
 */
export function toQueryExplainView(value: unknown): QueryExplainView {
  return (QUERY_EXPLAIN_VIEWS as readonly unknown[]).includes(value)
    ? (value as QueryExplainView)
    : DEFAULT_QUERY_EXPLAIN_VIEW
}

/** The view of this device. The default if the read fails. */
export async function readQueryExplainView(): Promise<QueryExplainView> {
  try {
    const stored = await browser.storage.local.get(QUERY_EXPLAIN_VIEW_KEY)

    return toQueryExplainView(stored?.[QUERY_EXPLAIN_VIEW_KEY])
  } catch (e) {
    console.log(e)
    return DEFAULT_QUERY_EXPLAIN_VIEW
  }
}

/**
 * Chooses a view. For the default the key is removed. **Throws if the write fails**, and the caller puts the screen
 * back.
 */
export async function setQueryExplainView(view: QueryExplainView): Promise<void> {
  if (view === DEFAULT_QUERY_EXPLAIN_VIEW) {
    await browser.storage.local.remove(QUERY_EXPLAIN_VIEW_KEY)
  } else {
    await browser.storage.local.set({ [QUERY_EXPLAIN_VIEW_KEY]: view })
  }
}

/**
 * Notifies when the value changes (also when it was chosen in another tab). Calling the returned function stops
 * listening.
 */
export function watchQueryExplainView(listener: (view: QueryExplainView) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handler = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[QUERY_EXPLAIN_VIEW_KEY] : undefined

    if (change) {
      listener(toQueryExplainView(change.newValue))
    }
  }

  onChanged.addListener(handler)

  return () => {
    onChanged.removeListener(handler)
  }
}
