// The clock of the 5-pass pack: pure functions and the names of the storage fields (2026-10-07).
//
// LS counts a key's duration **from the time of purchase (key creation)**. The 5-pass pack is one key with 5
// activations, so left to LS, all five activations would end at the same time. That is why the LS duration is set long,
// as "the period in which passes can be used" (1 year), and the extension counts the 72 hours of a single pass,
// starting at the `created_at` of the instance that activation created.
//
// **Whether it has ended is not stored but computed on every read.** "Delete instanceId when it ends" is a destructive
// write to storage.sync, so a validation on a device that wakes up late could delete a pass just started on another
// device. The functions here know neither storage nor the network: the background's verdict (license.message.ts), the
// popup, the console tab and the analytics profile all use the same ones.
//
// **The verdict fails closed.** If the start time cannot be read, the pass counts as ended (Advanced is not given),
// which is better than a pass whose end is never known.

/** The length of a single pass (hours). */
export const PASS_HOURS = 72

/**
 * The length of a single pass (ms). If `minutes` is a number greater than 0 (or a string of such a number), it is that
 * many minutes; otherwise 72 hours. A pure function: `PASS_MS` below calls it, and the tests call it directly.
 */
export function passLengthMs(minutes: unknown): number {
  const value = typeof minutes === 'string' && minutes.trim() !== '' ? Number(minutes) : minutes

  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value * 60_000 : PASS_HOURS * 60 * 60 * 1000
}

// INFO: Dev builds only: with `WXT_DEV_PASS_MINUTES=3 pnpm dev` a pass lasts 3 minutes (2026-10-08). It is there to see
// the 72-hour boundary, the next pass and "all used up" within a day, with a real key and real LS responses. Turning
// the device clock does not show them (online, "now" is the `Date` of LS), and neither does editing the stored start
// (the next validation restores the `created_at` of LS). `import.meta.env.DEV` is statically replaced with `false` in a
// prod build, so there the length is always 72 hours: the same gate as the stub of devLicense.ts. The "72 hours" text
// of the confirmation stays as is (it is off only in dev).
export const PASS_MS = passLengthMs(import.meta.env.DEV ? import.meta.env.WXT_DEV_PASS_MINUTES : undefined)

/**
 * The fields the license uses in `storage.sync`. The first two are as before; the rest were added on 2026-10-07. They
 * are written on activation (license.message.ts), and a pass key activated in 1.4.11 or older gets them on its first
 * validation. The console tab reads the license again when `LICENSE_WATCH_KEYS` change (app.content/licenseGate.ts).
 *
 * - `variantId`: the numeric `variant_id` of LS. Whether it is a pass key is decided by this and `passInstanceId` below
 *   (`isBoundPass` in licenseStore.ts).
 * - `passStartedAt`: pass keys only. The start of this activation (`created_at` of the instance) as ISO UTC.
 * - `passInstanceId`: **which instance** `passStartedAt` is the start of. The two fields above are trusted only when
 *   this equals the stored `instanceId`: devices with 1.4.11 or older overwrite only `licenseKey` and `instanceId`, and
 *   the variant and start of the previous key left next to them must not decide about the new key (2026-10-07).
 * - `keyExpiresAt`: `expires_at` of the key (ISO UTC, null if none). A pass does not end later than this.
 * - `licenseKeyId`: the numeric key ID of LS. Used to look up the ledger below by key, and as `license_id` of the
 *   `export` event (`licenseProps` in utils/index.ts).
 * - `passLedger`: the ledger of started passes (append-only). `PASS_LEDGER_KEY`.
 */
export const LICENSE_SYNC_KEYS = [
  'licenseKey',
  'instanceId',
  'variantId',
  'passStartedAt',
  'keyExpiresAt',
  'licenseKeyId',
  'passInstanceId',
] as const

/**
 * The fields deleted together when the license is deleted (LS said it is invalid, or a deactivation). The ledger stays:
 * it is the record of used passes.
 */
