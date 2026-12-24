import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. It asserts the wiring of the background entrypoint: onInstalled seeds the install record
// (for install, together with `installed` in a single set), and onStartup sends what is left in the queue.
//
// From 2026-08-31 to 2026-09-12 this suite asserted "nothing is attached to onInstalled" (the decision to remove the
// install UUID). That was reverted later: installs are now the denominator. "Writes nothing to storage.sync" still
// holds. The record lives in local.
//
// 2026-09-22: for install with `onboarding` tour, one welcome tab is opened (onboarding.ts). It is not opened for other
// values or reasons, and if the tab fails, the uninstall page registration and the queue are unaffected. The tab and
// the uninstall page are started right after the record is written, so they do not wait for Mixpanel's responses
// (`/import`, `/engage`); the case where no response comes has its own tests. The assertions of the earlier cases did
// not change: only beforeEach grew, seeding management.getSelf and tabs.create (fakeBrowser does not implement the
// former and throws).
//
// 2026-09-28: once the record is settled, the user state is written to the profile with `$set` (analytics/profile.ts),
// on install, update and startup, and when a watched storage key changes. So the cases that counted `setProfile` now
// count only the `$set_once` of the install (`setOnceCalls`). The meaning of the assertion is unchanged: "the install
// flow finished, sending included". The "does not touch the profile" of update became "no `$set_once`, only a single
// state `$set` goes out". Those two and the storage listener are asserted by the describe at the very bottom.
//
// 2026-10-23: query history was removed. On update, the `storage.local.queryHistory` that the feature left behind
// (query builder URLs, collection paths, filter values) is deleted once. Other keys are not touched, and if the
// deletion fails, everything else goes on. Its two counts were also taken out of the profile state (DEFAULT_STATE
// below).
//
// When defineBackground is given a function it returns the definition object { main }, so main of the default export is
// called directly (the same property as defineContentScript in appContent.entry.test.ts). identity and queue have
// module-scope state, so each time a fresh module is loaded with vi.resetModules() + a dynamic import. The listeners
// are cleared for each case by fakeBrowser.reset() in setup.ts.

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
/** The last digit is even (0). */
const TOUR_ID = '00000000-0000-4000-8000-0000000000a0'
/** The last digit is odd (1). In 1.4.7 this was the holdout, so no tab was opened. */
const ODD_ID = '00000000-0000-4000-8000-0000000000a1'

async function loadAndRunBackground() {
  vi.resetModules()
  const module = await import('../entrypoints/background')
  const { main } = module.default

  if (typeof main !== 'function') {
    throw new Error('no main in background definition')
  }

  main()
}

async function storedRecord(): Promise<any> {
  const { install } = await fakeBrowser.storage.local.get('install')
  return install
}

function sentEvents(): any[] {
  return api.sendBatch.mock.calls.flatMap((call) => (call as unknown as [any[]])[0])
}

/** The arguments setProfile received with that operator. */
function profileCalls(operator: '$set' | '$set_once'): any[] {
  return api.setProfile.mock.calls
    .map((call) => (call as unknown as [any])[0])
    .filter((args) => args.operator === operator)
}

/** The `$set_once` of the install. */
function setOnceCalls(): any[] {
  return profileCalls('$set_once')
}

let setUninstallURL: ReturnType<typeof vi.fn>
let createTab: ReturnType<typeof vi.fn>

/** The parameters of the registered uninstall page URLs. */
function uninstallParams(): Record<string, string>[] {
  return setUninstallURL.mock.calls.map((call) => Object.fromEntries(new URL((call as [string])[0]).searchParams))
}

beforeEach(() => {
  // fakeBrowser does not implement setUninstallURL and throws.
  setUninstallURL = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL').mockResolvedValue() as unknown as ReturnType<
    typeof vi.fn
  >
  createTab = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({ id: 1 } as any) as unknown as ReturnType<
    typeof vi.fn
  >
  // fakeBrowser does not implement management.getSelf and throws. Seed the value of a store install.
  vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({ installType: 'normal' } as any)
  api.setProfile.mockReset().mockImplementation(async () => true)
  api.sendBatch.mockReset().mockImplementation(async () => new Response('{}', { status: 200 }))
  api.readEnv
    .mockReset()
    .mockImplementation(async () => ({ os: 'mac', version: '9.9.9', browser: 'chrome', ip: '1.2.3.4' }))
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
})

