import { parseHttpDate, parseLsTime } from '../../../utils/pass'

const LEMONSQUEEZY_API_URL = 'https://api.lemonsqueezy.com'

/**
 * The result of `/validate`. `error` and `valid` are as before; the rest was added on 2026-10-07. For the extension to
 * count the 72 hours of the 5-pass pack, it needs that key's variant, instance start, expiry, limit and usage, and the
 * time of LS. What LS did not give is null.
 */
export type LicenseValidation = {
  error: string | null
  valid: boolean | null
  /**
   * The `Date` header of the response (epoch ms). null if it cannot be read; the check then counts with the device
   * clock and the last LS time (`passNow` in utils/pass.ts).
   */
  serverNow: number | null
  licenseKeyInfo: Partial<ActivationLicenseKey> | null
  instance: Partial<LicenseInstance> | null
  meta: Partial<ActivationMeta> | null
}

export async function validateLicense(licenseKey: string, instanceId?: string): Promise<LicenseValidation> {
  const response = await requestLicenseApi('/validate', {
    license_key: licenseKey,
    instance_id: instanceId,
  })

  if (response.status >= 500) {
    throw new Error(`status: ${response.status}`)
  }

  const body = await response.json()

  return {
    error: body.error ?? null,
    // INFO: A response whose valid is not a boolean means "no verdict", not "invalid". With a 429 rate limit or a
    // changed response schema, the key is missing altogether. If it were flattened to a boolean, the caller could not
    // tell the two apart, and getValidatedLicense would read no verdict as invalid and delete the stored license.
    valid: typeof body.valid === 'boolean' ? body.valid : null,
    serverNow: serverTimeOf(response),
    licenseKeyInfo: isObject(body?.license_key) ? body.license_key : null,
    instance: isObject(body?.instance) ? body.instance : null,
    meta: isObject(body?.meta) ? body.meta : null,
  }
}

/**
 * `instance` of the `/activate` and `/validate` responses. One activation is one instance, and `created_at` is the time
 * of that activation.
 */
export type LicenseInstance = {
  id: string
  name: string
  created_at: string
}

/**
 * `meta` of the `/activate` response. All values are exactly as LS gives them. It is an external contract, so it is
 * handled as Partial.
 */
export type ActivationMeta = {
  store_id: number
  order_id: number
  order_item_id: number
  product_id: number
  product_name: string
  variant_id: number
  variant_name: string
  customer_id: number
  customer_name: string
  customer_email: string
}

/** `license_key` of the `/activate` response. `key` is the license key itself and is not put into events. */
export type ActivationLicenseKey = {
  id: number
  status: string
  key: string
  /** null means there is no limit (measured 2026-11-07, an old lifetime license). */
  activation_limit: number | null
  activation_usage: number
  created_at: string
  expires_at: string | null
}

export type Activation = {
  licenseKey: string
  instanceId: string
  meta: Partial<ActivationMeta> | null
  licenseKeyInfo: Partial<ActivationLicenseKey> | null
  /**
   * The raw `created_at` of the instance this activation created: the start of a pass of the 5-pass pack (2026-10-07).
   * null if missing.
   */
  instanceCreatedAt: string | null
  /** The `Date` header of the response (epoch ms). null if it cannot be read. */
  serverNow: number | null
}

/**
 * Activates a key. Before 2026-09-13 it read only `body.instance.id` and threw the rest away; the `meta` and
 * `license_key` that were thrown away are the `purchased` event. If the response does not give those two, they are
 * null.
 *
 * A 4xx is a `KnownError` (the message is LS's text). Since 2026-10-07 that error carries `license_key` and `meta` of
 * the response: "all used up" for the 5-pass pack is decided by the numbers in the response
 * (`activation_usage >= activation_limit`), not by LS's English sentence (license.message.ts).
 */
export async function activateLicenseKey(licenseKey: string): Promise<Activation> {
  const response = await requestLicenseApi('/activate', {
    license_key: licenseKey,
    instance_name: crypto.randomUUID(),
  })

  if (response.status >= 500) {
    throw new Error(`status: ${response.status}`)
  }

  const body = await response.json()

  if (response.status >= 400) {
    const error = new Error(body.error) as LicenseApiError
    error.name = 'KnownError'
    error.licenseKeyInfo = isObject(body?.license_key) ? body.license_key : null
    error.meta = isObject(body?.meta) ? body.meta : null
    throw error
  }

  const instanceId = body.instance.id

  return {
    licenseKey,
    instanceId,
    meta: isObject(body.meta) ? body.meta : null,
    licenseKeyInfo: isObject(body.license_key) ? body.license_key : null,
    instanceCreatedAt: typeof body.instance?.created_at === 'string' ? body.instance.created_at : null,
    serverNow: serverTimeOf(response),
  }
}