export const LICENSE_SYNC_CLEAR_KEYS: string[] = [...LICENSE_SYNC_KEYS]

/** The fields the console tab listens to: when these change, the verdict can change. */
export const LICENSE_WATCH_KEYS: readonly string[] = [
  'licenseKey',
  'instanceId',
  'variantId',
  'passStartedAt',
  'keyExpiresAt',
  'passInstanceId',
]

/**
 * The ledger of started passes, in `storage.sync`. **Append-only.** The number of passes used is
 * `max(activation_usage of LS, length of the ledger)`: even if someone gives the usage back through LS's public
 * `/deactivate`, the ledger remembers within the same Google account (it is not a complete block).
 */
export const PASS_LEDGER_KEY = 'passLedger'

/**
 * A storage.sync item holds 8KB. Three keys × ten passes is a little over 3KB. When it overflows, the oldest keys and
 * the oldest passes are dropped first.
 */
const LEDGER_MAX_KEYS = 3
const LEDGER_MAX_PASSES = 10

/**
 * The last time LS sent with /activate or /validate, in `storage.local`. Even if the clock is turned back, "now" does
 * not go back before it.
 */
export const LS_LAST_SERVER_TIME_KEY = 'lsLastServerTime'

/**
 * One entry of the ledger. `number` is "which pass number it is", recorded on activation:
 * `max(activation_usage of that /activate, length of the ledger after adding)`. If earlier passes were used in another
 * browser profile, the position (index) in this account's ledger is not the number. Entries filled in by a validation
 * (activated in ≤1.4.11) do not have it.
 */
export type PassLedgerEntry = { instanceId: string; startedAt: string | null; number?: number }

export type PassLedger = Array<{ keyId: number; passes: PassLedgerEntry[] }>

// INFO: LS times are usually `2026-10-07T12:00:00.000000Z`. But the example in the LS tutorial has no time zone, like
// `2021-04-06 14:08:46`, and `new Date()` reads that as **the user's local time** (in KST the pass would end 9 hours
// early). So the shape is read directly, and without a time zone it is UTC.
const LS_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i

/**
 * LS time → epoch ms. UTC without a time zone. NaN if the shape is different or the date does not exist (February 30).
 */
export function parseLsTime(value: unknown): number {
  if (typeof value !== 'string') {
    return Number.NaN
  }

  const match = LS_TIME.exec(value.trim())

  if (!match) {
    return Number.NaN
  }

  const [, year, month, day, hour, minute, second, fraction, zone] = match
  const ms = fraction ? Math.floor(Number(`0${fraction}`) * 1000) : 0
  const local = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), ms)
  const check = new Date(local)

  // Date.UTC accepts month 13 or hour 25 by rolling over to the next year or day. A rolled-over value is not the time
  // LS gave.
  if (
    check.getUTCFullYear() !== Number(year) ||
    check.getUTCMonth() !== Number(month) - 1 ||
    check.getUTCDate() !== Number(day) ||
    check.getUTCHours() !== Number(hour) ||
    check.getUTCMinutes() !== Number(minute)
  ) {
    return Number.NaN
  }

  if (!zone || zone.toUpperCase() === 'Z') {
    return local
  }

  const sign = zone.startsWith('-') ? -1 : 1
  const digits = zone.slice(1).replace(':', '')
  const offsetMinutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))

  return local - sign * offsetMinutes * 60_000
}

/** LS time → ISO UTC (`…Z`). null if it cannot be read. It is always stored in this shape. */
export function toIsoUtc(value: unknown): string | null {
  const time = parseLsTime(value)

  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

/** HTTP `Date` header (`Wed, 07 Oct 2026 12:00:00 GMT`) → epoch ms. null if missing or unreadable. */
export function parseHttpDate(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim() === '') {
    return null
  }

  const time = Date.parse(value)

  return Number.isFinite(time) ? time : null
}

