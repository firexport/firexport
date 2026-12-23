import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { isoWeek } from '../entrypoints/background/analytics/cohort'
import { QUEUE_KEY } from '../entrypoints/background/analytics/queue'

// This is a regression test. It asserts the install record rules as the correct behavior: get-or-create only creates
// legacy records, install records only come from the onInstalled path (recordInstall), and a promotion only happens to
// a legacy record within the 60-second window. The three ISO week examples are pinned here too.
//
// Since 2026-09-22 recordInstall returns `{ record, onboarding, consoleTabs }` instead of a single record (index.ts
// uses it for the welcome tab), and `installed` carries `onboarding` (onboarding.ts). The earlier cases just read the
// record from `record`; their assertions are unchanged. That `onboarding` is null for a call that wrote no new record
// was added to them. Asserting the record id means choosing the UUID, so only the first call of crypto.randomUUID is
// replaced: inside recordInstall the first call creates the record and the next one is `$insert_id`. recordInstall
// still resolves only after the sending (flush, `$set_once`) is done, just as the earlier cases read sentEvents after
// the `await`. The only new thing is `onRecorded`, called right after the record is written and before the sending
// (index.ts starts the welcome tab there).
//
// 2026-09-23: the control group (`holdout`), split off by the last digit of the install UUID, was removed. An install
// whose last digit is odd is `tour` too.
//
// It started from the suite of the same name in `03e60ae`, deleted on 2026-08-31. The promise cache cases are
// unchanged, and the storage.sync and $identify cases became the opposite (nothing is written to sync and there is no
// merge).
//
// mixpanel.api is mocked as a whole submodule (the barrel is not mocked). buildEvent is the real one; only the three
// that go to the network are replaced. identity keeps the record promise at module scope and queue keeps its chain and
// flush state there, so each test uses vi.resetModules() + a dynamic import.

const api = vi.hoisted(() => ({
  setProfile: vi.fn(async () => true),
  sendBatch: vi.fn(async () => new Response('{}', { status: 200 })),
  readEnv: vi.fn(async () => ({ os: 'mac', version: '9.9.9', browser: 'chrome', ip: '1.2.3.4' })),
}))

vi.mock('../entrypoints/background/api/mixpanel.api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../entrypoints/background/api/mixpanel.api')>()

  return { ...original, setProfile: api.setProfile, sendBatch: api.sendBatch, readEnv: api.readEnv }
})

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ISO_WEEK_PATTERN = /^\d{4}-W\d{2}$/
/** The last digit is even (0). */
const TOUR_ID = '00000000-0000-4000-8000-0000000000a0'
/** The last digit is odd (1). In 1.4.7 this was the holdout. Now it is tour. */
const ODD_ID = '00000000-0000-4000-8000-0000000000a1'

async function loadIdentity() {
  return await import('../entrypoints/background/identity')
}

/** Picks the id of the next install record. */
function nextRecordId(id: typeof TOUR_ID | typeof ODD_ID) {
  vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(id)
}

/** As if n console tabs were open. */
function openConsoleTabs(n: number) {
  vi.spyOn(fakeBrowser.tabs, 'query').mockResolvedValue(
    Array.from({ length: n }, () => ({ url: 'https://console.firebase.google.com/project/p/overview' })) as any,
  )
}

async function storedRecord() {
  const { install } = await fakeBrowser.storage.local.get('install')
  return install
}

async function storedQueue(): Promise<any[]> {
  const { [QUEUE_KEY]: queue } = await fakeBrowser.storage.local.get(QUEUE_KEY)
  return Array.isArray(queue) ? queue : []
}

/** The events sendBatch received, flattened. */
function sentEvents(): any[] {
  return api.sendBatch.mock.calls.flatMap((call) => (call as unknown as [any[]])[0])
}

function denyTechnical() {
  vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)
}

