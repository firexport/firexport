// Whether real-time updates are off for this database, judged from the status dot in the bottom bar of the console's
// Data tab (measured and read from the bundle 2026-12-10, firexport-test).
//
// **When it is off, the list values are not drawn** (decided 2026-12-10). Panel view of such a database opens no Listen
// at all and draws the list with GraphQL (`ListDocumentNames`, only IDs). Only the one selected document is read, with
// `documents:batchGet`. There are no values in the cache, so there is nothing to draw.
//
// The bottom bar:
// `div.firestore-data-footer > div.realtime-status-container > fire-refresh-pulse > div.refresh-pulse > div.dot.{fresh|stale|error}`.
// The console sets it with `realtimePulseState = isRealtimeEnabled ? 'fresh' : 'stale'`, so this class is checked, not
// the text (which is translated). If there is no bottom bar at all (a console where that screen is not enabled), the
// console always draws the list with Listen, so it counts as on. While it is first being drawn (the setting has not
// been read yet) it is `stale` for a moment; nothing is drawn during that time, and drawing starts when it turns on.

const PULSE_DOT = '.firestore-data-footer .realtime-status-container fire-refresh-pulse .dot'

/**
 * How often to check the bottom bar again (ms). The setting is changed outside this console (the GCP console, gcloud),
 * so it is rare, and when it changes the console redraws the Data tab.
 */
const POLL_MS = 500

export function isRealtimeOff(): boolean {
  return document.querySelector(PULSE_DOT)?.classList.contains('stale') === true
}

/** The shape that React's `useSyncExternalStore` takes as is. The value is read with `isRealtimeOff`. */
export function subscribeRealtime(listener: () => void): () => void {
  const id = setInterval(listener, POLL_MS)

  return () => {
    clearInterval(id)
  }
}
