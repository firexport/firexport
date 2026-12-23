import {
  CLOUD_BACKUP_KEY,
  hasCloudBackup,
  isProjectId,
  itemIdOf,
  requestCloudBackup,
  toCloudBackupState,
} from '../../utils/cloudBackup'
import type { CloudBackupPull } from '../../utils/cloudBackup'
import { getMessages } from '../../utils/i18n/current'
import { mergeQuickQueries } from '../../utils/quickQuery'
import { showCloudBackupToast } from './cloudBackupToast'
import { cloudSaveConsent, setCloudSaveAllowedHandler, setCloudSaveConsent } from './cloudSaveConsent'
import { readAccountUserId } from './firestore/identity'

// The visit of cloud save (2026-11-03). It tells the background the (project, console account) that the console tab is
// looking at.
// The background records it as "which email path the quick queries of that project go to" (a quick query item has no
// account). It is recorded even when cloud save is off, so that when it is turned on it is already known which project
// belongs to which account.
//
// - It is called in the same place as `page_view` (the first line of `onUrlChanged` in index.ts, before waiting for the
//   gate). In the Chrome console's app shell the account meta is not empty at that moment (2026-11-03). It is empty
//   only on Google error pages and invitation acceptance pages, and then nothing is sent. It is not filled in with a
//   stored account instead (some error pages pass the URL gate).
// - The project is taken from **this tab's `location`**. During a prerender, the background's `sender.tab.url` pointed
//   to the previous page.
// - In a prerendered document it waits until the document becomes visible: the user may never open that page.
// - It does not send again when (project, account, whether it is a Firestore screen) are the same as before in the same
//   tab.
// - Nothing received over the window bridge is included; only this tab's address and the meta are.
//
// **Pull (same day)**: when the response carries `pull` (this install has never pulled that project and there are
// remote items missing locally, or the probe of a new install turned the backup on), it adds the items locally inside
// the write lock of the quick queries (`mergeQuickQueries`), reports with `cloudBackupPulled`, and then shows one
// toast. A pull is requested only on a Firestore screen of that project (`firestore`); the probe runs on any project
// screen.
//
// **2026-11-04 (on by default)**: the probe became the automatic turn-on, and the `consentNeeded` of the response
// (`signInNeeded` since 11-06) is kept in this tab's small store (cloudSaveConsent.ts). The sign-in row at the end of
// the quick query list and in the export settings dialog (ui/CloudSaveLine.tsx) appears based on it, and a click sends
// `cloudBackupAllow` (a window). Once turned on, this tab's visit is sent again so that the project is pulled right
// away.
//
// **2026-11-06: the sign-in row** (always shown when not signed in). The response is `signInNeeded` (that account is
// not signed in, whatever the reason). When a sign-in or sign-out happens elsewhere (a write feature's dialog, the
// popup, another tab), the row is updated from the storage change (`accounts` of `cloudBackup`) without waiting for a
// visit. No visit is sent for it (that key changes on every upload).

let lastSent: string | null = null
/**
 * Whether the sign-in row is known to be possible in this build: a visit asked for the row, or that account was signed
 * in (signing in goes through a window).
 */
let canSignIn = false

setCloudSaveAllowedHandler(() => {
  lastSent = null
  sendCloudBackupVisit(new URL(location.href))
})

/**
 * Follows sign-in and sign-out through storage changes. The console tab calls it once (index.ts). It does nothing if
 * the build has no cloud save. Returns a function that stops listening.
 */
export function watchCloudSaveSignIn(): () => void {
  if (!hasCloudBackup()) {
    return () => {}
  }

  const onChanged = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => {
    const change = changes[CLOUD_BACKUP_KEY]
    const { account } = cloudSaveConsent()

    if (areaName !== 'local' || change === undefined || account === null) {
      return
    }

    const signedIn = toCloudBackupState(change.newValue).accounts.includes(account)

    if (signedIn || toCloudBackupState(change.oldValue).accounts.includes(account)) {
      canSignIn = true
    }

    setCloudSaveConsent({ account, needed: canSignIn && !signedIn })
  }

  browser.storage.onChanged.addListener(onChanged)

  return () => browser.storage.onChanged.removeListener(onChanged)
}

export function sendCloudBackupVisit(url: URL): void {
  if (!hasCloudBackup()) {
    return
  }

  if ((document as Document & { prerendering?: boolean }).prerendering) {
    document.addEventListener('prerenderingchange', () => sendCloudBackupVisit(new URL(location.href)), { once: true })
    return
  }

  const project = consoleProjectOf(url)
  const account = readAccountUserId()

  if (project === null || account === null) {
    return
  }

  const firestore = isFirestorePage(url)
  const key = `${project} ${account} ${firestore}`

  if (key === lastSent) {
    return
  }

  lastSent = key
  requestCloudBackup('cloudBackupVisit', { project, account, firestore })
    .then(async (response) => {
      const needed = response.signInNeeded === true

      canSignIn ||= needed
      setCloudSaveConsent({ account, needed })

      if (response.pull) {
        await applyPull(response.pull)
      }
    })
    .catch((e) => {
      // INFO: If it could not be sent, it is sent again on the next navigation.
      lastSent = null
      console.log(e)
    })
}

/**
 * Adds the pulled items inside the lock, reports them, and then shows the toast. If adding fails, nothing is reported;
 * the background pulls that project again on the next visit.
 */
async function applyPull(pull: CloudBackupPull): Promise<void> {
  const added = pull.items.length > 0 ? await mergeQuickQueries(pull.items) : 0

  if (pull.items.length > 0) {
    const ids = pull.items.map(itemIdOf).filter((id): id is string => id !== null)

    await requestCloudBackup('cloudBackupPulled', { project: pull.project, account: pull.account, ids })
  }

  const t = getMessages().cloudBackup

  if (pull.started !== null && added > 0) {
    await showCloudBackupToast(t.restoredAndOn(added))
  } else if (pull.started === 'restored') {
    await showCloudBackupToast(t.turnedOn)
  } else if (pull.started === 'created') {
    await showCloudBackupToast(t.startedSaving)
  } else if (added > 0) {
    await showCloudBackupToast(t.restored(added))
  }
}

/**
 * The `{p}` of `/project/{p}/…` in a console URL (including the multi-account prefix `/u/1/`). null if it is missing or
 * not shaped like a project ID.
 */
export function consoleProjectOf(url: URL): string | null {
  const segments = url.pathname.split('/')
  const at = segments.indexOf('project')
  const raw = at === -1 ? undefined : segments[at + 1]

  if (!raw) {
    return null
  }

  try {
    const project = decodeURIComponent(raw)

    return isProjectId(project) ? project : null
  } catch {
    return null
  }
}

/** Whether it is a Firestore screen of that project (`/project/{p}/firestore…`), which is where quick queries live. */
export function isFirestorePage(url: URL): boolean {
  const segments = url.pathname.split('/')
  const at = segments.indexOf('project')

  return at !== -1 && segments[at + 2] === 'firestore'
}
