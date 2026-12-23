import {
  appendToLedger,
  isPassOver,
  LICENSE_SYNC_CLEAR_KEYS,
  LICENSE_SYNC_KEYS,
  LS_LAST_SERVER_TIME_KEY,
  PASS_LEDGER_KEY,
  passEndsAt,
  passNow,
  toIsoUtc,
  toPassLedger,
} from '../../utils/pass'
import type { PassLedger } from '../../utils/pass'
import type { GatedLicense } from '../../utils'
import { isPassVariant } from './analytics/pricing'

// Where the background reads and writes the license fields of `storage.sync` (2026-10-07). The verdict itself is the
// pure functions of utils/pass.ts; this sits between storage and those functions. It is called by
// message/license.message.ts and analytics/profile.ts.

/**
 * The stored license. With only the first two fields it has the old shape (≤1.4.11), and it works as before even if the
 * rest are null.
 */
export type StoredLicense = {
  licenseKey: string
  instanceId: string
  variantId: number | null
  passStartedAt: string | null
  keyExpiresAt: string | null
  licenseKeyId: number | null
  /** Which instance `passStartedAt` is the start of (`LICENSE_SYNC_KEYS` in utils/pass.ts). */
  passInstanceId: string | null
}

/**
 * The license given to the console tab and the popup (utils/index.ts). Only a pass key has `endsAt` (epoch ms), the
 * time at which the console tab drops to Basic.
 */
export type { GatedLicense }

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/** Stored fields → license. null if the key or the instance is missing (the same rule as before). A pure function. */
export function toStoredLicense(sync: { [key: string]: unknown }): StoredLicense | null {
  const { licenseKey, instanceId } = sync

  if (!licenseKey || !instanceId) {
    return null
  }

  return {
    licenseKey: licenseKey as string,
    instanceId: instanceId as string,
    variantId: numberOrNull(sync.variantId),
    passStartedAt: stringOrNull(sync.passStartedAt),
    keyExpiresAt: stringOrNull(sync.keyExpiresAt),
    licenseKeyId: numberOrNull(sync.licenseKeyId),
    passInstanceId: stringOrNull(sync.passInstanceId),
  }
}

export async function readStoredLicense(): Promise<{ license: StoredLicense | null; ledger: PassLedger }> {
  const sync = await browser.storage.sync.get([...LICENSE_SYNC_KEYS, PASS_LEDGER_KEY])

  return { license: toStoredLicense(sync ?? {}), ledger: toPassLedger(sync?.[PASS_LEDGER_KEY]) }
}

/**
 * Deletes the license, only when LS said it is invalid or when it was deactivated. The ledger stays (it is the record
 * of used passes).
 */
export async function clearStoredLicense(): Promise<void> {
  await browser.storage.sync.remove(LICENSE_SYNC_CLEAR_KEYS)
}

/**
 * Whether this stored license is a pass **of the instance stored now**: the variant is the 5-pass pack and the start
 * belongs to this instance. A pure function.
 *
 * INFO: The variant alone is not enough. Devices with 1.4.11 or older (another Chrome with the same Google account,
 * 1.4.1 on AMO) overwrite only `licenseKey` and `instanceId` on activation and delete only those two on deactivation.
 * Then the `variantId` and `passStartedAt` of the previous pass key stay next to the new key (for example a lifetime
 * license). Judged by the variant alone, the lifetime license would drop to Basic and Deactivate would be blocked too.
 * If the start does not belong to this instance, it is treated as a key that is not a pass (`plainLicense`), and the
 * next LS validation corrects the variant and the start (`syncLicenseFields`).
 */
export function isBoundPass(license: StoredLicense): boolean {
  return isPassVariant(license.variantId) && license.passInstanceId === license.instanceId
}

/**
 * The license as it is given out when no pass has to be counted. A pure function. If the pass fields next to it belong
 * to another instance, the key ID may belong to another key too, so it is unknown (null) until LS corrects it.
 */
export function plainLicense(license: StoredLicense): Pick<GatedLicense, 'licenseKey' | 'instanceId' | 'licenseKeyId'> {
  const leftover = isPassVariant(license.variantId) && !isBoundPass(license)

  return {
    licenseKey: license.licenseKey,
    instanceId: license.instanceId,
    licenseKeyId: leftover ? null : license.licenseKeyId,
  }
}

/**
 * The gate, a pure function. **If it is not a pass of this instance, it is the key, the instance and the key ID**
 * (`plainLicense`).
 * For a pass, `endsAt` and `remainingMs` (= end − the "now" of the verdict) are added only within the 72 hours, and
 * after that it is null. Even when it is null, the stored fields stay: a used instance is the record of a used pass,
 * and deleting would get out of step between devices.
 */
export function gateLicense(license: StoredLicense, now: number): GatedLicense | null {
  const base = plainLicense(license)

  if (!isBoundPass(license)) {
    return base
  }

  const endsAt = passEndsAt(license.passStartedAt, license.keyExpiresAt)

  return isPassOver(endsAt, now) ? null : { ...base, endsAt, remainingMs: endsAt - now }
}

/** The last LS time seen (epoch ms). null if it cannot be read. */
async function readLastServerTime(): Promise<number | null> {
  try {
    const { [LS_LAST_SERVER_TIME_KEY]: value } = await browser.storage.local.get(LS_LAST_SERVER_TIME_KEY)

    return numberOrNull(value)
  } catch (e) {
    console.log(e)
    return null
  }
}