beforeEach(() => {
  vi.resetModules()
  api.setProfile.mockReset().mockImplementation(async () => true)
  api.sendBatch.mockReset().mockImplementation(async () => new Response('{}', { status: 200 }))
  api.readEnv
    .mockReset()
    .mockImplementation(async () => ({ os: 'mac', version: '9.9.9', browser: 'chrome', ip: '1.2.3.4' }))
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
  // fakeBrowser does not implement management.getSelf and throws. Seed the value of a store install.
  vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({ installType: 'normal' } as any)
})

describe('isoWeek', () => {
  it.each([
    ['2026-09-03T00:00:00Z', '2026-W36'],
    // End of the year. It is a Thursday, so its week is the 53rd week of 2026.
    ['2026-12-31T00:00:00Z', '2026-W53'],
    // The next day (Friday) is in a new calendar year but in the same week: it counts by week-year.
    ['2027-01-01T00:00:00Z', '2026-W53'],
    // Weeks start on Monday. Up to Sunday it is the previous week, from Monday the next one.
    ['2026-09-06T23:59:59Z', '2026-W36'],
    ['2026-09-07T00:00:00Z', '2026-W37'],
    // The week containing January 4 is W01. 2027-01-04 is a Monday, so W01 starts that day.
    ['2027-01-03T00:00:00Z', '2026-W53'],
    ['2027-01-04T00:00:00Z', '2027-W01'],
  ])('%s → %s', (iso, expected) => {
    expect(isoWeek(new Date(iso))).toBe(expected)
  })

  it('uses UTC: the same moment near local midnight does not fall into different weeks on different devices', () => {
    // 2026-09-06, Sunday 23:30 UTC, is Monday 08:30 in KST but still W36 in UTC.
    expect(isoWeek(new Date('2026-09-06T23:30:00Z'))).toBe('2026-W36')
  })
})

describe('getInstallRecord', () => {
  it('the first time, creates a legacy record, stores it in storage.local.install and returns it; install records are not created here', async () => {
    const { getInstallRecord } = await loadIdentity()

    const record = await getInstallRecord()

    expect(record.id).toMatch(UUID_V4_PATTERN)
    expect(record).toEqual({
      id: record.id,
      origin: 'legacy',
      installedAt: null,
      cohortWeek: null,
      firstVersion: '9.9.9',
      createdAt: expect.any(Number),
      lastEmail: null,
      reportedOrders: [],
    })
    await expect(storedRecord()).resolves.toEqual(record)
  })

  it('returns an existing record as is and does not create a new one', async () => {
    const existing = {
      id: 'existing-id',
      origin: 'install',
      installedAt: '2026-09-01T00:00:00.000Z',
      cohortWeek: '2026-W36',
      firstVersion: '1.4.5',
      createdAt: 1,
      lastEmail: null,
      reportedOrders: [],
    }
    await fakeBrowser.storage.local.set({ install: existing })
    const randomUUID = vi.spyOn(crypto, 'randomUUID')

    const { getInstallRecord } = await loadIdentity()

    await expect(getInstallRecord()).resolves.toEqual(existing)
    expect(randomUUID).not.toHaveBeenCalled()
  })

  it('creates the UUID only once for two simultaneous calls: the promise is cached at module scope', async () => {
    const randomUUID = vi.spyOn(crypto, 'randomUUID')

    const { getInstallRecord } = await loadIdentity()

    const [first, second] = await Promise.all([getInstallRecord(), getInstallRecord()])

    expect(first).toBe(second)
    expect(randomUUID).toHaveBeenCalledTimes(1)
  })

  it('does not keep a failed promise in the cache: the next call tries again', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('storage down'))

    const { getInstallRecord } = await loadIdentity()

    await expect(getInstallRecord()).rejects.toThrow('storage down')

    // The cache is cleared in the catch callback attached to the rejection. Let one tick pass.
    await Promise.resolve()

    await expect(getInstallRecord()).resolves.toMatchObject({ origin: 'legacy' })
  })

  it('does not read the old keys and writes nothing to storage.sync', async () => {
    // Keys from before 2026-08-31. sync.installId may have been merged with an email in the old project, so reusing it
    // would break rule 4 (no merging). There is no cleanup code either, so they stay as they are.
    await fakeBrowser.storage.sync.set({ installId: 'old-sync-id', analyticsOptOut: true })
    await fakeBrowser.storage.local.set({ identifiedInstallId: 'old-sync-id', identifiedUserId: 'a@b.c' })

    const { getInstallRecord } = await loadIdentity()
    const record = await getInstallRecord()

    expect(record.id).not.toBe('old-sync-id')
    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({
      installId: 'old-sync-id',
      analyticsOptOut: true,
    })
    await expect(fakeBrowser.storage.local.get(['identifiedInstallId', 'identifiedUserId'])).resolves.toEqual({
      identifiedInstallId: 'old-sync-id',
      identifiedUserId: 'a@b.c',
    })
  })
})