/**
 * The time a pass ends (epoch ms) = min(start + 72 hours, expiry of the key). NaN if the start cannot be read, and NaN
 * is always "ended" in `isPassOver` below. If the expiry of the key cannot be read (missing or a different shape), it
 * is left out of the calculation; there is a separate path in which LS gives `valid:false` for an expired key.
 */
export function passEndsAt(startedAt: unknown, keyExpiresAt: unknown): number {
  const start = parseLsTime(startedAt)

  if (!Number.isFinite(start)) {
    return Number.NaN
  }

  const end = start + PASS_MS
  const expires = parseLsTime(keyExpiresAt)

  return Number.isFinite(expires) ? Math.min(end, expires) : end
}

/** Whether it has ended. It has ended when `now < endsAt` is **not** true, so if either is NaN it counts as ended. */
export function isPassOver(endsAt: number, now: number): boolean {
  return !(now < endsAt)
}

/**
 * The "now" used for the verdict. If there is the `Date` of an LS response that was just received, it is that;
 * otherwise it is `max(device clock, last LS time seen)`. Turning the device clock back does not extend a pass (turning
 * it forward only ends it early, at that person's own expense).
 */
export function passNow({
  serverNow,
  lastServerNow,
  deviceNow,
}: {
  serverNow?: number | null
  lastServerNow?: unknown
  deviceNow: number
}): number {
  if (typeof serverNow === 'number' && Number.isFinite(serverNow)) {
    return serverNow
  }

  return typeof lastServerNow === 'number' && Number.isFinite(lastServerNow)
    ? Math.max(deviceNow, lastServerNow)
    : deviceNow
}

/**
 * Reads the stored ledger. Unknown shapes are dropped: the ledger is a secondary record, and a single broken field must
 * not make the verdict throw.
 */
export function toPassLedger(value: unknown): PassLedger {
  if (!Array.isArray(value)) {
    return []
  }

  const ledger: PassLedger = []

  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      continue
    }

    const { keyId, passes } = item as { keyId?: unknown; passes?: unknown }

    if (typeof keyId !== 'number' || !Number.isFinite(keyId) || !Array.isArray(passes)) {
      continue
    }

    const entries: PassLedgerEntry[] = []

    for (const entry of passes) {
      const { instanceId, startedAt, number } = (typeof entry === 'object' && entry !== null ? entry : {}) as {
        instanceId?: unknown
        startedAt?: unknown
        number?: unknown
      }

      if (typeof instanceId === 'string' && instanceId) {
        entries.push({
          instanceId,
          startedAt: typeof startedAt === 'string' ? startedAt : null,
          ...(typeof number === 'number' && Number.isInteger(number) && number > 0 ? { number } : {}),
        })
      }
    }

    ledger.push({ keyId, passes: entries })
  }

  return ledger
}

/** The ledger of that key. An empty array if there is none. */
export function ledgerPasses(ledger: PassLedger, keyId: number | null | undefined): PassLedgerEntry[] {
  if (typeof keyId !== 'number') {
    return []
  }

  return ledger.find((item) => item.keyId === keyId)?.passes ?? []
}

/**
 * A new ledger with one pass added. The key just added goes to the very end, and on overflow the front (the oldest) is
 * dropped first.
 *
 * If the same instance is already there, no entry is added. But if LS gave the `created_at` of that instance again and
 * it differs from the recorded start, only the start of that entry is corrected (what LS knows takes precedence: even
 * if storage is edited by hand, the next validation restores it). If there is nothing to correct, **the same object**
 * is returned, which is how the caller knows that "nothing changed".
 */
export function appendToLedger(ledger: PassLedger, keyId: number, entry: PassLedgerEntry): PassLedger {
  const current = ledgerPasses(ledger, keyId)
  const at = current.findIndex((pass) => pass.instanceId === entry.instanceId)

  if (at >= 0) {
    const existing = current[at] as PassLedgerEntry

    if (entry.startedAt === null || entry.startedAt === existing.startedAt) {
      return ledger
    }

    const passes = current.map((pass, index) => (index === at ? { ...pass, startedAt: entry.startedAt } : pass))

    return ledger.map((item) => (item.keyId === keyId ? { keyId, passes } : item))
  }

  const passes = [...current, entry].slice(-LEDGER_MAX_PASSES)
  const others = ledger.filter((item) => item.keyId !== keyId)

  return [...others, { keyId, passes }].slice(-LEDGER_MAX_KEYS)
}

