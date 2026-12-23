import { DISPLAY_OPTIONS_KEY, toDisplayOptions } from '../../../utils/displayOptions'
import type { PopupTheme } from '../../../utils/displayOptions'
import { EXPORT_OPTIONS_KEY, toExportOptions } from '../../../utils/exportOptions'
import { QUICK_QUERIES_KEY, toQuickQueries } from '../../../utils/quickQuery'
import type { CsvDelimiter, JsonLayout, ReferenceFormat, TimestampFormat } from '../../../utils/exportOptions'
import { READ_METER_TAB_HIDDEN_KEY } from '../../../utils/readMeter'
import { setProfile } from '../api/mixpanel.api'
import { isTechnicalDataAllowed } from '../dataCollection'
import { LICENSE_WATCH_KEYS } from '../../../utils/pass'
import { DEV_ADVANCED_KEY, DEV_BASIC_KEY, readDevAdvancedLicense, readDevBasicStub } from '../devLicense'
import { getInstallRecord } from '../identity'
import { gateLicense, judgeNow, toStoredLicense } from '../licenseStore'

// Puts **the state a user has set up now** on the Mixpanel profile (2026-09-28). Events say "what was done then"; this
// says "how things are set up now": is the read meter tab hidden, are export settings on. Mixpanel joins profiles with
// events at query time, so any report can be broken down by these values (they are the values of **now**, not of then).
//
// **It reads from this device's storage.** The state is written in several places (the console tab, the popup, the read
// meter page), and none of them calls this module: the background listens to `storage.onChanged` (index.ts), and when
// one of the keys below changes, it collects changes briefly, reads and sends. This keeps the contract that the popup's
// settings view sends no message to the background. It also looks once on install, on update and on browser start, so
// installs from before this release are filled in the moment they are updated.
//
// **It sends only when something changed.** The shape last sent is kept in `PROFILE_SENT_KEY` together with the install
// ID, and if the state read is the same, no request is made. When it does send, it `$set`s **everything**, not only the
// changed fields: writing the same value again does no harm, and if an earlier request was lost somewhere, it is made
// up for here. If the send is not ok, nothing is recorded and the next trigger sends it again (the same rule as
// `noteEmail` in identity.ts).
//
// It sends **`$ignore_time`**, so that the requests all installs send at once on an update do not turn the profiles'
// Last Seen into "now".
//
// **It carries only on/off states and chosen values.** For the license it looks only at whether there is one; the key
// is not included. If technical data was denied in Firefox, nothing is sent (dataCollection.ts, D-7). From 2026-09-28
// to 10-23 it also carried the number of query history items (`query_history_count`) and the number of starred ones
// (`query_history_starred`); they were dropped when that feature was removed (without an `$unset`, so profiles already
// sent keep the last value). Since the same day it carries the **number** of quick queries (`quick_query_count`),
// without names, fields or values. Until 2026-12-14 it also carried whether the Panel view hint was dismissed
// (`panel_hint_dismissed`), dropped when the hint was removed (without an `$unset`).

/**
 * The state put on the profile. **The key names are a contract the moment they go out**: if one is changed, the old
 * name stays frozen in Mixpanel.
 *
 * `plan` has the same meaning as the `plan` of events (`basic`/`advanced`: whether a license is stored; the same check
 * as useApp.tsx in the console tab). `setting_*` are settings the user chose. They mean something different from
 * `csv_flatten`, `json_layout` and `document_path` of the events (whether it **was applied** to that file), so the
 * names are different.
 */
