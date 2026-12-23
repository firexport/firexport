import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. It asserts the user state on the Mixpanel profile (2026-09-28,
// background/analytics/profile.ts) as the correct behavior: what is read from this device's storage and under which
// name (a key name is a contract the moment it goes out); that it is only sent on a change, and then in full; that a
// failure is not recorded, so the next trigger sends it again; that nothing happens under D-7; that only one runs at a
// time; and that a change of a watched key is held briefly and then sent. It also checks that the license key is
// **not** in what is sent. When query history was removed on 2026-10-23, its two counts (`query_history_count`,
// `query_history_starred`) were taken out: this checks that even with `queryHistory` left on the device it is neither
// read nor sent (a deliberately changed expectation).
//
// mixpanel.api is mocked as a whole submodule (the barrel is not mocked). identity keeps the record promise at module
// scope and profile keeps its inflight promise and timer there, so each case uses vi.resetModules() + a dynamic import.

const api = vi.hoisted(() => ({
  setProfile: vi.fn(async (_args: any) => true),
}))

vi.mock('../entrypoints/background/api/mixpanel.api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../entrypoints/background/api/mixpanel.api')>()

  return { ...original, setProfile: api.setProfile }
})

const RECORD = {
  id: 'install-uuid',
  origin: 'install',
  installedAt: '2026-09-03T01:02:03.000Z',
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

/**
 * The shape of a query history entry from before 2026-10-23. Such values may remain on a device that has not been
 * updated yet (background/index.ts deletes them on update).
 */
function historyEntry(scopeName: string, pinned = false) {
  return {
    url: `https://console.firebase.google.com/project/p1/firestore/databases/-default-/data?view=query-view&scopeType=collection&scopeName=${scopeName}`,
    project: 'p1',
    database: '(default)',
    scopeType: 'collection',
    scopeName,
    query: '1|LIM|3/100',
    at: 1,
    ...(pinned ? { pinned: true } : {}),
  }
}

async function loadProfile() {
  vi.resetModules()
  return await import('../entrypoints/background/analytics/profile')
}

/** The arguments setProfile received. */
function profileCalls(): any[] {
  return api.setProfile.mock.calls.map((call) => call[0])
}

function denyTechnical() {
  vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)
}