describe('recordInstall — onInstalled(install)', () => {
  it('without a record, writes the install record and the queued installed in a single storage.local.set', async () => {
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')

    const { recordInstall } = await loadIdentity()
    const { record } = await recordInstall()

    expect(record.origin).toBe('install')
    expect(record.installedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/)
    expect(record.cohortWeek).toBe(isoWeek(new Date(record.installedAt as string)))

    // The record and the queue are in the same set, so there is no half state even if the worker dies in between.
    const atomic = set.mock.calls.find((call) => {
      const arg = (call as unknown as [Record<string, unknown>])[0]
      return 'install' in arg && QUEUE_KEY in arg
    })
    expect(atomic).toBeDefined()
    const written = (atomic as unknown as [Record<string, any>])[0]
    expect(written.install).toEqual(record)
    expect(written[QUEUE_KEY]).toHaveLength(1)
    expect(written[QUEUE_KEY][0].event).toBe('installed')
  })

  it('sends the installed event with install_reason and the common properties, and the profile $set_once', async () => {
    const { recordInstall } = await loadIdentity()
    const { record } = await recordInstall()

    const [installed] = sentEvents()
    expect(installed.event).toBe('installed')
    expect(installed.properties).toMatchObject({
      install_reason: 'install',
      distinct_id: record.id,
      install_id: record.id,
      install_origin: 'install',
      install_cohort_week: record.cohortWeek,
      installed_at: record.installedAt,
      browser: 'chrome',
      $lib_version: '9.9.9',
    })
    expect(installed.properties.install_cohort_week).toMatch(ISO_WEEK_PATTERN)
    // It was sent, so the queue is empty.
    await expect(storedQueue()).resolves.toEqual([])

    expect(api.setProfile).toHaveBeenCalledExactlyOnceWith({
      distinctId: record.id,
      operator: '$set_once',
      profile: {
        $created: record.installedAt,
        install_origin: 'install',
        install_cohort_week: record.cohortWeek,
        browser: 'chrome',
        first_version: '9.9.9',
      },
    })
  })

  it('installed carries the number of console tabs open at the moment of the install: tabs that were open during it have no content script', async () => {
    const query = vi
      .spyOn(fakeBrowser.tabs, 'query')
      .mockResolvedValue([
        { url: 'https://console.firebase.google.com/project/p/firestore/databases/-default-/data' },
        { url: 'https://console.firebase.google.com/project/p/overview' },
      ] as any)

    const { recordInstall } = await loadIdentity()
    await recordInstall()

    expect(query).toHaveBeenCalledExactlyOnceWith({ url: 'https://console.firebase.google.com/*' })
    const [installed] = sentEvents()
    expect(installed.properties).toMatchObject({ install_reason: 'install', console_tabs: 2, firestore_tabs: 1 })
  })

  it('goes out without the two keys when console tabs cannot be counted: 0 means "there were none", so it is not used instead', async () => {
    vi.spyOn(fakeBrowser.tabs, 'query').mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const { recordInstall } = await loadIdentity()
    await recordInstall()

    const [installed] = sentEvents()
    expect(installed.event).toBe('installed')
    expect(installed.properties).not.toHaveProperty('console_tabs')
    expect(installed.properties).not.toHaveProperty('firestore_tabs')
  })

  it('promotes a legacy record created within 60 seconds to install: the content script ran before onInstalled', async () => {
    const { getInstallRecord, recordInstall } = await loadIdentity()
    const legacy = await getInstallRecord()

    const { record: promoted } = await recordInstall()

    expect(promoted.id).toBe(legacy.id)
    expect(promoted.origin).toBe('install')
    expect(promoted.installedAt).not.toBeNull()
    expect(promoted.cohortWeek).toMatch(ISO_WEEK_PATTERN)
    expect(sentEvents().map((event) => event.event)).toEqual(['installed'])
    // The cache holds the promoted record too, so the next event within this worker's lifetime does not go out as
    // legacy.
    await expect(getInstallRecord()).resolves.toEqual(promoted)
    await expect(storedRecord()).resolves.toEqual(promoted)
  })

  it('does not touch a legacy record older than 60 seconds and does not send installed: it is truly legacy', async () => {
    const stale = {
      id: 'stale-legacy',
      origin: 'legacy',
      installedAt: null,
      cohortWeek: null,
      firstVersion: '1.4.5',
      createdAt: Date.now() - 61_000,
      lastEmail: null,
      reportedOrders: [],
    }
    await fakeBrowser.storage.local.set({ install: stale })

    const { recordInstall } = await loadIdentity()

    // No new record was written, so there is no onboarding either, and the welcome tab does not open.
    await expect(recordInstall()).resolves.toEqual({ record: stale, onboarding: null, consoleTabs: 0 })
    await expect(storedRecord()).resolves.toEqual(stale)
    expect(api.sendBatch).not.toHaveBeenCalled()
    expect(api.setProfile).not.toHaveBeenCalled()
  })

  it('a second recordInstall does nothing when the record is already install: there is one installed per install', async () => {
    const { recordInstall } = await loadIdentity()
    const first = await recordInstall()
    const second = await recordInstall()

    expect(second.record).toEqual(first.record)
    expect(first.onboarding).not.toBeNull()
    expect(second.onboarding).toBeNull()
    expect(sentEvents()).toHaveLength(1)
    expect(api.setProfile).toHaveBeenCalledTimes(1)
  })

  it('when technical data is declined in Firefox, only creates the record and sends neither event nor profile (D-7)', async () => {
    denyTechnical()
    const query = vi.spyOn(fakeBrowser.tabs, 'query')

    const { recordInstall } = await loadIdentity()
    const { record, consoleTabs } = await recordInstall()

    expect(record.origin).toBe('install')
    expect(consoleTabs).toBeNull()
    await expect(storedRecord()).resolves.toEqual(record)
    await expect(storedQueue()).resolves.toEqual([])
    expect(api.readEnv).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
    expect(api.sendBatch).not.toHaveBeenCalled()
    expect(api.setProfile).not.toHaveBeenCalled()
  })

  it('still writes nothing to storage.sync', async () => {
    const { recordInstall } = await loadIdentity()
    await recordInstall()

    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})
  })
})

