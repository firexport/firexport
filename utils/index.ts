import type { FeedbackDraft } from './feedback'
import type { PassCheck, PassInfo } from './pass'

/**
 * The license given by the background (background/licenseStore.ts). `licenseKeyId` is the numeric ID of the key at Lemon
 * Squeezy, null when it is not known (a key stored by an old version, until its next validation). Nothing can be
 * activated with it, so events carry it instead of the key (`licenseProps` below).
 *
 * The three below exist only on 5-pass keys (2026-10-07). When the pass ends, the console tab drops to Basic
 * (app.content/licenseGate.ts).
 * - `endsAt`: the end time (epoch ms, wall clock).
 * - `remainingMs`: the time left from the "now" decided by the background (the Date of LS comes first) until the end.
 * - `deadline`: the end by the receiving side's `performance.now()`. The request functions below write it from
 *   `remainingMs` the moment they receive it (`withDeadline`). It does not move when the wall clock is turned back, so
 *   an open tab cannot go past 72 hours by turning back the device clock.
 */
export type GatedLicense = {
  licenseKey: string
  instanceId: string
  licenseKeyId: number | null
  endsAt?: number
  remainingMs?: number
  deadline?: number
}

/**
 * What the `export` event says about the license (2026-12-23; before that it carried the key and the activation ID).
 * - `licensed`: whether there is a license that can be used now. A pass that has ended gives false.
 * - `license_id`: `licenseKeyId`, null when there is no license or the ID is not known.
 *
 * `plan` cannot stand in for `licensed`: the active project of a Free user is `advanced` too.
 */
export function licenseProps(license: Pick<GatedLicense, 'licenseKeyId'> | null): {
  licensed: boolean
  license_id: number | null
} {
  return { licensed: license !== null, license_id: license?.licenseKeyId ?? null }
}

/**
 * Writes the end by this document's monotonic clock (`deadline`) on a received license. Without `remainingMs` (a key
 * that is not a pass) it is returned as is.
 */
export function withDeadline<T extends GatedLicense | null>(license: T): T {
  if (!license || typeof license.remainingMs !== 'number' || !Number.isFinite(license.remainingMs)) {
    return license
  }

  return { ...license, deadline: performance.now() + license.remainingMs }
}

/**
 * Sends one event to the background. `accountEmail` is the email of the console account, null if it could not be read.
 * It is not the identity and is carried only as the `account_email` property (distinct_id is the background's install
 * UUID). The caller does not wait: it is fire-and-forget, called as `void requestTrack(...)`.
 */
export async function requestTrack(event: string, props: { [key: string]: any }, accountEmail: string | null = null) {
  const response = await browser.runtime.sendMessage({
    type: 'track',
    data: { event, props, accountEmail },
  })

  if (response.error) {
    console.log(response.error)
  }
}

export async function requestGetLicense(): Promise<GatedLicense | null> {
  const response = await browser.runtime.sendMessage({
    type: 'getLicense',
  })

  if (response.error) {
    throw new Error(response.error)
  }

  const license = response.data
  return withDeadline(license)
}

export async function requestGetValidatedLicense(): Promise<GatedLicense | null> {
  const response = await browser.runtime.sendMessage({
    type: 'getValidatedLicense',
  })

  if (response.error) {
    throw new Error(response.error)
  }

  const license = response.data
  return withDeadline(license)
}

/**
 * If a pass of this profile's 5-pass key has ended, the key and which pass it was, the total and how many are left
 * (2026-10-07). Otherwise null. Asked when the console's pricing dialog opens, so that a buyer whose pass ended can
 * start the next pass without pasting the key again or buying again (app.content/ui/useUpgrade.ts). LS is asked only
 * when it is a key whose pass has ended.
 */
export async function requestGetEndedPass(): Promise<{
  licenseKey: string
  number: number
  total: number
  left: number
} | null> {
  const response = await browser.runtime.sendMessage({
    type: 'getEndedPass',
  })

  if (response.error) {
    throw new Error(response.error)
  }

  return response.data ?? null
}

/** `pass` exists only on 5-pass keys (`PassCheck` in utils/pass.ts, 2026-10-07). */
export async function requestValidateLicenseKey(
  licenseKey: string,
): Promise<{ error: string | null; valid: boolean | null; pass?: PassCheck }> {
  const response = await browser.runtime.sendMessage({
    type: 'validateLicenseKey',
    data: {
      licenseKey,
    },
  })

  if (response.error) {
    throw new Error(response.error)
  }

  return {
    error: response.data.error,
    valid: response.data.valid,
    ...(response.data.pass ? { pass: response.data.pass } : {}),
  }
}

/**
 * Attaches a key. `pass` is true when the UI sends it after getting confirmation for a 5-pass key (2026-10-07). With
 * it, the background recognizes LS's limit error as 'All N passes used' even when the error body has no `meta`.
 */
export async function requestActivateLicenseKey(
  licenseKey: string,
  { pass = false }: { pass?: boolean } = {},
): Promise<GatedLicense> {
  const response = await browser.runtime.sendMessage({
    type: 'activateLicenseKey',
    data: pass ? { licenseKey, pass: true } : { licenseKey },
  })

  if (response.error) {
    const error = new Error(response.error.message)
    error.name = response.error.name
    throw error
  }

  const license = response.data
  return withDeadline(license)
}