/** Records the time of an LS response, only if it is later. Does not throw (it does not block the verdict). */
export async function noteServerTime(serverNow: number | null): Promise<void> {
  if (serverNow === null || !Number.isFinite(serverNow)) {
    return
  }

  try {
    const last = await readLastServerTime()

    if (last === null || serverNow > last) {
      await browser.storage.local.set({ [LS_LAST_SERVER_TIME_KEY]: serverNow })
    }
  } catch (e) {
    console.log(e)
  }
}

/** The "now" of the verdict: `passNow` in utils/pass.ts. If there is an LS time that was just received, it is that. */
export async function judgeNow(serverNow: number | null = null): Promise<number> {
  if (serverNow !== null && Number.isFinite(serverNow)) {
    return serverNow
  }

  return passNow({ serverNow: null, lastServerNow: await readLastServerTime(), deviceNow: Date.now() })
}

/**
 * Corrects the stored fields with the response of LS's `/validate` (with instance_id). **If LS gave a verdict and a
 * variant, LS takes precedence**, whether or not it is a pass key.
 * - If the variant differs from the stored one, it is written. So is the numeric key ID: a key stored by an old version
 *   has none, and events carry it (`licenseProps` in utils/index.ts, 2026-12-23).
 * - If it is not a pass, the pass fields (`passStartedAt`, `passInstanceId`, `keyExpiresAt`) are cleared, so that
 *   leftovers of a previous pass key do not decide about this key.
 * - If it is a pass, the start is overwritten with **the `created_at` of this instance**, and `passInstanceId` is set
 *   to this instance. LS takes precedence even over an existing start: if another device started the next pass (a new
 *   instance), or someone moved the start in storage later by hand, it is restored here. `expires_at: null` clears the
 *   expiry as "no expiry" (undefined means LS did not give it, and it is left alone). This instance is recorded in the
 *   ledger too (if it is already there, only the start is corrected).
 *
 * INFO: **Right before writing, the stored key and instanceId are read again, and if they differ from what was
 * validated, nothing is written and the result is `stale`.** If the next pass was started elsewhere (the popup, another
 * device) while this validation was out, what is stored now is the new pass, and it must not be overwritten with the
 * values of the old pass that came back late, nor may that old verdict be returned.
 * The write is a single `set` (fields to clear are null).
 */
export async function syncLicenseFields(
  license: StoredLicense,
  ledger: PassLedger,
  from: {
    /** `meta.variant_id` of LS. null means LS did not give it (no verdict), and the variant is not changed. */
    variantId: number | null
    /** `instance.id` of LS. If missing (undefined or null), it is taken to be the instance sent for validation. */
    instanceId?: unknown
    instanceCreatedAt: unknown
    /** undefined means LS did not give this field (it is not changed). null means the key does not expire. */
    keyExpiresAt: unknown
    licenseKeyId: unknown
  },
): Promise<{ license: StoredLicense; ledger: PassLedger; stale: boolean }> {
  const updates: { [key: string]: unknown } = {}
  const next: StoredLicense = { ...license }

  const put = <K extends keyof StoredLicense>(key: K, value: StoredLicense[K]) => {
    if (next[key] !== value) {
      next[key] = value
      updates[key] = value
    }
  }

  if (from.variantId !== null) {
    put('variantId', from.variantId)
  }

  const keyId = numberOrNull(from.licenseKeyId)

  if (keyId !== null) {
    put('licenseKeyId', keyId)
  }

  let nextLedger = ledger

  if (from.variantId !== null && !isPassVariant(from.variantId)) {
    put('passStartedAt', null)
    put('passInstanceId', null)
    put('keyExpiresAt', null)
  } else if (isPassVariant(next.variantId)) {
    const sameInstance =
      from.instanceId === undefined || from.instanceId === null || from.instanceId === license.instanceId
    const startedAt = sameInstance ? toIsoUtc(from.instanceCreatedAt) : null

    if (startedAt) {
      put('passStartedAt', startedAt)
      put('passInstanceId', license.instanceId)
    }

    if (from.keyExpiresAt === null) {
      put('keyExpiresAt', null)
    } else if (typeof from.keyExpiresAt === 'string') {
      const expiresAt = toIsoUtc(from.keyExpiresAt)

      if (expiresAt) {
        put('keyExpiresAt', expiresAt)
      }
    }

    if (isBoundPass(next) && next.licenseKeyId !== null) {
      nextLedger = appendToLedger(ledger, next.licenseKeyId, {
        instanceId: next.instanceId,
        startedAt: next.passStartedAt,
      })

      if (nextLedger !== ledger) {
        updates[PASS_LEDGER_KEY] = nextLedger
      }
    }
  }

  if (Object.keys(updates).length === 0) {
    return { license: next, ledger: nextLedger, stale: false }
  }

  try {
    const current = await browser.storage.sync.get(['licenseKey', 'instanceId'])

    if (current?.instanceId !== license.instanceId || current?.licenseKey !== license.licenseKey) {
      return { license: next, ledger: nextLedger, stale: true }
    }

    await browser.storage.sync.set(updates)
  } catch (e) {
    // Even if it cannot be written, this verdict uses the received values; the next validation writes them again.
    console.log(e)
  }

  return { license: next, ledger: nextLedger, stale: false }
}
