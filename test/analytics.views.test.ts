import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { PAGE_VIEW_CAP_KEY, PAGE_VIEW_DAILY_LIMIT, admitPageView } from '../entrypoints/background/analytics/views'

// This is a regression test. It asserts the daily cap of page_view (entrypoints/background/analytics/views.ts,
// 2026-09-17) as the correct behavior: 30 per install per UTC day, the next page_view that is sent carries the number
// cut as `page_view_capped`, and other events have nothing to do with the cap.
//
// The later describe does not mock mixpanel.api but only stubs fetch, and runs everything from the track message
// handler to the /import body (the same way as analytics.message.test.ts). View events are held before sending, so fake
// timers move past the deadline.

const DAY = '2026-09-17'
const NOON = Date.parse(`${DAY}T12:00:00Z`)

describe('admitPageView: pure function', () => {
  it('is the first one when there is no stored state', () => {
    expect(admitPageView(undefined, NOON)).toEqual({
      state: { day: DAY, sent: 1, capped: 0 },
      admitted: true,
      capped: 0,
    })
  })

  it(`sends up to ${PAGE_VIEW_DAILY_LIMIT} a day, then blocks and counts the ones cut`, () => {
    let stored: unknown
    const admitted: boolean[] = []

    for (let i = 0; i < PAGE_VIEW_DAILY_LIMIT + 3; i += 1) {
      const admission = admitPageView(stored, NOON)
      admitted.push(admission.admitted)
      stored = admission.state
    }

    expect(admitted.filter(Boolean)).toHaveLength(PAGE_VIEW_DAILY_LIMIT)
    expect(admitted.slice(PAGE_VIEW_DAILY_LIMIT)).toEqual([false, false, false])
    expect(stored).toEqual({ day: DAY, sent: PAGE_VIEW_DAILY_LIMIT, capped: 3 })
  })

  it('sends again when the date changes; the first one carries the number cut the day before and resets it to 0', () => {
    const stored = { day: DAY, sent: PAGE_VIEW_DAILY_LIMIT, capped: 7 }

    expect(admitPageView(stored, Date.parse('2026-09-18T00:00:00Z'))).toEqual({
      state: { day: '2026-09-18', sent: 1, capped: 0 },
      admitted: true,
      capped: 7,
    })
  })

  it('the day boundary is UTC, not the local time zone', () => {
    const stored = { day: DAY, sent: PAGE_VIEW_DAILY_LIMIT, capped: 0 }

    expect(admitPageView(stored, Date.parse('2026-09-17T23:59:59.999Z')).admitted).toBe(false)
    expect(admitPageView(stored, Date.parse('2026-09-18T00:00:00.000Z')).admitted).toBe(true)
  })

  it.each([
    ['a string', 'garbage'],
    ['null', null],
    ['an object with a missing field', { day: DAY, sent: 3 }],
    ['an object with a wrong type', { day: DAY, sent: '3', capped: 0 }],
  ])('treats a stored value of %s as missing', (_label, stored) => {
    expect(admitPageView(stored, NOON)).toMatchObject({ state: { day: DAY, sent: 1, capped: 0 }, admitted: true })
  })
})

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

const TAB = {
  url: 'https://console.firebase.google.com/project/p1/firestore/databases/-default-/data',
  title: 'console',
  height: 800,
  width: 1200,
}

async function loadModules() {
  vi.resetModules()
  const { analyticsHandler } = await import('../entrypoints/background/message/analytics.message')
  const queue = await import('../entrypoints/background/analytics/queue')
  const track = analyticsHandler.track

  if (!track) {
    throw new Error('no track handler')
  }

  return { track, queue }
}

