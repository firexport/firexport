import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import type { InstallRecord } from '../entrypoints/background/identity'
import { buildEvent, sendBatch, setProfile } from '../entrypoints/background/api/mixpanel.api'

// This is a regression test. It asserts the contract of the Mixpanel layer: making an event (buildEvent) and sending it
// (sendBatch) are separate, distinct_id is always the id of the install record, and $insert_id is a UUID.
//
// track() was split in two on 2026-09-12. Before that it also did the fetch here, all at once, and the caller gave the
// distinct_id, which was an email or a random number made on the spot. Now the caller gives the record, and there is no
// random number anywhere.
//
// The token is a fake set with vi.stubEnv. No payload made with the real token is ever snapshotted (the header comment
// of vitest.config.ts).

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const RECORD: InstallRecord = {
  id: 'install-uuid',
  origin: 'install',
  installedAt: '2026-09-03T01:02:03.000Z',
  cohortWeek: '2026-W36',
  firstVersion: '1.5.0',
  createdAt: 1,
  lastEmail: null,
  reportedOrders: [],
}

const ENV = { os: 'mac', version: '9.9.9', browser: 'chrome', ip: '1.2.3.4' }

type FetchCall = { url: string; init: RequestInit }

function stubFetch(respond: (url: string) => Promise<Response>): FetchCall[] {
  const calls: FetchCall[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return respond(String(url))
    }),
  )

  return calls
}

async function okIpify(url: string): Promise<Response> {
  if (url.includes('ipify')) {
    return new Response(JSON.stringify({ ip: '1.2.3.4' }), { status: 200 })
  }

  return new Response('{}', { status: 200 })
}

