import { AUTH_USERS_TABLE_KEY, AUTH_USERS_TABLE_WRITE_LOCK } from '../../../utils/authUsersTable'
import { DEFAULT_CUT_VALUE_OPTIONS, writeCutValueOptions } from '../../../utils/cutValueOptions'
import { DEFAULT_DISPLAY_OPTIONS, writeDisplayOptions } from '../../../utils/displayOptions'
import { DEFAULT_EXPORT_OPTIONS, writeExportOptions } from '../../../utils/exportOptions'
import { turnOnAllFeatures } from '../../../utils/featureSwitches'
import { DEFAULT_GEMINI_OPTIONS, writeGeminiOptions } from '../../../utils/geminiOptions'
import { LIST_FIELDS_KEY, LIST_FIELDS_WRITE_LOCK } from '../../../utils/listFields'
import { DEFAULT_QUERY_EXPLAIN_VIEW, setQueryExplainView } from '../../../utils/queryExplainView'
import { removeQuickQueriesExcept } from '../../../utils/quickQuery'
import { clearReadMeterSessions } from '../../../utils/readMeter'
import { clearScriptStorage } from '../../../utils/scriptStorage'
import { requestCloudPurgeExcept } from '../cloudBackup/engine'

// What it costs a free user to change the active project (2026-11-20): both quick queries and settings are deleted. The
// popup warns before every change (popup/AccountView.tsx), and `googleFreeProjectSet` in the background calls this
// **before** changing (message/google.message.ts), so if the deletion fails, the project does not change.
//
// - **All quick queries outside the new active project** (`removeQuickQueriesExcept`). On 2026-11-20 only those of the
//   previous project were deleted; since 2026-12-13 those of other projects are deleted too. Those of the new active
//   project stay, since it is not an "other" project. **What cloud save keeps in Firestore is deleted too**
//   (2026-11-20): for every account that has it on, the documents of `backups/{account}/projects/*` outside the new
//   active project are removed (`requestCloudPurgeExcept` records it in the state, and the reconcile reads the remote
//   list and deletes them; without a network, the next reconcile does).
// - **Settings**: all six keys that cloud save uploads as "settings" (`CLOUD_BACKUP_SETTINGS_KEYS` in
//   utils/cloudBackup.ts). The export settings, the query insights view, the hidden state of the read meter tab, and
//   the display settings (popup theme and hiding the logo in the console, 2026-11-20) are written with the same setters
//   as the UI's reset to defaults and restore (including deleting the key when the value is the default). The fields
//   shown in the Panel view list (2026-12-10, utils/listFields.ts) and the columns of the Authentication user table
//   (2026-12-10, utils/authUsersTable.ts) were kept until 2026-12-13, and since that day their keys are deleted
//   outright: for those two, having no key when nothing is selected is the default. They are deleted inside the same
//   Web Lock as the writes of console tabs. The settings document is written whole, so the next upload sets the remote
//   settings to the defaults too.
// - **The cut values setting** (utils/cutValueOptions.ts), reset since 2026-12-15. It is not one of the settings keys
//   of cloud save and only exists on this device, but it is reset as well: left at `always`, it would read documents of
//   the new active project without a dialog. The default (`ask`) is written with the same setter as Save in the popup.
//   Open console tabs listen to that key and follow at once (app.content/firestore/useCutOriginals.ts).
// - **The Gemini setting** (automatic sending, utils/geminiOptions.ts), reset since 2026-12-15. This too only exists on
//   this device. Only with this one reset do the popup's warning ("Changing the active project deletes your settings.")
//   and the privacy text hold without exception: every setting in the popup's settings view is now reset. The default
//   (off) is written with the same setter as Save in the popup. The quick query form reads it on every question, so it
//   follows at once. **The mark that "Send questions automatically?" was asked (`GEMINI_AUTO_SEND_ASKED_KEY`) stays**,
//   because it is not a setting. The place to turn it back on is the popup settings.
// - **Features turned off** (2026-12-20, utils/featureSwitches.ts): by the same rule (every popup setting is reset) all
//   are turned on. They only exist on this device. Hiding the Console usage tab is part of them. It is the same
//   function as "Turn all on" in the popup, so open console tabs follow at once.
// - **Console usage**: all records on this device (2026-12-13; see "Free: the active project only" in the header
//   comment of utils/readMeter.ts). The free plan only counts the active project, so almost all of it belongs to the
//   previous project, and what other projects had accumulated before that goes with it. It only exists on this device,
//   so there is nothing to delete in the cloud. Open console tabs hear that the decision changed and drop the previous
//   project's numbers from their memory (app.content/firestore/readMeter.ts).
// - **The last code and structure of scripts**, for all databases (2026-12-16; utils/scriptStorage.ts). They only exist
//   on this device. Open console tabs hear the notification, clear what they hold in memory and put the editor back to
//   its initial content.

/**
 * Deletes the quick queries outside the new active project (`next`), the console usage, and the code and structure of
 * scripts, and resets the settings to the defaults. Returns the number of quick queries deleted. **Throws on failure.**
 */
export async function resetForProjectSwitch(next: string): Promise<number> {
  const removed = await removeQuickQueriesExcept(next)

  await requestCloudPurgeExcept(next)

  await writeExportOptions(DEFAULT_EXPORT_OPTIONS)
  await setQueryExplainView(DEFAULT_QUERY_EXPLAIN_VIEW)
  await turnOnAllFeatures()
  await writeDisplayOptions(DEFAULT_DISPLAY_OPTIONS)
  await removeUnderLock(LIST_FIELDS_WRITE_LOCK, LIST_FIELDS_KEY)
  await removeUnderLock(AUTH_USERS_TABLE_WRITE_LOCK, AUTH_USERS_TABLE_KEY)
  await writeCutValueOptions(DEFAULT_CUT_VALUE_OPTIONS)
  await writeGeminiOptions(DEFAULT_GEMINI_OPTIONS)
  await clearReadMeterSessions()
  await clearScriptStorage()

  return removed
}

/**
 * Deletes the key inside the same Web Lock as the read-modify-write of console tabs; if they overlapped, a tab would
 * write the previous value back. Without Web Locks (tests on Node 22) it just deletes.
 */
async function removeUnderLock(lock: string, key: string): Promise<void> {
  const remove = () => browser.storage.local.remove(key)
  const locks = globalThis.navigator?.locks

  await (locks ? locks.request(lock, remove) : remove())
}
