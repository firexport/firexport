import { requestCloudBackup } from '../../utils/cloudBackup'
import type { CloudBackupEnableFrom } from '../../utils/cloudBackup'

// The state of the sign-in row (the allow notice of 2026-11-04, the sign-in row since 2026-11-06). It is this tab's
// console account and whether that account is not signed in, from the visit response and storage changes (written by
// cloudBackupVisit.ts). The sign-in row (ui/CloudSaveLine.tsx) appears based on it, and on a click `allowCloudSave`
// sends `cloudBackupAllow` (a window). The "Don't save" of 2026-11-04 to 11-06 (`declineCloudSave`) was removed.
// Why it is separate from the visit module: the sign-in row appears in the quick query box, the panel card and the
// export settings dialog (both Firestore and Authentication), and those UIs must not pull in the visit's toast, quick
// query writes and account meta reading. The tests of those UIs only have to deal with this small module.

export type CloudSaveConsent = { account: string | null; needed: boolean }

let consent: CloudSaveConsent = { account: null, needed: false }
const listeners = new Set<() => void>()
let onAllowed: (() => void) | null = null

/**
 * Records a visit response or a storage change. Does nothing if the value is the same (so that subscribers do not
 * redraw; storage changes on every upload).
 */
export function setCloudSaveConsent(next: CloudSaveConsent): void {
  if (next.account === consent.account && next.needed === consent.needed) {
    return
  }

  consent = next

  for (const listener of listeners) {
    listener()
  }
}

/**
 * The current state of the sign-in row (used by React's `useSyncExternalStore`; it is the same object until it
 * changes).
 */
export function cloudSaveConsent(): CloudSaveConsent {
  return consent
}

export function subscribeCloudSaveConsent(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * What to do after it is allowed and turned on: the visit module registers a handler that sends that tab's visit again,
 * so that the project is pulled.
 */
export function setCloudSaveAllowedHandler(handler: () => void): void {
  onAllowed = handler
}

/**
 * "Sign in and remember settings" of the sign-in row (2026-11-06; before that "Sign in", and before 11-06 "Save to
 * cloud"). The caller first checks that it is a click by the user (`isUserGesture`). The Google window opens, and if
 * the user allows access it is turned on; then the notice is cleared and `onAllowed` is called. true if it was turned
 * on. Throws if the window is closed (`google_api_consent_cancelled`).
 */
export async function allowCloudSave(from: Exclude<CloudBackupEnableFrom, 'popup'>): Promise<boolean> {
  const account = consent.account

  if (account === null) {
    return false
  }

  const { enabled } = await requestCloudBackup('cloudBackupAllow', { account, from })

  if (enabled) {
    setCloudSaveConsent({ account, needed: false })
    onAllowed?.()
  }

  return enabled
}