describe('background entrypoint', () => {
  it('registers the message listener', async () => {
    await loadAndRunBackground()

    expect(fakeBrowser.runtime.onMessage.hasListeners()).toBe(true)
  })

  it('onInstalled(install): the install record and analyticsQueue are created in a single set, and installed goes out', async () => {
    const set = vi.spyOn(fakeBrowser.storage.local, 'set')
    await loadAndRunBackground()

    // main() alone does not seed anything yet: the seeding hangs on onInstalled.
    await expect(storedRecord()).resolves.toBeUndefined()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(setOnceCalls()).toHaveLength(1))

    const record = await storedRecord()
    expect(record.id).toMatch(UUID_V4_PATTERN)
    expect(record.origin).toBe('install')

    const atomic = set.mock.calls.find((call) => {
      const arg = (call as unknown as [Record<string, unknown>])[0]
      return 'install' in arg && 'analyticsQueue' in arg
    })
    expect(atomic).toBeDefined()

    expect(sentEvents()).toHaveLength(1)
    expect(sentEvents()[0]).toMatchObject({
      event: 'installed',
      properties: { install_reason: 'install', distinct_id: record.id, install_origin: 'install' },
    })
  })

  it('onInstalled(update): without a record, only creates a legacy one and does not send installed', async () => {
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })
    await vi.waitFor(async () => expect(await storedRecord()).toBeDefined())
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    const record = await storedRecord()
    expect(record).toMatchObject({ origin: 'legacy', installedAt: null, cohortWeek: null })
    expect(api.sendBatch).not.toHaveBeenCalled()
    expect(setOnceCalls()).toHaveLength(0)
  })

  it('onInstalled(update): does not overwrite an existing record', async () => {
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
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })

    await expect(storedRecord()).resolves.toEqual(existing)
    expect(api.sendBatch).not.toHaveBeenCalled()
  })

  // 2026-10-23: query history was removed. Its entries are the user's collection paths and filter values, so they are
  // not left behind with nobody reading them.
  // The same goes for the unsent text of the feedback form, which was removed after 2.1.0.
  it('onInstalled(update): deletes what removed features left (queryHistory, feedbackDraft) and leaves other keys alone', async () => {
    const exportOptions = { flattenCsv: true }
    await fakeBrowser.storage.local.set({
      queryHistory: [{ url: 'https://console.firebase.google.com/project/p/firestore', scopeName: '/secret' }],
      feedbackDraft: { kind: 'bug', message: 'unsent', email: 'me@example.com' },
      exportOptions,
    })
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })

    await vi.waitFor(async () => {
      expect(await fakeBrowser.storage.local.get(['queryHistory', 'feedbackDraft'])).toEqual({})
    })
    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({ exportOptions })
  })

  it('onInstalled(install): does not go to delete query history (there is nothing to delete)', async () => {
    const remove = vi.spyOn(fakeBrowser.storage.local, 'remove')
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(setOnceCalls()).toHaveLength(1))

    expect(remove).not.toHaveBeenCalledWith(['queryHistory', 'feedbackDraft'])
  })

  it('onInstalled(update): the record and the profile are unaffected when query history cannot be deleted', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.local, 'remove').mockRejectedValue(new Error('storage'))
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })

    await vi.waitFor(async () => expect(await storedRecord()).toBeDefined())
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))
  })

  it('onStartup: sends the queue that the last session could not send', async () => {
    const pending = {
      event: 'export',
      properties: { $insert_id: 'left-over', time: 1, distinct_id: 'install-1' },
      queuedAt: Date.now(),
    }
    await fakeBrowser.storage.local.set({ analyticsQueue: [pending] })
    await loadAndRunBackground()

    await fakeBrowser.runtime.onStartup.trigger()
    await vi.waitFor(() => expect(api.sendBatch).toHaveBeenCalledTimes(1))

    expect(sentEvents()[0].properties.$insert_id).toBe('left-over')
    await expect(fakeBrowser.storage.local.get('analyticsQueue')).resolves.toEqual({ analyticsQueue: [] })
  })

  it('onInstalled(install): registers the uninstall page URL with that install ID', async () => {
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))

    const record = await storedRecord()
    expect(uninstallParams()[0]).toMatchObject({ id: record.id, origin: 'install', v: '9.9.9' })
  })

  it('onInstalled(update): registers again with the current version. Existing installs get registered the moment they update to this version', async () => {
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))

    const record = await storedRecord()
    expect(uninstallParams()[0]).toMatchObject({ id: record.id, origin: 'legacy', v: '9.9.9' })
  })

  it('onStartup: registers again', async () => {
    await fakeBrowser.storage.local.set({
      install: {
        id: 'existing-id',
        origin: 'install',
        installedAt: '2026-09-01T00:00:00.000Z',
        cohortWeek: '2026-W36',
        firstVersion: '1.4.5',
        createdAt: 1,
        lastEmail: null,
        reportedOrders: [],
      },
    })
    await loadAndRunBackground()

    await fakeBrowser.runtime.onStartup.trigger()
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))

    expect(uninstallParams()[0]).toMatchObject({ id: 'existing-id', installed_at: '2026-09-01T00:00:00.000Z' })
  })

  it('sends the queue even when registering the uninstall page fails: the two do not wait for each other', async () => {
    setUninstallURL.mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(setOnceCalls()).toHaveLength(1))

    expect(sentEvents().map((event) => event.event)).toEqual(['installed'])
  })

  it('still writes nothing to storage.sync: this is per install, so sync is the wrong place', async () => {
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(setOnceCalls()).toHaveLength(1))
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})
  })
})