/** What `activateLicenseKey` throws on a 4xx. */
export type LicenseApiError = Error & {
  licenseKeyInfo?: Partial<ActivationLicenseKey> | null
  meta?: Partial<ActivationMeta> | null
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null
}

export async function deactivateLicense(licenseKey: string, instanceId: string): Promise<void> {
  const response = await requestLicenseApi('/deactivate', {
    license_key: licenseKey,
    instance_id: instanceId,
  })

  if (!response.ok) {
    throw new Error(`status: ${response.status}`)
  }
}

/**
 * The result of `getActivationInfo`. The first four are as before; the rest was added on 2026-10-07 (the plan name and
 * the pass card in the popup).
 */
export type ActivationDetails = {
  /**
   * null means there is no limit: a key whose `activation_limit` from LS is null (measured 2026-11-07). Anything that
   * is not a number is read as null too.
   */
  activationLimit: number | null
  activationUsage: number
  expiresAt: Date | null
  activatedAt: Date
  /** `meta.variant_id`. null if missing; the popup then decides the name by whether there is an expiry, as before. */
  variantId: number | null
  /** The numeric key ID of LS (`license_key.id`). What it is used for: `licenseKeyId` in utils/pass.ts. */
  licenseKeyId: number | null
  /** The raw `license_key.expires_at`. null is "no expiry", undefined means LS did not give the field. */
  expiresAtRaw: string | null | undefined
  /** `instance.id`: the validated instance. It records which instance the start of a pass belongs to. */
  instanceId: string | null
  /** The raw `instance.created_at`: the start of a pass of the 5-pass pack. */
  instanceCreatedAt: string | null
  serverNow: number | null
}

export async function getActivationInfo(licenseKey: string, instanceId: string): Promise<ActivationDetails | null> {
  const response = await requestLicenseApi('/validate', {
    license_key: licenseKey,
    instance_id: instanceId,
  })

  if (response.status >= 500) {
    throw new Error(`status: ${response.status}`)
  }

  const body = await response.json()

  const { valid, license_key, instance, meta } = body

  // INFO: Tells a response without a verdict apart from "invalid". If both were flattened to null, the caller
  // (license.message.ts) would read it as invalid and delete the stored license. When this throws, the popup draws its
  // error state and the key stays.
  if (typeof valid !== 'boolean') {
    throw new Error(`no license verdict: ${response.status}`)
  }

  if (!valid) {
    return null
  }

  if (!license_key || !instance) {
    throw new Error(`no license verdict: ${response.status}`)
  }

  return {
    activationLimit:
      typeof license_key.activation_limit === 'number' && Number.isFinite(license_key.activation_limit)
        ? license_key.activation_limit
        : null,
    activationUsage: license_key.activation_usage,
    expiresAt: license_key.expires_at ? lsDate(license_key.expires_at) : null,
    activatedAt: lsDate(instance.created_at),
    variantId: typeof meta?.variant_id === 'number' ? meta.variant_id : null,
    licenseKeyId: typeof license_key.id === 'number' ? license_key.id : null,
    expiresAtRaw:
      license_key.expires_at === null
        ? null
        : typeof license_key.expires_at === 'string'
          ? license_key.expires_at
          : undefined,
    instanceId: typeof instance.id === 'string' ? instance.id : null,
    instanceCreatedAt: typeof instance.created_at === 'string' ? instance.created_at : null,
    serverNow: serverTimeOf(response),
  }
}

/**
 * LS time → Date. `2021-04-06 14:08:46`, without a time zone, is UTC (`parseLsTime` in utils/pass.ts). `new Date()`
 * reads it as local time, so in KST the expiry and activation rows of the popup were 9 hours off (2026-10-07). A shape
 * that function cannot read is left to `new Date()` as before.
 */
function lsDate(value: unknown): Date {
  const time = parseLsTime(value)

  return Number.isFinite(time) ? new Date(time) : new Date(value as string)
}

/**
 * The `Date` header of the response (epoch ms). LS responses have no `Access-Control-Expose-Headers`, but the
 * background has the host permission for `api.lemonsqueezy.com`, so the response is `basic` and the header can be read
 * (without the permission, or with site access reduced to "on click", it is `cors` and this is null; the device clock
 * is the fallback then).
 */
function serverTimeOf(response: Response): number | null {
  try {
    return parseHttpDate(response.headers?.get('date'))
  } catch (e) {
    console.log(e)
    return null
  }
}

async function requestLicenseApi(path: string, data: Record<string, any>): Promise<Response> {
  Object.keys(data).forEach((key) => {
    if (data[key] === undefined) {
      delete data[key]
    }
  })

  const option = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: new URLSearchParams(data).toString(),
  }

  const response = await fetch(`${LEMONSQUEEZY_API_URL}/v1/licenses${path}`, option)
  return response
}