export type ProfileState = {
  plan: 'basic' | 'advanced'
  /** Export setting: flattens maps and arrays into columns in CSV (`flattenCsv` in utils/exportOptions.ts). */
  setting_csv_flatten: boolean
  /** Export setting: the cell delimiter of CSV (`csvDelimiter` as is: `'comma' | 'semicolon'`, 2026-10-10). */
  setting_csv_delimiter: CsvDelimiter
  /** Export setting: adds the `Document Path` column (`documentPath`). */
  setting_document_path: boolean
  /**
   * Export setting: adds the `Create Time` and `Update Time` columns (`documentTimes`, 2026-10-10). It is the chosen
   * value: on basic it is not applied to the file even when on (`document_times` of the events tells that).
   */
  setting_document_times: boolean
  /**
   * Export setting: the shape `Export to JSON` produces (`jsonLayout` as is: `'array'` is `.json`, `'lines'` is
   * `.jsonl`, 2026-10-08).
   */
  setting_json_layout: JsonLayout
  /**
   * Export settings: the two value formats (2026-10-10; `timestampFormat` and `referenceFormat` as is). They are the
   * chosen values: on basic they are not applied to the file even when chosen (`timestamp_format` and
   * `reference_format` of the events tell that).
   */
  setting_timestamp_format: TimestampFormat
  setting_reference_format: ReferenceFormat
  /**
   * Export setting: type-preserving JSON (`jsonTypes`, 2026-10-14). It is the chosen value: it is not applied on basic,
   * to CSV, or to results of MongoDB compatibility (`json_types` of the events tells that).
   */
  setting_json_types: boolean
  /**
   * Whether the `Console usage` tab (`Read meter` until 2026-12-11) at the end of the Firestore tab row is hidden
   * (`readMeterTabHidden` in utils/readMeter.ts).
   */
  setting_read_meter_tab_hidden: boolean
  /**
   * Display setting: the theme of the popup and the read meter page (`popupTheme` in utils/displayOptions.ts,
   * 2026-11-20).
   */
  setting_popup_theme: PopupTheme
  /**
   * Display setting: whether the Firexport logo inside the console is hidden (`hideLogo` in utils/displayOptions.ts,
   * 2026-11-20).
   */
  setting_logo_hidden: boolean
  /**
   * The number of quick queries on this device, summed over all projects (utils/quickQuery.ts, 2026-10-23). Free users
   * can create up to 1 (3 until 2026-11-17).
   */
  quick_query_count: number
}

/** The state last sent, shaped `{ id: install ID, state }`. If the install record changes, it is sent again. */
export const PROFILE_SENT_KEY = 'analyticsProfile'

/** The keys listened to in `storage.local`. The dev stub is not used in prod, but listening to it does no harm. */
export const PROFILE_LOCAL_KEYS: readonly string[] = [
  EXPORT_OPTIONS_KEY,
  READ_METER_TAB_HIDDEN_KEY,
  DISPLAY_OPTIONS_KEY,
  QUICK_QUERIES_KEY,
  DEV_ADVANCED_KEY,
  DEV_BASIC_KEY,
]

/**
 * The keys listened to in `storage.sync`: where the license is (message/license.message.ts). Since 2026-10-07 also the
 * fields of the 5-pass pack (variant, start, expiry): `plan` is the same verdict as the gate of the console tab (basic
 * once the pass has ended, utils/pass.ts). The verdict is made again only when these keys change and on install, update
 * and start, so after a pass ends the profile stays advanced until the next trigger (the value is the one "last seen",
 * not "now"; see the header comment).
 */
export const PROFILE_SYNC_KEYS: readonly string[] = LICENSE_WATCH_KEYS

/**
 * How long to wait before sending after a watched key changed. It collects writes in quick succession (changing several
 * settings in a row) into one.
 */
export const PROFILE_SYNC_DELAY_MS = 2_000

/**
 * Turns the stored values into the state. A pure function. Unknown shapes are read as defaults (off, 0), exactly as in
 * each module's own reading rules.
 */
export function toProfileState(
  local: { [key: string]: unknown },
  sync: { [key: string]: unknown },
  devAdvanced: boolean,
  /** The "now" (epoch ms) used for the pass verdict. Not used if it is not a pass key. */
  now: number = Date.now(),
): ProfileState {
  const exportOptions = toExportOptions(local[EXPORT_OPTIONS_KEY])
  const displayOptions = toDisplayOptions(local[DISPLAY_OPTIONS_KEY])
  const stored = toStoredLicense(sync)
  // INFO: The same verdict as the gate of the console tab (gateLicense in licenseStore.ts): if it is not a pass key, it
  // is simply "are there a key and an instance".
  const hasLicense = stored !== null && gateLicense(stored, now) !== null

  return {
    plan: devAdvanced || hasLicense ? 'advanced' : 'basic',
    setting_csv_flatten: exportOptions.flattenCsv,
    setting_csv_delimiter: exportOptions.csvDelimiter,
    setting_document_path: exportOptions.documentPath,
    setting_document_times: exportOptions.documentTimes,
    setting_json_layout: exportOptions.jsonLayout,
    setting_timestamp_format: exportOptions.timestampFormat,
    setting_reference_format: exportOptions.referenceFormat,
    setting_json_types: exportOptions.jsonTypes,
    setting_read_meter_tab_hidden: local[READ_METER_TAB_HIDDEN_KEY] === true,
    setting_popup_theme: displayOptions.popupTheme,
    setting_logo_hidden: displayOptions.hideLogo,
    quick_query_count: toQuickQueries(local[QUICK_QUERIES_KEY]).length,
  }
}