describe('track path: the cap and page_view_capped', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOON)
    vi.stubEnv('WXT_MIXPANEL_PROJECT_TOKEN', 'TEST-TOKEN')
    vi.spyOn(fakeBrowser.runtime, 'getPlatformInfo').mockResolvedValue({ os: 'mac' } as any)
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it(`only ${PAGE_VIEW_DAILY_LIMIT} page_views a day enter the queue, and the first one of the next day carries the number cut`, async () => {
    const calls = stubFetch()
    const { track, queue } = await loadModules()

    for (let i = 0; i < PAGE_VIEW_DAILY_LIMIT + 2; i += 1) {
      await track({ event: 'page_view', props: {} }, { tab: TAB } as any)
    }
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)

    const today = importedEvents(calls)
    expect(today).toHaveLength(PAGE_VIEW_DAILY_LIMIT)
    expect(today.every((event) => event.event === 'page_view')).toBe(true)
    expect(today.some((event) => 'page_view_capped' in event.properties)).toBe(false)
    expect(today[0].properties.$current_url).toBe(TAB.url)
    await expect(fakeBrowser.storage.local.get(PAGE_VIEW_CAP_KEY)).resolves.toEqual({
      [PAGE_VIEW_CAP_KEY]: { day: DAY, sent: PAGE_VIEW_DAILY_LIMIT, capped: 2 },
    })

    vi.setSystemTime(Date.parse('2026-09-18T01:00:00Z'))
    await track({ event: 'page_view', props: {} }, { tab: TAB } as any)
    await track({ event: 'page_view', props: {} }, { tab: TAB } as any)
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)

    const tomorrow = importedEvents(calls).slice(PAGE_VIEW_DAILY_LIMIT)
    expect(tomorrow.map((event) => event.properties.page_view_capped)).toEqual([2, undefined])
  })

  it('the cap only counts page_view: ui_view and export go out even on a day that hit the cap', async () => {
    const calls = stubFetch()
    const { track, queue } = await loadModules()
    await fakeBrowser.storage.local.set({ [PAGE_VIEW_CAP_KEY]: { day: DAY, sent: PAGE_VIEW_DAILY_LIMIT, capped: 0 } })

    await track({ event: 'page_view', props: {} }, { tab: TAB } as any)
    await track({ event: 'ui_view', props: { ui: 'export_button' } }, { tab: TAB } as any)
    await track({ event: 'export', props: {} }, { tab: TAB } as any)
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)

    expect(importedEvents(calls).map((event) => event.event)).toEqual(['ui_view', 'export'])
    await expect(fakeBrowser.storage.local.get(PAGE_VIEW_CAP_KEY)).resolves.toEqual({
      [PAGE_VIEW_CAP_KEY]: { day: DAY, sent: PAGE_VIEW_DAILY_LIMIT, capped: 1 },
    })
  })

  it('does not send a view event as soon as it is queued: /import only goes out after the deadline', async () => {
    const calls = stubFetch()
    const { track, queue } = await loadModules()

    await track({ event: 'page_view', props: {} }, { tab: TAB } as any)
    await track({ event: 'ui_view', props: { ui: 'popup' } }, {} as any)

    expect(importedEvents(calls)).toEqual([])

    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)

    const events = importedEvents(calls)
    expect(events.map((event) => event.event)).toEqual(['page_view', 'ui_view'])
    // The popup (no tab) has no URL.
    expect('$current_url' in events[1].properties).toBe(false)
    expect(events[1].properties.ui).toBe('popup')
  })

  it('page_views coming in at the same time do not exceed the cap either: the counting writes are queued one after another', async () => {
    const calls = stubFetch()
    const { track, queue } = await loadModules()

    await Promise.all(
      Array.from({ length: PAGE_VIEW_DAILY_LIMIT + 5 }, () =>
        track({ event: 'page_view', props: {} }, { tab: TAB } as any),
      ),
    )
    await vi.advanceTimersByTimeAsync(queue.VIEW_FLUSH_DELAY_MS)

    expect(importedEvents(calls)).toHaveLength(PAGE_VIEW_DAILY_LIMIT)
  })
})
