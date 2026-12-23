import type { MessageHandler } from './type'
import { reportPurchase } from '../analytics/purchase'
import { readDevAdvancedLicense, readDevBasicStub, setDevAdvancedLicense } from '../devLicense'
import {
  validateLicense as validateLicenseApi,
  activateLicenseKey as activateLicenseKeyApi,
  deactivateLicense as deactivateLicenseApi,
  getActivationInfo as getActivationInfoApi,
} from '../api'
import type { LicenseApiError } from '../api'
import { isPassVariant } from '../analytics/pricing'
import {
  clearStoredLicense,
  gateLicense,
  isBoundPass,
  judgeNow,
  noteServerTime,
  plainLicense,
  readStoredLicense,
  syncLicenseFields,
} from '../licenseStore'
import type { GatedLicense, StoredLicense } from '../licenseStore'
import {
  appendToLedger,
  isPassOver,
  ledgerPasses,
  PASS_LEDGER_KEY,
  PASS_MS,
  parseLsTime,
  passEndsAt,
  passesUsed,
  passNumber,
  passTotal,
  toIsoUtc,
} from '../../../utils/pass'
import type { PassCheck, PassInfo, PassLedger } from '../../../utils/pass'

// INFO: The four handlers below look at `readDevAdvancedLicense()` **first of all**. It is true only in a dev build
// with the stub on (in prod that whole function disappears), and then they answer right there without touching
// `storage.sync` or LemonSqueezy. The order is the point: if sync were read before looking at the stub, a profile with
// a real license would still send the LS validation with the stub on. If that validation got `{valid:false}`, the real
// key would be deleted from sync, and that cannot be undone. The boundaries are described in detail in the header
// comment of `../devLicense.ts`.
//
// INFO: **The basic stub (`readDevBasicStub`, 2026-10-09) is looked at even before that**: while it is on, every
// handler answers "there is no license", and checking and activating a key is refused (`DevBasicStub`). The screen
// shows the Free plan, so a person could enter a key, and if that were let through, a real `/activate` would go out,
// use a pass and overwrite the real license in sync. If both are on, basic wins.

// INFO: The 5-pass pack (2026-10-07). LS counts the key's duration from the time of purchase, so the 72 hours of a
// single pass are counted here. There are four rules.
//  - **If it is not a pass key, nothing differs from before, not even by a line.** The only check is `isBoundPass` (the
//    variant is the 5-pass pack and the start belongs to the stored instance), and a stored license with an unknown
//    variant (≤1.4.11) also behaves as before. If LS gives a variant, that takes precedence; fields that do not match
//    are corrected on every validation.
//  - **A pass that has ended reads as null; it is not deleted.** The key and instance stay in storage.sync, and
//    `/deactivate` is not called. A used instance is the record of a used pass. Deleting happens only when LS says
//    `valid:false` (the old rule).
//  - **If the same key is entered again while its pass is running, LS is not called**: every call to `/activate`
//    creates a new instance and uses a pass.
//  - **A pass key is not deactivated**: deactivating gives the LS usage back and revives a used pass.

/**
 * An error the background throws by name. The UI turns the name into text in its language (the message is the English
 * fallback).
 */
