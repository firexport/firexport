import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. It asserts the identity contract of the track message handler: distinct_id is **always the
// install UUID**, and the account email is not the identity but the `account_email` property and the profile `$email`.
//
// On 2026-09-12 this was turned into the exact opposite. Until then this suite pinned "without a userId, distinct_id is
// random", "a new one is drawn every time" and "the install_id property is not included" as the contract, a record of
// the 2026-08-31 decision to remove the install UUID. Looking at things per install cohort needs installs as the
// denominator, so that base was put back (docs/analytics.md).
//
// mixpanel.api is not mocked here: only fetch is stubbed, and identity, queue and track run for real so that we look at
// the /import body. That way "the record's id goes out as distinct_id" is asserted at the end of the pipe. There is
// module-scope state (the record cache, the queue chain), so each case uses vi.resetModules() + a dynamic import.

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const TAB = {
  url: 'https://console.firebase.google.com/project/p1/firestore/databases/-default-/data',
  title: 'Users of my-shop - Firestore',
  height: 800,
  width: 1200,
}

type FetchCall = { url: string; body: any }

function stubFetch(): FetchCall[] {
  const calls: FetchCall[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      const text = String(url)
      calls.push({ url: text, body: init?.body ? JSON.parse(String(init.body)) : null })

      if (text.includes('ipify')) {
        return new Response(JSON.stringify({ ip: '1.2.3.4' }), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    }),
  )

  return calls
}

function importedEvents(calls: FetchCall[]): any[] {
  return calls.filter((call) => call.url.includes('api.mixpanel.com/import')).flatMap((call) => call.body)
}

function engageCalls(calls: FetchCall[]): any[] {
  return calls.filter((call) => call.url.includes('api.mixpanel.com/engage')).flatMap((call) => call.body)
}

