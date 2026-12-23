import { CONSOLE_MISS_MESSAGE_KEY, isConsoleMissPoint } from '../../utils/consoleMiss'
import type { ConsoleMissEdition, ConsoleMissPoint } from '../../utils/consoleMiss'
import type { SaveData } from './type'

// The entry on the content side (see the header comment of utils/consoleMiss.ts). A point calls
// `reportConsoleMiss(...)`, which adds the console language and passes it to the background. The background decides
// whether to send it (consent, once per day). On one page each point is passed on only once, so that messages do not
// pile up when the same response keeps coming. It does not wait and never throws. A failure to pass it on is not logged
// either, so that it does not cover up the point's own log (if any).

const reported = new Set<ConsoleMissPoint>()

export function reportConsoleMiss(
  point: ConsoleMissPoint,
  options: { shape?: string; edition?: ConsoleMissEdition } = {},
): void {
  if (reported.has(point)) {
    return
  }

  reported.add(point)

  try {
    const lang = document.documentElement.lang || undefined

    browser.runtime
      .sendMessage({ type: 'reportConsoleMiss', data: { point, shape: options.shape, edition: options.edition, lang } })
      .catch(() => {})
  } catch {
    // For example a tab that lost its context because the extension was reloaded.
  }
}

/** @internal For tests only. */
export function resetConsoleMissForTest(): void {
  reported.clear()
}

/**
 * What the interceptor (MAIN world) detected: `window.postMessage({ firexportConsoleMiss: { point, shape } })`. This
 * listener has no origin check, so other parties' messages arrive too. That is why only the names of primary points are
 * accepted (not selftest), and the shape is carried only when it is a string.
 */
export const saveConsoleMiss: SaveData = (data) => {
  const miss = data?.[CONSOLE_MISS_MESSAGE_KEY]

  if (miss === null || typeof miss !== 'object') {
    return
  }

  const { point, shape } = miss as { point?: unknown; shape?: unknown }

  if (!isConsoleMissPoint(point)) {
    return
  }

  reportConsoleMiss(point, typeof shape === 'string' ? { shape } : {})
}