beforeEach(() => {
  vi.stubEnv('WXT_MIXPANEL_PROJECT_TOKEN', 'TEST-TOKEN')
  // Values that WXT's globals plugin defines in the build. vitest does not replace import.meta.env statically, so they
  // are empty here and are set by hand.
  vi.stubEnv('BROWSER', 'chrome')
  vi.spyOn(fakeBrowser.runtime, 'getPlatformInfo').mockResolvedValue({ os: 'mac' } as any)
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('buildEvent', () => {
  it('distinct_id and install_id are the id of the record, with no fallback to a random number made on the spot', () => {
    const { event, properties } = buildEvent('export', {}, RECORD, ENV)

    expect(event).toBe('export')
    expect(properties.distinct_id).toBe('install-uuid')
    expect(properties.install_id).toBe('install-uuid')
  })

  it('origin, cohortWeek and installedAt of the record go out as install_* properties, with null kept for legacy', () => {
    expect(buildEvent('export', {}, RECORD, ENV).properties).toMatchObject({
      install_origin: 'install',
      install_cohort_week: '2026-W36',
      installed_at: '2026-09-03T01:02:03.000Z',
    })

    const legacy = { ...RECORD, origin: 'legacy' as const, installedAt: null, cohortWeek: null }
    expect(buildEvent('export', {}, legacy, ENV).properties).toMatchObject({
      install_origin: 'legacy',
      install_cohort_week: null,
      installed_at: null,
    })
  })

  it('the record wins even when the caller gives distinct_id or install_id', () => {
    const { properties } = buildEvent('export', { distinct_id: 'user@example.com', install_id: 'x' }, RECORD, ENV)

    expect(properties.distinct_id).toBe('install-uuid')
    expect(properties.install_id).toBe('install-uuid')
  })

  it('$insert_id is a UUID (36 characters) and time is when the event is queued', () => {
    const { properties, queuedAt } = buildEvent('export', {}, RECORD, ENV, 1_700_000_000_000)

    expect(properties.$insert_id).toMatch(UUID_V4_PATTERN)
    expect(properties.$insert_id).toHaveLength(36)
    expect(properties.time).toBe(1_700_000_000_000)
    expect(queuedAt).toBe(1_700_000_000_000)
  })

  it('uses time and $insert_id when the caller gives them: purchased passes the order time and purchased-<order_id>', () => {
    const { properties, queuedAt } = buildEvent(
      'purchased',
      { time: 1_600_000_000_000, $insert_id: 'purchased-123' },
      RECORD,
      ENV,
      1_700_000_000_000,
    )

    expect(properties.time).toBe(1_600_000_000_000)
    expect(properties.$insert_id).toBe('purchased-123')
    // The TTL is measured from queuedAt, so an event with a past time is not dropped from the queue right away.
    expect(queuedAt).toBe(1_700_000_000_000)
  })

  it('carries the environment values (browser, $os, $lib_version, ip)', () => {
    expect(buildEvent('export', {}, RECORD, ENV).properties).toMatchObject({
      browser: 'chrome',
      $os: 'mac',
      $lib_version: '9.9.9',
      ip: '1.2.3.4',
    })
  })

  it('carries /project/<id>/ of $current_url as the project_id property, which is a property and not an identity', () => {
    const { properties } = buildEvent(
      'export',
      { $current_url: 'https://console.firebase.google.com/project/my-proj/firestore/databases/-default-/data' },
      RECORD,
      ENV,
    )

    expect(properties.project_id).toBe('my-proj')
    expect(properties.distinct_id).toBe('install-uuid')
  })

  it.each([
    ['no project segment', { $current_url: 'https://example.com/nothing' }],
    ['no $current_url', {}],
    ['not a URL', { $current_url: 'not a url' }],
  ])('%s: there is no project_id key at all', (_label, props) => {
    const { properties } = buildEvent('export', props, RECORD, ENV)

    expect('project_id' in properties).toBe(false)
  })

  it('the properties of the caller stay as they are', () => {
    const { properties } = buildEvent('export', { count_table: 3, account_email: 'a@b.c' }, RECORD, ENV)

    expect(properties).toMatchObject({ count_table: 3, account_email: 'a@b.c' })
  })
})

describe('sendBatch', () => {
  it('sends an array to /import?strict=1 with Basic auth, with queuedAt stripped', async () => {
    const calls = stubFetch(okIpify)

    const first = buildEvent('export', { a: 1 }, RECORD, ENV, 10)
    const second = buildEvent('installed', {}, RECORD, ENV, 20)
    const response = await sendBatch([first, second])

    expect(response.status).toBe(200)
    expect(calls).toHaveLength(1)

    const [call] = calls

    if (!call) {
      throw new Error('no /import call')
    }

    expect(call.url).toBe('https://api.mixpanel.com/import?strict=1')
    expect((call.init.headers as Record<string, string>).authorization).toBe(`Basic ${btoa('TEST-TOKEN:')}`)

    const body = JSON.parse(String(call.init.body))
    expect(body).toEqual([
      { event: 'export', properties: first.properties },
      { event: 'installed', properties: second.properties },
    ])
    expect(body[0]).not.toHaveProperty('queuedAt')
  })
})

describe('setProfile', () => {
  it('sends $set to /engage and returns ok', async () => {
    const calls = stubFetch(okIpify)

    await expect(
      setProfile({ distinctId: 'install-uuid', operator: '$set', profile: { $email: 'a@b.c' } }),
    ).resolves.toBe(true)

    expect(calls[0]?.url).toBe('https://api.mixpanel.com/engage?strict=1')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual([
      { $token: 'TEST-TOKEN', $distinct_id: 'install-uuid', $set: { $email: 'a@b.c' } },
    ])
  })

  it('$set_once has the same shape: the operator that writes once at install', async () => {
    const calls = stubFetch(okIpify)

    await setProfile({
      distinctId: 'install-uuid',
      operator: '$set_once',
      profile: { $created: '2026-09-03T00:00:00Z' },
    })

    expect(JSON.parse(String(calls[0]?.init.body))[0]).toEqual({
      $token: 'TEST-TOKEN',
      $distinct_id: 'install-uuid',
      $set_once: { $created: '2026-09-03T00:00:00Z' },
    })
  })

  it('ignoreTime adds $ignore_time, so that the $set of the user state (analytics/profile.ts) does not move Last Seen', async () => {
    const calls = stubFetch(okIpify)

    await setProfile({
      distinctId: 'install-uuid',
      operator: '$set',
      profile: { plan: 'basic', setting_csv_flatten: true, setting_logo_hidden: true },
      ignoreTime: true,
    })

    expect(JSON.parse(String(calls[0]?.init.body))[0]).toEqual({
      $token: 'TEST-TOKEN',
      $distinct_id: 'install-uuid',
      $set: { plan: 'basic', setting_csv_flatten: true, setting_logo_hidden: true },
      $ignore_time: true,
    })
  })

  it('returns false when the response is not ok, and the caller tries again next time', async () => {
    stubFetch(async () => new Response('{}', { status: 401 }))

    await expect(setProfile({ distinctId: 'x', operator: '$set', profile: { $email: 'a@b.c' } })).resolves.toBe(false)
  })
})

// The IP is cached in module scope (2026-09-17), so each case has to load a fresh module; otherwise the IP obtained by
// an earlier case leaks in.
async function loadReadEnv() {
  vi.resetModules()
  return (await import('../entrypoints/background/api/mixpanel.api')).readEnv
}

function ipifyCalls(calls: FetchCall[]): FetchCall[] {
  return calls.filter((call) => call.url.includes('ipify'))
}

describe('readEnv', () => {
  it('collects the platform, version, browser and IP', async () => {
    stubFetch(okIpify)
    const readEnv = await loadReadEnv()

    await expect(readEnv()).resolves.toEqual({
      os: 'mac',
      version: '9.9.9',
      browser: 'chrome',
      ip: '1.2.3.4',
    })
  })

  // This is a regression test. The IP is an extra property, not a precondition. A reject from ipify used to pass
  // straight through Promise.race and swallow the whole track: offline, the event was lost entirely.
  it('returns with an empty IP even when ipify rejects: failing to get the IP does not kill the event', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch')
    })
    const readEnv = await loadReadEnv()

    await expect(readEnv()).resolves.toMatchObject({ ip: '' })
  })

  it('gives an empty IP when ipify returns an error page that is not JSON', async () => {
    stubFetch(async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }))
    const readEnv = await loadReadEnv()

    await expect(readEnv()).resolves.toMatchObject({ ip: '' })
  })

  // This is a regression test (2026-09-17). When page_view was added, calling ipify for every event was replaced with a
  // cache.
  describe('IP cache', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('does not ask again within 10 minutes, and asks again after that', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-09-17T00:00:00Z'))
      const calls = stubFetch(okIpify)
      const readEnv = await loadReadEnv()

      await readEnv()
      vi.setSystemTime(Date.parse('2026-09-17T00:09:59Z'))
      await expect(readEnv()).resolves.toMatchObject({ ip: '1.2.3.4' })
      expect(ipifyCalls(calls)).toHaveLength(1)

      vi.setSystemTime(Date.parse('2026-09-17T00:10:00Z'))
      await readEnv()
      expect(ipifyCalls(calls)).toHaveLength(2)
    })

    it('shares one lookup between simultaneous calls', async () => {
      const calls = stubFetch(okIpify)
      const readEnv = await loadReadEnv()

      const envs = await Promise.all([readEnv(), readEnv(), readEnv()])

      expect(envs.map((env) => env.ip)).toEqual(['1.2.3.4', '1.2.3.4', '1.2.3.4'])
      expect(ipifyCalls(calls)).toHaveLength(1)
    })

    it('does not cache an empty IP, so the next event asks again', async () => {
      let fail = true
      const calls = stubFetch(async (url) => {
        if (fail) {
          throw new TypeError('Failed to fetch')
        }

        return okIpify(url)
      })
      const readEnv = await loadReadEnv()

      await expect(readEnv()).resolves.toMatchObject({ ip: '' })

      fail = false
      await expect(readEnv()).resolves.toMatchObject({ ip: '1.2.3.4' })
      expect(ipifyCalls(calls)).toHaveLength(2)
    })

    it('also caches a response that lost to the 1-second timeout: an empty IP this time, that IP the next', async () => {
      vi.useFakeTimers()
      let answer: (() => void) | undefined
      const calls = stubFetch(
        () =>
          new Promise<Response>((resolve) => {
            answer = () => {
              resolve(new Response(JSON.stringify({ ip: '5.6.7.8' }), { status: 200 }))
            }
          }),
      )
      const readEnv = await loadReadEnv()

      const first = readEnv()
      await vi.advanceTimersByTimeAsync(1000)
      await expect(first).resolves.toMatchObject({ ip: '' })

      answer?.()
      await vi.advanceTimersByTimeAsync(0)

      await expect(readEnv()).resolves.toMatchObject({ ip: '5.6.7.8' })
      expect(ipifyCalls(calls)).toHaveLength(1)
    })
  })
})
