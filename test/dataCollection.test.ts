import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { isTechnicalDataAllowed } from '../entrypoints/background/dataCollection'

// Pins that the `technicalAndInteraction` consent of Firefox is really respected.
//
// There is one contract to keep here: **the declaration (optional in wxt.config.ts) and the behavior do not drift
// apart.** Since 2026-09-12 the behavior is "when declined, nothing goes out" (D-7,
// entrypoints/background/dataCollection.ts). Before that, `TECHNICAL_PROPS` was stripped and the rest was sent, and
// this suite asserted that list. When the install UUID became the identity, that policy went away: the UUID is an
// identifier that exists only for analytics, so when this category is declined there is nothing to use as the
// distinct_id.
//
// **fakeBrowser imitates Chrome.** Its `permissions.contains` does not know `data_collection` and lets it pass, so
// without a stub the default is "allowed". The Firefox paths are therefore made by stubbing `contains` directly.

type FetchCall = { url: string; init: RequestInit }

function stubFetch(): FetchCall[] {
  const calls: FetchCall[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })

      if (String(url).includes('ipify')) {
        return new Response(JSON.stringify({ ip: '1.2.3.4' }), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    }),
  )

  return calls
}

/** The state where the user has turned technical data off in Firefox. */
function denyTechnical() {
  vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)
}

/** The state where it is on in Firefox (the default at install). */
function allowTechnical() {
  vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(true as any)
}

async function loadTrack() {
  vi.resetModules()
  return (await import('../entrypoints/background/analytics/track')).track
}

beforeEach(() => {
  vi.stubEnv('WXT_MIXPANEL_PROJECT_TOKEN', 'TEST-TOKEN')
  vi.spyOn(fakeBrowser.runtime, 'getPlatformInfo').mockResolvedValue({ os: 'mac' } as any)
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('isTechnicalDataAllowed', () => {
  it('is false when permissions.contains is false: turned off in Firefox', async () => {
    denyTechnical()

    await expect(isTechnicalDataAllowed()).resolves.toBe(false)
  })

  it('is true when permissions.contains is true', async () => {
    allowTechnical()

    await expect(isTechnicalDataAllowed()).resolves.toBe(true)
  })

  it('is true when it throws: Chrome does not know the data_collection key and throws in the argument validation', async () => {
    vi.spyOn(fakeBrowser.permissions, 'contains').mockRejectedValue(new Error("Unexpected property: 'data_collection'"))

    await expect(isTechnicalDataAllowed()).resolves.toBe(true)
  })

  it('asks for exactly one thing, technicalAndInteraction', async () => {
    const spy = vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(true as any)

    await isTechnicalDataAllowed()

    expect(spy).toHaveBeenCalledWith({ data_collection: ['technicalAndInteraction'] })
  })
})

describe('track: Firefox with technicalAndInteraction off (D-7)', () => {
  it('sends nothing and queues nothing, and does not even create the install record', async () => {
    denyTechnical()
    const calls = stubFetch()
    const track = await loadTrack()

    await expect(
      track('export', {
        $current_url: 'https://console.firebase.google.com/project/my-proj/firestore',
        integrity_samples: [{ index: 0, cause: 'not_cached', id_read: '"abc"' }],
        query: '1|WH|1|1/x|EQ|NUM|1/0',
        account_email: 'user@example.com',
        count_table: 10,
      }),
    ).resolves.toBe(false)

    expect(calls).toHaveLength(0)
    await expect(fakeBrowser.storage.local.get(null)).resolves.toEqual({})
    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})
  })
})

describe('track: with technicalAndInteraction on', () => {
  it('queues and sends to /import when the gate is open, so the allowed side is not cut down too', async () => {
    allowTechnical()
    const calls = stubFetch()
    const track = await loadTrack()

    await expect(track('export', { count_table: 10, format: 'csv', $screen_width: 1440 })).resolves.toBe(true)

    const call = calls.find((fetchCall) => fetchCall.url.includes('api.mixpanel.com/import'))
    expect(call).toBeDefined()

    const [event] = JSON.parse(String(call?.init.body))
    expect(event.event).toBe('export')
    expect(event.properties).toMatchObject({
      count_table: 10,
      format: 'csv',
      $screen_width: 1440,
      $os: 'mac',
      $lib_version: '9.9.9',
      install_origin: 'legacy',
    })
    expect(event.properties.distinct_id).toEqual(expect.any(String))
  })
})