/**
 * The details of the activated license. Null if there is none. Only the toolbar popup calls it.
 *
 * **Just calling it sends a LemonSqueezy validation**, but only when there is a key in `storage.sync`. Without a key
 * the background returns null before the network (license.message.ts), and in a dev build with the advanced stub turned
 * on it also turns back there. A `{valid:false}` response deletes the key from sync.
 */
export async function requestGetActivationInfo(): Promise<ActivationInfo | null> {
  const response = await browser.runtime.sendMessage({
    type: 'getActivationInfo',
  })

  if (response.error) {
    throw toError(response.error)
  }

  return response.data
}

/**
 * Deletes a used-up pass key from this browser profile (2026-10-08). It is not deactivated on LS: `removePassKey` of
 * the background.
 */
export async function requestRemovePassKey(): Promise<void> {
  const response = await browser.runtime.sendMessage({
    type: 'removePassKey',
  })

  if (response.error) {
    throw toError(response.error)
  }
}

export async function requestDeactivateLicense(): Promise<void> {
  const response = await browser.runtime.sendMessage({
    type: 'deactivateLicense',
  })

  if (response.error) {
    throw toError(response.error)
  }
}

/**
 * Sends one piece of feedback from the toolbar popup (2026-10-06, utils/feedback.ts). The background does the sending
 * (background/message/feedback.message.ts), so it goes through to the end even if the popup closes meanwhile, and once
 * stored the draft is deleted. `lang` is the language the popup was drawn in (the language to reply in). Throws if it
 * was not stored.
 */
export async function requestSubmitFeedback(feedback: FeedbackDraft & { lang: string }): Promise<void> {
  const response = await browser.runtime.sendMessage({
    type: 'submitFeedback',
    data: feedback,
  })

  if (response.error) {
    throw toError(response.error)
  }
}

/**
 * Opens the extension page of the read meter (`meter.html`) in a new tab next to this console tab (2026-09-26).
 * `session` is the metering session ID of this tab (app.content/firestore/readMeter.ts), and the page shows that
 * session first. The background does the opening (background/message/readMeter.message.ts), because a content script
 * has no `tabs`, and going there with `window.open` from the console page would require exposing that page through
 * `web_accessible_resources`.
 *
 * The toolbar popup calls it too (2026-09-27), then without `session`. The sender has no tab, so the background finds
 * the console tab being viewed now and asks that tab for its session ID (readMeter.message.ts). This way is always
 * there, even when the tab in the console is hidden.
 */
export async function requestOpenReadMeter(session?: string): Promise<{ opened: true }> {
  const response = await browser.runtime.sendMessage({
    type: 'openReadMeter',
    data: session === undefined ? {} : { session },
  })

  if (response.error) {
    throw toError(response.error)
  }

  return response.data
}

/**
 * The result of the background's update check (background/message/update.message.ts). With `update_available`,
 * `version` is the new version, and the background reloads the extension shortly after.
 */
export type UpdateCheck = {
  status: 'no_update' | 'update_available' | 'throttled'
  version: string | null
}

/**
 * Asks whether the store has a new version (2026-11-19). Called by the version in the header of the toolbar popup
 * (popup/VersionButton.tsx). If there is a new version, the background sends the answer and then reloads the extension
 * to install that version, and the popup closes at that point.
 */
export async function requestCheckForUpdate(): Promise<UpdateCheck> {
  const response = await browser.runtime.sendMessage({
    type: 'checkForUpdate',
  })

  if (response.error) {
    throw toError(response.error)
  }

  return response.data
}

export type ActivationInfo = {
  /** ISO 8601. Even if the background sends a Date, message serialization turns it into a string. */
  activatedAt: string
  /**
   * Null means there is no limit. That is how LS gives it (measured 2026-11-07, a Lifetime license bought in 2024-12).
   */
  activationLimit: number | null
  activationUsage: number
  /** Null means Lifetime. */
  expiresAt: string | null
  instanceId: string
  licenseKey: string
  /**
   * `variant_id` of LS (2026-10-07). Without it (the dev stub), the popup decides the plan name by whether there is an
   * expiry, as before.
   */
  variantId?: number | null
  /** The pass of a 5-pass key (`PassInfo` in utils/pass.ts), otherwise null. */
  pass?: PassInfo | null
}

/**
 * Turns the background's error envelope (`{ name, message }`) back into an Error.
 *
 * **The other wrappers in this file are still `new Error(response.error)`.** That is the known bug
 * `"Error: [object Object]"`, and it is not fixed along with this. Those strings are a contract, sent as
 * `failure_reason` of the `export` event, so fixing them would split the history in Mixpanel. The two wrappers above
 * are called only by the popup and go into no event, so only here is it unwrapped properly.
 */
function toError(envelope: unknown): Error {
  if (typeof envelope === 'object' && envelope !== null && 'message' in envelope) {
    const { name, message } = envelope as { name?: unknown; message?: unknown }
    const error = new Error(typeof message === 'string' ? message : String(message))

    if (typeof name === 'string') {
      error.name = name
    }

    return error
  }

  return new Error(String(envelope))
}