describe('recordInstall — onboarding (2026-09-22)', () => {
  it('installed carries onboarding next to install_reason and console_tabs, and the same value is returned', async () => {
    nextRecordId(TOUR_ID)

    const { recordInstall } = await loadIdentity()
    const outcome = await recordInstall()

    expect(outcome).toEqual({ record: expect.objectContaining({ id: TOUR_ID }), onboarding: 'tour', consoleTabs: 0 })
    const [installed] = sentEvents()
    expect(installed.properties).toMatchObject({
      install_reason: 'install',
      console_tabs: 0,
      firestore_tabs: 0,
      onboarding: 'tour',
      distinct_id: TOUR_ID,
    })
  })

  it('an install whose last digit is odd is tour too: there is no control group (2026-09-23)', async () => {
    nextRecordId(ODD_ID)

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'tour' })
    expect(sentEvents()[0].properties.onboarding).toBe('tour')
  })

  it('is console_open when a console tab is open', async () => {
    nextRecordId(TOUR_ID)
    openConsoleTabs(2)

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'console_open', consoleTabs: 2 })
    expect(sentEvents()[0].properties).toMatchObject({ console_tabs: 2, onboarding: 'console_open' })
  })

  it('an install forced by an organization (installType admin) is admin, ahead of console tabs', async () => {
    nextRecordId(TOUR_ID)
    openConsoleTabs(1)
    const getSelf = vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({ installType: 'admin' } as any)

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'admin' })
    expect(getSelf).toHaveBeenCalledTimes(1)
    expect(sentEvents()[0].properties.onboarding).toBe('admin')
  })

  it('treats an unreadable installType as not admin: goes to tour', async () => {
    nextRecordId(TOUR_ID)
    vi.spyOn(fakeBrowser.management, 'getSelf').mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'tour' })
  })

  it('goes to tour when console tabs cannot be counted, as if there were none; installed lacks the two keys', async () => {
    nextRecordId(TOUR_ID)
    vi.spyOn(fakeBrowser.tabs, 'query').mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'tour', consoleTabs: null })
    expect(sentEvents()[0].properties).not.toHaveProperty('console_tabs')
    expect(sentEvents()[0].properties.onboarding).toBe('tour')
  })

  it('decides onboarding for a promoted legacy record too: it is tour even if the content script created the record first', async () => {
    nextRecordId(ODD_ID)

    const { getInstallRecord, recordInstall } = await loadIdentity()
    const legacy = await getInstallRecord()

    expect(legacy.id).toBe(ODD_ID)
    await expect(recordInstall()).resolves.toMatchObject({
      record: expect.objectContaining({ id: ODD_ID, origin: 'install' }),
      onboarding: 'tour',
    })
  })

  it('under D-7 no event is sent but onboarding is still decided: console tabs count as not counted, so console_open never comes out', async () => {
    denyTechnical()
    nextRecordId(TOUR_ID)
    const query = vi.spyOn(fakeBrowser.tabs, 'query')

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'tour', consoleTabs: null })
    // Console tabs are still not counted (the D-7 case above). "Not counted" is treated the same as "there were none".
    expect(query).not.toHaveBeenCalled()
    expect(api.sendBatch).not.toHaveBeenCalled()
  })

  it('reads installType even under D-7, so that no tab opens on a managed device', async () => {
    denyTechnical()
    vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({ installType: 'admin' } as any)

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'admin' })
  })

  it('returns the result even when sending the profile throws: the uninstall page and the welcome tab are not tied to Mixpanel', async () => {
    nextRecordId(TOUR_ID)
    api.setProfile.mockRejectedValue(new Error('network down'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const { recordInstall } = await loadIdentity()

    await expect(recordInstall()).resolves.toMatchObject({ onboarding: 'tour' })
    expect(sentEvents().map((event) => event.event)).toEqual(['installed'])
    await expect(storedRecord()).resolves.toMatchObject({ id: TOUR_ID, origin: 'install' })
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'network down' }))
  })

  it('calls onRecorded once, with the same value that will be returned', async () => {
    nextRecordId(TOUR_ID)
    const onRecorded = vi.fn()

    const { recordInstall } = await loadIdentity()
    const outcome = await recordInstall(onRecorded)

    expect(onRecorded).toHaveBeenCalledExactlyOnceWith(outcome)
  })

  it('calls onRecorded right after the record is written and before sending, even when /import does not respond', async () => {
    nextRecordId(TOUR_ID)
    api.sendBatch.mockImplementation(() => new Promise<Response>(() => {}))
    const onRecorded = vi.fn()

    const { recordInstall } = await loadIdentity()
    const pending = recordInstall(onRecorded)

    await vi.waitFor(() => expect(onRecorded).toHaveBeenCalledTimes(1))
    expect(onRecorded).toHaveBeenCalledWith({
      record: expect.objectContaining({ id: TOUR_ID, origin: 'install' }),
      onboarding: 'tour',
      consoleTabs: 0,
    })
    // The record and installed are already in storage. The send is hanging and the profile has not been sent yet.
    await expect(storedRecord()).resolves.toMatchObject({ id: TOUR_ID, origin: 'install' })
    expect((await storedQueue()).map((item) => item.properties.onboarding)).toEqual(['tour'])
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.setProfile).not.toHaveBeenCalled()
    expect(await Promise.race([pending.then(() => 'settled'), Promise.resolve('pending')])).toBe('pending')
  })

  it('calls onRecorded even when no new record was written: onboarding is null, so no tab opens', async () => {
    const stale = {
      id: TOUR_ID,
      origin: 'legacy',
      installedAt: null,
      cohortWeek: null,
      firstVersion: '1.4.5',
      createdAt: Date.now() - 61_000,
      lastEmail: null,
      reportedOrders: [],
    }
    await fakeBrowser.storage.local.set({ install: stale })
    const onRecorded = vi.fn()

    const { recordInstall } = await loadIdentity()
    await recordInstall(onRecorded)

    expect(onRecorded).toHaveBeenCalledExactlyOnceWith({ record: stale, onboarding: null, consoleTabs: 0 })
  })
})