beforeEach(async () => {
  api.setProfile.mockReset().mockImplementation(async () => true)
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
  await fakeBrowser.storage.local.set({ install: RECORD })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('toProfileState: names and rules for reading storage', () => {
  it('with nothing stored, everything is the default: basic, off, 0', async () => {
    const { toProfileState } = await loadProfile()

    expect(toProfileState({}, {}, false)).toEqual(DEFAULT_STATE)
  })

  it('reads the storage key of each feature by the rules of that feature', async () => {
    const { toProfileState } = await loadProfile()

    const state = toProfileState(
      {
        exportOptions: {
          flattenCsv: true,
          csvDelimiter: 'semicolon',
          documentPath: true,
          documentTimes: true,
          jsonLayout: 'lines',
          timestampFormat: 'unixMillis',
          referenceFormat: 'path',
          jsonTypes: true,
        },
        readMeterTabHidden: true,
        displayOptions: { popupTheme: 'dark', hideLogo: true },
        // The leftover Panel view hint state (2026-12-14) and query history (2026-10-23) are not read.
        panelHintDismissedAt: 1_700_000_000_000,
        queryHistory: [historyEntry('/a', true), historyEntry('/b'), historyEntry('/c', true)],
        // Quick queries only as a count; entries of an unknown shape are not counted (2026-10-23).
        quickQueries: [
          { id: 'a', project: 'p', database: '(default)', name: 'Newest', filters: [], sorts: [], createdAt: 1 },
          { id: 'b', project: 'q', database: 'named', name: 'Name', filters: [], sorts: [], createdAt: 2 },
          { id: 'c' },
        ],
      },
      { licenseKey: 'key', instanceId: 'instance' },
      false,
    )

    expect(state).toEqual({
      plan: 'advanced',
      setting_csv_flatten: true,
      setting_csv_delimiter: 'semicolon',
      setting_document_path: true,
      setting_document_times: true,
      setting_json_layout: 'lines',
      setting_timestamp_format: 'unixMillis',
      setting_reference_format: 'path',
      setting_json_types: true,
      setting_read_meter_tab_hidden: true,
      setting_popup_theme: 'dark',
      setting_logo_hidden: true,
      quick_query_count: 2,
    })
  })

  it('does not read a non-boolean value as on', async () => {
    const { toProfileState } = await loadProfile()

    const state = toProfileState(
      {
        exportOptions: { flattenCsv: 'yes', documentPath: 1, documentTimes: 'true', csvDelimiter: ';' },
        readMeterTabHidden: 'true',
        displayOptions: { popupTheme: 'sepia', hideLogo: 'true' },
      },
      {},
      false,
    )

    expect(state).toEqual(DEFAULT_STATE)
  })

  it('plan: advanced needs both the license key and the instance ID. The dev stub is advanced too', async () => {
    const { toProfileState } = await loadProfile()

    expect(toProfileState({}, { licenseKey: 'key' }, false).plan).toBe('basic')
    expect(toProfileState({}, { instanceId: 'instance' }, false).plan).toBe('basic')
    expect(toProfileState({}, {}, true).plan).toBe('advanced')
  })

  // 2026-10-07: the 5-pass pack is judged the same way as at the gate of the console tab (gateLicense in
  // licenseStore.ts). An expired pass is basic even if its key is still there.
  it('plan: the 5-pass pack is advanced within 72 hours and basic after that. A lifetime license ignores the time', async () => {
    const { toProfileState } = await loadProfile()
    const start = Date.UTC(2026, 9, 7, 12, 0, 0)
    const pass = {
      licenseKey: 'key',
      instanceId: 'instance',
      variantId: 2178354,
      passStartedAt: '2026-10-07T12:00:00.000Z',
      passInstanceId: 'instance',
    }

    expect(toProfileState({}, pass, false, start + 60_000).plan).toBe('advanced')
    expect(toProfileState({}, pass, false, start + 72 * 60 * 60 * 1000).plan).toBe('basic')
    expect(toProfileState({}, { ...pass, variantId: 621271 }, false, start + 1e12).plan).toBe('advanced')
    // A device on an old version overwrote only the key and instance with a lifetime license: the leftover pass fields
    // (the start of another instance) do not turn that key into basic.
    expect(toProfileState({}, { ...pass, instanceId: 'lifetime-instance' }, false, start + 1e12).plan).toBe('advanced')
  })
})

describe('touchesProfile', () => {
  it('watched keys only: settings and stubs in local, the license in sync', async () => {
    const { touchesProfile } = await loadProfile()

    for (const key of ['exportOptions', 'readMeterTabHidden', 'displayOptions', 'devAdvancedStub', 'devBasicStub']) {
      expect(touchesProfile({ [key]: {} }, 'local')).toBe(true)
    }
    expect(touchesProfile({ licenseKey: {} }, 'sync')).toBe(true)
    expect(touchesProfile({ instanceId: {} }, 'sync')).toBe(true)
  })

  it('filters out other frequently written keys and other areas: read meter sessions, the analytics queue, the console language, the sent record itself, the removed query history and Panel view hint', async () => {
    const { touchesProfile } = await loadProfile()

    for (const key of [
      'readMeter:abc',
      'analyticsQueue',
      'install',
      'consoleLang',
      'analyticsProfile',
      'queryHistory',
      'panelHintDismissedAt',
    ]) {
      expect(touchesProfile({ [key]: {} }, 'local')).toBe(false)
    }
    // The same name in a different area does not count.
    expect(touchesProfile({ exportOptions: {} }, 'sync')).toBe(false)
    expect(touchesProfile({ licenseKey: {} }, 'local')).toBe(false)
    expect(touchesProfile({ exportOptions: {} }, 'session')).toBe(false)
  })
})

describe('syncProfile', () => {
  it('on the first run, sets the whole current state with $set without moving Last Seen, and records what was sent', async () => {
    await fakeBrowser.storage.local.set({ readMeterTabHidden: true, exportOptions: { flattenCsv: true } })
    const { syncProfile } = await loadProfile()

    await syncProfile()

    const expected = { ...DEFAULT_STATE, setting_read_meter_tab_hidden: true, setting_csv_flatten: true }
    expect(profileCalls()).toEqual([
      { distinctId: 'install-uuid', operator: '$set', profile: expected, ignoreTime: true },
    ])
    await expect(fakeBrowser.storage.local.get('analyticsProfile')).resolves.toEqual({
      analyticsProfile: { id: 'install-uuid', state: expected },
    })
  })

  it('does not send again when nothing changed, and sends everything again when anything did', async () => {
    const { syncProfile } = await loadProfile()

    await syncProfile()
    await syncProfile()
    expect(api.setProfile).toHaveBeenCalledTimes(1)

    await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: false, documentPath: true } })
    await syncProfile()

    expect(api.setProfile).toHaveBeenCalledTimes(2)
    expect(profileCalls()[1].profile).toEqual({ ...DEFAULT_STATE, setting_document_path: true })
  })

  it('records nothing when the send is not ok or throws: the next trigger sends it again', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    api.setProfile.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('network down'))
    const { syncProfile } = await loadProfile()

    await syncProfile()
    await syncProfile()
    await expect(fakeBrowser.storage.local.get('analyticsProfile')).resolves.toEqual({})

    await syncProfile()
    expect(api.setProfile).toHaveBeenCalledTimes(3)
    await expect(fakeBrowser.storage.local.get('analyticsProfile')).resolves.toMatchObject({
      analyticsProfile: { id: 'install-uuid' },
    })
  })

  it('sends the same state again when the install ID changed: the sent record belongs to that install', async () => {
    await fakeBrowser.storage.local.set({ analyticsProfile: { id: 'someone-else', state: DEFAULT_STATE } })
    const { syncProfile } = await loadProfile()

    await syncProfile()

    expect(profileCalls()).toEqual([expect.objectContaining({ distinctId: 'install-uuid', profile: DEFAULT_STATE })])
  })

  it('does not include leftover query history: no URL, collection or query, and no counts. No license key either', async () => {
    await fakeBrowser.storage.local.set({ queryHistory: [historyEntry('/secret-collection', true)] })
    await fakeBrowser.storage.sync.set({ licenseKey: 'LICENSE-KEY-VALUE', instanceId: 'INSTANCE-ID-VALUE' })
    const { syncProfile } = await loadProfile()

    await syncProfile()

    const sent = JSON.stringify(profileCalls())
    expect(sent).not.toContain('secret-collection')
    expect(sent).not.toContain('LIM')
    expect(sent).not.toContain('LICENSE-KEY-VALUE')
    expect(sent).not.toContain('INSTANCE-ID-VALUE')
    expect(profileCalls()[0].profile).toEqual({ ...DEFAULT_STATE, plan: 'advanced' })
  })

  it('with the dev basic stub on, plan is basic even with a real license: the same decision as in the console tab', async () => {
    await fakeBrowser.storage.sync.set({ licenseKey: 'LICENSE-KEY-VALUE', instanceId: 'INSTANCE-ID-VALUE' })
    await fakeBrowser.storage.local.set({ devBasicStub: true })
    const { syncProfile } = await loadProfile()

    await syncProfile()

    expect(profileCalls()[0].profile).toMatchObject({ plan: 'basic' })
  })

  it('when technical data is declined, neither reads, sends nor records anything (D-7)', async () => {
    denyTechnical()
    const { syncProfile } = await loadProfile()

    await syncProfile()

    expect(api.setProfile).not.toHaveBeenCalled()
    await expect(fakeBrowser.storage.local.get('analyticsProfile')).resolves.toEqual({})
  })

  it('does not send when storage cannot be read: sending defaults blindly would overwrite the profile of a user who turned things on', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.sync, 'get').mockRejectedValue(new Error('sync unavailable'))
    const { syncProfile } = await loadProfile()

    await expect(syncProfile()).resolves.toBeUndefined()

    expect(api.setProfile).not.toHaveBeenCalled()
  })

  it('runs one at a time: when called while running, reads again and sends once more after it finishes', async () => {
    let release: (ok: boolean) => void = () => {}
    api.setProfile.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
    )
    const { syncProfile } = await loadProfile()

    const first = syncProfile()
    await vi.waitFor(() => expect(api.setProfile).toHaveBeenCalledTimes(1))

    await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    const second = syncProfile()
    const third = syncProfile()
    // No second request goes out while one is running.
    expect(api.setProfile).toHaveBeenCalledTimes(1)

    release(true)
    await Promise.all([first, second, third])

    expect(api.setProfile).toHaveBeenCalledTimes(2)
    expect(profileCalls()[1].profile).toEqual({ ...DEFAULT_STATE, setting_read_meter_tab_hidden: true })
    await expect(fakeBrowser.storage.local.get('analyticsProfile')).resolves.toEqual({
      analyticsProfile: { id: 'install-uuid', state: { ...DEFAULT_STATE, setting_read_meter_tab_hidden: true } },
    })
  })
})

describe('scheduleProfileSync', () => {
  it('collects for PROFILE_SYNC_DELAY_MS and sends once', async () => {
    vi.useFakeTimers()
    const { PROFILE_SYNC_DELAY_MS, scheduleProfileSync } = await loadProfile()

    scheduleProfileSync()
    scheduleProfileSync()
    await vi.advanceTimersByTimeAsync(PROFILE_SYNC_DELAY_MS - 1)
    expect(api.setProfile).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(api.setProfile).toHaveBeenCalledTimes(1))
  })
})