/** Whether one `storage.onChanged` touched a key this module listens to. */
export function touchesProfile(changes: { [key: string]: unknown }, areaName: string): boolean {
  const keys = areaName === 'local' ? PROFILE_LOCAL_KEYS : areaName === 'sync' ? PROFILE_SYNC_KEYS : []

  return keys.some((key) => key in changes)
}

function isSameState(a: ProfileState, b: ProfileState): boolean {
  return (Object.keys(a) as (keyof ProfileState)[]).every((key) => a[key] === b[key])
}

async function readProfileState(): Promise<ProfileState> {
  const [local, sync, devLicense, devBasic, now] = await Promise.all([
    browser.storage.local.get([...PROFILE_LOCAL_KEYS]),
    browser.storage.sync.get([...PROFILE_SYNC_KEYS]),
    readDevAdvancedLicense(),
    readDevBasicStub(),
    judgeNow(),
  ])

  // INFO: With the basic stub (dev only) the console tab is basic, so plan is basic too, without looking at the license
  // fields (devLicense.ts).
  return devBasic
    ? toProfileState(local ?? {}, {}, false, now)
    : toProfileState(local ?? {}, sync ?? {}, devLicense !== null, now)
}

async function readSent(): Promise<{ id: string; state: ProfileState } | null> {
  const { [PROFILE_SENT_KEY]: sent } = await browser.storage.local.get(PROFILE_SENT_KEY)

  if (typeof sent !== 'object' || sent === null) {
    return null
  }

  const { id, state } = sent as { id?: unknown; state?: unknown }

  return typeof id === 'string' && typeof state === 'object' && state !== null
    ? { id, state: state as ProfileState }
    : null
}

/**
 * Reads once, and if it differs, sends and records it. Does not throw: a failure stays unrecorded, so the next trigger
 * sends it again.
 */
async function syncOnce(): Promise<void> {
  try {
    if (!(await isTechnicalDataAllowed())) {
      return
    }

    // If storage cannot be read, it throws here: sending defaults without knowing would overwrite the profile of
    // someone who turned things on with off.
    const [record, state, sent] = await Promise.all([getInstallRecord(), readProfileState(), readSent()])

    if (sent !== null && sent.id === record.id && isSameState(sent.state, state)) {
      return
    }

    const ok = await setProfile({ distinctId: record.id, operator: '$set', profile: state, ignoreTime: true })

    if (ok) {
      await browser.storage.local.set({ [PROFILE_SENT_KEY]: { id: record.id, state } })
    }
  } catch (e) {
    console.log(e)
  }
}

let inflight: Promise<void> | undefined
let dirty = false

/**
 * Syncs the current state to the profile. Only one runs at a time: if it is called while running, it reads once more
 * after it finishes. If two overlapped, the request with the old state read first could arrive later and overwrite the
 * new state (the same shape as flush in queue.ts). Does not throw.
 */
export function syncProfile(): Promise<void> {
  if (inflight) {
    dirty = true
    return inflight
  }

  inflight = (async () => {
    try {
      do {
        dirty = false
        await syncOnce()
      } while (dirty)
    } finally {
      inflight = undefined
    }
  })()

  return inflight
}

let scheduled: ReturnType<typeof setTimeout> | undefined

/**
 * Runs syncProfile after `PROFILE_SYNC_DELAY_MS`. Does nothing if one is already scheduled. If the worker dies before
 * that, the next trigger (the next change, a browser start) sends it: what has been sent is in storage, so all that is
 * lost is time.
 */
export function scheduleProfileSync(): void {
  if (scheduled) {
    return
  }

  scheduled = setTimeout(() => {
    scheduled = undefined
    syncProfile().catch((e) => console.log(e))
  }, PROFILE_SYNC_DELAY_MS)
}