describe('noteEmail', () => {
  it('sets $email with $set for an email seen for the first time and records it in lastEmail', async () => {
    const { getInstallRecord, noteEmail } = await loadIdentity()
    const record = await getInstallRecord()

    await noteEmail('user@example.com')

    expect(api.setProfile).toHaveBeenCalledExactlyOnceWith({
      distinctId: record.id,
      operator: '$set',
      profile: { $email: 'user@example.com' },
    })
    await expect(storedRecord()).resolves.toMatchObject({ lastEmail: 'user@example.com' })
    await expect(getInstallRecord()).resolves.toMatchObject({ lastEmail: 'user@example.com' })
  })

  it('does not send the same email again; a different one is sent again and overwrites with the latest account', async () => {
    const { noteEmail } = await loadIdentity()

    await noteEmail('a@example.com')
    await noteEmail('a@example.com')
    expect(api.setProfile).toHaveBeenCalledTimes(1)

    await noteEmail('b@example.com')
    expect(api.setProfile).toHaveBeenCalledTimes(2)
    await expect(storedRecord()).resolves.toMatchObject({ lastEmail: 'b@example.com' })
  })

  it('records nothing when the send is not ok: the next event tries again', async () => {
    api.setProfile.mockResolvedValueOnce(false)

    const { noteEmail } = await loadIdentity()

    await noteEmail('a@example.com')
    await expect(storedRecord()).resolves.toMatchObject({ lastEmail: null })

    await noteEmail('a@example.com')
    expect(api.setProfile).toHaveBeenCalledTimes(2)
    await expect(storedRecord()).resolves.toMatchObject({ lastEmail: 'a@example.com' })
  })

  it('does not touch the profile either when technical data is declined (D-7)', async () => {
    denyTechnical()

    const { noteEmail } = await loadIdentity()
    await noteEmail('a@example.com')

    expect(api.setProfile).not.toHaveBeenCalled()
  })

  it('$identify / $merge / $create_alias never go out from anywhere: the moment of a merge, the denominator stops being installs', async () => {
    const { recordInstall, noteEmail } = await loadIdentity()
    await recordInstall()
    await noteEmail('a@example.com')

    for (const event of sentEvents()) {
      expect(['$identify', '$merge', '$create_alias']).not.toContain(event.event)
      expect(event.properties).not.toHaveProperty('$user_id')
      expect(event.properties).not.toHaveProperty('$device_id')
    }
  })
})

describe('noteReportedOrder', () => {
  it('records order_id, the same value only once, and keeps only the latest 20', async () => {
    const { noteReportedOrder } = await loadIdentity()

    for (let orderId = 1; orderId <= 25; orderId += 1) {
      await noteReportedOrder(orderId)
    }
    const record = await noteReportedOrder(25)

    expect(record.reportedOrders).toHaveLength(20)
    expect(record.reportedOrders[0]).toBe(6)
    expect(record.reportedOrders.at(-1)).toBe(25)
    await expect(storedRecord()).resolves.toMatchObject({ reportedOrders: record.reportedOrders })
  })
})