describe('background entrypoint: welcome tab (2026-09-22)', () => {
  beforeEach(() => {
    // vitest does not have WXT's BROWSER global (same as mixpanel.api.test.ts).
    vi.stubEnv('BROWSER', 'chrome')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** Picks the id of the next install record. Creating the record is the first call of randomUUID. */
  function nextRecordId(id: typeof TOUR_ID | typeof ODD_ID) {
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(id)
  }

  /**
   * Waits until the chain of onInstalled is done. The uninstall page and the tab are started right after the record is
   * written, and sending comes after them. All mocks resolve immediately, so 10ms after the uninstall page registration
   * the sending is done too.
   */
  async function settleInstalled() {
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10)
    })
  }

  function openedUrls(): string[] {
    return createTab.mock.calls.map((call) => (call as [{ url: string }])[0].url)
  }

  it('opens exactly one welcome page on install without console tabs (tour)', async () => {
    nextRecordId(TOUR_ID)
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(createTab).toHaveBeenCalledTimes(1))
    await settleInstalled()

    expect(createTab).toHaveBeenCalledTimes(1)
    const [url = ''] = openedUrls()
    expect(url.startsWith('http://localhost:3001/welcome/')).toBe(true)
    const record = await storedRecord()
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      id: TOUR_ID,
      origin: 'install',
      installed_at: record.installedAt,
      cohort: record.cohortWeek,
      v: '9.9.9',
      browser: 'chrome',
      ct: '0',
      arm: 'tour',
    })
    expect(sentEvents()[0].properties).toMatchObject({ distinct_id: TOUR_ID, onboarding: 'tour' })
  })

  it('opens the tab for an install whose last digit is odd too: there is no control group (2026-09-23)', async () => {
    nextRecordId(ODD_ID)
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(createTab).toHaveBeenCalledTimes(1))
    await settleInstalled()

    expect(createTab).toHaveBeenCalledTimes(1)
    expect(new URL(openedUrls()[0] ?? '').searchParams.get('id')).toBe(ODD_ID)
    expect(sentEvents()[0].properties.onboarding).toBe('tour')
  })

  it('does not open it when a console tab is open (console_open)', async () => {
    nextRecordId(TOUR_ID)
    vi.spyOn(fakeBrowser.tabs, 'query').mockResolvedValue([
      { url: 'https://console.firebase.google.com/project/p/overview' },
    ] as any)
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await settleInstalled()

    expect(createTab).not.toHaveBeenCalled()
    expect(sentEvents()[0].properties.onboarding).toBe('console_open')
  })

  it('does not open it for an install forced by an organization (admin)', async () => {
    nextRecordId(TOUR_ID)
    vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({ installType: 'admin' } as any)
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await settleInstalled()

    expect(createTab).not.toHaveBeenCalled()
    expect(sentEvents()[0].properties.onboarding).toBe('admin')
  })

  it('does not open it on update, even when a new record is created', async () => {
    nextRecordId(TOUR_ID)
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })
    await settleInstalled()

    await expect(storedRecord()).resolves.toMatchObject({ id: TOUR_ID, origin: 'legacy' })
    expect(createTab).not.toHaveBeenCalled()
  })

  it('does not open it on install when no new record was written (an old legacy one)', async () => {
    await fakeBrowser.storage.local.set({
      install: {
        id: TOUR_ID,
        origin: 'legacy',
        installedAt: null,
        cohortWeek: null,
        firstVersion: '1.4.5',
        createdAt: Date.now() - 61_000,
        lastEmail: null,
        reportedOrders: [],
      },
    })
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await settleInstalled()

    expect(createTab).not.toHaveBeenCalled()
    expect(api.sendBatch).not.toHaveBeenCalled()
  })

  it('when the tab cannot be opened, the uninstall page is still registered and installed still goes out: the three do not wait for each other', async () => {
    nextRecordId(TOUR_ID)
    createTab.mockRejectedValue(new Error('boom'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(createTab).toHaveBeenCalledTimes(1))
    await settleInstalled()

    expect(uninstallParams()[0]).toMatchObject({ id: TOUR_ID, origin: 'install' })
    expect(sentEvents().map((event) => event.event)).toEqual(['installed'])
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
  })

  it('the welcome tab and the uninstall page are unaffected when sending the profile throws: installs that block Mixpanel get the tour too', async () => {
    nextRecordId(TOUR_ID)
    api.setProfile.mockRejectedValue(new Error('network down'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(createTab).toHaveBeenCalledTimes(1))
    await settleInstalled()

    expect(uninstallParams()[0]).toMatchObject({ id: TOUR_ID })
  })

  it('when /import does not respond, the welcome tab and the uninstall page still start right away: they do not wait for the send', async () => {
    nextRecordId(TOUR_ID)
    api.sendBatch.mockImplementation(() => new Promise<Response>(() => {}))
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(createTab).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))

    expect(new URL(openedUrls()[0] ?? '').searchParams.get('id')).toBe(TOUR_ID)
    expect(uninstallParams()[0]).toMatchObject({ id: TOUR_ID })
    // The send is hanging. installed is in storage, so it goes out the next time the worker wakes up.
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.setProfile).not.toHaveBeenCalled()
    const { analyticsQueue } = await fakeBrowser.storage.local.get('analyticsQueue')
    expect((analyticsQueue as any[]).map((item) => item.properties.onboarding)).toEqual(['tour'])
  })

  it('when /engage does not respond, the welcome tab and the uninstall page still start right away', async () => {
    nextRecordId(TOUR_ID)
    api.setProfile.mockImplementation(() => new Promise<boolean>(() => {}))
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(createTab).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(api.setProfile).toHaveBeenCalledTimes(1))

    expect(sentEvents().map((event) => event.event)).toEqual(['installed'])
  })
})