async function loadTrackHandler() {
  vi.resetModules()
  const { analyticsHandler } = await import('../entrypoints/background/message/analytics.message')
  const track = analyticsHandler.track

  if (!track) {
    throw new Error('no track handler')
  }

  return track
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

describe('analyticsHandler.track', () => {
  // Reversed on 2026-09-17. Before that it was "sends nothing without ctx.tab", because only console events came
  // through this path. When the popup's ui_view started coming without a tab, it was changed to send with just the tab
  // properties left out.
  it('without ctx.tab (popup), sends with only the tab properties left out; distinct_id is still the install UUID', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: { a: 1 } }, {} as any)

    const [event] = importedEvents(calls)
    expect(event.event).toBe('export')
    expect(event.properties.a).toBe(1)
    expect(event.properties.distinct_id).toMatch(UUID_V4_PATTERN)
    for (const key of ['$current_url', '$screen_height', '$screen_width', 'project_id', 'query_unread']) {
      expect(key in event.properties).toBe(false)
    }
  })

  it('throws when event is not a string', async () => {
    stubFetch()
    const track = await loadTrackHandler()

    await expect(track({ event: 1, props: {} }, { tab: TAB } as any)).rejects.toThrow('no event name')
  })

  it('distinct_id is the install UUID: even with an accountEmail, the identity is not the email', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: { a: 1 }, accountEmail: 'user@example.com' }, { tab: TAB } as any)

    const [event] = importedEvents(calls)
    expect(event.event).toBe('export')
    expect(event.properties.distinct_id).toMatch(UUID_V4_PATTERN)
    expect(event.properties.distinct_id).not.toBe('user@example.com')
    expect(event.properties).toMatchObject({
      a: 1,
      account_email: 'user@example.com',
      $current_url: TAB.url,
      $screen_height: TAB.height,
      $screen_width: TAB.width,
      project_id: 'p1',
    })
    // The tab title is not sent (2026-12-23), under any name.
    expect(JSON.stringify(calls)).not.toContain(TAB.title)
    expect('current_page_title' in event.properties).toBe(false)
  })

  it('without accountEmail, leaves out the account_email key, and distinct_id is still the install UUID', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {} }, { tab: TAB } as any)

    const [event] = importedEvents(calls)
    expect(event.properties.distinct_id).toMatch(UUID_V4_PATTERN)
    expect('account_email' in event.properties).toBe(false)
  })

  // This case reverses the "one user per event" of 2026-08-31. The install UUID is stored, so events of the same
  // install are the same user. If this breaks, someone has removed that base again.
  it('events without accountEmail are the same user too: the install UUID is stored', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {} }, { tab: TAB } as any)
    await track({ event: 'export', props: {} }, { tab: TAB } as any)

    const events = importedEvents(calls)
    expect(events).toHaveLength(2)
    expect(events[0].properties.distinct_id).toBe(events[1].properties.distinct_id)
  })

  it('distinct_id stays the same when the account changes: the identity is the install', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {}, accountEmail: 'a@example.com' }, { tab: TAB } as any)
    await track({ event: 'export', props: {}, accountEmail: 'b@example.com' }, { tab: TAB } as any)

    const events = importedEvents(calls)
    expect(events[0].properties.distinct_id).toBe(events[1].properties.distinct_id)
    expect(events.map((event) => event.properties.account_email)).toEqual(['a@example.com', 'b@example.com'])
  })

  it.each([
    ['that is not a string', 42],
    ['that is an empty string', ''],
  ])('ignores an accountEmail %s', async (_label, accountEmail) => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {}, accountEmail }, { tab: TAB } as any)

    const [event] = importedEvents(calls)
    expect('account_email' in event.properties).toBe(false)
    expect(engageCalls(calls)).toHaveLength(0)
  })

  it('includes install_id, install_origin, install_cohort_week and installed_at; an install first seen in the console is legacy', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {} }, { tab: TAB } as any)

    const [event] = importedEvents(calls)
    expect(event.properties.install_id).toBe(event.properties.distinct_id)
    expect(event.properties).toMatchObject({
      install_origin: 'legacy',
      install_cohort_week: null,
      installed_at: null,
    })
  })

  it('keeps the install record in storage.local.install and writes nothing to storage.sync', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {}, accountEmail: 'user@example.com' }, { tab: TAB } as any)

    const [event] = importedEvents(calls)
    await expect(fakeBrowser.storage.local.get('install')).resolves.toMatchObject({
      install: { id: event.properties.distinct_id, origin: 'legacy' },
    })
    await expect(fakeBrowser.storage.sync.get(null)).resolves.toEqual({})
  })

  it('sets the profile $email with $set on the first event carrying an accountEmail, and does not send the same value again', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {}, accountEmail: 'user@example.com' }, { tab: TAB } as any)
    await track({ event: 'export', props: {}, accountEmail: 'user@example.com' }, { tab: TAB } as any)

    const [event] = importedEvents(calls)
    expect(engageCalls(calls)).toEqual([
      { $token: 'TEST-TOKEN', $distinct_id: event.properties.distinct_id, $set: { $email: 'user@example.com' } },
    ])
  })

  it('never sends $identify, $merge or $create_alias', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    await track({ event: 'export', props: {}, accountEmail: 'user@example.com' }, { tab: TAB } as any)

    expect(calls.some((call) => call.url.includes('/track'))).toBe(false)
    for (const event of importedEvents(calls)) {
      expect(['$identify', '$merge', '$create_alias']).not.toContain(event.event)
    }
  })

  it('when /engage fails, the event still goes out and the handler does not throw', async () => {
    const calls: FetchCall[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init?: RequestInit) => {
        const text = String(url)
        calls.push({ url: text, body: init?.body ? JSON.parse(String(init.body)) : null })

        if (text.includes('/engage')) {
          throw new TypeError('Failed to fetch')
        }

        return new Response(text.includes('ipify') ? '{"ip":"1.2.3.4"}' : '{}', { status: 200 })
      }),
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const track = await loadTrackHandler()

    await expect(
      track({ event: 'export', props: {}, accountEmail: 'user@example.com' }, { tab: TAB } as any),
    ).resolves.toBeUndefined()

    expect(importedEvents(calls)).toHaveLength(1)
    expect(log).toHaveBeenCalled()
  })
})

