import { isoWeek } from './analytics/cohort'
import { readConsoleTabs } from './analytics/consoleTabs'
import { append, flush, serialized, withQueue } from './analytics/queue'
import { buildEvent, readEnv, setProfile } from './api/mixpanel.api'
import { isTechnicalDataAllowed } from './dataCollection'
import type { Onboarding } from './onboarding'
import { decideOnboarding, readInstallType } from './onboarding'

// The install record: the foundation of the analytics identity. What is sent is described in docs/analytics.md.
//
// The distinct_id is always the install UUID kept here. It lives in `storage.local`, not `sync`. Sync copies the same
// value to all devices of a Chrome profile, so it would count "accounts" instead of "installs", and that is neither the
// unit the Chrome Web Store counts nor the unit onInstalled fires for.
//
// The record is **one** object. If it were split into several keys, two tracks arriving at the same time could each
// write a different key and leave a half-updated state. And every place that writes the record goes through the same
// chain as the queue (analytics/queue.ts): a promotion (onInstalled) has to write the record and the `installed` event
// in a single set, and another update slipping in between would lose the promotion.
//
// The old keys (`storage.sync.installId`, `storage.local.identifiedInstallId` / `identifiedUserId`,
// `storage.sync.analyticsOptOut`) are **not read.** sync.installId in particular is not reused, because it may have
// been merged into an email cluster in the old project. There is no cleanup code for them either.
//
// The starting point is `03e60ae` of 2026-08-27: the promise cache is unchanged, $identify and sync were dropped.

export type InstallOrigin = 'install' | 'legacy'

export type InstallRecord = {
  /** crypto.randomUUID(). This is the distinct_id. */
  id: string
  /** install if it was created in onInstalled('install'), legacy if it was created lazily anywhere else (no cohort). */
  origin: InstallOrigin
  /** ISO 8601 UTC. null for legacy. */
  installedAt: string | null
  /** 'YYYY-Www' (analytics/cohort.ts). null for legacy. */
  cohortWeek: string | null
  /** The extension version that created this record. */
  firstVersion: string
  /** Date.now(). Used to decide on a promotion (PROMOTION_WINDOW_MS). */
  createdAt: number
  /** The last value $set as $email. Sent again only when it changes. */
  lastEmail: string | null
  /** order_ids for which purchased has already been sent. Only the latest REPORTED_ORDERS_LIMIT are kept. */
  reportedOrders: number[]
}

export const INSTALL_KEY = 'install'

/**
 * When onInstalled('install') meets a legacy record created within this time, it promotes the record to install: the
 * content script's lazy path ran before onInstalled. An older legacy record is a real legacy one (an install upgraded
 * from a version before the install UUID), so it is left alone.
 */
export const PROMOTION_WINDOW_MS = 60_000
export const REPORTED_ORDERS_LIMIT = 20

// INFO: If two events arrive at the same time right after the MV3 worker wakes up, each would create a UUID and
// overwrite the other. The promise is cached in module scope so that the record is created only once within the life of
// a worker. A failed promise is not kept in the cache: if it were, every track would reuse the same failure for as long
// as the worker lives.
let recordPromise: Promise<InstallRecord> | undefined

/**
 * Get-or-create for the install record. If there is none, it is created as **legacy**; install is never created here.
 * That would be making up a cohort.
 */
export function getInstallRecord(): Promise<InstallRecord> {
  if (!recordPromise) {
    recordPromise = readOrCreateLegacy()

    recordPromise.catch(() => {
      recordPromise = undefined
    })
  }

  return recordPromise
}

function readOrCreateLegacy(): Promise<InstallRecord> {
  return serialized(async () => {
    const existing = await readRecord()

    if (existing) {
      return existing
    }

    const created = newRecord('legacy', new Date())
    await browser.storage.local.set({ [INSTALL_KEY]: created })

    return created
  })
}

/** Reads storage directly. For use inside the chain: calling getInstallRecord() from inside waits forever. */
async function readRecord(): Promise<InstallRecord | null> {
  const { [INSTALL_KEY]: record } = await browser.storage.local.get(INSTALL_KEY)

  return isInstallRecord(record) ? record : null
}

function isInstallRecord(value: unknown): value is InstallRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const record = value as Partial<InstallRecord>

  return typeof record.id === 'string' && (record.origin === 'install' || record.origin === 'legacy')
}

function newRecord(origin: InstallOrigin, now: Date): InstallRecord {
  const isInstall = origin === 'install'

  return {
    id: crypto.randomUUID(),
    origin,
    installedAt: isInstall ? now.toISOString() : null,
    cohortWeek: isInstall ? isoWeek(now) : null,
    firstVersion: browser.runtime.getManifest().version,
    createdAt: now.getTime(),
    lastEmail: null,
    reportedOrders: [],
  }
}

/**
 * Reads, changes and writes the record inside the chain. If there is no record, the change is applied to a newly
 * created legacy one. The cache is replaced with the new record too.
 */
export function updateRecord(mutate: (record: InstallRecord) => InstallRecord): Promise<InstallRecord> {
  return serialized(async () => {
    const current = (await readRecord()) ?? newRecord('legacy', new Date())
    const next = mutate(current)

    await browser.storage.local.set({ [INSTALL_KEY]: next })
    recordPromise = Promise.resolve(next)

    return next
  })
}