/** Number of passes used = max(activation_usage of LS, length of the ledger). */
export function passesUsed(activationUsage: unknown, ledgerCount: number): number {
  const usage = typeof activationUsage === 'number' && Number.isFinite(activationUsage) ? activationUsage : 0

  return Math.max(usage, ledgerCount)
}

/**
 * The number of passes of the key (`activation_limit` of LS). If it is not a number (it is null for a key without a
 * limit), the number used counts as the total: the screen says "n of n" and no more can be started. The limit of a pass
 * key is always a number, so in practice this is not reached. **5 is not hardcoded**: if support raises a key's limit
 * to 6, it is 6.
 */
export function passTotal(activationLimit: unknown, used: number): number {
  return typeof activationLimit === 'number' && Number.isFinite(activationLimit) && activationLimit > 0
    ? activationLimit
    : used
}

/**
 * Which pass number this instance is. At least 1.
 * - If the ledger entry has a `number` recorded on activation, it is that.
 * - If not, it is counted **from the end of the ledger**: `used - (number of entries after that entry)`. If earlier
 *   passes were used in another browser profile, this account's ledger does not know them. Counting from the front of
 *   the ledger would call an LS usage of 2 (the 2nd pass) "number 1", which contradicts the number the confirmation
 *   step said.
 * - If it is not in the ledger, it is the number used (the current pass is the one started last).
 */
export function passNumber(ledger: PassLedgerEntry[], instanceId: string, used: number): number {
  const at = ledger.findIndex((entry) => entry.instanceId === instanceId)

  if (at < 0) {
    return Math.max(1, used)
  }

  const recorded = ledger[at]?.number

  if (typeof recorded === 'number') {
    return Math.max(1, recorded)
  }

  return Math.max(1, used - (ledger.length - 1 - at))
}

/**
 * The pass check the background gives before an activation (`pass` of `validateLicenseKey`). Absent if it is not a pass
 * key.
 * - `running`: it is the very key stored in this profile and its pass is running. LS was not called. It is not
 *   activated again.
 * - `start`: activating starts pass number `number` now. The UI asks for a confirmation. `endsAt` is present **only
 *   when the key's use-by date comes before the 72 hours are over**: the pass ends then, so the confirmation states
 *   that time instead of "72 hours" (`pass.confirmUntil`).
 * - `usedUp`: all are used.
 */
export type PassCheck =
  | { status: 'running'; endsAt: number }
  | { status: 'start'; number: number; total: number; endsAt?: number }
  | { status: 'usedUp'; total: number }

/**
 * The pass card of the popup (`pass` of `getActivationInfo`). Times are epoch ms and ISO: a Date turns into a string
 * when it crosses a message.
 */
export type PassInfo = {
  /** Which pass number the pass of this browser profile is. */
  number: number
  total: number
  used: number
  left: number
  startedAt: string | null
  /** null if it cannot be read (counts as ended). */
  endsAt: number | null
  ended: boolean
  /** The remaining passes have to be started by this time. null if there is none. */
  keyExpiresAt: string | null
}

/**
 * Turns the time of a pass into a short date and time in the given language (`Oct 9, 2026, 3:00 PM`). Used by the
 * popup's row and the notice in the console dialog. An empty string if it cannot be read, and the drawing side then
 * leaves out that row. The time is epoch ms or ISO.
 */
export function formatPassTime(time: number | string | null | undefined, intl: string): string {
  const ms = typeof time === 'number' ? time : parseLsTime(time)

  if (!Number.isFinite(ms)) {
    return ''
  }

  return new Date(ms).toLocaleString(intl, { dateStyle: 'medium', timeStyle: 'short' })
}
