import type { MessageHandler } from './type'

// `checkForUpdate`, sent when the version in the toolbar popup header is clicked (2026-11-19). Asks the browser whether
// the store has a new version and, if so, reloads the extension to install it (popup/VersionButton.tsx).
//
// **On `update_available` the new version is already downloaded.** Chrome answers after the check is done, by looking
// at whether there is an "update whose install was delayed". While the extension is running (it is running if the popup
// is open), a downloaded version is not installed right away but delayed. `runtime.reload()` completes that delayed
// install. That is why we do not wait for `onUpdateAvailable`: for an update that is already delayed, the event fired
// long ago. **This was not measured in a real browser.** It is behavior read from the Chromium source; we have never
// received a new version on an install from the store.
//
// **The reload happens here (in the background).** The popup closes when the user clicks anywhere else. If the popup
// waited and then made the call, a popup closed in the meantime would do nothing. The answer is sent first and the
// reload comes `RELOAD_DELAY_MS` later, which gives the popup time to show "Updating" for a moment. The reload closes
// the popup.
//
// **No permission is needed.** The manifest is unchanged. `throttled` means the browser refused checks that come too
// often (Chrome blocks them for a few minutes after the first check).

/** The time from sending the answer to reloading the extension. It gives the popup time to show "Updating". */
export const RELOAD_DELAY_MS = 1200

const STATUSES = ['no_update', 'update_available', 'throttled'] as const

export type UpdateCheckStatus = (typeof STATUSES)[number]

/**
 * Asks whether the store has a new version and, if so, answers and reloads the extension `RELOAD_DELAY_MS` later.
 * Throws on an unknown answer (the popup shows a failure).
 */
export async function checkForUpdate(): Promise<{ status: UpdateCheckStatus; version: string | null }> {
  const result = await browser.runtime.requestUpdateCheck()
  const status = STATUSES.find((known) => known === result?.status)

  if (!status) {
    throw new Error(`unknown update check status: ${String(result?.status)}`)
  }

  if (status === 'update_available') {
    setTimeout(() => {
      browser.runtime.reload()
    }, RELOAD_DELAY_MS)
  }

  return { status, version: typeof result.version === 'string' ? result.version : null }
}

export const updateHandler: MessageHandler = {
  checkForUpdate,
}