describe('background entrypoint: user state on the profile (2026-09-28)', () => {
  const EXISTING = {
    id: 'existing-id',
    origin: 'install',
    installedAt: '2026-09-01T00:00:00.000Z',
    cohortWeek: '2026-W36',
    firstVersion: '1.4.9',
    createdAt: 1,
    lastEmail: null,
    reportedOrders: [],
  }

  const DEFAULT_STATE = {
    plan: 'basic',
    setting_csv_flatten: false,
    setting_csv_delimiter: 'comma',
    setting_document_path: false,
    setting_document_times: false,
    setting_json_layout: 'array',
    setting_timestamp_format: 'iso',
    setting_reference_format: 'name',
    setting_json_types: false,
    setting_read_meter_tab_hidden: false,
    setting_popup_theme: 'device',
    setting_logo_hidden: false,
    quick_query_count: 0,
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('install: the default state goes out once, separately from `$set_once`', async () => {
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' })
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    const record = await storedRecord()
    expect(profileCalls('$set')[0]).toEqual({
      distinctId: record.id,
      operator: '$set',
      profile: DEFAULT_STATE,
      ignoreTime: true,
    })
    expect(setOnceCalls()).toHaveLength(1)
  })

  it('update: an install from before this release gets its current state filled in the moment it updates', async () => {
    await fakeBrowser.storage.local.set({
      install: EXISTING,
      readMeterTabHidden: true,
      exportOptions: { flattenCsv: true, documentPath: false },
    })
    await loadAndRunBackground()

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' })
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    expect(profileCalls('$set')[0]).toMatchObject({
      distinctId: 'existing-id',
      profile: { ...DEFAULT_STATE, setting_read_meter_tab_hidden: true, setting_csv_flatten: true },
    })
  })

  it('onStartup: makes no request when the state equals what was sent, and sends it when it differs (a change the last session could not send)', async () => {
    await fakeBrowser.storage.local.set({
      install: EXISTING,
      analyticsProfile: { id: 'existing-id', state: DEFAULT_STATE },
    })
    await loadAndRunBackground()

    await fakeBrowser.runtime.onStartup.trigger()
    await vi.waitFor(() => expect(setUninstallURL).toHaveBeenCalledTimes(1))
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10)
    })
    expect(api.setProfile).not.toHaveBeenCalled()

    await fakeBrowser.storage.local.set({
      analyticsProfile: { id: 'existing-id', state: { ...DEFAULT_STATE, setting_logo_hidden: true } },
    })
    await fakeBrowser.runtime.onStartup.trigger()
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    expect(profileCalls('$set')[0].profile).toEqual(DEFAULT_STATE)
  })

  it('sends once, PROFILE_SYNC_DELAY_MS after a watched key changes: the popup and console tabs send nothing to the background', async () => {
    await fakeBrowser.storage.local.set({ install: EXISTING })
    vi.useFakeTimers()
    await loadAndRunBackground()
    const { PROFILE_SYNC_DELAY_MS } = await import('../entrypoints/background/analytics/profile')

    await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: false, documentPath: true } })
    await vi.advanceTimersByTimeAsync(PROFILE_SYNC_DELAY_MS - 1)
    expect(api.setProfile).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    expect(profileCalls('$set')[0].profile).toEqual({
      ...DEFAULT_STATE,
      setting_read_meter_tab_hidden: true,
      setting_document_path: true,
    })
  })

  it('plan goes out as advanced when a license (storage.sync) appears', async () => {
    await fakeBrowser.storage.local.set({ install: EXISTING })
    vi.useFakeTimers()
    await loadAndRunBackground()
    const { PROFILE_SYNC_DELAY_MS } = await import('../entrypoints/background/analytics/profile')

    await fakeBrowser.storage.sync.set({ licenseKey: 'key', instanceId: 'instance' })
    await vi.advanceTimersByTimeAsync(PROFILE_SYNC_DELAY_MS)
    await vi.waitFor(() => expect(profileCalls('$set')).toHaveLength(1))

    expect(profileCalls('$set')[0].profile.plan).toBe('advanced')
  })

  it('does nothing when other keys change (read meter sessions, analytics queue, console language)', async () => {
    await fakeBrowser.storage.local.set({ install: EXISTING })
    vi.useFakeTimers()
    await loadAndRunBackground()
    const { PROFILE_SYNC_DELAY_MS } = await import('../entrypoints/background/analytics/profile')

    await fakeBrowser.storage.local.set({ 'readMeter:abc': { v: 1 }, analyticsQueue: [], consoleLang: 'ko' })
    await vi.advanceTimersByTimeAsync(PROFILE_SYNC_DELAY_MS * 2)

    expect(api.setProfile).not.toHaveBeenCalled()
  })
})