function namedError(name: 'PassesUsedUp' | 'PassNoDeactivate' | 'NotPassKey' | 'DevBasicStub', message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

/**
 * Throws if the basic stub is on, so that checking or activating a key does not go out to LemonSqueezy (the INFO
 * above).
 */
async function refuseWhileDevBasic(): Promise<void> {
  if (await readDevBasicStub()) {
    throw namedError(
      'DevBasicStub',
      'The dev basic stub is on, so no key was checked. Run `pnpm dev:advanced off` first.',
    )
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Whether the 4xx means "all activations of this pass key are used up". Decided by the numbers in the response, not by
 * LS's English sentence. Whether it is a pass comes from `meta.variant_id` of the response; if the body has no meta, it
 * comes from the mark that the UI got a confirmation for a pass before sending (`expectPass`). (The shape of that body
 * has not been seen for real yet.)
 */
function isPassLimitReached(error: unknown, expectPass: boolean): boolean {
  if (!(error instanceof Error) || error.name !== 'KnownError') {
    return false
  }

  const { meta, licenseKeyInfo } = error as LicenseApiError
  const usage = numberOrNull(licenseKeyInfo?.activation_usage)
  const limit = numberOrNull(licenseKeyInfo?.activation_limit)
  const isPass = isPassVariant(meta?.variant_id) || (expectPass && numberOrNull(meta?.variant_id) === null)

  return isPass && usage !== null && limit !== null && usage >= limit
}

/**
 * A valid response of `/validate` (with instance_id) → the input of `syncLicenseFields`. Without `license_key`, the
 * expiry is "not given" (undefined).
 */
function lsFieldsOf(result: Awaited<ReturnType<typeof validateLicenseApi>>) {
  return {
    variantId: numberOrNull(result.meta?.variant_id),
    instanceId: result.instance?.id,
    instanceCreatedAt: result.instance?.created_at,
    keyExpiresAt: result.licenseKeyInfo ? result.licenseKeyInfo.expires_at : undefined,
    licenseKeyId: result.licenseKeyInfo?.id,
  }
}

/**
 * Validates the stored license with LS (with instance_id), corrects the fields, and then gates it: the body of
 * `getValidatedLicense`. Deletes only on `valid:false`. If the stored instance changed during the validation (the next
 * pass was started elsewhere), it gates **what is stored now**: returning the verdict on the old instance would make
 * open tabs Basic for the duration of the new pass.
 */
async function validateStored(license: StoredLicense, ledger: PassLedger): Promise<GatedLicense | null> {
  const result = await validateLicenseApi(license.licenseKey, license.instanceId)

  await noteServerTime(result.serverNow)

  // INFO: Deletes only when LemonSqueezy explicitly says "invalid". If responses without a verdict (a 429 rate limit, a
  // schema change and so on) were treated as a deletion too, the key of a legitimate paying user would vanish from
  // storage.sync for good. Since it is sync, it vanishes from all profiles, and reactivating uses up an activation
  // irreversibly (monthly and yearly plans have 1), so the user could not even recover on their own. Without a verdict,
  // the stored key is used as is and left to the next validation: accepting an invalid key for a while longer is the
  // safer side.
  if (result.valid === false) {
    await clearStoredLicense()

    return null
  }

  // INFO: Without a verdict (429 and so on), it counts with what is stored: a pass ends according to its stored start.
  if (result.valid !== true) {
    return gateLicense(license, await judgeNow(result.serverNow))
  }

  // INFO: The variant of the response takes precedence (it is what LS knows). If the response has no meta, the stored
  // one is used.
  const lsVariantId = numberOrNull(result.meta?.variant_id)
  const synced = await syncLicenseFields(license, ledger, lsFieldsOf(result))

  if (synced.stale) {
    const { license: current } = await readStoredLicense()

    return current ? gateLicense(current, await judgeNow(result.serverNow)) : null
  }

  // LS said it is a pass key, but the start of this instance could not be read: it counts as ended (Advanced is not
  // given).
  if (isPassVariant(lsVariantId) && !isBoundPass(synced.license)) {
    return null
  }

  return gateLicense(synced.license, await judgeNow(result.serverNow))
}

/**
 * The current verdict on the stored license, without the network. However, if the variant is a pass but the start does
 * not belong to this instance (a device with an old version overwrote only the key and instance), LS is asked to
 * correct it. With `askWhenUnknown`, a stored license with an unknown variant (activated in ≤1.4.11) is asked about
 * too: when the same key is entered again, it must be known whether that key is a running pass, so that `/activate`
 * does not burn another one. If LS cannot be reached, it is the stored license as it is (`plainLicense`), so that a
 * lifetime license does not become Basic for being offline.
 */
async function currentGate(
  license: StoredLicense,
  ledger: PassLedger,
  { askWhenUnknown = false }: { askWhenUnknown?: boolean } = {},
): Promise<GatedLicense | null> {
  const needsLs =
    !isBoundPass(license) && (isPassVariant(license.variantId) || (askWhenUnknown && license.variantId === null))

  if (!needsLs) {
    return gateLicense(license, await judgeNow())
  }

  try {
    return await validateStored(license, ledger)
  } catch (e) {
    console.log(e)

    return plainLicense(license)
  }
}

/**
 * Puts activations of the same key in a single line. Even if it is clicked at nearly the same time in two places (the
 * confirmation in the popup and in the console dialog, or two tabs), only one `/activate` goes out: the later one waits
 * for the earlier one and passes the guard for the stored key again (LS is not called while the pass is running). A
 * single pass is money.
 */
const activationsInFlight = new Map<string, Promise<unknown>>()

/**
 * The current license: the answer of `getLicense`. Decided without the network. Since 2026-11-18 the project gate of
 * the features that use Google permissions (message/google.message.ts) also uses it to see whether it is Advanced: the
 * same verdict as the plan the console tab sees.
 */
export async function readGatedLicense(): Promise<GatedLicense | null> {
  if (await readDevBasicStub()) {
    return null
  }

  const devLicense = await readDevAdvancedLicense()

  if (devLicense) {
    return devLicense
  }

  const { license, ledger } = await readStoredLicense()

  if (!license) {
    return null
  }

  // If it is not a pass of this instance, there is no need to read "now" either: it is as before (for a mismatched
  // stored license where only the variant is a pass, currentGate asks LS).
  if (!isPassVariant(license.variantId)) {
    return plainLicense(license)
  }

  // INFO: Decided without the network. If the start time cannot be read, the pass counts as ended; the next
  // getValidatedLicense fills it in from LS, and the console tab hears that write and reads again
  // (app.content/licenseGate.ts).
  return currentGate(license, ledger)
}

export const licenseHandler: MessageHandler = {
  async getLicense(_data, _ctx): Promise<GatedLicense | null> {
    return readGatedLicense()
  },

  async getValidatedLicense(_data, _ctx): Promise<GatedLicense | null> {
    if (await readDevBasicStub()) {
      return null
    }

    const devLicense = await readDevAdvancedLicense()

    if (devLicense) {
      return devLicense
    }

    const { license, ledger } = await readStoredLicense()

    if (!license) {
      return null
    }

    return validateStored(license, ledger)
  },

  /**
   * Asked before an activation. `{ error, valid }` is as before, and a pass key adds `pass` (`PassCheck` in
   * utils/pass.ts): it is already running, it starts pass number n, or it is all used up. On `start`, the UI sends
   * `activateLicenseKey` only after getting a confirmation.
   */
  async validateLicenseKey(data, _ctx): Promise<{ error: string | null; valid: boolean | null; pass?: PassCheck }> {
    await refuseWhileDevBasic()

    const { licenseKey: rawKey } = data

    if (typeof rawKey !== 'string') {
      throw new Error('no licenseKey')
    }

    // The console dialog sends the pasted key without trimming it. It is trimmed once here, and that value is used to
    // the end.
    const licenseKey = rawKey.trim()
    const { license, ledger } = await readStoredLicense()

    // INFO: If it equals the stored key and that pass is still running, there is no reason to call LS's /activate (the
    // next step is blocked). The stored key is also compared without leading and trailing spaces (an old activation may
    // have stored it with spaces).
    if (license && license.licenseKey.trim() === licenseKey) {
      const gated = await currentGate(license, ledger, { askWhenUnknown: true })

      if (gated?.endsAt !== undefined) {
        return { error: null, valid: true, pass: { status: 'running', endsAt: gated.endsAt } }
      }
    }

    const result = await validateLicenseApi(licenseKey)

    await noteServerTime(result.serverNow)

    const { error, valid } = result

    if (valid !== true || !isPassVariant(result.meta?.variant_id)) {
      return { error, valid }
    }

    // INFO: The numbers are read from the response (5 is not hardcoded). The number used is the larger of the LS usage
    // and this account's ledger.
    const entries = ledgerPasses(ledger, numberOrNull(result.licenseKeyInfo?.id))
    const used = passesUsed(result.licenseKeyInfo?.activation_usage, entries.length)
    const total = passTotal(result.licenseKeyInfo?.activation_limit, used)

    if (used >= total) {
      return { error, valid, pass: { status: 'usedUp', total } }
    }

    // INFO: If the key's use-by date comes before the 72 hours are over, this pass ends then. That time is included so
    // that the confirmation does not say "72 hours".
    const now = await judgeNow(result.serverNow)
    const expires = parseLsTime(result.licenseKeyInfo?.expires_at)
    const capped = Number.isFinite(expires) && expires < now + PASS_MS

    return { error, valid, pass: { status: 'start', number: used + 1, total, ...(capped ? { endsAt: expires } : {}) } }
  },

  async activateLicenseKey(data, _ctx): Promise<GatedLicense> {
    await refuseWhileDevBasic()

    const { licenseKey: rawKey, pass: expectPass } = data ?? {}

    if (typeof rawKey !== 'string') {
      throw new Error('no licenseKey')
    }

    const licenseKey = rawKey.trim()
    const previous = activationsInFlight.get(licenseKey)

    if (previous) {
      await previous.catch(() => {})
    }

    const running = activateOnce(licenseKey, expectPass === true)

    activationsInFlight.set(licenseKey, running)

    try {
      return await running
    } finally {
      if (activationsInFlight.get(licenseKey) === running) {
        activationsInFlight.delete(licenseKey)
      }
    }
  },

  async deactivateLicense(_data, _ctx): Promise<void> {
    // INFO: While the basic stub is on, there is no license on the screen and so nothing to deactivate: the real
    // license is left alone.
    if (await readDevBasicStub()) {
      return
    }

    // INFO: While the stub is on, Deactivate in the popup turns off **only the stub**. A real license in the same
    // profile is left alone: if what was shown on the screen (the fake key) differed from what is really deactivated
    // (the real key), the user would have had no say in it, and reactivating uses up an activation.
    if (await readDevAdvancedLicense()) {
      await setDevAdvancedLicense(false)
      return
    }

    const { license, ledger } = await readStoredLicense()

    if (!license) {
      return
    }

    // INFO: A pass key is not deactivated: deactivating in LS gives one use back and revives a used pass. The popup
    // hides the button, and requests that come anyway are refused here (an old popup, a message sent by hand). If the
    // stored variant is a pass but the start does not belong to this instance (a device with an old version overwrote
    // only the key), the stored values are not trusted and LS is asked: if that key is a lifetime license, it has to be
    // deactivated to move to another device.
    if (isBoundPass(license)) {
      throw namedError('PassNoDeactivate', 'Passes can’t be deactivated.')
    }

    if (isPassVariant(license.variantId)) {
      const result = await validateLicenseApi(license.licenseKey, license.instanceId)
      const lsVariantId = result.valid === true ? numberOrNull(result.meta?.variant_id) : null

      if (result.valid === true) {
        await syncLicenseFields(license, ledger, lsFieldsOf(result))
      }

      if (isPassVariant(lsVariantId ?? license.variantId)) {
        throw namedError('PassNoDeactivate', 'Passes can’t be deactivated.')
      }
    }

    await deactivateLicenseApi(license.licenseKey, license.instanceId)

    await clearStoredLicense()
  },

  /**
   * Removes a used-up pass key from this browser profile: "Remove this key" in the popup (2026-10-08). Without it, 'All
   * N passes used' would stay for the whole use-by period of the key (1 year), and deactivating is blocked for a pass
   * key.
   * - **It does not call LS's `/deactivate`**: deactivating gives the usage back and revives a used pass. Only the
   *   stored fields are deleted here.
   * - **The ledger stays** (`clearStoredLicense`): entering the same key again gives "all used up" without calling LS.
   * - **It refuses anything but a pass key of this instance (`isBoundPass`).** If a key such as a lifetime license were
   *   removed this way, one LS activation slot would stay tied to this browser (that key is released with Deactivate).
   *   A stored license whose variant field is off because a device with an old version overwrote only the key is caught
   *   here too; the popup draws this button only after correcting the fields through LS.
   */
  async removePassKey(_data, _ctx): Promise<void> {
    if ((await readDevBasicStub()) || (await readDevAdvancedLicense())) {
      return
    }

    const { license } = await readStoredLicense()

    if (!license) {
      return
    }

    if (!isBoundPass(license)) {
      throw namedError('NotPassKey', 'Only a pass key can be removed this way. Deactivate other keys instead.')
    }

    await clearStoredLicense()
  },

  /**
   * Asked by the pricing dialog in the console (2026-10-07): if this profile's pass has ended, the key, which pass
   * number it was, the total and how many are left. Otherwise null, without using the network. Only when it has ended
   * does it call `/validate` without an instance to read the usage and limit from LS. null if they cannot be read (the
   * dialog stays as before).
   */
  async getEndedPass(_data, _ctx): Promise<{ licenseKey: string; number: number; total: number; left: number } | null> {
    if ((await readDevBasicStub()) || (await readDevAdvancedLicense())) {
      return null
    }

    const { license, ledger } = await readStoredLicense()

    if (!license || !isBoundPass(license) || gateLicense(license, await judgeNow()) !== null) {
      return null
    }

    try {
      const result = await validateLicenseApi(license.licenseKey)

      await noteServerTime(result.serverNow)

      if (result.valid !== true || !isPassVariant(result.meta?.variant_id)) {
        return null
      }

      const entries = ledgerPasses(ledger, numberOrNull(result.licenseKeyInfo?.id) ?? license.licenseKeyId)
      const used = passesUsed(result.licenseKeyInfo?.activation_usage, entries.length)
      const total = passTotal(result.licenseKeyInfo?.activation_limit, used)

      return {
        licenseKey: license.licenseKey,
        number: passNumber(entries, license.instanceId, used),
        total,
        left: Math.max(0, total - used),
      }
    } catch (e) {
      console.log(e)
      return null
    }
  },

  async getActivationInfo(
    _data,
    _ctx,
  ): Promise<{
    licenseKey: string
    instanceId: string
    /** null means there is no limit (as LS gives it, see `ActivationDetails`). */
    activationLimit: number | null
    activationUsage: number
    expiresAt: Date | null
    activatedAt: Date
    variantId?: number | null
    pass?: PassInfo | null
  } | null> {
    // INFO: This is what the popup calls. Turning back here while the stub is on is what keeps **the LemonSqueezy
    // validation that used to go out just by opening the popup** from going out. The limit and usage are made up to
    // look like one used Lifetime slot, and the mark that sets it apart from a real one is the first 8 characters of
    // the key drawn by the popup (`FIREXPOR…`). With the basic stub there is no license.
    if (await readDevBasicStub()) {
      return null
    }

    const devLicense = await readDevAdvancedLicense()

    if (devLicense) {
      return {
        ...devLicense,
        activationLimit: 1,
        activationUsage: 1,
        expiresAt: null,
        activatedAt: new Date(),
      }
    }

    const { license, ledger } = await readStoredLicense()

    if (!license) {
      return null
    }

    const { licenseKey, instanceId } = license
    const activationInfo = await getActivationInfoApi(licenseKey, instanceId)

    if (!activationInfo) {
      await clearStoredLicense()

      return null
    }

    await noteServerTime(activationInfo.serverNow)

    // INFO: Corrects the stored fields with the variant, start and expiry given by LS, whether or not it is a pass key
    // (leftovers of the previous key are cleared here too).
    const synced = await syncLicenseFields(license, ledger, {
      variantId: activationInfo.variantId,
      instanceId: activationInfo.instanceId,
      instanceCreatedAt: activationInfo.instanceCreatedAt,
      keyExpiresAt: activationInfo.expiresAtRaw,
      licenseKeyId: activationInfo.licenseKeyId,
    })

    const variantId = activationInfo.variantId ?? synced.license.variantId
    const details = {
      licenseKey,
      instanceId,
      activationLimit: activationInfo.activationLimit,
      activationUsage: activationInfo.activationUsage,
      expiresAt: activationInfo.expiresAt,
      activatedAt: activationInfo.activatedAt,
      variantId,
    }

    if (!isPassVariant(variantId)) {
      return { ...details, pass: null }
    }

    const entries = ledgerPasses(synced.ledger, synced.license.licenseKeyId)
    const used = passesUsed(activationInfo.activationUsage, entries.length)
    const total = passTotal(activationInfo.activationLimit, used)
    const keyExpiresAt = synced.license.keyExpiresAt
    // If the start does not belong to this instance (it could not be read), it counts as ended.
    const startedAt = isBoundPass(synced.license) ? synced.license.passStartedAt : null
    const endsAt = passEndsAt(startedAt, keyExpiresAt)

    return {
      ...details,
      pass: {
        number: passNumber(entries, instanceId, used),
        total,
        used,
        left: Math.max(0, total - used),
        startedAt,
        endsAt: Number.isFinite(endsAt) ? endsAt : null,
        ended: isPassOver(endsAt, await judgeNow(activationInfo.serverNow)),
        keyExpiresAt,
      },
    }
  },
}

/**
 * The body of `activateLicenseKey`: activations of the same key stand in a single line (`activationsInFlight` above).
 * `licenseKey` arrives trimmed.
 */
async function activateOnce(licenseKey: string, expectPass: boolean): Promise<GatedLicense> {
  const { license: stored, ledger } = await readStoredLicense()

  // INFO: The same guard applies even if the UI's confirmation was skipped: calling `/activate` with the key of a
  // running pass would use up one more pass.
  if (stored && stored.licenseKey.trim() === licenseKey) {
    const gated = await currentGate(stored, ledger, { askWhenUnknown: true })

    if (gated?.endsAt !== undefined) {
      return gated
    }
  }

  let activation: Awaited<ReturnType<typeof activateLicenseKeyApi>>

  try {
    activation = await activateLicenseKeyApi(licenseKey)
  } catch (e) {
    if (isPassLimitReached(e, expectPass)) {
      throw namedError('PassesUsedUp', e instanceof Error ? e.message : String(e))
    }

    throw e
  }

  await noteServerTime(activation.serverNow)

  const { licenseKey: activatedLicenseKey, instanceId } = activation
  const variantId = numberOrNull(activation.meta?.variant_id)
  const licenseKeyId = numberOrNull(activation.licenseKeyInfo?.id)
  const isPass = isPassVariant(variantId)

  // INFO: The start is the created_at of the instance this activation created. If it cannot be read, it is the LS time
  // of the same response (the moment it was activated), and if that is missing too, null, in which case the verdict is
  // "ended".
  const passStartedAt = isPass
    ? (toIsoUtc(activation.instanceCreatedAt) ??
      (activation.serverNow !== null ? new Date(activation.serverNow).toISOString() : null))
    : null

  // INFO: The **six fields are written in a single set** (missing values are null; toStoredLicense reads null as
  // "none"). If they were written separately, the new key would sit next to the variant and start of the previous key
  // in between, and an open console tab would read that mix. If the second write failed, the mix would stay.
  const record: { [key: string]: unknown } = {
    licenseKey: activatedLicenseKey,
    instanceId,
    variantId,
    licenseKeyId,
    keyExpiresAt: isPass ? toIsoUtc(activation.licenseKeyInfo?.expires_at) : null,
    passStartedAt,
    // A pass is bound to this instance even if the start could not be read: an empty start of a bound pass means
    // "ended" (unbound, it would open like an old key).
    passInstanceId: isPass ? instanceId : null,
  }

  if (isPass && licenseKeyId !== null) {
    const after = ledgerPasses(ledger, licenseKeyId).length + 1
    // Which pass number this is: the larger of the LS usage raised by this activation (which also counts passes used in
    // other profiles) and this account's ledger.
    const number = passesUsed(activation.licenseKeyInfo?.activation_usage, after)

    record[PASS_LEDGER_KEY] = appendToLedger(ledger, licenseKeyId, { instanceId, startedAt: passStartedAt, number })
  }

  await browser.storage.sync.set(record)

  // INFO: `purchased` is sent here, right where the user activates the license. It goes **after** the key is saved,
  // without waiting. Analytics does not block the activation: whatever fails below, the user's license is already saved
  // and the response goes out as is. Activating in the popup takes the same path, so this does not depend on a tab.
  reportPurchase(activation).catch((e) => console.log(e))

  const activated: StoredLicense = {
    licenseKey: activatedLicenseKey,
    instanceId,
    variantId,
    licenseKeyId,
    keyExpiresAt: record.keyExpiresAt as string | null,
    passStartedAt,
    passInstanceId: record.passInstanceId as string | null,
  }

  if (!isPass) {
    return plainLicense(activated)
  }

  const gated = gateLicense(activated, await judgeNow(activation.serverNow))

  // If the start could not be read, the end is 0 and the console tab sees Basic right away (NaN becomes null in a
  // message and could be read as "no end").
  return gated ?? { ...plainLicense(activated), endsAt: 0, remainingMs: 0 }
}