/** The result of recordInstall. index.ts uses it for the uninstall page and the welcome tab. */
export type RecordedInstall = {
  record: InstallRecord
  /**
   * Present only when this call wrote a new install record or promoted one, which is the path where `installed` goes
   * out (under D-7 only the event is not sent). null if it already is install or is an old legacy record, and then no
   * tab is opened.
   */
  onboarding: Onboarding | null
  /** `console_tabs` of `installed`. null if they could not be counted, or under D-7. */
  consoleTabs: number | null
}

/**
 * runtime.onInstalled `reason === 'install'`.
 *
 * Creates the record as install if there is none, and promotes it to install if it is a legacy one created within
 * PROMOTION_WINDOW_MS. Either way the record and the queueing of `installed` are written in **a single
 * storage.local.set**, followed by a flush and the profile `$set_once`. Any other existing record is left alone and
 * `installed` is not sent (it already is install, or it is an old legacy record).
 *
 * `installed` carries the number of console tabs open at the moment of install (`console_tabs`, `firestore_tabs`,
 * analytics/consoleTabs.ts). If they cannot be counted, the two keys are absent. It also carries what to do for this
 * install (`onboarding`, onboarding.ts), decided inside the chain once the record to write is known (a pure function,
 * so there is no await).
 *
 * D-7: when technical data is denied in Firefox, only the record is created; neither the event nor the profile is sent,
 * and console tabs are not counted. `onboarding` is still decided with the same function (decideOnboarding), but the
 * number of console tabs goes in as uncounted (null), so installing with the console open leads to `tour`, not
 * `console_open` (see the header comment of onboarding.ts).
 *
 * `onRecorded` is called once right after the record and `installed` are written, **before** sending (flush,
 * `$set_once`). It receives the same value this function will return. index.ts hangs the registration of the uninstall
 * page and the welcome tab on it: the two requests have no timeout (mixpanel.api.ts), so on a network that never
 * responds, waiting for them to finish would keep the tab from opening until the worker dies, and onInstalled does not
 * fire again. `installed` is already in storage and goes out at the next wake-up.
 *
 * Even if sending the profile throws (offline, Mixpanel blocked), the result is returned. The record and `installed`
 * have already been written, and there is no place to retry `$set_once`.
 */
export async function recordInstall(onRecorded?: (recorded: RecordedInstall) => void): Promise<RecordedInstall> {
  const now = new Date()
  const allowed = await isTechnicalDataAllowed()
  const env = allowed ? await readEnv() : null
  const consoleTabs = allowed ? await readConsoleTabs() : null
  const installType = await readInstallType()

  const { record, installed, onboarding } = await withQueue<{
    record: InstallRecord
    installed: boolean
    onboarding: Onboarding | null
  }>(async (state) => {
    const existing = await readRecord()
    const next = promotable(existing, now)

    if (!next) {
      // existing is always present here: without it, promotable returns a new record.
      return { state, result: { record: existing as InstallRecord, installed: false, onboarding: null } }
    }

    const onboarding = decideOnboarding({
      consoleTabs: consoleTabs?.console_tabs ?? null,
      installType,
    })

    if (!env) {
      return { state, result: { record: next, installed: false, onboarding }, alongside: { [INSTALL_KEY]: next } }
    }

    const event = buildEvent(
      'installed',
      { install_reason: 'install', ...consoleTabs, onboarding },
      next,
      env,
      now.getTime(),
    )

    return {
      state: append(state, event, now.getTime()),
      result: { record: next, installed: true, onboarding },
      alongside: { [INSTALL_KEY]: next },
    }
  })

  recordPromise = Promise.resolve(record)

  const recorded: RecordedInstall = { record, onboarding, consoleTabs: consoleTabs?.console_tabs ?? null }

  onRecorded?.(recorded)

  if (installed && env) {
    await flush()

    await setProfile({
      distinctId: record.id,
      operator: '$set_once',
      profile: {
        $created: record.installedAt,
        install_origin: record.origin,
        install_cohort_week: record.cohortWeek,
        browser: env.browser,
        first_version: record.firstVersion,
      },
    }).catch((e) => console.log(e))
  }

  return recorded
}

/** The record to write as install, or null if it must be left alone. A pure function. */
function promotable(existing: InstallRecord | null, now: Date): InstallRecord | null {
  if (!existing) {
    return newRecord('install', now)
  }

  if (existing.origin === 'legacy' && now.getTime() - existing.createdAt <= PROMOTION_WINDOW_MS) {
    return { ...existing, origin: 'install', installedAt: now.toISOString(), cohortWeek: isoWeek(now) }
  }

  return null
}

/**
 * Called when an event with `account_email` goes out. If it differs from the last value sent, it `$set`s the profile's
 * `$email` and records it in `lastEmail`. Switching accounts in the same install overwrites it with the last account,
 * which is fine because the profile is for display and is not the identity. If the send is not ok, nothing is recorded,
 * so it is tried again next time.
 */
export async function noteEmail(email: string): Promise<void> {
  if (!(await isTechnicalDataAllowed())) {
    return
  }

  const record = await getInstallRecord()

  if (record.lastEmail === email) {
    return
  }

  const ok = await setProfile({ distinctId: record.id, operator: '$set', profile: { $email: email } })

  if (!ok) {
    return
  }

  await updateRecord((current) => ({ ...current, lastEmail: email }))
}

/**
 * Records an order_id for which purchased has been sent. The oldest are dropped so that only REPORTED_ORDERS_LIMIT
 * remain.
 */
export function noteReportedOrder(orderId: number): Promise<InstallRecord> {
  return updateRecord((current) => ({
    ...current,
    reportedOrders: [...current.reportedOrders.filter((id) => id !== orderId), orderId].slice(-REPORTED_ORDERS_LIMIT),
  }))
}