// 2026-09-26. An extension page that opens as a tab (the read meter, `meter.html?session=<session ID>`) sends
// `ui_view`. That query only means something on this device, so it is removed from `$current_url` and only the path is
// kept. Console URLs keep everything but the filter values of a query (the tests below).
describe('analyticsHandler.track: $current_url of an extension page', () => {
  const EXTENSION_ROOT = fakeBrowser.runtime.getURL('/')

  it.each([
    [`${EXTENSION_ROOT}meter.html?session=0b7a3c9e-1f2d-4e5a-9b8c-7d6e5f4a3b2c`, `${EXTENSION_ROOT}meter.html`],
    [`${EXTENSION_ROOT}meter.html#top`, `${EXTENSION_ROOT}meter.html`],
    [`${EXTENSION_ROOT}meter.html?session=abc#x`, `${EXTENSION_ROOT}meter.html`],
    [`${EXTENSION_ROOT}meter.html`, `${EXTENSION_ROOT}meter.html`],
  ])('%s → %s', async (tabUrl, expected) => {
    const calls = stubFetch()
    const track = await loadTrackHandler()

    // The event name does not matter: the tab properties are attached whatever the name. View events (`ui_view`) are
    // held briefly in the queue before they go out (queue.ts), so this uses an event that goes out right away.
    await track({ event: 'export', props: {} }, { tab: { ...TAB, url: tabUrl } } as any)

    const [event] = importedEvents(calls)
    expect(event.properties.$current_url).toBe(expected)
    expect(JSON.stringify(event)).not.toContain('session=')
  })

  it('keeps a console URL without a query of the query builder as is', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()
    const consoleUrl =
      'https://console.firebase.google.com/project/p1/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection'

    await track({ event: 'export', props: {} }, { tab: { ...TAB, url: consoleUrl } } as any)

    const [event] = importedEvents(calls)
    expect(event.properties.$current_url).toBe(consoleUrl)
  })

  // The console writes the query it ran into its URL, and a quick query sends its event after swapping that URL
  // (quickQuery/run.ts). Until 2026-12-23 the filter values went out with it. Now only they are masked: the collection
  // path, the field names and the operators are still in the tab URL (not in the props of the event).
  it('masks the filter values in query of a query builder URL and keeps the rest of the URL as is', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()
    const builderUrl =
      'https://console.firebase.google.com/project/p1/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers&query=2%7CLIM%7C3%2F100%7CWH%7C1%7C5%2Femail%7CEQ%7CSTR%7C20%2Fjane.doe%40example.com'

    await track(
      { event: 'console_tool', props: { tool: 'quick_query', screen: 'firestore', outcome: 'run', asked: true } },
      { tab: { ...TAB, url: builderUrl } } as any,
    )

    const [event] = importedEvents(calls)
    const { $current_url: currentUrl, ...rest } = event.properties

    expect(currentUrl).toBe(builderUrl.replace('jane.doe%40example.com', 'xxxx.xxx%40xxxxxxx.xxx'))
    expect(new URL(currentUrl).searchParams.get('query')).toBe(
      '2|LIM|3/100|WH|1|5/email|EQ|STR|20/xxxx.xxx@xxxxxxx.xxx',
    )
    expect('query_unread' in rest).toBe(false)
    expect(JSON.stringify(rest)).not.toContain('email|')
    expect(JSON.stringify(calls)).not.toContain('jane')
  })

  it('a query with a grammar we do not know: cut where the reading stopped, with query_unread', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()
    const url = (query: string) =>
      `https://console.firebase.google.com/project/p1/firestore/databases/-default-/data/~2Fusers?view=query-view&query=${encodeURIComponent(query)}&scopeName=%2Fusers`

    await track({ event: 'export', props: {} }, {
      tab: { ...TAB, url: url('2|LIM|3/100|NEW|1|5/email|EQ|STR|20/jane.doe@example.com') },
    } as any)

    const [event] = importedEvents(calls)

    expect(event.properties.$current_url).toBe(url('2|LIM|3/100'))
    expect(event.properties.query_unread).toBe(true)
    expect(JSON.stringify(calls)).not.toContain('jane')
  })

  it('leaves the URL of another extension alone, even if it looks like an extension page', async () => {
    const calls = stubFetch()
    const track = await loadTrackHandler()
    const otherExtension = 'chrome-extension://someoneelse/meter.html?session=abc'

    await track({ event: 'export', props: {} }, { tab: { ...TAB, url: otherExtension } } as any)

    const [event] = importedEvents(calls)
    expect(event.properties.$current_url).toBe(otherExtension)
  })
})
