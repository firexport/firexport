import { useEffect, useSyncExternalStore } from 'react'
import type { MouseEvent } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { SchemaTreeIcon, StopIcon } from '../../ui/icons'
import { clockOf, formatTime } from '../chart/labels'
import { stopSchemaScan, useSchemaScan } from '../schema/scan'
import { loadSchema, schemaSignalOf, subscribeSchema } from '../schema/store'

// The **Scan button** (2026-12-16, scripts stage 4). A round icon button to the right of the Gemini field, with the
// same fill as the field and no text. Its name and what it does are in the tooltip (`Scan`, one line on what it does,
// and `24 collections · 14:02` after a scan). Before Google access the name is `Allow access and scan`.
//
// - During a scan it widens to `Scanning 12` (the number of collections found) and ■ (with a spinning border). Pressing
//   it stops the scan, and what was read stays.
// - Dot: at the top right when there are collections seen for the first time after the last scan (`schemaSignalOf` in
//   schema/store.ts). Pressing the button starts a scan and the dot disappears.
// - The error line (`Permission denied`) is the one line below the Gemini field (JsQueryGemini.tsx).

export function JsQueryScan({
  database,
  needsGrant,
  onScan,
}: {
  /** `projects/{p}/databases/{db}`. */
  database: string
  /** Before Google access: the name is `Allow access and scan`. */
  needsGrant: boolean
  /** Pressed. The screen starts it after checking the limit of the Free plan and the access. */
  onScan: (event: MouseEvent<HTMLButtonElement>) => void
}) {
  const t = useMessages()
  const words = t.jsQuery.scan
  const scan = useSchemaScan(database)
  const signal = useSyncExternalStore(
    subscribeSchema,
    () => schemaSignalOf(database),
    () => schemaSignalOf(database),
  )

  // Reads the stored structure, for the dot and the last line of the tooltip. It is only the `storage.local` of this
  // device (not a Firestore read).
  useEffect(() => {
    void loadSchema(database)
  }, [database])

  if (scan.status === 'scanning') {
    return (
      <button
        type="button"
        className="jq-scan scanning"
        aria-label={words.stop}
        onClick={() => {
          stopSchemaScan(database)
        }}
      >
        <span>{words.scanning(scan.found)}</span>
        <span className="jq-scan-stop">
          <span className="ring" aria-hidden="true" />
          <span className="icon">
            <StopIcon />
          </span>
        </span>
      </button>
    )
  }

  const name = needsGrant ? words.grant : words.name
  const last = signal.scan === null ? null : words.last(signal.scan.n, timeOf(t.intl, signal.scan.at))

  return (
    <button type="button" className="jq-scan" aria-label={name} onClick={onScan}>
      <span className="icon">
        <SchemaTreeIcon />
      </span>
      {signal.dot ? <i className="jq-scan-dot" aria-hidden="true" /> : null}
      <span className="jq-tip" role="tooltip">
        <b>{name}</b>
        {words.what}
        {last === null ? null : <span className="last">{last}</span>}
      </span>
    </button>
  )
}

/** When it was scanned: `14:02` if today, otherwise the date and time. */
function timeOf(intl: string, at: number): string {
  return new Date(at).toDateString() === new Date().toDateString() ? clockOf(intl, at) : formatTime(intl, at)
}
