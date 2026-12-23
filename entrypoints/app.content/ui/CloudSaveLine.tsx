import { useState, useSyncExternalStore } from 'react'

import type { CloudBackupEnableFrom } from '../../../utils/cloudBackup'
import { GOOGLE_API_ERRORS, GoogleApiError } from '../../../utils/googleApi'
import { useMessages } from '../../../utils/i18n/current'
import { allowCloudSave, cloudSaveConsent, subscribeCloudSaveConsent } from '../cloudSaveConsent'
import { isUserGesture } from './userGesture'

// The allow row of cloud save (2026-11-04). By design, cloud save is on by default, and when nothing can be saved
// because access was not allowed, the request to allow it appears **in the relevant context**: at the end of the list
// in the quick query box and the panel card (`quick_queries`), and in the export settings dialog (`settings`). Until
// 2026-11-06 it appeared only when this tab's console account turned out to have no consent marker, and it had one line
// saying what goes where and a "Save to cloud" button. What it is now is at the end of this comment.
//
// - The button opens the Google window, **only on a click by the user** (`isUserGesture`, the same wall as the import's
//   connect button). A click by a page script does nothing.
// - When the window is closed (`consent_cancelled`), it stays as is without a message. Other failures are told in one
//   line.
// - Once allowed, it is turned on and the row goes away.
//
// **2026-11-06: a single button.** The row is just [Sign in and remember settings]; the feature name ("Cloud save") and
// "Don't save" were removed. It always appears when this tab's console account is not signed in (cloudSaveConsent.ts).
// It appears again after a sign-out.

export function CloudSaveLine({ from }: { from: Exclude<CloudBackupEnableFrom, 'popup'> }) {
  const t = useMessages().cloudBackup
  const consent = useSyncExternalStore(subscribeCloudSaveConsent, cloudSaveConsent)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  if (!consent.needed) {
    return null
  }

  return (
    <div className="cloud-save-line">
      <button
        type="button"
        className="allow"
        disabled={pending}
        onClick={(event) => {
          if (!isUserGesture(event)) {
            return
          }

          setPending(true)
          setFailed(false)
          allowCloudSave(from)
            .catch((e) => {
              console.log(e)

              if (!(e instanceof GoogleApiError && e.code === GOOGLE_API_ERRORS.consentCancelled)) {
                setFailed(true)
              }

              return true
            })
            .then((enabled) => {
              if (!enabled) {
                setFailed(true)
              }
            })
            .finally(() => setPending(false))
        }}
      >
        {pending ? t.allowing : t.allowButton}
      </button>
      {failed ? <p className="failed">{t.allowFailed}</p> : null}
    </div>
  )
}
